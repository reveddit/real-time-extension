// Known removals have no time limit (the user, 12-11; PLAN-0.0.6.2-2026-12.md,
// item 2): no prune deletes a comment or post found removed for its age or by
// dropping its whole thread, nor a bare record holding one up, and the
// removals page keeps listing each with its thread's title. Removals go only
// over their own share of the space, the oldest removal first, or on a full
// disk once nothing else is left to go. Where 0.0.6.1's pruning deleted one,
// by its age or reached over the cap, it stays marked lapsed instead, which
// ends its weekly reads (archive-watch.ts rereadWeekly). After any prune, each
// thread's count and bytes add up to the comments kept under it, and the
// posts' totals to the posts kept.
//
// Each row is one way the archive prunes, on the real background
// (archive-background.ts) and store (archive-store.ts pruneArchive). Add every
// new way copies are pruned to ROWS.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { __resetStorage } from '../mocks/webextension-polyfill.js'
import { ARCHIVE_SETTINGS_KEY } from '../../src/src/storage'
import { WATCHED_KEY } from '../../src/src/archive-messages'
import {
    _archiveLimits,
    _resetArchiveBackground,
    keepUnderCap,
    pruneArchiveDaily,
} from '../../src/src/archive-background'
import {
    clearArchive,
    closeArchiveStore,
    dropCopies,
    keepComments,
    keepPosts,
    keptRemovals,
    pruneArchive,
    showCopies,
    showPost,
    writePruned,
} from '../../src/src/archive-store'

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
// Read long ago
const SEEN = Date.UTC(2026, 8, 1, 12)
// Nothing past its days yet
const SOON = SEEN + 2 * DAY
// Everything past its days
const LATER = SEEN + 400 * DAY

const comment = (id, post, changes = {}) => ({
    id,
    post,
    parent: post,
    subreddit: 'pics',
    author: 'someone',
    created: SEEN - DAY,
    html: `<p>Words of ${id}</p>`,
    seen: SEEN,
    ...changes,
})
const post = id => ({
    id,
    subreddit: 'pics',
    author: 'op',
    created: SEEN - DAY,
    title: `Title of ${id}`,
    html: '<p>Post words</p>',
    seen: SEEN,
})

// What each row starts from. Thread A: a removal at the top, one under its
// author's deleted comment (a bare record) and a copy not removed. Thread B,
// visited later: copies not removed. Thread C: only a removal under a chain
// of two bare records. A watched person's comment kept only while watching,
// found removed. Posts: one removed and one not, read on their threads, and
// one removed and one not, glimpsed on a community's hot. The removals'
// ages, oldest first: t1_a3, t3_p1, t1_a2, t1_cs, t3_g1, t1_w.
const seed = async () => {
    await keepComments(
        [
            comment('t1_a1', 't3_a'),
            comment('t1_ax', 't3_a'),
            comment('t1_a2', 't3_a', { parent: 't1_ax' }),
            comment('t1_a3', 't3_a'),
        ],
        new Map([['t3_a', 'Thread A']]),
    )
    await keepComments(
        [comment('t1_b1', 't3_b', { seen: SEEN + DAY }), comment('t1_b2', 't3_b', { seen: SEEN + DAY })],
        new Map([['t3_b', 'Thread B']]),
    )
    await keepComments(
        [
            comment('t1_cp', 't3_c'),
            comment('t1_cq', 't3_c', { parent: 't1_cp' }),
            comment('t1_cs', 't3_c', { parent: 't1_cq' }),
        ],
        new Map([['t3_c', 'Thread C']]),
    )
    await keepComments([comment('t1_w', 't3_w', { author: 'watched' })], new Map(), 'watch')
    await keepPosts([post('t3_p1'), post('t3_p2')], 'thread')
    await keepPosts([post('t3_g1'), post('t3_g2')], 'ranked')
    await showCopies('t3_a', ['t1_a3'], SEEN + HOUR, 'thread')
    await showPost('t3_p1', true, SEEN + 2 * HOUR)
    await showCopies('t3_a', ['t1_a2'], SEEN + 3 * HOUR, 'thread')
    await showCopies('t3_c', ['t1_cs'], SEEN + 4 * HOUR, 'thread')
    await showPost('t3_g1', true, SEEN + 5 * HOUR)
    await showCopies('t3_w', ['t1_w'], SEEN + 6 * HOUR, 'thread')
    await dropCopies('t3_a', ['t1_ax'], SEEN + 7 * HOUR)
    await dropCopies('t3_c', ['t1_cq'], SEEN + 7 * HOUR)
    await dropCopies('t3_c', ['t1_cp'], SEEN + 7 * HOUR)
}
const REMOVALS = ['t1_a2', 't1_a3', 't1_cs', 't1_w', 't3_g1', 't3_p1']
const BARE = ['t1_ax', 't1_cp', 't1_cq']
const ORDINARY = ['t1_a1', 't1_b1', 't1_b2', 't3_g2', 't3_p2']
const TITLES = { t3_a: 'Thread A', t3_c: 'Thread C' }

