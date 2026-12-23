// Checks go by whoever is signed in to Reddit and keep that account's lists
// (monitoring.ts addMissingUserLists), but only an install, Connect and old
// Reddit's pages subscribe an account, five at most. One signed in later on new
// Reddit got its notifications, while the icon's count stayed empty and History,
// where they lead, said nothing had changed (O1 of 0.0.6.3's max review). So
// every place that goes through the accounts takes those with lists too
// (storage.ts trackedThings).
//
// Each row below is one such place, on one install: made as u/carol, with
// u/alice signed in since, whom nothing subscribed. A new such place gets a row.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { __resetStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { openPage } from '../mocks/extension-page.js'
import { checkAt, commentOf, MIN, tearDown } from '../mocks/backup-checks.js'
import { quickReads, setUpTabs } from '../mocks/backup-tabs.js'
import { PRODUCT_NAME, REMOVED } from '../../src/src/common'
import {
    FOLLOWED_NOTIFICATION,
    getAllChanges,
    getSubscribedUsers_withSeenAndUnseenIDs,
    getUserInit,
    markEverythingAsSeen,
    markIDsAsSeenHere,
    updateBadgeUnseenCount,
} from '../../src/src/storage'
import { getUnseenBacklogItemIds } from '../../src/src/monitoring'

const NOW = Math.floor(Date.now() / 1000)
const GONE = 't1_gone'
const SYNC = {
    options: { removal_status: { track: true, notify: true }, lock_status: { track: true, notify: true } },
    user_subscriptions: { carol: true },
    user_unsubscriptions: {},
    other_subscriptions: {},
    ...getUserInit('carol'),
    ...getUserInit('alice'),
    removed_u_alice: { [GONE]: { c: NOW - 600, u: true, p: 't3_post' } },
    changes_u_alice: [{ i: GONE, o: NOW - 300, g: REMOVED, n: 0 }],
    removed_other: {},
}
const LOCAL = {
    last_logged_in_user: 'alice',
    items_u_alice: { [GONE]: { t: 'words of mine', c: NOW - 600, p: 't3_post', o: NOW - 300, n: 0, r: 0 } },
}
const unseen = sync => Object.values(sync.removed_u_alice).filter(item => item.u).length

const openPopup = (sync = SYNC, signedIn = 'alice') =>
    openPage(
        () => {
            vi.stubGlobal('__LATEST_RELEASE__', null)
            vi.stubGlobal('fetch', () => new Promise(() => {}))
            chrome.tabs.query = (query, callback) => Promise.resolve([]).then(callback)
            return import('../../src/src/popup.tsx')
        },
        sync,
        { ...LOCAL, last_logged_in_user: signedIn },
    )
const openHistory = () =>
    openPage(
        () => {
            globalThis.window.location = { search: '' }
            vi.stubGlobal('localStorage', { getItem: () => '1' })
            return import('../../src/src/history.tsx')
        },
        SYNC,
        LOCAL,
    )

const rows = [
    [
        "the icon counts its unseen changes, and the icon's tooltip says so",
        async () => {
            const badge = vi.spyOn(chrome.action, 'setBadgeText')
            const title = vi.spyOn(chrome.action, 'setTitle')
            updateBadgeUnseenCount()
            await vi.waitFor(() => expect(title).toHaveBeenCalled())
            expect(badge).toHaveBeenLastCalledWith({ text: '1' })
            expect(title).toHaveBeenLastCalledWith({ title: `${PRODUCT_NAME}: 1 change you haven't seen` })
        },
    ],
    [
        'the popup shows its count beside its name',
        async () => {
            const { document } = await openPopup()
            const row = () => Array.from(document.querySelectorAll('a')).find(a => a.textContent.startsWith('alice'))
            await vi.waitFor(() => expect(row()?.children[1].textContent).toBe('1'))
        },
    ],
    [
        'the popup shows its count too while another account is signed in, or none, until they are seen',
        async () => {
            const seen = { ...SYNC, removed_u_alice: { [GONE]: { ...SYNC.removed_u_alice[GONE], u: false } } }
            const rowsOf = async (...args) => {
                const { document } = await openPopup(...args)
                const names = () =>
                    Array.from(document.querySelectorAll('a'))
                        .map(a => a.textContent.replace('›', ''))
                        .filter(text => /^(alice|carol|followed)\d/.test(text))
                await vi.waitFor(() => expect(names()).toContain('followed0 / 0'))
                await new Promise(resolve => setTimeout(resolve, 20))
                return names()
            }
            expect(await rowsOf(SYNC, 'carol')).toEqual(['carol0', 'alice1', 'followed0 / 0'])
            expect(await rowsOf(SYNC, null)).toEqual(['alice1', 'followed0 / 0'])
            expect(await rowsOf(SYNC, 'alice')).toEqual(['alice1', 'followed0 / 0'])
            expect(await rowsOf(seen, 'carol')).toEqual(['carol0', 'followed0 / 0'])
        },
    ],
    [
        'History shows its changes with their words, under its name',
        async () => {
            const { document } = await openHistory()
            await vi.waitFor(() => expect(document.querySelector('.md-body')?.textContent.trim()).toBe('words of mine'))
            expect(document.body.textContent).toContain('comment by u/alice')
        },
    ],
    [
        '"mark all as seen" marks its changes seen',
        async () => {
            await markEverythingAsSeen()
            expect(unseen(__getSyncStorage())).toBe(0)
        },
    ],
    [
        'the note of older removals counts its own',
        async () => {
            const storage = structuredClone(SYNC)
            storage.removed_u_alice[GONE].c = NOW - 3 * 24 * 3600
            expect(getUnseenBacklogItemIds(storage)).toEqual([GONE])
        },
    ],
    [
        "its page on reveddit.com marks what it shows seen, and a stranger's page keeps nothing",
        async () => {
            expect(await markIDsAsSeenHere('alice', true, { [GONE]: NOW - 600 }, {}, {}, {})).toBe(true)
            expect(unseen(__getSyncStorage())).toBe(0)
            expect(await markIDsAsSeenHere('stranger', true, { t1_theirs: NOW - 600 }, {}, {}, {})).toBe(false)
            expect(__getSyncStorage()).not.toHaveProperty('removed_u_stranger')
        },
    ],
    [
        "its page on reveddit.com adds nothing that no check has recorded, as one subscribed's does",
        async () => {
            const LISTS = ['removed', 'approved', 'locked', 'unlocked']
            const shown = LISTS.map(list => ({ [`t1_${list}`]: NOW - 600 }))
            for (const user of ['alice', 'carol']) await markIDsAsSeenHere(user, true, ...shown)
            const ids = user => LISTS.map(list => Object.keys(__getSyncStorage()[`${list}_u_${user}`]))
            expect(ids('alice')).toEqual([[GONE], [], [], []])
            expect(ids('carol')).toEqual(LISTS.map(list => [`t1_${list}`]))
        },
    ],
    [
        'Reddit and reveddit.com pages hear of it as of any account followed',
        async () => {
            const users = await new Promise(resolve => getSubscribedUsers_withSeenAndUnseenIDs(resolve))
            expect(Object.keys(users)).toEqual(['carol', 'alice', FOLLOWED_NOTIFICATION])
        },
    ],
]

