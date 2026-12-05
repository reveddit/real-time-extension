// The personal archive's clicked check (Phase 2): what a comment's own page
// says of it, and what the background does with that. Only the comment's own
// element decides, by the same positive evidence as a fill on the page: a
// moderator's removal, its author's deletion, or unknown. Never removed from
// absence, never while a second account signs in or monitoring rests, a few
// comments a click, a fixed gap apart, signed out.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import browserMock, { __resetStorage, makeStorageArea } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { res, blockPage } from '../mocks/responses.js'
import { POST, OTHER_POST, THREAD, OTHER_THREAD, commentPage, postElement, commentTree, comment, WORD_FORMS } from '../reddit-markup.js'
import { ownCommentVerdict } from '../../src/src/parse_html/new'
import { setMarkupConfig } from '../../src/src/markup-config'
import { ARCHIVE_SETTINGS_KEY } from '../../src/src/storage'
import { MAX_ASKED, MAX_CHECKED_AT_ONCE } from '../../src/src/archive-messages'
import { _resetArchiveBackground, ASKED_PER_MINUTE } from '../../src/src/archive-background'
import { _resetArchiveCheck, _checkPace } from '../../src/src/archive-check'
import { keepComments, keptOfPost, clearArchive, closeArchiveStore } from '../../src/src/archive-store'
import { VIEWER_CONNECT_KEY } from '../../src/src/viewer'
import { _wwwRouteTiming } from '../../src/src/www-fetcher'

const ID = 't1_ouz0d47'

afterEach(() => setMarkupConfig({}))

