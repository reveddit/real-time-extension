// E2E tests: the extension's popup, options, history and welcome pages.
// They load the real built extension in Chromium and verify what a user would see.
// Prerequisites: run `yarn build-chrome-dev` before running these tests.

import { test, expect } from './fixtures.js'

// The install's own login check tries for a few seconds, then warns that
// nobody is signed in, over any warning stored meanwhile
const installWarned = worker =>
    expect
        .poll(() => worker.evaluate(() => chrome.storage.local.get('error_status')), { timeout: 15000 })
        .toEqual({ error_status: 'needs_user' })

test.describe('Popup page', () => {
    // Playwright loads the extension unpacked, so this is a copy loaded from a
    // folder: management.getSelf, which needs no permission, says 'development'
    test('tells a copy loaded from a folder of a newer version, with the GitHub release', async ({
        worker,
        openPage,
    }) => {
        await worker.evaluate(cache => chrome.storage.local.set({ news_cache: cache }), {
            feed: { messages: [], latest_version: '9.9.9.9', latest_version_published_utc: Date.now() },
            lastFetched: Date.now(),
        })
        const page = await openPage('popup.html')
        await expect(page.getByRole('heading', { name: 'Update available: v9.9.9.9' })).toBeVisible()
        await expect(page.getByText('loaded from a folder')).toBeVisible()
        await expect(page.getByRole('link', { name: 'Download v9.9.9.9' })).toHaveAttribute(
            'href',
            'https://github.com/reveddit/real-time-extension/releases/tag/v9.9.9.9',
        )
    })

    test('renders the popup with expected elements', async ({ openPage }) => {
        const page = await openPage('popup.html')

        // The root container should exist
        await expect(page.locator('#root')).toBeVisible()

        // Should have History and Options icons in the header, named by their aria-label
        await expect(page.getByRole('button', { name: 'History' })).toBeVisible()
        await expect(page.getByRole('button', { name: 'Options' })).toBeVisible()

        // Should have "mark all as seen" link in subscriptions card
        await expect(page.locator('text=mark all as seen')).toBeVisible()

        await expect(page.getByRole('link', { name: 'report a problem' })).toBeVisible()
    })

    // Pages under test: tabs they'd open are recorded instead, and the popup
    // doesn't close
    const recordOpens = page =>
        page.evaluate(() => {
            window.__opened = []
            chrome.tabs.create = opts => window.__opened.push(opts.url)
            window.close = () => {}
        })
    const opened = async page => {
        await expect.poll(() => page.evaluate(() => window.__opened.length)).toBe(1)
        return new URL(await page.evaluate(() => window.__opened[0]))
    }
    // A test's warning goes in after the install's, as the popup follows the
    // warning while it's open
    const setWarning = async (worker, stored) => {
        await installWarned(worker)
        await worker.evaluate(values => chrome.storage.local.set(values), stored)
    }

    test("logged out: says so, and a button opens reddit's login page", async ({ worker, openPage }) => {
        await setWarning(worker, { error_status: 'needs_user', last_logged_in_user: 'someone' })
        const page = await openPage('popup.html')

        await expect(page.getByText("You don't seem to be logged in to Reddit")).toBeVisible()
        await recordOpens(page)
        await page.getByRole('button', { name: 'Log in to Reddit' }).click()
        expect((await opened(page)).href).toBe('https://www.reddit.com/login')
    })

    test('a login reddit keeps refusing: says so, and offers to log in', async ({ worker, openPage }) => {
        await setWarning(worker, { error_status: 'logged_in_view_unavailable', last_logged_in_user: 'someone' })
        const page = await openPage('popup.html')

        await expect(page.getByText("Reddit isn't accepting your login")).toBeVisible()
        await expect(page.getByRole('button', { name: 'Log in to Reddit' })).toBeVisible()
    })

    test("checks that keep failing: says nothing's being checked, even with no user to name", async ({
        worker,
        openPage,
    }) => {
        await setWarning(worker, { error_status: 'checks_failing' })
        const page = await openPage('popup.html')

        await expect(page.getByText("aren't being checked right now")).toBeVisible()
        await expect(page.getByRole('button', { name: 'Log in to Reddit' })).toHaveCount(0)
    })

    test("reddit's login wall: offers a second account, then says why", async ({ worker, extensionId, openPage }) => {
        // What monitoring leaves behind after five lookups that landed on
        // reddit's login page
        await setWarning(worker, { error_status: 'login_required', last_logged_in_user: 'someone' })
        const page = await openPage('popup.html')

        await expect(
            page.getByText('To keep checking your posts and comments, connect a second Reddit account.'),
        ).toBeVisible()
        await expect(page.getByRole('link', { name: 'Why?' })).toHaveAttribute(
            'href',
            'https://www.reveddit.com/about/reddit-login/',
        )
        await recordOpens(page)
        await page.getByRole('button', { name: 'Connect a second account' }).click()
        const url = await opened(page)
        expect(url.href).toBe(`chrome-extension://${extensionId}/src/options.html#second-account`)
    })

    test("reddit's public view not loading: a reddit tab first, then a second account", async ({
        worker,
        openPage,
    }) => {
        // Reddit refusing the profile's pages, or not answering
        await setWarning(worker, { error_status: 'public_view_unavailable', last_logged_in_user: 'someone' })
        const page = await openPage('popup.html')
        await expect(page.getByText('If it keeps up, connect a second Reddit account.')).toBeVisible()
        await expect(page.getByRole('button', { name: 'Open www.reddit.com' })).toBeVisible()
        await recordOpens(page)
        await page.getByRole('button', { name: 'Connect a second account' }).click()
        expect((await opened(page)).hash).toBe('#second-account')
    })

    test("a page Reddit sent that couldn't be read: a reddit tab first, then a second account", async ({
        worker,
        openPage,
    }) => {
        // A login wall that doesn't redirect to the login page lands here too
        await setWarning(worker, { error_status: 'public_view_unreadable', last_logged_in_user: 'someone' })
        const page = await openPage('popup.html')
        await expect(page.getByText("Reddit is sending pages this version can't read")).toBeVisible()
        await expect(page.getByRole('button', { name: 'Open www.reddit.com' })).toBeVisible()
        await recordOpens(page)
        await page.getByRole('button', { name: 'Connect a second account' }).click()
        expect((await opened(page)).hash).toBe('#second-account')
    })

    test("leaves space between a warning's last button and what's below it", async ({ worker, openPage }) => {
        const lastButtons = {
            public_view_unavailable: 'Connect a second account',
            login_required: 'Connect a second account',
            needs_user: 'Check again',
        }
        await installWarned(worker)
        for (const [error_status, name] of Object.entries(lastButtons)) {
            await worker.evaluate(values => chrome.storage.local.set(values), {
                error_status,
                last_logged_in_user: 'someone',
            })
            const page = await openPage('popup.html')
            const space = await page.getByRole('button', { name }).evaluate(button => {
                const below = button.parentElement.nextElementSibling
                return below.getBoundingClientRect().top - button.getBoundingClientRect().bottom
            })
            expect(space, error_status).toBeGreaterThanOrEqual(8)
            await page.close()
        }
    })

    test('signed in as the second account itself: asks for a different one', async ({ worker, openPage }) => {
        await setWarning(worker, {
            error_status: 'login_required',
            last_logged_in_user: 'bob',
            viewer_account: { name: 'Bob', token: 'ab'.repeat(16), cookies: [], connectedAt: Date.now() },
        })
        const page = await openPage('popup.html')
        await expect(page.getByText("You're signed in to Reddit with your second account")).toBeVisible()
        await recordOpens(page)
        await page.getByRole('button', { name: 'Connect a different account' }).click()
        expect((await opened(page)).hash).toBe('#second-account')

        const options = await openPage('options.html#second-account')
        await expect(options.getByText("it's also the account you're signed in to Reddit with")).toBeVisible()
        await options.getByRole('button', { name: 'connect a different account' }).click()
        await expect(options.getByRole('dialog', { name: 'Connect a second account' })).toBeVisible()
    })

    test('report a problem opens the form, whose page gets the version, browser and log, and again on a reload', async ({
        context,
        worker,
        openPage,
    }) => {
        // The form's page, asking for them as the real one does
        await context.route('https://feedback.reveddit.com/report', route =>
            route.fulfill({
                contentType: 'text/html',
                body: `<script>
                    window.__got = []
                    addEventListener('message', ({ data }) => data.type === 'reveddit-report-response' && __got.push(data.details))
                    window.ask = () => postMessage({ type: 'reveddit-report-request' }, location.origin)
                    ask()
                </script>`,
            }),
        )
        const page = await openPage('popup.html')
        await recordOpens(page)
        await page.evaluate(() => {
            const send = chrome.runtime.sendMessage.bind(chrome.runtime)
            window.__sent = []
            chrome.runtime.sendMessage = (message, callback) => {
                window.__sent.push(message)
                return send(message, callback)
            }
        })
        await page.getByRole('link', { name: 'report a problem' }).click()
        // The link has none of them: a browser keeps links in its history
        const { href } = await opened(page)
        expect(href).toBe('https://feedback.reveddit.com/report')
        // Opened here, as a tab the extension opens gets past the routes
        const form = await context.newPage()
        await form.goto(href)
        const got = async count => {
            await expect.poll(() => form.evaluate(() => window.__got?.length)).toBe(count)
            return form.evaluate(() => window.__got.at(-1))
        }
        const details = await got(1)
        expect(details.v).toMatch(/^\d+\.\d+\.\d+\.\d+$/)
        // Headless Chromium calls itself HeadlessChrome, which names no browser
        expect(details.b).toMatch(/^(Chrome \d+|unknown browser)$/)
        expect(details.l).toMatch(/^reveddit real-time diagnostic log\n/)
        expect(details.h).toBe(false)
        await form.reload()
        expect(await got(1)).toEqual(details)

        // A report is filed as a GitHub issue, which can't pass 65,536 characters:
        // the log is cut to fit. The popup has no switch that hides the ids, so
        // they stay in.
        const asked = await page.evaluate(() => window.__sent.find(m => m.action === 'get-diag-log'))
        expect(asked).toMatchObject({ includeUsername: false, hideIds: false, maxChars: 50000 })
        const cut = await page.evaluate(
            () =>
                new Promise(resolve =>
                    chrome.runtime.sendMessage(
                        { action: 'get-diag-log', includeUsername: false, maxChars: 1 },
                        resolve,
                    ),
                ),
        )
        expect(cut.text).toMatch(/^reveddit real-time diagnostic log\n/)
        expect(cut.text).toContain('trimmed to fit')
    })

    // While Reddit refuses the person's own list as JSON (own-pages.ts): one
    // quiet line, how often new ones are picked up, and the faster choice
    // behind its info icon (decisions 5 and 7, 12-19)
    test('says in one line that checks go through the profile page, and offers every check behind its info icon', async ({
        worker,
        openPage,
        installed,
    }) => {
        await installed()
        await worker.evaluate(() =>
            chrome.storage.local.set({ own_list_on_pages: { since: Date.now() }, last_logged_in_user: 'someone' }),
        )
        const page = await openPage('popup.html')
        await expect(
            page.getByText(
                "Your posts and comments are being checked through your Reddit profile page, because Reddit isn't answering the usual way. New ones are picked up about every 5 minutes.",
            ),
        ).toBeVisible()
        const info = page.getByRole('button', { name: 'How often new posts and comments are picked up' })
        await expect(info).toHaveAttribute('aria-expanded', 'false')
        await info.click()
        await expect(info).toHaveAttribute('aria-expanded', 'true')
        await expect(page.getByText('downloads about 290 MB a day instead of about 58 MB')).toBeVisible()
        await page.getByRole('checkbox', { name: 'Pick up new ones within a check or two' }).check()
        // Kept in this browser, the synced options left to the options page
        await expect
            .poll(() => worker.evaluate(() => chrome.storage.local.get('own_pages_every_check')))
            .toEqual({ own_pages_every_check: true })
        expect(await worker.evaluate(() => chrome.storage.sync.get('options').then(r => r.options))).not.toHaveProperty(
            'own_pages_every_check',
        )
        await expect(page.getByText('New ones are picked up within a check or two.')).toBeVisible()
    })
})

