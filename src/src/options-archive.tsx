import { useContext, useEffect, useState } from 'react'
import { Button } from './ui/components'
import {
  ARCHIVE_DAYS,
  ARCHIVE_SETTINGS_KEY,
  ArchiveSettings,
  archiveSettingsOf,
  getArchiveSettings,
  setArchiveSettings,
} from './storage'
import { ARCHIVE_USAGE, ARCHIVE_CLEAR } from './archive-messages'
import { inIncognitoContext, isBesideNormalWindows } from './viewer'
import {
  Actions,
  ActionNote,
  ButtonLink,
  Card,
  ConfirmDialog,
  Fold,
  Group,
  Note,
  Row,
  Saved,
  SmallButton,
  Switch,
  Value,
  sendMessageAny,
  runtimeAny,
} from './options-shared'

type ArchiveChanges = { on?: boolean; days?: number; profiles?: boolean; watchNotify?: boolean }

// "12,345 comments and 67 posts, about 9 MB", from the totals the store keeps
// (approximate), each kind counted apart and left out when there's none
const counted = (count: number, kind: string) => `${count.toLocaleString('en-US')} ${count === 1 ? kind : `${kind}s`}`
const usageLine = ({ comments, posts, bytes }: { comments: number; posts: number; bytes: number }) =>
  comments || posts
    ? `${[comments && counted(comments, 'comment'), posts && counted(posts, 'post')].filter(Boolean).join(' and ')}, about ${
        bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${Math.round(bytes / 1024 / 1024)} MB`
      }`
    : 'None yet'

// The personal archive's settings (archive-*.ts), kept in this browser apart
// from the synced options. Each change shows at once, then is written; a
// change made elsewhere, such as an invite's, shows as it lands.
export function useArchiveSettings() {
  const [settings, setSettings] = useState<ArchiveSettings | null>(null)
  const { markSaved } = useContext(Saved)
  useEffect(() => {
    getArchiveSettings().then(setSettings, () => setSettings(archiveSettingsOf(undefined)))
    const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && ARCHIVE_SETTINGS_KEY in changes) {
        setSettings(archiveSettingsOf(changes[ARCHIVE_SETTINGS_KEY].newValue))
      }
    }
    chrome.storage.onChanged.addListener(onStorageChanged)
    return () => chrome.storage.onChanged.removeListener(onStorageChanged)
  }, [])
  // Saved under the id of the row whose control made it
  const change = (id: string, changes: ArchiveChanges) => {
    setSettings(was => was && { ...was, ...changes })
    setArchiveSettings(changes).then(
      () => markSaved(id),
      () => getArchiveSettings().then(setSettings, () => {}),
    )
  }
  return [settings, change] as const
}

// Why a row about watching can't apply while copies are off, and the button
// that turns them on, which private windows can't
export function CopiesNeeded({ change }: { change: (id: string, changes: ArchiveChanges) => void }) {
  return (
    <>
      Watching people needs copies of what you read.
      {!inIncognitoContext() && (
        <SmallButton variant="secondary" onClick={() => change('copies', { on: true })}>
          Turn it on
        </SmallButton>
      )}
    </>
  )
}

export function PersonalArchive({
  settings,
  change,
  profilesPaused,
}: {
  settings: ArchiveSettings
  change: (id: string, changes: ArchiveChanges) => void
  profilesPaused: boolean
}) {
  const [usage, setUsage] = useState('')
  const [confirmFrom, setConfirmFrom] = useState<HTMLElement | null>(null)
  const [clearFailed, setClearFailed] = useState(false)

  const loadUsage = () => {
    sendMessageAny(
      { action: ARCHIVE_USAGE },
      (resp: { ok?: boolean; comments: number; posts: number; bytes: number }) => {
        void runtimeAny.lastError
        setUsage(resp?.ok ? usageLine(resp) : '')
      },
    )
  }
  // Again once copies are turned on or cleared, from here or elsewhere
  useEffect(loadUsage, [settings.on, settings.resetAt])

  return (
    <Group
      id="personal-archive"
      title="Copies of what you read"
      lead="A private copy of each post and comment you read, shown in its place if moderators or Reddit remove it."
    >
      {inIncognitoContext() ? (
        <Card>
          <Note>
            Private and incognito windows keep no copies of the posts and comments you read.
            {isBesideNormalWindows() && ' Change this from a normal window.'}
          </Note>
        </Card>
      ) : (
        <Card>
          <Row
            id="copies"
            label="Keep a private copy of posts and comments you read"
            hint="Only in this browser. Private windows keep none."
          >
            <Switch id="copies" checked={settings.on} onChange={on => change('copies', { on })} />
          </Row>
          <Row
            id="profiles"
            label="Also keep the ones on every profile page you open"
            hint="Otherwise copies come from threads and community pages, and from the profiles of people you watch."
            dim={!settings.on}
            paused={settings.on && settings.profiles && profilesPaused}
          >
            <Switch
              id="profiles"
              checked={settings.profiles}
              disabled={!settings.on}
              onChange={profiles => change('profiles', { profiles })}
            />
          </Row>
          <Row
            id="days"
            label="Keep each copy for"
            hint="Counted from when you last saw it. Ones moderators or Reddit removed have no time limit."
          >
            <select id="days" value={settings.days} onChange={e => change('days', { days: Number(e.target.value) })}>
              {ARCHIVE_DAYS.map(days => (
                <option key={days} value={days}>
                  {days} days
                </option>
              ))}
            </select>
          </Row>
          {usage && (
            <Row label="Kept in this browser">
              <Value>{usage}</Value>
            </Row>
          )}
          <Actions>
            <ButtonLink href="/src/removals.html" target="_blank">
              See the removed ones ↗
            </ButtonLink>
            <Button variant="secondary" onClick={e => setConfirmFrom(e.currentTarget)}>
              Clear all copies
            </Button>
            {clearFailed && <ActionNote role="status">Clearing didn&apos;t finish. Try again.</ActionNote>}
          </Actions>
          <Fold>
            <summary>How copies work</summary>
            <p>
              When Reddit no longer shows a post or comment you read, your copy shows in its place, marked as yours: on
              threads, on a community&apos;s pages, and on profile pages whose posts and comments are kept.
            </p>
            <p>
              To tell a moderator&apos;s removal from its author&apos;s deletion, the extension reads that post&apos;s
              or comment&apos;s own page on Reddit, a few per visit: as your second account if one is connected,
              otherwise with your Reddit login, or signed out if you have none. It takes down the copy of one its author
              deleted. Until then, or if Reddit doesn&apos;t say, the copy is marked &quot;removed or deleted&quot;.
            </p>
            <p>
              For people you watch, it reads their newest posts and comments about 4 times a day, signed in, and keeps
              them with the rest, shown only once moderators or Reddit remove them. A watched person&apos;s removed post
              or comment is checked weekly, but only for the days chosen above, so one they delete after that may still
              show.
            </p>
            <p>
              Copies never leave this browser, and private windows keep none. A reveddit.com page open in this browser
              can ask whether you have a copy of each removed post or comment it shows, and show that copy when you
              click its button.
            </p>
            <p>
              Clearing the browser&apos;s history or site data doesn&apos;t remove them, so use &quot;Clear all
              copies&quot; above. A copy goes once you haven&apos;t seen it for the days chosen above. Ones moderators
              or Reddit removed have no time limit, but once they fill about 50 MB, the oldest removal goes first. If
              the disk gets nearly full, the browser may remove them.
            </p>
          </Fold>
          <ConfirmDialog
            anchor={confirmFrom}
            title="Clear all copies"
            text="This deletes every copy of a post or comment kept in this browser, those of people you watch included. It can't be undone."
            cancelLabel="Cancel"
            confirmLabel="Clear"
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
        </Card>
      )}
    </Group>
  )
}
