// An account others can't see (the shadowban signature, lookup-status.ts): when
// it was first noticed, over the checks after that one, and its one
// notification, once a second check at least ten minutes on finds it too (the
// owner, 12-25). A profile that loads and lists nothing is none of that: its
// items may each have been removed (the max review's first finding, 12-26).

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __resetStorage, __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import {
    getHiddenAccount,
    HIDDEN_ACCOUNT_NOTICE,
    isPublicProfileUnavailable,
    notePublicProfileAvailable,
    PUBLIC_PROFILE_UNAVAILABLE_KEY,
    reportPublicProfileShadowban,
} from '../../src/src/lookup-status'
import { PRODUCT_NAME } from '../../src/src/common'
import { lookupItemsByID_fromPublicProfile } from '../../src/src/requests'
import { USER, emptyStatePage, GONE, FEED_OK, meta, installFetch, defaultRoutes } from '../mocks/public-profile.js'
import { res } from '../mocks/responses.js'

const getHiddenSince = async user => (await getHiddenAccount(user))?.hiddenSince

const MINUTE = 60 * 1000
const START = Date.UTC(2026, 11, 23, 9)
let notified
beforeEach(() => {
    __resetStorage({}, {})
    vi.useFakeTimers({ toFake: ['Date'], now: START })
    notified = []
    vi.spyOn(chrome.notifications, 'create').mockImplementation((id, options, done) => {
        notified.push([id.split('|')[0], options.message])
        done?.(id)
    })
})
afterEach(() => vi.useRealTimers())

// A check that finds the account hidden, and one that finds its profile empty
const found = (user = 'alice') =>
    expect(reportPublicProfileShadowban(user, 'missing (404)', true)).rejects.toThrow('profile_publicly_empty')
const foundEmpty = () =>
    expect(reportPublicProfileShadowban('alice', 'empty', false)).rejects.toThrow('profile_publicly_empty')
const later = minutes => vi.setSystemTime(Date.now() + minutes * MINUTE)
const noticeFor = user => [
    HIDDEN_ACCOUNT_NOTICE + user,
    'Only you can see your Reddit account. It may be shadowbanned.',
]
const NOTICE = noticeFor('alice')

describe('an account others can’t see', () => {
    it('keeps the time it was first noticed, over later checks', async () => {
        await found()
        later(1)
        await found()
        later(3 * 24 * 60)
        await found()
        expect(await getHiddenSince('alice')).toBe(START)
        expect(await getHiddenSince('Alice')).toBe(START)
        expect(await getHiddenSince('bob')).toBeUndefined()
    })

    it('is one whose profile is a 404, not one that lists nothing', async () => {
        for (let i = 0; i < 3; i++) {
            await foundEmpty()
            expect(await getHiddenSince('alice')).toBeUndefined()
            expect(await isPublicProfileUnavailable('alice')).toBe(false)
            later(15)
        }
        await found()
        expect(await isPublicProfileUnavailable('alice')).toBe(true)
        expect(await getHiddenSince('alice')).toBe(START + 45 * MINUTE)
        expect(notified).toEqual([])
    })

    // A first time ahead of now would be shown, and hold the notification back
    it('counts from now once a clock that was ahead is put right', async () => {
        await found()
        later(-8 * 60)
        await found()
        expect(await getHiddenSince('alice')).toBe(START - 8 * 60 * MINUTE)
        later(10)
        await found()
        expect(await getHiddenSince('alice')).toBe(START - 8 * 60 * MINUTE)
        expect(notified).toEqual([NOTICE])
    })

    it('starts afresh once a check has seen it', async () => {
        await found()
        later(20)
        await notePublicProfileAvailable('alice')
        expect(await getHiddenSince('alice')).toBeUndefined()
        later(20)
        await found()
        expect(await getHiddenSince('alice')).toBe(START + 40 * MINUTE)
        expect(notified).toEqual([])
    })

    it('isn’t ended by a check of another account', async () => {
        await found()
        await notePublicProfileAvailable('bob')
        expect(await getHiddenSince('alice')).toBe(START)
    })

    // As someone with two switches between them
    it('keeps its own time, and its one notification, beside another that’s hidden', async () => {
        for (let i = 0; i < 4; i++) {
            await found('alice')
            later(5)
            await found('Bob')
            later(5)
        }
        expect(await getHiddenSince('alice')).toBe(START)
        expect(await getHiddenSince('bob')).toBe(START + 5 * MINUTE)
        expect(notified).toEqual([NOTICE, noticeFor('Bob')])
        await notePublicProfileAvailable('ALICE')
        expect(await getHiddenSince('alice')).toBeUndefined()
        expect(await getHiddenSince('bob')).toBe(START + 5 * MINUTE)
        await notePublicProfileAvailable('bob')
        expect(__getLocalStorage()).not.toHaveProperty(PUBLIC_PROFILE_UNAVAILABLE_KEY)
    })

    it('takes the time an earlier version kept, of the one account it did', async () => {
        const kept = { user: 'Alice', t: START, since: START - 5 * MINUTE, told: true }
        __getLocalStorage()[PUBLIC_PROFILE_UNAVAILABLE_KEY] = kept
        expect(await isPublicProfileUnavailable('alice')).toBe(true)
        await found('bob')
        later(20)
        await found()
        expect(await getHiddenSince('alice')).toBe(START - 5 * MINUTE)
        expect(await getHiddenSince('bob')).toBe(START)
        expect(notified).toEqual([])
        await notePublicProfileAvailable('alice')
        expect(await isPublicProfileUnavailable('alice')).toBe(false)
        expect(await isPublicProfileUnavailable('bob')).toBe(true)
    })

    it('takes the time an earlier version still kept, without when it was first noticed', async () => {
        __getLocalStorage()[PUBLIC_PROFILE_UNAVAILABLE_KEY] = { user: 'alice', t: START - 5 * MINUTE }
        await found()
        expect(await getHiddenSince('alice')).toBe(START - 5 * MINUTE)
    })
})

