// Step 4 of SUBREDDIT-REMOVALS-PLAN-2026-12.md, its first part: a person's
// profile page kept while the profiles switch is on (archive-profile.ts), never
// the reader's own and never a moderator's view, its comments with no parent
// and its posts as Step 3 keeps them, each marked as read on a profile
// (profileOnly) until a thread page reads it; the background's answers bound to
// that person (archive-background.ts); and the store's author key
// (archive-store.ts), kept from the first real author. The page's code is wired
// to the real background and store, on synthetic profile pages built from the
// Phase 0 saves' structure (../reddit-markup.js). Nothing here reads Reddit.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { parseHTML, DOMParser } from 'linkedom'
import browserMock, { __resetStorage, __getLocalStorage } from '../mocks/webextension-polyfill.js'
import {
    POST,
    OTHER_POST,
    THREAD,
    comment,
    thread,
    listed,
    oldPost,
    oldProfilePage,
    profileBatch,
    profileComment,
    profileFeed,
    profilePost,
} from '../reddit-markup.js'
import { ARCHIVE_SETTINGS_KEY } from '../../src/src/storage'
import { ARCHIVE_PROFILE_SAVE, SEND_EVERY_MS } from '../../src/src/archive-messages'
import {
    archiveSettingsChanged,
    handleArchiveMessage,
    _resetArchiveBackground,
} from '../../src/src/archive-background'
import { keepComments, keepPosts, keptOfIds, dropCopies, showCopies, closeArchiveStore } from '../../src/src/archive-store'
import { commentOfJson, postOfJson } from '../../src/src/archive-watch'
import { setRedditHTML } from '../../src/src/dom-helpers'

const { startArchive, _resetArchivePage } = await import('../../src/src/archive-page')

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const NOW = Date.UTC(2026, 11, 5, 12)
const OWNER = 'someone'
const COMMENTS_TAB = `/user/${OWNER}/comments/`
// The person's nth comment: one a minute from ten hours before NOW, its id
// rising with its time, as Reddit's do
const BASE = NOW - 10 * HOUR
const idOf = n => `t1_p${n.toString(36).padStart(4, '0')}`
const timeOf = n => BASE + n * MINUTE
const wordsOf = n => `Words of ${idOf(n)}`
// A time as new reddit's cards give it, to the microsecond
const cardTime = ms => new Date(ms).toISOString().replace(/Z$/, '000+0000')
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => to - i)
const card = (n, options = {}) =>
    profileComment(idOf(n), {
        author: OWNER,
        created: cardTime(timeOf(n)),
        text: wordsOf(n),
        title: 'A thread of theirs',
        score: n % 7,
        ...options,
    })
const POST_A = 't3_pa0001'
const POST_B = 't3_pa0002'
const postCard = (id, options = {}) =>
    profilePost(id, {
        author: OWNER,
        postTitle: `The post ${id}`,
        created: cardTime(timeOf(50)),
        text: `<p>Text of ${id}</p>`,
        score: 5,
        ...options,
    })
// As a page sends it, or a thread page: the person's comment on POST
const record = (n, changes = {}) => ({
    id: idOf(n),
    post: POST,
    parent: POST,
    subreddit: 'pics',
    author: OWNER,
    created: timeOf(n),
    html: `<p>${wordsOf(n)}</p>`,
    seen: NOW - HOUR,
    ...changes,
})

const freshStore = async () => {
    closeArchiveStore()
    await new Promise(resolve => {
        const r = indexedDB.deleteDatabase('personal-archive')
        r.onsuccess = r.onerror = r.onblocked = resolve
    })
}
// Everything in one of the store's stores, as a test reads it: none before
// anything was kept, when the store isn't made yet, and none is made here
const stored = async (name, key) => {
    const db = await new Promise(resolve => {
        const r = indexedDB.open('personal-archive')
        r.onupgradeneeded = () => r.transaction.abort()
        r.onsuccess = () => resolve(r.result)
        r.onerror = event => {
            event.preventDefault?.()
            resolve(undefined)
        }
    })
    if (!db) return {}
    try {
        if (!db.objectStoreNames.contains(name)) return {}
        const all = await new Promise(resolve => {
            const r = db.transaction(name).objectStore(name).getAll()
            r.onsuccess = () => resolve(r.result)
        })
        return Object.fromEntries(all.map(item => [item[key], item]))
    } finally {
        db.close()
    }
}
const comments = () => stored('comments', 'id')
const posts = () => stored('posts', 'id')
const threads = () => stored('threads', 'post')

// --- The page, with the background ---

let document, sent, told, tabListeners, roots, here
// The page's closed shadow roots, each kept as it's made
const proto = parseHTML('<html></html>').window.HTMLElement.prototype
const realAttach = proto.attachShadow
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
const fromTab = (id, url) => ({ tab: { id, url, incognito: false, cookieStoreId: 'firefox-default' }, frameId: 0, url })
const settingsOf = (changes = {}) => ({ on: true, days: 30, resetAt: 0, profiles: true, ...changes })

