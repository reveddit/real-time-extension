// Whole checks while Reddit refuses the person's list as JSON, so it's read on
// their own profile pages (own-pages.ts), with the logged-out view checking
// their items, or a second account on its own pages while its JSON rests
// (viewer-lookup.ts): the fake Reddit the rules on the JSON backup run on
// (rule_backup_*.test.js), in the shape of own_pages.test.js's and
// viewer_pages.test.js's, whose tests go further into each. Every page is made
// up, in the shape of the saves of 12-19 (tests/reddit-markup.js). Import
// chrome-api.js first, as for any source import.

import { vi, expect } from 'vitest'
import browserMock, { __resetStorage, __getLocalStorage, __getSyncStorage } from './webextension-polyfill.js'
import { json, res, blockPage, page } from './responses.js'
import { cookie, fill, cookiesApi } from './cookies.js'
import { thingIdEl, emptyStatePage, commentsPage, commentEl, FRONT_PAGE } from './public-profile.js'
import { checkForChanges } from '../../src/src/monitoring'
import { getUserInit } from '../../src/src/storage'
import { viewerCheckedLast, viewerRestingFor } from '../../src/src/lookup-status'
import { _resetLoggedInFetchState } from '../../src/src/logged-in-fetch'
import { _viewerTiming } from '../../src/src/viewer-lookup'
import { _wwwRouteTiming } from '../../src/src/www-fetcher'
import { _viewerFetchState, toStoredCookie, VIEWER_KEY } from '../../src/src/viewer'
import { clearDiagLog } from '../../src/src/diaglog'
import { CAPABILITY_REST_KEY } from '../../src/src/news'
import { OWN_LIST_REFUSALS_KEY, ownListKey } from '../../src/src/own-pages'
import { commentPage, profileBatch, profileComment, profileFeed } from '../reddit-markup.js'

export const USER = 'alice'
export const USER_ID = 't2_alice1'
const VIEWER = 'bob'
const VIEWER_ID = 't2_bob1'
const TOKEN = 'cd'.repeat(16)
export const MIN = 60 * 1000
export const DAY = 24 * 60 * MIN
const iso = ms => new Date(ms).toISOString().replace('Z', '000+0000')
const b64 = s => Buffer.from(s).toString('base64')

// Reddit's over-18 page in place of an NSFW comment's own page: the thread's
// own post marked nsfw, with no comment and no comment tree, and a modal that
// blocks it. Made up in the shape of the Wayback Machine's copies of March 2026.
export const over18Page = post =>
    `<!DOCTYPE html><html lang="en"><head><title>A title</title></head><body>` +
    `<shreddit-app pageType="single_comment_thread" microapp-name="pdp">` +
    `<shreddit-post class="block" permalink="/r/nsfwx/comments/${post.slice(3)}/a_title/" view-context="CommentsPage" comment-count="2"` +
    ` is-embeddable is-desktop-viewport nsfw created-timestamp="2027-02-01T12:00:00.000000+0000" id="${post}" post-title="A title"` +
    ` author="someone" subreddit-name="nsfwx"><h1 slot="title">A title</h1></shreddit-post>` +
    `<faceplate-modal blocking id="blocking-modal" class="modal"><h2>For readers over 18</h2></faceplate-modal>` +
    `</shreddit-app></body></html>`
// The element four of its copies of 2025 had for it too, here with no post
export const NSFW_GATE =
    '<!DOCTYPE html><html><body><shreddit-app><xpromo-nsfw-blocking-container><h1>You must be 18+ to view this community</h1>' +
    '</xpromo-nsfw-blocking-container></shreddit-app></body></html>'
// The page Reddit puts in place of every page of a community that keeps its
// reader out, a post's own as well as a comment's: a notice in an element of
// its own, with no post and no comment tree. says: its title, for one that's
// quarantined or for Premium members too. Made up in the shape of the Wayback
// Machine's copies of January 2024 to December 2026.
export const closedCommunityPage = (community, says = `r/${community} is private`) =>
    `<!DOCTYPE html><html lang="en"><head><title>${community}</title></head><body>` +
    `<shreddit-app pageType="post_detail" microapp-name="pdp"><faceplate-tracker source="blocked_community_page" noun="modal">` +
    `<guard-community-modal isdesktop country="US" subredditname="${community}" subredditid="t5_abc12" isprivaterequestpending="true">` +
    `<div slot="title">${says}</div><p>Only some readers can see this community.</p>` +
    `<div slot="secondaryButton"><a href="https://www.reddit.com/login/">Log in</a></div></guard-community-modal>` +
    `</faceplate-tracker></shreddit-app></body></html>`
