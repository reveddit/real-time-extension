// The person's own list as monitoring's check last found it, and the count of
// checks in a row that Reddit refused it (own-pages.ts, step 4 of
// PLAN-IF-JSON-CLOSES-2026-12.md). Each answer to a check's read of the list
// counts as refused, says nothing, or ends the count, whether the Reddit tab
// read it or the stored cookies did. A good list is kept, written only when it
// changes, and a refusal never overwrites it. One thing changes what the check
// does: once the list has had items, an empty one under the name the login
// check gave is no news, not a clean pass.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage, __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { json, res, blockPage, untilAborted } from '../mocks/responses.js'
import { cookie, fill, cookiesApi } from '../mocks/cookies.js'
import { thingIdEl, emptyStatePage } from '../mocks/public-profile.js'
import { getDiagEntries } from '../mocks/diag-entries.js'
import { checkForChanges } from '../../src/src/monitoring'
import { getUserInit, OWN_ITEMS_CHECK_KEY, CLEAN_CYCLE_KEY } from '../../src/src/storage'
import { getItemsCheckStatus } from '../../src/src/lookup-status'
import { formatDiagStatus } from '../../src/src/diag-status'
import { lookupItemsByLoggedInUserWithAuth } from '../../src/src/reddit-auth'
import { WWW_FETCH_TIMEOUT_MS, _resetLoggedInFetchState } from '../../src/src/logged-in-fetch'
import { clearDiagLog } from '../../src/src/diaglog'
import { COLLAPSE_CHECKS_KEY } from '../../src/src/collapse-check'
import {
    GOOD,
    OWN_LIST_MAX,
    OWN_LIST_REFUSALS_KEY,
    OWN_PAGES_KEY,
    noteOwnListAnswer,
    ownListKey,
    ownListRefusal,
} from '../../src/src/own-pages'

const USER = 'alice'
const NOW = Math.floor(Date.now() / 1000)
const LIST = ownListKey(USER)

// An item of the person's own, as Reddit's JSON gives it
const mine = (name, extra = {}) => ({
    name,
    author: USER,
    author_fullname: 't2_alice1',
    created_utc: NOW - 600,
    permalink: `/r/pics/comments/post1/t/${name.slice(3)}/`,
    body: 'words',
    link_id: 't3_post1',
    ...extra,
})
const children = items => items.map(data => ({ kind: data.name.slice(0, 2), data }))
const listing = items => json(200, { kind: 'Listing', data: { after: null, children: children(items) } })
// The same item as the remembered list keeps it
const kept = (name, extra = {}) => ({
    name,
    created_utc: NOW - 600,
    permalink: `/r/pics/comments/post1/t/${name.slice(3)}/`,
    ...extra,
})
const REMEMBERED = { id: 't2_alice1', items: [kept('t1_old', { created_utc: NOW - 7200 })] }
// A page in place of the JSON, as a challenge comes: it can't be read as JSON
const page = () => ({
    ...res(200, '<html><body>a page</body></html>', 'text/html'),
    json: async () => {
        throw new SyntaxError(`Unexpected token '<', "<html><bod"... is not valid JSON`)
    },
})

// Reddit as each test sets it: the login check's answer, the own list's (the
// stored cookies' read of it) and the logged-out profile the check compares
let reddit
const answerReddit = () =>
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url, init) => {
            const { pathname } = new URL(url)
            if (pathname === '/api/me.json') return reddit.login()
            if (pathname === '/user/me.json') return reddit.list(url, init)
            if (pathname.startsWith(`/user/${USER}/comments`)) return res(200, reddit.profile)
            if (pathname.startsWith(`/user/${USER}/submitted`)) return res(200, emptyStatePage('posts'))
            return blockPage()
        }),
    )
const ownListReads = () => globalThis.fetch.mock.calls.filter(([url]) => String(url).includes('/user/me.json'))

// A Reddit tab whose content script answers the listing message with answer()
const openTab = answer => {
    vi.spyOn(chrome.tabs, 'query').mockImplementation((query, callback) =>
        callback(String(query?.url).includes('*://*.reddit.com/*') ? [{ id: 1, url: 'https://www.reddit.com/' }] : []),
    )
    vi.spyOn(browserMock.tabs, 'sendMessage').mockImplementation(async (id, message) => {
        if (message?.action === 'get-logged-in-user-items') return answer()
        throw new Error('Could not establish connection. Receiving end does not exist.')
    })
}

