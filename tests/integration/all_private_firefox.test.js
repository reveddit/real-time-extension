// A Firefox set to never remember history. All its windows are private, and so is
// the extension's one background, so checks go by the login those windows hold.
// Until 0.0.6.10 that background took itself for Chrome's copy for incognito
// windows, which leaves the checks to the normal windows' copy. So it checked once,
// as someone connected, and never again.
//
// The real background runs here over a fake Reddit. The rest of what's different
// there is tested beside its own kind: a second account's sign-in (viewer.test.js),
// the logged-out reads (public_cookies.test.js), another account's own pages
// (own_pages.test.js), and the words of the popup, History, Options and What's new.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage, __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { ALL_PRIVATE, loadBackground } from '../mocks/background.js'
import { cookie, cookiesApi, fill, find } from '../mocks/cookies.js'
import { blockPage, json, page, res } from '../mocks/responses.js'
import { commentEl, commentsPage, emptyStatePage, thingIdEl } from '../mocks/public-profile.js'
import { ALARM_NAME, PAGE_LOGIN } from '../../src/src/common'
import { PUBLIC_PROFILE_UNAVAILABLE_KEY } from '../../src/src/lookup-status'
import { publicViewMarking } from '../../src/src/public-cookies'
import { ARCHIVE_SETTINGS_KEY, PAGE_WRITE, getRateLimitBackoffRemainingMs, getUserInit } from '../../src/src/storage'
import { hasMainLogin, isAllPrivate, isBesideNormalWindows } from '../../src/src/viewer'

const USER = 'Alice'
const NOW = Math.floor(Date.now() / 1000)
// Every tab there, and one of reveddit.com
const TAB = { id: 5, url: 'https://www.reddit.com/', incognito: true, cookieStoreId: 'firefox-private' }
const REVEDDIT_TAB = { ...TAB, id: 6, url: `https://www.reveddit.com/user/${USER}/` }

// Alice's comments: one up, and one a moderator just removed, which no check has
// seen yet
const UP = 't1_alive'
const GONE = 't1_agone'
const wordsOf = id => `the words of ${id}`
const itemOf = id => ({
    kind: 't1',
    data: {
        name: id,
        id: id.slice(3),
        author: USER,
        body: wordsOf(id),
        created_utc: NOW - 3600,
        permalink: `/r/pics/comments/abc123/a_title/${id.slice(3)}/`,
        link_id: 't3_abc123',
        subreddit: 'pics',
    },
})
// Whose each login cookie is
const LOGINS = { alices: USER, bobs: 'Bob' }
const signedIn = () => LOGINS[find('reddit_session')?.value] || ''
let asked = []
const reddit = async (url, init) => {
    const { hostname, pathname } = new URL(String(url))
    if (!hostname.endsWith('reddit.com')) return json(200, {})
    asked.push(pathname)
    const reader = init?.credentials === 'include' ? signedIn() : ''
    if (pathname === '/api/me.json') return reader ? json(200, { data: { name: reader } }) : blockPage()
    if (pathname === '/user/me.json') {
        return json(200, { kind: 'Listing', data: { children: reader === USER ? [UP, GONE].map(itemOf) : [] } })
    }
    if (pathname === `/user/${USER}/comments/`) return page(thingIdEl(UP))
    if (pathname === `/user/${USER}/submitted/`) return page(emptyStatePage('posts'))
    // A comment's own page, signed out: gone from its thread once removed
    const id = `t1_${pathname.match(/\/(\w+)\/?$/)?.[1]}`
    if (id !== UP && id !== GONE) return res(404, '')
    return page(commentsPage(id === UP ? commentEl(id, USER) : commentEl('t1_other1', 'x'), id))
}

let background
let told
beforeAll(async () => {
    __resetStorage({ options: { interval: 5 } }, {})
    background = await loadBackground({ allPrivate: true })
})

