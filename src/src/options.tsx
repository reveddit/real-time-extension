import { useState, useEffect } from 'react'
import styled from '@emotion/styled'
import browser from 'webextension-polyfill'
import {
  getCollapseStatus,
  getOptions,
  INTERVAL_DEFAULT,
  SEEN_COUNT_DEFAULT,
  saveOptions,
  setArchiveSettings,
} from './storage'
import { DiagStatus, StatusLine, formatDiagStatus } from './diag-status'
import { StatusLineText } from './ui/status-line'
import {
  checksOlderToo,
  EVERY_CHECK_KEY,
  OLDER_TOO_HINT,
  OLDER_TOO_KEY,
  ownPagesPaceText,
  refreshChoiceMatters,
  refreshesEveryCheck,
} from './own-pages-pace'
import { setAlarm } from './common'
import { mountPage, setThemeMode, THEME_STORAGE_KEY, ThemeMode } from './ui/global'
import { BlueLink, Button, SectionHeader, MessageBanner } from './ui/components'
import { tokens } from './ui/tokens'
import { Note, Hint, DiagActions, Field, FieldStack, CheckField, sendMessageAny, runtimeAny } from './options-shared'
import { SecondAccount } from './options-second-account'
import { PersonalArchive } from './options-archive'

const Page = styled.div`
  width: 380px;
  min-height: 300px;
  padding: ${tokens.space.lg};
`

const TopBar = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: ${tokens.space.md};
  margin-bottom: ${tokens.space.md};
`

const Title = styled.h1`
  margin: 0;
  font-size: 18px;
`

// && beats Field's "& > select" 90px width rule — these labels are longer.
const ModeSelect = styled.select`
  && {
    width: auto;
    min-width: 175px;
    text-align: left;
  }
`

const LinkRow = styled.div`
  font-size: 0.9em;
  margin-top: ${tokens.space.xs};
`

const Footer = styled.div`
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-top: ${tokens.space.lg};
  padding-top: ${tokens.space.md};
  border-top: 1px solid var(--border);
  gap: ${tokens.space.md};
