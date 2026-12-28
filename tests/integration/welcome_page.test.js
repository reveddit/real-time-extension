// The welcome page as a person sees it who installs with nobody signed in to
// Reddit: the real welcome.tsx over a fake DOM. It offers copies of what they
// read, which need no login. It polls the background's Connect, whose reads
// carry the background's request headers, and which subscribes the user and
// starts their first check itself (background_clicks.test.js).

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, vi, afterEach } from 'vitest'
import { lastEffects, openPage } from '../mocks/extension-page.js'

afterEach(lastEffects)

// Emotion loads once for this file, and puts every page's styles in the first
// one's head
let styles
const open = async (...args) => {
    const page = await openPage(...args)
    styles ??= page.document.head
    return page
}

describe('the welcome page', () => {
    it('asks the background to connect, quietly, and goes to history once it has', async () => {
        const sent = []
        const { document, window, __getSyncStorage } = await open(
            async () => {
                globalThis.window.location = { href: '' }
                vi.stubGlobal('fetch', vi.fn())
                const { default: browser } = await import('../mocks/webextension-polyfill.js')
                browser.runtime.sendMessage = async message => {
                    sent.push(message)
                    return message.action === 'try-reconnect' ? { success: true, user: 'alice' } : undefined
                }
                chrome.runtime.sendMessage = message => sent.push(message)
                return import('../../src/src/welcome.tsx')
            },
            { user_subscriptions: {}, other_subscriptions: {} },
        )
        await vi.waitFor(() => expect(document.body.textContent).toContain('Connected as alice! Redirecting...'))
        const history = 'chrome-extension://fakeidsrc/history.html?welcome=1'
        await vi.waitFor(() => expect(window.location.href).toBe(history), { timeout: 2000 })
        expect(sent).toEqual([{ action: 'try-reconnect', quiet: true }])
        expect(__getSyncStorage().user_subscriptions).toEqual({})
        expect(fetch).not.toHaveBeenCalled()
    })

    // answers: the background's, one per look, or undefined for none, and a
    // promise for one still on its way. poll makes the next look, which the
    // page's own timer never does here.
    const openWith = async (answers, { local, isPrivate = false } = {}) => {
        let poll
        const page = await open(
            async () => {
                globalThis.window.setInterval = look => (poll = look)
                globalThis.window.clearInterval = () => {}
                chrome.extension = { inIncognitoContext: isPrivate }
                const { default: browser } = await import('../mocks/webextension-polyfill.js')
                browser.runtime.sendMessage = async () => {
                    const answer = await answers.shift()
                    if (!answer) throw new Error('Could not establish connection.')
                    return answer
                }
                return import('../../src/src/welcome.tsx')
            },
            {},
            local,
        )
        await vi.waitFor(() => expect(page.document.querySelector('h1')).toBeTruthy())
        return { ...page, poll: () => poll() }
    }
    // The color of the line that says words
    const colorOf = (document, words) => {
        const line = Array.from(document.querySelectorAll('div')).findLast(div => div.textContent === words)
        return line && styles.textContent.match(new RegExp(`\\.${line.className}\\{[^}]*color:([^;}]+)`))[1]
    }
    const headings = document => [...document.querySelectorAll('h2')].map(h => h.textContent)
    const buttons = document => [...document.querySelectorAll('button')].map(b => b.textContent)
    const button = (document, name) => [...document.querySelectorAll('button')].find(b => b.textContent === name)
    const NOBODY = { success: false, indeterminate: false }
    const UNCLEAR = { success: false, indeterminate: true, reason: 'status 429' }
    const COPIES = "See other people's removed comments"
    const OWN = 'Know when yours are removed'
    const MOVES_ON =
        "Once you're logged in, this page moves on by itself. If you already are, open a Reddit tab so the extension " +
        'can see it.'
    const COULDNT =
        "Couldn't confirm your Reddit login right now. If you're already signed in, open www.reddit.com in a tab " +
        "and try again. There's no need to sign in again."

    it('offers copies first, which need no login, then says what a login adds', async () => {
        const { document } = await openWith([NOBODY])
        expect(headings(document)).toEqual([COPIES, OWN])
        expect(buttons(document)).toEqual(['Turn it on', 'Open Reddit'])
        expect(document.body.textContent).toContain('No login needed.')
    })

    it('turns copies on with one click, then says what to do, and still what a login adds', async () => {
        const { document, storageChanged, __getLocalStorage } = await openWith([NOBODY])
        button(document, 'Turn it on').click()
        await vi.waitFor(() => expect(__getLocalStorage().personal_archive).toMatchObject({ on: true }))
        storageChanged({ personal_archive: { newValue: __getLocalStorage().personal_archive } }, 'local')
        await vi.waitFor(() => expect(document.body.textContent).toContain("✓ It's on. Read Reddit as usual."))
        expect(document.querySelector('a').getAttribute('href')).toBe(
            chrome.runtime.getURL('src/options.html#personal-archive'),
        )
        expect(headings(document)).toEqual([COPIES, OWN])
        expect(buttons(document)).toEqual(['Open Reddit'])
    })

    it("says they're on to someone who turned them on elsewhere, and offers none in a private window", async () => {
        const on = await openWith([NOBODY], { local: { personal_archive: { on: true } } })
        expect(on.document.body.textContent).toContain("✓ It's on.")
        expect(buttons(on.document)).toEqual(['Open Reddit'])
        await lastEffects()

        const isPrivate = await openWith([NOBODY], { isPrivate: true })
        expect(headings(isPrivate.document)).toEqual([OWN])
        expect(buttons(isPrivate.document)).toEqual(['Open Reddit'])
    })

    // It isn't waiting for anything: copies work with nobody signed in
    it.each([
        ['the first look finds nobody', [NOBODY]],
        ['a later one finds nobody', [NOBODY, NOBODY]],
        ['the background gives no answer', [undefined]],
    ])('says in a neutral color that it moves on once they log in, when %s', async (_, answers) => {
        const { document, poll } = await openWith(answers)
        await lastEffects()
        if (answers.length) poll()
        await lastEffects()
        // Every look was made
        expect(answers).toEqual([])
        expect(colorOf(document, MOVES_ON)).toBe('var(--text-secondary)')
        expect(buttons(document)).not.toContain('Check again')
    })

    // The saved log has the reason (requests_login_detect.test.js)
    it("says in the error color when Reddit didn't say who's signed in, and not why", async () => {
        const { document } = await openWith([UNCLEAR])
        await vi.waitFor(() => expect(colorOf(document, COULDNT)).toBe('var(--accent)'))
        expect(document.body.textContent).not.toContain('429')
    })

    it('looks again at a click then, and says so while it does', async () => {
        let answer
        const { document } = await openWith([UNCLEAR, new Promise(resolve => (answer = resolve))])
        await vi.waitFor(() => expect(button(document, 'Check again')).toBeTruthy())
        button(document, 'Check again').click()
        await vi.waitFor(() => expect(colorOf(document, 'Checking Reddit connection...')).toBe('var(--text-secondary)'))
        expect(button(document, 'Check again').hasAttribute('disabled')).toBe(true)
        answer(NOBODY)
        await vi.waitFor(() => expect(colorOf(document, MOVES_ON)).toBe('var(--text-secondary)'))
        expect(buttons(document)).toEqual(['Turn it on', 'Open Reddit'])
    })
})
