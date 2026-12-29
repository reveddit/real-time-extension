// The history page as a person sees it: the real history.tsx over a fake DOM.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, vi, afterEach } from 'vitest'
import { APPROVED, COLLAPSED, LOCKED, PARENT_REMOVED, REMOVED, UNLOCKED } from '../../src/src/common'
import { ALL_PRIVATE } from '../mocks/background.js'
import { lastEffects, openHistory } from '../mocks/extension-page.js'

afterEach(lastEffects)

// The words of each action listed, in order
const bodies = document => Array.from(document.querySelectorAll('.md-body')).map(body => body.textContent.trim())
// The buttons above them, one for each kind of action
const kinds = document => Array.from(document.querySelectorAll('[role="group"] button'))
const named = buttons => buttons.map(button => button.textContent.trim())
const chosen = document => named(kinds(document).filter(button => button.getAttribute('aria-pressed') === 'true'))

// Before the first changes, with the welcome banner still up
describe("the history page's first scan", () => {
    const SCANNING = 'Scanning your recent posts and comments…'
    const NONE = 'No actions observed since extension installation.'

    // A check whose lookup failed still ends, and writes last_check
    it("is scanning until a check has read the user's items, though checks have run", async () => {
        const { document, storageChanged, __getLocalStorage } = await openHistory({
            sync: { last_check: 1700000000 },
            local: { last_logged_in_user: 'alice', own_items_check: { user: 'alice', failing: 1700000000000 } },
            banner: true,
        })
        await vi.waitFor(() => expect(document.body.textContent).toContain(SCANNING))
        expect(document.body.textContent).not.toContain(NONE)

        const read = { user: 'alice', ok: Date.now() }
        __getLocalStorage().own_items_check = read
        storageChanged({ own_items_check: { newValue: read } }, 'local')
        await vi.waitFor(() => expect(document.body.textContent).toContain(NONE))
    })

    // The last check that read any was of the account before (0.0.6.8 knows the new
    // one from its first Reddit page, before a check)
    it('is scanning again after a switch of accounts, open or not, until a check has read those of the new one', async () => {
        const ofAlice = { user: 'alice', ok: Date.now() }
        const local = { last_logged_in_user: 'alice', own_items_check: ofAlice }
        const { document, storageChanged, __getLocalStorage } = await openHistory({ local, banner: true })
        await vi.waitFor(() => expect(document.body.textContent).toContain(NONE))
        __getLocalStorage().last_logged_in_user = 'Bob'
        storageChanged({ last_logged_in_user: { oldValue: 'alice', newValue: 'Bob' } }, 'local')
        await vi.waitFor(() => expect(document.body.textContent).toContain(SCANNING))
        expect(document.querySelector('h2').textContent).toBe('Monitoring is active for u/Bob')

        const ofBob = { user: 'bob', ok: Date.now() }
        __getLocalStorage().own_items_check = ofBob
        storageChanged({ own_items_check: { newValue: ofBob } }, 'local')
        await vi.waitFor(() => expect(document.body.textContent).toContain(NONE))
        await lastEffects()
        const other = await openHistory({ local: { ...local, last_logged_in_user: 'carol' }, banner: true })
        await vi.waitFor(() => expect(other.document.body.textContent).toContain(SCANNING))
    })

    it.each([null, 'logged_in_view_unavailable'])('is none with no account known, with %s up', async error_status => {
        const { document } = await openHistory({ local: { error_status }, banner: true })
        await vi.waitFor(() => expect(document.body.textContent).toContain(NONE))
        await lastEffects()
        expect(document.body.textContent).not.toContain(SCANNING)
    })
})

