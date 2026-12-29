// Some objects in storage are read, changed and written back whole. When two
// writes of one overlap, the second drops the first one's change. So every
// object that more than one path writes, or that one path can write twice at
// once, either has its writes made one at a time through a shared chain
// (storage.ts oneAtATime, viewer.ts inTurn, reddit-cookies.ts's save queue),
// or is written by only one context, in sequence. Then no update is lost
// however the writes interleave. Parallel clearPendingNotification calls once
// lost each other's deletes this way, and the same pattern sits under other
// keys.
//
// Each row is one object and two of its writers, run so they overlap: the
// first is held at its read of the object while the second runs, and then
// writes what it read. A row passes when both changes survive. A writer that
// waits its turn behind the first (a chain) can't run meanwhile, so the read
// goes on after a while and the second runs after it. Where a writer is a
// page's (the popup, a content script), it comes from the page's own copy of
// the modules, as a page loads them: a chain in the background's copy can't
// order the page's writes. The row's `page` names that module, loaded before
// the writers start, as a page is loaded before anyone clicks in it: an import
// during the overlap can outlast its wait, and the page's writer then runs
// after the row is checked. Add a row for a new object that's rewritten
// whole, or a new writer of one. An object only one context may write gets a
// row that checks the guard that keeps the others out.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import browserMock, { __resetStorage, __getSyncStorage, __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { cookie, fill, jar, cookiesApi } from '../mocks/cookies.js'
import { json, res, blockPage } from '../mocks/responses.js'
import { getDiagEntries } from '../mocks/diag-entries.js'
import { clearDiagLog } from '../../src/src/diaglog'
import {
    FOLLOWED_NOTIFICATION,
    getObjectNamesForThing,
    getUserInit,
    setPendingNotification,
    clearPendingNotification,
    appendNotificationLog,
    getNotificationLog,
    setBacklogSummaryInstalledAt,
    markBacklogInitialNotified,
    markBacklogSummarySent,
    getBacklogSummaryState,
    addLocalStorageItems,
    subscribeId,
    unsubscribeId,
    subscribeUser,
    recordRateLimitHit,
    clearRateLimitBackoff,
    keepPageText,
    markIDsAsSeenIfSubscribed,
    PAGE_WRITE,
    ARCHIVE_SETTINGS_KEY,
    setArchiveSettings,
} from '../../src/src/storage'
import { noteCapabilityRefused, noteCapabilityWorked, dropRetiredRests } from '../../src/src/request-gates'
import { CAPABILITY_REST_KEY } from '../../src/src/news'
import {
    setCurrentStateForId,
    _checkForChanges_thing_byId,
    checkForChanges,
    LOGIN_SEEN_KEY,
} from '../../src/src/monitoring'
import { CHECK_GATED_KEY, CHECK_REST_LOGIN_KEY, CHECK_REST_VIEWER_KEY } from '../../src/src/archive-check'
import { FOLLOWED_POST_IDS_KEY, _followedTiming } from '../../src/src/followed-lookup'
import { lookupItemsByID, OLDER_PAGES_KEY } from '../../src/src/requests'
import { _resetLoggedInFetchState } from '../../src/src/logged-in-fetch'
import {
    VIEWER_CONNECT_KEY,
    startViewerConnect,
    cancelViewerConnect,
    finishViewerConnect,
    recoverViewerConnect,
    VIEWER_REST_KEY,
} from '../../src/src/viewer'
import { dropPrivateSnapshot, rehydrateStoredRedditCookies, storeRedditCookies } from '../../src/src/reddit-cookies'
import { PAGE_LOGIN } from '../../src/src/common'
import {
    getWwwHtmlFetcher,
    WWW_ROUTE_STATE_KEY,
    WWW_EARLY_TRIES_KEY,
    WWW_HARD_REFUSAL_MS,
} from '../../src/src/www-fetcher'
import { PUBLIC_COOKIES_KEY } from '../../src/src/public-cookies'
import {
    GOOD,
    OWN_LIST_REFUSALS_KEY,
    OWN_PAGES_KEY,
    OWN_PAGES_ON_KEY,
    noteOwnListAnswer,
    noteListed,
    noteOpened,
    ownListKey,
    readOwnPages,
    rememberOwnList,
} from '../../src/src/own-pages'
import { profileComment, profileFeed } from '../reddit-markup.js'

// --- The install ---

const NOW = Math.floor(Date.now() / 1000)
const USER = 'alice'
const mine = getObjectNamesForThing(USER, true)
const SYNC = {
    options: {
        seen_count: 2,
        interval: 1,
        removal_status: { track: true, notify: true },
        lock_status: { track: true, notify: true },
    },
    user_subscriptions: { [USER]: true },
    user_unsubscriptions: {},
    other_subscriptions: { t1_followed: { t: NOW - 3600 } },
    ...getUserInit(USER),
    [mine.removed]: { t1_old: { c: NOW - 600, u: true, p: 't3_post' } },
    // Followed items' lists, as an install starts them
    ...Object.fromEntries(
        Object.entries(getObjectNamesForThing('other', false)).map(([type, key]) => [
            key,
            type === 'changes' ? [] : {},
        ]),
    ),
}
const pendingEntry = (thing, itemIds) => ({
    thing,
    message: 'Your comment was removed.',
    itemIds,
    firstAttemptAt: Date.now() - 3 * 60 * 1000,
    attempts: 1,
})
const pendingData = itemIds => {
    const { thing, ...data } = pendingEntry('', itemIds)
    return data
}
const logEntry = id => ({ ts: Date.now(), id, title: id, message: 'Your comment was removed.', source: 'recent' })
const record = t => ({ t, c: NOW - 600, p: 't3_post', o: NOW - 300, n: 0, r: 0 })
const rest = () => ({ refusals: 1, until: Date.now() + 3600 * 1000, since: Date.now() })
const callback = run => () => new Promise(resolve => run(resolve))
// A tab of www.reddit.com and the browser's cookies for it, which a save reads
const REDDIT_TAB = { id: 3, url: 'https://www.reddit.com/' }
const openRedditTab = cookies => {
    fill(cookies)
    vi.spyOn(chrome.tabs, 'query').mockImplementation((query, done) => done([REDDIT_TAB]))
    vi.spyOn(chrome.cookies, 'getAll').mockImplementation((query, done) => done([...jar.values()]))
}

