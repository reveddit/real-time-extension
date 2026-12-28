// Checks go by whoever is signed in to Reddit and keep that account's lists
// (monitoring.ts addMissingUserLists), but only an install, Connect and old
// Reddit's pages subscribe an account, five at most. One signed in later on new
// Reddit got its notifications, while the icon's count stayed empty and History,
// where they lead, said nothing had changed (O1 of 0.0.6.3's max review). So
// every place that goes through the accounts takes those with lists too
// (storage.ts trackedThings).
//
// Each row below is one such place, on one install: made as u/carol, with
// u/alice signed in since, whom nothing subscribed. A new such place gets a row,
// and one that counts what's unseen gets a row further down too, for an account
// that hasn't been signed in for long.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { __resetStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { lastEffects, openHistory, openPage } from '../mocks/extension-page.js'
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
import { getUnseenBacklogItemIds, maybeFireBacklogSummary } from '../../src/src/monitoring'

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
// The accounts' rows, with their counts
const popupRows = async (...args) => {
    const { document } = await openPopup(...args)
    const names = () =>
        Array.from(document.querySelectorAll('a'))
            .map(a => a.textContent.replace('›', ''))
            .filter(text => /^(alice|carol|followed)\d/.test(text))
    await vi.waitFor(() => expect(names()).toContain('followed0 / 0'))
    await new Promise(resolve => setTimeout(resolve, 20))
    return names()
}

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
            expect(await popupRows(SYNC, 'carol')).toEqual(['carol0', 'alice1', 'followed0 / 0'])
            expect(await popupRows(SYNC, null)).toEqual(['alice1', 'followed0 / 0'])
            expect(await popupRows(SYNC, 'alice')).toEqual(['alice1', 'followed0 / 0'])
            expect(await popupRows(seen, 'carol')).toEqual(['carol0', 'followed0 / 0'])
        },
    ],
    [
        'History shows its changes with their words, under its name',
        async () => {
            const { document } = await openHistory({ sync: SYNC, local: LOCAL })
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
        'its page on reveddit.com does so where one it shows removed was collapsed before, or its parent removed',
        async () => {
            const one = { c: NOW - 600, u: true }
            const lists = ['collapsed_u_alice', 'orphaned_u_alice']
            for (const list of lists) __getSyncStorage()[list] = { [GONE]: { ...one }, t1_up: { ...one } }
            await markIDsAsSeenHere('alice', true, { [GONE]: NOW - 600 }, {}, {}, {})
            for (const list of lists) {
                expect(__getSyncStorage()[list]).toEqual({ [GONE]: { ...one, u: false }, t1_up: one })
            }
        },
    ],
    [
        "its page on reveddit.com adds nothing that no check has recorded, nor does one subscribed's",
        async () => {
            const LISTS = ['removed', 'approved', 'locked', 'unlocked']
            const shown = LISTS.map(list => ({ [`t1_${list}`]: NOW - 600 }))
            for (const user of ['alice', 'carol']) await markIDsAsSeenHere(user, true, ...shown)
            const ids = user => LISTS.map(list => Object.keys(__getSyncStorage()[`${list}_u_${user}`]))
            expect(ids('alice')).toEqual([[GONE], [], [], []])
            expect(ids('carol')).toEqual([[], [], [], []])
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
    await lastEffects()
    globalThis.chrome = CHROME
    globalThis.location = LOCATION
})

describe('an account signed in after the install, on new Reddit', () => {
    it.each(rows)('%s', async (_, run) => {
        await run()
    })
})

// Lists outlive an account's use: only the one signed in is checked, and before
// 0.0.3.2 every one subscribed was. Counted by its lists alone, an account left
// for years came up on the icon and in the popup as if just changed (the user,
// 12-24). So one not signed in counts for 30 days after its last change
// (storage.ts isCounted). Each row below is a place that counts.
describe("an account's unseen changes count while it's signed in, and for 30 days after its last", () => {
    const DAY = 24 * 3600
    const changedDaysAgo = days => ({
        ...SYNC,
        removed_u_alice: { [GONE]: { c: NOW - 400 * DAY, u: true, p: 't3_post' } },
        changes_u_alice: [
            { i: 't1_before', o: NOW - 399 * DAY, g: REMOVED, n: 0 },
            { i: GONE, o: NOW - days * DAY, g: REMOVED, n: 0 },
        ],
    })
    const places = {
        'the icon': async (sync, signedIn) => {
            __resetStorage(sync, { ...LOCAL, last_logged_in_user: signedIn })
            const badge = vi.spyOn(chrome.action, 'setBadgeText')
            updateBadgeUnseenCount()
            await vi.waitFor(() => expect(badge).toHaveBeenCalled())
            return badge.mock.lastCall[0].text === '1'
        },
        "the popup's row": async (sync, signedIn) => (await popupRows(sync, signedIn)).includes('alice1'),
        'the note of older removals': async (sync, signedIn) => {
            __resetStorage(sync, { last_logged_in_user: signedIn, backlog_summary: { installedAt: Date.now() } })
            const told = vi.spyOn(chrome.notifications, 'create')
            await maybeFireBacklogSummary(sync)
            return told.mock.calls.length === 1
        },
    }
    it.each(
        Object.keys(places).flatMap(place => [
            [place, 'signed in', 'alice', 300, true],
            [place, "that isn't", 'carol', 29, true],
            [place, "that isn't", 'carol', 31, false],
            [place, 'with nobody known to be', null, 29, true],
            [place, 'with nobody known to be', null, 31, false],
        ]),
    )('%s, for an account %s (%s), %i days after: %s', async (place, _, signedIn, days, counted) => {
        expect(await places[place](changedDaysAgo(days), signedIn)).toBe(counted)
    })

    it('stay in History after that, and go with "mark all as seen"', async () => {
        const { document } = await openHistory({ sync: changedDaysAgo(300), local: LOCAL })
        await vi.waitFor(() => expect(document.body.textContent).toContain('words of mine'))
        globalThis.chrome = CHROME
        __resetStorage(changedDaysAgo(300), { ...LOCAL, last_logged_in_user: 'carol' })
        await markEverythingAsSeen()
        expect(unseen(__getSyncStorage())).toBe(0)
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
