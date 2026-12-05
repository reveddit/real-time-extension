// The removals page as a person sees it: the real removals.tsx over a fake DOM,
// its messages answered from the real store (fake-indexeddb) as the background
// answers them (archive-background.ts removalsPage). Who may read it is the
// rule tests' (rule_archive_identity.test.js); the e2e tests open it in
// Chromium (tests/e2e/archive.test.js).

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { DOMParser } from 'linkedom'
import { openPage } from '../mocks/extension-page.js'
import {
    keepComments,
    showCopies,
    keptRemovals,
    forgetCopies,
    clearArchive,
    closeArchiveStore,
    keepPosts,
    showPost,
    recordPostChecks,
} from '../../src/src/archive-store'

const PAGE = 'chrome-extension://fakeid/src/removals.html'
const DAY = 24 * 60 * 60 * 1000
const NOW = Date.now()
const comment = (id, changes = {}) => ({
    id,
    post: 't3_post',
    parent: 't3_post',
    subreddit: 'pics',
    author: 'someone',
    created: NOW - 3 * DAY,
    html: `<p>Words of ${id}</p>`,
    seen: NOW - 2 * DAY,
    ...changes,
})

// A post as its thread page read it (Step 3)
const post = (id, changes = {}) => ({
    id,
    subreddit: 'pics',
    author: 'op',
    created: NOW - 3 * DAY,
    title: 'Why did the Romans build roads?',
    html: `<p>Words of ${id}</p>`,
    seen: NOW - 2 * DAY,
    ...changes,
})

// What the background is like: on, off with copies kept or never on, a private
// window's, or not answering
let background, asked
beforeEach(async () => {
    background = { on: true }
    asked = []
    await clearArchive()
})
afterEach(() => closeArchiveStore())

const answer = async message => {
    asked.push(message)
    if (background.silent) return undefined
    if (background.private) return { ok: false, private: true }
    if (!background.on) return { ok: false, error: 'off', ...(background.kept && { kept: true }) }
    if (message.action === 'archive-removals') {
        return { ok: true, ...(await keptRemovals(message.community ?? '', message.offset ?? 0, 50)) }
    }
    if (message.action === 'archive-forget') {
        const forgotten = await forgetCopies(message.ids ? { ids: message.ids } : { community: message.community })
        return { ok: true, forgotten: forgotten.length }
    }
}

const openRemovals = async (search = '') => {
    const page = await openPage(async () => {
        const location = { search, href: PAGE + search }
        globalThis.window.location = location
        globalThis.window.history = {
            replaceState: vi.fn((_, __, url) => Object.assign(location, { href: url, search: new URL(url).search })),
        }
        // The copies' renderer parses with it (dom-helpers.ts setRedditHTML)
        vi.stubGlobal('DOMParser', DOMParser)
        // linkedom draws no layout and has no modal dialogs
        Object.assign(globalThis.window.HTMLElement.prototype, {
            getBoundingClientRect: () => ({ top: 0, height: 0 }),
            showModal() {
                this.open = true
            },
            close() {
                this.open = false
            },
        })
        const { default: browser } = await import('../mocks/webextension-polyfill.js')
        browser.runtime.sendMessage = answer
        return import('../../src/src/removals.tsx')
    })
    const { document } = page
    const text = () => document.body.textContent
    const buttons = label => Array.from(document.querySelectorAll('button')).filter(b => b.textContent.trim() === label)
    const button = label => buttons(label)[0]
    const cards = () => buttons('Forget this copy').length
    const words = () => Array.from(document.querySelectorAll('.md-body')).map(body => body.textContent.trim())
    return { ...page, text, button, buttons, cards, words }
}

