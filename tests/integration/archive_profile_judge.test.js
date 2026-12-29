// Step 4 of SUBREDDIT-REMOVALS-PLAN-2026-12.md, its second part: a person's
// comments tab, and their posts tab sorted new, read again
// (archive-profile-judge.ts). Each arrival of cards is judged by time, by the
// person instead of a community (archive-store.ts profileGaps): a tab's first
// page up to when it came, one card enough, and each batch Reddit's script
// adds strictly between its ends, never the seams, nor what Back puts back.
// What it no longer lists goes back among the cards, checked by its own page,
// 3 for a load or a new feed and all its batches, with the background
// (archive-background.ts) and a fake IndexedDB, on pages built from the Phase
// 0 saves' structure (../reddit-markup.js). Names, ids and words are made up.
// Nothing here reads Reddit.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { parseHTML, DOMParser } from 'linkedom'
import browserMock, { __resetStorage, __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { res } from '../mocks/responses.js'
import {
    POST,
    OTHER_POST,
    OTHER_THREAD,
    comment,
    commentPage,
    isoSecond,
    listed,
    oldPost,
    oldProfilePage,
    oldThread,
    postElement,
    postsFeed,
    profileBatch,
    profileComment,
    profileFeed,
    profilePost,
    thread,
} from '../reddit-markup.js'
import { ARCHIVE_SETTINGS_KEY } from '../../src/src/storage'
import { LISTED_AFTER_MS, MAX_GAPS, SEND_EVERY_MS } from '../../src/src/archive-messages'
import {
    archiveSettingsChanged,
    handleArchiveMessage,
    _resetArchiveBackground,
} from '../../src/src/archive-background'
import { _resetArchiveCheck, _checkPace } from '../../src/src/archive-check'
import { _wwwRouteTiming } from '../../src/src/www-fetcher'
import {
    closeArchiveStore,
    dropCopies,
    keepComments,
    keepPosts,
    markChecked,
    markLive,
    profileGaps,
    recordProfilePostChecks,
    showCopies,
    showPost,
} from '../../src/src/archive-store'

const { startArchive, _resetArchivePage } = await import('../../src/src/archive-page')

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const NOW = Date.UTC(2026, 11, 5, 12)
const OWNER = 'someone'
const COMMENTS_TAB = `/user/${OWNER}/comments/`
const POSTS_TAB = `/user/${OWNER}/submitted/`
const BY_NEW = '?sort=new'
// The person's nth comment and nth post, a minute apart from ten hours before
// NOW, each id rising with its time, as Reddit's do
const BASE = NOW - 10 * HOUR
const idOf = n => `t1_p${n.toString(36).padStart(4, '0')}`
const postIdOf = n => `t3_q${n.toString(36).padStart(4, '0')}`
const timeOf = n => BASE + n * MINUTE
const wordsOf = n => `Words of ${idOf(n)}`
const titleOf = n => `The post ${postIdOf(n)}`
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => to - i)
const STAND_IN = '[ Removed by moderator ]'
// The banner on a post Reddit's filters removed, its title kept (reddit.md, 11-04)
const BANNER = 'Post is awaiting moderator approval.'

const freshStore = async () => {
    closeArchiveStore()
    await new Promise(resolve => {
        const r = indexedDB.deleteDatabase('personal-archive')
        r.onsuccess = r.onerror = r.onblocked = resolve
    })
}
// Everything in one of the store's stores: none before anything was kept,
// when the store isn't made yet, and none is made here
const stored = async name => {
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
        return Object.fromEntries(all.map(item => [item.id, item]))
    } finally {
        db.close()
    }
}

// --- The store ---

// As a profile page sends them, each read a minute after it was posted
const record = (n, changes = {}) => ({
    id: idOf(n),
    post: POST,
    parent: '',
    subreddit: 'pics',
    author: OWNER,
    created: timeOf(n),
    html: `<p>${wordsOf(n)}</p>`,
    seen: timeOf(n) + MINUTE,
    ...changes,
})
const postRecord = (n, changes = {}) => ({
    id: postIdOf(n),
    subreddit: 'pics',
    author: OWNER,
    created: timeOf(n),
    title: titleOf(n),
    html: `<p>Text of ${postIdOf(n)}</p>`,
    seen: timeOf(n) + MINUTE,
    ...changes,
})
const keep = records => keepComments(records, new Map(), 'profile')
const stretch = n => ({ id: idOf(n), created: timeOf(n) })
const postStretch = n => ({ id: postIdOf(n), created: timeOf(n) })
const gapIds = async (kind, listed, renderedAt, first = false, author = OWNER) =>
    (await profileGaps(author, kind, listed, renderedAt, first)).map(gap => gap.id)

