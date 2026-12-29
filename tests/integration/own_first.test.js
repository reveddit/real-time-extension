// Your own posts and comments first (the plan's section of that name): after
// a 429, the reads the personal archive makes on its own wait an hour from it
// and for a monitoring cycle begun after it that reads through to its end
// with no 429, two hours at most, so the person's own posts and comments are
// read first; and a 429 one of those reads met halves their hourly caps until
// a day passes with no 429. Here the gate itself (request-gates.ts),
// monitoring's note of a cycle read through, and the halving. Which reads ask
// the gate, and which don't, is rule_own_first.test.js's.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage, __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { json, res } from '../mocks/responses.js'
import { cookie, fill, cookiesApi } from '../mocks/cookies.js'
import { getDiagEntries } from '../mocks/diag-entries.js'
import { clearDiagLog } from '../../src/src/diaglog'
import { checkForChanges } from '../../src/src/monitoring'
import { recordRateLimitHit, CLEAN_CYCLE_KEY } from '../../src/src/storage'
import {
    extraCap,
    extraReadsWait,
    extrasHalved,
    noteCycleDone,
    noteRateLimited,
    flagIfRateLimited,
} from '../../src/src/request-gates'
import { VIEWER_CONNECT_KEY } from '../../src/src/viewer'
import { commentsPage, emptyStatePage, thingIdEl } from '../mocks/public-profile.js'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const NOW = Date.UTC(2026, 11, 6, 12)

const SYNC = {
    options: { removal_status: { track: true }, lock_status: { track: true } },
    user_subscriptions: {},
    other_subscriptions: {},
}

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    __resetStorage(SYNC, {})
    await clearDiagLog()
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
})

// A 429 at the time given, met by an extra read or not
const hitAt = async (at, extra = false) => {
    vi.setSystemTime(at)
    await recordRateLimitHit(extra)
}
const at = time => vi.setSystemTime(time)
// Its backoff run out and cleared, as the first lookup after it clears it
const backoffCleared = () => {
    __getLocalStorage().rate_limit_until = 0
    __getLocalStorage().rate_limit_level = 0
}

describe('extra reads after a 429', () => {
    it('go with no 429 ever', async () => {
        expect(await extraReadsWait()).toBe(false)
    })

    // After a 429 at NOW: when the gate is asked, and when a monitoring cycle
    // that read through to its end with no 429 began, if one did
    it.each([
        ['while its backoff runs', MINUTE, undefined, true],
        ['after its backoff, within the hour', 30 * MINUTE, undefined, true],
        ['within the hour, a cycle read through since', 59 * MINUTE, 10 * MINUTE, true],
        ['an hour on, with no cycle since', HOUR, undefined, true],
        ['an hour on, the last cycle read through having begun before the 429', HOUR, -MINUTE, true],
        ['an hour on, the last cycle read through having begun as the 429 came', HOUR, 0, true],
        ['an hour on, a cycle read through since', HOUR, 10 * MINUTE, false],
        ['an hour on, a cycle read through since that began after the hour', 90 * MINUTE, 70 * MINUTE, false],
        ['just short of two hours, with no cycle since', 2 * HOUR - 1, undefined, true],
        ['two hours on, with no cycle since', 2 * HOUR, undefined, false],
    ])('%s: wait %s', async (_, after, cycle, waits) => {
        await hitAt(NOW)
        if (cycle !== undefined) __getLocalStorage()[CLEAN_CYCLE_KEY] = NOW + cycle
        at(NOW + after)
        expect(await extraReadsWait()).toBe(waits)
    })

    it('wait from the last 429, a cycle read through between two not counting', async () => {
        await hitAt(NOW)
        __getLocalStorage()[CLEAN_CYCLE_KEY] = NOW + 10 * MINUTE
        await hitAt(NOW + 50 * MINUTE)
        at(NOW + 2 * HOUR)
        expect(await extraReadsWait()).toBe(true)
        at(NOW + 50 * MINUTE + 2 * HOUR)
        expect(await extraReadsWait()).toBe(false)
    })

    it('wait no longer than its backoff for a 429 dated ahead of now, by a clock since put right', async () => {
        await hitAt(NOW + MINUTE)
        at(NOW)
        expect(await extraReadsWait()).toBe(true)
        backoffCleared()
        expect(await extraReadsWait()).toBe(false)
        // Further ahead than any backoff lasts, its own is over (storage.ts)
        await hitAt(NOW + DAY)
        at(NOW)
        expect(await extraReadsWait()).toBe(false)
    })
})

