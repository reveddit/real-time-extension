// The history page as a person sees it: the real history.tsx over a fake DOM.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, vi, afterEach } from 'vitest'
import { REMOVED, UNLOCKED } from '../../src/src/common'
import { openPage } from '../mocks/extension-page.js'

// React runs a page's last effects in a task of its own: let it, before the
// next test's start takes the page's window away under it
afterEach(() => new Promise(resolve => setTimeout(resolve, 20)))

const openHistory = (sync, local, search = '') =>
    openPage(
        () => {
            globalThis.window.location = { search }
            // The welcome banner was dismissed
            vi.stubGlobal('localStorage', { getItem: () => '1' })
            return import('../../src/src/history.tsx')
        },
        { user_subscriptions: {}, other_subscriptions: {}, ...sync },
        local,
    )

// Before the first changes, with the welcome banner still up
describe("the history page's first scan", () => {
    const openFresh = (sync, local) =>
        openPage(
            () => {
                globalThis.window.location = { search: '' }
                vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} })
                return import('../../src/src/history.tsx')
            },
            { user_subscriptions: {}, other_subscriptions: {}, ...sync },
            local,
        )
    const SCANNING = 'Scanning your recent posts and comments…'
    const NONE = 'No actions observed since extension installation.'

    // A check whose lookup failed still ends, and writes last_check
    it("is scanning until a check has read the user's items, though checks have run", async () => {
        const { document, storageChanged, __getLocalStorage } = await openFresh(
            { last_check: 1700000000 },
            { last_logged_in_user: 'alice', own_items_check: { user: 'alice', failing: 1700000000000 } },
        )
        await vi.waitFor(() => expect(document.body.textContent).toContain(SCANNING))
        expect(document.body.textContent).not.toContain(NONE)

        const read = { user: 'alice', ok: Date.now() }
        __getLocalStorage().own_items_check = read
        storageChanged({ own_items_check: { newValue: read } }, 'local')
        await vi.waitFor(() => expect(document.body.textContent).toContain(NONE))
    })

    it('with nobody signed in to Reddit, a check that has run is enough', async () => {
        const { document } = await openFresh({ last_check: 1700000000 }, {})
        await vi.waitFor(() => expect(document.body.textContent).toContain(NONE))
    })
})

describe('the history page', () => {
    it("shows an account named other's changes with its words, apart from followed items'", async () => {
        const { document } = await openHistory(
            {
                user_subscriptions: { other: true },
                changes_u_other: [{ i: 't1_mine', o: 1, g: REMOVED, n: 0 }],
                changes_other: [{ i: 't1_followed', o: 2, g: REMOVED, n: 0 }],
            },
            {
                items_u_other: { t1_mine: { t: 'words of mine', c: 0, p: 't3_post' } },
                items_other: { t1_followed: { t: 'words I follow', c: 0, p: 't3_post' } },
            },
        )
        // Newest first
        const bodies = () => Array.from(document.querySelectorAll('.md-body')).map(body => body.textContent.trim())
        await vi.waitFor(() => expect(bodies()).toEqual(['words I follow', 'words of mine']))
    })

    // The extension can't tell a moderator's removal from Reddit's filters or admins (the user, 12-19)
    it('calls a removal removed, without saying who removed it', async () => {
        const { document } = await openHistory(
            { user_subscriptions: { alice: true }, changes_u_alice: [{ i: 't1_gone', o: 1, g: REMOVED, n: 0 }] },
            { items_u_alice: { t1_gone: { t: 'words of mine', c: 0, p: 't3_post' } } },
        )
        await vi.waitFor(() => expect(document.querySelector('.md-body')?.textContent.trim()).toBe('words of mine'))
        const labels = Array.from(document.querySelectorAll('label')).map(label => label.textContent.trim())
        expect(labels[0]).toBe('removed')
        const badge = Array.from(document.querySelectorAll('span, div')).find(
            element => element.textContent === 'removed' && !element.closest('label'),
        )
        expect(badge).toBeTruthy()
        expect(document.body.textContent).not.toMatch(/mod removed|moderator/i)
    })

    // Nothing kept says who wrote one, and u/other is somebody's account
    it.each([
        ['a comment you follow in r/pics', 't1_followed', { t: 'words I follow', c: 0, p: 't3_post', s: 'pics' }],
        ['a post you follow in r/pics', 't3_followed', { t: 'a title I follow', c: 0, s: 'pics' }],
        ['a comment you follow', 't1_old', { t: 'kept before its community was', c: 0 }],
    ])('calls a followed item "%s", with no username', async (words, id, kept) => {
        const { document } = await openHistory(
            { changes_other: [{ i: id, o: 1, g: REMOVED, n: 0 }] },
            { items_other: { [id]: kept } },
        )
        const about = () =>
            Array.from(document.querySelectorAll('span')).find(span => / you follow| by /.test(span.textContent))
        await vi.waitFor(() => expect(about()?.textContent).toBe(words))
        expect(document.body.textContent).not.toContain('u/')
    })

    // No version ever recorded an edit, so a filter for them could match nothing
    it.each([
        ['?filter=edited', [], ['words unlocked', 'words removed']],
        ['?filter=edited,removed', ['removed'], ['words removed']],
    ])('has no filter for edits, which an old link with %s leaves out', async (search, checked, shown) => {
        const { document } = await openHistory(
            {
                user_subscriptions: { alice: true },
                changes_u_alice: [
                    { i: 't1_gone', o: 1, g: REMOVED, n: 0 },
                    { i: 't1_open', o: 2, g: UNLOCKED, n: 0 },
                ],
            },
            { items_u_alice: { t1_gone: { t: 'words removed', c: 0 }, t1_open: { t: 'words unlocked', c: 0 } } },
            search,
        )
        const bodies = () => Array.from(document.querySelectorAll('.md-body')).map(body => body.textContent.trim())
        await vi.waitFor(() => expect(bodies()).toEqual(shown))
        const boxes = Array.from(document.querySelectorAll('input[type="checkbox"]'))
        const named = list => list.map(box => box.parentElement.textContent.trim())
        expect(named(boxes)).toEqual(['removed', 'user deleted', 'locked', 'unlocked', 'collapsed', 'approved'])
        expect(named(boxes.filter(box => box.checked))).toEqual(checked)
    })
})

