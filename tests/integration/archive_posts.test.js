// The personal archive's posts (Step 3 of SUBREDDIT-REMOVALS-PLAN-2026-12.md):
// the store's posts (archive-store.ts keepPosts) and what a thread page reads
// of its post at the top (archive-posts.ts, archive-page.ts), on pages built
// like Reddit's (../reddit-markup.js) and a fake IndexedDB.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { parseHTML, DOMParser } from 'linkedom'
import browserMock, { __resetStorage } from '../mocks/webextension-polyfill.js'
import {
    POST,
    THREAD,
    OTHER_THREAD,
    SUBREDDIT,
    CREATED_MS,
    comment,
    commentTree,
    postElement,
    oldComment,
    oldPost,
    oldPostsPage,
    oldThread,
    postsFeed,
} from '../reddit-markup.js'
import { setMarkupConfig } from '../../src/src/markup-config'
import {
    archiveUsage,
    clearArchive,
    closeArchiveStore,
    dropPost,
    forgetCopies,
    keepComments,
    keepPosts,
    pruneArchive,
    showCopies,
    showPost,
    showRedditPost,
} from '../../src/src/archive-store'

const { startArchive, _resetArchivePage, stopArchive, SEND_EVERY_MS } = await import('../../src/src/archive-page')
const { threadPost, threadPostEl } = await import('../../src/src/archive-posts')
const {
    NOT_EDITED,
    EDITED_UNTIMED,
    EDIT_UNSHOWN,
    ARCHIVE_CHANGED,
    ARCHIVE_DROPPED,
    ARCHIVE_FORGOTTEN,
    ARCHIVE_TEXT_GONE,
} = await import('../../src/src/archive-messages')

const DAY = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000
const NOW = Date.UTC(2026, 10, 30, 12)

// --- The store ---

const post = (id, changes = {}) => ({
    id,
    subreddit: 'Pics',
    author: 'poster',
    created: NOW - 2 * DAY,
    title: 'A question about the Romans',
    html: '<p>What did they eat?</p>',
    seen: NOW - DAY,
    ...changes,
})
const comment_ = (id, changes = {}) => ({
    id,
    post: 't3_thread',
    parent: 't3_thread',
    subreddit: 'pics',
    author: 'someone',
    created: NOW - 2 * DAY,
    html: '<p>Words</p>',
    seen: NOW - DAY,
    ...changes,
})

const openDb = () =>
    new Promise((resolve, reject) => {
        const r = indexedDB.open('personal-archive')
        r.onsuccess = () => resolve(r.result)
        r.onerror = () => reject(r.error)
    })
// Everything in a store, by key
const stored = async (name = 'posts', key = 'id') => {
    const db = await openDb()
    const all = await new Promise(resolve => {
        const r = db.transaction(name).objectStore(name).getAll()
        r.onsuccess = () => resolve(r.result)
    })
    db.close()
    return Object.fromEntries(all.map(record => [record[key], record]))
}
// A post's record changed as a later step's reads change it (its removal
// found, a check's answer), written straight to the store
const changePost = async (id, changes) => {
    const db = await openDb()
    await new Promise((resolve, reject) => {
        const tx = db.transaction('posts', 'readwrite')
        const store = tx.objectStore('posts')
        const r = store.get(id)
        r.onsuccess = () => store.put({ ...r.result, ...changes })
        tx.oncomplete = resolve
        tx.onerror = () => reject(tx.error)
    })
    db.close()
}

