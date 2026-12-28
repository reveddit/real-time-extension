// Every message to the personal archive passes one guard (archive-background.ts).
// From a page it must come from a www, old or sh reddit tab's top frame in this
// browser's own identity: not a Firefox private window or container, which
// share this background and its database, not reveddit.com, not another
// Reddit address or site and not a frame. The extension's own pages may read the usage line and clear, with or
// without a tab; the removals page's own messages, its removals, forgetting,
// a grey copy's check, the people watched (Step 4) and a thread as kept (3a),
// need its tab in this browser's own identity.
// The popup, which has no tab, names the one it opened over for a watch's
// start and its count of new removals: that tab must be active and of this
// browser's own identity.
// Chrome's incognito copy, whose database is its own and empty,
// answers nothing. A tab's comments are kept only under the thread it shows,
// or the one it just left, and never move a kept comment to another post. Its
// post, read live at its top, is kept only with a save that names it, under the
// thread the tab shows.
// Where a private window's or container's tab goes isn't noted at all.
//
// A community's comment page (archive-listing.ts) has old reddit's markup only on
// www and old reddit: its messages come from there, bound to that community.
// Its pages of posts (archive-posts.ts) are on www, old and sh reddit, their
// saves bound to that community the same way, and its new posts alone are
// judged (archive-new-posts.ts): their gaps, copies and checks come only from
// a tab showing that community's new posts, and name only its posts.
// A person's profile page (archive-profile.ts) is on www, old and sh reddit:
// its saves and drops are bound to that person, kept only while the profiles
// switch is on and never from the reader's own, and its state says which. Its
// comments tab and posts tab sorted new alone are judged
// (archive-profile-judge.ts): their gaps, copies and checks come only from a
// tab showing that tab of that person in order of time, and name only their
// items of its kind.
//
// Each row is one sender, or one way a batch meets the tab's threads. Add a row
// for a new kind of sender, and a new message to ARCHIVE_PAGE_ACTIONS.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage, __getLocalStorage, makeStorageArea } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { THREAD, OTHER_THREAD, POST, OTHER_POST } from '../reddit-markup.js'
import { ARCHIVE_PAGE_ACTIONS, MAX_ASKED, MAX_KEPT_HTML, MAX_KEPT_POST_HTML } from '../../src/src/archive-messages'
import { ARCHIVE_SETTINGS_KEY } from '../../src/src/storage'
import {
    _resetArchiveBackground,
    _archiveLimits,
    noteTabAddress,
    ASKED_PER_MINUTE,
} from '../../src/src/archive-background'
import { archiveUsage, clearArchive, closeArchiveStore } from '../../src/src/archive-store'

const WWW = 'https://www.reddit.com'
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
// A thread's post as its page read it live (archive-posts.ts)
const postRecord = (changes = {}) => ({
    id: POST,
    subreddit: 'pics',
    author: 'op',
    created: NOW - 120000,
    title: 'Why did the Romans build roads?',
    html: '<p>Text</p>',
    link: 'https://example.com/story',
    score: 7,
    seen: NOW - 1000,
    ...changes,
})
const MESSAGES = {
    'archive-state': { action: 'archive-state' },
    'archive-save': { action: 'archive-save', comments: [record('t1_a')], post: POST, posts: [postRecord()] },
    'archive-show': { action: 'archive-show', post: POST, ids: ['t1_a'] },
    'archive-drop': { action: 'archive-drop', post: POST, ids: ['t1_a'] },
    'archive-kept': { action: 'archive-kept', post: POST },
    'archive-check': { action: 'archive-check', post: POST, ids: ['t1_a'] },
    'archive-invite': { action: 'archive-invite', answer: 'no' },
    'archive-open-removals': { action: 'archive-open-removals', community: 'pics' },
    'archive-listing-save': {
        action: 'archive-listing-save',
        community: 'pics',
        comments: [record('t1_a', POST, { parent: '' })],
    },
    'archive-listing-gaps': {
        action: 'archive-listing-gaps',
        community: 'pics',
        listed: [
            { id: 't1_c', created: NOW - 60000 },
            { id: 't1_b', created: NOW - 120000 },
        ],
        renderedAt: NOW,
        first: true,
    },
    'archive-listing-show': { action: 'archive-listing-show', community: 'pics', ids: ['t1_a'], unsettled: true },
    'archive-listing-check': { action: 'archive-listing-check', community: 'pics', ids: ['t1_a'] },
    'archive-listing-drop': { action: 'archive-listing-drop', community: 'pics', ids: ['t1_a'] },
    'archive-posts-save': { action: 'archive-posts-save', community: 'pics', from: 'new', posts: [postRecord()] },
    'archive-post-show': { action: 'archive-post-show', post: POST, removed: true },
    'archive-post-drop': { action: 'archive-post-drop', post: POST },
    'archive-posts-gaps': {
        action: 'archive-posts-gaps',
        community: 'pics',
        listed: [
            { id: 't3_c', created: NOW - 60000 },
            { id: 't3_b', created: NOW - 120000 },
        ],
        renderedAt: NOW,
    },
    'archive-posts-show': { action: 'archive-posts-show', community: 'pics', ids: [POST], unsettled: true },
    'archive-posts-check': { action: 'archive-posts-check', community: 'pics', ids: [POST] },
    'archive-profile-save': {
        action: 'archive-profile-save',
        owner: 'someone',
        comments: [record('t1_a', POST, { parent: '' })],
        posts: [postRecord({ author: 'someone' })],
        titles: { [POST]: 'Why did the Romans build roads?' },
    },
    'archive-profile-drop': { action: 'archive-profile-drop', owner: 'someone', ids: ['t1_a'] },
    'archive-profile-gaps': {
        action: 'archive-profile-gaps',
        owner: 'someone',
        kind: 'comments',
        listed: [{ id: 't1_c', created: NOW - 60000 }],
        renderedAt: NOW,
        first: true,
    },
    'archive-profile-show': {
        action: 'archive-profile-show',
        owner: 'someone',
        kind: 'comments',
        ids: ['t1_a'],
        unsettled: true,
    },
    'archive-profile-check': { action: 'archive-profile-check', owner: 'someone', kind: 'comments', ids: ['t1_a'] },
}
const FORBIDDEN = { ok: false, error: 'forbidden' }
// A community's comment page, and the address each message comes from
const LISTING = '/r/pics/comments/'
const LISTING_ACTIONS = ARCHIVE_PAGE_ACTIONS.filter(action => action.startsWith('archive-listing-'))
// And its page of new posts: saved from any of its pages of posts, judged on
// its new posts alone
const POSTS_PAGE = '/r/pics/new/'
const POSTS_ACTIONS = ['archive-posts-save']
const NEW_POSTS_ACTIONS = ARCHIVE_PAGE_ACTIONS.filter(
    action => action.startsWith('archive-posts-') && !POSTS_ACTIONS.includes(action),
)
// And a person's profile page: saved from any of its tabs, its comments
// judged on its comments tab, which isn't sorted or is sorted new
const PROFILE = '/user/someone/comments/'
const PROFILE_ACTIONS = ARCHIVE_PAGE_ACTIONS.filter(action => action.startsWith('archive-profile-'))
const PROFILE_SAVE_ACTIONS = ['archive-profile-save', 'archive-profile-drop']
const PROFILE_JUDGE_ACTIONS = PROFILE_ACTIONS.filter(action => !PROFILE_SAVE_ACTIONS.includes(action))
const THREAD_ACTIONS = ARCHIVE_PAGE_ACTIONS.filter(
    action =>
        !LISTING_ACTIONS.includes(action) &&
        !action.startsWith('archive-posts-') &&
        !PROFILE_ACTIONS.includes(action),
)
const addressOf = action =>
    LISTING_ACTIONS.includes(action)
        ? LISTING
        : action.startsWith('archive-posts-')
          ? POSTS_PAGE
          : PROFILE_ACTIONS.includes(action)
            ? PROFILE
            : THREAD

// A tab's content script, as the browser describes it
const tabSender = (url, tab = {}, frameId = 0) => ({
    tab: { id: 5, url, incognito: false, cookieStoreId: 'firefox-default', ...tab },
    frameId,
    url,
})
const OPTIONS_PAGE = `chrome-extension://fakeid/src/options.html`
// The removals page, in a tab of its own
const REMOVALS_PAGE = `chrome-extension://fakeid/src/removals.html`
const removalsTab = (tab = {}) => ({
    url: REMOVALS_PAGE,
    tab: { id: 8, url: REMOVALS_PAGE, incognito: false, cookieStoreId: 'firefox-default', ...tab },
})
// The tabs the background opened
let opened

