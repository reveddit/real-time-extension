// Watching's rounds (SUBREDDIT-REMOVALS-PLAN-2026-12.md, Step 4's "Reads",
// "Budget" and "When Reddit stops showing them"; archive-watch.ts): an alarm
// every 15 minutes while someone is watched, never in Chrome's incognito
// copy; each round reads the person waiting longest of those due 6 hours after
// their last read, within 6 reads an hour for everyone, by the account order
// (the second account, else the person's own login, never signed out), one
// page at a time with the checks; a refused read ends the round and the next
// waits twice as long; and a profile Reddit no longer shows pauses its person,
// whose copies stay where the answer doesn't say it's them, in every way it can
// come (rule_watched_copies_stay.test.js), and who is then tried again, 6 hours
// later and once a day after that, until Reddit lists them (the user, 12-16:
// "shouldnt we periodically check if it comes back?"); and go but for their
// known removals (W1 of review-0601, the user's pick, 12-08) where all it
// lists, 4 reads in a row, is across a block. What a read keeps and judges is
// archive_watch_read.test.js's.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { blockPage, json, res } from '../mocks/responses.js'
import { cookie, fill } from '../mocks/cookies.js'
import { ARCHIVE_SETTINGS_KEY } from '../../src/src/storage'
import { _resetArchiveBackground, inTurn } from '../../src/src/archive-background'
import {
    clearArchive,
    closeArchiveStore,
    keepComments,
    keepPosts,
    showCopies,
    showPost,
} from '../../src/src/archive-store'
import {
    _checkPace,
    _resetArchiveCheck,
    CHECK_REST_LOGIN_KEY,
    CHECK_REST_VIEWER_KEY,
    readOwnPages,
} from '../../src/src/archive-check'
import {
    _resetArchiveWatch,
    syncWatchAlarm,
    watchRound,
    WATCH_ALARM,
    WATCH_BACKOFF_KEY,
    WATCH_READS_KEY,
} from '../../src/src/archive-watch'
import { VIEWER_CONNECT_KEY, VIEWER_IDENTITY_KEY, VIEWER_KEY, _viewerFetchState } from '../../src/src/viewer'
import { _resetLoggedInFetchState } from '../../src/src/logged-in-fetch'
import { MAX_WATCHED, WATCH_CHECKS_KEY } from '../../src/src/archive-messages'
import { LOGIN_SEEN_KEY } from '../../src/src/monitoring'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const SETTINGS = { on: true, days: 30, resetAt: 0, profiles: false }
// When a watch began, for tests that start it again a millisecond later
const SINCE = Date.now() - DAY
const TOKEN = 'ab'.repeat(16)

// A person's listing item, as archive_watch_read.test.js gives one
const jsonComment = (name, id, changes = {}) => ({
    name: id,
    author: name,
    body: `Words of ${id}`,
    body_html: `<div class="md"><p>Words of ${id}</p>\n</div>`,
    parent_id: 't3_post',
    link_id: 't3_post',
    link_title: 'A picture of a cat',
    subreddit: 'pics',
    created_utc: (Date.now() - HOUR) / 1000,
    score: 5,
    banned_by: null,
    ...changes,
})
const listing = (kind, items, after = null) =>
    json(200, {
        kind: 'Listing',
        data: { after, before: null, dist: items.length, children: items.map(data => ({ kind, data })) },
    })
// A listing with one live comment of theirs, which a read judges
const listingOf = name => listing('t1', [jsonComment(name, `t1_${name.toLowerCase().slice(0, 8)}`)])

// A copy as a page keeps it
const comment = (author, id, changes = {}) => ({
    id,
    post: 't3_post',
    parent: 't3_post',
    subreddit: 'pics',
    author,
    created: Date.now() - DAY,
    html: `<p>Words of ${id}</p>`,
    seen: Date.now() - 2 * HOUR,
    ...changes,
})

// Every request, by the account it went as; each person's listings, by tab,
// a page at a time (an empty one past them, and for anyone not given one, a
// listing with a comment of theirs); and me.json naming the second account
let requests
let pages
let me
const as = request =>
    request.url.includes(`rv_viewer=${TOKEN}`) ? 'viewer' : request.credentials === 'include' ? 'login' : 'signed out'
const tabOf = url => {
    const match = /\/user\/([^/]+)\/(comments|submitted)\.json/.exec(url)
    return match && { name: decodeURIComponent(match[1]), tab: match[2] }
}
const reads = () =>
    requests.map(request => {
        const read = tabOf(request.url)
        return [as(request), read ? `${read.name}/${read.tab}` : new URL(request.url).pathname]
    })
const people = () => reads().map(([, read]) => read)
const answer = async (url, init) => {
    requests.push({ url: String(url), credentials: init?.credentials, at: Date.now() })
    if (/\/api\/me\.json/.test(url)) return me()
    const read = tabOf(String(url))
    if (!read) return res(404, 'nothing here')
    const key = `${read.name}/${read.tab}`
    if (!(key in pages)) return read.tab === 'comments' ? listingOf(read.name) : listing('t3', [])
    const next = pages[key].shift()
    return typeof next === 'function' ? next() : (next ?? listing(read.tab === 'comments' ? 't1' : 't3', []))
}

// The browser's login, and the second account
const signIn = () => fill([cookie('reddit_session', 'mine')])
const viewerCookie = (expires = Date.now() / 1000 + 86400) => ({
    name: 'reddit_session',
    value: 'second',
    domain: '.reddit.com',
    path: '/',
    secure: true,
    httpOnly: true,
    hostOnly: false,
    expirationDate: expires,
})
// Connected, and found signed in by its me.json within the half hour, unless
// asked otherwise, its login cookie lasting a day unless given its end
const connect = async ({ identity = 'ok', expires = undefined } = {}) => {
    await browserMock.storage.local.set({
        [VIEWER_KEY]: { name: 'second', token: TOKEN, cookies: [viewerCookie(expires)], connectedAt: 1 },
        ...(identity && { [VIEWER_IDENTITY_KEY]: { token: TOKEN, result: identity, t: Date.now() } }),
    })
}

const local = async key => (await browserMock.storage.local.get(key))[key]
const watching = list => browserMock.storage.local.set({ archive_watched: list })
const watched = async () => local('archive_watched')
const at = t => vi.setSystemTime(t)
const fakeDate = () => vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] })

let background
beforeAll(async () => {
    background = await loadBackground()
})

