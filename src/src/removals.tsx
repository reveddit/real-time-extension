// "Removed posts and comments you read" (SUBREDDIT-REMOVALS-PLAN-2026-12.md,
// Steps 1 and 3): other people's posts and comments that moderators or Reddit
// removed after the person read them, by community, from the copies the
// personal archive keeps; and, grey, the ones Reddit's pages stopped showing,
// as those pages show them, until a check says which, each with its own check
// (the user's call, 12-09). Built only from what the archive found on Reddit's
// pages as the person read them, and by its checks: it reads nothing of
// Reddit's itself. It looks like History, which is the person's own posts and
// comments, but stays apart from it, and its words avoid "monitor", "track",
// "alert" and "archive". Not web-accessible: a thread's note opens it through
// the background (OPEN_REMOVALS). Everything it shows comes from the
// background, which answers only a tab of this browser's own identity, and it
// reads again whenever it's shown again. It notes when it showed the removals,
// which the popup's row counts from, and logs nothing.
//
// Above the communities, the people the person watches (Step 4's "On the
// removals page"): each with their removals, which only they list of the
// copies kept only while watching; a watch started here after its
// confirmation, typed, or named in the address by the link menu and by the
// popup, whose own confirmation links here; and stopped; and their copies
// forgotten. Every card of a
// moderator's removal offers a note for its author, which the person sends
// themselves.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import styled from '@emotion/styled'
import browser from 'webextension-polyfill'
import { mountPage } from './ui/global'
import {
  Author,
  Badge,
  BlueLink,
  Button,
  Card,
  CardActions,
  CardHeader,
  CardMeta,
  MutedLink,
  Page,
  SectionHeader,
  Subreddit,
} from './ui/components'
import { tokens } from './ui/tokens'
import { redditItemUrl } from './ui/links'
import { DELETED_AUTHOR, getPrettyDate } from './common'
import { setRedditHTML, SPOILER_CLASS } from './dom-helpers'
import {
  ARCHIVE_SETTINGS_KEY,
  CLEAN_CYCLE_KEY,
  RATE_LIMIT_LAST_HIT_KEY,
  getArchiveSettings,
  setArchiveSettings,
} from './storage'
import { inIncognitoContext } from './viewer'
import { ConfirmDialog } from './options-shared'
import {
  ARCHIVE_FORGET,
  ARCHIVE_INVITE_TEXT,
  ARCHIVE_REMOVALS,
  ARCHIVE_REMOVALS_CHECK,
  ARCHIVE_THREAD,
  ARCHIVE_WATCH,
  MAX_WATCHED,
  REDDIT_REMOVAL_WARNING,
  REMOVALS_PAGE_SIZE,
  REMOVALS_SEEN_KEY,
  communityLabel,
  isExternalLink,
  isRedditName,
  removalNoteText,
  watchConfirmText,
  watchPausedText,
  RemovalsCommunity,
  RemovedCopy,
  ThreadCopy,
  WatchedShown,
} from './archive-messages'
import { threadLayout, ThreadRow, indentOf, STEP_PX, DEEP_STEP_PX, FULL_STEPS } from './removals-thread'

const SR_PARAM = 'sr'
// A person watched, chosen; and a person to watch, from the popup or the link
// menu, whose confirmation shows as the page opens
const PERSON_PARAM = 'u'
const WATCH_PARAM = 'watch'
const REDDIT = 'https://www.reddit.com/'
// A post's copy (Step 3), which is its own thread
const POST_ID = /^t3_[a-z0-9]{1,20}$/
// A thread as kept (PLAN-0.0.6.2-2026-12.md, 3a), by its post, and the copy
// whose card opened it
const THREAD_PARAM = 'thread'
const AT_PARAM = 'at'
const threadViewOf = (copy: RemovedCopy) =>
  `/src/removals.html?${THREAD_PARAM}=${encodeURIComponent(copy.post)}&${AT_PARAM}=${encodeURIComponent(copy.id)}`

// The background's answer (archive-background.ts removalsPage), or none
interface Answer {
  ok?: boolean
  error?: string
  private?: boolean
  kept?: boolean
  communities?: RemovalsCommunity[]
  copies?: RemovedCopy[]
  total?: number
  // The people watched, the person signed in, and whether the browser has a
  // Reddit login, without which no one is read (archive-background.ts
  // watchMessage); and whether extra reads wait after a 429, and whether
  // their hourly caps are halved
  people?: WatchedShown[]
  me?: string
  signedIn?: boolean
  wait?: boolean
  halved?: boolean
  // A thread as kept (archive-store.ts keptThread)
  subreddit?: string
  title?: string
  postCopy?: RemovedCopy
  comments?: ThreadCopy[]
  // Whether checks are on; and a check's answer (archive-background.ts
  // checkThread, checkPosts): its verdict by id, or why it stopped
  checks?: boolean
  verdicts?: Record<string, string>
  stopped?: string
  gated?: boolean
}
const ask = (request: object): Promise<Answer | undefined> =>
  browser.runtime.sendMessage(request).then(
    answer => answer as Answer | undefined,
    () => undefined,
  )

// How long ago, to two units, the date and time on hover, as the copies on
// Reddit's pages say it (archive-fill.ts). A time ahead of the clock is now.
const ago = (ms: number) => getPrettyDate(Math.floor(Math.min(ms, Date.now()) / 1000))
const fullTime = (ms: number) => new Date(ms).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })
const authorName = (author: string) => (author === DELETED_AUTHOR ? DELETED_AUTHOR : `u/${author}`)
const sameCommunity = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

// Where and how the copy was kept, and how its removal was found. A removal
// found before the archive noted how says only when. A copy kept only while
// watching its author was read by no one here (Step 4). A grey one says when
// Reddit's pages stopped showing it, or showed Reddit's banner alone on a
// post, and what a check that couldn't tell found.
const keptLine = ({ author, readAt, removedAt, goneAt, checkedAt, held, how, byReddit, watchOnly }: RemovedCopy) =>
  (watchOnly
    ? `Your copy, kept in this browser while watching ${authorName(author)}, ${ago(readAt)}.`
    : `Your copy, kept in this browser when you read it ${ago(readAt)}.`) +
  (removedAt === undefined
    ? (held ? ` Found under Reddit's notice ${ago(goneAt!)}.` : ` Found missing from Reddit's pages ${ago(goneAt!)}.`) +
      (checkedAt ? ` Checked ${ago(checkedAt)}: Reddit's page didn't say which.` : '')
    : ` Found removed ${ago(removedAt)}` +
      (how === 'thread'
        ? byReddit
          ? ", where Reddit's page showed its own removal."
          : ", where the thread showed a moderator's removal."
        : how === 'check'
          ? ', by its own page on Reddit.'
          : how === 'listing'
            ? byReddit
              ? ", where Reddit's listing showed its own removal."
              : ", where Reddit's listing showed a moderator's removal."
            : '.'))

