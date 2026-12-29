// When an item's own page says nothing, beside others that answer. One such read
// is noise: with many items some page fails at most checks, and the warning that
// removals can't be confirmed then came and went all day. Five in a row are not
// (page-verify.ts isSilent), so the warning comes at the fifth, and goes once the
// page answers, or a day after, as the page is then gone for a reason of its own
// (isGone): Reddit says there's no such page, as in a community it banned, or the
// others' pages answer. One whose removal was told has nothing left to miss. Whole
// checks, read signed out and by a second account.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { answering, checkAt, commentOf, DAY, MIN, tearDown } from '../mocks/backup-checks.js'
import { quickReads, setUpTabs } from '../mocks/backup-tabs.js'
import { json, res } from '../mocks/responses.js'

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    quickReads()
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    tearDown()
})

const HOUR = 60 * MIN
const VIEWS = [
    ['signed out', { viewer: false, reads: 'public:item', warning: 'absent_verify_unavailable' }],
    ['by the second account', { viewer: true, reads: 'viewer:item', warning: 'viewer_verify_unavailable' }],
    ['through its JSON', { viewer: 'json', reads: 'viewer:json', warning: 'viewer_verify_unavailable' }],
]
const record = (created, p, s) => ({ t: 'words', o: 1, c: Math.floor(created / 1000), n: 0, r: 0, p, s })
// So many comments an hour apart in a community hidden on the profile, the
// newest X, each up on its own page, but X as own and shown say by the minute
const X = 't1_hx00'
const begin = async (view, count, { interval = 5, own = () => 'live', shown = () => false } = {}) => {
    const comments = T0 => [
        ...Array.from({ length: count }, (_, i) =>
            commentOf(`t1_hx${String(i).padStart(2, '0')}`, T0 - (i + 2) * HOUR, {
                subreddit: 'hid',
                post: 't3_hid1',
                shown: i ? false : t => shown((t - T0) / MIN),
                own: i ? 'live' : t => own((t - T0) / MIN),
            }),
        ),
        commentOf('t1_pub1', T0 - 30 * DAY),
    ]
    await setUpTabs({
        viewer: view.viewer,
        interval,
        comments,
        local: T0 => ({
            items_u_alice: Object.fromEntries(comments(T0).map(c => [c.id, record(c.created, c.post, c.subreddit)])),
        }),
    })
}
const told = () => (__getSyncStorage().changes_u_alice || []).map(change => change.i)
// Reddit's 404, or the answer given, in place of X's page at the minutes gone says
const goneAt = (gone, answer = () => res(404, 'not found')) => {
    const start = Date.now()
    const readAt = []
    answering((kind, url) => {
        if (!VIEWS.some(([, view]) => view.reads === kind) || !url.includes(X.slice(3))) return undefined
        const minute = Math.round((Date.now() - start) / MIN)
        if (!gone(minute)) return undefined
        if (readAt.at(-1) !== minute) readAt.push(minute)
        return answer()
    })
    return readAt
}

