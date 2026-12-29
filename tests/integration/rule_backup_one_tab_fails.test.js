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
// The review of 0.0.6.9's fixes found what that cost where a page fails in
// another way: one that needs a puzzle answered was never read, one that came
// back was asked for late or not at all, and older posts waited for a failing tab.
// Whole checks on tests/mocks/backup-tabs.js's fake Reddit, signed out and with
// a second account.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { blockPage, isAnswer, page, puzzlePage, res } from '../mocks/responses.js'
import { answering, checkAt, commentOf, DAY, MIN, NO_TREE, tearDown } from '../mocks/backup-checks.js'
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

// So many checks, with what Reddit answers at each: how many requests they made
// with the person's login, and what for, which looked nothing up, the warnings
// left up, and at which check each removal was told
const checked = async (context, checks, answers) => {
    await setUp(context)
    let check = 0
    answering((...read) => answers(check, ...read))
    const found = { own: 0, asked: [], silent: [], warned: [], told: {} }
    for (; check < checks; check++) {
        const made = await checkAt(check * context.interval)
        found.own += made.filter(isOwn).length
        found.asked.push(made)
        if (!made.some(isLookup)) found.silent.push(check)
        const { error_status: warning } = __getLocalStorage()
        if (warning && !found.warned.includes(warning)) found.warned.push(warning)
        for (const { i } of __getSyncStorage().changes_u_alice || []) found.told[i] ??= check
    }
    return found
}
// Two hours of checks, 24 at least: a tab fails from a twelfth of them on, the
// removals come at a third, and Reddit answers again at three quarters
const run = async (context, failing, answer = blockPage) => {
    const checks = Math.max(24, 120 / context.interval)
    const back = (checks * 3) / 4
    const fails = (check, kind) => kind === failing && check >= checks / 12 && check < back
    const { own, asked, silent, told } = await checked({ ...context, removedAt: checks / 3 }, checks, (check, kind) =>
        fails(check, kind) ? answer() : undefined,
    )
    const readAfter = asked.slice(back).findIndex(made => made.includes(failing))
    return { own, silent, told, ...(readAfter >= 0 && { readAfter }) }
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
                // It's read again by itself, at its next turn: every fourth check
                expect(found.readAfter).toBeLessThanOrEqual(interval < 5 ? 5 : 3)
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
        'reads it again within 2 tries where Reddit gives it in the %s mode alone, and goes on in that one',
        async mode => {
            for (const back of [1, 2, 3, 4, 5, 6]) {
                await setUp({ interval: 10 })
                let check = 0
                let modes = []
                answering((kind, _, { cache }) => {
                    if (kind !== TABS[0]) return undefined
                    modes.push(cache)
                    return check < back || cache !== mode ? blockPage() : undefined
                })
                const isRead = () => __getLocalStorage().own_pages?.comments.at > 0
                let tries = 0
                for (; check < back + 8 && !isRead(); check++) {
                    modes = []
                    await checkAt(check * 10)
                    if (check) expect(modes.length).toBeLessThanOrEqual(1)
                    if (check >= back) tries += modes.length
                }
                expect(isRead(), `after ${back} checks`).toBe(true)
                expect(tries, `after ${back} checks`).toBeLessThanOrEqual(2)
                modes = []
                for (const last = check + 4; check < last; check++) await checkAt(check * 10)
                expect(new Set(modes)).toEqual(new Set([mode]))
            }
        },
    )

    // Most failures are one read's, or one mode's
    const COMES_IN = {
        'either mode': ['no-store', 'no-cache'],
        'no-store alone': ['no-store'],
        'no-cache alone': ['no-cache'],
    }
    it.each(
        [10, 60, 240].flatMap(interval =>
            TABS.flatMap(tab => Object.keys(COMES_IN).map(comesIn => [interval, tab, comesIn])),
        ),
    )(
        'checks %i minutes apart, %s, refused once and then given in %s: read again within two checks, whatever else waits',
        async (interval, tab, comesIn) => {
            const FAILED = 6
            let readAt
            await checked({ interval }, FAILED + 6, (check, kind, _, { cache }) => {
                if (kind !== tab || check < FAILED) return undefined
                if (check === FAILED || !COMES_IN[comesIn].includes(cache)) return blockPage()
                readAt ??= check
                return undefined
            })
            expect(readAt - FAILED).toBeLessThanOrEqual(comesIn === 'either mode' ? 1 : 2)
        },
    )

    // So is one behind a puzzle whose answer met an outage, or no connection.
    // Taken for a refusal, that left it unread for 5 to 15 checks, with a warning
    // (the review of 0.0.6.9).
    const SAYS_NOTHING = {
        'a 503': () => res(503, ''),
        'no answer': () => {
            throw new TypeError('Failed to fetch')
        },
    }
    it.each(
        [1, 5, 10, 30, 60, 240].flatMap(interval =>
            TABS.flatMap(tab => Object.keys(SAYS_NOTHING).map(what => [interval, tab, what])),
        ),
    )(
        "checks %i minutes apart, %s, whose puzzle's answer gets %s once: read again within two checks, and nothing warns",
        async (interval, tab, what) => {
            let failedAt
            let readAt
            const { warned } = await checked({ interval }, 24, (check, kind, url) => {
                if (kind !== tab) return undefined
                if (!isAnswer(url)) return puzzlePage()
                if (check > 5 && failedAt === undefined) {
                    failedAt = check
                    return SAYS_NOTHING[what]()
                }
                if (failedAt !== undefined) readAt ??= check
                return undefined
            })
            expect(readAt - failedAt).toBeLessThanOrEqual(2)
            expect(warned).toEqual([])
        },
    )

    // Older posts, on the list and in others' listings, whose own pages alone say
    // one was removed
    it.each(TABS)('%s: older posts are still looked at two checks in three', async tab => {
        const checks = 60
        const looks = ({ asked }) => asked.filter(made => made.includes('own:item')).length
        const refused = (check, kind) => (kind === tab && check > 1 ? res(503, '') : undefined)
        expect(looks(await checked({ interval: 240, removed: [] }, checks, refused))).toBeGreaterThanOrEqual(40)
    })
})

