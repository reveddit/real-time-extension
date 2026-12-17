// Reddit's rate headers on the logged-out reads (rate-headers.ts): logged from
// the cookie jar's webRequest listener, which sees every route's answers, 429s
// included. Four headers are picked by name, and nothing else of an answer
// reaches the log. Every answer gets a line for the first EACH_ANSWER_LINES,
// then every 429 does, with the answer before it, and a summary comes once an
// hour. The count is kept in session storage, so a worker that stops doesn't
// start it over.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage, makeStorageArea } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { getDiagEntries } from '../mocks/diag-entries.js'
import { clearDiagLog } from '../../src/src/diaglog'
import {
    publicCookieHeaderFor,
    _publicCookieTiming,
    _resetPublicCookies,
    PUBLIC_COOKIES_KEY,
} from '../../src/src/public-cookies'
import { noteRateHeaders, _rateHeadersIdle, _resetRateHeaders, EACH_ANSWER_LINES } from '../../src/src/rate-headers'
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

    it('logs the four headers of each answer, from either route, and nothing else of it', async () => {
        background.headersReceived({
            url: PAGE,
            method: 'GET',
            statusCode: 200,
            tabId: -1,
            responseHeaders: [
                { name: 'X-Ratelimit-Remaining', value: '95.0' },
                { name: 'x-ratelimit-used', value: '5' },
                { name: 'X-RateLimit-Reset', value: '312' },
                { name: 'set-cookie', value: 'token_v2=SECRET1; Domain=.reddit.com; Path=/' },
                { name: 'content-type', value: 'text/html' },
            ],
        })
        // From inside a www.reddit.com tab
        background.headersReceived({
            url: OLDER,
            method: 'GET',
            statusCode: 200,
            tabId: 7,
            responseHeaders: limits('94.0', 6, 311),
        })
        background.headersReceived({ url: ITEM, method: 'GET', statusCode: 200, tabId: -1, responseHeaders: [] })
        await vi.waitFor(async () => expect(await rateLines()).toHaveLength(3))
        expect(await rateLines()).toEqual([
            '[reveddit] rate headers: profile background 200, remaining 95.0, used 5, reset 312',
            '[reveddit] rate headers: profile-partial tab 200, remaining 94.0, used 6, reset 311',
            '[reveddit] rate headers: page background 200, none',
        ])
        const everything = (await getDiagEntries()).map(e => `${e.m} ${e.d || ''}`).join('\n')
        for (const secret of ['SECRET1', 'alice', TOKEN]) expect(everything).not.toContain(secret)
        // And the jar still took in the cookie
        await vi.waitFor(async () => expect(await publicCookieHeaderFor(PAGE)).toBe('token_v2=SECRET1'))
    })

    it("logs nothing for an answer the jar doesn't take in: a POST, or another token's", async () => {
        background.headersReceived({
            url: PAGE,
            method: 'POST',
            statusCode: 200,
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

    it(`one for each of the first ${EACH_ANSWER_LINES} answers, then one for each 429, with the answer before it`, async () => {
        for (let i = 0; i < EACH_ANSWER_LINES; i++) await noteRateHeaders(answer(PAGE, 200, limits(600 - i, i, 300)))
        expect(await rateLines()).toHaveLength(EACH_ANSWER_LINES)
        vi.setSystemTime(START + 60 * 1000)
        await noteRateHeaders(answer(OLDER, 200, limits(0, 600, 20)))
        expect(await rateLines()).toHaveLength(EACH_ANSWER_LINES)
        vi.setSystemTime(START + 72 * 1000)
        await noteRateHeaders(answer(OLDER, 429, [...limits(0, 600, 8), { name: 'Retry-After', value: '8' }]))
        const lines = await rateLines()
        expect(lines).toHaveLength(EACH_ANSWER_LINES + 1)
        expect(lines.at(-1)).toBe(
            '[reveddit] rate headers: profile-partial background 429, remaining 0, used 600, reset 8, retry-after 8;' +
                ' the answer before, 12 s earlier: profile-partial background 200, remaining 0, used 600, reset 20',
        )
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
        await noteRateHeaders(answer(PAGE, 200, limits('99.0', 1, 600)))
        expect((await rateLines()).slice(-2)).toEqual([
            '[reveddit] rate headers since 2026-12-14T14:02Z: 3 answers (200: 2, 429: 1),' +
                ' 2 with rate headers, remaining as low as 0, used as high as 100',
            '[reveddit] rate headers: profile background 200, remaining 99.0, used 1, reset 600',
        ])
        // And the next hour starts from that answer
        vi.setSystemTime(START + 2 * HOUR)
        await noteRateHeaders(answer(ITEM, 200))
        expect((await rateLines()).at(-2)).toBe(
            '[reveddit] rate headers since 2026-12-14T15:02Z: 1 answer (200: 1),' +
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
            noteRateHeaders(answer(PAGE, 200, limits(2, 1, 300)))
            noteRateHeaders(answer(OLDER, 200, limits(1, 2, 299)))
            await new Promise(resolve => setTimeout(resolve, 60))
            await _rateHeadersIdle()
        } finally {
            slowFirst.mockRestore()
        }
        expect(await rateLines()).toEqual([
            '[reveddit] rate headers: profile background 200, remaining 2, used 1, reset 300',
            '[reveddit] rate headers: profile-partial background 200, remaining 1, used 2, reset 299',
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
        expect(await rateLines()).toEqual([
            `[reveddit] rate headers: profile background ?, remaining 5??feed? a line of its own, used ${'9'.repeat(40)},` +
                ' reset (empty), retry-after Mon, 14 Dec 2026 14:30:00 GMT',
        ])
    })
})

describe('the count, in a worker that stops', () => {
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
        )
        expect(session.rate_headers.previous.values).toEqual({ used: '4' })
        for (const secret of ['SECRET1', 'alice', TOKEN]) expect(JSON.stringify(session)).not.toContain(secret)
    })

    it('carries on in the next worker, from what the last one wrote', async () => {
        for (let i = 0; i < EACH_ANSWER_LINES - 1; i++) await noteRateHeaders(answer(PAGE, 200, limits(90, 10, 300)))
        expect(await rateLines()).toHaveLength(EACH_ANSWER_LINES - 1)
        // Written a couple of seconds after the last answer, before Chrome
        // stops the worker 30 s after its last event
        await vi.advanceTimersByTimeAsync(2000)
        expect(session.rate_headers.lines).toBe(EACH_ANSWER_LINES - 1)
        // The next worker, over the same session storage
        vi.resetModules()
        const polyfill = await import('../mocks/webextension-polyfill.js')
        polyfill.default.storage.session = polyfill.makeStorageArea(() => session)
        const next = await import('../../src/src/rate-headers')
        const diag = await import('../mocks/diag-entries.js')
        for (let i = 0; i < 3; i++) await next.noteRateHeaders(answer(PAGE, 200, limits(90, 10, 300)))
        const logged = (await diag.getDiagEntries()).map(e => e.m).filter(m => m.startsWith('[reveddit] rate headers'))
        expect(logged).toEqual(['[reveddit] rate headers: profile background 200, remaining 90, used 10, reset 300'])
    })
})
