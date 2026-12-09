// Watching's block reads (SUBREDDIT-REMOVALS-PLAN-2026-12.md, Step 4's
// "Blocks" and "Budget"; archive-watch.ts): while the second account reads a
// watched person, their read starts with the person's own login reading
// their comments listing's first page, at the watch's start and then about
// once a day, within the hour's 6 reads. Reddit isn't showing them to the
// watcher when a read by the person's own login lists any item that reads
// "[unavailable]", is refused for the profile, or lists nothing of theirs
// while the second account's read of their comments, next, lists items: then
// nothing from the read is kept, and the watch pauses, deleting everything of
// theirs kept here but their known removals (W1 of review-0601, the user's
// pick, 12-08). The rounds themselves are archive_watch_round.test.js's.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { blockPage, json, res } from '../mocks/responses.js'
import { cookie, fill } from '../mocks/cookies.js'
import { ARCHIVE_SETTINGS_KEY } from '../../src/src/storage'
import { _resetArchiveBackground } from '../../src/src/archive-background'
import {
    clearArchive,
    closeArchiveStore,
    keepComments,
    keepPosts,
    showCopies,
    showPost,
} from '../../src/src/archive-store'
import { _checkPace, _resetArchiveCheck, CHECK_REST_LOGIN_KEY } from '../../src/src/archive-check'
import { _resetArchiveWatch, watchRound, WATCH_BACKOFF_KEY, WATCH_READS_KEY } from '../../src/src/archive-watch'
import { VIEWER_CONNECT_KEY, VIEWER_IDENTITY_KEY, VIEWER_KEY, _viewerFetchState } from '../../src/src/viewer'
import { WATCH_CHECKS_KEY } from '../../src/src/archive-messages'
import { _resetLoggedInFetchState } from '../../src/src/logged-in-fetch'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const SETTINGS = { on: true, days: 30, resetAt: 0, profiles: false }
// When a watch began, for tests that start it again a millisecond later
const SINCE = Date.now() - DAY
const TOKEN = 'ab'.repeat(16)
const BLOCKED = '[unavailable]'

// A person's listing items, as archive_watch_read.test.js gives them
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
const jsonPost = (name, id, changes = {}) => ({
    name: id,
    author: name,
    title: `Title of ${id}`,
    selftext: `Words of ${id}`,
    selftext_html: `<div class="md"><p>Words of ${id}</p>\n</div>`,
    subreddit: 'pics',
    created_utc: (Date.now() - HOUR) / 1000,
    score: 5,
    url: `https://www.reddit.com/r/pics/comments/${id.slice(3)}/title/`,
    removed_by_category: null,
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

// Copies as pages keep them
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

// Every request, by the account it went as; each person's listings, by
// account and tab ('login:name/tab' or 'viewer:name/tab', else 'name/tab' for
// either), a page at a time (an empty one past them, and for anyone not given
// one, a listing with a comment of theirs); and me.json naming the second
// account
let requests
let pages
let me
const as = request =>
    request.url.includes(`rv_viewer=${TOKEN}`) ? 'viewer' : request.credentials === 'include' ? 'login' : 'signed out'
const tabOf = url => {
    const match = /\/user\/([^/]+)\/(comments|submitted)\.json/.exec(url)
    return match && { name: decodeURIComponent(match[1]), tab: match[2] }
}
// The listings read, by account, leaving out me.json
const reads = () =>
    requests.flatMap(request => {
        const read = tabOf(request.url)
        return read ? [[as(request), `${read.name}/${read.tab}`]] : []
    })
const answer = async (url, init) => {
    const request = { url: String(url), credentials: init?.credentials, at: Date.now() }
    requests.push(request)
    if (/\/api\/me\.json/.test(url)) return me()
    const read = tabOf(String(url))
    if (!read) return res(404, 'nothing here')
    const key = [`${as(request)}:${read.name}/${read.tab}`, `${read.name}/${read.tab}`].find(key => key in pages)
    if (!key) return read.tab === 'comments' ? listingOf(read.name) : listing('t3', [])
    const next = pages[key].shift()
    return typeof next === 'function' ? next() : (next ?? listing(read.tab === 'comments' ? 't1' : 't3', []))
}

// The removals page, in a tab of its own
const REMOVALS_PAGE = 'chrome-extension://fakeid/src/removals.html'
const removalsTab = () => ({
    url: REMOVALS_PAGE,
    tab: { id: 8, url: REMOVALS_PAGE, incognito: false, cookieStoreId: 'firefox-default' },
})

// The browser's login, and the second account
const signIn = () => fill([cookie('reddit_session', 'mine')])
const connect = async () => {
    await browserMock.storage.local.set({
        [VIEWER_KEY]: {
            name: 'second',
            token: TOKEN,
            cookies: [
                {
                    name: 'reddit_session',
                    value: 'second',
                    domain: '.reddit.com',
                    path: '/',
                    secure: true,
                    httpOnly: true,
                    hostOnly: false,
                    expirationDate: Date.now() / 1000 + 30 * 86400,
                },
            ],
            connectedAt: 1,
        },
        [VIEWER_IDENTITY_KEY]: { token: TOKEN, result: 'ok', t: Date.now() },
    })
}
const signedIn = async () => {
    signIn()
    await connect()
}

const local = async key => (await browserMock.storage.local.get(key))[key]
const watching = list => browserMock.storage.local.set({ archive_watched: list })
const watched = async () => local('archive_watched')
const at = t => vi.setSystemTime(t)
const fakeDate = () => vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] })

