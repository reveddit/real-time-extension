// The person's own list as the last good answer gave it, how many checks in a
// row Reddit has refused it (step 4 of PLAN-IF-JSON-CLOSES-2026-12.md), and,
// while Reddit refuses it, the list read from their own profile pages in its
// place (step 5): when to switch to the pages and back, what one check reads
// of them, and the list in the JSON's shape for monitoring.ts to check. Once
// the list has had items, an empty one under a name the login check gave is no
// news, not a clean pass. Both the count and the list come from what
// monitoring's check has just read (monitoring.ts checkListing).
import browser from 'webextension-polyfill'
import { dlog, dlogSummary } from './diaglog'
import { oneAtATime } from './one-at-a-time'
import {
    failedStatus,
    flagIfRateLimited,
    isFresh,
    isRestActive,
    noteCapabilityRefused,
    noteCapabilityWorked,
    noteRateLimited,
    postponeCapabilityRest,
    readLocal,
} from './request-gates'
import { hasRedditLoginCookie, inIncognitoCopy } from './viewer'
import { CAPABILITY_REST_KEY, getRemoteMechanism, MECHANISM_OWN_LIST_PAGES } from './news'
import {
    fetchLoggedIn,
    isBlockPageByWords,
    UNCACHED_MODES,
    withDeadline,
    WWW_FETCH_TIMEOUT_MS,
} from './logged-in-fetch'
import { isLoginWallPage, loginWallLanding } from './login-wall-config'
import {
    buildCommentThreadUrl,
    classifyCommentPage,
    FetchHtml,
    fetchItemPage,
    fullnameValue,
    isCaptchaPage,
    isOldPostPage,
    isSolvedChallengeUrl,
    postPageServed,
    readOwnPostPage,
    sitePermalink,
    solveChallenge,
} from './parse_html/new'
import { newReddit } from './parse_html/common'
import {
    oldPageShows,
    ProfileCard,
    ProfileWalk,
    readerOf,
    readProfilePage,
    WalkFrom,
    walkProfilePages,
    wordsOnPage,
} from './parse_html/profile-cards'
import type { CheckVerdict } from './archive-messages'
import { getFullIDsFromPath } from './common'
import { forgetApprovals } from './storage'
import { lookupItemsByLoggedInUserWithAuth } from './reddit-auth'
import {
    endOwnTabStreaks,
    isTakenDown,
    ownTabWarned,
    publiclyInvisibleReason,
    recordOwnItemPagesOutcome,
    recordOwnTabOutcome,
    STREAK_WARN_AT,
} from './lookup-status'
import {
    EVERY_CHECK_KEY,
    OWN_PAGES_REFRESH_MS,
    REFRESH_SLACK_MS,
    refreshEveryMs,
    refreshesEveryCheck,
} from './own-pages-pace'

// --- What one check's answer says ---

// The person's own list (good), a refusal and why, or null for an answer that
// says neither: a 5xx, a 429, no answer, a timeout, another account's list.
export type OwnListAnswer = { good: true } | { refused: string } | null

export const GOOD: OwnListAnswer = { good: true }

const isGood = (answer: OwnListAnswer): boolean => !!answer && 'good' in answer

// The statuses that refuse the list. A 5xx is an outage and a 429 a rate limit.
export const REFUSED_STATUSES = new Set([401, 403, 404, 410])

// Whether a failed read of the own list was a refusal, and why: a 401, 403,
// 404 or 410, a 200 that isn't JSON, or JSON with no list. Its own test, as
// reddit-auth.ts isLoginRefusal's callers count only 401, 403 and non-JSON.
// The two reads fail in their own words. The Reddit tab's (content.ts) says
// "HTTP error! status: 403", the JSON parser's own message, or "reddit data is
// not defined". The stored cookies' (reddit-auth.ts
// lookupItemsByLoggedInUserWithAuth) says "www.reddit.com request failed:
// 403", "non-JSON listing" or "Invalid data format".
export const ownListRefusal = (failure = ''): OwnListAnswer => {
    const status = Number((/(?:status:?|request failed:) (\d{3})\b/.exec(failure) || [])[1])
    if (status) return REFUSED_STATUSES.has(status) ? { refused: String(status) } : null
    // Every browser's parser names JSON when a page comes in its place
    if (/JSON/.test(failure)) return { refused: 'not JSON' }
    if (/Invalid data format|reddit data is not defined/.test(failure)) return { refused: 'no list' }
    return null
}

// Whether an item of a listing names its author. One named "[deleted]" names
// nobody either.
const namesSomeone = (item: any): boolean => {
    const author = String((item?.data || item)?.author || '')
    return !!author && author !== '[deleted]'
}

// What a listing that came back says. taken: the check takes it for the
// person's own, as it does an empty one under a name the login check gave
// (monitoring.ts checkListing).
// - Not a list: a refusal.
// - Empty: a refusal when the last good list had items, which the check then
//   takes as no news. Else good if taken, and nothing either way under a name
//   the login check didn't give.
// - The person's own: good.
// - Items that name no author: a refusal, JSON naming nobody.
// - Another account's: nothing either way.
export const listingAnswer = async (user: string, listing: any, taken: boolean): Promise<OwnListAnswer> => {
    if (!Array.isArray(listing)) return { refused: 'no list' }
    if (!listing.length) return (await rememberedCount(user)) ? { refused: 'empty list' } : taken ? GOOD : null
    if (taken) return GOOD
    return listing.some(namesSomeone) ? null : { refused: 'names nobody' }
}

// One check's answer from what each read of it said: the Reddit tab's, then
// the stored cookies'. A good one decides, else a refusal does.
export const either = (a: OwnListAnswer, b: OwnListAnswer): OwnListAnswer => (isGood(a) || isGood(b) ? GOOD : a || b)

// --- The refused checks in a row ---

export const OWN_LIST_REFUSALS_KEY = 'own_list_refusals'

interface Refusals {
    // refused checks in a row
    n: number
    // when the first of them was counted
    since: number
    // why the last was refused
    why: string
    // when the last was counted
    at?: number
}

// One check's answer, counted as lookup-status.ts recordStreak counts: a
// refusal adds one, while the browser holds the Reddit login cookie, and only
// a good answer ends the count, and with it a switch to the profile pages (the
// own_json rest). One that says neither leaves it as it is. The saved log gets
// a line when a count starts, when the reason changes and when it ends, so a
// refusal that repeats every check writes one line in all. Counted in turn, so
// two checks at once both count. A first refusal dated ahead of now, by a
// clock since put right, is counted from now.
export const noteOwnListAnswer = async (answer: OwnListAnswer): Promise<void> => {
    if (!answer) return
    try {
        if (!isGood(answer) && !(await hasRedditLoginCookie())) return
        const ended = await oneAtATime(OWN_LIST_REFUSALS_KEY, async () => {
            const kept = await readLocal<Refusals | null>(OWN_LIST_REFUSALS_KEY, null)
            if (isGood(answer)) {
                if (!kept) return false
                await browser.storage.local.remove(OWN_LIST_REFUSALS_KEY)
                dlog('auth', `[reveddit] own list: a good answer after ${kept.n} refused checks in a row`)
                return true
            }
            const why = (answer as { refused: string }).refused
            const n = (Number(kept?.n) || 0) + 1
            const now = Date.now()
            const since = kept?.since && kept.since <= now ? kept.since : now
            await browser.storage.local.set({ [OWN_LIST_REFUSALS_KEY]: { n, since, why, at: now } })
            if (n === 1 || why !== kept?.why) {
                dlog('auth', `[reveddit] own list refused (${why}); refused checks in a row: ${n}`)
            }
            return false
        })
        // Back on the JSON: a switch only follows a count, so only a count's end ends one
        if (ended) await noteCapabilityWorked('own_json')
    } catch {
        /* ignored */
    }
}

// --- The remembered list ---

// The newest it keeps, as many as one read of the list gives
export const OWN_LIST_MAX = 100

// One item, in the JSON's own words, with its marks only where they're set:
// NSFW, quarantined, in a private community, locked, removed as the author's
// own view says, a comment's by Reddit itself (removal_reason), and out of
// search, which says removed too. opened: in a community that isn't private any
// more, by what others' view listed since (noteOpened). fromPage: first
// read on a profile page, where these marks don't all show (readOwnPages).
// cardMark: out of search only because a post card's removal mark said so,
// which a later card can take back (listedCard). pinned: known only from its
// card pinned above the others, so its neighbors by age may not be. listedOut,
// listedBy: an outside view has listed or shown it (noteListed). upAt: when a
// post's own page last said it's up, or a card first lacked the removal mark an
// earlier one had, which ends a removal others can't check (readLookupResult)
export interface RememberedItem {
    name: string
    created_utc: number
    permalink: string
    over_18?: true
    quarantine?: true
    subreddit_type?: 'private'
    opened?: true
    locked?: true
    removed_by_category?: string
    removal_reason?: string
    is_robot_indexable?: false
    cardMark?: true
    pinned?: true
    fromPage?: true
    listedOut?: true
    listedBy?: string
    upAt?: number
}

export interface RememberedList {
    // The account's id (author_fullname), '' until an item has given it
    id: string
    // Newest first
    items: RememberedItem[]
    // The JSON has given it to a version that reads Reddit's mark on a comment
    // (removal_reason), as 0.0.6.4 and earlier didn't
    marks?: true
}

// Kept by account name, in any letter case, as Reddit names are. Not under
// items_…, whose changes make the history page load again (history.tsx).
export const ownListKey = (user: string): string => `own_list_u_${user.toLowerCase()}`

const rememberedItem = (item: any): RememberedItem => ({
    name: item.name,
    created_utc: Number(item.created_utc) || 0,
    permalink: String(item.permalink || ''),
    ...(item.over_18 && { over_18: true as const }),
    ...(item.quarantine && { quarantine: true as const }),
    ...(item.subreddit_type === 'private' && { subreddit_type: 'private' as const }),
    ...(item.locked && { locked: true as const }),
    ...(item.removed_by_category && { removed_by_category: String(item.removed_by_category) }),
    ...(item.removal_reason && { removal_reason: String(item.removal_reason) }),
    ...(item.is_robot_indexable === false && { is_robot_indexable: false as const }),
})

const newestFirst = (a: RememberedItem, b: RememberedItem): number =>
    b.created_utc - a.created_utc || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0)

export const readRememberedList = (user: string): Promise<RememberedList | null> =>
    readLocal<RememberedList | null>(ownListKey(user), null)

const rememberedCount = async (user: string): Promise<number> => {
    const kept = await readRememberedList(user)
    return kept && Array.isArray(kept.items) ? kept.items.length : 0
}

