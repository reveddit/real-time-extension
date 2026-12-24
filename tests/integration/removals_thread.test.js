// "See it in its thread" (PLAN-0.0.6.2-2026-12.md, 3a): a thread as the
// person read it, from the copies kept in this browser alone. The tree
// (removals-thread.ts), the store's read of a thread (archive-store.ts
// keptThread), and the view as a person sees it: the real removals.tsx over a
// fake DOM, its messages answered from the real store (fake-indexeddb) as the
// background answers them. Who may ask is the rule tests'
// (rule_archive_identity.test.js); the e2e tests open it from a card in
// Chromium (tests/e2e/archive.test.js).

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { DOMParser } from 'linkedom'
import { openPage } from '../mocks/extension-page.js'
import { threadLayout, indentOf } from '../../src/src/removals-thread'
import {
    keepComments,
    keepPosts,
    showCopies,
    showProfileCopies,
    showPost,
    dropCopies,
    keptThread,
    keptRemovals,
    clearArchive,
    closeArchiveStore,
} from '../../src/src/archive-store'

const POST = 't3_post'
const DAY = 24 * 60 * 60 * 1000
const NOW = Date.now()

// --- The tree ---

// A copy as the store gives it, posted a minute after the one before
const copy = (id, parent, minute, changes = {}) => ({
    id,
    post: POST,
    parent,
    subreddit: 'pics',
    author: 'someone',
    created: NOW - DAY + minute * 60000,
    html: `<p>Words of ${id}</p>`,
    readAt: NOW - DAY,
    ...changes,
})
const lines = rows => rows.map(row => `${'  '.repeat(row.depth)}${row.kind === 'copy' ? '' : `${row.kind} `}${row.id}`)
const shape = ({ tree, apart }) => ({ tree: lines(tree), apart: lines(apart) })