// A comment's own page once Reddit has taken it down itself, as the save of
// 12-04 shows it signed out: its author named, and in place of its words
// Reddit's notice, or the one given
export const takenPage = (id, { notice, ...options } = {}) => {
    const drawn = commentPage(id, { author: USER, kind: 'reddit', ...options }).replaceAll('thingid=', 'thingId=')
    const html = notice === undefined ? drawn : drawn.replace('Comment removed by Reddit', () => notice)
    return `<!DOCTYPE html><html lang="en"><body><shreddit-app>${html}</shreddit-app></body></html>`
}
// A page with no comment tree at all, as a JS shell of Reddit's would be
export const NO_TREE =
    '<!DOCTYPE html><html><head><script src="/app.js"></script></head><body><div id="root"></div></body></html>'

// As www sends a page to an account set to old reddit: its r.setup names the
// reader, the account's id in base 10
export const oldPage = body =>
    `<!doctype html><html><head><script>r.setup({"ajax_domain": "old.reddit.com", "logged": "${USER}", ` +
    `"user_id": ${parseInt(USER_ID.slice(3), 36)}, "cur_screen_name": "comments"})</script></head><body>${body}</body></html>`

// Each request, by who makes it, as own_pages.test.js and viewer_pages.test.js
// tell them apart: the person's login (own), signed out (public), or the
// second account (viewer)
export const kindOf = (url, init) => {
    const { hostname, pathname } = new URL(url)
    if (!hostname.endsWith('reddit.com')) return 'other'
    const viewer = url.includes('rv_viewer=')
    if (pathname === '/api/me.json') return viewer ? 'viewer:me' : 'login'
    if (viewer && pathname.endsWith('.json')) return 'viewer:json'
    if (pathname === '/user/me.json') return 'json'
    const who = viewer ? 'viewer' : init?.credentials === 'include' ? 'own' : 'public'
    if (pathname === `/user/${USER}/comments/`) return `${who}:comments`
    if (pathname === `/user/${USER}/submitted/`) return `${who}:submitted`
    if (pathname.startsWith('/user/reddit/')) return `${who}:control`
    if (pathname.startsWith('/svc/shreddit/profiles/')) return `${who}:batch`
    return `${who}:item`
}

// A tab's page as a login reads it: its frame names its reader. after: the
// id its next batch starts after.
export const tabPage = (cards, { reader = USER_ID, name = USER, after, route = 'profile_comments' } = {}) =>
    `<!DOCTYPE html><html lang="en"><head><title>u/${USER}</title></head><body>` +
    `<shreddit-app routeName="${route}" user-logged-in="true" logged-in-user-id="${reader}">` +
    `<shreddit-app-attrs logged-in-username="${name}"></shreddit-app-attrs>` +
    (cards.length
        ? profileFeed(cards, { ...(after && { after: encodeURIComponent(b64(after)) }) })
        : '<shreddit-feed><div id="empty-feed-content">nothing yet</div></shreddit-feed>') +
    `</shreddit-app></body></html>`
const forbidden = () => json(403, { message: 'Forbidden', error: 403 })

// The run's state: its clock, the person's comments, and what Reddit refuses
let T0 = Date.UTC(2027, 2, 1, 12, 0, 0)
let comments = []
let older = []
let refusing = () => false