describe('the history page', () => {
    it("shows an account named other's changes with its words, apart from followed items'", async () => {
        const { document } = await openHistory({
            sync: {
                user_subscriptions: { other: true },
                changes_u_other: [{ i: 't1_mine', o: 1, g: REMOVED, n: 0 }],
                changes_other: [{ i: 't1_followed', o: 2, g: REMOVED, n: 0 }],
            },
            local: {
                items_u_other: { t1_mine: { t: 'words of mine', c: 0, p: 't3_post' } },
                items_other: { t1_followed: { t: 'words I follow', c: 0, p: 't3_post' } },
            },
        })
        // Newest first
        await vi.waitFor(() => expect(bodies(document)).toEqual(['words I follow', 'words of mine']))
    })

    // The extension can't tell a moderator's removal from Reddit's filters or admins (the user, 12-19)
    // The site looks an item up by its id alone only for people with an API key
    it('links to reveddit.com at the thread, and not where the post isn’t known', async () => {
        const { document } = await openHistory({
            sync: {
                user_subscriptions: { alice: true },
                changes_u_alice: ['t1_full', 't1_nosub', 't1_nopost', 't3_post', 't3_gone'].map((i, n) => ({
                    i,
                    o: 9 - n,
                    g: REMOVED,
                    n: 0,
                })),
            },
            local: {
                items_u_alice: {
                    t1_full: { t: 'words', c: 0, p: 't3_abc', s: 'pics' },
                    t1_nosub: { t: 'words', c: 0, p: 't3_abc' },
                    t1_nopost: { t: 'words', c: 0, s: 'pics' },
                    t3_post: { t: 'title', c: 0, s: 'pics' },
                },
            },
        })
        await vi.waitFor(() => expect(document.querySelectorAll('.md-body, a').length).toBeGreaterThan(6))
        const links = Array.from(document.querySelectorAll('a')).filter(a =>
            a.textContent.startsWith('View on reveddit'),
        )
        expect(links.map(a => a.getAttribute('href').replace('https://www.reveddit.com', ''))).toEqual([
            '/v/pics/comments/abc/-/full/?context=3#t1_full',
            '/comments/abc/-/nosub/?context=3#t1_nosub',
            '/v/pics/comments/post/',
            '/comments/gone/',
        ])
    })

    it('calls a removal removed, without saying who removed it', async () => {
        const { document } = await openHistory({
            sync: {
                user_subscriptions: { alice: true },
                changes_u_alice: [
                    { i: 't1_gone', o: 2, g: REMOVED, n: 0 },
                    { i: 't1_open', o: 1, g: UNLOCKED, n: 0 },
                ],
            },
            local: { items_u_alice: { t1_gone: { t: 'words of mine', c: 0, p: 't3_post' } } },
        })
        await vi.waitFor(() => expect(bodies(document)[0]).toBe('words of mine'))
        expect(named(kinds(document))).toContain('Removed 1')
        const badge = Array.from(document.querySelectorAll('span, div')).find(
            element => element.textContent === 'removed',
        )
        expect(badge).toBeTruthy()
        expect(document.body.textContent).not.toMatch(/mod removed|moderator/i)
    })

    // Its own comment is still up, so it's no removal and isn't red
    it('says a comment’s parent was removed, apart from removals, and what that does', async () => {
        const { document } = await openHistory({
            sync: {
                user_subscriptions: { alice: true },
                changes_u_alice: [
                    { i: 't1_reply', o: 7200, g: PARENT_REMOVED, n: 0 },
                    { i: 't1_folded', o: 3600, g: COLLAPSED, n: 0 },
                ],
            },
            local: { items_u_alice: { t1_reply: { t: 'my reply', c: 3600, p: 't3_post' } } },
        })
        await vi.waitFor(() => expect(bodies(document)[0]).toBe('my reply'))
        expect(named(kinds(document))).toEqual(['All 2', 'Collapsed 1', 'Parent removed 1'])
        const text = document.body.textContent
        expect(text).toContain('parent first seen removed 1 hour after creation')
        expect(text).toContain(
            "The comment this one replies to was removed. Others can still read yours, but it's harder to see in the thread.",
        )
        const badge = words =>
            Array.from(document.querySelectorAll('span')).find(element => element.textContent === words).className
        expect(badge('parent removed')).toBe(badge('collapsed for others'))
    })

    // "Others can still read yours" isn't so once it's removed too
    it.each([
        ['parent removed', PARENT_REMOVED, 'Others can still read yours'],
        ['collapsed for others', COLLAPSED, 'Others see this comment folded in its thread'],
    ])('says no more of how others see a comment %s once that one is removed', async (words, kind, note) => {
        const cards = async changes => {
            const { document } = await openHistory({
                sync: {
                    user_subscriptions: { alice: true },
                    changes_u_alice: changes.map(([i, o, g]) => ({ i, o, g, n: 0 })),
                },
            })
            await vi.waitFor(() => expect(document.body.textContent).toContain(words))
            const said = document.body.textContent
            await lastEffects()
            return said.split(note).length - 1
        }
        expect(await cards([['t1_reply', 3600, kind]])).toBe(1)
        expect(
            await cards([
                ['t1_reply', 3600, kind],
                ['t1_reply', 7200, REMOVED],
            ]),
        ).toBe(0)
        // Put back since, others see it as before
        const undone = [
            ['t1_reply', 9000, APPROVED],
            ['t1_reply', 3600, kind],
            ['t1_reply', 7200, REMOVED],
        ]
        expect(await cards(undone)).toBe(1)
        // Another one's removal, or its own before, says nothing of it
        expect(
            await cards([
                ['t1_reply', 3600, kind],
                ['t1_other', 7200, REMOVED],
            ]),
        ).toBe(1)
        expect(
            await cards([
                ['t1_reply', 1800, REMOVED],
                ['t1_reply', 2400, APPROVED],
                ['t1_reply', 3600, kind],
            ]),
        ).toBe(1)
    })

    // As from a newer version on another of the person's computers
    it('names a change of a kind it doesn’t know', async () => {
        const { document } = await openHistory({
            sync: { user_subscriptions: { alice: true }, changes_u_alice: [{ i: 't1_new', o: 7200, g: 99, n: 0 }] },
            local: { items_u_alice: { t1_new: { t: 'my words', c: 3600, p: 't3_post' } } },
        })
        await vi.waitFor(() => expect(bodies(document)[0]).toBe('my words'))
        expect(Array.from(document.querySelectorAll('span')).map(span => span.textContent)).toContain('changed')
        expect(document.body.textContent).toContain('changed 1 hour after creation')
    })

    // Nothing kept says who wrote one, and u/other is somebody's account
    it.each([
        ['a comment you follow in r/pics', 't1_followed', { t: 'words I follow', c: 0, p: 't3_post', s: 'pics' }],
        ['a post you follow in r/pics', 't3_followed', { t: 'a title I follow', c: 0, s: 'pics' }],
        ['a comment you follow', 't1_old', { t: 'kept before its community was', c: 0 }],
    ])('calls a followed item "%s", with no username', async (words, id, kept) => {
        const { document } = await openHistory({
            sync: { changes_other: [{ i: id, o: 1, g: REMOVED, n: 0 }] },
            local: { items_other: { [id]: kept } },
        })
        const about = () =>
            Array.from(document.querySelectorAll('span')).find(span => / you follow| by /.test(span.textContent))
        await vi.waitFor(() => expect(about()?.textContent).toBe(words))
        expect(document.body.textContent).not.toContain('u/')
    })
})

