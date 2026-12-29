// Nothing that repeats on its own writes to the saved diagnostic log when it
// finds no login: not a page's poll, not a timer, not a stream of events. The
// monitoring cycle is the one exception, since its lines are the record. A
// miss's lines go to the console only, or come no more often than the cycle
// runs. The welcome page's poll once wrote about 1,800 lines an hour into the
// log people copy for bug reports.
//
// Each row is one way to find no login, or one thing that repeats. Add a row
// for anything new that repeats and can look for the login: a page's poll, a
// timer or alarm, or a listener on cookies, tabs or storage.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import browserMock, { __resetStorage, __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { cookie, fill, jar, cookiesApi } from '../mocks/cookies.js'
import { json, refusing, res, untilAborted } from '../mocks/responses.js'
import { getDiagEntries } from '../mocks/diag-entries.js'
import { clearDiagLog } from '../../src/src/diaglog'
import { _resetLoggedInFetchState, WWW_FETCH_TIMEOUT_MS } from '../../src/src/logged-in-fetch'
import { LOGGED_IN_VIEW_UNAVAILABLE } from '../../src/src/reddit-auth'
import { INTERVAL_DEFAULT } from '../../src/src/storage'
import { ALARM_NAME } from '../../src/src/common'
import { VIEWER_CONNECT_KEY, VIEWER_IDENTITY_KEY, VIEWER_KEY } from '../../src/src/viewer'
import { ARCHIVE_SETTINGS_KEY } from '../../src/src/storage'
import { _resetArchiveBackground } from '../../src/src/archive-background'
import { clearArchive, closeArchiveStore, keepComments, showCopies } from '../../src/src/archive-store'
import { _checkPace } from '../../src/src/archive-check'
import { WATCH_ALARM, watchRound } from '../../src/src/archive-watch'
import { WATCH_CHECKS_KEY } from '../../src/src/archive-messages'
import { GOOD, noteOwnListAnswer, readOwnPages } from '../../src/src/own-pages'
import { lookupItemsByID } from '../../src/src/requests'
import { toStoredCookie } from '../../src/src/viewer'
import { commentPage, profileComment, profileFeed } from '../reddit-markup.js'

// The cycle, whose misses are the record
vi.mock('../../src/src/monitoring', async importOriginal => ({ ...(await importOriginal()), checkForChanges: vi.fn() }))

// The background's cookie, tab and alarm listeners, which loadBackground
// doesn't hand back: kept as the script adds them, so a test can fire them
const heard = { cookies: [], tabs: [], alarms: [] }
const keeping = list => ({ addListener: fn => list.push(fn), removeListener() {}, hasListener: () => false })
const keepListeners = (api, name, list) =>
    Object.defineProperty(api, name, { configurable: true, get: () => keeping(list), set() {} })
keepListeners(chrome.tabs, 'onUpdated', heard.tabs)
keepListeners(chrome.alarms, 'onAlarm', heard.alarms)
// loadBackground puts in a whole cookies API, whose onChanged is kept
let chromeCookies
Object.defineProperty(chrome, 'cookies', {
    configurable: true,
    get: () => chromeCookies,
    set: api => {
        chromeCookies = { ...api, onChanged: keeping(heard.cookies) }
    },
})

// What the browser tells the background
const cookieChanged = c => heard.cookies.forEach(listener => listener({ removed: false, cookie: c, cause: 'explicit' }))
// As Reddit expires one, which isn't the first half of a new value
const cookieRemoved = c =>
    heard.cookies.forEach(listener => listener({ removed: true, cookie: c, cause: 'expired_overwrite' }))
const pageLoaded = (tabId, url) =>
    heard.tabs.forEach(listener => listener(tabId, { status: 'complete' }, { id: tabId, url }))
const alarmRang = name => heard.alarms.forEach(listener => listener({ name }))

let background

beforeAll(async () => {
    background = await loadBackground()
})

beforeEach(async () => {
    __resetStorage({ options: {}, user_subscriptions: {}, other_subscriptions: {} })
    fill([])
    _resetLoggedInFetchState()
    await clearDiagLog()
})

const savedLines = async () => (await getDiagEntries()).map(entry => entry.m)
// The line the login check writes for each host it asks
const missed = reason =>
    ['www', 'old'].map(
        host => `getLoggedinUser direct fetch failed (https://${host}.reddit.com/api/me.json): ${reason}`,
    )
const unsure = reason => ({ success: false, indeterminate: true, reason })
const NON_JSON = 'non-JSON response (challenge or HTML page)'
const meJsonReads = fetch => fetch.mock.calls.filter(([url]) => String(url).includes('/api/me.json')).length

const signedIn = () => fill([cookie('reddit_session', 'S1')])
// A second account signs in in tab 7, and the browser holds its login
const signingIn = () => {
    fill([cookie('reddit_session', 'B1')])
    __getLocalStorage()[VIEWER_CONNECT_KEY] = { started: Date.now(), mainUser: 'alice', main: [], tabId: 7 }
}
// A www.reddit.com tab, without which the cookies aren't saved, and the
// browser's cookies as the jar holds them
const openRedditTab = () => {
    vi.spyOn(chrome.tabs, 'query').mockImplementation((query, callback) =>
        callback(String(query?.url).includes('*://*.reddit.com/*') ? [{ id: 3, url: 'https://www.reddit.com/' }] : []),
    )
    vi.spyOn(chrome.cookies, 'getAll').mockImplementation((query, callback) => callback([...jar.values()]))
}
// Matches parse_html/new.ts solveChallenge: the js_challenge marker, the
// string-doubling puzzle and a token input
const CHALLENGE_HTML =
    '<html><body>js_challenge <script>await(async e=>e+e)("abc")</script>' +
    '<input type="hidden" name="token" value="tok123"></body></html>'

