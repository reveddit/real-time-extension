// Connecting a second account while Reddit refuses the login check (round 7's
// M3). The popup advises connecting one in just that state, and the sign-in
// used to wait for /api/me.json alone to say who signed in, so it was undone
// after 15 minutes. Now the main account's profile page says it (viewer.ts
// nameOnPage), read with the login the browser holds. Every page is made up,
// in the shape of the saves of 12-19 (tests/reddit-markup.js).

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage, __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { cookie, cookiesApi, fill, find, jar } from '../mocks/cookies.js'
import { blockPage, json, refusing, res, untilAborted } from '../mocks/responses.js'
import { getDiagEntries } from '../mocks/diag-entries.js'
import { oldComment, oldProfilePage, profileComment, profileFeed } from '../reddit-markup.js'
import { clearDiagLog } from '../../src/src/diaglog'
import { _resetLoggedInFetchState } from '../../src/src/logged-in-fetch'
import { checkForChanges } from '../../src/src/monitoring'
import { whoIsSignedIn } from '../../src/src/reddit-auth'
import {
    cancelViewerConnect,
    finishViewerConnect,
    isViewerConnecting,
    recoverViewerConnect,
    startViewerConnect,
    VIEWER_CONNECT_KEY,
    VIEWER_CONNECT_RESULT_KEY,
    VIEWER_CONNECT_TIMEOUT_MS,
    VIEWER_KEY,
    VIEWER_WHO_AM_I_TIMEOUT_MS,
} from '../../src/src/viewer'

const LOGIN_TAB = 42
const SECOND = 1000
const PAGE_EVERY = 10 * SECOND
const MAIN_COOKIES = [cookie('reddit_session', 'A-SESSION'), cookie('token_v2', 'A-TOKEN')]
const SECOND_COOKIES = [cookie('reddit_session', 'B-SESSION'), cookie('token_v2', 'B-TOKEN')]
const values = cookies => cookies.map(c => `${c.name}=${c.value}`).sort()
const jarHolds = () => values([...jar.values()])

const html = body => res(200, body, 'text/html; charset=utf-8')
const card = (words = 'Some words') =>
    profileComment('t1_c0a1', { author: 'alice', authorId: 't2_alice1', reader: 't2_bob1', html: `<p>${words}</p>` })
// alice's comments tab on new reddit, as a login reads it: its frame says it's
// signed in, and names the reader (name '' leaves that out, as pages did until
// 12-18). feed: the tab's cards, or none.
const tabOf = ({ name = 'bob', feed = profileFeed([card()]), signedIn = true, id = 't2_bob1' } = {}) =>
    '<!DOCTYPE html><html lang="en"><head><title>alice (u/alice) - Reddit</title></head><body>' +
    `<shreddit-app routeName="profile_comments"${signedIn ? ` user-logged-in="true" logged-in-user-id="${id}"` : ''}>` +
    (name ? `<shreddit-app-attrs logged-in-username="${name}"></shreddit-app-attrs>` : '') +
    `${feed}</shreddit-app></body></html>`
const EMPTY_TAB = '<shreddit-feed><div id="empty-feed-content">nothing yet</div></shreddit-feed>'
// The same tab for a login that kept old reddit
const oldTabOf = ({ name = 'bob', words = 'Some words' } = {}) =>
    '<!doctype html><html><head><script>r.setup({"ajax_domain": "www.reddit.com", ' +
    `"logged": ${name ? `"${name}"` : 'false'}, "user_id": ${name ? 123456789 : 'false'}})</script></head><body>` +
    oldProfilePage([oldComment('t1_c0a1', { author: 'alice', html: `<p>${words}</p>` })]) +
    '</body></html>'
const LOGIN_PAGE = '<!DOCTYPE html><html><body><shreddit-app><h1>Log In</h1></shreddit-app></body></html>'
const CAPTCHA =
    '<!DOCTYPE html><html><head><title>Reddit - Prove your humanity</title></head><body><h1>Prove your humanity</h1></body></html>'
// Reddit's puzzle page, whose answer the form sends back
const CHALLENGE =
    '<html><body><script>const solution = await(async e=>e+e)("ab");</script><form hidden method="GET">' +
    '<input type="hidden" name="js_challenge" value="1"/><input type="hidden" name="jsc_token" value="tok1"/>' +
    '<input type="hidden" name="jsc_orig_r" value=""/></form></body></html>'

