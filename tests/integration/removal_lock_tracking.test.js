// Removal tracking and lock tracking share one local record per item, and
// moderators often remove and lock together. Each must come out as if the other
// weren't there: an approval registers while the item stays locked, and a lock
// counts nothing toward a removal's confirmation.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage, __getSyncStorage, __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { limitLocalStorage, localBytes } from '../mocks/full-storage.js'
import { _checkForChanges_thing_byId } from '../../src/src/monitoring.ts'
import { getObjectNamesForThing } from '../../src/src/storage.ts'
import { REMOVED, APPROVED, LOCKED, UNLOCKED, DELETED } from '../../src/src/common.ts'

const USER = 'someuser'
const OTHER = 'other'
const ID = 't1_item'
const CREATED = Math.floor(Date.now() / 1000) - 600
const SUBSCRIBED_FROM_REDDIT = 0
const SUBSCRIBED_FROM_NA = 2
const SEEN_COUNT = 2
// REMOVAL_CONFIRMATION_THRESHOLD is random for each extension instance
const MIN_CONFIRMATION = 3
const MAX_CONFIRMATION = 5
const STORED_ITEM = { t: 'text', o: 1, c: CREATED, n: 0, r: 0 }

const keysOf = thing => getObjectNamesForThing(thing, thing !== OTHER)
const localKey = thing => (thing === OTHER ? 'items_other' : `items_u_${thing}`)

const resetStorage = ({ removal = true, lock = true, notifyRemoval = true, notifyLock = true } = {}) => {
    const init = {
        options: {
            seen_count: SEEN_COUNT,
            interval: 1,
            removal_status: { track: removal, notify: notifyRemoval },
            lock_status: { track: lock, notify: notifyLock },
        },
        user_subscriptions: { [USER]: true },
        other_subscriptions: {},
    }
    for (const thing of [USER, OTHER]) {
        for (const key of Object.values(keysOf(thing))) init[key] = key.startsWith('changes') ? [] : {}
    }
    __resetStorage(init)
}

// The item is on these lists and has this saved record, as an earlier check left it
const seed = (lists, record = STORED_ITEM, thing = USER) => {
    for (const list of lists) __getSyncStorage()[keysOf(thing)[list]][ID] = { c: CREATED, u: false }
    __getLocalStorage()[localKey(thing)] = { [ID]: record }
}

// One check of these lookup results, reading storage fresh as each cycle does
const lookup = async (results, thing, subscribedFrom, itemLookup) => {
    await _checkForChanges_thing_byId(
        results.map(result => result.name),
        thing,
        thing !== OTHER,
        structuredClone(__getSyncStorage()),
        subscribedFrom,
        itemLookup,
        results.map(result => ({ data: { ...result } })),
    )
    await new Promise(resolve => setImmediate(resolve))
}

// The author's own view always shows the comment; the lookup's result shows
// what others see
const check = async (
    { removed = false, locked = false, created = CREATED },
    thing = USER,
    subscribedFrom = SUBSCRIBED_FROM_NA,
) => {
    const authItem = { name: ID, author: USER, body: 'text', created_utc: created, link_id: 't3_post', locked }
    const result = removed ? { ...authItem, author: '[deleted]', body: '[removed]' } : authItem
    await lookup([result], thing, subscribedFrom, thing === OTHER ? {} : { [ID]: authItem })
}

const list = (name, thing = USER) => Object.keys(__getSyncStorage()[keysOf(thing)[name]])
const announced = () => (__getLocalStorage().notification_log || []).map(entry => entry.message)
const subjectOf = thing => (thing === OTHER ? 'A comment you follow' : 'Your comment')

// Checks until the item reaches the list, and how many it took
const checksUntilListed = async (name, observation, thing = USER) => {
    let checks = 0
    while (!list(name, thing).length && checks <= MAX_CONFIRMATION) {
        await check(observation, thing)
        checks++
    }
    return checks
}

beforeEach(() => {
    resetStorage()
})