let told
beforeEach(async () => {
    __resetStorage({}, { [ARCHIVE_SETTINGS_KEY]: SETTINGS, last_logged_in_user: 'Me_Myself' })
    chrome.extension.inIncognitoContext = false
    background.alarms.clear()
    _resetArchiveBackground()
    _resetArchiveCheck()
    _resetArchiveWatch()
    _resetLoggedInFetchState()
    for (const memory of Object.values(_viewerFetchState)) for (const key of Object.keys(memory)) delete memory[key]
    _checkPace.gapMs = 0
    requests = []
    pages = {}
    me = () => json(200, { data: { name: 'second' } })
    globalThis.fetch = vi.fn(answer)
    fill([])
    told = []
    vi.spyOn(browserMock.tabs, 'query').mockResolvedValue([{ id: 7, url: 'https://www.reddit.com/user/someone/' }])
    vi.spyOn(browserMock.tabs, 'sendMessage').mockImplementation(async (id, message) => {
        told.push(message)
    })
    await clearArchive()
})
afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    _checkPace.gapMs = 3000
    chrome.extension.inIncognitoContext = false
    fill([])
    closeArchiveStore()
})

describe('the round’s alarm', () => {
    it('is set every 15 minutes while someone is watched, or paused and tried again, with the archive on, and cleared otherwise', async () => {
        await watching([{ name: 'someone', since: Date.now() }])
        await syncWatchAlarm()
        expect(background.alarms.get(WATCH_ALARM)).toEqual({
            name: WATCH_ALARM,
            delayInMinutes: 1,
            periodInMinutes: 15,
        })
        await watching([{ name: 'someone', since: Date.now(), paused: Date.now() }])
        await syncWatchAlarm()
        expect(background.alarms.has(WATCH_ALARM)).toBe(false)
        await watching([{ name: 'someone', since: Date.now() }])
        await syncWatchAlarm()
        expect(background.alarms.has(WATCH_ALARM)).toBe(true)
        await watching([{ name: 'someone', since: Date.now(), paused: Date.now() }])
        await syncWatchAlarm()
        expect(background.alarms.has(WATCH_ALARM)).toBe(false)
        await watching([{ name: 'someone', since: Date.now(), paused: Date.now(), copiesStay: true }])
        await syncWatchAlarm()
        expect(background.alarms.has(WATCH_ALARM)).toBe(true)
        await browserMock.storage.local.set({ [ARCHIVE_SETTINGS_KEY]: { ...SETTINGS, on: false } })
        _resetArchiveBackground()
        await syncWatchAlarm()
        expect(background.alarms.has(WATCH_ALARM)).toBe(false)
    })

    it('keeps the time of one already set', async () => {
        await watching([{ name: 'someone', since: Date.now() }])
        background.alarms.set(WATCH_ALARM, { name: WATCH_ALARM, scheduledTime: 1234 })
        await syncWatchAlarm()
        expect(background.alarms.get(WATCH_ALARM)).toEqual({ name: WATCH_ALARM, scheduledTime: 1234 })
    })

    it('follows the people watched and the archive’s switch as they change', async () => {
        const list = [{ name: 'someone', since: Date.now() }]
        await watching(list)
        background.storageChanged({ archive_watched: { oldValue: [], newValue: list } }, 'local')
        await vi.waitFor(() => expect(background.alarms.has(WATCH_ALARM)).toBe(true))
        const off = { ...SETTINGS, on: false }
        await browserMock.storage.local.set({ [ARCHIVE_SETTINGS_KEY]: off })
        background.storageChanged({ [ARCHIVE_SETTINGS_KEY]: { oldValue: SETTINGS, newValue: off } }, 'local')
        await vi.waitFor(() => expect(background.alarms.has(WATCH_ALARM)).toBe(false))
    })

    it('starts a round at each tick', async () => {
        signIn()
        await watching([{ name: 'someone', since: Date.now() }])
        background.alarm(WATCH_ALARM)
        await vi.waitFor(() =>
            expect(reads()).toEqual([
                ['login', 'someone/comments'],
                ['login', 'someone/submitted'],
            ]),
        )
    })

    it('is never set in Chrome’s incognito copy, whose storage is this one’s, and a round there reads no one', async () => {
        chrome.extension.inIncognitoContext = true
        signIn()
        await watching([{ name: 'someone', since: Date.now() }])
        await syncWatchAlarm()
        await watchRound()
        expect(background.alarms.has(WATCH_ALARM)).toBe(false)
        expect(requests).toEqual([])
    })
})

