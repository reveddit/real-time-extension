// Watching a person (SUBREDDIT-REMOVALS-PLAN-2026-12.md, Step 4's "Watching"),
// as the background keeps it: the list in local storage, never sync storage,
// 10 at most and never the person signed in; the mark every copy of theirs
// takes, at the watch's start and as it's kept, which stays after the watch
// stops; nothing of a person paused at a block kept anew from any page, while
// one paused with their copies staying has what pages show of theirs kept, but
// for their profile page, and copies kept from before either pause are read as
// anyone's; their profile pages kept whatever the profiles switch says; a stop that deletes only the copies
// kept only while watching; and forgetting a person's copies. Who may ask is
// the identity rule's (rule_archive_identity.test.js), and the page that asks
// is removals_page.test.js's.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage, __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { cookie, fill } from '../mocks/cookies.js'
import { POST, THREAD } from '../reddit-markup.js'
import { ARCHIVE_SETTINGS_KEY } from '../../src/src/storage'
import {
    _archiveLimits,
    _resetArchiveBackground,
    keepUnderCap,
    pruneArchiveDaily,
    watchMarks,
} from '../../src/src/archive-background'
import {
    archiveUsage,
    clearArchive,
    closeArchiveStore,
    keepComments,
    keepPosts,
    showCopies,
    showPost,
} from '../../src/src/archive-store'
import { EDIT_UNSHOWN, EDITED_UNTIMED } from '../../src/src/archive-messages'

const WWW = 'https://www.reddit.com'
const NOW = Date.now()
const HOUR = 60 * 60 * 1000
const LISTING = '/r/pics/comments/'
const POSTS_PAGE = '/r/pics/new/'
const PROFILE = '/user/someone/comments/'
const FORBIDDEN = { ok: false, error: 'forbidden' }

const comment = (id, changes = {}) => ({
    id,
    post: POST,
    parent: POST,
    subreddit: 'pics',
    author: 'someone',
    created: NOW - HOUR,
    html: `<p>Words of ${id}</p>`,
    seen: NOW - 1000,
    ...changes,
})
const post = (id, changes = {}) => ({
    id,
    subreddit: 'pics',
    author: 'someone',
    created: NOW - 2 * HOUR,
    title: 'Why did the Romans build roads?',
    html: '<p>Text</p>',
    score: 7,
    seen: NOW - 1000,
    ...changes,
})

// A tab's content script, and the removals page in a tab of its own
const tabSender = (path, tab = {}) => ({
    tab: { id: 5, url: WWW + path, incognito: false, cookieStoreId: 'firefox-default', ...tab },
    frameId: 0,
    url: WWW + path,
})
const REMOVALS_PAGE = 'chrome-extension://fakeid/src/removals.html'
const removalsTab = (tab = {}) => ({
    url: REMOVALS_PAGE,
    tab: { id: 8, url: REMOVALS_PAGE, incognito: false, cookieStoreId: 'firefox-default', ...tab },
})

let background
beforeAll(async () => {
    background = await loadBackground()
})

// What Reddit tabs were told
let told
beforeEach(async () => {
    __resetStorage(
        {},
        {
            [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: 0, profiles: false },
            last_logged_in_user: 'Me_Myself',
        },
    )
    chrome.extension.inIncognitoContext = false
    _resetArchiveBackground()
    told = []
    vi.spyOn(browserMock.tabs, 'query').mockResolvedValue([{ id: 7, url: WWW + PROFILE }])
    vi.spyOn(browserMock.tabs, 'sendMessage').mockImplementation(async (id, message) => {
        told.push(message)
    })
    await clearArchive()
})
afterEach(() => {
    vi.restoreAllMocks()
    closeArchiveStore()
})

const watch = (op, name) => background.send({ action: 'archive-watch', op, ...(name !== undefined && { name }) }, removalsTab())
const watchedList = () => __getLocalStorage().archive_watched

// Everything in one of the store's stores, by id
const stored = async name => {
    const db = await new Promise((resolve, reject) => {
        const r = indexedDB.open('personal-archive')
        r.onsuccess = () => resolve(r.result)
        r.onerror = () => reject(r.error)
    })
    try {
        const all = await new Promise(resolve => {
            const r = db.transaction(name).objectStore(name).getAll()
            r.onsuccess = () => resolve(r.result)
        })
        return Object.fromEntries(all.map(item => [item.id, item]))
    } finally {
        db.close()
    }
}
// A copy kept only while watching its author, which only a background read
// keeps (a later piece of Step 4): made here from one kept from a page
const keptOnlyWatching = (name, ids) =>
    new Promise((resolve, reject) => {
        const open = indexedDB.open('personal-archive')
        open.onsuccess = () => {
            const db = open.result
            const tx = db.transaction(name, 'readwrite')
            for (const id of ids) {
                const get = tx.objectStore(name).get(id)
                get.onsuccess = () => tx.objectStore(name).put({ ...get.result, profileOnly: 'watch', watched: true })
            }
            tx.oncomplete = () => {
                db.close()
                resolve()
            }
            tx.onerror = () => reject(tx.error)
        }
        open.onerror = () => reject(open.error)
    })