// The words as the copies on Reddit's pages mark them: a red line down their
// left and a faint red tint (content.css), here with values of their own,
// since content.css isn't loaded, stronger on the dark theme as in RES's night
// mode
const WordsBox = styled.div`
  border-left: 3px solid #ff585b;
  background: rgba(255, 88, 91, 0.1);
  border-radius: ${tokens.radius.sm};
  padding: 2px 10px;
  margin: ${tokens.space.sm} 0;
  [data-theme='light'] & {
    background: rgba(255, 88, 91, 0.05);
  }
  .${SPOILER_CLASS} {
    border-radius: 2px;
    padding: 0 2px;
    /* The quieter gray, as a clicked one's words show on it */
    background: var(--text-muted);
  }
  .${SPOILER_CLASS}:not(.revealed) {
    color: transparent;
    cursor: pointer;
  }
  .${SPOILER_CLASS}:not(.revealed) * {
    visibility: hidden;
  }
`

// A copy no page found removed or missing, in a thread as kept: its words
// plain, lined up with the marked ones
const PlainWordsBox = styled(WordsBox)`
  border-left-color: transparent;
  background: none;
  [data-theme='light'] & {
    background: none;
  }
`

// Drawn by the allowlist renderer the copies on Reddit's pages use, never as
// an HTML string: this page has the extension's powers, and a page's script
// can forge what was kept. Links Reddit wrote relative to its own pages go
// there, in a tab of their own; a spoiler stays hidden until clicked.
function Words({ html, plain = false }: { html: string; plain?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = ref.current
    if (!box) return
    setRedditHTML(box, html)
    box.querySelectorAll('a[href]').forEach(link => {
      try {
        link.setAttribute('href', new URL(link.getAttribute('href') || '', REDDIT).href)
      } catch {
        link.removeAttribute('href')
      }
      link.setAttribute('target', '_blank')
      link.setAttribute('rel', 'noopener noreferrer')
    })
    box.querySelectorAll(`.${SPOILER_CLASS}`).forEach(spoiler =>
      spoiler.addEventListener('click', event => {
        if (spoiler.classList.contains('revealed')) return
        event.preventDefault()
        spoiler.classList.add('revealed')
      }),
    )
  }, [html])
  const Box = plain ? PlainWordsBox : WordsBox
  return <Box ref={ref} className="md-body" />
}

const Lead = styled.p`
  color: var(--text-secondary);
  margin: 0 0 ${tokens.space.sm} 0;
  line-height: 1.45;
`
const TitleBar = styled.div`
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: ${tokens.space.sm};
`
const Communities = styled.ul`
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: ${tokens.space.xs};
`
const CommunityButton = styled.button<{ chosen?: boolean }>`
  background: none;
  border: none;
  padding: 0;
  font: inherit;
  cursor: pointer;
  color: var(--link);
  font-weight: ${p => (p.chosen ? 700 : 400)};
  &:hover {
    color: var(--link-hover);
    text-decoration: underline;
  }
`
const Counts = styled.span`
  color: var(--text-secondary);
  font-size: 0.9em;
`
const CardLine = styled.p`
  margin: ${tokens.space.xs} 0;
  color: var(--text-secondary);
  font-size: 0.9em;
  line-height: 1.45;
`
// A card's link and its actions, which are buttons, as "watch" and "Start
// again" are: grey words that underline only on hover don't look clickable
const Actions = styled(CardActions)`
  align-items: center;
  flex-wrap: wrap;
`
// Reddit's own removal's pill, a button, since a touch screen has no hover: a
// click, a tap or Enter shows its warning on a line of its own, as the copies
// on Reddit's pages do (archive-fill.ts)
const BadgeButton = styled(Badge.withComponent('button'))`
  font-family: inherit;
  cursor: pointer;
`
const Row = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: ${tokens.space.md};
  margin: ${tokens.space.sm} 0;
`
// A post's own title, as kept, never Reddit's stand-in for it
const PostTitle = styled.p`
  margin: ${tokens.space.sm} 0 ${tokens.space.xs} 0;
  font-weight: 600;
  line-height: 1.35;
  overflow-wrap: anywhere;