// A comment of the person's, made at created: in r/pics on post abc123 unless
// told another; shown on the profile to others signed out or not, and seen on
// the second account's view of it (as shown unless told); its own page
// signed out and to the second account: 'live' shows it in its thread,
// 'removed' its thread without it, 'gate' is Reddit's over-18 page and
// 'gate2025' the element that names it alone, 'closed' the notice of a
// community that keeps the reader out, 'front' Reddit's front page
// served in its place (issue #14), 'notree' a page with no comment tree,
// 'mod' a moderator's view, which shows it whole whatever others see (K2),
// 'taken' Reddit's notice in place of its words, under its author's name, which
// its author gets too;
// posted, from when it's on the person's own tab; and locked, and by, who took
// a post down, as their JSON alone says. Each but posted may be a function of
// the time.
export const commentOf = (
    id,
    created,
    { subreddit = 'pics', post = 't3_abc123', shown = true, seen, own = 'live', posted = -Infinity, locked, by } = {},
) => ({
    id,
    subreddit,
    post,
    created,
    shown,
    seen,
    own,
    posted,
    locked,
    by,
})
const now = value => (typeof value === 'function' ? value(Date.now()) : value)
const posted = list => list.filter(c => Date.now() >= c.posted)
const cardOf = (c, reader) =>
    profileComment(c.id, {
        author: USER,
        authorId: USER_ID,
        reader,
        created: iso(c.created),
        subreddit: c.subreddit,
        post: c.post,
    })
const PAGES = {
    live: c => commentsPage(commentEl(c.id, USER), c.id),
    removed: c => commentsPage(commentEl('t1_other1', 'someone'), c.id),
    gate: c => over18Page(c.post),
    gate2025: () => NSFW_GATE,
    closed: c => closedCommunityPage(c.subreddit),
    front: () => FRONT_PAGE,
    notree: () => NO_TREE,
    mod: c => commentsPage(commentEl(c.id, USER).replace('score=', 'mod-mode moderation-verdict="" score='), c.id),
    taken: c => takenPage(c.id, { post: c.post }),
}
// author: as the person's login reads it, which sees their comment whatever
// others see, the over-18 page and Reddit's notice aside
const itemPage = author => url => {
    const c = [...comments, ...older].find(c =>
        new RegExp(`/${c.id.slice(3)}(/|\\?|$)`).test(new URL(url).pathname + '?'),
    )
    if (!c) return page('<html><body>nothing here</body></html>')
    const own = now(c.own)
    return page(PAGES[author && !/^(gate|taken)/.test(own) ? 'live' : own](c))
}
// The batch after the last card of the comments tab's first page: the older
// comments, ending the tab
const batch = reader => page(profileBatch(older.map(c => cardOf(c, reader))))

const answers = {
    login: forbidden,
    json: forbidden,
    'own:comments': () =>
        page(
            tabPage(
                posted(comments).map(c => cardOf(c, USER_ID)),
                { reader: USER_ID, name: USER, after: older.length ? comments.at(-1).id : undefined },
            ),
        ),
    'own:submitted': () => page(tabPage([], { reader: USER_ID, name: USER, route: 'profile_posts' })),
    'own:batch': () => batch(USER_ID),
    'own:item': itemPage(true),
    'public:comments': () =>
        res(
            200,
            posted(comments)
                .filter(c => now(c.shown))
                .map(c => thingIdEl(c.id))
                .join('') || emptyStatePage('comments'),
        ),
    'public:submitted': () => res(200, emptyStatePage('posts')),
    'public:item': itemPage(false),
    'viewer:me': () => json(200, { data: { name: VIEWER, id: 'bob1' } }),
    'viewer:json': forbidden,
    'viewer:comments': () =>
        page(
            tabPage(
                posted([...comments, ...older])
                    .filter(c => now(c.seen ?? c.shown))
                    .map(c => cardOf(c, VIEWER_ID)),
                { reader: VIEWER_ID, name: VIEWER },
            ),
        ),
    'viewer:submitted': () => page(tabPage([], { reader: VIEWER_ID, name: VIEWER, route: 'profile_posts' })),
    'viewer:control': () => page(tabPage([], { reader: VIEWER_ID, name: VIEWER })),
    'viewer:batch': () => batch(VIEWER_ID),
    'viewer:item': itemPage(false),
}

// The reads since the last check began, by kind
export const requests = () => globalThis.fetch.mock.calls.map(([url, init]) => kindOf(String(url), init))

