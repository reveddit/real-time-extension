// Absent-item verification hardening (issue #14), in page-verify.ts: unknown
// verdicts are cached briefly and paced instead of re-fetched every cycle,
// unreadable pages log a page fingerprint, and a persistently dead channel
// raises the absent_verify_unavailable badge.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, vi } from 'vitest'
import { __resetStorage, __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { countSilence, isGone, verifyFeedAbsentItems } from '../../src/src/page-verify'
import { ABSENT_VERIFY_UNAVAILABLE } from '../../src/src/lookup-status'
import { SHELL_HTML, livePage, useFetcherHooks } from '../mocks/www-fetch-hooks.js'
import { commentsPage, commentEl } from '../mocks/public-profile.js'

useFetcherHooks()

const CACHE_KEY = 'www_absent_item_verdicts'
const FAILURES_KEY = 'absent_verify_consecutive_failures'

const meta = ids => Object.fromEntries(ids.map(id => [id, { permalink: `/r/sub/comments/abc/comment/${id}/` }]))
// The comment's own thread, without the comment
const removedPage = id => commentsPage(commentEl('t1_other', 'someone'), id)

describe('verifyFeedAbsentItems unknown caching', () => {
    it('caches an unknown verdict and paces the retry instead of re-fetching next cycle', async () => {
        const fetchHtml = vi.fn(async () => SHELL_HTML)
        const first = await verifyFeedAbsentItems(['t1_a'], meta(['t1_a']), fetchHtml)
        expect(first).toEqual({})
        // svc partial + full page, both unreadable
        expect(fetchHtml).toHaveBeenCalledTimes(2)
        expect(__getLocalStorage()[CACHE_KEY].t1_a.v).toBe('unknown')

        const fetchHtml2 = vi.fn(async () => SHELL_HTML)
        const second = await verifyFeedAbsentItems(['t1_a'], meta(['t1_a']), fetchHtml2)
        expect(second).toEqual({})
        expect(fetchHtml2).not.toHaveBeenCalled()
    })

    it('re-fetches once the unknown TTL has expired', async () => {
        __getLocalStorage()[CACHE_KEY] = { t1_a: { v: 'unknown', t: Date.now() - 31 * 60 * 1000 } }
        const fetchHtml = vi.fn(async () => SHELL_HTML)
        await verifyFeedAbsentItems(['t1_a'], meta(['t1_a']), fetchHtml)
        expect(fetchHtml).toHaveBeenCalledTimes(2)
    })

    it('still returns cached definitive verdicts without fetching', async () => {
        __getLocalStorage()[CACHE_KEY] = { t1_a: { v: 'live', t: Date.now() } }
        const fetchHtml = vi.fn(async () => SHELL_HTML)
        const verdicts = await verifyFeedAbsentItems(['t1_a'], meta(['t1_a']), fetchHtml)
        expect(verdicts).toEqual({ t1_a: 'live' })
        expect(fetchHtml).not.toHaveBeenCalled()
    })
})

describe('unreadable-page diagnostics', () => {
    it('logs a page fingerprint when a fetched page yields unknown', async () => {
        const spy = vi.spyOn(console, 'log')
        await verifyFeedAbsentItems(['t1_a'], meta(['t1_a']), async () => SHELL_HTML)
        const call = spy.mock.calls.find(c => String(c[0]).includes('page unreadable (no solvable challenge)'))
        expect(call).toBeTruthy()
        expect(String(call[1])).toContain(`bytes=${SHELL_HTML.length}`)
        expect(String(call[1])).toContain('challenge=0')
        expect(String(call[1])).toContain('scaffold=0')
        expect(String(call[1])).toContain('Reddit')
        // The svc partial attempt gets its own fingerprint line too
        expect(spy.mock.calls.some(c => String(c[0]).includes('svc partial unreadable'))).toBe(true)
    })

    it('logs a per-cycle pacing summary', async () => {
        const spy = vi.spyOn(console, 'log')
        __getLocalStorage()[CACHE_KEY] = { t1_b: { v: 'unknown', t: Date.now() } }
        await verifyFeedAbsentItems(['t1_a', 't1_b'], meta(['t1_a', 't1_b']), async () => SHELL_HTML)
        const line = spy.mock.calls.find(c => String(c[0]).includes('absent verify:'))
        expect(line).toBeTruthy()
        expect(String(line[0])).toContain('1 fetched')
        expect(String(line[0])).toContain('1 paced')
        expect(String(line[0])).toContain('0 resolved')
    })

    // Such as a comment behind Reddit's over-18 page: read hours apart, and never warned of
    it('counts the gated ones in it too, kept and just read, naming none, with no line at the checks between', async () => {
        const spy = vi.spyOn(console, 'log')
        const lines = () => spy.mock.calls.map(c => String(c[0])).filter(line => line.includes('absent verify:'))
        const ids = ['t1_a', 't1_b', 't1_c']
        const now = Date.now()
        __getLocalStorage()[CACHE_KEY] = { t1_a: { v: 'unknown', t: now, h: 2 }, t1_c: { v: 'unknown', t: now } }
        const metas = meta(ids)
        Object.assign(metas.t1_b, { class_unknown: true, nsfw_community: true })
        await verifyFeedAbsentItems(ids, metas, async () => SHELL_HTML)
        expect(lines()).toEqual([
            "[reveddit] absent verify: 1 fetched, 1 paced (recent unknown), 2 gated (their pages can't say), 0 resolved this cycle",
        ])
        await verifyFeedAbsentItems(['t1_a', 't1_b'], metas, async () => SHELL_HTML)
        expect(lines()).toHaveLength(1)
    })
})

describe('svc partial-first verification', () => {
    it('resolves via the svc partial without fetching the full page', async () => {
        const fetchHtml = vi.fn(async url => {
            if (url.includes('/svc/shreddit/comments/')) return livePage('t1_a')
            throw new Error(`unexpected full-page fetch: ${url}`)
        })
        const verdicts = await verifyFeedAbsentItems(['t1_a'], meta(['t1_a']), fetchHtml)
        expect(verdicts).toEqual({ t1_a: 'live' })
        expect(fetchHtml).toHaveBeenCalledTimes(1)
        expect(fetchHtml.mock.calls[0][0]).toContain('/svc/shreddit/comments/r/sub/abc/a?render-mode=partial')
    })

    it('falls back to the full page when the partial is unreadable', async () => {
        const fetchHtml = vi.fn(async url => (url.includes('/svc/') ? SHELL_HTML : livePage('t1_a')))
        const verdicts = await verifyFeedAbsentItems(['t1_a'], meta(['t1_a']), fetchHtml)
        expect(verdicts).toEqual({ t1_a: 'live' })
        expect(fetchHtml).toHaveBeenCalledTimes(2)
        expect(fetchHtml.mock.calls[0][0]).toContain('/svc/')
        expect(fetchHtml.mock.calls[1][0]).not.toContain('/svc/')
    })

    it('a 429 on the partial flags the shared rate limit even when the page fallback succeeds', async () => {
        const fetchHtml = vi.fn(async url => {
            if (url.includes('/svc/')) throw new Error('www.reddit.com request failed: 429')
            return livePage('t1_a')
        })
        const verdicts = await verifyFeedAbsentItems(['t1_a'], meta(['t1_a']), fetchHtml)
        expect(verdicts).toEqual({ t1_a: 'live' })
        expect(__getLocalStorage().rate_limit_until).toBeGreaterThan(Date.now())
    })

    it('a 429 on the partial ends the checks after that item, with one hit in the backoff', async () => {
        const ids = ['t1_a', 't1_b', 't1_c', 't1_d']
        const fetchHtml = vi.fn(async url => {
            if (url.includes('/svc/')) throw new Error('www.reddit.com request failed: 429')
            return livePage('t1_a')
        })
        await verifyFeedAbsentItems(ids, meta(ids), fetchHtml)
        expect(fetchHtml).toHaveBeenCalledTimes(2)
        expect(__getLocalStorage().rate_limit_level).toBe(1)
    })

    it('a 429 on both the partial and the page is one hit, so the first wait stays at two minutes', async () => {
        const limited = vi.fn(async () => {
            throw new Error('www.reddit.com request failed: 429')
        })
        await verifyFeedAbsentItems(['t1_a'], meta(['t1_a']), limited)
        expect(limited).toHaveBeenCalledTimes(2)
        expect(__getLocalStorage().rate_limit_level).toBe(1)
        expect(__getLocalStorage().rate_limit_until).toBeLessThanOrEqual(Date.now() + 2 * 60 * 1000)
    })

    it('a 429 on the partial ends the checks when the page then fails some other way too', async () => {
        const ids = ['t1_a', 't1_b']
        const fetchHtml = vi.fn(async url => {
            throw new Error(`www.reddit.com request failed: ${url.includes('/svc/') ? 429 : 403}`)
        })
        await verifyFeedAbsentItems(ids, meta(ids), fetchHtml)
        expect(fetchHtml).toHaveBeenCalledTimes(2)
        expect(__getLocalStorage().rate_limit_level).toBe(1)
    })
})

describe('a comment missing from its own thread page', () => {
    it('reads as unknown under the remote valve, without any step before this one', async () => {
        __resetStorage(
            {},
            {
                news_cache: {
                    feed: { messages: [], options: { mechanisms: { absentUnverifiedIsUnknown: 'on' } } },
                    lastFetched: Date.now(),
                },
            },
        )
        const fetchHtml = vi.fn(async () => removedPage('t1_a'))
        expect(await verifyFeedAbsentItems(['t1_a'], meta(['t1_a']), fetchHtml)).toEqual({})
        expect(__getLocalStorage()[CACHE_KEY].t1_a.v).toBe('unknown')
    })
})

describe('a removal monitoring is counting', () => {
    // As monitoring marks an item whose removal it's counting and can still record
    const counting = ids => Object.fromEntries(ids.map(id => [id, { ...meta([id])[id], confirming: true }]))
    const cachedRemoved = ids => {
        __getLocalStorage()[CACHE_KEY] = Object.fromEntries(ids.map(id => [id, { v: 'removed', t: Date.now() }]))
    }
    const wall = async () => {
        throw new Error('www.reddit.com request failed: 403 (refused: background:no-store 403)')
    }

    it('is read again each cycle, so one read cannot fill the count', async () => {
        cachedRemoved(['t1_a'])
        const fetchHtml = vi.fn(async () => livePage('t1_a'))
        expect(await verifyFeedAbsentItems(['t1_a'], counting(['t1_a']), fetchHtml)).toEqual({ t1_a: 'live' })
        expect(fetchHtml).toHaveBeenCalledTimes(1)
    })

    it('so is a post its page showed held', async () => {
        __getLocalStorage()[CACHE_KEY] = { t3_p: { v: 'held', t: Date.now(), k: 2 } }
        const live = `<html><body><shreddit-post id="t3_p" author="alice" post-title="t"></shreddit-post></body></html>`
        const fetchHtml = vi.fn(async () => live)
        expect(await verifyFeedAbsentItems(['t3_p'], { t3_p: { confirming: true } }, fetchHtml)).toEqual({
            t3_p: 'live',
        })
    })

    it("a read that decides nothing is cached as unknown, so the removal isn't counted again, and the next read waits half an hour", async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        for (const undecided of [async () => SHELL_HTML, wall]) {
            cachedRemoved(['t1_a'])
            expect(await verifyFeedAbsentItems(['t1_a'], counting(['t1_a']), undecided)).toEqual({})
            expect(__getLocalStorage()[CACHE_KEY].t1_a.v).toBe('unknown')
            const next = vi.fn(async () => removedPage('t1_a'))
            // Nor once monitoring has stopped counting it
            expect(await verifyFeedAbsentItems(['t1_a'], meta(['t1_a']), next)).toEqual({})
            vi.setSystemTime(Date.now() + 30 * 60 * 1000 - 1)
            expect(await verifyFeedAbsentItems(['t1_a'], counting(['t1_a']), next)).toEqual({})
            expect(next).not.toHaveBeenCalled()
            vi.setSystemTime(Date.now() + 1)
            expect(await verifyFeedAbsentItems(['t1_a'], counting(['t1_a']), next)).toEqual({ t1_a: 'removed' })
            expect(next).toHaveBeenCalledTimes(1)
        }
    })

    it("is reused when monitoring isn't counting it: recorded already, or one it can't record", async () => {
        cachedRemoved(['t1_a'])
        const fetchHtml = vi.fn(async () => livePage('t1_a'))
        expect(await verifyFeedAbsentItems(['t1_a'], meta(['t1_a']), fetchHtml)).toEqual({ t1_a: 'removed' })
        expect(fetchHtml).not.toHaveBeenCalled()
    })

    it('stays inside the cycle budget, and the items behind get their first reads in order', async () => {
        const pause = vi.spyOn(globalThis, 'setTimeout').mockImplementation(fn => {
            fn()
            return 0
        })
        try {
            const ids = Array.from({ length: 22 }, (_, i) => `t1_c${i}`)
            const counted = ids.slice(0, 20)
            cachedRemoved(counted)
            const read = []
            const fetchHtml = vi.fn(async url => {
                const id = `t1_${url.match(/\/(c\d+)\?/)[1]}`
                read.push(id)
                return removedPage(id)
            })
            await verifyFeedAbsentItems(ids, { ...meta(ids), ...counting(counted) }, fetchHtml)
            expect(read).toEqual(counted)
            // Recorded by then, so their cached verdicts stand
            read.length = 0
            await verifyFeedAbsentItems(ids, meta(ids), fetchHtml)
            expect(read).toEqual(ids.slice(20))
        } finally {
            pause.mockRestore()
        }
    })
})