describe('the store’s posts', () => {
    beforeEach(async () => {
        closeArchiveStore()
        await new Promise(resolve => {
            const r = indexedDB.deleteDatabase('personal-archive')
            r.onsuccess = r.onerror = r.onblocked = resolve
        })
    })
    afterEach(() => closeArchiveStore())

    it('keeps a post a thread page showed, its community lowercased, counted apart from comments', async () => {
        expect(await keepPosts([post('t3_a', { link: 'https://example.com/story', score: 12 })], 'thread')).toBe(1)
        const { t3_a } = await stored()
        expect(t3_a).toEqual({
            id: 't3_a',
            subreddit: 'Pics',
            community: 'pics',
            author: 'poster',
            authorKey: 'poster',
            created: NOW - 2 * DAY,
            title: 'A question about the Romans',
            html: '<p>What did they eat?</p>',
            link: 'https://example.com/story',
            score: 12,
            firstSeen: NOW - DAY,
            readAt: NOW - DAY,
            lastSeen: NOW - DAY,
            bytes: expect.any(Number),
        })
        await keepComments([comment_('t1_a')])
        const { t1_a } = await stored('comments')
        expect(await archiveUsage()).toEqual({ comments: 1, posts: 1, bytes: t1_a.bytes + t3_a.bytes })
    })

    it('takes a later read’s text and moves when its text was read, and leaves an earlier one’s', async () => {
        await keepPosts([post('t3_a', { html: '<p>First</p>', seen: NOW - DAY })], 'thread')
        await keepPosts([post('t3_a', { html: '<p>Edited</p>', seen: NOW - HOUR })], 'thread')
        await keepPosts([post('t3_a', { html: '<p>Older</p>', seen: NOW - 2 * HOUR })], 'thread')
        expect((await stored()).t3_a).toMatchObject({
            html: '<p>Edited</p>',
            firstSeen: NOW - DAY,
            readAt: NOW - HOUR,
            lastSeen: NOW - HOUR,
        })
    })

    it('moves only when it was seen for a read that lists it without its text, as old reddit’s pages of posts do', async () => {
        await keepPosts([post('t3_a', { seen: NOW - DAY, score: 12 })], 'thread')
        const { html: _, ...listed } = post('t3_a', { seen: NOW - HOUR, score: 40, author: '[deleted]' })
        await keepPosts([listed], 'new')
        const { t3_a } = await stored()
        expect(t3_a).toMatchObject({
            html: '<p>What did they eat?</p>',
            author: 'poster',
            score: 12,
            firstSeen: NOW - DAY,
            readAt: NOW - DAY,
            lastSeen: NOW - HOUR,
        })
        expect(t3_a).not.toHaveProperty('textUnread')
        // First kept from such a read: no text yet, read when first seen
        await keepPosts([{ ...listed, id: 't3_b' }], 'new')
        expect((await stored()).t3_b).toMatchObject({
            html: '',
            author: '[deleted]',
            score: 40,
            readAt: NOW - HOUR,
            listingOnly: true,
            textUnread: true,
        })
    })

    it('takes the text of a read made before the textless one it was first kept from, with that read’s time', async () => {
        const { html: _, ...listed } = post('t3_a', { seen: NOW - HOUR, score: 40 })
        await keepPosts([listed], 'new')
        await keepPosts([post('t3_a', { seen: NOW - 2 * HOUR, score: 30 })], 'thread')
        const { t3_a } = await stored()
        expect(t3_a).toMatchObject({
            html: '<p>What did they eat?</p>',
            score: 30,
            firstSeen: NOW - 2 * HOUR,
            readAt: NOW - 2 * HOUR,
            lastSeen: NOW - HOUR,
        })
        expect(t3_a).not.toHaveProperty('textUnread')
        expect(t3_a).not.toHaveProperty('listingOnly')
        // Then an older read of its text leaves the one it has
        await keepPosts([post('t3_a', { html: '<p>Older</p>', seen: NOW - 3 * HOUR })], 'thread')
        expect((await stored()).t3_a).toMatchObject({ html: '<p>What did they eat?</p>', readAt: NOW - 2 * HOUR })
    })

    it('keeps its first title and link, and never a title Reddit put in place of its own', async () => {
        await keepPosts([post('t3_a', { link: 'https://example.com/one' })], 'thread')
        await keepPosts(
            [post('t3_a', { title: 'Another title', link: 'https://example.com/two', seen: NOW - HOUR })],
            'thread',
        )
        await keepPosts([post('t3_a', { title: '[ Removed by moderator ]', seen: NOW })], 'thread')
        await keepPosts([post('t3_b', { title: '[ Removed by Reddit ]' })], 'thread')
        const kept = await stored()
        expect(kept.t3_a).toMatchObject({
            title: 'A question about the Romans',
            link: 'https://example.com/one',
            lastSeen: NOW - HOUR,
        })
        expect(kept.t3_b).toBeUndefined()
        expect((await archiveUsage()).posts).toBe(1)
    })

    it('clears a removal, its going missing, a check’s answers and its live mark found before a later read, and keeps those found after', async () => {
        await keepPosts([post('t3_a'), post('t3_b')], 'thread')
        const found = {
            removedAt: NOW - 2 * HOUR,
            how: 'thread',
            byReddit: true,
            goneAt: NOW - 2 * HOUR,
            checkedAt: NOW - 2 * HOUR,
        }
        await changePost('t3_a', found)
        await changePost('t3_b', { ...found, liveAt: NOW - 2 * HOUR })
        await keepPosts([post('t3_a', { seen: NOW - HOUR }), post('t3_b', { seen: NOW - 3 * HOUR })], 'new')
        const kept = await stored()
        expect(kept.t3_a).not.toHaveProperty('removedAt')
        expect(kept.t3_a).not.toHaveProperty('how')
        expect(kept.t3_a).not.toHaveProperty('byReddit')
        expect(kept.t3_a).not.toHaveProperty('goneAt')
        expect(kept.t3_a).not.toHaveProperty('checkedAt')
        expect(kept.t3_b).toMatchObject({
            removedAt: NOW - 2 * HOUR,
            how: 'thread',
            byReddit: true,
            goneAt: NOW - 2 * HOUR,
            liveAt: NOW - 2 * HOUR,
        })
    })

    it('marks a post listed or glimpsed until its thread, or for a glimpse the new posts, shows it', async () => {
        await keepPosts([post('t3_new'), post('t3_ranked'), post('t3_both')], 'ranked')
        await keepPosts([post('t3_new', { id: 't3_new' })], 'new')
        await keepPosts([post('t3_both', { seen: NOW - HOUR })], 'thread')
        await keepPosts([post('t3_listed')], 'new')
        await keepPosts([post('t3_listed', { seen: NOW - HOUR })], 'ranked')
        const kept = await stored()
        expect(kept.t3_ranked).toMatchObject({ listingOnly: true, glimpsed: true })
        expect(kept.t3_new).toMatchObject({ listingOnly: true })
        expect(kept.t3_new).not.toHaveProperty('glimpsed')
        expect(kept.t3_both).not.toHaveProperty('listingOnly')
        expect(kept.t3_both).not.toHaveProperty('glimpsed')
        expect(kept.t3_listed).toMatchObject({ listingOnly: true })
        expect(kept.t3_listed).not.toHaveProperty('glimpsed')
    })

    it('forgets posts by id and with their community’s copies, in any case, and clears them all', async () => {
        await keepPosts([post('t3_a'), post('t3_b'), post('t3_c', { subreddit: 'news' })], 'thread')
        await keepComments([comment_('t1_a')])
        expect(await forgetCopies({ ids: ['t3_a'] })).toEqual(['t3_a'])
        expect(await archiveUsage()).toMatchObject({ comments: 1, posts: 2 })
        expect((await forgetCopies({ community: 'PICS' })).sort()).toEqual(['t1_a', 't3_b'])
        expect(Object.keys(await stored())).toEqual(['t3_c'])
        expect(await archiveUsage()).toEqual({ comments: 0, posts: 1, bytes: (await stored()).t3_c.bytes })
        await clearArchive()
        expect(await stored()).toEqual({})
        expect(await archiveUsage()).toEqual({ comments: 0, posts: 0, bytes: 0 })
    })

    // Step 3c: what its thread page shows of it
    it('marks a post its thread page shows under the moderators’ mark removed there, over a banner’s, a check’s or Reddit’s mark', async () => {
        await keepPosts([post('t3_a'), post('t3_b'), post('t3_c')], 'thread')
        await changePost('t3_a', { goneAt: NOW - 2 * HOUR, liveAt: NOW - 2 * HOUR, checkedAt: NOW - 2 * HOUR })
        await changePost('t3_b', { removedAt: NOW - 2 * HOUR, how: 'check', byReddit: true, liveAt: NOW - HOUR })
        const shown = await showPost('t3_a', true, NOW)
        expect(shown).toMatchObject({ removedAt: NOW, how: 'thread', lastSeen: NOW, checkedAt: NOW - 2 * HOUR })
        expect(shown).not.toHaveProperty('goneAt')
        expect(shown).not.toHaveProperty('liveAt')
        expect((await stored()).t3_a).toEqual(shown)
        // A removal known already keeps when and how it was found, now the moderators'
        const known = await showPost('t3_b', true, NOW)
        expect(known).toMatchObject({ removedAt: NOW - 2 * HOUR, how: 'check' })
        expect(known).not.toHaveProperty('byReddit')
        expect(known).not.toHaveProperty('liveAt')
        const kept = await stored()
        expect(await archiveUsage()).toEqual({
            comments: 0,
            posts: 3,
            bytes: kept.t3_a.bytes + kept.t3_b.bytes + kept.t3_c.bytes,
        })
    })

    it('marks a post under Reddit’s banner alone gone, never removed, first when it went, clearing a check’s live answer', async () => {
        await keepPosts([post('t3_a'), post('t3_b')], 'thread')
        await changePost('t3_a', { liveAt: NOW - 2 * HOUR, checkedAt: NOW - 2 * HOUR })
        await changePost('t3_b', { removedAt: NOW - 2 * HOUR, how: 'thread' })
        expect(await showPost('t3_a', false, NOW - HOUR)).toMatchObject({ goneAt: NOW - HOUR, lastSeen: NOW - HOUR })
        const shown = await showPost('t3_a', false, NOW)
        // how 'thread' says a banner was seen, for the pages of posts' grey label
        expect(shown).toMatchObject({ goneAt: NOW - HOUR, how: 'thread', lastSeen: NOW, checkedAt: NOW - 2 * HOUR })
        expect(shown).not.toHaveProperty('removedAt')
        expect(shown).not.toHaveProperty('liveAt')
        // A known removal stays one under it
        const known = await showPost('t3_b', false, NOW)
        expect(known).toMatchObject({ removedAt: NOW - 2 * HOUR, how: 'thread' })
        expect(known).not.toHaveProperty('goneAt')
        // A read from before keeps them; read live after, they clear, as for comments
        await keepPosts([post('t3_a', { seen: NOW - 2 * HOUR })], 'new')
        expect((await stored()).t3_a).toMatchObject({ goneAt: NOW - HOUR, how: 'thread' })
        await keepPosts([post('t3_a', { seen: NOW + HOUR })], 'thread')
        expect((await stored()).t3_a).not.toHaveProperty('goneAt')
        expect((await stored()).t3_a).not.toHaveProperty('how')
    })

    it('drops a post its author deleted outright, uncounted, unless it’s a known removal, and shows or drops none not kept', async () => {
        await keepPosts([post('t3_a'), post('t3_b'), post('t3_c')], 'thread')
        await changePost('t3_b', { removedAt: NOW - HOUR, how: 'thread' })
        expect(await dropPost('t3_a')).toBe(true)
        expect(await dropPost('t3_b')).toBe(false)
        expect(await dropPost('t3_none')).toBe(false)
        expect(await showPost('t3_none', true, NOW)).toBeUndefined()
        const kept = await stored()
        expect(Object.keys(kept).sort()).toEqual(['t3_b', 't3_c'])
        expect(await archiveUsage()).toEqual({ comments: 0, posts: 2, bytes: kept.t3_b.bytes + kept.t3_c.bytes })
    })

    it('drops a watched person’s post known removed on its author’s deletion, and with watchedOnly only a watched person’s, removal or not (Step 4d)', async () => {
        const marks = { watched: new Set(['poster']), paused: new Set() }
        await keepPosts(
            [post('t3_a'), post('t3_b'), post('t3_c', { author: 'other' }), post('t3_d', { author: 'other' })],
            'thread',
            marks,
        )
        await changePost('t3_a', { removedAt: NOW - HOUR, how: 'thread' })
        await changePost('t3_c', { removedAt: NOW - HOUR, how: 'thread' })
        expect((await stored()).t3_a.watched).toBe(true)
        expect(await dropPost('t3_a')).toBe(true)
        expect(await dropPost('t3_c')).toBe(false)
        // A removal's mark with the author gone: only a watched person's goes
        expect(await dropPost('t3_c', true)).toBe(false)
        expect(await dropPost('t3_d', true)).toBe(false)
        expect(await dropPost('t3_b', true)).toBe(true)
        const kept = await stored()
        expect(Object.keys(kept).sort()).toEqual(['t3_c', 't3_d'])
        expect(await archiveUsage()).toEqual({ comments: 0, posts: 2, bytes: kept.t3_c.bytes + kept.t3_d.bytes })
    })

    // Reddit's own removal of a post, as its thread page shows it, weighed by
    // the edit rule before anything is marked ("Reddit's own removals";
    // Review 37, findings 155 and 157; Review 38, low 165)
    const title = (edited = NOT_EDITED) => ({ edited, title: true })
    const box = (edited = NOT_EDITED) => ({ edited, title: false })
    it('marks a post under Reddit’s title Reddit’s removal, its text kept where not edited since it was read, moving neither its text nor when it was read', async () => {
        await keepPosts([post('t3_a'), post('t3_b'), post('t3_c')], 'thread')
        await changePost('t3_a', { goneAt: NOW - 2 * HOUR, liveAt: NOW - 2 * HOUR, checkedAt: NOW - 2 * HOUR })
        const shown = await showRedditPost('t3_a', title(), NOW, 'thread')
        expect(shown).toEqual({ kept: expect.any(Object) })
        expect(shown.kept).toMatchObject({
            removedAt: NOW,
            how: 'thread',
            byReddit: true,
            lastSeen: NOW,
            readAt: NOW - DAY,
            html: '<p>What did they eat?</p>',
            checkedAt: NOW - 2 * HOUR,
        })
        expect(shown.kept).not.toHaveProperty('goneAt')
        expect(shown.kept).not.toHaveProperty('liveAt')
        expect((await stored()).t3_a).toEqual(shown.kept)
        // Edited no later than its text was read
        expect(await showRedditPost('t3_b', title(NOW - DAY), NOW, 'thread')).toEqual({
            kept: expect.objectContaining({ byReddit: true, html: '<p>What did they eat?</p>' }),
        })
        // Old reddit's box alone, edited before: Reddit's removal too
        expect((await showRedditPost('t3_c', box(NOW - 2 * DAY), NOW, 'thread')).kept).toMatchObject({
            removedAt: NOW,
            how: 'thread',
            byReddit: true,
            html: '<p>What did they eat?</p>',
        })
        const kept = await stored()
        expect(await archiveUsage()).toEqual({
            comments: 0,
            posts: 3,
            bytes: kept.t3_a.bytes + kept.t3_b.bytes + kept.t3_c.bytes,
        })
    })

    it.each([
        ['edited since its text was read', NOW - HOUR, {}],
        ['edited at a time not shown', EDITED_UNTIMED, {}],
        ['on new reddit’s markup, which shows no edit, its copy marked watched', EDIT_UNSHOWN, { watched: true }],
        [
            'on new reddit’s markup, its copy kept only while watching',
            EDIT_UNSHOWN,
            { watched: true, profileOnly: 'watch' },
        ],
    ])(
        'marks a post under Reddit’s title %s Reddit’s removal, never dropped, deleting its kept text',
        async (_, edited, marks) => {
            const link = 'https://example.com/story'
            await keepPosts([post('t3_a', { link }), post('t3_b', { link })], 'thread')
            await changePost('t3_a', marks)
            await changePost('t3_b', marks)
            // Its twin, marked as it is, not edited: its text stays
            expect((await showRedditPost('t3_b', title(), NOW, 'thread')).kept.html).toBe('<p>What did they eat?</p>')
            const shown = await showRedditPost('t3_a', title(edited), NOW, 'thread')
            expect(shown).toEqual({ kept: expect.any(Object), textGone: true })
            expect(shown.kept).toMatchObject({
                removedAt: NOW,
                how: 'thread',
                byReddit: true,
                html: '',
                title: 'A question about the Romans',
                link,
                readAt: NOW - DAY,
            })
            const kept = await stored()
            expect(kept.t3_a).toEqual(shown.kept)
            expect(kept.t3_a.bytes).toBe(kept.t3_b.bytes - '<p>What did they eat?</p>'.length)
            expect(await archiveUsage()).toEqual({ comments: 0, posts: 2, bytes: kept.t3_a.bytes + kept.t3_b.bytes })
        },
    )

    it('keeps the text of a copy not marked watched on new reddit’s markup, the words its reader last saw, and deletes none from a post with none', async () => {
        await keepPosts([post('t3_a'), post('t3_b', { html: '' })], 'thread')
        expect(await showRedditPost('t3_a', title(EDIT_UNSHOWN), NOW, 'thread')).toEqual({
            kept: expect.objectContaining({ removedAt: NOW, byReddit: true, html: '<p>What did they eat?</p>' }),
        })
        expect(await showRedditPost('t3_b', title(NOW - HOUR), NOW, 'thread')).toEqual({
            kept: expect.objectContaining({ removedAt: NOW, byReddit: true, html: '' }),
        })
    })

    it('keeps a known removal Reddit then retitles as it was, its text and when and how it was found, past the edit rule too, taking Reddit’s label (low 165)', async () => {
        await keepPosts([post('t3_a'), post('t3_b')], 'thread', { watched: new Set(['poster']), paused: new Set() })
        await changePost('t3_a', { removedAt: NOW - 2 * HOUR, how: 'listing' })
        await changePost('t3_b', { removedAt: NOW - 2 * HOUR, how: 'check' })
        for (const [id, edited] of [
            ['t3_a', NOW - HOUR],
            ['t3_b', EDIT_UNSHOWN],
        ]) {
            expect(await showRedditPost(id, title(edited), NOW, 'thread')).toEqual({
                kept: expect.objectContaining({
                    removedAt: NOW - 2 * HOUR,
                    byReddit: true,
                    html: '<p>What did they eat?</p>',
                    watched: true,
                    lastSeen: NOW,
                }),
            })
        }
        const kept = await stored()
        expect([kept.t3_a.how, kept.t3_b.how]).toEqual(['listing', 'check'])
    })

    it('takes old reddit’s box alone past the edit rule as its author’s erasure: the copy goes, unless it’s a known removal not marked watched, which stays as it was', async () => {
        await keepPosts([post('t3_a'), post('t3_b'), post('t3_c'), post('t3_d')], 'thread')
        await changePost('t3_b', { removedAt: NOW - 2 * HOUR, how: 'thread' })
        await changePost('t3_c', { removedAt: NOW - 2 * HOUR, how: 'thread', watched: true })
        expect(await showRedditPost('t3_a', box(NOW - HOUR), NOW, 'thread')).toEqual({ dropped: true })
        const known = await showRedditPost('t3_b', box(EDITED_UNTIMED), NOW, 'thread')
        expect(known).toEqual({ kept: expect.objectContaining({ removedAt: NOW - 2 * HOUR, how: 'thread' }) })
        expect(known.kept.html).toBe('<p>What did they eat?</p>')
        expect(known.kept).not.toHaveProperty('byReddit')
        expect(await showRedditPost('t3_c', box(NOW - HOUR), NOW, 'thread')).toEqual({ dropped: true })
        expect(await showRedditPost('t3_none', title(), NOW, 'thread')).toEqual({})
        const kept = await stored()
        expect(Object.keys(kept).sort()).toEqual(['t3_b', 't3_d'])
        expect(await archiveUsage()).toEqual({ comments: 0, posts: 2, bytes: kept.t3_b.bytes + kept.t3_d.bytes })
    })

    it('prunes posts not seen for the days chosen, counted apart', async () => {
        await keepPosts([post('t3_old', { seen: NOW - 31 * DAY }), post('t3_new', { seen: NOW - DAY })], 'thread')
        expect(await pruneArchive(30, Infinity, NOW)).toEqual({ byAge: 0, bySize: 0, postsByAge: 1, postsBySize: 0 })
        expect(Object.keys(await stored())).toEqual(['t3_new'])
        expect((await archiveUsage()).posts).toBe(1)
    })

    it('drops posts only glimpsed first when over the cap, so they never push out a thread', async () => {
        // A thread visited long ago, and many glimpsed posts seen since
        await keepComments([comment_('t1_a', { seen: NOW - 20 * DAY })])
        const glimpses = Array.from({ length: 6 }, (_, i) => post(`t3_g${i}`, { seen: NOW - (10 - i) * DAY }))
        await keepPosts(glimpses, 'ranked')
        // One glimpsed post known removed stays with the rest
        await changePost('t3_g0', { removedAt: NOW - DAY, how: 'thread' })
        const { t1_a } = await stored('comments')
        const cap = t1_a.bytes + (await stored()).t3_g0.bytes
        const { postsBySize, bySize } = await pruneArchive(30, cap, NOW)
        expect({ postsBySize, bySize }).toEqual({ postsBySize: 5, bySize: 0 })
        expect(Object.keys(await stored())).toEqual(['t3_g0'])
        expect(Object.keys(await stored('comments'))).toEqual(['t1_a'])
    })

    it('drops the copies kept only while watching first when over the cap, comments and posts in one order', async () => {
        // A thread visited long ago, a glimpsed post, and copies kept only
        // while watching their author, seen since, the oldest of each kind
        // known removed
        await keepComments([comment_('t1_a', { seen: NOW - 20 * DAY })])
        await keepPosts([post('t3_g', { seen: NOW - 15 * DAY })], 'ranked')
        const watched = (id, post, seen) => comment_(id, { post, parent: post, seen })
        await keepPosts([post('t3_wr', { seen: NOW - 13 * DAY })], 'watch')
        await showPost('t3_wr', true, NOW - 13 * DAY)
        await keepComments([watched('t1_wr', 't3_r', NOW - 12 * DAY)], new Map(), 'watch')
        await showCopies('t3_r', ['t1_wr'], NOW - 12 * DAY, 'thread')
        await keepComments([watched('t1_w1', 't3_w', NOW - 10 * DAY)], new Map(), 'watch')
        await keepPosts([post('t3_w2', { seen: NOW - 9 * DAY })], 'watch')
        await keepComments([watched('t1_w3', 't3_w', NOW - 8 * DAY)], new Map(), 'watch')
        const comments = await stored('comments')
        const posts = await stored()
        expect(comments.t1_w1.profileOnly).toBe('watch')
        expect(posts.t3_w2.profileOnly).toBe('watch')
        const cap =
            comments.t1_a.bytes + posts.t3_g.bytes + posts.t3_wr.bytes + comments.t1_wr.bytes + comments.t1_w3.bytes
        expect(await pruneArchive(30, cap, NOW, ['Someone', 'POSTER'])).toEqual({
            byAge: 0,
            bySize: 1,
            postsByAge: 0,
            postsBySize: 1,
        })
        expect(Object.keys(await stored()).sort()).toEqual(['t3_g', 't3_wr'])
        expect(Object.keys(await stored('comments')).sort()).toEqual(['t1_a', 't1_w3', 't1_wr'])
        expect(Object.keys(await stored('threads', 'post')).sort()).toEqual(['t3_r', 't3_thread', 't3_w'])
        expect(await archiveUsage()).toEqual({ comments: 3, posts: 2, bytes: cap })
    })

    it.each([
        [
            'someone watched, named in another case: theirs goes, not an older one of another',
            ['Someone'],
            ['t1_o'],
            ['t3_g'],
        ],
        ['no one watched: none is read, and the glimpsed post goes first', [], ['t1_o', 't1_w'], []],
    ])(
        'reads the copies kept only while watching of the people watched alone: %s',
        async (_, watched, comments, posts) => {
            await keepPosts([post('t3_g', { seen: NOW - 5 * DAY })], 'ranked')
            const watchOnly = (id, author, seen) => comment_(id, { author, post: `t3_${id}`, parent: `t3_${id}`, seen })
            await keepComments(
                [watchOnly('t1_o', 'Other', NOW - 12 * DAY), watchOnly('t1_w', 'someone', NOW - 10 * DAY)],
                new Map(),
                'watch',
            )
            expect((await stored('comments')).t1_o.profileOnly).toBe('watch')
            await pruneArchive(30, (await archiveUsage()).bytes - 1, NOW, watched)
            expect(Object.keys(await stored('comments')).sort()).toEqual(comments)
            expect(Object.keys(await stored()).sort()).toEqual(posts)
        },
    )

    it('drops threads and the other posts over the cap in one order, the longest unseen first', async () => {
        await keepComments([comment_('t1_old', { post: 't3_t1', seen: NOW - 9 * DAY })])
        await keepPosts([post('t3_p1', { seen: NOW - 8 * DAY })], 'thread')
        await keepComments([comment_('t1_mid', { post: 't3_t2', seen: NOW - 7 * DAY })])
        await keepPosts([post('t3_p2', { seen: NOW - 6 * DAY })], 'new')
        const { t1_mid } = await stored('comments')
        const { t3_p2 } = await stored()
        expect(await pruneArchive(30, t1_mid.bytes + t3_p2.bytes, NOW)).toEqual({
            byAge: 0,
            bySize: 1,
            postsByAge: 0,
            postsBySize: 1,
        })
        expect(Object.keys(await stored())).toEqual(['t3_p2'])
        expect(Object.keys(await stored('comments'))).toEqual(['t1_mid'])
        expect(await archiveUsage()).toEqual({ comments: 1, posts: 1, bytes: t1_mid.bytes + t3_p2.bytes })
    })
})

