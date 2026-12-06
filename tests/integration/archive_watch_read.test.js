// A background read of a watched person (SUBREDDIT-REMOVALS-PLAN-2026-12.md,
// Step 4's "Watching"; archive-watch.ts): their comments and posts as Reddit's
// JSON listings give them, walked back 2 days with whichever account's fetch
// is given; the records kept from them, with their words as Reddit rendered
// them, kept only while watching where no page read them; what the JSON says
// that a page doesn't (a post's removed_by_category, words their author's edit
// erased); and the judging of a read, whose missing copies a check decides.
// Which account reads, and when, is the watch's rounds'; the shapes are Phase
// 0's saves 74 and 75 (a person's comments.json and submitted.json), with
// made-up words.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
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
import { commentOfJson, postOfJson, readPerson, wordsOfJson } from '../../src/src/archive-watch'

const WWW = 'https://www.reddit.com'
const NOW = Date.now()
const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const SETTINGS = { on: true, days: 30, resetAt: 0, profiles: false }
const MARKS = { watched: new Set(['someone']), paused: new Set() }

// A comment of a person's comments.json, as save 74 gives one
const jsonComment = (id, changes = {}) => ({
    name: id,
    id: id.slice(3),
    author: 'someone',
    author_fullname: 't2_abc',
    body: `Words of ${id}`,
    body_html: `<div class="md"><p>Words of ${id}</p>\n</div>`,
    parent_id: 't3_post',
    link_id: 't3_post',
    link_title: 'A picture of a cat',
    link_author: 'other',
    subreddit: 'pics',
    subreddit_name_prefixed: 'r/pics',
    created_utc: (NOW - HOUR) / 1000,
    created: (NOW - HOUR) / 1000,
    score: 5,
    score_hidden: false,
    edited: false,
    banned_by: null,
    approved_by: null,
    removal_reason: null,
    mod_reason_title: null,
    ...changes,
})
// A post of a person's submitted.json, as save 75 gives one
const jsonPost = (id, changes = {}) => ({
    name: id,
    id: id.slice(3),
    author: 'someone',
    author_fullname: 't2_abc',
    subreddit: 'pics',
    created_utc: (NOW - 2 * HOUR) / 1000,
    score: 7,
    edited: false,
    title: 'Why did the Romans build roads?',
    url: `https://www.reddit.com/r/pics/comments/${id.slice(3)}/why/`,
    domain: 'self.pics',
    is_self: true,
    selftext: 'Text',
    selftext_html: '<!-- SC_OFF --><div class="md"><p>Text</p>\n</div><!-- SC_ON -->',
    removed_by_category: null,
    banned_by: null,
    approved_by: null,
    removal_reason: null,
    ...changes,
})
// A listing page: Reddit's answer, and the fetch's
const page = (kind, items, after = null) => ({
    ok: true,
    status: 200,
    blocked: false,
    json: {
        kind: 'Listing',
        data: { after, before: null, dist: items.length, children: items.map(data => ({ kind, data })) },
    },
})
// An account's fetch: each tab's pages in turn, an empty one past them
const reading = ({ comments = [], posts = [] }) => {
    const pages = { comments: [...comments], submitted: [...posts] }
    const asked = []
    const fetchJson = vi.fn(async url => {
        asked.push(url.replace(WWW, ''))
        const tab = url.includes('/comments.json') ? 'comments' : 'submitted'
        const next = pages[tab].shift()
        return typeof next === 'function' ? next() : (next ?? page(tab === 'comments' ? 't1' : 't3', []))
    })
    return { fetchJson, asked }
}
const LISTING = '?sort=new&limit=100&raw_json=1'

// Copies as pages keep them
const comment = (id, changes = {}) => ({
    id,
    post: 't3_post',
    parent: 't3_post',
    subreddit: 'pics',
    author: 'someone',
    created: NOW - HOUR,
    html: `<p>Words of ${id}</p>`,
    seen: NOW - 2 * HOUR,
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
    seen: NOW - 2 * HOUR,
    ...changes,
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
            [ARCHIVE_SETTINGS_KEY]: SETTINGS,
            last_logged_in_user: 'Me_Myself',
            archive_watched: [{ name: 'someone', since: NOW - DAY }],
        },
    )
    chrome.extension.inIncognitoContext = false
    _resetArchiveBackground()
    told = []
    vi.spyOn(browserMock.tabs, 'query').mockResolvedValue([{ id: 7, url: `${WWW}/r/pics/comments/post/x/` }])
    vi.spyOn(browserMock.tabs, 'sendMessage').mockImplementation(async (id, message) => {
        told.push(message)
    })
    await clearArchive()
})
afterEach(() => {
    vi.restoreAllMocks()
    closeArchiveStore()
})

// Everything in one of the store's stores, by its key
const stored = async (name, key = 'id') => {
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
        return Object.fromEntries(all.map(item => [item[key], item]))
    } finally {
        db.close()
    }
}
// A copy changed as only a check or a later piece changes it
const patch = (name, id, changes) =>
    new Promise((resolve, reject) => {
        const open = indexedDB.open('personal-archive')
        open.onsuccess = () => {
            const db = open.result
            const tx = db.transaction(name, 'readwrite')
            const get = tx.objectStore(name).get(id)
            get.onsuccess = () => tx.objectStore(name).put({ ...get.result, ...changes })
            tx.oncomplete = () => {
                db.close()
                resolve()
            }
            tx.onerror = () => reject(tx.error)
        }
        open.onerror = () => reject(open.error)
    })

