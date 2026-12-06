// Your own posts and comments first (the plan's section of that name): after
// any 429, the reads the personal archive makes on its own, its extra reads,
// wait an hour from it and for a monitoring cycle, begun after it, that reads
// the person's own posts and comments through with no 429; two hours at most.
// Monitoring's own reads, and a click's check, go once the backoff has run
// out, as before. own_first.test.js has the wait's own rule; here, which reads
// ask it, and the extras' hourly caps it halves.
//
// Each row is one way the archive, or monitoring, comes to read Reddit. Add
// every new one to ROWS. Every row runs at each of TIMES after a 429: where
// its reads wait, nothing may go to Reddit; where they go, each must read
// Reddit, so no row passes by never reading at all.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { __resetStorage, __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { cookie, fill } from '../mocks/cookies.js'
import { clearDiagLog } from '../../src/src/diaglog'
import { ALARM_NAME } from '../../src/src/common'
import { _resetLoggedInFetchState } from '../../src/src/logged-in-fetch'
import { VIEWER_IDENTITY_KEY, VIEWER_KEY } from '../../src/src/viewer'
import {
    ARCHIVE_SETTINGS_KEY,
    CLEAN_CYCLE_KEY,
    RATE_LIMIT_BASE_MS,
    RATE_LIMIT_LAST_HIT_KEY,
} from '../../src/src/storage'
import { closeArchiveStore, keepComments, keepPosts, showCopies } from '../../src/src/archive-store'
import { _resetArchiveBackground } from '../../src/src/archive-background'
import { _resetArchiveCheck } from '../../src/src/archive-check'
import { WATCH_ALARM, WATCH_READS_KEY, _resetArchiveWatch } from '../../src/src/archive-watch'
import { WATCH_CHECKS_KEY } from '../../src/src/archive-messages'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const REDDIT_HOSTS = /(^|\.)(reddit\.com|redd\.it|redditmedia\.com|redditstatic\.com)$/i
const isReddit = url => {
    try {
        return REDDIT_HOSTS.test(new URL(url).hostname)
    } catch {
        return false
    }
}

// Every request any context sends. Reddit answers me.json with the user, and
// anything else with its edge's block page, so a read sends its first request
// and goes no further
const sent = []
const toReddit = () => sent.filter(isReddit)
const USER = 'alice'
const SECOND_ACCOUNT = 'helper'
const jsonAnswer = data =>
    new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } })
const blocked = () =>
    new Response('network security', { status: 403, headers: { 'content-type': 'text/html; charset=utf-8' } })
const asUsual = url =>
    /\/api\/me\.json/.test(url) ? jsonAnswer({ data: { name: USER } }) : isReddit(url) ? blocked() : jsonAnswer({})
// Every page a check reads gone, so a check reads each in turn
const pagesGone = url =>
    /\/api\/me\.json/.test(url)
        ? jsonAnswer({ data: { name: USER } })
        : isReddit(url)
          ? new Response('', { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } })
          : jsonAnswer({})
let reply = asUsual
Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    get: () => async url => {
        sent.push(String(url))
        return reply(String(url))
    },
    // Not loadBackground's fetch that never answers
    set() {},
})

const SYNC = {
    options: { removal_status: { track: true }, lock_status: { track: true } },
    user_subscriptions: { [USER]: true },
    other_subscriptions: {},
}
const LOCAL = {
    last_logged_in_user: USER,
    [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: 0, profiles: true },
}