// An item as reddit shows it removed, and as its author still sees it
const removedView = name => ({
    name,
    author: '[deleted]',
    body: '[removed]',
    created_utc: NOW - 600,
    link_id: 't3_post',
    locked: false,
})
const authorsView = name => ({ ...removedView(name), author: USER, body: 'words of mine' })
// The cycle's check of the account finding a new removal, recorded at once,
// without the count of confirming checks
const checkFindsRemoval = (name, user = USER) =>
    _checkForChanges_thing_byId(
        [name],
        user,
        true,
        structuredClone(__getSyncStorage()),
        2,
        { [name]: authorsView(name) },
        [{ data: removedView(name) }],
        true,
    )

// A followed comment's thread, as reddit answers it with the user's login
const threadOf = (post, comment) =>
    json(200, [
        { kind: 'Listing', data: { children: [{ kind: 't3', data: { name: post } }] } },
        { kind: 'Listing', data: { children: [{ kind: 't1', data: { name: comment, author: 'bob', body: 'text' } }] } },
    ])

// --- Contexts ---

// A page's own copy of a module, as the popup or a content script loads its
// own: its module-level state, such as a chain of writes, isn't the
// background's, and its storage is the same
const inPage = async path => {
    vi.resetModules()
    const pageBrowser = (await import('../mocks/webextension-polyfill.js')).default
    Object.assign(pageBrowser, { storage: browserMock.storage, cookies: cookiesApi })
    return import(path)
}

// --- Overlapping two writers ---

const turns = async (n = 20) => {
    for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve))
}

// The promise, but no longer than ms of real time
const within = (promise, ms = 2000) => {
    let timer
    return Promise.race([promise, new Promise(resolve => (timer = setTimeout(resolve, ms)))]).finally(() =>
        clearTimeout(timer),
    )
}

// The read a row holds: the nth read, once the row starts, that takes in one
// of its keys. It's answered with what was stored when it was made, once
// until() is done.
let held = null
const keyNames = keys =>
    keys == null ? null : typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys)
const holdingReads = area => {
    const get = area.get
    vi.spyOn(area, 'get').mockImplementation((keys, done) => {
        const names = keyNames(keys)
        if (held && !held.reached && (!names || names.some(name => held.keys.includes(name)))) {
            if (++held.seen === held.nth) {
                held.reached = true
                held.reach()
                const stored = get.call(area, keys)
                return held
                    .until()
                    .then(() => stored)
                    .then(result => {
                        done?.(result)
                        return result
                    })
            }
        }
        return get.call(area, keys, done)
    })
}

// first runs to its nth read of the object, then second runs while that read
// waits, so both start before either writes. A second that waits its turn
// behind first doesn't finish meanwhile, and the read goes on after a while.
// The waits for the read and for both writers go by those events, under a cap
// in real time, not by a count of turns: a www row's first writer waits on a
// real timer before it saves (its answer's cookies, 0 ms in tests), and how
// many turns pass meanwhile is the machine's: a few dozen here, over 400 on CI
// once (12-09).
const overlap = async ({ keys, nth = 1, first, second }) => {
    let secondDone = null
    let reach
    const reached = new Promise(resolve => (reach = resolve))
    held = {
        keys: [].concat(keys),
        nth,
        seen: 0,
        reached: false,
        reach,
        until: () => {
            secondDone = Promise.resolve().then(second)
            return Promise.race([secondDone.then(turns, turns), turns(100)])
        },
    }
    const firstDone = Promise.resolve().then(first)
    await within(Promise.race([reached, firstDone.then(turns, turns)]))
    expect(held.reached, "the first writer's read of the object").toBe(true)
    await within(Promise.allSettled([firstDone, secondDone]))
    // And the writes neither waits for, such as a follow's save
    await turns()
    held = null
}

// --- The table ---

const pendingNames = () => Object.keys(__getLocalStorage().pending_notifications || {}).sort()