describe('an item both tracks are watching', () => {
    it('registers an approval while the item stays locked', async () => {
        seed(['removed', 'locked'])
        for (let i = 0; i < SEEN_COUNT; i++) await check({ locked: true })
        expect(list('removed')).toEqual([])
        expect(list('approved')).toEqual([ID])
        expect(list('locked')).toEqual([ID])
        expect(announced()).toEqual(['Your comment was reapproved.'])
    })

    it('registers an approval that comes with a lock, then confirms the lock', async () => {
        seed(['removed'])
        for (let i = 0; i < SEEN_COUNT; i++) await check({ locked: true })
        expect(list('approved')).toEqual([ID])
        expect(list('locked')).toEqual([])
        expect(await checksUntilListed('locked', { locked: true })).toBeLessThanOrEqual(MAX_CONFIRMATION)
        expect(announced()).toEqual(['Your comment was reapproved.', 'Your comment was locked.'])
    })

    it('does not count checks of a locked, live item toward a removal', async () => {
        seed(['locked'])
        for (let i = 0; i < MAX_CONFIRMATION; i++) await check({ locked: true })
        await check({ removed: true, locked: true })
        expect(list('removed')).toEqual([])
        expect(announced()).toEqual([])
    })

    it('makes a locked item wait for the whole removal confirmation', async () => {
        seed(['locked'])
        for (let i = 0; i < MAX_CONFIRMATION; i++) await check({ locked: true })
        const checks = await checksUntilListed('removed', { removed: true, locked: true })
        expect(checks).toBeGreaterThanOrEqual(MIN_CONFIRMATION)
        expect(checks).toBeLessThanOrEqual(MAX_CONFIRMATION)
        expect(announced()).toEqual(['Your comment was removed.'])
    })

    it('gives a lock its own confirmation while the item shows live', async () => {
        seed([])
        const checks = await checksUntilListed('locked', { locked: true })
        expect(checks).toBeGreaterThanOrEqual(MIN_CONFIRMATION)
        expect(checks).toBeLessThanOrEqual(MAX_CONFIRMATION)
    })

    it('announces a removal and a lock seen together in one notification', async () => {
        seed([])
        await checksUntilListed('removed', { removed: true, locked: true })
        expect(list('removed')).toEqual([ID])
        expect(list('locked')).toEqual([ID])
        expect(announced()).toEqual(['Your comment was removed and locked.'])
    })

    it('announces an approval and an unlock seen together in one notification', async () => {
        seed(['removed', 'locked'])
        for (let i = 0; i < SEEN_COUNT; i++) await check({})
        expect(list('approved')).toEqual([ID])
        expect(list('unlocked')).toEqual([ID])
        expect(announced()).toEqual(['Your comment was reapproved and unlocked.'])
    })

    it('unlocks an item that stays removed, then counts its approval from the start', async () => {
        seed(['removed', 'locked'])
        for (let i = 0; i < SEEN_COUNT; i++) await check({ removed: true })
        expect(list('unlocked')).toEqual([ID])
        expect(list('removed')).toEqual([ID])

        await check({})
        expect(list('removed')).toEqual([ID])
        await check({})
        expect(list('approved')).toEqual([ID])
    })

    it('starts an approval over when the removal shows again, and an unlock when the lock does', async () => {
        seed(['removed', 'locked'])
        await check({})
        await check({ removed: true, locked: true })
        await check({})
        expect(list('removed')).toEqual([ID])
        expect(list('locked')).toEqual([ID])
        expect(announced()).toEqual([])
    })

    it('saves the approved text when the lock pass runs after it', async () => {
        seed(['removed', 'locked'], { ...STORED_ITEM, t: 'text before the edit' })
        for (let i = 0; i < SEEN_COUNT; i++) await check({ locked: true })
        expect(__getLocalStorage()[localKey(USER)][ID].t).toBe('text')
    })

    it.each([USER, OTHER])(
        'writes nothing for %s when a recorded removal and lock read the same again, and counts nothing',
        async thing => {
            const record = { ...STORED_ITEM, lr: 4, ...(thing === OTHER && { r: 7 }) }
            seed(['removed', 'locked'], record, thing)
            const set = vi.spyOn(browserMock.storage.local, 'set')
            for (let i = 0; i < 3; i++) await check({ removed: true, locked: true }, thing)
            expect(set.mock.calls.filter(([items]) => localKey(thing) in items)).toEqual([])
            expect(__getLocalStorage()[localKey(thing)][ID]).toEqual(record)
        },
    )

    it("writes once where another computer told one's own item's removal as it was being counted here, to start that count over", async () => {
        seed(['removed', 'locked'], { ...STORED_ITEM, r: 2, lr: 4 })
        const set = vi.spyOn(browserMock.storage.local, 'set')
        for (let i = 0; i < 3; i++) await check({ removed: true, locked: true })
        expect(set.mock.calls.filter(([items]) => localKey(USER) in items)).toHaveLength(1)
        expect(__getLocalStorage()[localKey(USER)][ID]).toEqual({ ...STORED_ITEM, lr: 4 })
    })
})

