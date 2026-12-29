// No screen says the checks of your posts and comments go on while a warning
// says they've stopped (round 7's M6), or while a second account signs in,
// which stops them with no warning of its own. Every warning is here, with what its
// own words say, and what the screens then say of the checks: in the popup,
// its two quiet lines about the profile pages; in Options, the two chips in
// "When Reddit stops answering the usual way", the words of the choice under
// the first, and the second account's section. The list and the second
// account's reads are both on the profile pages here, so each of those places
// has something to say.
//
// Add every new warning. What it says goes by its words:
//   stopped: that nothing is checked.
//   part: that part of the checks fails, so the rest go on, unless the last
//     check read nothing at all, as while the second account's reads fail.
//   either: neither, as it's up both while the checks go on and while they
//     don't, so the last check says which.
const WARNINGS = {
    needs_user: 'stopped',
    logged_in_view_unavailable: 'stopped',
    rate_limited: 'stopped',
    checks_failing: 'stopped',
    profile_publicly_empty: 'stopped',
    viewer_signed_out: 'stopped',
    public_view_unavailable: 'stopped',
    public_view_unreadable: 'stopped',
    // One this version doesn't know, which the popup shows as being signed out
    from_another_version: 'stopped',
    reddit_blocked: 'either',
    login_required: 'either',
    second_account_new: 'part',
    viewer_unavailable: 'part',
    viewer_verify_unavailable: 'part',
    viewer_pagination_unavailable: 'part',
    own_comments_tab_failing: 'part',
    own_posts_tab_failing: 'part',
    own_item_pages_failing: 'part',
    profile_comments_unreadable: 'part',
    profile_posts_unreadable: 'part',
    absent_verify_unavailable: 'part',
    profile_pagination_unavailable: 'part',
}
const SAYS_STOPPED = /aren't being checked|\bpaused\b|will resume/
// What one about part of the checks may say of the rest, only while they go on
const REST_CHECKED = /(is|are) still checked/

import { describe, it, expect, vi, afterEach } from 'vitest'
import { lastEffects, openPage } from '../mocks/extension-page.js'

afterEach(lastEffects)

const MINUTE = 60 * 1000
const NOW = Date.now()
const TOKEN = 'ab'.repeat(16)
// The last check of the person's items, as stored (lookup-status.ts noteItemsCheck)
const LAST_CHECK = {
    'no check yet': undefined,
    'the last check read them': { user: 'someone', ok: NOW - MINUTE },
    'the last check read none': { user: 'someone', ok: NOW - 9 * MINUTE, failing: NOW - 8 * MINUTE },
}
const READ_THEM = LAST_CHECK['the last check read them']
const READ_NONE = LAST_CHECK['the last check read none']
const stored = (error_status, own_items_check) => ({
    last_logged_in_user: 'someone',
    own_list_on_pages: { since: NOW - 30 * MINUTE },
    viewer_account: { name: 'second_example', token: TOKEN, cookies: [], connectedAt: NOW - 60 * MINUTE },
    viewer_pages: { token: TOKEN, view: 'pages', since: NOW - 20 * MINUTE, beyond: { user: 'someone', t: NOW } },
    ...(error_status && { error_status }),
    ...(own_items_check && { own_items_check }),
})
const SYNC = { options: { interval: 1 }, user_subscriptions: {}, other_subscriptions: {} }
const settled = () => new Promise(resolve => setTimeout(resolve, 20))

