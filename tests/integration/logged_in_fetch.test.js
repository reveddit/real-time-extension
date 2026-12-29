// The shared logged-in fetch (logged-in-fetch.ts): fetchJsonLoggedIn's deadline,
// as the monitoring cycle waits for these reads, so a stall has to end in a failed
// read, not a hang; and the request style it learns per kind of request, which
// every list of cache modes and every worker shares.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

import browserMock, { makeStorageArea } from '../mocks/webextension-polyfill.js'
import {
    fetchJsonLoggedIn,
    fetchLoggedIn,
    LOGGED_IN_CACHE_MODES,
    UNCACHED_MODES,
    WWW_FETCH_TIMEOUT_MS,
    _resetLoggedInFetchState,
} from '../../src/src/logged-in-fetch'
import { untilAborted, refusing, blockPage, json, res } from '../mocks/responses.js'

const FAILED = { ok: false, status: 0, blocked: false, refused: false }
const url = 'https://www.reddit.com/api/info.json?id=t1_c1'
const thread = 'https://www.reddit.com/comments/p1.json'
const answer = json => ({ ok: true, status: 200, headers: new Headers(), json })
// A fetch that answers each address its own way
const answering = byUrl => vi.fn(async (to, init) => byUrl[to](to, init))
// The edge letting one cache mode through
const passingOnly = mode => async (_, init) => (init.cache === mode ? json(200, {}) : blockPage())
const modesSent = () => fetch.mock.calls.map(([, init]) => init.cache)

beforeEach(() => {
    vi.useFakeTimers()
    _resetLoggedInFetchState()
})

describe('fetchJsonLoggedIn', () => {
    it('gives up on a request that never answers, as a failed read', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn((_, { signal }) => untilAborted(signal)),
        )
        const reading = fetchJsonLoggedIn(url)
        await vi.advanceTimersByTimeAsync(WWW_FETCH_TIMEOUT_MS)
        expect(await reading).toEqual(FAILED)
    })

    it('gives up on a body that stalls, at the same deadline', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async (_, { signal }) => answer(() => untilAborted(signal))),
        )
        const reading = fetchJsonLoggedIn(url)
        await vi.advanceTimersByTimeAsync(WWW_FETCH_TIMEOUT_MS)
        expect(await reading).toEqual(FAILED)
    })

    it('ends its timer with a read that finishes', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => answer(async () => ({ data: 1 }))),
        )
        expect(await fetchJsonLoggedIn(url)).toEqual({
            ok: true,
            status: 200,
            blocked: false,
            refused: false,
            json: { data: 1 },
        })
        expect(vi.getTimerCount()).toBe(0)
    })
})

describe('the mode a request got past the edge in', () => {
    it("starts another list of modes in it, wherever that list has it, and at the list's own first where it hasn't", async () => {
        vi.stubGlobal('fetch', vi.fn(refusing('default')))
        await fetchLoggedIn(url)
        await fetchLoggedIn(url, { modes: ['no-cache', 'no-store'] })
        await fetchLoggedIn(url, { modes: ['reload', 'no-store'] })
        expect(modesSent()).toEqual(['default', 'no-cache', 'no-cache', 'reload'])
    })

    it('starts a kind of request with no mode of its own in the latest one learned', async () => {
        vi.stubGlobal('fetch', vi.fn(refusing('default')))
        await fetchLoggedIn(url)
        await fetchLoggedIn(thread)
        expect(modesSent()).toEqual(['default', 'no-cache', 'no-cache'])
    })

    // The login check asks old.reddit.com too, whose edge may answer otherwise
    it('is kept per host, so two hosts that refuse different modes each start in the one that works', async () => {
        const old = 'https://old.reddit.com/api/me.json'
        const www = 'https://www.reddit.com/api/me.json'
        vi.stubGlobal('fetch', answering({ [old]: refusing('no-store'), [www]: refusing('no-cache') }))
        for (const host of [old, www, old, www]) await fetchLoggedIn(host, { modes: UNCACHED_MODES })
        expect(modesSent()).toEqual(['no-store', 'no-cache', 'no-cache', 'no-store', 'no-cache', 'no-store'])
    })
})

