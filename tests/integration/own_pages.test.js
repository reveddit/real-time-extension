// The person's own list from their profile pages while Reddit refuses it as
// JSON (own-pages.ts, steps 5 and 7 of PLAN-IF-JSON-CLOSES-2026-12.md): when a
// check switches to the pages and back, what it reads of them and when, how a
// refusal of a page is told apart, the list kept up to date from them, what
// the owner's decisions of 12-19 ask (the switch's guards, the pace, lock
// alerts paused, the status line), and the remote option. Every page is made
// up, in the shape of the saves of 12-19 (tests/reddit-markup.js), and every
// request goes to the fake Reddit below.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage, __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { json, res, blockPage } from '../mocks/responses.js'
import { cookie, fill, cookiesApi } from '../mocks/cookies.js'
import { thingIdEl, emptyStatePage, commentsPage, commentEl, FRONT_PAGE } from '../mocks/public-profile.js'
import { getDiagEntries } from '../mocks/diag-entries.js'
import { ALL_PRIVATE } from '../mocks/background.js'
import { checkForChanges } from '../../src/src/monitoring'
import { getUserInit, OWN_ITEMS_CHECK_KEY } from '../../src/src/storage'
import { getItemsCheckStatus, lookupWarningToKeep, viewerCheckedLast } from '../../src/src/lookup-status'
import { formatDiagStatus } from '../../src/src/diag-status'
import { _resetLoggedInFetchState } from '../../src/src/logged-in-fetch'
import { VIEWER_CONNECT_KEY } from '../../src/src/viewer'
import { clearDiagLog } from '../../src/src/diaglog'
import { CAPABILITY_REST_KEY, NEWS_CACHE_KEY } from '../../src/src/news'
import { OWN_JSON_FIRST_REST_MS } from '../../src/src/request-gates'
import {
    DEV_OWN_LIST_PAGES_KEY,
    OWN_LIST_REFUSALS_KEY,
    OWN_PAGES_KEY,
    OWN_PAGES_ON_KEY,
    ownListKey,
    readOwnPages,
} from '../../src/src/own-pages'
import {
    oldPost,
    oldProfilePage,
    oldThread,
    postElement,
    profileBatch,
    profileComment,
    profileFeed,
    profilePost,
    sentOn,
} from '../reddit-markup.js'

const USER = 'alice'
const ID = 't2_alice1'
const MIN = 60 * 1000
const LIST = ownListKey(USER)
// Later than any other file's clock, so monitoring's own times run forward
const T0 = Date.UTC(2027, 0, 20, 12, 0, 0)
const CREATED = T0 - 3600 * 1000
const iso = ms => new Date(ms).toISOString().replace('Z', '000+0000')
// A time within 5 seconds of t: vi.waitFor moves the faked clock on as it waits
const around = t => expect.closeTo(t, -4)
const b64 = s => Buffer.from(s).toString('base64')

// --- The fake Reddit ---

// An item of the person's own as Reddit's JSON gives it
const mine = (name, extra = {}) => ({
    name,
    author: USER,
    author_fullname: ID,
    created_utc: Math.floor(CREATED / 1000),
    permalink: `/r/pics/comments/abc123/a_title/${name.slice(3)}/`,
    body: 'words',
    link_id: 't3_abc123',
    subreddit: 'pics',
    ...extra,
})
const listing = items =>
    json(200, { kind: 'Listing', data: { after: null, children: items.map(data => ({ kind: 't1', data })) } })
// As the remembered list keeps it
const kept = (name, extra = {}) => ({
    name,
    created_utc: Math.floor(CREATED / 1000),
    permalink: `/r/pics/comments/abc123/a_title/${name.slice(3)}/`,
    ...extra,
})

// A comment's card on the person's own comments tab, as they see it: theirs,
// read by them (user-id), in r/pics under post abc123
const ownComment = (id, { created = CREATED, ...options } = {}) =>
    profileComment(id, { author: USER, authorId: ID, reader: ID, created: iso(created), ...options })
const ownPost = (id, { created = CREATED, removed = false, attributes = '', ...options } = {}) =>
    profilePost(id, {
        author: USER,
        created: iso(created),
        attributes: `author-id="${ID}" user-id="${ID}" post-type="text" ${attributes}`,
        menu: `author-id="${ID}"${removed ? ' has-post-removal' : ''}`,
        ...options,
    })
// A tab's page as the person's login reads it: its frame names its reader, as
// every signed-in save of 12-19 did. after: the id its next batch starts after.
const ownPage = (cards, { reader = ID, name = USER, signedIn = true, after, route = 'profile_comments' } = {}) =>
    `<!DOCTYPE html><html lang="en"><head><title>u/${USER}</title></head><body>` +
    `<shreddit-app routeName="${route}"` +
    (signedIn ? ` user-logged-in="true" logged-in-user-id="${reader}"` : '') +
    `>` +
    (signedIn ? `<shreddit-app-attrs logged-in-username="${name}"></shreddit-app-attrs>` : '') +
    (cards.length
        ? profileFeed(cards, { ...(after && { after: encodeURIComponent(b64(after)) }) })
        : '<shreddit-feed><div id="empty-feed-content">nothing yet</div></shreddit-feed>') +
    `</shreddit-app></body></html>`
const page = html => res(200, html, 'text/html; charset=utf-8')

let reddit
// Each request, by what it is
const kindOf = (url, init) => {
    const { pathname } = new URL(url)
    if (pathname === '/api/me.json') return 'login'
    if (pathname === '/user/me.json') return 'json'
    const signedIn = init?.credentials === 'include'
    // A tab, not a post in the profile's own community (/user/NAME/comments/ID/…)
    if (pathname === `/user/${USER}/comments/`) return signedIn ? 'own:comments' : 'public:comments'
    if (pathname === `/user/${USER}/submitted/`) return signedIn ? 'own:submitted' : 'public:submitted'
    if (pathname.startsWith('/svc/shreddit/profiles/')) return signedIn ? 'own:batch' : 'public:batch'
    return signedIn ? 'own:item' : 'public:item'
}
const answerReddit = () =>
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url, init) => {
            const kind = kindOf(url, init)
            if (kind === 'login') return reddit.login()
            if (kind === 'json') return reddit.list()
            if (kind === 'own:comments') return reddit.ownComments(url)
            if (kind === 'own:submitted') return reddit.ownPosts(url)
            if (kind === 'own:batch') return reddit.ownBatch(url)
            // A post's address without its title gets no post (reddit.md, Item pages)
            if (kind === 'own:item') {
                return /\/comments\/\w+\/$/.test(new URL(url).pathname) ? page('<p>Sent on</p>') : reddit.ownItem(url)
            }
            if (kind === 'public:comments') return res(200, reddit.publicComments)
            if (kind === 'public:submitted') return res(200, reddit.publicPosts)
            return reddit.publicItem(url)
        }),
    )
const requests = () => globalThis.fetch.mock.calls.map(([url, init]) => kindOf(url, init))
const ownReads = () => requests().filter(kind => kind.startsWith('own:'))

// One check at time t, to its end: its work goes on after checkForChanges
// returns. A backoff a 429 started is ended, so the next check runs.
let now = T0
const checkAt = async t => {
    now = t
    vi.setSystemTime(t)
    const sync = __getSyncStorage()
    delete sync.last_check
    globalThis.fetch.mockClear()
    await checkForChanges()
    await vi.waitFor(() => expect(sync.last_check).toBeDefined(), { timeout: 5000, interval: 5 })
    const made = requests()
    delete __getLocalStorage().rate_limit_until
    return made
}
const nextCheck = (minutes = 1) => checkAt(now + minutes * MIN)

const local = () => __getLocalStorage()
const rest = () => local()[CAPABILITY_REST_KEY]?.own_json
const remembered = () => local()[LIST]
const state = () => local()[OWN_PAGES_KEY]
const logLines = async text => (await getDiagEntries()).map(entry => entry.m).filter(line => line.includes(text))

const OPTIONS = {
    interval: 1,
    removal_status: { track: true, notify: true },
    lock_status: { track: true, notify: true },
    collapse_status: { track: false },
}

// Reddit refusing the JSON: the login check and the list, each with its block page
const refuseJson = () => {
    reddit.login = blockPage
    reddit.list = blockPage
}
// A count of refused checks ready for the switch's test at t: 16 refused
// checks spanning 15 minutes, the last a minute before
const readyToTest = (t, extra = {}) =>
    (local()[OWN_LIST_REFUSALS_KEY] = { n: 16, since: t - 16 * MIN, why: '403', at: t - MIN, ...extra })
// Already on the pages since t, its rest running
const onPagesSince = (t, refusals = 1) => {
    local()[CAPABILITY_REST_KEY] = {
        own_json: { refusals, until: t + OWN_JSON_FIRST_REST_MS * 2 ** (refusals - 1), since: t },
    }
    local()[OWN_LIST_REFUSALS_KEY] = { n: 20, since: t - 20 * MIN, why: '403', at: t - MIN }
}

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    now = T0
    __resetStorage(
        {
            options: structuredClone(OPTIONS),
            user_subscriptions: {},
            other_subscriptions: {},
            ...structuredClone(getUserInit(USER)),
        },
        {
            last_logged_in_user: USER,
            [LIST]: { id: ID, items: [kept('t1_a')] },
            items_u_alice: {
                t1_a: { t: 'words', o: 1, c: Math.floor(CREATED / 1000), n: 0, r: 0, p: 't3_abc123', s: 'pics' },
            },
        },
    )
    fill([cookie('reddit_session', 'S1')])
    browserMock.cookies = cookiesApi
    globalThis.chrome.cookies = { getAll: (query, callback) => callback([]) }
    _resetLoggedInFetchState()
    await clearDiagLog()
    reddit = {
        login: () => json(200, { data: { name: USER } }),
        list: () => listing([mine('t1_a')]),
        ownComments: () => page(ownPage([ownComment('t1_a')])),
        ownPosts: () => page(ownPage([], { route: 'profile_posts' })),
        ownBatch: () => page('<faceplate-batch></faceplate-batch>'),
        ownItem: () => blockPage(),
        publicComments: thingIdEl('t1_a'),
        publicPosts: emptyStatePage('posts'),
        // An item's own page signed out, as the logged-out view verifies one it
        // doesn't list
        publicItem: () => blockPage(),
    }
    answerReddit()
})

afterEach(() => {
    vi.useRealTimers()
    delete browserMock.cookies
    delete globalThis.chrome.cookies
})

// --- Switching to the pages ---

describe('the switch to the pages', () => {
    it("reads the own comments page in the JSON's place once refusals span 15 minutes, and goes on there", async () => {
        refuseJson()
        readyToTest(T0)
        const made = await checkAt(T0)
        // The test's page, then the posts tab's, in place of the login check
        // and the list; the logged-out view's two as ever
        expect(made).toEqual(['own:comments', 'own:submitted', 'public:comments', 'public:submitted'])
        expect(rest()).toEqual({ refusals: 1, until: around(T0 + OWN_JSON_FIRST_REST_MS), since: around(T0) })
        expect(local()[OWN_PAGES_ON_KEY]).toEqual({ since: around(T0) })
        // The items were checked: the status line moves on, no warning
        expect(local()[OWN_ITEMS_CHECK_KEY]).toEqual({ user: USER, ok: around(T0) })
        expect(await logLines('so the checks go on through the profile pages')).toEqual([
            `[reveddit] own list: Reddit refused it for 16 checks over 15 min (403); its own comments page reads as u/${USER}, so the checks go on through the profile pages`,
        ])
    })

    it.each([
        ['four refused checks that span only 3 minutes', { n: 4, since: T0 - 4 * MIN, at: T0 - MIN }],
        ['refusals that span 15 minutes, but fewer than four checks', { n: 3, since: T0 - 20 * MIN, at: T0 - MIN }],
        ['refusals that span 14 minutes, the last 2 minutes ago', { n: 15, since: T0 - 16 * MIN, at: T0 - 2 * MIN }],
        ['refusals that span 15 minutes, the last 10 minutes ago', { n: 30, since: T0 - 40 * MIN, at: T0 - 10 * MIN }],
        [
            'a count from before this version, with no time for the last refusal',
            { n: 30, since: T0 - 40 * MIN, at: undefined },
        ],
    ])('waits with %s: the JSON is asked as before', async (_, count) => {
        refuseJson()
        readyToTest(T0, count)
        const made = await checkAt(T0)
        expect(made).toContain('json')
        expect(made.filter(kind => kind !== 'login' && kind !== 'json')).toEqual([])
        expect(rest()).toBeUndefined()
        expect(local()[OWN_PAGES_ON_KEY]).toBeUndefined()
    })

    it('tests at most every half hour, whatever the page said', async () => {
        refuseJson()
        reddit.ownComments = blockPage
        readyToTest(T0)
        expect(await checkAt(T0)).toEqual(['own:comments', 'own:comments'])
        expect(await logLines('so the checks stay as they are')).toEqual([
            '[reveddit] own list: Reddit refused it for 16 checks over 15 min (403), but its own comments page was refused (block page), so the checks stay as they are; asked again in 30 min',
        ])
        // The JSON's checks meanwhile, each counted
        for (let minute = 1; minute < 30; minute++) {
            expect(await checkAt(T0 + minute * MIN)).not.toContain('own:comments')
        }
        expect(local()[OWN_LIST_REFUSALS_KEY].n).toBe(16 + 29)
        reddit.ownComments = () => page(ownPage([ownComment('t1_a')]))
        expect(await checkAt(T0 + 30 * MIN)).toContain('own:comments')
        expect(rest()).toMatchObject({ refusals: 1 })
    })

    it.each([
        ["Reddit's block page in both cache modes", () => blockPage(), 'was refused (block page)'],
        ['a 403 that is no block page', () => res(403, '<html>forbidden</html>', 'text/html'), 'was refused (403)'],
        ['a 401', () => res(401, ''), 'was refused (401)'],
        ['a 404', () => res(404, ''), 'was refused (404)'],
        ['a 410', () => res(410, ''), 'was refused (410)'],
        [
            "a redirect to Reddit's login page",
            () => ({ ...page('<html>log in</html>'), redirected: true, url: 'https://www.reddit.com/login/?dest=x' }),
            'was refused (login wall)',
        ],
        [
            'a challenge the solve gets no further with',
            () =>
                page(
                    '<html><script>await(async e=>e+e)("abc")</script><form><input name="jsc_token" value="t"><input name="jsc_orig_r" value=""></form>js_challenge</html>',
                ),
            'was refused (challenge page)',
        ],
        ['an answer that is no page', () => json(200, { data: {} }), 'was refused (not HTML)'],
        [
            'a page with no cards and no mark for none',
            () => page('<html><body>a page</body></html>'),
            'was refused (unreadable)',
        ],
        ['a page read signed out', () => page(ownPage([ownComment('t1_a')], { signedIn: false })), 'reads signed out'],
        [
            'a page read as another account',
            () => page(ownPage([ownComment('t1_a')], { reader: 't2_bob1', name: 'bob' })),
            'reads as another account',
        ],
        ['a 503', () => res(503, ''), 'got no answer'],
        ['no answer: the network fails', () => Promise.reject(new TypeError('Failed to fetch')), 'got no answer'],
        ['a 429', () => res(429, ''), 'was rate limited'],
    ])('no switch after %s', async (_, answer, said) => {
        refuseJson()
        reddit.ownComments = answer
        readyToTest(T0)
        const made = await checkAt(T0)
        expect(made.filter(kind => kind !== 'own:comments')).toEqual([])
        expect(rest()).toBeUndefined()
        expect(local()[OWN_PAGES_ON_KEY]).toBeUndefined()
        expect(state().testAt).toEqual(around(T0))
        expect((await logLines('so the checks stay as they are'))[0]).toContain(`its own comments page ${said}`)
        // The check read none of the items
        expect((await getItemsCheckStatus()).itemsFailingSince).toBeGreaterThan(0)
    })

    it('another account reading the page: the checks go on as that account, and nothing is told under the name before', async () => {
        refuseJson()
        reddit.ownComments = () => page(ownPage([ownComment('t1_a')], { reader: 't2_bob1', name: 'bob' }))
        readyToTest(T0)
        await checkAt(T0)
        expect(local().last_logged_in_user).toBe('bob')
        expect(remembered()).toEqual({ id: ID, items: [kept('t1_a')] })
        expect(await logLines('the checks go on as u/bob')).toEqual([
            `[reveddit] own pages: read as u/bob, not u/${USER}; the checks go on as u/bob`,
        ])
    })

    it('starts afresh for the account it reads, and leaves what was kept of another', async () => {
        refuseJson()
        readyToTest(T0)
        const place = { url: 'https://www.reddit.com/svc/x', reader: 't2_bob1', below: 5, oldest: 1 }
        const mine = { ...place, reader: ID, instead: true }
        local()[OWN_PAGES_KEY] = {
            user: 'bob',
            comments: { at: T0 - MIN, more: place },
            submitted: { at: T0 - MIN },
            others: [{ user: USER, comments: { at: 0, more: mine }, submitted: { at: 0 }, postAt: 0, postLast: '' }],
        }
        expect(await checkAt(T0)).toContain('own:comments')
        expect(state()).toMatchObject({ user: USER, comments: { at: around(T0) }, others: [{ user: 'bob' }] })
        expect(state().comments).not.toHaveProperty('more')
        expect(state().others[0].comments.more).toEqual({ ...place, instead: true })
    })

    // An item's own page that said nothing for a day is asked for as seldom as
    // one that's gone, but not for what it said the last time on the pages
    it("counts items' own pages that say nothing anew", async () => {
        refuseJson()
        readyToTest(T0)
        const old = 't1_5'
        local()[LIST] = { id: ID, items: [kept('t1_a'), kept(old, { created_utc: at(600) / 1000 })] }
        local().items_u_alice = { t1_a: record('t1_a'), [old]: record(old, { r: 2, created: at(600) }) }
        const day = 24 * 60 * MIN
        const before = T0 - 5 * day
        local()[OWN_PAGES_KEY] = {
            user: USER,
            comments: { at: before },
            submitted: { at: before },
            itemAt: before,
            tried: { [old]: before },
            silent: { [old]: { since: before - 2 * day, fails: 40 } },
        }
        reddit.ownComments = () => page(ownPage([ownComment('t1_a')], { after: 't1_a' }))
        reddit.ownItem = () => res(503, '')
        const read = []
        for (let m = 0; m <= 21; m++) if ((await checkAt(T0 + m * MIN)).includes('own:item')) read.push(m)
        expect(read.slice(1)).toEqual([read[0] + 10, read[0] + 20].filter(m => m <= 21))
        expect(state().silent[old].fails).toBe(read.length)
    })

    it('needs the login cookie: without it, the JSON check says so, as before', async () => {
        refuseJson()
        fill([])
        readyToTest(T0)
        const made = await checkAt(T0)
        expect(made).toEqual([])
        expect(local().error_status).toBe('needs_user')
    })

    it('reads nothing more once a second account starts signing in, as every check does', async () => {
        refuseJson()
        readyToTest(T0)
        // The sign-in starts as the test's page comes back
        reddit.ownComments = () => {
            local()[VIEWER_CONNECT_KEY] = { started: Date.now(), mainUser: USER, main: [] }
            return page(ownPage([ownComment('t1_a')]))
        }
        globalThis.fetch.mockClear()
        await checkForChanges()
        await vi.waitFor(async () => expect(await logLines('checkForChanges: stopped, ')).toHaveLength(1), 5000)
        expect(requests()).toEqual(['own:comments'])
    })
})

// --- On the pages ---

// Reddit still refusing the JSON while on the pages, with JSON's own 403, as
// one try of it gets
const refuseJsonOnce = () => {
    reddit.login = () => json(403, { message: 'Forbidden', error: 403 })
    reddit.list = () => json(403, { message: 'Forbidden', error: 403 })
}

// The own pages' reads in a check
const ownOf = made => made.filter(kind => kind.startsWith('own:'))
const publicOf = made => made.filter(kind => kind.startsWith('public:'))