// The popup: its warning, and whether its quiet lines show
const PAGES_LINE = 'Your posts and comments are being checked through your Reddit profile page'
const OLDER_LINE = "Some of your older posts and comments aren't being checked right now."
const openPopup = async local => {
    const page = await openPage(
        () => {
            vi.stubGlobal('__LATEST_RELEASE__', null)
            vi.stubGlobal('fetch', () => new Promise(() => {}))
            chrome.tabs.query = (query, callback) => callback([])
            return import('../../src/src/popup.tsx')
        },
        SYNC,
        local,
    )
    const { document } = page
    // The one about a hidden account has a title in place of the sign, and says
    // of the checks in a line under its buttons
    const HIDDEN = /Only you can see your account.*until it ends\./s
    const warning = () =>
        Array.from(document.querySelectorAll('div'))
            .filter(div => div.textContent.startsWith('⚠'))
            .at(-1)?.textContent ?? document.body.textContent.match(HIDDEN)?.[0]
    const lines = () => [PAGES_LINE, OLDER_LINE].filter(line => document.body.textContent.includes(line))
    const picksUp = () => document.body.textContent.includes('New ones are picked up')
    // Its buttons are up before what it read from storage is: the warning, or,
    // with none stored, the lines
    await vi.waitFor(() => {
        expect(document.body.textContent).toContain('mark all as seen')
        expect(local.error_status || local.viewer_connect ? warning() : lines()[0]).toBeTruthy()
    })
    await settled()
    return { ...page, warning, lines, picksUp }
}

// Options: each chip's words and its look, the words of the choice about new
// posts and comments, and the second account's section
const openOptions = async (local, sync = SYNC) => {
    const page = await openPage(() => import('../../src/src/options.tsx'), sync, local)
    const { document } = page
    const section = () => document.getElementById('second-account').textContent
    // The second account's section is up before the account it read from storage
    // is, or the sign-in to one
    const signingIn = local.viewer_connect && (local.viewer_connect.unsure ? "hasn't said" : 'Waiting for you')
    const read = signingIn || local.viewer_account?.name || 'Second account'
    await vi.waitFor(() => {
        expect(document.getElementById('checking')).toBeTruthy()
        expect(section()).toContain(read)
    })
    await settled()
    // After its situation's words, past the styles that come inline with it
    const chip = name =>
        Array.from(document.querySelectorAll('#checking span')).find(span => span.textContent === name).parentElement
            .lastElementChild
    return {
        ...page,
        chips: () => [chip('Your posts and comments').textContent, chip('Second account').textContent],
        chip,
        choice: () => chip('Your posts and comments').parentElement.nextElementSibling.textContent,
        section,
    }
}
const USUAL = ['Checked the usual way', 'Reads the usual way']
const ON_PAGES = [/^Checked through your profile page since /, /^Reading your profile pages since /]
const THROUGH_IT = 'Your posts and comments are checked through it.'
// What says, of the pace, that the checks go on
const GOES_ON = /noticed at every check|are picked up/
// A warning's own words that new ones of a kind aren't, under which no screen says new ones are
const NEW_ONES_MISSED = /so new (comments|posts) aren't being picked up/

// What the second account's chip says while it isn't read through, whether or not
// the checks have stopped, and only while they have
const SECOND_NOT_READ = { viewer_unavailable: 'Not answered right now', second_account_new: 'Connected' }
const SECOND_WHEN_STOPPED = { viewer_signed_out: 'Signed out of Reddit' }
const expectedChips = (status, stopped) => [
    stopped ? 'Not being checked right now' : expect.stringMatching(ON_PAGES[0]),
    SECOND_NOT_READ[status] ||
        (stopped ? SECOND_WHEN_STOPPED[status] || 'Connected' : expect.stringMatching(ON_PAGES[1])),
]

const ROWS = Object.entries(WARNINGS).flatMap(([status, says]) =>
    (says === 'stopped' ? ['the last check read them'] : Object.keys(LAST_CHECK)).map(last => [
        status,
        last,
        says === 'stopped' || LAST_CHECK[last] === READ_NONE || (says === 'either' && !LAST_CHECK[last]),
    ]),
)

