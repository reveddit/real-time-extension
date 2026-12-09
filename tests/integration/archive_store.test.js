// The personal archive's store (archive-store.ts), on a fake IndexedDB: what a
// save keeps, what a later read of the same comment changes, and what pruning
// by age and by size, showing, dropping and clearing leave behind.
import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
    keepComments,
    showCopies,
    dropCopies,
    archiveUsage,
    clearArchive,
    pruneArchive,
    seenSince,
    closeArchiveStore,
    keptOfPost,
    keptUnder,
    markChecked,
    markLive,
    keptRemovals,
    forgetCopies,
    keptInCommunity,
    keepPosts,
    showPost,
    recordPostChecks,
    showListedCopies,
    showProfileCopies,
    showListedPosts,
    showProfilePosts,
    listingGaps,
    postsGaps,
    removedOf,
    listedGoneCopy,
    removalsSince,
} from '../../src/src/archive-store'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 10, 30, 12)

const comment = (id, changes = {}) => ({
    id,
    post: 't3_post',
    parent: 't3_post',
    subreddit: 'pics',
    author: 'someone',
    created: NOW - 2 * DAY,
    html: '<p>Words</p>',
    seen: NOW - DAY,
    ...changes,
})

// Everything in a store, as a test reads it: the comments by default
const stored = async (name = 'comments', key = 'id') => {
    const db = await new Promise((resolve, reject) => {
        const r = indexedDB.open('personal-archive')
        r.onsuccess = () => resolve(r.result)
        r.onerror = () => reject(r.error)
    })
    const all = await new Promise(resolve => {
        const r = db.transaction(name).objectStore(name).getAll()
        r.onsuccess = () => resolve(r.result)
    })
    db.close()
    return Object.fromEntries(all.map(record => [record[key], record]))
}
const threads = () => stored('threads', 'post')

beforeEach(async () => {
    closeArchiveStore()
    await new Promise(resolve => {
        const r = indexedDB.deleteDatabase('personal-archive')
        r.onsuccess = r.onerror = r.onblocked = resolve
    })
})

