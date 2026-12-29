// What reveddit.com may ask in a thread that shows removed comments (0.0.6.6):
// the words of the visitor's own among them, as their user page there already
// gets them. From what monitoring stored, never with a request to reddit. Only
// what monitoring has as removed, only in the thread at the page's address, and
// only for www.reveddit.com, in Chrome and Edge directly and in Firefox through
// the content script's relay. A private window's or a container's tab gets
// none, as its account isn't the stored one, and nor does any once nobody is
// signed in to reddit.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { __resetStorage, __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground, loadedAhead } from '../mocks/background.js'
import { cookie, fill } from '../mocks/cookies.js'

// Chrome's path, which loadBackground doesn't keep
const external = []
Object.defineProperty(chrome.runtime, 'onMessageExternal', {
    configurable: true,
    get: () => ({ addListener: fn => external.push(fn), removeListener() {}, hasListener: () => false }),
    set() {},
})
const SITE = 'https://www.reveddit.com/v/pics/comments/abc123/a_title/'
const TAB = { id: 9, url: SITE, incognito: false, cookieStoreId: 'firefox-default' }
// The frame's own address stays the one the page was loaded at
const inChrome = (message, url = SITE, frameId = 0) =>
    new Promise(resolve =>
        external.forEach(listener =>
            listener(message, { url: 'https://www.reveddit.com/', frameId, tab: { ...TAB, url } }, resolve),
        ),
    )
const inFirefox = (message, url = SITE, frameId = 0, tab = {}) =>
    background.send(message, { tab: { ...TAB, url, ...tab }, frameId, url })
const ask = (...ids) => ({ action: 'own-words', ids })

let background
beforeAll(async () => {
    background = await loadBackground()
})

const THREAD = 't3_abc123'
const record = (over = {}) => ({ t: 'My own words', o: 1, c: 1, n: 0, r: 2, p: THREAD, s: 'pics', ...over })
const NONE = { ok: true, words: {} }
const fetched = vi.fn(() => new Promise(() => {}))
beforeEach(() => {
    __resetStorage(
        { removed_u_Alice: { t1_told: { c: 1 }, [THREAD]: { c: 1 }, t1_nowords: { c: 1 } } },
        {
            last_logged_in_user: 'Alice',
            items_u_Alice: {
                t1_told: record({ r: 0, t: 'Told of > *removed*' }),
                t1_counting: record({ r: 1 }),
                t1_live: record({ r: 0, t: 'Still up' }),
                t1_elsewhere: record({ p: 't3_zzz999' }),
                t1_nothread: record({ p: undefined }),
                t1_nowords: record({ t: '[removed]' }),
                t1_byreddit: record({ t: '[ Removed by Reddit ]' }),
                [THREAD]: record({ t: 'A title', b: 'The post', p: undefined }),
            },
            items_u_Bob: { t1_bobs: record({ t: 'Another account of theirs' }) },
            items_other: { t1_followed: record({ t: 'Someone else wrote this' }) },
        },
    )
    fill([cookie('reddit_session', 'alices')])
    chrome.extension.inIncognitoContext = false
    fetched.mockClear()
    globalThis.fetch = fetched
})

