// The checks watching's reads start (SUBREDDIT-REMOVALS-PLAN-2026-12.md,
// Step 4's "Budget": checks a read started first, and "Checks";
// archive-watch.ts): a read queues its newest copies due a check, at most 3 a
// tab, in place of what its person's last read queued; each round checks them
// first, the oldest read's first, each from the hour's 6 reads, by the account
// order, before anyone is read; a verdict goes into the store as a profile
// page's check's does, with no thread's last visit moved; and a person
// stopped, paused or started again, or an archive cleared, leaves nothing
// queued. What a round reads otherwise is archive_watch_round.test.js's.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { getDiagEntries } from '../mocks/diag-entries.js'
import { blockPage, json, res } from '../mocks/responses.js'
import { cookie, fill } from '../mocks/cookies.js'
import { commentPage, oldPost, oldThread, postElement, sentOn } from '../reddit-markup.js'
import { ARCHIVE_SETTINGS_KEY } from '../../src/src/storage'
import { _resetArchiveBackground } from '../../src/src/archive-background'
import {
    clearArchive,
    closeArchiveStore,
    dropCopies,
    keepComments,
    keepPosts,
    markChecked,
    markLive,
    markWatched,
    showProfileCopies,
} from '../../src/src/archive-store'
import { _checkPace, _resetArchiveCheck, CHECK_REST_VIEWER_KEY, readOwnPages } from '../../src/src/archive-check'
import { _resetArchiveWatch, watchRound, WATCH_BACKOFF_KEY, WATCH_READS_KEY } from '../../src/src/archive-watch'
import { queuedChecksOf, WATCH_CHECKS_KEY } from '../../src/src/archive-messages'
import { VIEWER_CONNECT_KEY, VIEWER_IDENTITY_KEY, VIEWER_KEY, _viewerFetchState } from '../../src/src/viewer'
import { _resetLoggedInFetchState } from '../../src/src/logged-in-fetch'
import { isRateLimitedNow } from '../../src/src/request-gates'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const SETTINGS = { on: true, days: 30, resetAt: 0, profiles: false }
const TOKEN = 'ab'.repeat(16)
// When someone's watch began, kept as the list is rewritten
const SINCE = Date.now() - DAY
const REMOVALS_PAGE = 'chrome-extension://fakeid/src/removals.html'
const OPTIONS_PAGE = 'chrome-extension://fakeid/src/options.html'
const removalsTab = {
    url: REMOVALS_PAGE,
    tab: { id: 8, url: REMOVALS_PAGE, incognito: false, cookieStoreId: 'firefox-default' },
}
const STAND_IN = '[ Removed by moderator ]'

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

// Copies of theirs as pages keep them, made an hour ago and a minute apart,
// the first the newest
const copies = (author, ids, changes = {}) =>
    ids.map((id, i) => ({
        id,
        post: 't3_post',
        parent: 't3_post',
        subreddit: 'pics',
        author,
        created: Date.now() - HOUR - (i + 1) * MINUTE,
        html: `<p>Words of ${id}</p>`,
        seen: Date.now() - 2 * HOUR,
        ...changes,
    }))
const keepTheirPosts = (author, ids) =>
    keepPosts(
        ids.map((id, i) => ({
            id,
            subreddit: 'pics',
            author,
            created: Date.now() - 2 * HOUR - (i + 1) * MINUTE,
            title: `The title of ${id}`,
            seen: Date.now() - 2 * HOUR,
        })),
        'thread',
    )

// Every request, by the account it went as, and what it read: a person's
// listing tab, or the comment or post a check read on its own page. Listings
// a page at a time, by person and tab (for anyone not given one, a listing
// with a comment of theirs); own pages by id, a page's HTML, or a function
// answering, and a 404 for any other
let requests
let pages
let me
const as = request =>
    request.url.includes(`rv_viewer=${TOKEN}`) ? 'viewer' : request.credentials === 'include' ? 'login' : 'signed out'
