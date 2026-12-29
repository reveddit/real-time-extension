// The second Reddit account (viewer.ts): connecting it through reddit's own
// login page while the user's cookies are set aside and put back, the gates
// that keep everything else still meanwhile, the header rule that puts its
// cookies on the extension's own marked requests, and the lookup of the
// user's own items through it (viewer-lookup.ts lookupItemsByID_fromViewer).

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage, __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'

import {
    startViewerConnect,
    finishViewerConnect,
    cancelViewerConnect,
    recoverViewerConnect,
    disconnectViewer,
    installViewerHeaderRule,
    isViewerConnecting,
    hasViewerConnectedSince,
    wwwCookieHeader,
    viewerCookieHeaderFor,
    settableCookie,
    toStoredCookie,
    viewerUrl,
    isViewerRequestUrl,
    fetchJsonAsViewer,
    _viewerFetchState,
    VIEWER_FETCH_TIMEOUT_MS,
    VIEWER_KEY,
    VIEWER_CONNECT_KEY,
    VIEWER_CONNECT_RESULT_KEY,
    VIEWER_CONNECT_TIMEOUT_MS,
    VIEWER_CONNECT_ALARM,
    VIEWER_WHO_AM_I_TIMEOUT_MS,
    VIEWER_LOGIN_URL,
    VIEWER_RULE_ID,
    SECOND_ACCOUNT_NEW,
} from '../../src/src/viewer'
import { storeRedditCookies } from '../../src/src/reddit-cookies'
import { lookupItemsByID, getThreadFetcher } from '../../src/src/requests'
import { _viewerTiming } from '../../src/src/viewer-lookup'
import {
    lookupWarningToKeep,
    ABSENT_VERIFY_UNAVAILABLE,
    VIEWER_SIGNED_OUT,
    VIEWER_UNAVAILABLE,
    VIEWER_VERIFY_UNAVAILABLE,
    PROFILE_PUBLICLY_EMPTY,
    getItemsCheckStatus,
    recordWwwDetectOutcome,
    recordUnreadableTabOutcome,
    recordAbsentVerifyOutcome,
    recordPaginationOutcome,
} from '../../src/src/lookup-status'
import { checkForChanges } from '../../src/src/monitoring'
import { getUserInit } from '../../src/src/storage'
import { ALL_PRIVATE } from '../mocks/background.js'
import { json, res, untilAborted, blockPage, refusing } from '../mocks/responses.js'
import { cookie, jar, cookieKey as key, fill, cookiesApi } from '../mocks/cookies.js'
import { thingIdEl, emptyStatePage, commentsPage, commentEl } from '../mocks/public-profile.js'
import { APPROVED } from '../../src/src/common'

const TOKEN = 'ab'.repeat(16)
const LOGIN_TAB = 42

const MAIN = [
    cookie('reddit_session', 'A-SESSION'),
    cookie('token_v2', 'A-TOKEN', { sameSite: 'unspecified', expirationDate: 1900000000 }),
    cookie('csrf_token', 'A-CSRF', {
        domain: 'www.reddit.com',
        hostOnly: true,
        httpOnly: false,
        sameSite: 'strict',
        session: true,
        expirationDate: undefined,
    }),
]
const SECOND = [cookie('reddit_session', 'B-SESSION'), cookie('token_v2', 'B-TOKEN'), cookie('loid', 'B-LOID')]

const jarValues = () =>
    [...jar.values()]
        .map(c => `${c.name}=${c.value}`)
        .sort()
        .join('; ')

const savedTabs = { ...browserMock.tabs }
const savedChrome = { tabs: { ...globalThis.chrome.tabs }, sync: globalThis.chrome.storage.sync.get }

beforeEach(() => {
    __resetStorage()
    fill(MAIN)
    browserMock.cookies = cookiesApi
    browserMock.tabs.create = vi.fn(async () => ({ id: LOGIN_TAB }))
    browserMock.tabs.update = vi.fn(async () => ({}))
    browserMock.tabs.get = vi.fn(async id => ({ id }))
    _viewerTiming.delayMs = 0
    Object.assign(_viewerFetchState, { preferredCacheMode: {}, latestMode: {}, doubleBlockAt: {} })
    globalThis.fetch = vi.fn(async url => {
        throw new Error(`unexpected network call: ${url}`)
    })
})

afterEach(() => {
    Object.assign(browserMock.tabs, savedTabs)
    delete browserMock.tabs.create
    delete browserMock.tabs.update
    delete browserMock.tabs.get
    delete browserMock.cookies
    Object.assign(globalThis.chrome.tabs, savedChrome.tabs)
    globalThis.chrome.storage.sync.get = savedChrome.sync
    delete globalThis.chrome.cookies
    delete globalThis.chrome.declarativeNetRequest
})

describe('the second account cookies', () => {
    it('go back as they were: a host-only cookie without a domain, a session cookie without an expiry', () => {
        const [session, token, csrf] = MAIN.map(toStoredCookie)
        expect(settableCookie(session)).toEqual({
            url: 'https://reddit.com/',
            name: 'reddit_session',
            value: 'A-SESSION',
            path: '/',
            secure: true,
            httpOnly: true,
            domain: '.reddit.com',
            sameSite: 'no_restriction',
            expirationDate: 2000000000,
            storeId: '0',
        })
        expect(settableCookie(token).sameSite).toBeUndefined()
        const hostOnly = settableCookie(csrf)
        expect(hostOnly.url).toBe('https://www.reddit.com/')
        expect(hostOnly.domain).toBeUndefined()
        expect(hostOnly.expirationDate).toBeUndefined()
    })

    it("make the Cookie header www.reddit.com would get: that host's, path /, unexpired", () => {
        const cookies = [
            ...SECOND,
            cookie('old_only', 'x', { domain: 'old.reddit.com', hostOnly: true }),
            cookie('apex_only', 'x', { domain: 'reddit.com', hostOnly: true }),
            cookie('deep', 'x', { path: '/r/' }),
            cookie('stale', 'x', { expirationDate: 1000 }),
            cookie('www', 'w', { domain: 'www.reddit.com', hostOnly: true }),
        ].map(toStoredCookie)
        expect(wwwCookieHeader(cookies, 1800000000)).toBe(
            'reddit_session=B-SESSION; token_v2=B-TOKEN; loid=B-LOID; www=w',
        )
    })

    it('ride only on URLs carrying the current secret marker', () => {
        const url = viewerUrl('https://www.reddit.com/user/alice/comments.json?sort=new', TOKEN)
        expect(url).toBe(`https://www.reddit.com/user/alice/comments.json?sort=new&rv_viewer=${TOKEN}`)
        expect(isViewerRequestUrl(url, TOKEN)).toBe(true)
        expect(isViewerRequestUrl(viewerUrl('https://www.reddit.com/api/me.json', TOKEN), TOKEN)).toBe(true)
        expect(isViewerRequestUrl(viewerUrl('https://www.reddit.com/x', 'cd'.repeat(16)), TOKEN)).toBe(false)
        expect(isViewerRequestUrl(`https://www.reddit.com/x?rv_viewer=${TOKEN}0`, TOKEN)).toBe(false)
        expect(isViewerRequestUrl(`https://old.reddit.com/x?rv_viewer=${TOKEN}`, TOKEN)).toBe(false)
        expect(isViewerRequestUrl('https://www.reddit.com/x?rv_viewer=1', '1')).toBe(false)
    })

    it('go on each Firefox request as it is sent, so one that has expired since stays off', () => {
        const viewer = {
            token: TOKEN,
            cookies: [SECOND[0], { ...SECOND[1], expirationDate: 1500 }].map(toStoredCookie),
        }
        const url = viewerUrl('https://www.reddit.com/api/me.json', TOKEN)
        expect(viewerCookieHeaderFor(url, viewer, 1000)).toBe('reddit_session=B-SESSION; token_v2=B-TOKEN')
        expect(viewerCookieHeaderFor(url, viewer, 2000)).toBe('reddit_session=B-SESSION')
        expect(
            viewerCookieHeaderFor(viewerUrl('https://www.reddit.com/api/me.json', 'cd'.repeat(16)), viewer, 1000),
        ).toBe('')
        expect(viewerCookieHeaderFor(url, null)).toBe('')
    })
})

