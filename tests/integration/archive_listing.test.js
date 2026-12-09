// Step 2 of SUBREDDIT-REMOVALS-PLAN-2026-12.md: the personal archive on old
// reddit's comment page of one community (archive-listing.ts). The judge and
// the render line on their own; the store's rule for what a page no longer
// lists, and the stretches its note links back to (archive-store.ts
// listingGaps); the hourly cap on its checks (archive-background.ts); and the
// page's code wired to the real background and store, on synthetic listings
// built from the Phase 0 saves' structure (../reddit-markup.js), with each
// comment's own page answered from `pages`. Nothing here reads Reddit.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { parseHTML, DOMParser } from 'linkedom'
import browserMock, { __resetStorage, __getLocalStorage, makeStorageArea } from '../mocks/webextension-polyfill.js'
import { res } from '../mocks/responses.js'
import { POST, OTHER_POST, THREAD, commentPage, comment, thread, listed, oldListing } from '../reddit-markup.js'
import { ARCHIVE_SETTINGS_KEY } from '../../src/src/storage'
import { setMarkupConfig } from '../../src/src/markup-config'
import { LISTED_AFTER_MS, LISTING_CHECKS_PER_HOUR, MAX_GAPS } from '../../src/src/archive-messages'
import { handleArchiveMessage, _resetArchiveBackground } from '../../src/src/archive-background'
import { _resetArchiveCheck, _checkPace } from '../../src/src/archive-check'
import { _wwwRouteTiming } from '../../src/src/www-fetcher'
import { VIEWER_CONNECT_KEY } from '../../src/src/viewer'
import {
    keepComments,
    showCopies,
    dropCopies,
    markChecked,
    markLive,
    listingGaps,
    forgetCopies,
    pruneArchive,
    clearArchive,
    closeArchiveStore,
} from '../../src/src/archive-store'

const { judgeListing, renderedAtOf } = await import('../../src/src/archive-listing')
const { startArchive, _resetArchivePage } = await import('../../src/src/archive-page')

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const NOW = Date.UTC(2026, 11, 5, 12)
// The nth comment of r/pics: one a minute from ten hours before NOW, its id
// rising with its time, as Reddit's do
const BASE = NOW - 10 * HOUR
const idOf = n => `t1_k${n.toString(36).padStart(4, '0')}`
const timeOf = n => BASE + n * MINUTE
const wordsOf = n => `Words of ${idOf(n)}`
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => to - i)

// As a page sends it: no parent, the listing gives none
const record = (n, changes = {}) => ({
    id: idOf(n),
    post: POST,
    parent: '',
    subreddit: 'pics',
    author: 'someone',
    created: timeOf(n),
    html: `<p>${wordsOf(n)}</p>`,
    seen: NOW - HOUR,
    ...changes,
})
const stretch = n => ({ id: idOf(n), created: timeOf(n) })

const freshStore = async () => {
    closeArchiveStore()
    await new Promise(resolve => {
        const r = indexedDB.deleteDatabase('personal-archive')
        r.onsuccess = r.onerror = r.onblocked = resolve
    })
}
// Everything in one of the store's stores, as a test reads it
const stored = async (name, key) => {
    const db = await new Promise((resolve, reject) => {
        const r = indexedDB.open('personal-archive')
        r.onsuccess = () => resolve(r.result)
        r.onerror = () => reject(r.error)
    })
    const all = await new Promise(resolve => {
        const r = db.transaction(name).objectStore(name).getAll()
        r.onsuccess = () => resolve(r.result)
    })
    db.close()
    return Object.fromEntries(all.map(item => [item[key], item]))
}
const stretches = () => stored('stretches', 'community')
const comments = () => stored('comments', 'id')

describe('the judge of a community’s comment page (judgeListing)', () => {
    const thing = (n, changes = {}) => ({ ...stretch(n), subreddit: 'pics', ...changes })
    const LINE =
        'π Rendered by PID 1 on reddit-service-r2-listing-0 at 2026-12-05 12:00:00.123456+00:00 running 1a2b3c4 country code: US.'

    it('takes at least 2 comments of the address’s community, newest first, with the render line', () => {
        expect(judgeListing([thing(3), thing(2, { subreddit: 'PICS' }), thing(1)], 'Pics', '', LINE)).toEqual({
            listed: [stretch(3), stretch(2), stretch(1)],
            renderedAt: Date.UTC(2026, 11, 5, 12, 0, 0, 123),
            first: true,
        })
    })

    it.each([
        ['one comment', [thing(1)]],
        ['none', []],
        ['a comment it couldn’t read', [thing(2), undefined, thing(1)]],
        ['another community’s comment', [thing(2), thing(1, { subreddit: 'news' })]],
        ['ids rising down the list', [thing(1, { created: timeOf(2) }), thing(2, { created: timeOf(1) })]],
        ['times rising down the list', [thing(2, { created: timeOf(1) }), thing(1, { created: timeOf(2) })]],
        ['one comment twice', [thing(1), thing(1)]],
        // 13 characters now, past what a number holds exactly: a 7-character id is older
        [
            'a 7-character id above a 13-character one',
            [
                { id: 't1_zzzzzzz', created: timeOf(2), subreddit: 'pics' },
                { id: 't1_1000000000000', created: timeOf(1), subreddit: 'pics' },
            ],
        ],
    ])('refuses %s', (_, things) => {
        expect(judgeListing(things, 'pics', '', LINE)).toBeUndefined()
    })

    it('compares ids by length, then as strings, never as numbers', () => {
        const things = [
            { id: 't1_1000000000000', created: timeOf(2), subreddit: 'pics' },
            { id: 't1_zzzzzzz', created: timeOf(1), subreddit: 'pics' },
        ]
        expect(judgeListing(things, 'pics', '', LINE)?.listed.map(c => c.id)).toEqual([
            't1_1000000000000',
            't1_zzzzzzz',
        ])
    })

    // Reddit lists by time, to the second (held low 10)
    it('takes ids out of order within one second', () => {
        const things = [thing(1, { created: timeOf(2) }), thing(2), thing(0)]
        expect(judgeListing(things, 'pics', '', LINE)).toBeDefined()
    })

    it.each([
        ['after= a newer comment', `?count=100&after=${idOf(10)}`, false],
        ['before= an older one', `?limit=100&before=${idOf(0)}`, false],
        ['only its size', '?limit=100', true],
    ])('takes a page with %s', (_, search, first) => {
        expect(judgeListing([thing(3), thing(2), thing(1)], 'pics', search, LINE)).toMatchObject({ first })
    })

    it.each([
        ['after= one it lists', `?after=${idOf(2)}`],
        ['after= an older one', `?after=${idOf(0)}`],
        ['before= one it lists', `?before=${idOf(2)}`],
        ['before= a newer one', `?before=${idOf(10)}`],
        ['after= a post', '?after=t3_abc123'],
        ['before= no id', '?before=nothing'],
        ['after= nothing', '?after='],
    ])('refuses a page served from elsewhere: %s', (_, search) => {
        expect(judgeListing([thing(3), thing(2), thing(1)], 'pics', search, LINE)).toBeUndefined()
    })

    it.each([
        ['no render line', undefined],
        ['an empty one', ''],
        ['one with no time', 'π Rendered by PID 1 on reddit-service-r2-listing-0 running 1a2b3c4'],
    ])('refuses a page with %s', (_, line) => {
        expect(judgeListing([thing(2), thing(1)], 'pics', '', line)).toBeUndefined()
    })
})

