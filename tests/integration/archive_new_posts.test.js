// The personal archive on a community's new posts (Step 3d of
// SUBREDDIT-REMOVALS-PLAN-2026-12.md; archive-new-posts.ts): each arrival of
// cards judged by time, the posts it no longer lists put back among its cards
// and checked by their own pages, with the background (archive-background.ts)
// and a fake IndexedDB, on pages built like Phase 0's saves 27 to 32
// (../reddit-markup.js). Ids, names and words are made up.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { parseHTML, DOMParser } from 'linkedom'
import browserMock, { __resetStorage } from '../mocks/webextension-polyfill.js'
import { res } from '../mocks/responses.js'
import {
    POST,
    commentPage,
    isoSecond,
    oldPost,
    oldPostsPage,
    oldThread,
    postElement,
    postsBatch,
    postsFeed,
} from '../reddit-markup.js'
import { ARCHIVE_SETTINGS_KEY } from '../../src/src/storage'
import {
    EDIT_UNSHOWN,
    LISTED_AFTER_MS,
    LISTING_CHECKS_PER_HOUR,
    MAX_GAPS,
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
    postsGaps,
    recordPostChecks,
    showListedPosts,
    showPost,
} from '../../src/src/archive-store'

const { startArchive, _resetArchivePage } = await import('../../src/src/archive-page')

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const NOW = Date.UTC(2026, 11, 5, 12)
// Posts of r/pics, a minute apart from 10 hours before NOW: n is each one's
// place in time, and its id grows with it, as Reddit's do
const BASE = NOW - 10 * HOUR
const idOf = n => `t3_p${n.toString(36).padStart(4, '0')}`
const timeOf = n => BASE + n * MINUTE
const titleOf = n => `Question ${n} about the Romans`
const wordsOf = n => `Words of post ${n}`
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => to - i)
const BANNER = 'Sorry, this post has been removed by the moderators of r/pics.'
const STAND_IN = '[ Removed by moderator ]'

const freshStore = async () => {
    closeArchiveStore()
    await new Promise(resolve => {
        const r = indexedDB.deleteDatabase('personal-archive')
        r.onsuccess = r.onerror = r.onblocked = resolve
    })
}
const stored = async () => {
    const db = await new Promise((resolve, reject) => {
        const r = indexedDB.open('personal-archive')
        r.onsuccess = () => resolve(r.result)
        r.onerror = () => reject(r.error)
    })
    const all = await new Promise(resolve => {
        const r = db.transaction('posts').objectStore('posts').getAll()
        r.onsuccess = () => resolve(r.result)
    })
    db.close()
    return Object.fromEntries(all.map(post => [post.id, post]))
}

// --- The store ---

// A post as a card read it, seen a minute after it was posted
const record = (n, changes = {}) => ({
    id: idOf(n),
    subreddit: 'Pics',
    author: 'poster',
    created: timeOf(n),
    title: titleOf(n),
    html: `<p>${wordsOf(n)}</p>`,
    seen: timeOf(n) + MINUTE,
    ...changes,
})
const stretch = n => ({ id: idOf(n), created: timeOf(n) })
const gapIds = async (listed, renderedAt, community = 'pics') =>
    (await postsGaps(community, listed, renderedAt)).map(gap => gap.id)

describe('what a community’s new posts no longer list (postsGaps)', () => {
    beforeEach(freshStore)
    afterEach(() => closeArchiveStore())

    it('names a kept post posted strictly inside the stretch, leaving out each end’s second, newest first', async () => {
        await keepPosts(
            [
                ...range(100, 110).map(n => record(n)),
                record(1, { id: 't3_oldsec', created: timeOf(100) + 500 }),
                record(2, { id: 't3_newsec', created: timeOf(110) + 500 }),
            ],
            'new',
        )
        expect(await gapIds([stretch(110), stretch(100)], NOW)).toEqual(range(101, 109).map(idOf))
    })

    it('names only what was posted at least 5 minutes before the arrival, and nothing seen at or after it', async () => {
        await keepPosts(
            range(100, 110).map(n => record(n)),
            'new',
        )
        // Read at 106's time and 5 minutes: 107 to 109 are too new to be missed
        expect(await gapIds([stretch(110), stretch(100)], timeOf(106) + LISTED_AFTER_MS)).toEqual(
            range(101, 106).map(idOf),
        )
        // Seen since, in this tab or another: the arrival was behind, not missing it
        await keepPosts([record(104, { seen: NOW + HOUR })], 'new')
        expect(await gapIds([stretch(110), stretch(100)], NOW + HOUR)).not.toContain(idOf(104))
    })

    it('names only the community’s own, named in any case, and none a check found live until a removal shows', async () => {
        await keepPosts(
            [...range(100, 104).map(n => record(n)), record(102, { id: 't3_news', subreddit: 'news' })],
            'new',
        )
        await recordPostChecks('pics', { [idOf(103)]: 'live' }, NOW)
        expect(await gapIds([stretch(104), stretch(100)], NOW + HOUR, 'PICS')).toEqual([idOf(102), idOf(101)])
        await showPost(idOf(103), true, NOW + HOUR)
        expect(await gapIds([stretch(104), stretch(100)], NOW + 2 * HOUR)).toEqual(range(101, 103).map(idOf))
    })

    it('says which it knows removed, by whom, and which Reddit’s banner alone was seen on', async () => {
        await keepPosts(
            range(100, 105).map(n => record(n)),
            'new',
        )
        await recordPostChecks('pics', { [idOf(104)]: 'reddit', [idOf(103)]: 'removed', [idOf(102)]: 'unknown' }, NOW)
        // A thread page's banner alone, and a copy shown missing, which says nothing of why
        await showPost(idOf(101), false, NOW)
        await showListedPosts('pics', [idOf(102)], NOW)
        expect(await postsGaps('pics', [stretch(105), stretch(100)], NOW + HOUR)).toEqual([
            { id: idOf(104), created: timeOf(104), checkedAt: NOW, removedAt: NOW, byReddit: true },
            { id: idOf(103), created: timeOf(103), checkedAt: NOW, removedAt: NOW },
            { id: idOf(102), created: timeOf(102), checkedAt: NOW },
            { id: idOf(101), created: timeOf(101), held: true },
        ])
    })

    it(`answers at most ${MAX_GAPS}, the newest`, async () => {
        await keepPosts(
            range(100, 305).map(n => record(n)),
            'new',
        )
        const gaps = await gapIds([stretch(305), stretch(100)], NOW + 2 * HOUR)
        expect(gaps).toHaveLength(MAX_GAPS)
        expect(gaps[0]).toBe(idOf(304))
    })
})