describe('a round', () => {
    it('reads the person waiting longest of those due 6 hours after their last read, one a round, and notes when', async () => {
        signIn()
        fakeDate()
        const start = Date.now()
        await watching([
            { name: 'later', since: start - 2 * DAY, readAt: start - 7 * HOUR },
            { name: 'first', since: start - DAY },
            { name: 'fresh', since: start - 2 * DAY, readAt: start - HOUR },
        ])
        await watchRound()
        expect(people()).toEqual(['first/comments', 'first/submitted'])
        at(start + MINUTE)
        await watchRound()
        expect(people()).toEqual(['first/comments', 'first/submitted', 'later/comments', 'later/submitted'])
        at(start + 2 * MINUTE)
        await watchRound()
        expect(requests).toHaveLength(4)
        expect(await watched()).toEqual([
            { name: 'later', since: start - 2 * DAY, readAt: start + MINUTE },
            { name: 'first', since: start - DAY, readAt: start },
            { name: 'fresh', since: start - 2 * DAY, readAt: start - HOUR },
        ])
        // Due 6 hours after their last read, give or take an alarm ringing a
        // minute early
        at(start + 5 * HOUR - MINUTE - 1)
        await watchRound()
        expect(requests).toHaveLength(4)
        at(start + 5 * HOUR - MINUTE)
        await watchRound()
        expect(people().slice(4)).toEqual(['fresh/comments', 'fresh/submitted'])
    })

    it('reads someone whose last read is dated ahead of now, by a clock since put right, as due', async () => {
        signIn()
        await watching([{ name: 'someone', since: Date.now() - DAY, readAt: Date.now() + DAY }])
        await watchRound()
        expect(people()).toEqual(['someone/comments', 'someone/submitted'])
    })

    it('reads their listings sorted new, with the login’s cookies', async () => {
        signIn()
        await watching([{ name: 'someone', since: Date.now() - DAY }])
        await watchRound()
        expect(requests[0].url).toBe('https://www.reddit.com/user/someone/comments.json?sort=new&limit=100&raw_json=1')
        expect(requests[0].credentials).toBe('include')
    })

    it.each([
        ['with no Reddit login in the browser', () => {}],
        ['with no Reddit login, though a second account is connected', () => connect()],
        [
            'where the login check last found nobody signed in with the browser’s cookie',
            async () => {
                signIn()
                await browserMock.storage.local.set({ [LOGIN_SEEN_KEY]: { signedIn: false, t: Date.now() } })
            },
        ],
    ])('reads no one %s', async (_, setUp) => {
        await setUp()
        await watching([{ name: 'someone', since: Date.now() - DAY }])
        await watchRound()
        expect(requests).toEqual([])
        expect((await watched())[0]).not.toHaveProperty('readAt')
    })

    it('reads as the second account when one is connected and working, none of the browser’s cookies sent', async () => {
        signIn()
        await connect()
        // The day's block read made (archive_watch_blocks.test.js)
        await watching([{ name: 'someone', since: Date.now() - DAY, blockReadAt: Date.now() }])
        await watchRound()
        expect(reads()).toEqual([
            ['viewer', 'someone/comments'],
            ['viewer', 'someone/submitted'],
        ])
        expect(requests.every(request => request.credentials === 'omit')).toBe(true)
    })

    it('asks Reddit who the second account is first, at most every half hour (held low 55)', async () => {
        signIn()
        await connect({ identity: null })
        fakeDate()
        const start = Date.now()
        await watching(['one', 'two', 'three'].map(name => ({ name, since: start - DAY, blockReadAt: start })))
        await watchRound()
        at(start + 30 * MINUTE - 1)
        await watchRound()
        at(start + 30 * MINUTE)
        await watchRound()
        expect(reads()).toEqual([
            ['viewer', '/api/me.json'],
            ['viewer', 'one/comments'],
            ['viewer', 'one/submitted'],
            ['viewer', 'two/comments'],
            ['viewer', 'two/submitted'],
            ['viewer', '/api/me.json'],
            ['viewer', 'three/comments'],
            ['viewer', 'three/submitted'],
        ])
    })

    it('reads with the person’s login once Reddit says the second account is signed out (held low 55)', async () => {
        signIn()
        await connect({ identity: null })
        await watching([{ name: 'someone', since: Date.now() - DAY }])
        me = () => json(200, { data: {} })
        await watchRound()
        expect(reads()).toEqual([
            ['viewer', '/api/me.json'],
            ['login', 'someone/comments'],
            ['login', 'someone/submitted'],
        ])
        expect(await local(VIEWER_IDENTITY_KEY)).toMatchObject({ token: TOKEN, result: 'signed_out' })
    })

    // Watching reads its JSON, unlike a check of a kept copy, which reads its
    // pages then (archive_check.test.js; decision 3, the owner, 12-19)
    it('reads with the person’s login while Reddit refuses the second account’s JSON, though its pages said who it is', async () => {
        signIn()
        await connect()
        await browserMock.storage.local.set({
            capability_rest: { viewer_json: { refusals: 1, until: Date.now() + 15 * MINUTE, since: Date.now() } },
        })
        await watching([{ name: 'someone', since: Date.now() - DAY, blockReadAt: Date.now() }])
        await watchRound()
        expect(reads()).toEqual([
            ['login', 'someone/comments'],
            ['login', 'someone/submitted'],
        ])
    })

    it('reads with the person’s login while the second account rests, and no one while the login rests too', async () => {
        signIn()
        await connect()
        await browserMock.storage.local.set({ [CHECK_REST_VIEWER_KEY]: { token: TOKEN, t: Date.now() - MINUTE } })
        await watching([{ name: 'someone', since: Date.now() - DAY }])
        await watchRound()
        expect(reads()).toEqual([
            ['login', 'someone/comments'],
            ['login', 'someone/submitted'],
        ])
        requests = []
        await watching([{ name: 'someone', since: Date.now() - DAY }])
        await browserMock.storage.local.set({ [CHECK_REST_LOGIN_KEY]: { t: Date.now() - MINUTE } })
        await watchRound()
        expect(requests).toEqual([])
    })

    it.each([
        [
            'a second account signs in',
            () =>
                browserMock.storage.local.set({
                    [VIEWER_CONNECT_KEY]: { started: Date.now(), mainUser: 'Me_Myself', main: [] },
                }),
        ],
        ['Reddit limits the extension', () => browserMock.storage.local.set({ rate_limit_until: Date.now() + MINUTE })],
        ['the remote switch is off', () => browserMock.storage.local.set({ dev_disable_archive_watch: true })],
        [
            'the archive is off',
            async () => {
                await browserMock.storage.local.set({ [ARCHIVE_SETTINGS_KEY]: { ...SETTINGS, on: false } })
                _resetArchiveBackground()
            },
        ],
    ])('reads no one while %s', async (_, setUp) => {
        signIn()
        await watching([{ name: 'someone', since: Date.now() - DAY }])
        await setUp()
        await watchRound()
        expect(requests).toEqual([])
    })

    it.each([
        ['they’re stopped', () => watching([])],
        ['they’re paused', () => watching([{ name: 'someone', since: SINCE, paused: Date.now() }])],
        ['they’re stopped and started again', () => watching([{ name: 'someone', since: SINCE + 1 }])],
        [
            'a second account starts signing in',
            () =>
                browserMock.storage.local.set({
                    [VIEWER_CONNECT_KEY]: { started: Date.now(), mainUser: 'Me_Myself', main: [] },
                }),
        ],
        ['Reddit limits the extension', () => browserMock.storage.local.set({ rate_limit_until: Date.now() + MINUTE })],
        ['the remote switch goes off', () => browserMock.storage.local.set({ dev_disable_archive_watch: true })],
        [
            'the archive is cleared',
            async () => {
                const cleared = { ...SETTINGS, resetAt: Date.now() }
                await browserMock.storage.local.set({ [ARCHIVE_SETTINGS_KEY]: cleared })
                background.storageChanged(
                    { [ARCHIVE_SETTINGS_KEY]: { oldValue: SETTINGS, newValue: cleared } },
                    'local',
                )
            },
        ],
    ])('sends no more pages once %s, keeping nothing and leaving them due', async (_, change) => {
        signIn()
        await watching([{ name: 'someone', since: SINCE }])
        pages['someone/comments'] = [
            async () => {
                await change()
                return listing('t1', [jsonComment('someone', 't1_new')])
            },
        ]
        await watchRound()
        expect(people()).toEqual(['someone/comments'])
        const after = await watched()
        expect(after.length ? after[0] : {}).not.toHaveProperty('readAt')
        expect(await local(WATCH_BACKOFF_KEY)).toBeUndefined()
    })

    it('waits for the next round while a check reads (held low 58), and a check is busy while watching reads', async () => {
        signIn()
        await keepComments([comment('someone', 't1_checked')])
        let answerCheck
        globalThis.fetch = vi.fn(async (url, init) =>
            String(url).includes('/comment/checked/')
                ? new Promise(resolve => (answerCheck = () => resolve(res(404, 'gone'))))
                : answer(url, init),
        )
        const check = readOwnPages([{ id: 't1_checked', post: 't3_post', subreddit: 'pics' }], async () => true)
        await vi.waitFor(() => expect(answerCheck).toBeDefined())
        await watching([{ name: 'someone', since: Date.now() - DAY }])
        await watchRound()
        expect(requests).toEqual([])
        answerCheck()
        await check
        let answerListing
        pages['someone/comments'] = [
            () => new Promise(resolve => (answerListing = () => resolve(listingOf('someone')))),
        ]
        const round = watchRound()
        await vi.waitFor(() => expect(answerListing).toBeDefined())
        expect(
            await readOwnPages([{ id: 't1_checked', post: 't3_post', subreddit: 'pics' }], async () => true),
        ).toEqual({
            error: 'busy',
        })
        answerListing()
        await round
        expect(people()).toEqual(['someone/comments', 'someone/submitted'])
    })

    it('reads one page at a time with the checks, the same gap before each', async () => {
        signIn()
        _checkPace.gapMs = 60
        await watching([{ name: 'someone', since: Date.now() - DAY }])
        await watchRound()
        const [comments, posts] = requests
        expect(posts.at - comments.at).toBeGreaterThanOrEqual(55)
    })

    it('runs one round at a time', async () => {
        signIn()
        await watching([
            { name: 'one', since: Date.now() - DAY },
            { name: 'two', since: Date.now() - DAY },
        ])
        await Promise.all([watchRound(), watchRound()])
        expect(people()).toEqual(['one/comments', 'one/submitted'])
    })
})

