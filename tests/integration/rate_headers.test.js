// Reddit's rate headers on the logged-out reads (rate-headers.ts), from the
// cookie jar's webRequest listener, which sees every route's answers, 429s
// included. Four headers are picked by name, and nothing else of an answer
// reaches the log. Every 429 gets a line, with the answer before it, and a
// summary comes once an hour. Its tally is kept in session storage, so a
// worker that stops doesn't start it over. Reddit's count in the newest answer
// is kept in memory, for the pace of those reads (read-pace.ts).

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage, makeStorageArea } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { getDiagEntries } from '../mocks/diag-entries.js'
import { clearDiagLog } from '../../src/src/diaglog'
import {
    publicCookieHeaderFor,
    publicCookiesSettled,
    _publicCookieTiming,
    _resetPublicCookies,
    PUBLIC_COOKIES_KEY,
} from '../../src/src/public-cookies'
import { noteRateHeaders, rateCountSince, _rateHeadersIdle, _resetRateHeaders } from '../../src/src/rate-headers'
import { NEWS_CACHE_KEY } from '../../src/src/news'

const TOKEN = 'ab'.repeat(16)
const OTHER_TOKEN = 'cd'.repeat(16)
const PAGE = `https://www.reddit.com/user/alice/comments/?sort=new&rv_public=${TOKEN}`
const OLDER =
    'https://www.reddit.com/svc/shreddit/profiles/profile_comments-more-posts/new/' +
    `?sort=new&after=dDFfYQ%3D%3D&name=alice&feedLength=8&rv_public=${TOKEN}`
const ITEM = `https://www.reddit.com/r/pics/comments/abc/t/?rv_public=${TOKEN}`
const START = Date.UTC(2026, 11, 14, 14, 2)
const HOUR = 60 * 60 * 1000

const rateLines = async () =>
    (await getDiagEntries()).map(e => e.m).filter(m => m.startsWith('[reveddit] rate headers'))
const limits = (remaining, used, reset) => [
    { name: 'x-ratelimit-remaining', value: String(remaining) },
    { name: 'x-ratelimit-used', value: String(used) },
    { name: 'x-ratelimit-reset', value: String(reset) },
]
// An answer to a background fetch, as the jar's listener hands it over
const answer = (url, statusCode, responseHeaders = []) => ({ url, statusCode, tabId: -1, responseHeaders })