// One check, to its end: its work goes on after checkForChanges returns. A
// backoff a 429 started is ended, so the next check runs.
const check = async () => {
    const sync = __getSyncStorage()
    delete sync.last_check
    await checkForChanges()
    await vi.waitFor(() => expect(sync.last_check).toBeDefined(), { timeout: 5000 })
    delete __getLocalStorage().rate_limit_until
}
const counted = () => __getLocalStorage()[OWN_LIST_REFUSALS_KEY]
const remembered = () => __getLocalStorage()[LIST]
const ownListLines = async () =>
    (await getDiagEntries()).map(entry => entry.m).filter(line => line.includes('own list'))

const OPTIONS = {
    removal_status: { track: true },
    lock_status: { track: true },
    // No thread reads, which would leave out a check's login check (stand-in)
    collapse_status: { track: false },
}

beforeEach(async () => {
    __resetStorage(
        {
            options: structuredClone(OPTIONS),
            user_subscriptions: {},
            other_subscriptions: {},
            ...structuredClone(getUserInit(USER)),
        },
        { last_logged_in_user: USER },
    )
    fill([cookie('reddit_session', 'S1')])
    browserMock.cookies = cookiesApi
    // A check with a Reddit tab open saves the cookie snapshot
    globalThis.chrome.cookies = { getAll: (query, callback) => callback([]) }
    _resetLoggedInFetchState()
    await clearDiagLog()
    reddit = {
        login: () => json(200, { data: { name: USER } }),
        list: () => listing([mine('t1_a')]),
        profile: thingIdEl('t1_a'),
    }
    answerReddit()
})

afterEach(() => {
    vi.useRealTimers()
    delete browserMock.cookies
    delete globalThis.chrome.cookies
})

// --- The refusal table ---

// A count already running, so each row shows it grows, stays or ends
const RUNNING = { n: 2, since: 1000, why: 'earlier' }

// Runs one check with the row's answer, then reads what the count and the
// remembered list did. effect: { counts: why }, 'leaves' or 'ends'. A row
// with remembered: null starts with no remembered list.
const runRow = async ({ effect, remembered: before = REMEMBERED }) => {
    __getLocalStorage()[OWN_LIST_REFUSALS_KEY] = { ...RUNNING }
    if (before) __getLocalStorage()[LIST] = structuredClone(before)
    await check()
    if (effect === 'ends') {
        expect(counted()).toBeUndefined()
        return
    }
    expect(counted()).toEqual(
        effect === 'leaves' ? RUNNING : { n: 3, since: 1000, why: effect.counts, at: expect.any(Number) },
    )
    // A refusal, or an answer that says nothing, never writes the list
    expect(remembered()).toEqual(before ?? undefined)
}