// Each way the poll can find no login. console: what it shows there instead.
const quietMisses = [
    [
        "there's no login cookie",
        { setup: () => fill([]), answer: { success: false, indeterminate: false, unasked: true }, console: [] },
    ],
    ['reddit refuses me.json on both hosts with 403s', { answer: unsure('status 403'), console: missed('status 403') }],
    [
        'reddit answers a 429',
        { fetch: async () => res(429, ''), answer: unsure('status 429'), console: missed('status 429') },
    ],
    [
        'reddit answers a challenge page, and its solution gets one too',
        {
            fetch: async () => res(200, CHALLENGE_HTML),
            answer: unsure(NON_JSON),
            console: [
                '[reveddit] me.json challenge detected on www.reddit.com — retrying with solution',
                ...missed(NON_JSON),
            ],
        },
    ],
    [
        "reddit answers a challenge page there's no solving",
        {
            fetch: async () => res(200, '<html>some interstitial</html>'),
            answer: unsure(NON_JSON),
            console: missed(NON_JSON),
        },
    ],
    [
        'the request fails on the network',
        {
            fetch: async () => {
                throw new TypeError('Failed to fetch')
            },
            answer: unsure('network error: Failed to fetch'),
            console: missed('network error: Failed to fetch'),
        },
    ],
    [
        'reddit never answers',
        {
            fetch: (url, init) => untilAborted(init.signal),
            // Both hosts' deadlines
            wait: 2 * WWW_FETCH_TIMEOUT_MS,
            answer: unsure('network error: aborted'),
            console: missed('network error: aborted'),
        },
    ],
    [
        'the stored cookies go back and reddit still refuses them',
        {
            setup: () => {
                __getLocalStorage().stored_reddit_cookie_objects = [cookie('token_v2', 'T2')]
            },
            answer: unsure('status 403'),
            console: [...missed('status 403'), 'Failed to authenticate with stored cookies'],
        },
    ],
    [
        'a second account is signing in',
        {
            setup: signingIn,
            answer: { success: false, indeterminate: true, reason: 'a second account is signing in' },
            console: [],
        },
    ],
    [
        "saving reddit's cookies fails",
        {
            setup: () => {
                openRedditTab()
                const set = chrome.storage.local.set
                vi.spyOn(chrome.storage.local, 'set').mockImplementation((items, callback) => {
                    if ('stored_reddit_cookie_objects' in items) throw new Error('QUOTA_BYTES quota exceeded')
                    return set(items, callback)
                })
            },
            answer: { success: false },
            console: ['try-reconnect error:'],
        },
    ],
]

describe("the welcome page's poll, a quiet Connect, keeps a miss out of the saved log", () => {
    it.each(quietMisses)('when %s', async (_, row) => {
        signedIn()
        row.setup?.()
        vi.stubGlobal('fetch', vi.fn(row.fetch ?? refusing()))
        const logged = vi.spyOn(console, 'log')
        if (row.wait) vi.useFakeTimers()
        const answer = background.send({ action: 'try-reconnect', quiet: true })
        if (row.wait) await vi.advanceTimersByTimeAsync(row.wait)
        expect(await answer).toEqual(row.answer)
        expect(await savedLines()).toEqual([])
        // Still there to see in the console
        expect(logged.mock.calls.map(([line]) => line)).toEqual(expect.arrayContaining(row.console))
    })

    // So the rows above can't pass with nothing logged at all
    it("but the popup's Connect, which isn't quiet, writes its miss there", async () => {
        signedIn()
        vi.stubGlobal('fetch', vi.fn(refusing()))
        expect(await background.send({ action: 'try-reconnect' })).toEqual(unsure('status 403'))
        expect(await savedLines()).toEqual(missed('status 403'))
    })
})

// Ten minutes of each, against the cycle's runs in those ten minutes at the
// interval a new install has
const TEN_MINUTES = 10 * 60 * 1000
const CYCLES = TEN_MINUTES / (INTERVAL_DEFAULT * 60 * 1000)
// Each starts a day after the last, so no throttle remembers the one before
let startAt = Date.now()
const nextStart = () => (startAt += 24 * 60 * 60 * 1000)

// Reddit refusing me.json after setup, with each me.json read a look
const whileRefused = (setup, repeat) => () => {
    setup()
    const fetch = vi.fn(refusing())
    vi.stubGlobal('fetch', fetch)
    return { repeat, looked: () => meJsonReads(fetch) }
}
// Signed in, in a reddit tab, with the warning that reddit keeps refusing the
// login check: one a login settles, which cookie changes and page loads try to
// clear
const loginRefused = () => {
    signedIn()
    openRedditTab()
    __getLocalStorage().error_status = LOGGED_IN_VIEW_UNAVAILABLE
}
// A message to the background, with each answer that says what it found a look
const asking = (message, sender, found) => () => {
    let looks = 0
    return {
        repeat: () =>
            background.send(message, sender).then(answer => {
                if (answer && found(answer)) looks++
            }),
        looked: () => looks,
    }
}

