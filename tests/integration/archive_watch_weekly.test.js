// Watching's weekly reads (SUBREDDIT-REMOVALS-PLAN-2026-12.md, Step 4's "The
// author's deletion wins" and "Budget"; archive-watch.ts rereadWeekly): each
// known removal of a person watched and not paused, comments and posts, read
// again on its own page a week after the last, last in the budget: in a round
// whose checks are done and with no one due to be read, within the hour's 6
// reads less the 3 a person's read may need, one person's a round. Their
// deletion drops the copy, an approval takes it down, and a removal stays,
// Reddit's or the moderators' as it now shows, its last seen unmoved, as no
// one here saw it (a known removal has no time limit since 0.0.6.2). What
// checks of missing copies do is
// archive_watch_checks.test.js's; the size pass, archive_posts.test.js's.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { json, res } from '../mocks/responses.js'
import { cookie, fill } from '../mocks/cookies.js'
import { commentPage, oldPost, oldThread, postElement, sentOn } from '../reddit-markup.js'
import { ARCHIVE_SETTINGS_KEY } from '../../src/src/storage'
import { _resetArchiveBackground } from '../../src/src/archive-background'
import {
    archiveUsage,
    clearArchive,
    closeArchiveStore,
    keepComments,
    keepPosts,
    markChecked,
    markLive,
    markWatched,
    pruneArchive,
    showCopies,
    showPost,
} from '../../src/src/archive-store'
import { _checkPace, _resetArchiveCheck } from '../../src/src/archive-check'
import { _resetArchiveWatch, watchRound, WATCH_BACKOFF_KEY, WATCH_READS_KEY } from '../../src/src/archive-watch'
import { WATCH_CHECKS_KEY } from '../../src/src/archive-messages'
import { _viewerFetchState } from '../../src/src/viewer'
import { _resetLoggedInFetchState } from '../../src/src/logged-in-fetch'
import { isRateLimitedNow } from '../../src/src/request-gates'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const SETTINGS = { on: true, days: 30, resetAt: 0, profiles: false }
// When someone's watch began, kept as the list is rewritten
const SINCE = Date.now() - DAY
const REMOVALS_PAGE = 'chrome-extension://fakeid/src/removals.html'
const removalsTab = {
    url: REMOVALS_PAGE,
    tab: { id: 8, url: REMOVALS_PAGE, incognito: false, cookieStoreId: 'firefox-default' },
}
const STAND_IN = '[ Removed by moderator ]'

// Known removals of theirs, found days ago by their thread page (or by
// Reddit's mark, byReddit), each copy last seen then and marked watched
const removedComments = async (author, ids, days, byReddit = false) => {
    const found = Date.now() - days * DAY
    await keepComments(
        ids.map(id => ({
            id,
            post: 't3_post',
            parent: 't3_post',
            subreddit: 'pics',
            author,
            created: found - DAY,
            html: `<p>Words of ${id}</p>`,
            seen: found - HOUR,
        })),
    )
    await showCopies('t3_post', ids, found, 'thread', new Map(ids.map(id => [id, byReddit])))
    await markWatched(author)
}
const removedPosts = async (author, ids, days) => {
    const found = Date.now() - days * DAY
    await keepPosts(
        ids.map(id => ({
            id,
            subreddit: 'pics',
            author,
            created: found - DAY,
            title: `The title of ${id}`,
            seen: found - HOUR,
        })),
        'thread',
    )
    for (const id of ids) await showPost(id, true, found)
    await markWatched(author)
}