describe("through the cookie jar's listener", () => {
    let background
    const keepJar = (local = {}) => {
        __resetStorage({}, { [PUBLIC_COOKIES_KEY]: { token: TOKEN, cookies: [], since: Date.now() }, ...local })
        _resetPublicCookies(true)
    }

    beforeAll(async () => {
        background = await loadBackground()
    })

    beforeEach(async () => {
        keepJar()
        _resetRateHeaders()
        _publicCookieTiming.saveDelayMs = 0
        await clearDiagLog()
    })

    afterEach(() => {
        _publicCookieTiming.saveDelayMs = 5000
    })

    it('logs the four headers of a 429, from either route, and nothing else of it', async () => {
        background.headersReceived({
            url: PAGE,
            method: 'GET',
            statusCode: 429,
            tabId: -1,
            responseHeaders: [
                { name: 'X-Ratelimit-Remaining', value: '0.0' },
                { name: 'x-ratelimit-used', value: '275' },
                { name: 'X-RateLimit-Reset', value: '312' },
                { name: 'set-cookie', value: 'token_v2=SECRET1; Domain=.reddit.com; Path=/' },
                { name: 'content-type', value: 'text/html' },
            ],
        })
        // From inside a www.reddit.com tab
        background.headersReceived({
            url: OLDER,
            method: 'GET',
            statusCode: 429,
            tabId: 7,
            responseHeaders: limits('0.0', 276, 311),
        })
        background.headersReceived({ url: ITEM, method: 'GET', statusCode: 429, tabId: -1, responseHeaders: [] })
        await vi.waitFor(async () => expect(await rateLines()).toHaveLength(3))
        const [first, second] = [
            'profile background 429, remaining 0.0, used 275, reset 312',
            'profile-partial tab 429, remaining 0.0, used 276, reset 311',
        ]
        expect(await rateLines()).toEqual([
            `[reveddit] rate headers: ${first}`,
            `[reveddit] rate headers: ${second}; the answer before, 0 s earlier: ${first}`,
            `[reveddit] rate headers: page background 429, none; the answer before, 0 s earlier: ${second}`,
        ])
        const everything = (await getDiagEntries()).map(e => `${e.m} ${e.d || ''}`).join('\n')
        for (const secret of ['SECRET1', 'alice', TOKEN]) expect(everything).not.toContain(secret)
        // And the jar still took in the cookie
        await vi.waitFor(async () => expect(await publicCookieHeaderFor(PAGE)).toBe('token_v2=SECRET1'))
    })

    // A start-over gives the jar a new token, and reddit counts its cookies anew
    it("keeps the count of the jar's own cookies, in place by the time their fetch returns", async () => {
        const answered = async (token, headers) => {
            const url = PAGE.replace(TOKEN, token)
            const sent = Date.now()
            background.headersReceived({ url, method: 'GET', statusCode: 200, tabId: -1, responseHeaders: headers })
            _publicCookieTiming.settleMs = 1000
            await publicCookiesSettled(url, sent)
            _publicCookieTiming.settleMs = 0
            return rateCountSince(sent)
        }
        const before = await answered(TOKEN, limits(257, 18, 400))
        expect(before).toMatchObject({ left: 257, used: 18 })
        keepJar({ [PUBLIC_COOKIES_KEY]: { token: OTHER_TOKEN, cookies: [], since: Date.now() } })
        const after = await answered(OTHER_TOKEN, limits(199, 1, 400))
        expect(after).toMatchObject({ left: 199, used: 1 })
        expect(after.window).not.toBe(before.window)
    })

    it("logs and counts nothing for an answer the jar doesn't take in: a POST, or another token's", async () => {
        background.headersReceived({
            url: PAGE,
            method: 'POST',
            statusCode: 429,
            tabId: -1,
            responseHeaders: limits(90, 10, 300),
        })
        background.headersReceived({
            url: PAGE.replace(TOKEN, OTHER_TOKEN),
            method: 'GET',
            statusCode: 429,
            tabId: 7,
            responseHeaders: limits(0, 100, 30),
        })
        await new Promise(resolve => setTimeout(resolve, 20))
        await _rateHeadersIdle()
        expect(await rateLines()).toEqual([])
        expect(rateCountSince(0)).toBeUndefined()
    })

    it("logs nothing with the news feed's olderPagesLearn switch off", async () => {
        keepJar({
            [NEWS_CACHE_KEY]: {
                feed: { messages: [], options: { mechanisms: { olderPagesLearn: 'off' } } },
                lastFetched: 1,
            },
        })
        background.headersReceived({
            url: PAGE,
            method: 'GET',
            statusCode: 429,
            tabId: -1,
            responseHeaders: limits(0, 100, 30),
        })
        await new Promise(resolve => setTimeout(resolve, 20))
        await _rateHeadersIdle()
        expect(await rateLines()).toEqual([])
    })
})