describe('the tree of a thread as kept', () => {
    it('puts each comment under its parent, replies to one comment oldest first, whatever order they come in', () => {
        const copies = [
            copy('t1_late', POST, 9),
            copy('t1_c', 't1_a', 3),
            copy('t1_b', 't1_a', 2),
            copy('t1_a', POST, 1),
            copy('t1_d', 't1_b', 4),
        ]
        expect(shape(threadLayout(POST, copies))).toEqual({
            tree: ['t1_a', '  t1_b', '    t1_d', '  t1_c', 't1_late'],
            apart: [],
        })
    })

    it('orders copies of the same time by id, as Reddit gives ids out, and one with no time last', () => {
        const copies = [
            copy('t1_untimed', POST, 0, { created: undefined }),
            copy('t1_zz', POST, 1),
            copy('t1_b', POST, 1),
            copy('t1_aaa', POST, 1),
        ]
        expect(shape(threadLayout(POST, copies)).tree).toEqual(['t1_b', 't1_zz', 't1_aaa', 't1_untimed'])
    })

    // listingOnly and profileOnly copies, and the top of a single comment's
    // thread, whose parent '' is "not shown", never the post
    it('sets apart, oldest first, the copies no page showed a parent for, never as the post’s own, each with its replies', () => {
        const copies = [
            copy('t1_a', POST, 1),
            copy('t1_listed', '', 5),
            copy('t1_profile', '', 2),
            // The top of a single comment's thread, and its replies read there
            copy('t1_single', '', 3),
            copy('t1_single2', 't1_single', 7),
            copy('t1_single1', 't1_single', 4),
            copy('t1_single1a', 't1_single1', 8),
        ]
        expect(shape(threadLayout(POST, copies))).toEqual({
            tree: ['t1_a'],
            apart: ['t1_profile', 't1_single', '  t1_single1', '    t1_single1a', '  t1_single2', 't1_listed'],
        })
    })

    it('draws a deleted comment as a tombstone above its replies, and none with no copy under it', () => {
        const copies = [
            copy('t1_gone', POST, 1, { author: '', html: '', deleted: true }),
            copy('t1_reply', 't1_gone', 2),
            // A chain of deletions over one copy
            copy('t1_gone2', POST, 3, { author: '', html: '', deleted: true }),
            copy('t1_gone3', 't1_gone2', 4, { author: '', html: '', deleted: true }),
            copy('t1_deep', 't1_gone3', 5),
            // Nothing under it to show
            copy('t1_alone', POST, 6, { author: '', html: '', deleted: true }),
            copy('t1_alone2', 't1_alone', 7, { author: '', html: '', deleted: true }),
            // Apart, the same: one over a copy, and one alone
            copy('t1_apart', '', 8, { author: '', html: '', deleted: true }),
            copy('t1_apart1', 't1_apart', 9),
            copy('t1_apart2', '', 10, { author: '', html: '', deleted: true }),
            // Under a comment not kept, with no copy below it either
            copy('t1_gone4', 't1_notkept', 11, { author: '', html: '', deleted: true }),
        ]
        expect(shape(threadLayout(POST, copies))).toEqual({
            tree: ['tombstone t1_gone', '  t1_reply', 'tombstone t1_gone2', '  tombstone t1_gone3', '    t1_deep'],
            apart: ['tombstone t1_apart', '  t1_apart1'],
        })
    })

    // As under the reader's own comment, which is never kept, wherever it was:
    // its place isn't known, so neither is theirs
    it('sets apart the replies to a comment not kept, under one row for it at its oldest reply’s time, never as the post’s own', () => {
        const copies = [
            copy('t1_first', POST, 1),
            copy('t1_r2', 't1_notkept', 7),
            copy('t1_r1', 't1_notkept', 3),
            copy('t1_r1a', 't1_r1', 4),
            copy('t1_last', POST, 9),
            copy('t1_listed', '', 4.5),
            // Its parent not kept either: a row of its own
            copy('t1_far', 't1_other', 5),
        ]
        expect(shape(threadLayout(POST, copies))).toEqual({
            tree: ['t1_first', 't1_last'],
            apart: [
                'missing t1_notkept',
                '  t1_r1',
                '    t1_r1a',
                '  t1_r2',
                't1_listed',
                'missing t1_other',
                '  t1_far',
            ],
        })
    })

    it('sets apart a loop of parents, which leads to no place in the thread, rather than going round it', () => {
        const copies = [
            copy('t1_a', POST, 1),
            copy('t1_x', 't1_y', 2),
            copy('t1_y', 't1_x', 3),
            copy('t1_self', 't1_self', 4),
        ]
        expect(shape(threadLayout(POST, copies))).toEqual({ tree: ['t1_a'], apart: ['t1_x', '  t1_y', 't1_self'] })
    })

    // Reddit's pages show ten levels before "Continue this thread"; a reply
    // kept from a continued page goes deeper, and must still read as
    // answering what it answers, never as beside it
    it('draws each level further in than the one before, however deep, a full step for each of the first ten', () => {
        const indents = Array.from({ length: 60 }, (_, depth) => indentOf(depth))
        expect(indents.slice(0, 12)).toEqual([0, 16, 32, 48, 64, 80, 96, 112, 128, 144, 160, 164])
        for (let depth = 1; depth < indents.length; depth++) expect(indents[depth]).toBeGreaterThan(indents[depth - 1])
    })

    it('lays out a chain of 20,000 replies, each one level in', () => {
        const copies = Array.from({ length: 20000 }, (_, i) =>
            copy(`t1_c${i.toString(36)}`, i ? `t1_c${(i - 1).toString(36)}` : POST, i),
        )
        const { tree } = threadLayout(POST, copies.reverse())
        expect(tree).toHaveLength(20000)
        expect(tree[19999]).toMatchObject({ id: `t1_c${(19999).toString(36)}`, depth: 19999 })
    })
})

// --- The store's read of a thread ---

