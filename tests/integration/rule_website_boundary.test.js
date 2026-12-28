// What reveddit.com may get of the personal archive. The user's rule of
// 2026-11-23 was nothing: what a person read is theirs, kept in this browser,
// and the website mustn't seem to have archived it. The user lifted it on
// 2026-12-07 for copies later found removed, and it was built on 2026-12-11
// for 0.0.6.2 (3b of PLAN-0.0.6.2-2026-12.md), on these conditions: nothing is
// stored on any reveddit server, the extension only hands its local copy to a
// page in this browser, and the site makes clear it's a local copy. So a page
// may ask two things (SITE_ACTIONS), and only those touch the store, by id
// alone (removedCopiesOf): which of the comments and posts it names are known
// removals with something to show, and one such copy, each only of the thread,
// person or community the page's address shows (plan review, finding 2), and
// none on any other page. Posts joined the comments on 2026-12-28 for 0.0.6.9
// (the user: "we should do this.. seems easy"), on the same conditions. An
// ordinary copy, a missing one not known removed ("Removed or deleted"), a post
// under Reddit's banner alone and a bare record of an author's deletion are
// never listed or given. A Firefox private window or container, Chrome's incognito tabs and
// copy, and keeping copies switched off get the answer of a page with nothing
// kept, so the site learns neither (review of 3b's website half, 2026-12-11),
// and nothing is read for them. Any sender but a www.reveddit.com page, and
// an ask that isn't for comments or posts, is refused, reading nothing.
// A reveddit.com page reaches the extension two ways: externally_connectable in
// Chrome and Edge, and the content script's relay, which every build runs. Each
// row is one message such a page can send, and none but those two may read the
// archive's store. Add a row for any new message the background answers on
// either path.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { __resetStorage, __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { ARCHIVE_ACTIONS, SITE_ACTIONS } from '../../src/src/archive-messages'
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
const SITE_TAB = { id: 9, url: SITE, incognito: false, cookieStoreId: 'firefox-default' }
const fromSiteInChrome = (message, sender = { url: SITE, tab: SITE_TAB, frameId: 0 }) =>
    new Promise(resolve => external.forEach(listener => listener(message, sender, resolve)))
