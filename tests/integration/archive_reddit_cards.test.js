// Reddit's own removals on pages of cards ("Reddit's own removals" in
// SUBREDDIT-REMOVALS-PLAN-2026-12.md): Reddit's title over a card of a
// community's pages of posts, any sort, or of a person's profile page, any
// tab, and old reddit's admin_takedown box on a comment a profile lists. Each
// asks for its copy as a removal naming its mark, which the background weighs
// by the edit rule before anything is marked (archive-background.ts,
// archive-store.ts), and draws it in its card's place (archive-posts.ts
// MarkedCards, archive-fill.ts). The page's code is wired to the real
// background and store, on synthetic pages built from the Phase 0 saves'
// structure (../reddit-markup.js). Nothing here reads Reddit; ids, names and
// words are made up.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { parseHTML, DOMParser } from 'linkedom'
import browserMock, { __resetStorage } from '../mocks/webextension-polyfill.js'
import { res } from '../mocks/responses.js'
import {
    isoSecond,
    listed,
    oldPost,
    oldPostsPage,
    oldProfilePage,
    postElement,
    postsBatch,
    postsFeed,
    profileFeed,
    profilePost,
} from '../reddit-markup.js'
import { ARCHIVE_SETTINGS_KEY } from '../../src/src/storage'
import {
    ARCHIVE_POSTS_CHECK,
    ARCHIVE_POSTS_GAPS,
    ARCHIVE_POSTS_SHOW,
    ARCHIVE_PROFILE_CHECK,
    ARCHIVE_PROFILE_GAPS,
    ARCHIVE_PROFILE_SHOW,
    EDITED_UNTIMED,
    EDIT_UNSHOWN,
    NOT_EDITED,
    SEND_EVERY_MS,
} from '../../src/src/archive-messages'
import { handleArchiveMessage, _resetArchiveBackground } from '../../src/src/archive-background'
import { _resetArchiveCheck, _checkPace } from '../../src/src/archive-check'
import { _wwwRouteTiming } from '../../src/src/www-fetcher'
import {
    archiveUsage,
    closeArchiveStore,
    keepComments,
    keepPosts,
    markWatched,
    showCopies,
    showPost,
} from '../../src/src/archive-store'
import { cardRedditMark } from '../../src/src/archive-posts'

const { startArchive, _resetArchivePage } = await import('../../src/src/archive-page')

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const NOW = Date.UTC(2026, 11, 6, 12)
const STAND_IN = '[ Removed by Reddit ]'
const LONG_STAND_IN = '[ Removed by Reddit on account of violating the content policy. ]'
const OWNER = 'someone'
// Posts of r/pics, each read an hour before NOW, posted an hour before that
const idOf = n => `t3_q${n.toString(36).padStart(4, '0')}`
const commentIdOf = n => `t1_q${n.toString(36).padStart(4, '0')}`
const titleOf = n => `Question ${n} about the Romans`
const wordsOf = n => `Words of post ${n}`
const READ_AT = NOW - HOUR
const CREATED = NOW - 2 * HOUR
const THREAD = idOf(900)
// When a page's ask reached the background: within its load
const asked = () => ({
    asymmetricMatch: at => typeof at === 'number' && at >= NOW && at < NOW + MINUTE,
    toString: () => 'a time within the load',
    toAsymmetricMatcher: () => 'a time within the load',
})

const freshStore = async () => {
    closeArchiveStore()
    await new Promise(resolve => {
        const r = indexedDB.deleteDatabase('personal-archive')
        r.onsuccess = r.onerror = r.onblocked = resolve
    })
}
const stored = async name => {
    const db = await new Promise((resolve, reject) => {
        const r = indexedDB.open('personal-archive')
        r.onsuccess = () => resolve(r.result)
        r.onerror = () => reject(r.error)
    })
    try {
        if (!db.objectStoreNames.contains(name)) return {}
        const all = await new Promise(resolve => {
            const r = db.transaction(name).objectStore(name).getAll()
            r.onsuccess = () => resolve(r.result)
        })
        return Object.fromEntries(all.map(item => [item.id, item]))
    } finally {
        db.close()
    }
}
const posts = () => stored('posts')
const comments = () => stored('comments')

// A post read live on its thread page an hour ago, its text kept, or kept
// first by a read while watching its author ('watch')
const keepPost = (n, changes = {}, from = 'thread') =>
    keepPosts(
        [
            {
                id: idOf(n),
                subreddit: 'pics',
                author: 'poster',
                created: CREATED,
                title: titleOf(n),
                html: `<p>${wordsOf(n)}</p>`,
                seen: READ_AT,
                ...changes,
            },
        ],
        from,
    )
// The person's comment on a thread, read there an hour ago
const keepComment = (n, changes = {}) =>
    keepComments(
        [
            {
                id: commentIdOf(n),
                post: THREAD,
                parent: THREAD,
                subreddit: 'pics',
                author: OWNER,
                created: CREATED,
                html: `<p>Words of comment ${n}</p>`,
                seen: READ_AT,
                ...changes,
            },
        ],
        new Map([[THREAD, 'A thread of theirs']]),
        'thread',
    )

// New reddit's card and old reddit's thing of post n, under Reddit's title
// where marked
const card = (n, { marked = false, ...options } = {}) =>
    postElement(idOf(n), {
        card: true,
        author: 'poster',
        subreddit: 'pics',
        postTitle: marked ? STAND_IN : titleOf(n),
        created: new Date(CREATED).toISOString(),
        ...(!marked && { text: `<p>${wordsOf(n)}</p>` }),
        ...options,
    })
const thing = (n, { marked = false, ...options } = {}) =>
    oldPost(idOf(n), {
        author: 'poster',
        subreddit: 'pics',
        title: marked ? STAND_IN : titleOf(n),
        created: CREATED,
        url: `/r/pics/comments/${idOf(n).slice(3)}/a_title/`,
        ...options,
    })

// --- The page, with the background ---