// A comment and a post of theirs kept from pages, a comment and a post of
// theirs found removed before, which a pause keeps, and someone else's comment
const keepTheirs = async () => {
    await keepComments([comment('someone', 't1_read'), comment('someone', 't1_removed'), comment('other', 't1_others')])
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
// The ids of every copy kept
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
// What a pause leaves: the person paused and everything of theirs but their
// known removals deleted, outright, as forgetting does, and Reddit tabs told so
const expectPaused = async (since = SINCE) => {
    expect((await watched())[0]).toEqual({ name: 'someone', since, paused: expect.any(Number) })
    expect(await stored()).toEqual(['t1_others', 't1_removed', 't3_removed'])
    expect(told).toEqual(
        expect.arrayContaining([{ action: 'archive-changed', on: true, profiles: true, owner: 'someone' }]),
    )
    expect(told.find(message => message.action === 'archive-forgotten').ids.sort()).toEqual(['t1_read', 't3_theirs'])
    expect(told.some(message => message.action === 'archive-dropped')).toBe(false)
}

const LOGIN_COMMENTS = ['login', 'someone/comments']
const VIEWER_READ = [
    ['viewer', 'someone/comments'],
    ['viewer', 'someone/submitted'],
]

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
    fill([])
    closeArchiveStore()
})

