// What a www.reveddit.com page may ask of the personal archive (3b of
// PLAN-0.0.6.2-2026-12.md, archive-background.ts siteCopiesMessage): which of
// the removed comments and posts it shows have a copy kept as a known removal,
// and one such copy, at a person's click, each only of the thread, person or
// community the page's address shows. The same answers in Chrome and Edge, through
// externally_connectable, and through the content script's relay, which every
// build runs. Only known removals with something to show, in ms, with only the
// fields the site was promised; nothing before the switch is read; the answer of a page
// with nothing kept while keeping copies is off, and in Chrome's incognito
// copy or tabs, or a Firefox private window or container; and a refusal to
// another site or another extension.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground, loadedAhead } from '../mocks/background.js'
import { ARCHIVE_SETTINGS_KEY } from '../../src/src/storage'
import { MAX_SITE_IDS } from '../../src/src/archive-messages'
import { _resetArchiveBackground } from '../../src/src/archive-background'
import {
    keepComments,
    showCopies,
    dropCopies,
    keepPosts,
    showPost,
    showRedditPost,
    dropPost,
    clearArchive,
    closeArchiveStore,
} from '../../src/src/archive-store'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 11, 12)

// Chrome's path, which loadBackground doesn't keep
const external = []
Object.defineProperty(chrome.runtime, 'onMessageExternal', {
    configurable: true,
    get: () => ({ addListener: fn => external.push(fn), removeListener() {}, hasListener: () => false }),
    set() {},
})
const SITE = 'https://www.reveddit.com/v/pics/comments/abc123/a_title/'
const TAB = { id: 9, url: SITE, incognito: false, cookieStoreId: 'firefox-default' }
// The top frame, as the site asks from
const inChrome = (message, sender = { url: SITE, tab: TAB, frameId: 0 }) =>
    new Promise(resolve => external.forEach(listener => listener(message, sender, resolve)))
const throughRelay = (message, tab = TAB) => background.send(message, { tab, frameId: 0, url: tab.url })
const PATHS = [
    ['in Chrome', message => inChrome(message)],
    ["through the content script's relay", message => throughRelay(message)],
]

const comment = (id, changes = {}) => ({
    id,
    post: 't3_abc123',
    parent: 't3_abc123',
    subreddit: 'pics',
    author: 'someone',
    created: NOW - 2 * DAY,
    score: 5,
    html: '<p>Words</p>',
    seen: NOW - DAY,
    ...changes,
})
// A moderator's removal and Reddit's own, with words; an ordinary copy; one
// missing and not known why (the grey "Removed or deleted"); a bare record of
// its author's deletion, held up by a reply's copy; and a removal kept with no
// words
const seed = async () => {
    await clearArchive()
    await keepComments([
        comment('t1_mods'),
        comment('t1_reddit', { score: undefined }),
        comment('t1_plain'),
        comment('t1_gone'),
        comment('t1_bare'),
        comment('t1_under', { parent: 't1_bare' }),
        comment('t1_blank', { html: '' }),
    ])
    await showCopies('t3_abc123', ['t1_mods', 't1_blank'], NOW, 'thread')
    await showCopies('t3_abc123', ['t1_reddit'], NOW + 1000, 'check', new Map([['t1_reddit', true]]))
    await showCopies('t3_abc123', ['t1_gone'], NOW)
    await dropCopies('t3_abc123', ['t1_bare'], NOW)
}
const NOT_REMOVALS = ['t1_plain', 't1_gone', 't1_bare', 't1_blank', 't1_nothing']
const on = on => {
    __resetStorage({}, { [ARCHIVE_SETTINGS_KEY]: { on, days: 30, resetAt: 0 } })
    _resetArchiveBackground()
}

let background
beforeAll(async () => {
    background = await loadBackground()
})

beforeEach(async () => {
    on(true)
    await seed()
})
afterEach(() => {
    globalThis.__BUILT_FOR__ = 'firefox'
    chrome.extension.inIncognitoContext = false
    closeArchiveStore()
})