// Each action's own time, and the time its comment was written
describe("the history's filter and order", () => {
    const ACTIONS = {
        t1_quick: [REMOVED, 400, 390],
        t1_lock: [LOCKED, 300, 100],
        t1_slow: [REMOVED, 200, 50],
        t1_back: [APPROVED, 100, 80],
        // Its record has no time
        t1_lost: [REMOVED, 350],
    }
    const openWith = ids =>
        openHistory({
            sync: {
                user_subscriptions: { alice: true },
                changes_u_alice: ids.map(i => ({ i, o: ACTIONS[i][1], g: ACTIONS[i][0], n: 0 })),
            },
            local: { items_u_alice: Object.fromEntries(ids.map(i => [i, { t: i.slice(3), c: ACTIONS[i][2] }])) },
        })
    const ALL = ['t1_quick', 't1_lock', 't1_slow', 't1_back']
    const press = (document, name) =>
        kinds(document)
            .find(button => named([button])[0].startsWith(name))
            .click()

    it('has a button for each kind there is, with its count, and none for the rest', async () => {
        const { document } = await openWith(ALL)
        await vi.waitFor(() => expect(named(kinds(document))).toEqual(['All 4', 'Removed 2', 'Locked 1', 'Approved 1']))
        expect(chosen(document)).toEqual(['All 4'])
    })

    it('shows the kinds chosen, together, and all of them again', async () => {
        const { document } = await openWith(ALL)
        await vi.waitFor(() => expect(bodies(document)).toEqual(['quick', 'lock', 'slow', 'back']))
        const steps = [
            ['Removed', ['Removed 2'], ['quick', 'slow']],
            ['Locked', ['Removed 2', 'Locked 1'], ['quick', 'lock', 'slow']],
            ['Removed', ['Locked 1'], ['lock']],
            ['All', ['All 4'], ['quick', 'lock', 'slow', 'back']],
            ['Approved', ['Approved 1'], ['back']],
            // The last one chosen, taken away
            ['Approved', ['All 4'], ['quick', 'lock', 'slow', 'back']],
        ]
        for (const [name, pressed, shown] of steps) {
            press(document, name)
            await vi.waitFor(() => expect(bodies(document)).toEqual(shown))
            expect(chosen(document)).toEqual(pressed)
        }
    })

    it('lists the newest action first, or the newest comment, or the longest one took', async () => {
        const { document, window } = await openWith(Object.keys(ACTIONS))
        await vi.waitFor(() => expect(bodies(document)).toEqual(['quick', 'lost', 'lock', 'slow', 'back']))
        const menu = document.querySelector('select')
        expect(menu.closest('label').textContent).toMatch(/^Sort by/)
        // One whose own time isn't known comes last where that counts
        for (const [value, shown] of [
            ['created', ['quick', 'lock', 'back', 'slow', 'lost']],
            ['delta', ['lock', 'slow', 'back', 'quick', 'lost']],
            ['observed', ['quick', 'lost', 'lock', 'slow', 'back']],
        ]) {
            menu.querySelector(`option[value="${value}"]`).selected = true
            menu.dispatchEvent(new window.Event('change', { bubbles: true }))
            await vi.waitFor(() => expect(bodies(document)).toEqual(shown))
        }
    })

    it('leaves out what would change nothing: the kinds where there is one, and the order of a single action', async () => {
        const one = await openWith(['t1_quick'])
        await vi.waitFor(() => expect(bodies(one.document)).toEqual(['quick']))
        expect(one.document.querySelector('[role="group"], select')).toBeNull()

        const two = await openWith(['t1_quick', 't1_slow'])
        await vi.waitFor(() => expect(bodies(two.document)).toEqual(['quick', 'slow']))
        expect(kinds(two.document)).toEqual([])
        expect(two.document.querySelector('select')).toBeTruthy()
    })

    // Only the newest changes are kept, so an older one drops out
    it('keeps the button of a chosen kind that has none left, and says so beside one for all', async () => {
        const { document, storageChanged, __getSyncStorage } = await openWith(['t1_quick', 't1_lock'])
        await vi.waitFor(() => expect(bodies(document)).toEqual(['quick', 'lock']))
        press(document, 'Locked')
        await vi.waitFor(() => expect(bodies(document)).toEqual(['lock']))
        __getSyncStorage().changes_u_alice.pop()
        storageChanged({ changes_u_alice: { newValue: [] } }, 'sync')
        await vi.waitFor(() => expect(named(kinds(document))).toEqual(['All 1', 'Removed 1', 'Locked 0']))
        expect(chosen(document)).toEqual(['Locked 0'])
        expect(document.body.textContent).toContain('No events match the current filter.')
        press(document, 'All')
        await vi.waitFor(() => expect(bodies(document)).toEqual(['quick']))
    })
})