`

// "Copy a note for u/AUTHOR" (Step 4's "Telling them"): plain text on the
// clipboard at the person's click, for them to send its author themselves.
// Never on a removal Reddit made itself, nor one whose author is gone.
function CopyNote({ copy }: { copy: RemovedCopy }) {
  const [copied, setCopied] = useState<boolean | undefined>()
  const copyNote = () => {
    const written = navigator.clipboard?.writeText(removalNoteText(copy)) ?? Promise.reject(new Error('no clipboard'))
    written.then(
      () => setCopied(true),
      () => setCopied(false),
    )
  }
  return (
    <>
      <Button variant="secondary" onClick={copyNote}>Copy a note for u/{copy.author}</Button>
      {copied !== undefined && (
        <Counts role="status">{copied ? 'Copied. Paste it in a message to them.' : "Couldn't copy it."}</Counts>
      )}
    </>
  )
}

// What a grey copy's check that read nothing says, as the notes on Reddit's
// pages say it (archive-missing.ts WHY_STOPPED), but to a click here: try
// again, rather than wait for a visit
const CHECK_STOPPED: Record<string, string> = {
  busy: "Reddit is being read for something else just now, so it's checked in a minute.",
  resting: 'Reddit asked the extension to slow down. Try again later.',
  failed: "Reddit didn't answer. Try again.",
}
// A minute, as Reddit's pages wait before asking again (archive-missing.ts)
const AGAIN_MS = 60 * 1000

// A copy as the page shows it: after a check that took it off the list, the
// line that says why stands where it was until the page reads again, as a
// copy's tombstone does on Reddit's pages (archive-fill.ts bury)
type ShownRemoval = RemovedCopy & { after?: 'deleted' | 'live' }

// A check's verdict, drawn on its copy where it is: red once found removed,
// first in the list at the page's next read as the newest found
const afterCheck = <T extends ShownRemoval>(copy: T, verdict: string | undefined, now: number): T => {
  if (verdict === 'deleted' || verdict === 'live') return { ...copy, after: verdict }
  if (verdict === 'removed' || verdict === 'reddit') {
    const removal: T = { ...copy, removedAt: now, how: 'check' }
    delete removal.goneAt
    delete removal.checkedAt
    delete removal.held
    if (verdict === 'reddit') removal.byReddit = true
    return removal
  }
  return { ...copy, checkedAt: now, ...(verdict === 'held' && { held: true as const }) }
}

// "Check which" (the user's call, 12-09): a grey copy's own read, one a
// click, as its button on Reddit's pages reads it. Another check running, it
// asks again in a minute, as those pages do.
function CheckWhich({ copy, onChecked }: { copy: RemovedCopy; onChecked: (verdict?: string) => void }) {
  const [checking, setChecking] = useState(false)
  const [told, setTold] = useState('')
  const again = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(again.current), [])
  const check = async () => {
    clearTimeout(again.current)
    setChecking(true)
    setTold('')
    const answer = await ask({ action: ARCHIVE_REMOVALS_CHECK, id: copy.id })
    const verdict = answer?.ok ? answer.verdicts?.[copy.id] : undefined
    const stopped = answer?.ok ? answer.stopped : answer?.error
    if (!verdict && stopped === 'busy') {
      setTold(CHECK_STOPPED.busy)
      again.current = setTimeout(check, AGAIN_MS)
      return
    }
    setChecking(false)
    // A thread closed to the reading account leaves it unknown
    if (verdict || (answer?.ok && answer.gated)) onChecked(verdict ?? 'unknown')
    // Checks turned off, or the copy changed meanwhile: the page reads again
    else if (answer?.error === 'off' || answer?.error === 'gone') onChecked()
    else setTold(CHECK_STOPPED[stopped ?? ''] || CHECK_STOPPED.failed)
  }
  return (
    <>
      <Button variant="secondary" disabled={checking} onClick={check}>
        {checking ? 'Checking…' : copy.checkedAt ? 'Check again' : 'Check which'}
      </Button>
      {told && <Counts role="status">{told}</Counts>}
    </>
  )
}

// A copy's label: grey until a check says which, a post's under Reddit's
// notice alone saying only that it's removed, as the notice doesn't say by
// whom (the user, 12-17); Reddit's own removal a button that shows its
// warning (warned); or the moderators'
function RemovalLabel({
  copy,
  warned,
  onWarn,
}: {
  copy: RemovedCopy
  warned: boolean
  onWarn: (warned: boolean) => void
}) {
  if (copy.removedAt === undefined) {
    return (
      <Badge
        title={
          copy.held
            ? "Reddit's notice on this post doesn't say who removed it"
            : 'Not shown on Reddit now: removed by moderators or by Reddit, or deleted by its author. A check tells which.'
        }
      >
        {copy.held ? 'Removed' : 'Removed or deleted'}
      </Badge>
    )
  }
  if (copy.byReddit) {
    return (
      <BadgeButton
        type="button"
        variant="removed"
        title={REDDIT_REMOVAL_WARNING}
        aria-expanded={warned}
        onClick={() => onWarn(!warned)}
      >
        Removed by Reddit
      </BadgeButton>
    )
  }
  return (
    <Badge variant="removed" title="Removed by the community's moderators">
      Removed by moderators
    </Badge>
  )
}

// A removal's card, or a grey copy's. A post's names its own title, and its
// link by the link's domain, opened in a new tab with no referrer and only
// over http or https off Reddit's hosts, as it was kept; its words show when
// any were kept, which a link or title-only post, or one only seen on old
// reddit's pages of posts, hasn't. A comment's names its thread. A grey
// copy's words look like a removal's, as on Reddit's pages, its label alone
// grey (the user, 12-03).
function RemovalCard({
  copy,
  checks,
  onForget,
  onChecked,
}: {
  copy: ShownRemoval
  checks: boolean
  onForget: (id: string) => void
  onChecked: (id: string, verdict?: string) => void
}) {
  const isPost = POST_ID.test(copy.id)
  const link = isPost ? redditItemUrl(copy.id) : redditItemUrl(copy.id, copy.post)
  const away = isPost && isExternalLink(copy.link) ? copy.link : undefined
  const [warned, setWarned] = useState(false)
  const grey = copy.removedAt === undefined
  if (copy.after) {
    return (
      <Card>
        <CardLine role="status">
          {isPost ? 'A post' : 'A comment'} in {communityLabel(copy.subreddit)}:{' '}
          {copy.after === 'deleted'
            ? "its own page on Reddit says its author deleted it, so its copy is gone from this browser."
            : "its own page on Reddit still shows it, so it's off this list."}
        </CardLine>
      </Card>
    )
  }
  return (
    <Card>
      <CardHeader>
        <RemovalLabel copy={copy} warned={warned} onWarn={setWarned} />
        <span style={{ color: 'var(--text-secondary)', fontSize: '0.9em' }}>
          {isPost ? 'post' : 'comment'} by <Author>{authorName(copy.author)}</Author> in{' '}
          <Subreddit>{communityLabel(copy.subreddit)}</Subreddit>
        </span>
      </CardHeader>
      {copy.byReddit && warned && <CardLine>{REDDIT_REMOVAL_WARNING}</CardLine>}
      <CardMeta>
        {copy.created ? (
          <span title={fullTime(copy.created)}>
            {isPost ? 'posted' : 'written'} {ago(copy.created)}
          </span>
        ) : null}
        {copy.score !== undefined && (
          <span>
            {copy.score.toLocaleString('en-US')} {copy.score === 1 ? 'point' : 'points'}
          </span>
        )}
      </CardMeta>
      {isPost && <PostTitle>{copy.title}</PostTitle>}
      {away && (
        <CardLine>
          <BlueLink href={away} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
            {new URL(away).hostname.replace(/^www\./, '')}
          </BlueLink>
        </CardLine>
      )}
      {(!isPost || copy.html) && <Words html={copy.html} />}
      {!isPost && (
        <CardLine>
          On:{' '}
          <BlueLink href={link} target="_blank" rel="noreferrer">
            {copy.title || `a thread in ${communityLabel(copy.subreddit)}`}
          </BlueLink>
        </CardLine>
      )}
      <CardLine
        title={
          `Read ${fullTime(copy.readAt)}, ` +
          (grey
            ? `found ${copy.held ? "under Reddit's notice" : 'missing'} ${fullTime(copy.goneAt!)}`
            : `found removed ${fullTime(copy.removedAt!)}`)
        }
      >
        {keptLine(copy)}
      </CardLine>
      <Actions>
        <BlueLink href={link} target="_blank" rel="noreferrer">
          Open on Reddit ↗
        </BlueLink>
        <BlueLink href={threadViewOf(copy)} target="_blank">
          See it in its thread ↗
        </BlueLink>
        {grey && checks && <CheckWhich copy={copy} onChecked={verdict => onChecked(copy.id, verdict)} />}
        <Button variant="secondary" onClick={() => onForget(copy.id)}>
          Forget this copy
        </Button>
        {!grey && !copy.byReddit && copy.author && copy.author !== DELETED_AUTHOR && <CopyNote copy={copy} />}
      </Actions>
    </Card>
  )
}

type Shown =
  | { state: 'loading' }
  | { state: 'off'; kept: boolean }
  | { state: 'private' }
  | { state: 'failed' }
  | {
      state: 'ready'
      communities: RemovalsCommunity[]
      copies: ShownRemoval[]
      total: number
      people: WatchedShown[]
      me: string
      signedIn: boolean
      // After a 429, checks and watch reads wait for the person's own posts
      // and comments to be read first, and for a day after one of them met
      // it, read half as much (request-gates.ts extraReadsWait, extrasHalved)
      wait: boolean
      halved: boolean
      checks: boolean
    }

// What's listed: one community's removals, one person's, or neither for all
type Chosen = { community: string; person: string }
const chosenAtStart = (): Chosen => {
  const params = new URLSearchParams(window.location.search)
  const person = params.get(PERSON_PARAM) || ''
  return isRedditName(person) ? { community: '', person } : { community: params.get(SR_PARAM) || '', person: '' }
}
const samePerson = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
// A name as typed, with or without u/ before it
const typedName = (typed: string) => typed.trim().replace(/^\/?u(?:ser)?\//i, '')

const PeopleList = styled(Communities)`
  margin-bottom: ${tokens.space.sm};