// The post-install landing page (?welcome=1) offers the personal archive too
// (the user, 12-03), with one click to turn it on
describe('the welcome banner', () => {
    const openWelcome = local =>
        openPage(
            () => {
                globalThis.window.location = { search: '?welcome=1' }
                vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} })
                return import('../../src/src/history.tsx')
            },
            { user_subscriptions: {}, other_subscriptions: {} },
            local,
        )
    const invite = document => document.querySelector('.archive-invite')

    // The archive's invite names moderators or Reddit, from Reddit's own notices on what people read
    it('says what it tells of, without saying who removed content', async () => {
        const { document } = await openWelcome()
        const told = () =>
            Array.from(document.querySelectorAll('p')).find(p => p.textContent.includes("You'll be notified"))
        await vi.waitFor(() => expect(told()).toBeTruthy())
        expect(told().textContent.replace(/\s+/g, ' ').trim()).toBe(
            "reveddit real-time is now watching your Reddit comments and posts. You'll be notified whenever content " +
                'is removed, reapproved, locked, unlocked, or collapsed for others.',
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
        openPage(
            () => {
                globalThis.window.location = { search: '' }
                vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} })
                chrome.runtime.sendMessage = (message, callback) =>
                    callback?.(message.action === 'get-diag-status' ? status : undefined)
                return import('../../src/src/history.tsx')
            },
            { user_subscriptions: {}, other_subscriptions: {} },
            local,
        )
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

    it('with nobody signed in, the welcome says what it monitors', async () => {
        const { document } = await openWith({ error_status: 'checks_failing' })
        await vi.waitFor(() => expect(heading(document)).toBe('Monitoring your posts and comments'))
    })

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
    it.each(['own_comments_tab_failing', 'own_posts_tab_failing', 'viewer_pagination_unavailable'])(
        '%s points to the icon, as every warning does',
        async error_status => {
            const { document } = await openWith({ last_logged_in_user: 'alice', error_status })
            await vi.waitFor(() => expect(heading(document)).toBe('Monitoring u/alice'))
            expect(document.body.textContent).toContain(WARNING_LINE)
        },
    )

    it('checks through the profile pages, with no warning, say nothing of the icon, and monitoring is active', async () => {
        const { document } = await openWith({ last_logged_in_user: 'alice', own_list_on_pages: { since: 1 } })
        await vi.waitFor(() => expect(heading(document)).toBe('Monitoring is active for u/alice'))
        expect(document.body.textContent).not.toContain(WARNING_LINE)
    })
})
