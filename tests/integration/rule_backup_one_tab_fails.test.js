// While Reddit refuses the person's list as JSON, their two profile tabs give it
// (own-pages.ts), and while one of them keeps failing, the other goes on (the
// owner, 12-19). At checks 10 minutes or more apart every check needs a page
// read, as the last one no longer serves. The failing tab took every other turn,
// so up to half the checks looked nothing up, and at 30 minutes a removal was
// told after 150 minutes, where it takes 90 with both working (review-0603's
// S15). So the tab that works is read at each such check, and the failing one
// takes turns with what else waits (the owner, 12-28). It's asked for in one
// cache mode a try, not in both, so the person's pages are asked for no more than
// on a day with both working, but for the first refused read, which asks in both.
// Whole checks on tests/mocks/backup-tabs.js's fake Reddit, signed out and with
// a second account.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { blockPage, res } from '../mocks/responses.js'
import { answering, checkAt, commentOf, MIN, tearDown } from '../mocks/backup-checks.js'
import { postOf, quickReads, setUpTabs } from '../mocks/backup-tabs.js'
import { CAPABILITY_REST_KEY } from '../../src/src/news'

const HOUR = 60 * MIN
const TABS = ['own:comments', 'own:submitted']
const isOwn = kind => kind.startsWith('own:')
const isLookup = kind => /^(public|viewer):/.test(kind)

// Comments and posts, some posts more than two days old, whose own pages are
// read once an hour, so other reads wait. Some are removed at a check.
const REMOVED = ['t1_c105', 't3_c105']
const setUp = ({ interval, count = 10, removed = REMOVED, removedAt = Infinity, ...context }) => {
    const items = (prefix, make, hours) => T0 =>
        Array.from({ length: count }, (_, i) => {
            const id = `${prefix}_c${110 - i}`
            const isLive = t => !removed.includes(id) || t < T0 + removedAt * interval * MIN
            return make(id, T0 - (i + 1) * hours * HOUR, { shown: isLive, own: t => (isLive(t) ? 'live' : 'removed') })
        })
    return setUpTabs({ interval, ...context, comments: items('t1', commentOf, 2), posts: items('t3', postOf, 9) })
}

// Two hours of checks, 24 at least: a tab fails from a twelfth of them on, the
// removals come at a third, and Reddit answers again at three quarters
const run = async (context, failing, answer = blockPage) => {
    const checks = Math.max(24, 120 / context.interval)
    const back = (checks * 3) / 4
    await setUp({ ...context, removedAt: checks / 3 })
    let check = 0
    answering(kind => (kind === failing && check >= checks / 12 && check < back ? answer() : undefined))
    const found = { own: 0, silent: [], told: {} }
    for (; check < checks; check++) {
        const made = await checkAt(check * context.interval)
        found.own += made.filter(isOwn).length
        if (!made.some(isLookup)) found.silent.push(check)
        if (check >= back && made.includes(failing)) found.readAfter ??= check - back
        for (const { i } of __getSyncStorage().changes_u_alice || []) found.told[i] ??= check
    }
    return found
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    quickReads()
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    tearDown()
})

const VIEWS = { 'signed out': false, 'with a second account': true }
describe.each(Object.keys(VIEWS))('%s, while one of the two tabs fails', view => {
    it.each([1, 5, 10, 15, 30, 60, 240])(
        'at checks %i minutes apart, every check looks the items up, for no more requests',
        async interval => {
            const context = { interval, viewer: VIEWS[view] }
            const both = await run(context)
            expect(Object.keys(both.told).sort()).toEqual(REMOVED)
            for (const tab of TABS) {
                const found = await run(context, tab)
                expect(found.silent, `${tab}: checks that looked nothing up`).toEqual([])
                // Under 10 minutes the two tabs are due at fewer checks, so a
                // removal only the failing one shows may wait one more
                for (const id of REMOVED) {
                    expect(found.told[id]).toBeLessThanOrEqual(both.told[id] + (interval < 10 ? 1 : 0))
                }
                // At checks a minute apart, it's asked for at each until its
                // warning is up
                expect(found.own - both.own).toBeLessThanOrEqual(interval < 5 ? 5 : 1)
                // It's read again by itself, at its next turn
                expect(found.readAfter).toBeLessThanOrEqual(interval < 5 ? 5 : 1)
            }
        },
        120000,
    )
})

describe('while one of the two tabs fails', () => {
    it.each(TABS)('%s: with an error, which is asked for once a try, adds no request', async tab => {
        const both = await run({ interval: 30 })
        const found = await run({ interval: 30 }, tab, () => res(503, ''))
        expect(found).toMatchObject({ own: both.own, silent: [], told: both.told })
    })

    // A check that tries the JSON has one read left for the two tabs
    it.each(TABS)('%s: the check that tries the JSON reads the other one', async tab => {
        const TRIED = 8
        await setUpTabs({
            interval: 30,
            comments: T0 => [commentOf('t1_c101', T0 - HOUR)],
            local: T0 => ({
                [CAPABILITY_REST_KEY]: { own_json: { refusals: 10, until: T0 + (TRIED * 30 - 5) * MIN, since: T0 } },
            }),
        })
        let check = 0
        answering(kind => (kind === tab && check > 1 ? blockPage() : undefined))
        let made
        for (; check <= TRIED; check++) made = await checkAt(check * 30)
        expect(made.filter(kind => kind === 'json' || isOwn(kind))).toEqual(['json', TABS.find(kind => kind !== tab)])
        expect(made.some(isLookup)).toBe(true)
    })

    // Each of them waits for its own page, one a check, which goes before the
    // failing tab
    it('reads it again within 6 checks once Reddit gives it, however many removals wait', async () => {
        const removed = Array.from({ length: 16 }, (_, i) => `t1_c${110 - i}`)
        await setUp({ interval: 30, count: 20, removed, removedAt: 4 })
        const back = 10
        let check = 0
        answering(kind => (kind === TABS[0] && check > 1 && check < back ? blockPage() : undefined))
        const asked = []
        for (; check < back + 6; check++) {
            if (check === back) expect(__getSyncStorage().changes_u_alice.length).toBeLessThan(removed.length / 2)
            if ((await checkAt(check * 30)).includes(TABS[0])) asked.push(check)
        }
        expect(asked.some(at => at >= back)).toBe(true)
    })

    // Reddit has taken one cache mode alone from a browser (logged-in-fetch.ts).
    // Where that's so of every page, the other tab's reads find which.
    it.each(['no-store', 'no-cache'])(
        'reads it again within 6 tries where Reddit gives it in the %s mode alone, and goes on in that one',
        async mode => {
            await setUp({ interval: 10 })
            let check = 0
            let modes = []
            answering((kind, _, { cache }) => {
                if (kind !== TABS[0]) return undefined
                modes.push(cache)
                return check < 6 || cache !== mode ? blockPage() : undefined
            })
            const isRead = () => __getLocalStorage().own_pages?.comments.at > 0
            for (; check < 14 && !isRead(); check++) {
                modes = []
                await checkAt(check * 10)
                if (check) expect(modes.length).toBeLessThanOrEqual(1)
            }
            expect(isRead()).toBe(true)
            modes = []
            for (const last = check + 4; check < last; check++) await checkAt(check * 10)
            expect(new Set(modes)).toEqual(new Set([mode]))
        },
    )
})