describe('on the pages: how often the list is refreshed (decision 5)', () => {
    // Checks a minute apart from T0, each one's own page reads
    const run = async (minutes, step = 1) => {
        const made = []
        for (let m = 0; m <= minutes; m += step) made.push(await checkAt(T0 + m * MIN))
        return made
    }

    it('reads the two first pages every 5 minutes by default, and checks the items at every check', async () => {
        onPagesSince(T0)
        const made = await run(10)
        expect(made.map(ownOf)).toEqual(
            [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2].map(n => (n ? ['own:comments', 'own:submitted'] : [])),
        )
        // The logged-out view reads the profile at every check, as before
        for (const check of made) expect(publicOf(check)).toEqual(['public:comments', 'public:submitted'])
        // and never the JSON while the rest runs
        expect(made.flat()).not.toContain('json')
        expect(made.flat()).not.toContain('login')
        expect(local()[OWN_ITEMS_CHECK_KEY]).toEqual({ user: USER, ok: around(T0 + 10 * MIN) })
    })

    it('takes a check a few seconds early for the 5 minutes, as checks start up to 10 seconds late', async () => {
        onPagesSince(T0, 5)
        // The refresh's check started 8 seconds late; the later ones on the minute
        await checkAt(T0 + 8000)
        const refreshed = []
        for (let m = 1; m <= 10; m++) if (ownOf(await checkAt(T0 + m * MIN)).length) refreshed.push(m)
        expect(refreshed).toEqual([5, 10])
    })

    it('reads them at every check with the choice on, kept in this browser', async () => {
        local().own_pages_every_check = true
        onPagesSince(T0)
        const made = await run(6)
        for (const check of made) expect(ownOf(check)).toEqual(['own:comments', 'own:submitted'])
    })

    it('takes no choice from an option of that name in the synced options, where a draft before kept it', async () => {
        __getSyncStorage().options.own_pages_every_check = true
        onPagesSince(T0)
        const made = await run(5)
        expect(made.map(ownOf).map(reads => reads.length)).toEqual([2, 0, 0, 0, 0, 2])
    })

    it.each([
        [5, false],
        [5, true],
        [10, false],
        [10, true],
    ])('at checks %s minutes apart, reads them at every check either way (choice on: %s)', async (interval, on) => {
        __getSyncStorage().options.interval = interval
        local().own_pages_every_check = on
        // A rest of 4 hours, so no try of the JSON comes meanwhile
        onPagesSince(T0, 5)
        const made = await run(3 * interval, interval)
        for (const check of made) expect(ownOf(check)).toEqual(['own:comments', 'own:submitted'])
    })

    // Review 2's M5: of the two first pages, the one read longer ago, the
    // comments tab on a tie, is read, and the other's read goes to what waits
    it('with the option on, one first page gives way to an older post due its own page, and both are read after', async () => {
        local().own_pages_every_check = true
        onPagesSince(T0)
        // Ids grow with time, as Reddit's do: the older post's is smaller
        const old = 't3_b1'
        const days = Math.floor((T0 - 3 * 86400 * 1000) / 1000)
        const recent = Math.floor((T0 - 60 * MIN) / 1000)
        local()[LIST] = {
            id: ID,
            items: [
                kept('t3_z9', { created_utc: recent, permalink: '/r/pics/comments/z9/a_title/' }),
                kept('t1_a'),
                kept(old, { created_utc: days, permalink: `/r/pics/comments/b1/a_title/` }),
            ],
        }
        local().items_u_alice[old] = { t: 'A post', o: 1, c: days, n: 0, r: 0, s: 'pics' }
        local().items_u_alice.t3_z9 = { t: 'A post', o: 1, c: recent, n: 0, r: 0, s: 'pics' }
        reddit.ownPosts = () =>
            page(
                ownPage([ownPost('t3_z9', { created: T0 - 60 * MIN }), ownPost(old, { created: days * 1000 })], {
                    route: 'profile_posts',
                }),
            )
        reddit.ownItem = () =>
            page(
                `<html><body><shreddit-post id="${old}" author="${USER}" post-title="A post"></shreddit-post></body></html>`,
            )
        const made = await run(2)
        expect(made.map(ownOf)).toEqual([
            ['own:comments', 'own:item'],
            ['own:comments', 'own:submitted'],
            ['own:comments', 'own:submitted'],
        ])
    })
})

describe('on the pages: refreshes that fail', () => {
    beforeEach(refuseJsonOnce)

    // Both tabs failing
    const refuseTabs = answer => {
        reddit.ownComments = answer
        reddit.ownPosts = answer
    }

    it('cost nothing while the last good one serves, and checks read nothing once it has served 10 minutes', async () => {
        onPagesSince(T0)
        await checkAt(T0)
        refuseTabs(blockPage)
        for (let m = 1; m <= 9; m++) await checkAt(T0 + m * MIN)
        // The items were still checked through minute 9
        expect(local()[OWN_ITEMS_CHECK_KEY]).toEqual({ user: USER, ok: around(T0 + 9 * MIN) })
        await checkAt(T0 + 11 * MIN)
        expect(local()[OWN_ITEMS_CHECK_KEY]).toEqual({
            user: USER,
            ok: around(T0 + 9 * MIN),
            failing: around(T0 + 11 * MIN),
        })
        // The status line: the ⚠, the time of the last check that read them
        const line = formatDiagStatus(
            { lastCheck: __getSyncStorage().last_check, ...(await getItemsCheckStatus()) },
            T0 + 11 * MIN,
        )
        expect(line.warning).toBe(true)
        expect(line.text).toMatch(/^last check /)
        // Five failed checks in a row bring the failed checks' warning, as ever
        for (let m = 12; m <= 15; m++) await checkAt(T0 + m * MIN)
        expect(local().error_status).toBe('checks_failing')
    })

    it('are told once in the saved log as they start, when their reason changes, and when a read comes back', async () => {
        onPagesSince(T0)
        await checkAt(T0)
        refuseTabs(blockPage)
        for (let m = 5; m <= 7; m++) await checkAt(T0 + m * MIN)
        refuseTabs(() => res(404, ''))
        for (let m = 8; m <= 9; m++) await checkAt(T0 + m * MIN)
        reddit.ownComments = () => page(ownPage([ownComment('t1_a')]))
        reddit.ownPosts = () => page(ownPage([], { route: 'profile_posts' }))
        // Each tab's warning is up after its fifth failed read, at minute 9, so
        // each is asked again 5 minutes on, not at every check (the owner, 12-19)
        for (let m = 10; m <= 13; m++) expect(ownOf(await checkAt(T0 + m * MIN))).toEqual([])
        expect(ownOf(await checkAt(T0 + 14 * MIN))).toEqual(['own:comments', 'own:submitted'])
        const lines = (await logLines('own pages')).filter(line => /own pages( refused|: read again)/.test(line))
        expect(lines).toEqual([
            '[reveddit] own pages refused (block page); failed checks in a row: 1',
            '[reveddit] own pages refused (404); failed checks in a row: 4',
            '[reveddit] own pages: read again after 5 failed checks in a row',
        ])
    })

    it('a 429 on a page stops the check and starts the wait every read of Reddit takes', async () => {
        onPagesSince(T0)
        reddit.ownComments = () => res(429, '')
        const made = await checkAt(T0)
        expect(made).toEqual(['own:comments'])
        expect(local().error_status).toBe('rate_limited')
    })
})

// The owner, 12-19: one tab that keeps failing doesn't stop every check. The
// other kind goes on being checked, and so do this kind's items already on the
// list, but its new ones aren't picked up, which a plain warning says.
describe('on the pages: one tab that keeps failing', () => {
    beforeEach(refuseJsonOnce)

    const COMMENTS_WARNING = 'own_comments_tab_failing'
    const POSTS_WARNING = 'own_posts_tab_failing'
    // A post of the person's, on the list and on their posts tab
    const withPost = () => {
        const created = Math.floor(CREATED / 1000)
        local()[LIST].items.push(kept('t3_p1', { created_utc: created - 60, permalink: '/r/pics/comments/p1/a_post/' }))
        local().items_u_alice.t3_p1 = { t: 'A post', o: 1, c: created - 60, n: 0, r: 0, s: 'pics' }
        reddit.ownPosts = () =>
            page(ownPage([ownPost('t3_p1', { created: CREATED - 60 * 1000 })], { route: 'profile_posts' }))
        reddit.publicPosts = thingIdEl('t3_p1')
    }

    it('checks the other kind, and the items already on the list, past 10 minutes, and its warning names the kind after 5 failed reads', async () => {
        withPost()
        onPagesSince(T0)
        await checkAt(T0)
        reddit.ownComments = blockPage
        // A new post on the tab that works joins the list
        reddit.ownPosts = () =>
            page(
                ownPage(
                    [ownPost('t3_p2', { created: T0 + 4 * MIN }), ownPost('t3_p1', { created: CREATED - 60 * 1000 })],
                    { route: 'profile_posts' },
                ),
            )
        reddit.publicPosts = thingIdEl('t3_p2') + thingIdEl('t3_p1')
        const warnings = []
        const asked = []
        for (let m = 1; m <= 15; m++) {
            if ((await checkAt(T0 + m * MIN)).includes('own:comments')) asked.push(m)
            warnings.push(local().error_status)
        }
        // Every check read the items, the status line moving on
        expect(local()[OWN_ITEMS_CHECK_KEY]).toEqual({ user: USER, ok: around(T0 + 15 * MIN) })
        expect(remembered().items.map(item => item.name)).toEqual(['t3_p2', 't1_a', 't3_p1'])
        // The comments tab is asked from its refresh at minute 5, then at each
        // check while it fails, and its fifth failed read in a row, at minute
        // 9, brings its warning, which stays; from then it's asked every 5
        // minutes, not at every check (the owner, 12-19)
        expect(warnings.indexOf(COMMENTS_WARNING)).toBe(8)
        expect(warnings.slice(8).every(w => w === COMMENTS_WARNING)).toBe(true)
        expect(asked).toEqual([5, 6, 7, 8, 9, 14])
        // No failed checks counted: the JSON isn't tried early, nor the failed checks' warning raised
        expect(state().failed).toBe(0)
        expect(local().check_consecutive_failures).toBeUndefined()
        // The tab comes back: the warning goes with the pass of the check that
        // asks it again, at minute 19
        reddit.ownComments = () => page(ownPage([ownComment('t1_a')]))
        expect(await checkAt(T0 + 16 * MIN)).not.toContain('own:comments')
        expect(local().error_status).toBe(COMMENTS_WARNING)
        expect(await checkAt(T0 + 19 * MIN)).toContain('own:comments')
        expect(local().error_status).toBeUndefined()
        expect(local().own_comments_tab_failures).toBeUndefined()
        expect(await logLines('own pages: the comments tab')).toEqual([
            '[reveddit] own pages: the comments tab failed (block page); failed reads of it in a row: 1',
            '[reveddit] own pages: the comments tab failed (block page); failed reads of it in a row: 5',
            '[reveddit] own pages: the comments tab read again after 6 failed reads in a row',
        ])
    })

    it("a posts tab that keeps failing: its own warning, and a comment's removal is still told", async () => {
        withPost()
        onPagesSince(T0, 5)
        await checkAt(T0)
        reddit.ownPosts = () => res(404, '')
        for (let m = 1; m <= 9; m++) await checkAt(T0 + m * MIN)
        expect(local().error_status).toBe(POSTS_WARNING)
        // A comment moderators removed, its count nearly done: gone signed
        // out, its own page its thread without it, and still on its author's
        // tab, which the next refresh reads
        local().items_u_alice.t1_a.r = 9
        reddit.publicComments = emptyStatePage('comments')
        reddit.publicItem = () => res(200, commentsPage('', 't1_a'))
        await checkAt(T0 + 10 * MIN)
        expect(Object.keys(__getSyncStorage().removed_u_alice)).toEqual(['t1_a'])
    })

    it("is kept by a pass after the view's own warning, with a second account checking too", async () => {
        local().own_posts_tab_failures = 5
        expect(await lookupWarningToKeep(USER)).toBe(POSTS_WARNING)
        // The second account checked the items last
        local().viewer_account = { name: 'bob', token: 'ab'.repeat(16), cookies: [], connectedAt: 1 }
        viewerCheckedLast.set(USER, true)
        try {
            expect(await lookupWarningToKeep(USER)).toBe(POSTS_WARNING)
            local().viewer_thread_consecutive_failures = { token: 'ab'.repeat(16), failures: 5 }
            expect(await lookupWarningToKeep(USER)).toBe('viewer_verify_unavailable')
            local().own_posts_tab_failures = 4
            delete local().viewer_thread_consecutive_failures
            expect(await lookupWarningToKeep(USER)).toBeNull()
        } finally {
            viewerCheckedLast.delete(USER)
        }
    })

    it('ends its count as the list goes back to the JSON', async () => {
        onPagesSince(T0)
        await checkAt(T0)
        reddit.ownComments = blockPage
        for (let m = 1; m <= 9; m++) await checkAt(T0 + m * MIN)
        expect(local().error_status).toBe(COMMENTS_WARNING)
        // The rest runs out and the JSON answers
        reddit.list = () => listing([mine('t1_a')])
        reddit.login = () => json(200, { data: { name: USER } })
        await checkAt(T0 + 16 * MIN)
        expect(rest()).toBeUndefined()
        expect(local().own_comments_tab_failures).toBeUndefined()
        expect(local().error_status).toBeUndefined()
    })

    it("in the switch's test, a comments page that fails still means no switch, whatever the posts tab says", async () => {
        refuseJson()
        readyToTest(T0)
        reddit.ownComments = blockPage
        const made = await checkAt(T0)
        expect(made).toEqual(['own:comments', 'own:comments'])
        expect(rest()).toBeUndefined()
        expect(local().own_comments_tab_failures).toBeUndefined()
    })
})

describe('back to the JSON', () => {
    beforeEach(() => {
        reddit.login = blockPage
        reddit.list = () => json(403, { message: 'Forbidden', error: 403 })
    })

    it('tries it once each rest runs out, 15 minutes after the switch, then 30, then 60, in place of a page', async () => {
        onPagesSince(T0)
        const tried = []
        for (let m = 0; m <= 106; m++) {
            const made = await checkAt(T0 + m * MIN)
            if (made.includes('json')) tried.push(m)
            // Never more than two reads with the login in a check, the try counted
            expect(made.filter(kind => kind === 'json' || kind.startsWith('own:')).length).toBeLessThanOrEqual(2)
            expect(made).not.toContain('login')
        }
        expect(tried).toEqual([15, 45, 105])
        expect(rest()).toMatchObject({ refusals: 4 })
        expect(await logLines('own_json refused')).toEqual([
            expect.stringMatching(/own_json refused \(403\): resting 30 min, refusal 2 in a row since /),
            expect.stringMatching(/own_json refused \(403\): resting 1 h, refusal 3 in a row since /),
            expect.stringMatching(/own_json refused \(403\): resting 2 h, refusal 4 in a row since /),
        ])
    }, 30000)

    it('a good answer ends the rest, and the same check goes on with the JSON list as before', async () => {
        onPagesSince(T0)
        await checkAt(T0)
        reddit.list = () => listing([mine('t1_a'), mine('t1_b', { created_utc: Math.floor(T0 / 1000) })])
        reddit.publicComments = thingIdEl('t1_a') + thingIdEl('t1_b')
        const made = await checkAt(T0 + 15 * MIN)
        expect(made).toEqual(['json', 'public:comments', 'public:submitted'])
        expect(rest()).toBeUndefined()
        expect(local()[OWN_LIST_REFUSALS_KEY]).toBeUndefined()
        expect(local()[OWN_PAGES_ON_KEY]).toBeUndefined()
        expect(remembered().items.map(item => item.name)).toEqual(['t1_b', 't1_a'])
        expect(local()[OWN_ITEMS_CHECK_KEY]).toEqual({ user: USER, ok: around(T0 + 15 * MIN) })
        expect(await logLines('own_json works again')).toEqual([
            expect.stringMatching(/own_json works again, after 1 refusals since /),
        ])
        // The next check asks as it did before the switch
        reddit.login = () => json(200, { data: { name: USER } })
        expect(await nextCheck()).toEqual(['login', 'json', 'public:comments', 'public:submitted'])
    })

    it("a good answer to a check made as before ends the rest too, as with the remote option 'off'", async () => {
        onPagesSince(T0)
        local()[NEWS_CACHE_KEY] = {
            feed: { messages: [], options: { mechanisms: { ownListPages: 'off' } } },
            lastFetched: Date.now(),
        }
        reddit.login = () => json(200, { data: { name: USER } })
        reddit.list = () => listing([mine('t1_a')])
        await checkAt(T0 + MIN)
        expect(rest()).toBeUndefined()
        expect(local()[OWN_LIST_REFUSALS_KEY]).toBeUndefined()
        // Back to 'auto': the JSON, the rest being over
        delete local()[NEWS_CACHE_KEY]
        expect(ownOf(await checkAt(T0 + 2 * MIN))).toEqual([])
    })

    it('a good try ends the rest even where the count of refusals was lost', async () => {
        onPagesSince(T0)
        delete local()[OWN_LIST_REFUSALS_KEY]
        reddit.list = () => listing([mine('t1_a')])
        await checkAt(T0 + 15 * MIN)
        expect(rest()).toBeUndefined()
        reddit.login = () => json(200, { data: { name: USER } })
        expect(ownOf(await checkAt(T0 + 16 * MIN))).toEqual([])
    })

    it("a try that gets another account's list takes nothing from it, and tries again in half an hour", async () => {
        onPagesSince(T0)
        reddit.list = () => listing([mine('t1_x', { author: 'bob', author_fullname: 't2_bob1' })])
        const made = await checkAt(T0 + 15 * MIN)
        expect(made).toContain('json')
        expect(rest()).toEqual({ refusals: 1, until: around(T0 + 45 * MIN), since: T0 })
        expect(local()[OWN_PAGES_ON_KEY]).toBeDefined()
        expect(remembered().items.map(item => item.name)).toEqual(['t1_a'])
    })

    it('an answer that says nothing is tried again after half an hour, with no refusal added', async () => {
        onPagesSince(T0)
        reddit.list = () => res(503, '')
        await checkAt(T0 + 15 * MIN)
        expect(rest()).toEqual({ refusals: 1, until: around(T0 + 45 * MIN), since: T0 })
        expect(local()[OWN_LIST_REFUSALS_KEY].n).toBe(20)
    })

    // Half an hour apart it's due at every check: what waits for its turn would
    // get none (rule_backup_reads_take_turns.test.js)
    it('but not at two checks in a row while a page can be read', async () => {
        __getSyncStorage().options.interval = 30
        onPagesSince(T0)
        reddit.list = () => res(503, '')
        const triedFrom = async (from, to) => {
            const tried = []
            for (let m = from; m <= to; m += 30) if ((await checkAt(T0 + m * MIN)).includes('json')) tried.push(m)
            return tried
        }
        expect(await triedFrom(30, 210)).toEqual([30, 90, 150, 210])
        reddit.ownComments = blockPage
        reddit.ownPosts = blockPage
        expect(await triedFrom(240, 390)).toEqual([270, 300, 330, 360, 390])
    })

    // The challenge a page's reader answers with a second request
    const CHALLENGE =
        '<html><script>await(async e=>e+e)("abc")</script><form><input name="jsc_token" value="t">' +
        '<input name="jsc_orig_r" value=""></form>js_challenge</html>'
    const solved = url => page(url.includes('js_challenge') ? ownPage([ownComment('t1_a')]) : CHALLENGE)
    // Blocked at every other request: each read's first
    let blocked = false
    const blockedFirst = () => ((blocked = !blocked) ? blockPage() : page(ownPage([ownComment('t1_a')])))
    it.each([
        ['none more for one Reddit blocks', { ownPosts: blockPage }, ['own:comments', 'own:submitted']],
        ['nor to answer a challenge', { ownPosts: () => page(CHALLENGE) }, ['own:comments', 'own:submitted']],
        [
            'no page where the first one took two',
            { ownComments: solved, ownPosts: solved },
            ['own:submitted', 'own:submitted'],
        ],
        ['nor the one whose challenge would take two', { ownComments: solved }, ['own:submitted']],
        ['nor where Reddit blocked it first', { ownComments: blockedFirst }, ['own:comments', 'own:comments']],
    ])('the page read in place of a try takes one request, as that does: %s', async (_name, answers, made) => {
        __getSyncStorage().options.interval = 30
        onPagesSince(T0)
        reddit.list = () => res(503, '')
        Object.assign(reddit, answers)
        expect(await checkAt(T0 + 30 * MIN)).toContain('json')
        const next = await nextCheck(30)
        expect(next.filter(kind => !kind.startsWith('public:'))).toEqual(made)
    })

    // Its answer says to wait half an hour
    it('but a check after one that tried it, no try due yet, reads both tabs as ever, though Reddit blocks one', async () => {
        __getSyncStorage().options.interval = 15
        onPagesSince(T0)
        reddit.list = () => res(503, '')
        expect(await checkAt(T0 + 30 * MIN)).toContain('json')
        reddit.ownComments = blockPage
        expect(ownOf(await nextCheck(15))).toEqual(['own:comments', 'own:comments', 'own:submitted'])
    })

    it('after five checks in a row whose pages failed, tries it early, at most every half hour', async () => {
        onPagesSince(T0, 5)
        await checkAt(T0)
        reddit.ownComments = blockPage
        reddit.ownPosts = blockPage
        const tried = []
        for (let m = 5; m <= 50; m++) if ((await checkAt(T0 + m * MIN)).includes('json')) tried.push(m)
        // Failed checks at minutes 5 to 9, so a try at 10 and 40; the rest
        // of 4 hours runs meanwhile
        expect(tried).toEqual([10, 40])
        expect(rest()).toMatchObject({ refusals: 5 })
        expect(await logLines('tried early')).toEqual([
            '[reveddit] own list: the profile pages failed 5 checks in a row or more, so the JSON was tried early: refused (403)',
            '[reveddit] own list: the profile pages failed 5 checks in a row or more, so the JSON was tried early: refused (403)',
        ])
    })
})

