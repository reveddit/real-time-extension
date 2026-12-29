// Whose login a Reddit page was made for, which the page tells the background
// (content-reddit.ts tellPageLogin, background.ts notePageLogin). The name
// stored as signed in was the last check's alone. So after a switch of Reddit
// accounts all that goes by it went by the account before, for up to 71 seconds
// at the default interval: reveddit.com took the new account's own page for
// someone else's, its removed comments for live ones, and gave a thread the
// other account's words (F1 of 0.0.6.7's review, from 0.0.5.27). Now the first
// Reddit page after the switch says who it is, and the extension asks Reddit
// nothing for it.
//
// Here the content script runs over pages in the shape of the saves, the real
// background hears it, and a fake Reddit answers by the login cookie the browser
// holds.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import browserMock, { __resetStorage, __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { cookie, cookiesApi, fill, find, jar } from '../mocks/cookies.js'
import { blockPage, json, page, res } from '../mocks/responses.js'
import { commentEl, commentsPage, emptyStatePage, thingIdEl } from '../mocks/public-profile.js'
import { nameOnApp, newPageFor, oldPageFor } from '../reddit-markup.js'
import { ALARM_NAME, PAGE_LOGIN } from '../../src/src/common'
import { getUserInit } from '../../src/src/storage'
import { reportPublicProfileShadowban } from '../../src/src/lookup-status'
import { finishViewerConnect, VIEWER_CONNECT_KEY } from '../../src/src/viewer'

// content-common.ts asks where it's running as it loads
globalThis.location.hostname = 'www.reddit.com'
const { redditModifications } = await import('../../src/src/content-reddit')

const NOW = Math.floor(Date.now() / 1000)
const THREAD = 'https://www.reveddit.com/v/pics/comments/abc123/a_title/'
const wordsOf = id => `the words of ${id}`

// Two accounts on one computer, each with one comment up and one a moderator
// removed, all in one thread. Both were checked while they were signed in.
const COMMENTS = {
    Alice: { t1_alive: 'up', t1_agone: 'removed' },
    Bob: { t1_blive: 'up', t1_bgone: 'removed' },
}
const itemOf = (user, id) => ({
    kind: 't1',
    data: {
        name: id,
        id: id.slice(3),
        author: user,
        body: wordsOf(id),
        created_utc: NOW - 3600,
        permalink: `/r/pics/comments/abc123/a_title/${id.slice(3)}/`,
        link_id: 't3_abc123',
        subreddit: 'pics',
    },
})
// Reddit leaves the removed ones out of a profile for anyone but their author
const listOf = (user, reader) =>
    Object.keys(COMMENTS[user])
        .filter(id => reader === user || COMMENTS[user][id] === 'up')
        .map(id => itemOf(user, id))

// Whose each login cookie is
const LOGINS = { alices: 'Alice', bobs: 'Bob' }
const signedIn = () => LOGINS[find('reddit_session')?.value] || ''
let asked = []
let refusing = () => false
// Reddit stalls on the login check until this settles, and then refuses it
let stall
const reddit = async (url, init) => {
    const { hostname, pathname } = new URL(String(url))
    if (!hostname.endsWith('reddit.com')) return json(200, {})
    asked.push(pathname)
    if (stall && pathname === '/api/me.json') {
        const stalled = stall
        stall = undefined
        await stalled
        return blockPage()
    }
    if (refusing(pathname)) return blockPage()
    const reader = init?.credentials === 'include' ? signedIn() : ''
    if (pathname === '/api/me.json') return reader ? json(200, { data: { name: reader } }) : blockPage()
    const [, name, tab] = pathname.match(/^\/user\/(\w+)(?:\.json|\/(comments|submitted)\/)$/) || []
    if (name && !tab) {
        return json(200, { kind: 'Listing', data: { children: listOf(name === 'me' ? reader : name, reader) } })
    }
    if (tab === 'comments')
        return page(
            listOf(name, '')
                .map(({ data }) => thingIdEl(data.name))
                .join(''),
        )
    if (tab) return page(emptyStatePage('posts'))
    // A comment's own page, signed out: gone from its thread once removed
    const id = `t1_${pathname.match(/\/(\w+)\/?$/)?.[1]}`
    const user = Object.keys(COMMENTS).find(name => id in COMMENTS[name])
    if (!user) return res(404, '')
    return page(commentsPage(COMMENTS[user][id] === 'up' ? commentEl(id, user) : commentEl('t1_other1', 'x'), id))
}

