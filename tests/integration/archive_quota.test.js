// The personal archive out of room (archive-store.ts, archive-background.ts),
// on a fake IndexedDB that can run out: a save fails with the browser's own
// error, room is made once until a save gets through again, and the batch is
// tried again after it.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest'
import browserMock, { __resetStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { THREAD, POST, OTHER_POST } from '../reddit-markup.js'
import { ARCHIVE_SETTINGS_KEY } from '../../src/src/storage'
import {
    _archiveLimits,
    _resetArchiveBackground,
    lapsingIds,
    pruneArchiveDaily,
} from '../../src/src/archive-background'
import {
    keepComments,
    archiveUsage,
    clearArchive,
    closeArchiveStore,
    keptOfPost,
    showCopies,
} from '../../src/src/archive-store'

const WWW = 'https://www.reddit.com'
const DAY = 24 * 60 * 60 * 1000
const NOW = Date.now()
const record = (id, post = POST, changes = {}) => ({
    id,
    post,
    parent: post,
    subreddit: 'pics',
    author: 'someone',
    created: NOW - 60000,
    html: '<p>Words</p>',
    seen: NOW - 1000,
    ...changes,
})
const fromThread = { tab: { id: 5, url: WWW + THREAD, incognito: false, cookieStoreId: 'firefox-default' }, frameId: 0, url: WWW + THREAD }

// Running out, inside fake-indexeddb (6.x): one put that fails on its own, as
// Firefox's can in the middle of a transaction, or a disk that refuses the next
// commits that write anything, as Chrome's quota check does, while a
// transaction that only deletes goes through
let failPut = null
let commitsToRefuse = 0
const storeProto = globalThis.IDBObjectStore.prototype
const realPut = storeProto.put
storeProto.put = function (value) {
    this.transaction.__writes = true
    if (failPut?.(value)) {
        failPut = null
        return this.transaction._execRequestAsync({
            operation: () => {
                throw new DOMException('out of room', 'QuotaExceededError')
            },
            source: this,
        })
    }
    return realPut.apply(this, arguments)
}
const txProto = globalThis.IDBTransaction.prototype
const realStart = txProto._start
txProto._start = function () {
    if (commitsToRefuse && this.__writes && this._started && this._state !== 'finished' && !this._requests.length) {
        commitsToRefuse--
        this._abort('QuotaExceededError')
        return
    }
    return realStart.call(this)
}

const ROOM_MADE_KEY = 'personal_archive_room_made'
const roomMade = async () => (await browserMock.storage.local.get(ROOM_MADE_KEY))[ROOM_MADE_KEY]
const PRUNE_WRITES_KEY = 'personal_archive_prune_writes'
const heldWrites = async () => (await browserMock.storage.local.get(PRUNE_WRITES_KEY))[PRUNE_WRITES_KEY]
const comments = async () => (await archiveUsage()).comments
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
    return Object.fromEntries(all.map(one => [one[key], one]))
}
// Each thread's record counts its copies and adds up their sizes, and none is
// left without copies
const threadsAddUp = async () => {
    const records = Object.values(await stored())
    const threads = await stored('threads', 'post')
    const posts = [...new Set(records.map(one => one.post))].sort()
    expect(Object.keys(threads).sort()).toEqual(posts)
    for (const post of posts) {
        const of = records.filter(one => one.post === post)
        expect({ post, ...threads[post] }).toMatchObject({
            post,
            count: of.filter(one => !one.deletedAt).length,
            bytes: of.reduce((sum, one) => sum + one.bytes, 0),
        })
    }
}
let saves = 0
const save = () =>
    background.send({ action: 'archive-save', comments: [record(`t1_s${++saves}`), record(`t1_t${saves}`)] }, fromThread)
// Two threads kept: making room drops the one visited longest ago
const seed = async () => {
    await keepComments([record('t1_old', OTHER_POST, { seen: NOW - 2 * DAY })])
    await keepComments([record('t1_new', POST, { seen: NOW - DAY })])
}

let background
beforeAll(async () => {
    background = await loadBackground()
})

beforeEach(async () => {
    __resetStorage({}, { [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: 0 } })
    delete browserMock.storage.session
    chrome.extension.inIncognitoContext = false
    _resetArchiveBackground()
    failPut = null
    commitsToRefuse = 0
    await clearArchive()
})