const overlaps = [
    // pending_notifications (storage.ts updateLocal): the cycle's announce and
    // retry, a click on a notification, the popup's rows, an update
    {
        name: "the account's and followed items' notifications, each cleared once it shows, both leave pending",
        local: {
            pending_notifications: {
                [USER]: pendingEntry(USER, ['t1_old']),
                [FOLLOWED_NOTIFICATION]: pendingEntry(FOLLOWED_NOTIFICATION, ['t1_followed']),
            },
        },
        keys: 'pending_notifications',
        first: () => clearPendingNotification(USER),
        second: () => clearPendingNotification(FOLLOWED_NOTIFICATION),
        expect: () => expect(pendingNames()).toEqual([]),
    },
    {
        name: "followed items' notification kept pending while a click clears the account's",
        local: { pending_notifications: { [USER]: pendingEntry(USER, ['t1_old']) } },
        keys: 'pending_notifications',
        first: () => setPendingNotification(FOLLOWED_NOTIFICATION, pendingData(['t1_followed'])),
        second: () => background.clickNotification(`${USER}|1700000000000`),
        expect: () => expect(pendingNames()).toEqual([FOLLOWED_NOTIFICATION]),
    },
    {
        name: "the cycle's notification kept pending while the popup's row for the account clears its own",
        local: { pending_notifications: { [USER]: pendingEntry(USER, ['t1_old']) } },
        keys: 'pending_notifications',
        page: '../../src/src/storage',
        first: () => setPendingNotification(FOLLOWED_NOTIFICATION, pendingData(['t1_followed'])),
        second: ({ page }) => page.clearPendingNotification(USER),
        expect: () => expect(pendingNames()).toEqual([FOLLOWED_NOTIFICATION]),
    },

    // notification_log (storage.ts appendNotificationLog)
    {
        name: "the notification log keeps the account's and followed items' announcements",
        keys: 'notification_log',
        first: () => appendNotificationLog(logEntry(USER)),
        second: () => appendNotificationLog(logEntry(FOLLOWED_NOTIFICATION)),
        expect: async () =>
            expect((await getNotificationLog()).map(e => e.id).sort()).toEqual([USER, FOLLOWED_NOTIFICATION].sort()),
    },

    // backlog_summary (storage.ts updateBacklogSummary)
    {
        name: "the backlog summary's state keeps an update's summary sent and the first check's backlog",
        keys: 'backlog_summary',
        first: () => markBacklogInitialNotified(['t1_old']),
        second: () => markBacklogSummarySent(),
        expect: async () =>
            expect(await getBacklogSummaryState()).toMatchObject({
                initialBacklogNotified: true,
                initialNotifiedIds: ['t1_old'],
                summarySent: true,
            }),
    },
    {
        name: "the backlog summary's state keeps the install time and the first check's backlog",
        keys: 'backlog_summary',
        first: () => setBacklogSummaryInstalledAt(1700000000000),
        second: () => markBacklogInitialNotified(['t1_old']),
        expect: async () =>
            expect(await getBacklogSummaryState()).toMatchObject({
                installedAt: 1700000000000,
                initialNotifiedIds: ['t1_old'],
            }),
    },

    // The items caches (storage.ts addLocalStorageItems): every check's save,
    // and a follow's check, which runs beside the cycle's
    {
        name: "followed items' cache keeps what a follow's check and the cycle's check each save",
        keys: 'items_other',
        first: () => addLocalStorageItems({ t1_a: record('words a') }, 'other', false),
        second: () => addLocalStorageItems({ t1_b: record('words b') }, 'other', false),
        expect: () => expect(Object.keys(__getLocalStorage().items_other).sort()).toEqual(['t1_a', 't1_b']),
    },
    {
        name: "followed items' cache keeps the cycle's save and the popup's follow check's save",
        keys: 'items_other',
        page: '../../src/src/storage',
        first: () => addLocalStorageItems({ t1_a: record('words a') }, 'other', false),
        second: ({ page }) => page.addLocalStorageItems({ t1_b: record('words b') }, 'other', false),
        expect: () => expect(Object.keys(__getLocalStorage().items_other).sort()).toEqual(['t1_a', 't1_b']),
    },
    // ... and the first records of what a check read on the person's profile
    // pages (monitoring.ts checkOwnListOnPages), before its lookup
    {
        name: "the account's records keep the counts a check saves while an overlapping check gives its first records",
        keys: 'items_u_alice',
        first: () => addLocalStorageItems({ t1_a: { ...record('words a'), r: 2 } }, USER, true),
        second: () => addLocalStorageItems({ t1_a: record('a card a'), t1_b: record('a card b') }, USER, true, true),
        expect: () =>
            expect(__getLocalStorage().items_u_alice).toMatchObject({
                t1_a: { t: 'words a', r: 2 },
                t1_b: { t: 'a card b' },
            }),
    },

    // other_subscriptions: follow buttons (content scripts), the popup's
    // switches, the link menu (background), the followed items page
    {
        name: "following a comment and its post with the popup's two switches follows both",
        keys: 'other_subscriptions',
        first: callback(done => subscribeId('t1_a', done)),
        second: callback(done => subscribeId('t3_b', done)),
        expect: () =>
            expect(Object.keys(__getSyncStorage().other_subscriptions).sort()).toEqual(['t1_a', 't1_followed', 't3_b']),
    },
    {
        name: 'following one item from a page while another is unfollowed elsewhere keeps both changes',
        keys: 'other_subscriptions',
        page: '../../src/src/storage',
        first: callback(done => unsubscribeId('t1_followed', done)),
        second: ({ page }) => new Promise(resolve => page.subscribeId('t1_a', resolve)),
        expect: () => expect(Object.keys(__getSyncStorage().other_subscriptions)).toEqual(['t1_a']),
    },

    // user_subscriptions (storage.ts subscribeUser): Connect and install
    // (background), the link menu (background), reddit's pages (content script)
    {
        name: "an account followed from the link menu while a reddit page subscribes whoever's signed in",
        keys: 'user_subscriptions',
        page: '../../src/src/storage',
        first: callback(done => subscribeUser('bob', done, done)),
        second: ({ page }) => new Promise(resolve => page.subscribeUser('carol', resolve, resolve)),
        expect: () => expect(Object.keys(__getSyncStorage().user_subscriptions).sort()).toEqual([USER, 'bob', 'carol']),
    },

    // followed_post_ids: every follow (setCurrentStateForId: the popup, a
    // content script, the link menu) and the cycle's followed lookup
    // (followed-lookup.ts saveFollowedMaps)
    {
        name: "two follows from the link menu, each saving its comment's post",
        // A sign-in under way, so each follow saves and stops there, before its check
        local: { [VIEWER_CONNECT_KEY]: { started: Date.now(), mainUser: USER, main: [] } },
        keys: FOLLOWED_POST_IDS_KEY,
        first: () => setCurrentStateForId('t1_a', 'https://www.reddit.com/r/pics/comments/apost/t/a/'),
        second: () => setCurrentStateForId('t1_b', 'https://www.reddit.com/r/pics/comments/bpost/t/b/'),
        expect: () => expect(__getLocalStorage()[FOLLOWED_POST_IDS_KEY]).toEqual({ t1_a: 'apost', t1_b: 'bpost' }),
    },
    {
        name: "the cycle's followed lookup saving a post it found in the cache while the popup follows a comment",
        sync: { other_subscriptions: { t1_x: { t: NOW - 3600 }, t1_y: { t: NOW - 60 } } },
        local: { items_other: { t1_x: record('words x') } },
        setup: () => {
            __getLocalStorage().items_other.t1_x.p = 't3_xpost'
            fill([cookie('reddit_session', 'S1')])
            vi.stubGlobal('fetch', async url =>
                String(url).includes('/api/info.json') ? blockPage() : threadOf('t3_xpost', 't1_x'),
            )
        },
        // Its second read of the followed maps, as it saves them
        keys: FOLLOWED_POST_IDS_KEY,
        nth: 2,
        page: '../../src/src/monitoring',
        first: () => lookupItemsByID(['t1_x'], '', {}),
        second: ({ page }) => page.setCurrentStateForId('t1_y', 'https://www.reddit.com/r/pics/comments/ypost/t/y/'),
        expect: () => expect(__getLocalStorage()[FOLLOWED_POST_IDS_KEY]).toEqual({ t1_x: 'xpost', t1_y: 'ypost' }),
    },

    // Capability rests (request-gates.ts noteCapabilityRefused,
    // noteCapabilityWorked and dropRetiredRests)
    {
        name: "the capability rests keep a refusal of the thread reads and the api/info read's success",
        local: { [CAPABILITY_REST_KEY]: { api_info: rest() } },
        keys: CAPABILITY_REST_KEY,
        first: () => noteCapabilityRefused('thread_json', 'block page'),
        second: () => noteCapabilityWorked('api_info'),
        expect: () => expect(Object.keys(__getLocalStorage()[CAPABILITY_REST_KEY])).toEqual(['thread_json']),
    },
    {
        name: 'the capability rests keep a refusal a check notes while an update drops the retired rests',
        local: { [CAPABILITY_REST_KEY]: { legacy: rest() } },
        keys: CAPABILITY_REST_KEY,
        first: () => dropRetiredRests(),
        second: () => noteCapabilityRefused('thread_json', 'block page'),
        expect: () => expect(Object.keys(__getLocalStorage()[CAPABILITY_REST_KEY])).toEqual(['thread_json']),
    },

    // The account's status lists in sync storage: every check's save, a click
    // on a notification and the popup's rows (markThingAsSeen), a reveddit
    // page's items (markIDsAsSeenIfSubscribed)
    {
        name: "a click on the account's notification marks its items seen while the cycle's check records a removal",
        keys: mine.removed,
        first: () => background.clickNotification(`${USER}|1700000000000`),
        second: () => checkFindsRemoval('t1_new'),
        expect: () => {
            const removed = __getSyncStorage()[mine.removed]
            expect(Object.keys(removed).sort()).toEqual(['t1_new', 't1_old'])
            expect(removed.t1_old.u).toBe(false)
        },
    },
    {
        name: "the account's page on reveddit marks its items seen while the cycle's check records a removal",
        keys: mine.removed,
        page: '../../src/src/storage',
        first: ({ page }) =>
            new Promise(resolve =>
                page.markIDsAsSeenIfSubscribed(USER, true, { t1_old: NOW - 600 }, {}, {}, {}, resolve),
            ),
        second: () => checkFindsRemoval('t1_new'),
        expect: () => {
            const removed = __getSyncStorage()[mine.removed]
            expect(Object.keys(removed).sort()).toEqual(['t1_new', 't1_old'])
            expect(removed.t1_old.u).toBe(false)
        },
    },

    // A new account's lists: its check's first save, and the steps that start
    // whatever lists it doesn't have yet (storage.ts addMissingUserLists): a
    // subscribe, and the cycle's for whoever is signed in
    {
        name: 'a new account subscribed from a reddit page keeps the removal its first check saves meanwhile',
        keys: getObjectNamesForThing('bob', true).removed,
        first: callback(done => subscribeUser('bob', done, done)),
        second: () => checkFindsRemoval('t1_new', 'bob'),
        expect: () => {
            expect(Object.keys(__getSyncStorage()[getObjectNamesForThing('bob', true).removed])).toEqual(['t1_new'])
            expect(__getSyncStorage().user_subscriptions).toHaveProperty('bob')
        },
    },
    {
        name: 'the cycle starting the lists of an account just signed in keeps the removal a check saves meanwhile',
        setup: () => {
            fill([cookie('reddit_session', 'S1')])
            // Reddit says bob is signed in, and has nothing else to say
            vi.stubGlobal(
                'fetch',
                async () =>
                    new Response(JSON.stringify({ kind: 't2', data: { name: 'bob' } }), {
                        headers: { 'content-type': 'application/json' },
                    }),
            )
        },
        keys: getObjectNamesForThing('bob', true).removed,
        // After the cycle's read of all of sync storage
        nth: 2,
        first: () => checkForChanges(),
        second: () => checkFindsRemoval('t1_new', 'bob'),
        expect: () =>
            expect(Object.keys(__getSyncStorage()[getObjectNamesForThing('bob', true).removed])).toEqual(['t1_new']),
    },

    // The rate-limit backoff (storage.ts oneAtATime): a lookup that answered
    // clears a backoff that has run out, and a 429 starts one
    {
        name: "the backoff keeps a 429's hit that comes while a lookup clears the last one",
        local: { rate_limit_level: 2, rate_limit_until: Date.now() - 1000 },
        keys: 'rate_limit_until',
        first: () => clearRateLimitBackoff(),
        second: () => recordRateLimitHit(),
        expect: () => expect(__getLocalStorage().rate_limit_until).toBeGreaterThan(Date.now()),
    },
    {
        name: "the backoff keeps a 429 in the popup's follow lookup that comes while the cycle's lookup clears the last one",
        local: { rate_limit_level: 2, rate_limit_until: Date.now() - 1000 },
        keys: 'rate_limit_until',
        page: '../../src/src/storage',
        first: () => clearRateLimitBackoff(),
        second: ({ page }) => page.recordRateLimitHit(),
        expect: () => expect(__getLocalStorage().rate_limit_until).toBeGreaterThan(Date.now()),
    },

    // The cookie snapshot (reddit-cookies.ts's save queue)
    {
        name: "the cookie snapshot ends with the jar's last cookies when two saves overlap",
        setup: () => openRedditTab([cookie('reddit_session', 'S1')]),
        keys: 'stored_reddit_cookie_objects',
        first: () => storeRedditCookies(),
        second: () => {
            fill([cookie('reddit_session', 'S2')])
            return storeRedditCookies()
        },
        expect: () => expect(__getLocalStorage().stored_reddit_cookie_objects.map(c => c.value)).toEqual(['S2']),
    },
    {
        name: "a save stays, made while an update drops a private window's login from before it",
        local: { stored_reddit_cookie_objects: [cookie('reddit_session', 'P1', { storeId: '1' })] },
        setup: () => openRedditTab([cookie('reddit_session', 'S1')]),
        keys: 'stored_reddit_cookie_objects',
        first: () => dropPrivateSnapshot(),
        second: () => storeRedditCookies(),
        expect: () => expect(__getLocalStorage().stored_reddit_cookie_objects.map(c => c.value)).toEqual(['S1']),
    },

    // viewer_connect: a sign-in starts, saves its tab, and ends (viewer.ts)
    {
        name: 'a sign-in cancelled as its tab opens is over, and stays over once the start saves the tab',
        setup: () => {
            fill([cookie('reddit_session', 'S1')])
            browserMock.tabs.create = vi.fn(async () => ({ id: 7 }))
            browserMock.tabs.update = vi.fn(async () => ({}))
        },
        // The start's second read of the sign-in, to add the tab
        keys: VIEWER_CONNECT_KEY,
        nth: 2,
        first: () => startViewerConnect(USER),
        second: () => cancelViewerConnect('cancelled'),
        expect: () => expect(__getLocalStorage()).not.toHaveProperty(VIEWER_CONNECT_KEY),
    },

    // The www route memory (www-fetcher.ts getWwwHtmlFetcher): one lookup's
    // fetcher, whose kinds of page are fetched in parallel, merges each save
    // into what's stored
    {
        name: 'the www route memory keeps what a profile page and a post page, fetched at once, each learned',
        setup: async context => {
            vi.stubGlobal('fetch', async () => res(200, '<html><body>a page</body></html>'))
            context.fetcher = await getWwwHtmlFetcher()
        },
        keys: WWW_ROUTE_STATE_KEY,
        first: context => context.fetcher.fetchHtml('https://www.reddit.com/user/alice/comments/'),
        second: context => context.fetcher.fetchHtml('https://www.reddit.com/r/pics/comments/abc/t/'),
        expect: () => {
            const state = __getLocalStorage()[WWW_ROUTE_STATE_KEY]
            expect(state.profile?.served?.route).toBeDefined()
            expect(state.page?.served?.route).toBeDefined()
        },
    },
    // ... and two fetchers at once: a lookup's, and a clicked check's
    // (archive-check.ts), each saving inside oneAtATime
    {
        name: 'the www route memory keeps what a lookup and a clicked check, saving at once, each learned',
        setup: async context => {
            vi.stubGlobal('fetch', async () => res(200, '<html><body>a page</body></html>'))
            context.lookup = await getWwwHtmlFetcher()
            context.check = await getWwwHtmlFetcher({ kind: 'archive' })
        },
        keys: WWW_ROUTE_STATE_KEY,
        first: context => context.lookup.fetchHtml('https://www.reddit.com/user/alice/comments/'),
        second: context => context.check.fetchHtml('https://www.reddit.com/r/pics/comments/abc/comment/def/'),
        expect: () => {
            const state = __getLocalStorage()[WWW_ROUTE_STATE_KEY]
            expect(state.profile?.served?.route).toBeDefined()
            expect(state.archive?.served?.route).toBeDefined()
        },
    },
    // ... and the early tries, saved in the same turn. Each lookup makes one, by
    // the route whose 403 is 20 minutes old, while the others wait
    {
        name: 'the early tries keep those of two lookups that save at once',
        setup: async context => {
            const after403 = ago => ({ t: Date.now() - ago, until: Date.now() - ago + WWW_HARD_REFUSAL_MS })
            __getLocalStorage()[WWW_ROUTE_STATE_KEY] = {
                profile: {
                    routes: {
                        'background:reload': after403(20 * 60 * 1000),
                        'background:no-cache': after403(0),
                        'background:default': after403(0),
                    },
                },
            }
            vi.stubGlobal('fetch', async () => blockPage())
            context.lookup = await getWwwHtmlFetcher()
            context.other = await getWwwHtmlFetcher()
        },
        keys: WWW_EARLY_TRIES_KEY,
        first: context => context.lookup.fetchHtml('https://www.reddit.com/user/alice/comments/').catch(() => {}),
        second: context => context.other.fetchHtml('https://www.reddit.com/user/alice/comments/').catch(() => {}),
        expect: () =>
            expect(__getLocalStorage()[WWW_EARLY_TRIES_KEY]).toEqual([
                { t: expect.any(Number), loaded: false },
                { t: expect.any(Number), loaded: false },
            ]),
    },

    // The own list's refused checks in a row and the remembered list
    // (own-pages.ts): monitoring's check, which overlaps the next one when it
    // runs slow (monitoring_cycle_overlap)
    {
        name: 'the refused checks in a row count both of two checks that end at once',
        setup: () => fill([cookie('reddit_session', 'S1')]),
        local: { [OWN_LIST_REFUSALS_KEY]: { n: 3, since: 1000, why: '403' } },
        keys: OWN_LIST_REFUSALS_KEY,
        first: () => noteOwnListAnswer({ refused: '403' }),
        second: () => noteOwnListAnswer({ refused: '403' }),
        expect: () =>
            expect(__getLocalStorage()[OWN_LIST_REFUSALS_KEY]).toEqual({
                n: 5,
                since: 1000,
                why: '403',
                at: expect.any(Number),
            }),
    },
    {
        name: "the refused checks in a row keep a check's refusal that comes while an earlier check's good answer ends the count",
        setup: () => fill([cookie('reddit_session', 'S1')]),
        local: { [OWN_LIST_REFUSALS_KEY]: { n: 3, since: 1000, why: '403' } },
        keys: OWN_LIST_REFUSALS_KEY,
        first: () => noteOwnListAnswer(GOOD),
        second: () => noteOwnListAnswer({ refused: '404' }),
        expect: () => expect(__getLocalStorage()[OWN_LIST_REFUSALS_KEY]).toMatchObject({ n: 1, why: '404' }),
    },
    {
        name: "the remembered list keeps the account's id one check found and the items the next one found",
        local: { [ownListKey(USER)]: { id: '', items: [] } },
        keys: ownListKey(USER),
        first: () =>
            rememberOwnList(USER, [
                { name: 't1_a', author: USER, author_fullname: 't2_alice1', created_utc: NOW - 600, permalink: '/a/' },
            ]),
        second: () =>
            rememberOwnList(USER, [
                { name: 't1_b', author: USER, created_utc: NOW - 60, permalink: '/b/' },
                { name: 't1_a', author: USER, created_utc: NOW - 600, permalink: '/a/' },
            ]),
        expect: () =>
            expect(__getLocalStorage()[ownListKey(USER)]).toEqual({
                id: 't2_alice1',
                items: [
                    { name: 't1_b', created_utc: NOW - 60, permalink: '/b/' },
                    { name: 't1_a', created_utc: NOW - 600, permalink: '/a/' },
                ],
                marks: true,
            }),
    },

    // Which login a Reddit page last spoke for (background.ts notePageLogin):
    // two pages at once as the browser's login changes, one of them made for the
    // account before
    {
        name: 'a page made for the account before heard as the first of the new account settles whose login it is',
        local: { last_logged_in_user: USER, page_login: { login: 'the one before', settled: true } },
        keys: 'page_login',
        first: () => background.send({ action: PAGE_LOGIN, user: USER }),
        second: () => background.send({ action: PAGE_LOGIN, user: 'bob' }),
        expect: () =>
            expect(__getLocalStorage()).toMatchObject({ last_logged_in_user: 'bob', page_login: { settled: true } }),
    },

    // The own list again: a check on the profile pages keeps it up to date
    // from what they show (own-pages.ts readOwnPages), in the same turn as
    // the JSON's check keeps it, which a check that overlaps can be
    {
        name: "the own list a check on the profile pages adds to while an overlapping check keeps the JSON's",
        setup: () => {
            fill([cookie('reddit_session', 'S1')])
            const frame = (feed, route) =>
                `<html><body><shreddit-app routeName="${route}" user-logged-in="true" logged-in-user-id="t2_alice1">` +
                `<shreddit-app-attrs logged-in-username="${USER}"></shreddit-app-attrs>${feed}</shreddit-app></body></html>`
            const card = id =>
                profileComment(id, {
                    author: USER,
                    authorId: 't2_alice1',
                    reader: 't2_alice1',
                    created: '2026-12-01T00:00:00.000000+0000',
                })
            vi.stubGlobal('fetch', async url =>
                res(
                    200,
                    String(url).includes('/comments/')
                        ? frame(profileFeed([card('t1_c'), card('t1_b')]), 'profile_comments')
                        : frame('<shreddit-feed><div id="empty-feed-content"></div></shreddit-feed>', 'profile_posts'),
                    'text/html',
                ),
            )
        },
        local: { last_logged_in_user: USER, [ownListKey(USER)]: { id: 't2_alice1', items: [] } },
        keys: ownListKey(USER),
        first: () =>
            rememberOwnList(USER, [
                { name: 't1_b', author: USER, created_utc: NOW - 600, permalink: '/r/pics/comments/abc123/a_title/b/' },
            ]),
        second: () =>
            readOwnPages({
                user: USER,
                reads: 0,
                counting: new Set(),
                records: {},
                stillGo: async () => true,
            }),
        expect: () =>
            expect(__getLocalStorage()[ownListKey(USER)].items.map(item => [item.name, !!item.fromPage])).toEqual([
                ['t1_c', true],
                ['t1_b', false],
            ]),
    },

    // The own list's marks of what a view lists (own-pages.ts noteListed,
    // review 5's N1), written by a check's lookup while an overlapping check
    // keeps the list from the profile pages
    {
        name: "the own list keeps the logged-out view's mark while an overlapping check on the profile pages adds to it",
        setup: () => {
            fill([cookie('reddit_session', 'S1')])
            const frame = (feed, route) =>
                `<html><body><shreddit-app routeName="${route}" user-logged-in="true" logged-in-user-id="t2_alice1">` +
                `<shreddit-app-attrs logged-in-username="${USER}"></shreddit-app-attrs>${feed}</shreddit-app></body></html>`
            const card = id =>
                profileComment(id, {
                    author: USER,
                    authorId: 't2_alice1',
                    reader: 't2_alice1',
                    created: '2026-12-01T00:00:00.000000+0000',
                })
            vi.stubGlobal('fetch', async url =>
                res(
                    200,
                    String(url).includes('/comments/')
                        ? frame(profileFeed([card('t1_c'), card('t1_b')]), 'profile_comments')
                        : frame('<shreddit-feed><div id="empty-feed-content"></div></shreddit-feed>', 'profile_posts'),
                    'text/html',
                ),
            )
        },
        local: {
            last_logged_in_user: USER,
            [ownListKey(USER)]: {
                id: 't2_alice1',
                items: [
                    {
                        name: 't1_b',
                        created_utc: Math.floor(Date.parse('2026-12-01') / 1000),
                        permalink: '/r/pics/comments/abc123/a_title/b/',
                        fromPage: true,
                    },
                ],
            },
        },
        keys: ownListKey(USER),
        first: () => noteListed(USER, ['t1_b']),
        second: () =>
            readOwnPages({
                user: USER,
                reads: 0,
                counting: new Set(),
                records: {},
                stillGo: async () => true,
            }),
        expect: () =>
            expect(
                __getLocalStorage()[ownListKey(USER)].items.map(item => [item.name, !!item.fromPage, !!item.listedOut]),
            ).toEqual([
                ['t1_c', true, false],
                ['t1_b', true, true],
            ]),
    },
    // Whether a community is private no more, written by a lookup too
    // (own-pages.ts noteOpened)
    {
        name: 'the own list keeps that a community has opened while an overlapping check marks what it lists',
        local: {
            last_logged_in_user: USER,
            [ownListKey(USER)]: {
                id: '',
                items: [
                    {
                        name: 't1_b',
                        created_utc: Math.floor(Date.parse('2026-12-01') / 1000),
                        permalink: '/r/pics/comments/abc123/a_title/b/',
                        subreddit_type: 'private',
                    },
                ],
            },
        },
        keys: ownListKey(USER),
        first: () => noteOpened(USER, ['t1_b']),
        second: () => noteListed(USER, ['t1_b']),
        expect: () =>
            expect(__getLocalStorage()[ownListKey(USER)].items).toEqual([
                expect.objectContaining({ name: 't1_b', opened: true, listedOut: true }),
            ]),
    },

    // personal_archive (storage.ts setArchiveSettings): the options page's
    // controls, the invites on the popup and the what's-new page, and the
    // background's Clear
    {
        name: "the archive turned on from the popup's invite while the options page picks how long it keeps copies",
        local: { [ARCHIVE_SETTINGS_KEY]: { on: false, days: 30, resetAt: 0 } },
        keys: ARCHIVE_SETTINGS_KEY,
        page: '../../src/src/storage',
        first: () => setArchiveSettings({ days: 7 }),
        second: ({ page }) => page.setArchiveSettings({ on: true }),
        expect: () =>
            expect(__getLocalStorage()[ARCHIVE_SETTINGS_KEY]).toEqual({
                on: true,
                days: 7,
                resetAt: 0,
                profiles: false,
                watchNotify: true,
            }),
    },
    {
        name: "the archive's copies cleared from the options page while another options page picks the days",
        local: { [ARCHIVE_SETTINGS_KEY]: { on: true, days: 90, resetAt: 0 } },
        keys: ARCHIVE_SETTINGS_KEY,
        page: '../../src/src/storage',
        first: () =>
            background.send({ action: 'archive-clear' }, { url: 'chrome-extension://fakeid/src/options.html' }),
        second: ({ page }) => page.setArchiveSettings({ days: 7 }),
        expect: () => {
            const settings = __getLocalStorage()[ARCHIVE_SETTINGS_KEY]
            expect(settings).toMatchObject({ on: true, days: 7 })
            expect(settings.resetAt).toBeGreaterThan(0)
        },
    },
]

