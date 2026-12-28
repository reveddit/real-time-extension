// Finding the person's own comments collapsed for others (collapse-check.ts)
// costs nothing the checks had before it: no check sends more requests to
// Reddit than the same check without it, two checks in a row never both leave
// out the login check, no thread is read with the person's own login, and
// removals and locks are found in the same check as without it, and told
// without waiting for a thread's page. A thread is asked for the way the
// person's profile is read, and another way after a refusal. Reddit refusing
// the reads ends no comment's tries; a thread refused twice while others load
// is given up.
// A collapse is told once, with the check's other news where there is some, and
// never for a low score or a comment that's removed or locked.
// The page read for a reply shows its parent too, so a parent's removal is told
// the same way, for no request more (0.0.6.8).

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage, __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { cookie, cookiesApi, fill } from '../mocks/cookies.js'
import { json, res } from '../mocks/responses.js'
import { getDiagEntries } from '../mocks/diag-entries.js'
import { openOthers, threadComment, threadPage } from '../mocks/collapse.js'
import { comment } from '../reddit-markup.js'
import { commentsPage, emptyStatePage, thingIdEl } from '../mocks/public-profile.js'
import { clearDiagLog } from '../../src/src/diaglog'
import { _resetLoggedInFetchState } from '../../src/src/logged-in-fetch'
import { checkForChanges, isCycleInFlight } from '../../src/src/monitoring'
import { COLLAPSE_CHECKS_KEY } from '../../src/src/collapse-check'
import { getLocalStorageItems, getObjectNamesForThing, getUnseenIDs_thing } from '../../src/src/storage'
import { VIEWER_IDENTITY_KEY, VIEWER_KEY } from '../../src/src/viewer'
import { _wwwRouteTiming } from '../../src/src/www-fetcher'
import { defaultWwwRoutes, publicViewInit, WWW_TAB_READY } from '../../src/src/www-routes'

const ME = 'alice'
const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE
const ON = { track: true, notify: true }
// Each start is a week after the one before: monitoring keeps when the last
// check ended for as long as the module lives
let startAt = Date.UTC(2026, 11, 16, 12)

// The second account's requests carry it
const TOKEN = 'ab'.repeat(16)

// --- A made-up Reddit. Others see each comment as it says here. ---
let reddit
// What each request was, in order, of the check that runs
let sent
const post = { id: 't3_abc123', sub: 'test' }
const add = (id, minutesAgo, extra = {}) =>
    reddit.comments.push({
        id: `t1_${id}`,
        created: (Date.now() - minutesAgo * MINUTE) / 1000,
        score: 1,
        parent: post.id,
        ...extra,
    })
const change = (id, extra) =>
    Object.assign(
        reddit.comments.find(c => c.id === `t1_${id}`),
        extra,
    )
const newest = () => [...reddit.comments].sort((a, b) => b.created - a.created)
const listing = () =>
    newest().map(c => ({
        kind: 't1',
        data: {
            name: c.id,
            author: c.author || reddit.login,
            body: c.body || `words of ${c.id}`,
            created_utc: c.created,
            link_id: post.id,
            parent_id: c.parent,
            permalink: `/r/${post.sub}/comments/${post.id.slice(3)}/title/${c.id.slice(3)}/`,
            subreddit: post.sub,
            subreddit_type: 'public',
            // Reddit gives 1 for a score its community hides
            score: c.hidden ? 1 : c.score,
            score_hidden: !!c.hidden,
            locked: !!c.locked,
            stickied: !!c.pinned,
            distinguished: c.distinguished || null,
            over_18: !!c.nsfw,
        },
    }))
const threadAt = at => {
    const shown = newest().filter(c => c.parent === (at || post.id) && !c.removed && !c.offPage)
    const replies =
        openOthers() +
        shown.map(c => threadComment(c.id, ME, { score: c.hidden ? 1 : c.score, folded: c.folded })).join('')
    const parent = reddit.parents[at]
    return threadPage(parent ? comment(at, { kind: parent, post: post.id, score: 1, replies }) : replies, {
        post: post.id,
        at,
    })
}
const answer = url => {
    if (url.includes('/api/me.json')) {
        if (url.includes(TOKEN)) return json(200, { data: { name: 'second' } })
        return reddit.login ? json(200, { data: { name: reddit.login } }) : json(200, {})
    }
    if (url.includes('/user/me.json')) return json(200, { data: { children: reddit.login ? listing() : [] } })
    // Someone else's removed comment, followed
    if (url.includes('/api/info.json')) {
        const data = { name: 't1_followed', author: '[deleted]', body: '[removed]', created_utc: Date.now() / 1000 - 600 }
        return json(200, { data: { children: [{ kind: 't1', data }] } })
    }
    // Their profile as others see it: its pages, and the second account's listings
    const [, tab, isJson] = url.match(/\/user\/\w+\/(comments|submitted)(\.json)?/) || []
    const shown = tab === 'comments' ? newest().filter(c => !c.removed) : []
    if (isJson) {
        const ids = shown.map(c => c.id)
        return json(200, { data: { children: listing().filter(({ data }) => ids.includes(data.name)), after: null } })
    }
    if (tab === 'comments') return res(200, commentsPage('') + shown.map(c => thingIdEl(c.id)).join(''))
    if (tab) return res(200, emptyStatePage('posts'))
    const thread = url.match(/\/svc\/shreddit\/comments\/r\/test\/abc123(?:\/(\w+))?\?sort=new&render-mode=partial/)
    if (thread) return res(200, threadAt(thread[1] ? `t1_${thread[1]}` : ''))
    // A missing comment's own page, without it
    const own = url.match(/\/comments\/abc123\/(?:comment|title)\/(\w+)\//)
    if (own) return res(200, commentsPage(threadComment('t1_other1', 'someone'), `t1_${own[1]}`))
    return res(404, '')
}
const isThreadRead = url => url.includes('/svc/shreddit/comments/') && url.includes('sort=new')
// Who the browser is signed in as, not the second account's own
const isLoginCheck = url => url.includes('/api/me.json') && !url.includes(TOKEN)

// One request. Reddit refuses the signed-out ones by the way they're sent,
// whatever page they're for: from the background or a tab, and with which cache
// headers.
const ask = (url, init = {}, leg = 'background') => {
    const way = `${leg}:${init.cache || 'default'}`
    sent.push({ url, init, way })
    if (isThreadRead(url)) reddit.threadWays.push(way)
    for (const [part, reply] of Object.entries(reddit.on)) if (url.includes(part)) return reply(url, way)
    return init.credentials === 'omit' && reddit.refuses(way) ? res(403, 'blocked') : answer(url)
}
// An open www.reddit.com tab, by what becomes of a request it's given: its
// content script 'answers', or it's 'silent' after it sent it. Or 'gone': the
// tab's page goes away while a thread is read, after the script sent the
// request, and the message fails as Firefox fails one nobody got. Or there's
// 'none' and a script is injected to send it, and 'none-gone' has that
// script's page go away the same way. No tab where it isn't given.
const NO_RECEIVER = 'Could not establish connection. Receiving end does not exist.'
const openTab = script => {
    const scriptThere = !String(script).startsWith('none')
    browserMock.tabs.query = async () => (script ? [{ id: 1, url: 'https://www.reddit.com/' }] : [])
    browserMock.tabs.sendMessage = async (_, { action, url, cache }) => {
        if (action === WWW_TAB_READY) {
            if (!scriptThere) throw new Error(NO_RECEIVER)
            return true
        }
        if (action !== 'fetch-www-profile-public') return undefined
        if (!scriptThere) throw new Error(NO_RECEIVER)
        const { ok, status, text } = await ask(url, publicViewInit(cache), 'tab')
        if (script === 'silent') return undefined
        if (script === 'gone' && isThreadRead(url)) throw new Error(NO_RECEIVER)
        return ok ? { success: true, html: await text() } : { success: false, status }
    }
    browserMock.scripting = {
        executeScript: async ({ args: [url, init] }) => {
            const { ok, status, text } = await ask(url, init, 'tab')
            if (script === 'none-gone' && isThreadRead(url)) throw new Error('Frame with ID 0 was removed.')
            return [{ result: { ok, status, text: ok ? await text() : '' } }]
        },
    }
}

// --- The checks ---
const keys = getObjectNamesForThing(ME, true)
const start = ({ collapse = 'on', options = {}, interval = 1, secondAccount = false } = {}) => {
    vi.setSystemTime((startAt += 7 * DAY))
    __resetStorage(
        {
            options: { seen_count: 2, interval, removal_status: ON, lock_status: ON, collapse_status: ON, ...options },
            user_subscriptions: { [ME]: true },
            other_subscriptions: {},
        },
        {
            last_logged_in_user: ME,
            news_cache: {
                feed: { messages: [], options: { mechanisms: { collapseCheck: collapse } } },
                lastFetched: 1,
            },
            ...(secondAccount && {
                [VIEWER_KEY]: {
                    name: 'second',
                    token: TOKEN,
                    cookies: [cookie('reddit_session', 'S2', { expirationDate: startAt / 1000 + 86400 })],
                    connectedAt: 1,
                },
                [VIEWER_IDENTITY_KEY]: { token: TOKEN, result: 'ok', t: startAt },
            }),
        },
    )
    _resetLoggedInFetchState()
    clearDiagLog()
    reddit = { login: ME, comments: [], parents: {}, on: {}, refuses: () => false, threadWays: [] }
    openTab(undefined)
    add('oldest', 60 * 24 * 30)
}
// The pages of items gone from the profile are read half a second apart, so a
// check can take a few
const check = async () => {
    sent = []
    await checkForChanges()
    await vi.waitFor(() => expect(isCycleInFlight()).toBe(false), { timeout: 15000, interval: 5 })
    return sent.map(({ url }) => url)
}
const wait = minutes => vi.setSystemTime(Date.now() + minutes * MINUTE)
// n checks a minute apart, or another time; each one's requests
const checks = async (n, minutes = 1) => {
    const each = []
    for (let i = 0; i < n; i++) {
        each.push(await check())
        wait(minutes)
    }
    return each
}
const told = () => (__getLocalStorage().notification_log || []).map(({ message, itemIds }) => ({ message, itemIds }))
const listOf = type => Object.keys(__getSyncStorage()[keys[type]] || {})
const threadReads = each => each.flat().filter(isThreadRead)
const kept = () => __getLocalStorage()[COLLAPSE_CHECKS_KEY]
// Removed, and seen so often enough already that the next check tells of it
const removeForGood = id => {
    change(id, { removed: true })
    __getLocalStorage()[`items_u_${ME}`][`t1_${id}`].r = 9
}

const { query, sendMessage } = browserMock.tabs
const { switchDelayMs } = _wwwRouteTiming
beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    browserMock.cookies = cookiesApi
    fill([cookie('reddit_session', 'token'), cookie('token_v2', 'token')])
    vi.stubGlobal('fetch', async (url, init) => ask(String(url), init))
    _wwwRouteTiming.switchDelayMs = 0
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    delete browserMock.cookies
    delete browserMock.scripting
    Object.assign(browserMock.tabs, { query, sendMessage })
    Object.assign(_wwwRouteTiming, { switchDelayMs })
})
// The chrome global says nothing of Firefox's build but its name for the
// toolbar button
const inBuild = build => {
    vi.stubGlobal('__BUILT_FOR__', build)
    vi.stubGlobal('chrome', { ...chrome, browserAction: chrome.action })
}