// Keeps a list the check has taken for the person's own (listingAnswer said
// good), only when it differs from the one kept: checks run as often as every
// minute, and most find the list as the last one did. Only the person's own
// items go on it. Written in turn, so two checks at once can't mix their reads
// and writes. A refusal never comes here, so it never overwrites the list.
// Comments Reddit may have taken down long ago are told as an install's older
// finds are, not as news (forgetApprovals): those marked on the first list with
// its marks, and later any older than all comments on the list kept, as they come
// back into the newest 100 when a newer one is deleted. A post doesn't count: one
// pinned to the profile is on the list however old it is. That's done before the list
// is kept, so where it fails, the next check does it.
export const rememberOwnList = async (user: string, listing: any[]): Promise<void> => {
    const lower = user.toLowerCase()
    const theirs = listing
        .map(item => item?.data || item)
        .filter(item => typeof item?.name === 'string' && String(item.author).toLowerCase() === lower)
    const items = theirs.map(rememberedItem).sort(newestFirst).slice(0, OWN_LIST_MAX)
    const id = String(theirs.find(item => item.author_fullname)?.author_fullname || '')
    const key = ownListKey(user)
    try {
        await oneAtATime(key, async () => {
            const kept = await readLocal<RememberedList | null>(key, null)
            const comments = kept?.items.filter(({ name }) => name.startsWith('t1_')) ?? []
            const [last] = (comments.length ? comments : (kept?.items ?? [])).slice(-1)
            const oldest = kept?.marks ? (last?.created_utc ?? 0) : Infinity
            const before = items.filter(item => item.created_utc < oldest && isTakenDown(item.name, item))
            const names = before.map(({ name }) => name)
            if (names.length) await forgetApprovals(user, names)
            const list: RememberedList = { id: id || kept?.id || '', items, marks: true }
            if (JSON.stringify(kept) !== JSON.stringify(list)) await browser.storage.local.set({ [key]: list })
        })
    } catch {
        // The next good answer keeps it
    }
}

// --- Where the own list comes from (step 5) ---

const MINUTE_MS = 60 * 1000

// The remote option (news.ts MECHANISM_OWN_LIST_PAGES) and its dev override,
// which wins:
//   chrome.storage.local.set({ dev_own_list_pages: 'on' })  // or 'off', 'auto'
//   chrome.storage.local.remove('dev_own_list_pages')       // the remote option decides
// The second account's pages have a pair of their own (viewer-lookup.ts),
// its dev key kept here too, where the options page reads both.
export const DEV_OWN_LIST_PAGES_KEY = 'dev_own_list_pages'
export const DEV_VIEWER_PAGES_KEY = 'dev_viewer_pages'
type PagesMode = 'auto' | 'on' | 'off'
const isMode = (value: unknown): value is PagesMode => value === 'auto' || value === 'on' || value === 'off'
export const pagesMode = async (devKey: string, mechanism: string): Promise<PagesMode> => {
    const dev = await readLocal<unknown>(devKey, null)
    if (isMode(dev)) return dev
    return getRemoteMechanism(mechanism).catch(() => 'auto' as const)
}

// Decision 3's guards against a switch too early (the owner, 12-19): four
// refused checks in a row or more, whose refusals span 15 minutes, the last
// within two check intervals of now, as one older says nothing of now; and the
// page that decides read at most every half hour, whatever it says. Neither
// adds a request: the page is read in the JSON's place.
const SWITCH_AFTER_REFUSALS = 4
const SWITCH_AFTER_MS = 15 * MINUTE_MS
const SWITCH_TEST_EVERY_MS = 30 * MINUTE_MS

// While on the pages the JSON is tried once each rest runs out (request-gates
// own_json: 15 minutes, then twice as long each time), in place of a page, or
// early, at most every half hour, once the pages have failed five checks in a
// row. A try that says nothing either way is tried again after half an hour.
// Not at two checks in a row while the pages can be read: at checks half an hour
// or more apart each would take the read of what waits (WAITING, review 10).
const EARLY_TRY_AFTER = 5
const EARLY_TRY_EVERY_MS = 30 * MINUTE_MS
export const UNCLEAR_TRY_AGAIN_MS = 30 * MINUTE_MS

// While the list comes from the pages, a check says so (the popup's line)
export const OWN_PAGES_ON_KEY = 'own_list_on_pages'
const noteOnPages = async (on: boolean) => {
    try {
        const kept = await readLocal(OWN_PAGES_ON_KEY, null)
        if (on && !kept) await browser.storage.local.set({ [OWN_PAGES_ON_KEY]: { since: Date.now() } })
        if (!on && kept) {
            await browser.storage.local.remove(OWN_PAGES_ON_KEY)
            await endOwnTabStreaks()
        }
    } catch {
        /* ignored: the next check says it again */
    }
}

// What a check does for the person's own list: read it as JSON, as before; read
// the own comments page to decide a switch (test); or read the pages, trying
// the JSON first when a try is due. Pages need the remembered name and the
// browser's login cookie; without either, the JSON's login check says what's
// wrong, as before. 'off' is asked before any rest, as the feed can't end one.
export type OwnListRoute = { json: true } | { test: string } | { pages: string; tryJson?: 'due' | 'early' }

export const ownListRoute = async (options: Record<string, any> = {}): Promise<OwnListRoute> => {
    const json: OwnListRoute = { json: true }
    try {
        const mode = await pagesMode(DEV_OWN_LIST_PAGES_KEY, MECHANISM_OWN_LIST_PAGES)
        const local: any = await browser.storage.local.get({
            last_logged_in_user: '',
            [OWN_LIST_REFUSALS_KEY]: null,
            [OWN_PAGES_KEY]: null,
            [OWN_PAGES_ON_KEY]: null,
            [CAPABILITY_REST_KEY]: {},
        })
        const user = String(local.last_logged_in_user || '')
        const now = Date.now()
        const rest = local[CAPABILITY_REST_KEY]?.own_json
        const state = local[OWN_PAGES_KEY] || {}
        const refusals: Refusals | null = local[OWN_LIST_REFUSALS_KEY]
        const interval = Number(options?.interval) > 0 ? Number(options.interval) : 1
        let route: OwnListRoute = json
        if (mode === 'off' || !user) route = json
        else if (mode === 'on') route = { pages: user }
        else if (rest) {
            if (!isRestActive(rest, now) && !state.triedJson) route = { pages: user, tryJson: 'due' }
            else if (state.failed >= EARLY_TRY_AFTER && !isFresh(Number(state.earlyAt) || 0, EARLY_TRY_EVERY_MS, now)) {
                route = { pages: user, tryJson: 'early' }
            } else route = { pages: user }
        } else if (
            refusals &&
            refusals.n >= SWITCH_AFTER_REFUSALS &&
            Number(refusals.at) - refusals.since >= SWITCH_AFTER_MS &&
            isFresh(Number(refusals.at), (2 * interval + 1) * MINUTE_MS, now) &&
            !isFresh(Number(state.testAt) || 0, SWITCH_TEST_EVERY_MS, now)
        ) {
            route = { test: user }
        }
        if (route !== json && (await hasRedditLoginCookie())) return route
        if (local[OWN_PAGES_ON_KEY]) await noteOnPages(false)
    } catch {
        /* ignored: as before */
    }
    return json
}

// --- What the pages' checks keep ---

export const OWN_PAGES_KEY = 'own_pages'
type Tab = 'comments' | 'submitted'
const TABS: Tab[] = ['comments', 'submitted']
// A batch to read next: the walk's own from, the id's value its items lie
// below, and the oldest item above it (created_utc); while it fails, when it
// last did and how many times in a row (review 3's F3).
// instead: read only in place of its tab's first page, every other time that's
// due, or in a batch's turn at checks far apart, by one request, so it costs
// none (readOwnPages)
type MoreFrom = WalkFrom & { below: number; oldest?: number; failedAt?: number; fails?: number; instead?: true }
interface TabState {
    // when its first page was last read as the person, or a batch in its place
    at: number
    // it was a batch
    deeper?: true
    // where its next older batch starts, while one is wanted, kept across
    // refreshes (review 2's M6); and the ones put off while the walk goes first
    // through new items past the first page, newest first, one for each gap in
    // the list (resume; 0.0.6.3 kept a single one, by itself)
    more?: MoreFrom
    resume?: MoreFrom[]
    // its first page showed pinned posts alone; and when its refresh, due, was
    // passed over for that (tabDue)
    pins?: true
    passedOver?: number
    // the posts it showed pinned, above the others
    pinned?: string[]
    // when its first page last failed for itself, while it fails
    failedReadAt?: number
    // and how many times in a row
    fails?: number
    // its first page last came with a puzzle (a challenge), which takes a second
    // request to answer, or Reddit refused its answer too
    puzzle?: 'met' | 'refused'
    // while its batches fail, whichever is asked for: when the last one did, and
    // how many in a row
    batchFailedAt?: number
    batchFails?: number
    // when a read first said the tab ends above items the list remembers of
    // its kind and didn't show them, which only a read at a later check that
    // says so too makes gone (review 2's M2); and those items, which no check
    // looks up until that read: deleted, they'd look removed, or, where it's
    // all there was, the whole profile shadowbanned
    endAt?: number
    ended?: string[]
}
// An item whose own page says nothing, or doesn't come: since when, while
// others' came, and how many reads in a row failed
interface Silent {
    since: number
    fails: number
}
interface OwnPagesState {
    // The account it's for, in lower case; the others' are in others
    user: string
    comments: TabState
    submitted: TabState
    // Items whose removal is being counted, and when an own page last showed
    // each since its count began, or when its own page last read nothing
    seen: Record<string, number>
    tried?: Record<string, number>
    silent?: Record<string, Silent>
    // When an own page of an item last said something, whichever's
    itemAt?: number
    // The last check read the first pages, and the tab whose batch it read last
    lastFirst?: boolean
    lastMore?: Tab
    // Whose turn comes next of what else waits, by its place in WAITING
    turn?: number
    // Older posts' own pages: when one was last read, and which; of posts
    // marked removed, which was last read, and whether the last read was one
    // of theirs (review 3's F5)
    postAt: number
    postLast: string
    markedLast?: string
    markedTurn?: boolean
    // When its pages were last asked if all was deleted and didn't say so (deletedEverything)
    emptyAt?: number
    // For the browser, whichever account: checks in a row whose page reads
    // failed and why the last did, when the JSON was last tried early, when the
    // switch's test last read a page, and whether the last check tried the JSON
    // and read a page too
    failed: number
    why: string
    earlyAt: number
    testAt: number
    triedJson?: boolean
    // What the accounts signed in to before left, the last one first
    others?: Left[]
}
const placesOf = ({ more, resume }: TabState) => [more, resume].flat().filter(Boolean) as MoreFrom[]
const withPlaces = ({ more: _more, resume: _resume, ...tab }: TabState, [more, ...resume]: MoreFrom[]): TabState => ({
    ...tab,
    ...(more && { more }),
    ...(resume.length && { resume }),
})
// What's kept of an account while the person is signed in to another: the
// batches it had still to read, which no check would find again, and whose turn
// it was. Not the items being counted: one its author deletes meanwhile would
// be told as a removal.
type Left = Pick<
    OwnPagesState,
    'user' | Tab | 'lastMore' | 'turn' | 'postAt' | 'postLast' | 'markedLast' | 'markedTurn'