describe('the remote option ownListPages and its dev key', () => {
    const remote = value =>
        (local()[NEWS_CACHE_KEY] = {
            feed: { messages: [], options: { mechanisms: { ownListPages: value } } },
            lastFetched: Date.now(),
        })

    it("'off' sends a check back to the JSON though a rest runs, and never tests", async () => {
        onPagesSince(T0)
        local()[OWN_PAGES_ON_KEY] = { since: T0 }
        remote('off')
        refuseJson()
        const made = await checkAt(T0 + MIN)
        expect(made).toContain('json')
        expect(ownOf(made)).toEqual([])
        expect(local()[OWN_PAGES_ON_KEY]).toBeUndefined()
        // Nor is a switch tested, however long the refusals
        readyToTest(T0 + 2 * MIN)
        delete local()[CAPABILITY_REST_KEY]
        expect(ownOf(await checkAt(T0 + 2 * MIN))).toEqual([])
    })

    it("'on' reads the pages with no refusal counted, and never asks the JSON", async () => {
        remote('on')
        const made = await checkAt(T0)
        expect(made).toEqual(['own:comments', 'own:submitted', 'public:comments', 'public:submitted'])
        expect(rest()).toBeUndefined()
        expect(local()[OWN_PAGES_ON_KEY]).toEqual({ since: around(T0) })
        for (let m = 1; m <= 20; m++) expect(await checkAt(T0 + m * MIN)).not.toContain('json')
    })

    it('the dev key wins over the remote option, either way', async () => {
        remote('on')
        local()[DEV_OWN_LIST_PAGES_KEY] = 'off'
        expect(ownOf(await checkAt(T0))).toEqual([])
        remote('off')
        local()[DEV_OWN_LIST_PAGES_KEY] = 'on'
        expect(ownOf(await checkAt(T0 + MIN))).toEqual(['own:comments', 'own:submitted'])
        // Anything else leaves it to the remote option
        local()[DEV_OWN_LIST_PAGES_KEY] = 'yes'
        expect(ownOf(await checkAt(T0 + 2 * MIN))).toEqual([])
    })
})

// --- The person's items, checked from the pages ---

// A record of an item as monitoring keeps it (items_u_alice), its removal
// counted r times
const record = (name, { r = 0, t = 'words', created = CREATED } = {}) => ({
    t,
    o: 1,
    c: Math.floor(created / 1000),
    n: 0,
    r,
    ...(name.startsWith('t1_') && { p: 't3_abc123' }),
    s: 'pics',
})
const changes = () => (__getSyncStorage().changes_u_alice || []).map(change => [change.i, change.g])
const REMOVED = 1
const LOCKED = 3
const UNLOCKED = 4
// Ids grow with time, as Reddit's do
const at = minutes => T0 - minutes * MIN

describe('removals found from the pages', () => {
    beforeEach(() => {
        refuseJsonOnce()
        // A rest of 4 hours: no try of the JSON comes in these runs
        onPagesSince(T0, 5)
    })

    it('a comment moderators removed, which its author still sees on their tab, is told once after its count, with one read of its own page', async () => {
        local()[LIST] = { id: ID, items: [kept('t1_b', { created_utc: at(30) / 1000 }), kept('t1_a')] }
        local().items_u_alice = { t1_a: record('t1_a'), t1_b: record('t1_b', { created: at(30) }) }
        reddit.ownComments = () => page(ownPage([ownComment('t1_b', { created: at(30) }), ownComment('t1_a')]))
        // The logged-out view no longer lists t1_b, and its own page signed out
        // is its thread without it
        reddit.publicComments = thingIdEl('t1_a')
        reddit.publicItem = () => res(200, commentsPage('', 't1_b'))
        // Its own page as its author sees it: theirs, live to them
        reddit.ownItem = () =>
            page(
                `<html><body><shreddit-comment-tree thingId="t1_b"><shreddit-comment thingId="t1_b" author="${USER}">` +
                    `<div slot="comment">Words</div></shreddit-comment></shreddit-comment-tree></body></html>`,
            )
        const reads = []
        for (let m = 0; m <= 6; m++) reads.push(ownOf(await checkAt(T0 + m * MIN)))
        expect(Object.keys(__getSyncStorage().removed_u_alice)).toEqual(['t1_b'])
        expect(changes()).toEqual([['t1_b', REMOVED]])
        // One read of its own page, in the check after the count began
        expect(reads.flat().filter(kind => kind === 'own:item')).toEqual(['own:item'])
        expect(reads[1]).toEqual(['own:item'])
    })

    // What a notification says (monitoring.ts noticeOf), and the rule of
    // 07c2721 for posts and comments more than two days old, hold for what
    // the pages find as for what the JSON did: a change is told once a check
    // has seen the item live, and the first look's only counts on the badge
    describe('told as any removal is', () => {
        const OLD = T0 - 3 * 24 * 60 * MIN
        const told = () => (local().notification_log || []).map(({ title, message }) => ({ title, message }))
        const unseen = name => __getSyncStorage().removed_u_alice[name]?.u
        // t1_b's card on the person's own tab, live to them; the logged-out
        // view no longer lists it, and its own page signed out is its thread
        // without it
        const removedForOthers = created => {
            reddit.ownComments = () => page(ownPage([ownComment('t1_b', { created }), ownComment('t1_a')]))
            reddit.publicComments = thingIdEl('t1_a')
            reddit.publicItem = () => res(200, commentsPage('', 't1_b'))
            reddit.ownItem = () =>
                page(
                    `<html><body><shreddit-comment-tree thingId="t1_b"><shreddit-comment thingId="t1_b" author="${USER}">` +
                        `<div slot="comment">Words</div></shreddit-comment></shreddit-comment-tree></body></html>`,
                )
        }

        it.each([
            ['a recent comment', at(30)],
            ['a comment more than two days old that a check saw live', OLD],
        ])('%s: its removal is told in the sentence of any other, under the product name', async (_, created) => {
            local()[LIST] = { id: ID, items: [kept('t1_b', { created_utc: created / 1000 }), kept('t1_a')] }
            local().items_u_alice = { t1_a: record('t1_a'), t1_b: record('t1_b', { created }) }
            // Seen live by the checks before
            __getSyncStorage().approved_u_alice = {
                t1_a: { c: Math.floor(CREATED / 1000), u: false, p: 't3_abc123' },
                t1_b: { c: Math.floor(created / 1000), u: false, p: 't3_abc123' },
            }
            removedForOthers(created)
            for (let m = 0; m <= 6; m++) await checkAt(T0 + m * MIN)
            expect(changes()).toEqual([['t1_b', REMOVED]])
            expect(told()).toEqual([{ title: 'reveddit real-time', message: 'Your comment in r/pics was removed.' }])
        })

        it('a comment more than two days old, first read from the tab already removed: only counted on the badge', async () => {
            local()[LIST] = { id: ID, items: [kept('t1_a')] }
            removedForOthers(OLD)
            await checkAt(T0)
            expect(Object.keys(__getSyncStorage().removed_u_alice)).toEqual(['t1_b'])
            expect(unseen('t1_b')).toBe(true)
            expect(told()).toEqual([])
        })
    })

    it('a comment its author deleted, gone from their tab, is never told and leaves the list', async () => {
        local()[LIST] = {
            id: ID,
            items: [
                kept('t1_c', { created_utc: at(20) / 1000 }),
                kept('t1_b', { created_utc: at(30) / 1000 }),
                kept('t1_a'),
            ],
        }
        local().items_u_alice = {
            t1_a: record('t1_a'),
            t1_b: record('t1_b', { created: at(30) }),
            t1_c: record('t1_c', { created: at(20) }),
        }
        // t1_b is gone from the tab, between two it shows, and from the logged-out view
        reddit.ownComments = () => page(ownPage([ownComment('t1_c', { created: at(20) }), ownComment('t1_a')]))
        reddit.publicComments = thingIdEl('t1_c') + thingIdEl('t1_a')
        for (let m = 0; m <= 6; m++) await checkAt(T0 + m * MIN)
        expect(remembered().items.map(item => item.name)).toEqual(['t1_c', 't1_a'])
        expect(__getSyncStorage().removed_u_alice).toEqual({})
        expect(local().items_u_alice.t1_b.r).toBe(0)
        expect(ownReads()).toEqual([])
    })

    it('an older comment deleted while its removal was being counted: its own page says so once, and it is never told', async () => {
        // Older, so its id is smaller than t1_a's, as Reddit's ids grow with time
        const old = 't1_5'
        local()[LIST] = { id: ID, items: [kept('t1_a'), kept(old, { created_utc: at(600) / 1000 })] }
        local().items_u_alice = { t1_a: record('t1_a'), [old]: record(old, { r: 2, created: at(600) }) }
        // The tab's first page ends before it
        reddit.ownComments = () => page(ownPage([ownComment('t1_a')], { after: 't1_a' }))
        // Its own page shows it deleted
        reddit.ownItem = () =>
            page(
                `<html><body><shreddit-comment-tree thingId="${old}"><shreddit-comment thingId="${old}" author="[deleted]" is-comment-deleted>` +
                    `</shreddit-comment></shreddit-comment-tree></body></html>`,
            )
        await checkAt(T0)
        await checkAt(T0 + MIN)
        for (let m = 2; m <= 8; m++) await checkAt(T0 + m * MIN)
        expect(remembered().items.map(item => item.name)).toEqual(['t1_a'])
        expect(__getSyncStorage().removed_u_alice).toEqual({})
        // Nothing in its record changed while it was out
        expect(local().items_u_alice[old].r).toBe(2)
        expect(await logLines('is gone from what its author sees')).toEqual([
            `[reveddit] own pages: ${old} is gone from what its author sees, so it's left off the list until the JSON is back`,
        ])
    })

    // An item's own page in the frame of who reads it, which names a reader by
    // the account's id alone, as every thread saved signed in does, or by name too
    const readBy = (html, options) =>
        page(html.replace('<html><body>', ownPage([], options).split('<shreddit-feed>')[0]))
    const BY_ID = { name: '' }
    const OTHERS = {
        'another account': { reader: 't2_bob1', name: 'bob' },
        'another account, named by its id alone': { reader: 't2_bob1', ...BY_ID },
        'no one': { signedIn: false },
    }
    // An older comment past the first page, its removal being counted, on a list
    // that knows the account's id, or not yet
    const old = 't1_5'
    const counted = ({ id } = { id: ID }) => {
        local()[LIST] = { ...(id && { id }), items: [kept('t1_a'), kept(old, { created_utc: at(600) / 1000 })] }
        local().items_u_alice = { t1_a: record('t1_a'), [old]: record(old, { r: 1, created: at(600) }) }
        reddit.ownComments = () => page(ownPage([ownComment('t1_a')], { after: 't1_a' }))
        reddit.publicItem = () => res(200, commentsPage('', old))
    }
    // Its thread without it then says nothing of its author's deleting it
    it.each(Object.keys(OTHERS).flatMap(who => [ID, undefined].map(id => [who, id])))(
        'an older comment whose own page is read by %s, the list knowing the account as %s: it stays there, and its removal is told',
        async (who, id) => {
            counted({ id })
            reddit.ownItem = () => readBy(commentsPage('', old), OTHERS[who])
            await checkAt(T0)
            expect(remembered().items.map(item => item.name)).toEqual(['t1_a', old])
            // Theirs again: its own page shows it to them
            reddit.ownItem = () => readBy(commentsPage(commentEl(old, USER), old), BY_ID)
            for (let m = 1; m <= 14; m++) await checkAt(T0 + m * MIN)
            expect(changes()).toEqual([[old, REMOVED]])
        },
    )

    it.each([
        ['name', {}],
        ['id alone', BY_ID],
    ])(
        'an older comment gone from its own page as its author, named by %s, reads it leaves the list, untold',
        async (_, options) => {
            counted()
            reddit.ownItem = () => readBy(commentsPage('', old), options)
            for (let m = 0; m <= 14; m++) await checkAt(T0 + m * MIN)
            expect(remembered().items.map(item => item.name)).toEqual(['t1_a'])
            expect(changes()).toEqual([])
        },
    )

    it.each([...Object.entries(OTHERS), ['its author', BY_ID]])(
        "an older post whose own page has a banner and names no author, as a save of a removed one does, read by %s: only its author's reading takes it off the list",
        async (who, options) => {
            const days = Math.floor((T0 - 3 * 86400 * 1000) / 1000)
            const post = kept('t3_5', { created_utc: days, permalink: '/r/pics/comments/5/a_title/' })
            local()[LIST] = { id: ID, items: [kept('t1_a'), post] }
            reddit.ownPosts = () => page(ownPage([ownPost('t3_a')], { route: 'profile_posts', after: 't3_a' }))
            const itsPage = postElement('t3_5', {
                author: '[deleted]',
                postTitle: 'A post',
                banner: 'Sorry, this post has been removed by the moderators of r/pics.',
            })
            reddit.ownItem = () => readBy(`<html><body>${itsPage}</body></html>`, options)
            const asked = []
            for (let m = 0; m <= 3; m++) asked.push(...ownOf(await checkAt(T0 + m * MIN)))
            expect(asked.filter(kind => kind === 'own:item')).toHaveLength(1)
            const names = remembered().items.map(item => item.name)
            expect(names.includes('t3_5')).toBe(who !== 'its author')
        },
    )

    // The page that sends a browser on from an old link names its reader too
    const sentOnBy = (title, options) =>
        page(
            sentOn(`/r/pics/comments/5/${title}/`).replace(
                /<html>.*?<shreddit-app[^>]*>/,
                ownPage([], options).split('<shreddit-feed>')[0],
            ),
        )
    // One check with a post of three days ago on the list, by the link it had
    const checkOldLink = async readPage => {
        const post = { created_utc: T0 / 1000 - 3 * 86400, permalink: '/r/pics/comments/5/a_title/' }
        local()[LIST] = { id: ID, items: [kept('t1_a'), kept('t3_5', post)] }
        reddit.ownPosts = () => page(ownPage([ownPost('t3_a')], { route: 'profile_posts', after: 't3_a' }))
        const asked = []
        reddit.ownItem = url => {
            asked.push(/\/comments\/5\/(\w+)\/$/.exec(new URL(url).pathname)[1])
            return readPage(asked.at(-1))
        }
        await checkAt(T0)
        return { asked, post: remembered().items.find(item => item.name === 't3_5') }
    }
    it.each([...Object.entries(OTHERS), ['its author', BY_ID]])(
        "an older post whose old link leads to another title, where its page names no author, read by %s: only its author's reading takes it off the list",
        async (who, options) => {
            const itsPage = postElement('t3_5', {
                author: '[deleted]',
                postTitle: 'A post',
                banner: 'Sorry, this post has been removed by the moderators of r/pics.',
            })
            const { asked, post } = await checkOldLink(title =>
                title === 'a_title'
                    ? sentOnBy('another_title', options)
                    : readBy(`<html><body>${itsPage}</body></html>`, options),
            )
            expect(asked).toEqual(['a_title', 'another_title'])
            expect(!!post).toBe(who !== 'its author')
            expect(post?.is_robot_indexable).toBeUndefined()
        },
    )
    it.each(
        [...Object.entries(OTHERS), ['its author', BY_ID]].flatMap(([who, options]) =>
            ['removed_by_moderator', 'removed_by_reddit'].map(title => [title, who, options]),
        ),
    )(
        'an older post whose old link leads to the stand-in %s, read by %s: removed, with one request',
        async (title, _, options) => {
            const { asked, post } = await checkOldLink(() => sentOnBy(title, options))
            expect(asked).toEqual(['a_title'])
            expect(post).toMatchObject({ is_robot_indexable: false })
        },
    )

    it('an item being counted whose own page reads nothing is left out, its count as it was, and read again 10 minutes on', async () => {
        // Older, so its id is smaller than t1_a's, as Reddit's ids grow with time
        const old = 't1_5'
        local()[LIST] = { id: ID, items: [kept('t1_a'), kept(old, { created_utc: at(600) / 1000 })] }
        local().items_u_alice = { t1_a: record('t1_a'), [old]: record(old, { r: 2, created: at(600) }) }
        reddit.ownComments = () => page(ownPage([ownComment('t1_a')], { after: 't1_a' }))
        reddit.ownItem = () => res(503, '')
        const read = []
        for (let m = 0; m <= 12; m++) if ((await checkAt(T0 + m * MIN)).includes('own:item')) read.push(m)
        // Not every check: one Reddit won't let through would cost a read each.
        // The first check reads it in the posts tab's place, which waits a
        // check (review 2's M5).
        expect(read).toEqual([0, 10])
        expect(local().items_u_alice[old].r).toBe(2)
        expect(remembered().items.map(item => item.name)).toEqual(['t1_a', old])
        expect(__getSyncStorage().removed_u_alice).toEqual({})
    })

    it('an item being counted that no own page has shown since is never recorded, though the logged-out view says removed', async () => {
        // Older, so its id is smaller than t1_a's
        const old = 't1_5'
        local()[LIST] = { id: ID, items: [kept('t1_a'), kept(old, { created_utc: at(600) / 1000 })] }
        local().items_u_alice = { t1_a: record('t1_a'), [old]: record(old, { r: 9, created: at(600) }) }
        reddit.ownComments = () => page(ownPage([ownComment('t1_a')], { after: 't1_a' }))
        // Signed out it reads removed, its thread without it, as its author's deletion looks too
        reddit.publicItem = () => res(200, commentsPage('', old))
        // and its own page as its author sees it can't be read
        reddit.ownItem = () => res(503, '')
        for (let m = 0; m <= 3; m++) await checkAt(T0 + m * MIN)
        expect(__getSyncStorage().removed_u_alice).toEqual({})
        expect(local().items_u_alice[old].r).toBe(9)
    })

    it('an item with no stored record joins the check only when an own page has just shown it, else the ones after, with a record', async () => {
        const norecord = 't1_3'
        local()[LIST] = { id: ID, items: [kept('t1_a'), kept(norecord, { created_utc: at(600) / 1000 })] }
        // Not on the tab's first page, and removed as the logged-out view reads
        // it: its first missing check would record a removal at once
        reddit.ownComments = () => page(ownPage([ownComment('t1_a')], { after: 't1_a' }))
        reddit.publicItem = () => res(200, commentsPage('', norecord))
        await checkAt(T0)
        expect(local().items_u_alice[norecord]).toMatchObject({ t: '', r: 0 })
        for (let m = 1; m <= 3; m++) await checkAt(T0 + m * MIN)
        // Counted as any item with a record is, and no own page has shown it since
        expect(local().items_u_alice[norecord].r).toBe(1)
        expect(__getSyncStorage().removed_u_alice).toEqual({})
    })

    it("a post whose card on the author's own tab carries Reddit's removal mark reads removed", async () => {
        local()[LIST] = { id: ID, items: [kept('t1_a')] }
        reddit.ownPosts = () =>
            page(ownPage([ownPost('t3_z9', { created: at(10), removed: true })], { route: 'profile_posts' }))
        reddit.publicPosts = thingIdEl('t3_z9')
        await checkAt(T0)
        expect(remembered().items.find(item => item.name === 't3_z9')).toMatchObject({ is_robot_indexable: false })
        expect(local().items_u_alice.t3_z9).toBeDefined()
    })

    it("keeps an item's words from its stored record, not the card's, when a change rebuilds the record", async () => {
        local()[LIST] = { id: ID, items: [kept('t1_b', { created_utc: at(30) / 1000 }), kept('t1_a')] }
        local().items_u_alice = {
            t1_a: record('t1_a'),
            t1_b: record('t1_b', { r: 9, t: 'what they wrote, **bold**', created: at(30) }),
        }
        reddit.ownComments = () =>
            page(ownPage([ownComment('t1_b', { created: at(30), text: 'a picture' }), ownComment('t1_a')]))
        reddit.publicComments = thingIdEl('t1_a')
        reddit.publicItem = () => res(200, commentsPage('', 't1_b'))
        await checkAt(T0)
        expect(Object.keys(__getSyncStorage().removed_u_alice)).toEqual(['t1_b'])
        expect(local().items_u_alice.t1_b.t).toBe('what they wrote, **bold**')
    })

    it('with no list kept, fills it from the tabs a batch at a time, and an item deleted before is never checked', async () => {
        delete local()[LIST]
        // A record of an item deleted long ago, which no tab shows
        local().items_u_alice = { t1_0gone: record('t1_0gone', { created: at(900) }) }
        reddit.ownComments = () => page(ownPage([ownComment('t1_c', { created: at(10) })], { after: 't1_c' }))
        const batches = [[ownComment('t1_b', { created: at(20) })], [ownComment('t1_a', { created: at(30) })]]
        let asked = 0
        reddit.ownBatch = () => {
            const cards = batches[asked++] || []
            return page(
                `<faceplate-batch>${cards.join('')}` +
                    (asked < batches.length
                        ? `<faceplate-partial slot="load-after" src="/svc/x?after=${encodeURIComponent(b64(asked === 1 ? 't1_b' : 't1_a'))}"></faceplate-partial>`
                        : '') +
                    '</faceplate-batch>',
            )
        }
        reddit.publicComments = thingIdEl('t1_c') + thingIdEl('t1_b') + thingIdEl('t1_a')
        const reads = []
        for (let m = 0; m <= 3; m++) reads.push(ownOf(await checkAt(T0 + m * MIN)))
        expect(reads).toEqual([['own:comments', 'own:submitted'], ['own:batch'], ['own:batch'], []])
        // Each marked as the logged-out view lists it (review 5's N1)
        expect(remembered()).toEqual({
            id: ID,
            items: ['t1_c', 't1_b', 't1_a'].map((name, i) => ({
                name,
                created_utc: Math.floor(at(10 * (i + 1)) / 1000),
                permalink: `/r/pics/comments/abc123/a_title/${name.slice(3)}/`,
                fromPage: true,
                listedOut: true,
            })),
        })
        expect(__getSyncStorage().removed_u_alice).toEqual({})
    })
})

