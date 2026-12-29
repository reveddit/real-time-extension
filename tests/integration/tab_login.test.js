// A reveddit.com tab in a Firefox private window reads through the bridge with
// its own Reddit login (tab-login.ts): the cookies its own store holds go on
// the request through the header listener, and the browser's stay off. Nothing
// a private window's read does is saved. A container tab is refused.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { __resetStorage, __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { cookie, fill, cookiesApi } from '../mocks/cookies.js'
import { json, res, blockPage } from '../mocks/responses.js'
import { getDiagEntries } from '../mocks/diag-entries.js'
import { clearDiagLog } from '../../src/src/diaglog'
import { tabLoginOf, tabLoginName, _resetTabLogins } from '../../src/src/tab-login'
import { RATE_LIMIT_BASE_MS, PAGE_WRITE } from '../../src/src/storage'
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

// The browser's own login, and a private window's and a container's in their
// own stores
const MAIN = cookie('reddit_session', 'MAIN')
const inStore = (storeId, ...cookies) => cookies.map(c => ({ ...c, storeId }))
const PRIVATE_LOGIN = inStore('firefox-private', cookie('reddit_session', 'PRIV'), cookie('token_v2', 'PT'))
const CONTAINER_LOGIN = inStore('firefox-container-1', cookie('reddit_session', 'CONT'))

// Matches parse_html/new.ts solveChallenge: the js_challenge marker, the
// string-doubling puzzle and a token input
const CHALLENGE_HTML =
    '<html><body>js_challenge <script>await(async e=>e+e)("abc")</script>' +
    '<input type="hidden" name="token" value="tok123"></body></html>'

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
        return new URL(url).pathname === '/api/me.json' ? reddit.me(url) : reddit.read(url)
    },
    // Not loadBackground's fetch that never answers
    set() {},
})
const pathOf = url => new URL(url).pathname
const meReads = () => sent.filter(r => pathOf(r.url) === '/api/me.json').length
const bridgeFrom = (tab, url) => background.send({ action: 'bridge-fetch', url }, { tab, url: tab.url })
const bodiesOf = answer => answer.data.data.children.map(child => [child.data.name, child.data.body])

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