>
const OTHERS_MAX = 5
const left = (state: OwnPagesState): Left => {
    const { user, lastMore, turn, postAt, postLast, markedLast, markedTurn } = state
    // Its first page is read first once they're back, which gives the batch
    // after pinned posts again. Should it fail, another batch may go before it,
    // which shows none of the posts pinned.
    const tab = (kept: TabState) =>
        withPlaces(
            { at: 0, ...(kept.pinned && { pinned: kept.pinned }) },
            placesOf(kept)
                .filter(({ below }) => below)
                .map(place => ({ ...place, instead: true })),
        )
    const tabs = { comments: tab(state.comments), submitted: tab(state.submitted) }
    return { user, ...tabs, lastMore, turn, postAt, postLast, markedLast, markedTurn }
}
const accountState = (user: string) => ({
    user: user.toLowerCase(),
    comments: { at: 0 } as TabState,
    submitted: { at: 0 } as TabState,
    seen: {} as Record<string, number>,
    tried: {} as Record<string, number>,
    silent: {} as Record<string, Silent>,
    postAt: 0,
    postLast: '',
})
const readState = async (user: string): Promise<OwnPagesState> => {
    const stored = await readLocal<any>(OWN_PAGES_KEY, null)
    const browserWide = {
        failed: Number(stored?.failed) || 0,
        why: String(stored?.why || ''),
        earlyAt: Number(stored?.earlyAt) || 0,
        testAt: Number(stored?.testAt) || 0,
        triedJson: !!stored?.triedJson,
    }
    const name = user.toLowerCase()
    if (!stored?.user || stored.user === name) return { ...accountState(user), ...stored, ...browserWide }
    const others = [left({ ...accountState(stored.user), ...stored }), ...((stored.others || []) as Left[])]
    const back = others.find(other => other.user === name)
    return {
        ...accountState(user),
        ...back,
        ...browserWide,
        others: others.filter(other => other !== back).slice(0, OTHERS_MAX),
    }
}
// Each change in its turn, read again, so two checks at once lose none
const updateState = (user: string, update: (state: OwnPagesState) => void) =>
    oneAtATime(OWN_PAGES_KEY, async () => {
        const state = await readState(user)
        const before = JSON.stringify(state)
        update(state)
        if (JSON.stringify(state) !== before) await browser.storage.local.set({ [OWN_PAGES_KEY]: state })
    }).catch(() => {})

// --- Reading the person's own pages ---

// A page read with a login, as get gives it: Reddit's block page in both
// cache modes, its status, where a redirect landed, its content type, with a
// 2xx its words (status 0: no answer), and what refused it, if get can tell
// what pageFetcher can't (refused). The card reader's errors keep the
// fetch's own words, so what turned a read away is kept here: Reddit's block
// page, its login page, a challenge or captcha it won't let through, a
// refusing status, or an answer that isn't a page. A first challenge goes back
// to the reader, which solves it once, as page-verify.ts does. The person's
// own pages (ownPageFetcher) and the second account's (viewer-lookup.ts) read
// through it.
export interface PageAnswer {
    blocked: boolean
    status: number
    landed?: string
    type?: string
    html?: string
    refused?: string
}
export const pageFetcher = (get: (url: string) => Promise<PageAnswer>) => {
    let refusal = ''
    const refused = (why: string) => {
        refusal = why
        return new Error(`www.reddit.com refused the page: ${why}`)
    }
    const fetchHtml: FetchHtml = async (url, accept) => {
        refusal = ''
        const answer = await get(url)
        if (answer.blocked) throw refused('block page')
        if (answer.landed && loginWallLanding(answer.landed)) throw refused('login wall')
        if (answer.refused) throw refused(answer.refused)
        if (answer.html === undefined) {
            if (REFUSED_STATUSES.has(answer.status)) refusal = String(answer.status)
            throw new Error(`www.reddit.com request failed: ${answer.status || 'no answer'}`)
        }
        if (answer.type && !/html/i.test(answer.type)) throw refused('not HTML')
        const { html } = answer
        if (accept?.(html)) return html
        if (isLoginWallPage(html)) throw refused('login wall')
        if (isCaptchaPage(html) || (isSolvedChallengeUrl(url) && solveChallenge(html, url) !== null)) {
            throw refused('challenge page')
        }
        if (solveChallenge(html, url) !== null) refusal = 'challenge page'
        return html
    }
    return { fetchHtml, refusal: () => refusal }
}

// The person's own pages, with their login, never from the browser's cache
// (logged-in-fetch.ts UNCACHED_MODES), the body under the same deadline. A page
// may take a second request, to answer a challenge, or in the other mode where
// Reddit blocks it, but not while isSingle says so, nor in the other mode where
// once names the one to ask in, as fetchLoggedIn takes it. onRequest: at each,
// with whether it answers a challenge.
interface OwnPageAsk {
    isSingle?: () => boolean
    once?: 'usual' | 'other'
    onRequest?: (isAnswer: boolean) => void
}
const ownPageFetcher = ({ isSingle = () => false, once, onRequest }: OwnPageAsk = {}) =>
    pageFetcher(async url => {
        if (isSingle() && isSolvedChallengeUrl(url)) return { blocked: false, status: 0, refused: 'challenge page' }
        const count = () => onRequest?.(isSolvedChallengeUrl(url))
        count()
        return withDeadline(WWW_FETCH_TIMEOUT_MS, async signal => {
            const { response, blockPage } = await fetchLoggedIn(url, {
                signal,
                modes: UNCACHED_MODES,
                once,
                canRetry: () => !isSingle(),
                onRetry: count,
                isBlock: isBlockPageByWords,
            })
            if (blockPage) return { blocked: true, status: response.status }
            return {
                blocked: false,
                status: response.status,
                ...(response.redirected && { landed: response.url }),
                type: response.headers?.get?.('content-type') || '',
                ...(response.ok && { html: await response.text() }),
            }
        })
    })

// Why a read gave nothing to go by: a 429, a refusal (the fetcher's, or a page
// that came and can't be read), or an answer that says nothing (an outage, no
// answer, a timeout)
type ReadFailure = { limited: true } | { refused: string } | { unclear: string }
const failureOf = (walk: ProfileWalk, refusal: string, later: boolean): ReadFailure | undefined => {
    if (walk.status === 429) return { limited: true }
    const error = walk.error || (later ? walk.stopped : undefined)
    if (!error) return undefined
    if (refusal) return { refused: refusal }
    if (/unreadable|another account/.test(error)) return { refused: 'unreadable' }
    return { unclear: error }
}

// A name as Reddit's are, before one read from a page is kept
const REDDIT_NAME = /^[A-Za-z0-9_-]{3,20}$/

// An item's own page as its author sees it, a first challenge solved once:
// whether it was served for the item and what its element says, gone (a 404
// or 410), failed, or nothing to go by. A post in the author's own profile's
// community reads as the author's, not as the moderator's view owning it
// gives (parse_html/new.ts readOwnPostPage). old: a post's page came in old
// reddit's markup, as www sends it to an account set to old reddit, which
// shows an author their removed post as any other (review 2's M3). Of a
// comment's page in that markup only one that shows it, as theirs, counts:
// it's live to its author, removed or not (round 7's M4). words: its card,
// with what it says there, if the page shows it. Not theirs: read as another
// account, or signed out (a switch of accounts no page has told of), where it
// doesn't show the item, or as deleted, as it does a removed one to anyone but its
// author.
type AuthorPage =
    | { served: boolean; verdict: CheckVerdict; old?: true; words?: Partial<ProfileCard> }
    | 'gone'
    | 'failed'
    | 'unknown'
    | 'not theirs'
    | 'limited'
const readAsAuthor = async (
    fetchHtml: FetchHtml,
    item: RememberedItem,
    user: string,
    id: string,
    mayFollow: () => boolean,
): Promise<AuthorPage> => {
    const isPost = item.name.startsWith('t3_')
    const [post, , , subreddit = ''] = getFullIDsFromPath(item.permalink)
    // A post's whole link, as a fetch of the address without its title gets no post (reddit.md)
    const url = isPost ? newReddit + sitePermalink(item.permalink) : buildCommentThreadUrl(item.permalink, item.name)
    if (!url || !post || (isPost && post !== item.name)) return 'unknown'
    const readComment = (html: string) =>
        oldPageShows(html, item.name, user) ? 'live' : classifyCommentPage(html, item.name, 'removed')
    const served = isPost
        ? (html: string) => postPageServed(html, item.name)
        : (html: string) => readComment(html) !== 'unknown'
    try {
        const html = await fetchItemPage(fetchHtml, url, served, mayFollow)
        const asAuthor = subreddit.toLowerCase() === `u_${user.toLowerCase()}`
        // A comment is live to its author, removed or not; [deleted], or its
        // thread without it
        const verdict = isPost
            ? readOwnPostPage(html, item.name, false, asAuthor).verdict
            : readComment(html) === 'live'
              ? 'live'
              : 'deleted'
        const isServed = served(html)
        if (verdict === 'deleted' || !isServed) {
            const who = readerOf(readProfilePage(html), user, id)
            if (who === 'another account' || who === 'signed out') return 'not theirs'
        }
        return {
            served: isServed,
            verdict,
            ...(isPost && isOldPostPage(html, item.name) && { old: true as const }),
            words: wordsOnPage(html, item.name),
        }
    } catch (err) {
        const status = failedStatus(err)
        if (status === 404 || status === 410) return 'gone'
        if (status === 429) return 'limited'
        // A 403 that isn't Reddit's block page, or a login page, is the page's
        // own answer, as for a private community the person isn't in
        return status === 403 || /login wall/.test(String(err)) ? 'unknown' : 'failed'
    }
}

// --- The own list, kept up to date by the pages ---

// What one page or batch showed of a tab: its cards, and the ids it covers,
// from floor (an id's value) up to below, but for those pinned, which a batch
// doesn't show
interface Shown {
    kind: 't1_' | 't3_'
    cards: Map<string, ProfileCard>
    floor: number
    below: number
    pinned?: string[]
}