let background
beforeAll(async () => {
    background = await loadBackground()
    // What it does as it starts isn't a test's own work
    await new Promise(resolve => setTimeout(resolve, 50))
})

const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms))
const stored = () => __getLocalStorage().last_logged_in_user
beforeEach(() => {
    asked = []
    refusing = () => false
    stall = undefined
    const lists = {}
    const records = {}
    for (const [user, comments] of Object.entries(COMMENTS)) {
        const removed = Object.keys(comments).filter(id => comments[id] === 'removed')
        const record = id => ({ t: wordsOf(id), o: NOW - 1800, c: NOW - 3600, n: 0, r: 0, p: 't3_abc123', s: 'pics' })
        Object.assign(lists, structuredClone(getUserInit(user)))
        lists[`removed_u_${user}`] = Object.fromEntries(removed.map(id => [id, { c: NOW - 3600 }]))
        records[`items_u_${user}`] = Object.fromEntries(Object.keys(comments).map(id => [id, record(id)]))
    }
    __resetStorage(
        {
            options: {
                interval: 1,
                removal_status: { track: true, notify: true },
                lock_status: { track: true, notify: true },
                collapse_status: { track: false },
            },
            user_subscriptions: { Alice: true },
            other_subscriptions: {},
            ...lists,
        },
        { last_logged_in_user: 'Alice', ...records },
    )
    fill([cookie('reddit_session', 'alices')])
    browserMock.cookies = cookiesApi
    chrome.cookies.getAll = (query, callback) => callback([...jar.values()])
    chrome.extension.inIncognitoContext = false
    globalThis.fetch = vi.fn(reddit)
    // No jitter before a check
    vi.spyOn(Math, 'random').mockReturnValue(0)
})

const realSendMessage = browserMock.runtime.sendMessage
afterEach(() => {
    browserMock.runtime.sendMessage = realSendMessage
    delete browserMock.runtime.onMessage
})

const TAB = { id: 5, url: 'https://www.reddit.com/', incognito: false, cookieStoreId: 'firefox-default' }
// A Reddit page loads in a tab, its content script runs over it, and then
// Reddit's own script. slow: that one runs only once it's called.
const load = async (html, { tab = TAB, slow = false } = {}) => {
    const { document, window } = parseHTML(html, { location: { pathname: '/' } })
    const { MutationObserver, Node } = window
    for (const [name, value] of Object.entries({ document, window, MutationObserver, Node })) vi.stubGlobal(name, value)
    browserMock.runtime.onMessage = { addListener: () => {} }
    browserMock.runtime.sendMessage = message => background.send(message, { tab, url: tab.url, frameId: 0 })
    // Its later looks for removed comments have nothing to do here
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    await redditModifications({}, true, [], [])
    vi.useRealTimers()
    const redditsScript = async () => {
        nameOnApp(document)
        await settle()
    }
    if (slow) return redditsScript
    await redditsScript()
}

