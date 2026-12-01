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
import { _resetArchiveBackground } from '../../src/src/archive-background'
import { keepComments, archiveUsage, clearArchive, closeArchiveStore } from '../../src/src/archive-store'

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
const comments = async () => (await archiveUsage()).comments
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
})
