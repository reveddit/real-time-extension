// The extension's post note (content-reddit.ts) and the reader's copy of a
// removed post (archive-posts.ts, Step 3c of SUBREDDIT-REMOVALS-PLAN-2026-12.md):
// one extension box per post, and no reveddit.com link beside a kept copy.
// The note names its post on both sites, so the copy can take its place; one
// drawn while the copy shows, as when Reddit draws its banner after the copy
// went in, waits hidden, and shows when the copy goes.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { parseHTML, DOMParser } from 'linkedom'
import browserMock, { __resetStorage } from '../mocks/webextension-polyfill.js'
import { POST, THREAD, CREATED_MS, oldPost, oldThread, postElement } from '../reddit-markup.js'

// content-common.ts asks where it's running as it loads
globalThis.location.hostname = 'www.reddit.com'
const { redditModifications } = await import('../../src/src/content-reddit')
const { placePostCopy, postNoteOf, removeKeptCopies } = await import('../../src/src/archive-fill')
const { _resetArchivePage } = await import('../../src/src/archive-page')

const BANNER = 'Sorry, this post has been removed by the moderators of r/pics.'
const COPY = {
    id: POST,
    author: 'op',
    html: '<p>Words</p>',
    readAt: CREATED_MS,
    removedAt: CREATED_MS,
    title: 'Why did the Romans build roads?',
}

let document
const open = async html => {
    let window
    ;({ document, window } = parseHTML(html, { location: { pathname: THREAD } }))
    for (const [name, value] of Object.entries({
        window,
        document,
        DOMParser,
        MutationObserver: window.MutationObserver,
        Node: window.Node,
    })) {
        vi.stubGlobal(name, value)
    }
    await redditModifications({}, true, [], [])
    await vi.advanceTimersByTimeAsync(0)
}
const newRedditPage = (banner = BANNER) =>
    `<html device="desktop"><body><main>${postElement(POST, {
        author: 'op',
        postTitle: '[ Removed by moderator ]',
        banner,
    })}</main></body></html>`
const copy = () => document.querySelector(`[data-rev-post="${POST}"]`)

beforeEach(() => {
    __resetStorage({}, { last_logged_in_user: 'me' })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    browserMock.runtime.sendMessage = async () => undefined
    browserMock.runtime.onMessage = { addListener: () => {} }
})

afterEach(() => {
    _resetArchivePage()
    delete browserMock.runtime.onMessage
    vi.useRealTimers()
    vi.unstubAllGlobals()
})

const oldRedditPage = () =>
    '<html><head><meta name="robots" content="noindex,nofollow"></head><body>' +
    oldThread([], { postThing: oldPost(POST, { title: '[ Removed by moderator ]' }) }) +
    '</body></html>'

// It can't tell who removed the post, so it says "removed" and no more
describe('the words of the post note', () => {
    const NOT_VISIBLE = 'It is not currently visible in r/pics and may not appear in web search results.'

    it('on new reddit', async () => {
        await open(newRedditPage())
        expect(postNoteOf(POST).querySelector('.rev-new-reddit-message-content').firstElementChild.textContent).toBe(
            `This post was removed. More details may appear in a message above from reddit. ${NOT_VISIBLE}`,
        )
    })

    it('on old reddit, with a link to the post on new Reddit', async () => {
        await open(oldRedditPage())
        const text = postNoteOf(POST).querySelector('.md p')
        expect(text.textContent).toBe(
            `This post was removed. View the post on new Reddit for more details. ${NOT_VISIBLE}`,
        )
        const link = text.querySelector('a')
        expect([link.textContent, link.href]).toEqual(['on new Reddit', `https://sh.reddit.com${THREAD}`])
    })
})

describe('the post note and a kept post’s copy', () => {
    it('names its post on new reddit, under the post, so a copy can take its place', async () => {
        await open(newRedditPage())
        const note = postNoteOf(POST)
        expect(note).toBeDefined()
        expect(document.querySelector('shreddit-post').nextElementSibling).toBe(note)
        expect(note.style.display).not.toBe('none')
    })

    it('names its post atop old reddit’s page too', async () => {
        await open(oldRedditPage())
        const note = postNoteOf(POST)
        expect(note.classList.contains('reddit-infobar')).toBe(true)
        expect(document.querySelector('div.content[role="main"]').firstElementChild).toBe(note)
    })

    it('waits hidden when Reddit draws its banner after the copy went in, one box for the post, and shows when the copy goes', async () => {
        await open(newRedditPage(''))
        expect(postNoteOf(POST)).toBeUndefined()
        // The moderators' title is mark enough for the copy (archive-page.ts)
        placePostCopy(document.querySelector('shreddit-post'), COPY, 'removed', [])
        const banner = document.createElement('div')
        banner.setAttribute('slot', 'post-removed-banner')
        banner.textContent = BANNER
        document.querySelector('shreddit-post').append(banner)
        await vi.advanceTimersByTimeAsync(0)
        const note = postNoteOf(POST)
        expect(note.style.display).toBe('none')
        // Beside the copy, only the hidden note links to reveddit.com
        const shownLinks = [...document.querySelectorAll('a[href*="reveddit.com"]')].filter(
            a => !a.closest('[data-rev-hidden]'),
        )
        expect(shownLinks).toEqual([])
        expect(copy()).not.toBeNull()
        removeKeptCopies([POST])
        expect(copy()).toBeNull()
        expect(note.style.display).not.toBe('none')
        expect(note.hasAttribute('data-rev-hidden')).toBe(false)
    })
})
