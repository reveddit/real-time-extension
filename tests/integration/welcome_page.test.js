// The welcome page as a person sees it: the real welcome.tsx over a fake DOM.
// It polls the background's Connect, whose reads carry the background's request
// headers, and which subscribes the user and starts their first check itself
// (background_clicks.test.js).

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, vi, afterEach } from 'vitest'
import { openPage } from '../mocks/extension-page.js'

// React runs a page's last effects in a task of its own: let it, before the
// next test's start takes the page's window away under it
afterEach(() => new Promise(resolve => setTimeout(resolve, 20)))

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

    // answers: the background's, one per look, or undefined for none. poll
    // makes the next look, which the page's own timer never does here.
    const openWith = async answers => {
        let poll
        const { document } = await open(async () => {
            globalThis.window.setInterval = look => (poll = look)
            globalThis.window.clearInterval = () => {}
            const { default: browser } = await import('../mocks/webextension-polyfill.js')
            browser.runtime.sendMessage = async () => {
                const answer = answers.shift()
                if (!answer) throw new Error('Could not establish connection.')
                return answer
            }
            return import('../../src/src/welcome.tsx')
        })
        return { document, poll: () => poll() }
    }
    // The color of the line that says words
    const colorOf = (document, words) => {
        const line = Array.from(document.querySelectorAll('div')).findLast(div => div.textContent === words)
        return line && styles.textContent.match(new RegExp(`\\.${line.className}\\{[^}]*color:([^;}]+)`))[1]
    }
    const NOBODY = { success: false, indeterminate: false }
    const NOT_YET =
        "We couldn't detect your Reddit session yet. If you're already signed in, open a Reddit tab so the " +
        'extension can read your session. Otherwise, sign in to Reddit below.'
    const WAITING = "Waiting for Reddit session… (we'll detect it automatically)"

    it.each([
        ['the first look finds nobody', [NOBODY], NOT_YET],
        ['a later one finds nobody', [NOBODY, NOBODY], WAITING],
        ['the background gives no answer', [undefined], WAITING],
    ])('says it waits for a session in a neutral color when %s', async (_, answers, words) => {
        const { document, poll } = await openWith(answers)
        await vi.waitFor(() => expect(document.body.textContent).toContain('Getting started'))
        if (answers.length) poll()
        await vi.waitFor(() => expect(colorOf(document, words)).toBe('var(--text-secondary)'))
    })

    // The saved log has the reason (requests_login_detect.test.js)
    it("says in the error color when Reddit didn't say who's signed in, and not why", async () => {
        const { document } = await openWith([{ success: false, indeterminate: true, reason: 'status 429' }])
        const words =
            "Couldn't confirm your Reddit login right now. If you're already signed in, open www.reddit.com in a tab " +
            "and try again. There's no need to sign in again."
        await vi.waitFor(() => expect(colorOf(document, words)).toBe('var(--accent)'))
        expect(document.body.textContent).not.toContain('429')
    })
})