describe('the personal archive store', () => {
    it('keeps what a thread page showed, with the totals the usage line adds up', async () => {
        expect(await keepComments([comment('t1_a'), comment('t1_b', { post: 't3_other' })])).toBe(2)
        const kept = await stored()
        expect(kept.t1_a).toMatchObject({
            post: 't3_post',
            parent: 't3_post',
            subreddit: 'pics',
            author: 'someone',
            html: '<p>Words</p>',
            firstSeen: NOW - DAY,
            readAt: NOW - DAY,
            lastSeen: NOW - DAY,
        })
        expect(kept.t1_a.bytes).toBeGreaterThan(100)
        expect(kept.t1_a).not.toHaveProperty('seen')
        expect(await archiveUsage()).toEqual({ comments: 2, posts: 0, bytes: kept.t1_a.bytes + kept.t1_b.bytes })
    })

    it('takes a later read’s words, keeps when it was first seen, and keeps a parent it knew', async () => {
        await keepComments([comment('t1_a')])
        await keepComments([comment('t1_a', { html: '<p>Edited</p>', parent: '', seen: NOW })])
        const { t1_a } = await stored()
        expect(t1_a).toMatchObject({ html: '<p>Edited</p>', parent: 't3_post', firstSeen: NOW - DAY, readAt: NOW })
        expect((await archiveUsage()).comments).toBe(1)
    })

    it('keeps the newer words when an older read arrives late', async () => {
        await keepComments([comment('t1_a', { html: '<p>Edited</p>', seen: NOW })])
        await keepComments([comment('t1_a', { html: '<p>Words</p>', seen: NOW - DAY })])
        expect((await stored()).t1_a).toMatchObject({ html: '<p>Edited</p>', firstSeen: NOW - DAY, readAt: NOW })
    })

    it('takes a later read by an account deleted since like any other, its edit and its name "[deleted]"', async () => {
        await keepComments([comment('t1_a'), comment('t1_b', { author: '[deleted]', html: '<p>Still here</p>' })])
        await keepComments([comment('t1_a', { author: '[deleted]', html: '<p>Edited before</p>', seen: NOW })])
        const { t1_a, t1_b } = await stored()
        expect(t1_a).toMatchObject({ author: '[deleted]', html: '<p>Edited before</p>', readAt: NOW })
        expect(t1_b).toMatchObject({ author: '[deleted]', html: '<p>Still here</p>' })
    })

    it('keeps the score a page showed, an earlier one when a later read shows none, and the newer one of two', async () => {
        await keepComments([comment('t1_a', { score: 5 }), comment('t1_b')])
        await keepComments([comment('t1_a', { seen: NOW }), comment('t1_b', { score: 7, seen: NOW })])
        expect((await stored()).t1_a.score).toBe(5)
        expect((await stored()).t1_b.score).toBe(7)
        await keepComments([comment('t1_a', { score: 9, seen: NOW + 2 })])
        await keepComments([comment('t1_a', { score: 3, seen: NOW + 1 })])
        expect((await stored()).t1_a.score).toBe(9)
        expect(await stored()).not.toHaveProperty('t1_c')
        await keepComments([comment('t1_c')])
        expect((await stored()).t1_c).not.toHaveProperty('score')
    })

    it('never moves a comment to another post', async () => {
        await keepComments([comment('t1_a')])
        expect(await keepComments([comment('t1_a', { post: 't3_other', html: '<p>Forged</p>', seen: NOW })])).toBe(0)
        expect((await stored()).t1_a).toMatchObject({ post: 't3_post', html: '<p>Words</p>' })
    })

    it('shows a copy only under its own post, counting from then for its age and noting when', async () => {
        await keepComments([comment('t1_a')])
        expect(await showCopies('t3_other', ['t1_a'], NOW, 'thread')).toEqual([])
        const [shown] = await showCopies('t3_post', ['t1_a', 't1_missing'], NOW, 'thread')
        expect(shown).toMatchObject({ id: 't1_a', readAt: NOW - DAY, lastSeen: NOW, removedAt: NOW, how: 'thread' })
        // Found again, as by a check: when and how it was first found stay
        await showCopies('t3_post', ['t1_a'], NOW + DAY, 'check')
        expect((await stored()).t1_a).toMatchObject({ removedAt: NOW, how: 'thread', lastSeen: NOW + DAY })
        // Read live again after that: reinstated
        await keepComments([comment('t1_a', { seen: NOW + 2 * DAY })])
        expect((await stored()).t1_a).not.toHaveProperty('removedAt')
        expect((await stored()).t1_a).not.toHaveProperty('how')
    })

    it('drops copies only under their own post', async () => {
        await keepComments([comment('t1_a'), comment('t1_b')])
        expect(await dropCopies('t3_other', ['t1_a'])).toEqual([])
        // Once, though asked about twice
        expect(await dropCopies('t3_post', ['t1_a', 't1_a'])).toEqual(['t1_a'])
        expect(Object.keys(await stored())).toEqual(['t1_b'])
        expect((await archiveUsage()).comments).toBe(1)
        await dropCopies('t3_post', ['t1_b'])
        expect(await archiveUsage()).toEqual({ comments: 0, posts: 0, bytes: 0 })
    })

    it('keeps a copy known removed when its author deletes the comment afterwards, which the user counts a removal', async () => {
        await keepComments([comment('t1_a'), comment('t1_b', { parent: 't1_a' }), comment('t1_c')])
        await showCopies('t3_post', ['t1_a'], NOW, 'thread')
        // New reddit draws it "Comment deleted by user" (t1_n67nggh), asked
        // about beside a fresh deletion
        expect(await dropCopies('t3_post', ['t1_a', 't1_c'], NOW + DAY)).toEqual(['t1_c'])
        const { t1_a: kept } = await stored()
        expect(kept).toMatchObject({ author: 'someone', html: '<p>Words</p>', removedAt: NOW })
        expect(kept).not.toHaveProperty('deletedAt')
        expect((await archiveUsage()).comments).toBe(2)
        // Old reddit's "[removed]" is filled with it still
        expect(await showCopies('t3_post', ['t1_a'], NOW + 2 * DAY, 'thread')).toEqual([
            expect.objectContaining({ id: 't1_a', html: '<p>Words</p>', removedAt: NOW }),
        ])
    })

    it('keeps a bare record of a comment its author deleted while a copy under it holds it up, with nothing it said or who said it', async () => {
        await keepComments([
            comment('t1_a', { score: 7 }),
            comment('t1_b', { parent: 't1_a' }),
            comment('t1_c', { parent: 't1_b' }),
            comment('t1_d'),
            comment('t1_x'),
            comment('t1_y', { parent: 't1_x' }),
        ])
        expect(await dropCopies('t3_post', ['t1_a', 't1_d'], NOW)).toEqual(['t1_a', 't1_d'])
        const { t1_a: bare, ...rest } = await stored()
        expect(bare).toMatchObject({
            id: 't1_a',
            parent: 't3_post',
            created: NOW - 2 * DAY,
            score: 7,
            deletedAt: NOW,
            author: '',
            html: '',
        })
        expect(JSON.stringify(bare)).not.toMatch(/Words|someone/)
        // One with nothing under it goes, as before
        expect(Object.keys(rest)).toEqual(['t1_b', 't1_c', 't1_x', 't1_y'])
        expect((await archiveUsage()).comments).toBe(4)
        expect(await keptOfPost('t3_post')).toContainEqual({ id: 't1_a', parent: 't3_post', deleted: true })
        // No check reads it, no moderator's tombstone is filled with it, and
        // a thread's missing copies get it as their tombstone
        expect((await keptUnder('t3_post', ['t1_a', 't1_b'])).map(c => c.id)).toEqual(['t1_b'])
        await markChecked('t3_post', ['t1_a'], NOW)
        expect((await stored()).t1_a).not.toHaveProperty('checkedAt')
        expect(await showCopies('t3_post', ['t1_a'], NOW, 'thread')).toEqual([])
        const [shown] = await showCopies('t3_post', ['t1_a'], NOW + DAY)
        expect(shown).toMatchObject({ id: 't1_a', deletedAt: NOW, lastSeen: NOW + DAY })
        expect(shown).not.toHaveProperty('removedAt')
        // A tombstone, never counted as missing
        expect(shown).not.toHaveProperty('goneAt')
        // Dropped again, as Reddit's own tombstone shows: nothing more
        expect(await dropCopies('t3_post', ['t1_a'], NOW + DAY)).toEqual([])
        expect((await stored()).t1_a).toMatchObject({ deletedAt: NOW })
        // Dropped with all it holds up: a chain stays while one copy under it
        // does, and goes with the last
        expect(await dropCopies('t3_post', ['t1_b'], NOW)).toEqual(['t1_b'])
        expect((await stored()).t1_b).toMatchObject({ deletedAt: NOW })
        expect(await dropCopies('t3_post', ['t1_x', 't1_y'], NOW)).toEqual(['t1_x', 't1_y'])
        expect(Object.keys(await stored())).toEqual(['t1_a', 't1_b', 't1_c'])
        expect((await archiveUsage()).comments).toBe(1)
    })

    it("brings a bare record's comment back when it's read live after its deletion was found, not by an earlier read", async () => {
        await keepComments([comment('t1_a'), comment('t1_b', { parent: 't1_a' })])
        await dropCopies('t3_post', ['t1_a'], NOW)
        expect(await keepComments([comment('t1_a', { seen: NOW - 1000 })])).toBe(0)
        expect((await stored()).t1_a).toMatchObject({ deletedAt: NOW, html: '' })
        expect(await keepComments([comment('t1_a', { seen: NOW + 1000 })])).toBe(1)
        const back = (await stored()).t1_a
        expect(back).toMatchObject({ author: 'someone', html: '<p>Words</p>', readAt: NOW + 1000 })
        expect(back).not.toHaveProperty('deletedAt')
        expect((await archiveUsage()).comments).toBe(2)
    })

    it('prunes a bare record by its age, counted from when its deletion was found, never counting it', async () => {
        await keepComments([
            comment('t1_a', { seen: NOW - 40 * DAY }),
            comment('t1_b', { parent: 't1_a', seen: NOW - DAY }),
        ])
        await dropCopies('t3_post', ['t1_a'], NOW - 29 * DAY)
        expect(await pruneArchive(30, Infinity, NOW)).toEqual({ byAge: 0, bySize: 0, postsByAge: 0, postsBySize: 0 })
        expect(Object.keys(await stored())).toEqual(['t1_a', 't1_b'])
        expect(await pruneArchive(28, Infinity, NOW)).toEqual({ byAge: 0, bySize: 0, postsByAge: 0, postsBySize: 0 })
        expect(Object.keys(await stored())).toEqual(['t1_b'])
        expect((await archiveUsage()).comments).toBe(1)
    })

    it('prunes comments not seen for the days chosen, and threads left empty', async () => {
        await keepComments([
            comment('t1_old', { seen: NOW - 31 * DAY }),
            comment('t1_new', { seen: NOW - 29 * DAY }),
            comment('t1_gone', { post: 't3_other', seen: NOW - 40 * DAY }),
        ])
        expect(await pruneArchive(30, Infinity, NOW)).toEqual({ byAge: 2, bySize: 0, postsByAge: 0, postsBySize: 0 })
        expect(Object.keys(await stored())).toEqual(['t1_new'])
        expect((await archiveUsage()).comments).toBe(1)
        // Shown in place since then counts as seen
        await keepComments([comment('t1_shown', { seen: NOW - 20 * DAY })])
        await showCopies('t3_post', ['t1_shown'], NOW, 'thread')
        expect(await pruneArchive(7, Infinity, NOW)).toEqual({ byAge: 1, bySize: 0, postsByAge: 0, postsBySize: 0 })
        expect(Object.keys(await stored())).toEqual(['t1_shown'])
    })

    it('prunes the longest unvisited threads first, until the rest fit', async () => {
        await keepComments([comment('t1_a1', { post: 't3_a', seen: NOW - 3 * DAY })])
        await keepComments([comment('t1_b1', { post: 't3_b', seen: NOW - 2 * DAY })])
        await keepComments([
            comment('t1_c1', { post: 't3_c', seen: NOW - DAY }),
            comment('t1_c2', { post: 't3_c', seen: NOW - DAY }),
        ])
        const { bytes } = await archiveUsage()
        const each = bytes / 4
        expect(await pruneArchive(30, Math.ceil(bytes - each), NOW)).toEqual({ byAge: 0, bySize: 1, postsByAge: 0, postsBySize: 0 })
        expect(Object.keys(await stored()).sort()).toEqual(['t1_b1', 't1_c1', 't1_c2'])
        expect(await pruneArchive(30, Math.ceil(2.5 * each), NOW)).toEqual({ byAge: 0, bySize: 1, postsByAge: 0, postsBySize: 0 })
        expect(Object.keys(await stored()).sort()).toEqual(['t1_c1', 't1_c2'])
        expect((await archiveUsage()).comments).toBe(2)
    })

    it('counts the comments read or shown since a time, for the daily line', async () => {
        await keepComments([comment('t1_a', { seen: NOW - 2 * DAY }), comment('t1_b', { seen: NOW })])
        expect(await seenSince(NOW - DAY)).toBe(1)
    })

    it('clears both stores', async () => {
        await keepComments([comment('t1_a'), comment('t1_b', { post: 't3_other' })])
        await clearArchive()
        expect(await stored()).toEqual({})
        expect(await archiveUsage()).toEqual({ comments: 0, posts: 0, bytes: 0 })
    })
})