describe('what a person’s tab no longer lists (profileGaps)', () => {
    beforeEach(freshStore)
    afterEach(() => closeArchiveStore())

    it('names a comment of theirs posted strictly inside a batch’s stretch, leaving out each end’s second, newest first', async () => {
        await keep([
            ...range(100, 110).map(n => record(n)),
            record(1, { id: 't1_oldsec', created: timeOf(100) + 500 }),
            record(2, { id: 't1_newsec', created: timeOf(110) + 500 }),
        ])
        expect(await gapIds('comments', [stretch(110), stretch(100)], NOW)).toEqual(range(101, 109).map(idOf))
        // A batch of one card has no stretch
        expect(await gapIds('comments', [stretch(105)], NOW)).toEqual([])
    })

    it('runs a tab’s first page from its oldest card up to 5 minutes before it came, past its newest, one card enough', async () => {
        await keep([...range(100, 110).map(n => record(n)), record(3, { id: 't1_samesec', created: timeOf(105) + 500 })])
        // Their newest five missing: the first page lists 105 alone
        expect(await gapIds('comments', [stretch(105)], NOW, true)).toEqual(range(106, 110).map(idOf))
        // Come at 108's time and 5 minutes: 109 and 110 were too new to be missed
        expect(await gapIds('comments', [stretch(105)], timeOf(108) + LISTED_AFTER_MS, true)).toEqual(
            range(106, 108).map(idOf),
        )
    })

    it('names only what was posted at least 5 minutes before the arrival, and nothing read at or after it', async () => {
        await keep(range(100, 110).map(n => record(n)))
        expect(await gapIds('comments', [stretch(110), stretch(100)], timeOf(106) + LISTED_AFTER_MS)).toEqual(
            range(101, 106).map(idOf),
        )
        // Read since, in this tab or another: the arrival was behind, not missing it
        await keep([record(104, { seen: NOW + HOUR })])
        expect(await gapIds('comments', [stretch(110), stretch(100)], NOW + HOUR)).toEqual(
            [109, 108, 107, 106, 105, 103, 102, 101].map(idOf),
        )
    })

    it('names only the person’s own, in any case, of the tab’s kind, and none a check found live until a removal shows', async () => {
        await keep([
            ...range(100, 104).map(n => record(n)),
            record(102, { id: 't1_other', author: 'someoneelse', created: timeOf(102) + 2 * SECOND }),
        ])
        await keepPosts([postRecord(103)], 'profile')
        await markLive(POST, [idOf(103)], NOW)
        expect(await gapIds('comments', [stretch(104), stretch(100)], NOW + HOUR, false, 'SomeOne')).toEqual([
            idOf(102),
            idOf(101),
        ])
        await showCopies(POST, [idOf(103)], NOW + HOUR, 'thread')
        expect(await gapIds('comments', [stretch(104), stretch(100)], NOW + 2 * HOUR)).toEqual(
            range(101, 103).map(idOf),
        )
        // Their posts tab names their post alone
        expect(await gapIds('posts', [postStretch(104), postStretch(100)], NOW + HOUR)).toEqual([postIdOf(103)])
    })

    it('says which it knows removed and by whom, and which a post was seen under the banner alone, never an author’s deletion', async () => {
        await keep(range(100, 105).map(n => record(n)))
        // 101's reply, read on its thread, holds 101 up as a bare record
        await keepComments([record(200, { id: 't1_reply', parent: idOf(101), author: 'replier' })])
        await dropCopies(POST, [idOf(101), idOf(102)])
        await showCopies(POST, [idOf(104)], NOW, 'thread', new Map([[idOf(104), true]]))
        await showCopies(POST, [idOf(103)], NOW, 'check')
        // Each read only on the profile page, as the page holds apart one
        // kept only while watching (heldApart)
        const visit = { profileOnly: 'visit' }
        expect(await profileGaps(OWNER, 'comments', [stretch(105), stretch(100)], NOW + HOUR, false)).toEqual([
            { id: idOf(104), created: timeOf(104), post: POST, removedAt: NOW, byReddit: true, ...visit },
            { id: idOf(103), created: timeOf(103), post: POST, removedAt: NOW, ...visit },
        ])
        await keepPosts(
            range(100, 105).map(n => postRecord(n)),
            'profile',
        )
        await recordProfilePostChecks(
            OWNER,
            { [postIdOf(104)]: 'reddit', [postIdOf(103)]: 'removed', [postIdOf(102)]: 'unknown' },
            NOW,
        )
        // A thread page's banner alone
        await showPost(postIdOf(101), false, NOW)
        expect(await profileGaps(OWNER, 'posts', [postStretch(105), postStretch(100)], NOW + HOUR, false)).toEqual([
            { id: postIdOf(104), created: timeOf(104), checkedAt: NOW, removedAt: NOW, byReddit: true, ...visit },
            { id: postIdOf(103), created: timeOf(103), checkedAt: NOW, removedAt: NOW, ...visit },
            { id: postIdOf(102), created: timeOf(102), checkedAt: NOW, ...visit },
            { id: postIdOf(101), created: timeOf(101), held: true, ...visit },
        ])
    })

    it(`answers at most ${MAX_GAPS}, the newest`, async () => {
        await keep(range(100, 305).map(n => record(n)))
        const gaps = await gapIds('comments', [stretch(305), stretch(100)], NOW + 2 * HOUR)
        expect(gaps).toHaveLength(MAX_GAPS)
        expect(gaps[0]).toBe(idOf(304))
    })
})

// --- The page, with the background ---