`
const WatchForm = styled.form`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${tokens.space.sm};
  margin: ${tokens.space.sm} 0;
`
const NameInput = styled.input`
  font: inherit;
  padding: 4px 8px;
  width: 14em;
  color: var(--text-primary);
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: ${tokens.radius.sm};
`
const NotifyBox = styled.label`
  display: flex;
  align-items: center;
  gap: ${tokens.space.sm};
  margin: 0 0 ${tokens.space.sm} 0;
  cursor: pointer;
`

// Copies turned on where they're the subject, as the popup's card, History,
// the what's-new page, the thread note and Options do (12-19). The page reads
// again once they're on (useReadingAgain). Private windows keep none.
const TurnItOn = () =>
  inIncognitoContext() ? null : (
    <Button variant="primary" onClick={() => setArchiveSettings({ on: true }).catch(() => {})}>
      Turn it on
    </Button>
  )

// Watched people's notifications: the same stored value as Options' "Notify
// me of their removed posts and comments" (12-19), following a change there.
// null until read.
const useWatchNotify = () => {
  const [notify, setNotify] = useState<boolean | null>(null)
  const reread = useCallback(() => {
    getArchiveSettings().then(
      settings => setNotify(settings.watchNotify),
      () => {},
    )
  }, [])
  useEffect(() => {
    reread()
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && ARCHIVE_SETTINGS_KEY in changes) reread()
    }
    chrome.storage.onChanged.addListener(onChanged)
    return () => chrome.storage.onChanged.removeListener(onChanged)
  }, [reread])
  const change = (next: boolean) => {
    setNotify(next)
    setArchiveSettings({ watchNotify: next }).catch(reread)
  }
  return [notify, change] as const
}

// Read at once, and again whenever the page is shown again, the archive is
// turned on, off or cleared, or Reddit limits reads or monitoring reads
// through after it, which may end the wait the page shows
const useReadingAgain = (readAgain: () => void) =>
  useEffect(() => {
    readAgain()
    const onVisible = () => document.visibilityState === 'visible' && readAgain()
    const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local') return
      if ([ARCHIVE_SETTINGS_KEY, RATE_LIMIT_LAST_HIT_KEY, CLEAN_CYCLE_KEY].some(key => key in changes)) readAgain()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('pageshow', readAgain)
    chrome.storage.onChanged.addListener(onStorageChanged)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('pageshow', readAgain)
      chrome.storage.onChanged.removeListener(onStorageChanged)
    }
  }, [readAgain])

function Removals() {
  const [chosen, setChosen] = useState<Chosen>(chosenAtStart)
  const [shown, setShown] = useState<Shown>({ state: 'loading' })
  const [forgetFrom, setForgetFrom] = useState<HTMLElement | null>(null)
  const [forgetFailed, setForgetFailed] = useState(false)
  // A person to watch named in the address, asked about once the page knows
  // whether the archive is on and whom it watches
  const [pending, setPending] = useState(() => new URLSearchParams(window.location.search).get(WATCH_PARAM) || '')
  // The confirmation of a watch, over what asked for it
  const [watchAsk, setWatchAsk] = useState<{ name: string; anchor: HTMLElement | null } | null>(null)
  // What a watch's start or stop answered, where it went wrong
  const [watchNote, setWatchNote] = useState<ReactNode>(null)
  const [typed, setTyped] = useState('')
  const [stopFrom, setStopFrom] = useState<HTMLElement | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const [watchNotify, setWatchNotify] = useWatchNotify()
  // Options' "Manage ↗" for the people you watch links to #watched, there
  // only once the page is drawn
  const scrolledTo = useRef(false)
  // How many removals are shown, so a read again shows as many
  const wanted = useRef(REMOVALS_PAGE_SIZE)
  // Each read's number: an answer a later read overtook is dropped
  const reads = useRef(0)

  const read = useCallback(async ({ community, person }: Chosen, count: number) => {
    const number = ++reads.current
    const askedAt = Date.now()
    const copies: RemovedCopy[] = []
    const watching = ask({ action: ARCHIVE_WATCH, op: 'list' })
    let answer: Answer | undefined
    for (let offset = 0; offset < count; offset += REMOVALS_PAGE_SIZE) {
      answer = await ask({ action: ARCHIVE_REMOVALS, ...(person ? { author: person } : { community }), offset })
      if (number !== reads.current) return
      if (!answer?.ok) break
      copies.push(...(answer.copies || []))
      if (copies.length >= (answer.total || 0)) break
    }
    const people = await watching
    if (number !== reads.current) return
    if (!answer?.ok) {
      if (answer?.error === 'off') setShown({ state: 'off', kept: answer.kept === true })
      else setShown({ state: answer?.private ? 'private' : 'failed' })
      return
    }
    // Shown, so the popup's row counts the removals found from now on. A read
    // in a hidden tab shows no one anything. Never back to before a later
    // read's, or "mark all as seen"'s, which a slow read may end after.
    if (document.visibilityState !== 'hidden') {
      browser.storage.local
        .get(REMOVALS_SEEN_KEY)
        .then(stored => {
          if (!(Number(stored?.[REMOVALS_SEEN_KEY]) >= askedAt)) {
            return browser.storage.local.set({ [REMOVALS_SEEN_KEY]: askedAt })
          }
        })
        .catch(() => {})
    }
    setShown({
      state: 'ready',
      communities: answer.communities || [],
      copies,
      total: answer.total || 0,
      people: (people?.ok && people.people) || [],
      me: (people?.ok && people.me) || '',
      signedIn: !(people?.ok && people.signedIn === false),
      wait: !!(people?.ok && people.wait),
      halved: !!(people?.ok && people.halved),
      checks: answer.checks !== false,
    })
  }, [])

  const readAgain = useCallback(() => read(chosen, wanted.current), [read, chosen])
  useReadingAgain(readAgain)

  useEffect(() => {
    if (shown.state !== 'ready' || scrolledTo.current) return
    scrolledTo.current = true
    const id = window.location?.hash?.slice(1)
    if (id) document.getElementById(id)?.scrollIntoView()
  }, [shown.state])

  // A community chosen, or a person, or all of them: its address says so,
  // for a reload
  const chooseIn = (next: Chosen) => {
    wanted.current = REMOVALS_PAGE_SIZE
    const url = new URL(window.location.href)
    url.searchParams.delete(SR_PARAM)
    url.searchParams.delete(PERSON_PARAM)
    if (next.person) url.searchParams.set(PERSON_PARAM, next.person)
    else if (next.community) url.searchParams.set(SR_PARAM, next.community)
    window.history.replaceState(null, '', url.href)
    setChosen(next)
  }
  const choose = (name: string) => chooseIn({ community: name, person: '' })
  const choosePerson = (name: string) => chooseIn({ community: '', person: name })

  const showMore = () => {
    wanted.current += REMOVALS_PAGE_SIZE
    readAgain()
  }

  // A grey copy's check: its verdict drawn where the copy is, or, when the
  // check couldn't say (turned off, or the copy changed meanwhile), the page
  // read again
  const checked = (id: string, verdict?: string) => {
    if (!verdict) {
      readAgain()
      return
    }
    const now = Date.now()
    setShown(was =>
      was.state !== 'ready'
        ? was
        : { ...was, copies: was.copies.map(copy => (copy.id === id ? afterCheck(copy, verdict, now) : copy)) },
    )
  }

  const forget = async (request: { ids: string[] } | { community: string } | { author: string }) => {
    const answer = await ask({ action: ARCHIVE_FORGET, ...request })
    setForgetFailed(!answer?.ok)
    if (answer?.ok && 'community' in request) choose('')
    else readAgain()
  }

  const itsYou = (
    <>
      That&apos;s you. Your own posts and comments are on{' '}
      <BlueLink href="/src/history.html" target="_blank">
        History ↗
      </BlueLink>
    </>
  )
  const tooMany = `You watch ${MAX_WATCHED} people, the most at once. Stop watching someone first.`

  // A name typed, or from the address: its confirmation, or why there's none
  const askToWatch = (name: string, anchor: HTMLElement | null) => {
    if (shown.state !== 'ready') return
    if (!isRedditName(name)) {
      setWatchNote('Reddit names are 3 to 20 letters, digits, - or _.')
      return
    }
    if (shown.me && samePerson(name, shown.me)) {
      setWatchNote(itsYou)
      return
    }
    setWatchNote(null)
    const watched = shown.people.find(person => samePerson(person.name, name))
    if (watched) {
      choosePerson(watched.name)
      return
    }
    if (shown.people.length >= MAX_WATCHED) {
      setWatchNote(tooMany)
      return
    }
    setWatchAsk({ name, anchor })
  }

  // The address's person, once the page knows enough to ask: while the
  // archive is off, the confirmation says so; never again on a reload
  useEffect(() => {
    if (!pending || (shown.state !== 'ready' && shown.state !== 'off')) return
    setPending('')
    const url = new URL(window.location.href)
    url.searchParams.delete(WATCH_PARAM)
    window.history.replaceState(null, '', url.href)
    if (shown.state === 'off') {
      if (isRedditName(pending)) setWatchAsk({ name: pending, anchor: heading.current })
      return
    }
    // askToWatch reads shown, which this runs on
    askToWatch(pending, heading.current)
  }, [shown, pending])

  const startWatching = async (name: string) => {
    setWatchAsk(null)
    const answer = await ask({ action: ARCHIVE_WATCH, op: 'start', name })
    if (answer?.ok) {
      setWatchNote(null)
      setTyped('')
      if (chosen.person && samePerson(chosen.person, name)) readAgain()
      else choosePerson(name)
      return
    }
    setWatchNote(
      answer?.error === 'me'
        ? itsYou
        : answer?.error === 'full'
          ? tooMany
          : answer?.error === 'off'
            ? 'Turn the archive on in options to watch someone.'
            : "Watching didn't start. Try again.",
    )
    readAgain()
  }

  const stopWatching = async (name: string) => {
    setStopFrom(null)
    const answer = await ask({ action: ARCHIVE_WATCH, op: 'stop', name })
    setWatchNote(answer?.ok ? null : "Watching didn't stop. Try again.")
    readAgain()
  }

  const watchDialog = watchAsk && (
    <ConfirmDialog
      anchor={watchAsk.anchor ?? document.body}
      title={`Watch u/${watchAsk.name}?`}
      text={watchConfirmText(watchAsk.name)}
      confirmLabel="watch"
      {...(shown.state === 'off' && {
        note: 'Watching keeps their copies with yours, so it needs "Keep a private copy of posts and comments you read" on.',
        action: <TurnItOn />,
      })}
      onConfirm={() => startWatching(watchAsk.name)}
      onCancel={() => setWatchAsk(null)}
    />
  )

  const header = (
    <>
      <TitleBar>
        <h1 ref={heading} style={{ margin: 0 }}>
          Removed posts and comments you read
        </h1>
      </TitleBar>
      <Lead>
        Other people&apos;s posts and comments that moderators or Reddit removed after you read them, and, grey, the
        ones Reddit&apos;s pages stopped showing, until a check says which. Your copies are kept only in this browser.
      </Lead>
      <Lead>
        Your own posts and comments are on{' '}
        <BlueLink href="/src/history.html" target="_blank">
          History ↗
        </BlueLink>
      </Lead>
    </>
  )

  if (shown.state === 'loading') return <Page>{header}</Page>
  if (shown.state === 'private') {
    return (
      <Page>
        {header}
        <Lead>Private windows keep no copies, and this page shows none here.</Lead>
      </Page>
    )
  }
  if (shown.state === 'off') {
    return (
      <Page>
        {header}
        <Lead>{ARCHIVE_INVITE_TEXT}</Lead>
        {shown.kept && (
          <Lead>It&apos;s off now, and the copies kept before stay in this browser until you clear them.</Lead>
        )}
        <Lead>
          <TurnItOn />
        </Lead>
        {watchDialog}
      </Page>
    )
  }
  if (shown.state === 'failed') {
    return (
      <Page>
        {header}
        <Lead>This page couldn&apos;t read the copies just now. Reload it to try again.</Lead>
      </Page>
    )
  }

  const { communities, copies, total, people, signedIn, wait, halved, checks } = shown
  const community =
    chosen.community && (communities.find(c => sameCommunity(c.name, chosen.community))?.name || chosen.community)
  const person = chosen.person && (people.find(p => samePerson(p.name, chosen.person))?.name || chosen.person)
  const watched = !!person && people.some(p => samePerson(p.name, person))
  return (
    <Page>
      {header}
      {wait && (
        <Lead role="status">
          Reddit is limiting reads from this browser, so checks and watching wait. Your own posts and comments are
          checked first.
        </Lead>
      )}
      <SectionHeader id="watched">People you watch</SectionHeader>
      <Lead>Posts and comments of people you watch that moderators or Reddit removed. Kept only in this browser.</Lead>
      {watchNotify !== null && (
        <NotifyBox>
          <input type="checkbox" checked={watchNotify} onChange={e => setWatchNotify(e.target.checked)} />
          Notify me of their removed posts and comments
        </NotifyBox>
      )}
      {people.length === 0 ? (
        <Lead>No one yet.</Lead>
      ) : (
        <PeopleList>
          {people.map(p => (
            <li key={p.name.toLowerCase()}>
              <CommunityButton
                chosen={!!person && samePerson(p.name, person)}
                aria-pressed={!!person && samePerson(p.name, person)}
                onClick={() => choosePerson(p.name)}
              >
                u/{p.name}
              </CommunityButton>{' '}
              <Counts>
                {p.removed.toLocaleString('en-US')} removed
                {p.readAt ? (
                  <>
                    {' '}
                    · <span title={fullTime(p.readAt)}>read {ago(p.readAt)}</span>
                  </>
                ) : (
                  // A pause says why under it: no read is coming
                  !p.paused && ' · not read yet'
                )}
              </Counts>
              {p.paused && (
                <CardLine>
                  {watchPausedText(p.name, p.copiesStay)}{' '}
                  <Button variant="secondary" onClick={() => startWatching(p.name)}>
                    Start again
                  </Button>
                </CardLine>
              )}
              {!signedIn && (!p.paused || p.copiesStay) && <CardLine>Sign in to Reddit to watch</CardLine>}
            </li>
          ))}
        </PeopleList>
      )}
      {halved && people.length > 0 && <Lead>Watching fewer people means fewer reads.</Lead>}
      <WatchForm
        onSubmit={e => {
          e.preventDefault()
          askToWatch(typedName(typed), e.currentTarget)
        }}
      >
        <label>
          u/{' '}
          <NameInput
            type="text"
            value={typed}
            onChange={e => setTyped(e.target.value)}
            aria-label="Name of a person to watch"
            spellCheck={false}
            autoComplete="off"
          />
        </label>
        <Button type="submit" variant="secondary">
          watch
        </Button>
      </WatchForm>
      {watchNote && <Lead role="status">{watchNote}</Lead>}
      {(communities.length > 0 || community || person) && (
        <>
          <SectionHeader>Communities</SectionHeader>
          <Communities>
            {(community || person) && (
              <li>
                <CommunityButton onClick={() => choose('')}>all communities</CommunityButton>
              </li>
            )}
            {communities.map(c => (
              <li key={c.name.toLowerCase()}>
                <CommunityButton
                  chosen={!!community && sameCommunity(c.name, community)}
                  aria-pressed={!!community && sameCommunity(c.name, community)}
                  onClick={() => choose(c.name)}
                >
                  {communityLabel(c.name)}
                </CommunityButton>{' '}
                <Counts>
                  {c.removed.toLocaleString('en-US')} removed
                  {c.unconfirmed > 0 && (
                    <span
                      title={
                        "Posts and comments you read there that Reddit's pages no longer show, or show under its " +
                        'notice alone: removed by moderators or by Reddit, or deleted by their authors, not yet ' +
                        'known which'
                      }
                    >
                      {' '}
                      · {c.unconfirmed.toLocaleString('en-US')} possibly removed
                    </span>
                  )}
                </Counts>
              </li>
            ))}
          </Communities>
        </>
      )}
      <SectionHeader>
        {person ? `u/${person}` : community ? communityLabel(community) : 'Newest found first'}
      </SectionHeader>
      {community && (
        <Row>
          <Button variant="secondary" onClick={e => setForgetFrom(e.currentTarget)}>
            Forget all copies from {communityLabel(community)}
          </Button>
        </Row>
      )}
      {person && (
        <Row>
          {watched && <Button variant="secondary" onClick={e => setStopFrom(e.currentTarget)}>Stop watching u/{person}</Button>}
          <Button variant="secondary" onClick={e => setForgetFrom(e.currentTarget)}>Forget their copies</Button>
        </Row>
      )}
      {forgetFailed && <Lead>Forgetting didn&apos;t finish. Try again.</Lead>}
      {copies.length === 0 ? (
        <Lead>
          {person
            ? 'None yet. When moderators or Reddit remove a post or comment of theirs, it shows here.'
            : 'None yet. When moderators or Reddit remove a post or comment you read, it shows here.'}
        </Lead>
      ) : (
        copies.map(copy => (
          <RemovalCard
            key={copy.id}
            copy={copy}
            checks={checks}
            onForget={id => forget({ ids: [id] })}
            onChecked={checked}
          />
        ))
      )}
      {copies.length < total && (
        <Row>
          <Button variant="secondary" onClick={showMore}>
            show more
          </Button>
        </Row>
      )}
      {community && (
        <ConfirmDialog
          anchor={forgetFrom}
          title={`Forget all copies from ${communityLabel(community)}`}
          text={
            `This deletes every post and comment you read in ${communityLabel(community)} that's kept in this browser, ` +
            "not only the ones shown here. It can't be undone."
          }
          confirmLabel="forget"
          onConfirm={() => {
            setForgetFrom(null)
            forget({ community })
          }}
          onCancel={() => setForgetFrom(null)}
        />
      )}
      {person && (
        <ConfirmDialog
          anchor={forgetFrom}
          title={`Forget all copies of u/${person}'s posts and comments`}
          text={
            `This deletes every post and comment by u/${person} that's kept in this browser, not only the ones ` +
            "shown here. It can't be undone."
          }
          confirmLabel="forget"
          onConfirm={() => {
            setForgetFrom(null)
            forget({ author: person })
          }}
          onCancel={() => setForgetFrom(null)}
        />
      )}
      {person && watched && (
        <ConfirmDialog
          anchor={stopFrom}
          title={`Stop watching u/${person}?`}
          text="Their posts and comments kept only while watching are deleted from this browser. Ones you read on Reddit stay."
          confirmLabel="stop watching"
          onConfirm={() => stopWatching(person)}
          onCancel={() => setStopFrom(null)}
        />
      )}
      {watchDialog}
    </Page>
  )
}