// The popup's row for an account and its notification open the page at what was
// unseen (storage.ts historyUrlFor). It opened at its top, so a click on an
// account whose changes were old showed another's (the user, 12-24).
describe("the history page opened at an account's change", () => {
    const SYNC = {
        user_subscriptions: { alice: true, bob: true },
        changes_u_alice: [
            { i: 't1_a1', o: 90, g: REMOVED, n: 0 },
            { i: 't1_a2', o: 80, g: REMOVED, n: 0 },
        ],
        // t1_b1 was removed, then approved: a row for each, the later first
        changes_u_bob: [
            { i: 't1_b1', o: 10, g: REMOVED, n: 0 },
            { i: 't1_b2', o: 20, g: REMOVED, n: 0 },
            { i: 't1_b1', o: 30, g: APPROVED, n: 0 },
        ],
    }
    const open = async (search, banner = false) => {
        const scrolledTo = []
        const replaceState = vi.fn()
        const prepare = () => {
            const { window } = globalThis
            window.location.pathname = '/src/history.html'
            window.history = { replaceState }
            // What's scrolled to, by its label and its words, which are its id here
            window.HTMLElement.prototype.scrollIntoView = function () {
                scrolledTo.push(this.textContent.match(/^(removed|approved).*?(t1_[ab]\d)/).slice(1))
            }
        }
        const page = await openHistory({ sync: SYNC, search, banner, prepare })
        await vi.waitFor(() => expect(page.document.querySelectorAll('.md-body')).toHaveLength(5))
        return { ...page, scrolledTo, replaceState }
    }

    it('scrolls to its latest row, once, and forgets it for a reload', async () => {
        const { document, storageChanged, __getSyncStorage, scrolledTo, replaceState } = await open('?u=bob&at=t1_b1')
        expect(scrolledTo).toEqual([['approved', 't1_b1']])
        expect(replaceState.mock.calls).toEqual([[null, '', '/src/history.html']])

        // A check finds more while the page is read: the rows there stay, which
        // the browser goes by to keep the reader's place
        const rows = [...document.querySelectorAll('.md-body')]
        __getSyncStorage().changes_u_alice.push({ i: 't1_a3', o: 100, g: REMOVED, n: 0 })
        storageChanged({ changes_u_alice: { newValue: [] } }, 'sync')
        await vi.waitFor(() => expect(document.querySelectorAll('.md-body')).toHaveLength(6))
        expect([...document.querySelectorAll('.md-body')].slice(1)).toEqual(rows)
        expect(rows.every(row => row.isConnected)).toBe(true)
        expect(scrolledTo).toHaveLength(1)
    })

    // Followed items' rows have no account, nor has their address
    it("scrolls to a followed item's, not to an account's of the same one", async () => {
        const scrolledTo = []
        const { document } = await openHistory({
            sync: { ...SYNC, changes_other: [{ i: 't1_a2', o: 5, g: REMOVED, n: 0 }] },
            search: '?at=t1_a2',
            prepare: () => {
                const { window } = globalThis
                window.location.pathname = '/src/history.html'
                window.history = { replaceState() {} }
                window.HTMLElement.prototype.scrollIntoView = function () {
                    scrolledTo.push(this.textContent)
                }
            },
        })
        await vi.waitFor(() => expect(document.querySelectorAll('.md-body')).toHaveLength(6))
        expect(scrolledTo).toHaveLength(1)
        expect(scrolledTo[0]).toContain('a comment you follow')
    })

    it('scrolls to the first row under the welcome banner, which fills the top', async () => {
        const { scrolledTo } = await open('?u=alice&at=t1_a1', true)
        expect(scrolledTo).toEqual([['removed', 't1_a1']])
    })

    it.each([
        ['with nothing to open at', '', 0],
        ['at the first row, which it shows', '?u=alice&at=t1_a1', 1],
        ["at a change the page doesn't list", '?u=bob&at=t1_gone', 1],
        ["at another account's", '?u=bob&at=t1_a2', 1],
    ])('stays at the top %s', async (_, search, forgotten) => {
        const { scrolledTo, replaceState } = await open(search)
        expect(scrolledTo).toEqual([])
        expect(replaceState).toHaveBeenCalledTimes(forgotten)
    })
})