const fromTab = (id, url) => ({ tab: { id, url }, frameId: 0, url })
// A thread page, and a comment read there that the archive kept
const THREAD_PAGE = 'https://www.reddit.com/r/pics/comments/abc123/a_title/'
const FROM_THREAD_TAB = fromTab(8, THREAD_PAGE)
const comment = (id, changes = {}) => ({
    id,
    post: 't3_abc123',
    parent: 't3_abc123',
    subreddit: 'pics',
    author: 'someone',
    created: Date.now() - HOUR,
    html: '<p>Words</p>',
    seen: Date.now(),
    ...changes,
})
const KEPT = 't1_kept1'
// A community's comment page, which reads comments of many threads
const FROM_LISTING_TAB = fromTab(10, 'https://old.reddit.com/r/pics/comments/')
// A community's new posts, and a post kept there
const FROM_NEW_POSTS_TAB = fromTab(11, 'https://www.reddit.com/r/pics/new/')
const POST = 't3_post1'
const post = (changes = {}) => ({
    id: POST,
    subreddit: 'pics',
    author: 'poster',
    created: Date.now() - HOUR,
    title: 'A title',
    html: '<p>Text</p>',
    seen: Date.now(),
    ...changes,
})
// A person's profile tabs, sorted new
const OWNER = 'someone'
const FROM_PROFILE_COMMENTS = fromTab(12, `https://www.reddit.com/user/${OWNER}/comments/?sort=new`)
const FROM_PROFILE_POSTS = fromTab(13, `https://www.reddit.com/user/${OWNER}/submitted/?sort=new`)
// The second account, connected, and known to be itself
const secondAccount = () => {
    const token = 'ab'.repeat(16)
    return {
        [VIEWER_KEY]: {
            name: SECOND_ACCOUNT,
            token,
            cookies: [
                {
                    name: 'reddit_session',
                    value: 'S2',
                    domain: '.reddit.com',
                    path: '/',
                    secure: true,
                    httpOnly: true,
                    hostOnly: false,
                    expirationDate: Date.now() / 1000 + 86400,
                },
            ],
            connectedAt: 1,
        },
        [VIEWER_IDENTITY_KEY]: { token, result: 'ok', t: Date.now() },
    }
}
// What a check that waits answers: the copies wait for another
const waited = ids => answer => expect(answer).toMatchObject({ ok: true, later: ids, stopped: 'resting' })

let background