describe('a connection the browser closes under the store', () => {
    // Each connection the store opens, as the browser hands it over
    const connections = []
    beforeEach(() => {
        connections.length = 0
        const realOpen = indexedDB.open.bind(indexedDB)
        vi.spyOn(indexedDB, 'open').mockImplementation((...args) => {
            const r = realOpen(...args)
            r.addEventListener('success', () => connections.push(r.result))
            return r
        })
        closeArchiveStore()
    })
    afterEach(() => vi.restoreAllMocks())

    it('opens the database again, whether or not its close event came yet', async () => {
        await keepComments([comment('t1_a')])
        // Closed with no event yet, as Chrome closes it when its data is cleared
        connections.at(-1).close()
        expect((await archiveUsage()).comments).toBe(1)
        // Closed with its event
        connections.at(-1).close()
        connections.at(-1).onclose(new Event('close'))
        expect((await archiveUsage()).comments).toBe(1)
        expect(connections).toHaveLength(3)
    })
})

describe("what a thread's page and a clicked check read (Phase 2)", () => {
    it("lists a post's kept comments with their parents, and only that post's", async () => {
        await keepComments([
            comment('t1_a'),
            comment('t1_b', { parent: 't1_a' }),
            comment('t1_c', { post: 't3_other', parent: 't3_other' }),
        ])
        expect(await keptOfPost('t3_post')).toEqual([
            { id: 't1_a', parent: 't3_post' },
            { id: 't1_b', parent: 't1_a' },
        ])
        expect((await keptUnder('t3_post', ['t1_a', 't1_c'])).map(c => c.id)).toEqual(['t1_a'])
    })

    it('marks a check that came back unknown, under its own post only, until the comment is read live again', async () => {
        await keepComments([comment('t1_a'), comment('t1_c', { post: 't3_other', parent: 't3_other' })])
        await markChecked('t3_post', ['t1_a', 't1_c'], NOW)
        expect(await keptOfPost('t3_post')).toEqual([{ id: 't1_a', parent: 't3_post', checkedAt: NOW }])
        expect(await keptOfPost('t3_other')).toEqual([{ id: 't1_c', parent: 't3_other' }])
        await keepComments([comment('t1_a', { seen: NOW + 1000 })])
        expect(await keptOfPost('t3_post')).toEqual([{ id: 't1_a', parent: 't3_post' }])
    })
})

// Version 1, as 0.0.6.0 made it, with records of its own: the comments store
// by id with its post and lastSeen indexes, and the threads store by post with
// its lastVisit index
const makeVersion1 = async (comments, threadRecords) => {
    const db = await new Promise((resolve, reject) => {
        const r = indexedDB.open('personal-archive', 1)
        r.onupgradeneeded = () => {
            const store = r.result.createObjectStore('comments', { keyPath: 'id' })
            store.createIndex('post', 'post')
            store.createIndex('lastSeen', 'lastSeen')
            r.result.createObjectStore('threads', { keyPath: 'post' }).createIndex('lastVisit', 'lastVisit')
        }
        r.onsuccess = () => resolve(r.result)
        r.onerror = () => reject(r.error)
    })
    await new Promise((resolve, reject) => {
        const tx = db.transaction(['comments', 'threads'], 'readwrite')
        comments.forEach(record => tx.objectStore('comments').put(record))
        threadRecords.forEach(record => tx.objectStore('threads').put(record))
        tx.oncomplete = resolve
        tx.onerror = () => reject(tx.error)
    })
    db.close()
}
const record = (id, changes = {}) => ({
    id,
    post: 't3_post',
    parent: 't3_post',
    subreddit: 'pics',
    author: 'someone',
    created: NOW - 3 * DAY,
    html: '<p>Words</p>',
    firstSeen: NOW - 2 * DAY,
    readAt: NOW - 2 * DAY,
    lastSeen: NOW - 2 * DAY,
    bytes: 200,
    ...changes,
})
const indexesOf = async () => {
    const db = await new Promise((resolve, reject) => {
        const r = indexedDB.open('personal-archive')
        r.onsuccess = () => resolve(r.result)
        r.onerror = () => reject(r.error)
    })
    const tx = db.transaction(['comments', 'threads', 'posts'])
    const found = {
        version: db.version,
        stores: Array.from(db.objectStoreNames).sort(),
        comments: Array.from(tx.objectStore('comments').indexNames).sort(),
        threads: Array.from(tx.objectStore('threads').indexNames).sort(),
        posts: Array.from(tx.objectStore('posts').indexNames).sort(),
    }
    db.close()
    return found
}
const VERSION_2 = {
    version: 2,
    stores: ['comments', 'posts', 'stretches', 'threads', 'totals'],
    comments: ['authorCreated', 'communityCreated', 'goneAt', 'lastSeen', 'post', 'removedAt'],
    threads: ['lastVisit'],
    posts: ['authorCreated', 'communityCreated', 'goneAt', 'lastSeen', 'removedAt'],
}