const tabOf = url => {
    const match = /\/user\/([^/]+)\/(comments|submitted)\.json/.exec(url)
    return match && `${decodeURIComponent(match[1])}/${match[2]}`
}
const ownOf = url => {
    const comment = /\/comments\/[a-z0-9]+\/comment\/([a-z0-9]+)\//.exec(url)
    if (comment) return `t1_${comment[1]}`
    const post = /\/r\/[A-Za-z0-9_]+\/comments\/([a-z0-9]+)\/the_title_of_t3_\1\/(?:[?#]|$)/.exec(url)
    return post ? `t3_${post[1]}` : undefined
}
const readOf = url => tabOf(url) || ownOf(url) || new URL(url).pathname
const reads = () => requests.map(request => readOf(request.url))
const answer = async (url, init) => {
    url = String(url)
    requests.push({ url, credentials: init?.credentials })
    if (/\/api\/me\.json/.test(url)) return me()
    const tab = tabOf(url)
    if (tab) {
        if (!(tab in pages)) return tab.endsWith('/comments') ? listingOf(tab.split('/')[0]) : listing('t3', [])
        const next = pages[tab].shift()
        return typeof next === 'function' ? next() : (next ?? listing(tab.endsWith('/comments') ? 't1' : 't3', []))
    }
    const page = pages[ownOf(url)]
    if (typeof page === 'function') return page()
    if (typeof page === 'string') return res(200, page, 'text/html; charset=utf-8')
    return res(404, 'nothing here')
}
const removedPage = id => commentPage(id, { post: 't3_post', kind: 'removed' })

const signIn = () => fill([cookie('reddit_session', 'mine')])
const local = async key => (await browserMock.storage.local.get(key))[key]
const watching = list => browserMock.storage.local.set({ archive_watched: list })
const queued = async () => (await local(WATCH_CHECKS_KEY)) ?? {}
const at = t => vi.setSystemTime(t)
const fakeDate = () => vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] })
const viewerCookie = () => ({
    name: 'reddit_session',
    value: 'second',
    domain: '.reddit.com',
    path: '/',
    secure: true,
    httpOnly: true,
    hostOnly: false,
    expirationDate: Date.now() / 1000 + 86400,
})
const connect = () =>
    browserMock.storage.local.set({
        [VIEWER_KEY]: { name: 'second', token: TOKEN, cookies: [viewerCookie()], connectedAt: 1 },
        [VIEWER_IDENTITY_KEY]: { token: TOKEN, result: 'ok', t: Date.now() },
    })

// A record as the store holds it, or a thread's
const stored = async (name, key) => {
    const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('personal-archive')
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
    })
    try {
        return await new Promise(resolve => {
            const request = db.transaction(name).objectStore(name).get(key)
            request.onsuccess = () => resolve(request.result)
        })
    } finally {
        db.close()
    }
}

// A watch of someone whose read finds their copies missing: their listing
// lists one comment of theirs, and none of the copies kept
const readSomeone = async (ids = ['t1_c1']) => {
    signIn()
    await keepComments(copies('someone', ids))
    await watching([{ name: 'someone', since: SINCE }])
    await watchRound()
    requests = []
}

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
    vi.spyOn(browserMock.tabs, 'query').mockResolvedValue([{ id: 7, url: 'https://www.reddit.com/r/pics/' }])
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