// A card on the list. Marks a page doesn't show stay as known: a lock (a card
// without one says nothing, decision 6), NSFW, quarantine, a private
// community, and a removal, until what gave it says otherwise: the JSON, or for
// a post its own page too (removed_by_category, removal_reason,
// is_robot_indexable), or for a private community others' view (noteOpened). A
// card's removal mark (has-post-removal) says removed, never whose removal it
// was, and is the card's own (cardMark): a later card of the post with its
// overflow menu and no mark takes it back, as Reddit does once the post is
// approved (review 2's M1). A card without the menu says nothing.
const listedCard = (card: ProfileCard, before: RememberedItem | undefined): RememberedItem => {
    const kept = before?.is_robot_indexable === false && !before.cardMark
    const marked = card.is_robot_indexable === false || (!card.overflowMenu && !!before?.cardMark)
    const upAt = marked ? undefined : before?.cardMark ? Date.now() : before?.upAt
    return {
        name: card.name,
        created_utc: card.created_utc || before?.created_utc || 0,
        permalink: before?.permalink || card.permalink,
        ...((before?.over_18 || card.over_18) && { over_18: true as const }),
        ...(before?.quarantine && { quarantine: true as const }),
        ...((before?.subreddit_type || card.subreddit_type) === 'private' && { subreddit_type: 'private' as const }),
        ...(before?.opened && { opened: true as const }),
        ...((before?.locked || card.locked) && { locked: true as const }),
        ...(before?.removed_by_category && { removed_by_category: before.removed_by_category }),
        ...(before?.removal_reason && { removal_reason: before.removal_reason }),
        ...((kept || marked) && { is_robot_indexable: false as const }),
        ...(!kept && marked && { cardMark: true as const }),
        ...(card.stickied && (!before || before.pinned) && { pinned: true as const }),
        ...((before ? before.fromPage : true) && { fromPage: true as const }),
        ...(before?.listedOut && { listedOut: true as const }),
        ...(before?.listedBy && { listedBy: before.listedBy }),
        ...(upAt && { upAt }),
    }
}

interface ListChanges {
    shown: Shown[]
    // deleted, as their own pages say
    gone: Set<string>
    // older posts' own pages: removed or not
    removals: Map<string, boolean>
    // the account's id, where the list has none
    id?: string
}

// Applies one check's reads to the list kept, in its turn, and gives the list:
// cards read go on it, newest first, at most 100; an item a page covered and
// didn't show is gone from what its author sees (deleted), as from the JSON's
// list, and so is one its own page says is
const updateOwnList = async (user: string, changes: ListChanges): Promise<RememberedList> => {
    const key = ownListKey(user)
    const apply = (kept: RememberedList | null): RememberedList => {
        const items = new Map((kept?.items || []).map(item => [item.name, item]))
        for (const { kind, cards, floor, below, pinned } of changes.shown) {
            for (const [name] of items) {
                if (!name.startsWith(kind) || cards.has(name) || pinned?.includes(name)) continue
                const value = fullnameValue(name)
                if (value >= floor && value < below) items.delete(name)
            }
            for (const card of cards.values()) items.set(card.name, listedCard(card, items.get(card.name)))
        }
        for (const name of changes.gone) items.delete(name)
        for (const [name, removed] of changes.removals) {
            const item = items.get(name)
            if (!item) continue
            // The post's own page says it now. A removal its card showed first
            // stays the card's to take back too, as Reddit takes the card's
            // mark off once the post is approved (review 2's M1); its own page
            // read hourly for it (review 3's F5) doesn't change that.
            const { is_robot_indexable: _out, removed_by_category: _by, cardMark: _card, upAt: _up, ...rest } = item
            items.set(
                name,
                removed
                    ? {
                          ...rest,
                          ...(_by && { removed_by_category: _by }),
                          is_robot_indexable: false as const,
                          ...(_card && { cardMark: true as const }),
                      }
                    : { ...rest, upAt: Date.now() },
            )
        }
        return {
            id: kept?.id || changes.id || '',
            items: [...items.values()].sort(newestFirst).slice(0, OWN_LIST_MAX),
            ...(kept?.marks && { marks: true as const }),
        }
    }
    try {
        return await oneAtATime(key, async () => {
            const kept = await readLocal<RememberedList | null>(key, null)
            const list = apply(kept)
            if (JSON.stringify(kept) !== JSON.stringify(list)) await browser.storage.local.set({ [key]: list })
            return list
        })
    } catch {
        return apply(await readRememberedList(user))
    }
}

// The comments an outside view has listed or shown at some check, for reads of
// their own pages (review 5's N1): only a comment no view has listed is gated
// where its page says nothing, and one listed and now missing is the removal
// case (page-verify.ts, viewer-lookup.ts). Each view marks what it lists here,
// on the list's item, so a mark goes with its item; the list is written only
// when a mark is new. The logged-out view's listing counts for every check;
// the second account's (token: its name in lower case) only for its own
// reads, as one that sees mature content lists what no one signed out sees.
// Gives the items marked for that view.
export const noteListed = async (user: string, shown: string[], token = ''): Promise<Set<string>> => {
    const key = ownListKey(user)
    const marked = (item: RememberedItem) => (token ? item.listedBy === token : !!item.listedOut)
    const now = new Set(shown)
    const list = await oneAtATime(key, async () => {
        const kept = await readLocal<RememberedList | null>(key, null)
        if (!kept || !Array.isArray(kept.items) || !kept.items.some(item => now.has(item.name) && !marked(item))) {
            return kept
        }
        const items = kept.items.map(item =>
            !now.has(item.name) || marked(item)
                ? item
                : token
                  ? { ...item, listedBy: token }
                  : { ...item, listedOut: true as const },
        )
        await browser.storage.local.set({ [key]: { ...kept, items } }).catch(() => null)
        return { ...kept, items }
    }).catch(() => null)
    return new Set(
        (Array.isArray(list?.items) ? list.items : [])
            .filter(item => item.listedOut || (token && item.listedBy === token))
            .map(item => item.name),
    )
}

// A community that was private when Reddit began to refuse the JSON may open
// again while Reddit refuses it. No page of the person's says so, and the mark
// would leave their items there unchecked, new ones too (the max review of
// 0.0.6.9). An outside view that lists one of them shows it, so the mark goes
// from all of them (opened). Whether others can see them isn't certain from then
// on, as the community may close once more, or that view be a second account
// that's one of its members: they count as of unknown class (jsonItem).
// listed: the items marked private that a view lists in this check.
export const noteOpened = async (user: string, listed: string[]): Promise<void> => {
    if (!listed.length) return
    const key = ownListKey(user)
    const communityOf = (item: RememberedItem) => getFullIDsFromPath(item.permalink)[3]?.toLowerCase()
    await oneAtATime(key, async () => {
        const kept = await readLocal<RememberedList | null>(key, null)
        if (!kept || !Array.isArray(kept.items)) return
        const open = new Set(kept.items.filter(item => listed.includes(item.name)).map(communityOf))
        const items = kept.items.map(item => {
            if (!item.subreddit_type || !open.has(communityOf(item))) return item
            const { subreddit_type: _type, ...rest } = item
            return { ...rest, opened: true as const }
        })
        await browser.storage.local.set({ [key]: { ...kept, items } })
    }).catch(() => null)
}

// The marks the list knows for items first read on a page, whose own marks a
// card doesn't show (plan item 8): by community, only what holds for the
// whole community, quarantined, private or private once (opened); NSFW only by
// thread, from the post or another comment of the same thread, as one
// NSFW-tagged thread says nothing of the rest of its community (review 2's
// M4). Each errs towards an
// item the logged-out view leaves unjudged, never towards one it takes for
// removed. The communities with NSFW threads on the list are a hint, not a
// class: a comment there may be behind Reddit's over-18 gate signed out
// (review 3's F4).
const pageMarks = (list: RememberedList) => {
    const communities = new Map<string, Partial<RememberedItem>>()
    const nsfwThreads = new Set<string>()
    const nsfwCommunities = new Set<string>()
    for (const item of list.items) {
        const [post, , , sub = ''] = getFullIDsFromPath(item.permalink)
        const thread = item.name.startsWith('t3_') ? item.name : post
        if (item.over_18 && thread) nsfwThreads.add(thread)
        if (item.over_18 && sub) nsfwCommunities.add(sub.toLowerCase())
        if (!sub || !(item.quarantine || item.subreddit_type || item.opened)) continue
        communities.set(sub.toLowerCase(), {
            ...communities.get(sub.toLowerCase()),
            ...(item.quarantine && { quarantine: true as const }),
            ...(item.subreddit_type && { subreddit_type: item.subreddit_type }),
            ...(item.opened && { opened: true as const }),
        })
    }
    return { communities, nsfwThreads, nsfwCommunities }
}
// The private communities among those of the user's items, in lower case, for the
// lists the bridge reads from pages (bridge.ts)
export const privateCommunitiesOf = async (user: string): Promise<Set<string>> => {
    const list = await readRememberedList(user)
    const { communities } = pageMarks({ id: '', items: list?.items ?? [] })
    return new Set([...communities].filter(([, marks]) => marks.subreddit_type === 'private').map(([name]) => name))
}

// One item of the list in the JSON's shape, as checkForChanges_thing_byId
// takes it: its name and author as text (common.ts isUserDeletedComment needs
// both), its words from its stored record, which a change rebuilds from this
// (monitoring.ts markChanges), else from the card or its own page, as for an
// item only the JSON's list gave, whose record has none, and its marks. A comment
// first read on a page with no mark of NSFW, quarantine or a private
// community may still be any of those, as its card shows none of them, where
// a post's card shows NSFW (_class_unknown): it's left out of telling a
// profile empty to others from a shadowban (requests.ts, review 2's M8). So is
// anything in a community that was private once (opened). A comment first read
// in a community with NSFW threads on the list may be behind the over-18 gate
// signed out (_nsfw_community): its own page there saying nothing is no
// failure, and its absence alone no removal (page-verify.ts, review 3's F4).
const jsonItem = (
    item: RememberedItem,
    record: any,
    card: Partial<ProfileCard> | undefined,
    user: string,
    known: ReturnType<typeof pageMarks>,
): any => {
    const [post, , , sub = ''] = getFullIDsFromPath(item.permalink)
    const subreddit = record?.s || card?.subreddit || sub
    const { name, created_utc, permalink, fromPage, cardMark: _card, pinned: _pin, ...rest } = item
    const { listedOut: _out, listedBy: _by, ...marks } = rest
    const thread = name.startsWith('t1_') ? record?.p || card?.link_id || post : name
    const fromList = fromPage && {
        ...known.communities.get(subreddit.toLowerCase()),
        ...(thread && known.nsfwThreads.has(thread) && { over_18: true as const }),
    }
    const { opened, ...classed } = { ...fromList, ...marks }
    const pageComment = fromPage && name.startsWith('t1_')
    const unclassed = (pageComment || opened) && !publiclyInvisibleReason(classed)
    const base = {
        ...classed,
        ...(unclassed && { _class_unknown: true }),
        ...(unclassed &&
            pageComment &&
            known.nsfwCommunities.has(subreddit.toLowerCase()) && { _nsfw_community: true }),
        name,
        author: user,
        created_utc,
        permalink,
        subreddit,
    }
    if (name.startsWith('t1_')) {
        return {
            ...base,
            link_id: record?.p || card?.link_id || post,
            body: record?.t || card?.body || '',
        }
    }
    const selftext = record?.b || card?.selftext
    return { ...base, title: record?.t || card?.title || '', ...(selftext !== undefined && { selftext }) }
}

// --- One check on the pages ---