test.describe('Header rules', () => {
    test("reach only the extension's own background requests", async ({ worker, extensionId }) => {
        const rules = () => worker.evaluate(() => chrome.declarativeNetRequest.getSessionRules())
        await expect.poll(async () => (await rules()).length).toBeGreaterThan(0)
        for (const { condition } of await rules()) {
            expect(condition).toMatchObject({ tabIds: [-1], initiatorDomains: [extensionId] })
        }
    })
})

test.describe('Options page: second account', () => {
    test('offers to connect one, and shows a connected one with a way to disconnect it', async ({
        worker,
        openPage,
    }) => {
        const page = await openPage('options.html#second-account')
        await expect(page.getByRole('heading', { name: 'Second account' })).toBeVisible()
        await expect(page.getByRole('button', { name: 'connect a second account' })).toBeVisible()

        // Connecting first says what becomes of the login the browser holds; cancel starts nothing
        const dialog = page.getByRole('dialog', { name: 'Connect a second account' })
        const saysThenCancels = async words => {
            await page.getByRole('button', { name: 'connect a second account' }).click()
            await expect(dialog).toBeVisible()
            await expect(dialog).toContainText(words)
            await dialog.getByRole('button', { name: 'cancel' }).click()
            await expect(dialog).toBeHidden()
        }
        await saysThenCancels(
            "You'll sign in to it on Reddit's own page. When you finish, you'll be signed out of Reddit again, as you are now.",
        )
        await worker.evaluate(() =>
            chrome.cookies.set({ url: 'https://www.reddit.com/', name: 'reddit_session', value: 'test' }),
        )
        await saysThenCancels(
            "You'll be briefly signed out of Reddit while you sign in to the second account. But you'll be signed back in",
        )
        expect(await worker.evaluate(() => chrome.storage.local.get('viewer_connect'))).toEqual({})
        await page.getByRole('button', { name: 'connect a second account' }).click()
        await expect(dialog).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(dialog).toBeHidden()

        await worker.evaluate(() =>
            chrome.storage.local.set({
                viewer_account: { name: 'bob', token: 'ab'.repeat(16), cookies: [], connectedAt: Date.now() },
            }),
        )
        await expect(page.getByText('Connected: u/bob')).toBeVisible()
        await page.getByRole('button', { name: 'disconnect' }).click()
        await expect(page.getByRole('button', { name: 'connect a second account' })).toBeVisible()
        expect(await worker.evaluate(() => chrome.storage.local.get('viewer_account'))).toEqual({})
    })

    test('a second account reddit signed out: says so, and offers to connect it again', async ({
        worker,
        openPage,
    }) => {
        const token = 'ab'.repeat(16)
        await worker.evaluate(
            token =>
                chrome.storage.local.set({
                    last_logged_in_user: 'someone',
                    viewer_account: { name: 'bob', token, cookies: [], connectedAt: Date.now() },
                    viewer_identity: { token, result: 'signed_out', t: Date.now() },
                }),
            token,
        )
        const page = await openPage('options.html#second-account')
        await expect(page.getByText("u/bob was signed out of Reddit, so your posts and comments aren't")).toBeVisible()
        await expect(page.getByText('Connected: u/bob')).toBeHidden()
        await page.getByRole('button', { name: 'connect it again' }).click()
        await expect(page.getByRole('dialog', { name: 'Connect a second account' })).toBeVisible()
        await page.keyboard.press('Escape')

        // Connected again: a new token, which that sign-out was not about
        await worker.evaluate(() =>
            chrome.storage.local.set({
                viewer_account: { name: 'bob', token: 'cd'.repeat(16), cookies: [], connectedAt: Date.now() },
            }),
        )
        await expect(page.getByText('Connected: u/bob')).toBeVisible()
    })

    test('in an incognito window: points to a normal one, where a sign-in can work', async ({
        context,
        extensionId,
    }) => {
        const page = await context.newPage()
        // As the incognito windows' own copy of the extension sees itself (Chrome, Edge)
        await page.addInitScript(() => {
            Object.defineProperty(chrome.extension, 'inIncognitoContext', { value: true })
        })
        await page.goto(`chrome-extension://${extensionId}/src/options.html#second-account`)
        await expect(page.getByText('open these options in a normal window')).toBeVisible()
        await expect(page.getByRole('button', { name: 'connect a second account' })).toBeHidden()
    })

    test('the confirm dialog opens over its button, even in a frame as tall as the page', async ({ openPage }) => {
        // Firefox shows options inside about:addons in a frame sized to the
        // whole page, where a dialog in the middle of the frame is off screen
        const page = await openPage('options.html')
        await expect(page.locator('h2', { hasText: 'Appearance' })).toBeVisible({ timeout: 10000 })
        const button = page.getByRole('button', { name: 'connect a second account' })
        await page.setViewportSize({
            width: 800,
            height: await page.evaluate(() => document.documentElement.scrollHeight),
        })
        await button.click()
        const dialog = page.getByRole('dialog', { name: 'Connect a second account' })
        await expect(dialog).toBeVisible()
        const b = await button.boundingBox()
        const d = await dialog.boundingBox()
        expect(d.y).toBeLessThanOrEqual(b.y)
        expect(d.y + d.height).toBeGreaterThanOrEqual(b.y + b.height)
    })
})

