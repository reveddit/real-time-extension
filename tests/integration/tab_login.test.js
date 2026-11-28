// A reveddit.com tab in a Firefox private window or a container tab reads
// through the bridge with its own Reddit login (tab-login.ts): the cookies its
// own store holds go on the request through the header listener, and the
// browser's stay off. Nothing a private window's read does is saved.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { __resetStorage, __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { cookie, fill, cookiesApi } from '../mocks/cookies.js'
import { json, res, blockPage } from '../mocks/responses.js'
import { getDiagEntries } from '../mocks/diag-entries.js'
import { clearDiagLog } from '../../src/src/diaglog'
import { tabLoginOf, _resetTabLogins } from '../../src/src/tab-login'
import { RATE_LIMIT_BASE_MS, getRateLimitBackoffRemainingMs } from '../../src/src/storage'
import { publicViewMarking, PUBLIC_COOKIES_KEY } from '../../src/src/public-cookies'

// A monitoring cycle in flight, as the bridge sees it; no cycle runs otherwise
const cycle = vi.hoisted(() => ({ busy: false }))
vi.mock('../../src/src/monitoring', async importOriginal => ({
    ...(await importOriginal()),
    checkForChanges: vi.fn(),
    isCycleInFlight: () => cycle.busy,
}))

const REVEDDIT_PAGE = 'https://www.reveddit.com/v/someone/'
const PRIVATE = { id: 9, url: REVEDDIT_PAGE, incognito: true, cookieStoreId: 'firefox-private' }
const CONTAINER = { id: 10, url: REVEDDIT_PAGE, incognito: false, cookieStoreId: 'firefox-container-1' }
const REGULAR = { id: 11, url: REVEDDIT_PAGE, incognito: false, cookieStoreId: 'firefox-default' }
const COMMENTS = 'https://www.reddit.com/user/someone/comments.json?limit=100'
const ABOUT = 'https://www.reddit.com/r/sub/about/.json'
const TAB_USER = 'tabuser'

// The browser's own login, and each tab's in its own store
const MAIN = cookie('reddit_session', 'MAIN')
const inStore = (storeId, ...cookies) => cookies.map(c => ({ ...c, storeId }))
const PRIVATE_LOGIN = inStore('firefox-private', cookie('reddit_session', 'PRIV'), cookie('token_v2', 'PT'))
const CONTAINER_LOGIN = inStore('firefox-container-1', cookie('reddit_session', 'CONT'))

const listingOf = (...items) => ({
    kind: 'Listing',
    data: { children: items.map(([name, author]) => ({ kind: 't1', data: { name, author, body: 'text' } })) },
})

// Reddit's answers: me.json names the tab's account, and the read gets read()
const meJson = () => json(200, { kind: 't2', data: { name: TAB_USER } })
let reddit = { me: meJson, read: () => json(200, {}) }
// Each request as it went out: its URL, its init, and the Cookie header the
// background's listener put on it. probe(url) runs while it's out.
let sent = []
let probe
const OWN_ORIGIN = 'chrome-extension://fakeid/_generated_background_page.html'
let background
const headersFor = details =>
    background.beforeSendHeaders({ tabId: -1, method: 'GET', originUrl: OWN_ORIGIN, requestHeaders: [], ...details })
const cookieOf = answer => answer?.requestHeaders?.find(h => h.name.toLowerCase() === 'cookie')?.value
Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    get: () => async (url, init) => {
        url = String(url)
        sent.push({ url, init, cookie: cookieOf(headersFor({ url })) })
        probe?.(url)
        return new URL(url).pathname === '/api/me.json' ? reddit.me() : reddit.read(url)
    },
    // Not loadBackground's fetch that never answers
    set() {},
})
const pathOf = url => new URL(url).pathname
const meReads = () => sent.filter(r => pathOf(r.url) === '/api/me.json').length
const bridgeFrom = (tab, url) => background.send({ action: 'bridge-fetch', url }, { tab, url: tab.url })

beforeAll(async () => {
    background = await loadBackground()
})

// Each test an hour after the last, so no backoff or budget carries over
let clock = Date.now()
beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: (clock += 3600 * 1000) })
    __resetStorage({ options: {}, user_subscriptions: {}, other_subscriptions: {} }, { last_logged_in_user: 'alice' })
    fill([MAIN, ...PRIVATE_LOGIN, ...CONTAINER_LOGIN])
    _resetTabLogins()
    cycle.busy = false
    reddit = { me: meJson, read: () => json(200, listingOf(['t1_a', 'someone'])) }
    sent = []
    probe = undefined
    cookiesApi.set.mockClear()
    cookiesApi.remove.mockClear()
    await clearDiagLog()
})
afterEach(() => {
    vi.useRealTimers()
})