`

// The two stored booleans per type ({track, notify}) have three valid states;
// the picker names them. track:false with notify:true is unreachable from this
// UI and behaves as 'off' in monitoring, so it displays as 'off'.
type TrackMode = 'off' | 'badge' | 'notify'
const modeFromStatus = (s: { track?: boolean; notify?: boolean }): TrackMode =>
  !s.track ? 'off' : s.notify ? 'notify' : 'badge'
const MODE_OPTIONS: { value: TrackMode; label: string }[] = [
  { value: 'notify', label: 'badge + notifications' },
  { value: 'badge', label: 'badge only' },
  { value: 'off', label: 'off' },
]

function Options() {
  const [interval, setInterval_] = useState('')
  const [seenCount, setSeenCount] = useState('')
  const [removedMode, setRemovedMode] = useState<TrackMode>('off')
  const [lockedMode, setLockedMode] = useState<TrackMode>('off')
  const [collapsedMode, setCollapsedMode] = useState<TrackMode>('off')
  const [hideSubscribe, setHideSubscribe] = useState(false)
  const [highlightOwnProfileStatus, setHighlightOwnProfileStatus] = useState(true)
  // New posts and comments picked up from the profile pages at every check,
  // kept in this browser and written the moment it changes (own-pages-pace.ts)
  const [everyCheck, setEveryCheck] = useState(false)
  // Older posts and comments read further down in turns while the second
  // account checks through the profile pages, the same way (own-pages-pace.ts)
  const [olderToo, setOlderToo] = useState(false)
  const [themeMode, setThemeModeState] = useState<ThemeMode>('auto')
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [diagIncludeUser, setDiagIncludeUser] = useState(false)
  const [diagHideIds, setDiagHideIds] = useState(false)
  const [diagStatus, setDiagStatus] = useState('')
  const [statusLine, setStatusLine] = useState<StatusLine | null>(null)
  const [diagBusy, setDiagBusy] = useState(false)

  useEffect(() => {
    // On a fresh install this page can mount before the background's
    // initStorage has written the defaults. Rendering that empty state would
    // show every setting as off — and "save" would persist it. Stay on the
    // loading screen until the options object exists, picking it up via
    // onChanged when initStorage lands.
    let optionsLoaded = false
    const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'sync' && changes.options) tryLoadOptions()
    }
    const tryLoadOptions = () => {
      getOptions(options => {
        if (optionsLoaded || !options || !Object.keys(options).length) return
        optionsLoaded = true
        chrome.storage.onChanged.removeListener(onStorageChanged)
        const opts = options
        const removal = opts.removal_status || {}
        const lock = opts.lock_status || {}
        setInterval_(String(opts.interval ?? INTERVAL_DEFAULT))
        setSeenCount(String(opts.seen_count || SEEN_COUNT_DEFAULT))
        setRemovedMode(modeFromStatus(removal))
        setLockedMode(modeFromStatus(lock))
        setCollapsedMode(modeFromStatus(getCollapseStatus(opts)))
        setHideSubscribe(!!opts.hide_subscribe)
        setHighlightOwnProfileStatus(opts.highlight_own_profile_status !== false)
        setLoaded(true)
      })
    }
    chrome.storage.onChanged.addListener(onStorageChanged)
    tryLoadOptions()
    chrome.storage.local.get([THEME_STORAGE_KEY, EVERY_CHECK_KEY, OLDER_TOO_KEY], res => {
      setThemeModeState((res?.[THEME_STORAGE_KEY] as ThemeMode) || 'auto')
      setEveryCheck(refreshesEveryCheck(res?.[EVERY_CHECK_KEY]))
      setOlderToo(checksOlderToo(res?.[OLDER_TOO_KEY]))
    })
    sendMessageAny({ action: 'get-diag-status' }, (resp: DiagStatus) => {
      if (runtimeAny.lastError || !resp || resp.error) return
      const line = formatDiagStatus(resp)
      if (line.text) setStatusLine(line)
    })
    return () => chrome.storage.onChanged.removeListener(onStorageChanged)
  }, [])

  // The popup's lines about the profile pages can change them while this page is open
  useEffect(() => {
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && changes[EVERY_CHECK_KEY]) {
        setEveryCheck(refreshesEveryCheck(changes[EVERY_CHECK_KEY].newValue))
      }
      if (area === 'local' && changes[OLDER_TOO_KEY]) {
        setOlderToo(checksOlderToo(changes[OLDER_TOO_KEY].newValue))
      }
    }
    chrome.storage.onChanged.addListener(listener)
    return () => chrome.storage.onChanged.removeListener(listener)
  }, [])
  // Shown at once, then written; shown as it was if the browser refuses the write
  const changeEveryCheck = (on: boolean) => {
    setEveryCheck(on)
    browser.storage.local.set({ [EVERY_CHECK_KEY]: on }).catch(() => setEveryCheck(!on))
  }
  const changeOlderToo = (on: boolean) => {
    setOlderToo(on)
    browser.storage.local.set({ [OLDER_TOO_KEY]: on }).catch(() => setOlderToo(!on))
  }

  const copyDiagLog = () => {
    setDiagBusy(true)
    sendMessageAny(
      { action: 'get-diag-log', includeUsername: diagIncludeUser, hideIds: diagHideIds },
      (resp: { text?: string; error?: string }) => {
        setDiagBusy(false)
        if (runtimeAny.lastError || !resp || resp.error || typeof resp.text !== 'string') {
          setDiagStatus('could not read the log, try reopening this page')
          return
        }
        const text = resp.text
        navigator.clipboard.writeText(text).then(
          () => setDiagStatus(`copied ${text.split('\n').length} lines to the clipboard`),
          () => setDiagStatus('copy failed, clipboard unavailable'),
        )
      },
    )
  }

  const clearDiagLogClick = () => {
    sendMessageAny({ action: 'clear-diag-log' }, () => {
      if (runtimeAny.lastError) return
      setDiagStatus('log cleared')
    })
  }

  const runCheckNow = () => {
    sendMessageAny({ action: 'run-check-now' }, (resp: { started?: boolean; throttled?: boolean }) => {
      if (runtimeAny.lastError || !resp) {
        setDiagStatus('could not start a check, try reopening this page')
        return
      }
      setDiagStatus(
        resp.throttled
          ? 'a manual check already ran in the last minute'
          : 'check started, wait about 30 seconds, then copy the log',
      )
    })
  }

  const handleThemeChange = (mode: ThemeMode) => {
    setThemeModeState(mode)
    setThemeMode(mode)
  }

  const resetDefaults = () => {
    setInterval_(String(INTERVAL_DEFAULT))
    setSeenCount(String(SEEN_COUNT_DEFAULT))
  }

  const saveAndClose = () => {
    const intervalNum = Number(interval)
    const seenCountNum = Number(seenCount)

    const refuse = (message: string) => {
      setError(message)
      setTimeout(() => setError(''), 2800)
    }
    if (!(Number.isInteger(intervalNum) && intervalNum > 0)) {
      return refuse('"minutes between Reddit checks" must be a positive integer')
    }
    if (!(Number.isInteger(seenCountNum) && seenCountNum > 0)) {
      return refuse('"same-status count before alert" must be a positive integer')
    }

    setError('')
    saveOptions(
      {
        seen_count: seenCountNum,
        interval: intervalNum,
        removal_status: { track: removedMode !== 'off', notify: removedMode === 'notify' },
        lock_status: { track: lockedMode !== 'off', notify: lockedMode === 'notify' },
        collapse_status: { track: collapsedMode !== 'off', notify: collapsedMode === 'notify' },
        hide_subscribe: hideSubscribe,
        highlight_own_profile_status: highlightOwnProfileStatus,
      },
      () => {
        setAlarm(intervalNum)
        chrome.runtime.sendMessage({ action: 'update-badge' })
        window.close()
      },
    )
  }

  if (!loaded) return <Page>Loading…</Page>

  return (
    <Page>
      <TopBar>
        <Title>Options</Title>
        <Button variant="primary" onClick={saveAndClose}>
          save
        </Button>
      </TopBar>

      <SectionHeader>Subscriptions</SectionHeader>
      <FieldStack>
        <Field>
          <label>other subscriptions</label>
          <BlueLink target="_blank" href="/src/other.html">
            manage ↗
          </BlueLink>
        </Field>
      </FieldStack>

      <SecondAccount />

      <PersonalArchive />

      <SectionHeader>Tracking &amp; notification</SectionHeader>
      <FieldStack>
        <Field>
          <label>removed content</label>
          <ModeSelect value={removedMode} onChange={e => setRemovedMode(e.target.value as TrackMode)}>
            {MODE_OPTIONS.map(o => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </ModeSelect>
        </Field>
        <Field>
          <label>locked content</label>
          <ModeSelect value={lockedMode} onChange={e => setLockedMode(e.target.value as TrackMode)}>
            {MODE_OPTIONS.map(o => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </ModeSelect>
        </Field>
        <Field>
          <label>
            your comments collapsed for others
            <Hint>
              Reddit can fold a comment of yours for everyone else while you see it open. New comments are checked once
              or twice, and one in a busy thread can be missed.
            </Hint>
          </label>
          <ModeSelect value={collapsedMode} onChange={e => setCollapsedMode(e.target.value as TrackMode)}>
            {MODE_OPTIONS.map(o => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </ModeSelect>
        </Field>
      </FieldStack>
      {[removedMode, lockedMode, collapsedMode].includes('notify') && (
        <LinkRow>
          <BlueLink
            href="#"
            onClick={e => {
              e.preventDefault()
              // A UI macro, not a setting: drops "badge + notifications" to
              // "badge only". Never upgrades "off" — that would re-enable
              // tracking the user turned off.
              if (removedMode === 'notify') setRemovedMode('badge')
              if (lockedMode === 'notify') setLockedMode('badge')
              if (collapsedMode === 'notify') setCollapsedMode('badge')
              // And watching's (options-archive.tsx), kept in this browser and
              // written at once, as that section's controls are
              setArchiveSettings({ watchNotify: false })
            }}
          >
            turn off all notifications
          </BlueLink>
        </LinkRow>
      )}
      <Note>"badge only" counts changes on the toolbar icon and in history, without showing system notifications.</Note>

      <SectionHeader>Polling</SectionHeader>
      <FieldStack>
        <Field>
          <label>
            minutes between Reddit checks
            <Hint>
              How often the extension checks Reddit for removed content. Increase this if Reddit rate-limits you (429
              errors).
            </Hint>
          </label>
          <input type="text" value={interval} onChange={e => setInterval_(e.target.value)} />
        </Field>
        <Field>
          <label>same-status count before alert</label>
          <input type="text" value={seenCount} onChange={e => setSeenCount(e.target.value)} />
        </Field>
        {/* Checks 5 minutes or more apart pick them up as often as it would either way */}
        {refreshChoiceMatters({ interval: Number(interval) }) && (
          <Field>
            <label>
              pick up new posts and comments within a check or two
              <Hint>
                Only matters while Reddit isn&apos;t answering the usual way and your posts and comments are checked
                through your Reddit profile page. {ownPagesPaceText({ interval: Number(interval) }, false).now}{' '}
                {ownPagesPaceText({ interval: Number(interval) }, false).cost}
              </Hint>
            </label>
            <input type="checkbox" checked={everyCheck} onChange={e => changeEveryCheck(e.target.checked)} />
          </Field>
        )}
        {/* Beside it, the other choice for while Reddit isn't answering the usual way */}
        <Field>
          <label>
            check older posts and comments too
            <Hint>{OLDER_TOO_HINT}</Hint>
          </label>
          <input type="checkbox" checked={olderToo} onChange={e => changeOlderToo(e.target.checked)} />
        </Field>
        <CheckField label="hide subscribe button" checked={hideSubscribe} onChange={setHideSubscribe} />
        <CheckField
          label="flag your removed/locked content on your own profile"
          checked={highlightOwnProfileStatus}
          onChange={setHighlightOwnProfileStatus}
        />
      </FieldStack>

      <SectionHeader>Appearance</SectionHeader>
      <FieldStack>
        <Field>
          <label>theme</label>
          <select value={themeMode} onChange={e => handleThemeChange(e.target.value as ThemeMode)}>
            <option value="auto">auto</option>
            <option value="dark">dark</option>
            <option value="light">light</option>
          </select>
        </Field>
      </FieldStack>

      <SectionHeader>Diagnostics</SectionHeader>
      <Note>
        If removal detection seems broken, run a check, then copy the log and include it in a GitHub issue or email. The
        log stays on this device. Nothing is sent automatically. Your username is left out unless you include it. The
        log lists the ids of your recent posts and comments, which let the developer check what happened to them, so
        leave them in if you can. Hidden, each becomes a stand-in that can&apos;t be traced back, as long as your
        username stays out too.
      </Note>
      <FieldStack>
        <CheckField label="include username in copied log" checked={diagIncludeUser} onChange={setDiagIncludeUser} />
        <CheckField label="hide post and comment ids" checked={diagHideIds} onChange={setDiagHideIds} />
      </FieldStack>
      <DiagActions>
        <Button onClick={runCheckNow}>check now</Button>
        <Button onClick={copyDiagLog} disabled={diagBusy}>
          copy log
        </Button>
        <Button onClick={clearDiagLogClick}>clear log</Button>
      </DiagActions>
      {diagStatus ? (
        <Note>{diagStatus}</Note>
      ) : (
        statusLine && (
          <Note>
            <StatusLineText line={statusLine} />
          </Note>
        )
      )}

      {error && <MessageBanner variant="warning">{error}</MessageBanner>}

      <Footer>
        <BlueLink
          href="#"
          onClick={e => {
            e.preventDefault()
            resetDefaults()
          }}
        >
          reset to defaults
        </BlueLink>
        <Button variant="primary" onClick={saveAndClose}>
          save
        </Button>
      </Footer>
    </Page>
  )
}

mountPage(Options)
