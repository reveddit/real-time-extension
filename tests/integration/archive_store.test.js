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

// Everything in the comments store, as a test reads it
const stored = async () => {
    const db = await new Promise((resolve, reject) => {
        const r = indexedDB.open('personal-archive')
        r.onsuccess = () => resolve(r.result)
        r.onerror = () => reject(r.error)
    })
    const all = await new Promise(resolve => {
        const r = db.transaction('comments').objectStore('comments').getAll()
        r.onsuccess = () => resolve(r.result)
    })
    db.close()
    return Object.fromEntries(all.map(record => [record.id, record]))
}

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
        expect(await archiveUsage()).toEqual({ comments: 2, bytes: kept.t1_a.bytes + kept.t1_b.bytes })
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
        expect(await showCopies('t3_other', ['t1_a'], NOW)).toEqual([])
        const [shown] = await showCopies('t3_post', ['t1_a', 't1_missing'], NOW)
        expect(shown).toMatchObject({ id: 't1_a', readAt: NOW - DAY, lastSeen: NOW, removedAt: NOW })
        await showCopies('t3_post', ['t1_a'], NOW + DAY)
        expect((await stored()).t1_a).toMatchObject({ removedAt: NOW, lastSeen: NOW + DAY })
        // Read live again after that: reinstated
        await keepComments([comment('t1_a', { seen: NOW + 2 * DAY })])
        expect((await stored()).t1_a).not.toHaveProperty('removedAt')
    })

    it('drops copies only under their own post', async () => {
        await keepComments([comment('t1_a'), comment('t1_b')])
        expect(await dropCopies('t3_other', ['t1_a'])).toEqual([])
        // Once, though asked about twice
        expect(await dropCopies('t3_post', ['t1_a', 't1_a'])).toEqual(['t1_a'])
        expect(Object.keys(await stored())).toEqual(['t1_b'])
        expect((await archiveUsage()).comments).toBe(1)
        await dropCopies('t3_post', ['t1_b'])
        expect(await archiveUsage()).toEqual({ comments: 0, bytes: 0 })
    })

    it('keeps a copy known removed when its author deletes the comment afterwards, which the user counts a removal', async () => {
        await keepComments([comment('t1_a'), comment('t1_b', { parent: 't1_a' }), comment('t1_c')])
        await showCopies('t3_post', ['t1_a'], NOW)
        // New reddit draws it "Comment deleted by user" (t1_n67nggh), asked
        // about beside a fresh deletion
        expect(await dropCopies('t3_post', ['t1_a', 't1_c'], NOW + DAY)).toEqual(['t1_c'])
        const { t1_a: kept } = await stored()
        expect(kept).toMatchObject({ author: 'someone', html: '<p>Words</p>', removedAt: NOW })
        expect(kept).not.toHaveProperty('deletedAt')
        expect((await archiveUsage()).comments).toBe(2)
        // Old reddit's "[removed]" is filled with it still
        expect(await showCopies('t3_post', ['t1_a'], NOW + 2 * DAY)).toEqual([
            expect.objectContaining({ id: 't1_a', html: '<p>Words</p>', removedAt: NOW }),
        ])
    })

    it("keeps a bare record of a comment its author deleted while a copy under it holds it up, with nothing it said or who said it", async () => {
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
        expect(bare).toMatchObject({ id: 't1_a', parent: 't3_post', created: NOW - 2 * DAY, score: 7, deletedAt: NOW, author: '', html: '' })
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
        expect(await showCopies('t3_post', ['t1_a'], NOW)).toEqual([])
        const [shown] = await showCopies('t3_post', ['t1_a'], NOW + DAY, false)
        expect(shown).toMatchObject({ id: 't1_a', deletedAt: NOW, lastSeen: NOW + DAY })
        expect(shown).not.toHaveProperty('removedAt')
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
        await keepComments([comment('t1_a', { seen: NOW - 40 * DAY }), comment('t1_b', { parent: 't1_a', seen: NOW - DAY })])
        await dropCopies('t3_post', ['t1_a'], NOW - 29 * DAY)
        expect(await pruneArchive(30, Infinity, NOW)).toEqual({ byAge: 0, bySize: 0 })
        expect(Object.keys(await stored())).toEqual(['t1_a', 't1_b'])
        expect(await pruneArchive(28, Infinity, NOW)).toEqual({ byAge: 0, bySize: 0 })
        expect(Object.keys(await stored())).toEqual(['t1_b'])
        expect((await archiveUsage()).comments).toBe(1)
    })

    it('prunes comments not seen for the days chosen, and threads left empty', async () => {
        await keepComments([
            comment('t1_old', { seen: NOW - 31 * DAY }),
            comment('t1_new', { seen: NOW - 29 * DAY }),
            comment('t1_gone', { post: 't3_other', seen: NOW - 40 * DAY }),
        ])
        expect(await pruneArchive(30, Infinity, NOW)).toEqual({ byAge: 2, bySize: 0 })
        expect(Object.keys(await stored())).toEqual(['t1_new'])
        expect((await archiveUsage()).comments).toBe(1)
        // Shown in place since then counts as seen
        await keepComments([comment('t1_shown', { seen: NOW - 20 * DAY })])
        await showCopies('t3_post', ['t1_shown'], NOW)
        expect(await pruneArchive(7, Infinity, NOW)).toEqual({ byAge: 1, bySize: 0 })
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
        expect(await pruneArchive(30, Math.ceil(bytes - each), NOW)).toEqual({ byAge: 0, bySize: 1 })
        expect(Object.keys(await stored()).sort()).toEqual(['t1_b1', 't1_c1', 't1_c2'])
        expect(await pruneArchive(30, Math.ceil(2.5 * each), NOW)).toEqual({ byAge: 0, bySize: 1 })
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
        expect(await archiveUsage()).toEqual({ comments: 0, bytes: 0 })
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
        await keepComments([comment('t1_a'), comment('t1_b', { parent: 't1_a' }), comment('t1_c', { post: 't3_other', parent: 't3_other' })])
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