describe("the extras' hourly caps", () => {
    const caps = async () => [await extraCap(10), await extraCap(6)]

    it('stay whole with no 429, and after one monitoring met', async () => {
        expect(await caps()).toEqual([10, 6])
        await hitAt(NOW)
        expect(await extrasHalved()).toBe(false)
        expect(await caps()).toEqual([10, 6])
    })

    it('halve after a 429 an extra read met, until a day passes with no 429', async () => {
        await hitAt(NOW, true)
        expect(await caps()).toEqual([5, 3])
        at(NOW + DAY - 1)
        expect(await extrasHalved()).toBe(true)
        at(NOW + DAY)
        expect(await extrasHalved()).toBe(false)
        expect(await caps()).toEqual([10, 6])
    })

    it('stay halved through a 429 within the day, one monitoring met too, until a day after the last', async () => {
        await hitAt(NOW, true)
        await hitAt(NOW + 20 * HOUR)
        at(NOW + 20 * HOUR + DAY - 1)
        expect(await extrasHalved()).toBe(true)
        at(NOW + 20 * HOUR + DAY)
        expect(await extrasHalved()).toBe(false)
    })

    it("aren't halved again by a 429 monitoring met after a day with none", async () => {
        await hitAt(NOW, true)
        await hitAt(NOW + DAY + HOUR)
        expect(await extrasHalved()).toBe(false)
        expect(__getLocalStorage()).not.toHaveProperty('rate_limit_extra_hit')
        // Nor by the next, within the day
        await hitAt(NOW + DAY + 2 * HOUR)
        expect(await extrasHalved()).toBe(false)
    })

    it('halve again for an extra read’s 429 after a day with none', async () => {
        await hitAt(NOW, true)
        await hitAt(NOW + 2 * DAY, true)
        expect(await extrasHalved()).toBe(true)
    })

    it('halve nothing for a 429 dated ahead of now, by a clock since put right', async () => {
        await hitAt(NOW + DAY, true)
        at(NOW)
        expect(await extrasHalved()).toBe(false)
    })

    it('halve for the 429 an extra read passes on, and for no other', async () => {
        const limited = new Error('www.reddit.com request failed: 429')
        expect(noteRateLimited(limited)).toBe(true)
        expect(await extrasHalved()).toBe(false)
        expect(noteRateLimited(limited, true)).toBe(true)
        expect(await extrasHalved()).toBe(true)
    })

    it('halve for nothing but a 429', async () => {
        flagIfRateLimited(new Error('www.reddit.com request failed: 403'), true)
        expect(noteRateLimited(new Error('www.reddit.com request failed: 500'), true)).toBe(false)
        expect(await extrasHalved()).toBe(false)
        expect(await extraReadsWait()).toBe(false)
    })
})

