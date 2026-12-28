// The second account's own profile pages while Reddit refuses its JSON
// (viewer-lookup.ts, step 8 of PLAN-IF-JSON-CLOSES-2026-12.md): the rest of
// its JSON and the tries of it, who reads the pages, its listings from them
// and the older pages' pace, the items read on their own pages, what's done
// when its pages are refused too, the remote option, and how many reads a
// check makes. Every page is made up, in the shape of the saves of 12-19
// (tests/reddit-markup.js), and every request goes to the fake Reddit below.
// Step 6's tests (viewer.test.js) run with its pages off, as they built it.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage, __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { json, res, blockPage } from '../mocks/responses.js'
import { cookie, fill, cookiesApi } from '../mocks/cookies.js'
import { thingIdEl, emptyStatePage, commentsPage, commentEl, FRONT_PAGE } from '../mocks/public-profile.js'
import { closedCommunityPage } from '../mocks/backup-checks.js'
import { getDiagEntries } from '../mocks/diag-entries.js'
import { checkForChanges } from '../../src/src/monitoring'
import { lookupItemsByID } from '../../src/src/requests'
import { _viewerTiming, VIEWER_BLOCK_REST_MS, VIEWER_PAGES_KEY } from '../../src/src/viewer-lookup'
import {
    _viewerFetchState,
    disconnectViewer,
    finishViewerConnect,
    startViewerConnect,
    toStoredCookie,
    VIEWER_KEY,
} from '../../src/src/viewer'
import { CAPABILITY_REST_KEY, NEWS_CACHE_KEY } from '../../src/src/news'
import { OWN_JSON_FIRST_REST_MS } from '../../src/src/request-gates'
import { getUserInit, OWN_ITEMS_CHECK_KEY } from '../../src/src/storage'
import {
    getHiddenAccount,
    lookupWarningToKeep,
    noteSuspension,
    VIEWER_PAGINATION_KEY,
    VIEWER_PAGINATION_UNAVAILABLE,
    VIEWER_SIGNED_OUT,
    VIEWER_THREAD_FAILURES_KEY,
    VIEWER_UNAVAILABLE,
    viewerCheckedLast,
} from '../../src/src/lookup-status'
import { OLDER_TOO_KEY } from '../../src/src/own-pages-pace'
import { ownListKey } from '../../src/src/own-pages'
import { clearDiagLog } from '../../src/src/diaglog'
import { _resetLoggedInFetchState } from '../../src/src/logged-in-fetch'
import { profileComment, profileFeed, profileBatch, profilePost } from '../reddit-markup.js'

const TOKEN = 'cd'.repeat(16)
const USER = 'alice'
const USER_ID = 't2_alice1'
const VIEWER = 'bob'
const VIEWER_ID = 't2_bob1'
const MIN = 60 * 1000
const REST = OWN_JSON_FIRST_REST_MS
const iso = ms => new Date(ms).toISOString().replace('Z', '000+0000')
const b64 = s => Buffer.from(s).toString('base64')
// A time within 5 seconds of t: vi.waitFor moves the faked clock on as it waits
const around = t => expect.closeTo(t, -4)

// Each test starts a day after the one before, as monitoring keeps when the
// last check ended
let now = Date.UTC(2027, 1, 10, 12, 0, 0)
const at = t => {
    now = t
    vi.setSystemTime(t)
}
const later = (minutes = 1) => at(now + minutes * MIN)
let T0
let CREATED

// --- The fake Reddit ---

// Alice's items as the second account sees them on her profile: her cards,
// read by bob (user-id), in r/pics under post abc123
const card = (id, { created = CREATED, ...options } = {}) =>
    profileComment(id, { author: USER, authorId: USER_ID, reader: VIEWER_ID, created: iso(created), ...options })
const postCard = (id, { created = CREATED, removed = false, ...options } = {}) =>
    profilePost(id, {
        author: USER,
        created: iso(created),
        attributes: `author-id="${USER_ID}" user-id="${VIEWER_ID}" post-type="text"`,
        menu: `author-id="${USER_ID}"${removed ? ' has-post-removal' : ''}`,
        ...options,
    })
// A tab's page as the second account reads it: its frame names its reader,
// as every signed-in save of 12-19 did. after: the id its next batch starts
// after.
const tabPage = (cards, { reader = VIEWER_ID, name = VIEWER, signedIn = true, after, route } = {}) =>
    `<!DOCTYPE html><html lang="en"><head><title>u/${USER}</title></head><body>` +
    `<shreddit-app routeName="${route || 'profile_comments'}"` +
    (signedIn ? ` user-logged-in="true" logged-in-user-id="${reader}"` : '') +
    `>` +
    (signedIn && name ? `<shreddit-app-attrs logged-in-username="${name}"></shreddit-app-attrs>` : '') +
    (cards.length
        ? profileFeed(cards, { ...(after && { after: encodeURIComponent(b64(after)) }) })
        : '<shreddit-feed><div id="empty-feed-content">nothing yet</div></shreddit-feed>') +
    `</shreddit-app></body></html>`
const page = html => res(200, html, 'text/html; charset=utf-8')
const batch = cards => page(profileBatch(cards))
// Its JSON: a listing, Reddit's own 403, and Alice's comment on its own JSON thread
const listing = items =>
    json(200, { kind: 'Listing', data: { after: null, children: items.map(data => ({ kind: 't1', data })) } })
const forbidden = () => json(403, { message: 'Forbidden', error: 403 })
const mine = (name, extra = {}) => ({
    name,
    author: USER,
    author_fullname: USER_ID,
    body: 'words',
    link_id: 't3_abc123',
    created_utc: Math.floor(CREATED / 1000),
    permalink: `/r/pics/comments/abc123/a_title/${name.slice(3)}/`,
    ...extra,
})
// An item's own page, or its partial: its thread with it, or without it
const itemLive = id => page(commentsPage(commentEl(id, USER), id))
const itemGone = id => page(commentsPage('', id))
// Whether a request is for that comment's own page or its partial
const isItem = (url, id) => url.includes(`/abc123/${id.slice(3)}?`) || url.includes(`/comment/${id.slice(3)}/`)

let reddit
const kindOf = (url, init) => {
    const { pathname } = new URL(url)
    if (!url.includes('rv_viewer=')) {
        if (pathname === '/api/me.json') return 'login'
        if (pathname === '/user/me.json') return 'own'
        if (pathname === `/user/${USER}/comments/`) return 'out:comments'
        if (pathname === `/user/${USER}/submitted/`) return 'out:submitted'
        return 'out:item'
    }
    expect(url).toContain(`rv_viewer=${TOKEN}`)
    expect(init.credentials).toBe('omit')
    if (pathname === '/api/me.json') return 'me'
    if (pathname === `/user/${USER}/comments.json`) return 'json:comments'
    if (pathname === `/user/${USER}/submitted.json`) return 'json:submitted'
    if (pathname === '/user/reddit/comments.json') return 'json:control'
    if (pathname.endsWith('.json')) return 'json:thread'
    if (pathname === `/user/${USER}/comments/`) return 'page:comments'
    if (pathname === `/user/${USER}/submitted/`) return 'page:submitted'
    if (pathname === '/user/reddit/comments/') return 'page:control'
    if (pathname.startsWith('/svc/shreddit/profiles/')) return 'page:batch'
    return 'page:item'
}
const answerReddit = () =>
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url, init) => {
            const kind = kindOf(url, init)
            const answer = reddit[kind]
            if (!answer) throw new Error(`unexpected request: ${kind} ${url}`)
            return answer(url, init)
        }),
    )
const requests = () => globalThis.fetch.mock.calls.map(([url, init]) => kindOf(url, init))
const asViewer = made => made.filter(kind => /^(me|json|page):/.test(kind) || kind === 'me')
const loggedOut = made => made.filter(kind => kind.startsWith('out:'))

const local = () => __getLocalStorage()
const rest = () => local()[CAPABILITY_REST_KEY]?.viewer_json
const logLines = async text => (await getDiagEntries()).map(entry => entry.m).filter(line => line.includes(text))

// alice's items, each with what monitoring tells the lookup about it
const meta = (ids, extra = {}) =>
    Object.fromEntries(
        ids.map(id => [
            id,
            {
                link_id: 't3_abc123',
                created_utc: Math.floor(CREATED / 1000),
                permalink: id.startsWith('t3_')
                    ? `/r/pics/comments/${id.slice(3)}/a_post/`
                    : `/r/pics/comments/abc123/a_title/${id.slice(3)}/`,
                ...extra[id],
            },
        ]),
    )
// One lookup of alice's items through the second account, its requests
const lookup = async (ids, extra) => {
    globalThis.fetch.mockClear()
    const results = await lookupItemsByID(ids, USER, meta(ids, extra))
    return { results, made: requests(), names: results.map(r => r.data.name) }
}
const failing = async ids => {
    globalThis.fetch.mockClear()
    const error = await lookupItemsByID(ids, USER, meta(ids)).then(
        () => null,
        e => e,
    )
    return { error: String(error?.message || error), made: requests() }
}
// Its JSON refused: the rest begins with the lookup that meets the refusal
const refuse = async (ids = ['t1_live']) => {
    reddit['json:comments'] = forbidden
    reddit['json:submitted'] = forbidden
    const { error } = await failing(ids)
    expect(error).toContain('second-account lookup failed')
    expect(rest()).toMatchObject({ refusals: 1 })
}
const connect = (cookies = [cookie('reddit_session', 'B-SESSION'), cookie('token_v2', 'B-TOKEN')]) => {
    local()[VIEWER_KEY] = { name: VIEWER, token: TOKEN, cookies: cookies.map(toStoredCookie), connectedAt: 1 }
}

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    at(now + 24 * 60 * MIN)
    T0 = now
    CREATED = T0 - 60 * MIN
    __resetStorage(
        {
            options: {
                interval: 1,
                removal_status: { track: true, notify: true },
                lock_status: { track: true, notify: true },
                collapse_status: { track: false },
            },
            user_subscriptions: {},
            other_subscriptions: {},
            ...structuredClone(getUserInit(USER)),
        },
        { last_logged_in_user: USER },
    )
    fill([cookie('reddit_session', 'A-SESSION')])
    browserMock.cookies = cookiesApi
    globalThis.chrome.cookies = { getAll: (query, callback) => callback([]) }
    _viewerTiming.delayMs = 0
    Object.assign(_viewerFetchState, { preferredCacheMode: {}, latestMode: {}, doubleBlockAt: {} })
    _resetLoggedInFetchState()
    await clearDiagLog()
    connect()
    reddit = {
        me: () => json(200, { data: { name: VIEWER, id: 'bob1' } }),
        'json:comments': () => listing([mine('t1_live')]),
        'json:submitted': () => listing([]),
        'json:control': () => listing([]),
        'json:thread': () => blockPage(),
        'page:comments': () => page(tabPage([card('t1_live')])),
        'page:submitted': () => page(tabPage([], { route: 'profile_posts' })),
        'page:control': () => page(tabPage([], { name: VIEWER })),
        'page:batch': () => batch([]),
        'page:item': () => itemLive('t1_x'),
        login: () => json(200, { data: { name: USER } }),
        own: () => listing([mine('t1_live')]),
        'out:comments': () => res(200, thingIdEl('t1_live')),
        'out:submitted': () => res(200, emptyStatePage('posts')),
        'out:item': () => blockPage(),
    }
    answerReddit()
})

afterEach(() => {
    vi.useRealTimers()
    delete browserMock.cookies
    delete globalThis.chrome.cookies
})

// --- Its JSON refused, and back ---