// extra: whether the row's reads are extra reads. drive starts the row and
// returns its answer, if it has one; waits reads that answer where the row's
// reads wait.
const ROWS = [
    {
        name: "a thread page's own check of comments it no longer shows",
        extra: true,
        drive: async () => {
            await keepComments([comment(KEPT)])
            return background.send(
                { action: 'archive-check', post: 't3_abc123', ids: [KEPT], asked: false },
                FROM_THREAD_TAB,
            )
        },
        waits: waited([KEPT]),
    },
    {
        name: "a community comment page's own check of comments it no longer lists",
        extra: true,
        drive: async () => {
            await keepComments([comment(KEPT, { parent: '' })], new Map(), 'listing')
            return background.send(
                { action: 'archive-listing-check', community: 'pics', ids: [KEPT], asked: false },
                FROM_LISTING_TAB,
            )
        },
        waits: waited([KEPT]),
    },
    {
        name: "a community's new posts page's own check of posts it no longer lists",
        extra: true,
        drive: async () => {
            await keepPosts([post()], 'new')
            return background.send(
                { action: 'archive-posts-check', community: 'pics', ids: [POST], asked: false },
                FROM_NEW_POSTS_TAB,
            )
        },
        waits: waited([POST]),
    },
    {
        name: "a profile page's own check of comments it no longer lists",
        extra: true,
        drive: async () => {
            await keepComments([comment(KEPT, { parent: '' })], new Map(), 'profile')
            return background.send(
                { action: 'archive-profile-check', owner: OWNER, kind: 'comments', ids: [KEPT], asked: false },
                FROM_PROFILE_COMMENTS,
            )
        },
        waits: waited([KEPT]),
    },
    {
        name: "a profile page's own check of posts it no longer lists",
        extra: true,
        drive: async () => {
            await keepPosts([post({ author: OWNER })], 'profile')
            return background.send(
                { action: 'archive-profile-check', owner: OWNER, kind: 'posts', ids: [POST], asked: false },
                FROM_PROFILE_POSTS,
            )
        },
        waits: waited([POST]),
    },
    {
        name: "watching's round, reading someone due",
        extra: true,
        drive: () => {
            __getLocalStorage().archive_watched = [{ name: OWNER, since: Date.now() - DAY }]
            background.alarm(WATCH_ALARM)
        },
    },
    {
        name: "watching's round, with a second account connected and the day's block read due",
        extra: true,
        drive: () => {
            Object.assign(__getLocalStorage(), secondAccount(), {
                archive_watched: [{ name: OWNER, since: Date.now() - DAY }],
            })
            background.alarm(WATCH_ALARM)
        },
    },
    {
        name: "watching's round, with checks a read started",
        extra: true,
        drive: async () => {
            // Read a minute ago, so the round reads no one, and what the read
            // found missing waits for its check
            const since = Date.now() - HOUR
            const at = Date.now() - MINUTE
            Object.assign(__getLocalStorage(), {
                archive_watched: [{ name: OWNER, since, readAt: at }],
                [WATCH_CHECKS_KEY]: { [OWNER]: { since, resetAt: 0, at, ids: [KEPT] } },
            })
            await keepComments([comment(KEPT)])
            background.alarm(WATCH_ALARM)
        },
    },
    {
        name: "watching's round, with no one due and a removal of theirs due its weekly read",
        extra: true,
        drive: async () => {
            // Read a minute ago, so the round reads no one, and their comment
            // found removed 8 days ago is due its weekly read
            __getLocalStorage().archive_watched = [
                { name: OWNER, since: Date.now() - DAY, readAt: Date.now() - MINUTE },
            ]
            await keepComments([comment(KEPT, { seen: Date.now() - 9 * DAY })])
            await showCopies('t3_abc123', [KEPT], Date.now() - 8 * DAY, 'thread')
            background.alarm(WATCH_ALARM)
        },
    },
    {
        name: "a click on a thread page's check button",
        extra: false,
        drive: async () => {
            await keepComments([comment(KEPT)])
            return background.send(
                { action: 'archive-check', post: 't3_abc123', ids: [KEPT], asked: true },
                FROM_THREAD_TAB,
            )
        },
        waits: waited([KEPT]),
    },
    {
        name: "a click on a community comment page's check button",
        extra: false,
        drive: async () => {
            await keepComments([comment(KEPT, { parent: '' })], new Map(), 'listing')
            return background.send(
                { action: 'archive-listing-check', community: 'pics', ids: [KEPT], asked: true },
                FROM_LISTING_TAB,
            )
        },
        waits: waited([KEPT]),
    },
    {
        name: "a click on a new posts page's check button",
        extra: false,
        drive: async () => {
            await keepPosts([post()], 'new')
            return background.send(
                { action: 'archive-posts-check', community: 'pics', ids: [POST], asked: true },
                FROM_NEW_POSTS_TAB,
            )
        },
        waits: waited([POST]),
    },
    {
        name: "a click on a profile page's check button, of a comment",
        extra: false,
        drive: async () => {
            await keepComments([comment(KEPT, { parent: '' })], new Map(), 'profile')
            return background.send(
                { action: 'archive-profile-check', owner: OWNER, kind: 'comments', ids: [KEPT], asked: true },
                FROM_PROFILE_COMMENTS,
            )
        },
        waits: waited([KEPT]),
    },
    {
        name: "a click on a profile page's check button, of a post",
        extra: false,
        drive: async () => {
            await keepPosts([post({ author: OWNER })], 'profile')
            return background.send(
                { action: 'archive-profile-check', owner: OWNER, kind: 'posts', ids: [POST], asked: true },
                FROM_PROFILE_POSTS,
            )
        },
        waits: waited([POST]),
    },
    {
        // Last, as its cycle runs on past the row's answer
        name: 'the monitoring alarm',
        extra: false,
        drive: () => background.alarm(ALARM_NAME),
    },
]

// A 429 that came that long ago, its backoff of 2 minutes started then, met
// by an extra read or by monitoring
const hitAgo = (ago, extra = false) => {
    const hit = Date.now() - ago
    Object.assign(__getLocalStorage(), {
        [RATE_LIMIT_LAST_HIT_KEY]: hit,
        rate_limit_until: hit + RATE_LIMIT_BASE_MS,
        rate_limit_level: 1,
        ...(extra && { rate_limit_extra_hit: hit }),
    })
    return hit
}

