// Clicks the background answers, as built for Firefox, whose background page
// has a window: on its notifications, on the options link it puts on reddit's
// pages, and the popup's and the welcome page's Connect. Also what an update
// clears.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import browserMock, { __resetStorage, __getSyncStorage, __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { cookie, fill } from '../mocks/cookies.js'
import { refusing, res } from '../mocks/responses.js'
import { getDiagEntries } from '../mocks/diag-entries.js'
import { ALARM_NAME } from '../../src/src/common'
import { clearDiagLog } from '../../src/src/diaglog'
import { _resetLoggedInFetchState } from '../../src/src/logged-in-fetch'
import { checkForChanges } from '../../src/src/monitoring'
import { getSeenRelease } from '../../src/src/news'
import { REPORT_DETAILS } from '../../src/src/report'

// The check a Connect starts
vi.mock('../../src/src/monitoring', async importOriginal => ({ ...(await importOriginal()), checkForChanges: vi.fn() }))

let background

beforeAll(async () => {
    background = await loadBackground()
})

beforeEach(() => {
    __resetStorage({
        options: {},
        user_subscriptions: {
            someuser: true,
            test: true,
            subscribe_failed: true,
            backlog_summary: true,
            foo_backlog: true,
            other: true,
        },
        other_subscriptions: { t1_z: { t: 1 } },
        removed_u_foo_backlog: { t1_x: { c: 1700000000, u: true } },
        removed_u_other: { t1_y: { c: 1700000000, u: true } },
        removed_other: { t1_z: { c: 1700000000, u: true } },
    })
    vi.spyOn(browserMock.storage.sync, 'set')
    vi.spyOn(chrome.tabs, 'create')
    vi.spyOn(chrome.notifications, 'clear')
})

// Long enough for the click's storage reads and tab opening to run
const settle = () => new Promise(resolve => setTimeout(resolve, 0))

describe('a notification click', () => {
    it.each([
        ["the note that a link couldn't be followed", 'reveddit:subscribe_failed|1700000000000'],
        ["the popup's test notification", 'reveddit:test|1700000000000'],
        ["any other of the extension's own", 'reveddit:anything_new|1700000000000'],
        ["a watch's naming no one Reddit could name", 'reveddit:watch:not a name|1700000000000'],
    ])('on %s only closes it', async (_, id) => {
        background.clickNotification(id)
        await settle()
        expect(chrome.notifications.clear).toHaveBeenCalledWith(id)
        expect(browserMock.storage.sync.set).not.toHaveBeenCalled()
        expect(chrome.tabs.create).not.toHaveBeenCalled()
    })

    // An account's notification is named for it, whatever its name is. History
    // opens at what was unseen, if anything.
    it.each([
        ['someuser', ''],
        ['test', ''],
        ['subscribe_failed', ''],
        ['backlog_summary', ''],
        ['foo_backlog', '?u=foo_backlog&at=t1_x'],
        ['other', '?u=other&at=t1_y'],
    ])("on u/%s's opens its history", async (user, at) => {
        background.clickNotification(`${user}|1700000000000`)
        await settle()
        expect(chrome.tabs.create).toHaveBeenCalledWith(
            expect.objectContaining({ url: chrome.runtime.getURL(`src/history.html${at}`) }),
        )
    })

    it("on u/foo_backlog's marks that account's items seen", async () => {
        background.clickNotification('foo_backlog|1700000000000')
        await settle()
        const saved = browserMock.storage.sync.set.mock.calls.at(-1)?.[0]
        expect(saved?.removed_u_foo_backlog?.t1_x?.u).toBe(false)
    })

    it("on followed items' opens History at them and marks them seen, apart from u/other's", async () => {
        __getLocalStorage().pending_notifications = { 'reveddit:followed': {}, other: {} }
        background.clickNotification('reveddit:followed|1700000000000')
        await settle()
        expect(chrome.tabs.create).toHaveBeenCalledWith(
            expect.objectContaining({ url: chrome.runtime.getURL('src/history.html?at=t1_z') }),
        )
        expect(__getSyncStorage().removed_other.t1_z.u).toBe(false)
        expect(__getSyncStorage().removed_u_other.t1_y.u).toBe(true)
        expect(Object.keys(__getLocalStorage().pending_notifications)).toEqual(['other'])
    })

    it('keeps what a check saved after the click read storage', async () => {
        const get = chrome.storage.sync.get
        vi.spyOn(chrome.storage.sync, 'get').mockImplementationOnce((keys, callback) =>
            get(keys, read => {
                // A check of followed items finds a removal
                Object.assign(__getSyncStorage(), {
                    removed_other: { t1_z: { c: 1700000000, u: true }, t1_new: { c: 1700000000, u: true } },
                    changes_other: [{ i: 't1_new', g: 1, o: 1700000000 }],
                })
                callback(read)
            }),
        )
        __getSyncStorage().changes_other = []
        background.clickNotification('foo_backlog|1700000000000')
        await settle()
        expect(__getSyncStorage().removed_u_foo_backlog.t1_x.u).toBe(false)
        expect(Object.keys(__getSyncStorage().removed_other)).toEqual(['t1_z', 't1_new'])
        expect(__getSyncStorage().changes_other).toHaveLength(1)
    })

    // A watched person's removals (archive-watch.ts), whatever their name
    it.each(['SomeOne', 'other', 'backlog_summary'])("on a watch's of u/%s opens their removals", async name => {
        background.clickNotification(`reveddit:watch:${name}|1700000000000`)
        await settle()
        expect(chrome.notifications.clear).toHaveBeenCalledWith(`reveddit:watch:${name}|1700000000000`)
        expect(chrome.tabs.create).toHaveBeenCalledWith(
            expect.objectContaining({ url: chrome.runtime.getURL(`src/removals.html?u=${name}`) }),
        )
        expect(browserMock.storage.sync.set).not.toHaveBeenCalled()
    })

    // It counts locks too
    it('on the notice of older finds opens all of history', async () => {
        background.clickNotification('reveddit:backlog_summary|1700000000000')
        await settle()
        expect(chrome.tabs.create).toHaveBeenCalledWith(
            expect.objectContaining({ url: chrome.runtime.getURL('src/history.html') }),
        )
    })
})