// Reddit's answer for each comment's and post's own page, by id; and each page
// asked for
let pages, requests
const pageIdOf = url => {
    const comment = String(url).match(/\/comment\/([a-z0-9]+)\//)
    return comment ? `t1_${comment[1]}` : `t3_${(String(url).match(/\/comments\/([a-z0-9]+)\/the_post_t3_\1\//) || [])[1]}`
}
const answer = url => {
    requests.push(pageIdOf(url))
    const page = pages[pageIdOf(url)]
    return page === undefined ? res(404, 'nothing here') : res(200, page, 'text/html; charset=utf-8')
}
const removedPage = n => commentPage(idOf(n), { kind: 'removed' })
const postPage = (n, options = {}) => postElement(postIdOf(n), { author: OWNER, postTitle: titleOf(n), ...options })
// Each page held until answered, so what a load shows before its checks end
// can be seen: pages answered until count have gone out
let answering
const holdPages = () => {
    answering = []
    globalThis.fetch = vi.fn(url => new Promise(resolve => answering.push(() => resolve(answer(url)))))
}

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
const answerUntil = async count => {
    for (let i = 0; i < 40 && (requests.length < count || answering.length); i++) {
        answering.splice(0).forEach(go => go())
        await run(200)
    }
}

// New reddit's cards, a comment's with its words and a post's with its text,
// and old reddit's things
const cardTime = ms => new Date(ms).toISOString().replace(/Z$/, '000+0000')
const card = (n, options = {}) =>
    profileComment(idOf(n), {
        author: OWNER,
        created: cardTime(timeOf(n)),
        text: wordsOf(n),
        title: 'A thread of theirs',
        ...options,
    })
const postCard = (n, options = {}) =>
    profilePost(postIdOf(n), {
        author: OWNER,
        postTitle: titleOf(n),
        created: new Date(timeOf(n)).toISOString(),
        text: `<p>Text of ${postIdOf(n)}</p>`,
        ...options,
    })
const feed = (ns, options) =>
    profileFeed(
        ns.map(n => card(n)),
        options,
    )
const postFeed = (ns, options) =>
    profileFeed(
        ns.map(n => postCard(n)),
        options,
    )
const thing = n => listed(idOf(n), timeOf(n), { author: OWNER, text: wordsOf(n), title: 'A thread of theirs' })
const postThing = n => oldPost(postIdOf(n), { author: OWNER, title: titleOf(n), created: timeOf(n) })
const oldPage = (things, rendered = Date.now()) => oldProfilePage(things, { rendered })
const OLD = { host: 'old.reddit.com' }

const fromTab = url => ({ tab: { id: 5, url, incognito: false, cookieStoreId: 'firefox-default' }, frameId: 0, url })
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
    { host = 'www.reddit.com', path = COMMENTS_TAB, search = '', wait = SEND_EVERY_MS + 500 } = {},
) => {
    _resetArchivePage()
    here = `https://${host}${path}${search}`
    Object.defineProperty(performance, 'timeOrigin', { value: Date.now(), configurable: true })
    tabListeners = []
    browserMock.runtime.sendMessage = async message => {
        sent.push(structuredClone(message))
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
    stubPage()
    await startArchive(newReddit)
    await run(wait)
}
// New reddit's next page within the document: its address, then what its
// main holds, as HTML or the nodes Back puts back
const moveWithin = async (path, search, content) => {
    here = `https://www.reddit.com${path}${search}`
    Object.assign(window.location, { pathname: path, search, href: here })
    const main = document.querySelector('main')
    main.replaceChildren()
    if (typeof content === 'string') main.innerHTML = content
    else main.append(...content)
    await startArchive(true)
    await run(SEND_EVERY_MS + 500)
}
// A batch Reddit's script adds as the person scrolls, in the place of the
// feed's load-after placeholder
const addBatch = async (cards, options) => {
    const box = document.createElement('div')
    box.innerHTML = profileBatch(cards, options)
    const partial = document.querySelector('faceplate-partial[slot="load-after"]')
    if (partial) partial.replaceWith(...box.childNodes)
    else document.querySelector('shreddit-feed').append(...box.childNodes)
    await run(2000)
}
// The archive's switches changed in options, as the background hears it
const switchTo = async changes => {
    const oldValue = __getLocalStorage()[ARCHIVE_SETTINGS_KEY]
    const newValue = { ...oldValue, ...changes }
    __getLocalStorage()[ARCHIVE_SETTINGS_KEY] = newValue
    archiveSettingsChanged({ [ARCHIVE_SETTINGS_KEY]: { oldValue, newValue } })
    await run(SEND_EVERY_MS + 500)
}
const sentOf = action => sent.filter(m => m.action === action)
const gapsAsked = () => sentOf('archive-profile-gaps').length
const tell = message => tabListeners.forEach(listener => listener(structuredClone(message)))

// The note and the copies sit in closed shadow roots, each kept as it's made
const rootOf = host => roots.get(host)
const note = () => [...roots].find(([host]) => host.className === 'rev-archive-note' && host.isConnected)?.[1]
const noteText = () => note()?.querySelector('.note')?.textContent || ''
// The copies placed among the cards, each with its item's id as its words or
// title say it
const copies = () =>
    [...document.querySelectorAll('.rev-inserted-comment')].map(at => {
        const host = at.querySelector(':scope > .rev-kept-copy')
        const text = rootOf(host)?.querySelector('.copy')?.textContent || ''
        return { at, host, text, id: (text.match(/(?:Words of|The post) (t[13]_[pq][a-z0-9]{4})/) || [])[1] }
    })
const copyIds = () => copies().map(copy => copy.id)
const copyOf = id => copies().find(copy => copy.id === id)
const partOf = (id, part) => rootOf(copyOf(id)?.host)?.querySelector(part)
const labelOf = id => partOf(id, '.label')?.textContent
const asideOf = id => partOf(id, '.aside')?.textContent
const buttonOf = id => partOf(id, '.check')
// What the list shows, in order, its observers' and batches' cards in theirs:
// each item by its id, each copy as "copy" and its id
const order = () => {
    const shown = []
    const walk = parent => {
        for (const child of parent.children) {
            if (child.localName === 'article') {
                const item = child.firstElementChild
                shown.push(item.getAttribute('comment-id') || item.getAttribute('id'))
            } else if (child.classList.contains('thing')) shown.push(child.getAttribute('data-fullname'))
            else if (child.classList.contains('rev-inserted-comment')) {
                shown.push(`copy ${copies().find(copy => copy.at === child)?.id}`)
            } else walk(child)
        }
    }
    walk(document.querySelector('shreddit-feed') || document.querySelector('#siteTable'))
    return shown
}
const copyAt = id => `copy ${id}`

const setUpPage = async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: NOW })
    __resetStorage(
        {},
        { last_logged_in_user: 'me', [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: 0, profiles: true } },
    )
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
    // What the background tells Reddit's tabs reaches this one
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