// The person's own profile tab that fails while the other works (own-pages.ts)
describe('one request alone (once)', () => {
    const tab = 'https://www.reddit.com/user/alice/comments/'
    it('goes in the mode a read starts in, or in the other, and has no retry', async () => {
        vi.stubGlobal('fetch', vi.fn(refusing()))
        for (const once of ['usual', 'other']) {
            expect(await fetchLoggedIn(tab, { modes: UNCACHED_MODES, once })).toMatchObject({
                blockPage: true,
                retried: false,
            })
        }
        expect(modesSent()).toEqual(['no-store', 'no-cache'])
    })

    it('has the reads after it start in the other mode where that got through', async () => {
        vi.stubGlobal('fetch', vi.fn(refusing('no-store')))
        await fetchLoggedIn(tab, { modes: UNCACHED_MODES, once: 'other' })
        await fetchLoggedIn(tab, { modes: UNCACHED_MODES })
        expect(modesSent()).toEqual(['no-cache', 'no-cache'])
    })

    it.each([429, 503])('leaves them in the usual mode where the other got a %i', async status => {
        vi.stubGlobal('fetch', vi.fn(answering({ [tab]: async () => res(status, '') })))
        await fetchLoggedIn(tab, { modes: UNCACHED_MODES, once: 'other' })
        await fetchLoggedIn(tab, { modes: UNCACHED_MODES })
        expect(modesSent()).toEqual(['no-cache', 'no-store'])
    })
})

describe('both modes refused', () => {
    it("skips the retry of that kind of request for a while, and not another kind's", async () => {
        const me = 'https://www.reddit.com/api/me.json'
        vi.stubGlobal('fetch', answering({ [me]: refusing(), [thread]: refusing('default') }))
        expect(await fetchLoggedIn(me, { modes: UNCACHED_MODES })).toMatchObject({ blockPage: true, retried: true })
        expect(await fetchLoggedIn(me, { modes: UNCACHED_MODES })).toMatchObject({ blockPage: true, retried: false })
        expect(await fetchJsonLoggedIn(thread)).toMatchObject({ ok: true })
        expect(modesSent()).toEqual(['no-store', 'no-cache', 'no-store', 'default', 'no-cache'])
    })

    // Watching's reads of other people's listings (archive-watch.ts) are a
    // kind of their own, apart from monitoring's of the user's own (held
    // low 52 of SUBREDDIT-REMOVALS-PLAN-2026-12.md)
    it("keeps a kind of request of its own apart from the same request's, so neither's double block skips the other's retry", async () => {
        const listing = 'https://www.reddit.com/user/someone/comments.json?sort=new&limit=100&raw_json=1'
        vi.stubGlobal('fetch', vi.fn(refusing()))
        expect(await fetchJsonLoggedIn(listing, 'watch:')).toMatchObject({ blocked: true, refused: true })
        expect(await fetchJsonLoggedIn(listing, 'watch:')).toMatchObject({ blocked: true, refused: false })
        expect(await fetchJsonLoggedIn(listing)).toMatchObject({ blocked: true, refused: true })
        expect(await fetchJsonLoggedIn(listing)).toMatchObject({ blocked: true, refused: false })
        expect(modesSent()).toEqual(['default', 'no-cache', 'default', 'default', 'no-cache', 'default'])
    })

    it('takes the retry again once that kind of request gets through', async () => {
        vi.stubGlobal('fetch', vi.fn(refusing()))
        await fetchLoggedIn(url)
        fetch.mockImplementation(async () => json(200, {}))
        await fetchLoggedIn(url)
        fetch.mockImplementation(refusing('default'))
        expect(await fetchLoggedIn(url)).toMatchObject({ blockPage: false, retried: true })
        expect(modesSent()).toEqual(['default', 'no-cache', 'default', 'default', 'no-cache'])
    })

    // While every style is refused, a check a minute sends 4 retries in the first
    // hour of it and 1 an hour after, where a fixed 5 minutes sent 12 an hour
    it('waits twice as long after each double block in a row, up to an hour', async () => {
        vi.stubGlobal('fetch', vi.fn(refusing()))
        const start = Date.now()
        const retriedAt = []
        for (let minute = 0; minute < 180; minute++) {
            vi.setSystemTime(start + minute * 60 * 1000)
            if ((await fetchLoggedIn(url)).retried) retriedAt.push(minute)
        }
        expect(retriedAt).toEqual([0, 5, 15, 35, 75, 135])
    })

    it('starts the wait at 5 minutes again once that kind gets a JSON answer', async () => {
        vi.stubGlobal('fetch', vi.fn(refusing()))
        const start = Date.now()
        await fetchLoggedIn(url)
        vi.setSystemTime(start + 5 * 60 * 1000)
        // A second double block in a row, which a 10-minute wait follows
        await fetchLoggedIn(url)
        fetch.mockImplementation(async () => json(200, {}))
        await fetchLoggedIn(url)
        fetch.mockImplementation(refusing())
        await fetchLoggedIn(url)
        vi.setSystemTime(start + 10 * 60 * 1000)
        expect(await fetchLoggedIn(url)).toMatchObject({ retried: true })
    })

    // A challenge answers 200, and the request that solves it is the same kind:
    // clearing the wait on it would retry that request every check
    it("keeps the wait through a 200 page that isn't JSON, such as me.json's challenge", async () => {
        vi.stubGlobal('fetch', vi.fn(refusing()))
        await fetchLoggedIn(url)
        fetch.mockImplementation(async () => res(200, '<html>challenge</html>', 'text/html'))
        expect(await fetchLoggedIn(url)).toMatchObject({ blockPage: false, retried: false })
        fetch.mockImplementation(refusing())
        expect(await fetchLoggedIn(url)).toMatchObject({ blockPage: true, retried: false })
    })

    // The user's listing and the bridge's profile reads are one kind of request
    const listing = ['https://www.reddit.com/user/me.json?limit=100', UNCACHED_MODES]
    const profile = ['https://www.reddit.com/user/bob.json', LOGGED_IN_CACHE_MODES]
    it.each([
        ["the user's listing", "the bridge's profile read", listing, profile],
        ["the bridge's profile read", "the user's listing", profile, listing],
    ])('in %s still lets %s try its other mode', async (_, __, [refusedUrl, refusedModes], [otherUrl, otherModes]) => {
        // Both lists have no-cache, which this learns
        vi.stubGlobal('fetch', vi.fn(refusing(refusedModes[0])))
        await fetchLoggedIn(refusedUrl, { modes: refusedModes })
        // Then only the mode the other list alone has gets through
        fetch.mockImplementation(passingOnly(otherModes[0]))
        expect(await fetchLoggedIn(refusedUrl, { modes: refusedModes })).toMatchObject({ retried: true })
        expect(await fetchLoggedIn(otherUrl, { modes: otherModes })).toMatchObject({ blockPage: false })
        expect(modesSent()).toEqual([
            refusedModes[0],
            'no-cache',
            'no-cache',
            refusedModes[0],
            'no-cache',
            otherModes[0],
        ])
    })
})