// What Reddit answers: the login check, refused, and alice's page
let loginCheck
let page
const requests = path => globalThis.fetch.mock.calls.filter(([url]) => new URL(url).pathname.startsWith(path))
const pagesRead = () => requests('/user/')

// Each test starts well after the last one's reads, whose pace the module keeps
let clock = Date.now()
beforeEach(async () => {
    clock += 60 * 60 * SECOND
    vi.useFakeTimers({ now: clock })
    __resetStorage()
    _resetLoggedInFetchState()
    fill(MAIN_COOKIES)
    browserMock.cookies = cookiesApi
    browserMock.tabs.create = vi.fn(async () => ({ id: LOGIN_TAB }))
    browserMock.tabs.update = vi.fn(async () => ({}))
    browserMock.tabs.get = vi.fn(async id => ({ id }))
    loginCheck = blockPage
    page = () => html(tabOf())
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url, init) => {
            if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError')
            const { hostname, pathname } = new URL(url)
            if (pathname === '/api/me.json') return loginCheck(url, init)
            if (hostname === 'www.reddit.com' && pathname === '/user/alice/comments/') return page(url, init)
            throw new Error(`unexpected request: ${url}`)
        }),
    )
    await clearDiagLog()
})
afterEach(() => {
    vi.useRealTimers()
    for (const name of ['create', 'update', 'get']) delete browserMock.tabs[name]
    delete browserMock.cookies
})

const account = () => __getLocalStorage()[VIEWER_KEY]?.name
const result = () => __getLocalStorage()[VIEWER_CONNECT_RESULT_KEY]
const stored = () => __getLocalStorage()[VIEWER_CONNECT_KEY]
// The person signs in to the second account on Reddit's page, as alice's own
// cookies wait
const signIn = async ({ main = 'alice', as = SECOND_COOKIES } = {}) => {
    expect(await startViewerConnect(main)).toEqual({ ok: true })
    fill(as)
    globalThis.fetch.mockClear()
}
// The browser's events: a page loaded in the sign-in tab, or the tab closed
const pageLoaded = () => finishViewerConnect(whoIsSignedIn)
const tabClosed = () => finishViewerConnect(whoIsSignedIn, 'not_signed_in')
const after = ms => vi.advanceTimersByTimeAsync(ms)
// An outcome, with the time its waits take
const settle = async promise => {
    let done = false
    const settled = promise.then(() => (done = true))
    for (let i = 0; i < 90 && !done; i++) await after(SECOND)
    expect(done).toBe(true)
    return settled
}
const savedLog = async () => (await getDiagEntries()).map(entry => entry.m)
const NAMES = /\b(alice|bob|eve)\b/i

// Undone as before: no account, and alice's own login back
const undone = error => {
    expect(result()).toMatchObject({ ok: false, error })
    expect(account()).toBeUndefined()
    expect(jarHolds()).toEqual(values(MAIN_COOKIES))
}
const connected = () => {
    expect(result()).toMatchObject({ ok: true })
    expect(account()).toBe('bob')
    expect(values(__getLocalStorage()[VIEWER_KEY].cookies)).toEqual(values(SECOND_COOKIES))
    expect(jarHolds()).toEqual(values(MAIN_COOKIES))
}

describe("the main account's page says who signed in", () => {
    it('connects the account it names, from one page read with the browser’s own login and no cache', async () => {
        await signIn()
        await pageLoaded()
        connected()
        expect(pagesRead()).toHaveLength(1)
        const [url, init] = pagesRead()[0]
        expect(url).toBe('https://www.reddit.com/user/alice/comments/?sort=new')
        expect(init).toMatchObject({ credentials: 'include', cache: 'no-store' })
        // No name goes in the log from here
        expect((await savedLog()).join('\n')).not.toMatch(NAMES)
    })

    it.each([
        ['a login that kept old reddit', () => html(oldTabOf())],
        ['an account with no comments, or that hides them', () => html(tabOf({ feed: EMPTY_TAB }))],
    ])('for %s too', async (_, answer) => {
        page = answer
        await signIn()
        await pageLoaded()
        connected()
    })

    it('says so where it names the main account, as the login check does', async () => {
        page = () => html(tabOf({ name: 'Alice', id: 't2_alice1' }))
        await signIn({ as: [cookie('reddit_session', 'A-SESSION-2')] })
        await pageLoaded()
        undone('same_account')
    })

    it("solves the page's challenge, and tries once more past a block page, as the person's own pages are read", async () => {
        page = url => html(/js_challenge=1/.test(url) ? tabOf() : CHALLENGE)
        await signIn()
        await pageLoaded()
        connected()
        expect(pagesRead().map(([url]) => /js_challenge=1/.test(url))).toEqual([false, true])

        await after(PAGE_EVERY)
        delete __getLocalStorage()[VIEWER_KEY]
        page = refusing('no-store', () => html(tabOf()))
        await signIn()
        await pageLoaded()
        connected()
        expect(pagesRead().map(([, init]) => init.cache)).toEqual(['no-store', 'no-cache'])
    })
})

