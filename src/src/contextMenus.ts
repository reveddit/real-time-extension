import { subscribeId } from './storage'
import { createNotification, getFullIDsFromURL } from './common'
import { setCurrentStateForId } from './monitoring'

// A user link's "reveddit subscribe" opens the removals page's confirmation
// to watch that person (Step 4's "Watching"), beside the tab it was clicked
// in where the browser has windows. Monitoring reads only the person's own
// account, so a subscription to someone else did nothing; names subscribed
// before aren't watched until the person starts each.
const openWatch = (user: string, tab?: chrome.tabs.Tab) =>
    chrome.tabs.create(
        {
            url: chrome.runtime.getURL(`src/removals.html?watch=${encodeURIComponent(user)}`),
            active: true,
            ...(chrome.windows && tab?.windowId !== undefined && { windowId: tab.windowId, index: tab.index + 1 }),
        },
        // A window closed meanwhile: nothing to open beside
        () => void (chrome.runtime as any).lastError,
    )

export const setupContextualMenu = () => {
    if (!chrome.contextMenus) return
    const contextMenu_id = 'reveddit-subscribe'
    chrome.contextMenus.removeAll(() => {
        chrome.contextMenus.create({
            id: contextMenu_id,
            title: 'reveddit subscribe',
            contexts: ['link'],
            targetUrlPatterns: [
                'https://*.reddit.com/r/*/comments/*',
                'https://www.reveddit.com/r/*/comments/*',
                'https://*.reddit.com/user/*',
                'https://www.reveddit.com/user/*',
            ],
        })
    })
    chrome.contextMenus.onClicked.addListener(function (info, tab) {
        if (info.menuItemId == contextMenu_id) {
            const url = info.linkUrl!
            const [postID, commentID, user] = getFullIDsFromURL(url)
            if (commentID) {
                subscribeId(commentID)
                setCurrentStateForId(commentID, url)
            } else if (postID) {
                subscribeId(postID)
                setCurrentStateForId(postID, url)
            } else if (user) {
                openWatch(user, tab)
            } else {
                // The background can't alert: a service worker has no alert, and Firefox's page shows none
                createNotification({
                    notificationId: 'reveddit:subscribe_failed',
                    title: 'reveddit subscribe',
                    message: `Unable to subscribe to this link, it is not a comment, post or user.\n\n${url}`,
                })
            }
        }
    })
}