describe('the copies a new posts page shows, and what its checks found (showListedPosts, recordPostChecks)', () => {
    beforeEach(freshStore)
    afterEach(() => closeArchiveStore())

    it('shows its community’s posts alone, each seen then and gone from then unless known removed, and none found live', async () => {
        await keepPosts(
            [...range(100, 103).map(n => record(n)), record(104, { subreddit: 'news' })],
            'new',
        )
        await recordPostChecks('pics', { [idOf(102)]: 'removed', [idOf(101)]: 'live' }, NOW)
        const shown = await showListedPosts('pics', [100, 101, 102, 103, 104].map(idOf), NOW + HOUR)
        expect(shown.map(post => post.id)).toEqual([idOf(100), idOf(102), idOf(103)])
        const kept = await stored()
        expect(kept[idOf(103)]).toMatchObject({ lastSeen: NOW + HOUR, goneAt: NOW + HOUR })
        expect(kept[idOf(103)].how).toBeUndefined()
        expect(kept[idOf(102)]).toMatchObject({ lastSeen: NOW + HOUR, removedAt: NOW })
        expect(kept[idOf(102)].goneAt).toBeUndefined()
        expect(kept[idOf(101)].lastSeen).toBe(timeOf(101) + MINUTE)
    })

    it('records each answer: a removal, Reddit’s, a banner alone, live, unknown, and drops an author’s deletion', async () => {
        await keepPosts(
            range(100, 106).map(n => record(n)),
            'new',
        )
        await showListedPosts('pics', range(100, 106).map(idOf), NOW)
        const { shown, dropped } = await recordPostChecks(
            'pics',
            {
                [idOf(106)]: 'removed',
                [idOf(105)]: 'reddit',
                [idOf(104)]: 'held',
                [idOf(103)]: 'live',
                [idOf(102)]: 'unknown',
                [idOf(101)]: 'deleted',
            },
            NOW + HOUR,
        )
        expect(shown.map(post => post.id)).toEqual([idOf(106), idOf(105)])
        expect(dropped).toEqual([idOf(101)])
        const kept = await stored()
        expect(kept[idOf(106)]).toMatchObject({ removedAt: NOW + HOUR, how: 'check', checkedAt: NOW + HOUR })
        expect(kept[idOf(106)].goneAt).toBeUndefined()
        expect(kept[idOf(105)]).toMatchObject({ removedAt: NOW + HOUR, byReddit: true })
        // Held, a plain "Removed": gone, never removed, and read again in a day
        expect(kept[idOf(104)]).toMatchObject({ goneAt: NOW, how: 'check', checkedAt: NOW + HOUR })
        expect(kept[idOf(104)].removedAt).toBeUndefined()
        expect(kept[idOf(103)]).toMatchObject({ liveAt: NOW + HOUR })
        expect(kept[idOf(103)].goneAt).toBeUndefined()
        expect(kept[idOf(102)]).toMatchObject({ checkedAt: NOW + HOUR, goneAt: NOW })
        expect(idOf(101) in kept).toBe(false)
        expect((await archiveUsage()).posts).toBe(6)
    })

    it('keeps a known removal its author deleted afterwards, and takes a later banner alone for nothing', async () => {
        await keepPosts([record(100)], 'new')
        await recordPostChecks('pics', { [idOf(100)]: 'removed' }, NOW)
        expect(await recordPostChecks('pics', { [idOf(100)]: 'deleted' }, NOW + HOUR)).toEqual({
            shown: [],
            dropped: [],
            textGone: [],
        })
        await recordPostChecks('pics', { [idOf(100)]: 'held' }, NOW + HOUR)
        expect((await stored())[idOf(100)]).toMatchObject({ removedAt: NOW, how: 'check' })
        expect((await stored())[idOf(100)].goneAt).toBeUndefined()
    })

    // A check that read Reddit's title, with the edit its page showed
    // (retitled): the kept text of a copy past the edit rule deleted as it's
    // marked, unless it was a known removal (Review 37, findings 155 and 157)
    it('deletes the kept text of a post its check found under Reddit’s title past the edit rule, unless it was a known removal', async () => {
        await keepPosts(
            [...range(100, 104).map(n => record(n)), record(105, { author: 'watched_one' }), record(99, { html: '' })],
            'new',
        )
        await markWatched('watched_one')
        await recordPostChecks('pics', { [idOf(104)]: 'removed' }, NOW)
        const verdicts = Object.fromEntries(range(99, 105).map(n => [idOf(n), 'reddit']))
        const retitled = {
            [idOf(99)]: NOW - HOUR,
            [idOf(105)]: EDIT_UNSHOWN,
            [idOf(104)]: NOW - HOUR,
            [idOf(103)]: NOW - HOUR,
            [idOf(102)]: timeOf(102),
            [idOf(101)]: EDIT_UNSHOWN,
        }
        const { shown, dropped, textGone } = await recordPostChecks('pics', verdicts, NOW + HOUR, retitled)
        expect(shown.map(post => post.id).sort()).toEqual(range(99, 105).map(idOf).sort())
        expect(dropped).toEqual([])
        expect(textGone.sort()).toEqual([idOf(103), idOf(105)])
        const kept = await stored()
        for (const n of [105, 103]) {
            expect(kept[idOf(n)]).toMatchObject({
                html: '',
                title: titleOf(n),
                removedAt: NOW + HOUR,
                how: 'check',
                byReddit: true,
            })
        }
        // Edited before it was read, not marked watched on new reddit's markup, or Reddit's box alone
        for (const n of [102, 101, 100]) {
            expect(kept[idOf(n)]).toMatchObject({ html: `<p>${wordsOf(n)}</p>`, removedAt: NOW + HOUR, byReddit: true })
        }
        expect(kept[idOf(104)]).toMatchObject({
            html: `<p>${wordsOf(104)}</p>`,
            removedAt: NOW,
            how: 'check',
            byReddit: true,
        })
        // A post kept with no text has none to delete
        expect(kept[idOf(99)]).toMatchObject({ html: '', removedAt: NOW + HOUR, byReddit: true })
        expect(kept[idOf(103)].bytes).toBeLessThan(kept[idOf(102)].bytes)
        expect(await archiveUsage()).toEqual({
            comments: 0,
            posts: 7,
            bytes: Object.values(kept).reduce((sum, post) => sum + post.bytes, 0),
        })
    })
})