test.describe('Background: a reddit tab finishing a load', () => {
    // When a reddit page loads, the background asks reddit who's signed in.
    // Here reddit answers that someone is, once the install's own login check
    // has given up (it tries for a few seconds, then says nobody is signed
    // in). Reddit's other pages don't answer, so no check starts meanwhile.
    const signedIn = async worker => {
        await installWarned(worker)
        await worker.evaluate(async () => {
            await chrome.cookies.set({ url: 'https://www.reddit.com/', name: 'reddit_session', value: 'test' })
            const realFetch = globalThis.fetch.bind(globalThis)
            globalThis.fetch = (url, init) =>
                String(url).includes('/api/me.json')
                    ? Promise.resolve(new Response(JSON.stringify({ data: { name: 'someone' } })))
                    : String(url).includes('reddit.com')
                      ? new Promise(() => {})
                      : realFetch(url, init)
        })
    }
    // A reddit tab, served here rather than by reddit
    const loadRedditTab = async context => {
        const tab = await context.newPage()
        await tab.route('https://www.reddit.com/**', route =>
            route.fulfill({ contentType: 'text/html', body: '<html><body>reddit</body></html>' }),
        )
        await tab.goto('https://www.reddit.com/')
    }

    test('clears the signed-out warning once someone is signed in', async ({ context, worker }) => {
        await signedIn(worker)
        await loadRedditTab(context)
        await expect.poll(() => worker.evaluate(() => chrome.storage.local.get('error_status'))).toEqual({})
    })

    test("leaves a warning that being signed in doesn't fix", async ({ context, worker }) => {
        await signedIn(worker)
        await worker.evaluate(() => chrome.storage.local.set({ error_status: 'login_required' }))
        await loadRedditTab(context)
        // The signed-out warning clears well within this
        await new Promise(resolve => setTimeout(resolve, 2000))
        expect(await worker.evaluate(() => chrome.storage.local.get('error_status'))).toEqual({
            error_status: 'login_required',
        })
    })
})