// Each thing that repeats: how often, and what it does each time (repeat)
// once start has set it up. looked counts its looks for the login, so a row
// can't pass by never reaching it.
const repeating = [
    [
        "the welcome page's poll, every 2 seconds, while reddit refuses me.json",
        {
            every: 2000,
            start: whileRefused(signedIn, () => background.send({ action: 'try-reconnect', quiet: true })),
        },
    ],
    // A new value for a cookie that isn't a login's is only counted, so it's no
    // row here (reddit_answer_costs.test.js)
    [
        "reddit's login cookie changing every 5 seconds while reddit refuses me.json",
        {
            every: 5000,
            start: whileRefused(loginRefused, i => {
                fill([cookie('reddit_session', `S${i}`)])
                cookieChanged(cookie('reddit_session', `S${i}`))
            }),
        },
    ],
    [
        'reddit pages loading every 15 seconds while reddit refuses me.json',
        { every: 15000, start: whileRefused(loginRefused, () => pageLoaded(3, 'https://www.reddit.com/r/test/')) },
    ],
    [
        "reddit's cookies going every 5 seconds, in a reddit tab, while nobody is signed in",
        {
            every: 5000,
            start: () => {
                openRedditTab()
                // The other warning a login settles
                __getLocalStorage().error_status = 'needs_user'
                vi.stubGlobal('fetch', vi.fn(refusing()))
                const before = cookiesApi.get.mock.calls.length
                return {
                    // The jar changes too, so each one is saved
                    repeat: i => {
                        fill([cookie('loid', `L${i}`)])
                        cookieRemoved(cookie('session_tracker', `t${i}`))
                    },
                    // Asking the browser for the login cookie
                    looked: () => cookiesApi.get.mock.calls.length - before,
                }
            },
        },
    ],
    [
        "pages loading every 30 seconds in a second account's sign-in tab while reddit refuses me.json",
        { every: 30000, start: whileRefused(signingIn, () => pageLoaded(7, 'https://www.reddit.com/')) },
    ],
    [
        "reddit setting the second account's login cookie every 30 seconds while reddit refuses me.json",
        { every: 30000, start: whileRefused(signingIn, () => cookieChanged(cookie('reddit_session', 'B1'))) },
    ],
    [
        'the monitoring alarm every minute while the news feed is down',
        {
            every: INTERVAL_DEFAULT * 60 * 1000,
            start: () => {
                const fetch = vi.fn(async () => res(503, ''))
                vi.stubGlobal('fetch', fetch)
                return { repeat: () => alarmRang(ALARM_NAME), looked: () => fetch.mock.calls.length }
            },
        },
    ],
    [
        "watching's alarm, rung every minute, while nobody is signed in",
        {
            every: 60 * 1000,
            start: () => {
                // The archive on, and someone watched and due
                __getLocalStorage()[ARCHIVE_SETTINGS_KEY] = { on: true, days: 30, resetAt: 0 }
                __getLocalStorage().archive_watched = [{ name: 'someauthor', since: Date.now() }]
                _resetArchiveBackground()
                vi.stubGlobal('fetch', vi.fn(refusing()))
                const before = cookiesApi.get.mock.calls.length
                return {
                    repeat: () => alarmRang(WATCH_ALARM),
                    // Asking the browser for the login cookie
                    looked: () => cookiesApi.get.mock.calls.length - before,
                }
            },
        },
    ],
    [
        "watching's alarm, rung every minute with checks a read started, while nobody is signed in",
        {
            every: 60 * 1000,
            start: () => {
                // The archive on, someone watched and read a minute ago, and a
                // copy of theirs that read found missing, kept
                const now = Date.now()
                const since = now - 60 * 60 * 1000
                __getLocalStorage()[ARCHIVE_SETTINGS_KEY] = { on: true, days: 30, resetAt: 0 }
                __getLocalStorage().archive_watched = [{ name: 'someauthor', since, readAt: now - 60 * 1000 }]
                __getLocalStorage()[WATCH_CHECKS_KEY] = {
                    someauthor: { since, resetAt: 0, at: now - 60 * 1000, ids: ['t1_kept1'] },
                }
                _resetArchiveBackground()
                vi.stubGlobal('fetch', vi.fn(refusing()))
                const kept = keepComments([
                    {
                        id: 't1_kept1',
                        post: 't3_abc123',
                        parent: 't3_abc123',
                        subreddit: 'secretsub',
                        author: 'someauthor',
                        created: now - 2 * 60 * 60 * 1000,
                        html: '<p>Words someone read</p>',
                        seen: now - 2 * 60 * 60 * 1000,
                    },
                ])
                const before = cookiesApi.get.mock.calls.length
                return {
                    repeat: () => kept.then(() => alarmRang(WATCH_ALARM)),
                    looked: () => cookiesApi.get.mock.calls.length - before,
                }
            },
        },
    ],
    [
        'the popup asking for its status line every 30 seconds',
        { every: 30000, start: asking({ action: 'get-diag-status' }, {}, answer => 'lastCheck' in answer) },
    ],
    [
        "reveddit.com's requests through the extension every 5 seconds while nobody is signed in",
        {
            every: 5000,
            start: asking(
                { action: 'bridge-fetch', url: 'https://www.reddit.com/api/info.json?id=t1_abc' },
                { tab: { url: 'https://www.reveddit.com/v/someuser/' } },
                answer => answer.error === 'not_logged_in',
            ),
        },
    ],
    [
        "reveddit.com's requests from a Firefox private window every 5 seconds while reddit says nobody is signed in there",
        {
            every: 5000,
            start: () => {
                // Its store holds a login cookie, which reddit's me.json names no one's
                fill([cookie('reddit_session', 'P1', { storeId: 'firefox-private' })])
                const fetch = vi.fn(async () => json(200, {}))
                vi.stubGlobal('fetch', fetch)
                const looks = asking(
                    { action: 'bridge-fetch', url: 'https://www.reddit.com/api/info.json?id=t1_abc' },
                    {
                        tab: {
                            url: 'https://www.reveddit.com/v/someuser/',
                            incognito: true,
                            cookieStoreId: 'firefox-private',
                        },
                    },
                    answer => answer.error === 'not_logged_in',
                )()
                // Its answers, once reddit has been asked who's signed in there
                return { ...looks, looked: () => (meJsonReads(fetch) > 0 ? looks.looked() : 0) }
            },
        },
    ],
]

describe('what repeats while it finds no login writes to the saved log no more often than the cycle runs', () => {
    it.each(repeating)('%s', async (_, stream) => {
        vi.useFakeTimers()
        vi.setSystemTime(nextStart())
        const { repeat, looked } = stream.start()
        // What one look writes. Once each time the cycle runs is as much as the
        // cycle writes of its own misses.
        let oneLook
        for (let i = 0; i * stream.every < TEN_MINUTES; i++) {
            repeat(i)
            await vi.advanceTimersByTimeAsync(stream.every)
            oneLook ??= (await savedLines()).length
        }
        expect(looked()).toBeGreaterThan(0)
        expect((await savedLines()).length).toBeLessThanOrEqual(oneLook * CYCLES)
    })
})

// Monitoring's check counts what Reddit said to its read of the person's own
// list (own-pages.ts), every check, and a refusal can go on for days. The
// saved log gets a line when a count starts, when its reason changes and when
// it ends: a few lines in all, not one a check.
describe("the own list's refused checks, counted every check", () => {
    it('write a line when a count starts, when its reason changes and when it ends', async () => {
        signedIn()
        for (let i = 0; i < 3 * CYCLES; i++) await noteOwnListAnswer({ refused: '403' })
        expect(await savedLines()).toEqual(['[reveddit] own list refused (403); refused checks in a row: 1'])
        // A check whose answer says nothing, such as an outage's, writes nothing
        for (let i = 0; i < CYCLES; i++) await noteOwnListAnswer(null)
        for (let i = 0; i < CYCLES; i++) await noteOwnListAnswer({ refused: 'not JSON' })
        for (let i = 0; i < 3 * CYCLES; i++) await noteOwnListAnswer(GOOD)
        expect(await savedLines()).toEqual([
            '[reveddit] own list refused (403); refused checks in a row: 1',
            `[reveddit] own list refused (not JSON); refused checks in a row: ${3 * CYCLES + 1}`,
            `[reveddit] own list: a good answer after ${4 * CYCLES} refused checks in a row`,
        ])
    })
})

