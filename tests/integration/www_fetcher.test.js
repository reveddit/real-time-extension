// The www page fetcher (www-fetcher.ts): fetches go through routes (leg x cache
// mode), resting the ones Reddit refuses, and a tab whose content script is
// orphaned falls back to scripting.executeScript.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage, __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { res, untilAborted } from '../mocks/responses.js'
import { getDiagEntries } from '../mocks/diag-entries.js'
import {
    getWwwHtmlFetcher,
    _fetchViaExecuteScript,
    WWW_ROUTE_STATE_KEY,
    WWW_HARD_REFUSAL_MS,
    WWW_SOFT_REFUSAL_MS,
    WWW_BLOCKED_WAITS_MS,
    WWW_EARLY_TRIES_KEY,
    EARLY_TRIES_A_DAY,
    _wwwRouteTiming,
    wwwPageKind,
    isSupportedRedditTab,
} from '../../src/src/www-fetcher'
import { PUBLIC_VIEW_FETCH_INIT, publicViewInit, pageContextFetch } from '../../src/src/www-routes'
import { WWW_FETCH_TIMEOUT_MS } from '../../src/src/logged-in-fetch'
import { routeOrder, useFetcherHooks } from '../mocks/www-fetch-hooks.js'

useFetcherHooks()

describe('getWwwHtmlFetcher tab legs', () => {
    const openTab = () => {
        browserMock.tabs.query = vi.fn(async () => [{ id: 7 }])
    }
    beforeEach(() => routeOrder(['tab:no-cache', 'background:no-store']))

    it("uses the content script when it answers, with the route's cache mode", async () => {
        openTab()
        browserMock.tabs.sendMessage = vi.fn(async () => ({ success: true, html: 'CSPAGE' }))
        browserMock.scripting = { executeScript: vi.fn() }
        const { fetchHtml } = await getWwwHtmlFetcher()
        expect(await fetchHtml('https://www.reddit.com/x')).toBe('CSPAGE')
        expect(browserMock.tabs.sendMessage).toHaveBeenCalledWith(7, {
            action: 'fetch-www-profile-public',
            url: 'https://www.reddit.com/x',
            cache: 'no-cache',
        })
        expect(browserMock.scripting.executeScript).not.toHaveBeenCalled()
    })

    it('falls back to executeScript when the content script is orphaned', async () => {
        openTab()
        browserMock.scripting = {
            executeScript: vi.fn(async () => [{ result: { ok: true, status: 200, text: 'TABPAGE' } }]),
        }
        const { fetchHtml } = await getWwwHtmlFetcher()
        expect(await fetchHtml('https://www.reddit.com/x')).toBe('TABPAGE')
        expect(browserMock.scripting.executeScript).toHaveBeenCalledTimes(1)
        const call = browserMock.scripting.executeScript.mock.calls[0][0]
        expect(call.target).toEqual({ tabId: 7 })
        expect(call.args).toEqual(['https://www.reddit.com/x', publicViewInit('no-cache')])
    })

    it('surfaces HTTP failures from the injected fetch (rate-limit flagging depends on the message shape)', async () => {
        openTab()
        browserMock.scripting = {
            executeScript: vi.fn(async () => [{ result: { ok: false, status: 429, text: '' } }]),
        }
        const { fetchHtml } = await getWwwHtmlFetcher()
        await expect(fetchHtml('https://www.reddit.com/x')).rejects.toThrow('request failed: 429')
        expect(globalThis.fetch).not.toHaveBeenCalled()
    })

    it('moves on to the background route when injection itself is unavailable, without counting the tab as refused', async () => {
        openTab()
        browserMock.scripting = {
            executeScript: vi.fn(async () => {
                throw new Error('No tab with id: 7')
            }),
        }
        globalThis.fetch = vi.fn(async () => res(200, 'BGPAGE'))
        const fetcher = await getWwwHtmlFetcher()
        expect(await fetcher.fetchHtml('https://www.reddit.com/x')).toBe('BGPAGE')
        expect(globalThis.fetch).toHaveBeenCalledTimes(1)
        expect(globalThis.fetch).toHaveBeenCalledWith(
            'https://www.reddit.com/x',
            expect.objectContaining(publicViewInit('no-store')),
        )
        expect(__getLocalStorage()[WWW_ROUTE_STATE_KEY].page.routes['tab:no-cache']).toBeUndefined()
    })

    it('a network error in the tab moves on to the next route instead of ending the fetch', async () => {
        openTab()
        browserMock.tabs.sendMessage = vi.fn(async () => ({ success: false, error: 'Failed to fetch', status: 0 }))
        browserMock.scripting = { executeScript: vi.fn() }
        globalThis.fetch = vi.fn(async () => res(200, 'BGPAGE'))
        const fetcher = await getWwwHtmlFetcher()
        expect(await fetcher.fetchHtml('https://www.reddit.com/x')).toBe('BGPAGE')
        // the content script answered, so it isn't treated as dead
        expect(browserMock.scripting.executeScript).not.toHaveBeenCalled()
        const record = __getLocalStorage()[WWW_ROUTE_STATE_KEY].page.routes['tab:no-cache']
        expect(record.until - Date.now()).toBeGreaterThan(WWW_SOFT_REFUSAL_MS - 5000)
        expect(record.until - Date.now()).toBeLessThanOrEqual(WWW_SOFT_REFUSAL_MS)
    })

    it('an injected fetch that gets no answer (status 0) moves on too', async () => {
        openTab()
        browserMock.scripting = {
            executeScript: vi.fn(async () => [{ result: { ok: false, status: 0, text: '', err: 'TypeError' } }]),
        }
        globalThis.fetch = vi.fn(async () => res(200, 'BGPAGE'))
        const fetcher = await getWwwHtmlFetcher()
        expect(await fetcher.fetchHtml('https://www.reddit.com/x')).toBe('BGPAGE')
    })

    it('gives up on a content script that never answers', async () => {
        vi.useFakeTimers()
        try {
            openTab()
            browserMock.tabs.sendMessage = vi.fn(() => new Promise(() => {}))
            browserMock.scripting = {
                executeScript: vi.fn(async () => [{ result: { ok: true, status: 200, text: 'TABPAGE' } }]),
            }
            const fetcher = await getWwwHtmlFetcher()
            const page = fetcher.fetchHtml('https://www.reddit.com/x')
            await vi.advanceTimersByTimeAsync(WWW_FETCH_TIMEOUT_MS)
            expect(await page).toBe('TABPAGE')
        } finally {
            vi.useRealTimers()
        }
    })

    it('never uses a discarded or frozen tab, where both tab legs fail', async () => {
        for (const tab of [
            { id: 3, discarded: true },
            { id: 4, frozen: true },
        ]) {
            browserMock.tabs.query = vi.fn(async () => [tab])
            browserMock.tabs.sendMessage = vi.fn()
            browserMock.scripting = { executeScript: vi.fn() }
            globalThis.fetch = vi.fn(async () => res(200, 'BGPAGE'))
            const fetcher = await getWwwHtmlFetcher()
            expect(await fetcher.fetchHtml('https://www.reddit.com/x')).toBe('BGPAGE')
            expect(browserMock.tabs.sendMessage).not.toHaveBeenCalled()
            expect(browserMock.scripting.executeScript).not.toHaveBeenCalled()
        }
    })

    it('uses a live tab when a discarded one comes first', async () => {
        browserMock.tabs.query = vi.fn(async () => [{ id: 3, discarded: true }, { id: 9 }])
        browserMock.scripting = {
            executeScript: vi.fn(async () => [{ result: { ok: true, status: 200, text: 'TABPAGE' } }]),
        }
        const { fetchHtml } = await getWwwHtmlFetcher()
        await fetchHtml('https://www.reddit.com/x')
        expect(browserMock.scripting.executeScript.mock.calls[0][0].target).toEqual({ tabId: 9 })
    })
})

