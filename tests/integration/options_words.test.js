// The words of the options page in every state it shows: plain, as all words
// for people are, with no em-dash and no technical term. The popup's warnings
// are held to the same (popup_warning_words.test.js). Read from the page as
// drawn, its tooltips and what a screen reader says for a control included.

import { describe, it, expect, vi, afterEach } from 'vitest'
import { ALL_PRIVATE } from '../mocks/background.js'
import { lastEffects, openPage } from '../mocks/extension-page.js'

afterEach(lastEffects)

// A term people needn't know, or a status code like 429. The popup's warnings
// hold no numbers, so their test refuses any from 100 to 599. This page counts
// things ("Up to 100", "12,345 comments"), so here a code is one beside HTTP,
// "error", "status" or "code", or first in brackets, as "(429 errors)" was in
// the hint under the minutes between checks before 0.0.6.3
const TECHNICAL =
    /\b(HTTP|JSON|API|HTML)\b|\b[Rr]ate[- ]limit|\b[1-5]\d\d (errors?|status)\b|\b([Ee]rrors?|[Ss]tatus|[Cc]ode) [1-5]\d\d\b|\(\s*[1-5]\d\d\b/

const NOW = Date.now()
const MINUTE = 60 * 1000
const COPIES_ON = { personal_archive: { on: true, profiles: true, days: 30 } }
const WATCHING = { archive_watched: [{ name: 'someone_a', since: NOW - MINUTE }] }
const VIEWER = { viewer_account: { name: 'second_example', token: 'tok', connectedAt: NOW - MINUTE } }

// The background, answering each action as given, and nothing to the rest
const answering = replies => () => {
    chrome.runtime.sendMessage = (message, answer) => {
        const reply = replies[message?.action]
        if (answer) answer(reply)
        return Promise.resolve(reply)
    }
}
// The browser holding a login of the person's own
const withLogin = async () => {
    answering(ANSWERS)()
    const { default: browser } = await import('../mocks/webextension-polyfill.js')
    browser.cookies = { get: async ({ name }) => (name === 'reddit_session' ? { name } : null) }
}
// linkedom draws no layout and has no modal dialogs
const withDialogs = () => {
    answering(ANSWERS)()
    Object.assign(globalThis.window.HTMLElement.prototype, {
        getBoundingClientRect: () => ({ top: 0, height: 0 }),
        showModal() {
            this.open = true
        },
        close() {
            this.open = false
        },
    })
}
const ANSWERS = {
    'get-diag-status': { lastCheck: Math.floor((NOW - 2 * MINUTE) / 1000), nextCheck: NOW + 3 * MINUTE },
    'archive-usage': { ok: true, comments: 12345, posts: 1, bytes: 9.4 * 1024 * 1024 },
    'run-check-now': { started: true },
    'get-diag-log': { text: 'line 1\nline 2' },
    'clear-diag-log': { ok: true },
}

const open = async ({ options = { interval: 1 }, local = {}, load = answering(ANSWERS) } = {}) => {
    const page = await openPage(
        async () => {
            await load()
            return import('../../src/src/options.tsx')
        },
        {
            options,
            user_subscriptions: { alice_example: true },
            other_subscriptions: { t1_abc: { t: 1 } },
        },
        local,
    )
    const { document, window } = page
    const shows = words => vi.waitFor(() => expect(document.body.textContent).toContain(words))
    await shows('Minutes between checks')
    return {
        ...page,
        shows,
        button: name => Array.from(document.querySelectorAll('button')).find(b => b.textContent === name),
        // react tracks an input's value, so a change has to go round it
        type: (input, value) => {
            Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value)
            input.dispatchEvent(new window.Event('input', { bubbles: true }))
        },
        pressEnter: input => {
            const event = new window.Event('keydown', { bubbles: true })
            event.key = 'Enter'
            input.dispatchEvent(event)
        },
    }
}

// Every word the page shows: its text, its tooltips, and what a screen reader
// says for a control
const wordsOf = document =>
    [
        document.body.textContent,
        ...Array.from(document.querySelectorAll('[title], [aria-label], [placeholder], [alt]')).flatMap(element =>
            ['title', 'aria-label', 'placeholder', 'alt'].map(name => element.getAttribute(name) || ''),
        ),
    ].join('\n')
// What breaks the rule, each with the words around it
const around = (words, at) => words.slice(Math.max(0, at - 50), at + 50).replace(/\s+/g, ' ')
const breaks = document => {
    const words = wordsOf(document)
    const found = []
    if (words.includes('—')) found.push(`an em-dash: ${around(words, words.indexOf('—'))}`)
    const term = words.match(TECHNICAL)
    if (term) found.push(`"${term[0]}": ${around(words, term.index)}`)
    return found
}