describe('a followed item', () => {
    it('records the lock of an item followed from its own page on that first check, as already seen', async () => {
        await check({ locked: true }, OTHER, SUBSCRIBED_FROM_REDDIT)
        expect(__getSyncStorage()[keysOf(OTHER).locked][ID].u).toBe(false)
        await check({ locked: true }, OTHER)
        expect(announced()).toEqual([])
    })

    it('keeps the saved record of a removed comment when it is unlocked', async () => {
        const saved = { ...STORED_ITEM, t: 'the text before its removal', p: 't3_saved', s: 'saved' }
        seed(['removed', 'locked'], saved, OTHER)
        for (let i = 0; i < SEEN_COUNT; i++) await check({ removed: true }, OTHER)
        expect(list('unlocked', OTHER)).toEqual([ID])
        expect(announced()).toEqual(['A comment you follow was unlocked.'])
        expect(__getLocalStorage()[localKey(OTHER)][ID]).toMatchObject({ t: saved.t, p: saved.p, s: saved.s })
    })

    it('saves the current text of a live comment when it is unlocked', async () => {
        seed(['locked'], { ...STORED_ITEM, t: 'text before the edit' }, OTHER)
        for (let i = 0; i < SEEN_COUNT; i++) await check({}, OTHER)
        expect(list('unlocked', OTHER)).toEqual([ID])
        expect(__getLocalStorage()[localKey(OTHER)][ID].t).toBe('text')
    })

    // Reddit names the author of a comment it took down itself, and marks it so;
    // without the mark its notice is what the author typed over their words
    it.each([
        ['keeps the words of a comment Reddit took down', { removal_reason: 'legal' }, 'its words'],
        ['saves what its author made of them, Reddit’s notice too,', {}, '[ Removed by Reddit ]'],
    ])('%s when it is unlocked', async (_, marks, words) => {
        seed(['locked'], { ...STORED_ITEM, t: 'its words' }, OTHER)
        const item = { name: ID, author: USER, created_utc: CREATED, link_id: 't3_post', ...marks }
        for (let i = 0; i < SEEN_COUNT; i++) {
            await lookup([{ ...item, body: '[ Removed by Reddit ]' }], OTHER, SUBSCRIBED_FROM_NA, {})
        }
        expect(list('unlocked', OTHER)).toEqual([ID])
        expect(__getLocalStorage()[localKey(OTHER)][ID].t).toBe(words)
    })
})

describe('records saved by earlier versions', () => {
    it('carries on from a count an earlier version saved', async () => {
        seed(['removed'], { ...STORED_ITEM, n: SEEN_COUNT - 1 })
        await check({})
        expect(list('approved')).toEqual([ID])
    })

    it('loads a record with no counts at all', async () => {
        const { t, o, c } = STORED_ITEM
        seed(['removed', 'locked'], { t, o, c })
        for (let i = 0; i < SEEN_COUNT; i++) await check({ locked: true })
        expect(list('approved')).toEqual([ID])
    })

    it('finishes an unlock begun before the counts were separated', async () => {
        seed(['locked'], { ...STORED_ITEM, n: SEEN_COUNT - 1 })
        for (let i = 0; i < SEEN_COUNT; i++) await check({})
        expect(list('unlocked')).toEqual([ID])
    })

    it('drops a removal count that a lock inflated, the first time the item shows live', async () => {
        seed(['locked'], { ...STORED_ITEM, r: 40 })
        await check({ locked: true })
        expect(await checksUntilListed('removed', { removed: true, locked: true })).toBeGreaterThanOrEqual(
            MIN_CONFIRMATION,
        )
    })
})