describe('how many lines', () => {
    beforeEach(async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(START)
        __resetStorage()
        _resetRateHeaders()
        await clearDiagLog()
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    it('one for each 429, with the answer before it, and none for any other answer', async () => {
        await noteRateHeaders(answer(PAGE, 200, limits(100, 500, 80)))
        vi.setSystemTime(START + 60 * 1000)
        await noteRateHeaders(answer(OLDER, 200, limits(0, 600, 20)))
        expect(await rateLines()).toEqual([])
        vi.setSystemTime(START + 72 * 1000)
        await noteRateHeaders(answer(OLDER, 429, [...limits(0, 600, 8), { name: 'Retry-After', value: '8' }]))
        await noteRateHeaders(answer(PAGE, 403))
        const lines = await rateLines()
        expect(lines).toEqual([
            '[reveddit] rate headers: profile-partial background 429, remaining 0, used 600, reset 8, retry-after 8;' +
                ' the answer before, 12 s earlier: profile-partial background 200, remaining 0, used 600, reset 20',
        ])
        // Never the shared backoff's words, which the canary counts
        expect(lines.filter(line => /429 from Reddit/.test(line))).toEqual([])
    })

    it("sums up the hour's answers at the first one after it, whose own line comes next", async () => {
        await noteRateHeaders(answer(PAGE, 200, limits('95.0', 5, 312)))
        vi.setSystemTime(START + 20 * 60 * 1000)
        await noteRateHeaders(answer(ITEM, 200))
        vi.setSystemTime(START + 50 * 60 * 1000)
        await noteRateHeaders(answer(OLDER, 429, limits('0.0', 100, 30)))
        vi.setSystemTime(START + HOUR)
        await noteRateHeaders(answer(PAGE, 429, limits('99.0', 1, 600)))
        expect((await rateLines()).slice(-2)).toEqual([
            '[reveddit] rate headers since 2026-12-14T14:02Z: 3 answers (200: 2, 429: 1),' +
                ' 2 with rate headers, remaining as low as 0, used as high as 100',
            '[reveddit] rate headers: profile background 429, remaining 99.0, used 1, reset 600;' +
                ' the answer before, 10 min earlier: profile-partial background 429, remaining 0.0, used 100, reset 30',
        ])
        // And the next hour starts from that answer
        vi.setSystemTime(START + 2 * HOUR)
        await noteRateHeaders(answer(ITEM, 200))
        expect((await rateLines()).at(-1)).toBe(
            '[reveddit] rate headers since 2026-12-14T15:02Z: 1 answer (429: 1),' +
                ' 1 with rate headers, remaining as low as 99, used as high as 1',
        )
    })

    it('come in the order the answers did, however long the news feed takes to read', async () => {
        // The switch is read with chrome.storage (news.ts): the first read
        // answers last
        const get = chrome.storage.local.get
        let calls = 0
        const slowFirst = vi.spyOn(chrome.storage.local, 'get').mockImplementation(function (keys, callback) {
            const delay = calls++ === 0 ? 30 : 0
            return get.call(this, keys, result => setTimeout(() => callback?.(result), delay))
        })
        try {
            noteRateHeaders(answer(PAGE, 429, limits(2, 1, 300)))
            noteRateHeaders(answer(OLDER, 429, limits(1, 2, 299)))
            // The count waits for neither
            expect(rateCountSince(START)).toMatchObject({ left: 1, used: 2 })
            await new Promise(resolve => setTimeout(resolve, 60))
            await _rateHeadersIdle()
        } finally {
            slowFirst.mockRestore()
        }
        const [first, second] = [
            'profile background 429, remaining 2, used 1, reset 300',
            'profile-partial background 429, remaining 1, used 2, reset 299',
        ]
        expect(await rateLines()).toEqual([
            `[reveddit] rate headers: ${first}`,
            `[reveddit] rate headers: ${second}; the answer before, 0 s earlier: ${first}`,
        ])
    })

    it('keeps a value to a few plain characters, and short', async () => {
        await noteRateHeaders(
            answer(PAGE, undefined, [
                { name: 'x-ratelimit-remaining', value: '5\n[feed] a line of its own' },
                { name: 'x-ratelimit-used', value: '9'.repeat(100) },
                { name: 'x-ratelimit-reset', value: '' },
                { name: 'retry-after', value: 'Mon, 14 Dec 2026 14:30:00 GMT' },
            ]),
        )
        await noteRateHeaders(answer(PAGE, 429))
        expect(await rateLines()).toEqual([
            '[reveddit] rate headers: profile background 429, none; the answer before, 0 s earlier:' +
                ` profile background ?, remaining 5??feed? a line of its own, used ${'9'.repeat(40)},` +
                ' reset (empty), retry-after Mon, 14 Dec 2026 14:30:00 GMT',
        ])
    })
})

describe("reddit's count", () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(START)
        __resetStorage()
        _resetRateHeaders()
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    const at = seconds => vi.setSystemTime(START + seconds * 1000)
    const note = (headers, cookies = TOKEN) => noteRateHeaders(answer(PAGE, 200, headers), cookies)

    it("is the newest answer's, for as long as its window runs", () => {
        expect(rateCountSince(0)).toBeUndefined()
        note(limits('253.0', 22, 300))
        expect(rateCountSince(START)).toEqual({ left: 253, used: 22, reset: 300, window: 1 })
        at(60)
        expect(rateCountSince(START)).toEqual({ left: 253, used: 22, reset: 240, window: 1 })
        // A check that began since then has no count until it gets an answer
        expect(rateCountSince(START + 1)).toBeUndefined()
        note(limits(252, 23, 240))
        expect(rateCountSince(START + 1)).toEqual({ left: 252, used: 23, reset: 240, window: 1 })
        at(300)
        expect(rateCountSince(START)).toBeUndefined()
    })

    it('is the highest in its window when two answers come out of turn', () => {
        note(limits(252, 23, 300))
        at(1)
        note(limits(253, 22, 300))
        expect(rateCountSince(START)).toEqual({ left: 252, used: 23, reset: 299, window: 1 })
        // And it's as new as the last of them
        expect(rateCountSince(START + 1000)).toMatchObject({ used: 23 })
    })

    it.each([
        ['the next window', [limits(274, 1, 600), TOKEN], 2],
        ['other cookies', [limits(199, 1, 300), OTHER_TOKEN], 2],
        ['the same window, its end a few seconds off', [limits(100, 175, 310), TOKEN], 1],
    ])('starts over where reddit does: %s', (_, [headers, cookies], window) => {
        note(limits(101, 174, 300))
        note(headers, cookies)
        const [left, used, reset] = headers.map(header => Number(header.value))
        expect(rateCountSince(START)).toEqual({ left, used, reset, window })
    })

    it.each([
        ['none', []],
        ['one missing', limits(5, 270, 300).slice(1)],
        ['an empty one', limits('', 270, 300)],
        ['words', limits('many', 270, 300)],
        ['a negative one', limits(-5, 270, 300)],
        ['one past counting', limits('Infinity', 270, 300)],
        ['a window longer than a day', limits(5, 270, 86401)],
    ])("leaves the last one standing when an answer's numbers can't be right: %s", (_, headers) => {
        note(limits(252, 23, 300))
        note(headers)
        expect(rateCountSince(START)).toEqual({ left: 252, used: 23, reset: 300, window: 1 })
    })
})