describe('only where the login check gave no clean answer', () => {
    it.each([
        ['names the second account', { data: { name: 'bob' } }, connected],
        ['says nobody is signed in', { data: {} }, () => expect(account()).toBeUndefined()],
    ])('no page is read when it %s', async (_, answer, then) => {
        loginCheck = () => json(200, answer)
        await signIn()
        await pageLoaded()
        then()
        expect(pagesRead()).toEqual([])
    })

    it("a page refused in Reddit's own words, not its block page's, isn't asked for again in the same question", async () => {
        page = () => res(403, '<!DOCTYPE html><html><body>This profile is private</body></html>', 'text/html')
        await signIn()
        await pageLoaded()
        expect(await isViewerConnecting()).toBe(true)
        expect(pagesRead()).toHaveLength(1)
    })

    it('no page is read with no main account known, nor with no login in the browser', async () => {
        await signIn({ main: '' })
        await pageLoaded()
        expect(account()).toBeUndefined()
        // Nor is it asked about at each check, as a sign-in from a main account is
        globalThis.fetch.mockClear()
        await recoverViewerConnect(whoIsSignedIn)
        expect(globalThis.fetch).not.toHaveBeenCalled()
        await settle(tabClosed())
        undone('unconfirmed')
        expect(pagesRead()).toEqual([])

        await signIn({ as: [cookie('loid', 'ANON')] })
        await pageLoaded()
        await settle(tabClosed())
        undone('not_signed_in')
        expect(globalThis.fetch).not.toHaveBeenCalled()
    })
})

describe("a page that doesn't say who signed in", () => {
    const SAYS_EVE = 'Try logged-in-username="eve" or "logged": "eve" here'
    const NOTHING_SAID = [
        ['names nobody, as pages did until 12-18', () => html(tabOf({ name: '' })), 'its page names no one'],
        ['is read signed out', () => html(tabOf({ name: '', signedIn: false })), 'its page names no one'],
        ['names someone but is read signed out', () => html(tabOf({ signedIn: false })), 'its page names no one'],
        ['gives a name that is no account’s', () => html(tabOf({ name: '[deleted]' })), 'its page names no one'],
        [
            'has a name only in the words of a comment',
            () => html(tabOf({ name: '', feed: profileFeed([card(SAYS_EVE)]) })),
            'its page names no one',
        ],
        [
            'has a name only in the words of a comment, on old reddit',
            () => html(oldTabOf({ name: '', words: SAYS_EVE })),
            'its page names no one',
        ],
        ['is another page, though it names the reader', () => html(tabOf({ feed: '' })), 'comments page unreadable'],
        ['is a login page', () => html(LOGIN_PAGE), 'comments page unreadable'],
        ['asks to prove the reader is human', () => html(CAPTCHA), 'comments page unreadable'],
        ['is refused with the block page', blockPage, 'www.reddit.com request failed: 403'],
        ['is refused with a 429', () => res(429, ''), 'www.reddit.com request failed: 429'],
        [
            'never comes',
            () => {
                throw new TypeError('Failed to fetch')
            },
            'Failed to fetch',
        ],
    ]
    it.each(NOTHING_SAID)('%s: the sign-in waits, and one that ends says so', async (_, answer, why) => {
        page = answer
        await signIn()
        await pageLoaded()
        expect(await isViewerConnecting()).toBe(true)
        expect(account()).toBeUndefined()
        expect(jarHolds()).toEqual(values(SECOND_COOKIES))
        await settle(tabClosed())
        undone('unconfirmed')
        // The log says what the page was, and names nobody
        const log = (await savedLog()).join('\n')
        expect(log).toContain(`sign-in ended without connecting (unconfirmed: ${why}); the main login is back`)
        expect(log).not.toMatch(NAMES)
    })
})