describe.each([
    ['in Chrome', inChrome],
    ["through Firefox's relay", inFirefox],
])('the words of the visitor’s own removed comments, %s', (_, send) => {
    it('come with who wrote them, for those told of and those still being counted', async () => {
        expect(await send(ask('t1_told', 't1_counting', 't1_told'))).toEqual({
            ok: true,
            author: 'Alice',
            words: { t1_told: { body: 'Told of > *removed*' }, t1_counting: { body: 'My own words' } },
        })
        expect(fetched).not.toHaveBeenCalled()
    })

    it('and so do a removed post’s title and text, in its own thread', async () => {
        const title = { title: 'A title', selftext: 'The post' }
        expect(await send(ask(THREAD))).toEqual({ ok: true, author: 'Alice', words: { [THREAD]: title } })
        // one with no text, and one whose text reddit had taken
        for (const b of [undefined, '[removed]']) {
            __getLocalStorage().items_u_Alice[THREAD].b = b
            expect((await send(ask(THREAD))).words).toEqual({ [THREAD]: { title: 'A title', selftext: '' } })
        }
        expect(await send(ask(THREAD), 'https://www.reveddit.com/v/pics/comments/zzz999/')).toEqual(NONE)
    })

    it('are none for what is up, was in another thread, has no words left or isn’t theirs', async () => {
        const others = ['t1_live', 't1_elsewhere', 't1_nothread', 't1_nowords', 't1_byreddit']
        const answer = await send(ask(...others, 't1_bobs', 't1_followed', 't1_unknown'))
        expect(answer).toEqual(NONE)
    })

    it('follow the thread at the tab’s address, by whichever of its links', async () => {
        for (const path of ['/v/pics/comments/ABC123', '/r/pics/comments/abc123/x/told/?context=3#t1_told'])
            expect((await send(ask('t1_told'), 'https://www.reveddit.com' + path)).words, path).toHaveProperty(
                't1_told',
            )
        for (const path of ['/', '/y/alice/', '/v/pics/', '/v/pics/comments/', '/v/pics/comments/zzz999/a_title/'])
            expect(await send(ask('t1_told'), 'https://www.reveddit.com' + path), path).toEqual(NONE)
    })

    it('are none before any check has seen an account, or while storage can’t be read', async () => {
        delete __getLocalStorage().last_logged_in_user
        expect(await send(ask('t1_told'))).toEqual(NONE)
        __resetStorage({}, { last_logged_in_user: 'Alice' })
        expect(await send(ask('t1_told'))).toEqual(NONE)
    })

    // Whoever uses the browser after a sign-out may be someone else
    it('are none, with no name, once nobody is signed in to reddit', async () => {
        fill([])
        expect(await send(ask('t1_told', 't1_counting', THREAD))).toEqual(NONE)
        fill([cookie('reddit_session', 'alices')])
        expect((await send(ask('t1_told'))).words).toHaveProperty('t1_told')
    })

    it.each([
        [undefined],
        [[]],
        ['t1_told'],
        [['told']],
        [['t5_told']],
        [['t1_told', 5]],
        [Array(501).fill('t1_told')],
    ])('refuses an ask that names no items (%#)', async ids => {
        expect(await send({ action: 'own-words', ids })).toEqual({ ok: false, error: 'bad_request' })
    })
})

describe('who gets them', () => {
    it.each([
        'https://reveddit.com/v/pics/comments/abc123/',
        'https://dev.reveddit.com/v/pics/comments/abc123/',
        'https://example.com/v/pics/comments/abc123/',
    ])('not %s', async url => {
        expect(await inFirefox(ask('t1_told'), url)).toEqual({ ok: false, error: 'forbidden' })
        const answer = await new Promise(resolve =>
            external.forEach(listener => listener(ask('t1_told'), { url, frameId: 0, tab: { ...TAB, url } }, resolve)),
        )
        expect(answer).toMatchObject({ ok: false, error: 'forbidden' })
    })

    it('not a frame in another page', async () => {
        expect(await inChrome(ask('t1_told'), SITE, 3)).toEqual(NONE)
    })

    it.each([
        ['in Chrome', (message, sender) => new Promise(done => external.forEach(hear => hear(message, sender, done)))],
        ['through the relay', (message, sender) => background.send(message, sender)],
    ])('a page loaded ahead of time, for its own thread, not the one on screen, %s', async (_, send) => {
        const other = 'https://www.reveddit.com/v/pics/comments/zzz999/a_title/'
        for (const onScreen of ['https://www.reddit.com/r/pics/', 'https://example.com/', 'chrome://newtab/', other]) {
            const { words } = await send(ask('t1_told'), loadedAhead(SITE, onScreen))
            expect(words, onScreen).toEqual({ t1_told: { body: 'Told of > *removed*' } })
        }
        expect(await send(ask('t1_told'), loadedAhead(other, SITE))).toEqual(NONE)
        expect(await send(ask('t1_told'), loadedAhead('https://example.com/', SITE))).toMatchObject({
            ok: false,
            error: 'forbidden',
        })
    })

    it('not a private window or a container in Firefox, nor Chrome’s incognito windows', async () => {
        const other = tab => inFirefox(ask('t1_told'), SITE, 0, tab)
        expect(await other({ incognito: true, cookieStoreId: 'firefox-private' })).toEqual(NONE)
        expect(await other({ cookieStoreId: 'firefox-container-2' })).toEqual(NONE)
        vi.stubGlobal('__BUILT_FOR__', 'chrome')
        chrome.extension.inIncognitoContext = true
        expect(await inChrome(ask('t1_told'))).toEqual(NONE)
    })

    it('and nothing is stored for the asking', async () => {
        const before = JSON.stringify([__getLocalStorage(), __getSyncStorage()])
        await inChrome(ask('t1_told', THREAD))
        expect(JSON.stringify([__getLocalStorage(), __getSyncStorage()])).toBe(before)
    })
})