// The pages that keep: a thread, a community's comment page, its new posts and
// a person's profile page
const fromThread = comments =>
    background.send({ action: 'archive-save', comments, post: POST }, tabSender(THREAD))
const fromListing = comments =>
    background.send(
        { action: 'archive-listing-save', community: 'pics', comments: comments.map(c => ({ ...c, parent: '' })) },
        tabSender(LISTING),
    )
const fromNewPosts = posts =>
    background.send({ action: 'archive-posts-save', community: 'pics', from: 'new', posts }, tabSender(POSTS_PAGE))
const fromProfile = (comments, posts = []) =>
    background.send(
        {
            action: 'archive-profile-save',
            owner: 'someone',
            comments: comments.map(c => ({ ...c, parent: '' })),
            posts,
        },
        tabSender(PROFILE),
    )

describe('the people watched', () => {
    it('starts a watch in local storage, never sync storage, and lists it with their removals found and who is signed in', async () => {
        expect(await watch('start', 'SomeOne')).toEqual({ ok: true })
        expect(watchedList()).toEqual([{ name: 'SomeOne', since: expect.any(Number) }])
        expect(__getSyncStorage().archive_watched).toBeUndefined()
        expect(JSON.stringify(__getSyncStorage())).not.toMatch(/SomeOne/i)
        // Once, by the name first given, in any case
        expect(await watch('start', 'someone')).toEqual({ ok: true })
        expect(watchedList()).toHaveLength(1)
        await fromThread([comment('t1_a'), comment('t1_o', { author: 'other' })])
        await showCopies(POST, ['t1_a', 't1_o'], NOW, 'thread')
        expect(await watch('list')).toEqual({
            ok: true,
            people: [{ name: 'SomeOne', since: expect.any(Number), removed: 1 }],
            me: 'Me_Myself',
            signedIn: false,
            wait: false,
            halved: false,
        })
    })

    it('says whether checks and watching wait after a 429, and whether their hourly caps are halved', async () => {
        await watch('start', 'SomeOne')
        const MINUTE = 60 * 1000
        // Monitoring met it half an hour ago: extra reads wait, at full caps
        await browserMock.storage.local.set({ rate_limit_last_hit: Date.now() - 30 * MINUTE })
        expect(await watch('list')).toMatchObject({ ok: true, wait: true, halved: false })
        // An extra read met it: their caps are halved too
        await browserMock.storage.local.set({ rate_limit_extra_hit: Date.now() - 30 * MINUTE })
        expect(await watch('list')).toMatchObject({ ok: true, wait: true, halved: true })
        // Two hours on, they read again, still halved for the day
        await browserMock.storage.local.set({
            rate_limit_last_hit: Date.now() - 121 * MINUTE,
            rate_limit_extra_hit: Date.now() - 121 * MINUTE,
        })
        expect(await watch('list')).toMatchObject({ ok: true, wait: false, halved: true })
    })

    it('says whether the browser has a Reddit login, without which no one is read', async () => {
        await watch('start', 'SomeOne')
        fill([cookie('reddit_session', 'mine')])
        try {
            expect(await watch('list')).toMatchObject({ ok: true, signedIn: true })
            // Unless monitoring's login check last found nobody signed in with it
            await browserMock.storage.local.set({ reddit_login_seen: { signedIn: false, t: NOW } })
            expect(await watch('list')).toMatchObject({ ok: true, signedIn: false })
        } finally {
            fill([])
        }
    })

    it('refuses the person signed in, in any case, and an eleventh person, but starts a paused one again at ten', async () => {
        expect(await watch('start', 'me_myself')).toEqual({ ok: false, error: 'me' })
        const ten = Array.from({ length: 10 }, (_, i) => ({ name: `person${i}`, since: NOW - HOUR }))
        Object.assign(ten[3], { paused: NOW - 1000, copiesStay: true })
        await browserMock.storage.local.set({ archive_watched: ten })
        expect(await watch('start', 'person10')).toEqual({ ok: false, error: 'full' })
        expect(await watch('start', 'PERSON3')).toEqual({ ok: true })
        const again = watchedList()
        expect(again).toHaveLength(10)
        expect(again[3]).toEqual({ name: 'person3', since: expect.any(Number) })
        expect(again[3].since).toBeGreaterThan(NOW - 1000)
    })

    it('lists whether a paused person’s copies stay, and when they’re tried next, as a pause wrote it, and says so of no one else', async () => {
        const paused = NOW - 1000
        const tryAt = NOW + HOUR
        await browserMock.storage.local.set({
            archive_watched: [
                { name: 'stay', since: NOW - HOUR, paused, copiesStay: true },
                { name: 'tried', since: NOW - HOUR, paused, copiesStay: true, tryAt },
                { name: 'went', since: NOW - HOUR, paused, tryAt },
                { name: 'odd', since: NOW - HOUR, paused, copiesStay: 'yes', tryAt },
                { name: 'odder', since: NOW - HOUR, paused, copiesStay: true, tryAt: 'today' },
                { name: 'read', since: NOW - HOUR, copiesStay: true, tryAt },
            ],
        })
        expect((await watch('list')).people).toEqual([
            { name: 'stay', since: NOW - HOUR, paused, copiesStay: true, removed: 0 },
            { name: 'tried', since: NOW - HOUR, paused, copiesStay: true, tryAt, removed: 0 },
            { name: 'went', since: NOW - HOUR, paused, removed: 0 },
            { name: 'odd', since: NOW - HOUR, paused, removed: 0 },
            { name: 'odder', since: NOW - HOUR, paused, copiesStay: true, removed: 0 },
            { name: 'read', since: NOW - HOUR, removed: 0 },
        ])
    })

    it.each([
        ['a name with a space', { op: 'start', name: 'a b' }],
        ['a name too short', { op: 'start', name: 'ab' }],
        ['a name too long', { op: 'start', name: 'x'.repeat(21) }],
        ['a name not a string', { op: 'start', name: 12345 }],
        ['a start of no one', { op: 'start' }],
        ['a stop of no one', { op: 'stop' }],
        ['a list naming someone', { op: 'list', name: 'someone' }],
        ['an op of its own', { op: 'pause', name: 'someone' }],
        ['no op', { name: 'someone' }],
    ])('refuses %s, and watches no one', async (_, request) => {
        expect(await background.send({ action: 'archive-watch', ...request }, removalsTab())).toEqual(FORBIDDEN)
        expect(watchedList()).toBeUndefined()
    })

    it('watches no one while the archive is off, whose copies watching keeps', async () => {
        __resetStorage({}, { [ARCHIVE_SETTINGS_KEY]: { on: false, days: 30, resetAt: 0, profiles: false } })
        _resetArchiveBackground()
        expect(await watch('start', 'someone')).toEqual({ ok: false, error: 'off' })
        expect(await watch('list')).toEqual({ ok: false, error: 'off' })
        expect(watchedList()).toBeUndefined()
    })
})

