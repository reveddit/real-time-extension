import { useContext, useEffect, useState } from 'react'
import styled from '@emotion/styled'
import browser from 'webextension-polyfill'
import {
  getCollapseStatus,
  getOptions,
  INTERVAL_DEFAULT,
  MAX_OTHER_SUBSCRIPTIONS,
  OWN_ITEMS_CHECK_KEY,
  SavedOptions,
  sendTestNotification,
  TEST_SENT_TEXT,
  setArchiveSettings,
  updateOptions,
  writeOptions,
} from './storage'
import { MAX_WATCHED, WATCHED_KEY, watchedOf } from './archive-messages'
import { clock, useDiagStatus } from './diag-status'
import { StatusLineText } from './ui/status-line'
import {
  checksOlderToo,
  EVERY_CHECK_KEY,
  OLDER_TOO_HINT,
  OLDER_TOO_KEY,
  ownPagesPaceText,
  refreshChoiceMatters,
  refreshesEveryCheck,
  VIEWER_PAGES_KEY,
} from './own-pages-pace'
import { DEV_OWN_LIST_PAGES_KEY, DEV_VIEWER_PAGES_KEY, OWN_PAGES_ON_KEY, pagesMode } from './own-pages'
import { MECHANISM_OWN_LIST_PAGES, MECHANISM_VIEWER_PAGES } from './news'
import { haveChecksStopped, OWN_TAB_WARNINGS, VIEWER_SIGNED_OUT, VIEWER_UNAVAILABLE } from './lookup-status'
import {
  isLeftOutFor,
  isViewerSignedOut,
  isViewerWarning,
  SECOND_ACCOUNT_NEW,
  VIEWER_CONNECT_KEY,
  VIEWER_FAILURES_KEY,
  VIEWER_IDENTITY_KEY,
  VIEWER_KEY,
  VIEWER_REST_KEY,
} from './viewer'
import { setAlarm } from './common'
import { mountPage, setThemeMode, THEME_STORAGE_KEY, ThemeMode } from './ui/global'
import { Button } from './ui/components'
import { tokens } from './ui/tokens'
import { reportProblem } from './popup-report'
import { PAUSE_KEYS, readPauses } from './remote-pauses'
import {
  Actions,
  ActionNote,
  ButtonLink,
  Card,
  CardLead,
  Count,
  Group,
  GroupNote,
  NARROW,
  Row,
  Saved,
  SavedLive,
  Switch,
  Value,
  sendMessageAny,
  runtimeAny,
  useSavedMark,
} from './options-shared'
import { Sidebar } from './options-nav'
import { SecondAccount } from './options-second-account'
import { CopiesNeeded, PersonalArchive, useArchiveSettings } from './options-archive'

// The options page, in a tab of its own: groups of settings beside a sidebar
// that links to them, each change saved the moment it's made.

const Shell = styled.div`
  max-width: 880px;
  margin: 0 auto;
  padding: ${tokens.space.xl} ${tokens.space.xl} 0;
  ${NARROW} {
    padding: ${tokens.space.md} ${tokens.space.md} 0;
  }
`

const Header = styled.header`
  display: flex;
  align-items: center;
  gap: ${tokens.space.md};
  margin-bottom: 28px;
  & > img {
    width: 36px;
    height: 36px;
  }
  & h1 {
    margin: 0;
    font-size: 20px;
  }
  ${NARROW} {
    margin-bottom: ${tokens.space.sm};
  }
`

const HeaderSub = styled.div`
  color: var(--text-secondary);
  font-size: 13px;
`

// "Last check 2:14 PM · next ~2:15 PM", from the line the popup shows too, with
// a ⚠ before it while checks can't read your posts and comments
const HeaderStatus = styled.div`
  margin-left: auto;
  text-align: right;
  font-size: 12.5px;
  color: var(--text-secondary);
  ${NARROW} {
    display: none;
  }
`

const Layout = styled.div`
  display: grid;
  grid-template-columns: 208px minmax(0, 640px);
  gap: 32px;
  align-items: start;
  ${NARROW} {
    display: block;
  }
`

// Room below the last group, so a link into it brings its name to the top
const Main = styled.main`
  padding-bottom: 50vh;
`

