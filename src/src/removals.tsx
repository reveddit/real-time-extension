// "Removed posts and comments you read" (SUBREDDIT-REMOVALS-PLAN-2026-12.md,
// Steps 1 and 3): other people's posts and comments that moderators or Reddit
// removed after the person read them, by community, from the copies the
// personal archive keeps. Built only from what the archive found on Reddit's
// pages as the person read them, and by its checks: it reads nothing of
// Reddit's itself. It looks like History, which is the person's own posts and
// comments, but stays apart from it, and its words avoid "monitor", "track",
// "alert" and "archive". Not web-accessible: a thread's note opens it through
// the background (OPEN_REMOVALS). Everything it shows comes from the
// background, which answers only a tab of this browser's own identity, and it
// reads again whenever it's shown again. It logs nothing.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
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
import { ARCHIVE_SETTINGS_KEY } from './storage'
import { ConfirmDialog } from './options-shared'
import {
  ARCHIVE_FORGET,
  ARCHIVE_INVITE_TEXT,
  ARCHIVE_REMOVALS,
  REDDIT_REMOVAL_WARNING,
  REMOVALS_PAGE_SIZE,
  communityLabel,
  isExternalLink,
  RemovalsCommunity,
  RemovedCopy,
} from './archive-messages'

const SR_PARAM = 'sr'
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
// found before the archive noted how says only when.
const keptLine = ({ readAt, removedAt, how, byReddit }: RemovedCopy) =>
  `Your copy, kept in this browser when you read it ${ago(readAt)}. Found removed ${ago(removedAt)}` +
  (how === 'thread'
    ? byReddit
      ? ", where Reddit's page showed its own removal."
      : ", where the thread showed a moderator's removal."
    : how === 'check'
      ? ', by its own page on Reddit.'
      : '.')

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
const ForgetButton = styled.button`
  background: none;
  border: none;
  padding: 0;
  font: inherit;
  font-size: 0.9em;
  cursor: pointer;
  color: var(--text-secondary);
  &:hover {
    color: var(--text-primary);
    text-decoration: underline;
  }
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

// A removal's card. A post's names its own title, and its link by the link's
// domain, opened in a new tab with no referrer and only over http or https off
// Reddit's hosts, as it was kept; its words show when any were kept, which a
// link or title-only post, or one only seen on old reddit's pages of posts,
// hasn't. A comment's names its thread.
function RemovalCard({ copy, onForget }: { copy: RemovedCopy; onForget: (id: string) => void }) {
  const isPost = POST_ID.test(copy.id)
  const link = isPost ? redditItemUrl(copy.id) : redditItemUrl(copy.id, copy.post)
  const away = isPost && isExternalLink(copy.link) ? copy.link : undefined
  const [warned, setWarned] = useState(false)
  return (
    <Card>
      <CardHeader>
        {copy.byReddit ? (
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
      <CardLine title={`Read ${fullTime(copy.readAt)}, found removed ${fullTime(copy.removedAt)}`}>
        {keptLine(copy)}
      </CardLine>
      <CardActions>
        <BlueLink href={link} target="_blank" rel="noreferrer">
          Open on Reddit ↗
        </BlueLink>
        <ForgetButton onClick={() => onForget(copy.id)}>Forget this copy</ForgetButton>
      </CardActions>
    </Card>
  )
}

type Shown =
  | { state: 'loading' }
  | { state: 'off'; kept: boolean }
  | { state: 'private' }
  | { state: 'failed' }
  | { state: 'ready'; communities: RemovalsCommunity[]; copies: RemovedCopy[]; total: number }

const chosenAtStart = () => new URLSearchParams(window.location.search).get(SR_PARAM) || ''

function Removals() {
  const [community, setCommunity] = useState(chosenAtStart)
  const [shown, setShown] = useState<Shown>({ state: 'loading' })
  const [forgetFrom, setForgetFrom] = useState<HTMLElement | null>(null)
  const [forgetFailed, setForgetFailed] = useState(false)
  // How many removals are shown, so a read again shows as many
  const wanted = useRef(REMOVALS_PAGE_SIZE)
  // Each read's number: an answer a later read overtook is dropped
  const reads = useRef(0)

  const read = useCallback(async (from: string, count: number) => {
    const number = ++reads.current
    const copies: RemovedCopy[] = []
    let answer: Answer | undefined
    for (let offset = 0; offset < count; offset += REMOVALS_PAGE_SIZE) {
      answer = await ask({ action: ARCHIVE_REMOVALS, community: from, offset })
      if (number !== reads.current) return
      if (!answer?.ok) break
      copies.push(...(answer.copies || []))
      if (copies.length >= (answer.total || 0)) break
    }
    if (!answer?.ok) {
      if (answer?.error === 'off') setShown({ state: 'off', kept: answer.kept === true })
      else setShown({ state: answer?.private ? 'private' : 'failed' })
      return
    }
    setShown({ state: 'ready', communities: answer.communities || [], copies, total: answer.total || 0 })
  }, [])

  const readAgain = useCallback(() => read(community, wanted.current), [read, community])

  // Read at once, and again whenever the page is shown again or the archive
  // is turned on, off or cleared
  useEffect(() => {
    readAgain()
    const onVisible = () => document.visibilityState === 'visible' && readAgain()
    const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && ARCHIVE_SETTINGS_KEY in changes) readAgain()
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

  // A community chosen, or all of them: its address says so, for a reload
  const choose = (name: string) => {
    wanted.current = REMOVALS_PAGE_SIZE
    const url = new URL(window.location.href)
    if (name) url.searchParams.set(SR_PARAM, name)
    else url.searchParams.delete(SR_PARAM)
    window.history.replaceState(null, '', url.href)
    setCommunity(name)
  }

  const showMore = () => {
    wanted.current += REMOVALS_PAGE_SIZE
    readAgain()
  }

  const forget = async (request: { ids: string[] } | { community: string }) => {
    const answer = await ask({ action: ARCHIVE_FORGET, ...request })
    setForgetFailed(!answer?.ok)
    if (answer?.ok && 'community' in request) choose('')
    else readAgain()
  }

  const header = (
    <>
      <TitleBar>
        <h1 style={{ margin: 0 }}>Removed posts and comments you read</h1>
      </TitleBar>
      <Lead>
        Other people&apos;s posts and comments that moderators or Reddit removed after you read them. Your copies are
        kept only in this browser.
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

  const { communities, copies, total } = shown
  const chosen = community && (communities.find(c => sameCommunity(c.name, community))?.name || community)
  return (
    <Page>
      {header}
      {communities.length > 0 && (
        <>
          <SectionHeader>Communities</SectionHeader>
          <Communities>
            {chosen && (
              <li>
                <CommunityButton onClick={() => choose('')}>all communities</CommunityButton>
              </li>
            )}
            {communities.map(c => (
              <li key={c.name.toLowerCase()}>
                <CommunityButton
                  chosen={!!chosen && sameCommunity(c.name, chosen)}
                  aria-pressed={!!chosen && sameCommunity(c.name, chosen)}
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
                      · {c.unconfirmed.toLocaleString('en-US')} not confirmed
                    </span>
                  )}
                </Counts>
              </li>
            ))}
          </Communities>
        </>
      )}
      <SectionHeader>{chosen ? communityLabel(chosen) : 'Newest found first'}</SectionHeader>
      {chosen && (
        <Row>
          <ForgetButton onClick={e => setForgetFrom(e.currentTarget)}>
            Forget all copies from {communityLabel(chosen)}
          </ForgetButton>
        </Row>
      )}
      {forgetFailed && <Lead>Forgetting didn&apos;t finish. Try again.</Lead>}
      {copies.length === 0 ? (
        <Lead>None yet. When moderators or Reddit remove a post or comment you read, it shows here.</Lead>
      ) : (
        copies.map(copy => <RemovalCard key={copy.id} copy={copy} onForget={id => forget({ ids: [id] })} />)
      )}
      {copies.length < total && (
        <Row>
          <Button variant="secondary" onClick={showMore}>
            show more
          </Button>
        </Row>
      )}
      {chosen && (
        <ConfirmDialog
          anchor={forgetFrom}
          title={`Forget all copies from ${communityLabel(chosen)}`}
          text={
            `This deletes every post and comment you read in ${communityLabel(chosen)} that's kept in this browser, ` +
            "not only the removed ones shown here. It can't be undone."
          }
          confirmLabel="forget"
          onConfirm={() => {
            setForgetFrom(null)
            forget({ community: chosen })
          }}
          onCancel={() => setForgetFrom(null)}
        />
      )}
    </Page>
  )
}

mountPage(Removals)
