// The notifications watching sends (SUBREDDIT-REMOVALS-PLAN-2026-12.md,
// Step 4's "Notifications"; archive-watch.ts): one per person per read, or
// per round's checks of them, that first finds posts or comments of theirs
// removed, by moderators or by Reddit, so each removal is told once; under an
// id of its own, out of the notification log; none with the options' switch
// off. What reads and checks find is archive_watch_read, archive_watch_round
// and archive_watch_checks's; a click on one is background_clicks's.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { json, res } from '../mocks/responses.js'
import { cookie, fill } from '../mocks/cookies.js'
import { commentPage, postElement } from '../reddit-markup.js'
import { ARCHIVE_SETTINGS_KEY } from '../../src/src/storage'
import { _resetArchiveBackground } from '../../src/src/archive-background'
import { clearArchive, closeArchiveStore, keepComments, keepPosts, showCopies } from '../../src/src/archive-store'
import { _checkPace, _resetArchiveCheck } from '../../src/src/archive-check'
import { _resetArchiveWatch, watchRound } from '../../src/src/archive-watch'
import { WATCH_CHECKS_KEY } from '../../src/src/archive-messages'
import { _viewerFetchState } from '../../src/src/viewer'
import { _resetLoggedInFetchState } from '../../src/src/logged-in-fetch'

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
    id: id.slice(3),
    author: name,
    subreddit: 'pics',
    created_utc: (Date.now() - 2 * HOUR) / 1000,
    score: 7,
    edited: false,
    title: `The title of ${id}`,
    url: `https://www.reddit.com/r/pics/comments/${id.slice(3)}/why/`,
    is_self: true,
    selftext: 'Text',
    selftext_html: '<!-- SC_OFF --><div class="md"><p>Text</p>\n</div><!-- SC_ON -->',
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
// Their post, listed as moderators removed it
const removedPostListing = (name, id) =>
    listing('t3', [jsonPost(name, id, { removed_by_category: 'moderator', selftext: '[removed]' })])

// Copies of theirs as pages keep them, made an hour ago and a minute apart,
// the first the newest
const copies = (author, ids) =>
    ids.map((id, i) => ({
        id,
        post: 't3_post',
        parent: 't3_post',
        subreddit: 'pics',
        author,
        created: Date.now() - HOUR - (i + 1) * MINUTE,
        html: `<p>Words of ${id}</p>`,
        seen: Date.now() - 2 * HOUR,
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

// Every request, and what it read: a person's listing tab, or the comment or
// post a check read on its own page. Listings a page at a time, by person and
// tab (for anyone not given one, a listing with a comment of theirs); own
// pages by id, a page's HTML, or a function answering, and a 404 for any other
let requests
let pages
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
const reads = () => requests.map(url => tabOf(url) || ownOf(url) || new URL(url).pathname)
const answer = async url => {
    url = String(url)
    requests.push(url)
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

// A watch of someone whose read finds these copies missing: their listing
// lists one comment of theirs, and none of the copies kept, so the next round
// checks them
const readSomeone = async (ids, posts = []) => {
    signIn()
    await keepComments(copies('someone', ids))
    if (posts.length) await keepTheirPosts('someone', posts)
    await watching([{ name: 'someone', since: SINCE }])
    await watchRound()
    requests = []
}

// The notifications made, as the browser was asked for them
let notices
let background
beforeAll(async () => {
    background = await loadBackground()
})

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
    notices = []
    vi.spyOn(chrome.notifications, 'create').mockImplementation((id, options, callback) => {
        notices.push({ id, ...options })
        callback?.(id)
    })
    vi.spyOn(browserMock.tabs, 'query').mockResolvedValue([])
    await clearArchive()
})
afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    _checkPace.gapMs = 3000
    fill([])
    closeArchiveStore()
})

const messages = () => notices.map(notice => notice.message)