// Reddit answers the JSON with nothing to go by, so it's due again and again.
// Such a check, and one that stands in for it, has two requests in all, where a
// puzzle takes both.
describe('while the JSON says nothing', () => {
    const due = { local: T0 => ({ [CAPABILITY_REST_KEY]: { own_json: { refusals: 1, until: T0 - MIN, since: T0 } } }) }
    const isPuzzled = {
        ...Object.fromEntries(TABS.map(tab => [tab, kind => kind === tab])),
        'every page read with the login': isOwn,
    }
    it.each(Object.keys(isPuzzled).flatMap(what => [30, 45, 60, 240].map(interval => [what, interval])))(
        '%s comes only after a puzzle, checks %i minutes apart: its removals are told, and nothing warns',
        async (what, interval) => {
            const { told, warned } = await checked({ interval, removedAt: 8, ...due }, 30, (_, kind, url) => {
                if (kind === 'json') return res(503, '')
                return isPuzzled[what](kind) && !isAnswer(url) ? puzzlePage() : undefined
            })
            expect({ told: Object.keys(told).sort(), warned }).toEqual({ told: REMOVED, warned: [] })
        },
    )

    // After failures the working tab is read each time, which leaves the other
    // one request, never enough for its puzzle: asked for with it, it would use
    // up its turns, and never be read again
    it.each([30, 60, 240].flatMap(interval => TABS.map(tab => [interval, tab])))(
        'checks %i minutes apart: %s, which comes only after a puzzle, is read again once Reddit stops refusing it',
        async (interval, tab) => {
            for (const [from, to] of [
                [4, 8],
                [5, 9],
                [4, 10],
            ]) {
                const readAt = []
                await checked({ interval, count: 4, removed: [], ...due }, to + 8, (check, kind, url) => {
                    if (kind === 'json') return res(503, '')
                    if (kind !== tab) return undefined
                    if (check >= from && check < to) return blockPage()
                    if (!isAnswer(url)) return puzzlePage()
                    readAt.push(check)
                    return undefined
                })
                expect(
                    readAt.some(check => check >= to),
                    `refused from check ${from} to ${to}`,
                ).toBe(true)
            }
        },
    )

    const some = { count: 4, removed: ['t1_c109', 't3_c109'], removedAt: 14 }

    // The other tab's puzzle took both requests at each such check, so the one
    // that failed had none left, and was never read again. No warning said so,
    // as those come after five failures. A puzzle in return for its answer is
    // asked for again more seldom.
    it.each([30, 60, 240].flatMap(interval => TABS.map(tab => [interval, tab])))(
        'checks %i minutes apart: %s fails once while the other comes only after a puzzle, and is read again soon',
        async (interval, tab) => {
            const other = TABS.find(kind => kind !== tab)
            for (const { puzzled, what, wrong, toAnswer, within, idle } of [
                { puzzled: [other], what: 'a 503', wrong: () => res(503, ''), within: 6, idle: 1 },
                { puzzled: TABS, what: 'a 503', wrong: () => res(503, ''), within: 6, idle: 1 },
                {
                    puzzled: TABS,
                    what: 'a 503 to its answer',
                    wrong: () => res(503, ''),
                    toAnswer: true,
                    within: 6,
                    idle: 1,
                },
                { puzzled: TABS, what: 'a second puzzle', wrong: puzzlePage, toAnswer: true, within: 10, idle: 5 },
            ]) {
                for (const from of [5, 6]) {
                    let failed = false
                    const { silent, told } = await checked({ interval, ...some, ...due }, 30, (check, kind, url) => {
                        if (kind === 'json') return res(503, '')
                        if (kind === tab && check >= from && !failed && (isAnswer(url) || !toAnswer)) {
                            failed = true
                            return wrong()
                        }
                        return puzzled.includes(kind) && !isAnswer(url) ? puzzlePage() : undefined
                    })
                    const story = `${what} at check ${from}, a puzzle on ${puzzled.join(' and ')}`
                    expect(Object.keys(told).sort(), story).toEqual(some.removed)
                    expect(Math.max(...Object.values(told)), story).toBeLessThanOrEqual(some.removedAt + within)
                    expect(silent.length, `${story}: checks that looked nothing up`).toBeLessThanOrEqual(idle)
                }
            }
        },
    )

    // Both fail, and then one alone: which was asked for last may be the other,
    // with nothing else waiting to take its read
    it.each([10, 30, 60, 240].flatMap(interval => TABS.map(tab => [interval, tab])))(
        'checks %i minutes apart: once one of two failing tabs, not %s, comes again, checks look the items up',
        async (interval, tab) => {
            for (const [from, to] of [
                [2, 3],
                [2, 4],
                [2, 5],
                [2, 6],
                [2, 7],
                [2, 8],
                [6, 7],
            ]) {
                const { silent, told } = await checked({ interval, ...some, ...due }, 24, (check, kind) => {
                    if (kind === 'json') return res(503, '')
                    const both = check >= from && check < to
                    return (kind === tab && check > 1) || (both && TABS.includes(kind)) ? blockPage() : undefined
                })
                const idle = silent.filter(check => check >= to).length
                expect(idle, `both from check ${from} to ${to}`).toBeLessThanOrEqual(1)
                expect(Object.keys(told).sort()).toEqual(some.removed)
            }
        },
    )
})