describe('the render line (renderedAtOf)', () => {
    it.each([
        [
            'with microseconds and an offset',
            ' at 2026-12-04 20:56:35.586218+00:00 running',
            Date.UTC(2026, 11, 4, 20, 56, 35, 586),
        ],
        ['to the second, in UTC', ' at 2026-12-05 05:55:21 UTC running', Date.UTC(2026, 11, 5, 5, 55, 21)],
        [
            'across lines and a no-break space',
            'Rendered by PID 1\n  at 2026-12-05 05:55:21 UTC',
            Date.UTC(2026, 11, 5, 5, 55, 21),
        ],
    ])('reads it %s', (_, line, at) => {
        expect(renderedAtOf(line)).toBe(at)
    })

    it.each([
        ['nothing', undefined],
        ['an empty line', ''],
        ['a date alone', ' at 2026-12-05 running'],
        ['another zone', ' at 2026-12-05 05:55:21+01:00 running'],
        ['no " at "', 'Rendered 2026-12-05 05:55:21 UTC'],
    ])('reads no time from %s', (_, line) => {
        expect(renderedAtOf(line)).toBeUndefined()
    })
})

describe('what a page no longer lists (listingGaps)', () => {
    beforeEach(freshStore)
    afterEach(() => closeArchiveStore())

    // A page listing comments 200 down to 100, rendered now: each kept comment
    // was read an hour ago unless it says otherwise
    const RENDERED = NOW
    const LISTED = [stretch(200), stretch(150), stretch(100)]
    const gapsOf = async (listedHere = LISTED, renderedAt = RENDERED, community = 'pics') =>
        (await listingGaps(community, listedHere, renderedAt, false, NOW)).gaps.map(gap => gap.id)

    it('names a kept comment posted strictly inside the stretch, leaving out each end’s second', async () => {
        await keepComments([
            record(0, { id: 't1_gold', created: timeOf(100) + 500 }),
            record(0, { id: 't1_gin1', created: timeOf(100) + SECOND }),
            record(0, { id: 't1_gin2', created: timeOf(200) - 1 }),
            record(0, { id: 't1_gnew', created: timeOf(200) + 999 }),
            record(0, { id: 't1_gend', created: timeOf(200) }),
            record(0, { id: 't1_gout', created: timeOf(99) }),
        ])
        expect(await gapsOf()).toEqual(['t1_gin2', 't1_gin1'])
    })

    it('names only what was posted at least 5 minutes before the page was rendered', async () => {
        // Comment 600 was posted now, and the page rendered a minute later:
        // 596 was posted 5 minutes before it
        await keepComments([record(596, { seen: NOW }), record(595, { seen: NOW }), record(597, { seen: NOW })])
        expect(await gapsOf([stretch(600), stretch(500)], NOW + MINUTE)).toEqual([idOf(596), idOf(595)])
        expect(LISTED_AFTER_MS).toBe(5 * MINUTE)
    })

    it('names nothing read live after the page was rendered, which was behind, not missing it', async () => {
        await keepComments([
            record(120, { seen: RENDERED }),
            record(130, { seen: RENDERED - 1 }),
            record(140, { seen: RENDERED + 1 }),
        ])
        expect(await gapsOf()).toEqual([idOf(130)])
    })

    it('names only the community’s own, named in any case, and nothing the page lists', async () => {
        await keepComments([
            record(110, { subreddit: 'news' }),
            record(120, { subreddit: 'PICS' }),
            record(150),
            record(160, { post: OTHER_POST }),
        ])
        expect(await gapsOf(LISTED, RENDERED, 'Pics')).toEqual([idOf(160), idOf(120)])
    })

    it('names no bare record of an author’s deletion, nor a comment a check found live until a removal shows', async () => {
        await keepComments([
            record(110, { parent: POST }),
            record(111, { parent: idOf(110) }),
            record(120),
            record(130),
        ])
        await dropCopies(POST, [idOf(110)], NOW)
        await markLive(POST, [idOf(120)], NOW)
        expect(await gapsOf()).toEqual([idOf(130), idOf(111)])
        // A removal shown since clears what the check found
        await showCopies(POST, [idOf(120)], NOW + MINUTE, 'thread')
        expect(await gapsOf()).toEqual([idOf(130), idOf(120), idOf(111)])
    })

    it('answers newest first, at most 200, each with its post and time, and what was found of it', async () => {
        const many = Array.from({ length: 250 }, (_, i) =>
            record(0, { id: `t1_m${(1000 + i).toString(36)}`, created: timeOf(101) + i * SECOND }),
        )
        await keepComments(many)
        const { gaps } = await listingGaps('pics', LISTED, RENDERED, false, NOW)
        expect(gaps).toHaveLength(MAX_GAPS)
        expect(gaps[0]).toEqual({ id: many[249].id, post: POST, created: many[249].created })
        expect(gaps.every((gap, i) => i === 0 || gap.created < gaps[i - 1].created)).toBe(true)
        await keepComments([record(120), record(130), record(140)])
        await showCopies(POST, [idOf(120)], NOW, 'thread', new Map([[idOf(120), true]]))
        await showCopies(POST, [idOf(130)], NOW, 'thread')
        await markChecked(POST, [idOf(140)], NOW)
        const found = (await listingGaps('pics', [stretch(150), stretch(100)], RENDERED, false, NOW)).gaps
        expect(found.filter(gap => gap.id.startsWith('t1_k'))).toEqual([
            { id: idOf(140), post: POST, created: timeOf(140), checkedAt: NOW },
            { id: idOf(130), post: POST, created: timeOf(130), removedAt: NOW },
            { id: idOf(120), post: POST, created: timeOf(120), removedAt: NOW, byReddit: true },
        ])
    })
})