describe('a watch notification', () => {
    it('tells a post a read finds removed, once, by the name as watched, under an id of its own and out of the log', async () => {
        signIn()
        await keepTheirPosts('SomeOne', ['t3_p1'])
        await watching([{ name: 'SomeOne', since: SINCE }])
        pages['SomeOne/submitted'] = [removedPostListing('SomeOne', 't3_p1')]
        await watchRound()
        expect(await stored('posts', 't3_p1')).toMatchObject({ removedAt: expect.any(Number), how: 'listing' })
        expect(notices).toEqual([
            expect.objectContaining({
                id: expect.stringMatching(/^reveddit:watch:SomeOne\|\d+$/),
                title: 'reveddit real-time',
                message: "1 of u/SomeOne's posts was removed",
            }),
        ])
        // The notification log and the pending notifications are about the
        // person's own posts and comments
        expect(await local('notification_log')).toBeUndefined()
        expect(await local('pending_notifications')).toBeUndefined()
        // Their next read lists it removed still: it was told
        requests = []
        await watching([{ name: 'SomeOne', since: SINCE, readAt: Date.now() - 7 * HOUR }])
        pages['SomeOne/submitted'] = [removedPostListing('SomeOne', 't3_p1')]
        await watchRound()
        expect(reads()).toEqual(['SomeOne/comments', 'SomeOne/submitted'])
        expect(notices).toHaveLength(1)
    })

    it('tells a post found removed by the try that takes a pause off, as any read does', async () => {
        signIn()
        await keepTheirPosts('someone', ['t3_p1'])
        await watching([{ name: 'someone', since: SINCE, paused: Date.now() - 7 * HOUR, copiesStay: true }])
        pages['someone/submitted'] = [removedPostListing('someone', 't3_p1')]
        await watchRound()
        expect((await local('archive_watched'))[0]).not.toHaveProperty('paused')
        expect(messages()).toEqual(["1 of u/someone's posts was removed"])
    })

    it('tells what Reddit’s own stand-in in a read shows removed, a comment and a post in one, once', async () => {
        signIn()
        await keepComments(copies('someone', ['t1_c1']))
        await keepTheirPosts('someone', ['t3_p1'])
        await watching([{ name: 'someone', since: SINCE }])
        const theirListings = () => {
            const standIn = '[ Removed by Reddit ]'
            pages['someone/comments'] = [
                listing('t1', [
                    jsonComment('someone', 't1_c1', {
                        body: standIn,
                        body_html: `<div class="md"><p>${standIn}</p>\n</div>`,
                        edited: false,
                    }),
                ]),
            ]
            pages['someone/submitted'] = [listing('t3', [jsonPost('someone', 't3_p1', { title: standIn })])]
        }
        theirListings()
        await watchRound()
        const found = { removedAt: expect.any(Number), how: 'listing', byReddit: true }
        expect(await stored('comments', 't1_c1')).toMatchObject(found)
        expect(await stored('posts', 't3_p1')).toMatchObject(found)
        expect(messages()).toEqual(['u/someone: 1 post and 1 comment removed'])
        // Their next read shows them so still: told once
        requests = []
        await watching([{ name: 'someone', since: SINCE, readAt: Date.now() - 7 * HOUR }])
        theirListings()
        await watchRound()
        expect(reads()).toEqual(['someone/comments', 'someone/submitted'])
        expect(notices).toHaveLength(1)
    })

    it('tells what a round’s checks of a person find removed, by moderators or by Reddit, in one', async () => {
        await readSomeone(['t1_c1', 't1_c2'])
        pages.t1_c1 = removedPage('t1_c1')
        pages.t1_c2 = commentPage('t1_c2', { post: 't3_post', kind: 'reddit' })
        await watchRound()
        expect(reads()).toEqual(['t1_c1', 't1_c2'])
        expect(notices).toEqual([
            expect.objectContaining({
                id: expect.stringMatching(/^reveddit:watch:someone\|\d+$/),
                title: 'reveddit real-time',
                message: "2 of u/someone's comments were removed",
            }),
        ])
    })

    it.each([
        ['a comment', ['t1_c1'], [], "1 of u/someone's comments was removed"],
        ['two posts', [], ['t3_p1', 't3_p2'], "2 of u/someone's posts were removed"],
        ['a post and two comments', ['t1_c1', 't1_c2'], ['t3_p1'], 'u/someone: 1 post and 2 comments removed'],
        ['two posts and a comment', ['t1_c1'], ['t3_p1', 't3_p2'], 'u/someone: 2 posts and 1 comment removed'],
    ])('says how many of each it found: %s', async (_, comments, posts, message) => {
        await readSomeone(comments, posts)
        for (const id of comments) pages[id] = removedPage(id)
        for (const id of posts) pages[id] = postElement(id, { author: 'someone', postTitle: STAND_IN })
        await watchRound()
        expect(reads()).toEqual([...comments, ...posts])
        expect(messages()).toEqual([message])
    })

    it.each([
        ['live', commentPage('t1_c1', { post: 't3_post' })],
        ['deleted by its author', commentPage('t1_c1', { post: 't3_post', kind: 'deleted' })],
        ['neither', () => res(404, 'gone')],
        ['an erasure under Reddit’s mark', commentPage('t1_c1', { post: 't3_post', kind: 'reddit', edited: true })],
    ])('tells nothing a check doesn’t find removed: %s', async (_, page) => {
        await readSomeone(['t1_c1'])
        pages.t1_c1 = page
        await watchRound()
        expect(reads()).toEqual(['t1_c1'])
        expect(notices).toEqual([])
    })

    it('tells nothing of a removal a thread page found while the check read it', async () => {
        await readSomeone(['t1_c1'])
        pages.t1_c1 = async () => {
            // Its thread, open in a tab, shows the moderators' tombstone
            await showCopies('t3_post', ['t1_c1'], Date.now(), 'thread')
            return res(200, removedPage('t1_c1'), 'text/html; charset=utf-8')
        }
        await watchRound()
        expect(reads()).toEqual(['t1_c1'])
        expect(await stored('comments', 't1_c1')).toMatchObject({ removedAt: expect.any(Number), how: 'thread' })
        expect(notices).toEqual([])
    })

    it('tells each person their own', async () => {
        signIn()
        await keepComments([...copies('someone', ['t1_c1']), ...copies('other', ['t1_o1'])])
        await watching([
            { name: 'someone', since: SINCE },
            { name: 'other', since: SINCE },
        ])
        // A read of each, a round apart, with the checks' remote switch off,
        // so the second round reads the other before checking anyone
        await browserMock.storage.local.set({ dev_disable_archive_check: true })
        await watchRound()
        await watchRound()
        expect(Object.keys((await local(WATCH_CHECKS_KEY)) ?? {}).sort()).toEqual(['other', 'someone'])
        await browserMock.storage.local.remove('dev_disable_archive_check')
        requests = []
        pages.t1_c1 = removedPage('t1_c1')
        pages.t1_o1 = removedPage('t1_o1')
        await watchRound()
        expect(reads()).toEqual(['t1_c1', 't1_o1'])
        expect(notices).toEqual([
            expect.objectContaining({
                id: expect.stringMatching(/^reveddit:watch:someone\|/),
                message: "1 of u/someone's comments was removed",
            }),
            expect.objectContaining({
                id: expect.stringMatching(/^reveddit:watch:other\|/),
                message: "1 of u/other's comments was removed",
            }),
        ])
    })

    it('tells nothing with the switch off, and keeps the removals all the same', async () => {
        await browserMock.storage.local.set({ [ARCHIVE_SETTINGS_KEY]: { ...SETTINGS, watchNotify: false } })
        _resetArchiveBackground()
        await readSomeone(['t1_c1'], ['t3_p1'])
        pages.t1_c1 = removedPage('t1_c1')
        pages.t3_p1 = postElement('t3_p1', { author: 'someone', postTitle: STAND_IN })
        await watchRound()
        expect(reads()).toEqual(['t1_c1', 't3_p1'])
        expect(await stored('comments', 't1_c1')).toMatchObject({ removedAt: expect.any(Number) })
        expect(await stored('posts', 't3_p1')).toMatchObject({ removedAt: expect.any(Number) })
        expect(notices).toEqual([])
    })

    it.each([
        ['paused', () => watching([{ name: 'someone', since: SINCE, paused: Date.now() }])],
        [
            'stopped and started again',
            async () => {
                await background.send({ action: 'archive-watch', op: 'stop', name: 'someone' }, removalsTab)
                await background.send({ action: 'archive-watch', op: 'start', name: 'someone' }, removalsTab)
            },
        ],
    ])('tells nothing of a check whose watch was %s while it read, keeping the removal', async (_, change) => {
        await readSomeone(['t1_c1'])
        pages.t1_c1 = async () => {
            await change()
            return res(200, removedPage('t1_c1'), 'text/html; charset=utf-8')
        }
        await watchRound()
        // Started again, they're due a read of their own
        expect(reads()[0]).toBe('t1_c1')
        expect(await stored('comments', 't1_c1')).toMatchObject({ removedAt: expect.any(Number), how: 'check' })
        expect(notices).toEqual([])
    })

    it('tells nothing once the archive is turned off while a read went on', async () => {
        signIn()
        await keepTheirPosts('SomeOne', ['t3_p1'])
        await watching([{ name: 'SomeOne', since: SINCE }])
        pages['SomeOne/submitted'] = [
            async () => {
                const off = { ...SETTINGS, on: false }
                await browserMock.storage.local.set({ [ARCHIVE_SETTINGS_KEY]: off })
                background.storageChanged({ [ARCHIVE_SETTINGS_KEY]: { oldValue: SETTINGS, newValue: off } }, 'local')
                return removedPostListing('SomeOne', 't3_p1')
            },
        ]
        await watchRound()
        expect(reads()).toEqual(['SomeOne/comments', 'SomeOne/submitted'])
        expect(notices).toEqual([])
    })

    it('tells nothing of a watch stopped while its read went on', async () => {
        signIn()
        await keepTheirPosts('SomeOne', ['t3_p1'])
        await watching([{ name: 'SomeOne', since: SINCE }])
        pages['SomeOne/submitted'] = [
            async () => {
                await background.send({ action: 'archive-watch', op: 'stop', name: 'SomeOne' }, removalsTab)
                return removedPostListing('SomeOne', 't3_p1')
            },
        ]
        await watchRound()
        expect(reads()).toEqual(['SomeOne/comments', 'SomeOne/submitted'])
        expect(await stored('posts', 't3_p1')).not.toHaveProperty('removedAt')
        expect(notices).toEqual([])
    })
})