test.describe('Options page', () => {
    const GROUPS = [
        'Notifications',
        'Whose posts it checks',
        'Copies of what you read',
        'Second account',
        'How often it checks',
        "On Reddit's pages",
        'Appearance',
        'Troubleshooting',
    ]
    const stored = (worker, key) =>
        worker.evaluate(key => chrome.storage.sync.get('options').then(r => r.options[key]), key)

    test('shows its groups beside a sidebar, and saves each change at once', async ({
        worker,
        openPage,
        installed,
    }) => {
        await installed()
        const page = await openPage('options.html')
        await expect(page.getByRole('heading', { name: 'Reveddit Real-Time options' })).toBeVisible({ timeout: 10000 })
        const nav = page.getByRole('navigation', { name: 'Option groups' })
        for (const name of GROUPS) await expect(nav.getByRole('link', { name, exact: true })).toBeVisible()

        // Three choices per kind, notifying by default
        const KINDS = ['Removed', 'Locked', 'Collapsed for others']
        for (const name of KINDS) await expect(page.getByLabel(name, { exact: true })).toHaveValue('notify')
        await page.getByLabel('Locked', { exact: true }).selectOption('off')
        await expect.poll(() => stored(worker, 'lock_status')).toEqual({ track: false, notify: false })
        await expect(page.getByText('✓ Saved')).toBeVisible()

        // Turning every notification off applies at once, leaves off alone, and undoes
        await page.getByRole('button', { name: 'Turn off all notifications' }).click()
        await expect(page.getByLabel('Removed', { exact: true })).toHaveValue('badge')
        await expect(page.getByLabel('Locked', { exact: true })).toHaveValue('off')
        await expect.poll(() => stored(worker, 'removal_status')).toEqual({ track: true, notify: false })
        await page.getByRole('button', { name: 'Undo' }).click()
        await expect(page.getByLabel('Removed', { exact: true })).toHaveValue('notify')
        await expect.poll(() => stored(worker, 'removal_status')).toEqual({ track: true, notify: true })

        // A click on a setting's words changes it
        await page.getByText('Mark your removed and locked posts and comments', { exact: true }).click()
        await expect.poll(() => stored(worker, 'highlight_own_profile_status')).toBe(false)

        // Minutes between checks: saved on Enter, and the checks follow
        const minutes = page.getByLabel('Minutes between checks')
        await minutes.fill('0')
        await minutes.press('Enter')
        await expect(page.getByText('Not saved: enter a whole number of minutes, 1 or more.')).toBeVisible()
        await minutes.fill('4')
        await minutes.press('Enter')
        await expect.poll(() => stored(worker, 'interval')).toBe(4)
        await expect
            .poll(() => worker.evaluate(() => chrome.alarms.getAll().then(alarms => alarms[0]?.periodInMinutes)))
            .toBe(4)

        await expect(page.getByRole('button', { name: 'save', exact: true })).toHaveCount(0)
        await expect(page.getByText('reset to defaults')).toHaveCount(0)
    })

    // What a closing page waits for never reaches it, which only a real tab shows
    test('keeps a number typed in "Minutes between checks" though its tab closes right after', async ({
        worker,
        openPage,
        installed,
    }) => {
        await installed()
        const page = await openPage('options.html')
        const box = page.getByRole('textbox', { name: 'Minutes between checks' })
        await expect(box).toHaveValue('1')
        await box.selectText()
        await page.keyboard.type('15')
        await expect(box).toHaveValue('15')
        const saved = () =>
            worker.evaluate(async () => [
                (await chrome.storage.sync.get('options')).options.interval,
                (await chrome.alarms.get('notifyme')).periodInMinutes,
            ])
        expect(await saved()).toEqual([1, 1])
        await page.close()
        await expect.poll(saved).toEqual([15, 15])
    })

    test('a narrow window shows the groups as a row of links, and a link into one lands below it', async ({
        context,
        extensionId,
    }) => {
        const page = await context.newPage()
        await page.setViewportSize({ width: 420, height: 800 })
        await page.goto(`chrome-extension://${extensionId}/src/options.html#second-account`)
        const heading = page.getByRole('heading', { name: 'Second account', exact: true })
        await expect(heading).toBeVisible({ timeout: 10000 })
        const nav = page.getByRole('navigation', { name: 'Option groups' })
        await expect(nav.getByRole('link', { name: 'Second account' })).toHaveAttribute('aria-current', 'true')
        const links = await nav.boundingBox()
        const landed = await heading.boundingBox()
        expect(links.height).toBeLessThan(80)
        expect(landed.y).toBeGreaterThanOrEqual(links.y + links.height)
        expect(landed.y).toBeLessThan(links.y + links.height + 80)
    })
})