describe('its JSON refused', () => {
    it.each([
        ['a 403 that comes with JSON', forbidden],
        ["Reddit's block page in both cache modes", blockPage],
        ['a page in place of the JSON', () => page('<html><body>a challenge</body></html>')],
    ])(
        '%s: the lookup that meets it fails as before, and its profile pages check from the next, not the logged-out view',
        async (_, refusal) => {
            reddit['json:comments'] = refusal
            reddit['json:submitted'] = refusal
            const { error } = await failing(['t1_live'])
            expect(error).toContain('second-account lookup failed')
            expect(rest()).toEqual({ refusals: 1, until: around(T0 + REST), since: around(T0) })
            // Not step 6's rest, which hands the checks to the logged-out view
            expect(local().viewer_rest).toBeUndefined()
            later()
            const { made, names } = await lookup(['t1_live'])
            expect(names).toEqual(['t1_live'])
            // Only the tab an item needs, never its JSON or me.json, nor the logged-out view
            expect(made).toEqual(['page:comments'])
            expect(local().viewer_lookup_consecutive_failures).toBeUndefined()
            expect(await logLines('second account: Reddit refused its JSON')).toHaveLength(1)
        },
    )

    // Its listings are a 403 to another account, as those of one its owner is only
    // asked to verify are. What that account's pages say of either isn't known, so
    // the logged-out view tells, as it does whenever the second account is refused.
    it('an account Reddit suspended is found by the logged-out view, not by what the second account is refused', async () => {
        await noteSuspension(USER, true)
        await refuse(['t1_live', 't3_p1'])
        const gone = () => page('<html><h1 id="shreddit-forbidden-title">This account has been banned</h1></html>')
        for (const kind of ['page:comments', 'page:submitted', 'out:comments', 'out:submitted']) reddit[kind] = gone
        // The profile known to exist, signed out
        reddit['out:item'] = () => page('<shreddit-feed>doesn’t have any posts yet</shreddit-feed>')
        const seen = []
        for (let i = 0; i < 3; i++) {
            seen.push((await failing(['t1_live', 't3_p1'])).error)
            later()
        }
        expect(seen.at(-1)).toBe('profile_publicly_empty')
        expect(await getHiddenAccount(USER)).toMatchObject({ suspended: true })
    })

    // Reddit says it of an account it only asks to verify too, which others still see
    it('nor by a 404, by JSON or pages: it rests, and the logged-out view tells from then on', async () => {
        const gone = () => json(404, { message: 'Not Found', error: 404 })
        const lookup = () => failing(['t1_live', 't3_p1'])
        const ofSecond = made => made.filter(kind => /^(json|page):/.test(kind))
        for (const kind of ['json:comments', 'json:submitted', 'page:comments', 'page:submitted']) reddit[kind] = gone
        reddit['json:control'] = reddit['page:control'] = () => listing([])
        await noteSuspension(USER, true)
        for (const kind of ['json', 'page']) {
            const { error, made } = await lookup()
            expect(error).toContain('second-account lookup failed')
            expect(ofSecond(made)).toEqual([`${kind}:comments`, `${kind}:submitted`])
            later()
        }
        // The rest over or not, for as long as Reddit says so and that view reads
        for (const minutes of [1, 10, REST / MIN, 3 * 60]) {
            const { error, made } = await lookup()
            expect(error).toBe('null')
            expect(ofSecond(made)).toEqual([])
            later(minutes)
        }
        expect(await getHiddenAccount(USER)).toBeUndefined()
        reddit['out:comments'] = reddit['out:submitted'] = gone
        reddit['out:item'] = () => page('<shreddit-feed>doesn’t have any posts yet</shreddit-feed>')
        for (let i = 0; i < 3; i++) {
            const { error, made } = await lookup()
            expect(error).toBe('profile_publicly_empty')
            expect(ofSecond(made)).toEqual([])
            later(60)
        }
        expect(await getHiddenAccount(USER)).toMatchObject({ suspended: true })
    })

    it('and that view failing now and then brings up no warning of the second account', async () => {
        const { 'out:comments': comments } = reddit
        await refuse()
        reddit['page:comments'] = reddit['page:submitted'] = () => json(404, { message: 'Not Found', error: 404 })
        await noteSuspension(USER, true)
        await failing(['t1_live', 't3_p1'])
        for (let i = 0; i < 12; i++) {
            later()
            reddit['out:comments'] = i % 2 ? () => page('<html>?</html>') : comments
            expect((await failing(['t1_live', 't3_p1'])).error).toContain(i % 2 ? 'unrecognized' : 'null')
            expect(__getLocalStorage().error_status).toBeUndefined()
        }
    })

    it('with one try as the second account a day', async () => {
        await refuse()
        reddit['page:comments'] = reddit['page:submitted'] = () => json(404, { message: 'Not Found', error: 404 })
        await noteSuspension(USER, true)
        await failing(['t1_live', 't3_p1'])
        const tried = []
        for (let hour = 1; hour <= 50; hour++) {
            later(60)
            await noteSuspension(USER, true)
            if ((await failing(['t1_live', 't3_p1'])).made.includes('page:comments')) tried.push(hour)
        }
        expect(tried).toEqual([24, 48])
    })

    // Reddit refuses anyone's reads now and then, so that's no word on the suspension
    it('but one that has read the profile since rests as any other once it’s refused, until it gets a 404', async () => {
        const { 'page:comments': comments, 'page:submitted': submitted } = reddit
        const pages = answer => Object.assign(reddit, { 'page:comments': answer, 'page:submitted': answer })
        const lookup = async () => {
            const { error, made } = await failing(['t1_live', 't3_p1'])
            return [error === 'null', made.includes('page:comments')]
        }
        await refuse()
        await noteSuspension(USER, true)
        expect(await lookup()).toEqual([true, true])
        // Heard again since, which is kept afresh once an hour
        later(61)
        await noteSuspension(USER, true)
        pages(() => blockPage())
        expect(await lookup()).toEqual([false, true])
        Object.assign(reddit, { 'page:comments': comments, 'page:submitted': submitted })
        later()
        expect(await lookup()).toEqual([true, false])
        later(VIEWER_BLOCK_REST_MS / MIN)
        expect(await lookup()).toEqual([true, true])
        pages(() => json(404, { message: 'Not Found', error: 404 }))
        later()
        expect(await lookup()).toEqual([false, true])
        expect(__getLocalStorage().viewer_rest.left).toBe(USER.toLowerCase())
    })

    it('until Reddit says otherwise: then it checks again at once, and nothing warns of it', async () => {
        const { 'page:comments': comments, 'page:submitted': submitted } = reddit
        const lookup = async () => {
            const { error, made } = await failing(['t1_live', 't3_p1'])
            later()
            return [error, made.some(kind => kind.startsWith('page:'))]
        }
        await refuse()
        reddit['page:comments'] = reddit['page:submitted'] = () => json(404, { message: 'Not Found', error: 404 })
        await noteSuspension(USER, true)
        const began = now
        await lookup()
        const kept = () => __getLocalStorage().viewer_rest
        expect(kept()).toEqual({ token: expect.any(String), t: began, left: USER.toLowerCase() })
        for (let i = 0; i < 4; i++) expect(await lookup()).toEqual(['null', false])
        Object.assign(reddit, { 'page:comments': comments, 'page:submitted': submitted })
        // Someone else's profile, read meanwhile, says nothing of this one, whatever Reddit says of them
        await noteSuspension('someone_else', true)
        const item = reddit['page:item']
        reddit['page:item'] = () => page(tabPage([]))
        await lookupItemsByID(['t1_live'], 'someone_else', meta(['t1_live']))
        reddit['page:item'] = item
        await noteSuspension(USER, true)
        expect(requests()).toContain('page:item')
        expect(kept().left).toBe(USER.toLowerCase())
        await noteSuspension(USER)
        for (let i = 0; i < 4; i++) expect(await lookup()).toEqual(['null', true])
        // When it began still counts (page-verify.ts isLiveFromBeforeRemoval)
        expect(kept()).toEqual({ token: expect.any(String), t: began, over: true })
        expect(now - began).toBeLessThan(VIEWER_BLOCK_REST_MS)
        expect(__getLocalStorage().error_status).toBeUndefined()
    })

    it('but a rest from before Reddit said so ends as any does', async () => {
        const { 'page:comments': comments, 'page:submitted': submitted } = reddit
        await refuse()
        reddit['page:comments'] = reddit['page:submitted'] = () => blockPage()
        await failing(['t1_live', 't3_p1'])
        expect(__getLocalStorage().viewer_rest).toMatchObject({ t: now })
        Object.assign(reddit, { 'page:comments': comments, 'page:submitted': submitted })
        await noteSuspension(USER, true)
        later(VIEWER_BLOCK_REST_MS / MIN + 1)
        const { error, made } = await failing(['t1_live', 't3_p1'])
        expect(error).toBe('null')
        expect(made).toContain('page:comments')
    })

    // The view that's to tell can't, as where Reddit asks everyone signed out to log in
    it('and it checks again where the logged-out view reads nothing, by turns only till it gets the profile', async () => {
        const { 'page:comments': comments, 'page:submitted': submitted } = reddit
        await refuse()
        reddit['page:comments'] = reddit['page:submitted'] = () => json(404, { message: 'Not Found', error: 404 })
        await noteSuspension(USER, true)
        await failing(['t1_live', 't3_p1'])
        reddit['out:comments'] = reddit['out:submitted'] = forbidden
        Object.assign(reddit, { 'page:comments': comments, 'page:submitted': submitted })
        const by = []
        for (let i = 0; i < 6; i++) {
            later(REST / MIN + 1)
            const { error, made } = await failing(['t1_live', 't3_p1'])
            by.push([made.some(kind => kind.startsWith('page:')) ? 'second' : 'out', error === 'null'])
        }
        expect(by).toEqual([['out', false], ...Array(5).fill(['second', true])])
    })

    it('both listings missing while the control profile is missing too rests its JSON; with the control there, the shadowban warning', async () => {
        reddit['json:comments'] = () => json(404, { message: 'Not Found', error: 404 })
        reddit['json:submitted'] = () => json(404, { message: 'Not Found', error: 404 })
        reddit['json:control'] = () => json(404, { message: 'Not Found', error: 404 })
        const { error } = await failing(['t1_live'])
        expect(error).toContain('request failed: 404')
        expect(rest()).toMatchObject({ refusals: 1 })
        // As its JSON tried again: a control that loads is the shadowban
        // signature, and its JSON works, so the rest ends
        at(T0 + REST + MIN)
        reddit['json:control'] = () => listing([])
        expect((await failing(['t1_live'])).error).toBe('profile_publicly_empty')
        expect(rest()).toBeUndefined()
    })

    it.each([
        ['a 401', () => json(401, { message: 'Unauthorized', error: 401 })],
        ['a 500', () => json(500, {})],
        ['no answer', () => Promise.reject(new TypeError('Failed to fetch'))],
    ])("%s doesn't rest its JSON: the next lookup asks it again, as before", async (_, answer) => {
        reddit['json:comments'] = answer
        expect((await failing(['t1_live'])).error).toContain('second-account lookup failed')
        expect(rest()).toBeUndefined()
        later()
        expect((await failing(['t1_live'])).made).toContain('json:comments')
    })

    it('one listing refused while the other answers rests nothing', async () => {
        reddit['json:comments'] = forbidden
        const { error } = await failing(['t1_live', 't3_mine'])
        expect(error).toContain('second-account lookup failed')
        expect(rest()).toBeUndefined()
    })
})

describe('its JSON tried again', () => {
    beforeEach(() => refuse())

    it('once each rest runs out, 15 minutes after the refusal, then 30 more, in place of nothing, the pages read in the same check', async () => {
        const tries = []
        for (let m = 1; m <= 50; m++) {
            at(T0 + m * MIN)
            const { made, names } = await lookup(['t1_live'])
            expect(names).toEqual(['t1_live'])
            if (made.includes('json:comments')) {
                tries.push(m)
                // Tried, refused, and the pages read after it, its first pages only
                expect(made).toEqual(['json:comments', 'page:comments'])
            } else expect(made).toEqual(['page:comments'])
        }
        expect(tries).toEqual([15, 45])
        expect(rest()).toMatchObject({ refusals: 3, until: around(T0 + 45 * MIN + 4 * REST) })
        // A try that doesn't end the rest counts no failed lookup
        expect(local().viewer_lookup_consecutive_failures).toBeUndefined()
    })

    it('a good answer ends the rest, and the same lookup goes on with its JSON as before', async () => {
        at(T0 + 15 * MIN)
        reddit['json:comments'] = () => listing([mine('t1_live')])
        const { made, names } = await lookup(['t1_live'])
        expect(names).toEqual(['t1_live'])
        expect(made).toEqual(['json:comments'])
        expect(rest()).toBeUndefined()
        expect(await logLines('viewer_json works again')).toHaveLength(1)
        later()
        expect((await lookup(['t1_live'])).made).toEqual(['json:comments'])
    })

    it('an answer that says nothing is tried again after half an hour, with no refusal added, the pages reading meanwhile', async () => {
        at(T0 + 15 * MIN)
        reddit['json:comments'] = () => json(503, {})
        const { made, names } = await lookup(['t1_live'])
        expect(made).toEqual(['json:comments', 'page:comments'])
        expect(names).toEqual(['t1_live'])
        expect(rest()).toEqual({ refusals: 1, until: around(T0 + 45 * MIN), since: around(T0) })
    })

    it('a 429 on the try stops the lookup and starts the wait every read takes', async () => {
        at(T0 + 15 * MIN)
        reddit['json:comments'] = () => json(429, {})
        const { error, made } = await failing(['t1_live'])
        expect(error).toContain('429')
        expect(made).toEqual(['json:comments'])
        expect(local().rate_limit_until).toBeGreaterThan(Date.now())
    })
})