// Reddit's edge refuses some leg and cache-mode combinations and keeps changing
// which: on 2026-10-17 the background needed cache 'reload', on 2026-10-21
// 'reload' was what it refused. A refusal moves a fetch to the next route and
// rests the refused route, per kind of page.
describe('getWwwHtmlFetcher routes', () => {
    const CAPTCHA = '<html><head><title>Reddit - Prove your humanity</title></head><body></body></html>'
    const FEED = 'https://www.reddit.com/user/u/comments/?sort=new'
    const PROFILE_PARTIAL = 'https://www.reddit.com/svc/shreddit/profiles/profile_comments-more-posts/new/?after=x'
    const PARTIAL = 'https://www.reddit.com/svc/shreddit/comments/r/s/abc/x1?render-mode=partial'
    const challenge =
        `<script>const solution = await(async e=>e+e)("ab");</script>` +
        `<form hidden method="GET"><input type="hidden" name="js_challenge" value="1"/>` +
        `<input type="hidden" name="jsc_token" value="tok1"/></form>`
    // Background answers by cache mode: a status, a page, or a thrown error;
    // modes not listed serve 'PAGE'
    const answersByCache = answers => {
        globalThis.fetch = vi.fn(async (_url, init) => {
            const answer = answers[init?.cache || 'default']
            if (answer instanceof Error) throw answer
            if (answer === undefined) return res(200, 'PAGE')
            return typeof answer === 'number' ? res(answer, 'BLOCK') : res(200, answer)
        })
    }
    const cachesTried = () => globalThis.fetch.mock.calls.map(c => c[1]?.cache || 'default')
    const routeState = () => __getLocalStorage()[WWW_ROUTE_STATE_KEY]
    const restsFor = (kind, route) => routeState()[kind].routes[route].until - Date.now()

    it('starts with a background fetch that sends no cache headers', async () => {
        answersByCache({})
        const fetcher = await getWwwHtmlFetcher()
        expect(await fetcher.fetchHtml(FEED)).toBe('PAGE')
        expect(globalThis.fetch).toHaveBeenCalledWith(FEED, expect.objectContaining(publicViewInit('no-store')))
        expect(routeState().profile.served.route).toBe('background:no-store')
        expect(fetcher.servedRoutes()).toEqual({ profile: 'background:no-store' })
    })

    it('a 403 sends the same URL to the next route and rests the refused one for hours, also in later lookups', async () => {
        answersByCache({ 'no-store': 403 })
        const fetcher = await getWwwHtmlFetcher()
        expect(await fetcher.fetchHtml(FEED)).toBe('PAGE')
        expect(await fetcher.fetchHtml(FEED)).toBe('PAGE')
        expect(cachesTried()).toEqual(['no-store', 'no-cache', 'no-cache'])
        expect(restsFor('profile', 'background:no-store')).toBeGreaterThan(WWW_HARD_REFUSAL_MS - 5000)
        expect(fetcher.servedRoutes()).toEqual({ profile: 'background:no-cache' })

        globalThis.fetch.mockClear()
        const next = await getWwwHtmlFetcher()
        await next.fetchHtml(FEED)
        expect(cachesTried()).toEqual(['no-cache'])
    })

    it("the captcha's 200 is a refusal too, resting the route for half an hour", async () => {
        answersByCache({ 'no-store': CAPTCHA })
        const fetcher = await getWwwHtmlFetcher()
        expect(await fetcher.fetchHtml(FEED)).toBe('PAGE')
        expect(cachesTried()).toEqual(['no-store', 'no-cache'])
        expect(restsFor('profile', 'background:no-store')).toBeGreaterThan(WWW_SOFT_REFUSAL_MS - 5000)
        expect(restsFor('profile', 'background:no-store')).toBeLessThanOrEqual(WWW_SOFT_REFUSAL_MS)
    })

    it('a network failure moves on to the next route', async () => {
        answersByCache({ 'no-store': new TypeError('Failed to fetch') })
        const fetcher = await getWwwHtmlFetcher()
        expect(await fetcher.fetchHtml(FEED)).toBe('PAGE')
        expect(cachesTried()).toEqual(['no-store', 'no-cache'])
    })

    it('a background fetch that never answers is given up on and the next route tried', async () => {
        vi.useFakeTimers()
        try {
            globalThis.fetch = vi.fn((_url, init) =>
                init.cache === 'no-store' ? untilAborted(init.signal) : Promise.resolve(res(200, 'PAGE')),
            )
            const fetcher = await getWwwHtmlFetcher()
            const page = fetcher.fetchHtml(FEED)
            await vi.advanceTimersByTimeAsync(WWW_FETCH_TIMEOUT_MS)
            expect(await page).toBe('PAGE')
            expect(cachesTried()).toEqual(['no-store', 'no-cache'])
        } finally {
            vi.useRealTimers()
        }
    })

    it('each kind of page keeps its own memory, profile partials apart from profile pages', async () => {
        answersByCache({ 'no-store': 403 })
        const fetcher = await getWwwHtmlFetcher()
        await fetcher.fetchHtml(FEED)
        answersByCache({ 'no-cache': 403 })
        await fetcher.fetchHtml(PARTIAL)
        await fetcher.fetchHtml(PROFILE_PARTIAL)
        // The profile's partials start with the route its pages load by, and
        // find no-store free, which rests only for the profile's pages
        expect(cachesTried()).toEqual(['no-store', 'no-cache', 'no-store'])
        expect(fetcher.servedRoutes()).toEqual({
            profile: 'background:no-cache',
            'profile-partial': 'background:no-store',
            partial: 'background:no-store',
        })
    })

    it('a 429 or a 404 is not a refusal: no other route, nothing remembered', async () => {
        for (const status of [429, 404]) {
            __resetStorage()
            answersByCache({ 'no-store': status })
            const fetcher = await getWwwHtmlFetcher()
            await expect(fetcher.fetchHtml(FEED)).rejects.toThrow(`request failed: ${status}`)
            expect(cachesTried()).toEqual(['no-store'])
            expect(routeState()).toBeUndefined()
        }
    })

    // An item's page: the profile hold doesn't apply (a 403 there can be the page's own)
    it('when every route is refused it names them, then tries only the route that comes back soonest', async () => {
        answersByCache({ 'no-store': 403, 'no-cache': CAPTCHA, reload: 403 })
        const fetcher = await getWwwHtmlFetcher()
        await expect(fetcher.fetchHtml(PARTIAL)).rejects.toThrow(
            'request failed: 403 (refused: background:no-store 403, background:no-cache captcha, background:reload 403)',
        )
        expect(cachesTried()).toEqual(['no-store', 'no-cache', 'reload'])

        globalThis.fetch.mockClear()
        await expect(fetcher.fetchHtml(PARTIAL)).rejects.toThrow('refused: background:no-cache captcha)')
        expect(cachesTried()).toEqual(['no-cache'])

        // the captcha's rest ends first: that route, then the next to come back
        routeState().partial.routes['background:no-cache'].until = Date.now() - 1000
        globalThis.fetch.mockClear()
        const later = await getWwwHtmlFetcher()
        await expect(later.fetchHtml(PARTIAL)).rejects.toThrow()
        expect(cachesTried()).toEqual(['no-cache', 'no-store'])
    })

    // Seen 2026-11-11: reddit refused profiles' older pages on every route, and
    // each check still sent a refused request for comments and one for posts
    const HELD = 'request failed: 403 (every route that can run got a 403 for '
    // A rest a 403 began, ago ms ago
    const after403 = ago => ({ t: Date.now() - ago, until: Date.now() - ago + WWW_HARD_REFUSAL_MS })

    const FIRST_WAIT_MS = WWW_BLOCKED_WAITS_MS[0]

    it("a profile page's route that got a 403 waits before it's asked again, each on its own clock", async () => {
        answersByCache({ 'no-store': 403, 'no-cache': 403, reload: 403 })
        const fetcher = await getWwwHtmlFetcher()
        await expect(fetcher.fetchHtml(PROFILE_PARTIAL)).rejects.toThrow(
            'request failed: 403 (refused: background:no-store 403, background:no-cache 403, background:reload 403)',
        )
        expect(cachesTried()).toEqual(['no-store', 'no-cache', 'reload'])

        // The rest of this lookup and the next ones ask nothing, and say when they will
        globalThis.fetch.mockClear()
        await expect(fetcher.fetchHtml(PROFILE_PARTIAL)).rejects.toThrow(
            `${HELD}profile-partial pages; next try after `,
        )
        await expect((await getWwwHtmlFetcher()).fetchHtml(PROFILE_PARTIAL)).rejects.toThrow(HELD)
        expect(globalThis.fetch).not.toHaveBeenCalled()

        // Two routes' waits are over: one fetch asks both, back soonest first,
        // while the third waits out its own, so the next fetch asks nothing
        const routes = routeState()['profile-partial'].routes
        routes['background:no-store'] = after403(FIRST_WAIT_MS + 1000)
        routes['background:no-cache'] = after403(FIRST_WAIT_MS + 2000)
        const later = await getWwwHtmlFetcher()
        await expect(later.fetchHtml(PROFILE_PARTIAL)).rejects.toThrow(
            '(refused: background:no-cache 403, background:no-store 403)',
        )
        await expect(later.fetchHtml(PROFILE_PARTIAL)).rejects.toThrow(HELD)
        expect(cachesTried()).toEqual(['no-cache', 'no-store'])
    })

    describe("a profile page's 403s in a row", () => {
        const MINUTE = 60 * 1000
        const START = Date.parse('2026-12-15T12:00:00Z')
        const POSTS = 'https://www.reddit.com/user/u/submitted/?sort=new'
        const EVERY = ['no-store', 'no-cache', 'reload']
        const BLOCKED = { 'no-store': 403, 'no-cache': 403, reload: 403 }
        // What a half hour's wait alone sends a day, to three routes
        const HALF_HOURS_A_DAY = 3 * 48
        beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: START }))
        afterEach(() => vi.useRealTimers())

        // A check some minutes after START, by a new fetcher with only what
        // storage holds: which routes it asked, and how its last page ended
        const checkAt = async (minute, urls = [FEED, POSTS], accept) => {
            vi.setSystemTime(START + minute * MINUTE)
            globalThis.fetch.mockClear()
            const fetcher = await getWwwHtmlFetcher()
            let ended
            for (const url of urls) ended = await fetcher.fetchHtml(url, accept).catch(err => err.message)
            return { asked: cachesTried(), ended }
        }
        // A check a minute: what each that asked anything asked
        const checks = async (from, to, urls, accept) => {
            const asked = {}
            for (let minute = from; minute < to; minute++) {
                const check = await checkAt(minute, urls, accept)
                if (check.asked.length) asked[minute] = check.asked
            }
            return asked
        }
        const blocksOf = cache => routeState().profile.routes[`background:${cache}`].blocks

        it('are asked again after 15 minutes, 15 more, then every half hour, and the failure and the log say so', async () => {
            answersByCache(BLOCKED)
            for (const [minute, next] of [
                [0, 15],
                [15, 30],
                [30, 60],
                [60, 90],
            ]) {
                const check = await checkAt(minute)
                expect(check.asked).toEqual(EVERY)
                expect(check.ended).toContain(`next try after ${new Date(START + next * MINUTE).toISOString()}`)
                expect(await checks(minute + 1, next)).toEqual({})
            }
            answersByCache({})
            await checkAt(90)
            const log = (await getDiagEntries()).map(entry => entry.m)
            const asked = '[reveddit] www profile pages asked for again after a 403: '
            expect(log).toContain(
                `${asked}background:no-store 403 after 15 min, background:no-cache 403 after 15 min, ` +
                    'background:reload 403 after 15 min',
            )
            expect(log).toContain(`${asked}background:no-store loaded after 30 min`)
        })

        it('cost a block of a day three requests more than half hours alone', async () => {
            answersByCache(BLOCKED)
            const asked = await checks(0, 24 * 60, [PROFILE_PARTIAL, PROFILE_PARTIAL])
            expect(Object.values(asked).flat()).toHaveLength(HALF_HOURS_A_DAY + 3)
        })

        it('are counted anew once a page loads, by any route', async () => {
            for (const [index, loads] of EVERY.entries()) {
                __resetStorage()
                answersByCache({})
                await checkAt(0)
                answersByCache(BLOCKED)
                expect(Object.keys(await checks(1, 61))).toEqual(['1', '16', '31'])
                expect(blocksOf('reload')).toBe(3)

                answersByCache({ ...BLOCKED, [loads]: undefined })
                expect((await checkAt(61)).ended).toBe('PAGE')
                // Refused again a minute later, that route and those behind it
                // wait 15 minutes, not 30, as do those refused on the way to it
                answersByCache(BLOCKED)
                const refusedBefore = EVERY.slice(0, index)
                const rest = EVERY.slice(index)
                expect(await checks(62, 91), loads).toEqual({
                    62: rest,
                    ...(index && { 76: refusedBefore }),
                    77: rest,
                })
            }
        })

        it('are counted anew by a load that leaves nothing else to save, as by a tab opened again', async () => {
            const record = () => ({ t: START, until: START + WWW_HARD_REFUSAL_MS, blocks: 3 })
            __getLocalStorage()[WWW_ROUTE_STATE_KEY] = {
                profile: {
                    routes: { 'background:no-store': record(), 'background:reload': record() },
                    served: { route: 'background:no-cache', t: 1 },
                },
            }
            answersByCache({})
            await checkAt(1)
            expect([blocksOf('no-store'), blocksOf('reload')]).toEqual([0, 0])
        })

        it('go on counting past a captcha', async () => {
            answersByCache(BLOCKED)
            await checks(0, 16)
            answersByCache({ 'no-store': CAPTCHA, 'no-cache': CAPTCHA, reload: CAPTCHA })
            await checkAt(30)
            expect(EVERY.map(blocksOf)).toEqual([2, 2, 2])
            answersByCache(BLOCKED)
            await checks(31, 34)
            expect(EVERY.map(blocksOf)).toEqual([3, 3, 3])
        })

        it('keep their count in storage, and one that is missing or makes no sense starts at the first', async () => {
            answersByCache(BLOCKED)
            for (const [blocks, wait, next] of [
                [undefined, 15, 1],
                ['x', 15, 1],
                [-3, 15, 1],
                [1, 15, 2],
                [2.5, 15, 3],
                [3, 30, 4],
                [1e9, 30, 1e9 + 1],
            ]) {
                __resetStorage()
                const record = { t: START, until: START + WWW_HARD_REFUSAL_MS, blocks }
                __getLocalStorage()[WWW_ROUTE_STATE_KEY] = {
                    profile: { routes: Object.fromEntries(EVERY.map(cache => [`background:${cache}`, record])) },
                }
                expect(await checks(1, wait), String(blocks)).toEqual({})
                expect((await checkAt(wait)).asked, String(blocks)).toEqual(EVERY)
                expect(blocksOf('reload'), String(blocks)).toBe(next)
            }
        })

        it('keep the newest count when lookups overlap', async () => {
            answersByCache(BLOCKED)
            await checkAt(0)
            const early = await getWwwHtmlFetcher()
            await checks(15, 31)
            expect(blocksOf('reload')).toBe(3)
            // It read the state of minute 0, and saves after the others have
            answersByCache({})
            await early.fetchHtml(PARTIAL)
            expect(blocksOf('reload')).toBe(3)
        })

        // As on 2026-11-11, when reddit refused only the older pages
        it('on its older pages are apart from the first pages, whichever route those load by', async () => {
            let first = 0
            globalThis.fetch = vi.fn(async (url, init) =>
                url === FEED && init.cache === EVERY[first] ? res(200, 'PAGE') : res(403, 'BLOCK'),
            )
            let older = 0
            for (let minute = 0; minute < 24 * 60; minute++) {
                first = Math.floor(minute / 100) % 3
                await checkAt(minute, [FEED])
                older += (await checkAt(minute, [PROFILE_PARTIAL, PROFILE_PARTIAL])).asked.length
            }
            expect(older).toBeLessThanOrEqual(HALF_HOURS_A_DAY + 3)
        })

        // Each load starts the count over and ends a run of early tries, and the
        // checks fail all the same: without the day's limit it's twice as many
        it('of one first page, while the other loads, cost little more than half hours alone', async () => {
            let refused = 0
            globalThis.fetch = vi.fn(async url => {
                if (url === FEED) return res(200, 'PAGE')
                refused++
                return res(403, 'BLOCK')
            })
            await checks(0, 24 * 60)
            expect(refused).toBeLessThanOrEqual(HALF_HOURS_A_DAY + 2 * EARLY_TRIES_A_DAY)
        })

        // An early try is one half hours alone wouldn't have sent yet. Each
        // install judges its own, as other people may be refused for longer
        describe('asked again early', () => {
            const DAY = 24 * 60
            const tries = () => __getLocalStorage()[WWW_EARLY_TRIES_KEY] || []
            // Early tries some minutes from START, none of which loaded a page
            // but those at these places
            const given = (minutes, loaded = []) => {
                __getLocalStorage()[WWW_EARLY_TRIES_KEY] = minutes.map((minute, i) => ({
                    t: START + minute * MINUTE,
                    loaded: loaded.includes(i),
                }))
            }
            // n of them, two a day, too few for the day's limit
            const inARow = (n, lastAt = -60) => Array.from({ length: n }, (_, i) => lastAt - (n - 1 - i) * (DAY / 2))
            const at = minute => new Date(START + minute * MINUTE).toISOString()
            // What the log said of them
            const SAID = '[reveddit] early tries at www profile pages after a 403 '
            const said = () =>
                console.log.mock.calls.flatMap(([line]) => (line.startsWith(SAID) ? [line.slice(SAID.length)] : []))
            beforeEach(() => vi.spyOn(console, 'log').mockImplementation(() => {}))

            // Each block is refused at once, 15 minutes on and 15 more, and
            // then loads by a route whose half hour is up
            it('stop after 20 in a row with no page, then come one a day, as one request, until one loads', async () => {
                const early = []
                for (let day = 0; day < 12; day++) {
                    answersByCache(BLOCKED)
                    expect((await checkAt(day * DAY)).asked).toEqual(EVERY)
                    // The day's one try on the tenth day loads
                    if (day === 9) answersByCache({})
                    early.push((await checkAt(day * DAY + 15)).asked.length)
                    answersByCache({})
                    await checks(day * DAY + 30, day * DAY + 33)
                }
                // On the tenth day that try and the check's other page
                expect(early).toEqual([3, 3, 3, 3, 3, 3, 2, 1, 1, 2, 3, 3])
                expect(said()).toEqual([
                    `stop until ${at(7 * DAY + 15)}: 20 in a row loaded no page`,
                    `stop until ${at(8 * DAY + 15)}: 20 in a row loaded no page`,
                    `stop until ${at(9 * DAY + 15)}: 20 in a row loaded no page`,
                    'go on again',
                ])
                expect(tries()).toHaveLength(20)
            })

            it('once stopped, leave each route half an hour after every 403, and a read asks one', async () => {
                given(inARow(19))
                answersByCache(BLOCKED)
                expect(await checks(0, 95, [FEED])).toEqual({
                    0: EVERY,
                    // The 20th in a row, so the other two wait out their half hour
                    15: ['no-store'],
                    30: ['no-cache'],
                    31: ['reload'],
                    32: ['no-store'],
                    60: ['no-cache'],
                    61: ['reload'],
                    62: ['no-store'],
                    90: ['no-cache'],
                    91: ['reload'],
                    92: ['no-store'],
                })
            })

            it('once stopped, leave the failure saying when the half hour is up', async () => {
                given(inARow(20))
                answersByCache(BLOCKED)
                for (const kind of [FEED, PROFILE_PARTIAL]) {
                    await checkAt(0, [kind])
                    expect((await checkAt(20, [kind])).ended).toContain(
                        `${HELD}${wwwPageKind(kind)} pages; next try after ${at(30)}`,
                    )
                }
            })

            it("don't move the half hour of the 403 before them, by which a route is asked once they stop", async () => {
                given(inARow(19))
                answersByCache({ 'no-store': 403 })
                await checkAt(0)
                answersByCache(BLOCKED)
                expect(await checks(5, 37, [FEED])).toEqual({
                    5: ['no-cache', 'reload'],
                    15: ['no-store'],
                    // Not at minute 45, half an hour after that one's 403
                    30: ['no-store'],
                    35: ['no-cache'],
                    36: ['reload'],
                })
            })

            it('leave no route waiting longer than half an hour after its 403, whatever storage says', async () => {
                given(inARow(20))
                const t = START
                const record = { t, until: t + WWW_HARD_REFUSAL_MS, blocks: 2, due: t + 5 * 60 * MINUTE }
                __getLocalStorage()[WWW_ROUTE_STATE_KEY] = {
                    profile: { routes: Object.fromEntries(EVERY.map(cache => [`background:${cache}`, record])) },
                }
                answersByCache(BLOCKED)
                expect(Object.keys(await checks(1, 33, [FEED]))).toEqual(['30', '31', '32'])
            })

            it('go on while one of the last 20 loaded a page', async () => {
                answersByCache(BLOCKED)
                // Each one that fails pushes the page's place one back
                for (const [place, asked] of [
                    [0, 1],
                    [1, 2],
                    [2, 3],
                    [10, 3],
                    [19, 3],
                ]) {
                    __resetStorage()
                    given(inARow(20), [place])
                    await checkAt(0)
                    expect((await checkAt(15)).asked, String(place)).toEqual(EVERY.slice(0, asked))
                }
                // A page before the last 20 says nothing
                __resetStorage()
                given(inARow(21), [0])
                await checkAt(0)
                expect((await checkAt(15)).asked).toEqual([])
            })

            it('are never more than 12 in 24 hours, pages loaded or not', async () => {
                // 11 of them, ten minutes apart, the first a day old at minute 60
                const minutes = Array.from({ length: 11 }, (_, i) => 60 - DAY + i * 10)
                given(minutes, [0, 1, 3, 5, 7, 9, 10])
                answersByCache(BLOCKED)
                expect(await checks(0, 30, [FEED])).toEqual({ 0: EVERY, 15: ['no-store'] })
                answersByCache({})
                expect((await checkAt(30)).ended).toBe('PAGE')
                answersByCache(BLOCKED)
                expect(await checks(40, 70, [FEED])).toEqual({
                    40: ['no-cache', 'reload'],
                    41: ['no-store'],
                    // 15 minutes were up at minute 55, but the day only now has
                    // room for one
                    60: ['no-cache'],
                })
                expect(said()).toEqual([`stop until ${at(60)}: 12 in 24 hours`, `stop until ${at(70)}: 12 in 24 hours`])
            })

            it.each([
                ['a captcha', CAPTCHA, true],
                ['a page the caller can’t read', 'ODD', true],
                ['a 403', 403, true],
                ['a network error', new TypeError('Failed to fetch'), false],
            ])('that get %s: whether it counts as one with no page', async (_, answer, counts) => {
                given(inARow(19))
                answersByCache(BLOCKED)
                await checkAt(0)
                answersByCache({ 'no-store': answer, 'no-cache': 403, reload: 403 })
                vi.setSystemTime(START + 15 * MINUTE)
                await (await getWwwHtmlFetcher()).fetchHtml(FEED, html => html === 'PAGE').catch(() => {})
                // The 20th in a row stops them, so what's asked after it wasn't
                // the 20th
                expect(cachesTried()).toEqual(counts ? ['no-store'] : ['no-store', 'no-cache'])
                expect(tries()).toHaveLength(20)
            })

            // Else every check would ask that route until its half hour is up, and
            // none of those requests would count as early
            const HALF_HOUR = { 15: ['no-store'], 30: ['no-cache'], 31: ['reload'], 32: ['no-store'] }
            it.each([
                ['a captcha', CAPTCHA, HALF_HOUR],
                ['a page the caller can’t read', 'ODD', HALF_HOUR],
                // Not one of the 20, so the next route's is. It's asked at every
                // check once its half hour is up, as any route that doesn't answer
                [
                    'no answer',
                    new TypeError('Failed to fetch'),
                    { 15: ['no-store', 'no-cache'], 30: ['reload'], 31: ['no-store'], 32: ['no-store', 'no-cache'] },
                ],
            ])('that get %s leave their route its half hour', async (_, answer, asked) => {
                given(inARow(19))
                answersByCache(BLOCKED)
                await checkAt(0)
                answersByCache({ 'no-store': answer, 'no-cache': 403, reload: 403 })
                expect(await checks(1, 33, [FEED], html => html === 'PAGE')).toEqual(asked)
            })

            it.each([
                ['a 429', 429],
                ['a 404', 404],
                ['a challenge', challenge],
            ])("that get %s, which says nothing about the route, aren't kept", async (_, answer) => {
                answersByCache(BLOCKED)
                await checkAt(0)
                answersByCache({ 'no-store': answer })
                expect((await checkAt(15, [FEED])).asked).toEqual(['no-store'])
                expect(__getLocalStorage()).not.toHaveProperty(WWW_EARLY_TRIES_KEY)
            })

            it("are none of the tries once a route's half hour is up, as after its second 15 minutes", async () => {
                answersByCache(BLOCKED)
                await checks(0, 100)
                expect(tries()).toEqual(EVERY.map(() => ({ t: START + 15 * MINUTE, loaded: false })))
            })

            it('count for the older pages and the first pages together, and stop for both', async () => {
                given(inARow(19))
                globalThis.fetch = vi.fn(async url => (url === FEED ? res(200, 'PAGE') : res(403, 'BLOCK')))
                await checkAt(0, [FEED, PROFILE_PARTIAL])
                expect(await checks(1, 33, [PROFILE_PARTIAL])).toEqual({
                    15: ['no-store'],
                    30: ['no-cache'],
                    31: ['reload'],
                    32: ['no-store'],
                })
                answersByCache(BLOCKED)
                expect(await checks(33, 66, [FEED])).toEqual({
                    33: EVERY,
                    63: ['no-store'],
                    64: ['no-cache'],
                    65: ['reload'],
                })
            })

            it('are each kept once, whatever else their check saves', async () => {
                answersByCache(BLOCKED)
                await checkAt(0)
                globalThis.fetch = vi.fn(async url => (url === FEED ? res(200, 'PAGE') : res(403, 'BLOCK')))
                // The comments load early. The same route is refused the posts,
                // and then the other two are, early
                expect((await checkAt(15)).asked).toEqual(['no-store', 'no-store', 'no-cache', 'reload'])
                expect(tries().map(({ loaded }) => loaded)).toEqual([true, false, false])
            })

            it('are kept by time from two lookups at once, without any a fast clock left in the future', async () => {
                answersByCache(BLOCKED)
                await checkAt(0)
                given([-60, 60])
                vi.setSystemTime(START + 15 * MINUTE)
                const [slow, quick] = [await getWwwHtmlFetcher(), await getWwwHtmlFetcher()]
                // The slow one's second answer comes after the quick one is done
                let answer
                const second = new Promise(resolve => (answer = resolve))
                globalThis.fetch.mockClear()
                globalThis.fetch.mockResolvedValueOnce(res(403, 'BLOCK')).mockReturnValueOnce(second)
                const read = slow.fetchHtml(FEED).catch(() => {})
                while (globalThis.fetch.mock.calls.length < 2) await new Promise(resolve => setTimeout(resolve))
                vi.setSystemTime(START + 16 * MINUTE)
                await quick.fetchHtml(FEED).catch(() => {})
                vi.setSystemTime(START + 17 * MINUTE)
                answer(res(403, 'BLOCK'))
                await read
                expect(tries().map(({ t }) => (t - START) / MINUTE)).toEqual([-60, 15, 16, 16, 16, 17, 17])
            })

            it('go on when the kept ones make no sense, or were kept by a clock that ran ahead', async () => {
                answersByCache(BLOCKED)
                const t = START - 60 * MINUTE
                for (const kept of [
                    'x',
                    { length: 20 },
                    Array(20).fill(null),
                    Array(20).fill({ t: 'x', loaded: false }),
                    Array(20).fill({ t }),
                    Array(20).fill({ t: START + DAY * MINUTE, loaded: false }),
                ]) {
                    __resetStorage()
                    __getLocalStorage()[WWW_EARLY_TRIES_KEY] = kept
                    await checkAt(0)
                    expect((await checkAt(15)).asked, JSON.stringify(kept).slice(0, 60)).toEqual(EVERY)
                    expect(tries()).toHaveLength(3)
                }
            })
        })
    })

    // An absent item in a members-only community answers with a 403 of its own (0239fa4)
    it("item pages aren't held: after one page's 403s, the next page still asks", async () => {
        answersByCache({ 'no-store': 403, 'no-cache': 403, reload: 403 })
        const fetcher = await getWwwHtmlFetcher()
        await expect(fetcher.fetchHtml(PARTIAL)).rejects.toThrow('background:reload 403')
        answersByCache({})
        expect(await fetcher.fetchHtml(PARTIAL.replace('x1', 'x2'))).toBe('PAGE')
        expect(cachesTried()).toEqual(['no-store'])
    })

    it('every background route held: a tab route without a 403 of its own is tried at once', async () => {
        const recent = after403(60 * 1000)
        __getLocalStorage()[WWW_ROUTE_STATE_KEY] = {
            profile: {
                routes: { 'background:no-store': recent, 'background:no-cache': recent, 'background:reload': recent },
            },
        }
        // No tab open: nothing is asked
        const closed = await getWwwHtmlFetcher()
        await expect(closed.fetchHtml(FEED)).rejects.toThrow(`${HELD}profile pages`)
        // A tab opened since gets its try
        browserMock.tabs.query = vi.fn(async () => [{ id: 7 }])
        browserMock.tabs.sendMessage = vi.fn(async () => ({ success: true, html: 'TABPAGE' }))
        const open = await getWwwHtmlFetcher()
        expect(await open.fetchHtml(FEED)).toBe('TABPAGE')
        expect(globalThis.fetch).not.toHaveBeenCalled()
    })

    it('a captcha on every route costs a profile page one request, and keeps no route whose hold is over waiting', async () => {
        answersByCache({ 'no-store': CAPTCHA, 'no-cache': CAPTCHA, reload: CAPTCHA })
        const fetcher = await getWwwHtmlFetcher()
        await expect(fetcher.fetchHtml(FEED)).rejects.toThrow('captcha')
        for (let n = 0; n < 3; n++) {
            globalThis.fetch.mockClear()
            await expect(fetcher.fetchHtml(FEED)).rejects.toThrow('captcha')
            expect(cachesTried()).toHaveLength(1)
        }

        // Two routes rest after a captcha, back sooner than the one after a 403
        const captcha = ago => ({ t: Date.now() - ago, until: Date.now() - ago + WWW_SOFT_REFUSAL_MS })
        __getLocalStorage()[WWW_ROUTE_STATE_KEY] = {
            profile: {
                routes: {
                    'background:no-store': captcha(20 * 60 * 1000),
                    'background:no-cache': captcha(10 * 60 * 1000),
                    'background:reload': after403(FIRST_WAIT_MS + 1000),
                },
            },
        }
        answersByCache({ 'no-store': CAPTCHA, 'no-cache': CAPTCHA })
        expect(await (await getWwwHtmlFetcher()).fetchHtml(FEED)).toBe('PAGE')
        expect(cachesTried()).toEqual(['no-store', 'reload'])
    })

    describe("the profile's older pages", () => {
        // The first pages have loaded by no-cache for a minute
        const given = (olderRoutes, t = Date.now() - 60 * 1000) => {
            __getLocalStorage()[WWW_ROUTE_STATE_KEY] = {
                profile: { routes: {}, served: { route: 'background:no-cache', t } },
                'profile-partial': { routes: olderRoutes, served: { route: 'background:no-store', t: 1 } },
            }
        }
        const asked = async () => {
            answersByCache({ 'no-store': 403, 'no-cache': 403, reload: 403 })
            await expect((await getWwwHtmlFetcher()).fetchHtml(PROFILE_PARTIAL)).rejects.toThrow('403')
            return cachesTried()
        }

        it('start with the route the first pages load by', async () => {
            given({})
            expect(await asked()).toEqual(['no-cache', 'no-store', 'reload'])
            // Also one refused here before it loaded those, once its hold is over
            given({ 'background:no-cache': after403(FIRST_WAIT_MS + 1000) })
            expect(await asked()).toEqual(['no-cache', 'no-store', 'reload'])
        })

        it("don't when it's held here, or was refused here while it loaded the first pages", async () => {
            given({ 'background:no-cache': after403(2 * 60 * 1000) })
            expect(await asked()).toEqual(['no-store', 'reload'])
            given({ 'background:no-cache': after403(FIRST_WAIT_MS + 1000) }, Date.now() - 60 * 60 * 1000)
            expect(await asked()).toEqual(['no-store', 'reload', 'no-cache'])
        })
    })

    it("a tab opened again is asked once its own 403s' wait is over, whatever the background's", async () => {
        const recent = after403(60 * 1000)
        const old = after403(FIRST_WAIT_MS + 1000)
        __getLocalStorage()[WWW_ROUTE_STATE_KEY] = {
            profile: {
                routes: {
                    'background:no-store': recent,
                    'background:no-cache': recent,
                    'background:reload': recent,
                    'tab:no-cache': old,
                    'tab:reload': old,
                    'tab:default': old,
                },
            },
        }
        browserMock.tabs.query = vi.fn(async () => [{ id: 7 }])
        browserMock.tabs.sendMessage = vi.fn(async () => ({ success: true, html: 'TABPAGE' }))
        const fetcher = await getWwwHtmlFetcher()
        expect(await fetcher.fetchHtml(FEED)).toBe('TABPAGE')
        expect(globalThis.fetch).not.toHaveBeenCalled()
    })

    it("a tab that can't run lets no held route through", async () => {
        const recent = after403(60 * 1000)
        __getLocalStorage()[WWW_ROUTE_STATE_KEY] = {
            'profile-partial': {
                routes: { 'background:no-store': recent, 'background:no-cache': recent, 'background:reload': recent },
            },
        }
        // A tab on Chrome's error page: no content script, and no injection
        browserMock.tabs.query = vi.fn(async () => [{ id: 7 }])
        browserMock.tabs.sendMessage = vi.fn(async () => {
            throw new Error('Receiving end does not exist')
        })
        browserMock.scripting = {
            executeScript: vi.fn(async () => {
                throw new Error('Frame with ID 0 is showing error page')
            }),
        }
        for (let check = 0; check < 3; check++) {
            await expect((await getWwwHtmlFetcher()).fetchHtml(PROFILE_PARTIAL)).rejects.toThrow(HELD)
        }
        expect(globalThis.fetch).not.toHaveBeenCalled()
    })

    it('a resting route that serves again stops resting', async () => {
        const now = Date.now()
        __getLocalStorage()[WWW_ROUTE_STATE_KEY] = {
            profile: {
                routes: {
                    'background:no-store': { t: now, until: now + WWW_HARD_REFUSAL_MS },
                    'background:no-cache': { t: now, until: now + 60 * 1000 },
                    'background:reload': { t: now, until: now + WWW_HARD_REFUSAL_MS },
                },
            },
        }
        answersByCache({})
        const fetcher = await getWwwHtmlFetcher()
        expect(await fetcher.fetchHtml(FEED)).toBe('PAGE')
        expect(cachesTried()).toEqual(['no-cache'])
        expect(routeState().profile.routes['background:no-cache'].until).toBeUndefined()
        expect(routeState().profile.served.route).toBe('background:no-cache')
    })

    it("the news feed can reorder this browser's routes; the routes it leaves out still follow", async () => {
        routeOrder({ chrome: ['background:reload'] })
        answersByCache({ reload: 403 })
        const fetcher = await getWwwHtmlFetcher()
        expect(await fetcher.fetchHtml(FEED)).toBe('PAGE')
        expect(cachesTried()).toEqual(['reload', 'no-store'])

        // another browser's list leaves this one's order alone
        __resetStorage()
        routeOrder({ firefox: ['background:reload'] })
        answersByCache({})
        const other = await getWwwHtmlFetcher()
        await other.fetchHtml(FEED)
        expect(cachesTried()).toEqual(['no-store'])
    })

    it('ignores malformed stored state', async () => {
        __getLocalStorage()[WWW_ROUTE_STATE_KEY] = {
            profile: {
                routes: {
                    'background:bogus': { t: 1, until: Date.now() + 1e9 },
                    'background:no-store': { t: 'x', until: 'y' },
                },
                served: { route: 'nope', t: 5 },
            },
            feed: 'old shape',
        }
        answersByCache({})
        const fetcher = await getWwwHtmlFetcher()
        await fetcher.fetchHtml(FEED)
        expect(cachesTried()).toEqual(['no-store'])
    })

    // A clock that ran ahead and was set back: held to now instead, these
    // times would read as "just now" at every lookup, holding the profile for
    // as long as the clock was ahead
    it('records a fast clock left in the future are dropped, so their routes and pages are asked again', async () => {
        const ahead = Date.now() + 2 * 3600 * 1000
        const blocked = { t: ahead, until: ahead + WWW_HARD_REFUSAL_MS }
        // A captcha's rest too, which would have read as a 403's once held to now
        const captcha = { t: ahead, until: ahead + WWW_SOFT_REFUSAL_MS }
        __getLocalStorage()[WWW_ROUTE_STATE_KEY] = {
            profile: {
                routes: {
                    'background:no-store': blocked,
                    'background:no-cache': captcha,
                    'background:reload': blocked,
                },
                login: { since: ahead, t: ahead, where: 'the login page' },
            },
        }
        answersByCache({})
        const fetcher = await getWwwHtmlFetcher()
        expect(await fetcher.fetchHtml(FEED)).toBe('PAGE')
        expect(cachesTried()).toEqual(['no-store'])
        const saved = routeState().profile
        expect(saved.routes).toEqual({})
        expect(saved.login).toBeUndefined()
        expect(saved.served.t).toBeLessThanOrEqual(Date.now())
    })

    it('a rest never lasts longer than the longest one from its refusal', async () => {
        const now = Date.now()
        __getLocalStorage()[WWW_ROUTE_STATE_KEY] = {
            profile: { routes: { 'background:no-store': { t: now - 1000, until: now + 100 * 3600 * 1000 } } },
        }
        answersByCache({})
        await (await getWwwHtmlFetcher()).fetchHtml(FEED)
        expect(restsFor('profile', 'background:no-store')).toBeLessThanOrEqual(WWW_HARD_REFUSAL_MS)
    })

    it("removes the earlier versions' route memory", async () => {
        __getLocalStorage().www_route_state = { lead: { feed: 'background:reload' }, exhaustedAt: {} }
        __getLocalStorage().www_tab_refused_at = Date.now()
        answersByCache({})
        const fetcher = await getWwwHtmlFetcher()
        await fetcher.fetchHtml(FEED)
        expect(__getLocalStorage().www_route_state).toBeUndefined()
        expect(__getLocalStorage().www_tab_refused_at).toBeUndefined()
    })

    it('a challenge changes nothing; a challenge in answer to its solution is a refusal, and the solution goes to the next route', async () => {
        const solved = `${FEED}&solution=abab&js_challenge=1&jsc_token=tok1`
        globalThis.fetch = vi.fn(async (url, init) =>
            init.cache === 'no-store' ? res(200, challenge) : res(200, url === solved ? 'PAGE' : challenge),
        )
        const fetcher = await getWwwHtmlFetcher()
        expect(await fetcher.fetchHtml(FEED)).toBe(challenge)
        expect(routeState()).toBeUndefined()
        expect(await fetcher.fetchHtml(solved)).toBe('PAGE')
        expect(cachesTried()).toEqual(['no-store', 'no-store', 'no-cache'])
        expect(globalThis.fetch.mock.calls.slice(1).map(c => c[0])).toEqual([solved, solved])
        expect(restsFor('profile', 'background:no-store')).toBeLessThanOrEqual(WWW_SOFT_REFUSAL_MS)
        expect(routeState().profile.served.route).toBe('background:no-cache')
    })

    it('a page the caller cannot read is a refusal; when no route reads it, the page goes back to the caller', async () => {
        answersByCache({ 'no-cache': 'GOOD' })
        const readable = html => html === 'GOOD'
        const fetcher = await getWwwHtmlFetcher()
        expect(await fetcher.fetchHtml(FEED, readable)).toBe('GOOD')
        expect(cachesTried()).toEqual(['no-store', 'no-cache'])
        expect(routeState().profile.served.route).toBe('background:no-cache')

        __resetStorage()
        answersByCache({})
        const unreadable = await getWwwHtmlFetcher()
        expect(await unreadable.fetchHtml(FEED, readable)).toBe('PAGE')
        expect(cachesTried()).toEqual(['no-store', 'no-cache', 'reload'])
        expect(routeState().profile.served).toBeUndefined()
    })

    it('tab routes skipped for want of a tab are not refusals, and get their turn once a tab is open', async () => {
        routeOrder(['tab:default', 'background:no-store'])
        answersByCache({})
        const noTab = await getWwwHtmlFetcher()
        expect(await noTab.fetchHtml(FEED)).toBe('PAGE')
        expect(routeState().profile.routes['tab:default']).toBeUndefined()

        browserMock.tabs.query = vi.fn(async () => [{ id: 7 }])
        browserMock.tabs.sendMessage = vi.fn(async () => ({ success: true, html: 'CSPAGE' }))
        const withTab = await getWwwHtmlFetcher()
        expect(await withTab.fetchHtml(FEED)).toBe('CSPAGE')
        expect(routeState().profile.served.route).toBe('tab:default')
    })

    it("overlapping lookups keep each other's refusals: the newest record per route wins", async () => {
        const first = await getWwwHtmlFetcher()
        const second = await getWwwHtmlFetcher()
        answersByCache({ 'no-store': 403 })
        await first.fetchHtml(FEED)
        // the second lookup read the memory before the first one's refusal
        answersByCache({})
        await second.fetchHtml(PARTIAL)
        expect(restsFor('profile', 'background:no-store')).toBeGreaterThan(WWW_HARD_REFUSAL_MS - 5000)
        expect(routeState().partial.served.route).toBe('background:no-store')
    })

    it('pauses before trying another route', async () => {
        vi.useFakeTimers()
        try {
            _wwwRouteTiming.switchDelayMs = 1000
            answersByCache({ 'no-store': 403 })
            const fetcher = await getWwwHtmlFetcher()
            const page = fetcher.fetchHtml(FEED)
            await vi.advanceTimersByTimeAsync(999)
            expect(cachesTried()).toEqual(['no-store'])
            await vi.advanceTimersByTimeAsync(1)
            expect(await page).toBe('PAGE')
            expect(cachesTried()).toEqual(['no-store', 'no-cache'])
        } finally {
            vi.useRealTimers()
        }
    })

    it('parallel fetches of one kind walk the routes once', async () => {
        answersByCache({ 'no-store': 403 })
        const fetcher = await getWwwHtmlFetcher()
        const pages = await Promise.all([
            fetcher.fetchHtml(FEED),
            fetcher.fetchHtml('https://www.reddit.com/user/u/submitted/?sort=new'),
        ])
        expect(pages).toEqual(['PAGE', 'PAGE'])
        expect(cachesTried()).toEqual(['no-store', 'no-cache', 'no-cache'])
    })

    it("a refused tab route moves on without trying the injected fetch, which would get the content script's answer", async () => {
        routeOrder(['tab:default', 'tab:no-cache', 'background:no-store'])
        browserMock.tabs.query = vi.fn(async () => [{ id: 7 }])
        browserMock.tabs.sendMessage = vi.fn(async (_id, msg) =>
            msg.cache === 'default'
                ? { success: false, error: 'www.reddit.com request failed: 403', status: 403 }
                : { success: true, html: 'CSPAGE' },
        )
        browserMock.scripting = { executeScript: vi.fn() }
        const fetcher = await getWwwHtmlFetcher()
        expect(await fetcher.fetchHtml(FEED)).toBe('CSPAGE')
        expect(browserMock.tabs.sendMessage.mock.calls.map(c => c[1].cache)).toEqual(['default', 'no-cache'])
        expect(browserMock.scripting.executeScript).not.toHaveBeenCalled()
        expect(routeState().profile.served.route).toBe('tab:no-cache')
    })

    it('a resting route that cannot run does not block the resting routes behind it', async () => {
        routeOrder(['tab:no-cache', 'background:no-store'])
        // a tab is open, but its content script is orphaned and injection is unavailable
        browserMock.tabs.query = vi.fn(async () => [{ id: 7 }])
        browserMock.tabs.sendMessage = vi.fn(async () => {
            throw new Error('Receiving end does not exist')
        })
        const now = Date.now()
        __getLocalStorage()[WWW_ROUTE_STATE_KEY] = {
            profile: {
                routes: {
                    'tab:no-cache': { t: now, until: now + 60 * 1000 },
                    'background:no-store': { t: now, until: now + WWW_HARD_REFUSAL_MS },
                },
            },
        }
        globalThis.fetch = vi.fn(async () => res(200, 'PAGE'))
        const { fetchHtml } = await getWwwHtmlFetcher()
        expect(await fetchHtml(FEED)).toBe('PAGE')
        expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    })
})