describe('the budget', () => {
    it('reads no one with fewer than a read’s 2 pages left of the hour’s 6, everyone’s together', async () => {
        signIn()
        const now = Date.now()
        await browserMock.storage.local.set({
            [WATCH_READS_KEY]: [
                now - 50 * MINUTE,
                now - 40 * MINUTE,
                now - 30 * MINUTE,
                now - 20 * MINUTE,
                now - 10 * MINUTE,
            ],
        })
        await watching([{ name: 'someone', since: now - DAY }])
        await watchRound()
        expect(requests).toEqual([])
    })

    it('reads a later page of their comments only while the hour has room for it and their posts’ first page', async () => {
        signIn()
        const now = Date.now()
        await browserMock.storage.local.set({
            [WATCH_READS_KEY]: [now - 50 * MINUTE, now - 40 * MINUTE, now - 30 * MINUTE],
        })
        await watching([{ name: 'someone', since: now - DAY }])
        const recent = (id, minutes) => jsonComment('someone', id, { created_utc: (now - minutes * MINUTE) / 1000 })
        pages['someone/comments'] = [
            listing('t1', [recent('t1_a', 10)], 't1_a'),
            listing('t1', [recent('t1_b', 20)], 't1_b'),
            listing('t1', [recent('t1_c', 30)], 't1_c'),
        ]
        await watchRound()
        expect(people()).toEqual(['someone/comments', 'someone/comments', 'someone/submitted'])
        expect(await local(WATCH_READS_KEY)).toHaveLength(6)
    })

    it('is kept over a restarted worker or browser, and frees each read an hour after it', async () => {
        signIn()
        fakeDate()
        const start = Date.now()
        await watching(['one', 'two', 'three', 'four'].map(name => ({ name, since: start - DAY })))
        for (const minutes of [0, 15, 30, 45]) {
            at(start + minutes * MINUTE)
            await watchRound()
            // A worker or browser starting again forgets all but storage's
            _resetArchiveWatch()
            _resetArchiveCheck()
            _resetArchiveBackground()
        }
        expect(people()).toEqual([
            'one/comments',
            'one/submitted',
            'two/comments',
            'two/submitted',
            'three/comments',
            'three/submitted',
        ])
        at(start + HOUR - 1)
        await watchRound()
        expect(requests).toHaveLength(6)
        at(start + HOUR)
        await watchRound()
        expect(people().slice(6)).toEqual(['four/comments', 'four/submitted'])
    })

    it('counts a time ahead of now, kept before the clock was put right, as nothing', async () => {
        signIn()
        const now = Date.now()
        await browserMock.storage.local.set({ [WATCH_READS_KEY]: Array(6).fill(now + 5 * HOUR) })
        await watching([{ name: 'someone', since: now - DAY }])
        await watchRound()
        expect(requests).toHaveLength(2)
    })
})

