import { useState, useEffect, useCallback, ReactNode } from 'react'
import styled from '@emotion/styled'
import { css } from '@emotion/react'
import browser from 'webextension-polyfill'
import { goToOptions, getFullIDsFromURL, isOtherIdentity } from './common'
import { mountPage, setThemeMode, resolveTheme, THEME_STORAGE_KEY, ThemeMode } from './ui/global'
import { Card, ActionBtn, SecondaryActionBtn, BlueLink } from './ui/components'
import { useDiagStatus } from './diag-status'
import { StatusLineText } from './ui/status-line'
import { tokens } from './ui/tokens'
import {
  getSubscribedUsers_withSeenAndUnseenIDs,
  FOLLOWED_NOTIFICATION,
  subscribeId,
  unsubscribeId,
  markEverythingAsSeen,
  sendTestNotification,
  TEST_SENT_TEXT,
  clearNewBadge,
  OWN_ITEMS_CHECK_KEY,
  getObjectNamesForThing,
  historyUrlFor,
  inHistoryOrder,
  warnsWithoutAccount,
} from './storage'
import { OWN_PAGES_ON_KEY } from './own-pages'
import {
  checksOlderToo,
  EVERY_CHECK_KEY,
  OLDER_TOO_KEY,
  refreshesEveryCheck,
  showsOlderLine,
  VIEWER_PAGES_KEY,
} from './own-pages-pace'
import { setCurrentStateForId } from './monitoring'
import {
  fetchNews,
  getUnreadMessages,
  getPendingUpdate,
  getSeenRelease,
  LatestRelease,
  markNewsRead,
  markReleaseSeen,
  NewsMessage,
  PendingUpdate,
} from './news'
import { inIncognitoCopy, isBesideNormalWindows, LOG_IN_ELSEWHERE, VIEWER_CONNECT_KEY, VIEWER_KEY } from './viewer'
import {
  haveChecksStopped,
  hiddenAccountOf,
  OWN_TAB_WARNINGS,
  PUBLIC_PROFILE_UNAVAILABLE_KEY,
  WWW_TAB_FAILURES_KEY,
} from './lookup-status'
import { canTabAnswer, isSupportedRedditTab } from './www-fetcher'
import { UnseenRow, ToggleSwitch, CurrentUserSection, RemovalsRow } from './popup-rows'
import {
  NewsBanner,
  UpdateNotice,
  ReleaseNotice,
  ErrorNotice,
  SigningInNotice,
  ArchiveInvite,
  ARCHIVE_RELEASE,
  OwnPagesNotice,
  OlderPagesNotice,
  useArchiveInvite,
} from './popup-notices'
import { reportProblem } from './popup-report'
import { useArchiveOn } from './archive-on'
import {
  ARCHIVE_HOSTS,
  ARCHIVE_NEW_REMOVALS,
  ARCHIVE_WATCH,
  MAX_WATCHED,
  REMOVALS_SEEN_KEY,
  WATCHED_KEY,
  WATCH_CONFIRM_SHORT_TEXT,
  isRedditName,
  profilePageOf,
  watchedOf,
} from './archive-messages'

declare const __LATEST_RELEASE__: LatestRelease | null

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const runtimeAny = chrome.runtime as any

// The person whose profile page the popup opened over, on www, old or sh
// reddit, in this browser's own identity: "Watch u/NAME" (Step 4's
// "Watching"), confirmed in the popup, the whole confirmation a link away on
// the removals page, which also asks while the archive is off
const profileOwnerOf = (tab?: chrome.tabs.Tab) => {
  if (!tab?.url || chrome.extension?.inIncognitoContext || isOtherIdentity(tab)) return undefined
  try {
    const { hostname, pathname } = new URL(tab.url)
    const owner = ARCHIVE_HOSTS.includes(hostname) ? profilePageOf(pathname)?.owner : undefined
    return isRedditName(owner) ? owner : undefined
  } catch {
    return undefined
  }
}

// The archive's answer to the popup (archive-background.ts), or none when the
// background couldn't give one
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const askArchive = (request: object): Promise<any> => browser.runtime.sendMessage(request).catch(() => undefined)

// A watch's confirmation in the popup (the user's ask, 12-09)
const WatchTitle = styled.div`
  font-weight: 600;
  color: var(--text-primary);
`
const WatchText = styled.p`
  margin: ${tokens.space.xs} 0;
  font-size: 0.88em;
  line-height: 1.4;
  color: var(--text-secondary);
`
const WatchChoices = styled.div`
  display: flex;
  gap: ${tokens.space.sm};
`

const PopupContainer = styled.div`
  width: 320px;
  padding: ${tokens.space.md};
  font-size: 14px;
`

