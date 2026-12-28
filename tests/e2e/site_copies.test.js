// E2E: what a www.reveddit.com page may ask of the personal archive (3b of
// PLAN-0.0.6.2-2026-12.md), in the built extension in Chromium: through
// externally_connectable, the site's path in Chrome and Edge, and through the
// content script's relay, which every build runs. Only a known removal's copy,
// a comment's or a post's, of the page shown is listed or given.
// Prerequisites: run `yarn build-chrome-dev` first.

import { test, expect } from './fixtures.js'

const SITE = 'https://www.reveddit.com/v/pics/comments/abc123/a_title/'
const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 11, 12)
// As the store keeps a comment
const record = (id, changes = {}) => ({
    id,
    post: 't3_abc123',
    parent: 't3_abc123',
    subreddit: 'pics',
    community: 'pics',
    author: 'someone',
    authorKey: 'someone',
    created: NOW - 2 * DAY,
    score: 3,
    html: `<p>Words of ${id}</p>`,
    firstSeen: NOW - DAY,
    readAt: NOW - DAY,
    lastSeen: NOW,
    bytes: 200,
    ...changes,
})
const seed = (worker, name, records) =>
    worker.evaluate(
        async ([name, records]) => {
            const db = await new Promise((resolve, reject) => {
                const r = indexedDB.open('personal-archive')
                r.onsuccess = () => resolve(r.result)
                r.onerror = () => reject(r.error)
            })
            await new Promise((resolve, reject) => {
                const tx = db.transaction(name, 'readwrite')
                records.forEach(record => tx.objectStore(name).put(record))
                tx.oncomplete = resolve
                tx.onerror = () => reject(tx.error)
            })
            db.close()
        },
        [name, records],
    )

// The site's two ways to ask, from its page
const inChrome = (page, extensionId, message) =>
    page.evaluate(
        ([extensionId, message]) =>
            new Promise(resolve => chrome.runtime.sendMessage(extensionId, message, reply => resolve(reply))),
        [extensionId, message],
    )
const throughRelay = (page, message, id) =>
    page.evaluate(
        ([message, id]) =>
            new Promise(resolve => {
                const listener = e => {
                    if (e.source !== window || e.data?.type !== 'reveddit-copies-response' || e.data.id !== id) return
                    window.removeEventListener('message', listener)
                    resolve(e.data.reply)
                }
                window.addEventListener('message', listener)
                window.postMessage({ type: 'reveddit-copies-request', id, message }, location.origin)
            }),
        [message, id],
    )