describe('how often a page is read, and for how long', () => {
    it('one for each time the sign-in asks, none within 10 seconds of the last, which a closed tab waits for', async () => {
        page = () => html(tabOf({ name: '' }))
        await signIn()
        await pageLoaded()
        expect(pagesRead()).toHaveLength(1)
        // Pages that load while one is being asked about are the same question
        const again = Promise.all([pageLoaded(), pageLoaded()])
        await after(PAGE_EVERY - 1)
        expect(pagesRead()).toHaveLength(1)
        await after(1)
        await again
        expect(pagesRead()).toHaveLength(2)

        // The person closes the tab right away: they're asked about once more,
        // when a page may be read again
        await after(2 * SECOND)
        page = () => html(tabOf())
        const closed = tabClosed()
        await after(PAGE_EVERY - 2 * SECOND - 1)
        expect(pagesRead()).toHaveLength(2)
        await after(1)
        await closed
        expect(pagesRead()).toHaveLength(3)
        connected()
    })

    it('a clock set back meanwhile holds no page up', async () => {
        page = () => html(tabOf({ name: '' }))
        await signIn()
        await pageLoaded()
        vi.setSystemTime(clock - 60 * 60 * SECOND)
        page = () => html(tabOf())
        await pageLoaded()
        connected()
    })

    it('within the wait a sign-in has, whatever the login check took of it, so a cancel behind it still works', async () => {
        let signal
        loginCheck = () => new Promise(resolve => setTimeout(() => resolve(blockPage()), 4 * SECOND))
        page = (url, init) => {
            signal = init.signal
            return untilAborted(signal)
        }
        await signIn()
        const finishing = pageLoaded()
        const cancelled = cancelViewerConnect('cancelled')
        await after(VIEWER_WHO_AM_I_TIMEOUT_MS - 1)
        expect(pagesRead()).toHaveLength(1)
        expect(signal.aborted).toBe(false)
        expect(await isViewerConnecting()).toBe(true)
        await after(1)
        await Promise.all([finishing, cancelled])
        undone('cancelled')
        // Nothing of the second account's comes in after alice's login is back
        expect(signal.aborted).toBe(true)
        await after(VIEWER_WHO_AM_I_TIMEOUT_MS)
        expect(pagesRead()).toHaveLength(1)
    })

    it('and none once that wait is over, where the login check took all of it', async () => {
        let refuseIt
        await signIn()
        const slow = finishViewerConnect(() => new Promise((_, reject) => (refuseIt = reject)), 'not_signed_in')
        await after(VIEWER_WHO_AM_I_TIMEOUT_MS)
        await slow
        undone('unconfirmed')
        // Refused at last, after the sign-in gave up on it
        refuseIt(new Error('refused'))
        await after(PAGE_EVERY)
        expect(pagesRead()).toEqual([])
    })

    it("a tab closed while its page is read ends the sign-in, connected if the page names who's reading", async () => {
        for (const [answer, then] of [
            [() => html(tabOf()), connected],
            [() => html(tabOf({ name: '' })), () => undone('unconfirmed')],
        ]) {
            page = () => new Promise(resolve => setTimeout(() => resolve(answer()), 3 * SECOND))
            delete __getLocalStorage()[VIEWER_KEY]
            await signIn()
            const finishing = pageLoaded()
            await after(SECOND)
            const closed = tabClosed()
            await settle(Promise.all([finishing, closed]))
            then()
            await after(PAGE_EVERY)
        }
    })
})

