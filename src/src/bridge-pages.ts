// Reddit's web pages in place of its JSON, for what reveddit.com asks the
// bridge once Reddit refuses the JSON (PLAN-PAGE-BRIDGE-2026-12.md). bridge.ts
// decides when, sends the requests, and turns the answer into the public view, as
// it does the JSON's. This module knows which page has what was asked for, reads
// it (parse_html/page-json.ts), and answers in the JSON's shape.
//
// Nothing here stands in for mod logs, items by their ids (api/info,
// morechildren), account ids or names, search, or other listings: no page has
// them as the site asks for them.
//
// A page holds less than the JSON: a profile's first page 8 comments or 3 posts,
// a batch after it 25 or 15, and a thread's page 100 comments (25 signed out),
// where the JSON gives 100 of a list and 500 of a thread. Old reddit's pages,
// which www sends an account set to it, hold up to 100 and about 500.

import { isFresh, workerSession } from './logged-in-fetch'
import { newReddit } from './parse_html/common'
import {
    buildPartialUrl,
    buildTabUrl,
    describePageForDiag,
    isClosedCommunityPage,
    isEndFragment,
    isGoneAccountPage,
    scriptRedirect,
} from './parse_html/new'
import {
    closedCommunityReason,
    listing,
    ListPage,
    PageReader,
    readAccount,
    readCommunityPage,
    readListPage,
    readThreadPage,
    Thing,
    threadJson,
} from './parse_html/page-json'
import { isOldPage, pageReader } from './parse_html/profile-cards'

// ---------------------------------------------------------------------------
// What was asked for, where a page has it
// ---------------------------------------------------------------------------

type Tab = 'comments' | 'submitted'
interface ListAsk {
    kind: 'bridge_lists'
    user: string
    // Missing for the overview, which has both
    tab?: Tab
    sort: string
    t: string
    limit: number
    after: string
    before: string
}
interface AboutAsk {
    kind: 'bridge_abouts'
    user: string
}
interface ThreadAsk {
    kind: 'bridge_threads'
    post: string
    comment: string
    context: number
    sort: string
    limit: number
}
interface CommunityAsk {
    kind: 'bridge_subreddits'
    subreddit: string
    about: boolean
}
// kind is also the name its JSON rests under (request-gates.ts)
export type PageAsk = ListAsk | AboutAsk | ThreadAsk | CommunityAsk

const USER_PATH = /^\/user\/([\w-]{1,30})(?:\.json|\/(comments|submitted|overview|about)\.json)$/
const THREAD_PATH = /^(?:\/r\/[\w-]{1,60})?\/comments\/([a-z0-9]{1,20})\.json$/
const COMMUNITY_PATH = /^\/r\/([\w-]{1,60})\/(about|hot)\.json$/
const COMMENT_ID = /^[a-z0-9]{1,20}$/
const LIST_SORTS = new Set(['new', 'top', 'hot', 'controversial'])
const LIST_TIMES = new Set(['hour', 'day', 'week', 'month', 'year', 'all'])
const THREAD_SORTS = new Set(['confidence', 'top', 'new', 'controversial', 'old', 'qa'])
const LIST_LIMIT = 100