test.describe('Options page: troubleshooting', () => {
    test('copying the log and reporting a problem keep post and comment ids unless asked to hide them', async ({
        openPage,
    }) => {
        const page = await openPage('options.html')
        await expect(page.getByRole('heading', { name: 'Troubleshooting' })).toBeVisible({ timeout: 10000 })
        // The log as each button hands it on: a copy (Chromium grants no clipboard
        // access to extension pages under test), or left for the form, not opened here
        await page.evaluate(() => {
            chrome.tabs.create = async () => {
                window.__given = (await chrome.storage.local.get('report_details')).report_details.l
            }
            navigator.clipboard.writeText = async text => {
                window.__given = text
            }
        })
        const givenBy = async name => {
            await page.evaluate(() => (window.__given = undefined))
            await page.getByRole('button', { name }).click()
            await expect.poll(() => page.evaluate(() => typeof window.__given)).toBe('string')
            return page.evaluate(() => window.__given)
        }
        const buttons = ['Copy the log', 'Report a problem']
        const hide = page.getByLabel('Hide post and comment ids')
        await expect(hide).not.toBeChecked()
        for (const name of buttons) expect(await givenBy(name)).not.toContain('ids: hidden')
        await hide.check()
        // The background marks a log whose ids it hid
        for (const name of buttons)
            expect(await givenBy(name)).toContain('ids: hidden; c_ and p_ are stand-ins for comment and post ids')
    })
})