describe('what a notification says', () => {
    const OLD_CREATED = CREATED - 5 * 24 * 60 * 60
    const comment = (name, created_utc, fields) => ({
        name,
        author: USER,
        body: 'text',
        created_utc,
        link_id: 't3_post',
        locked: false,
        ...fields,
    })
    const REMOVED_FIELDS = { author: '[deleted]', body: '[removed]' }
    const backlogRemoval = comment('t1_old', OLD_CREATED, REMOVED_FIELDS)
    const recentRemoval = comment('t1_removed', CREATED, REMOVED_FIELDS)
    const recentLock = comment('t1_locked', CREATED, { locked: true })
    const recentDeletion = comment('t1_deleted', CREATED, { author: '[deleted]', body: '[deleted]' })
    // First seen, so nothing waits for a confirmation
    const firstCheck = items => lookup(items, OTHER, SUBSCRIBED_FROM_NA, {})
    const notifiedIds = () => (__getLocalStorage().notification_log || []).map(entry => entry.itemIds)

    it('leaves out a backlog removal beside a recent lock', async () => {
        await firstCheck([backlogRemoval, recentLock])
        expect(announced()).toEqual(['A comment you follow was locked.'])
        expect(list('removed', OTHER)).toEqual([backlogRemoval.name])
    })

    it('leaves out a backlog removal beside a recent deletion, which the same pass finds', async () => {
        await firstCheck([backlogRemoval, recentDeletion])
        expect(announced()).toEqual(['A comment you follow was deleted.'])
    })

    it('leaves out a backlog deletion beside a recent removal', async () => {
        await firstCheck([{ ...recentDeletion, created_utc: OLD_CREATED }, recentRemoval])
        expect(announced()).toEqual(['A comment you follow was removed.'])
    })

    it('names an older approval beside a recent removal, as an earlier check saw its removal', async () => {
        seed(['removed'], { ...STORED_ITEM, n: SEEN_COUNT - 1 }, OTHER)
        await firstCheck([comment(ID, OLD_CREATED), recentRemoval])
        expect(list('approved', OTHER)).toEqual([ID])
        expect(announced()).toEqual(['A comment you follow was removed. A comment you follow was reapproved.'])
    })

    it('names and counts recent changes of both tracks', async () => {
        await firstCheck([recentRemoval, recentLock])
        expect(announced()).toEqual(['A comment you follow was removed. A comment you follow was locked.'])
        expect(notifiedIds()).toEqual([[recentRemoval.name, recentLock.name]])
    })

    it('does not count a lock whose notifications are off', async () => {
        resetStorage({ notifyLock: false })
        await firstCheck([recentRemoval, recentLock])
        expect(announced()).toEqual(['A comment you follow was removed.'])
        expect(notifiedIds()).toEqual([[recentRemoval.name]])
    })

    it('does not count a removal whose notifications are off', async () => {
        resetStorage({ notifyRemoval: false })
        await firstCheck([recentRemoval, recentLock])
        expect(announced()).toEqual(['A comment you follow was locked.'])
        expect(notifiedIds()).toEqual([[recentLock.name]])
    })

    it('stays quiet when the only recent change is one whose notifications are off', async () => {
        resetStorage({ notifyLock: false })
        await firstCheck([backlogRemoval, recentLock])
        expect(announced()).toEqual([])
        expect(list('locked', OTHER)).toEqual([recentLock.name])
    })

    it('calls a lock on a deleted comment a lock', async () => {
        await firstCheck([{ ...recentDeletion, locked: true }])
        expect(announced()).toEqual(['A comment you follow was deleted and locked.'])
        expect(__getSyncStorage()[keysOf(OTHER).changes].map(change => change.g)).toEqual([DELETED, LOCKED])
    })

    it('stays quiet about the backlog alone', async () => {
        await firstCheck([backlogRemoval, comment('t1_oldlock', OLD_CREATED, { locked: true })])
        expect(announced()).toEqual([])
    })

    const post = (name, fields) => ({
        name,
        author: USER,
        title: 'title',
        selftext: 'text',
        created_utc: CREATED,
        locked: false,
        ...fields,
    })
    const inCommunity = (subreddit, ...names) =>
        names.map(name => (name.startsWith('t3_') ? post(name, { subreddit }) : comment(name, CREATED, { subreddit })))
    const removedAs = item =>
        item.name.startsWith('t3_') ? { ...item, is_robot_indexable: false } : { ...item, ...REMOVED_FIELDS }
    // A first look at the account's own items, which its own view shows live
    const ownFirstCheck = (shown, live = shown) =>
        lookup(shown, USER, SUBSCRIBED_FROM_NA, Object.fromEntries(live.map(item => [item.name, item])))
    const ownRemovals = items => ownFirstCheck(items.map(removedAs), items)

    it.each([
        ['a comment and its community', [['AskHistorians', 't1_a']], 'Your comment in r/AskHistorians was removed.'],
        [
            'comments in one community',
            [['AskHistorians', 't1_a', 't1_b', 't1_c']],
            '3 of your comments in r/AskHistorians were removed.',
        ],
        [
            'posts and comments in two',
            [
                ['pics', 't3_a'],
                ['news', 't1_b'],
            ],
            '2 of your posts and comments in r/pics and r/news were removed.',
        ],
        [
            'how many communities, past two',
            [
                ['pics', 't1_a', 't1_b'],
                ['news', 't1_c'],
                ['AskHistorians', 't1_d'],
            ],
            '4 of your comments in 3 communities were removed.',
        ],
        ['a post on a profile', [['u_someuser', 't3_a']], 'Your post in u/someuser was removed.'],
    ])('names %s', async (_, groups, message) => {
        await ownRemovals(groups.flatMap(([subreddit, ...names]) => inCommunity(subreddit, ...names)))
        expect(announced()).toEqual([message])
    })

    it('counts what a person follows', async () => {
        await firstCheck(inCommunity('news', 't1_a', 't1_b', 't1_c').map(removedAs))
        expect(announced()).toEqual(['3 comments you follow in r/news were removed.'])
    })

    it("leaves the communities out when one item's isn't known", async () => {
        await ownRemovals([...inCommunity('pics', 't1_a'), comment('t1_b', CREATED)])
        expect(announced()).toEqual(['2 of your comments were removed.'])
    })

    it('gives each set of changes its own sentence', async () => {
        const comments = inCommunity('AskHistorians', 't1_a', 't1_b')
        const locked = post('t3_c', { subreddit: 'pics', locked: true })
        await ownFirstCheck([...comments.map(removedAs), locked], [...comments, locked])
        expect(announced()).toEqual([
            '2 of your comments in r/AskHistorians were removed. Your post in r/pics was locked.',
        ])
    })

    it('names an item with two changes once, in the title of the product', async () => {
        await ownFirstCheck(
            [{ ...removedAs(inCommunity('pics', 't3_a')[0]), locked: true }],
            [post('t3_a', { subreddit: 'pics', locked: true })],
        )
        const [entry] = __getLocalStorage().notification_log
        expect(entry).toMatchObject({
            title: 'reveddit real-time',
            message: 'Your post in r/pics was removed and locked.',
        })
        expect(entry.itemIds).toEqual(['t3_a'])
    })
})

