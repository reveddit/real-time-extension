// What reveddit.com may ask of the user page it loads (0.0.6.6): whether it's
// the visitor's own, and since when others can't see that account. Yes, no or
// unknown, from what monitoring stored, never a name and never a request to
// reddit. Only www.reveddit.com may ask, in Chrome and Edge directly and in
// Firefox through the content script's relay, and a private window's or a
// container's tab learns nothing, as its account isn't the stored one (but
// where every window is private: all_private_firefox.test.js). Nor does any
// once nobody is signed in to reddit, though the name stays stored.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { __resetStorage, __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground, loadedAhead } from '../mocks/background.js'
import { cookie, fill } from '../mocks/cookies.js'
import { HIDDEN_ACCOUNT_NOTICE, PUBLIC_PROFILE_UNAVAILABLE_KEY } from '../../src/src/lookup-status'
import { OWN_ITEMS_CHECK_KEY } from '../../src/src/storage'

// Chrome's path, which loadBackground doesn't keep
const external = []
Object.defineProperty(chrome.runtime, 'onMessageExternal', {
    configurable: true,
    get: () => ({ addListener: fn => external.push(fn), removeListener() {}, hasListener: () => false }),
    set() {},
})
const SITE = 'https://www.reveddit.com/y/alice/'
const TAB = { id: 9, url: SITE, incognito: false, cookieStoreId: 'firefox-default' }
const inChrome = (message, url = SITE) =>
    new Promise(resolve => external.forEach(listener => listener(message, { url, tab: { ...TAB, url } }, resolve)))
const inFirefox = (message, tab = TAB) => background.send(message, { tab, frameId: 0, url: tab.url })
const ask = user => ({ action: 'own-page', user })

let background
beforeAll(async () => {
    background = await loadBackground()
})

const HOUR = 3600 * 1000
const fetched = vi.fn(() => new Promise(() => {}))
beforeEach(() => {
    __resetStorage({}, { last_logged_in_user: 'Alice', [OWN_ITEMS_CHECK_KEY]: { user: 'Alice', ok: Date.now() } })
    fill([cookie('reddit_session', 'alices')])
    chrome.extension.inIncognitoContext = false
    fetched.mockClear()
    globalThis.fetch = fetched
})

describe.each([
    ['in Chrome', inChrome],
    ["through Firefox's relay", inFirefox],
])('whether a user page is the visitor’s own, %s', (_, send) => {
    it('is yes for the account signed in to reddit, however it’s spelled, and no for any other', async () => {
        expect(await send(ask('alice'))).toEqual({ ok: true, own: 'yes' })
        expect(await send(ask('ALICE'))).toEqual({ ok: true, own: 'yes' })
        expect(await send(ask('bob'))).toEqual({ ok: true, own: 'no' })
        expect(fetched).not.toHaveBeenCalled()
    })

    it('is unknown before any check has seen an account', async () => {
        __resetStorage({}, {})
        expect(await send(ask('alice'))).toEqual({ ok: true, own: 'unknown' })
    })

    it('is unknown once nobody is signed in to reddit, whoever was, hidden or not', async () => {
        __getLocalStorage()[PUBLIC_PROFILE_UNAVAILABLE_KEY] = { user: 'Alice', t: Date.now(), since: Date.now() }
        // A cookie reddit gives everyone is no login
        for (const left of [[], [cookie('edgebucket', 'x')]]) {
            fill(left)
            for (const user of ['alice', 'bob']) expect(await send(ask(user))).toEqual({ ok: true, own: 'unknown' })
        }
    })

    it('never says whose page it would be', async () => {
        for (const user of ['bob', 'alice2', '']) expect(JSON.stringify(await send(ask(user)))).not.toMatch(/alice/i)
    })

    it.each([[undefined], [''], ['a b'], ['a'.repeat(31)], [['alice']], [{ user: 'alice' }]])(
        'refuses %j, which names no one',
        async user => expect(await send(ask(user))).toEqual({ ok: false, error: 'bad_request' }),
    )

    it('says since when others can’t see the account, while that’s so', async () => {
        const since = Date.now() - 50 * HOUR
        __getLocalStorage()[PUBLIC_PROFILE_UNAVAILABLE_KEY] = { user: 'Alice', t: Date.now(), since }
        expect(await send(ask('alice'))).toEqual({ ok: true, own: 'yes', hiddenSince: since })
        // And that it's because Reddit suspended it (0.0.6.8)
        const hidden = { t: Date.now(), since }
        __getLocalStorage()[PUBLIC_PROFILE_UNAVAILABLE_KEY] = { alice: { ...hidden, suspended: true }, other: hidden }
        expect(await send(ask('alice'))).toEqual({ ok: true, own: 'yes', hiddenSince: since, suspended: true })
        // Or may be, as Reddit didn't say (0.0.6.9)
        __getLocalStorage()[PUBLIC_PROFILE_UNAVAILABLE_KEY] = { alice: { ...hidden, unsure: true } }
        expect(await send(ask('alice'))).toEqual({ ok: true, own: 'yes', hiddenSince: since, unsure: true })
        __getLocalStorage()[PUBLIC_PROFILE_UNAVAILABLE_KEY] = { user: 'Alice', ...hidden }
        // Nothing of it on anyone else's page
        expect(await send(ask('bob'))).toEqual({ ok: true, own: 'no' })
        // No check has found it so for a day
        __getLocalStorage()[PUBLIC_PROFILE_UNAVAILABLE_KEY].t = Date.now() - 25 * HOUR
        expect(await send(ask('alice'))).toEqual({ ok: true, own: 'yes' })
        // Another account's
        __getLocalStorage()[PUBLIC_PROFILE_UNAVAILABLE_KEY] = { user: 'other', t: Date.now(), since }
        expect(await send(ask('alice'))).toEqual({ ok: true, own: 'yes' })
    })

    // So the page doesn't take the lack of a mark for "none were removed": the
    // name is known from the first Reddit page after a sign-in, before any check
    it.each([
        ['none has', undefined, true],
        ['the last was of the account before', { user: 'Bob', ok: 1 }, true],
        ['none got through', { user: 'alice', failing: 1 }, true],
        ['one has, though later ones fail', { user: 'alice', ok: 1, failing: 2 }, false],
    ])('says whether a check has read it since its owner signed in: %s', async (_, check, unchecked) => {
        __getLocalStorage()[OWN_ITEMS_CHECK_KEY] = check
        const yes = { ok: true, own: 'yes', ...(unchecked && { unchecked }) }
        expect(await send(ask('Alice'))).toEqual(yes)
        const since = Date.now() - HOUR
        __getLocalStorage()[PUBLIC_PROFILE_UNAVAILABLE_KEY] = { user: 'Alice', t: Date.now(), since }
        expect(await send(ask('Alice'))).toEqual({ ...yes, hiddenSince: since })
        expect(await send(ask('carol'))).toEqual({ ok: true, own: 'no' })
        expect(fetched).not.toHaveBeenCalled()
    })

    it('takes the last check’s time from a version that kept no first one', async () => {
        const t = Date.now() - HOUR
        __getLocalStorage()[PUBLIC_PROFILE_UNAVAILABLE_KEY] = { user: 'Alice', t }
        expect(await send(ask('alice'))).toEqual({ ok: true, own: 'yes', hiddenSince: t })
    })
})