const TopRow = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: ${tokens.space.sm};
  gap: ${tokens.space.sm};
`

const Brand = styled.div`
  font-weight: 700;
  color: var(--text-primary);
  letter-spacing: 0.01em;
`

const StatusLine = styled.div`
  font-size: 11px;
  color: var(--text-secondary);
  margin: -6px 0 8px;
`

const SubsCard = styled(Card)`
  padding: ${tokens.space.xs} ${tokens.space.md};
  margin: ${tokens.space.sm} 0;
`

const HeaderButtons = styled.div`
  display: flex;
  align-items: center;
  gap: 2px;
`

const HeaderBtn = styled.button`
  background: none;
  border: none;
  color: var(--text-secondary);
  cursor: pointer;
  font-size: 18px;
  padding: 2px 4px;
  line-height: 1;
  transition: color 0.15s ease;
  &:hover {
    color: var(--text-primary);
  }
  & svg {
    display: block;
  }
`

// Drawn in the button's text color, so they follow the theme and the hover
const Icon = ({ children }: { children: ReactNode }) => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
)

const ClockIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </Icon>
)

// A comment's speech bubble, crossed out: the removed posts and comments the
// person read
const RemovedIcon = () => (
  <Icon>
    <path d="M4 5h16v11H10l-4 3.5V16H4z" />
    <path d="M9.5 8l5 5M14.5 8l-5 5" />
  </Icon>
)

// A newspaper: the page, and its fold at the right
const NewsIcon = () => (
  <Icon>
    <path d="M4 5h12v14H6a2 2 0 0 1-2-2V5z" />
    <path d="M16 9h4v8a2 2 0 0 1-2 2h-2" />
    <path d="M7.5 9h5M7.5 12.5h5M7.5 16h2.5" />
  </Icon>
)

// Eight teeth around a hole
const GearIcon = () => (
  <Icon>
    <path d="M10.2 4.4L10.5 1.6A10.5 10.5 0 0 1 13.5 1.6L13.8 4.4A7.8 7.8 0 0 1 16.1 5.4L18.3 3.6A10.5 10.5 0 0 1 20.4 5.7L18.6 7.9A7.8 7.8 0 0 1 19.6 10.2L22.4 10.5A10.5 10.5 0 0 1 22.4 13.5L19.6 13.8A7.8 7.8 0 0 1 18.6 16.1L20.4 18.3A10.5 10.5 0 0 1 18.3 20.4L16.1 18.6A7.8 7.8 0 0 1 13.8 19.6L13.5 22.4A10.5 10.5 0 0 1 10.5 22.4L10.2 19.6A7.8 7.8 0 0 1 7.9 18.6L5.7 20.4A10.5 10.5 0 0 1 3.6 18.3L5.4 16.1A7.8 7.8 0 0 1 4.4 13.8L1.6 13.5A10.5 10.5 0 0 1 1.6 10.5L4.4 10.2A7.8 7.8 0 0 1 5.4 7.9L3.6 5.7A10.5 10.5 0 0 1 5.7 3.6L7.9 5.4A7.8 7.8 0 0 1 10.2 4.4Z" />
    <circle cx="12" cy="12" r="3" />
  </Icon>
)

const SubsCardFooter = styled.div`
  border-top: 1px solid var(--border);
  margin-top: 4px;
  padding-top: 6px;
  text-align: right;
`

const MarkSeenLink = styled.a<{ $enabled: boolean }>`
  font-size: 0.78em;
  text-decoration: none;
  transition: color 0.15s ease;
  ${p =>
    p.$enabled
      ? css`
          color: var(--link);
          cursor: pointer;
          &:hover {
            color: var(--link-hover);
            text-decoration: underline;
          }
        `
      : css`
          color: var(--text-muted);
          cursor: default;
          opacity: 0.55;
          &:hover {
            text-decoration: none;
          }
        `}
`

const FooterRow = styled.div`
  display: flex;
  justify-content: space-between;
  margin: 8px 0 2px;
`

// Under the footer's links, what one of them did
const FooterNote = styled.div`
  font-size: 0.78em;
  color: var(--text-secondary);
`

const FooterLink = styled.a`
  font-size: 0.78em;
  color: var(--text-muted);
  text-decoration: none;
  cursor: pointer;
  &:hover {
    color: var(--text-secondary);
    text-decoration: underline;
  }