const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms))
beforeEach(async () => {
    asked = []
    told = []
    __resetStorage(
        {
            options: {
                interval: 1,
                removal_status: { track: true, notify: true },
                lock_status: { track: true, notify: true },
                collapse_status: { track: false },
            },
            user_subscriptions: { [USER]: true },
            other_subscriptions: {},
            ...structuredClone(getUserInit(USER)),
        },
        { last_logged_in_user: USER },
    )
    fill([cookie('reddit_session', 'alices')])
    browserMock.cookies = cookiesApi
    chrome.extension = { ...ALL_PRIVATE }
    globalThis.fetch = vi.fn(reddit)
    vi.spyOn(chrome.notifications, 'create').mockImplementation((id, options, callback) => {
        told.push(options.message)
        callback?.(id)
    })
    // No jitter before a check
    vi.spyOn(Math, 'random').mockReturnValue(0)
})
afterEach(() => settle())

// Reddit open in a tab, whose script reads the person's own list
const openRedditTab = tab => {
    const readers = []
    vi.spyOn(chrome.tabs, 'query').mockImplementation((query, callback) => callback([tab]))
    vi.spyOn(browserMock.tabs, 'sendMessage').mockImplementation(async (id, { action }) => {
        if (action !== 'get-logged-in-user-items') throw new Error('Receiving end does not exist.')
        readers.push(id)
        return [UP, GONE].map(itemOf)
    })
    return readers
}
const checked = () => vi.waitFor(() => expect(__getSyncStorage().last_check).toBeDefined(), { interval: 5 })
const removals = () => Object.keys(__getSyncStorage()[`removed_u_${USER}`])

