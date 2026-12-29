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
        expect(on.document.querySelector('p').textContent).toContain('what you read')
        await lastEffects()

        const isPrivate = await openWith([NOBODY], { isPrivate: true })
        expect(headings(isPrivate.document)).toEqual([OWN])
        expect(buttons(isPrivate.document)).toEqual(['Open Reddit'])
        expect(isPrivate.document.querySelector('p').textContent).toBe(
            'See which of your posts and comments get removed on Reddit.',
        )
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

    // With a login in the browser, each look asks Reddit whose it is, up to four
    // times: 900 to 3,600 requests an hour (max review of 0.0.6.9). With none it
    // asks nothing, and can go on looking for one.
    describe('how often it looks', () => {
        let seconds
        let looked
        afterEach(() => vi.restoreAllMocks())
        // Opened at second 0, with the same answer to every look
        const openAnswering = async answer => {
            seconds = 0
            looked = []
            vi.spyOn(performance, 'now').mockImplementation(() => seconds * 1000)
            const page = await openWith({ shift: () => looked.push(seconds) && answer })
            // The page's timer going off, every so many seconds
            const play = async (every, from, to) => {
                for (seconds = from; seconds <= to; seconds += every) {
                    page.poll()
                    for (let turn = 0; turn < 5; turn++) await Promise.resolve()
                }
            }
            return { ...page, play }
        }
        const gapsAfter = start => [...new Set(looked.slice(1).map((at, i) => at - Math.max(looked[i], start)))]

        it.each([
            ['every 4 seconds while no login is there to ask about', { ...NOBODY, unasked: true }, 4],
            ['once a minute while Reddit names nobody', NOBODY, 60],
            ["once a minute while it doesn't say", UNCLEAR, 60],
        ])('after its first minute, %s', async (_, answer, every) => {
            const { play } = await openAnswering(answer)
            await play(2, 2, 58)
            expect(looked).toHaveLength(30)
            looked = [58]
            await play(2, 60, 3600)
            expect(gapsAfter(0)).toEqual([every])
        })

        // By the time since the last look, not by the timer's count, which a
        // hidden page's could keep out of step with for good
        it.each([
            ['with no login there', { ...NOBODY, unasked: true }],
            ['with one that Reddit says nothing of', UNCLEAR],
        ])('at each turn of a hidden page’s timer, once a minute, %s', async (_, answer) => {
            for (const from of [62, 63, 64, 65]) {
                const { play } = await openAnswering(answer)
                await play(2, 2, 2)
                await play(59.9, from, from + 600)
                expect(looked).toHaveLength(2 + 11)
            }
        })

        it('at once as the person comes back to it, as from logging in in another tab', async () => {
            const { document, window, play } = await openAnswering(NOBODY)
            await play(2, 2, 60)
            const before = looked.length
            const turn = state => {
                Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
                document.dispatchEvent(new window.Event('visibilitychange'))
            }
            seconds = 70
            turn('hidden')
            expect(looked).toHaveLength(before)
            seconds = 75
            turn('visible')
            expect(looked.slice(before)).toEqual([75])
        })
    })
})