// --- A thread page's post ---

let sent, answers
const sentOf = action => sent.filter(m => m.action === action)
const postsSent = () => sentOf('archive-save').flatMap(m => m.posts || [])
let window, document
const open = async (path, body, { newReddit = true, firstSave = true } = {}) => {
    ;({ window, document } = parseHTML(
        `<!doctype html><html${newReddit ? ' device="desktop"' : ''}><body><shreddit-app><main>${body}</main></shreddit-app></body></html>`,
        { location: { pathname: path } },
    ))
    for (const [name, value] of Object.entries({
        window,
        document,
        MutationObserver: window.MutationObserver,
        Node: window.Node,
        DOMParser,
    })) {
        vi.stubGlobal(name, value)
    }
    await startArchive(newReddit)
    await vi.advanceTimersByTimeAsync(50)
    if (firstSave) await vi.advanceTimersByTimeAsync(SEND_EVERY_MS + 10)
}
// New reddit's next page within the document: the address changes, and its
// main takes the old one's place before the next watch starts
const nextNewRedditPage = async () => {
    window.location.pathname = OTHER_THREAD
    document.querySelector('main').replaceWith(document.createElement('main'))
    await startArchive(true)
    await vi.advanceTimersByTimeAsync(50)
}
const LOADED = CREATED_MS + HOUR
const TEXT =
    '<p>Read <object role="none"><a href="https://example.com/source">this source</a></object> first.</p>' +
    '<p><img src="https://preview.redd.it/photo.jpg"> and <img src="https://example.com/photo.jpg"></p>'