// Reddit ends a login's cookie with a date in the past, and sets the next one
const signOut = () => {
    const old = find('reddit_session')
    fill([])
    if (old) background.cookieChanged({ removed: true, cause: 'expired_overwrite', cookie: old })
}
const signIn = value => {
    fill([cookie('reddit_session', value)])
    background.cookieChanged({ removed: false, cause: 'explicit', cookie: cookie('reddit_session', value) })
}
// Alice's page was open, then the browser is Bob's, and no check has run since.
// A page of Bob's is still to load.
const switchToBob = async () => {
    await load(newPageFor('Alice'))
    signOut()
    await settle()
    signIn('bobs')
    await settle()
    expect(stored()).toBe('Alice')
    asked = []
}
// One check, by the alarm, to its end
const check = async () => {
    const sync = __getSyncStorage()
    delete sync.last_check
    background.alarm(ALARM_NAME)
    await vi.waitFor(() => expect(sync.last_check).toBeDefined(), { interval: 5 })
    await settle()
}

// What reveddit.com asks, as its content script passes it on
const site = (message, url = THREAD) =>
    background.send(message, {
        tab: { id: 9, url, incognito: false, cookieStoreId: 'firefox-default' },
        url,
        frameId: 0,
    })
const whosePage = async user => (await site({ action: 'own-page', user })).own
const read = async (user, own) =>
    (
        await site({
            action: 'bridge-fetch',
            url: `https://www.reddit.com/user/${user}/.json?limit=100`,
            ...(own && { own: true }),
        })
    ).data.data.children.map(({ data }) => data)
const ownWords = () => site({ action: 'own-words', ids: ['t1_agone', 't1_bgone'] })

describe.each([
    ['new', newPageFor],
    ['old', oldPageFor],
])('once a page of %s reddit has loaded for the new account', (_, pageFor) => {
    beforeEach(async () => {
        await switchToBob()
        await load(pageFor('Bob'))
    })

    it('its own page on reveddit.com is its own, with what was removed and the words of it', async () => {
        expect(await whosePage('bob')).toBe('yes')
        const items = await read('Bob', true)
        expect(items.map(({ name, body, reveddit_own_body }) => [name, body, reveddit_own_body])).toEqual([
            ['t1_blive', wordsOf('t1_blive'), undefined],
            ['t1_bgone', '[removed]', wordsOf('t1_bgone')],
        ])
    })

    it("the earlier account's page is someone else's, with nothing marked on it", async () => {
        expect(await whosePage('alice')).toBe('no')
        expect(await read('Alice')).toEqual([expect.objectContaining({ name: 't1_alive', body: wordsOf('t1_alive') })])
        expect((await read('Alice'))[0]).not.toHaveProperty('reveddit_unverified')
    })

    it("a thread gets the new account's words, and none of the earlier one's", async () => {
        expect(await ownWords()).toEqual({
            ok: true,
            author: 'Bob',
            words: { t1_bgone: { body: wordsOf('t1_bgone') } },
        })
    })

    it('and Reddit was asked nothing for it', () => {
        expect(asked).toEqual([])
        expect(stored()).toBe('Bob')
    })
})

