// While a check on the person's own pages (own-pages.ts) looks nothing up, as
// every item of the list is held back, it says nothing of how checks go: a
// warning that's up stays up at every check until something is checked, with
// its mark on the icon, the counts that lead to warnings, and the status
// line's "⚠ last check" (monitoring.ts checkOwnListOnPages). The seventh
// round's M7: such checks took a true warning down between two that put it
// back. A list with nothing on it is a good check all the same
// (own_pages.test.js, "a check of a list with no items left still clears it").
//
// Each way a check comes to look nothing up is a row of WAYS. Add every new
// one. Each runs with every warning the popup has, from the popup's own list,
// and then through an outage, signed out and with a second account, at
// default settings, with "pick up new ones at every check" on, and at checks
// 15 minutes apart, where some look something up at every check.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { checkAt, commentOf, MIN, refuse, setUp, tearDown, USER } from '../mocks/backup-checks.js'
import { ownListKey } from '../../src/src/own-pages'
import { WARNING_STATUSES } from '../../src/src/popup-notices'
import { OWN_ITEMS_CHECK_KEY } from '../../src/src/storage'
import { VIEWER_KEY } from '../../src/src/viewer'

// The items each check asks about, by the lookup it makes, and how many
// lookups were made
const asked = vi.hoisted(() => ({ ids: [], lookups: 0 }))
vi.mock('../../src/src/requests', async importOriginal => {
    const real = await importOriginal()
    return {
        ...real,
        lookupItemsByID: (ids, ...rest) => {
            asked.ids = ids
            asked.lookups++
            return real.lookupItemsByID(ids, ...rest)
        },
    }
})

const HOUR = 60 * MIN
const PUBS = ['t1_pub1', 't1_pub2']
const local = () => __getLocalStorage()

// The check at minute 0 reads the pages, and every fifth minute's refreshes
// them: what each way does after the first leaves every item of the list, two
// comments, held back from the checks after the minute held, until the one at
// the minute until, which asks about what then says. Their own pages are
// refused throughout.
let mine
const theirs = T0 => (mine = PUBS.map((id, i) => commentOf(id, T0 - (20 + i) * HOUR)))
const isOwnItem = kind => kind === 'own:item'
const WAYS = [
    [
        // No stored record puts an item in a check then, only its card, which
        // a refresh of the pages reads
        'removals off and locks on, between two refreshes of the pages',
        { hold: () => (__getSyncStorage().options.removal_status.track = false), held: 0, until: 5, then: PUBS },
    ],
    [
        // Left out until an own page shows it since the count began
        'the removal of each comment being counted, its own page refused',
        { hold: () => PUBS.forEach(id => (local().items_u_alice[id].r = 1)), held: 0, until: 5, then: PUBS },
    ],
    [
        // Their tab ends above them, so they're left out until the next refresh
        // says so too, which empties the list: that's a good check
        'everything deleted, between the refresh that shows it and the next',
        { hold: () => (mine.length = 0), held: 5, until: 10, then: [] },
    ],
]

// Every warning the popup has, with the two it words apart from its list
const WARNINGS = [...new Set([...WARNING_STATUSES, 'logged_in_view_unavailable', 'needs_user'])]
// Each count that leads to a warning, part of the way or past it, the second
// account's under its token
const counts = () => ({
    www_detect_consecutive_failures: 3,
    www_detect_tab_failures: 2,
    absent_verify_consecutive_failures: 7,
    check_consecutive_failures: 4,
    login_detect_consecutive_failures: 3,
    profile_pagination_consecutive_shortfalls: 6,
    comments_tab_unreadable_consecutive: 2,
    posts_tab_unreadable_consecutive: 9,
    viewer_lookup_consecutive_failures: 5,
    viewer_thread_consecutive_failures: { token: local()[VIEWER_KEY]?.token, failures: 6 },
    viewer_pagination_consecutive_shortfalls: { token: local()[VIEWER_KEY]?.token, failures: 3 },
})
const said = () => {
    const keys = ['error_status', OWN_ITEMS_CHECK_KEY, ...Object.keys(counts())]
    return structuredClone(Object.fromEntries(keys.map(key => [key, local()[key]])))
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
})
afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    tearDown()
})