let background
beforeAll(async () => {
    background = await loadBackground()
})

beforeEach(async () => {
    __resetStorage({}, { [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: 0, profiles: true } })
    delete browserMock.storage.session
    chrome.extension.inIncognitoContext = false
    _resetArchiveBackground()
    opened = []
    browserMock.tabs.create = async options => {
        opened.push(options)
        return { id: 9 }
    }
    await clearArchive()
})

afterEach(() => {
    delete browserMock.tabs.create
    closeArchiveStore()
})

const kept = async () => (await archiveUsage()).comments
const keptPosts = async () => (await archiveUsage()).posts

describe('who may reach the personal archive', () => {
    // Each sender at the address its message comes from
    const refused = [
        ['a Firefox private window', path => tabSender(WWW + path, { incognito: true })],
        ['a Firefox container tab', path => tabSender(WWW + path, { cookieStoreId: 'firefox-container-1' })],
        ['a reveddit.com tab', path => tabSender('https://www.reveddit.com' + path)],
        ['another Reddit address', path => tabSender('https://chat.reddit.com' + path)],
        ['another site', path => tabSender('https://example.com' + path)],
        ['a frame inside a Reddit tab', path => tabSender(WWW + path, {}, 3)],
        ['a message with no tab or page', () => ({})],
    ]
    const cases = refused.flatMap(([who, sender]) =>
        ARCHIVE_PAGE_ACTIONS.map(action => [action, who, sender(addressOf(action))]),
    )

    it.each(cases)('refuses %s from %s, and keeps nothing', async (action, _, sender) => {
        expect(await background.send(MESSAGES[action], sender)).toEqual(FORBIDDEN)
        expect(await kept()).toBe(0)
        expect(await keptPosts()).toBe(0)
    })

    // sh.reddit.com is new reddit for an account set to old reddit
    it.each(THREAD_ACTIONS)('takes %s from a www, an old reddit and an sh reddit tab', async action => {
        for (const host of [WWW, 'https://old.reddit.com', 'https://sh.reddit.com']) {
            expect(await background.send(MESSAGES[action], tabSender(host + THREAD))).toMatchObject({ ok: true })
        }
    })

    // sh reddit serves new reddit's markup, which lists no community's comments.
    // Each refused address is a tab of its own, which never showed the page.
    it.each(LISTING_ACTIONS)(
        'takes %s from a www and an old reddit comment page, and from no other page',
        async action => {
            for (const host of [WWW, 'https://old.reddit.com']) {
                expect(await background.send(MESSAGES[action], tabSender(host + LISTING))).toMatchObject({ ok: true })
            }
            const others = [
                'https://sh.reddit.com' + LISTING,
                WWW + THREAD,
                WWW + '/r/news/comments/',
                WWW + '/r/all/comments/',
                WWW + '/r/pics+news/comments/',
                WWW + '/r/pics/',
                WWW + '/r/pics/comments/?limit=100',
            ]
            for (const [i, address] of others.entries()) {
                const answer = await background.send(MESSAGES[action], tabSender(address, { id: 20 + i }))
                if (address.endsWith('?limit=100')) expect(answer).toMatchObject({ ok: true })
                else expect(answer).toEqual(FORBIDDEN)
            }
        },
    )

    // Each refused address is a tab of its own, which never showed the page
    it.each(POSTS_ACTIONS)(
        'takes %s from a www, an old reddit and an sh reddit page of posts, and from no other page',
        async action => {
            const pages = [
                '/r/pics/',
                '/r/pics/new/',
                '/r/Pics/hot/',
                '/r/pics/best/',
                '/r/pics/top/',
                '/r/pics/rising',
            ]
            for (const host of [WWW, 'https://old.reddit.com', 'https://sh.reddit.com']) {
                for (const page of pages) {
                    expect(await background.send(MESSAGES[action], tabSender(host + page))).toEqual({
                        ok: true,
                        kept: 1,
                    })
                }
            }
            const others = [
                WWW + THREAD,
                WWW + LISTING,
                WWW + '/r/news/new/',
                WWW + '/r/all/new/',
                WWW + '/r/popular/',
                WWW + '/r/pics+news/new/',
                WWW + '/r/pics/controversial/',
                WWW + '/user/someone/submitted/',
                'https://chat.reddit.com/r/pics/new/',
            ]
            for (const [i, address] of others.entries()) {
                expect(await background.send(MESSAGES[action], tabSender(address, { id: 20 + i }))).toEqual(FORBIDDEN)
            }
            expect(await keptPosts()).toBe(1)
        },
    )

    // Only the page of posts ordered by time is judged (Step 3d)
    it.each(NEW_POSTS_ACTIONS)(
        'takes %s from a www, an old reddit and an sh reddit new posts page, and from no other page',
        async action => {
            for (const host of [WWW, 'https://old.reddit.com', 'https://sh.reddit.com']) {
                for (const page of ['/r/pics/new/', '/r/Pics/new', '/r/pics/new/?after=t3_x']) {
                    expect(await background.send(MESSAGES[action], tabSender(host + page))).toMatchObject({ ok: true })
                }
            }
            const others = [
                WWW + '/r/pics/',
                WWW + '/r/pics/hot/',
                WWW + '/r/pics/top/',
                WWW + '/r/pics/rising/',
                WWW + THREAD,
                WWW + LISTING,
                WWW + '/r/news/new/',
                WWW + '/r/all/new/',
                WWW + '/r/pics+news/new/',
                WWW + '/user/someone/submitted/',
                'https://chat.reddit.com/r/pics/new/',
            ]
            for (const [i, address] of others.entries()) {
                expect(await background.send(MESSAGES[action], tabSender(address, { id: 20 + i }))).toEqual(FORBIDDEN)
            }
        },
    )

    // Each refused address is a tab of its own, which never showed the page
    it.each(PROFILE_SAVE_ACTIONS)(
        'takes %s from a www, an old reddit and an sh reddit profile page, and from no other page',
        async action => {
            const pages = [
                '/user/someone/',
                '/user/SomeOne/comments/',
                '/user/someone/submitted/',
                '/user/someone/overview',
                '/u/someone/',
                '/user/someone/comments/?sort=new',
            ]
            for (const host of [WWW, 'https://old.reddit.com', 'https://sh.reddit.com']) {
                for (const page of pages) {
                    expect(await background.send(MESSAGES[action], tabSender(host + page))).toMatchObject({ ok: true })
                }
            }
            const others = [
                WWW + THREAD,
                WWW + LISTING,
                WWW + POSTS_PAGE,
                WWW + '/user/other/comments/',
                WWW + '/user/someone/saved/',
                WWW + '/user/someone/comments/abc123/a_post_on_a_profile/',
                WWW + '/user/me/',
                'https://chat.reddit.com/user/someone/',
            ]
            for (const [i, address] of others.entries()) {
                expect(await background.send(MESSAGES[action], tabSender(address, { id: 20 + i }))).toEqual(FORBIDDEN)
            }
        },
    )

    it.each(PROFILE_JUDGE_ACTIONS)(
        'takes %s from the person’s comments tab in order of time, on www, old and sh reddit, and from no other page',
        async action => {
            const pages = [
                '/user/someone/comments/',
                '/user/SomeOne/comments',
                '/user/someone/comments/?sort=new',
                '/u/someone/comments/?sort=NEW&t=all',
            ]
            for (const host of [WWW, 'https://old.reddit.com', 'https://sh.reddit.com']) {
                for (const page of pages) {
                    expect(await background.send(MESSAGES[action], tabSender(host + page))).toMatchObject({ ok: true })
                }
            }
            const others = [
                WWW + '/user/someone/',
                WWW + '/user/someone/overview/',
                WWW + '/user/someone/submitted/?sort=new',
                WWW + '/user/someone/comments/?sort=top',
                WWW + '/user/someone/comments/?sort=',
                WWW + '/user/other/comments/',
                WWW + THREAD,
                WWW + LISTING,
                WWW + POSTS_PAGE,
                'https://chat.reddit.com/user/someone/comments/',
            ]
            for (const [i, address] of others.entries()) {
                expect(await background.send(MESSAGES[action], tabSender(address, { id: 20 + i }))).toEqual(FORBIDDEN)
            }
            // A posts tab sorted new takes its posts alone
            const posts = { ...MESSAGES[action], kind: 'posts' }
            if (posts.listed) posts.listed = [{ id: 't3_c', created: NOW - 60000 }]
            if (posts.ids) posts.ids = [POST]
            expect(await background.send(posts, tabSender(WWW + '/user/someone/submitted/?sort=new'))).toMatchObject({
                ok: true,
            })
            expect(await background.send(posts, tabSender(WWW + '/user/someone/submitted/', { id: 31 }))).toEqual(
                FORBIDDEN,
            )
            expect(await background.send(MESSAGES[action], tabSender(WWW + '/user/someone/submitted/?sort=new'))).toEqual(
                FORBIDDEN,
            )
        },
    )

    // Chrome's own frame for a page being left or put in the back/forward
    // cache: another frameId, and a tab that shows the next site already. No
    // more than that comes with it (tests/e2e/archive.test.js has a real one).
    const leaving = (documentLifecycle, url = WWW + THREAD) => ({
        tab: { id: 5, url: 'https://example.com/', incognito: false, cookieStoreId: 'firefox-default' },
        frameId: 2,
        documentLifecycle,
        url,
    })

    it.each(['pending_deletion', 'cached'])(
        'takes the last batch of a Reddit page left for another site (%s)',
        async lifecycle => {
            expect(await background.send(MESSAGES['archive-save'], leaving(lifecycle))).toEqual({ ok: true, kept: 1 })
        },
    )

    it('refuses a page Chrome is prerendering, a frame inside a page, and another site being left', async () => {
        const senders = [
            leaving('prerender'),
            { ...tabSender(WWW + THREAD, {}, 3), documentLifecycle: 'active' },
            leaving('pending_deletion', 'https://example.com' + THREAD),
        ]
        for (const sender of senders) {
            for (const action of ARCHIVE_PAGE_ACTIONS)
                expect(await background.send(MESSAGES[action], sender)).toEqual(FORBIDDEN)
        }
        expect(await kept()).toBe(0)
    })

    it('answers the options page with and without a tab, as Firefox and Android send it', async () => {
        await background.send(MESSAGES['archive-save'], tabSender(WWW + THREAD))
        for (const sender of [{ url: OPTIONS_PAGE }, { url: OPTIONS_PAGE, tab: { id: 2, url: 'about:addons' } }]) {
            expect(await background.send({ action: 'archive-usage' }, sender)).toMatchObject({ ok: true, comments: 1 })
        }
        expect(await background.send({ action: 'archive-clear' }, { url: OPTIONS_PAGE, tab: { id: 2 } })).toEqual({
            ok: true,
        })
        expect(await kept()).toBe(0)
    })

    it('clears the copies even when the setting can’t be written, and says the clear failed', async () => {
        await background.send(MESSAGES['archive-save'], tabSender(WWW + THREAD))
        const set = vi.spyOn(browserMock.storage.local, 'set').mockRejectedValueOnce(new Error('disk'))
        try {
            expect(await background.send({ action: 'archive-clear' }, { url: OPTIONS_PAGE })).toMatchObject({
                ok: false,
            })
        } finally {
            set.mockRestore()
        }
        expect(await kept()).toBe(0)
    })

    it("refuses the extension pages' messages from a Reddit tab, and a tab's from the extension pages", async () => {
        await background.send(MESSAGES['archive-save'], tabSender(WWW + THREAD))
        for (const action of [
            'archive-usage',
            'archive-clear',
            'archive-removals',
            'archive-forget',
            'archive-new-removals',
            'archive-removals-check',
            'archive-thread',
        ]) {
            expect(
                await background.send(
                    { action, ids: ['t1_a'], id: 't1_a', tabId: 5, post: POST },
                    tabSender(WWW + THREAD),
                ),
            ).toEqual(FORBIDDEN)
        }
        expect(
            await background.send(
                { action: 'archive-watch', op: 'start', name: 'someone', tabId: 5 },
                tabSender(WWW + THREAD),
            ),
        ).toEqual(FORBIDDEN)
        expect(__getLocalStorage().archive_watched).toBeUndefined()
        for (const action of ARCHIVE_PAGE_ACTIONS) {
            expect(await background.send(MESSAGES[action], { url: OPTIONS_PAGE })).toEqual(FORBIDDEN)
        }
        expect(await kept()).toBe(1)
    })

    it("answers nothing in Chrome's incognito copy, and tells its options page where the copies are", async () => {
        chrome.extension.inIncognitoContext = true
        for (const action of ARCHIVE_PAGE_ACTIONS) {
            expect(await background.send(MESSAGES[action], tabSender(WWW + addressOf(action)))).toEqual(FORBIDDEN)
        }
        expect(await background.send({ action: 'archive-usage' }, { url: OPTIONS_PAGE })).toEqual({
            ok: false,
            incognito: true,
        })
        expect(await background.send({ action: 'archive-clear' }, { url: OPTIONS_PAGE })).toEqual(FORBIDDEN)
    })

    // Its state says only whether a thread offers it, and the offer's answer is taken
    it('keeps nothing, and fills nothing in, while the archive is off', async () => {
        __resetStorage({}, { [ARCHIVE_SETTINGS_KEY]: { on: false } })
        _resetArchiveBackground()
        // The note's link opens the removals page, which offers it too
        const offering = {
            'archive-state': { ok: false, error: 'off', invite: true },
            'archive-invite': { ok: true },
            'archive-open-removals': { ok: true },
        }
        for (const action of ARCHIVE_PAGE_ACTIONS) {
            expect(await background.send(MESSAGES[action], tabSender(WWW + addressOf(action)))).toEqual(
                offering[action] || { ok: false, error: 'off' },
            )
        }
        expect(await kept()).toBe(0)
        expect(await keptPosts()).toBe(0)
    })
})

