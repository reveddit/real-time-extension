// A profile's older pages (its "load more" partials) are read at most every
// 10 minutes. Every check reads the first pages, and the checks between take
// the items past them from the last read that got as far as it meant to
// (requests.ts readPublicProfile). Reading them on every check drew a 429
// every 20 minutes (2026-12-13).

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage, __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { lookupItemsByID_fromPublicProfile, OLDER_PAGES_KEY } from '../../src/src/requests'
import { checkForChanges, _checkForChanges_thing_byId } from '../../src/src/monitoring'
import { getObjectNamesForThing } from '../../src/src/storage'
import { REMOVED, APPROVED } from '../../src/src/common'
import { clearDiagLog } from '../../src/src/diaglog'
import { WWW_ROUTE_STATE_KEY } from '../../src/src/www-fetcher'
import { getDiagEntries } from '../mocks/diag-entries.js'
import { fill, cookiesApi } from '../mocks/cookies.js'
import {
    USER,
    thingIdEl,
    emptyStatePage,
    commentEl,
    commentsPage,
    FRONT_PAGE,
    installFetch,
    usePublicLookupHooks,
} from '../mocks/public-profile.js'

usePublicLookupHooks()

beforeEach(() => clearDiagLog())
afterEach(() => vi.useRealTimers())

const more = after =>
    `<shreddit-feed-load-more-observer cursor="${Buffer.from(after).toString('base64')}"></shreddit-feed-load-more-observer>`
const NEWEST = 't1_zz999'
// The first page's last comment
const LAST = 't1_mm500'
// On the older page
const OLD = 't1_cc100'
const OLDEST = 't1_aa100'
// On no page
const GONE = 't1_bb100'
const POST = 't3_mine11'
const IDS = [NEWEST, LAST, OLD, GONE, POST]
const META = Object.fromEntries(
    IDS.map(id => [
        id,
        {
            created_utc: 1700000000,
            locked: false,
            link_id: 't3_abc123',
            permalink: `/r/some/comments/abc123/t/${id.slice(3)}/`,
        },
    ]),
)

const firstPage = ids => commentsPage('') + ids.map(thingIdEl).join('') + more(ids.at(-1))
const FIRST_PAGE = firstPage([NEWEST, LAST])
// The older page lists these and ends the profile
const routes = ({ older = [OLD, OLDEST], comments = FIRST_PAGE, posts = thingIdEl(POST) } = {}) => [
    [`/user/${USER}/comments/?sort=new`, comments],
    ['/svc/shreddit/profiles/', older.map(thingIdEl).join('')],
    [`/user/${USER}/submitted/?sort=new`, posts],
    // Each comment's own page, without it
    ...[NEWEST, LAST, OLD, GONE].map(id => [
        `/comment/${id.slice(3)}/`,
        commentsPage(commentEl('t1_other11', 'Someone'), id),
    ]),
]

const lookup = async (ids = IDS, meta = META) => {
    const results = await lookupItemsByID_fromPublicProfile(ids, USER, meta)
    const gone = data => data.body === '[removed]' || data.is_robot_indexable === false
    return Object.fromEntries(results.map(({ data }) => [data.name, gone(data) ? 'removed' : 'live']))
}
const olderPagesRead = calls => calls.filter(url => url.includes('/svc/shreddit/profiles/')).length
const lookupLine = async () =>
    (await getDiagEntries())
        .map(e => e.m)
        .filter(l => l.startsWith(`[reveddit] www lookup ${USER}:`))
        .at(-1)
const start = Date.now()
const minutesOn = n => vi.setSystemTime(start + n * 60 * 1000)