describe('which removed comments have copies', () => {
    it.each(PATHS)('lists only the known removals with words, %s, each once in the order asked', async (_, send) => {
        const ids = ['t1_reddit', ...NOT_REMOVALS, 't1_mods', 't1_reddit']
        expect(await send({ action: 'local-copies', ids })).toEqual({ ok: true, ids: ['t1_reddit', 't1_mods'] })
        expect(await send({ action: 'local-copies', ids: NOT_REMOVALS })).toEqual({ ok: true, ids: [] })
    })

    it.each(PATHS)('takes 1 to 500 comment ids, and refuses anything else, %s', async (_, send) => {
        const many = Array.from({ length: MAX_SITE_IDS - 1 }, (_, i) => `t1_q${i.toString(36)}`)
        expect(await send({ action: 'local-copies', ids: [...many, 't1_mods'] })).toEqual({
            ok: true,
            ids: ['t1_mods'],
        })
        expect(await send({ action: 'local-copies', ids: ['t1_abcdefghijklm'] })).toEqual({ ok: true, ids: [] })
        for (const ids of [
            undefined,
            't1_mods',
            [],
            [...many, 't1_mods', 't1_mods'],
            ['t1_mods', 't5_abc123'],
            ['t1_mods', 'T1_MODS'],
            ['t3_'],
            ['t3_abcdefghijklmn'],
            ['t1_Mods'],
            ['t1_'],
            ['t1_abcdefghijklmn'],
            ['t1_mods '],
            [7],
            [null],
            [['t1_mods']],
        ]) {
            expect(await send({ action: 'local-copies', ids }), JSON.stringify(ids)).toEqual({
                ok: false,
                error: 'bad_request',
            })
        }
    })
})

describe('one copy, at a click', () => {
    it.each(PATHS)('gives a known removal’s words, %s, its times in ms and nothing more', async (_, send) => {
        expect(await send({ action: 'local-copy', id: 't1_mods' })).toEqual({
            ok: true,
            copy: {
                id: 't1_mods',
                author: 'someone',
                html: '<p>Words</p>',
                created: NOW - 2 * DAY,
                score: 5,
                readAt: NOW - DAY,
                removedAt: NOW,
            },
        })
        // Reddit's own removal says so; a score the page hid stays out
        expect(await send({ action: 'local-copy', id: 't1_reddit' })).toEqual({
            ok: true,
            copy: {
                id: 't1_reddit',
                author: 'someone',
                html: '<p>Words</p>',
                created: NOW - 2 * DAY,
                readAt: NOW - DAY,
                removedAt: NOW + 1000,
                byReddit: true,
            },
        })
    })

    it.each(PATHS)('finds no other copy, %s', async (_, send) => {
        for (const id of NOT_REMOVALS) {
            expect(await send({ action: 'local-copy', id }), id).toEqual({ ok: false, error: 'not_found' })
        }
        for (const id of [undefined, 't5_abc123', ['t1_mods'], 'T1_MODS', 't1_abcdefghijklmn', 'T3_ABC123']) {
            expect(await send({ action: 'local-copy', id }), JSON.stringify(id)).toEqual({
                ok: false,
                error: 'bad_request',
            })
        }
    })
})

