// E2E: whether a www.reveddit.com user page is the visitor's own (0.0.6.6), in
// the built extension in Chromium: through externally_connectable, the site's
// path in Chrome and Edge, and through the content script's relay, which every
// build runs. Prerequisites: run `yarn build-chrome-dev` first.

import { test, expect } from './fixtures.js'
import { newPageFor, oldPageFor } from '../reddit-markup.js'

const SITE = 'https://www.reveddit.com/y/sample_reader/'

test('a reveddit.com page learns whether it is the visitor’s own, both ways, and other sites don’t', async ({
    context,
    worker,
    extensionId,
}) => {
    const blank = route =>
        route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body></body></html>' })
    await context.route('https://www.reveddit.com/**', blank)
    await context.route('https://example.com/**', blank)
    const page = await context.newPage()
    await page.goto(SITE)
    const inChrome = user =>
        page.evaluate(
            ([extensionId, user]) =>
                new Promise(resolve =>
                    chrome.runtime.sendMessage(extensionId, { action: 'own-page', user }, reply => resolve(reply)),
                ),
            [extensionId, user],
        )
    const throughRelay = (user, id) =>
        page.evaluate(
            ([user, id]) =>
                new Promise(resolve => {
                    const listener = e => {
                        if (e.source !== window || e.data?.type !== 'reveddit-own-page-response' || e.data.id !== id)
                            return
                        window.removeEventListener('message', listener)
                        resolve(e.data.reply)
                    }
                    window.addEventListener('message', listener)
                    window.postMessage({ type: 'reveddit-own-page-request', id, user }, location.origin)
                }),
            [user, id],
        )
    await page.waitForFunction(() => localStorage.getItem('hasNotifierExtension') === 'true')
    const since = Date.now() - 3 * 24 * 60 * 60 * 1000
    const expectBoth = async (user, id, answer) => {
        expect(await inChrome(user)).toEqual(answer)
        expect(await throughRelay(user, id)).toEqual(answer)
    }
    const signIn = () =>
        worker.evaluate(() =>
            chrome.cookies.set({ url: 'https://www.reddit.com/', name: 'reddit_session', value: 'test' }),
        )
    const signOut = () =>
        worker.evaluate(() => chrome.cookies.remove({ url: 'https://www.reddit.com/', name: 'reddit_session' }))
    await signIn()
    // No check has seen an account yet
    await worker.evaluate(() => chrome.storage.local.remove(['last_logged_in_user', 'public_profile_unavailable']))
    await expectBoth('sample_reader', 1, { ok: true, own: 'unknown' })
    await worker.evaluate(() => chrome.storage.local.set({ last_logged_in_user: 'Sample_Reader' }))
    // Nor read its items: a Reddit page says who signed in before a check does (0.0.6.8)
    await worker.evaluate(() => chrome.storage.local.remove('own_items_check'))
    await expectBoth('sample_reader', 2, { ok: true, own: 'yes', unchecked: true })
    await worker.evaluate(() =>
        chrome.storage.local.set({ own_items_check: { user: 'Sample_Reader', ok: Date.now() } }),
    )
    await expectBoth('sample_reader', 3, { ok: true, own: 'yes' })
    await expectBoth('someone', 4, { ok: true, own: 'no' })
    await worker.evaluate(
        since =>
            chrome.storage.local.set({
                public_profile_unavailable: { user: 'Sample_Reader', t: Date.now(), since },
            }),
        since,
    )
    await expectBoth('sample_reader', 5, { ok: true, own: 'yes', hiddenSince: since })
    // Signed out, though the name stays stored
    await signOut()
    await expectBoth('sample_reader', 6, { ok: true, own: 'unknown' })

    // The browser lets no other site ask
    await page.goto('https://example.com/')
    expect(await page.evaluate(() => typeof window.chrome?.runtime?.sendMessage)).toBe('undefined')
})

// As the site draws it: its items come well after the page, in its main part,
// with a count of them (its ItemList.tsx)
test("the visitor's own page on reveddit.com clears the icon's count of the removals it shows", async ({
    context,
    worker,
    installed,
}) => {
    await installed()
    const c = Math.floor(Date.now() / 1000) - 7200
    const lists = {
        user_subscriptions: { Sample_Reader: true },
        removed_u_Sample_Reader: { t1_shown: { c, u: true }, t1_older: { c, u: true } },
        ...Object.fromEntries(['approved', 'locked', 'unlocked'].map(list => [`${list}_u_Sample_Reader`, {}])),
        changes_u_Sample_Reader: [],
    }
    await worker.evaluate(async lists => {
        await chrome.storage.local.set({ last_logged_in_user: 'Sample_Reader' })
        await chrome.storage.sync.set(lists)
    }, lists)
    await context.route('https://www.reveddit.com/**', route =>
        route.fulfill({
            contentType: 'text/html',
            body: '<!doctype html><html><body><main class="main"><h1>Loading</h1></main></body></html>',
        }),
    )
    const page = await context.newPage()
    await page.goto('https://www.reveddit.com/y/sample_reader/')
    await page.waitForFunction(() => localStorage.getItem('hasNotifierExtension') === 'true')
    await page.evaluate(c => {
        const item = (id, kind) => `<div class="comment ${kind}" id="${id}" data-created_utc="${c}"></div>`
        document.querySelector('main').innerHTML =
            '<span id="numItemsLoaded" data-numitemsloaded="2" hidden></span>' +
            item('t1_shown', 'removed') +
            item('t1_up', '')
    }, c)
    const removed = () =>
        worker.evaluate(() => chrome.storage.sync.get(null).then(sync => sync.removed_u_Sample_Reader))
    await expect.poll(removed).toEqual({ t1_shown: { c, u: false }, t1_older: { c, u: true } })
    await expect.poll(() => worker.evaluate(() => chrome.action.getBadgeText({}))).toBe('1')
    // One up that no check has recorded yet is left to it
    expect(
        await worker.evaluate(() => chrome.storage.sync.get(null).then(sync => sync.approved_u_Sample_Reader)),
    ).toEqual({})
})