// --- The page, with the background ---

const NEW_POSTS = '/r/pics/new/'
const fromPage = (url, id = 5) => ({
    tab: { id, url, incognito: false, cookieStoreId: 'firefox-default' },
    frameId: 0,
    url,
})
// Reddit's answer for each post's own page, and each comment's, by id; and
// each page asked for
let pages, requests
const pageIdOf = url => {
    const comment = String(url).match(/\/comment\/([a-z0-9]+)\//)
    return comment ? `t1_${comment[1]}` : `t3_${(String(url).match(/\/comments\/([a-z0-9]+)\/question_\d+_about_the_romans\//) || [])[1]}`
}
const answer = url => {
    requests.push(pageIdOf(url))
    const page = pages[pageIdOf(url)]
    return page === undefined ? res(404, 'nothing here') : res(200, page, 'text/html; charset=utf-8')
}
// A post's own www page, as a check reads it
const postPage = (n, options = {}) => postElement(idOf(n), { author: 'poster', postTitle: titleOf(n), ...options })

let document, window, sent, tabListeners, roots, here, realAttach, proto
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
// Each post's own page held until answered, so what a load shows before its
// checks end can be seen: pages answered until count have gone out
let answering
const holdPages = () => {
    answering = []
    globalThis.fetch = vi.fn(url => new Promise(resolve => answering.push(() => resolve(answer(url)))))
}
const answerUntil = async count => {
    for (let i = 0; i < 40 && (requests.length < count || answering.length); i++) {
        answering.splice(0).forEach(go => go())
        await run(200)
    }
}

// New reddit's cards, each with its whole text, and old reddit's things
const card = (n, options = {}) =>
    postElement(idOf(n), {
        card: true,
        author: 'poster',
        postTitle: titleOf(n),
        created: new Date(timeOf(n)).toISOString(),
        text: `<p>${wordsOf(n)}</p>`,
        ...options,
    })
const feed = (ns, options) => postsFeed(ns.map(n => card(n)), options)
const thing = (n, options = {}) =>
    oldPost(idOf(n), {
        author: 'poster',
        title: titleOf(n),
        created: timeOf(n),
        url: `/r/pics/comments/${idOf(n).slice(3)}/a_title/`,
        ...options,
    })
const oldPage = (ns, rendered = Date.now(), options = {}) =>
    oldPostsPage(
        ns.map(n => (typeof n === 'number' ? thing(n, options) : n)),
        { rendered },
    )

const stubPage = () => {
    for (const [name, value] of Object.entries({
        window,
        document,
        MutationObserver: window.MutationObserver,
        Node: window.Node,
        DOMParser,
    })) {
        vi.stubGlobal(name, value)
    }
}
// A page load in tab 5, read at the clock's time, as a new document, waiting
// past the page's first save
const load = async (
    body,
    { host = 'www.reddit.com', path = NEW_POSTS, search = '', wait = SEND_EVERY_MS + 500 } = {},
) => {
    _resetArchivePage()
    here = `https://${host}${path}${search}`
    Object.defineProperty(performance, 'timeOrigin', { value: Date.now(), configurable: true })
    tabListeners = []
    browserMock.runtime.sendMessage = async message => {
        sent.push(structuredClone(message))
        return structuredClone(await handleArchiveMessage(structuredClone(message), fromPage(here)))
    }
    browserMock.runtime.onMessage = { addListener: listener => tabListeners.push(listener) }
    const newReddit = host !== 'old.reddit.com'
    ;({ document, window } = parseHTML(
        `<!doctype html><html${newReddit ? ' device="desktop"' : ''}><body><shreddit-app><main>${body}</main></shreddit-app></body></html>`,
        { location: { pathname: path, search, origin: `https://${host}`, hostname: host, href: here } },
    ))
    stubPage()
    await startArchive(newReddit)
    await run(wait)
}
// New reddit's next page within the document: its address, then what its
// main holds, a list of new elements as HTML or the nodes Back puts back
const moveWithin = async (path, content) => {
    window.location.pathname = path
    here = `https://www.reddit.com${path}`
    const main = document.querySelector('main')
    main.replaceChildren()
    if (typeof content === 'string') main.innerHTML = content
    else main.append(...content)
    await startArchive(true)
    await run(SEND_EVERY_MS + 500)
}
// A batch Reddit's script adds to the feed as the person scrolls
const addBatch = async (ns, options) => {
    const box = document.createElement('div')
    box.innerHTML = postsBatch(
        ns.map(n => card(n)),
        options,
    )
    document.querySelector('shreddit-feed').append(...box.childNodes)
    await run(2000)
}
const sentOf = action => sent.filter(m => m.action === action)
const tell = message => tabListeners.forEach(listener => listener(structuredClone(message)))

// The note and the copies sit in closed shadow roots, each kept as it's made
const rootOf = host => roots.get(host)
const note = () => [...roots].find(([host]) => host.className === 'rev-archive-note' && host.isConnected)?.[1]
const noteText = () => note()?.querySelector('.note')?.textContent || ''
// The copies placed among the cards, each with its post's id as its title says it
const copies = () =>
    [...document.querySelectorAll('.rev-inserted-comment')].map(at => {
        const host = at.querySelector(':scope > .rev-kept-copy')
        const text = rootOf(host)?.querySelector('.copy')?.textContent || ''
        const n = (text.match(/Question (\d+) about/) || [])[1]
        return { at, host, text, id: n && idOf(Number(n)) }
    })
const copyOf = n => copies().find(copy => copy.id === idOf(n))
const labelOf = n => rootOf(copyOf(n)?.host)?.querySelector('.label')?.textContent
const asideOf = n => rootOf(copyOf(n)?.host)?.querySelector('.aside')?.textContent
const buttonOf = n => rootOf(copyOf(n)?.host)?.querySelector('.check')
// What the feed shows, in order, its batches' cards in theirs: each post by
// its id, each copy as "copy" and its id
const order = () => {
    const shown = []
    const walk = parent => {
        for (const child of parent.children) {
            if (child.localName === 'article') shown.push(child.querySelector('shreddit-post')?.getAttribute('id'))
            else if (child.localName === 'faceplate-batch') walk(child)
            else if (child.classList.contains('thing')) shown.push(child.getAttribute('data-fullname'))
            else if (child.classList.contains('rev-inserted-comment')) {
                shown.push(`copy ${copies().find(copy => copy.at === child)?.id}`)
            }
        }
    }
    walk(document.querySelector('shreddit-feed') || document.querySelector('#siteTable'))
    return shown
}

const setUpPage = async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: NOW })
    __resetStorage({}, { last_logged_in_user: 'me', [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: 0 } })
    delete browserMock.storage.session
    _resetArchiveBackground()
    _resetArchiveCheck()
    _checkPace.gapMs = 0
    _wwwRouteTiming.switchDelayMs = 0
    pages = {}
    requests = []
    globalThis.fetch = vi.fn(async url => answer(url))
    await freshStore()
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
    browserMock.tabs.sendMessage = async (_, message) => tell(message)
}
const tearDownPage = () => {
    _resetArchivePage()
    proto.attachShadow = realAttach
    delete performance.timeOrigin
    delete browserMock.tabs.sendMessage
    _checkPace.gapMs = 3000
    closeArchiveStore()
    vi.unstubAllGlobals()
    vi.useRealTimers()
}