describe('a warning, and what the screens say of the checks under it', () => {
    it('every warning the popup shows is here', async () => {
        await import('../mocks/chrome-api.js')
        const { WARNING_STATUSES } = await import('../../src/src/popup-notices')
        expect(Object.keys(WARNINGS)).toEqual(expect.arrayContaining(WARNING_STATUSES))
    })

    it.each(ROWS)('%s, %s: the checks have stopped: %s', async (status, last, stopped) => {
        const local = stored(status, LAST_CHECK[last])
        const popup = await openPopup(local)
        // What the table says of it is what its words say. While the last check
        // read none, one about part of the checks says nothing of the rest.
        if (WARNINGS[status] === 'stopped' || !stopped) expect(SAYS_STOPPED.test(popup.warning())).toBe(stopped)
        else expect(popup.warning()).not.toMatch(REST_CHECKED)
        expect(popup.lines()).toEqual(stopped ? [] : [PAGES_LINE, OLDER_LINE])
        const picksUp = !stopped && !NEW_ONES_MISSED.test(popup.warning())
        expect(popup.picksUp()).toBe(picksUp)
        const { chips, choice, section } = await openOptions(local)
        expect(chips()).toEqual(expectedChips(status, stopped))
        expect(GOES_ON.test(choice())).toBe(picksUp)
        // Its section says it's read through only where its chip does
        expect(section().includes(THROUGH_IT)).toBe(!stopped && !SECOND_NOT_READ[status])
    })

    it.each([
        ['1 minute apart', 1, false, 'downloads about 290 MB a day instead of about 58 MB'],
        ['1 minute apart, new ones picked up sooner', 1, true, 'downloads about 290 MB a day instead of about 58 MB'],
        ['10 minutes apart', 10, false, 'Your checks are 5 minutes or more apart'],
        ['10 minutes apart, new ones picked up sooner', 10, true, 'Your checks are 5 minutes or more apart'],
    ])(
        'checks %s: the choice about new ones says what it does, not that they are picked up',
        async (_, interval, on, says) => {
            const sync = { ...SYNC, options: { interval } }
            // The last: with nothing up, while a remote option stops the reads
            for (const [status, picksUp, paused] of [
                ['needs_user', false],
                ['own_posts_tab_failing', false],
                ['', true],
                ['', false, { dev_own_list_pages: 'off' }],
            ]) {
                const local = { ...stored(status, READ_THEM), own_pages_every_check: on, ...paused }
                const { choice } = await openOptions(local, sync)
                expect(choice()).toContain(says)
                expect(GOES_ON.test(choice())).toBe(picksUp)
            }
        },
    )

    it('with no warning up, both say how the checks go on, though the last one read none', async () => {
        const local = stored('', READ_NONE)
        expect((await openPopup(local)).lines()).toEqual([PAGES_LINE, OLDER_LINE])
        expect((await openOptions(local)).chips()).toEqual(expectedChips('', false))
    })
})

