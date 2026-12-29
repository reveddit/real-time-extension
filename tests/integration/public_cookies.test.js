// The logged-out reads' own cookies (public-cookies.ts): kept from reddit's
// answers the way a browser keeps them, sent back only on GETs carrying the
// jar's marker, started over (with a new marker) at the next lookup after
// reddit refuses the profile's pages on every route, at most once in
// START_OVER_MIN_MS, or at once when the profile's page has come back
// unreadable for long enough or its pages land on reddit's login page, and
// dropped when the news feed turns them off.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage, __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { ALL_PRIVATE, loadBackground } from '../mocks/background.js'
import { res } from '../mocks/responses.js'
import { getDiagEntries } from '../mocks/diag-entries.js'
import {
    parseSetCookie,
    withSetCookies,
    setCookieLines,
    publicJarSince,
    publicViewMarking,
    publicCookiesSettled,
    publicCookieHeaderFor,
    requestPublicCookiesStartOver,
    _publicCookieTiming,
    _resetPublicCookies,
    PUBLIC_COOKIES_KEY,
    PUBLIC_COOKIES_RULE_ID,
    START_OVER_MIN_MS,
    notePublicViewUnreadable,
    UNREADABLE_KEY,
    UNREADABLE_START_OVER_AFTER_MS,
    notePublicViewLoginWall,
    endPublicViewLoginWall,
    LOGIN_WALL_KEY,
} from '../../src/src/public-cookies'
import { getWwwHtmlFetcher, getLoginWallLine, _wwwRouteTiming, WWW_ROUTE_STATE_KEY } from '../../src/src/www-fetcher'
import { LOGIN_WALL_MESSAGE } from '../../src/src/login-wall-config'
import { LOGIN_REQUIRED } from '../../src/src/lookup-status'
import { lookupItemsByID_fromPublicProfile } from '../../src/src/requests'
import { NEWS_CACHE_KEY } from '../../src/src/news'

const PAGE_URL = 'https://www.reddit.com/user/alice/comments/?sort=new'
const PARTIAL_URL =
    'https://www.reddit.com/svc/shreddit/profiles/profile_comments-more-posts/new/' +
    '?sort=new&after=dDFfYQ%3D%3D&name=alice&feedLength=8'
const ITEM_URL = 'https://www.reddit.com/r/pics/comments/abc/t/'
const TOKEN = 'ab'.repeat(16)
const OTHER_TOKEN = 'cd'.repeat(16)
const CAPTCHA = '<html><head><title>Reddit - Prove your humanity</title></head><body></body></html>'

describe('a Set-Cookie header, kept the way a browser keeps it', () => {
    it('a domain cookie with its flags, and a host-only one on the default path', () => {
        expect(
            parseSetCookie('token_v2=T1; Domain=.reddit.com; Path=/; Max-Age=86400; HttpOnly; Secure', PAGE_URL, 1000),
        ).toEqual({
            name: 'token_v2',
            value: 'T1',
            domain: '.reddit.com',
            path: '/',
            secure: true,
            httpOnly: true,
            hostOnly: false,
            expirationDate: 87400,
        })
        expect(parseSetCookie('csrf=abc', PAGE_URL, 1000)).toEqual({
            name: 'csrf',
            value: 'abc',
            domain: 'www.reddit.com',
            path: '/user/alice/comments',
            secure: false,
            httpOnly: false,
            hostOnly: true,
        })
    })

    it('Max-Age wins over Expires, and a date in the past removes the cookie it replaces', () => {
        expect(
            parseSetCookie('a=1; Expires=Thu, 01 Jan 2099 00:00:00 GMT; Max-Age=10', PAGE_URL, 1000).expirationDate,
        ).toBe(1010)
        expect(parseSetCookie('a=1; Expires=Thu, 01 Jan 1970 00:00:10 GMT', PAGE_URL, 1000).expirationDate).toBe(10)
        const jar = withSetCookies(
            [],
            ['a=1; Domain=reddit.com; Path=/', 'b=2; Domain=reddit.com; Path=/'],
            PAGE_URL,
            1000,
        )
        expect(
            withSetCookies(jar, ['a=; Domain=reddit.com; Path=/; Max-Age=0'], PAGE_URL, 1000).map(c => c.name),
        ).toEqual(['b'])
        expect(
            withSetCookies(
                jar,
                ['b=3; Domain=reddit.com; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT'],
                PAGE_URL,
                1000,
            ).map(c => c.name),
        ).toEqual(['a'])
    })

    it('a new value replaces the one with its name, domain and path; the rest stay, and expired ones drop out', () => {
        const label = cookies => cookies.map(c => `${c.name}@${c.domain}=${c.value}`)
        const start = withSetCookies(
            [],
            ['a=1; Domain=.reddit.com; Path=/', 'a=host; Path=/', 'old=x; Domain=.reddit.com; Path=/; Max-Age=5'],
            PAGE_URL,
            1000,
        )
        expect(label(start)).toEqual(['a@.reddit.com=1', 'a@www.reddit.com=host', 'old@.reddit.com=x'])
        expect(label(withSetCookies(start, ['a=2; Domain=reddit.com; Path=/'], PAGE_URL, 2000))).toEqual([
            'a@www.reddit.com=host',
            'a@.reddit.com=2',
        ])
    })

    it('keeps none that a request to any www.reddit.com page wouldn’t carry, so none can push one out that it would', () => {
        const start = withSetCookies([], ['token_v2=T1; Domain=.reddit.com; Path=/'], PAGE_URL, 1000)
        // No Path on an item page's answer: that page's directory, not /
        const pathless = Array.from({ length: 60 }, (_, i) => `x${i}=${i}`)
        expect(
            withSetCookies(
                start,
                [...pathless, 'p=1; Path=/svc', 'q=1; Domain=.reddit.com; Path=/svc'],
                ITEM_URL,
                1000,
            ).map(c => c.name),
        ).toEqual(['token_v2'])
    })

    it('ignores what a browser ignores: no name, another site, a whole top-level domain, a sibling host', () => {
        for (const line of ['=x', 'novalue', 'a=1; Domain=evil.com', 'a=1; Domain=com', 'a=1; Domain=old.reddit.com']) {
            expect(parseSetCookie(line, PAGE_URL, 1000), line).toBeNull()
        }
    })

    it('reads Chrome’s headers, one per cookie, and Firefox’s, joined by newlines', () => {
        expect(
            setCookieLines([
                { name: 'Set-Cookie', value: 'a=1' },
                { name: 'set-cookie', value: 'b=2' },
                { name: 'Content-Type', value: 'text/html' },
            ]),
        ).toEqual(['a=1', 'b=2'])
        expect(setCookieLines([{ name: 'Set-Cookie', value: 'a=1; Path=/\nb=2' }])).toEqual(['a=1; Path=/', 'b=2'])
        expect(setCookieLines(undefined)).toEqual([])
    })
})