describe('the checks a read starts', () => {
    it('are its newest copies due a check, at most 3 a tab, comments and then posts', async () => {
        signIn()
        fakeDate()
        const start = Date.now()
        await keepComments(copies('someone', ['t1_c1', 't1_c2', 't1_c3', 't1_c4', 't1_c5']))
        await keepTheirPosts('someone', ['t3_p1', 't3_p2'])
        await watching([{ name: 'someone', since: start - DAY }])
        await watchRound()
        expect(reads()).toEqual(['someone/comments', 'someone/submitted'])
        expect(await queued()).toEqual({
            someone: { since: start - DAY, resetAt: 0, at: start, ids: ['t1_c1', 't1_c2', 't1_c3', 't3_p1', 't3_p2'] },
        })
    })

    it('leave out a copy a check found neither way within the day, and take one found so a day ago', async () => {
        signIn()
        const now = Date.now()
        await keepComments(copies('someone', ['t1_lately', 't1_longago']))
        // Found neither way by a check, the first an hour ago and the second a
        // day and a minute ago
        await markChecked('t3_post', ['t1_lately'], now - HOUR)
        await markChecked('t3_post', ['t1_longago'], now - DAY - MINUTE)
        await watching([{ name: 'someone', since: now - DAY }])
        await watchRound()
        expect((await queued()).someone.ids).toEqual(['t1_longago'])
    })

    it('take the place of those its person’s last read started, and none found leaves none', async () => {
        signIn()
        await keepComments(copies('someone', ['t1_c1']))
        await watching([{ name: 'someone', since: SINCE }])
        // What their last read started, of a copy no longer kept, with the
        // checks' remote switch off, so the round goes straight to the read
        await browserMock.storage.local.set({
            dev_disable_archive_check: true,
            [WATCH_CHECKS_KEY]: {
                someone: { since: SINCE, resetAt: 0, at: Date.now() - 7 * HOUR, ids: ['t1_old'] },
            },
        })
        await watchRound()
        expect(reads()).toEqual(['someone/comments', 'someone/submitted'])
        expect((await queued()).someone.ids).toEqual(['t1_c1'])
        // Listed again at the next read: nothing missing
        requests = []
        pages['someone/comments'] = [
            listing('t1', [jsonComment('someone', 't1_someone'), jsonComment('someone', 't1_c1')]),
        ]
        await watching([{ name: 'someone', since: SINCE, readAt: Date.now() - 7 * HOUR }])
        await watchRound()
        expect(reads()).toEqual(['someone/comments', 'someone/submitted'])
        expect(await local(WATCH_CHECKS_KEY)).toBeUndefined()
    })
})