// The text box's children, on both sites, as a comment's words are kept
const KEPT_TEXT =
    '<p>Read <a href="https://example.com/source">this source</a> first.</p>' +
    '<p>[image] and <a href="https://example.com/photo.jpg">[image]</a></p>'
const newPost = (options = {}) =>
    postElement(POST, {
        author: 'op',
        postTitle: 'Why did the  Romans build roads?',
        created: '2026-11-27T07:00:00.123000+0000',
        score: 7,
        text: TEXT,
        ...options,
    })
const oldPostThing = (options = {}) =>
    oldPost(POST, {
        title: 'Why did the Romans build roads?',
        created: Date.UTC(2026, 10, 27, 7, 0, 0, 123),
        score: 7,
        url: `/r/${SUBREDDIT}/comments/abc123/a_title/`,
        text: TEXT,
        ...options,
    })

describe('a thread page’s post', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: LOADED })
        __resetStorage({}, { last_logged_in_user: 'me' })
        sent = []
        answers = { 'archive-state': { ok: true, on: true } }
        browserMock.runtime.sendMessage = async message => {
            sent.push(structuredClone(message))
            const answer = answers[message.action]
            return typeof answer === 'function' ? answer(message) : answer
        }
        browserMock.runtime.onMessage = { addListener: () => {} }
    })
    afterEach(() => {
        _resetArchivePage()
        setMarkupConfig({})
        vi.useRealTimers()
    })

    const expected = {
        id: POST,
        subreddit: SUBREDDIT,
        author: 'op',
        created: Date.UTC(2026, 10, 27, 7, 0, 0, 123),
        title: 'Why did the Romans build roads?',
        html: KEPT_TEXT,
        score: 7,
        seen: expect.any(Number),
    }

    it('keeps new reddit’s post with its first save: its title, author, time, score and text, its links’ wrappers kept and no link to Reddit’s media', async () => {
        await open(THREAD, newPost() + commentTree([comment('t1_a')]))
        expect(sentOf('archive-save')).toEqual([
            expect.objectContaining({
                comments: [expect.objectContaining({ id: 't1_a' })],
                post: POST,
                posts: [expected],
            }),
        ])
    })

    it('keeps old reddit’s post from its .thing, its text open in its expando', async () => {
        await open(THREAD, oldThread([oldComment('t1_a')], { postThing: oldPostThing() }), { newReddit: false })
        expect(postsSent()).toEqual([{ ...expected, html: KEPT_TEXT }])
    })

    it('keeps the post read live when new reddit’s next page takes the page’s place before its first save', async () => {
        await open(THREAD, newPost() + commentTree([comment('t1_a')]), { firstSave: false })
        expect(sentOf('archive-save')).toEqual([])
        await nextNewRedditPage()
        expect(sentOf('archive-save')).toEqual([
            expect.objectContaining({
                comments: [expect.objectContaining({ id: 't1_a' })],
                post: POST,
                posts: [expected],
            }),
        ])
    })

    it('sends the post on its own when no comment is kept, once a page', async () => {
        await open(THREAD, newPost() + commentTree([]))
        await vi.advanceTimersByTimeAsync(3 * SEND_EVERY_MS)
        expect(sentOf('archive-save')).toEqual([
            { action: 'archive-save', comments: [], post: POST, posts: [expected] },
        ])
    })

    it.each([
        ['a link that leaves Reddit', 'https://example.com/story', { link: 'https://example.com/story' }],
        ['its own address', `https://www.reddit.com/r/${SUBREDDIT}/comments/abc123/a_title/`, {}],
        ['an image on Reddit’s host', 'https://i.redd.it/abc.jpeg', {}],
        ['a video on Reddit’s host', 'https://v.redd.it/abc', {}],
        ['a gallery', 'https://www.reddit.com/gallery/abc123', {}],
        ['a script', 'javascript:alert(1)', {}],
    ])('keeps %s only when it leaves Reddit', async (_, link, kept) => {
        await open(THREAD, newPost({ link, text: undefined }) + commentTree([]))
        const [read] = postsSent()
        expect(read).toEqual({ ...expected, html: '', ...kept })
    })

    it('keeps a picture or video in its text as a label, linked only over http or https off Reddit’s hosts', async () => {
        const text =
            '<p><img src="mailto:someone@example.com"> <img src="//i.redd.it/abc.png"> ' +
            '<video src="http://example.com/clip.mp4"></video> <img src="https://cdn.redditmedia.com/x.png"></p>'
        await open(THREAD, newPost({ text }) + commentTree([]))
        expect(postsSent().map(read => read.html)).toEqual([
            '<p>[image] [image] <a href="http://example.com/clip.mp4">[video]</a> [image]</p>',
        ])
    })

    it('keeps no link in its text to Reddit’s media, as new reddit links a picture, and keeps its other links', async () => {
        const text =
            '<figure class="rte-media"><a href="https://preview.redd.it/abc.png?width=3024&amp;s=1" rel="noopener ugc">' +
            '<img src="https://preview.redd.it/abc.png"></a></figure>' +
            '<p><a href="https://www.reddit.com/gallery/abc">a gallery</a>, <a href="https://v.redd.it/xyz">a video</a> ' +
            'and <a href="https://www.reddit.com/r/pics/comments/xyz/a/">a thread</a></p>'
        await open(THREAD, newPost({ text }) + commentTree([]))
        expect(postsSent().map(read => read.html)).toEqual([
            '<a rel="noopener ugc">[image]</a><p><a>a gallery</a>, <a>a video</a> ' +
                'and <a href="https://www.reddit.com/r/pics/comments/xyz/a/">a thread</a></p>',
        ])
    })

    it('reads no text where its text slot holds no box Reddit draws text in, a shape not seen', async () => {
        await open(THREAD, newPost({ text: null }) + commentTree([]))
        const { html, ...expectedTextless } = expected
        expect(postsSent()).toEqual([expectedTextless])
    })

    it('keeps a deleted account’s post, which Reddit still shows whole', async () => {
        await open(THREAD, newPost({ author: '[deleted]', authorDeleted: true }) + commentTree([]))
        expect(postsSent()).toEqual([{ ...expected, author: '[deleted]' }])
        _resetArchivePage()
        sent = []
        await open(THREAD, oldThread([], { postThing: oldPostThing({ author: '' }) }), { newReddit: false })
        expect(postsSent()).toEqual([{ ...expected, author: '[deleted]', html: KEPT_TEXT }])
    })

    it.each([
        ['the reader’s own', { author: 'Me' }],
        ['under the moderators’ title', { postTitle: '[ Removed by moderator ]' }],
        ['under Reddit’s title', { postTitle: '[ Removed by Reddit ]' }],
        ['under another of Reddit’s stand-ins', { postTitle: '[deleted by user]' }],
        ['under Reddit’s banner', { banner: 'Sorry, this post has been removed by the moderators of r/pics.' }],
        [
            'deleted, under the banner',
            { author: '[deleted]', authorDeleted: true, banner: 'Sorry, this post was deleted.' },
        ],
        ['by someone the reader blocked', { author: '[unavailable]' }],
    ])('keeps no post %s on new reddit, and the comments still', async (_, options) => {
        await open(THREAD, newPost(options) + commentTree([comment('t1_a')]))
        expect(postsSent()).toEqual([])
        expect(
            sentOf('archive-save')
                .flatMap(m => m.comments)
                .map(c => c.id),
        ).toEqual(['t1_a'])
    })

    it.each([
        ['the reader’s own', { author: 'me' }],
        ['under the moderators’ title', { title: '[ Removed by moderator ]', text: undefined }],
        ['under Reddit’s title', { title: '[ Removed by Reddit ]', text: undefined }],
        ['whose words box holds "[removed]"', { text: undefined, boxText: '<em>[removed]</em>' }],
        ['whose words box holds "[deleted]"', { text: undefined, boxText: '<em>[deleted]</em>' }],
        ['whose words box Reddit marked its own removal', { takedown: true }],
        [
            'removed and then deleted',
            {
                deleted: true,
                author: '',
                title: '[ Removed by moderator ]',
                text: undefined,
                boxText: '<em>[removed]</em>',
            },
        ],
        [
            'its author deleted, a link post drawn with the class deleted and no words box',
            { deleted: true, author: '', text: undefined, url: 'https://example.com/story' },
        ],
    ])('keeps no post %s on old reddit, and the comments still', async (_, options) => {
        await open(THREAD, oldThread([oldComment('t1_a')], { postThing: oldPostThing(options) }), { newReddit: false })
        expect(postsSent()).toEqual([])
        expect(
            sentOf('archive-save')
                .flatMap(m => m.comments)
                .map(c => c.id),
        ).toEqual(['t1_a'])
    })

    it('keeps no post on a moderator’s view, and the comments still', async () => {
        const menu = '<shreddit-post-mod-actions-menu mod-mode></shreddit-post-mod-actions-menu>'
        await open(THREAD, newPost() + menu + commentTree([comment('t1_a')]))
        expect(postsSent()).toEqual([])
        expect(
            sentOf('archive-save')
                .flatMap(m => m.comments)
                .map(c => c.id),
        ).toEqual(['t1_a'])
        _resetArchivePage()
        sent = []
        const thing = oldPostThing().replace('data-subreddit-type', 'data-can-ban="true" data-subreddit-type')
        await open(THREAD, oldThread([oldComment('t1_a')], { postThing: thing }), { newReddit: false })
        expect(postsSent()).toEqual([])
        expect(
            sentOf('archive-save')
                .flatMap(m => m.comments)
                .map(c => c.id),
        ).toEqual(['t1_a'])
    })

    it('reads a post the page draws after it loads as the slice of reading it came with ends, and keeps it with the next save', async () => {
        await open(THREAD, commentTree([]))
        expect(postsSent()).toEqual([])
        const box = document.createElement('div')
        box.innerHTML = newPost()
        document.querySelector('main').prepend(...box.childNodes)
        const tree = document.querySelector('shreddit-comment-tree')
        const more = document.createElement('div')
        more.innerHTML = comment('t1_late')
        tree.append(...more.childNodes)
        await vi.advanceTimersByTimeAsync(50)
        await vi.advanceTimersByTimeAsync(SEND_EVERY_MS + 10)
        // Found as the late comment's slice ended, sent with the save it started
        expect(postsSent()).toEqual([{ ...expected, seen: LOADED + 60 + SEND_EVERY_MS }])
    })
})