// --- A thread as kept (PLAN-0.0.6.2-2026-12.md, 3a) ---
//
// "See it in its thread" on a card: the thread as the person read it, from the
// copies kept in this browser alone (archive-store.ts keptThread), so it shows
// when Reddit's markup no longer lets the copies show on its pages, its reads
// are refused, or the thread or its community is gone. It reads nothing of
// Reddit's: the background answers only a tab of this browser's own identity,
// as for the removals. The post as kept, then the comments, each under its
// parent (removals-thread.ts), removals marked as their cards mark them, the
// rest plain; apart below, with their replies, the copies whose place isn't
// known, as what they answer wasn't shown or has no copy, never as the post's
// own; and the card's own copy scrolled to and outlined. A big thread draws its first part at
// once and the rest a part at a time, the card's copy in the first.

// Rows drawn at first, and as many more each turn after, until all are drawn
const ROWS_AT_ONCE = 200

// Thread lines, one down each step in, as Reddit draws them, closer together
// past the first ten (removals-thread.ts indentOf): each row draws those of
// all its parents, so they run unbroken down the rows
const RowLines = styled.div`
  background-image:
    repeating-linear-gradient(to right, var(--border) 0 1px, transparent 1px ${STEP_PX}px),
    repeating-linear-gradient(to right, var(--border) 0 1px, transparent 1px ${DEEP_STEP_PX}px);
  background-position:
    0 0,
    ${FULL_STEPS * STEP_PX}px 0;
  background-repeat: no-repeat;
`
// Each row's own step in and lines set on it, so a thread of many depths
// makes no style for each
function RowBox({ depth, children }: { depth: number; children: ReactNode }) {
  const full = indentOf(Math.min(depth, FULL_STEPS))
  const indent = indentOf(depth)
  return (
    <RowLines style={{ paddingLeft: indent, backgroundSize: `${full}px 100%, ${indent - full}px 100%` }}>
      {children}
    </RowLines>
  )
}
// The card's own copy, outlined. Never so narrow its words can't be read.
const CommentBox = styled.div<{ focused?: boolean }>`
  min-width: 12em;
  padding: ${tokens.space.xs} ${tokens.space.sm};
  margin-left: ${tokens.space.xs};
  border-radius: ${tokens.radius.md};
  scroll-margin: ${tokens.space.xl};
  ${p => (p.focused ? 'background: var(--bg-surface); box-shadow: 0 0 0 2px var(--link);' : '')}
  &:focus {
    outline: none;
  }
`
const PostCard = styled(Card)<{ focused?: boolean }>`
  scroll-margin: ${tokens.space.xl};
  ${p => (p.focused ? 'box-shadow: 0 0 0 2px var(--link);' : '')}
  &:focus {
    outline: none;
  }
`
const Byline = styled(CardMeta)`
  margin-bottom: 0;
`
const NoCopy = styled.p`
  margin: ${tokens.space.xs} 0 ${tokens.space.xs} ${tokens.space.sm};
  color: var(--text-muted);
  font-size: 0.9em;
  font-style: italic;
`