// Every request, and what it read: the comment or post a weekly read read on
// its own page, or a person's listing tab; own pages by id, a page's HTML or
// a function answering, and a 404 for any other
let requests
let pages
const tabOf = url => {
    const match = /\/user\/([^/]+)\/(comments|submitted)\.json/.exec(url)
    return match && `${decodeURIComponent(match[1])}/${match[2]}`
}
const ownOf = url => {
    const comment = /\/comments\/[a-z0-9]+\/comment\/([a-z0-9]+)\//.exec(url)
    if (comment) return `t1_${comment[1]}`
    const post = /\/r\/[A-Za-z0-9_]+\/comments\/([a-z0-9]+)\/\w+\/(?:[?#]|$)/.exec(url)
    return post ? `t3_${post[1]}` : undefined
}
// New reddit gives a post only at the link that ends with the title it shows,
// and sends just a browser on to it from any other
const linkOf = (id, page) => {
    const title = id?.startsWith('t3_') && /\bpost-title="([^"]*)"/.exec(page)?.[1]
    return title && `/r/pics/comments/${id.slice(3)}/${title.replace(/[^\w ]/g, '').trim().replace(/ /g, '_').toLowerCase()}/`
}
const reads = () => requests.map(url => tabOf(url) || ownOf(url) || new URL(url).pathname)
const listing = (kind, items) =>
    json(200, {
        kind: 'Listing',
        data: { after: null, before: null, dist: items.length, children: items.map(data => ({ kind, data })) },
    })
// A comments listing with one live comment of theirs, which a read judges,
// and no posts
const listingOf = tab => {
    const [name, kind] = tab.split('/')
    if (kind !== 'comments') return listing('t3', [])
    return listing('t1', [
        {
            name: 't1_listed',
            author: name,
            body: 'Words',
            body_html: '<div class="md"><p>Words</p>\n</div>',
            parent_id: 't3_other',
            link_id: 't3_other',
            link_title: 'A picture of a cat',
            subreddit: 'pics',
            created_utc: (Date.now() - HOUR) / 1000,
            score: 5,
            banned_by: null,
        },
    ])
}
const answer = async url => {
    url = String(url)
    requests.push(url)
    const tab = tabOf(url)
    if (tab) return listingOf(tab)
    const page = pages[ownOf(url)]
    if (typeof page === 'function') return page()
    if (typeof page === 'string') {
        const link = linkOf(ownOf(url), page)
        return res(200, link && link !== new URL(url).pathname ? sentOn(link) : page, 'text/html; charset=utf-8')
    }
    return res(404, 'nothing here')
}
const removedPage = id => commentPage(id, { post: 't3_post', kind: 'removed' })

const signIn = () => fill([cookie('reddit_session', 'mine')])
const local = async key => (await browserMock.storage.local.get(key))[key]
const watching = list => browserMock.storage.local.set({ archive_watched: list })
// Someone watched, read a minute ago, so not due
const watchingSomeone = (changes = {}) =>
    watching([{ name: 'someone', since: SINCE, readAt: Date.now() - MINUTE, ...changes }])

// A record as the store holds it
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
const close = (t, to = Date.now()) => Math.abs(t - to) < MINUTE

let background
beforeAll(async () => {
    background = await loadBackground()
})