// A thread page's post shown removed (Step 3c): its copy asked for and drawn
// under it, red for the moderators' mark, grey for Reddit's banner alone, in
// place of the extension's post note (content-reddit.ts), drawn here as it
// draws it; and the copy of a post its author deleted dropped
describe('a thread page’s removed post', () => {
    let roots, realAttach, proto, tabListeners
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: LOADED })
        __resetStorage({}, { last_logged_in_user: 'me' })
        sent = []
        answers = { 'archive-state': { ok: true, on: true }, 'archive-post-drop': { ok: true, dropped: 1 } }
        browserMock.runtime.sendMessage = async message => {
            sent.push(structuredClone(message))
            const answer = answers[message.action]
            return typeof answer === 'function' ? answer(message) : answer
        }
        tabListeners = []
        browserMock.runtime.onMessage = { addListener: listener => tabListeners.push(listener) }
        // The copy sits in a closed shadow root: each root is kept as it's made
        roots = new Map()
        proto = parseHTML('<html></html>').window.HTMLElement.prototype
        realAttach = proto.attachShadow
        proto.attachShadow = function (init) {
            const root = realAttach.call(this, init)
            roots.set(this, root)
            return root
        }
    })
    afterEach(() => {
        proto.attachShadow = realAttach
        _resetArchivePage()
        setMarkupConfig({})
        vi.useRealTimers()
    })

    const BANNER = 'Sorry, this post has been removed by the moderators of r/pics.'
    const STAND_IN = '[ Removed by moderator ]'
    const keptCopy = (changes = {}) => ({
        id: POST,
        author: 'op',
        html: KEPT_TEXT,
        readAt: CREATED_MS,
        created: Date.UTC(2026, 10, 27, 7, 0, 0, 123),
        score: 7,
        title: 'Why did the Romans build roads?',
        link: 'https://example.com/story',
        ...changes,
    })
    const showing = copy => (answers['archive-post-show'] = { ok: true, copy })
    // The extension's post note, as content-reddit.ts draws it: under the post
    // on new reddit, atop the page on old reddit
    const noteWords = `<div class="rev-from">Reveddit Real-Time note</div><div class="md"><p><a href="https://www.reveddit.com${THREAD}">View the post on Reveddit.com</a></p></div>`
    const NOTE = `<div class="rev-new-reddit-message-wrap rev-post-note rev-mod-removed" data-post="${POST}">${noteWords}</div>`
    const oldPage = thing =>
        oldThread([], { postThing: thing }).replace(
            '<div class="content" role="main">',
            `<div class="content" role="main"><div class="reddit-infobar md-container-small rev-post-note rev-mod-removed" data-post="${POST}">${noteWords}</div>`,
        )
    const copyHost = () => document.querySelector(`[data-rev-post="${POST}"]`)
    const part = selector => roots.get(copyHost())?.querySelector(selector)
    const note = () => document.querySelector('.rev-post-note')
    const asked = () => sentOf('archive-post-show')
    const tell = message => tabListeners.forEach(listener => listener(message))

    it('shows the copy of a post under the moderators’ title red under it on new reddit, in its note’s place: its kept title, link and text, and no link to reveddit.com', async () => {
        showing(keptCopy({ removedAt: LOADED }))
        await open(THREAD, newPost({ postTitle: STAND_IN, text: undefined, banner: BANNER }) + NOTE + commentTree([]))
        expect(asked()).toEqual([{ action: 'archive-post-show', post: POST, removed: true }])
        expect(postsSent()).toEqual([])
        expect(document.querySelector('shreddit-post').nextElementSibling).toBe(copyHost())
        expect(part('.label').textContent).toBe('Removed by moderators')
        expect(part('.copy').classList.contains('unsettled')).toBe(false)
        expect(part('.title').textContent).toBe('Why did the Romans build roads?')
        const link = part('a.link')
        expect([link.getAttribute('href'), link.textContent, link.target, link.rel]).toEqual([
            'https://example.com/story',
            'example.com',
            '_blank',
            'noopener noreferrer',
        ])
        expect(part('.body').textContent).toBe('Read this source first.[image] and [image]')
        expect(roots.get(copyHost()).querySelector('a[href*="reveddit"]')).toBeNull()
        // One extension box for the post
        expect(note().style.display).toBe('none')
        expect(document.querySelectorAll('.rev-kept-copy')).toHaveLength(1)
        // Asked once a page
        await vi.advanceTimersByTimeAsync(3 * SEND_EVERY_MS)
        expect(asked()).toHaveLength(1)
    })

    it('shows a post under Reddit’s banner alone grey, a plain “Removed”, and red once its removal is known', async () => {
        showing(keptCopy())
        await open(THREAD, newPost({ banner: BANNER }) + NOTE + commentTree([]))
        expect(asked()).toEqual([{ action: 'archive-post-show', post: POST, removed: false }])
        expect(postsSent()).toEqual([])
        expect(part('.label').textContent).toBe('Removed')
        expect(part('.label').getAttribute('title')).toBe(
            "Reveddit Real-Time note: Reddit's notice on this post doesn't say who removed it",
        )
        expect(part('.copy').classList.contains('unsettled')).toBe(true)
        expect(note().style.display).toBe('none')
        for (const [copy, label] of [
            [keptCopy({ removedAt: LOADED - DAY }), 'Removed by moderators'],
            [keptCopy({ removedAt: LOADED - DAY, byReddit: true }), 'Removed by Reddit'],
        ]) {
            _resetArchivePage()
            sent = []
            showing(copy)
            await open(THREAD, newPost({ banner: BANNER }) + commentTree([]))
            expect(part('.label').textContent).toBe(label)
            expect(part('.copy').classList.contains('unsettled')).toBe(false)
        }
    })

    it('shows old reddit’s post holding “[removed]” red after its expando, hiding that and the note atop the page', async () => {
        showing(keptCopy({ removedAt: LOADED }))
        await open(THREAD, oldPage(oldPostThing({ text: undefined, boxText: '<em>[removed]</em>' })), {
            newReddit: false,
        })
        expect(asked()).toEqual([{ action: 'archive-post-show', post: POST, removed: true }])
        expect(document.querySelector('.thing .expando').nextElementSibling).toBe(copyHost())
        expect(part('.label').textContent).toBe('Removed by moderators')
        expect(document.querySelector('.thing .usertext-body').style.display).toBe('none')
        expect(note().style.display).toBe('none')
    })

    it('shows the link only where the page no longer shows it, and never one that runs script', async () => {
        showing(keptCopy({ removedAt: LOADED }))
        const thing = oldPostThing({ title: STAND_IN, text: undefined, url: 'https://example.com/story' })
        await open(THREAD, oldPage(thing), { newReddit: false })
        // A link post's copy goes under its title, as it has no expando
        expect(document.querySelector('.thing .top-matter').nextElementSibling).toBe(copyHost())
        expect(part('.title').textContent).toBe('Why did the Romans build roads?')
        expect(part('a.link')).toBeNull()
        _resetArchivePage()
        showing(keptCopy({ removedAt: LOADED, link: 'javascript:alert(1)' }))
        await open(THREAD, newPost({ postTitle: STAND_IN, text: undefined }) + commentTree([]))
        expect(part('.title')).not.toBeNull()
        expect(part('a.link')).toBeNull()
        expect(roots.get(copyHost()).querySelector('a[href^="javascript"]')).toBeNull()
    })

    it.each([
        ['new reddit', true, newPost({ postTitle: STAND_IN, author: '[deleted]', banner: BANNER, text: undefined })],
        [
            'old reddit',
            false,
            oldPostThing({
                deleted: true,
                author: '',
                title: STAND_IN,
                text: undefined,
                boxText: '<em>[removed]</em>',
            }),
        ],
    ])('shows the copy of a post removed and then deleted, a removal, asking with its author gone, on %s', async (_, newReddit, post) => {
        showing(keptCopy({ removedAt: LOADED }))
        await open(THREAD, newReddit ? post + commentTree([]) : oldPage(post), { newReddit })
        expect(asked()).toEqual([{ action: 'archive-post-show', post: POST, removed: true, authorGone: true }])
        expect(sentOf('archive-post-drop')).toEqual([])
        expect(part('.label').textContent).toBe('Removed by moderators')
    })

    it.each([
        [
            'under the banner with its own title, on new reddit',
            true,
            newPost({ author: '[deleted]', authorDeleted: true, banner: BANNER }),
        ],
        [
            'its words box saying “[deleted]”, on old reddit',
            false,
            oldPostThing({ text: undefined, boxText: '<em>[deleted]</em>' }),
        ],
        [
            'a link post drawn with the class deleted, on old reddit',
            false,
            oldPostThing({ deleted: true, author: '', text: undefined, url: 'https://example.com/story' }),
        ],
    ])('drops the copy of a post its author deleted, %s, and draws nothing', async (_, newReddit, post) => {
        showing(keptCopy())
        await open(THREAD, newReddit ? post + NOTE + commentTree([]) : oldPage(post), { newReddit })
        expect(sentOf('archive-post-drop')).toEqual([{ action: 'archive-post-drop', post: POST }])
        expect(asked()).toEqual([])
        expect(copyHost()).toBeNull()
        expect(note().style.display).not.toBe('none')
        await vi.advanceTimersByTimeAsync(3 * SEND_EVERY_MS)
        expect(sentOf('archive-post-drop')).toHaveLength(1)
    })

    // Step 4d: a watched person's copy goes on a removal's mark with its
    // author gone (finding 174), which only the background can tell
    it('draws nothing when the background answers that a watched person’s copy went, and leaves the note', async () => {
        answers['archive-post-show'] = { ok: true, dropped: 1 }
        await open(
            THREAD,
            newPost({ postTitle: STAND_IN, author: '[deleted]', banner: BANNER, text: undefined }) + NOTE + commentTree([]),
        )
        expect(asked()).toEqual([{ action: 'archive-post-show', post: POST, removed: true, authorGone: true }])
        expect(copyHost()).toBeNull()
        expect(note().style.display).not.toBe('none')
    })

    it.each([
        ['under Reddit’s title, on new reddit', true, newPost({ postTitle: '[ Removed by Reddit ]', author: '[deleted]', text: undefined })],
        ['under Reddit’s title, on old reddit', false, oldPostThing({ author: '', title: '[ Removed by Reddit ]', text: undefined })],
        [
            'in Reddit’s box, on old reddit',
            false,
            oldPostThing({ author: '', text: undefined, boxText: '<em>[removed]</em>', takedown: true }),
        ],
    ])('drops only a watched person’s copy of a post %s with its author gone, asking nothing and drawing nothing', async (_, newReddit, post) => {
        showing(keptCopy({ removedAt: LOADED }))
        await open(THREAD, newReddit ? post + NOTE + commentTree([]) : oldPage(post), { newReddit })
        expect(sentOf('archive-post-drop')).toEqual([{ action: 'archive-post-drop', post: POST, watchedOnly: true }])
        expect(asked()).toEqual([])
        expect(copyHost()).toBeNull()
        expect(note().style.display).not.toBe('none')
        await vi.advanceTimersByTimeAsync(3 * SEND_EVERY_MS)
        expect(sentOf('archive-post-drop')).toHaveLength(1)
    })

    it.each([
        ['of the reader’s own', { author: 'Me', banner: BANNER }, ''],
        [
            'on a moderator’s view',
            { postTitle: STAND_IN, text: undefined },
            '<shreddit-post-mod-actions-menu mod-mode></shreddit-post-mod-actions-menu>',
        ],
    ])('asks nothing of a post %s, and leaves its note', async (_, options, more) => {
        showing(keptCopy({ removedAt: LOADED }))
        await open(THREAD, newPost(options) + NOTE + more + commentTree([comment('t1_a')]))
        expect(asked()).toEqual([])
        expect(sentOf('archive-post-drop')).toEqual([])
        expect(copyHost()).toBeNull()
        expect(note().style.display).not.toBe('none')
    })

    // Reddit's own removal with its author kept ("Reddit's own removals"):
    // asked for as a removal naming Reddit's mark, the edit the page shows of
    // the post's text and whether Reddit's title marks it, which the
    // background weighs, and drawn red, "Removed by Reddit", in the note's place
    const EDITED_AT = '2026-11-28T10:00:00+00:00'
    it.each([
        [
            'under Reddit’s title and its banner on new reddit, which shows no edit',
            true,
            () => newPost({ postTitle: '[ Removed by Reddit ]', banner: BANNER, text: undefined }),
            { edited: EDIT_UNSHOWN, title: true },
        ],
        [
            'under Reddit’s title and in its box on old reddit, its text edited at a time shown',
            false,
            () =>
                oldPostThing({
                    title: '[ Removed by Reddit ]',
                    text: undefined,
                    boxText: '<em>[removed]</em>',
                    takedown: true,
                    edited: EDITED_AT,
                }),
            { edited: Date.UTC(2026, 10, 28, 10), title: true },
        ],
        [
            'under Reddit’s title over “[removed]” in a box not marked Reddit’s on old reddit, one read with both marks',
            false,
            () => oldPostThing({ title: '[ Removed by Reddit ]', text: undefined, boxText: '<em>[removed]</em>' }),
            { edited: NOT_EDITED, title: true },
        ],
        [
            'in Reddit’s box alone on old reddit, its text not edited',
            false,
            () => oldPostThing({ text: undefined, boxText: '<em>[removed]</em>', takedown: true }),
            { edited: NOT_EDITED, title: false },
        ],
    ])(
        'shows the copy of a post Reddit removed %s red, “Removed by Reddit”, asking once with its mark',
        async (_, newReddit, post, reddit) => {
            showing(keptCopy({ removedAt: LOADED, byReddit: true }))
            await open(THREAD, newReddit ? post() + NOTE + commentTree([]) : oldPage(post()), { newReddit })
            expect(asked()).toEqual([{ action: 'archive-post-show', post: POST, removed: true, reddit }])
            expect(sentOf('archive-post-drop')).toEqual([])
            expect(postsSent()).toEqual([])
            expect(part('.label').textContent).toBe('Removed by Reddit')
            expect(part('.copy').classList.contains('unsettled')).toBe(false)
            expect(part('.title').textContent).toBe('Why did the Romans build roads?')
            expect(part('.body').textContent).toBe('Read this source first.[image] and [image]')
            expect(note().style.display).toBe('none')
            if (!newReddit) expect(document.querySelector('.thing .usertext-body').style.display).toBe('none')
            await vi.advanceTimersByTimeAsync(3 * SEND_EVERY_MS)
            expect(asked()).toHaveLength(1)
        },
    )

    it('draws nothing when the background answers that the copy went, its author’s erasure in Reddit’s box past the edit rule, and leaves the note', async () => {
        answers['archive-post-show'] = { ok: true, dropped: 1 }
        await open(
            THREAD,
            oldPage(oldPostThing({ text: undefined, boxText: '<em>[removed]</em>', takedown: true, edited: true })),
            { newReddit: false },
        )
        expect(asked()).toEqual([
            {
                action: 'archive-post-show',
                post: POST,
                removed: true,
                reddit: { edited: EDITED_UNTIMED, title: false },
            },
        ])
        expect(copyHost()).toBeNull()
        expect(note().style.display).not.toBe('none')
        await vi.advanceTimersByTimeAsync(3 * SEND_EVERY_MS)
        expect(asked()).toHaveLength(1)
    })

    it('shows a copy whose text the background deleted with its title and link alone, red', async () => {
        showing(keptCopy({ removedAt: LOADED, byReddit: true, html: '' }))
        await open(THREAD, newPost({ postTitle: '[ Removed by Reddit ]', text: undefined }) + NOTE + commentTree([]))
        expect(part('.label').textContent).toBe('Removed by Reddit')
        expect(part('.title').textContent).toBe('Why did the Romans build roads?')
        expect(part('a.link').getAttribute('href')).toBe('https://example.com/story')
        expect(part('.body').hidden).toBe(true)
        expect(part('.body').textContent).toBe('')
    })

    // Review 38, finding 162, and low 171: a copy shown draws its title and
    // link alone once the background deletes its text, keeping its state
    it.each([
        [
            'red, under Reddit’s title',
            () => keptCopy({ removedAt: LOADED, byReddit: true }),
            () => newPost({ postTitle: '[ Removed by Reddit ]', text: undefined }),
            'Removed by Reddit',
        ],
        [
            'grey, under Reddit’s banner alone, as another tab’s check found Reddit’s title since',
            () => keptCopy(),
            () => newPost({ banner: BANNER }),
            'Removed',
        ],
    ])(
        'draws a copy shown %s with its title and link alone once its text is deleted, in its state',
        async (_, copy, post, label) => {
            showing(copy())
            await open(THREAD, post() + NOTE + commentTree([]))
            expect(part('.body').textContent).toBe('Read this source first.[image] and [image]')
            tell({ action: ARCHIVE_TEXT_GONE, ids: ['t3_other'] })
            expect(part('.body').hidden).toBe(false)
            expect(part('.body').textContent).not.toBe('')
            tell({ action: ARCHIVE_TEXT_GONE, ids: [POST] })
            expect(part('.body').hidden).toBe(true)
            expect(part('.body').textContent).toBe('')
            expect(part('.label').textContent).toBe(label)
            expect(part('.title').textContent).toBe('Why did the Romans build roads?')
            expect(part('a.link').getAttribute('href')).toBe('https://example.com/story')
            expect(note().style.display).toBe('none')
        },
    )

    it('shows a banner Reddit draws after the post read live, which stays kept as read', async () => {
        showing(keptCopy())
        await open(THREAD, newPost() + commentTree([]))
        expect(postsSent()).toEqual([expect.objectContaining({ id: POST })])
        expect(asked()).toEqual([])
        const banner = document.createElement('div')
        banner.setAttribute('slot', 'post-removed-banner')
        banner.textContent = BANNER
        document.querySelector('shreddit-post').append(banner)
        await vi.advanceTimersByTimeAsync(50)
        await vi.advanceTimersByTimeAsync(SEND_EVERY_MS + 10)
        expect(asked()).toEqual([{ action: 'archive-post-show', post: POST, removed: false }])
        expect(part('.label').textContent).toBe('Removed')
        expect(postsSent()).toHaveLength(1)
    })

    // The banner's copy asked for as Reddit draws it (the user, 12-09)
    it('goes by the banner Reddit drew on the post before new reddit’s next page took its place: asked at once, nothing kept, nothing more asked as it’s left', async () => {
        showing(keptCopy())
        await open(THREAD, newPost() + commentTree([comment('t1_a')]), { firstSave: false })
        expect(asked()).toEqual([])
        const banner = document.createElement('div')
        banner.setAttribute('slot', 'post-removed-banner')
        banner.textContent = BANNER
        document.querySelector('shreddit-post').append(banner)
        await vi.advanceTimersByTimeAsync(0)
        expect(asked()).toEqual([{ action: 'archive-post-show', post: POST, removed: false }])
        expect(part('.label').textContent).toBe('Removed')
        await nextNewRedditPage()
        expect(sentOf('archive-save')).toEqual([
            expect.objectContaining({ comments: [expect.objectContaining({ id: 't1_a' })] }),
        ])
        expect(postsSent()).toEqual([])
        expect(asked()).toHaveLength(1)
    })

    // Its copy comes with the page, never with the first save (the user, 12-09)
    it.each([
        ['under the moderators’ title, red', () => newPost({ postTitle: STAND_IN, text: undefined }), true, 'Removed by moderators'],
        ['under Reddit’s banner alone, grey', () => newPost({ banner: BANNER }), false, 'Removed'],
    ])('asks for the copy of a post %s at once, before the first save of what the page read', async (_, post, removed, label) => {
        showing(keptCopy(removed ? { removedAt: LOADED } : {}))
        await open(THREAD, post() + commentTree([comment('t1_a')]), { firstSave: false })
        expect(asked()).toEqual([{ action: 'archive-post-show', post: POST, removed }])
        expect(part('.label').textContent).toBe(label)
        expect(sentOf('archive-save')).toEqual([])
        await vi.advanceTimersByTimeAsync(SEND_EVERY_MS + 10)
        expect(sentOf('archive-save').flatMap(m => m.comments.map(c => c.id))).toEqual(['t1_a'])
        expect(asked()).toHaveLength(1)
    })

    it('asks again in a minute when the background has answered enough of the tab’s asks, and only then', async () => {
        let first = true
        answers['archive-post-show'] = () => {
            if (!first) return { ok: true, copy: keptCopy({ removedAt: LOADED }) }
            first = false
            return { ok: true, later: true }
        }
        await open(THREAD, newPost({ postTitle: STAND_IN, text: undefined }) + commentTree([]))
        expect(asked()).toHaveLength(1)
        expect(copyHost()).toBeNull()
        await vi.advanceTimersByTimeAsync(55 * 1000)
        expect(asked()).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(5 * 1000 + SEND_EVERY_MS + 10)
        expect(asked()).toHaveLength(2)
        expect(part('.label').textContent).toBe('Removed by moderators')
    })

    it.each([
        ['dropped, as its author deleted it in another tab', { action: ARCHIVE_DROPPED, ids: [POST] }],
        ['forgotten on the removals page', { action: ARCHIVE_FORGOTTEN, ids: [POST] }],
        ['all taken down, as the archive is turned off', { action: ARCHIVE_CHANGED, on: false }],
    ])('gives the note its place back when the copy is %s', async (_, message) => {
        showing(keptCopy({ removedAt: LOADED }))
        await open(THREAD, newPost({ postTitle: STAND_IN, text: undefined, banner: BANNER }) + NOTE + commentTree([]))
        expect(note().style.display).toBe('none')
        tell(message)
        expect(copyHost()).toBeNull()
        expect(note().style.display).not.toBe('none')
        expect(note().hasAttribute('data-rev-hidden')).toBe(false)
    })
})