describe('version 2 of the store (the removals page)', () => {
    afterEach(() => closeArchiveStore())

    it('opens 0.0.6.0’s database with its records kept, each given its community, its new indexes built from them', async () => {
        const comments = [
            record('t1_a', { removedAt: NOW - DAY, checkedAt: NOW - DAY }),
            record('t1_b', { parent: 't1_a', score: 3 }),
            record('t1_d', { author: '', html: '', deletedAt: NOW - DAY }),
            record('t1_c', {
                post: 't3_other',
                parent: 't3_other',
                subreddit: 'AskHistorians',
                author: 'Some_One',
                removedAt: NOW - 2 * DAY,
            }),
        ]
        const threadRecords = [
            { post: 't3_post', subreddit: 'pics', lastVisit: NOW - DAY, count: 2, bytes: 400 },
            { post: 't3_other', subreddit: 'AskHistorians', lastVisit: NOW - 2 * DAY, count: 1, bytes: 200 },
        ]
        await makeVersion1(comments, threadRecords)
        // The store's first open upgrades it
        expect(await archiveUsage()).toEqual({ comments: 3, posts: 0, bytes: 600 })
        closeArchiveStore()
        expect(await indexesOf()).toEqual(VERSION_2)
        // Each record's community is its subreddit lowercased, its author's key
        // its author lowercased, if it has one (Step 4), and nothing else changes
        expect(await stored()).toEqual(
            Object.fromEntries(
                comments.map(c => [
                    c.id,
                    {
                        ...c,
                        community: c.subreddit.toLowerCase(),
                        ...(c.author && { authorKey: c.author.toLowerCase() }),
                    },
                ]),
            ),
        )
        expect((await stored()).t1_c.authorKey).toBe('some_one')
        expect(await stored()).not.toHaveProperty('t1_d.authorKey')
        expect(await threads()).toEqual(Object.fromEntries(threadRecords.map(t => [t.post, t])))
        expect(await stored('stretches', 'community')).toEqual({})
        // Found by the new index under its community, whatever the case it was read in
        expect((await keptInCommunity('askhistorians', ['t1_c', 't1_a'])).map(c => c.id)).toEqual(['t1_c'])
        // The removals found before version 2: no how, and found by the new index
        const { communities, copies } = await keptRemovals('', 0, 50)
        expect(communities).toEqual([
            { name: 'pics', removed: 1, unconfirmed: 0 },
            { name: 'AskHistorians', removed: 1, unconfirmed: 0 },
        ])
        expect(copies.map(c => c.id)).toEqual(['t1_a', 't1_c'])
        expect(copies[0]).not.toHaveProperty('how')
    })

    it('makes a new database whole, and upgrades nothing twice', async () => {
        await keepComments([comment('t1_a', { subreddit: 'Pics' })])
        closeArchiveStore()
        expect(await indexesOf()).toEqual(VERSION_2)
        expect(Object.keys(await stored())).toEqual(['t1_a'])
        expect((await stored()).t1_a.community).toBe('pics')
    })

    it('upgrades a large store quickly enough', async () => {
        const many = Array.from({ length: 5000 }, (_, i) =>
            record(`t1_n${i.toString(36)}`, {
                post: `t3_p${(i % 250).toString(36)}`,
                ...(i % 10 === 0 && { removedAt: NOW - i }),
            }),
        )
        await makeVersion1(many, [])
        const started = performance.now()
        await archiveUsage()
        const took = performance.now() - started
        // fake-indexeddb is far slower than a browser's; the e2e test times Chromium's
        expect(took).toBeLessThan(15000)
        expect((await keptRemovals('', 0, 50)).total).toBe(500)
    })
})