describe('a round', () => {
    it('checks what a read started before reading anyone, each page from the hour’s reads', async () => {
        await readSomeone()
        pages.t1_c1 = removedPage('t1_c1')
        const before = (await local(WATCH_READS_KEY)).length
        await watching([
            { name: 'someone', since: SINCE, readAt: Date.now() },
            { name: 'other', since: Date.now() - DAY },
        ])
        await watchRound()
        expect(reads()).toEqual(['t1_c1', 'other/comments', 'other/submitted'])
        expect((await local(WATCH_READS_KEY)).length).toBe(before + 3)
        expect(await local(WATCH_CHECKS_KEY)).toBeUndefined()
    })

    it('reads the oldest read’s checks first', async () => {
        signIn()
        const now = Date.now()
        await keepComments([...copies('first', ['t1_first']), ...copies('second', ['t1_second'])])
        await watching([
            { name: 'second', since: now - DAY, readAt: now - HOUR },
            { name: 'first', since: now - DAY, readAt: now - 2 * HOUR },
        ])
        await browserMock.storage.local.set({
            [WATCH_CHECKS_KEY]: {
                second: { since: now - DAY, resetAt: 0, at: now - HOUR, ids: ['t1_second'] },
                first: { since: now - DAY, resetAt: 0, at: now - 2 * HOUR, ids: ['t1_first'] },
            },
        })
        await watchRound()
        expect(reads()).toEqual(['t1_first', 't1_second'])
    })

    it('checks as many as the hour has room for, then waits for the next with what’s left, reading no one', async () => {
        signIn()
        fakeDate()
        const start = Date.now()
        await keepComments(copies('someone', ['t1_c1', 't1_c2', 't1_c3']))
        await watching([
            { name: 'someone', since: start - DAY, readAt: start - HOUR },
            { name: 'other', since: start - DAY },
        ])
        await browserMock.storage.local.set({
            [WATCH_READS_KEY]: [start - 5 * MINUTE, start - 4 * MINUTE, start - 3 * MINUTE, start - 2 * MINUTE],
            [WATCH_CHECKS_KEY]: {
                someone: { since: start - DAY, resetAt: 0, at: start - HOUR, ids: ['t1_c1', 't1_c2', 't1_c3'] },
            },
        })
        await watchRound()
        expect(reads()).toEqual(['t1_c1', 't1_c2'])
        expect((await queued()).someone.ids).toEqual(['t1_c3'])
        expect((await local(WATCH_READS_KEY)).length).toBe(6)
        requests = []
        at(start + 15 * MINUTE)
        await watchRound()
        expect(reads()).toEqual([])
        // The hour's first four reads gone by: the last check first, then the
        // person due
        at(start + 59 * MINUTE)
        await watchRound()
        expect(reads()).toEqual(['t1_c3', 'other/comments', 'other/submitted'])
        expect(await local(WATCH_CHECKS_KEY)).toBeUndefined()
    })

    it('keeps the checks across a restarted worker', async () => {
        await readSomeone()
        _resetArchiveBackground()
        _resetArchiveCheck()
        _resetArchiveWatch()
        await watchRound()
        expect(reads()).toEqual(['t1_c1'])
    })

    it('checks as the second account when one is connected, with none of the browser’s cookies', async () => {
        await readSomeone()
        await connect()
        await watchRound()
        expect(requests.map(request => [as(request), readOf(request.url)])).toEqual([['viewer', 't1_c1']])
        expect(requests[0].credentials).toBe('omit')
    })

    it('checks nothing with no Reddit login in the browser, keeping the checks and writing no saved line', async () => {
        await readSomeone()
        fill([])
        const lines = (await getDiagEntries()).length
        await watchRound()
        expect(reads()).toEqual([])
        expect((await queued()).someone.ids).toEqual(['t1_c1'])
        expect((await getDiagEntries()).length).toBe(lines)
    })

    it('checks nothing with the checks’ remote switch off, keeping them, and reads whoever is due', async () => {
        await readSomeone()
        await watching([
            { name: 'someone', since: SINCE, readAt: Date.now() },
            { name: 'other', since: Date.now() - DAY },
        ])
        await browserMock.storage.local.set({ dev_disable_archive_check: true })
        await watchRound()
        expect(reads()).toEqual(['other/comments', 'other/submitted'])
        expect((await queued()).someone.ids).toEqual(['t1_c1'])
    })

    it('waits for the next round while a page’s check reads (held low 58), keeping the checks and the hour’s reads', async () => {
        await readSomeone()
        const before = (await local(WATCH_READS_KEY)).length
        let answerCheck
        pages.t1_other = () => new Promise(resolve => (answerCheck = () => resolve(res(404, 'gone'))))
        const check = readOwnPages([{ id: 't1_other', post: 't3_post', subreddit: 'pics' }], async () => true)
        await vi.waitFor(() => expect(answerCheck).toBeDefined())
        requests = []
        await watchRound()
        expect(reads()).toEqual([])
        expect((await queued()).someone.ids).toEqual(['t1_c1'])
        expect((await local(WATCH_READS_KEY)).length).toBe(before)
        answerCheck()
        await check
    })

    it('checks nothing in the wait after a refused read, keeping the checks', async () => {
        await readSomeone()
        await browserMock.storage.local.set({ [WATCH_BACKOFF_KEY]: { refused: 1, t: Date.now(), who: ['other'] } })
        await watchRound()
        expect(reads()).toEqual([])
        expect((await queued()).someone.ids).toEqual(['t1_c1'])
    })

    it.each([
        ['dropped at its author’s deletion', () => dropCopies('t3_post', ['t1_c1'])],
        ['found removed by a page’s check', () => showProfileCopies('someone', ['t1_c1'], Date.now(), 'check')],
        ['found live by a page’s check', () => markLive('t3_post', ['t1_c1'], Date.now())],
        ['found neither way by a page’s check', () => markChecked('t3_post', ['t1_c1'], Date.now())],
    ])('leaves out, unread, a copy %s since its read', async (_, change) => {
        await readSomeone(['t1_c1', 't1_c2'])
        await change()
        await watchRound()
        expect(reads()).toEqual(['t1_c2'])
        expect(await local(WATCH_CHECKS_KEY)).toBeUndefined()
    })

    it('counts the checks’ reads when it comes to read someone, however long the round took to get to them', async () => {
        signIn()
        fakeDate()
        const start = Date.now()
        await keepComments(copies('someone', ['t1_c1', 't1_c2']))
        await watching([
            { name: 'someone', since: start - DAY, readAt: start - HOUR },
            { name: 'other', since: start - DAY },
        ])
        await browserMock.storage.local.set({
            [WATCH_READS_KEY]: [start - 10 * MINUTE, start - 9 * MINUTE, start - 8 * MINUTE],
            [WATCH_CHECKS_KEY]: {
                someone: { since: start - DAY, resetAt: 0, at: start - HOUR, ids: ['t1_c1', 't1_c2'] },
            },
        })
        // A minute goes by as the round looks at the checks, before they take
        // their reads
        const get = browserMock.storage.local.get
        vi.spyOn(browserMock.storage.local, 'get').mockImplementation(function (keys) {
            if (keys && typeof keys === 'object' && WATCH_CHECKS_KEY in keys && Date.now() === start) at(start + MINUTE)
            return get.call(this, keys)
        })
        await watchRound()
        // Three reads before and two checks leave one, too few for anyone's read
        expect(reads()).toEqual(['t1_c1', 't1_c2'])
        expect((await local(WATCH_READS_KEY)).length).toBe(5)
    })
})