describe('the removals page, and the link that opens it', () => {
    const removed = async () => {
        await background.send(MESSAGES['archive-save'], tabSender(WWW + THREAD))
        await background.send({ action: 'archive-show', post: POST, ids: ['t1_a'] }, tabSender(WWW + THREAD))
    }

    it("answers it in a tab of this browser's own identity", async () => {
        await removed()
        expect(await background.send({ action: 'archive-removals' }, removalsTab())).toMatchObject({
            ok: true,
            communities: [{ name: 'pics', removed: 1, unconfirmed: 0 }],
            total: 1,
        })
        // And a thread as kept (3a), from the store alone
        expect(await background.send({ action: 'archive-thread', post: POST }, removalsTab())).toMatchObject({
            ok: true,
            subreddit: 'pics',
            title: 'Why did the Romans build roads?',
            comments: [{ id: 't1_a', parent: POST, removedAt: expect.any(Number), html: '<p>Words</p>' }],
            checks: true,
        })
        expect(await background.send({ action: 'archive-forget', ids: ['t1_a'] }, removalsTab())).toEqual({
            ok: true,
            forgotten: 1,
        })
        expect(await kept()).toBe(0)
    })

    // Open threads take the copies down as clearing takes them, never as an
    // author's deletion, and hear nothing when nothing was forgotten
    it('tells Reddit tabs what it forgot, by id and by community, never as deleted', async () => {
        const told = []
        const query = vi.spyOn(browserMock.tabs, 'query').mockResolvedValue([{ id: 7, url: WWW + THREAD }])
        const send = vi.spyOn(browserMock.tabs, 'sendMessage').mockImplementation(async (id, message) => {
            told.push([id, message])
        })
        try {
            await removed()
            expect(await background.send({ action: 'archive-forget', ids: ['t1_never'] }, removalsTab())).toEqual({
                ok: true,
                forgotten: 0,
            })
            expect(await background.send({ action: 'archive-forget', community: 'news' }, removalsTab())).toEqual({
                ok: true,
                forgotten: 0,
            })
            expect(await background.send({ action: 'archive-forget', ids: ['t1_a'] }, removalsTab())).toEqual({
                ok: true,
                forgotten: 1,
            })
            await vi.waitFor(() => expect(told).toHaveLength(1))
            // The thread's post with it (Step 3)
            await removed()
            expect(await background.send({ action: 'archive-forget', community: 'pics' }, removalsTab())).toEqual({
                ok: true,
                forgotten: 2,
            })
            await vi.waitFor(() => expect(told).toHaveLength(2))
        } finally {
            query.mockRestore()
            send.mockRestore()
        }
        expect(told).toEqual([
            [7, { action: 'archive-forgotten', ids: ['t1_a'] }],
            [7, { action: 'archive-forgotten', ids: ['t1_a', POST] }],
        ])
    })

    // Step 3: a post's copy is listed and forgotten as a comment's is
    it('lists a removed post with the comments, and forgets its copy by its id, telling Reddit tabs', async () => {
        const told = []
        const query = vi.spyOn(browserMock.tabs, 'query').mockResolvedValue([{ id: 7, url: WWW + THREAD }])
        const send = vi.spyOn(browserMock.tabs, 'sendMessage').mockImplementation(async (id, message) => {
            told.push([id, message])
        })
        try {
            await removed()
            await background.send(MESSAGES['archive-post-show'], tabSender(WWW + THREAD))
            const listed = await background.send({ action: 'archive-removals' }, removalsTab())
            expect(listed).toMatchObject({ ok: true, communities: [{ name: 'pics', removed: 2, unconfirmed: 0 }], total: 2 })
            expect(listed.copies.find(copy => copy.id === POST)).toMatchObject({
                post: POST,
                title: 'Why did the Romans build roads?',
                link: 'https://example.com/story',
                how: 'thread',
            })
            expect(await background.send({ action: 'archive-forget', ids: [POST] }, removalsTab())).toEqual({
                ok: true,
                forgotten: 1,
            })
            await vi.waitFor(() => expect(told).toHaveLength(1))
        } finally {
            query.mockRestore()
            send.mockRestore()
        }
        expect(told).toEqual([[7, { action: 'archive-forgotten', ids: [POST] }]])
        expect(await keptPosts()).toBe(0)
        expect(await kept()).toBe(1)
    })

    // Off after copies were kept, it says they stay: posts alone count
    it('tells it while off that the copies kept stay, when only posts were kept', async () => {
        __resetStorage({}, { [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: NOW - 60 * 60 * 1000 } })
        _resetArchiveBackground()
        await background.send(MESSAGES['archive-posts-save'], tabSender(WWW + POSTS_PAGE))
        expect(await keptPosts()).toBe(1)
        expect(await kept()).toBe(0)
        __resetStorage({}, { [ARCHIVE_SETTINGS_KEY]: { on: false, days: 30, resetAt: NOW - 60 * 60 * 1000 } })
        _resetArchiveBackground()
        expect(await background.send({ action: 'archive-removals' }, removalsTab())).toEqual({
            ok: false,
            error: 'off',
            kept: true,
        })
    })

    it.each([
        ['a Firefox private window', { incognito: true }],
        ['a Firefox container tab', { cookieStoreId: 'firefox-container-1' }],
    ])('tells it in %s that private windows keep no copies, gives or forgets nothing and watches no one', async (_, tab) => {
        await removed()
        for (const message of [
            { action: 'archive-removals' },
            { action: 'archive-removals', author: 'someone' },
            { action: 'archive-forget', ids: ['t1_a'] },
            { action: 'archive-forget', community: 'pics' },
            { action: 'archive-forget', author: 'someone' },
            { action: 'archive-removals-check', id: 't1_a' },
            { action: 'archive-watch', op: 'list' },
            { action: 'archive-watch', op: 'start', name: 'someone' },
            { action: 'archive-watch', op: 'stop', name: 'someone' },
            { action: 'archive-thread', post: POST },
        ]) {
            expect(await background.send(message, removalsTab(tab))).toEqual({ ok: false, private: true })
        }
        expect(await kept()).toBe(1)
        expect(__getLocalStorage().archive_watched).toBeUndefined()
    })

    it("tells it in Chrome's incognito copy that private windows keep no copies, forgets nothing and watches no one", async () => {
        chrome.extension.inIncognitoContext = true
        expect(await background.send({ action: 'archive-removals' }, removalsTab())).toEqual({
            ok: false,
            private: true,
        })
        expect(await background.send({ action: 'archive-thread', post: POST }, removalsTab())).toEqual({
            ok: false,
            private: true,
        })
        expect(await background.send({ action: 'archive-forget', community: 'pics' }, removalsTab())).toEqual(FORBIDDEN)
        for (const message of [
            { action: 'archive-removals-check', id: 't1_a' },
            { action: 'archive-watch', op: 'list' },
            { action: 'archive-watch', op: 'start', name: 'someone' },
        ]) {
            expect(await background.send(message, removalsTab())).toEqual(FORBIDDEN)
        }
        expect(__getLocalStorage().archive_watched).toBeUndefined()
    })

    it('answers it with no tab nothing, as no page of its own', async () => {
        await removed()
        expect(await background.send({ action: 'archive-removals' }, { url: REMOVALS_PAGE })).toEqual(FORBIDDEN)
        expect(await background.send({ action: 'archive-forget', ids: ['t1_a'] }, { url: REMOVALS_PAGE })).toEqual(
            FORBIDDEN,
        )
        expect(
            await background.send({ action: 'archive-watch', op: 'start', name: 'someone' }, { url: REMOVALS_PAGE }),
        ).toEqual(FORBIDDEN)
        expect(await background.send({ action: 'archive-removals-check', id: 't1_a' }, { url: REMOVALS_PAGE })).toEqual(
            FORBIDDEN,
        )
        expect(await background.send({ action: 'archive-thread', post: POST }, { url: REMOVALS_PAGE })).toEqual(
            FORBIDDEN,
        )
        expect(await kept()).toBe(1)
        expect(__getLocalStorage().archive_watched).toBeUndefined()
    })

    // A grey copy's check reads Reddit: never while the archive is off
    it('checks nothing while the archive is off, and says whether checks are on', async () => {
        await removed()
        expect(await background.send({ action: 'archive-removals' }, removalsTab())).toMatchObject({ ok: true, checks: true })
        __resetStorage({}, { [ARCHIVE_SETTINGS_KEY]: { on: false, days: 30, resetAt: NOW - 60 * 60 * 1000 } })
        _resetArchiveBackground()
        expect(await background.send({ action: 'archive-removals-check', id: 't1_a' }, removalsTab())).toMatchObject({
            ok: false,
            error: 'off',
        })
    })

    it.each([
        ['a community not named as Reddit names one', { action: 'archive-removals', community: 'a b' }],
        ['a community that is a path', { action: 'archive-removals', community: '../options' }],
        ['a place before the first', { action: 'archive-removals', offset: -1 }],
        ['a place between two', { action: 'archive-removals', offset: 1.5 }],
        ['a place in words', { action: 'archive-removals', offset: '50' }],
        ['a forget of nothing named', { action: 'archive-forget' }],
        ['a forget of ids and a community at once', { action: 'archive-forget', ids: ['t1_a'], community: 'pics' }],
        ['a forget of ids not a list', { action: 'archive-forget', ids: 't1_a' }],
        ['a forget of an account', { action: 'archive-forget', ids: ['t2_someone'] }],
        ['a forget of every community', { action: 'archive-forget', community: '' }],
        ['a thread named by a comment', { action: 'archive-thread', post: 't1_a' }],
        ['a thread that is a path', { action: 'archive-thread', post: '../options' }],
        ['a thread not named', { action: 'archive-thread' }],
        ['a thread named twice', { action: 'archive-thread', post: [POST, POST] }],
    ])('refuses %s, and forgets nothing', async (_, message) => {
        await removed()
        expect(await background.send(message, removalsTab())).toEqual(FORBIDDEN)
        expect(await kept()).toBe(1)
    })

    it("opens from a Reddit tab's note for a community named as Reddit names one, or whole, and nothing else", async () => {
        expect(
            await background.send(
                { action: 'archive-open-removals', community: 'AskHistorians' },
                tabSender(WWW + THREAD),
            ),
        ).toEqual({
            ok: true,
        })
        expect(
            await background.send({ action: 'archive-open-removals', community: 'u_someone' }, tabSender(WWW + THREAD)),
        ).toEqual({
            ok: true,
        })
        // A profile's note, whose copies are of many communities
        expect(await background.send({ action: 'archive-open-removals' }, tabSender(WWW + PROFILE))).toEqual({
            ok: true,
        })
        expect(opened).toEqual([
            { url: 'chrome-extension://fakeidsrc/removals.html?sr=AskHistorians', active: true },
            { url: 'chrome-extension://fakeidsrc/removals.html?sr=u_someone', active: true },
            { url: 'chrome-extension://fakeidsrc/removals.html', active: true },
        ])
        for (const community of ['', 'a b', '../options.html', 'x'.repeat(40), 'pics&sr=news', 42, null]) {
            expect(
                await background.send({ action: 'archive-open-removals', community }, tabSender(WWW + THREAD)),
            ).toEqual(FORBIDDEN)
        }
        expect(opened).toHaveLength(3)
    })
})