describe('the stretches a first page’s note links back to', () => {
    beforeEach(freshStore)
    afterEach(() => closeArchiveStore())

    const firstPage = (newest, oldest, at) =>
        listingGaps(
            'pics',
            [stretch(newest), stretch(Math.round((newest + oldest) / 2)), stretch(oldest)],
            NOW,
            true,
            at,
        )
    const span = (newest, oldest, readAt) => ({ oldest: idOf(oldest), newest: idOf(newest), readAt })

    it('keeps a first page’s stretch, and has no link with none before it', async () => {
        expect(await firstPage(200, 100, NOW)).toEqual({ gaps: [] })
        expect(await stretches()).toEqual({ pics: { community: 'pics', latest: span(200, 100, NOW) } })
    })

    it('widens the latest for a reload reaching into it, and links to the one before, unchanged', async () => {
        await firstPage(200, 100, NOW - DAY)
        await firstPage(300, 210, NOW - HOUR)
        expect(await firstPage(320, 250, NOW)).toEqual({ gaps: [], link: span(200, 100, NOW - DAY) })
        expect((await stretches()).pics).toEqual({
            community: 'pics',
            latest: span(320, 210, NOW),
            before: span(200, 100, NOW - DAY),
        })
        // A reload that lists nothing new reaches into it too
        expect(await firstPage(320, 250, NOW + MINUTE)).toEqual({ gaps: [], link: span(200, 100, NOW - DAY) })
    })

    it('makes the latest the one before for a first page past it, and links to it', async () => {
        await firstPage(200, 100, NOW - DAY)
        expect(await firstPage(300, 201, NOW)).toEqual({ gaps: [], link: span(200, 100, NOW - DAY) })
        expect((await stretches()).pics).toEqual({
            community: 'pics',
            latest: span(300, 201, NOW),
            before: span(200, 100, NOW - DAY),
        })
    })

    it('writes nothing for a page with after= or before=, and links it nowhere', async () => {
        await firstPage(200, 100, NOW - DAY)
        const before = await stretches()
        expect(await listingGaps('pics', [stretch(150), stretch(120)], NOW, false, NOW)).toEqual({ gaps: [] })
        expect(await stretches()).toEqual(before)
    })

    it('go with the community’s copies, with clearing, and once read longer ago than the days kept', async () => {
        await keepComments([record(150)])
        await firstPage(200, 100, NOW - 40 * DAY)
        await firstPage(300, 201, NOW - DAY)
        await listingGaps('news', [stretch(200), stretch(100)], NOW, true, NOW - 40 * DAY)
        // The age pass: a community read only long ago goes; one whose stretch
        // before is old keeps its latest alone
        await pruneArchive(30, Infinity, NOW)
        expect(await stretches()).toEqual({ pics: { community: 'pics', latest: span(300, 201, NOW - DAY) } })
        await forgetCopies({ community: 'PICS' })
        expect(await stretches()).toEqual({})
        await firstPage(200, 100, NOW)
        await clearArchive()
        expect(await stretches()).toEqual({})
    })
})

// --- The background ---

const LISTING = 'https://old.reddit.com/r/pics/comments/'
const fromListing = (id = 5, url = LISTING) => ({
    tab: { id, url, incognito: false, cookieStoreId: 'firefox-default' },
    frameId: 0,
    url,
})
// Reddit's answer for each comment's own page, by id, and each page asked for
let pages, requests
const commentIdOf = url => `t1_${(String(url).match(/\/comment\/([a-z0-9]+)\//) || [])[1]}`

const setUpBackground = async () => {
    __resetStorage({}, { last_logged_in_user: 'me', [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: 0 } })
    delete browserMock.storage.session
    _resetArchiveBackground()
    _resetArchiveCheck()
    _checkPace.gapMs = 0
    _wwwRouteTiming.switchDelayMs = 0
    browserMock.tabs.query = async () => []
    pages = {}
    requests = []
    globalThis.fetch = vi.fn(async url => {
        requests.push(commentIdOf(url))
        const page = pages[commentIdOf(url)]
        return page === undefined ? res(404, 'nothing here') : res(200, page, 'text/html; charset=utf-8')
    })
    await freshStore()
}