// Posts since 0.0.6.9, on the same terms. This thread's own can only be one, so
// its community's page shows the rest.
describe('of posts', () => {
    const POST = 't3_abc123'
    const COMMUNITY = 'https://www.reveddit.com/v/pics/'
    const PATHS_AT = [
        ['in Chrome', (message, url) => inChrome(message, { url, tab: { ...TAB, url }, frameId: 0 })],
        ["through the content script's relay", (message, url) => throughRelay(message, { ...TAB, url })],
    ]
    const post = (id, changes = {}) => ({
        id,
        subreddit: 'pics',
        author: 'someone',
        created: NOW - 2 * DAY,
        title: `Title of ${id}`,
        html: '<p>Post words</p>',
        score: 7,
        seen: NOW - DAY,
        ...changes,
    })
    const LINK = 'https://example.com/story'
    // A moderator's removal with its text, and with only a title and a link;
    // Reddit's own of a link post, and of one whose text went by the edit rule;
    // an ordinary copy; one under Reddit's banner alone; and one its author
    // deleted, whose copy went
    beforeEach(async () => {
        await keepPosts(
            [
                post(POST),
                post('t3_link', { html: '', link: LINK }),
                post('t3_redditlink', { html: '', link: LINK, score: undefined }),
                post('t3_edited'),
                post('t3_plain'),
                post('t3_banner'),
                post('t3_deleted'),
            ],
            'thread',
        )
        for (const id of [POST, 't3_link']) await showPost(id, true, NOW)
        await showPost('t3_banner', false, NOW)
        await showRedditPost('t3_redditlink', { edited: 0, title: true }, NOW, 'check')
        await showRedditPost('t3_edited', { edited: NOW - 1000, title: true }, NOW, 'thread')
        await dropPost('t3_deleted')
    })
    const NEVER = ['t3_plain', 't3_banner', 't3_deleted', 't3_nothing']

    // Reddit writes over a removed post's title, whoever removed it, so its
    // title and link alone are worth offering, and the site is told which it is
    it.each(PATHS_AT)('lists the known removals, and which keep no text, %s', async (_, send) => {
        const ids = ['t3_edited', ...NEVER, 't1_mods', POST, 't3_link', 't3_redditlink', POST]
        expect(await send({ action: 'local-copies', ids }, COMMUNITY)).toEqual({
            ok: true,
            ids: ['t3_edited', 't1_mods', POST, 't3_link', 't3_redditlink'],
            linkOnly: ['t3_link', 't3_redditlink'],
            titleOnly: ['t3_edited'],
        })
        // A thread's page shows only its own
        expect(await send({ action: 'local-copies', ids }, SITE)).toEqual({ ok: true, ids: ['t1_mods', POST] })
        expect(await send({ action: 'local-copies', ids: NEVER }, COMMUNITY)).toEqual({ ok: true, ids: [] })
        for (const id of NEVER) {
            expect(await send({ action: 'local-copy', id }, COMMUNITY), id).toEqual({ ok: false, error: 'not_found' })
        }
    })

    it.each(PATHS_AT)('gives one’s title, text and link, %s, and nothing of where it was read', async (_, send) => {
        expect(await send({ action: 'local-copy', id: POST }, SITE)).toEqual({
            ok: true,
            copy: {
                id: POST,
                author: 'someone',
                title: `Title of ${POST}`,
                html: '<p>Post words</p>',
                created: NOW - 2 * DAY,
                score: 7,
                readAt: NOW - DAY,
                removedAt: NOW,
            },
        })
        expect(await send({ action: 'local-copy', id: 't3_link' }, COMMUNITY)).toEqual({
            ok: true,
            copy: {
                id: 't3_link',
                author: 'someone',
                title: 'Title of t3_link',
                html: '',
                link: LINK,
                created: NOW - 2 * DAY,
                score: 7,
                readAt: NOW - DAY,
                removedAt: NOW,
            },
        })
        expect(await send({ action: 'local-copy', id: 't3_redditlink' }, COMMUNITY)).toEqual({
            ok: true,
            copy: {
                id: 't3_redditlink',
                author: 'someone',
                title: 'Title of t3_redditlink',
                html: '',
                link: LINK,
                created: NOW - 2 * DAY,
                readAt: NOW - DAY,
                removedAt: NOW,
                byReddit: true,
            },
        })
        // Its text is gone from the copy too, so only its title is handed over
        expect(await send({ action: 'local-copy', id: 't3_edited' }, COMMUNITY)).toMatchObject({
            ok: true,
            copy: { title: 'Title of t3_edited', html: '', byReddit: true },
        })
    })

    it.each(PATHS_AT)('goes by the address the page has at each ask, in any case, %s', async (_, send) => {
        const at = path => send({ action: 'local-copies', ids: [POST] }, `https://www.reveddit.com${path}`)
        for (const path of [
            '/v/Pics/comments/ABC123/a_title/',
            '/r/pics/comments/abc123/a_title/xyz/',
            '/y/SOMEONE/',
            '/user/someone/submitted/',
            '/v/PICS/?sort=new',
        ]) {
            expect(await at(path), path).toEqual({ ok: true, ids: [POST] })
        }
        for (const path of ['/v/pics/comments/zzz999/a_title/', '/y/another/', '/v/funny/', '/v/pics+funny/', '/']) {
            expect(await at(path), path).toEqual({ ok: true, ids: [] })
        }
    })
})