// A page load in tab 5, read at the clock's time, as a new document
const load = async (body, { host = 'www.reddit.com', path = COMMENTS_TAB, search = '', wait } = {}) => {
    _resetArchivePage()
    const url = `https://${host}${path}${search}`
    here = url
    Object.defineProperty(performance, 'timeOrigin', { value: Date.now(), configurable: true })
    tabListeners = []
    // From the address the tab shows when it asks
    browserMock.runtime.sendMessage = async message => {
        sent.push(structuredClone(message))
        return structuredClone(await handleArchiveMessage(structuredClone(message), fromTab(5, here)))
    }
    browserMock.runtime.onMessage = { addListener: listener => tabListeners.push(listener) }
    const newReddit = host !== 'old.reddit.com'
    const parsed = parseHTML(
        newReddit
            ? `<!doctype html><html device="desktop"><body><shreddit-app><main>${body}</main></shreddit-app></body></html>`
            : `<!doctype html><html><body>${body}</body></html>`,
        { location: { pathname: path, search, origin: `https://${host}`, hostname: host, href: url } },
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
    await startArchive(newReddit)
    await run(wait ?? SEND_EVERY_MS + 500)
}
const sentOf = action => sent.filter(m => m.action === action)
// Cards Reddit's script adds, made in the page's own document
const fragment = html => {
    const box = document.createElement('div')
    box.innerHTML = html
    return [...box.childNodes]
}
// The switch changed in options, as the background hears it
const switchTo = async changes => {
    const oldValue = __getLocalStorage()[ARCHIVE_SETTINGS_KEY]
    const newValue = { ...oldValue, ...changes }
    __getLocalStorage()[ARCHIVE_SETTINGS_KEY] = newValue
    archiveSettingsChanged({ [ARCHIVE_SETTINGS_KEY]: { oldValue, newValue } })
    await run(SEND_EVERY_MS + 500)
}

const setUp = async (settings = settingsOf(), me = 'me') => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: NOW })
    __resetStorage({}, { last_logged_in_user: me, [ARCHIVE_SETTINGS_KEY]: settings })
    delete browserMock.storage.session
    _resetArchiveBackground()
    sent = []
    told = []
    roots = new Map()
    globalThis.fetch = vi.fn(async () => {
        throw new Error('nothing here reads Reddit')
    })
    proto.attachShadow = function (init) {
        const root = realAttach.call(this, init)
        roots.set(this, root)
        return root
    }
    // What the background tells Reddit's tabs reaches this one
    browserMock.tabs.query = async () => [{ id: 5, url: here }]
    browserMock.tabs.sendMessage = async (_, message) => {
        told.push(structuredClone(message))
        tabListeners.forEach(listener => listener(structuredClone(message)))
    }
    await freshStore()
}
const tearDown = () => {
    _resetArchivePage()
    proto.attachShadow = realAttach
    delete performance.timeOrigin
    delete browserMock.tabs.sendMessage
    closeArchiveStore()
    vi.useRealTimers()
}