describe('who learns whose page it is', () => {
    const OTHER_PAGES = ['https://reveddit.com/y/alice/', 'https://dev.reveddit.com/y/alice/', 'https://example.com/']
    it.each(OTHER_PAGES)('not %s', async url => {
        expect(await inChrome(ask('alice'), url)).toMatchObject({ ok: false, error: 'forbidden' })
        expect(await inFirefox(ask('alice'), { ...TAB, url })).toMatchObject({ ok: false, error: 'forbidden' })
    })

    it('not a private window or a container in Firefox, whose account isn’t the stored one', async () => {
        const UNKNOWN = { ok: true, own: 'unknown' }
        expect(await inFirefox(ask('alice'), { ...TAB, incognito: true, cookieStoreId: 'firefox-private' })).toEqual(
            UNKNOWN,
        )
        expect(await inFirefox(ask('alice'), { ...TAB, cookieStoreId: 'firefox-container-2' })).toEqual(UNKNOWN)
    })

    it('nor Chrome’s incognito windows', async () => {
        vi.stubGlobal('__BUILT_FOR__', 'chrome')
        chrome.extension.inIncognitoContext = true
        expect(await inChrome(ask('alice'))).toEqual({ ok: true, own: 'unknown' })
    })
})

it('a page loaded ahead of time learns it through the relay too, by its own address, not the one on screen', async () => {
    expect(await background.send(ask('alice'), loadedAhead(SITE))).toEqual({ ok: true, own: 'yes' })
    expect(await background.send(ask('alice'), loadedAhead('https://example.com/', SITE))).toEqual({
        ok: false,
        error: 'forbidden',
    })
})

describe('a click on the notification of a hidden account', () => {
    const settle = () => new Promise(resolve => setTimeout(resolve, 0))

    it.each([['Alice'], ['Bob'], [undefined]])(
        'opens that account’s page on reveddit, which says so, with %s signed in since',
        async last_logged_in_user => {
            __resetStorage({}, { last_logged_in_user })
            const create = vi.spyOn(chrome.tabs, 'create').mockImplementation(() => {})
            background.clickNotification(`${HIDDEN_ACCOUNT_NOTICE}Alice_-1|1700000000000`)
            await settle()
            expect(create.mock.calls.map(([tab]) => tab.url)).toEqual(['https://www.reveddit.com/user/Alice_-1/'])
        },
    )
})