// The form keeps a report's details for a reload (content-revddit-start.ts)
it("a click that clears the log takes a report's copy of it too", async () => {
    __getLocalStorage()[REPORT_DETAILS] = { l: 'reveddit real-time diagnostic log' }
    expect(await background.send({ action: 'clear-diag-log' })).toEqual({ ok: true })
    expect(__getLocalStorage()).not.toHaveProperty(REPORT_DETAILS)
})

// Else its log would outlive the log itself, for someone who never sends another
it('the check forgets the details a report left once its form no longer takes them', async () => {
    const left = minutes => ({ l: 'the log', t: Date.now() + minutes * 60 * 1000 })
    for (const [details, stays] of [
        [left(-4), true],
        [left(-6), false],
        [left(6), false],
    ]) {
        __getLocalStorage()[REPORT_DETAILS] = details
        background.alarm(ALARM_NAME)
        await settle()
        expect(REPORT_DETAILS in __getLocalStorage()).toBe(stays)
    }
})

// The popup's Connect, which the welcome page polls with quiet set
describe('a Connect', () => {
    const diagLines = async () => (await getDiagEntries()).map(entry => entry.m)
    const refusedLines = ['www', 'old'].map(
        host => `getLoggedinUser direct fetch failed (https://${host}.reddit.com/api/me.json): status 403`,
    )

    beforeEach(async () => {
        fill([])
        _resetLoggedInFetchState()
        await clearDiagLog()
        checkForChanges.mockClear()
    })

    it('sends nothing while a second account signs in', async () => {
        const fetch = vi.spyOn(globalThis, 'fetch')
        __getLocalStorage().viewer_connect = { started: Date.now(), mainUser: 'someuser', main: [] }
        expect(await background.send({ action: 'try-reconnect', quiet: true })).toEqual({
            success: false,
            indeterminate: true,
            reason: 'a second account is signing in',
        })
        delete __getLocalStorage().viewer_connect
        // No login cookie, so nobody, without asking reddit, which the welcome
        // page's pace goes by
        expect(await background.send({ action: 'try-reconnect', quiet: true })).toEqual({
            success: false,
            indeterminate: false,
            unasked: true,
        })
        expect(fetch).not.toHaveBeenCalled()
    })

    it("that's quiet keeps a miss out of the stored log, for the console only", async () => {
        fill([cookie('reddit_session', 'S1')])
        vi.stubGlobal('fetch', vi.fn(refusing()))
        const console = vi.spyOn(globalThis.console, 'log')
        expect(await background.send({ action: 'try-reconnect', quiet: true })).toMatchObject({ indeterminate: true })
        expect(await diagLines()).toEqual([])
        expect(console.mock.calls.map(([line]) => line)).toEqual(expect.arrayContaining(refusedLines))
    })

    it("that isn't quiet logs a miss as before", async () => {
        fill([cookie('reddit_session', 'S1')])
        vi.stubGlobal('fetch', vi.fn(refusing()))
        expect(await background.send({ action: 'try-reconnect' })).toMatchObject({ indeterminate: true })
        expect(await diagLines()).toEqual(refusedLines)
    })

    // A reinstall keeps the synced subscription, so subscribing the user fails
    it.each([
        ['a new install', {}],
        ['a reinstall', { alice: true }],
    ])('after %s subscribes the user, names them, clears the warning and checks at once', async (_, subscribed) => {
        fill([cookie('reddit_session', 'S1')])
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => res(200, JSON.stringify({ data: { name: 'alice' } }))),
        )
        __getSyncStorage().user_subscriptions = subscribed
        __getLocalStorage().error_status = 'needs_user'
        expect(await background.send({ action: 'try-reconnect', quiet: true })).toEqual({
            success: true,
            user: 'alice',
        })
        expect(__getSyncStorage().user_subscriptions).toEqual({ alice: true })
        expect(__getLocalStorage().last_logged_in_user).toBe('alice')
        expect(__getLocalStorage()).not.toHaveProperty('error_status')
        expect(checkForChanges).toHaveBeenCalledTimes(1)
    })

    // The welcome page polls this on its own, so a warning only a check can
    // settle mustn't go with a login it found
    it.each(['login_required', 'profile_publicly_empty', 'checks_failing'])(
        'leaves %s, which signing in does nothing for',
        async status => {
            fill([cookie('reddit_session', 'S1')])
            vi.stubGlobal(
                'fetch',
                vi.fn(async () => res(200, JSON.stringify({ data: { name: 'alice' } }))),
            )
            __getLocalStorage().error_status = status
            expect(await background.send({ action: 'try-reconnect', quiet: true })).toEqual({
                success: true,
                user: 'alice',
            })
            expect(__getLocalStorage().error_status).toBe(status)
            expect(checkForChanges).toHaveBeenCalledTimes(1)
        },
    )
})

