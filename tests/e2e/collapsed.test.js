// Whole checks by the built extension against a stand-in for Reddit, in which
// others see one of the person's new comments folded: it's found on its
// thread's page, told of once, and shown on the History page
// (collapse-check.ts). So is another's parent that was removed, with it. What the checks send and when is
// rule_collapse_reads.test.js's.

import { test, expect } from './fixtures.js'
import { openOthers, threadComment, threadPage } from '../mocks/collapse.js'
import { comment } from '../reddit-markup.js'

const ME = 'alice'
const TOKEN = 'ab'.repeat(16)
const login = value => ({
    name: 'reddit_session',
    value,
    domain: '.reddit.com',
    path: '/',
    secure: true,
    httpOnly: true,
})
const item = (id, minutesAgo, extra = {}) => ({
    name: id,
    author: ME,
    body: `Words of ${id}`,
    body_html: `<div class="md"><p>Words of ${id}</p>\n</div>`,
    link_id: 't3_abc123',
    parent_id: 't3_abc123',
    link_title: 'A title',
    permalink: `/r/test/comments/abc123/title/${id.slice(3)}/`,
    subreddit: 'test',
    subreddit_type: 'public',
    created_utc: Date.now() / 1000 - minutesAgo * 60,
    score: 1,
    ...extra,
})
const listing = items => ({
    contentType: 'application/json',
    body: JSON.stringify({
        kind: 'Listing',
        data: { after: null, before: null, dist: items.length, children: items.map(data => ({ kind: 't1', data })) },
    }),
})