let told
let notices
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
    globalThis.fetch = vi.fn(answer)
    fill([])
    told = []
    vi.spyOn(browserMock.tabs, 'query').mockResolvedValue([{ id: 7, url: 'https://www.reddit.com/r/pics/' }])
    vi.spyOn(browserMock.tabs, 'sendMessage').mockImplementation(async (id, message) => {
        told.push(message)
    })
    notices = []
    vi.spyOn(chrome.notifications, 'create').mockImplementation((id, options, callback) => {
        notices.push({ id, ...options })
        callback?.(id)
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

describe('a weekly read', () => {
    it('reads a known removal again on its own page a week after it was found, once no one is due', async () => {
        signIn()
        await removedComments('someone', ['t1_c1'], 8)
        await watchingSomeone()
        const was = await stored('comments', 't1_c1')
        const visited = (await stored('threads', 't3_post')).lastVisit
        pages.t1_c1 = removedPage('t1_c1')
        await watchRound()
        expect(reads()).toEqual(['t1_c1'])
        const now = await stored('comments', 't1_c1')
        expect(now).toMatchObject({ removedAt: was.removedAt, how: 'thread', lastSeen: was.lastSeen })
        expect(close(now.checkedAt)).toBe(true)
        expect(now).not.toHaveProperty('byReddit')
        expect((await stored('threads', 't3_post')).lastVisit).toBe(visited)
        // Read, it waits another week
        requests = []
        await watchRound()
        expect(reads()).toEqual([])
    })

    it.each([
        ['found 6 days ago', async () => removedComments('someone', ['t1_c1'], 6), []],
        [
            'found 8 days ago, its page read 6 days ago',
            async () => {
                await removedComments('someone', ['t1_c1'], 8)
                await markChecked('t3_post', ['t1_c1'], Date.now() - 6 * DAY)
            },
            [],
        ],
        [
            'found 9 days ago, its page read 8 days ago',
            async () => {
                await removedComments('someone', ['t1_c1'], 9)
                await markChecked('t3_post', ['t1_c1'], Date.now() - 8 * DAY)
            },
            ['t1_c1'],
        ],
        [
            'found at a time ahead of now, by a clock since put right',
            async () => removedComments('someone', ['t1_c1'], -1),
            ['t1_c1'],
        ],
        [
            'found at a time ahead of now, its page read 6 days ago',
            async () => {
                await removedComments('someone', ['t1_c1'], -1)
                await markChecked('t3_post', ['t1_c1'], Date.now() - 6 * DAY)
            },
            [],
        ],
        [
            'found at a time ahead of now, its page read 8 days ago',
            async () => {
                await removedComments('someone', ['t1_c1'], -1)
                await markChecked('t3_post', ['t1_c1'], Date.now() - 8 * DAY)
            },
            ['t1_c1'],
        ],
    ])('waits a week from when its page was last read or it was found: %s', async (_, keep, read) => {
        signIn()
        await keep()
        await watchingSomeone()
        pages.t1_c1 = removedPage('t1_c1')
        await watchRound()
        expect(reads()).toEqual(read)
    })

    it('reads one found at a time ahead of now once, then waits a week from that read', async () => {
        signIn()
        await removedComments('someone', ['t1_c1'], -1)
        await watchingSomeone()
        pages.t1_c1 = removedPage('t1_c1')
        await watchRound()
        expect(reads()).toEqual(['t1_c1'])
        const read = await stored('comments', 't1_c1')
        expect(read.removedAt).toBeGreaterThan(Date.now())
        expect(close(read.checkedAt)).toBe(true)
        // The hour has room for 2 more, and none goes to it
        requests = []
        await watchRound()
        expect(reads()).toEqual([])
    })

    it('reads a post too, by its own page at the link its removal gave it', async () => {
        signIn()
        await removedPosts('someone', ['t3_p1'], 8)
        await watchingSomeone()
        const was = await stored('posts', 't3_p1')
        pages.t3_p1 = postElement('t3_p1', { author: 'someone', postTitle: STAND_IN })
        await watchRound()
        expect(requests.map(url => new URL(url).pathname)).toEqual(['/r/pics/comments/p1/removed_by_moderator/'])
        const now = await stored('posts', 't3_p1')
        expect(now).toMatchObject({ removedAt: was.removedAt, how: 'thread', lastSeen: was.lastSeen })
        expect(close(now.checkedAt)).toBe(true)
    })

    it('waits while someone is due, reading them first, and goes in a later round with the room left', async () => {
        signIn()
        await removedComments('someone', ['t1_c1', 't1_c2'], 8)
        await watchingSomeone({ readAt: Date.now() - 7 * HOUR })
        pages.t1_c1 = removedPage('t1_c1')
        pages.t1_c2 = removedPage('t1_c2')
        await watchRound()
        expect(reads()).toEqual(['someone/comments', 'someone/submitted'])
        requests = []
        await watchRound()
        // 6 reads an hour, 2 taken, 3 left for a person's read
        expect(reads()).toEqual(['t1_c1'])
    })

    it('goes after the checks a read started, in the same round, within the room they leave', async () => {
        signIn()
        await removedComments('someone', ['t1_c1', 't1_c2'], 8)
        await keepComments([
            {
                id: 't1_m',
                post: 't3_post',
                parent: 't3_post',
                subreddit: 'pics',
                author: 'someone',
                created: Date.now() - 2 * HOUR,
                html: '<p>Words of t1_m</p>',
                seen: Date.now() - HOUR,
            },
        ])
        const at = Date.now() - MINUTE
        await watchingSomeone({ readAt: at })
        await browserMock.storage.local.set({
            [WATCH_CHECKS_KEY]: { someone: { since: SINCE, resetAt: 0, at, ids: ['t1_m'] } },
        })
        pages.t1_m = commentPage('t1_m', { post: 't3_post' })
        pages.t1_c1 = removedPage('t1_c1')
        pages.t1_c2 = removedPage('t1_c2')
        await watchRound()
        expect(reads()).toEqual(['t1_m', 't1_c1', 't1_c2'])
    })

    it.each([
        [0, ['t1_c1', 't1_c2', 't1_c3']],
        [2, ['t1_c1']],
        [3, []],
    ])('reads as many as the hour has room for beyond a person’s read: %i read this hour', async (taken, read) => {
        signIn()
        await removedComments('someone', ['t1_c1', 't1_c2', 't1_c3', 't1_c4'], 8)
        await watchingSomeone()
        await browserMock.storage.local.set({ [WATCH_READS_KEY]: Array(taken).fill(Date.now() - MINUTE) })
        for (const id of ['t1_c1', 't1_c2', 't1_c3', 't1_c4']) pages[id] = removedPage(id)
        await watchRound()
        expect(reads()).toEqual(read)
        expect(await local(WATCH_READS_KEY)).toHaveLength(taken + read.length)
    })

    it('reads one person’s a round, the one whose removal waited longest first, theirs the oldest first', async () => {
        signIn()
        await removedComments('someone', ['t1_s1'], 9)
        await removedComments('other', ['t1_o2'], 8)
        await removedComments('other', ['t1_o1'], 10)
        await watching([
            { name: 'someone', since: SINCE, readAt: Date.now() - MINUTE },
            { name: 'other', since: SINCE, readAt: Date.now() - MINUTE },
        ])
        for (const id of ['t1_s1', 't1_o1', 't1_o2']) pages[id] = removedPage(id)
        await watchRound()
        expect(reads()).toEqual(['t1_o1', 't1_o2'])
        requests = []
        await watchRound()
        expect(reads()).toEqual(['t1_s1'])
    })

    it('takes comments and posts in one order, by how long each waited, theirs too', async () => {
        signIn()
        await removedComments('someone', ['t1_s1'], 9)
        await removedComments('other', ['t1_o2'], 8)
        await removedPosts('other', ['t3_o1'], 10)
        await watching([
            { name: 'someone', since: SINCE, readAt: Date.now() - MINUTE },
            { name: 'other', since: SINCE, readAt: Date.now() - MINUTE },
        ])
        // Room for one
        await browserMock.storage.local.set({ [WATCH_READS_KEY]: [Date.now() - MINUTE, Date.now() - MINUTE] })
        pages.t1_s1 = removedPage('t1_s1')
        pages.t1_o2 = removedPage('t1_o2')
        pages.t3_o1 = postElement('t3_o1', { author: 'other', postTitle: STAND_IN })
        await watchRound()
        expect(reads()).toEqual(['t3_o1'])
    })

    it.each([
        ['of someone paused', () => watchingSomeone({ paused: Date.now() })],
        [
            'of someone paused with their copies staying',
            () => watchingSomeone({ paused: Date.now(), copiesStay: true }),
        ],
        [
            'of someone no longer watched',
            () => watching([{ name: 'other', since: SINCE, readAt: Date.now() - MINUTE }]),
        ],
        [
            'with the checks’ remote switch off',
            async () => {
                await watchingSomeone()
                await browserMock.storage.local.set({ dev_disable_archive_check: true })
            },
        ],
        ['with no Reddit login in the browser', async () => (await watchingSomeone(), fill([]))],
        [
            'in the wait after a refused read',
            async () => {
                await watchingSomeone()
                await browserMock.storage.local.set({
                    [WATCH_BACKOFF_KEY]: { refused: 1, t: Date.now() - MINUTE, who: ['someone'] },
                })
            },
        ],
    ])('reads nothing %s', async (_, set) => {
        signIn()
        await removedComments('someone', ['t1_c1'], 8)
        await set()
        pages.t1_c1 = removedPage('t1_c1')
        await watchRound()
        expect(reads()).toEqual([])
        expect(await stored('comments', 't1_c1')).not.toHaveProperty('checkedAt')
    })
})

describe('a weekly read’s verdict', () => {
    it.each([
        ['removed by moderators still', removedPage('t1_c1'), false, {}],
        [
            'removed by Reddit, now',
            commentPage('t1_c1', { post: 't3_post', kind: 'reddit' }),
            false,
            { byReddit: true },
        ],
        // Held low 153: the latest read says whose removal it is, as a check's does
        ['removed by moderators, once Reddit’s', removedPage('t1_c1'), true, {}],
        ['neither, its page gone', () => res(404, 'gone'), false, {}],
    ])('keeps a removal as it shows: %s', async (_, page, byReddit, change) => {
        signIn()
        await removedComments('someone', ['t1_c1'], 8, byReddit)
        await watchingSomeone()
        const was = await stored('comments', 't1_c1')
        pages.t1_c1 = page
        await watchRound()
        expect(reads()).toEqual(['t1_c1'])
        const now = await stored('comments', 't1_c1')
        expect(now).toMatchObject({ removedAt: was.removedAt, how: 'thread', lastSeen: was.lastSeen, ...change })
        if (!change.byReddit) expect(now).not.toHaveProperty('byReddit')
        expect(close(now.checkedAt)).toBe(true)
        expect(notices).toEqual([])
    })

    it('takes down a removal approved since, as a check finding it live does', async () => {
        signIn()
        await removedComments('someone', ['t1_c1'], 8)
        await watchingSomeone()
        pages.t1_c1 = commentPage('t1_c1', { post: 't3_post' })
        await watchRound()
        const now = await stored('comments', 't1_c1')
        expect(now).not.toHaveProperty('removedAt')
        expect(now).not.toHaveProperty('how')
        expect(close(now.liveAt)).toBe(true)
    })

    it('drops a removal its author deleted since, and tells Reddit tabs', async () => {
        signIn()
        await removedComments('someone', ['t1_c1'], 8)
        await watchingSomeone()
        pages.t1_c1 = commentPage('t1_c1', { post: 't3_post', kind: 'deleted' })
        await watchRound()
        expect(await stored('comments', 't1_c1')).toBeUndefined()
        expect(told).toContainEqual(expect.objectContaining({ action: 'archive-dropped', ids: ['t1_c1'] }))
    })

    it('takes Reddit’s mark on a comment edited since its copy was read as its author’s erasure (held low 151)', async () => {
        signIn()
        await removedComments('someone', ['t1_c1'], 8)
        await watchingSomeone()
        pages.t1_c1 = commentPage('t1_c1', { post: 't3_post', kind: 'reddit', edited: true })
        await watchRound()
        expect(await stored('comments', 't1_c1')).toBeUndefined()
        expect(told).toContainEqual(expect.objectContaining({ action: 'archive-dropped', ids: ['t1_c1'] }))
    })

    it.each([
        ['approved since', postElement('t3_p1', { author: 'someone', postTitle: 'The title of t3_p1' }), 'live', 2],
        [
            'removed and then deleted (finding 174)',
            postElement('t3_p1', { author: '[deleted]', postTitle: STAND_IN }),
            'dropped',
            1,
        ],
        [
            'shown removed under its own title with its author gone (finding 174)',
            postElement('t3_p1', {
                postTitle: 'The title of t3_p1',
                author: '[deleted]',
                banner: 'Sorry, this post has been removed by the moderators of r/pics.',
            }),
            'dropped',
            2,
        ],
    ])('handles a post %s', async (_, page, outcome, taken) => {
        signIn()
        await removedPosts('someone', ['t3_p1'], 8)
        await watchingSomeone()
        pages.t3_p1 = page
        await watchRound()
        expect(reads()).toEqual(Array(taken).fill('t3_p1'))
        const now = await stored('posts', 't3_p1')
        if (outcome === 'dropped') {
            expect(now).toBeUndefined()
            expect(told).toContainEqual(expect.objectContaining({ action: 'archive-dropped', ids: ['t3_p1'] }))
        } else {
            expect(now).not.toHaveProperty('removedAt')
            expect(close(now.liveAt)).toBe(true)
        }
    })

    // Reddit's own removal of a known removal of theirs (Review 37, finding
    // 155; Review 38, low 165)
    const removedPostWithText = async () => {
        const found = Date.now() - 8 * DAY
        await keepPosts(
            [
                {
                    id: 't3_p1',
                    subreddit: 'pics',
                    author: 'someone',
                    created: found - DAY,
                    title: 'The title of t3_p1',
                    html: '<p>Text of t3_p1</p>',
                    seen: found - HOUR,
                },
            ],
            'thread',
        )
        await showPost('t3_p1', true, found)
        await markWatched('someone')
        return found
    }

    it('keeps a known removal Reddit retitled since with its text, when and how it was found, taking Reddit’s label, and tells nothing', async () => {
        signIn()
        const found = await removedPostWithText()
        await watchingSomeone()
        const was = await stored('posts', 't3_p1')
        pages.t3_p1 = postElement('t3_p1', { author: 'someone', postTitle: '[ Removed by Reddit ]' })
        await watchRound()
        // The moderators' link leads to Reddit's, which says enough
        const asked = () => requests.map(url => new URL(url).pathname)
        const [theirs, reddits] = ['moderator', 'reddit'].map(by => `/r/pics/comments/p1/removed_by_${by}/`)
        expect(asked()).toEqual([theirs])
        expect(await stored('posts', 't3_p1')).toMatchObject({
            removedAt: found,
            how: 'thread',
            byReddit: true,
            html: '<p>Text of t3_p1</p>',
            lastSeen: was.lastSeen,
        })
        expect(told).toEqual([])
        expect(notices).toEqual([])
        // Where the next week's begins
        vi.useFakeTimers({ now: Date.now() + 8 * DAY, toFake: ['Date'] })
        await watchingSomeone()
        requests = []
        await watchRound()
        expect(asked()).toEqual([reddits])
    })

    it('drops a known removal of theirs that old reddit shows in Reddit’s box alone, edited since its copy was read, as its author’s erasure', async () => {
        signIn()
        await removedPostWithText()
        await watchingSomeone()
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
        expect(await stored('posts', 't3_p1')).toBeUndefined()
        expect(told).toContainEqual(expect.objectContaining({ action: 'archive-dropped', ids: ['t3_p1'] }))
    })

    it('leaves a removal still shown with its last seen unmoved, kept with no time limit (0.0.6.2)', async () => {
        signIn()
        await removedComments('someone', ['t1_c1'], 8)
        const { lastSeen } = await stored('comments', 't1_c1')
        await watchingSomeone()
        pages.t1_c1 = removedPage('t1_c1')
        await watchRound()
        expect(reads()).toEqual(['t1_c1'])
        expect(await stored('comments', 't1_c1')).toMatchObject({ lastSeen })
        expect(await pruneArchive(7, Infinity, Date.now())).toMatchObject({ byAge: 0 })
        expect(await stored('comments', 't1_c1')).toMatchObject({ removedAt: expect.any(Number) })
    })

    // Until 0.0.6.2 the days walk took the copy then, so it's read no longer
    it.each([
        ['30 days, last seen 29 days ago', 30, 29, ['t1_c1']],
        ['30 days, last seen 31 days ago', 30, 31, []],
        ['90 days, last seen 31 days ago', 90, 31, ['t1_c1']],
        ['7 days, last seen 8 days ago', 7, 8, []],
    ])(
        'reads a removal only while its person has seen it within the days chosen, its copy kept after: %s',
        async (_, days, seen, read) => {
            await browserMock.storage.local.set({ [ARCHIVE_SETTINGS_KEY]: { ...SETTINGS, days } })
            _resetArchiveBackground()
            signIn()
            await removedComments('someone', ['t1_c1'], seen)
            await watchingSomeone()
            // The daily prune, which leaves it
            expect(await pruneArchive(days, Infinity, Date.now())).toMatchObject({ byAge: 0 })
            pages.t1_c1 = removedPage('t1_c1')
            await watchRound()
            expect(reads()).toEqual(read)
            expect(await stored('comments', 't1_c1')).toMatchObject({ removedAt: expect.any(Number) })
            // Nor later, as nothing here moves its last seen
            requests = []
            await watchRound()
            expect(reads()).toEqual([])
        },
    )

    it('reads a removed post no more once its person hasn’t seen it for the days chosen, either', async () => {
        signIn()
        await removedPosts('someone', ['t3_p1'], 31)
        await removedPosts('someone', ['t3_p2'], 29)
        await watchingSomeone()
        expect(await pruneArchive(30, Infinity, Date.now())).toMatchObject({ postsByAge: 0 })
        pages.t3_p1 = postElement('t3_p1', { author: 'someone', postTitle: STAND_IN })
        pages.t3_p2 = postElement('t3_p2', { author: 'someone', postTitle: STAND_IN })
        await watchRound()
        expect(reads()).toEqual(['t3_p2'])
        expect(await stored('posts', 't3_p1')).toMatchObject({ removedAt: expect.any(Number) })
    })

    // Where 0.0.6.1's pruning took the copy, its reads end for good, though
    // the copy now stays: marked lapsed (lapsedAt), which nothing after undoes
    it('reads no removal the cap passed where its thread went until 0.0.6.2, a removed post neither', async () => {
        signIn()
        await removedComments('someone', ['t1_c1'], 8)
        await removedPosts('someone', ['t3_p1'], 8)
        // Read since: a thread and a post, neither removed
        await keepComments([
            {
                id: 't1_new',
                post: 't3_new',
                parent: 't3_new',
                subreddit: 'pics',
                author: 'other',
                created: Date.now() - DAY,
                html: '<p>New words</p>',
                seen: Date.now() - HOUR,
            },
        ])
        await keepPosts(
            [{ id: 't3_new', subreddit: 'pics', author: 'other', created: Date.now() - DAY, seen: Date.now() - HOUR }],
            'thread',
        )
        await watchingSomeone()
        // Over the cap by a byte: 0.0.6.1 took the oldest thread or post, a
        // removal, and stopped. Here the cap passes both removals, marking
        // each, then takes the new thread: a mark sooner than 0.0.6.1's drop
        // only means fewer reads
        const { bytes } = await archiveUsage()
        expect(await pruneArchive(30, bytes - 1, Date.now(), ['someone'], { removalsBytes: 50 * 1024 * 1024 })).toEqual(
            { byAge: 0, bySize: 1, postsByAge: 0, postsBySize: 0 },
        )
        const lapsed = { removedAt: expect.any(Number), lapsedAt: expect.any(Number) }
        expect(await stored('comments', 't1_c1')).toMatchObject(lapsed)
        expect(await stored('posts', 't3_p1')).toMatchObject(lapsed)
        expect(await stored('posts', 't3_new')).not.toHaveProperty('lapsedAt')
        pages.t1_c1 = removedPage('t1_c1')
        pages.t3_p1 = postElement('t3_p1', { author: 'someone', postTitle: STAND_IN })
        await watchRound()
        expect(reads()).toEqual([])
    })

    it('reads no removal past its days once pruned, though the days are raised after', async () => {
        signIn()
        await removedComments('someone', ['t1_c1'], 40)
        await watchingSomeone()
        expect(await pruneArchive(30, Infinity, Date.now())).toMatchObject({ byAge: 0 })
        await browserMock.storage.local.set({ [ARCHIVE_SETTINGS_KEY]: { ...SETTINGS, days: 90 } })
        _resetArchiveBackground()
        pages.t1_c1 = removedPage('t1_c1')
        await watchRound()
        expect(reads()).toEqual([])
        expect(await pruneArchive(90, Infinity, Date.now())).toMatchObject({ byAge: 0 })
        expect(await stored('comments', 't1_c1')).toMatchObject({ lapsedAt: expect.any(Number) })
    })

    it('reads no removal past its days once pruned, though its thread is opened again', async () => {
        signIn()
        await removedComments('someone', ['t1_c1'], 40)
        await watchingSomeone()
        expect(await pruneArchive(30, Infinity, Date.now())).toMatchObject({ byAge: 0 })
        const { lapsedAt } = await stored('comments', 't1_c1')
        expect(lapsedAt).toEqual(expect.any(Number))
        // Its copy shows in its thread again, last seen now
        await showCopies('t3_post', ['t1_c1'], Date.now(), 'thread')
        expect(close((await stored('comments', 't1_c1')).lastSeen)).toBe(true)
        pages.t1_c1 = removedPage('t1_c1')
        await watchRound()
        expect(reads()).toEqual([])
        expect(await pruneArchive(30, Infinity, Date.now())).toMatchObject({ byAge: 0 })
        expect(await stored('comments', 't1_c1')).toMatchObject({ lapsedAt })
    })

    it('reads no removal whose mark a full disk’s prune left to write, until it’s written', async () => {
        signIn()
        await removedComments('someone', ['t1_c1', 't1_c2'], 8)
        await watchingSomeone()
        // Kept in storage, the second transaction refused or the worker
        // stopped before it (archive-background.ts lapsingIds)
        await browserMock.storage.local.set({
            personal_archive_prune_writes: { comments: ['t1_c1'], posts: [], threads: [] },
        })
        pages.t1_c1 = removedPage('t1_c1')
        pages.t1_c2 = removedPage('t1_c2')
        await watchRound()
        expect(reads()).toEqual(['t1_c2'])
    })

    it('tells a removal only where a page saw its copy live while the weekly read went on', async () => {
        signIn()
        await removedComments('someone', ['t1_c1'], 8)
        await watchingSomeone()
        pages.t1_c1 = async () => {
            // Its thread, open in a tab, shows it approved
            await markLive('t3_post', ['t1_c1'], Date.now())
            return res(200, removedPage('t1_c1'), 'text/html; charset=utf-8')
        }
        await watchRound()
        expect(await stored('comments', 't1_c1')).toMatchObject({ removedAt: expect.any(Number), how: 'check' })
        expect(notices).toEqual([
            expect.objectContaining({
                id: expect.stringMatching(/^reveddit:watch:someone\|\d+$/),
                message: "1 of u/someone's comments was removed",
            }),
        ])
    })
})

describe('a weekly read that stops', () => {
    it('reads a page that didn’t come back again a week later, and the rest at the next round', async () => {
        signIn()
        await removedComments('someone', ['t1_c1'], 9)
        await removedComments('someone', ['t1_c2'], 8)
        await watchingSomeone()
        pages.t1_c1 = () => res(500, 'oops')
        pages.t1_c2 = removedPage('t1_c2')
        await watchRound()
        expect(reads()).toEqual(['t1_c1'])
        expect(close((await stored('comments', 't1_c1')).checkedAt)).toBe(true)
        expect(await stored('comments', 't1_c2')).not.toHaveProperty('checkedAt')
        // The read not made given back
        expect(await local(WATCH_READS_KEY)).toHaveLength(1)
        requests = []
        await watchRound()
        expect(reads()).toEqual(['t1_c2'])
    })

    it('rests every read of Reddit’s at a 429, leaving the copy as it was', async () => {
        signIn()
        await removedComments('someone', ['t1_c1'], 8)
        await watchingSomeone()
        pages.t1_c1 = () => res(429, 'slow down')
        await watchRound()
        expect(reads()).toEqual(['t1_c1'])
        expect(await isRateLimitedNow()).toBe(true)
        expect(await stored('comments', 't1_c1')).not.toHaveProperty('checkedAt')
    })

    it('reads no further once the watch stops', async () => {
        signIn()
        await removedComments('someone', ['t1_c1', 't1_c2'], 8)
        await watchingSomeone()
        pages.t1_c1 = async () => {
            await background.send({ action: 'archive-watch', op: 'stop', name: 'someone' }, removalsTab)
            return res(200, removedPage('t1_c1'), 'text/html; charset=utf-8')
        }
        pages.t1_c2 = removedPage('t1_c2')
        await watchRound()
        expect(reads()).toEqual(['t1_c1'])
        expect(await stored('comments', 't1_c2')).not.toHaveProperty('checkedAt')
        expect(await local(WATCH_READS_KEY)).toHaveLength(1)
    })
})