describe('the block read', () => {
    it('starts the second account’s read of someone with the login’s read of their comments’ first page, before anything is kept, and notes when', async () => {
        await signedIn()
        fakeDate()
        const start = Date.now()
        await watching([{ name: 'someone', since: SINCE }])
        // One page, though the listing goes on
        pages['login:someone/comments'] = [listing('t1', [jsonComment('someone', 't1_seen')], 't1_seen')]
        await watchRound()
        expect(reads()).toEqual([LOGIN_COMMENTS, ...VIEWER_READ])
        expect(requests[0].url).toBe('https://www.reddit.com/user/someone/comments.json?sort=new&limit=100&raw_json=1')
        expect(requests[0].credentials).toBe('include')
        expect(await watched()).toEqual([{ name: 'someone', since: SINCE, readAt: start, blockReadAt: start }])
        // Kept from the second account's read alone
        expect(await stored()).toEqual(['t1_someone'])
        expect(await local(WATCH_READS_KEY)).toHaveLength(3)
    })

    it('goes with the first read 23 hours or more after the last one, so about once a day while reads go every 6 hours', async () => {
        await signedIn()
        fakeDate()
        const start = Date.now()
        await watching([{ name: 'someone', since: SINCE }])
        const round = async hours => {
            requests = []
            at(start + hours * HOUR)
            await watchRound()
            return reads()
        }
        expect(await round(0)).toEqual([LOGIN_COMMENTS, ...VIEWER_READ])
        expect(await round(6)).toEqual(VIEWER_READ)
        expect(await round(12)).toEqual(VIEWER_READ)
        expect(await round(18)).toEqual(VIEWER_READ)
        expect((await watched())[0].blockReadAt).toBe(start)
        expect(await round(24)).toEqual([LOGIN_COMMENTS, ...VIEWER_READ])
        expect((await watched())[0]).toMatchObject({ readAt: start + 24 * HOUR, blockReadAt: start + 24 * HOUR })
    })

    it.each([
        ['made 23 hours ago', true, () => Date.now() - 23 * HOUR],
        ['made a minute under 23 hours ago', false, () => Date.now() - 23 * HOUR + MINUTE],
        ['dated ahead of now, by a clock since put right', true, () => Date.now() + HOUR],
        // An hour before a watch started an hour ago
        ['dated before the watch began', true, () => Date.now() - 2 * HOUR, () => Date.now() - HOUR],
    ])('with the last one %s, is due: %s', async (_, due, last, since = () => SINCE) => {
        await signedIn()
        fakeDate()
        await watching([{ name: 'someone', since: since(), blockReadAt: last() }])
        await watchRound()
        expect(reads()).toEqual(due ? [LOGIN_COMMENTS, ...VIEWER_READ] : VIEWER_READ)
    })

    it('isn’t made with no second account, every read being the login’s own, and one made before stays as it was', async () => {
        signIn()
        const made = Date.now() - 2 * DAY
        await watching([
            { name: 'someone', since: SINCE - 2 * DAY, blockReadAt: made },
            { name: 'fresh', since: SINCE },
        ])
        await watchRound()
        await watchRound()
        expect(reads()).toEqual([
            ['login', 'someone/comments'],
            ['login', 'someone/submitted'],
            ['login', 'fresh/comments'],
            ['login', 'fresh/submitted'],
        ])
        const [someone, fresh] = await watched()
        expect(someone.blockReadAt).toBe(made)
        expect(fresh).not.toHaveProperty('blockReadAt')
    })

    it('counts among the hour’s 6 reads: someone due one isn’t read with only 2 left, and someone not due one is', async () => {
        await signedIn()
        const now = Date.now()
        await browserMock.storage.local.set({
            [WATCH_READS_KEY]: [now - 50 * MINUTE, now - 40 * MINUTE, now - 30 * MINUTE, now - 20 * MINUTE],
        })
        await watching([{ name: 'someone', since: SINCE }])
        await watchRound()
        expect(requests).toEqual([])
        expect((await watched())[0]).not.toHaveProperty('readAt')
        await watching([{ name: 'someone', since: SINCE, blockReadAt: now - HOUR }])
        await watchRound()
        expect(reads()).toEqual(VIEWER_READ)
    })

    it('leaves the second account’s read a later page of their comments only while the hour has room for it after the block read and their posts’ first page', async () => {
        await signedIn()
        const now = Date.now()
        await browserMock.storage.local.set({
            [WATCH_READS_KEY]: [now - 50 * MINUTE, now - 40 * MINUTE, now - 30 * MINUTE],
        })
        await watching([{ name: 'someone', since: SINCE }])
        const recent = (id, minutes) => jsonComment('someone', id, { created_utc: (now - minutes * MINUTE) / 1000 })
        pages['viewer:someone/comments'] = [
            listing('t1', [recent('t1_a', 10)], 't1_a'),
            listing('t1', [recent('t1_b', 20)], 't1_b'),
        ]
        await watchRound()
        expect(reads()).toEqual([LOGIN_COMMENTS, ...VIEWER_READ])
        expect(await local(WATCH_READS_KEY)).toHaveLength(6)
    })

    it('waits while the login rests, reading no one due one, and the second account reads someone not due one', async () => {
        await signedIn()
        await browserMock.storage.local.set({ [CHECK_REST_LOGIN_KEY]: { t: Date.now() - MINUTE } })
        await watching([{ name: 'someone', since: SINCE }])
        await watchRound()
        expect(requests).toEqual([])
        await watching([{ name: 'someone', since: SINCE, blockReadAt: Date.now() - HOUR }])
        await watchRound()
        expect(reads()).toEqual(VIEWER_READ)
    })

    it('is made for someone started again after a pause, before anything of theirs is kept', async () => {
        await signedIn()
        await watching([
            { name: 'someone', since: SINCE, readAt: Date.now() - 7 * HOUR, blockReadAt: Date.now() - HOUR },
        ])
        pages['viewer:someone/comments'] = [json(404, { message: 'Not Found', error: 404 }), () => listingOf('someone')]
        await watchRound()
        expect(reads()).toEqual([['viewer', 'someone/comments']])
        expect((await watched())[0]).toHaveProperty('paused')
        // The removals page's Start again
        expect(await background.send({ action: 'archive-watch', op: 'start', name: 'someone' }, removalsTab())).toEqual(
            { ok: true },
        )
        requests = []
        await watchRound()
        expect(reads()).toEqual([LOGIN_COMMENTS, ...VIEWER_READ])
        expect(await stored()).toEqual(['t1_someone'])
    })
})