describe('the remote option viewerPages and its dev key', () => {
    const remote = value =>
        (local()[NEWS_CACHE_KEY] = {
            feed: { messages: [], options: { mechanisms: { viewerPages: value } } },
            lastFetched: Date.now(),
        })

    it("'on' reads its pages with nothing refused, and never its JSON nor me.json", async () => {
        remote('on')
        const { made, names } = await lookup(['t1_live'])
        expect(names).toEqual(['t1_live'])
        expect(made).toEqual(['page:comments'])
        expect(rest()).toBeUndefined()
    })

    it("'off' sends a lookup back to its JSON though a rest runs, refused resting the account as step 6 built it, and a good answer ends the rest", async () => {
        await refuse()
        later()
        remote('off')
        const { made } = await failing(['t1_live'])
        expect(made).toEqual(['json:comments'])
        expect(local().viewer_rest).toMatchObject({ token: TOKEN })
        delete local().viewer_rest
        reddit['json:comments'] = () => listing([mine('t1_live')])
        expect((await lookup(['t1_live'])).made).toEqual(['json:comments'])
        expect(rest()).toBeUndefined()
    })

    it('the dev key wins over the remote option, either way', async () => {
        remote('on')
        local().dev_viewer_pages = 'off'
        expect((await lookup(['t1_live'])).made).toEqual(['me', 'json:comments'])
        remote('off')
        local().dev_viewer_pages = 'on'
        expect((await lookup(['t1_live'])).made).toEqual(['page:comments'])
        local().dev_viewer_pages = 'auto'
        expect((await lookup(['t1_live'])).made).toEqual(['json:comments'])
    })
})

describe('a second account connecting or going', () => {
    const saved = { ...browserMock.tabs }
    beforeEach(() => {
        browserMock.tabs.create = vi.fn(async () => ({ id: 42 }))
        browserMock.tabs.update = vi.fn(async () => ({}))
        browserMock.tabs.get = vi.fn(async id => ({ id }))
    })
    afterEach(() => {
        Object.assign(browserMock.tabs, saved)
        delete browserMock.tabs.create
        delete browserMock.tabs.update
        delete browserMock.tabs.get
    })

    // A comment in a community that kept bob out, and lets carol in, or not.
    // Until 0.0.6.9 its page was read again only 6 hours after bob's read.
    it.each([
        ['another account: its page is read again at once, and says it was removed', 'carol', true],
        ['the same one again: kept, as nothing says it would be let in now', VIEWER, false],
    ])('a community that kept the last one out, then %s', async (_, name, again) => {
        const C = 't1_shut'
        const isC = url => url.includes('/shut')
        await refuse()
        reddit['page:item'] = url => (isC(url) ? page(closedCommunityPage('pics')) : itemLive('t1_x'))
        const read = async m => {
            at(T0 + m * MIN)
            const { results, made } = await lookup(['t1_live', C])
            const found = results.find(r => r.data.name === C)?.data
            return [made.filter(kind => kind === 'page:item').length, found?.body]
        }
        expect(await read(1)).toEqual([1, undefined])
        expect(local().viewer_page_verdicts[C]).toMatchObject({ v: 'unknown', h: 2, by: VIEWER })
        expect(await read(2)).toEqual([0, undefined])
        // Reads as it with its own marker, which this fake Reddit knows by TOKEN
        const id = `t2_${name}1`
        local()[VIEWER_KEY] = { ...local()[VIEWER_KEY], name, connectedAt: 3 }
        reddit.me = () => json(200, { data: { name, id: `${name}1` } })
        reddit['page:comments'] = () => page(tabPage([card('t1_live', { reader: id })], { reader: id, name }))
        reddit['page:item'] = url => (isC(url) ? itemGone(C) : itemLive('t1_x'))
        expect(await read(3)).toEqual(again ? [1, '[removed]'] : [0, undefined])
        expect(await read(4)).toEqual([0, again ? '[removed]' : undefined])
    })

    // Two loads in a row that say nothing gate a comment for 6 hours (review
    // 4's M4): each account's own two
    it("the last one's load that said nothing doesn't count toward the two for another", async () => {
        const C = 't1_odd'
        await refuse()
        reddit['page:item'] = () => page(FRONT_PAGE)
        const read = async m => {
            at(T0 + m * MIN)
            await lookup(['t1_live', C], { [C]: { class_unknown: true } })
            return local().viewer_page_verdicts[C]
        }
        expect(await read(1)).toMatchObject({ q: 1, by: VIEWER })
        local()[VIEWER_KEY] = { ...local()[VIEWER_KEY], name: 'carol', connectedAt: 3 }
        reddit.me = () => json(200, { data: { name: 'carol', id: 'carol1' } })
        reddit['page:comments'] = () =>
            page(tabPage([card('t1_live', { reader: 't2_carol1' })], { reader: 't2_carol1', name: 'carol' }))
        const entry = await read(2)
        expect(entry).toMatchObject({ q: 1, by: 'carol' })
        expect(entry).not.toHaveProperty('h')
    })

    it("ends the rest of the last one's JSON, which says nothing of the next", async () => {
        await refuse()
        await startViewerConnect(USER)
        fill([cookie('reddit_session', 'C-SESSION')])
        await finishViewerConnect(async () => 'carol')
        expect(local()[VIEWER_KEY].name).toBe('carol')
        expect(rest()).toBeUndefined()
        connect()
        await refuse()
        await disconnectViewer()
        expect(rest()).toBeUndefined()
        expect(await logLines('viewer_json works again')).toEqual([])
    })
})

// --- Who reads the pages ---

describe('who reads its pages', () => {
    beforeEach(() => refuse())

    it("asks no me.json while its JSON rests: the page says it's the second account, remembered for the archive's checks", async () => {
        // What its me.json last said, long ago, unclear
        local().viewer_identity = { token: TOKEN, result: 'unknown', t: 1, id: 't2_bob1' }
        later()
        const { made } = await lookup(['t1_live'])
        expect(made).not.toContain('me')
        expect(local().viewer_identity).toEqual({ token: TOKEN, result: 'ok', t: around(now), id: 't2_bob1' })
    })

    it.each([
        ['signed out', { signedIn: false }],
        ['as another account', { reader: 't2_carol1', name: 'carol' }],
    ])(
        "read %s: no read of the account's, which is signed out, at once, as when its me.json names nobody",
        async (_, frame) => {
            later()
            const title = vi.spyOn(chrome.action, 'setTitle')
            reddit['page:comments'] = () => page(tabPage([card('t1_live')], frame))
            const { error } = await failing(['t1_live'])
            expect(error).toBe(VIEWER_SIGNED_OUT)
            expect(local().error_status).toBe(VIEWER_SIGNED_OUT)
            // On the icon with its tooltip, as every warning stands
            await vi.waitFor(() =>
                expect(title.mock.calls.at(-1)?.[0].title).toMatch(/a warning about checks\. Click to read it\.$/),
            )
            expect(local().viewer_identity).toMatchObject({ token: TOKEN, result: 'signed_out' })
            // Not the step 6 rest either: a signed-out account isn't Reddit refusing it
            expect(local().viewer_rest).toBeUndefined()
        },
    )

    it("a page that gives no name is read by the account's id, kept from its me.json while that answered", async () => {
        later()
        reddit['page:comments'] = () => page(tabPage([card('t1_live')], { name: '' }))
        expect((await lookup(['t1_live'])).names).toEqual(['t1_live'])
        // Another id: another account
        later()
        reddit['page:comments'] = () => page(tabPage([card('t1_live')], { name: '', reader: 't2_carol1' }))
        expect((await failing(['t1_live'])).error).toBe(VIEWER_SIGNED_OUT)
    })

    it('with no name on the page and no id kept, the page is no read of the account, and nothing is judged by it', async () => {
        local().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
        later()
        reddit['page:comments'] = () => page(tabPage([card('t1_live')], { name: '' }))
        const { error } = await failing(['t1_live'])
        expect(error).toContain('no reader named')
        // The refused JSON's lookup failed first
        expect(local().viewer_lookup_consecutive_failures).toBe(2)
    })

    it('keeps no id from a me.json that names another account', async () => {
        await disconnectViewer()
        connect()
        reddit.me = () => json(200, { data: { name: 'carol', id: 'carol1' } })
        reddit['json:comments'] = () => listing([mine('t1_live')])
        expect((await failing(['t1_live'])).error).toBe(VIEWER_SIGNED_OUT)
        expect(local().viewer_identity).not.toHaveProperty('id')
    })

    it("a redirect that lands without its marker, so without its cookies, is no read of the account's, and no sign-out", async () => {
        later()
        // As nobody: the page that came reads signed out
        const unmarked = () => ({
            ...page(tabPage([card('t1_live')], { signedIn: false })),
            redirected: true,
            url: `https://www.reddit.com/user/${USER}/comments/`,
        })
        reddit['page:comments'] = unmarked
        expect((await failing(['t1_live'])).error).toContain('refused the page: redirect')
        expect(local().error_status).not.toBe(VIEWER_SIGNED_OUT)
        expect(local().viewer_identity.result).not.toBe('signed_out')
        // Every tab so: Reddit refusing its pages, so the account rests as before
        expect(local().viewer_rest).toMatchObject({ token: TOKEN })
        // A redirect that keeps its marker is read as ever
        delete local().viewer_rest
        later()
        reddit['page:comments'] = url => ({ ...page(tabPage([card('t1_live')])), redirected: true, url })
        expect((await lookup(['t1_live'])).names).toEqual(['t1_live'])
    })

    it('the control profile read as nobody is no sign of a shadowban, and says the account is signed out', async () => {
        later()
        reddit['page:comments'] = () => res(404, '')
        reddit['page:submitted'] = () => res(404, '')
        reddit['page:control'] = () => page(tabPage([], { signedIn: false }))
        expect((await failing(['t1_live'])).error).toBe(VIEWER_SIGNED_OUT)
        expect(local().error_status).toBe(VIEWER_SIGNED_OUT)
        // Read as the account, it is one, as on its JSON
        later()
        reddit['page:control'] = () => page(tabPage([]))
        expect((await failing(['t1_live'])).error).toBe('profile_publicly_empty')
        // Missing too: Reddit refusing its pages, so the account rests as before
        later()
        reddit['page:control'] = () => res(404, '')
        expect((await failing(['t1_live'])).error).toContain('request failed: 404')
        expect(local().viewer_rest).toMatchObject({ token: TOKEN })
    })

    it('the control profile refused, or read with no reader named and no id kept, says nothing, and rests nothing', async () => {
        reddit['page:comments'] = () => res(404, '')
        reddit['page:submitted'] = () => res(404, '')
        reddit['page:control'] = blockPage
        later()
        expect((await failing(['t1_live'])).error).toContain('request failed: 404')
        expect(local().viewer_rest).toBeUndefined()
        local().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
        reddit['page:control'] = () => page(tabPage([], { name: '' }))
        later()
        expect((await failing(['t1_live'])).error).toContain('request failed: 404')
        expect(local().error_status).not.toBe('profile_publicly_empty')
        expect(local().viewer_rest).toBeUndefined()
    })

    it('a login cookie that has expired is signed out, with nothing asked', async () => {
        connect([cookie('reddit_session', 'B-SESSION', { expirationDate: 1000 })])
        later()
        const { error, made } = await failing(['t1_live'])
        expect(error).toBe(VIEWER_SIGNED_OUT)
        expect(made).toEqual([])
    })
})

// --- Its listings from its pages ---