// While the person's own list comes from their profile pages (own-pages.ts
// readOwnPages), a page Reddit refuses can be refused at every check for days.
// The saved log gets a line when the refusals start, when their reason
// changes and when a read comes back.
// Checks at the cycle's pace, a minute apart at the interval a new install
// has. A tab whose reads have failed 5 times in a row is asked again every 5
// minutes from then, not at every check (own-pages.ts; the owner, 12-19).
const everyCycle = () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = nextStart()
    let n = 0
    return () => vi.setSystemTime(t + n++ * INTERVAL_DEFAULT * 60 * 1000)
}
// Of the checks from the first that fail, those that ask a failing tab: the
// first 5, then every fifth
const askedOf = checks => Math.min(checks, 5) + Math.max(0, Math.floor((checks - 5) / 5))

describe("the own pages' refused reads, every check", () => {
    it('write a line when they start, when their reason changes and when a read comes back', async () => {
        const tick = everyCycle()
        try {
            signedIn()
            __resetStorage(
                { options: {}, user_subscriptions: {}, other_subscriptions: {} },
                { last_logged_in_user: 'alice' },
            )
            let answer = () => res(403, '<html>forbidden</html>', 'text/html')
            vi.stubGlobal('fetch', async () => answer())
            const check = () => {
                tick()
                return readOwnPages({
                    user: 'alice',
                    reads: 0,
                    counting: new Set(),
                    records: {},
                    stillGo: async () => true,
                })
            }
            for (let i = 0; i < 3 * CYCLES; i++) await check()
            answer = () => res(404, '')
            for (let i = 0; i < CYCLES; i++) await check()
            // The person's own tab, read as them, and empty
            answer = () =>
                res(
                    200,
                    '<html><body><shreddit-app user-logged-in="true" logged-in-user-id="t2_a1">' +
                        '<shreddit-app-attrs logged-in-username="alice"></shreddit-app-attrs>' +
                        '<shreddit-feed><div id="empty-feed-content"></div></shreddit-feed></shreddit-app></body></html>',
                    'text/html',
                )
            for (let i = 0; i < 3 * CYCLES; i++) await check()
            // A check that asks neither tab, both paced, counts no failure
            const refused = askedOf(3 * CYCLES)
            const failed = askedOf(4 * CYCLES)
            expect((await savedLines()).filter(line => /own pages( refused|: read again)/.test(line))).toEqual([
                '[reveddit] own pages refused (403); failed checks in a row: 1',
                `[reveddit] own pages refused (404); failed checks in a row: ${refused + 1}`,
                `[reveddit] own pages: read again after ${failed} failed checks in a row`,
            ])
        } finally {
            vi.useRealTimers()
        }
    })
})

// One of those tabs refused at every check while the other is read: the
// other kind goes on being checked, and the saved log gets a line as the
// tab's failures start, as its warning comes, and as it's read again
// (lookup-status.ts recordOwnTabOutcome)
describe('one own tab refused at every check while the other is read', () => {
    it('writes a line as its failures start, as its warning comes, and as it is read again', async () => {
        signedIn()
        __resetStorage(
            { options: {}, user_subscriptions: {}, other_subscriptions: {} },
            { last_logged_in_user: 'alice' },
        )
        const empty = () =>
            res(
                200,
                '<html><body><shreddit-app user-logged-in="true" logged-in-user-id="t2_a1">' +
                    '<shreddit-app-attrs logged-in-username="alice"></shreddit-app-attrs>' +
                    '<shreddit-feed><div id="empty-feed-content"></div></shreddit-feed></shreddit-app></body></html>',
                'text/html',
            )
        let comments = () => res(403, '<html>forbidden</html>', 'text/html')
        vi.stubGlobal('fetch', async url => (String(url).includes('/comments/') ? comments() : empty()))
        const tick = everyCycle()
        try {
            const check = () => {
                tick()
                return readOwnPages({
                    user: 'alice',
                    reads: 0,
                    counting: new Set(),
                    records: {},
                    stillGo: async () => true,
                })
            }
            for (let i = 0; i < 3 * CYCLES; i++) await check()
            comments = empty
            for (let i = 0; i < CYCLES; i++) await check()
            expect((await savedLines()).filter(line => line.includes('own pages: the comments tab'))).toEqual([
                '[reveddit] own pages: the comments tab failed (403); failed reads of it in a row: 1',
                '[reveddit] own pages: the comments tab failed (403); failed reads of it in a row: 5',
                `[reveddit] own pages: the comments tab read again after ${askedOf(3 * CYCLES)} failed reads in a row`,
            ])
        } finally {
            vi.useRealTimers()
        }
    })
})

// While Reddit refuses the second account's JSON, its older pages are read
// every 10 minutes (viewer-lookup.ts), and its saved cookies may have them
// refused for days. The saved log gets a line as the refusals start, as their
// reason changes, and as they're read again.
describe("the second account's older pages refused at each read of them", () => {
    it('write a line as the refusals start and as they are read again', async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        try {
            const t = nextStart()
            vi.setSystemTime(t)
            const viewer = {
                name: 'bob',
                token: 'ef'.repeat(16),
                cookies: [toStoredCookie(cookie('reddit_session', 'B1'))],
            }
            __resetStorage(
                { options: {}, user_subscriptions: {}, other_subscriptions: {} },
                {
                    [VIEWER_KEY]: { ...viewer, connectedAt: 1 },
                    capability_rest: { viewer_json: { refusals: 9, until: t + 7 * 24 * 3600 * 1000, since: t } },
                },
            )
            const card = profileComment('t1_new', { author: 'alice', reader: 't2_b1' })
            const first = res(
                200,
                '<html><body><shreddit-app user-logged-in="true" logged-in-user-id="t2_b1">' +
                    '<shreddit-app-attrs logged-in-username="bob"></shreddit-app-attrs>' +
                    `${profileFeed([card], { after: btoa('t1_new') })}</shreddit-app></body></html>`,
                'text/html',
            )
            let batch = () => res(403, 'network security', 'text/html')
            vi.stubGlobal('fetch', async url =>
                String(url).includes('/svc/shreddit/profiles/') ? batch() : first.clone(),
            )
            const meta = { t1_new: { link_id: 't3_abc123' }, t1_0ld: { link_id: 't3_abc123' } }
            for (let m = 0; m < 6 * CYCLES; m++) {
                vi.setSystemTime(t + m * 60 * 1000)
                await lookupItemsByID(['t1_new', 't1_0ld'], 'alice', meta)
            }
            batch = () => res(200, '<faceplate-batch></faceplate-batch>', 'text/html')
            for (let m = 6 * CYCLES; m < 8 * CYCLES; m++) {
                vi.setSystemTime(t + m * 60 * 1000)
                await lookupItemsByID(['t1_new', 't1_0ld'], 'alice', meta)
            }
            expect((await savedLines()).filter(line => line.includes('its older pages'))).toEqual([
                '[reveddit] second account: its older pages stopped: www.reddit.com refused the page: block page',
                '[reveddit] second account: its older pages read again',
            ])
        } finally {
            vi.useRealTimers()
        }
    })
})

