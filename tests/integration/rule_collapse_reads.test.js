// Finding the person's own comments collapsed for others (collapse-check.ts)
// costs nothing the checks had before it: no check sends more requests to
// Reddit than the same check without it, two checks in a row never both leave
// out the login check, no thread is read with the person's own login, and
// removals and locks are found in the same check as without it, and told
// without waiting for a thread's page. A collapse is told once, with the
// check's other news where there is some, and never for a low score or a
// comment that's removed or locked.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage, __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { cookie, cookiesApi, fill } from '../mocks/cookies.js'
import { json, res } from '../mocks/responses.js'
import { getDiagEntries } from '../mocks/diag-entries.js'
import { openOthers, threadComment, threadPage } from '../mocks/collapse.js'
import { commentsPage, emptyStatePage, thingIdEl } from '../mocks/public-profile.js'
import { clearDiagLog } from '../../src/src/diaglog'
import { _resetLoggedInFetchState } from '../../src/src/logged-in-fetch'
import { checkForChanges, isCycleInFlight } from '../../src/src/monitoring'
import { COLLAPSE_CHECKS_KEY } from '../../src/src/collapse-check'
import { getLocalStorageItems, getObjectNamesForThing, getUnseenIDs_thing } from '../../src/src/storage'
import { VIEWER_IDENTITY_KEY, VIEWER_KEY } from '../../src/src/viewer'

const ME = 'alice'
const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE
const ON = { track: true, notify: true }
// Each start is a week after the one before: monitoring keeps when the last
// check ended for as long as the module lives
let startAt = Date.UTC(2026, 11, 16, 12)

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
            body: `words of ${c.id}`,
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
    return threadPage(
        openOthers() +
            shown.map(c => threadComment(c.id, ME, { score: c.hidden ? 1 : c.score, folded: c.folded })).join(''),
        { post: post.id, at },
    )
}
const answer = url => {
    if (url.includes('/api/me.json')) {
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
const isLoginCheck = url => url.includes('/api/me.json')

// --- The checks ---
const keys = getObjectNamesForThing(ME, true)
const TOKEN = 'ab'.repeat(16)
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
    reddit = { login: ME, comments: [], on: {} }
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
const notice = (count, types) => `${count} new [${types}] actions, click to view`
const listOf = type => Object.keys(__getSyncStorage()[keys[type]] || {})
const threadReads = each => each.flat().filter(isThreadRead)
const kept = () => __getLocalStorage()[COLLAPSE_CHECKS_KEY]
// Removed, and seen so often enough already that the next check tells of it
const removeForGood = id => {
    change(id, { removed: true })
    __getLocalStorage()[`items_u_${ME}`][`t1_${id}`].r = 9
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    browserMock.cookies = cookiesApi
    fill([cookie('reddit_session', 'token'), cookie('token_v2', 'token')])
    vi.stubGlobal('fetch', async (url, init) => {
        url = String(url)
        sent.push({ url, init })
        for (const [part, reply] of Object.entries(reddit.on)) if (url.includes(part)) return reply(url)
        return answer(url)
    })
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    delete browserMock.cookies
})

// Two hours of a busy account: comments come and go, some folded, removed or
// locked, some pages refused, and the same each time it's run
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
        vi.stubGlobal('__BUILT_FOR__', build)
        // Firefox's name for the toolbar button
        vi.stubGlobal('chrome', { ...chrome, browserAction: chrome.action })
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

    // A tab that doesn't answer is asked again by an injected fetch, so one
    // read there could be two or three requests
    it('never read a thread through an open Reddit tab, even with every other way refused', async () => {
        start()
        for (let i = 0; i < 5; i++) add(`c${i}`, 2 + i, { parent: `t1_p${i}` })
        reddit.on['/svc/shreddit/comments/'] = () => res(403, 'blocked')
        const { query, sendMessage } = browserMock.tabs
        const viaTab = []
        browserMock.tabs.query = async () => [{ id: 1, url: 'https://www.reddit.com/' }]
        browserMock.tabs.sendMessage = async (_, { url }) => {
            viaTab.push(url)
            return { success: false, status: 403 }
        }
        try {
            expect(threadReads(await checks(12))).toHaveLength(5)
        } finally {
            Object.assign(browserMock.tabs, { query, sendMessage })
        }
        expect(viaTab.filter(url => url && isThreadRead(url))).toEqual([])
    })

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
        expect(told()[0]).toEqual({ message: notice(1, 'mod removed'), itemIds: ['t1_gone'] })
        expect(listOf('removed')).toEqual(['t1_gone'])
        expect(isCycleInFlight()).toBe(true)
        load()
        await vi.waitFor(() => expect(isCycleInFlight()).toBe(false), { timeout: 9000, interval: 5 })
        wait(interval)
        await checks(1)
        expect(told()[1]).toEqual({ message: notice(1, 'collapsed for others'), itemIds: ['t1_folded'] })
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
        expect(told()).toEqual([{ message: notice(1, 'collapsed for others'), itemIds: ['t1_folded'] }])
        const [change] = __getSyncStorage()[keys.changes]
        expect(change).toMatchObject({ i: 't1_folded', g: 7 })
        expect(kept().found).toEqual({})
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
        expect(told()).toEqual([{ message: notice(2, 'collapsed for others'), itemIds: ['t1_one', 't1_two'] }])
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
            { message: notice(2, 'mod removed, collapsed for others'), itemIds: ['t1_gone', 't1_folded'] },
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
        expect(told()).toEqual([{ message: notice(1, 'collapsed for others'), itemIds: ['t1_folded'] }])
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
            { message: notice(2, 'mod removed, collapsed for others'), itemIds: ['t1_gone', 't1_c0'] },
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
        expect(told()).toEqual([{ message: notice(1, 'locked'), itemIds: ['t1_c0'] }])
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
        expect(told()).toEqual([{ message: notice(1, 'mod removed'), itemIds: ['t1_gone'] }])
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
        expect(told()).toEqual([{ message: notice(1, 'mod removed'), itemIds: ['t1_gone'] }])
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
        expect(told()).toEqual([{ message: notice(1, 'collapsed for others'), itemIds: ['t1_folded'] }])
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