// A comment as a thread page read it
const read = (id, parent, minute, changes = {}) => ({
    id,
    post: POST,
    parent,
    subreddit: 'pics',
    author: 'someone',
    created: NOW - 3 * DAY + minute * 60000,
    score: minute,
    html: `<p>Words of ${id}</p>`,
    seen: NOW - 2 * DAY,
    ...changes,
})
const postRead = (changes = {}) => ({
    id: POST,
    subreddit: 'pics',
    author: 'op',
    created: NOW - 4 * DAY,
    title: 'Why did the Romans build roads?',
    html: '<p>The post itself</p>',
    link: 'https://example.com/story',
    score: 40,
    seen: NOW - 2 * DAY,
    ...changes,
})

// A thread read, then a later visit: a moderator's removal, a comment no
// longer shown, an author's deletion under which a reply stays, and copies
// from elsewhere
const keepThread = async () => {
    await keepComments(
        [
            read('t1_a', POST, 1),
            read('t1_b', 't1_a', 2),
            read('t1_c', 't1_b', 3),
            read('t1_d', POST, 4),
            read('t1_del', POST, 5),
            read('t1_under', 't1_del', 6),
        ],
        new Map([[POST, 'A thread title']]),
    )
    await keepPosts([postRead()], 'thread')
    await keepComments([read('t1_listed', '', 7)], new Map(), 'listing')
    // Read only while watching its author: no one here read it
    await keepComments([read('t1_watched', 't1_a', 8, { author: 'watched' })], new Map(), 'watch')
    await showCopies(POST, ['t1_b'], NOW - 60 * 60 * 1000, 'thread')
    await showCopies(POST, ['t1_d'], NOW - 30 * 60 * 1000)
    await dropCopies(POST, ['t1_del'], NOW - 10 * 60 * 1000)
}

beforeEach(async () => {
    await clearArchive()
})
// React runs a page's last effects in a task of its own: let it, before the
// next test's start takes the page's window away under it
afterEach(async () => {
    await new Promise(resolve => setTimeout(resolve, 20))
    closeArchiveStore()
})

describe("the store's read of a thread", () => {
    it('gives the post as kept, and every comment with its parent, marked as the removals page marks it, the rest plain', async () => {
        await keepThread()
        const thread = await keptThread(POST)
        expect(thread).toMatchObject({
            subreddit: 'pics',
            title: 'Why did the Romans build roads?',
            postCopy: {
                id: POST,
                post: POST,
                author: 'op',
                title: 'Why did the Romans build roads?',
                html: '<p>The post itself</p>',
                link: 'https://example.com/story',
                score: 40,
            },
        })
        expect(thread.postCopy).not.toHaveProperty('removedAt')
        expect(thread.postCopy).not.toHaveProperty('goneAt')
        const byId = Object.fromEntries(thread.comments.map(c => [c.id, c]))
        expect(Object.keys(byId).sort()).toEqual(['t1_a', 't1_b', 't1_c', 't1_d', 't1_del', 't1_listed', 't1_under'])
        expect(byId.t1_a).toEqual({
            id: 't1_a',
            post: POST,
            parent: POST,
            subreddit: 'pics',
            author: 'someone',
            created: NOW - 3 * DAY + 60000,
            score: 1,
            html: '<p>Words of t1_a</p>',
            readAt: NOW - 2 * DAY,
        })
        expect(byId.t1_b).toMatchObject({ parent: 't1_a', removedAt: NOW - 60 * 60 * 1000, how: 'thread' })
        expect(byId.t1_d).toMatchObject({ parent: POST, goneAt: NOW - 30 * 60 * 1000 })
        expect(byId.t1_d).not.toHaveProperty('removedAt')
        expect(byId.t1_del).toMatchObject({ parent: POST, author: '', html: '', deleted: true })
        expect(byId.t1_under).toMatchObject({ parent: 't1_del', html: '<p>Words of t1_under</p>' })
        expect(byId.t1_listed).toMatchObject({ parent: '' })
    })

    it("names the thread's title and community from its comments' record where no post was kept", async () => {
        await keepComments([read('t1_a', POST, 1)], new Map([[POST, 'A thread title']]))
        expect(await keptThread(POST)).toEqual({
            subreddit: 'pics',
            title: 'A thread title',
            comments: [expect.objectContaining({ id: 't1_a' })],
        })
        expect(await keptThread('t3_none')).toEqual({ subreddit: '', comments: [] })
    })

    it('gives a removed post with its removal, as its card has it', async () => {
        await keepPosts([postRead()], 'thread')
        await showPost(POST, true, NOW - 1000)
        expect((await keptThread(POST)).postCopy).toMatchObject({ removedAt: NOW - 1000, how: 'thread' })
    })

    // The removals page's own read gives its cards as it did
    it('leaves the removals page’s cards as they were', async () => {
        await keepThread()
        const { copies } = await keptRemovals('', 0, 50)
        expect(copies.map(c => c.id)).toEqual(['t1_d', 't1_b'])
        expect(copies[0]).toMatchObject({ goneAt: NOW - 30 * 60 * 1000, title: 'A thread title' })
        expect(copies[1]).toMatchObject({ removedAt: NOW - 60 * 60 * 1000, how: 'thread' })
        expect(copies[1]).not.toHaveProperty('goneAt')
    })
})