describe('the removals page’s read', () => {
    afterEach(() => closeArchiveStore())

    const found = async (post, ids, at, how = 'thread') => showCopies(post, ids, at, how)

    it('lists removals newest found first, by community in any case, a page at a time, with their titles', async () => {
        const ask = Array.from({ length: 60 }, (_, i) =>
            comment(`t1_q${i.toString(36)}`, {
                post: 't3_ask',
                parent: 't3_ask',
                subreddit: i % 2 ? 'AskHistorians' : 'askhistorians',
            }),
        )
        await keepComments(ask, new Map([['t3_ask', 'Why did the Romans build roads?']]))
        await keepComments([comment('t1_p1'), comment('t1_p2'), comment('t1_live')])
        for (const [i, c] of ask.entries()) await found('t3_ask', [c.id], NOW + i * 1000)
        await found('t3_post', ['t1_p1'], NOW - DAY)
        await found('t3_post', ['t1_p2'], NOW + DAY, 'check')
        const all = await keptRemovals('', 0, 50)
        // pics has the newest removal; the name a community shows by is its newest record's
        expect(all.communities).toEqual([
            { name: 'pics', removed: 2, unconfirmed: 0 },
            { name: 'AskHistorians', removed: 60, unconfirmed: 0 },
        ])
        expect(all.total).toBe(62)
        expect(all.copies).toHaveLength(50)
        expect(all.copies[0]).toMatchObject({ id: 't1_p2', how: 'check', removedAt: NOW + DAY })
        expect(all.copies[0]).not.toHaveProperty('title')
        expect(all.copies[1]).toMatchObject({
            id: 't1_q1n',
            post: 't3_ask',
            subreddit: 'AskHistorians',
            author: 'someone',
            html: '<p>Words</p>',
            readAt: NOW - DAY,
            how: 'thread',
            title: 'Why did the Romans build roads?',
        })
        const one = await keptRemovals('ASKHISTORIANS', 0, 50)
        expect(one.total).toBe(60)
        expect(one.copies.map(c => c.id)).toEqual(
            ask
                .slice(10)
                .reverse()
                .map(c => c.id),
        )
        const rest = await keptRemovals('askHistorians', 50, 50)
        expect(rest.copies.map(c => c.id)).toEqual(
            ask
                .slice(0, 10)
                .reverse()
                .map(c => c.id),
        )
        expect((await keptRemovals('pics', 0, 50)).copies.map(c => c.id)).toEqual(['t1_p2', 't1_p1'])
        expect(await keptRemovals('nowhere', 0, 50)).toMatchObject({ copies: [], total: 0 })
    })

    // Step 3: posts with the comments, newest found first, a post with its own
    // title and link; one under Reddit's banner alone grey, held (12-09)
    it('lists removed posts with the comments, newest found first, and one under Reddit’s banner alone as held', async () => {
        const post = (id, changes = {}) => ({
            id,
            subreddit: 'pics',
            author: 'op',
            created: NOW - 2 * DAY,
            title: `Title of ${id}`,
            html: '<p>Post words</p>',
            seen: NOW - DAY,
            ...changes,
        })
        await keepComments([comment('t1_a'), comment('t1_b', { subreddit: 'news', post: 't3_n', parent: 't3_n' })])
        await keepPosts(
            [
                post('t3_p', { link: 'https://example.com/story', score: 7 }),
                post('t3_q', { subreddit: 'News' }),
                post('t3_held'),
                post('t3_live'),
                post('t3_kept'),
            ],
            'thread',
        )
        await found('t3_post', ['t1_a'], NOW - 2000)
        await found('t3_n', ['t1_b'], NOW - 4000)
        await showPost('t3_p', true, NOW - 1000)
        await recordPostChecks('news', { t3_q: 'removed' }, NOW - 3000)
        await showPost('t3_held', false, NOW)
        // Under the banner, then found live by a check
        await showPost('t3_live', false, NOW)
        await recordPostChecks('pics', { t3_live: 'live' }, NOW + 1000)
        const all = await keptRemovals('', 0, 50)
        // news shows by its newest record's name, a post's
        expect(all.communities).toEqual([
            { name: 'pics', removed: 2, unconfirmed: 1 },
            { name: 'News', removed: 2, unconfirmed: 0 },
        ])
        expect(all.total).toBe(5)
        expect(all.copies.map(c => c.id)).toEqual(['t3_held', 't3_p', 't1_a', 't3_q', 't1_b'])
        expect(all.copies[0]).toEqual({
            id: 't3_held',
            post: 't3_held',
            subreddit: 'pics',
            author: 'op',
            created: NOW - 2 * DAY,
            html: '<p>Post words</p>',
            readAt: NOW - DAY,
            goneAt: NOW,
            held: true,
            title: 'Title of t3_held',
        })
        expect(all.copies[1]).toEqual({
            id: 't3_p',
            post: 't3_p',
            subreddit: 'pics',
            author: 'op',
            created: NOW - 2 * DAY,
            score: 7,
            html: '<p>Post words</p>',
            readAt: NOW - DAY,
            removedAt: NOW - 1000,
            how: 'thread',
            title: 'Title of t3_p',
            link: 'https://example.com/story',
        })
        expect(all.copies[3]).toMatchObject({ id: 't3_q', post: 't3_q', how: 'check', title: 'Title of t3_q' })
        expect(all.copies[3]).not.toHaveProperty('link')
        // A page at a time across both kinds, and one community's alone
        expect((await keptRemovals('', 2, 2)).copies.map(c => c.id)).toEqual(['t1_a', 't3_q'])
        expect(await keptRemovals('NEWS', 0, 50)).toMatchObject({ total: 2 })
        expect((await keptRemovals('NEWS', 0, 50)).copies.map(c => c.id)).toEqual(['t3_q', 't1_b'])
    })

    // The user, 12-09: a removal can't be told from its author's deletion
    // before a check, and the rule that left these out "is inconsistent"
    it('lists comments missing and not known why, grey among the removals by when each was found, and counts them', async () => {
        await keepComments([
            comment('t1_a'),
            comment('t1_b'),
            comment('t1_c'),
            comment('t1_d', { subreddit: 'news', post: 't3_n', parent: 't3_n' }),
        ])
        await showCopies('t3_post', ['t1_a', 't1_b'], NOW)
        await showCopies('t3_n', ['t1_d'], NOW + 1000)
        await found('t3_post', ['t1_c'], NOW - DAY)
        const all = await keptRemovals('', 0, 50)
        expect(all.communities).toEqual([
            { name: 'pics', removed: 1, unconfirmed: 2 },
            { name: 'news', removed: 0, unconfirmed: 1 },
        ])
        expect(all.total).toBe(4)
        expect(all.copies.map(c => c.id)).toEqual(['t1_d', 't1_b', 't1_a', 't1_c'])
        expect(all.copies[0]).toEqual({
            id: 't1_d',
            post: 't3_n',
            subreddit: 'news',
            author: 'someone',
            created: NOW - 2 * DAY,
            html: '<p>Words</p>',
            readAt: NOW - DAY,
            goneAt: NOW + 1000,
        })
        expect(all.copies[3]).toMatchObject({ id: 't1_c', removedAt: NOW - DAY, how: 'thread' })
        expect(all.copies[3]).not.toHaveProperty('goneAt')
        // One community's, and one person's, with their removals
        expect((await keptRemovals('PICS', 0, 50)).copies.map(c => c.id)).toEqual(['t1_b', 't1_a', 't1_c'])
        expect((await keptRemovals('', 0, 50, 'Someone')).total).toBe(4)
        // A check that couldn't tell says so, and is no removal
        await markChecked('t3_post', ['t1_a'], NOW + DAY)
        expect((await keptRemovals('pics', 0, 50)).copies[1]).toMatchObject({
            id: 't1_a',
            goneAt: NOW,
            checkedAt: NOW + DAY,
        })
        expect((await keptRemovals('pics', 0, 50)).copies[1]).not.toHaveProperty('removedAt')
        // Found live, or removed, it's grey no more
        await markLive('t3_post', ['t1_b'], NOW + DAY)
        await found('t3_n', ['t1_d'], NOW + 2 * DAY, 'check')
        const after = await keptRemovals('', 0, 50)
        expect(after.copies.map(c => c.id)).toEqual(['t1_d', 't1_a', 't1_c'])
        expect(after.copies[0]).toMatchObject({ removedAt: NOW + 2 * DAY, how: 'check' })
        expect(after.copies[0]).not.toHaveProperty('goneAt')
        expect(after.communities).toEqual([
            { name: 'news', removed: 1, unconfirmed: 0 },
            { name: 'pics', removed: 1, unconfirmed: 1 },
        ])
    })

    // Step 4: what the person never read shows only once known removed
    it('lists no grey copy kept only while watching, under its person or anywhere', async () => {
        await keepComments([comment('t1_w')], new Map(), 'watch')
        await keepPosts(
            [
                {
                    id: 't3_w',
                    subreddit: 'pics',
                    author: 'someone',
                    created: NOW - 2 * DAY,
                    title: 'A title',
                    html: '<p>Text</p>',
                    seen: NOW - DAY,
                },
            ],
            'watch',
        )
        // A watched person's listing's word for a post under the banner alone
        await showPost('t3_w', false, NOW, 'listing')
        expect((await stored('posts')).t3_w).toMatchObject({ goneAt: NOW })
        expect(await keptRemovals('', 0, 50)).toEqual({ communities: [], copies: [], total: 0 })
        expect(await keptRemovals('', 0, 50, 'someone')).toEqual({ communities: [], copies: [], total: 0 })
        expect(await removalsSince(0)).toBe(0)
        expect(await listedGoneCopy('t3_w')).toBeUndefined()
    })

    it('finds a grey copy by its id for its check, and no copy that isn’t one', async () => {
        await keepComments([
            comment('t1_gone'),
            comment('t1_removed'),
            comment('t1_live'),
            comment('t1_listed'),
            comment('t1_bare'),
            comment('t1_under', { parent: 't1_bare' }),
        ])
        await keepPosts(
            [
                {
                    id: 't3_gone',
                    subreddit: 'pics',
                    author: 'op',
                    created: NOW - 2 * DAY,
                    title: 'A title',
                    html: '',
                    seen: NOW - DAY,
                },
            ],
            'new',
        )
        await showCopies('t3_post', ['t1_gone', 't1_live', 't1_bare'], NOW)
        await found('t3_post', ['t1_removed'], NOW)
        await markLive('t3_post', ['t1_live'], NOW + 1000)
        await dropCopies('t3_post', ['t1_bare'], NOW + 1000)
        await showListedPosts('pics', ['t3_gone'], NOW)
        expect(await listedGoneCopy('t1_gone')).toMatchObject({ id: 't1_gone', post: 't3_post', goneAt: NOW })
        expect(await listedGoneCopy('t3_gone')).toMatchObject({ id: 't3_gone', subreddit: 'pics', goneAt: NOW })
        for (const id of ['t1_removed', 't1_live', 't1_listed', 't1_bare', 't1_nothing', 't3_nothing']) {
            expect(await listedGoneCopy(id)).toBeUndefined()
        }
    })

    // The popup's row: what the removals page shows that's new since it last
    // showed it
    it('counts the removals and the grey copies found after a time, each once', async () => {
        await keepComments([
            comment('t1_a'),
            comment('t1_b'),
            comment('t1_c'),
            comment('t1_d', { parent: 't1_c' }),
            comment('t1_e'),
        ])
        await showCopies('t3_post', ['t1_a'], NOW - DAY)
        await showCopies('t3_post', ['t1_b', 't1_c'], NOW)
        await found('t3_post', ['t1_e'], NOW)
        expect(await removalsSince(NOW - 2 * DAY)).toBe(4)
        expect(await removalsSince(NOW - 1000)).toBe(3)
        expect(await removalsSince(NOW)).toBe(0)
        // Found removed later: news again, counted once
        await found('t3_post', ['t1_a'], NOW + DAY, 'check')
        expect(await removalsSince(NOW - 1000)).toBe(4)
        expect(await removalsSince(NOW + 1000)).toBe(1)
        // Found live, or deleted by its author, which leaves a bare record
        // while a reply's copy holds it up: gone from the count
        await markLive('t3_post', ['t1_b'], NOW + DAY)
        await dropCopies('t3_post', ['t1_c'], NOW + DAY)
        expect((await stored()).t1_c).toMatchObject({ deletedAt: NOW + DAY })
        expect(await removalsSince(NOW - 1000)).toBe(2)
    })

    it('notes when a copy went missing, until a live read, a removal or a check’s live answer', async () => {
        await keepComments([comment('t1_a'), comment('t1_b'), comment('t1_c'), comment('t1_d')])
        await showCopies('t3_post', ['t1_a', 't1_b', 't1_c', 't1_d'], NOW)
        expect((await stored()).t1_a).toMatchObject({ goneAt: NOW })
        // Shown again: when it first went
        await showCopies('t3_post', ['t1_a'], NOW + DAY)
        expect((await stored()).t1_a).toMatchObject({ goneAt: NOW, lastSeen: NOW + DAY })
        // A read from before then leaves it; a later one clears it
        await keepComments([comment('t1_a', { seen: NOW - 1000 })])
        expect((await stored()).t1_a).toMatchObject({ goneAt: NOW })
        await keepComments([comment('t1_a', { seen: NOW + 2 * DAY })])
        expect((await stored()).t1_a).not.toHaveProperty('goneAt')
        await found('t3_post', ['t1_b'], NOW + DAY)
        expect((await stored()).t1_b).not.toHaveProperty('goneAt')
        await markLive('t3_post', ['t1_c'], NOW + DAY)
        expect((await stored()).t1_c).not.toHaveProperty('goneAt')
        // A check's unknown answer leaves it
        await markChecked('t3_post', ['t1_d'], NOW + DAY)
        expect((await stored()).t1_d).toMatchObject({ goneAt: NOW, checkedAt: NOW + DAY })
    })

    it('keeps a removal the days chosen from when it was found, read long before', async () => {
        await keepComments([comment('t1_a', { seen: NOW - 20 * DAY }), comment('t1_b', { seen: NOW - 20 * DAY })])
        await found('t3_post', ['t1_a'], NOW - DAY)
        expect(await pruneArchive(7, Infinity, NOW)).toEqual({ byAge: 1, bySize: 0, postsByAge: 0, postsBySize: 0 })
        expect((await keptRemovals('', 0, 50)).copies.map(c => c.id)).toEqual(['t1_a'])
        expect(await pruneArchive(7, Infinity, NOW + 7 * DAY)).toEqual({ byAge: 1, bySize: 0, postsByAge: 0, postsBySize: 0 })
        expect(await keptRemovals('', 0, 50)).toEqual({ communities: [], copies: [], total: 0 })
    })

    it('carries how a removal was found through a read from before it, never a later one', async () => {
        await keepComments([comment('t1_a')])
        await found('t3_post', ['t1_a'], NOW, 'check')
        await keepComments([comment('t1_a', { seen: NOW - 1000, html: '<p>Earlier</p>' })])
        expect((await stored()).t1_a).toMatchObject({ removedAt: NOW, how: 'check' })
        await keepComments([comment('t1_a', { seen: NOW + 1000 })])
        expect((await stored()).t1_a).not.toHaveProperty('how')
        expect((await keptRemovals('', 0, 50)).total).toBe(0)
    })

    it('lists no bare record, though one is never a removal', async () => {
        await keepComments([comment('t1_a'), comment('t1_b', { parent: 't1_a' })])
        await dropCopies('t3_post', ['t1_a'], NOW)
        await showCopies('t3_post', ['t1_a'], NOW + 1000)
        expect(await keptRemovals('', 0, 50)).toEqual({ communities: [], copies: [], total: 0 })
    })
})

