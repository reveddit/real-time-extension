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
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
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
  Page,
  SectionHeader,
  Subreddit,
} from './ui/components'
import { tokens } from './ui/tokens'
import { redditItemUrl } from './ui/links'
import { DELETED_AUTHOR, getPrettyDate } from './common'
import { setRedditHTML, SPOILER_CLASS } from './dom-helpers'
import { ARCHIVE_SETTINGS_KEY, CLEAN_CYCLE_KEY, RATE_LIMIT_LAST_HIT_KEY } from './storage'
import { ConfirmDialog } from './options-shared'
import {
  ARCHIVE_FORGET,
  ARCHIVE_INVITE_TEXT,
  ARCHIVE_REMOVALS,
  ARCHIVE_REMOVALS_CHECK,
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
  WatchedShown,
} from './archive-messages'

const SR_PARAM = 'sr'
// A person watched, chosen; and a person to watch, from the popup or the link
// menu, whose confirmation shows as the page opens
const PERSON_PARAM = 'u'
const WATCH_PARAM = 'watch'
const REDDIT = 'https://www.reddit.com/'
// A post's copy (Step 3), which is its own thread
const POST_ID = /^t3_[a-z0-9]{1,20}$/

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
    background: var(--text-secondary);
  }
  .${SPOILER_CLASS}:not(.revealed) {
    color: transparent;
    cursor: pointer;
  }
  .${SPOILER_CLASS}:not(.revealed) * {
    visibility: hidden;
  }
`

// Drawn by the allowlist renderer the copies on Reddit's pages use, never as
// an HTML string: this page has the extension's powers, and a page's script
// can forge what was kept. Links Reddit wrote relative to its own pages go
// there, in a tab of their own; a spoiler stays hidden until clicked.
function Words({ html }: { html: string }) {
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
  return <WordsBox ref={ref} className="md-body" />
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
const afterCheck = (copy: ShownRemoval, verdict: string | undefined, now: number): ShownRemoval => {
  if (verdict === 'deleted' || verdict === 'live') return { ...copy, after: verdict }
  if (verdict === 'removed' || verdict === 'reddit') {
    const removal: ShownRemoval = { ...copy, removedAt: now, how: 'check' }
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
        {grey ? (
          <Badge
            title={
              copy.held
                ? 'Reddit shows its notice on a post both when it was removed and while it waits for review'
                : 'Not shown on Reddit now: removed by moderators or by Reddit, or deleted by its author. A check tells which.'
            }
          >
            {copy.held ? 'Removed or held for review' : 'Removed or deleted'}
          </Badge>
        ) : copy.byReddit ? (
          <BadgeButton
            type="button"
            variant="removed"
            title={REDDIT_REMOVAL_WARNING}
            aria-expanded={warned}
            onClick={() => setWarned(!warned)}
          >
            Removed by Reddit
          </BadgeButton>
        ) : (
          <Badge variant="removed" title="Removed by the community's moderators">
            Removed by moderators
          </Badge>
        )}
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

  // Read at once, and again whenever the page is shown again, the archive is
  // turned on, off or cleared, or Reddit limits reads or monitoring reads
  // through after it, which may end the wait the page shows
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
        action: (
          <BlueLink href="/src/options.html#personal-archive" target="_blank">
            Turn it on in options ↗
          </BlueLink>
        ),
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
          <BlueLink href="/src/options.html#personal-archive" target="_blank">
            Turn it on in options ↗
          </BlueLink>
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
      <SectionHeader>People you watch</SectionHeader>
      <Lead>Posts and comments of people you watch that moderators or Reddit removed. Kept only in this browser.</Lead>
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
              {p.paused ? (
                <CardLine>
                  {watchPausedText(p.name)}{' '}
                  <Button variant="secondary" onClick={() => startWatching(p.name)}>
                    Start again
                  </Button>
                </CardLine>
              ) : (
                !signedIn && <CardLine>Sign in to Reddit to watch</CardLine>
              )}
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
                        'notice alone: removed by moderators or by Reddit, deleted by their authors, or held for ' +
                        'review, not yet known which'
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

mountPage(Removals)