const UndoBar = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: ${tokens.space.md};
  padding: ${tokens.space.sm} ${tokens.space.md};
  margin-bottom: ${tokens.space.md};
  border-radius: ${tokens.radius.md};
  background: var(--bg-surface);
  border: 1px solid var(--border-light);
  font-size: 13px;
`

// In the card for when Reddit stops answering the usual way, each choice under
// its situation, with a chip saying whether that situation holds now
const Situation = styled.div`
  border-top: 1px solid var(--border);
  padding-top: 10px;
  margin-top: ${tokens.space.sm};
`

const SituationHead = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${tokens.space.sm};
  font-size: 13px;
  color: var(--text-secondary);
`

// ok: the usual way; pages: through the profile pages; none: neither, as with
// no second account or while checks have stopped
const Chip = styled.span<{ state: 'ok' | 'pages' | 'none' }>`
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 9px;
  border-radius: ${tokens.radius.pill};
  font-size: 12px;
  border: 1px solid ${p => (p.state === 'pages' ? 'var(--locked-border)' : 'var(--border)')};
  color: ${p => (p.state === 'pages' ? 'var(--text-primary)' : 'var(--text-secondary)')};
  background: ${p => (p.state === 'pages' ? 'var(--locked-bg)' : 'var(--bg-primary)')};
  &::before {
    content: '';
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: ${p =>
      p.state === 'pages' ? 'var(--locked-border)' : p.state === 'ok' ? 'var(--approved-border)' : 'var(--text-muted)'};
  }
`

const SmallLink = styled(ButtonLink)`
  padding: 3px 10px;
  font-size: 12px;
`

// The sidebar's dot beside "How often it checks" while either situation holds
const NOT_THE_USUAL_WAY = "Reddit isn't answering the usual way"

// What the backup keeps in this browser (own-pages.ts, viewer-lookup.ts): since
// when the person's own list comes from the profile pages, and which view the
// connected second account checked with last, for its token
type OwnPagesOn = { since?: unknown } | null
type ViewerPagesState = { token?: unknown; view?: unknown; since?: unknown } | null
const sinceOf = (state: { since?: unknown } | null) => (typeof state?.since === 'number' ? state.since : 0)
const tokenOf = (viewer: unknown) => String((viewer as { token?: unknown } | null)?.token || '')

const NumberBox = styled.input`
  && {
    width: 64px;
    text-align: center;
  }
`

// The two stored booleans per kind ({track, notify}) have three valid states,
// which the list names. track:false with notify:true can't be chosen here and
// behaves as off in monitoring, so it shows as off.
type TrackMode = 'off' | 'badge' | 'notify'
type StatusKey = 'removal_status' | 'lock_status' | 'collapse_status'
const modeFromStatus = (s: { track?: boolean; notify?: boolean } = {}): TrackMode =>
  !s.track ? 'off' : s.notify ? 'notify' : 'badge'
const statusFromMode = (mode: TrackMode) => ({ track: mode !== 'off', notify: mode === 'notify' })
const MODES: { value: TrackMode; label: string }[] = [
  { value: 'notify', label: 'Notify and count on the icon' },
  { value: 'badge', label: 'Count on the icon only' },
  { value: 'off', label: 'Off' },
]
const KINDS: { key: StatusKey; id: string; label: string; hint?: string }[] = [
  {
    key: 'removal_status',
    id: 'removed',
    label: 'Removed',
    hint: 'Also when one is reapproved, or when one you follow is deleted by its author.',
  },
  { key: 'lock_status', id: 'locked', label: 'Locked', hint: 'Also when one is unlocked.' },
  {
    key: 'collapse_status',
    id: 'collapsed',
    label: 'Collapsed for others',
    hint: 'Your comments Reddit folds for everyone else while you see them open. Also when the comment you replied to is removed. New comments are checked once or twice, so one in a busy thread can be missed.',
  },
]
// What each kind shows: collapsed follows removed until it's saved itself
const statusOf = (options: Partial<SavedOptions>, key: StatusKey) =>
  key === 'collapse_status' ? getCollapseStatus(options) : options[key] || {}

const THEMES: { value: ThemeMode; label: string }[] = [
  { value: 'auto', label: 'Match your system' },
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' },
]

// The minutes between checks a text gives, 0 where it's no whole number of them
const minutesIn = (text: string) => {
  const minutes = Number(text.trim())
  return Number.isInteger(minutes) && minutes > 0 ? minutes : 0
}

