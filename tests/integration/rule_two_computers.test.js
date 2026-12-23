// Two computers on one browser account share the lists of what's removed, which
// are in synced storage, while what each last read of an item's own page stays
// its own, a 'live' for up to 6 hours. So one computer's 'live' from before a
// removal the other had recorded told it approved two checks later, and the
// other then told it removed once more: up to 3 of 5 removals of someone who
// hides their comments on their profile (low 9 of round 7's runs review).
// Now the removal stands till this computer reads the item again, which it does
// when it would have anyway (page-verify.ts keptVerdict): no read is added,
// whatever the page would say, and a lock is told meanwhile. The same whatever
// the item, whoever reads it for others' view, and wherever the person's own
// list comes from. Whole checks on tests/mocks/backup-tabs.js's fake Reddit,
// the other computer's removal written to synced storage between two of them.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { checkAt, commentOf, MIN, tearDown } from '../mocks/backup-checks.js'
import { postOf, quickReads, setUpTabs } from '../mocks/backup-tabs.js'
import { APPROVED, LOCKED, REMOVED } from '../../src/src/common'

// A removal or lock is told at the third check that sees it: the number, 3 to
// 5, is drawn as monitoring.ts loads
vi.hoisted(() => (Math.random = () => 0.1))

const HOUR = 60 * MIN
// By the minute: removed, recorded by the other computer, locked, approved
// again, and past the six hours this computer keeps a page that says live
const EVERY = 5
const TAKEN = 10
const RECORDED = 25
const LOCK = 30
const BACK = 60
const LAST = 370

const ITEMS = {
    'a comment hidden on the profile': ['t1_gone', 60 * HOUR, false],
    'a post hidden on the profile': ['t3_gone', 60 * HOUR, false],
    'a post under two days old, still listed': ['t3_gone', 40 * HOUR, true],
}
const LISTS = { "Reddit's JSON": true, 'their profile pages': false }
const VIEWS = {
    'signed out': false,
    'with a second account on its pages': true,
    'with a second account on its JSON': 'json',
}
const cases = Object.keys(ITEMS).flatMap(item =>
    Object.keys(LISTS).flatMap(list => Object.keys(VIEWS).map(view => [item, list, view])),
)

// This computer's checks on an item others don't see from TAKEN to BACK: when
// others' view read its own page, and what was told when
const play = async ({ item, json, viewer, other = false, locks = false, by }) => {
    const [id, age, shown] = ITEMS[item]
    const isComment = id.startsWith('t1_')
    let T0
    const minute = () => (Date.now() - T0) / MIN
    const taken = () => minute() >= TAKEN && minute() < BACK
    const theirs = () =>
        (isComment ? commentOf : postOf)(id, T0 - age, {
            shown,
            own: () => (taken() ? 'removed' : 'live'),
            locked: () => locks && minute() >= LOCK,
            by: () => (taken() ? by : undefined),
        })
    await setUpTabs({
        interval: EVERY,
        json,
        viewer,
        comments: start => {
            T0 = start
            return [commentOf('t1_here', T0 - HOUR), ...(isComment ? [theirs()] : [])]
        },
        posts: () => (isComment ? [] : [theirs()]),
    })
    const reads = []
    for (let check = 0; check <= LAST; check += EVERY) {
        if (other && check === RECORDED) {
            const sync = __getSyncStorage()
            sync.removed_u_alice[id] = { ...sync.approved_u_alice[id], u: true }
            delete sync.approved_u_alice[id]
            sync.changes_u_alice.push({ i: id, o: (T0 + check * MIN) / 1000, g: REMOVED, n: null })
        }
        const made = await checkAt(check)
        const ofIt = globalThis.fetch.mock.calls.map(([url]) => String(url).includes(id.slice(3)))
        if (made.some((kind, i) => ofIt[i] && /^(public:item|viewer:(item|json))$/.test(kind))) reads.push(check)
    }
    const told = __getSyncStorage().changes_u_alice.map(({ g, o }) => [g, Math.floor((o - T0 / 1000) / 60)])
    return { reads, told }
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

describe('a removal the other computer recorded', () => {
    it.each(cases)('%s, the list from %s, %s: stands till the next read there would be', async (item, list, view) => {
        const it = { item, json: LISTS[list], viewer: VIEWS[view] }
        const alone = await play(it)
        const { reads, told } = await play({ ...it, other: true })
        expect(alone.told).toEqual([])
        expect(reads).toEqual(alone.reads)
        expect(told).toEqual([
            [REMOVED, RECORDED],
            [APPROVED, reads[1] + EVERY],
        ])
    })

    it.each(Object.keys(VIEWS))('stands as this one tells a later lock of the comment, %s', async view => {
        const it = { item: 'a comment hidden on the profile', json: true, viewer: VIEWS[view], other: true }
        const { reads, told } = await play({ ...it, locks: true })
        expect(told).toEqual([
            [REMOVED, RECORDED],
            [LOCKED, LOCK + 2 * EVERY],
            [APPROVED, reads[1] + EVERY],
        ])
    })
})

it('a post’s removal that this computer told from its author’s own view ends as soon as that view says so', async () => {
    const { told } = await play({ item: 'a post under two days old, still listed', json: true, by: 'moderator' })
    expect(told).toEqual([
        [REMOVED, TAKEN + 2 * EVERY],
        [APPROVED, BACK + EVERY],
    ])
})