// The 48 hours after posting quiet only a first look, so that a new install,
// account or follow isn't flooded with its history. A change after the first
// look is told whatever the item's age.
describe('a change after the first look', () => {
    const DAY_MS = 24 * 60 * 60 * 1000
    const OLD = CREATED - 3 * 24 * 60 * 60
    const twoDaysLater = () => vi.setSystemTime(Date.now() + 2 * DAY_MS)
    const unseen = (name, thing = USER) => __getSyncStorage()[keysOf(thing)[name]][ID]?.u

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] })
    })
    afterEach(() => {
        vi.useRealTimers()
    })

    it.each([USER, OTHER])('tells of a removal two days after the item of %s was seen live', async thing => {
        await check({}, thing)
        twoDaysLater()
        await checksUntilListed('removed', { removed: true }, thing)
        expect(announced()).toEqual([`${subjectOf(thing)} was removed.`])
    })

    it('tells of a lock two days after the item was seen unlocked', async () => {
        await check({})
        twoDaysLater()
        await checksUntilListed('locked', { locked: true })
        expect(announced()).toEqual(['Your comment was locked.'])
    })

    it('tells of an approval two days after the removal it told of', async () => {
        await check({ removed: true })
        twoDaysLater()
        for (let i = 0; i < SEEN_COUNT; i++) await check({})
        expect(announced()).toEqual(['Your comment was removed.', 'Your comment was reapproved.'])
    })

    it.each([USER, OTHER])('only counts on the badge an older removal the first look of %s finds', async thing => {
        await check({ removed: true, created: OLD }, thing)
        expect(list('removed', thing)).toEqual([ID])
        expect(unseen('removed', thing)).toBe(true)
        expect(announced()).toEqual([])
    })

    it('tells of the approval of an older item whose removal a first look found', async () => {
        await check({ removed: true, created: OLD })
        for (let i = 0; i < SEEN_COUNT; i++) await check({ created: OLD })
        expect(list('approved')).toEqual([ID])
        expect(announced()).toEqual(['Your comment was reapproved.'])
    })

    it('stays quiet about an older removal trimmed from its list and found again', async () => {
        // Its record outlives the list's entry (fitStatusLists)
        seed([], { ...STORED_ITEM, c: OLD })
        expect(await checksUntilListed('removed', { removed: true, created: OLD })).toBeGreaterThanOrEqual(
            MIN_CONFIRMATION,
        )
        expect(announced()).toEqual([])
    })

    it("doesn't flood an account added with older removals, and tells of the next one", async () => {
        const names = ['t1_a', 't1_b', 't1_c', 't1_d', ID]
        const authItem = name => ({ name, author: USER, body: 'text', created_utc: OLD, link_id: 't3_post' })
        const itemLookup = Object.fromEntries(names.map(name => [name, authItem(name)]))
        const read = removed =>
            lookup(
                names.map(name =>
                    removed.includes(name)
                        ? { ...authItem(name), author: '[deleted]', body: '[removed]' }
                        : authItem(name),
                ),
                USER,
                SUBSCRIBED_FROM_NA,
                itemLookup,
            )
        await read(['t1_a', 't1_b', 't1_c', 't1_d'])
        expect(list('removed').sort()).toEqual(['t1_a', 't1_b', 't1_c', 't1_d'])
        expect(announced()).toEqual([])
        for (let i = 0; i < MAX_CONFIRMATION; i++) await read(names)
        expect(list('removed')).toContain(ID)
        expect(announced()).toEqual(['Your comment was removed.'])
    })
})