// A second account's rest switches views and back, and the view that comes
// back may hold a 'live' from before a removal the other view recorded
describe('an item recorded removed, with a live cached before a rest', () => {
    const ago = minutes => Date.now() - minutes * 60 * 1000
    // As monitoring marks a removal it recorded at a time
    const recorded = (ids, at) =>
        Object.fromEntries(
            ids.map(id => [
                id,
                { ...meta([id])[id], known_removed: true, removal_recorded_utc: at && Math.floor(at / 1000) },
            ]),
        )
    const cached = (v, at = ago(50)) => {
        __getLocalStorage()[CACHE_KEY] = { t1_a: { v, t: at } }
    }
    // Checking in place of a second account whose rest began five minutes ago
    const verify = (at, fetchHtml, restBegan = ago(5)) =>
        verifyFeedAbsentItems(['t1_a'], recorded(['t1_a'], at), fetchHtml, undefined, restBegan)

    it('is read again when its removal was recorded since, and the new verdict is reused', async () => {
        cached('live')
        const fetchHtml = vi.fn(async () => removedPage('t1_a'))
        expect(await verify(ago(20), fetchHtml)).toEqual({ t1_a: 'removed' })
        expect(fetchHtml).toHaveBeenCalled()
        expect(__getLocalStorage()[CACHE_KEY].t1_a.v).toBe('removed')
        const again = vi.fn(async () => removedPage('t1_a'))
        expect(await verify(ago(20), again)).toEqual({ t1_a: 'removed' })
        expect(again).not.toHaveBeenCalled()
    })

    it.each([
        ['with no rest, as with no second account', ago(50), ago(20), 0],
        ['cached since the rest began', ago(2), ago(1), ago(5)],
        ['cached since its removal was recorded', ago(50), ago(60), ago(5)],
        ['while removals go untracked', ago(50), undefined, ago(5)],
        ['with its removal dated ahead of the clock', ago(50), ago(-60), ago(5)],
    ])('is reused %s', async (_, cachedAt, removedAt, restBegan) => {
        cached('live', cachedAt)
        const fetchHtml = vi.fn(async () => removedPage('t1_a'))
        expect(await verify(removedAt, fetchHtml, restBegan)).toEqual({ t1_a: 'live' })
        expect(fetchHtml).not.toHaveBeenCalled()
    })

    it('cached in the same second its removal was recorded, it counts as from before, and is read again', async () => {
        const second = Math.floor(ago(20) / 1000) * 1000
        cached('live', second + 500)
        const fetchHtml = vi.fn(async () => removedPage('t1_a'))
        expect(await verify(second + 700, fetchHtml)).toEqual({ t1_a: 'removed' })
        expect(fetchHtml).toHaveBeenCalled()
    })

    it('only a live: a removed from before is reused as ever', async () => {
        cached('removed')
        const fetchHtml = vi.fn(async () => livePage('t1_a'))
        expect(await verify(ago(20), fetchHtml)).toEqual({ t1_a: 'removed' })
        expect(fetchHtml).not.toHaveBeenCalled()
    })
})

