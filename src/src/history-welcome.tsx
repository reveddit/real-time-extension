import { useEffect, useState } from 'react'
import styled from '@emotion/styled'
import { Card, BlueLink, Button } from './ui/components'
import { tokens } from './ui/tokens'
import { TurnItOn } from './ui/turn-it-on'
import { useArchiveOn } from './archive-on'
import { ARCHIVE_INVITE_TEXT } from './archive-messages'
import { inIncognitoContext } from './viewer'

const WelcomeBanner = styled(Card)`
  margin-bottom: ${tokens.space.lg};
  & h2 {
    margin: 0 0 ${tokens.space.sm} 0;
    font-size: 1.2em;
  }
  & p {
    margin: ${tokens.space.xs} 0;
    line-height: 1.6;
    color: var(--text-primary);
  }
  & ul {
    margin: ${tokens.space.sm} 0;
    padding-left: 1.4em;
    line-height: 1.8;
    color: var(--text-primary);
  }
`

// The personal archive's invite, for a new install (the user, 12-03), apart
// from what monitoring does, where the banner says that
const ArchivePart = styled.div`
  * + & {
    margin-top: ${tokens.space.md};
    padding-top: ${tokens.space.md};
    border-top: 1px solid var(--border);
  }
  & h3 {
    margin: 0 0 ${tokens.space.xs} 0;
    font-size: 1em;
  }
`

function ArchiveInvite() {
  const on = useArchiveOn()
  if (on === null || inIncognitoContext()) return null
  return (
    <ArchivePart className="archive-invite">
      <h3>Keep a private copy of posts and comments you read?</h3>
      <p>{ARCHIVE_INVITE_TEXT}</p>
      {on ? (
        <p>
          <strong>It&apos;s on.</strong>
        </p>
      ) : (
        <TurnItOn />
      )}
    </ArchivePart>
  )
}

const BannerActions = styled.div`
  display: flex;
  gap: ${tokens.space.sm};
  align-items: center;
  margin-top: ${tokens.space.md};
  flex-wrap: wrap;
`

const getPinInstructions = (): string => {
  if (__BUILT_FOR__ === 'firefox')
    return 'Click the extensions puzzle icon in the toolbar, then pin reveddit real-time.'
  if (navigator.userAgent.includes('Edg/'))
    return 'Click the extensions icon in the toolbar, then pin reveddit real-time.'
  return 'Click the puzzle piece icon in the toolbar, then pin reveddit real-time.'
}

const GotIt = ({ onDismiss }: { onDismiss: () => void }) => (
  <BannerActions>
    <Button variant="secondary" onClick={onDismiss}>
      Got it
    </Button>
  </BannerActions>
)

// Whether there's anything to offer someone no account is known for: not in a
// private window, nor once copies were on as the page opened
export function useCopiesOffer(): boolean {
  const on = useArchiveOn()
  const [wasOff, setWasOff] = useState(false)
  useEffect(() => {
    if (on === false) setWasOff(true)
  }, [on])
  return wasOff && !inIncognitoContext()
}

// Their banner: copies need no login, and nothing of theirs is monitored (history.tsx)
export function CopiesBanner({ onDismiss }: { onDismiss: () => void }) {
  return (
    <WelcomeBanner>
      <ArchiveInvite />
      <GotIt onDismiss={onDismiss} />
    </WelcomeBanner>
  )
}

// "Active" only while no warning stands, as checks may have stopped
function Heading({ currentUser, warning }: { currentUser: string | null; warning: boolean }) {
  if (!warning) return <h2>Monitoring is active{currentUser ? ` for u/${currentUser}` : ''}</h2>
  return <h2>{currentUser ? `Monitoring u/${currentUser}` : 'Monitoring your posts and comments'}</h2>
}

export function FullWelcomeBanner({
  currentUser,
  warning,
  onDismiss,
}: {
  currentUser: string | null
  warning: boolean
  onDismiss: () => void
}) {
  return (
    <WelcomeBanner>
      <Heading currentUser={currentUser} warning={warning} />
      <p>
        reveddit real-time is now watching your Reddit comments and posts. You'll be notified whenever content is
        removed, reapproved, locked, unlocked, or collapsed for others, or a comment you replied to is removed.
      </p>
      <ul>
        <li>
          The extension's toolbar icon displays a badge count of removed comments and posts you haven't viewed yet.
        </li>
        <li>
          <strong>Pin the extension to your toolbar</strong> so you can always see this count. {getPinInstructions()}
        </li>
      </ul>
      {currentUser && (
        <p>
          You can also view your{' '}
          <BlueLink href={`https://www.reveddit.com/user/${currentUser}?all=true`} target="_blank" rel="noreferrer">
            reveddit.com user page
          </BlueLink>
          , which marks the removed comments and posts the extension finds.
        </p>
      )}
      <ArchiveInvite />
      <GotIt onDismiss={onDismiss} />
    </WelcomeBanner>
  )
}

export function SlimWelcomeBanner({ currentUser, warning }: { currentUser: string | null; warning: boolean }) {
  return (
    <WelcomeBanner>
      <Heading currentUser={currentUser} warning={warning} />
      <p>
        No removed or changed content has been observed yet. You'll be notified when any of your comments or posts are
        removed.
      </p>
      <p>
        The extension's toolbar icon will display a count of removed items you haven't viewed. Pin the extension to your
        toolbar to always see it. {getPinInstructions()}
      </p>
      {currentUser && (
        <p>
          You can also check your{' '}
          <BlueLink href={`https://www.reveddit.com/user/${currentUser}?all=true`} target="_blank" rel="noreferrer">
            reveddit.com user page
          </BlueLink>
          , which marks the removed comments and posts the extension finds.
        </p>
      )}
    </WelcomeBanner>
  )
}