// Every record is written at once, the counts of a removal among them, and Chrome
// and Edge refuse a write past 10 MB (storage.ts saveItems)
describe('an account whose long posts leave the browser no room for one more', () => {
    it('is still told of a removal, and keeps the new post whole', async () => {
        const text = 'word '.repeat(8000)
        const chapter = (name, o) => [name, { t: 'A chapter', b: text, o, c: CREATED, n: 0, r: 0 }]
        seed(['approved'])
        Object.assign(
            __getLocalStorage()[localKey(USER)],
            Object.fromEntries([chapter('t3_one', 2), chapter('t3_two', 3)]),
        )
        limitLocalStorage(localBytes() + 1000)
        const common = { author: USER, created_utc: CREATED, subreddit: 'test' }
        const next = { ...common, name: 't3_next', title: 'The next one', selftext: text, is_robot_indexable: true }
        const mine = { ...common, name: ID, body: 'text', link_id: 't3_post' }
        const gone = { ...mine, author: '[deleted]', body: '[removed]' }
        for (let i = 0; i < MAX_CONFIRMATION; i++) {
            await lookup([next, gone], USER, SUBSCRIBED_FROM_NA, { [ID]: mine, t3_next: next })
        }
        expect(list('removed')).toEqual([ID])
        expect(announced()).toEqual(['Your comment in r/test was removed.'])
        const { t3_one: one, t3_two: two, t3_next: last } = __getLocalStorage()[localKey(USER)]
        expect([one, two, last].map(({ b }) => b.length)).toEqual([10000, 10000, 40000])
    })

    // The list gives each post whole, which is no edit of one that was cut
    it('leaves the ones it cut alone at the checks after that, until their author edits one', async () => {
        const text = 'word '.repeat(8000)
        const chapter = name => ({
            author: USER,
            created_utc: CREATED,
            subreddit: 'test',
            name,
            title: 'A chapter',
            selftext: text,
            is_robot_indexable: true,
        })
        const listed = ['t3_one', 't3_two', 't3_next'].map(chapter)
        const read = items =>
            lookup(items, USER, SUBSCRIBED_FROM_NA, Object.fromEntries(items.map(item => [item.name, item])))
        const kept = () => __getLocalStorage()[localKey(USER)]
        const lengths = () => ['t3_one', 't3_two', 't3_next'].map(name => kept()[name]?.b.length)
        seed(['approved'])
        await read(listed.slice(0, 2))
        const set = limitLocalStorage(localBytes() + 1000)
        await read(listed)
        const cut = lengths()
        expect(cut.filter(length => length === 10000).length).toBeGreaterThan(0)
        set.mockClear()
        for (let i = 0; i < 3; i++) await read(listed)
        expect(set.mock.calls.filter(([items]) => localKey(USER) in items)).toEqual([])
        expect(lengths()).toEqual(cut)

        // Nor after a check that saw it removed once, which its record counts
        const edited = listed[cut.indexOf(10000)]
        const gone = { ...edited, selftext: '[removed]', removed_by_category: 'moderator', is_robot_indexable: false }
        const whole = Object.fromEntries(listed.map(item => [item.name, item]))
        await lookup([...listed.filter(item => item !== edited), gone], USER, SUBSCRIBED_FROM_NA, whole)
        expect(kept()[edited.name].r).toBe(1)
        await read(listed)
        expect(lengths()).toEqual(cut)
        expect(set.mock.settledResults.map(({ type }) => type)).not.toContain('rejected')

        edited.selftext = `As edited: ${text}`
        await read(listed)
        expect(kept()[edited.name].b).toMatch(/^As edited: /)
    })

    // Up to 0.0.6.6 every text was kept to its first 10,000 characters
    it('completes one an older version kept the start of', async () => {
        const text = 'word '.repeat(8000)
        const one = { author: USER, created_utc: CREATED, subreddit: 'test', name: 't3_one', title: 'A chapter' }
        seed(['approved'])
        const record = { t: 'A chapter', b: text.slice(0, 10000), o: 2, c: CREATED, n: 0, r: 0 }
        __getLocalStorage()[localKey(USER)].t3_one = record
        const whole = { ...one, selftext: text, is_robot_indexable: true }
        await lookup([whole], USER, SUBSCRIBED_FROM_NA, { t3_one: whole })
        expect(__getLocalStorage()[localKey(USER)].t3_one.b).toBe(text)
    })
})