// url: as validateBridgeUrl gives it
export const pageAskOf = (url: string): PageAsk | undefined => {
    const { pathname, searchParams } = new URL(url)
    const param = (name: string) => searchParams.get(name) || ''
    const [, user, list] = USER_PATH.exec(pathname) || []
    if (user && list === 'about') return { kind: 'bridge_abouts', user }
    if (user) {
        const sort = param('sort') || 'new'
        const isTimed = sort === 'top' || sort === 'controversial'
        const t = isTimed ? param('t') || 'all' : ''
        if (!LIST_SORTS.has(sort) || (isTimed && !LIST_TIMES.has(t))) return undefined
        return {
            kind: 'bridge_lists',
            user,
            ...((list === 'comments' || list === 'submitted') && { tab: list }),
            sort,
            t,
            limit: Math.min(Number(param('limit')) || LIST_LIMIT, LIST_LIMIT),
            after: param('after'),
            before: param('before'),
        }
    }
    const [, post] = THREAD_PATH.exec(pathname) || []
    if (post) {
        const comment = param('comment')
        if (comment && !COMMENT_ID.test(comment)) return undefined
        return {
            kind: 'bridge_threads',
            post,
            comment,
            context: Math.max(0, Math.floor(Number(param('context'))) || 0),
            sort: THREAD_SORTS.has(param('sort')) ? param('sort') : 'confidence',
            limit: searchParams.has('limit') ? Number(param('limit')) || 0 : Infinity,
        }
    }
    const [, name, what] = COMMUNITY_PATH.exec(pathname) || []
    // A profile's community has no page of its own
    if (name && !/^u_/i.test(name)) return { kind: 'bridge_subreddits', subreddit: name, about: what === 'about' }
    return undefined
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

interface PageText {
    status: number
    html: string
}
// How bridge.ts lends its requests
export interface PageRequests {
    // One page. Rejects when Reddit refuses it, the request fails, or no time is
    // left to ask.
    fetchPage: (url: string, accept: (html: string) => boolean) => Promise<PageText>
    // Whether there's time for a page an ask can do without
    hasTime: () => boolean
    // A fingerprint of the login they go out with (tab-login.ts)
    login: string
    // The account it is, as far as known
    me: string
}
// A page, and what parse made of it: nothing where parse can't read it
type PageRead<T> = PageText & { read?: T }
interface PageSource {
    readPage: <T>(url: string, parse: (html: string) => T | undefined) => Promise<PageRead<T>>
    // How many pages this ask got from Reddit, not from those kept, nor counting
    // the ones that only led to them
    requested: () => number
    hasTime: () => boolean
    // Whether the login gets its pages in old reddit's markup, as far as known
    isOld: () => boolean
    // Whether an account's name goes in an address as Reddit writes it
    isNameKnown: (user: string) => boolean
}

export type PagesAnswer =
    // In the JSON's shape. shows: the page had something, so Reddit still serves
    // what its JSON refused. reader: who read it.
    | { json: any; shows: boolean; reader: PageReader }
    // What the page itself says is in the way, as the JSON would
    | { status: number; data?: any }
    // Nothing to go by, and why
    | { failed: string }

// A page is kept for a moment, as one answers two asks: a profile's has the list
// and the account, a community's its posts and what it is. Few, as each is a
// megabyte or so.
const KEPT_MS = 30 * 1000
const KEPT_PAGES = 6
const kept = new Map<string, PageText & { t: number }>()
const forgetOldPages = () => {
    const now = Date.now()
    for (const [key, { t }] of kept) if (!isFresh(t, KEPT_MS, now)) kept.delete(key)
}

// What asks learn for the next ones, in session storage too, as Chrome's worker
// stops between asks: the login that gets old reddit's markup, which decides how
// its lists go on (batchUrl), and how Reddit writes the names asked for. It
// answers one in other letters than its own, as the site's are, with a page that
// only sends a browser on by script, to the same address with the name as it's
// written. So only a name's first ask takes that request more.
const OLD_LOGIN_KEY = 'bridge_old_login'
const NAMES_KEY = 'bridge_names'
const MAX_NAMES = 50
let oldLogin: string | undefined
let names: Record<string, string> = {}
const loadLearned = async () => {
    const stored: Record<string, any> | undefined = await workerSession()
        ?.get([OLD_LOGIN_KEY, NAMES_KEY])
        .catch(() => undefined)
    names = { ...stored?.[NAMES_KEY], ...names }
    oldLogin ??= String(stored?.[OLD_LOGIN_KEY] || '')
}
const keepLearned = (key: string, value: unknown) => {
    workerSession()
        ?.set({ [key]: value })
        .catch(() => {})
}
// The account or community in a page's address, or a batch's
const NAME_IN_ADDRESS = /(\/user\/|\/r\/|[?&]name=)([\w-]+)/
const nameKey = (before: string, name: string) => (before === '/r/' ? 'r/' : 'user/') + name.toLowerCase()
const asWritten = (url: string, me: string) =>
    url.replace(NAME_IN_ADDRESS, (_all, before, name) => {
        const key = nameKey(before, name)
        return before + (names[key] ?? (key === nameKey('/user/', me) ? me : name))
    })
const noteName = (url: string) => {
    const [, before, name] = NAME_IN_ADDRESS.exec(url) || []
    const known = name && nameKey(before, name)
    if (!known || names[known] === name) return
    const others = Object.entries(names).filter(([key]) => key !== known)
    names = Object.fromEntries([...others.slice(1 - MAX_NAMES), [known, name]])
    keepLearned(NAMES_KEY, names)
}
const noteMarkup = (login: string, html: string) => {
    const isOld = isOldPage(html)
    // A batch of new reddit's has no frame, so it says nothing of the login
    if (isOld === (oldLogin === login) || (!isOld && !/<shreddit-app[\s>]/.test(html))) return
    oldLogin = isOld ? login : ''
    keepLearned(OLD_LOGIN_KEY, oldLogin)
}

const sourceOf = async ({ fetchPage, hasTime, login, me }: PageRequests): Promise<PageSource> => {
    if (oldLogin === undefined) await loadLearned()
    let requested = 0
    return {
        requested: () => requested,
        hasTime,
        isOld: () => oldLogin === login,
        isNameKnown: user => nameKey('/user/', user) in names || isNamed(user, me),
        readPage: async <T>(url: string, parse: (html: string) => T | undefined) => {
            let read: T | undefined
            const accept = (html: string) => (read = parse(html)) !== undefined
            forgetOldPages()
            // A tab's first page, whether or not its limit was known to be of use yet (tabUrl)
            const keyOf = (address: string) => `${login} ${address.replace(/&limit=100$/, '')}`
            const address = asWritten(url, me)
            const before = kept.get(keyOf(address))
            if (before) {
                accept(before.html)
                return { ...before, read }
            }
            requested++
            let page = await fetchPage(address, accept)
            const target = read === undefined ? scriptRedirect(page.html, address) : null
            if (target) {
                noteName(target)
                page = await fetchPage(target, accept)
            }
            kept.set(keyOf(asWritten(url, me)), { ...page, t: Date.now() })
            if (kept.size > KEPT_PAGES) kept.delete([...kept.keys()][0])
            // Firefox's background page stays, and would hold the last ones for good
            setTimeout(forgetOldPages, KEPT_MS + 1000)
            noteMarkup(login, page.html)
            // Old reddit takes a name in any letters
            if (read !== undefined && oldLogin !== login) noteName(target || address)
            return { ...page, read }
        },
    }
}
export const _resetBridgePages = () => {
    kept.clear()
    oldLogin = undefined
    names = {}
}

const FORBIDDEN = { message: 'Forbidden', error: 403 }
// How an unreadable page looked, without its title and address, which can name
// whose page it is
const describe = (status: number, html: string) =>
    `${status} ${describePageForDiag(html).replace(/ (?:title|canonical)="(?:[^"\\]|\\.)*"/g, '')}`
// Why a page isn't the one asked for
const inTheWay = ({ status, html }: PageText): PagesAnswer => {
    if (isGoneAccountPage(html)) return { status: 403, data: FORBIDDEN }
    if (isClosedCommunityPage(html)) {
        const reason = closedCommunityReason(html)
        return { status: 403, data: { ...(reason && { reason }), ...FORBIDDEN } }
    }
    if (status === 404 || status === 410) return { status: 404 }
    return { failed: `page unreadable: ${describe(status, html)}` }
}
const isFine = <T>(page: PageRead<T>): page is PageText & { read: T } =>
    page.read !== undefined && page.status >= 200 && page.status < 300

const isNamed = (a: unknown, b: string) => String(a || '').toLowerCase() === b.toLowerCase()

// ---------------------------------------------------------------------------
// A user's list
// ---------------------------------------------------------------------------

const PREFIXES: Record<Tab, string> = { comments: 't1_', submitted: 't3_' }
const ITEM_NAME = /^t[13]_[a-z0-9]+$/
// The pages one ask gets from Reddit at most, one more where the first was kept
// from the account's, and the items after which it reads no more
const MAX_REQUESTS = 3
const ENOUGH = 15

// Where a list of both tabs goes on, which only this module understands: for
// each tab the item shown last (none at its top) and the next one's place in the
// order (when it was made, or its score) where a page showed it, or 0 where
// nothing is left. Its characters go in an address as they are.
const MARKER = /^both~([a-z0-9]*)(?:_(-?[a-z0-9]+))?~([a-z0-9]*)(?:_(-?[a-z0-9]+))?$/
export const isPagesMarker = (url: string): boolean => MARKER.test(new URL(url).searchParams.get('after') || '')

interface TabState {
    tab: Tab
    // Read and not shown yet, in the tab's order
    waiting: Thing[]
    // The item the tab goes on after, '' at its top, null at its end
    from: string | null
    // The next one's place in the order, where only the marker knows it. Without
    // one, no ask has read a tab that's at its top.
    key?: number
}
const statesOf = ({ tab, after }: ListAsk): TabState[] | undefined => {
    if (tab) return after && !after.startsWith(PREFIXES[tab]) ? undefined : [{ tab, waiting: [], from: after }]
    // The JSON's own marker says where one tab goes on, never both
    if (after && !MARKER.test(after)) return undefined
    const [, comment = '', commentKey, post = '', postKey] = MARKER.exec(after) || []
    const part = (tab: Tab, id: string, key?: string): TabState => ({
        tab,
        waiting: [],
        from: id === '0' ? null : id && PREFIXES[tab] + id,
        ...(key && { key: parseInt(key, 36) }),
    })
    return [part('comments', comment, commentKey), part('submitted', post, postKey)]
}

// A tab's first page, or a batch after an item. Old reddit's takes a limit.
const tabUrl = ({ user, sort, t }: Pick<ListAsk, 'user' | 'sort' | 't'>, tab: Tab, isOld: boolean) =>
    buildTabUrl(user, tab === 'comments' ? tab : 'posts', sort, t) + (isOld ? '&limit=100' : '')
const batchUrl = (ask: ListAsk, tab: Tab, after: string, isOld: boolean) =>
    isOld
        ? `${tabUrl(ask, tab, true)}&after=${after}`
        : buildPartialUrl(ask.user, tab === 'comments' ? tab : 'posts', btoa(after), ask.sort, ask.t)
// The item a page's next batch starts after: new reddit names it in base64
const nextOf = ({ old, next, items }: ListPage): string | null => {
    if (next === null || old) return next
    let name = ''
    try {
        name = atob(next)
    } catch {
        // not base64
    }
    return ITEM_NAME.test(name) ? name : items[items.length - 1]?.data.name || null
}

const ownItems = (page: ListPage, { user }: ListAsk, tab: Tab) =>
    page.items.filter(({ data }) => data.name.startsWith(PREFIXES[tab]) && isNamed(data.author, user))
// The next items of one tab. Else why there are none.
const readMore = async (ask: ListAsk, state: TabState, { readPage, isOld, isNameKnown }: PageSource) => {
    const { tab } = state
    const from = state.from || ''
    // A page the list can go by: one with the account's items, its tab's mark for
    // none, or later, the small fragment that can end a tab. Reddit might send that
    // one for a name in other letters too.
    const parse = (html: string): ListPage | undefined => {
        const page = readListPage(html)
        const isEnd = !!from && !page.items.length && page.next === null && isEndFragment(html) && isNameKnown(ask.user)
        return ownItems(page, ask, tab).length || page.empty || isEnd ? page : undefined
    }
    const wasOld = isOld()
    let page = await readPage(from ? batchUrl(ask, tab, from, wasOld) : tabUrl(ask, tab, wasOld), parse)
    // Set to new reddit since, whose page starts at the tab's top whatever was asked
    if (from && wasOld && page.read && !page.read.old) page = await readPage(batchUrl(ask, tab, from, false), parse)
    if (!isFine(page)) return inTheWay(page)
    const { read } = page
    if ((read.sort && read.sort !== ask.sort) || (ask.t && read.t && read.t !== ask.t)) {
        return { failed: `the ${tab} came in another order (${read.sort} ${read.t || ''})` }
    }
    state.waiting.push(...ownItems(read, ask, tab))
    state.from = nextOf(read)
    delete state.key
    return read
}

// How many of the posts tab's first items are pinned to the profile: those lead
// it whatever their age, and the rest go newest first. A profile has only a few,
// and a post out of its place further down says nothing about those above it.
const MAX_PINS = 6
const countPins = (items: Thing[]) =>
    items
        .slice(0, MAX_PINS + 1)
        .reduce((pins, { data }, i, all) => (i && data.created_utc > all[i - 1].data.created_utc ? i : pins), 0)

const listFromPages = async (ask: ListAsk, source: PageSource): Promise<PagesAnswer> => {
    const states = statesOf(ask)
    if (!states) return { failed: "no page starts at the JSON's place in both tabs" }
    const { sort, before, limit } = ask
    const shown: Thing[] = []
    let pinned: Thing[] = []
    let reader: PageReader = {}
    const shownOf = (tab: Tab, items = shown) => items.filter(({ data }) => data.name.startsWith(PREFIXES[tab]))
    // Newest or highest first, each tab in its own order
    const isKeyed = sort === 'new' || sort === 'top'
    const keyIn = ({ data }: Thing): number => (sort === 'new' ? data.created_utc : data.score)
    const keyOf = ({ waiting: [first], key }: TabState) => (first ? keyIn(first) : key)
    // The tab whose item comes next. One whose next item isn't known is read
    // first, as nothing can be put before or after it. What can't be compared
    // (hot, controversial) goes in turn.
    const nextTab = (): TabState | undefined => {
        const [a, b] = states.filter(({ waiting, from }) => waiting.length || from !== null)
        if (!b) return a
        if (!isKeyed) return shownOf(b.tab).length < shownOf(a.tab).length ? b : a
        const [keyA, keyB] = [keyOf(a), keyOf(b)]
        if (keyA === undefined || keyB === undefined) return keyA === undefined ? a : b
        return keyB > keyA ? b : a
    }
    const isLast = ({ data }: Thing) => data.name === before
    const last = states.map(({ from }) => from || '')
    // Up to an item (before), a part of the list is no answer
    const canStop = () => shown.length > 0 && !before
    let reads = 0
    for (let state = nextTab(); state && (before || shown.length < limit); state = nextTab()) {
        const next = state.waiting.shift()
        if (next) {
            shown.push(next)
            continue
        }
        const hasEnough = before ? shown.some(isLast) : shown.length >= ENOUGH
        const isMost = source.requested() >= MAX_REQUESTS || reads > MAX_REQUESTS
        // With nothing to show yet, a read that runs out of time has the site ask again
        if (hasEnough || isMost || (canStop() && !source.hasTime())) break
        const isTop = !state.from
        const isFirstRead = isTop && state.key === undefined
        try {
            const page = await readMore(ask, state, source)
            if (!('items' in page)) {
                if (canStop()) break
                // What one part of the list says once another could be read, as a
                // 404, is about that part, and not about the account
                const isPartial = reads > 0 || !isTop
                return 'status' in page && isPartial ? { failed: `the ${state.tab} answered ${page.status}` } : page
            }
            // A batch doesn't say as much of who reads it
            reader = { signedIn: page.signedIn, readerName: page.readerName, ...reader }
        } catch (err) {
            // What was read is worth more than the reason: the next ask meets it again
            if (canStop()) break
            throw err
        }
        reads++
        if (isTop && state.tab === 'submitted') {
            // Those pinned to the profile lead the list, once, whatever their age,
            // marked as the JSON marks them. A card may not say it's pinned, but by
            // date it's out of its place then.
            if (sort === 'new') {
                for (const { data } of state.waiting.slice(0, countPins(state.waiting))) {
                    data.stickied = true
                    data.pinned = true
                }
            }
            if (isFirstRead) pinned = state.waiting.filter(({ data }) => data.stickied)
            state.waiting = state.waiting.filter(({ data }) => !data.stickied)
        }
    }
    const end = before ? shown.findIndex(isLast) : shown.length
    if (end < 0) return { failed: 'the item to end before is too far down' }
    // Where each tab goes on after the items this ask gives
    const parts = states.map((state, i) => {
        const [next] = [...shownOf(state.tab, shown.slice(end)), ...state.waiting]
        if (!next && state.from === null) return '0'
        // With none left over, where its next batch starts
        const after = next ? shownOf(state.tab, shown.slice(0, end)).pop()?.data.name || last[i] : state.from || ''
        const id = after.slice(3)
        const key = isKeyed ? (next ? keyIn(next) : state.key) : undefined
        return id + (key === undefined ? '' : `_${key.toString(36)}`)
    })
    const isEnd = parts.every(part => part === '0')
    // The same place again would send the site around in a circle
    if (!before && !shown.length && !isEnd) return { failed: `${reads} pages with nothing of the account's` }
    const given = shown.slice(before ? Math.max(0, end - limit) : 0, end)
    const children = [...(before ? [] : pinned), ...given]
    const after = ask.tab ? given[given.length - 1]?.data.name : `both~${parts.join('~')}`
    return {
        json: listing(children, isEnd || !given.length ? null : after),
        shows: children.length > 0,
        reader,
    }
}

// ---------------------------------------------------------------------------
// An account, a thread, a community
// ---------------------------------------------------------------------------

// From the page the user's list starts with too, so both take one request
const aboutFromPages = async ({ user }: AboutAsk, { readPage, isOld }: PageSource): Promise<PagesAnswer> => {
    const page = await readPage(tabUrl({ user, sort: 'new', t: '' }, 'comments', isOld()), html => {
        const account = readAccount(html)
        return isNamed(account?.name, user) ? { account, reader: pageReader(html) } : undefined
    })
    if (isGoneAccountPage(page.html)) {
        return { json: { kind: 't2', data: { name: user, is_suspended: true } }, shows: true, reader: {} }
    }
    if (!isFine(page)) return inTheWay(page)
    const { account, reader } = page.read
    return { json: { kind: 't2', data: account }, shows: true, reader }
}

const threadFromPages = async (ask: ThreadAsk, { readPage, isOld }: PageSource): Promise<PagesAnswer> => {
    const { post, comment, context, sort, limit } = ask
    // Which answers with a 301 to the thread's whole address, whatever its
    // community. The site has that name in lower case, and Reddit wouldn't take it.
    const thread = `${newReddit}/comments/${post}/`
    const url = comment
        ? `${thread}comment/${comment}/${context ? `?context=${context}` : ''}`
        : `${thread}?sort=${sort}${isOld() ? '&limit=500' : ''}`
    const page = await readPage(url, html => {
        const read = readThreadPage(html, `t3_${post}`)
        const json = read && threadJson(read, comment && `t1_${comment}`, context)
        return json && { json, reader: read }
    })
    if (!isFine(page)) return inTheWay(page)
    const { json, reader } = page.read
    // The site asks for none where it needs only the post
    return { json: limit ? json : [json[0], listing([])], shows: true, reader }
}

const communityFromPages = async (
    { subreddit, about }: CommunityAsk,
    { readPage }: PageSource,
): Promise<PagesAnswer> => {
    const page = await readPage(`${newReddit}/r/${subreddit}/hot/`, html => readCommunityPage(html, subreddit))
    if (!isFine(page)) return inTheWay(page)
    const { read } = page
    if (about) return { json: { kind: 't5', data: read.about }, shows: true, reader: read }
    // Only its members see a private one's posts, and toPublicView knows it by its
    // type: a page that doesn't say which it is gives none
    return { json: listing(read.about.subreddit_type ? read.items : []), shows: true, reader: read }
}

const answer = (ask: PageAsk, source: PageSource): Promise<PagesAnswer> => {
    switch (ask.kind) {
        case 'bridge_lists':
            return listFromPages(ask, source)
        case 'bridge_abouts':
            return aboutFromPages(ask, source)
        case 'bridge_threads':
            return threadFromPages(ask, source)
        case 'bridge_subreddits':
            return communityFromPages(ask, source)
    }
}

// The JSON writes these so unless raw_json=1 asks it not to, and the site reads
// them so
const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' }
const asJsonWrites = (json: any, isRaw: boolean) =>
    JSON.parse(
        JSON.stringify(json, (_key, value) =>
            typeof value === 'string' && !isRaw ? value.replace(/[&<>]/g, c => ESCAPES[c]) : value,
        ),
    )

export const answerFromPages = async (url: string, ask: PageAsk, requests: PageRequests): Promise<PagesAnswer> => {
    const said = await answer(ask, await sourceOf(requests))
    if (!('json' in said)) return said
    return { ...said, json: asJsonWrites(said.json, new URL(url).searchParams.get('raw_json') === '1') }
}