describe('the hourly cap on a listing’s own checks', () => {
    beforeEach(setUpBackground)
    afterEach(() => {
        _checkPace.gapMs = 3000
        closeArchiveStore()
    })

    const check = (ns, { asked = false, tab = 5 } = {}) =>
        handleArchiveMessage(
            { action: 'archive-listing-check', community: 'pics', ids: ns.map(idOf), ...(asked && { asked }) },
            fromListing(tab),
        )
    const removedPages = ns => ns.forEach(n => (pages[idOf(n)] = commentPage(idOf(n), { kind: 'removed' })))

    it(`reads at most ${LISTING_CHECKS_PER_HOUR} an hour across every listing page, and the rest wait for a later visit`, async () => {
        const ns = range(100, 111)
        await keepComments(ns.map(n => record(n)))
        removedPages(ns)
        expect(await check(ns.slice(0, 4))).toMatchObject({ ok: true, later: [] })
        expect(await check(ns.slice(4, 8), { tab: 6 })).toMatchObject({ ok: true, later: [] })
        const capped = await check(ns.slice(8, 12))
        expect(capped).toMatchObject({ ok: true, stopped: 'hourly', later: ns.slice(10, 12).map(idOf) })
        expect(Object.keys(capped.verdicts)).toEqual(ns.slice(8, 10).map(idOf))
        expect(requests).toHaveLength(LISTING_CHECKS_PER_HOUR)
        // An hour after the first reads, there's room again
        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + HOUR + SECOND })
        try {
            expect(await check(ns.slice(10, 12))).toMatchObject({ ok: true, later: [] })
        } finally {
            vi.useRealTimers()
        }
        expect(requests).toHaveLength(12)
    })

    it('keeps the hour’s reads across a restarted service worker, in session storage', async () => {
        const session = {}
        browserMock.storage.session = makeStorageArea(() => session)
        const ns = range(100, 111)
        await keepComments(ns.map(n => record(n)))
        removedPages(ns)
        await check(ns.slice(0, 9))
        await vi.waitFor(() => expect(session.personal_archive_listing_reads).toHaveLength(9))
        // Chrome stops the worker between events: its memory goes, the session stays
        _resetArchiveBackground()
        _resetArchiveCheck()
        expect(await check(ns.slice(9, 12))).toMatchObject({ stopped: 'hourly', later: ns.slice(10, 12).map(idOf) })
        expect(requests).toHaveLength(LISTING_CHECKS_PER_HOUR)
    })

    it('counts neither a person’s click nor a read that never went out', async () => {
        const ns = range(100, 112)
        await keepComments(ns.map(n => record(n)))
        removedPages(ns)
        // A second account signing in: nothing is read, and the hour keeps its room
        __getLocalStorage()[VIEWER_CONNECT_KEY] = { started: Date.now(), mainUser: 'me', main: [] }
        expect(await check(ns.slice(0, 3))).toMatchObject({ ok: true, stopped: 'busy' })
        delete __getLocalStorage()[VIEWER_CONNECT_KEY]
        expect(requests).toEqual([])
        expect(await check(ns.slice(0, 3), { asked: true })).toMatchObject({ ok: true, later: [] })
        expect(await check(ns.slice(3, 13))).toMatchObject({ ok: true, later: [] })
        expect(requests).toHaveLength(13)
        // Spent on its own: a click still reads
        await keepComments([record(113)])
        removedPages([113])
        expect(await check([113])).toMatchObject({ stopped: 'hourly', later: [idOf(113)] })
        expect(await check([113], { asked: true })).toMatchObject({ verdicts: { [idOf(113)]: 'removed' } })
    })

    it('reads nothing on its own that was checked within the day, or found removed', async () => {
        await keepComments([record(100), record(101), record(102)])
        removedPages([100, 101, 102])
        await markChecked(POST, [idOf(100)], Date.now() - HOUR)
        await showCopies(POST, [idOf(101)], Date.now(), 'thread')
        expect(await check([100, 101, 102])).toMatchObject({ ok: true, verdicts: { [idOf(102)]: 'removed' } })
        expect(requests).toEqual([idOf(102)])
    })
})

// --- The page, with the background ---

const COMMUNITY_PAGE = '/r/pics/comments/'
let document, sent, tabListeners, roots, here, realAttach, proto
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
// Each comment's own page held until answered, so what a load shows before its
// checks end can be seen: pages answered until count have gone out
let answering
const holdPages = () => {
    answering = []
    globalThis.fetch = vi.fn(url => {
        requests.push(commentIdOf(url))
        const page = pages[commentIdOf(url)]
        return new Promise(resolve =>
            answering.push(() =>
                resolve(page === undefined ? res(404, '') : res(200, page, 'text/html; charset=utf-8')),
            ),
        )
    })
}
const answerUntil = async count => {
    for (let i = 0; i < 40 && (requests.length < count || answering.length); i++) {
        answering.splice(0).forEach(answer => answer())
        await run(200)
    }
}
const listedHere = (ns, options = {}) => ns.map(n => listed(idOf(n), timeOf(n), { text: wordsOf(n), ...options }))
const listing = (ns, rendered = Date.now(), options = {}) => oldListing(listedHere(ns), { rendered, ...options })

// A page load in tab 5, read at the clock's time, as a new document
const load = async (body, { host = 'old.reddit.com', path = COMMUNITY_PAGE, search = '', wait = 2000 } = {}) => {
    _resetArchivePage()
    const url = `https://${host}${path}${search}`
    here = url
    Object.defineProperty(performance, 'timeOrigin', { value: Date.now(), configurable: true })
    const sender = fromListing(5, url)
    tabListeners = []
    browserMock.runtime.sendMessage = async message => {
        sent.push(structuredClone(message))
        return structuredClone(await handleArchiveMessage(structuredClone(message), sender))
    }
    browserMock.runtime.onMessage = { addListener: listener => tabListeners.push(listener) }
    const parsed = parseHTML(`<!doctype html><html><body>${body}</body></html>`, {
        location: { pathname: path, search, origin: `https://${host}`, hostname: host, href: url },
    })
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
    await startArchive(false)
    await run(wait)
}
const sentOf = action => sent.filter(m => m.action === action)
const savedIds = () => sentOf('archive-listing-save').flatMap(m => m.comments.map(c => c.id))

// The note and the copies sit in closed shadow roots, each kept as it's made
const rootOf = host => roots.get(host)
const note = () => [...roots].find(([host]) => host.className === 'rev-archive-note' && host.isConnected)?.[1]
const noteText = () => note()?.querySelector('.note')?.textContent || ''
// Its link back to the stretch read on the first page before
const noteLink = () =>
    [...(note()?.querySelectorAll('a') || [])].find(a => a.textContent.startsWith('the stretch you read'))
// The copies placed in the list, each with its comment's id as its words say it
const copies = () =>
    [...document.querySelectorAll('#siteTable > .rev-inserted-comment')].map(at => {
        const host = at.querySelector(':scope > .rev-kept-copy')
        const text = rootOf(host)?.querySelector('.copy')?.textContent || ''
        return { at, host, text, id: (text.match(/Words of (t1_\w+)/) || [])[1] }
    })
const copyOf = n => copies().find(copy => copy.id === idOf(n))
const labelOf = n => rootOf(copyOf(n)?.host)?.querySelector('.label')?.textContent
const asideOf = n => rootOf(copyOf(n)?.host)?.querySelector('.aside')?.textContent
const buttonOf = n => rootOf(copyOf(n)?.host)?.querySelector('.check')
// What the list shows, in order: each comment by its id, each copy as "copy" and its id
const order = () =>
    [...document.querySelector('#siteTable').children].flatMap(child =>
        child.classList.contains('thing')
            ? [child.getAttribute('data-fullname')]
            : child.classList.contains('rev-inserted-comment')
              ? [`copy ${copies().find(copy => copy.at === child)?.id}`]
              : [],
    )

