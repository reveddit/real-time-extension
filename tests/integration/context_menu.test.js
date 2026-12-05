// The "reveddit subscribe" link menu, which runs in the background: a service
// worker on Chrome and Edge, where alert doesn't exist, and a background page
// on Firefox, which shows no alert.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __resetStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { setupContextualMenu } from '../../src/src/contextMenus'
import { setCurrentStateForId } from '../../src/src/monitoring'

vi.mock('../../src/src/monitoring', () => ({ setCurrentStateForId: vi.fn() }))

describe('the link menu', () => {
    let rightClick

    beforeEach(() => {
        __resetStorage({ other_subscriptions: {} })
        vi.spyOn(chrome.notifications, 'create')
        chrome.contextMenus.removeAll = callback => callback()
        vi.spyOn(chrome.contextMenus.onClicked, 'addListener').mockImplementation(listener => {
            rightClick = (linkUrl, tab) => listener({ menuItemId: 'reveddit-subscribe', linkUrl }, tab)
        })
        vi.spyOn(chrome.tabs, 'create')
        setupContextualMenu()
    })
    afterEach(() => {
        delete chrome.windows
    })

    it('says so in a notification when the link is no comment, post or user', () => {
        const url = 'https://www.reddit.com/r/pics/comments/?sort=new'
        rightClick(url)
        expect(chrome.notifications.create).toHaveBeenCalledTimes(1)
        expect(chrome.notifications.create.mock.calls[0][1].message).toContain(url)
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
        rightClick('https://old.reddit.com/user/SomeOne/', { id: 5, windowId: 3, index: 4 })
        expect(chrome.tabs.create).toHaveBeenCalledWith(
            { url: chrome.runtime.getURL('src/removals.html?watch=SomeOne'), active: true, windowId: 3, index: 5 },
            expect.any(Function),
        )
        expect(__getSyncStorage().user_subscriptions).toBeUndefined()
        expect(chrome.notifications.create).not.toHaveBeenCalled()
    })

    it('opens it where the browser has no windows, for a short link, its name kept whole in the address', () => {
        rightClick('https://www.reddit.com/u/Some-One_2?utm_source=share', { id: 5, index: 0 })
        expect(chrome.tabs.create).toHaveBeenCalledWith(
            { url: chrome.runtime.getURL('src/removals.html?watch=Some-One_2'), active: true },
            expect.any(Function),
        )
        expect(__getSyncStorage().user_subscriptions).toBeUndefined()
    })
})
