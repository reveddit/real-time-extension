// The pace of the logged-out reads by reddit's own count of them (read-pace.ts),
// on numbers alone. older_pages.test.js has the lookups that go by it.
import { describe, it, expect } from 'vitest'
import { olderPagesDue, ownPagePace } from '../../src/src/read-pace'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

// Reddit's count: `used` of `total`, `reset` seconds before its window ends
const count = (total, used, reset, window = 1) => ({ left: total - used, used, reset, window })
const NONE_LEFT = count(275, 275, 600)

describe('the older pages', () => {
    const due = (sinceTry, { count, cost = 25, since429 = null, again = false }) =>
        olderPagesDue({ sinceTry, again, cost, count, since429 })

    it('are due at the first check, and an hour after the last try, whatever the count says', () => {
        expect(due(NaN, { count: NONE_LEFT })).toBe(true)
        expect(due(HOUR, { count: NONE_LEFT })).toBe(true)
        expect(due(HOUR - 1, { count: NONE_LEFT })).toBe(false)
        // A clock set back since
        expect(due(-1, { count: NONE_LEFT })).toBe(true)
    })

    it.each([
        ['with no count', { count: undefined }],
        ['with no cost measured yet', { count: count(275, 2, 600), cost: 0 }],
        ['after a 429 in the last day', { count: count(275, 2, 600), since429: DAY - 1 }],
    ])('are due every 10 minutes %s', (_, given) => {
        expect(due(10 * MINUTE - 1, given)).toBe(false)
        expect(due(10 * MINUTE, given)).toBe(true)
    })

    // A tenth of the 275 stays (27.5), and 2 first pages a minute come first: 20
    // for 10 minutes, or 10 for 5
    it.each([
        ['at the start of a window', 600, 72.5],
        ['halfway', 300, 62.5],
    ])('are due after 10 minutes only when they fit beside the first pages to come: %s', (_, reset, needs) => {
        expect(due(10 * MINUTE, { count: count(275, 275 - needs, reset) })).toBe(true)
        expect(due(10 * MINUTE, { count: count(275, 275 - needs + 1, reset) })).toBe(false)
    })

    it.each([
        ['with no count', { count: undefined }],
        ['with no cost measured yet', { count: count(275, 2, 600), cost: 0 }],
        ['after a 429 in the last day', { count: count(275, 202.5, 600), since429: HOUR }],
    ])('are due again at the check after one that failed %s', (_, given) => {
        expect(due(MINUTE, given)).toBe(false)
        expect(due(MINUTE, { ...given, again: true })).toBe(true)
    })

    it('are due again after one that failed only when they fit', () => {
        expect(due(MINUTE, { count: count(275, 202.5, 600), again: true })).toBe(true)
        expect(due(MINUTE, { count: count(275, 203.5, 600), again: true })).toBe(false)
    })

    // Minutes to the next read, as a window begins and with a tenth of the whole used, at 25 units a read
    it.each([
        [100, 600, 6, 7],
        [200, 600, 3, 4],
        [275, 600, 2, 3],
        [500, 600, 2, 2],
        [1000, 600, 1, 1],
        // Today's rate in other windows
        [1650, 3600, 2, 3],
        [137.5, 300, 2, 3],
        // Windows as short as a check apart
        [60, 60, 1, 2],
    ])('are due sooner the more reddit allows: %i units in %i s', (total, reset, atStart, later) => {
        const minutes = used => {
            let m = 1
            while (!due(m * MINUTE, { count: count(total, used, reset) })) m++
            return m
        }
        expect([minutes(2), minutes(total / 10)]).toEqual([atStart, later])
    })

    it('take what is left of half the window, spread over the time left', () => {
        // Half of 200 less the 50 used, so 50 units in 300 s: 25 every 150 s
        expect(due(150 * 1000, { count: count(200, 50, 300) })).toBe(true)
        expect(due(150 * 1000 - 1, { count: count(200, 50, 300) })).toBe(false)
        // Half used, or more: none before 10 minutes
        expect(due(10 * MINUTE - 1, { count: count(200, 100, 1) })).toBe(false)
        expect(due(10 * MINUTE - 1, { count: count(200, 101, 1) })).toBe(false)
        expect(due(10 * MINUTE - 1, { count: count(200, 99, 1) })).toBe(true)
    })

    it('are due sooner than 10 minutes again once a day has passed since a 429', () => {
        expect(due(5 * MINUTE, { count: count(275, 2, 600), since429: DAY - 1 })).toBe(false)
        expect(due(5 * MINUTE, { count: count(275, 2, 600), since429: DAY })).toBe(true)
    })
})

describe("a check's own pages", () => {
    // Whether each page may be read, as the count stands before it
    const asked = (...counts) => {
        const rest = [...counts]
        const mayRead = ownPagePace(() => rest.shift())
        return counts.map(() => mayRead())
    }

    it('always include the first, and only that with nothing left', () => {
        expect(asked(NONE_LEFT, NONE_LEFT, NONE_LEFT)).toEqual([true, false, false])
    })

    // 5 minutes to go: 2 first pages and one own page (3) for each, and for one
    // minute more, beside the tenth: 30 + 27.5
    it('go on while there is room for one at each check until the window ends', () => {
        expect(asked(count(275, 214.5, 300), count(275, 217.5, 300))).toEqual([true, true])
        expect(asked(count(275, 215, 300), count(275, 218, 300))).toEqual([true, false])
    })

    it('take the most one has cost in the check for the next one', () => {
        // The first adds 8: 10 units a minute, so 60 + 27.5 have to be left
        expect(asked(count(275, 179.5, 300), count(275, 187.5, 300))).toEqual([true, true])
        expect(asked(count(275, 180, 300), count(275, 188, 300))).toEqual([true, false])
        // One that adds 1 after it doesn't lower that
        expect(asked(count(275, 179, 300), count(275, 187, 300), count(275, 188, 300))).toEqual([true, true, false])
    })

    it("don't take a new window's count for a cost", () => {
        // From 1 to 100 units, were it one window
        expect(asked(count(275, 1, 3, 1), count(275, 100, 300, 2))).toEqual([true, true])
        expect(asked(count(275, 1, 303, 2), count(275, 100, 300, 2))).toEqual([true, false])
    })

    it('all go on without a count', () => {
        expect(asked(undefined, undefined, undefined)).toEqual([true, true, true])
        expect(asked(NONE_LEFT, undefined, NONE_LEFT)).toEqual([true, true, false])
    })
})