// What one check reads with the login while on the pages: at most two pages,
// in place of the JSON reads a check made (the login check and the list), in
// this order until two are used: the JSON when a try is due, the two own first
// pages when a refresh is, the own pages of items whose removal is being
// counted, and then what else waits (WAITING). When both first pages are due
// while other reads wait, the one read longer ago is refreshed and the other
// read goes to what waits, at any interval (review 2's M5). While one of them
// fails, the other goes first once its list no longer serves.
const OWN_PAGES_READS = 2
// What else waits, by turns, going on from the turn after the last one used: an
// older batch while new items may lie past the pages read, an older post's own
// page once an hour, and an item's own page that said nothing when read
// before. In a set order one that's due at every check holds up those after it
// for good. Items' pages did until round 8 (review 7), as some never say
// anything, like old reddit's page of a comment its author deleted; then, at
// checks an hour or more apart, the older posts' hourly read did (review 8).
// Every other turn is a batch's, as what it would find is lost once 100 newer
// items are known (review 10, rule_backup_gaps.test.js).
const WAITING = ['batch', 'post', 'batch', 'again'] as const
type Waiting = (typeof WAITING)[number]
// A refresh's list serves the checks after it this long, so one refresh that
// fails costs nothing; past it, that tab gives no new items, and a check with
// neither tab fresh checks nothing
const OWN_LIST_SERVES_MS = 10 * MINUTE_MS
// A tab that fails while the other works is asked for in one cache mode a try,
// not in both (logged-in-fetch.ts), so it costs no more than if it worked: the
// usual one and the other by turns, as either may be the one that works for it.
// One whose puzzle Reddit won't take an answer to is sent one every fifth time.
const oneMode = (attempt = 1): 'usual' | 'other' => (attempt % 2 ? 'usual' : 'other')
const ANSWER_EVERY = 5
const mayAnswer = ({ puzzle, fails }: TabState) => puzzle !== 'refused' || !((fails || 0) % ANSWER_EVERY)
// An item's own page that read nothing is read again only after this, so one
// Reddit won't let through costs a read every 10 minutes, not every check. An
// older batch that fails is asked again as seldom (review 3's F3), and after
// its fifth failure in a row hourly, 6 times, then every 6 hours for as long
// as it fails. Its place is kept through any failure: only an answer about the
// place itself ends it, a page saying the tab ends there (review 4's M2).
const ITEM_RETRY_MS = 10 * MINUTE_MS
// One that has read nothing for a day, while others' came, is Reddit's answer for
// that item alone, such as one in a banned community: it's read every 6 hours
// from then on, and nothing warns of it (page-verify.ts isGone does the same).
// The day is counted anew from its fifth failure in a row, as the warning comes
// then, which is later than a day at checks far apart. Where others' come at all,
// one has within half a day: an older post's is read every hour, or at every
// other check 4 hours apart.
const GONE_AFTER_MS = 24 * 60 * MINUTE_MS
const GONE_RETRY_MS = 6 * 60 * MINUTE_MS
const SOME_PAGE_MS = 12 * 60 * MINUTE_MS
const MORE_TRIES = 5
const MORE_HOURLY_TRIES = 6
const moreRetryMs = (fails = 0) =>
    fails < MORE_TRIES ? ITEM_RETRY_MS : fails < MORE_TRIES + MORE_HOURLY_TRIES ? 60 * MINUTE_MS : 6 * 60 * MINUTE_MS
// Posts this old aren't read again signed out (page-verify.ts
// verifyFeedPresentPosts), and one removed can linger in the listing, so their
// own pages are read in turn, one an hour. Reddit's own removals show on the
// author's card (has-post-removal); whether a moderator's do isn't known yet
// (json-backup-build/STEP-3.md). Once one is seen to, these reads can go. A
// post younger than that marked removed is read in the same hourly turn,
// first, taking turns with the older ones, as only its own page can tell its
// approval once its card is off the first page (review 3's F5); older, it
// goes back to the older ones' turn, so posts removed for good don't hold up
// a new one's (review 4's M5).
const OLDER_POST_SECONDS = 48 * 3600
const OLDER_POST_EVERY_MS = 60 * MINUTE_MS

export interface OwnPagesCheck {
    // The account checked
    user: string
    // The person's list in the JSON's shape, when it serves this check, and
    // how many items of the list it holds back from this check's lookup
    listing?: any[]
    withheld?: number
    // The list's items in the JSON's shape, of each tab whose first page has
    // been read, whatever came of the rest of the check: what an item's first
    // stored record is made from, and the words one still lacks (monitoring.ts
    // checkOwnListOnPages). And whether this check read any of their cards.
    items?: any[]
    read?: boolean
    // The test found them signed in: on the pages from this check on
    switched?: true
    // A page of this check read as the person
    signedIn?: true
    signedOut?: true
    // Another account read the pages: its name where they gave it
    otherAccount?: string
    limited?: true
    // Why there's no list, for the log
    failed?: string
}

interface CheckContext {
    user: string
    // The switch's test: the own comments page first, whatever the pace
    test?: boolean
    // Reads with the login this check made already (the JSON's try)
    reads: number
    // Items whose removal is being counted, not recorded yet (r above 0), but
    // for a comment counted by Reddit's own mark
    counting: Set<string>
    // The stored records of the person's items (items_u_<name>)
    records: Record<string, any>
    // False once a second account starts signing in: no read goes out then
    stillGo: () => Promise<boolean>
}

const isDue = (at: number, everyMs: number, now: number) =>
    !at || now < at || now - at >= everyMs - (everyMs ? REFRESH_SLACK_MS : 0)
const serves = (at: number, now: number) => at > 0 && now >= at && now - at < OWN_LIST_SERVES_MS

