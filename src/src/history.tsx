import { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from 'react'
import styled from '@emotion/styled'
import {
  getAllChanges,
  getNotificationLog,
  LOGIN_ADDS_TEXT,
  NotificationLogEntry,
  OWN_ITEMS_CHECK_KEY,
  warnsWithoutAccount,
} from './storage'
import { ChangeForStorage } from './common'
import { mountPage } from './ui/global'
import { Page, MessageBanner } from './ui/components'
import { useDiagStatus } from './diag-status'
import { StatusLineText } from './ui/status-line'
import { tokens } from './ui/tokens'
import { redditItemUrl } from './ui/links'
import { isViewerConnecting, VIEWER_CONNECT_KEY } from './viewer'
import { ChangeRow, FilterValue, SortValue, matchesFilter, ChangeCard, toRow } from './history-rows'
import { HistoryControls } from './history-controls'
import { CopiesBanner, FullWelcomeBanner, SlimWelcomeBanner, useCopiesOffer } from './history-welcome'
import { NotificationLog } from './history-log'

const searchParams = new URLSearchParams(window.location.search)

// The change to open at, from an account's row in the popup or its notification
// (storage.ts historyUrlFor)
const openAt = { user: searchParams.get('u'), id: searchParams.get('at') || '' }

const ShowWelcomeLink = styled.button`
  background: none;
  border: none;
  padding: 0;
  color: var(--text-secondary);
  font-size: 0.85em;
  cursor: pointer;
  text-decoration: underline;
  &:hover { color: var(--link-hover); }
`

const Empty = styled.p`
  text-align: center;
  color: var(--text-secondary);
  padding: ${tokens.space.xl};
`

// span (not div): it renders inside <Empty>, a styled.p, and <p> cannot
// contain a <div> — React flags that as a hydration error.
const Spinner = styled.span`
  display: block;
  width: 48px;
  height: 48px;
  margin: 0 auto ${tokens.space.md};
  border: 4px solid var(--border);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
  @keyframes spin { to { transform: rotate(360deg); } }
`

function History() {
  const [changes, setChanges] = useState<ChangeRow[]>([])
  const [loaded, setLoaded] = useState(false)
  const [filter, setFilter] = useState<FilterValue>([])
  const [sort, setSort] = useState<SortValue>('observed')
  const [currentUser, setCurrentUser] = useState<string | null>(null)
  const [bannerDismissed, setBannerDismissed] = useState(() => {
    // ?welcome=1 (the post-install landing URL) always shows the welcome banner,
    // regardless of a prior dismissal.
    if (new URLSearchParams(location.search).get('welcome') === '1') return false
    return localStorage.getItem('history_banner_dismissed') === '1'
  })
  const dismissBanner = () => {
    localStorage.setItem('history_banner_dismissed', '1')
    setBannerDismissed(true)
  }
  const [initialScanDone, setInitialScanDone] = useState(true)
  const [notifLog, setNotifLog] = useState<NotificationLogEntry[]>([])
  const [logOpen, setLogOpen] = useState(false)
  const logSectionRef = useRef<HTMLDivElement>(null)
  // A warning stands (error_status), or a second account is signing in, which stops
  // the checks with none up: they may have stopped
  const [errorStatus, setErrorStatus] = useState<string | null>(null)
  const [signingIn, setSigningIn] = useState(false)
  const warning = !!errorStatus || signingIn
  // No account is known here, so nothing of theirs is checked: the page says what
  // a login adds, as the popup does, and nothing of monitoring (the user, 12-29)
  const neverLoggedIn = !currentUser && !warnsWithoutAccount(errorStatus)
  const offersCopies = useCopiesOffer()
  const diagStatus = useDiagStatus()

  // The first scan is done once a check has read the user's items, not those of
  // an account signed in before. A check whose lookup failed still ends, so the
  // last check alone would say so too soon. With no account known, there's none.
  const refreshScanDone = useCallback(() => {
    chrome.storage.local.get([OWN_ITEMS_CHECK_KEY, 'last_logged_in_user'], local => {
      const { ok, user } = local?.[OWN_ITEMS_CHECK_KEY] || {}
      const me = local?.last_logged_in_user
      setInitialScanDone(!me || (!!ok && String(user).toLowerCase() === String(me).toLowerCase()))
    })
  }, [])

  const loadData = useCallback(() => {
    chrome.storage.local.get(['last_logged_in_user', 'error_status', VIEWER_CONNECT_KEY], result => {
      setCurrentUser(result?.last_logged_in_user || null)
      setErrorStatus(result?.error_status || null)
      setSigningIn(!!result?.[VIEWER_CONNECT_KEY])
    })
    refreshScanDone()
    getAllChanges(changesByUser => {
      chrome.storage.local.get(undefined, localStorage => {
        const all: ChangeForStorage[] = []
        Object.keys(changesByUser).forEach(user => {
          changesByUser[user].forEach((changeObj) => {
            const change = new ChangeForStorage({ object: changeObj })
            change.user = user
            all.push(change)
          })
        })

        const rows: ChangeRow[] = all.map(change => toRow(change, localStorage))

        setChanges(rows)
        setLoaded(true)
      })
    })
  }, [refreshScanDone])

  useEffect(() => {
    loadData()
    getNotificationLog().then(setNotifLog)
    let debounceTimer: ReturnType<typeof setTimeout> | null = null
    const debouncedLoad = () => {
      if (debounceTimer) clearTimeout(debounceTimer)
      debounceTimer = setTimeout(loadData, 500)
    }
    const onChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      const keys = Object.keys(changes)
      if (area === 'sync' && keys.some(k => k.startsWith('changes_'))) {
        debouncedLoad()
      } else if (area === 'local' && keys.some(k => k.startsWith('items_'))) {
        debouncedLoad()
      }
      if (area === 'local' && changes[OWN_ITEMS_CHECK_KEY]) {
        refreshScanDone()
      }
      if (area === 'local' && changes.last_logged_in_user) {
        setCurrentUser(changes.last_logged_in_user.newValue || null)
        refreshScanDone()
      }
      if (area === 'local' && changes.notification_log) {
        setNotifLog(changes.notification_log.newValue || [])
      }
      if (area === 'local' && changes.error_status) {
        setErrorStatus(changes.error_status.newValue || null)
      }
      if (area === 'local' && changes[VIEWER_CONNECT_KEY]) {
        setSigningIn(!!changes[VIEWER_CONNECT_KEY].newValue)
      }
    }
    chrome.storage.onChanged.addListener(onChange)
    return () => {
      chrome.storage.onChanged.removeListener(onChange)
      if (debounceTimer) clearTimeout(debounceTimer)
    }
  }, [loadData])

  const handleResolve = (id: string) => {
    const apiJsonUrl = `https://www.reddit.com/api/info.json?id=${encodeURIComponent(id)}`
    const apiPageUrl = `https://www.reddit.com/api/info?id=${encodeURIComponent(id)}`
    // Credentialed like lookupOtherItemsByID_authed: the unauthenticated form
    // has 403'd since August 2026, which sent every click to the fallback.
    // Not while a second account signs in: the browser's login is its.
    isViewerConnecting()
      .then(connecting => {
        if (connecting) throw new Error('a second account is signing in')
        return fetch(apiJsonUrl, { credentials: 'include' })
      })
      .then(r => r.json())
      .then(json => {
        const children = (json?.data?.children && Array.isArray(json.data.children)) ? json.data.children : []
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const data = children[0]?.data || (children.find((ch: any) => ch?.data?.name === id) || {} as any).data
        if (data?.permalink) {
          window.open(`https://www.reddit.com${data.permalink}?context=3`, '_blank')
          return
        }
        const linkId = data && (data.link_id || (data.parent_id?.substr(0, 3) === 't3_' ? data.parent_id : null))
        if (linkId?.substr(0, 3) === 't3_') {
          window.open(redditItemUrl(id, linkId), '_blank')
        } else {
          window.open(apiPageUrl, '_blank')
        }
      })
      .catch(() => {
        window.open(apiPageUrl, '_blank')
      })
  }

  const visible = useMemo(() => {
    const filtered = changes.filter(r => matchesFilter(r, filter))
    const sorted = [...filtered]
    if (sort === 'observed') {
      sorted.sort((a, b) => b.observedUTC - a.observedUTC)
    } else if (sort === 'created') {
      sorted.sort((a, b) => b.createdUTC - a.createdUTC)
    } else {
      // One whose own time isn't known goes last
      const took = (row: ChangeRow) => (row.createdUTC ? row.observedUTC - row.createdUTC : -1)
      sorted.sort((a, b) => took(b) - took(a))
    }
    return sorted
  }, [changes, filter, sort])

  // When each item was last removed, unless it was put back since: what a card says
  // of how others see a comment ends there
  const removedAt = useMemo(() => {
    const last = new Map<string, number>()
    const inTurn = [...changes].sort((a, b) => a.observedUTC - b.observedUTC)
    for (const { user, id, actionVariant, observedUTC } of inTurn) {
      if (actionVariant === 'removed') last.set(`${user} ${id}`, observedUTC)
      else if (actionVariant === 'approved') last.delete(`${user} ${id}`)
    }
    return last
  }, [changes])
  // An item removed, then approved, has a row for each: the first is its latest
  const openAtIndex = visible.findIndex(row => row.id === openAt.id && row.user === openAt.user)
  const openAtRef = useRef<HTMLDivElement>(null)
  // Once, as the page opens, and not for the first row, which the page's top
  // shows, unless the welcome banner fills it. The address forgets it, so a
  // reload shows what's new since.
  useLayoutEffect(() => {
    if (!loaded || !openAt.id) return
    if (openAtIndex > 0 || !bannerDismissed) openAtRef.current?.scrollIntoView?.()
    window.history?.replaceState(null, '', window.location.pathname)
  }, [loaded])

  const showFullBanner = !bannerDismissed
  const showSlimBanner = bannerDismissed && changes.length === 0 && loaded && !neverLoggedIn

  if (!loaded) return null

  return (
    <Page>
      {/* What the toolbar icon's ! says. The popup says why. Not a login to
          someone whose second account is signing in, which would be taken for it */}
      {neverLoggedIn && !signingIn ? (
        <MessageBanner variant="info" style={{ marginBottom: tokens.space.lg }}>
          {LOGIN_ADDS_TEXT}
        </MessageBanner>
      ) : (
        warning && (
          <MessageBanner variant="warning">
            ⚠ Your posts and comments may not be checked right now. Click the extension&apos;s icon in your toolbar to
            see why.
          </MessageBanner>
        )
      )}
      {neverLoggedIn && !offersCopies ? null : !showFullBanner ? (
        <ShowWelcomeLink onClick={() => { localStorage.removeItem('history_banner_dismissed'); setBannerDismissed(false) }}>
          show welcome message
        </ShowWelcomeLink>
      ) : neverLoggedIn ? (
        <CopiesBanner onDismiss={dismissBanner} />
      ) : (
        <FullWelcomeBanner currentUser={currentUser} warning={warning} onDismiss={dismissBanner} />
      )}

      <TitleBar>
        <h1 style={{ margin: 0 }}>History</h1>
        <NotifLogLink onClick={() => {
          setLogOpen(true)
          setTimeout(() => logSectionRef.current?.scrollIntoView({ behavior: 'smooth' }), 50)
        }}>notification log</NotifLogLink>
      </TitleBar>
      {diagStatus?.text && (
        <StatusLine>
          <StatusLineText line={diagStatus} />
        </StatusLine>
      )}
      <HistoryControls rows={changes} filter={filter} setFilter={setFilter} sort={sort} setSort={setSort} />

      {visible.length > 0 ? (
        visible.map((row, idx) => (
          // Named for its change, not its place: the browser keeps the reader's
          // place as a new one goes in above only while the rows below stay
          <ChangeCard
            key={`${row.user}-${row.id}-${row.action}-${row.observedUTC}`}
            row={row}
            isRemovedSince={(removedAt.get(`${row.user} ${row.id}`) || 0) >= row.observedUTC}
            onResolve={handleResolve}
            cardRef={idx === openAtIndex ? openAtRef : undefined}
          />
        ))
      ) : (
        <>
          {showSlimBanner && (
            <SlimWelcomeBanner currentUser={currentUser} warning={warning} />
          )}
          {!showSlimBanner && changes.length === 0 && !initialScanDone && (
            <Empty>
              <Spinner />
              Scanning your recent posts and comments…
            </Empty>
          )}
          {!showSlimBanner && (initialScanDone || changes.length > 0) && (
            <Empty>
              {changes.length === 0
                ? 'No actions observed since extension installation.'
                : 'No events match the current filter.'}
            </Empty>
          )}
        </>
      )}

      <NotificationLog
        sectionRef={logSectionRef}
        open={logOpen}
        onToggle={() => setLogOpen(!logOpen)}
        entries={notifLog}
      />
    </Page>
  )
}


const TitleBar = styled.div`
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    margin-bottom: ${tokens.space.sm};
`
// The popup's line, as when the last check was
const StatusLine = styled.div`
    font-size: 0.85em;
    color: var(--text-secondary);
    margin-bottom: ${tokens.space.md};
`
const NotifLogLink = styled.button`
    background: none;
    border: none;
    color: var(--link);
    cursor: pointer;
    font-size: 0.85em;
    padding: 0;
    text-decoration: none;
    &:hover { color: var(--link-hover); text-decoration: underline; }
`

mountPage(History)