describe('a page is heard only where it can say', () => {
    beforeEach(switchToBob)

    // The background puts the content script into tabs that lack it, as after
    // an update, so one open since before the switch speaks then
    it('not one open since before the switch, whose script runs again after it', async () => {
        await load(newPageFor('Bob'))
        for (const pageFor of [newPageFor, oldPageFor]) {
            await load(pageFor('Alice'))
            expect(stored()).toBe('Bob')
        }
    })

    it('nor one that was still loading then, which leaves the next to say', async () => {
        await load(newPageFor('Alice'))
        expect(stored()).toBe('Alice')
        await load(newPageFor('Bob'))
        expect(stored()).toBe('Bob')
        await load(newPageFor('Alice'))
        expect(stored()).toBe('Bob')
    })

    it('not a private window’s or a container’s in Firefox, which has a login of its own', async () => {
        for (const pageFor of [newPageFor, oldPageFor]) {
            await load(pageFor('Carol'), { tab: { ...TAB, incognito: true, cookieStoreId: 'firefox-private' } })
            await load(pageFor('Carol'), { tab: { ...TAB, cookieStoreId: 'firefox-container-2' } })
        }
        expect(stored()).toBe('Alice')
        // Nor did it take the word of the page that can
        await load(newPageFor('Bob'))
        expect(stored()).toBe('Bob')
    })

    it('not in Chrome’s incognito copy, which shares the storage and has a login of its own', async () => {
        vi.stubGlobal('__BUILT_FOR__', 'chrome')
        chrome.extension.inIncognitoContext = true
        fill([cookie('reddit_session', 'carols')])
        await load(newPageFor('Carol'))
        expect(stored()).toBe('Alice')
        chrome.extension.inIncognitoContext = false
        fill([cookie('reddit_session', 'bobs')])
        await load(newPageFor('Bob'))
        expect(stored()).toBe('Bob')
    })

    // Its check would keep the name, and start watching that account
    it('nor by "Check now" there, which asks Reddit nothing and stores nothing', async () => {
        const kept = () => JSON.stringify([__getLocalStorage(), __getSyncStorage()])
        vi.stubGlobal('__BUILT_FOR__', 'chrome')
        chrome.extension.inIncognitoContext = true
        fill([cookie('reddit_session', 'carols')])
        const before = kept()
        expect(await background.send({ action: 'run-check-now' })).toEqual({ private: true })
        await settle()
        expect(asked).toEqual([])
        expect(kept()).toBe(before)
        // Nor does it count as the check a minute a normal window's may ask for
        chrome.extension.inIncognitoContext = false
        fill([cookie('reddit_session', 'alices')])
        expect(await background.send({ action: 'run-check-now' })).toEqual({ started: true })
        await vi.waitFor(() => expect(asked).toContain('/user/me.json'))
    })

    // Connecting would sync the name too, and say "Connected" with no check to follow
    it.each([
        ['the popup’s "Connect" and "Check again"', {}],
        ['the welcome page’s looks for a login', { quiet: true }],
    ])('nor by %s there, which ask Reddit nothing and store nothing', async (_, message) => {
        const kept = () => JSON.stringify([__getLocalStorage(), __getSyncStorage()])
        vi.stubGlobal('__BUILT_FOR__', 'chrome')
        chrome.extension.inIncognitoContext = true
        fill([cookie('reddit_session', 'carols')])
        const before = kept()
        expect(await background.send({ action: 'try-reconnect', ...message })).toEqual({
            success: false,
            private: true,
        })
        await settle()
        expect(asked).toEqual([])
        expect(kept()).toBe(before)
    })

    // Set to keep no history, Firefox counts its one background as private too
    it('but by "Connect" in a Firefox whose windows are all private', async () => {
        chrome.extension.inIncognitoContext = true
        expect(await background.send({ action: 'try-reconnect' })).toEqual({ success: true, user: 'Bob' })
        expect(stored()).toBe('Bob')
        // The check it starts ends before the next test
        await vi.waitFor(() => expect(__getSyncStorage().last_check).toBeDefined(), { interval: 5 })
        await settle()
    })

    it.each([
        ['new', newPageFor],
        ['old', oldPageFor],
    ])('by %s reddit’s own frame, not by what someone wrote on the page', async (_, pageFor) => {
        const written =
            '&lt;shreddit-app logged-in-username="Eve"&gt; r.setup({"logged": "Eve"}) ' +
            '<div class="md"><p><a href="/user/Eve/">Eve</a></p><code>&lt;div id="header"&gt;&lt;span class="user"&gt;</code></div>'
        await load(pageFor('', written))
        expect(stored()).toBe('Alice')
        await load(pageFor('Bob', written))
        expect(stored()).toBe('Bob')
    })

    it.each([[undefined], [''], ['a b'], ['Log in'], ['x'.repeat(21)], [['Bob']], [{ user: 'Bob' }]])(
        'never by %j, which is no account’s name',
        async user => {
            await background.send({ action: PAGE_LOGIN, user }, { tab: TAB, url: TAB.url, frameId: 0 })
            expect(stored()).toBe('Alice')
            await load(newPageFor('Bob'))
            expect(stored()).toBe('Bob')
        },
    )
})

