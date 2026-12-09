// Kept copies show at once (the user's rule of 2026-12-02): what the personal
// archive shows on a Reddit page from its own store comes with the page's
// arrival, or as soon as Reddit draws what it goes with, never after a wait
// for a minute's asks or for a check of Reddit's pages. A moderator's
// tombstone, Reddit's mark and a thread's post are asked about as soon as the
// page reads them, never with its first save of what it read (archive-page.ts
// SEND_EVERY_MS; the user, 12-09).
//
// Each row is one way a copy comes to show, on the real page code
// (archive-page.ts) wired to the real background (archive-background.ts) and
// store. Reddit's pages never answer, so a check that starts never ends. Add
// every new way a copy or the note comes to show to ROWS.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { parseHTML, DOMParser } from 'linkedom'
import browserMock, { __resetStorage } from '../mocks/webextension-polyfill.js'
import {
    POST,
    THREAD,
    CREATED_MS,
    comment,
    commentTree,
    postElement,
    thread,
    oldComment,
    oldPost,
    oldThread,
    listed,
    oldListing,
} from '../reddit-markup.js'
import { ARCHIVE_SETTINGS_KEY } from '../../src/src/storage'
import { ASKED_PER_MINUTE, handleArchiveMessage, _resetArchiveBackground } from '../../src/src/archive-background'
import { _resetArchiveCheck } from '../../src/src/archive-check'
import { keepComments, keepPosts, clearArchive, closeArchiveStore } from '../../src/src/archive-store'

const { startArchive, _resetArchivePage, SEND_EVERY_MS } = await import('../../src/src/archive-page')
const { KEPT_COPY } = await import('../../src/src/archive-fill')
const { STABLE_MS } = await import('../../src/src/archive-missing')

const record = (id, parent = POST) => ({
    id,
    post: POST,
    parent,
    subreddit: 'pics',
    author: 'someone',
    created: CREATED_MS,
    html: `<p>Words of ${id}</p>`,
    seen: CREATED_MS + 1000,
})
// The thread's post, kept from an earlier visit
const POST_RECORD = {
    id: POST,
    subreddit: 'pics',
    author: 'op',
    created: CREATED_MS - 60 * 1000,
    title: 'Why did the Romans build roads?',
    html: '<p>Words of the post</p>',
    seen: CREATED_MS + 1000,
}
const postCopy = () => document.querySelector(`[data-rev-post="${POST}"]`)
const missing = n => Array.from({ length: n }, (_, i) => record(`t1_m${i.toString(36)}`))
// A community's comment page (archive-listing.ts), and a comment read there
// minutes before CREATED_MS, with no parent, as the listing gives none
const COMMUNITY_PAGE = '/r/pics/comments/'
const listedAt = minutes => CREATED_MS - minutes * 60 * 1000
const listedRecord = (id, minutes) => ({ ...record(id, ''), created: listedAt(minutes) })

let document, checks
const placed = id => document.querySelector(`.rev-inserted-comment[data-rev-id="${id}"]`)
// IndexedDB's own work, which fake time doesn't move
const flush = async () => {
    for (let i = 0; i < 25; i++) await new Promise(resolve => setImmediate(resolve))
}
const run = async ms => {
    const end = Date.now() + ms
    while (Date.now() < end) {
        await flush()
        await vi.advanceTimersByTimeAsync(Math.min(50, end - Date.now()))
    }
    await flush()
}