describe("a private window's reads", () => {
    it("read with its own store's cookies, and none of the browser's", async () => {
        const answer = await bridgeFrom(PRIVATE, COMMENTS)
        expect(answer).toMatchObject({ ok: true, status: 200, view: 'logged_in' })
        const header = 'reddit_session=PRIV; token_v2=PT'
        expect(sent.map(r => [pathOf(r.url), r.init.credentials, r.init.cache, r.cookie])).toEqual([
            ['/api/me.json', 'omit', 'no-store', header],
            ['/user/someone/comments.json', 'omit', 'no-store', header],
        ])
        // Each with a marker of its own
        const tokens = sent.map(r => new URL(r.url).searchParams.get('rv_tab'))
        tokens.forEach(token => expect(token).toMatch(/^[0-9a-f]{32}$/))
        expect(new Set(tokens).size).toBe(2)
    })

    it("a container tab is refused before anything is sent, as a proxy set for it wouldn't carry the reads", async () => {
        expect(await bridgeFrom(CONTAINER, COMMENTS)).toEqual({ ok: false, status: 0, error: 'unsupported_context' })
        expect(sent).toEqual([])
    })

    it("a regular window's tab reads with the browser's login, as before", async () => {
        const answer = await bridgeFrom(REGULAR, COMMENTS)
        expect(answer).toMatchObject({ ok: true, view: 'logged_in' })
        expect(sent.map(r => [r.url, r.init.credentials])).toEqual([[COMMENTS, 'include']])
    })

    it("marks the window's account's own items unverified, as it does the user's", async () => {
        reddit.read = () => json(200, listingOf(['t1_mine', TAB_USER], ['t1_theirs', 'someone'], ['t1_hers', 'alice']))
        const answer = await bridgeFrom(PRIVATE, COMMENTS)
        expect(answer.data.data.children.map(child => [child.data.name, !!child.data.reveddit_unverified])).toEqual([
            ['t1_mine', true],
            ['t1_theirs', false],
            // The browser's account is someone else in this window
            ['t1_hers', false],
        ])
    })

    it("uses the removals stored for the window's account only when it's the browser's own, whose lists stay current", async () => {
        // Recorded while it was the browser's login, and maybe approved since
        __getSyncStorage().removed_u_tabuser = { t1_mine: {} }
        reddit.read = () => json(200, listingOf(['t1_mine', TAB_USER]))
        expect(bodiesOf(await bridgeFrom(PRIVATE, COMMENTS))).toEqual([['t1_mine', 'text']])
        __getLocalStorage().last_logged_in_user = TAB_USER
        expect(bodiesOf(await bridgeFrom(PRIVATE, COMMENTS))).toEqual([['t1_mine', '[removed]']])
    })

    it('asks reddit whose login it is once per store, and again once that login changes', async () => {
        await bridgeFrom(PRIVATE, COMMENTS)
        await bridgeFrom(PRIVATE, ABOUT)
        expect(meReads()).toBe(1)
        fill([MAIN, ...inStore('firefox-private', cookie('reddit_session', 'PRIV2'))])
        await bridgeFrom(PRIVATE, ABOUT)
        expect(meReads()).toBe(2)
        // And again after half an hour
        vi.setSystemTime(Date.now() + 31 * 60 * 1000)
        await bridgeFrom(PRIVATE, ABOUT)
        expect(meReads()).toBe(3)
    })

    it("asks once for a page's reads that come at once", async () => {
        const answers = await Promise.all([COMMENTS, ABOUT, COMMENTS].map(url => bridgeFrom(PRIVATE, url)))
        answers.forEach(answer => expect(answer).toMatchObject({ ok: true }))
        expect(meReads()).toBe(1)
    })

    it("answers at once for a store reddit said nobody is signed in to, sending nothing more", async () => {
        reddit.me = () => json(200, {})
        await bridgeFrom(PRIVATE, ABOUT)
        sent = []
        const answers = await Promise.all(Array.from({ length: 150 }, () => bridgeFrom(PRIVATE, ABOUT)))
        answers.forEach(answer => expect(answer).toEqual({ ok: false, status: 0, error: 'not_logged_in' }))
        expect(sent).toEqual([])
        // Nor did they use up the reads the budget allows
        expect(await bridgeFrom(REGULAR, ABOUT)).toMatchObject({ ok: true })
    })

    it('a window whose store holds no login is told so, whatever the browser holds, and nothing is sent', async () => {
        fill([MAIN, ...CONTAINER_LOGIN])
        expect(await bridgeFrom(PRIVATE, COMMENTS)).toEqual({ ok: false, status: 0, error: 'not_logged_in' })
        expect(sent).toEqual([])
    })

    it("a window whose login reddit says is nobody's is told it isn't logged in, and its read isn't sent", async () => {
        reddit.me = () => json(200, {})
        expect(await bridgeFrom(PRIVATE, COMMENTS)).toEqual({ ok: false, status: 0, error: 'not_logged_in' })
        expect(sent.map(r => pathOf(r.url))).toEqual(['/api/me.json'])
    })

    it("solves reddit's challenge on me.json as the browser's own login check does, with the window's cookies", async () => {
        reddit.me = url => (url.includes('js_challenge=1') ? meJson() : res(200, CHALLENGE_HTML))
        expect(await bridgeFrom(PRIVATE, COMMENTS)).toMatchObject({ ok: true })
        const asks = sent.filter(r => pathOf(r.url) === '/api/me.json')
        expect(asks.map(r => [new URL(r.url).searchParams.get('solution'), r.cookie])).toEqual([
            [null, 'reddit_session=PRIV; token_v2=PT'],
            ['abcabc', 'reddit_session=PRIV; token_v2=PT'],
        ])
    })

    // For what no web page has: one can name the login instead (bridge_pages.test.js)
    it("keeps a login reddit won't confirm refused for 5 minutes, or until the login changes, asking nothing meanwhile", async () => {
        const MODERATED = 'https://www.reddit.com/user/someone/moderated_subreddits.json'
        reddit.me = () => blockPage()
        const refused = { ok: false, status: 0, error: 'login_unconfirmed' }
        expect(await bridgeFrom(PRIVATE, MODERATED)).toEqual(refused)
        reddit.me = meJson
        expect(await bridgeFrom(PRIVATE, MODERATED)).toEqual(refused)
        expect(sent.map(r => pathOf(r.url))).toEqual(['/api/me.json'])
        vi.setSystemTime(Date.now() + 5 * 60 * 1000)
        expect(await bridgeFrom(PRIVATE, MODERATED)).toMatchObject({ ok: true })
        expect(meReads()).toBe(2)
        // A new login is asked about at once
        reddit.me = () => blockPage()
        fill([MAIN, ...inStore('firefox-private', cookie('reddit_session', 'PRIV2'))])
        expect(await bridgeFrom(PRIVATE, MODERATED)).toEqual(refused)
        reddit.me = meJson
        fill([MAIN, ...inStore('firefox-private', cookie('reddit_session', 'PRIV3'))])
        expect(await bridgeFrom(PRIVATE, MODERATED)).toMatchObject({ ok: true })
        expect(meReads()).toBe(4)
    })

    it('keeps no miss of its own, when no answer came from reddit, and asks again next time', async () => {
        reddit.me = () => {
            throw new TypeError('NetworkError when attempting to fetch resource.')
        }
        expect(await bridgeFrom(PRIVATE, COMMENTS)).toEqual({ ok: false, status: 0, error: 'login_unconfirmed' })
        reddit.me = meJson
        expect(await bridgeFrom(PRIVATE, COMMENTS)).toMatchObject({ ok: true })
        expect(meReads()).toBe(2)
    })

    it('a read that shares the question in flight waits for it only as long as its own time allows', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: Date.now() })
        reddit.me = () => new Promise(resolve => setTimeout(() => resolve(meJson()), 3000))
        const tab = { storeId: 'firefox-private' }
        // The one that asks has less time than the one that shares, then the
        // other way round
        for (const [askerMs, sharerMs] of [
            [1000, 5000],
            [5000, 1000],
        ]) {
            _resetTabLogins()
            const asker = tabLoginName(tab, askerMs, () => {})
            const sharer = tabLoginName(tab, sharerMs, () => {})
            await vi.advanceTimersByTimeAsync(1000)
            const [first, second] = askerMs < sharerMs ? [asker, sharer] : [sharer, asker]
            expect(await first).toEqual({ status: 0 })
            await vi.advanceTimersByTimeAsync(2000)
            expect(await second).toEqual({ name: TAB_USER, status: 200 })
        }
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

    it("leaves the cookies reddit sets in a window's answers out of every store and jar", async () => {
        // The logged-out reads' jar, which takes in its own answers' cookies
        await publicViewMarking()
        await bridgeFrom(PRIVATE, COMMENTS)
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
            { me: () => blockPage(), answer: { ok: false, status: 0, error: 'login_unconfirmed' }, logs: true },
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

    it("nor does its page's marking of what it showed as seen, where a regular window's page saves it", async () => {
        const markSeen = tab =>
            background.send(
                { action: PAGE_WRITE, write: 'markIDsAsSeenIfSubscribed', args: ['other', false, { t1_abc: 1 }, {}, {}, {}] },
                { tab, url: tab.url },
            )
        __getSyncStorage().removed_other = { t1_abc: { u: true } }
        expect(await markSeen(PRIVATE)).toEqual({ ok: true, answer: false })
        expect(__getSyncStorage().removed_other.t1_abc.u).toBe(true)
        expect(await markSeen(REGULAR)).toEqual({ ok: true, answer: true })
        expect(__getSyncStorage().removed_other.t1_abc.u).toBe(false)
    })

    it("a private window's 429 holds its next reads back in memory, and not the other windows'", async () => {
        reddit.read = () => res(429, '')
        await bridgeFrom(PRIVATE, ABOUT)
        reddit.read = () => json(200, listingOf(['t1_a', 'someone']))
        sent = []
        expect(await bridgeFrom(PRIVATE, ABOUT)).toMatchObject({ ok: false, error: 'rate_limited' })
        expect(sent).toEqual([])
        expect(await bridgeFrom(REGULAR, ABOUT)).toMatchObject({ ok: true })
        vi.setSystemTime(Date.now() + RATE_LIMIT_BASE_MS)
        expect(await bridgeFrom(PRIVATE, ABOUT)).toMatchObject({ ok: true })
    })
})

describe('tabLoginOf', () => {
    afterEach(() => {
        globalThis.__BUILT_FOR__ = 'firefox'
    })

    it("names a Firefox private window's store, and none for a regular window's or a container's tab", () => {
        expect(tabLoginOf(PRIVATE)).toEqual({ storeId: 'firefox-private' })
        expect(tabLoginOf({ ...PRIVATE, cookieStoreId: undefined })).toEqual({ storeId: 'firefox-private' })
        expect(tabLoginOf(CONTAINER)).toBeUndefined()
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