describe('absent_verify_unavailable badge (F4)', () => {
    it('sets the badge after 5 consecutive fetching cycles that resolve nothing', async () => {
        for (let i = 1; i <= 5; i++) {
            const id = `t1_x${i}`
            await verifyFeedAbsentItems([id], meta([id]), async () => SHELL_HTML)
            expect(__getLocalStorage()[FAILURES_KEY]).toBe(i)
        }
        expect(__getLocalStorage().error_status).toBe(ABSENT_VERIFY_UNAVAILABLE)
    })

    it('any fresh definitive verdict resets the streak', async () => {
        __getLocalStorage()[FAILURES_KEY] = 4
        await verifyFeedAbsentItems(['t1_ok'], meta(['t1_ok']), async () => livePage('t1_ok'))
        expect(__getLocalStorage()[FAILURES_KEY]).toBeUndefined()
        expect(__getLocalStorage().error_status).toBeUndefined()
    })

    // One that's up but hidden on the profile answers all along, so an answer says
    // nothing of another whose page never does (silent_pages.test.js)
    const HOUR = 3600 * 1000
    it.each([
        ["another's page has said nothing at four reads in a row: it ends", { v: 'unknown', f: 4 }],
        ["another's page has said nothing at five: the warning comes at once", { v: 'unknown', f: 5 }, 5],
        ["another's has at five, and its removal was told: it ends", { v: 'unknown', f: 5 }, undefined, true],
        ["another's has for a day: it ends", { v: 'unknown', f: 9, sAgo: 24 }],
        ["Reddit puts a page in another's place: it ends", { v: 'unknown', h: 2 }],
        ['another answered: it ends', { v: 'live' }],
    ])('an answer, while %s', async (_, { sAgo = 3, ...other }, failures, told) => {
        const now = Date.now()
        __getLocalStorage()[FAILURES_KEY] = 1
        __getLocalStorage()[CACHE_KEY] = {
            t1_up: { v: 'live', t: now - 7 * HOUR },
            t1_other: { ...other, t: now, ...(other.f && { s: now - sAgo * HOUR }) },
        }
        const ids = ['t1_up', 't1_other']
        const items = {
            ...meta(ids),
            ...(told && { t1_other: { ...meta(['t1_other']).t1_other, known_removed: true } }),
        }
        expect(await verifyFeedAbsentItems(ids, items, async () => livePage('t1_up'))).toMatchObject({ t1_up: 'live' })
        expect(__getLocalStorage()[FAILURES_KEY]).toBe(failures)
        expect(__getLocalStorage().error_status).toBe(failures && ABSENT_VERIFY_UNAVAILABLE)
    })

    it.each([
        ['one that answered', { v: 'live' }, false, false],
        ['one whose read failed, or said nothing', { v: 'unknown' }, false, true],
        ['the same, of a comment no outside view has seen', { v: 'unknown' }, true, true],
        ['a page Reddit puts in its place', { v: 'unknown', h: 2 }, false, false],
        ['a blank load of a comment no outside view has seen', { v: 'unknown', q: 1 }, true, false],
        ['the second one of it', { v: 'unknown', q: 2, h: 1 }, true, false],
        ['a blank load of one a view has seen', { v: 'unknown', q: 1 }, false, true],
        ["a moderator's view", { v: 'unknown', m: 1 }, false, false],
    ])('which reads count as silent: %s', (_, entry, unseen, silent) => {
        const last = { v: 'unknown', t: 5 * HOUR, f: 5, s: 4 * HOUR }
        const answered = { t1_up: { v: 'live', t: 5 * HOUR } }
        expect(countSilence({ ...entry, t: 6 * HOUR }, last, unseen, answered)).toEqual(
            silent ? { f: 6, s: 4 * HOUR } : {},
        )
    })

    // Reddit refusing them all for a day isn't one page being gone
    it('the day a page is silent counts from its fifth such read, and from when the others last answered', () => {
        let entry = { v: 'live', t: 0 }
        const read = (t, answeredAt) => {
            const now = { v: 'unknown', t: t * HOUR }
            const cache = { t1_a: now, t1_up: { v: 'live', t: answeredAt * HOUR } }
            entry = { ...now, ...countSilence(now, entry, false, cache) }
            return [entry.f, entry.s / HOUR, isGone(entry)]
        }
        for (const t of [1, 2, 3, 4, 5]) expect(read(t, 0)).toEqual([t, t, false])
        expect(read(11, 0)).toEqual([6, 5, false])
        // None has for 7 hours before its last read
        expect(read(12, 0)).toEqual([7, 12, false])
        expect(read(37, 0)).toEqual([8, 37, false])
        // One has since
        expect(read(38, 38)).toEqual([9, 37, false])
        expect(read(60, 57)).toEqual([10, 37, false])
        expect(read(61, 57)).toEqual([11, 37, true])
    })

    it('a cycle whose items all have a kept answer ends the streak: the one that failed is no longer among them', async () => {
        __getLocalStorage()[FAILURES_KEY] = 5
        const failed = { v: 'unknown', t: Date.now(), f: 5, s: Date.now() }
        __getLocalStorage()[CACHE_KEY] = { t1_a: { v: 'live', t: Date.now() }, t1_b: failed }
        const verify = ids => verifyFeedAbsentItems(ids, meta(ids), async () => SHELL_HTML)
        expect(await verify(['t1_a', 't1_b'])).toEqual({ t1_a: 'live' })
        expect(__getLocalStorage()[FAILURES_KEY]).toBe(5)
        expect(await verify(['t1_a'])).toEqual({ t1_a: 'live' })
        expect(__getLocalStorage()[FAILURES_KEY]).toBeUndefined()
    })

    it('cycles that fetch nothing are neutral', async () => {
        __getLocalStorage()[FAILURES_KEY] = 4
        __getLocalStorage()[CACHE_KEY] = { t1_a: { v: 'unknown', t: Date.now() } }
        await verifyFeedAbsentItems(['t1_a'], meta(['t1_a']), async () => SHELL_HTML)
        expect(__getLocalStorage()[FAILURES_KEY]).toBe(4)
        expect(__getLocalStorage().error_status).toBeUndefined()
    })
})

