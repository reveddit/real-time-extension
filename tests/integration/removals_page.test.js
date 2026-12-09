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
    removedOf,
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
// window's, or not answering; whom it watches, who's signed in, and whether
// the browser has a Reddit login
let background, asked, copied
beforeEach(async () => {
    background = { on: true, people: [], me: '', signedIn: true }
    asked = []
    copied = []
    await clearArchive()
})
// React runs a page's last effects in a task of its own: let it, before the
// next test's start takes the page's window away under it
afterEach(async () => {
    await new Promise(resolve => setTimeout(resolve, 20))
    closeArchiveStore()
})

const answer = async message => {
    asked.push(message)
    if (background.silent) return undefined
    if (background.private) return { ok: false, private: true }
    if (!background.on) return { ok: false, error: 'off', ...(background.kept && { kept: true }) }
    if (message.action === 'archive-removals') {
        return {
            ok: true,
            ...(await keptRemovals(message.community ?? '', message.offset ?? 0, 50, message.author ?? '')),
        }
    }
    if (message.action === 'archive-forget') {
        const forgotten = await forgetCopies(
            message.ids ? { ids: message.ids } : message.author ? { author: message.author } : { community: message.community },
        )
        return { ok: true, forgotten: forgotten.length }
    }
    // As the background answers, whose own rules are archive_watch.test.js's
    if (message.action === 'archive-watch') {
        const same = person => person.name.toLowerCase() === message.name.toLowerCase()
        if (message.op === 'list') {
            const removed = await removedOf(background.people.map(person => person.name))
            return {
                ok: true,
                people: background.people.map(person => ({ ...person, removed: removed.get(person.name.toLowerCase()) })),
                me: background.me,
                signedIn: background.signedIn,
                wait: background.wait === true,
                halved: background.halved === true,
            }
        }
        if (message.op === 'start') {
            const was = background.people.find(same)
            if (was) delete was.paused
            else background.people.push({ name: message.name, since: NOW })
            return { ok: true }
        }
        if (message.op === 'stop') {
            background.people = background.people.filter(person => !same(person))
            const forgotten = await forgetCopies({ author: message.name, watchOnly: true })
            return { ok: true, forgotten: forgotten.length }
        }
    }
}

// A copy kept only while watching its author (Step 4), which only a
// background read keeps: made here from one kept from a profile page
const keptOnlyWatching = (store, ids) =>
    new Promise((resolve, reject) => {
        const open = indexedDB.open('personal-archive')
        open.onsuccess = () => {
            const db = open.result
            const tx = db.transaction(store, 'readwrite')
            for (const id of ids) {
                const get = tx.objectStore(store).get(id)
                get.onsuccess = () => tx.objectStore(store).put({ ...get.result, profileOnly: 'watch', watched: true })
            }
            tx.oncomplete = () => {
                db.close()
                resolve()
            }
            tx.onerror = () => reject(tx.error)
        }
        open.onerror = () => reject(open.error)
    })