const fromSiteInFirefox = (message, tab = SITE_TAB) => background.send(message, { tab, frameId: 0, url: tab.url })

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
// relays forward (content.ts): the bridge's fetch, the ask whether a user page
// is the visitor's own, the one for the words of their own removed comments, and
// the site's two asks for copies, which have rows of their own below
const rows = [
    ['the version, in Chrome', () => fromSiteInChrome({ action: 'version' })],
    ["the bridge's fetch, in Chrome", () => fromSiteInChrome(BRIDGE)],
    ["the bridge's fetch, through Firefox's relay", () => fromSiteInFirefox(BRIDGE)],
    ['whether a page is their own, in Chrome', () => fromSiteInChrome({ action: 'own-page', user: 'alice' })],
    [
        "whether a page is their own, through Firefox's relay",
        () => fromSiteInFirefox({ action: 'own-page', user: 'alice' }),
    ],
    ['their own words, in Chrome', () => fromSiteInChrome({ action: 'own-words', ids: ['t1_a'] })],
    ["their own words, through Firefox's relay", () => fromSiteInFirefox({ action: 'own-words', ids: ['t1_a'] })],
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

// The site's two asks (3b): the store read by id alone, and only known removals
// with something to show, of the page shown, handed over, only to a
// www.reveddit.com page in this browser's own identity while copies are kept
describe("the site's asks for copies of removed comments and posts", () => {
    const NOW = Date.now()
    const record = (id, changes = {}) => ({
        id,
        post: POST,
        parent: POST,
        subreddit: 'pics',
        author: 'someone',
        created: NOW - 60000,
        html: '<p>Words</p>',
        seen: NOW - 1000,
        ...changes,
    })
    const postRecord = (id, changes = {}) => ({
        id,
        subreddit: 'pics',
        author: 'someone',
        created: NOW - 60000,
        title: `Title of ${id}`,
        html: '<p>Post words</p>',
        seen: NOW - 1000,
        ...changes,
    })
    // What's never handed over: an ordinary copy, one missing and not known
    // removed, a bare record of its author's deletion (held up by a reply's
    // copy) and a removal kept with no words, whoever made it. Of posts, an
    // ordinary copy, and one under Reddit's banner alone, which it shows while
    // holding a post for review too.
    const NEVER = ['t1_plain', 't1_gone', 't1_bare', 't1_blank', 't1_wiped', 't3_plain', 't3_banner']
    beforeEach(async () => {
        await store.clearArchive()
        await store.keepComments([
            record('t1_removed'),
            record('t1_plain'),
            record('t1_gone'),
            record('t1_bare'),
            record('t1_under', { parent: 't1_bare', html: '<p>A reply</p>' }),
            record('t1_blank', { html: '' }),
            record('t1_wiped', { html: '' }),
        ])
        await store.showCopies(POST, ['t1_removed', 't1_blank'], NOW, 'thread')
        await store.showCopies(POST, ['t1_wiped'], NOW, 'thread', new Map([['t1_wiped', true]]))
        await store.showCopies(POST, ['t1_gone'], NOW)
        await store.dropCopies(POST, ['t1_bare'], NOW)
        // Removals of the same person in another community's thread, of one
        // kept only while its author was watched, in this thread, and of an
        // account deleted before it was read, in a third community's thread
        await store.keepComments([record('t1_elsewhere', { post: 't3_other', parent: 't3_other', subreddit: 'funny' })])
        await store.keepComments([record('t1_watched', { author: 'Watched' })], new Map(), 'watch')
        await store.keepComments([
            record('t1_ghost', { post: 't3_ghost', parent: 't3_ghost', subreddit: 'news', author: '[deleted]' }),
        ])
        await store.showCopies('t3_other', ['t1_elsewhere'], NOW, 'thread')
        await store.showCopies(POST, ['t1_watched'], NOW, 'check')
        await store.showCopies('t3_ghost', ['t1_ghost'], NOW, 'thread')
        // And of posts: this thread's own, one more in this community, kept with
        // its title alone, one in another that Reddit removed, with its title
        // and link, and one kept only while its author was watched
        await store.keepPosts(
            [
                postRecord(POST),
                postRecord('t3_plain'),
                postRecord('t3_banner'),
                postRecord('t3_titled', { html: '' }),
                postRecord('t3_reddits', { subreddit: 'funny', html: '', link: 'https://example.com/story' }),
            ],
            'thread',
        )
        await store.keepPosts([postRecord('t3_watched', { author: 'Watched' })], 'watch')
        await store.showPost(POST, true, NOW)
        await store.showPost('t3_titled', true, NOW)
        await store.showPost('t3_watched', true, NOW, 'check')
        await store.showPost('t3_banner', false, NOW)
        await store.showRedditPost('t3_reddits', { edited: 0, title: true }, NOW, 'thread')
        for (const value of Object.values(store)) if (vi.isMockFunction(value)) value.mockClear()
    })
    afterEach(() => {
        globalThis.__BUILT_FOR__ = 'firefox'
        chrome.extension.inIncognitoContext = false
    })

    it('are the only messages from the site that may touch the store', () => {
        expect(SITE_ACTIONS).toEqual(['local-copies', 'local-copy'])
    })

    const paths = [
        ['in Chrome', message => fromSiteInChrome(message)],
        ['through the relay', message => fromSiteInFirefox(message)],
    ]
    it.each(paths)('list only the known removals, %s, reading the store by id alone', async (_, send) => {
        expect(await send({ action: 'local-copies', ids: ['t1_removed', ...NEVER, POST, 't1_under'] })).toEqual({
            ok: true,
            ids: ['t1_removed', POST],
        })
        expect(storeCalls()).toEqual(['removedCopiesOf'])
    })

    it.each(paths)('give the words of a known removal alone, %s', async (_, send) => {
        expect(await send({ action: 'local-copy', id: 't1_removed' })).toMatchObject({
            ok: true,
            copy: { id: 't1_removed', author: 'someone', html: '<p>Words</p>' },
        })
        expect(await send({ action: 'local-copy', id: POST })).toMatchObject({
            ok: true,
            copy: { id: POST, author: 'someone', title: `Title of ${POST}`, html: '<p>Post words</p>' },
        })
        const others = ['t1_under', 't1_elsewhere', 't1_watched', 't3_titled', 't3_reddits', 't3_watched']
        for (const id of [...NEVER, ...others]) {
            expect(await send({ action: 'local-copy', id }), id).toEqual({ ok: false, error: 'not_found' })
        }
        expect(storeCalls()).toEqual(['removedCopiesOf'])
    })

    // Each page names only what it shows: a thread its own removals, with its
    // own post, a person's page theirs from any thread, a community's its own. A
    // copy kept only while watching shows only on its author's page, as on the
    // removals page: not in its thread, nor its community's.
    const TEXTLESS = { linkOnly: ['t3_reddits'], titleOnly: ['t3_titled'] }
    const OTHERS = ['t1_watched', 't1_ghost', 't3_titled', 't3_reddits', 't3_watched']
    const ALL = ['t1_removed', 't1_elsewhere', POST, ...OTHERS, ...NEVER]
    const pages = [
        ['a thread', SITE, ['t1_removed', POST]],
        [
            "a person's page",
            'https://www.reveddit.com/y/SomeOne/',
            ['t1_removed', 't1_elsewhere', POST, 't3_titled', 't3_reddits'],
        ],
        ["a watched person's page", 'https://www.reveddit.com/y/watched/comments/', ['t1_watched', 't3_watched']],
        ["a watched person's thread", 'https://www.reveddit.com/v/pics/comments/watched/a_title/', []],
        ["a community's page", 'https://www.reveddit.com/v/Funny/comments/', ['t1_elsewhere', 't3_reddits']],
        ["a watched person's community", 'https://www.reveddit.com/v/pics/', ['t1_removed', POST, 't3_titled']],
    ]
    const at = [
        ['in Chrome', (message, url) => fromSiteInChrome(message, { url, tab: { ...SITE_TAB, url }, frameId: 0 })],
        ['through the relay', (message, url) => fromSiteInFirefox(message, { ...SITE_TAB, url })],
    ]
    describe.each(at)('%s', (_, send) => {
        it.each(pages)('give %s only its own', async (_, url, own) => {
            const textless = Object.entries(TEXTLESS).filter(([, [id]]) => own.includes(id))
            expect(await send({ action: 'local-copies', ids: ALL }, url)).toEqual({
                ok: true,
                ids: own,
                ...Object.fromEntries(textless),
            })
            for (const id of ALL) {
                const answer = await send({ action: 'local-copy', id }, url)
                if (own.includes(id)) expect(answer, id).toMatchObject({ ok: true, copy: { id } })
                else expect(answer, id).toEqual({ ok: false, error: 'not_found' })
            }
            expect(storeCalls()).toEqual(['removedCopiesOf'])
        })

        it.each([
            ['the home page', 'https://www.reveddit.com/'],
            ['a search', 'https://www.reveddit.com/search/?q=t1_removed'],
            ['the info page', 'https://www.reveddit.com/info/?id=t1_removed'],
            ['a page of several communities', 'https://www.reveddit.com/v/pics+funny/comments/'],
            ['the privacy page', 'https://www.reveddit.com/about/extension-privacy/'],
            // Every deleted account's name, from every thread
            ["a deleted account's page", 'https://www.reveddit.com/y/[deleted]/'],
            ["a deleted account's page, its name escaped", 'https://www.reveddit.com/user/%5Bdeleted%5D/comments/'],
        ])('give %s nothing, reading nothing', async (_, url) => {
            expect(await send({ action: 'local-copies', ids: ALL }, url)).toEqual({ ok: true, ids: [] })
            for (const id of ALL) {
                expect(await send({ action: 'local-copy', id }, url), id).toEqual({ ok: false, error: 'not_found' })
            }
            expect(storeCalls()).toEqual([])
        })

        // A subreddit's id, a person's and a message's, alone or beside a
        // comment's that would be answered
        it('refuse an ask for anything but comments and posts, reading nothing', async () => {
            for (const id of ['t5_2qh0u', 't2_abc', 't4_abc']) {
                expect(await send({ action: 'local-copies', ids: ['t1_removed', id] }, SITE), id).toEqual({
                    ok: false,
                    error: 'bad_request',
                })
                expect(await send({ action: 'local-copy', id }, SITE), id).toEqual({ ok: false, error: 'bad_request' })
            }
            expect(storeCalls()).toEqual([])
        })
    })

    // Chrome's sender.url stays the address the page loaded at, while the tab's
    // follows the site's pushState: the tab's is the page shown. A frame's ask
    // goes by no page.
    it('go by the tab’s address in Chrome, and give a frame nothing', async () => {
        const away = 'https://www.reveddit.com/v/funny/comments/other/a_title/'
        const ask = { action: 'local-copies', ids: ALL }
        expect(await fromSiteInChrome(ask, { url: SITE, tab: { ...SITE_TAB, url: away }, frameId: 0 })).toEqual({
            ok: true,
            ids: ['t1_elsewhere'],
        })
        const post = 'https://www.reveddit.com/v/funny/comments/reddits/a_title/'
        expect(await fromSiteInChrome(ask, { url: SITE, tab: { ...SITE_TAB, url: post }, frameId: 0 })).toEqual({
            ok: true,
            ids: ['t3_reddits'],
            linkOnly: ['t3_reddits'],
        })
        store.removedCopiesOf.mockClear()
        expect(await fromSiteInChrome(ask, { url: SITE, tab: SITE_TAB, frameId: 2 })).toEqual({ ok: true, ids: [] })
        expect(
            await fromSiteInChrome({ action: 'local-copy', id: 't1_removed' }, { url: SITE, tab: SITE_TAB }),
        ).toEqual({
            ok: false,
            error: 'not_found',
        })
        expect(storeCalls()).toEqual([])
    })

    // Another identity, and keeping off, which browsers keep from a site: the
    // answer of a page with nothing kept, with nothing read
    const silent = [
        ['a Firefox private window', message => fromSiteInFirefox(message, { ...SITE_TAB, incognito: true })],
        [
            'a Firefox container tab',
            message => fromSiteInFirefox(message, { ...SITE_TAB, cookieStoreId: 'firefox-container-1' }),
        ],
        [
            'a Chrome or Edge incognito tab',
            message => {
                globalThis.__BUILT_FOR__ = 'chrome'
                return fromSiteInChrome(message, { url: SITE, tab: { ...SITE_TAB, incognito: true }, frameId: 0 })
            },
        ],
        [
            "Chrome's incognito copy",
            message => {
                globalThis.__BUILT_FOR__ = 'chrome'
                chrome.extension.inIncognitoContext = true
                return fromSiteInChrome(message)
            },
        ],
        [
            'the site while keeping copies is off, though copies stay',
            message => {
                __resetStorage({}, { [ARCHIVE_SETTINGS_KEY]: { on: false, days: 30, resetAt: 1 } })
                _resetArchiveBackground()
                return fromSiteInFirefox(message)
            },
        ],
    ]
    // Asks that find a copy on this page, asks that don't, and one that's for
    // neither a comment nor a post
    const ASKS = [
        { action: 'local-copies', ids: ALL },
        { action: 'local-copy', id: 't1_removed' },
        { action: 'local-copy', id: POST },
        { action: 'local-copy', id: 't1_plain' },
        { action: 'local-copy', id: 't5_2qh0u' },
    ]
    it.each(silent)('answer %s as a page with nothing kept, reading nothing', async (_, send) => {
        const answers = []
        for (const message of ASKS) answers.push(await send(message))
        expect(storeCalls()).toEqual([])
        // The same as a thread here with none of its removals kept, on either path
        const NOTHING_KEPT = 'https://www.reveddit.com/v/pics/comments/zzz999/a_title/'
        __resetStorage({}, { [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: 0 } })
        _resetArchiveBackground()
        globalThis.__BUILT_FOR__ = 'firefox'
        chrome.extension.inIncognitoContext = false
        for (const [, path] of at) {
            const expected = []
            for (const message of ASKS) expected.push(await path(message, NOTHING_KEPT))
            expect(answers).toEqual(expected)
        }
        expect(answers).toEqual([
            { ok: true, ids: [] },
            { ok: false, error: 'not_found' },
            { ok: false, error: 'not_found' },
            { ok: false, error: 'not_found' },
            { ok: false, error: 'bad_request' },
        ])
    })

    const OFF_WWW = 'https://reveddit.com/v/pics/comments/abc123/a_title/'
    const refused = [
        [
            'a reveddit.com page off www, in Chrome',
            message => fromSiteInChrome(message, { url: OFF_WWW, tab: { ...SITE_TAB, url: OFF_WWW } }),
        ],
        [
            'a reveddit.com page off www, through the relay',
            message => fromSiteInFirefox(message, { ...SITE_TAB, url: OFF_WWW }),
        ],
        [
            'a Reddit tab',
            message =>
                fromSiteInFirefox(message, {
                    ...SITE_TAB,
                    url: 'https://www.reddit.com/r/pics/comments/abc123/a_title/',
                }),
        ],
        [
            'another extension',
            message => fromSiteInChrome(message, { id: 'another-extension', url: SITE, tab: SITE_TAB, frameId: 0 }),
        ],
    ]
    it.each(refused)('refuse %s, reading nothing', async (_, send) => {
        for (const message of [
            { action: 'local-copies', ids: ['t1_removed'] },
            { action: 'local-copy', id: 't1_removed' },
        ]) {
            const answer = await send(message)
            expect(answer).toMatchObject({ ok: false, error: 'forbidden' })
            expect(JSON.stringify(answer)).not.toMatch(/t1_removed|Words|someone/)
        }
        expect(storeCalls()).toEqual([])
    })
})