describe('Reddit’s own removals in the store', () => {
    afterEach(() => closeArchiveStore())

    it('sets byReddit with a removal Reddit’s mark showed, clears it when a moderator’s shows, and keeps it where a read names neither', async () => {
        await keepComments([comment('t1_a'), comment('t1_b'), comment('t1_c')])
        const marks = new Map([
            ['t1_a', true],
            ['t1_b', false],
        ])
        await showCopies('t3_post', ['t1_a', 't1_b'], NOW, 'thread', marks)
        expect((await stored()).t1_a).toMatchObject({ removedAt: NOW, how: 'thread', byReddit: true })
        expect((await stored()).t1_b).not.toHaveProperty('byReddit')
        // A removal shown again with nothing said of whose keeps it
        await showCopies('t3_post', ['t1_a'], NOW + 1000, 'check')
        expect((await stored()).t1_a).toMatchObject({ removedAt: NOW, how: 'thread', byReddit: true })
        // A moderator's removal seen later clears it
        await showCopies('t3_post', ['t1_a'], NOW + 2000, 'thread', new Map([['t1_a', false]]))
        expect((await stored()).t1_a).not.toHaveProperty('byReddit')
        // Shown missing, before anything says why, it's never set
        await showCopies('t3_post', ['t1_c'], NOW, undefined, new Map([['t1_c', true]]))
        expect((await stored()).t1_c).not.toHaveProperty('byReddit')
    })

    it('carries byReddit with its removal through a read from before it, and drops both on a later live read or a check’s live answer', async () => {
        await keepComments([comment('t1_a'), comment('t1_b')])
        const marks = new Map([
            ['t1_a', true],
            ['t1_b', true],
        ])
        await showCopies('t3_post', ['t1_a', 't1_b'], NOW, 'thread', marks)
        await keepComments([comment('t1_a', { seen: NOW - 1000, html: '<p>Earlier</p>' })])
        expect((await stored()).t1_a).toMatchObject({ removedAt: NOW, byReddit: true })
        expect(await keptOfPost('t3_post')).toEqual([
            { id: 't1_a', parent: 't3_post', removedAt: NOW, byReddit: true },
            { id: 't1_b', parent: 't3_post', removedAt: NOW, byReddit: true },
        ])
        await keepComments([comment('t1_a', { seen: NOW + 1000 })])
        expect((await stored()).t1_a).not.toHaveProperty('byReddit')
        await markLive('t3_post', ['t1_b'], NOW + 1000)
        expect((await stored()).t1_b).not.toHaveProperty('byReddit')
        expect(await keptOfPost('t3_post')).toEqual([
            { id: 't1_a', parent: 't3_post' },
            { id: 't1_b', parent: 't3_post', liveAt: NOW + 1000 },
        ])
    })

    it('lists Reddit’s removals for the removals page with byReddit, counted with the moderators’', async () => {
        await keepComments([comment('t1_a'), comment('t1_b')])
        await showCopies('t3_post', ['t1_a'], NOW, 'thread', new Map([['t1_a', true]]))
        await showCopies('t3_post', ['t1_b'], NOW + 1000, 'check')
        const { communities, copies } = await keptRemovals('', 0, 50)
        expect(communities).toEqual([{ name: 'pics', removed: 2, unconfirmed: 0 }])
        expect(copies.map(c => [c.id, c.how, c.byReddit])).toEqual([
            ['t1_b', 'check', undefined],
            ['t1_a', 'thread', true],
        ])
    })
})

