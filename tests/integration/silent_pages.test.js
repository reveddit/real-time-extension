// When an item's own page says nothing, beside others that answer. One such read
// is noise: with many items some page fails at most checks, and the warning that
// removals can't be confirmed then came and went all day. Five in a row are not
// (page-verify.ts isSilent), so the warning comes at the fifth, and goes once the
// page answers, or a day after, as the page is then gone for a reason of its own
// (isGone). One whose removal was told has nothing left to miss. Whole checks,
// read signed out and by a second account.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { answering, checkAt, commentOf, DAY, MIN, tearDown } from '../mocks/backup-checks.js'
import { quickReads, setUpTabs } from '../mocks/backup-tabs.js'
import { res } from '../mocks/responses.js'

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
]
const record = (created, p, s) => ({ t: 'words', o: 1, c: Math.floor(created / 1000), n: 0, r: 0, p, s })
// So many comments an hour apart in a community hidden on the profile, the
// newest X, each up on its own page, but X as own says by the minute
const X = 't1_hx00'
const begin = async (view, count, { interval = 5, own = () => 'live' } = {}) => {
    const comments = T0 => [
        ...Array.from({ length: count }, (_, i) =>
            commentOf(`t1_hx${String(i).padStart(2, '0')}`, T0 - (i + 2) * HOUR, {
                subreddit: 'hid',
                post: 't3_hid1',
                shown: false,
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
// Reddit's 404 in place of X's page, from the minute gone says
const goneFrom = gone => {
    const start = Date.now()
    const readAt = []
    answering((kind, url) => {
        if (!kind.endsWith(':item') || kind === 'own:item' || !url.includes(X.slice(3))) return undefined
        const minute = Math.round((Date.now() - start) / MIN)
        if (minute < gone()) return undefined
        if (readAt.at(-1) !== minute) readAt.push(minute)
        return res(404, 'not found')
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
                if (kind !== view.reads) return undefined
                const item = /(hx\d\d)/.exec(url)[1]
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

    it('one whose removal was told, its page then a 404: no warning', async () => {
        await begin(view, 12, { own: m => (m < 20 ? 'live' : 'removed') })
        let gone = Infinity
        const readAt = goneFrom(() => gone)
        const warnedAt = []
        for (let m = 0; m <= 30 * 60; m += 5) {
            await checkAt(m)
            if (gone === Infinity && told().length) gone = m
            if (warned()) warnedAt.push(m)
        }
        expect(told()).toEqual([X])
        expect(readAt.length).toBeGreaterThan(20)
        expect(warnedAt).toEqual([])
    }, 60000)

    // Its fifth such read comes 2 hours after the first, or at the fifth check
    it.each([5, 60, 240, 360, 720])(
        'one whose page is a 404 from an hour on, checks %i minutes apart: warned of from its fifth read, for a day, then read every 6 hours',
        async interval => {
            await begin(view, 12, { interval })
            const readAt = goneFrom(() => 60)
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
        const warnedAt = []
        for (let m = 0; m <= 360; m += 5) {
            await checkAt(m)
            if (warned()) warnedAt.push(m)
        }
        expect(warnedAt.length).toBeGreaterThan(5)
        expect(warnedAt.at(-1)).toBeLessThan(270)
    }, 60000)

    // It isn't gone where none answer, as while Reddit refuses them all
    it('all of them 404s for two days, then none: warned of till they answer, and each is read soon after', async () => {
        await begin(view, 12)
        const start = Date.now()
        const readAt = {}
        answering((kind, url) => {
            if (kind !== view.reads) return undefined
            const minute = Math.round((Date.now() - start) / MIN)
            if (minute >= 48 * 60) readAt[/(hx\d\d)/.exec(url)[1]] ??= minute - 48 * 60
            return minute >= 60 && minute < 48 * 60 ? res(404, 'not found') : undefined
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