describe('wwwPageKind', () => {
    it('tells profile pages, their partials, other /svc partials and thread pages apart', () => {
        expect(wwwPageKind('https://www.reddit.com/user/u/comments/?sort=new')).toBe('profile')
        expect(wwwPageKind('https://www.reddit.com/user/u/submitted/?sort=new&solution=x')).toBe('profile')
        expect(
            wwwPageKind('https://www.reddit.com/svc/shreddit/profiles/profile_comments-more-posts/new/?after=x'),
        ).toBe('profile-partial')
        expect(wwwPageKind('https://www.reddit.com/svc/shreddit/comments/r/s/abc/x1?render-mode=partial')).toBe(
            'partial',
        )
        expect(wwwPageKind('https://www.reddit.com/r/s/comments/abc/comment/x1/')).toBe('page')
        expect(wwwPageKind('https://www.reddit.com/comments/abc/')).toBe('page')
        // a post in a profile, and a comment on one, are pages, not the profile
        expect(wwwPageKind('https://www.reddit.com/user/u/comments/abc/a_title/')).toBe('page')
        expect(wwwPageKind('https://www.reddit.com/user/u/comments/abc/comment/x1/?solution=x')).toBe('page')
    })
})

describe('isSupportedRedditTab', () => {
    it("takes www.reddit.com and old.reddit.com, and no tab whose address is missing or won't parse", () => {
        expect(isSupportedRedditTab({ url: 'https://www.reddit.com/r/pics/' })).toBe(true)
        expect(isSupportedRedditTab({ url: 'https://old.reddit.com/' })).toBe(true)
        for (const url of ['https://new.reddit.com/', 'https://reddit.com/', 'not a url', undefined]) {
            expect(isSupportedRedditTab({ url })).toBe(false)
        }
    })
})