describe('while the login stays the same', () => {
    it('no page changes the name, whatever it says', async () => {
        for (const name of ['Alice', 'Carol', 'Bob']) await load(newPageFor(name))
        expect(stored()).toBe('Alice')
    })

    // The update that brings this runs the script in every tab open by then, those
    // of accounts signed in before too, with nothing known of any page's login
    it('nor do the first pages ever heard of, after the update', async () => {
        await load(newPageFor('Bob'))
        await load(oldPageFor('Carol'))
        expect(stored()).toBe('Alice')
        signOut()
        signIn('bobs')
        await load(newPageFor('Bob'))
        expect(stored()).toBe('Bob')
    })

    it('a name is never made up where no check has found one', async () => {
        delete __getLocalStorage().last_logged_in_user
        await load(newPageFor('Alice'))
        signOut()
        signIn('bobs')
        await load(newPageFor('Bob'))
        expect(stored()).toBeUndefined()
    })

    it('signing in again as the same account changes nothing, however its name is spelled', async () => {
        await load(newPageFor('Alice'))
        LOGINS.alices2 = 'Alice'
        signOut()
        signIn('alices2')
        for (const name of ['ALICE', 'Alice', 'Bob']) await load(newPageFor(name))
        expect(stored()).toBe('Alice')
    })
})

// Old reddit's pages subscribe whoever its header names (content-reddit.ts)
describe('the account an old reddit page subscribes', () => {
    const subscribed = () => Object.keys(__getSyncStorage().user_subscriptions)

    it('is the one it was made for', async () => {
        await load(oldPageFor('Bob'))
        expect(subscribed()).toEqual(['Alice', 'Bob'])
    })

    it('is none on a signed-out page, whatever its login link says', async () => {
        await load(oldPageFor(''))
        await load(oldPageFor('').replace('Log in', 'Anmelden'))
        expect(subscribed()).toEqual(['Alice'])
    })

    // Synced storage would take the name to the person's other computers
    it.each([
        ['in a Firefox private window', { incognito: true, cookieStoreId: 'firefox-private' }],
        ['in a Firefox container', { cookieStoreId: 'firefox-container-2' }],
        [
            'in Chrome’s incognito copy',
            { incognito: true },
            () => {
                vi.stubGlobal('__BUILT_FOR__', 'chrome')
                chrome.extension.inIncognitoContext = true
            },
        ],
        [
            'as a second account signs in',
            {},
            () => (__getLocalStorage()[VIEWER_CONNECT_KEY] = { started: Date.now(), mainUser: 'Alice', main: [] }),
        ],
    ])('is none for a page made for another login: %s', async (_, tab, before = () => {}) => {
        before()
        // As a web page's script runs, whose writes the background makes
        vi.stubGlobal('location', { protocol: 'https:', hostname: 'old.reddit.com', pathname: '/' })
        const wrote = vi.spyOn(background, 'send')
        await load(oldPageFor('Carol'), { tab: { ...TAB, ...tab } })
        await settle()
        expect(wrote.mock.calls.map(([{ write }]) => write)).toContain('subscribeUser')
        expect(subscribed()).toEqual(['Alice'])
        expect(__getSyncStorage()).not.toHaveProperty('removed_u_Carol')
    })
})