// --- The view ---

const PAGE = 'chrome-extension://fakeid/src/removals.html'
let background, asked
beforeEach(() => {
    background = { on: true, checks: true, checkAnswers: [] }
    asked = []
})
const answer = async message => {
    asked.push(message)
    if (background.private) return { ok: false, private: true }
    if (!background.on) return { ok: false, error: 'off' }
    if (message.action === 'archive-thread')
        return { ok: true, ...(await keptThread(message.post)), checks: background.checks }
    if (message.action === 'archive-removals') {
        return { ok: true, ...(await keptRemovals(message.community ?? '', message.offset ?? 0, 50)), checks: true }
    }
    if (message.action === 'archive-watch') return { ok: true, people: [], me: '', signedIn: true }
    if (message.action === 'archive-removals-check') return background.checkAnswers.shift()
}

const openView = async (search = '') => {
    const scrolledTo = []
    const page = await openPage(async () => {
        globalThis.window.location = { search, href: PAGE + search }
        globalThis.window.history = { replaceState: vi.fn() }
        // The copies' renderer parses with it (dom-helpers.ts setRedditHTML)
        vi.stubGlobal('DOMParser', DOMParser)
        // linkedom draws no layout
        Object.assign(globalThis.window.HTMLElement.prototype, {
            getBoundingClientRect: () => ({ top: 0, height: 0 }),
            scrollIntoView() {
                scrolledTo.push(this)
            },
        })
        const { default: browser } = await import('../mocks/webextension-polyfill.js')
        browser.runtime.sendMessage = answer
        return import('../../src/src/removals.tsx')
    })
    const { document } = page
    const text = () => document.body.textContent.replace(/\s+/g, ' ')
    const words = () => Array.from(document.querySelectorAll('.md-body')).map(body => body.textContent.trim())
    const buttons = label => Array.from(document.querySelectorAll('button')).filter(b => b.textContent.trim() === label)
    const link = name => Array.from(document.querySelectorAll('a')).find(a => a.textContent.trim() === name)
    return { ...page, text, words, buttons, link, scrolledTo }
}
const threadAt = at => `?thread=${POST}&at=${at}`