describe('a community’s new posts on new reddit, read again', () => {
    beforeEach(setUpPage)
    afterEach(tearDownPage)

    it('puts back the posts it no longer lists among its cards, a known removal red, a banner alone grey, and checks 3 at once', async () => {
        await load(feed(range(100, 109)))
        expect(Object.keys(await stored())).toHaveLength(10)
        // Their thread pages showed 104 under the moderators' title, and 102 under Reddit's banner alone
        await showPost(idOf(104), true, NOW + HOUR)
        await showPost(idOf(102), false, NOW + HOUR)
        vi.setSystemTime(NOW + 2 * HOUR)
        holdPages()
        pages = {
            [idOf(107)]: postPage(107, { postTitle: STAND_IN }),
            [idOf(106)]: postPage(106),
            [idOf(102)]: postPage(102, { banner: BANNER }),
        }
        await load(feed([109, 108, 105, 103, 101, 100]), { wait: 500 })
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
        // Each copy its post's: its title, its words, no link to reveddit.com
        expect(copyOf(107).text).toContain(wordsOf(107))
        expect(copies().some(copy => copy.host.outerHTML.includes('reveddit.com'))).toBe(false)
        expect(labelOf(104)).toBe('Removed by moderators')
        expect(buttonOf(104).hidden).toBe(true)
        for (const n of [107, 106]) {
            expect(labelOf(n)).toBe('Removed or deleted')
            expect(asideOf(n)).toBe('Checking which…')
        }
        expect(labelOf(102)).toBe('Removed')
        expect(asideOf(102)).toBe('Checking which…')
        // The note sits above the feed
        expect(document.querySelector('.rev-archive-note').nextElementSibling.localName).toBe('shreddit-feed')
        expect(noteText()).toContain("4 posts you read in this stretch of r/pics aren't listed now")
        expect(noteText()).toContain('Your copies are back in their places.')
        expect(noteText()).toContain("Reddit's page says moderators removed 1 post.")
        // The page's own checks: 3 a load, in one ask, the newest first
        expect(sentOf('archive-posts-check')).toEqual([
            { action: 'archive-posts-check', community: 'pics', ids: [107, 106, 102].map(idOf), asked: false },
        ])
        await answerUntil(3)
        expect(requests).toEqual([107, 106, 102].map(idOf))
        expect(labelOf(107)).toBe('Removed by moderators')
        // Found live: down, and out of the count
        expect(copyOf(106)).toBeUndefined()
        expect(labelOf(102)).toBe('Removed')
        expect(asideOf(102)).toBe('')
        expect(noteText()).toContain("3 posts you read in this stretch of r/pics aren't listed now")
        expect(noteText()).toContain("Reddit's pages say moderators removed 2 posts.")
        expect(noteText()).toContain("1 post is removed: Reddit's notice doesn't say by whom.")
        expect(noteText()).toContain('1 post is still on Reddit, so its copy is gone.')
        const kept = await stored()
        const checked = expect.toSatisfy(at => at >= NOW + 2 * HOUR)
        expect(kept[idOf(107)]).toMatchObject({ removedAt: checked, how: 'check' })
        expect(kept[idOf(106)]).toMatchObject({ liveAt: checked })
        expect(kept[idOf(102)]).toMatchObject({ goneAt: NOW + HOUR, how: 'thread', checkedAt: checked })
        expect(kept[idOf(102)].removedAt).toBeUndefined()
        // A click reads it again at once, outside the load's 3
        pages[idOf(102)] = postPage(102, { postTitle: STAND_IN })
        buttonOf(102).click()
        await answerUntil(4)
        expect(sentOf('archive-posts-check').at(-1)).toEqual({
            action: 'archive-posts-check',
            community: 'pics',
            ids: [idOf(102)],
            asked: true,
        })
        expect(labelOf(102)).toBe('Removed by moderators')
    })

    // Review 38, finding 162, and low 171: a copy drawn grey with its text,
    // whose check reads Reddit's title past the edit rule, shows red with its
    // title alone; and one another tab's check took the text of keeps its
    // state, losing its text
    it('shows a copy its check finds under Reddit’s title past the edit rule red with its title alone, and one whose text another tab’s check took in its state', async () => {
        await load(feed(range(100, 104)))
        vi.setSystemTime(NOW + 2 * HOUR)
        pages = {
            // As www serves an account set to old reddit, its tagline showing the edit (held low 163)
            [idOf(103)]: oldThread([], {
                post: idOf(103),
                postThing: oldPost(idOf(103), {
                    author: 'poster',
                    title: '[ Removed by Reddit ]',
                    text: '<p>Edited since</p>',
                    edited: isoSecond(NOW + HOUR),
                }),
            }),
            [idOf(101)]: postPage(101, { author: '[unavailable]' }),
        }
        await load(feed([104, 102, 100]))
        await run(2000)
        expect(requests).toEqual([103, 101].map(idOf))
        const text = n => rootOf(copyOf(n).host).querySelector('.body')
        expect(labelOf(103)).toBe('Removed by Reddit')
        expect(text(103).hidden).toBe(true)
        expect(text(103).textContent).toBe('')
        expect(copyOf(103).text).toContain(titleOf(103))
        expect(rootOf(copyOf(103).host).querySelector('.fold')).toBeNull()
        expect((await stored())[idOf(103)]).toMatchObject({ html: '', how: 'check', byReddit: true })
        // Its check said nothing: grey, its text there, until another tab's check takes it
        expect(labelOf(101)).toBe('Removed or deleted')
        expect(text(101).textContent).toContain(wordsOf(101))
        // Folded by its button, it opens as its text goes, with nothing left to fold
        rootOf(copyOf(101).host).querySelector('.fold').click()
        expect(rootOf(copyOf(101).host).querySelector('.copy').classList.contains('folded')).toBe(true)
        tell({ action: 'archive-text-gone', ids: [idOf(101)] })
        expect(rootOf(copyOf(101).host).querySelector('.copy').classList.contains('folded')).toBe(false)
        expect(text(101).hidden).toBe(true)
        expect(text(101).textContent).toBe('')
        expect(rootOf(copyOf(101).host).querySelector('.fold')).toBeNull()
        expect(labelOf(101)).toBe('Removed or deleted')
        expect(copyOf(101).text).toContain(titleOf(101))
    })

    it('judges each batch Reddit adds as the person scrolls on its own, never the seam, with no checks past the load’s 3', async () => {
        await load(feed(range(100, 120)))
        vi.setSystemTime(NOW + 2 * HOUR)
        for (const n of [115, 110, 108, 106]) pages[idOf(n)] = postPage(n, { postTitle: STAND_IN })
        // Signed in, the server sends its newest 3
        await load(feed([120, 119, 118]))
        expect(copies()).toEqual([])
        const first = Date.now()
        await addBatch([117, 116, 114, 113], { ads: 1 })
        expect(order()).toEqual([120, 119, 118, 117, 116].map(idOf).concat([`copy ${idOf(115)}`, idOf(114), idOf(113)]))
        expect(requests).toEqual([idOf(115)])
        const second = Date.now()
        await addBatch([111, 109, 107, 105, 104])
        // 112 sits between the two batches: no arrival holds it
        expect(copyOf(112)).toBeUndefined()
        expect(copies().map(copy => copy.id)).toEqual([115, 110, 108, 106].map(idOf))
        expect(sentOf('archive-posts-gaps').slice(-3)).toEqual([
            expect.objectContaining({ listed: [120, 119, 118].map(stretch), renderedAt: NOW + 2 * HOUR }),
            expect.objectContaining({ listed: [117, 116, 114, 113].map(stretch), renderedAt: first }),
            expect.objectContaining({ listed: [111, 109, 107, 105, 104].map(stretch), renderedAt: second }),
        ])
        // The load's 3, shared by its batches: 106 waits for a later visit
        expect(requests).toEqual([115, 110, 108].map(idOf))
        expect(labelOf(106)).toBe('Removed or deleted')
        expect(labelOf(108)).toBe('Removed by moderators')
    })

    it('judges nothing Back puts back, and judges the fresh list a move to New within the document brings', async () => {
        await load(feed(range(100, 105)))
        vi.setSystemTime(NOW + 2 * HOUR)
        await load(feed([105, 104, 102, 101, 100]))
        expect(copies().map(copy => copy.id)).toEqual([idOf(103)])
        const gaps = () => sentOf('archive-posts-gaps').length
        const before = gaps()
        // To hot, and Back: the left page's nodes, met already
        const main = document.querySelector('main')
        const left = [...main.childNodes]
        await moveWithin('/r/pics/hot/', feed([300, 301]))
        expect(copies()).toEqual([])
        await moveWithin(NEW_POSTS, left)
        expect(gaps()).toBe(before)
        expect(copies()).toEqual([])
        expect(noteText()).toBe('')
        // To hot again, then New from the sort menu: a list Reddit fetched just then
        await moveWithin('/r/pics/hot/', feed([300, 301]))
        await moveWithin(NEW_POSTS, feed([105, 104, 102, 101, 100]))
        expect(gaps()).toBe(before + 1)
        expect(order()).toEqual([105, 104].map(idOf).concat([`copy ${idOf(103)}`, ...[102, 101, 100].map(idOf)]))
        // Its cards drawn only once the next page has started
        await moveWithin('/r/pics/hot/', feed([300, 301]))
        await moveWithin(NEW_POSTS, '')
        document.querySelector('main').innerHTML = feed([105, 104, 102, 101, 100])
        await run(2000)
        expect(gaps()).toBe(before + 2)
        expect(copies().map(copy => copy.id)).toEqual([idOf(103)])
    })

    it('reads a post found live no more, and shows it again once its thread page shows Reddit’s banner on it', async () => {
        await load(feed(range(100, 105)))
        vi.setSystemTime(NOW + HOUR)
        pages[idOf(103)] = postPage(103)
        await load(feed([105, 104, 102, 101, 100]))
        expect(requests).toEqual([idOf(103)])
        expect(copyOf(103)).toBeUndefined()
        expect(noteText()).toContain('1 post is still on Reddit, so its copy is gone.')
        // Missing again, days later: nothing shows, nothing is read
        vi.setSystemTime(NOW + 3 * DAY)
        await load(feed([105, 104, 102, 101, 100]))
        expect(copies()).toEqual([])
        expect(note()).toBeUndefined()
        expect(requests).toEqual([idOf(103)])
        // Its thread page shows the banner: grey here, and due a check
        await showPost(idOf(103), false, NOW + 3 * DAY)
        vi.setSystemTime(NOW + 3 * DAY + HOUR)
        pages[idOf(103)] = postPage(103, { postTitle: STAND_IN })
        await load(feed([105, 104, 102, 101, 100]))
        expect(requests).toEqual([idOf(103), idOf(103)])
        expect(labelOf(103)).toBe('Removed by moderators')
    })

    it('leaves a post under Reddit’s banner alone grey for a day, then reads it again', async () => {
        await load(feed(range(100, 105)))
        vi.setSystemTime(NOW + HOUR)
        pages[idOf(103)] = postPage(103, { banner: BANNER })
        await load(feed([105, 104, 102, 101, 100]))
        expect(labelOf(103)).toBe('Removed')
        expect(buttonOf(103).hidden).toBe(false)
        expect((await stored())[idOf(103)]).toMatchObject({ goneAt: NOW + HOUR, how: 'check', checkedAt: NOW + HOUR })
        vi.setSystemTime(NOW + 3 * HOUR)
        await load(feed([105, 104, 102, 101, 100]))
        expect(labelOf(103)).toBe('Removed')
        expect(noteText()).toContain("1 post is removed: Reddit's notice doesn't say by whom.")
        expect(requests).toEqual([idOf(103)])
        vi.setSystemTime(NOW + DAY + 3 * HOUR)
        pages[idOf(103)] = postPage(103, { postTitle: STAND_IN })
        await load(feed([105, 104, 102, 101, 100]))
        expect(requests).toEqual([idOf(103), idOf(103)])
        expect(labelOf(103)).toBe('Removed by moderators')
    })

    it('says of two posts under Reddit’s banner alone that its notices don’t say who removed them', async () => {
        await load(feed(range(100, 105)))
        vi.setSystemTime(NOW + HOUR)
        pages[idOf(103)] = postPage(103, { banner: BANNER })
        pages[idOf(102)] = postPage(102, { banner: BANNER })
        await load(feed([105, 104, 101, 100]))
        expect(labelOf(103)).toBe('Removed')
        expect(labelOf(102)).toBe('Removed')
        expect(noteText()).toContain("2 posts are removed: Reddit's notices don't say by whom.")
    })

    it('takes the deletion banner under its own title for its author’s deletion, and a deleted account’s post for live', async () => {
        await load(feed(range(100, 105)))
        vi.setSystemTime(NOW + HOUR)
        // Review 40's low 175, and P2's 1xwjayr: author [deleted], no banner
        pages[idOf(103)] = postPage(103, { author: '[deleted]', banner: BANNER })
        pages[idOf(102)] = postPage(102, { author: '[deleted]', authorDeleted: true })
        await load(feed([105, 104, 101, 100]))
        expect(requests).toEqual([idOf(103), idOf(102)])
        expect(copies()).toEqual([])
        // Never left as a tombstone: a post's copy just goes
        expect(document.body.innerHTML).not.toContain('Deleted by its author')
        expect(noteText()).toContain('1 post was deleted by its author, so its copy is gone.')
        expect(noteText()).toContain('1 post is still on Reddit, so its copy is gone.')
        const kept = await stored()
        expect(idOf(103) in kept).toBe(false)
        expect(kept[idOf(102)]).toMatchObject({ liveAt: NOW + HOUR })
    })

    it('keeps a known removal its author deleted afterwards when its person asks, under the deletion banner or the banner alone', async () => {
        await load(feed(range(100, 105)))
        await showPost(idOf(103), true, NOW + HOUR)
        await showPost(idOf(102), true, NOW + HOUR)
        pages[idOf(103)] = postPage(103, { author: '[deleted]', banner: BANNER })
        pages[idOf(102)] = postPage(102, { banner: BANNER })
        const check = await handleArchiveMessage(
            { action: 'archive-posts-check', community: 'pics', ids: [idOf(103), idOf(102)], asked: true },
            fromPage(here),
        )
        expect(check).toMatchObject({ ok: true, verdicts: { [idOf(103)]: 'removed', [idOf(102)]: 'removed' } })
        const kept = await stored()
        expect(kept[idOf(103)]).toMatchObject({ removedAt: NOW + HOUR, how: 'thread' })
        expect(kept[idOf(102)].goneAt).toBeUndefined()
    })

    // Step 4d: a watched person's post goes on its author's deletion, a known
    // removal too, and so does one its page shows removed with its author
    // gone (finding 174)
    it('drops a watched person’s post when its person asks, a known removal under the deletion banner and one its page shows removed and then deleted', async () => {
        await load(feed(range(100, 105)))
        await markWatched('poster')
        await showPost(idOf(103), true, NOW + HOUR)
        pages[idOf(103)] = postPage(103, { author: '[deleted]', banner: BANNER })
        pages[idOf(102)] = postPage(102, { postTitle: STAND_IN, author: '[deleted]', banner: BANNER })
        const check = await handleArchiveMessage(
            { action: 'archive-posts-check', community: 'pics', ids: [idOf(103), idOf(102)], asked: true },
            fromPage(here),
        )
        expect(check).toMatchObject({ ok: true, verdicts: { [idOf(103)]: 'deleted', [idOf(102)]: 'deleted' }, copies: [] })
        const kept = await stored()
        expect(idOf(103) in kept).toBe(false)
        expect(idOf(102) in kept).toBe(false)
        expect(kept[idOf(101)]).toMatchObject({ watched: true })
    })

    // Step 4: a post kept only while watching its author, which the person
    // never read, is drawn only once known removed (findings 118 and 126)
    it('holds apart a missing post kept only while watching: neither drawn nor counted, checked after the copies drawn, red once its check reads it removed, and its banner alone or deletion unsaid', async () => {
        await keepPosts([record(104)], 'new')
        await keepPosts([record(103), record(102), record(101)], 'watch')
        holdPages()
        pages = {
            [idOf(104)]: postPage(104, { postTitle: STAND_IN }),
            [idOf(103)]: postPage(103, { postTitle: STAND_IN }),
            [idOf(102)]: postPage(102, { banner: BANNER }),
            [idOf(101)]: postPage(101, { author: '[deleted]', banner: BANNER }),
        }
        await load(feed([105, 100]), { wait: 500 })
        expect(order()).toEqual([idOf(105), `copy ${idOf(104)}`, idOf(100)])
        expect(sentOf('archive-posts-show').flatMap(m => m.ids)).toEqual([idOf(104)])
        expect(noteText()).toContain("1 post you read in this stretch of r/pics isn't listed now")
        // After the copy drawn, within the load's 3: the newest held apart
        expect(sentOf('archive-posts-check')).toEqual([
            { action: 'archive-posts-check', community: 'pics', ids: [104, 103, 102].map(idOf), asked: false },
        ])
        await answerUntil(3)
        expect(order()).toEqual([idOf(105), `copy ${idOf(104)}`, `copy ${idOf(103)}`, idOf(100)])
        expect(labelOf(103)).toBe('Removed by moderators')
        expect(noteText()).toContain("2 posts kept in this browser aren't listed in this stretch of r/pics now")
        expect(noteText()).toContain("Reddit's pages say moderators removed 2 posts.")
        expect(noteText()).not.toContain("doesn't say by whom")
        // The next load reads the last: its author's deletion, unsaid
        vi.setSystemTime(NOW + HOUR)
        await load(feed([105, 100]), { wait: 500 })
        await answerUntil(4)
        expect(requests).toEqual([104, 103, 102, 101].map(idOf))
        expect(order()).toEqual([idOf(105), `copy ${idOf(104)}`, `copy ${idOf(103)}`, idOf(100)])
        expect(noteText()).not.toContain('deleted by its author')
        const kept = await stored()
        expect(idOf(101) in kept).toBe(false)
        // Reddit's banner alone, recorded as for any post, drawn nowhere
        expect(kept[idOf(102)]).toMatchObject({ goneAt: expect.any(Number), how: 'check', profileOnly: 'watch' })
    })

    it('says nothing of a post kept only while watching that its check finds still on Reddit', async () => {
        await keepPosts([record(103)], 'watch')
        pages[idOf(103)] = postPage(103)
        await load(feed([105, 100]))
        expect(requests).toEqual([idOf(103)])
        expect(copies()).toEqual([])
        expect(note()).toBeUndefined()
    })

    it('asks no check of a post kept only while watching that a check read today', async () => {
        await keepPosts([record(103), record(102)], 'watch')
        await recordPostChecks('pics', { [idOf(103)]: 'unknown' }, NOW)
        await load(feed([105, 100]))
        expect(sentOf('archive-posts-check').map(m => m.ids)).toEqual([[idOf(102)]])
    })

    it('puts up no note for a check of posts kept only while watching alone that Reddit doesn’t answer', async () => {
        await keepPosts([record(103)], 'watch')
        globalThis.fetch = vi.fn(async url => {
            requests.push(pageIdOf(url))
            return res(500, '')
        })
        await load(feed([105, 100]))
        expect(requests).toEqual([idOf(103)])
        expect(copies()).toEqual([])
        expect(note()).toBeUndefined()
        // A copy drawn, the same answer: the note says why
        await keepPosts([record(104)], 'new')
        vi.setSystemTime(NOW + 2 * DAY)
        await load(feed([105, 100]))
        expect(copies()).toHaveLength(1)
        expect(noteText()).toContain("Reddit didn't answer")
    })

    it('judges nothing on a moderator’s view, nor a list it can’t read whole or one past the address’s after=', async () => {
        await load(feed(range(100, 108)))
        vi.setSystemTime(NOW + HOUR)
        const before = sentOf('archive-posts-gaps').length
        const menu = '<shreddit-post-mod-actions-menu mod-mode></shreddit-post-mod-actions-menu>'
        const moderated = postsFeed([card(108), card(105).replace('</shreddit-post>', `${menu}</shreddit-post>`)])
        await load(moderated)
        // A card with no time, cards out of order, another community's
        await load(postsFeed([card(108), card(105, { created: undefined }), card(100)]))
        await load(postsFeed([card(105), card(108), card(100)]))
        await load(postsFeed([card(108), card(105, { subreddit: 'news' }), card(100)]))
        // Older than the address's after= only: P4's link to an older stretch
        await load(feed([107, 105, 100]), { search: `?after=${idOf(107)}` })
        expect(sentOf('archive-posts-gaps').length).toBe(before)
        expect(copies()).toEqual([])
        await load(feed([106, 104, 100]), { search: `?after=${idOf(107)}` })
        expect(sentOf('archive-posts-gaps').length).toBe(before + 1)
        expect(copies().map(copy => copy.id)).toEqual([105, 103, 102, 101].map(idOf))
    })

    it('takes a copy down when it’s forgotten, or dropped in another tab, never leaving a tombstone', async () => {
        await load(feed(range(100, 105)))
        vi.setSystemTime(NOW + HOUR)
        await load(feed([105, 104, 101, 100]))
        expect(copies().map(copy => copy.id)).toEqual([idOf(103), idOf(102)])
        tell({ action: 'archive-forgotten', ids: [idOf(103)] })
        expect(copies().map(copy => copy.id)).toEqual([idOf(102)])
        tell({ action: 'archive-dropped', ids: [idOf(102)] })
        expect(copies()).toEqual([])
        expect(document.querySelectorAll('.rev-inserted-comment, .rev-kept-copy')).toHaveLength(0)
        expect(noteText()).not.toContain("aren't listed now")
    })

    it(`shares the hour’s ${LISTING_CHECKS_PER_HOUR} checks with communities’ comment pages, and says so`, async () => {
        await load(feed(range(100, 105)))
        // A comment page's checks spent 9 of the hour
        const comments = range(1, 9).map(n => `t1_c${n}`)
        await keepComments(
            comments.map(id => ({
                id,
                post: POST,
                parent: '',
                subreddit: 'pics',
                author: 'someone',
                created: NOW - HOUR,
                html: '<p>Words</p>',
                seen: NOW - MINUTE,
            })),
        )
        for (const id of comments) pages[id] = commentPage(id, { kind: 'removed' })
        const listing = 'https://old.reddit.com/r/pics/comments/'
        expect(
            await handleArchiveMessage(
                { action: 'archive-listing-check', community: 'pics', ids: comments },
                fromPage(listing, 6),
            ),
        ).toMatchObject({ ok: true, later: [] })
        vi.setSystemTime(NOW + 30 * MINUTE)
        for (const n of [104, 103, 102]) pages[idOf(n)] = postPage(n, { postTitle: STAND_IN })
        await load(feed([105, 101, 100]))
        expect(requests.filter(id => id.startsWith('t3_'))).toEqual([idOf(104)])
        expect(noteText()).toContain(
            "Communities' comment pages and new posts, and profile pages, share at most 10 checks an hour, so further checks wait for a later visit.",
        )
    })
})

