// Nothing from the personal archive ever reaches reveddit.com (the user's rule,
// 2026-11-23): what a person read is theirs, kept in this browser, and the
// website mustn't seem to have archived it. A reveddit.com page reaches the
// extension two ways: externally_connectable in Chrome and Edge, and the
// content script's relay in Firefox. Each row is one message such a page can
// send, and none may read the archive's store. Add a row for any new message
// the background answers on either path.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { __resetStorage, __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { ARCHIVE_ACTIONS } from '../../src/src/archive-messages'
import { ARCHIVE_SETTINGS_KEY } from '../../src/src/storage'
import { _resetArchiveBackground } from '../../src/src/archive-background'
import { POST } from '../reddit-markup.js'

// Every way into the store, watched
vi.mock('../../src/src/archive-store', async importOriginal => {
    const store = await importOriginal()
    return Object.fromEntries(
        Object.entries(store).map(([name, value]) => [name, typeof value === 'function' ? vi.fn(value) : value]),
    )
})
const store = await import('../../src/src/archive-store')
const storeCalls = () =>
    Object.entries(store)
        .filter(([name, value]) => vi.isMockFunction(value) && name !== 'closeArchiveStore')
        .flatMap(([name, value]) => (value.mock.calls.length ? [name] : []))

// Answer every request at once, so the bridge reaches its own checks
Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    get: () => async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
    set() {},
})
// Chrome's path, which loadBackground doesn't keep
const external = []
Object.defineProperty(chrome.runtime, 'onMessageExternal', {
    configurable: true,
    get: () => ({ addListener: fn => external.push(fn), removeListener() {}, hasListener: () => false }),
    set() {},
})
const SITE = 'https://www.reveddit.com/v/pics/comments/abc123/a_title/'
const fromSiteInChrome = message =>
    new Promise(resolve => external.forEach(listener => listener(message, { url: SITE }, resolve)))
const fromSiteInFirefox = message => background.send(message, { tab: { id: 9, url: SITE }, frameId: 0, url: SITE })

// What each archive message carries, so it would pass the background's other checks
const ARCHIVE_MESSAGE = {
    'archive-save': { comments: [] },
    'archive-show': { post: POST, ids: ['t1_a'] },
    'archive-drop': { post: POST, ids: ['t1_a'] },
    'archive-open-removals': { community: 'pics' },
    'archive-removals': { community: 'pics' },
    'archive-forget': { ids: ['t1_a'] },
    'archive-thread': { post: POST },
    'archive-watch': { op: 'start', name: 'someone' },
    'archive-listing-save': { community: 'pics', comments: [] },
    'archive-listing-gaps': {
        community: 'pics',
        listed: [
            { id: 't1_b', created: 2000 },
            { id: 't1_a', created: 1000 },
        ],
        renderedAt: 3000,
        first: true,
    },
    'archive-listing-show': { community: 'pics', ids: ['t1_a'], unsettled: true },
    'archive-listing-check': { community: 'pics', ids: ['t1_a'] },
    'archive-listing-drop': { community: 'pics', ids: ['t1_a'] },
    'archive-posts-save': {
        community: 'pics',
        from: 'new',
        posts: [{ id: 't3_a', subreddit: 'pics', author: 'a', created: 1000, title: 'A title', score: 1, seen: 2000 }],
    },
    'archive-post-show': { post: POST, removed: true },
    'archive-post-drop': { post: POST },
    'archive-posts-gaps': {
        community: 'pics',
        listed: [
            { id: 't3_b', created: 2000 },
            { id: 't3_a', created: 1000 },
        ],
        renderedAt: 3000,
    },
    'archive-posts-show': { community: 'pics', ids: ['t3_a'], unsettled: true },
    'archive-posts-check': { community: 'pics', ids: ['t3_a'] },
    'archive-profile-save': {
        owner: 'someone',
        comments: [
            {
                id: 't1_a',
                post: 't3_a',
                parent: '',
                subreddit: 'pics',
                author: 'someone',
                created: 1000,
                html: '<p>Words</p>',
                seen: 2000,
            },
        ],
        posts: [],
    },
    'archive-profile-drop': { owner: 'someone', ids: ['t1_a'] },
    'archive-profile-gaps': {
        owner: 'someone',
        kind: 'comments',
        listed: [{ id: 't1_b', created: 2000 }],
        renderedAt: 3000,
        first: true,
    },
    'archive-profile-show': { owner: 'someone', kind: 'comments', ids: ['t1_a'], unsettled: true },
    'archive-profile-check': { owner: 'someone', kind: 'comments', ids: ['t1_a'] },
}
const withArchive = action => ({ action, ...ARCHIVE_MESSAGE[action] })
const BRIDGE = { action: 'bridge-fetch', url: 'https://www.reddit.com/user/spez/about/.json' }