describe('while a second account signs in', () => {
    // The browser holds its login for that time (viewer.ts)
    const connecting = () => {
        __getLocalStorage()[VIEWER_CONNECT_KEY] = { started: Date.now(), mainUser: 'Alice', main: [] }
        fill([cookie('reddit_session', 'carols')])
    }
    const over = () => {
        fill([cookie('reddit_session', 'alices')])
        delete __getLocalStorage()[VIEWER_CONNECT_KEY]
    }

    it('its pages say nothing of the main account, not even one heard once that is back', async () => {
        await load(newPageFor('Alice'))
        connecting()
        await load(newPageFor('Carol'))
        await load(oldPageFor('Carol'))
        const late = await load(newPageFor('Carol'), { slow: true })
        over()
        await late()
        expect(stored()).toBe('Alice')
        // And a switch of the main account is heard as before
        signOut()
        signIn('bobs')
        await load(newPageFor('Bob'))
        expect(stored()).toBe('Bob')
    })
})

describe('the checks after a switch', () => {
    // All that's stored but times, the saved log, what a page last spoke for, and
    // the logged-out reads' own cookies, which the background makes once
    const left = () => {
        const leaveOut = (key, value) =>
            /^(page_login|public_view_cookies|diag)/.test(key) || (typeof value === 'number' && value > 1e9)
        const text = JSON.stringify([__getSyncStorage(), __getLocalStorage()], (key, value) =>
            leaveOut(key, value) ? undefined : value,
        )
        return JSON.parse(text)
    }

    // With a comment's thread due to be read, a check goes by the name stored and
    // reads the list first, leaving out its login check (collapse-check.ts)
    it.each([
        ['', '/api/me.json', {}, {}],
        [
            ', where one would leave out its login check',
            '/user/me.json',
            { track: true, notify: true },
            { collapse_checks: { user: 'alice', next: 1, asked: true, reads: {}, found: {}, misses: 0, loaded: 0 } },
        ],
    ])(
        'notice the new account though its name is stored already, and leave the same behind%s',
        async (_, firstRead, collapse, due) => {
            Object.assign(__getSyncStorage().options.collapse_status, collapse)
            Object.assign(__getLocalStorage(), due)
            const start = structuredClone([__getSyncStorage(), __getLocalStorage()])
            await switchToBob()
            await check()
            const unheard = left()
            const reads = asked
            expect(reads[0]).toBe(firstRead)
            __resetStorage(...start)
            fill([cookie('reddit_session', 'alices')])
            await switchToBob()
            await load(newPageFor('Bob'))
            expect(stored()).toBe('Bob')
            await check()
            // Reddit is asked who's signed in, as always, then for that account's
            // list, and no more is read than without the page
            expect(asked.slice(0, 2)).toEqual(['/api/me.json', '/user/me.json'])
            expect([...asked].sort()).toEqual([...reads].sort())
            expect(left()).toEqual(unheard)
            expect(stored()).toBe('Bob')
            expect(__getLocalStorage().own_items_check.user).toBe('bob')
        },
    )

    it('go on as the new account while Reddit refuses to say who is signed in', async () => {
        refusing = path => path === '/api/me.json'
        await switchToBob()
        await check()
        // Its list can't be taken for the one remembered, so nothing is checked
        expect(__getLocalStorage().own_items_check).not.toHaveProperty('ok')
        await load(newPageFor('Bob'))
        await check()
        expect(__getLocalStorage().own_items_check).toMatchObject({ user: 'bob', ok: expect.any(Number) })
        expect(stored()).toBe('Bob')
    })
})