let document, window, sent, told, tabListeners, roots, here, realAttach, proto, held
const fromTab = (url, id = 5) => ({
    tab: { id, url, incognito: false, cookieStoreId: 'firefox-default' },
    frameId: 0,
    url,
})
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
// A page load in tab 5, read at the clock's time, as a new document. An ask
// held.matches waits for held.until before the background has it.
const load = async (body, { host = 'www.reddit.com', path = '/r/pics/hot/', search = '' } = {}) => {
    _resetArchivePage()
    here = `https://${host}${path}${search}`
    Object.defineProperty(performance, 'timeOrigin', { value: Date.now(), configurable: true })
    tabListeners = []
    browserMock.runtime.sendMessage = async message => {
        sent.push(structuredClone(message))
        if (held?.matches(message)) await held.until
        return structuredClone(await handleArchiveMessage(structuredClone(message), fromTab(here)))
    }
    browserMock.runtime.onMessage = { addListener: listener => tabListeners.push(listener) }
    const newReddit = host !== 'old.reddit.com'
    ;({ document, window } = parseHTML(
        newReddit
            ? `<!doctype html><html device="desktop"><body><shreddit-app><main>${body}</main></shreddit-app></body></html>`
            : `<!doctype html><html><body>${body}</body></html>`,
        { location: { pathname: path, search, origin: `https://${host}`, hostname: host, href: here } },
    ))
    for (const [name, value] of Object.entries({
        window,
        document,
        MutationObserver: window.MutationObserver,
        Node: window.Node,
        DOMParser,
    })) {
        vi.stubGlobal(name, value)
    }
    await startArchive(newReddit)
    await run(SEND_EVERY_MS + 500)
}
const sentOf = action => sent.filter(m => m.action === action)
const tell = async message => {
    tabListeners.forEach(listener => listener(structuredClone(message)))
    await flush()
}

const rootOf = host => roots.get(host)
// The copies placed after cards, each by the post its title names
const placed = () =>
    [...document.querySelectorAll('.rev-inserted-comment')].map(at => {
        const host = at.querySelector(':scope > .rev-kept-copy')
        const root = rootOf(host)
        const n = ((root?.querySelector('.copy')?.textContent || '').match(/Question (\d+) about/) || [])[1]
        return { at, host, root, id: n && idOf(Number(n)) }
    })
const placedOf = n => placed().find(copy => copy.id === idOf(n))
const labelOf = copy => copy?.root?.querySelector('.label')?.textContent
const textOf = copy => copy?.root?.querySelector('.body')?.textContent || ''
// What a list shows, in order: each card by its post's id, each copy as "copy" and its id
const order = list => {
    const shown = []
    const walk = parent => {
        for (const child of parent.children) {
            if (child.localName === 'article') shown.push(child.querySelector('shreddit-post')?.getAttribute('id'))
            else if (child.localName === 'faceplate-batch') walk(child)
            else if (child.classList.contains('thing')) shown.push(child.getAttribute('data-fullname'))
            else if (child.classList.contains('rev-inserted-comment')) {
                shown.push(`copy ${placed().find(copy => copy.at === child)?.id}`)
            }
        }
    }
    walk(list)
    return shown
}
const feedOrder = () => order(document.querySelector('shreddit-feed'))
// A batch Reddit's script adds to the feed as the person scrolls
const addBatch = async cards => {
    const box = document.createElement('div')
    box.innerHTML = postsBatch(cards)
    document.querySelector('shreddit-feed').append(...box.childNodes)
    await run(2 * SECOND)
}

const settingsOf = (changes = {}) => ({ on: true, days: 30, resetAt: 0, ...changes })
const setUp = async (settings = settingsOf()) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: NOW })
    __resetStorage({}, { last_logged_in_user: 'me', [ARCHIVE_SETTINGS_KEY]: settings })
    delete browserMock.storage.session
    _resetArchiveBackground()
    _resetArchiveCheck()
    _checkPace.gapMs = 0
    _wwwRouteTiming.switchDelayMs = 0
    await freshStore()
    sent = []
    told = []
    held = undefined
    roots = new Map()
    globalThis.fetch = vi.fn(async () => {
        throw new Error('nothing here reads Reddit')
    })
    proto = parseHTML('<html></html>').window.HTMLElement.prototype
    realAttach = proto.attachShadow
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
}
const tearDown = () => {
    _resetArchivePage()
    proto.attachShadow = realAttach
    delete performance.timeOrigin
    delete browserMock.tabs.sendMessage
    _checkPace.gapMs = 3000
    closeArchiveStore()
    vi.unstubAllGlobals()
    vi.useRealTimers()
}