describe('_fetchViaExecuteScript contract', () => {
    it('throws when no scripting API exists', async () => {
        await expect(_fetchViaExecuteScript(1, 'u')).rejects.toThrow('scripting API unavailable')
    })

    it('the injected function returns a tagged object and never rejects', async () => {
        browserMock.scripting = { executeScript: vi.fn(async () => [{ result: { ok: true, status: 200, text: '' } }]) }
        await _fetchViaExecuteScript(1, 'u')
        const func = browserMock.scripting.executeScript.mock.calls[0][0].func

        globalThis.fetch = vi.fn(async () => res(200, 'X'))
        expect(await func('u')).toEqual({ ok: true, status: 200, text: 'X', redirectedTo: '' })

        globalThis.fetch = vi.fn(async () => res(500, 'boom'))
        expect(await func('u')).toEqual({ ok: false, status: 500, text: '', redirectedTo: '' })

        // Where a redirect landed, so the background can tell reddit's login page
        globalThis.fetch = vi.fn(async () => ({
            ...res(200, 'L'),
            redirected: true,
            url: 'https://www.reddit.com/login/',
        }))
        expect(await func('u')).toEqual({
            ok: true,
            status: 200,
            text: 'L',
            redirectedTo: 'https://www.reddit.com/login/',
        })

        globalThis.fetch = vi.fn(async () => {
            throw new Error('net down')
        })
        const failed = await func('u')
        expect(failed.ok).toBe(false)
        expect(failed.status).toBe(0)
        expect(failed.err).toContain('net down')
    })

    it('hands the injected function the public-view options', async () => {
        browserMock.scripting = { executeScript: vi.fn(async () => [{ result: { ok: true, status: 200, text: '' } }]) }
        await _fetchViaExecuteScript(1, 'https://www.reddit.com/x')
        expect(browserMock.scripting.executeScript.mock.calls[0][0].args).toEqual([
            'https://www.reddit.com/x',
            PUBLIC_VIEW_FETCH_INIT,
        ])
    })

    it("the injected function uses the page's own fetch when Firefox exposes content.fetch", async () => {
        browserMock.scripting = { executeScript: vi.fn(async () => [{ result: { ok: true, status: 200, text: '' } }]) }
        await _fetchViaExecuteScript(1, 'u')
        const func = browserMock.scripting.executeScript.mock.calls[0][0].func
        globalThis.fetch = vi.fn(async () => res(200, 'SANDBOX'))
        globalThis.content = { fetch: vi.fn(async () => res(200, 'PAGE')) }
        try {
            expect(await func('u', PUBLIC_VIEW_FETCH_INIT)).toEqual({
                ok: true,
                status: 200,
                text: 'PAGE',
                redirectedTo: '',
            })
            expect(globalThis.content.fetch).toHaveBeenCalledWith('u', PUBLIC_VIEW_FETCH_INIT)
            expect(globalThis.fetch).not.toHaveBeenCalled()
        } finally {
            delete globalThis.content
        }
    })
})