describe('the stored cookies’ read of the own list, with no Reddit tab', () => {
    it.each([
        ['a 401', () => res(401, ''), { counts: '401' }],
        ['a 403 with JSON', () => json(403, { message: 'Forbidden', error: 403 }), { counts: '403' }],
        ["the edge's block page, a 403 in both cache modes", blockPage, { counts: '403' }],
        ['a 404', () => json(404, { message: 'Not Found', error: 404 }), { counts: '404' }],
        ['a 410', () => json(410, { message: 'Gone', error: 410 }), { counts: '410' }],
        ["a 200 that isn't JSON", page, { counts: 'not JSON' }],
        ['JSON with no list', () => json(200, {}), { counts: 'no list' }],
        [
            'a list whose items name nobody',
            () => listing([{ name: 't1_x', created_utc: NOW }]),
            { counts: 'names nobody' },
        ],
        [
            'a list whose items all read [deleted]',
            () => listing([mine('t1_x', { author: '[deleted]' })]),
            { counts: 'names nobody' },
        ],
        ['an empty list after a good list with items', () => listing([]), { counts: 'empty list' }],
        ["another account's list", () => listing([mine('t1_x', { author: 'bob' })]), 'leaves'],
        ['a 500', () => res(500, ''), 'leaves'],
        ['a 503', () => res(503, ''), 'leaves'],
        ['a 429', () => res(429, ''), 'leaves'],
        ['no answer: the network fails', () => Promise.reject(new TypeError('Failed to fetch')), 'leaves'],
    ])('%s', async (_, answer, effect) => {
        reddit.list = answer
        await runRow({ effect })
    })

    it("the person's own list ends the count and is kept", async () => {
        await runRow({ effect: 'ends' })
        expect(remembered()).toEqual({ id: 't2_alice1', items: [kept('t1_a')], marks: true })
    })

    it('an empty list ends the count when no good list had items, and is kept as the last good list', async () => {
        reddit.list = () => listing([])
        await runRow({ effect: 'ends', remembered: null })
        expect(remembered()).toEqual({ id: '', items: [], marks: true })
    })

    it('a read the deadline cuts off says nothing', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        reddit.list = (url, init) => untilAborted(init?.signal)
        __getLocalStorage()[OWN_LIST_REFUSALS_KEY] = { ...RUNNING }
        __getLocalStorage()[LIST] = structuredClone(REMEMBERED)
        const sync = __getSyncStorage()
        delete sync.last_check
        await checkForChanges()
        await vi.waitFor(() => expect(ownListReads().length).toBeGreaterThan(0))
        await vi.advanceTimersByTimeAsync(WWW_FETCH_TIMEOUT_MS)
        await vi.waitFor(() => expect(sync.last_check).toBeDefined(), { timeout: 5000 })
        expect(counted()).toEqual(RUNNING)
        expect(remembered()).toEqual(REMEMBERED)
        // The error the check hands on from that read
        const failed = lookupItemsByLoggedInUserWithAuth().catch(error => error)
        await vi.advanceTimersByTimeAsync(WWW_FETCH_TIMEOUT_MS)
        expect(ownListRefusal(String((await failed).message))).toBe(null)
    })
})

describe("the Reddit tab's read of the own list", () => {
    // The stored cookies' read that follows a failed tab read says nothing here,
    // so the tab's answer decides
    beforeEach(() => {
        reddit.list = () => res(503, '')
    })

    it.each([
        ['a 401', { error: 'HTTP error! status: 401' }, { counts: '401' }],
        ['a 403', { error: 'HTTP error! status: 403' }, { counts: '403' }],
        ['a 404', { error: 'HTTP error! status: 404' }, { counts: '404' }],
        ['a 410', { error: 'HTTP error! status: 410' }, { counts: '410' }],
        [
            "a 200 that isn't JSON, in Chrome's and Edge's words",
            { error: `Unexpected token '<', "<!DOCTYPE "... is not valid JSON` },
            { counts: 'not JSON' },
        ],
        [
            "a 200 that isn't JSON, in Firefox's words",
            { error: 'JSON.parse: unexpected character at line 1 column 1 of the JSON data' },
            { counts: 'not JSON' },
        ],
        ['JSON with no list', { error: 'reddit data is not defined' }, { counts: 'no list' }],
        ['a 500', { error: 'HTTP error! status: 500' }, 'leaves'],
        ['a 429', { error: 'HTTP error! status: 429' }, 'leaves'],
        ["no answer, in Chrome's words", { error: 'Failed to fetch' }, 'leaves'],
        ["no answer, in Firefox's words", { error: 'NetworkError when attempting to fetch resource.' }, 'leaves'],
        ['nothing at all from the tab', undefined, 'leaves'],
    ])('%s', async (_, answer, effect) => {
        openTab(async () => answer)
        await runRow({ effect })
    })

    it("a 429 sends no stored cookies' read after it", async () => {
        openTab(async () => ({ error: 'HTTP error! status: 429' }))
        await check()
        expect(ownListReads()).toEqual([])
    })

    it("the person's own list ends the count and is kept", async () => {
        openTab(async () => children([mine('t1_a')]))
        await runRow({ effect: 'ends' })
        expect(remembered()).toEqual({ id: 't2_alice1', items: [kept('t1_a')], marks: true })
    })

    it("a refusal, then the stored cookies' read of the person's own list: the good answer decides", async () => {
        openTab(async () => ({ error: 'HTTP error! status: 403' }))
        reddit.list = () => listing([mine('t1_a')])
        await runRow({ effect: 'ends' })
    })

    it("a tab that can't answer, then the stored cookies' read refused: the refusal counts", async () => {
        openTab(async () => {
            throw new Error('Could not establish connection. Receiving end does not exist.')
        })
        reddit.list = () => json(403, { message: 'Forbidden', error: 403 })
        await runRow({ effect: { counts: '403' } })
    })

    it("a refusal, then the stored cookies' read refused too: one check counts once", async () => {
        openTab(async () => ({ error: 'HTTP error! status: 403' }))
        reddit.list = () => json(404, { message: 'Not Found', error: 404 })
        await runRow({ effect: { counts: '403' } })
    })
})