describe('a thread’s title', () => {
    afterEach(() => closeArchiveStore())

    it('is kept with its comments, never replaced, and stays through every change to its thread', async () => {
        await keepComments(
            [comment('t1_a'), comment('t1_b', { parent: 't1_a' })],
            new Map([['t3_post', 'The first title']]),
        )
        expect((await threads()).t3_post).toMatchObject({ title: 'The first title', count: 2 })
        await keepComments([comment('t1_c')], new Map([['t3_post', 'Another']]))
        expect((await threads()).t3_post).toMatchObject({ title: 'The first title', count: 3 })
        await showCopies('t3_post', ['t1_c'], NOW, 'thread')
        await dropCopies('t3_post', ['t1_a'], NOW)
        await pruneArchive(30, Infinity, NOW)
        expect((await threads()).t3_post).toMatchObject({ title: 'The first title' })
    })

    it('is kept for a thread with comments kept already, and for none without', async () => {
        await keepComments([comment('t1_a')])
        await keepComments(
            [],
            new Map([
                ['t3_post', 'Late title'],
                ['t3_nothing', 'Nothing kept'],
            ]),
        )
        expect(await threads()).toEqual({
            t3_post: expect.objectContaining({ title: 'Late title', count: 1 }),
        })
    })
})

describe('forgetting copies (the removals page)', () => {
    afterEach(() => closeArchiveStore())

    it('deletes a copy outright, leaving no bare record over the copies under it, unlike its author’s deletion', async () => {
        await keepComments([comment('t1_a'), comment('t1_b', { parent: 't1_a' }), comment('t1_c')])
        await showCopies('t3_post', ['t1_a', 't1_b'], NOW, 'thread')
        expect(await forgetCopies({ ids: ['t1_a', 't1_a', 't1_nothing'] })).toEqual(['t1_a'])
        expect(Object.keys(await stored())).toEqual(['t1_b', 't1_c'])
        expect((await archiveUsage()).comments).toBe(2)
        expect(await keptOfPost('t3_post')).not.toContainEqual(expect.objectContaining({ id: 't1_a' }))
        expect((await keptRemovals('', 0, 50)).copies.map(c => c.id)).toEqual(['t1_b'])
    })

    it('deletes a bare record asked for, which was never counted', async () => {
        await keepComments([comment('t1_a'), comment('t1_b', { parent: 't1_a' })])
        await dropCopies('t3_post', ['t1_a'], NOW)
        expect(await forgetCopies({ ids: ['t1_a'] })).toEqual(['t1_a'])
        expect((await archiveUsage()).comments).toBe(1)
    })

    it('deletes every comment kept from a community, named in any case, removed or not, and its threads', async () => {
        await keepComments(
            [
                comment('t1_a', { subreddit: 'AskHistorians', post: 't3_x', parent: 't3_x' }),
                comment('t1_b', { subreddit: 'AskHistorians', post: 't3_x', parent: 't1_a' }),
                comment('t1_c', { subreddit: 'askhistorians', post: 't3_y', parent: 't3_y' }),
                comment('t1_p'),
            ],
            new Map([['t3_x', 'A question']]),
        )
        await showCopies('t3_x', ['t1_a'], NOW, 'thread')
        await dropCopies('t3_x', ['t1_a'], NOW)
        expect((await forgetCopies({ community: 'ASKHISTORIANS' })).sort()).toEqual(['t1_a', 't1_b', 't1_c'])
        expect(Object.keys(await stored())).toEqual(['t1_p'])
        expect(Object.keys(await threads())).toEqual(['t3_post'])
        expect(await archiveUsage()).toMatchObject({ comments: 1 })
        expect(await forgetCopies({ community: 'nowhere' })).toEqual([])
    })

    it('deletes a removal listed under the community though its thread names it otherwise', async () => {
        // The thread's record names the community of its latest save
        await keepComments([comment('t1_b', { subreddit: 'Wanted', post: 't3_x', parent: 't3_x' })])
        await keepComments([comment('t1_a', { subreddit: 'a:t5_k1hhx', post: 't3_x', parent: 't3_x' })])
        expect((await threads()).t3_x).toMatchObject({ subreddit: 'a:t5_k1hhx', count: 2 })
        await showCopies('t3_x', ['t1_b'], NOW, 'thread')
        expect(await forgetCopies({ community: 'wanted' })).toEqual(['t1_b'])
        expect(Object.keys(await stored())).toEqual(['t1_a'])
        expect((await threads()).t3_x).toMatchObject({ count: 1 })
    })

    // As a watch pauses (archive-watch.ts pause; W1 of review-0601, the
    // user's pick, 12-08): what removedOf counts stays. A bare record names no
    // one, so it isn't theirs.
    it('deletes all of a person’s but their known removals, one gone missing included', async () => {
        await keepComments([
            comment('t1_live'),
            comment('t1_removed'),
            comment('t1_gone'),
            comment('t1_bare'),
            comment('t1_under', { parent: 't1_bare', author: 'other' }),
            comment('t1_other', { author: 'other' }),
        ])
        await showCopies('t3_post', ['t1_removed'], NOW, 'thread')
        await showCopies('t3_post', ['t1_gone'], NOW)
        await dropCopies('t3_post', ['t1_bare'], NOW)
        const post = id => ({ id, subreddit: 'pics', author: 'someone', created: NOW - DAY, title: 'A title', seen: NOW })
        await keepPosts([post('t3_live'), post('t3_removed')], 'thread')
        await showPost('t3_removed', true, NOW)
        expect((await forgetCopies({ author: 'SomeOne', removalsStay: true })).sort()).toEqual([
            't1_gone',
            't1_live',
            't3_live',
        ])
        expect(Object.keys(await stored()).sort()).toEqual(['t1_bare', 't1_other', 't1_removed', 't1_under'])
        expect(Object.keys(await stored('posts'))).toEqual(['t3_removed'])
        expect(await archiveUsage()).toMatchObject({ comments: 3, posts: 1 })
        expect(await removedOf(['someone'])).toEqual(new Map([['someone', 2]]))
    })
})

