// The page the popup's release card links to, about the release news.ts names
// in WHATS_NEW_RELEASE (no tab opens on update). For 0.0.6.1 it's the personal
// archive's posts, communities and watching (SUBREDDIT-REMOVALS-PLAN-2026-12.md):
// what a person gets, 0.0.6.0's one-click switch near the top for those who
// haven't turned it on, what's new for those who have, its picture of a kept
// copy in a thread, and where copies stay. People already opted in learn of the
// change here, with no separate note (the user, 12-03). Earlier versions' notes
// are on the news page's version history, not here.
import { useEffect, useRef } from 'react'
import styled from '@emotion/styled'
import { mountPage } from './ui/global'
import { setArchiveSettings } from './storage'
import { useArchiveOn } from './archive-on'
import { inIncognitoContext } from './viewer'
import { bylineApart, keptCopyHost } from './archive-fill'
import { WHATS_NEW_RELEASE } from './news'
import { Card, Button, BlueLink } from './ui/components'
import { tokens } from './ui/tokens'

const HOUR_MS = 60 * 60 * 1000

const Page = styled.div`
  max-width: 720px;
  margin: 0 auto;
  padding: ${tokens.space.xl};
`

const Hero = styled.div`
  text-align: center;
  padding: ${tokens.space.xl} 0 ${tokens.space.lg};
`

const Kicker = styled.p`
  margin: 0 0 ${tokens.space.sm} 0;
  font-size: 0.8em;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-secondary);
`

const Title = styled.h1`
  font-size: 30px;
  line-height: 1.25;
  margin: 0 0 ${tokens.space.md} 0;
`

const Lead = styled.p`
  max-width: 560px;
  margin: 0 auto;
  font-size: 1.1em;
  line-height: 1.55;
  color: var(--text-secondary);
`

// The switch: the same height whether it asks or says it's on, so nothing below moves
const Switch = styled.div`
  min-height: 92px;
  margin-top: ${tokens.space.xl};
  & .on {
    margin: 0;
    font-size: 1.1em;
    font-weight: 600;
    color: var(--text-primary);
  }
`

const BigButton = styled(Button)`
  font-size: 1.15em;
  padding: 12px 36px;
  border-radius: ${tokens.radius.lg};
`

const Small = styled.p`
  margin: ${tokens.space.sm} 0 0 0;
  font-size: 0.9em;
  color: var(--text-secondary);
`

const Heading = styled.h2`
  font-size: 1.05em;
  margin: ${tokens.space.xl} 0 ${tokens.space.sm} 0;
`

// A thread as Reddit draws one, with made-up people
const Thread = styled(Card)`
  padding: ${tokens.space.lg};
  font-size: 14px;
  line-height: 1.45;
  & .comment {
    display: grid;
    grid-template-columns: 24px 1fr;
    column-gap: ${tokens.space.sm};
  }
  & .avatar {
    width: 24px;
    height: 24px;
    border-radius: 50%;
    background: var(--bg-surface-hover);
    border: 1px solid var(--border);
  }
  & .meta {
    font-size: 12px;
    color: var(--text-secondary);
  }
  & .meta strong {
    color: var(--text-primary);
    font-weight: 600;
  }
  & .words {
    margin: 2px 0 0 0;
  }
  & .replies {
    margin: ${tokens.space.sm} 0 0 11px;
    padding-left: 20px;
    border-left: 2px solid var(--border);
  }
`

const Points = styled.ul`
  margin: 0;
  padding-left: 1.3em;
  line-height: 1.6;
  color: var(--text-primary);
  & li {
    margin: ${tokens.space.xs} 0;
  }
`

const Footer = styled.div`
  text-align: center;
  margin-top: ${tokens.space.xl};
  padding-top: ${tokens.space.lg};
  border-top: 1px solid var(--border);
  color: var(--text-muted);
  font-size: 0.9em;
  line-height: 1.8;
`

const optionsUrl = () => chrome.runtime.getURL('src/options.html#personal-archive')

// Turns it on with one click, and says so once it's on, as when it's turned on
// from the popup while this page is open. A private window keeps no copies.
function ArchiveSwitch() {
  const on = useArchiveOn()
  const options = (
    <BlueLink href={optionsUrl()} target="_blank" rel="noreferrer">
      options
    </BlueLink>
  )
  if (inIncognitoContext()) {
    return (
      <Switch>
        <p className="on">Private windows keep no copies. Turn it on from a normal window.</p>
      </Switch>
    )
  }
  return (
    <Switch>
      {on === false && (
        <>
          <BigButton variant="primary" onClick={() => setArchiveSettings({ on: true })}>
            Turn it on
          </BigButton>
          <Small>Copies are kept only in this browser. You can clear them or turn this off in {options}.</Small>
        </>
      )}
      {on && (
        <>
          <p className="on">✓ It&apos;s on. The posts and comments you read from now on are kept in this browser.</p>
          <Small>You can clear them or turn this off in {options}.</Small>
        </>
      )}
    </Switch>
  )
}