describe('the login check, and a list read under the remembered name', () => {
    it.each([
        [
            'the login check names nobody while the browser holds the login cookie',
            () => {
                reddit.login = () => json(200, {})
            },
            { counts: 'names nobody' },
        ],
        [
            'the login check refused, and the list refused too',
            () => {
                reddit.login = blockPage
                reddit.list = blockPage
            },
            { counts: '403' },
        ],
        [
            'the login check refused, and an empty list after a good list with items',
            () => {
                reddit.login = blockPage
                reddit.list = () => listing([])
            },
            { counts: 'empty list' },
        ],
        [
            'the login check refused, and an empty list when no good list had items',
            () => {
                reddit.login = blockPage
                reddit.list = () => listing([])
            },
            'leaves',
            null,
        ],
        [
            'no login cookie: nothing is asked, and nothing counts',
            () => {
                fill([])
            },
            'leaves',
        ],
    ])('%s', async (_, setup, effect, before = REMEMBERED) => {
        setup()
        await runRow({ effect, remembered: before })
    })

    it("the login check refused, and the person's own list: the count ends", async () => {
        reddit.login = blockPage
        await runRow({ effect: 'ends' })
        expect(remembered()).toEqual({ id: 't2_alice1', items: [kept('t1_a')], marks: true })
    })

    it('a refusal while the browser holds no login cookie is not counted, but a good answer still ends a count', async () => {
        fill([])
        __getLocalStorage()[OWN_LIST_REFUSALS_KEY] = { ...RUNNING }
        await noteOwnListAnswer({ refused: '403' })
        expect(counted()).toEqual(RUNNING)
        await noteOwnListAnswer(GOOD)
        expect(counted()).toBeUndefined()
        fill([cookie('reddit_session', 'S1')])
        await noteOwnListAnswer({ refused: '403' })
        expect(counted()).toMatchObject({ n: 1, why: '403' })
    })
})

// A thread read due, so the check goes by the remembered name and its list
// has to confirm it, or Reddit is asked after all (monitoring.ts getStandInUser)
describe('a check that leaves out its login check for a thread page', () => {
    beforeEach(() => {
        __getSyncStorage().options.collapse_status = { track: true }
        __getLocalStorage()[COLLAPSE_CHECKS_KEY] = {
            user: USER,
            next: Date.now() - 1000,
            asked: true,
            reads: {},
            found: {},
            misses: 0,
            restsUntil: 0,
            loaded: 0,
        }
    })
    const askedAfterAll = async () =>
        (await getDiagEntries()).filter(entry => entry.m.includes('so Reddit is asked after all')).length

    it('counts an empty list once, as refused after a good list with items, and never writes it', async () => {
        reddit.list = () => listing([])
        await runRow({ effect: { counts: 'empty list' } })
        expect(await askedAfterAll()).toBe(1)
    })

    it("counts nothing for another account's list, and never writes it", async () => {
        reddit.list = () => listing([mine('t1_x', { author: 'bob' })])
        await runRow({ effect: 'leaves' })
        expect(await askedAfterAll()).toBe(1)
    })

    it("counts a check once when the tab's refusal comes before a list that doesn't confirm the name", async () => {
        openTab(async () => ({ error: 'HTTP error! status: 403' }))
        reddit.list = () => listing([mine('t1_x', { author: 'bob' })])
        await runRow({ effect: { counts: '403' } })
        expect(await askedAfterAll()).toBe(1)
    })

    it("keeps the person's own list, which confirms the name", async () => {
        await runRow({ effect: 'ends' })
        expect(await askedAfterAll()).toBe(0)
        expect(remembered().items.map(item => item.name)).toEqual(['t1_a'])
    })
})