describe('older batches and older posts', () => {
    beforeEach(() => {
        refuseJsonOnce()
        onPagesSince(T0, 5)
    })

    it('reads the next batch when no item already known shows, past a pinned post that shows first', async () => {
        // A pinned post, known and older, and a new one past it
        local()[LIST] = {
            id: ID,
            items: [
                kept('t1_a'),
                kept('t3_b1', { created_utc: at(900) / 1000, permalink: '/r/pics/comments/b1/a_title/' }),
            ],
        }
        reddit.ownPosts = () =>
            page(
                ownPage(
                    [
                        ownPost('t3_b1', { created: at(900), attributes: 'stickied' }),
                        ownPost('t3_z9', { created: at(5) }),
                    ],
                    { route: 'profile_posts', after: 't3_z9' },
                ),
            )
        await checkAt(T0)
        expect(ownOf(await checkAt(T0 + MIN))).toEqual(['own:batch'])
    })

    it("reads no batch for items older than the list's newest 100", async () => {
        const newest = Array.from({ length: 100 }, (_, i) => `t1_${(5000 - i).toString(36)}`)
        local()[LIST] = {
            id: ID,
            items: newest.map((name, i) => kept(name, { created_utc: Math.floor(at(10 + i) / 1000) })),
        }
        reddit.ownComments = () =>
            page(
                ownPage(
                    newest.slice(0, 8).map((name, i) => ownComment(name, { created: at(10 + i) })),
                    { after: newest[7] },
                ),
            )
        // Three posts on the posts tab, none known, older than all 100
        reddit.ownPosts = () =>
            page(
                ownPage(
                    ['t3_c3', 't3_c2', 't3_c1'].map((name, i) => ownPost(name, { created: at(1000 + i) })),
                    { route: 'profile_posts', after: 't3_c1' },
                ),
            )
        reddit.publicComments = newest.map(name => thingIdEl(name)).join('')
        await checkAt(T0)
        expect(ownOf(await checkAt(T0 + MIN))).toEqual([])
    })

    it("reads an older post's own page in the author's own profile community as the author, not as its moderator", async () => {
        const days = Math.floor((T0 - 3 * 86400 * 1000) / 1000)
        local()[LIST] = {
            id: ID,
            items: [
                kept('t1_a'),
                kept('t3_b1', {
                    created_utc: days,
                    permalink: `/r/u_${USER}/comments/b1/a_title/`,
                    is_robot_indexable: false,
                }),
            ],
        }
        // On the posts tab, as it is
        reddit.ownPosts = () =>
            page(
                ownPage([ownPost('t3_b1', { created: days * 1000, subreddit: `u_${USER}` })], {
                    route: 'profile_posts',
                }),
            )
        // As the profile's owner, the page shows moderator tools, and the post live
        reddit.ownItem = () =>
            page(
                `<html><body><div mod-mode></div><shreddit-post id="t3_b1" author="${USER}" post-title="A post"></shreddit-post></body></html>`,
            )
        // The first check reads the comments tab, and gives the posts tab's
        // read to the older post's own page (review 2's M5)
        expect(ownOf(await checkAt(T0))).toEqual(['own:comments', 'own:item'])
        expect(remembered().items.find(item => item.name === 't3_b1')).not.toHaveProperty('is_robot_indexable')
        // The posts tab the check after, its card with no mark, keeps it so
        expect(ownOf(await checkAt(T0 + MIN))).toEqual(['own:submitted'])
        expect(remembered().items.find(item => item.name === 't3_b1')).not.toHaveProperty('is_robot_indexable')
    })

    it("takes an older post's own page that tells its author it awaits approval for a removal, and one that's gone off the list", async () => {
        const days = Math.floor((T0 - 3 * 86400 * 1000) / 1000)
        const older = (name, permalink) => kept(name, { created_utc: days, permalink })
        local()[LIST] = {
            id: ID,
            items: [
                kept('t1_a'),
                older('t3_b2', '/r/pics/comments/b2/a_title/'),
                older('t3_b1', '/r/pics/comments/b1/a_title/'),
            ],
        }
        // t3_b1, deleted, goes from the tab as its own page goes
        let deleted = false
        reddit.ownPosts = () =>
            page(
                ownPage(
                    [
                        ownPost('t3_b2', { created: days * 1000 }),
                        ...(deleted ? [] : [ownPost('t3_b1', { created: days * 1000 })]),
                    ],
                    { route: 'profile_posts' },
                ),
            )
        reddit.ownItem = url =>
            url.includes('/b2/')
                ? page(
                      `<html><body><shreddit-post id="t3_b2" author="${USER}" post-title="A post">` +
                          '<div slot="post-removed-banner"><span>Post is awaiting moderator approval.</span></div></shreddit-post></body></html>',
                  )
                : ((deleted = true), res(404, ''))
        // One an hour, each in turn
        await checkAt(T0)
        await checkAt(T0 + MIN)
        // Its card, with no mark, doesn't take back what its own page said
        expect(remembered().items.find(item => item.name === 't3_b2')).toMatchObject({ is_robot_indexable: false })
        expect(ownOf(await checkAt(T0 + 2 * MIN))).toEqual([])
        // An hour on: the next, once a refresh has had its reads
        const later = [...ownOf(await checkAt(T0 + 62 * MIN)), ...ownOf(await checkAt(T0 + 63 * MIN))]
        expect(later.filter(kind => kind === 'own:item')).toEqual(['own:item'])
        expect(remembered().items.map(item => item.name)).not.toContain('t3_b1')
    })

    // As where an older post's link has changed since, and a fetch isn't sent on
    it("goes on to where Reddit sends a browser from an older post's link, but not in the place of a try of the JSON", async () => {
        const days = Math.floor((T0 - 3 * 86400 * 1000) / 1000)
        const older = (id, n) =>
            kept(id, { created_utc: days - n, permalink: `/r/pics/comments/${id.slice(3)}/a_title/` })
        local()[LIST] = { id: ID, items: [kept('t1_a'), older('t3_b2', 0), older('t3_b1', 1)] }
        reddit.ownPosts = () =>
            page(
                ownPage(
                    ['t3_b2', 't3_b1'].map((id, n) => ownPost(id, { created: (days - n) * 1000 })),
                    { route: 'profile_posts' },
                ),
            )
        const asked = []
        reddit.ownItem = url => {
            const [, id, title] = /\/comments\/(\w+)\/(\w+)\/$/.exec(new URL(url).pathname)
            asked.push(`${id}/${title}`)
            if (title === 'a_title') return page(sentOn(`/r/pics/comments/${id}/another_title/`))
            return page(
                `<html><body><shreddit-post id="t3_${id}" author="${USER}" post-title="Another title">` +
                    '<div slot="post-removed-banner"><span>Post is awaiting moderator approval.</span></div></shreddit-post></body></html>',
            )
        }
        await checkAt(T0)
        expect(asked).toEqual(['b2/a_title', 'b2/another_title'])
        expect(remembered().items.find(item => item.name === 't3_b2')).toMatchObject({ is_robot_indexable: false })
        // Where a try is due and waits, one request, as the try would take
        __getSyncStorage().options.interval = 30
        onPagesSince(T0)
        reddit.list = () => res(503, '')
        asked.length = 0
        expect(await checkAt(T0 + 60 * MIN)).toContain('json')
        const made = await nextCheck(30)
        expect(made.filter(kind => !kind.startsWith('public:'))).toEqual(['own:comments', 'own:item'])
        expect(asked).toEqual(['b1/a_title'])
    })

    it('tells a collapsed comment found before, a lock still unconfirmed holding nothing back', async () => {
        __getSyncStorage().options.collapse_status = { track: true, notify: true }
        local()[LIST] = { id: ID, items: [kept('t1_b', { created_utc: at(30) / 1000 }), kept('t1_a')] }
        local().items_u_alice = { t1_a: record('t1_a'), t1_b: record('t1_b', { created: at(30) }) }
        local().collapse_checks = {
            user: USER,
            next: null,
            asked: false,
            reads: {},
            found: { t1_a: T0 - MIN },
            misses: 0,
            restsUntil: 0,
            loaded: 0,
        }
        // t1_b's card shows a lock the JSON never gave
        reddit.ownComments = () =>
            page(ownPage([ownComment('t1_b', { created: at(30), locked: true }), ownComment('t1_a')]))
        reddit.publicComments = thingIdEl('t1_b') + thingIdEl('t1_a')
        await checkAt(T0)
        expect(Object.keys(__getSyncStorage().collapsed_u_alice || {})).toEqual(['t1_a'])
    })
})

describe('lock alerts on the pages (decision 6)', () => {
    beforeEach(() => {
        refuseJsonOnce()
        onPagesSince(T0, 5)
    })

    it("tells no lock nor unlock, and counts none, whatever the cards show; a card's lock is kept on the list", async () => {
        local()[LIST] = {
            id: ID,
            items: [kept('t1_b', { created_utc: at(30) / 1000 }), kept('t1_a', { locked: true })],
        }
        local().items_u_alice = { t1_a: record('t1_a'), t1_b: record('t1_b', { created: at(30) }) }
        __getSyncStorage().locked_u_alice = { t1_a: { c: Math.floor(CREATED / 1000), u: false } }
        // The last good JSON said t1_a is locked; its card shows no lock. t1_b's card shows one.
        reddit.ownComments = () =>
            page(ownPage([ownComment('t1_b', { created: at(30), locked: true }), ownComment('t1_a')]))
        reddit.publicComments = thingIdEl('t1_b') + thingIdEl('t1_a')
        for (let m = 0; m <= 130; m += 5) await checkAt(T0 + m * MIN)
        expect(changes()).toEqual([])
        expect(__getSyncStorage().locked_u_alice).toEqual({ t1_a: { c: Math.floor(CREATED / 1000), u: false } })
        expect(__getSyncStorage().unlocked_u_alice).toEqual({})
        expect(local().items_u_alice.t1_a.ln ?? 0).toBe(0)
        expect(local().items_u_alice.t1_b.lr ?? 0).toBe(0)
        expect(remembered().items).toEqual([
            expect.objectContaining({ name: 't1_b', locked: true }),
            expect.objectContaining({ name: 't1_a', locked: true }),
        ])
    }, 30000)

    it('takes the lock as the last good JSON gave it to the logged-out view, for what it reads of each item', async () => {
        local()[LIST] = { id: ID, items: [kept('t1_a', { locked: true })] }
        reddit.ownComments = () => page(ownPage([ownComment('t1_a')]))
        await checkAt(T0)
        // The lookup carried it: the collapse check's live set leaves out locked items, and so would a lock alert
        expect(changes().filter(([, type]) => type === LOCKED || type === UNLOCKED)).toEqual([])
        expect(remembered().items[0]).toMatchObject({ locked: true })
    })
})

describe('the status line, and every check that read none of the items (⚠ last check)', () => {
    const statusAt = async t => {
        const line = formatDiagStatus({ lastCheck: __getSyncStorage().last_check, ...(await getItemsCheckStatus()) }, t)
        return line.warning ? `⚠ ${line.text}` : line.text
    }
    const time = ms => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

    it('an empty list after one with items is no news, and the line keeps the last check that read them', async () => {
        local()[OWN_ITEMS_CHECK_KEY] = { user: USER, ok: T0 - 2 * 3600 * 1000 }
        reddit.list = () => listing([])
        await checkAt(T0)
        expect(local()[OWN_ITEMS_CHECK_KEY]).toEqual({ user: USER, ok: T0 - 2 * 3600 * 1000, failing: around(T0) })
        expect(await statusAt(T0)).toBe(`⚠ last check ${time(T0 - 2 * 3600 * 1000)}`)
        // No warning or alert of its own
        expect(local().error_status).toBeUndefined()
        expect(local().check_consecutive_failures).toBeUndefined()
    })

    it('an empty list under the remembered name, the login check unanswered, says so too', async () => {
        local()[OWN_ITEMS_CHECK_KEY] = { user: USER, ok: T0 - 3600 * 1000 }
        reddit.login = blockPage
        reddit.list = () => listing([])
        await checkAt(T0)
        expect(local()[OWN_ITEMS_CHECK_KEY]).toMatchObject({ ok: T0 - 3600 * 1000, failing: around(T0) })
    })

    it('a check that finds nobody signed in says so for the account last checked', async () => {
        local()[OWN_ITEMS_CHECK_KEY] = { user: USER, ok: T0 - 3600 * 1000 }
        reddit.login = () => json(200, {})
        await checkAt(T0)
        expect(local()[OWN_ITEMS_CHECK_KEY]).toMatchObject({ ok: T0 - 3600 * 1000, failing: around(T0) })
        expect(local().error_status).toBe('needs_user')
    })

    it('a check on the pages that read the items moves the line on, and one that read none says so', async () => {
        refuseJsonOnce()
        onPagesSince(T0, 5)
        await checkAt(T0)
        expect(await statusAt(T0)).toBe(`last check ${time(T0)}`)
        reddit.ownComments = () => page(ownPage([ownComment('t1_a')], { signedIn: false }))
        await checkAt(T0 + 5 * MIN)
        expect(await statusAt(T0 + 5 * MIN)).toBe(`⚠ last check ${time(T0)}`)
    })
})

describe('who reads the pages', () => {
    beforeEach(() => {
        refuseJsonOnce()
        onPagesSince(T0, 5)
    })

    it('read signed out: the "logged in" warning at once, as the login check naming nobody gives it, and nothing checked', async () => {
        reddit.ownComments = () => page(ownPage([ownComment('t1_a')], { signedIn: false }))
        const made = await checkAt(T0)
        expect(made).toEqual(['own:comments'])
        expect(local().error_status).toBe('needs_user')
        expect(local().reddit_login_seen).toMatchObject({ signedIn: false })
    })

    it('read as another account: nothing told or dropped for the person, and the next check reads that account’s own pages', async () => {
        local().items_u_alice = { t1_a: record('t1_a', { r: 9 }) }
        reddit.ownComments = url => page(ownPage([ownComment('t1_a')], { reader: 't2_bob1', name: 'bob' }))
        reddit.publicComments = ''
        await checkAt(T0)
        expect(__getSyncStorage().removed_u_alice).toEqual({})
        expect(remembered()).toEqual({ id: ID, items: [kept('t1_a')] })
        expect(local().last_logged_in_user).toBe('bob')
        expect(await logLines('own pages')).toEqual(
            expect.arrayContaining([
                '[reveddit] own pages: read as u/bob, not u/alice; the checks go on as u/bob',
                '[reveddit] own pages refused (another account); failed checks in a row: 1',
            ]),
        )
        // The next check: bob's own tabs
        reddit.ownItem = () => page(ownPage([], { reader: 't2_bob1', name: 'bob' }))
        globalThis.fetch.mockClear()
        await checkAt(T0 + MIN)
        const asked = globalThis.fetch.mock.calls.map(([url]) => new URL(url).pathname)
        expect(asked.slice(0, 2)).toEqual(['/user/bob/comments/', '/user/bob/submitted/'])
    })

    // Chrome's copy of the extension in a private window shares its storage, and
    // reads with that window's login
    it("a check in a private window reads as its account, whose name isn't kept", async () => {
        chrome.extension = { inIncognitoContext: true }
        const read = reddit.ownComments
        reddit.ownComments = () => page(ownPage([ownComment('t1_a')], { reader: 't2_bob1', name: 'bob' }))
        await checkAt(T0)
        expect(JSON.stringify([local(), __getSyncStorage()])).not.toContain('bob')
        expect(local().last_logged_in_user).toBe('alice')
        delete chrome.extension
        reddit.ownComments = read
        expect(ownOf(await checkAt(T0 + 5 * MIN))).toContain('own:comments')
        expect(state()).toMatchObject({ user: USER, comments: { at: around(T0 + 5 * MIN) } })
    })

    it('a check in a Firefox whose windows are all private keeps that account’s name, as any Firefox does', async () => {
        vi.stubGlobal('__BUILT_FOR__', 'firefox')
        chrome.extension = { ...ALL_PRIVATE }
        try {
            reddit.ownComments = () => page(ownPage([ownComment('t1_a')], { reader: 't2_bob1', name: 'bob' }))
            await checkAt(T0)
            expect(local().last_logged_in_user).toBe('bob')
        } finally {
            delete chrome.extension
        }
    })

    // A batch doesn't name its reader, as a first page does
    it('a batch in place of a first page read as another account: the next check asks the first page who it is', async () => {
        const reader = { reader: 't2_bob1', name: 'bob' }
        const url = `https://www.reddit.com/svc/shreddit/profiles/profile_comments-more-posts/new/?after=${b64('t1_b')}`
        const place = { url, reader: ID, below: parseInt('b', 36), oldest: T0 / 1000, instead: true }
        local()[OWN_PAGES_KEY] = {
            user: USER,
            comments: { at: T0 - 5 * MIN, more: place },
            submitted: { at: T0 },
            seen: {},
        }
        reddit.ownBatch = () => page(profileBatch([ownComment('t1_a', { reader: reader.reader })]))
        reddit.ownComments = () => page(ownPage([ownComment('t1_a', { reader: reader.reader })], reader))
        expect(ownOf(await checkAt(T0))).toEqual(['own:batch'])
        expect(state().comments.more).toMatchObject(place)
        expect(ownOf(await checkAt(T0 + MIN))).toEqual(['own:comments'])
        expect(local().last_logged_in_user).toBe('bob')
    })

    // The first Reddit page after a switch of accounts says who it is
    // (background.ts notePageLogin), so the pages needn't show it first
    it('read as another account whose name is stored already: that account’s own pages at once, and the person’s left as they were', async () => {
        local().items_u_alice = { t1_a: record('t1_a', { r: 9 }) }
        local().last_logged_in_user = 'bob'
        reddit.ownItem = () => page(ownPage([], { reader: 't2_bob1', name: 'bob' }))
        reddit.publicItem = () => res(200, emptyStatePage('comments'))
        await checkAt(T0)
        const asked = globalThis.fetch.mock.calls.map(([url]) => new URL(url).pathname)
        expect(asked.slice(0, 2)).toEqual(['/user/bob/comments/', '/user/bob/submitted/'])
        expect(asked.join()).not.toContain('alice')
        expect(local()[OWN_ITEMS_CHECK_KEY]).toEqual({ user: 'bob', ok: around(T0) })
        expect(state().user).toBe('bob')
        expect(remembered()).toEqual({ id: ID, items: [kept('t1_a')] })
        expect(local().items_u_alice.t1_a.r).toBe(9)
        expect(__getSyncStorage()).toMatchObject({ removed_u_alice: {}, removed_u_bob: {} })
    })

    it('read signed in as the person: the archive’s checks read with the login, as a login check finding them would say', async () => {
        await checkAt(T0)
        expect(local().reddit_login_seen).toMatchObject({ signedIn: true })
    })
})