describe('its listings from its pages', () => {
    beforeEach(() => refuse())

    it('judges each item as its JSON did: listed is live, missing is read on its own page, older than the page says nothing', async () => {
        later()
        const NEWER = T0 - 10 * MIN
        // Ids grow with time, as Reddit's do: the page ends at t1_a1, so t1_1
        // is older than all it shows
        reddit['page:comments'] = () =>
            page(tabPage([card('t1_zz9', { created: NEWER }), card('t1_live')], { after: 't1_a1' }))
        reddit['page:item'] = url => (url.includes('gone') ? itemGone('t1_gone') : itemLive('t1_hid1'))
        // Its older pages, read at this first check on its pages, go on past
        // t1_1's place: a batch that ends a tab would cover it (review 2's M7)
        reddit['page:batch'] = () => page(profileBatch([card('t1_b1')], { after: encodeURIComponent(b64('t1_a1')) }))
        const ids = ['t1_zz9', 't1_live', 't1_gone', 't1_hid1', 't1_1']
        // t1_gone and t1_hid1 lie above the page's end, missing: a removal, and
        // one in a community hidden from the profile
        const { results, made } = await lookup(ids)
        const byName = Object.fromEntries(results.map(r => [r.data.name, r.data]))
        expect(Object.keys(byName).sort()).toEqual(['t1_gone', 't1_hid1', 't1_live', 't1_zz9'])
        expect(byName.t1_live).toMatchObject({ author: USER, _public_view: true })
        expect(byName.t1_gone).toMatchObject({ author: '[deleted]', body: '[removed]', is_robot_indexable: false })
        expect(byName.t1_hid1).toMatchObject({ author: USER, is_robot_indexable: true })
        // Their own pages as the second account, its partial deciding each
        expect(made.filter(kind => kind === 'page:item')).toHaveLength(2)
        expect(local().viewer_page_verdicts).toMatchObject({ t1_gone: { v: 'removed' }, t1_hid1: { v: 'live' } })
        // Not its JSON's cache
        expect(local().viewer_item_verdicts).toBeUndefined()
        expect(await logLines('second account: 2 page reads of 2 due (1 live, 1 removed, 0 unknown)')).toHaveLength(1)
        expect(await logLines(', from its profile pages')).toHaveLength(1)
    })

    // Review 2's M7: as its JSON's walk ends, after null, and the logged-out
    // reader takes a page with no cursor (new.ts addPage)
    it('covers an item older than every card its tab shows where an empty batch ends the tab, and finds it removed', async () => {
        reddit['page:comments'] = () => page(tabPage([card('t1_new'), card('t1_mid')], { after: 't1_mid' }))
        reddit['page:batch'] = () => batch([])
        reddit['page:item'] = url => (isItem(url, 't1_0') ? itemGone('t1_0') : itemLive('t1_x'))
        at(T0 + MIN)
        const { results, made } = await lookup(['t1_new', 't1_mid', 't1_0'])
        expect(results.find(r => r.data.name === 't1_0')?.data).toMatchObject({
            author: '[deleted]',
            body: '[removed]',
        })
        expect(made).toEqual(['page:comments', 'page:batch', 'page:item'])
        expect(local()[VIEWER_PAGES_KEY].older.coverage).toMatchObject({ t1: 0 })
        // and by that read till the next, no batch read again meanwhile
        at(T0 + 2 * MIN)
        expect((await lookup(['t1_new', 't1_mid', 't1_0'])).made).not.toContain('page:batch')
    })

    it("takes a post card's removal mark for a removal, and reads a young post's own page, held being removed", async () => {
        later()
        reddit['page:submitted'] = () =>
            page(
                tabPage([postCard('t3_held1'), postCard('t3_rem1', { removed: true })], {
                    route: 'profile_posts',
                }),
            )
        reddit['page:item'] = () =>
            page(
                `<html><body><shreddit-post id="t3_held1" author="${USER}" post-title="A post">` +
                    '<div slot="post-removed-banner">Post is awaiting moderator approval.</div></shreddit-post></body></html>',
            )
        const { results, made } = await lookup(['t3_held1', 't3_rem1'])
        expect(results.map(r => [r.data.name, r.data.is_robot_indexable])).toEqual([
            ['t3_held1', false],
            ['t3_rem1', false],
        ])
        expect(made).toEqual(['page:submitted', 'page:item'])
    })

    it('reads the older pages at most every 10 minutes, and between them judges the items past the first page by the last read', async () => {
        const OLD = T0 - 30 * 60 * MIN
        // The first page ends at t1_mid; t1_a6 and t1_a5, older, are past it
        reddit['page:comments'] = () => page(tabPage([card('t1_new'), card('t1_mid')], { after: 't1_mid' }))
        reddit['page:batch'] = () => batch([card('t1_a6', { created: OLD }), card('t1_a5', { created: OLD })])
        const ids = ['t1_new', 't1_mid', 't1_a6', 't1_a5']
        const made = []
        for (let m = 1; m <= 21; m++) {
            at(T0 + m * MIN)
            const check = await lookup(ids)
            expect(check.names.sort()).toEqual([...ids].sort())
            made.push(check.made)
        }
        // At the first check on the pages, then 10 minutes on, and 10 more
        const batches = made.map((check, i) => (check.includes('page:batch') ? i + 1 : 0)).filter(Boolean)
        expect(batches).toEqual([1, 11, 21])
        for (const check of made) expect(check.filter(kind => kind === 'page:comments')).toHaveLength(1)
        expect(local()[VIEWER_PAGES_KEY]).toMatchObject({
            token: TOKEN,
            view: 'pages',
            older: { user: USER, ids: expect.arrayContaining(ids) },
        })
    })

    it("reads no older page in a check that tried its JSON, so it reads no more than its JSON's lookup", async () => {
        reddit['page:comments'] = () => page(tabPage([card('t1_new')], { after: 't1_new' }))
        at(T0 + 15 * MIN)
        const { made } = await lookup(['t1_new', 't1_0ld'])
        expect(made).toEqual(['json:comments', 'page:comments'])
    })

    it('an older batch refused keeps what the first page showed, judges nothing past it, and is told once as it starts and once read again', async () => {
        reddit['page:comments'] = () => page(tabPage([card('t1_new')], { after: 't1_new' }))
        reddit['page:batch'] = blockPage
        const ids = ['t1_new', 't1_0ld']
        for (let m = 1; m <= 12; m++) {
            at(T0 + m * MIN)
            const { names } = await lookup(ids)
            // The first page goes on; the item past it gets no verdict
            expect(names).toEqual(['t1_new'])
        }
        expect(local().viewer_lookup_consecutive_failures).toBeUndefined()
        reddit['page:batch'] = () => batch([card('t1_0ld', { created: T0 - 30 * 60 * MIN })])
        // Minute 21 tries its JSON, and reads no older page; minute 22 does
        at(T0 + 21 * MIN)
        expect((await lookup(ids)).made).not.toContain('page:batch')
        at(T0 + 22 * MIN)
        expect((await lookup(ids)).names.sort()).toEqual(ids.sort())
        expect(await logLines('second account: its older pages')).toEqual([
            '[reveddit] second account: its older pages stopped: www.reddit.com refused the page: block page',
            '[reveddit] second account: its older pages read again',
        ])
    })

    it("reads at most three pages a tab when its older pages are due, as its JSON's walk did, and none while every item is on the first", async () => {
        // Every batch has one more after it
        let n = 0
        reddit['page:comments'] = () => page(tabPage([card('t1_new')], { after: 't1_new' }))
        reddit['page:batch'] = () => {
            const id = `t1_b${9 - n++}`
            return page(
                profileFeed([card(id, { created: T0 - 30 * 60 * MIN })], { after: encodeURIComponent(b64(id)) }),
            )
        }
        later()
        // An item far below the pages: two batches after the first page, then no more
        expect((await lookup(['t1_new', 't1_0'])).made).toEqual(['page:comments', 'page:batch', 'page:batch'])
        // Due again 10 minutes on, but every item asked about is on the first page
        later(10)
        expect((await lookup(['t1_new'])).made).toEqual(['page:comments'])
    })

    it('a read of the older pages that a refusal stopped partway serves no check after it', async () => {
        const OLD = T0 - 30 * 60 * MIN
        reddit['page:comments'] = () => page(tabPage([card('t1_new')], { after: 't1_new' }))
        // Its first batch read, its second refused
        let batches = 0
        reddit['page:batch'] = () =>
            ++batches === 1
                ? page(profileFeed([card('t1_a6', { created: OLD })], { after: encodeURIComponent(b64('t1_a6')) }))
                : blockPage()
        const ids = ['t1_new', 't1_a6', 't1_0']
        at(T0 + MIN)
        // That check judges what it read
        expect((await lookup(ids)).names.sort()).toEqual(['t1_a6', 't1_new'])
        at(T0 + 2 * MIN)
        expect((await lookup(ids)).names).toEqual(['t1_new'])
        expect(local()[VIEWER_PAGES_KEY].older).toBeUndefined()
    })

    it('an item only the last read of the older pages lists, recorded removed, is no news, as the logged-out view has it', async () => {
        reddit['page:comments'] = () => page(tabPage([card('t1_new'), card('t1_mid')], { after: 't1_mid' }))
        reddit['page:batch'] = () => batch([card('t1_a5', { created: T0 - 30 * 60 * MIN })])
        const ids = ['t1_new', 't1_mid', 't1_a5']
        at(T0 + MIN)
        expect((await lookup(ids)).names).toContain('t1_a5')
        at(T0 + 2 * MIN)
        const { names } = await lookup(ids, { t1_a5: { known_removed: true } })
        expect(names.sort()).toEqual(['t1_mid', 't1_new'])
        expect((await lookup(ids, { t1_a5: { confirming: true } })).names).not.toContain('t1_a5')
        // Unrecorded, it's live by that read, as for any item it lists
        expect((await lookup(ids)).names).toContain('t1_a5')
    })

    it("leaves a card in a community it moderates to the item's own page, where only a mark of removal decides", async () => {
        later()
        const tools = '<shreddit-mod-inline-actions mod-mode></shreddit-mod-inline-actions>'
        const moderated = id =>
            card(id).replace('</shreddit-comment-action-row>', `${tools}</shreddit-comment-action-row>`)
        reddit['page:comments'] = () => page(tabPage([moderated('t1_mod1'), moderated('t1_mod2'), card('t1_live')]))
        // A moderator's view of each: one marked removed, one shown whole
        const modPage = (id, verdict) =>
            page(
                `<html><body><shreddit-comment-tree thingId="${id}"><shreddit-comment thingId="${id}" author="${USER}" mod-mode` +
                    ` moderation-verdict="${verdict}" post-id="t3_abc123" permalink="/r/pics/comments/abc123/comment/${id.slice(3)}/">` +
                    '<div slot="comment">Words</div></shreddit-comment></shreddit-comment-tree></body></html>',
            )
        reddit['page:item'] = url => (url.includes('mod1') ? modPage('t1_mod1', 'MOD_REMOVED') : modPage('t1_mod2', ''))
        const { results } = await lookup(['t1_mod1', 't1_mod2', 't1_live'])
        expect(results.map(r => [r.data.name, r.data.author])).toEqual([
            ['t1_mod1', '[deleted]'],
            ['t1_live', USER],
        ])
    })
})

// --- Items on their own pages ---

describe('items read on their own pages', () => {
    beforeEach(() => refuse())

    it("read no more pages a check than its JSON's ten thread reads, a comment's partial and its page counted apart", async () => {
        later()
        // Each partial unreadable, so each comment takes its partial and its page
        reddit['page:item'] = () => page('<html><body>nothing here</body></html>')
        const ids = Array.from({ length: 12 }, (_, i) => `t1_g${i}`)
        reddit['page:comments'] = () => page(tabPage([card('t1_zzzz')]))
        const { made } = await lookup(['t1_zzzz', ...ids])
        expect(made.filter(kind => kind === 'page:item')).toHaveLength(10)
    })

    // With Reddit's puzzle a comment takes three: its shorter page, its page, and
    // that once more. Ten of the items' own, met by the last, ended at 12.
    it('end where one more item could take the lookup past 16 pages, its lists counted, and go on at the next', async () => {
        later()
        CREATED = T0 - 3 * 24 * 60 * MIN
        // Two tabs three pages deep, each page with one card
        const deep = kind => [`${kind}_zzzz`, `${kind}_k1`, `${kind}_a1`]
        const next = id => ({ after: encodeURIComponent(b64(id)) })
        const cardOf = id => (id.startsWith('t3_') ? postCard(id) : card(id))
        reddit['page:comments'] = () => page(tabPage([card('t1_zzzz')], { after: 't1_zzzz' }))
        reddit['page:submitted'] = () =>
            page(tabPage([postCard('t3_zzzz')], { after: 't3_zzzz', route: 'profile_posts' }))
        reddit['page:batch'] = url => {
            const after = Buffer.from(new URL(url).searchParams.get('after'), 'base64').toString()
            const [, middle, last] = deep(after.slice(0, 2))
            return after.endsWith('zzzz')
                ? page(profileBatch([cardOf(middle)], next(middle)))
                : page(profileBatch([cardOf(last)]))
        }
        const PUZZLE =
            '<html><script>await(async e=>e+e)("abc")</script><form><input name="jsc_token" value="tok">' +
            '<input name="jsc_orig_r" value=""></form>js_challenge</html>'
        const gone = Array.from({ length: 9 }, (_, i) => `t1_m${i}`)
        reddit['page:item'] = url =>
            url.includes('js_challenge=1') ? itemGone(gone.find(id => isItem(url, id))) : page(PUZZLE)
        const ids = [...deep('t1'), ...deep('t3'), ...gone]
        const read = async () => {
            const { made } = await lookup(ids)
            const items = made.filter(kind => kind === 'page:item').length
            return [made.length - items, items, Object.keys(local().viewer_page_verdicts || {}).length]
        }
        // The lists' pages, the items', and how many items have an answer by then
        expect(await read()).toEqual([6, 9, 3])
        later()
        expect(await read()).toEqual([2, 12, 7])
        later(10)
        expect(await read()).toEqual([6, 6, 9])
    })

    it("Reddit's block page on one stops the reads, which go on with the next item at a later check", async () => {
        later()
        reddit['page:item'] = blockPage
        reddit['page:comments'] = () => page(tabPage([card('t1_zzzz')]))
        const { made } = await lookup(['t1_zzzz', 't1_g1', 't1_g2'])
        // Its partial and its page, each with the other cache mode, then stop
        expect(made.filter(kind => kind === 'page:item').length).toBeLessThanOrEqual(4)
        expect(local().viewer_page_verdicts).toMatchObject({ t1_g1: { v: 'unknown' } })
        expect(local().viewer_page_verdicts.t1_g2).toBeUndefined()
        expect(
            await logLines('page reads of 2 due (0 live, 0 removed, 1 unknown), stopped on a block page'),
        ).toHaveLength(1)
    })

    it("an item's 403, a community gated to it, says nothing of that item and stops no other", async () => {
        later()
        reddit['page:comments'] = () => page(tabPage([card('t1_zzzz')]))
        reddit['page:item'] = url =>
            url.includes('g1') ? res(403, '<html>private</html>', 'text/html') : itemLive('t1_g2')
        const { names, made } = await lookup(['t1_zzzz', 't1_g1', 't1_g2'])
        expect(names.sort()).toEqual(['t1_g2', 't1_zzzz'])
        expect(made.filter(kind => kind === 'page:item').length).toBeGreaterThanOrEqual(3)
        expect(local().viewer_page_verdicts).toMatchObject({ t1_g1: { v: 'unknown' }, t1_g2: { v: 'live' } })
    })

    it('a 429 stops the reads and starts the wait every read takes, counting no failed read', async () => {
        later()
        reddit['page:item'] = () => res(429, '')
        reddit['page:comments'] = () => page(tabPage([card('t1_zzzz')]))
        await lookup(['t1_zzzz', 't1_g1', 't1_g2'])
        expect(local().rate_limit_until).toBeGreaterThan(Date.now())
        expect(local().viewer_thread_consecutive_failures).toBeUndefined()
    })
})