// --- Running it ---

let background
const savedTabs = { ...browserMock.tabs }

beforeAll(async () => {
    background = await loadBackground()
    _followedTiming.delayMs = 0
})

beforeEach(() => {
    held = null
    fill([])
    _resetLoggedInFetchState()
    for (const area of [
        browserMock.storage.local,
        browserMock.storage.sync,
        chrome.storage.local,
        chrome.storage.sync,
    ]) {
        holdingReads(area)
    }
})

afterEach(() => {
    held = null
    delete browserMock.tabs.create
    delete browserMock.tabs.update
    Object.assign(browserMock.tabs, savedTabs)
    chrome.extension.inIncognitoContext = false
})

// The keys each set or remove names, in both areas, as chrome.* and browser.* write them
const keysWritten = areas => {
    const keys = new Set()
    for (const area of areas) {
        for (const method of ['set', 'remove']) {
            const write = area[method]
            vi.spyOn(area, method).mockImplementation((items, ...rest) => {
                for (const key of method === 'set' ? Object.keys(items) : [].concat(items)) keys.add(key)
                return write.call(area, items, ...rest)
            })
        }
    }
    return keys
}
const SYNC_AREAS = () => [browserMock.storage.sync, chrome.storage.sync]
const LOCAL_AREAS = () => [browserMock.storage.local, chrome.storage.local]