describe('what a card shows of Reddit’s own removal (cardRedditMark)', () => {
    // A live card's text is read as a page keeps it
    beforeEach(() => vi.stubGlobal('DOMParser', DOMParser))
    afterEach(() => vi.unstubAllGlobals())
    const read = (html, isNewReddit) => {
        const { document: doc } = parseHTML(`<!doctype html><html><body>${html}</body></html>`)
        return cardRedditMark(isNewReddit, doc.querySelector(isNewReddit ? 'shreddit-post' : '.thing'), 'me')
    }

    it.each([
        ['new reddit’s, which shows no edit', card(1, { marked: true }), true, EDIT_UNSHOWN],
        [
            'new reddit’s, in Reddit’s long form',
            card(1, { marked: true, postTitle: LONG_STAND_IN }),
            true,
            EDIT_UNSHOWN,
        ],
        ['old reddit’s, not edited', thing(1, { marked: true }), false, NOT_EDITED],
        [
            'old reddit’s, edited at the time its tagline gives',
            thing(1, { marked: true, edited: '2026-12-06T10:00:00+00:00' }),
            false,
            Date.UTC(2026, 11, 6, 10),
        ],
        ['old reddit’s, edited at no time given', thing(1, { marked: true, edited: true }), false, EDITED_UNTIMED],
    ])('reads Reddit’s title over a card of a real author, %s', (_, html, isNewReddit, edited) => {
        expect(read(html, isNewReddit)).toEqual({
            id: idOf(1),
            subreddit: 'pics',
            author: 'poster',
            mark: { edited, title: true },
        })
    })

    it.each([
        ['a live card', card(1), true],
        ['the moderators’ title', card(1, { marked: true, postTitle: '[ Removed by moderator ]' }), true],
        ['Reddit’s title, its author gone', card(1, { marked: true, authorDeleted: true, author: '[deleted]' }), true],
        ['Reddit’s title over the reader’s own', card(1, { marked: true, author: 'me' }), true],
        [
            'Reddit’s title with K2’s mark',
            card(1, { marked: true, attributes: 'moderation-verdict="MOD_REMOVED"' }),
            true,
        ],
        ['old reddit’s live thing', thing(1), false],
        ['old reddit’s, its author gone', thing(1, { marked: true, author: '' }), false],
        ['old reddit’s, promoted', thing(1, { marked: true, promoted: true }), false],
        ['old reddit’s with K2’s mark', thing(1, { marked: true }).replace(' link self', ' link self spam'), false],
        [
            'old reddit’s box alone, which no card opens',
            thing(1, { takedown: true, boxText: '<p>[removed]</p>' }),
            false,
        ],
    ])('reads nothing of %s', (_, html, isNewReddit) => {
        expect(read(html, isNewReddit)).toBeUndefined()
    })
})