describe("a private window's or container tab's reads", () => {
    it.each([
        ['a private window', PRIVATE, 'reddit_session=PRIV; token_v2=PT'],
        ['a container tab', CONTAINER, 'reddit_session=CONT'],
    ])("%s reads with its own store's cookies, and none of the browser's", async (_, tab, header) => {
        const answer = await bridgeFrom(tab, COMMENTS)
        expect(answer).toMatchObject({ ok: true, status: 200, view: 'logged_in' })
        expect(sent.map(r => [pathOf(r.url), r.init.credentials, r.init.cache, r.cookie])).toEqual([
            ['/api/me.json', 'omit', 'no-store', header],
            ['/user/someone/comments.json', 'omit', 'no-store', header],
        ])
        // Each with a marker of its own
        const tokens = sent.map(r => new URL(r.url).searchParams.get('rv_tab'))
        tokens.forEach(token => expect(token).toMatch(/^[0-9a-f]{32}$/))
        expect(new Set(tokens).size).toBe(2)
    })

    it("a regular window's tab reads with the browser's login, as before", async () => {
        const answer = await bridgeFrom(REGULAR, COMMENTS)
        expect(answer).toMatchObject({ ok: true, view: 'logged_in' })
        expect(sent.map(r => [r.url, r.init.credentials])).toEqual([[COMMENTS, 'include']])
    })

    it("marks the tab's account's own items unverified, as it does the user's", async () => {
        reddit.read = () => json(200, listingOf(['t1_mine', TAB_USER], ['t1_theirs', 'someone'], ['t1_hers', 'alice']))
        const answer = await bridgeFrom(PRIVATE, COMMENTS)
        expect(answer.data.data.children.map(child => [child.data.name, !!child.data.reveddit_unverified])).toEqual([
            ['t1_mine', true],
            ['t1_theirs', false],
            // The browser's account is someone else in this window
            ['t1_hers', false],
        ])
    })

    it('asks reddit whose login it is once per store, and again once that login changes', async () => {
        await bridgeFrom(PRIVATE, COMMENTS)
        await bridgeFrom(PRIVATE, ABOUT)
        expect(meReads()).toBe(1)
        await bridgeFrom(CONTAINER, ABOUT)
        expect(meReads()).toBe(2)
        fill([MAIN, ...inStore('firefox-private', cookie('reddit_session', 'PRIV2')), ...CONTAINER_LOGIN])
        await bridgeFrom(PRIVATE, ABOUT)
        expect(meReads()).toBe(3)
        // And again after half an hour
        vi.setSystemTime(Date.now() + 31 * 60 * 1000)
        await bridgeFrom(CONTAINER, ABOUT)
        expect(meReads()).toBe(4)
    })

    it("asks once for a page's reads that come at once", async () => {
        const answers = await Promise.all([COMMENTS, ABOUT, COMMENTS].map(url => bridgeFrom(PRIVATE, url)))
        answers.forEach(answer => expect(answer).toMatchObject({ ok: true }))
        expect(meReads()).toBe(1)
    })

    it("answers at once for a store reddit said nobody is signed in to, sending nothing more", async () => {
        reddit.me = () => json(200, {})
        await bridgeFrom(CONTAINER, ABOUT)
        sent = []
        const answers = await Promise.all(Array.from({ length: 150 }, () => bridgeFrom(CONTAINER, ABOUT)))
        answers.forEach(answer => expect(answer).toEqual({ ok: false, status: 0, error: 'not_logged_in' }))
        expect(sent).toEqual([])
        // Nor did they use up the reads the budget allows
        expect(await bridgeFrom(REGULAR, ABOUT)).toMatchObject({ ok: true })
    })

    it('a tab whose store holds no login is told so, whatever the browser holds, and nothing is sent', async () => {
        fill([MAIN, ...CONTAINER_LOGIN])
        expect(await bridgeFrom(PRIVATE, COMMENTS)).toEqual({ ok: false, status: 0, error: 'not_logged_in' })
        expect(sent).toEqual([])
    })

    it("a tab whose login reddit says is nobody's is told it isn't logged in, and its read isn't sent", async () => {
        reddit.me = () => json(200, {})
        expect(await bridgeFrom(PRIVATE, COMMENTS)).toEqual({ ok: false, status: 0, error: 'not_logged_in' })
        expect(sent.map(r => pathOf(r.url))).toEqual(['/api/me.json'])
    })

    it("a tab whose login reddit won't say is refused, and asked about again next time", async () => {
        reddit.me = () => blockPage()
        expect(await bridgeFrom(PRIVATE, COMMENTS)).toEqual({ ok: false, status: 403, error: 'login_unconfirmed' })
        expect(sent.map(r => pathOf(r.url))).toEqual(['/api/me.json'])
        reddit.me = meJson
        expect(await bridgeFrom(PRIVATE, COMMENTS)).toMatchObject({ ok: true })
        expect(meReads()).toBe(2)
    })

    it("puts a read's cookies on that request alone", async () => {
        let url
        const seen = {}
        probe = sending => {
            if (pathOf(sending) !== '/user/someone/comments.json') return
            url = sending
            const other = url.replace(/rv_tab=[0-9a-f]{32}/, `rv_tab=${'0'.repeat(32)}`)
            Object.assign(seen, {
                own: cookieOf(headersFor({ url })),
                // The same URL, from a tab, as another method, from a page, and
                // with a token that isn't out
                fromTab: cookieOf(headersFor({ url, tabId: 9 })),
                post: cookieOf(headersFor({ url, method: 'POST' })),
                fromPage: cookieOf(headersFor({ url, originUrl: REVEDDIT_PAGE })),
                otherToken: cookieOf(headersFor({ url: other })),
            })
        }
        await bridgeFrom(PRIVATE, COMMENTS)
        expect(seen.own).toBe('reddit_session=PRIV; token_v2=PT')
        for (const header of [seen.fromTab, seen.post, seen.fromPage, seen.otherToken]) {
            expect(String(header ?? '')).not.toContain('PRIV')
        }
        // Once it's answered, its token is no one's
        expect(cookieOf(headersFor({ url }))).toBeUndefined()
    })

    it("leaves the cookies reddit sets in a tab's answers out of every store and jar", async () => {
        // The logged-out reads' jar, which takes in its own answers' cookies
        await publicViewMarking()
        await bridgeFrom(CONTAINER, COMMENTS)
        const before = structuredClone(__getLocalStorage())
        expect(before[PUBLIC_COOKIES_KEY]).toMatchObject({ cookies: [] })
        for (const { url } of sent) {
            background.headersReceived({
                url,
                method: 'GET',
                responseHeaders: [{ name: 'set-cookie', value: 'token_v2=NEW; Domain=.reddit.com; Path=/' }],
            })
        }
        await new Promise(resolve => setTimeout(resolve, 10))
        // credentials 'omit' keeps them out of the browser's stores (Firefox
        // keeps no Set-Cookie of an anonymous request), and the logged-out
        // reads' jar takes in only its own answers
        expect(sent.every(r => r.init.credentials === 'omit')).toBe(true)
        expect(cookiesApi.set).not.toHaveBeenCalled()
        expect(__getLocalStorage()).toEqual(before)
    })
})

