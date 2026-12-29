// While a second account signs in (viewer.ts), the browser's Reddit login is
// that account's. So nothing reads Reddit for the user until the sign-in ends:
// no request to any reddit host goes out from any of the user's paths, only the
// sign-in's own (viewer.ts's connect flow). A read that went out then would
// read as the second account, or logged out, and its answer would be taken as
// the user's.
//
// Each row is one way the extension comes to read Reddit: a timer, a browser
// event, a message, a page's button. Add every new one to ROWS. The rows run
// twice: during a sign-in, where nothing may go out, and with none under way,
// where each must read Reddit, so no row passes by never reading at all.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import browserMock, { __resetStorage, __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { parseHTML, DOMParser } from 'linkedom'
import { loadBackground } from '../mocks/background.js'
import { cookie, fill } from '../mocks/cookies.js'
import { openHistory } from '../mocks/extension-page.js'
import { getDiagEntries } from '../mocks/diag-entries.js'
import { clearDiagLog } from '../../src/src/diaglog'
import { ALARM_NAME, REMOVED } from '../../src/src/common'
import { setCurrentStateForId } from '../../src/src/monitoring'
import { _resetLoggedInFetchState } from '../../src/src/logged-in-fetch'
import { VIEWER_CONNECT_KEY, VIEWER_IDENTITY_KEY, VIEWER_KEY } from '../../src/src/viewer'
import { PAGE_WRITE, ARCHIVE_SETTINGS_KEY } from '../../src/src/storage'
import { keepComments, showCopies } from '../../src/src/archive-store'
import { _resetArchiveBackground } from '../../src/src/archive-background'
import { WATCH_ALARM } from '../../src/src/archive-watch'
import { WATCH_CHECKS_KEY } from '../../src/src/archive-messages'
import { CAPABILITY_REST_KEY } from '../../src/src/news'
import { OWN_PAGES_KEY } from '../../src/src/own-pages'
import { readSuspension } from '../../src/src/reddit-auth'

const REDDIT_HOSTS = /(^|\.)(reddit\.com|redd\.it|redditmedia\.com|redditstatic\.com)$/i
const isReddit = url => {
    try {
        return REDDIT_HOSTS.test(new URL(url).hostname)
    } catch {
        return false
    }
}

// Every request any context sends. Reddit answers as it would during a sign-in:
// me.json names the second account, whose login the browser holds, and the
// rest get its edge's block page.
const sent = []
const toReddit = (from = 0) => sent.slice(from).filter(isReddit)
// Those with their cache mode, as a refused read is made once more in the other
const ways = []
const SECOND_ACCOUNT = 'helper'
const jsonAnswer = data =>
    new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } })
const asDuringSignIn = url =>
    /\/api\/me\.json/.test(url)
        ? jsonAnswer({ data: { name: SECOND_ACCOUNT } })
        : isReddit(url)
          ? new Response('network security', { status: 403, headers: { 'content-type': 'text/html; charset=utf-8' } })
          : jsonAnswer({})
let reply = asDuringSignIn
Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    get: () => async (url, init) => {
        sent.push(String(url))
        if (isReddit(url)) ways.push(`${url} ${init?.cache}`)
        return reply(String(url))
    },
    // Not loadBackground's fetch that never answers: a path that breaks the
    // rule goes on to show what else it would send
    set() {},
})

// The browser's events loadBackground doesn't fire, kept so a row can
const heard = { onCookieChanged: [] }
const listenOn = (target, name, as = name) => {
    const listeners = (heard[as] = [])
    Object.defineProperty(target, name, {
        configurable: true,
        get: () => ({ addListener: fn => listeners.push(fn), removeListener() {}, hasListener: () => false }),
        set() {},
    })
}
listenOn(chrome.alarms, 'onAlarm')
listenOn(chrome.tabs, 'onUpdated')
listenOn(chrome.runtime, 'onStartup')
listenOn(chrome.runtime, 'onMessageExternal')
listenOn(chrome.contextMenus, 'onClicked', 'onMenuClicked')
let cookiesInBackground
Object.defineProperty(chrome, 'cookies', {
    configurable: true,
    get: () => cookiesInBackground,
    set: api => {
        cookiesInBackground = { ...api, onChanged: { addListener: fn => heard.onCookieChanged.push(fn) } }
    },
})
const fire = (name, ...args) => heard[name].forEach(listener => listener(...args))