describe('a person’s comments tab on new reddit, read again', () => {
    beforeEach(setUpPage)
    afterEach(tearDownPage)

    it('puts back the comments it no longer lists among its cards, a known removal red and the rest grey, and checks 3 at once', async () => {
        await load(feed(range(100, 109)))
        expect(Object.keys(await stored('comments'))).toHaveLength(10)
        // A thread page showed 104's removal since
        await showCopies(POST, [idOf(104)], NOW + HOUR, 'thread')
        vi.setSystemTime(NOW + 2 * HOUR)
        holdPages()
        pages = {
            [idOf(107)]: removedPage(107),
            [idOf(106)]: commentPage(idOf(106)),
            [idOf(102)]: commentPage(idOf(102), { author: '[unavailable]' }),
        }
        await load(feed([109, 108, 105, 103, 101, 100]), { wait: 500 })
        // Judged as a first page, from its oldest up to when it came
        expect(sentOf('archive-profile-gaps').at(-1)).toEqual({
            action: 'archive-profile-gaps',
            owner: OWNER,
            kind: 'comments',
            listed: [109, 108, 105, 103, 101, 100].map(stretch),
            renderedAt: NOW + 2 * HOUR,
            first: true,
        })
        expect(order()).toEqual([
            idOf(109),
            idOf(108),
            copyAt(idOf(107)),
            copyAt(idOf(106)),
            idOf(105),
            copyAt(idOf(104)),
            idOf(103),
            copyAt(idOf(102)),
            idOf(101),
            idOf(100),
        ])
        // Each copy its comment's, its place before the next card's <article>
        expect(copyOf(idOf(106)).at.nextElementSibling.localName).toBe('article')
        expect(copyOf(idOf(107)).text).toContain(wordsOf(107))
        expect(labelOf(idOf(104))).toBe('Removed by moderators')
        expect(buttonOf(idOf(104)).hidden).toBe(true)
        for (const n of [107, 106, 102]) {
            expect(labelOf(idOf(n))).toBe('Removed or deleted')
            expect(asideOf(idOf(n))).toBe('Checking which…')
        }
        // Read only on the profile, which its detail line says
        expect(partOf(idOf(107), '.detail').title).toContain("when you read it on u/someone's profile")
        // The note sits above the feed
        expect(document.querySelector('.rev-archive-note').nextElementSibling.localName).toBe('shreddit-feed')
        expect(noteText()).toContain("4 comments you read on u/someone's profile aren't listed now")
        expect(noteText()).toContain('Your copies are back in their places.')
        expect(noteText()).toContain("Reddit's page says moderators removed 1 comment.")
        expect(noteText()).toContain('The other 3 are checked a few at a time as you browse.')
        // The page's own checks: 3 a load, in one ask, the newest first
        expect(sentOf('archive-profile-check')).toEqual([
            {
                action: 'archive-profile-check',
                owner: OWNER,
                kind: 'comments',
                ids: [107, 106, 102].map(idOf),
                asked: false,
            },
        ])
        await answerUntil(3)
        expect(requests).toEqual([107, 106, 102].map(idOf))
        expect(labelOf(idOf(107))).toBe('Removed by moderators')
        // Found live: down, and out of the count
        expect(copyOf(idOf(106))).toBeUndefined()
        expect(labelOf(idOf(102))).toBe('Removed or deleted')
        expect(asideOf(idOf(102))).toBe("Reddit's page didn't say which.")
        expect(noteText()).toContain("3 comments you read on u/someone's profile aren't listed now")
        expect(noteText()).toContain("Reddit's pages say moderators removed 2 comments.")
        expect(noteText()).toContain('1 comment is still on Reddit, so its copy is gone.')
        expect(noteText()).toContain("For 1 comment, Reddit's page didn't say which.")
        const kept = await stored('comments')
        expect(kept[idOf(107)]).toMatchObject({ removedAt: expect.any(Number), how: 'check' })
        expect(kept[idOf(106)].liveAt).toEqual(expect.any(Number))
        // A click reads it next, outside the load's 3: its author deleted it
        pages[idOf(102)] = commentPage(idOf(102), { kind: 'deleted' })
        buttonOf(idOf(102)).click()
        expect(asideOf(idOf(102))).toBe('Checking which…')
        await answerUntil(4)
        expect(sentOf('archive-profile-check').at(-1)).toEqual({
            action: 'archive-profile-check',
            owner: OWNER,
            kind: 'comments',
            ids: [idOf(102)],
            asked: true,
        })
        expect(document.body.innerHTML + copies().map(copy => copy.text)).not.toContain(wordsOf(102))
        expect(noteText()).toContain("2 comments you read on u/someone's profile aren't listed now")
        expect(noteText()).toContain('1 comment was deleted by its author, so its copy is gone.')
        expect(idOf(102) in (await stored('comments'))).toBe(false)
        // The note's link opens the whole removals page, whose copies are of many communities
        const link = [...note().querySelectorAll('a')].find(a => a.textContent === 'removed posts and comments you read')
        link.click()
        await run(500)
        expect(sentOf('archive-open-removals')).toEqual([{ action: 'archive-open-removals' }])
    })

    // Step 4: a comment kept only while watching them, which the person never
    // read, is drawn only once known removed (findings 118 and 126)
    it('holds apart a missing comment kept only while watching them: neither drawn nor counted, checked after the copies drawn, red once its check reads it removed, and its deletion unsaid', async () => {
        await keep([record(104)])
        await keepComments([record(103), record(102), record(101)], new Map(), 'watch')
        vi.setSystemTime(NOW + HOUR)
        holdPages()
        pages = {
            [idOf(104)]: removedPage(104),
            [idOf(103)]: removedPage(103),
            [idOf(102)]: commentPage(idOf(102), { kind: 'deleted' }),
        }
        await load(feed([105, 100]), { wait: 500 })
        expect(order()).toEqual([idOf(105), copyAt(idOf(104)), idOf(100)])
        expect(sentOf('archive-profile-show').flatMap(m => m.ids)).toEqual([idOf(104)])
        expect(noteText()).toContain("1 comment you read on u/someone's profile isn't listed now")
        // After the copy drawn, within the load's 3: the newest held apart
        expect(sentOf('archive-profile-check')).toEqual([
            {
                action: 'archive-profile-check',
                owner: OWNER,
                kind: 'comments',
                ids: [104, 103, 102].map(idOf),
                asked: false,
            },
        ])
        await answerUntil(3)
        expect(order()).toEqual([idOf(105), copyAt(idOf(104)), copyAt(idOf(103)), idOf(100)])
        expect(labelOf(idOf(103))).toBe('Removed by moderators')
        expect(partOf(idOf(103), '.detail').title).toContain('while watching u/someone')
        expect(noteText()).toContain("2 comments kept in this browser aren't listed on u/someone's profile now")
        expect(noteText()).toContain("Reddit's pages say moderators removed 2 comments.")
        expect(noteText()).not.toContain('deleted by its author')
        expect(document.body.innerHTML + copies().map(copy => copy.text)).not.toContain('Deleted by its author')
        expect(idOf(102) in (await stored('comments'))).toBe(false)
        // Not reached in the load's 3, and never drawn meanwhile
        expect(requests).toEqual([104, 103, 102].map(idOf))
        expect(copyOf(idOf(101))).toBeUndefined()
    })

    it('says nothing of a comment kept only while watching them that its check finds still on Reddit', async () => {
        await keepComments([record(103)], new Map(), 'watch')
        vi.setSystemTime(NOW + HOUR)
        pages[idOf(103)] = commentPage(idOf(103))
        await load(feed([105, 100]))
        expect(requests).toEqual([idOf(103)])
        expect(copies()).toEqual([])
        expect(note()).toBeUndefined()
    })

    it('asks no check of a comment kept only while watching them that a check read today', async () => {
        await keepComments([record(103), record(102)], new Map(), 'watch')
        vi.setSystemTime(NOW + HOUR)
        await markChecked(POST, [idOf(103)], NOW)
        await load(feed([105, 100]))
        expect(sentOf('archive-profile-check').map(m => m.ids)).toEqual([[idOf(102)]])
    })

    it('puts up no note for a check of comments kept only while watching them alone that Reddit doesn’t answer', async () => {
        await keepComments([record(103)], new Map(), 'watch')
        vi.setSystemTime(NOW + HOUR)
        globalThis.fetch = vi.fn(async url => {
            requests.push(pageIdOf(url))
            return res(500, '')
        })
        await load(feed([105, 100]))
        expect(requests).toEqual([idOf(103)])
        expect(copies()).toEqual([])
        expect(note()).toBeUndefined()
        // A copy drawn, the same answer: the note says why
        await keep([record(104)])
        vi.setSystemTime(NOW + 48 * HOUR)
        await load(feed([105, 100]))
        expect(copies()).toHaveLength(1)
        expect(noteText()).toContain("Reddit didn't answer")
    })

    it('runs a first page up to when it came: their newest comment missing, with one older listed', async () => {
        await load(feed([102, 101]))
        vi.setSystemTime(NOW + HOUR)
        pages[idOf(102)] = removedPage(102)
        await load(feed([101]))
        expect(order()).toEqual([copyAt(idOf(102)), idOf(101)])
        expect(labelOf(idOf(102))).toBe('Removed by moderators')
        expect(noteText()).toContain("1 comment you read on u/someone's profile isn't listed now")
        // Reddit lists nothing now: nothing to judge by
        const before = gapsAsked()
        await load(profileFeed([]))
        expect(gapsAsked()).toBe(before)
        expect(copies()).toEqual([])
    })

    it('judges each batch Reddit adds as the person scrolls on its own, never the seams, with no checks past the feed’s 3', async () => {
        await load(feed(range(100, 141)))
        vi.setSystemTime(NOW + 2 * HOUR)
        for (const n of [133, 120, 110, 105, 103, 102]) pages[idOf(n)] = removedPage(n)
        // Round 4's shape: a first page of 8, its last 3 in the load-more
        // observer, then 25 comments ending in the next batch's partial
        await load(feed(range(134, 141), { observed: 3, after: idOf(134) }))
        expect(copies()).toEqual([])
        const firstBatch = Date.now()
        const batch = range(106, 132).filter(n => n !== 120 && n !== 110)
        await addBatch(
            batch.map(n => card(n)),
            { observed: 3, after: idOf(106) },
        )
        expect(sentOf('archive-profile-gaps').slice(-2)).toEqual([
            expect.objectContaining({ listed: range(134, 141).map(stretch), renderedAt: NOW + 2 * HOUR, first: true }),
            expect.objectContaining({ listed: batch.map(stretch), renderedAt: firstBatch, first: false }),
        ])
        // 133, in the seam between the first page and the batch, is no arrival's
        const shown = [
            ...range(134, 141).map(idOf),
            ...range(121, 132).map(idOf),
            copyAt(idOf(120)),
            ...range(111, 119).map(idOf),
            copyAt(idOf(110)),
            ...range(106, 109).map(idOf),
        ]
        expect(order()).toEqual(shown)
        // The next batch: 105, in the seam above it, is no arrival's either
        await addBatch([104, 101, 100].map(n => card(n)))
        expect(order()).toEqual([...shown, idOf(104), copyAt(idOf(103)), copyAt(idOf(102)), idOf(101), idOf(100)])
        // The feed's 3, shared by its batches: 102 waits for a later visit
        expect(requests).toEqual([120, 110, 103].map(idOf))
        for (const n of [120, 110, 103]) expect(labelOf(idOf(n))).toBe('Removed by moderators')
        expect(labelOf(idOf(102))).toBe('Removed or deleted')
    })

    it('judges a posts tab’s last batch, with nothing after it, between its ends', async () => {
        await load(postFeed(range(100, 125)), { path: POSTS_TAB, search: BY_NEW })
        vi.setSystemTime(NOW + 2 * HOUR)
        pages[postIdOf(105)] = postPage(105, { postTitle: STAND_IN })
        await load(postFeed(range(116, 125), { after: postIdOf(116) }), { path: POSTS_TAB, search: BY_NEW })
        expect(copies()).toEqual([])
        // Round 4's shape: the tab's last 15, no partial after them
        const last = range(100, 115).filter(n => n !== 105)
        await addBatch(last.map(n => postCard(n)))
        expect(sentOf('archive-profile-gaps').at(-1)).toMatchObject({
            kind: 'posts',
            listed: last.map(postStretch),
            first: false,
        })
        expect(copyIds()).toEqual([postIdOf(105)])
        expect(requests).toEqual([postIdOf(105)])
        expect(labelOf(postIdOf(105))).toBe('Removed by moderators')
        expect(noteText()).toContain("1 post you read on u/someone's profile isn't listed now")
        // Its copy says where it was read, and shows its text
        expect(copyOf(postIdOf(105)).text).toContain(`Text of ${postIdOf(105)}`)
        expect(partOf(postIdOf(105), '.detail').title).toContain("when you read it on u/someone's profile")
    })

    it('reads their posts tab sorted new the same way, a first page with one older post listed', async () => {
        await load(postFeed([102, 101]), { path: POSTS_TAB, search: BY_NEW })
        vi.setSystemTime(NOW + HOUR)
        pages[postIdOf(102)] = postPage(102, { postTitle: STAND_IN })
        await load(postFeed([101]), { path: POSTS_TAB, search: BY_NEW })
        expect(sentOf('archive-profile-gaps').at(-1)).toMatchObject({
            owner: OWNER,
            kind: 'posts',
            listed: [postStretch(101)],
            first: true,
        })
        expect(order()).toEqual([copyAt(postIdOf(102)), postIdOf(101)])
        expect(requests).toEqual([postIdOf(102)])
        expect(labelOf(postIdOf(102))).toBe('Removed by moderators')
        expect((await stored('posts'))[postIdOf(102)]).toMatchObject({ removedAt: NOW + HOUR, how: 'check' })
    })

    it('says of a post under Reddit’s banner alone only that it’s removed, its notice not saying by whom', async () => {
        await load(postFeed([102, 101]), { path: POSTS_TAB, search: BY_NEW })
        vi.setSystemTime(NOW + HOUR)
        pages[postIdOf(102)] = postPage(102, { banner: BANNER })
        await load(postFeed([101]), { path: POSTS_TAB, search: BY_NEW })
        expect(requests).toEqual([postIdOf(102)])
        expect(labelOf(postIdOf(102))).toBe('Removed')
        expect(noteText()).toContain("1 post is removed: Reddit's notice doesn't say by whom.")
    })

    it('judges nothing on the posts tab with no sort, the overview, or another sort, though it keeps from them', async () => {
        await load(postFeed(range(100, 105)), { path: POSTS_TAB })
        await load(feed(range(100, 105)), { search: '?sort=top' })
        vi.setSystemTime(NOW + HOUR)
        await load(postFeed([105, 104, 101, 100]), { path: POSTS_TAB })
        await load(postFeed([105, 104, 101, 100]), { path: POSTS_TAB, search: '?sort=hot' })
        await load(feed([105, 104, 101, 100]), { search: '?sort=top' })
        await load(feed([105, 104, 101, 100]), { search: '?sort=controversial&t=all' })
        await load(profileFeed([card(105), postCard(104), card(101)]), { path: `/user/${OWNER}/` })
        expect(gapsAsked()).toBe(0)
        expect(copies()).toEqual([])
        expect(Object.keys(await stored('posts'))).toHaveLength(6)
        expect(Object.keys(await stored('comments'))).toHaveLength(6)
        // A list in some other order, as a post pinned first, nor a card of
        // another kind or person among them
        await load(postFeed([101, 105, 104, 100]), { path: POSTS_TAB, search: BY_NEW })
        await load(profileFeed([postCard(105), card(104), postCard(100)]), { path: POSTS_TAB, search: BY_NEW })
        await load(profileFeed([card(105), card(104), card(101, { author: 'someoneelse' }), card(100)]))
        expect(gapsAsked()).toBe(0)
        expect(copies()).toEqual([])
    })

    it('judges nothing Back puts back, only the batches added after, and each list a move within the document brings afresh', async () => {
        await load(feed(range(100, 110)))
        vi.setSystemTime(NOW + 2 * HOUR)
        for (const n of [108, 104]) pages[idOf(n)] = removedPage(n)
        await load(feed([110, 109, 107, 106], { after: idOf(106) }))
        expect(copyIds()).toEqual([idOf(108)])
        const before = gapsAsked()
        // To another thread, and Back: the left page's nodes, met already, its copy gone
        const left = [...document.querySelector('main').childNodes]
        await moveWithin(OTHER_THREAD, '', thread([comment('t1_x', { post: OTHER_POST })], { post: OTHER_POST }))
        expect(copies()).toEqual([])
        expect(note()).toBeUndefined()
        await moveWithin(COMMENTS_TAB, '', left)
        expect(gapsAsked()).toBe(before)
        expect(copies()).toEqual([])
        expect(noteText()).toBe('')
        // Nor when Reddit draws the restored feed's cards again
        const box = document.createElement('div')
        box.innerHTML = feed([110, 109, 107, 106], { after: idOf(106) })
        document.querySelector('shreddit-feed').replaceChildren(...box.firstElementChild.childNodes)
        await run(2000)
        expect(gapsAsked()).toBe(before)
        expect(copies()).toEqual([])
        // A batch Reddit adds to it after is judged on its own: 108 above it is no part of it
        await addBatch([105, 103, 102].map(n => card(n)))
        expect(gapsAsked()).toBe(before + 1)
        expect(copyIds()).toEqual([idOf(104)])
        // Sorted top within the document: a new feed, not judged, the last one's copies gone
        await moveWithin(COMMENTS_TAB, '?sort=top', feed([110, 100, 105]))
        expect(gapsAsked()).toBe(before + 1)
        expect(copies()).toEqual([])
        expect(note()).toBeUndefined()
        // And new again: a list Reddit fetched just then, its first page
        vi.setSystemTime(NOW + 3 * HOUR)
        await moveWithin(COMMENTS_TAB, BY_NEW, feed([110, 109, 107, 106]))
        expect(gapsAsked()).toBe(before + 2)
        expect(sentOf('archive-profile-gaps').at(-1)).toMatchObject({ renderedAt: NOW + 3 * HOUR, first: true })
        expect(order()).toEqual([idOf(110), idOf(109), copyAt(idOf(108)), idOf(107), idOf(106)])
    })

    it('judges no feed Back puts back that it showed while the page wasn’t kept, as the feed is as old as then', async () => {
        await switchTo({ profiles: false })
        const loadedAt = Date.now()
        await load(feed(range(100, 110)))
        const left = [...document.querySelector('main').childNodes]
        vi.setSystemTime(NOW + 5 * MINUTE)
        await moveWithin(OTHER_THREAD, '', thread([comment('t1_x', { post: OTHER_POST })], { post: OTHER_POST }))
        await switchTo({ profiles: true })
        // A comment of theirs posted after the list was drawn, read on its thread
        await keepComments([record(610, { parent: POST, seen: NOW + 20 * MINUTE })], new Map(), 'thread')
        const before = gapsAsked()
        vi.setSystemTime(NOW + 40 * MINUTE)
        await moveWithin(COMMENTS_TAB, '', left)
        expect(gapsAsked()).toBe(before)
        expect(copies()).toEqual([])
        // Kept, as read when they showed
        const kept = await stored('comments')
        expect(range(100, 110).map(n => kept[idOf(n)]?.firstSeen)).toEqual(range(100, 110).map(() => loadedAt))
    })

    it('judges the tab a click on a name and then its comments tab bring, its cards drawn after the address changed', async () => {
        await load(feed(range(100, 105)))
        vi.setSystemTime(NOW + HOUR)
        pages[idOf(103)] = removedPage(103)
        await load(thread([comment('t1_x', { author: OWNER, post: OTHER_POST })], { post: OTHER_POST }), {
            path: OTHER_THREAD,
        })
        const before = gapsAsked()
        // The person's name: their overview, never judged
        await moveWithin(`/user/${OWNER}/`, '', profileFeed([card(105), card(102)]))
        expect(gapsAsked()).toBe(before)
        // Their comments tab: the address first, then the feed
        await moveWithin(COMMENTS_TAB, '', '')
        const cameAt = Date.now()
        document.querySelector('main').innerHTML = feed([105, 104, 102, 101, 100])
        await run(2000)
        expect(sentOf('archive-profile-gaps').slice(before)).toEqual([
            expect.objectContaining({ listed: [105, 104, 102, 101, 100].map(stretch), renderedAt: cameAt, first: true }),
        ])
        expect(copyIds()).toEqual([idOf(103)])
        expect(labelOf(idOf(103))).toBe('Removed by moderators')
    })

    it('judges nothing it shows already as the profiles switch is turned on, only the batches that come after', async () => {
        await load(feed(range(100, 110)))
        vi.setSystemTime(NOW + 2 * HOUR)
        await switchTo({ profiles: false })
        await load(feed([110, 109, 107, 106], { after: idOf(106) }))
        expect(gapsAsked()).toBe(1)
        await switchTo({ profiles: true })
        expect(gapsAsked()).toBe(1)
        expect(copies()).toEqual([])
        await addBatch([105, 103, 102].map(n => card(n)))
        expect(gapsAsked()).toBe(2)
        expect(copyIds()).toEqual([idOf(104)])
        // Off again: the copies and the note go
        await switchTo({ profiles: false })
        expect(copies()).toEqual([])
        expect(note()).toBeUndefined()
    })

    it('judges nothing on a moderator’s view, nor on the reader’s own profile', async () => {
        await load(feed(range(100, 105)))
        vi.setSystemTime(NOW + HOUR)
        const menu = '<shreddit-post-mod-actions-menu mod-mode></shreddit-post-mod-actions-menu>'
        await load(menu + feed([105, 104, 101, 100]))
        expect(gapsAsked()).toBe(1)
        __getLocalStorage().last_logged_in_user = OWNER
        await load(feed([105, 104, 101, 100]))
        expect(gapsAsked()).toBe(1)
        expect(copies()).toEqual([])
    })

    it('takes a copy down when it’s forgotten, and leaves a comment’s tombstone where its author deleted it', async () => {
        await load(feed(range(100, 105)))
        vi.setSystemTime(NOW + HOUR)
        await load(feed([105, 104, 101, 100]))
        expect(copyIds()).toEqual([idOf(103), idOf(102)])
        tell({ action: 'archive-forgotten', ids: [idOf(103)] })
        expect(copyIds()).toEqual([idOf(102)])
        tell({ action: 'archive-dropped', ids: [idOf(102)] })
        const buried = copies().find(copy => copy.text.includes('Deleted by its author'))
        expect(buried).toBeDefined()
        expect(noteText()).not.toContain("aren't listed now")
        expect(noteText()).not.toContain("isn't listed now")
        // Gone with the judge
        await load(feed([105, 104, 101, 100]))
        expect(copies().filter(copy => copy.text.includes('Deleted by its author'))).toEqual([])
    })

    it('shares the hour’s checks with communities’ comment pages and new posts, and says so', async () => {
        await load(feed(range(100, 105)))
        // A comment page's checks spent 9 of the hour
        const others = range(1, 9).map(n => `t1_c${n}`)
        await keepComments(
            others.map(id => ({
                id,
                post: POST,
                parent: '',
                subreddit: 'pics',
                author: 'someoneelse',
                created: NOW - HOUR,
                html: '<p>Words</p>',
                seen: NOW - MINUTE,
            })),
        )
        for (const id of others) pages[id] = commentPage(id, { kind: 'removed' })
        const listing = 'https://old.reddit.com/r/pics/comments/'
        expect(
            await handleArchiveMessage(
                { action: 'archive-listing-check', community: 'pics', ids: others },
                { tab: { id: 6, url: listing }, frameId: 0, url: listing },
            ),
        ).toMatchObject({ ok: true, later: [] })
        vi.setSystemTime(NOW + 30 * MINUTE)
        for (const n of [104, 103, 102]) pages[idOf(n)] = removedPage(n)
        await load(feed([105, 101, 100]))
        expect(requests.filter(id => id.startsWith('t1_p'))).toEqual([idOf(104)])
        expect(noteText()).toContain(
            "Communities' comment pages and new posts, and profile pages, share at most 10 checks an hour, so further checks wait for a later visit.",
        )
    })
})