`

// The theme button goes through all three, as the options page names them,
// its tooltip naming the one in use. From matching the system it goes to the
// look the system isn't showing, so that click always changes the look.
const THEME_NAMES: Record<ThemeMode, string> = { auto: 'Match your system', dark: 'Dark', light: 'Light' }
const nextTheme = (mode: ThemeMode): ThemeMode => {
  const system = resolveTheme('auto')
  if (mode === 'auto') return system === 'dark' ? 'light' : 'dark'
  return mode === system ? 'auto' : system
}

function Popup() {
  const [errorStatus, setErrorStatus] = useState<string | null>(null)
  // The last check of the person's items, which with the warning says whether the checks go on
  const [itemsCheck, setItemsCheck] = useState<unknown>(null)
  // A second account is signing in, which stops the checks with no warning up
  const [signingIn, setSigningIn] = useState(false)
  // Reddit was asked who's signed in, and hasn't said (viewer.ts)
  const [unsure, setUnsure] = useState(false)
  const [wwwTabFailures, setWwwTabFailures] = useState(0)
  // The accounts others can't see, and since when (lookup-status.ts)
  const [hiddenAccounts, setHiddenAccounts] = useState<unknown>(null)
  // null until the tab query answers
  const [wwwTabOpen, setWwwTabOpen] = useState<boolean | null>(null)
  // The connected second account (viewer.ts), if any
  const [viewerName, setViewerName] = useState('')
  const [userData, setUserData] = useState<{
    users: Record<string, { unseen: string[]; seen: string[] }>
    otherUnseen: string[]
    otherTotal: number
  } | null>(null)
  const [currentUser, setCurrentUser] = useState<string | null | undefined>(undefined)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [syncStorage, setSyncStorage] = useState<Record<string, any> | null>(null)
  const [activeTab, setActiveTab] = useState<{ url: string; postID?: string; commentID?: string } | null>(null)
  // The profile's person, and whether they're watched already
  const [watchRow, setWatchRow] = useState<{ name: string; watched: boolean } | null>(null)
  // Their watch's confirmation, asked or being started, and what went wrong
  const [watchStep, setWatchStep] = useState<'ask' | 'starting' | null>(null)
  const [watchError, setWatchError] = useState<ReactNode>(null)
  // The tab the popup opened over, which the archive's answers are for, and
  // the removals found since the removals page last showed them: null while
  // the archive is off or doesn't answer this window
  const [overTabId, setOverTabId] = useState<number | undefined>()
  const [newRemovals, setNewRemovals] = useState<number | null>(null)
  const [reconnecting, setReconnecting] = useState(false)
  const [reconnectSuccess, setReconnectSuccess] = useState<boolean | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [connectResult, setConnectResult] = useState<{ success: boolean; user?: string } | null>(null)
  const [connectMessage, setConnectMessage] = useState<string | null>(null)
  // 'last check 14:02 · next ~14:07' under the brand line, with a ⚠ while
  // checks read none of the person's items: answers "is it still checking?"
  // without the options page
  const diagStatus = useDiagStatus()
  // The person's own list comes from their profile pages (own-pages.ts), and
  // their choice of new ones picked up within a check or two (refreshed at
  // every check), kept in this browser
  const [onPages, setOnPages] = useState(false)
  const [everyCheck, setEveryCheck] = useState(false)
  // The second account's reads of the profile pages (viewer-lookup.ts), and
  // the connected account's token, for the line on older posts and comments,
  // and the person's choice to check those too, kept in this browser
  const [viewerPages, setViewerPages] = useState<unknown>(null)
  const [viewerToken, setViewerToken] = useState('')
  const [olderToo, setOlderToo] = useState(false)
  const [newsMessage, setNewsMessage] = useState<NewsMessage | null>(null)
  const [pendingUpdate, setPendingUpdate] = useState<PendingUpdate | null>(null)
  const [theme, setTheme] = useState<ThemeMode>('auto')
  const [testSent, setTestSent] = useState(false)
  // undefined until the popup knows, so the invite knows where it goes (archiveRelease)
  const [showRelease, setShowRelease] = useState<boolean | undefined>(() => (__LATEST_RELEASE__ ? undefined : false))
  const [seenRelease, setSeenRelease] = useState<string>()

  // Each account's changes and what's followed, then who's signed in
  const loadAccounts = useCallback(() => {
    getSubscribedUsers_withSeenAndUnseenIDs(async (users, storage) => {
      setSyncStorage(storage)
      const other = users[FOLLOWED_NOTIFICATION]
      delete users[FOLLOWED_NOTIFICATION]
      setUserData({
        users,
        // The row's link opens History at the first of these
        otherUnseen: inHistoryOrder(other.unseen, storage[getObjectNamesForThing('other', false).changes]),
        otherTotal: Object.keys(storage.other_subscriptions).length,
      })

      chrome.storage.local.get(['last_logged_in_user'], result => {
        setCurrentUser(result?.last_logged_in_user || null)
      })
    })
  }, [])

  const loadData = useCallback(() => {
    setUserData(null)
    setCurrentUser(undefined)
    setSyncStorage(null)
    setActiveTab(null)
    setWatchRow(null)
    setWatchStep(null)
    setWatchError(null)
    setReconnecting(false)
    setReconnectSuccess(null)
    setConnecting(false)
    setConnectResult(null)
    setConnectMessage(null)

    // The tab the popup opened over, beside the sync read: the follow switches wait for both
    chrome.tabs.query({ active: true, currentWindow: true }, tabs => {
      setOverTabId(tabs[0]?.id)
      const url = tabs[0]?.url
      if (url) {
        const [postID, commentID] = getFullIDsFromURL(url)
        setActiveTab({ url, postID, commentID })
      }
      const owner = profileOwnerOf(tabs[0])
      if (owner) {
        chrome.storage.local.get({ [WATCHED_KEY]: [] }, result => {
          const watched = watchedOf(result?.[WATCHED_KEY]).some(p => p.name.toLowerCase() === owner.toLowerCase())
          setWatchRow({ name: owner, watched })
        })
      }
    })

    chrome.storage.local.get(
      [
        'error_status',
        VIEWER_KEY,
        WWW_TAB_FAILURES_KEY,
        PUBLIC_PROFILE_UNAVAILABLE_KEY,
        OWN_PAGES_ON_KEY,
        EVERY_CHECK_KEY,
        VIEWER_PAGES_KEY,
        OLDER_TOO_KEY,
        OWN_ITEMS_CHECK_KEY,
        VIEWER_CONNECT_KEY,
      ],
      result => {
        setErrorStatus(result?.error_status || null)
        setItemsCheck(result?.[OWN_ITEMS_CHECK_KEY])
        setSigningIn(!!result?.[VIEWER_CONNECT_KEY])
        setUnsure(!!result?.[VIEWER_CONNECT_KEY]?.unsure)
        setViewerName(String(result?.[VIEWER_KEY]?.name || ''))
        setViewerToken(String(result?.[VIEWER_KEY]?.token || ''))
        setWwwTabFailures(Number(result?.[WWW_TAB_FAILURES_KEY]) || 0)
        setHiddenAccounts(result?.[PUBLIC_PROFILE_UNAVAILABLE_KEY])
        setOnPages(!!result?.[OWN_PAGES_ON_KEY])
        setEveryCheck(refreshesEveryCheck(result?.[EVERY_CHECK_KEY]))
        setViewerPages(result?.[VIEWER_PAGES_KEY] || null)
        setOlderToo(checksOlderToo(result?.[OLDER_TOO_KEY]))
      },
    )

    // Beside the sync read, not after it: the notices wait for this
    chrome.tabs.query({ url: ['*://*.reddit.com/*'] }, found => {
      // undefined when the query fails, which must still answer the notices
      const tabs = found || []
      const supported = tabs.filter(isSupportedRedditTab)
      // Only a tab www-fetcher.ts can read through counts, so none in Chrome's and Edge's
      // second copy, which sees private tabs only. A supported tab's address parses.
      setWwwTabOpen(
        !inIncognitoCopy() &&
          supported.some(tab => new URL(tab.url!).hostname === 'www.reddit.com' && canTabAnswer(tab)),
      )
    })

    loadAccounts()

    // News feed: opportunistically refresh (at most hourly, MIN_FETCH_INTERVAL_MS) then read top unread.
    fetchNews().finally(() => {
      getUnreadMessages().then(unread => {
        setNewsMessage(unread[0] || null)
      })
      // Update notice: the feed says a newer version has been out for days
      // but this browser hasn't applied it (the 0.0.5.14 stuck-cohort case),
      // or this copy, loaded from a folder, can't get it by itself.
      getPendingUpdate().then(update => {
        if (!update) return
        chrome.storage.local.get(['dismissed_update_notice_version'], result => {
          if (result.dismissed_update_notice_version !== update.version) {
            setPendingUpdate(update)
            // No store updates a copy loaded from a folder
            if (update.fromFolder) return
            // Nudge the browser to fetch the update; if it downloads, the
            // background onUpdateAvailable listener applies it immediately.
            try {
              runtimeAny.requestUpdateCheck?.(() => void runtimeAny.lastError)
            } catch {
              /* unsupported in some browsers */
            }
          }
        })
      })
    })
  }, [loadAccounts])

  useEffect(() => {
    loadData()
  }, [loadData])

  useEffect(() => {
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local') return
      // A check's change to the warning shows at once, as it does on the badge
      if (changes.error_status) setErrorStatus(changes.error_status.newValue || null)
      if (changes[OWN_ITEMS_CHECK_KEY]) setItemsCheck(changes[OWN_ITEMS_CHECK_KEY].newValue)
      if (changes[VIEWER_CONNECT_KEY]) {
        setSigningIn(!!changes[VIEWER_CONNECT_KEY].newValue)
        setUnsure(!!changes[VIEWER_CONNECT_KEY].newValue?.unsure)
      }
      if (changes[WWW_TAB_FAILURES_KEY]) setWwwTabFailures(Number(changes[WWW_TAB_FAILURES_KEY].newValue) || 0)
      if (changes[PUBLIC_PROFILE_UNAVAILABLE_KEY]) setHiddenAccounts(changes[PUBLIC_PROFILE_UNAVAILABLE_KEY].newValue)
      if (changes[OWN_PAGES_ON_KEY]) setOnPages(!!changes[OWN_PAGES_ON_KEY].newValue)
      if (changes[EVERY_CHECK_KEY]) setEveryCheck(refreshesEveryCheck(changes[EVERY_CHECK_KEY].newValue))
      if (changes[VIEWER_PAGES_KEY]) setViewerPages(changes[VIEWER_PAGES_KEY].newValue || null)
      if (changes[OLDER_TOO_KEY]) setOlderToo(checksOlderToo(changes[OLDER_TOO_KEY].newValue))
      // Someone else signed in. A first name waits, as Connect says it first.
      // Firefox reports writes that change nothing.
      const me = changes.last_logged_in_user
      if (me?.oldValue && me.newValue !== me.oldValue) loadAccounts()
    }
    chrome.storage.onChanged.addListener(listener)
    return () => chrome.storage.onChanged.removeListener(listener)
  }, [loadAccounts])

  useEffect(() => {
    chrome.storage.local.get([THEME_STORAGE_KEY], result => {
      setTheme(result[THEME_STORAGE_KEY] || 'auto')
    })
  }, [])

  useEffect(() => {
    if (__LATEST_RELEASE__) {
      getSeenRelease().then(seen => {
        setSeenRelease(seen)
        setShowRelease(seen !== __LATEST_RELEASE__!.version)
      })
    }
    // The icon's NEW led here, to the release card
    clearNewBadge()
  }, [])

  const handleToggleTheme = () => {
    const next = nextTheme(theme)
    setTheme(next)
    setThemeMode(next)
  }

  const handleReleaseSeen = () => {
    if (__LATEST_RELEASE__) markReleaseSeen(__LATEST_RELEASE__.version)
  }
  const handleDismissRelease = () => {
    setShowRelease(false)
    handleReleaseSeen()
  }

  const [invite, setInvite] = useArchiveInvite()
  // The removals page's icon shows only while the archive is on, as does the
  // list's row for it, whose count of the removals found since the page last
  // showed them is the popup's alone, never on the toolbar's icon (the user,
  // 12-09)
  const archiveOn = useArchiveOn()
  useEffect(() => {
    setNewRemovals(null)
    if (!archiveOn || overTabId === undefined) return
    let current = true
    askArchive({ action: ARCHIVE_NEW_REMOVALS, tabId: overTabId }).then(answer => {
      if (current && answer?.ok && Number.isSafeInteger(answer.count)) setNewRemovals(answer.count)
    })
    return () => {
      current = false
    }
  }, [archiveOn, overTabId])
  // The archive's own release, whose card is the invite while it shows
  const archiveRelease =
    showRelease && __LATEST_RELEASE__?.version === ARCHIVE_RELEASE ? __LATEST_RELEASE__.version : undefined

  const handleClearNotifications = () => {
    // The removals row's too: those found from now on are new
    if (newRemovals) {
      browser.storage.local.set({ [REMOVALS_SEEN_KEY]: Date.now() }).then(
        () => setNewRemovals(0),
        () => {},
      )
    }
    markEverythingAsSeen().then(() => loadData())
  }

  // The next message waits for the next time the popup opens, so a second tap on
  // × can't dismiss one that was never seen
  const handleDismissNews = () => {
    if (!newsMessage) return
    markNewsRead(newsMessage.id).then(() => setNewsMessage(null))
  }

  const handleDismissUpdateNotice = () => {
    if (pendingUpdate) {
      chrome.storage.local.set({ dismissed_update_notice_version: pendingUpdate.version })
    }
    setPendingUpdate(null)
  }

  const handleReconnect = () => {
    setReconnecting(true)
    chrome.runtime.sendMessage({ action: 'store-reddit-cookies' })
    setTimeout(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(chrome.runtime.sendMessage as any)(
        { action: 'try-reconnect' },
        (response: { success?: boolean; user?: string }) => {
          if (response?.success) {
            setReconnectSuccess(true)
            setTimeout(() => loadData(), 1000)
          } else {
            setReconnecting(false)
            setReconnectSuccess(false)
          }
        },
      )
    }, 500)
  }

  const handleConnect = () => {
    setConnecting(true)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(chrome.runtime.sendMessage as any)(
      { action: 'try-reconnect' },
      (response: { success?: boolean; user?: string; indeterminate?: boolean; reason?: string }) => {
        if (response?.success) {
          setConnectResult({ success: true, user: response.user })
          setTimeout(() => loadData(), 1000)
        } else {
          setConnecting(false)
          setConnectMessage(
            response?.indeterminate
              ? `Couldn't confirm your Reddit login${response.reason ? ` (${response.reason})` : ''}. ` +
                  "If you're already logged in, open www.reddit.com in a tab and try again."
              : 'Could not detect user. ' +
                  (isBesideNormalWindows() ? LOG_IN_ELSEWHERE : 'Make sure you are logged in to Reddit.'),
          )
        }
      },
    )
  }

  const handleToggle = (id: string, subscribe: boolean, url: string) => {
    const fn = subscribe ? subscribeId : unsubscribeId
    fn(id, () => {
      chrome.runtime.sendMessage({ action: 'update-badge' })
      // Not waited for: the switch shows the change at once, and a read can stall
      if (subscribe) {
        setCurrentStateForId(id, url)
      }
      loadData()
    })
  }

  // The choice the line about the profile pages offers, kept in this browser.
  // The box changes at once, and changes back if the browser refuses the write.
  const handleEveryCheck = (on: boolean) => {
    setEveryCheck(on)
    browser.storage.local.set({ [EVERY_CHECK_KEY]: on }).catch(() => setEveryCheck(!on))
  }
  // The line on older posts and comments, the same way
  const handleOlderToo = (on: boolean) => {
    setOlderToo(on)
    browser.storage.local.set({ [OLDER_TOO_KEY]: on }).catch(() => setOlderToo(!on))
  }

  const handleTestNotification = () => {
    sendTestNotification().then(
      () => setTestSent(true),
      () => setTestSent(true),
    )
  }

  const switches: { id: string; type: string; subscribed: boolean }[] = []
  if (syncStorage && activeTab) {
    if (activeTab.commentID) {
      switches.push({
        id: activeTab.commentID,
        type: 'comment',
        subscribed: activeTab.commentID in (syncStorage.other_subscriptions || {}),
      })
    }
    if (activeTab.postID) {
      switches.push({
        id: activeTab.postID,
        type: 'post',
        subscribed: activeTab.postID in (syncStorage.other_subscriptions || {}),
      })
    }
  }

  const hasAnyUnseen =
    (userData?.otherUnseen.length ?? 0) > 0 ||
    Object.values(userData?.users ?? {}).some(u => u.unseen.length > 0) ||
    !!newRemovals

  const historyUrl = chrome.runtime.getURL('src/history.html')
  const removalsUrl = chrome.runtime.getURL('src/removals.html')
  // Never the person signed in, whose own are History's
  const watchable =
    watchRow && currentUser !== undefined && (!currentUser || currentUser.toLowerCase() !== watchRow.name.toLowerCase())
      ? watchRow
      : null
  const openRemovalsFor = (param: 'watch' | 'u', name: string) => {
    chrome.tabs.create({ url: `${removalsUrl}?${param}=${encodeURIComponent(name)}` })
    window.close()
  }
  const openRemovals = () => {
    chrome.tabs.create({ url: removalsUrl })
    window.close()
  }
  // Asked here while the archive is on. While it's off, or not yet known, the
  // removals page asks, and says it must be on first.
  const askToWatch = (name: string) => {
    setWatchError(null)
    if (archiveOn) setWatchStep('ask')
    else openRemovalsFor('watch', name)
  }
  const startWatching = async (name: string) => {
    setWatchStep('starting')
    const answer = await askArchive({ action: ARCHIVE_WATCH, op: 'start', name, tabId: overTabId })
    setWatchStep(null)
    if (answer?.ok) {
      setWatchRow({ name, watched: true })
      return
    }
    // Turned off since the popup opened: the page says what to do
    if (answer?.error === 'off') {
      openRemovalsFor('watch', name)
      return
    }
    setWatchError(
      answer?.error === 'full' ? (
        <>
          You watch {MAX_WATCHED} people, the most at once.{' '}
          <BlueLink
            href={removalsUrl}
            onClick={e => {
              e.preventDefault()
              openRemovals()
            }}
          >
            Stop watching someone first ↗
          </BlueLink>
        </>
      ) : answer?.error === 'me' ? (
        "That's you. Your own posts and comments are on History."
      ) : (
        "Watching didn't start. Try again."
      ),
    )
  }
  const newsUrl = chrome.runtime.getURL('src/news-page.html')
  const checksStopped = signingIn || haveChecksStopped(errorStatus || '', itemsCheck)
  const hiddenAccount = hiddenAccountOf(hiddenAccounts, currentUser || '')

  let otherUrl = chrome.runtime.getURL('src/other.html')
  if (userData && userData.otherUnseen.length) {
    otherUrl = historyUrlFor(null, userData.otherUnseen)
  }

  return (
    <PopupContainer>
      <TopRow>
        <Brand>reveddit real-time</Brand>
        <HeaderButtons>
          <HeaderBtn
            title="History"
            aria-label="History"
            onClick={() => {
              chrome.tabs.create({ url: historyUrl })
              window.close()
            }}
          >
            <ClockIcon />
          </HeaderBtn>
          {archiveOn && (
            <HeaderBtn
              title="Removed posts and comments you read"
              aria-label="Removed posts and comments you read"
              onClick={() => {
                chrome.tabs.create({ url: removalsUrl })
                window.close()
              }}
            >
              <RemovedIcon />
            </HeaderBtn>
          )}
          <HeaderBtn
            title="News"
            aria-label="News"
            onClick={() => {
              chrome.tabs.create({ url: newsUrl })
              window.close()
            }}
          >
            <NewsIcon />
          </HeaderBtn>
          <HeaderBtn
            title="Options"
            aria-label="Options"
            onClick={() => {
              goToOptions()
              // Firefox leaves the popup open over the options page
              window.close()
            }}
          >
            <GearIcon />
          </HeaderBtn>
          <HeaderBtn
            onClick={handleToggleTheme}
            aria-label={`Theme: ${THEME_NAMES[theme]}`}
            title={`Theme: ${THEME_NAMES[theme]}`}
          >
            {theme === 'auto' ? '\u{1F313}' : theme === 'dark' ? '\u{1F319}' : '\u{2600}\u{FE0F}'}
          </HeaderBtn>
        </HeaderButtons>
      </TopRow>
      {diagStatus?.text && (
        <StatusLine>
          <StatusLineText line={diagStatus} />
        </StatusLine>
      )}

      {/* First, as checks may be stopped. A notice waits until the popup
          knows whether a tab is open, rather than offer one and take it back.
          While a second account signs in, that's what stops them */}
      {signingIn && <SigningInNotice unsure={unsure} />}
      {errorStatus && !signingIn && wwwTabOpen !== null && (currentUser || warnsWithoutAccount(errorStatus)) && (
        <ErrorNotice
          errorStatus={errorStatus}
          checksStopped={checksStopped}
          viewerName={viewerName}
          currentUser={currentUser}
          wwwTabOpen={wwwTabOpen}
          wwwTabFailures={wwwTabFailures}
          isHidden={!!hiddenAccount}
          isSuspended={!!hiddenAccount?.suspended}
          isUnsure={!!hiddenAccount?.unsure}
          hiddenSince={hiddenAccount?.since}
          reconnectSuccess={reconnectSuccess}
          reconnecting={reconnecting}
          onReconnect={handleReconnect}
        />
      )}

      {/* Quiet lines, not warnings: how the checks go on while Reddit refuses
          its usual answers, after any warning, unless it says they've stopped */}
      {!checksStopped && onPages && syncStorage && (
        <OwnPagesNotice
          options={syncStorage.options || {}}
          everyCheck={everyCheck}
          onEveryCheck={handleEveryCheck}
          tabFailing={OWN_TAB_WARNINGS.has(errorStatus || '')}
        />
      )}
      {!checksStopped && viewerName && showsOlderLine(viewerPages, viewerToken, currentUser) && (
        <OlderPagesNotice olderToo={olderToo} onOlderToo={handleOlderToo} />
      )}

      {pendingUpdate && (
        <UpdateNotice
          version={pendingUpdate.version}
          fromFolder={pendingUpdate.fromFolder}
          onDismiss={handleDismissUpdateNotice}
        />
      )}

      {/* The archive's release card waits while it isn't known whether the
          invite takes its place */}
      {showRelease &&
        __LATEST_RELEASE__ &&
        (archiveRelease && invite !== null ? (
          <ArchiveInvite
            state={invite}
            setState={setInvite}
            release={archiveRelease}
            onRelease={answer => (answer === 'dismissed' ? handleDismissRelease() : handleReleaseSeen())}
          />
        ) : (
          <ReleaseNotice release={__LATEST_RELEASE__} seen={seenRelease} onDismiss={handleDismissRelease} />
        ))}

      {newsMessage && <NewsBanner message={newsMessage} onDismiss={handleDismissNews} />}

      {showRelease !== undefined && !archiveRelease && <ArchiveInvite state={invite} setState={setInvite} />}

      {switches.length > 0 && (
        <Card style={{ padding: `${tokens.space.sm} ${tokens.space.md}`, margin: `${tokens.space.sm} 0` }}>
          {switches.map(sw => (
            <ToggleSwitch
              key={sw.id}
              type={sw.type}
              checked={sw.subscribed}
              onToggle={checked => handleToggle(sw.id, checked, activeTab!.url)}
            />
          ))}
        </Card>
      )}

      {watchable && (
        <Card style={{ padding: `${tokens.space.sm} ${tokens.space.md}`, margin: `${tokens.space.sm} 0` }}>
          {watchable.watched ? (
            <SecondaryActionBtn style={{ marginTop: 0 }} onClick={() => openRemovalsFor('u', watchable.name)}>
              You watch u/{watchable.name} · see their removals
            </SecondaryActionBtn>
          ) : watchStep ? (
            <div role="group" aria-label={`Watch u/${watchable.name}?`}>
              <WatchTitle>Watch u/{watchable.name}?</WatchTitle>
              <WatchText>
                {WATCH_CONFIRM_SHORT_TEXT}{' '}
                <BlueLink
                  href={`${removalsUrl}?watch=${encodeURIComponent(watchable.name)}`}
                  onClick={e => {
                    e.preventDefault()
                    openRemovalsFor('watch', watchable.name)
                  }}
                >
                  More about watching ↗
                </BlueLink>
              </WatchText>
              <WatchChoices>
                <ActionBtn autoFocus disabled={watchStep === 'starting'} onClick={() => startWatching(watchable.name)}>
                  Watch
                </ActionBtn>
                <SecondaryActionBtn disabled={watchStep === 'starting'} onClick={() => setWatchStep(null)}>
                  Cancel
                </SecondaryActionBtn>
              </WatchChoices>
            </div>
          ) : (
            <SecondaryActionBtn style={{ marginTop: 0 }} onClick={() => askToWatch(watchable.name)}>
              Watch u/{watchable.name}
            </SecondaryActionBtn>
          )}
          {watchError && <WatchText role="status">{watchError}</WatchText>}
        </Card>
      )}

      <SubsCard>
        {currentUser !== undefined && userData && (
          <CurrentUserSection
            currentUser={currentUser}
            users={userData.users}
            historyUrl={historyUrl}
            connectResult={connectResult}
            connectMessage={connectMessage}
            connecting={connecting}
            onConnect={handleConnect}
          />
        )}
        {/* The icon counts every account's changes: one not signed in now has a
            row while it has some unseen, or the number leads nowhere */}
        {currentUser !== undefined &&
          Object.entries(userData?.users ?? {}).map(
            ([name, { unseen }]) =>
              name !== currentUser &&
              unseen.length > 0 && (
                <UnseenRow key={name} thing={name} isUser={true} unseenCount={unseen.length} url={historyUrl} />
              ),
          )}
        {userData && (
          <UnseenRow
            thing="other"
            isUser={false}
            unseenCount={userData.otherUnseen.length}
            totalStr={`${userData.otherUnseen.length} / ${userData.otherTotal}`}
            url={otherUrl}
          />
        )}
        {newRemovals !== null && <RemovalsRow count={newRemovals} onOpen={openRemovals} url={removalsUrl} />}
        <SubsCardFooter>
          <MarkSeenLink
            href="#"
            $enabled={hasAnyUnseen}
            aria-disabled={!hasAnyUnseen}
            onClick={e => {
              e.preventDefault()
              if (hasAnyUnseen) handleClearNotifications()
            }}
          >
            mark all as seen
          </MarkSeenLink>
        </SubsCardFooter>
      </SubsCard>

      <FooterRow>
        <FooterLink
          href="#"
          onClick={e => {
            e.preventDefault()
            handleTestNotification()
          }}
        >
          send a test notification
        </FooterLink>
        <FooterLink
          href="#"
          onClick={e => {
            e.preventDefault()
            reportProblem()
          }}
        >
          report a problem
        </FooterLink>
      </FooterRow>
      {testSent && <FooterNote role="status">{TEST_SENT_TEXT}</FooterNote>}
    </PopupContainer>
  )
}

mountPage(Popup)