// --- The count ---

describe('the refused checks in a row', () => {
    it('grow with each refused check, are left by one that says nothing, and end only with a good answer', async () => {
        reddit.list = blockPage
        for (let i = 0; i < 10; i++) await check()
        const { since, at } = counted()
        expect(counted()).toEqual({ n: 10, since, why: '403', at })
        expect(at).toBeGreaterThanOrEqual(since)
        reddit.list = () => res(503, '')
        for (let i = 0; i < 3; i++) await check()
        expect(counted()).toEqual({ n: 10, since, why: '403', at })
        reddit.list = () => json(404, { message: 'Not Found', error: 404 })
        await check()
        expect(counted()).toEqual({ n: 11, since, why: '404', at: expect.any(Number) })
        expect(counted().at).toBeGreaterThanOrEqual(at)
        reddit.list = () => listing([mine('t1_a')])
        await check()
        expect(counted()).toBeUndefined()
    })

    // The saved log goes into bug reports, and checks run every minute
    it('write a saved line when a count starts, when its reason changes and when it ends, not one a check', async () => {
        reddit.list = blockPage
        for (let i = 0; i < 10; i++) await check()
        reddit.list = () => json(404, { message: 'Not Found', error: 404 })
        for (let i = 0; i < 10; i++) await check()
        reddit.list = () => listing([mine('t1_a')])
        for (let i = 0; i < 3; i++) await check()
        expect(await ownListLines()).toEqual([
            '[reveddit] own list refused (403); refused checks in a row: 1',
            '[reveddit] own list refused (404); refused checks in a row: 11',
            '[reveddit] own list: a good answer after 20 refused checks in a row',
        ])
    })
})

// --- The remembered list ---

describe('the remembered list', () => {
    it("keeps the newest 100 of the person's own items, each with its date, permalink and marks, and the account's id", async () => {
        const items = Array.from({ length: OWN_LIST_MAX + 5 }, (_, i) =>
            mine(`t1_m${i}`, { created_utc: NOW - 1000 + i }),
        )
        const marked = {
            over_18: true,
            quarantine: true,
            subreddit_type: 'private',
            locked: true,
            removed_by_category: 'moderator',
            is_robot_indexable: false,
        }
        const unmarked = {
            over_18: false,
            quarantine: false,
            subreddit_type: 'public',
            locked: false,
            removed_by_category: null,
            is_robot_indexable: true,
        }
        const newest = OWN_LIST_MAX + 4
        Object.assign(items[newest], marked)
        Object.assign(items[newest - 1], unmarked)
        // An item of another account's that came in the list
        const theirs = mine('t1_bobs', { author: 'bob', created_utc: NOW })
        reddit.list = () => listing([...items].reverse().concat(theirs))
        reddit.profile = items.map(item => thingIdEl(item.name)).join('')
        await check()
        const list = remembered()
        expect(list.id).toBe('t2_alice1')
        expect(list.items).toHaveLength(OWN_LIST_MAX)
        expect(list.items[0]).toEqual(kept(`t1_m${newest}`, { created_utc: NOW - 1000 + newest, ...marked }))
        expect(list.items[1]).toEqual(kept(`t1_m${newest - 1}`, { created_utc: NOW - 1000 + newest - 1 }))
        expect(list.items.at(-1).name).toBe('t1_m5')
        expect(list.items.map(item => item.name)).not.toContain('t1_bobs')
    })

    it("keeps the account's id when a later list gives none", async () => {
        __getLocalStorage()[LIST] = structuredClone(REMEMBERED)
        reddit.list = () => listing([mine('t1_a', { author_fullname: undefined })])
        await check()
        expect(remembered()).toEqual({ id: 't2_alice1', items: [kept('t1_a')], marks: true })
    })

    it('is written only when something in it changes', async () => {
        const writes = []
        const set = browserMock.storage.local.set
        vi.spyOn(browserMock.storage.local, 'set').mockImplementation((items, ...rest) => {
            if (LIST in items) writes.push(items[LIST])
            return set.call(browserMock.storage.local, items, ...rest)
        })
        for (let i = 0; i < 3; i++) await check()
        expect(writes).toHaveLength(1)
        // A mark
        reddit.list = () => listing([mine('t1_a', { locked: true })])
        for (let i = 0; i < 3; i++) await check()
        expect(writes).toHaveLength(2)
        // A new item, and a body that changed, which the list doesn't keep
        reddit.list = () =>
            listing([mine('t1_b', { created_utc: NOW - 60 }), mine('t1_a', { locked: true, body: 'new' })])
        reddit.profile = thingIdEl('t1_a') + thingIdEl('t1_b')
        for (let i = 0; i < 3; i++) await check()
        expect(writes).toHaveLength(3)
        expect(writes.at(-1).items.map(item => item.name)).toEqual(['t1_b', 't1_a'])
    })

    it('is never overwritten by a refusal, and the next good list replaces it', async () => {
        __getLocalStorage()[LIST] = structuredClone(REMEMBERED)
        for (const answer of [
            blockPage,
            page,
            () => json(200, {}),
            () => listing([]),
            () => listing([{ name: 't1_x', created_utc: NOW }]),
            () => listing([mine('t1_x', { author: 'bob' })]),
            () => res(503, ''),
        ]) {
            reddit.list = answer
            await check()
            expect(remembered()).toEqual(REMEMBERED)
        }
        reddit.list = () => listing([mine('t1_a')])
        await check()
        expect(remembered()).toEqual({ id: 't2_alice1', items: [kept('t1_a')], marks: true })
    })
})