// Two hours of a busy account: comments come and go, some folded, removed or
// locked, some pages and some ways of asking are refused, a Reddit tab opens and
// closes, and it's the same each time it's run
const busyRun = async collapse => {
    start({ collapse })
    let seed = 7
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    const found = {}
    const each = []
    for (let i = 0; i < 120; i++) {
        if (random() < 0.3) {
            const replyTo = reddit.comments[Math.floor(random() * reddit.comments.length)].id
            add(`c${i}`, 0, {
                folded: random() < 0.4,
                score: random() < 0.2 ? -3 : 1,
                parent: random() < 0.5 ? post.id : replyTo,
                offPage: random() < 0.2,
            })
        }
        const one = reddit.comments[Math.floor(random() * reddit.comments.length)]
        if (random() < 0.1) one.removed = !one.removed
        if (random() < 0.1) one.locked = !one.locked
        reddit.on = random() < 0.1 ? { [`/user/${ME}/comments/`]: () => res(500, '') } : {}
        if (random() < 0.1) {
            const ways = defaultWwwRoutes().filter(() => random() < 0.5)
            reddit.refuses = way => ways.includes(way)
        }
        if (random() < 0.1) openTab(['answers', 'silent', 'none', undefined][Math.floor(random() * 4)])
        const status = [200, 200, 200, 200, 403, 500][Math.floor(random() * 6)]
        if (status !== 200) reddit.on['/svc/shreddit/comments/'] = () => res(status, '')
        each.push(await check())
        for (const type of ['removed', 'locked']) {
            for (const id of listOf(type)) found[`${type} ${id}`] ??= i
        }
        wait(1)
    }
    return { each, found }
}

