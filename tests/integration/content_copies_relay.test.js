// The content script's relay for reveddit.com's asks of the archive (3b of
// PLAN-0.0.6.2-2026-12.md): a page posts { type: 'reveddit-copies-request',
// id, message } to itself, and gets { type: 'reveddit-copies-response', id,
// reply } back at its own origin. Only its own window's posts, of that type,
// with a numeric id, go on, and only the two asks, built from plain values;
// anything else goes nowhere. The background judges the rest
// (archive_site_copies.test.js).

import { describe, it, expect, vi } from 'vitest'

const REVEDDIT = 'https://www.reveddit.com/v/pics/comments/abc123/a_title/'

// The page's window as the content script sees it: what it listens to, and
// what it posts back
const open = async (href = REVEDDIT, answer = async () => ({ ok: true, ids: [] })) => {
    vi.resetModules()
    vi.doMock('../../src/src/content-reddit', () => ({ redditModifications: vi.fn() }))
    vi.doMock('../../src/src/content-revddit', () => ({ revdditModifications: vi.fn() }))
    const listeners = []
    const posted = []
    const window = {
        location: new URL(href),
        localStorage: { setItem() {}, removeItem() {} },
        addEventListener: (type, listener) => type === 'message' && listeners.push(listener),
        removeEventListener: (type, listener) => listeners.splice(listeners.indexOf(listener), 1),
        postMessage: (data, origin) => posted.push({ data, origin }),
    }
    vi.stubGlobal('window', window)
    vi.stubGlobal('document', { readyState: 'complete' })
    await import('../mocks/chrome-api.js')
    const { default: browser, __resetStorage } = await import('../mocks/webextension-polyfill.js')
    __resetStorage({ user_subscriptions: {}, other_subscriptions: {}, options: {} })
    browser.runtime.onMessage = { addListener: vi.fn() }
    browser.runtime.getManifest = () => ({ version: '0.0.6.2' })
    const sent = []
    browser.runtime.sendMessage = vi.fn(async message => {
        sent.push(message)
        return answer(message)
    })
    await import('../../src/src/content.ts')
    const settled = () => new Promise(resolve => setTimeout(resolve, 0))
    // A post from the page itself unless another source is given
    const post = async (data, source = window) => {
        for (const listener of [...listeners]) listener({ source, data })
        await settled()
        await settled()
    }
    return { window, listeners, posted, sent, post }
}

const ASK = { action: 'local-copies', ids: ['t1_a', 't1_b'] }