const ROWS = [
    {
        way: 'a comment the thread no longer shows, and the note, at the page’s arrival',
        kept: [record('t1_a'), record('t1_gone', 't1_a')],
        page: () => thread([comment('t1_a')]),
        within: 100,
        shown: () => !!placed('t1_gone') && !!document.querySelector('.rev-archive-note'),
    },
    {
        way: 'old reddit’s "[removed]", at the page’s arrival',
        old: true,
        kept: [record('t1_rem')],
        page: () => oldThread([oldComment('t1_rem', { kind: 'removed' })]),
        within: 100,
        shown: () => !!document.querySelector(`.thing.comment > .entry .${KEPT_COPY}`),
    },
    {
        way: 'a moderator’s tombstone, at the page’s arrival',
        kept: [record('t1_tomb')],
        page: () => thread([comment('t1_live'), comment('t1_tomb', { kind: 'removed' })]),
        within: 100,
        shown: () => !!document.querySelector(`shreddit-comment[thingid="t1_tomb"] .${KEPT_COPY}`),
    },
    {
        way: 'a moderator’s tombstone, at the page’s arrival, on a thread missing more comments than a minute’s asks',
        kept: [...missing(ASKED_PER_MINUTE + 1), record('t1_tomb')],
        page: () =>
            thread([
                comment('t1_live'),
                comment('t1_tomb', { kind: 'removed', replies: comment('t1_reply', { parent: 't1_tomb' }) }),
            ]),
        // The background shows the missing copies first, in the store's turn,
        // which fake time here steps through slowly: still far under the
        // first save's wait
        within: 500,
        shown: () => !!document.querySelector(`shreddit-comment[thingid="t1_tomb"] .${KEPT_COPY}`),
    },
    {
        way: 'Reddit’s mark on a thread’s comment, at the page’s arrival',
        kept: [record('t1_red')],
        page: () => thread([comment('t1_red', { kind: 'reddit' }), comment('t1_live')]),
        within: 100,
        shown: () => !!document.querySelector(`shreddit-comment[thingid="t1_red"] .${KEPT_COPY}`),
    },
    {
        way: 'a thread’s post under the moderators’ title, at the page’s arrival',
        kept: [record('t1_live')],
        posts: [POST_RECORD],
        page: () =>
            postElement(POST, { author: 'op', postTitle: '[ Removed by moderator ]' }) + commentTree([comment('t1_live')]),
        within: 100,
        shown: () => !!postCopy(),
    },
    {
        way: 'old reddit’s post holding "[removed]", at the page’s arrival',
        old: true,
        kept: [record('t1_live')],
        posts: [POST_RECORD],
        page: () =>
            oldThread([oldComment('t1_live')], {
                postThing: oldPost(POST, { title: 'Why did the Romans build roads?', boxText: '<em>[removed]</em>' }),
            }),
        within: 100,
        shown: () => !!postCopy(),
    },
    {
        way: 'a thread’s post under Reddit’s banner alone, as Reddit draws it after the post read live',
        kept: [record('t1_live')],
        posts: [POST_RECORD],
        page: () => thread([comment('t1_live')]),
        before: async () => {
            await run(SEND_EVERY_MS + 500)
            expect(postCopy()).toBeNull()
            const banner = document.createElement('div')
            banner.setAttribute('slot', 'post-removed-banner')
            banner.textContent = 'Sorry, this post has been removed by the moderators of r/pics.'
            document.querySelector('shreddit-post').append(banner)
        },
        within: 100,
        shown: () => !!postCopy(),
    },
    {
        way: 'a comment the thread no longer shows, again when Reddit draws the tree anew while its check runs',
        kept: [record('t1_a'), record('t1_gone', 't1_a')],
        page: () => thread([comment('t1_a')]),
        before: async () => {
            await run(1000)
            expect(placed('t1_gone')).toBeTruthy()
            expect(checks).toBe(1)
            // Another sort: the same comments, in a tree drawn anew without the copy
            const box = document.createElement('div')
            box.innerHTML = comment('t1_a')
            document.querySelector('shreddit-comment-tree').replaceChildren(...box.childNodes)
            expect(placed('t1_gone')).toBeNull()
        },
        within: STABLE_MS + 200,
        shown: () => !!placed('t1_gone'),
    },
    {
        way: 'a comment a community’s comment page no longer lists, and its note, at the page’s arrival',
        old: true,
        path: COMMUNITY_PAGE,
        kept: [listedRecord('t1_l1', 3)],
        page: () => oldListing([listed('t1_l2', listedAt(2)), listed('t1_l0', listedAt(4))], { rendered: Date.now() }),
        within: 100,
        shown: () =>
            !!document.querySelector(`#siteTable > .rev-inserted-comment > .${KEPT_COPY}`) &&
            !!document.querySelector('.rev-archive-note'),
    },
    {
        way: 'Reddit’s mark on a comment a community’s comment page lists, at the page’s arrival',
        old: true,
        path: COMMUNITY_PAGE,
        kept: [listedRecord('t1_l1', 3)],
        page: () =>
            oldListing(
                [
                    listed('t1_l2', listedAt(2)),
                    listed('t1_l1', listedAt(3), { kind: 'reddit' }),
                    listed('t1_l0', listedAt(4)),
                ],
                { rendered: Date.now() },
            ),
        within: 100,
        shown: () => !!document.querySelector(`#thing_t1_l1 > .entry .${KEPT_COPY}`),
    },
]

describe('a kept copy shows at once', () => {
    beforeEach(async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: CREATED_MS + 60 * 60 * 1000 })
        __resetStorage({}, { last_logged_in_user: 'me', [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: 0 } })
        delete browserMock.storage.session
        _resetArchiveBackground()
        _resetArchiveCheck()
        browserMock.tabs.query = async () => []
        // Reddit's pages never answer
        globalThis.fetch = vi.fn(() => new Promise(() => {}))
        await clearArchive()
        checks = 0
    })

    afterEach(() => {
        _resetArchivePage()
        closeArchiveStore()
        vi.useRealTimers()
    })

    it.each(ROWS.map(row => [row.way, row]))(
        '%s',
        async (_, { old, path = THREAD, kept, posts, page, before, within, shown }) => {
            await keepComments(kept)
            if (posts) await keepPosts(posts, 'thread')
            const url = `https://${old ? 'old' : 'www'}.reddit.com${path}`
            const sender = { tab: { id: 5, url, incognito: false, cookieStoreId: 'firefox-default' }, frameId: 0, url }
            browserMock.runtime.sendMessage = async message => {
                if (message.action === 'archive-check') checks++
                return structuredClone(await handleArchiveMessage(structuredClone(message), sender))
            }
            browserMock.runtime.onMessage = { addListener: () => {} }
            const parsed = parseHTML(
                `<!doctype html><html${old ? '' : ' device="desktop"'}><body><shreddit-app><main>${page()}</main></shreddit-app></body></html>`,
                { location: { pathname: path, search: '', origin: url.slice(0, url.indexOf('/', 8)), href: url } },
            )
            document = parsed.document
            for (const [name, value] of Object.entries({
                window: parsed.window,
                document,
                MutationObserver: parsed.window.MutationObserver,
                Node: parsed.window.Node,
                DOMParser,
            })) {
                vi.stubGlobal(name, value)
            }
            await startArchive(!old)
            await before?.()
            await run(within)
            expect(shown()).toBe(true)
        },
    )
})