describe('a person’s profile page, kept while the profiles switch is on', () => {
    beforeEach(() => setUp())
    afterEach(tearDown)

    it('keeps their comments on new reddit, those in the feed’s load-more observer too, each with no parent, its thread’s title and where it was read', async () => {
        await load(profileFeed(range(101, 108).map(n => card(n)), { observed: 3 }))
        expect(sent[0]).toEqual({ action: 'archive-state', profile: OWNER })
        const kept = await comments()
        expect(Object.keys(kept).sort()).toEqual(range(101, 108).map(idOf).sort())
        expect(kept[idOf(108)]).toEqual({
            id: idOf(108),
            post: POST,
            parent: '',
            subreddit: 'pics',
            community: 'pics',
            authorKey: OWNER,
            profileOnly: 'visit',
            author: OWNER,
            created: timeOf(108),
            score: 108 % 7,
            html: `<p>${wordsOf(108)}</p>`,
            firstSeen: NOW,
            readAt: NOW,
            lastSeen: NOW,
            bytes: expect.any(Number),
        })
        expect((await threads())[POST]).toMatchObject({ title: 'A thread of theirs', count: 8 })
        // One batch, bound to the person
        expect(sentOf('archive-profile-save')).toHaveLength(1)
        expect(sentOf('archive-profile-save')[0]).toMatchObject({ owner: OWNER, posts: [] })
    })

    it('keeps the cards of a batch Reddit adds as the person scrolls, those in its load-more observer too', async () => {
        await load(profileFeed(range(107, 108).map(n => card(n)), { after: idOf(107) }))
        vi.setSystemTime(NOW + MINUTE)
        document
            .querySelector('faceplate-partial[slot="load-after"]')
            .replaceWith(...fragment(profileBatch(range(103, 106).map(n => card(n)), { observed: 2, after: idOf(103) })))
        await run(SEND_EVERY_MS + 500)
        const kept = await comments()
        expect(Object.keys(kept).sort()).toEqual(range(103, 108).map(idOf).sort())
        // Each seen when it came
        expect(kept[idOf(108)].firstSeen).toBe(NOW)
        expect(kept[idOf(104)].firstSeen).toBeGreaterThanOrEqual(NOW + MINUTE)
        expect(kept[idOf(104)].profileOnly).toBe('visit')
    })

    it('keeps their posts from the posts tab with their text, and the overview’s posts and comments alike', async () => {
        await load(profileFeed([postCard(POST_A), postCard(POST_B, { text: undefined })]), {
            path: `/user/${OWNER}/submitted/`,
        })
        let kept = await posts()
        expect(kept[POST_A]).toMatchObject({
            author: OWNER,
            authorKey: OWNER,
            community: 'pics',
            title: `The post ${POST_A}`,
            html: `<p>Text of ${POST_A}</p>`,
            score: 5,
            profileOnly: 'visit',
            readAt: NOW,
        })
        // A post with no text slot has no text
        expect(kept[POST_B]).toMatchObject({ html: '', profileOnly: 'visit' })
        expect(await comments()).toEqual({})
        await freshStore()
        await load(profileFeed([card(103), postCard(POST_A), card(102)]), { path: `/user/${OWNER}/` })
        kept = await posts()
        expect(Object.keys(kept)).toEqual([POST_A])
        expect(Object.keys(await comments()).sort()).toEqual([idOf(102), idOf(103)])
    })

    it('keeps their comments and posts on old reddit, the posts without their text', async () => {
        await load(
            oldProfilePage([
                listed(idOf(103), timeOf(103), { author: OWNER, text: wordsOf(103), title: 'A thread of theirs' }),
                oldPost(POST_A, { author: OWNER, title: `The post ${POST_A}`, created: timeOf(102), score: 3 }),
                listed(idOf(101), timeOf(101), { author: OWNER, text: wordsOf(101), post: OTHER_POST }),
            ]),
            { host: 'old.reddit.com', path: `/user/${OWNER}/` },
        )
        const kept = await comments()
        expect(Object.keys(kept).sort()).toEqual([idOf(101), idOf(103)])
        expect(kept[idOf(103)]).toMatchObject({
            post: POST,
            parent: '',
            author: OWNER,
            authorKey: OWNER,
            created: Math.floor(timeOf(103) / 1000) * 1000,
            html: `<p>${wordsOf(103)}</p>`,
            profileOnly: 'visit',
        })
        expect(kept[idOf(101)].post).toBe(OTHER_POST)
        expect((await threads())[POST].title).toBe('A thread of theirs')
        // Listed without its text, as old reddit's pages of posts list a post (held low 168)
        expect((await posts())[POST_A]).toMatchObject({ html: '', textUnread: true, profileOnly: 'visit', score: 3 })
    })

    it('keeps only the person’s own cards', async () => {
        await load(
            profileFeed([
                card(104),
                card(103, { author: 'someone_else' }),
                postCard(POST_A, { author: 'someone_else' }),
                card(102, { author: 'SomeOne' }),
            ]),
            { path: `/user/${OWNER}/` },
        )
        expect(Object.keys(await comments()).sort()).toEqual([idOf(102), idOf(104)])
        expect(await posts()).toEqual({})
    })

    it('never keeps the reader’s own profile, whatever case its address is in', async () => {
        await setUp(settingsOf(), 'SomeOne')
        await load(profileFeed([card(104), postCard(POST_A)]), { path: '/user/someONE/comments/' })
        expect(sent).toEqual([{ action: 'archive-state', profile: 'someONE' }])
        expect(await comments()).toEqual({})
        // Nor what a page sends anyway
        expect(
            await handleArchiveMessage(
                { action: 'archive-profile-save', owner: 'someone', comments: [record(104, { parent: '' })] },
                fromTab(5, here),
            ),
        ).toEqual({ ok: false, error: 'off' })
        expect(await comments()).toEqual({})
    })

    it('keeps nothing with the switch off, nor with the archive off', async () => {
        await setUp(settingsOf({ profiles: false }))
        await load(profileFeed([card(104), postCard(POST_A)]))
        expect(sent).toEqual([{ action: 'archive-state', profile: OWNER }])
        await setUp(settingsOf({ on: false }))
        await load(profileFeed([card(104), postCard(POST_A)]))
        expect(sent).toEqual([{ action: 'archive-state', profile: OWNER }])
        expect(await comments()).toEqual({})
        expect(await posts()).toEqual({})
    })

    it('keeps nothing with the remote switch for profile pages off', async () => {
        __getLocalStorage().dev_disable_archive_profiles = true
        await load(profileFeed([card(104), postCard(POST_A)]))
        expect(sent).toEqual([{ action: 'archive-state', profile: OWNER }])
        expect(await comments()).toEqual({})
    })

    // K2, and held low 172: a profile reads a moderator's view, and K2's marks
    // on a comment's card (a post card's marks are read from 4b on)
    it('keeps nothing on a moderator’s view, nor a comment K2’s marks show removed', async () => {
        await load(
            '<shreddit-post-mod-actions-menu mod-mode></shreddit-post-mod-actions-menu>' +
                profileFeed([card(104), postCard(POST_A)]),
        )
        expect(sent).toEqual([{ action: 'archive-state', profile: OWNER }])
        await load(profileFeed([card(104), card(103, { verdict: 'MOD_REMOVED' }), card(102)]))
        expect(Object.keys(await comments()).sort()).toEqual([idOf(102), idOf(104)])
    })

    it('drops the copy of a comment it lists erased, as a thread page does, and only the person’s', async () => {
        await keepComments([record(103), record(102), record(101, { author: 'someone_else' })])
        await load(profileFeed([card(104), card(103, { text: '[deleted]' }), card(102, { text: '[Removed]' })]))
        const kept = await comments()
        expect(kept).not.toHaveProperty(idOf(103))
        expect(kept).not.toHaveProperty(idOf(102))
        expect(kept[idOf(104)]).toMatchObject({ profileOnly: 'visit' })
        expect(told).toContainEqual({ action: 'archive-dropped', ids: [idOf(103), idOf(102)] })
        // Bound to the person: another's copy stays
        expect(
            await handleArchiveMessage(
                { action: 'archive-profile-drop', owner: OWNER, ids: [idOf(101)] },
                fromTab(5, here),
            ),
        ).toEqual({ ok: true, dropped: 0 })
        expect((await comments())[idOf(101)]).toMatchObject({ html: `<p>${wordsOf(101)}</p>` })
    })

    // P1 of review-0601, and the user's rule of 12-08: an author's erasure is
    // followed only where the page makes it certain. No save shows how a card
    // draws a comment Reddit removed, so Reddit's stand-in in its words, or no
    // words, may be Reddit's removal as much as its author's erasure: the copy
    // stays as it was, a known removal of Reddit's included
    it('leaves the copy of a comment whose card shows Reddit’s stand-in in its words, or no words, as it was', async () => {
        await keepComments([record(103), record(102)])
        const removedAt = NOW - HOUR / 2
        await showCopies(POST, [idOf(103)], removedAt, 'listing', new Map([[idOf(103), true]]))
        await load(
            profileFeed([
                card(104),
                card(103, { text: '[ Removed by Reddit ]' }),
                card(102, { html: '<p> </p><div><br></div>' }),
            ]),
        )
        const kept = await comments()
        expect(kept[idOf(103)]).toMatchObject({
            html: `<p>${wordsOf(103)}</p>`,
            removedAt,
            how: 'listing',
            byReddit: true,
        })
        expect(kept[idOf(103)]).not.toHaveProperty('profileOnly')
        expect(kept[idOf(102)]).toMatchObject({ html: `<p>${wordsOf(102)}</p>`, readAt: NOW - HOUR })
        expect(kept[idOf(104)]).toMatchObject({ profileOnly: 'visit' })
        expect(told.some(message => message.action === 'archive-dropped')).toBe(false)
    })

    it('starts when the switch is turned on, reading the cards already there, and stops when it’s turned off', async () => {
        await setUp(settingsOf({ profiles: false }))
        await load(profileFeed([card(104), card(103)]))
        expect(await comments()).toEqual({})
        vi.setSystemTime(NOW + MINUTE)
        await switchTo({ profiles: true })
        expect(told).toContainEqual({ action: 'archive-changed', on: true, profiles: true })
        let kept = await comments()
        expect(Object.keys(kept).sort()).toEqual([idOf(103), idOf(104)])
        // As read when the page came, not as the switch turned on
        expect(kept[idOf(104)].firstSeen).toBe(NOW)
        // Off again: what it reads after is kept nowhere
        await switchTo({ profiles: false })
        document.querySelector('shreddit-feed').append(...fragment(`<article>${card(102)}</article>`))
        await run(SEND_EVERY_MS + 500)
        kept = await comments()
        expect(Object.keys(kept).sort()).toEqual([idOf(103), idOf(104)])
        expect(sentOf('archive-profile-save')).toHaveLength(1)
    })
})