describe('requests on the pages', () => {
    it('never more than two reads with the login a check, nor four with the profile pages, over two hours of pages, refusals and a removal', async () => {
        refuseJsonOnce()
        readyToTest(T0)
        local()[LIST] = { id: ID, items: [kept('t1_b', { created_utc: at(30) / 1000 }), kept('t1_a')] }
        local().items_u_alice = { t1_a: record('t1_a'), t1_b: record('t1_b', { created: at(30) }) }
        reddit.ownComments = () => page(ownPage([ownComment('t1_b', { created: at(30) }), ownComment('t1_a')]))
        reddit.ownItem = () => res(503, '')
        reddit.publicComments = thingIdEl('t1_a')
        for (let m = 0; m <= 120; m++) {
            // A refusal that isn't the block page, which every read with the
            // login asks once more in the other cache mode (logged-in-fetch.ts)
            if (m === 40) reddit.ownComments = () => res(403, '<html>forbidden</html>', 'text/html')
            if (m === 60)
                reddit.ownComments = () => page(ownPage([ownComment('t1_b', { created: at(30) }), ownComment('t1_a')]))
            const made = await checkAt(T0 + m * MIN)
            const signedIn = made.filter(kind => kind === 'json' || kind === 'login' || kind.startsWith('own:'))
            expect(signedIn.length).toBeLessThanOrEqual(2)
            // With the logged-out view's two profile pages; its older pages and
            // items' own pages come on top, as before (the plan's table)
            expect(
                signedIn.length + made.filter(kind => /^public:(comments|submitted)$/.test(kind)).length,
            ).toBeLessThanOrEqual(4)
            // Never the JSON and both first pages in one check
            expect(made.includes('json') && made.includes('own:comments') && made.includes('own:submitted')).toBe(false)
        }
        expect(rest()).toBeDefined()
    }, 30000)
})

// --- What review 2 found (json-backup-build/REVIEW-2.md), fix round 3 ---

describe("review 2's mediums", () => {
    beforeEach(() => {
        refuseJsonOnce()
        // A rest of 4 hours: no try of the JSON comes in these runs
        onPagesSince(T0, 5)
    })
    const APPROVED = 2
    // A post's own page, as its author sees it live
    const livePost = id =>
        res(
            200,
            `<html><body><shreddit-post id="${id}" author="${USER}" post-title="A post"></shreddit-post></body></html>`,
        )
    const listed = name => remembered().items.find(item => item.name === name)

    // M1: a mark read from a card is the card's to take back
    describe("a removal mark read from a post's card (M1)", () => {
        it('goes once a later card of the post, with its menu, shows none, and the approval is told', async () => {
            const post = 't3_p1'
            local()[LIST] = { id: ID, items: [kept('t1_a')] }
            // Held as it's posted, approved 10 minutes later
            const approvedAt = T0 + 10 * MIN
            reddit.ownPosts = () =>
                page(
                    ownPage([ownPost(post, { created: at(2), removed: Date.now() < approvedAt })], {
                        route: 'profile_posts',
                    }),
                )
            reddit.publicPosts = thingIdEl(post)
            reddit.publicItem = () => livePost(post)
            for (let m = 0; m <= 9; m++) await checkAt(T0 + m * MIN)
            expect(listed(post)).toMatchObject({ is_robot_indexable: false, cardMark: true })
            expect(changes()).toEqual([[post, REMOVED]])
            // The refresh at minute 10 reads its card with no mark
            for (let m = 10; m <= 12; m++) await checkAt(T0 + m * MIN)
            expect(listed(post)).not.toHaveProperty('is_robot_indexable')
            expect(listed(post)).not.toHaveProperty('cardMark')
            expect(changes()).toEqual([
                [post, REMOVED],
                [post, APPROVED],
            ])
            expect(__getSyncStorage().removed_u_alice).not.toHaveProperty(post)
        })

        // Told by another computer while this one was counting, and approved since:
        // up to 5 minutes pass before this one reads the card again, and the
        // hour's read of a post has gone to another
        it('told reapproved by another computer first: its count here starts over, and no removal is told', async () => {
            const post = 't3_p1'
            const created = at(30)
            const inList = { c: Math.floor(created / 1000), u: true }
            const sync = __getSyncStorage()
            const tell = g => sync.changes_u_alice.push({ i: post, o: Math.floor(Date.now() / 1000), g, n: null })
            local().items_u_alice[post] = { t: 'A post', o: 1, c: inList.c, n: 0, r: 4, s: 'pics' }
            local()[OWN_PAGES_KEY] = { user: USER, comments: {}, submitted: {}, seen: {}, postAt: T0 }
            let removed = true
            reddit.ownPosts = () => page(ownPage([ownPost(post, { created, removed })], { route: 'profile_posts' }))
            reddit.publicPosts = thingIdEl(post)
            reddit.publicItem = () => livePost(post)
            reddit.ownItem = () => livePost(post)
            sync.removed_u_alice[post] = inList
            tell(REMOVED)
            await checkAt(T0)
            removed = false
            delete sync.removed_u_alice[post]
            sync.approved_u_alice[post] = inList
            tell(APPROVED)
            for (const m of [3, 4, 5, 6]) await checkAt(T0 + m * MIN)
            expect(listed(post)).not.toHaveProperty('is_robot_indexable')
            expect(changes()).toEqual([
                [post, REMOVED],
                [post, APPROVED],
            ])
        })

        it('stays where a later card has no menu, so says nothing of a removal', async () => {
            const post = 't3_p1'
            local()[LIST] = { id: ID, items: [kept('t1_a')] }
            let menu = true
            reddit.ownPosts = () =>
                page(
                    ownPage(
                        [
                            menu
                                ? ownPost(post, { created: at(2), removed: true })
                                : ownPost(post, { created: at(2), menu: undefined }),
                        ],
                        { route: 'profile_posts' },
                    ),
                )
            reddit.publicPosts = thingIdEl(post)
            await checkAt(T0)
            menu = false
            await checkAt(T0 + 5 * MIN)
            expect(listed(post)).toMatchObject({ is_robot_indexable: false, cardMark: true })
            expect(changes()).toEqual([[post, REMOVED]])
        })

        it("at checks 5 minutes apart, isn't counted on to a removal once the next card shows none", async () => {
            __getSyncStorage().options.interval = 5
            const post = 't3_p2'
            const created = Math.floor(at(30) / 1000)
            local()[LIST] = {
                id: ID,
                items: [kept(post, { created_utc: created, permalink: '/r/pics/comments/p2/a_title/' }), kept('t1_a')],
            }
            local().items_u_alice = {
                t1_a: record('t1_a'),
                [post]: { t: 'A post of theirs', o: 1, c: created, n: 0, r: 0, s: 'pics' },
            }
            // The mark at the first refresh alone
            let check = 0
            reddit.ownPosts = () =>
                page(ownPage([ownPost(post, { created: at(30), removed: check === 0 })], { route: 'profile_posts' }))
            reddit.publicPosts = thingIdEl(post)
            reddit.publicItem = () => livePost(post)
            for (check = 0; check <= 4; check++) await checkAt(T0 + check * 5 * MIN)
            expect(changes()).toEqual([])
            expect(__getSyncStorage().removed_u_alice).not.toHaveProperty(post)
            expect(local().items_u_alice[post].r).toBe(0)
        })

        it("keeps a removal the JSON gave, though the post's card, with its menu, shows no mark", async () => {
            const post = 't3_n1'
            const created = Math.floor(at(600) / 1000)
            const marks = { removed_by_category: 'moderator', is_robot_indexable: false }
            local()[LIST] = {
                id: ID,
                items: [
                    kept('t1_a'),
                    kept(post, { created_utc: created, permalink: '/r/pics/comments/n1/a_title/', ...marks }),
                ],
            }
            reddit.ownPosts = () =>
                page(ownPage([ownPost(post, { created: created * 1000 })], { route: 'profile_posts' }))
            await checkAt(T0)
            await checkAt(T0 + MIN)
            expect(listed(post)).toMatchObject(marks)
            expect(listed(post)).not.toHaveProperty('cardMark')
        })
    })

    // M2: a first page's end is no news until a read 5 minutes later agrees
    describe('a first page that ends its tab while the list remembers older items of its kind (M2)', () => {
        // An NSFW post whose removal was recorded while the JSON answered (a: 1)
        const post = 't3_n1'
        const created = Math.floor(at(600) / 1000)
        const marks = { over_18: true, removed_by_category: 'moderator', is_robot_indexable: false }
        const card = () => ownPost(post, { created: created * 1000, subreddit: 'nsfwsub', attributes: 'nsfw' })
        beforeEach(() => {
            local()[LIST] = {
                id: ID,
                items: [
                    kept('t1_a'),
                    kept(post, { created_utc: created, permalink: '/r/nsfwsub/comments/n1/a_title/', ...marks }),
                ],
            }
            local().items_u_alice = {
                t1_a: record('t1_a'),
                [post]: { t: 'A post of theirs', o: created + 60, c: created, n: 0, r: 0, s: 'nsfwsub' },
            }
            __getSyncStorage().removed_u_alice = { [post]: { c: created, u: false, a: 1 } }
            reddit.publicPosts = emptyStatePage('posts')
        })

        it('read empty once, takes nothing off the list, and a recorded removal stays', async () => {
            let refresh = 0
            reddit.ownPosts = () => page(ownPage(++refresh === 1 ? [] : [card()], { route: 'profile_posts' }))
            for (let m = 0; m <= 15; m++) {
                await checkAt(T0 + m * MIN)
                expect(listed(post)).toMatchObject(marks)
            }
            expect(refresh).toBeGreaterThan(1)
            expect(changes()).toEqual([])
            expect(__getSyncStorage().removed_u_alice).toHaveProperty(post)
        })

        it('read empty again 5 minutes on, takes them off then, not before', async () => {
            reddit.ownPosts = () => page(ownPage([], { route: 'profile_posts' }))
            // The first check reads the post's own page in the hourly turn, as
            // one the JSON gave marked removed (review 4's low 1), so the
            // posts tab is read first at minute 1, and again at 6
            const read = []
            for (let m = 0; m <= 5; m++) {
                if ((await checkAt(T0 + m * MIN)).includes('own:submitted')) read.push(m)
                expect(listed(post)).toMatchObject(marks)
            }
            expect(read).toEqual([1])
            expect(await checkAt(T0 + 6 * MIN)).toContain('own:submitted')
            expect(listed(post)).toBeUndefined()
            // The comments tab, read with its item, keeps its own
            expect(listed('t1_a')).toBeDefined()
        })

        it('takes an item missing between the cards it shows off at once, as before', async () => {
            // t1_b, between t1_c and t1_a, gone from the tab: its author deleted it
            local()[LIST].items.unshift(
                kept('t1_c', { created_utc: at(20) / 1000 }),
                kept('t1_b', { created_utc: at(30) / 1000 }),
            )
            local().items_u_alice.t1_b = record('t1_b', { created: at(30) })
            local().items_u_alice.t1_c = record('t1_c', { created: at(20) })
            reddit.ownComments = () => page(ownPage([ownComment('t1_c', { created: at(20) }), ownComment('t1_a')]))
            reddit.ownPosts = () => page(ownPage([card()], { route: 'profile_posts' }))
            reddit.publicComments = thingIdEl('t1_c') + thingIdEl('t1_a')
            await checkAt(T0)
            expect(remembered().items.map(item => item.name)).toEqual(['t1_c', 't1_a', post])
        })

        it('a batch that ends its tab takes nothing older than its last card off', async () => {
            // The first page a new comment alone, so the next batch is read; it
            // ends the tab before t1_a, which the list keeps
            reddit.ownComments = () => page(ownPage([ownComment('t1_c', { created: at(10) })], { after: 't1_c' }))
            reddit.ownBatch = () =>
                page(`<faceplate-batch>${ownComment('t1_b', { created: at(20) })}</faceplate-batch>`)
            reddit.ownPosts = () => page(ownPage([card()], { route: 'profile_posts' }))
            reddit.publicComments = thingIdEl('t1_c') + thingIdEl('t1_b') + thingIdEl('t1_a')
            const made = [await checkAt(T0), await checkAt(T0 + MIN)]
            // The posts tab waited a check for the post's own page, read in
            // the hourly turn (review 4's low 1)
            expect(made.map(ownOf)[1]).toEqual(['own:submitted', 'own:batch'])
            expect(remembered().items.map(item => item.name)).toEqual(['t1_c', 't1_b', 't1_a', post])
        })
    })

    // M3: old Reddit shows an author their removed post as any other
    it("on old Reddit's markup, an older post's own page that shows it as any other says nothing of a removal (M3)", async () => {
        const post = 't3_n1'
        const created = Math.floor((T0 - 72 * 60 * MIN) / 1000)
        const marks = { over_18: true, removed_by_category: 'moderator', is_robot_indexable: false }
        local()[LIST] = {
            id: ID,
            items: [
                kept('t1_a'),
                kept(post, { created_utc: created, permalink: '/r/nsfwsub/comments/n1/a_title/', ...marks }),
            ],
        }
        local().items_u_alice = {
            t1_a: record('t1_a'),
            [post]: { t: 'A post of theirs', o: created + 60, c: created, n: 0, r: 0, s: 'nsfwsub' },
        }
        __getSyncStorage().removed_u_alice = { [post]: { c: created, u: false, a: 1 } }
        // Old Reddit's frame, signed in as alice (t2_alice1 is 640789561 in base 10)
        const oldFrame = body =>
            `<!doctype html><html><head><script>r.setup({"ajax_domain": "old.reddit.com", "logged": "${USER}", ` +
            `"user_id": 640789561, "cur_screen_name": "profile_overview"})</script></head><body>${body}</body></html>`
        const thing = () =>
            oldPost(post, {
                author: USER,
                authorId: ID,
                nsfw: true,
                title: 'A post of theirs',
                created: created * 1000,
                subreddit: 'nsfwsub',
                text: '<p>words</p>',
            })
        reddit.ownPosts = () => page(oldFrame(oldProfilePage([thing()])))
        reddit.ownComments = () => page(oldFrame(oldProfilePage([])))
        reddit.ownItem = () => page(oldFrame(oldThread([], { post, postThing: thing() })))
        reddit.publicPosts = emptyStatePage('posts')
        const itemReads = []
        for (let m = 0; m <= 20; m++) if ((await checkAt(T0 + m * MIN)).includes('own:item')) itemReads.push(m)
        // Read once in the hour, and taken for nothing
        expect(itemReads).toHaveLength(1)
        expect(listed(post)).toMatchObject(marks)
        expect(changes()).toEqual([])
        expect(__getSyncStorage().removed_u_alice).toHaveProperty(post)
    })

    // M4: NSFW by thread, not by community
    describe("a new comment's marks from the list (M4)", () => {
        // An older comment of theirs in r/pics on the thread abc123, with the
        // marks given; a new one, read on the tab, removed by moderators
        const run = async (neighbour, newPost) => {
            local()[LIST] = {
                id: ID,
                items: [kept('t1_a'), kept('t1_9', { created_utc: Math.floor(at(300) / 1000), ...neighbour })],
            }
            local().items_u_alice = { t1_a: record('t1_a'), t1_9: record('t1_9', { created: at(300) }) }
            reddit.ownComments = () =>
                page(
                    ownPage([
                        ownComment('t1_zz', { created: at(3), post: newPost }),
                        ownComment('t1_a'),
                        ownComment('t1_9', { created: at(300) }),
                    ]),
                )
            reddit.publicComments = thingIdEl('t1_a') + thingIdEl('t1_9')
            reddit.publicItem = () => res(200, commentsPage('', 't1_zz'))
            for (let m = 0; m <= 10; m++) await checkAt(T0 + m * MIN)
            return changes()
        }

        it('takes none from a neighbour on another thread tagged NSFW: its removal is told', async () => {
            expect(await run({ over_18: true }, 't3_def456')).toEqual([['t1_zz', REMOVED]])
        })

        it('takes NSFW from a neighbour on its own thread, so the logged-out view leaves it unjudged', async () => {
            expect(await run({ over_18: true }, 't3_abc123')).toEqual([])
        })

        it('takes a quarantine, which holds for the whole community, from a neighbour on another thread', async () => {
            expect(await run({ quarantine: true }, 't3_def456')).toEqual([])
        })
    })

    // M5: one first page gives way at any interval
    it.each([5, 10])(
        'at checks %s minutes apart, reads the own page of an item past the first page whose removal is counted, and tells it (M5)',
        async interval => {
            __getSyncStorage().options.interval = interval
            const old = 't1_5'
            local()[LIST] = { id: ID, items: [kept('t1_a'), kept(old, { created_utc: Math.floor(at(600) / 1000) })] }
            local().items_u_alice = { t1_a: record('t1_a'), [old]: record(old, { created: at(600) }) }
            // The tab's first page ends before it
            reddit.ownComments = () => page(ownPage([ownComment('t1_a')], { after: 't1_a' }))
            reddit.publicComments = thingIdEl('t1_a')
            reddit.publicItem = () => res(200, commentsPage('', old))
            // Its own page as its author sees it: theirs, live to them
            reddit.ownItem = () =>
                page(
                    `<html><body><shreddit-comment-tree thingId="${old}"><shreddit-comment thingId="${old}" author="${USER}">` +
                        `<div slot="comment">Words</div></shreddit-comment></shreddit-comment-tree></body></html>`,
                )
            const made = []
            for (let i = 0; i <= 12; i++) made.push(ownOf(await checkAt(T0 + i * interval * MIN)))
            expect(made.flat().filter(kind => kind === 'own:item')).toEqual(['own:item'])
            for (const check of made) expect(check.length).toBeLessThanOrEqual(2)
            expect(Object.keys(__getSyncStorage().removed_u_alice)).toEqual([old])
            expect(changes()).toEqual([[old, REMOVED]])
        },
    )

    // M6: a list that starts empty fills
    describe('a list that starts empty, 12 comments on the tab (M6)', () => {
        const names = Array.from({ length: 12 }, (_, i) => `t1_${(900 - i).toString(36)}`)
        const card = i => ownComment(names[i], { created: at(10 * (i + 1)) })
        beforeEach(() => {
            delete local()[LIST]
            local().items_u_alice = {}
            // The first page shows the newest, then a cursor; each batch one
            // more, then a cursor, the last none
            reddit.ownComments = () => page(ownPage([card(0)], { after: names[0] }))
            reddit.ownBatch = url => {
                const after = Buffer.from(
                    decodeURIComponent(new URL(url).searchParams.get('after') || ''),
                    'base64',
                ).toString()
                const i = names.indexOf(after) + 1
                if (i <= 0 || i >= names.length) return page('<faceplate-batch></faceplate-batch>')
                return page(
                    `<faceplate-batch>${card(i)}` +
                        (i + 1 < names.length
                            ? `<faceplate-partial slot="load-after" src="/svc/x?after=${encodeURIComponent(b64(names[i]))}"></faceplate-partial>`
                            : '') +
                        '</faceplate-batch>',
                )
            }
            reddit.publicComments = names.map(thingIdEl).join('')
        })
        const run = async (interval, checks) => {
            __getSyncStorage().options.interval = interval
            for (let i = 0; i < checks; i++) {
                const made = await checkAt(T0 + i * interval * MIN)
                expect(ownOf(made).length).toBeLessThanOrEqual(2)
            }
            return remembered().items.map(item => item.name)
        }

        it.each([
            ['checks a minute apart, the 5-minute pace', 1, false],
            ['checks a minute apart, with every check chosen', 1, true],
            ['checks 5 minutes apart', 5, false],
        ])('fills, %s, a batch a check', async (_, interval, everyCheck) => {
            if (everyCheck) local().own_pages_every_check = true
            expect(await run(interval, 12)).toEqual(names)
        })

        it('tells the removal of a comment it reaches past the first refresh', async () => {
            // The 9th newest, removed by moderators
            const victim = names[8]
            reddit.publicComments = names
                .filter(name => name !== victim)
                .map(thingIdEl)
                .join('')
            reddit.publicItem = () => res(200, commentsPage('', victim))
            reddit.ownItem = () =>
                page(
                    `<html><body><shreddit-comment-tree thingId="${victim}"><shreddit-comment thingId="${victim}" author="${USER}">` +
                        `<div slot="comment">Words</div></shreddit-comment></shreddit-comment-tree></body></html>`,
                )
            await run(1, 40)
            expect(Object.keys(__getSyncStorage().removed_u_alice)).toEqual([victim])
            expect(changes()).toEqual([[victim, REMOVED]])
        })

        it('keeps its place while new ones past the first page are read first, then goes on from there', async () => {
            // From the refresh at minute 5, a new comment heads the tab, its
            // batch the newest of the 12
            const NEW = 't1_zzz'
            const before = reddit.ownBatch
            reddit.ownComments = () =>
                Date.now() < T0 + 5 * MIN
                    ? page(ownPage([card(0)], { after: names[0] }))
                    : page(ownPage([ownComment(NEW, { created: at(1) })], { after: NEW }))
            reddit.ownBatch = url =>
                new URL(url).searchParams.get('after') === b64(NEW)
                    ? page(
                          `<faceplate-batch>${card(0)}` +
                              `<faceplate-partial slot="load-after" src="/svc/x?after=${encodeURIComponent(b64(names[0]))}"></faceplate-partial>` +
                              '</faceplate-batch>',
                      )
                    : before(url)
            reddit.publicComments = [NEW, ...names].map(thingIdEl).join('')
            expect(await run(1, 20)).toEqual([NEW, ...names])
        })

        // M5's turns: the tab asked longer ago is read, so neither waits two
        // checks in a row, a tab that keeps failing included
        it('at checks 5 minutes apart, the two first pages take turns while a batch waits at every check (M5)', async () => {
            __getSyncStorage().options.interval = 5
            const posts = []
            for (let i = 0; i < 12; i++) {
                if ((await checkAt(T0 + i * 5 * MIN)).includes('own:submitted')) posts.push(i)
            }
            expect(posts).toEqual([0, 2, 4, 6, 8, 10])
        })

        it("at checks 5 minutes apart, a posts tab that keeps failing doesn't keep the comments tab from its turns (M5)", async () => {
            __getSyncStorage().options.interval = 5
            reddit.ownPosts = blockPage
            const comments = []
            for (let i = 0; i < 13; i++) {
                if ((await checkAt(T0 + i * 5 * MIN)).includes('own:comments')) comments.push(i)
            }
            // Every other check, once the posts tab was asked for again at the two
            // after it failed
            expect(comments).toEqual([0, 1, 3, 4, 6, 8, 10, 12])
            expect(remembered().items.map(item => item.name)).toEqual(names)
        })
    })

    // M8: a comment of unknown class is no evidence of a shadowban
    describe('every item NSFW, the profile empty to others by design, and a new comment read on the tab (M8)', () => {
        beforeEach(() => {
            local()[LIST] = {
                id: ID,
                items: [
                    kept('t1_a', { permalink: '/r/nsfwa/comments/abc123/a_title/a/', over_18: true }),
                    kept('t1_9', {
                        created_utc: Math.floor(at(300) / 1000),
                        permalink: '/r/nsfwa/comments/abc123/a_title/9/',
                        over_18: true,
                    }),
                ],
            }
            local().items_u_alice = { t1_a: record('t1_a'), t1_9: record('t1_9', { created: at(300) }) }
            reddit.publicComments = emptyStatePage('comments')
            reddit.publicPosts = emptyStatePage('posts')
        })

        it.each(['nsfwb', 'nsfwa'])(
            'in r/%s, on a thread of its own: no shadowban warning at any check, and the check goes on to its own page',
            async community => {
                reddit.ownComments = () =>
                    page(
                        ownPage([
                            ownComment('t1_zz', { created: at(3), subreddit: community, post: 't3_def456' }),
                            ownComment('t1_a', { subreddit: 'nsfwa' }),
                            ownComment('t1_9', { created: at(300), subreddit: 'nsfwa' }),
                        ]),
                    )
                // Signed out, its thread is behind Reddit's gate, as an NSFW one is
                const asked = []
                for (let m = 0; m <= 30; m++) {
                    if ((await checkAt(T0 + m * MIN)).includes('public:item')) asked.push(m)
                    expect(local().error_status).toBeUndefined()
                }
                expect(await logLines('possible shadowban')).toEqual([])
                expect(await logLines('not treated as a shadowban')).not.toEqual([])
                // Its own page signed out is read in the first check, which
                // the warning stopped before, then as the logged-out view
                // reads again a page that said nothing
                expect(asked[0]).toBe(0)
                expect(changes()).toEqual([])
            },
        )

        it('still warns where a comment the list knows to be seen by anyone is missing too', async () => {
            // An ordinary comment, its class from the JSON: shown to anyone
            local()[LIST].items.unshift(kept('t1_b', { created_utc: Math.floor(at(30) / 1000) }))
            local().items_u_alice.t1_b = record('t1_b', { created: at(30) })
            reddit.ownComments = () =>
                page(
                    ownPage([
                        ownComment('t1_b', { created: at(30) }),
                        ownComment('t1_a', { subreddit: 'nsfwa' }),
                        ownComment('t1_9', { created: at(300), subreddit: 'nsfwa' }),
                    ]),
                )
            await checkAt(T0)
            expect(local().error_status).toBe('profile_publicly_empty')
        })
    })

    // The owner's addition (5), 12-19: a tab whose warning is up slows down
    it('a tab whose warning is up is asked every 5 minutes, with every check chosen too, while the other is read at every check', async () => {
        local().own_pages_every_check = true
        await checkAt(T0)
        reddit.ownComments = blockPage
        const comments = []
        const posts = []
        for (let m = 1; m <= 16; m++) {
            const made = await checkAt(T0 + m * MIN)
            if (made.includes('own:comments')) comments.push(m)
            if (made.includes('own:submitted')) posts.push(m)
        }
        // Its fifth failed read in a row, at minute 5, brings its warning
        expect(comments).toEqual([1, 2, 3, 4, 5, 10, 15])
        expect(posts).toEqual(Array.from({ length: 16 }, (_, i) => i + 1))
        expect(local().error_status).toBe('own_comments_tab_failing')
    })
})