describe('a check’s verdict', () => {
    it.each([
        ['removed by moderators', removedPage('t1_c1'), { removedAt: expect.any(Number), how: 'check' }],
        [
            'removed by Reddit',
            commentPage('t1_c1', { post: 't3_post', kind: 'reddit' }),
            { removedAt: expect.any(Number), how: 'check', byReddit: true },
        ],
        ['live', commentPage('t1_c1', { post: 't3_post' }), { liveAt: expect.any(Number) }],
        ['neither', () => res(404, 'gone'), { checkedAt: expect.any(Number) }],
    ])('goes into its copy: %s, leaving the checks, with its thread’s last visit unmoved', async (_, page, change) => {
        await readSomeone()
        const visited = (await stored('threads', 't3_post')).lastVisit
        pages.t1_c1 = page
        await watchRound()
        expect(reads()).toEqual(['t1_c1'])
        expect(await stored('comments', 't1_c1')).toMatchObject(change)
        expect((await stored('threads', 't3_post')).lastVisit).toBe(visited)
        expect(await local(WATCH_CHECKS_KEY)).toBeUndefined()
    })

    it('drops a copy its author deleted, and tells Reddit tabs', async () => {
        await readSomeone()
        pages.t1_c1 = commentPage('t1_c1', { post: 't3_post', kind: 'deleted' })
        await watchRound()
        expect(await stored('comments', 't1_c1')).toBeUndefined()
        expect(told).toContainEqual(expect.objectContaining({ action: 'archive-dropped', ids: ['t1_c1'] }))
        expect(await local(WATCH_CHECKS_KEY)).toBeUndefined()
    })

    it('takes Reddit’s mark on a comment edited since its copy was read as its author’s erasure', async () => {
        await readSomeone()
        pages.t1_c1 = commentPage('t1_c1', { post: 't3_post', kind: 'reddit', edited: true })
        await watchRound()
        expect(await stored('comments', 't1_c1')).toBeUndefined()
        expect(told).toContainEqual(expect.objectContaining({ action: 'archive-dropped', ids: ['t1_c1'] }))
    })

    it('drops a post its author deleted, and tells Reddit tabs', async () => {
        signIn()
        await keepTheirPosts('someone', ['t3_p1'])
        await watching([{ name: 'someone', since: SINCE }])
        await watchRound()
        requests = []
        pages.t3_p1 = postElement('t3_p1', {
            postTitle: 'The title of t3_p1',
            author: '[deleted]',
            banner: 'Sorry, this post has been removed by the moderators of r/pics.',
        })
        await watchRound()
        expect(reads()).toEqual(['t3_p1'])
        expect(await stored('posts', 't3_p1')).toBeUndefined()
        expect(told).toContainEqual(expect.objectContaining({ action: 'archive-dropped', ids: ['t3_p1'] }))
        expect(await local(WATCH_CHECKS_KEY)).toBeUndefined()
    })

    it('marks a post removed by its own page', async () => {
        signIn()
        await keepTheirPosts('someone', ['t3_p1'])
        await watching([{ name: 'someone', since: SINCE }])
        await watchRound()
        expect((await queued()).someone.ids).toEqual(['t3_p1'])
        requests = []
        pages.t3_p1 = postElement('t3_p1', { author: 'someone', postTitle: STAND_IN })
        await watchRound()
        expect(reads()).toEqual(['t3_p1'])
        expect(await stored('posts', 't3_p1')).toMatchObject({ removedAt: expect.any(Number), how: 'check' })
    })

    // Reddit's own removal of their post, weighed by the edit rule (Review 37,
    // findings 155 and 157; Review 38, finding 162)
    const keepTheirPost = async () => {
        signIn()
        await keepPosts(
            [
                {
                    id: 't3_p1',
                    subreddit: 'pics',
                    author: 'someone',
                    created: Date.now() - 2 * HOUR - MINUTE,
                    title: 'The title of t3_p1',
                    html: '<p>Text of t3_p1</p>',
                    seen: Date.now() - 2 * HOUR,
                },
            ],
            'thread',
        )
        await markWatched('someone')
        await watching([{ name: 'someone', since: SINCE }])
        await watchRound()
        expect((await queued()).someone.ids).toEqual(['t3_p1'])
        requests = []
    }

    // As of 2026-12-29 Reddit answers with the link alone
    it.each([
        ['title', () => postElement('t3_p1', { author: 'someone', postTitle: '[ Removed by Reddit ]' })],
        ['link', () => sentOn('/r/pics/comments/p1/removed_by_reddit/')],
    ])('marks a post under Reddit’s %s Reddit’s removal, deleting its text on new reddit’s markup as its copy is marked watched, and tells Reddit tabs', async (_, itsPage) => {
        await keepTheirPost()
        pages.t3_p1 = itsPage()
        await watchRound()
        expect(reads()).toEqual(['t3_p1'])
        expect(await stored('posts', 't3_p1')).toMatchObject({
            removedAt: expect.any(Number),
            how: 'check',
            byReddit: true,
            html: '',
            title: 'The title of t3_p1',
        })
        expect(told).toContainEqual({ action: 'archive-text-gone', ids: ['t3_p1'] })
        expect(await local(WATCH_CHECKS_KEY)).toBeUndefined()
    })

    it('takes old reddit’s box alone on a post edited since its copy was read as its author’s erasure', async () => {
        await keepTheirPost()
        pages.t3_p1 = oldThread([], {
            post: 't3_p1',
            postThing: oldPost('t3_p1', {
                author: 'someone',
                title: 'The title of t3_p1',
                boxText: '[removed]',
                takedown: true,
                edited: true,
            }),
        })
        await watchRound()
        expect(reads()).toEqual(['t3_p1'])
        expect(await stored('posts', 't3_p1')).toBeUndefined()
        expect(told).toContainEqual(expect.objectContaining({ action: 'archive-dropped', ids: ['t3_p1'] }))
    })

    it('makes a removal found known, so a later read neither misses nor checks it', async () => {
        signIn()
        fakeDate()
        const start = Date.now()
        await keepComments(copies('someone', ['t1_c1']))
        await watching([{ name: 'someone', since: start - DAY }])
        await watchRound()
        pages.t1_c1 = removedPage('t1_c1')
        at(start + 15 * MINUTE)
        await watchRound()
        requests = []
        at(start + 6 * HOUR)
        await watchRound()
        expect(reads()).toEqual(['someone/comments', 'someone/submitted'])
        expect(await local(WATCH_CHECKS_KEY)).toBeUndefined()
    })
})

