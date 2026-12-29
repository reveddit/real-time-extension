// What reveddit.com asks the bridge, answered from Reddit's web pages while Reddit
// refuses it as JSON (bridge.ts answerAsked, bridge-pages.ts): when a page stands
// in and when the JSON is tried again, what each kind of page gives, and what the
// site is told where neither has it. The fake Reddit (tests/mocks/reddit-site.js)
// has the same items as JSON and as pages, so an answer from one can be held
// against the other's. Every request goes to it.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage, __getLocalStorage, makeStorageArea } from '../mocks/webextension-polyfill.js'
import { json, res, blockPage, puzzlePage, isAnswer, untilAborted } from '../mocks/responses.js'
import { cookie, fill, find, cookiesApi } from '../mocks/cookies.js'
import { getDiagEntries } from '../mocks/diag-entries.js'
import { closedCommunityPage } from '../mocks/backup-checks.js'
import { ANN, answerOf, BEN, itemsOf, READER, threadPage } from '../mocks/reddit-site.js'
import {
    comment,
    commentTree,
    newThreadPage,
    postElement,
    profileComment,
    profilePage,
    sentOn,
} from '../reddit-markup.js'

vi.mock('../../src/src/monitoring', async importOriginal => ({
    ...(await importOriginal()),
    isCycleInFlight: () => false,
}))

import { _resetBridgeRefusals, handleBridgeFetch } from '../../src/src/bridge'
import { _resetBridgePages } from '../../src/src/bridge-pages'
import { _resetLoggedInFetchState } from '../../src/src/logged-in-fetch'
import { CAPABILITY_REST_KEY, NEWS_CACHE_KEY } from '../../src/src/news'
import { clearDiagLog } from '../../src/src/diaglog'
import { PUBLIC_PROFILE_UNAVAILABLE_KEY } from '../../src/src/lookup-status'
import { getObjectNamesForThing } from '../../src/src/storage'
import { _resetTabLogins } from '../../src/src/tab-login'

const WWW = 'https://www.reddit.com'
const MIN = 60 * 1000
const USER = `${WWW}/user/${ANN.name}`
const OTHER = `${WWW}/user/${BEN.name}`
const THREAD = `${WWW}/comments/abc123.json?limit=200&sort=top&depth=10&threaded=false&showmore=true`
const items = itemsOf(40, 12)
const only = kind => items.filter(item => item.kind === kind)

// --- The fake Reddit ---

const asResponse = ({ status, type, body }) =>
    type.includes('json') ? json(status, JSON.parse(body)) : res(status, body, type)
const missing = isJson =>
    isJson ? json(404, { message: 'Not Found', error: 404 }) : res(404, '<html>Page not found</html>', 'text/html')
// The refusal Reddit gave the JSON of api/info on 2026-10-24
const refusedJson = () => blockPage()
// What one thing's refusal can look like too
const bare = status => () => json(status, { message: status === 404 ? 'Not Found' : 'Forbidden', error: status })
const slowly = (ms, answer) => () => new Promise(resolve => setTimeout(() => resolve(answer()), ms))
let reddit
const isJsonUrl = url => new URL(url).pathname.endsWith('.json')
const isPageUrl = url => !isJsonUrl(url)
const asked = filter => globalThis.fetch.mock.calls.map(([url]) => String(url)).filter(filter ?? (() => true))
const paths = filter => asked(filter).map(url => url.replace(WWW, ''))
const forget = () => globalThis.fetch.mockClear()

// One of the site's asks: its answer, with the clock moved on past the pauses
// between requests
const ask = async (url, request = {}, tab) => {
    const answer = handleBridgeFetch({ url, ...request }, tab)
    await vi.advanceTimersByTimeAsync(9500)
    return answer
}
const children = answer => answer.data.data.children.map(({ data }) => data)
const names = answer => children(answer).map(({ name }) => name)
const rests = () => Object.keys(__getLocalStorage()[CAPABILITY_REST_KEY] || {}).sort()
const restOf = name => __getLocalStorage()[CAPABILITY_REST_KEY]?.[name]
const minutesLeft = name => Math.round((restOf(name).until - Date.now()) / MIN)
const log = async () => (await getDiagEntries()).map(entry => JSON.stringify(entry)).join('\n')
// Chrome stops the worker about 30 s after its last ask, and session storage stays
const restartWorker = () => {
    _resetBridgePages()
    _resetBridgeRefusals()
}

// Hours after the last test's, so no pace, budget or refusal carries over
let clock = Date.UTC(2027, 1, 1)
beforeEach(() => {
    vi.useFakeTimers({ now: (clock += 3 * 3600 * 1000) })
    __resetStorage({ options: {} }, { last_logged_in_user: READER.name })
    _resetLoggedInFetchState()
    restartWorker()
    clearDiagLog()
    fill([cookie('reddit_session', 'S')])
    browserMock.cookies = cookiesApi
    // Chrome's, which outlives its worker
    const session = {}
    browserMock.storage.session = makeStorageArea(() => session)
    reddit = { items, json: refusedJson, page: undefined, isOld: false }
    globalThis.fetch = vi.fn(async (url, init) => {
        const own = isJsonUrl(url) ? reddit.json?.(url, init) : reddit.page?.(url, init)
        if (own) return own
        const get = address =>
            answerOf(address, {
                items: reddit.items,
                isOld: reddit.isOld,
                signedIn: init?.credentials === 'include',
            })
        const answer = get(url)
        if (!answer) return missing(isJsonUrl(url))
        if (!answer.location) return asResponse(answer)
        const landed = WWW + answer.location
        return { ...asResponse(get(landed)), redirected: true, url: landed }
    })
})

afterEach(() => {
    delete browserMock.storage.session
})