describe('words from Reddit’s JSON', () => {
    it('takes off Reddit’s box around them and its comments, and keeps anything else as it came', () => {
        expect(wordsOfJson('<div class="md"><p>Hi</p>\n</div>', 'Hi', 100)).toBe('<p>Hi</p>')
        expect(
            wordsOfJson('<!-- SC_OFF --><div class="md"><p>Hi</p>\n<p>there</p>\n</div><!-- SC_ON -->', 'Hi', 100),
        ).toBe('<p>Hi</p>\n<p>there</p>')
        expect(wordsOfJson('<p>bare</p>', 'bare', 100)).toBe('<p>bare</p>')
        expect(wordsOfJson('<div class="md"><p>a</p></div><div class="md"><p>b</p></div>', 'a', 100)).toBe(
            '<p>a</p></div><div class="md"><p>b</p>',
        )
        expect(wordsOfJson(null, 'Hi', 100)).toBeUndefined()
        expect(wordsOfJson(undefined, 'Hi', 100)).toBeUndefined()
    })

    it('keeps words past the cap as their markdown source, escaped, in one paragraph, and none where that is past it too', () => {
        const long = `<div class="md"><table>${'<tr><td>x</td></tr>'.repeat(20)}</table></div>`
        expect(wordsOfJson(long, 'a < b &amp; c > d\n\n| x | more  ', 100)).toBe(
            '<p>a &lt; b &amp;amp; c &gt; d | x | more</p>',
        )
        expect(wordsOfJson(long, 'x'.repeat(93), 100)).toBe(`<p>${'x'.repeat(93)}</p>`)
        expect(wordsOfJson(long, 'x'.repeat(94), 100)).toBeUndefined()
        expect(wordsOfJson(long, undefined, 100)).toBe('<p></p>')
        // At the cap itself, as Reddit rendered them
        expect(wordsOfJson(`<div class="md">${'y'.repeat(100)}</div>`, 'z', 100)).toBe('y'.repeat(100))
    })
})

describe('a comment of a watched person’s listing', () => {
    const read = (changes, owner = 'someone') => commentOfJson(jsonComment('t1_c', changes), owner, NOW)

    it('is their live comment, with its parent, its thread’s title and its words as Reddit rendered them', () => {
        expect(read({ parent_id: 't1_up', created_utc: 1700000000.4 })).toEqual({
            kind: 'live',
            record: {
                id: 't1_c',
                post: 't3_post',
                parent: 't1_up',
                subreddit: 'pics',
                author: 'someone',
                created: 1700000000400,
                score: 5,
                html: '<p>Words of t1_c</p>',
                seen: NOW,
            },
            title: 'A picture of a cat',
        })
        // Their name in another case; a person's own community; a score hidden
        expect(read({ subreddit: 'u_someone', score_hidden: true }, 'SomeOne')).toMatchObject({
            kind: 'live',
            record: { subreddit: 'u_someone', author: 'someone' },
        })
        expect(read({ score_hidden: true }).record).not.toHaveProperty('score')
        // A thread title that's a stand-in gives none
        expect(read({ link_title: '[ Removed by moderator ]' })).not.toHaveProperty('title')
        expect(read({ link_title: '' })).not.toHaveProperty('title')
    })

    it.each([
        ['a moderator’s view of its removal', { removed: true }, 'listed'],
        ['a moderator’s view of it as spam', { spam: true }, 'listed'],
        ['a moderator’s view naming who removed it', { banned_by: 'a_mod' }, 'listed'],
        ['a block between the reader and them, in its author', { author: '[unavailable]' }, 'unavailable'],
        ['a block between the reader and them, in its words', { body: '[unavailable]' }, 'unavailable'],
        ['someone else’s', { author: 'other' }, 'listed'],
        ['an account deleted since', { author: '[deleted]', body: '[deleted]' }, 'listed'],
        ['words its author erased', { body: '[deleted]' }, 'deleted'],
        ['words its author erased, as Reddit’s removal reads', { body: '[removed]' }, 'deleted'],
        ['words its author erased, in another case', { body: ' [Deleted] ' }, 'deleted'],
        ['Reddit’s own stand-in, which waits for its part of the plan', { body: '[ Removed by Reddit ]' }, 'listed'],
        [
            'Reddit’s own longer stand-in',
            { body: '[ Removed by Reddit on account of violating the [content policy](/help/contentpolicy). ]' },
            'listed',
        ],
        ['no words', { body: '' }, 'listed'],
        ['words Reddit didn’t render', { body_html: null }, 'listed'],
        [
            'words too long even as their source',
            { body_html: `<p>${'x'.repeat(40001)}</p>`, body: 'x'.repeat(40001) },
            'listed',
        ],
        ['no time made', { created_utc: undefined }, 'listed'],
        ['a time made of nothing', { created_utc: 0 }, 'listed'],
        ['a thread that isn’t one', { link_id: 't1_post' }, 'listed'],
        ['a parent that isn’t one', { parent_id: 'post' }, 'listed'],
        ['a community that isn’t one', { subreddit: 'a b' }, 'listed'],
        ['an id of another kind', { name: 't3_c' }, 'listed'],
    ])('is nothing to keep as %s', (_, changes, kind) => {
        expect(read(changes)).toEqual({ kind })
    })

    it('is nothing to keep where Reddit gives no item at all', () => {
        expect(commentOfJson(null, 'someone', NOW)).toEqual({ kind: 'listed' })
        expect(commentOfJson(undefined, 'someone', NOW)).toEqual({ kind: 'listed' })
    })
})

