// Every message to the personal archive passes one guard (archive-background.ts).
// From a page it must come from a www, old or sh reddit tab's top frame in this
// browser's own identity: not a Firefox private window or container, which
// share this background and its database, not reveddit.com, not another
// Reddit address or site and not a frame. The extension's own pages may read the usage line and clear, with or
// without a tab. Chrome's incognito copy, whose database is its own and empty,
// answers nothing. A tab's comments are kept only under the thread it shows,
// or the one it just left, and never move a kept comment to another post.
// Where a private window's or container's tab goes isn't noted at all.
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
import { ARCHIVE_PAGE_ACTIONS, MAX_KEPT_HTML } from '../../src/src/archive-messages'
import { ARCHIVE_SETTINGS_KEY } from '../../src/src/storage'
import { _resetArchiveBackground, _archiveLimits, noteTabAddress } from '../../src/src/archive-background'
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
const MESSAGES = {
    'archive-state': { action: 'archive-state' },
    'archive-save': { action: 'archive-save', comments: [record('t1_a')] },
    'archive-show': { action: 'archive-show', post: POST, ids: ['t1_a'] },
    'archive-drop': { action: 'archive-drop', post: POST, ids: ['t1_a'] },
    'archive-kept': { action: 'archive-kept', post: POST },
    'archive-check': { action: 'archive-check', post: POST, ids: ['t1_a'] },
    'archive-invite': { action: 'archive-invite', answer: 'no' },
}
const FORBIDDEN = { ok: false, error: 'forbidden' }

// A tab's content script, as the browser describes it
const tabSender = (url, tab = {}, frameId = 0) => ({
    tab: { id: 5, url, incognito: false, cookieStoreId: 'firefox-default', ...tab },
    frameId,
    url,
})
const OPTIONS_PAGE = `chrome-extension://fakeid/src/options.html`

let background
beforeAll(async () => {
    background = await loadBackground()
})

beforeEach(async () => {
    __resetStorage({}, { [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: 0 } })
    delete browserMock.storage.session
    chrome.extension.inIncognitoContext = false
    _resetArchiveBackground()
    await clearArchive()
})

afterEach(() => {
    closeArchiveStore()
})

const kept = async () => (await archiveUsage()).comments