describe('a community’s new posts on old reddit, read again', () => {
    beforeEach(setUpPage)
    afterEach(tearDownPage)
    const OLD = { host: 'old.reddit.com' }
    const promoted = thing(50, { promoted: true })

    it('judges its list by the server’s render line, its promoted post no part of it, and puts back what it no longer lists', async () => {
        await load(oldPage([105, 104, promoted, 103, 102, 101, 100]), OLD)
        expect(Object.keys(await stored())).toHaveLength(6)
        vi.setSystemTime(NOW + 2 * HOUR)
        pages[idOf(103)] = postPage(103, { postTitle: STAND_IN })
        // Rendered an hour before it was read
        await load(oldPage([105, 104, promoted, 102, 101, 100], NOW + HOUR), OLD)
        expect(sentOf('archive-posts-gaps').at(-1)).toMatchObject({
            listed: [105, 104, 102, 101, 100].map(stretch),
            renderedAt: NOW + HOUR,
        })
        expect(order()).toEqual([105, 104, 50].map(idOf).concat([`copy ${idOf(103)}`, ...[102, 101, 100].map(idOf)]))
        expect(requests).toEqual([idOf(103)])
        expect(labelOf(103)).toBe('Removed by moderators')
        // Kept from old reddit's list, it has no text: its title alone, and nothing to fold
        expect(copyOf(103).text).toContain(titleOf(103))
        expect(rootOf(copyOf(103).host).querySelector('.fold')).toBeNull()
        expect(noteText()).toContain("1 post you read in this stretch of r/pics isn't listed now")
    })

    it('judges nothing without the render line', async () => {
        await load(oldPage([105, 104, 103, 102]), OLD)
        const before = sentOf('archive-posts-gaps').length
        vi.setSystemTime(NOW + HOUR)
        await load(oldPostsPage([105, 104, 102].map(n => thing(n))), OLD)
        expect(sentOf('archive-posts-gaps')).toHaveLength(before)
        expect(copies()).toEqual([])
    })

    it('checks nothing on its own in a private community, though a click still reads', async () => {
        const privately = (ns, rendered) => oldPage(ns, rendered, { type: 'private' })
        await load(privately(range(100, 104)), OLD)
        vi.setSystemTime(NOW + HOUR)
        pages[idOf(102)] = postPage(102, { postTitle: STAND_IN })
        await load(privately([104, 103, 101, 100]), OLD)
        expect(labelOf(102)).toBe('Removed or deleted')
        expect(requests).toEqual([])
        expect(noteText()).not.toContain('checked')
        buttonOf(102).click()
        await run(1000)
        expect(requests).toEqual([idOf(102)])
        expect(labelOf(102)).toBe('Removed by moderators')
    })
})