export const readOwnPages = async (ctx: CheckContext): Promise<OwnPagesCheck> => {
    const now = Date.now()
    const { user } = ctx
    // The test starts afresh: nothing kept of an earlier time on the pages
    const stored = await readState(user)
    const state = ctx.test ? { ...stored, ...accountState(user) } : stored
    const before = await readRememberedList(user)
    const known = new Map((before?.items || []).map(item => [item.name, item]))
    // Where a try of the JSON is due but waits (ownListRoute), the second read is
    // in its place. A try takes one request: so does that read, and there's none
    // where the first one took two.
    const rest = (await readLocal(CAPABILITY_REST_KEY, {} as Record<string, any>)).own_json
    const forTry = !!state.triedJson && !!rest && !isRestActive(rest, now)
    const isInItsPlace = () => forTry && !slots
    let requests = 0
    let answers = 0
    const asking = (ask: OwnPageAsk) =>
        ownPageFetcher({
            ...ask,
            onRequest: isAnswer => {
                requests++
                if (isAnswer) answers++
            },
        })
    const { fetchHtml, refusal } = asking({ isSingle: isInItsPlace })
    const everyMs = refreshEveryMs(refreshesEveryCheck(await readLocal(EVERY_CHECK_KEY, false)))
    let slots = OWN_PAGES_READS - ctx.reads
    const changes: ListChanges = { shown: [], gone: new Set(), removals: new Map() }
    const cards = new Map<string, ProfileCard>()
    const tabs: Record<Tab, TabState> = { comments: { ...state.comments }, submitted: { ...state.submitted } }
    const walks: Partial<Record<Tab, ProfileWalk>> = {}
    // What was kept of each tab whose first page this check reads
    const was: Partial<Record<Tab, TabState>> = {}
    // What stops the reads after it: a 429, another reader, or a later read's
    // failure. A first page that fails for itself stops nothing (tabFailed).
    let failure: ReadFailure | undefined
    const tabFailed: Partial<Record<Tab, ReadFailure>> = {}
    let readOne = false
    let readFirst = false
    let batch: { tab: Tab; from: MoreFrom; walk: ProfileWalk } | undefined
    let triedMore: Tab | undefined
    let post: { name: string; at: number; marked: boolean } | undefined
    const result: OwnPagesCheck = { user }
    const go = async () => slots > 0 && !failure && !(forTry && requests > 1) && (await ctx.stillGo())
    // What waits besides the first pages
    const tried = state.tried || {}
    const silent = { ...state.silent }
    let itemAt = state.itemAt || 0
    const isGone = (id: string) => !!silent[id] && now - silent[id].since >= GONE_AFTER_MS
    const confirming = [...ctx.counting].filter(
        id =>
            !state.seen[id] &&
            known.has(id) &&
            !isFresh(tried[id] || 0, isGone(id) ? GONE_RETRY_MS : ITEM_RETRY_MS, now),
    )
    // Of those, the ones whose own page said nothing before take turns with what
    // else waits (WAITING), the one asked longest ago first
    const unasked = confirming.filter(id => !tried[id])
    const askedBefore = confirming.filter(id => tried[id]).sort((a, b) => tried[a] - tried[b])
    // Posts younger than 48 hours marked removed, by a card or their own
    // page, or by the JSON before the pages (review 3's F5, review 4's M5 and
    // its low 1), whose category counts alone too, as it does for the removal
    // (authMarksRemoved), newest first as the list is, and the posts older than
    // that, marked or not
    const markedPosts = (before?.items || []).filter(
        item =>
            item.name.startsWith('t3_') &&
            (item.is_robot_indexable === false || !!item.removed_by_category) &&
            now / 1000 - item.created_utc <= OLDER_POST_SECONDS,
    )
    const olderPosts = (before?.items || []).filter(
        item => item.name.startsWith('t3_') && now / 1000 - item.created_utc > OLDER_POST_SECONDS,
    )
    const postDue =
        (olderPosts.length > 0 || markedPosts.length > 0) && !isFresh(state.postAt, OLDER_POST_EVERY_MS, now)
    // Where a tab's older batch starts, while one is wanted, and not within its
    // spacing of failing (moreRetryMs)
    const canRead = (place: MoreFrom) => !isFresh(place.failedAt || 0, moreRetryMs(place.fails), now)
    // At checks 10 minutes or more apart each uses both its reads. So a batch
    // costs no request in its turn, be it one to read in place of a first page
    // (MoreFrom's instead), and it's that turn it takes, not the first page, which
    // a busy tab would lose its newest items to. Whichever failed least goes first,
    // so none holds up the others, and the tab asks for them ever more seldom
    // while each one fails (moreRetryMs), as Reddit may be giving none. The batch
    // after pinned posts alone keeps its turn, and the ones behind it theirs.
    const askedAt = (tab: Tab) => Math.max(tabs[tab].at, tabs[tab].failedReadAt || 0)
    const lastAsked = Math.max(...TABS.map(askedAt))
    const isFar = lastAsked > 0 && isDue(lastAsked, 2 * everyMs, now)
    const leastFailed = (places: MoreFrom[]) =>
        places.filter(canRead).sort((a, b) => (a.fails || 0) - (b.fails || 0))[0] as MoreFrom | undefined
    const byTurnOnly = (tab: Tab) => isFar && !tabs[tab].pins
    const nextPlace = (tab: Tab) => {
        const { batchFailedAt = 0, batchFails } = tabs[tab]
        if (byTurnOnly(tab)) {
            return isFresh(batchFailedAt, moreRetryMs(batchFails), now) ? undefined : leastFailed(placesOf(tabs[tab]))
        }
        const next = placesOf(tabs[tab]).find(place => !place.instead)
        return next && canRead(next) ? next : undefined
    }
    const othersWait = confirming.length > 0 || TABS.some(nextPlace) || postDue
    // A tab is due at the refresh's pace. While its first page shows pinned
    // posts alone, the batch after them is read each time too, so every other
    // refresh is passed over, unless two take no longer than one check. One
    // whose warning is up, its reads having failed 5 times in a row, is asked
    // again every 5 minutes, not at every check (the owner, 12-19)
    const warned: Record<Tab, boolean> = {
        comments: await ownTabWarned('comments'),
        submitted: await ownTabWarned('submitted'),
    }
    for (const tab of TABS) {
        const { at, pins, passedOver } = tabs[tab]
        const passOver = pins && !passedOver && isDue(at, everyMs, now) && !isDue(at, 2 * everyMs, now)
        if (passOver) tabs[tab] = { ...tabs[tab], passedOver: now }
    }
    // One passed over counts as made: the tab's list goes on serving
    const refreshedAt = (tab: Tab) => tabs[tab].passedOver || tabs[tab].at
    const tabDue = (tab: Tab) =>
        isDue(refreshedAt(tab), everyMs, now) &&
        (!warned[tab] || isDue(tabs[tab].failedReadAt || 0, OWN_PAGES_REFRESH_MS, now))
    // Both due while other reads wait: the tab asked longer ago is read, and
    // the other read goes to what waits (review 2's M5)
    // While one fails, the other goes first, whatever waits, once its list no
    // longer serves, as the check would look nothing up (review-0603's S15). The
    // one that fails is asked again at the next check, and at the one after in the
    // other mode (oneMode), as most failures are one read's. Then it takes turns
    // with what waits, which goes before it some 3 checks in a row at most. Items
    // not asked about yet go before it from the start, some 5.
    const other = (tab: Tab): Tab => (tab === 'comments' ? 'submitted' : 'comments')
    const failing = TABS.find(tab => tabs[tab].failedReadAt && !tabs[other(tab)].failedReadAt)
    const isNeeded = (tab: Tab) => !tabs[tab].failedReadAt && !serves(refreshedAt(tab), now)
    const behind = failing && isNeeded(other(failing)) ? failing : undefined
    const since = (tab: Tab) => now - askedAt(tab)
    const isTriedInBoth = !!behind && (tabs[behind].fails || 0) > 2
    const itsTurn = !!behind && since(behind) > since(other(behind)) * (unasked.length ? 5 : isTriedInBoth ? 3 : 0)
    const waits: Tab | undefined =
        !ctx.test && othersWait && TABS.every(tabDue) && !itsTurn
            ? behind || (askedAt('comments') <= askedAt('submitted') ? 'submitted' : 'comments')
            : undefined
    // The batch a tab reads in place of its first page, if it read the first page
    // last and checks aren't far apart (isFar): one that's read no other way
    // (MoreFrom's instead), or one behind a batch that stays first, be it the one
    // after pinned posts alone, wanted each time those are read, or one that keeps
    // failing. The one that failed least goes first. Not while an item of its kind
    // waits for an own page to show it, as the first page may.
    const insteadOf = (tab: Tab) => {
        const { at, deeper, pins } = tabs[tab]
        const mayShow = unasked.some(id => id.startsWith(tab === 'comments' ? 't1_' : 't3_'))
        if (!at || deeper || mayShow || triedMore || byTurnOnly(tab)) return undefined
        const places = placesOf(tabs[tab])
        const first = places.find(place => !place.instead)
        const keepsFailing = (first?.fails || 0) >= MORE_TRIES + MORE_HOURLY_TRIES
        const isBehind = (place: MoreFrom) => (pins ? place.below > 0 : keepsFailing && place !== first)
        return leastFailed(places.filter(place => place.instead || isBehind(place)))
    }
    // An older batch, one a check. One that ends the tab covers only down to
    // its last card: a later read can't say so too, as no batch is read past a
    // tab's end (review 2's M2, and backlog item 8, a cursor the reader can't
    // read). Only a 429, or a page read signed out or as another account, stops
    // the reads after it. Whatever failed but a 429, it's asked again 10 minutes
    // on (review 3's F3), and after its fifth failure in a row less often, its
    // place kept (moreRetryMs, review 4's M2). True where it was read as another
    // account. instead: in place of a first page, which may take one request, so
    // it takes no second one, nor does one marked so in its turn.
    const readBatch = async (tab: Tab, from: MoreFrom, instead = false): Promise<boolean> => {
        slots--
        triedMore = tab
        const { batchFails = 0, batchFailedAt: _at, ...tabState } = tabs[tab]
        const pages =
            instead || from.instead
                ? asking({ isSingle: () => true, once: oneMode(batchFails + 1) })
                : { fetchHtml, refusal }
        const walk = await walkProfilePages(pages.fetchHtml, user, tab, () => false, 1, from)
        const refused = pages.refusal()
        const failed = failureOf(walk, refused, true)
        const another = /another account/.test(walk.stopped || '')
        if (failed && ('limited' in failed || another || refused === 'login wall')) failure = failed
        if (failed && !('limited' in failed)) {
            const fails = (from.fails || 0) + 1
            const places = placesOf(tabs[tab]).map(place =>
                place === from ? { ...from, failedAt: now, fails } : place,
            )
            tabs[tab] = withPlaces({ ...tabs[tab], batchFailedAt: now, batchFails: batchFails + 1 }, places)
            if (fails === MORE_TRIES) {
                dlogSummary(
                    'feed',
                    `[reveddit] own pages: the ${tab === 'comments' ? 'comments' : 'posts'} tab's next older batch ` +
                        `failed ${fails} times in a row (${describe(failed)}); it's asked for again hourly, then every 6 hours`,
                )
            }
        }
        if (failed) return another
        tabs[tab] = tabState
        readOne = true
        batch = { tab, from, walk }
        const shown = [...walk.items.values()].filter(card => !card.stickied)
        const last = shown.length ? Math.min(...shown.map(card => fullnameValue(card.name))) : Infinity
        changes.shown.push({
            kind: tab === 'comments' ? 't1_' : 't3_',
            cards: walk.items,
            floor: walk.floor === 0 ? last : walk.floor,
            below: from.below,
            pinned: tabs[tab].pinned,
        })
        for (const card of walk.items.values()) cards.set(card.name, card)
        return false
    }

    // 1. The first pages: the comments tab first, where the test reads. One
    // that fails for itself leaves the other to be read (the owner, 12-19),
    // except in the test, which needs the comments page.
    // Where one of them alone may get its page, as a check that tries the JSON or
    // stands in for one has requests for one puzzle, or where both have failed,
    // the tab asked longer ago goes first, or it might never be read. So does one
    // that fails, on its turn, where either's puzzle would take both requests.
    const isShort = ctx.reads > 0 || forTry
    const oneGetsIt = TABS.some(tab => tabs[tab].puzzle) || TABS.every(tab => tabs[tab].failedReadAt)
    const askedLast: Tab = askedAt('comments') > askedAt('submitted') ? 'comments' : 'submitted'
    const last = behind || waits || (isShort && oneGetsIt ? askedLast : 'submitted')
    const answersFirst = forTry && itsTurn && TABS.some(tab => tabs[tab].puzzle)
    for (const tab of answersFirst ? [last, other(last)] : [other(last), last]) {
        // The one that waits is read after all where the other just failed and
        // its own list no longer serves
        const isLeft = tab === waits && !(tabFailed[other(tab)] && isNeeded(tab))
        const due = (ctx.test && tab === 'comments') || (!isLeft && tabDue(tab))
        // Nor is one with a puzzle asked for with a single request
        const isUseless = forTry && slots < OWN_PAGES_READS && tabs[tab].puzzle === 'met'
        if (!due || isUseless || !(await go())) continue
        // It counts as the first page read, but where another account read it,
        // whose name the first page gives at the next check
        const place = insteadOf(tab)
        if (place) {
            const another = await readBatch(tab, place, true)
            const { passedOver: _over, ...rest } = tabs[tab]
            tabs[tab] = another ? { ...tabs[tab], deeper: true } : { ...rest, at: now, deeper: true }
            continue
        }
        slots--
        const inOneMode = tab === failing && (everyMs || behind)
        const isSingle = () => isInItsPlace() || !mayAnswer(tabs[tab])
        const asked = inOneMode ? asking({ isSingle, once: oneMode(tabs[tab].fails) }) : { fetchHtml, refusal }
        const answersBefore = answers
        const walk = await walkProfilePages(asked.fetchHtml, user, tab, () => false, 1)
        const failed = failureOf(walk, asked.refusal(), false)
        const who = failed ? undefined : readerOf(walk, user, before?.id || '')
        if (who === 'signed out') result.signedOut = true
        else if (who === 'another account') result.otherAccount = walk.readerName || ''
        const own = failed || (who === 'unknown' ? { refused: 'unreadable' } : undefined)
        if ((failed && 'limited' in failed) || result.signedOut || result.otherAccount !== undefined) {
            failure = failed || { refused: who! }
            break
        }
        if (own) {
            tabFailed[tab] = own
            const { puzzle: metBefore = 'met', ...rest } = tabs[tab]
            // An answer lost to an outage, or to no connection, wasn't refused, so
            // the mark stays as it was
            const answered = answers > answersBefore
            const met = answered || asked.refusal() === 'challenge page'
            const puzzle = answered && 'refused' in own ? 'refused' : met && metBefore
            tabs[tab] = { ...rest, failedReadAt: now, fails: (rest.fails || 0) + 1, ...(puzzle && { puzzle }) }
            if (ctx.test) {
                failure = own
                break
            }
            continue
        }
        if (!before?.id && walk.reader) changes.id = walk.reader
        // Pinned posts come first whatever their age, so a page that shows
        // nothing else says nothing of the ones after them
        const pinned = [...walk.items.values()].filter(card => card.stickied).map(card => card.name)
        const unpinned = [...walk.items.values()].filter(card => !card.stickied)
        if (walk.next && !unpinned.length) walk.floor = Infinity
        walks[tab] = walk
        readOne = readFirst = true
        const kind = tab === 'comments' ? 't1_' : 't3_'
        // A page saying the tab ends on it, with none of the person's cards or
        // no cursor, while the list remembers older items of its kind: those
        // go only once a read at least 5 minutes later says so too, as the
        // JSON's empty list is no news (review 2's M2). Till then the page
        // covers only down to its last card, so one Reddit glitch doesn't take
        // items off the list, and with them the marks a card doesn't show.
        let floor = walk.floor
        let end: Pick<TabState, 'endAt' | 'ended'> = {}
        if (walk.floor === 0) {
            const last = Math.min(...unpinned.map(card => fullnameValue(card.name)))
            const below = (before?.items || [])
                .map(item => item.name)
                .filter(name => name.startsWith(kind) && !walk.items.has(name) && fullnameValue(name) < last)
            const since = tabs[tab].endAt && tabs[tab].endAt! < now ? tabs[tab].endAt! : now
            if (below.length && now - since < OWN_PAGES_REFRESH_MS - REFRESH_SLACK_MS) {
                floor = last
                end = { endAt: since, ended: below }
            }
        }
        // Read: the batches to read next are kept, unless the tab ends here
        const pins = { ...(walk.floor === Infinity && { pins: true as const }), ...(pinned.length && { pinned }) }
        was[tab] = tabs[tab]
        const { batchFailedAt, batchFails } = tabs[tab]
        const kept = {
            ...(answers > answersBefore && { puzzle: 'met' as const }),
            ...(batchFails && { batchFailedAt, batchFails }),
        }
        const places = walk.floor === 0 && !end.endAt ? [] : placesOf(tabs[tab])
        tabs[tab] = withPlaces({ at: now, ...pins, ...end, ...kept }, places)
        changes.shown.push({ kind, cards: walk.items, floor, below: Infinity })
        for (const card of walk.items.values()) cards.set(card.name, card)
    }
    // A 429 stops the check, and every read of Reddit's waits it out
    const noteLimited = () =>
        failure && 'limited' in failure && noteRateLimited(new Error('www.reddit.com request failed: 429'))
    // Another account reads the pages: the person changed accounts, so the
    // checks go on as that one, from its own pages, and nothing of this
    // check's is told under the name before. Not as one a private window alone is
    // signed in to, whose name is never kept (background.ts)
    if (result.otherAccount && REDDIT_NAME.test(result.otherAccount) && !inIncognitoCopy()) {
        await browser.storage.local.set({ last_logged_in_user: result.otherAccount }).catch(() => {})
        dlogSummary(
            'auth',
            `[reveddit] own pages: read as u/${result.otherAccount}, not u/${user}; the checks go on as u/${result.otherAccount}`,
        )
    }
    if (ctx.test && !readFirst) {
        noteLimited()
        await updateState(user, s => void (s.testAt = now))
        return { ...result, ...(failure && 'limited' in failure && { limited: true }), failed: describe(failure) }
    }
    if (ctx.test) result.switched = true
    // Each first page read on the pages, for the warning a tab that keeps
    // failing brings (lookup-status.ts recordOwnTabOutcome)
    for (const tab of TABS) {
        if (walks[tab] || tabFailed[tab]) await recordOwnTabOutcome(tab, !!walks[tab], describe(tabFailed[tab]))
    }

    // 2. Items whose removal is being counted: kept only once an own page has
    // shown them since the count began (plan item 3), as a comment its author
    // deleted looks removed signed out. A page that says it's gone takes it off
    // the list until the JSON is back; one that can't be read leaves it out of
    // this check alone.
    const seen: Record<string, number> = {}
    const triedNow: Record<string, number> = {}
    // What items say on their own pages, kept as their cards' words are
    const pageWords = new Map<string, Partial<ProfileCard>>()
    // Whether Reddit gave one of their own pages, or why not
    let itemCame = false
    let itemsFailed = ''
    const readItem = async (item: RememberedItem) => {
        slots--
        const page = await readAsAuthor(fetchHtml, item, user, before?.id || changes.id || '', () => !isInItsPlace())
        if (typeof page === 'object' && page.words) pageWords.set(item.name, page.words)
        if (page === 'gone' || (typeof page === 'object' && page.served)) itemAt = now
        return page
    }
    for (const id of ctx.counting) {
        if (cards.has(id)) seen[id] = now
        else if (state.seen[id]) seen[id] = state.seen[id]
        else if (tried[id]) triedNow[id] = tried[id]
    }
    const confirm = async (ids: string[]) => {
        for (const id of ids) {
            if (seen[id] || !(await go())) continue
            const page = await readItem(known.get(id)!)
            if (page === 'limited') {
                failure = { limited: true }
                return
            }
            // Still theirs: its page shows it, as anything but deleted
            const theirs = typeof page === 'object' && page.served && page.verdict !== 'deleted'
            if (page !== 'gone' && (typeof page === 'string' || !page.served)) {
                const { since = now, fails: failed = 0 } = silent[id] || {}
                // One that's not theirs says nothing of how theirs come
                const fails = page === 'failed' ? failed + 1 : page === 'not theirs' ? failed : 0
                const othersCame = itemAt > (tried[id] || now) - SOME_PAGE_MS
                const isFifth = page === 'failed' && fails === STREAK_WARN_AT
                silent[id] = { since: othersCame && !isFifth ? since : now, fails }
                triedNow[id] = now
                if (page === 'failed') {
                    if (!isGone(id)) itemsFailed ||= refusal() || 'no answer'
                } else if (page !== 'not theirs') itemCame = true
                continue
            }
            readOne = itemCame = true
            delete triedNow[id]
            if (theirs) {
                seen[id] = now
                // A post it shows as any other is up again, as at the hourly
                // read, but not one its card marked, which a later card takes back
                const isUp = id.startsWith('t3_') && page.verdict === 'live' && !page.old
                if (isUp && !known.get(id)?.cardMark) changes.removals.set(id, false)
            } else {
                changes.gone.add(id)
                dlogSummary(
                    'feed',
                    `[reveddit] own pages: ${id} is gone from what its author sees, so it's left off the list until the JSON is back`,
                )
            }
        }
    }
    await confirm(unasked)

    // 3. What else waits, from the turn after the last one used
    const waiting: Record<Waiting, () => Promise<void>> = {
        // An older batch, each tab in turn, while one is wanted (readBatch)
        batch: async () => {
            const wanting = TABS.filter(nextPlace)
            const next = wanting.find(tab => tab !== state.lastMore) || wanting[0]
            if (triedMore || !next || !(await go())) return
            await readBatch(next, nextPlace(next)!)
        },
        // An older post's own page, or a younger one's marked removed, once an
        // hour: the marked ones first, then each kind in its turn, and each
        // post in turn within its kind
        post: async () => {
            if (!postDue || !(await go())) return
            const marked = markedPosts.length > 0 && (!state.markedTurn || !olderPosts.length)
            const posts = marked ? markedPosts : olderPosts
            // The one after that read last, or after where that was, once it's
            // off the list, as a deleted one is
            const last = marked ? state.markedLast : state.postLast
            const at = posts.findIndex(({ name }) => name === last)
            const isOff = last && at < 0
            const next = isOff ? posts.findIndex(({ name }) => fullnameValue(name) < fullnameValue(last)) : at + 1
            const item = posts[next] || posts[0]
            // Reddit tells the author only that it awaits approval, whoever
            // removed it, so a banner, or Reddit's own mark, is a removal here.
            // Old reddit's markup shows an author their removed post as any
            // other, so there 'live' reads as 'unknown' (review 2's M3).
            const page = await readItem(item)
            post = { name: item.name, at: now, marked }
            const unknown =
                typeof page === 'object' && (page.verdict === 'unknown' || (page.old && page.verdict === 'live'))
            if (page === 'limited') failure = { limited: true }
            else if (page === 'gone' || (typeof page === 'object' && page.verdict === 'deleted')) {
                readOne = true
                changes.gone.add(item.name)
            } else if (typeof page === 'object' && !unknown) {
                readOne = true
                changes.removals.set(item.name, page.verdict !== 'live')
            }
        },
        // The items asked about before
        again: () => confirm(askedBefore),
    }
    let turn = state.turn || 0
    for (const at of WAITING.map((_, i) => (turn + i) % WAITING.length)) {
        const left = slots
        await waiting[WAITING[at]]()
        if (slots < left) turn = at + 1
    }
    // An older batch shows them as the first pages do
    for (const id of ctx.counting) {
        if (!cards.has(id)) continue
        seen[id] = now
        delete triedNow[id]
    }

    noteLimited()
    const list = await updateOwnList(user, changes)
    // For the warning their failing brings, while one still waits: once a check,
    // so some removed at once from a tab's first page bring none, as it shows
    // them within 5 minutes. Or by one whose own has failed that often, whatever
    // the others' did
    const waitedFor = list.items.filter(({ name }) => triedNow[name] && !isGone(name))
    const isOneSilent = waitedFor.some(({ name }) => (silent[name]?.fails || 0) >= STREAK_WARN_AT)
    if (!waitedFor.length || (itemCame && !isOneSilent)) await recordOwnItemPagesOutcome(true)
    else if (itemsFailed) await recordOwnItemPagesOutcome(false, itemsFailed, isOneSilent)
    const marks = pageMarks(list)
    const items = list.items.map(item => {
        // Old reddit's card of a post has no text, where its own page does
        const card = { ...pageWords.get(item.name), ...cards.get(item.name) }
        return jsonItem(item, ctx.records?.[item.name], card, user, marks)
    })
    // One whose card no page has shown, as only the JSON's list gave it, has no
    // words here, so not before its tab's first page, which shows most, is read
    result.items = items.filter(({ name }) => tabs[name.startsWith('t1_') ? 'comments' : 'submitted'].at)
    result.read = cards.size > 0
    // Where each tab's next batches start: past the pages read, while no item
    // already known shows (a pinned post shows first whatever its age), new
    // ones may lie further down, as all do of a list that starts empty. Only
    // while what they show could still be among the newest 100, as the JSON's
    // list is, so a tab of older items alone isn't walked to its end. A
    // refresh keeps the batches to read next (review 2's M6): one with new
    // items past its first page has them read first, and the ones it puts off
    // read after, each gap's own (review 10, rule_backup_gaps.test.js). A read
    // that goes past where some of those start has read them too, and goes on
    // from its own end, unless it shows an item already known from below them.
    // One that says the tab ends there may be wrong, so it leaves them.
    const cutoff = list.items.length >= OWN_LIST_MAX ? list.items[OWN_LIST_MAX - 1].created_utc : -Infinity
    const goOn = (tab: Tab, walk: ProfileWalk, from?: MoreFrom) => {
        const read = [...walk.items.values()].filter(card => !card.stickied)
        const oldest = Math.min(...read.map(card => card.created_utc))
        const kept = placesOf(tabs[tab]).filter(place => place !== from)
        // How far up it read. A batch may start below others: one in place of a
        // first page, or after a pinned post, once that's back among its neighbors
        const top = from ? Math.max(from.below, ...read.map(({ name }) => fullnameValue(name))) : Infinity
        const passed = [from, ...kept].filter(
            place => place && place.below > walk.floor && place.below <= top,
        ) as MoreFrom[]
        const lowest = Math.min(...passed.map(place => place.below))
        const isKnown = (name: string) => known.has(name) && !known.get(name)!.pinned
        const done = oldest <= cutoff || read.some(({ name }) => isKnown(name) && fullnameValue(name) < lowest)
        const reader = walk.reader || from?.reader
        // The batch after pinned posts alone starts at the newest of the others,
        // and takes none off the list: it doesn't show the pinned ones
        const below = walk.floor === Infinity ? 0 : walk.floor
        // One that goes on from a batch read in place of a first page is read so
        // too, and one a first page leaves after such a batch: the first page it
        // stood in for may have left none
        const late = !from && was[tab]?.deeper
        const instead = below > 0 && (late || [from, ...passed].some(place => place?.instead))
        const on = !done &&
            walk.next &&
            reader && { url: walk.next, reader, below, oldest, ...(instead && { instead: true as const }) }
        // A batch goes on in its own place, which may be behind another's
        const goesOn: MoreFrom[] = on && !kept.some(({ url }) => url === on.url) ? [on] : []
        const next = placesOf(tabs[tab]).flatMap(place => {
            if (place === from) return goesOn
            if ((place.oldest ?? Infinity) <= cutoff) return []
            if (!(done || on) || place.below <= walk.floor) return place
            if (place.below <= top) return []
            // Above where it began, so still to be read. The batch after pinned
            // posts dropped it before, so after that one it must cost no request.
            return from!.below ? place : { ...place, instead: true as const }
        })
        tabs[tab] = withPlaces(tabs[tab], from ? next : [...goesOn, ...next])
    }
    if (batch) goOn(batch.tab, batch.walk, batch.from)
    for (const tab of TABS) if (walks[tab]) goOn(tab, walks[tab]!)

    // What the log and the next checks need: a check whose reads all failed,
    // but not one whose only failure was a tab's own while the other serves,
    // which that tab's own count tells (recordOwnTabOutcome)
    const otherServes = TABS.some(tab => !tabFailed[tab] && serves(refreshedAt(tab), now))
    const failedAt = failure || (otherServes ? undefined : TABS.map(tab => tabFailed[tab]).find(Boolean))
    const failedNow = !readOne && !!failedAt && !('limited' in failedAt)
    const why = describe(failedAt)
    await updateState(user, s => {
        if (ctx.test) Object.assign(s, accountState(user), { testAt: now })
        s.comments = tabs.comments
        s.submitted = tabs.submitted
        s.seen = seen
        s.tried = triedNow
        s.silent = Object.fromEntries(Object.entries(silent).filter(([id]) => triedNow[id]))
        if (itemAt) s.itemAt = itemAt
        s.lastFirst = readFirst
        if (triedMore) s.lastMore = triedMore
        s.turn = turn
        if (post) {
            s.postAt = post.at
            s.markedTurn = post.marked
            if (post.marked) s.markedLast = post.name
            else s.postLast = post.name
        }
        s.triedJson = ctx.reads > 0 && readOne
        if (readOne) s.failed = 0
        else if (failedNow) s.failed = (s.failed || 0) + 1
        if (failedNow || readOne) s.why = failedNow ? why : ''
    })
    if (failedNow && (state.failed === 0 || why !== state.why)) {
        dlogSummary('feed', `[reveddit] own pages refused (${why}); failed checks in a row: ${state.failed + 1}`)
    } else if (readOne && state.failed > 0) {
        dlogSummary('feed', `[reveddit] own pages: read again after ${state.failed} failed checks in a row`)
    }
    if (readFirst) {
        const told = (tab: Tab) =>
            walks[tab] ? walks[tab]!.items.size : tabFailed[tab] ? `failed (${describe(tabFailed[tab])})` : 'not due'
        dlog('verify', `[reveddit] own pages read as u/${user}: ` + TABS.map(tab => `${tab} ${told(tab)}`).join(', '))
    }
    await noteOnPages(true)

    if (failure && 'limited' in failure) return { ...result, limited: true, failed: why }
    if (result.signedOut || result.otherAccount !== undefined) return { ...result, failed: why }
    if (readFirst) result.signedIn = true
    // A tab that hasn't served for 10 minutes takes no new items of its kind;
    // the check goes on while the other serves (the owner, 12-19). Not into
    // the lookup's reads once a second account has begun signing in.
    if (!TABS.some(tab => serves(refreshedAt(tab), now)) || !(await ctx.stillGo())) {
        return { ...result, failed: why || 'not read' }
    }
    // The items to check. One whose removal is being counted only once an own
    // page has shown it since the count began; one with no stored record yet
    // only in a check that has just seen it on an own page (plan item 4), as
    // its first missing check records the removal at once; and none its tab
    // has ended above once, unless the reads that would decide keep failing,
    // when the tab's warning says the items on the list are still checked.
    const ended = new Set(TABS.flatMap(tab => (!warned[tab] && tabs[tab].ended) || []))
    const listing = items.filter(({ name }) => {
        if (ended.has(name) || (ctx.counting.has(name) && !seen[name])) return false
        return !!ctx.records?.[name] || cards.has(name)
    })
    return { ...result, listing, withheld: items.length - listing.length }
}