describe('only what the page shows', () => {
    const PATHS_AT = [
        ['in Chrome', (message, url) => inChrome(message, { url, tab: { ...TAB, url }, frameId: 0 })],
        ["through the content script's relay", (message, url) => throughRelay(message, { ...TAB, url })],
    ]
    it.each(PATHS_AT)('goes by the address the page has at each ask, in any case, %s', async (_, send) => {
        await keepComments([
            comment('t1_away', { post: 't3_away', parent: 't3_away', subreddit: 'AskHistorians', author: 'Historian' }),
        ])
        await showCopies('t3_away', ['t1_away'], NOW, 'thread')
        const ask = { action: 'local-copies', ids: ['t1_mods', 't1_away'] }
        const site = path => `https://www.reveddit.com${path}`
        expect(await send(ask, SITE)).toEqual({ ok: true, ids: ['t1_mods'] })
        for (const path of [
            '/v/AskHistorians/comments/AWAY/a_title/',
            '/v/askhistorians/comments/away/a_title/xyz/',
            '/y/HISTORIAN/',
            '/user/historian/comments/?sort=new',
            '/v/ASKHISTORIANS/',
            '/r/askhistorians/comments/',
        ]) {
            expect(await send(ask, site(path)), path).toEqual({ ok: true, ids: ['t1_away'] })
        }
        expect(await send({ action: 'local-copy', id: 't1_away' }, SITE)).toEqual({ ok: false, error: 'not_found' })
        expect(await send({ action: 'local-copy', id: 't1_away' }, site('/y/historian/'))).toMatchObject({
            ok: true,
            copy: { id: 't1_away', author: 'Historian' },
        })
        expect(await send(ask, site('/y/someone/'))).toEqual({ ok: true, ids: ['t1_mods'] })
        expect(await send(ask, site('/v/pics/'))).toEqual({ ok: true, ids: ['t1_mods'] })
        expect(await send(ask, site('/v/pics+askhistorians/'))).toEqual({ ok: true, ids: [] })
        expect(await send(ask, site('/'))).toEqual({ ok: true, ids: [] })
    })
})

it.each([
    ['in Chrome', inChrome],
    ["through the content script's relay", (message, sender) => background.send(message, sender)],
])('a page loaded ahead of time gets those of its own thread, not of the one on screen, %s', async (_, send) => {
    const other = 'https://www.reveddit.com/v/pics/comments/away/a_title/'
    const ask = { action: 'local-copies', ids: ['t1_mods'] }
    expect(await send(ask, loadedAhead(SITE))).toEqual({ ok: true, ids: ['t1_mods'] })
    expect(await send(ask, loadedAhead(SITE, other))).toEqual({ ok: true, ids: ['t1_mods'] })
    expect(await send(ask, loadedAhead(other, SITE))).toEqual({ ok: true, ids: [] })
})