describe('the tally, in a worker that stops', () => {
    let session
    beforeEach(async () => {
        vi.useFakeTimers()
        vi.setSystemTime(START)
        session = {}
        browserMock.storage.session = makeStorageArea(() => session)
        __resetStorage()
        _resetRateHeaders()
        await clearDiagLog()
    })

    afterEach(() => {
        vi.useRealTimers()
        delete browserMock.storage.session
    })

    it('keeps nothing else of an answer: not its cookies, not its address', async () => {
        await noteRateHeaders(
            answer(OLDER, 200, [
                { name: 'set-cookie', value: 'token_v2=SECRET1; Domain=.reddit.com; Path=/' },
                { name: 'x-ratelimit-used', value: '4' },
            ]),
            TOKEN,
        )
        expect(session.rate_headers.previous.values).toEqual({ used: '4' })
        for (const secret of ['SECRET1', 'alice', TOKEN]) expect(JSON.stringify(session)).not.toContain(secret)
    })

    it('carries on in the next worker, from what the last one wrote', async () => {
        for (let i = 0; i < 3; i++) await noteRateHeaders(answer(PAGE, 200, limits(90 - i, 10 + i, 300)))
        // Written a couple of seconds after the last answer, before Chrome
        // stops the worker 30 s after its last event
        await vi.advanceTimersByTimeAsync(2000)
        expect(session.rate_headers.answers).toBe(3)
        // The next worker, over the same session storage
        vi.resetModules()
        const polyfill = await import('../mocks/webextension-polyfill.js')
        polyfill.default.storage.session = polyfill.makeStorageArea(() => session)
        const next = await import('../../src/src/rate-headers')
        const diag = await import('../mocks/diag-entries.js')
        await next.noteRateHeaders(answer(OLDER, 429, limits(0, 100, 298)))
        vi.setSystemTime(START + HOUR)
        await next.noteRateHeaders(answer(PAGE, 200, limits(99, 1, 600)))
        const logged = (await diag.getDiagEntries()).map(e => e.m).filter(m => m.startsWith('[reveddit] rate headers'))
        expect(logged).toEqual([
            '[reveddit] rate headers: profile-partial background 429, remaining 0, used 100, reset 298;' +
                ' the answer before, 2 s earlier: profile background 200, remaining 88, used 12, reset 300',
            '[reveddit] rate headers since 2026-12-14T14:02Z: 4 answers (200: 3, 429: 1),' +
                ' 4 with rate headers, remaining as low as 0, used as high as 100',
        ])
    })
})