describe('a community’s pages of posts under Reddit’s title', () => {
    beforeEach(() => setUp())
    afterEach(tearDown)

    // On its new posts, ids rising with time as Reddit's do: post n posted 10 - n hours before NOW
    const postedAt = n => NOW - (10 - n) * HOUR
    const posted = n => ({ created: new Date(postedAt(n)).toISOString() })

    it('asks for a kept post’s copy naming Reddit’s mark, and draws it red right after its card, its text kept for a copy not marked watched', async () => {
        await keepPost(2)
        await load(postsFeed([card(1), card(2, { marked: true }), card(3)]))
        expect(sentOf(ARCHIVE_POSTS_SHOW)).toEqual([
            {
                action: ARCHIVE_POSTS_SHOW,
                community: 'pics',
                ids: [idOf(2)],
                reddit: { [idOf(2)]: { edited: EDIT_UNSHOWN, title: true } },
            },
        ])
        expect(feedOrder()).toEqual([idOf(1), idOf(2), `copy ${idOf(2)}`, idOf(3)])
        const copy = placedOf(2)
        expect(labelOf(copy)).toBe('Removed by Reddit')
        expect(textOf(copy)).toContain(wordsOf(2))
        expect(copy.root.querySelector('.fold')).not.toBeNull()
        expect((await posts())[idOf(2)]).toMatchObject({
            removedAt: asked(),
            how: 'thread',
            byReddit: true,
            html: `<p>${wordsOf(2)}</p>`,
            readAt: READ_AT,
        })
        expect(told).toEqual([])
        // The live cards around it are kept as ever
        expect(Object.keys(await posts()).sort()).toEqual([idOf(1), idOf(2), idOf(3)].sort())
    })

    it('deletes a watched copy’s text, as new reddit’s card shows no edit, and draws its title alone, telling Reddit’s tabs', async () => {
        await keepPost(2)
        await markWatched('poster')
        await load(postsFeed([card(1), card(2, { marked: true })]))
        const copy = placedOf(2)
        expect(labelOf(copy)).toBe('Removed by Reddit')
        expect(copy.root.querySelector('.copy').textContent).toContain(titleOf(2))
        expect(textOf(copy)).toBe('')
        expect(copy.root.querySelector('.fold')).toBeNull()
        const kept = await posts()
        expect(kept[idOf(2)]).toMatchObject({ removedAt: asked(), byReddit: true, html: '' })
        expect(told).toEqual([{ action: 'archive-text-gone', ids: [idOf(2)] }])
        // The store's totals follow its smaller size
        expect(await archiveUsage()).toEqual({
            comments: 0,
            posts: 2,
            bytes: kept[idOf(1)].bytes + kept[idOf(2)].bytes,
        })
    })

    it('marks a copy kept only while watching, never read, and draws it red', async () => {
        await keepPost(2, {}, 'watch')
        await markWatched('poster')
        expect((await posts())[idOf(2)]).toMatchObject({ profileOnly: 'watch', watched: true })
        await load(postsFeed([card(1), card(2, { marked: true })]), { path: '/r/pics/top/' })
        expect(labelOf(placedOf(2))).toBe('Removed by Reddit')
        expect((await posts())[idOf(2)]).toMatchObject({ removedAt: asked(), how: 'thread', byReddit: true, html: '' })
    })

    it('keeps a known removal’s text, its time and how, taking Reddit’s label', async () => {
        await keepPost(2)
        await showPost(idOf(2), true, NOW - 30 * MINUTE)
        await markWatched('poster')
        await load(postsFeed([card(2, { marked: true }), card(3)]), { path: '/r/pics/' })
        expect((await posts())[idOf(2)]).toMatchObject({
            removedAt: NOW - 30 * MINUTE,
            how: 'thread',
            byReddit: true,
            html: `<p>${wordsOf(2)}</p>`,
        })
        expect(labelOf(placedOf(2))).toBe('Removed by Reddit')
        expect(textOf(placedOf(2))).toContain(wordsOf(2))
        expect(told).toEqual([])
    })

    it.each([
        ['after its copy was read, deleting its text', isoSecond(READ_AT + 10 * MINUTE), ''],
        ['at a time not given, deleting its text', true, ''],
        ['before its copy was read, keeping its text', isoSecond(READ_AT - 10 * MINUTE), `<p>${wordsOf(2)}</p>`],
        ['never, keeping its text', undefined, `<p>${wordsOf(2)}</p>`],
    ])('on old reddit weighs the edit its tagline shows, edited %s', async (_, edited, html) => {
        await keepPost(2)
        await load(oldPostsPage([thing(1), thing(2, { marked: true, edited }), thing(3)]), {
            host: 'old.reddit.com',
            path: '/r/pics/top/',
        })
        expect(sentOf(ARCHIVE_POSTS_SHOW).map(m => m.reddit)).toEqual([
            {
                [idOf(2)]: {
                    edited: edited === undefined ? NOT_EDITED : edited === true ? EDITED_UNTIMED : Date.parse(edited),
                    title: true,
                },
            },
        ])
        expect((await posts())[idOf(2)]).toMatchObject({ removedAt: asked(), byReddit: true, html })
        // After its thing and the clearleft its row ends with, before the next
        expect(order(document.querySelector('#siteTable'))).toEqual([idOf(1), idOf(2), `copy ${idOf(2)}`, idOf(3)])
        expect(placedOf(2).at.previousElementSibling.classList.contains('clearleft')).toBe(true)
        expect(labelOf(placedOf(2))).toBe('Removed by Reddit')
        expect(textOf(placedOf(2))).toBe(html ? wordsOf(2) : '')
        expect(told).toEqual(html ? [] : [{ action: 'archive-text-gone', ids: [idOf(2)] }])
    })

    it('draws and marks nothing for a card with no copy kept, and asks nothing for one of another community', async () => {
        await keepPost(3, { subreddit: 'news' })
        await load(postsFeed([card(2, { marked: true }), card(3, { marked: true, subreddit: 'news' })]))
        expect(sentOf(ARCHIVE_POSTS_SHOW).map(m => m.ids)).toEqual([[idOf(2)]])
        expect(placed()).toEqual([])
        expect(Object.keys(await posts())).toEqual([idOf(3)])
        expect((await posts())[idOf(3)].removedAt).toBeUndefined()
    })

    it('asks for a card Reddit adds as the person scrolls', async () => {
        await keepPost(4)
        await load(postsFeed([card(1)]))
        await addBatch([card(3), card(4, { marked: true })])
        expect(sentOf(ARCHIVE_POSTS_SHOW).map(m => m.ids)).toEqual([[idOf(4)]])
        expect(feedOrder()).toEqual([idOf(1), idOf(3), idOf(4), `copy ${idOf(4)}`])
    })

    it('on its new posts, counts the card as listed: no grey copy and no check, its copy after it', async () => {
        await keepPost(2, { created: postedAt(2) })
        // Judged before its copy is asked for, which would mark it seen now
        let release
        held = { matches: message => !!message.reddit, until: new Promise(resolve => (release = resolve)) }
        await load(postsFeed([card(3, posted(3)), card(2, { marked: true, ...posted(2) }), card(1, posted(1))]), {
            path: '/r/pics/new/',
        })
        expect(sentOf(ARCHIVE_POSTS_GAPS).map(m => m.listed.map(post => post.id))).toEqual([[3, 2, 1].map(idOf)])
        release()
        await run(5 * SECOND)
        expect(feedOrder()).toEqual([idOf(3), idOf(2), `copy ${idOf(2)}`, idOf(1)])
        expect(sentOf(ARCHIVE_POSTS_CHECK)).toEqual([])
        expect([...roots.keys()].some(host => host.className === 'rev-archive-note' && host.isConnected)).toBe(false)
    })

    it('draws no second copy of a post whose copy shows already, as one its new posts left out', async () => {
        await keepPost(2, { created: postedAt(2) })
        await load(postsFeed([4, 3, 1].map(n => card(n, posted(n)))), { path: '/r/pics/new/' })
        expect(placed().map(copy => copy.id)).toEqual([idOf(2)])
        await addBatch([card(2, { marked: true, ...posted(2) }), card(0, posted(0))])
        // Its copy asked for as Reddit's removal, after the judge's ask for its copy as a gap
        expect(sentOf(ARCHIVE_POSTS_SHOW).map(m => [m.ids, !!m.reddit])).toEqual([
            [[idOf(2)], false],
            [[idOf(2)], true],
        ])
        expect(placed().map(copy => copy.id)).toEqual([idOf(2)])
    })

    it('draws a card’s copy where the judge’s copy of the post went, its check finding it live', async () => {
        globalThis.fetch = vi.fn(async () =>
            res(200, postElement(idOf(2), { author: 'poster', postTitle: titleOf(2) }), 'text/html; charset=utf-8'),
        )
        await keepPost(2, { created: postedAt(2) })
        await load(postsFeed([4, 3, 1].map(n => card(n, posted(n)))), { path: '/r/pics/new/' })
        await run(5 * SECOND)
        expect(sentOf(ARCHIVE_POSTS_CHECK)).toHaveLength(1)
        expect(placed()).toEqual([])
        await addBatch([card(2, { marked: true, ...posted(2) }), card(0, posted(0))])
        expect(labelOf(placedOf(2))).toBe('Removed by Reddit')
    })

    it('draws a card’s copy where Reddit took the judge’s copy of the post away with its feed', async () => {
        await keepPost(2, { created: postedAt(2) })
        await load(postsFeed([4, 3, 1].map(n => card(n, posted(n)))), { path: '/r/pics/new/' })
        expect(placed().map(copy => copy.id)).toEqual([idOf(2)])
        // Reddit draws its feed again, the address unchanged, listing the post under its title
        const box = document.createElement('div')
        box.innerHTML = postsFeed([
            card(4, posted(4)),
            card(3, posted(3)),
            card(2, { marked: true, ...posted(2) }),
            card(1, posted(1)),
        ])
        document.querySelector('shreddit-feed').replaceWith(...box.childNodes)
        await run(2 * SECOND)
        expect(feedOrder()).toEqual([idOf(4), idOf(3), idOf(2), `copy ${idOf(2)}`, idOf(1)])
        expect(labelOf(placedOf(2))).toBe('Removed by Reddit')
    })

    it('asks again for a card, and draws its copy again, once Reddit draws its feed again', async () => {
        await keepPost(2)
        await load(postsFeed([card(1), card(2, { marked: true }), card(3)]))
        expect(feedOrder()).toEqual([idOf(1), idOf(2), `copy ${idOf(2)}`, idOf(3)])
        // The address unchanged, the same cards in a feed of its own
        const box = document.createElement('div')
        box.innerHTML = postsFeed([card(1), card(2, { marked: true }), card(3)])
        document.querySelector('shreddit-feed').replaceWith(...box.childNodes)
        await run(2 * SECOND)
        expect(sentOf(ARCHIVE_POSTS_SHOW)).toHaveLength(2)
        expect(feedOrder()).toEqual([idOf(1), idOf(2), `copy ${idOf(2)}`, idOf(3)])
        expect(labelOf(placedOf(2))).toBe('Removed by Reddit')
    })

    it('asks again for a card gone when its answer came, once Reddit draws it again', async () => {
        await keepPost(2)
        let release
        held = { matches: message => !!message.reddit, until: new Promise(resolve => (release = resolve)) }
        await load(postsFeed([card(1), card(2, { marked: true })]))
        const feed = document.querySelector('shreddit-feed')
        document
            .querySelector(`shreddit-post[id="${idOf(2)}"]`)
            .closest('article')
            .remove()
        release()
        await run(SECOND)
        expect(placed()).toEqual([])
        held = undefined
        const box = document.createElement('div')
        box.innerHTML = `<article>${card(2, { marked: true })}</article>`
        feed.append(...box.childNodes)
        await run(2 * SECOND)
        expect(sentOf(ARCHIVE_POSTS_SHOW)).toHaveLength(2)
        expect(feedOrder()).toEqual([idOf(1), idOf(2), `copy ${idOf(2)}`])
    })

    it('asks once for a card Reddit draws again', async () => {
        await keepPost(2)
        await load(postsFeed([card(1), card(2, { marked: true })]))
        expect(placed().map(copy => copy.id)).toEqual([idOf(2)])
        const box = document.createElement('div')
        box.innerHTML = `<article>${card(2, { marked: true })}</article>`
        document
            .querySelector(`shreddit-post[id="${idOf(2)}"]`)
            .closest('article')
            .replaceWith(...box.childNodes)
        await run(2 * SECOND)
        expect(sentOf(ARCHIVE_POSTS_SHOW)).toHaveLength(1)
        expect(placed().map(copy => copy.id)).toEqual([idOf(2)])
    })

    it('asks for 50 cards at a time: the first read at once, the rest as they wait', async () => {
        const ns = Array.from({ length: 52 }, (_, i) => 100 + i)
        await load(postsFeed(ns.map(n => card(n, { marked: true }))))
        expect(sentOf(ARCHIVE_POSTS_SHOW).map(m => m.ids)).toEqual([
            [idOf(100)],
            ns.slice(1, 51).map(idOf),
            [idOf(151)],
        ])
    })

    it('asks again in a minute for what the background put off, past the tab’s asks a minute', async () => {
        await keepPost(2)
        const url = 'https://www.reddit.com/r/pics/hot/'
        const marks = ids => Object.fromEntries(ids.map(id => [id, { edited: EDIT_UNSHOWN, title: true }]))
        const spent = Array.from({ length: 60 }, (_, i) => idOf(500 + i))
        for (const ids of [spent.slice(0, 50), spent.slice(50)]) {
            expect(
                await handleArchiveMessage(
                    { action: ARCHIVE_POSTS_SHOW, community: 'pics', ids, reddit: marks(ids) },
                    fromTab(url),
                ),
            ).toEqual({ ok: true, copies: [], later: [] })
        }
        await load(postsFeed([card(2, { marked: true })]))
        expect(sentOf(ARCHIVE_POSTS_SHOW)).toHaveLength(1)
        expect(placed()).toEqual([])
        expect((await posts())[idOf(2)].removedAt).toBeUndefined()
        await run(50 * SECOND)
        expect(sentOf(ARCHIVE_POSTS_SHOW)).toHaveLength(1)
        await run(11 * SECOND)
        expect(sentOf(ARCHIVE_POSTS_SHOW)).toHaveLength(2)
        expect(labelOf(placedOf(2))).toBe('Removed by Reddit')
    })

    it.each([
        ['under its own title again', el => el.setAttribute('post-title', titleOf(2))],
        ['gone from the page', el => el.closest('article').remove()],
    ])('draws nothing for a card %s when the answer comes', async (_, change) => {
        await keepPost(2)
        let release
        held = { matches: message => !!message.reddit, until: new Promise(resolve => (release = resolve)) }
        await load(postsFeed([card(1), card(2, { marked: true })]))
        expect(sentOf(ARCHIVE_POSTS_SHOW)).toHaveLength(1)
        change(document.querySelector(`shreddit-post[id="${idOf(2)}"]`))
        release()
        await run(SECOND)
        expect(placed()).toEqual([])
        // The background still marked it, as the card showed when it asked
        expect((await posts())[idOf(2)]).toMatchObject({ byReddit: true })
    })

    it('loses its text when another tab’s check deletes it, and comes down when the copy is dropped or the page is left', async () => {
        await keepPost(2)
        await keepPost(4)
        await load(postsFeed([card(2, { marked: true }), card(4, { marked: true })]))
        expect(placed().map(copy => copy.id)).toEqual([idOf(2), idOf(4)])
        await tell({ action: 'archive-text-gone', ids: [idOf(2)] })
        expect(textOf(placedOf(2))).toBe('')
        expect(labelOf(placedOf(2))).toBe('Removed by Reddit')
        expect(textOf(placedOf(4))).toContain(wordsOf(4))
        await tell({ action: 'archive-dropped', ids: [idOf(2)] })
        expect(placed().map(copy => copy.id)).toEqual([idOf(4)])
        // New reddit's move within the document to another of its pages, the cards still there
        window.location.pathname = '/r/pics/top/'
        here = 'https://www.reddit.com/r/pics/top/'
        await startArchive(true)
        await run(SECOND)
        expect(placed()).toEqual([])
    })
})