// Review 4's M4 on the second account's pages: a comment read from the
// person's pages (class unknown) in an all-NSFW community, missing from the
// second account's view of the profile, its own page an over-18 gate, as an
// account with mature content off may get it (made up, as the logged-out
// view's in own_pages.test.js, under a name the extension doesn't know: one it
// knows is in over18_page.test.js). Twice in a row its page loads and says
// nothing, and from then its verdict is gated: kept 6 hours, and no failed
// cycle. It's never listed: on the person's list, but missing from the second
// account's view at every lookup, and no logged-out lookup runs while it
// checks, so no view has listed it (review 5's N1); and none of its blank
// loads is a failed read, the first included (review 5's N2).
describe('a comment of unknown class whose own page loads and says nothing (review 4’s M4)', () => {
    beforeEach(() => refuse())
    const GATE =
        '<!DOCTYPE html><html><body><shreddit-app><xpromo-age-container><h1>You must be 18+ to view this community</h1>' +
        '</xpromo-age-container></shreddit-app></body></html>'
    const NSFW = 't1_nsfw'
    const extra = {
        [NSFW]: { link_id: 't3_def456', permalink: '/r/nsfwx/comments/def456/a_title/nsfw/', class_unknown: true },
    }
    const isNsfw = url => url.includes('/nsfw')
    const failures = () => local()[VIEWER_THREAD_FAILURES_KEY]?.failures
    // Lookups a minute apart from T0: when each read the comment's page, the
    // thread-read streak after each of those, and when the warning was due
    const run = async (ids, minutes) => {
        const reads = []
        const streak = []
        const warned = []
        for (let m = 1; m <= minutes; m++) {
            at(T0 + m * MIN)
            globalThis.fetch.mockClear()
            await lookupItemsByID(ids, USER, meta(ids, extra))
            if (requests().some((kind, i) => kind === 'page:item' && isNsfw(globalThis.fetch.mock.calls[i][0]))) {
                reads.push(m)
                streak.push(failures())
            }
            if ((await lookupWarningToKeep(USER)) === VIEWER_UNAVAILABLE) warned.push(m)
        }
        return { reads, streak, warned }
    }
    beforeEach(() => {
        reddit['page:comments'] = () => page(tabPage([card('t1_live')]))
        local()[ownListKey(USER)] = {
            id: USER_ID,
            items: [
                {
                    name: NSFW,
                    created_utc: Math.floor(CREATED / 1000),
                    permalink: extra[NSFW].permalink,
                    fromPage: true,
                },
            ],
        }
    })

    // Round 5 counted its first read, a failed cycle: streak 1, then none
    it('read at minutes 1 and 31, then 6 hours on, none of its reads a failed cycle', async () => {
        reddit['page:item'] = url => (isNsfw(url) ? page(GATE) : itemLive('t1_x'))
        const { reads, streak, warned } = await run(['t1_live', NSFW], 400)
        expect(reads).toEqual([1, 31, 391])
        expect(streak).toEqual([undefined, undefined, undefined])
        expect(warned).toEqual([])
        expect(local().viewer_page_verdicts[NSFW]).toMatchObject({ v: 'unknown', h: 1, q: 2 })
        expect(local()[ownListKey(USER)].items[0]).not.toHaveProperty('listedBy')
    }, 30000)

    it('kept its 6 hours through the saves of other reads', async () => {
        // A comment in a community the profile hides, live on its own page,
        // read again every 10 to 25 minutes
        reddit['page:item'] = url => (isNsfw(url) ? page(GATE) : itemLive('t1_hid'))
        const { reads } = await run(['t1_live', NSFW, 't1_hid'], 180)
        expect(reads).toEqual([1, 31])
    }, 30000)

    // Round 5: streak 1, 2, then none, its first load counted
    it('a block page between two loads: no count toward the two, and a failed cycle, the loads none', async () => {
        reddit['page:item'] = url =>
            isNsfw(url)
                ? Date.now() >= T0 + 31 * MIN && Date.now() < T0 + 32 * MIN
                    ? blockPage()
                    : page(GATE)
                : itemLive('t1_x')
        const { reads, streak } = await run(['t1_live', NSFW], 120)
        expect(reads).toEqual([1, 31, 61])
        expect(streak).toEqual([undefined, 1, undefined])
        expect(local().viewer_page_verdicts[NSFW]).toMatchObject({ h: 1, q: 2 })
    }, 30000)

    it("with the remote option absentUnverifiedIsUnknown on, a thread without it isn't nothing: read every half hour, and the warning at the fifth", async () => {
        local()[NEWS_CACHE_KEY] = {
            feed: { messages: [], options: { mechanisms: { absentUnverifiedIsUnknown: 'on' } } },
            lastFetched: Date.now(),
        }
        reddit['page:item'] = url => (isNsfw(url) ? itemGone(NSFW) : itemLive('t1_x'))
        const { reads, warned } = await run(['t1_live', NSFW], 130)
        expect(reads).toEqual([1, 31, 61, 91, 121])
        expect(warned[0]).toBe(121)
        expect(local().viewer_page_verdicts[NSFW]).not.toHaveProperty('h')
    }, 30000)

    it("another comment's reads refused till the warning, then deleted by its author: the warning goes with the next lookup, the gated verdict all that's left", async () => {
        reddit['page:item'] = url => (isNsfw(url) ? page(GATE) : blockPage())
        const { warned } = await run(['t1_live', NSFW, 't1_xx'], 121)
        expect(warned).toEqual([121])
        expect(failures()).toBe(5)
        // t1_xx gone from the person's list
        at(T0 + 122 * MIN)
        await lookupItemsByID(['t1_live', NSFW], USER, meta(['t1_live', NSFW], extra))
        expect(failures()).toBeUndefined()
        expect(await lookupWarningToKeep(USER)).toBeNull()
    }, 30000)

    // Until round 7 the two loads that gate it started again
    it("a page that shows it between two that say nothing: this account could see it, so from then its page saying nothing is a failed cycle every half hour, never gated, and the warning comes at the fifth (the runs review's B)", async () => {
        reddit['page:item'] = url =>
            isNsfw(url)
                ? Date.now() >= T0 + 31 * MIN && Date.now() < T0 + 32 * MIN
                    ? itemLive(NSFW)
                    : page(GATE)
                : itemLive('t1_x')
        // Live at 31, read again an eighth of its age on, as a young comment
        // is, then every half hour
        const { reads, streak, warned } = await run(['t1_live', NSFW], 180)
        expect(reads.slice(0, 2)).toEqual([1, 31])
        expect(reads).toHaveLength(7)
        expect(reads.slice(3).map((m, i) => m - reads[i + 2])).toEqual([30, 30, 30, 30])
        expect(streak).toEqual([undefined, undefined, 1, 2, 3, 4, 5])
        expect(warned[0]).toBe(reads[6])
        expect(local().viewer_page_verdicts[NSFW]).toMatchObject({ v: 'unknown' })
        expect(local().viewer_page_verdicts[NSFW]).not.toHaveProperty('h')
    }, 30000)

    it('a page that shows its thread without it still reads removed', async () => {
        later()
        reddit['page:item'] = url => (isNsfw(url) ? itemGone(NSFW) : itemLive('t1_x'))
        const { results } = await lookup(['t1_live', NSFW], extra)
        expect(results.find(result => result.data.name === NSFW)?.data).toMatchObject({ body: '[removed]' })
    })
})