describe.each(VIEWS)('read %s', (_, view) => {
    const warned = () => __getLocalStorage().error_status === view.warning

    // One in eight of its reads, by chance, each such as all ways to the page fail
    it.each([7, 23])(
        'pages that fail now and then, by chance from %i: no warning',
        async start => {
            await begin(view, 60, { interval: 1 })
            let seed = start
            const chance = () => (seed = (seed * 48271) % 2147483647) / 2147483647
            const failing = new Set()
            let failed = 0
            answering((kind, url) => {
                const item = kind === view.reads && /hx\d\d/.exec(url)?.[0]
                if (!item) return undefined
                // Signed out, a comment's shorter page is asked for before its full one
                if (view.viewer || url.includes('/svc/')) {
                    failing.delete(item)
                    if (chance() < 0.12) {
                        failing.add(item)
                        failed++
                    }
                }
                return failing.has(item) ? res(503, 'try later') : undefined
            })
            const warnedAt = []
            for (let m = 0; m <= 8 * 60; m++) {
                await checkAt(m)
                if (warned()) warnedAt.push(m)
            }
            expect(failed).toBeGreaterThan(20)
            expect(warnedAt).toEqual([])
            expect(told()).toEqual([])
        },
        60000,
    )

    it.each([1, 3, 12])(
        'one of %i whose removal was told, its page then a 404: no warning',
        async count => {
            await begin(view, count, { own: m => (m < 20 ? 'live' : 'removed') })
            let gone = Infinity
            const readAt = goneAt(m => m >= gone)
            const warnedAt = []
            for (let m = 0; m <= 30 * 60; m += 5) {
                await checkAt(m)
                if (gone === Infinity && told().length) gone = m
                if (warned()) warnedAt.push(m)
            }
            expect(told()).toEqual([X])
            expect(readAt.length).toBeGreaterThan(20)
            expect(warnedAt).toEqual([])
        },
        60000,
    )

    // Its fifth such read comes 2 hours after the first, or at the fifth check.
    // One not found needs no other page's answer.
    it.each([
        ...[5, 60, 240, 360, 720].flatMap(interval => [
            [12, 404, interval],
            [1, 404, interval],
        ]),
        [12, 503, 60],
    ])(
        'one of %i whose page is a %i from an hour on, checks %i minutes apart: warned of from its fifth read, for a day, then read every 6 hours',
        async (count, status, interval) => {
            await begin(view, count, { interval })
            const readAt = goneAt(
                m => m >= 60,
                () => res(status, 'nothing'),
            )
            const DAY_OF = 24 * 60
            const from = () => readAt[0] + Math.max(120, 4 * interval)
            const warnedAt = []
            for (let m = 0; !readAt[0] || m <= from() + DAY_OF + 26 * 60; m += interval) {
                await checkAt(m)
                if (warned()) warnedAt.push(m)
            }
            expect(warnedAt).toEqual(Array.from({ length: DAY_OF / interval }, (_, i) => from() + i * interval))
            const onceGone = readAt.filter(m => m >= from() + DAY_OF)
            const apart = onceGone.slice(1).map((m, i) => m - onceGone[i])
            expect(Math.min(...apart)).toBeGreaterThanOrEqual(360)
            // Its turn, among 12, may come a check later
            expect(Math.max(...apart)).toBeLessThanOrEqual((Math.ceil(360 / interval) + 1) * interval)
            expect(told()).toEqual([])
        },
        60000,
    )

    it('one whose page says nothing for 3 hours: the warning goes at the check that reads it again', async () => {
        await begin(view, 12, { own: m => (m >= 60 && m < 240 ? 'front' : 'live') })
        if (view.viewer === 'json')
            goneAt(
                m => m >= 60 && m < 240,
                () => json(200, {}),
            )
        const warnedAt = []
        for (let m = 0; m <= 360; m += 5) {
            await checkAt(m)
            if (warned()) warnedAt.push(m)
        }
        expect(warnedAt.length).toBeGreaterThan(5)
        expect(warnedAt.at(-1)).toBeLessThan(270)
    }, 60000)

    // The other's answer is kept then, so that check reads no page
    it("one whose page fails till it's listed again: the warning goes at that check", async () => {
        await begin(view, 2, { shown: m => m >= 240 })
        goneAt(
            m => m >= 60,
            () => res(503, 'try later'),
        )
        const warnedAt = []
        for (let m = 0; m <= 360; m += 5) {
            await checkAt(m)
            if (warned()) warnedAt.push(m)
        }
        expect(warnedAt[0]).toBeLessThan(230)
        expect(warnedAt.at(-1)).toBe(235)
    }, 60000)

    // Listed again in between, as once its community is back on the profile
    it('one whose page fails 4 times, twice, each time while missing: no warning', async () => {
        await begin(view, 12, { shown: m => m >= 180 && m < 400 })
        const readAt = goneAt(
            m => (m >= 60 && m < 180) || (m >= 400 && m < 520),
            () => res(503, 'try later'),
        )
        const warnedAt = []
        for (let m = 0; m <= 720; m += 5) {
            await checkAt(m)
            if (warned()) warnedAt.push(m)
        }
        expect(readAt.filter(m => m < 180)).toHaveLength(4)
        expect(readAt.filter(m => m >= 400)).toHaveLength(4)
        expect(warnedAt).toEqual([])
    }, 60000)

    // It isn't gone where none answer, as while Reddit refuses them all
    it('all of them fail for two days, then none: warned of till they answer, and each is read soon after', async () => {
        await begin(view, 12)
        const start = Date.now()
        const readAt = {}
        answering((kind, url) => {
            const item = kind === view.reads && /hx\d\d/.exec(url)?.[0]
            if (!item) return undefined
            const minute = Math.round((Date.now() - start) / MIN)
            if (minute >= 48 * 60) readAt[item] ??= minute - 48 * 60
            return minute >= 60 && minute < 48 * 60 ? res(503, 'try later') : undefined
        })
        const warnedAt = []
        for (let m = 0; m <= 50 * 60; m += 10) {
            await checkAt(m)
            if (warned()) warnedAt.push(m)
        }
        expect(warnedAt[0]).toBeLessThanOrEqual(60 + 10 * 60)
        expect(warnedAt).toHaveLength((warnedAt.at(-1) - warnedAt[0]) / 10 + 1)
        expect(warnedAt.at(-1)).toBeGreaterThanOrEqual(48 * 60 - 10)
        expect(warnedAt.at(-1)).toBeLessThanOrEqual(48 * 60 + 40)
        expect(Object.keys(readAt)).toHaveLength(12)
        expect(Math.max(...Object.values(readAt))).toBeLessThanOrEqual(40)
    }, 60000)
})