describe("a profile's older pages", () => {
    it('are read once in 10 minutes, and the checks between judge the items past the first page by that read', async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        minutesOn(0)
        let calls = installFetch(routes())
        const judged = { [NEWEST]: 'live', [LAST]: 'live', [OLD]: 'live', [GONE]: 'removed', [POST]: 'live' }
        expect(await lookup()).toEqual(judged)
        expect(olderPagesRead(calls)).toBe(1)
        expect(await lookupLine()).not.toContain('older pages read')

        // Meanwhile one comment is taken off the first page and one off the
        // older page: the first pages are read, the older page isn't
        minutesOn(1)
        const later = routes({ comments: commentsPage('') + thingIdEl(LAST) + more(LAST), older: [OLDEST] })
        calls = installFetch(later)
        expect(await lookup()).toEqual({ ...judged, [NEWEST]: 'removed' })
        expect(olderPagesRead(calls)).toBe(0)
        expect(await lookupLine()).toMatch(/, older pages read 1 min ago$/)
        // The canary reads the coverage, which is the older pages' own
        expect(await lookupLine()).toContain('coverage t1=0 t3=0,')

        minutesOn(10)
        calls = installFetch(later)
        expect(await lookup()).toEqual({ ...judged, [NEWEST]: 'removed', [OLD]: 'removed' })
        expect(olderPagesRead(calls)).toBe(1)
    })

    it('are read again at the next check after a read whose pagination stopped, and the streak counts on', async () => {
        const calls = installFetch(routes().filter(([path]) => path !== '/svc/shreddit/profiles/'))
        const coveredByFirstPages = { [NEWEST]: 'live', [LAST]: 'live', [POST]: 'live' }
        expect(await lookup()).toEqual(coveredByFirstPages)
        const first = olderPagesRead(calls)
        expect(first).toBeGreaterThan(0)
        expect(await lookup()).toEqual(coveredByFirstPages)
        expect(olderPagesRead(calls)).toBeGreaterThan(first)
        expect(__getLocalStorage()[OLDER_PAGES_KEY]).toBeUndefined()
        expect(__getLocalStorage().profile_pagination_consecutive_shortfalls).toBe(2)
    })

    it("aren't taken from another account's read", async () => {
        __resetStorage(
            {},
            { [OLDER_PAGES_KEY]: { user: 'someoneelse', t: Date.now(), ids: [], coverage: { t1: 0, t3: 0 } } },
        )
        const calls = installFetch(routes())
        await lookup()
        expect(olderPagesRead(calls)).toBe(1)
        expect(__getLocalStorage()[OLDER_PAGES_KEY].user).toBe(USER)
    })

    it("are read on every check with the news feed's olderPagesPace switch off", async () => {
        __resetStorage(
            {},
            {
                news_cache: {
                    feed: { messages: [], options: { mechanisms: { olderPagesPace: 'off' } } },
                    lastFetched: 1,
                },
            },
        )
        const calls = installFetch(routes())
        await lookup()
        await lookup()
        expect(olderPagesRead(calls)).toBe(2)
        expect(__getLocalStorage()[OLDER_PAGES_KEY]).toBeUndefined()
    })

    it("leave a tab the check couldn't read unjudged", async () => {
        installFetch(routes())
        await lookup()
        // The comments tab comes back as another page, so no comment is judged
        installFetch(routes({ comments: FRONT_PAGE }))
        expect(await lookup()).toEqual({ [POST]: 'live' })
        expect(__getLocalStorage()[OLDER_PAGES_KEY]).toBeDefined()
    })

    // A tab that listed nothing (empty, or hidden from logged-out visitors) may
    // list more than a page by the next check: a profile shown again after a
    // shadowban. Its items past the first page aren't covered by that read.
    it("don't cover a kind the read listed nothing of", async () => {
        const OLD_POST = 't3_aaaa1'
        __resetStorage(
            {},
            {
                news_cache: {
                    feed: { messages: [], options: { mechanisms: { absentPageVerification: 'off' } } },
                    lastFetched: 1,
                },
            },
        )
        installFetch(routes({ posts: emptyStatePage('posts') }))
        await lookup([NEWEST, OLD])
        delete __getLocalStorage()[WWW_ROUTE_STATE_KEY]
        installFetch(routes({ posts: thingIdEl(POST) + more(POST) }))
        const results = await lookupItemsByID_fromPublicProfile([POST, OLD_POST], USER, {})
        expect(results.map(({ data }) => data.name)).toEqual([POST])
    })

    it("are read at a check asked for from the options page, where an alarm's check keeps the last read", async () => {
        __resetStorage(
            {
                options: { removal_status: { track: true }, lock_status: { track: true } },
                user_subscriptions: {},
                other_subscriptions: {},
            },
            { [OLDER_PAGES_KEY]: { user: USER, t: Date.now(), ids: [], coverage: { t1: 0, t3: 0 } } },
        )
        // No login, so a check sends nothing
        fill([])
        browserMock.cookies = cookiesApi
        const cyclesDone = async () => (await getDiagEntries()).filter(e => e.m.includes('cycle done')).length
        try {
            await checkForChanges()
            await vi.waitFor(async () => expect(await cyclesDone()).toBe(1))
            expect(__getLocalStorage()[OLDER_PAGES_KEY]).toBeDefined()
            await checkForChanges(false, { bypassBackoff: true })
            expect(__getLocalStorage()[OLDER_PAGES_KEY]).toBeUndefined()
            await vi.waitFor(async () => expect(await cyclesDone()).toBe(2))
        } finally {
            delete browserMock.cookies
        }
    })
})