const USER = 'alice'
const SYNC = {
    options: { removal_status: { track: true }, lock_status: { track: true } },
    user_subscriptions: { [USER]: true },
    other_subscriptions: { t1_followed: { t: 1 } },
}
const LOCAL = { last_logged_in_user: USER, followed_post_ids: { t1_followed: 'p1' } }
// A sign-in under way, as startViewerConnect leaves it once the user's cookies
// are set aside. No tab yet, so nothing ends it early (recoverViewerConnect).
const signingIn = () => ({ [VIEWER_CONNECT_KEY]: { started: Date.now(), mainUser: USER, main: [] } })

const REDDIT_PAGE = 'https://www.reddit.com/r/pics/comments/abc123/a_title/def456/'
const REDDIT_LOCATION = { protocol: 'https:', hostname: 'www.reddit.com', href: REDDIT_PAGE }
const FROM_REDDIT_TAB = { tab: { id: 7, url: REDDIT_PAGE }, url: REDDIT_PAGE }
// A thread page's tab, and a comment read there that the personal archive
// kept, for its clicked check (archive-check.ts)
const THREAD_PAGE = 'https://www.reddit.com/r/pics/comments/abc123/a_title/'
const FROM_THREAD_TAB = { tab: { id: 8, url: THREAD_PAGE }, frameId: 0, url: THREAD_PAGE }
const KEPT = {
    id: 't1_kept1',
    post: 't3_abc123',
    parent: 't3_abc123',
    subreddit: 'pics',
    author: 'someone',
    created: 1,
    html: '<p>Words</p>',
    seen: Date.now(),
}
// A community's comment page (archive-listing.ts), whose own checks read the
// same pages, capped by the hour
const LISTING_PAGE = 'https://old.reddit.com/r/pics/comments/'
const FROM_LISTING_TAB = { tab: { id: 10, url: LISTING_PAGE }, frameId: 0, url: LISTING_PAGE }
const REVEDDIT_PAGE = 'https://www.reveddit.com/v/spez/'
const FROM_REVEDDIT_TAB = { tab: { id: 9, url: REVEDDIT_PAGE }, url: REVEDDIT_PAGE }
// A Firefox private window's and a container tab's own logins, in their stores
const TAB_LOGINS = [
    cookie('reddit_session', 'P1', { storeId: 'firefox-private' }),
    cookie('reddit_session', 'C1', { storeId: 'firefox-container-1' }),
]
const FROM_PRIVATE_WINDOW = {
    tab: { id: 12, url: REVEDDIT_PAGE, incognito: true, cookieStoreId: 'firefox-private' },
    url: REVEDDIT_PAGE,
}
const FROM_CONTAINER_TAB = {
    tab: { id: 13, url: REVEDDIT_PAGE, cookieStoreId: 'firefox-container-1' },
    url: REVEDDIT_PAGE,
}
const BRIDGE_URL = 'https://www.reddit.com/user/spez/about/.json'

// A reddit page for the follow button's row to put its button on
const REDDIT_DOCUMENT = '<html><body></body></html>'

const SKIPPED = '[reveddit] checkForChanges: skipping, a second account is signing in'
const savedLog = async () => (await getDiagEntries()).map(entry => entry.m)
const bridgeSaysBusy = answer =>
    expect(answer).toEqual({ ok: false, status: 0, error: 'busy', retryAfterMs: expect.any(Number) })
const connectSaysWhy = answer =>
    expect(answer).toEqual({ success: false, indeterminate: true, reason: 'a second account is signing in' })

// Reddit refusing the person's own list as JSON, asked for again from then on:
// till then a check reads their profile pages in its place (own-pages.ts)
const readOnThePages = until => {
    __getLocalStorage()[CAPABILITY_REST_KEY] = { own_json: { refusals: 1, until, since: Date.now() } }
}

let background
let contentCommon
let atStart