describe('a person’s profile page under Reddit’s own mark', () => {
    beforeEach(() => setUp(settingsOf({ profiles: true })))
    afterEach(tearDown)

    const postOf = (n, options = {}) =>
        profilePost(idOf(n), {
            author: OWNER,
            postTitle: titleOf(n),
            created: new Date(CREATED).toISOString(),
            text: `<p>${wordsOf(n)}</p>`,
            ...options,
        })
    const markedPostOf = (n, options = {}) => postOf(n, { postTitle: STAND_IN, text: undefined, ...options })

    it('asks for a post of theirs under Reddit’s title, drawing its copy red after the card, and nothing for another’s', async () => {
        await keepPost(2, { author: OWNER })
        await keepPost(3, { author: 'other' })
        await load(profileFeed([postOf(1), markedPostOf(2), markedPostOf(3, { author: 'other' })]), {
            path: `/user/${OWNER}/`,
        })
        expect(sentOf(ARCHIVE_PROFILE_SHOW)).toEqual([
            {
                action: ARCHIVE_PROFILE_SHOW,
                owner: OWNER,
                kind: 'posts',
                ids: [idOf(2)],
                reddit: { [idOf(2)]: { edited: EDIT_UNSHOWN, title: true } },
            },
        ])
        expect(feedOrder()).toEqual([idOf(1), idOf(2), `copy ${idOf(2)}`, idOf(3)])
        expect(labelOf(placedOf(2))).toBe('Removed by Reddit')
        expect(textOf(placedOf(2))).toContain(wordsOf(2))
        expect((await posts())[idOf(2)]).toMatchObject({ removedAt: asked(), how: 'thread', byReddit: true })
        expect((await posts())[idOf(3)].removedAt).toBeUndefined()
    })

    it('marks a copy kept only while watching on another tab and sort, its text gone as new reddit’s card shows no edit', async () => {
        await keepPost(2, { author: OWNER }, 'watch')
        await markWatched(OWNER)
        await load(profileFeed([markedPostOf(2)]), { path: `/user/${OWNER}/submitted/`, search: '?sort=top' })
        expect(labelOf(placedOf(2))).toBe('Removed by Reddit')
        expect((await posts())[idOf(2)]).toMatchObject({
            profileOnly: 'watch',
            removedAt: asked(),
            byReddit: true,
            html: '',
        })
        expect(told).toEqual([{ action: 'archive-text-gone', ids: [idOf(2)] }])
    })

    it('on old reddit asks for a post of theirs on its posts tab with the edit its tagline shows', async () => {
        await keepPost(2, { author: OWNER })
        const edited = READ_AT + 10 * MINUTE
        await load(oldProfilePage([thing(2, { marked: true, author: OWNER, edited: isoSecond(edited) })]), {
            host: 'old.reddit.com',
            path: `/user/${OWNER}/submitted/`,
        })
        expect(sentOf(ARCHIVE_PROFILE_SHOW)).toEqual([
            {
                action: ARCHIVE_PROFILE_SHOW,
                owner: OWNER,
                kind: 'posts',
                ids: [idOf(2)],
                reddit: { [idOf(2)]: { edited, title: true } },
            },
        ])
        expect(order(document.querySelector('#siteTable'))).toEqual([idOf(2), `copy ${idOf(2)}`])
        expect(labelOf(placedOf(2))).toBe('Removed by Reddit')
        expect((await posts())[idOf(2)]).toMatchObject({
            removedAt: asked(),
            byReddit: true,
            html: '',
            readAt: READ_AT,
        })
        expect(told).toEqual([{ action: 'archive-text-gone', ids: [idOf(2)] }])
    })

    it('takes its copies down when the page is left', async () => {
        await keepPost(2, { author: OWNER })
        await load(profileFeed([markedPostOf(2)]), { path: `/user/${OWNER}/` })
        expect(placed().map(copy => copy.id)).toEqual([idOf(2)])
        // New reddit's move within the document to another of its tabs, the cards still there
        window.location.pathname = `/user/${OWNER}/submitted/`
        here = `https://www.reddit.com/user/${OWNER}/submitted/`
        await startArchive(true)
        await run(SECOND)
        expect(placed()).toEqual([])
    })

    // Old reddit's comment of theirs in Reddit's admin_takedown box, and a live one
    const takedown = (n, options = {}) =>
        listed(commentIdOf(n), CREATED, {
            author: OWNER,
            kind: 'reddit',
            post: THREAD,
            title: 'A thread of theirs',
            ...options,
        })
    const live = (n, created) =>
        listed(commentIdOf(n), created, {
            author: OWNER,
            post: THREAD,
            title: 'A thread of theirs',
            text: `Comment ${n}`,
        })
    const filledOf = n => document.querySelector(`#thing_${commentIdOf(n)} > .entry > .rev-kept-copy`)

    it('fills old reddit’s comment in Reddit’s box with its copy red, marking it Reddit’s removal, judged as listed', async () => {
        await keepComment(2)
        // Judged before its copy is asked for, which would mark it seen now
        let release
        held = { matches: message => !!message.reddit, until: new Promise(resolve => (release = resolve)) }
        await load(
            oldProfilePage([live(3, CREATED + MINUTE), takedown(2), live(1, CREATED - MINUTE)], { rendered: NOW }),
            { host: 'old.reddit.com', path: `/user/${OWNER}/comments/` },
        )
        expect(sentOf(ARCHIVE_PROFILE_GAPS).map(m => m.listed.map(comment => comment.id))).toEqual([
            [3, 2, 1].map(commentIdOf),
        ])
        release()
        await run(SECOND)
        expect(sentOf(ARCHIVE_PROFILE_SHOW)).toEqual([
            {
                action: ARCHIVE_PROFILE_SHOW,
                owner: OWNER,
                kind: 'comments',
                ids: [commentIdOf(2)],
                reddit: { [commentIdOf(2)]: NOT_EDITED },
            },
        ])
        const host = filledOf(2)
        expect(rootOf(host)?.querySelector('.label')?.textContent).toBe('Removed by Reddit')
        expect(rootOf(host)?.querySelector('.copy')?.textContent).toContain('Words of comment 2')
        expect(document.querySelector(`#thing_${commentIdOf(2)} .tagline`).getAttribute('data-rev-hidden')).toBe(
            commentIdOf(2),
        )
        expect((await comments())[commentIdOf(2)]).toMatchObject({
            removedAt: asked(),
            how: 'thread',
            byReddit: true,
            html: '<p>Words of comment 2</p>',
        })
        // Listed, so never a gap beside it: no grey copy and no check
        expect(document.querySelectorAll('.rev-inserted-comment')).toHaveLength(0)
        expect(sentOf(ARCHIVE_PROFILE_CHECK)).toEqual([])
        expect(Object.keys(await comments()).sort()).toEqual([1, 2, 3].map(commentIdOf))
    })

    it.each([
        ['drops a copy edited since it was read, as its author’s erasure', {}],
        ['keeps a known removal edited since as it was', { known: true }],
        ['drops a watched person’s known removal edited since, their erasure winning', { known: true, watched: true }],
    ])('%s', async (_, { known = false, watched = false }) => {
        await keepComment(2)
        if (known) {
            await showCopies(THREAD, [commentIdOf(2)], NOW - 30 * MINUTE, 'thread', new Map([[commentIdOf(2), false]]))
        }
        if (watched) await markWatched(OWNER)
        await load(oldProfilePage([takedown(2, { edited: isoSecond(READ_AT + 10 * MINUTE) })]), {
            host: 'old.reddit.com',
            path: `/user/${OWNER}/`,
        })
        expect(sentOf(ARCHIVE_PROFILE_SHOW).map(m => m.reddit)).toEqual([{ [commentIdOf(2)]: READ_AT + 10 * MINUTE }])
        const kept = (await comments())[commentIdOf(2)]
        if (known && !watched) {
            expect(kept).toMatchObject({ removedAt: NOW - 30 * MINUTE, how: 'thread' })
            expect(kept.byReddit).toBeUndefined()
            expect(rootOf(filledOf(2))?.querySelector('.label')?.textContent).toBe('Removed by moderators')
            expect(told).toEqual([])
        } else {
            expect(kept).toBeUndefined()
            expect(told).toEqual([{ action: 'archive-dropped', ids: [commentIdOf(2)] }])
            expect(filledOf(2)).toBeNull()
        }
    })

    it('fills nothing in a comment no longer in Reddit’s box when the answer comes', async () => {
        await keepComment(2)
        let release
        held = { matches: message => !!message.reddit, until: new Promise(resolve => (release = resolve)) }
        await load(oldProfilePage([takedown(2)]), { host: 'old.reddit.com', path: `/user/${OWNER}/comments/` })
        expect(sentOf(ARCHIVE_PROFILE_SHOW)).toHaveLength(1)
        document.querySelector(`#thing_${commentIdOf(2)} .usertext-body`).classList.remove('admin_takedown')
        release()
        await run(SECOND)
        expect(filledOf(2)).toBeNull()
    })

    it('asks nothing for Reddit’s box with no author shown, another person’s, or one K2’s mark shows removed', async () => {
        await keepComment(2)
        await load(
            oldProfilePage([
                takedown(2, { author: '' }),
                takedown(3, { author: 'other' }),
                takedown(4, { spam: true }),
            ]),
            { host: 'old.reddit.com', path: `/user/${OWNER}/comments/` },
        )
        expect(sentOf(ARCHIVE_PROFILE_SHOW)).toEqual([])
    })
})