// The page's messages: everything externally_connectable takes, and what the
// Firefox relay forwards (content.ts), which is the bridge's fetch alone
const rows = [
    ['the version, in Chrome', () => fromSiteInChrome({ action: 'version' })],
    ["the bridge's fetch, in Chrome", () => fromSiteInChrome(BRIDGE)],
    ["the bridge's fetch, through Firefox's relay", () => fromSiteInFirefox(BRIDGE)],
    ['a dev action, in Chrome', () => fromSiteInChrome({ action: 'dev-get-state' })],
    ['an unknown action, in Chrome', () => fromSiteInChrome({ action: 'something-else' })],
    ...ARCHIVE_ACTIONS.flatMap(action => [
        [`${action}, in Chrome`, () => fromSiteInChrome(withArchive(action))],
        [`${action}, as if from the relay`, () => fromSiteInFirefox(withArchive(action))],
    ]),
]

let background
beforeAll(async () => {
    background = await loadBackground()
})

beforeEach(() => {
    __resetStorage({}, { [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: 0, profiles: true } })
    // The settings as stored now, not as the background read them as it started
    _resetArchiveBackground()
    for (const value of Object.values(store)) if (vi.isMockFunction(value)) value.mockClear()
})

describe('what reveddit.com can ask the extension', () => {
    it.each(rows)('%s reads nothing of the archive, and watches no one', async (_, send) => {
        const answer = await send()
        expect(storeCalls()).toEqual([])
        expect(JSON.stringify(answer ?? null)).not.toMatch(/t1_a|Words|readAt|copies|someone/)
        expect(__getLocalStorage().archive_watched).toBeUndefined()
    })

    // So the rows can't pass with a store nobody can reach
    it('while a Reddit tab does reach it', async () => {
        const url = 'https://www.reddit.com/r/pics/comments/abc123/a_title/'
        await background.send(withArchive('archive-show'), { tab: { id: 5, url }, frameId: 0, url })
        expect(storeCalls()).toEqual(['showCopies'])
    })

    it('and so does a community’s comment page', async () => {
        const url = 'https://old.reddit.com/r/pics/comments/'
        await background.send(withArchive('archive-listing-gaps'), { tab: { id: 6, url }, frameId: 0, url })
        await background.send(withArchive('archive-listing-show'), { tab: { id: 6, url }, frameId: 0, url })
        expect(storeCalls().sort()).toEqual(['listingGaps', 'showListedCopies'])
    })

    it('and so does a community’s page of posts', async () => {
        const url = 'https://www.reddit.com/r/pics/new/'
        expect(
            await background.send(withArchive('archive-posts-save'), { tab: { id: 7, url }, frameId: 0, url }),
        ).toEqual({
            ok: true,
            kept: 1,
        })
        expect(storeCalls().sort()).toEqual(['archiveUsage', 'keepPosts'])
    })

    it('and so does a community’s new posts page', async () => {
        const url = 'https://www.reddit.com/r/pics/new/'
        for (const action of ['archive-posts-gaps', 'archive-posts-show', 'archive-posts-check']) {
            await background.send(withArchive(action), { tab: { id: 9, url }, frameId: 0, url })
        }
        expect(storeCalls().sort()).toEqual(['keptPostsIn', 'postsGaps', 'recordPostChecks', 'showListedPosts'])
    })

    it('and so does a person’s profile page, with the profiles switch on', async () => {
        const url = 'https://www.reddit.com/user/someone/comments/'
        await background.send(withArchive('archive-profile-save'), { tab: { id: 10, url }, frameId: 0, url })
        await background.send(withArchive('archive-profile-drop'), { tab: { id: 10, url }, frameId: 0, url })
        expect(storeCalls()).toEqual(expect.arrayContaining(['keepComments', 'keptOfIds', 'dropCopies']))
    })

    it('and so does a person’s comments tab, with the profiles switch on', async () => {
        const url = 'https://www.reddit.com/user/someone/comments/'
        for (const action of ['archive-profile-gaps', 'archive-profile-show', 'archive-profile-check']) {
            await background.send(withArchive(action), { tab: { id: 11, url }, frameId: 0, url })
        }
        expect(storeCalls().sort()).toEqual(['keptOfAuthor', 'profileGaps', 'showProfileCopies'])
    })

    it('and so does a thread page’s post', async () => {
        const url = 'https://www.reddit.com/r/pics/comments/abc123/a_title/'
        await background.send(withArchive('archive-post-show'), { tab: { id: 8, url }, frameId: 0, url })
        await background.send(withArchive('archive-post-drop'), { tab: { id: 8, url }, frameId: 0, url })
        expect(storeCalls().sort()).toEqual(['dropPost', 'showPost'])
    })

    it("lists only www.reveddit.com in the manifest, and the bridge's code never imports the archive", () => {
        const manifest = JSON.parse(readFileSync(new URL('../../src/manifest.json', import.meta.url), 'utf8'))
        expect(manifest.externally_connectable.matches).toEqual(['https://www.reveddit.com/*'])
        const bridge = readFileSync(new URL('../../src/src/bridge.ts', import.meta.url), 'utf8')
        expect(bridge).not.toMatch(/from '\.\/archive-/)
    })
})