// The cards on a community's pages of posts (archive-posts.ts PostsPage), on
// pages built like Phase 0's saves 27 to 32: kept as they're read, each with its
// whole text on new reddit and none on old reddit
describe('a community’s pages of posts', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: LOADED })
        __resetStorage({}, { last_logged_in_user: 'me' })
        sent = []
        answers = { 'archive-state': { ok: true, on: true } }
        browserMock.runtime.sendMessage = async message => {
            sent.push(structuredClone(message))
            const answer = answers[message.action]
            return typeof answer === 'function' ? answer(message) : answer
        }
        browserMock.runtime.onMessage = { addListener: () => {} }
    })
    afterEach(() => {
        _resetArchivePage()
        setMarkupConfig({})
        vi.useRealTimers()
    })

    const MADE = Date.UTC(2026, 10, 27, 7, 0, 0, 123)
    const card = (id, options = {}) =>
        postElement(id, {
            card: true,
            author: 'poster',
            postTitle: 'A question about the Romans',
            created: '2026-11-27T07:00:00.123000+0000',
            score: 3,
            text: TEXT,
            ...options,
        })
    const cardRead = (id, changes = {}) => ({
        id,
        subreddit: SUBREDDIT,
        author: 'poster',
        created: MADE,
        title: 'A question about the Romans',
        html: KEPT_TEXT,
        score: 3,
        seen: expect.any(Number),
        ...changes,
    })
    const thing = (id, options = {}) =>
        oldPost(id, {
            author: 'poster',
            title: 'A question about the Romans',
            created: MADE,
            score: 3,
            url: `/r/${SUBREDDIT}/comments/${id.slice(3)}/a_title/`,
            ...options,
        })
    const { html: _, ...listedRead } = cardRead('t3_x')
    const thingRead = (id, changes = {}) => ({ ...listedRead, id, ...changes })
    // A card read without its text, as one that lists the post
    const listedCard = thingRead
    const savesOf = () => sentOf('archive-posts-save')
    const idsSent = () => savesOf().flatMap(m => m.posts.map(p => p.id))
    const MENU = '<shreddit-post-mod-actions-menu mod-mode></shreddit-post-mod-actions-menu>'
    const add = html => {
        const box = document.createElement('div')
        box.innerHTML = html
        document.querySelector('shreddit-feed').append(...box.childNodes)
    }
    const settle = async () => {
        await vi.advanceTimersByTimeAsync(50)
        await vi.advanceTimersByTimeAsync(SEND_EVERY_MS + 10)
    }

    it('keeps the cards of new reddit’s new posts, a text whole with its links’ words, and no ad', async () => {
        const link = 'https://example.com/story'
        await open('/r/pics/new/', postsFeed([card('t3_a'), card('t3_b', { text: undefined, link })], { ads: 1 }))
        expect(savesOf()).toEqual([
            {
                action: 'archive-posts-save',
                community: 'pics',
                from: 'new',
                posts: [cardRead('t3_a'), listedCard('t3_b', { link })],
            },
        ])
    })

    it.each([
        ['/r/pics/', 'pics', 'ranked'],
        ['/r/pics', 'pics', 'ranked'],
        ['/r/Pics/hot/', 'Pics', 'ranked'],
        ['/r/pics/best/', 'pics', 'ranked'],
        ['/r/pics/top/', 'pics', 'ranked'],
        ['/r/pics/rising', 'pics', 'ranked'],
        ['/r/pics/new', 'pics', 'new'],
    ])('keeps the cards of %s, as its community’s and listed %s', async (path, community, from) => {
        await open(path, postsFeed([card('t3_a')]))
        expect(savesOf()).toEqual([{ action: 'archive-posts-save', community, from, posts: [cardRead('t3_a')] }])
    })

    it.each([
        '/r/all/new/',
        '/r/popular/',
        '/r/pics+news/new/',
        '/r/mod/new/',
        '/r/pics/controversial/',
        '/r/pics/comments/',
        '/user/someone/submitted/',
        '/',
    ])('keeps nothing from %s', async path => {
        await open(path, postsFeed([card('t3_a')]))
        expect(sent.filter(m => m.action !== 'archive-state')).toEqual([])
    })

    it.each([
        ['the reader’s own', { author: 'Me' }],
        ['under the moderators’ title', { postTitle: '[ Removed by moderator ]', text: undefined }],
        ['under Reddit’s title', { postTitle: '[ Removed by Reddit ]', text: undefined }],
        ['by someone the reader blocked', { author: '[unavailable]' }],
        ['of another community', { subreddit: 'news' }],
        ['under a banner', { banner: 'Sorry, this post has been removed.' }],
    ])('keeps no card %s on new reddit, and the rest still', async (_, options) => {
        await open('/r/pics/new/', postsFeed([card('t3_a', options), card('t3_b')]))
        expect(idsSent()).toEqual(['t3_b'])
    })

    it('keeps a deleted account’s card, which Reddit still shows whole, and reads no text from a slot with no text box', async () => {
        await open(
            '/r/pics/new/',
            postsFeed([card('t3_a', { author: '[deleted]', authorDeleted: true }), card('t3_b', { text: null })]),
        )
        const { html, ...textless } = cardRead('t3_b')
        expect(savesOf().flatMap(m => m.posts)).toEqual([cardRead('t3_a', { author: '[deleted]' }), textless])
    })

    // Save 31's pinned slim card holds its text three divs down, and two of
    // its cards have no text slot, as a title alone has none: a card that
    // can't show its text whole reads as a listing, whose read never clears
    // a text the thread page kept (Review of 3b, S3b-M1)
    it('keeps a pinned post’s slim card and a card with no text slot without their text, never an empty one', async () => {
        await open('/r/pics/new/', postsFeed([card('t3_a', { slim: true }), card('t3_b', { text: undefined })]))
        const posts = savesOf().flatMap(m => m.posts)
        expect(posts).toEqual([listedCard('t3_a'), listedCard('t3_b')])
        closeArchiveStore()
        await new Promise(resolve => {
            const r = indexedDB.deleteDatabase('personal-archive')
            r.onsuccess = r.onerror = r.onblocked = resolve
        })
        const whole = { ...listedCard('t3_a'), html: KEPT_TEXT, seen: LOADED - HOUR }
        try {
            await keepPosts([whole, { ...whole, id: 't3_b', html: '<p>Words</p>' }], 'thread')
            await keepPosts(posts, 'new')
            const kept = await stored()
            expect(kept.t3_a).toMatchObject({ html: KEPT_TEXT, readAt: LOADED - HOUR })
            expect(kept.t3_b).toMatchObject({ html: '<p>Words</p>', readAt: LOADED - HOUR })
            expect(kept.t3_a.textUnread).toBeUndefined()
        } finally {
            closeArchiveStore()
        }
    })

    // Every card saved was in Reddit's card layout, which draws the whole text.
    // Another (its compact one, say) may leave the text out: read as a post
    // with none, the card would write an empty text over a kept one.
    it('keeps a card in another layout without its text, and reads no post drawn outside a card', async () => {
        await open(
            '/r/pics/new/',
            postsFeed([card('t3_a', { view: 'compactView' }), card('t3_b', { view: 'compactView', text: undefined })]) +
                postElement('t3_c', { postTitle: 'A thread drawn on the page', text: TEXT }),
        )
        const { html, ...textless } = cardRead('t3_a')
        expect(savesOf().flatMap(m => m.posts)).toEqual([textless, { ...textless, id: 't3_b' }])
    })

    it('keeps old reddit’s cards without their text, which opens only on a click, and no promoted post', async () => {
        const link = 'https://example.com/story'
        await open(
            '/r/pics/new/',
            oldPostsPage([thing('t3_a'), thing('t3_ad', { promoted: true }), thing('t3_b', { url: link })]),
            { newReddit: false },
        )
        expect(savesOf()).toEqual([
            {
                action: 'archive-posts-save',
                community: 'pics',
                from: 'new',
                posts: [thingRead('t3_a'), thingRead('t3_b', { link })],
            },
        ])
    })

    it.each([
        ['the reader’s own', { author: 'me' }],
        ['under the moderators’ title', { title: '[ Removed by moderator ]' }],
        ['its author deleted', { deleted: true, author: '' }],
        ['of another community', { subreddit: 'news' }],
    ])('keeps no card %s on old reddit, and the rest still', async (_, options) => {
        await open('/r/pics/hot/', oldPostsPage([thing('t3_a', options), thing('t3_b')]), { newReddit: false })
        expect(savesOf().map(m => m.from)).toEqual(['ranked'])
        expect(idsSent()).toEqual(['t3_b'])
    })

    it('reads the cards Reddit adds as the person scrolls, each when it came, and no ad among them', async () => {
        await open('/r/pics/new/', postsFeed([card('t3_a')]))
        const added = Date.now()
        add(
            `<article>${card('t3_b')}</article><shreddit-ad-post id="t3_ad2"></shreddit-ad-post><article>${card('t3_c')}</article>`,
        )
        await settle()
        expect(savesOf().map(m => m.posts.map(p => p.id))).toEqual([['t3_a'], ['t3_b', 't3_c']])
        expect(savesOf()[1].posts.map(p => p.seen)).toEqual([added, added])
    })

    it('sends what it read at once when the tab is hidden', async () => {
        await open('/r/pics/new/', postsFeed([card('t3_a')]))
        add(`<article>${card('t3_b')}</article>`)
        await vi.advanceTimersByTimeAsync(50)
        expect(idsSent()).toEqual(['t3_a'])
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
        document.dispatchEvent(new window.Event('visibilitychange'))
        expect(idsSent()).toEqual(['t3_a', 't3_b'])
    })

    it('reads nothing again from the cards Back puts back, and reads a card Reddit draws anew', async () => {
        await open('/r/pics/new/', postsFeed([card('t3_a')]))
        const main = document.querySelector('main')
        const left = [...main.childNodes]
        left.forEach(node => node.remove())
        window.location.pathname = '/r/pics/hot/'
        await startArchive(true)
        await settle()
        window.location.pathname = '/r/pics/new/'
        main.append(...left)
        await startArchive(true)
        await settle()
        expect(idsSent()).toEqual(['t3_a'])
        add(`<article>${card('t3_a', { score: 9 })}</article>`)
        await settle()
        expect(savesOf().map(m => m.posts.map(p => p.score))).toEqual([[3], [9]])
    })

    it('sends what it read when the next page starts', async () => {
        await open('/r/pics/new/', postsFeed([card('t3_a')]))
        add(`<article>${card('t3_b')}</article>`)
        await vi.advanceTimersByTimeAsync(50)
        stopArchive()
        expect(idsSent()).toEqual(['t3_a', 't3_b'])
    })

    it('keeps nothing on a moderator’s view, whose menus come with each card, on either site', async () => {
        await open('/r/pics/new/', postsFeed([card('t3_a').replace('</shreddit-post>', `${MENU}</shreddit-post>`)]))
        expect(savesOf()).toEqual([])
        _resetArchivePage()
        sent = []
        const canBan = thing('t3_a').replace(' data-promoted', ' data-can-ban="true" data-promoted')
        await open('/r/pics/new/', oldPostsPage([canBan]), { newReddit: false })
        expect(savesOf()).toEqual([])
    })

    it('keeps nothing more once a moderator’s menus are drawn after it starts', async () => {
        await open('/r/pics/new/', postsFeed([card('t3_a')]))
        add(`<article>${card('t3_b').replace('</shreddit-post>', `${MENU}</shreddit-post>`)}</article>`)
        await settle()
        expect(idsSent()).toEqual(['t3_a'])
    })
})

