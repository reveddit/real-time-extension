// E2E: a page of reveddit.com gets its lists and threads from Reddit's web pages
// once Reddit refuses them as JSON (bridge-pages.ts), in the built extension in
// Chromium, whose worker has no DOM to read a page with: through
// externally_connectable, the site's path in Chrome and Edge, and through the
// content script's relay. Prerequisites: run `yarn build-chrome-dev` first.

import { test, expect } from './fixtures.js'
import { ANN, answerOf, itemsOf, READER } from '../mocks/reddit-site.js'

const WWW = 'https://www.reddit.com'
// In lower case, as the site asks for every name
const USER = `${WWW}/user/${ANN.name.toLowerCase()}/`
const items = itemsOf(40, 12)
const names = answer => answer.data.data.children.map(({ data }) => data.name)

const inChrome = (page, extensionId, fields) =>
    page.evaluate(
        ([id, message]) => new Promise(resolve => chrome.runtime.sendMessage(id, message, resolve)),
        [extensionId, { action: 'bridge-fetch', ...fields }],
    )
let nextID = 1
const throughRelay = (page, fields) =>
    page.evaluate(
        message =>
            new Promise(resolve => {
                window.addEventListener('message', e => {
                    if (e.data?.type === 'reveddit-bridge-response' && e.data.id === message.id) resolve(e.data)
                })
                window.postMessage(message, location.origin)
            }),
        { type: 'reveddit-bridge-request', id: nextID++, ...fields },
    )

for (const isOld of [false, true]) {
    test(`reveddit.com is answered from web pages once Reddit refuses its JSON, in ${isOld ? 'old' : 'new'} reddit's layout`, async ({
        context,
        worker,
        extensionId,
    }) => {
        // The pages read for the site, not for the extension's own checks
        const asked = []
        await context.route(`${WWW}/**`, route => {
            const url = route.request().url()
            const { pathname } = new URL(url)
            if (pathname.endsWith('.json')) {
                return route.fulfill({
                    status: 403,
                    contentType: 'text/html',
                    body: '<html><body>blocked by network security</body></html>',
                })
            }
            let answer = answerOf(url, { items, isOld })
            if (answer && !url.includes(READER.name)) asked.push(url.replace(WWW, ''))
            // Playwright doesn't answer the request that follows a redirect, so the
            // page it leads to comes in its place
            if (answer?.location) answer = answerOf(WWW + answer.location, { items, isOld })
            return route.fulfill(
                answer
                    ? { status: answer.status, contentType: answer.type, body: answer.body }
                    : { status: 404, contentType: 'text/html', body: '<html><body>Page not found</body></html>' },
            )
        })
        await context.route('https://www.reveddit.com/**', route =>
            route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body><p>A page</p></body></html>' }),
        )
        await worker.evaluate(async name => {
            await chrome.cookies.set({ url: 'https://www.reddit.com/', name: 'reddit_session', value: 'test' })
            await chrome.storage.local.set({ last_logged_in_user: name })
        }, READER.name)
        const page = await context.newPage()
        await page.goto(`https://www.reveddit.com/y/${ANN.name}/`)
        await page.waitForFunction(() => localStorage.getItem('hasNotifierExtension') === 'true')

        // Comments and posts together, which no page of Reddit's has, in their order
        const first = await inChrome(page, extensionId, { url: `${USER}.json?limit=100&sort=new` })
        expect(first).toMatchObject({ ok: true, status: 200, from: 'pages' })
        const { after } = first.data.data
        expect(after).toMatch(/^both~/)
        const second = await throughRelay(page, {
            url: `${USER}.json?limit=100&sort=new&after=${encodeURIComponent(after)}`,
        })
        expect(second).toMatchObject({ ok: true, from: 'pages' })
        const listed = [...names(first), ...names(second)]
        expect(listed).toEqual(items.slice(0, listed.length).map(({ id }) => id))
        expect(listed.length).toBeGreaterThan(20)

        // Who it is comes from the page that was read for the list
        const pagesRead = asked.length
        const about = await inChrome(page, extensionId, { url: `${USER}about/.json` })
        expect(about.data.data).toMatchObject({ name: ANN.name, link_karma: ANN.karma[0], comment_karma: ANN.karma[1] })
        expect(asked).toHaveLength(pagesRead)

        // A thread, opened by its id, which Reddit redirects to its whole address
        if (isOld) return
        const thread = await throughRelay(page, {
            url: `${WWW}/comments/abc123.json?limit=100&sort=top&depth=10&threaded=false&showmore=true`,
        })
        const [post, comments] = thread.data
        expect(post.data.children[0].data).toMatchObject({ name: 't3_abc123', title: 'A title', num_comments: 90 })
        expect(comments.data.children.find(({ data }) => data.name === 't1_c1').data).toMatchObject({
            author: 'bob',
            body: 'one &lt; two',
        })
        expect(comments.data.children.find(({ data }) => data.name === 't1_c3').data).toMatchObject({
            author: '[deleted]',
            body: '[removed]',
        })
        expect(asked.at(-1)).toBe('/comments/abc123/?sort=top')
    })
}