// The pages load fresh modules over a chrome and a location of their own
const CHROME = globalThis.chrome
const LOCATION = globalThis.location
beforeEach(() => __resetStorage(SYNC, LOCAL))
afterEach(async () => {
    // A test that ends just after a render leaves React a task that reads window
    await new Promise(resolve => setTimeout(resolve, 20))
    globalThis.chrome = CHROME
    globalThis.location = LOCATION
})

describe('an account signed in after the install, on new Reddit', () => {
    it.each(rows)('%s', async (_, run) => {
        await run()
    })
})

// The same from the start: nothing in backup-checks.js's install subscribes u/alice
describe('a check made for an account nothing subscribed', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] })
        quickReads()
    })
    afterEach(() => {
        vi.useRealTimers()
        vi.unstubAllGlobals()
        tearDown()
    })

    it('tells its removal, and leaves it on the icon and in History', async () => {
        const told = vi.spyOn(chrome.notifications, 'create')
        const badge = vi.spyOn(chrome.action, 'setBadgeText')
        const created = T0 => T0 - 60 * MIN
        await setUpTabs({
            json: true,
            comments: T0 => [
                commentOf(GONE, created(T0), { shown: false, own: 'removed' }),
                commentOf('t1_here', created(T0) - MIN),
            ],
            // Missing at enough checks before for this one to tell it
            local: T0 => ({
                items_u_alice: { [GONE]: { t: 'words of mine', c: created(T0) / 1000, p: 't3_abc123', n: 0, r: 9 } },
            }),
        })
        await checkAt(0)
        expect(told.mock.calls.map(([id]) => id.split('|')[0])).toEqual(['alice'])
        expect(__getSyncStorage().user_subscriptions).toEqual({})
        await vi.waitFor(() => expect(badge).toHaveBeenLastCalledWith({ text: '1' }))
        const changes = await new Promise(resolve => getAllChanges(resolve))
        expect(changes.alice?.map(change => [change.i, change.g])).toEqual([[GONE, REMOVED]])
    })

    it('tells a removal its page on reveddit.com showed before enough checks had seen it', async () => {
        const told = vi.spyOn(chrome.notifications, 'create')
        let removed
        await setUpTabs({
            json: true,
            comments: T0 => {
                removed = T0 + MIN / 2
                return [
                    commentOf(GONE, T0 - 60 * MIN, {
                        shown: now => now < removed,
                        own: now => (now < removed ? 'live' : 'removed'),
                    }),
                    commentOf('t1_here', T0 - 61 * MIN),
                ]
            },
        })
        for (const minute of [0, 1]) await checkAt(minute)
        expect(told).not.toHaveBeenCalled()
        await markIDsAsSeenHere('alice', true, { [GONE]: NOW - 3600 }, {}, {}, {})
        for (const minute of [2, 3, 4, 5, 6]) await checkAt(minute)
        expect(told.mock.calls.map(([id]) => id.split('|')[0])).toEqual(['alice'])
        expect(__getSyncStorage().changes_u_alice.map(change => [change.i, change.g])).toEqual([[GONE, REMOVED]])
    })
})
