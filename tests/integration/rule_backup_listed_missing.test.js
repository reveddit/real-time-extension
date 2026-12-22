// A comment others could see, which then goes missing, is never left quiet:
// within 2 h 30 m of going missing its removal is told, or a warning says
// removals can't be confirmed (the logged-out view's "can't confirm", or the
// second account's "isn't answering"), whatever its own page shows: its
// thread without it, Reddit's front page in its place (issue #14), or a page
// with no comment tree at all (the owner's rule). Review 5's N1 found round
// 5 left such a comment quiet: two loads of a page that said nothing gated it
// for 6 hours, and nothing said so. Checked on whole checks of the backup
// (own-pages.ts), where every comment read from the person's pages is of
// unknown class, with the logged-out view and with a second account on its
// pages, at default settings, with "pick up new ones at every check" on, and
// at checks 15 minutes apart, for one comment and for four.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { checkAt, commentOf, DAY, MIN, setUp, tearDown } from '../mocks/backup-checks.js'

// The rule's bound, from the first check that finds the comment missing
const WITHIN = 150

// Comments in r/pics, read from the person's pages, each with its stored
// record so it's in every check's lookup. Each is on the profile to everyone,
// signed out and to the second account, until its removal, from then missing,
// as a removal shows; its own page shows it in its thread until then, and
// after it what the row says.
const PUB = 't1_pub1'
const record = (created, p, s) => ({ t: 'words', o: 1, c: Math.floor(created / 1000), n: 0, r: 0, p, s })
const removedAt = (removals, own) => T0 => [
    ...removals.map(([id, at]) =>
        commentOf(id, T0 - 2 * 60 * MIN + at * MIN, {
            shown: t => t < T0 + at * MIN,
            own: t => (t < T0 + at * MIN ? 'live' : own((t - T0) / MIN)),
        }),
    ),
    commentOf(PUB, T0 - 3 * DAY),
]
const ONE = [['t1_cm1', 20]]
// As review 5's: two at minute 20, one at 50, one at 80
const FOUR = [
    ['t1_cm4', 80],
    ['t1_cm3', 50],
    ['t1_cm2', 20],
    ['t1_cm1', 20],
]
const PAGES = {
    'its thread without it': () => 'removed',
    "Reddit's front page in its place": () => 'front',
    'a page with no comment tree': () => 'notree',
    'the front page from minute 15 to 65, then its thread without it': m => (m < 65 ? 'front' : 'removed'),
}
const ROWS = [
    ...Object.entries(PAGES).map(([page, own]) => [`one comment, ${page}`, { removals: ONE, own }]),
    ...Object.entries(PAGES)
        .slice(0, 3)
        .map(([page, own]) => [`four comments, ${page}`, { removals: FOUR, own }]),
]

const CONTEXTS = [
    ['default settings', { interval: 1 }],
    ['every check chosen', { interval: 1, everyCheck: true }],
    ['checks 15 minutes apart', { interval: 15 }],
].flatMap(([name, context]) => [
    [`${name}, logged out`, { ...context, viewer: false }],
    [`${name}, with a second account`, { ...context, viewer: true }],
])

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
})
afterEach(() => {
    vi.useRealTimers()
    tearDown()
})

describe.each(CONTEXTS)('%s', (_, context) => {
    it.each(ROWS)(
        '%s: told, or the warning up, within 2 h 30 m of going missing',
        async (__, { removals, own }) => {
            const theirs = removedAt(removals, own)
            await setUp({
                ...context,
                comments: theirs,
                local: T0 => ({
                    items_u_alice: Object.fromEntries(
                        theirs(T0).map(c => [c.id, record(c.created, c.post, c.subreddit)]),
                    ),
                }),
            })
            const warning = context.viewer ? 'viewer_unavailable' : 'absent_verify_unavailable'
            // The first check each comment is missing at, and the first check
            // after that its removal is told or the warning is up
            const missing = {}
            const answered = {}
            const until = Math.max(...removals.map(([, at]) => at)) + WITHIN + context.interval
            for (let m = 0; m <= until; m += context.interval) {
                await checkAt(m)
                const told = new Set((__getSyncStorage().changes_u_alice || []).map(change => change.i))
                const warned = __getLocalStorage().error_status === warning
                for (const [id, at] of removals) {
                    if (m < at) continue
                    missing[id] ??= m
                    if (answered[id] === undefined && (told.has(id) || warned)) answered[id] = m
                }
            }
            for (const [id] of removals) {
                expect(answered[id], `${id}, missing from minute ${missing[id]}`).toBeDefined()
                expect(answered[id] - missing[id], `${id}, missing from minute ${missing[id]}`).toBeLessThanOrEqual(
                    WITHIN,
                )
            }
        },
        120000,
    )
})
