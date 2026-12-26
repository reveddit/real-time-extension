// E2E: the words of the visitor's own removed comments, as a thread on
// www.reveddit.com asks for them (0.0.6.6, bridge.ts answerOwnWords), in the
// built extension in Chromium: through externally_connectable, the site's path
// in Chrome and Edge, and through the content script's relay. Prerequisites: run
// `yarn build-chrome-dev` first.

import { test, expect } from './fixtures.js'

const SITE = 'https://www.reveddit.com/v/pics/comments/abc123/a_title/'
const record = (id, over = {}) => ({ t: `Words of ${id}`, o: 1, c: 1, n: 0, r: 2, p: 't3_abc123', s: 'pics', ...over })
const ASK = { action: 'own-words', ids: ['t1_mine', 't1_live', 't1_away', 't1_other'] }
const MINE = { ok: true, author: 'Alice', words: { t1_mine: { body: 'Words of t1_mine' } } }

const inChrome = (page, extensionId) =>
    page.evaluate(
        ([id, message]) => new Promise(resolve => chrome.runtime.sendMessage(id, message, resolve)),
        [extensionId, ASK],
    )
const throughRelay = (page, id) =>
    page.evaluate(
        ([ids, id]) =>
            new Promise(resolve => {
                window.addEventListener('message', e => {
                    if (e.data?.type === 'reveddit-own-words-response' && e.data.id === id) resolve(e.data.reply)
                })
                window.postMessage({ type: 'reveddit-own-words-request', id, ids }, location.origin)
            }),
        [ASK.ids, id],
    )

test("a thread on reveddit.com gets the words of the visitor's own removed comments there, both ways", async ({
    context,
    worker,
    extensionId,
}) => {
    const signIn = () =>
        worker.evaluate(() =>
            chrome.cookies.set({ url: 'https://www.reddit.com/', name: 'reddit_session', value: 'test' }),
        )
    const signOut = () =>
        worker.evaluate(() => chrome.cookies.remove({ url: 'https://www.reddit.com/', name: 'reddit_session' }))
    await signIn()
    await worker.evaluate(items => chrome.storage.local.set({ last_logged_in_user: 'Alice', items_u_Alice: items }), {
        t1_mine: record('t1_mine'),
        t1_live: record('t1_live', { r: 0 }),
        t1_away: record('t1_away', { p: 't3_zzz999' }),
    })
    await context.route('https://www.reveddit.com/**', route =>
        route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body><p>A thread</p></body></html>' }),
    )
    const page = await context.newPage()
    await page.goto(SITE)
    expect(await inChrome(page, extensionId)).toEqual(MINE)
    // The relay answers once the content script is there
    await page.waitForFunction(() => localStorage.getItem('hasNotifierExtension') === 'true')
    expect(await throughRelay(page, 1)).toEqual(MINE)

    // Signed out of reddit, though the name stays stored
    const NONE = { ok: true, words: {} }
    await signOut()
    expect(await inChrome(page, extensionId)).toEqual(NONE)
    expect(await throughRelay(page, 2)).toEqual(NONE)
    await signIn()
    expect(await throughRelay(page, 3)).toEqual(MINE)

    // Each goes by the address the browser has now, as the site moves between
    // its pages with pushState
    await page.evaluate(() => history.pushState(null, '', '/y/Alice/'))
    expect(await inChrome(page, extensionId)).toEqual(NONE)
    expect(await throughRelay(page, 4)).toEqual(NONE)
})