describe('a monitoring cycle read through', () => {
    const lines = async text => (await getDiagEntries()).filter(entry => entry.m.includes(text)).length
    const cycle = async () => {
        await checkForChanges()
        await vi.waitFor(async () => expect(await lines('checkForChanges:')).toBeGreaterThan(0))
    }
    const done = () => vi.waitFor(async () => expect(await lines('cycle done')).toBe(1))
    // Reddit's answers: who is signed in, and the user's own listing, empty
    let answers
    const answer = url =>
        url.includes('/api/me.json')
            ? answers.me()
            : url.includes('/user/me.json')
              ? answers.listing()
              : (answers.page?.(url) ?? res(500, ''))

    beforeEach(() => {
        fill([cookie('reddit_session', 'S1')])
        browserMock.cookies = cookiesApi
        answers = {
            me: () => json(200, { data: { name: 'alice' } }),
            listing: () => json(200, { kind: 'Listing', data: { children: [], after: null } }),
        }
        vi.stubGlobal('fetch', async url => answer(String(url)))
    })
    afterEach(() => {
        delete browserMock.cookies
        fill([])
    })

    it('keeps when it began once it has read the user’s own listing and reached "cycle done"', async () => {
        await cycle()
        await done()
        expect(__getLocalStorage()[CLEAN_CYCLE_KEY]).toBe(NOW)
    })

    it('lets extra reads go an hour after the 429, from local storage', async () => {
        await hitAt(NOW)
        backoffCleared()
        at(NOW + 10 * MINUTE)
        await cycle()
        await done()
        expect(__getLocalStorage()[CLEAN_CYCLE_KEY]).toBe(NOW + 10 * MINUTE)
        at(NOW + HOUR - 1)
        expect(await extraReadsWait()).toBe(true)
        at(NOW + HOUR)
        expect(await extraReadsWait()).toBe(false)
    })

    it('keeps nothing for a cycle with no one signed in, so extra reads wait the two hours', async () => {
        fill([])
        await cycle()
        await done()
        expect(__getLocalStorage()).not.toHaveProperty(CLEAN_CYCLE_KEY)
    })

    it('keeps nothing for a cycle skipped while the backoff runs', async () => {
        await hitAt(NOW)
        await cycle()
        expect(await lines('skipping, rate-limit backoff')).toBe(1)
        expect(__getLocalStorage()).not.toHaveProperty(CLEAN_CYCLE_KEY)
    })

    it('keeps nothing for a cycle skipped while a second account signs in', async () => {
        __getLocalStorage()[VIEWER_CONNECT_KEY] = { started: NOW, main: [] }
        await cycle()
        expect(await lines('skipping, a second account is signing in')).toBe(1)
        expect(__getLocalStorage()).not.toHaveProperty(CLEAN_CYCLE_KEY)
    })

    it('keeps nothing for a cycle whose login check met a 429, which reads nothing of the user’s', async () => {
        answers.me = () => res(429, '')
        await cycle()
        await done()
        expect(__getLocalStorage()).not.toHaveProperty(CLEAN_CYCLE_KEY)
    })

    // A comment of the person's, or someone else's, as their listing gives it
    const listingOf = author =>
        json(200, {
            kind: 'Listing',
            data: {
                children: [
                    {
                        kind: 't1',
                        data: {
                            name: 't1_mine',
                            id: 'mine',
                            author,
                            body: 'Words',
                            created_utc: NOW / 1000 - 3600,
                            link_id: 't3_post',
                            subreddit: 'pics',
                            permalink: '/r/pics/comments/post/_/mine/',
                        },
                    },
                ],
                after: null,
            },
        })

    it('keeps nothing for a cycle whose listing isn’t the user’s', async () => {
        answers.listing = () => listingOf('someoneelse')
        await cycle()
        await done()
        expect(__getLocalStorage()).not.toHaveProperty(CLEAN_CYCLE_KEY)
    })

    it('keeps a cycle whose login check went unanswered, its listing read under the remembered name being theirs', async () => {
        __getLocalStorage().last_logged_in_user = 'alice'
        answers.me = () => res(500, '')
        answers.listing = () => listingOf('alice')
        // Their public view lists the comment
        const html = body => res(200, body, 'text/html; charset=utf-8')
        answers.page = url =>
            url.includes('/user/alice/comments/')
                ? html(commentsPage('') + thingIdEl('t1_mine'))
                : url.includes('/user/alice/submitted/')
                  ? html(emptyStatePage('posts').replace('testuser', 'alice'))
                  : undefined
        await cycle()
        await done()
        expect(await lines('grace mode')).toBe(1)
        expect(__getLocalStorage()[CLEAN_CYCLE_KEY]).toBe(NOW)
    })

    it('keeps nothing for such a cycle whose listing came back empty, which says nothing under the remembered name', async () => {
        __getLocalStorage().last_logged_in_user = 'alice'
        answers.me = () => res(500, '')
        await cycle()
        await done()
        expect(await lines('grace mode')).toBe(1)
        expect(__getLocalStorage()).not.toHaveProperty(CLEAN_CYCLE_KEY)
    })

    it('keeps nothing for a cycle whose read of the user’s listing met a 429', async () => {
        answers.listing = () => res(429, '')
        await cycle()
        await vi.waitFor(async () => expect(__getLocalStorage().rate_limit_last_hit).toBeGreaterThanOrEqual(NOW))
        await vi.waitFor(async () => expect(await lines('checkForChanges:')).toBeGreaterThan(1))
        expect(__getLocalStorage()).not.toHaveProperty(CLEAN_CYCLE_KEY)
    })

    it('keeps nothing for a cycle during which another read met a 429', async () => {
        // Another read's 429 comes as the user's listing is read, and the
        // cycle ends after it
        answers.listing = () => {
            __getLocalStorage().rate_limit_last_hit = NOW + MINUTE
            at(NOW + 2 * MINUTE)
            return json(200, { kind: 'Listing', data: { children: [], after: null } })
        }
        await cycle()
        await done()
        expect(__getLocalStorage()).not.toHaveProperty(CLEAN_CYCLE_KEY)
    })

    it('is kept only when it began after the last 429, one it met or any other’s', async () => {
        await hitAt(NOW + MINUTE, true)
        await noteCycleDone(NOW)
        expect(__getLocalStorage()).not.toHaveProperty(CLEAN_CYCLE_KEY)
        await noteCycleDone(NOW + MINUTE)
        expect(__getLocalStorage()).not.toHaveProperty(CLEAN_CYCLE_KEY)
        await noteCycleDone(NOW + 2 * MINUTE)
        expect(__getLocalStorage()[CLEAN_CYCLE_KEY]).toBe(NOW + 2 * MINUTE)
    })

    it('keeps nothing for a cycle whose 429 is still being written as it ends', async () => {
        // The way flagIfRateLimited calls it: not awaited
        recordRateLimitHit()
        await noteCycleDone(NOW)
        expect(__getLocalStorage()).not.toHaveProperty(CLEAN_CYCLE_KEY)
    })
})