const setUpPage = async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: NOW })
    await setUpBackground()
    sent = []
    roots = new Map()
    proto = parseHTML('<html></html>').window.HTMLElement.prototype
    realAttach = proto.attachShadow
    proto.attachShadow = function (init) {
        const root = realAttach.call(this, init)
        roots.set(this, root)
        return root
    }
    // Copies dropped or forgotten reach the tab, as the background tells Reddit's tabs
    browserMock.tabs.query = async () => [{ id: 5, url: here }]
    browserMock.tabs.sendMessage = async (_, message) => {
        tabListeners.forEach(listener => listener(structuredClone(message)))
    }
}
const tearDownPage = () => {
    _resetArchivePage()
    proto.attachShadow = realAttach
    delete performance.timeOrigin
    delete browserMock.tabs.sendMessage
    _checkPace.gapMs = 3000
    closeArchiveStore()
    vi.useRealTimers()
}

describe('a community’s comment page, read again', () => {
    beforeEach(setUpPage)
    afterEach(tearDownPage)

    it('keeps what it lists, each with no parent and its thread’s title, and leaves the reader’s own out', async () => {
        await load(
            oldListing(
                [
                    ...listedHere([103, 102]),
                    listed(idOf(101), timeOf(101), { author: 'Me', text: 'Mine' }),
                    listed(idOf(100), timeOf(100), {
                        post: OTHER_POST,
                        title: 'Why the sky is blue',
                        text: wordsOf(100),
                    }),
                ],
                { rendered: Date.now() },
            ),
        )
        expect(savedIds()).toEqual([idOf(103), idOf(102), idOf(100)])
        expect(sentOf('archive-listing-save')[0]).toMatchObject({
            community: 'pics',
            comments: expect.arrayContaining([
                expect.objectContaining({
                    id: idOf(100),
                    post: OTHER_POST,
                    parent: '',
                    subreddit: 'pics',
                    created: timeOf(100),
                }),
            ]),
            titles: { [POST]: 'A title', [OTHER_POST]: 'Why the sky is blue' },
        })
        expect(Object.keys(await comments())).toEqual([idOf(100), idOf(102), idOf(103)])
        expect((await comments())[idOf(100)]).toMatchObject({ parent: '', listingOnly: true, readAt: NOW })
    })

    it('puts back the 4 comments it no longer lists in their places, a known removal red and the rest grey, and checks 3 at once', async () => {
        await load(listing(range(100, 109)))
        // A thread showed 104's removal since
        await showCopies(POST, [idOf(104)], NOW + HOUR, 'thread')
        vi.setSystemTime(NOW + 2 * HOUR)
        holdPages()
        pages = {
            [idOf(107)]: commentPage(idOf(107), { kind: 'removed' }),
            [idOf(106)]: commentPage(idOf(106)),
            [idOf(102)]: commentPage(idOf(102), { author: '[unavailable]' }),
        }
        await load(listing([109, 108, 105, 103, 101, 100]), { wait: 500 })
        expect(order()).toEqual([
            idOf(109),
            idOf(108),
            `copy ${idOf(107)}`,
            `copy ${idOf(106)}`,
            idOf(105),
            `copy ${idOf(104)}`,
            idOf(103),
            `copy ${idOf(102)}`,
            idOf(101),
            idOf(100),
        ])
        expect(labelOf(104)).toBe('Removed by moderators')
        expect(buttonOf(104).hidden).toBe(true)
        for (const n of [107, 106, 102]) {
            expect(labelOf(n)).toBe('Removed or deleted')
            expect(asideOf(n)).toBe('Checking which…')
        }
        expect(noteText()).toContain("4 comments you read in this stretch of r/pics aren't listed now")
        expect(noteText()).toContain('Your copies are back in their places.')
        expect(noteText()).toContain("Reddit's page says moderators removed 1 comment.")
        expect(noteText()).toContain('The other 3 are checked a few at a time as you browse.')
        // The page's own checks: 3 a load, in one ask, top of the page first
        expect(sentOf('archive-listing-check')).toEqual([
            { action: 'archive-listing-check', community: 'pics', ids: [107, 106, 102].map(idOf), asked: false },
        ])
        await answerUntil(3)
        expect(requests).toEqual([107, 106, 102].map(idOf))
        expect(labelOf(107)).toBe('Removed by moderators')
        // Found live: down with no line, and out of the count
        expect(copyOf(106)).toBeUndefined()
        expect(order()).not.toContain(`copy ${idOf(106)}`)
        expect(labelOf(102)).toBe('Removed or deleted')
        expect(asideOf(102)).toBe("Reddit's page didn't say which.")
        expect(noteText()).toContain("3 comments you read in this stretch of r/pics aren't listed now")
        expect(noteText()).toContain('1 comment is still on Reddit, so its copy is gone.')
        expect(noteText()).toContain("For 1 comment, Reddit's page didn't say which.")
        // A click reads it next, outside the page's 3: its author deleted it
        pages[idOf(102)] = commentPage(idOf(102), { kind: 'deleted' })
        buttonOf(102).click()
        expect(asideOf(102)).toBe('Checking which…')
        await answerUntil(4)
        expect(sentOf('archive-listing-check').at(-1)).toEqual({
            action: 'archive-listing-check',
            community: 'pics',
            ids: [idOf(102)],
            asked: true,
        })
        const buried = copies().find(copy => !copy.id && copy.text.includes('Deleted by its author'))
        expect(buried?.text).toContain('Your copy is gone with it.')
        expect(
            document.body.innerHTML +
                copies()
                    .map(copy => copy.text)
                    .join(''),
        ).not.toContain(wordsOf(102))
        expect(noteText()).toContain("2 comments you read in this stretch of r/pics aren't listed now")
        expect(noteText()).toContain("Reddit's pages say moderators removed 2 comments.")
        expect(noteText()).toContain('1 comment was deleted by its author, so its copy is gone.')
        expect(idOf(102) in (await comments())).toBe(false)
    })

    it('reads a comment found live no more, and shows it again only once it’s listed and then missing again', async () => {
        await load(listing(range(100, 105)))
        vi.setSystemTime(NOW + HOUR)
        pages[idOf(103)] = commentPage(idOf(103))
        await load(listing([105, 104, 102, 101, 100]))
        expect(requests).toEqual([idOf(103)])
        expect(copyOf(103)).toBeUndefined()
        expect((await comments())[idOf(103)]).toMatchObject({ liveAt: expect.any(Number) })
        // Missing again, days later: nothing shows, nothing is read
        vi.setSystemTime(NOW + 3 * DAY)
        await load(listing([105, 104, 102, 101, 100]))
        expect(copies()).toEqual([])
        expect(note()).toBeUndefined()
        expect(requests).toEqual([idOf(103)])
        // Listed again, it's read live; missing after that, it's shown and checked
        vi.setSystemTime(NOW + 3 * DAY + HOUR)
        await load(listing(range(100, 105)))
        vi.setSystemTime(NOW + 3 * DAY + 2 * HOUR)
        pages[idOf(103)] = commentPage(idOf(103), { kind: 'removed' })
        await load(listing([105, 104, 102, 101, 100]))
        expect(requests).toEqual([idOf(103), idOf(103)])
        expect(labelOf(103)).toBe('Removed by moderators')
    })

    it('checks 3 a load on its own, highest on the page first, and none past the hour’s room', async () => {
        await load(listing(range(100, 112)))
        vi.setSystemTime(NOW + HOUR)
        for (const n of range(101, 111)) pages[idOf(n)] = commentPage(idOf(n), { author: '[unavailable]' })
        await load(listing([112, 100]))
        expect(copies()).toHaveLength(11)
        expect(requests).toEqual([111, 110, 109].map(idOf))
        // Each later load checks 3 more, never-checked first, until the hour is spent
        for (const at of [2, 3, 4]) {
            vi.setSystemTime(NOW + HOUR + at * MINUTE)
            await load(listing([112, 100]))
        }
        expect(requests).toHaveLength(LISTING_CHECKS_PER_HOUR)
        expect(requests.slice(3, 9)).toEqual(range(103, 108).map(idOf))
        expect(noteText()).toContain(
            "Communities' comment pages and new posts, and profile pages, share at most 10 checks an hour, so further checks wait for a later visit.",
        )
    })

    // Your own posts and comments first (the plan's section of that name)
    it('checks only half as many an hour for a day after a check met a 429, and says why the rest wait', async () => {
        await load(listing(range(100, 112)))
        vi.setSystemTime(NOW + HOUR)
        // A check met a 429 two hours ago: checks read again, half as many
        Object.assign(__getLocalStorage(), {
            rate_limit_last_hit: Date.now() - 2 * HOUR,
            rate_limit_extra_hit: Date.now() - 2 * HOUR,
        })
        for (const n of range(101, 111)) pages[idOf(n)] = commentPage(idOf(n), { author: '[unavailable]' })
        await load(listing([112, 100]))
        expect(requests).toEqual([111, 110, 109].map(idOf))
        vi.setSystemTime(NOW + HOUR + 2 * MINUTE)
        await load(listing([112, 100]))
        expect(requests).toEqual(range(107, 111).map(idOf))
        expect(noteText()).toContain(
            "Reddit asked the extension to slow down, so communities' comment pages and new posts, and profile pages, share at most 5 checks an hour for now, and further checks wait for a later visit.",
        )
    })

    it('checks nothing on its own in a private community, though a click still reads', async () => {
        const privately = ns => oldListing(listedHere(ns, { type: 'private' }), { rendered: Date.now() })
        await load(privately(range(100, 104)))
        vi.setSystemTime(NOW + HOUR)
        pages[idOf(102)] = commentPage(idOf(102), { kind: 'removed' })
        await load(privately([104, 103, 101, 100]))
        expect(labelOf(102)).toBe('Removed or deleted')
        expect(requests).toEqual([])
        expect(noteText()).not.toContain('checked')
        buttonOf(102).click()
        await run(1000)
        expect(requests).toEqual([idOf(102)])
        expect(labelOf(102)).toBe('Removed by moderators')
    })

    it('holds apart a missing copy kept only while watching: neither drawn nor counted, checked after the copies drawn, red once its check reads it removed, and its deletion unsaid', async () => {
        // 105 and 103 read on this page before; 104 and 102 kept only while
        // watching their author, never read here
        await keepComments([record(105), record(103)], new Map(), 'listing')
        await keepComments([record(104), record(102)], new Map(), 'watch')
        holdPages()
        pages = {
            [idOf(105)]: commentPage(idOf(105), { kind: 'removed' }),
            [idOf(103)]: commentPage(idOf(103)),
            [idOf(104)]: commentPage(idOf(104), { kind: 'removed' }),
            [idOf(102)]: commentPage(idOf(102), { kind: 'deleted' }),
        }
        await load(listing([106, 101, 100]), { wait: 500 })
        expect(order()).toEqual([idOf(106), `copy ${idOf(105)}`, `copy ${idOf(103)}`, idOf(101), idOf(100)])
        expect(sentOf('archive-listing-show').flatMap(m => m.ids)).toEqual([idOf(105), idOf(103)])
        expect(noteText()).toContain("2 comments you read in this stretch of r/pics aren't listed now")
        expect(noteText()).toContain("They're checked a few at a time as you browse.")
        // After the copies drawn, within the load's 3: the newest held apart
        expect(sentOf('archive-listing-check')).toEqual([
            { action: 'archive-listing-check', community: 'pics', ids: [105, 103, 104].map(idOf), asked: false },
        ])
        await answerUntil(3)
        expect(order()).toEqual([idOf(106), `copy ${idOf(105)}`, `copy ${idOf(104)}`, idOf(101), idOf(100)])
        expect(labelOf(104)).toBe('Removed by moderators')
        expect(buttonOf(104).hidden).toBe(true)
        expect(noteText()).toContain("2 comments kept in this browser aren't listed in this stretch of r/pics now")
        expect(noteText()).toContain("Reddit's pages say moderators removed 2 comments.")
        expect(noteText()).toContain('1 comment is still on Reddit, so its copy is gone.')
        // The next load reads the other: its author's deletion, unsaid
        vi.setSystemTime(NOW + HOUR)
        await load(listing([106, 101, 100]), { wait: 500 })
        await answerUntil(4)
        expect(requests).toEqual([105, 103, 104, 102].map(idOf))
        expect(idOf(102) in (await comments())).toBe(false)
        expect(order()).toEqual([idOf(106), `copy ${idOf(105)}`, `copy ${idOf(104)}`, idOf(101), idOf(100)])
        expect(noteText()).not.toContain('deleted by its author')
        expect(copies().some(copy => copy.text.includes('Deleted by its author'))).toBe(false)
    })

    it('puts up no note for a check of copies kept only while watching alone that Reddit doesn’t answer', async () => {
        await keepComments([record(104)], new Map(), 'watch')
        globalThis.fetch = vi.fn(async url => {
            requests.push(commentIdOf(url))
            return res(500, '')
        })
        await load(listing([106, 101, 100]))
        expect(requests).toEqual([idOf(104)])
        expect(copies()).toEqual([])
        expect(note()).toBeUndefined()
        // A copy drawn, the same answer: the note says why
        await keepComments([record(103)], new Map(), 'listing')
        vi.setSystemTime(NOW + 2 * DAY)
        await load(listing([106, 101, 100]))
        expect(copies()).toHaveLength(1)
        expect(noteText()).toContain("Reddit didn't answer")
    })

    it('says nothing of copies kept only while watching that its checks find still on Reddit or can’t tell, and reads one no more that day', async () => {
        await keepComments([record(104), record(103)], new Map(), 'watch')
        pages[idOf(104)] = commentPage(idOf(104))
        pages[idOf(103)] = commentPage(idOf(103), { author: '[unavailable]' })
        await load(listing([106, 101, 100]))
        expect(requests).toEqual([104, 103].map(idOf))
        expect(copies()).toEqual([])
        expect(note()).toBeUndefined()
        // An hour on: the one still on Reddit is no gap, and the other was read today
        vi.setSystemTime(NOW + HOUR)
        await load(listing([106, 101, 100]))
        expect(requests).toEqual([104, 103].map(idOf))
        expect(sentOf('archive-listing-check')).toHaveLength(1)
        expect(note()).toBeUndefined()
    })

    it('shows the comments of a page Reddit removed itself filled in red, and judges the rest as before', async () => {
        await load(listing(range(100, 104)))
        vi.setSystemTime(NOW + HOUR)
        await load(
            oldListing(
                [...listedHere([104]), listed(idOf(103), timeOf(103), { kind: 'reddit' }), ...listedHere([101, 100])],
                { rendered: Date.now() },
            ),
        )
        const filled = document.querySelector(`#thing_${idOf(103)} .rev-kept-copy`)
        expect(rootOf(filled)?.querySelector('.label')?.textContent).toBe('Removed by Reddit')
        expect(rootOf(filled)?.querySelector('.copy')?.textContent).toContain(wordsOf(103))
        expect(labelOf(102)).toBe('Removed or deleted')
        // Listed, so not counted with what isn't
        expect(noteText()).toContain("1 comment you read in this stretch of r/pics isn't listed now")
        expect((await comments())[idOf(103)]).toMatchObject({
            removedAt: expect.any(Number),
            how: 'thread',
            byReddit: true,
        })
    })

    it('takes a forgotten copy down as clearing does, never leaving an author’s deletion', async () => {
        await load(listing(range(100, 104)))
        await showCopies(POST, [idOf(102)], NOW + MINUTE, 'thread')
        vi.setSystemTime(NOW + HOUR)
        await load(listing([104, 103, 101, 100]))
        expect(labelOf(102)).toBe('Removed by moderators')
        expect(
            await handleArchiveMessage(
                { action: 'archive-forget', ids: [idOf(102)] },
                {
                    url: 'chrome-extension://fakeid/src/removals.html',
                    tab: { id: 8, url: 'chrome-extension://fakeid/src/removals.html' },
                },
            ),
        ).toEqual({ ok: true, forgotten: 1 })
        await run(200)
        expect(copies()).toEqual([])
        expect(document.querySelector('#siteTable').textContent).not.toContain('Deleted by its author')
        expect(note()).toBeUndefined()
    })

    it.each([
        ['www, which serves old reddit’s markup to those set to it', { host: 'www.reddit.com' }, true],
        ['old reddit with ?limit=100', { search: '?limit=100' }, true],
        ['combined communities', { path: '/r/pics+news/comments/' }, false],
        ['r/all', { path: '/r/all/comments/' }, false],
        ['r/popular', { path: '/r/popular/comments/' }, false],
        ['a community’s posts', { path: '/r/pics/' }, false],
    ])('on %s, keeps and judges only a single community’s', async (_, where, kept) => {
        await keepComments([record(102, { seen: NOW - DAY })])
        await load(listing([104, 103, 101, 100]), where)
        expect(savedIds().length > 0).toBe(kept)
        expect(sentOf('archive-listing-gaps').length > 0).toBe(kept)
        expect(!!copyOf(102)).toBe(kept)
    })

    it('keeps and judges nothing on a moderator’s view, where removed comments are listed whole', async () => {
        await keepComments([record(102, { seen: NOW - DAY })])
        await showCopies(POST, [idOf(103)], NOW, 'thread')
        await load(
            oldListing(
                [
                    ...listedHere([104], { canBan: true }),
                    ...listedHere([103], { canBan: true, spam: true }),
                    ...listedHere([101, 100], { canBan: true }),
                ],
                { rendered: Date.now() },
            ),
        )
        expect(sent.map(m => m.action)).toEqual(['archive-state'])
        expect(copies()).toEqual([])
    })

    it('reads only the list the server sent, not the pages RES adds below it', async () => {
        await keepComments([record(102, { seen: NOW - DAY })])
        const resPage = `<div class="NERPageMarker">Page 2</div>${listedHere([90, 89]).join('')}`
        await load(
            listing([104, 103, 101, 100]).replace(
                '</div></div><p class="bottommenu',
                `${resPage}</div></div><p class="bottommenu`,
            ),
        )
        expect(savedIds()).toEqual([104, 103, 101, 100].map(idOf))
        expect(sentOf('archive-listing-gaps')[0].listed.map(c => c.id)).toEqual([104, 103, 101, 100].map(idOf))
        expect(copyOf(102)).toBeDefined()
    })

    it('keeps, judges, shows and checks nothing while its own remote switch is off', async () => {
        await keepComments([record(102, { seen: NOW - DAY })])
        await browserMock.storage.local.set({ dev_disable_archive_listing: true })
        await load(listing([104, 103, 101, 100]))
        expect(sentOf('archive-listing-save')).toHaveLength(1)
        expect(Object.keys(await comments())).toEqual([idOf(102)])
        expect(copies()).toEqual([])
        expect(requests).toEqual([])
        expect(note()).toBeUndefined()
    })

    it('reads the list and its render line by the names the feed gives', async () => {
        setMarkupConfig({ listingTableIds: ['commentList'], renderLineClasses: ['1rendered'] })
        try {
            await keepComments([record(102, { seen: NOW - DAY })])
            const renamed = listing([104, 103, 101, 100])
                .replace('id="siteTable"', 'id="commentList"')
                .replace('class="bottommenu debuginfo"', 'class="bottommenu 1rendered"')
            await load(renamed)
            expect(savedIds()).toEqual([104, 103, 101, 100].map(idOf))
            expect(sentOf('archive-listing-gaps')).toHaveLength(1)
            expect(document.querySelector('#commentList > .rev-inserted-comment')).not.toBeNull()
        } finally {
            setMarkupConfig({})
        }
    })

    it('judges nothing it can’t read whole, but keeps it all the same', async () => {
        await keepComments([record(102, { seen: NOW - DAY })])
        await load(oldListing(listedHere([104, 103, 101, 100])))
        expect(savedIds()).toEqual([104, 103, 101, 100].map(idOf))
        expect(sentOf('archive-listing-gaps')).toEqual([])
        expect(note()).toBeUndefined()
    })
})