// A kept copy as a thread shows it, drawn by the same code the thread uses
// (archive-fill.ts): in place of a moderator's tombstone, its one line in the
// row that said "[deleted]", its words where Reddit's notice was
function KeptCopyPicture() {
  const row = useRef<HTMLDivElement>(null)
  const place = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const now = Date.now()
    const copy = {
      id: 't1_example',
      author: 'marmot_tuesday',
      html:
        '<p>Same here, plus a cheap alarm clock. The trick is buying one before you need it, ' +
        'or you just end up back on the phone.</p>',
      readAt: now - 4 * HOUR_MS,
      created: now - 5 * HOUR_MS,
      score: 41,
      removedAt: now - 2 * HOUR_MS,
    }
    const host = keptCopyHost(copy)
    row.current?.replaceChildren(bylineApart(host, copy))
    place.current?.replaceChildren(host)
  }, [])
  return (
    <Thread aria-label="A thread with a kept copy">
      <div className="comment">
        <div className="avatar" />
        <div>
          <div className="meta">
            <strong>u/plum_lantern</strong> · 6 hr. ago
          </div>
          <p className="words">
            Putting my phone in another room at night. I sleep better, and I don&apos;t start the day scrolling.
          </p>
          <div className="replies">
            <div className="comment">
              <div className="avatar" />
              <div>
                <div ref={row} />
                <div ref={place} />
              </div>
            </div>
          </div>
        </div>
      </div>
    </Thread>
  )
}

function WhatsNew() {
  return (
    <Page>
      <Hero>
        {/* The release the page tells of, which later releases' cards link here too */}
        <Kicker>New in version {WHATS_NEW_RELEASE}</Kicker>
        <Title>See removed posts and comments you read, by community</Title>
        <Lead>
          Turn this on, and the extension keeps a private copy of the posts and comments you read on Reddit. When
          moderators or Reddit remove one later, your copy shows in its place, marked as yours, and a page lists them
          by community.
        </Lead>
        <ArchiveSwitch />
      </Hero>

      <Heading>New in this version</Heading>
      <Points>
        <li>
          Posts are kept too, on threads and on a community&apos;s pages of posts. So are the comments on old
          Reddit&apos;s page of a community&apos;s newest comments.
        </li>
        <li>
          A new page,{' '}
          <BlueLink href={chrome.runtime.getURL('src/removals.html')} target="_blank" rel="noreferrer">
            Removed posts and comments you read
          </BlueLink>
          , lists by community the ones moderators or Reddit removed.
        </li>
        <li>
          You can watch people you choose: their newest posts and comments are read about 4 times a day, and
          you&apos;re told when moderators or Reddit remove one. Start from the popup on their profile, or right-click
          a link to them and choose &quot;reveddit subscribe&quot;.
        </li>
        <li>Ones Reddit removed itself show too, marked &quot;Removed by Reddit&quot;.</li>
        <li>
          In{' '}
          <BlueLink href={optionsUrl()} target="_blank" rel="noreferrer">
            options
          </BlueLink>
          , you can also keep what&apos;s listed on every profile page you open.
        </li>
      </Points>

      <Heading>What it looks like in a thread</Heading>
      <KeptCopyPicture />

      <Heading>How it works</Heading>
      <Points>
        <li>
          It keeps the posts and comments you read on new and old Reddit, not your own, which the extension already
          checks.
        </li>
        <li>Each copy stays for 30 days after you last see it. You can choose 7 or 90 days in options.</li>
        <li>
          When Reddit stops showing one you read, the extension reads its page on Reddit to tell a moderator&apos;s
          removal from its author&apos;s deletion. If its author deleted it, your copy goes too.
        </li>
        <li>Copies never leave this browser, and private windows keep none.</li>
      </Points>

      <Footer>
        <div>
          What changed in each version:{' '}
          <BlueLink href={chrome.runtime.getURL('src/news-page.html#versions')} target="_blank" rel="noreferrer">
            version history
          </BlueLink>
        </div>
        <div>
          Questions or feedback?{' '}
          <BlueLink href="https://github.com/reveddit/real-time-extension/issues" target="_blank" rel="noreferrer">
            GitHub issues
          </BlueLink>
        </div>
      </Footer>
    </Page>
  )
}

mountPage(WhatsNew)