// A profile page kept from only once a watch of its person starts (Step 4c):
// what it shows already was read when it came, so a removal found since, in
// another tab, stays one, and newer words stay
describe('a profile page shown as a watch of its person starts', () => {
    beforeEach(() => setUp(settingsOf({ profiles: false })))
    afterEach(tearDown)

    const removalsPage = 'chrome-extension://fakeid/src/removals.html'
    const removalsTab = { id: 8, url: removalsPage, incognito: false, cookieStoreId: 'firefox-default' }
    const watch = async () => {
        expect(
            await handleArchiveMessage({ action: 'archive-watch', op: 'start', name: OWNER }, { url: removalsPage, tab: removalsTab }),
        ).toEqual({ ok: true })
        await run(SEND_EVERY_MS + 500)
    }
    // 104 read on its thread at this time, with newer words, and found removed there
    const removedSince = async at => {
        vi.setSystemTime(at)
        await keepComments([record(104, { seen: at, html: '<p>Newer words</p>' })])
        await showCopies(POST, [idOf(104)], at, 'thread')
    }
    // New reddit's next page within the document: its address, then what its
    // main holds, as HTML or the nodes Back puts back
    const moveWithin = async (path, content) => {
        here = `https://www.reddit.com${path}`
        Object.assign(window.location, { pathname: path, href: here })
        const main = document.querySelector('main')
        main.replaceChildren()
        if (typeof content === 'string') main.innerHTML = content
        else main.append(...content)
        await startArchive(true)
        await run(SEND_EVERY_MS + 500)
    }

    it('takes the cards it shows as read when the page came, so a removal found since stays one', async () => {
        await load(profileFeed([card(104), card(103)]))
        expect(await comments()).toEqual({})
        await removedSince(NOW + 30 * MINUTE)
        vi.setSystemTime(NOW + HOUR)
        await watch()
        expect(told).toContainEqual({ action: 'archive-changed', on: true, profiles: true, owner: OWNER })
        const kept = await comments()
        expect(Object.keys(kept).sort()).toEqual([idOf(103), idOf(104)])
        expect(kept[idOf(104)]).toMatchObject({
            removedAt: NOW + 30 * MINUTE,
            html: '<p>Newer words</p>',
            firstSeen: NOW,
            readAt: NOW + 30 * MINUTE,
            watched: true,
        })
        expect(kept[idOf(103)]).toMatchObject({ firstSeen: NOW, readAt: NOW, profileOnly: 'visit', watched: true })
    })

    it('takes a card of a batch Reddit added as read when the batch came', async () => {
        await load(profileFeed([card(108), card(107)], { after: idOf(107) }))
        vi.setSystemTime(NOW + 10 * MINUTE)
        document
            .querySelector('faceplate-partial[slot="load-after"]')
            .replaceWith(...fragment(profileBatch([card(106), card(105)])))
        await run(SEND_EVERY_MS + 500)
        expect(await comments()).toEqual({})
        vi.setSystemTime(NOW + HOUR)
        await watch()
        const kept = await comments()
        expect(Object.keys(kept).sort()).toEqual(range(105, 108).map(idOf).sort())
        expect(kept[idOf(108)].firstSeen).toBe(NOW)
        expect(kept[idOf(106)].firstSeen).toBeGreaterThanOrEqual(NOW + 10 * MINUTE)
        expect(kept[idOf(106)].firstSeen).toBeLessThan(NOW + HOUR)
    })

    it('takes the cards of a later page as read when it came, and a feed drawn afresh after as read then', async () => {
        await load(profileFeed([card(108), card(107)]))
        // To a thread, and by a click to their posts tab, drawn 20 minutes in
        vi.setSystemTime(NOW + 15 * MINUTE)
        await moveWithin(THREAD, '')
        vi.setSystemTime(NOW + 20 * MINUTE)
        await moveWithin(`/user/${OWNER}/submitted/`, profileFeed([postCard(POST_A)]))
        expect(await posts()).toEqual({})
        vi.setSystemTime(NOW + HOUR)
        await watch()
        expect((await posts())[POST_A]).toMatchObject({ firstSeen: NOW + 20 * MINUTE, readAt: NOW + 20 * MINUTE })
        // Their comments tab again by a click: a feed Reddit draws anew, never
        // the cards it showed at the load
        vi.setSystemTime(NOW + 2 * HOUR)
        await moveWithin(COMMENTS_TAB, profileFeed([card(108), card(107)]))
        expect((await comments())[idOf(108)]).toMatchObject({ firstSeen: NOW + 2 * HOUR, readAt: NOW + 2 * HOUR })
    })

    it('after the archive is turned off and on, takes the cards it shows as read at the turn-on', async () => {
        await load(profileFeed([card(104), card(103)]))
        vi.setSystemTime(NOW + 10 * MINUTE)
        await switchTo({ on: false, resetAt: NOW + 10 * MINUTE })
        vi.setSystemTime(NOW + 20 * MINUTE)
        await switchTo({ on: true })
        await removedSince(NOW + 30 * MINUTE)
        vi.setSystemTime(NOW + HOUR)
        await watch()
        const kept = await comments()
        expect(Object.keys(kept).sort()).toEqual([idOf(103), idOf(104)])
        expect(kept[idOf(103)]).toMatchObject({ firstSeen: NOW + 20 * MINUTE, readAt: NOW + 20 * MINUTE })
        expect(kept[idOf(104)]).toMatchObject({ removedAt: NOW + 30 * MINUTE, html: '<p>Newer words</p>' })
    })

    it('after a clear, takes the cards it shows as read at the clear, and those Reddit adds after as they come', async () => {
        await load(profileFeed([card(104), card(103)], { after: idOf(103) }))
        vi.setSystemTime(NOW + 10 * MINUTE)
        await switchTo({ resetAt: NOW + 10 * MINUTE })
        vi.setSystemTime(NOW + 15 * MINUTE)
        document
            .querySelector('faceplate-partial[slot="load-after"]')
            .replaceWith(...fragment(profileBatch([card(102)])))
        await run(SEND_EVERY_MS + 500)
        await removedSince(NOW + 30 * MINUTE)
        vi.setSystemTime(NOW + HOUR)
        await watch()
        const kept = await comments()
        expect(Object.keys(kept).sort()).toEqual([idOf(102), idOf(103), idOf(104)])
        expect(kept[idOf(103)]).toMatchObject({ firstSeen: NOW + 10 * MINUTE, readAt: NOW + 10 * MINUTE })
        expect(kept[idOf(102)].firstSeen).toBeGreaterThanOrEqual(NOW + 15 * MINUTE)
        expect(kept[idOf(102)].firstSeen).toBeLessThan(NOW + 30 * MINUTE)
        expect(kept[idOf(104)]).toMatchObject({ removedAt: NOW + 30 * MINUTE, html: '<p>Newer words</p>' })
    })

    for (const watchedAt of ['after Back', 'before Back']) {
        it(`takes the cards Back puts back as read when they first showed, the watch started ${watchedAt}`, async () => {
            await load(profileFeed([card(104), card(103)]))
            const left = [...document.querySelector('main').childNodes]
            vi.setSystemTime(NOW + 5 * MINUTE)
            await moveWithin(THREAD, '')
            await removedSince(NOW + 30 * MINUTE)
            if (watchedAt === 'before Back') {
                vi.setSystemTime(NOW + 35 * MINUTE)
                await watch()
            }
            // Back: the profile's very nodes, shown before it was kept
            vi.setSystemTime(NOW + 40 * MINUTE)
            await moveWithin(COMMENTS_TAB, left)
            if (watchedAt === 'after Back') {
                vi.setSystemTime(NOW + HOUR)
                await watch()
            }
            const kept = await comments()
            expect(Object.keys(kept).sort()).toEqual([idOf(103), idOf(104)])
            expect(kept[idOf(104)]).toMatchObject({
                removedAt: NOW + 30 * MINUTE,
                html: '<p>Newer words</p>',
                readAt: NOW + 30 * MINUTE,
            })
            expect(kept[idOf(103)]).toMatchObject({ firstSeen: NOW, readAt: NOW })
        })
    }

    for (const how of ['cleared', 'turned off and on']) {
        it(`keeps none of the cards Back puts back that showed before the archive was ${how} on another page, so a removal found since stays one`, async () => {
            await load(profileFeed([card(104), card(103)]))
            const left = [...document.querySelector('main').childNodes]
            vi.setSystemTime(NOW + 5 * MINUTE)
            await moveWithin(THREAD, '')
            vi.setSystemTime(NOW + 10 * MINUTE)
            if (how === 'cleared') await switchTo({ resetAt: NOW + 10 * MINUTE })
            else {
                await switchTo({ on: false, resetAt: NOW + 10 * MINUTE })
                vi.setSystemTime(NOW + 12 * MINUTE)
                await switchTo({ on: true })
            }
            vi.setSystemTime(NOW + 15 * MINUTE)
            await watch()
            await removedSince(NOW + 30 * MINUTE)
            // Back: the profile's very nodes, shown before the archive was reset
            vi.setSystemTime(NOW + 40 * MINUTE)
            await moveWithin(COMMENTS_TAB, left)
            const kept = await comments()
            expect(Object.keys(kept)).toEqual([idOf(104)])
            expect(kept[idOf(104)]).toMatchObject({
                removedAt: NOW + 30 * MINUTE,
                html: '<p>Newer words</p>',
                readAt: NOW + 30 * MINUTE,
            })
        })
    }
})