// The post-install landing page (?welcome=1) offers the personal archive too
// (the user, 12-03), with one click to turn it on
describe('the welcome banner', () => {
    // That address is opened once the account is known (background.ts, welcome.tsx)
    const openWelcome = () =>
        openHistory({ local: { last_logged_in_user: 'alice' }, search: '?welcome=1', banner: true })
    const invite = document => document.querySelector('.archive-invite')

    // The archive's invite names moderators or Reddit, from Reddit's own notices on what people read
    it('says what it tells of, without saying who removed content', async () => {
        const { document } = await openWelcome()
        const told = () =>
            Array.from(document.querySelectorAll('p')).find(p => p.textContent.includes("You'll be notified"))
        await vi.waitFor(() => expect(told()).toBeTruthy())
        expect(told().textContent.replace(/\s+/g, ' ').trim()).toBe(
            "reveddit real-time is now watching your Reddit comments and posts. You'll be notified whenever content " +
                'is removed, reapproved, locked, unlocked, or collapsed for others, or a comment you replied to is removed.',
        )
    })

    it('offers the archive, and turns it on with one click', async () => {
        const page = await openWelcome()
        await vi.waitFor(() => expect(invite(page.document)).toBeTruthy())
        expect(invite(page.document).querySelector('h3').textContent).toBe(
            'Keep a private copy of posts and comments you read?',
        )
        ;[...invite(page.document).querySelectorAll('button')].find(b => b.textContent === 'Turn it on').click()
        await vi.waitFor(() => expect(page.__getLocalStorage().personal_archive).toMatchObject({ on: true }))
        page.storageChanged({ personal_archive: { newValue: page.__getLocalStorage().personal_archive } }, 'local')
        await vi.waitFor(() => expect(invite(page.document).textContent).toContain("It's on."))
    })
})

