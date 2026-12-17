// A profile's older pages (its "load more" partials) are read when they're due
// by reddit's own count of the reads (read-pace.ts), or every 10 minutes
// without one. Every check reads the first pages, and the checks between take
// the items past them from the last read that nothing stopped (requests.ts
// readPublicProfile). Reading them on every check drew a 429 every 20 minutes
// (2026-12-13).

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage, __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { lookupItemsByID_fromPublicProfile, makeOlderPagesDue, OLDER_PAGES_KEY } from '../../src/src/requests'
import { isProfilePaginationShort } from '../../src/src/lookup-status'
import { _resetRateHeaders } from '../../src/src/rate-headers'
import { checkForChanges, _checkForChanges_thing_byId } from '../../src/src/monitoring'
import { getObjectNamesForThing } from '../../src/src/storage'
import { REMOVED, APPROVED } from '../../src/src/common'
import { clearDiagLog } from '../../src/src/diaglog'
import { WWW_ROUTE_STATE_KEY } from '../../src/src/www-fetcher'
import { getDiagEntries } from '../mocks/diag-entries.js'
import { fill, cookiesApi } from '../mocks/cookies.js'
import { res } from '../mocks/responses.js'
import {
    USER,
    thingIdEl,
    loadMoreEl,
    emptyStatePage,
    commentEl,
    commentsPage,
    FRONT_PAGE,
    installFetch,
    usePublicLookupHooks,
} from '../mocks/public-profile.js'
import { countingReddit, clockAt, items, metaOf, unreadable, refused } from '../mocks/counting-reddit.js'

usePublicLookupHooks()

beforeEach(() => {
    _resetRateHeaders()
    return clearDiagLog()
})
afterEach(() => vi.useRealTimers())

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

const firstPage = ids => commentsPage('') + ids.map(thingIdEl).join('') + loadMoreEl(ids.at(-1))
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
const mechanisms = options => ({
    news_cache: { feed: { messages: [], options: { mechanisms: options } }, lastFetched: 1 },
})
const stored = () => __getLocalStorage()[OLDER_PAGES_KEY]
// What's stored of a read just now that listed these
const readNow = ids => ({
    user: USER,
    read: { t: Date.now(), ids, coverage: { t1: 0, t3: 0 } },
    tried: Date.now(),
    cost: 25,
})
const unreadInARow = () => __getLocalStorage().profile_pagination_consecutive_shortfalls
const start = Date.now()
const minutesOn = n => vi.setSystemTime(start + n * 60 * 1000)

