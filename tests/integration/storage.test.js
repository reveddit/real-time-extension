// Integration tests for storage.js.
// Mock the chrome.storage API at the boundary and test storage operations.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, vi } from 'vitest'
import browserMock, { __resetStorage, __getSyncStorage, __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { limitLocalStorage, localBytes } from '../mocks/full-storage.js'
import { REMOVED, APPROVED, LOCKED, UNLOCKED } from '../../src/src/common'

import {
    INTERVAL_DEFAULT,
    SEEN_COUNT_DEFAULT,
    MAX_SUBSCRIPTIONS,
    addLocalStorageItems,
    MAX_OTHER_SUBSCRIPTIONS,
    getObjectNamesForThing,
    getUserInit,
    initStorage,
    subscribeUser,
    subscribeId,
    unsubscribeId,
    markThingAsSeen,
    getIDs_thing,
    getUnseenIDs_thing,
    getAllChanges,
    FOLLOWED_NOTIFICATION,
    getOptions,
    updateOptions,
    recordRateLimitHit,
    clearRateLimitBackoff,
    getRateLimitBackoffRemainingMs,
} from '../../src/src/storage.ts'

// Promisify callback-style functions for cleaner tests
const initStorageP = () => new Promise((resolve) => initStorage(resolve))
const subscribeUserP = (user) =>
    new Promise((resolve, reject) => subscribeUser(user, resolve, reject))
const subscribeIdP = (id) =>
    new Promise((resolve) => subscribeId(id, resolve))
const unsubscribeIdP = (id) =>
    new Promise((resolve) => unsubscribeId(id, resolve))

// Helper: create a full storage init matching what initStorage would produce
function makeStorageInit(overrides = {}) {
    return {
        user_subscriptions: {},
        user_unsubscriptions: {},
        other_subscriptions: {},
        options: {
            interval: INTERVAL_DEFAULT,
            seen_count: SEEN_COUNT_DEFAULT,
            removal_status: { track: true, notify: true },
            lock_status: { track: true, notify: true },
        },
        last_check: null,
        // "other" tracking keys
        changes_other: [],
        removed_other: {},
        approved_other: {},
        locked_other: {},
        unlocked_other: {},
        ...overrides,
    }
}

describe('constants', () => {
    it('has expected change type values', () => {
        expect(REMOVED).toBe(1)
        expect(APPROVED).toBe(2)
        expect(LOCKED).toBe(3)
        expect(UNLOCKED).toBe(4)
    })

    it('has expected defaults', () => {
        expect(INTERVAL_DEFAULT).toBe(1)
        expect(SEEN_COUNT_DEFAULT).toBe(2)
        expect(MAX_SUBSCRIPTIONS).toBe(5)
        expect(MAX_OTHER_SUBSCRIPTIONS).toBe(100)
    })
})

describe('getObjectNamesForThing', () => {
    it('generates correct keys for a user', () => {
        const keys = getObjectNamesForThing('testuser', true)
        expect(keys.changes).toBe('changes_u_testuser')
        expect(keys.removed).toBe('removed_u_testuser')
        expect(keys.approved).toBe('approved_u_testuser')
        expect(keys.locked).toBe('locked_u_testuser')
        expect(keys.unlocked).toBe('unlocked_u_testuser')
    })

    it('generates correct keys for "other"', () => {
        const keys = getObjectNamesForThing('other', false)
        expect(keys.changes).toBe('changes_other')
        expect(keys.removed).toBe('removed_other')
    })
})

describe('getUserInit', () => {
    it('creates tracking keys for a user', () => {
        const init = getUserInit('alice')
        expect(init).toHaveProperty('changes_u_alice')
        expect(init).toHaveProperty('removed_u_alice')
        expect(init).toHaveProperty('approved_u_alice')
        expect(init).toHaveProperty('locked_u_alice')
        expect(init).toHaveProperty('unlocked_u_alice')
        expect(init.changes_u_alice).toEqual([])
        expect(init.removed_u_alice).toEqual({})
    })
})

describe('initStorage', () => {
    beforeEach(() => __resetStorage())

    it('initializes empty storage with defaults', async () => {
        await initStorageP()
        const storage = __getSyncStorage()
        expect(storage.user_subscriptions).toEqual({})
        expect(storage.other_subscriptions).toEqual({})
        expect(storage.options.interval).toBe(INTERVAL_DEFAULT)
        expect(storage.options.removal_status.track).toBe(true)
        expect(storage.changes_other).toEqual([])
    })

    it('does not overwrite existing storage', async () => {
        __resetStorage({ user_subscriptions: { bob: true }, options: { interval: 5 } })
        await initStorageP()
        const storage = __getSyncStorage()
        expect(storage.user_subscriptions).toEqual({ bob: true })
        expect(storage.options.interval).toBe(5)
    })

    // Checks ran, or someone pressed Connect, before anything was set up
    it('adds the defaults to what is stored without options', async () => {
        __resetStorage({ user_subscriptions: { bob: true }, last_check: 1700000000 })
        await initStorageP()
        const storage = __getSyncStorage()
        expect(storage.options.interval).toBe(INTERVAL_DEFAULT)
        expect(storage.other_subscriptions).toEqual({})
        expect(storage.user_subscriptions).toEqual({ bob: true })
        expect(storage.last_check).toBe(1700000000)
    })

    it('writes nothing over storage it could not read', async () => {
        __resetStorage({ user_subscriptions: { bob: true } })
        vi.spyOn(chrome.storage.sync, 'get').mockImplementationOnce((keys, callback) => callback(undefined))
        await initStorageP()
        expect(__getSyncStorage()).toEqual({ user_subscriptions: { bob: true } })
    })
})

describe('subscribeUser', () => {
    beforeEach(() => __resetStorage(makeStorageInit()))

    it('subscribes a user and creates tracking keys', async () => {
        await subscribeUserP('alice')
        const storage = __getSyncStorage()
        expect(storage.user_subscriptions.alice).toBe(true)
        expect(storage.changes_u_alice).toEqual([])
        expect(storage.removed_u_alice).toEqual({})
    })

    it('keeps the lists monitoring already keeps for an account it subscribes', async () => {
        // Monitoring checks whoever is logged in, subscribed or not
        __resetStorage(
            makeStorageInit({
                removed_u_alice: { t1_a: { c: 1, u: false, p: 't3_p' } },
                changes_u_alice: [{ i: 't1_a', o: 2, g: 1 }],
            }),
        )
        await subscribeUserP('alice')
        const storage = __getSyncStorage()
        expect(storage.user_subscriptions.alice).toBe(true)
        expect(storage.removed_u_alice).toEqual({ t1_a: { c: 1, u: false, p: 't3_p' } })
        expect(storage.changes_u_alice).toEqual([{ i: 't1_a', o: 2, g: 1 }])
        expect(storage.approved_u_alice).toEqual({})
    })

    it('rejects when max subscriptions reached', async () => {
        __resetStorage(
            makeStorageInit({
                user_subscriptions: { u1: true, u2: true, u3: true, u4: true, u5: true },
            }),
        )
        await expect(subscribeUserP('u6')).rejects.toMatch(/maximum/)
    })

    it('rejects duplicate subscriptions', async () => {
        __resetStorage(makeStorageInit({ user_subscriptions: { alice: true } }))
        await expect(subscribeUserP('alice')).rejects.toMatch(/already subscribed/)
    })
})

describe('subscribeId / unsubscribeId', () => {
    beforeEach(() => __resetStorage(makeStorageInit()))

    it('subscribes an item by ID', async () => {
        await subscribeIdP('t3_abc123')
        const storage = __getSyncStorage()
        expect(storage.other_subscriptions['t3_abc123']).toBeDefined()
        expect(storage.other_subscriptions['t3_abc123'].t).toBeGreaterThan(0)
    })

    it('unsubscribes an item by ID', async () => {
        __resetStorage(
            makeStorageInit({
                other_subscriptions: { t3_abc: { t: 1000 } },
            }),
        )
        await unsubscribeIdP('t3_abc')
        const storage = __getSyncStorage()
        expect(storage.other_subscriptions['t3_abc']).toBeUndefined()
    })

    it('finishes unsubscribing on Firefox, where a promise-style chrome.runtime.sendMessage returns undefined', async () => {
        __resetStorage(makeStorageInit({ other_subscriptions: { t3_abc: { t: 1000 } } }))
        vi.spyOn(chrome.runtime, 'sendMessage').mockReturnValue(undefined)
        const badge = vi.spyOn(chrome.action, 'setBadgeText')
        await unsubscribeIdP('t3_abc')
        expect(__getSyncStorage().other_subscriptions['t3_abc']).toBeUndefined()
        // Set in place: the background unfollows for a content script, and can't message itself
        await vi.waitFor(() => expect(badge).toHaveBeenCalledWith({ text: '' }))
    })

    it('finishes unsubscribing when the badge message fails', async () => {
        __resetStorage(makeStorageInit({ other_subscriptions: { t3_abc: { t: 1000 } } }))
        vi.spyOn(browserMock.runtime, 'sendMessage').mockRejectedValue(new Error('Receiving end does not exist.'))
        await unsubscribeIdP('t3_abc')
        expect(__getSyncStorage().other_subscriptions['t3_abc']).toBeUndefined()
    })
})

describe('markThingAsSeen', () => {
    it('marks all items for a thing as seen (u=false)', () => {
        const storage = makeStorageInit({
            removed_u_alice: {
                t1_a: { c: 1, u: true },
                t1_b: { c: 2, u: true },
            },
            approved_u_alice: {
                t1_c: { c: 3, u: true },
            },
            locked_u_alice: {},
            unlocked_u_alice: {},
            changes_u_alice: [],
        })
        markThingAsSeen(storage, 'alice', true)
        expect(storage.removed_u_alice.t1_a.u).toBe(false)
        expect(storage.removed_u_alice.t1_b.u).toBe(false)
        expect(storage.approved_u_alice.t1_c.u).toBe(false)
    })

    it('passes over an account without lists, as one unsubscribed since its notification', () => {
        const storage = makeStorageInit({})
        expect(() => markThingAsSeen(storage, 'alice', true)).not.toThrow()
        expect(storage.removed_u_alice).toBeUndefined()
    })
})

describe('getIDs_thing / getUnseenIDs_thing', () => {
    it('separates seen and unseen IDs', () => {
        const storage = makeStorageInit({
            removed_u_bob: {
                t1_x: { c: 1, u: true },
                t1_y: { c: 2, u: false },
            },
            approved_u_bob: {
                t1_z: { c: 3, u: true },
            },
            locked_u_bob: {},
            unlocked_u_bob: {},
        })
        const result = getIDs_thing('bob', true, storage)
        expect(result.unseen.sort()).toEqual(['t1_x', 't1_z'])
        expect(result.seen).toEqual(['t1_y'])
    })

    it('returns empty when no tracked items', () => {
        const storage = makeStorageInit({
            removed_u_empty: {},
            approved_u_empty: {},
            locked_u_empty: {},
            unlocked_u_empty: {},
        })
        const result = getUnseenIDs_thing('empty', true, storage)
        expect(result).toEqual([])
    })

    it('respects track settings — ignores lock tracking when disabled', () => {
        const storage = makeStorageInit({
            removed_u_x: {},
            approved_u_x: { t1_a: { c: 1, u: true } },
            locked_u_x: { t1_b: { c: 2, u: true } },
            unlocked_u_x: {},
        })
        storage.options.lock_status = { track: false }
        const result = getIDs_thing('x', true, storage)
        expect(result.unseen).toEqual(['t1_a'])
    })
})

describe('getAllChanges', () => {
    it('keeps an account named other apart from followed items', async () => {
        const mine = { i: 't1_mine', o: 1, g: REMOVED, n: 0 }
        const followed = { i: 't1_followed', o: 2, g: REMOVED, n: 0 }
        __resetStorage(
            makeStorageInit({
                user_subscriptions: { other: true },
                changes_u_other: [mine],
                changes_other: [followed],
            }),
        )
        const changes = await new Promise(resolve => getAllChanges(resolve))
        expect(changes).toEqual({ other: [mine], [FOLLOWED_NOTIFICATION]: [followed] })
    })
})

describe('rate-limit backoff', () => {
    beforeEach(() => __resetStorage({}, {}))

    it('has no backoff initially', async () => {
        expect(await getRateLimitBackoffRemainingMs()).toBe(0)
    })

    it('backs off exponentially on repeated hits', async () => {
        const first = await recordRateLimitHit()
        const second = await recordRateLimitHit()
        expect(first).toBe(2 * 60 * 1000)
        expect(second).toBe(first * 2)
        expect(await getRateLimitBackoffRemainingMs()).toBeGreaterThan(0)
    })

    it('caps the backoff at the maximum', async () => {
        let wait = 0
        for (let i = 0; i < 12; i++) wait = await recordRateLimitHit()
        expect(wait).toBe(30 * 60 * 1000)
    })

    it('a success after the backoff ran out clears it and resets the level', async () => {
        await recordRateLimitHit()
        await recordRateLimitHit()
        __getLocalStorage().rate_limit_until = Date.now() - 1000
        await clearRateLimitBackoff()
        expect(await getRateLimitBackoffRemainingMs()).toBe(0)
        // next hit starts again from the base delay
        expect(await recordRateLimitHit()).toBe(2 * 60 * 1000)
    })

    it("a success doesn't end a backoff that hasn't run out, even one whose write is still pending", async () => {
        // after an earlier backoff ran out
        __getLocalStorage().rate_limit_level = 1
        __getLocalStorage().rate_limit_until = Date.now() - 1000
        // the way flagIfRateLimited calls it: not awaited
        recordRateLimitHit()
        await clearRateLimitBackoff()
        expect(await getRateLimitBackoffRemainingMs()).toBeGreaterThan(0)
        expect(__getLocalStorage().rate_limit_level).toBe(2)
    })

    it('one started before the clock went back is over, and a success clears it', async () => {
        await recordRateLimitHit()
        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 5 * 60 * 60 * 1000 })
        expect(await getRateLimitBackoffRemainingMs()).toBe(0)
        await clearRateLimitBackoff()
        // So none of it is left once the clock gets there again
        vi.setSystemTime(Date.now() + 5 * 60 * 60 * 1000)
        expect(await getRateLimitBackoffRemainingMs()).toBe(0)
        expect(await recordRateLimitHit()).toBe(2 * 60 * 1000)
    })
})