describe('a check that finds a comment live (K1)', () => {
    afterEach(() => closeArchiveStore())

    it('notes when, clears what checks and showings found, and holds until it’s read live', async () => {
        await keepComments([
            comment('t1_a'),
            comment('t1_b'),
            comment('t1_c', { post: 't3_other', parent: 't3_other' }),
        ])
        await showCopies('t3_post', ['t1_a'], NOW)
        await markChecked('t3_post', ['t1_a'], NOW)
        await markLive('t3_post', ['t1_a', 't1_c'], NOW + 1000)
        const { t1_a: live, t1_c: elsewhere } = await stored()
        expect(live).toMatchObject({ liveAt: NOW + 1000 })
        expect(live).not.toHaveProperty('checkedAt')
        expect(live).not.toHaveProperty('goneAt')
        expect(elsewhere).not.toHaveProperty('liveAt')
        expect(await keptOfPost('t3_post')).toEqual([
            { id: 't1_a', parent: 't3_post', liveAt: NOW + 1000 },
            { id: 't1_b', parent: 't3_post' },
        ])
        // Its absence isn't shown again, nor counted as missing
        expect(await showCopies('t3_post', ['t1_a'], NOW + DAY)).toEqual([])
        expect((await stored()).t1_a).not.toHaveProperty('goneAt')
        // A read from before the check leaves it; one after clears it
        await keepComments([comment('t1_a', { seen: NOW })])
        expect((await stored()).t1_a).toMatchObject({ liveAt: NOW + 1000 })
        await keepComments([comment('t1_a', { seen: NOW + 2000 })])
        expect((await stored()).t1_a).not.toHaveProperty('liveAt')
    })

    it('gives way to a removal found later, which clears it', async () => {
        await keepComments([comment('t1_a')])
        await markLive('t3_post', ['t1_a'], NOW)
        expect(await showCopies('t3_post', ['t1_a'], NOW + DAY, 'thread')).toEqual([
            expect.objectContaining({ id: 't1_a', removedAt: NOW + DAY }),
        ])
        expect((await stored()).t1_a).not.toHaveProperty('liveAt')
        expect((await keptRemovals('', 0, 50)).total).toBe(1)
    })

    it('ends a removal found before, as a live read does, when its person asks and the comment is live again', async () => {
        await keepComments([comment('t1_a')])
        await showCopies('t3_post', ['t1_a'], NOW, 'thread')
        await markLive('t3_post', ['t1_a'], NOW + DAY)
        const { t1_a: kept } = await stored()
        expect(kept).toMatchObject({ liveAt: NOW + DAY })
        expect(kept).not.toHaveProperty('removedAt')
        expect(kept).not.toHaveProperty('how')
        expect((await keptRemovals('', 0, 50)).total).toBe(0)
    })

    it('leaves a bare record alone', async () => {
        await keepComments([comment('t1_a'), comment('t1_b', { parent: 't1_a' })])
        await dropCopies('t3_post', ['t1_a'], NOW)
        await markLive('t3_post', ['t1_a'], NOW + 1000)
        expect((await stored()).t1_a).not.toHaveProperty('liveAt')
    })
})

// Step 4's "Watched people": a copy kept only while watching its author, which
// the person never read, is drawn only once known removed. The background
// holds the same line as the pages (Review 31, findings 118 and 120).
describe('copies kept only while watching, held apart where their items are missing', () => {
    const post = (id, changes = {}) => ({
        id,
        subreddit: 'pics',
        author: 'someone',
        created: NOW - 2 * DAY,
        title: 'A title',
        html: '<p>Text</p>',
        seen: NOW - DAY,
        ...changes,
    })
    const keepBoth = async () => {
        await keepComments([comment('t1_read')])
        await keepComments([comment('t1_w')], new Map(), 'watch')
        await keepPosts([post('t3_read')], 'new')
        await keepPosts([post('t3_w')], 'watch')
    }

    it('names them to each page, as kept only while watching', async () => {
        await keepBoth()
        expect(await keptOfPost('t3_post')).toEqual([
            { id: 't1_read', parent: 't3_post' },
            { id: 't1_w', parent: 't3_post', profileOnly: 'watch' },
        ])
        const listed = [
            { id: 't1_zzz', created: NOW - DAY },
            { id: 't1_000', created: NOW - 3 * DAY },
        ]
        expect((await listingGaps('pics', listed, NOW, false, NOW)).gaps).toEqual([
            { id: 't1_w', post: 't3_post', created: NOW - 2 * DAY, profileOnly: 'watch' },
            { id: 't1_read', post: 't3_post', created: NOW - 2 * DAY },
        ])
        const posts = [
            { id: 't3_zzz', created: NOW - DAY },
            { id: 't3_000', created: NOW - 3 * DAY },
        ]
        expect(await postsGaps('pics', posts, NOW)).toEqual([
            { id: 't3_w', created: NOW - 2 * DAY, profileOnly: 'watch' },
            { id: 't3_read', created: NOW - 2 * DAY },
        ])
    })

    it('shows none to an ask for missing copies, and moves nothing for it', async () => {
        await keepBoth()
        const before = await stored()
        const beforePosts = await stored('posts')
        const beforeThreads = await threads()
        expect((await showCopies('t3_post', ['t1_w', 't1_read'], NOW)).map(kept => kept.id)).toEqual(['t1_read'])
        expect((await showListedCopies('pics', ['t1_w'], NOW)).shown).toEqual([])
        expect((await showProfileCopies('someone', ['t1_w'], NOW)).shown).toEqual([])
        expect(await showListedPosts('pics', ['t3_w'], NOW)).toEqual([])
        expect(await showProfilePosts('someone', ['t3_w'], NOW)).toEqual([])
        // A thread page's banner alone
        expect(await showPost('t3_w', false, NOW)).toBeUndefined()
        expect((await stored()).t1_w).toEqual(before.t1_w)
        expect((await stored('posts')).t3_w).toEqual(beforePosts.t3_w)
        expect((await stored()).t1_read).toMatchObject({ lastSeen: NOW, goneAt: NOW })
        expect((await threads())['t3_post'].lastVisit).toBe(NOW)
        expect(beforeThreads['t3_post'].lastVisit).not.toBe(NOW)
    })

    it('marks one a page shows removed as any, and shows it from then on', async () => {
        await keepBoth()
        expect(await showCopies('t3_post', ['t1_w'], NOW, 'thread', new Map([['t1_w', true]]))).toEqual([
            expect.objectContaining({
                id: 't1_w',
                removedAt: NOW,
                how: 'thread',
                byReddit: true,
                profileOnly: 'watch',
            }),
        ])
        expect(await showPost('t3_w', true, NOW)).toMatchObject({ removedAt: NOW, how: 'thread', profileOnly: 'watch' })
        // Known removed: shown where it's missing
        expect((await showCopies('t3_post', ['t1_w'], NOW + DAY)).map(kept => kept.id)).toEqual(['t1_w'])
        expect((await showListedPosts('pics', ['t3_w'], NOW + DAY)).map(kept => kept.id)).toEqual(['t3_w'])
        expect(await keptOfPost('t3_post')).toContainEqual({
            id: 't1_w',
            parent: 't3_post',
            removedAt: NOW,
            byReddit: true,
            profileOnly: 'watch',
        })
    })

    it('still takes a watched person’s listing’s word for a post under the banner alone', async () => {
        await keepBoth()
        expect(await showPost('t3_w', false, NOW, 'listing')).toMatchObject({ goneAt: NOW, how: 'listing' })
    })
})