describe('a tab whose puzzle Reddit takes no answer to', () => {
    const INSTEAD = {
        'a second puzzle': puzzlePage,
        'its block page': blockPage,
        'its login page': () => ({ ...page(''), redirected: true, url: 'https://www.reddit.com/login/' }),
        'a page that shows nothing of theirs': () => page(NO_TREE),
        // An answer lost in between takes nothing back
        'a second puzzle or, every other time, a 503': (() => {
            let answers = 0
            return () => (answers++ % 2 ? res(503, '') : puzzlePage())
        })(),
    }
    // It's sent one at every fifth try
    it.each([10, 30, 60, 240].flatMap(interval => TABS.map(tab => [interval, tab])))(
        'checks %i minutes apart, %s: adds a request at one try in five',
        async (interval, tab) => {
            const checks = (2 * DAY) / MIN / interval > 60 ? DAY / MIN / interval : 60
            const both = await checked({ interval, removed: [] }, checks, () => undefined)
            for (const [what, instead] of Object.entries(INSTEAD)) {
                const found = await checked({ interval, removed: [] }, checks, (_, kind, url) => {
                    if (kind !== tab) return undefined
                    return isAnswer(url) ? instead() : puzzlePage()
                })
                const tries = found.asked.filter(made => made.includes(tab)).length
                expect(found.silent, what).toEqual([])
                expect(found.own - both.own, what).toBeLessThanOrEqual(Math.ceil(tries / 5) + 1)
            }
        },
    )
})