// drive starts the row and returns its answer, if it has one. check reads that
// answer, or what the row says instead. reads: false for a row that never
// reads Reddit, which has no second run.
const ROWS = [
    {
        name: 'the monitoring alarm',
        drive: () => fire('onAlarm', { name: ALARM_NAME }),
        check: async () => expect(await savedLog()).toContain(SKIPPED),
    },
    {
        name: 'the monitoring alarm, while the own list comes from the profile pages',
        drive: () => {
            readOnThePages(Date.now() + 60 * 60 * 1000)
            fire('onAlarm', { name: ALARM_NAME })
        },
        check: async () => expect(await savedLog()).toContain(SKIPPED),
    },
    {
        name: '"check now" on the options page',
        drive: () => background.send({ action: 'run-check-now' }),
        // The page says to copy the log, which says why
        check: async answer => {
            expect(answer).toEqual({ started: true })
            expect(await savedLog()).toContain(SKIPPED)
        },
    },
    {
        name: "the popup's follow switch, whose check runs in the popup",
        drive: () => {
            vi.stubGlobal('window', {})
            return setCurrentStateForId('t1_popup', 'https://www.reddit.com/r/x/comments/abc/_/popup/')
        },
    },
    {
        name: 'the link menu\'s "reveddit follow", in the background',
        drive: () =>
            fire('onMenuClicked', {
                menuItemId: 'reveddit-follow',
                linkUrl: 'https://www.reddit.com/r/x/comments/abc/_/menu/',
            }),
    },
    {
        name: "a reddit page's follow button, whose check the background runs",
        drive: () => {
            // A content script on that page
            vi.stubGlobal('location', REDDIT_LOCATION)
            vi.stubGlobal('window', { location: REDDIT_LOCATION })
            const button = parseHTML('<button></button>').document.querySelector('button')
            contentCommon.setTextAndFunction_subscribe('t1_def456', button)
            button.onclick({ preventDefault() {}, stopPropagation() {} })
        },
    },
    {
        name: "the background's check of a reddit page's follow (page-write)",
        drive: () =>
            background.send(
                { action: PAGE_WRITE, write: 'setCurrentStateForId', args: ['t1_def456', REDDIT_PAGE] },
                FROM_REDDIT_TAB,
            ),
        // The follow's post is saved, and the item checked once the sign-in is over
        check: answer => expect(answer).toEqual({ ok: true }),
    },
    {
        name: "the popup's Connect",
        drive: () => background.send({ action: 'try-reconnect' }),
        check: connectSaysWhy,
    },
    {
        name: "the welcome page's poll of Connect",
        drive: () => background.send({ action: 'try-reconnect', quiet: true }),
        check: connectSaysWhy,
    },
    {
        // In the middle of a check that found the profile missing, which left out
        // its login check
        name: 'the question whether Reddit suspended the account',
        drive: () => readSuspension(USER, 'skipped'),
        // Not answered, so nothing is claimed of it
        check: answer => expect(answer).toEqual({ suspended: false, asked: true, unsure: true }),
    },
    {
        name: "the cookie listener, as the sign-in takes the user's login out of the browser",
        drive: () => {
            // A warning a login settles, which the listener's recovery reads me.json for
            __getLocalStorage().error_status = 'needs_user'
            fire('onCookieChanged', { removed: true, cause: 'explicit', cookie: cookie('reddit_session', 'S1') })
        },
    },
    {
        // Not a cookie it sets: a new value that isn't a login's is only counted
        name: "the cookie listener, as reddit's login page drops a cookie",
        drive: () => {
            __getLocalStorage().error_status = 'needs_user'
            fire('onCookieChanged', { removed: true, cause: 'expired_overwrite', cookie: cookie('loid', 'L1') })
        },
    },
    {
        name: 'a reddit tab finishing loading',
        drive: () => {
            __getLocalStorage().error_status = 'needs_user'
            fire('onUpdated', 5, { status: 'complete' }, { id: 5, url: 'https://www.reddit.com/r/pics/' })
        },
    },
    {
        name: "a reddit thread's clicked check of comments it no longer shows",
        drive: async () => {
            await browserMock.storage.local.set({ [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: 0 } })
            _resetArchiveBackground()
            await keepComments([{ ...KEPT, seen: Date.now() }])
            return background.send({ action: 'archive-check', post: KEPT.post, ids: [KEPT.id] }, FROM_THREAD_TAB)
        },
        // It says why, and the comment waits for another click
        check: answer => expect(answer).toMatchObject({ ok: true, verdicts: {}, later: [KEPT.id], stopped: 'busy' }),
    },
    {
        name: "a community comment page's own check of comments it no longer lists",
        drive: async () => {
            await browserMock.storage.local.set({ [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: 0 } })
            _resetArchiveBackground()
            await keepComments([{ ...KEPT, id: 't1_listed1', parent: '', seen: Date.now() }])
            return background.send(
                { action: 'archive-listing-check', community: 'pics', ids: ['t1_listed1'] },
                FROM_LISTING_TAB,
            )
        },
        // The comment waits for a later visit, and the hour keeps its room
        check: answer =>
            expect(answer).toMatchObject({ ok: true, verdicts: {}, later: ['t1_listed1'], stopped: 'busy' }),
    },
    {
        name: "watching's round, at its alarm",
        drive: async () => {
            await browserMock.storage.local.set({
                [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: 0 },
                archive_watched: [{ name: 'someone', since: Date.now() }],
            })
            _resetArchiveBackground()
            fire('onAlarm', { name: WATCH_ALARM })
        },
    },
    {
        name: "watching's round, at its alarm, with a second account connected and the day's block read due",
        drive: async () => {
            const token = 'ab'.repeat(16)
            await browserMock.storage.local.set({
                [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: 0 },
                archive_watched: [{ name: 'someone', since: Date.now() }],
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
            })
            _resetArchiveBackground()
            fire('onAlarm', { name: WATCH_ALARM })
        },
    },
    {
        name: "watching's round, at its alarm, with checks a read started",
        drive: async () => {
            // Read a minute ago, so the round reads no one, and what the read
            // found missing waits for its check
            const since = Date.now() - 60 * 60 * 1000
            const at = Date.now() - 60 * 1000
            await browserMock.storage.local.set({
                [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: 0 },
                archive_watched: [{ name: 'someone', since, readAt: at }],
                [WATCH_CHECKS_KEY]: { someone: { since, resetAt: 0, at, ids: [KEPT.id] } },
            })
            _resetArchiveBackground()
            await keepComments([{ ...KEPT, seen: Date.now() }])
            fire('onAlarm', { name: WATCH_ALARM })
        },
    },
    {
        name: "watching's round, at its alarm, with no one due and a removal of theirs due its weekly read",
        drive: async () => {
            // Read a minute ago, so the round reads no one, and their comment
            // found removed 8 days ago is due its weekly read
            const day = 24 * 60 * 60 * 1000
            await browserMock.storage.local.set({
                [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: 0 },
                archive_watched: [{ name: 'someone', since: Date.now() - day, readAt: Date.now() - 60 * 1000 }],
            })
            _resetArchiveBackground()
            await keepComments([{ ...KEPT, seen: Date.now() - 9 * day }])
            await showCopies(KEPT.post, [KEPT.id], Date.now() - 8 * day, 'thread')
            fire('onAlarm', { name: WATCH_ALARM })
        },
    },
    {
        name: 'the bridge, relayed from a reveddit.com tab',
        drive: () => background.send({ action: 'bridge-fetch', url: BRIDGE_URL }, FROM_REVEDDIT_TAB),
        check: bridgeSaysBusy,
    },
    {
        name: 'the bridge, relayed from a reveddit.com tab in a Firefox private window, with its own login',
        drive: () => background.send({ action: 'bridge-fetch', url: BRIDGE_URL }, FROM_PRIVATE_WINDOW),
        check: bridgeSaysBusy,
    },
    {
        name: 'the bridge, relayed from a reveddit.com tab in a Firefox container, which it refuses',
        drive: () => background.send({ action: 'bridge-fetch', url: BRIDGE_URL }, FROM_CONTAINER_TAB),
        check: answer => expect(answer).toEqual({ ok: false, status: 0, error: 'unsupported_context' }),
        reads: false,
    },
    {
        name: 'the bridge, from a reveddit.com page in Chrome',
        drive: () =>
            new Promise(resolve =>
                fire('onMessageExternal', { action: 'bridge-fetch', url: BRIDGE_URL }, { url: REVEDDIT_PAGE }, resolve),
            ),
        check: bridgeSaysBusy,
    },
    {
        name: 'the browser starting, with no account remembered',
        drive: () => {
            delete __getLocalStorage().last_logged_in_user
            fire('onStartup')
        },
    },
    {
        name: 'an update',
        drive: () => background.install({ reason: 'update', previousVersion: '0.0.5.31' }),
        reads: false,
    },
]