describe('connecting a second account', () => {
    const signInAs = cookies => cookies.forEach(c => jar.set(key(c), { ...c }))

    it("sets the user's cookies aside, then keeps the second account's and puts the user's back exactly", async () => {
        expect(await startViewerConnect('alice')).toEqual({ ok: true })
        expect(jar.size).toBe(0)
        expect(browserMock.tabs.create).toHaveBeenCalledWith({ url: VIEWER_LOGIN_URL, active: true })
        expect(__getLocalStorage()[VIEWER_CONNECT_KEY]).toMatchObject({ mainUser: 'alice', tabId: LOGIN_TAB })
        expect(await isViewerConnecting()).toBe(true)

        signInAs(SECOND)
        await finishViewerConnect(async () => 'bob')

        const account = __getLocalStorage()[VIEWER_KEY]
        expect(account.name).toBe('bob')
        expect(account.token).toMatch(/^[0-9a-f]{32}$/)
        expect(account.cookies.map(c => c.value).sort()).toEqual(['B-LOID', 'B-SESSION', 'B-TOKEN'])
        // every attribute back, a session cookie still without an expiry
        expect([...jar.values()]).toEqual(
            expect.arrayContaining(
                MAIN.map(({ expirationDate, ...c }) =>
                    expect.objectContaining({ ...c, ...(expirationDate && { expirationDate }) }),
                ),
            ),
        )
        expect(jarValues()).toBe('csrf_token=A-CSRF; reddit_session=A-SESSION; token_v2=A-TOKEN')
        expect(jar.get('www.reddit.com|/|csrf_token')).toMatchObject({ hostOnly: true, session: true })
        expect(await isViewerConnecting()).toBe(false)
        expect(__getLocalStorage()[VIEWER_CONNECT_RESULT_KEY]).toMatchObject({ ok: true })
        expect(browserMock.tabs.update).toHaveBeenCalledWith(LOGIN_TAB, {
            url: 'chrome-extension://fakeidsrc/options.html#second-account',
        })
    })

    // A check that asked who's signed in meanwhile takes no name then (monitoring.ts)
    it.each([
        ['finished', () => finishViewerConnect(async () => 'bob')],
        ['cancelled', () => cancelViewerConnect('cancelled')],
    ])('one that is %s is under way or over at each of its writes, never neither', async (_, end) => {
        const since = Date.now()
        await startViewerConnect('alice')
        signInAs(SECOND)
        const { local } = browserMock.storage
        const seen = []
        const spies = ['set', 'remove'].map(method => {
            const write = local[method]
            return vi.spyOn(local, method).mockImplementation(async (...args) => {
                await write.apply(local, args)
                seen.push(await hasViewerConnectedSince(since))
            })
        })
        await end()
        spies.forEach(spy => spy.mockRestore())
        expect(seen.length).toBeGreaterThan(1)
        expect(seen).not.toContain(false)
        expect(__getLocalStorage()).not.toHaveProperty(VIEWER_CONNECT_KEY)
    })

    it('one cancelled while the browser saves nothing more is over all the same', async () => {
        await startViewerConnect('alice')
        const full = vi.spyOn(browserMock.storage.local, 'set').mockRejectedValue(new Error('QUOTA_BYTES exceeded'))
        await cancelViewerConnect('cancelled').catch(() => {})
        full.mockRestore()
        expect(await isViewerConnecting()).toBe(false)
        expect(jarValues()).toBe('csrf_token=A-CSRF; reddit_session=A-SESSION; token_v2=A-TOKEN')
    })

    it("a sign-in cancelled as its tab opens sends that tab away from reddit's login page, where nothing would watch a sign-in", async () => {
        let opened
        browserMock.tabs.create = vi.fn(
            () =>
                new Promise(resolve => {
                    opened = () => resolve({ id: LOGIN_TAB })
                }),
        )
        const start = startViewerConnect('alice')
        await vi.waitFor(() => expect(opened).toBeDefined())
        await cancelViewerConnect('cancelled')
        opened()
        expect(await start).toEqual({ ok: true })
        expect(await isViewerConnecting()).toBe(false)
        expect(browserMock.tabs.update).toHaveBeenCalledWith(LOGIN_TAB, {
            url: 'chrome-extension://fakeidsrc/options.html#second-account',
        })
    })

    it('sets an alarm that ends the sign-in on time, whatever the monitoring interval', async () => {
        const create = vi.spyOn(globalThis.chrome.alarms, 'create')
        await startViewerConnect('alice')
        expect(create).toHaveBeenCalledWith(VIEWER_CONNECT_ALARM, {
            delayInMinutes: VIEWER_CONNECT_TIMEOUT_MS / 60000 + 0.5,
        })
    })

    it("a new second account starts without the last one's warning, on the icon too, but other warnings stay", async () => {
        const badge = vi.spyOn(globalThis.chrome.action, 'setBadgeText')
        __getLocalStorage().error_status = 'viewer_signed_out'
        __getLocalStorage().viewer_lookup_consecutive_failures = 3
        await startViewerConnect('alice')
        signInAs(SECOND)
        await finishViewerConnect(async () => 'carol')
        expect(__getLocalStorage().error_status).toBe(SECOND_ACCOUNT_NEW)
        expect(__getLocalStorage().viewer_lookup_consecutive_failures).toBeUndefined()
        expect(badge.mock.calls).toEqual([[{ text: '!' }]])
        await disconnectViewer()
        expect(__getLocalStorage()).not.toHaveProperty('error_status')
        expect(badge.mock.calls.at(-1)).toEqual([{ text: '' }])

        __getLocalStorage().error_status = 'login_required'
        await disconnectViewer()
        expect(__getLocalStorage().error_status).toBe('login_required')
    })

    // The logged-out view's counts say nothing of a second account, which a
    // rest would hand them to (requests.ts lookupItemsByID). Each is written
    // here by lookup-status.ts's own function, so a count renamed there can't
    // be missed.
    it.each([
        [
            'the profile lookup failing with a www.reddit.com tab open',
            () => recordWwwDetectOutcome(false, { withTab: true }),
        ],
        ['the comments tab unreadable', () => recordUnreadableTabOutcome('t1')],
        ['the posts tab unreadable', () => recordUnreadableTabOutcome('t3')],
        ['page checks resolving nothing', () => recordAbsentVerifyOutcome(false)],
        ["the profile's older pages unread", () => recordPaginationOutcome(true)],
    ])(
        "a second account connecting ends the logged-out view's count of %s, and the warning that advised it",
        async (_, fail) => {
            for (let i = 0; i < 4; i++) await fail()
            const counts = Object.keys(__getLocalStorage()).filter(name => !name.startsWith('diag_'))
            expect(counts).not.toEqual([])
            __getLocalStorage().error_status = 'profile_comments_unreadable'
            await startViewerConnect('alice')
            signInAs(SECOND)
            await finishViewerConnect(async () => 'bob')
            expect(__getLocalStorage()[VIEWER_KEY]).toMatchObject({ name: 'bob' })
            for (const name of counts) expect(__getLocalStorage()).not.toHaveProperty(name)
            expect(__getLocalStorage().error_status).toBe(SECOND_ACCOUNT_NEW)
        },
    )

    it("a sign-in that connects nobody, and a second account disconnecting, leave the logged-out view's counts and warning", async () => {
        __getLocalStorage().comments_tab_unreadable_consecutive = 3
        __getLocalStorage().www_detect_consecutive_failures = 2
        __getLocalStorage().error_status = 'public_view_unavailable'
        await startViewerConnect('alice')
        signInAs(MAIN)
        await finishViewerConnect(async () => 'alice')
        expect(__getLocalStorage()[VIEWER_CONNECT_RESULT_KEY]).toMatchObject({ ok: false, error: 'same_account' })
        await disconnectViewer()
        expect(__getLocalStorage().comments_tab_unreadable_consecutive).toBe(3)
        expect(__getLocalStorage().www_detect_consecutive_failures).toBe(2)
        expect(__getLocalStorage().error_status).toBe('public_view_unavailable')
    })

    it("signing in to the user's own account again connects nothing", async () => {
        await startViewerConnect('alice')
        signInAs(MAIN)
        await finishViewerConnect(async () => 'Alice')
        expect(__getLocalStorage()[VIEWER_KEY]).toBeUndefined()
        expect(__getLocalStorage()[VIEWER_CONNECT_RESULT_KEY]).toMatchObject({ ok: false, error: 'same_account' })
        expect(jarValues()).toBe('csrf_token=A-CSRF; reddit_session=A-SESSION; token_v2=A-TOKEN')
    })

    it('waits while nobody has signed in, unless told to end; cancelling puts the login back', async () => {
        await startViewerConnect('alice')
        await finishViewerConnect(async () => null)
        expect(await isViewerConnecting()).toBe(true)
        await finishViewerConnect(async () => null, 'not_signed_in')
        expect(await isViewerConnecting()).toBe(false)
        expect(__getLocalStorage()[VIEWER_CONNECT_RESULT_KEY]).toMatchObject({ ok: false, error: 'not_signed_in' })
        expect(jarValues()).toBe('csrf_token=A-CSRF; reddit_session=A-SESSION; token_v2=A-TOKEN')

        await startViewerConnect('alice')
        signInAs(SECOND)
        await cancelViewerConnect('cancelled')
        expect(__getLocalStorage()[VIEWER_KEY]).toBeUndefined()
        expect(jarValues()).toBe('csrf_token=A-CSRF; reddit_session=A-SESSION; token_v2=A-TOKEN')
    })

    it('a sign-in whose tab is gone, or that ran too long, ends when the worker looks again', async () => {
        await startViewerConnect('alice')
        await recoverViewerConnect(async () => null)
        expect(await isViewerConnecting()).toBe(true)
        browserMock.tabs.get = vi.fn(async () => {
            throw new Error('No tab with id: 42')
        })
        await recoverViewerConnect(async () => null)
        expect(await isViewerConnecting()).toBe(false)

        await startViewerConnect('alice')
        __getLocalStorage()[VIEWER_CONNECT_KEY].started = Date.now() - VIEWER_CONNECT_TIMEOUT_MS - 1000
        signInAs(SECOND)
        await recoverViewerConnect(async () => 'bob')
        expect(__getLocalStorage()[VIEWER_KEY].name).toBe('bob')
        expect(jarValues()).toBe('csrf_token=A-CSRF; reddit_session=A-SESSION; token_v2=A-TOKEN')
    })

    // A whoAmI that answers only when told to, and says when it's been asked
    const heldWhoAmI = () => {
        let answer
        let asked
        const wasAsked = new Promise(resolve => (asked = resolve))
        const whoAmI = () =>
            new Promise(resolve => {
                answer = resolve
                asked()
            })
        return { whoAmI, wasAsked, answer: name => answer(name) }
    }

    it('a tab closed while a finish is under way still ends the sign-in', async () => {
        await startViewerConnect('alice')
        const held = heldWhoAmI()
        // The login tab reached a reddit page, then closed before reddit said who's signed in
        const finishing = finishViewerConnect(held.whoAmI)
        const closed = finishViewerConnect(async () => null, 'not_signed_in')
        await held.wasAsked
        held.answer(null)
        await Promise.all([finishing, closed])
        expect(await isViewerConnecting()).toBe(false)
        expect(__getLocalStorage()[VIEWER_CONNECT_RESULT_KEY]).toMatchObject({ ok: false, error: 'not_signed_in' })
        expect(jarValues()).toBe('csrf_token=A-CSRF; reddit_session=A-SESSION; token_v2=A-TOKEN')
    })

    it('a cancel pressed while a finish saves waits for it, so the second account keeps its own cookies', async () => {
        await startViewerConnect('alice')
        signInAs(SECOND)
        const held = heldWhoAmI()
        const finishing = finishViewerConnect(held.whoAmI)
        await held.wasAsked
        const cancelled = cancelViewerConnect('cancelled')
        // Time for a cancel that didn't wait its turn to put the user's cookies back
        await new Promise(resolve => setTimeout(resolve, 20))
        held.answer('bob')
        await Promise.all([finishing, cancelled])
        expect(
            __getLocalStorage()
                [VIEWER_KEY].cookies.map(c => c.value)
                .sort(),
        ).toEqual(['B-LOID', 'B-SESSION', 'B-TOKEN'])
        expect(jarValues()).toBe('csrf_token=A-CSRF; reddit_session=A-SESSION; token_v2=A-TOKEN')
        expect(await isViewerConnecting()).toBe(false)
    })

    it("a sign-in ended while reddit won't say who's signed in says so, not that nobody signed in", async () => {
        await startViewerConnect('alice')
        signInAs(SECOND)
        await finishViewerConnect(async () => {
            throw new Error("reddit didn't say who's signed in")
        }, 'not_signed_in')
        expect(__getLocalStorage()[VIEWER_CONNECT_RESULT_KEY]).toMatchObject({ ok: false, error: 'unconfirmed' })
        expect(__getLocalStorage()[VIEWER_KEY]).toBeUndefined()
        expect(jarValues()).toBe('csrf_token=A-CSRF; reddit_session=A-SESSION; token_v2=A-TOKEN')
    })

    it("a login tab closed before anyone signed in ends at once, without asking reddit, whatever logged-out cookies reddit's page set", async () => {
        await startViewerConnect('alice')
        // Reddit's login page sets these for every visitor
        signInAs([
            cookie('loid', 'ANON-LOID'),
            cookie('token_v2', 'ANON-TOKEN'),
            cookie('csrf_token', 'ANON-CSRF', { domain: 'www.reddit.com', hostOnly: true }),
        ])
        const whoAmI = vi.fn(async () => {
            throw new Error("reddit didn't say who's signed in (block page)")
        })
        await finishViewerConnect(whoAmI, 'not_signed_in')
        expect(whoAmI).not.toHaveBeenCalled()
        expect(__getLocalStorage()[VIEWER_CONNECT_RESULT_KEY]).toMatchObject({ ok: false, error: 'not_signed_in' })
        expect(jarValues()).toBe('csrf_token=A-CSRF; reddit_session=A-SESSION; token_v2=A-TOKEN')
    })

    it('a login cookie reddit says is signed out reads as nobody signed in', async () => {
        await startViewerConnect('alice')
        signInAs(SECOND)
        await finishViewerConnect(async () => null, 'not_signed_in')
        expect(__getLocalStorage()[VIEWER_CONNECT_RESULT_KEY]).toMatchObject({ ok: false, error: 'not_signed_in' })
        expect(jarValues()).toBe('csrf_token=A-CSRF; reddit_session=A-SESSION; token_v2=A-TOKEN')
    })

    it("a finish waits only so long for reddit to say who's signed in, so a cancel behind it isn't held", async () => {
        await startViewerConnect('alice')
        signInAs(SECOND)
        vi.useFakeTimers()
        try {
            // reddit never answers who's signed in
            const finishing = finishViewerConnect(() => new Promise(() => {}))
            const cancelled = cancelViewerConnect('cancelled')
            await vi.advanceTimersByTimeAsync(VIEWER_WHO_AM_I_TIMEOUT_MS + 1)
            await Promise.all([finishing, cancelled])
        } finally {
            vi.useRealTimers()
        }
        expect(await isViewerConnecting()).toBe(false)
        expect(__getLocalStorage()[VIEWER_CONNECT_RESULT_KEY]).toMatchObject({ ok: false, error: 'cancelled' })
        expect(jarValues()).toBe('csrf_token=A-CSRF; reddit_session=A-SESSION; token_v2=A-TOKEN')
    })

    it("the incognito windows' copy of the extension (Chrome, Edge) leaves a sign-in alone", async () => {
        const saved = globalThis.chrome.extension
        const incognito = on => (globalThis.chrome.extension = { inIncognitoContext: on })
        try {
            incognito(true)
            expect(await startViewerConnect('alice')).toEqual({ ok: false, error: 'incognito' })
            expect(await isViewerConnecting()).toBe(false)
            expect(jarValues()).toBe('csrf_token=A-CSRF; reddit_session=A-SESSION; token_v2=A-TOKEN')

            // One the normal copy started: the incognito copy can't see its tab
            // or reach its cookies, so it neither ends nor finishes it
            incognito(false)
            await startViewerConnect('alice')
            signInAs(SECOND)
            incognito(true)
            browserMock.tabs.get = vi.fn(async () => {
                throw new Error('No tab with id: 42')
            })
            await recoverViewerConnect(async () => null)
            await finishViewerConnect(async () => 'bob', 'not_signed_in')
            await cancelViewerConnect('cancelled')
            expect(await isViewerConnecting()).toBe(true)
            expect(__getLocalStorage()[VIEWER_KEY]).toBeUndefined()
            expect(__getLocalStorage()[VIEWER_CONNECT_RESULT_KEY]).toBeUndefined()
            expect(jarValues()).toBe('loid=B-LOID; reddit_session=B-SESSION; token_v2=B-TOKEN')

            incognito(false)
            await finishViewerConnect(async () => 'bob')
            expect(__getLocalStorage()[VIEWER_KEY].name).toBe('bob')
            expect(jarValues()).toBe('csrf_token=A-CSRF; reddit_session=A-SESSION; token_v2=A-TOKEN')
        } finally {
            globalThis.chrome.extension = saved
        }
    })

    // Every window is private there, so the user's login is one of a private window,
    // which is never saved: Firefox forgets it as it closes
    describe('in a Firefox whose windows are all private', () => {
        const saved = globalThis.chrome.extension
        const onDisk = () => JSON.stringify([__getLocalStorage(), __getSyncStorage()])
        const USERS_LOGIN = 'csrf_token=A-CSRF; reddit_session=A-SESSION; token_v2=A-TOKEN'
        beforeEach(() => {
            vi.stubGlobal('__BUILT_FOR__', 'firefox')
            globalThis.chrome.extension = { ...ALL_PRIVATE }
        })
        afterEach(() => {
            globalThis.chrome.extension = saved
        })

        it.each([
            ['connects', () => finishViewerConnect(async () => 'bob'), { ok: true }],
            ['is cancelled', () => cancelViewerConnect('cancelled'), { ok: false, error: 'cancelled' }],
            [
                'loses its tab',
                () => {
                    fill([])
                    browserMock.tabs.get = vi.fn(async () => {
                        throw new Error('No tab with id: 42')
                    })
                    return recoverViewerConnect(async () => null)
                },
                { ok: false, error: 'not_signed_in' },
            ],
        ])("puts the user's login back when one %s, and never saves it", async (_, end, result) => {
            expect(await startViewerConnect('alice')).toEqual({ ok: true })
            expect(jar.size).toBe(0)
            expect(await isViewerConnecting()).toBe(true)
            signInAs(SECOND)
            expect(onDisk()).not.toMatch(/A-SESSION|A-TOKEN|A-CSRF/)
            await end()
            expect(await isViewerConnecting()).toBe(false)
            expect(jarValues()).toBe(USERS_LOGIN)
            expect(__getLocalStorage()[VIEWER_CONNECT_RESULT_KEY]).toMatchObject(result)
            expect(__getLocalStorage()[VIEWER_KEY]?.name).toBe(result.ok ? 'bob' : undefined)
            expect(onDisk()).not.toMatch(/A-SESSION|A-TOKEN|A-CSRF/)
        })

        // Every login goes as Firefox closes, while the sign-in stays on disk. Its tab's
        // number may be another tab's by then, and whoever logs in next is the user.
        it('is over at the next start when Firefox closed during one, whoever is logged in by then', async () => {
            await startViewerConnect('alice')
            const left = structuredClone(__getLocalStorage()[VIEWER_CONNECT_KEY])
            await cancelViewerConnect('cancelled')
            __getLocalStorage()[VIEWER_CONNECT_KEY] = left
            fill([cookie('reddit_session', 'SINCE')])
            const whoAmI = vi.fn(async () => 'carol')
            await recoverViewerConnect(whoAmI)
            expect(await isViewerConnecting()).toBe(false)
            expect(__getLocalStorage()[VIEWER_CONNECT_RESULT_KEY]).toMatchObject({ ok: false, error: 'not_signed_in' })
            expect(jarValues()).toBe('reddit_session=SINCE')
            expect(__getLocalStorage()).not.toHaveProperty(VIEWER_KEY)
            expect(whoAmI).not.toHaveBeenCalled()
        })
    })

    it("keeps the stored-cookie snapshot and monitoring still while it's under way", async () => {
        globalThis.chrome.tabs.query = (q, cb) => cb([{ id: 1, url: 'https://www.reddit.com/' }])
        globalThis.chrome.cookies = { getAll: (q, cb) => cb([...jar.values()]) }
        await startViewerConnect('alice')
        signInAs(SECOND)
        expect(await storeRedditCookies()).toBe(false)
        expect(__getLocalStorage().stored_reddit_cookie_objects).toBeUndefined()

        const syncGet = vi.fn()
        globalThis.chrome.storage.sync.get = syncGet
        await checkForChanges()
        expect(syncGet).not.toHaveBeenCalled()

        await cancelViewerConnect('cancelled')
        expect(await storeRedditCookies()).toBe(true)
        expect(__getLocalStorage().stored_reddit_cookie_objects.find(c => c.name === 'reddit_session').value).toBe(
            'A-SESSION',
        )
    })
})