describe('the mark on a watched person’s copies', () => {
    it('goes on every copy of theirs kept already as a watch starts, by the author index in any case, an account deleted since among them, and nobody else’s', async () => {
        await fromThread([
            comment('t1_a', { author: 'SomeOne' }),
            comment('t1_gone'),
            comment('t1_o', { author: 'other' }),
        ])
        // Their account deleted since: a later read names "[deleted]" (held low 178)
        await keepComments([comment('t1_gone', { author: '[deleted]', seen: NOW - 500 })])
        await fromNewPosts([post('t3_p'), post('t3_q', { author: 'other' })])
        const before = await stored('comments')
        const usage = await archiveUsage()
        await watch('start', 'someone')
        const comments = await stored('comments')
        expect(comments.t1_a.watched).toBe(true)
        expect(comments.t1_gone.watched).toBe(true)
        expect(comments.t1_o.watched).toBeUndefined()
        const posts = await stored('posts')
        expect(posts.t3_p.watched).toBe(true)
        expect(posts.t3_q.watched).toBeUndefined()
        // Each one's size counted again with its mark, and the whole archive's
        expect(comments.t1_a.bytes).toBeGreaterThan(before.t1_a.bytes)
        expect(comments.t1_o.bytes).toBe(before.t1_o.bytes)
        expect((await archiveUsage()).bytes).toBeGreaterThan(usage.bytes)
    })

    it('goes on what is kept of theirs from any page while they are watched, and stays after the watch stops and a later read', async () => {
        await watch('start', 'someone')
        await fromThread([comment('t1_a'), comment('t1_o', { author: 'other' })])
        await fromListing([comment('t1_l', { post: 't3_l' })])
        await fromNewPosts([post('t3_p')])
        // Their profile page, kept while they're watched with the profiles switch off
        expect(await fromProfile([comment('t1_f', { post: 't3_f' })], [post('t3_f')])).toEqual({ ok: true, kept: 2 })
        let comments = await stored('comments')
        expect(Object.values(comments).map(c => [c.id, c.watched])).toEqual(
            expect.arrayContaining([
                ['t1_a', true],
                ['t1_o', undefined],
                ['t1_l', true],
                ['t1_f', true],
            ]),
        )
        expect(Object.values(await stored('posts')).map(p => [p.id, p.watched])).toEqual(
            expect.arrayContaining([
                ['t3_p', true],
                ['t3_f', true],
            ]),
        )
        expect((await watch('stop', 'someone')).ok).toBe(true)
        await fromThread([comment('t1_a', { seen: NOW - 100 }), comment('t1_b', { seen: NOW - 100 })])
        comments = await stored('comments')
        expect(comments.t1_a.watched).toBe(true)
        expect(comments.t1_a.readAt).toBe(NOW - 100)
        // Kept after the watch stopped: no mark
        expect(comments.t1_b.watched).toBeUndefined()
    })
})