// Every record of the archive, as a test reads it
const everything = async () => {
    const db = await new Promise((resolve, reject) => {
        const r = indexedDB.open('personal-archive')
        r.onsuccess = () => resolve(r.result)
        r.onerror = () => reject(r.error)
    })
    const read = (name, how = store => store.getAll()) =>
        new Promise(resolve => {
            const r = how(db.transaction(name).objectStore(name))
            r.onsuccess = () => resolve(r.result)
        })
    try {
        return {
            comments: await read('comments'),
            threads: await read('threads'),
            posts: await read('posts'),
            postTotals: await read('totals', store => store.get('posts')),
        }
    } finally {
        db.close()
    }
}
const keptIds = async () => {
    const { comments, posts } = await everything()
    return [...comments, ...posts].map(kept => kept.id).sort()
}
const bytesOf = async ids => {
    const { comments, posts } = await everything()
    return [...comments, ...posts].filter(kept => ids.includes(kept.id)).reduce((sum, kept) => sum + kept.bytes, 0)
}

// Each thread's count is the copies kept under it, bare records left out, and
// its bytes are all of theirs; every comment kept has its thread's record; the
// posts' totals are the posts kept
const expectTotalsAddUp = async () => {
    const { comments, threads, posts, postTotals } = await everything()
    const underEach = {}
    for (const kept of comments) {
        const thread = (underEach[kept.post] ??= { count: 0, bytes: 0 })
        if (!kept.deletedAt) thread.count++
        thread.bytes += kept.bytes
    }
    expect(Object.fromEntries(threads.map(({ post, count, bytes }) => [post, { count, bytes }]))).toEqual(underEach)
    expect({ count: postTotals?.count || 0, bytes: postTotals?.bytes || 0 }).toEqual({
        count: posts.length,
        bytes: posts.reduce((sum, kept) => sum + kept.bytes, 0),
    })
}

// A full disk's prune, which only deletes, then the second transaction its
// marks and counts wait for (archive-background.ts makeRoomOnce)
const fullDisk = async cap => {
    const { writes } = await pruneArchive(30, cap, SOON, ['watched'], { removalsToo: true })
    await writePruned(writes, SOON)
}

const LIMITS = { ..._archiveLimits }
const settings = days => {
    __resetStorage(
        {},
        {
            [ARCHIVE_SETTINGS_KEY]: { on: true, days, resetAt: 0 },
            [WATCHED_KEY]: [{ name: 'watched', since: SEEN - DAY }],
        },
    )
    _resetArchiveBackground()
}

beforeEach(async () => {
    settings(90)
    await clearArchive()
    await seed()
})

afterEach(() => {
    Object.assign(_archiveLimits, LIMITS)
    closeArchiveStore()
})