// Set to never remember history, Firefox has no other windows
const inAllPrivateFirefox = () => {
    answering(ANSWERS)()
    vi.stubGlobal('__BUILT_FOR__', 'firefox')
    chrome.extension = { ...ALL_PRIVATE }
}

// Each state, and words it shows, so the test knows the state was drawn
const SIGN_IN_ENDED = {
    same_account: "That's your main account.",
    not_signed_in: 'The sign-in ended before an account signed in.',
    unconfirmed: "Reddit didn't say which account signed in",
    cancelled: 'Sign-in cancelled.',
    timed_out: 'The sign-in took too long',
    no_tab: "Couldn't open Reddit's login page.",
}
const STATES = [
    ['a fresh install, with copies off', {}, 'Watching people needs copies of what you read.'],
    ['copies on, with someone watched', { local: { ...COPIES_ON, ...WATCHING } }, '12,345 comments and 1 post'],
    [
        'every setting a remote switch can pause, paused',
        {
            local: {
                ...COPIES_ON,
                ...WATCHING,
                dev_disable_collapse_check: true,
                dev_disable_archive_watch: true,
                dev_disable_archive_profiles: true,
                // The backup's two choices, on, while the pages are never read
                ...VIEWER,
                own_pages_every_check: true,
                viewer_pages_older_too: true,
                dev_own_list_pages: 'off',
                dev_viewer_pages: 'off',
            },
        },
        'Paused for now while Reveddit looks into a change on Reddit.',
    ],
    ['a second account connected', { local: VIEWER }, 'Connected: u/second_example'],
    [
        'Reddit not answering the usual way, for your posts and comments and for the second account',
        {
            local: {
                ...VIEWER,
                own_list_on_pages: { since: NOW - 10 * MINUTE },
                viewer_pages: { token: 'tok', view: 'pages', since: NOW - 5 * MINUTE },
                own_pages_every_check: true,
                viewer_pages_older_too: true,
            },
        },
        'Reading your profile pages since',
    ],
    [
        'a warning up that says the checks have stopped, with a second account connected',
        { local: { ...VIEWER, error_status: 'needs_user' } },
        'Not being checked right now',
    ],
    [
        "Reddit not answering the second account's reads",
        { local: { ...VIEWER, error_status: 'viewer_unavailable' } },
        'Not answered right now',
    ],
    [
        'checks 5 minutes or more apart, where picking up new ones at every check changes nothing',
        { options: { interval: 10 } },
        'Your checks are 5 minutes or more apart',
    ],
    [
        'the same while a warning says the checks have stopped',
        { options: { interval: 10 }, local: { error_status: 'needs_user' } },
        'so this makes no difference.',
    ],
    [
        'a second account Reddit signed out',
        { local: { ...VIEWER, viewer_identity: { token: 'tok', result: 'signed_out' } } },
        'Connect it again',
    ],
    [
        'Reddit signed in to the second account itself',
        { local: { ...VIEWER, last_logged_in_user: 'second_example' } },
        'Connect a different account',
    ],
    ['a sign-in under way', { local: { viewer_connect: { t: NOW } } }, 'Cancel the sign-in'],
    ...Object.entries(SIGN_IN_ENDED).map(([error, words]) => [
        `a sign-in that ended with ${error}`,
        { local: { viewer_connect_result: { ok: false, error, t: NOW } }, load: withLogin },
        words,
    ]),
    [
        'a sign-in that worked',
        { local: { ...VIEWER, viewer_connect_result: { ok: true, t: NOW } }, load: withLogin },
        'Connected, and your own login is back.',
    ],
    [
        "checks that couldn't read your posts and comments since a good one",
        {
            load: answering({
                ...ANSWERS,
                'get-diag-status': { itemsFailingSince: NOW - 30 * MINUTE, itemsCheckedAt: NOW - 40 * MINUTE },
            }),
        },
        '⚠ Last check',
    ],
    [
        'checks that never read your posts and comments',
        { load: answering({ ...ANSWERS, 'get-diag-status': { itemsFailingSince: NOW - 30 * MINUTE } }) },
        '⚠ Checks failing since',
    ],
    [
        'a private window',
        {
            load: () => {
                answering(ANSWERS)()
                chrome.extension = { inIncognitoContext: true }
            },
        },
        'Private and incognito windows keep no copies',
    ],
    [
        'a Firefox whose windows are all private',
        { load: () => inAllPrivateFirefox() },
        'Private and incognito windows keep no copies',
    ],
]

// Someone with no login of their own had none to put back
describe("a sign-in that's over", () => {
    const ENDS = [
        [{ ok: true }, '✓ Connected, and your own login is back.', '✓ Connected.'],
        ...['not_signed_in', 'unconfirmed', 'cancelled', 'timed_out'].map(error => [
            { ok: false, error },
            'Your own login is back.',
            SIGN_IN_ENDED[error],
        ]),
    ]
    it.each(ENDS)('%o says your own login is back only where the browser holds one', async (result, back, words) => {
        const local = { ...VIEWER, viewer_connect_result: { ...result, t: NOW } }
        await (await open({ local, load: withLogin })).shows(back)
        const { document, shows } = await open({ local })
        await shows(words)
        await new Promise(resolve => setTimeout(resolve, 20))
        expect(document.body.textContent).not.toMatch(/your own login is back/i)
    })
})