describe('each track compared with the other switched off', () => {
    const TRACKS = { removal: ['removed', 'approved'], lock: ['locked', 'unlocked'] }
    const CHANGE_TYPES = { removal: [REMOVED, APPROVED], lock: [LOCKED, UNLOCKED] }

    // Repeatable runs of each state, some shorter and some longer than any count
    const generator = seed => () => (seed = (seed * 48271) % 2147483647) / 2147483647
    const runs = (next, length) => {
        const states = []
        for (let state = next() < 0.5; states.length < length; state = !state) {
            states.push(...Array(1 + Math.floor(next() * 2 * MAX_CONFIRMATION)).fill(state))
        }
        return states.slice(0, length)
    }

    const trackState = (track, thing) => {
        const sync = __getSyncStorage()
        const keys = keysOf(thing)
        return {
            lists: TRACKS[track].map(name => sync[keys[name]]),
            changes: sync[keys.changes].filter(change => CHANGE_TYPES[track].includes(change.g)).map(c => [c.g, c.n]),
        }
    }
    const run = async (observations, thing, tracksOn) => {
        resetStorage(tracksOn)
        const states = []
        for (const observation of observations) {
            await check(observation, thing)
            states.push({ removal: trackState('removal', thing), lock: trackState('lock', thing) })
        }
        return states
    }
    const trail = (states, track) => states.map(state => state[track])

    it.each([USER, OTHER])('holds for repeatable histories of %s', async thing => {
        for (let history = 1; history <= 12; history++) {
            const next = generator(history)
            const length = 8 * MAX_CONFIRMATION
            const removedStates = runs(next, length)
            const lockedStates = runs(next, length)
            const observations = removedStates.map((removed, i) => ({ removed, locked: lockedStates[i] }))

            const both = await run(observations, thing, { removal: true, lock: true })
            const removalAlone = await run(observations, thing, { removal: true, lock: false })
            const lockAlone = await run(observations, thing, { removal: false, lock: true })

            expect(trail(both, 'removal')).toEqual(trail(removalAlone, 'removal'))
            expect(trail(both, 'lock')).toEqual(trail(lockAlone, 'lock'))
        }
    })
})