describe('Reddit not showing them to the login', () => {
    it.each([
        ['its author', { author: BLOCKED }],
        ['its words', { body: BLOCKED }],
    ])(
        'pauses someone when the login’s block read lists a comment of theirs reading "[unavailable]" in %s, the second account reading nothing',
        async (_, changes) => {
            await signedIn()
            await keepTheirs()
            await watching([{ name: 'someone', since: SINCE }])
            // A refused read's wait, over: the block read answers, which ends it
            await browserMock.storage.local.set({
                [WATCH_BACKOFF_KEY]: { refused: 1, t: Date.now() - HOUR, who: ['other'] },
            })
            pages['login:someone/comments'] = [
                listing('t1', [jsonComment('someone', 't1_live'), jsonComment('someone', 't1_x', changes)]),
            ]
            await watchRound()
            expect(reads()).toEqual([LOGIN_COMMENTS])
            await expectPaused()
            expect(await local(WATCH_BACKOFF_KEY)).toBeUndefined()
        },
    )

    it.each([
        ['gone (404)', () => json(404, { message: 'Not Found', error: 404 })],
        ['gone (410)', () => res(410, 'gone')],
        [
            'refused for the profile (a 403 that isn’t the edge’s block page)',
            () => json(403, { reason: 'suspended', message: 'Forbidden', error: 403 }),
        ],
    ])('pauses someone whose comments the login finds %s, the second account reading nothing', async (_, refusal) => {
        await signedIn()
        await keepTheirs()
        await watching([{ name: 'someone', since: SINCE }])
        pages['login:someone/comments'] = [refusal]
        await watchRound()
        expect(reads()).toEqual([LOGIN_COMMENTS])
        await expectPaused()
    })

    it('pauses someone the login’s block read lists nothing of while the second account’s read of their comments lists them, keeping nothing from it', async () => {
        await signedIn()
        await keepTheirs()
        await watching([{ name: 'someone', since: SINCE }])
        pages['login:someone/comments'] = [listing('t1', [])]
        pages['viewer:someone/comments'] = [listing('t1', [jsonComment('someone', 't1_new')])]
        await watchRound()
        expect(reads()).toEqual([LOGIN_COMMENTS, ...VIEWER_READ])
        await expectPaused()
    })

    it('counts what isn’t by them as nothing of theirs', async () => {
        await signedIn()
        await keepTheirs()
        await watching([{ name: 'someone', since: SINCE }])
        pages['login:someone/comments'] = [listing('t1', [jsonComment('someone_else', 't1_other')])]
        await watchRound()
        expect(reads()).toEqual([LOGIN_COMMENTS, ...VIEWER_READ])
        await expectPaused()
    })

    it('reads on when neither lists a comment of theirs, judging the posts the second account lists, and notes the block read', async () => {
        await signedIn()
        await watching([{ name: 'someone', since: SINCE }])
        pages['login:someone/comments'] = [listing('t1', [])]
        pages['viewer:someone/comments'] = [listing('t1', [])]
        pages['viewer:someone/submitted'] = [listing('t3', [jsonPost('someone', 't3_new')])]
        await watchRound()
        const [person] = await watched()
        expect(person).not.toHaveProperty('paused')
        expect(person.blockReadAt).toBe(person.readAt)
        expect(await stored()).toEqual(['t3_new'])
    })

    it('rests the login’s watch reads and checks half an hour at the edge’s block page in both cache modes, refusing the read, and the block read waits for the login', async () => {
        await signedIn()
        fakeDate()
        const start = Date.now()
        await watching([{ name: 'someone', since: SINCE }])
        pages['login:someone/comments'] = [blockPage, blockPage, () => listingOf('someone')]
        await watchRound()
        expect(reads()).toEqual([LOGIN_COMMENTS, LOGIN_COMMENTS])
        expect(await local(CHECK_REST_LOGIN_KEY)).toEqual({ t: start })
        expect(await local(WATCH_BACKOFF_KEY)).toEqual({ refused: 1, t: start, who: ['someone'] })
        expect((await watched())[0]).toEqual({ name: 'someone', since: SINCE })
        // The refused read's wait over, a minute early, while the login still rests
        requests = []
        at(start + 29.5 * MINUTE)
        await watchRound()
        expect(reads()).toEqual([])
        at(start + 30 * MINUTE)
        await watchRound()
        expect(reads()).toEqual([LOGIN_COMMENTS, ...VIEWER_READ])
        expect(await watched()).toEqual([
            { name: 'someone', since: SINCE, readAt: start + 30 * MINUTE, blockReadAt: start + 30 * MINUTE },
        ])
    })

    it('by a 429 rests every read of Reddit’s, refusing the read', async () => {
        await signedIn()
        await watching([{ name: 'someone', since: SINCE }])
        pages['login:someone/comments'] = [res(429, 'too many')]
        await watchRound()
        expect(reads()).toEqual([LOGIN_COMMENTS])
        expect(await local(WATCH_BACKOFF_KEY)).toMatchObject({ refused: 1 })
        await vi.waitFor(async () => expect(await local('rate_limit_until')).toBeGreaterThan(Date.now()))
    })

    it.each([
        ['a 500', () => res(500, 'oops')],
        ['an answer that isn’t a listing', () => res(200, '<html>a challenge</html>', 'text/html')],
        ['no answer', () => Promise.reject(new TypeError('Failed to fetch'))],
    ])('counts %s as refused, noting no block read, the second account reading nothing', async (_, refusal) => {
        await signedIn()
        await watching([{ name: 'someone', since: SINCE }])
        pages['login:someone/comments'] = [refusal, refusal]
        await watchRound()
        expect(reads().every(read => read[0] === 'login')).toBe(true)
        expect(await local(WATCH_BACKOFF_KEY)).toMatchObject({ refused: 1 })
        expect(await watched()).toEqual([{ name: 'someone', since: SINCE }])
    })
})