// Review 5's N1 and N2 on the second account's pages. N1: a comment of
// unknown class an outside view has listed, now missing from this account's
// view, is the removal case whatever its own page shows: a page that says
// nothing is a failed read, read every half hour and never gated, and the
// warning comes at the fifth failed lookup, as in round 4. The logged-out
// view's listing counts here; another second account's doesn't, and this
// one's doesn't count signed out. N2: a load that says nothing of a comment
// no view has listed is no failed read, the first included, and a lookup
// whose only reads were such loads is no failed cycle.
describe("review 5's findings on the second account's pages", () => {
    const GATE =
        '<!DOCTYPE html><html><body><shreddit-app><xpromo-age-container><h1>You must be 18+ to view this community</h1>' +
        '</xpromo-age-container></shreddit-app></body></html>'
    // A comment in r/pics, and one in the all-NSFW r/nsfwx, both read from
    // the person's pages (class unknown)
    const C = 't1_qlst'
    const NSFW = 't1_nsfw'
    const X = 't1_xx'
    const extra = {
        [C]: { class_unknown: true },
        [NSFW]: { link_id: 't3_def456', permalink: '/r/nsfwx/comments/def456/a_title/nsfw/', class_unknown: true },
    }
    // Another second account's name, connected before
    const OTHER = 'carol'
    const isOf = (url, id) => url.includes(`/${id.slice(3)}`)
    const failures = () => local()[VIEWER_THREAD_FAILURES_KEY]?.failures
    // The person's list as the pages left it, each item with its marks
    const remember = (...items) => {
        local()[ownListKey(USER)] = {
            id: USER_ID,
            items: items.map(([name, marks]) => ({
                name,
                created_utc: Math.floor(CREATED / 1000),
                permalink: meta([name], extra)[name].permalink,
                fromPage: true,
                ...marks,
            })),
        }
    }
    const kept = name => local()[ownListKey(USER)].items.find(item => item.name === name)
    // A moderator's view: its card with the tools, its page showing it whole
    const tools = '<shreddit-mod-inline-actions mod-mode></shreddit-mod-inline-actions>'
    // verdict: what each says a moderator did, nothing or MOD_REMOVED
    const moderated = (id, verdict = '', options) =>
        card(id, options)
            .replace('moderation-verdict=""', `moderation-verdict="${verdict}"`)
            .replace('</shreddit-comment-action-row>', `${tools}</shreddit-comment-action-row>`)
    const modPage = (id, verdict = '') =>
        page(
            `<html><body><shreddit-comment-tree thingId="${id}"><shreddit-comment thingId="${id}" author="${USER}" mod-mode` +
                ` moderation-verdict="${verdict}" post-id="t3_abc123" permalink="/r/pics/comments/abc123/comment/${id.slice(3)}/">` +
                '<div slot="comment">Words</div></shreddit-comment></shreddit-comment-tree></body></html>',
        )
    // Lookups a minute apart, from minute from to minute to, of the items
    // monitoring has at each: when each read one item's own page (as the
    // second account or signed out), the thread-read streak after each, and
    // when the warning was due
    const run = async (idsAt, to, item, from = 1, more = extra) => {
        const reads = []
        const streak = {}
        const warned = []
        for (let m = from; m <= to; m++) {
            at(T0 + m * MIN)
            globalThis.fetch.mockClear()
            const ids = idsAt(m)
            await lookupItemsByID(ids, USER, meta(ids, more))
            if (
                globalThis.fetch.mock.calls.some(
                    ([url, init]) => ['page:item', 'out:item'].includes(kindOf(url, init)) && isOf(url, item),
                )
            ) {
                reads.push(m)
            }
            streak[m] = failures()
            if ((await lookupWarningToKeep(USER)) === VIEWER_UNAVAILABLE) warned.push(m)
        }
        return { reads, streak, warned }
    }

    describe('a comment an outside view listed, then missing, its own page saying nothing (N1)', () => {
        it("listed by it until minute 20, its page then Reddit's front page: a failed lookup every half hour, never gated, and the warning at the fifth, as in round 4", async () => {
            await refuse()
            remember([C])
            reddit['page:comments'] = () =>
                page(tabPage([...(Date.now() < T0 + 20 * MIN ? [card(C)] : []), card('t1_live')]))
            reddit['page:item'] = url => (isOf(url, C) ? page(FRONT_PAGE) : itemLive('t1_x'))
            const set = vi.spyOn(browserMock.storage.local, 'set')
            const { reads, streak, warned } = await run(() => ['t1_live', C], 150, C)
            expect(reads).toEqual([20, 50, 80, 110, 140])
            expect(reads.map(m => streak[m])).toEqual([1, 2, 3, 4, 5])
            expect(warned[0]).toBe(140)
            expect(local().viewer_page_verdicts[C]).toMatchObject({ v: 'unknown' })
            expect(local().viewer_page_verdicts[C]).not.toHaveProperty('h')
            expect(kept(C)).toMatchObject({ listedBy: VIEWER })
            expect(kept(C)).not.toHaveProperty('listedOut')
            // Marked once, as it first lists it, and not at each lookup after
            expect(set.mock.calls.filter(([items]) => ownListKey(USER) in items)).toHaveLength(1)
        }, 30000)

        it('listed by the logged-out view before it connected, and never by it: its loads saying nothing failed reads here too, and the warning at the fifth', async () => {
            delete local()[VIEWER_KEY]
            remember([C])
            reddit['out:comments'] = () => res(200, thingIdEl(C) + thingIdEl('t1_live'))
            await lookupItemsByID(['t1_live', C], USER, meta(['t1_live', C], extra))
            expect(kept(C)).toMatchObject({ listedOut: true })
            connect()
            await refuse()
            reddit['page:item'] = url => (isOf(url, C) ? page(FRONT_PAGE) : itemLive('t1_x'))
            const { reads, streak, warned } = await run(() => ['t1_live', C], 130, C)
            expect(reads).toEqual([1, 31, 61, 91, 121])
            expect(reads.map(m => streak[m])).toEqual([1, 2, 3, 4, 5])
            expect(warned[0]).toBe(121)
            expect(kept(C)).not.toHaveProperty('listedBy')
        }, 30000)

        it('listed only by another second account: not listed here, so gated after two loads, and no failed lookup', async () => {
            await refuse()
            remember([C, { listedBy: OTHER }])
            reddit['page:item'] = url => (isOf(url, C) ? page(FRONT_PAGE) : itemLive('t1_x'))
            const { reads, streak, warned } = await run(() => ['t1_live', C], 150, C)
            expect(reads).toEqual([1, 31])
            expect(reads.map(m => streak[m])).toEqual([undefined, undefined])
            expect(warned).toEqual([])
            expect(local().viewer_page_verdicts[C]).toMatchObject({ v: 'unknown', h: 1, q: 2 })
            expect(kept(C)).toMatchObject({ listedBy: OTHER })
        }, 30000)

        // F4's hint says its page may be the over-18 page, as its thread may
        // have been marked NSFW since the logged-out view listed it: that
        // listing doesn't undo it, as it did in round 6 (the runs review's A)
        it("signed out, in a community with NSFW threads on the list (F4's hint), listed by the logged-out view until minute 20, its page then Reddit's front page: gated at its first load, as in round 4, with no failed read and no warning", async () => {
            delete local()[VIEWER_KEY]
            remember([C])
            reddit['out:comments'] = () =>
                res(200, (Date.now() < T0 + 20 * MIN ? thingIdEl(C) : '') + thingIdEl('t1_live'))
            reddit['out:item'] = url => (isOf(url, C) ? res(200, FRONT_PAGE) : blockPage())
            const hinted = { [C]: { class_unknown: true, nsfw_community: true } }
            const streak = []
            const reads = []
            for (let m = 1; m <= 150; m++) {
                at(T0 + m * MIN)
                globalThis.fetch.mockClear()
                await lookupItemsByID(['t1_live', C], USER, meta(['t1_live', C], hinted))
                if (
                    globalThis.fetch.mock.calls.some(([url, init]) => kindOf(url, init) === 'out:item' && isOf(url, C))
                ) {
                    reads.push(m)
                    streak.push(local().absent_verify_consecutive_failures)
                }
            }
            expect(reads).toEqual([20])
            expect(streak).toEqual([undefined])
            expect(local().error_status).toBeUndefined()
            expect(local().www_absent_item_verdicts[C]).toMatchObject({ v: 'unknown', h: 1 })
            expect(kept(C)).toMatchObject({ listedOut: true })
        }, 30000)

        it('listed by it in an all-NSFW community, then it disconnects: the logged-out view, which never lists it, gates it after two loads, with no failed read', async () => {
            await refuse()
            remember([NSFW])
            reddit['page:comments'] = () => page(tabPage([card(NSFW), card('t1_live')]))
            await run(() => ['t1_live', NSFW], 5, NSFW)
            expect(kept(NSFW)).toMatchObject({ listedBy: VIEWER })
            await disconnectViewer()
            reddit['out:item'] = url => (isOf(url, NSFW) ? res(200, GATE) : blockPage())
            const reads = []
            const streak = []
            for (let m = 6; m <= 160; m++) {
                at(T0 + m * MIN)
                globalThis.fetch.mockClear()
                await lookupItemsByID(['t1_live', NSFW], USER, meta(['t1_live', NSFW], extra))
                if (
                    globalThis.fetch.mock.calls.some(
                        ([url, init]) => kindOf(url, init) === 'out:item' && isOf(url, NSFW),
                    )
                ) {
                    reads.push(m)
                    streak.push(local().absent_verify_consecutive_failures)
                }
            }
            expect(reads).toEqual([6, 36])
            expect(streak).toEqual([undefined, undefined])
            expect(local().www_absent_item_verdicts[NSFW]).toMatchObject({ v: 'unknown', h: 1, q: 2 })
            expect(kept(NSFW)).not.toHaveProperty('listedOut')
        }, 30000)
    })

    // Comments in r/nsfwx no view lists, each page an over-18 gate it doesn't
    // know (made up, as review 4's M4 tests have it), and t1_xx in r/pics, also
    // missing, its page refused
    // K2: a moderator is shown a removed item whole, so neither its card nor its
    // own page says others see it: only a mark of removal does
    describe('in a community it moderates', () => {
        const P = 't3_qpst'
        const known = {}
        const modPost = id =>
            postCard(id).replace('</shreddit-post>', '<shreddit-post-mod-menu mod-mode></shreddit-post-mod-menu></shreddit-post>')
        const modPostPage = id =>
            page(
                `<html><body><shreddit-app>${profilePost(id, { author: USER, created: iso(CREATED) })}` +
                    '<shreddit-post-mod-menu mod-mode></shreddit-post-mod-menu></shreddit-app></body></html>',
            )
        // An hour old at the start: a live one's page is read again after an
        // eighth of its age, at least 10 minutes
        const AS_LIVE = [1, 11, 22, 34, 48, 64, 82, 103, 127]
        const show = (cardOf, pageOf = () => modPage(C)) => {
            reddit['page:comments'] = () => page(tabPage([...cardOf(), card('t1_live')]))
            reddit['page:item'] = url => (isOf(url, C) ? pageOf() : itemLive('t1_x'))
        }
        const from = minute => Date.now() >= T0 + minute * MIN
        beforeEach(() => refuse())

        // Until 0.0.6.9 each read of the first was a failed one, every half
        // hour, and the fifth brought the warning; the second was read twice,
        // then every 6 hours
        it.each([
            ['known to its JSON', {}, known],
            ['first seen while Reddit refused its JSON, listed by the logged-out view before', { listedOut: true }, extra],
            ['first seen since, listed by no other view', {}, extra],
        ])('a comment %s: read as often as a live one, and never a failed lookup', async (_, marks, more) => {
            remember([C, marks])
            show(() => [moderated(C)])
            const { reads, streak, warned } = await run(() => ['t1_live', C], 150, C, 1, more)
            expect(reads).toEqual(AS_LIVE)
            expect(reads.map(m => streak[m])).toEqual(AS_LIVE.map(() => undefined))
            expect(warned).toEqual([])
            expect(local().viewer_page_verdicts[C]).toMatchObject({ v: 'unknown', m: 1, l: 1 })
            expect(local().viewer_page_verdicts[C]).not.toHaveProperty('h')
        }, 30000)

        it('a post: the same', async () => {
            reddit['page:submitted'] = () => page(tabPage([modPost(P)], { route: 'profile_posts' }))
            reddit['page:item'] = url => (isOf(url, P) ? modPostPage(P) : itemLive('t1_x'))
            const { reads, streak, warned } = await run(() => ['t1_live', P], 150, P, 1, known)
            expect(reads).toEqual(AS_LIVE)
            expect(reads.map(m => streak[m])).toEqual(AS_LIVE.map(() => undefined))
            expect(warned).toEqual([])
        }, 30000)

        it("with the remote option absentUnverifiedIsUnknown on, which is about a page without the comment: the same", async () => {
            local()[NEWS_CACHE_KEY] = {
                feed: { messages: [], options: { mechanisms: { absentUnverifiedIsUnknown: 'on' } } },
                lastFetched: Date.now(),
            }
            show(() => [moderated(C)])
            const { reads, warned } = await run(() => ['t1_live', C], 150, C, 1, known)
            expect(reads).toEqual(AS_LIVE)
            expect(warned).toEqual([])
        }, 30000)

        // Whichever way Reddit shows a moderator a removal: no save has one
        it.each([
            ['its card is gone', () => [], 52],
            ['its card is marked removed', () => [moderated(C, 'MOD_REMOVED')], 52],
            ['its card stays as it was, till its page is due', () => [moderated(C)], 64],
        ])('removed at minute 52, %s: its page is read then, and says so', async (_, after, read) => {
            show(
                () => (from(52) ? after() : [moderated(C)]),
                () => modPage(C, from(52) ? 'MOD_REMOVED' : ''),
            )
            const { reads } = await run(() => ['t1_live', C], read, C, 1, known)
            expect(reads).toEqual([...AS_LIVE.filter(m => m < 52), read])
            expect(local().viewer_page_verdicts[C]).toMatchObject({ v: 'removed' })
        }, 30000)

        it("a card marked removed alone, its page not: no verdict, as only the page's mark decides", async () => {
            show(() => [moderated(C, 'MOD_REMOVED')])
            later()
            const { names } = await lookup(['t1_live', C])
            expect(names).toEqual(['t1_live'])
            expect(local().viewer_page_verdicts[C]).toMatchObject({ v: 'unknown', m: 1 })
            expect(local().viewer_page_verdicts[C]).not.toHaveProperty('l')
        })

        it('a card gone at every other check: at most one read more each time its page is due', async () => {
            show(() => (Math.round((Date.now() - T0) / MIN) % 2 ? [moderated(C)] : []))
            const { reads, warned } = await run(() => ['t1_live', C], 150, C, 1, known)
            expect(reads.length).toBeGreaterThanOrEqual(AS_LIVE.length)
            expect(reads.length).toBeLessThanOrEqual(2 * AS_LIVE.length)
            expect(warned).toEqual([])
        }, 30000)

        it("beside another comment's reads refused till the warning, which is then gone from the list: the warning goes with the next lookup, as nothing waits", async () => {
            show(() => [moderated(C)])
            const answer = reddit['page:item']
            reddit['page:item'] = url => (isOf(url, X) ? blockPage() : answer(url))
            // Two weeks old, so its page isn't due again for 6 hours
            const old = { [C]: { created_utc: Math.floor(T0 / 1000) - 14 * 86400 } }
            const { reads, warned } = await run(m => ['t1_live', C, ...(m <= 121 ? [X] : [])], 122, C, 1, old)
            expect(reads).toEqual([1])
            expect(warned).toEqual([121])
            expect(failures()).toBeUndefined()
        }, 30000)

        it('a day old, beside a new one whose page is read again and again: read when due still, an eighth of its age on', async () => {
            show(() => [moderated(C)])
            const answer = reddit['page:item']
            reddit['page:item'] = url => (isOf(url, X) ? itemLive(X) : answer(url))
            const old = { [C]: { created_utc: Math.floor(T0 / 1000) - 86400 } }
            const { reads } = await run(() => ['t1_live', C, X], 210, C, 1, old)
            expect(reads).toEqual([1, 207])
        }, 30000)

        // Its card is on the second page, read every 10 minutes. Until 0.0.6.9
        // the checks between took it as listed, so as live, and one marked
        // removed was read once each 10 minutes.
        it('further down than the first page: known for what it is between the reads of the older pages too', async () => {
            const OLD = 't1_mid'
            const created = T0 - 30 * 60 * MIN
            reddit['page:comments'] = () => page(tabPage([card('t1_new')], { after: 't1_new' }))
            reddit['page:batch'] = () => batch([moderated(OLD, from(11) ? 'MOD_REMOVED' : '', { created })])
            reddit['page:item'] = url => (isOf(url, OLD) ? modPage(OLD, from(11) ? 'MOD_REMOVED' : '') : itemLive('t1_x'))
            const more = { [OLD]: { created_utc: Math.floor(created / 1000) } }
            const lookAt = async (m, marks) => {
                at(T0 + m * MIN)
                const { results, made } = await lookup(['t1_new', OLD], { [OLD]: { ...more[OLD], ...marks } })
                const found = results.find(r => r.data.name === OLD)?.data
                return [
                    made.filter(kind => kind === 'page:batch').length,
                    made.filter(kind => kind === 'page:item').length,
                    found && (found.body === '[removed]' ? 'removed' : 'live'),
                ]
            }
            // Batches read, its own page and its partial, what it's said to be
            expect(await lookAt(1)).toEqual([1, 2, undefined])
            for (const m of [2, 3, 10]) expect(await lookAt(m)).toEqual([0, 0, undefined])
            expect(await lookAt(11)).toEqual([1, 1, 'removed'])
            for (const m of [12, 13]) expect(await lookAt(m, { confirming: true })).toEqual([0, 1, 'removed'])
        })
    })

    describe('loads saying nothing of a comment no view has listed, beside reads refused (N2)', () => {
        beforeEach(async () => {
            await refuse()
            remember([NSFW])
            reddit['page:item'] = url => (isOf(url, NSFW) ? page(GATE) : isOf(url, X) ? blockPage() : itemLive('t1_x'))
        })

        it("a lookup whose only read is such a load, first or second, is no failed cycle while another item waits: the warning at that item's fifth failed read", async () => {
            const { reads, streak, warned } = await run(m => ['t1_live', ...(m >= 16 ? [NSFW] : []), X], 121, NSFW)
            expect(reads).toEqual([16, 46])
            // t1_xx refused at 1, 31, 61, 91 and 121
            expect([1, 16, 31, 46, 61, 91, 121].map(m => streak[m])).toEqual([1, 1, 2, 2, 3, 4, 5])
            expect(warned[0]).toBe(121)
            expect(local().viewer_page_verdicts[NSFW]).toMatchObject({ v: 'unknown', h: 1, q: 2 })
        }, 30000)

        it("another comment's reads refused till the warning, then deleted by its author as a new one's page first loads and says nothing: the warning goes with that lookup", async () => {
            const { warned, streak } = await run(m => ['t1_live', ...(m > 121 ? [NSFW] : [X])], 122, NSFW)
            expect(warned).toEqual([121])
            expect(streak[121]).toBe(5)
            expect(streak[122]).toBeUndefined()
            expect(local().viewer_page_verdicts[NSFW]).toMatchObject({ v: 'unknown', q: 1 })
            expect(local().viewer_page_verdicts[NSFW]).not.toHaveProperty('h')
        }, 30000)
    })
})