// Firefox (MV2) content-script fetch() is the extension's privileged fetch, which
// reddit treats like a background request (JS challenge, then a 403 on the
// solved request). The page's own fetch (content.fetch) is what Chrome content
// scripts get natively.
describe('public-view fetch options and page-context fetch', () => {
    it('every route omits credentials and adds only its cache mode', () => {
        expect(PUBLIC_VIEW_FETCH_INIT.credentials).toBe('omit')
        expect(PUBLIC_VIEW_FETCH_INIT.cache).toBeUndefined()
        expect(publicViewInit('default')).toBe(PUBLIC_VIEW_FETCH_INIT)
        for (const cache of ['no-store', 'no-cache', 'reload']) {
            expect(publicViewInit(cache)).toEqual({ ...PUBLIC_VIEW_FETCH_INIT, cache })
        }
    })

    it('pageContextFetch prefers content.fetch (Firefox) and keeps fetch elsewhere (Chrome)', async () => {
        globalThis.fetch = vi.fn(async () => res(200, 'SANDBOX'))
        const viaFetch = await pageContextFetch('u', PUBLIC_VIEW_FETCH_INIT)
        expect(await viaFetch.text()).toBe('SANDBOX')
        expect(globalThis.fetch).toHaveBeenCalledWith('u', PUBLIC_VIEW_FETCH_INIT)

        globalThis.content = { fetch: vi.fn(async () => res(200, 'PAGE')) }
        try {
            const viaPage = await pageContextFetch('u', PUBLIC_VIEW_FETCH_INIT)
            expect(await viaPage.text()).toBe('PAGE')
            expect(globalThis.content.fetch).toHaveBeenCalledWith('u', PUBLIC_VIEW_FETCH_INIT)
            expect(globalThis.fetch).toHaveBeenCalledTimes(1)
        } finally {
            delete globalThis.content
        }
    })

    it('pageContextFetch ignores a content global without fetch', async () => {
        globalThis.fetch = vi.fn(async () => res(200, 'SANDBOX'))
        globalThis.content = {}
        try {
            expect(await (await pageContextFetch('u', PUBLIC_VIEW_FETCH_INIT)).text()).toBe('SANDBOX')
        } finally {
            delete globalThis.content
        }
    })
})