describe('the login’s own reads, with no second account', () => {
    it.each([
        ['a comment’s author', 'comments', () => jsonComment('someone', 't1_x', { author: BLOCKED })],
        ['a comment’s words', 'comments', () => jsonComment('someone', 't1_x', { body: BLOCKED })],
        ['a post’s author', 'submitted', () => jsonPost('someone', 't3_x', { author: BLOCKED })],
        ['a post’s words', 'submitted', () => jsonPost('someone', 't3_x', { selftext: BLOCKED })],
        ['a post’s title', 'submitted', () => jsonPost('someone', 't3_x', { title: BLOCKED })],
    ])(
        'pause someone when either tab lists an item reading "[unavailable]" in %s, keeping nothing from the read',
        async (_, tab, item) => {
            signIn()
            await keepTheirs()
            await watching([{ name: 'someone', since: SINCE }])
            pages['someone/comments'] = [
                listing('t1', [jsonComment('someone', 't1_new'), ...(tab === 'comments' ? [item()] : [])]),
            ]
            pages['someone/submitted'] = [
                listing('t3', [jsonPost('someone', 't3_new'), ...(tab === 'submitted' ? [item()] : [])]),
            ]
            await watchRound()
            expect(reads()).toEqual([
                ['login', 'someone/comments'],
                ['login', 'someone/submitted'],
            ])
            await expectPaused()
        },
    )

    it('pause for an "[unavailable]" item on a later page too', async () => {
        signIn()
        await keepTheirs()
        await watching([{ name: 'someone', since: SINCE }])
        pages['someone/comments'] = [
            listing('t1', [jsonComment('someone', 't1_new')], 't1_new'),
            listing('t1', [jsonComment('someone', 't1_x', { body: BLOCKED })]),
        ]
        await watchRound()
        expect(reads()).toEqual([
            ['login', 'someone/comments'],
            ['login', 'someone/comments'],
            ['login', 'someone/submitted'],
        ])
        await expectPaused()
    })
})