// --- Its pages refused too ---

describe('its pages refused too', () => {
    beforeEach(() => refuse())

    it('rest the account as before, the logged-out view checking meanwhile, its warning at the fifth failed lookup', async () => {
        later()
        reddit['page:comments'] = blockPage
        reddit['page:submitted'] = blockPage
        const { error } = await failing(['t1_live'])
        expect(error).toContain('www.reddit.com refused the page: block page')
        expect(local().viewer_rest).toMatchObject({ token: TOKEN })
        expect(local().viewer_lookup_consecutive_failures).toBe(2)
        const warnings = []
        for (let i = 3; i <= 6; i++) {
            later()
            const { names, made } = await lookup(['t1_live'])
            expect(names).toEqual(['t1_live'])
            expect(asViewer(made)).toEqual([])
            expect(loggedOut(made).length).toBeGreaterThan(0)
            warnings.push(local().error_status)
        }
        expect(warnings).toEqual([undefined, undefined, VIEWER_UNAVAILABLE, VIEWER_UNAVAILABLE])
        // Once that rest is over its pages are read again, its JSON tried first
        // as its own rest has run out too, with me.json, as half an hour has gone
        at(Date.now() + 31 * MIN)
        reddit['page:comments'] = () => page(tabPage([card('t1_live')]))
        reddit['json:comments'] = forbidden
        const { made } = await lookup(['t1_live'])
        expect(made).toEqual(['me', 'json:comments', 'page:comments'])
    })

    it.each([
        ['a 401', () => res(401, '')],
        ['a 503', () => res(503, '')],
    ])("%s on its pages doesn't rest the account", async (_, answer) => {
        later()
        reddit['page:comments'] = answer
        expect((await failing(['t1_live'])).error).toContain('second-account lookup failed')
        expect(local().viewer_rest).toBeUndefined()
    })
})

// --- A view's cached live, and the switch ---

describe('a removal one of its views recorded, when the other checks again', () => {
    it("its JSON back reads again an item its pages recorded removed meanwhile, not trusting its own cached 'live'", async () => {
        // Its JSON read t1_hid1 live on its thread (hidden from the profile):
        // two days old, so that 'live' would serve six hours
        const OLD = Math.floor((T0 - 48 * 60 * MIN) / 1000)
        local().viewer_item_verdicts = { t1_hid1: { v: 'live', t: T0 - 5 * MIN } }
        await refuse(['t1_live', 't1_hid1'])
        // On the pages: its own page says removed, and monitoring records it
        reddit['page:item'] = () => itemGone('t1_hid1')
        later()
        await lookup(['t1_live', 't1_hid1'])
        // The JSON back, the removal recorded meanwhile
        at(T0 + 16 * MIN)
        reddit['json:comments'] = () => listing([mine('t1_live')])
        reddit['json:thread'] = () =>
            json(200, [{ data: { children: [{ data: { name: 't3_abc123' } }] } }, { data: { children: [] } }])
        const recorded = Math.floor((T0 + 5 * MIN) / 1000)
        const { names, made } = await lookup(['t1_live', 't1_hid1'], {
            t1_hid1: { known_removed: true, removal_recorded_utc: recorded, created_utc: OLD },
        })
        // Read again on its JSON thread, which says removed: no false approval
        expect(made).toContain('json:thread')
        expect(names).toContain('t1_hid1')
        expect(local().viewer_item_verdicts.t1_hid1).toMatchObject({ v: 'removed' })
        expect(local()[VIEWER_PAGES_KEY]).toMatchObject({ view: 'json', since: around(T0 + 16 * MIN) })
        // A 'live' cached since the switch is reused, as any is
        later()
        globalThis.fetch.mockClear()
        local().viewer_item_verdicts.t1_hid1 = { v: 'live', t: Date.now() }
        const again = await lookup(['t1_live', 't1_hid1'], {
            t1_hid1: { known_removed: true, removal_recorded_utc: recorded, created_utc: OLD },
        })
        expect(again.made).not.toContain('json:thread')
    })
})

// --- Whole checks ---

describe('whole checks on its pages', () => {
    const checkAt = async t => {
        at(t)
        const sync = __getSyncStorage()
        delete sync.last_check
        globalThis.fetch.mockClear()
        await checkForChanges()
        await vi.waitFor(() => expect(sync.last_check).toBeDefined(), { timeout: 5000, interval: 5 })
        const made = requests()
        delete local().rate_limit_until
        return made
    }

    it("move the status line on with no warning, and never read more a check than its JSON's lookup did", async () => {
        reddit.own = () => listing([mine('t1_live'), mine('t3_p1', { title: 't', link_id: undefined })])
        reddit['json:comments'] = forbidden
        reddit['json:submitted'] = forbidden
        await checkAt(T0)
        expect(rest()).toMatchObject({ refusals: 1 })
        reddit['page:submitted'] = () => page(tabPage([postCard('t3_p1')], { route: 'profile_posts' }))
        reddit['page:item'] = url => (url.includes('/comments/p1/') ? page('<html></html>') : itemLive('t1_x'))
        const viewerReads = []
        for (let m = 1; m <= 40; m++) {
            const made = await checkAt(T0 + m * MIN)
            viewerReads.push(asViewer(made))
            expect(loggedOut(made)).toEqual([])
        }
        expect(local()[OWN_ITEMS_CHECK_KEY]).toEqual({ user: USER, ok: around(T0 + 40 * MIN) })
        expect(local().error_status).toBeUndefined()
        // Its JSON lookup read two listings and up to ten threads a check,
        // and me.json at most every half hour
        for (const reads of viewerReads) {
            expect(
                reads.filter(kind => kind === 'page:comments' || kind === 'page:submitted').length,
            ).toBeLessThanOrEqual(2)
            expect(reads.filter(kind => kind.startsWith('json:comments')).length).toBeLessThanOrEqual(1)
            expect(reads.filter(kind => kind === 'page:item').length).toBeLessThanOrEqual(10)
            expect(reads).not.toContain('me')
        }
        // Its JSON tried at 15 and 45 minutes after the refusal: one more
        // listing read each, in place of nothing
        expect(viewerReads.map((reads, i) => (reads.includes('json:comments') ? i + 1 : 0)).filter(Boolean)).toEqual([
            15,
        ])
    })

    it('lets the personal archive pass over the second account while its JSON rests, as watching reads JSON', async () => {
        const { isViewerJsonRefused } = await import('../../src/src/viewer-lookup')
        expect(await isViewerJsonRefused()).toBe(false)
        await refuse()
        expect(await isViewerJsonRefused()).toBe(true)
    })
})

// --- Its older pages, past the first three (decisions 2, 4 and 6, the owner, 12-19) ---

