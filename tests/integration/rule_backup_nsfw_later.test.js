// A comment whose thread is marked NSFW after others could see it is no
// removal, and nothing is wrong with the checks. So from then on nothing is
// told of it, no warning is up at any check, such as that removals can't be
// confirmed or that the second account isn't answering, no read of its page
// counts toward one, and that page is read at most once in 6 hours. That's no
// more than round 4 read it: every 6 hours signed out in a community with NSFW
// threads on the list, else every half hour. Round 6 marked it as one others
// could see and took its page saying nothing for its removal, so the warning
// stayed up as long as it was on the list (the runs review's A). Its thread
// marked NSFW, no view lists it any more, and its own page is Reddit's over-18
// page, for the second account too, as for one with mature content off. Checked
// on whole checks of the backup (own-pages.ts), where every comment read from
// the person's pages is of unknown class, with the logged-out view and with a
// second account on its pages, at default settings, with "pick up new ones at
// every check" on, and at checks 15 minutes apart: for a comment the views
// listed and one hidden on the profile, in a community with an NSFW thread on
// the person's list (the hint, review 3's F4) and in one without.
//
// Signed out in such a community the hint alone is enough: a page that says
// nothing and that the extension doesn't know for the over-18 page is taken
// for it. Elsewhere that page is a failed read for a comment others could see,
// as it may be its removal (rule_backup_listed_missing.test.js).

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { checkAt, commentOf, DAY, MIN, setUp, tearDown, USER } from '../mocks/backup-checks.js'
import { ownListKey } from '../../src/src/own-pages'

// When the comment's thread is marked NSFW, in minutes from the first check
const MARKED = 20

// The comment, made 100 minutes before the run on a thread of its own, one in
// r/pics everyone sees, and with the hint one the JSON knew for NSFW, in the
// first's community. Each has its stored record, so each is in every check's
// lookup.
const C = 't1_cm1'
const PUB = 't1_pub1'
const TAGGED = 't1_tag1'
const record = (created, p, s) => ({ t: 'words', o: 1, c: Math.floor(created / 1000), n: 0, r: 0, p, s })
const world = ({ hint, hidden, page }) => ({
    comments: T0 => {
        const before = t => t < T0 + MARKED * MIN
        return [
            commentOf(C, T0 - 100 * MIN, {
                subreddit: 'mixed',
                post: 't3_mix001',
                shown: t => !hidden && before(t),
                own: t => (before(t) ? 'live' : page),
            }),
            commentOf(PUB, T0 - 3 * DAY),
            ...(hint
                ? [
                      commentOf(TAGGED, T0 - 5 * DAY, {
                          subreddit: 'mixed',
                          post: 't3_mix002',
                          shown: false,
                          own: 'gate',
                      }),
                  ]
                : []),
        ]
    },
    local: T0 => ({
        items_u_alice: {
            [C]: record(T0 - 100 * MIN, 't3_mix001', 'mixed'),
            [PUB]: record(T0 - 3 * DAY, 't3_abc123', 'pics'),
            ...(hint && { [TAGGED]: record(T0 - 5 * DAY, 't3_mix002', 'mixed') }),
        },
        [ownListKey(USER)]: {
            id: 't2_alice1',
            items: hint
                ? [
                      {
                          name: TAGGED,
                          created_utc: Math.floor((T0 - 5 * DAY) / 1000),
                          permalink: `/r/mixed/comments/mix002/a_title/${TAGGED.slice(3)}/`,
                          over_18: true,
                      },
                  ]
                : [],
        },
    }),
})

const ROWS = [
    ['listed until then, no hint', { page: 'gate' }],
    ['hidden on the profile, no hint', { page: 'gate', hidden: true }],
    ['listed until then, the hint', { page: 'gate', hint: true }],
    ['hidden on the profile, the hint', { page: 'gate', hidden: true, hint: true }],
    ['listed until then, no hint, its page as of 2025', { page: 'gate2025' }],
    ['listed until then, the hint, a page the extension does not know', { page: 'notree', hint: true, out: true }],
    [
        'hidden on the profile, the hint, a page the extension does not know',
        { page: 'notree', hidden: true, hint: true, out: true },
    ],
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

const streaks = () => [
    __getLocalStorage().absent_verify_consecutive_failures,
    __getLocalStorage().viewer_thread_consecutive_failures?.failures,
]

describe.each(CONTEXTS)('%s', (_, context) => {
    it.each(ROWS.filter(([, row]) => !row.out || !context.viewer))(
        '%s: nothing told, no warning at any check, no read counted toward one, and its page read once in 6 hours',
        async (__, row) => {
            await setUp({ ...context, ...world(row) })
            const warned = []
            const counted = []
            const reads = { before: 0, after: [] }
            // Under 6 hours from its first read since, which comes up to 15
            // minutes late where only its own page shows it
            const until = context.interval === 15 ? 375 : 245
            for (let m = 0; m <= until; m += context.interval) {
                await checkAt(m)
                const warning = __getLocalStorage().error_status
                if (warning) warned.push([m, warning])
                if (streaks().some(Boolean)) counted.push(m)
                const read = globalThis.fetch.mock.calls.some(([url]) => String(url).includes(`/${C.slice(3)}`))
                if (read && m < MARKED) reads.before++
                else if (read) reads.after.push(m)
            }
            expect(__getSyncStorage().changes_u_alice || []).toEqual([])
            expect(warned).toEqual([])
            expect(counted).toEqual([])
            // Its own page showed it where no view did, as each check read it
            expect(reads.before > 0).toBe(!!row.hidden)
            const list = __getLocalStorage()[ownListKey(USER)].items
            expect(list.find(item => item.name === C)).toMatchObject(
                context.viewer ? { fromPage: true, listedBy: 'bob' } : { fromPage: true, listedOut: true },
            )
            expect(reads.after, `read at minutes ${reads.after.join(', ')}`).toHaveLength(1)
        },
        60000,
    )
})