describe('a sign-in nothing more is heard of', () => {
    // Reddit doesn't say who signed in, and the person is done with the tab
    const leftUnsure = async () => {
        page = blockPage
        await signIn()
        await settle(pageLoaded())
        expect(stored().unsure).toBe(true)
        await after(60 * SECOND)
        globalThis.fetch.mockClear()
    }

    it('is asked about once more at each check, until Reddit says', async () => {
        await leftUnsure()
        await recoverViewerConnect(whoIsSignedIn)
        expect(pagesRead()).toHaveLength(1)
        expect(await isViewerConnecting()).toBe(true)
        await after(60 * SECOND)
        page = () => html(tabOf())
        await recoverViewerConnect(whoIsSignedIn)
        connected()
    })

    // A 429 can last for all of its 15 minutes, and each ask is three requests
    it('is asked about less and less often while Reddit goes on refusing, and at once as a page loads in its tab', async () => {
        const limited = () => res(429, '')
        loginCheck = limited
        page = limited
        await signIn()
        await settle(pageLoaded())
        const asked = []
        for (let minute = 1; minute < 15; minute++) {
            await after(60 * SECOND)
            const before = pagesRead().length
            await recoverViewerConnect(whoIsSignedIn)
            if (pagesRead().length > before) asked.push(minute)
        }
        expect(asked).toEqual([1, 2, 4, 8])
        // With the one as they signed in
        expect(requests('/')).toHaveLength(5 * 3)
        page = () => html(tabOf())
        await pageLoaded()
        connected()
    })

    it('starts that over once Reddit says nobody is signed in', async () => {
        await leftUnsure()
        for (let minute = 0; minute < 6; minute++) {
            await recoverViewerConnect(whoIsSignedIn)
            await after(60 * SECOND)
        }
        loginCheck = () => json(200, { data: {} })
        await pageLoaded()
        expect(stored().unsure).toBe(false)
        // They sign in again, and Reddit doesn't say who
        loginCheck = blockPage
        await pageLoaded()
        for (let ask = 1; ask <= 2; ask++) {
            await after(60 * SECOND)
            globalThis.fetch.mockClear()
            await recoverViewerConnect(whoIsSignedIn)
            expect(pagesRead(), `ask ${ask}`).toHaveLength(1)
        }
    })

    it('sends only its own question at a check, which reads nothing for the person', async () => {
        await leftUnsure()
        await settle(checkForChanges())
        expect(new Set(requests('/').map(([url]) => new URL(url).pathname))).toEqual(
            new Set(['/api/me.json', '/user/alice/comments/']),
        )
        expect(pagesRead()).toHaveLength(1)
        expect(await savedLog()).toContain('[reveddit] checkForChanges: skipping, a second account is signing in')
    })

    it('is not asked about as the background starts, nor at a check while nobody has signed in', async () => {
        await leftUnsure()
        await recoverViewerConnect(whoIsSignedIn, false)
        expect(globalThis.fetch).not.toHaveBeenCalled()
        // Signed out again on Reddit's page, by its own answer
        loginCheck = () => json(200, { data: {} })
        await pageLoaded()
        expect(stored().unsure).toBe(false)
        globalThis.fetch.mockClear()
        await recoverViewerConnect(whoIsSignedIn)
        expect(globalThis.fetch).not.toHaveBeenCalled()
        await cancelViewerConnect('cancelled')

        await signIn({ as: [] })
        await pageLoaded()
        await recoverViewerConnect(whoIsSignedIn)
        expect(await isViewerConnecting()).toBe(true)
        expect(globalThis.fetch).not.toHaveBeenCalled()
    })

    it('ends after its 15 minutes all the same, connected if a page then says who signed in', async () => {
        for (const [answer, then] of [
            [blockPage, () => undone('timed_out')],
            [() => html(tabOf()), connected],
        ]) {
            await leftUnsure()
            page = answer
            await after(VIEWER_CONNECT_TIMEOUT_MS)
            await recoverViewerConnect(whoIsSignedIn)
            then()
        }
    })
})