describe('the background’s answer to Reddit’s own marks on a page of cards', () => {
    beforeEach(() => setUp(settingsOf({ profiles: true })))
    afterEach(tearDown)

    const POSTS_PAGE = 'https://www.reddit.com/r/pics/hot/'
    const PROFILE = `https://www.reddit.com/user/${OWNER}/`
    const MARK = { edited: EDIT_UNSHOWN, title: true }
    const postsAsk = (changes = {}) => ({
        action: ARCHIVE_POSTS_SHOW,
        community: 'pics',
        ids: [idOf(2)],
        reddit: { [idOf(2)]: MARK },
        ...changes,
    })
    const profileAsk = (changes = {}) => ({
        action: ARCHIVE_PROFILE_SHOW,
        owner: OWNER,
        kind: 'comments',
        ids: [commentIdOf(2)],
        reddit: { [commentIdOf(2)]: NOT_EDITED },
        ...changes,
    })
    const answer = (request, url) => handleArchiveMessage(request, fromTab(url))
    const untitled = { [idOf(2)]: { edited: NOT_EDITED, title: false } }

    it.each([
        ['old reddit’s box alone, which no card shows', postsAsk({ reddit: untitled }), POSTS_PAGE],
        [
            'no edit shown, without the title',
            postsAsk({ reddit: { [idOf(2)]: { edited: EDIT_UNSHOWN, title: false } } }),
            POSTS_PAGE,
        ],
        ['an edit not a time', postsAsk({ reddit: { [idOf(2)]: { edited: 'yes', title: true } } }), POSTS_PAGE],
        ['an unsettled ask', postsAsk({ unsettled: true }), POSTS_PAGE],
        ['an id with no mark', postsAsk({ ids: [idOf(2), idOf(3)] }), POSTS_PAGE],
        ['a mark for an id not asked', postsAsk({ reddit: { [idOf(2)]: MARK, [idOf(3)]: MARK } }), POSTS_PAGE],
        [
            'a comment’s id on a page of posts',
            postsAsk({ ids: [commentIdOf(2)], reddit: { [commentIdOf(2)]: MARK } }),
            POSTS_PAGE,
        ],
        ['marks as a list', postsAsk({ reddit: [MARK] }), POSTS_PAGE],
        ['no marks', postsAsk({ reddit: null }), POSTS_PAGE],
        ['another community’s page', postsAsk(), 'https://www.reddit.com/r/news/hot/'],
        ['its thread page', postsAsk(), `https://www.reddit.com/r/pics/comments/${idOf(2).slice(3)}/a_title/`],
        ['its comment page', postsAsk(), 'https://old.reddit.com/r/pics/comments/'],
        ['a profile ask with no kind', profileAsk({ kind: undefined }), PROFILE],
        ['a comment’s id and mark asked as a post', profileAsk({ kind: 'posts' }), PROFILE],
        ['a post’s mark on a comment', profileAsk({ reddit: { [commentIdOf(2)]: MARK } }), PROFILE],
        [
            'a comment’s mark for another than asked',
            profileAsk({
                ids: [commentIdOf(2), commentIdOf(4)],
                reddit: { [commentIdOf(2)]: NOT_EDITED, [commentIdOf(3)]: NOT_EDITED },
            }),
            PROFILE,
        ],
        [
            'a post’s mark with no title on a profile',
            profileAsk({ kind: 'posts', ids: [idOf(2)], reddit: untitled }),
            PROFILE,
        ],
        ['another person’s profile', profileAsk(), 'https://www.reddit.com/user/other/'],
    ])('refuses %s', async (_, request, url) => {
        expect(await answer(request, url)).toEqual({ ok: false, error: 'forbidden' })
    })

    it.each([
        ['a community’s front page', postsAsk(), 'https://www.reddit.com/r/pics/'],
        ['its top posts on old reddit', postsAsk(), 'https://old.reddit.com/r/pics/top/'],
        ['its new posts', postsAsk(), 'https://www.reddit.com/r/pics/new/'],
        ['a person’s overview', profileAsk(), PROFILE],
        ['their comments sorted by top', profileAsk(), `https://www.reddit.com/user/${OWNER}/comments/?sort=top`],
        [
            'their posts',
            profileAsk({ kind: 'posts', ids: [idOf(2)], reddit: { [idOf(2)]: MARK } }),
            `${PROFILE}submitted/`,
        ],
    ])('answers from %s', async (_, request, url) => {
        expect(await answer(request, url)).toEqual({ ok: true, copies: [], later: [] })
    })

    it('marks only a post of the page’s community, and of the profile’s person', async () => {
        await keepPost(2, { subreddit: 'news' })
        await keepPost(3, { author: 'other' })
        expect(await answer(postsAsk(), POSTS_PAGE)).toEqual({ ok: true, copies: [], later: [] })
        const theirs = { kind: 'posts', ids: [idOf(3)], reddit: { [idOf(3)]: MARK } }
        expect(await answer(profileAsk(theirs), PROFILE)).toEqual({ ok: true, copies: [], later: [] })
        expect((await posts())[idOf(2)].removedAt).toBeUndefined()
        expect((await posts())[idOf(3)].removedAt).toBeUndefined()
    })

    it('answers off with the listings’ or profiles’ remote switch off, or a profile not kept, marking nothing', async () => {
        await keepPost(2)
        await browserMock.storage.local.set({ dev_disable_archive_listing: true, dev_disable_archive_profiles: true })
        expect(await answer(postsAsk(), POSTS_PAGE)).toEqual({ ok: false, error: 'off' })
        expect(await answer(profileAsk(), PROFILE)).toEqual({ ok: false, error: 'off' })
        await browserMock.storage.local.set({
            dev_disable_archive_profiles: false,
            [ARCHIVE_SETTINGS_KEY]: settingsOf(),
        })
        _resetArchiveBackground()
        expect(await answer(profileAsk(), PROFILE)).toEqual({ ok: false, error: 'off' })
        expect((await posts())[idOf(2)].removedAt).toBeUndefined()
    })

    it('answers with no copies while copies aren’t shown, marking nothing', async () => {
        await keepPost(2)
        await keepComment(2)
        await browserMock.storage.local.set({ dev_disable_archive_fill: true })
        expect(await answer(postsAsk(), POSTS_PAGE)).toEqual({ ok: true, copies: [], later: [] })
        expect(await answer(profileAsk(), PROFILE)).toEqual({ ok: true, copies: [], later: [] })
        expect((await posts())[idOf(2)].removedAt).toBeUndefined()
        expect((await comments())[commentIdOf(2)].removedAt).toBeUndefined()
    })

    it('answers each copy a page draws, and leaves what the tab’s asks a minute have no room for until later', async () => {
        await keepPost(2)
        const markAll = ids => Object.fromEntries(ids.map(id => [id, MARK]))
        const fifty = Array.from({ length: 50 }, (_, i) => idOf(600 + i))
        expect(await answer(postsAsk({ ids: fifty, reddit: markAll(fifty) }), POSTS_PAGE)).toEqual({
            ok: true,
            copies: [],
            later: [],
        })
        // 50 and 10 make the minute's 60: the last id waits
        const eleven = [...Array.from({ length: 10 }, (_, i) => idOf(800 + i)), idOf(2)]
        expect(await answer(postsAsk({ ids: eleven, reddit: markAll(eleven) }), POSTS_PAGE)).toEqual({
            ok: true,
            copies: [],
            later: [idOf(2)],
        })
        expect((await posts())[idOf(2)].removedAt).toBeUndefined()
        vi.setSystemTime(NOW + MINUTE)
        expect(await answer(postsAsk(), POSTS_PAGE)).toEqual({
            ok: true,
            copies: [
                expect.objectContaining({
                    id: idOf(2),
                    removedAt: NOW + MINUTE,
                    byReddit: true,
                    title: titleOf(2),
                    html: `<p>${wordsOf(2)}</p>`,
                }),
            ],
            later: [],
        })
    })
})