describe('the logged-out reads’ cookies', () => {
    let background
    const stored = () => __getLocalStorage()[PUBLIC_COOKIES_KEY]
    const log = async () => (await getDiagEntries()).map(e => e.m).join('\n')
    const kept = (name, value) => ({
        name,
        value,
        domain: '.reddit.com',
        path: '/',
        secure: true,
        httpOnly: false,
        hostOnly: false,
        expirationDate: Date.now() / 1000 + 86400,
    })
    // A jar from an earlier worker, whose identity began `age` ago
    const keepJar = (cookies, age = 0, token = TOKEN) => {
        __resetStorage({}, { [PUBLIC_COOKIES_KEY]: { token, cookies, since: Date.now() - age } })
        _resetPublicCookies(true)
    }
    const OLD_ENOUGH = START_OVER_MIN_MS + 60 * 1000

    beforeAll(async () => {
        background = await loadBackground()
        _wwwRouteTiming.switchDelayMs = 0
    })

    beforeEach(() => {
        __resetStorage()
        _resetPublicCookies(true)
        // Answers are reported here, so each fetch waits for its own
        _publicCookieTiming.settleMs = 1000
        _publicCookieTiming.saveDelayMs = 0
    })

    afterEach(() => {
        _publicCookieTiming.settleMs = 0
        _publicCookieTiming.saveDelayMs = 5000
        _publicCookieTiming.saveEveryMs = 30000
        chrome.extension.inIncognitoContext = false
    })

    // Reddit answering the background's fetches with answer(url, n) for the
    // nth request, through the Firefox header listener, as the browser would:
    // each request's Cookie header is kept. An answer's Set-Cookie headers
    // reach webRequest a little after the page, as they can in a browser,
    // where its events come by another path: each fetch must wait for them.
    const reddit = answer => {
        const sent = []
        vi.stubGlobal('fetch', async url => {
            const headers = (await background.beforeSendHeaders({ url, method: 'GET', tabId: -1, requestHeaders: [] }))
                ?.requestHeaders
            sent.push({ url, cookie: headers?.find(h => h.name.toLowerCase() === 'cookie')?.value || '' })
            const {
                status = 200,
                body = '<html><body>a page</body></html>',
                setCookies = [],
                redirectedTo = '',
            } = answer(url, sent.length)
            setTimeout(
                () =>
                    background.headersReceived({
                        url,
                        method: 'GET',
                        responseHeaders: setCookies.map(value => ({ name: 'set-cookie', value })),
                    }),
                20,
            )
            // A login page comes back after a round trip, as over a network:
            // never in the millisecond the cookies it was shown began
            if (redirectedTo) await new Promise(resolve => setTimeout(resolve, 5))
            return {
                ...res(status, body, 'text/html; charset=utf-8'),
                ...(redirectedTo && { redirected: true, url: redirectedTo }),
            }
        })
        return sent
    }

    it('marks every request, keeps what reddit sets and sends it back on the next one', async () => {
        const sent = reddit((url, n) => ({
            setCookies:
                n === 1
                    ? [
                          'token_v2=T1; Domain=.reddit.com; Path=/; Max-Age=86400; HttpOnly; Secure',
                          'loid=L1; Domain=.reddit.com; Path=/; Max-Age=63072000; Secure',
                      ]
                    : [`session_tracker=S${n}; Domain=.reddit.com; Path=/; Secure`],
        }))
        const { fetchHtml } = await getWwwHtmlFetcher()
        const { token } = stored()
        expect(token).toMatch(/^[0-9a-f]{32}$/)
        await fetchHtml(PAGE_URL)
        await fetchHtml(PARTIAL_URL)
        await fetchHtml(ITEM_URL)
        expect(sent.map(s => s.url)).toEqual(
            [PAGE_URL, PARTIAL_URL, ITEM_URL].map(url => `${url}${url.includes('?') ? '&' : '?'}rv_public=${token}`),
        )
        expect(sent.map(s => s.cookie)).toEqual([
            '',
            'token_v2=T1; loid=L1',
            'token_v2=T1; loid=L1; session_tracker=S2',
        ])
        // Saved for the next worker, with the newest value
        await vi.waitFor(() =>
            expect(stored().cookies.map(c => `${c.name}=${c.value}`)).toEqual([
                'token_v2=T1',
                'loid=L1',
                'session_tracker=S3',
            ]),
        )
        // The log names them, and no value goes in
        const text = await log()
        expect(text).toMatch(/send back the cookies reddit gives them \(token_v2, loid\)/)
        expect(text).not.toMatch(/T1|L1|S2|S3/)
    })

    it('a profile page refused on every route starts the jar over at the next lookup, with a new marker; an item page’s refusal doesn’t', async () => {
        keepJar([kept('token_v2', 'T1')], OLD_ENOUGH)
        const sent = reddit(() => ({ status: 403, body: 'network security' }))
        const lookup = await getWwwHtmlFetcher()
        await expect(lookup.fetchHtml(ITEM_URL)).rejects.toThrow(/403/)
        // The rest of this lookup keeps the cookies its other pages were read with
        await expect(lookup.fetchHtml(PARTIAL_URL)).rejects.toThrow(/403/)
        expect(stored()).toMatchObject({ token: TOKEN, cookies: [{ name: 'token_v2' }] })
        expect(sent.length).toBeGreaterThan(1)
        expect(sent.every(s => s.cookie === 'token_v2=T1')).toBe(true)

        await getWwwHtmlFetcher()
        const fresh = stored()
        expect(fresh.token).toMatch(/^[0-9a-f]{32}$/)
        expect(fresh.token).not.toBe(TOKEN)
        expect(fresh.cookies).toEqual([])
        expect(fresh.since).toBeGreaterThan(Date.now() - 60 * 1000)
        expect(await log()).toMatch(
            /start over with new cookies and a new marker: profile-partial pages refused \(background:reload 403/,
        )

        // A new identity isn't started over again this soon
        requestPublicCookiesStartOver('a test')
        await getWwwHtmlFetcher()
        expect(stored().token).toBe(fresh.token)
    })

    // Chrome stops the worker between checks, and a new one has only what was saved
    it('the ask outlives the worker: a new one starts the jar over at its first lookup', async () => {
        keepJar([kept('token_v2', 'T1')], OLD_ENOUGH)
        reddit(() => ({ status: 403, body: 'network security' }))
        await expect((await getWwwHtmlFetcher()).fetchHtml(PAGE_URL)).rejects.toThrow(/403/)
        expect(stored()).toMatchObject({ token: TOKEN, startOver: expect.stringMatching(/^profile pages refused/) })

        _resetPublicCookies(true)
        await getWwwHtmlFetcher()
        expect(stored().token).not.toBe(TOKEN)
        expect(stored().startOver).toBeUndefined()
        expect(await log()).toMatch(/start over with new cookies and a new marker: profile pages refused \(/)
    })

    // 2026-12-15 and 16: routes refused just before a start-over got a 403 again
    // within minutes of it
    it('new cookies don’t end a refused route’s wait', async () => {
        keepJar([kept('token_v2', 'T1')], OLD_ENOUGH)
        const sent = reddit(() => ({ status: 403, body: 'network security' }))
        await expect((await getWwwHtmlFetcher()).fetchHtml(PAGE_URL)).rejects.toThrow(/403/)
        const asked = sent.length
        const lookup = await getWwwHtmlFetcher()
        expect(stored().token).not.toBe(TOKEN)
        await expect(lookup.fetchHtml(PAGE_URL)).rejects.toThrow(/next try after/)
        expect(sent).toHaveLength(asked)
    })

    it('the captcha on every route counts too, but not an identity younger than START_OVER_MIN_MS', async () => {
        keepJar([kept('token_v2', 'T1')], START_OVER_MIN_MS - 60 * 1000)
        reddit(() => ({ body: CAPTCHA }))
        await expect((await getWwwHtmlFetcher()).fetchHtml(PAGE_URL)).rejects.toThrow(/captcha/)
        await getWwwHtmlFetcher()
        expect(stored().token).toBe(TOKEN)
        // The ask goes, and the cookies stay
        await vi.waitFor(() => expect(stored().startOver).toBeUndefined())
        expect(stored().cookies).toEqual([expect.objectContaining({ name: 'token_v2' })])

        keepJar([kept('token_v2', 'T1')], OLD_ENOUGH)
        await expect((await getWwwHtmlFetcher()).fetchHtml(PAGE_URL)).rejects.toThrow(/captcha/)
        await getWwwHtmlFetcher()
        expect(stored().token).not.toBe(TOKEN)
    })

    // 2026-11-17: a jar started over after 403s landed in a Posts-tab layout
    // the parser couldn't read, picked by the cookies, and kept it for hours
    describe('a profile page that keeps coming back unreadable', () => {
        const record = () => __getLocalStorage()[UNREADABLE_KEY]
        const unreadableSince = (ago, more = {}) => {
            __getLocalStorage()[UNREADABLE_KEY] = { since: Date.now() - ago, ...more }
        }
        const HOUR = 3600 * 1000

        it('starts the jar over at once after UNREADABLE_START_OVER_AFTER_MS of it, however old the jar', async () => {
            keepJar([kept('token_v2', 'T1')], 5 * 24 * HOUR)
            // A few minutes of it, as an outage's error pages would be, leave a trusted jar alone
            await notePublicViewUnreadable()
            expect(record()).toEqual({ since: expect.any(Number) })
            unreadableSince(UNREADABLE_START_OVER_AFTER_MS - 60 * 1000)
            await notePublicViewUnreadable()
            expect(stored().token).toBe(TOKEN)

            keepJar([kept('token_v2', 'T1')])
            unreadableSince(UNREADABLE_START_OVER_AFTER_MS + 60 * 1000)
            await notePublicViewUnreadable()
            expect(stored().token).not.toBe(TOKEN)
            expect(stored().cookies).toEqual([])
            expect(record()).toMatchObject({ startOvers: 1, startedOverAt: expect.any(Number) })
            expect(await log()).toMatch(
                /start over with new cookies and a new marker: the profile's page has been unreadable since \d{4}-/,
            )
        })

        it('waits twice as long before each start-over after it, up to START_OVER_MIN_MS', async () => {
            keepJar([kept('token_v2', 'T1')])
            unreadableSince(5 * HOUR, { startOvers: 1, startedOverAt: Date.now() - 50 * 60 * 1000 })
            await notePublicViewUnreadable()
            expect(stored().token).toBe(TOKEN)
            unreadableSince(5 * HOUR, { startOvers: 1, startedOverAt: Date.now() - 70 * 60 * 1000 })
            await notePublicViewUnreadable()
            const second = stored().token
            expect(second).not.toBe(TOKEN)
            expect(record()).toMatchObject({ startOvers: 2 })

            unreadableSince(3 * 24 * HOUR, { startOvers: 9, startedOverAt: Date.now() - START_OVER_MIN_MS + 60 * 1000 })
            await notePublicViewUnreadable()
            expect(stored().token).toBe(second)
            unreadableSince(3 * 24 * HOUR, { startOvers: 9, startedOverAt: Date.now() - START_OVER_MIN_MS - 60 * 1000 })
            await notePublicViewUnreadable()
            expect(stored().token).not.toBe(second)
        })

        it('a time to come, from a clock set back, starts the count again', async () => {
            keepJar([kept('token_v2', 'T1')])
            unreadableSince(-24 * HOUR)
            await notePublicViewUnreadable()
            expect(stored().token).toBe(TOKEN)
            expect(record().since).toBeLessThanOrEqual(Date.now())
        })

        it('a lookup notes it and starts over in time, and one that reads both tabs ends it', async () => {
            keepJar([kept('token_v2', 'T1')])
            const UNREADABLE = '<html><body><shreddit-post id="t3_x1" author="someone"></shreddit-post></body></html>'
            let comments = UNREADABLE
            let posts = UNREADABLE
            reddit(url => ({ body: url.includes('/submitted/') ? posts : comments }))
            const lookup = () => lookupItemsByID_fromPublicProfile(['t1_a'], 'alice', {})
            await expect(lookup()).rejects.toThrow(/page unrecognized/)
            const { since } = record()
            // Comments read again and posts don't: the lookup stands, and the run goes on
            comments = '<html><body><div thing-id="t1_a"></div></body></html>'
            await lookup()
            expect(record()).toEqual({ since })
            expect(stored().token).toBe(TOKEN)

            unreadableSince(UNREADABLE_START_OVER_AFTER_MS)
            await lookup()
            // In this lookup, not the next
            expect(stored().token).not.toBe(TOKEN)

            // The new cookies get a layout that reads
            posts = '<html><body><div thing-id="t3_x1"></div></body></html>'
            await lookup()
            expect(record()).toBeUndefined()
        })
    })

    // 2026-12-07: reddit sent every read of one set to /login/?reason=tacfl
    // while it showed the profile to a new visitor, and a set lasts for
    // months, so the checks stopped until the cookies were cleared by hand
    describe("a profile whose pages land on reddit's login page", () => {
        const LOGIN = 'https://www.reddit.com/login/?dest=https%3A%2F%2Fwww.reddit.com%2Fuser%2Falice%2F&reason=tacfl'
        const WHERE = 'redirected to /login/?reason=tacfl'
        const COMMENTS = '<html><body><div thing-id="t1_a"></div></body></html>'
        const POSTS = '<html><body><div thing-id="t3_x1"></div></body></html>'
        const MINUTE = 60 * 1000
        const HOUR = 60 * MINUTE
        const record = () => __getLocalStorage()[LOGIN_WALL_KEY]
        const startedOver = (ago, startOvers) => {
            __getLocalStorage()[LOGIN_WALL_KEY] = { startOvers, startedOverAt: Date.now() - ago }
        }
        // Each kind's login page, seen at t, as the fetcher saves it
        const walls = (t, kinds) => {
            __getLocalStorage()[WWW_ROUTE_STATE_KEY] = Object.fromEntries(
                kinds.map(kind => [kind, { routes: {}, login: { since: t, t, where: WHERE } }]),
            )
        }
        const lookup = () => lookupItemsByID_fromPublicProfile(['t1_a'], 'alice', {})

        it('starts the jar over at once, however young, and the next lookup reads with the new set before the hour is out', async () => {
            keepJar([kept('token_v2', 'T1')], MINUTE)
            let walled = true
            const sent = reddit(url =>
                walled ? { redirectedTo: LOGIN } : { body: url.includes('/submitted/') ? POSTS : COMMENTS },
            )
            await expect(lookup()).rejects.toThrow(LOGIN_WALL_MESSAGE)
            // The posts tab waited out the hour: one request, with the old set
            expect(sent).toEqual([{ url: expect.stringContaining(`rv_public=${TOKEN}`), cookie: 'token_v2=T1' }])
            const fresh = stored()
            expect(fresh.token).toMatch(/^[0-9a-f]{32}$/)
            expect(fresh.token).not.toBe(TOKEN)
            expect(fresh.cookies).toEqual([])
            expect(record()).toEqual({ startOvers: 1, startedOverAt: expect.any(Number) })
            expect(await log()).toMatch(
                /start over with new cookies and a new marker: the profile's pages ask for a login$/m,
            )

            walled = false
            await lookup()
            expect(sent.length).toBeGreaterThan(1)
            expect(sent.slice(1).every(s => s.url.includes(`rv_public=${fresh.token}`))).toBe(true)
            expect(await getLoginWallLine()).toBe('login wall: none seen')
            expect(__getLocalStorage().error_status).toBeUndefined()
            // A login page soon after would wait its turn
            expect(record()).toMatchObject({ startOvers: 1 })

            // Lookups it doesn't stop end the count, once START_OVER_MIN_MS has passed
            startedOver(START_OVER_MIN_MS + MINUTE, 1)
            await lookup()
            expect(record()).toBeUndefined()
        })

        it('shown to every set, it still raises login_required after five in a row, one request per set', async () => {
            keepJar([kept('token_v2', 'T1')])
            const sent = reddit(() => ({ redirectedTo: LOGIN }))
            for (let i = 1; i <= 5; i++) {
                await expect(lookup()).rejects.toThrow(LOGIN_WALL_MESSAGE)
                expect(__getLocalStorage().error_status).toBe(i < 5 ? undefined : LOGIN_REQUIRED)
            }
            const fresh = stored().token
            expect(sent.map(s => s.url.match(/rv_public=(\w+)/)[1])).toEqual([TOKEN, fresh])
            expect(record()).toMatchObject({ startOvers: 1 })
        })

        it('a lookup the hour holds sends nothing and still starts the next set on time', async () => {
            // The set the last start-over made, half an hour ago, was shown the
            // login page at its first try, and the lookups since were held
            keepJar([kept('token_v2', 'T1')], 31 * MINUTE)
            walls(Date.now() - 30 * MINUTE, ['profile'])
            startedOver(31 * MINUTE, 1)
            const sent = reddit(() => ({ redirectedTo: LOGIN }))
            await expect(lookup()).rejects.toThrow('next try after')
            expect(sent).toEqual([])
            const fresh = stored().token
            expect(fresh).not.toBe(TOKEN)
            expect(record()).toMatchObject({ startOvers: 2 })

            // The new set tries at once; shown it too, the next waits an hour
            await expect(lookup()).rejects.toThrow(LOGIN_WALL_MESSAGE)
            expect(sent.map(s => s.url.match(/rv_public=(\w+)/)[1])).toEqual([fresh])
            expect(stored().token).toBe(fresh)
        })

        it('a new set shown it too waits half an hour for the next, then twice as long each time, up to START_OVER_MIN_MS', async () => {
            keepJar([kept('token_v2', 'T1')])
            startedOver(29 * MINUTE, 1)
            await notePublicViewLoginWall()
            expect(stored().token).toBe(TOKEN)
            startedOver(31 * MINUTE, 1)
            await notePublicViewLoginWall()
            const second = stored().token
            expect(second).not.toBe(TOKEN)
            expect(record()).toEqual({ startOvers: 2, startedOverAt: expect.any(Number) })
            expect(record().startedOverAt).toBeGreaterThan(Date.now() - MINUTE)
            expect(await log()).toMatch(/ask for a login \(the last start-over for one was \d{4}-/)

            startedOver(59 * MINUTE, 2)
            await notePublicViewLoginWall()
            expect(stored().token).toBe(second)
            startedOver(61 * MINUTE, 2)
            await notePublicViewLoginWall()
            const third = stored().token
            expect(third).not.toBe(second)

            startedOver(START_OVER_MIN_MS - MINUTE, 9)
            await notePublicViewLoginWall()
            expect(stored().token).toBe(third)
            startedOver(START_OVER_MIN_MS + MINUTE, 9)
            await notePublicViewLoginWall()
            expect(stored().token).not.toBe(third)
            expect(record().startOvers).toBe(10)
        })

        it('a time to come, from a clock set back, starts the count again; a lookup ends only an old count, or one that isn’t one', async () => {
            keepJar([kept('token_v2', 'T1')])
            startedOver(-24 * HOUR, 6)
            await notePublicViewLoginWall()
            expect(stored().token).not.toBe(TOKEN)
            expect(record()).toEqual({ startOvers: 1, startedOverAt: expect.any(Number) })
            expect(record().startedOverAt).toBeLessThanOrEqual(Date.now())

            startedOver(START_OVER_MIN_MS - MINUTE, 3)
            await endPublicViewLoginWall()
            expect(record()).toMatchObject({ startOvers: 3 })
            for (const ago of [START_OVER_MIN_MS + MINUTE, -HOUR]) {
                startedOver(ago, 3)
                await endPublicViewLoginWall()
                expect(record()).toBeUndefined()
            }
            __getLocalStorage()[LOGIN_WALL_KEY] = 'junk'
            await endPublicViewLoginWall()
            expect(record()).toBeUndefined()
        })

        it("the profile's older pages landing there start it over too, and the next lookup tries them at once", async () => {
            keepJar([kept('token_v2', 'T1')])
            const NEWEST = 't1_zzzz'
            const OLDER = 't1_aaaa'
            const firstPage =
                `<div thing-id="${NEWEST}" class="x"></div><shreddit-feed-load-more-observer ` +
                `cursor="${Buffer.from(NEWEST).toString('base64')}"></shreddit-feed-load-more-observer>`
            const sent = reddit(url =>
                url.includes('/svc/')
                    ? { redirectedTo: LOGIN }
                    : { body: url.includes('/submitted/') ? POSTS : firstPage },
            )
            const partials = () => sent.filter(s => s.url.includes('/svc/shreddit/profiles/'))
            await lookupItemsByID_fromPublicProfile([NEWEST, OLDER], 'alice', {})
            expect(partials()).toHaveLength(1)
            const fresh = stored().token
            expect(fresh).not.toBe(TOKEN)
            expect(record()).toMatchObject({ startOvers: 1 })

            // The new set is shown it too: tried at once, and the next start-over waits
            await lookupItemsByID_fromPublicProfile([NEWEST, OLDER], 'alice', {})
            expect(partials()).toHaveLength(2)
            expect(partials()[1].url).toContain(`rv_public=${fresh}`)
            expect(stored().token).toBe(fresh)
            expect(record()).toMatchObject({ startOvers: 1 })
        })

        it('holds for the hour when the set was shown it, or the news feed turned the sets off, and on an item page', async () => {
            const sent = reddit(() => ({}))
            keepJar([kept('token_v2', 'T1')], HOUR)
            walls(Date.now() - MINUTE, ['profile'])
            await expect((await getWwwHtmlFetcher()).fetchHtml(PAGE_URL)).rejects.toThrow('next try after')

            __getLocalStorage()[NEWS_CACHE_KEY] = {
                feed: { messages: [], options: { mechanisms: { publicViewCookies: 'off' } } },
            }
            await expect((await getWwwHtmlFetcher()).fetchHtml(PAGE_URL)).rejects.toThrow('next try after')
            expect(sent).toEqual([])

            // A set begun since: the profile's page goes out, an item page's doesn't
            keepJar([kept('token_v2', 'T1')])
            walls(Date.now() - MINUTE, ['profile', 'page'])
            const fetcher = await getWwwHtmlFetcher()
            await expect(fetcher.fetchHtml(ITEM_URL)).rejects.toThrow('next try after')
            expect(await fetcher.fetchHtml(PAGE_URL)).toBe('<html><body>a page</body></html>')
            expect(sent.map(s => s.url)).toEqual([expect.stringContaining('/user/alice/')])
        })
    })

    it('a network error among the refusals says nothing about the cookies, so they stay', async () => {
        _publicCookieTiming.settleMs = 0
        keepJar([kept('token_v2', 'T1')], OLD_ENOUGH)
        let n = 0
        vi.stubGlobal('fetch', async () => {
            if (++n === 1) throw new TypeError('Failed to fetch')
            return res(403, 'network security', 'text/html; charset=utf-8')
        })
        await expect((await getWwwHtmlFetcher()).fetchHtml(PARTIAL_URL)).rejects.toThrow(/403/)
        expect(n).toBeGreaterThan(1)
        await getWwwHtmlFetcher()
        expect(stored().token).toBe(TOKEN)
    })

    // A route resting after a failure of its own is asked beside the routes
    // back from a 403 (www-fetcher.ts): one that keeps failing mustn't keep
    // the cookies for as long as it does
    it('a route that keeps failing, asked beside those back from a 403, leaves the cookies to their answers', async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        try {
            _publicCookieTiming.settleMs = 0
            keepJar([kept('token_v2', 'T1')], OLD_ENOUGH)
            const start = Date.now()
            let minute = 0
            // The first minute the routes a 403 rested were asked again
            let retried
            vi.stubGlobal('fetch', async (_url, init) => {
                if (init?.cache === 'reload') throw new TypeError('Failed to fetch')
                if (minute > 0) retried ??= minute
                return res(403, 'network security', 'text/html; charset=utf-8')
            })
            let startedOver
            for (; minute < 60 && startedOver === undefined; minute++) {
                vi.setSystemTime(start + minute * 60 * 1000)
                const lookup = await getWwwHtmlFetcher()
                if (stored().token !== TOKEN) startedOver = minute
                else await lookup.fetchHtml(PAGE_URL).catch(() => {})
            }
            // Not while only the failing route was asked, but at the lookup
            // after the others were refused again
            expect(retried).toBeGreaterThan(1)
            expect(startedOver).toBe(retried + 1)
        } finally {
            vi.useRealTimers()
        }
    })

    it('a route resting after a failure of its own, asked alone while the others wait out a 403, still has its say', async () => {
        _publicCookieTiming.settleMs = 0
        keepJar([kept('token_v2', 'T1')], OLD_ENOUGH)
        let reload = () => {
            throw new TypeError('Failed to fetch')
        }
        vi.stubGlobal('fetch', async (_url, init) =>
            init?.cache === 'reload' ? reload() : res(403, 'network security', 'text/html; charset=utf-8'),
        )
        await expect((await getWwwHtmlFetcher()).fetchHtml(PAGE_URL)).rejects.toThrow(/403/)
        expect(stored().startOver).toBeUndefined()
        // Asked alone, while the others wait, it draws a captcha
        reload = () => res(200, CAPTCHA, 'text/html; charset=utf-8')
        await expect((await getWwwHtmlFetcher()).fetchHtml(PAGE_URL)).rejects.toThrow(
            /refused: background:reload captcha\)/,
        )
        await getWwwHtmlFetcher()
        expect(stored().token).not.toBe(TOKEN)
    })

    it('turned off by the news feed: requests go unmarked, and the kept cookies go', async () => {
        __resetStorage(
            {},
            {
                [PUBLIC_COOKIES_KEY]: { token: TOKEN, cookies: [kept('token_v2', 'T1')], since: 1 },
                [NEWS_CACHE_KEY]: { feed: { messages: [], options: { mechanisms: { publicViewCookies: 'off' } } } },
            },
        )
        _resetPublicCookies(true)
        const sent = reddit(() => ({}))
        const { fetchHtml } = await getWwwHtmlFetcher()
        await fetchHtml(PAGE_URL)
        expect(sent).toEqual([{ url: PAGE_URL, cookie: '' }])
        expect(stored()).toBeUndefined()
    })

    it('a stored jar with entries it can’t use keeps the good ones, and the lookup goes on', async () => {
        __resetStorage(
            {},
            {
                [PUBLIC_COOKIES_KEY]: {
                    token: TOKEN,
                    cookies: [null, { name: 'x' }, kept('token_v2', 'T1'), { ...kept('p', '1'), path: '/svc' }],
                    since: 'not a time',
                },
            },
        )
        _resetPublicCookies(true)
        const sent = reddit(() => ({}))
        await (await getWwwHtmlFetcher()).fetchHtml(PAGE_URL)
        expect(sent.map(s => s.cookie)).toEqual(['token_v2=T1'])
    })

    it('takes in answers only to GETs marked with the jar’s token', async () => {
        keepJar([])
        const setsLogin = [{ name: 'set-cookie', value: 'token_v2=USER; Domain=.reddit.com; Path=/' }]
        background.headersReceived({
            url: `${PAGE_URL}&rv_public=${TOKEN}`,
            method: 'POST',
            responseHeaders: setsLogin,
        })
        background.headersReceived({
            url: `${PAGE_URL}&rv_public=${OTHER_TOKEN}`,
            method: 'GET',
            responseHeaders: setsLogin,
        })
        await new Promise(r => setTimeout(r, 20))
        expect(await publicCookieHeaderFor(`${PAGE_URL}&rv_public=${TOKEN}`)).toBe('')
        background.headersReceived({ url: `${PAGE_URL}&rv_public=${TOKEN}`, method: 'GET', responseHeaders: setsLogin })
        await vi.waitFor(async () =>
            expect(await publicCookieHeaderFor(`${PAGE_URL}&rv_public=${TOKEN}`)).toBe('token_v2=USER'),
        )
    })

    it('saves once answers pause, not at every answer', async () => {
        keepJar([])
        _publicCookieTiming.saveDelayMs = 40
        const set = vi.spyOn(browserMock.storage.local, 'set')
        for (let i = 0; i < 5; i++) {
            background.headersReceived({
                url: `${PAGE_URL}&rv_public=${TOKEN}`,
                method: 'GET',
                responseHeaders: [{ name: 'set-cookie', value: `session_tracker=S${i}; Domain=.reddit.com; Path=/` }],
            })
            await new Promise(r => setTimeout(r, 10))
        }
        await vi.waitFor(() => expect(stored().cookies.map(c => c.value)).toEqual(['S4']))
        await new Promise(r => setTimeout(r, 60))
        expect(set.mock.calls.filter(([items]) => PUBLIC_COOKIES_KEY in items)).toHaveLength(1)
    })

    it('Firefox: a GET marked with the jar’s token carries its cookies or none; other requests keep theirs', async () => {
        keepJar([kept('token_v2', 'T1')])
        const sending = async (url, method = 'GET') =>
            (
                await background.beforeSendHeaders({
                    url,
                    method,
                    tabId: 5,
                    requestHeaders: [{ name: 'Cookie', value: 'reddit_session=USER' }],
                })
            )?.requestHeaders
        expect(await sending(`${PAGE_URL}&rv_public=${TOKEN}`)).toEqual([{ name: 'Cookie', value: 'token_v2=T1' }])
        // A URL with another token may be a page's own request
        for (const [url, method] of [
            [`${PAGE_URL}&rv_public=${OTHER_TOKEN}`, 'GET'],
            [`${PAGE_URL}&rv_public=${TOKEN}`, 'POST'],
        ]) {
            expect(await sending(url, method), `${method} ${url}`).toEqual([
                { name: 'Cookie', value: 'reddit_session=USER' },
            ])
        }
        keepJar([])
        expect(await sending(`${PAGE_URL}&rv_public=${TOKEN}`)).toEqual([])
    })

    it('Chrome and Edge: the rule takes cookies off marked GETs from any tab or none until there are some, then sets them', async () => {
        const updateSessionRules = vi.fn(async () => {})
        chrome.declarativeNetRequest = { updateSessionRules }
        globalThis.__BUILT_FOR__ = 'chrome'
        try {
            _resetPublicCookies(true)
            const url = (await publicViewMarking())(PAGE_URL)
            const empty = updateSessionRules.mock.calls.at(-1)[0]
            expect(empty.removeRuleIds).toEqual([PUBLIC_COOKIES_RULE_ID])
            expect(empty.addRules[0].action.requestHeaders).toEqual([{ header: 'cookie', operation: 'remove' }])

            background.headersReceived({
                url,
                method: 'GET',
                responseHeaders: [{ name: 'set-cookie', value: 'token_v2=T1; Domain=.reddit.com; Path=/' }],
            })
            await vi.waitFor(() =>
                expect(updateSessionRules.mock.calls.at(-1)[0].addRules[0].action.requestHeaders).toEqual([
                    { header: 'cookie', operation: 'set', value: 'token_v2=T1' },
                ]),
            )
            const { removeRuleIds, addRules } = updateSessionRules.mock.calls.at(-1)[0]
            expect(removeRuleIds).toEqual([PUBLIC_COOKIES_RULE_ID])
            expect(addRules[0].condition).not.toHaveProperty('tabIds')
            expect(addRules[0].condition.requestMethods).toEqual(['get'])
            const filter = new RegExp(addRules[0].condition.regexFilter)
            expect(filter.test(url)).toBe(true)
            expect(filter.test(PAGE_URL)).toBe(false)
            expect(filter.test(url.replace(/rv_public=[0-9a-f]+/, `rv_public=${OTHER_TOKEN}`))).toBe(false)

            // A rule that fails to go in doesn't stop the next one
            updateSessionRules.mockImplementationOnce(async () => {
                throw new Error('a test')
            })
            background.headersReceived({
                url,
                method: 'GET',
                responseHeaders: [{ name: 'set-cookie', value: 'token_v2=T2; Domain=.reddit.com; Path=/' }],
            })
            background.headersReceived({
                url,
                method: 'GET',
                responseHeaders: [{ name: 'set-cookie', value: 'token_v2=T3; Domain=.reddit.com; Path=/' }],
            })
            await vi.waitFor(() =>
                expect(updateSessionRules.mock.calls.at(-1)[0].addRules[0].action.requestHeaders[0].value).toBe(
                    'token_v2=T3',
                ),
            )
        } finally {
            globalThis.__BUILT_FOR__ = 'firefox'
            delete chrome.declarativeNetRequest
        }
    })

    it('in a page (the popup), marks with the background’s token, waits for nothing and changes nothing', async () => {
        keepJar([kept('token_v2', 'T1')], OLD_ENOUGH)
        _resetPublicCookies(false)
        const mark = await publicViewMarking()
        expect(mark('https://www.reddit.com/x?a=1')).toBe(`https://www.reddit.com/x?a=1&rv_public=${TOKEN}`)
        expect(mark('https://www.reddit.com/x')).toBe(`https://www.reddit.com/x?rv_public=${TOKEN}`)
        const settled = vi.fn()
        publicCookiesSettled(mark(PAGE_URL), Date.now()).then(settled)
        await vi.waitFor(() => expect(settled).toHaveBeenCalled(), { timeout: 100 })
        requestPublicCookiesStartOver('a test')
        __getLocalStorage()[UNREADABLE_KEY] = { since: Date.now() - START_OVER_MIN_MS }
        await notePublicViewUnreadable()
        await notePublicViewLoginWall()
        await publicViewMarking()
        expect(stored()).toMatchObject({ token: TOKEN, cookies: [{ name: 'token_v2' }] })
    })

    it('the incognito copy marks nothing, and a page marks nothing before the background has made a jar', async () => {
        chrome.extension.inIncognitoContext = true
        expect((await publicViewMarking())(PAGE_URL)).toBe(PAGE_URL)
        chrome.extension.inIncognitoContext = false
        _resetPublicCookies(false)
        expect((await publicViewMarking())(PAGE_URL)).toBe(PAGE_URL)
        expect(stored()).toBeUndefined()
    })

    // Its one background keeps the jar, as in any Firefox, and its popup marks by it
    it('a Firefox whose windows are all private marks its logged-out reads', async () => {
        keepJar([kept('token_v2', 'T1')], OLD_ENOUGH)
        chrome.extension = { ...ALL_PRIVATE }
        try {
            for (const holdsJar of [true, false]) {
                _resetPublicCookies(holdsJar)
                expect((await publicViewMarking())('https://www.reddit.com/x')).toBe(
                    `https://www.reddit.com/x?rv_public=${TOKEN}`,
                )
                expect(await publicJarSince()).toBeGreaterThan(0)
            }
        } finally {
            chrome.extension = { inIncognitoContext: false }
        }
    })
})