describe('its notification', () => {
    it('comes once, with the first check ten minutes or more after the one that noticed it', async () => {
        await found()
        for (let i = 0; i < 9; i++) {
            later(1)
            await found()
        }
        expect(notified).toEqual([])
        later(1)
        await found()
        expect(notified).toEqual([NOTICE])
        for (const minutes of [1, 60, 3 * 24 * 60]) {
            later(minutes)
            await found()
        }
        expect(notified).toEqual([NOTICE])
    })

    it('is in the notification log, as those of removals are', async () => {
        await found()
        expect(__getLocalStorage().notification_log).toBeUndefined()
        later(10)
        for (let i = 0; i < 2; i++) await found()
        expect(__getLocalStorage().notification_log).toEqual([
            { ts: START + 10 * MINUTE, id: 'alice', title: PRODUCT_NAME, message: NOTICE[1], source: 'hidden_account' },
        ])
    })

    it('names its account in its ID, for the click on it', async () => {
        await found('Bob_-1')
        later(10)
        await found('Bob_-1')
        expect(notified).toEqual([noticeFor('Bob_-1')])
    })

    it('comes again only for another time others can’t see it', async () => {
        await found()
        later(10)
        await found()
        await notePublicProfileAvailable('alice')
        await found()
        expect(notified).toHaveLength(1)
        later(10)
        await found()
        expect(notified).toEqual([NOTICE, NOTICE])
    })

    it('doesn’t come while notifications of removals are off, and does once they’re on', async () => {
        __getSyncStorage().options = { removal_status: { track: true, notify: false } }
        await found()
        later(30)
        await found()
        expect(notified).toEqual([])
        __getSyncStorage().options = { removal_status: { track: true, notify: true } }
        later(1)
        await found()
        expect(notified).toEqual([NOTICE])
    })
})

// Through the lookup itself, where a clean read of the profile ends it
describe('the lookup', () => {
    const empty = [
        [`/user/${USER}/comments/?sort=new`, emptyStatePage('comments')],
        [`/user/${USER}/submitted/?sort=new`, emptyStatePage('posts')],
    ]
    const check = (ids, metas) =>
        lookupItemsByID_fromPublicProfile(ids, USER, Object.fromEntries(ids.map((id, i) => [id, metas[i]])))
    // Reddit serves the control's profile (lookup-status.ts), and none for them
    const hide = () => {
        globalThis.fetch = async url =>
            String(url).includes('/user/reddit/') ? res(200, emptyStatePage('comments')) : res(404, 'Not Found')
    }
    const warned = () => expect(check([GONE], [meta(GONE)])).rejects.toThrow('profile_publicly_empty')

    // Moderators' removals leave such a profile, as a new account's one comment
    // does: the popup says it appears empty, and no more is said or kept
    it.each([
        ['one of a class others could see', meta(GONE)],
        ['one whose class isn’t known, gone from its own page', meta(GONE, { class_unknown: true })],
    ])('takes no profile that loads for a hidden account: nothing on it but %s', async (_, theirs) => {
        installFetch([...empty, ...defaultRoutes().filter(([url]) => !url.startsWith('/user/'))])
        for (let i = 0; i < 3; i++) {
            await expect(check([GONE], [theirs])).rejects.toThrow('profile_publicly_empty')
            later(15)
        }
        expect(__getLocalStorage().error_status).toBe('profile_publicly_empty')
        expect(__getLocalStorage()).not.toHaveProperty(PUBLIC_PROFILE_UNAVAILABLE_KEY)
        expect(await getHiddenSince(USER)).toBeUndefined()
        expect(notified).toEqual([])
    })

    it('keeps it over a check that couldn’t read the profile, and ends it at one that did', async () => {
        hide()
        await warned()
        expect(await getHiddenSince(USER)).toBe(START)
        globalThis.fetch = async () => res(403, 'BLOCK')
        await expect(check([GONE], [meta(GONE)])).rejects.toThrow('invalid')
        expect(await getHiddenSince(USER)).toBe(START)
        // Past the rest its route takes after a refusal
        later(7 * 60)
        hide()
        await warned()
        expect(await getHiddenSince(USER)).toBe(START)
        expect(notified).toEqual([noticeFor(USER)])
        installFetch(defaultRoutes())
        await check([FEED_OK], [meta(FEED_OK)])
        expect(await getHiddenSince(USER)).toBeUndefined()
    })

    it('ends it at a profile that loads, though with nothing on it', async () => {
        hide()
        await warned()
        installFetch(empty)
        await warned()
        expect(await getHiddenSince(USER)).toBeUndefined()
    })
})