describe('a person’s profile on old reddit, read again', () => {
    beforeEach(setUpPage)
    afterEach(tearDownPage)

    it('judges the comments tab’s first page by the render line, and a later page strictly between its ends', async () => {
        await load(oldPage(range(100, 110).map(thing)), OLD)
        expect(Object.keys(await stored('comments'))).toHaveLength(11)
        vi.setSystemTime(NOW + 2 * HOUR)
        pages[idOf(108)] = removedPage(108)
        // Rendered an hour before it was read
        await load(oldPage([110, 109, 107, 106, 105].map(thing), NOW + HOUR), OLD)
        expect(sentOf('archive-profile-gaps').at(-1)).toMatchObject({
            kind: 'comments',
            listed: [110, 109, 107, 106, 105].map(stretch),
            renderedAt: NOW + HOUR,
            first: true,
        })
        expect(order()).toEqual([idOf(110), idOf(109), copyAt(idOf(108)), idOf(107), idOf(106), idOf(105)])
        expect(requests).toEqual([idOf(108)])
        expect(labelOf(idOf(108))).toBe('Removed by moderators')
        expect(document.querySelector('.rev-archive-note').nextElementSibling.id).toBe('siteTable')
        // The next page, past after=: strictly between its ends
        await load(oldPage([104, 102, 101].map(thing)), { ...OLD, search: `?count=25&after=${idOf(105)}` })
        expect(sentOf('archive-profile-gaps').at(-1)).toMatchObject({ listed: [104, 102, 101].map(stretch), first: false })
        expect(order()).toEqual([idOf(104), copyAt(idOf(103)), idOf(102), idOf(101)])
    })

    it('judges the posts tab sorted new, and nothing with no sort, without the render line, or a later page of one', async () => {
        await load(oldPage(range(100, 105).map(postThing)), { ...OLD, path: POSTS_TAB, search: BY_NEW })
        vi.setSystemTime(NOW + HOUR)
        await load(oldPage([105, 104, 102, 101, 100].map(postThing)), { ...OLD, path: POSTS_TAB })
        await load(oldProfilePage([105, 104, 102, 101, 100].map(postThing)), {
            ...OLD,
            path: POSTS_TAB,
            search: BY_NEW,
        })
        await load(oldPage([thing(101)]), { ...OLD, search: `?count=25&after=${idOf(102)}` })
        expect(gapsAsked()).toBe(1)
        expect(copies()).toEqual([])
        await load(oldPage([105, 104, 102, 101, 100].map(postThing)), { ...OLD, path: POSTS_TAB, search: BY_NEW })
        expect(gapsAsked()).toBe(2)
        // Kept from old reddit's list, it has no text: its title alone
        expect(order()).toEqual([postIdOf(105), postIdOf(104), copyAt(postIdOf(103)), postIdOf(102), postIdOf(101), postIdOf(100)])
        expect(copyOf(postIdOf(103)).text).toContain(titleOf(103))
    })
})