// Nor is one there to sign out of, and back in to, as a sign-in starts
it('before a second account signs in, it says what becomes of the login the browser holds then', async () => {
    const WITH =
        "You'll be briefly signed out of Reddit while you sign in to the second account. But you'll be signed back in"
    const WITHOUT =
        "You'll sign in to it on Reddit's own page. When you finish, you'll be signed out of Reddit again, as you are now."
    const { document, button } = await open({ load: withDialogs })
    const asked = () => Array.from(document.querySelectorAll('dialog')).find(dialog => dialog.open)?.textContent
    button('Connect a second account').click()
    await vi.waitFor(() => expect(asked()).toContain(WITHOUT))
    Array.from(document.querySelectorAll('dialog'))
        .find(dialog => dialog.open)
        .querySelector('button')
        .click()
    await vi.waitFor(() => expect(asked()).toBeUndefined())
    // They sign in to Reddit with this page open, and ask again
    await withLogin()
    button('Connect a second account').click()
    await vi.waitFor(() => expect(asked()).toContain(WITH))
    expect(asked()).not.toContain(WITHOUT)
})

// A second account signs in from a normal window only, and no copies are kept in a
// private one, so the page sends people to a normal window, where there are any
it.each([
    ['a private window', () => (chrome.extension = { inIncognitoContext: true }), true],
    ['a Firefox whose windows are all private', inAllPrivateFirefox, false],
])('in %s, it names a normal window only where there is one', async (_, load, named) => {
    const { document, shows, button } = await open({ load })
    await shows('Private and incognito windows keep no copies of the posts and comments you read.')
    const says = document.body.textContent
    expect(says.includes('Change this from a normal window.')).toBe(named)
    expect(says.includes('open these options in a normal window')).toBe(named)
    expect(!!button('Connect a second account')).toBe(!named)
})

describe("the options page's words", () => {
    it.each(STATES)('are plain with %s', async (_, state, words) => {
        const { document, shows } = await open(state)
        await shows(words)
        expect(breaks(document)).toEqual([])
    })

    it('are plain after each thing the page can be asked to do', async () => {
        const answers = { ...ANSWERS }
        const { document, shows, button, type, pressEnter } = await open({
            local: { ...COPIES_ON, ...WATCHING },
            load: () => {
                withDialogs()
                answering(answers)()
            },
        })
        globalThis.navigator.clipboard = { writeText: () => Promise.resolve() }
        const interval = document.getElementById('interval')
        type(interval, '0')
        pressEnter(interval)
        await shows('Not saved')
        button('Turn off all notifications').click()
        await shows('Notifications are off.')
        button('Send a test notification').click()
        await shows("Sent. If none shows, notifications may be off in your system's settings.")
        button('Check now').click()
        await shows('Check started.')
        button('Copy the log').click()
        await shows('Copied 2 lines.')
        button('Clear the log').click()
        await shows('Log cleared.')
        answers['run-check-now'] = { throttled: true }
        button('Check now').click()
        await shows('A check you started already ran in the last minute.')
        answers['run-check-now'] = { private: true }
        button('Check now').click()
        await shows('To run a check, open these options in a normal window, not a private or incognito one.')
        // Each confirmation, open
        button('Clear all copies').click()
        button('Connect a second account').click()
        await vi.waitFor(() =>
            expect(Array.from(document.querySelectorAll('dialog')).filter(dialog => dialog.open)).toHaveLength(2),
        )
        expect(breaks(document)).toEqual([])
    })

    it('are plain where the background answers nothing', async () => {
        const { document, shows, button } = await open({ load: answering({}) })
        globalThis.navigator.clipboard = { writeText: () => Promise.resolve() }
        button('Check now').click()
        await shows("Couldn't start a check.")
        button('Copy the log').click()
        await shows("Couldn't read the log.")
        expect(breaks(document)).toEqual([])
    })

    it('would catch the hint the minutes between checks had', () => {
        expect(
            'How often the extension checks Reddit for removed content. Increase this if Reddit rate-limits you (429 errors).',
        ).toMatch(TECHNICAL)
        for (const words of ['(429 errors)', 'error 403', '503 status', 'HTTP', 'JSON', 'rate limit']) {
            expect(words).toMatch(TECHNICAL)
        }
    })

    it("lets the page's own numbers through", () => {
        expect('Up to 100. 12,345 comments and 1 post, about 9 MB. Keep each copy for 90 days').not.toMatch(TECHNICAL)
    })
})