// Paused at a block, or where the answer didn't say it was them, whose copies
// stay, and what pages show of theirs too (the user, 12-17: "keep them")
describe.each([
    ['at a block', {}, false],
    ['with their copies staying', { copiesStay: true }, true],
])('a person paused %s', (_, why, keeps) => {
    beforeEach(() =>
        browserMock.storage.local.set({
            archive_watched: [{ name: 'SomeOne', since: NOW - HOUR, paused: NOW - 1000, ...why }],
        }),
    )

    it('has theirs kept from a thread page, a comment page and a page of posts only where their copies stay, marked, and never from their profile page', async () => {
        await fromThread([comment('t1_a'), comment('t1_o', { author: 'other' })])
        await fromListing([comment('t1_l', { post: 't3_l' }), comment('t1_m', { post: 't3_l', author: 'other' })])
        await fromNewPosts([post('t3_p'), post('t3_q', { author: 'other' })])
        const theirs = keeps ? ['t1_a', 't1_l'] : []
        const comments = await stored('comments')
        expect(Object.keys(comments).sort()).toEqual([...theirs, 't1_m', 't1_o'])
        for (const id of theirs) expect(comments[id].watched).toBe(true)
        expect(comments.t1_m.watched).toBeUndefined()
        const posts = await stored('posts')
        expect(Object.keys(posts).sort()).toEqual(keeps ? ['t3_p', 't3_q'] : ['t3_q'])
        if (keeps) expect(posts.t3_p.watched).toBe(true)
        // Their profile page isn't kept, even with the profiles switch on
        await browserMock.storage.local.set({ [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: 0, profiles: true } })
        _resetArchiveBackground()
        expect(await background.send({ action: 'archive-state', profile: 'someone' }, tabSender(PROFILE))).toEqual({
            ok: true,
            on: true,
            profile: false,
        })
        expect(await fromProfile([comment('t1_f', { post: 't3_f' })])).toEqual({ ok: false, error: 'off' })
        expect(Object.keys(await stored('comments')).sort()).toEqual([...theirs, 't1_m', 't1_o'])
    })

    it('has their post kept from its thread page and from a hot page only where their copies stay', async () => {
        await background.send(
            { action: 'archive-save', comments: [], posts: [post(POST)], post: POST },
            tabSender(THREAD),
        )
        await background.send(
            {
                action: 'archive-posts-save',
                community: 'pics',
                from: 'ranked',
                posts: [post('t3_h'), post('t3_o', { author: 'other' })],
            },
            tabSender('/r/pics/hot/'),
        )
        const posts = await stored('posts')
        expect(Object.keys(posts).sort()).toEqual(keeps ? [POST, 't3_h', 't3_o'] : ['t3_o'])
        if (keeps) expect([posts[POST].watched, posts.t3_h.watched]).toEqual([true, true])
    })

    // A try reads them, which takes the pause off first (archive-watch.ts
    // readPerson), so a read of the watch never keeps while they're paused
    it('keeps nothing new of theirs from a read of the watch', async () => {
        const marks = await watchMarks()
        expect(await keepComments([comment('t1_w')], new Map(), 'watch', marks)).toBe(0)
        expect(await keepPosts([post('t3_w')], 'watch', marks)).toBe(0)
        expect(await stored('comments')).toEqual({})
        expect(await stored('posts')).toEqual({})
    })

    // A pause keeps their known removals (W1 of review-0601, the user's pick,
    // 12-08), which pages read as anyone's: one shown live again is back, one
    // a read from before the removal shows stays removed, and nothing new of
    // theirs is kept at a block
    it('reads their known removals kept from before the pause as anyone’s', async () => {
        const removedAt = NOW - HOUR / 2
        await keepComments([comment('t1_r', { seen: NOW - HOUR }), comment('t1_s', { seen: NOW - HOUR })])
        await showCopies(POST, ['t1_r', 't1_s'], removedAt, 'thread')
        await keepPosts([post('t3_r', { seen: NOW - HOUR })], 'thread')
        await showPost('t3_r', true, removedAt)
        await fromThread([comment('t1_r'), comment('t1_s', { seen: NOW - HOUR }), comment('t1_n')])
        await fromNewPosts([post('t3_r'), post('t3_n')])
        const comments = await stored('comments')
        expect(Object.keys(comments).sort()).toEqual(keeps ? ['t1_n', 't1_r', 't1_s'] : ['t1_r', 't1_s'])
        expect(comments.t1_r).not.toHaveProperty('removedAt')
        expect(comments.t1_r.readAt).toBe(NOW - 1000)
        expect(comments.t1_s).toMatchObject({ removedAt, how: 'thread' })
        const posts = await stored('posts')
        expect(Object.keys(posts).sort()).toEqual(keeps ? ['t3_n', 't3_r'] : ['t3_r'])
        expect(posts.t3_r).not.toHaveProperty('removedAt')
    })

    // Their other copies, which stay where the answer that paused them didn't
    // say it was them (archive-watch.ts pause), go as anyone's do, as their
    // state line says
    it('has their copies that stayed renewed where a page shows them and deleted after the days chosen, but for the known removals', async () => {
        const DAY = 24 * HOUR
        const copies = ['t1_a', 't1_w', 't1_r']
        await keepComments(copies.map(id => comment(id, { seen: NOW - 3 * DAY })))
        await keptOnlyWatching('comments', ['t1_w'])
        await showCopies(POST, ['t1_r'], NOW - 3 * DAY, 'thread')
        await keepPosts([post('t3_p', { seen: NOW - 3 * DAY })], 'thread')
        await fromThread([comment('t1_a')])
        // 31 days since the rest were seen, and 28 since the page
        await pruneArchiveDaily(NOW + 28 * DAY)
        expect(Object.keys(await stored('comments')).sort()).toEqual(['t1_a', 't1_r'])
        expect(await stored('posts')).toEqual({})
        await pruneArchiveDaily(NOW + 31 * DAY)
        expect(Object.keys(await stored('comments'))).toEqual(['t1_r'])
    })

    it('is kept from again once started again', async () => {
        expect(await watch('start', 'someone')).toEqual({ ok: true })
        await fromThread([comment('t1_a')])
        expect((await stored('comments')).t1_a.watched).toBe(true)
    })

    it('has the copies kept only while watching them deleted as the watch stops, and no other', async () => {
        await keepComments([comment('t1_a'), comment('t1_w')])
        await keptOnlyWatching('comments', ['t1_w'])
        expect(await watch('stop', 'someone')).toEqual({ ok: true, forgotten: 1 })
        expect(watchedList()).toEqual([])
        expect(Object.keys(await stored('comments'))).toEqual(['t1_a'])
    })
})