describe('the checks that look for it', () => {
    it.each(['chrome', 'firefox'])('send no more requests than the same checks without it, and find removals and locks in the same check, in %s', async build => {
        inBuild(build)
        const without = await busyRun('off')
        const withIt = await busyRun('on')
        expect(threadReads(without.each)).toEqual([])
        expect(threadReads(withIt.each).length).toBeGreaterThan(10)
        const rises = withIt.each.filter((urls, i) => urls.length > without.each[i].length)
        expect(rises).toEqual([])
        expect(Object.keys(without.found).length).toBeGreaterThan(10)
        expect(withIt.found).toEqual(without.found)
        expect(listOf('collapsed').length).toBeGreaterThan(2)
        // The login check is left out of one check at most before the next has
        // it, and one page is read in its place
        withIt.each.forEach((urls, i) => {
            expect(urls.filter(isThreadRead).length + urls.filter(isLoginCheck).length).toBeLessThanOrEqual(1)
            if (!urls.some(isLoginCheck)) expect(withIt.each[i - 1].some(isLoginCheck)).toBe(true)
        })
    }, 30000)

    it("never read a thread with the person's own login", async () => {
        start()
        add('folded', 2, { folded: true })
        const reads = []
        for (let i = 0; i < 4; i++) {
            await check()
            reads.push(...sent.filter(({ url }) => isThreadRead(url)))
            wait(1)
        }
        expect(reads).toHaveLength(1)
        expect(reads[0].init.credentials).toBe('omit')
    })

    // Each way of asking in turn is the one Reddit answers, so the profile is
    // read that way. A tab's content script answers, or none is there yet to
    // get the request (a page still loading), so a script is injected to send it.
    it.each(['chrome', 'firefox'])('ask for a thread the way the profile was just read, through a tab too, so the first request gets its page, in %s', async build => {
        inBuild(build)
        for (const script of ['answers', 'none']) {
            for (const way of defaultWwwRoutes()) {
                start()
                openTab(script)
                reddit.refuses = other => other !== way
                add('folded', 2, { folded: true })
                await checks(2)
                const read = { script, way, ways: reddit.threadWays, found: Object.keys(kept().found) }
                expect(read).toEqual({ script, way, ways: [way], found: ['t1_folded'] })
            }
        }
    })

    // A tab that was given a request and didn't answer may have sent it, and so
    // may an injected script whose page went away
    it.each(['answers', 'silent', 'gone', 'none', 'none-gone'])('send one request for a thread at most, and no more in all, whatever a tab does with it (its script: %s)', async script => {
        for (const way of defaultWwwRoutes()) {
            for (const threadsRefused of [false, true]) {
                const run = async collapse => {
                    start({ collapse })
                    openTab(script)
                    reddit.refuses = other => other !== way
                    if (threadsRefused) reddit.on['/svc/shreddit/comments/'] = () => res(403, 'blocked')
                    for (let i = 0; i < 3; i++) add(`c${i}`, 2 + i, { parent: `t1_p${i}` })
                    return checks(7)
                }
                const without = await run('off')
                const withIt = await run('on')
                // Without a script there's nothing to send the third
                expect(threadReads(withIt).length).toBeGreaterThan(1)
                expect(withIt.every(urls => threadReads([urls]).length <= 1)).toBe(true)
                expect(withIt.filter((urls, i) => urls.length > without[i].length)).toEqual([])
            }
        }
    }, 30000)

    // With checks 5 minutes apart a find is told in the check that makes it,
    // so that one waits 5 seconds for the page
    it.each([1, 5])('tell of a removal while the thread page still loads, with checks %i minutes apart', async interval => {
        start({ interval })
        add('gone', 50)
        add('folded', 2, { folded: true })
        await checks(1, interval)
        removeForGood('gone')
        let load
        // The thread's page, not the removed comment's own
        reddit.on['abc123?sort=new'] = () =>
            new Promise(resolve => {
                load = () => resolve(res(200, threadAt('')))
            })
        await checkForChanges()
        await vi.waitFor(() => expect(told()).toHaveLength(1), { timeout: interval < 5 ? 2000 : 9000, interval: 5 })
        expect(told()[0]).toEqual({ message: 'Your comment in r/test was removed.', itemIds: ['t1_gone'] })
        expect(listOf('removed')).toEqual(['t1_gone'])
        expect(isCycleInFlight()).toBe(true)
        load()
        await vi.waitFor(() => expect(isCycleInFlight()).toBe(false), { timeout: 9000, interval: 5 })
        wait(interval)
        await checks(1)
        expect(told()[1]).toEqual({
            message: 'Your comment in r/test is collapsed for others.',
            itemIds: ['t1_folded'],
        })
    }, 30000)

    it('tell of a followed item while the thread page still loads', async () => {
        start()
        add('due', 2)
        await checks(1)
        Object.assign(__getSyncStorage(), { other_subscriptions: { t1_followed: { t: 1 } } })
        __getLocalStorage().items_other = { t1_followed: { r: 9 } }
        let load
        reddit.on['abc123?sort=new'] = () =>
            new Promise(resolve => {
                load = () => resolve(res(200, threadAt('')))
            })
        await checkForChanges()
        await vi.waitFor(() => expect(told()).toHaveLength(1), { timeout: 2000, interval: 5 })
        expect(told()[0].itemIds).toEqual(['t1_followed'])
        // The check lasts until the page is in
        expect(isCycleInFlight()).toBe(true)
        load()
        await vi.waitFor(() => expect(isCycleInFlight()).toBe(false), { timeout: 2000, interval: 5 })
        expect(kept().reads.t1_due.r).toBe('open')
        expect(kept().next).toBeGreaterThan(Date.now())
    })

    it("don't take an answer they didn't ask for as one", async () => {
        start()
        add('due', 2)
        await checks(1)
        const { t } = __getLocalStorage().reddit_login_seen
        const [urls] = await checks(1)
        expect(urls.some(isLoginCheck)).toBe(false)
        expect(__getLocalStorage().reddit_login_seen.t).toBe(t)
    })
})

describe('a new comment collapsed for others', () => {
    it('is found and told of within a few checks, once', async () => {
        start()
        await checks(1)
        add('folded', 0, { folded: true })
        await checks(10)
        expect(listOf('collapsed')).toEqual(['t1_folded'])
        expect(told()).toEqual([{ message: 'Your comment in r/test is collapsed for others.', itemIds: ['t1_folded'] }])
        const [change] = __getSyncStorage()[keys.changes]
        expect(change).toMatchObject({ i: 't1_folded', g: 7 })
        expect(kept().found).toEqual({})
    })

    // reveddit.com says how long ago it was checked (bridge.ts reveddit_collapsed_utc)
    it('is kept with when it was found, not when it was told of', async () => {
        start()
        await checks(1)
        add('folded', 0, { folded: true })
        let found
        for (let i = 0; i < 5 && !found; i++) {
            await checks(1)
            found = kept().found.t1_folded
        }
        for (let i = 0; i < 9 && !told().length; i++) await checks(1)
        expect(Date.now() - found).toBeGreaterThan(60 * 1000)
        expect(__getSyncStorage()[keys.changes]).toMatchObject([{ i: 't1_folded', g: 7, o: Math.floor(found / 1000) }])
    })

    it('is read once it has been up a minute', async () => {
        start()
        await checks(1)
        add('new', 0)
        const each = await checks(8, 0.25)
        expect(each.map(urls => urls.some(isThreadRead)).indexOf(true)).toBe(4)
    })

    it('is read along with others on its page', async () => {
        start()
        add('one', 2, { folded: true })
        add('two', 3, { folded: true })
        expect(threadReads(await checks(8))).toHaveLength(1)
        expect(told()).toEqual([
            { message: '2 of your comments in r/test are collapsed for others.', itemIds: ['t1_one', 't1_two'] },
        ])
    })

    it("is read on the page opened at the comment it replies to, not at itself, or on its thread's", async () => {
        start()
        add('reply', 2, { parent: 't1_theirs' })
        add('top', 3)
        const each = await checks(5)
        const base = 'https://www.reddit.com/svc/shreddit/comments/r/test/abc123'
        expect(threadReads(each)).toEqual([
            `${base}/theirs?sort=new&render-mode=partial`,
            `${base}?sort=new&render-mode=partial`,
        ])
    })

    it('is told with the removal found at the same time, in one notification', async () => {
        start()
        add('gone', 50)
        add('folded', 2, { folded: true })
        await checks(1)
        change('gone', { removed: true })
        await checks(8)
        expect(told()).toEqual([
            {
                message: 'Your comment in r/test was removed. Your comment in r/test is collapsed for others.',
                itemIds: ['t1_gone', 't1_folded'],
            },
        ])
    })

    it.each([1, 2, 3, 4])('waits 5 minutes at most for removals that never settle, with checks %i minutes apart', async interval => {
        start({ interval })
        add('even', 50)
        add('odd', 51)
        add('folded', 2, { folded: true })
        await checks(1, interval)
        // One of them is seen removed in each check, but never twice in a row,
        // so neither is recorded
        const waited = []
        for (let i = 0; i < 12; i++) {
            change('even', { removed: i % 2 === 0 })
            change('odd', { removed: i % 2 === 1 })
            await check()
            if (told().length) waited.push(i * interval)
            wait(interval)
        }
        // Found in the first of these, and told in the last one within 5 minutes
        expect(told()).toEqual([{ message: 'Your comment in r/test is collapsed for others.', itemIds: ['t1_folded'] }])
        expect(waited[0]).toBe(5 - (5 % interval))
    })

    it('is told along with others still to be read, 5 minutes at most after the first is found', async () => {
        start()
        for (let i = 0; i < 5; i++) add(`c${i}`, 2 + i, { folded: true, parent: `t1_p${i}` })
        await checks(14)
        // A page is read every other check: three are found by then
        expect(told().map(({ itemIds }) => itemIds)).toEqual([
            ['t1_c0', 't1_c1', 't1_c2'],
            ['t1_c3', 't1_c4'],
        ])
    })

    it('is told in the check that finds it when checks are 5 minutes or more apart', async () => {
        start({ interval: 5 })
        add('folded', 2, { folded: true })
        await checks(1, 5)
        expect(told()).toEqual([])
        await checks(1, 5)
        expect(told()).toHaveLength(1)
    })

    it('is told at once with other news that comes while others are still to be read', async () => {
        start()
        add('gone', 50)
        for (let i = 0; i < 3; i++) add(`c${i}`, 2 + i, { folded: true, parent: `t1_p${i}` })
        await checks(2)
        removeForGood('gone')
        await checks(1)
        expect(told()).toEqual([
            {
                message: 'Your comment in r/test was removed. Your comment in r/test is collapsed for others.',
                itemIds: ['t1_gone', 't1_c0'],
            },
        ])
    })

    it("isn't told once it's removed or locked", async () => {
        for (const after of [{ removed: true }, { locked: true }]) {
            start()
            add('folded', 2, { folded: true })
            await checks(2)
            expect(Object.keys(kept().found)).toEqual(['t1_folded'])
            change('folded', after)
            await checks(10)
            expect(told()).toHaveLength(1)
            // Nor once that's lifted, which is news of its own
            change('folded', { removed: false, locked: false })
            await checks(10)
            expect(told()).toHaveLength(2)
            expect(listOf('collapsed')).toEqual([])
            expect(told().every(({ message }) => !message.includes('collapsed'))).toBe(true)
        }
    })

    it("isn't told while its own lock is being confirmed, however long it has waited", async () => {
        start()
        for (let i = 0; i < 5; i++) add(`c${i}`, 2 + i, { folded: !i, parent: `t1_p${i}` })
        // Found in the second, and held while the others are read
        await checks(6)
        expect(Object.keys(kept().found)).toEqual(['t1_c0'])
        change('c0', { locked: true })
        await checks(8)
        expect(listOf('locked')).toEqual(['t1_c0'])
        expect(listOf('collapsed')).toEqual([])
        expect(told()).toEqual([{ message: 'Your comment in r/test was locked.', itemIds: ['t1_c0'] }])
    })

    it("isn't told with other news while it's gone from others' view itself", async () => {
        start()
        add('gone', 50)
        add('folded', 2, { folded: true })
        await checks(2)
        expect(Object.keys(kept().found)).toEqual(['t1_folded'])
        removeForGood('gone')
        change('folded', { removed: true })
        await checks(1)
        expect(told()).toEqual([{ message: 'Your comment in r/test was removed.', itemIds: ['t1_gone'] }])
        await checks(6)
        expect(listOf('removed').sort()).toEqual(['t1_folded', 't1_gone'])
        expect(listOf('collapsed')).toEqual([])
    })

    it('counts on the badge alone where notifications are off, and is never looked for when tracking is', async () => {
        start({ options: { collapse_status: { track: true, notify: false } } })
        add('folded', 2, { folded: true })
        await checks(5)
        expect(told()).toEqual([])
        expect(getUnseenIDs_thing(ME, true, __getSyncStorage())).toEqual(['t1_folded'])

        start({ options: { collapse_status: { track: false, notify: false } } })
        add('folded', 2, { folded: true })
        expect(threadReads(await checks(5))).toEqual([])
        expect(listOf('collapsed')).toEqual([])
    })

    it("leaves out no login check once it isn't tracked any more, with one still to be read", async () => {
        start()
        add('folded', 2, { folded: true })
        await checks(1)
        __getSyncStorage().options.collapse_status = { track: false, notify: false }
        expect((await checks(4)).every(urls => urls.some(isLoginCheck))).toBe(true)
    })

    it('keeps its words for the history page where nothing else is tracked', async () => {
        const OFF = { track: false, notify: false }
        start({ options: { removal_status: OFF, lock_status: OFF } })
        add('folded', 2, { folded: true })
        await checks(5)
        expect((await getLocalStorageItems(ME, true)).t1_folded.t).toBe('words of t1_folded')
    })

    it('goes by the choice for removed content where none is stored', async () => {
        start({ options: { collapse_status: undefined, removal_status: { track: true, notify: false } } })
        add('folded', 2, { folded: true })
        await checks(5)
        expect(listOf('collapsed')).toEqual(['t1_folded'])
        expect(told()).toEqual([])
    })
})