describe("a comment's own page", () => {
    it.each([
        ['a moderator’s removal', commentPage(ID, { kind: 'removed' }), 'removed'],
        ['its author’s deletion', commentPage(ID, { kind: 'deleted' }), 'deleted'],
        ['the comment live', commentPage(ID), 'live'],
        ['the comment live with a picture alone', commentPage(ID, { html: '<figure><img src="https://preview.redd.it/x.png"></figure>' }), 'live'],
        // A block between the reader and its author: no real author (VIEWER_BLOCKED)
        ['"[unavailable]" for its author', commentPage(ID, { author: '[unavailable]' }), 'unknown'],
        ['no author named', commentPage(ID, { author: '' }), 'unknown'],
        ['Reddit’s own stand-in for its words', commentPage(ID, { text: '[ Removed by Reddit ]' }), 'unknown'],
        ['"[unavailable]" for its words', commentPage(ID, { text: '[unavailable]' }), 'unknown'],
        ['no words of its own', commentPage(ID, { html: '' }), 'unknown'],
        ['no words of its own, only its reply’s', commentPage(ID, { html: '', replies: comment('t1_reply', { parent: ID }) }), 'unknown'],
        // The tree names the comment, and the comment isn't there: never removed from absence
        ['its thread without it', postElement(POST) + commentTree([]).replace('post-id', `thingId="${ID}" post-id`), 'unknown'],
        ['another page', '<html><body><shreddit-feed></shreddit-feed></body></html>', 'unknown'],
        ['Reddit’s challenge', '<html><body><form><input name="jsc_token" value="x"></form>js_challenge</body></html>', 'unknown'],
    ])('reads %s', (_, html, verdict) => {
        expect(ownCommentVerdict(html, ID)).toBe(verdict)
    })

    // Never Reddit's stand-in or what an author's edit erased, which a thread
    // page doesn't keep as words: those read unknown, never live
    it.each(WORD_FORMS)('reads %s with a live author as a thread page takes it', (_, options, page) => {
        expect(ownCommentVerdict(commentPage(ID, options), ID)).toBe(page === 'kept' ? 'live' : 'unknown')
    })

    it('reads the attributes in any case, as Reddit serves them (thingId, postId)', () => {
        const served = commentPage(ID, { kind: 'removed' }).replace('thingid=', 'thingId=').replace('postid=', 'postId=')
        expect(ownCommentVerdict(served, ID)).toBe('removed')
    })

    it.each([
        ['without its post', html => html.replace(/ postid="[^"]*"/, '')],
        // The comment's, not the post's, which comes first
        ['without its permalink', html => html.replace(/ permalink="[^"]*\/comment\/[^"]*"/, '')],
        ['with words of its own', html => html.replace('<div class="md">', '<div slot="comment"><p>x</p></div><div class="md">')],
    ])('reads a tombstone %s as unknown', (_, change) => {
        expect(ownCommentVerdict(change(commentPage(ID, { kind: 'removed' })), ID)).toBe('unknown')
    })

    it('reads only the comment’s own part for its words, not its replies', () => {
        const page = commentPage(ID, { kind: 'removed', replies: comment('t1_reply', { parent: ID }) })
        expect(ownCommentVerdict(page, ID)).toBe('removed')
    })

    it('counts a deletion mark only as an attribute, not as words inside a value', () => {
        const page = commentPage(ID, { kind: 'removed', attributes: 'arialabel="is-comment-deleted"' })
        expect(ownCommentVerdict(page, ID)).toBe('removed')
    })

    it('reads a deletion mark the feed adds', () => {
        setMarkupConfig({ authorDeletedAttributes: ['is-gone'] })
        expect(ownCommentVerdict(commentPage(ID, { kind: 'removed', attributes: 'is-gone' }), ID)).toBe('deleted')
    })
})

const WWW = 'https://www.reddit.com'
const DAY = 24 * 60 * 60 * 1000
const fromThread = {
    tab: { id: 5, url: WWW + THREAD, incognito: false, cookieStoreId: 'firefox-default' },
    frameId: 0,
    url: WWW + THREAD,
}
const record = (id, changes = {}) => ({
    id,
    post: POST,
    parent: POST,
    subreddit: 'pics',
    author: 'someone',
    created: Date.now() - 60000,
    html: '<p>Words</p>',
    seen: Date.now() - 1000,
    ...changes,
})
// Reddit's answer for each comment's own page, by id; each request, with when
// it went out and whether it carried cookies
let pages, requests
const idOf = url => `t1_${(String(url).match(/\/comment\/([a-z0-9]+)\//) || [])[1]}`
// A comment's own page that says neither way: its author blocked from the reader
const unknownPage = id => commentPage(id, { author: '[unavailable]' })

describe('the background’s check', () => {
    let background
    beforeAll(async () => {
        background = await loadBackground()
    })

    beforeEach(async () => {
        __resetStorage({}, { [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: 0 } })
        delete browserMock.storage.session
        chrome.extension.inIncognitoContext = false
        _resetArchiveBackground()
        _resetArchiveCheck()
        _checkPace.gapMs = 0
        _wwwRouteTiming.switchDelayMs = 0
        browserMock.tabs.query = async () => []
        pages = {}
        requests = []
        globalThis.fetch = vi.fn(async (url, init) => {
            requests.push({ url: String(url), at: Date.now(), credentials: init?.credentials })
            const page = pages[idOf(url)]
            if (typeof page === 'function') return page()
            return page === undefined ? res(404, 'nothing here') : res(200, page, 'text/html; charset=utf-8')
        })
        await clearArchive()
    })

    afterEach(() => {
        _checkPace.gapMs = 3000
        closeArchiveStore()
    })

    const check = (ids, sender = fromThread) => background.send({ action: 'archive-check', post: POST, ids }, sender)

    it("lists what's kept for the thread the page shows, and no other thread's", async () => {
        await keepComments([record('t1_a'), record('t1_b', { parent: 't1_a' }), record('t1_c', { post: OTHER_POST, parent: OTHER_POST })])
        expect(await background.send({ action: 'archive-kept', post: POST }, fromThread)).toEqual({
            ok: true,
            checks: true,
            kept: [
                { id: 't1_a', parent: POST },
                { id: 't1_b', parent: 't1_a' },
            ],
        })
        expect(await background.send({ action: 'archive-kept', post: OTHER_POST }, fromThread)).toEqual({
            ok: false,
            error: 'forbidden',
        })
    })

    it('reads each comment’s own page, signed out, and acts on what it says', async () => {
        await keepComments([record('t1_rem'), record('t1_del'), record('t1_unk')])
        pages = {
            t1_rem: commentPage('t1_rem', { kind: 'removed' }),
            t1_del: commentPage('t1_del', { kind: 'deleted' }),
            t1_unk: unknownPage('t1_unk'),
            t1_live: commentPage('t1_live'),
        }
        await keepComments([record('t1_live')])
        const answer = await check(['t1_rem', 't1_del', 't1_unk', 't1_live'])
        expect(answer).toMatchObject({
            ok: true,
            verdicts: { t1_rem: 'removed', t1_del: 'deleted', t1_unk: 'unknown', t1_live: 'live' },
            copies: [expect.objectContaining({ id: 't1_rem', html: '<p>Words</p>' })],
            later: [],
        })
        // Built from the kept record, never from the page's message, and with no cookies
        expect(requests.map(r => r.url.replace(/\?.*$/, ''))).toEqual([
            `${WWW}/r/pics/comments/abc123/comment/rem/`,
            `${WWW}/r/pics/comments/abc123/comment/del/`,
            `${WWW}/r/pics/comments/abc123/comment/unk/`,
            `${WWW}/r/pics/comments/abc123/comment/live/`,
        ])
        expect(requests.every(r => r.credentials === 'omit')).toBe(true)
        // The deletion's copy went; the removal is never read again on its own,
        // the unknown one not for a day, the live one not until it's read live
        // or a removal shows (K1)
        expect(await keptOfPost(POST)).toEqual([
            { id: 't1_live', parent: POST, liveAt: expect.any(Number) },
            { id: 't1_rem', parent: POST, checkedAt: expect.any(Number), removedAt: expect.any(Number) },
            { id: 't1_unk', parent: POST, checkedAt: expect.any(Number) },
        ])
    })

    it('never reads a comment known removed again on its own, found by a check or its tombstone, but does when its person asks', async () => {
        await keepComments([record('t1_rem'), record('t1_tomb')])
        pages = {
            t1_rem: commentPage('t1_rem', { kind: 'removed' }),
            t1_tomb: commentPage('t1_tomb', { kind: 'removed' }),
        }
        await check(['t1_rem'])
        expect(requests).toHaveLength(1)
        // Its tombstone said so, and no check has read it
        await background.send({ action: 'archive-show', post: POST, ids: ['t1_tomb'] }, fromThread)
        const realNow = Date.now
        try {
            for (const later of [0, 8 * DAY, 29 * DAY]) {
                Date.now = () => realNow() + later
                expect(await check(['t1_rem', 't1_tomb'])).toMatchObject({ ok: true, verdicts: {} })
            }
        } finally {
            Date.now = realNow
        }
        expect(requests).toHaveLength(1)
        const asked = { action: 'archive-check', post: POST, ids: ['t1_rem', 't1_tomb'], asked: true }
        expect(await background.send(asked, fromThread)).toMatchObject({
            ok: true,
            verdicts: { t1_rem: 'removed', t1_tomb: 'removed' },
        })
        expect(requests).toHaveLength(3)
    })

    it('keeps a comment known removed that its author deleted afterwards, as a removal, and tells tabs only of the copies dropped', async () => {
        await keepComments([record('t1_rem'), record('t1_reply', { parent: 't1_rem' }), record('t1_del')])
        // Its tombstone showed it removed
        await background.send({ action: 'archive-show', post: POST, ids: ['t1_rem'] }, fromThread)
        const toTabs = []
        const [query, sendMessage] = [browserMock.tabs.query, browserMock.tabs.sendMessage]
        browserMock.tabs.query = async () => [{ id: 7, url: WWW + THREAD }]
        browserMock.tabs.sendMessage = async (...args) => toTabs.push(args)
        try {
            // New reddit draws it "Comment deleted by user" (t1_n67nggh), beside a fresh deletion
            const drop = { action: 'archive-drop', post: POST, ids: ['t1_rem', 't1_del'] }
            expect(await background.send(drop, fromThread)).toEqual({ ok: true, dropped: 1 })
            // Its own page draws it the same way, for a person's own check:
            // still a removal, its copy shown
            pages = { t1_rem: commentPage('t1_rem', { kind: 'deleted' }) }
            const asked = { action: 'archive-check', post: POST, ids: ['t1_rem'], asked: true }
            expect(await background.send(asked, fromThread)).toMatchObject({
                ok: true,
                verdicts: { t1_rem: 'removed' },
                copies: [expect.objectContaining({ id: 't1_rem', html: '<p>Words</p>' })],
            })
        } finally {
            Object.assign(browserMock.tabs, { query, sendMessage })
        }
        expect(requests).toHaveLength(1)
        expect(toTabs).toEqual([[7, { action: 'archive-dropped', ids: ['t1_del'] }]])
        expect(await keptOfPost(POST)).toEqual([
            { id: 't1_rem', parent: POST, checkedAt: expect.any(Number), removedAt: expect.any(Number) },
            { id: 't1_reply', parent: 't1_rem' },
        ])
    })

    it('shows the copy of a comment the thread no longer shows without taking it for a removal', async () => {
        await keepComments([record('t1_gone', { score: 42 }), record('t1_tomb')])
        const show = (ids, extra = {}) => background.send({ action: 'archive-show', post: POST, ids, ...extra }, fromThread)
        const [unsettled] = (await show(['t1_gone'], { unsettled: true })).copies
        expect(unsettled).toEqual({
            id: 't1_gone',
            author: 'someone',
            html: '<p>Words</p>',
            readAt: expect.any(Number),
            created: expect.any(Number),
            score: 42,
        })
        // A moderator's tombstone is a removal
        const [filled] = (await show(['t1_tomb'])).copies
        expect(filled).toMatchObject({ id: 't1_tomb', removedAt: expect.any(Number) })
        expect(await keptOfPost(POST)).toEqual([
            { id: 't1_gone', parent: POST },
            { id: 't1_tomb', parent: POST, removedAt: expect.any(Number) },
        ])
        expect(requests).toEqual([])
    })

    it('asks nothing again for a day about a comment whose check came back unknown', async () => {
        await keepComments([record('t1_unk')])
        pages = { t1_unk: unknownPage('t1_unk') }
        await check(['t1_unk'])
        expect(await check(['t1_unk'])).toMatchObject({ ok: true, verdicts: {} })
        expect(requests).toHaveLength(1)
        const realNow = Date.now
        try {
            Date.now = () => realNow() + DAY + 1000
            await check(['t1_unk'])
        } finally {
            Date.now = realNow
        }
        expect(requests).toHaveLength(2)
    })

    it('reads nothing during a second account’s sign-in, nor while monitoring rests', async () => {
        await keepComments([record('t1_a')])
        pages = { t1_a: commentPage('t1_a', { kind: 'removed' }) }
        await browserMock.storage.local.set({ [VIEWER_CONNECT_KEY]: { started: Date.now(), main: [] } })
        expect(await check(['t1_a'])).toMatchObject({ ok: true, verdicts: {}, later: ['t1_a'], stopped: 'busy' })
        await browserMock.storage.local.remove(VIEWER_CONNECT_KEY)
        await browserMock.storage.local.set({ rate_limit_until: Date.now() + 60000 })
        expect(await check(['t1_a'])).toMatchObject({ ok: true, verdicts: {}, later: ['t1_a'], stopped: 'resting' })
        expect(requests).toEqual([])
    })

    it('checks a few comments a click, a fixed gap apart, and leaves the rest for the next', async () => {
        const ids = Array.from({ length: MAX_CHECKED_AT_ONCE + 2 }, (_, i) => `t1_m${i.toString(36)}`)
        await keepComments(ids.map(id => record(id)))
        ids.forEach(id => (pages[id] = commentPage(id)))
        _checkPace.gapMs = 40
        const answer = await check(ids)
        expect(Object.keys(answer.verdicts)).toEqual(ids.slice(0, MAX_CHECKED_AT_ONCE))
        expect(answer.later).toEqual(ids.slice(MAX_CHECKED_AT_ONCE))
        const gaps = requests.slice(1).map((r, i) => r.at - requests[i].at)
        expect(Math.min(...gaps)).toBeGreaterThanOrEqual(35)
    })

    it('checks one click at a time', async () => {
        await keepComments([record('t1_a')])
        let answer
        pages = { t1_a: () => new Promise(resolve => (answer = resolve)) }
        const first = check(['t1_a'])
        await vi.waitFor(() => expect(requests).toHaveLength(1))
        expect(await check(['t1_a'])).toEqual({ ok: false, error: 'busy' })
        answer(res(200, commentPage('t1_a', { kind: 'removed' }), 'text/html'))
        expect(await first).toMatchObject({ ok: true, verdicts: { t1_a: 'removed' } })
    })

    it('ends a click when Reddit answers nothing, and marks nothing', async () => {
        await keepComments([record('t1_a'), record('t1_b')])
        globalThis.fetch = vi.fn(async () => {
            throw new TypeError('Failed to fetch')
        })
        expect(await check(['t1_a', 't1_b'])).toMatchObject({ ok: true, verdicts: {}, later: ['t1_a', 't1_b'], stopped: 'failed' })
        expect(await keptOfPost(POST)).toEqual([
            { id: 't1_a', parent: POST },
            { id: 't1_b', parent: POST },
        ])
    })

    it('checks nothing while the remote switch is off, and the kept list says so', async () => {
        await keepComments([record('t1_a')])
        await browserMock.storage.local.set({ dev_disable_archive_check: true })
        expect(await check(['t1_a'])).toEqual({ ok: false, error: 'off' })
        expect(await background.send({ action: 'archive-kept', post: POST }, fromThread)).toMatchObject({ checks: false })
        expect(requests).toEqual([])
    })

    it('checks nothing while the fills’ remote switch is off, since a check shows and drops copies too', async () => {
        await keepComments([record('t1_a')])
        pages = { t1_a: commentPage('t1_a', { kind: 'deleted' }) }
        await browserMock.storage.local.set({ dev_disable_archive_fill: true })
        expect(await check(['t1_a'])).toEqual({ ok: false, error: 'off' })
        expect(await background.send({ action: 'archive-kept', post: POST }, fromThread)).toMatchObject({ checks: false })
        expect(requests).toEqual([])
        expect(await keptOfPost(POST)).toHaveLength(1)
    })

    it('reads with no cookies and no marker, and never through a tab, so nothing ties it to the account', async () => {
        await keepComments([record('t1_rem')])
        pages = { t1_rem: commentPage('t1_rem', { kind: 'removed' }) }
        const toTabs = []
        const [query, sendMessage] = [browserMock.tabs.query, browserMock.tabs.sendMessage]
        browserMock.tabs.query = async () => [{ id: 7, url: `${WWW}/user/someone/` }]
        browserMock.tabs.sendMessage = async (...args) => toTabs.push(args)
        try {
            expect(await check(['t1_rem'])).toMatchObject({ ok: true, verdicts: { t1_rem: 'removed' } })
        } finally {
            Object.assign(browserMock.tabs, { query, sendMessage })
        }
        expect(toTabs).toEqual([])
        expect(requests).toEqual([expect.objectContaining({ credentials: 'omit' })])
        expect(requests[0].url).not.toContain('rv_public')
    })

    it('reads a thread kept from signed-out readers as unknown, every comment the click asked about', async () => {
        await keepComments([record('t1_a'), record('t1_b'), record('t1_c')])
        globalThis.fetch = vi.fn(async url => {
            requests.push({ url: String(url) })
            return res(403, 'forbidden')
        })
        expect(await check(['t1_a', 't1_b', 't1_c'])).toMatchObject({
            ok: true,
            verdicts: { t1_a: 'unknown', t1_b: 'unknown', t1_c: 'unknown' },
            later: [],
        })
        expect((await keptOfPost(POST)).every(ref => ref.checkedAt)).toBe(true)
        // Not asked again for a day, and nothing read for the comments after the first
        const reads = requests.length
        expect(await check(['t1_a', 't1_b', 't1_c'])).toMatchObject({ ok: true, verdicts: {} })
        expect(requests).toHaveLength(reads)
        expect(requests.every(r => r.url.includes('/comment/a/'))).toBe(true)
    })

    const CAPTCHA = '<html><head><title>Reddit - Prove your humanity</title></head><body></body></html>'

    it.each([
        ['a captcha', () => res(200, CAPTCHA, 'text/html; charset=utf-8')],
        [
            'no answer',
            () => {
                throw new TypeError('Failed to fetch')
            },
        ],
    ])('reads %s on the first routes and the block page on the last as no page, not a thread kept from signed-out readers', async (_, first) => {
        await keepComments([record('t1_a'), record('t1_b')])
        globalThis.fetch = vi.fn(async url => {
            requests.push({ url: String(url) })
            return requests.length < 3 ? first() : blockPage()
        })
        expect(await check(['t1_a', 't1_b'])).toMatchObject({ ok: true, verdicts: {}, later: ['t1_a', 't1_b'], stopped: 'failed' })
        expect(requests).toHaveLength(3)
        expect(await keptOfPost(POST)).toEqual([
            { id: 't1_a', parent: POST },
            { id: 't1_b', parent: POST },
        ])
    })

    it('rests no route after a thread every route refuses with a 403, so the next check tries them all', async () => {
        await keepComments([record('t1_a'), record('t1_b')])
        globalThis.fetch = vi.fn(async url => {
            requests.push({ url: String(url) })
            return res(403, 'forbidden')
        })
        expect(await check(['t1_a'])).toMatchObject({ ok: true, verdicts: { t1_a: 'unknown' }, gated: true })
        expect(requests).toHaveLength(3)
        // The first route draws a captcha, the next serves the page
        let n = 0
        globalThis.fetch = vi.fn(async () =>
            ++n === 1
                ? res(200, CAPTCHA, 'text/html; charset=utf-8')
                : res(200, commentPage('t1_b', { kind: 'removed' }), 'text/html; charset=utf-8'),
        )
        expect(await check(['t1_b'])).toMatchObject({ ok: true, verdicts: { t1_b: 'removed' } })
    })

    it('gives a tab’s tombstones a minute’s asks of their own, whatever copies of missing comments its page asked for', async () => {
        const missing = Array.from({ length: ASKED_PER_MINUTE }, (_, i) => `t1_m${i.toString(36)}`)
        await keepComments([...missing.map(id => record(id)), record('t1_tomb')])
        const show = (ids, extra = {}) => background.send({ action: 'archive-show', post: POST, ids, ...extra }, fromThread)
        for (let i = 0; i < missing.length; i += MAX_ASKED) {
            expect((await show(missing.slice(i, i + MAX_ASKED), { unsettled: true })).later).toEqual([])
        }
        expect(await show(['t1_tomb'])).toMatchObject({ copies: [expect.objectContaining({ id: 't1_tomb' })], later: [] })
        // The copies of missing comments have had their minute
        expect(await show(['t1_m0'], { unsettled: true })).toEqual({ ok: true, copies: [], later: ['t1_m0'] })
    })

    it('reads a comment whose page is gone as unknown, and goes on to the next', async () => {
        await keepComments([record('t1_gone'), record('t1_rem')])
        pages = { t1_rem: commentPage('t1_rem', { kind: 'removed' }) }
        expect(await check(['t1_gone', 't1_rem'])).toMatchObject({
            ok: true,
            verdicts: { t1_gone: 'unknown', t1_rem: 'removed' },
            later: [],
        })
    })

    it('asks its gates right before each read, after the gap', async () => {
        await keepComments([record('t1_a'), record('t1_b')])
        _checkPace.gapMs = 60
        pages = {
            t1_a: () => {
                // A second account starts signing in while the check waits out its gap
                setTimeout(() => browserMock.storage.local.set({ [VIEWER_CONNECT_KEY]: { started: Date.now(), main: [] } }), 10)
                return res(200, commentPage('t1_a'), 'text/html; charset=utf-8')
            },
            t1_b: commentPage('t1_b'),
        }
        expect(await check(['t1_a', 't1_b'])).toMatchObject({ verdicts: { t1_a: 'live' }, later: ['t1_b'], stopped: 'busy' })
        expect(requests).toHaveLength(1)
        // What was read before the gate is kept, and what wasn't stays as it was
        expect(await keptOfPost(POST)).toEqual([
            { id: 't1_a', parent: POST, liveAt: expect.any(Number) },
            { id: 't1_b', parent: POST },
        ])
        await browserMock.storage.local.remove(VIEWER_CONNECT_KEY)
    })

    it('stops, and changes nothing, once the archive is turned off during a check', async () => {
        await keepComments([record('t1_a'), record('t1_b')])
        _checkPace.gapMs = 20
        const turnedOff = { on: false, days: 30, resetAt: Date.now() }
        pages = {
            t1_a: async () => {
                await browserMock.storage.local.set({ [ARCHIVE_SETTINGS_KEY]: turnedOff })
                background.storageChanged(
                    { [ARCHIVE_SETTINGS_KEY]: { oldValue: { on: true, days: 30, resetAt: 0 }, newValue: turnedOff } },
                    'local',
                )
                return res(200, commentPage('t1_a', { kind: 'removed' }), 'text/html; charset=utf-8')
            },
            t1_b: commentPage('t1_b', { kind: 'deleted' }),
        }
        expect(await check(['t1_a', 't1_b'])).toEqual({ ok: false, error: 'off' })
        expect(requests).toHaveLength(1)
        expect(await keptOfPost(POST)).toEqual([
            { id: 't1_a', parent: POST },
            { id: 't1_b', parent: POST },
        ])
    })

    it('waits no longer than the gap between reads, even after the clock went back', async () => {
        await keepComments([record('t1_a')])
        pages = { t1_a: commentPage('t1_a') }
        _checkPace.gapMs = 40
        const session = {}
        browserMock.storage.session = makeStorageArea(() => session)
        session.personal_archive_check_read_at = Date.now() + 60 * 60 * 1000
        const started = Date.now()
        expect(await check(['t1_a'])).toMatchObject({ ok: true, verdicts: { t1_a: 'live' } })
        expect(Date.now() - started).toBeLessThan(1000)
    })

    it('never reads a comment found live again on its own, days later too, but does when its person asks (K1)', async () => {
        await keepComments([record('t1_live')])
        pages = { t1_live: commentPage('t1_live') }
        expect(await check(['t1_live'])).toMatchObject({ ok: true, verdicts: { t1_live: 'live' }, copies: [], later: [] })
        const realNow = Date.now
        try {
            for (const later of [DAY + 1000, 30 * DAY]) {
                Date.now = () => realNow() + later
                expect(await check(['t1_live'])).toMatchObject({ ok: true, verdicts: {} })
            }
        } finally {
            Date.now = realNow
        }
        expect(requests).toHaveLength(1)
        const asked = { action: 'archive-check', post: POST, ids: ['t1_live'], asked: true }
        expect(await background.send(asked, fromThread)).toMatchObject({ ok: true, verdicts: { t1_live: 'live' } })
        expect(requests).toHaveLength(2)
    })

    it('ends what a check found live once a tombstone shows a removal, or a page reads the comment live (K1)', async () => {
        await keepComments([record('t1_rem'), record('t1_read')])
        pages = { t1_rem: commentPage('t1_rem'), t1_read: commentPage('t1_read') }
        await check(['t1_rem', 't1_read'])
        const [filled] = (await background.send({ action: 'archive-show', post: POST, ids: ['t1_rem'] }, fromThread)).copies
        expect(filled).toMatchObject({ id: 't1_rem', removedAt: expect.any(Number) })
        const realNow = Date.now
        try {
            Date.now = () => realNow() + 1000
            const save = { action: 'archive-save', comments: [record('t1_read', { seen: Date.now() })] }
            expect(await background.send(save, fromThread)).toMatchObject({ ok: true })
        } finally {
            Date.now = realNow
        }
        expect(await keptOfPost(POST)).toEqual([
            { id: 't1_read', parent: POST },
            { id: 't1_rem', parent: POST, removedAt: expect.any(Number) },
        ])
    })

    it('ends a removal found before when its person asks and the comment’s own page shows it live again (K1)', async () => {
        await keepComments([record('t1_a')])
        await background.send({ action: 'archive-show', post: POST, ids: ['t1_a'] }, fromThread)
        pages = { t1_a: commentPage('t1_a') }
        const asked = { action: 'archive-check', post: POST, ids: ['t1_a'], asked: true }
        expect(await background.send(asked, fromThread)).toMatchObject({ ok: true, verdicts: { t1_a: 'live' }, copies: [] })
        expect(await keptOfPost(POST)).toEqual([{ id: 't1_a', parent: POST, liveAt: expect.any(Number) }])
    })

    it('marks a comment read live before a thread kept from signed-out readers live, the rest unknown (K1)', async () => {
        await keepComments([record('t1_a'), record('t1_b')])
        globalThis.fetch = vi.fn(async url => {
            requests.push({ url: String(url) })
            return idOf(url) === 't1_a' ? res(200, commentPage('t1_a'), 'text/html; charset=utf-8') : res(403, 'forbidden')
        })
        expect(await check(['t1_a', 't1_b'])).toMatchObject({ ok: true, verdicts: { t1_a: 'live', t1_b: 'unknown' }, gated: true })
        expect(await keptOfPost(POST)).toEqual([
            { id: 't1_a', parent: POST, liveAt: expect.any(Number) },
            { id: 't1_b', parent: POST, checkedAt: expect.any(Number) },
        ])
    })

    it('checks only for the thread the page shows', async () => {
        await keepComments([record('t1_a')])
        const elsewhere = { ...fromThread, tab: { ...fromThread.tab, url: WWW + OTHER_THREAD }, url: WWW + OTHER_THREAD }
        expect(await check(['t1_a'], elsewhere)).toEqual({ ok: false, error: 'forbidden' })
        expect(requests).toEqual([])
    })
})