describe("the content script's relay for the site's asks of the archive", () => {
    it('sends each ask on, and posts its answer back to the page’s own origin under its id', async () => {
        const answers = { 'local-copies': { ok: true, ids: ['t1_a'] }, 'local-copy': { ok: false, error: 'not_found' } }
        const page = await open(REVEDDIT, async message => answers[message.action])
        await page.post({ type: 'reveddit-copies-request', id: 1, message: ASK })
        await page.post({ type: 'reveddit-copies-request', id: 2, message: { action: 'local-copy', id: 't1_b' } })
        expect(page.sent).toEqual([ASK, { action: 'local-copy', id: 't1_b' }])
        expect(page.posted).toEqual([
            {
                data: { type: 'reveddit-copies-response', id: 1, reply: { ok: true, ids: ['t1_a'] } },
                origin: 'https://www.reveddit.com',
            },
            {
                data: { type: 'reveddit-copies-response', id: 2, reply: { ok: false, error: 'not_found' } },
                origin: 'https://www.reveddit.com',
            },
        ])
    })

    it('sends on only the asked values, as plain ones, leaving the background to refuse the rest', async () => {
        const page = await open()
        const many = Array.from({ length: 501 }, (_, i) => `t1_${i}`)
        for (const message of [
            { action: 'local-copies', ids: ['t1_a', 7, { id: 't1_b' }], id: 't1_c', extra: 'x' },
            { action: 'local-copies', ids: many },
            { action: 'local-copies', ids: 't1_a' },
            { action: 'local-copy', id: 't1_a', ids: ['t1_b'] },
            { action: 'local-copy', id: ['t1_a'] },
        ]) {
            await page.post({ type: 'reveddit-copies-request', id: 3, message })
        }
        expect(page.sent).toEqual([
            { action: 'local-copies', ids: ['t1_a', '', ''] },
            { action: 'local-copies', ids: undefined },
            { action: 'local-copies', ids: undefined },
            { action: 'local-copy', id: 't1_a' },
            { action: 'local-copy', id: undefined },
        ])
    })

    const ignored = [
        ['a post from another window', { type: 'reveddit-copies-request', id: 4, message: ASK }, {}],
        ['a post of another type', { type: 'reveddit-bridge-request-x', id: 4, message: ASK }],
        ['a post with no type', { id: 4, message: ASK }],
        ['a post whose id is not a number', { type: 'reveddit-copies-request', id: '4', message: ASK }],
        ['a post with no id', { type: 'reveddit-copies-request', message: ASK }],
        ['an empty post', null],
    ]
    it.each(ignored)('ignores %s', async (_, data, source) => {
        const page = await open()
        await page.post(data, source)
        expect(page.sent).toEqual([])
        expect(page.posted).toEqual([])
    })

    it.each([
        ['an archive message', { action: 'archive-removals', community: 'pics' }],
        ["the bridge's fetch", { action: 'bridge-fetch', url: 'https://www.reddit.com/user/spez/about/.json' }],
        ['no action', { ids: ['t1_a'] }],
        ['no message', undefined],
    ])('answers %s as a bad request without sending it on', async (_, message) => {
        const page = await open()
        await page.post({ type: 'reveddit-copies-request', id: 5, message })
        expect(page.sent).toEqual([])
        expect(page.posted).toEqual([
            {
                data: { type: 'reveddit-copies-response', id: 5, reply: { ok: false, error: 'bad_request' } },
                origin: 'https://www.reveddit.com',
            },
        ])
    })

    it.each([
        ['fails', async () => Promise.reject(new Error('Could not establish connection.'))],
        ['answers nothing', async () => undefined],
    ])('still answers when the background %s', async (_, answer) => {
        const page = await open(REVEDDIT, answer)
        await page.post({ type: 'reveddit-copies-request', id: 6, message: ASK })
        expect(page.posted.map(p => p.data)).toEqual([
            { type: 'reveddit-copies-response', id: 6, reply: { ok: false, error: 'failed' } },
        ])
    })

    it('stops listening once an update leaves it behind, so the new script answers', async () => {
        const page = await open()
        const id = chrome.runtime.id
        chrome.runtime.id = undefined
        try {
            await page.post({ type: 'reveddit-copies-request', id: 7, message: ASK })
        } finally {
            chrome.runtime.id = id
        }
        expect(page.sent).toEqual([])
        expect(page.posted).toEqual([])
        await page.post({ type: 'reveddit-copies-request', id: 8, message: ASK })
        expect(page.sent).toEqual([])
    })

    it('isn’t there on reddit.com pages', async () => {
        const page = await open('https://www.reddit.com/r/pics/comments/abc123/a_title/')
        await page.post({ type: 'reveddit-copies-request', id: 9, message: ASK })
        expect(page.listeners).toEqual([])
        expect(page.sent).toEqual([])
        expect(page.posted).toEqual([])
    })
})