describe('a refused read', () => {
    it('ends the round, and the next waits twice as long after each refused one, back to every 15 minutes once a read works', async () => {
        signIn()
        fakeDate()
        const start = Date.now()
        await watching([
            { name: 'someone', since: start - DAY },
            // Due only once the rounds are back to every 15 minutes
            { name: 'other', since: start - DAY, readAt: start + 105 * MINUTE - 6 * HOUR },
        ])
        pages['someone/comments'] = [res(500, 'oops'), res(500, 'oops'), listingOf('someone')]
        const round = async minutes => {
            requests = []
            at(start + minutes * MINUTE)
            await watchRound()
            return people()
        }
        expect(await round(0)).toEqual(['someone/comments'])
        expect(await local(WATCH_BACKOFF_KEY)).toEqual({ refused: 1, t: start, who: ['someone'] })
        expect(await round(15)).toEqual([])
        expect(await round(30)).toEqual(['someone/comments'])
        expect(await local(WATCH_BACKOFF_KEY)).toEqual({ refused: 2, t: start + 30 * MINUTE, who: ['someone'] })
        expect(await round(75)).toEqual([])
        expect(await round(90)).toEqual(['someone/comments', 'someone/submitted'])
        expect(await local(WATCH_BACKOFF_KEY)).toBeUndefined()
        expect(await round(105)).toEqual(['other/comments', 'other/submitted'])
    })

    it('reads anyone else due before the person whose read was refused last, so one profile Reddit keeps refusing keeps no one else from being read', async () => {
        signIn()
        fakeDate()
        const start = Date.now()
        await watching([
            { name: 'Refused', since: start - 2 * DAY },
            { name: 'other', since: start - DAY },
        ])
        pages['Refused/comments'] = Array(4).fill(() => res(500, 'oops'))
        const round = async minutes => {
            requests = []
            at(start + minutes * MINUTE)
            await watchRound()
            return people()
        }
        expect(await round(0)).toEqual(['Refused/comments'])
        // The wait over, the other person first, though the refused one waited longer
        expect(await round(30)).toEqual(['other/comments', 'other/submitted'])
        // Their read cleared the wait: the refused one at the next round
        expect(await round(45)).toEqual(['Refused/comments'])
        // With no one else due, the refused one again once the wait is over
        expect(await round(75)).toEqual(['Refused/comments'])
        expect(await local(WATCH_BACKOFF_KEY)).toEqual({ refused: 2, t: start + 75 * MINUTE, who: ['refused'] })
    })

    it('reads anyone not refused before all those refused since a read last answered, the one refused longest ago first', async () => {
        signIn()
        fakeDate()
        const start = Date.now()
        await watching([
            { name: 'alpha', since: start - 3 * DAY },
            { name: 'bravo', since: start - 2 * DAY },
            { name: 'charlie', since: start - DAY },
        ])
        pages['alpha/comments'] = Array(4).fill(() => res(500, 'oops'))
        pages['bravo/comments'] = Array(4).fill(() => res(500, 'oops'))
        const round = async minutes => {
            requests = []
            at(start + minutes * MINUTE)
            await watchRound()
            return people()
        }
        expect(await round(0)).toEqual(['alpha/comments'])
        expect(await round(30)).toEqual(['bravo/comments'])
        expect(await local(WATCH_BACKOFF_KEY)).toEqual({
            refused: 2,
            t: start + 30 * MINUTE,
            who: ['alpha', 'bravo'],
        })
        // Two profiles refused in turn keep no one else from being read
        expect(await round(90)).toEqual(['charlie/comments', 'charlie/submitted'])
        expect(await local(WATCH_BACKOFF_KEY)).toBeUndefined()
        expect(await round(105)).toEqual(['alpha/comments'])
        expect(await round(135)).toEqual(['bravo/comments'])
        // With no one else due, the one refused longest ago, who then goes last
        expect(await round(195)).toEqual(['alpha/comments'])
        expect(await local(WATCH_BACKOFF_KEY)).toEqual({
            refused: 3,
            t: start + 195 * MINUTE,
            who: ['bravo', 'alpha'],
        })
        expect(await round(315)).toEqual(['bravo/comments'])
    })

    it('keeps the names of as many people refused as can be watched at once, the one refused longest ago dropped first', async () => {
        signIn()
        fakeDate()
        const start = Date.now()
        const earlier = Array.from({ length: MAX_WATCHED }, (_, i) => `gone${i}`)
        await browserMock.storage.local.set({ [WATCH_BACKOFF_KEY]: { refused: 1, t: start - HOUR, who: earlier } })
        await watching([{ name: 'someone', since: start - DAY }])
        pages['someone/comments'] = [() => res(500, 'oops')]
        at(start)
        await watchRound()
        expect(people()).toEqual(['someone/comments'])
        expect(await local(WATCH_BACKOFF_KEY)).toEqual({
            refused: 2,
            t: start,
            who: [...earlier.slice(1), 'someone'],
        })
    })

    it.each([
        ['an answer that isn’t a listing', () => res(200, '<html>a challenge</html>', 'text/html')],
        ['no answer', () => Promise.reject(new TypeError('Failed to fetch'))],
    ])('counts %s as refused', async (_, refusal) => {
        signIn()
        await watching([{ name: 'someone', since: Date.now() - DAY }])
        pages['someone/comments'] = [refusal, refusal]
        await watchRound()
        expect(await local(WATCH_BACKOFF_KEY)).toMatchObject({ refused: 1 })
        expect((await watched())[0]).not.toHaveProperty('paused')
    })

    it('waits 6 hours at most', async () => {
        signIn()
        fakeDate()
        const start = Date.now()
        await browserMock.storage.local.set({ [WATCH_BACKOFF_KEY]: { refused: 7, t: start } })
        await watching([{ name: 'someone', since: start - DAY }])
        at(start + 5 * HOUR)
        await watchRound()
        expect(requests).toEqual([])
        at(start + 6 * HOUR)
        await watchRound()
        expect(requests).toHaveLength(2)
    })

    it('counts a wait dated ahead of now, kept before the clock was put right, as none', async () => {
        signIn()
        await browserMock.storage.local.set({ [WATCH_BACKOFF_KEY]: { refused: 3, t: Date.now() + HOUR } })
        await watching([{ name: 'someone', since: Date.now() - DAY }])
        await watchRound()
        expect(requests).toHaveLength(2)
        expect(await local(WATCH_BACKOFF_KEY)).toBeUndefined()
    })

    it('by a 429 rests every read of Reddit’s, as any 429 does', async () => {
        signIn()
        await watching([{ name: 'someone', since: Date.now() - DAY }])
        pages['someone/comments'] = [res(429, 'too many')]
        await watchRound()
        expect(await local(WATCH_BACKOFF_KEY)).toMatchObject({ refused: 1 })
        await vi.waitFor(async () => expect(await local('rate_limit_until')).toBeGreaterThan(Date.now()))
    })

    it('by the edge’s block page in both cache modes rests that account’s watch reads and checks for half an hour, and the next in the order reads', async () => {
        signIn()
        await connect()
        fakeDate()
        const start = Date.now()
        await watching([{ name: 'someone', since: start - DAY, blockReadAt: start }])
        globalThis.fetch = vi.fn(async (url, init) => {
            if (!String(url).includes(`rv_viewer=${TOKEN}`)) return answer(url, init)
            requests.push({ url: String(url), credentials: init?.credentials })
            return blockPage()
        })
        await watchRound()
        expect(reads()).toEqual([
            ['viewer', 'someone/comments'],
            ['viewer', 'someone/comments'],
        ])
        expect(await local(CHECK_REST_VIEWER_KEY)).toEqual({ token: TOKEN, t: start })
        expect(await local(WATCH_BACKOFF_KEY)).toEqual({ refused: 1, t: start, who: ['someone'] })
        // Watching's own kind of request: monitoring's lookups of the user's own
        // listings keep their mode memory (held low 52)
        expect(Object.keys(_viewerFetchState.doubleBlockAt)).toEqual([
            `${TOKEN}:watch:www.reddit.com/user/_/comments.json`,
        ])
        // A round as the wait ends, a minute early, while the second account
        // still rests
        requests = []
        at(start + 29.5 * MINUTE)
        await watchRound()
        expect(reads()).toEqual([
            ['login', 'someone/comments'],
            ['login', 'someone/submitted'],
        ])
    })
})