describe('a comment whose parent was removed', () => {
    const THEIRS = 't1_theirs'
    const NOTICE = 'The comment you replied to in r/test was removed, so yours is harder to see.'
    const ONCE = [{ message: NOTICE, itemIds: ['t1_reply'] }]
    // One reply to someone's comment, which is now as given
    const replied = (kind, extra = {}) => {
        add('reply', 2, { parent: THEIRS, ...extra })
        reddit.parents[THEIRS] = kind
    }
    const changesOf = () => __getSyncStorage()[keys.changes].map(({ i, g }) => [i, g])

    it.each([
        ['moderators removed', 'removed'],
        ['Reddit removed', 'reddit'],
    ])('is told of within a few checks, once, over its second read too: one %s', async (_, kind) => {
        start()
        replied(kind)
        expect(threadReads(await checks(8))).toHaveLength(1)
        expect(told()).toEqual(ONCE)
        expect(changesOf()).toEqual([['t1_reply', 8]])
        expect(listOf('orphaned')).toEqual(['t1_reply'])
        expect(listOf('collapsed')).toEqual([])
        expect(getUnseenIDs_thing(ME, true, __getSyncStorage())).toEqual(['t1_reply'])
        // A day after it was posted, for whether it's collapsed by then
        wait(24 * 60)
        expect(threadReads(await checks(8))).toHaveLength(1)
        expect(told()).toEqual(ONCE)
        expect(kept().orphaned).toEqual({})
    })

    // The page can't tell a deletion by its author from anything else unless
    // it says so, and the person's rule is that no one is told of those
    it.each([
        ['is still up', 'live'],
        ['was deleted by its author', 'deleted'],
        ['isn’t on the page', undefined],
    ])('isn’t told of where the parent %s', async (_, kind) => {
        start()
        replied(kind)
        expect(threadReads(await checks(8))).toHaveLength(1)
        expect(told()).toEqual([])
        expect(changesOf()).toEqual([])
    })

    it('is told of when the parent goes after the first read, by the one a day later', async () => {
        start()
        replied('live')
        await checks(5)
        reddit.parents[THEIRS] = 'removed'
        await checks(5)
        expect(told()).toEqual([])
        wait(24 * 60)
        await checks(5)
        expect(told()).toEqual(ONCE)
    })

    it('is told of along with its being collapsed, in one notification', async () => {
        start()
        replied('removed', { folded: true })
        await checks(8)
        expect(told()).toEqual([
            { message: `Your comment in r/test is collapsed for others. ${NOTICE}`, itemIds: ['t1_reply'] },
        ])
        expect(changesOf()).toEqual([
            ['t1_reply', 7],
            ['t1_reply', 8],
        ])
    })

    // Finds wait up to 5 minutes for others still to be read, both kinds as one
    it('goes out with a collapsed comment found before it, 5 minutes at most after that', async () => {
        start()
        add('folded', 2, { folded: true })
        replied('removed', { created: Date.now() / 1000 - 3 * 60 })
        for (let i = 0; i < 9; i++) add(`more${i}`, 4 + i, { parent: `t1_p${i}` })
        let found
        for (let i = 0; i < 20 && !told().length; i++) {
            found ??= kept()?.found.t1_folded
            await checks(1)
        }
        expect(told()).toEqual([
            {
                message: `Your comment in r/test is collapsed for others. ${NOTICE}`,
                itemIds: ['t1_folded', 't1_reply'],
            },
        ])
        expect(Date.now() - found).toBeLessThanOrEqual(6.5 * MINUTE)
    })

    it('is told of once for each parent, however many replies it has', async () => {
        start()
        replied('removed')
        add('reply2', 3, { parent: THEIRS })
        await checks(8)
        expect(told()).toEqual([
            {
                message: 'The comment you replied to in r/test was removed, so yours are harder to see.',
                itemIds: ['t1_reply', 't1_reply2'],
            },
        ])
        start()
        replied('removed')
        add('reply2', 3, { parent: 't1_other' })
        reddit.parents.t1_other = 'removed'
        await checks(8)
        expect(told()).toEqual([
            {
                message: '2 comments you replied to in r/test were removed, so yours are harder to see.',
                itemIds: ['t1_reply', 't1_reply2'],
            },
        ])
    })

    it('is told of once where another reply to it is read later', async () => {
        start()
        replied('live')
        await checks(40)
        add('reply2', 0, { parent: THEIRS })
        await checks(5)
        reddit.parents[THEIRS] = 'removed'
        // Each reply is read again a day after it was posted, so 40 minutes apart
        wait(23 * 60)
        expect(threadReads(await checks(60, 2))).toHaveLength(2)
        expect(told()).toEqual(ONCE)
        expect(changesOf()).toEqual([['t1_reply', 8]])
        expect(kept().orphaned).toEqual({})
    })

    it('isn’t told of again for a reply that comes after the news, and another one is', async () => {
        start()
        replied('removed')
        await checks(8)
        add('reply2', 0, { parent: THEIRS })
        expect(threadReads(await checks(8))).toHaveLength(1)
        expect(told()).toEqual(ONCE)
        add('reply3', 0, { parent: 't1_other' })
        reddit.parents.t1_other = 'removed'
        await checks(8)
        expect(told()).toEqual([...ONCE, { message: NOTICE, itemIds: ['t1_reply3'] }])
    })

    // Read from the profile pages, no comment has its parent's id (own-pages.ts)
    it('is told of though the check that tells it knows no parent, after another was', async () => {
        start()
        replied('removed')
        await checks(8)
        // Found, and waiting for others still to be read
        add('reply2', 2, { parent: 't1_other' })
        reddit.parents.t1_other = 'removed'
        for (const id of ['b1', 'b2', 'b3', 'b4']) add(id, 3, { parent: `t1_of${id}` })
        for (let i = 0; i < 4 && !kept().orphaned.t1_reply2; i++) await checks(1)
        expect(kept().orphaned).toHaveProperty('t1_reply2')
        expect(told()).toEqual(ONCE)
        for (const one of reddit.comments) one.parent = undefined
        await checks(8)
        expect(told()).toEqual([...ONCE, { message: NOTICE, itemIds: ['t1_reply2'] }])
    })

    // The synced lists reach it, and of those the ones of what was told may be cut
    it.each([[false], [true]])('isn’t told of by another computer too, those lists cut: %s', async cut => {
        start()
        replied('removed')
        await checks(8)
        expect(told()).toEqual(ONCE)
        const local = __getLocalStorage()
        const { last_logged_in_user, news_cache } = local
        for (const key of Object.keys(local)) delete local[key]
        Object.assign(local, { last_logged_in_user, news_cache })
        if (cut) __getSyncStorage()[keys.orphaned] = {}
        add('reply2', 0, { parent: THEIRS })
        expect(threadReads(await checks(8)).length).toBeGreaterThan(0)
        expect(told()).toEqual([])
        expect(changesOf()).toEqual([['t1_reply', 8]])
    })

    // Both are still up, and History shows the words as they are
    it.each([
        ['whose parent was removed', () => replied('removed')],
        ['collapsed for others', () => add('reply', 2, { folded: true })],
        ['locked', () => add('reply', 2, { locked: true })],
    ])('one %s goes on having its author’s edits followed, till it’s removed', async (_, happens) => {
        const words = () => __getLocalStorage()[`items_u_${ME}`].t1_reply.t
        start()
        happens()
        await checks(8)
        expect(changesOf()).toHaveLength(1)
        change('reply', { body: 'edited' })
        await checks(1)
        expect(words()).toBe('edited')
        removeForGood('reply')
        await checks(1)
        expect(changesOf().map(([, type]) => type)).toContain(1)
        change('reply', { body: 'edited once more' })
        await checks(1)
        expect(words()).toBe('edited')
    })

    // The list of what was told is one of the first to go when sync storage is full
    it('is told of once though the list of those told is lost before its second read', async () => {
        start()
        replied('removed')
        await checks(8)
        expect(told()).toEqual(ONCE)
        __getSyncStorage()[keys.orphaned] = {}
        wait(24 * 60)
        expect(threadReads(await checks(8))).toHaveLength(1)
        expect(told()).toEqual(ONCE)
        expect(changesOf()).toEqual([['t1_reply', 8]])
    })

    // Its removal is told of itself
    it('isn’t told of where the parent is the person’s own', async () => {
        start()
        add('mine', 60)
        await checks(1)
        replied('live', { parent: 't1_mine' })
        reddit.parents.t1_mine = 'removed'
        removeForGood('mine')
        await checks(8)
        expect(told()).toEqual([{ message: 'Your comment in r/test was removed.', itemIds: ['t1_mine'] }])
        expect(listOf('orphaned')).toEqual([])
    })

    it.each([
        ['removed', { removed: true }],
        ['locked', { locked: true }],
    ])('isn’t told of once the reply is %s itself', async (type, extra) => {
        start()
        replied('removed')
        // Found, and to be told by the next check
        for (let i = 0; i < 5 && !kept()?.orphaned.t1_reply; i++) await checks(1)
        expect(kept().orphaned).toHaveProperty('t1_reply')
        expect(told()).toEqual([])
        change('reply', extra)
        await checks(12)
        expect(told()).toEqual([{ message: `Your comment in r/test was ${type}.`, itemIds: ['t1_reply'] }])
        expect(kept().orphaned).toEqual({})
    })

    it('goes by the choice for collapsed comments', async () => {
        start({ options: { collapse_status: { track: true, notify: false } } })
        replied('removed')
        await checks(5)
        expect(told()).toEqual([])
        expect(getUnseenIDs_thing(ME, true, __getSyncStorage())).toEqual(['t1_reply'])

        start({ options: { collapse_status: { track: false, notify: false } } })
        replied('removed')
        expect(threadReads(await checks(5))).toEqual([])
        expect(listOf('orphaned')).toEqual([])
    })

    it('isn’t told of while the news feed switches the check off', async () => {
        start()
        replied('removed')
        await checks(1)
        __getLocalStorage().news_cache.feed.options.mechanisms.collapseCheck = 'off'
        await checks(8)
        expect(told()).toEqual([])
        expect(listOf('orphaned')).toEqual([])
    })

    // What 0.0.6.7 and earlier kept has no word of parents
    it('is found by a check that goes on from an earlier version', async () => {
        start()
        add('old', 3)
        await checks(3)
        delete kept().orphaned
        replied('removed')
        await checks(8)
        expect(told()).toEqual(ONCE)
    })
})