describe('a Firefox whose windows are all private', () => {
    it('sets the alarm for its checks as it starts, and follows a new time between them', async () => {
        await vi.waitFor(() =>
            expect(background.alarms.get(ALARM_NAME)).toEqual({
                name: ALARM_NAME,
                delayInMinutes: 1,
                periodInMinutes: 5,
            }),
        )
        const options = { ...__getSyncStorage().options, interval: 15 }
        __getSyncStorage().options = options
        background.storageChanged({ options: { newValue: options } }, 'sync')
        await vi.waitFor(() => expect(background.alarms.get(ALARM_NAME).periodInMinutes).toBe(15))
    })

    it('checks as the alarm rings, and tells of a removal', async () => {
        background.alarm(ALARM_NAME)
        await checked()
        await vi.waitFor(() => expect(told).toEqual([expect.stringContaining('removed')]))
        expect(removals()).toEqual([GONE])
        expect(asked).toContain('/user/me.json')
    })

    it('reads the list through a Reddit tab, which is private too', async () => {
        const readers = openRedditTab(TAB)
        background.alarm(ALARM_NAME)
        await checked()
        await vi.waitFor(() => expect(removals()).toEqual([GONE]))
        expect(readers).toEqual([TAB.id])
        expect(asked).not.toContain('/user/me.json')
    })

    it('checks by "Check now"', async () => {
        expect(await background.send({ action: 'run-check-now' })).toEqual({ started: true })
        await checked()
        await vi.waitFor(() => expect(removals()).toEqual([GONE]))
    })

    // As the login goes each time Firefox closes, this is how checks start again
    it('ends the warning that nobody is logged in once someone is', async () => {
        fill([])
        __getLocalStorage().error_status = 'needs_user'
        const login = cookie('reddit_session', 'bobs')
        fill([login])
        background.cookieChanged({ removed: false, cause: 'explicit', cookie: login })
        await vi.waitFor(() => expect(__getLocalStorage().error_status).toBeUndefined())
        expect(__getLocalStorage().last_logged_in_user).toBe('Bob')
    })

    it('goes by the first Reddit page after a switch of accounts', async () => {
        const says = user => background.send({ action: PAGE_LOGIN, user }, { tab: TAB, url: TAB.url, frameId: 0 })
        await says(USER)
        fill([cookie('reddit_session', 'bobs')])
        await says('Bob')
        expect(__getLocalStorage().last_logged_in_user).toBe('Bob')
        expect(asked).toEqual([])
    })

    it('hears no page of the account before once another name is stored', async () => {
        __getLocalStorage().last_logged_in_user = 'Bob'
        background.storageChanged({ last_logged_in_user: { oldValue: USER, newValue: 'Bob' } }, 'local')
        await vi.waitFor(() => expect(__getLocalStorage().page_login).toMatchObject({ settled: true }))
        await background.send({ action: PAGE_LOGIN, user: USER }, { tab: TAB, url: TAB.url, frameId: 0 })
        expect(__getLocalStorage().last_logged_in_user).toBe('Bob')
    })

    it('subscribes the account an old Reddit page names', async () => {
        const tab = { ...TAB, url: 'https://old.reddit.com/' }
        await background.send(
            { action: PAGE_WRITE, write: 'subscribeUser', args: ['Bob'] },
            { tab, url: tab.url, frameId: 0 },
        )
        expect(Object.keys(__getSyncStorage().user_subscriptions)).toEqual([USER, 'Bob'])
    })

    it('has what a reveddit.com page showed marked as seen', async () => {
        __getSyncStorage()[`removed_u_${USER}`] = { [GONE]: { c: NOW - 3600, u: true } }
        const args = [USER, true, { [GONE]: NOW - 3600 }, {}, {}, {}]
        expect(
            await background.send(
                { action: PAGE_WRITE, write: 'markIDsAsSeenIfSubscribed', args },
                { tab: REVEDDIT_TAB, url: REVEDDIT_TAB.url },
            ),
        ).toEqual({ ok: true, answer: true })
        expect(__getSyncStorage()[`removed_u_${USER}`][GONE].u).toBe(false)
    })

    // Its tabs hold the login the checks go by, so the site is told of that account
    // as in a normal window
    it('tells reveddit.com whose page it shows, and since when others can’t see the account', async () => {
        const ownPage = user =>
            background.send({ action: 'own-page', user }, { tab: REVEDDIT_TAB, url: REVEDDIT_TAB.url, frameId: 0 })
        expect(await ownPage(USER)).toEqual({ ok: true, own: 'yes', unchecked: true })
        expect(await ownPage('Bob')).toEqual({ ok: true, own: 'no' })
        background.alarm(ALARM_NAME)
        await checked()
        await vi.waitFor(async () => expect(await ownPage(USER)).toEqual({ ok: true, own: 'yes' }))
        const since = Date.now() - 3600 * 1000
        __getLocalStorage()[PUBLIC_PROFILE_UNAVAILABLE_KEY] = { alice: { t: Date.now(), since } }
        expect(await ownPage(USER)).toEqual({ ok: true, own: 'yes', hiddenSince: since })
    })

    it('gives a thread on reveddit.com the words of the comment a check found removed', async () => {
        background.alarm(ALARM_NAME)
        await checked()
        await vi.waitFor(() => expect(removals()).toEqual([GONE]))
        const url = 'https://www.reveddit.com/v/pics/comments/abc123/a_title/'
        expect(
            await background.send(
                { action: 'own-words', ids: [UP, GONE] },
                { tab: { ...REVEDDIT_TAB, url }, url, frameId: 0 },
            ),
        ).toEqual({ ok: true, author: USER, words: { [GONE]: { body: wordsOf(GONE) } } })
    })

    it('pauses its checks once a read of reveddit.com’s meets a 429', async () => {
        fill([cookie('reddit_session', 'alices', { storeId: REVEDDIT_TAB.cookieStoreId })])
        globalThis.fetch = vi.fn(async () => res(429, ''))
        const url = 'https://www.reddit.com/user/someone/about.json'
        const sender = { tab: REVEDDIT_TAB, url: REVEDDIT_TAB.url, frameId: 0 }
        expect(await background.send({ action: 'bridge-fetch', url }, sender)).toMatchObject({ ok: false, status: 429 })
        expect(await getRateLimitBackoffRemainingMs()).toBeGreaterThan(0)
    })

    // None are kept there. The setting may still be on from before.
    it('has no copies to prune', async () => {
        const newValue = { on: true, days: 30, resetAt: 0 }
        __getLocalStorage()[ARCHIVE_SETTINGS_KEY] = newValue
        background.storageChanged({ [ARCHIVE_SETTINGS_KEY]: { newValue } }, 'local')
        const opened = vi.fn()
        vi.stubGlobal('indexedDB', { open: opened })
        background.alarm(ALARM_NAME)
        await checked()
        await settle()
        expect(opened).not.toHaveBeenCalled()
        expect(__getLocalStorage()).not.toHaveProperty('personal_archive_pruned_at')
        background.storageChanged({ [ARCHIVE_SETTINGS_KEY]: { oldValue: newValue } }, 'local')
    })

    it('keeps the cookies Reddit gives its logged-out reads, and sends them back', async () => {
        const mark = await publicViewMarking()
        const url = mark('https://www.reddit.com/user/Alice/comments/')
        expect(url).toMatch(/rv_public=[0-9a-f]{32}$/)
        const sent = { url, method: 'GET', tabId: -1 }
        const cookieSent = async () =>
            (await background.beforeSendHeaders({ ...sent, requestHeaders: [] }))?.requestHeaders?.find(
                ({ name }) => name.toLowerCase() === 'cookie',
            )?.value
        background.headersReceived({
            ...sent,
            responseHeaders: [{ name: 'set-cookie', value: 'token_v2=T1; Domain=.reddit.com; Path=/; Secure' }],
        })
        await vi.waitFor(async () => expect(await cookieSent()).toBe('token_v2=T1'))
    })

    it('saves no login', async () => {
        vi.spyOn(chrome.cookies, 'getAll').mockImplementation((query, callback) => cookiesApi.getAll(query).then(callback))
        openRedditTab(TAB)
        background.alarm(ALARM_NAME)
        await checked()
        background.pageLoaded(TAB.id, TAB.url)
        await settle()
        expect(JSON.stringify([__getLocalStorage(), __getSyncStorage()])).not.toContain('alices')
    })
})