describe('the morning reader, linked back to the stretch read the day before', () => {
    beforeEach(setUpPage)
    afterEach(tearDownPage)

    // Each morning's first page, read at its hour: the 10 comments posted in
    // the 10 minutes before
    const at = day => NOW + day * DAY
    const morning = day => range((at(day) - BASE) / MINUTE - 10, (at(day) - BASE) / MINUTE - 1)
    const page = (ns, when) => oldListing(listedHere(ns), { rendered: when, after: idOf(ns[ns.length - 1]) })
    const linkTo = n => `https://old.reddit.com/r/pics/comments/?limit=100&before=${idOf(n)}`

    it('links each first page to the one before, and never makes the old stretch the latest', async () => {
        vi.setSystemTime(at(1))
        await load(page(morning(1), at(1)))
        expect(note()).toBeUndefined()
        // Day 2, past day 1's stretch with nothing missing: the link alone
        vi.setSystemTime(at(2))
        await load(page(morning(2), at(2)))
        expect(copies()).toEqual([])
        expect(note()?.querySelector('.status')).toBeNull()
        expect(noteText()).toMatch(/^Reveddit Real-Time noteSee the stretch you read .+$/)
        expect(noteLink()?.getAttribute('href')).toBe(linkTo(morning(1).at(-1)))
        // The link's own page: day 1's stretch with one of it gone, judged, and written nowhere
        const kept = await stretches()
        vi.setSystemTime(at(2) + MINUTE)
        const gone = morning(1)[4]
        await load(
            page(
                morning(1)
                    .slice(0, -1)
                    .filter(n => n !== gone),
                at(2) + MINUTE,
            ),
            {
                search: `?limit=100&before=${idOf(morning(1).at(-1))}`,
            },
        )
        expect(order()).toContain(`copy ${idOf(gone)}`)
        expect(noteLink()).toBeUndefined()
        expect(await stretches()).toEqual(kept)
        // A reload on day 2, with newer comments, still links to day 1's
        vi.setSystemTime(at(2) + HOUR)
        const newer = morning(2)[0] + 60
        await load(page([newer, newer - 1, ...morning(2)], at(2) + HOUR))
        expect(noteLink()?.getAttribute('href')).toBe(linkTo(morning(1).at(-1)))
        // Day 3's links to day 2's, widened by the reload
        vi.setSystemTime(at(3))
        await load(page(morning(3), at(3)))
        expect(noteLink()?.getAttribute('href')).toBe(linkTo(morning(2).at(-1)))
        expect((await stretches()).pics).toEqual({
            community: 'pics',
            latest: { oldest: idOf(morning(3).at(-1)), newest: idOf(morning(3)[0]), readAt: at(3) },
            before: { oldest: idOf(morning(2).at(-1)), newest: idOf(newer), readAt: at(2) + HOUR },
        })
    })

    it('links to the stretch before only where it reaches below the page’s oldest comment', async () => {
        await load(listing(range(100, 110)))
        vi.setSystemTime(NOW + HOUR)
        await load(listing(range(130, 140)))
        expect(noteLink()?.getAttribute('href')).toBe(linkTo(100))
        // A long page reaching below it: no link, and no note with nothing missing
        vi.setSystemTime(NOW + 2 * HOUR)
        await load(listing(range(90, 145)))
        expect(note()).toBeUndefined()
    })
})