describe('a comment that only looks collapsed', () => {
    it.each([
        ['at a low score', { score: -5 }, 0],
        ['pinned by a moderator', { pinned: true }, 0],
        ["marked as a moderator's", { distinguished: 'moderator' }, 0],
        ['locked', { locked: true }, 0],
        ['in an NSFW community', { nsfw: true }, 0],
        // Folded for its score by the time its page is read
        ['older than two days', {}, 0, 60 * 49],
    ])("isn't asked about %s", async (_, extra, reads, age = 2) => {
        // Where locks are tracked, one is told of instead
        start({ options: { lock_status: { track: false, notify: false } } })
        add('folded', age, { folded: true, ...extra })
        expect(threadReads(await checks(6))).toHaveLength(reads)
        expect(told().filter(({ message }) => message.includes('collapsed'))).toEqual([])
    })

    it('waits for its score where its community hides them, past its first minutes', async () => {
        start()
        add('early', 2, { folded: true, hidden: true })
        await checks(5)
        expect(listOf('collapsed')).toEqual(['t1_early'])

        start()
        add('low', 30, { folded: true, hidden: true, score: -8 })
        add('ordinary', 31, { folded: true, hidden: true, parent: 't1_theirs' })
        expect(threadReads(await checks(6))).toEqual([])
        change('low', { hidden: false })
        change('ordinary', { hidden: false })
        expect(threadReads(await checks(6))).toHaveLength(1)
        expect(listOf('collapsed')).toEqual(['t1_ordinary'])
    })
})