describe.each([
    ['signed out', false],
    ['with a second account', true],
])('%s', (_, viewer) => {
    describe.each(WAYS)('%s', (__, { hold, held, until, then }) => {
        it.each(WARNINGS)('%s stays, its mark, the counts and the status line with it', async warning => {
            await setUp({ viewer, comments: theirs })
            refuse(isOwnItem)
            await checkAt(0)
            hold()
            if (held) await checkAt(held)
            Object.assign(local(), {
                error_status: warning,
                ...counts(),
            })
            let before
            const badge = vi.spyOn(chrome.action, 'setBadgeText')
            for (let m = held + 1; m < until; m++) {
                asked.lookups = 0
                badge.mockClear()
                // The last check that looked read them, or none has since one
                // that did: the line says "⚠ last check"
                local()[OWN_ITEMS_CHECK_KEY] = {
                    user: 'alice',
                    ok: Date.now() - HOUR,
                    ...(m % 2 === 0 && { failing: Date.now() - 30 * MIN }),
                }
                before = said()
                await checkAt(m)
                expect(asked.lookups, `lookups at minute ${m}`).toBe(0)
                expect(said(), `at minute ${m}`).toEqual(before)
                await vi.waitFor(() => expect(badge.mock.calls.at(-1)?.[0].text).toMatch(/!$/))
            }
            // The refresh after that is a check of what's on the list again,
            // which says how checks go
            await checkAt(until)
            expect(asked.ids).toEqual(then)
            expect(said()).not.toEqual(before)
        })
    })
})

const CONTEXTS = [
    ['default settings', { interval: 1 }],
    ['every check chosen', { interval: 1, everyCheck: true }],
    ['checks 15 minutes apart', { interval: 15 }],
].flatMap(([name, context]) => [
    [`${name}, signed out`, { ...context, viewer: false }],
    [`${name}, with a second account`, { ...context, viewer: true }],
])

describe.each(CONTEXTS)('others’ view refused for 2 hours, %s', (_, context) => {
    const END = 120
    it.each(WAYS.filter(([, { then }]) => then.length))(
        '%s: once a warning comes, one is up at every check, and none is once checks go well',
        async (__, { hold }) => {
            await setUp({ ...context, comments: theirs })
            refuse(isOwnItem)
            await checkAt(0)
            hold()
            const end = Date.now() + END * MIN
            refuse(kind => isOwnItem(kind) || (Date.now() < end && /^(public|viewer):/.test(kind)))
            const warned = []
            for (let m = context.interval; m <= END + 60; m += context.interval) {
                await checkAt(m)
                warned.push([m, local().error_status])
            }
            const during = warned.filter(([m]) => m < END)
            const first = during.findIndex(([, warning]) => warning)
            expect(first).toBeGreaterThanOrEqual(0)
            expect(during.slice(first).filter(([, warning]) => !warning)).toEqual([])
            expect(warned.at(-1)[1]).toBeUndefined()
        },
        60000,
    )

    it('everything deleted meanwhile: the warning stays until the second read says so too, and then goes for good', async () => {
        await setUp({ ...context, comments: theirs })
        // A warning is up by then, at any interval
        const GONE = 75
        const end = Date.now() + END * MIN
        refuse(kind => Date.now() < end && /^(public|viewer):/.test(kind))
        const warned = []
        for (let m = 0; m <= END + 30; m += context.interval) {
            if (m === GONE) mine.length = 0
            await checkAt(m)
            warned.push([m, !!local().error_status, local()[ownListKey(USER)].items.length])
        }
        const later = warned.filter(([m]) => m >= GONE)
        expect(later[0]).toEqual([GONE, true, PUBS.length])
        // Up while the comments are on the list, down once they're off
        expect(later.map(([, warning]) => warning)).toEqual(later.map(([, , items]) => items > 0))
        expect(later.filter(([, , items]) => items).at(-1)[0]).toBeLessThan(GONE + Math.max(11, 2 * context.interval))
    }, 60000)
})