describe('a sign-in after a check found nobody signed in', () => {
    beforeEach(async () => {
        await load(newPageFor('Alice'))
        signOut()
        await check()
        expect(__getLocalStorage().error_status).toBe('needs_user')
        asked = []
    })

    it('has Reddit asked who it is, once, as before, and its answer kept', async () => {
        signIn('bobs')
        await vi.waitFor(() => expect(__getLocalStorage().error_status).toBeUndefined())
        expect(asked).toEqual(['/api/me.json'])
        expect(stored()).toBe('Bob')
        expect(await whosePage('bob')).toBe('yes')
    })

    // Nor is the warning over: it's about the normal windows' login
    it('but not who Chrome’s incognito copy holds a login of, which it doesn’t ask', async () => {
        // It asks at most every 30 seconds
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(Date.now() + 60 * 1000)
        vi.stubGlobal('__BUILT_FOR__', 'chrome')
        chrome.extension.inIncognitoContext = true
        signIn('bobs')
        background.pageLoaded(TAB.id, TAB.url)
        await settle()
        expect(asked).toEqual([])
        expect(stored()).toBe('Alice')
        expect(__getLocalStorage().error_status).toBe('needs_user')
        // The normal one asks at once
        chrome.extension.inIncognitoContext = false
        signIn('bobs')
        await vi.waitFor(() => expect(__getLocalStorage().error_status).toBeUndefined())
        expect(asked).toEqual(['/api/me.json'])
        expect(stored()).toBe('Bob')
    })
})

// Another account's name, whoever stored it: a page, a check or a sign-in
describe('once another account’s name is stored', () => {
    // A browser reports a write that changes something, a moment later
    const areas = [browserMock.storage.local, chrome.storage.local]
    const real = areas.map(({ set }) => set)
    let badge
    beforeEach(() => {
        areas.forEach((area, i) => {
            area.set = (items, callback) => {
                const oldValue = stored()
                const done = real[i].call(area, items, callback)
                const change = { last_logged_in_user: { oldValue, newValue: stored() } }
                if (stored() !== oldValue) setTimeout(() => background.storageChanged(change, 'local'), 0)
                return done
            }
        })
        badge = vi.spyOn(chrome.browserAction, 'setBadgeText')
    })
    afterEach(() => areas.forEach((area, i) => (area.set = real[i])))

    const local = () => __getLocalStorage()
    const seenHidden = { t: Date.now(), since: Date.now() - 86400000, told: true }
    // The last check found that others can't see Alice's profile
    const hideAlice = () => {
        local().error_status = 'profile_publicly_empty'
        local().public_profile_unavailable = { alice: seenHidden }
    }

    it('the popup no longer says of it what the last check found of the one before', async () => {
        hideAlice()
        await switchToBob()
        expect(local().error_status).toBe('profile_publicly_empty')
        await load(newPageFor('Bob'))
        expect(stored()).toBe('Bob')
        expect(local()).not.toHaveProperty('error_status')
        expect(badge).toHaveBeenLastCalledWith(expect.objectContaining({ text: '' }))
        // It's kept for when Alice signs in again
        expect(local().public_profile_unavailable).toEqual({ alice: seenHidden })
        expect(asked).toEqual([])
    })

    it('it says so again as that one signs in again, with no check between', async () => {
        hideAlice()
        await switchToBob()
        await load(newPageFor('Bob'))
        expect(local()).not.toHaveProperty('error_status')
        signOut()
        await settle()
        signIn('alices')
        await load(newPageFor('Alice'))
        expect(stored()).toBe('Alice')
        expect(local().error_status).toBe('profile_publicly_empty')
        expect(badge).toHaveBeenLastCalledWith(expect.objectContaining({ text: '!' }))
    })

    it('nor does a check of the one before that ends only then', async () => {
        await switchToBob()
        await load(newPageFor('Bob'))
        await expect(reportPublicProfileShadowban('Alice', 'missing (404)', true)).rejects.toThrow()
        await settle()
        expect(local()).not.toHaveProperty('error_status')
        expect(local().public_profile_unavailable).toHaveProperty('alice')
        // As one of the account signed in does
        await expect(reportPublicProfileShadowban('bob', 'missing (404)', true)).rejects.toThrow()
        await settle()
        expect(local().error_status).toBe('profile_publicly_empty')
    })

    it('that stays where an earlier check found the same of it', async () => {
        hideAlice()
        local().public_profile_unavailable.bob = seenHidden
        await switchToBob()
        await load(newPageFor('Bob'))
        expect(stored()).toBe('Bob')
        expect(local().error_status).toBe('profile_publicly_empty')
    })

    it.each(['login_required', 'public_view_unavailable', 'rate_limited', 'viewer_signed_out'])(
        'so does %s, which is no word on an account',
        async status => {
            local().error_status = status
            await switchToBob()
            await load(newPageFor('Bob'))
            expect(stored()).toBe('Bob')
            expect(local().error_status).toBe(status)
        },
    )

    it('no page left from the one before is heard, where a check learned of it first', async () => {
        await switchToBob()
        await check()
        expect(stored()).toBe('Bob')
        await load(newPageFor('Alice'))
        expect(stored()).toBe('Bob')
        await load(newPageFor('Bob'))
        await load(oldPageFor('Alice'))
        expect(stored()).toBe('Bob')
        expect(await whosePage('Bob')).toBe('yes')
    })
})