describe('a copy read only on a profile, on its thread page', () => {
    beforeEach(() => setUp())
    afterEach(tearDown)

    const note = () => [...roots].find(([host]) => host.className === 'rev-archive-note' && host.isConnected)?.[1]
    const noteText = () => note()?.querySelector('.note')?.textContent || ''

    it('shows at once in grey in the note, where its place isn’t known, saying where it was read', async () => {
        await load(profileFeed(range(101, 103).map(n => card(n))))
        vi.setSystemTime(NOW + HOUR)
        // The whole thread, without 102
        await load(thread([comment(idOf(101)), comment(idOf(103))]), { path: THREAD })
        expect(noteText()).toContain("1 comment you read isn't shown on Reddit now")
        expect(noteText()).toContain("One whose place isn't on the page:")
        const host = [...roots.keys()].find(
            el =>
                el.classList?.contains('rev-kept-copy') &&
                roots.get(el).querySelector('.copy')?.textContent.includes(wordsOf(102)),
        )
        expect(roots.get(host).querySelector('.label').textContent).toBe('Removed or deleted')
        expect(roots.get(host).querySelector('.detail').title).toMatch(
            /^Stored locally in this browser when you read it on u\/someone's profile, /,
        )
        // Read on the thread now, the others are no longer only a profile's
        const kept = await comments()
        expect(kept[idOf(101)]).not.toHaveProperty('profileOnly')
        expect(kept[idOf(102)].profileOnly).toBe('visit')
    })
})

