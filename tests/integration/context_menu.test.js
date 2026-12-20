// The link menu, which runs in the background: a service worker on Chrome and
// Edge, where alert doesn't exist, and a background page on Firefox, which
// shows no alert. "reveddit follow" for a post or comment, "reveddit watch"
// for a person (12-19).

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __resetStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { setupContextualMenu, FOLLOW_MENU, WATCH_MENU } from '../../src/src/contextMenus'
import { setCurrentStateForId } from '../../src/src/monitoring'

vi.mock('../../src/src/monitoring', () => ({ setCurrentStateForId: vi.fn() }))

describe('the link menu', () => {
    let rightClick

    beforeEach(() => {
        __resetStorage({ other_subscriptions: {} })
        vi.spyOn(chrome.notifications, 'create')
        chrome.contextMenus.removeAll = callback => callback()
        vi.spyOn(chrome.contextMenus, 'create')
        vi.spyOn(chrome.contextMenus.onClicked, 'addListener').mockImplementation(listener => {
            rightClick = (linkUrl, tab, menuItemId = FOLLOW_MENU) => listener({ menuItemId, linkUrl }, tab)
        })
        vi.spyOn(chrome.tabs, 'create')
        setupContextualMenu()
    })
    afterEach(() => {
        delete chrome.windows
    })

    it('says follow for a post or comment and watch for a person, and both for a post on a profile', () => {
        const items = chrome.contextMenus.create.mock.calls.map(([item]) => item)
        expect(items.map(({ id, title }) => [id, title])).toEqual([
            [FOLLOW_MENU, 'reveddit follow'],
            [WATCH_MENU, 'reveddit watch'],
        ])
        expect(items[0].targetUrlPatterns).toContain('https://*.reddit.com/r/*/comments/*')
        expect(items[0].targetUrlPatterns).toContain('https://*.reddit.com/user/*/comments/*/*')
        expect(items[1].targetUrlPatterns).toEqual([
            'https://*.reddit.com/user/*',
            'https://*.reddit.com/u/*',
            'https://www.reveddit.com/user/*',
        ])
        for (const { title } of items) expect(title).not.toMatch(/subscribe/i)
    })

    it('says so in a notification when the link is no comment, post or user', () => {
        const url = 'https://www.reddit.com/r/pics/comments/?sort=new'
        rightClick(url)
        expect(chrome.notifications.create).toHaveBeenCalledTimes(1)
        expect(chrome.notifications.create.mock.calls[0][1].message).toContain(url)
        expect(chrome.notifications.create.mock.calls[0][1].message).toContain(
            "This link isn't to a post or comment, so there's nothing to follow.",
        )
        expect(chrome.notifications.create.mock.calls[0][1].message).not.toContain('Unable to subscribe')
        // The id the background knows only to close (background_clicks.test.js)
        expect(chrome.notifications.create.mock.calls[0][0]).toMatch(/^reveddit:subscribe_failed\|/)
    })

    it('follows a post from a link that ends at its id or has only a query after it', async () => {
        rightClick('https://www.reddit.com/r/pics/comments/abc123')
        rightClick('https://www.reddit.com/r/pics/comments/def456?utm_source=share')
        await vi.waitFor(() =>
            expect(Object.keys(__getSyncStorage().other_subscriptions).sort()).toEqual(['t3_abc123', 't3_def456']),
        )
        expect(setCurrentStateForId).toHaveBeenCalledTimes(2)
        expect(chrome.notifications.create).not.toHaveBeenCalled()
    })

    // A person's link opens the removals page's confirmation to watch them
    // (Step 4's "Watching"), as monitoring reads only the person's own
    // account: it follows no one
    it('opens the confirmation to watch the person a user link names, beside the tab it was clicked in', () => {
        chrome.windows = {}
        rightClick('https://old.reddit.com/user/SomeOne/', { id: 5, windowId: 3, index: 4 }, WATCH_MENU)
        expect(chrome.tabs.create).toHaveBeenCalledWith(
            { url: chrome.runtime.getURL('src/removals.html?watch=SomeOne'), active: true, windowId: 3, index: 5 },
            expect.any(Function),
        )
        expect(__getSyncStorage().user_subscriptions).toBeUndefined()
        expect(chrome.notifications.create).not.toHaveBeenCalled()
    })

    it('opens it where the browser has no windows, for a short link, its name kept whole in the address', () => {
        rightClick('https://www.reddit.com/u/Some-One_2?utm_source=share', { id: 5, index: 0 }, WATCH_MENU)
        expect(chrome.tabs.create).toHaveBeenCalledWith(
            { url: chrome.runtime.getURL('src/removals.html?watch=Some-One_2'), active: true },
            expect.any(Function),
        )
        expect(__getSyncStorage().user_subscriptions).toBeUndefined()
    })

    it('says so when watch is chosen on a link to no profile', () => {
        rightClick('https://www.reddit.com/user/', { id: 5, index: 0 }, WATCH_MENU)
        expect(chrome.tabs.create).not.toHaveBeenCalled()
        expect(chrome.notifications.create.mock.calls[0][1]).toMatchObject({
            title: 'reveddit watch',
            message:
                "This link isn't to a person's profile, so there's nothing to watch.\n\nhttps://www.reddit.com/user/",
        })
    })

    // A post on a person's profile offers both, and each does what it says
    it('follows the post or watches the person from a link to a post on a profile', async () => {
        const url = 'https://www.reddit.com/user/SomeOne/comments/abc123/a_title/'
        rightClick(url, { id: 5, index: 0 }, FOLLOW_MENU)
        await vi.waitFor(() => expect(Object.keys(__getSyncStorage().other_subscriptions)).toEqual(['t3_abc123']))
        expect(chrome.tabs.create).not.toHaveBeenCalled()
        rightClick(url, { id: 5, index: 0 }, WATCH_MENU)
        expect(chrome.tabs.create).toHaveBeenCalledWith(
            { url: chrome.runtime.getURL('src/removals.html?watch=SomeOne'), active: true },
            expect.any(Function),
        )
    })
})
