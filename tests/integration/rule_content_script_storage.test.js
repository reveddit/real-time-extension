// A content script runs in every Reddit tab, in reddit.com's origin:
// - It never listens to storage. The browser would hand it every write the
//   extension makes, old and new values, in every tab (the 2026 lag reports
//   came from per-tab work on Reddit's pages). The background tells tabs of a
//   change instead (BELLS_CHANGED, ARCHIVE_CHANGED).
// - Its writes go through the background. It can't share the extension's
//   locks (storage.ts byBackground), and IndexedDB there would be reddit.com's,
//   which Reddit's own scripts can read: the personal archive's store is the
//   background's alone.
// The first rows read every module the content scripts are built from; add a
// module only by importing it, and the rows find it. The last row runs the
// archive's page code with every storage write watched.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { parseHTML, DOMParser } from 'linkedom'
import browserMock, { __resetStorage } from '../mocks/webextension-polyfill.js'
import {
    THREAD,
    comment,
    thread,
    listed,
    oldListing,
    postElement,
    postsFeed,
    profileComment,
    profileFeed,
    profilePost,
} from '../reddit-markup.js'

const SRC = new URL('../../src/src/', import.meta.url)
const ENTRIES = ['content.ts', 'content-revddit-start.ts']

// Every module an entry imports, as webpack bundles it
const moduleGraph = entries => {
    const seen = new Set()
    const visit = url => {
        if (seen.has(url.href)) return
        seen.add(url.href)
        const code = readFileSync(url, 'utf8')
        for (const [, path] of code.matchAll(/^import[^'"]*['"](\.{1,2}\/[^'"]+)['"]/gm)) {
            const found = ['.ts', '.tsx', '/index.ts'].map(end => new URL(path + end, url)).find(existsSync)
            if (found) visit(found)
        }
    }
    entries.forEach(entry => visit(new URL(entry, SRC)))
    return [...seen].map(href => new URL(href))
}
// Code, without its comments, which may name what the code mustn't do
const codeOf = url =>
    readFileSync(url, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
const offending = pattern =>
    moduleGraph(ENTRIES)
        .filter(url => pattern.test(codeOf(url)))
        .map(url => url.pathname.split('/src/').pop())

describe("the content scripts' modules", () => {
    it('are all read, the archive’s among them', () => {
        const names = moduleGraph(ENTRIES).map(url => url.pathname.split('/').pop())
        expect(names).toEqual(expect.arrayContaining(['content-reddit.ts', 'archive-page.ts', 'archive-fill.ts']))
        expect(names).not.toContain('archive-store.ts')
        expect(names).not.toContain('archive-background.ts')
    })

    it('never listen to storage', () => {
        expect(offending(/storage\s*\.\s*onChanged|onChanged\s*\.\s*addListener/)).toEqual([])
    })

    it('never open IndexedDB', () => {
        expect(offending(/indexedDB|IDBKeyRange/)).toEqual([])
    })

    it('the checks see each way of breaking them', () => {
        const listens = /storage\s*\.\s*onChanged|onChanged\s*\.\s*addListener/
        expect(listens.test('browser.storage.onChanged.addListener(f)')).toBe(true)
        expect(listens.test('chrome.storage .onChanged')).toBe(true)
        expect(/indexedDB/.test('const r = indexedDB.open(name)')).toBe(true)
    })
})

describe("the archive's page code", () => {
    afterEach(async () => {
        const { _resetArchivePage } = await import('../../src/src/archive-page')
        _resetArchivePage()
    })

    it('writes nothing itself: what it keeps goes to the background as messages', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        __resetStorage({}, { last_logged_in_user: 'me' })
        const { document, window } = parseHTML(
            `<html device="desktop"><body><main>${thread([comment('t1_a'), comment('t1_r', { kind: 'removed' }), comment('t1_d', { kind: 'deleted' })])}</main></body></html>`,
            { location: { pathname: THREAD } },
        )
        for (const [name, value] of Object.entries({
            window,
            document,
            DOMParser,
            MutationObserver: window.MutationObserver,
            Node: window.Node,
        })) {
            vi.stubGlobal(name, value)
        }
        vi.stubGlobal('indexedDB', { open: vi.fn() })
        const writes = [
            vi.spyOn(browserMock.storage.local, 'set'),
            vi.spyOn(browserMock.storage.sync, 'set'),
            vi.spyOn(chrome.storage.local, 'set'),
            vi.spyOn(chrome.storage.sync, 'set'),
        ]
        const sent = []
        browserMock.runtime.sendMessage = async message => {
            sent.push(message.action)
            return message.action === 'archive-state' ? { ok: true } : { ok: true, copies: [], later: [] }
        }
        browserMock.runtime.onMessage = { addListener() {} }
        const { startArchive, SEND_EVERY_MS } = await import('../../src/src/archive-page')
        await startArchive(true)
        await vi.advanceTimersByTimeAsync(SEND_EVERY_MS + 100)
        // It asks what's kept for the thread at once, about the tombstone as
        // the slice that read it ends (12-09), what's kept again once its
        // reading settles (Phase 2), and saves and drops with its first send:
        // messages too
        expect(sent).toEqual([
            'archive-state',
            'archive-kept',
            'archive-show',
            'archive-kept',
            'archive-save',
            'archive-drop',
        ])
        for (const write of writes) expect(write).not.toHaveBeenCalled()
        expect(indexedDB.open).not.toHaveBeenCalled()
    })

    // Step 2: old reddit's comment page of one community (archive-listing.ts)
    it("writes nothing itself on a community's comment page either", async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        __resetStorage({}, { last_logged_in_user: 'me' })
        const at = Date.UTC(2026, 11, 5, 12)
        const { document, window } = parseHTML(
            `<html><body>${oldListing(
                [
                    listed('t1_c', at - 60000),
                    listed('t1_b', at - 120000, { kind: 'reddit' }),
                    listed('t1_a', at - 180000, { text: '[deleted]' }),
                ],
                { rendered: at },
            )}</body></html>`,
            { location: { pathname: '/r/pics/comments/', search: '', origin: 'https://old.reddit.com' } },
        )
        for (const [name, value] of Object.entries({
            window,
            document,
            DOMParser,
            MutationObserver: window.MutationObserver,
            Node: window.Node,
        })) {
            vi.stubGlobal(name, value)
        }
        vi.stubGlobal('indexedDB', { open: vi.fn() })
        const writes = [
            vi.spyOn(browserMock.storage.local, 'set'),
            vi.spyOn(browserMock.storage.sync, 'set'),
            vi.spyOn(chrome.storage.local, 'set'),
            vi.spyOn(chrome.storage.sync, 'set'),
        ]
        const sent = []
        browserMock.runtime.sendMessage = async message => {
            sent.push(message.action)
            if (message.action === 'archive-state') return { ok: true }
            if (message.action === 'archive-listing-gaps')
                return { ok: true, gaps: [{ id: 't1_x', post: 't3_abc123', created: at - 100000 }], checks: true }
            return { ok: true, copies: [], later: [] }
        }
        browserMock.runtime.onMessage = { addListener() {} }
        const { startArchive } = await import('../../src/src/archive-page')
        await startArchive(false)
        await vi.advanceTimersByTimeAsync(500)
        expect(sent).toEqual([
            'archive-state',
            'archive-listing-save',
            'archive-listing-drop',
            'archive-listing-show',
            'archive-listing-gaps',
            'archive-listing-show',
        ])
        for (const write of writes) expect(write).not.toHaveBeenCalled()
        expect(indexedDB.open).not.toHaveBeenCalled()
    })

    // Step 3c: a thread page's post shown removed, its copy drawn under it
    it('writes nothing itself on a thread whose post shows removed, nor as it draws the post’s copy', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        __resetStorage({}, { last_logged_in_user: 'me' })
        const removedPost = postElement('t3_abc123', { author: 'op', postTitle: '[ Removed by moderator ]' })
        const { document, window } = parseHTML(
            `<html device="desktop"><body><main>${removedPost}${thread([comment('t1_a')])}</main></body></html>`,
            { location: { pathname: THREAD } },
        )
        for (const [name, value] of Object.entries({
            window,
            document,
            DOMParser,
            MutationObserver: window.MutationObserver,
            Node: window.Node,
        })) {
            vi.stubGlobal(name, value)
        }
        vi.stubGlobal('indexedDB', { open: vi.fn() })
        const writes = [
            vi.spyOn(browserMock.storage.local, 'set'),
            vi.spyOn(browserMock.storage.sync, 'set'),
            vi.spyOn(chrome.storage.local, 'set'),
            vi.spyOn(chrome.storage.sync, 'set'),
        ]
        const sent = []
        const copy = {
            id: 't3_abc123',
            author: 'op',
            html: '<p>Words</p>',
            readAt: 1000,
            removedAt: 2000,
            title: 'A title',
        }
        browserMock.runtime.sendMessage = async message => {
            sent.push(message.action)
            if (message.action === 'archive-state') return { ok: true }
            if (message.action === 'archive-post-show') return { ok: true, copy }
            return { ok: true, copies: [], later: [] }
        }
        browserMock.runtime.onMessage = { addListener() {} }
        const { startArchive, SEND_EVERY_MS } = await import('../../src/src/archive-page')
        await startArchive(true)
        await vi.advanceTimersByTimeAsync(SEND_EVERY_MS + 100)
        expect(sent).toContain('archive-post-show')
        expect(document.querySelector('[data-rev-post="t3_abc123"]')).not.toBeNull()
        for (const write of writes) expect(write).not.toHaveBeenCalled()
        expect(indexedDB.open).not.toHaveBeenCalled()
    })

    // Step 4: a person's profile page (archive-profile.ts), which keeps what it
    // lists and drops a copy whose words it lists erased
    it("writes nothing itself on a person's profile page either", async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        __resetStorage({}, { last_logged_in_user: 'me' })
        const { document, window } = parseHTML(
            `<html device="desktop"><body><main>${profileFeed(
                [
                    profileComment('t1_c'),
                    profilePost('t3_b', { author: 'someone' }),
                    profileComment('t1_a', { text: '[deleted]' }),
                ],
                { observed: 1 },
            )}</main></body></html>`,
            { location: { pathname: '/user/someone/', search: '', origin: 'https://www.reddit.com' } },
        )
        for (const [name, value] of Object.entries({
            window,
            document,
            DOMParser,
            MutationObserver: window.MutationObserver,
            Node: window.Node,
        })) {
            vi.stubGlobal(name, value)
        }
        vi.stubGlobal('indexedDB', { open: vi.fn() })
        const writes = [
            vi.spyOn(browserMock.storage.local, 'set'),
            vi.spyOn(browserMock.storage.sync, 'set'),
            vi.spyOn(chrome.storage.local, 'set'),
            vi.spyOn(chrome.storage.sync, 'set'),
        ]
        const sent = []
        browserMock.runtime.sendMessage = async message => {
            sent.push(message.action)
            if (message.action === 'archive-state') return { ok: true, on: true, profile: true }
            return { ok: true, kept: 1 }
        }
        browserMock.runtime.onMessage = { addListener() {} }
        const { startArchive, SEND_EVERY_MS } = await import('../../src/src/archive-page')
        await startArchive(true)
        await vi.advanceTimersByTimeAsync(SEND_EVERY_MS + 100)
        expect(sent).toEqual(['archive-state', 'archive-profile-save', 'archive-profile-drop'])
        for (const write of writes) expect(write).not.toHaveBeenCalled()
        expect(indexedDB.open).not.toHaveBeenCalled()
    })

    // And its comments tab, judged as it's read again (archive-profile-judge.ts):
    // what it no longer lists put back among its cards, and checked
    it("writes nothing itself as it judges a person's comments tab", async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        __resetStorage({}, { last_logged_in_user: 'me' })
        const { document, window } = parseHTML(
            `<html device="desktop"><body><main>${profileFeed([
                profileComment('t1_c', { created: '2026-11-27T07:52:53.242000+0000' }),
                profileComment('t1_a', { created: '2026-11-27T06:52:53.242000+0000' }),
            ])}</main></body></html>`,
            { location: { pathname: '/user/someone/comments/', search: '', origin: 'https://www.reddit.com' } },
        )
        for (const [name, value] of Object.entries({
            window,
            document,
            DOMParser,
            MutationObserver: window.MutationObserver,
            Node: window.Node,
        })) {
            vi.stubGlobal(name, value)
        }
        vi.stubGlobal('indexedDB', { open: vi.fn() })
        const writes = [
            vi.spyOn(browserMock.storage.local, 'set'),
            vi.spyOn(browserMock.storage.sync, 'set'),
            vi.spyOn(chrome.storage.local, 'set'),
            vi.spyOn(chrome.storage.sync, 'set'),
        ]
        const sent = []
        const missing = { id: 't1_b', created: Date.UTC(2026, 10, 27, 7, 20) }
        browserMock.runtime.sendMessage = async message => {
            sent.push(message.action)
            if (message.action === 'archive-state') return { ok: true, on: true, profile: true }
            if (message.action === 'archive-profile-gaps') return { ok: true, gaps: [missing], checks: true }
            if (message.action === 'archive-profile-show') {
                return { ok: true, copies: [{ ...missing, author: 'someone', html: '<p>Words</p>', readAt: 1000 }], later: [] }
            }
            if (message.action === 'archive-profile-check') return { ok: true, verdicts: { t1_b: 'removed' } }
            return { ok: true, kept: 1 }
        }
        browserMock.runtime.onMessage = { addListener() {} }
        const { startArchive, SEND_EVERY_MS } = await import('../../src/src/archive-page')
        await startArchive(true)
        await vi.advanceTimersByTimeAsync(SEND_EVERY_MS + 100)
        expect(sent).toEqual([
            'archive-state',
            'archive-profile-gaps',
            'archive-profile-show',
            'archive-profile-check',
            'archive-profile-save',
        ])
        expect(document.querySelector('.rev-inserted-comment')).not.toBeNull()
        for (const write of writes) expect(write).not.toHaveBeenCalled()
        expect(indexedDB.open).not.toHaveBeenCalled()
    })

    // Step 3b: a community's page of posts (archive-posts.ts)
    it("writes nothing itself on a community's page of posts either", async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        __resetStorage({}, { last_logged_in_user: 'me' })
        const { document, window } = parseHTML(
            `<html device="desktop"><body><main>${postsFeed(
                [postElement('t3_a', { card: true }), postElement('t3_b', { card: true })],
                { ads: 1 },
            )}</main></body></html>`,
            { location: { pathname: '/r/pics/new/', search: '', origin: 'https://www.reddit.com' } },
        )
        for (const [name, value] of Object.entries({
            window,
            document,
            DOMParser,
            MutationObserver: window.MutationObserver,
            Node: window.Node,
        })) {
            vi.stubGlobal(name, value)
        }
        vi.stubGlobal('indexedDB', { open: vi.fn() })
        const writes = [
            vi.spyOn(browserMock.storage.local, 'set'),
            vi.spyOn(browserMock.storage.sync, 'set'),
            vi.spyOn(chrome.storage.local, 'set'),
            vi.spyOn(chrome.storage.sync, 'set'),
        ]
        const sent = []
        browserMock.runtime.sendMessage = async message => {
            sent.push(message.action)
            return { ok: true, kept: 2 }
        }
        browserMock.runtime.onMessage = { addListener() {} }
        const { startArchive, SEND_EVERY_MS } = await import('../../src/src/archive-page')
        await startArchive(true)
        await vi.advanceTimersByTimeAsync(SEND_EVERY_MS + 100)
        expect(sent).toEqual(['archive-state', 'archive-posts-save'])
        for (const write of writes) expect(write).not.toHaveBeenCalled()
        expect(indexedDB.open).not.toHaveBeenCalled()
    })

    // Step 3d: a community's new posts judged, a copy drawn among its cards and checked
    it("writes nothing itself on a community's new posts, nor as it draws and checks a copy there", async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        __resetStorage({}, { last_logged_in_user: 'me' })
        const at = Date.now()
        const card = (id, ago) =>
            postElement(id, {
                card: true,
                postTitle: 'A title',
                created: new Date(at - ago).toISOString(),
                text: '<p>Words</p>',
            })
        const { document, window } = parseHTML(
            `<html device="desktop"><body><main>${postsFeed([card('t3_c', 600000), card('t3_a', 1800000)], {
                ads: 1,
            })}</main></body></html>`,
            { location: { pathname: '/r/pics/new/', search: '', origin: 'https://www.reddit.com' } },
        )
        for (const [name, value] of Object.entries({
            window,
            document,
            DOMParser,
            MutationObserver: window.MutationObserver,
            Node: window.Node,
        })) {
            vi.stubGlobal(name, value)
        }
        vi.stubGlobal('indexedDB', { open: vi.fn() })
        const writes = [
            vi.spyOn(browserMock.storage.local, 'set'),
            vi.spyOn(browserMock.storage.sync, 'set'),
            vi.spyOn(chrome.storage.local, 'set'),
            vi.spyOn(chrome.storage.sync, 'set'),
        ]
        const sent = []
        const copy = { id: 't3_b', author: 'someone', html: '<p>Words</p>', readAt: 1000, created: at - 1200000 }
        browserMock.runtime.sendMessage = async message => {
            sent.push(message.action)
            if (message.action === 'archive-state') return { ok: true }
            if (message.action === 'archive-posts-gaps') {
                return { ok: true, gaps: [{ id: 't3_b', created: at - 1200000 }], checks: true }
            }
            if (message.action === 'archive-posts-show') return { ok: true, copies: [{ ...copy, title: 'A title' }], later: [] }
            if (message.action === 'archive-posts-check') {
                return { ok: true, verdicts: { t3_b: 'removed' }, copies: [], later: [] }
            }
            return { ok: true, kept: 2 }
        }
        browserMock.runtime.onMessage = { addListener() {} }
        const { startArchive, SEND_EVERY_MS } = await import('../../src/src/archive-page')
        await startArchive(true)
        await vi.advanceTimersByTimeAsync(SEND_EVERY_MS + 100)
        expect(sent).toEqual([
            'archive-state',
            'archive-posts-gaps',
            'archive-posts-show',
            'archive-posts-check',
            'archive-posts-save',
        ])
        expect(document.querySelector('shreddit-feed > .rev-inserted-comment')).not.toBeNull()
        for (const write of writes) expect(write).not.toHaveBeenCalled()
        expect(indexedDB.open).not.toHaveBeenCalled()
    })
})