// After a 429 that monitoring met: how long after, and how long after it a
// monitoring cycle that read the person's own through with no 429 began, if
// one did; whether extra reads go, and whether the others do
const TIMES = [
    { name: 'a minute after a 429, while its backoff runs', after: MINUTE, extraGo: false, othersGo: false },
    { name: 'half an hour after a 429', after: 30 * MINUTE, extraGo: false, othersGo: true },
    {
        name: 'an hour after a 429, with no monitoring cycle read through since',
        after: HOUR,
        extraGo: false,
        othersGo: true,
    },
    {
        name: 'an hour after a 429, a monitoring cycle having read through since',
        after: HOUR,
        cycle: 10 * MINUTE,
        extraGo: true,
        othersGo: true,
    },
    {
        name: 'two hours after a 429, with no monitoring cycle read through since',
        after: 2 * HOUR,
        extraGo: true,
        othersGo: true,
    },
]

// Long enough for any row's waits: a cycle's jitter, the checks' gap between
// reads
const SETTLE_MS = 60 * 1000

const freshStore = async () => {
    closeArchiveStore()
    await new Promise(resolve => {
        const r = indexedDB.deleteDatabase('personal-archive')
        r.onsuccess = r.onerror = r.onblocked = resolve
    })
}

beforeAll(async () => {
    __resetStorage(SYNC, LOCAL)
    fill([cookie('reddit_session', 'S1')])
    background = await loadBackground()
    await new Promise(resolve => setTimeout(resolve, 50))
})

// Each test starts well after the last one, so no pace, throttle or overlap
// window a test leaves behind holds the next one back
let clock = Date.now()
beforeEach(async () => {
    await freshStore()
    clock += 3 * HOUR
    vi.useFakeTimers({ now: clock })
    __resetStorage(SYNC, LOCAL)
    fill([cookie('reddit_session', 'S1')])
    _resetLoggedInFetchState()
    _resetArchiveBackground()
    _resetArchiveCheck()
    _resetArchiveWatch()
    reply = asUsual
    await clearDiagLog()
    sent.length = 0
})
afterEach(async () => {
    // Whatever a test left going ends before the next starts
    await vi.advanceTimersByTimeAsync(SETTLE_MS)
    vi.useRealTimers()
})

for (const { name, after, cycle, extraGo, othersGo } of TIMES) {
    describe(name, () => {
        beforeEach(() => {
            const hit = hitAgo(after)
            if (cycle !== undefined) __getLocalStorage()[CLEAN_CYCLE_KEY] = hit + cycle
        })

        for (const row of ROWS) {
            const goes = row.extra ? extraGo : othersGo
            it(`${row.name} ${goes ? 'reads Reddit' : 'sends nothing to Reddit'}`, async () => {
                const answer = Promise.resolve(row.drive())
                await vi.advanceTimersByTimeAsync(SETTLE_MS)
                if (goes) expect(toReddit()).not.toEqual([])
                else expect(toReddit()).toEqual([])
                // Awaited even with nothing to check, so a row that fails to start fails
                const answered = await answer
                if (!goes && row.waits) row.waits(answered)
            })
        }
    })
}