// What the toolbar icon's ! says, where a person looks for their removals
describe('a warning about checks', () => {
    const WARNING_LINE =
        "⚠ Your posts and comments may not be checked right now. Click the extension's icon in your toolbar to see why."
    const openWith = (local, status = {}) =>
        openHistory({
            local,
            banner: true,
            prepare: () => {
                chrome.runtime.sendMessage = (message, callback) =>
                    callback?.(message.action === 'get-diag-status' ? status : undefined)
            },
        })
    const heading = document => document.querySelector('h2')?.textContent

    it('stands first while a warning does, and the welcome says monitoring, not active', async () => {
        const page = await openWith({ last_logged_in_user: 'alice', error_status: 'checks_failing' })
        await vi.waitFor(() => expect(heading(page.document)).toBe('Monitoring u/alice'))
        const all = Array.from(page.document.querySelectorAll('*'))
        const line = all.find(element => element.textContent === WARNING_LINE)
        expect(all.indexOf(line)).toBeLessThan(all.indexOf(page.document.querySelector('h2')))

        page.storageChanged({ error_status: { oldValue: 'checks_failing' } }, 'local')
        await vi.waitFor(() => expect(heading(page.document)).toBe('Monitoring is active for u/alice'))
        expect(page.document.body.textContent).not.toContain(WARNING_LINE)
    })

    // Nothing is checked till that ends, and no warning says so (monitoring.ts)
    it('stands while a second account signs in, and goes as that ends', async () => {
        const viewer_connect = { started: Date.now(), mainUser: 'alice', main: [] }
        const page = await openWith({ last_logged_in_user: 'alice', viewer_connect })
        await vi.waitFor(() => expect(heading(page.document)).toBe('Monitoring u/alice'))
        expect(page.document.body.textContent).toContain(WARNING_LINE)
        page.storageChanged({ viewer_connect: { oldValue: viewer_connect } }, 'local')
        await vi.waitFor(() => expect(heading(page.document)).toBe('Monitoring is active for u/alice'))
        expect(page.document.body.textContent).not.toContain(WARNING_LINE)
        page.storageChanged({ viewer_connect: { newValue: viewer_connect } }, 'local')
        await vi.waitFor(() => expect(heading(page.document)).toBe('Monitoring u/alice'))
    })

    // They may be logged in all the same, which the popup's warning says more of
    it.each(['checks_failing', 'logged_in_view_unavailable'])(
        'stands with %s up and no account known yet, and the welcome says what it monitors',
        async error_status => {
            const { document } = await openWith({ error_status })
            await vi.waitFor(() => expect(heading(document)).toBe('Monitoring your posts and comments'))
            expect(document.body.textContent).toContain(WARNING_LINE)
            expect(document.body.textContent).not.toContain('Log in to Reddit')
        },
    )

    // The status line's own words (diag-status.ts): "last check", with a ⚠
    // while checks read none of the person's items (the owner, 12-19), and
    // the ⚠'s words on hover and for screen readers
    const statusLine = document =>
        [...document.querySelectorAll('span')].find(span => /^(⚠ )?last check/.test(span.textContent))

    it('says under the title when the last check that read them was, with a ⚠ and its words, as the popup does', async () => {
        const at = new Date(2026, 11, 17, 14, 14).getTime()
        const { document } = await openWith(
            { last_logged_in_user: 'alice', error_status: 'checks_failing' },
            { itemsCheckedAt: at, itemsFailingSince: at + 60000 },
        )
        await vi.waitFor(() => expect(statusLine(document)).toBeTruthy())
        const when = `Dec 17, ${new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
        const words = `Checks since ${when} couldn't read your posts and comments. The extension keeps trying.`
        expect(statusLine(document).textContent).toBe(`⚠ last check ${when}`)
        expect(statusLine(document).getAttribute('title')).toBe(words)
        expect(statusLine(document).querySelector('[role="img"]').getAttribute('aria-label')).toBe(words)
        expect(document.body.textContent).not.toContain('last good check')
    })

    it('has no ⚠ on its status line while checks read them', async () => {
        const at = new Date(2026, 11, 17, 14, 14).getTime()
        const { document } = await openWith(
            { last_logged_in_user: 'alice' },
            { lastCheck: at / 1000, itemsCheckedAt: at },
        )
        await vi.waitFor(() => expect(statusLine(document)).toBeTruthy())
        expect(statusLine(document).textContent).toBe(
            `last check Dec 17, ${new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`,
        )
        expect(statusLine(document).hasAttribute('title')).toBe(false)
        expect(statusLine(document).querySelector('[role="img"]')).toBeNull()
    })

    // While Reddit refuses its usual answers (PLAN-IF-JSON-CLOSES-2026-12.md):
    // the backup's warnings point to the icon like any other, and its quiet
    // line about the profile pages, which isn't a warning, doesn't
    it.each([
        'own_comments_tab_failing',
        'own_posts_tab_failing',
        'own_item_pages_failing',
        'viewer_pagination_unavailable',
    ])('%s points to the icon, as every warning does', async error_status => {
        const { document } = await openWith({ last_logged_in_user: 'alice', error_status })
        await vi.waitFor(() => expect(heading(document)).toBe('Monitoring u/alice'))
        expect(document.body.textContent).toContain(WARNING_LINE)
    })

    it('checks through the profile pages, with no warning, say nothing of the icon, and monitoring is active', async () => {
        const { document } = await openWith({ last_logged_in_user: 'alice', own_list_on_pages: { since: 1 } })
        await vi.waitFor(() => expect(heading(document)).toBe('Monitoring is active for u/alice'))
        expect(document.body.textContent).not.toContain(WARNING_LINE)
    })
})