describe('a thread as kept, from a card', () => {
    it('links each card to its thread as kept, in a tab of its own', async () => {
        await keepThread()
        const { link, words, document } = await openView()
        await vi.waitFor(() => expect(words()).toHaveLength(2))
        const links = Array.from(document.querySelectorAll('a')).filter(a => a.textContent === 'See it in its thread ↗')
        expect(links.map(a => [a.getAttribute('href'), a.getAttribute('target')])).toEqual([
            [`/src/removals.html?thread=${POST}&at=t1_d`, '_blank'],
            [`/src/removals.html?thread=${POST}&at=t1_b`, '_blank'],
        ])
        expect(link('Open on Reddit ↗')).toBeDefined()
    })

    it('draws the post, then each comment under its parent, removals marked, a tombstone, and the copies apart', async () => {
        await keepThread()
        const { document, text, words, link, scrolledTo } = await openView(threadAt('t1_c'))
        await vi.waitFor(() => {
            expect(words()).toHaveLength(7)
            expect(document.querySelector('h1').textContent).toBe('Why did the Romans build roads?')
            expect(document.title).toBe('Why did the Romans build roads?')
        })
        expect(text()).toContain(
            'Your copies of this thread in r/pics, as you read it, kept only in this browser. Replies are under what they answer, oldest first.',
        )
        // The post first, then the tree, oldest first, then the copy apart
        expect(words()).toEqual([
            'The post itself',
            'Words of t1_a',
            'Words of t1_b',
            'Words of t1_c',
            'Words of t1_d',
            'Words of t1_under',
            'Words of t1_listed',
        ])
        expect(text()).toContain('post by u/op in r/pics')
        expect(link('example.com').getAttribute('href')).toBe('https://example.com/story')
        // The removal as its card marks it, the grey one with its check
        expect(text()).toContain('Removed by moderators')
        expect(text()).toMatch(/Found removed 1 hour ago, where the thread showed a moderator's removal\./)
        expect(text()).toContain('Removed or deleted')
        expect(text()).toMatch(/Found missing from Reddit's pages 30 minutes ago\./)
        expect(Array.from(document.querySelectorAll('button')).map(b => b.textContent.trim())).toEqual(['Check which'])
        // The deleted comment's tombstone, its reply under it
        expect(text()).toContain('Deleted by its author[deleted]Your copy is gone with it.')
        expect(text()).toContain('Elsewhere in the thread')
        // Who wrote each, its score and its time, linked to its own page
        expect(text()).toContain('u/someone')
        expect(text()).toContain('3 points')
        const times = Array.from(document.querySelectorAll('a')).filter(a => /^(written|posted) /.test(a.textContent))
        expect(times.map(a => a.getAttribute('href'))).toEqual(
            ['a', 'b', 'c', 'd', 'under', 'listed'].map(id => `https://www.reddit.com/comments/post/-/${id}?context=3`),
        )
        expect(link('Open the thread on Reddit ↗').getAttribute('href')).toBe('https://www.reddit.com/comments/post')
        // Never what no one here read
        expect(text()).not.toContain('t1_watched')
        expect(text()).not.toContain('u/watched')
        // The card's own comment, scrolled to and outlined
        expect(scrolledTo).toHaveLength(1)
        expect(scrolledTo[0].textContent).toContain('Words of t1_c')
        expect(scrolledTo[0].getAttribute('tabindex')).toBe('-1')
        expect(text()).not.toMatch(/monitor|track|alert|archive/i)
        expect(text()).not.toContain('reveddit')
        // It read only the thread
        expect(asked).toEqual([{ action: 'archive-thread', post: POST }])
    })

    // The reader's own comments are never kept (archive-page.ts), though the
    // replies to them are, which name them as their parents: where such a
    // comment was isn't known, so neither is where its replies go
    it("draws a removed reply to a comment not kept apart, under a row for that comment, never as the post's own", async () => {
        await keepComments(
            [read('t1_a', POST, 1), read('t1_reply', 't1_mine', 3), read('t1_reply2', 't1_reply', 4)],
            new Map([[POST, 'A thread title']]),
        )
        await showCopies(POST, ['t1_reply'], NOW - 60 * 60 * 1000, 'thread')
        const { text, words, scrolledTo } = await openView(threadAt('t1_reply'))
        await vi.waitFor(() => expect(words()).toHaveLength(3))
        expect(text()).toMatch(
            /Comments.*Words of t1_a.*Elsewhere in the thread.*No copy of this comment to show\..*Removed by moderators.*Words of t1_reply.*Words of t1_reply2/,
        )
        expect(text()).toContain(
            "Their place in the thread isn't known. The page you read them on didn't show what they answer, or there's no copy of it to show.",
        )
        expect(scrolledTo.map(el => el.textContent)).toEqual([expect.stringContaining('Words of t1_reply')])
    })

    // The removals page lists such a removal only under its person
    it('marks a removal kept only while watching its author as kept while watching, in its place', async () => {
        await keepThread()
        await showProfileCopies('watched', ['t1_watched'], NOW - 5 * 60 * 1000, 'listing', new Map(), 'watch check')
        const { text, words } = await openView(threadAt('t1_b'))
        await vi.waitFor(() => expect(words()).toHaveLength(8))
        expect(words().slice(1, 5)).toEqual(['Words of t1_a', 'Words of t1_b', 'Words of t1_c', 'Words of t1_watched'])
        expect(text()).toMatch(
            /u\/watched.*Your copy, kept in this browser while watching u\/watched, [^.]+ ago\. Found removed 5 minutes ago/,
        )
    })

    it("outlines a post's own card, opened from it", async () => {
        await keepPosts([postRead()], 'thread')
        await showPost(POST, true, NOW - 1000)
        const { text, scrolledTo, words } = await openView(threadAt(POST))
        await vi.waitFor(() => expect(words()).toEqual(['The post itself']))
        expect(text()).toContain('Removed by moderators')
        expect(text()).toContain('No comments of this thread are kept in this browser.')
        expect(scrolledTo.map(el => el.textContent)).toEqual([expect.stringContaining('The post itself')])
    })

    it('names no community where nothing of the thread is kept any more', async () => {
        const { text, document } = await openView(threadAt('t1_gone'))
        await vi.waitFor(() => expect(text()).toContain('No comments of this thread are kept in this browser.'))
        expect(document.querySelector('h1').textContent).toBe('A thread you read')
        expect(text()).toContain('Your copies of this thread, as you read it, kept only in this browser.')
        expect(text()).not.toContain('r/')
    })

    it("says so where the post wasn't kept, or the card's copy isn't any more", async () => {
        await keepComments([read('t1_a', POST, 1)], new Map([[POST, 'A thread title']]))
        const { text, document, scrolledTo, words } = await openView(threadAt('t1_forgotten'))
        await vi.waitFor(() => expect(words()).toEqual(['Words of t1_a']))
        expect(document.querySelector('h1').textContent).toBe('A thread title')
        expect(text()).toContain('No copy of the post to show.')
        expect(text()).toContain("The copy you came from isn't kept in this browser now.")
        expect(scrolledTo).toEqual([])
    })

    it("draws a grey copy's check where it is: red once found removed", async () => {
        await keepThread()
        background.checkAnswers.push({ ok: true, verdicts: { t1_d: 'removed' } })
        const { text, buttons, words } = await openView(threadAt('t1_d'))
        await vi.waitFor(() => expect(words()).toHaveLength(7))
        buttons('Check which')[0].click()
        await vi.waitFor(() => expect(text()).toMatch(/Found removed \S+ \S+ ago, by its own page on Reddit\./))
        expect(asked).toContainEqual({ action: 'archive-removals-check', id: 't1_d' })
        expect(buttons('Check which')).toEqual([])
        expect(text().match(/Removed by moderators/g)).toHaveLength(2)
    })

    it('draws a copy a check found deleted as a tombstone in its place, and one found live plain', async () => {
        await keepComments([read('t1_x', POST, 1), read('t1_y', POST, 2)])
        await showCopies(POST, ['t1_x', 't1_y'], NOW - 1000)
        background.checkAnswers.push(
            { ok: true, verdicts: { t1_x: 'deleted' } },
            { ok: true, verdicts: { t1_y: 'live' } },
        )
        const { text, buttons, words } = await openView(threadAt('t1_x'))
        await vi.waitFor(() => expect(buttons('Check which')).toHaveLength(2))
        buttons('Check which')[0].click()
        await vi.waitFor(() => expect(text()).toContain('Deleted by its author'))
        expect(words()).toEqual(['Words of t1_y'])
        buttons('Check which')[0].click()
        await vi.waitFor(() => expect(text()).toContain('Its own page on Reddit still shows it.'))
        expect(text()).not.toContain('Removed or deleted')
        expect(buttons('Check which')).toEqual([])
    })

    it("takes a post's words away once a check finds its author deleted it, as its card in the list does", async () => {
        await keepComments([read('t1_a', POST, 1)], new Map([[POST, 'A thread title']]))
        await keepPosts([postRead()], 'thread')
        await showPost(POST, false, NOW - 1000)
        background.checkAnswers.push({ ok: true, verdicts: { [POST]: 'deleted' } })
        const { text, buttons, words, scrolledTo, document } = await openView(threadAt(POST))
        const held = () => Array.from(document.querySelectorAll('span')).filter(span => span.textContent === 'Removed')
        await vi.waitFor(() => expect(words()).toEqual(['The post itself', 'Words of t1_a']))
        expect(held()).toHaveLength(1)
        buttons('Check which')[0].click()
        await vi.waitFor(() =>
            expect(text()).toContain(
                "The post's own page on Reddit says its author deleted it, so its copy is gone from this browser.",
            ),
        )
        expect(asked).toContainEqual({ action: 'archive-removals-check', id: POST })
        expect(words()).toEqual(['Words of t1_a'])
        expect(held()).toEqual([])
        expect(text()).not.toContain('post by u/op')
        expect(buttons('Check which')).toEqual([])
        // Said in the card it was in, still outlined
        expect(scrolledTo).toHaveLength(1)
        expect(scrolledTo[0].textContent).toContain("The post's own page on Reddit says its author deleted it")
        expect(scrolledTo[0].getAttribute('tabindex')).toBe('-1')
    })

    it('offers no check while checks are off', async () => {
        await keepThread()
        background.checks = false
        const { words, buttons, text } = await openView(threadAt('t1_d'))
        await vi.waitFor(() => expect(words()).toHaveLength(7))
        expect(text()).toContain('Removed or deleted')
        expect(buttons('Check which')).toEqual([])
    })

    it("says private windows keep no copies in one, and offers the copies while they're off", async () => {
        background.private = true
        const privately = await openView(threadAt('t1_a'))
        await vi.waitFor(() =>
            expect(privately.text()).toContain('Private windows keep no copies, and this page shows none here.'),
        )
        background.private = false
        background.on = false
        const off = await openView(threadAt('t1_a'))
        // Its own button, as the removals page's (12-19)
        await vi.waitFor(() => expect(off.buttons('Turn it on')).toHaveLength(1))
        expect(off.words()).toEqual([])
        off.buttons('Turn it on')[0].click()
        await vi.waitFor(() => expect(off.__getLocalStorage().personal_archive).toMatchObject({ on: true }))
    })

    it('draws a thread of 3,000 comments a part at a time, the card’s own comment, deep in it, in the first', async () => {
        const many = Array.from({ length: 3000 }, (_, i) =>
            read(`t1_m${i.toString(36)}`, i % 3 ? `t1_m${(i - (i % 3)).toString(36)}` : POST, i),
        )
        await keepComments(many)
        const at = `t1_m${(2700).toString(36)}`
        const { words, scrolledTo, document } = await openView(threadAt(at))
        await vi.waitFor(() => expect(scrolledTo).toHaveLength(1))
        const first = words().length
        expect(first).toBeGreaterThan(2700)
        expect(first).toBeLessThan(3000)
        expect(scrolledTo[0].textContent).toContain(`Words of ${at}`)
        await vi.waitFor(() => expect(words()).toHaveLength(3000))
        expect(document.querySelectorAll('[tabindex="-1"]')).toHaveLength(1)
    })
})