describe('getOptions / updateOptions', () => {
    beforeEach(() => __resetStorage(makeStorageInit()))

    it('retrieves current options', async () => {
        await getOptions((options) => {
            expect(options.interval).toBe(INTERVAL_DEFAULT)
            expect(options.removal_status.track).toBe(true)
            expect(options.lock_status.notify).toBe(true)
        })
    })

    // The options page saves each change as it's made (12-19)
    it('writes the fields given and keeps the rest as stored', async () => {
        const before = __getSyncStorage().options
        await updateOptions({ interval: 5, removal_status: { track: true, notify: false } })
        expect(__getSyncStorage().options).toEqual({
            ...before,
            interval: 5,
            removal_status: { track: true, notify: false },
        })
    })

    it('lands two changes made at once', async () => {
        await Promise.all([updateOptions({ interval: 3 }), updateOptions({ hide_subscribe: true })])
        expect(__getSyncStorage().options).toMatchObject({ interval: 3, hide_subscribe: true, seen_count: 2 })
    })

    it('drops the retired client id and quarantined-content options', async () => {
        __resetStorage({ options: { interval: 1, custom_clientid: 'mine', monitor_quarantined: true } })
        await updateOptions({ interval: 2 })
        expect(__getSyncStorage().options).toEqual({ interval: 2 })
    })

    it('rejects a write the browser refuses, leaving what was stored', async () => {
        const before = __getSyncStorage().options
        vi.spyOn(browserMock.storage.sync, 'set').mockRejectedValueOnce(new Error('QUOTA_BYTES_PER_ITEM quota exceeded'))
        await expect(updateOptions({ interval: 9 })).rejects.toThrow('quota')
        expect(__getSyncStorage().options).toEqual(before)
    })
})