describe("review 3's findings on the person's own pages", () => {
    beforeEach(() => {
        refuseJsonOnce()
        // A rest of 4 hours: no try of the JSON comes in these runs
        onPagesSince(T0, 5)
    })
    const listed = name => remembered().items.find(item => item.name === name)
    // The reads a check made with the login: a block page's second try, in
    // the other cache mode, is the same address again, so one read
    const ownAddresses = () => {
        const urls = globalThis.fetch.mock.calls
            .filter(([url, init]) => kindOf(url, init).startsWith('own:'))
            .map(([url]) => String(url))
        return urls.filter((url, i) => url !== urls[i - 1]).length
    }

    // F3: an older batch that fails for itself is asked again 10 minutes on,
    // and after its fifth failure in a row hourly, then every 6 hours, its
    // place kept (review 4's M2); what the check reads after it goes on
    describe("a list that starts empty, its comments tab's older batch failing for itself (F3)", () => {
        const names = Array.from({ length: 12 }, (_, i) => `t1_${(900 - i).toString(36)}`)
        const card = i => ownComment(names[i], { created: at(10 * (i + 1)) })
        // A post of 3 days ago, which a moderator removes at minute 30,
        // lingering signed out
        const OLD = 't3_old1'
        const REMOVED_AT = T0 + 30 * MIN
        // The challenge a first page solves once and a batch never does
        const CHALLENGE =
            '<html><script>await(async e=>e+e)("abc")</script><form><input name="jsc_token" value="t">' +
            '<input name="jsc_orig_r" value=""></form>js_challenge</html>'
        beforeEach(() => {
            delete local()[LIST]
            local().items_u_alice = {}
            reddit.ownComments = () => page(ownPage([card(0)], { after: names[0] }))
            reddit.ownPosts = () =>
                page(ownPage([ownPost(OLD, { created: T0 - 3 * 86400 * 1000 })], { route: 'profile_posts' }))
            reddit.publicComments = names.map(thingIdEl).join('')
            reddit.publicPosts = thingIdEl(OLD)
            reddit.ownItem = () =>
                page(
                    `<html><body><shreddit-post id="${OLD}" author="${USER}" post-title="A post">` +
                        (Date.now() >= REMOVED_AT
                            ? '<div slot="post-removed-banner"><span>Post is awaiting moderator approval.</span></div>'
                            : '') +
                        '</shreddit-post></body></html>',
                )
        })
        const run = async checks => {
            const batches = []
            const items = []
            for (let m = 0; m < checks; m++) {
                const made = ownOf(await checkAt(T0 + m * MIN))
                if (made.includes('own:batch')) batches.push(m)
                if (made.includes('own:item')) items.push(m)
                expect(ownAddresses()).toBeLessThanOrEqual(2)
            }
            return { batches, items }
        }

        it.each([
            ['a block page', () => blockPage()],
            ['a challenge it never solves', () => page(CHALLENGE)],
            ['a 502', () => res(502, '')],
        ])(
            "%s: asked again 10 minutes on, then hourly after its fifth failure in a row, its place kept, and the older post's hourly read tells its removal",
            async (_, answer) => {
                reddit.ownBatch = answer
                const { batches, items } = await run(180)
                expect(batches).toEqual([1, 11, 21, 31, 41, 101, 161])
                expect(await logLines('next older batch failed 5 times in a row')).toEqual([
                    expect.stringContaining("it's asked for again hourly, then every 6 hours"),
                ])
                expect(state().comments.more).toMatchObject({ fails: 7, failedAt: around(T0 + 161 * MIN) })
                // Its hourly read at 61 finds the removal, which its count's
                // read of its own page confirms at 62
                expect(items).toEqual([1, 61, 62, 121])
                expect(changes()).toEqual([[OLD, REMOVED]])
                // Not a failed check: the first pages read
                expect(state().failed).toBe(0)
            },
        )

        it('reads the posts tab’s batches in turn while the comments tab’s keep failing', async () => {
            const posts = Array.from({ length: 6 }, (_, i) => `t3_${(8000 - i).toString(36)}`)
            const postCard = i => ownPost(posts[i], { created: at(20 * (i + 1)) })
            reddit.ownPosts = () => page(ownPage([postCard(0)], { route: 'profile_posts', after: posts[0] }))
            reddit.publicPosts = posts.map(thingIdEl).join('')
            let commentBatches = 0
            reddit.ownBatch = url => {
                const after = Buffer.from(
                    decodeURIComponent(new URL(url).searchParams.get('after') || ''),
                    'base64',
                ).toString()
                if (after.startsWith('t1_')) {
                    commentBatches++
                    return res(502, '')
                }
                const i = posts.indexOf(after) + 1
                if (i <= 0 || i >= posts.length) return page('<faceplate-batch></faceplate-batch>')
                return page(
                    `<faceplate-batch>${postCard(i)}` +
                        (i + 1 < posts.length
                            ? `<faceplate-partial slot="load-after" src="/svc/x?after=${encodeURIComponent(b64(posts[i]))}"></faceplate-partial>`
                            : '') +
                        '</faceplate-batch>',
                )
            }
            await run(60)
            expect(
                remembered()
                    .items.filter(item => item.name.startsWith('t3_'))
                    .map(item => item.name),
            ).toEqual(posts)
            expect(commentBatches).toBe(5)
        })

        it('at checks 15 minutes apart, the turn goes to the posts tab after the comments tab’s batch fails', async () => {
            __getSyncStorage().options.interval = 15
            const posts = Array.from({ length: 4 }, (_, i) => `t3_${(8000 - i).toString(36)}`)
            const postCard = i => ownPost(posts[i], { created: at(20 * (i + 1)) })
            reddit.ownPosts = () => page(ownPage([postCard(0)], { route: 'profile_posts', after: posts[0] }))
            reddit.publicPosts = posts.map(thingIdEl).join('')
            const turns = []
            reddit.ownBatch = url => {
                const after = Buffer.from(
                    decodeURIComponent(new URL(url).searchParams.get('after') || ''),
                    'base64',
                ).toString()
                turns.push([Math.round((Date.now() - T0) / MIN), after.startsWith('t1_') ? 'comments' : 'posts'])
                if (after.startsWith('t1_')) return res(502, '')
                const i = posts.indexOf(after) + 1
                if (i <= 0 || i >= posts.length) return page('<faceplate-batch></faceplate-batch>')
                return page(
                    `<faceplate-batch>${postCard(i)}` +
                        (i + 1 < posts.length
                            ? `<faceplate-partial slot="load-after" src="/svc/x?after=${encodeURIComponent(b64(posts[i]))}"></faceplate-partial>`
                            : '') +
                        '</faceplate-batch>',
                )
            }
            for (let m = 0; m <= 150; m += 15) {
                await checkAt(T0 + m * MIN)
                expect(ownAddresses()).toBeLessThanOrEqual(2)
            }
            // A turn each, the posts tab's to its end at 90, which ends its
            // place, and the comments tab's fifth failure at 120, which
            // keeps it, to be asked for again an hour on
            expect(turns).toEqual([
                [15, 'comments'],
                [30, 'posts'],
                [45, 'comments'],
                [60, 'posts'],
                [75, 'comments'],
                [90, 'posts'],
                [105, 'comments'],
                [120, 'comments'],
            ])
            expect(
                remembered()
                    .items.filter(item => item.name.startsWith('t3_'))
                    .map(item => item.name),
            ).toEqual(posts)
            expect(state().submitted).not.toHaveProperty('more')
            expect(state().comments.more).toMatchObject({ fails: 5, failedAt: around(T0 + 120 * MIN) })
        }, 30000)

        const signedOut = () =>
            page(
                `<faceplate-batch>${profileComment(names[1], { author: USER, authorId: ID, created: iso(at(20)) })}</faceplate-batch>`,
            )
        it('a batch read signed out stops the reads after it in its check, and the next goes on with what else waits', async () => {
            reddit.ownBatch = signedOut
            await checkAt(T0)
            expect(ownOf(await checkAt(T0 + MIN))).toEqual(['own:batch'])
            expect(ownOf(await checkAt(T0 + 2 * MIN))).toEqual(['own:item'])
        })

        // Review 4's M2: whatever the failure, its place is kept and asked for
        // again less often, and the list fills once it answers
        // The batch after a card: the next card, and where more follow
        const nextBatch = url => {
            const after = Buffer.from(
                decodeURIComponent(new URL(url).searchParams.get('after') || ''),
                'base64',
            ).toString()
            const i = names.indexOf(after) + 1
            if (i <= 0 || i >= names.length) return page('<faceplate-batch></faceplate-batch>')
            return page(
                `<faceplate-batch>${card(i)}` +
                    (i + 1 < names.length
                        ? `<faceplate-partial slot="load-after" src="/svc/x?after=${encodeURIComponent(b64(names[i]))}"></faceplate-partial>`
                        : '') +
                    '</faceplate-batch>',
            )
        }
        const comments = () =>
            remembered()
                .items.filter(item => item.name.startsWith('t1_'))
                .map(item => item.name)
        const NO_ANSWER = () => Promise.reject(new TypeError('Failed to fetch'))

        it('no answer from minute 1 to 50: asked again at 101, and the list fills once it answers (review 4’s M2)', async () => {
            reddit.ownBatch = url => (Date.now() < T0 + 50 * MIN ? NO_ANSWER() : nextBatch(url))
            const { batches } = await run(130)
            expect(batches.slice(0, 6)).toEqual([1, 11, 21, 31, 41, 101])
            // Its tab's end read, its place goes: that's the answer about it
            expect(comments()).toEqual(names)
            expect(state().comments).not.toHaveProperty('more')
            expect(state().failed).toBe(0)
        })

        it.each([
            ['no answer', NO_ANSWER],
            ['a 503', () => res(503, '')],
            ['a block page', () => blockPage()],
            ['a challenge it never solves', () => page(CHALLENGE)],
            ['a page it can’t read', () => page('<html><body>a page</body></html>')],
            // These stop the reads after them. Round 4's review found the batch
            // asked for at every check then
            ['a batch read signed out', signedOut],
            [
                'a login wall',
                () => ({
                    ...page('<html>log in</html>'),
                    redirected: true,
                    url: 'https://www.reddit.com/login/?dest=x',
                }),
            ],
        ])(
            '%s for 13 hours: its place kept, asked again 10 minutes on, then hourly, then every 6 hours, and read once it answers (review 4’s M2)',
            async (_, answer) => {
                __getSyncStorage().options.interval = 5
                const until = T0 + 13 * 60 * MIN
                reddit.ownBatch = url => (Date.now() < until ? answer() : nextBatch(url))
                const tries = []
                for (let m = 0; m <= 20 * 60; m += 5) {
                    if (ownOf(await checkAt(T0 + m * MIN)).includes('own:batch')) tries.push(m)
                    if (m > 0 && Date.now() < until) expect(state().comments.more).toBeDefined()
                    expect(ownAddresses()).toBeLessThanOrEqual(2)
                }
                // 5 tries 10 minutes apart, then 6 an hour apart, then 6 hours
                // on, the first once it answers
                expect(tries.slice(0, 13)).toEqual([5, 15, 25, 35, 45, 105, 165, 225, 285, 345, 405, 765, 1125])
                expect(comments()).toEqual(names)
                expect(state().comments).not.toHaveProperty('more')
                expect(state().failed).toBe(0)
                expect(await logLines('next older batch failed')).toHaveLength(1)
            },
            30000,
        )

        it('a 429 for 2 hours: its place kept, and read once it answers (review 4’s M2)', async () => {
            reddit.ownBatch = url => (Date.now() < T0 + 120 * MIN ? res(429, '') : nextBatch(url))
            for (let m = 0; m < 120; m++) {
                await checkAt(T0 + m * MIN)
                if (m > 0) expect(state().comments.more).toBeDefined()
            }
            for (let m = 120; m <= 150; m++) await checkAt(T0 + m * MIN)
            expect(comments()).toEqual(names)
        })
    })

    // F4: a comment in a community with NSFW threads on the list, behind
    // Reddit's over-18 gate signed out: a page that says nothing is no failure
    // and is read again after 6 hours, and its absence alone is no removal.
    // The logged-out view never lists it (review 5's N1).
    describe('a new comment in r/nsfwx on a thread of its own, an older one there tagged NSFW, behind the over-18 gate signed out (F4)', () => {
        // Made up, under a name the extension doesn't know it by, so it only
        // says nothing. One it knows: over18_page.test.js
        const NSFW_GATE =
            '<!DOCTYPE html><html><body><shreddit-app><xpromo-age-container><h1>You must be 18+ to view this community</h1>' +
            '</xpromo-age-container></shreddit-app></body></html>'
        beforeEach(() => {
            local()[LIST] = {
                id: ID,
                items: [
                    kept('t1_a'),
                    kept('t1_9', {
                        created_utc: Math.floor(at(300) / 1000),
                        permalink: '/r/nsfwx/comments/abc999/a_title/9/',
                        over_18: true,
                    }),
                ],
            }
            local().items_u_alice = {
                t1_a: record('t1_a'),
                t1_9: { ...record('t1_9', { created: at(300) }), p: 't3_abc999', s: 'nsfwx' },
            }
            reddit.ownComments = () =>
                page(
                    ownPage([
                        ownComment('t1_zz', { created: at(3), subreddit: 'nsfwx', post: 't3_def456' }),
                        ownComment('t1_a'),
                        ownComment('t1_9', { created: at(300), subreddit: 'nsfwx', post: 't3_abc999' }),
                    ]),
                )
            // Signed out, the profile shows the comment in r/pics only
            reddit.publicComments = thingIdEl('t1_a')
            reddit.publicItem = () => res(200, NSFW_GATE)
        })
        const run = async (checks, interval = 1) => {
            const reads = []
            const warnings = new Set()
            for (let m = 0; m < checks * interval; m += interval) {
                const made = await checkAt(T0 + m * MIN)
                if (publicOf(made).includes('public:item')) reads.push(m)
                if (local().error_status) warnings.add(local().error_status)
            }
            return { reads, warnings: [...warnings] }
        }

        it('every check chosen, 7 hours of checks a minute apart: no warning, and its own page read every 6 hours', async () => {
            local().own_pages_every_check = true
            const { reads, warnings } = await run(7 * 60)
            expect(warnings).toEqual([])
            expect(reads).toEqual([0, 360])
            expect(changes()).toEqual([])
            // Neither read counted as a failure of the page checks
            expect(local().absent_verify_consecutive_failures).toBeUndefined()
        })

        it('checks 15 minutes apart, 7 hours: no warning', async () => {
            __getSyncStorage().options.interval = 15
            const { reads, warnings } = await run(28, 15)
            expect(warnings).toEqual([])
            expect(reads).toEqual([0, 360])
            expect(changes()).toEqual([])
            expect(local().absent_verify_consecutive_failures).toBeUndefined()
        })

        it("with the remote option absentPageVerification 'off': its absence alone tells no removal", async () => {
            local()[NEWS_CACHE_KEY] = {
                feed: { options: { mechanisms: { absentPageVerification: 'off' } } },
                lastFetched: T0,
            }
            await run(30)
            expect(changes()).toEqual([])
            expect(__getSyncStorage().removed_u_alice).not.toHaveProperty('t1_zz')
        })

        it('still tells its removal where its own page signed out shows its thread without it (M4)', async () => {
            reddit.publicItem = () => res(200, commentsPage('', 't1_zz'))
            await run(11)
            expect(changes()).toEqual([['t1_zz', REMOVED]])
        })

        it('block pages from 5 h 50 to 8 h 25, checks 15 minutes apart: the warning at the fifth refused read, gone at the first read after (review 4’s M3)', async () => {
            __getSyncStorage().options.interval = 15
            const refusing = () => Date.now() >= T0 + 350 * MIN && Date.now() < T0 + 505 * MIN
            reddit.publicItem = () => (refusing() ? blockPage() : res(200, NSFW_GATE))
            const reads = []
            const streak = []
            const warned = []
            for (let m = 0; m <= 600; m += 15) {
                if (publicOf(await checkAt(T0 + m * MIN)).includes('public:item')) {
                    reads.push(m)
                    streak.push(local().absent_verify_consecutive_failures)
                }
                if (local().error_status === 'absent_verify_unavailable') warned.push(m)
            }
            // The gate at 0, kept 6 hours; then each refused read counted, half
            // an hour apart, and the gate again once Reddit answers
            expect(reads).toEqual([0, 360, 390, 420, 450, 480, 510])
            expect(streak).toEqual([undefined, 1, 2, 3, 4, 5, undefined])
            expect(warned).toEqual([480, 495])
            expect(changes()).toEqual([])
        }, 30000)
    })

    // Review 4's M4 and M3, signed out: the same comment with nothing from
    // r/nsfwx on the list tagged NSFW, so no hint, as for most who comment
    // there once the JSON is gone. Its own page loads and says nothing twice
    // in a row, and from then its verdict is gated, as a hinted one's. It's
    // never listed: the logged-out view's listing shows t1_a only, so no view
    // has listed it (review 5's N1), and its blank loads count toward no
    // streak, the first included (review 5's N2).
    describe('a new comment in r/nsfwx with nothing on the list tagged NSFW, behind the over-18 gate signed out (review 4’s M4)', () => {
        // Made up, as F4's
        const NSFW_GATE =
            '<!DOCTYPE html><html><body><shreddit-app><xpromo-age-container><h1>You must be 18+ to view this community</h1>' +
            '</xpromo-age-container></shreddit-app></body></html>'
        // The challenge a page solves once and never gets past, as F3's
        const CHALLENGE_PAGE =
            '<html><script>await(async e=>e+e)("abc")</script><form><input name="jsc_token" value="t">' +
            '<input name="jsc_orig_r" value=""></form>js_challenge</html>'
        const ZZ = 't1_zz'
        // Another comment, in r/pics, which its author may delete
        const X = 't1_x1'
        let withX
        beforeEach(() => {
            withX = false
            local()[LIST] = { id: ID, items: [kept('t1_a')] }
            local().items_u_alice = { t1_a: record('t1_a') }
            reddit.ownComments = () =>
                page(
                    ownPage([
                        ownComment(ZZ, { created: at(3), subreddit: 'nsfwx', post: 't3_def456' }),
                        ...(withX ? [ownComment(X, { created: at(30) })] : []),
                        ownComment('t1_a'),
                    ]),
                )
            reddit.publicComments = thingIdEl('t1_a')
            reddit.publicItem = () => res(200, NSFW_GATE)
        })
        const run = async (minutes, interval = 1) => {
            const reads = []
            const warnings = []
            for (let m = 0; m < minutes; m += interval) {
                const made = await checkAt(T0 + m * MIN)
                if (publicOf(made).includes('public:item')) reads.push(m)
                warnings.push([m, local().error_status])
            }
            return { reads, warned: warnings.filter(([, w]) => w).map(([m]) => m) }
        }
        const verdict = () => local().www_absent_item_verdicts?.[ZZ]

        it.each([
            ['default settings', 1, false],
            ['every check chosen', 1, true],
            ['checks 15 minutes apart', 15, false],
        ])(
            '%s, 7 hours: its own page read twice half an hour apart, then after 6 hours, and no warning',
            async (_, interval, every) => {
                __getSyncStorage().options.interval = interval
                if (every) local().own_pages_every_check = true
                const { reads, warned } = await run(7 * 60, interval)
                expect(reads).toEqual([0, 30, 390])
                expect(warned).toEqual([])
                expect(verdict()).toMatchObject({ v: 'unknown', h: 1, q: 2 })
                // Neither read counted: the first is no failed read either
                // (review 5's N2), and the second gates it
                expect(local().absent_verify_consecutive_failures).toBeUndefined()
                expect(remembered().items.find(item => item.name === ZZ)).not.toHaveProperty('listedOut')
                expect(changes()).toEqual([])
            },
            30000,
        )

        it('a page that shows its thread without it still tells its removal', async () => {
            reddit.publicItem = () => res(200, commentsPage('', ZZ))
            await run(11)
            expect(changes()).toEqual([[ZZ, REMOVED]])
        })

        // Until round 7 the two loads that gate it started again
        it("a page that shows it between two that say nothing: others could see it, so from then its page saying nothing is a failed read every half hour, never gated, and the warning comes at the fifth (the runs review's B)", async () => {
            reddit.publicItem = () =>
                Date.now() >= T0 + 30 * MIN && Date.now() < T0 + 31 * MIN
                    ? res(200, commentsPage(commentEl(ZZ, USER), ZZ))
                    : res(200, NSFW_GATE)
            // Live at 30, read again 10 minutes on, as a young comment is
            const { reads, warned } = await run(165)
            expect(reads).toEqual([0, 30, 40, 70, 100, 130, 160])
            expect(warned[0]).toBe(160)
            expect(verdict()).toMatchObject({ v: 'unknown' })
            expect(verdict()).not.toHaveProperty('h')
            expect(verdict()).not.toHaveProperty('q')
        })

        it.each([
            ['a block page', () => blockPage(), 60],
            ['a challenge it never solves', () => page(CHALLENGE_PAGE), 60],
            // Which rests the pages an hour (www-fetcher.ts LOGIN_WALL_REST_MS)
            [
                'a login wall',
                () => ({
                    ...page('<html>log in</html>'),
                    redirected: true,
                    url: 'https://www.reddit.com/login/?dest=x',
                }),
                90,
            ],
            ['a 502', () => res(502, ''), 60],
            ['no answer', () => Promise.reject(new TypeError('Failed to fetch')), 60],
        ])(
            '%s between two loads of the gate: no count toward the two',
            async (_, refusal, second) => {
                __getSyncStorage().options.interval = 15
                reddit.publicItem = () =>
                    Date.now() >= T0 + 30 * MIN && Date.now() < T0 + 45 * MIN ? refusal() : res(200, NSFW_GATE)
                const { reads, warned } = await run(second + 6 * 60 + 15, 15)
                // The gate at 0, the refusal at 30, the gate again, which makes
                // two, and then 6 hours on
                expect(reads).toEqual([0, 30, second, second + 360])
                expect(warned).toEqual([])
                expect(verdict()).toMatchObject({ v: 'unknown', h: 1, q: 2 })
                expect(local().absent_verify_consecutive_failures).toBeUndefined()
            },
            30000,
        )

        // The first load no failed read (review 5's N2): round 5 counted it, 1
        // then 2 here
        it('the refused read between counts toward the warning, and neither load does', async () => {
            __getSyncStorage().options.interval = 15
            reddit.publicItem = () =>
                Date.now() >= T0 + 30 * MIN && Date.now() < T0 + 45 * MIN ? blockPage() : res(200, NSFW_GATE)
            await checkAt(T0)
            expect(verdict()).toMatchObject({ v: 'unknown', q: 1 })
            expect(local().absent_verify_consecutive_failures).toBeUndefined()
            await checkAt(T0 + 30 * MIN)
            expect(local().absent_verify_consecutive_failures).toBe(1)
            expect(verdict()).toMatchObject({ v: 'unknown', q: 1 })
            expect(verdict()).not.toHaveProperty('h')
            await checkAt(T0 + 60 * MIN)
            expect(local().absent_verify_consecutive_failures).toBeUndefined()
        })

        it("with the remote option absentUnverifiedIsUnknown on, a thread without it isn't nothing: read every half hour, and the warning at the fifth", async () => {
            local()[NEWS_CACHE_KEY] = {
                feed: { options: { mechanisms: { absentUnverifiedIsUnknown: 'on' } } },
                lastFetched: T0,
            }
            __getSyncStorage().options.interval = 15
            reddit.publicItem = () => res(200, commentsPage('', ZZ))
            const { reads, warned } = await run(150, 15)
            expect(reads).toEqual([0, 30, 60, 90, 120])
            expect(warned[0]).toBe(120)
            expect(verdict()).not.toHaveProperty('h')
            expect(changes()).toEqual([])
        }, 30000)

        it('block pages once its gated verdict runs out, checks 15 minutes apart: the warning at the fifth refused read, gone at the first read after (review 4’s M3)', async () => {
            __getSyncStorage().options.interval = 15
            const refusing = () => Date.now() >= T0 + 380 * MIN && Date.now() < T0 + 535 * MIN
            reddit.publicItem = () => (refusing() ? blockPage() : res(200, NSFW_GATE))
            const { reads, warned } = await run(10 * 60, 15)
            expect(reads).toEqual([0, 30, 390, 420, 450, 480, 510, 540])
            expect(warned).toEqual([510, 525])
            expect(local().absent_verify_consecutive_failures).toBeUndefined()
        }, 30000)

        it("another comment's reads refused till the warning, then deleted by its author: the warning goes at the next check, its gated verdict all that's left (review 4’s M3)", async () => {
            __getSyncStorage().options.interval = 15
            withX = true
            reddit.publicItem = url => (url.includes('/x1') ? blockPage() : res(200, NSFW_GATE))
            const { warned } = await run(135, 15)
            expect(warned).toEqual([120])
            expect(local().absent_verify_consecutive_failures).toBe(5)
            expect(verdict()).toMatchObject({ h: 1 })
            // Gone from the tab
            withX = false
            await checkAt(T0 + 135 * MIN)
            expect(remembered().items.map(item => item.name)).not.toContain(X)
            expect(local().absent_verify_consecutive_failures).toBeUndefined()
            expect(local().error_status).toBeUndefined()
        }, 30000)
    })

    // The shadowban answer: an empty profile signed out, and a comment read
    // from the pages whose own page, open to anyone, shows it gone, is the
    // shadowban signature; and after a fresh install, its warning stays
    // through the checks that look nothing up
    describe("a profile empty to others, the list's comments read from the pages (the shadowban answer)", () => {
        const COMMENTS = ['t1_c3', 't1_c2', 't1_c1']
        const POST = 't3_p1'
        const warning = 'profile_publicly_empty'
        const setUp = ({ records, post = false }) => {
            const ids = [...COMMENTS, ...(post ? [POST] : [])]
            local()[LIST] = {
                id: ID,
                items: [
                    ...(post ? [kept(POST, { permalink: '/r/pics/comments/p1/a_title/', fromPage: true })] : []),
                    ...COMMENTS.map(id => kept(id, { fromPage: true })),
                ],
            }
            local().items_u_alice = records ? Object.fromEntries(ids.map(id => [id, record(id)])) : {}
            if (records) {
                // Known as approved while the JSON answered
                __getSyncStorage().approved_u_alice = Object.fromEntries(
                    ids.map(id => [
                        id,
                        { c: Math.floor(CREATED / 1000), u: false, ...(id.startsWith('t1_') && { p: 't3_abc123' }) },
                    ]),
                )
            }
            reddit.ownComments = () => page(ownPage(COMMENTS.map(id => ownComment(id))))
            reddit.ownPosts = () => page(ownPage(post ? [ownPost(POST)] : [], { route: 'profile_posts' }))
            // Signed out, both tabs in their empty state, and each comment's
            // own page its thread without it, as a shadowbanned person's looks
            reddit.publicComments = emptyStatePage('comments')
            reddit.publicPosts = emptyStatePage('posts')
            reddit.publicItem = url => {
                const id = COMMENTS.find(name => url.includes(`/${name.slice(3)}`))
                return id ? res(200, commentsPage('', id)) : page('<html><body>[removed]</body></html>')
            }
            // With the person's login, each theirs and live, as Reddit shows a
            // shadowbanned person their own
            reddit.ownItem = url => {
                const id = COMMENTS.find(name => url.includes(`/${name.slice(3)}`))
                return id ? page(commentsPage(commentEl(id, USER), id)) : blockPage()
            }
        }
        const warnedAt = async (last = 12) => {
            const warned = []
            for (let m = 0; m <= last; m++) {
                await checkAt(T0 + m * MIN)
                if (local().error_status === warning) warned.push(m)
            }
            return warned
        }
        const every = (last = 12) => Array.from({ length: last + 1 }, (_, m) => m)

        it.each([
            ['their records kept, as after the closing', true],
            ['no records yet, as after a fresh install', false],
        ])('every item a comment, %s: the warning at every check, and no removal told', async (_, records) => {
            setUp({ records })
            expect(await warnedAt()).toEqual(every())
            expect(changes()).toEqual([])
            expect(await logLines('is empty - possible shadowban')).not.toEqual([])
        })

        it('with a post read from its card too, after a fresh install: the warning at every check, not only at the checks that read the pages', async () => {
            setUp({ records: false, post: true })
            expect(await warnedAt()).toEqual(every())
            expect(changes()).toEqual([])
        })

        it.each([
            ['their records kept', true],
            ['after a fresh install', false],
        ])('the posts tab failing too, %s: gives way to that warning at no moment', async (_, records) => {
            setUp({ records })
            reddit.ownPosts = () => res(404, '')
            const write = vi.spyOn(browserMock.storage.local, 'set')
            expect(await warnedAt()).toEqual(every())
            expect(local().own_posts_tab_failures).toBeGreaterThanOrEqual(5)
            const said = write.mock.calls.map(([items]) => items.error_status).filter(Boolean)
            expect([...new Set(said)]).toEqual([warning])
            // Its own warning comes once others see the profile again
            reddit.publicComments = COMMENTS.map(id => thingIdEl(id)).join('')
            await checkAt(T0 + 14 * MIN)
            expect(local().error_status).toBe('own_posts_tab_failing')
        })

        it('a check of a list with no items left still clears it, as before', async () => {
            setUp({ records: false })
            await checkAt(T0)
            expect(local().error_status).toBe(warning)
            // Every comment gone from the tab: its author deleted them
            reddit.ownComments = () => page(ownPage([]))
            for (let m = 5; m <= 10; m += 5) await checkAt(T0 + m * MIN)
            expect(remembered().items).toEqual([])
            expect(local().error_status).toBeUndefined()
        })
    })

    // Review 4's M1: a comment whose removal is being counted when the profile
    // turns empty to others keeps its cached verdict, so the shadowban answer
    // reads its own page once in the verdict's 2 hours, not at every check
    describe('a removal being counted as the profile turns empty to others (review 4’s M1)', () => {
        const A = 't1_c1'
        const B = 't1_c2'
        const who = url => (url.includes(`/${A.slice(3)}`) ? A : url.includes(`/${B.slice(3)}`) ? B : '')
        // A, removed by a moderator before the first check: its thread signed
        // out without it. B public until the check at emptyAt, then deleted by
        // its author, so the profile signed out is in its empty state.
        const run = async ({ minutes, emptyAt = 1 }) => {
            local()[LIST] = { id: ID, items: [kept(B, { fromPage: true }), kept(A, { fromPage: true })] }
            local().items_u_alice = { [A]: record(A), [B]: record(B) }
            __getSyncStorage().approved_u_alice = Object.fromEntries(
                [A, B].map(id => [id, { c: Math.floor(CREATED / 1000), u: false, p: 't3_abc123' }]),
            )
            let gone = false
            reddit.ownComments = () => page(ownPage(gone ? [ownComment(A)] : [ownComment(B), ownComment(A)]))
            reddit.ownItem = url =>
                page(who(url) === A ? commentsPage(commentEl(A, USER), A) : commentsPage(commentEl(B, '[deleted]'), B))
            reddit.publicItem = url =>
                who(url) === A
                    ? res(200, commentsPage('', A))
                    : res(200, gone ? commentsPage('', B) : commentsPage(commentEl(B, USER), B))
            const readA = []
            const warned = []
            for (const m of minutes) {
                gone = m >= emptyAt
                reddit.publicComments = gone ? emptyStatePage('comments') : thingIdEl(B)
                await checkAt(T0 + m * MIN)
                const items = globalThis.fetch.mock.calls.filter(([url, init]) => kindOf(url, init) === 'public:item')
                if (items.some(([url]) => who(String(url)) === A)) readA.push(m)
                if (local().error_status === 'profile_publicly_empty') warned.push(m)
            }
            return { readA, warned }
        }
        const upTo = last => Array.from({ length: last + 1 }, (_, m) => m)

        it('read once, its cached removal then giving the warning at every check, and read again 2 hours on', async () => {
            const { readA, warned } = await run({ minutes: [...upTo(30), 119, 121, 122] })
            // Read at the first check, which starts its count; from the next,
            // the profile empty, its cached 'removed' gives the shadowban
            // answer with no read, until the verdict's 2 hours are up
            expect(readA).toEqual([0, 121])
            expect(warned).toEqual([...upTo(30).slice(1), 119, 121, 122])
            // Alerts paused while the warning is up, as for any empty profile
            expect(local().items_u_alice[A].r).toBe(1)
            expect(changes()).toEqual([])
        })

        it('checks 15 minutes apart: read at the first check, then 2 hours on', async () => {
            __getSyncStorage().options.interval = 15
            const { readA, warned } = await run({ minutes: upTo(12).map(k => k * 15), emptyAt: 15 })
            expect(readA).toEqual([0, 120])
            expect(warned).toEqual(
                upTo(12)
                    .slice(1)
                    .map(k => k * 15),
            )
            expect(changes()).toEqual([])
        })

        it('while the profile shows others the comment that is left, its removal is read at each check and told, as before', async () => {
            const { readA, warned } = await run({ minutes: upTo(10), emptyAt: Infinity })
            // A read at each check of its count, 3 to 5 of them, then told
            expect(readA).toEqual(upTo(readA.length - 1))
            expect(readA.length).toBeGreaterThanOrEqual(3)
            expect(readA.length).toBeLessThanOrEqual(5)
            expect(warned).toEqual([])
            expect(changes()).toEqual([[A, REMOVED]])
        })
    })

    // F5: a post marked removed on the pages goes first in the hourly turn of
    // posts' own pages, whatever its age, so its approval is told once its
    // card is off the first page
    describe('a held post, approved once newer posts have pushed it off the first page (F5)', () => {
        const APPROVED = 2
        const P = 't3_p100'
        const NEW = ['t3_p101', 't3_p102', 't3_p103']
        const postedAt = { [P]: T0, t3_p101: T0 + 10 * MIN, t3_p102: T0 + 20 * MIN, t3_p103: T0 + 30 * MIN }
        const livePost = id =>
            page(
                `<html><body><shreddit-post id="${id}" author="${USER}" post-title="A post"></shreddit-post></body></html>`,
            )
        const heldPost = id =>
            page(
                `<html><body><shreddit-post id="${id}" author="${USER}" post-title="A post">` +
                    '<div slot="post-removed-banner"><span>Post is awaiting moderator approval.</span></div></shreddit-post></body></html>',
            )
        const told = () => (local().notification_log || []).map(({ message }) => message)
        const idOf = url => 't3_' + (/comments\/([a-z0-9]+)\//.exec(url) || [])[1]
        let approveAt
        let olderPosts
        // Older posts removed for good, marked on the list (review 4's M5)
        let removedPosts
        const held = () => Date.now() < approveAt
        beforeEach(() => {
            approveAt = Infinity
            olderPosts = []
            removedPosts = []
            local()[LIST] = { id: ID, items: [kept('t1_a')] }
            // The posts tab: the newest 3 posted so far, and a cursor where more follow
            const cardOf = id =>
                olderPosts.includes(id) || removedPosts.includes(id)
                    ? ownPost(id, { created: T0 - 3 * 86400 * 1000, removed: removedPosts.includes(id) })
                    : ownPost(id, { created: postedAt[id], removed: id === P && held() })
            const posted = () => [...NEW].reverse().filter(id => Date.now() >= postedAt[id])
            const all = () => [...posted(), P, ...removedPosts, ...olderPosts]
            reddit.ownPosts = () => {
                const first = all().slice(0, 3)
                return page(
                    ownPage(first.map(cardOf), {
                        route: 'profile_posts',
                        ...(all().length > 3 && { after: first[2] }),
                    }),
                )
            }
            reddit.ownBatch = url => {
                const after = Buffer.from(
                    decodeURIComponent(new URL(url).searchParams.get('after') || ''),
                    'base64',
                ).toString()
                const rest = all().slice(all().indexOf(after) + 1)
                return page(`<faceplate-batch>${rest.map(cardOf).join('')}</faceplate-batch>`)
            }
            // Signed out, a held post doesn't show; once approved it does
            Object.defineProperty(reddit, 'publicPosts', {
                get: () => [...posted(), ...(held() ? [] : [P]), ...olderPosts].map(thingIdEl).join(''),
                configurable: true,
            })
            reddit.publicItem = url => livePost(idOf(url))
            reddit.ownItem = url =>
                (idOf(url) === P && held()) || removedPosts.includes(idOf(url))
                    ? heldPost(idOf(url))
                    : livePost(idOf(url))
        })
        const run = async checks => {
            const items = []
            for (let m = 0; m < checks; m++) {
                const made = await checkAt(T0 + m * MIN)
                for (const [url, init] of globalThis.fetch.mock.calls) {
                    if (kindOf(url, init) === 'own:item') items.push([m, idOf(url)])
                }
                expect(ownAddresses()).toBeLessThanOrEqual(2)
                expect(ownOf(made).length).toBeLessThanOrEqual(2)
            }
            return items
        }

        it('approved at minute 60: told at the hourly read after, as a notification', async () => {
            approveAt = T0 + 60 * MIN
            const items = await run(75)
            // Read at minute 1, held, and at 61, approved
            expect(items).toEqual([
                [1, P],
                [61, P],
            ])
            expect(changes()).toEqual([
                [P, REMOVED],
                [P, APPROVED],
            ])
            expect(listed(P)).not.toHaveProperty('is_robot_indexable')
            expect(told()).toEqual(['Your post in r/pics was removed.', 'Your post in r/pics was reapproved.'])
        })

        it('approved at minute 15, its card still on the first page: told at that refresh, though its own page said it was held at minute 1', async () => {
            approveAt = T0 + 15 * MIN
            const items = await run(20)
            expect(items).toEqual([[1, P]])
            expect(changes()).toEqual([
                [P, REMOVED],
                [P, APPROVED],
            ])
            expect(listed(P)).not.toHaveProperty('is_robot_indexable')
            expect(listed(P)).not.toHaveProperty('cardMark')
        })

        // The hour's read of a post has gone to another, so what's read of its own
        // page is what its count takes
        const byJson = { is_robot_indexable: false, removed_by_category: 'moderator' }
        const byCard = { is_robot_indexable: false, cardMark: true }
        const oldPage = id =>
            page(oldThread([], { post: id, postThing: oldPost(id, { author: USER, authorId: ID, title: 'A post' }) }))
        it.each([
            ['by the JSON, approved since, as its own page shows: not told', byJson, T0 + 15 * MIN, livePost, []],
            [
                "by the JSON, still removed, its own page in old Reddit's markup, which shows it as any other: told",
                byJson,
                Infinity,
                oldPage,
                [[P, REMOVED]],
            ],
            [
                'by its card, still removed, its own page saying nothing of it: told',
                byCard,
                Infinity,
                livePost,
                [[P, REMOVED]],
            ],
        ])(
            'its removal seen twice before the computer slept, marked %s',
            async (_, marks, approved, itsPage, expected) => {
                approveAt = approved
                const created_utc = Math.floor(postedAt[P] / 1000)
                local()[LIST].items.unshift(
                    kept(P, { created_utc, permalink: '/r/pics/comments/p100/a_title/', ...marks }),
                )
                local().items_u_alice[P] = { t: 'A post', o: 1, c: created_utc, n: 0, r: 2, s: 'pics' }
                local()[OWN_PAGES_KEY] = { user: USER, comments: {}, submitted: {}, seen: {}, postAt: T0 + 30 * MIN }
                reddit.ownItem = url => itsPage(idOf(url))
                // As many as the longest count still takes
                for (let m = 40; m <= 42; m++) await checkAt(T0 + m * MIN)
                expect(changes()).toEqual(expected)
            },
        )

        it('takes turns with the posts older than two days, each in turn', async () => {
            olderPosts = ['t3_k2', 't3_k1']
            local()[LIST].items.push(
                ...olderPosts.map(name =>
                    kept(name, {
                        created_utc: Math.floor((T0 - 3 * 86400 * 1000) / 1000),
                        permalink: `/r/pics/comments/${name.slice(3)}/a_title/`,
                    }),
                ),
            )
            const items = await run(5 * 60 + 5)
            // The older ones are on the list before the first check marks the
            // held post; from then, each kind in its turn, one read an hour
            expect(items.map(([, id]) => id)).toEqual(['t3_k2', P, 't3_k1', P, 't3_k2', P])
            for (let i = 1; i < items.length; i++) {
                expect(items[i][0] - items[i - 1][0]).toBeGreaterThanOrEqual(60)
                expect(items[i][0] - items[i - 1][0]).toBeLessThanOrEqual(61)
            }
        })

        it.each([3, 8])(
            '%i older posts removed for good, marked on the list: they take the older posts’ turn, and the approval at minute 60 is told at the marked turn after (review 4’s M5)',
            async k => {
                removedPosts = Array.from({ length: k }, (_, i) => `t3_${(1000000 - i).toString(36)}`)
                const created = Math.floor((T0 - 3 * 86400 * 1000) / 1000)
                local()[LIST].items.push(
                    ...removedPosts.map(name =>
                        kept(name, {
                            created_utc: created,
                            permalink: `/r/pics/comments/${name.slice(3)}/a_title/`,
                            fromPage: true,
                            is_robot_indexable: false,
                            cardMark: true,
                        }),
                    ),
                )
                // Their removals told long ago
                for (const name of removedPosts) {
                    local().items_u_alice[name] = { t: 'A post', o: 1, c: created, n: 0, r: 0, s: 'pics' }
                }
                __getSyncStorage().removed_u_alice = Object.fromEntries(
                    removedPosts.map(name => [name, { c: created, u: false }]),
                )
                approveAt = T0 + 60 * MIN
                const items = await run(130)
                // The first removed for good at 0, in the older posts' turn;
                // the held post, marked at 1, at 60 in the marked turn, which
                // finds it approved; and the next removed for good at 120
                expect(items).toEqual([
                    [0, removedPosts[0]],
                    [60, P],
                    [120, removedPosts[1]],
                ])
                expect(changes()).toEqual([
                    [P, REMOVED],
                    [P, APPROVED],
                ])
            },
            30000,
        )

        it('a post the JSON listed, held when it stopped answering, approved once off the first page: told at the hourly read after (review 4’s low 1)', async () => {
            // On the list from the JSON's last answer, so not first read on the pages
            local()[LIST].items.unshift(
                kept(P, { created_utc: Math.floor(postedAt[P] / 1000), permalink: '/r/pics/comments/p100/a_title/' }),
            )
            approveAt = T0 + 60 * MIN
            const items = await run(75)
            expect(listed(P)).not.toHaveProperty('fromPage')
            expect(items).toEqual([
                [1, P],
                [61, P],
            ])
            expect(changes()).toEqual([
                [P, REMOVED],
                [P, APPROVED],
            ])
            expect(told()).toEqual(['Your post in r/pics was removed.', 'Your post in r/pics was reapproved.'])
        })
    })
})

// Review 5's N1 and N2 on the person's own pages, signed out. N1: a comment
// the logged-out view has listed, now missing, is the removal case whatever
// its own page shows, so a page that says nothing is a failed read, read every
// half hour and never gated, and the warning comes as in round 4. N2: a page
// that loads and says nothing of a comment no view has listed is no failed
// read, the first load included.
describe("review 5's findings on the person's own pages, signed out", () => {
    beforeEach(() => {
        refuseJsonOnce()
        // A rest of 4 hours: no try of the JSON comes before minute 240
        onPagesSince(T0, 5)
    })
    const listed = name => remembered().items.find(item => item.name === name)
    const verdictOf = name => local().www_absent_item_verdicts?.[name]
    // Checks every interval minutes from T0 up to minutes: those that read a
    // comment's own page signed out, and those the "can't confirm" warning
    // was up at
    const run = async (minutes, interval = 1, from = 0) => {
        const reads = []
        const warned = []
        for (let m = from; m < minutes; m += interval) {
            const made = await checkAt(T0 + m * MIN)
            if (publicOf(made).includes('public:item')) reads.push(m)
            if (local().error_status === 'absent_verify_unavailable') warned.push(m)
        }
        return { reads, warned }
    }
    const every = (from, to, step) => Array.from({ length: Math.ceil((to - from) / step) }, (_, i) => from + i * step)

    // A comment in r/pics read from the person's pages, so of unknown class,
    // on the profile to everyone until minute 20, from then missing, as a
    // removal shows; its own page signed out Reddit's front page served in
    // its place (issue #14), which says nothing
    describe('a comment the logged-out view listed until minute 20, then missing, its own page saying nothing (N1)', () => {
        const C = 't1_cc'
        let shownUntil
        beforeEach(() => {
            shownUntil = T0 + 20 * MIN
            local()[LIST] = { id: ID, items: [kept('t1_a')] }
            local().items_u_alice = { t1_a: record('t1_a') }
            reddit.ownComments = () => page(ownPage([ownComment(C, { created: at(120) }), ownComment('t1_a')]))
            Object.defineProperty(reddit, 'publicComments', {
                get: () => (Date.now() < shownUntil ? thingIdEl(C) : '') + thingIdEl('t1_a'),
                configurable: true,
            })
            reddit.publicItem = () => res(200, FRONT_PAGE)
        })

        it.each([
            ['default settings', 1, false, 20, 140],
            ['every check chosen', 1, true, 20, 140],
            ['checks 15 minutes apart', 15, false, 30, 150],
        ])(
            '%s, 4 hours: read every half hour once missing, never gated, and the warning at the fifth, as in round 4',
            async (_, interval, everyCheck, first, warnedAt) => {
                __getSyncStorage().options.interval = interval
                if (everyCheck) local().own_pages_every_check = true
                const { reads, warned } = await run(240, interval)
                expect(reads).toEqual(every(first, 240, 30))
                expect(warned).toEqual(every(warnedAt, 240, interval))
                expect(listed(C)).toMatchObject({ fromPage: true, listedOut: true })
                // A failed read leaves the count of blank loads as it was
                expect(verdictOf(C)).toEqual(expect.objectContaining({ v: 'unknown' }))
                expect(verdictOf(C)).not.toHaveProperty('h')
                expect(verdictOf(C)).not.toHaveProperty('q')
                expect(changes()).toEqual([])
            },
            30000,
        )

        it('the front page only from minute 15 to 65, then its thread without it: told at the read after, as in round 4', async () => {
            reddit.publicItem = () =>
                Date.now() < T0 + 65 * MIN ? res(200, FRONT_PAGE) : res(200, commentsPage('', C))
            let toldAt
            for (let m = 0; m < 150 && toldAt === undefined; m++) {
                await checkAt(T0 + m * MIN)
                if (changes().length) toldAt = m
            }
            expect(changes()).toEqual([[C, REMOVED]])
            // Read at 20, 50 and 80, its removal counted from 80, once its tab
            // has shown it again (read every 5 minutes), 3 to 5 checks
            expect(toldAt).toBeGreaterThanOrEqual(82)
            expect(toldAt).toBeLessThanOrEqual(90)
        }, 30000)

        it('its mark stays on the list through the checks, written once, and goes with the comment', async () => {
            const set = vi.spyOn(browserMock.storage.local, 'set')
            await run(25)
            const writes = set.mock.calls.filter(([items]) => LIST in items)
            // Once as the first check adds the comment, once as the logged-out
            // view marks it, and never again while nothing changes
            expect(writes).toHaveLength(2)
            expect(writes[1][0][LIST].items.find(item => item.name === C)).toMatchObject({ listedOut: true })
            expect(listed(C)).toMatchObject({ listedOut: true })
            // Deleted by its author: gone from their tab, so from the list
            reddit.ownComments = () => page(ownPage([ownComment('t1_a')]))
            await checkAt(T0 + 25 * MIN)
            expect(listed(C)).toBeUndefined()
        })

        it('its marks stay on the list as the pages are read again, out of what monitoring gets of it', async () => {
            vi.setSystemTime(T0)
            const token = 'cd'.repeat(16)
            local()[LIST] = {
                id: ID,
                items: [
                    kept(C, {
                        created_utc: Math.floor(at(120) / 1000),
                        fromPage: true,
                        listedOut: true,
                        listedBy: token,
                    }),
                    kept('t1_a', { listedOut: true }),
                ],
            }
            local().items_u_alice[C] = record(C, { created: at(120) })
            const check = await readOwnPages({
                user: USER,
                reads: 0,
                counting: new Set(),
                records: local().items_u_alice,
                stillGo: async () => true,
            })
            expect(check.listing.map(item => item.name)).toEqual(['t1_a', C])
            for (const item of check.listing) {
                expect(item).not.toHaveProperty('listedOut')
                expect(item).not.toHaveProperty('listedBy')
            }
            expect(listed(C)).toMatchObject({ fromPage: true, listedOut: true, listedBy: token })
            expect(listed('t1_a')).toMatchObject({ listedOut: true })
        })

        it('one gated before any view listed it, then listed and missing again: its gated verdict counts for nothing, and it is read every half hour', async () => {
            // On the list from before, never listed, gated 10 minutes ago, as
            // round 5 left it and any list kept before this round (no mark)
            local()[LIST].items.unshift(kept(C, { created_utc: Math.floor(at(120) / 1000), fromPage: true }))
            local().items_u_alice[C] = record(C, { created: at(120) })
            local().www_absent_item_verdicts = { [C]: { v: 'unknown', t: T0 - 10 * MIN, h: 1, q: 2 } }
            const { reads, warned } = await run(150)
            expect(reads).toEqual([20, 50, 80, 110, 140])
            expect(warned[0]).toBe(140)
            expect(verdictOf(C)).not.toHaveProperty('h')
        }, 30000)

        it('never listed, as by a list kept before this round: gated after two loads, as round 5 had it', async () => {
            local()[LIST].items.unshift(kept(C, { created_utc: Math.floor(at(120) / 1000), fromPage: true }))
            local().items_u_alice[C] = record(C, { created: at(120) })
            shownUntil = 0
            const { reads, warned } = await run(150)
            expect(reads).toEqual([0, 30])
            expect(warned).toEqual([])
            expect(verdictOf(C)).toMatchObject({ v: 'unknown', h: 1, q: 2 })
            expect(listed(C)).not.toHaveProperty('listedOut')
        }, 30000)
    })

    // Comments in r/nsfwx no view lists, each page an over-18 gate it doesn't
    // know (made up, as review 4's M4 tests have it), and t1_x1 in r/pics, also
    // missing, its page refused
    describe('blank loads of comments no view has listed, beside reads refused (N2)', () => {
        const GATE =
            '<!DOCTYPE html><html><body><shreddit-app><xpromo-age-container><h1>You must be 18+ to view this community</h1>' +
            '</xpromo-age-container></shreddit-app></body></html>'
        const X = 't1_x1'
        const ZZ = 't1_zz'
        let tab
        beforeEach(() => {
            __getSyncStorage().options.interval = 15
            local().own_pages_every_check = true
            local()[LIST] = { id: ID, items: [kept('t1_a')] }
            local().items_u_alice = { t1_a: record('t1_a') }
            // What the person's tab shows, by the minute
            tab = () => [X]
            reddit.ownComments = () =>
                page(
                    ownPage([
                        ...tab(Math.round((Date.now() - T0) / MIN)).map(id =>
                            ownComment(id, id === ZZ ? { created: at(3), subreddit: 'nsfwx', post: 't3_def456' } : {}),
                        ),
                        ownComment('t1_a'),
                    ]),
                )
            reddit.publicComments = thingIdEl('t1_a')
            reddit.publicItem = url => (url.includes('/x1') ? blockPage() : res(200, GATE))
        })
        const streak = () => local().absent_verify_consecutive_failures

        it("a check whose only read is a first blank load is no failed check, and leaves another's count where it was", async () => {
            tab = m => (m >= 15 ? [ZZ, X] : [X])
            await checkAt(T0)
            expect(streak()).toBe(1)
            await checkAt(T0 + 15 * MIN)
            expect(verdictOf(ZZ)).toMatchObject({ v: 'unknown', q: 1 })
            expect(streak()).toBe(1)
            await checkAt(T0 + 30 * MIN)
            expect(streak()).toBe(2)
            // Its second, gated, with X's read waiting
            await checkAt(T0 + 45 * MIN)
            expect(verdictOf(ZZ)).toMatchObject({ v: 'unknown', h: 1, q: 2 })
            expect(streak()).toBe(2)
        })

        it("another comment's reads refused till the warning, then deleted by its author as a new one's page first loads blank: the warning goes at that check", async () => {
            tab = m => (m >= 135 ? [ZZ] : [X])
            const { warned } = await run(150, 15)
            expect(warned).toEqual([120])
            expect(verdictOf(ZZ)).toMatchObject({ v: 'unknown', q: 1 })
            expect(streak()).toBeUndefined()
            expect(local().error_status).toBeUndefined()
        }, 30000)
    })
})
