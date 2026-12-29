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
// Signed out, one computer alone keeps two such answers of a post, from when
// others' list showed it and from when it didn't. Where that list showed a
// removed one again, the older said live, so it was told approved, and removed
// once more up to two hours later (the max review of 0.0.6.9). Now its page is
// read again at once (isBeforeRemoval), and the next read of it waits for longer.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { checkAt, commentOf, MIN, tearDown, USER } from '../mocks/backup-checks.js'
import { listOf, postOf, quickReads, setUpTabs, SMALL } from '../mocks/backup-tabs.js'
import { APPROVED, LOCKED, REMOVED } from '../../src/src/common'
import { OWN_PAGES_KEY, ownListKey } from '../../src/src/own-pages'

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
const play = async ({ item, json, viewer, other = false, locks = false, by, isListed, back = BACK, seenFields }) => {
    const [id, age, listed] = ITEMS[item]
    const isComment = id.startsWith('t1_')
    let T0
    const minute = () => (Date.now() - T0) / MIN
    const taken = () => minute() >= TAKEN && minute() < back
    const shown = isListed ? () => isListed(minute()) : listed
    const theirs = () =>
        Object.assign(
            (isComment ? commentOf : postOf)(id, T0 - age, {
                shown,
                own: () => (taken() ? 'removed' : 'live'),
                locked: () => locks && minute() >= LOCK,
                by: () => (taken() ? by : undefined),
            }),
            seenFields && { seenFields: () => (taken() ? seenFields : {}) },
        )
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

    // Of a post others never see, only the person's own view can say that its
    // removal is over. The other computer's JSON showed the removal (a: 1), and
    // this one's profile pages may not: its card may lack the mark, and its own
    // page may have been read before. This one told it approved two checks later,
    // and the two went on contradicting each other (max review of 0.0.6.9).
    const cards = { 'shows the removal': true, 'doesn’t': false }
    const nsfw = Object.keys(cards).flatMap(card => Object.keys(VIEWS).map(view => [card, view]))
    it.each(nsfw)(
        'an NSFW post whose card on their profile pages %s, %s: stands till those show it up',
        async (card, view) => {
            const id = 't3_gone'
            for (const back of [Infinity, BACK]) {
                let T0
                const taken = () => Date.now() >= T0 + TAKEN * MIN && Date.now() < T0 + back * MIN
                await setUpTabs({
                    interval: EVERY,
                    viewer: VIEWS[view],
                    comments: start => [commentOf('t1_here', (T0 = start) - HOUR)],
                    posts: () => {
                        const post = postOf(id, T0 - 60 * HOUR, {
                            shown: false,
                            own: () => (taken() ? 'removed' : 'live'),
                        })
                        return [Object.assign(post, { nsfw: true, marked: () => cards[card] && taken() })]
                    },
                })
                const sync = __getSyncStorage()
                for (let check = 0; check <= LAST; check += EVERY) {
                    if (check === RECORDED) {
                        sync.removed_u_alice[id] = { ...sync.approved_u_alice[id], u: true, a: 1 }
                        delete sync.approved_u_alice[id]
                        sync.changes_u_alice.push({ i: id, o: (T0 + check * MIN) / 1000, g: REMOVED, n: null })
                    }
                    await checkAt(check)
                }
                const told = sync.changes_u_alice.map(({ g, o }) => [g, Math.floor((o - T0 / 1000) / 60)])
                // Its card is read at every check here, and its own page once an hour,
                // a check after BACK
                const read = BACK + (cards[card] ? 0 : EVERY)
                expect(told).toEqual([[REMOVED, RECORDED], ...(back === BACK ? [[APPROVED, read + EVERY]] : [])])
            }
        },
    )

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

// A post marked removed on this computer's list stays so till a page of theirs
// says otherwise, at worst its own page in the older posts' turn, days later.
// The other computer told it approved meanwhile, and this one, its own count
// begun before, told it removed again, every two hours for as long as the mark
// stood (max review of 0.0.6.9). Now its own page, read as the count goes on,
// takes the mark off.
it.each(Object.keys(VIEWS))(
    'a post the other computer told approved, marked removed here: told no more, %s',
    async view => {
        const id = 't3_gone'
        // Newer ones, so its card isn't on the first page
        const posts = T0 => [
            ...[4, 3, 2, 1].map(n => postOf(`t3_new${n}`, T0 - (5 - n) * HOUR)),
            postOf(id, T0 - 60 * HOUR),
        ]
        const comments = T0 => [commentOf('t1_here', T0 - HOUR)]
        await setUpTabs({
            interval: 1,
            viewer: VIEWS[view],
            firstPage: SMALL,
            comments,
            posts,
            local: T0 => {
                const lists = listOf({ comments, posts }, T0)
                const marked = lists[ownListKey(USER)].items.find(item => item.name === id)
                Object.assign(marked, { is_robot_indexable: false, removed_by_category: 'moderator' })
                const record = { t: 'A post', o: 1, c: marked.created_utc, n: 0, r: 2, s: 'pics' }
                return { ...lists, items_u_alice: { [id]: record } }
            },
        })
        const sync = __getSyncStorage()
        const now = Date.now() / 1000
        sync.approved_u_alice[id] = { c: now - 60 * 3600, u: true }
        sync.changes_u_alice.push(
            { i: id, o: now - 7200, g: REMOVED, n: null },
            { i: id, o: now - 60, g: APPROVED, n: 2 },
        )
        for (let check = 0; check <= 150; check++) await checkAt(check)
        expect(sync.changes_u_alice.map(({ g }) => g)).toEqual([REMOVED, APPROVED])
    },
)

// A comment's own page shows its author a removed one as any other, and none of
// Reddit's mark, by which the other computer may have told its removal
it('a comment’s own page, read as its removal is counted, doesn’t say it’s up again', async () => {
    const id = 't1_gone'
    const goneAfter = at => ({ shown: t => t < at, own: t => (t < at ? 'live' : 'removed') })
    await setUpTabs({
        interval: 1,
        comments: T0 => [commentOf('t1_here', T0 - HOUR), commentOf(id, T0 - 2 * HOUR, goneAfter(T0 + 2 * MIN))],
        posts: T0 => [postOf('t3_here', T0 - HOUR)],
    })
    const kept = () => __getLocalStorage()[ownListKey(USER)].items.find(({ name }) => name === id)
    for (const check of [0, 1]) await checkAt(check)
    const before = kept()
    for (const check of [2, 3]) await checkAt(check)
    expect(__getLocalStorage()[OWN_PAGES_KEY].seen).toHaveProperty(id)
    expect(kept()).toEqual(before)
})

it('a post’s removal that this computer told from its author’s own view ends as soon as that view says so', async () => {
    const { told } = await play({ item: 'a post under two days old, still listed', json: true, by: 'moderator' })
    expect(told).toEqual([
        [REMOVED, TAKEN + 2 * EVERY],
        [APPROVED, BACK + EVERY],
    ])
})

describe.each(Object.keys(LISTS))('a post that others’ list drops and shows again, the list from %s', list => {
    const post = { item: 'a post under two days old, still listed', json: LISTS[list] }

    it.each(Object.keys(VIEWS))('still removed, %s: that’s told once, and no approval', async view => {
        const isListed = at => at < TAKEN || at >= 40
        const { told } = await play({ ...post, viewer: VIEWS[view], isListed, back: Infinity })
        expect(told).toEqual([[REMOVED, TAKEN + 2 * EVERY]])
    })

    // Its page said live while it was off the list for one check, which counts
    // for hours at its age. The removal is found by the next read of it listed,
    // two hours after the first.
    it('off it for one check, and once more while it’s removed: no approval is told', async () => {
        const isListed = at => at < EVERY || (at >= TAKEN && at < 200)
        const { told } = await play({ ...post, isListed, back: Infinity })
        expect(told).toEqual([[REMOVED, 120 + 2 * EVERY]])
    })

    // Reddit's JSON marks a removed post that the second account still lists, so its
    // removal is told with no read of it. The live one from the check whose list
    // lacked it was older, and counted again once the post was off the list.
    it('off it for one check, then marked removed on a second account’s JSON, then off it: no approval is told', async () => {
        const isListed = at => at < EVERY || (at >= TAKEN && at < 40)
        const seenFields = { is_robot_indexable: false, removed_by_category: 'moderator' }
        const { told } = await play({ ...post, viewer: 'json', isListed, seenFields, back: Infinity })
        expect(told).toEqual([[REMOVED, TAKEN + 2 * EVERY]])
    })

    it('approved: that’s told at once, by a read that takes the place of the next', async () => {
        const { reads, told } = await play({ ...post, isListed: at => at < TAKEN || at >= BACK })
        expect(told).toEqual([
            [REMOVED, TAKEN + 2 * EVERY],
            [APPROVED, BACK + EVERY],
        ])
        // Every two hours but for the one at BACK, and those that count the removal
        expect(reads).toEqual([0, TAKEN, TAKEN + EVERY, TAKEN + 2 * EVERY, BACK, 240, 360])
    })
})