// A run from a new T0, 3 days after the last, as monitoring keeps when the
// last check ended: the person's comments (newest first) and the older ones
// past their first page's last card, each made from T0, and what local
// storage holds besides (local(T0)). viewer has a second account, on its pages
// or, as 'json', on its JSON, which given answers. Reddit answers every read
// until refuse says otherwise, as given(kind, url) does where it has an answer.
export const setUp = ({
    viewer = false,
    everyCheck = false,
    interval = 1,
    comments: theirs,
    older: olderOnes = () => [],
    local = () => ({}),
    given = () => undefined,
}) => {
    T0 += 3 * DAY
    vi.setSystemTime(T0)
    comments = theirs(T0)
    older = olderOnes(T0)
    refusing = () => false
    __resetStorage(
        {
            options: {
                interval,
                removal_status: { track: true, notify: true },
                lock_status: { track: true, notify: true },
                collapse_status: { track: false },
            },
            user_subscriptions: {},
            other_subscriptions: {},
            ...structuredClone(getUserInit(USER)),
        },
        {
            last_logged_in_user: USER,
            [ownListKey(USER)]: { id: USER_ID, items: [] },
            // On the pages since 20 minutes ago, its JSON resting through the
            // run, as the second account's when there's one
            [CAPABILITY_REST_KEY]: {
                own_json: { refusals: 10, until: T0 + 3 * DAY, since: T0 - 20 * MIN },
                ...(viewer &&
                    viewer !== 'json' && { viewer_json: { refusals: 10, until: T0 + 3 * DAY, since: T0 - 20 * MIN } }),
            },
            [OWN_LIST_REFUSALS_KEY]: { n: 20, since: T0 - 40 * MIN, why: '403', at: T0 - MIN },
            ...(everyCheck && { own_pages_every_check: true }),
            ...(viewer && {
                [VIEWER_KEY]: {
                    name: VIEWER,
                    token: TOKEN,
                    cookies: [cookie('reddit_session', 'B-SESSION'), cookie('token_v2', 'B-TOKEN')].map(toStoredCookie),
                    connectedAt: 1,
                },
            }),
            ...local(T0),
        },
    )
    fill([cookie('reddit_session', 'A-SESSION')])
    browserMock.cookies = cookiesApi
    globalThis.chrome.cookies = { getAll: (query, callback) => callback([]) }
    // Only Date is faked: the pauses between routes and reads would be real
    _viewerTiming.delayMs = 0
    _wwwRouteTiming.switchDelayMs = 0
    Object.assign(_viewerFetchState, { preferredCacheMode: {}, latestMode: {}, doubleBlockAt: {} })
    viewerCheckedLast.clear()
    viewerRestingFor.clear()
    _resetLoggedInFetchState()
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url, init) => {
            const kind = kindOf(String(url), init)
            if (kind === 'other') return json(200, {})
            if (refusing(kind)) return blockPage()
            const answer = given(kind, String(url)) ?? answers[kind]
            if (!answer) throw new Error(`unexpected request: ${kind} ${url}`)
            return typeof answer === 'function' ? answer(String(url), init) : answer
        }),
    )
    return clearDiagLog()
}

const PAUSES = { viewer: _viewerTiming.delayMs, route: _wwwRouteTiming.switchDelayMs }
export const tearDown = () => {
    _viewerTiming.delayMs = PAUSES.viewer
    _wwwRouteTiming.switchDelayMs = PAUSES.route
    delete browserMock.cookies
    delete globalThis.chrome.cookies
}

// Reddit refuses the reads refused(kind) says, with its block page, until
// it's told otherwise
export const refuse = refused => (refusing = refused)

// Reddit giving another answer to the reads answer(kind, url, init) has one
// for, from now on, refused or not
export const answering = answer => {
    const reddit = globalThis.fetch
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url, init) => answer(kindOf(String(url), init), String(url), init) ?? reddit(url, init)),
    )
}

// One check at T0 plus minutes, to its end: its work goes on after
// checkForChanges returns. Its reads, by kind; a backoff a 429 started is
// ended, so the next check runs, and endedBackoff() is when it would have.
let backoff
export const endedBackoff = () => backoff
export const checkAt = async minutes => {
    vi.setSystemTime(T0 + minutes * MIN)
    const sync = __getSyncStorage()
    delete sync.last_check
    globalThis.fetch.mockClear()
    await checkForChanges()
    await vi.waitFor(() => expect(sync.last_check).toBeDefined(), { timeout: 5000, interval: 1 })
    const made = requests()
    backoff = __getLocalStorage().rate_limit_until
    delete __getLocalStorage().rate_limit_until
    return made
}