describe('a check that stops', () => {
    it('drops a copy whose page didn’t come back, ends the round and leaves the rest for the next', async () => {
        await readSomeone(['t1_c1', 't1_c2'])
        await watching([
            { name: 'someone', since: SINCE, readAt: Date.now() },
            { name: 'other', since: Date.now() - DAY },
        ])
        pages.t1_c1 = () => res(500, 'oops')
        await watchRound()
        expect(reads()).toEqual(['t1_c1'])
        expect((await queued()).someone.ids).toEqual(['t1_c2'])
        // Not dated as checked, unlike a weekly read's
        expect(await stored('comments', 't1_c1')).not.toHaveProperty('checkedAt')
        // Not a refused read: the next round waits no longer
        expect(await local(WATCH_BACKOFF_KEY)).toBeUndefined()
        requests = []
        pages.t1_c2 = removedPage('t1_c2')
        await watchRound()
        expect(reads()).toEqual(['t1_c2', 'other/comments', 'other/submitted'])
    })

    it('rests every read of Reddit’s at a 429, keeping the copy', async () => {
        await readSomeone()
        pages.t1_c1 = () => res(429, 'slow down')
        await watchRound()
        expect(reads()).toEqual(['t1_c1'])
        expect(await isRateLimitedNow()).toBe(true)
        expect((await queued()).someone.ids).toEqual(['t1_c1'])
        requests = []
        await watchRound()
        expect(reads()).toEqual([])
    })

    it('rests the second account at the edge’s block page, the login checking the rest at the next round', async () => {
        await readSomeone(['t1_c1', 't1_c2'])
        await connect()
        pages.t1_c1 = () => blockPage()
        await watchRound()
        expect(await local(CHECK_REST_VIEWER_KEY)).toMatchObject({ token: TOKEN })
        expect((await queued()).someone.ids).toEqual(['t1_c2'])
        requests = []
        pages.t1_c2 = removedPage('t1_c2')
        await watchRound()
        expect(requests.map(request => [as(request), readOf(request.url)])).toEqual([['login', 't1_c2']])
    })

    it.each([
        [
            'the person stopped',
            () => watching([{ name: 'other', since: Date.now() - DAY }]),
            { recorded: true, left: undefined },
        ],
        [
            'the person paused',
            () => watching([{ name: 'someone', since: SINCE, paused: Date.now() }]),
            { recorded: true, left: undefined },
        ],
        [
            'the person started again',
            () => watching([{ name: 'someone', since: Date.now() }]),
            { recorded: true, left: undefined },
        ],
        [
            'the archive cleared',
            async () => {
                await browserMock.storage.local.set({ [ARCHIVE_SETTINGS_KEY]: { ...SETTINGS, resetAt: Date.now() } })
                _resetArchiveBackground()
            },
            { recorded: false, left: undefined },
        ],
        [
            'watching’s remote switch off',
            () => browserMock.storage.local.set({ dev_disable_archive_watch: true }),
            { recorded: true, left: ['t1_c2'] },
        ],
        [
            'the checks’ remote switch off',
            () => browserMock.storage.local.set({ dev_disable_archive_check: true }),
            { recorded: true, left: ['t1_c2'] },
        ],
        ['the browser signed out of Reddit', () => fill([]), { recorded: true, left: ['t1_c2'] }],
        [
            'a second account signing in',
            () =>
                browserMock.storage.local.set({
                    [VIEWER_CONNECT_KEY]: { started: Date.now(), mainUser: 'Me_Myself', main: [] },
                }),
            { recorded: true, left: ['t1_c2'] },
        ],
    ])(
        'stops before its next page with %s, giving back the read it didn’t make',
        async (_, change, { recorded, left }) => {
            await readSomeone(['t1_c1', 't1_c2'])
            const before = (await local(WATCH_READS_KEY)).length
            pages.t1_c1 = async () => {
                await change()
                return res(200, removedPage('t1_c1'), 'text/html; charset=utf-8')
            }
            await watchRound()
            expect(reads()).toEqual(['t1_c1'])
            expect(Boolean((await stored('comments', 't1_c1')).removedAt)).toBe(recorded)
            expect((await queued()).someone?.ids).toEqual(left)
            expect((await local(WATCH_READS_KEY)).length).toBe(before + 1)
        },
    )

    it('leaves alone checks another read put in place of those it was reading', async () => {
        await readSomeone(['t1_c1', 't1_c2'])
        // Written here: no read of a person runs while a round checks
        const theirs = { someone: { since: SINCE, resetAt: 0, at: Date.now() + MINUTE, ids: ['t1_c1', 't1_c2'] } }
        pages.t1_c1 = async () => {
            await browserMock.storage.local.set({ [WATCH_CHECKS_KEY]: theirs })
            return res(200, removedPage('t1_c1'), 'text/html; charset=utf-8')
        }
        await watchRound()
        expect(reads()).toEqual(['t1_c1', 't1_c2'])
        expect(await queued()).toEqual(theirs)
    })
})