test.describe('History page', () => {
    test('renders history page structure', async ({ openPage }) => {
        const page = await openPage('history.html')

        // Should have a History heading
        await expect(page.locator('h1')).toContainText('History')

        // The root container should be in the DOM
        await expect(page.locator('#root')).toBeAttached()
    })

    test("opens at an account's changes from its row in the popup, and stays there as others come", async ({
        context,
        worker,
        installed,
        openPage,
    }) => {
        await installed()
        await worker.evaluate(async () => {
            const HOUR = 3600
            const now = Math.floor(Date.now() / 1000)
            const removals = (name, count, hoursAgo, unseen) => {
                const ids = Array.from({ length: count }, (_, i) => [`t1_${name}${i}`, now - (hoursAgo + i) * HOUR])
                const words = id => ({ t: `words of ${id}`, c: now - 999 * HOUR, p: 't3_post', o: now, n: 0, r: 0 })
                return {
                    sync: {
                        [`removed_u_${name}`]: Object.fromEntries(
                            ids.map(([id], i) => [id, { c: now - 999 * HOUR, u: i < unseen }]),
                        ),
                        [`changes_u_${name}`]: ids.map(([i, o]) => ({ i, o, g: 1, n: 0 })).reverse(),
                    },
                    local: { [`items_u_${name}`]: Object.fromEntries(ids.map(([id]) => [id, words(id)])) },
                }
            }
            // u/alice is signed in, and her changes, all seen, are the latest
            const alice = removals('alice', 20, 1, 0)
            const bob = removals('bob', 20, 100, 2)
            await chrome.storage.sync.set({ ...alice.sync, ...bob.sync })
            await chrome.storage.local.set({ last_logged_in_user: 'alice', ...alice.local, ...bob.local })
        })
        const popup = await openPage('popup.html')
        await popup.evaluate(() => (window.close = () => {}))
        const [page] = await Promise.all([
            context.waitForEvent('page'),
            popup.getByRole('link', { name: /^bob/ }).click(),
        ])
        const words = id => page.getByText(`words of ${id}`, { exact: true })
        // Bob's first is the first in view: the one before it is above the window
        const isAtBobs = async () => {
            await expect(words('t1_bob0')).toBeInViewport({ timeout: 10000 })
            await expect(words('t1_alice19')).not.toBeInViewport()
        }
        await isAtBobs()
        await expect.poll(() => page.url()).toMatch(/\/src\/history\.html$/)

        await worker.evaluate(async () => {
            const { changes_u_alice: changes } = await chrome.storage.sync.get('changes_u_alice')
            const o = Math.floor(Date.now() / 1000)
            await chrome.storage.sync.set({ changes_u_alice: [...changes, { i: 't1_alicenew', o, g: 1, n: 0 }] })
        })
        await expect(page.getByText('t1_alicenew')).toBeAttached()
        await isAtBobs()
    })
})