describe('a post of a watched person’s listing', () => {
    const read = changes => postOfJson(jsonPost('t3_p', changes), 'someone', NOW)

    it('is their live post, its text as Reddit rendered it, its link only off Reddit', () => {
        expect(read({ created_utc: 1700000000 })).toEqual({
            kind: 'live',
            record: {
                id: 't3_p',
                subreddit: 'pics',
                author: 'someone',
                created: 1700000000000,
                title: 'Why did the Romans build roads?',
                html: '<p>Text</p>',
                score: 7,
                seen: NOW,
            },
        })
        expect(
            read({
                is_self: false,
                url: 'https://example.com/a',
                domain: 'example.com',
                selftext: '',
                selftext_html: null,
            }),
        ).toMatchObject({ kind: 'live', record: { html: '', link: 'https://example.com/a' } })
        // Reddit's own media is no link
        expect(read({ url: 'https://i.redd.it/a.png', selftext: '', selftext_html: null }).record).not.toHaveProperty(
            'link',
        )
        // A title's spaces squashed, as a page reads it
        expect(read({ title: '  Why   did\nthey? ' }).record.title).toBe('Why did they?')
        // Text too long even as its source: none kept
        expect(read({ selftext_html: `<p>${'x'.repeat(120001)}</p>`, selftext: 'x'.repeat(120001) }).record.html).toBe(
            '',
        )
    })

    it.each([
        ['removed by moderators', { removed_by_category: 'moderator', selftext: '[removed]' }, 'removed'],
        ['deleted by its author', { removed_by_category: 'deleted', author: '[deleted]' }, 'listed'],
        [
            'deleted by its author, the author kept',
            { removed_by_category: 'deleted', selftext: '[deleted]' },
            'deleted',
        ],
        ['deleted by its author, as Reddit also says', { removed_by_category: 'author' }, 'deleted'],
        ['filtered by AutoModerator', { removed_by_category: 'automod_filtered' }, 'held'],
        ['removed some other way', { removed_by_category: 'content_takedown' }, 'held'],
        ['removed by Reddit, its title kept', { removed_by_category: 'reddit' }, 'held'],
        [
            'Reddit’s title in place of its own',
            { title: '[ Removed by Reddit ]', removed_by_category: 'moderator' },
            'listed',
        ],
        [
            'Reddit’s title, deleted since by its author',
            { title: '[ Removed by Reddit ]', removed_by_category: 'author' },
            'deleted',
        ],
        [
            'Reddit’s stand-in for its text',
            {
                selftext: '[ Removed by Reddit on account of violating the content policy. ]',
                removed_by_category: 'moderator',
            },
            'listed',
        ],
        ['a stand-in for its text, none set', { selftext: '[removed]' }, 'listed'],
        ['a stand-in for its text, deleted, none set', { selftext: '[deleted]' }, 'listed'],
        ['the moderators’ title, none set', { title: '[ Removed by moderator ]' }, 'listed'],
        ['a moderator’s view of its removal', { removed: true, removed_by_category: 'moderator' }, 'listed'],
        ['a moderator’s view naming who removed it', { banned_by: 'a_mod' }, 'listed'],
        ['a block between the reader and them', { author: '[unavailable]' }, 'unavailable'],
        ['a block, in its text', { selftext: '[unavailable]' }, 'unavailable'],
        ['someone else’s', { author: 'other', removed_by_category: 'moderator' }, 'listed'],
        ['a title too long', { title: 'x'.repeat(601) }, 'listed'],
        ['no title', { title: '' }, 'listed'],
        ['no time made', { created_utc: null }, 'listed'],
    ])('reads %s', (_, changes, kind) => {
        expect(read(changes)).toEqual({ kind })
    })
})