type ThreadShownCopy = ThreadCopy & { after?: 'deleted' | 'live' }
type CheckedCopy = (id: string, verdict?: string) => void
// What a row needs to be the card's own: a way to scroll to it
type FocusRef = (el: HTMLDivElement | null) => void

// Who wrote it, its score and its time as kept, which links to its own page
// on Reddit, as Reddit's row links a comment's time
function CopyByline({ copy, post }: { copy: RemovedCopy; post: string }) {
  return (
    <Byline>
      <span>
        <Author>{authorName(copy.author)}</Author>
      </span>
      {copy.score !== undefined && (
        <span>
          {copy.score.toLocaleString('en-US')} {copy.score === 1 ? 'point' : 'points'}
        </span>
      )}
      {copy.created ? (
        <span>
          <MutedLink
            href={redditItemUrl(copy.id, post)}
            target="_blank"
            rel="noreferrer"
            title={fullTime(copy.created)}
          >
            written {ago(copy.created)}
          </MutedLink>
        </span>
      ) : null}
    </Byline>
  )
}

// A copy's mark and what it says beyond its words: a removal's label and the
// line saying how it was found, a grey copy's with its check, as its card has
// them; a plain copy has neither. Who wrote it beside the label (children),
// and what goes before the words (above), as a post's time and link.
function Marked({
  copy,
  checks,
  onChecked,
  children,
  above,
}: {
  copy: ThreadShownCopy | RemovedCopy
  checks: boolean
  onChecked: CheckedCopy
  children: ReactNode
  above?: ReactNode
}) {
  const [warned, setWarned] = useState(false)
  // Found live by a check here: plain, as Reddit shows it
  const live = 'after' in copy && copy.after === 'live'
  const removed = !live && copy.removedAt !== undefined
  const grey = !live && !removed && copy.goneAt !== undefined
  return (
    <>
      <CardHeader>
        {(removed || grey) && <RemovalLabel copy={copy} warned={warned} onWarn={setWarned} />}
        {children}
      </CardHeader>
      {copy.byReddit && warned && <CardLine>{REDDIT_REMOVAL_WARNING}</CardLine>}
      {above}
      {copy.html && <Words html={copy.html} plain={!removed && !grey} />}
      {live && <CardLine role="status">Its own page on Reddit still shows it.</CardLine>}
      {(removed || grey) && <CardLine>{keptLine(copy)}</CardLine>}
      {grey && checks && (
        <Row>
          <CheckWhich copy={copy} onChecked={verdict => onChecked(copy.id, verdict)} />
        </Row>
      )}
    </>
  )
}