// The popup has no tab of its own (the user's ask, 12-09): it names the one
// it opened over, which answers for it while active and in this browser's own
// identity, for a watch's start and for the count of the removals found since
// the removals page last showed them
describe('the popup, which names the tab it opened over', () => {
    const POPUP = { url: 'chrome-extension://fakeid/src/popup.html' }
    const PROFILE_TAB = { url: WWW + PROFILE, incognito: false, cookieStoreId: 'firefox-default' }
    // The tabs as tabs.get finds them
    const TABS = {
        3: { id: 3, active: true, ...PROFILE_TAB },
        4: { id: 4, active: false, ...PROFILE_TAB },
        5: { id: 5, active: true, ...PROFILE_TAB, incognito: true },
        6: { id: 6, active: true, ...PROFILE_TAB, cookieStoreId: 'firefox-container-1' },
    }
    beforeEach(() => {
        browserMock.tabs.get = async id => {
            if (!(id in TABS)) throw new Error(`No tab with id: ${id}.`)
            return TABS[id]
        }
    })
    afterEach(() => {
        delete browserMock.tabs.get
    })
    const start = tabId => background.send({ action: 'archive-watch', op: 'start', name: 'someone', tabId }, POPUP)
    const count = tabId => background.send({ action: 'archive-new-removals', tabId }, POPUP)
    const seenAt = () => __getLocalStorage().archive_removals_seen
    // A comment removed, as a thread showed it, and a post
    const removedNow = async () => {
        await background.send(MESSAGES['archive-save'], tabSender(WWW + THREAD))
        await background.send({ action: 'archive-show', post: POST, ids: ['t1_a'] }, tabSender(WWW + THREAD))
        await background.send({ action: 'archive-post-show', post: POST, removed: true }, tabSender(WWW + THREAD))
    }

    it('starts a watch over the active tab of its own identity', async () => {
        expect(await start(3)).toEqual({ ok: true })
        expect(__getLocalStorage().archive_watched).toEqual([{ name: 'someone', since: expect.any(Number) }])
    })

    it.each([
        ['no tab', undefined, FORBIDDEN],
        ['a tab named in words', '3', FORBIDDEN],
        ['a tab not active, which it didn’t open over', 4, FORBIDDEN],
        ['a tab that isn’t there', 9, FORBIDDEN],
        ['a Firefox private window’s tab', 5, { ok: false, private: true }],
        ['a Firefox container’s tab', 6, { ok: false, private: true }],
    ])('watches no one and counts nothing over %s', async (_, tabId, refused) => {
        await removedNow()
        expect(await start(tabId)).toEqual(refused)
        expect(await count(tabId)).toEqual(refused)
        expect(__getLocalStorage().archive_watched).toBeUndefined()
        expect(seenAt()).toBeUndefined()
    })

    it('counts nothing while the archive is off', async () => {
        __resetStorage({}, { [ARCHIVE_SETTINGS_KEY]: { on: false, days: 30, resetAt: 0, profiles: true } })
        expect(await count(3)).toEqual({ ok: false, error: 'off' })
        expect(seenAt()).toBeUndefined()
    })

    it('counts from its first ask, so none found before is new, then the removals found since', async () => {
        await removedNow()
        const before = Date.now()
        expect(await count(3)).toEqual({ ok: true, count: 0 })
        expect(seenAt()).toBeGreaterThanOrEqual(before)
        // As though the removals page last showed them before these were found
        __getLocalStorage().archive_removals_seen = before - 60000
        expect(await count(3)).toEqual({ ok: true, count: 2 })
        // And after
        __getLocalStorage().archive_removals_seen = Date.now() + 1
        expect(await count(3)).toEqual({ ok: true, count: 0 })
    })

    it('counts no copy its author deleted, nor one forgotten', async () => {
        await removedNow()
        // Watched, whose author's deletion wins over a removal (Step 4)
        expect(await start(3)).toEqual({ ok: true })
        __getLocalStorage().archive_removals_seen = Date.now() - 60000
        expect(await count(3)).toEqual({ ok: true, count: 2 })
        await background.send({ action: 'archive-drop', post: POST, ids: ['t1_a'] }, tabSender(WWW + THREAD))
        expect(await count(3)).toEqual({ ok: true, count: 1 })
        await background.send({ action: 'archive-forget', ids: [POST] }, removalsTab())
        expect(await count(3)).toEqual({ ok: true, count: 0 })
    })
})

