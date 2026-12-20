import { subscribeId } from './storage'
import { createNotification, getFullIDsFromURL } from './common'
import { setCurrentStateForId } from './monitoring'

// A person's link offers "reveddit watch", which opens the removals page's
// confirmation to watch them (Step 4's "Watching"), beside the tab it was
// clicked in where the browser has windows. A post's or comment's link offers
// "reveddit follow", as the bell under it on Reddit does (12-19: "follow" for
// posts and comments, "watch" for people). A post on a person's profile
// offers both.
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

export const FOLLOW_MENU = 'reveddit-follow'
export const WATCH_MENU = 'reveddit-watch'

export const setupContextualMenu = () => {
    if (!chrome.contextMenus) return
    chrome.contextMenus.removeAll(() => {
        chrome.contextMenus.create({
            id: FOLLOW_MENU,
            title: 'reveddit follow',
            contexts: ['link'],
            targetUrlPatterns: [
                'https://*.reddit.com/r/*/comments/*',
                'https://www.reveddit.com/r/*/comments/*',
                // A post on a profile, not the profile's comments tab (/user/x/comments/)
                'https://*.reddit.com/user/*/comments/*/*',
                'https://www.reveddit.com/user/*/comments/*/*',
            ],
        })
        chrome.contextMenus.create({
            id: WATCH_MENU,
            title: 'reveddit watch',
            contexts: ['link'],
            targetUrlPatterns: [
                'https://*.reddit.com/user/*',
                'https://*.reddit.com/u/*',
                'https://www.reveddit.com/user/*',
            ],
        })
    })
    chrome.contextMenus.onClicked.addListener(function (info, tab) {
        if (info.menuItemId !== FOLLOW_MENU && info.menuItemId !== WATCH_MENU) return
        const url = info.linkUrl!
        const [postID, commentID, user] = getFullIDsFromURL(url)
        const id = commentID || postID
        if (info.menuItemId === FOLLOW_MENU && id) {
            subscribeId(id)
            setCurrentStateForId(id, url)
        } else if (info.menuItemId === WATCH_MENU && user) {
            openWatch(user, tab)
        } else {
            // The background can't alert: a service worker has no alert, and Firefox's page shows none
            const [what, verb] =
                info.menuItemId === WATCH_MENU ? ["a person's profile", 'watch'] : ['a post or comment', 'follow']
            createNotification({
                notificationId: 'reveddit:subscribe_failed',
                title: `reveddit ${verb}`,
                message: `This link isn't to ${what}, so there's nothing to ${verb}.\n\n${url}`,
            })
        }
    })
}