describe('a watched person’s profile page', () => {
    const state = () => background.send({ action: 'archive-state', profile: 'someone' }, tabSender(PROFILE))

    it('is kept and its comments tab judged whatever the profiles switch says', async () => {
        expect(await state()).toEqual({ ok: true, on: true, profile: false })
        await watch('start', 'someone')
        expect(await state()).toEqual({ ok: true, on: true, profile: true })
        expect(await fromProfile([comment('t1_f', { post: 't3_f' })])).toEqual({ ok: true, kept: 1 })
        expect(
            await background.send(
                {
                    action: 'archive-profile-gaps',
                    owner: 'someone',
                    kind: 'comments',
                    listed: [{ id: 't1_f', created: NOW - HOUR }],
                    renderedAt: NOW,
                    first: true,
                },
                tabSender(PROFILE),
            ),
        ).toMatchObject({ ok: true, gaps: [] })
        // Someone else's isn't
        const other = '/user/other/comments/'
        expect(await background.send({ action: 'archive-state', profile: 'other' }, tabSender(other))).toEqual({
            ok: true,
            on: true,
            profile: false,
        })
    })

    it('is never kept with the remote switch off, nor when its person is the one signed in', async () => {
        await watch('start', 'someone')
        await browserMock.storage.local.set({ dev_disable_archive_profiles: true })
        expect(await state()).toEqual({ ok: true, on: true, profile: false })
        await browserMock.storage.local.set({ dev_disable_archive_profiles: false, last_logged_in_user: 'someone' })
        expect(await state()).toEqual({ ok: true, on: true, profile: false })
    })

    it('hears that the watch of its person started or stopped, as of the profiles switch, and no other person’s does', async () => {
        await watch('start', 'SomeOne')
        await watch('stop', 'SomeOne')
        await vi.waitFor(() => expect(told).toHaveLength(2))
        expect(told).toEqual([
            { action: 'archive-changed', on: true, profiles: true, owner: 'SomeOne' },
            { action: 'archive-changed', on: true, profiles: true, owner: 'SomeOne' },
        ])
    })
})

describe('stopping a watch', () => {
    it('deletes the copies kept only while watching, outright, and keeps the ones read on Reddit with their mark, known removals among them', async () => {
        await watch('start', 'someone')
        await fromThread([comment('t1_a'), comment('t1_r'), comment('t1_w'), comment('t1_o', { author: 'other' })])
        await fromNewPosts([post('t3_w'), post('t3_p')])
        await showCopies(POST, ['t1_r'], NOW, 'thread')
        await keptOnlyWatching('comments', ['t1_w'])
        await keptOnlyWatching('posts', ['t3_w'])
        told.length = 0
        expect(await watch('stop', 'someone')).toEqual({ ok: true, forgotten: 2 })
        expect(watchedList()).toEqual([])
        const comments = await stored('comments')
        expect(Object.keys(comments).sort()).toEqual(['t1_a', 't1_o', 't1_r'])
        expect(comments.t1_r).toMatchObject({ watched: true, removedAt: NOW, how: 'thread' })
        expect(Object.keys(await stored('posts'))).toEqual(['t3_p'])
        // As forgetting takes copies down, never as an author's deletion
        await vi.waitFor(() => expect(told).toHaveLength(2))
        expect(told[0]).toEqual({ action: 'archive-forgotten', ids: expect.arrayContaining(['t1_w', 't3_w']) })
        expect(told.some(message => message.action === 'archive-dropped')).toBe(false)
    })

    it('of someone not watched deletes their copies kept only while watching and nothing else', async () => {
        await fromThread([comment('t1_a'), comment('t1_w')])
        await keptOnlyWatching('comments', ['t1_w'])
        expect(await watch('stop', 'someone')).toEqual({ ok: true, forgotten: 1 })
        expect(Object.keys(await stored('comments'))).toEqual(['t1_a'])
    })
})