const startRow = async row => {
    __resetStorage({ ...SYNC, ...row.sync }, row.local ?? {})
    const context = {}
    await row.setup?.(context)
    if (row.page) context.page = await inPage(row.page)
    return context
}

describe('two writes of one object at once both survive', () => {
    it.each(overlaps)('$name', async row => {
        const context = await startRow(row)
        await overlap({
            keys: row.keys,
            nth: row.nth,
            first: () => row.first(context),
            second: () => row.second(context),
        })
        await row.expect()
    })
})

// So a row above can only fail for the overlap: each change shows once the
// two writers run one after the other. The options are written by the
// options page alone (updateOptions), so none of these writers may write them.
describe('the same two writes one after the other', () => {
    it.each(overlaps)('$name', async row => {
        const context = await startRow(row)
        const synced = keysWritten(SYNC_AREAS())
        await row.first(context)
        await turns()
        await row.second(context)
        await turns()
        await row.expect()
        expect(synced).not.toContain('options')
    })
})

// What only the background's checks keep: the www route memory, its early
// tries, the page verdicts, the failure streaks, the profile control, the
// profile's older pages, the second account's verdicts and its sign-in, and
// the cookie snapshot. One check runs at a time (rule_check_cycles), so each is
// written in sequence, except the www route memory, which a clicked check's
// fetcher saves too, one save at a time (the row above). The logged-out reads'
// cookies are the background's alone too: it holds them in memory and saves
// them, and a page only reads their marker (public-cookies.ts). So are what
// monitoring's login check last found and the personal archive's check rests
// and gated communities (archive-check.ts), which one check at a time writes,
// and the own pages' state and the mark that checks go through them
// (own-pages.ts), with each own tab's failures in a row, and their items' own
// pages' (lookup-status.ts), and the second account's pages' state and their
// verdicts (viewer-lookup.ts).
const BACKGROUND_ONLY = [
    OWN_PAGES_KEY,
    OWN_PAGES_ON_KEY,
    'own_comments_tab_failures',
    'own_posts_tab_failures',
    'own_item_page_failures',
    'viewer_pages',
    'viewer_page_verdicts',
    VIEWER_REST_KEY,
    'account_suspension',
    LOGIN_SEEN_KEY,
    CHECK_REST_VIEWER_KEY,
    CHECK_REST_LOGIN_KEY,
    CHECK_GATED_KEY,
    WWW_ROUTE_STATE_KEY,
    WWW_EARLY_TRIES_KEY,
    PUBLIC_COOKIES_KEY,
    'www_post_page_verdicts',
    'www_absent_item_verdicts',
    'www_detect_consecutive_failures',
    'www_detect_tab_failures',
    'absent_verify_consecutive_failures',
    'check_consecutive_failures',
    'own_items_check',
    'posts_tab_unreadable_consecutive',
    'comments_tab_unreadable_consecutive',
    'public_view_unreadable_since',
    'profile_pagination_consecutive_shortfalls',
    'login_detect_consecutive_failures',
    'viewer_lookup_consecutive_failures',
    'viewer_thread_consecutive_failures',
    'viewer_item_verdicts',
    'public_profile_control',
    OLDER_PAGES_KEY,
    `public_live_u_${USER}`,
    'stored_reddit_cookie_objects',
    VIEWER_CONNECT_KEY,
]