// A failure in the log's words
const describe = (failure: ReadFailure | undefined): string =>
    !failure ? '' : 'limited' in failure ? '429' : 'refused' in failure ? failure.refused : 'no answer'

// --- The switch, and the JSON tried again ---

// The test's answer, for the log: on the pages from this check, or why not
export const noteSwitchTest = async (user: string, check: OwnPagesCheck): Promise<void> => {
    const refusals = await readLocal<Refusals | null>(OWN_LIST_REFUSALS_KEY, null)
    const span = refusals ? Math.round((Number(refusals.at) - refusals.since) / MINUTE_MS) : 0
    const told = `Reddit refused it for ${refusals?.n ?? 0} checks over ${span} min (${refusals?.why || 'unknown'})`
    if (check.switched) {
        await noteCapabilityRefused('own_json', refusals?.why || 'refused')
        dlogSummary(
            'cycle',
            `[reveddit] own list: ${told}; its own comments page reads as u/${user}, so the checks go on through the profile pages`,
        )
        return
    }
    const page = check.signedOut
        ? 'reads signed out'
        : check.otherAccount !== undefined
          ? 'reads as another account'
          : check.failed === 'no answer'
            ? 'got no answer'
            : check.failed === '429'
              ? 'was rate limited'
              : check.failed
                ? `was refused (${check.failed})`
                : "wasn't read"
    dlogSummary(
        'cycle',
        `[reveddit] own list: ${told}, but its own comments page ${page}, so the checks stay as they are; asked again in 30 min`,
    )
}