describe('the store’s profile fields', () => {
    beforeEach(freshStore)
    afterEach(() => closeArchiveStore())

    it('marks a copy read on a profile until a thread page reads it, naming the latest page only a listing or profile read', async () => {
        await keepComments([record(1, { parent: '' })], new Map(), 'profile')
        expect((await comments())[idOf(1)].profileOnly).toBe('visit')
        // A community's comment page then: the latest page it was read on
        await keepComments([record(1, { parent: '', seen: NOW })], new Map(), 'listing')
        expect((await comments())[idOf(1)]).toMatchObject({ listingOnly: true })
        expect((await comments())[idOf(1)]).not.toHaveProperty('profileOnly')
        await keepComments([record(1, { parent: '', seen: NOW + 1 })], new Map(), 'profile')
        expect((await comments())[idOf(1)]).toMatchObject({ profileOnly: 'visit' })
        expect((await comments())[idOf(1)]).not.toHaveProperty('listingOnly')
        // Its thread page: no longer only a profile's, and a profile read after leaves it so
        await keepComments([record(1, { seen: NOW + 2 })])
        expect((await comments())[idOf(1)]).not.toHaveProperty('profileOnly')
        expect((await comments())[idOf(1)].parent).toBe(POST)
        await keepComments([record(1, { parent: '', seen: NOW + 3 })], new Map(), 'profile')
        expect((await comments())[idOf(1)]).not.toHaveProperty('profileOnly')
        expect((await comments())[idOf(1)].parent).toBe(POST)
    })

    it('marks a post read on a profile the same way', async () => {
        const post = { id: POST_A, subreddit: 'Pics', author: 'SomeOne', created: timeOf(1), title: 'A title', score: 1 }
        await keepPosts([{ ...post, html: '<p>Text</p>', seen: NOW - HOUR }], 'profile')
        expect((await posts())[POST_A]).toMatchObject({ profileOnly: 'visit', authorKey: 'someone' })
        await keepPosts([{ ...post, seen: NOW - 1 }], 'new')
        expect((await posts())[POST_A]).toMatchObject({ listingOnly: true })
        expect((await posts())[POST_A]).not.toHaveProperty('profileOnly')
        await keepPosts([{ ...post, html: '<p>Text</p>', seen: NOW }], 'thread')
        expect((await posts())[POST_A]).not.toHaveProperty('listingOnly')
        await keepPosts([{ ...post, seen: NOW + 1 }], 'profile')
        expect((await posts())[POST_A]).not.toHaveProperty('profileOnly')
    })

    // Held low 178: a deleted account's item read live names its author "[deleted]"
    it('keeps the author’s key from the first real author, over a later read naming the account deleted', async () => {
        await keepComments([record(1, { author: 'SomeOne' })])
        await keepComments([record(1, { author: '[deleted]', seen: NOW })])
        expect((await comments())[idOf(1)]).toMatchObject({ author: '[deleted]', authorKey: 'someone' })
        const post = { id: POST_A, subreddit: 'pics', created: timeOf(1), title: 'A title', html: '<p>Text</p>' }
        await keepPosts([{ ...post, author: 'SomeOne', seen: NOW - HOUR }], 'thread')
        await keepPosts([{ ...post, author: '[deleted]', seen: NOW }], 'thread')
        expect((await posts())[POST_A]).toMatchObject({ author: '[deleted]', authorKey: 'someone' })
        // One first read with its account deleted has only that
        await keepComments([record(2, { author: '[deleted]' })])
        expect((await comments())[idOf(2)].authorKey).toBe('[deleted]')
    })

    it('finds copies by id, never a dropped one’s bare record', async () => {
        // 2's reply holds up a bare record of it
        await keepComments([record(1), record(2), record(3, { parent: idOf(2) })])
        await dropCopies(POST, [idOf(2)], NOW)
        expect((await comments())[idOf(2)]).toMatchObject({ deletedAt: NOW, html: '' })
        expect((await keptOfIds([idOf(1), idOf(2), idOf(3), idOf(4)])).map(kept => kept.id)).toEqual([
            idOf(1),
            idOf(3),
        ])
    })
})

describe('what the background takes from a profile page', () => {
    beforeEach(async () => {
        await setUp()
        here = `https://www.reddit.com${COMMENTS_TAB}`
    })
    afterEach(tearDown)

    const state = (profile, url = here, tab = 5) =>
        handleArchiveMessage({ action: 'archive-state', profile }, fromTab(tab, url))
    const save = (request, url = here) =>
        handleArchiveMessage({ action: 'archive-profile-save', owner: OWNER, ...request }, fromTab(5, url))

    it('says whether the profile a page shows is kept, and refuses one it doesn’t show', async () => {
        expect(await state(OWNER)).toEqual({ ok: true, on: true, profile: true })
        expect(await state('SomeOne')).toEqual({ ok: true, on: true, profile: true })
        expect(await state('someone_else')).toEqual({ ok: false, error: 'forbidden' })
        expect(await state('some one')).toEqual({ ok: false, error: 'forbidden' })
        expect(await state(5)).toEqual({ ok: false, error: 'forbidden' })
        // A tab of its own, which never showed the profile
        expect(await state(OWNER, `https://www.reddit.com${THREAD}`, 7)).toEqual({ ok: false, error: 'forbidden' })
        // A thread page asks as before
        expect(
            await handleArchiveMessage({ action: 'archive-state' }, fromTab(6, `https://www.reddit.com${THREAD}`)),
        ).toEqual({ ok: true, on: true })
        __getLocalStorage()[ARCHIVE_SETTINGS_KEY] = settingsOf({ profiles: false })
        _resetArchiveBackground()
        expect(await state(OWNER)).toEqual({ ok: true, on: true, profile: false })
        __getLocalStorage()[ARCHIVE_SETTINGS_KEY] = settingsOf()
        __getLocalStorage().last_logged_in_user = 'SOMEONE'
        _resetArchiveBackground()
        expect(await state(OWNER)).toEqual({ ok: true, on: true, profile: false })
    })

    it('keeps only the person’s comments with no parent and their posts, and titles only of threads it keeps a comment of', async () => {
        expect(
            await save({
                comments: [
                    record(104, { parent: '' }),
                    record(103, { parent: '', author: 'someone_else' }),
                    record(102, { parent: POST }),
                    record(101, { parent: '', author: 'SOMEONE', post: OTHER_POST }),
                ],
                posts: [
                    { id: POST_A, subreddit: 'pics', author: OWNER, created: timeOf(1), title: 'Theirs', seen: NOW },
                    { id: POST_B, subreddit: 'pics', author: 'someone_else', created: timeOf(1), title: 'Not', seen: NOW },
                ],
                titles: { [POST]: 'A thread of theirs', t3_nothere: 'Another', [OTHER_POST]: '[ Removed by moderator ]' },
            }),
        ).toEqual({ ok: true, kept: 3 })
        expect(Object.keys(await comments()).sort()).toEqual([idOf(101), idOf(104)])
        expect(Object.keys(await posts())).toEqual([POST_A])
        const titled = await threads()
        expect(titled[POST].title).toBe('A thread of theirs')
        expect(titled[OTHER_POST]).not.toHaveProperty('title')
        expect(titled).not.toHaveProperty('t3_nothere')
    })

    it('refuses a batch past its size, or of the wrong shape', async () => {
        const many = range(1, 501).map(n => record(n, { parent: '' }))
        expect(await save({ comments: many })).toEqual({ ok: false, error: 'forbidden' })
        expect(await save({ comments: 'all' })).toEqual({ ok: false, error: 'forbidden' })
        expect(await save({ posts: {} })).toEqual({ ok: false, error: 'forbidden' })
        expect(await save({ comments: [], titles: ['x'] })).toEqual({ ok: false, error: 'forbidden' })
        expect(await save({ owner: '../me', comments: [] })).toEqual({ ok: false, error: 'forbidden' })
        expect(await comments()).toEqual({})
    })
})