describe('absent-item verification loop', () => {
    it('a 429 during absent-item verification ends the loop and enters the backoff; a 403 sets no warning', async () => {
        const ids = ['t1_a', 't1_b', 't1_c']
        const limited = vi.fn(async () => {
            throw new Error('www.reddit.com request failed: 429')
        })
        await verifyFeedAbsentItems(ids, meta(ids), limited)
        // the svc partial, then the full page, of the first item only
        expect(limited).toHaveBeenCalledTimes(2)
        expect(__getLocalStorage().error_status).toBe('rate_limited')

        __resetStorage()
        const blocked = vi.fn(async () => {
            throw new Error('www.reddit.com request failed: 403 (refused: background:no-store 403)')
        })
        await verifyFeedAbsentItems(ids, meta(ids), blocked)
        expect(blocked).toHaveBeenCalledTimes(6)
        expect(__getLocalStorage().error_status).toBeUndefined()
    })

    it('a check that failed outright (a wall on every route) is paced as unknown, not retried next cycle', async () => {
        const ids = ['t1_a', 't1_b']
        const blocked = vi.fn(async () => {
            throw new Error('www.reddit.com request failed: 403 (refused: background:no-store 403)')
        })
        expect(await verifyFeedAbsentItems(ids, meta(ids), blocked)).toEqual({})
        expect(blocked).toHaveBeenCalledTimes(4)
        expect(Object.fromEntries(Object.entries(__getLocalStorage()[CACHE_KEY]).map(([id, e]) => [id, e.v]))).toEqual({
            t1_a: 'unknown',
            t1_b: 'unknown',
        })
        const again = vi.fn(async () => SHELL_HTML)
        await verifyFeedAbsentItems(ids, meta(ids), again)
        expect(again).not.toHaveBeenCalled()
    })

    it('stops at the cycle budget: twenty items a cycle, ten after a recent 429, the rest left for the next cycle', async () => {
        const pause = vi.spyOn(globalThis, 'setTimeout').mockImplementation(fn => {
            fn()
            return 0
        })
        try {
            const ids = Array.from({ length: 22 }, (_, i) => `t1_c${i}`)
            const fetchHtml = vi.fn(async () => SHELL_HTML)
            await verifyFeedAbsentItems(ids, meta(ids), fetchHtml)
            // each unreadable item takes the svc partial and the full page
            expect(fetchHtml).toHaveBeenCalledTimes(40)
            expect(Object.keys(__getLocalStorage()[CACHE_KEY]).sort()).toEqual(ids.slice(0, 20).sort())

            __resetStorage({}, { rate_limit_last_hit: Date.now() - 1000 })
            const slower = vi.fn(async () => SHELL_HTML)
            await verifyFeedAbsentItems(ids, meta(ids), slower)
            expect(slower).toHaveBeenCalledTimes(20)
            expect(Object.keys(__getLocalStorage()[CACHE_KEY])).toHaveLength(10)
        } finally {
            pause.mockRestore()
        }
    })

    it('a cached verdict dated in the future (a clock set back) counts as expired', async () => {
        __getLocalStorage()[CACHE_KEY] = { t1_a: { v: 'live', t: Date.now() + 3600 * 1000 } }
        const fetchHtml = vi.fn(async () => livePage('t1_a'))
        await verifyFeedAbsentItems(['t1_a'], meta(['t1_a']), fetchHtml)
        expect(fetchHtml).toHaveBeenCalled()
    })
})