describe("the options link on reddit's pages", () => {
    it('opens the options page and leaves the background page open', async () => {
        const close = vi.fn()
        vi.stubGlobal('window', { close })
        chrome.runtime.openOptionsPage = vi.fn()
        expect(await background.send({ action: 'open-options' })).toEqual({ response: 'done' })
        expect(chrome.runtime.openOptionsPage).toHaveBeenCalledTimes(1)
        expect(close).not.toHaveBeenCalled()
    })
})

describe('an install', () => {
    // Its popup had a card for the release, and a page of changes to things they'd never seen
    it('counts the release it brings as looked at, as nothing is new to someone who has just come', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout'] })
        try {
            background.install({ reason: 'install' })
            await vi.advanceTimersByTimeAsync(0)
        } finally {
            vi.useRealTimers()
        }
        expect(await getSeenRelease()).toBe(chrome.runtime.getManifest().version)
    })
})

describe('an update', () => {
    it('drops what older versions kept under names it no longer reads', async () => {
        Object.assign(__getLocalStorage(), {
            oldest_date_other: 1700000000,
            pending_notifications: { other: { count: 1 }, someuser: { count: 1 } },
        })
        background.install({ reason: 'update', previousVersion: '0.0.5.29' })
        await settle()
        expect(__getLocalStorage()).not.toHaveProperty('oldest_date_other')
        expect(Object.keys(__getLocalStorage().pending_notifications)).toEqual(['someuser'])
    })

    it("from 0.0.5.37 or earlier drops the legacy pages and the client id's rest, and keeps what is still read", async () => {
        const rest = { refusals: 1, until: Date.now() + 3600 * 1000, since: 1 }
        Object.assign(__getLocalStorage(), {
            pending_post_lookups: ['t3_a'],
            pending_post_attempts: { t3_a: 1 },
            pending_post_progress: { processed: 1, total: 2 },
            dev_simulate_endpoint_deprecation: true,
            capability_rest: { legacy: rest, legacy_info: rest, oauth: rest, api_info: rest },
            pending_notifications: { someuser: { count: 1 } },
        })
        __getSyncStorage().options = { interval: 5, custom_clientid: 'mine', monitor_quarantined: true }
        background.install({ reason: 'update', previousVersion: '0.0.5.37' })
        await settle()
        const local = __getLocalStorage()
        for (const key of ['pending_post_lookups', 'pending_post_attempts', 'pending_post_progress', 'dev_simulate_endpoint_deprecation']) {
            expect(local).not.toHaveProperty(key)
        }
        expect(Object.keys(local.capability_rest)).toEqual(['api_info'])
        expect(Object.keys(local.pending_notifications)).toEqual(['someuser'])
        // only the options page writes options, and its next save drops them
        expect(__getSyncStorage().options).toEqual({ interval: 5, custom_clientid: 'mine', monitor_quarantined: true })
    })

    it('from a version that has none of them leaves the rests alone', async () => {
        const rest = { refusals: 1, until: Date.now() + 3600 * 1000, since: 1 }
        __getLocalStorage().capability_rest = { legacy: rest }
        background.install({ reason: 'update', previousVersion: '0.0.5.38' })
        await settle()
        expect(Object.keys(__getLocalStorage().capability_rest)).toEqual(['legacy'])
    })

    // Chrome names a private window's cookie store 1, and the normal windows' 0
    it.each([
        ['drops the login of a private window', '1', undefined],
        ['keeps the login of the normal windows', '0', [cookie('reddit_session', 'S1')]],
    ])('from 0.0.6.8 or earlier %s, where that was the last saved', async (_, storeId, left) => {
        __getLocalStorage().stored_reddit_cookie_objects = [cookie('reddit_session', 'S1', { storeId })]
        background.install({ reason: 'update', previousVersion: '0.0.6.8' })
        await settle()
        expect(__getLocalStorage().stored_reddit_cookie_objects).toEqual(left)
    })

    // An account named other has the name followed items once had
    it("from a version that wrote none keeps u/other's pending notification", async () => {
        __getLocalStorage().pending_notifications = { other: { count: 1 }, someuser: { count: 1 } }
        background.install({ reason: 'update', previousVersion: '0.0.5.32' })
        await settle()
        expect(Object.keys(__getLocalStorage().pending_notifications)).toEqual(['other', 'someuser'])
    })

    // A release the user chose to announce comes as NEW on the icon, which leads
    // to the popup. No tab opens (the user, 12-05): 0.0.6.0's came up over what
    // people were doing, restoring minimized windows.
    describe('into a release NEW announces', () => {
        const updateTo = async (version, previousVersion) => {
            // No unseen removals, whose count would show in NEW's place
            for (const key of ['removed_u_foo_backlog', 'removed_u_other', 'removed_other']) delete __getSyncStorage()[key]
            const create = vi.spyOn(chrome.tabs, 'create')
            const badge = vi.spyOn(chrome.action, 'setBadgeText')
            const manifest = chrome.runtime.getManifest
            chrome.runtime.getManifest = () => ({ version })
            try {
                background.install({ reason: 'update', previousVersion })
                await vi.waitFor(() => expect(badge).toHaveBeenCalled())
                await settle()
            } finally {
                chrome.runtime.getManifest = manifest
            }
            return { tabs: create.mock.calls.length, badge: badge.mock.calls.at(-1)[0].text }
        }

        it('marks the icon NEW and opens no tab', async () => {
            const { NEW_BADGE_RELEASE } = await import('../../src/src/news')
            expect(await updateTo(NEW_BADGE_RELEASE, '0.0.5.39')).toEqual({ tabs: 0, badge: 'NEW' })
            expect(__getLocalStorage().new_badge).toBe(true)
        })

        it('marks nothing on a later update, which came with it before', async () => {
            const { NEW_BADGE_RELEASE } = await import('../../src/src/news')
            const later = NEW_BADGE_RELEASE.replace(/\d+$/, n => String(Number(n) + 1))
            expect(await updateTo(later, NEW_BADGE_RELEASE)).toEqual({ tabs: 0, badge: '' })
            expect(__getLocalStorage()).not.toHaveProperty('new_badge')
        })
    })
})

// Someone with nobody signed in to Reddit turned copies on, from the welcome
// page, the popup or a thread: the icon's ! goes at once, not at the next check.
// Watching someone needs a login, so it's there while they do.
it("takes the icon's ! off as copies are turned on, and puts it back as someone is watched or they're turned off", async () => {
    __resetStorage({ options: {}, user_subscriptions: {}, other_subscriptions: {} }, { error_status: 'needs_user' })
    const badge = vi.spyOn(chrome.action, 'setBadgeText')
    const after = async (key, newValue) => {
        const oldValue = __getLocalStorage()[key]
        __getLocalStorage()[key] = newValue
        badge.mockClear()
        background.storageChanged({ [key]: { oldValue, newValue } }, 'local')
        await vi.waitFor(() => expect(badge).toHaveBeenCalled())
        return badge.mock.calls.at(-1)[0].text
    }
    expect(await after('personal_archive', { on: true })).toBe('')
    expect(await after('archive_watched', [{ name: 'someone_a', since: 1 }])).toBe('!')
    expect(await after('archive_watched', [])).toBe('')
    expect(await after('personal_archive', { on: false })).toBe('!')
})