describe('a comment found open', () => {
    it('is read once more a day later, and no more', async () => {
        start()
        add('open', 2)
        add('later', 2)
        expect(threadReads(await checks(6))).toHaveLength(1)
        wait(60 * 23)
        expect(threadReads(await checks(3))).toEqual([])
        change('later', { folded: true })
        wait(60)
        expect(threadReads(await checks(6))).toHaveLength(1)
        expect(listOf('collapsed')).toEqual(['t1_later'])
        expect(threadReads(await checks(6))).toEqual([])
    })

    it("is asked about once more when its page didn't have it", async () => {
        start()
        add('buried', 2, { offPage: true, folded: true })
        expect(threadReads(await checks(9))).toHaveLength(1)
        expect(threadReads(await checks(20))).toHaveLength(1)
        expect(threadReads(await checks(20))).toEqual([])
        expect(told()).toEqual([])
    })

    it('is asked about again only after those never read', async () => {
        start()
        add('buried', 2, { offPage: true, parent: 't1_p1' })
        // Older, and not to be read until its score shows
        add('waiting', 30, { hidden: true, parent: 't1_p2' })
        expect(threadReads(await checks(3))).toHaveLength(1)
        wait(10)
        change('waiting', { hidden: false })
        const reads = threadReads(await checks(5))
        expect(reads.map(url => url.match(/abc123\/(\w+)/)[1])).toEqual(['p2', 'p1'])
    })

    // One whose page keeps failing is the newest, and is due at every turn
    it.each([5, 10, 15])("is read again a day later while another's page keeps failing, with checks %i minutes apart", async interval => {
        start({ interval })
        add('open', 2, { parent: 't1_p1' })
        await checks(3, interval)
        expect(kept().reads.t1_open.r).toBe('open')
        wait(60 * 24)
        add('failing', 5, { parent: 't1_p2' })
        reddit.on['/p2?'] = () => res(403, 'blocked')
        const reads = threadReads(await checks(6, interval))
        expect(reads.map(url => url.match(/abc123\/(\w+)/)[1]).slice(0, 2)).toEqual(['p2', 'p1'])
    })

    it("is forgotten once it's gone from the listing", async () => {
        start()
        add('open', 2)
        await checks(4)
        expect(Object.keys(kept().reads)).toEqual(['t1_open'])
        reddit.comments = reddit.comments.filter(c => c.id !== 't1_open')
        await checks(1)
        expect(kept().reads).toEqual({})
    })
})

// What Reddit answers when it won't give a page, whatever page it is
const CAPTCHA = '<html><head><title>Reddit - Prove your humanity</title></head><body></body></html>'
const CHALLENGE =
    `<script>const solution = await(async e=>e+e)("ab");</script>` +
    `<form hidden method="GET"><input type="hidden" name="js_challenge" value="1"/>` +
    `<input type="hidden" name="jsc_token" value="tok1"/></form>`
const noAnswer = () => {
    throw new TypeError('Failed to fetch')
}

describe('a refusal', () => {
    // ways: how many the first three requests are sent in. A server error says
    // nothing of the way.
    it.each([
        ['a 403', () => res(403, 'blocked'), 3],
        ['a captcha', () => res(200, CAPTCHA), 3],
        ['a challenge', () => res(200, CHALLENGE), 3],
        ['no answer', noAnswer, 3],
        ['a server error', () => res(503, ''), 1],
    ])('says nothing of the comment, which is asked about until Reddit answers: %s', async (_, reply, ways) => {
        for (const secondAccount of [false, true]) {
            start({ secondAccount })
            add('folded', 2, { folded: true })
            reddit.on['/svc/shreddit/comments/'] = reply
            // Once every ten minutes
            const each = await checks(35)
            expect(each.flatMap((urls, i) => (urls.some(isThreadRead) ? [i] : []))).toEqual([1, 11, 21, 31])
            if (!secondAccount) expect(new Set(reddit.threadWays.slice(0, 3)).size).toBe(ways)
            delete reddit.on['/svc/shreddit/comments/']
            expect(threadReads(await checks(12))).toHaveLength(1)
            expect(listOf('collapsed')).toEqual(['t1_folded'])
        }
    }, 20000)

    // Another thread's page loaded before this one was first asked about
    it('says nothing of the comment after other pages loaded, which is asked about until Reddit answers', async () => {
        start()
        add('open', 2, { parent: 't1_p1' })
        expect(threadReads(await checks(3))).toHaveLength(1)
        add('folded', 2, { parent: 't1_p2', folded: true })
        reddit.on['/svc/shreddit/comments/'] = () => res(403, 'blocked')
        expect(threadReads(await checks(35))).toHaveLength(4)
        delete reddit.on['/svc/shreddit/comments/']
        expect(threadReads(await checks(12))).toHaveLength(1)
        expect(listOf('collapsed')).toEqual(['t1_folded'])
    })

    // Its first page didn't have it yet, a thread lagging behind its newest
    // comment, and another thread's page loaded since
    it.each([
        ['a captcha', () => res(200, CAPTCHA)],
        ['a 403', () => res(403, 'blocked')],
        ['no answer', noAnswer],
    ])("after a page that didn't have it, and others' pages, doesn't end the tries for it: %s", async (_, reply) => {
        for (const secondAccount of [false, true]) {
            start({ secondAccount })
            add('lagging', 2, { parent: 't1_p1', folded: true, offPage: true })
            await checks(3)
            add('other', 2, { parent: 't1_p2' })
            await checks(3)
            change('lagging', { offPage: false })
            let left = 1
            reddit.on['/svc/shreddit/comments/'] = url => (left-- > 0 ? reply() : answer(url))
            await checks(30)
            expect(listOf('collapsed')).toEqual(['t1_lagging'])
        }
    })

    // Refused once after another thread's page loaded, before its own said it
    // was open
    it('counts none from before its page said it was open against the read a day later', async () => {
        start()
        add('open', 2, { parent: 't1_p1' })
        add('other', 3, { parent: 't1_p2' })
        reddit.on['/p1?'] = () => res(403, 'blocked')
        await checks(15)
        expect(kept().reads.t1_open.refusals).toBe(1)
        delete reddit.on['/p1?']
        await checks(15)
        expect(kept().reads.t1_open.r).toBe('open')
        wait(60 * 24)
        add('later', 2, { parent: 't1_p3' })
        change('open', { folded: true })
        let left = 1
        reddit.on['/p1?'] = url => (left-- > 0 ? res(403, 'blocked') : answer(url))
        await checks(30)
        expect(listOf('collapsed')).toEqual(['t1_open'])
    })

    // A thread's page loaded while the clock ran ahead, put right since
    it('says nothing of the comment after a clock that was ahead is put right', async () => {
        start()
        add('other', 2, { parent: 't1_p2' })
        await checks(3)
        kept().loaded = Date.now() + 2 * DAY
        add('folded', 2, { parent: 't1_p1', folded: true })
        reddit.on['/svc/shreddit/comments/'] = () => res(403, 'blocked')
        expect(threadReads(await checks(35))).toHaveLength(4)
        delete reddit.on['/svc/shreddit/comments/']
        expect(threadReads(await checks(12))).toHaveLength(1)
        expect(listOf('collapsed')).toEqual(['t1_folded'])
    })

    it('costs no more than five requests, then one every six hours, for as long as it lasts', async () => {
        start({ interval: 10 })
        for (let i = 0; i < 8; i++) add(`c${i}`, 2 + i, { parent: `t1_p${i}` })
        reddit.on['/svc/shreddit/comments/'] = () => res(403, 'blocked')
        // Two days: until they're too old to ask about
        const each = await checks(6 * 49, 10)
        const reads = each.flatMap((urls, i) => (urls.some(isThreadRead) ? [i] : []))
        expect(reads.slice(0, 5)).toEqual([1, 3, 5, 7, 9])
        expect(reads.slice(5).every((i, n) => i - reads[n + 4] >= 36)).toBe(true)
        expect(reads).toHaveLength(5 + 7)
        expect(each.at(-1).some(isLoginCheck)).toBe(true)
    }, 20000)

    // Reddit refuses threads the way the profile is read, and every other way
    // for the first hour only
    it.each(['chrome', 'firefox'])("is followed, once the six hours are over, by a request another way, a tab's too, in %s", async build => {
        inBuild(build)
        for (const tabLater of [false, true]) {
            start()
            const profileWay = defaultWwwRoutes().find(way => way.startsWith('background:'))
            let firstHour = true
            reddit.on['/svc/shreddit/comments/'] = (url, way) =>
                way === profileWay || firstHour ? res(403, 'blocked') : answer(url)
            add('folded', 2, { folded: true })
            expect(threadReads(await checks(60))).toHaveLength(5)
            firstHour = false
            if (tabLater) openTab('answers')
            wait(60 * 6)
            expect(threadReads(await checks(8))).toHaveLength(1)
            expect(listOf('collapsed')).toEqual(['t1_folded'])
        }
    }, 20000)

    // Reddit answers every page one way alone, and the first thread read that
    // way fails once: a captcha, a challenge or no answer at all, which come
    // and go. The profile's pages were refused the ways before it.
    it.each(['chrome', 'firefox'])("that passes, the way the profile is read, is followed by no read a way Reddit refuses the profile, and that way is asked again within half an hour, in %s", async build => {
        inBuild(build)
        const replies = [() => res(200, CAPTCHA), () => res(200, CHALLENGE), noAnswer]
        let n = 0
        for (const tab of [false, true]) {
            const ways = defaultWwwRoutes().filter(way => tab || way.startsWith('background:'))
            for (const way of ways) {
                start()
                if (tab) openTab('answers')
                reddit.refuses = other => other !== way
                const reply = replies[n++ % replies.length]
                let left = 1
                reddit.on['/svc/shreddit/comments/'] = (url, asked) =>
                    left-- > 0 ? reply() : asked === way ? answer(url) : res(403, 'blocked')
                add('folded', 2, { folded: true })
                let foundAt = null
                for (let i = 0; i < 40 && foundAt === null; i++) {
                    await check()
                    if (kept()?.found?.t1_folded) foundAt = i
                    wait(1)
                }
                const profileRefused = ways.slice(0, ways.indexOf(way))
                const read = {
                    way,
                    tab,
                    first: reddit.threadWays[0],
                    refusedWays: reddit.threadWays.filter(asked => profileRefused.includes(asked)),
                    inTime: foundAt !== null && foundAt <= 31,
                }
                expect(read).toEqual({ way, tab, first: way, refusedWays: [], inTime: true })
            }
        }
    }, 60000)

    // One thread's page fails every time while the others load: a new comment
    // in another thread every two hours, folded
    it.each([
        ['a 403', () => res(403, 'blocked')],
        ['a server error', () => res(503, '')],
        ['no answer', noAnswer],
    ])("of one thread alone, while others load, ends that comment's tries, and holds up the others for a while at most: %s", async (_, reply) => {
        start({ interval: 5 })
        add('failing', 2, { parent: 't1_p0' })
        reddit.on['/p0?'] = reply
        const posted = {}
        const found = {}
        let failingAsked = 0
        for (let i = 0; i < 12 * 24; i++) {
            if (i && i % 24 === 0) {
                add(`folded${i}`, 0, { parent: `t1_p${i}`, folded: true })
                posted[`t1_folded${i}`] = Date.now()
            }
            const urls = await check()
            failingAsked += urls.filter(url => url.includes('/p0?')).length
            for (const id of listOf('collapsed')) found[id] ??= Date.now()
            wait(5)
        }
        expect(Object.keys(found).sort()).toEqual(Object.keys(posted).sort())
        expect(failingAsked).toBeLessThanOrEqual(12)
        // From the sixteenth hour, each is found within a quarter of an hour
        const late = Object.keys(posted).filter(id => posted[id] - startAt >= 16 * 60 * MINUTE)
        expect(late.length).toBeGreaterThan(3)
        for (const id of late) expect(found[id] - posted[id]).toBeLessThanOrEqual(15 * MINUTE)
    }, 60000)

    it("isn't a page that's gone, which is asked for twice and no more", async () => {
        for (const status of [404, 410]) {
            start()
            add('gone', 2, { parent: 't1_p1' })
            add('folded', 60, { parent: 't1_p2', folded: true })
            reddit.on['/p1?'] = () => res(status, '')
            const reads = threadReads(await checks(60))
            expect(reads.map(url => url.match(/abc123\/(\w+)/)[1])).toEqual(['p1', 'p2', 'p1'])
            expect(listOf('collapsed')).toEqual(['t1_folded'])
        }
    })
})