describe('the removals page', () => {
    it('lists the communities, the newest removal’s first, and the removals newest found first, each as the copies on Reddit show it', async () => {
        await keepComments(
            [comment('t1_a', { score: 12 }), comment('t1_b', { subreddit: 'AskHistorians', post: 't3_ask', parent: 't3_ask' })],
            new Map([['t3_post', 'A picture of a cat']]),
        )
        await keepComments([comment('t1_c'), comment('t1_d', { subreddit: 'u_someone', post: 't3_u', parent: 't3_u' })])
        await showCopies('t3_ask', ['t1_b'], NOW - 2 * 60 * 60 * 1000, 'check')
        await showCopies('t3_post', ['t1_a'], NOW - 60 * 60 * 1000, 'thread')
        // Missing, not known why
        await showCopies('t3_post', ['t1_c'], NOW)
        await showCopies('t3_u', ['t1_d'], NOW)
        const { text, words, cards, document } = await openRemovals()
        await vi.waitFor(() => expect(cards()).toBe(2))
        expect(document.querySelector('h1').textContent).toBe('Removed posts and comments you read')
        expect(text()).toContain(
            "Other people's posts and comments that moderators or Reddit removed after you read them. Your copies are kept only in this browser.",
        )
        expect(text()).toContain('Your own posts and comments are on History ↗')
        const communities = Array.from(document.querySelectorAll('li')).map(li => li.textContent.replace(/\s+/g, ' ').trim())
        expect(communities).toEqual([
            'r/pics 1 removed · 1 not confirmed',
            'r/AskHistorians 1 removed',
            'u/someone 0 removed · 1 not confirmed',
        ])
        expect(words()).toEqual(['Words of t1_a', 'Words of t1_b'])
        expect(text()).toContain('Removed by moderators')
        expect(text()).toContain('comment by u/someone in r/pics')
        expect(text()).toContain('12 points')
        expect(text()).toContain('On: A picture of a cat')
        expect(text()).toContain('On: a thread in r/AskHistorians')
        expect(text()).toMatch(/Your copy, kept in this browser when you read it 2 days ago\. Found removed 1 hour ago, where the thread showed a moderator's removal\./)
        expect(text()).toMatch(/Found removed 2 hours ago, by its own page on Reddit\./)
        const links = Array.from(document.querySelectorAll('a')).filter(a => a.textContent === 'Open on Reddit ↗')
        expect(links.map(a => a.getAttribute('href'))).toEqual([
            'https://www.reddit.com/comments/post/-/a?context=3',
            'https://www.reddit.com/comments/ask/-/b?context=3',
        ])
        expect(text()).not.toMatch(/monitor|track|alert|archive/i)
        expect(text()).not.toContain('reveddit')
    })

    // Reddit's own removals ("Reddit's own removals" in
    // SUBREDDIT-REMOVALS-PLAN-2026-12.md): the pill a button, since a touch
    // screen has no hover, that shows its warning on a line of its own
    it('marks a removal Reddit made itself "Removed by Reddit", its warning against reposting on hover and on a press, and says where it was found', async () => {
        await keepComments([comment('t1_red'), comment('t1_chk'), comment('t1_mod')])
        await showCopies('t3_post', ['t1_red'], NOW - 60 * 60 * 1000, 'thread', new Map([['t1_red', true]]))
        await showCopies('t3_post', ['t1_chk'], NOW - 2 * 60 * 60 * 1000, 'check', new Map([['t1_chk', true]]))
        await showCopies('t3_post', ['t1_mod'], NOW - 3 * 60 * 60 * 1000, 'thread', new Map([['t1_mod', false]]))
        const { text, cards, buttons, document } = await openRemovals()
        await vi.waitFor(() => expect(cards()).toBe(3))
        const warning = 'Reddit removed this itself. Your copy stays in this browser. Reposting it could put your account at risk.'
        const pills = buttons('Removed by Reddit')
        expect(pills).toHaveLength(2)
        expect(pills.map(pill => [pill.title, pill.getAttribute('type'), pill.getAttribute('aria-expanded')])).toEqual([
            [warning, 'button', 'false'],
            [warning, 'button', 'false'],
        ])
        expect(text()).not.toContain(warning)
        pills[0].click()
        await vi.waitFor(() => expect(text()).toContain(warning))
        expect(pills[0].getAttribute('aria-expanded')).toBe('true')
        expect(text().split(warning)).toHaveLength(2)
        pills[0].click()
        await vi.waitFor(() => expect(text()).not.toContain(warning))
        expect(pills[0].getAttribute('aria-expanded')).toBe('false')
        // The moderators' removal keeps its pill, which shows nothing more
        const moderators = Array.from(document.querySelectorAll('span')).filter(span => span.textContent === 'Removed by moderators')
        expect(moderators.map(pill => pill.title)).toEqual(["Removed by the community's moderators"])
        expect(text()).toMatch(/Found removed 1 hour ago, where Reddit's page showed its own removal\./)
        expect(text()).toMatch(/Found removed 2 hours ago, by its own page on Reddit\./)
        expect(text()).toMatch(/Found removed 3 hours ago, where the thread showed a moderator's removal\./)
        const communities = Array.from(document.querySelectorAll('li')).map(li => li.textContent.replace(/\s+/g, ' ').trim())
        expect(communities).toEqual(['r/pics 3 removed'])
        expect(text()).not.toMatch(/monitor|track|alert|archive/i)
    })

    it('says only when a removal was found before the page noted how', async () => {
        await keepComments([comment('t1_a')])
        await showCopies('t3_post', ['t1_a'], NOW - 60 * 60 * 1000, 'thread')
        // As version 1 kept it: found removed, with no how
        await new Promise((resolve, reject) => {
            const open = indexedDB.open('personal-archive')
            open.onsuccess = () => {
                const db = open.result
                const store = db.transaction('comments', 'readwrite').objectStore('comments')
                const get = store.get('t1_a')
                get.onsuccess = () => {
                    const { how: _how, ...record } = get.result
                    store.put(record).onsuccess = () => {
                        db.close()
                        resolve()
                    }
                }
            }
            open.onerror = () => reject(open.error)
        })
        const { text, cards } = await openRemovals()
        await vi.waitFor(() => expect(cards()).toBe(1))
        expect(text()).toMatch(/Found removed 1 hour ago\.(?!,)/)
        expect(text()).not.toMatch(/where the thread|by its own page/)
    })

    it('draws the words with the copies’ renderer: no script, links to Reddit in a tab of their own', async () => {
        await keepComments([
            comment('t1_a', {
                html: '<p>See <a href="/r/pics/wiki/rules">the rules</a><img src="x" onerror="alert(1)"><script>alert(2)</script></p>',
            }),
        ])
        await showCopies('t3_post', ['t1_a'], NOW, 'thread')
        const { document, cards } = await openRemovals()
        await vi.waitFor(() => expect(cards()).toBe(1))
        const body = document.querySelector('.md-body')
        expect(body.querySelector('script')).toBeNull()
        expect(body.querySelector('[onerror]')).toBeNull()
        const link = body.querySelector('a')
        expect(link.getAttribute('href')).toBe('https://www.reddit.com/r/pics/wiki/rules')
        expect(link.getAttribute('target')).toBe('_blank')
        expect(link.getAttribute('rel')).toBe('noopener noreferrer')
    })

    it('shows one community, chosen in its address in any case, and all of them again', async () => {
        await keepComments([comment('t1_a'), comment('t1_b', { subreddit: 'AskHistorians', post: 't3_ask', parent: 't3_ask' })])
        await showCopies('t3_post', ['t1_a'], NOW, 'thread')
        await showCopies('t3_ask', ['t1_b'], NOW - 1000, 'thread')
        const { window, words, button, text } = await openRemovals('?sr=askhistorians')
        await vi.waitFor(() => expect(words()).toEqual(['Words of t1_b']))
        expect(asked[0]).toEqual({ action: 'archive-removals', community: 'askhistorians', offset: 0 })
        expect(text()).toContain('Forget all copies from r/AskHistorians')
        button('all communities').click()
        await vi.waitFor(() => expect(words()).toEqual(['Words of t1_a', 'Words of t1_b']))
        expect(window.location.search).toBe('')
        button('r/pics').click()
        await vi.waitFor(() => expect(words()).toEqual(['Words of t1_a']))
        expect(window.history.replaceState).toHaveBeenLastCalledWith(null, '', `${PAGE}?sr=pics`)
    })

    it('shows 50 at a time, and more on asking, and as many again when it reads again', async () => {
        const many = Array.from({ length: 60 }, (_, i) => comment(`t1_m${i.toString(36)}`))
        await keepComments(many)
        for (const [i, c] of many.entries()) await showCopies('t3_post', [c.id], NOW - (60 - i) * 1000, 'thread')
        const { cards, button, document, storageChanged } = await openRemovals()
        await vi.waitFor(() => expect(cards()).toBe(50))
        button('show more').click()
        await vi.waitFor(() => expect(cards()).toBe(60))
        expect(button('show more')).toBeUndefined()
        // Shown again: read again, as many as were shown
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
        const reads = asked.length
        document.dispatchEvent(new globalThis.window.Event('visibilitychange'))
        await vi.waitFor(() => expect(asked.length).toBe(reads + 2))
        expect(cards()).toBe(60)
        // The archive turned off elsewhere
        background.on = false
        storageChanged({ personal_archive: { newValue: { on: false } } }, 'local')
        await vi.waitFor(() => expect(cards()).toBe(0))
    })

    it('forgets a copy, and tells the background which', async () => {
        await keepComments([comment('t1_a'), comment('t1_b')])
        await showCopies('t3_post', ['t1_a', 't1_b'], NOW, 'thread')
        const { words, buttons } = await openRemovals()
        await vi.waitFor(() => expect(words()).toHaveLength(2))
        buttons('Forget this copy')[0].click()
        await vi.waitFor(() => expect(words()).toHaveLength(1))
        expect(asked).toContainEqual({ action: 'archive-forget', ids: [expect.stringMatching(/^t1_[ab]$/)] })
    })

    it('forgets every copy from a community after asking, saying it takes more than the removals shown', async () => {
        await keepComments([comment('t1_a'), comment('t1_b'), comment('t1_c', { subreddit: 'news', post: 't3_n', parent: 't3_n' })])
        await showCopies('t3_post', ['t1_a'], NOW, 'thread')
        await showCopies('t3_n', ['t1_c'], NOW - 1000, 'thread')
        // A post of it, removed, kept with no words to show
        await keepPosts([post('t3_p', { html: undefined })], 'new')
        await showPost('t3_p', true, NOW - 2000)
        const { words, button, text, document } = await openRemovals('?sr=pics')
        await vi.waitFor(() => expect(words()).toEqual(['Words of t1_a']))
        expect(text()).toContain('Why did the Romans build roads?')
        button('Forget all copies from r/pics').click()
        await vi.waitFor(() => expect(document.querySelector('dialog').open).toBe(true))
        expect(text()).toContain(
            "This deletes every post and comment you read in r/pics that's kept in this browser, not only the removed ones shown here. It can't be undone.",
        )
        button('cancel').click()
        await vi.waitFor(() => expect(document.querySelector('dialog').open).toBe(false))
        expect(asked.filter(m => m.action === 'archive-forget')).toEqual([])
        button('Forget all copies from r/pics').click()
        await vi.waitFor(() => expect(document.querySelector('dialog').open).toBe(true))
        button('forget').click()
        await vi.waitFor(() => expect(words()).toEqual(['Words of t1_c']))
        expect(asked.filter(m => m.action === 'archive-forget')).toEqual([{ action: 'archive-forget', community: 'pics' }])
        expect(text()).not.toContain('r/pics')
        expect(text()).not.toContain('Why did the Romans build roads?')
    })

    // Step 3: a removed post among the comments, newest found first, as its
    // own card; one under Reddit's banner alone only counted
    it('lists a removed post among the comments as its own card: title, link, words, posted, and where it was found', async () => {
        await keepComments([comment('t1_a')], new Map([['t3_post', 'A picture of a cat']]))
        await keepPosts(
            [
                post('t3_p', { link: 'https://www.example.com/story', score: 7 }),
                post('t3_q', { title: 'A link alone', html: undefined, link: 'https://example.org/' }),
                post('t3_held'),
            ],
            'thread',
        )
        await showCopies('t3_post', ['t1_a'], NOW - 2 * 60 * 60 * 1000, 'thread')
        await showPost('t3_p', true, NOW - 60 * 60 * 1000)
        await recordPostChecks('pics', { t3_q: 'removed' }, NOW - 3 * 60 * 60 * 1000)
        await showPost('t3_held', false, NOW)
        const { text, words, cards, document } = await openRemovals()
        await vi.waitFor(() => expect(cards()).toBe(3))
        const communities = Array.from(document.querySelectorAll('li')).map(li => li.textContent.replace(/\s+/g, ' ').trim())
        expect(communities).toEqual(['r/pics 3 removed · 1 not confirmed'])
        const unconfirmed = Array.from(document.querySelectorAll('li span[title]')).map(span => span.getAttribute('title'))
        expect(unconfirmed).toEqual([
            "Posts and comments you read there that Reddit's pages no longer show, or show under its notice alone: " +
                'removed by moderators or by Reddit, deleted by their authors, or held for review, not yet known which',
        ])
        // Newest found first; the link alone has no words to show
        expect(words()).toEqual(['Words of t3_p', 'Words of t1_a'])
        const cardTexts = Array.from(document.querySelectorAll('button'))
            .filter(b => b.textContent === 'Forget this copy')
            .map(b => b.closest('div').parentElement.textContent)
        expect(cardTexts[0]).toContain('post by u/op in r/pics')
        expect(cardTexts[0]).toContain('posted 3 days ago')
        expect(cardTexts[0]).toContain('7 points')
        expect(cardTexts[0]).toContain('Why did the Romans build roads?')
        expect(cardTexts[0]).not.toContain('On:')
        expect(cardTexts[0]).toMatch(
            /Your copy, kept in this browser when you read it 2 days ago\. Found removed 1 hour ago, where the thread showed a moderator's removal\./,
        )
        expect(cardTexts[1]).toContain('comment by u/someone in r/pics')
        expect(cardTexts[1]).toContain('On: A picture of a cat')
        expect(cardTexts[2]).toContain('A link alone')
        expect(cardTexts[2]).toMatch(/Found removed 3 hours ago, by its own page on Reddit\./)
        // The link by its domain, in a tab of its own, with no referrer
        const away = Array.from(document.querySelectorAll('a')).filter(a => /^example\.(com|org)$/.test(a.textContent))
        expect(away.map(a => [a.textContent, a.getAttribute('href')])).toEqual([
            ['example.com', 'https://www.example.com/story'],
            ['example.org', 'https://example.org/'],
        ])
        for (const a of away) {
            expect(a.getAttribute('target')).toBe('_blank')
            expect(a.getAttribute('rel')).toBe('noopener noreferrer')
            // React sets it as referrerPolicy, which a browser's HTML page
            // lowercases and linkedom keeps as given
            expect(a.getAttribute('referrerpolicy') ?? a.getAttribute('referrerPolicy')).toBe('no-referrer')
        }
        const links = Array.from(document.querySelectorAll('a')).filter(a => a.textContent === 'Open on Reddit ↗')
        expect(links.map(a => a.getAttribute('href'))).toEqual([
            'https://www.reddit.com/comments/p',
            'https://www.reddit.com/comments/post/-/a?context=3',
            'https://www.reddit.com/comments/q',
        ])
        expect(text()).not.toContain('Words of t3_held')
        expect(text()).not.toMatch(/monitor|track|alert|archive/i)
    })

    it('forgets a post’s copy, and tells the background which', async () => {
        await keepPosts([post('t3_p')], 'thread')
        await showPost('t3_p', true, NOW)
        const { words, buttons, cards } = await openRemovals()
        await vi.waitFor(() => expect(words()).toEqual(['Words of t3_p']))
        buttons('Forget this copy')[0].click()
        await vi.waitFor(() => expect(cards()).toBe(0))
        expect(asked).toContainEqual({ action: 'archive-forget', ids: ['t3_p'] })
        expect((await keptRemovals('', 0, 50)).total).toBe(0)
    })

    it('says none yet when nothing was found removed', async () => {
        const { text } = await openRemovals()
        await vi.waitFor(() => expect(text()).toContain('None yet. When moderators or Reddit remove a post or comment you read, it shows here.'))
    })

    it.each([
        ['never turned on', {}, false],
        ['turned off with copies kept', { kept: true }, true],
    ])('offers the copies with a link to options while off, %s', async (_, state, kept) => {
        Object.assign(background, { on: false, ...state })
        const { text, document } = await openRemovals()
        await vi.waitFor(() => expect(text()).toContain('Turn it on in options ↗'))
        expect(text()).toContain('When a moderator removes a comment you read on a Reddit thread, your copy can show in its place')
        expect(text().includes('the copies kept before stay in this browser until you clear them')).toBe(kept)
        const link = Array.from(document.querySelectorAll('a')).find(a => a.textContent === 'Turn it on in options ↗')
        expect(link.getAttribute('href')).toBe('/src/options.html#personal-archive')
    })

    it('says in a private window that private windows keep no copies, and shows none', async () => {
        background.private = true
        const { text, cards } = await openRemovals()
        await vi.waitFor(() => expect(text()).toContain('Private windows keep no copies, and this page shows none here.'))
        expect(cards()).toBe(0)
    })

    it('says it couldn’t read the copies when the background doesn’t answer', async () => {
        background.silent = true
        const { text } = await openRemovals()
        await vi.waitFor(() => expect(text()).toContain("This page couldn't read the copies just now."))
    })
})