// What the post at the top of a thread page shows (archive-posts.ts
// threadPost), the states a later piece acts on: read live, removed by
// moderators or by Reddit with the edit the page shows, under a banner alone,
// deleted by its author, or nothing to go by
describe('what a thread page’s post shows', () => {
    afterEach(() => vi.unstubAllGlobals())
    const shownOn = (newReddit, body) => {
        ;({ window, document } = parseHTML(
            `<!doctype html><html${newReddit ? ' device="desktop"' : ''}><body><main>${body}</main></body></html>`,
        ))
        vi.stubGlobal('window', window)
        vi.stubGlobal('document', document)
        const el = threadPostEl(newReddit, POST)
        return el && threadPost(newReddit, el, { post: POST, subreddit: SUBREDDIT, me: 'me' }, NOW)
    }
    const BANNER = 'Sorry, this post has been removed.'
    const LIVE = { state: 'live', post: expect.objectContaining({ id: POST, seen: NOW }) }

    it.each([
        ['read live', {}, LIVE],
        ['a deleted account’s, read live', { author: '[deleted]', authorDeleted: true }, LIVE],
        [
            'the moderators’ title',
            { postTitle: '[ Removed by moderator ]' },
            { state: 'removed', byReddit: false, edited: NOT_EDITED },
        ],
        [
            'the moderators’ title, its author gone since',
            { postTitle: '[ Removed by moderator ]', author: '[deleted]', banner: BANNER },
            { state: 'removed', byReddit: false, edited: NOT_EDITED, authorGone: true },
        ],
        [
            'Reddit’s title',
            { postTitle: '[ Removed by Reddit ]', banner: BANNER },
            { state: 'removed', byReddit: true, edited: EDIT_UNSHOWN, titled: true },
        ],
        [
            'Reddit’s title, its author gone',
            { postTitle: '[ Removed by Reddit ]', author: '[deleted]' },
            { state: 'removed', byReddit: true, edited: EDIT_UNSHOWN, titled: true, authorGone: true },
        ],
        ['another stand-in', { postTitle: '[deleted by user]' }, undefined],
        ['a banner alone', { banner: BANNER }, { state: 'banner' }],
        ['a banner, its author gone', { banner: BANNER, author: '[deleted]' }, { state: 'deleted' }],
        ['the reader’s own', { author: 'Me' }, undefined],
    ])('on new reddit: %s', (_, options, state) => {
        expect(shownOn(true, postElement(POST, { author: 'op', postTitle: 'A title', ...options }))).toEqual(state)
    })

    const old = options =>
        oldThread([], { postThing: oldPost(POST, { title: 'A title', text: '<p>Words</p>', ...options }) })
    it.each([
        ['read live', {}, LIVE],
        ['a deleted account’s, read live', { author: '' }, LIVE],
        [
            'the moderators’ title',
            { title: '[ Removed by moderator ]', text: undefined },
            { state: 'removed', byReddit: false, edited: NOT_EDITED },
        ],
        [
            '"[removed]"',
            { text: undefined, boxText: '<em>[removed]</em>' },
            { state: 'removed', byReddit: false, edited: NOT_EDITED },
        ],
        [
            'removed and then deleted',
            {
                deleted: true,
                author: '',
                title: '[ Removed by moderator ]',
                text: undefined,
                boxText: '<em>[removed]</em>',
            },
            { state: 'removed', byReddit: false, edited: NOT_EDITED, authorGone: true },
        ],
        [
            'Reddit’s title',
            { title: '[ Removed by Reddit ]', text: undefined },
            { state: 'removed', byReddit: true, edited: NOT_EDITED, titled: true },
        ],
        [
            'Reddit’s title over "[removed]" in a box not marked Reddit’s, one read with both marks',
            { title: '[ Removed by Reddit ]', text: undefined, boxText: '<em>[removed]</em>' },
            { state: 'removed', byReddit: true, edited: NOT_EDITED, titled: true },
        ],
        [
            'Reddit’s title and its box, its text edited at a time shown',
            {
                title: '[ Removed by Reddit ]',
                text: undefined,
                boxText: '<em>[removed]</em>',
                takedown: true,
                edited: '2026-11-28T10:00:00+00:00',
            },
            { state: 'removed', byReddit: true, edited: Date.UTC(2026, 10, 28, 10), titled: true },
        ],
        [
            'Reddit’s box, its text edited at a time shown',
            { text: undefined, boxText: '<em>[removed]</em>', takedown: true, edited: '2026-11-28T10:00:00+00:00' },
            { state: 'removed', byReddit: true, edited: Date.UTC(2026, 10, 28, 10) },
        ],
        [
            'Reddit’s box, its text edited at a time not shown',
            { text: undefined, boxText: '<em>[removed]</em>', takedown: true, edited: true },
            { state: 'removed', byReddit: true, edited: EDITED_UNTIMED },
        ],
        [
            'Reddit’s title, its author gone',
            { title: '[ Removed by Reddit ]', author: '', text: undefined },
            { state: 'removed', byReddit: true, edited: NOT_EDITED, authorGone: true },
        ],
        [
            '"[removed]", its author gone',
            { author: '', text: undefined, boxText: '<em>[removed]</em>' },
            { state: 'removed', byReddit: false, edited: NOT_EDITED, authorGone: true },
        ],
        [
            'Reddit’s box, its author gone',
            { author: '', text: undefined, boxText: '<em>[removed]</em>', takedown: true },
            { state: 'removed', byReddit: true, edited: NOT_EDITED, authorGone: true },
        ],
        [
            'the moderators’ title over Reddit’s box, its author gone',
            { author: '', title: '[ Removed by moderator ]', text: undefined, boxText: '<em>[removed]</em>', takedown: true },
            { state: 'removed', byReddit: false, edited: NOT_EDITED, authorGone: true },
        ],
        ['"[deleted]"', { text: undefined, boxText: '<em>[deleted]</em>' }, { state: 'deleted' }],
        [
            'a link post its author deleted, drawn with the class deleted',
            { deleted: true, author: '', text: undefined, url: 'https://example.com/story' },
            { state: 'deleted' },
        ],
        ['words in its box not known', { text: undefined, boxText: '<em>[gone]</em>' }, undefined],
        ['the reader’s own', { author: 'me' }, undefined],
    ])('on old reddit: %s', (_, options, state) => {
        expect(shownOn(false, old(options))).toEqual(state)
    })

    it('reads nothing on old reddit of a post with no fullname and no class deleted, a shape not seen', () => {
        const thing = oldPost(POST, { title: 'A title', url: 'https://example.com/story' }).replace(
            ` data-fullname="${POST}"`,
            '',
        )
        expect(shownOn(false, oldThread([], { postThing: thing }))).toBeUndefined()
    })
})