// Who reads the thread. In the last case Reddit refuses what the background
// sends signed out and answers an open Reddit tab, as it did on 2026-12-16.
const READERS = [
    { reader: 'a signed-out reader' },
    { reader: 'the second account', secondAccount: true, parentRemoved: true },
    { reader: 'a signed-out reader, through an open tab,', throughTab: true },
]
for (const { reader, secondAccount, throughTab, parentRemoved } of READERS) {
    test(`tells of a comment ${reader} sees folded in its thread, once, and lists it on the History page`, async ({
        context,
        worker,
        installed,
        openPage,
    }) => {
        test.setTimeout(60000)
        await installed()
        const items = [
            item('t1_folded', 3),
            item('t1_open', 4),
            item('t1_reply', 60, { parent_id: 't1_theirs' }),
            item('t1_old', 60 * 24 * 30),
        ]
        // What was asked for, as whom (with the person's own login, as the
        // second account, or signed out), and from where
        const asked = []
        await context.route(/^https:\/\/www\.reddit\.com\//, async route => {
            const url = new URL(route.request().url())
            const { cookie = '' } = await route.request().allHeaders()
            const as = url.searchParams.has('rv_viewer')
                ? 'second'
                : cookie.includes('reddit_session=mine')
                  ? 'mine'
                  : 'no one'
            const from = route.request().serviceWorker() ? 'the background' : 'a tab'
            asked.push(`${url.pathname} as ${as} from ${from}`)
            const html = body => route.fulfill({ contentType: 'text/html', body })
            if (throughTab && as === 'no one' && from === 'the background') {
                return route.fulfill({ status: 403, contentType: 'text/html', body: 'blocked by network security' })
            }
            switch (url.pathname) {
                case '/':
                    return html('<html><body>reddit</body></html>')
                case '/api/me.json':
                    return route.fulfill({
                        contentType: 'application/json',
                        body: JSON.stringify({ kind: 't2', data: { name: as === 'second' ? 'second' : ME } }),
                    })
                case '/user/me.json':
                case `/user/${ME}/comments.json`:
                    return route.fulfill(listing(items))
                case `/user/${ME}/submitted.json`:
                    return route.fulfill(listing([]))
                case `/user/${ME}/comments/`:
                    return html(
                        `<shreddit-feed></shreddit-feed>${items.map(i => `<div thing-id="${i.name}"></div>`).join('')}`,
                    )
                case `/user/${ME}/submitted/`:
                    return html(`<shreddit-feed><div>u/${ME} doesn&#x27;t have any posts yet</div></shreddit-feed>`)
                case '/svc/shreddit/comments/r/test/abc123':
                    expect(url.searchParams.get('sort')).toBe('new')
                    return html(
                        threadPage(
                            openOthers() +
                                threadComment('t1_folded', ME, { folded: true }) +
                                threadComment('t1_open', ME),
                        ),
                    )
                case '/svc/shreddit/comments/r/test/abc123/theirs': {
                    const replies = openOthers() + threadComment('t1_reply', ME, { parent: 't1_theirs' })
                    const removed = comment('t1_theirs', { kind: 'removed', post: 't3_abc123', score: 1, replies })
                    return html(threadPage(parentRemoved ? removed : replies, { at: 't1_theirs' }))
                }
            }
            return route.fulfill({ status: 404, body: '' })
        })
        await context.addCookies([
            { ...login('mine'), sameSite: 'None', expires: Math.floor(Date.now() / 1000) + 86400 },
        ])
        await worker.evaluate(
            ({ me, second, token }) =>
                Promise.all([
                    chrome.storage.sync.set({ user_subscriptions: { [me]: true } }),
                    chrome.storage.local.set({
                        last_logged_in_user: me,
                        ...(second && {
                            viewer_account: { name: 'second', token, cookies: [second], connectedAt: Date.now() },
                            viewer_identity: { token, result: 'ok', t: Date.now() },
                        }),
                    }),
                ]),
            {
                me: ME,
                token: TOKEN,
                second: secondAccount && {
                    ...login('second'),
                    hostOnly: false,
                    expirationDate: Date.now() / 1000 + 86400,
                },
            },
        )
        await worker.evaluate(() => {
            globalThis.__notices = []
            const create = chrome.notifications.create.bind(chrome.notifications)
            chrome.notifications.create = (id, options, callback) => {
                globalThis.__notices.push({ title: options.title, message: options.message })
                return create(id, options, callback)
            }
        })
        const ended = () =>
            worker.evaluate(
                () => globalThis.__devLog.filter(line => line.includes('checkForChanges: cycle done')).length,
            )
        // One check after another, each run to its end; what each asked for
        const check = async () => {
            const before = await ended()
            asked.length = 0
            await worker.evaluate(
                () => new Promise(resolve => globalThis.__devAction({ action: 'dev-run-check' }, resolve)),
            )
            await expect.poll(ended, { timeout: 15000 }).toBeGreaterThan(before)
            return [...asked]
        }
        if (throughTab) await (await context.newPage()).goto('https://www.reddit.com/')
        // Every other check reads one page: the thread's, then the one opened at
        // the comment replied to. What the first finds waits for the second, as
        // that may find more to tell of with it.
        const notices = () => worker.evaluate(() => globalThis.__notices)
        const reads = []
        for (let i = 0; i < 4; i++) reads.push((await check()).filter(path => path.startsWith('/svc/')))
        expect(await notices()).toEqual([])
        reads.push((await check()).filter(path => path.startsWith('/svc/')))
        const how = `as ${secondAccount ? 'second' : 'no one'} from ${throughTab ? 'a tab' : 'the background'}`
        expect(reads).toEqual([
            [],
            [`/svc/shreddit/comments/r/test/abc123 ${how}`],
            [],
            [`/svc/shreddit/comments/r/test/abc123/theirs ${how}`],
            [],
        ])
        const ofParent = ' The comment you replied to in r/test was removed, so yours is harder to see.'
        expect(await notices()).toEqual([
            {
                title: 'reveddit real-time',
                message: `Your comment in r/test is collapsed for others.${parentRemoved ? ofParent : ''}`,
            },
        ])
        const synced = await worker.evaluate(me => chrome.storage.sync.get(`collapsed_u_${me}`), ME)
        expect(Object.keys(synced[`collapsed_u_${ME}`])).toEqual(['t1_folded'])

        const page = await openPage('history.html')
        await expect(page.getByText('collapsed for others', { exact: true })).toHaveCount(1)
        await expect(page.getByText('Words of t1_folded')).toBeVisible()
        await expect(page.getByText(/^first seen collapsed .* after creation$/)).toBeVisible()
        await expect(page.getByText(/^Others see this comment folded in its thread/)).toBeVisible()
        await expect(page.getByText('parent removed', { exact: true })).toHaveCount(parentRemoved ? 1 : 0)
        if (parentRemoved) {
            await expect(page.getByText('Words of t1_reply')).toBeVisible()
            await expect(page.getByText(/^The comment this one replies to was removed\./)).toBeVisible()
        }
    })
}