// Checks are skipped for as long as it takes, up to 15 minutes (monitoring.ts)
describe('while a second account signs in', () => {
    const SIGNING_IN = { started: NOW - MINUTE, mainUser: 'someone', main: [], tabId: 7 }
    const WAITING = "Waiting for you to sign in on Reddit's page."
    const SAYS_SO = `⚠ Your posts and comments aren't being checked right now. ${WAITING}`

    // What was up before: nothing, that a second account is needed, that the one
    // connected was signed out, and that part of the checks fails
    it.each(['', 'login_required', 'viewer_signed_out', 'own_posts_tab_failing', 'needs_user'])(
        'both screens say nothing is checked, and why, with %o up before it',
        async status => {
            const local = { ...stored(status, READ_THEM), viewer_connect: SIGNING_IN }
            const { document, warning, lines } = await openPopup(local)
            expect(warning()).toBe(SAYS_SO)
            expect(lines()).toEqual([])
            // Nor what the warning before it advised, such as connecting one
            expect(document.body.textContent.match(/⚠/g)).toHaveLength(1)
            const buttons = Array.from(document.querySelectorAll('button')).map(b => b.textContent)
            expect(buttons).toContain('Second account settings')
            expect(buttons).not.toContain('Connect a second account')

            const { chips, choice, section } = await openOptions(local)
            expect(chips()).toEqual(['Not being checked right now', SECOND_WHEN_STOPPED[status] || 'Connected'])
            expect(choice()).not.toMatch(GOES_ON)
            expect(section()).toContain(WAITING)
            expect(section()).not.toContain(THROUGH_IT)
        },
    )

    it('Options says the other Reddit tabs are signed out only to someone who was signed in', async () => {
        const local = { ...stored('', READ_THEM), viewer_connect: SIGNING_IN }
        const { section } = await openOptions(local)
        expect(section()).toContain(WAITING)
        expect(section()).not.toContain('Your other Reddit tabs')
        const main = [{ name: 'reddit_session' }]
        const before = await openOptions({ ...local, viewer_connect: { ...SIGNING_IN, main } })
        expect(before.section()).toContain(`${WAITING} Your other Reddit tabs are signed out until then.`)
    })

    // Someone has signed in by then: with no login in the browser, Reddit isn't asked
    it('both say so where Reddit was asked who that is, and hasn’t said', async () => {
        const UNSURE = "Reddit hasn't said yet who's signed in. The extension keeps asking"
        const main = [{ name: 'reddit_session' }]
        const local = { ...stored('', READ_THEM), viewer_connect: { ...SIGNING_IN, main, unsure: true } }
        const popup = await openPopup(local)
        expect(popup.warning()).toBe(`⚠ Your posts and comments aren't being checked right now. ${UNSURE}.`)
        const { section } = await openOptions(local)
        expect(section()).toContain(`${UNSURE}, then puts your own login back.`)
        expect(section()).not.toContain(WAITING)
        // Someone who had no login of their own has none to put back
        const without = await openOptions({ ...local, viewer_connect: { ...local.viewer_connect, main: [] } })
        expect(without.section()).toContain(`${UNSURE}.`)
        // An open popup follows it, both ways
        const now = unsure => popup.storageChanged({ viewer_connect: { newValue: { ...SIGNING_IN, unsure } } }, 'local')
        now(false)
        await vi.waitFor(() => expect(popup.warning()).toBe(SAYS_SO))
        now(true)
        await vi.waitFor(() => expect(popup.warning()).toContain(UNSURE))
    })

    it('and with no account connected before, that none is', async () => {
        const { viewer_account, viewer_pages, ...first } = stored('', READ_THEM)
        const { chips } = await openOptions({ ...first, viewer_connect: SIGNING_IN })
        expect(chips()).toEqual(['Not being checked right now', 'Not connected'])
    })
})