describe("where a tab goes is noted only in this browser's own identity", () => {
    // Whose tab moves, what else the browser says of it, whether this is Chrome's
    // incognito copy, and whether its move is noted. The first row shows a note
    // would be seen.
    const moves = [
        ['a regular window', {}, false, true],
        ['a Firefox private window', { incognito: true }, false, false],
        ['a Firefox container tab', { cookieStoreId: 'firefox-container-1' }, false, false],
        ["Chrome's incognito copy", {}, true, false],
    ]
    it.each(moves)('%s', async (_, tab, incognitoCopy, noted) => {
        const session = {}
        browserMock.storage.session = makeStorageArea(() => session)
        chrome.extension.inIncognitoContext = incognitoCopy
        background.tabMoved(5, WWW + THREAD, tab)
        await new Promise(resolve => setTimeout(resolve, 0))
        expect(Object.keys(session)).toEqual(noted ? ['personal_archive_tab_posts'] : [])
    })
})

describe("a thread's post goes under its own thread", () => {
    const save = (changes, message = {}, url = WWW + THREAD) =>
        background.send(
            {
                action: 'archive-save',
                comments: [record('t1_a')],
                post: POST,
                posts: [postRecord(changes)],
                ...message,
            },
            tabSender(url),
        )

    it('keeps the post of the thread the tab shows, with its comments, and alone', async () => {
        expect(await save({})).toEqual({ ok: true, kept: 1 })
        expect(await archiveUsage()).toMatchObject({ comments: 1, posts: 1 })
        await clearArchive()
        expect(await save({}, { comments: [] })).toEqual({ ok: true, kept: 0 })
        expect(await archiveUsage()).toMatchObject({ comments: 0, posts: 1 })
    })

    it('refuses more than one post, or posts that are not a list, and keeps nothing of the save', async () => {
        for (const posts of [[postRecord(), postRecord()], postRecord(), 'posts']) {
            expect(await save({}, { posts })).toEqual(FORBIDDEN)
        }
        expect(await archiveUsage()).toMatchObject({ comments: 0, posts: 0 })
    })

    // The comments still kept
    it.each([
        ['another thread than the one the save names', { id: OTHER_POST }, {}],
        ['a thread the tab never showed', { id: OTHER_POST }, { post: OTHER_POST }],
        ['no thread named', {}, { post: undefined }],
        ['the moderators’ title stand-in', { title: '[ Removed by moderator ]' }, {}],
        ['Reddit’s title stand-in', { title: '[ Removed by Reddit ]' }, {}],
        ['a title of control characters', { title: 'A\u0000title' }, {}],
        ['a link onto Reddit', { link: 'https://i.redd.it/abc.jpeg' }, {}],
        ['a link that runs script', { link: 'javascript:alert(1)' }, {}],
        ['a text past the cap', { html: 'x'.repeat(MAX_KEPT_POST_HTML + 1) }, {}],
        ['an author that is not a name', { author: 'two words' }, {}],
        ['a time to come', { seen: NOW + 10 * 60000 }, {}],
    ])('drops a post of %s', async (_, changes, message) => {
        expect(await save(changes, message)).toEqual({ ok: true, kept: 1 })
        expect(await archiveUsage()).toMatchObject({ comments: 1, posts: 0 })
    })

    it('drops a post read before the archive was last cleared', async () => {
        __resetStorage({}, { [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: NOW } })
        _resetArchiveBackground()
        expect(await save({ seen: NOW - 1000 }, { comments: [] })).toEqual({ ok: true, kept: 0 })
        expect(await keptPosts()).toBe(0)
    })
})