// Whether the person deleted everything, by their own pages: each tab read as
// them and ending with nothing on it. Asked when the JSON gives an empty list
// after one with items, else a refusal (listingAnswer), as Reddit may be
// hiding it; and on the pages, when others see an empty profile, else a
// shadowban, as the list the check looked up can be from a page read 5 minutes
// before, or an hour (onPages: that check). Only the tabs of what it looked up
// are asked then, and not after a card it read, which says they're there. A
// yes there is the first of the two reads that take a tab's items off the list
// (readOwnPages). After any other answer the pages are asked again no sooner
// than 6 hours on, not at every check. stillGo: as readOwnPages takes it.
const EMPTY_AGAIN_MS = 6 * 60 * MINUTE_MS
export const deletedEverything = async (
    user: string,
    stillGo: () => Promise<boolean>,
    onPages?: OwnPagesCheck,
): Promise<boolean> => {
    if (onPages?.read) return false
    if ((await pagesMode(DEV_OWN_LIST_PAGES_KEY, MECHANISM_OWN_LIST_PAGES)) === 'off') return false
    const now = Date.now()
    const { emptyAt = 0 } = await readState(user)
    if (isFresh(emptyAt, EMPTY_AGAIN_MS, now)) return false
    await updateState(user, s => void (s.emptyAt = now))
    const { fetchHtml, refusal } = ownPageFetcher()
    const { id = '', items = [] } = (await readRememberedList(user)) || {}
    const ofTab = (tab: Tab) => (item: { name: string }) => item.name.startsWith(tab === 'comments' ? 't1_' : 't3_')
    const tabs = TABS.filter(tab => !onPages || onPages.listing?.some(ofTab(tab)))
    const why = onPages ? 'to others the profile is empty' : 'empty after one with items'
    for (const tab of tabs) {
        if (!(await stillGo())) return false
        const walk = await walkProfilePages(fetchHtml, user, tab, () => false, 1)
        const failed = failureOf(walk, refusal(), false)
        if (failed && 'limited' in failed) noteRateLimited(new Error('www.reddit.com request failed: 429'))
        const reader = failed ? describe(failed) : readerOf(walk, user, id)
        if (reader !== 'same' || walk.items.size) {
            const page = reader === 'same' ? 'has items' : `says nothing of it (${reader})`
            dlogSummary('cycle', `[reveddit] own list: ${why}, and the ${tab} page ${page}`)
            return false
        }
    }
    await updateState(user, s => {
        delete s.emptyAt
        for (const tab of onPages ? tabs : []) {
            s[tab] = { ...s[tab], at: now, endAt: now, ended: items.filter(ofTab(tab)).map(item => item.name) }
        }
    })
    // Each tab was read, so a warning that one can't be ends, and with it the
    // checks of its items, which would ask here again and put off the second read
    for (const tab of tabs) await recordOwnTabOutcome(tab, true)
    dlogSummary('cycle', `[reveddit] own list: ${why}, as their own pages are too, so all was deleted`)
    return true
}

// The JSON tried while on the pages, in place of a page: once a rest has run
// out ('due'), or early, after the pages failed five checks in a row. The
// stored cookies' read, under the remembered name, which the list has to
// confirm. Good: the list, for the check to go on with as before, back on the
// JSON (its count's end ends the rest). Refused: counted, and the next rest is
// twice as long. Anything else: tried again in half an hour, or early, at the
// next early try. A 429 stops the check.
export const tryOwnJson = async (user: string, when: 'due' | 'early'): Promise<{ listing?: any[]; limited?: true }> => {
    if (when === 'early') await updateState(user, s => void (s.earlyAt = Date.now()))
    let answer: OwnListAnswer
    let listing: any
    try {
        // A 429 waits as any does; a refusal raises no warning, as the pages check meanwhile
        listing = await lookupItemsByLoggedInUserWithAuth(
            error => failedStatus(error) === 429 && flagIfRateLimited(error),
        )
        const lower = user.toLowerCase()
        const theirs =
            Array.isArray(listing) && listing.some(item => String((item?.data || item)?.author).toLowerCase() === lower)
        answer = await listingAnswer(user, listing, theirs || (Array.isArray(listing) && !listing.length))
    } catch (err: any) {
        if (failedStatus(err) === 429) return { limited: true }
        answer = ownListRefusal(String(err?.message))
    }
    if (answer && 'good' in answer) {
        // Ended here too, though the count's end ends it, should a count be lost
        await noteCapabilityWorked('own_json')
        await noteOnPages(false)
        return { listing }
    }
    await noteOwnListAnswer(answer)
    if (answer) await noteCapabilityRefused('own_json', answer.refused)
    else if (when === 'due') await postponeCapabilityRest('own_json', UNCLEAR_TRY_AGAIN_MS)
    if (when === 'early') {
        dlogSummary(
            'cycle',
            `[reveddit] own list: the profile pages failed ${EARLY_TRY_AFTER} checks in a row or more, so the JSON was tried early: ` +
                (answer ? `refused (${answer.refused})` : 'no answer either way'),
        )
    }
    return {}
}
