// E2E: whether a www.reveddit.com user page is the visitor's own (0.0.6.6), in
// the built extension in Chromium: through externally_connectable, the site's
// path in Chrome and Edge, and through the content script's relay, which every
// build runs. Prerequisites: run `yarn build-chrome-dev` first.

import { test, expect } from './fixtures.js'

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
    await expectBoth('sample_reader', 2, { ok: true, own: 'yes' })
    await expectBoth('someone', 3, { ok: true, own: 'no' })
    await worker.evaluate(
        since =>
            chrome.storage.local.set({
                public_profile_unavailable: { user: 'Sample_Reader', t: Date.now(), since },
            }),
        since,
    )
    await expectBoth('sample_reader', 4, { ok: true, own: 'yes', hiddenSince: since })
    // Signed out, though the name stays stored
    await signOut()
    await expectBoth('sample_reader', 5, { ok: true, own: 'unknown' })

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