// Long enough for any row's waits: a cycle's jitter, the bridge's wait for a
// cycle
const SETTLE_MS = 30 * 1000

beforeAll(async () => {
    __resetStorage(SYNC, { ...LOCAL, ...signingIn() })
    fill([cookie('reddit_session', 'S2')])
    background = await loadBackground()
    // What it does as it starts, as a worker waking or the browser starting
    await new Promise(resolve => setTimeout(resolve, 50))
    atStart = toReddit()
    globalThis.DOMParser = DOMParser
    // The buttons' module reads the page's address as it loads
    vi.stubGlobal('location', REDDIT_LOCATION)
    contentCommon = await import('../../src/src/content-common')
    vi.unstubAllGlobals()
})

// Each row starts well after the last one, so no pace, throttle or overlap
// window a row leaves behind holds the next one back
let clock = Date.now()
const savedSendMessage = browserMock.runtime.sendMessage
beforeEach(async () => {
    clock += 10 * 60 * 1000
    vi.useFakeTimers({ now: clock })
    __resetStorage(SYNC, LOCAL)
    // The browser's login: the second account's during a sign-in
    fill([cookie('reddit_session', 'S2'), ...TAB_LOGINS])
    _resetLoggedInFetchState()
    reply = asDuringSignIn
    globalThis.document = parseHTML(REDDIT_DOCUMENT).document
    // A page's messages reach the background, as from a reddit tab. Not a badge
    // update: with the page's address shared here, the background's own one
    // would come back to it forever, where in the browser it's set in place.
    browserMock.runtime.sendMessage = message =>
        message?.action === 'update-badge' ? Promise.resolve() : background.send(message, FROM_REDDIT_TAB)
    await clearDiagLog()
    sent.length = ways.length = 0
})
afterEach(() => {
    browserMock.runtime.sendMessage = savedSendMessage
})