describe('objects only one context writes', () => {
    // The popup's follow switch runs its own lookup, in the popup (a content
    // script's goes through the background)
    it("a follow's lookup in the popup writes none of what only the background's checks keep", async () => {
        __resetStorage(
            { ...SYNC, other_subscriptions: { t1_x: { t: NOW } } },
            {
                items_other: { t1_x: { ...record('words x'), p: 't3_xpost' } },
                // The background's logged-out cookies, whose marker the page reads
                [PUBLIC_COOKIES_KEY]: { token: 'ab'.repeat(16), cookies: [] },
            },
        )
        fill([cookie('reddit_session', 'S1')])
        vi.stubGlobal('fetch', async url =>
            String(url).includes('/api/info.json') ? blockPage() : threadOf('t3_xpost', 't1_x'),
        )
        const written = keysWritten(LOCAL_AREAS())
        const page = await inPage('../../src/src/requests')
        const found = await page.lookupItemsByID(['t1_x'], '', {})
        expect(found.map(item => item.data.name)).toEqual(['t1_x'])
        expect(written.size).toBeGreaterThan(0)
        expect([...written].filter(key => BACKGROUND_ONLY.includes(key))).toEqual([])
    })

    // A sign-in sets aside and puts back the normal windows' cookies, so only
    // the normal windows' copy of the extension writes viewer_connect: Chrome
    // and Edge's incognito copy (incognito: 'split') shares its storage

    it("the incognito copy doesn't start, end, finish or recover a sign-in", async () => {
        const pending = { started: Date.now() - 20 * 60 * 1000, mainUser: USER, main: [], tabId: 7 }
        __resetStorage(SYNC, { [VIEWER_CONNECT_KEY]: pending })
        vi.stubGlobal('__BUILT_FOR__', 'chrome')
        chrome.extension.inIncognitoContext = true
        expect(await startViewerConnect(USER)).toEqual({ ok: false, error: 'incognito' })
        await cancelViewerConnect('cancelled')
        await finishViewerConnect(async () => 'helper', 'not_signed_in')
        await recoverViewerConnect(async () => 'helper')
        expect(__getLocalStorage()[VIEWER_CONNECT_KEY]).toEqual(pending)
    })

    // The login saved is the normal windows' too, and so is a warning that no one is
    // signed in (reddit-cookies.ts, background.ts recoverIfDegraded)
    it("the incognito copy doesn't save its windows' login, put the saved one back or end the warning", async () => {
        const kept = { stored_reddit_cookie_objects: [cookie('reddit_session', 'S1')], error_status: 'needs_user' }
        __resetStorage(SYNC, kept)
        vi.stubGlobal('__BUILT_FOR__', 'chrome')
        chrome.extension.inIncognitoContext = true
        const reddit = vi.fn(async () => json(200, { data: { name: 'carol' } }))
        vi.stubGlobal('fetch', reddit)
        const written = keysWritten([...SYNC_AREAS(), ...LOCAL_AREAS()])
        const login = cookie('reddit_session', 'P1')
        for (const cookies of [[login], []]) {
            openRedditTab(cookies)
            background.pageLoaded(REDDIT_TAB.id, REDDIT_TAB.url)
            background.cookieChanged({ removed: !cookies.length, cause: 'explicit', cookie: login })
            await background.send({ action: 'store-reddit-cookies' })
            await rehydrateStoredRedditCookies()
            await turns()
            expect([...jar.values()]).toEqual(cookies)
        }
        expect([...written]).toEqual([])
        expect(__getLocalStorage()).toMatchObject(kept)
        expect(reddit).not.toHaveBeenCalled()
    })

    // Both copies write the saved log, which outlives a private window. A Firefox
    // private window's lookups stay out of it too (tab_login.test.js).
    it.each([
        ["the incognito copy doesn't save", true, 0],
        ["the normal windows' copy saves", false, 1],
    ])('%s the name of an account that reveddit.com looked up and Reddit has none of', async (_, isPrivate, lines) => {
        __resetStorage(SYNC, {})
        await clearDiagLog()
        fill([cookie('reddit_session', 'P1')])
        vi.stubGlobal('__BUILT_FOR__', 'chrome')
        chrome.extension.inIncognitoContext = isPrivate
        vi.stubGlobal('fetch', async () => json(404, { message: 'Not Found', error: 404 }))
        const url = 'https://www.reddit.com/user/someone/about.json'
        const answer = await background.send({ action: 'bridge-fetch', url }, FROM_PAGE)
        expect(answer).toMatchObject({ ok: false, status: 404 })
        expect((await getDiagEntries()).filter(({ m }) => m.includes('someone'))).toHaveLength(lines)
    })
})