// One row of the tree, or of the copies apart: a copy, a tombstone (a bare
// record, or a copy a check here found deleted), or a comment with no copy to
// show above replies that have one. Drawn again only when its own copy changes.
const ThreadItem = memo(function ThreadItem({
  row,
  post,
  checks,
  onChecked,
  focusRef,
}: {
  row: ThreadRow
  post: string
  checks: boolean
  onChecked: CheckedCopy
  focusRef?: FocusRef
}) {
  if (row.kind === 'missing') {
    return (
      <RowBox depth={row.depth}>
        <NoCopy>No copy of this comment to show.</NoCopy>
      </RowBox>
    )
  }
  const copy: ThreadShownCopy = row.copy
  const focused = !!focusRef
  if (row.kind === 'tombstone' || copy.after === 'deleted') {
    return (
      <RowBox depth={row.depth}>
        <CommentBox focused={focused} ref={focusRef} tabIndex={focused ? -1 : undefined}>
          <CardHeader>
            <Badge title="Its author deleted it after you read it">Deleted by its author</Badge>
            <Byline>
              <span>{DELETED_AUTHOR}</span>
            </Byline>
          </CardHeader>
          <CardLine>Your copy is gone with it.</CardLine>
        </CommentBox>
      </RowBox>
    )
  }
  return (
    <RowBox depth={row.depth}>
      <CommentBox focused={focused} ref={focusRef} tabIndex={focused ? -1 : undefined}>
        <Marked copy={copy} checks={checks} onChecked={onChecked}>
          <CopyByline copy={copy} post={post} />
        </Marked>
      </CommentBox>
    </RowBox>
  )
})

type ThreadState =
  | { state: 'loading' }
  | { state: 'off'; kept: boolean }
  | { state: 'private' }
  | { state: 'failed' }
  | {
      state: 'ready'
      subreddit: string
      title?: string
      postCopy?: RemovedCopy & { after?: 'deleted' | 'live' }
      comments: ThreadShownCopy[]
      checks: boolean
    }