describe("a profile's older pages", () => {
    it("are read once in 10 minutes without reddit's count, and the checks between judge the items past the first page by that read", async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        minutesOn(0)
        let calls = installFetch(routes())
        const judged = { [NEWEST]: 'live', [LAST]: 'live', [OLD]: 'live', [GONE]: 'removed', [POST]: 'live' }
        expect(await lookup()).toEqual(judged)
        expect(olderPagesRead(calls)).toBe(1)
        expect(await lookupLine()).toMatch(/, older pages read$/)

        // Meanwhile one comment is taken off the first page and one off the
        // older page: the first pages are read, the older page isn't
        minutesOn(1)
        const later = routes({ comments: firstPage([LAST]), older: [OLDEST] })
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

    it("aren't taken from another account's read", async () => {
        __resetStorage({}, { [OLDER_PAGES_KEY]: { ...readNow([]), user: 'someoneelse' } })
        const calls = installFetch(routes())
        await lookup()
        expect(olderPagesRead(calls)).toBe(1)
        expect(stored().user).toBe(USER)
    })

    it("are read on every check with the news feed's olderPagesPace switch off", async () => {
        const kept = readNow([OLD])
        __resetStorage({}, { ...mechanisms({ olderPagesPace: 'off' }), [OLDER_PAGES_KEY]: kept })
        const calls = installFetch(routes())
        await lookup()
        await lookup()
        expect(olderPagesRead(calls)).toBe(2)
        expect(stored()).toEqual(kept)
    })

    it("leave a tab the check couldn't read unjudged", async () => {
        installFetch(routes())
        await lookup()
        // The comments tab comes back as another page, so no comment is judged
        installFetch(routes({ comments: FRONT_PAGE }))
        expect(await lookup()).toEqual({ [POST]: 'live' })
    })

    it('are judged by the last read for the one tab when the other comes back unreadable', async () => {
        const [comments, posts] = [items('t1', 30), items('t3', 5)]
        const reddit = countingReddit({ comments, posts, headers: false })
        const ids = [...comments, ...posts]
        clockAt(0)
        expect(Object.keys(await lookup(ids, metaOf(ids)))).toEqual(ids)
        reddit.instead = ({ kind, tab }) => kind === 'first' && tab === 'posts' && unreadable()
        clockAt(1)
        expect(Object.keys(await lookup(ids, metaOf(ids)))).toEqual(comments)
        expect(reddit.sent.older).toHaveLength(1)
    })

    // A tab that listed nothing (empty, or hidden from logged-out visitors) may
    // list more than a page by the next check: a profile shown again after a
    // shadowban. Its items past the first page aren't covered by that read.
    it("don't cover a kind the read listed nothing of", async () => {
        const OLD_POST = 't3_aaaa1'
        __resetStorage({}, mechanisms({ absentPageVerification: 'off' }))
        installFetch(routes({ posts: emptyStatePage('posts') }))
        await lookup([NEWEST, OLD])
        delete __getLocalStorage()[WWW_ROUTE_STATE_KEY]
        installFetch(routes({ posts: thingIdEl(POST) + loadMoreEl(POST) }))
        const results = await lookupItemsByID_fromPublicProfile([POST, OLD_POST], USER, {})
        expect(results.map(({ data }) => data.name)).toEqual([POST])
    })

    it("are due at a check asked for from the options page, and not at an alarm's", async () => {
        const last = readNow([OLD])
        __resetStorage(
            {
                options: { removal_status: { track: true }, lock_status: { track: true } },
                user_subscriptions: {},
                other_subscriptions: {},
            },
            { [OLDER_PAGES_KEY]: last },
        )
        // No login, so a check sends nothing
        fill([])
        browserMock.cookies = cookiesApi
        const cyclesDone = async () => (await getDiagEntries()).filter(e => e.m.includes('cycle done')).length
        try {
            await checkForChanges()
            await vi.waitFor(async () => expect(await cyclesDone()).toBe(1))
            expect(stored()).toEqual(last)
            await checkForChanges(false, { bypassBackoff: true })
            // What they cost, and the last read, are still known
            expect(stored()).toEqual({ ...last, tried: 0 })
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
    const withMeta = (ids, flags = {}) =>
        Object.fromEntries(
            ids.map(id => [
                id,
                { ...META[LAST], permalink: `/r/some/comments/abc123/t/${id.slice(3)}/`, ...flags[id] },
            ]),
        )

    // A subscribed account, a check of these items by the monitoring code, and
    // the changes it has recorded
    const keys = getObjectNamesForThing(USER, true)
    const subscribed = {
        options: { removal_status: { track: true, notify: true }, lock_status: { track: true, notify: true } },
        user_subscriptions: { [USER]: true },
        other_subscriptions: {},
        [keys.removed]: {},
        [keys.approved]: {},
        [keys.locked]: {},
        [keys.unlocked]: {},
        [keys.changes]: [],
    }
    const monitor = async items => {
        await _checkForChanges_thing_byId(Object.keys(items), USER, true, structuredClone(__getSyncStorage()), 2, items)
        await new Promise(resolve => setImmediate(resolve))
    }
    const changes = () => __getSyncStorage()[keys.changes].map(change => [change.i, change.g])

    // The read listed a comment, and a moderator removed it after that
    it("can't be read as approved by it: one alert, and an approval once two new reads list the comment", async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        __resetStorage(subscribed)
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
                await monitor(items)
            }
            return changes()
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

    // A recent post's own page is read as well, and was live before the removal
    it("can't be read as approved by it, nor by a page read before the removal: a post", async () => {
        __resetStorage(subscribed)
        const [newer, ...posts] = items('t3', 12)
        const post = posts[7]
        const reddit = countingReddit({ posts, headers: false })
        const checks = async (from, to) => {
            for (let minute = from; minute <= to; minute++) {
                clockAt(minute)
                const created_utc = Math.floor(Date.now() / 1000) - 3600
                const meta = metaOf(reddit.posts, { author: USER, title: 'title', selftext: '', created_utc })
                await monitor(Object.fromEntries(Object.entries(meta).map(([name, m]) => [name, { ...m, name }])))
            }
            return changes()
        }
        expect(await checks(0, 0)).toEqual([])
        reddit.removed.add(post)
        const removed = [[post, REMOVED]]
        expect(await checks(1, 5)).toEqual(removed)
        reddit.posts = [newer, ...posts]
        expect(await checks(6, 19)).toEqual(removed)
        // Approved again: the read of minute 20 lists it
        reddit.removed.delete(post)
        expect(await checks(20, 40)).toEqual([...removed, [post, APPROVED]])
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
        const newer = thingIdEl(NEXT_POST) + thingIdEl(FIRST_POST) + loadMoreEl(FIRST_POST)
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

    // The author's own view is sure, whatever else lists it
    it("a post it listed, shown as removed by its author's own view, is judged removed", async () => {
        const posts = items('t3', 30)
        const reddit = countingReddit({ posts, headers: false })
        clockAt(0)
        await lookup(posts, metaOf(posts))
        const meta = metaOf(posts)
        Object.assign(meta[posts[20]], { confirming: true, removed_by_category: 'moderator' })
        clockAt(1)
        expect((await lookup(posts, meta))[posts[20]]).toBe('removed')
        expect(reddit.sent.older).toHaveLength(1)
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

// countingReddit counts its reads, tells the count in each answer and refuses
// what doesn't fit. One older page stands for the five of the account the pace
// was measured on: 25 units.
describe("the older pages by reddit's count", () => {
    // 8 on the first page, the rest on an older one
    const COMMENTS = items('t1', 33)
    const serve = given =>
        countingReddit({ comments: COMMENTS, ...given, costs: { first: 1, older: 25, own: 3, ...given?.costs } })
    const check = async (minute, ids = COMMENTS, extra) => {
        clockAt(minute)
        return lookup(ids, metaOf(ids, extra))
    }
    // The checks, a minute apart, that asked for an older page
    const asking = async (reddit, from, to, each = () => {}) => {
        const minutes = []
        for (let minute = from; minute <= to; minute++) {
            const before = reddit.sent.older.length
            each(minute, await check(minute))
            if (reddit.sent.older.length > before) minutes.push(minute)
        }
        return minutes
    }
    const allLive = Object.fromEntries(COMMENTS.map(id => [id, 'live']))

    it('are read as often as half of its window allows, and each check judges every item', async () => {
        const reddit = serve()
        const asked = await asking(reddit, 0, 19, (_, judged) => expect(judged).toEqual(allLive))
        expect(asked).toEqual([0, 2, 4, 7, 9, 11, 13, 15, 17, 19])
        expect(reddit).toMatchObject({ limited: 0, mostUsed: 145 })
        expect(stored()).toMatchObject({ user: USER, cost: 25 })
    })

    it('are read at every check once it allows enough, and less often when it allows less', async () => {
        expect(await asking(serve({ total: 1000 }), 0, 9)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
        __resetStorage()
        _resetRateHeaders()
        expect(await asking(serve({ total: 100 }), 0, 19)).toEqual([0, 8, 13, 19])
    })

    it.each([
        ["whose own answers don't carry it", { headers: false }, {}],
        ["with the news feed's olderPagesLearn switch off", {}, mechanisms({ olderPagesLearn: 'off' })],
    ])('are read every 10 minutes by a check %s', async (_, then, local) => {
        __resetStorage({}, local)
        const reddit = serve()
        await asking(reddit, 0, 1)
        Object.assign(reddit, then)
        expect(await asking(reddit, 2, 21)).toEqual([10, 20])
    })

    it('are read every 10 minutes for a day after a 429', async () => {
        const reddit = serve()
        await check(0)
        __getLocalStorage().rate_limit_last_hit = Date.now()
        expect(await asking(reddit, 1, 15)).toEqual([10])
    })

    describe('what they cost', () => {
        it('is measured again at each full read, up or down', async () => {
            const reddit = serve()
            await check(0)
            expect(stored().cost).toBe(25)
            for (const cost of [40, 10]) {
                reddit.costs.older = cost
                await check(60 + cost)
                expect(stored().cost).toBe(cost)
            }
        })

        // Two older pages of 25, and a try gets no further than the first
        it('goes up with a try that was stopped, and never down', async () => {
            const two = items('t1', 40)
            const reddit = serve({ comments: two })
            await check(0, two)
            const { read } = stored()
            expect(stored()).toMatchObject({ cost: 50, read: { t: Date.now() } })
            reddit.instead = ({ kind, after }) => kind === 'older' && after !== two[7] && unreadable()
            reddit.costs.older = 1
            await check(60, two)
            expect(stored()).toEqual({ user: USER, read, tried: Date.now(), failed: 1, cost: 50 })
            reddit.costs.older = 30
            await check(120, two)
            // The first one, and the second by three routes
            expect(stored()).toEqual({ user: USER, read, tried: Date.now(), failed: 2, cost: 120 })
        })

        it.each([
            ['the window turns during the read', () => clockAt(70), {}],
            [
                'the cookies start over during it',
                reddit => Object.assign(reddit, { cookies: 'another set', used: 0 }),
                {},
            ],
            ["the answers don't carry the count", () => {}, { headers: false }],
            ["the count doesn't move", () => {}, { costs: { first: 1, older: 0, own: 3 } }],
        ])('stays what it was when %s', async (_, meanwhile, then) => {
            const two = items('t1', 40)
            const reddit = serve({ comments: two })
            await check(0, two)
            Object.assign(reddit, then)
            reddit.instead = ({ after }) => {
                if (after === two[7]) meanwhile(reddit)
            }
            await check(65, two)
            expect(reddit.sent.older).toHaveLength(4)
            expect(stored().cost).toBe(50)
        })
    })

    describe('when reddit refuses them', () => {
        it('the last read serves for 10 minutes, and only the checks after that count toward the warning', async () => {
            const reddit = serve()
            await check(0)
            reddit.instead = ({ kind }) => kind === 'older' && unreadable()
            for (let minute = 1; minute <= 9; minute++) expect(await check(minute)).toEqual(allLive)
            expect(reddit.sent.older.length).toBeGreaterThan(1)
            expect(stored().read.t).toBe(Date.now() - 9 * 60 * 1000)
            expect(unreadInARow()).toBeUndefined()
            for (let minute = 10; minute <= 14; minute++) {
                expect(await isProfilePaginationShort()).toBe(false)
                expect(Object.keys(await check(minute))).toEqual(COMMENTS.slice(0, 8))
            }
            expect(unreadInARow()).toBe(5)
            expect(await isProfilePaginationShort()).toBe(true)
            // Read again, the warning ends
            reddit.instead = () => undefined
            await check(74)
            expect(await isProfilePaginationShort()).toBe(false)
        })

        // At the 10-minute pace the last read stops serving just as the next try is due
        it.each([
            ['answers 500', () => res(500, '')],
            ["answers with a page that can't be read", unreadable],
            [
                "can't be reached",
                () => {
                    throw new TypeError('Failed to fetch')
                },
            ],
        ])('once after a read, the next check asks again, so only one goes without them: it %s', async (_, answer) => {
            for (const [given, local, failing, asked] of [
                [{ headers: false }, {}, [10, 21], [0, 10, 11, 21, 22]],
                [{}, { rate_limit_last_hit: Date.UTC(2026, 11, 16, 10) }, [10, 21], [0, 10, 11, 21, 22]],
                // The first check after an install, when there's no cost to go by either
                [{ headers: false }, {}, [0, 11], [0, 1, 11, 12, 22]],
            ]) {
                __resetStorage({}, local)
                _resetRateHeaders()
                const reddit = serve(given)
                const without = []
                const fails = minute => {
                    reddit.instead = ({ kind }) => (kind === 'older' && failing.includes(minute) ? answer() : undefined)
                }
                fails(0)
                const minutes = await asking(reddit, 0, 22, (minute, judged) => {
                    if (Object.keys(judged).length < COMMENTS.length) without.push(minute)
                    fails(minute + 1)
                })
                expect(minutes).toEqual(asked)
                expect(without).toEqual(failing)
                expect(unreadInARow()).toBeUndefined()
            }
        })

        it('at a check someone asked for, the next one waits until the last read stops serving', async () => {
            const reddit = serve({ headers: false })
            await check(0)
            await makeOlderPagesDue()
            reddit.instead = ({ kind }) => kind === 'older' && unreadable()
            expect(await asking(reddit, 5, 5)).toEqual([5])
            reddit.instead = () => undefined
            expect(await asking(reddit, 6, 19, (_, judged) => expect(judged).toEqual(allLive))).toEqual([10])
        })

        // The last kept read only gets older, so going by its age would ask at every check.
        // The first try costs 75, by three routes, and the pace goes by that.
        it.each([
            ['by the count', {}, unreadable, [20, 21, 29, 34, 37, 39]],
            ['every 10 minutes without one', { headers: false }, unreadable, [20, 21, 31]],
            ['by the count, when it answers 500', {}, () => res(500, ''), [20, 21, 24, 27, 29, 31, 33, 35, 37, 39]],
        ])(
            "a page that can't be read is asked for at the same pace after that: %s",
            async (_, then, answer, expected) => {
                const reddit = serve()
                await check(0)
                Object.assign(reddit, then)
                reddit.instead = ({ kind }) => kind === 'older' && answer()
                expect(await asking(reddit, 20, 39)).toEqual(expected)
                expect(reddit.limited).toBe(0)
            },
        )

        // A 403 on every route: nothing is sent for 15 minutes, then 15 more (WWW_BLOCKED_WAITS_MS)
        it("a check that sends nothing while they rest isn't a try, so the first one after it asks", async () => {
            const reddit = serve()
            await check(0)
            reddit.instead = ({ kind }) => kind === 'older' && refused()
            expect(await asking(reddit, 1, 31)).toEqual([2, 17])
            reddit.instead = () => undefined
            expect(await check(32)).toEqual(allLive)
            expect(stored().read.t).toBe(Date.now())
        })

        it('with a 429, the check fails, and the next try waits', async () => {
            const reddit = serve()
            await check(0)
            // Its count had room
            reddit.instead = ({ kind }) => kind === 'older' && res(429, '')
            await expect(check(2)).rejects.toThrow(/429/)
            expect(stored()).toMatchObject({ read: { t: Date.now() - 2 * 60 * 1000 }, tried: Date.now() })
            reddit.instead = () => undefined
            expect(await asking(reddit, 3, 14)).toEqual([12])
        })

        // The last read listed it before a moderator removed it
        it("the last read doesn't undo a removal seen since", async () => {
            const reddit = serve()
            await check(0)
            reddit.instead = ({ kind }) => kind === 'older' && unreadable()
            const judged = await check(2, COMMENTS, { known_removed: true })
            expect(reddit.sent.older.length).toBeGreaterThan(1)
            expect(Object.keys(judged)).toEqual(COMMENTS.slice(0, 8))
        })
    })

    // Its count is trusted to slow them down, never to stop them
    it("wait an hour while the count leaves no room for them, and the warning says they aren't read", async () => {
        const reddit = serve({ total: 45 })
        expect(await asking(reddit, 0, 59)).toEqual([0])
        expect(reddit.limited).toBe(0)
        // From the 10th minute on, when the last read stopped serving
        expect(unreadInARow()).toBe(50)
        expect(await isProfilePaginationShort()).toBe(true)
        expect(await check(60)).toEqual(allLive)
        expect(await isProfilePaginationShort()).toBe(false)
    })

    it("aren't needed, nor missed, while every item is on the first page", async () => {
        const reddit = serve()
        await check(0)
        reddit.instead = ({ kind }) => kind === 'older' && unreadable()
        for (let minute = 1; minute <= 15; minute++) {
            await check(minute, COMMENTS.slice(0, 8))
            expect(await lookupLine()).not.toContain('older pages')
        }
        expect(reddit.sent.older).toHaveLength(1)
        expect(unreadInARow()).toBeUndefined()
    })

    it("are read, and serve the checks after, while the other tab can't be read", async () => {
        const post = 't3_mine11'
        const reddit = serve({
            posts: [post],
            instead: ({ kind, tab }) => kind === 'first' && tab === 'posts' && unreadable(),
        })
        // The posts of a read before it went wrong aren't taken for the new one's
        const ids = [...COMMENTS, post]
        expect(await asking(reddit, 0, 9, (_, judged) => expect(judged).toEqual(allLive))).toEqual([0, 2, 5, 7])
        expect(await check(10, ids)).toEqual(allLive)
        expect(unreadInARow()).toBeUndefined()
        reddit.instead = () => undefined
        expect(await check(11, ids)).toEqual({ ...allLive, [post]: 'live' })
    })

    it("aren't asked for once a first page was refused, as the check has failed", async () => {
        const reddit = serve({ instead: ({ kind, tab }) => kind === 'first' && tab === 'posts' && refused() })
        await expect(check(0)).rejects.toThrow(/403/)
        expect(reddit.sent.older).toEqual([])
        expect(stored()).toBeUndefined()
    })

    // What the extension canary makes of a lookup's line (its canary.mjs and
    // lib/report.mjs): a complaint, how far back it read, and why it stopped
    it('are told in the lookup line, with the count, where the canary still reads the rest', async () => {
        const COMPLAINT = /fail|error|429|403|challenge|skipping|unreadable|no logged-in/i
        const COVERAGE = /\bwww lookup \S+: .*?\bcoverage t1=([^\s,]+) t3=([^\s,]+)/
        const STOPPED = /\bwww lookup \S+: .*?, ((?:comments|posts) pagination stopped: .*)$/
        const reddit = serve()
        await check(0)
        expect(await lookupLine()).toMatch(/, older pages read at a cost of 25, 248 of 275 left, reset in 10\.0 min$/)
        await check(1)
        expect(await lookupLine()).toMatch(/, older pages read 1 min ago, 246 of 275 left, reset in 9\.0 min$/)
        expect(await lookupLine()).not.toMatch(COMPLAINT)
        expect(COVERAGE.exec(await lookupLine()).slice(1)).toEqual(['0', '0'])
        await check(2)
        expect(await lookupLine()).toMatch(/, older pages read at a cost of 25, 219 of 275 left, reset in 8\.0 min$/)
        reddit.instead = ({ kind }) => kind === 'older' && unreadable()
        await check(5)
        expect(await lookupLine()).toMatch(
            /, older pages read 3 min ago, \d+ of 275 left, reset in 5\.0 min, comments /,
        )
        expect(STOPPED.exec(await lookupLine())[1]).toMatch(/^comments pagination stopped: unreadable page: [^,]*$/)
        await check(20)
        expect(await lookupLine()).toMatch(/, older pages unread, \d+ of 275 left, reset in 10\.0 min, comments /)
    })
})

describe("a check's own pages by reddit's count", () => {
    const check = async (minute, ids, extra) => {
        clockAt(minute)
        return lookup(ids, metaOf(ids, extra))
    }

    // No list shows any of them, so each is checked on its own page, and the
    // older pages' cost is never known
    it('of a profile hidden from logged-out visitors all get read, with no 429', async () => {
        const ids = items('t1', 100)
        const judgedBy = async local => {
            __resetStorage({}, local)
            _resetRateHeaders()
            const reddit = countingReddit({ comments: ids, hidden: true })
            let judged = {}
            let minute = 0
            try {
                while (Object.keys(judged).length < ids.length) judged = await check(minute++, ids)
            } catch {
                /* a 429 on a first page fails its check */
            }
            return { limited: reddit.limited, mostUsed: reddit.mostUsed, judged: Object.keys(judged).length, minute }
        }
        const paced = await judgedBy({})
        expect(paced).toMatchObject({ limited: 0, judged: 100 })
        expect(paced.mostUsed).toBeLessThan(250)
        expect(paced.minute).toBeLessThanOrEqual(12)
        // As the last version did
        expect((await judgedBy(mechanisms({ olderPagesLearn: 'off' }))).limited).toBeGreaterThan(0)
    })

    it('come one a check when there is no room, for posts on the page and missing items alike', async () => {
        const missing = items('t1', 2)
        const posts = items('t3', 2)
        // 30 units a window: never enough for more than the first
        const reddit = countingReddit({ total: 30, posts, comments: [] })
        const recent = { created_utc: Date.UTC(2026, 11, 16, 11) / 1000 }
        const judged = []
        for (let minute = 0; minute < 4; minute++) {
            judged.push(Object.keys(await check(minute, [...missing, ...posts], recent)))
            expect(reddit.sent.own).toHaveLength(minute + 1)
        }
        // A post that shows on the page is live until its own page says otherwise;
        // a missing comment isn't judged before its own page was read
        expect(judged.map(ids => ids.filter(id => id.startsWith('t1_')))).toEqual([[], [], [missing[0]], missing])
    })
})