describe('the size pass', () => {
    it.each([
        ['between the daily prunes', now => keepUnderCap(now)],
        ['at the daily prune', now => pruneArchiveDaily(now)],
    ])('drops a watched person’s copies kept only while watching first, %s', async (_, prune) => {
        const cap = _archiveLimits.capBytes
        try {
            // Watched under a name in another case than their copies'
            await watch('start', 'Someone')
            await fromThread([comment('t1_a'), comment('t1_w')])
            await keptOnlyWatching('comments', ['t1_w'])
            _archiveLimits.capBytes = (await archiveUsage()).bytes - 1
            // A minute on, as the cap is checked once a minute at most
            await prune(Date.now() + 61 * 1000)
            // Not their whole thread, as the threads' pass would take
            expect(Object.keys(await stored('comments'))).toEqual(['t1_a'])
        } finally {
            _archiveLimits.capBytes = cap
        }
    })
})

describe('the removals page’s person', () => {
    const removals = request => background.send({ action: 'archive-removals', ...request }, removalsTab())
    const forget = request => background.send({ action: 'archive-forget', ...request }, removalsTab())

    beforeEach(async () => {
        await fromThread([comment('t1_a'), comment('t1_w'), comment('t1_o', { author: 'other' })])
        await fromNewPosts([post('t3_p'), post('t3_q', { author: 'other' })])
        await keptOnlyWatching('comments', ['t1_w'])
        await showCopies(POST, ['t1_a', 't1_w', 't1_o'], NOW, 'thread')
    })

    it('lists their removals alone, the copies kept only while watching among them, which no community lists', async () => {
        const theirs = await removals({ author: 'SomeOne' })
        expect(theirs.copies.map(copy => copy.id).sort()).toEqual(['t1_a', 't1_w'])
        expect(theirs.total).toBe(2)
        const all = await removals({})
        expect(all.copies.map(copy => copy.id).sort()).toEqual(['t1_a', 't1_o'])
        expect(all.communities).toEqual([{ name: 'pics', removed: 2, unconfirmed: 0 }])
        expect((await removals({ community: 'pics' })).total).toBe(2)
    })

    it('forgets every post and comment of theirs, read or kept only while watching, telling Reddit tabs, and nobody else’s', async () => {
        const before = await archiveUsage()
        expect(await forget({ author: 'SOMEONE' })).toEqual({ ok: true, forgotten: 3 })
        expect(Object.keys(await stored('comments'))).toEqual(['t1_o'])
        expect(Object.keys(await stored('posts'))).toEqual(['t3_q'])
        const after = await archiveUsage()
        expect([after.comments, after.posts]).toEqual([before.comments - 2, before.posts - 1])
        await vi.waitFor(() => expect(told).toHaveLength(1))
        expect(told[0]).toEqual({ action: 'archive-forgotten', ids: expect.arrayContaining(['t1_a', 't1_w', 't3_p']) })
    })

    it.each([
        ['a person and a community at once', { action: 'archive-removals', author: 'someone', community: 'pics' }],
        ['a person named as Reddit names no one', { action: 'archive-removals', author: 'a b' }],
        ['a forget of a person and ids at once', { action: 'archive-forget', author: 'someone', ids: ['t1_a'] }],
        ['a forget of a person and a community at once', { action: 'archive-forget', author: 'someone', community: 'pics' }],
        ['a forget of a person named as Reddit names no one', { action: 'archive-forget', author: '../x' }],
        ['a forget of no one', { action: 'archive-forget', author: '' }],
    ])('refuses %s, and forgets nothing', async (_, request) => {
        expect(await background.send(request, removalsTab())).toEqual(FORBIDDEN)
        expect(Object.keys(await stored('comments')).sort()).toEqual(['t1_a', 't1_o', 't1_w'])
    })
})