describe('a person’s checks go', () => {
    it('when the watch stops', async () => {
        await readSomeone()
        expect(
            await background.send({ action: 'archive-watch', op: 'stop', name: 'SomeOne' }, removalsTab),
        ).toMatchObject({ ok: true })
        expect(await local(WATCH_CHECKS_KEY)).toBeUndefined()
    })

    it('when they’re paused', async () => {
        await readSomeone()
        await watching([{ name: 'someone', since: SINCE, readAt: Date.now() - 7 * HOUR }])
        await browserMock.storage.local.set({ dev_disable_archive_check: true })
        pages['someone/comments'] = [() => json(404, { message: 'Not Found', error: 404 })]
        await watchRound()
        expect((await local('archive_watched'))[0]).toHaveProperty('paused')
        expect(await local(WATCH_CHECKS_KEY)).toBeUndefined()
    })

    it('when the archive is cleared', async () => {
        await readSomeone()
        await background.send({ action: 'archive-clear' }, { url: OPTIONS_PAGE })
        expect(await local(WATCH_CHECKS_KEY)).toBeUndefined()
    })

    it.each([
        ['started again', () => ({ name: 'someone', since: Date.now(), readAt: Date.now() })],
        [
            'of an archive turned off and on since',
            async () => {
                await browserMock.storage.local.set({ [ARCHIVE_SETTINGS_KEY]: { ...SETTINGS, resetAt: Date.now() } })
                _resetArchiveBackground()
                return { name: 'someone', since: SINCE, readAt: Date.now() }
            },
        ],
    ])('unread, at the next round, when they’re of a watch %s, which reads whoever is due', async (_, change) => {
        await readSomeone()
        const someone = await change()
        await watching([someone, { name: 'other', since: Date.now() - DAY }])
        await watchRound()
        expect(reads()).toEqual(['other/comments', 'other/submitted'])
        expect(await local(WATCH_CHECKS_KEY)).toBeUndefined()
    })
})