describe('when something is wrong', () => {
    it("asks who's signed in after all when the listing is another account's, in the same check", async () => {
        start()
        add('due', 2)
        await checks(1)
        reddit.login = 'bob'
        const urls = await check()
        // The listing is read once, then Reddit is asked, then bob's pages
        expect(urls.map(url => url.replace(/^https:..www.reddit.com|\?.*$/g, ''))).toEqual([
            '/user/me.json',
            '/api/me.json',
            '/user/bob/comments/',
            '/user/bob/submitted/',
        ])
        expect(__getLocalStorage().last_logged_in_user).toBe('bob')
        expect(__getLocalStorage().error_status).toBeUndefined()
        expect(kept().user).toBe('bob')
    })

    // Only that tells a suspension from a likely shadowban (lookup-status.ts), so one
    // that left it out would say the wrong thing till the next check
    it.each([
        ['suspended the account', true],
        ['says nothing of it', undefined],
    ])("asks who's signed in after all as it's the first to find the profile gone, and Reddit %s", async (_, suspended) => {
        const findsItGone = async collapse => {
            start({ collapse })
            add('folded', 2, { folded: true })
            await checks(1)
            const data = { name: ME, is_suspended: !!suspended, suspension_expiration_utc: null }
            reddit.on['/api/me.json'] = () => json(200, { data })
            reddit.on[`/user/${ME}/`] = () => res(404, 'Not Found')
            return (await checks(1))[0]
        }
        const made = await findsItGone('on')
        expect(made.filter(isLoginCheck)).toHaveLength(1)
        expect(made.filter(isThreadRead)).toEqual([])
        expect(__getLocalStorage().error_status).toBe('profile_publicly_empty')
        const found = () => __getLocalStorage().public_profile_unavailable[ME]
        expect(found().suspended).toBe(suspended)
        // The next leaves out its own instead, as two in a row never do, and none says otherwise
        expect((await checks(3)).map(urls => urls.filter(isLoginCheck).length)).toEqual([0, 1, 0])
        expect(found().suspended).toBe(suspended)
        // It sent no more than one that had no thread to read
        expect(made.length).toBe((await findsItGone('off')).length)
    })

    // Reddit may be a check late in saying so, and the next check left its question out
    it.each([
        ['suspended the account, a check late', true, []],
        ['says nothing of it', false, ['Only you can see your Reddit account. It may be shadowbanned.']],
    ])("leaves a likely shadowban for a check that asked who's signed in to tell, and Reddit %s", async (_, late, messages) => {
        start({ interval: 60 })
        add('folded', 2, { folded: true })
        await checks(1, 60)
        let is_suspended = false
        reddit.on['/api/me.json'] = () => json(200, { data: { name: ME, is_suspended } })
        reddit.on[`/user/${ME}/`] = () => res(404, 'Not Found')
        await checks(1, 60)
        is_suspended = late
        const [unasked] = await checks(1, 60)
        expect(unasked.filter(isLoginCheck)).toEqual([])
        expect(told()).toEqual([])
        await checks(3, 60)
        expect(told().map(({ message }) => message)).toEqual(messages)
        expect(__getLocalStorage().public_profile_unavailable[ME].suspended).toBe(late || undefined)
    })

    // What a second account gets of a suspended one isn't known (viewer-lookup.ts viewerRest)
    it.each([
        ['JSON', 'off'],
        ['pages', 'on'],
    ])("asks it too as a second account's %s first find it gone, and says nothing yet of a suspended one", async (_, pages) => {
        const findsItGone = async is_suspended => {
            start({ secondAccount: true })
            add('folded', 2, { folded: true })
            await checks(1)
            __getLocalStorage().dev_viewer_pages = pages
            const asSecond =
                '<shreddit-app routeName="profile_comments" user-logged-in="true" logged-in-user-id="t2_second1">' +
                '<shreddit-app-attrs logged-in-username="second"></shreddit-app-attrs>' +
                '<shreddit-feed><div id="empty-feed-content">nothing yet</div></shreddit-feed></shreddit-app>'
            reddit.on['/api/me.json'] = () => json(200, { data: { name: ME, is_suspended } })
            reddit.on[`/user/${ME}/`] = () => json(404, { message: 'Not Found', error: 404 })
            reddit.on['/user/reddit/comments/'] = () => res(200, `<html><body>${asSecond}</body></html>`)
            const [made] = await checks(1)
            expect(made.filter(isLoginCheck)).toHaveLength(1)
            expect(made.filter(isThreadRead)).toEqual([])
            return __getLocalStorage().public_profile_unavailable?.[ME]
        }
        expect(await findsItGone(false)).toBeTruthy()
        expect(await findsItGone(true)).toBeUndefined()
    })

    it("asks who's signed in at every check while Reddit doesn't say", async () => {
        start()
        for (let i = 0; i < 4; i++) add(`c${i}`, 2 + i, { parent: `t1_p${i}` })
        await checks(1)
        reddit.on['/api/me.json'] = () => res(500, '')
        const each = await checks(6)
        // The first goes by the answer before it
        expect(each.map(urls => urls.some(isLoginCheck))).toEqual([false, true, true, true, true, true])
        expect(threadReads(each)).toHaveLength(1)
    })

    it("asks who's signed in at every check while the browser refuses to keep what the last one did", async () => {
        start()
        for (let i = 0; i < 4; i++) add(`c${i}`, 2 + i, { parent: `t1_p${i}` })
        await checks(1)
        const { set } = browserMock.storage.local
        browserMock.storage.local.set = items =>
            COLLAPSE_CHECKS_KEY in items ? Promise.reject(new Error('QUOTA_BYTES quota exceeded')) : set(items)
        try {
            const each = await checks(6)
            expect(each.every(urls => urls.some(isLoginCheck))).toBe(true)
            expect(threadReads(each)).toEqual([])
        } finally {
            browserMock.storage.local.set = set
        }
    })

    it('holds up no later check with a page whose answer the browser never kept', async () => {
        start()
        add('due', 2)
        await checks(1)
        const { set } = browserMock.storage.local
        let keep
        browserMock.storage.local.set = items =>
            items[COLLAPSE_CHECKS_KEY]?.reads.t1_due ? new Promise(resolve => (keep = resolve)) : set(items)
        try {
            await checkForChanges()
            await vi.waitFor(() => expect(keep).toBeTruthy(), { timeout: 2000, interval: 5 })
            // That check is taken for stalled by now, and the next has no login
            // to read a page with, so none takes the place of the old one
            wait(4)
            fill([])
            await check()
        } finally {
            browserMock.storage.local.set = set
            keep?.()
        }
    }, 20000)

    it('asks after all when the listing is empty', async () => {
        start()
        add('due', 2)
        await checks(1)
        reddit.comments = []
        const urls = await check()
        expect(urls.filter(isLoginCheck)).toHaveLength(1)
        expect(urls.filter(url => url.includes('/user/me.json'))).toHaveLength(1)
        expect(threadReads([urls])).toEqual([])
    })

    it('reads nothing under the last name while the browser has no login cookie', async () => {
        start()
        add('due', 2)
        await checks(1)
        fill([])
        // With no login there's nothing to ask Reddit with, and nothing to read
        expect(await checks(3)).toEqual([[], [], []])
        expect(__getLocalStorage().error_status).toBe('needs_user')
    })

    it("rests 6 hours after five pages in a row that weren't the one asked for, one request each", async () => {
        start()
        reddit.on['/svc/shreddit/comments/'] = () => res(403, 'blocked')
        for (let i = 0; i < 12; i++) add(`c${i}`, 2 + i, { parent: `t1_p${i}` })
        const each = await checks(30)
        expect(each.every(urls => urls.filter(isThreadRead).length <= 1)).toBe(true)
        expect(threadReads(each)).toHaveLength(5)
        delete reddit.on['/svc/shreddit/comments/']
        wait(60 * 5)
        expect(threadReads(await checks(4))).toEqual([])
        wait(60)
        expect(threadReads(await checks(4)).length).toBeGreaterThan(0)
    })

    it('leaves threads alone for an hour after a 429, and nothing else: the checks go on', async () => {
        start()
        add('gone', 50)
        add('folded', 2, { folded: true })
        await checks(1)
        reddit.on['/svc/shreddit/comments/'] = () => res(429, '')
        expect(threadReads(await checks(1))).toHaveLength(1)
        delete reddit.on['/svc/shreddit/comments/']
        removeForGood('gone')
        await checks(1)
        expect(told()).toEqual([{ message: 'Your comment in r/test was removed.', itemIds: ['t1_gone'] }])
        expect(threadReads(await checks(56))).toEqual([])
        await checks(8)
        expect(listOf('collapsed')).toEqual(['t1_folded'])
    })

    it('reads no thread in a check that has met a 429 already', async () => {
        start()
        add('gone', 50)
        add('folded', 2, { folded: true })
        await checks(1)
        change('gone', { removed: true })
        // The missing comment's own page
        reddit.on['gone'] = () => res(429, '')
        const urls = await check()
        expect(urls.some(isLoginCheck)).toBe(false)
        expect(urls.at(-1)).toContain('gone')
    })

    it('reads on once a clock that was ahead when the rest began is put right', async () => {
        start()
        add('folded', 2, { folded: true })
        await checks(1)
        kept().restsUntil = Date.now() + 365 * DAY
        expect(threadReads(await checks(1))).toHaveLength(1)
    })

    it("leaves threads alone for an hour or more after monitoring's own 429", async () => {
        start()
        add('folded', 2, { folded: true })
        reddit.on[`/user/${ME}/comments/`] = () => res(429, '')
        await checks(1)
        delete reddit.on[`/user/${ME}/comments/`]
        wait(3)
        expect(threadReads(await checks(50))).toEqual([])
        wait(8)
        await checks(6)
        expect(listOf('collapsed')).toEqual(['t1_folded'])
    })

    it('reads nothing and tells nothing while the news feed switches it off', async () => {
        start()
        add('folded', 2, { folded: true })
        await checks(2)
        expect(told()).toEqual([])
        __getLocalStorage().news_cache.feed.options.mechanisms.collapseCheck = 'off'
        add('another', 2, { folded: true, parent: 't1_theirs' })
        const each = await checks(6)
        expect(threadReads(each)).toEqual([])
        expect(told()).toEqual([])
        expect(listOf('collapsed')).toEqual([])
    })
})

describe('with a second account connected', () => {
    it('that account reads the thread, in the same number of requests', async () => {
        const run = async collapse => {
            start({ collapse, secondAccount: true })
            add('folded', 2, { folded: true })
            return checks(5)
        }
        const without = await run('off')
        const withIt = await run('on')
        expect(withIt.map(urls => urls.length)).toEqual(without.map(urls => urls.length))
        const reads = threadReads(withIt)
        expect(reads).toHaveLength(1)
        expect(reads[0]).toContain(TOKEN)
        expect(told()).toEqual([{ message: 'Your comment in r/test is collapsed for others.', itemIds: ['t1_folded'] }])
    })

    it('sends one request even when that page is refused, and the next one in another way', async () => {
        start({ secondAccount: true })
        add('folded', 2, { folded: true })
        add('other', 3, { parent: 't1_theirs' })
        reddit.on['/svc/shreddit/comments/'] = () => res(403, 'blocked by network security', 'text/html')
        const modes = []
        for (let i = 0; i < 5; i++) {
            await check()
            modes.push(...sent.filter(({ url }) => isThreadRead(url)).map(({ init }) => init.cache))
            wait(1)
        }
        expect(modes).toHaveLength(2)
        expect(modes[0]).not.toBe(modes[1])
    })
})