describe('addLocalStorageItems', () => {
    beforeEach(() => __resetStorage({}, { items_other: { t1_old: { t: 'kept', o: 1 } } }))

    it('adds to what is stored, and settles after the save', async () => {
        const set = browserMock.storage.local.set
        let saved = false
        vi.spyOn(browserMock.storage.local, 'set').mockImplementation(async items => {
            await new Promise(resolve => setTimeout(resolve, 1))
            saved = true
            return set(items)
        })
        await addLocalStorageItems({ t1_new: { t: 'added', o: 2 } }, 'other', false)
        expect(saved).toBe(true)
        expect(__getLocalStorage().items_other).toEqual({
            t1_old: { t: 'kept', o: 1 },
            t1_new: { t: 'added', o: 2 },
        })
    })

    it("doesn't write the whole object again with nothing to add", async () => {
        const set = vi.spyOn(browserMock.storage.local, 'set')
        await addLocalStorageItems({}, 'other', false)
        expect(set).not.toHaveBeenCalled()
    })

    it('keeps the 1,000 last seen when it goes over', async () => {
        const items = {}
        for (let i = 0; i < 1000; i++) items[`t1_${i}`] = { t: 'x', o: 10 + i }
        await addLocalStorageItems(items, 'other', false)
        const stored = __getLocalStorage().items_other
        expect(Object.keys(stored)).toHaveLength(1000)
        expect(stored.t1_old).toBeUndefined()
    })
})