describe('a post card a moderator’s marks call removed', () => {
    beforeEach(setUpPage)
    afterEach(tearDownPage)

    // K2, and held low 172: a moderator's view marks the post itself
    it('is kept from neither a profile nor a community’s page of posts, and one marked approved is', async () => {
        const marked = n => postCard(n, { attributes: 'moderation-verdict="MOD_REMOVED"' })
        const approved = n => postCard(n, { attributes: 'moderation-verdict="MOD_APPROVED"' })
        await load(profileFeed([postCard(104), marked(103), approved(102)]), { path: POSTS_TAB })
        expect(Object.keys(await stored('posts')).sort()).toEqual([postIdOf(102), postIdOf(104)])
        await load(
            postsFeed([
                postElement(postIdOf(201), { card: true, author: 'poster', postTitle: 'A', attributes: 'moderation-verdict="MOD_REMOVED"' }),
                postElement(postIdOf(200), { card: true, author: 'poster', postTitle: 'B' }),
            ]),
            { path: '/r/pics/new/' },
        )
        expect(Object.keys(await stored('posts')).sort()).toEqual([postIdOf(102), postIdOf(104), postIdOf(200)])
    })
})

describe('what the background takes from a profile tab', () => {
    beforeEach(setUpPage)
    afterEach(tearDownPage)
    const ask = (message, url = `https://www.reddit.com${COMMENTS_TAB}`) => handleArchiveMessage(message, fromTab(url))
    const GAPS = { action: 'archive-profile-gaps', owner: OWNER, kind: 'comments', renderedAt: NOW }

    it('takes one item for a first page alone, the tab’s own kind, and answers nothing while profiles are off', async () => {
        await keep(range(100, 105).map(n => record(n)))
        expect(await ask({ ...GAPS, listed: [stretch(103)], first: true })).toEqual({
            ok: true,
            gaps: [105, 104].map(n => expect.objectContaining({ id: idOf(n) })),
            checks: true,
        })
        expect(await ask({ ...GAPS, listed: [stretch(103)], first: false })).toMatchObject({ ok: false })
        expect(await ask({ ...GAPS, listed: [stretch(103)] })).toMatchObject({ ok: false })
        expect(await ask({ ...GAPS, listed: [stretch(105), stretch(100)], first: 'yes' })).toMatchObject({ ok: false })
        expect(await ask({ ...GAPS, listed: [postStretch(103)], first: true })).toMatchObject({ ok: false })
        expect(
            await ask({ action: 'archive-profile-show', owner: OWNER, kind: 'comments', ids: [postIdOf(103)], unsettled: true }),
        ).toMatchObject({ ok: false })
        expect(
            await ask({ action: 'archive-profile-show', owner: OWNER, kind: 'comments', ids: [idOf(103)] }),
        ).toMatchObject({ ok: false })
        await switchTo({ profiles: false })
        expect(await ask({ ...GAPS, listed: [stretch(103)], first: true })).toEqual({ ok: false, error: 'off' })
        // The reader's own profile
        await switchTo({ profiles: true })
        __getLocalStorage().last_logged_in_user = OWNER
        expect(await ask({ ...GAPS, listed: [stretch(103)], first: true })).toEqual({ ok: false, error: 'off' })
    })

    it('shows and checks only the person’s own items of the tab’s kind', async () => {
        await keep([record(103), record(102, { id: 't1_other', author: 'someoneelse' })])
        await keepPosts([postRecord(101)], 'profile')
        const shown = await ask({
            action: 'archive-profile-show',
            owner: OWNER,
            kind: 'comments',
            ids: [idOf(103), 't1_other'],
            unsettled: true,
        })
        expect(shown.copies.map(copy => copy.id)).toEqual([idOf(103)])
        pages = { [idOf(103)]: removedPage(103), t1_other: commentPage('t1_other', { kind: 'removed' }) }
        const checked = await ask({ action: 'archive-profile-check', owner: OWNER, kind: 'comments', ids: [idOf(103), 't1_other'] })
        expect(checked).toMatchObject({ ok: true, verdicts: { [idOf(103)]: 'removed' } })
        expect(requests).toEqual([idOf(103)])
        const posts = await ask(
            { action: 'archive-profile-show', owner: OWNER, kind: 'posts', ids: [postIdOf(101)], unsettled: true },
            `https://www.reddit.com${POSTS_TAB}${BY_NEW}`,
        )
        expect(posts.copies).toEqual([expect.objectContaining({ id: postIdOf(101), title: titleOf(101), profileOnly: 'visit' })])
    })

    // Reddit's own removal on a post's own page, weighed by the edit rule
    // (Review 37, finding 155; Review 38, finding 162)
    it('deletes the text of their post its check finds under Reddit’s title past the edit rule, drops one in Reddit’s box alone past it, and tells Reddit’s tabs', async () => {
        await keepPosts([postRecord(101), postRecord(100)], 'profile')
        const told = []
        browserMock.tabs.sendMessage = async (_, message) => told.push(message)
        const edited = isoSecond(NOW + HOUR)
        pages = {
            [postIdOf(101)]: oldThread([], {
                post: postIdOf(101),
                postThing: oldPost(postIdOf(101), {
                    author: OWNER,
                    title: '[ Removed by Reddit ]',
                    text: '<p>Edited since</p>',
                    edited,
                }),
            }),
            [postIdOf(100)]: oldThread([], {
                post: postIdOf(100),
                postThing: oldPost(postIdOf(100), {
                    author: OWNER,
                    title: titleOf(100),
                    boxText: '[removed]',
                    takedown: true,
                    edited,
                }),
            }),
        }
        const checked = await ask(
            { action: 'archive-profile-check', owner: OWNER, kind: 'posts', ids: [postIdOf(101), postIdOf(100)] },
            `https://www.reddit.com${POSTS_TAB}${BY_NEW}`,
        )
        expect(checked).toMatchObject({ ok: true, verdicts: { [postIdOf(101)]: 'reddit', [postIdOf(100)]: 'deleted' } })
        const kept = await stored('posts')
        expect(kept[postIdOf(101)]).toMatchObject({ html: '', title: titleOf(101), byReddit: true, how: 'check' })
        expect(kept[postIdOf(100)]).toBeUndefined()
        await flush()
        expect(told).toContainEqual({ action: 'archive-text-gone', ids: [postIdOf(101)] })
        expect(told).toContainEqual({ action: 'archive-dropped', ids: [postIdOf(100)] })
    })
})