describe("a page of posts' saves go under its own community", () => {
    const save = (posts, message = {}, url = WWW + POSTS_PAGE) =>
        background.send(
            { action: 'archive-posts-save', community: 'pics', from: 'new', posts, ...message },
            tabSender(url),
        )

    it('keeps the posts of its community, as Reddit names it in any case, and drops the rest of its batch', async () => {
        expect(
            await save([
                postRecord(),
                postRecord({ id: 't3_b', subreddit: 'news' }),
                postRecord({ id: 't3_c', subreddit: 'PICS' }),
            ]),
        ).toEqual({ ok: true, kept: 2 })
        expect(await keptPosts()).toBe(2)
    })

    // Its comments are a thread page's: never kept from here
    it('refuses a batch of the wrong shape whole: too many, not a list, or listed neither new nor ranked', async () => {
        const many = Array.from({ length: 101 }, (_, i) => postRecord({ id: `t3_m${i}` }))
        for (const [posts, message] of [
            [many, {}],
            [postRecord(), {}],
            [[postRecord()], { from: 'thread' }],
            [[postRecord()], { from: undefined }],
            [[postRecord()], { community: 'a b' }],
        ]) {
            expect(await save(posts, message)).toEqual(FORBIDDEN)
        }
        expect(await keptPosts()).toBe(0)
    })

    it.each([
        ['the moderators’ title stand-in', { title: '[ Removed by moderator ]' }],
        ['a link onto Reddit', { link: 'https://v.redd.it/abc' }],
        ['a text past the cap', { html: 'x'.repeat(MAX_KEPT_POST_HTML + 1) }],
        ['a time to come', { seen: NOW + 10 * 60000 }],
        ['a comment’s id', { id: 't1_a' }],
    ])('drops a post with %s, and keeps the rest', async (_, changes) => {
        expect(await save([postRecord(changes), postRecord({ id: 't3_b' })])).toEqual({ ok: true, kept: 1 })
        expect(await keptPosts()).toBe(1)
    })

    it('keeps a post old reddit lists without its text', async () => {
        const { html, ...listed } = postRecord()
        expect(await save([listed], {}, 'https://old.reddit.com' + POSTS_PAGE)).toEqual({ ok: true, kept: 1 })
    })

    it('lands the last batch of a page of posts its tab just left for a thread, and none a minute later', async () => {
        await background.send({ action: 'archive-state' }, tabSender(WWW + POSTS_PAGE))
        background.tabMoved(5, WWW + THREAD)
        await new Promise(resolve => setTimeout(resolve, 0))
        expect(await save([postRecord()], {}, WWW + THREAD)).toEqual({ ok: true, kept: 1 })
        const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * 60000)
        try {
            expect(await save([postRecord({ id: 't3_b', seen: NOW })], {}, WWW + THREAD)).toEqual(FORBIDDEN)
        } finally {
            later.mockRestore()
        }
        expect(await keptPosts()).toBe(1)
    })

    it('keeps nothing while the remote switch for listings is off', async () => {
        await browserMock.storage.local.set({ dev_disable_archive_listing: true })
        expect(await save([postRecord()])).toEqual({ ok: false, error: 'off' })
        expect(await keptPosts()).toBe(0)
    })

    it('drops a post read before the archive was last cleared', async () => {
        __resetStorage({}, { [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: NOW } })
        _resetArchiveBackground()
        expect(await save([postRecord({ seen: NOW - 1000 })])).toEqual({ ok: true, kept: 0 })
        expect(await keptPosts()).toBe(0)
    })
})

// Step 3c: a thread page's post shown removed, or deleted by its author
describe("a thread's post's copy comes only to its own thread's page", () => {
    const keepPost = () => background.send(MESSAGES['archive-save'], tabSender(WWW + THREAD))
    const show = (message = {}, url = WWW + THREAD, tab = {}) =>
        background.send({ action: 'archive-post-show', post: POST, removed: true, ...message }, tabSender(url, tab))
    const drop = (url = WWW + THREAD, message = {}, tab = {}) =>
        background.send({ action: 'archive-post-drop', post: POST, ...message }, tabSender(url, tab))

    it('shows the copy of the post its tab shows, marked as its page shows it, and of no other', async () => {
        await keepPost()
        expect(await show({ removed: false })).toEqual({
            ok: true,
            copy: {
                id: POST,
                author: 'op',
                html: '<p>Text</p>',
                readAt: NOW - 1000,
                created: NOW - 120000,
                score: 7,
                title: 'Why did the Romans build roads?',
                link: 'https://example.com/story',
            },
        })
        expect(await show()).toEqual({ ok: true, copy: expect.objectContaining({ removedAt: expect.any(Number) }) })
        expect(await show({}, WWW + OTHER_THREAD, { id: 6 })).toEqual(FORBIDDEN)
        expect(await show({ post: OTHER_POST })).toEqual(FORBIDDEN)
        // None kept: nothing to show
        expect(
            await background.send(
                { action: 'archive-post-show', post: OTHER_POST, removed: true },
                tabSender(WWW + OTHER_THREAD, { id: 8 }),
            ),
        ).toEqual({ ok: true })
    })

    it.each([
        ['without the mark its page shows', { removed: undefined }],
        ['with a mark that is not one', { removed: 'yes' }],
        ['of a comment', { post: 't1_a' }],
        ['of no post', { post: '' }],
    ])('refuses a post’s copy asked %s, and marks nothing', async (_, message) => {
        await keepPost()
        expect(await show(message)).toEqual(FORBIDDEN)
        expect(await show({ removed: false })).toEqual({
            ok: true,
            copy: expect.not.objectContaining({ removedAt: expect.anything() }),
        })
    })

    it('drops a post its author deleted from its thread’s page, and tells Reddit tabs, and from no other page', async () => {
        const told = []
        const query = vi.spyOn(browserMock.tabs, 'query').mockResolvedValue([{ id: 7, url: WWW + THREAD }])
        const send = vi.spyOn(browserMock.tabs, 'sendMessage').mockImplementation(async (id, message) => {
            told.push([id, message])
        })
        try {
            await keepPost()
            // Another tab, which never showed the thread
            expect(await drop(WWW + OTHER_THREAD, {}, { id: 6 })).toEqual(FORBIDDEN)
            expect(await drop(WWW + THREAD, { post: 't1_a' })).toEqual(FORBIDDEN)
            expect(await keptPosts()).toBe(1)
            expect(await drop()).toEqual({ ok: true, dropped: 1 })
            expect(await keptPosts()).toBe(0)
            expect(await drop()).toEqual({ ok: true, dropped: 0 })
            await vi.waitFor(() => expect(told).toHaveLength(1))
        } finally {
            query.mockRestore()
            send.mockRestore()
        }
        expect(told).toEqual([[7, { action: 'archive-dropped', ids: [POST] }]])
    })

    it('drops it from the page its tab just left for another, and none a minute later', async () => {
        await keepPost()
        await background.send({ action: 'archive-state' }, tabSender(WWW + THREAD))
        background.tabMoved(5, WWW + OTHER_THREAD)
        await new Promise(resolve => setTimeout(resolve, 0))
        // A copy is asked for only by the page that shows its post
        expect(await show({}, WWW + OTHER_THREAD)).toEqual(FORBIDDEN)
        const realNow = Date.now
        try {
            Date.now = () => realNow() + 61 * 1000
            expect(await drop(WWW + OTHER_THREAD)).toEqual(FORBIDDEN)
            Date.now = realNow
            expect(await drop(WWW + OTHER_THREAD)).toEqual({ ok: true, dropped: 1 })
        } finally {
            Date.now = realNow
        }
    })

    it('keeps a known removal its author deleted afterwards', async () => {
        await keepPost()
        await show()
        expect(await drop()).toEqual({ ok: true, dropped: 0 })
        expect(await keptPosts()).toBe(1)
    })

    it('neither shows nor drops a copy while the remote switch for copies is off', async () => {
        await keepPost()
        await browserMock.storage.local.set({ dev_disable_archive_fill: true })
        expect(await show()).toEqual({ ok: true })
        expect(await drop()).toEqual({ ok: true, dropped: 0 })
        expect(await keptPosts()).toBe(1)
        await browserMock.storage.local.set({ dev_disable_archive_fill: false })
        expect(await show({ removed: false })).toEqual({
            ok: true,
            copy: expect.not.objectContaining({ removedAt: expect.anything() }),
        })
    })

    it('answers later once the tab’s tombstones have had their minute, and marks nothing', async () => {
        await keepPost()
        const tombstones = Array.from({ length: ASKED_PER_MINUTE }, (_, i) => `t1_t${i.toString(36)}`)
        for (let i = 0; i < tombstones.length; i += MAX_ASKED) {
            await background.send(
                { action: 'archive-show', post: POST, ids: tombstones.slice(i, i + MAX_ASKED) },
                tabSender(WWW + THREAD),
            )
        }
        expect(await show()).toEqual({ ok: true, later: true })
        expect(await show({ removed: false }, WWW + THREAD, { id: 6 })).toEqual({
            ok: true,
            copy: expect.not.objectContaining({ removedAt: expect.anything() }),
        })
    })
})