// The copies whose own pages were read, by the ids given
const pagesRead = ids => ids.filter(id => toReddit().some(url => url.includes(`/${id.slice(3)}/`)))
const ids = (prefix, count) => Array.from({ length: count }, (_, n) => `${prefix}${n}`)
// The work given, with the clock moved on past any wait in it, as the store's
// own waits are the clock's: what it answers
const settled = async work => {
    const done = work()
    await vi.advanceTimersByTimeAsync(SETTLE_MS)
    return done
}
// A check of the comments given, kept from a community's comment page
// A check of the copies given by the page given: a community's comment page,
// of comments, or its new posts, of posts, which share the hour's checks
const CAPPED = {
    "a community comment page's": {
        prefix: 't1_kc',
        keep: asked =>
            keepComments(
                asked.map(id => comment(id, { parent: '' })),
                new Map(),
                'listing',
            ),
        action: 'archive-listing-check',
        from: FROM_LISTING_TAB,
    },
    "a community's new posts page's": {
        prefix: 't3_kp',
        keep: asked =>
            keepPosts(
                asked.map(id => post({ id })),
                'new',
            ),
        action: 'archive-posts-check',
        from: FROM_NEW_POSTS_TAB,
    },
}
const cappedCheck = (page, asked, ask = false) =>
    settled(async () => {
        await CAPPED[page].keep(asked)
        return background.send(
            { action: CAPPED[page].action, community: 'pics', ids: asked, asked: ask },
            CAPPED[page].from,
        )
    })
// Two reads this hour: 4 left of 6, 1 of 3
const twoReadsThisHour = () => [Date.now() - 20 * MINUTE, Date.now() - 10 * MINUTE]

describe("the extras' hourly caps, two hours after a 429, so extra reads go", () => {
    beforeEach(() => {
        reply = pagesGone
    })

    describe.each(Object.keys(CAPPED))('%s own check of 10', page => {
        it.each([
            ['an extra read met', true, 5, { stopped: 'halved' }],
            ['monitoring met', false, 10, {}],
        ])('after a 429 %s, reads %s', async (_, extra, reads, stopped) => {
            hitAgo(2 * HOUR, extra)
            const asked = ids(CAPPED[page].prefix, 10)
            const answered = await cappedCheck(page, asked)
            expect(pagesRead(asked)).toEqual(asked.slice(0, reads))
            expect(answered).toMatchObject({ ok: true, later: asked.slice(reads), ...stopped })
            if (!extra) expect(answered).not.toHaveProperty('stopped')
        })

        it("on a click isn't capped by the halved cap", async () => {
            hitAgo(2 * HOUR, true)
            const asked = ids(CAPPED[page].prefix, 10)
            const answered = await cappedCheck(page, asked, true)
            expect(pagesRead(asked)).toEqual(asked)
            expect(answered).toMatchObject({ ok: true, later: [] })
        })
    })

    it("a thread page's own check still reads its 3 after an extra read's 429", async () => {
        hitAgo(2 * HOUR, true)
        const asked = ids('t1_kc', 3)
        const answered = await settled(async () => {
            await keepComments(asked.map(id => comment(id)))
            return background.send(
                { action: 'archive-check', post: 't3_abc123', ids: asked, asked: false },
                FROM_THREAD_TAB,
            )
        })
        expect(pagesRead(asked)).toEqual(asked)
        expect(answered).toMatchObject({ ok: true, later: [] })
    })

    it.each([
        ['monitoring met', false, true],
        ['an extra read met', true, false],
    ])("watching's round with two reads this hour, after a 429 %s, reads someone due: %s", async (_, extra, reads) => {
        hitAgo(2 * HOUR, extra)
        Object.assign(__getLocalStorage(), {
            archive_watched: [{ name: OWNER, since: Date.now() - DAY }],
            [WATCH_READS_KEY]: twoReadsThisHour(),
        })
        await settled(async () => background.alarm(WATCH_ALARM))
        expect(toReddit().some(url => url.includes(`/user/${OWNER}/`))).toBe(reads)
    })

    it.each([
        ['monitoring met', false, 2],
        ['an extra read met', true, 1],
    ])(
        "watching's round with two reads this hour, after a 429 %s, checks %s of the two its read started",
        async (_, extra, reads) => {
            hitAgo(2 * HOUR, extra)
            const since = Date.now() - HOUR
            const at = Date.now() - MINUTE
            const asked = ids('t1_kc', 2)
            Object.assign(__getLocalStorage(), {
                archive_watched: [{ name: OWNER, since, readAt: at }],
                [WATCH_CHECKS_KEY]: { [OWNER]: { since, resetAt: 0, at, ids: asked } },
                [WATCH_READS_KEY]: twoReadsThisHour(),
            })
            await settled(async () => {
                await keepComments(asked.map(id => comment(id)))
                background.alarm(WATCH_ALARM)
            })
            expect(pagesRead(asked)).toEqual(asked.slice(0, reads))
        },
    )

    // The room a person's read needs kept: 3 of 6, none of 3
    it.each([
        ['monitoring met', false, true],
        ['an extra read met', true, false],
    ])("watching's round, after a 429 %s, gives a removal its weekly read: %s", async (_, extra, reads) => {
        hitAgo(2 * HOUR, extra)
        __getLocalStorage().archive_watched = [{ name: OWNER, since: Date.now() - DAY, readAt: Date.now() - MINUTE }]
        await settled(async () => {
            await keepComments([comment(KEPT, { seen: Date.now() - 9 * DAY })])
            await showCopies('t3_abc123', [KEPT], Date.now() - 8 * DAY, 'thread')
            background.alarm(WATCH_ALARM)
        })
        expect(pagesRead([KEPT]).length > 0).toBe(reads)
    })
})