// The ask whether a user page is the visitor's own (bridge.ts answerOwnPage)
// goes the same way, as { type: 'reveddit-own-page-request', id, user }, and so
// does the bridge's fetch, with own: true when the page asks for the visitor's
// own items (own_page.test.js, bridge.test.ts)
describe("the content script's relay for the visitor's own page", () => {
    const PROFILE = 'https://www.reveddit.com/y/alice/'

    it('sends the name on, and posts the answer back to the page’s own origin under its id', async () => {
        const page = await open(PROFILE, async () => ({ ok: true, own: 'yes' }))
        await page.post({ type: 'reveddit-own-page-request', id: 1, user: 'alice', more: 1 })
        await page.post({ type: 'reveddit-own-page-request', id: 2, user: { name: 'alice' } })
        expect(page.sent).toEqual([
            { action: 'own-page', user: 'alice' },
            { action: 'own-page', user: undefined },
        ])
        expect(page.posted).toEqual(
            [1, 2].map(id => ({
                data: { type: 'reveddit-own-page-response', id, reply: { ok: true, own: 'yes' } },
                origin: 'https://www.reveddit.com',
            })),
        )
    })

    it('takes no other window’s ask, and none on reddit.com', async () => {
        const page = await open(PROFILE)
        await page.post({ type: 'reveddit-own-page-request', id: 1, user: 'alice' }, {})
        await page.post({ type: 'reveddit-own-page-request', id: 'x', user: 'alice' })
        const reddit = await open('https://www.reddit.com/user/alice/')
        await reddit.post({ type: 'reveddit-own-page-request', id: 1, user: 'alice' })
        expect([page.sent, page.posted, reddit.sent, reddit.posted]).toEqual([[], [], [], []])
    })

    it('still answers when the background fails, and stops once an update leaves it behind', async () => {
        const page = await open(PROFILE, async () => Promise.reject(new Error('Could not establish connection.')))
        await page.post({ type: 'reveddit-own-page-request', id: 1, user: 'alice' })
        expect(page.posted.map(p => p.data.reply)).toEqual([{ ok: false, error: 'failed' }])
        const id = chrome.runtime.id
        chrome.runtime.id = undefined
        try {
            await page.post({ type: 'reveddit-own-page-request', id: 2, user: 'alice' })
        } finally {
            chrome.runtime.id = id
        }
        expect(page.posted).toHaveLength(1)
    })

    it('passes own on with the bridge’s fetch only when it’s true', async () => {
        const page = await open(PROFILE, async () => ({ ok: true, status: 200 }))
        const url = 'https://www.reddit.com/user/alice/.json'
        await page.post({ type: 'reveddit-bridge-request', id: 1, url })
        await page.post({ type: 'reveddit-bridge-request', id: 2, url, own: true })
        await page.post({ type: 'reveddit-bridge-request', id: 3, url, own: 'yes' })
        expect(page.sent).toEqual([
            { action: 'bridge-fetch', url },
            { action: 'bridge-fetch', url, own: true },
            { action: 'bridge-fetch', url },
        ])
    })
})

// And the ask for the words of the visitor's own removed comments in a thread
// (bridge.ts answerOwnWords, own_words.test.js), as
// { type: 'reveddit-own-words-request', id, ids }
describe("the content script's relay for the visitor's own words", () => {
    const REPLY = { ok: true, author: 'alice', words: { t1_a: { body: 'Hello' } } }

    it('sends the names on as strings, and posts the answer back to the page’s own origin', async () => {
        const page = await open(REVEDDIT, async () => REPLY)
        await page.post({ type: 'reveddit-own-words-request', id: 1, ids: ['t1_a', { name: 't1_b' }], url: 'x' })
        await page.post({ type: 'reveddit-own-words-request', id: 2, ids: 't1_a' })
        await page.post({ type: 'reveddit-own-words-request', id: 3, ids: Array(501).fill('t1_a') })
        expect(page.sent).toEqual([
            { action: 'own-words', ids: ['t1_a', ''] },
            { action: 'own-words', ids: undefined },
            { action: 'own-words', ids: undefined },
        ])
        expect(page.posted).toEqual(
            [1, 2, 3].map(id => ({
                data: { type: 'reveddit-own-words-response', id, reply: REPLY },
                origin: 'https://www.reveddit.com',
            })),
        )
    })

    it('takes no other window’s ask, and none on reddit.com', async () => {
        const page = await open()
        await page.post({ type: 'reveddit-own-words-request', id: 1, ids: ['t1_a'] }, {})
        await page.post({ type: 'reveddit-own-words-request', id: 'x', ids: ['t1_a'] })
        const reddit = await open('https://www.reddit.com/r/pics/comments/abc123/a_title/')
        await reddit.post({ type: 'reveddit-own-words-request', id: 1, ids: ['t1_a'] })
        expect([page.sent, page.posted, reddit.sent, reddit.posted]).toEqual([[], [], [], []])
    })

    it('still answers when the background fails, and stops once an update leaves it behind', async () => {
        const page = await open(REVEDDIT, async () => Promise.reject(new Error('Could not establish connection.')))
        await page.post({ type: 'reveddit-own-words-request', id: 1, ids: ['t1_a'] })
        expect(page.posted.map(p => p.data.reply)).toEqual([{ ok: false, error: 'failed' }])
        const id = chrome.runtime.id
        chrome.runtime.id = undefined
        try {
            await page.post({ type: 'reveddit-own-words-request', id: 2, ids: ['t1_a'] })
        } finally {
            chrome.runtime.id = id
        }
        expect(page.posted).toHaveLength(1)
    })
})