// The personal archive (archive-background.ts) hears from every Reddit tab
// every few seconds. Its saved lines are one a day, one per Clear and one per
// clicked check, with counts only: the log goes into public issues, and what a
// person read is theirs. Each row is one thing it does over and over; a row passes when that
// writes no saved line and the day's line names nothing that was read.
describe('the personal archive writes no line per batch, and nothing it keeps', () => {
    const THREAD_URL = 'https://www.reddit.com/r/secretsub/comments/abc123/a_title/'
    const tab = { tab: { id: 4, url: THREAD_URL }, frameId: 0, url: THREAD_URL }
    const read = i => ({
        id: `t1_read${i.toString(36)}`,
        post: 't3_abc123',
        parent: 't3_abc123',
        subreddit: 'secretsub',
        author: 'someauthor',
        created: Date.now() - 60000,
        html: '<p>Words someone read</p>',
        seen: Date.now(),
    })
    // A community's comment page, and a comment it lists
    const LISTING_URL = 'https://old.reddit.com/r/secretsub/comments/'
    const listingTab = { tab: { id: 6, url: LISTING_URL }, frameId: 0, url: LISTING_URL }
    const listedRead = i => ({ ...read(i), parent: '' })
    // Its page of new posts, and a post it lists
    const POSTS_URL = 'https://www.reddit.com/r/secretsub/new/'
    const postsTab = { tab: { id: 7, url: POSTS_URL }, frameId: 0, url: POSTS_URL }
    const listedPost = i => ({
        id: `t3_post${i.toString(36)}`,
        subreddit: 'secretsub',
        author: 'someauthor',
        created: Date.now() - 60000,
        title: 'A title someone read',
        html: '<p>Words someone read</p>',
        score: 1,
        seen: Date.now(),
    })
    // A person's profile page (Step 4), and what it lists of theirs
    const PROFILE_URL = 'https://www.reddit.com/user/someauthor/comments/'
    const profileTab = { tab: { id: 9, url: PROFILE_URL }, frameId: 0, url: PROFILE_URL }
    const NAMED = /t1_|t3_|abc123|secretsub|someauthor|comments\//
    const REMOVALS_URL = 'chrome-extension://fakeid/src/removals.html'
    const removalsPage = { url: REMOVALS_URL, tab: { id: 8, url: REMOVALS_URL } }
    // A store that refuses every write, as a full disk does
    const fullDisk = () => {
        closeArchiveStore()
        vi.stubGlobal('indexedDB', {
            open: () => {
                const request = {}
                setTimeout(() => {
                    request.error = new DOMException('The quota has been exceeded.', 'QuotaExceededError')
                    request.onerror?.()
                })
                return request
            },
        })
    }
    const rows = [
        [
            'a batch of comments every 3 seconds',
            i => background.send({ action: 'archive-save', comments: [read(i), read(i + 1000)] }, tab),
        ],
        [
            'a question about tombstones every 3 seconds',
            i => background.send({ action: 'archive-show', post: 't3_abc123', ids: [read(i).id] }, tab),
        ],
        [
            "a deletion's drop every 3 seconds",
            i => background.send({ action: 'archive-drop', post: 't3_abc123', ids: [read(i).id] }, tab),
        ],
        [
            "the list of what's kept, as each thread page asks, every 3 seconds",
            () => background.send({ action: 'archive-kept', post: 't3_abc123' }, tab),
        ],
        [
            'the removals page read every 3 seconds',
            i => background.send({ action: 'archive-removals', offset: i % 2 ? 0 : 50 }, removalsPage),
        ],
        [
            "a community comment page's batch every 3 seconds",
            i =>
                background.send(
                    {
                        action: 'archive-listing-save',
                        community: 'secretsub',
                        comments: [listedRead(i), listedRead(i + 1000)],
                    },
                    listingTab,
                ),
        ],
        [
            'its stretch judged every 3 seconds, a first page every other time',
            i =>
                background.send(
                    {
                        action: 'archive-listing-gaps',
                        community: 'secretsub',
                        listed: [
                            { id: read(i + 1).id, created: Date.now() - 1000 },
                            { id: read(i).id, created: Date.now() - 60000 },
                        ],
                        renderedAt: Date.now(),
                        first: i % 2 === 0,
                    },
                    listingTab,
                ),
        ],
        [
            'its copies asked for every 3 seconds',
            i =>
                background.send(
                    { action: 'archive-listing-show', community: 'secretsub', ids: [read(i).id], unsettled: true },
                    listingTab,
                ),
        ],
        [
            "its deletions' drops every 3 seconds",
            i =>
                background.send(
                    { action: 'archive-listing-drop', community: 'secretsub', ids: [read(i).id] },
                    listingTab,
                ),
        ],
        [
            "a page of new posts' batch every 3 seconds",
            i =>
                background.send(
                    {
                        action: 'archive-posts-save',
                        community: 'secretsub',
                        from: 'new',
                        posts: [listedPost(i), listedPost(i + 1000)],
                    },
                    postsTab,
                ),
        ],
        [
            "a profile page's batch every 3 seconds",
            i =>
                background.send(
                    {
                        action: 'archive-profile-save',
                        owner: 'someauthor',
                        comments: [listedRead(i), listedRead(i + 1000)],
                        posts: [listedPost(i)],
                        titles: { t3_abc123: 'A title someone read' },
                    },
                    profileTab,
                ),
        ],
        [
            "its erasures' drops every 3 seconds",
            i =>
                background.send(
                    { action: 'archive-profile-drop', owner: 'someauthor', ids: [read(i).id] },
                    profileTab,
                ),
        ],
        [
            'a batch every 3 seconds that a full disk refuses',
            i => background.send({ action: 'archive-save', comments: [read(i)] }, tab),
            fullDisk,
        ],
        [
            "a page of posts' batch every 3 seconds that a full disk refuses",
            i =>
                background.send(
                    { action: 'archive-posts-save', community: 'secretsub', from: 'new', posts: [listedPost(i)] },
                    postsTab,
                ),
            fullDisk,
        ],
    ]

    beforeEach(async () => {
        __getLocalStorage()[ARCHIVE_SETTINGS_KEY] = { on: true, days: 30, resetAt: 0, profiles: true }
        _resetArchiveBackground()
        await clearArchive()
    })
    afterEach(() => closeArchiveStore())

    it.each(rows)('%s, for ten minutes', async (_, repeat, setup) => {
        setup?.()
        const before = (await savedLines()).length
        for (let i = 0; i < TEN_MINUTES / 3000; i++) await repeat(i)
        expect((await savedLines()).length).toBe(before)
    })

    it("the day's line, with the monitoring alarm ringing all day, is one line of counts", async () => {
        // Not setImmediate, which the fake IndexedDB runs on
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
        vi.setSystemTime(nextStart())
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => res(503, '')),
        )
        await background.send({ action: 'archive-save', comments: [read(1), read(2)] }, tab)
        for (let minute = 0; minute < 24 * 60; minute += 10) {
            alarmRang(ALARM_NAME)
            await vi.advanceTimersByTimeAsync(10 * 60 * 1000)
        }
        const lines = (await savedLines()).filter(line => line.includes('personal archive'))
        expect(lines).toEqual([expect.stringMatching(/^\[reveddit\] personal archive: 2 comments read or shown/)])
        expect(lines[0]).not.toMatch(NAMED)
    })

    it('a check is one line of counts, naming nothing', async () => {
        await background.send({ action: 'archive-save', comments: [read(1), read(2)] }, tab)
        _checkPace.gapMs = 0
        const removed = read(1).id
        vi.stubGlobal(
            'fetch',
            vi.fn(async url =>
                String(url).includes(`/comment/${removed.slice(3)}/`)
                    ? res(200, commentPage(removed, { kind: 'removed' }), 'text/html')
                    : res(200, commentPage(read(2).id), 'text/html'),
            ),
        )
        const before = (await savedLines()).length
        await background.send({ action: 'archive-check', post: 't3_abc123', ids: [removed, read(2).id] }, tab)
        const lines = (await savedLines()).slice(before)
        expect(lines.filter(line => line.includes('personal archive'))).toEqual([
            '[reveddit] personal archive: a check found 1 removed, 0 removed by Reddit, 0 deleted, 1 live, 0 unknown',
        ])
        for (const line of lines) expect(line).not.toMatch(NAMED)
        _checkPace.gapMs = 3000
    })

    it("a community comment page's check is one line of counts, naming nothing", async () => {
        await background.send(
            { action: 'archive-listing-save', community: 'secretsub', comments: [listedRead(1), listedRead(2)] },
            listingTab,
        )
        _checkPace.gapMs = 0
        const removed = read(1).id
        vi.stubGlobal(
            'fetch',
            vi.fn(async url =>
                String(url).includes(`/comment/${removed.slice(3)}/`)
                    ? res(200, commentPage(removed, { kind: 'removed' }), 'text/html')
                    : res(200, commentPage(read(2).id), 'text/html'),
            ),
        )
        const before = (await savedLines()).length
        await background.send(
            { action: 'archive-listing-check', community: 'secretsub', ids: [removed, read(2).id] },
            listingTab,
        )
        const lines = (await savedLines()).slice(before)
        expect(lines.filter(line => line.includes('personal archive'))).toEqual([
            "[reveddit] personal archive: a listing page's check found 1 removed, 0 removed by Reddit, 0 deleted, 1 live, 0 unknown",
        ])
        for (const line of lines) expect(line).not.toMatch(NAMED)
        _checkPace.gapMs = 3000
    })

    it("a person's comments tab's check is one line of counts, naming nothing", async () => {
        await background.send(
            {
                action: 'archive-profile-save',
                owner: 'someauthor',
                comments: [listedRead(1), listedRead(2)],
                posts: [],
            },
            profileTab,
        )
        _checkPace.gapMs = 0
        const removed = read(1).id
        vi.stubGlobal(
            'fetch',
            vi.fn(async url =>
                String(url).includes(`/comment/${removed.slice(3)}/`)
                    ? res(200, commentPage(removed, { kind: 'removed' }), 'text/html')
                    : res(200, commentPage(read(2).id), 'text/html'),
            ),
        )
        const before = (await savedLines()).length
        await background.send(
            { action: 'archive-profile-check', owner: 'someauthor', kind: 'comments', ids: [removed, read(2).id] },
            profileTab,
        )
        const lines = (await savedLines()).slice(before)
        expect(lines.filter(line => line.includes('personal archive'))).toEqual([
            "[reveddit] personal archive: a profile page's check found 1 removed, 0 removed by Reddit, 0 deleted, 1 live, 0 unknown",
        ])
        for (const line of lines) expect(line).not.toMatch(NAMED)
        _checkPace.gapMs = 3000
    })

    it('a Forget from the removals page is one line of counts, naming nothing', async () => {
        await background.send({ action: 'archive-save', comments: [read(1), read(2)] }, tab)
        await background.send({ action: 'archive-show', post: 't3_abc123', ids: [read(1).id] }, tab)
        const before = (await savedLines()).length
        await background.send({ action: 'archive-forget', ids: [read(1).id] }, removalsPage)
        await background.send({ action: 'archive-forget', community: 'secretsub' }, removalsPage)
        const lines = (await savedLines()).slice(before)
        expect(lines.filter(line => line.includes('personal archive'))).toEqual([
            '[reveddit] personal archive: 1 forgotten from the removals page',
            '[reveddit] personal archive: 1 forgotten from the removals page',
        ])
        for (const line of lines) expect(line).not.toMatch(NAMED)
    })

    // Step 4's "Watching": a person's name is theirs, kept in local storage only
    it("a watch's start and stop, and a Forget of a person's copies, are one line each, naming no one", async () => {
        await background.send({ action: 'archive-save', comments: [read(1), read(2)] }, tab)
        const before = (await savedLines()).length
        await background.send({ action: 'archive-watch', op: 'start', name: 'someauthor' }, removalsPage)
        await background.send({ action: 'archive-watch', op: 'list' }, removalsPage)
        await background.send({ action: 'archive-watch', op: 'stop', name: 'someauthor' }, removalsPage)
        await background.send({ action: 'archive-forget', author: 'someauthor' }, removalsPage)
        // And from the popup, over the profile it opened over, whose count logs nothing
        const popup = { url: 'chrome-extension://fakeid/src/popup.html' }
        browserMock.tabs.get = async id => ({ id, active: true, url: 'https://www.reddit.com/user/someauthor/' })
        try {
            await background.send({ action: 'archive-watch', op: 'start', name: 'someauthor', tabId: 3 }, popup)
            await background.send({ action: 'archive-new-removals', tabId: 3 }, popup)
        } finally {
            delete browserMock.tabs.get
        }
        const lines = (await savedLines()).slice(before)
        expect(lines.filter(line => line.includes('personal archive'))).toEqual([
            '[reveddit] personal archive: a watch started from the removals page',
            '[reveddit] personal archive: a watch stopped from the removals page, 0 kept only while watching forgotten',
            '[reveddit] personal archive: 2 forgotten from the removals page',
            '[reveddit] personal archive: a watch started from the popup',
        ])
        for (const line of lines) expect(line).not.toMatch(NAMED)
    })

    // Step 4's "Reads" and "When Reddit stops showing them": at most 6 reads an
    // hour, a refused one waiting twice as long as the last
    it('a watch read is one line of counts, and a pause or a refused read one more, naming no one', async () => {
        signedIn()
        _checkPace.gapMs = 0
        const now = Date.now()
        __getLocalStorage().archive_watched = [
            { name: 'someauthor', since: now - 3000 },
            { name: 'otherauthor', since: now - 2000 },
            { name: 'thirdauthor', since: now - 1000 },
        ]
        const listing = (kind, items) =>
            json(200, { kind: 'Listing', data: { after: null, children: items.map(data => ({ kind, data })) } })
        const theirs = {
            name: 't1_watched1',
            author: 'someauthor',
            body: 'Words someone wrote',
            body_html: '<div class="md"><p>Words someone wrote</p>\n</div>',
            parent_id: 't3_abc123',
            link_id: 't3_abc123',
            link_title: 'A title someone read',
            subreddit: 'secretsub',
            created_utc: (now - 60000) / 1000,
            score: 1,
            banned_by: null,
        }
        vi.stubGlobal(
            'fetch',
            vi.fn(async url => {
                if (String(url).includes('/user/thirdauthor/')) return res(503, '')
                if (String(url).includes('/user/someauthor/comments.json')) return listing('t1', [theirs])
                return listing(String(url).includes('/comments.json') ? 't1' : 't3', [])
            }),
        )
        const before = (await savedLines()).length
        // Each round reads the one waiting longest: a read, a pause, a refusal
        for (let round = 0; round < 3; round++) await watchRound()
        const lines = (await savedLines()).slice(before)
        expect(lines.filter(line => line.includes('personal archive'))).toEqual([
            '[reveddit] personal archive: a watch read listed 1 (0 [unavailable]), kept 1, found 0 removed and 0 deleted, 0 missing',
            '[reveddit] personal archive: a watch read listed 0 (0 [unavailable]), kept 0, found 0 removed and 0 deleted, 0 missing, nothing to judge',
            '[reveddit] personal archive: a watch paused, both listings empty; their copies stay',
            "[reveddit] personal archive: a watch read's comments listing failed: request failed: 503",
            '[reveddit] personal archive: a watch read with the login got no listing (request failed: 503); the next round waits 30 minutes',
        ])
        for (const line of lines) expect(line).not.toMatch(NAMED)
        for (const line of lines) expect(line).not.toMatch(/otherauthor|thirdauthor/)
        _checkPace.gapMs = 3000
    })

    // A paused person tried again, 6 hours later and then once a day
    it('a paused watch tried again is one line more, as it stays paused or goes on, naming no one', async () => {
        signedIn()
        _checkPace.gapMs = 0
        const now = Date.now()
        const hour = 60 * 60000
        __getLocalStorage().archive_watched = [
            { name: 'someauthor', since: now - 9 * hour, paused: now - 8 * hour, copiesStay: true },
            { name: 'otherauthor', since: now - 9 * hour, paused: now - 7 * hour, copiesStay: true },
        ]
        const theirs = {
            name: 't1_watched1',
            author: 'otherauthor',
            body: 'Words someone wrote',
            body_html: '<div class="md"><p>Words someone wrote</p>\n</div>',
            parent_id: 't3_abc123',
            link_id: 't3_abc123',
            link_title: 'A title someone read',
            subreddit: 'secretsub',
            created_utc: (now - 60000) / 1000,
            score: 1,
            banned_by: null,
        }
        vi.stubGlobal(
            'fetch',
            vi.fn(async url => {
                if (String(url).includes('/user/someauthor/')) return json(404, { message: 'Not Found', error: 404 })
                const children = String(url).includes('/comments.json') ? [{ kind: 't1', data: theirs }] : []
                return json(200, { kind: 'Listing', data: { after: null, children } })
            }),
        )
        const before = (await savedLines()).length
        for (let round = 0; round < 2; round++) await watchRound()
        const lines = (await savedLines()).slice(before)
        expect(lines.filter(line => line.includes('personal archive'))).toEqual([
            "[reveddit] personal archive: a watch read's comments listing failed: request failed: 404",
            '[reveddit] personal archive: a paused watch tried again, its listing answered 404; it stays paused',
            '[reveddit] personal archive: a paused watch goes on, its listings back',
            '[reveddit] personal archive: a watch read listed 1 (0 [unavailable]), kept 1, found 0 removed and 0 deleted, 0 missing',
        ])
        for (const line of lines) expect(line).not.toMatch(NAMED)
        for (const line of lines) expect(line).not.toMatch(/otherauthor/)
        _checkPace.gapMs = 3000
    })

    // Step 4's "Blocks": while the second account reads, the person's own
    // login reads their comments' first page first, once a day
    it("a watch's block read is one line of counts, and a pause it makes one more, naming no one", async () => {
        signedIn()
        _checkPace.gapMs = 0
        const now = Date.now()
        __getLocalStorage().archive_watched = [
            { name: 'someauthor', since: now - 3000 },
            { name: 'otherauthor', since: now - 2000 },
        ]
        const token = 'ab'.repeat(16)
        __getLocalStorage()[VIEWER_KEY] = {
            name: 'helper',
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
                    expirationDate: now / 1000 + 86400,
                },
            ],
            connectedAt: 1,
        }
        __getLocalStorage()[VIEWER_IDENTITY_KEY] = { token, result: 'ok', t: now }
        const listing = (kind, items) =>
            json(200, { kind: 'Listing', data: { after: null, children: items.map(data => ({ kind, data })) } })
        const comment = (id, author, changes = {}) => ({
            name: id,
            author,
            body: 'Words someone wrote',
            body_html: '<div class="md"><p>Words someone wrote</p>\n</div>',
            parent_id: 't3_abc123',
            link_id: 't3_abc123',
            link_title: 'A title someone read',
            subreddit: 'secretsub',
            created_utc: (now - 60000) / 1000,
            score: 1,
            banned_by: null,
            ...changes,
        })
        vi.stubGlobal(
            'fetch',
            vi.fn(async url => {
                const asViewer = String(url).includes(`rv_viewer=${token}`)
                // The login: one of theirs and one across a block, then nothing
                // of the other's, whose comments the second account lists
                if (String(url).includes('/user/someauthor/comments.json') && !asViewer) {
                    return listing('t1', [
                        comment('t1_watched1', 'someauthor'),
                        comment('t1_watched2', '[unavailable]', { body: '[unavailable]' }),
                    ])
                }
                if (String(url).includes('/user/otherauthor/comments.json') && asViewer) {
                    return listing('t1', [comment('t1_watched3', 'otherauthor')])
                }
                return listing(String(url).includes('/comments.json') ? 't1' : 't3', [])
            }),
        )
        const before = (await savedLines()).length
        await watchRound()
        await watchRound()
        const lines = (await savedLines()).slice(before)
        expect(lines.filter(line => line.includes('personal archive'))).toEqual([
            "[reveddit] personal archive: a watch's block read with the login listed 2 (1 [unavailable]), 1 of theirs",
            "[reveddit] personal archive: a watch paused, the login's block read lists [unavailable]; 0 of theirs forgotten",
            "[reveddit] personal archive: a watch's block read with the login listed 0 (0 [unavailable]), 0 of theirs",
            "[reveddit] personal archive: a watch paused, the login's block read lists nothing of theirs while the second account's lists comments; 0 of theirs forgotten",
        ])
        for (const line of lines) expect(line).not.toMatch(NAMED)
        for (const line of lines) expect(line).not.toMatch(/otherauthor|helper/)
        _checkPace.gapMs = 3000
    })

    // Step 4's "Checks": what a read found missing, read on its own page at
    // the next round
    it("a watch read's check is one line of counts, naming no one, and its notification another", async () => {
        signedIn()
        _checkPace.gapMs = 0
        const now = Date.now()
        // Theirs, kept from a thread page a minute after they wrote it ten
        // minutes ago, which their listing no longer lists
        const kept = { ...read(1), created: now - 10 * 60000, seen: now - 9 * 60000 }
        await background.send({ action: 'archive-save', comments: [kept] }, tab)
        __getLocalStorage().archive_watched = [{ name: 'someauthor', since: now - 3000 }]
        const listing = (kind, items) =>
            json(200, { kind: 'Listing', data: { after: null, children: items.map(data => ({ kind, data })) } })
        const listed = {
            name: 't1_listed1',
            author: 'someauthor',
            body: 'Words someone wrote',
            body_html: '<div class="md"><p>Words someone wrote</p>\n</div>',
            parent_id: 't3_abc123',
            link_id: 't3_abc123',
            link_title: 'A title someone read',
            subreddit: 'secretsub',
            created_utc: (now - 60000) / 1000,
            score: 1,
            banned_by: null,
        }
        vi.stubGlobal(
            'fetch',
            vi.fn(async url => {
                if (String(url).includes('/comment/')) {
                    return res(
                        200,
                        commentPage(kept.id, { post: 't3_abc123', kind: 'removed' }),
                        'text/html; charset=utf-8',
                    )
                }
                if (String(url).includes('/comments.json')) return listing('t1', [listed])
                return listing('t3', [])
            }),
        )
        const before = (await savedLines()).length
        // The read, then the check it started
        await watchRound()
        await watchRound()
        const lines = (await savedLines()).slice(before)
        // In any order: the log's two tiers keep no order between lines of
        // the same millisecond
        expect(lines.filter(line => line.includes('personal archive')).sort()).toEqual(
            [
                '[reveddit] personal archive: a watch read listed 1 (0 [unavailable]), kept 1, found 0 removed and 0 deleted, 1 missing',
                "[reveddit] personal archive: a watch read's check found 1 removed, 0 removed by Reddit, 0 deleted, 0 live, 0 under Reddit's banner alone, 0 unknown",
                '[reveddit] personal archive: a watch notification, posts removed 0, comments removed 1',
            ].sort(),
        )
        for (const line of lines) expect(line).not.toMatch(NAMED)
        _checkPace.gapMs = 3000
    })

    it("a watch's weekly read is one line of counts, naming no one", async () => {
        signedIn()
        _checkPace.gapMs = 0
        const now = Date.now()
        const week = 7 * 24 * 60 * 60000
        // Theirs, kept from a thread page that found it removed 8 days ago;
        // their last read a minute ago, so no one is due
        await background.send({ action: 'archive-save', comments: [read(1)] }, tab)
        await showCopies('t3_abc123', [read(1).id], now - week - 24 * 60 * 60000, 'thread')
        __getLocalStorage().archive_watched = [{ name: 'someauthor', since: now - 3000, readAt: now - 60000 }]
        vi.stubGlobal(
            'fetch',
            vi.fn(async () =>
                res(200, commentPage(read(1).id, { post: 't3_abc123', kind: 'removed' }), 'text/html; charset=utf-8'),
            ),
        )
        const before = (await savedLines()).length
        await watchRound()
        const lines = (await savedLines()).slice(before)
        expect(lines.filter(line => line.includes('personal archive'))).toEqual([
            "[reveddit] personal archive: a watch's weekly read found 1 removed, 0 removed by Reddit, 0 deleted, 0 live, 0 under Reddit's banner alone, 0 unknown",
        ])
        for (const line of lines) expect(line).not.toMatch(NAMED)
        _checkPace.gapMs = 3000
    })

    it('a Clear from the options page is one line, naming nothing', async () => {
        await background.send({ action: 'archive-save', comments: [read(1)] }, tab)
        await background.send({ action: 'archive-clear' }, { url: 'chrome-extension://fakeid/src/options.html' })
        const lines = (await savedLines()).filter(line => line.includes('personal archive'))
        expect(lines).toEqual(['[reveddit] personal archive cleared from the options page'])
    })
})