// The person writes more, and what the first page listed moves past it before
// the older pages are read again
describe('items pushed past the first page since the older pages were read', () => {
    // Written after that read, oldest first
    const [NEWER, NEWER2, NEWER3] = ['t1_zzz01', 't1_zzz02', 't1_zzz03']
    const mechanisms = options => ({
        news_cache: { feed: { messages: [], options: { mechanisms: options } }, lastFetched: 1 },
    })
    const withMeta = (ids, flags = {}) =>
        Object.fromEntries(
            ids.map(id => [
                id,
                { ...META[LAST], permalink: `/r/some/comments/abc123/t/${id.slice(3)}/`, ...flags[id] },
            ]),
        )

    // The read listed a comment, and a moderator removed it after that
    it("can't be read as approved by it: one alert, and an approval once two new reads list the comment", async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        const keys = getObjectNamesForThing(USER, true)
        __resetStorage({
            options: { removal_status: { track: true, notify: true }, lock_status: { track: true, notify: true } },
            user_subscriptions: { [USER]: true },
            other_subscriptions: {},
            [keys.removed]: {},
            [keys.approved]: {},
            [keys.locked]: {},
            [keys.unlocked]: {},
            [keys.changes]: [],
        })
        const created_utc = Math.floor(start / 1000) - 3600
        // A check at each of these minutes, and the changes recorded by then
        const checks = async (from, to, ids, page) => {
            const items = Object.fromEntries(
                Object.entries(withMeta(ids)).map(([name, m]) => [
                    name,
                    { ...m, name, author: USER, body: 'words', created_utc },
                ]),
            )
            for (let minute = from; minute <= to; minute++) {
                minutesOn(minute)
                installFetch(routes({ posts: emptyStatePage('posts'), ...page }))
                await _checkForChanges_thing_byId(ids, USER, true, structuredClone(__getSyncStorage()), 2, items)
                await new Promise(resolve => setImmediate(resolve))
            }
            return __getSyncStorage()[keys.changes].map(change => [change.i, change.g])
        }
        const before = [NEWEST, LAST, OLD]
        expect(await checks(0, 0, before)).toEqual([])
        // Removed while the first page reaches it: confirmed on its own page
        const removed = [[LAST, REMOVED]]
        expect(await checks(1, 5, before, { comments: firstPage([NEWEST, OLD]), older: [OLDEST] })).toEqual(removed)
        // Pushed past the first page, where only the read of minute 0 lists it
        const after = [NEWER2, NEWER, ...before]
        const pushed = { comments: firstPage([NEWER2, NEWER]), older: [NEWEST, OLD, OLDEST] }
        expect(await checks(6, 19, after, pushed)).toEqual(removed)
        // Approved again: the reads of minutes 20 and 30 list it
        const listed = { ...pushed, older: [NEWEST, LAST, OLD, OLDEST] }
        expect(await checks(20, 29, after, listed)).toEqual(removed)
        expect(await checks(30, 30, after, listed)).toEqual([...removed, [LAST, APPROVED]])
    })

    it.each([
        ['stays live with no removal seen', {}, 'live'],
        ['has no news with its removal recorded', { known_removed: true }, undefined],
        ['has no news with its removal being counted', { confirming: true }, undefined],
    ])('one it listed %s', async (_, flags, judged) => {
        installFetch(routes())
        await lookup()
        const calls = installFetch(routes({ comments: firstPage([NEWER2, NEWER]) }))
        const ids = [NEWER2, NEWER, NEWEST, LAST]
        expect((await lookup(ids, withMeta(ids, { [LAST]: flags })))[LAST]).toBe(judged)
        expect(olderPagesRead(calls)).toBe(0)
    })

    // Its own page may have been read before the removal too: that's kept for
    // two hours. So live there is no news, and only a removal counts.
    it.each([
        ['known_removed', 'live', undefined],
        ['known_removed', 'removed', 'removed'],
        ['known_removed', 'unreadable', undefined],
        ['confirming', 'live', undefined],
        ['confirming', 'removed', 'removed'],
    ])('a post it listed, %s and its own page %s, is judged %s', async (flag, ownPage, judged) => {
        const [FIRST_POST, NEXT_POST] = ['t3_zzzzz1', 't3_zzzzz2']
        const newer = thingIdEl(NEXT_POST) + thingIdEl(FIRST_POST) + more(FIRST_POST)
        const postPage = banner =>
            `<shreddit-post id="${POST}" author="${USER}" subreddit-name="some" permalink="/r/some/comments/${POST.slice(3)}/t/">${banner}</shreddit-post>`
        const page = {
            live: postPage(''),
            removed: postPage('<div slot="post-removed-banner">Removed by the moderators</div>'),
            unreadable: FRONT_PAGE,
        }[ownPage]
        const ids = [NEXT_POST, FIRST_POST, POST]
        installFetch(routes())
        await lookup()
        installFetch([...routes({ posts: newer }), [`/comments/abc123/t/${POST.slice(3)}/`, page]])
        // Posts get their own page read while they're young, or once one was recorded as removed
        const created_utc = Math.floor(Date.now() / 1000) - 3600
        expect((await lookup(ids, withMeta(ids, { [POST]: { [flag]: true, created_utc } })))[POST]).toBe(judged)
    })

    // Neither the read nor this check's first page reached it, so it isn't
    // missing: nothing is asked about it, and nothing said
    it.each([
        ['', {}],
        [", nor with the news feed's absentPageVerification switch off", mechanisms({ absentPageVerification: 'off' })],
    ])("one written since, which neither reached, isn't taken for removed%s", async (_, local) => {
        __resetStorage({}, local)
        installFetch(routes())
        await lookup()
        const calls = installFetch(routes({ comments: firstPage([NEWER3, NEWER2]) }))
        const ids = [NEWER3, NEWER2, NEWER, NEWEST]
        expect(await lookup(ids, withMeta(ids))).toEqual({ [NEWER3]: 'live', [NEWER2]: 'live', [NEWEST]: 'live' })
        expect(calls.filter(url => url.includes(NEWER.slice(3)))).toEqual([])
        expect(olderPagesRead(calls)).toBe(0)
    })
})