// Each way the archive prunes. gone: the known removals the row deletes,
// none for any prune by age, by the cap or by the whole-thread drop.
// ordinaryGo: whether the row takes the copies not known removed. lapsed:
// whether it passes every removal where 0.0.6.1's pruning deleted it, so
// marks each staying lapsed; otherwise it marks none.
const ROWS = [
    {
        name: 'pruning by age',
        run: () => pruneArchive(7, Infinity, LATER, ['watched']),
        gone: [],
        ordinaryGo: true,
        lapsed: true,
    },
    {
        name: 'the whole-thread drop, with every other pass over the cap',
        run: () => pruneArchive(30, 1, SOON, ['watched']),
        gone: [],
        ordinaryGo: true,
        lapsed: true,
    },
    {
        name: 'the daily prune, by age',
        run: async () => {
            settings(7)
            await pruneArchiveDaily(LATER)
        },
        gone: [],
        ordinaryGo: true,
        lapsed: true,
    },
    {
        name: 'the daily prune, over the cap',
        run: async () => {
            _archiveLimits.capBytes = 1
            await pruneArchiveDaily(SOON)
        },
        gone: [],
        ordinaryGo: true,
        lapsed: true,
    },
    {
        name: 'the cap between the daily prunes',
        run: async () => {
            _archiveLimits.capBytes = 1
            await keepUnderCap(SOON)
        },
        gone: [],
        ordinaryGo: true,
        lapsed: true,
    },
    {
        name: 'a full disk, with room enough once everything else went',
        run: async () => fullDisk(await bytesOf([...REMOVALS, ...BARE])),
        gone: [],
        ordinaryGo: true,
        lapsed: true,
    },
    {
        name: 'their share, at the daily prune: the oldest removal goes',
        run: async () => {
            _archiveLimits.removalsBytes = (await bytesOf(REMOVALS)) - (await bytesOf(['t1_a3']))
            await pruneArchiveDaily(SOON)
        },
        gone: ['t1_a3'],
        ordinaryGo: false,
        lapsed: false,
    },
    {
        name: 'their share, with the cap between the daily prunes: the two oldest go',
        run: async () => {
            _archiveLimits.capBytes = 1
            _archiveLimits.removalsBytes = (await bytesOf(REMOVALS)) - (await bytesOf(['t1_a3', 't3_p1']))
            await keepUnderCap(SOON)
        },
        gone: ['t1_a3', 't3_p1'],
        ordinaryGo: true,
        lapsed: true,
    },
    {
        name: 'a full disk, without room enough once everything else went: the oldest removal goes',
        run: async () => fullDisk((await bytesOf([...REMOVALS, ...BARE])) - (await bytesOf(['t1_a3']))),
        gone: ['t1_a3'],
        ordinaryGo: true,
        lapsed: true,
    },
]

describe('known removals are kept with no time limit, and every thread’s totals add up after any prune', () => {
    it('starts from totals that add up, with every kind of copy kept', async () => {
        await expectTotalsAddUp()
        expect(await keptIds()).toEqual([...REMOVALS, ...BARE, ...ORDINARY].sort())
    })

    it.each(ROWS)('$name', async ({ run, gone, ordinaryGo, lapsed }) => {
        await run()
        const kept = await keptIds()
        const staying = [...REMOVALS, ...BARE].filter(id => !gone.includes(id))
        expect(kept).toEqual(expect.arrayContaining(staying))
        for (const id of gone) expect(kept).not.toContain(id)
        for (const id of ORDINARY) expect(kept.includes(id)).toBe(!ordinaryGo)
        await expectTotalsAddUp()
        // Each thread a removal stays in keeps its record, as the removals
        // page shows its title
        const { comments, threads } = await everything()
        const byPost = Object.fromEntries(threads.map(thread => [thread.post, thread]))
        for (const removal of comments.filter(c => c.removedAt)) {
            expect(byPost[removal.post]).toMatchObject({
                subreddit: 'pics',
                ...(TITLES[removal.post] && { title: TITLES[removal.post] }),
            })
        }
        // Each removal staying marked lapsed where 0.0.6.1 deleted it
        const { posts } = await everything()
        for (const removal of [...comments, ...posts].filter(kept => kept.removedAt && !kept.deletedAt)) {
            expect({ id: removal.id, lapsed: !!removal.lapsedAt }).toEqual({ id: removal.id, lapsed })
        }
        // The removals page lists each one staying that the person read, a
        // comment with its thread's title
        const { copies } = await keptRemovals('', 0, 50)
        expect(copies.map(copy => copy.id).sort()).toEqual(
            ['t1_a2', 't1_a3', 't1_cs', 't3_g1', 't3_p1'].filter(id => !gone.includes(id)),
        )
        for (const copy of copies.filter(copy => copy.id.startsWith('t1_'))) {
            expect(copy.title).toBe(TITLES[copy.post])
        }
    })
})