// --- An empty list under the name the login check gave ---

// Once the list has had items, an empty one says nothing of them, so the
// check takes it as no news, as it takes an empty list in grace mode
// (monitoring.ts checkListing): counted as refused, with nothing marked
// checked, no warning cleared, the collapse checks left as they were and the
// remembered list kept. With no good list with items before it, it's a clean
// pass, as for someone who has posted nothing.
describe('an empty list under the name the login check gave', () => {
    const HOUR = 3600 * 1000
    // A good check two hours before, with failed checks since, as the status
    // line reads them, and their warning
    const running = t => ({
        error_status: 'checks_failing',
        check_consecutive_failures: 6,
        [OWN_ITEMS_CHECK_KEY]: { user: USER, ok: t - 2 * HOUR, failing: t - HOUR },
        [CLEAN_CYCLE_KEY]: t - 2 * HOUR,
    })
    // The status line, as the popup and the options page show it (background.ts
    // get-diag-status), its ⚠ written before it
    const statusLine = async now => {
        const line = formatDiagStatus(
            { lastCheck: __getSyncStorage().last_check, ...(await getItemsCheckStatus()) },
            now,
        )
        return line.warning ? `⚠ ${line.text}` : line.text
    }
    const ONE_OLD = {
        user: USER,
        asked: true,
        reads: { t1_old: { t: 0, r: 'open', tries: 0 } },
        found: { t1_old: 0 },
        orphaned: {},
        misses: 0,
        restsUntil: 0,
        loaded: 0,
    }
    // Comment t1_old found collapsed and not told yet, as the remembered list has it
    const collapseChecks = (t, next) => ({
        ...ONE_OLD,
        next,
        reads: { t1_old: { ...ONE_OLD.reads.t1_old, t: t - 2 * HOUR } },
        found: { t1_old: t - HOUR },
        loaded: t - 2 * HOUR,
    })

    // One check at time t, from the running state, with the remembered list
    // before and the collapse checks given
    const runAt = async (t, before, checks) => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(t)
        __resetStorage(
            {
                options: { ...structuredClone(OPTIONS), ...(checks && { collapse_status: { track: true } }) },
                user_subscriptions: {},
                other_subscriptions: {},
                ...structuredClone(getUserInit(USER)),
                last_check: Math.floor(t / 1000) - 600,
            },
            {
                last_logged_in_user: USER,
                ...running(t),
                ...(before && { [LIST]: structuredClone(before) }),
                ...(checks && { [COLLAPSE_CHECKS_KEY]: structuredClone(checks) }),
            },
        )
        _resetLoggedInFetchState()
        await clearDiagLog()
        reddit.list = () => listing([])
        globalThis.fetch.mockClear()
        const lineBefore = await statusLine(t)
        await check()
        const requests = globalThis.fetch.mock.calls.map(([url]) => new URL(url).pathname)
        const { [OWN_LIST_REFUSALS_KEY]: refusals, [LIST]: list, ...local } = structuredClone(__getLocalStorage())
        for (const key of Object.keys(local)) if (key.startsWith('diag_')) delete local[key]
        return {
            refusals,
            list,
            requests,
            local,
            sync: structuredClone(__getSyncStorage()),
            lineBefore,
            lineAfter: await statusLine(t),
        }
    }
    // The person's own comments page, asked about once
    const ASKED = `/user/${USER}/comments/`
    // What a clean pass writes, and the no-news check doesn't
    const marks = ['error_status', 'check_consecutive_failures', OWN_ITEMS_CHECK_KEY, CLEAN_CYCLE_KEY]
    const unmarked = local => Object.fromEntries(Object.entries(local).filter(([key]) => !marks.includes(key)))
    // The items and the cycle marked checked from t on: vi.waitFor moves the
    // faked clock on as it waits
    const markedFrom = (local, t) => {
        expect(local[OWN_ITEMS_CHECK_KEY]).toEqual({ user: USER, ok: expect.any(Number) })
        expect(local[OWN_ITEMS_CHECK_KEY].ok).toBeGreaterThanOrEqual(t)
        expect(local[CLEAN_CYCLE_KEY]).toBeGreaterThanOrEqual(t)
    }

    it('after a good list with items, is no news: counted as refused, nothing marked checked, no warning cleared, the list kept', async () => {
        const t = Date.now() + 3 * HOUR
        const without = await runAt(t, null)
        const after = await runAt(t, REMEMBERED)
        expect(after.refusals).toEqual({ n: 1, since: expect.any(Number), why: 'empty list', at: expect.any(Number) })
        expect(after.refusals.since).toBeGreaterThanOrEqual(t)
        expect(after.list).toEqual(REMEMBERED)
        // The same two requests, the login check and the list, and, the first
        // time, whether they deleted everything (own_list_deleted.test.js):
        // their comments page, which names no reader here, so it says nothing
        expect(without.requests).toEqual(['/api/me.json', '/user/me.json'])
        expect(after.requests).toEqual([...without.requests, ASKED])
        // The warning and the failed checks' count stay up
        expect(after.local.error_status).toBe('checks_failing')
        expect(after.local.check_consecutive_failures).toBe(6)
        // Nothing is marked checked: not the items, not the cycle
        expect(after.local[OWN_ITEMS_CHECK_KEY]).toEqual(running(t)[OWN_ITEMS_CHECK_KEY])
        expect(after.local[CLEAN_CYCLE_KEY]).toBe(running(t)[CLEAN_CYCLE_KEY])
        // so the status line's times don't move
        expect(after.lineBefore).toMatch(/^⚠ last check /)
        expect(after.lineAfter).toBe(after.lineBefore)
        // The cycle still ends, as every cycle does, grace mode's too
        expect(after.sync.last_check).toBeGreaterThanOrEqual(Math.floor(t / 1000))
        // Everything else is as a clean pass leaves it
        const { [OWN_PAGES_KEY]: pages, ...rest } = unmarked(after.local)
        expect(rest).toEqual(unmarked(without.local))
        expect(pages.emptyAt).toBeGreaterThanOrEqual(t)
        expect(after.sync).toEqual(without.sync)
        // A clean pass, as before: the warning and the count end, the items
        // and the cycle are marked checked, and the status line moves on
        expect(without.refusals).toBeUndefined()
        expect(without.local.error_status).toBeUndefined()
        expect(without.local.check_consecutive_failures).toBeUndefined()
        markedFrom(without.local, t)
        expect(without.lineAfter).not.toBe(without.lineBefore)
    })

    it("is no news when the Reddit tab's read gives it too", async () => {
        openTab(async () => [])
        const t = Date.now() + 3 * HOUR
        const after = await runAt(t, REMEMBERED)
        expect(after.requests).toEqual(['/api/me.json', ASKED])
        expect(after.refusals).toMatchObject({ n: 1, why: 'empty list' })
        expect(after.list).toEqual(REMEMBERED)
        expect(after.local.error_status).toBe('checks_failing')
        expect(after.local[OWN_ITEMS_CHECK_KEY]).toEqual(running(t)[OWN_ITEMS_CHECK_KEY])
        expect(after.lineAfter).toBe(after.lineBefore)
    })

    it("isn't taken for an answer that isn't a list, which fails the check as before", async () => {
        openTab(async () => ({}))
        const t = Date.now() + 3 * HOUR
        const after = await runAt(t, REMEMBERED)
        expect(after.refusals).toMatchObject({ n: 1, why: 'no list' })
        expect(after.local.check_consecutive_failures).toBe(7)
        expect(after.list).toEqual(REMEMBERED)
    })

    it.each([
        ['no remembered list', null],
        ['a remembered list without items', { id: '', items: [] }],
        ["a remembered list with the account's id and no items", { id: 't2_alice1', items: [] }],
    ])('with %s, is a clean pass, as before', async (_, before) => {
        const t = Date.now() + 3 * HOUR
        const { refusals, list, local } = await runAt(t, before)
        expect(refusals).toBeUndefined()
        expect(list).toEqual({ id: before?.id ?? '', items: [], marks: true })
        expect(local.error_status).toBeUndefined()
        expect(local.check_consecutive_failures).toBeUndefined()
        markedFrom(local, t)
    })

    it("leaves the collapse checks as they were: what's found and read, and when the next read is due", async () => {
        const t = Date.now() + 3 * HOUR
        const checks = collapseChecks(t, t + HOUR)
        const without = await runAt(t, null, checks)
        const after = await runAt(t, REMEMBERED, checks)
        expect(after.local[COLLAPSE_CHECKS_KEY]).toEqual(checks)
        expect(after.requests).toEqual(['/api/me.json', '/user/me.json', ASKED])
        // A clean pass settles them: with nothing in the list, nothing is kept
        expect(without.local[COLLAPSE_CHECKS_KEY]).toMatchObject({ found: {}, reads: {}, next: null })
    })

    // A read due, which a clean pass would have put off: each check is then one
    // that leaves out its login check (getStandInUser), so the list goes first
    it('with a thread read due, asks Reddit after all each check, with the same two requests, and still leaves them', async () => {
        const t = Date.now() + 3 * HOUR
        const checks = collapseChecks(t, t - 60 * 1000)
        const after = await runAt(t, REMEMBERED, checks)
        expect(after.requests).toEqual(['/user/me.json', '/api/me.json', ASKED])
        expect(after.refusals).toMatchObject({ n: 1, why: 'empty list' })
        expect(after.local[COLLAPSE_CHECKS_KEY]).toEqual(checks)
        expect(after.local.error_status).toBe('checks_failing')
        expect(after.list).toEqual(REMEMBERED)
        // and the next check does the same, without asking their page again
        globalThis.fetch.mockClear()
        await check()
        expect(globalThis.fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
            '/user/me.json',
            '/api/me.json',
        ])
        expect(counted()).toMatchObject({ n: 2, why: 'empty list' })
        expect(__getLocalStorage()[COLLAPSE_CHECKS_KEY]).toEqual(checks)
    })

    it('a later good list with items is checked as before, and replaces the remembered list', async () => {
        const t = Date.now() + 3 * HOUR
        const checks = collapseChecks(t, t + HOUR)
        await runAt(t, REMEMBERED, checks)
        // The person posts again
        vi.setSystemTime(t + 60 * 1000)
        reddit.list = () => listing([mine('t1_a')])
        await check()
        const local = __getLocalStorage()
        expect(counted()).toBeUndefined()
        expect(remembered()).toEqual({ id: 't2_alice1', items: [kept('t1_a')], marks: true })
        expect(local.error_status).toBeUndefined()
        expect(local.check_consecutive_failures).toBeUndefined()
        markedFrom(local, t + 60 * 1000)
        expect(await statusLine(t + 60 * 1000)).toMatch(/^last check /)
        // The collapse checks settle: the comment that's gone is forgotten
        expect(local[COLLAPSE_CHECKS_KEY].found).not.toHaveProperty('t1_old')
        expect(local[COLLAPSE_CHECKS_KEY].reads).not.toHaveProperty('t1_old')
    })
})