afterEach(() => {
    failPut = null
    commitsToRefuse = 0
    closeArchiveStore()
})

describe('running out of room', () => {
    it('fails a save with the error of the write that ran out, not the AbortError of the request after it', async () => {
        failPut = value => value?.id === 't1_q'
        await expect(keepComments([record('t1_q'), record('t1_b')])).rejects.toMatchObject({ name: 'QuotaExceededError' })
        failPut = value => value?.id === 't1_q'
        await expect(keepComments([record('t1_q')])).rejects.toMatchObject({ name: 'QuotaExceededError' })
    })

    it('makes room once, and keeps the batch on the second try', async () => {
        await seed()
        commitsToRefuse = 1
        expect(await save()).toEqual({ ok: true, kept: 2 })
        // The longest unvisited thread went to make room
        expect(await comments()).toBe(3)
        await new Promise(resolve => setTimeout(resolve, 0))
        expect(await roomMade()).toBeUndefined()
    })

    it('makes no more room until a save gets through again, since the disk is full for other reasons', async () => {
        await seed()
        commitsToRefuse = Infinity
        expect(await save()).toEqual({ ok: false, error: 'not saved' })
        expect(await comments()).toBe(1)
        expect(await roomMade()).toBe(true)
        for (let i = 0; i < 3; i++) expect(await save()).toEqual({ ok: false, error: 'not saved' })
        expect(await comments()).toBe(1)
        // A save gets through, so the next time it runs out, room is made again
        commitsToRefuse = 0
        expect(await save()).toEqual({ ok: true, kept: 2 })
        await new Promise(resolve => setTimeout(resolve, 0))
        expect(await roomMade()).toBeUndefined()
        commitsToRefuse = Infinity
        expect(await save()).toEqual({ ok: false, error: 'not saved' })
        expect(await comments()).toBe(0)
    })

    // Known removals go last (0.0.6.2): the rule across every prune is
    // rule_removals_kept.test.js's
    it('makes room from the copies not known removed first, keeping a removal in the thread that goes, over its share or not', async () => {
        const removalsBytes = _archiveLimits.removalsBytes
        try {
            // No share at all: still no removal goes that the room didn't need
            _archiveLimits.removalsBytes = 0
            await seed()
            await keepComments([record('t1_r', OTHER_POST, { seen: NOW - 3 * DAY })])
            await showCopies(OTHER_POST, ['t1_r'], NOW - 3 * DAY, 'thread')
            commitsToRefuse = 1
            expect(await save()).toEqual({ ok: true, kept: 2 })
            expect((await keptOfPost(OTHER_POST)).map(kept => kept.id)).toEqual(['t1_r'])
            expect(await comments()).toBe(4)
        } finally {
            _archiveLimits.removalsBytes = removalsBytes
        }
    })

    // Chrome and Edge refuse a commit whose writes don't fit in the room left,
    // and let one that only deletes through (0.0.6.2's third fix-round
    // review): making room only deletes, and the marks and counts it leaves
    // follow in a second transaction, or at the next prune if that's refused
    describe('on a disk that refuses what a transaction writes', () => {
        // A thread of only a removal, visited longest ago, then four copies
        // not removed in a thread of their own, which go to make room
        const removalOnly = async () => {
            await keepComments([record('t1_r', OTHER_POST, { seen: NOW - 2 * DAY })])
            await showCopies(OTHER_POST, ['t1_r'], NOW - 2 * DAY, 'thread')
            await keepComments(['t1_a', 't1_b', 't1_c', 't1_d'].map(id => record(id, POST, { seen: NOW - DAY })))
        }
        // A removal and two copies not removed in the thread visited longest
        // ago, the two going to make room, and a thread visited since
        const mixed = async () => {
            await keepComments(['t1_r', 't1_o1', 't1_o2'].map(id => record(id, OTHER_POST, { seen: NOW - 2 * DAY })))
            await showCopies(OTHER_POST, ['t1_r'], NOW - 2 * DAY, 'thread')
            await keepComments([record('t1_new', POST, { seen: NOW - DAY })])
        }
        // The copies kept but a save's (save)
        const keptIds = async () =>
            Object.keys(await stored())
                .filter(id => !/^t1_[st]\d+$/.test(id))
                .sort()

        it('makes room past a thread of only removals, marking them once the room is made', async () => {
            await removalOnly()
            commitsToRefuse = 1
            expect(await save()).toEqual({ ok: true, kept: 2 })
            expect(await keptIds()).toEqual(['t1_r'])
            expect((await stored()).t1_r.lapsedAt).toBeGreaterThan(0)
            await threadsAddUp()
            expect(await heldWrites()).toBeUndefined()
        })

        it('makes room in a thread mixing removals and copies not removed, counting what stays once the room is made', async () => {
            await mixed()
            commitsToRefuse = 1
            expect(await save()).toEqual({ ok: true, kept: 2 })
            expect(await keptIds()).toEqual(['t1_new', 't1_r'])
            const kept = await stored()
            expect(kept.t1_r.lapsedAt).toBeGreaterThan(0)
            expect((await stored('threads', 'post'))[OTHER_POST]).toMatchObject({ count: 1, bytes: kept.t1_r.bytes })
            await threadsAddUp()
            expect(await comments()).toBe(4)
        })

        it('makes room when no write gets through, its marks waiting for the next prune, which writes them', async () => {
            await removalOnly()
            commitsToRefuse = Infinity
            expect(await save()).toEqual({ ok: false, error: 'not saved' })
            // The room is made all the same
            expect(await keptIds()).toEqual(['t1_r'])
            expect(await comments()).toBe(1)
            // Its mark kept for later, and no weekly read meanwhile
            expect((await stored()).t1_r).not.toHaveProperty('lapsedAt')
            expect(await heldWrites()).toEqual({ comments: ['t1_r'], posts: [], threads: [] })
            expect([...(await lapsingIds())]).toEqual(['t1_r'])
            // Refused again at the daily prune, still kept, then written at the next
            await pruneArchiveDaily(NOW + DAY)
            expect(await heldWrites()).toEqual({ comments: ['t1_r'], posts: [], threads: [] })
            commitsToRefuse = 0
            await pruneArchiveDaily(NOW + 2 * DAY)
            expect((await stored()).t1_r.lapsedAt).toBeGreaterThan(0)
            expect(await heldWrites()).toBeUndefined()
            expect([...(await lapsingIds())]).toEqual([])
            await threadsAddUp()
        })

        it('counts what stays of a mixed thread at the next save once its own count is refused', async () => {
            await mixed()
            commitsToRefuse = Infinity
            expect(await save()).toEqual({ ok: false, error: 'not saved' })
            expect((await keptOfPost(OTHER_POST)).map(kept => kept.id)).toEqual(['t1_r'])
            // Its record still counts what went, until the count's written
            expect((await stored('threads', 'post'))[OTHER_POST]).toMatchObject({ count: 3 })
            expect(await heldWrites()).toEqual({ comments: ['t1_r'], posts: [], threads: [OTHER_POST] })
            commitsToRefuse = 0
            expect(await save()).toEqual({ ok: true, kept: 2 })
            expect((await stored()).t1_r.lapsedAt).toBeGreaterThan(0)
            expect(await heldWrites()).toBeUndefined()
            await threadsAddUp()
            expect(await comments()).toBe(4)
        })

        it('writes what making room left once that write is refused once, at the save tried again', async () => {
            await mixed()
            // The save, then the marks and counts after the room is made
            commitsToRefuse = 2
            expect(await save()).toEqual({ ok: true, kept: 2 })
            expect(commitsToRefuse).toBe(0)
            expect((await stored()).t1_r.lapsedAt).toBeGreaterThan(0)
            expect(await heldWrites()).toBeUndefined()
            await threadsAddUp()
        })
    })

    it('makes room from known removals too, the oldest removal first, when nothing else is left to go', async () => {
        await keepComments([record('t1_r1'), record('t1_r2'), record('t1_r3')])
        await showCopies(POST, ['t1_r2'], NOW - 5 * DAY, 'thread')
        await showCopies(POST, ['t1_r1'], NOW - 4 * DAY, 'thread')
        await showCopies(POST, ['t1_r3'], NOW - 3 * DAY, 'thread')
        commitsToRefuse = 1
        expect(await save()).toEqual({ ok: true, kept: 2 })
        const removals = (await keptOfPost(POST)).filter(kept => kept.removedAt).map(kept => kept.id)
        expect(removals).toEqual(['t1_r1', 't1_r3'])
    })
})