describe('the header rule (Chrome and Edge)', () => {
    it('sets the cookie only on GETs from no tab whose URL carries the token, and goes with a disconnect', async () => {
        const updateSessionRules = vi.fn(async () => {})
        globalThis.chrome.declarativeNetRequest = { updateSessionRules }
        __getLocalStorage()[VIEWER_KEY] = {
            name: 'bob',
            token: TOKEN,
            cookies: SECOND.map(toStoredCookie),
            connectedAt: 1,
        }
        await installViewerHeaderRule()
        const { removeRuleIds, addRules } = updateSessionRules.mock.calls[0][0]
        expect(removeRuleIds).toEqual([VIEWER_RULE_ID])
        expect(addRules).toHaveLength(1)
        expect(addRules[0].action.requestHeaders).toEqual([
            { header: 'cookie', operation: 'set', value: 'reddit_session=B-SESSION; token_v2=B-TOKEN; loid=B-LOID' },
        ])
        expect(addRules[0].condition).toMatchObject({
            tabIds: [-1],
            initiatorDomains: [chrome.runtime.id],
            requestMethods: ['get'],
        })
        expect(
            new RegExp(addRules[0].condition.regexFilter).test(viewerUrl('https://www.reddit.com/api/me.json', TOKEN)),
        ).toBe(true)

        // The account's warning and failure count go with it
        __getLocalStorage().error_status = 'viewer_unavailable'
        __getLocalStorage().viewer_lookup_consecutive_failures = 7
        await disconnectViewer()
        expect(__getLocalStorage()[VIEWER_KEY]).toBeUndefined()
        expect(__getLocalStorage().error_status).toBeUndefined()
        expect(__getLocalStorage().viewer_lookup_consecutive_failures).toBeUndefined()
        expect(updateSessionRules.mock.calls[1][0]).toEqual({ removeRuleIds: [VIEWER_RULE_ID], addRules: [] })
    })
})

const listing = (names, after = null) => json(200, { data: { after, children: names.map(name => ({ data: name })) } })
const comment = (name, extra = {}) => ({ name, author: 'alice', body: 'hi', ...extra })
// A comment's permalink JSON: its post, then the comment, or nothing at all,
// which is what another account gets for a removed comment without replies
const thread = (data, post = 't3_post1') =>
    json(200, [{ data: { children: [{ data: { name: post } }] } }, { data: { children: data ? [{ data }] : [] } }])