describe('when Reddit refuses the JSON', () => {
    it('answers from the web page, and says so', async () => {
        const answer = await ask(`${USER}/comments/.json?limit=100&sort=new`)
        expect(answer).toMatchObject({ ok: true, status: 200, view: 'logged_in', from: 'pages' })
        expect(names(answer)).toEqual(
            only('t1')
                .slice(0, 33)
                .map(({ id }) => id),
        )
        expect(paths()).toEqual([
            `/user/${ANN.name}/comments.json?limit=100&sort=new`,
            // The block page is asked again in the other cache mode, as ever
            `/user/${ANN.name}/comments.json?limit=100&sort=new`,
            `/user/${ANN.name}/comments/?sort=new`,
            expect.stringMatching(/^\/svc\/shreddit\/profiles\/profile_comments-more-posts\/new\//),
        ])
    })

    it('goes straight to the pages for that one thing for 10 minutes, a restart of the worker or not', async () => {
        await ask(`${USER}/comments.json`)
        restartWorker()
        forget()
        expect((await ask(`${USER}/submitted.json`)).from).toBe('pages')
        expect(asked(isJsonUrl)).toEqual([])
        expect(rests()).toEqual([])
        await vi.advanceTimersByTimeAsync(11 * MIN)
        await ask(`${USER}/submitted.json`)
        expect(asked(isJsonUrl)).not.toEqual([])
    })

    it('goes straight to the pages for all of its kind once two things were refused, until its rest ends', async () => {
        await ask(`${USER}/comments.json`)
        restartWorker()
        forget()
        expect((await ask(`${OTHER}/comments.json`)).from).toBe('pages')
        expect(asked(isJsonUrl)).not.toEqual([])
        expect(rests()).toEqual(['bridge_lists'])
        expect(minutesLeft('bridge_lists')).toBe(15)
        forget()
        await ask(`${USER}/comments.json`)
        await ask(`${OTHER}/submitted.json`)
        expect(asked(isJsonUrl)).toEqual([])
        // The rest ends: the JSON is tried again, and one refusal more rests it twice as long
        await vi.advanceTimersByTimeAsync(16 * MIN)
        forget()
        expect((await ask(`${USER}/comments.json`)).from).toBe('pages')
        expect(asked(isJsonUrl)).not.toEqual([])
        expect(restOf('bridge_lists').refusals).toBe(2)
        expect(minutesLeft('bridge_lists')).toBe(30)
    })

    // Reddit has refused a single community's JSON while the others' came (reddit.md)
    it.each([
        ['a bare 403', bare(403)],
        ['a bare 404', bare(404)],
        ['its block page', refusedJson],
    ])('goes on asking for the rest of its kind where %s is about one thing', async (_what, refusal) => {
        const about = data => json(200, { kind: 't5', data: { subreddit_type: 'public', subscribers: 1000, ...data } })
        reddit.json = url => (url.includes('/r/odd_one/') ? refusal() : about({ display_name: 'pics' }))
        for (let visit = 0; visit < 2; visit++) {
            expect(await ask(`${WWW}/r/odd_one/about.json`)).toMatchObject({ ok: true, from: 'pages' })
            const others = await ask(`${WWW}/r/pics/about.json`)
            expect(others).not.toHaveProperty('from')
            expect(others.data.data.subscribers).toBe(1000)
        }
        expect(rests()).toEqual([])
    })

    it('goes back to the JSON as soon as Reddit serves it again', async () => {
        await ask(`${OTHER}/comments.json`)
        await ask(`${USER}/comments.json`)
        expect(rests()).toEqual(['bridge_lists'])
        reddit.json = undefined
        await vi.advanceTimersByTimeAsync(16 * MIN)
        const answer = await ask(`${USER}/comments.json`)
        expect(answer).not.toHaveProperty('from')
        expect(answer.data.data.children[0].data.parent_id).toBe('t3_abc123')
        expect(rests()).toEqual([])
        forget()
        await ask(`${USER}/comments.json`)
        expect(asked(isPageUrl)).toEqual([])
    })

    // Reddit closes one kind at a time: feeds 11-13, api/info 10-24
    it('says nothing of the other kinds of JSON', async () => {
        reddit.json = url => (url.includes('/comments.json') ? refusedJson() : undefined)
        for (const user of [USER, OTHER]) {
            expect((await ask(`${user}/comments.json`)).from).toBe('pages')
            expect(await ask(`${user}/about.json`)).not.toHaveProperty('from')
        }
        expect(rests()).toEqual(['bridge_lists'])
    })

    it.each([
        ['a page in its place', () => res(200, '<html>Welcome to Reddit</html>', 'text/html')],
        ['JSON with nothing in it', () => json(200, {})],
        ['a bare 404', bare(404)],
        ['a bare 403', bare(403)],
    ])('takes %s for a refusal once the page has what was asked for', async (_what, refusal) => {
        reddit.json = refusal
        expect((await ask(`${USER}/comments.json`)).from).toBe('pages')
        expect((await ask(`${OTHER}/comments.json`)).from).toBe('pages')
        expect(rests()).toEqual(['bridge_lists'])
    })

    it('leaves the JSON’s own answer where it gives a reason, or where the page has nothing either', async () => {
        reddit.json = () => json(403, { reason: 'private', message: 'Forbidden', error: 403 })
        expect(await ask(`${WWW}/r/pics/about.json`)).toEqual({
            ok: false,
            status: 403,
            data: { reason: 'private', message: 'Forbidden', error: 403 },
        })
        expect(asked(isPageUrl)).toEqual([])
        // Accounts that hide their posts: their lists are refused, and their pages are empty
        reddit.json = bare(403)
        reddit.items = []
        expect(await ask(`${USER}/comments.json`)).toMatchObject({ ok: false, status: 403 })
        expect(await ask(`${OTHER}/comments.json`)).toMatchObject({ ok: false, status: 403 })
        expect(rests()).toEqual([])
    })

    it('never asks a page for a 429, or while Reddit’s servers fail', async () => {
        reddit.json = () => json(503, {})
        expect(await ask(`${USER}/comments.json`)).toMatchObject({ ok: false, status: 503 })
        reddit.json = () => json(429, {})
        expect(await ask(`${USER}/comments.json`)).toMatchObject({ ok: false, status: 429 })
        expect(asked(isPageUrl)).toEqual([])
    })

    it('has no page for what the site asks by id, for mod logs, or for search', async () => {
        for (const path of [
            '/api/info.json?id=t1_a',
            '/search.json?q=url%3Aa',
            '/r/pics/new.json',
            '/r/u_Ann_B/about.json',
            '/api/user_data_by_account_ids.json?ids=t2_a',
        ]) {
            expect(await ask(WWW + path), path).toMatchObject({ ok: false, status: 403 })
        }
        expect(asked(isPageUrl)).toEqual([])
    })
})

describe('when the pages are refused too', () => {
    it('gives the JSON’s answer, and leaves the pages alone for a while', async () => {
        reddit.page = () => blockPage()
        expect(await ask(`${USER}/comments.json`)).toMatchObject({ ok: false, status: 403 })
        expect(rests()).toEqual(['bridge_pages'])
        expect(minutesLeft('bridge_pages')).toBe(15)
        forget()
        await ask(`${USER}/comments.json`)
        expect(asked(isPageUrl)).toEqual([])
        // They come back by themselves
        reddit.page = undefined
        await vi.advanceTimersByTimeAsync(16 * MIN)
        expect((await ask(`${USER}/comments.json`)).from).toBe('pages')
        expect(rests()).toEqual([])
    })

    it.each([
        ['one it can’t read', () => res(200, '<html>Something new</html>', 'text/html')],
        ['one its servers fail on', () => res(502, 'Bad gateway', 'text/html')],
    ])('doesn’t rest them over %s', async (_what, page) => {
        reddit.page = page
        expect(await ask(`${USER}/comments.json`)).toMatchObject({ ok: false, status: 403 })
        expect(rests()).toEqual([])
    })

    it('says of a 429 what the JSON’s would, and enters the shared backoff', async () => {
        reddit.page = () => res(429, '', 'text/html')
        expect(await ask(`${USER}/comments.json`)).toMatchObject({ ok: false, status: 429 })
        expect(__getLocalStorage().error_status).toBe('rate_limited')
        forget()
        expect(await ask(`${USER}/comments.json`)).toMatchObject({ ok: false, error: 'rate_limited' })
        expect(asked()).toEqual([])
    })
})

describe('the remote option', () => {
    const set = mode => (__getLocalStorage().dev_bridge_pages = mode)
    it('off: the site gets the JSON’s refusal, as before', async () => {
        set('off')
        expect(await ask(`${USER}/comments.json`)).toMatchObject({ ok: false, status: 403 })
        expect(asked(isPageUrl)).toEqual([])
    })
    it('on: the pages come first, and the JSON where they have nothing', async () => {
        set('on')
        reddit.json = undefined
        expect((await ask(`${USER}/comments.json`)).from).toBe('pages')
        expect(asked(isJsonUrl)).toEqual([])
        expect(await ask(`${WWW}/r/pics/new.json`)).toMatchObject({ status: 404 })
        reddit.page = () => res(200, '<html>Something new</html>', 'text/html')
        await vi.advanceTimersByTimeAsync(MIN)
        expect(await ask(`${USER}/comments.json`)).not.toHaveProperty('from')
    })
    it('comes from the extension’s news feed', async () => {
        __getLocalStorage()[NEWS_CACHE_KEY] = { feed: { options: { mechanisms: { bridgePages: 'off' } } } }
        expect(await ask(`${USER}/comments.json`)).toMatchObject({ ok: false, status: 403 })
    })
})

describe('a user’s list', () => {
    const LIST = `${USER}/.json?limit=100&sort=new`
    // The site's "load more", to the end: each answer's items in turn
    const walk = async (first = LIST) => {
        const all = []
        let after = ''
        for (let i = 0; i < 40; i++) {
            const answer = await ask(first + (after && `&after=${after}`))
            all.push(names(answer))
            after = answer.data.data.after
            if (!after) return all
            // Enough time for the next to be asked for, as someone reads
            await vi.advanceTimersByTimeAsync(MIN)
        }
        throw new Error('no end')
    }

    it('has the posts and the comments in the JSON’s own order, to the end', async () => {
        const pages = await walk()
        expect(pages.flat()).toEqual(items.map(({ id }) => id))
        // The first pages have 8 comments and 3 posts, and an ask reads 3 pages at most
        expect(pages[0]).toHaveLength(12)
        expect(pages[1].length).toBeGreaterThanOrEqual(15)
    })

    // The site asks for the account just before, whose page the list starts with
    it('gets one page more where the first is there already', async () => {
        __getLocalStorage().dev_bridge_pages = 'on'
        await ask(`${USER}/about.json`)
        forget()
        const shown = names(await ask(LIST))
        expect(asked()).toHaveLength(3)
        expect(shown.length).toBeGreaterThan(40)
        expect(shown).toEqual(items.slice(0, shown.length).map(({ id }) => id))
    })

    it('says the same of each item as the JSON, apart from what no card shows', async () => {
        const fromPages = children(await ask(LIST))
        reddit.json = undefined
        await vi.advanceTimersByTimeAsync(16 * MIN)
        const answer = await ask(LIST)
        expect(answer).not.toHaveProperty('from')
        const fromJson = children(answer)
        for (const [i, item] of fromPages.entries()) {
            const { parent_id, permalink, ...known } = fromJson[i]
            expect(item).toMatchObject(known)
        }
        expect(fromPages).toHaveLength(12)
    })

    it('goes on after an item of one tab as the JSON does', async () => {
        const comments = only('t1')
        const answer = await ask(`${USER}/comments.json?sort=new&after=${comments[9].id}`)
        expect(names(answer)).toEqual(comments.slice(10, 35).map(({ id }) => id))
        expect(answer.data.data.after).toBe(comments[34].id)
        // The tab isn't read again from its top
        expect(asked(url => url.includes('/comments/?'))).toEqual([])
    })

    it('ends before an item, as the site’s links to one do', async () => {
        const answer = await ask(`${LIST}&limit=1`.replace('limit=100&', '') + `&before=${items[5].id}`)
        expect(names(answer)).toEqual([items[4].id])
        const first = await ask(`${USER}/.json?limit=1&sort=new&before=${items[0].id}`)
        expect(first).toMatchObject({ ok: true, from: 'pages' })
        expect(names(first)).toEqual([])
    })

    it('gives as many as were asked for', async () => {
        expect(names(await ask(`${USER}/submitted.json?limit=2&sort=new`))).toEqual(
            only('t3')
                .slice(0, 2)
                .map(({ id }) => id),
        )
    })

    // The JSON's marker for the overview names one item, and a page starts in one tab
    it('leaves the JSON its own place in both tabs', async () => {
        const answer = await ask(`${LIST}&after=${items[3].id}`)
        expect(answer).toMatchObject({ ok: false, status: 403 })
        expect(asked(isPageUrl)).toEqual([])
    })

    it('never sends the pages’ own place to the JSON', async () => {
        const { after } = (await ask(LIST)).data.data
        expect(after).toMatch(/^both~/)
        __getLocalStorage().dev_bridge_pages = 'off'
        forget()
        expect(await ask(`${LIST}&after=${after}`)).toMatchObject({ ok: false, error: 'no_pages' })
        expect(asked()).toEqual([])
    })

    // No saved page shows whether the card of one pinned from an ordinary community
    // says so
    it.each([
        ['marked', 'stickied '],
        ['unmarked', ''],
    ])('leads with a post pinned to the profile once, whatever its age, its card %s', async (_, mark) => {
        const pinned = only('t3')[9]
        reddit.page = url =>
            url.includes('/submitted/?')
                ? asResponse({
                      status: 200,
                      type: 'text/html',
                      body: answerOf(url, { items }).body.replace(
                          '<shreddit-feed>',
                          `<shreddit-feed><article><shreddit-post id="${pinned.id}" author="${ANN.name}" post-title="Pinned" ` +
                              `permalink="/r/pics/comments/${pinned.id.slice(3)}/a_title/" subreddit-name="pics" ${mark}` +
                              `created-timestamp="2026-11-29T01:00:00.000000+0000"></shreddit-post></article>`,
                      ),
                  })
                : undefined
        const [first, ...rest] = await walk()
        expect(first[0]).toBe(pinned.id)
        // Its own place in time comes round too, as it does in the JSON
        expect([...first.slice(1), ...rest.flat()]).toEqual(items.map(({ id }) => id))
        // And it's said to be pinned to the profile, not in its community
        const marked = children(await ask(LIST)).filter(item => item.pinned)
        expect(marked).toMatchObject([{ name: pinned.id, stickied: true }])
    })

    // Old reddit's page has them all above the rest, in the order they were pinned
    it.each([[[9]], [[2, 9]], [[9, 2]], [[7, 11, 1, 10]], [[11, 9, 3, 8, 0, 5]]])(
        'tells several of them by their place alone, those numbered %j',
        async numbers => {
            const pins = numbers.map(number => only('t3')[number])
            reddit.isOld = true
            reddit.items = [...pins, ...items]
            const list = children(await ask(LIST))
            const inOrder = reddit.items.slice(0, Math.max(20, list.length))
            expect(list.map(({ name }) => name)).toEqual(inOrder.map(({ id }) => id))
            expect(list.map(({ pinned }) => !!pinned)).toEqual(inOrder.map((_, i) => i < pins.length))
        },
    )

    it('takes no post for pinned because one further down is out of its place', async () => {
        const posts = only('t3')
        const [late] = posts.splice(8, 1)
        posts.splice(10, 0, late)
        reddit.isOld = true
        reddit.items = [...only('t1'), ...posts]
        const list = children(await ask(LIST))
        expect(list.filter(({ pinned, stickied }) => pinned || stickied)).toEqual([])
        expect(list.slice(0, 20).map(({ name }) => name)).toEqual(items.slice(0, 20).map(({ id }) => id))
    })

    // Reddit orders these lists by more than a card shows, so comments and posts
    // go in turn, and an ask can end with the comments' page
    it.each(['hot', 'controversial'])(
        'leads with a pinned post in %s too, where the first ask had no time for the posts',
        async sort => {
            const pinned = only('t3')[9]
            reddit.page = url =>
                url.includes('/submitted/?')
                    ? asResponse({
                          status: 200,
                          type: 'text/html',
                          body: answerOf(url, { items: [pinned] }).body.replace('<shreddit-post ', '$&stickied '),
                      })
                    : undefined
            const list = `${USER}/.json?limit=100&sort=${sort}&t=all`
            reddit.json = slowly(6800, bare(403))
            const first = await ask(list)
            expect(names(first)).toEqual([only('t1')[0].id])
            const second = await ask(`${list}&after=${first.data.data.after}`)
            expect(names(second).slice(0, 2)).toEqual([pinned.id, only('t1')[1].id])
            const third = await ask(`${list}&after=${second.data.data.after}`)
            expect(names(third).length).toBeGreaterThan(0)
            expect(names(third)).not.toContain(pinned.id)
        },
    )

    // The JSON leaves its members' own reading of it out of every list. New
    // reddit's cards don't say that a community is private.
    it('leaves out the private communities that the reader has written in', async () => {
        __getLocalStorage()[`own_list_u_${READER.name}`] = {
            id: '',
            items: [
                { name: 't1_mine', created_utc: 1, permalink: '/r/Closed/comments/a/b/c/', subreddit_type: 'private' },
                { name: 't1_mine2', created_utc: 1, permalink: '/r/pics/comments/a/b/d/' },
            ],
        }
        const cards = ['closed', 'pics'].map(subreddit =>
            profileComment(`t1_${subreddit}`, { author: ANN.name, subreddit }),
        )
        reddit.page = () => res(200, profilePage(ANN, cards, { reader: READER.id }), 'text/html')
        expect(names(await ask(`${USER}/comments.json`))).toEqual(['t1_pics'])
    })

    it('gives what it has read where a later page fails', async () => {
        reddit.page = url => (url.includes('-more-posts') ? res(500, '', 'text/html') : undefined)
        const answer = await ask(`${USER}/comments.json?sort=new`)
        expect(names(answer)).toEqual(
            only('t1')
                .slice(0, 8)
                .map(({ id }) => id),
        )
        expect(answer.data.data.after).toBe(only('t1')[7].id)
    })

    it('is in the order that was asked for, and never in another', async () => {
        const top = [...only('t1')].sort((a, b) => b.score - a.score)
        const best = await ask(`${USER}/comments.json?sort=top&t=all`)
        expect(names(best)).toEqual(top.slice(0, 33).map(({ id }) => id))
        reddit.page = url => asResponse(answerOf(url.replace('sort=top', 'sort=new'), { items }))
        expect(await ask(`${OTHER}/comments.json?sort=top&t=all`)).toMatchObject({ ok: false, status: 403 })
        expect(paths(isPageUrl).at(-1)).toBe(`/user/${BEN.name}/comments/?sort=top&t=all`)
    })

    // A 404 of one part is about that part: the account is gone where all of it is
    it('never calls an account gone while a part of its list can be read', async () => {
        reddit.json = bare(404)
        const without = path => {
            reddit.page = url => (url.includes(path) ? missing(false) : undefined)
        }
        without('/submitted/')
        expect(await ask(LIST)).toEqual({ ok: false, status: 404, data: null })
        without('-more-posts')
        const after = only('t1')[7].id
        const next = await ask(`${OTHER}/comments.json?sort=new&after=${after}`)
        expect(next).toEqual({ ok: false, status: 404, data: null })
    })

    it('has nothing for a user whose list is empty or hidden', async () => {
        reddit.items = []
        const empty = { ok: true, from: 'pages', data: { data: { after: null, children: [] } } }
        expect(await ask(LIST)).toMatchObject(empty)
        // The block pages said the JSON was refused, not the pages
        expect(await ask(`${OTHER}/.json`)).toMatchObject(empty)
        expect(rests()).toEqual(['bridge_lists'])
    })

    it('has nothing for one after a bare 404 too, once the JSON has refused the account as well', async () => {
        reddit.json = bare(404)
        reddit.items = []
        // That could be about the account alone
        expect(await ask(LIST)).toMatchObject({ ok: false, status: 404 })
        expect(await ask(`${USER}/about.json`)).toMatchObject({ ok: true, from: 'pages' })
        await vi.advanceTimersByTimeAsync(11 * MIN)
        await ask(`${USER}/about.json`)
        expect(await ask(LIST)).toMatchObject({ ok: true, from: 'pages', data: { data: { children: [] } } })
    })

    it('reads an old reddit account’s pages, 100 at a time once it knows', async () => {
        reddit.isOld = true
        const pages = await walk()
        expect(pages.flat()).toEqual(items.map(({ id }) => id))
        expect(paths(isPageUrl)).toEqual([
            `/user/${ANN.name}/comments/?sort=new`,
            `/user/${ANN.name}/submitted/?sort=new&limit=100`,
            expect.stringMatching(/^\/user\/Ann_B\/comments\/\?sort=new&limit=100&after=t1_/),
            expect.stringMatching(/^\/user\/Ann_B\/submitted\/\?sort=new&limit=100&after=t3_/),
        ])
        // It's remembered over a worker's restart, and forgotten once new reddit answers
        _resetBridgePages()
        forget()
        await ask(`${USER}/comments.json`)
        expect(paths(isPageUrl)[0]).toBe(`/user/${ANN.name}/comments/?sort=new&limit=100`)
        reddit.isOld = false
        await vi.advanceTimersByTimeAsync(MIN)
        await ask(`${USER}/comments.json`)
        await vi.advanceTimersByTimeAsync(MIN)
        forget()
        await ask(`${USER}/comments.json`)
        expect(paths(isPageUrl)[0]).toBe(`/user/${ANN.name}/comments/?sort=new`)
    })
})

describe('whose view it is', () => {
    const own = [profileComment('t1_live', { author: READER.name }), profileComment('t1_gone', { author: READER.name })]
    const MINE = `${WWW}/user/${READER.name}/comments.json`
    const { removed } = getObjectNamesForThing(READER.name, true)
    const bodies = answer => children(answer).map(({ name, author, body }) => [name, author, body])

    it('hides the user’s own removed comment from the public list, and marks it on their own', async () => {
        browserMock.storage.sync.set({ [removed]: { t1_gone: { c: 1 } } })
        reddit.page = () => res(200, profilePage({ name: READER.name }, own, { reader: READER.id }), 'text/html')
        expect(bodies(await ask(MINE))).toEqual([
            ['t1_live', READER.name, 'Words'],
            ['t1_gone', '[deleted]', '[removed]'],
        ])
        const answer = await ask(MINE, { own: true })
        expect(children(answer)[1]).toMatchObject({ body: '[removed]', reveddit_own_body: 'Words' })
    })

    it('takes a signed-out page for the public’s, but never for the user’s own list', async () => {
        reddit.page = () => res(200, profilePage({ name: READER.name }, own, { reader: null }), 'text/html')
        expect((await ask(MINE)).from).toBe('pages')
        expect(await ask(MINE, { own: true })).toMatchObject({ ok: false, error: 'not_logged_in' })
    })

    it('reads another account’s page, where the page names it, as someone else’s', async () => {
        browserMock.storage.sync.set({ [removed]: { t1_gone: { c: 1 } } })
        const page = profilePage({ name: READER.name }, own, { reader: 't2_carol' }).replace(
            '<body>',
            '<body><shreddit-app-attrs logged-in-username="carol"></shreddit-app-attrs>',
        )
        reddit.page = () => res(200, page, 'text/html')
        const answer = await ask(MINE, { own: true })
        expect(JSON.stringify(answer.data)).not.toMatch(/reveddit_own_body/)
    })
})

// A Firefox private window's account comes from its me.json (tab-login.ts), which
// Reddit can refuse with the rest. New reddit's pages name whoever reads them.
describe('a private window while Reddit refuses me.json too', () => {
    const tab = { storeId: 'firefox-private' }
    const signIn = value => fill([cookie('reddit_session', 'S'), cookie('reddit_session', value, tab)])
    const ACCOUNTS = { anns: ANN.name, bens: BEN.name }
    // A page as the login in the window's store gets it
    const served = url => {
        const { location, body, type } = answerOf(url, { items: reddit.items })
        if (location) return { ...served(WWW + location), redirected: true, url: WWW + location }
        const name = ACCOUNTS[find('reddit_session', tab.storeId).value]
        const attrs = name ? `<shreddit-app-attrs logged-in-username="${name}"></shreddit-app-attrs>` : ''
        return res(200, body.replace('<shreddit-app ', `${attrs}<shreddit-app `), type)
    }
    const meReads = () => asked(url => url.includes('/api/me.json')).length
    const LIST = `${USER}/comments.json?limit=8`
    const NOBODYS = { ok: false, status: 0, error: 'login_unconfirmed' }
    const unverified = answer => children(answer).filter(item => item.reveddit_unverified).length
    beforeEach(() => {
        _resetTabLogins()
        signIn('anns')
        reddit.page = served
    })

    it('marks as their own what the account a page names wrote, and saves nothing', async () => {
        const mine = await ask(LIST, {}, tab)
        expect(mine).toMatchObject({ ok: true, from: 'pages' })
        expect(unverified(mine)).toBe(8)
        // No JSON but me.json, as it wouldn't say whose view it is
        expect(paths().map(path => path.split('?')[0])).toEqual(['/api/me.json', `/user/${ANN.name}/comments/`])
        // The account is known from then on, and its JSON tried again
        const others = await ask(`${OTHER}/comments.json?limit=8`, {}, tab)
        expect(others).toMatchObject({ ok: true, from: 'pages' })
        expect(unverified(others)).toBe(0)
        expect(paths(isJsonUrl).map(path => path.split('?')[0])).toEqual([
            '/api/me.json',
            `/user/${BEN.name}/comments.json`,
        ])
        expect(rests()).toEqual([])
        expect(await log()).toBe('')
    })

    // As the JSON's way: monitoring's records are current for the stored account alone
    it.each([
        ['hides what monitoring knows removed where that’s the account it checks', ANN.name, '[removed]'],
        ['leaves out its records of any other', READER.name, items[0].words],
    ])('%s', async (_, last_logged_in_user, body) => {
        const { removed } = getObjectNamesForThing(ANN.name, true)
        __resetStorage({ options: {}, [removed]: { [items[0].id]: { c: 1 } } }, { last_logged_in_user })
        expect(children(await ask(LIST, {}, tab))[0]).toMatchObject({ name: items[0].id, body })
    })

    it('answers 404 for the account’s own list while others can’t see it, but not to its owner', async () => {
        const t = Date.now()
        __getLocalStorage()[PUBLIC_PROFILE_UNAVAILABLE_KEY] = { [ANN.name.toLowerCase()]: { t, since: t } }
        expect(await ask(LIST, {}, tab)).toEqual({ ok: false, status: 404 })
        expect(await ask(LIST, { own: true }, tab)).toMatchObject({ ok: true, from: 'pages' })
    })

    // The site takes a 403 or a 404 for the thread's or the community's
    it('passes on nothing of a page that names nobody, with no status', async () => {
        signIn('a login no page names')
        for (const url of [LIST, `${USER}/about.json`, THREAD, `${WWW}/r/pics/hot.json?limit=2`]) {
            expect(await ask(url, {}, tab), url).toEqual(NOBODYS)
        }
        // One read signed out is what others see
        reddit.page = url => asResponse(answerOf(url, { items, signedIn: false }))
        await vi.advanceTimersByTimeAsync(MIN)
        expect(await ask(LIST, {}, tab)).toMatchObject({ ok: true, from: 'pages' })
        expect(await ask(LIST, { own: true }, tab)).toMatchObject({ ok: false, error: 'not_logged_in' })
    })

    it('asks nothing for what no page has, or while pages are off', async () => {
        const [url] = [`${USER}/moderated_subreddits.json`]
        expect(await ask(url, {}, tab)).toEqual(NOBODYS)
        __getLocalStorage().dev_bridge_pages = 'off'
        expect(await ask(LIST, {}, tab)).toEqual(NOBODYS)
        expect(paths().map(path => path.split('?')[0])).toEqual(['/api/me.json'])
    })

    it('gives a batch, which names nobody, only once a page has named the account, however long ago', async () => {
        const batch = `${USER}/comments.json?after=${only('t1')[7].id}`
        expect(await ask(batch, {}, tab)).toEqual(NOBODYS)
        await ask(LIST, {}, tab)
        await vi.advanceTimersByTimeAsync(45 * MIN)
        forget()
        const more = await ask(batch, {}, tab)
        expect(unverified(more)).toBe(25)
        expect(meReads()).toBe(0)
    })

    it('goes by the next account once the window’s login changes', async () => {
        expect(unverified(await ask(LIST, {}, tab))).toBe(8)
        signIn('bens')
        const [anns, bens] = [await ask(LIST, {}, tab), await ask(`${OTHER}/comments.json?limit=8`, {}, tab)]
        expect([unverified(anns), unverified(bens)]).toEqual([0, 8])
        expect(meReads()).toBe(2)
    })

    it('goes by me.json again once Reddit serves it', async () => {
        signIn('a login no page names')
        expect(await ask(LIST, {}, tab)).toEqual(NOBODYS)
        reddit.json = url =>
            url.includes('/api/me.json') ? json(200, { kind: 't2', data: { name: ANN.name } }) : undefined
        await vi.advanceTimersByTimeAsync(5 * MIN)
        const answer = await ask(LIST, {}, tab)
        expect(answer).not.toHaveProperty('from')
        expect(unverified(answer)).toBe(8)
    })

    // Which pass by themselves: nothing says that the JSON is refused
    it.each([429, 500])('reads no page after a %i', async status => {
        reddit.json = () => res(status, '')
        expect(await ask(LIST, {}, tab)).toEqual({ ok: false, status, error: 'login_unconfirmed' })
        expect(asked(isPageUrl)).toEqual([])
    })
})

describe('an account', () => {
    it('comes with its name, karma and age, from the page its list starts with', async () => {
        reddit.json = refusedJson
        await ask(`${USER}/about.json`)
        await vi.advanceTimersByTimeAsync(16 * MIN)
        const [about, list] = await Promise.all([ask(`${USER}/about/.json`), ask(`${USER}/comments.json?sort=new`)])
        expect(about.data).toEqual({
            kind: 't2',
            data: {
                name: ANN.name,
                id: 'ann1',
                link_karma: 1204,
                comment_karma: 88,
                total_karma: 1292,
                created_utc: Date.parse(ANN.made) / 1000,
                subreddit: { over_18: false },
            },
        })
        expect(list.from).toBe('pages')
    })
    // Whose layout is known only once the first page is there
    it.each([false, true])('takes one request with its list, in old reddit’s layout: %s', async isOld => {
        reddit.isOld = isOld
        __getLocalStorage().dev_bridge_pages = 'on'
        const about = handleBridgeFetch({ url: `${USER}/about.json` })
        const list = handleBridgeFetch({ url: `${USER}/comments.json?limit=8&sort=new` })
        await vi.advanceTimersByTimeAsync(9500)
        expect([(await about).from, (await list).from]).toEqual(['pages', 'pages'])
        expect(paths()).toEqual([`/user/${ANN.name}/comments/?sort=new`])
    })
    // Reddit sends its page for a suspended account with a 404 or a 200
    it.each([404, 200])('is suspended where its page says so, with a %i, and its list is refused', async status => {
        const page = '<html><body><h1 id="shreddit-forbidden-title">This account has been suspended</h1></body></html>'
        reddit.page = () => res(status, page, 'text/html')
        expect(await ask(`${USER}/about.json`)).toMatchObject({
            ok: true,
            from: 'pages',
            data: { kind: 't2', data: { name: ANN.name, is_suspended: true } },
        })
        await vi.advanceTimersByTimeAsync(60000)
        expect(await ask(`${USER}/comments.json?limit=8&sort=new`)).toMatchObject({
            ok: false,
            status: 403,
            data: { message: 'Forbidden', error: 403 },
        })
        expect(rests()).not.toContain('bridge_pages')
    })
    // Whose lists the JSON refuses with a bare 403, once its about has said why. The
    // site keeps that for a day, and asks for the list alone.
    it('takes no page for the list of one the JSON says is suspended', async () => {
        reddit.json = url =>
            url.includes('/about.json')
                ? json(200, { kind: 't2', data: { name: ANN.name, is_suspended: true } })
                : bare(403)()
        expect((await ask(`${USER}/about.json`)).data.data.is_suspended).toBe(true)
        for (const wait of [0, 11 * MIN, 20 * 60 * MIN]) {
            await vi.advanceTimersByTimeAsync(wait)
            restartWorker()
            forget()
            expect(await ask(`${USER}/.json?sort=new`)).toEqual({ ok: false, status: 403, data: null })
            expect(paths()).toEqual([`/user/${ANN.name}.json?sort=new`])
        }
        // Another's can be the JSON's own refusal, and so can its own a day later
        expect((await ask(`${OTHER}/.json?sort=new`)).from).toBe('pages')
        expect(rests()).toEqual([])
        await vi.advanceTimersByTimeAsync(4 * 60 * MIN)
        expect((await ask(`${USER}/.json?sort=new`)).from).toBe('pages')
    })
    it('is gone only where the page and the JSON both answer 404', async () => {
        const gone = { ok: false, status: 404, data: null, from: 'pages', gone: true }
        reddit.json = bare(404)
        expect(await ask(`${WWW}/user/nobody_1/about.json`)).toEqual(gone)
        // Asked again, the JSON needn't say so twice
        forget()
        expect(await ask(`${WWW}/user/nobody_1/about.json`)).toEqual(gone)
        expect(asked(isJsonUrl)).toEqual([])
        expect(rests()).toEqual([])
        // The site is told which of the two said it, as a 404 can be for everyone
        reddit.json = refusedJson
        const { gone: _gone, ...missingPage } = gone
        expect(await ask(`${WWW}/user/nobody_2/about.json`)).toEqual(missingPage)
        reddit.json = bare(404)
        reddit.page = () => res(503, '', 'text/html')
        expect(await ask(`${USER}/about.json`)).toEqual({ ok: false, status: 404, data: null })
    })

    it('has its own list from its page while it’s suspended, where the JSON refuses that', async () => {
        const about = { kind: 't2', data: { name: ANN.name, is_suspended: true } }
        reddit.json = url => (url.includes('/about.json') ? json(200, about) : bare(403)())
        await ask(`${USER}/about.json`)
        const own = await ask(`${USER}/comments.json?sort=new`, { own: true })
        expect(own.from).toBe('pages')
        expect(names(own)).not.toEqual([])
    })
})

describe('a thread', () => {
    it('gives its post and its comments, by its id', async () => {
        const answer = await ask(THREAD)
        expect(answer).toMatchObject({ ok: true, from: 'pages', view: 'logged_in' })
        const [posts, comments] = answer.data.map(({ data }) => data.children)
        expect(posts[0].data).toMatchObject({ name: 't3_abc123', title: 'A title', selftext: 'The **post**' })
        expect(comments.map(({ kind, data }) => [kind, data.name ?? data.count, data.parent_id])).toEqual([
            ['t1', 't1_c1', 't3_abc123'],
            ['t1', 't1_c2', 't1_c1'],
            ['t1', 't1_c3', 't3_abc123'],
            ['t1', 't1_c4', 't3_abc123'],
            ['more', 86, 't3_abc123'],
        ])
        expect(paths(isPageUrl)).toEqual(['/comments/abc123/?sort=top'])
        // Its community's name in the site's address can be in other letters than its own
        forget()
        const inCommunity = `${WWW}/r/PICS/comments/abc123.json?sort=new`
        expect((await ask(inCommunity)).from).toBe('pages')
        expect(paths(isPageUrl)).toEqual(['/comments/abc123/?sort=new'])
    })

    it('escapes what the JSON does, unless raw_json=1 asks it not to', async () => {
        const wordsOf = answer => answer.data[1].data.children[0].data.body
        expect(wordsOf(await ask(THREAD))).toBe('one &lt; two')
        expect(wordsOf(await ask(`${THREAD}&raw_json=1`))).toBe('one < two')
    })

    it('gives the post alone where that’s all the site asks for', async () => {
        const answer = await ask(`${WWW}/comments/abc123.json?limit=0`)
        expect(answer.data.map(({ data }) => data.children.length)).toEqual([1, 0])
    })

    it('gives a linked comment from its own page', async () => {
        const tree = commentTree(
            comment('t1_a1', { replies: comment('t1_a2', { parent: 't1_a1' }) }) + comment('t1_z1'),
        ).replace('id="comment-tree"', 'id="comment-tree" thingId="t1_a2"')
        reddit.page = () => res(200, newThreadPage(postElement('t3_abc123') + tree), 'text/html')
        const answer = await ask(`${THREAD}&comment=a2&context=3`)
        expect(answer.data[1].data.children.map(({ data }) => data.name)).toEqual(['t1_a1', 't1_a2'])
        expect(paths(isPageUrl)).toEqual(['/comments/abc123/comment/a2/?context=3'])
    })

    it('has a linked comment and its replies, and none of the others its page shows', async () => {
        const answer = await ask(`${THREAD}&comment=c1`)
        expect(names({ data: answer.data[1] })).toEqual(['t1_c1', 't1_c2'])
        await vi.advanceTimersByTimeAsync(MIN)
        const reply = await ask(`${THREAD}&comment=c2`)
        expect(names({ data: reply.data[1] })).toEqual(['t1_c2'])
    })

    it('isn’t taken from another thread’s page', async () => {
        reddit.page = () => res(200, threadPage().replaceAll('abc123', 'other1'), 'text/html')
        expect(await ask(THREAD)).toMatchObject({ ok: false, status: 403 })
    })

    // A challenge's solution doesn't outlast a redirect, so it goes to where one led
    it.each([
        ['', undefined, ''],
        [', a private window’s too', { storeId: 'firefox-private' }, '&rv_tab=0123456789abcdef'],
    ])('solves a challenge at the address the thread’s own led to%s', async (_whose, tab, marker) => {
        fill([cookie('reddit_session', 'S'), cookie('reddit_session', 'P', { storeId: 'firefox-private' })])
        reddit.json = url =>
            url.includes('/api/me.json') ? json(200, { kind: 't2', data: { name: 'tabuser' } }) : refusedJson()
        const landed = '/r/pics/comments/abc123/a_title/?sort=top'
        reddit.page = url =>
            isAnswer(url) ? undefined : { ...puzzlePage(), redirected: true, url: WWW + landed + marker }
        expect(await ask(THREAD, {}, tab)).toMatchObject({ ok: true, from: 'pages' })
        const [first, second, ...more] = paths(isPageUrl)
        expect(first).toMatch(/^\/comments\/abc123\/\?sort=top/)
        expect(second.startsWith(`${landed}&solution=abcabc&js_challenge=1`)).toBe(true)
        expect(more).toEqual([])
    })

    it('says why, where its community keeps the reader out', async () => {
        reddit.page = () => res(403, closedCommunityPage('pics'), 'text/html')
        expect(await ask(THREAD)).toMatchObject({ ok: false, status: 403, data: { reason: 'private' } })
        expect(rests()).toEqual([])
    })
})

describe('a community', () => {
    it('gives what it is and its pinned posts from one page', async () => {
        __getLocalStorage().dev_bridge_pages = 'on'
        const about = await ask(`${WWW}/r/pics/about/.json`)
        expect(about.data).toEqual({
            kind: 't5',
            data: { display_name: 'pics', name: 't5_abc12', over18: true, quarantine: false, subreddit_type: 'public' },
        })
        expect(children(await ask(`${WWW}/r/pics/hot.json?limit=2`))).toEqual([
            expect.objectContaining({ name: 't3_pin1', title: 'Read this &amp; that first', stickied: true }),
            expect.objectContaining({ name: 't3_hot1', stickied: false }),
        ])
        expect(paths()).toEqual(['/r/pics/hot/'])
    })
    const typed = (icon, word) => {
        reddit.page = url => {
            const page = answerOf(url, { items })
            return asResponse({ ...page, body: page.body.replace('browser', icon).replace(' Public ', ` ${word} `) })
        }
    }
    it('tells the site nothing of one only its members see, as the JSON does', async () => {
        typed('lock', 'Private')
        expect(await ask(`${WWW}/r/pics/about.json`)).toMatchObject({
            ok: false,
            status: 403,
            data: { reason: 'private' },
        })
        expect(children(await ask(`${WWW}/r/pics/hot.json?limit=2`))).toEqual([])
    })
    it('gives its posts only where its page says that others see them', async () => {
        typed('browser', 'Öffentlich')
        expect(children(await ask(`${WWW}/r/pics/hot.json?limit=2`))).toHaveLength(2)
        await vi.advanceTimersByTimeAsync(MIN)
        typed('something', 'Nur für Mitglieder')
        expect(await ask(`${WWW}/r/pics/hot.json?limit=2`)).toMatchObject({ ok: true, from: 'pages' })
        expect(children(await ask(`${WWW}/r/pics/hot.json?limit=2`))).toEqual([])
    })
})

// The site asks for every name in lower case, and Reddit's pages take only its own
// letters: it answers others with a page that sends a browser on by script
describe('a name in other letters than its own', () => {
    const LOWER = USER.toLowerCase()
    const real = name => asked(isPageUrl).every(url => url.includes(name))

    it('gets the same list, for one request more the first time', async () => {
        const expected = names(await ask(`${USER}/.json?sort=new`))
        const before = asked(isPageUrl)
        restartWorker()
        browserMock.storage.session = makeStorageArea(() => ({}))
        await vi.advanceTimersByTimeAsync(MIN)
        forget()
        const answer = await ask(`${LOWER}/.json?sort=new`)
        expect(answer).toMatchObject({ ok: true, from: 'pages' })
        expect(names(answer)).toEqual(expected)
        expect(asked(isPageUrl)).toEqual([`${LOWER}/comments/?sort=new`, ...before])
    })

    it('is known from then on, a restart of the worker or not, in the batches after an item too', async () => {
        const first = await ask(`${LOWER}/.json?sort=new`)
        restartWorker()
        await vi.advanceTimersByTimeAsync(MIN)
        forget()
        const { after } = first.data.data
        const next = await ask(`${LOWER}/.json?sort=new&after=${encodeURIComponent(after)}`)
        expect(next).toMatchObject({ ok: true, from: 'pages' })
        const got = [...names(first), ...names(next)]
        expect(got).toEqual(items.slice(0, got.length).map(({ id }) => id))
        expect(asked(isPageUrl)).not.toEqual([])
        expect(real(ANN.name)).toBe(true)
    })

    it('takes no request more for the user’s own', async () => {
        __getLocalStorage().last_logged_in_user = ANN.name
        expect((await ask(`${LOWER}/comments.json`, { own: true })).from).toBe('pages')
        expect(real(ANN.name)).toBe(true)
    })

    it('is as good for an account and a community, whose page serves both of the site’s asks', async () => {
        const account = await ask(`${LOWER}/about.json`)
        expect(account.data.data).toMatchObject({ name: ANN.name, link_karma: ANN.karma[0] })
        expect((await ask(`${LOWER}/comments.json?limit=8`)).from).toBe('pages')
        expect(paths(isPageUrl)).toEqual([
            `/user/${ANN.name.toLowerCase()}/comments/?sort=new`,
            `/user/${ANN.name}/comments/?sort=new`,
        ])
        forget()
        expect((await ask(`${WWW}/r/PICS/about.json`)).data.data).toMatchObject({ display_name: 'pics', over18: true })
        expect((await ask(`${WWW}/r/PICS/hot.json?limit=2`)).from).toBe('pages')
        expect(paths(isPageUrl)).toEqual(['/r/PICS/hot/', '/r/pics/hot/'])
    })

    // The JSON gave the list's start, say, and refuses the rest
    it('ends no list on an empty batch before Reddit is known to have taken the name', async () => {
        const rest = `comments.json?sort=new&after=${only('t1')[20].id}`
        reddit.page = url => (url.includes('/svc/') ? res(200, '<div></div>', 'text/html') : undefined)
        expect(await ask(`${LOWER}/${rest}`)).toMatchObject({ ok: false, status: 403 })
        await vi.advanceTimersByTimeAsync(MIN)
        expect((await ask(`${LOWER}/comments.json?limit=8`)).from).toBe('pages')
        await vi.advanceTimersByTimeAsync(MIN)
        const end = { ok: true, from: 'pages', data: { data: { after: null, children: [] } } }
        expect(await ask(`${LOWER}/${rest}`)).toMatchObject(end)
        // One that's Reddit's own as it is, or the user's
        restartWorker()
        browserMock.storage.session = makeStorageArea(() => ({}))
        await ask(`${OTHER}/comments.json?limit=8`)
        await vi.advanceTimersByTimeAsync(MIN)
        expect(await ask(`${OTHER}/${rest}`)).toMatchObject(end)
        __getLocalStorage().last_logged_in_user = ANN.name
        await vi.advanceTimersByTimeAsync(MIN)
        expect(await ask(`${LOWER}/${rest}`, { own: true })).toMatchObject(end)
    })

    it('is followed once, and only to the same thing', async () => {
        for (const [path, requests] of [
            [`/user/${ANN.name}/comments/?sort=new`, 2],
            ['/login/?dest=x', 1],
            [`/user/${BEN.name}/comments/?sort=new`, 1],
            ['https://example.com/user/Ann_B/comments/', 1],
        ]) {
            restartWorker()
            browserMock.storage.session = makeStorageArea(() => ({}))
            forget()
            reddit.page = () => res(200, sentOn(path), 'text/html')
            expect(await ask(`${LOWER}/comments.json`), path).toMatchObject({ ok: false, status: 403 })
            expect(asked(isPageUrl), path).toHaveLength(requests)
            await vi.advanceTimersByTimeAsync(20 * MIN)
        }
    })
})

describe('time and limits', () => {
    it('counts each page as one of the bridge’s requests, and keeps them apart', async () => {
        const at = []
        const serve = globalThis.fetch.getMockImplementation()
        globalThis.fetch = vi.fn((url, init) => (at.push(Date.now()), serve(url, init)))
        await ask(`${USER}/.json?sort=new`)
        const pages = at.slice(2)
        expect(pages.length).toBeGreaterThanOrEqual(3)
        for (const [i, time] of pages.entries()) if (i) expect(time - pages[i - 1]).toBeGreaterThanOrEqual(300)
    })

    // The JSON's refusal can take most of the time an ask has
    it('asks the site to come back for a page it had no time left for, which it then gives at once', async () => {
        for (const [user, answer] of [
            [USER, () => json(403, { error: 403 }, 'text/html')],
            [OTHER, bare(404)],
        ]) {
            reddit.json = slowly(7500, answer)
            forget()
            expect(await ask(`${user}/comments.json`)).toMatchObject({ ok: false, error: 'busy', retryAfterMs: 1000 })
            expect(asked(isJsonUrl)).not.toEqual([])
            forget()
            expect((await ask(`${user}/comments.json`)).from).toBe('pages')
            expect(asked(isJsonUrl)).toEqual([])
        }
    })

    // The site's first load of a user page asks for three things at once, and its
    // list waits for the others
    it('never gives up on a list for having read one of its two tabs alone', async () => {
        // Time for the second tab, though not for much more
        reddit.json = slowly(5200, bare(403))
        const both = await ask(`${USER}/.json?sort=new`)
        expect(both).toMatchObject({ ok: true, from: 'pages' })
        expect(names(both).length).toBeGreaterThanOrEqual(10)
        // None for it: the site asks again, for what's missing alone
        reddit.json = slowly(6800, bare(403))
        await vi.advanceTimersByTimeAsync(MIN)
        expect(await ask(`${OTHER}/.json?sort=new`)).toMatchObject({ ok: false, error: 'busy' })
        forget()
        expect((await ask(`${OTHER}/.json?sort=new`)).from).toBe('pages')
        expect(paths()[0]).toBe(`/user/${BEN.name}/submitted/?sort=new`)
    })

    it('asks the site to come back where the second of two pages took too long', async () => {
        __getLocalStorage().dev_bridge_pages = 'on'
        reddit.page = (url, init) => (url.includes('/submitted/') ? untilAborted(init.signal) : undefined)
        expect(await ask(`${USER}/.json?sort=new`)).toMatchObject({ ok: false, error: 'busy' })
    })

    it('waits no longer between two pages where the clock was set back', async () => {
        await ask(`${USER}/.json?sort=new`)
        vi.setSystemTime(Date.now() - 3600 * 1000)
        expect((await ask(`${OTHER}/.json?sort=new`)).from).toBe('pages')
    })

    it('gives up on a page that would answer after the site has', async () => {
        __getLocalStorage().dev_bridge_pages = 'on'
        reddit.page = (_url, init) => untilAborted(init.signal)
        expect(await ask(`${USER}/comments.json`)).toMatchObject({ ok: false, error: 'timeout' })
    })
})

describe('what it keeps', () => {
    it('names nobody it looked up in what it adds to the log', async () => {
        await ask(`${USER}/.json?sort=new`)
        reddit.page = () => res(200, `<html><title>${ANN.name}</title>Something new</html>`, 'text/html')
        await vi.advanceTimersByTimeAsync(MIN)
        await ask(`${USER}/submitted.json`)
        const lines = (await log()).split('\n').filter(line => /bridge_/.test(line))
        expect(lines.join('\n')).toMatch(/from Reddit's web pages/)
        expect(lines.join('\n')).toMatch(/page unreadable/)
        expect(lines.join('\n')).not.toMatch(/Ann_B/i)
    })

    it('gives a private window no page that was read with the normal windows’ login', async () => {
        __getLocalStorage().dev_bridge_pages = 'on'
        fill([cookie('reddit_session', 'S'), cookie('reddit_session', 'P', { storeId: 'firefox-private' })])
        reddit.json = url =>
            url.includes('/api/me.json') ? json(200, { kind: 't2', data: { name: 'tabuser' } }) : undefined
        await ask(`${USER}/about.json`)
        forget()
        await ask(`${USER}/about.json`, {}, { storeId: 'firefox-private', name: 'alice' })
        expect(asked(isPageUrl)).toHaveLength(1)
    })

    it('keeps no rest for a private window, whose asks go to the pages for 10 minutes', async () => {
        const tab = { storeId: 'firefox-private', name: 'alice' }
        fill([cookie('reddit_session', 'P', { storeId: 'firefox-private' })])
        reddit.json = url =>
            url.includes('/api/me.json') ? json(200, { kind: 't2', data: { name: 'tabuser' } }) : refusedJson()
        const lists = () => asked(url => url.includes('/comments.json'))
        expect(await ask(`${USER}/comments.json`, {}, tab)).toMatchObject({ ok: true, from: 'pages' })
        expect(lists()).not.toEqual([])
        expect(rests()).toEqual([])
        forget()
        expect(await ask(`${USER}/comments.json`, {}, tab)).toMatchObject({ ok: true, from: 'pages' })
        expect(lists()).toEqual([])
        await vi.advanceTimersByTimeAsync(11 * MIN)
        await ask(`${USER}/comments.json`, {}, tab)
        expect(lists()).not.toEqual([])
        expect(await log()).toBe('')
    })
})