describe('while the screens are open', () => {
    it('both say so as a second account starts to sign in, and go back as that ends', async () => {
        const local = stored('', READ_THEM)
        const popup = await openPopup(local)
        const signingIn = newValue => ({ viewer_connect: { newValue } })
        popup.storageChanged(signingIn({ started: NOW, mainUser: 'someone', main: [] }), 'local')
        await vi.waitFor(() => expect(popup.warning()).toContain("aren't being checked right now"))
        expect(popup.lines()).toEqual([])
        popup.storageChanged(signingIn(undefined), 'local')
        await vi.waitFor(() => expect(popup.lines()).toEqual([PAGES_LINE, OLDER_LINE]))
        expect(popup.warning()).toBeUndefined()

        const options = await openOptions(local)
        options.storageChanged(signingIn({ started: NOW, mainUser: 'someone', main: [] }), 'local')
        await vi.waitFor(() => expect(options.chips()).toEqual(['Not being checked right now', 'Connected']))
        options.storageChanged(signingIn(undefined), 'local')
        await vi.waitFor(() => expect(options.chips()).toEqual(expectedChips('', false)))
    })

    it("the popup's lines go as such a warning comes, and come back as it goes", async () => {
        const { lines, warning, storageChanged } = await openPopup(stored('', READ_THEM))
        expect(lines()).toEqual([PAGES_LINE, OLDER_LINE])
        storageChanged({ error_status: { newValue: 'needs_user' } }, 'local')
        await vi.waitFor(() => expect(lines()).toEqual([]))
        storageChanged({ error_status: { oldValue: 'needs_user' } }, 'local')
        await vi.waitFor(() => expect(lines()).toEqual([PAGES_LINE, OLDER_LINE]))
        // One about part of the checks leaves them, until a check reads nothing
        storageChanged({ error_status: { newValue: 'viewer_unavailable' } }, 'local')
        await vi.waitFor(() => expect(warning()).toBeTruthy())
        expect(lines()).toEqual([PAGES_LINE, OLDER_LINE])
        storageChanged({ own_items_check: { newValue: READ_NONE } }, 'local')
        await vi.waitFor(() => expect(lines()).toEqual([]))
        storageChanged({ own_items_check: { newValue: READ_THEM } }, 'local')
        await vi.waitFor(() => expect(lines()).toEqual([PAGES_LINE, OLDER_LINE]))
    })

    it("the popup's warning about one tab says nothing is checked while a check reads nothing", async () => {
        const { warning, storageChanged } = await openPopup(stored('own_posts_tab_failing', READ_THEM))
        const aboutOneTab = warning()
        expect(aboutOneTab).toMatch(REST_CHECKED)
        storageChanged({ own_items_check: { newValue: READ_NONE } }, 'local')
        await vi.waitFor(() => expect(warning()).toContain("Your posts and comments aren't being checked right now."))
        storageChanged({ own_items_check: { newValue: READ_THEM } }, 'local')
        await vi.waitFor(() => expect(warning()).toBe(aboutOneTab))
    })

    it('the chips and the section say it as such a warning comes, and go back as it goes', async () => {
        const { chips, choice, section, storageChanged } = await openOptions(stored('', READ_THEM))
        const goesOn = () => {
            expect(chips()).toEqual(expectedChips('', false))
            expect(choice()).toMatch(GOES_ON)
            expect(section()).toContain(THROUGH_IT)
        }
        goesOn()
        storageChanged({ error_status: { newValue: 'rate_limited' } }, 'local')
        await vi.waitFor(() => expect(chips()).toEqual(['Not being checked right now', 'Connected']))
        expect(choice()).not.toMatch(GOES_ON)
        expect(section()).not.toContain(THROUGH_IT)
        storageChanged({ error_status: { oldValue: 'rate_limited' } }, 'local')
        await vi.waitFor(goesOn)
        // The second account's reads stop being answered: the logged-out view
        // checks in its place, until that reads nothing either
        storageChanged({ error_status: { newValue: 'viewer_unavailable' } }, 'local')
        await vi.waitFor(() => expect(chips()).toEqual(expectedChips('viewer_unavailable', false)))
        expect(section()).not.toContain(THROUGH_IT)
        storageChanged({ own_items_check: { newValue: READ_NONE } }, 'local')
        await vi.waitFor(() => expect(chips()).toEqual(expectedChips('viewer_unavailable', true)))
    })

    // Its warning comes at the fifth in a row. Meanwhile, as while it rests, the logged-out view checks.
    it("the second account's chip and section say its lookups fail from the first on, until one gets through", async () => {
        const { chips, section, storageChanged } = await openOptions({
            ...stored('', READ_THEM),
            viewer_lookup_consecutive_failures: 1,
        })
        expect(chips()).toEqual([expect.stringMatching(ON_PAGES[0]), 'Not answered right now'])
        expect(section()).not.toContain(THROUGH_IT)
        storageChanged({ viewer_lookup_consecutive_failures: { oldValue: 1 } }, 'local')
        await vi.waitFor(() => expect(chips()).toEqual(expectedChips('', false)))
        expect(section()).toContain(THROUGH_IT)
        storageChanged({ viewer_lookup_consecutive_failures: { newValue: 1 } }, 'local')
        await vi.waitFor(() => expect(chips()[1]).toBe('Not answered right now'))
        expect(section()).not.toContain(THROUGH_IT)
        // The checks stop for another reason: it's asked nothing then
        storageChanged({ error_status: { newValue: 'needs_user' } }, 'local')
        await vi.waitFor(() => expect(chips()).toEqual(['Not being checked right now', 'Connected']))
        expect(section()).not.toContain(THROUGH_IT)
    })

    // Reddit calls the person's account suspended, as it also does of one it only
    // asks to verify, and the second account gets no profile. The logged-out view
    // checks in its place then, for as long as that lasts, and none of its lookups
    // fails (viewer-lookup.ts viewerRest).
    it("the second account's chip and section say no more than that it's connected while it's left out of the checks", async () => {
        const left = { token: TOKEN, t: NOW - MINUTE, left: 'someone' }
        const { chips, section, storageChanged } = await openOptions({ ...stored('', READ_THEM), viewer_rest: left })
        expect(chips()).toEqual([expect.stringMatching(ON_PAGES[0]), 'Connected'])
        expect(section()).not.toContain(THROUGH_IT)
        for (const rest of [
            // It has read the profile since
            { ...left, over: true },
            // Left out of another person's checks, or by the account connected before it
            { ...left, left: 'another' },
            { ...left, token: 'old' },
            // One that's no more than half an hour's pause
            { token: TOKEN, t: NOW - MINUTE },
            undefined,
        ]) {
            storageChanged({ viewer_rest: { newValue: rest } }, 'local')
            await vi.waitFor(() => expect(chips()).toEqual(expectedChips('', false)))
            expect(section()).toContain(THROUGH_IT)
            storageChanged({ viewer_rest: { newValue: left } }, 'local')
            await vi.waitFor(() => expect(chips()[1]).toBe('Connected'))
        }
    })

    it("the second account's chip says it's signed out as its section does, whatever warning is up", async () => {
        const signedOut = { token: TOKEN, result: 'signed_out', t: NOW }
        for (const status of ['', 'needs_user', 'viewer_signed_out']) {
            const { chips, section, storageChanged } = await openOptions({
                ...stored(status, READ_THEM),
                viewer_identity: signedOut,
            })
            expect(chips()[1]).toBe('Signed out of Reddit')
            expect(section()).toContain('u/second_example was signed out of Reddit')
            // Another account's, from before this one was connected, says nothing of it
            storageChanged({ viewer_identity: { newValue: { ...signedOut, token: 'old' } } }, 'local')
            if (status !== 'viewer_signed_out') {
                await vi.waitFor(() => expect(chips()[1]).not.toBe('Signed out of Reddit'))
            }
        }
    })
})