describe('when Reddit stops showing them', () => {
    // A comment and a post of theirs kept from pages, a comment and a post of
    // theirs found removed before, which every pause keeps, and someone else's
    // comment
    const keepTheirs = async () => {
        await keepComments([
            comment('someone', 't1_read'),
            comment('someone', 't1_removed'),
            comment('other', 't1_others'),
        ])
        const post = id => ({
            id,
            subreddit: 'pics',
            author: 'someone',
            created: Date.now() - DAY,
            title: 'A title',
            seen: Date.now() - HOUR,
        })
        await keepPosts([post('t3_theirs'), post('t3_removed')], 'thread')
        await showCopies('t3_post', ['t1_removed'], Date.now() - HOUR, 'thread')
        await showPost('t3_removed', true, Date.now() - HOUR)
    }
    // All of keepTheirs', and what a pause at a block leaves of them: their
    // known removals and the other's
    const ALL = ['t1_others', 't1_read', 't1_removed', 't3_removed', 't3_theirs']
    const LEFT = ['t1_others', 't1_removed', 't3_removed']
    const stored = async () => {
        const db = await new Promise((resolve, reject) => {
            const request = indexedDB.open('personal-archive')
            request.onsuccess = () => resolve(request.result)
            request.onerror = () => reject(request.error)
        })
        try {
            const all = name =>
                new Promise(resolve => {
                    const request = db.transaction(name).objectStore(name).getAll()
                    request.onsuccess = () => resolve(request.result.map(item => item.id))
                })
            return [...(await all('comments')), ...(await all('posts'))].sort()
        } finally {
            db.close()
        }
    }

    it.each([
        ['gone (404)', () => json(404, { message: 'Not Found', error: 404 })],
        ['gone (410)', () => res(410, 'gone')],
        [
            'refused for the profile (a 403 that isn’t the edge’s block page)',
            () => json(403, { reason: 'suspended', message: 'Forbidden', error: 403 }),
        ],
    ])(
        'pauses a person whose listing is %s, every copy of theirs staying, and reads the next at the next round',
        async (_, refusal) => {
            signIn()
            await keepTheirs()
            const start = Date.now()
            await watching([
                { name: 'someone', since: start - DAY, readAt: start - 7 * HOUR, unjudged: 2 },
                { name: 'next', since: start - HOUR },
            ])
            pages['someone/comments'] = [refusal]
            await watchRound()
            expect(people()).toEqual(['someone/comments'])
            expect((await watched())[0]).toEqual({
                name: 'someone',
                since: start - DAY,
                paused: expect.any(Number),
                copiesStay: true,
            })
            expect(await stored()).toEqual(ALL)
            // Reddit tabs hear of the pause, and of no copy taken
            expect(told).toEqual([{ action: 'archive-changed', on: true, profiles: true, owner: 'someone' }])
            expect(await local(WATCH_BACKOFF_KEY)).toBeUndefined()
            await watchRound()
            expect(people()).toEqual(['someone/comments', 'next/comments', 'next/submitted'])
        },
    )

    // As Reddit shows someone it removed everything of (W1), so their newest
    // copies, not found removed yet, aren't taken for their own deletions
    it('pauses a person whose listings are both empty, at the watch’s first read too (a profile hidden whole, W3), every copy of theirs staying', async () => {
        signIn()
        await keepTheirs()
        await watching([{ name: 'someone', since: SINCE }])
        pages['someone/comments'] = [listing('t1', [])]
        await watchRound()
        expect(await watched()).toEqual([
            { name: 'someone', since: SINCE, paused: expect.any(Number), copiesStay: true },
        ])
        expect(await stored()).toEqual(ALL)
        expect(told.map(message => message.action)).toEqual(['archive-changed'])
    })

    // What the copies stay for: one removed while their watch was paused is
    // still found, where the next read reaches back to it (2 days)
    it('started again, checks what their listing no longer shows of the copies that stayed', async () => {
        signIn()
        fakeDate()
        const start = Date.now()
        await watching([{ name: 'someone', since: start - DAY }])
        await watchRound()
        expect(await stored()).toEqual(['t1_someone'])
        at(start + 6 * HOUR)
        pages['someone/comments'] = [json(404, { message: 'Not Found', error: 404 })]
        await watchRound()
        expect((await watched())[0]).toMatchObject({ paused: start + 6 * HOUR, copiesStay: true })
        at(start + 7 * HOUR)
        const page = 'chrome-extension://fakeid/src/removals.html'
        const tab = { id: 8, url: page, incognito: false, cookieStoreId: 'firefox-default' }
        await background.send({ action: 'archive-watch', op: 'start', name: 'someone' }, { url: page, tab })
        expect(await watched()).toEqual([{ name: 'someone', since: start + 7 * HOUR }])
        pages['someone/comments'] = [listing('t1', [jsonComment('someone', 't1_newer')])]
        await watchRound()
        expect(await stored()).toEqual(['t1_newer', 't1_someone'])
        expect((await local(WATCH_CHECKS_KEY)).someone.ids).toEqual(['t1_someone'])
    })

    it('judges a tab emptied while the other lists items, pausing no one', async () => {
        signIn()
        await watching([{ name: 'someone', since: Date.now() - DAY }])
        pages['someone/submitted'] = [listing('t3', [])]
        await watchRound()
        const [person] = await watched()
        expect(person).not.toHaveProperty('paused')
        expect(person).toHaveProperty('readAt')
    })

    // As the second account: a read by the login that lists an item reading
    // "[unavailable]" pauses at once (archive_watch_blocks.test.js)
    it('pauses a person after 4 reads in a row with nothing to judge, deleting every copy of theirs but their known removals, a judged read starting the count again', async () => {
        signIn()
        await connect({ expires: Date.now() / 1000 + 3 * 86400 })
        await keepTheirs()
        fakeDate()
        const start = Date.now()
        await watching([{ name: 'someone', since: start - DAY }])
        // Each read's own time, so its item is within its 2 days
        const unavailable = () =>
            listing('t1', [
                jsonComment('[unavailable]', 't1_x', {
                    body: '[unavailable]',
                    created_utc: (Date.now() - HOUR) / 1000,
                }),
            ])
        const judged = () =>
            listing('t1', [jsonComment('someone', 't1_live', { created_utc: (Date.now() - HOUR) / 1000 })])
        const order = [unavailable, unavailable, unavailable, judged, unavailable, unavailable, unavailable]
        // Each with the day's block read made
        const blockReadMade = async () => watching([{ ...(await watched())[0], blockReadAt: Date.now() }])
        for (const [i, page] of order.entries()) {
            at(start + i * 7 * HOUR)
            await blockReadMade()
            pages['someone/comments'] = [page]
            await watchRound()
            expect((await watched())[0]).not.toHaveProperty('paused')
        }
        expect((await watched())[0].unjudged).toBe(3)
        at(start + 7 * 7 * HOUR)
        await blockReadMade()
        pages['someone/comments'] = [unavailable]
        await watchRound()
        expect((await watched())[0]).toEqual({ name: 'someone', since: start - DAY, paused: expect.any(Number) })
        expect(await stored()).toEqual(LEFT)
    })

    it('pauses only the watch that was read: a person stopped, or stopped and started again, meanwhile stays as they are', async () => {
        signIn()
        await keepTheirs()
        await watching([{ name: 'someone', since: SINCE }])
        pages['someone/comments'] = [
            async () => {
                // As the last page came: a Stop and a new watch
                await watching([{ name: 'someone', since: SINCE + 1 }])
                return json(404, { message: 'Not Found', error: 404 })
            },
        ]
        await watchRound()
        expect(await watched()).toEqual([{ name: 'someone', since: SINCE + 1 }])
        expect(await stored()).toEqual(ALL)
    })

    // Nor one 0.0.6.1 paused, whose entry doesn't say why either
    it('reads a person paused at a block no more, and clears the alarm once no one else is watched', async () => {
        signIn()
        fakeDate()
        const start = Date.now()
        await watching([{ name: 'someone', since: start - DAY }])
        await syncWatchAlarm()
        expect(background.alarms.has(WATCH_ALARM)).toBe(true)
        pages['someone/comments'] = [listing('t1', [jsonComment('[unavailable]', 't1_x', { body: '[unavailable]' })])]
        await watchRound()
        expect(await watched()).toEqual([{ name: 'someone', since: start - DAY, paused: start }])
        await syncWatchAlarm()
        expect(background.alarms.has(WATCH_ALARM)).toBe(false)
        requests = []
        for (const days of [0.25, 1, 2, 30]) {
            at(start + days * DAY)
            await watchRound()
        }
        expect(requests).toEqual([])
    })

    // One answer can pause everyone watched at once, as when Reddit closed its
    // feeds (11-13), so none has to be started again by hand (the user, 12-16)
    describe('a person paused with their copies staying', () => {
        const GONE = () => json(404, { message: 'Not Found', error: 404 })
        // Rounds every 15 minutes, these hours after a time
        const rounds = async (start, from, to) => {
            for (let t = start + from * HOUR; t <= start + to * HOUR; t += 15 * MINUTE) {
                at(t)
                await watchRound()
            }
        }

        it('is tried again 6 hours after the pause, when their next read would have come, then a day after each try, with one request each while Reddit still refuses it', async () => {
            signIn()
            fakeDate()
            const start = Date.now()
            await watching([{ name: 'someone', since: start - DAY, readAt: start - 6 * HOUR }])
            pages['someone/comments'] = Array(5).fill(GONE)
            await rounds(start, 0, 101)
            expect(requests.map(request => (request.at - start) / HOUR)).toEqual([0, 6, 30, 54, 78])
            expect(new Set(people())).toEqual(new Set(['someone/comments']))
            expect(await watched()).toEqual([
                {
                    name: 'someone',
                    since: start - DAY,
                    paused: start,
                    copiesStay: true,
                    tryAt: start + 102 * HOUR,
                },
            ])
            // Reddit tabs hear of the pause, once
            expect(told).toEqual([{ action: 'archive-changed', on: true, profiles: true, owner: 'someone' }])
        })

        it('is watched on once Reddit lists them again, that read keeping and judging as any, and the next 6 hours later', async () => {
            signIn()
            fakeDate()
            const start = Date.now()
            await keepTheirs()
            await watching([{ name: 'someone', since: start - DAY }])
            const listed = id => () => listing('t1', [jsonComment('someone', id)])
            pages['someone/comments'] = [listed('t1_before'), GONE, listing('t1', []), listed('t1_after')]
            await rounds(start, 0, 35.75)
            // Read, then paused at 6 hours, and tried at 12, listing nothing
            expect(await watched()).toEqual([
                {
                    name: 'someone',
                    since: start - DAY,
                    paused: start + 6 * HOUR,
                    copiesStay: true,
                    tryAt: start + 36 * HOUR,
                },
            ])
            expect(await stored()).toEqual([...ALL, 't1_before'].sort())
            requests = []
            told = []
            await rounds(start, 36, 36)
            expect(people()).toEqual(['someone/comments', 'someone/submitted'])
            expect(await watched()).toEqual([{ name: 'someone', since: start - DAY, readAt: start + 36 * HOUR }])
            expect(await stored()).toEqual([...ALL, 't1_after', 't1_before'].sort())
            // Their profile tabs keep again
            expect(told).toEqual([{ action: 'archive-changed', on: true, profiles: true, owner: 'someone' }])
            // Kept before the pause, not listed now and no older than 2 days:
            // a check is to find out what became of it
            expect((await local(WATCH_CHECKS_KEY)).someone.ids).toEqual(['t1_before'])
            requests = []
            await browserMock.storage.local.remove(WATCH_CHECKS_KEY)
            pages['someone/comments'] = [listed('t1_after')]
            await rounds(start, 36.25, 42)
            expect(requests.map(request => (request.at - start) / HOUR)).toEqual([42, 42])
        })

        it('stays paused, with nothing kept, while only one of their two lists is back', async () => {
            signIn()
            fakeDate()
            const start = Date.now()
            await keepTheirs()
            await watching([{ name: 'someone', since: start - DAY }])
            pages['someone/comments'] = [GONE, () => listingOf('someone')]
            pages['someone/submitted'] = [GONE]
            await rounds(start, 0, 6)
            expect(people()).toEqual(['someone/comments', 'someone/comments', 'someone/submitted'])
            expect(await watched()).toEqual([
                {
                    name: 'someone',
                    since: start - DAY,
                    paused: start,
                    copiesStay: true,
                    tryAt: start + 30 * HOUR,
                },
            ])
            expect(await stored()).toEqual(ALL)
        })

        const PAUSED = { name: 'someone', since: SINCE, paused: Date.now() - 7 * HOUR, copiesStay: true }
        const turnOff = async () => {
            const off = { ...SETTINGS, on: false }
            await browserMock.storage.local.set({ [ARCHIVE_SETTINGS_KEY]: off })
            background.storageChanged({ [ARCHIVE_SETTINGS_KEY]: { oldValue: SETTINGS, newValue: off } }, 'local')
        }

        describe.each([
            ['they’re stopped', () => watching([]), []],
            [
                'they’re started again by hand',
                () => watching([{ name: 'someone', since: SINCE + 1 }]),
                [{ name: 'someone', since: SINCE + 1 }],
            ],
            ['the archive is turned off', turnOff, [PAUSED]],
        ])('is left as they are, with nothing kept, when %s', (_, change, left) => {
            it.each([
                ['as a try’s last page comes', change => change()],
                // In a store turn begun before the one that takes the pause off
                [
                    'as the pause waits its turn to come off',
                    change => {
                        void inTurn(async () => {
                            await new Promise(resolve => setTimeout(resolve, 20))
                            await change()
                        })
                    },
                ],
            ])('%s', async (_, at) => {
                signIn()
                await watching([PAUSED])
                pages['someone/submitted'] = [
                    async () => {
                        await at(change)
                        return listing('t3', [])
                    },
                ]
                await watchRound()
                expect(people()).toEqual(['someone/comments', 'someone/submitted'])
                expect(await watched()).toEqual(left)
                expect(await stored()).toEqual([])
                // Their profile tabs aren't told to keep again
                expect(told.filter(message => message.on)).toEqual([])
            })
        })

        // Which says nothing of them. Reddit refuses them alone, and the others'
        // reads go through, which brings rounds back to every 15 minutes.
        it.each([
            ['a 500', 'comments', () => res(500, 'oops')],
            ['a 500 for their posts', 'submitted', () => res(500, 'oops')],
            ['a 401', 'comments', () => json(401, { message: 'Unauthorized', error: 401 })],
            ['the edge’s block page', 'comments', blockPage],
        ])('is tried as often as read, and no more, where each try gets %s', async (_, tab, refusal) => {
            signIn()
            fakeDate()
            const start = Date.now()
            const paused = { ...PAUSED, paused: start - 6 * HOUR }
            const others = ['ann', 'ben', 'cat', 'dee', 'eve', 'fay']
            await watching([paused, ...others.map((name, i) => ({ name, since: SINCE, readAt: start - i * HOUR }))])
            pages[`someone/${tab}`] = Array(200).fill(refusal)
            await rounds(start, 0, 71.75)
            const theirs = requests.filter(({ url }) => tabOf(url)?.name === 'someone')
            const tries = [...new Set(theirs.map(request => request.at))]
            expect(tries[0]).toBe(start)
            const apart = tries.slice(1).map((time, i) => (time - tries[i]) / HOUR)
            expect(Math.min(...apart)).toBeGreaterThanOrEqual(6)
            expect(Math.max(...apart)).toBeLessThan(8)
            const [first, ...rest] = await watched()
            expect(first).toEqual({ ...paused, tryAt: tries.at(-1) + 6 * HOUR })
            for (const person of rest) expect(person.readAt).toBeGreaterThan(start + 65 * HOUR)
        })

        it('goes in turn with anyone else due, the one waiting longest first', async () => {
            signIn()
            fakeDate()
            const start = Date.now()
            const since = start - DAY
            const due = hours => start - (6 + hours) * HOUR
            await watching([
                { name: 'ann', since, paused: due(1), copiesStay: true },
                { name: 'ben', since, readAt: due(2) },
                { name: 'cat', since, paused: due(3), copiesStay: true },
                { name: 'dee', since, readAt: due(4) },
            ])
            for (const name of ['ann', 'ben', 'cat', 'dee']) pages[`${name}/comments`] = [GONE]
            await rounds(start, 0, 0.75)
            expect(people()).toEqual(['dee/comments', 'cat/comments', 'ben/comments', 'ann/comments'])
        })

        it('stays due when a try is cut short by a wait of the extension’s own, and is tried at the next round', async () => {
            signIn()
            fakeDate()
            const start = Date.now()
            const paused = { ...PAUSED, paused: start - 7 * HOUR }
            await watching([paused])
            pages['someone/comments'] = [
                async () => {
                    await browserMock.storage.local.set({ rate_limit_until: start + MINUTE })
                    return listingOf('someone')
                },
                () => listingOf('someone'),
            ]
            await watchRound()
            expect(people()).toEqual(['someone/comments'])
            expect(await watched()).toEqual([paused])
            at(start + 15 * MINUTE)
            await watchRound()
            expect(await watched()).toEqual([{ name: 'someone', since: SINCE, readAt: start + 15 * MINUTE }])
        })

        it('stays due when a try gets no answer, as just after the computer wakes, and is tried again after the wait', async () => {
            signIn()
            fakeDate()
            const start = Date.now()
            const paused = { ...PAUSED, paused: start - 7 * HOUR }
            await watching([paused])
            const offline = () => Promise.reject(new TypeError('Failed to fetch'))
            pages['someone/comments'] = [offline, offline]
            await watchRound()
            expect(await watched()).toEqual([paused])
            expect(await local(WATCH_BACKOFF_KEY)).toEqual({ refused: 1, t: start, who: ['someone'] })
            requests = []
            at(start + 15 * MINUTE)
            await watchRound()
            expect(requests).toEqual([])
            at(start + 30 * MINUTE)
            // Whatever of the refusals a first read's two modes left
            pages['someone/comments'] = [() => listingOf('someone')]
            await watchRound()
            expect(await watched()).toEqual([{ name: 'someone', since: SINCE, readAt: start + 30 * MINUTE }])
        })

        it.each([
            ['pause is dated ahead of now', { paused: HOUR }],
            ['next try is dated more than a day ahead', { paused: -DAY, tryAt: DAY + HOUR }],
        ])('is tried at once where their %s, by a clock since put right', async (_, ahead) => {
            signIn()
            fakeDate()
            const now = Date.now()
            const times = Object.fromEntries(Object.entries(ahead).map(([key, by]) => [key, now + by]))
            await watching([{ ...PAUSED, ...times }])
            await watchRound()
            expect(await watched()).toEqual([{ name: 'someone', since: SINCE, readAt: now }])
        })
    })
})