// Reddit's answer is of the login that asked, and the cookies saved are the
// browser's once it's in
describe('a login that changes before Reddit has answered', () => {
    const CAROLS = [cookie('reddit_session', 'C-SESSION'), cookie('token_v2', 'C-TOKEN')]
    const RENEWED = [cookie('reddit_session', 'B-SESSION-2'), cookie('token_v2', 'B-TOKEN')]
    const HOLDERS = { 'A-SESSION-2': 'alice', 'B-SESSION': 'bob', 'B-SESSION-2': 'bob', 'C-SESSION': 'carol' }
    const holds = cookies => find('reddit_session')?.value === cookies[0].value
    // Reddit names whoever asked, the change made by the time it does
    const as = (change, answer) => () => {
        const name = HOLDERS[find('reddit_session')?.value]
        change()
        return answer(name)
    }
    const SAYS = [
        ['the page', change => (page = as(change, name => html(tabOf({ name, id: 't2_x1' })))), pagesRead],
        [
            'the login check',
            change => (loginCheck = as(change, name => json(200, { data: { name } }))),
            () => requests('/api/me.json'),
        ],
    ]

    it.each(SAYS)('to another account: %s is asked once more, and that account connects', async (_, says, asks) => {
        says(() => fill(CAROLS))
        for (const first of [SECOND_COOKIES, [cookie('reddit_session', 'A-SESSION-2')]]) {
            await signIn({ as: first })
            await settle(pageLoaded())
            expect(result()).toMatchObject({ ok: true })
            expect(account()).toBe('carol')
            expect(values(__getLocalStorage()[VIEWER_KEY].cookies)).toEqual(values(CAROLS))
            expect(jarHolds()).toEqual(values(MAIN_COOKIES))
            expect(asks()).toHaveLength(2)
            await after(PAGE_EVERY)
            delete __getLocalStorage()[VIEWER_KEY]
        }
    })

    it.each(SAYS)('by its cookie alone, at every answer: %s is asked once more', async (_, says, asks) => {
        says(() => fill(holds(SECOND_COOKIES) ? RENEWED : SECOND_COOKIES))
        await signIn()
        await settle(pageLoaded())
        connected()
        expect(asks()).toHaveLength(2)
    })

    it('with Reddit not saying the second time: the first name stands, and nothing more is asked', async () => {
        page = as(
            () => (page = () => res(429, '')),
            name => (fill(RENEWED), html(tabOf({ name }))),
        )
        await signIn()
        await settle(pageLoaded())
        expect(result()).toMatchObject({ ok: true })
        expect(account()).toBe('bob')
        expect(values(__getLocalStorage()[VIEWER_KEY].cookies)).toEqual(values(RENEWED))
        expect(pagesRead()).toHaveLength(2)
    })

    it.each(SAYS)("to none: %s isn't asked again, as nobody is signed in", async (_, says, asks) => {
        says(() => fill([]))
        await signIn()
        await settle(pageLoaded())
        expect(await isViewerConnecting()).toBe(true)
        await settle(tabClosed())
        undone('not_signed_in')
        expect(asks()).toHaveLength(1)
    })

    it('with no name in the answer: nothing more is asked than for any sign-in', async () => {
        page = () => (fill(CAROLS), res(429, ''))
        await signIn()
        await settle(pageLoaded())
        expect(stored().unsure).toBe(true)
        expect(pagesRead()).toHaveLength(1)
    })
})

describe('a second account connected before', () => {
    const BEFORE = { name: 'carol', token: 'ab'.repeat(16), cookies: [], connectedAt: 1 }
    it.each([
        ['is cancelled', () => cancelViewerConnect('cancelled'), 'cancelled'],
        ['has its tab closed with nobody signed in', () => (fill([]), tabClosed()), 'not_signed_in'],
        ['ends with Reddit not saying who signed in', () => ((page = blockPage), tabClosed()), 'unconfirmed'],
        ['is of the main account', () => ((page = () => html(tabOf({ name: 'alice' }))), pageLoaded()), 'same_account'],
    ])('is still there when the sign-in %s', async (_, end, error) => {
        await browserMock.storage.local.set({ [VIEWER_KEY]: BEFORE })
        await signIn()
        await settle(end())
        expect(result()).toMatchObject({ ok: false, error })
        expect(__getLocalStorage()[VIEWER_KEY]).toEqual(BEFORE)
        expect(find('reddit_session').value).toBe('A-SESSION')
    })
})

// Last, as the background's own listeners stay once it's loaded
describe('the background', () => {
    it('sends nothing for such a sign-in as it starts, then connects it as a page loads in its tab', async () => {
        vi.useRealTimers()
        const { fetch } = globalThis
        // Not loadBackground's fetch, which never answers and keeps no count
        Object.defineProperty(globalThis, 'fetch', { configurable: true, get: () => fetch, set() {} })
        const main = MAIN_COOKIES.map(({ session, ...stored }) => stored)
        const waiting = { started: Date.now(), mainUser: 'alice', main, tabId: LOGIN_TAB, unsure: true }
        __resetStorage({}, { last_logged_in_user: 'alice', [VIEWER_CONNECT_KEY]: waiting })
        fill(SECOND_COOKIES)
        const { pageLoaded } = await loadBackground()
        await new Promise(resolve => setTimeout(resolve, 50))
        expect(requests('/')).toEqual([])
        expect(await isViewerConnecting()).toBe(true)
        pageLoaded(LOGIN_TAB, 'https://www.reddit.com/')
        await vi.waitFor(() => expect(result()).toBeDefined())
        connected()
        expect(pagesRead()).toHaveLength(1)
    })
})