// Step 3d: a community's new posts, each arrival judged by time
describe("a new posts page's gaps, copies and checks name only its own community's posts", () => {
    const MINUTE = 60000
    // Posts of r/pics 10, 20 and 30 minutes old, and one of r/news among them
    const ofPics = ['t3_c', 't3_b', 't3_a'].map((id, i) => postRecord({ id, created: NOW - (i + 1) * 10 * MINUTE }))
    const keep = async () => {
        await background.send(
            { action: 'archive-posts-save', community: 'pics', from: 'new', posts: ofPics },
            tabSender(WWW + POSTS_PAGE),
        )
        await background.send(
            {
                action: 'archive-posts-save',
                community: 'news',
                from: 'new',
                posts: [postRecord({ id: 't3_n', subreddit: 'news', created: NOW - 20 * MINUTE })],
            },
            tabSender(WWW + '/r/news/new/', { id: 6 }),
        )
    }
    const send = (action, message = {}, url = WWW + POSTS_PAGE, tab = {}) =>
        background.send({ ...MESSAGES[action], ...message }, tabSender(url, tab))
    // A stretch from 3c to 3a, read after each was last seen
    const stretch = {
        listed: [
            { id: 't3_c', created: NOW - 10 * MINUTE },
            { id: 't3_a', created: NOW - 30 * MINUTE },
        ],
        renderedAt: NOW + 1000,
    }

    it('names a post of its community it no longer lists, never another community’s, and shows only that', async () => {
        await keep()
        expect(await send('archive-posts-gaps', stretch)).toEqual({
            ok: true,
            gaps: [{ id: 't3_b', created: NOW - 20 * MINUTE }],
            checks: true,
        })
        // Bound to the community the tab shows, named in any case
        expect(await send('archive-posts-gaps', { ...stretch, community: 'Pics' })).toMatchObject({ ok: true })
        expect(await send('archive-posts-gaps', { ...stretch, community: 'news' })).toEqual(FORBIDDEN)
        expect(await send('archive-posts-show', { ids: ['t3_b', 't3_n'] })).toEqual({
            ok: true,
            copies: [expect.objectContaining({ id: 't3_b', title: 'Why did the Romans build roads?' })],
            later: [],
        })
    })

    it.each([
        ['a stretch of comments', { listed: [{ id: 't1_c', created: NOW }, { id: 't1_b', created: NOW - 1 }] }],
        ['a stretch out of order', { listed: [{ id: 't3_a', created: NOW - 2 }, { id: 't3_c', created: NOW }] }],
        ['a stretch of one post', { listed: [{ id: 't3_c', created: NOW }] }],
        ['no time it was read', { renderedAt: undefined }],
        ['a community that is not a name', { community: 'a b' }],
    ])('refuses gaps asked with %s', async (_, message) => {
        expect(await send('archive-posts-gaps', message)).toEqual(FORBIDDEN)
    })

    it.each([
        ['a copy asked without saying it isn’t listed', 'archive-posts-show', { unsettled: undefined }],
        ['a comment’s copy', 'archive-posts-show', { ids: ['t1_a'] }],
        ['a comment’s check', 'archive-posts-check', { ids: ['t1_a'] }],
        ['too many at once', 'archive-posts-check', { ids: Array.from({ length: MAX_ASKED + 1 }, (_, i) => `t3_m${i}`) }],
    ])('refuses %s', async (_, action, message) => {
        await keep()
        expect(await send(action, message)).toEqual(FORBIDDEN)
    })

    it('shows no copy while the remote switch for copies is off, and nothing at all while the listings’ is', async () => {
        await keep()
        await browserMock.storage.local.set({ dev_disable_archive_fill: true })
        expect(await send('archive-posts-show', { ids: ['t3_b'] })).toEqual({ ok: true, copies: [], later: [] })
        await browserMock.storage.local.set({ dev_disable_archive_listing: true })
        for (const action of NEW_POSTS_ACTIONS) {
            expect(await send(action, action === 'archive-posts-gaps' ? stretch : { ids: ['t3_b'] })).toEqual({
                ok: false,
                error: 'off',
            })
        }
    })

    it('answers later past the tab’s asks for the minute, as a thread’s tombstones do', async () => {
        await keep()
        const asks = Array.from({ length: ASKED_PER_MINUTE }, (_, i) => `t3_q${i.toString(36)}`)
        for (let i = 0; i < asks.length; i += MAX_ASKED) {
            await send('archive-posts-show', { ids: asks.slice(i, i + MAX_ASKED) })
        }
        expect(await send('archive-posts-show', { ids: ['t3_b'] })).toEqual({ ok: true, copies: [], later: ['t3_b'] })
        expect(await send('archive-posts-show', { ids: ['t3_b'] }, WWW + POSTS_PAGE, { id: 6 })).toMatchObject({
            copies: [expect.objectContaining({ id: 't3_b' })],
        })
    })
})