// The browser holds that one's login while Reddit is slow to say who is signed in
describe('who Reddit names while, or after, a second account signs in', () => {
    const OPTIONS = { url: chrome.runtime.getURL('src/options.html') }
    let answer
    beforeEach(() => {
        browserMock.tabs.create = async () => ({ id: 42 })
        browserMock.tabs.update = async () => ({})
        browserMock.tabs.get = async id => ({ id })
        LOGINS.carols = 'Carol'
        __getLocalStorage().error_status = 'logged_in_view_unavailable'
        stall = new Promise(resolve => (answer = resolve))
        // It's asked at most every 30 seconds. Last in this file, as the clock goes on
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(Date.now() + 60 * 60 * 1000 * ++hours)
    })
    afterEach(() => {
        vi.useRealTimers()
        for (const name of ['create', 'update', 'get']) delete browserMock.tabs[name]
        delete LOGINS.carols
    })
    let hours = 0
    const asks = {
        'as a Reddit page loads': () => void background.pageLoaded(5, 'https://www.reddit.com/r/pics/'),
        'by the popup’s button': () => void background.send({ action: 'try-reconnect' }),
        'by a check': () => background.alarm(ALARM_NAME),
    }
    const isOnlyAlice = () => {
        expect(stored()).toBe('Alice')
        expect(Object.keys(__getSyncStorage().user_subscriptions)).toEqual(['Alice'])
        expect(JSON.stringify(__getSyncStorage())).not.toMatch(/carol/i)
    }
    const started = async ask => {
        ask()
        await vi.waitFor(() => expect(asked).toEqual(['/api/me.json']))
        expect(await background.send({ action: 'viewer-connect-start' }, OPTIONS)).toEqual({ ok: true })
        fill([cookie('reddit_session', 'carols')])
    }

    it.each(Object.entries(asks))('is never stored as the person’s own, asked %s', async (_, ask) => {
        await started(ask)
        answer()
        await settle(60)
        await finishViewerConnect(async () => 'Carol')
        await settle()
        expect(signedIn()).toBe('Alice')
        isOnlyAlice()
    })

    it('and a sign-in dated ahead, by a clock since put right, stops no check', async () => {
        stall = undefined
        __getLocalStorage().viewer_connect_result = { ok: true, t: Date.now() + 2 * 60 * 60 * 1000 }
        await check()
        expect(asked).toContain('/user/me.json')
    })

    it.each(Object.entries(asks))('nor once the sign-in is over by the answer, asked %s', async (_, ask) => {
        await started(ask)
        // The next question goes out with that login, and is answered after it's over
        let last
        const late = new Promise(resolve => (last = resolve))
        const { fetch } = globalThis
        globalThis.fetch = vi.fn(async (url, init) => {
            if (!String(url).includes('/api/me.json')) return fetch(url, init)
            const name = signedIn()
            await late
            return json(200, { data: { name } })
        })
        answer()
        await settle(60)
        await finishViewerConnect(async () => 'Carol')
        expect(signedIn()).toBe('Alice')
        last()
        await settle(60)
        isOnlyAlice()
    })
})