describe('the checks as stored', () => {
    const entry = { since: 1000, resetAt: 0, at: 2000, ids: ['t1_a'] }

    it('are an object of entries, or nothing', () => {
        for (const stored of [undefined, null, 'someone', 5, [entry], []]) expect(queuedChecksOf(stored)).toEqual({})
    })

    it('keep an entry only under a name in lower case, with its times, its resetAt and a list of ids', () => {
        expect(
            queuedChecksOf({
                someone: entry,
                SomeOne: entry,
                'not a name': entry,
                nosince: { ...entry, since: 0 },
                noat: { ...entry, at: 'later' },
                negative: { ...entry, resetAt: -1 },
                fraction: { ...entry, resetAt: 1.5 },
                noids: { ...entry, ids: 't1_a' },
                none: { ...entry, ids: ['t2_a', 'x', 5, 't1_', 't1_A'] },
                nothing: null,
            }),
        ).toEqual({ someone: entry })
    })

    it('keep each id once, at most 3 comments and then at most 3 posts', () => {
        const ids = ['t3_p1', 't1_c1', 't1_c1', 't3_p2', 't1_c2', 't1_c3', 't1_c4', 't3_p3', 't3_p4']
        expect(queuedChecksOf({ someone: { ...entry, ids } }).someone.ids).toEqual([
            't1_c1',
            't1_c2',
            't1_c3',
            't3_p1',
            't3_p2',
            't3_p3',
        ])
    })

    it('keep at most 10 people, the first', () => {
        const names = Array.from({ length: 12 }, (_, i) => `person${i}`)
        expect(Object.keys(queuedChecksOf(Object.fromEntries(names.map(name => [name, entry]))))).toEqual(
            names.slice(0, 10),
        )
    })
})