// The plan's Step 4: a copy keeps the same fields whether a profile page kept
// it or a watch's read of Reddit's JSON did (archive-watch.ts), its words drawn
// through setRedditHTML either way. The same person's items in their JSON
// listings (Phase 0, saves 74 and 75) and on their profile page, new reddit's
// (76 and 77) and old reddit's (80 and 81), their structure only: names, ids,
// words and addresses made up.
describe('the profile saver’s records and the JSON reader’s, alike for the same items', () => {
    beforeEach(() => setUp())
    afterEach(tearDown)

    const SEEN = NOW - HOUR
    const amp = text => text.replace(/&/g, '&amp;')
    // A picture in a comment (held low 177). Reddit's JSON gives a paragraph
    // holding a link to it on preview.redd.it that reads its own address; old
    // reddit draws that link reading "<image>"; new reddit draws a figure, the
    // image in a link to cf.preview.redd.it under a name a slug starts, which
    // keeping turns into a link reading "[image]". Each names the same file.
    const FILE = 'a1b2c3d4e5f6g.png'
    const LINKED = `https://preview.redd.it/${FILE}?width=640&format=png&auto=webp&s=0a1b2c3d4e5f`
    const DRAWN = `https://cf.preview.redd.it/a-cat-at-night-v0-${FILE}?width=1080&format=png&auto=webp&s=9f8e7d6c5b4a`
    const PICTURE =
        /(?:<p>\s*)?<a href="https:\/\/(?:cf\.)?preview\.redd\.it\/(?:[\w-]*-v0-)?(\w+\.\w+)\?[^"]*"[^>]*>[^<]*<\/a>(?:\s*<\/p>)?/g
    // A person's comments: their paragraphs, a picture last, a reply's parent,
    // and a community that hides scores
    const COMMENTS = [
        { n: 1, paragraphs: ['Words of one.  Two spaces after a stop, as typed'] },
        { n: 2, paragraphs: ['First of two', 'Second of two'], parent: 't1_p00zz' },
        { n: 3, paragraphs: [], picture: true },
        { n: 4, paragraphs: ['A picture of mine:'], picture: true, scoreHidden: true },
    ]
    // Their words as Reddit's JSON gives them, as old reddit draws them, and
    // as new reddit draws them, pretty-printed
    const jsonWords = ({ paragraphs, picture }) =>
        [
            ...paragraphs.map(words => `<p>${words}</p>`),
            ...(picture ? [`<p><a href="${amp(LINKED)}">${amp(LINKED)}</a></p>`] : []),
        ].join('\n\n') + '\n'
    const oldWords = ({ paragraphs, picture }) =>
        [
            ...paragraphs.map(words => `<p>${words}</p>`),
            ...(picture ? [`<p><a href="${LINKED}" target="_blank">&lt;image&gt;</a></p>`] : []),
        ].join('\n\n') + '\n'
    const prettyWords = ({ paragraphs, picture }) =>
        paragraphs.map(words => `\n      <p>\n      ${words}\n    </p>`).join('') +
        (picture
            ? ` <figure class="rte-media">\n      <a href="${amp(DRAWN)}" rel="noopener ugc" target="_blank" class="m-0">\n` +
              `      <img src="${amp(DRAWN)}" alt="" class="mb-0 max-w-full" width="640" height="auto" loading="lazy">\n` +
              `    </a>\n      \n    </figure>`
            : '') +
        '\n    '
    const jsonComment = ({ n, paragraphs, parent, scoreHidden }, words) => ({
        name: idOf(n),
        id: idOf(n).slice(3),
        author: OWNER,
        body: paragraphs.join('\n\n') || LINKED,
        body_html: `<div class="md">${words}</div>`,
        parent_id: parent ?? POST,
        link_id: POST,
        link_title: 'A thread of theirs',
        subreddit: 'pics',
        created_utc: timeOf(n) / SECOND,
        score: n % 7,
        score_hidden: !!scoreHidden,
        edited: false,
        banned_by: null,
        approved_by: null,
    })
    // What a drawing shows of a copy's words: setRedditHTML's, each picture
    // named by its file, with no whitespace beside tags, which new reddit's
    // pretty-printing adds, the JSON leaves at a paragraph's end, and a
    // drawing doesn't show
    const shown = html => {
        const box = document.createElement('div')
        setRedditHTML(box, html)
        return box.innerHTML
            .replace(PICTURE, '[picture $1]')
            .replace(/\s*(<[^>]+>)\s*/g, '$1')
            .trim()
    }
    // A record's fields, its time to the second, and its words as drawn; never
    // when it was read, which is each read's own
    const alike = ({ html, created, seen: _, ...fields }) => ({
        ...fields,
        created: Math.floor(created / SECOND),
        words: shown(html ?? ''),
    })
    const saved = kind => sentOf(ARCHIVE_PROFILE_SAVE).flatMap(message => message[kind] ?? [])
    const savedTitles = () => Object.assign({}, ...sentOf(ARCHIVE_PROFILE_SAVE).map(message => message.titles ?? {}))

    const expectAlike = (fromPage, fromJson) => {
        const kept = Object.fromEntries(fromPage.map(comment => [comment.id, comment]))
        expect(Object.keys(kept).sort()).toEqual(COMMENTS.map(({ n }) => idOf(n)).sort())
        for (const comment of COMMENTS) {
            const read = commentOfJson(fromJson(comment), OWNER, SEEN)
            expect(read.kind).toBe('live')
            const page = kept[idOf(comment.n)]
            const { parent } = read.record
            expect(alike({ ...page, parent })).toEqual(alike(read.record))
            // A profile shows no parent: the JSON gives it, which the store keeps
            expect(page.parent).toBe('')
            expect(parent).toBe(comment.parent ?? POST)
            expect(savedTitles()[POST]).toBe(read.title)
            // Pictures alike only by their file
            if (comment.picture) expect(page.html).not.toBe(read.record.html)
        }
    }

    it('on new reddit, but for the time past the second, whitespace and how a picture is drawn', async () => {
        await load(
            profileFeed(
                COMMENTS.map(comment =>
                    card(comment.n, {
                        html: prettyWords(comment),
                        created: cardTime(timeOf(comment.n) + 242),
                        scoreHidden: !!comment.scoreHidden,
                    }),
                ),
            ),
        )
        const fromPage = saved('comments')
        expectAlike(fromPage, comment => jsonComment(comment, jsonWords(comment)))
        // The card's time to the millisecond, the JSON's to the second
        expect(fromPage.find(({ id }) => id === idOf(1)).created).toBe(timeOf(1) + 242)
        // The picture as kept: a link to it reading "[image]", and the JSON's own
        const picture = fromPage.find(({ id }) => id === idOf(3)).html
        const box = document.createElement('div')
        box.innerHTML = picture
        expect(box.querySelector('a').getAttribute('href')).toBe(DRAWN)
        expect(box.textContent.trim()).toBe('[image]')
        expect(box.querySelector('img')).toBeNull()
        expect(commentOfJson(jsonComment(COMMENTS[2], jsonWords(COMMENTS[2])), OWNER, SEEN).record.html).toBe(
            `<p><a href="${amp(LINKED)}">${amp(LINKED)}</a></p>`,
        )
    })

    it('on old reddit, the same once drawn but for how a picture’s link reads, and to the millisecond', async () => {
        await load(
            oldProfilePage(
                COMMENTS.map(comment =>
                    listed(idOf(comment.n), timeOf(comment.n), {
                        author: OWNER,
                        html: oldWords(comment),
                        title: 'A thread of theirs',
                        score: comment.n % 7,
                        scoreHidden: !!comment.scoreHidden,
                    }),
                ),
            ),
            { host: 'old.reddit.com' },
        )
        const fromPage = saved('comments')
        expectAlike(fromPage, comment => jsonComment(comment, jsonWords(comment)))
        for (const comment of COMMENTS.filter(({ picture }) => !picture)) {
            const page = fromPage.find(({ id }) => id === idOf(comment.n))
            const { record } = commentOfJson(jsonComment(comment, jsonWords(comment)), OWNER, SEEN)
            expect(page.created).toBe(record.created)
            // Old reddit's box ends with the JSON's line break, which the reader trims
            expect(page.html).toBe(`${record.html}\n`)
        }
    })

    // Its posts: one with text, one linking off Reddit, each card in view, as
    // the posts tab draws them, showing the whole text
    const POSTS = [
        { id: POST_A, paragraphs: ['First of the text', 'A line<br/>\nand the next'], score: 5 },
        { id: POST_B, paragraphs: [], link: 'https://example.com/an-article', score: 2 },
    ]
    const jsonPost = ({ id, paragraphs, link, score }, n) => ({
        name: id,
        id: id.slice(3),
        author: OWNER,
        subreddit: 'pics',
        created_utc: timeOf(n) / SECOND,
        score,
        edited: false,
        title: `The post ${id}`,
        url: link ?? `https://www.reddit.com/r/pics/comments/${id.slice(3)}/the_post/`,
        is_self: !link,
        selftext: paragraphs.join('\n\n'),
        selftext_html: paragraphs.length
            ? `<!-- SC_OFF --><div class="md">${paragraphs.map(words => `<p>${words}</p>`).join('\n\n')}\n</div><!-- SC_ON -->`
            : null,
        removed_by_category: null,
        banned_by: null,
        approved_by: null,
    })
    const postsAlike = (fromPage, { text }) => {
        const kept = Object.fromEntries(fromPage.map(post => [post.id, post]))
        expect(Object.keys(kept).sort()).toEqual([POST_A, POST_B])
        POSTS.forEach((post, i) => {
            const read = postOfJson(jsonPost(post, 50 + i), OWNER, SEEN)
            expect(read.kind).toBe('live')
            const { html, ...json } = read.record
            const page = kept[post.id]
            if (text) expect(alike(page)).toEqual(alike(read.record))
            else {
                // Old reddit lists a post without its text (held low 168)
                expect(page).not.toHaveProperty('html')
                expect(alike(page)).toEqual(alike(json))
            }
            if (post.link) expect(page.link).toBe(post.link)
            else expect(page).not.toHaveProperty('link')
        })
    }

    it('posts on new reddit, but for the time past the second and whitespace', async () => {
        await load(
            profileFeed(
                POSTS.map(({ id, paragraphs, link, score }, i) =>
                    postCard(id, {
                        text: paragraphs.length
                            ? paragraphs
                                  .map(words => `\n      <p>\n      ${words.replace('<br/>\n', '<br>')}\n    </p>`)
                                  .join('') + '\n    '
                            : undefined,
                        link,
                        score,
                        created: cardTime(timeOf(50 + i) + 242),
                    }),
                ),
            ),
            { path: `/user/${OWNER}/submitted/` },
        )
        postsAlike(saved('posts'), { text: true })
    })

    it('posts on old reddit, which lists them without their text', async () => {
        await load(
            oldProfilePage(
                POSTS.map(({ id, link, score }, i) =>
                    oldPost(id, { author: OWNER, title: `The post ${id}`, created: timeOf(50 + i), url: link, score }),
                ),
            ),
            { host: 'old.reddit.com', path: `/user/${OWNER}/submitted/` },
        )
        postsAlike(saved('posts'), { text: false })
    })
})