describe('while a second account signs in', () => {
    beforeEach(() => {
        Object.assign(__getLocalStorage(), signingIn())
    })

    it('the background starting sends nothing to reddit', () => {
        expect(atStart).toEqual([])
    })

    it.each(ROWS)('$name sends nothing to reddit', async ({ drive, check }) => {
        const answer = Promise.resolve(drive())
        await vi.advanceTimersByTimeAsync(SETTLE_MS)
        expect(toReddit()).toEqual([])
        // Awaited even with nothing to check, so a row that fails to start fails
        const answered = await answer
        if (check) await check(answered)
    })
})

// Reddit refused the login check when the sign-in last asked, so each check
// asks once more who signed in, by the login check and the user's own page
// (viewer.ts nameOnPage). That's the sign-in's question, and all that goes out.
describe("while a second account signs in, and reddit hasn't said who", () => {
    const OWN_QUESTION = /^https:\/\/(www|old)\.reddit\.com\/(api\/me\.json$|user\/alice\/comments\/\?sort=new$)/
    beforeEach(() => {
        const [[key, pending]] = Object.entries(signingIn())
        Object.assign(__getLocalStorage(), { [key]: { ...pending, unsure: true } })
        reply = url =>
            /\/api\/me\.json/.test(url) ? new Response('network security', { status: 403 }) : asDuringSignIn(url)
    })

    it.each(ROWS)('$name sends only its own question', async ({ drive, check }) => {
        const answer = Promise.resolve(drive())
        await vi.advanceTimersByTimeAsync(SETTLE_MS)
        expect(toReddit().filter(url => !OWN_QUESTION.test(url))).toEqual([])
        // Once each: a second time would be another reader's
        expect(ways).toEqual([...new Set(ways)])
        const answered = await answer
        if (check) await check(answered)
    })

    it('a check does ask it', async () => {
        fire('onAlarm', { name: ALARM_NAME })
        await vi.advanceTimersByTimeAsync(SETTLE_MS)
        expect(toReddit().some(url => /\/user\/alice\/comments\//.test(url))).toBe(true)
    })
})

describe('a sign-in that starts while the user is being read for', () => {
    it('stops a monitoring cycle under way from sending more', async () => {
        let answerLoginCheck
        reply = url =>
            /\/api\/me\.json/.test(url) && !answerLoginCheck
                ? new Promise(resolve => (answerLoginCheck = () => resolve(jsonAnswer({ data: { name: USER } }))))
                : asDuringSignIn(url)
        fire('onAlarm', { name: ALARM_NAME })
        // Past the cycle's jitter, its login check is out
        await vi.advanceTimersByTimeAsync(11 * 1000)
        expect(answerLoginCheck).toBeDefined()
        Object.assign(__getLocalStorage(), signingIn())
        const from = sent.length
        answerLoginCheck()
        await vi.advanceTimersByTimeAsync(SETTLE_MS)
        expect(toReddit(from)).toEqual([])
    })

    // Where the own list comes from the profile pages, the JSON tried first when
    // it's due. Neither answer is one a check asks for again.
    const saysNothing = url =>
        /me\.json/.test(url)
            ? new Response('{"error": 403}', { status: 403, headers: { 'content-type': 'application/json' } })
            : new Response('<html><body></body></html>', { headers: { 'content-type': 'text/html' } })
    it.each([
        ['the comments page', /\/user\/alice\/comments\//, 60 * 60 * 1000],
        ["the JSON's next try", /\/user\/me\.json/, -1000],
    ])('stops a check on the profile pages at %s', async (_, first, untilNext) => {
        readOnThePages(Date.now() + untilNext)
        let answerFirst
        reply = url =>
            isReddit(url) && !answerFirst
                ? new Promise(resolve => (answerFirst = () => resolve(saysNothing(url))))
                : asDuringSignIn(url)
        fire('onAlarm', { name: ALARM_NAME })
        await vi.advanceTimersByTimeAsync(11 * 1000)
        expect(toReddit()).toEqual([expect.stringMatching(first)])
        Object.assign(__getLocalStorage(), signingIn())
        answerFirst()
        await vi.advanceTimersByTimeAsync(SETTLE_MS)
        expect(toReddit()).toHaveLength(1)
    })

    it('stops a check as it chooses between the JSON and the profile pages', async () => {
        readOnThePages(Date.now() - 1000)
        const { get } = browserMock.storage.local
        vi.spyOn(browserMock.storage.local, 'get').mockImplementation(async (keys, ...rest) => {
            const stored = await get(keys, ...rest)
            if (keys?.[OWN_PAGES_KEY] === null) Object.assign(__getLocalStorage(), signingIn())
            return stored
        })
        fire('onAlarm', { name: ALARM_NAME })
        await vi.advanceTimersByTimeAsync(SETTLE_MS)
        expect(__getLocalStorage()).toHaveProperty(VIEWER_CONNECT_KEY)
        expect(toReddit()).toEqual([])
    })

    it('stops a bridge read waiting behind another from going out', async () => {
        let answerFirst
        reply = url =>
            isReddit(url) && !answerFirst
                ? new Promise(resolve => (answerFirst = () => resolve(jsonAnswer({ kind: 't2', data: {} }))))
                : asDuringSignIn(url)
        background.send({ action: 'bridge-fetch', url: BRIDGE_URL }, FROM_REVEDDIT_TAB)
        await vi.advanceTimersByTimeAsync(100)
        expect(answerFirst).toBeDefined()
        // Past its checks, it waits its turn behind the first
        const second = background.send(
            { action: 'bridge-fetch', url: 'https://www.reddit.com/user/spez/comments.json?limit=100' },
            FROM_REVEDDIT_TAB,
        )
        await vi.advanceTimersByTimeAsync(100)
        Object.assign(__getLocalStorage(), signingIn())
        const from = sent.length
        answerFirst()
        await vi.advanceTimersByTimeAsync(SETTLE_MS)
        expect(toReddit(from)).toEqual([])
        bridgeSaysBusy(await second)
    })
})

describe('with no sign-in under way', () => {
    it.each(ROWS.filter(row => row.reads !== false))('$name reads reddit', async ({ drive }) => {
        drive()
        await vi.advanceTimersByTimeAsync(SETTLE_MS)
        expect(toReddit()).not.toEqual([])
    })
})

// Last, as a page loads fresh copies of the modules (openHistory)
describe("the history page's Open on Reddit, for a comment whose post isn't kept", () => {
    it('sends nothing to reddit while a second account signs in', async () => {
        vi.useRealTimers()
        const { document, window } = await openHistory({
            sync: {
                user_subscriptions: { [USER]: true },
                [`changes_u_${USER}`]: [{ i: 't1_nopost', o: 1, g: REMOVED, n: 0 }],
            },
            local: { [`items_u_${USER}`]: { t1_nopost: { t: 'words of mine', c: 0 } }, ...signingIn() },
        })
        window.open = vi.fn()
        const openOnReddit = () =>
            Array.from(document.querySelectorAll('button')).find(button =>
                button.textContent.includes('Open on Reddit'),
            )
        await vi.waitFor(() => expect(openOnReddit()).toBeDefined())
        openOnReddit().click()
        await vi.waitFor(() => expect(window.open).toHaveBeenCalled())
        expect(toReddit()).toEqual([])
    })
})