test.describe('News page', () => {
    test('lists the messages on its first tab and the version history on its second', async ({ worker, openPage }) => {
        const message = {
            id: 'a',
            title: 'New: Something',
            body_markdown: 'Words with a [link](https://example.com).',
            published_utc: 1783512000000,
        }
        // A fresh cache, so the page fetches nothing
        await worker.evaluate(cache => chrome.storage.local.set({ news_cache: cache }), {
            feed: { messages: [message] },
            lastFetched: Date.now(),
        })
        const page = await openPage('news-page.html')

        await expect(page.getByRole('tab', { name: 'Other apps' })).toHaveAttribute('aria-selected', 'true')
        await expect(page.getByRole('heading', { name: 'New: Something' })).toBeVisible()
        // The link opens in a new tab, which a plain click on a popup's link doesn't
        await expect(page.getByRole('link', { name: 'link' })).toHaveAttribute('target', '_blank')
        // The title opens it too
        await expect(page.getByRole('link', { name: 'New: Something' })).toHaveAttribute('href', 'https://example.com')

        await page.getByRole('tab', { name: 'Version history' }).click()
        const { version } = await worker.evaluate(() => chrome.runtime.getManifest())
        await expect(page.getByRole('heading', { name: `v${version}` })).toBeVisible()
        await expect(page.getByRole('heading', { name: 'New: Something' })).toHaveCount(0)
    })
})