// The name stored as signed in is the last check's, and no check gets an answer
// here. So only the Reddit page that loads after the switch can say who it is
// (background.ts notePageLogin).
test('after a switch of Reddit accounts, the first Reddit page says whose page on reveddit.com is one’s own now', async ({
    context,
    worker,
    extensionId,
    installed,
}) => {
    await installed()
    // Secure, as Reddit's is: Chrome lists no other to an extension that may
    // read https pages alone
    const signIn = value =>
        worker.evaluate(
            value =>
                chrome.cookies.set({ url: 'https://www.reddit.com/', name: 'reddit_session', value, secure: true }),
            value,
        )
    // Reddit makes its pages for the login the browser holds, here its own cookie's value
    const madeFor = pageFor => async route => {
        const login = await worker.evaluate(() =>
            chrome.cookies.get({ url: 'https://www.reddit.com/', name: 'reddit_session' }),
        )
        await route.fulfill({ contentType: 'text/html', body: pageFor(login.value) })
    }
    await context.route('https://www.reddit.com/', madeFor(newPageFor))
    await context.route('https://old.reddit.com/', madeFor(oldPageFor))
    await context.route('https://www.reveddit.com/**', route =>
        route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body></body></html>' }),
    )
    const record = who => ({ t: `${who}'s words`, o: 1, c: 1, n: 0, r: 2, p: 't3_abc123', s: 'pics' })
    await worker.evaluate(
        ([alices, bobs]) =>
            chrome.storage.local.set({
                last_logged_in_user: 'Alice',
                items_u_Alice: { t1_a: alices },
                items_u_Bob: { t1_b: bobs },
            }),
        [record('Alice'), record('Bob')],
    )
    const stored = key => worker.evaluate(key => chrome.storage.local.get(key).then(local => local[key]), key)
    const openReddit = async (url = 'https://www.reddit.com/') => {
        const page = await context.newPage()
        await page.goto(url)
        return page
    }
    const site = await context.newPage()
    await site.goto('https://www.reveddit.com/v/pics/comments/abc123/a_title/')
    const ask = message =>
        site.evaluate(
            ([extensionId, message]) =>
                new Promise(resolve => chrome.runtime.sendMessage(extensionId, message, resolve)),
            [extensionId, message],
        )
    const whosePages = async () =>
        Object.fromEntries(
            await Promise.all(
                ['Alice', 'Bob'].map(async user => [user, (await ask({ action: 'own-page', user })).own]),
            ),
        )
    const threadWords = async () => (await ask({ action: 'own-words', ids: ['t1_a', 't1_b'] })).words

    await signIn('Alice')
    const alicesTab = await openReddit()
    await expect.poll(() => stored('page_login')).toMatchObject({ settled: true })
    expect(await whosePages()).toEqual({ Alice: 'yes', Bob: 'no' })
    expect(await threadWords()).toEqual({ t1_a: { body: "Alice's words" } })

    await signIn('Bob')
    expect(await stored('last_logged_in_user')).toBe('Alice')
    const bobsTab = await openReddit()
    await expect.poll(() => stored('last_logged_in_user')).toBe('Bob')
    expect(await whosePages()).toEqual({ Alice: 'no', Bob: 'yes' })
    expect(await threadWords()).toEqual({ t1_b: { body: "Bob's words" } })

    // An update puts the script into the tabs open by then, Alice's too, where
    // Reddit's page still names her
    expect(await alicesTab.locator('shreddit-app').getAttribute('logged-in-username')).toBe('Alice')
    const runs = await worker.evaluate(async () => {
        const tabs = await chrome.tabs.query({ url: 'https://www.reddit.com/*' })
        for (const { id: tabId } of tabs) {
            await chrome.scripting.executeScript({ target: { tabId }, func: () => delete window.__reveddit_cs_loaded })
            await chrome.scripting.executeScript({ target: { tabId }, files: ['src/content.js'] })
        }
        return tabs.length
    })
    expect(runs).toBe(2)
    await bobsTab.waitForTimeout(700)
    expect(await stored('last_logged_in_user')).toBe('Bob')

    // And back, on old reddit
    await signIn('Alice')
    await openReddit('https://old.reddit.com/')
    await expect.poll(() => stored('last_logged_in_user')).toBe('Alice')
    expect(await whosePages()).toEqual({ Alice: 'yes', Bob: 'no' })
})