describe('which windows are private', () => {
    const FIREFOX_TABS = [
        ['a normal tab', { incognito: false, cookieStoreId: 'firefox-default' }],
        ['a container’s tab', { incognito: false, cookieStoreId: 'firefox-container-2' }],
        ['a private tab', { incognito: true, cookieStoreId: 'firefox-private' }],
    ]
    const NONE = { getBackgroundPage: () => null }
    const states = [
        ['Chrome', 'chrome', { ...NONE, inIncognitoContext: false }, [false, false], [true, true, true]],
        ['Chrome’s incognito copy', 'chrome', { ...NONE, inIncognitoContext: true }, [false, true], [true, true, true]],
        ['Firefox', 'firefox', { ...ALL_PRIVATE, inIncognitoContext: false }, [false, false], [true, false, false]],
        ['a Firefox whose windows are all private', 'firefox', ALL_PRIVATE, [true, false], [true, false, true]],
    ]
    it.each(states)('is known in %s, and which tabs hold the login its checks go by', (_, built, api, is, holds) => {
        vi.stubGlobal('__BUILT_FOR__', built)
        chrome.extension = { ...api }
        expect([isAllPrivate(), isBesideNormalWindows()]).toEqual(is)
        expect(FIREFOX_TABS.map(([, tab]) => hasMainLogin(tab))).toEqual(holds)
        // The popup and the options page are in no tab
        expect(hasMainLogin(undefined)).toBe(true)
    })

    // A page in a private window beside normal ones: Firefox gives it no background
    it.each([
        ['gives none', () => null],
        ['has no such call', undefined],
        [
            'refuses',
            () => {
                throw new Error('no')
            },
        ],
    ])('takes a private page for one beside normal windows where asking for the background %s', (_, ask) => {
        chrome.extension = { inIncognitoContext: true, getBackgroundPage: ask }
        expect([isAllPrivate(), isBesideNormalWindows()]).toEqual([false, true])
    })
})