describe('its older pages past the first three', () => {
    beforeEach(() => refuse())
    const OLD = () => T0 - 30 * 60 * MIN
    // alice's comments tab: t1_new on its first page, then a batch a card,
    // each older than the one before, then an empty batch, the tab's end. Ids
    // grow with time, as Reddit's do: t1_1 is older than every card.
    const chain = Array.from({ length: 7 }, (_, i) => `t1_${(900 - i).toString(36)}`)
    const OLDEST = 't1_1'
    const ids = ['t1_new', ...chain, OLDEST]
    const afterOf = url => Buffer.from(new URL(url).searchParams.get('after') || '', 'base64').toString()
    let refusedFrom
    beforeEach(() => {
        refusedFrom = null
        reddit['page:comments'] = () => page(tabPage([card('t1_new')], { after: 't1_new' }))
        reddit['page:batch'] = url => {
            const after = afterOf(url)
            const i = after === 't1_new' ? 0 : chain.indexOf(after) + 1
            if (refusedFrom !== null && i >= refusedFrom) return blockPage()
            if (i <= 0 && after !== 't1_new') throw new Error(`unexpected batch after ${after}`)
            if (i >= chain.length) return batch([])
            return page(
                profileBatch([card(chain[i], { created: OLD() })], { after: encodeURIComponent(b64(chain[i])) }),
            )
        }
        // The oldest, gone from the tab: moderators removed it
        reddit['page:item'] = url => (isItem(url, OLDEST) ? itemGone(OLDEST) : itemLive('t1_x'))
    })
    // A lookup at minute m: its names, the batches it read by where each
    // began, and its requests
    const lookAt = async m => {
        at(T0 + m * MIN)
        const { names, made } = await lookup(ids)
        const batches = globalThis.fetch.mock.calls
            .filter(([url, init]) => kindOf(url, init) === 'page:batch')
            .map(([url]) => afterOf(url))
        return { names, made, batches }
    }

    it("reads the first three pages at each 10-minute read by default, and leaves the items past them for the popup's line", async () => {
        const reads = []
        for (let m = 1; m <= 41; m++) {
            const { names, made, batches } = await lookAt(m)
            if (batches.length) reads.push([m, batches])
            // The newest three pages' items judged, none past them
            expect(names).toEqual(expect.arrayContaining(['t1_new', chain[0], chain[1]]))
            expect(names.filter(name => chain.slice(2).includes(name) || name === OLDEST)).toEqual([])
            expect(made.filter(kind => kind.startsWith('page:') && kind !== 'page:item').length).toBeLessThanOrEqual(3)
        }
        expect(reads).toEqual([1, 11, 21, 31, 41].map(m => [m, ['t1_new', chain[0]]]))
        expect(local()[VIEWER_PAGES_KEY]).toMatchObject({ beyond: { user: USER } })
        expect(local()[VIEWER_PAGES_KEY]).not.toHaveProperty('deeper')
        // Not a warning: nothing refused
        expect(local().error_status).toBeUndefined()
    })

    it('with the choice to check older ones too, reads further down every other turn, the first three between, at most three pages a tab', async () => {
        local()[OLDER_TOO_KEY] = true
        const reads = []
        const judged = {}
        for (let m = 1; m <= 71; m++) {
            const { names, made, batches } = await lookAt(m)
            if (batches.length) reads.push([m, batches])
            judged[m] = names
            // No lookup reads more than its JSON's did: three pages a tab and
            // ten items' own pages (json-backup-build/STEP-8.md)
            expect(made.filter(kind => kind === 'page:comments' || kind === 'page:batch').length).toBeLessThanOrEqual(3)
            expect(made.filter(kind => kind === 'page:item').length).toBeLessThanOrEqual(10)
            expect(made.length).toBeLessThanOrEqual(16)
        }
        // The first three every other turn, 20 minutes apart, as the newest
        // matter most (the owner, 12-19); between them the next two batches
        // past where the last turn further down got to; at the tab's end, on
        // from the first three's end again
        expect(reads).toEqual([
            [1, ['t1_new', chain[0]]],
            [11, [chain[1], chain[2]]],
            [21, ['t1_new', chain[0]]],
            [31, [chain[3], chain[4]]],
            [41, ['t1_new', chain[0]]],
            [51, [chain[5], chain[6]]],
            [61, ['t1_new', chain[0]]],
            [71, [chain[1], chain[2]]],
        ])
        // Each turn's items judged by its read till the next, the newest at every check
        const has = (m, names) => expect(judged[m]).toEqual(expect.arrayContaining(['t1_new', ...names]))
        has(1, [chain[0], chain[1]])
        has(11, [chain[2], chain[3]])
        has(20, [chain[2], chain[3]])
        has(21, [chain[0], chain[1]])
        has(31, [chain[4], chain[5]])
        has(41, [chain[0], chain[1]])
        has(51, [chain[6], OLDEST])
        has(61, [chain[0], chain[1]])
        has(71, [chain[2], chain[3]])
        expect(judged[11]).not.toContain(chain[1])
        expect(judged[31]).not.toContain(chain[3])
        // The oldest, past the tab's end, read on its own page and found removed
        expect(judged[51]).toContain(OLDEST)
        expect(local().error_status).toBeUndefined()
    })

    it('with that choice off again, goes back to the first three at the next read', async () => {
        local()[OLDER_TOO_KEY] = true
        await lookAt(1)
        expect(local()[VIEWER_PAGES_KEY].deeper).toMatchObject({ user: USER, comments: { reader: VIEWER_ID } })
        delete local()[OLDER_TOO_KEY]
        expect((await lookAt(11)).batches).toEqual(['t1_new', chain[0]])
        expect(local()[VIEWER_PAGES_KEY]).not.toHaveProperty('deeper')
    })

    // Decision 2: as the logged-out view's warning on a profile's older pages,
    // a stopped read asked for again at the next lookup first (review 3's F1)
    it('warns at the fifth lookup in a row that left its older pages unread once asked for again, and the warning goes once they read again', async () => {
        refusedFrom = 0
        viewerCheckedLast.set(USER, true)
        try {
            const warnings = []
            const batches = []
            for (let m = 1; m <= 6; m++) {
                batches.push((await lookAt(m)).batches.length)
                warnings.push(local().error_status)
            }
            // Refused at minute 1, asked for again at 2, refused again: counted from then
            expect(batches.map(Boolean)).toEqual([true, true, false, false, false, false])
            expect(warnings).toEqual([
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                VIEWER_PAGINATION_UNAVAILABLE,
            ])
            expect(await lookupWarningToKeep(USER)).toBe(VIEWER_PAGINATION_UNAVAILABLE)
            expect(await logLines("the profile's older pages went unread")).toEqual([
                "[reveddit] second account: the profile's older pages went unread in 5 lookups in a row; its warning is up",
            ])
            // Read again at the next 10-minute read, 10 minutes after the last ask
            refusedFrom = null
            expect((await lookAt(11)).batches).toEqual([])
            expect((await lookAt(12)).batches).toEqual(['t1_new', chain[0]])
            expect(local()[VIEWER_PAGINATION_KEY]).toBeUndefined()
            expect(await lookupWarningToKeep(USER)).toBeNull()
        } finally {
            viewerCheckedLast.delete(USER)
        }
    })

    // Review 3's F1: one failed page is no refusal
    describe('a read of its older pages that stops once', () => {
        let refuseAt
        beforeEach(() => {
            refuseAt = new Set()
            const batches = reddit['page:batch']
            reddit['page:batch'] = (url, init) =>
                refuseAt.has(Math.round((now - T0) / MIN)) ? res(502, '') : batches(url, init)
            viewerCheckedLast.set(USER, true)
        })
        afterEach(() => viewerCheckedLast.delete(USER))

        it('is asked for again at the next lookup, and reads: nothing counted, and the next 10-minute read 10 minutes on', async () => {
            refuseAt = new Set([11])
            const reads = []
            const judged = {}
            for (let m = 1; m <= 23; m++) {
                const { names, batches, made } = await lookAt(m)
                if (batches.length) reads.push([m, batches])
                judged[m] = names
                expect(local()[VIEWER_PAGINATION_KEY]).toBeUndefined()
                expect(made.length).toBeLessThanOrEqual(16)
            }
            expect(reads).toEqual([
                [1, ['t1_new', chain[0]]],
                [11, ['t1_new']],
                [12, ['t1_new', chain[0]]],
                [22, ['t1_new', chain[0]]],
            ])
            // The items past the first page judged again from minute 12
            expect(judged[12]).toEqual(expect.arrayContaining([chain[0], chain[1]]))
            expect(local().error_status).toBeUndefined()
            expect(local()[VIEWER_PAGES_KEY]).not.toHaveProperty('olderFailed')
        })

        it('asked for again once only: refused again, the next read is 10 minutes on', async () => {
            refuseAt = new Set([11, 12])
            const reads = []
            for (let m = 1; m <= 23; m++) {
                const { batches } = await lookAt(m)
                if (batches.length) reads.push(m)
            }
            expect(reads).toEqual([1, 11, 12, 22])
            expect(local()[VIEWER_PAGES_KEY]).not.toHaveProperty('olderFailed')
            // Counted from minute 12 to 21, its warning from 16; read at 22
            expect(local()[VIEWER_PAGINATION_KEY]).toBeUndefined()
            expect(await logLines("the profile's older pages went unread in 5")).toHaveLength(1)
        })
    })

    it('a turn further down refused, and refused again at the next lookup, keeps its place; the next turn from the top; it warns while the turns down there stay refused', async () => {
        local()[OLDER_TOO_KEY] = true
        viewerCheckedLast.set(USER, true)
        try {
            await lookAt(1)
            // Past the first three, refused
            refusedFrom = 2
            const warnings = []
            const batches = []
            for (let m = 11; m <= 16; m++) {
                // The same page asked again in the other cache mode is one page
                batches.push([...new Set((await lookAt(m)).batches)])
                warnings.push(local().error_status)
            }
            // Asked for again at minute 12 from the same place; counted from then
            expect(batches).toEqual([[chain[1]], [chain[1]], [], [], [], []])
            expect(warnings).toEqual([
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                VIEWER_PAGINATION_UNAVAILABLE,
            ])
            expect(local()[VIEWER_PAGES_KEY].deeperRefused).toEqual({ user: USER, t: T0 + 12 * MIN })
            // The next turn from the top, which reads, the warning kept as
            // the turn down there hasn't read since
            const top = await lookAt(22)
            expect(top.batches).toEqual(['t1_new', chain[0]])
            expect(top.names).toEqual(expect.arrayContaining(['t1_new', chain[0], chain[1]]))
            expect(await lookupWarningToKeep(USER)).toBe(VIEWER_PAGINATION_UNAVAILABLE)
            // Down there again, from the place kept, read: the warning goes
            refusedFrom = null
            expect((await lookAt(32)).batches).toEqual([chain[1], chain[2]])
            expect(local()[VIEWER_PAGINATION_KEY]).toBeUndefined()
            expect(local()[VIEWER_PAGES_KEY]).not.toHaveProperty('deeperRefused')
            expect(await lookupWarningToKeep(USER)).toBeNull()
        } finally {
            viewerCheckedLast.delete(USER)
        }
    })

    // Review 3's F2: a refusal further down stands only for the person, and
    // only while there's a turn down there to take
    describe('with the choice to check older ones too, a turn further down refused', () => {
        beforeEach(() => {
            local()[OLDER_TOO_KEY] = true
            viewerCheckedLast.set(USER, true)
        })
        afterEach(() => viewerCheckedLast.delete(USER))

        it('once only, is asked for again at the next lookup from the same place, and reads: nothing counted', async () => {
            await lookAt(1)
            const batches = reddit['page:batch']
            reddit['page:batch'] = (url, init) => (now === T0 + 11 * MIN ? res(502, '') : batches(url, init))
            const reads = []
            for (let m = 11; m <= 33; m++) {
                const { batches: asked } = await lookAt(m)
                if (asked.length) reads.push([m, asked])
                expect(local()[VIEWER_PAGINATION_KEY]).toBeUndefined()
            }
            expect(reads).toEqual([
                [11, [chain[1]]],
                [12, [chain[1], chain[2]]],
                [22, ['t1_new', chain[0]]],
                [32, [chain[3], chain[4]]],
            ])
            expect(local().error_status).toBeUndefined()
        })

        it('a turn from the top that stops is asked for again from the top, and the place further down is kept', async () => {
            const batches = reddit['page:batch']
            // The top turn at minute 21: its second page, after chain[0], fails
            reddit['page:batch'] = (url, init) =>
                now === T0 + 21 * MIN && afterOf(url) === chain[0] ? res(502, '') : batches(url, init)
            const reads = []
            for (let m = 1; m <= 33; m++) {
                const { batches: asked } = await lookAt(m)
                if (asked.length) reads.push([m, asked])
            }
            expect(reads).toEqual([
                [1, ['t1_new', chain[0]]],
                [11, [chain[1], chain[2]]],
                [21, ['t1_new', chain[0]]],
                [22, ['t1_new', chain[0]]],
                [32, [chain[3], chain[4]]],
            ])
            expect(local()[VIEWER_PAGINATION_KEY]).toBeUndefined()
        })

        it('stops counting once no item asked about lies below the first three pages', async () => {
            await lookAt(1)
            refusedFrom = 2
            for (let m = 11; m <= 16; m++) await lookAt(m)
            expect(local().error_status).toBe(VIEWER_PAGINATION_UNAVAILABLE)
            // Her oldest items leave the list
            const top = ['t1_new', chain[0], chain[1]]
            const look = async m => {
                at(T0 + m * MIN)
                globalThis.fetch.mockClear()
                await lookupItemsByID(top, USER, meta(top))
            }
            for (let m = 17; m <= 21; m++) await look(m)
            // The read from the top at 22 finds nothing further down to go on to
            await look(22)
            expect(local()[VIEWER_PAGES_KEY]).not.toHaveProperty('deeper')
            expect(local()[VIEWER_PAGES_KEY]).not.toHaveProperty('deeperRefused')
            for (let m = 23; m <= 40; m++) {
                await look(m)
                expect(local()[VIEWER_PAGINATION_KEY]).toBeUndefined()
                expect(await lookupWarningToKeep(USER)).toBeNull()
            }
        })

        it("isn't counted at the lookups of another person signed in, whose items all show on their first page", async () => {
            await lookAt(1)
            refusedFrom = 2
            for (let m = 11; m <= 16; m++) await lookAt(m)
            expect(local().error_status).toBe(VIEWER_PAGINATION_UNAVAILABLE)
            // carol, on the same browser, her two items on her first page
            const CAROL = 'carol'
            const carolCard = id =>
                profileComment(id, { author: CAROL, authorId: 't2_carol1', reader: VIEWER_ID, created: iso(CREATED) })
            const items = reddit['page:item']
            reddit['page:item'] = (url, init) =>
                new URL(url).pathname === `/user/${CAROL}/comments/`
                    ? page(tabPage([carolCard('t1_c2'), carolCard('t1_c1')]))
                    : items(url, init)
            viewerCheckedLast.set(CAROL, true)
            try {
                for (let m = 17; m <= 30; m++) {
                    at(T0 + m * MIN)
                    await lookupItemsByID(['t1_c2', 't1_c1'], CAROL, meta(['t1_c2', 't1_c1']))
                    expect(local()[VIEWER_PAGINATION_KEY]).toBeUndefined()
                    expect(await lookupWarningToKeep(CAROL)).toBeNull()
                }
            } finally {
                viewerCheckedLast.delete(CAROL)
            }
        })

        it('leaves nothing counted after a lookup with no items left to check', async () => {
            await lookAt(1)
            refusedFrom = 2
            for (let m = 11; m <= 16; m++) await lookAt(m)
            expect(local()[VIEWER_PAGINATION_KEY]).toMatchObject({ failures: 5 })
            at(T0 + 17 * MIN)
            globalThis.fetch.mockClear()
            expect(await lookupItemsByID([], USER, {})).toEqual([])
            expect(globalThis.fetch).not.toHaveBeenCalled()
            expect(local()[VIEWER_PAGINATION_KEY]).toBeUndefined()
            expect(await lookupWarningToKeep(USER)).toBeNull()
        })
    })

    it('ends its count of unread lookups as its JSON answers again', async () => {
        refusedFrom = 0
        for (let m = 1; m <= 6; m++) await lookAt(m)
        expect(local()[VIEWER_PAGINATION_KEY]).toMatchObject({ token: TOKEN, failures: 5 })
        // Its rest runs out, and its JSON answers the try
        reddit['json:comments'] = () => listing(ids.map(id => mine(id)))
        at(T0 + REST + MIN)
        await lookup(ids)
        expect(rest()).toBeUndefined()
        expect(local()[VIEWER_PAGINATION_KEY]).toBeUndefined()
    })
})