// Whose 429 halves the extras' caps: an extra read's, and no other's. Each row
// meets Reddit's 429 where its reply says, with no 429 before.
describe('a 429 a read meets', () => {
    const limitedAt = place => url => (place.test(url) ? new Response('', { status: 429 }) : asUsual(url))
    const COMMENT_PAGE = /\/comments\/abc123\//
    const ME = /\/api\/me\.json/
    const LISTING = new RegExp(`/user/${OWNER}/`)
    const OWN_LISTING = /\/user\/me\.json/
    // The second account, connected, last known itself an hour ago, so the
    // first read it would make asks Reddit who it is again
    const secondAccountToAsk = () => {
        const account = secondAccount()
        account[VIEWER_IDENTITY_KEY].t = Date.now() - HOUR
        return account
    }
    const row = name => ROWS.find(row => row.name === name).drive
    const AUTOMATIC = "a thread page's own check of comments it no longer shows"
    const CLICK = "a click on a thread page's check button"
    const CASES = [
        {
            name: "a thread page's own check, on a comment's page",
            place: COMMENT_PAGE,
            halves: true,
            drive: row(AUTOMATIC),
        },
        { name: "a click's check, on a comment's page", place: COMMENT_PAGE, halves: false, drive: row(CLICK) },
        {
            name: "a thread page's own check, asking who the second account is",
            place: ME,
            halves: true,
            drive: () => {
                Object.assign(__getLocalStorage(), secondAccountToAsk())
                return row(AUTOMATIC)()
            },
        },
        {
            name: "a click's check, asking who the second account is",
            place: ME,
            halves: false,
            drive: () => {
                Object.assign(__getLocalStorage(), secondAccountToAsk())
                return row(CLICK)()
            },
        },
        {
            name: "watching's round, on a listing",
            place: LISTING,
            halves: true,
            drive: row("watching's round, reading someone due"),
        },
        {
            name: "watching's round, asking who the second account is",
            place: ME,
            halves: true,
            drive: () => {
                Object.assign(__getLocalStorage(), secondAccountToAsk())
                return row("watching's round, reading someone due")()
            },
        },
        {
            name: "watching's round, on the page of a check a read started",
            place: COMMENT_PAGE,
            halves: true,
            drive: row("watching's round, with checks a read started"),
        },
        {
            name: "watching's round, on a removal's page at its weekly read",
            place: COMMENT_PAGE,
            halves: true,
            drive: row("watching's round, with no one due and a removal of theirs due its weekly read"),
        },
        {
            name: "monitoring, on the person's own listing",
            place: OWN_LISTING,
            halves: false,
            drive: row('the monitoring alarm'),
        },
    ]

    it.each(CASES)('$name: halves them, $halves', async ({ place, halves, drive }) => {
        reply = limitedAt(place)
        await settled(async () => drive())
        expect(__getLocalStorage()[RATE_LIMIT_LAST_HIT_KEY]).toBeGreaterThan(0)
        expect('rate_limit_extra_hit' in __getLocalStorage()).toBe(halves)
    })
})