// Step 4's "The author's deletion wins": a watched person's copy, marked, goes
// on any deletion found, a known removal too, where another's known removal
// stays one (Step 4d)
describe('a watched person’s deletion, which wins', () => {
    beforeEach(async () => {
        expect(await watch('start', 'someone')).toEqual({ ok: true })
        told = []
    })
    const show = (ids, extra = {}) =>
        background.send({ action: 'archive-show', post: POST, ids, ...extra }, tabSender(THREAD))
    const showListed = (ids, extra = {}) =>
        background.send({ action: 'archive-listing-show', community: 'pics', ids, ...extra }, tabSender(LISTING))
    const postFromThread = p =>
        background.send({ action: 'archive-save', comments: [], post: POST, posts: [p] }, tabSender(THREAD))
    const removedPost = async (author = 'someone') => {
        await postFromThread(post(POST, { author }))
        await showPost(POST, true, NOW)
        expect((await stored('posts'))[POST]).toMatchObject({ removedAt: NOW, ...(author === 'someone' && { watched: true }) })
    }
    const postAsk = extra => background.send({ action: 'archive-post-show', post: POST, ...extra }, tabSender(THREAD))
    const postDrop = extra => background.send({ action: 'archive-post-drop', post: POST, ...extra }, tabSender(THREAD))

    it('drops a known removal of theirs that Reddit’s mark, edited since its copy was read, shows erased, where another’s stays shown', async () => {
        await fromThread([comment('t1_a'), comment('t1_o', { author: 'other' })])
        await show(['t1_a', 't1_o'])
        const edited = Date.now() + HOUR
        const answer = await show(['t1_a', 't1_o'], { reddit: { t1_a: edited, t1_o: edited } })
        expect(answer.copies.map(copy => copy.id)).toEqual(['t1_o'])
        await vi.waitFor(() => expect(told).toContainEqual({ action: 'archive-dropped', ids: ['t1_a'] }))
        const kept = await stored('comments')
        expect(kept.t1_a).toBeUndefined()
        expect(kept.t1_o).toMatchObject({ removedAt: expect.any(Number) })
        expect(kept.t1_o).not.toHaveProperty('byReddit')
    })

    it('drops one a community’s comment page lists erased the same way, and one its person’s profile page lists erased', async () => {
        await fromListing([comment('t1_l'), comment('t1_lo', { author: 'other' }), comment('t1_p')])
        await showCopies(POST, ['t1_l', 't1_lo', 't1_p'], NOW, 'thread')
        const edited = Date.now() + HOUR
        const answer = await showListed(['t1_l', 't1_lo'], { reddit: { t1_l: edited, t1_lo: edited } })
        expect(answer.copies.map(copy => copy.id)).toEqual(['t1_lo'])
        const drop = { action: 'archive-profile-drop', owner: 'someone', ids: ['t1_p'] }
        expect(await background.send(drop, tabSender(PROFILE))).toEqual({ ok: true, dropped: 1 })
        const kept = await stored('comments')
        expect(Object.keys(kept)).toEqual(['t1_lo'])
        expect(kept.t1_lo).toMatchObject({ removedAt: NOW })
    })

    it('drops their post when its thread page shows the moderators’ mark with its author gone, drawing nothing, known removal or not', async () => {
        await removedPost()
        expect(await postAsk({ removed: true, authorGone: true })).toEqual({ ok: true, dropped: 1 })
        await vi.waitFor(() => expect(told).toContainEqual({ action: 'archive-dropped', ids: [POST] }))
        expect(await stored('posts')).toEqual({})
        await postFromThread(post(POST))
        expect(await postAsk({ removed: true, authorGone: true })).toEqual({ ok: true, dropped: 1 })
        expect(await stored('posts')).toEqual({})
    })

    it('shows another’s post there as the removal it marks', async () => {
        await postFromThread(post(POST, { author: 'other' }))
        expect(await postAsk({ removed: true, authorGone: true })).toEqual({
            ok: true,
            copy: expect.objectContaining({ id: POST, removedAt: expect.any(Number) }),
        })
        expect((await stored('posts'))[POST]).toMatchObject({ removedAt: expect.any(Number) })
    })

    it('drops only their post on Reddit’s mark with its author gone, and their known removal on its author’s deletion', async () => {
        await removedPost('other')
        expect(await postDrop({ watchedOnly: true })).toEqual({ ok: true, dropped: 0 })
        expect(await postDrop()).toEqual({ ok: true, dropped: 0 })
        expect((await stored('posts'))[POST]).toMatchObject({ removedAt: NOW })
        await clearArchive()
        await postFromThread(post(POST))
        expect(await postDrop({ watchedOnly: true })).toEqual({ ok: true, dropped: 1 })
        await removedPost()
        expect(await postDrop()).toEqual({ ok: true, dropped: 1 })
        expect(await stored('posts')).toEqual({})
    })

    it.each([
        ['authorGone false', { action: 'archive-post-show', removed: true, authorGone: false }],
        ['authorGone as a word', { action: 'archive-post-show', removed: true, authorGone: 'yes' }],
        ['authorGone on a post not shown removed', { action: 'archive-post-show', removed: false, authorGone: true }],
        ['watchedOnly as a number', { action: 'archive-post-drop', watchedOnly: 1 }],
        ['watchedOnly on an ask', { action: 'archive-post-show', removed: true, watchedOnly: true }],
        ['authorGone on a drop', { action: 'archive-post-drop', authorGone: true }],
        [
            'Reddit’s mark on a post not shown removed',
            { action: 'archive-post-show', removed: false, reddit: { edited: 0, title: true } },
        ],
        [
            'Reddit’s mark with its author gone',
            { action: 'archive-post-show', removed: true, authorGone: true, reddit: { edited: 0, title: true } },
        ],
        ['Reddit’s mark on a drop', { action: 'archive-post-drop', removed: true, reddit: { edited: 0, title: true } }],
        ['Reddit’s mark as a word', { action: 'archive-post-show', removed: true, reddit: 'title' }],
        ['Reddit’s mark as null', { action: 'archive-post-show', removed: true, reddit: null }],
        ['Reddit’s mark with no title', { action: 'archive-post-show', removed: true, reddit: { edited: 0 } }],
        [
            'Reddit’s mark’s title as a word',
            { action: 'archive-post-show', removed: true, reddit: { edited: 0, title: 'yes' } },
        ],
        [
            'Reddit’s mark’s edit as a word',
            { action: 'archive-post-show', removed: true, reddit: { edited: 'yes', title: true } },
        ],
        [
            'Reddit’s mark’s edit not a whole number',
            { action: 'archive-post-show', removed: true, reddit: { edited: 1.5, title: true } },
        ],
        [
            'Reddit’s mark’s edit below the marks',
            { action: 'archive-post-show', removed: true, reddit: { edited: -3, title: true } },
        ],
        [
            'an edit not shown under Reddit’s box alone',
            { action: 'archive-post-show', removed: true, reddit: { edited: EDIT_UNSHOWN, title: false } },
        ],
    ])('refuses a post’s ask or drop with %s, and drops nothing', async (_, request) => {
        await postFromThread(post(POST))
        expect(await background.send({ ...request, post: POST }, tabSender(THREAD))).toEqual(FORBIDDEN)
        expect(Object.keys(await stored('posts'))).toEqual([POST])
    })
})