const sendQuietly = (message: Record<string, unknown>) => sendMessageAny(message, () => void runtimeAny.lastError)

let version = ''
try {
  version = chrome.runtime.getManifest().version
} catch {
  /* ignored */
}

function Options() {
  const savedMark = useSavedMark()
  return (
    <Saved.Provider value={savedMark}>
      <OptionsPage />
      <SavedLive />
    </Saved.Provider>
  )
}

function OptionsPage() {
  const { markSaved } = useContext(Saved)
  const [options, setOptions] = useState<Partial<SavedOptions> | null>(null)
  const [archive, changeArchive] = useArchiveSettings()
  // The account the checks go by, the one last signed in to Reddit
  const [account, setAccount] = useState('')
  const [followed, setFollowed] = useState(0)
  const [watched, setWatched] = useState(0)
  const [theme, setTheme] = useState<ThemeMode>('auto')
  const [pauses, setPauses] = useState({
    collapse: false,
    watch: false,
    profiles: false,
    ownPages: false,
    viewerPages: false,
  })
  // The backup's two choices, kept in this browser (own-pages-pace.ts), and
  // what says whether the situation each applies in holds now
  const [everyCheck, setEveryCheck] = useState(false)
  const [olderToo, setOlderToo] = useState(false)
  const [ownPages, setOwnPages] = useState<OwnPagesOn>(null)
  const [viewerToken, setViewerToken] = useState('')
  const [viewerPages, setViewerPages] = useState<ViewerPagesState>(null)
  // What says whether the checks go on at all: the warning that's up, the last
  // check of the person's items, who the second account last was, whether its
  // last lookup failed, as each does while it rests, that rest, and whether one is
  // signing in, which stops them with no warning up
  const [warning, setWarning] = useState('')
  const [itemsCheck, setItemsCheck] = useState<unknown>(null)
  const [viewerIdentity, setViewerIdentity] = useState<unknown>(null)
  const [viewerFailing, setViewerFailing] = useState(false)
  const [viewerRest, setViewerRest] = useState<unknown>(null)
  const [signingIn, setSigningIn] = useState(false)
  const [intervalText, setIntervalText] = useState('')
  const [intervalError, setIntervalError] = useState('')
  // What "Turn off all notifications" changed, for its undo
  const [undo, setUndo] = useState<{ statuses: Partial<SavedOptions>; watchNotify: boolean } | null>(null)
  const [testSent, setTestSent] = useState(false)
  const [diagNote, setDiagNote] = useState('')
  const [logNote, setLogNote] = useState('')
  const [includeUser, setIncludeUser] = useState(false)
  const [hideIds, setHideIds] = useState(false)
  const [logBusy, setLogBusy] = useState(false)
  const status = useDiagStatus()

  useEffect(() => {
    // On a fresh install this page can open before the background has written
    // the defaults, where every setting would show as off. It waits until the
    // options exist, and follows changes made elsewhere after that.
    const loadOptions = () =>
      getOptions(stored => {
        if (stored && Object.keys(stored).length) setOptions(stored)
      })
    const loadFollowed = () =>
      chrome.storage.sync.get(['other_subscriptions'], res => {
        setFollowed(Object.keys(res?.other_subscriptions || {}).length)
      })
    const loadLocal = () =>
      chrome.storage.local.get(['last_logged_in_user', WATCHED_KEY, THEME_STORAGE_KEY], res => {
        setAccount(String(res?.last_logged_in_user || ''))
        setWatched(watchedOf(res?.[WATCHED_KEY]).length)
        setTheme((res?.[THEME_STORAGE_KEY] as ThemeMode) || 'auto')
      })
    const loadBackup = () =>
      chrome.storage.local.get(
        [
          EVERY_CHECK_KEY,
          OLDER_TOO_KEY,
          OWN_PAGES_ON_KEY,
          VIEWER_KEY,
          VIEWER_PAGES_KEY,
          'error_status',
          OWN_ITEMS_CHECK_KEY,
          VIEWER_IDENTITY_KEY,
          VIEWER_FAILURES_KEY,
          VIEWER_REST_KEY,
          VIEWER_CONNECT_KEY,
        ],
        res => {
          setEveryCheck(refreshesEveryCheck(res?.[EVERY_CHECK_KEY]))
          setOlderToo(checksOlderToo(res?.[OLDER_TOO_KEY]))
          setOwnPages(res?.[OWN_PAGES_ON_KEY] || null)
          setViewerToken(tokenOf(res?.[VIEWER_KEY]))
          setViewerPages(res?.[VIEWER_PAGES_KEY] || null)
          setWarning(String(res?.error_status || ''))
          setItemsCheck(res?.[OWN_ITEMS_CHECK_KEY])
          setViewerIdentity(res?.[VIEWER_IDENTITY_KEY])
          setViewerFailing(!!res?.[VIEWER_FAILURES_KEY])
          setViewerRest(res?.[VIEWER_REST_KEY])
          setSigningIn(!!res?.[VIEWER_CONNECT_KEY])
        },
      )
    // The two pages modes are read as the checks read them: 'off' never reads
    // the pages, so a choice about them can't apply
    const loadPauses = () =>
      Promise.all([
        readPauses(),
        pagesMode(DEV_OWN_LIST_PAGES_KEY, MECHANISM_OWN_LIST_PAGES),
        pagesMode(DEV_VIEWER_PAGES_KEY, MECHANISM_VIEWER_PAGES),
      ]).then(
        ([paused, own, viewer]) => setPauses({ ...paused, ownPages: own === 'off', viewerPages: viewer === 'off' }),
        () => {},
      )
    const pauseKeys = [...PAUSE_KEYS, DEV_OWN_LIST_PAGES_KEY, DEV_VIEWER_PAGES_KEY]
    const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'sync' && changes.options) loadOptions()
      if (area === 'sync' && changes.other_subscriptions) loadFollowed()
      if (area === 'local' && (changes.last_logged_in_user || changes[WATCHED_KEY] || changes[THEME_STORAGE_KEY]))
        loadLocal()
      if (area === 'local' && pauseKeys.some(key => key in changes)) loadPauses()
      // The popup's lines change the two choices too, and checks the situations
      if (area !== 'local') return
      if (changes[EVERY_CHECK_KEY]) setEveryCheck(refreshesEveryCheck(changes[EVERY_CHECK_KEY].newValue))
      if (changes[OLDER_TOO_KEY]) setOlderToo(checksOlderToo(changes[OLDER_TOO_KEY].newValue))
      if (changes[OWN_PAGES_ON_KEY]) setOwnPages(changes[OWN_PAGES_ON_KEY].newValue || null)
      if (changes[VIEWER_KEY]) setViewerToken(tokenOf(changes[VIEWER_KEY].newValue))
      if (changes[VIEWER_PAGES_KEY]) setViewerPages(changes[VIEWER_PAGES_KEY].newValue || null)
      if (changes.error_status) setWarning(String(changes.error_status.newValue || ''))
      if (changes[OWN_ITEMS_CHECK_KEY]) setItemsCheck(changes[OWN_ITEMS_CHECK_KEY].newValue)
      if (changes[VIEWER_IDENTITY_KEY]) setViewerIdentity(changes[VIEWER_IDENTITY_KEY].newValue)
      if (changes[VIEWER_FAILURES_KEY]) setViewerFailing(!!changes[VIEWER_FAILURES_KEY].newValue)
      if (changes[VIEWER_REST_KEY]) setViewerRest(changes[VIEWER_REST_KEY].newValue)
      if (changes[VIEWER_CONNECT_KEY]) setSigningIn(!!changes[VIEWER_CONNECT_KEY].newValue)
    }
    chrome.storage.onChanged.addListener(onStorageChanged)
    loadOptions()
    loadFollowed()
    loadLocal()
    loadBackup()
    loadPauses()
    return () => chrome.storage.onChanged.removeListener(onStorageChanged)
  }, [])

  // The box shows what's stored, except while it's being typed in
  const storedInterval = String(options?.interval ?? INTERVAL_DEFAULT)
  const [typing, setTyping] = useState(false)
  useEffect(() => {
    if (!typing) setIntervalText(storedInterval)
  }, [storedInterval, typing])
  // A tab closed with the number still being typed never leaves the box, so it's
  // saved as the page goes, and not before, as "15" starts as 1
  useEffect(() => {
    const minutes = minutesIn(intervalText)
    if (!typing || !options || !minutes || String(minutes) === storedInterval) return
    const saveNow = () => {
      writeOptions(options, { interval: minutes }).catch(() => {})
      setAlarm(minutes)
    }
    window.addEventListener('pagehide', saveNow)
    return () => window.removeEventListener('pagehide', saveNow)
  }, [typing, intervalText, storedInterval, options])

  const loaded = !!options && !!archive
  // Links into a group (#second-account, #personal-archive) land once it's there
  useEffect(() => {
    const id = window.location?.hash?.slice(1)
    if (loaded && id) document.getElementById(id)?.scrollIntoView?.()
  }, [loaded])

  if (!options || !archive) return <Shell>Loading…</Shell>

  // Written field by field; a refused write shows what's stored again
  const save = (id: string, changes: Partial<SavedOptions>, after?: () => void) => {
    setOptions(was => was && { ...was, ...changes })
    updateOptions(changes).then(
      () => {
        markSaved(id)
        after?.()
      },
      () => getOptions(stored => stored && setOptions(stored)),
    )
  }

  const setMode = (key: StatusKey, id: string, mode: TrackMode) => {
    setUndo(null)
    const changes: Partial<SavedOptions> = { [key]: statusFromMode(mode) }
    // Collapsed shows removed's setting until it has its own: keep what it showed
    if (key === 'removal_status' && !options.collapse_status) changes.collapse_status = getCollapseStatus(options)
    save(id, changes, () => sendQuietly({ action: 'update-badge' }))
  }

  const notifying = KINDS.filter(({ key }) => modeFromStatus(statusOf(options, key)) === 'notify')
  const watchNotifies = archive.on && archive.watchNotify
  // Off stays off: only notifying kinds drop to the count on the icon
  const turnOffAll = () => {
    const statuses: Partial<SavedOptions> = {}
    const quiet: Partial<SavedOptions> = {}
    for (const { key } of notifying) {
      statuses[key] = statusFromMode('notify')
      quiet[key] = statusFromMode('badge')
    }
    setUndo({ statuses, watchNotify: watchNotifies })
    if (notifying.length) save('notifications', quiet, () => sendQuietly({ action: 'update-badge' }))
    if (watchNotifies) changeArchive('watch-notify', { watchNotify: false })
  }
  const undoTurnOff = () => {
    if (!undo) return
    if (Object.keys(undo.statuses).length)
      save('notifications', undo.statuses, () => sendQuietly({ action: 'update-badge' }))
    if (undo.watchNotify) setArchiveSettings({ watchNotify: true }).catch(() => {})
    setUndo(null)
  }

  const saveInterval = () => {
    setTyping(false)
    const minutes = minutesIn(intervalText)
    if (!minutes) {
      setIntervalError('Not saved: enter a whole number of minutes, 1 or more.')
      setIntervalText(storedInterval)
      return
    }
    setIntervalError('')
    setIntervalText(String(minutes))
    if (String(minutes) !== storedInterval) save('interval', { interval: minutes }, () => setAlarm(minutes))
  }

  // The backup's choices: shown at once, then written whole to this browser's
  // storage, as the popup's lines write them; shown as they were if the
  // browser refuses the write
  const changeLocalChoice = (id: string, key: string, on: boolean, show: (on: boolean) => void) => {
    show(on)
    browser.storage.local.set({ [key]: on }).then(
      () => markSaved(id),
      () => show(!on),
    )
  }
  // As the checks go by the interval stored, so does what the card says of it
  const paceOptions = { interval: Number(storedInterval) }
  const paceMatters = refreshChoiceMatters(paceOptions)
  const pace = ownPagesPaceText(paceOptions, everyCheck)
  const now = Date.now()
  const ownSince = sinceOf(ownPages)
  const viewerOnPages = !!viewerToken && viewerPages?.token === viewerToken && viewerPages?.view === 'pages'
  const viewerSince = viewerOnPages ? sinceOf(viewerPages) : 0
  // While the checks have stopped, as a warning says, neither chip says they go on,
  // nor does the choice about new posts and comments, which says what it changes.
  // The second account's says why it isn't read through, in its section's
  // words, and that section says its reads go on only where the chip does.
  const stopped = signingIn || haveChecksStopped(warning, itemsCheck)
  // Nor does that choice say new ones are picked up while one of the two tabs keeps
  // failing, or while reading the person's own pages is paused
  const noPace = stopped || pauses.ownPages || OWN_TAB_WARNINGS.has(warning)
  const viewerSignedOut = warning === VIEWER_SIGNED_OUT || isViewerSignedOut({ token: viewerToken }, viewerIdentity)
  const viewerLeftOut = isLeftOutFor(viewerRest, viewerToken, account)
  const viewerNotRead = !viewerToken
    ? 'Not connected'
    : viewerSignedOut
      ? 'Signed out of Reddit'
      : warning === VIEWER_UNAVAILABLE || (viewerFailing && !stopped)
        ? 'Not answered right now'
        : (stopped || viewerLeftOut || warning === SECOND_ACCOUNT_NEW) && 'Connected'

  const changeTheme = (mode: ThemeMode) => {
    setTheme(mode)
    setThemeMode(mode)
    markSaved('theme')
  }

  const runCheckNow = () =>
    sendMessageAny(
      { action: 'run-check-now' },
      (resp: { started?: boolean; throttled?: boolean; private?: boolean }) => {
        if (runtimeAny.lastError || !resp) {
          setDiagNote("Couldn't start a check. Try reopening this page.")
          return
        }
        setDiagNote(
          resp.private
            ? 'To run a check, open these options in a normal window, not a private or incognito one.'
            : resp.throttled
              ? 'A check you started already ran in the last minute.'
              : 'Check started. Wait about 30 seconds, then copy the log.',
        )
      },
    )

  const copyLog = () => {
    setLogBusy(true)
    sendMessageAny(
      { action: 'get-diag-log', includeUsername: includeUser, hideIds },
      (resp: { text?: string; error?: string }) => {
        setLogBusy(false)
        if (runtimeAny.lastError || !resp || resp.error || typeof resp.text !== 'string') {
          setLogNote("Couldn't read the log. Try reopening this page.")
          return
        }
        const text = resp.text
        navigator.clipboard.writeText(text).then(
          () => setLogNote(`Copied ${text.split('\n').length} lines.`),
          () => setLogNote("Couldn't copy: the clipboard isn't available."),
        )
      },
    )
  }

  const clearLog = () =>
    sendMessageAny({ action: 'clear-diag-log' }, () => {
      if (runtimeAny.lastError) return
      setLogNote('Log cleared.')
    })

  return (
    <Shell>
      <Header>
        <img src="/icons/icon.svg" alt="" />
        <div>
          <h1>Reveddit Real-Time options</h1>
          <HeaderSub>Changes save as you make them.</HeaderSub>
        </div>
        {status?.text && (
          <HeaderStatus>
            <StatusLineText line={{ ...status, text: status.text.charAt(0).toUpperCase() + status.text.slice(1) }} />
          </HeaderStatus>
        )}
      </Header>
      <Layout>
        <Sidebar version={version} alerts={ownPages || viewerOnPages ? { checking: NOT_THE_USUAL_WAY } : undefined} />
        <Main>
          <Group id="notifications" title="Notifications" lead="What you're told about, and how.">
            {undo && (
              <UndoBar role="status">
                Notifications are off. Counts on the icon stay.
                <Button variant="secondary" onClick={undoTurnOff}>
                  Undo
                </Button>
              </UndoBar>
            )}
            <Card>
              <h3>Your posts and comments, and the ones you follow</h3>
              {KINDS.map(({ key, id, label, hint }) => {
                const mode = modeFromStatus(statusOf(options, key))
                return (
                  <Row
                    key={id}
                    id={id}
                    label={label}
                    hint={hint}
                    paused={key === 'collapse_status' && mode !== 'off' && pauses.collapse}
                    stack
                  >
                    <select id={id} value={mode} onChange={e => setMode(key, id, e.target.value as TrackMode)}>
                      {MODES.map(m => (
                        <option key={m.value} value={m.value}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </Row>
                )
              })}
            </Card>
            <GroupNote>
              &quot;Count on the icon only&quot; puts a number on the toolbar icon and a line on History, with no
              notification. &quot;Off&quot; leaves it out entirely.
            </GroupNote>
            <Card>
              <h3>People you watch</h3>
              <Row
                id="watch-notify"
                label="Notify me of their removed posts and comments"
                dim={!archive.on}
                why={<CopiesNeeded change={changeArchive} />}
                paused={archive.on && archive.watchNotify && pauses.watch}
              >
                <Switch
                  id="watch-notify"
                  checked={archive.watchNotify}
                  disabled={!archive.on}
                  onChange={watchNotify => {
                    setUndo(null)
                    changeArchive('watch-notify', { watchNotify })
                  }}
                />
              </Row>
            </Card>
            <Actions>
              <Button variant="secondary" onClick={turnOffAll} disabled={!notifying.length && !watchNotifies}>
                Turn off all notifications
              </Button>
              <Button
                variant="secondary"
                onClick={() =>
                  sendTestNotification().then(
                    () => setTestSent(true),
                    () => setTestSent(true),
                  )
                }
              >
                Send a test notification
              </Button>
              {testSent && <ActionNote role="status">{TEST_SENT_TEXT}</ActionNote>}
            </Actions>
          </Group>

          <Group
            id="whats-checked"
            title="Whose posts it checks"
            lead="Your own posts and comments are checked for removals, and so are any others you choose."
          >
            <Card>
              <Row
                label="Your account"
                hint="The one you're signed in to Reddit with. Your other accounts aren't checked."
              >
                <Value>{account ? `u/${account}` : 'None yet'}</Value>
              </Row>
              <Row
                label="Posts and comments you follow"
                hint={`Follow one with the bell under it on Reddit, or from the extension's popup while you're on its page. Up to ${MAX_OTHER_SUBSCRIPTIONS}.`}
              >
                <Count>{followed}</Count>
                <ButtonLink href="/src/other.html" target="_blank">
                  Manage ↗
                </ButtonLink>
              </Row>
              <Row
                label="People you watch"
                hint={`Watch someone from the extension's popup while you're on their profile page. Up to ${MAX_WATCHED}.`}
                dim={!archive.on}
                why={<CopiesNeeded change={changeArchive} />}
                paused={archive.on && watched > 0 && pauses.watch}
              >
                <Count>{watched}</Count>
                <ButtonLink href="/src/removals.html#watched" target="_blank">
                  Manage ↗
                </ButtonLink>
              </Row>
            </Card>
          </Group>

          <PersonalArchive settings={archive} change={changeArchive} profilesPaused={pauses.profiles} />

          <SecondAccount readThrough={!viewerNotRead} again={isViewerWarning(warning)} />

          <Group
            id="checking"
            title="How often it checks"
            lead="The time between checks, and what happens when Reddit stops answering the usual way."
          >
            <Card>
              <Row
                id="interval"
                label="Minutes between checks"
                hint={`Default ${INTERVAL_DEFAULT}. The extension waits longer by itself when Reddit asks it to slow down.`}
                error={intervalError}
              >
                <NumberBox
                  id="interval"
                  type="text"
                  inputMode="numeric"
                  value={intervalText}
                  onChange={e => {
                    setTyping(true)
                    setIntervalText(e.target.value)
                  }}
                  onBlur={saveInterval}
                  onKeyDown={e => {
                    if (e.key === 'Enter') saveInterval()
                  }}
                />
              </Row>
            </Card>
            <Card>
              <h3>When Reddit stops answering the usual way</h3>
              <CardLead>
                Sometimes Reddit stops answering the extension the usual way.{' '}
                {!pauses.ownPages && 'Checks then go on by reading your profile pages, which downloads more. '}
                These choices apply only while that lasts.
              </CardLead>
              <Situation>
                <SituationHead>
                  <span>Your posts and comments</span>
                  <Chip state={stopped ? 'none' : ownPages ? 'pages' : 'ok'}>
                    {stopped
                      ? 'Not being checked right now'
                      : !ownPages
                        ? 'Checked the usual way'
                        : `Checked through your profile page${ownSince ? ` since ${clock(ownSince, now)}` : ''}`}
                  </Chip>
                </SituationHead>
                <Row
                  id="every-check"
                  label="Pick up new posts and comments within a check or two"
                  hint={paceMatters ? (noPace ? pace.cost : `${pace.now} ${pace.cost}`) : undefined}
                  dim={!paceMatters}
                  why={noPace ? 'Your checks are 5 minutes or more apart, so this makes no difference.' : pace.now}
                  paused={everyCheck && pauses.ownPages}
                >
                  <Switch
                    id="every-check"
                    checked={everyCheck}
                    disabled={!paceMatters}
                    onChange={on => changeLocalChoice('every-check', EVERY_CHECK_KEY, on, setEveryCheck)}
                  />
                </Row>
              </Situation>
              <Situation>
                <SituationHead>
                  <span>Second account</span>
                  <Chip state={viewerNotRead ? 'none' : viewerOnPages ? 'pages' : 'ok'}>
                    {viewerNotRead ||
                      (viewerOnPages
                        ? `Reading your profile pages${viewerSince ? ` since ${clock(viewerSince, now)}` : ''}`
                        : 'Reads the usual way')}
                  </Chip>
                </SituationHead>
                <Row
                  id="older-too"
                  label="Check your older posts and comments too"
                  hint={OLDER_TOO_HINT}
                  dim={!viewerToken}
                  why={
                    <>
                      Needs a second account.
                      <SmallLink href="#second-account">Connect one</SmallLink>
                    </>
                  }
                  paused={olderToo && pauses.viewerPages}
                >
                  <Switch
                    id="older-too"
                    checked={olderToo}
                    disabled={!viewerToken}
                    onChange={on => changeLocalChoice('older-too', OLDER_TOO_KEY, on, setOlderToo)}
                  />
                </Row>
              </Situation>
            </Card>
          </Group>

          <Group id="on-reddit" title="On Reddit's pages" lead="What the extension adds to Reddit's own pages.">
            <Card>
              <Row
                id="bell"
                label="Show a bell under posts and comments, for following them"
                hint={`On old Reddit, it's a "follow-rev" link instead.`}
              >
                <Switch
                  id="bell"
                  checked={!options.hide_subscribe}
                  onChange={on => save('bell', { hide_subscribe: !on })}
                />
              </Row>
              <Row
                id="mark"
                label="Mark your removed and locked posts and comments"
                hint="Red for removed and gold for locked, on threads and on your profile."
              >
                <Switch
                  id="mark"
                  checked={options.highlight_own_profile_status !== false}
                  onChange={on => save('mark', { highlight_own_profile_status: on })}
                />
              </Row>
            </Card>
          </Group>

          <Group id="appearance" title="Appearance">
            <Card>
              <Row
                id="theme"
                label="Theme"
                hint="For the extension's own pages, the popup included. The popup's theme button goes through the same three."
              >
                <select id="theme" value={theme} onChange={e => changeTheme(e.target.value as ThemeMode)}>
                  {THEMES.map(t => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </Row>
            </Card>
          </Group>

          <Group
            id="troubleshooting"
            title="Troubleshooting"
            lead="If removals seem to be missed, run a check, then send the log with a report."
          >
            <Card>
              <Actions>
                <Button variant="secondary" onClick={runCheckNow}>
                  Check now
                </Button>
                <Button variant="secondary" onClick={() => reportProblem({ closeWindow: false, hideIds })}>
                  Report a problem ↗
                </Button>
                {diagNote && <ActionNote role="status">{diagNote}</ActionNote>}
              </Actions>
              <h3>The log</h3>
              <CardLead>
                The log stays on this device until you send it with a report or paste it somewhere. It lists the ids of
                your recent posts and comments, which help the developer see what was missed. Your username is left out,
                but anyone can find it from those ids. Only the developer sees a private report. One posted on GitHub is
                public, and the form takes the ids out first.
              </CardLead>
              <Row
                id="include-user"
                label="Include your username"
                hint='Applies to "Copy the log" below, until you close this page.'
              >
                <Switch id="include-user" checked={includeUser} onChange={setIncludeUser} />
              </Row>
              <Row
                id="hide-ids"
                label="Hide post and comment ids"
                hint='Swaps each id for a stand-in, in "Report a problem" too, until you close this page. Leave the ids in if you can: without them, a missed removal is harder to look into.'
              >
                <Switch id="hide-ids" checked={hideIds} onChange={setHideIds} />
              </Row>
              <Actions>
                <Button variant="secondary" onClick={copyLog} disabled={logBusy}>
                  Copy the log
                </Button>
                <Button variant="secondary" onClick={clearLog}>
                  Clear the log
                </Button>
                {logNote && <ActionNote role="status">{logNote}</ActionNote>}
              </Actions>
            </Card>
          </Group>
        </Main>
      </Layout>
    </Shell>
  )
}

mountPage(Options)
