import { useState, useEffect } from 'react'
import { BlueLink, Button, SectionHeader } from './ui/components'
import {
  ARCHIVE_DAYS,
  ARCHIVE_SETTINGS_KEY,
  ArchiveSettings,
  archiveSettingsOf,
  getArchiveSettings,
  setArchiveSettings,
} from './storage'
import { ARCHIVE_USAGE, ARCHIVE_CLEAR } from './archive-messages'
import { inIncognitoContext } from './viewer'
import { Note, Hint, DiagActions, Field, FieldStack, CheckField, ConfirmDialog, sendMessageAny, runtimeAny } from './options-shared'

// "12,345 comments and 67 posts kept, about 9 MB", from the totals the store
// keeps (approximate), each kind counted apart and left out when there's none
const counted = (count: number, kind: string) => `${count.toLocaleString('en-US')} ${count === 1 ? kind : `${kind}s`}`
const usageLine = ({ comments, posts, bytes }: { comments: number; posts: number; bytes: number }) =>
  comments || posts
    ? `${[comments && counted(comments, 'comment'), posts && counted(posts, 'post')].filter(Boolean).join(' and ')} kept, about ${
        bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${Math.round(bytes / 1024 / 1024)} MB`
      }`
    : 'No posts or comments kept yet.'

// The personal archive's controls (archive-*.ts). They're kept in this browser,
// apart from the synced options: each writes the moment it changes, not with
// the page's save, and follows a change made elsewhere, such as an invite.
export function PersonalArchive() {
  const [settings, setSettings] = useState<ArchiveSettings | null>(null)
  const [usage, setUsage] = useState('')
  const [confirmFrom, setConfirmFrom] = useState<HTMLElement | null>(null)
  const [clearFailed, setClearFailed] = useState(false)

  const loadUsage = () =>
    sendMessageAny({ action: ARCHIVE_USAGE }, (resp: { ok?: boolean; comments: number; posts: number; bytes: number }) => {
      void runtimeAny.lastError
      setUsage(resp?.ok ? usageLine(resp) : '')
    })

  useEffect(() => {
    getArchiveSettings().then(setSettings, () => setSettings(archiveSettingsOf(undefined)))
    loadUsage()
    const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local' || !(ARCHIVE_SETTINGS_KEY in changes)) return
      setSettings(archiveSettingsOf(changes[ARCHIVE_SETTINGS_KEY].newValue))
      loadUsage()
    }
    chrome.storage.onChanged.addListener(onStorageChanged)
    return () => chrome.storage.onChanged.removeListener(onStorageChanged)
  }, [])

  // A link to this section (#personal-archive), as the what's-new page has,
  // once the section is drawn
  const drawn = !!settings
  useEffect(() => {
    if (drawn && window.location.hash === '#personal-archive') {
      setTimeout(() => document.getElementById('personal-archive')?.scrollIntoView(), 0)
    }
  }, [drawn])

  // Shown at once, then written: the write's storage event confirms it
  const change = (changes: { on?: boolean; days?: number; profiles?: boolean; watchNotify?: boolean }) => {
    setSettings(was => was && { ...was, ...changes })
    setArchiveSettings(changes)
  }

  if (!settings) return null
  return (
    <>
      <SectionHeader id="personal-archive">Posts and comments you read</SectionHeader>
      {inIncognitoContext() ? (
        <Note>
          Private and incognito windows keep no copies of the posts and comments you read. Change this from a normal
          window.
        </Note>
      ) : (
        <>
          <FieldStack>
            <CheckField
              label="Keep a private copy of posts and comments you read (only in this browser)"
              checked={settings.on}
              onChange={on => change({ on })}
            />
            {settings.on && (
              <CheckField
                label="Keep posts and comments from every profile page I open"
                checked={settings.profiles}
                onChange={profiles => change({ profiles })}
              />
            )}
            {settings.on && (
              <CheckField
                label="Tell me when someone I watch has a post or comment removed"
                checked={settings.watchNotify}
                onChange={watchNotify => change({ watchNotify })}
              />
            )}
            <Field>
              <label>
                keep each copy for
                <Hint>Ones moderators or Reddit removed have no time limit.</Hint>
              </label>
              <select value={settings.days} onChange={e => change({ days: Number(e.target.value) })}>
                {ARCHIVE_DAYS.map(days => (
                  <option key={days} value={days}>
                    {days} days
                  </option>
                ))}
              </select>
            </Field>
            {settings.on && (
              <Field>
                <label>removed after you read them</label>
                <BlueLink target="_blank" href="/src/removals.html">
                  see the ones moderators or Reddit removed ↗
                </BlueLink>
              </Field>
            )}
          </FieldStack>
          <Note>
            When Reddit no longer shows a post or comment you read, your copy shows in its place, marked as yours: on
            threads, on a community&apos;s pages, and on profile pages when they&apos;re kept. To tell a moderator&apos;s
            removal from its author&apos;s deletion, the extension reads that post&apos;s or comment&apos;s own page on
            Reddit, a few per visit: as your second account if one is connected, otherwise with your Reddit login, or
            signed out if you have none. It takes down the copy of one its author deleted. Until then, or if Reddit
            doesn&apos;t say, the copy is marked as removed or deleted. For people you watch, it reads their newest posts
            and comments about 4 times a day, signed in, and keeps them with the rest, shown only once moderators or
            Reddit remove them. Copies never leave this browser, and private windows keep none. Reveddit.com pages open
            in this browser can ask which of the removed comments they show you have copies of, and show one when you
            click its button. Clearing the browser&apos;s history or site data doesn&apos;t remove them, so use the
            button below. A copy goes once you haven&apos;t seen it for the days chosen above. Ones moderators or Reddit
            removed have no time limit, but once they fill about 50 MB, the oldest removal goes first. A watched
            person&apos;s removed post or comment is checked weekly only for the days chosen above, so one they delete
            after that may still show. If the disk gets nearly full, the browser may remove them.
          </Note>
          {usage && <Note>{usage}</Note>}
          {clearFailed && <Note>Clearing didn&apos;t finish. Try again.</Note>}
          <DiagActions>
            <Button variant="secondary" onClick={e => setConfirmFrom(e.currentTarget)}>
              clear saved posts and comments
            </Button>
          </DiagActions>
          <ConfirmDialog
            anchor={confirmFrom}
            title="Clear saved posts and comments"
            text="This deletes every copy of a post or comment kept in this browser, those of people you watch included. It can't be undone."
            confirmLabel="clear"
            onConfirm={() => {
              setConfirmFrom(null)
              sendMessageAny({ action: ARCHIVE_CLEAR }, (resp: { ok?: boolean } | undefined) => {
                void runtimeAny.lastError
                setClearFailed(!resp?.ok)
                loadUsage()
              })
            }}
            onCancel={() => setConfirmFrom(null)}
          />
        </>
      )}
    </>
  )
}