// A content script runs in reddit's or reveddit's origin, which doesn't share
// the extension's locks. So it writes none of these objects itself: each write
// goes to the background (storage.ts byBackground), which makes it in turn with
// the background's and the extension pages' writes.
const PAGE = { protocol: 'https:', hostname: 'www.reveddit.com', href: `https://www.reveddit.com/user/${USER}/` }
const FROM_PAGE = { tab: { id: 9, url: PAGE.href }, url: PAGE.href }
const pageWrites = [
    {
        name: "the follow button's follow",
        write: () => new Promise(resolve => subscribeId('t1_a', resolve)),
        expect: () => expect(__getSyncStorage().other_subscriptions).toHaveProperty('t1_a'),
    },
    {
        name: 'the unfollow button',
        write: () => new Promise(resolve => unsubscribeId('t1_followed', resolve)),
        expect: () => expect(__getSyncStorage().other_subscriptions).not.toHaveProperty('t1_followed'),
    },
    {
        name: "a reddit page subscribing whoever's signed in",
        write: () => new Promise(resolve => subscribeUser('carol', resolve, resolve)),
        expect: () => expect(__getSyncStorage().user_subscriptions).toHaveProperty('carol'),
    },
    {
        name: "the follow button's words, on the record of a comment reddit gives as removed",
        local: { items_other: { t1_followed: record('[removed]') } },
        write: () => keepPageText('t1_followed', 'the words it recovered'),
        expect: () => expect(__getLocalStorage().items_other.t1_followed.t).toBe('the words it recovered'),
    },
    {
        name: "the follow's post, and its first check",
        // A sign-in under way, so the check stops once the post is saved
        local: { [VIEWER_CONNECT_KEY]: { started: Date.now(), mainUser: USER, main: [] } },
        write: () => setCurrentStateForId('t1_a', 'https://www.reveddit.com/v/pics/comments/apost/t/a/'),
        expect: () => expect(__getLocalStorage()[FOLLOWED_POST_IDS_KEY]).toEqual({ t1_a: 'apost' }),
    },
    {
        name: "the account's page on reveddit marking its items seen",
        write: () =>
            new Promise(resolve =>
                markIDsAsSeenIfSubscribed(USER, true, { t1_old: String(NOW - 600) }, {}, {}, {}, resolve),
            ),
        expect: () => expect(__getSyncStorage()[mine.removed].t1_old.u).toBe(false),
    },
]