// The tests above have no session storage, as on Chrome 101 and Firefox's background page
describe('a worker that stops and starts again, where the browser has session storage', () => {
    let session
    beforeEach(() => {
        session = {}
        browserMock.storage.session = makeStorageArea(() => session)
    })
    afterEach(() => {
        delete browserMock.storage.session
    })

    // The module as a new worker loads it, over the same session storage
    const restarted = async () => {
        vi.resetModules()
        const polyfill = await import('../mocks/webextension-polyfill.js')
        polyfill.default.storage.session = polyfill.makeStorageArea(() => session)
        return import('../../src/src/logged-in-fetch')
    }

    it('starts in the mode the last one learned', async () => {
        vi.stubGlobal('fetch', vi.fn(refusing('default')))
        await fetchJsonLoggedIn(url)
        const after = await restarted()
        expect(await after.fetchJsonLoggedIn(url)).toMatchObject({ ok: true })
        expect(modesSent()).toEqual(['default', 'no-cache', 'no-cache'])
    })

    it('skips the retry while both modes are known to be blocked', async () => {
        vi.stubGlobal('fetch', vi.fn(refusing()))
        expect(await fetchJsonLoggedIn(url)).toMatchObject({ blocked: true, refused: true })
        const after = await restarted()
        expect(await after.fetchJsonLoggedIn(url)).toMatchObject({ blocked: true, refused: false })
        expect(fetch).toHaveBeenCalledTimes(3)
    })

    it('takes the retry again once that kind got through before it stopped', async () => {
        vi.stubGlobal('fetch', vi.fn(refusing()))
        await fetchJsonLoggedIn(url)
        fetch.mockImplementation(async () => json(200, {}))
        await fetchJsonLoggedIn(url)
        fetch.mockImplementation(refusing('default'))
        const after = await restarted()
        expect(await after.fetchJsonLoggedIn(url)).toMatchObject({ ok: true })
        expect(modesSent()).toEqual(['default', 'no-cache', 'default', 'default', 'no-cache'])
    })

    it('takes the retry again once the clock is put back, though both modes were refused just before', async () => {
        vi.stubGlobal('fetch', vi.fn(refusing()))
        await fetchJsonLoggedIn(url)
        vi.setSystemTime(Date.now() - 3600 * 1000)
        const after = await restarted()
        expect(await after.fetchJsonLoggedIn(url)).toMatchObject({ blocked: true, refused: true })
        expect(fetch).toHaveBeenCalledTimes(4)
    })

    // A page's reads go out with the page's own headers
    it("doesn't take in what an extension page's reads learned", async () => {
        vi.stubGlobal('fetch', vi.fn(refusing()))
        vi.stubGlobal('window', globalThis)
        await fetchJsonLoggedIn(url)
        expect(session).toEqual({})
        vi.stubGlobal('window', undefined)
        const after = await restarted()
        expect(await after.fetchJsonLoggedIn(url)).toMatchObject({ blocked: true, refused: true })
        expect(fetch).toHaveBeenCalledTimes(4)
    })
})