describe('a read of a watched person', () => {
    it('keeps what their listings show live, as kept only while watching where no page read it, and moves no thread’s last visit', async () => {
        await keepComments([comment('t1_page')], new Map([['t3_post', 'A picture of a cat']]), 'thread')
        await keepComments([comment('t1_prof', { post: 't3_p2', parent: '' })], new Map(), 'profile')
        await keepPosts([post('t3_page')], 'thread')
        await keepPosts([post('t3_glim', { html: undefined })], 'ranked')
        const threadsBefore = await stored('threads', 'post')
        const { fetchJson, asked } = reading({
            comments: [
                page('t1', [
                    jsonComment('t1_new', { parent_id: 't1_page' }),
                    jsonComment('t1_page'),
                    jsonComment('t1_prof', { link_id: 't3_p2', parent_id: 't3_p2' }),
                    jsonComment('t1_solo', { link_id: 't3_solo', parent_id: 't3_solo', link_title: 'Alone' }),
                ]),
            ],
            posts: [
                page('t3', [
                    jsonPost('t3_new', {
                        url: 'https://example.com/x',
                        is_self: false,
                        selftext: '',
                        selftext_html: null,
                    }),
                    jsonPost('t3_page'),
                    jsonPost('t3_glim'),
                ]),
            ],
        })
        expect(await readPerson('someone', fetchJson, NOW)).toEqual({
            listed: 7,
            unavailable: 0,
            judged: true,
            kept: 7,
            removed: [],
            dropped: 0,
            missing: [],
        })
        expect(asked).toEqual([`/user/someone/comments.json${LISTING}`, `/user/someone/submitted.json${LISTING}`])
        const comments = await stored('comments')
        expect(comments.t1_new).toMatchObject({
            post: 't3_post',
            parent: 't1_page',
            html: '<p>Words of t1_new</p>',
            score: 5,
            profileOnly: 'watch',
            watched: true,
            readAt: NOW,
        })
        expect(comments.t1_page).toMatchObject({ watched: true, readAt: NOW })
        expect(comments.t1_page).not.toHaveProperty('profileOnly')
        expect(comments.t1_prof).toMatchObject({ profileOnly: 'visit', parent: 't3_p2', watched: true })
        expect(comments.t1_solo).toMatchObject({ profileOnly: 'watch', watched: true })
        const posts = await stored('posts')
        expect(posts.t3_new).toMatchObject({
            profileOnly: 'watch',
            watched: true,
            link: 'https://example.com/x',
            html: '',
        })
        expect(posts.t3_page).toMatchObject({ watched: true, readAt: NOW })
        expect(posts.t3_page).not.toHaveProperty('profileOnly')
        expect(posts.t3_glim).toMatchObject({ listingOnly: true, glimpsed: true, watched: true, html: '<p>Text</p>' })
        expect(posts.t3_glim).not.toHaveProperty('profileOnly')
        // The threads the pages visited keep their visits; a thread only the
        // read kept has none, and its title
        const threads = await stored('threads', 'post')
        expect(threads.t3_post.lastVisit).toBe(threadsBefore.t3_post.lastVisit)
        expect(threads.t3_p2.lastVisit).toBe(threadsBefore.t3_p2.lastVisit)
        expect(threads.t3_solo).toMatchObject({ lastVisit: 0, title: 'Alone' })
        expect(told).toEqual([])
    })

    it('reads a page after the first only while the oldest item read is newer than 2 days, at most 3 a tab', async () => {
        const at = ago => ({ created_utc: (NOW - ago) / 1000 })
        const { asked } = await (async () => {
            const r = reading({
                comments: [
                    page('t1', [jsonComment('t1_c1', at(HOUR))], 't1_c1'),
                    page('t1', [jsonComment('t1_c2', at(3 * DAY))], 't1_c2'),
                ],
                posts: [
                    page('t3', [jsonPost('t3_p1', at(HOUR))], 't3_p1'),
                    page('t3', [jsonPost('t3_p2', at(2 * HOUR))], 't3_p2'),
                    page('t3', [jsonPost('t3_p3', at(DAY))], 't3_p3'),
                    page('t3', [jsonPost('t3_p4', at(DAY))], 't3_p4'),
                ],
            })
            await readPerson('someone', r.fetchJson, NOW)
            return r
        })()
        expect(asked).toEqual([
            `/user/someone/comments.json${LISTING}`,
            `/user/someone/comments.json${LISTING}&after=t1_c1`,
            `/user/someone/submitted.json${LISTING}`,
            `/user/someone/submitted.json${LISTING}&after=t3_p1`,
            `/user/someone/submitted.json${LISTING}&after=t3_p2`,
        ])
        expect(Object.keys(await stored('posts')).sort()).toEqual(['t3_p1', 't3_p2', 't3_p3'])
    })

    // Three pages of a tab, each of one item made an hour before the read
    const threePages = (kind, item, prefix) =>
        [1, 2, 3].map(n => page(kind, [item(`${prefix}${n}`, { created_utc: (NOW - HOUR) / 1000 })], `${prefix}${n}`))
    const paths = list => list.map(path => `/user/someone/${path.replace('.json', `.json${LISTING}`)}`)

    it.each([
        [2, ['comments.json', 'submitted.json']],
        [3, ['comments.json', 'comments.json&after=t1_c1', 'submitted.json']],
        [4, ['comments.json', 'comments.json&after=t1_c1', 'comments.json&after=t1_c2', 'submitted.json']],
    ])(
        'reads within the %i pages the hour has left, a later page of their comments only while one is left for their posts’ first',
        async (left, expected) => {
            const r = reading({
                comments: threePages('t1', jsonComment, 't1_c'),
                posts: threePages('t3', jsonPost, 't3_p'),
            })
            await readPerson('someone', r.fetchJson, NOW, left)
            expect(r.asked).toEqual(paths(expected))
        },
    )

    it('reads a later page of their posts while the hour has one left', async () => {
        const r = reading({
            comments: [page('t1', [jsonComment('t1_c1')])],
            posts: threePages('t3', jsonPost, 't3_p'),
        })
        await readPerson('someone', r.fetchJson, NOW, 3)
        expect(r.asked).toEqual(paths(['comments.json', 'submitted.json', 'submitted.json&after=t3_p1']))
    })

    it('marks a post of theirs a listing shows removed by moderators red, found by the listing, and one otherwise gone grey, telling only a removal nothing found before', async () => {
        await keepPosts([post('t3_mod'), post('t3_held'), post('t3_known'), post('t3_later')], 'thread', MARKS)
        await showPost('t3_known', true, NOW - DAY)
        await showPost('t3_later', false, NOW - DAY)
        const { fetchJson } = reading({
            posts: [
                page('t3', [
                    jsonPost('t3_mod', { removed_by_category: 'moderator', selftext: '[removed]' }),
                    jsonPost('t3_held', { removed_by_category: 'automod_filtered' }),
                    jsonPost('t3_known', { removed_by_category: 'moderator' }),
                    jsonPost('t3_later', { removed_by_category: 'moderator' }),
                    // First seen already removed: neither kept nor told (held low 57)
                    jsonPost('t3_unkept', { removed_by_category: 'moderator' }),
                ]),
            ],
        })
        const read = await readPerson('someone', fetchJson, NOW)
        expect(read).toMatchObject({ listed: 5, kept: 0, removed: ['t3_mod', 't3_later'], dropped: 0 })
        const posts = await stored('posts')
        expect(posts.t3_mod).toMatchObject({ removedAt: NOW, how: 'listing', lastSeen: NOW, html: '<p>Text</p>' })
        expect(posts.t3_held).toMatchObject({ goneAt: NOW, how: 'listing', lastSeen: NOW })
        expect(posts.t3_held).not.toHaveProperty('removedAt')
        expect(posts.t3_known).toMatchObject({ removedAt: NOW - DAY, how: 'thread' })
        expect(posts.t3_later).toMatchObject({ removedAt: NOW, how: 'listing' })
        expect(posts.t3_later).not.toHaveProperty('goneAt')
        expect(posts.t3_unkept).toBeUndefined()
        // Approved since: read live again, its removal goes
        const again = reading({ posts: [page('t3', [jsonPost('t3_mod')])] })
        expect(await readPerson('someone', again.fetchJson, NOW + HOUR)).toMatchObject({ kept: 1, removed: [] })
        expect((await stored('posts')).t3_mod).not.toHaveProperty('removedAt')
    })

    it('drops a post of theirs its author deleted and a comment whose words they erased, a known removal too, and tells Reddit tabs', async () => {
        await keepPosts([post('t3_del'), post('t3_delknown')], 'thread', MARKS)
        await showPost('t3_delknown', true, NOW - DAY)
        // Copies with no mark, as no watched person's are: one not known
        // removed goes as any author's deletion takes it, and a known removal
        // stays, as since 84aed8e
        await keepPosts([post('t3_plain'), post('t3_plainknown')], 'thread')
        await showPost('t3_plainknown', true, NOW - DAY)
        await keepComments(
            [comment('t1_era'), comment('t1_era2', { post: 't3_two', parent: 't3_two' }), comment('t1_stays')],
            new Map(),
            'thread',
            MARKS,
        )
        await showCopies('t3_two', ['t1_era2'], NOW - DAY, 'thread')
        const { fetchJson } = reading({
            comments: [
                page('t1', [
                    jsonComment('t1_era', { body: '[deleted]', body_html: '<div class="md"><p>[deleted]</p>\n</div>' }),
                    jsonComment('t1_era2', { body: '[removed]', link_id: 't3_two' }),
                    jsonComment('t1_never', { body: '[deleted]' }),
                    jsonComment('t1_stays'),
                ]),
            ],
            posts: [
                page('t3', [
                    jsonPost('t3_del', { removed_by_category: 'deleted', selftext: '[deleted]' }),
                    jsonPost('t3_delknown', { removed_by_category: 'author' }),
                    jsonPost('t3_never', { removed_by_category: 'deleted' }),
                    jsonPost('t3_plain', { removed_by_category: 'deleted' }),
                    jsonPost('t3_plainknown', { removed_by_category: 'deleted' }),
                ]),
            ],
        })
        expect(await readPerson('someone', fetchJson, NOW)).toMatchObject({ listed: 9, kept: 1, dropped: 5 })
        expect(Object.keys(await stored('posts'))).toEqual(['t3_plainknown'])
        expect(Object.keys(await stored('comments'))).toEqual(['t1_stays'])
        await vi.waitFor(() =>
            expect(told).toEqual([
                { action: 'archive-dropped', ids: ['t3_del', 't3_delknown', 't3_plain'] },
                { action: 'archive-dropped', ids: ['t1_era', 't1_era2'] },
            ]),
        )
    })

    it('keeps and changes nothing from a moderator’s view of an item, which is listed all the same', async () => {
        await keepComments([comment('t1_mv'), comment('t1_gone', { created: NOW - DAY })], new Map(), 'thread', MARKS)
        await keepPosts([post('t3_mv')], 'thread', MARKS)
        const before = { comments: await stored('comments'), posts: await stored('posts') }
        const { fetchJson } = reading({
            comments: [
                page('t1', [
                    jsonComment('t1_mv', { removed: true, body: 'Changed' }),
                    jsonComment('t1_mv2', { banned_by: 'a_mod' }),
                ]),
            ],
            posts: [page('t3', [jsonPost('t3_mv', { removed_by_category: 'moderator', spam: true })])],
        })
        // Listed, so judged: t1_gone, made a day ago and not listed, is missing
        expect(await readPerson('someone', fetchJson, NOW)).toEqual({
            listed: 3,
            unavailable: 0,
            judged: true,
            kept: 0,
            removed: [],
            dropped: 0,
            missing: [{ id: 't1_gone', post: 't3_post', subreddit: 'pics' }],
        })
        const comments = await stored('comments')
        expect(comments.t1_mv).toEqual(before.comments.t1_mv)
        expect(comments.t1_mv2).toBeUndefined()
        expect((await stored('posts')).t3_mv).toEqual(before.posts.t3_mv)
    })

    it('neither keeps nor judges what reads "[unavailable]", and judges no read of only that', async () => {
        await keepComments([comment('t1_un'), comment('t1_gone', { created: NOW - DAY })], new Map(), 'thread', MARKS)
        const before = await stored('comments')
        const { fetchJson } = reading({
            comments: [page('t1', [jsonComment('t1_un', { author: '[unavailable]', body: '[unavailable]' })])],
            posts: [page('t3', [jsonPost('t3_un', { selftext: '[unavailable]' })])],
        })
        expect(await readPerson('someone', fetchJson, NOW)).toEqual({
            listed: 2,
            unavailable: 2,
            judged: false,
            kept: 0,
            removed: [],
            dropped: 0,
            missing: [],
        })
        expect(await stored('comments')).toEqual(before)
        expect(await stored('posts')).toEqual({})
        // With anything else listed, the rest is judged, and what reads
        // "[unavailable]" is listed, never missing
        const mixed = reading({
            comments: [page('t1', [jsonComment('t1_un', { author: '[unavailable]' }), jsonComment('t1_new')])],
        })
        expect(await readPerson('someone', mixed.fetchJson, NOW)).toMatchObject({
            listed: 2,
            unavailable: 1,
            judged: true,
            kept: 1,
            missing: [{ id: 't1_gone', post: 't3_post', subreddit: 'pics' }],
        })
    })

    it('judges each tab from 2 days before the read until 5 minutes before it, leaving out known removals, live answers and anyone else’s', async () => {
        await keepComments(
            [
                comment('t1_listed', { created: NOW - HOUR }),
                comment('t1_gone', { created: NOW - DAY }),
                comment('t1_gone2', {
                    created: NOW - 2 * DAY + MINUTE,
                    post: 't3_other',
                    parent: 't3_other',
                    subreddit: 'AskHistorians',
                }),
                comment('t1_old', { created: NOW - 2 * DAY - MINUTE }),
                comment('t1_fresh', { created: NOW - 4 * MINUTE, seen: NOW - 3 * MINUTE }),
                comment('t1_known', { created: NOW - 5 * HOUR }),
                comment('t1_live', { created: NOW - 6 * HOUR }),
                comment('t1_theirs', { created: NOW - DAY, author: 'other' }),
            ],
            new Map(),
            'thread',
            MARKS,
        )
        await showCopies('t3_post', ['t1_known'], NOW - HOUR, 'thread')
        await patch('comments', 't1_live', { liveAt: NOW - HOUR })
        // Their posts tab lists nothing now, the comments tab still lists one:
        // the post is judged too (its only post may have been removed)
        await keepPosts([post('t3_gone', { created: NOW - DAY })], 'thread', MARKS)
        const { fetchJson } = reading({ comments: [page('t1', [jsonComment('t1_listed')])] })
        const read = await readPerson('someone', fetchJson, NOW)
        expect(read.missing).toEqual([
            { id: 't1_gone', post: 't3_post', subreddit: 'pics' },
            { id: 't1_gone2', post: 't3_other', subreddit: 'AskHistorians' },
            { id: 't3_gone', post: 't3_gone', subreddit: 'pics' },
        ])
        // Judging changes nothing: a check does
        expect((await stored('comments')).t1_gone).not.toHaveProperty('removedAt')
    })

    it('judges a tab only back to just after the oldest item read, where Reddit’s listing goes on past it', async () => {
        await keepComments(
            [
                comment('t1_c1', { created: NOW - 3 * HOUR }),
                comment('t1_mid', { created: NOW - 2 * HOUR }),
                comment('t1_older', { created: NOW - 4 * HOUR }),
                // Made in the oldest item's second, past which the listing may go on
                comment('t1_same', { created: Math.floor((NOW - 3 * HOUR) / 1000) * 1000 + 999 }),
            ],
            new Map(),
            'thread',
            MARKS,
        )
        // Its second page doesn't come: what the first showed still stands
        const { fetchJson, asked } = reading({
            comments: [
                page('t1', [jsonComment('t1_c1', { created_utc: Math.floor((NOW - 3 * HOUR) / 1000) })], 't1_c1'),
                { ok: false, status: 500, blocked: false },
            ],
        })
        const read = await readPerson('someone', fetchJson, NOW)
        expect(asked).toHaveLength(3)
        expect(read.missing.map(gap => gap.id)).toEqual(['t1_mid'])
    })

    it('judges nothing of a tab whose listing goes on past an item made in the last 5 minutes', async () => {
        await keepComments([comment('t1_gone', { created: NOW - DAY })], new Map(), 'thread', MARKS)
        const { fetchJson } = reading({
            comments: [
                page('t1', [jsonComment('t1_now', { created_utc: (NOW - MINUTE) / 1000 })], 't1_now'),
                { ok: false, status: 500, blocked: false },
            ],
        })
        expect(await readPerson('someone', fetchJson, NOW)).toMatchObject({ judged: true, kept: 1, missing: [] })
    })

    it.each([
        ['refused', { ok: false, status: 403, blocked: false }, 403, 'request failed: 403'],
        ['the edge’s block page', { ok: false, status: 403, blocked: true }, 403, 'block page'],
        ['no answer', { ok: false, status: 0, blocked: false }, 0, 'request failed: network'],
        ['a page in place of JSON', { ok: false, status: 200, blocked: false }, 200, 'a page in place of JSON'],
        [
            'an answer with no listing',
            { ok: true, status: 200, blocked: false, json: { error: 1 } },
            200,
            'unreadable answer',
        ],
    ])(
        'keeps, changes and judges nothing when a tab’s first page is %s, and says which',
        async (_, answer, status, error) => {
            await keepComments([comment('t1_gone', { created: NOW - DAY })], new Map(), 'thread', MARKS)
            const { fetchJson } = reading({
                comments: [page('t1', [jsonComment('t1_new'), jsonComment('t1_era', { body: '[deleted]' })])],
                posts: [answer],
            })
            expect(await readPerson('someone', fetchJson, NOW)).toEqual({
                failed: { tab: 'posts', status, error },
                listed: 0,
                unavailable: 0,
                judged: false,
                kept: 0,
                removed: [],
                dropped: 0,
                missing: [],
            })
            expect(Object.keys(await stored('comments'))).toEqual(['t1_gone'])
        },
    )

    it('ends at a 429 on a later page too, keeping nothing', async () => {
        const { fetchJson, asked } = reading({
            comments: [page('t1', [jsonComment('t1_new')], 't1_new'), { ok: false, status: 429, blocked: false }],
        })
        expect(await readPerson('someone', fetchJson, NOW)).toMatchObject({
            failed: { tab: 'comments', status: 429, error: 'request failed: 429' },
            kept: 0,
        })
        expect(asked).toHaveLength(2)
        expect(await stored('comments')).toEqual({})
    })

    it('reads nothing with the archive off', async () => {
        await browserMock.storage.local.set({ [ARCHIVE_SETTINGS_KEY]: { ...SETTINGS, on: false } })
        _resetArchiveBackground()
        const { fetchJson } = reading({ comments: [page('t1', [jsonComment('t1_new')])] })
        expect(await readPerson('someone', fetchJson, NOW)).toEqual({
            listed: 0,
            unavailable: 0,
            judged: false,
            kept: 0,
            removed: [],
            dropped: 0,
            missing: [],
            off: true,
        })
        expect(fetchJson).not.toHaveBeenCalled()
    })

    it.each([
        ['turned off', { ...SETTINGS, on: false }],
        ['cleared', { ...SETTINGS, resetAt: NOW }],
    ])('keeps, changes and judges nothing when the archive is %s during the read', async (_, changed) => {
        await keepPosts([post('t3_del'), post('t3_mod')], 'thread', MARKS)
        await keepComments([comment('t1_era'), comment('t1_gone', { created: NOW - DAY })], new Map(), 'thread', MARKS)
        const before = { comments: await stored('comments'), posts: await stored('posts') }
        const { fetchJson } = reading({
            comments: [page('t1', [jsonComment('t1_new'), jsonComment('t1_era', { body: '[deleted]' })])],
            posts: [
                () => {
                    background.storageChanged(
                        { [ARCHIVE_SETTINGS_KEY]: { oldValue: SETTINGS, newValue: changed } },
                        'local',
                    )
                    return page('t3', [
                        jsonPost('t3_del', { removed_by_category: 'deleted' }),
                        jsonPost('t3_mod', { removed_by_category: 'moderator' }),
                    ])
                },
            ],
        })
        // A read that counts for nothing
        expect(await readPerson('someone', fetchJson, NOW)).toEqual({
            listed: 0,
            unavailable: 0,
            judged: false,
            kept: 0,
            removed: [],
            dropped: 0,
            missing: [],
            off: true,
        })
        expect(await stored('comments')).toEqual(before.comments)
        expect(await stored('posts')).toEqual(before.posts)
        // Tabs hear of the change itself, and of no drop
        expect(told.map(message => message.action)).toEqual(['archive-changed'])
    })

    it.each([
        ['isn’t watched', []],
        ['is paused', [{ name: 'someone', since: NOW - DAY, paused: NOW - HOUR }]],
    ])('reads nothing of someone who %s', async (_, people) => {
        await browserMock.storage.local.set({ archive_watched: people })
        const { fetchJson } = reading({ comments: [page('t1', [jsonComment('t1_new')])] })
        expect(await readPerson('someone', fetchJson, NOW)).toMatchObject({ kept: 0, off: true })
        expect(fetchJson).not.toHaveBeenCalled()
    })

    // A stop or a pause once the read began (archive-background.ts
    // watchMessage, which deletes the copies kept only while watching in a
    // store turn of its own): the list of people watched is read afresh at
    // each step, its nth read answering as before the change and the next as
    // after it
    const changeAtRead = (n, people) => {
        const get = browserMock.storage.local.get.bind(browserMock.storage.local)
        let reads = 0
        vi.spyOn(browserMock.storage.local, 'get').mockImplementation(async keys => {
            const answer = await get(keys)
            if (keys && typeof keys === 'object' && 'archive_watched' in keys && ++reads === n) {
                await browserMock.storage.local.set({ archive_watched: people })
            }
            return answer
        })
    }
    const STOPPED = []
    const PAUSED = [{ name: 'someone', since: NOW - DAY, paused: NOW }]
    const theirListings = () =>
        reading({
            comments: [page('t1', [jsonComment('t1_new'), jsonComment('t1_era', { body: '[deleted]' })])],
            posts: [
                page('t3', [
                    jsonPost('t3_new'),
                    jsonPost('t3_del', { removed_by_category: 'deleted' }),
                    jsonPost('t3_mod', { removed_by_category: 'moderator' }),
                ]),
            ],
        })

    it.each([
        ['stopped', STOPPED],
        ['paused', PAUSED],
    ])('keeps, changes and judges nothing when the person is %s during the walk', async (_, people) => {
        await keepPosts([post('t3_del'), post('t3_mod')], 'thread', MARKS)
        await keepComments([comment('t1_era'), comment('t1_gone', { created: NOW - DAY })], new Map(), 'thread', MARKS)
        const before = { comments: await stored('comments'), posts: await stored('posts') }
        const { fetchJson } = reading({
            comments: [page('t1', [jsonComment('t1_new'), jsonComment('t1_era', { body: '[deleted]' })])],
            posts: [
                async () => {
                    await browserMock.storage.local.set({ archive_watched: people })
                    return page('t3', [
                        jsonPost('t3_new'),
                        jsonPost('t3_del', { removed_by_category: 'deleted' }),
                        jsonPost('t3_mod', { removed_by_category: 'moderator' }),
                    ])
                },
            ],
        })
        expect(await readPerson('someone', fetchJson, NOW)).toEqual({
            listed: 0,
            unavailable: 0,
            judged: false,
            kept: 0,
            removed: [],
            dropped: 0,
            missing: [],
            off: true,
        })
        expect(await stored('comments')).toEqual(before.comments)
        expect(await stored('posts')).toEqual(before.posts)
        expect(told).toEqual([])
    })

    it.each([
        ['stopped', STOPPED],
        ['paused', PAUSED],
    ])(
        'keeps, marks, drops and judges nothing when the person is %s after the walk, each store turn asking again',
        async (_, people) => {
            await keepPosts([post('t3_del'), post('t3_mod')], 'thread', MARKS)
            await keepComments(
                [comment('t1_era'), comment('t1_gone', { created: NOW - DAY })],
                new Map(),
                'thread',
                MARKS,
            )
            const before = { comments: await stored('comments'), posts: await stored('posts') }
            const { fetchJson } = theirListings()
            // Read before the walk, then after it: the keep's turn reads it next
            changeAtRead(2, people)
            expect(await readPerson('someone', fetchJson, NOW)).toEqual({
                listed: 5,
                unavailable: 0,
                judged: true,
                kept: 0,
                removed: [],
                dropped: 0,
                missing: [],
                off: true,
            })
            expect(await stored('comments')).toEqual(before.comments)
            expect(await stored('posts')).toEqual(before.posts)
            expect(told).toEqual([])
        },
    )

    // Read before the walk, after it, twice in the keep's turn, then by the
    // judge before its turns, then in the comments' turn
    it.each([
        ['before its first turn', 5],
        ['between its comments’ turn and its posts’', 6],
    ])('judges nothing when the person is stopped after the judge began, %s', async (_, reads) => {
        await keepComments([comment('t1_gone', { created: NOW - DAY })], new Map(), 'thread', MARKS)
        const { fetchJson } = reading({ comments: [page('t1', [jsonComment('t1_new')])] })
        changeAtRead(reads, STOPPED)
        expect(await readPerson('someone', fetchJson, NOW)).toMatchObject({ kept: 1, missing: [], off: true })
    })
})