test.describe('Welcome page', () => {
    // Turned on from here, with no login, is in archive.test.js
    test('offers copies first, which need no login, then says what a login adds', async ({ openPage }) => {
        const page = await openPage('welcome.html')
        await expect(page.getByRole('heading', { level: 1 })).toHaveText('Welcome to reveddit real-time')
        await expect(page.locator('img[alt="Reveddit"]')).toBeVisible()
        await expect(page.getByRole('heading', { level: 2 })).toHaveText([
            "See other people's removed comments",
            'Know when yours are removed',
        ])
        await expect(page.getByRole('button')).toHaveText(['Turn it on', 'Open Reddit'])
        // A look that finds nobody is no error
        await page.waitForTimeout(2500)
        await expect(page.getByRole('status')).toHaveText(/^Once you're logged in, this page moves on by itself\./)
        await expect(page.getByRole('button')).toHaveText(['Turn it on', 'Open Reddit'])
    })

    test('moves on to History once someone is logged in, with copies still on offer there', async ({
        worker,
        openPage,
    }) => {
        await installWarned(worker)
        const page = await openPage('welcome.html')
        await expect(page.getByRole('button', { name: 'Turn it on' })).toBeVisible()
        await worker.evaluate(async () => {
            await chrome.cookies.set({ url: 'https://www.reddit.com/', name: 'reddit_session', value: 'test' })
            const realFetch = globalThis.fetch.bind(globalThis)
            globalThis.fetch = (url, init) =>
                String(url).includes('/api/me.json')
                    ? Promise.resolve(new Response(JSON.stringify({ data: { name: 'someone' } })))
                    : String(url).includes('reddit.com')
                      ? new Promise(() => {})
                      : realFetch(url, init)
        })
        await expect(page).toHaveURL(/\/src\/history\.html\?welcome=1$/, { timeout: 15000 })
        await expect(page.getByRole('button', { name: 'Turn it on' })).toBeVisible()
    })
})