function ThreadView() {
  const [{ post, at }] = useState(() => {
    const params = new URLSearchParams(window.location.search)
    return { post: params.get(THREAD_PARAM) || '', at: params.get(AT_PARAM) || '' }
  })
  const [shown, setShown] = useState<ThreadState>({ state: 'loading' })
  const [drawn, setDrawn] = useState(ROWS_AT_ONCE)
  // Each read's number: an answer a later read overtook is dropped
  const reads = useRef(0)
  const scrolled = useRef(false)

  const readAgain = useCallback(async () => {
    const number = ++reads.current
    const answer = await ask({ action: ARCHIVE_THREAD, post })
    if (number !== reads.current) return
    if (!answer?.ok) {
      if (answer?.error === 'off') setShown({ state: 'off', kept: answer.kept === true })
      else setShown({ state: answer?.private ? 'private' : 'failed' })
      return
    }
    setShown({
      state: 'ready',
      subreddit: answer.subreddit || '',
      ...(answer.title && { title: answer.title }),
      ...(answer.postCopy && { postCopy: answer.postCopy }),
      comments: answer.comments || [],
      checks: answer.checks !== false,
    })
  }, [post])
  useReadingAgain(readAgain)

  // A grey copy's check: its verdict drawn where the copy is, or, when the
  // check couldn't say, the thread read again
  const checked = useCallback<CheckedCopy>(
    (id, verdict) => {
      if (!verdict) {
        readAgain()
        return
      }
      const now = Date.now()
      setShown(was =>
        was.state !== 'ready'
          ? was
          : {
              ...was,
              ...(was.postCopy?.id === id && { postCopy: afterCheck(was.postCopy, verdict, now) }),
              comments: was.comments.map(copy => (copy.id === id ? afterCheck(copy, verdict, now) : copy)),
            },
      )
    },
    [readAgain],
  )

  const comments = shown.state === 'ready' ? shown.comments : undefined
  const layout = useMemo(() => threadLayout(post, comments || []), [post, comments])
  // The tree's rows, then those of the copies apart
  const rows = useMemo((): ThreadRow[] => [...layout.tree, ...layout.apart], [layout])
  const focusAt = rows.findIndex(row => row.kind !== 'missing' && row.id === at)
  // The card's copy is in the first part drawn, with a few rows after it
  const limit = Math.min(rows.length, Math.max(drawn, focusAt + 1 + 20))
  useEffect(() => {
    if (limit >= rows.length) return
    const next = setTimeout(() => setDrawn(limit + ROWS_AT_ONCE), 0)
    return () => clearTimeout(next)
  }, [limit, rows.length])

  // Scrolled to once, as soon as it's drawn, with its words in place
  const focusRef = useCallback<FocusRef>(el => {
    if (!el || scrolled.current) return
    scrolled.current = true
    el.scrollIntoView?.({ block: 'center' })
    el.focus?.({ preventScroll: true })
  }, [])

  const title =
    shown.state === 'ready'
      ? shown.title || (shown.subreddit ? `A thread in ${communityLabel(shown.subreddit)}` : 'A thread you read')
      : ''
  useEffect(() => {
    if (title) document.title = title
  }, [title])

  const back = <BlueLink href="/src/removals.html">Removed posts and comments you read</BlueLink>
  if (shown.state !== 'ready') {
    return (
      <Page>
        <TitleBar>
          <h1 style={{ margin: 0 }}>A thread you read</h1>
        </TitleBar>
        {shown.state === 'private' && <Lead>Private windows keep no copies, and this page shows none here.</Lead>}
        {shown.state === 'failed' && (
          <Lead>This page couldn&apos;t read the copies just now. Reload it to try again.</Lead>
        )}
        {shown.state === 'off' && (
          <>
            <Lead>{ARCHIVE_INVITE_TEXT}</Lead>
            {shown.kept && (
              <Lead>It&apos;s off now, and the copies kept before stay in this browser until you clear them.</Lead>
            )}
            <Lead>
              <TurnItOn />
            </Lead>
          </>
        )}
        {shown.state !== 'loading' && <Lead>{back}</Lead>}
      </Page>
    )
  }

  const { subreddit, postCopy, checks } = shown
  const treeLength = layout.tree.length
  const drawnRows = rows.slice(0, limit)
  const item = (row: ThreadRow, i: number) => (
    <ThreadItem
      key={row.id}
      row={row}
      post={post}
      checks={checks}
      onChecked={checked}
      focusRef={i === focusAt ? focusRef : undefined}
    />
  )
  const postFocused = !!postCopy && at === post
  return (
    <Page>
      <TitleBar>
        <h1 style={{ margin: 0, overflowWrap: 'anywhere' }}>{title}</h1>
      </TitleBar>
      <Lead>
        Your copies of this thread{subreddit && ` in ${communityLabel(subreddit)}`}, as you read it, kept only in this
        browser. Replies are under what they answer, oldest first.
      </Lead>
      <Lead>
        <BlueLink href={redditItemUrl(post)} target="_blank" rel="noreferrer">
          Open the thread on Reddit ↗
        </BlueLink>{' '}
        · {back}
      </Lead>
      {postCopy ? (
        <PostCard
          focused={postFocused}
          ref={postFocused ? focusRef : undefined}
          tabIndex={postFocused ? -1 : undefined}
        >
          {/* As its card in the list says it, with nothing of what it said */}
          {postCopy.after === 'deleted' ? (
            <CardLine role="status">
              The post&apos;s own page on Reddit says its author deleted it, so its copy is gone from this browser.
            </CardLine>
          ) : (
            <Marked
              copy={postCopy}
              checks={checks}
              onChecked={checked}
              above={
                <>
                  <CardMeta>
                    {postCopy.created ? (
                      <span title={fullTime(postCopy.created)}>posted {ago(postCopy.created)}</span>
                    ) : null}
                    {postCopy.score !== undefined && (
                      <span>
                        {postCopy.score.toLocaleString('en-US')} {postCopy.score === 1 ? 'point' : 'points'}
                      </span>
                    )}
                  </CardMeta>
                  {isExternalLink(postCopy.link) && (
                    <CardLine>
                      <BlueLink
                        href={postCopy.link}
                        target="_blank"
                        rel="noopener noreferrer"
                        referrerPolicy="no-referrer"
                      >
                        {new URL(postCopy.link).hostname.replace(/^www\./, '')}
                      </BlueLink>
                    </CardLine>
                  )}
                </>
              }
            >
              <span style={{ color: 'var(--text-secondary)', fontSize: '0.9em' }}>
                post by <Author>{authorName(postCopy.author)}</Author> in{' '}
                <Subreddit>{communityLabel(postCopy.subreddit)}</Subreddit>
              </span>
            </Marked>
          )}
        </PostCard>
      ) : (
        <NoCopy>No copy of the post to show.</NoCopy>
      )}
      {at && at !== post && focusAt < 0 && (
        <Lead role="status">The copy you came from isn&apos;t kept in this browser now.</Lead>
      )}
      <SectionHeader>Comments</SectionHeader>
      {rows.length === 0 && <Lead>No comments of this thread are kept in this browser.</Lead>}
      {drawnRows.slice(0, treeLength).map(item)}
      {limit > treeLength && layout.apart.length > 0 && (
        <>
          <SectionHeader>Elsewhere in the thread</SectionHeader>
          <Lead>
            Their place in the thread isn&apos;t known. The page you read them on didn&apos;t show what they answer, or
            there&apos;s no copy of it to show.
          </Lead>
          {drawnRows.slice(treeLength).map((row, i) => item(row, treeLength + i))}
        </>
      )}
    </Page>
  )
}

mountPage(new URLSearchParams(window.location.search).has(THREAD_PARAM) ? ThreadView : Removals)
