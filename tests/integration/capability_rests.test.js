// Rests after Reddit refuses a method: they escalate with each refusal in a row.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect } from 'vitest'
import { __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { CAPABILITY_REST_KEY } from '../../src/src/news'
import {
    CAPABILITY_MAX_REST_MS,
    CAPABILITY_FIRST_REST_MS,
    capabilityRestMs,
    dropRetiredRests,
    isCapabilityResting,
    noteCapabilityRefused,
    noteCapabilityWorked,
    OWN_JSON_FIRST_REST_MS,
    postponeCapabilityRest,
    forgetCapabilityRest,
} from '../../src/src/request-gates'
import { usePublicLookupHooks } from '../mocks/public-profile.js'

usePublicLookupHooks()

// Methods reddit refuses outright rest longer with each refusal in a row, up to
// a week, and are tried again after every rest: none is given up for good.
describe('the escalating rest after a refusal', () => {
    it('doubles from 6 hours to a weekly cap', () => {
        const hours = [1, 2, 3, 4, 5, 6, 7, 20].map(n => capabilityRestMs(n) / 3600000)
        expect(hours).toEqual([6, 12, 24, 48, 96, 168, 168, 168])
        expect(capabilityRestMs(1)).toBe(CAPABILITY_FIRST_REST_MS)
    })

    it('escalates only on tries the rest allowed, and one success ends it', async () => {
        await noteCapabilityRefused('api_info', 'block page')
        expect(await isCapabilityResting('api_info')).toBe(true)
        // a refusal while resting (a path that ignores the rest) adds nothing
        await noteCapabilityRefused('api_info', 'block page')
        expect(__getLocalStorage()[CAPABILITY_REST_KEY].api_info.refusals).toBe(1)
        // the rest runs out, the next try is refused: twice as long
        __getLocalStorage()[CAPABILITY_REST_KEY].api_info.until = Date.now() - 1000
        expect(await isCapabilityResting('api_info')).toBe(false)
        await noteCapabilityRefused('api_info', 'block page')
        const rest = __getLocalStorage()[CAPABILITY_REST_KEY].api_info
        expect(rest.refusals).toBe(2)
        expect(rest.until - Date.now()).toBeGreaterThan(2 * CAPABILITY_FIRST_REST_MS - 5000)
        await noteCapabilityWorked('api_info')
        expect(__getLocalStorage()[CAPABILITY_REST_KEY].api_info).toBeUndefined()
        expect(await isCapabilityResting('api_info')).toBe(false)
    })

    it('after the clock was set back, a refusal starts a new rest instead of finding the old one running', async () => {
        __getLocalStorage()[CAPABILITY_REST_KEY] = {
            api_info: { refusals: 6, until: Date.now() + CAPABILITY_MAX_REST_MS + 24 * 3600 * 1000, since: 1 },
        }
        expect(await isCapabilityResting('api_info')).toBe(false)
        await noteCapabilityRefused('api_info', 'block page')
        expect(await isCapabilityResting('api_info')).toBe(true)
        expect(__getLocalStorage()[CAPABILITY_REST_KEY].api_info.refusals).toBe(7)
    })

    it('a rest of a method this version no longer has is dropped, and the others stay', async () => {
        const rest = { refusals: 1, until: Date.now() + 3600 * 1000, since: 1 }
        __getLocalStorage()[CAPABILITY_REST_KEY] = {
            legacy: rest,
            legacy_info: rest,
            oauth: rest,
            api_info: rest,
            thread_json: rest,
        }
        await dropRetiredRests()
        expect(Object.keys(__getLocalStorage()[CAPABILITY_REST_KEY])).toEqual(['api_info', 'thread_json'])
    })

    it("keeps the own list's rest and the second account's, which this version has", async () => {
        const rest = { refusals: 1, until: Date.now() + 3600 * 1000, since: 1 }
        __getLocalStorage()[CAPABILITY_REST_KEY] = { legacy: rest, own_json: rest, viewer_json: rest }
        await dropRetiredRests()
        expect(Object.keys(__getLocalStorage()[CAPABILITY_REST_KEY])).toEqual(['own_json', 'viewer_json'])
    })
})

// The second account's JSON, whose profile pages stand in for it while it
// rests (viewer-lookup.ts, step 8): tried again as the own list's is
describe("the second account's rest", () => {
    it('doubles from 15 minutes, as the own list rest does', () => {
        const minutes = [1, 2, 3, 20].map(n => capabilityRestMs(n, 'viewer_json') / 60000)
        expect(minutes).toEqual([15, 30, 60, 7 * 24 * 60])
    })

    it('goes with no line when another second account connects, as nothing was tried', async () => {
        const rest = { refusals: 2, until: Date.now() + 3600 * 1000, since: 1 }
        __getLocalStorage()[CAPABILITY_REST_KEY] = { viewer_json: rest, api_info: rest }
        await forgetCapabilityRest('viewer_json')
        expect(__getLocalStorage()[CAPABILITY_REST_KEY]).toEqual({ api_info: rest })
        await forgetCapabilityRest('viewer_json')
        expect(__getLocalStorage()[CAPABILITY_REST_KEY]).toEqual({ api_info: rest })
    })
})

// What the bridge asks for reveddit.com, with web pages standing in for its JSON
// meanwhile (bridge-pages.ts): someone is there to be answered, so a try is never
// long in coming
describe('the rests of what reveddit.com asks', () => {
    it('double from 15 minutes, to 6 hours for the JSON and one hour for the pages', () => {
        const minutes = name => [1, 2, 3, 4, 5, 6, 20].map(n => capabilityRestMs(n, name) / 60000)
        for (const name of ['bridge_lists', 'bridge_abouts', 'bridge_threads', 'bridge_subreddits']) {
            expect(minutes(name), name).toEqual([15, 30, 60, 120, 240, 360, 360])
        }
        expect(minutes('bridge_pages')).toEqual([15, 30, 60, 60, 60, 60, 60])
    })

    it('are kept over an update', async () => {
        const rest = { refusals: 1, until: Date.now() + 3600 * 1000, since: 1 }
        __getLocalStorage()[CAPABILITY_REST_KEY] = { legacy: rest, bridge_lists: rest, bridge_pages: rest }
        await dropRetiredRests()
        expect(Object.keys(__getLocalStorage()[CAPABILITY_REST_KEY])).toEqual(['bridge_lists', 'bridge_pages'])
    })
})

// The person's own list as JSON, which their profile pages stand in for while
// it rests (own-pages.ts): tried again after 15 minutes, not 6 hours, then
// twice as long each time (the owner, 12-19)
describe("the own list's rest", () => {
    it('doubles from 15 minutes to the same weekly cap', () => {
        const minutes = [1, 2, 3, 4, 5, 10, 20].map(n => capabilityRestMs(n, 'own_json') / 60000)
        expect(minutes).toEqual([15, 30, 60, 120, 240, 7680, 7 * 24 * 60])
        expect(capabilityRestMs(1, 'own_json')).toBe(OWN_JSON_FIRST_REST_MS)
        // The others keep theirs
        expect(capabilityRestMs(1, 'api_info')).toBe(CAPABILITY_FIRST_REST_MS)
    })

    it('starts at 15 minutes on a refusal, and says so in minutes', async () => {
        await noteCapabilityRefused('own_json', '403')
        const rest = __getLocalStorage()[CAPABILITY_REST_KEY].own_json
        expect(rest.refusals).toBe(1)
        expect(rest.until - Date.now()).toBeGreaterThan(OWN_JSON_FIRST_REST_MS - 5000)
        expect(rest.until - Date.now()).toBeLessThanOrEqual(OWN_JSON_FIRST_REST_MS)
    })

    it('a try that says nothing puts the next one off, with no refusal added, and only where a rest is kept', async () => {
        await postponeCapabilityRest('own_json', 30 * 60 * 1000)
        expect(__getLocalStorage()[CAPABILITY_REST_KEY]).toBeUndefined()
        const since = Date.now() - 3600 * 1000
        __getLocalStorage()[CAPABILITY_REST_KEY] = { own_json: { refusals: 3, until: Date.now() - 1000, since } }
        await postponeCapabilityRest('own_json', 30 * 60 * 1000)
        const rest = __getLocalStorage()[CAPABILITY_REST_KEY].own_json
        expect(rest).toEqual({ refusals: 3, until: expect.any(Number), since })
        expect(rest.until - Date.now()).toBeGreaterThan(30 * 60 * 1000 - 5000)
        expect(await isCapabilityResting('own_json')).toBe(true)
    })
})