describe('a whole thread with a copy read only on its community’s comment page', () => {
    beforeEach(setUpPage)
    afterEach(tearDownPage)

    it('shows it at once in grey in the note, where its place isn’t known, saying where it was read', async () => {
        await load(listing([103, 102, 101]))
        vi.setSystemTime(NOW + HOUR)
        // The whole thread, on new reddit, without 102
        _resetArchivePage()
        here = `https://www.reddit.com${THREAD}`
        const sender = fromListing(5, here)
        browserMock.runtime.sendMessage = async message => {
            sent.push(structuredClone(message))
            return structuredClone(await handleArchiveMessage(structuredClone(message), sender))
        }
        const parsed = parseHTML(
            `<!doctype html><html device="desktop"><body><shreddit-app><main>${thread([comment(idOf(101)), comment(idOf(103))])}</main></shreddit-app></body></html>`,
            { location: { pathname: THREAD, search: '', origin: 'https://www.reddit.com', href: here } },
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
        Object.defineProperty(performance, 'timeOrigin', { value: Date.now(), configurable: true })
        await startArchive(true)
        await run(1500)
        expect(noteText()).toContain("1 comment you read isn't shown on Reddit now")
        expect(noteText()).toContain("One whose place isn't on the page:")
        const host = [...roots.keys()].find(
            el =>
                el.classList?.contains('rev-kept-copy') &&
                rootOf(el).querySelector('.copy')?.textContent.includes(wordsOf(102)),
        )
        expect(rootOf(host).querySelector('.label').textContent).toBe('Removed or deleted')
        expect(rootOf(host).querySelector('.detail').title).toMatch(
            /^Stored locally in this browser when you read it on r\/pics's comment page, /,
        )
    })
})