describe("a tab's comments go under its own threads", () => {
    const save = (comments, url) => background.send({ action: 'archive-save', comments }, tabSender(url))

    it("drops a comment naming a post the tab didn't show, and keeps the rest of its batch", async () => {
        expect(await save([record('t1_a'), record('t1_b', OTHER_POST)], WWW + THREAD)).toEqual({ ok: true, kept: 1 })
        expect(
            await background.send(
                { action: 'archive-show', post: POST, ids: ['t1_a', 't1_b'] },
                tabSender(WWW + THREAD),
            ),
        ).toMatchObject({
            copies: [expect.objectContaining({ id: 't1_a' })],
        })
    })

    it('refuses a save that would move a kept comment to another post', async () => {
        await save([record('t1_a')], WWW + THREAD)
        expect(
            await save([record('t1_a', OTHER_POST, { html: '<p>Forged</p>', seen: NOW })], WWW + OTHER_THREAD),
        ).toEqual({
            ok: true,
            kept: 0,
        })
        const { copies } = await background.send(
            { action: 'archive-show', post: POST, ids: ['t1_a'] },
            tabSender(WWW + THREAD),
        )
        expect(copies).toEqual([expect.objectContaining({ html: '<p>Words</p>' })])
    })

    it('shows on sh.reddit.com the copies of a thread read on old reddit, the same thread at another address', async () => {
        await save([record('t1_a')], 'https://old.reddit.com' + THREAD)
        const fromSh = tabSender('https://sh.reddit.com' + THREAD)
        expect(await background.send({ action: 'archive-show', post: POST, ids: ['t1_a'] }, fromSh)).toMatchObject({
            copies: [expect.objectContaining({ id: 't1_a' })],
        })
        expect(await background.send({ action: 'archive-kept', post: POST }, fromSh)).toMatchObject({
            kept: [expect.objectContaining({ id: 't1_a' })],
        })
    })

    it('shows copies only under the thread the page shows', async () => {
        await save([record('t1_a')], WWW + THREAD)
        const fromOther = tabSender(WWW + OTHER_THREAD)
        expect(await background.send({ action: 'archive-show', post: POST, ids: ['t1_a'] }, fromOther)).toEqual(
            FORBIDDEN,
        )
        expect(
            await background.send({ action: 'archive-show', post: OTHER_POST, ids: ['t1_a'] }, fromOther),
        ).toMatchObject({
            copies: [],
        })
        expect(await background.send({ action: 'archive-drop', post: OTHER_POST, ids: ['t1_a'] }, fromOther)).toEqual({
            ok: true,
            dropped: 0,
        })
        expect(await kept()).toBe(1)
    })

    it('answers a page whose own address lags its move within the page, by the tab’s', async () => {
        await save([record('t1_b', OTHER_POST)], WWW + OTHER_THREAD)
        const stale = { ...tabSender(WWW + OTHER_THREAD), url: WWW + THREAD }
        expect(await background.send({ action: 'archive-show', post: OTHER_POST, ids: ['t1_b'] }, stale)).toMatchObject(
            {
                copies: [expect.objectContaining({ id: 't1_b' })],
            },
        )
    })

    it('drops copies under the thread the page shows or its tab just left, and no other', async () => {
        await save([record('t1_a'), record('t1_b')], WWW + THREAD)
        const drop = sender => background.send({ action: 'archive-drop', post: POST, ids: ['t1_a'] }, sender)
        // A tab that never showed the thread
        expect(await drop(tabSender(WWW + OTHER_THREAD, { id: 6 }))).toEqual(FORBIDDEN)
        // This tab, moved on: its page's last drops still land
        expect(await drop(tabSender(WWW + OTHER_THREAD))).toEqual({ ok: true, dropped: 1 })
        expect(await kept()).toBe(1)
    })

    it('drops nothing, and shows nothing, while the remote switch is off', async () => {
        await save([record('t1_a')], WWW + THREAD)
        await browserMock.storage.local.set({ dev_disable_archive_fill: true })
        const fromThread = tabSender(WWW + THREAD)
        expect(await background.send({ action: 'archive-drop', post: POST, ids: ['t1_a'] }, fromThread)).toEqual({
            ok: true,
            dropped: 0,
        })
        expect(await background.send({ action: 'archive-show', post: POST, ids: ['t1_a'] }, fromThread)).toEqual({
            ok: true,
            copies: [],
            later: [],
        })
        expect(await kept()).toBe(1)
    })

    const lateBatch = async ({ restart }) => {
        await background.send({ action: 'archive-state' }, tabSender(WWW + THREAD))
        background.tabMoved(5, WWW + OTHER_THREAD)
        // The worker stops between events, not inside one
        await new Promise(resolve => setTimeout(resolve, 0))
        if (restart) _resetArchiveBackground()
        return save([record('t1_a')], WWW + OTHER_THREAD)
    }

    it("lands a late batch from the thread just left, after Chrome's worker restarts", async () => {
        const session = {}
        browserMock.storage.session = makeStorageArea(() => session)
        expect(await lateBatch({ restart: true })).toEqual({ ok: true, kept: 1 })
    })

    it('lands a late batch from the thread just left on Firefox, which keeps it in memory', async () => {
        expect(browserMock.storage.session).toBeUndefined()
        expect(await lateBatch({ restart: false })).toEqual({ ok: true, kept: 1 })
    })

    it('lands a late batch when the move is heard after the batch’s clock was read', async () => {
        await background.send({ action: 'archive-state' }, tabSender(WWW + THREAD))
        // Heard while the batch's message waited on storage
        const tab = tabSender(WWW + OTHER_THREAD).tab
        await noteTabAddress(tab, tab.url, Date.now() + 5000)
        expect(await save([record('t1_a')], WWW + OTHER_THREAD)).toEqual({ ok: true, kept: 1 })
    })

    it('lands a late batch even when its message comes before the tab’s move is heard', async () => {
        await background.send({ action: 'archive-state' }, tabSender(WWW + THREAD))
        expect(await save([record('t1_a')], WWW + OTHER_THREAD)).toEqual({ ok: true, kept: 1 })
    })

    it('drops a batch from the thread left more than a minute ago', async () => {
        const realNow = Date.now
        try {
            await background.send({ action: 'archive-state' }, tabSender(WWW + THREAD))
            background.tabMoved(5, WWW + OTHER_THREAD)
            Date.now = () => realNow() + 61 * 1000
            expect(await save([record('t1_a')], WWW + OTHER_THREAD)).toEqual({ ok: true, kept: 0 })
        } finally {
            Date.now = realNow
        }
    })

    it('drops what a page read before the archive was last turned off or cleared', async () => {
        __resetStorage({}, { [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: NOW } })
        _resetArchiveBackground()
        expect(await save([record('t1_a', POST, { seen: NOW - 1 }), record('t1_b')], WWW + THREAD)).toEqual({
            ok: true,
            kept: 0,
        })
        expect(await save([record('t1_c', POST, { seen: NOW + 1 })], WWW + THREAD)).toEqual({ ok: true, kept: 1 })
    })

    it('keeps under the size cap between the daily prunes, the longest unvisited thread going first', async () => {
        const realNow = Date.now
        const cap = _archiveLimits.capBytes
        try {
            await save([record('t1_a')], WWW + THREAD)
            const { bytes } = await archiveUsage()
            _archiveLimits.capBytes = Math.ceil(bytes * 1.5)
            // A minute on, a second thread's comment takes it over the cap
            Date.now = () => realNow() + 61 * 1000
            expect(await save([record('t1_b', OTHER_POST, { seen: Date.now() })], WWW + OTHER_THREAD)).toEqual({
                ok: true,
                kept: 1,
            })
            expect(await kept()).toBe(1)
            const { copies } = await background.send(
                { action: 'archive-show', post: OTHER_POST, ids: ['t1_b'] },
                tabSender(WWW + OTHER_THREAD),
            )
            expect(copies).toEqual([expect.objectContaining({ id: 't1_b' })])
        } finally {
            Date.now = realNow
            _archiveLimits.capBytes = cap
        }
    })

    it('refuses a batch of the wrong shape whole', async () => {
        const tooMany = Array.from({ length: 101 }, (_, i) => record(`t1_x${i.toString(36)}`))
        for (const comments of [tooMany, 'x', { 0: record('t1_a') }]) {
            expect(await save(comments, WWW + THREAD)).toEqual(FORBIDDEN)
        }
        expect(await kept()).toBe(0)
    })

    it('keeps the rest of a batch when a comment in it is the wrong shape or too long', async () => {
        const wrong = [
            { ...record('t1_b'), id: 'x' },
            { ...record('t1_c'), html: 'x'.repeat(MAX_KEPT_HTML + 1) },
            { ...record('t1_d'), id: ['t1_d'] },
            { ...record('t1_e'), score: 1.5 },
            { ...record('t1_f'), score: '7' },
            { ...record('t1_g'), score: 1e12 },
            null,
        ]
        expect(await save([record('t1_a'), ...wrong], WWW + THREAD)).toEqual({ ok: true, kept: 1 })
        expect(await kept()).toBe(1)
    })

    it('keeps the comments of a community Reddit shows by its id, and no other name with a colon', async () => {
        const byId = `/r/a:t5_k1hhx/comments/${POST.slice(3)}/a_title/`
        const comments = [
            record('t1_a', POST, { subreddit: 'a:t5_k1hhx' }),
            record('t1_b', POST, { subreddit: 'a:pics' }),
        ]
        expect(await save(comments, WWW + byId)).toEqual({ ok: true, kept: 1 })
    })

    it('keeps a comment by an account deleted since, as "[deleted]", and no other author in brackets', async () => {
        const comments = [
            record('t1_a', POST, { author: '[deleted]' }),
            record('t1_b', POST, { author: '[removed]' }),
            record('t1_c', POST, { author: '[unavailable]' }),
        ]
        expect(await save(comments, WWW + THREAD)).toEqual({ ok: true, kept: 1 })
    })
})

// While it's off, as it starts, a thread offers it (archive-invite.ts): the
// state's answer says so until it was turned off or cleared, which is an
// answer too, or a person closed the offer
describe('the offer of the archive on a thread', () => {
    const sender = tabSender(WWW + THREAD)
    const state = () => background.send(MESSAGES['archive-state'], sender)
    const from = (settings, local = {}) => {
        __resetStorage({}, { [ARCHIVE_SETTINGS_KEY]: { days: 30, ...settings }, ...local })
        _resetArchiveBackground()
    }

    it('says to offer it while it’s off as it starts, and not once turned off or cleared, or the offer closed', async () => {
        from({ on: false, resetAt: 0 })
        expect(await state()).toEqual({ ok: false, error: 'off', invite: true })
        from({ on: false, resetAt: NOW })
        expect(await state()).toEqual({ ok: false, error: 'off' })
        from({ on: false, resetAt: 0 }, { archive_thread_invite_closed: true })
        expect(await state()).toEqual({ ok: false, error: 'off' })
    })

    it('turns it on by the offer’s answer, and closes the offer for good by its ×', async () => {
        from({ on: false, resetAt: 0 })
        expect(await background.send({ action: 'archive-invite', answer: 'on' }, sender)).toEqual({ ok: true })
        expect(__getLocalStorage()[ARCHIVE_SETTINGS_KEY]).toMatchObject({ on: true })
        from({ on: false, resetAt: 0 })
        expect(await background.send({ action: 'archive-invite', answer: 'no' }, sender)).toEqual({ ok: true })
        expect(await state()).toEqual({ ok: false, error: 'off' })
        expect(__getLocalStorage()[ARCHIVE_SETTINGS_KEY]).toMatchObject({ on: false })
    })

    // Every thread open shows the offer. A tab told on: false stops saving
    // too, so a late × tells none once it's on.
    it('closes the offer in every Reddit tab open, and tells none once it’s on', async () => {
        const told = []
        const query = vi.spyOn(browserMock.tabs, 'query').mockResolvedValue([{ id: 7 }, { id: 8 }])
        const send = vi.spyOn(browserMock.tabs, 'sendMessage').mockImplementation(async (id, message) => {
            told.push([id, message])
        })
        const no = () => background.send({ action: 'archive-invite', answer: 'no' }, sender)
        try {
            from({ on: false, resetAt: 0 })
            expect(await no()).toEqual({ ok: true })
            const closed = { action: 'archive-changed', on: false }
            await vi.waitFor(() =>
                expect(told).toEqual([
                    [7, closed],
                    [8, closed],
                ]),
            )
            from({ on: true, resetAt: 0 })
            expect(await no()).toEqual({ ok: true })
            await new Promise(resolve => setTimeout(resolve))
            expect(told).toHaveLength(2)
        } finally {
            query.mockRestore()
            send.mockRestore()
        }
    })

    it('takes no other answer', async () => {
        from({ on: false, resetAt: 0 })
        expect(await background.send({ action: 'archive-invite', answer: 'yes' }, sender)).toEqual(FORBIDDEN)
        expect(await state()).toEqual({ ok: false, error: 'off', invite: true })
    })
})
