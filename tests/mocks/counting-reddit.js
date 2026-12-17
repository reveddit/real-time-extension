// A reddit that counts its logged-out reads the way the real one was seen to on
// 2026-12-15 and 16 (read-pace.ts): in units, per window of ten minutes on the
// clock's ten-minute marks, told in every answer's headers, with a 429 for a
// read that no longer fits. It serves one profile, its older pages and its
// items' own pages. The headers go straight to noteRateHeaders, as the cookie
// jar's listener hands them over.
import { vi } from 'vitest'
import { noteRateHeaders } from '../../src/src/rate-headers'
import { fullnameValue } from '../../src/src/parse_html/new'
import { res } from './responses.js'
import {
    USER,
    thingIdEl,
    loadMoreEl,
    emptyStatePage,
    hiddenTabPage,
    commentEl,
    commentsPage,
    FRONT_PAGE,
} from './public-profile.js'

const WINDOW_MS = 10 * 60 * 1000
// One of those marks
const START = Date.UTC(2026, 11, 16, 12, 0)
const FIRST_PAGE_ITEMS = 8
const OLDER_PAGE_ITEMS = 25

// n items of a kind, newest first, and what the signed-in view says of items
export const items = (kind, n) => Array.from({ length: n }, (_, i) => `${kind}_${(50000000 - i).toString(36)}`)
export const metaOf = (ids, extra = {}) =>
    Object.fromEntries(
        ids.map(id => {
            const path = id.startsWith('t3_') ? `${id.slice(3)}/t` : `abc123/t/${id.slice(3)}`
            return [id, { locked: false, created_utc: 1700000000, permalink: `/r/some/comments/${path}/`, ...extra }]
        }),
    )

// A page that loads and can't be read, and a refusal, for `instead`
export const unreadable = () => res(200, FRONT_PAGE)
export const refused = () => res(403, '')

// What an address asks for: a tab's first page, an older one starting after an
// item, or an item's own page
const parse = address => {
    const url = new URL(address)
    const tab = /\/submitted\/|profile_posts-/.test(address) ? 'posts' : 'comments'
    if (url.pathname.startsWith('/user/')) return { kind: 'first', tab }
    if (url.pathname.startsWith('/svc/shreddit/profiles/')) {
        return { kind: 'older', tab, after: atob(url.searchParams.get('after')) }
    }
    const comment = /\/svc\/shreddit\/comments\/r\/\w+\/\w+\/(\w+)/.exec(address)
    return { kind: 'own', id: comment ? `t1_${comment[1]}` : `t3_${/\/comments\/(\w+)\//.exec(address)[1]}` }
}

// given: any of these fields. Each can be changed as a test goes.
export const countingReddit = given => {
    const reddit = {
        // Units a window allows, and what each kind of read costs
        total: 275,
        costs: { first: 1, older: 5, own: 3 },
        comments: [],
        posts: [],
        removed: new Set(),
        // Both tabs hidden from logged-out visitors
        hidden: false,
        // Whether answers carry the rate headers, and the cookies they count
        headers: true,
        cookies: 'one set',
        // Another answer for a read, when it returns one
        instead: ({ kind, tab, after, id }) => undefined,
        // What happened: the window's units so far, the most in any window,
        // the 429s, and the addresses asked for
        used: 0,
        mostUsed: 0,
        limited: 0,
        sent: { first: [], older: [], own: [] },
        ...given,
    }
    const listing = (listed, from, count) =>
        listed
            .slice(from, from + count)
            .map(thingIdEl)
            .join('') + (from + count < listed.length ? loadMoreEl(listed[from + count - 1]) : '')
    const page = ({ kind, tab, after, id }) => {
        if (kind === 'own') {
            const gone = reddit.removed.has(id)
            if (id.startsWith('t1_')) {
                return commentsPage(gone ? commentEl('t1_other11', 'Someone') : commentEl(id, USER), id)
            }
            const banner = gone ? '<div slot="post-removed-banner">Removed by the moderators</div>' : ''
            return `<html><shreddit-post id="${id}" author="${USER}" subreddit-name="some">${banner}</shreddit-post></html>`
        }
        if (reddit.hidden) return hiddenTabPage(tab)
        const listed = reddit[tab].filter(id => !reddit.removed.has(id))
        if (kind === 'first') {
            return listed.length ? `<html>${listing(listed, 0, FIRST_PAGE_ITEMS)}</html>` : emptyStatePage(tab)
        }
        const from = listed.findIndex(id => fullnameValue(id) < fullnameValue(after))
        return from < 0 ? '<div></div>' : listing(listed, from, OLDER_PAGE_ITEMS)
    }
    let windowAt
    globalThis.fetch = async url => {
        const now = Date.now()
        const began = now - (now % WINDOW_MS)
        if (began !== windowAt) {
            windowAt = began
            reddit.used = 0
        }
        const asked = parse(url)
        const { kind } = asked
        reddit.sent[kind].push(url)
        const fits = reddit.used + reddit.costs[kind] <= reddit.total
        if (fits) reddit.used += reddit.costs[kind]
        else reddit.limited++
        reddit.mostUsed = Math.max(reddit.mostUsed, reddit.used)
        const answer = fits ? reddit.instead(asked) || res(200, page(asked)) : res(429, '')
        if (reddit.headers) {
            const responseHeaders = [
                { name: 'x-ratelimit-remaining', value: `${reddit.total - reddit.used}.0` },
                { name: 'x-ratelimit-used', value: String(reddit.used) },
                { name: 'x-ratelimit-reset', value: String(Math.ceil((began + WINDOW_MS - now) / 1000)) },
            ]
            noteRateHeaders({ url, statusCode: answer.status, tabId: -1, responseHeaders }, reddit.cookies)
        }
        return answer
    }
    return reddit
}

// The clock, `minutes` after one of reddit's windows began. A pause between
// two reads moves it on and ends at once, so a test of many doesn't wait.
export const clockAt = minutes => {
    if (!vi.isFakeTimers()) {
        vi.useFakeTimers({ toFake: ['Date'] })
        const wait = globalThis.setTimeout
        vi.stubGlobal('setTimeout', (task, ms = 0, ...args) => {
            if (ms > 1000) return wait(task, ms, ...args)
            vi.setSystemTime(Date.now() + ms)
            return wait(task, 0, ...args)
        })
    }
    vi.setSystemTime(START + minutes * 60 * 1000)
}