describe('the second account’s reads', () => {
    it('leave an item reading "[unavailable]" unkept and unjudged, pausing no one', async () => {
        await signedIn()
        await watching([{ name: 'someone', since: SINCE, blockReadAt: Date.now() - HOUR }])
        pages['viewer:someone/comments'] = [
            listing('t1', [jsonComment('someone', 't1_x', { body: BLOCKED }), jsonComment('someone', 't1_new')]),
        ]
        pages['viewer:someone/submitted'] = [listing('t3', [jsonPost('someone', 't3_x', { title: BLOCKED })])]
        await watchRound()
        expect(reads()).toEqual(VIEWER_READ)
        expect((await watched())[0]).not.toHaveProperty('paused')
        expect(await stored()).toEqual(['t1_new'])
    })

    it('judge nothing from a read listing only a post whose title reads "[unavailable]"', async () => {
        await signedIn()
        // Their copies, which a read judging its listing would find missing
        await keepTheirs()
        await watching([{ name: 'someone', since: SINCE, blockReadAt: Date.now() - HOUR }])
        pages['viewer:someone/comments'] = [listing('t1', [])]
        pages['viewer:someone/submitted'] = [listing('t3', [jsonPost('someone', 't3_x', { title: BLOCKED })])]
        await watchRound()
        expect(reads()).toEqual(VIEWER_READ)
        expect((await watched())[0]).toEqual({
            name: 'someone',
            since: SINCE,
            readAt: expect.any(Number),
            blockReadAt: expect.any(Number),
            unjudged: 1,
        })
        expect(await local(WATCH_CHECKS_KEY)).toBeUndefined()
        expect(await stored()).toEqual(['t1_others', 't1_read', 't1_removed', 't3_removed', 't3_theirs'])
    })
})

describe('a block read stopped', () => {
    it.each([
        [
            'a second account starts signing in',
            () =>
                browserMock.storage.local.set({
                    [VIEWER_CONNECT_KEY]: { started: Date.now(), mainUser: 'Me_Myself', main: [] },
                }),
        ],
        ['Reddit limits the extension', () => browserMock.storage.local.set({ rate_limit_until: Date.now() + MINUTE })],
        ['they’re stopped and started again', () => watching([{ name: 'someone', since: SINCE + 1 }])],
        ['the remote switch goes off', () => browserMock.storage.local.set({ dev_disable_archive_watch: true })],
    ])('sends no more pages once %s, keeping nothing and noting no block read', async (_, change) => {
        await signedIn()
        await watching([{ name: 'someone', since: SINCE }])
        pages['login:someone/comments'] = [
            async () => {
                await change()
                return listingOf('someone')
            },
        ]
        await watchRound()
        expect(reads()).toEqual([LOGIN_COMMENTS])
        expect((await watched())[0]).not.toHaveProperty('readAt')
        expect((await watched())[0]).not.toHaveProperty('blockReadAt')
        expect(await stored()).toEqual([])
    })

    it('is made again at the next read when the second account’s read after it is refused', async () => {
        await signedIn()
        fakeDate()
        const start = Date.now()
        await watching([{ name: 'someone', since: SINCE }])
        pages['viewer:someone/comments'] = [res(500, 'oops'), () => listingOf('someone')]
        await watchRound()
        expect(reads()).toEqual([LOGIN_COMMENTS, ['viewer', 'someone/comments']])
        expect(await watched()).toEqual([{ name: 'someone', since: SINCE }])
        expect(await stored()).toEqual([])
        requests = []
        at(start + 30 * MINUTE)
        await watchRound()
        expect(reads()).toEqual([LOGIN_COMMENTS, ...VIEWER_READ])
        expect(await watched()).toEqual([
            { name: 'someone', since: SINCE, readAt: start + 30 * MINUTE, blockReadAt: start + 30 * MINUTE },
        ])
    })
})