// A thread page's post under Reddit's own removal mark, its author kept,
// asked for by the background, which weighs it by the edit rule before
// anything is marked ("Reddit's own removals"; Review 37, findings 155 and
// 157; Review 38, finding 162)
describe('a thread page’s post Reddit removed', () => {
    beforeEach(async () => {
        expect(await watch('start', 'someone')).toEqual({ ok: true })
        told = []
    })
    const postFromThread = p =>
        background.send({ action: 'archive-save', comments: [], post: POST, posts: [p] }, tabSender(THREAD))
    const postAsk = extra => background.send({ action: 'archive-post-show', post: POST, ...extra }, tabSender(THREAD))
    const title = edited => ({ removed: true, reddit: { edited, title: true } })
    const box = edited => ({ removed: true, reddit: { edited, title: false } })

    it('marks their post under Reddit’s title, deleting its text on new reddit’s markup as its copy is marked watched, and tells every Reddit tab', async () => {
        await postFromThread(post(POST))
        expect(await postAsk(title(EDIT_UNSHOWN))).toEqual({
            ok: true,
            copy: expect.objectContaining({ id: POST, removedAt: expect.any(Number), byReddit: true, html: '' }),
        })
        await vi.waitFor(() => expect(told).toContainEqual({ action: 'archive-text-gone', ids: [POST] }))
        expect((await stored('posts'))[POST]).toMatchObject({ how: 'thread', byReddit: true, html: '', watched: true })
        // Asked again, nothing more goes
        told = []
        expect((await postAsk(title(EDIT_UNSHOWN))).copy).toMatchObject({ byReddit: true, html: '' })
        expect(told).toEqual([])
    })

    it('keeps another’s text there, its copy not marked watched, and tells no tab', async () => {
        await postFromThread(post(POST, { author: 'other' }))
        expect(await postAsk(title(EDIT_UNSHOWN))).toEqual({
            ok: true,
            copy: expect.objectContaining({ id: POST, byReddit: true, html: '<p>Text</p>' }),
        })
        expect(told).toEqual([])
    })

    it('drops a post in Reddit’s box alone past the edit rule as its author’s erasure, telling Reddit tabs, and keeps another’s known removal as it was', async () => {
        await postFromThread(post(POST))
        expect(await postAsk(box(EDITED_UNTIMED))).toEqual({ ok: true, dropped: 1 })
        await vi.waitFor(() => expect(told).toContainEqual({ action: 'archive-dropped', ids: [POST] }))
        expect(await stored('posts')).toEqual({})
        await postFromThread(post(POST, { author: 'other' }))
        await showPost(POST, true, NOW)
        const answer = await postAsk(box(EDITED_UNTIMED))
        expect(answer.copy).toMatchObject({ removedAt: NOW, html: '<p>Text</p>' })
        expect(answer.copy).not.toHaveProperty('byReddit')
        expect((await stored('posts'))[POST]).toMatchObject({ removedAt: NOW, how: 'thread' })
    })
})