describe('the chips', () => {
    it('look as the one for no second account does while the checks have stopped, the usual way in use or not', async () => {
        const but = (local, ...keys) => Object.fromEntries(Object.entries(local).filter(([key]) => !keys.includes(key)))
        const none = await openOptions(but(stored('needs_user', READ_NONE), 'viewer_account', 'viewer_pages'))
        expect(none.chips()).toEqual(['Not being checked right now', 'Not connected'])
        const OFF = none.chip('Second account').className
        expect(none.chip('Your posts and comments').className).toBe(OFF)
        for (const keys of [[], ['own_list_on_pages', 'viewer_pages']]) {
            const stopped = await openOptions(but(stored('needs_user', READ_NONE), ...keys))
            expect(stopped.chips()).toEqual(['Not being checked right now', 'Connected'])
            expect(stopped.chip('Your posts and comments').className).toBe(OFF)
            expect(stopped.chip('Second account').className).toBe(OFF)
            // And not as they look while the checks go on
            const goesOn = await openOptions(but(stored('', READ_THEM), ...keys))
            expect(goesOn.chips()).toEqual(keys.length ? USUAL : expectedChips('', false))
            expect(goesOn.chip('Your posts and comments').className).not.toBe(OFF)
            expect(goesOn.chip('Second account').className).not.toBe(OFF)
        }
    })
})
