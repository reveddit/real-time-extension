// An account others can't see (the shadowban signature, lookup-status.ts): when
// it was first noticed, over the checks after that one, and its one
// notification, once a second check at least ten minutes on finds it too (the
// owner, 12-25).

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __resetStorage, __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import {
    getHiddenSince,
    HIDDEN_ACCOUNT_NOTICE,
    isPublicProfileUnavailable,
    notePublicProfileAvailable,
    PUBLIC_PROFILE_UNAVAILABLE_KEY,
    reportPublicProfileShadowban,
} from '../../src/src/lookup-status'
import { lookupItemsByID_fromPublicProfile } from '../../src/src/requests'
import { USER, emptyStatePage, GONE, FEED_OK, meta, installFetch, defaultRoutes } from '../mocks/public-profile.js'
import { res } from '../mocks/responses.js'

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

// A check that finds the account hidden, missing or empty
const found = (missing = true, user = 'alice') =>
    expect(reportPublicProfileShadowban(user, 'missing (404)', missing)).rejects.toThrow('profile_publicly_empty')
const later = minutes => vi.setSystemTime(Date.now() + minutes * MINUTE)
const NOTICE = [HIDDEN_ACCOUNT_NOTICE, 'Only you can see your Reddit account. It may be shadowbanned.']

describe('an account others can’t see', () => {
    it('keeps the time it was first noticed, over later checks and between missing and empty', async () => {
        await found()
        later(1)
        await found(false)
        later(3 * 24 * 60)
        await found()
        expect(await getHiddenSince('alice')).toBe(START)
        expect(await getHiddenSince('Alice')).toBe(START)
        expect(await getHiddenSince('bob')).toBeUndefined()
    })

    it('is missing to the bridge only when its profile is a 404, not when it lists nothing', async () => {
        await found(false)
        expect(await isPublicProfileUnavailable('alice')).toBe(false)
        later(1)
        await found()
        expect(await isPublicProfileUnavailable('alice')).toBe(true)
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

    it('takes the time an earlier version kept', async () => {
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

    it('keeps the first time over an empty profile whose items are read on their own pages first', async () => {
        // A comment whose community's class isn't known, gone from its own page
        const unclassed = meta(GONE, { class_unknown: true })
        installFetch([...empty, ...defaultRoutes().filter(([url]) => !url.startsWith('/user/'))])
        await expect(check([GONE], [unclassed])).rejects.toThrow('profile_publicly_empty')
        later(15)
        await expect(check([GONE], [unclassed])).rejects.toThrow('profile_publicly_empty')
        expect(await getHiddenSince(USER)).toBe(START)
        expect(notified).toEqual([NOTICE])
    })

    it('keeps it over a check that couldn’t read the profile, and ends it at one that did', async () => {
        installFetch(empty)
        await expect(check([GONE], [meta(GONE)])).rejects.toThrow('profile_publicly_empty')
        globalThis.fetch = async () => res(403, 'BLOCK')
        await expect(check([GONE], [meta(GONE)])).rejects.toThrow('invalid')
        expect(await getHiddenSince(USER)).toBe(START)
        // Past the rest its route takes after a refusal
        later(7 * 60)
        installFetch(defaultRoutes())
        await check([FEED_OK], [meta(FEED_OK)])
        expect(await getHiddenSince(USER)).toBeUndefined()
    })
})