// Chrome and Edge refuse a write past 10 MB, which a few hundred long posts fill
describe('addLocalStorageItems, where the browser has no room for the whole', () => {
    const WHOLE = 40000
    const CUT = 10000
    const post = (o, length = WHOLE) => ({ t: 'A chapter', o, b: 'x'.repeat(length) })
    const lengths = () => Object.values(__getLocalStorage().items_u_alice).map(({ b }) => b?.length)
    // Five posts, the first the oldest, and the room their whole texts take
    beforeEach(() => {
        const items = { t1_old: { t: 'A comment', o: 0 }, t3_short: post(0.5, 9000) }
        for (let i = 1; i <= 5; i++) items[`t3_${i}`] = post(i)
        __resetStorage({}, { items_u_alice: items, other: 'kept' })
    })

    it('keeps the start of the older half’s long texts, and the rest whole', async () => {
        const set = limitLocalStorage(localBytes())
        await addLocalStorageItems({ t3_6: post(6) }, 'alice', true)
        expect(lengths()).toEqual([undefined, 9000, CUT, CUT, CUT, WHOLE, WHOLE, WHOLE])
        expect(set).toHaveBeenCalledTimes(2)
        // So the next one has room
        await addLocalStorageItems({ t3_7: post(7) }, 'alice', true)
        expect(lengths().filter(length => length === WHOLE)).toHaveLength(4)
        expect(set).toHaveBeenCalledTimes(3)
    })

    // A lone half would come back from the browser as another character, and so pass for an edit
    it('cuts no emoji in two', async () => {
        const whole = 'x'.repeat(CUT - 1) + '😀'.repeat(15000)
        Object.values(__getLocalStorage().items_u_alice).forEach(item => (item.b &&= whole))
        limitLocalStorage(localBytes())
        await addLocalStorageItems({ t3_6: post(6) }, 'alice', true)
        const cut = Object.values(__getLocalStorage().items_u_alice).filter(({ x }) => x)
        expect(cut.length).toBeGreaterThan(0)
        for (const { b } of cut) expect(b).toBe('x'.repeat(CUT - 1))
    })

    it('goes on with half of the rest until it fits', async () => {
        limitLocalStorage(110000)
        await addLocalStorageItems({ t1_new: { t: 'Another', o: 6 } }, 'alice', true)
        expect(lengths()).toEqual([undefined, 9000, CUT, CUT, CUT, CUT, WHOLE, undefined])
        expect(__getLocalStorage().other).toBe('kept')
    })

    it('says so where even that doesn’t fit, and leaves what was stored', async () => {
        const before = structuredClone(__getLocalStorage())
        limitLocalStorage(50000)
        await expect(addLocalStorageItems({ t1_new: { t: 'Another', o: 6 } }, 'alice', true)).rejects.toThrow('quota')
        expect(__getLocalStorage()).toEqual(before)
    })

    // Firefox's words for it, where the disk is full
    it('goes by the browser’s own word for it, whichever browser’s', async () => {
        const { set } = browserMock.storage.local
        vi.spyOn(browserMock.storage.local, 'set')
            .mockRejectedValueOnce(
                new Error('QuotaExceededError: storage.local API call exceeded its quota limitations.'),
            )
            .mockImplementation(set)
        await addLocalStorageItems({ t3_6: post(6) }, 'alice', true)
        expect(lengths()).toEqual([undefined, 9000, CUT, CUT, CUT, WHOLE, WHOLE, WHOLE])
    })

    it.each([
        'An unexpected error occurred',
        'IO error: 000123.log: No space left on device (ChromeMethodBFE: 9::WritableFileAppend::8)',
        'Extension context invalidated.',
        'Corruption: block checksum mismatch',
    ])('cuts nothing when a write fails for another reason: %s', async message => {
        const before = structuredClone(__getLocalStorage())
        const { set } = browserMock.storage.local
        const spy = vi
            .spyOn(browserMock.storage.local, 'set')
            .mockRejectedValueOnce(new Error(message))
            .mockImplementation(set)
        await expect(addLocalStorageItems({ t3_6: post(6) }, 'alice', true)).rejects.toThrow(message)
        expect(spy).toHaveBeenCalledTimes(1)
        expect(__getLocalStorage()).toEqual(before)
        await addLocalStorageItems({ t3_6: post(6) }, 'alice', true)
        expect(lengths()).toEqual([undefined, 9000, ...Array(6).fill(WHOLE)])
    })
})