describe('checking the user’s items through the second account', () => {
    const connect = () => {
        __getLocalStorage()[VIEWER_KEY] = {
            name: 'bob',
            token: TOKEN,
            cookies: SECOND.map(toStoredCookie),
            connectedAt: 1,
        }
    }
    const answer = routes =>
        (globalThis.fetch = vi.fn(async (url, init) => {
            expect(url).toContain(`rv_viewer=${TOKEN}`)
            expect(init.credentials).toBe('omit')
            for (const [part, response] of routes) {
                if (url.includes(part)) return typeof response === 'function' ? response(url) : response
            }
            throw new Error(`unexpected request: ${url}`)
        }))
    const lookup = (ids, meta = {}) => lookupItemsByID(ids, 'alice', meta)
    // Its profile pages off, as the remote option viewerPages 'off' has them:
    // a refusal of its JSON rests the account, the logged-out view checking
    // meanwhile, as step 6 built it. With them on, step 8's tests below.
    const pagesOff = () => (__getLocalStorage().dev_viewer_pages = 'off')
    const meta = ids => Object.fromEntries(ids.map(id => [id, { link_id: 't3_post1', created_utc: 1 }]))
    // The second account's requests from routes, as answer serves them, and the
    // logged-out view's own (no marker, no cookies) from loggedOutRoutes
    const answerBoth = (routes, loggedOutRoutes) =>
        (globalThis.fetch = vi.fn(async (url, init) => {
            expect(init.credentials).toBe('omit')
            const viewers = url.includes('rv_viewer=')
            if (viewers) expect(url).toContain(`rv_viewer=${TOKEN}`)
            for (const [part, response] of viewers ? routes : loggedOutRoutes) {
                if (url.includes(part)) return typeof response === 'function' ? response(url) : response
            }
            throw new Error(`unexpected request: ${url}`)
        }))
    const asViewer = () => globalThis.fetch.mock.calls.filter(([url]) => url.includes('rv_viewer='))
    const loggedOut = () => globalThis.fetch.mock.calls.filter(([url]) => !url.includes('rv_viewer='))
    // alice's profile as the logged-out view reads it, with t1_live on it
    const LOGGED_OUT = [
        ['/user/alice/comments/', () => res(200, thingIdEl('t1_live'))],
        ['/user/alice/submitted/', () => res(200, emptyStatePage('posts'))],
    ]

    it('makes the header rule again before each lookup, so a cookie that has expired since stays off', async () => {
        const savedDnr = globalThis.chrome.declarativeNetRequest
        const updateSessionRules = vi.fn(async () => {})
        globalThis.chrome.declarativeNetRequest = { updateSessionRules }
        try {
            __getLocalStorage()[VIEWER_KEY] = {
                name: 'bob',
                token: TOKEN,
                cookies: [SECOND[0], { ...SECOND[1], expirationDate: 1000 }, SECOND[2]].map(toStoredCookie),
                connectedAt: 1,
            }
            answer([
                ['/api/me.json', json(200, { data: { name: 'bob' } })],
                ['/user/alice/comments.json', listing([comment('t1_live')])],
            ])
            await lookup(['t1_live'], meta(['t1_live']))
            const { addRules } = updateSessionRules.mock.calls[0][0]
            expect(addRules[0].action.requestHeaders[0].value).toBe('reddit_session=B-SESSION; loid=B-LOID')
        } finally {
            globalThis.chrome.declarativeNetRequest = savedDnr
        }
    })

    it('reads listings and threads as the second account, never the logged-out view', async () => {
        connect()
        answer([
            ['/api/me.json', json(200, { data: { name: 'bob' } })],
            ['/user/alice/comments.json', listing([comment('t1_live')])],
            ['/user/alice/submitted.json', listing([])],
            ['/_/gone.json', thread(comment('t1_gone', { author: '[deleted]', body: '[removed]' }))],
            ['/_/hidden.json', thread(comment('t1_hidden'))],
        ])
        const results = await lookup(['t1_live', 't1_gone', 't1_hidden'], meta(['t1_live', 't1_gone', 't1_hidden']))
        const byName = Object.fromEntries(results.map(r => [r.data.name, r.data]))
        expect(byName.t1_live).toMatchObject({ author: 'alice', body: 'hi', _public_view: true })
        expect(byName.t1_gone).toMatchObject({ author: '[deleted]', body: '[removed]', is_robot_indexable: false })
        expect(byName.t1_hidden).toMatchObject({ author: 'alice', is_robot_indexable: true })
        // verdicts are cached: the next lookup reads no thread, and only comments
        // are asked about, so the posts listing isn't walked
        globalThis.fetch.mockClear()
        await lookup(['t1_live', 't1_gone', 't1_hidden'], meta(['t1_live', 't1_gone', 't1_hidden']))
        expect(globalThis.fetch.mock.calls.map(c => new URL(c[0]).pathname)).toEqual(['/user/alice/comments.json'])
    })

    it("a listing no item needs isn't walked, so its failing stops nothing", async () => {
        connect()
        __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
        // The posts listing is refused; only comments are checked
        answer([
            ['/user/alice/submitted.json', blockPage()],
            ['/user/alice/comments.json', listing([comment('t1_live')])],
            ['/_/gone.json', thread(null)],
        ])
        const results = await lookup(['t1_live', 't1_gone'], meta(['t1_live', 't1_gone']))
        expect(results.map(r => r.data.name).sort()).toEqual(['t1_gone', 't1_live'])
        expect(globalThis.fetch.mock.calls.some(c => c[0].includes('submitted.json'))).toBe(false)
    })

    it("a me.json reddit won't answer is asked again in half an hour, not every cycle", async () => {
        connect()
        answer([
            ['/api/me.json', blockPage()],
            ['/user/alice/', listing([comment('t1_live')])],
        ])
        await lookup(['t1_live'], meta(['t1_live']))
        await lookup(['t1_live'], meta(['t1_live']))
        expect(globalThis.fetch.mock.calls.filter(c => c[0].includes('/api/me.json'))).toHaveLength(2)
    })

    // A 200 page in place of the JSON: a challenge
    const CHALLENGE = {
        ok: true,
        status: 200,
        headers: { get: () => 'text/html' },
        json: async () => {
            throw new Error('not json')
        },
    }

    it('challenge pages in place of the JSON: the listings rest the account, thread reads stop, no mode is learned', async () => {
        connect()
        __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
        pagesOff()
        answer([['/user/alice/comments.json', CHALLENGE]])
        await expect(lookup(['t1_live'])).rejects.toThrow('a page in place of JSON')
        expect(__getLocalStorage().viewer_rest).toMatchObject({ token: TOKEN })
        expect(_viewerFetchState.preferredCacheMode).toEqual({})

        delete __getLocalStorage().viewer_rest
        answer([
            ['/user/alice/comments.json', listing([])],
            ['/_/', CHALLENGE],
        ])
        await lookup(['t1_one', 't1_two'], meta(['t1_one', 't1_two']))
        expect(globalThis.fetch.mock.calls.filter(c => c[0].includes('/_/'))).toHaveLength(1)
    })

    it("a thread read rate limited doesn't count toward the second account's warning", async () => {
        connect()
        __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
        __getLocalStorage().viewer_thread_consecutive_failures = { token: TOKEN, failures: 4 }
        answer([
            ['/user/alice/comments.json', listing([])],
            ['/_/', json(429, {})],
        ])
        await lookup(['t1_one'], meta(['t1_one']))
        expect(__getLocalStorage().viewer_thread_consecutive_failures).toMatchObject({ failures: 4 })
        expect(__getLocalStorage().error_status).toBe('rate_limited')
    })

    // One that's up but hidden on the profile answers all along, so an answer says
    // nothing of another whose thread never does (silent_pages.test.js)
    it.each([
        ["another's has said nothing at four reads in a row: it ends", { f: 4 }],
        ["another's has said nothing at five: the warning comes at once", { f: 5 }, 5],
        ["another's has at five, for the account connected before: it ends", { f: 5, by: 'carol' }],
        ["another's has at five, and its removal was told: it ends", { f: 5 }, undefined, true],
        ["another's has for a day: it ends", { f: 9, sAgo: 24 }],
        ["another's community keeps the account out: it ends", { h: 2 }],
    ])('an answer to a count of failed thread reads, while %s', async (_, { sAgo = 3, ...other }, failures, told) => {
        connect()
        const now = Date.now()
        const HOURS = 3600 * 1000
        __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: now }
        __getLocalStorage().viewer_thread_consecutive_failures = { token: TOKEN, failures: 1 }
        __getLocalStorage().viewer_item_verdicts = {
            t1_up: { v: 'live', t: now - 7 * HOURS },
            t1_other: { v: 'unknown', t: now, by: 'bob', ...other, ...(other.f && { s: now - sAgo * HOURS }) },
        }
        answer([
            ['/user/alice/comments.json', listing([])],
            ['/_/up.json', thread(comment('t1_up'))],
        ])
        const ids = ['t1_up', 't1_other']
        const items = { ...meta(ids), ...(told && { t1_other: { ...meta(ids).t1_other, known_removed: true } }) }
        const results = await lookup(ids, items)
        expect(results.map(r => r.data.name)).toEqual(['t1_up'])
        expect(__getLocalStorage().viewer_thread_consecutive_failures?.failures).toBe(failures)
    })

    // Its silence was the other account's, and this one hasn't got to it yet
    it('nor does it warn of one the account connected before read five times, while it waits its turn', async () => {
        connect()
        const now = Date.now()
        __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: now }
        __getLocalStorage().viewer_thread_consecutive_failures = { token: TOKEN, failures: 1 }
        const entry = { v: 'unknown', t: now, by: 'carol', f: 5, s: now - 3 * 3600 * 1000 }
        __getLocalStorage().viewer_item_verdicts = { t1_other: entry }
        const up = Array.from({ length: 10 }, (_, i) => `t1_up${i}`)
        answer([
            ['/user/alice/comments.json', listing([])],
            ...up.map(id => [`/_/${id.slice(3)}.json`, thread(comment(id))]),
        ])
        const ids = [...up, 't1_other']
        await lookup(ids, meta(ids))
        expect(__getLocalStorage().viewer_item_verdicts.t1_other).toEqual(entry)
        expect(__getLocalStorage().viewer_thread_consecutive_failures).toBeUndefined()
    })

    // What Reddit's JSON answers about a thread in a community that keeps its
    // reader out (bridge.ts MEMBERS_ONLY_ANSWER is a private one's), which says
    // nothing of the item, as that community's page doesn't
    // (closed_community_page.test.js)
    describe('a post and a comment whose threads answer 403', () => {
        const HOUR = 3600 * 1000
        const META = { t1_shut: { link_id: 't3_post1', created_utc: 1 }, t3_shut: { created_utc: 1 } }
        const verdicts = () => __getLocalStorage().viewer_item_verdicts
        const threadReads = () => globalThis.fetch.mock.calls.filter(([url]) => url.includes('/comments/')).length
        const lookedUp = async () => {
            globalThis.fetch.mockClear()
            const results = await lookup(Object.keys(META), META)
            return { results, reads: threadReads() }
        }
        // The same lookup once the verdicts are this many hours old
        const hoursOn = async hours => {
            for (const entry of Object.values(verdicts())) entry.t = Date.now() - hours * HOUR
            return (await lookedUp()).reads
        }
        const setUp = says => {
            connect()
            __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
            __getLocalStorage().viewer_thread_consecutive_failures = { token: TOKEN, failures: 4 }
            answer([
                ['/user/alice/', listing([])],
                ['/comments/', json(403, { message: 'Forbidden', error: 403, ...says })],
            ])
        }

        it.each(['private', 'gold_only', 'quarantined'])(
            'their community keeps the second account out (%s): no failed read, and asked about again after 6 hours',
            async reason => {
                setUp({ reason })
                expect(await lookedUp()).toEqual({ results: [], reads: 2 })
                expect(verdicts()).toMatchObject({ t1_shut: { v: 'unknown', h: 2 }, t3_shut: { v: 'unknown', h: 2 } })
                expect(__getLocalStorage().viewer_thread_consecutive_failures).toBeUndefined()
                expect(__getLocalStorage().error_status).toBeUndefined()
                expect([await hoursOn(5.9), await hoursOn(6.1)]).toEqual([0, 2])
            },
        )

        it.each([
            ['no reason', {}],
            ['one that says nothing of its community', { reason: 'banned' }],
        ])('with %s, a refusal like any other: asked again in half an hour, and it counts', async (_, says) => {
            setUp(says)
            expect(await lookedUp()).toEqual({ results: [], reads: 2 })
            expect(verdicts().t1_shut).not.toHaveProperty('h')
            expect(__getLocalStorage().viewer_thread_consecutive_failures).toMatchObject({ failures: 5 })
            expect(__getLocalStorage().error_status).toBe(VIEWER_VERIFY_UNAVAILABLE)
            expect([await hoursOn(0.4), await hoursOn(0.6)]).toEqual([0, 2])
        })
    })

    it('a 429 on me.json or a listing enters the backoff at once, sending nothing more', async () => {
        connect()
        answer([['/api/me.json', json(429, {})]])
        await expect(lookup(['t1_live', 't3_post'])).rejects.toThrow('429')
        expect(__getLocalStorage().rate_limit_until).toBeGreaterThan(Date.now())
        expect(globalThis.fetch).toHaveBeenCalledTimes(1)

        delete __getLocalStorage().rate_limit_until
        __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
        answer([['/user/alice/comments.json', json(429, {})]])
        await expect(lookup(['t1_live', 't3_post'])).rejects.toThrow('429')
        expect(globalThis.fetch.mock.calls.some(c => c[0].includes('submitted.json'))).toBe(false)
    })

    it('a comment its own permalink leaves out is removed, but only on the right post with nothing else there', async () => {
        connect()
        const ids = ['t1_childless', 't1_otherpost', 't1_unfocused']
        answer([
            ['/api/me.json', json(200, { data: { name: 'bob' } })],
            ['/user/alice/', listing([])],
            ['/_/childless.json', thread(null)],
            ['/_/otherpost.json', thread(null, 't3_elsewhere')],
            ['/_/unfocused.json', thread(comment('t1_someone_else'))],
        ])
        const results = await lookup(ids, meta(ids))
        expect(results.map(r => r.data.name)).toEqual(['t1_childless'])
        expect(results[0].data).toMatchObject({ author: '[deleted]', body: '[removed]' })
        expect(__getLocalStorage().viewer_item_verdicts).toMatchObject({
            t1_childless: { v: 'removed' },
            t1_otherpost: { v: 'unknown' },
            t1_unfocused: { v: 'unknown' },
        })
    })

    it("ends the logged-out view's own warnings, which that view would otherwise keep up", async () => {
        connect()
        __getLocalStorage().absent_verify_consecutive_failures = 7
        __getLocalStorage().profile_pagination_consecutive_shortfalls = 6
        __getLocalStorage().www_detect_consecutive_failures = 7
        __getLocalStorage().www_detect_tab_failures = 3
        __getLocalStorage().comments_tab_unreadable_consecutive = 7
        __getLocalStorage().posts_tab_unreadable_consecutive = 6
        // and an earlier missing-profile reading, which the bridge would keep acting on
        __getLocalStorage().public_profile_unavailable = { user: 'alice', t: Date.now() }
        answer([
            ['/api/me.json', json(200, { data: { name: 'bob' } })],
            ['/user/alice/', listing([comment('t1_live')])],
        ])
        await lookup(['t1_live'], meta(['t1_live']))
        expect(__getLocalStorage().absent_verify_consecutive_failures).toBeUndefined()
        expect(__getLocalStorage().profile_pagination_consecutive_shortfalls).toBeUndefined()
        expect(__getLocalStorage().www_detect_consecutive_failures).toBeUndefined()
        expect(__getLocalStorage().www_detect_tab_failures).toBeUndefined()
        expect(__getLocalStorage().comments_tab_unreadable_consecutive).toBeUndefined()
        expect(__getLocalStorage().posts_tab_unreadable_consecutive).toBeUndefined()
        expect(__getLocalStorage().public_profile_unavailable).toBeUndefined()
    })

    it('an item the second account gets as [unavailable] (a block) gets no verdict, not a removal', async () => {
        connect()
        __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
        const blocked = { name: 't1_blk', author: '[unavailable]', body: '[unavailable]' }
        answer([
            ['/user/alice/comments.json', listing([comment('t1_live'), blocked])],
            ['/user/alice/submitted.json', listing([])],
            ['/_/blk.json', thread(blocked)],
        ])
        const results = await lookup(['t1_live', 't1_blk'], meta(['t1_live', 't1_blk']))
        expect(results.map(r => r.data.name)).toEqual(['t1_live'])
        expect(__getLocalStorage().viewer_item_verdicts.t1_blk).toMatchObject({ v: 'unknown' })
    })

    describe('a post the second account lists', () => {
        const nowSec = () => Math.floor(Date.now() / 1000)
        const OLD = () => nowSec() - 5 * 86400
        const post = (name, extra = {}) => ({ name, author: 'alice', title: 'hi', ...extra })
        const postThread = (name, extra = {}) =>
            json(200, [{ data: { children: [{ data: post(name, extra) }] } }, { data: { children: [] } }])
        const threadReads = () =>
            globalThis.fetch.mock.calls.map(c => new URL(c[0]).pathname).filter(p => p.startsWith('/comments/'))
        const setUp = (listed, threads = []) => {
            connect()
            __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
            answer([
                ['/user/alice/comments.json', listing([])],
                ['/user/alice/submitted.json', listing(listed)],
                ...threads,
            ])
        }

        it('an old one is live from the listing alone, with no thread read and no unverified mark', async () => {
            setUp([post('t3_old')])
            const results = await lookup(['t3_old'], { t3_old: { created_utc: OLD(), locked: true } })
            expect(threadReads()).toEqual([])
            expect(results).toHaveLength(1)
            expect(results[0].data).toMatchObject({
                name: 't3_old',
                is_robot_indexable: true,
                locked: true,
                created_utc: expect.any(Number),
                _public_view: true,
            })
            expect(results[0].data._public_view_unverified).toBeUndefined()
        })

        it('a young one is read on its thread: live there, it carries the listing and no unverified mark', async () => {
            setUp([post('t3_young')], [['/comments/young.json', postThread('t3_young')]])
            const results = await lookup(['t3_young'], { t3_young: { created_utc: nowSec() - 3600 } })
            expect(threadReads()).toEqual(['/comments/young.json'])
            expect(results).toHaveLength(1)
            expect(results[0].data).toMatchObject({ name: 't3_young', _public_view: true })
            expect(results[0].data.is_robot_indexable).toBeUndefined()
            expect(results[0].data._public_view_unverified).toBeUndefined()
        })

        it('a young one whose thread has no verdict yet is visible but marked unverified; one with no age is young too', async () => {
            setUp(
                [post('t3_young'), post('t3_noage')],
                [
                    ['/comments/young.json', thread(null)],
                    ['/comments/noage.json', thread(null)],
                ],
            )
            const results = await lookup(['t3_young', 't3_noage'], {
                t3_young: { created_utc: nowSec() - 3600 },
                t3_noage: {},
            })
            expect(threadReads().sort()).toEqual(['/comments/noage.json', '/comments/young.json'])
            expect(results.map(r => r.data.name)).toEqual(['t3_young', 't3_noage'])
            for (const { data } of results) {
                expect(data).toMatchObject({
                    is_robot_indexable: true,
                    _public_view: true,
                    _public_view_unverified: true,
                })
            }
        })

        it('a young one its thread says removed is a removal', async () => {
            setUp(
                [post('t3_young')],
                [['/comments/young.json', postThread('t3_young', { removed_by_category: 'moderator' })]],
            )
            const results = await lookup(['t3_young'], { t3_young: { created_utc: nowSec() - 3600 } })
            expect(results).toHaveLength(1)
            expect(results[0].data).toMatchObject({
                name: 't3_young',
                author: '[deleted]',
                body: '[removed]',
                is_robot_indexable: false,
                _public_view: true,
            })
        })

        it('one listed as removed (not deleted) is a removal at once, with no thread read', async () => {
            setUp([
                post('t3_mod', { removed_by_category: 'moderator' }),
                post('t3_del', { removed_by_category: 'deleted' }),
            ])
            const results = await lookup(['t3_mod', 't3_del'], {
                t3_mod: { created_utc: OLD() },
                t3_del: { created_utc: OLD() },
            })
            expect(threadReads()).toEqual([])
            const byName = Object.fromEntries(results.map(r => [r.data.name, r.data]))
            expect(byName.t3_mod).toMatchObject({ author: '[deleted]', body: '[removed]', is_robot_indexable: false })
            expect(byName.t3_del).toMatchObject({ author: 'alice', is_robot_indexable: true })
        })

        it('one the user’s own check already found removed stays removed, however it is listed', async () => {
            setUp([post('t3_a'), post('t3_b')])
            const results = await lookup(['t3_a', 't3_b'], {
                t3_a: { created_utc: OLD(), is_robot_indexable: false },
                t3_b: { created_utc: OLD(), removed_by_category: 'reddit' },
            })
            expect(threadReads()).toEqual([])
            expect(results.map(r => r.data.is_robot_indexable)).toEqual([false, false])
            expect(results.map(r => r.data.body)).toEqual(['[removed]', '[removed]'])
        })

        it('one recorded as removed is read on its thread: live there is news, no verdict is none', async () => {
            setUp(
                [post('t3_back'), post('t3_still')],
                [
                    ['/comments/back.json', postThread('t3_back')],
                    ['/comments/still.json', thread(null)],
                ],
            )
            const results = await lookup(['t3_back', 't3_still'], {
                t3_back: { created_utc: OLD(), known_removed: true },
                t3_still: { created_utc: OLD(), known_removed: true },
            })
            expect(threadReads().sort()).toEqual(['/comments/back.json', '/comments/still.json'])
            expect(results.map(r => r.data.name)).toEqual(['t3_back'])
            expect(results[0].data._public_view_unverified).toBeUndefined()
        })
    })

    it('a live verdict lasts by the item’s age, and ends when an item read live while listed drops out', async () => {
        connect()
        __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
        const nowSec = Math.floor(Date.now() / 1000)
        // A 90-minute-old comment missing from the listing, read live an hour ago:
        // an eighth of its age has passed, so it's read again
        __getLocalStorage().viewer_item_verdicts = { t1_gone: { v: 'live', t: Date.now() - 3600 * 1000 } }
        answer([
            ['/user/alice/', listing([])],
            ['/_/gone.json', thread(null)],
        ])
        let results = await lookup(['t1_gone'], { t1_gone: { link_id: 't3_post1', created_utc: nowSec - 90 * 60 } })
        expect(results.map(r => r.data.body)).toEqual(['[removed]'])

        // A young post read live a minute ago while listed, gone from the listing now
        __getLocalStorage().viewer_item_verdicts = { t3_young: { v: 'live', t: Date.now() - 60 * 1000, l: 1 } }
        const removedPost = json(200, [
            { data: { children: [{ data: { name: 't3_young', removed_by_category: 'moderator' } }] } },
            { data: { children: [] } },
        ])
        answer([
            ['/user/alice/', listing([])],
            ['/comments/young.json', removedPost],
        ])
        results = await lookup(['t3_young'], { t3_young: { created_utc: nowSec - 3600 } })
        expect(results.map(r => r.data.is_robot_indexable)).toEqual([false])
    })

    it('a cached verdict dated ahead of the clock is dropped when the cache is saved', async () => {
        connect()
        __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
        __getLocalStorage().viewer_item_verdicts = { t1_ahead: { v: 'removed', t: Date.now() + 3600 * 1000 } }
        answer([
            ['/user/alice/', listing([])],
            ['/_/gone.json', thread(null)],
        ])
        await lookup(['t1_gone'], meta(['t1_gone']))
        expect(Object.keys(__getLocalStorage().viewer_item_verdicts)).toEqual(['t1_gone'])
    })

    it('a later listing page failing only ends the walk: what the first page showed still stands', async () => {
        connect()
        __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
        answer([
            ['after=', json(503, {})],
            ['/user/alice/comments.json', listing([comment('t1_zzzz')], 't1_zzzz')],
            ['/user/alice/submitted.json', listing([])],
        ])
        const results = await lookup(['t1_zzzz', 't1_aaa'], meta(['t1_zzzz', 't1_aaa']))
        // the newer comment is listed, so live; the older one, below where the walk stopped, gets no verdict
        expect(results.map(r => r.data.name)).toEqual(['t1_zzzz'])
        expect(__getLocalStorage().viewer_lookup_consecutive_failures).toBeUndefined()
    })

    it('says nothing about an item older than the part of the listing walked', async () => {
        connect()
        // three pages of newer comments, each with more after it. Every thread
        // answers as a removal, so reading the older one would report it.
        answer([
            ['/api/me.json', json(200, { data: { name: 'bob' } })],
            ['/user/alice/comments.json', listing([comment('t1_zzzz')], 't1_zzzz')],
            ['/user/alice/submitted.json', listing([])],
            ['/_/', thread(null)],
        ])
        const results = await lookup(['t1_aaa', 't1_zzzzz'], meta(['t1_aaa', 't1_zzzzz']))
        expect(results.map(r => r.data.name)).toEqual(['t1_zzzzz'])
        expect(globalThis.fetch.mock.calls.filter(c => c[0].includes('comments.json'))).toHaveLength(3)
        expect(globalThis.fetch.mock.calls.filter(c => c[0].includes('/_/aaa.json'))).toHaveLength(0)
    })

    describe('a removal monitoring is counting', () => {
        const threadReads = () =>
            globalThis.fetch.mock.calls.filter(c => new URL(c[0]).pathname.startsWith('/comments/'))
        // As monitoring marks an item whose removal it's counting and can still record
        const counting = ids => Object.fromEntries(ids.map(id => [id, { ...meta([id])[id], confirming: true }]))
        const YOUNG = { name: 't3_young', author: 'alice', title: 'hi' }
        const young = () => ({ t3_young: { created_utc: Math.floor(Date.now() / 1000) - 3600, confirming: true } })
        const setUp = (threadAnswer, posts = []) => {
            connect()
            __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
            answer([
                ['/user/alice/comments.json', listing([])],
                ['/user/alice/submitted.json', listing(posts)],
                ['/comments/', threadAnswer],
            ])
        }
        const cachedRemoved = ids => {
            __getLocalStorage().viewer_item_verdicts = Object.fromEntries(
                ids.map(id => [id, { v: 'removed', t: Date.now() }]),
            )
        }

        it('is read on its thread each cycle, so one read cannot fill the count', async () => {
            setUp(thread(comment('t1_gone')))
            cachedRemoved(['t1_gone'])
            const [result] = await lookup(['t1_gone'], counting(['t1_gone']))
            expect(threadReads()).toHaveLength(1)
            expect(result.data).toMatchObject({ author: 'alice', is_robot_indexable: true })
        })

        it("is reused when monitoring isn't counting it: recorded already, or one it can't record", async () => {
            setUp(thread(comment('t1_gone')))
            cachedRemoved(['t1_gone'])
            const [result] = await lookup(['t1_gone'], meta(['t1_gone']))
            expect(threadReads()).toHaveLength(0)
            expect(result.data).toMatchObject({ body: '[removed]' })
        })

        it('a listed young post whose read fails gets no result, so the count neither grows nor starts over', async () => {
            for (const failure of [json(500, {}), blockPage()]) {
                setUp(failure, [YOUNG])
                cachedRemoved(['t3_young'])
                const log = vi.spyOn(console, 'log')
                expect(await lookup(['t3_young'], young())).toEqual([])
                expect(__getLocalStorage().viewer_item_verdicts.t3_young).toMatchObject({ v: 'unknown' })
                expect(log.mock.calls.some(c => String(c[0]).includes('(0 live, 0 removed, 1 unknown)'))).toBe(true)
                log.mockRestore()
                // The next cycle waits out the unknown, still with no result, and
                // the old removal isn't counted once monitoring stops counting it
                const reads = threadReads().length
                expect(await lookup(['t3_young'], young())).toEqual([])
                const [result] = await lookup(['t3_young'], { t3_young: { ...young().t3_young, confirming: false } })
                expect(result.data).toMatchObject({ name: 't3_young', is_robot_indexable: true })
                expect(threadReads()).toHaveLength(reads)
            }
        })

        it('after a read that decides nothing, is read again no sooner than an unknown one, though its verdict has expired', async () => {
            vi.useFakeTimers({ toFake: ['Date'] })
            setUp(json(500, {}))
            __getLocalStorage().viewer_item_verdicts = { t1_gone: { v: 'removed', t: Date.now() - 3 * 3600 * 1000 } }
            expect(await lookup(['t1_gone'], counting(['t1_gone']))).toEqual([])
            vi.setSystemTime(Date.now() + 30 * 60 * 1000 - 1)
            expect(await lookup(['t1_gone'], counting(['t1_gone']))).toEqual([])
            expect(threadReads()).toHaveLength(1)
            vi.setSystemTime(Date.now() + 1)
            setUp(thread(null))
            expect(await lookup(['t1_gone'], counting(['t1_gone']))).toMatchObject([{ data: { body: '[removed]' } }])
            expect(threadReads()).toHaveLength(1)
        })

        it("nor does one the cycle's reads don't reach", async () => {
            const ahead = Array.from({ length: 10 }, (_, i) => `t1_c${i}`)
            setUp(url => thread(comment(`t1_${url.match(/\/_\/(\w+)\.json/)[1]}`)), [YOUNG])
            cachedRemoved([...ahead, 't3_young'])
            const results = await lookup([...ahead, 't3_young'], { ...counting(ahead), ...young() })
            expect(threadReads()).toHaveLength(10)
            expect(results.map(r => r.data.name)).toEqual(ahead)
        })

        it("it's read before the others due, which a cycle may not get to all of", async () => {
            const others = Array.from({ length: 10 }, (_, i) => `t1_c${i}`)
            setUp(url => thread(comment(`t1_${url.match(/\/_\/(\w+)\.json/)?.[1]}`)), [YOUNG])
            cachedRemoved(['t3_young'])
            await lookup([...others, 't3_young'], { ...meta(others), ...young() })
            expect(threadReads()).toHaveLength(10)
            expect(threadReads()[0][0]).toContain('/comments/young')
            expect(threadReads().some(([url]) => url.includes('/_/c9'))).toBe(false)
        })

        it('an old listed one is still live from the listing alone, which decides for old posts', async () => {
            setUp(thread(null), [{ name: 't3_old', author: 'alice', title: 'hi' }])
            const results = await lookup(['t3_old'], { t3_old: { created_utc: 1, confirming: true } })
            expect(threadReads()).toHaveLength(0)
            expect(results.map(r => r.data)).toMatchObject([{ name: 't3_old', is_robot_indexable: true }])
        })

        it('stays inside the reads of a cycle', async () => {
            setUp(thread(null))
            const ids = Array.from({ length: 12 }, (_, i) => `t1_c${i}`)
            cachedRemoved(ids)
            await lookup(ids, counting(ids))
            expect(threadReads()).toHaveLength(10)
        })
    })

    // After a rest, the second account may hold a 'live' from before a removal
    // the logged-out view recorded meanwhile
    describe('an item recorded removed, with a live cached before a rest', () => {
        const threadReads = () =>
            globalThis.fetch.mock.calls.filter(c => new URL(c[0]).pathname.startsWith('/comments/'))
        const ago = minutes => Date.now() - minutes * 60 * 1000
        // As monitoring marks a removal it recorded at a time
        const recorded = (ids, at) =>
            Object.fromEntries(
                ids.map(id => [
                    id,
                    { ...meta([id])[id], known_removed: true, removal_recorded_utc: at && Math.floor(at / 1000) },
                ]),
            )
        // By default the second account's rest began 40 minutes ago, and is over
        const setUp = (restBegan = ago(40)) => {
            connect()
            __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
            if (restBegan) __getLocalStorage().viewer_rest = { token: TOKEN, t: restBegan }
            answer([
                ['/user/alice/comments.json', listing([])],
                ['/comments/', thread(null)],
            ])
        }
        const cachedLive = (ids, at = ago(50)) => {
            __getLocalStorage().viewer_item_verdicts = Object.fromEntries(ids.map(id => [id, { v: 'live', t: at }]))
        }

        it('is read on its thread when its removal was recorded since, and the new verdict is kept', async () => {
            setUp()
            cachedLive(['t1_gone'])
            const [result] = await lookup(['t1_gone'], recorded(['t1_gone'], ago(45)))
            expect(threadReads()).toHaveLength(1)
            expect(result.data).toMatchObject({ body: '[removed]' })
            expect(__getLocalStorage().viewer_item_verdicts.t1_gone.v).toBe('removed')
        })

        it.each([
            ['with no rest', 0, ago(50), ago(45)],
            ['cached since the rest began', ago(40), ago(5), ago(3)],
            ['cached since its removal was recorded', ago(40), ago(50), ago(55)],
            ['while removals go untracked', ago(40), ago(50), undefined],
            ['with its removal dated ahead of the clock', ago(40), ago(50), ago(-60)],
        ])('is reused %s', async (_, restBegan, cachedAt, removedAt) => {
            setUp(restBegan)
            cachedLive(['t1_gone'], cachedAt)
            const [result] = await lookup(['t1_gone'], recorded(['t1_gone'], removedAt))
            expect(threadReads()).toHaveLength(0)
            expect(result.data).toMatchObject({ name: 't1_gone', is_robot_indexable: true })
        })

        it('stays inside the reads of a cycle', async () => {
            setUp()
            const ids = Array.from({ length: 12 }, (_, i) => `t1_c${i}`)
            cachedLive(ids)
            await lookup(ids, recorded(ids, ago(45)))
            expect(threadReads()).toHaveLength(10)
        })

        it('in a rest, the logged-out view reads one cached before the rest began, not one cached since', async () => {
            // Resting for 20 minutes. t1_hid1, a day old and in a community
            // hidden from the profile, had its removal recorded 5 minutes ago.
            setUp(ago(20))
            const day = Math.floor(Date.now() / 1000) - 86400
            const items = {
                t1_live: { link_id: 't3_abc123', created_utc: day },
                t1_hid1: {
                    link_id: 't3_abc123',
                    created_utc: day,
                    permalink: '/r/hiddensub/comments/abc123/t/hid1/',
                    known_removed: true,
                    removal_recorded_utc: Math.floor(ago(5) / 1000),
                },
            }
            const pageReads = []
            answerBoth(
                [],
                [
                    ...LOGGED_OUT,
                    [
                        'hid1',
                        () => {
                            pageReads.push('logged out')
                            return res(200, commentsPage(commentEl('t1_other1', 'someone'), 't1_hid1'))
                        },
                    ],
                ],
            )
            const live = at => {
                __getLocalStorage().www_absent_item_verdicts = { t1_hid1: { v: 'live', t: at } }
            }
            // Cached before the rest began: read again
            live(ago(25))
            await lookup(['t1_live', 't1_hid1'], items)
            expect(pageReads).toEqual(['logged out'])
            // Cached in this rest, before the removal was recorded: reused
            const inRest = ago(10)
            live(inRest)
            await lookup(['t1_live', 't1_hid1'], items)
            expect(pageReads).toEqual(['logged out'])
            expect(__getLocalStorage().www_absent_item_verdicts.t1_hid1).toEqual({ v: 'live', t: inRest })
        })
    })

    it("a signed-out second account says so at once, and doesn't fall back to the logged-out view", async () => {
        connect()
        answer([['/api/me.json', json(200, {})]])
        await expect(lookup(['t1_live'])).rejects.toThrow(VIEWER_SIGNED_OUT)
        expect(__getLocalStorage().error_status).toBe(VIEWER_SIGNED_OUT)
    })

    it('a second account whose login cookie has expired is signed out, without asking reddit, which may answer with a block page', async () => {
        __getLocalStorage()[VIEWER_KEY] = {
            name: 'bob',
            token: TOKEN,
            cookies: [{ ...SECOND[0], expirationDate: 1000 }, SECOND[1], SECOND[2]].map(toStoredCookie),
            connectedAt: 1,
        }
        __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
        answer([['.json', blockPage()]])
        await expect(lookup(['t1_live'])).rejects.toThrow(VIEWER_SIGNED_OUT)
        expect(__getLocalStorage().error_status).toBe(VIEWER_SIGNED_OUT)
        expect(__getLocalStorage().viewer_identity).toMatchObject({ token: TOKEN, result: 'signed_out' })
        expect(globalThis.fetch).not.toHaveBeenCalled()
    })

    it('refused listings rest the second account half an hour, the logged-out view checking meanwhile, and the warning comes up all the same', async () => {
        connect()
        __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
        pagesOff()
        answerBoth([['.json', blockPage()]], LOGGED_OUT)
        await expect(lookup(['t1_live'])).rejects.toThrow('second-account lookup failed: block page')
        // the block page is retried once in the other cache mode
        expect(asViewer().map(c => c[1].cache)).toEqual(['default', 'no-cache'])
        expect(loggedOut()).toEqual([])
        expect(__getLocalStorage().viewer_rest).toMatchObject({ token: TOKEN })
        const sent = asViewer().length
        for (let i = 2; i <= 5; i++) {
            const results = await lookup(['t1_live'], meta(['t1_live']))
            expect(results.map(r => r.data.name)).toEqual(['t1_live'])
            expect(__getLocalStorage().error_status).toBe(i < 5 ? undefined : VIEWER_UNAVAILABLE)
        }
        expect(asViewer()).toHaveLength(sent)
        expect(loggedOut().length).toBeGreaterThan(0)
        // A pass keeps the second account's warning, not the logged-out view's rule
        expect(await lookupWarningToKeep('alice')).toBe(VIEWER_UNAVAILABLE)
        // and a thread read goes the way the items were checked, signed out
        const reads = globalThis.fetch.mock.calls.length
        await (await getThreadFetcher('alice'))('https://www.reddit.com/r/pics/comments/post1/t/live/').catch(() => {})
        expect(globalThis.fetch.mock.calls.slice(reads).map(([url]) => url)).toEqual([
            expect.not.stringContaining('rv_viewer='),
        ])
        // Once the rest is over, it asks again
        __getLocalStorage().viewer_rest.t = Date.now() - 31 * 60 * 1000
        const readOut = loggedOut().length
        await expect(lookup(['t1_live'])).rejects.toThrow('second-account lookup failed: block page')
        expect(asViewer().length).toBeGreaterThan(sent)
        expect(loggedOut()).toHaveLength(readOut)
        // A rest begun while the clock ran ahead doesn't hold once it's put right
        __getLocalStorage().viewer_rest = { token: TOKEN, t: Date.now() + 24 * 3600 * 1000 }
        const before = asViewer().length
        await expect(lookup(['t1_live'])).rejects.toThrow('second-account lookup failed: block page')
        expect(asViewer().length).toBeGreaterThan(before)
    })

    it("while it rests, the second account's warning stays up in place of the logged-out view's own", async () => {
        connect()
        __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
        __getLocalStorage().viewer_rest = { token: TOKEN, t: Date.now() }
        __getLocalStorage().viewer_lookup_consecutive_failures = 4
        // The logged-out view failing too, its own warning due at its next failure
        __getLocalStorage().www_detect_consecutive_failures = 4
        answerBoth([], [['/user/alice/', () => res(500, '')]])
        await expect(lookup(['t1_live'], meta(['t1_live']))).rejects.toThrow('www profile lookup invalid')
        expect(asViewer()).toEqual([])
        expect(__getLocalStorage().www_detect_consecutive_failures).toBe(5)
        expect(__getLocalStorage().error_status).toBe(VIEWER_UNAVAILABLE)
    })

    it("a warning that came from the second account's thread reads stays up through its rest too", async () => {
        connect()
        __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
        __getLocalStorage().viewer_rest = { token: TOKEN, t: Date.now() }
        // Its listings were refused once; its thread reads had failed five checks before
        __getLocalStorage().viewer_lookup_consecutive_failures = 1
        __getLocalStorage().viewer_thread_consecutive_failures = { token: TOKEN, failures: 5 }
        __getLocalStorage().error_status = VIEWER_VERIFY_UNAVAILABLE
        __getLocalStorage().www_detect_consecutive_failures = 4
        answerBoth([], [['/user/alice/', () => res(500, '')]])
        await expect(lookup(['t1_live'], meta(['t1_live']))).rejects.toThrow('www profile lookup invalid')
        expect(__getLocalStorage().error_status).toBe(VIEWER_VERIFY_UNAVAILABLE)
        answerBoth([], LOGGED_OUT)
        await lookup(['t1_live'], meta(['t1_live']))
        expect(await lookupWarningToKeep('alice')).toBe(VIEWER_VERIFY_UNAVAILABLE)
    })

    it("a lookup the logged-out view makes for another reason ends the resting mark, so the pass keeps that view's warnings", async () => {
        connect()
        __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
        __getLocalStorage().viewer_rest = { token: TOKEN, t: Date.now() }
        __getLocalStorage().viewer_lookup_consecutive_failures = 4
        answerBoth([], LOGGED_OUT)
        await lookup(['t1_live'], meta(['t1_live']))
        expect(await lookupWarningToKeep('alice')).toBe(VIEWER_UNAVAILABLE)
        // Still resting, but the second account wrote these, so the logged-out view checks them for that
        await lookupItemsByID(['t1_live'], 'alice', { t1_live: { author: 'Bob', link_id: 't3_post1', created_utc: 1 } })
        __getLocalStorage().absent_verify_consecutive_failures = 7
        expect(await lookupWarningToKeep('alice')).toBe(ABSENT_VERIFY_UNAVAILABLE)
    })

    // Reddit's other ways of refusing the second account's JSON (step 6 of
    // PLAN-IF-JSON-CLOSES-2026-12.md): a 403 that comes with JSON, and both
    // listings missing when the control profile is missing too
    it.each([
        ['a 403 that comes with JSON', [['/user/alice/', json(403, { message: 'Forbidden', error: 403 })]]],
        [
            'both listings missing, and the control profile too',
            [
                ['/user/alice/', json(404, { message: 'Not Found', error: 404 })],
                ['/user/reddit/comments.json', json(404, { message: 'Not Found', error: 404 })],
            ],
        ],
    ])('%s rests the second account: that lookup fails, and the logged-out view checks the next', async (_, routes) => {
        connect()
        __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
        pagesOff()
        answerBoth(routes, LOGGED_OUT)
        await expect(lookup(['t1_live'])).rejects.toThrow('second-account lookup failed: request failed: 40')
        expect(loggedOut()).toEqual([])
        expect(__getLocalStorage().viewer_rest).toMatchObject({ token: TOKEN })
        const sent = asViewer().length
        expect((await lookup(['t1_live'], meta(['t1_live']))).map(r => r.data.name)).toEqual(['t1_live'])
        expect(asViewer()).toHaveLength(sent)
        expect(loggedOut().length).toBeGreaterThan(0)
    })

    it.each([
        ['a 401', [['/user/alice/', json(401, { message: 'Unauthorized', error: 401 })]]],
        ['a 500', [['/user/alice/', json(500, {})]]],
        [
            'no answer',
            [
                [
                    '/user/alice/',
                    () => {
                        throw new TypeError('Failed to fetch')
                    },
                ],
            ],
        ],
        [
            'one listing refused while the other answers',
            [
                ['/user/alice/comments.json', json(403, { message: 'Forbidden', error: 403 })],
                ['/user/alice/submitted.json', listing([])],
            ],
        ],
        [
            'both listings missing while the control profile is refused',
            [
                ['/user/alice/', json(404, { message: 'Not Found', error: 404 })],
                ['/user/reddit/comments.json', blockPage()],
            ],
        ],
    ])("%s doesn't rest the second account: the next lookup asks it again, as before", async (_, routes) => {
        connect()
        __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
        answerBoth(routes, LOGGED_OUT)
        const ids = ['t1_live', 't3_mine']
        await expect(lookup(ids)).rejects.toThrow('second-account lookup failed')
        expect(__getLocalStorage().viewer_rest).toBeUndefined()
        const sent = asViewer().length
        await expect(lookup(ids)).rejects.toThrow('second-account lookup failed')
        expect(asViewer().length).toBeGreaterThan(sent)
        expect(loggedOut()).toEqual([])
    })

    // Whole checks, as the cycle runs them (monitoring.ts): the person's own
    // list through their login, then their items through the second account
    it("the second account's JSON refused, its pages off: the signed-out view checks from the next check on, until the rest ends", async () => {
        connect()
        __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
        __getLocalStorage().last_logged_in_user = 'alice'
        pagesOff()
        const sync = __getSyncStorage()
        Object.assign(sync, {
            options: {
                removal_status: { track: true },
                lock_status: { track: true },
                collapse_status: { track: false },
            },
            user_subscriptions: {},
            other_subscriptions: {},
            ...structuredClone(getUserInit('alice')),
        })
        globalThis.chrome.cookies = { getAll: (query, callback) => callback([]) }
        const own = {
            name: 't1_live',
            author: 'alice',
            author_fullname: 't2_alice1',
            body: 'hi',
            link_id: 't3_post1',
            created_utc: Math.floor(Date.now() / 1000) - 600,
            permalink: '/r/pics/comments/post1/t/live/',
        }
        let refused = true
        globalThis.fetch = vi.fn(async (url, init) => {
            const { pathname } = new URL(url)
            if (url.includes('rv_viewer=')) {
                expect(init.credentials).toBe('omit')
                return refused ? json(403, { message: 'Forbidden', error: 403 }) : listing([comment('t1_live')])
            }
            if (pathname === '/api/me.json') return json(200, { data: { name: 'alice' } })
            if (pathname === '/user/me.json') return json(200, { data: { children: [{ kind: 't1', data: own }] } })
            if (pathname.startsWith('/user/alice/comments/')) return res(200, thingIdEl('t1_live'))
            if (pathname.startsWith('/user/alice/submitted/')) return res(200, emptyStatePage('posts'))
            return blockPage()
        })
        const check = async () => {
            delete sync.last_check
            const viewerBefore = asViewer().length
            const outBefore = loggedOut().filter(([url]) => url.includes('/user/alice/comments/')).length
            await checkForChanges()
            await vi.waitFor(() => expect(sync.last_check).toBeDefined(), { timeout: 5000 })
            return {
                asViewer: asViewer().length - viewerBefore,
                loggedOut: loggedOut().filter(([url]) => url.includes('/user/alice/comments/')).length - outBefore,
            }
        }
        // The check that meets the refusal stops there, as before
        expect(await check()).toEqual({ asViewer: 1, loggedOut: 0 })
        expect((await getItemsCheckStatus()).itemsFailingSince).toBeGreaterThan(0)
        expect(__getLocalStorage().viewer_rest).toMatchObject({ token: TOKEN })
        // From the next check, the logged-out view checks the items, until the rest ends
        for (let i = 0; i < 3; i++) {
            expect(await check()).toEqual({ asViewer: 0, loggedOut: 1 })
            expect((await getItemsCheckStatus()).itemsFailingSince).toBe(0)
        }
        // The rest over, the second account checks again
        __getLocalStorage().viewer_rest.t = Date.now() - 31 * 60 * 1000
        refused = false
        expect(await check()).toEqual({ asViewer: 1, loggedOut: 0 })
        expect(__getLocalStorage().viewer_lookup_consecutive_failures).toBeUndefined()
    })

    // Conflict 1 of the step 6 build (json-backup-build/BUILD.md): counts the
    // logged-out view kept from before a second account worked brought that
    // view's "connect a second account" warning up in checks 2 to 4 of a rest,
    // before the second account's own warning at check 5. They end at the
    // second account's good lookups and as it connects, so in a rest the
    // logged-out view counts afresh.
    describe("the logged-out view's counts, in a rest", () => {
        const NOW = Math.floor(Date.now() / 1000)
        const own = (name, extra = {}) => ({
            name,
            author: 'alice',
            author_fullname: 't2_alice1',
            body: 'hi',
            title: 't',
            link_id: 't3_p1',
            created_utc: NOW - 72 * 3600,
            permalink: `/r/pics/comments/p1/t/${name.slice(3)}/`,
            ...extra,
        })
        const C = own('t1_c1')
        const P = own('t3_p1', { link_id: undefined, permalink: '/r/pics/comments/p1/t/' })
        // A comments tab this version can't read, as the posts tab was on 2026-11-17
        const UNREADABLE = '<html><body><shreddit-post id="t3_x1" author="someone"></shreddit-post></body></html>'
        let refused
        beforeEach(() => {
            __getLocalStorage().last_logged_in_user = 'alice'
            pagesOff()
            Object.assign(__getSyncStorage(), {
                options: {
                    removal_status: { track: true },
                    lock_status: { track: true },
                    collapse_status: { track: false },
                },
                user_subscriptions: {},
                other_subscriptions: {},
                ...structuredClone(getUserInit('alice')),
            })
            globalThis.chrome.cookies = { getAll: (query, callback) => callback([]) }
            refused = false
            globalThis.fetch = vi.fn(async (url, init) => {
                const { pathname } = new URL(url)
                if (url.includes('rv_viewer=')) {
                    expect(init.credentials).toBe('omit')
                    if (refused) return json(403, { message: 'Forbidden', error: 403 })
                    if (pathname === '/user/alice/comments.json') return listing([{ ...C }])
                    if (pathname === '/user/alice/submitted.json') return listing([{ ...P }])
                    throw new Error(`unexpected request: ${url}`)
                }
                if (pathname === '/api/me.json') return json(200, { data: { name: 'alice' } })
                if (pathname === '/user/me.json') {
                    return json(200, {
                        data: {
                            children: [
                                { kind: 't1', data: { ...C } },
                                { kind: 't3', data: { ...P } },
                            ],
                        },
                    })
                }
                if (pathname.startsWith('/user/alice/comments/')) return res(200, UNREADABLE)
                if (pathname.startsWith('/user/alice/submitted/')) return res(200, thingIdEl('t3_p1'))
                return blockPage()
            })
        })
        const check = async () => {
            const sync = __getSyncStorage()
            delete sync.last_check
            await checkForChanges()
            await vi.waitFor(() => expect(sync.last_check).toBeDefined(), { timeout: 5000 })
        }

        it.each([
            [
                "after the second account's good lookup",
                async () => {
                    connect()
                    __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
                    await check()
                    expect(asViewer()).toHaveLength(2)
                },
            ],
            [
                'as a second account connects, before it has a good lookup',
                async () => {
                    await startViewerConnect('alice')
                    SECOND.forEach(c => jar.set(key(c), { ...c }))
                    await finishViewerConnect(async () => 'bob')
                    const { token } = __getLocalStorage()[VIEWER_KEY]
                    __getLocalStorage().viewer_identity = { token, result: 'ok', t: Date.now() }
                    // A check that asks who's signed in within the same millisecond would wait
                    await new Promise(resolve => setTimeout(resolve, 5))
                },
            ],
        ])("end %s, so in its rest the second account's warning comes up first", async (_, begin) => {
            // Left from the logged-out view's checks: the comments tab
            // unreadable seven in a row, and its warning
            __getLocalStorage().comments_tab_unreadable_consecutive = 7
            __getLocalStorage().error_status = 'profile_comments_unreadable'
            await begin()
            const left = __getLocalStorage().comments_tab_unreadable_consecutive
            // Reddit refuses the second account's JSON: check 1 meets it and
            // rests the account, and the logged-out view checks from check 2
            refused = true
            const warnings = []
            for (let i = 1; i <= 6; i++) {
                await check()
                warnings.push(__getLocalStorage().error_status)
            }
            expect(__getLocalStorage().viewer_rest).toBeDefined()
            expect(warnings.slice(1)).toEqual([undefined, undefined, undefined, VIEWER_UNAVAILABLE, VIEWER_UNAVAILABLE])
            // That view counts afresh: five unreadable comments tabs by check 6
            expect(left).toBeUndefined()
            expect(__getLocalStorage().comments_tab_unreadable_consecutive).toBe(5)
        })
    })

    // Each view keeps what it last read of an item, a 'live' for hours. A rest
    // switches views and later back, and the view that comes back knows nothing
    // of a removal the other recorded meanwhile.
    describe('a removal one view recorded, when the other view checks again', () => {
        const NOW = Math.floor(Date.now() / 1000)
        const mine = (name, extra) => ({
            ...comment(name),
            author_fullname: 't2_alice1',
            link_id: 't3_abc123',
            created_utc: NOW - 86400,
            ...extra,
        })
        // t1_live is on both views' lists. t1_hid1, a day old, is in a community
        // hidden from alice's profile, so neither lists it, and each view reads
        // it on its own page.
        const LIVE = mine('t1_live', { permalink: '/r/pics/comments/abc123/t/live/' })
        const HID = mine('t1_hid1', { permalink: '/r/hiddensub/comments/abc123/t/hid1/' })
        const hidden = (url, pathname, viewers, state, reads) => {
            if (viewers) {
                if (pathname === '/user/alice/comments.json') return listing([LIVE])
                if (pathname.endsWith('/_/hid1.json')) {
                    reads.push('second account')
                    return thread(state.removed ? null : comment('t1_hid1'), 't3_abc123')
                }
                return null
            }
            if (pathname.startsWith('/user/alice/comments/')) return res(200, thingIdEl('t1_live'))
            if (pathname.startsWith('/user/alice/submitted/')) return res(200, emptyStatePage('posts'))
            if (url.includes('hid1')) {
                reads.push('logged out')
                const shown = state.removed ? commentEl('t1_other1', 'someone') : commentEl('t1_hid1', 'alice')
                return res(200, commentsPage(shown, 't1_hid1'))
            }
            return null
        }
        // Monitoring alice's own items, each check from start to end, a minute
        // after the last. state: whether Reddit refuses the second account's
        // JSON, and whether moderators removed the item. reads: each read of
        // the item itself.
        const monitored = (own, routes) => {
            vi.useFakeTimers({ toFake: ['Date'] })
            connect()
            __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
            __getLocalStorage().last_logged_in_user = 'alice'
            pagesOff()
            const sync = __getSyncStorage()
            Object.assign(sync, {
                options: {
                    removal_status: { track: true, notify: true },
                    lock_status: { track: true },
                    collapse_status: { track: false },
                },
                user_subscriptions: {},
                other_subscriptions: {},
                ...structuredClone(getUserInit('alice')),
            })
            globalThis.chrome.cookies = { getAll: (query, callback) => callback([]) }
            const state = { refused: false, removed: false }
            const reads = []
            globalThis.fetch = vi.fn(async (url, init) => {
                const { pathname } = new URL(url)
                const viewers = url.includes('rv_viewer=')
                if (viewers) expect(init.credentials).toBe('omit')
                if (viewers && state.refused && pathname.startsWith('/user/alice/')) {
                    return json(403, { message: 'Forbidden', error: 403 })
                }
                if (viewers && pathname === '/api/me.json') return json(200, { data: { name: 'bob' } })
                if (!viewers && pathname === '/api/me.json') return json(200, { data: { name: 'alice' } })
                if (!viewers && pathname === '/user/me.json') {
                    return json(200, { data: { children: own.map(data => ({ kind: data.name.slice(0, 2), data })) } })
                }
                const answer = routes(url, pathname, viewers, state, reads)
                if (answer) return answer
                if (viewers) throw new Error(`unexpected request: ${url}`)
                return blockPage()
            })
            const check = async () => {
                vi.setSystemTime(Date.now() + 60 * 1000)
                delete sync.last_check
                await checkForChanges()
                await vi.waitFor(() => expect(sync.last_check).toBeDefined(), { timeout: 5000 })
            }
            const recorded = id => id in (sync.removed_u_alice || {})
            const approvals = id => (sync.changes_u_alice || []).filter(c => c.i === id && c.g === APPROVED).length
            // Half an hour on, the rest is over, and Reddit answers the second account again
            const endRest = () => {
                vi.setSystemTime(Date.now() + 30 * 60 * 1000)
                state.refused = false
            }
            return { state, reads, check, recorded, approvals, endRest }
        }

        it('the second account, back from a rest, reads again what the logged-out view recorded removed meanwhile', async () => {
            const { state, reads, check, recorded, approvals, endRest } = monitored([LIVE, HID], hidden)
            // The second account reads t1_hid1 live on its thread, and keeps that
            await check()
            expect(reads).toEqual(['second account'])
            expect(__getLocalStorage().viewer_item_verdicts.t1_hid1.v).toBe('live')
            // Moderators remove it, and Reddit refuses the second account's JSON
            state.removed = state.refused = true
            await check()
            expect(__getLocalStorage().viewer_rest).toMatchObject({ token: TOKEN })
            // In the rest, the logged-out view reads its page, and records the removal
            for (let i = 0; i < 8 && !recorded('t1_hid1'); i++) await check()
            expect(recorded('t1_hid1')).toBe(true)
            expect(reads.filter(r => r === 'second account')).toHaveLength(1)
            // The rest over, the second account's live from before is read
            // again, once, and approves nothing
            endRest()
            reads.length = 0
            await check()
            await check()
            expect(reads).toEqual(['second account'])
            expect(__getLocalStorage().viewer_item_verdicts.t1_hid1.v).toBe('removed')
            expect(recorded('t1_hid1')).toBe(true)
            expect(approvals('t1_hid1')).toBe(0)
        })

        it('the logged-out view, in a later rest, reads again what the second account recorded removed', async () => {
            const { state, reads, check, recorded, approvals, endRest } = monitored([LIVE, HID], hidden)
            // Reddit refuses the second account's JSON. In the rest, the
            // logged-out view reads t1_hid1 live on its page, and keeps that.
            state.refused = true
            await check()
            await check()
            expect(reads).toEqual(['logged out'])
            expect(__getLocalStorage().www_absent_item_verdicts.t1_hid1.v).toBe('live')
            // The rest over, moderators remove it, and the second account records that
            endRest()
            state.removed = true
            for (let i = 0; i < 8 && !recorded('t1_hid1'); i++) await check()
            expect(recorded('t1_hid1')).toBe(true)
            // Refused again. In this rest, the logged-out view's live from the
            // last one is read again, once, and approves nothing.
            state.refused = true
            reads.length = 0
            for (let i = 0; i < 3; i++) await check()
            expect(reads).toEqual(['logged out'])
            expect(__getLocalStorage().www_absent_item_verdicts.t1_hid1.v).toBe('removed')
            expect(recorded('t1_hid1')).toBe(true)
            expect(approvals('t1_hid1')).toBe(0)
        })

        it('nor does the logged-out view approve a post it still lists once removed, as held and spam-filtered ones are', async () => {
            // Two hours old, and the author's own view doesn't show the removal yet
            const POST = {
                name: 't3_pst111',
                author: 'alice',
                author_fullname: 't2_alice1',
                title: 't',
                is_robot_indexable: true,
                created_utc: NOW - 7200,
                permalink: '/r/somesub/comments/pst111/t/',
            }
            const page = banner =>
                res(
                    200,
                    `<html><body><shreddit-post id="t3_pst111" author="alice" post-title="t" subreddit-name="somesub">` +
                        `${banner}</shreddit-post></body></html>`,
                )
            const { state, reads, check, recorded, approvals, endRest } = monitored(
                [POST],
                (url, pathname, viewers, state, reads) => {
                    if (viewers) {
                        if (pathname === '/user/alice/submitted.json') return listing(state.removed ? [] : [POST])
                        if (pathname === '/comments/pst111.json') {
                            reads.push('second account')
                            const shown = state.removed ? { ...POST, removed_by_category: 'reddit' } : POST
                            return json(200, [{ data: { children: [{ data: shown }] } }, { data: { children: [] } }])
                        }
                        return null
                    }
                    if (pathname.startsWith('/user/alice/submitted/')) return res(200, thingIdEl('t3_pst111'))
                    if (pathname.startsWith('/user/alice/comments/')) return res(200, emptyStatePage('comments'))
                    if (url.includes('pst111')) {
                        reads.push('logged out')
                        return page(
                            state.removed
                                ? '<div slot="post-removed-banner">Removed by Reddit’s spam filters.</div>'
                                : '',
                        )
                    }
                    return null
                },
            )
            state.refused = true
            await check()
            await check()
            expect(reads).toEqual(['logged out'])
            expect(__getLocalStorage().www_post_page_verdicts.t3_pst111.v).toBe('live')
            endRest()
            state.removed = true
            for (let i = 0; i < 8 && !recorded('t3_pst111'); i++) await check()
            expect(recorded('t3_pst111')).toBe(true)
            state.refused = true
            reads.length = 0
            for (let i = 0; i < 3; i++) await check()
            expect(reads).toEqual(['logged out'])
            expect(__getLocalStorage().www_post_page_verdicts.t3_pst111.v).toBe('removed')
            expect(recorded('t3_pst111')).toBe(true)
            expect(approvals('t3_pst111')).toBe(0)
        })
    })

    it('a rest dated ahead by a clock since put right is dropped, so it never begins one of its own', async () => {
        connect()
        __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
        __getLocalStorage().viewer_rest = { token: TOKEN, t: Date.now() + 2 * 3600 * 1000 }
        answer([['/user/alice/', listing([comment('t1_live')])]])
        expect((await lookup(['t1_live'], meta(['t1_live']))).map(r => r.data.name)).toEqual(['t1_live'])
        expect(__getLocalStorage().viewer_rest).toBeUndefined()
    })

    it('the pass keeps the warnings of the view that checked, the logged-out one when the second account wrote the items', async () => {
        connect()
        __getLocalStorage().viewer_lookup_consecutive_failures = 1
        globalThis.fetch = vi.fn(async () => {
            throw new TypeError('Failed to fetch')
        })
        await lookupItemsByID(['t1_x'], 'alice', {
            t1_x: { author: 'Bob', link_id: 't3_post1' },
        }).catch(() => {})
        __getLocalStorage().viewer_thread_consecutive_failures = { token: TOKEN, failures: 5 }
        __getLocalStorage().absent_verify_consecutive_failures = 7
        expect(await lookupWarningToKeep('alice')).toBe(ABSENT_VERIFY_UNAVAILABLE)
        // Nor does a lookup of the second account's that failed before that count on
        // (options.tsx's chip): it's asked nothing, then or with no items
        expect(__getLocalStorage().viewer_lookup_consecutive_failures).toBeUndefined()
        __getLocalStorage().viewer_lookup_consecutive_failures = 1
        // A later pass with no items checks through neither view: the usual rule again
        expect(await lookupItemsByID([], 'alice', {})).toEqual([])
        expect(await lookupWarningToKeep('alice')).toBe(null)
        expect(__getLocalStorage().viewer_lookup_consecutive_failures).toBeUndefined()
    })

    it('a thread read refused with the block page waits, and the next cycle reads the items after it', async () => {
        connect()
        __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
        const ids = ['t1_blocked', 't1_gone']
        answer([
            ['/user/alice/', listing([])],
            ['/_/blocked.json', blockPage()],
            ['/_/gone.json', thread(null)],
        ])
        expect(await lookup(ids, meta(ids))).toEqual([])
        const results = await lookup(ids, meta(ids))
        expect(results.map(r => r.data.name)).toEqual(['t1_gone'])
        expect(results[0].data).toMatchObject({ body: '[removed]' })
        // asked for in one cycle only, in both cache modes
        expect(globalThis.fetch.mock.calls.filter(c => c[0].includes('/_/blocked.json'))).toHaveLength(2)
    })

    it('cycles whose thread reads all come back without a verdict raise its warning, which a pass keeps', async () => {
        connect()
        __getLocalStorage().viewer_identity = { token: TOKEN, result: 'ok', t: Date.now() }
        answer([
            ['/user/alice/', listing([comment('t1_live')])],
            ['/_/', blockPage()],
        ])
        for (let i = 1; i <= 5; i++) {
            const ids = ['t1_live', `t1_gone${i}`]
            expect((await lookup(ids, meta(ids))).map(r => r.data.name)).toEqual(['t1_live'])
            expect(__getLocalStorage().error_status).toBe(i < 5 ? undefined : VIEWER_VERIFY_UNAVAILABLE)
        }
        expect(await lookupWarningToKeep('alice')).toBe(VIEWER_VERIFY_UNAVAILABLE)
        // The second account signed in to the browser doesn't check: the logged-out view's warnings apply
        expect(await lookupWarningToKeep('Bob')).toBe(null)
        // While an item it's about waits out its half hour, the warning stays
        await lookup(['t1_live', 't1_gone5'], meta(['t1_live', 't1_gone5']))
        expect(await lookupWarningToKeep('alice')).toBe(VIEWER_VERIFY_UNAVAILABLE)

        // a verdict ends the streak
        answer([
            ['/user/alice/', listing([comment('t1_live')])],
            ['/_/back.json', thread(comment('t1_back'))],
        ])
        await lookup(['t1_live', 't1_back'], meta(['t1_live', 't1_back']))
        expect(await lookupWarningToKeep('alice')).toBe(null)

        // and so does nothing being left to read, as when those items were deleted
        __getLocalStorage().viewer_thread_consecutive_failures = { token: TOKEN, failures: 5 }
        await lookup(['t1_live'], meta(['t1_live']))
        expect(await lookupWarningToKeep('alice')).toBe(null)
        // or every item being gone, which asks reddit nothing
        __getLocalStorage().viewer_thread_consecutive_failures = { token: TOKEN, failures: 5 }
        const sent = globalThis.fetch.mock.calls.length
        expect(await lookup([])).toEqual([])
        expect(globalThis.fetch.mock.calls).toHaveLength(sent)
        expect(await lookupWarningToKeep('alice')).toBe(null)
    })

    it('both listings missing while a known profile loads is the shadowban signature: one warning', async () => {
        connect()
        answer([
            ['/api/me.json', json(200, { data: { name: 'bob' } })],
            ['/user/alice/', json(404, { error: 404 })],
            ['/user/reddit/comments.json', listing([comment('t1_r')])],
        ])
        await expect(lookup(['t1_live'])).rejects.toThrow(PROFILE_PUBLICLY_EMPTY)
    })

    it('never checks the second account’s own items through itself, which would read as their author', async () => {
        connect()
        globalThis.fetch = vi.fn(async () => {
            throw new TypeError('Failed to fetch')
        })
        const results = await lookupItemsByID(['t1_x'], 'Bob', {}).catch(e => e)
        expect(results).toBeInstanceOf(Error)
        const urls = globalThis.fetch.mock.calls.map(c => c[0])
        expect(urls.length).toBeGreaterThan(0)
        expect(urls.some(url => url.includes('rv_viewer='))).toBe(false)
        expect(urls[0]).toContain('/user/Bob/')
    })

    it('fetchJsonAsViewer keeps the cache mode that gets past the block page, never one that went unanswered', async () => {
        const viewer = { name: 'bob', token: TOKEN, cookies: [], connectedAt: 1 }
        const get = () => fetchJsonAsViewer('https://www.reddit.com/api/me.json', viewer)
        // A retry with no answer at all says nothing about its mode
        globalThis.fetch = vi.fn(async (url, init) => {
            if (init.cache === 'no-cache') throw new TypeError('Failed to fetch')
            return blockPage()
        })
        expect(await get()).toMatchObject({ ok: false, status: 0 })
        expect(_viewerFetchState.preferredCacheMode).toEqual({})
        // Only no-cache gets past the edge: it's learned, and asked first after that
        globalThis.fetch = vi.fn(refusing('default', () => json(200, { ok: 1 })))
        await get()
        expect(await get()).toMatchObject({ ok: true })
        expect(globalThis.fetch.mock.calls.map(c => c[1].cache)).toEqual(['default', 'no-cache', 'no-cache'])
        // Blocked in both modes: that kind of request skips the retry for a while
        globalThis.fetch = vi.fn(refusing())
        expect(await get()).toMatchObject({ ok: false, blocked: true })
        expect(await get()).toMatchObject({ ok: false, blocked: true })
        expect(globalThis.fetch.mock.calls.map(c => c[1].cache)).toEqual(['no-cache', 'default', 'no-cache'])
    })

    it('each kind of request keeps its own mode, so its pause tries the one that works for it', async () => {
        const viewer = { name: 'bob', token: TOKEN, cookies: [], connectedAt: 1 }
        const thread = 'https://www.reddit.com/comments/p/_/c.json'
        // Listings pass in no-cache only, thread reads in default only, and
        // the thread reads are refused for a moment
        let threadsRefused = true
        globalThis.fetch = vi.fn(async (url, init) => {
            if (url.includes('/comments/p/'))
                return !threadsRefused && init.cache === 'default' ? json(200, []) : blockPage()
            return init.cache === 'no-cache' ? listing([]) : blockPage()
        })
        await fetchJsonAsViewer('https://www.reddit.com/user/alice/comments.json', viewer)
        expect(await fetchJsonAsViewer(thread, viewer)).toMatchObject({ blocked: true })
        threadsRefused = false
        expect(await fetchJsonAsViewer(thread, viewer)).toMatchObject({ ok: true })
    })

    // Watching's reads of other people's listings (archive-watch.ts) are a
    // kind of their own (held low 52 of SUBREDDIT-REMOVALS-PLAN-2026-12.md)
    it("a kind of request of its own pauses apart from the same request's, which still takes its retry", async () => {
        const viewer = { name: 'bob', token: TOKEN, cookies: [], connectedAt: 1 }
        const listing = 'https://www.reddit.com/user/someone/comments.json?sort=new&limit=100&raw_json=1'
        // Each kind finds its own mode, and then both modes are refused
        globalThis.fetch = vi.fn(async () => json(200, { data: { children: [] } }))
        await fetchJsonAsViewer(listing, viewer, 'watch:')
        await fetchJsonAsViewer(listing, viewer)
        expect(Object.keys(_viewerFetchState.preferredCacheMode).sort()).toEqual([
            `${TOKEN}:watch:www.reddit.com/user/_/comments.json`,
            `${TOKEN}:www.reddit.com/user/_/comments.json`,
        ])
        globalThis.fetch = vi.fn(refusing())
        expect(await fetchJsonAsViewer(listing, viewer, 'watch:')).toMatchObject({ blocked: true })
        expect(await fetchJsonAsViewer(listing, viewer, 'watch:')).toMatchObject({ blocked: true })
        expect(await fetchJsonAsViewer(listing, viewer)).toMatchObject({ blocked: true })
        expect(globalThis.fetch.mock.calls.map(c => c[1].cache)).toEqual([
            'default',
            'no-cache',
            'default',
            'default',
            'no-cache',
        ])
    })

    it('a pause recorded while the clock ran ahead ends once the clock is put right, and is dropped', async () => {
        const viewer = { name: 'bob', token: TOKEN, cookies: [], connectedAt: 1 }
        const kind = `${TOKEN}:www.reddit.com/api/me.json`
        _viewerFetchState.preferredCacheMode[kind] = 0
        _viewerFetchState.doubleBlockAt[kind] = Date.now() + 24 * 3600 * 1000
        globalThis.fetch = vi.fn(refusing('default', () => json(200, { ok: 1 })))
        expect(await fetchJsonAsViewer('https://www.reddit.com/api/me.json', viewer)).toMatchObject({ ok: true })
        expect(_viewerFetchState.doubleBlockAt[kind]).toBeUndefined()
        // Also when the first answer gets through, so the stamp can't start a pause later
        _viewerFetchState.doubleBlockAt[kind] = Date.now() + 2 * 3600 * 1000
        _viewerFetchState.preferredCacheMode[kind] = 1
        expect(await fetchJsonAsViewer('https://www.reddit.com/api/me.json', viewer)).toMatchObject({ ok: true })
        expect(_viewerFetchState.doubleBlockAt[kind]).toBeUndefined()
    })

    it('a kind with no mode of its own yet starts from the one the account last learned', async () => {
        const viewer = { name: 'bob', token: TOKEN, cookies: [], connectedAt: 1 }
        // Every kind passes in no-cache only, as when reddit refuses a request style everywhere
        globalThis.fetch = vi.fn(refusing('default', () => json(200, { data: { children: [] } })))
        await fetchJsonAsViewer('https://www.reddit.com/user/alice/comments.json', viewer)
        globalThis.fetch.mockClear()
        expect(await fetchJsonAsViewer('https://www.reddit.com/comments/p/_/c.json', viewer)).toMatchObject({
            ok: true,
        })
        expect(globalThis.fetch.mock.calls.map(c => c[1].cache)).toEqual(['no-cache'])
    })

    it("a kind of request refused in both modes doesn't keep another from finding the mode that works", async () => {
        connect()
        // me.json is refused in both modes; the listings answer in no-cache only
        globalThis.fetch = vi.fn(async (url, init) => {
            if (url.includes('/api/me.json') || init.cache !== 'no-cache') return blockPage()
            return url.includes('/comments.json') ? listing([comment('t1_live')]) : listing([])
        })
        const results = await lookup(['t1_live'], meta(['t1_live']))
        expect(results.map(r => r.data.name)).toEqual(['t1_live'])
        expect(__getLocalStorage().viewer_rest).toBeUndefined()
    })

    it('fetchJsonAsViewer gives up on an answer whose body stalls, at the same deadline', async () => {
        vi.useFakeTimers()
        try {
            // Headers arrive, then the body never finishes until the request is aborted
            globalThis.fetch = vi.fn(async (url, init) => ({
                ok: true,
                status: 200,
                headers: { get: () => 'application/json; charset=UTF-8' },
                json: () => untilAborted(init.signal),
            }))
            const pending = fetchJsonAsViewer('https://www.reddit.com/api/me.json', {
                name: 'bob',
                token: TOKEN,
                cookies: [],
                connectedAt: 1,
            })
            await vi.advanceTimersByTimeAsync(VIEWER_FETCH_TIMEOUT_MS + 1)
            expect(await pending).toEqual({ ok: false, status: 200, blocked: false })
        } finally {
            vi.useRealTimers()
        }
    })

    it('nor when login detection fell back to the cached username, but the items say the second account wrote them', async () => {
        connect()
        globalThis.fetch = vi.fn(async () => {
            throw new TypeError('Failed to fetch')
        })
        await lookupItemsByID(['t1_x'], 'alice', {
            t1_x: { author: 'Bob', link_id: 't3_post1' },
        }).catch(() => {})
        const urls = globalThis.fetch.mock.calls.map(c => c[0])
        expect(urls.length).toBeGreaterThan(0)
        expect(urls.some(url => url.includes('rv_viewer='))).toBe(false)
    })

    it("fetchJsonAsViewer leaves the browser's cookies off and marks the URL", async () => {
        const fetchSpy = (globalThis.fetch = vi.fn(async () => json(200, { ok: 1 })))
        const r = await fetchJsonAsViewer('https://www.reddit.com/api/me.json', {
            name: 'bob',
            token: TOKEN,
            cookies: [],
            connectedAt: 1,
        })
        expect(r).toMatchObject({ ok: true, json: { ok: 1 } })
        expect(fetchSpy.mock.calls[0][0]).toBe(`https://www.reddit.com/api/me.json?rv_viewer=${TOKEN}`)
        expect(fetchSpy.mock.calls[0][1]).toMatchObject({ credentials: 'omit', cache: 'default' })
    })
})