describe("nothing a private window's read does is saved", () => {
    // logs: the row's read writes a bridge line, which goes to the console only.
    // sends: false for a row refused before anything goes out.
    const ROWS = [
        ['an answer', {}],
        ["reddit's block page", { read: () => blockPage(), answer: { ok: false, status: 403 }, logs: true }],
        ['a 429', { read: () => res(429, ''), answer: { ok: false, status: 429 }, logs: true }],
        [
            "a members-only community's about",
            {
                read: () => json(200, { kind: 't5', data: { subreddit_type: 'private' } }),
                answer: { ok: false, status: 403 },
                logs: true,
            },
        ],
        [
            'me.json refused',
            { me: () => blockPage(), answer: { ok: false, status: 403, error: 'login_unconfirmed' }, logs: true },
        ],
        ['me.json answering a 429', { me: () => res(429, ''), answer: { ok: false, status: 429 }, logs: true }],
        ['me.json naming nobody', { me: () => json(200, {}), answer: { ok: false, error: 'not_logged_in' } }],
        [
            'no login in the window',
            { setup: () => fill([MAIN]), answer: { ok: false, error: 'not_logged_in' }, sends: false },
        ],
        [
            'the wait for a monitoring cycle',
            {
                setup: () => {
                    cycle.busy = true
                    setTimeout(() => (cycle.busy = false), 300)
                },
                logs: true,
            },
        ],
        [
            'the shared backoff',
            {
                setup: () => (__getLocalStorage().rate_limit_until = Date.now() + 60 * 1000),
                answer: { ok: false, error: 'rate_limited' },
                sends: false,
                logs: true,
            },
        ],
    ]

    it.each(ROWS)('after %s', async (_, row) => {
        row.setup?.()
        Object.assign(reddit, row.me && { me: row.me }, row.read && { read: row.read })
        const local = structuredClone(__getLocalStorage())
        const sync = structuredClone(__getSyncStorage())
        const logged = vi.spyOn(console, 'log')
        const answer = await bridgeFrom(PRIVATE, ABOUT)
        expect(answer).toMatchObject(row.answer ?? { ok: true })
        // So a row can't pass by never reaching reddit
        expect(sent.length > 0).toBe(row.sends !== false)
        expect(__getLocalStorage()).toEqual(local)
        expect(__getSyncStorage()).toEqual(sync)
        expect(await getDiagEntries()).toEqual([])
        expect(cookiesApi.set).not.toHaveBeenCalled()
        expect(cookiesApi.remove).not.toHaveBeenCalled()
        expect(logged.mock.calls.some(([line]) => String(line).includes('bridge:'))).toBe(!!row.logs)
    })

    it("where a container tab's me.json 429 enters the shared backoff once, however many reads shared it", async () => {
        reddit.me = () => res(429, '')
        const answers = await Promise.all([ABOUT, COMMENTS, ABOUT].map(url => bridgeFrom(CONTAINER, url)))
        answers.forEach(answer => expect(answer).toMatchObject({ error: 'login_unconfirmed', status: 429 }))
        expect(meReads()).toBe(1)
        // After the backoff's writes
        await getRateLimitBackoffRemainingMs()
        expect(__getLocalStorage().rate_limit_level).toBe(1)
    })

    it("where a container tab's 429 enters the shared backoff, and its refusals are in the saved log", async () => {
        reddit.read = () => res(429, '')
        expect(await bridgeFrom(CONTAINER, ABOUT)).toMatchObject({ ok: false, status: 429 })
        expect(__getLocalStorage().rate_limit_until).toBeGreaterThan(Date.now())
        expect((await getDiagEntries()).map(entry => entry.m)).toEqual(
            expect.arrayContaining([expect.stringContaining('bridge: https://www.reddit.com/r/sub/about.json -> 429')]),
        )
    })

    it("where a container tab's login reddit won't confirm stays out of the saved log, as a page can repeat it", async () => {
        reddit.me = () => blockPage()
        expect(await bridgeFrom(CONTAINER, ABOUT)).toMatchObject({ error: 'login_unconfirmed' })
        expect(await getDiagEntries()).toEqual([])
    })

    it("a private window's 429 holds its next reads back in memory, and not the other windows'", async () => {
        reddit.read = () => res(429, '')
        await bridgeFrom(PRIVATE, ABOUT)
        reddit.read = () => json(200, listingOf(['t1_a', 'someone']))
        sent = []
        expect(await bridgeFrom(PRIVATE, ABOUT)).toMatchObject({ ok: false, error: 'rate_limited' })
        expect(sent).toEqual([])
        expect(await bridgeFrom(REGULAR, ABOUT)).toMatchObject({ ok: true })
        expect(await bridgeFrom(CONTAINER, ABOUT)).toMatchObject({ ok: true })
        vi.setSystemTime(Date.now() + RATE_LIMIT_BASE_MS)
        expect(await bridgeFrom(PRIVATE, ABOUT)).toMatchObject({ ok: true })
    })
})

describe('tabLoginOf', () => {
    afterEach(() => {
        globalThis.__BUILT_FOR__ = 'firefox'
    })

    it("names a Firefox private window's or container's store, and no store for a regular window's tab", () => {
        expect(tabLoginOf(PRIVATE)).toEqual({ storeId: 'firefox-private', private: true })
        expect(tabLoginOf({ ...PRIVATE, cookieStoreId: undefined })).toEqual({ storeId: 'firefox-private', private: true })
        expect(tabLoginOf(CONTAINER)).toEqual({ storeId: 'firefox-container-1', private: false })
        expect(tabLoginOf(REGULAR)).toBeUndefined()
        expect(tabLoginOf(undefined)).toBeUndefined()
    })

    it.each(['chrome', 'edge'])(
        "leaves every tab on %s with the browser's login, as its incognito windows have a background of their own",
        built => {
            globalThis.__BUILT_FOR__ = built
            expect(tabLoginOf({ ...PRIVATE, cookieStoreId: '1' })).toBeUndefined()
        },
    )
})