describe('what a content script writes, the background makes', () => {
    it.each(pageWrites)('$name', async row => {
        __resetStorage(SYNC, row.local ?? {})
        const extension = globalThis.location
        const asked = []
        vi.spyOn(browserMock.runtime, 'sendMessage').mockImplementation(
            message => new Promise(answer => asked.push({ message, answer })),
        )
        const written = keysWritten([...SYNC_AREAS(), ...LOCAL_AREAS()])
        vi.stubGlobal('location', PAGE)
        const done = row.write()
        await turns()
        expect(asked.map(({ message }) => message.action)).toEqual([PAGE_WRITE])
        expect([...written]).toEqual([])
        // In the background
        vi.stubGlobal('location', extension)
        const [{ message, answer }] = asked
        answer(await background.send(message, FROM_PAGE))
        await done
        await turns()
        await row.expect()
    })

    it("refuses a write it doesn't take, or arguments its pages don't send", async () => {
        __resetStorage(SYNC, {})
        const written = keysWritten([...SYNC_AREAS(), ...LOCAL_AREAS()])
        for (const [write, args] of [
            ['updateOptions', [{}]],
            ['constructor', []],
            ['subscribeId', ['options']],
            ['subscribeUser', ['two words']],
            ['keepPageText', ['t1_followed', { t: 'words' }]],
            ['setCurrentStateForId', ['t1_a', 'javascript:alert(1)']],
            ['markIDsAsSeenIfSubscribed', [USER, true, { options: 1 }, {}, {}, {}]],
            ['subscribeId', 't1_a'],
        ]) {
            expect(await background.send({ action: PAGE_WRITE, write, args }, FROM_PAGE)).toEqual({
                ok: false,
                error: 'forbidden',
            })
        }
        expect([...written]).toEqual([])
    })
})