test('a reveddit.com page learns which removed comments and posts have copies, and gets one, both ways', async ({
    context,
    worker,
    extensionId,
}) => {
    await worker.evaluate(() => chrome.storage.local.set({ personal_archive: { on: true, days: 30, resetAt: 0 } }))
    await context.route(SITE, route =>
        route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body><p>A thread</p></body></html>' }),
    )
    const page = await context.newPage()
    await page.goto(SITE)
    // The first ask makes the store, which holds nothing yet
    const ASK = { action: 'local-copies', ids: ['t1_kept', 't1_plain', 't1_gone', 't1_dead'] }
    expect(await inChrome(page, extensionId, ASK)).toEqual({ ok: true, ids: [] })
    await seed(worker, 'comments', [
        record('t1_kept', { removedAt: NOW, how: 'thread' }),
        record('t1_plain'),
        record('t1_gone', { goneAt: NOW }),
        // An account deleted before it was read, in another community's thread
        record('t1_dead', {
            removedAt: NOW,
            how: 'thread',
            post: 't3_dead',
            parent: 't3_dead',
            subreddit: 'news',
            community: 'news',
            author: '[deleted]',
            authorKey: '[deleted]',
        }),
    ])
    const COPY = {
        ok: true,
        copy: {
            id: 't1_kept',
            author: 'someone',
            html: '<p>Words of t1_kept</p>',
            created: NOW - 2 * DAY,
            score: 3,
            readAt: NOW - DAY,
            removedAt: NOW,
        },
    }
    const NOT_FOUND = { ok: false, error: 'not_found' }
    // As the store keeps a post: this thread's own, removed, an ordinary copy,
    // and two removed ones with no text, one of them a link
    const post = (id, changes = {}) => {
        const { post, parent, ...fields } = record(id, changes)
        return { ...fields, title: `Title of ${id}` }
    }
    await seed(worker, 'posts', [
        post('t3_abc123', { removedAt: NOW, how: 'thread' }),
        post('t3_plain'),
        post('t3_titled', { removedAt: NOW, how: 'thread', html: '' }),
        { ...post('t3_linked', { removedAt: NOW, how: 'thread', html: '' }), link: 'https://example.com/story' },
    ])
    const ASK_POSTS = { action: 'local-copies', ids: ['t3_plain', 't3_abc123', 't3_titled', 't3_linked'] }
    const OF_PERSON = {
        ok: true,
        ids: ['t3_abc123', 't3_titled', 't3_linked'],
        linkOnly: ['t3_linked'],
        titleOnly: ['t3_titled'],
    }
    const POST_COPY = {
        ok: true,
        copy: { ...COPY.copy, id: 't3_abc123', title: 'Title of t3_abc123', html: '<p>Words of t3_abc123</p>' },
    }
    expect(await inChrome(page, extensionId, ASK)).toEqual({ ok: true, ids: ['t1_kept'] })
    expect(await inChrome(page, extensionId, ASK_POSTS)).toEqual({ ok: true, ids: ['t3_abc123'] })
    expect(await inChrome(page, extensionId, { action: 'local-copy', id: 't3_abc123' })).toEqual(POST_COPY)
    expect(await inChrome(page, extensionId, { action: 'local-copy', id: 't3_plain' })).toEqual(NOT_FOUND)
    expect(await inChrome(page, extensionId, { action: 'local-copy', id: 't1_kept' })).toEqual(COPY)
    expect(await inChrome(page, extensionId, { action: 'local-copy', id: 't1_gone' })).toEqual(NOT_FOUND)

    // The relay answers once the content script is there
    await page.waitForFunction(() => localStorage.getItem('hasNotifierExtension') === 'true')
    expect(await throughRelay(page, ASK, 1)).toEqual({ ok: true, ids: ['t1_kept'] })
    expect(await throughRelay(page, { action: 'local-copy', id: 't1_kept' }, 2)).toEqual(COPY)
    expect(await throughRelay(page, { action: 'local-copy', id: 't1_plain' }, 3)).toEqual(NOT_FOUND)
    expect(await throughRelay(page, { action: 'archive-removals' }, 4)).toEqual({ ok: false, error: 'bad_request' })
    expect(await throughRelay(page, ASK_POSTS, 20)).toEqual({ ok: true, ids: ['t3_abc123'] })
    expect(await throughRelay(page, { action: 'local-copy', id: 't3_abc123' }, 21)).toEqual(POST_COPY)

    // The site moves between its pages with pushState: each way goes by the
    // address the browser has now, the tab's (Chrome's sender.url stays the
    // address the page loaded at). A deleted account's page is no one's.
    const move = path => page.evaluate(path => history.pushState(null, '', path), path)
    await move('/v/pics/comments/zzz999/another_thread/')
    expect(await inChrome(page, extensionId, ASK)).toEqual({ ok: true, ids: [] })
    expect(await throughRelay(page, ASK, 10)).toEqual({ ok: true, ids: [] })
    expect(await throughRelay(page, { action: 'local-copy', id: 't1_kept' }, 11)).toEqual(NOT_FOUND)
    expect(await throughRelay(page, ASK_POSTS, 22)).toEqual({ ok: true, ids: [] })
    expect(await inChrome(page, extensionId, { action: 'local-copy', id: 't3_abc123' })).toEqual(NOT_FOUND)
    await move('/y/someone/')
    expect(await inChrome(page, extensionId, ASK)).toEqual({ ok: true, ids: ['t1_kept'] })
    expect(await throughRelay(page, { action: 'local-copy', id: 't1_kept' }, 12)).toEqual(COPY)
    expect(await inChrome(page, extensionId, ASK_POSTS)).toEqual(OF_PERSON)
    expect(await throughRelay(page, ASK_POSTS, 24)).toEqual(OF_PERSON)
    expect(await throughRelay(page, { action: 'local-copy', id: 't3_abc123' }, 23)).toEqual(POST_COPY)
    await move('/about/')
    expect(await inChrome(page, extensionId, { action: 'local-copy', id: 't1_kept' })).toEqual(NOT_FOUND)
    expect(await throughRelay(page, ASK, 13)).toEqual({ ok: true, ids: [] })
    await move('/y/[deleted]/')
    expect(await inChrome(page, extensionId, ASK)).toEqual({ ok: true, ids: [] })
    expect(await throughRelay(page, { action: 'local-copy', id: 't1_dead' }, 15)).toEqual(NOT_FOUND)
    await move('/v/pics/')
    expect(await inChrome(page, extensionId, ASK)).toEqual({ ok: true, ids: ['t1_kept'] })
    expect(await throughRelay(page, ASK, 14)).toEqual({ ok: true, ids: ['t1_kept'] })

    // Switched off, though the copies stay: the answer of a page with nothing
    // kept, so the site isn't told the setting
    await worker.evaluate(() => chrome.storage.local.set({ personal_archive: { on: false, days: 30, resetAt: 1 } }))
    await expect.poll(() => inChrome(page, extensionId, ASK)).toEqual({ ok: true, ids: [] })
    expect(await throughRelay(page, { action: 'local-copy', id: 't1_kept' }, 5)).toEqual(NOT_FOUND)
    expect(await throughRelay(page, { action: 'archive-removals' }, 6)).toEqual({ ok: false, error: 'bad_request' })
})