describe('who may reach the personal archive', () => {
    const refused = [
        ['a Firefox private window', tabSender(WWW + THREAD, { incognito: true })],
        ['a Firefox container tab', tabSender(WWW + THREAD, { cookieStoreId: 'firefox-container-1' })],
        ['a reveddit.com tab', tabSender('https://www.reveddit.com' + THREAD)],
        ['another Reddit address', tabSender('https://chat.reddit.com' + THREAD)],
        ['another site', tabSender('https://example.com' + THREAD)],
        ['a frame inside a Reddit tab', tabSender(WWW + THREAD, {}, 3)],
        ['a message with no tab or page', {}],
    ]
    const cases = refused.flatMap(([who, sender]) => ARCHIVE_PAGE_ACTIONS.map(action => [action, who, sender]))

    it.each(cases)('refuses %s from %s, and keeps nothing', async (action, _, sender) => {
        expect(await background.send(MESSAGES[action], sender)).toEqual(FORBIDDEN)
        expect(await kept()).toBe(0)
    })

    // sh.reddit.com is new reddit for an account set to old reddit
    it.each(ARCHIVE_PAGE_ACTIONS)('takes %s from a www, an old reddit and an sh reddit tab', async action => {
        for (const host of [WWW, 'https://old.reddit.com', 'https://sh.reddit.com']) {
            expect(await background.send(MESSAGES[action], tabSender(host + THREAD))).toMatchObject({ ok: true })
        }
    })

    // Chrome's own frame for a page being left or put in the back/forward
    // cache: another frameId, and a tab that may show the next site already
    const leaving = (documentLifecycle, url = WWW + THREAD) => ({
        tab: { id: 5, url: 'https://example.com/', incognito: false, cookieStoreId: 'firefox-default' },
        frameId: 2,
        frameType: 'outermost_frame',
        documentLifecycle,
        url,
    })

    it.each(['pending_deletion', 'cached'])('takes the last batch of a Reddit page left for another site (%s)', async lifecycle => {
        expect(await background.send(MESSAGES['archive-save'], leaving(lifecycle))).toEqual({ ok: true, kept: 1 })
    })

    it('refuses a page Chrome is prerendering, a frame inside a page, and another site being left', async () => {
        const senders = [
            leaving('prerender'),
            { ...tabSender(WWW + THREAD, {}, 3), frameType: 'sub_frame', documentLifecycle: 'active' },
            leaving('pending_deletion', 'https://example.com' + THREAD),
        ]
        for (const sender of senders) {
            for (const action of ARCHIVE_PAGE_ACTIONS) expect(await background.send(MESSAGES[action], sender)).toEqual(FORBIDDEN)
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
            expect(await background.send({ action: 'archive-clear' }, { url: OPTIONS_PAGE })).toMatchObject({ ok: false })
        } finally {
            set.mockRestore()
        }
        expect(await kept()).toBe(0)
    })

    it("refuses the extension pages' messages from a Reddit tab, and a tab's from the extension pages", async () => {
        await background.send(MESSAGES['archive-save'], tabSender(WWW + THREAD))
        for (const action of ['archive-usage', 'archive-clear']) {
            expect(await background.send({ action }, tabSender(WWW + THREAD))).toEqual(FORBIDDEN)
        }
        for (const action of ARCHIVE_PAGE_ACTIONS) {
            expect(await background.send(MESSAGES[action], { url: OPTIONS_PAGE })).toEqual(FORBIDDEN)
        }
        expect(await kept()).toBe(1)
    })

    it("answers nothing in Chrome's incognito copy, and tells its options page where the copies are", async () => {
        chrome.extension.inIncognitoContext = true
        for (const action of ARCHIVE_PAGE_ACTIONS) {
            expect(await background.send(MESSAGES[action], tabSender(WWW + THREAD))).toEqual(FORBIDDEN)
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
        const offering = { 'archive-state': { ok: false, error: 'off', invite: true }, 'archive-invite': { ok: true } }
        for (const action of ARCHIVE_PAGE_ACTIONS) {
            expect(await background.send(MESSAGES[action], tabSender(WWW + THREAD))).toEqual(
                offering[action] || { ok: false, error: 'off' },
            )
        }
        expect(await kept()).toBe(0)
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

describe("a tab's comments go under its own threads", () => {
    const save = (comments, url) => background.send({ action: 'archive-save', comments }, tabSender(url))

    it("drops a comment naming a post the tab didn't show, and keeps the rest of its batch", async () => {
        expect(await save([record('t1_a'), record('t1_b', OTHER_POST)], WWW + THREAD)).toEqual({ ok: true, kept: 1 })
        expect(await background.send({ action: 'archive-show', post: POST, ids: ['t1_a', 't1_b'] }, tabSender(WWW + THREAD))).toMatchObject({
            copies: [expect.objectContaining({ id: 't1_a' })],
        })
    })

    it('refuses a save that would move a kept comment to another post', async () => {
        await save([record('t1_a')], WWW + THREAD)
        expect(await save([record('t1_a', OTHER_POST, { html: '<p>Forged</p>', seen: NOW })], WWW + OTHER_THREAD)).toEqual({
            ok: true,
            kept: 0,
        })
        const { copies } = await background.send({ action: 'archive-show', post: POST, ids: ['t1_a'] }, tabSender(WWW + THREAD))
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
        expect(await background.send({ action: 'archive-show', post: POST, ids: ['t1_a'] }, fromOther)).toEqual(FORBIDDEN)
        expect(await background.send({ action: 'archive-show', post: OTHER_POST, ids: ['t1_a'] }, fromOther)).toMatchObject({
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
        expect(await background.send({ action: 'archive-show', post: OTHER_POST, ids: ['t1_b'] }, stale)).toMatchObject({
            copies: [expect.objectContaining({ id: 't1_b' })],
        })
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
            expect(await save([record('t1_b', OTHER_POST, { seen: Date.now() })], WWW + OTHER_THREAD)).toEqual({ ok: true, kept: 1 })
            expect(await kept()).toBe(1)
            const { copies } = await background.send({ action: 'archive-show', post: OTHER_POST, ids: ['t1_b'] }, tabSender(WWW + OTHER_THREAD))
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
        const comments = [record('t1_a', POST, { subreddit: 'a:t5_k1hhx' }), record('t1_b', POST, { subreddit: 'a:pics' })]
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

// While it's off, as it starts, a thread showing a moderator's removal offers
// it (archive-invite.ts): the state's answer says so until it was turned off
// or cleared, which is an answer too, or a person closed the offer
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

    it('takes no other answer', async () => {
        from({ on: false, resetAt: 0 })
        expect(await background.send({ action: 'archive-invite', answer: 'yes' }, sender)).toEqual(FORBIDDEN)
        expect(await state()).toEqual({ ok: false, error: 'off', invite: true })
    })
})