describe('when it answers nothing', () => {
    // The site isn't told that keeping copies is off, nor that a window is
    // private: each answers as a page with nothing kept
    it.each(PATHS)(
        'answers as a page with nothing kept while keeping copies is off, though copies stay, %s',
        async (_, send) => {
            on(false)
            expect(await send({ action: 'local-copies', ids: ['t1_mods'] })).toEqual({ ok: true, ids: [] })
            expect(await send({ action: 'local-copy', id: 't1_mods' })).toEqual({ ok: false, error: 'not_found' })
            // An ask that isn't one of the two is refused as it is with keeping on
            expect(await send({ action: 'local-copies', ids: [] })).toEqual({ ok: false, error: 'bad_request' })
        },
    )

    it.each(PATHS)('waits for the switch to be read before answering, %s', async (_, send) => {
        let release
        const held = new Promise(resolve => (release = resolve))
        const get = browserMock.storage.local.get
        vi.spyOn(browserMock.storage.local, 'get').mockImplementation(async (keys, ...rest) => {
            if (keys && typeof keys === 'object' && ARCHIVE_SETTINGS_KEY in keys) await held
            return get(keys, ...rest)
        })
        let answer
        send({ action: 'local-copies', ids: ['t1_mods'] }).then(a => (answer = a))
        await new Promise(resolve => setTimeout(resolve, 20))
        expect(answer).toBeUndefined()
        release()
        await vi.waitFor(() => expect(answer).toEqual({ ok: true, ids: ['t1_mods'] }))
    })

    const OTHER_PAGE = 'https://reveddit.com/v/pics/comments/abc123/a_title/'
    const refusals = [
        [
            'a reveddit.com page off www, in Chrome',
            () => inChrome,
            { url: OTHER_PAGE, tab: { ...TAB, url: OTHER_PAGE } },
        ],
        [
            'a look-alike site, in Chrome',
            () => inChrome,
            {
                url: 'https://www.reveddit.com.example.net/',
                tab: { ...TAB, url: 'https://www.reveddit.com.example.net/' },
            },
        ],
        ['another extension, in Chrome', () => inChrome, { id: 'other-extension', url: SITE, tab: TAB }],
        ['a page with no tab, in Chrome', () => inChrome, { url: SITE }],
        ['a reveddit.com page off www, through the relay', () => throughRelay, { ...TAB, url: OTHER_PAGE }],
        ['a Reddit tab, through the relay', () => throughRelay, { ...TAB, url: 'https://www.reddit.com/r/pics/' }],
    ]
    it.each(refusals)('refuses %s', async (_, path, sender) => {
        for (const message of [
            { action: 'local-copies', ids: ['t1_mods'] },
            { action: 'local-copy', id: 't1_mods' },
        ]) {
            expect(await path()(message, sender)).toMatchObject({ ok: false, error: 'forbidden' })
        }
    })

    it('refuses an extension page, which has no tab', async () => {
        const url = 'chrome-extension://fakeid/src/removals.html'
        expect(await background.send({ action: 'local-copy', id: 't1_mods' }, { url })).toEqual({
            ok: false,
            error: 'forbidden',
        })
    })

    const identities = [
        ['a Firefox private window, through the relay', message => throughRelay(message, { ...TAB, incognito: true })],
        [
            'a Firefox container tab, through the relay',
            message => throughRelay(message, { ...TAB, cookieStoreId: 'firefox-container-1' }),
        ],
        [
            'a Chrome or Edge incognito tab',
            message => {
                globalThis.__BUILT_FOR__ = 'chrome'
                return inChrome(message, { url: SITE, tab: { ...TAB, incognito: true }, frameId: 0 })
            },
        ],
        [
            "Chrome's incognito copy",
            message => {
                globalThis.__BUILT_FOR__ = 'chrome'
                chrome.extension.inIncognitoContext = true
                return inChrome(message)
            },
        ],
    ]
    it.each(identities)('answers %s as a page with nothing kept', async (_, send) => {
        expect(await send({ action: 'local-copies', ids: ['t1_mods'] })).toEqual({ ok: true, ids: [] })
        expect(await send({ action: 'local-copy', id: 't1_mods' })).toEqual({ ok: false, error: 'not_found' })
        expect(await send({ action: 'local-copy', id: 'T1_MODS' })).toEqual({ ok: false, error: 'bad_request' })
    })

    it('still answers a regular Chrome tab once those are refused', async () => {
        globalThis.__BUILT_FOR__ = 'chrome'
        expect(await inChrome({ action: 'local-copies', ids: ['t1_mods'] })).toEqual({ ok: true, ids: ['t1_mods'] })
    })
})