// Nothing of theirs is checked, so the page says what a login adds, as the popup
// does (popup_page.test.js), and nothing of monitoring (the user, 12-29)
describe('someone no account is known for', () => {
    const LOGIN_ADDS =
        'Want to know when your own posts and comments are removed, or ones you follow, or ones by people you watch? Log in to Reddit in this browser.'
    const NONE = 'No actions observed since extension installation.'
    const OFFER = 'Keep a private copy of posts and comments you read?'
    const CHECKS = /not be checked|monitoring|now watching|be notified|scanning/i
    const open = ({ local, ...more } = {}) =>
        openHistory({ local: { error_status: 'needs_user', ...local }, banner: true, ...more })
    const words = ({ document }) => document.getElementById('root').textContent
    const buttons = ({ document }) => [...document.querySelectorAll('button')].map(b => b.textContent.trim())
    const press = ({ document }, name) =>
        [...document.querySelectorAll('button')].find(b => b.textContent.trim() === name).click()

    it.each([
        ['new to the page', true],
        ['who dismissed its welcome', false],
    ])('reads only that at its top, keeping copies, %s', async (_, banner) => {
        const page = await open({ local: { personal_archive: { on: true } }, banner })
        await vi.waitFor(() => expect(words(page)).toContain(NONE))
        await lastEffects()
        expect(words(page).split('History')[0]).toBe(LOGIN_ADDS)
        expect(words(page)).not.toMatch(CHECKS)
    })

    it('is offered copies below it, and may dismiss that and have it back', async () => {
        const page = await open()
        await vi.waitFor(() => expect(words(page)).toContain(OFFER))
        expect(words(page).startsWith(LOGIN_ADDS + OFFER)).toBe(true)
        expect(words(page)).not.toMatch(CHECKS)
        press(page, 'Turn it on')
        await vi.waitFor(() => expect(page.__getLocalStorage().personal_archive).toMatchObject({ on: true }))
        page.storageChanged({ personal_archive: { newValue: page.__getLocalStorage().personal_archive } }, 'local')
        await vi.waitFor(() => expect(words(page)).toContain("It's on."))
        press(page, 'Got it')
        await vi.waitFor(() => expect(words(page).split('History')[0]).toBe(`${LOGIN_ADDS}show welcome message`))
        expect(words(page)).toContain(NONE)
        expect(words(page)).not.toMatch(CHECKS)
        press(page, 'show welcome message')
        await vi.waitFor(() => expect(words(page)).toContain(OFFER))
    })

    // No check goes by a private window's login, and copies are never kept there, so
    // there's nothing to offer or bring back
    it.each([true, false])('is only sent to a normal window from a private one, its welcome up: %s', async banner => {
        const prepare = () => (chrome.extension = { inIncognitoContext: true })
        const page = await open({ banner, prepare })
        await vi.waitFor(() => expect(words(page)).toContain(NONE))
        await lastEffects()
        expect(words(page).split('History')[0]).toBe(
            LOGIN_ADDS.replace('in this browser.', 'in a normal window, not a private or incognito one.'),
        )
    })

    // Set to never remember history, Firefox has no normal window to send them to, and
    // checks go by the private ones' login. Watching needs copies, which aren't kept.
    it.each([true, false])('reads of what works where every window is private, its welcome up: %s', async banner => {
        const prepare = () => {
            vi.stubGlobal('__BUILT_FOR__', 'firefox')
            chrome.extension = { ...ALL_PRIVATE }
        }
        const page = await open({ banner, prepare })
        await vi.waitFor(() => expect(words(page)).toContain(NONE))
        await lastEffects()
        expect(words(page).split('History')[0]).toBe(LOGIN_ADDS.replace(', or ones by people you watch?', '?'))
    })

    it('sees the changes that another computer of theirs synced', async () => {
        const o = Math.floor(Date.now() / 1000)
        const page = await open({
            sync: { user_subscriptions: { alice: true }, changes_u_alice: [{ i: 't1_a', o, g: 1, n: 0 }] },
        })
        await vi.waitFor(() => expect(words(page)).toContain('u/alice'))
        expect(words(page).startsWith(LOGIN_ADDS)).toBe(true)
        expect(words(page)).not.toContain(NONE)
    })

    it('reads of monitoring once their login is seen', async () => {
        const page = await open()
        await vi.waitFor(() => expect(words(page)).toContain(LOGIN_ADDS))
        page.storageChanged({ last_logged_in_user: { newValue: 'alice' } }, 'local')
        page.storageChanged({ error_status: { oldValue: 'needs_user' } }, 'local')
        await vi.waitFor(() =>
            expect(page.document.querySelector('h2')?.textContent).toBe('Monitoring is active for u/alice'),
        )
        expect(words(page)).not.toContain(LOGIN_ADDS)
    })

    // That login would be taken for the second account
    it("isn't told to log in while a second account signs in", async () => {
        const viewer_connect = { started: Date.now(), mainUser: '', main: [] }
        const page = await open({ local: { viewer_connect } })
        await vi.waitFor(() => expect(words(page)).toContain('may not be checked right now'))
        expect(words(page)).not.toContain('Log in to Reddit')
        expect(words(page)).not.toMatch(/monitoring|now watching/i)
        page.storageChanged({ viewer_connect: { oldValue: viewer_connect } }, 'local')
        await vi.waitFor(() => expect(words(page).startsWith(LOGIN_ADDS)).toBe(true))
        expect(words(page)).not.toMatch(CHECKS)
    })

    it('is warned as before if they were logged in here once', async () => {
        const page = await open({ local: { last_logged_in_user: 'alice' } })
        await vi.waitFor(() => expect(page.document.querySelector('h2')?.textContent).toBe('Monitoring u/alice'))
        expect(words(page)).toContain('may not be checked right now')
        expect(words(page)).not.toContain('Log in to Reddit')
        expect(buttons(page)).toContain('Got it')
    })
})