const openRemovals = async (search = '') => {
    const page = await openPage(async () => {
        const location = { search, href: PAGE + search }
        globalThis.window.location = location
        globalThis.window.history = {
            replaceState: vi.fn((_, __, url) => Object.assign(location, { href: url, search: new URL(url).search })),
        }
        // The copies' renderer parses with it (dom-helpers.ts setRedditHTML)
        vi.stubGlobal('DOMParser', DOMParser)
        // What "Copy a note" puts on the clipboard, or a clipboard refused
        globalThis.navigator.clipboard = {
            writeText: async text => {
                if (background.noClipboard) throw new Error('refused')
                copied.push(text)
            },
        }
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
    // The list items' words: the people watched, then the communities
    const items = () => Array.from(document.querySelectorAll('li')).map(li => li.textContent.replace(/\s+/g, ' ').trim())
    // A name typed and its watch asked for (react tracks the input's value,
    // so a change goes round it)
    const typeName = async value => {
        const input = document.querySelector('input[aria-label="Name of a person to watch"]')
        Object.getOwnPropertyDescriptor(page.window.HTMLInputElement.prototype, 'value').set.call(input, value)
        input.dispatchEvent(new page.window.Event('input', { bubbles: true }))
        // Typed, then sent, as a person does
        await vi.waitFor(() => expect(input.value).toBe(value))
        await new Promise(resolve => setTimeout(resolve, 0))
        input.closest('form').dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
    }
    const dialog = () => Array.from(document.querySelectorAll('dialog')).find(d => d.open)
    // A button of the dialog open
    const answerDialog = label => Array.from(dialog().querySelectorAll('button')).find(b => b.textContent === label).click()
    return { ...page, text, button, buttons, cards, words, items, typeName, dialog, answerDialog }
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
        expect(asked.find(m => m.action === 'archive-removals')).toEqual({
            action: 'archive-removals',
            community: 'askhistorians',
            offset: 0,
        })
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
        const removalsAsked = () => asked.filter(m => m.action === 'archive-removals').length
        const reads = removalsAsked()
        document.dispatchEvent(new globalThis.window.Event('visibilitychange'))
        await vi.waitFor(() => expect(removalsAsked()).toBe(reads + 2))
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
        expect(text()).toContain('When moderators or Reddit remove a post or comment you read, your copy can show in its place')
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

    // The popup's row counts the removals found since (the user's ask, 12-09)
    it('notes when it showed the removals, from before it asked, and not while hidden', async () => {
        await keepComments([comment('t1_a')])
        await showCopies('t3_post', ['t1_a'], NOW, 'thread')
        const before = Date.now()
        const { words, document, storageChanged, __getLocalStorage } = await openRemovals()
        await vi.waitFor(() => expect(words()).toHaveLength(1))
        const seen = __getLocalStorage().archive_removals_seen
        expect(seen).toBeGreaterThanOrEqual(before)
        expect(seen).toBeLessThanOrEqual(Date.now())
        // Read again in a hidden tab, as when Reddit limits reads: shown to no one
        delete __getLocalStorage().archive_removals_seen
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
        const reads = asked.filter(m => m.action === 'archive-removals').length
        storageChanged({ rate_limit_last_hit: { newValue: Date.now() } }, 'local')
        await vi.waitFor(() => expect(asked.filter(m => m.action === 'archive-removals')).toHaveLength(reads + 1))
        await new Promise(resolve => setTimeout(resolve, 20))
        expect(__getLocalStorage().archive_removals_seen).toBeUndefined()
    })

    it.each([
        ['off', { on: false }],
        ['in a private window', { private: true }],
        ['when the background doesn’t answer', { silent: true }],
    ])('notes nothing %s', async (_, state) => {
        Object.assign(background, state)
        const { text, __getLocalStorage } = await openRemovals()
        await vi.waitFor(() => expect(text()).toMatch(/Turn it on in options|Private windows keep no copies|couldn't read/))
        await new Promise(resolve => setTimeout(resolve, 20))
        expect(__getLocalStorage().archive_removals_seen).toBeUndefined()
    })
})

// Step 4's watching: the people watched, above the communities
describe('the people watched', () => {
    const HOUR = 60 * 60 * 1000

    // A copy changed as only a later piece of the plan changes it
    const changed = (store, id, changes) =>
        new Promise((resolve, reject) => {
            const open = indexedDB.open('personal-archive')
            open.onsuccess = () => {
                const db = open.result
                const tx = db.transaction(store, 'readwrite')
                const get = tx.objectStore(store).get(id)
                get.onsuccess = () => tx.objectStore(store).put({ ...get.result, ...changes })
                tx.oncomplete = () => {
                    db.close()
                    resolve()
                }
                tx.onerror = () => reject(tx.error)
            }
            open.onerror = () => reject(open.error)
        })

    it('says a copy kept only while watching was kept while watching its person, and where a listing of theirs showed a removal', async () => {
        await keepPosts([post('t3_w', { author: 'someone', seen: NOW - 3 * HOUR })], 'watch')
        await showPost('t3_w', true, NOW - HOUR, 'listing')
        await keepComments([comment('t1_w', { seen: NOW - 5 * HOUR })], new Map(), 'watch')
        await showCopies('t3_post', ['t1_w'], NOW - 2 * HOUR, 'check')
        await keepComments([comment('t1_r', { seen: NOW - 4 * HOUR })])
        await showCopies('t3_post', ['t1_r'], NOW - HOUR / 2, 'thread', new Map([['t1_r', true]]))
        await changed('comments', 't1_r', { how: 'listing' })
        background.people = [{ name: 'someone', since: NOW - DAY }]
        const { words, document } = await openRemovals('?u=someone')
        await vi.waitFor(() => expect(words()).toEqual(['Words of t1_r', 'Words of t3_w', 'Words of t1_w']))
        const cardTexts = Array.from(document.querySelectorAll('button'))
            .filter(b => b.textContent === 'Forget this copy')
            .map(b => b.closest('div').parentElement.textContent)
        expect(cardTexts[0]).toMatch(
            /Your copy, kept in this browser when you read it 4 hours ago\. Found removed 30 minutes ago, where Reddit's listing showed its own removal\./,
        )
        expect(cardTexts[1]).toMatch(
            /Your copy, kept in this browser while watching u\/someone, 3 hours ago\. Found removed 1 hour ago, where Reddit's listing showed a moderator's removal\./,
        )
        expect(cardTexts[2]).toMatch(
            /Your copy, kept in this browser while watching u\/someone, 5 hours ago\. Found removed 2 hours ago, by its own page on Reddit\./,
        )
    })

    it('lists each above the communities with their removals found and when last read, and shows one’s removals, the copies kept only while watching among them', async () => {
        await keepComments([
            comment('t1_a'),
            comment('t1_w'),
            comment('t1_o', { author: 'other' }),
            comment('t1_q', { author: 'quiet' }),
        ])
        await keptOnlyWatching('comments', ['t1_w'])
        await showCopies('t3_post', ['t1_o'], NOW - 3 * HOUR, 'thread')
        await showCopies('t3_post', ['t1_w'], NOW - 2 * HOUR, 'check')
        await showCopies('t3_post', ['t1_a'], NOW - HOUR, 'thread')
        background.people = [
            { name: 'SomeOne', since: NOW - DAY, readAt: NOW - 3 * HOUR },
            { name: 'quiet', since: NOW - HOUR },
        ]
        const { items, words, text, button, window } = await openRemovals()
        await vi.waitFor(() => expect(words()).toEqual(['Words of t1_a', 'Words of t1_o']))
        // The copy kept only while watching is under its person alone
        expect(items()).toEqual([
            'u/SomeOne 2 removed · read 3 hours ago',
            'u/quiet 0 removed · not read yet',
            'r/pics 2 removed',
        ])
        expect(text()).toContain(
            'People you watch' +
                'Posts and comments of people you watch that moderators or Reddit removed. Kept only in this browser.',
        )
        button('u/SomeOne').click()
        await vi.waitFor(() => expect(words()).toEqual(['Words of t1_a', 'Words of t1_w']))
        expect(window.location.search).toBe('?u=SomeOne')
        expect(asked.filter(m => m.action === 'archive-removals').at(-1)).toEqual({
            action: 'archive-removals',
            author: 'SomeOne',
            offset: 0,
        })
        expect(button('Stop watching u/SomeOne')).toBeDefined()
        expect(button('Forget their copies')).toBeDefined()
        button('all communities').click()
        await vi.waitFor(() => expect(words()).toEqual(['Words of t1_a', 'Words of t1_o']))
        expect(window.location.search).toBe('')
        // None of theirs found removed yet
        button('u/quiet').click()
        await vi.waitFor(() =>
            expect(text()).toContain('None yet. When moderators or Reddit remove a post or comment of theirs, it shows here.'),
        )
    })

    it('shows the person its address names, in any case, and only a name as Reddit gives one', async () => {
        await keepComments([comment('t1_a'), comment('t1_o', { author: 'other' })])
        await showCopies('t3_post', ['t1_a', 't1_o'], NOW, 'thread')
        background.people = [{ name: 'SomeOne', since: NOW - DAY }]
        const { words, text } = await openRemovals('?u=someone')
        await vi.waitFor(() => expect(words()).toEqual(['Words of t1_a']))
        expect(text()).toContain('Stop watching u/SomeOne')
        const all = await openRemovals('?u=../options')
        await vi.waitFor(() => expect(all.words()).toHaveLength(2))
    })

    it('asks before watching a name typed, in the confirmation’s words, and watches them on its yes', async () => {
        const { typeName, dialog, answerDialog, text, items, window } = await openRemovals()
        await vi.waitFor(() => expect(text()).toContain('No one yet.'))
        await typeName(' u/AskAnswerer ')
        await vi.waitFor(() => expect(dialog()).toBeDefined())
        expect(dialog().textContent).toBe(
            'Watch u/AskAnswerer?' +
                "Reveddit Real-Time will read u/AskAnswerer's newest posts and comments about 4 times a day, signed in " +
                'to Reddit as your second account if you connected one, otherwise as you, and tell you when moderators ' +
                "or Reddit remove one. With a second account, it also reads u/AskAnswerer's newest comments as you " +
                'once a day, to check that Reddit still shows them to you. ' +
                'Reddit limits how much an account reads, so these reads stay few: at most 6 pages ' +
                'an hour for everyone you watch, and fewer when Reddit pushes back. Their posts and comments are kept ' +
                'only in this browser and shown only once moderators or Reddit remove them. One they delete ' +
                'themselves is deleted from this browser too, once Reveddit Real-Time finds out. ' +
                "If Reddit stops showing u/AskAnswerer's profile, watching pauses: the " +
                'removals found so far stay, and everything else of theirs kept in this browser is deleted, with ' +
                'nothing more kept until you start again.' +
                'cancelwatch',
        )
        answerDialog('cancel')
        await vi.waitFor(() => expect(dialog()).toBeUndefined())
        expect(asked.filter(m => m.action === 'archive-watch' && m.op !== 'list')).toEqual([])
        await typeName('AskAnswerer')
        await vi.waitFor(() => expect(dialog()).toBeDefined())
        answerDialog('watch')
        await vi.waitFor(() => expect(items()).toEqual(['u/AskAnswerer 0 removed · not read yet', 'all communities']))
        expect(asked.filter(m => m.action === 'archive-watch' && m.op !== 'list')).toEqual([
            { action: 'archive-watch', op: 'start', name: 'AskAnswerer' },
        ])
        expect(window.location.search).toBe('?u=AskAnswerer')
        // Watched already, in another case: their removals, with no confirmation
        await typeName('askanswerer')
        await new Promise(resolve => setTimeout(resolve, 20))
        expect(dialog()).toBeUndefined()
        expect(asked.filter(m => m.op === 'start')).toHaveLength(1)
    })

    it.each([
        ['a name Reddit gives no one', 'a b', 'Reddit names are 3 to 20 letters, digits, - or _.'],
        ['a name too long', 'x'.repeat(21), 'Reddit names are 3 to 20 letters, digits, - or _.'],
        ['the person’s own, in any case', 'ME_myself', "That's you. Your own posts and comments are on History ↗"],
    ])('asks nothing for %s, and says why', async (_, typed, why) => {
        background.me = 'me_Myself'
        const { typeName, dialog, text } = await openRemovals()
        await vi.waitFor(() => expect(text()).toContain('No one yet.'))
        await typeName(typed)
        await vi.waitFor(() => expect(text()).toContain(why))
        expect(dialog()).toBeUndefined()
    })

    it('asks nothing for an eleventh person, and says why', async () => {
        background.people = Array.from({ length: 10 }, (_, i) => ({ name: `person${i}`, since: NOW }))
        const { typeName, dialog, text } = await openRemovals()
        await vi.waitFor(() => expect(text()).toContain('u/person9'))
        await typeName('person10')
        await vi.waitFor(() => expect(text()).toContain('You watch 10 people, the most at once. Stop watching someone first.'))
        expect(dialog()).toBeUndefined()
    })

    it('asks about the person its address names to watch, from the popup or the link menu, once', async () => {
        const { dialog, answerDialog, window, items } = await openRemovals('?watch=AskAnswerer')
        await vi.waitFor(() => expect(dialog()?.textContent).toMatch(/^Watch u\/AskAnswerer\?Reveddit Real-Time will read/))
        // The address no longer names them, so a reload doesn't ask again
        expect(window.location.search).toBe('')
        answerDialog('watch')
        await vi.waitFor(() => expect(items()).toEqual(['u/AskAnswerer 0 removed · not read yet', 'all communities']))
    })

    it('says the archive is off in the confirmation, linking to options, and watches no one', async () => {
        background.on = false
        const { dialog, answerDialog } = await openRemovals('?watch=AskAnswerer')
        await vi.waitFor(() => expect(dialog()).toBeDefined())
        expect(dialog().textContent).toContain(
            'Watching keeps their copies with yours, so it needs "Keep a private copy of posts and comments you read" on.',
        )
        const link = Array.from(dialog().querySelectorAll('a')).find(a => a.textContent === 'Turn it on in options ↗')
        expect(link.getAttribute('href')).toBe('/src/options.html#personal-archive')
        expect(Array.from(dialog().querySelectorAll('button')).map(b => b.textContent)).toEqual(['cancel'])
        answerDialog('cancel')
        await vi.waitFor(() => expect(dialog()).toBeUndefined())
        expect(asked.filter(m => m.op === 'start')).toEqual([])
    })

    it('stops watching after asking, keeping the copies read on Reddit, and forgets their copies after asking', async () => {
        await keepComments([comment('t1_a'), comment('t1_w'), comment('t1_o', { author: 'other' })])
        await keptOnlyWatching('comments', ['t1_w'])
        await showCopies('t3_post', ['t1_a', 't1_w', 't1_o'], NOW, 'thread')
        background.people = [{ name: 'someone', since: NOW - DAY }]
        const { words, button, dialog, answerDialog, text, items } = await openRemovals('?u=someone')
        await vi.waitFor(() => expect(words()).toHaveLength(2))
        button('Stop watching u/someone').click()
        await vi.waitFor(() => expect(dialog()).toBeDefined())
        expect(dialog().textContent).toBe(
            'Stop watching u/someone?' +
                'Their posts and comments kept only while watching are deleted from this browser. Ones you read on Reddit stay.' +
                'cancelstop watching',
        )
        answerDialog('stop watching')
        await vi.waitFor(() => expect(words()).toEqual(['Words of t1_a']))
        expect(asked).toContainEqual({ action: 'archive-watch', op: 'stop', name: 'someone' })
        expect(text()).toContain('No one yet.')
        expect(button('Stop watching u/someone')).toBeUndefined()
        expect(items()).toEqual(['all communities', 'r/pics 2 removed'])
        button('Forget their copies').click()
        await vi.waitFor(() => expect(dialog()).toBeDefined())
        expect(dialog().textContent).toBe(
            "Forget all copies of u/someone's posts and comments" +
                "This deletes every post and comment by u/someone that's kept in this browser, not only the removed " +
                "ones shown here. It can't be undone." +
                'cancelforget',
        )
        answerDialog('forget')
        await vi.waitFor(() => expect(words()).toEqual([]))
        expect(asked).toContainEqual({ action: 'archive-forget', author: 'someone' })
        expect((await keptRemovals('', 0, 50)).copies.map(c => c.id)).toEqual(['t1_o'])
    })

    it('shows a paused person’s state line, and starts them again with no confirmation', async () => {
        background.people = [{ name: 'someone', since: NOW - DAY, paused: NOW - HOUR }]
        const { text, button, dialog, items } = await openRemovals()
        await vi.waitFor(() =>
            expect(text()).toContain(
                "Reddit doesn't show u/someone's profile now. The removals found before stay, though one they " +
                    'delete later may still show. Everything else of theirs kept in this browser was deleted, and ' +
                    'nothing more is kept until you start again.',
            ),
        )
        // No read is coming, so not "not read yet"
        expect(items()[0]).toMatch(/^u\/someone 0 removedReddit doesn't show/)
        button('Start again').click()
        await vi.waitFor(() => expect(button('Start again')).toBeUndefined())
        expect(dialog()).toBeUndefined()
        expect(asked).toContainEqual({ action: 'archive-watch', op: 'start', name: 'someone' })
        await vi.waitFor(() => expect(items()).toEqual(['u/someone 0 removed · not read yet', 'all communities']))
    })

    it('says when a paused person was last read, as for anyone', async () => {
        background.people = [
            { name: 'someone', since: NOW - DAY, paused: NOW - HOUR },
            { name: 'other', since: NOW - DAY, readAt: NOW - 2 * HOUR, paused: NOW - HOUR },
        ]
        const { items } = await openRemovals()
        await vi.waitFor(() => expect(items()).toHaveLength(2))
        expect(items().map(item => item.split("Reddit doesn't")[0])).toEqual([
            'u/someone 0 removed',
            'u/other 0 removed · read 2 hours ago',
        ])
    })

    it.each([
        [false, 1],
        [true, 0],
    ])(
        'asks for a Reddit login under each person watched and not paused only while the browser has none (signed in: %s)',
        async (signedIn, lines) => {
            background.signedIn = signedIn
            background.people = [
                { name: 'someone', since: NOW - DAY },
                { name: 'other', since: NOW - DAY, paused: NOW - HOUR },
            ]
            const { text, button } = await openRemovals()
            await vi.waitFor(() => expect(button('Start again')).toBeDefined())
            expect(text().split('Sign in to Reddit to watch')).toHaveLength(lines + 1)
            expect(text()).toContain("Reddit doesn't show u/other's profile now.")
        },
    )
})

// Your own posts and comments first (the plan's section of that name): after
// a 429, checks and watch reads wait, and after one of them met it, their
// hourly caps are halved for a day, as the background says
// (archive_watch.test.js, own_first.test.js)
describe('while Reddit limits reads', () => {
    const WAIT =
        'Reddit is limiting reads from this browser, so checks and watching wait. Your own posts and comments are checked first.'
    const FEWER = 'Watching fewer people means fewer reads.'

    it('says at its top that checks and watching wait, and reads again when Reddit limits reads or monitoring reads through', async () => {
        await keepComments([comment('t1_a')])
        await showCopies('t3_post', ['t1_a'], NOW, 'thread')
        background.wait = true
        const { text, words, document, storageChanged } = await openRemovals()
        await vi.waitFor(() => expect(words()).toEqual(['Words of t1_a']))
        expect(document.querySelector('[role="status"]').textContent).toBe(WAIT)
        expect(text().indexOf(WAIT)).toBeLessThan(text().indexOf('People you watch'))
        // A monitoring cycle read through, which may end the wait
        background.wait = false
        storageChanged({ monitoring_clean_cycle: { newValue: NOW } }, 'local')
        await vi.waitFor(() => expect(text()).not.toContain(WAIT))
        expect(words()).toEqual(['Words of t1_a'])
        // Another 429
        background.wait = true
        storageChanged({ rate_limit_last_hit: { newValue: NOW } }, 'local')
        await vi.waitFor(() => expect(text()).toContain(WAIT))
    })

    it.each([
        ['halved, with someone watched', true, ['someone'], true],
        ['halved, with no one watched', true, [], false],
        ['whole, with someone watched', false, ['someone'], false],
    ])(
        'adds under the people watched that watching fewer means fewer reads, with the caps %s: %s',
        async (_, halved, names, says) => {
            background.halved = halved
            background.people = names.map(name => ({ name, since: NOW - DAY }))
            const { text } = await openRemovals()
            await vi.waitFor(() => expect(text()).toContain('People you watch'))
            expect(text().includes(FEWER)).toBe(says)
            if (says) {
                expect(text().indexOf(FEWER)).toBeGreaterThan(text().indexOf('u/someone'))
                expect(text()).not.toContain(WAIT)
            }
        },
    )
})

// Step 4's "Telling them": the person's own message, never sent for them
describe('the note for an author', () => {
    it('copies, on a moderator’s removal of a comment or a post, the note’s words naming where and when', async () => {
        const created = new Date(new Date(NOW).getFullYear(), 11, 3, 12).getTime()
        await keepComments([comment('t1_a', { created, subreddit: 'AskHistorians', post: 't3_ask', parent: 't3_ask' })])
        await keepPosts([post('t3_p', { created: new Date(2025, 4, 9, 12).getTime(), author: 'op' })], 'thread')
        await showCopies('t3_ask', ['t1_a'], NOW, 'thread')
        await showPost('t3_p', true, NOW - 1000)
        const { button, text } = await openRemovals()
        await vi.waitFor(() => expect(button('Copy a note for u/someone')).toBeDefined())
        button('Copy a note for u/someone').click()
        await vi.waitFor(() => expect(copied).toHaveLength(1))
        await vi.waitFor(() => expect(text()).toContain('Copied. Paste it in a message to them.'))
        expect(copied[0]).toBe(
            'Your comment in r/AskHistorians from December 3 was removed by moderators. Reddit may still show it to ' +
                'you, but not to others. I saw it with Reveddit Real-Time: https://www.reveddit.com/add-ons/real-time/',
        )
        button('Copy a note for u/op').click()
        await vi.waitFor(() => expect(copied).toHaveLength(2))
        expect(copied[1]).toBe(
            'Your post "Why did the Romans build roads?" in r/pics from May 9, 2025 was removed by moderators. ' +
                'Reddit may still show it to you, but not to others. I saw it with Reveddit Real-Time: ' +
                'https://www.reveddit.com/add-ons/real-time/',
        )
    })

    it('offers none on a removal Reddit made itself, nor one whose author is gone, and says when it can’t copy', async () => {
        await keepComments([
            comment('t1_r'),
            comment('t1_d', { author: '[deleted]' }),
            comment('t1_m', { author: 'moderated' }),
        ])
        await showCopies('t3_post', ['t1_r', 't1_d', 't1_m'], NOW, 'thread', new Map([['t1_r', true]]))
        background.noClipboard = true
        const { cards, buttons, button, text } = await openRemovals()
        await vi.waitFor(() => expect(cards()).toBe(3))
        expect(buttons('Copy a note for u/someone')).toEqual([])
        expect(buttons('Copy a note for u/[deleted]')).toEqual([])
        button('Copy a note for u/moderated').click()
        await vi.waitFor(() => expect(text()).toContain("Couldn't copy it."))
    })
})
