// What someone sees who installs it with nobody signed in to Reddit in the
// browser (background.ts); anyone signed in lands on History instead. Private
// copies come first, as they need no login, then what a login adds (12-28).
import { useState, useEffect, useCallback, useRef } from 'react'
import styled from '@emotion/styled'
import browser from 'webextension-polyfill'
import { mountPage } from './ui/global'
import { BlueLink, Button, Card } from './ui/components'
import { tokens } from './ui/tokens'
import { TurnItOn } from './ui/turn-it-on'
import { useArchiveOn } from './archive-on'
import { inIncognitoContext } from './viewer'

const Page = styled.div`
  max-width: 560px;
  margin: 0 auto;
  padding: ${tokens.space.xl} ${tokens.space.lg};
`

const Header = styled.div`
  text-align: center;
  margin-bottom: ${tokens.space.lg};
`

const Logo = styled.img`
  width: 72px;
  height: 72px;
  margin-bottom: ${tokens.space.sm};
`

const Title = styled.h1`
  margin: 0 0 ${tokens.space.xs} 0;
  font-size: 1.8em;
  /* Not "real-" and "time" on a phone */
  text-wrap: balance;
`

const Subtitle = styled.p`
  margin: 0;
  color: var(--text-secondary);
  line-height: 1.5;
`

const Part = styled(Card)`
  padding: ${tokens.space.lg};
  & h2 {
    font-size: 1.15em;
    margin: 0 0 ${tokens.space.xs} 0;
  }
  & p {
    margin: 0 0 ${tokens.space.md} 0;
    line-height: 1.55;
  }
  & p:last-child {
    margin-bottom: 0;
  }
`

const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${tokens.space.sm};
`

const StatusText = styled.div<{ statusType: 'waiting' | 'success' | 'error' }>`
  margin-top: ${tokens.space.md};
  font-size: 0.9em;
  line-height: 1.5;
  color: ${p =>
    p.statusType === 'success'
      ? 'var(--approved-border)'
      : p.statusType === 'error'
        ? 'var(--accent)'
        : 'var(--text-secondary)'};
`

const Footer = styled.div`
  text-align: center;
  margin-top: ${tokens.space.lg};
  padding-top: ${tokens.space.md};
  border-top: 1px solid var(--border);
`

// What a look at who's signed in finds. indeterminate: Reddit gave no clear
// answer (challenge page, block, 429, no connection), which isn't nobody. The
// saved log has the reason, from each check's own look. unasked: with no login in
// the browser, Reddit wasn't asked.
interface Look {
  user?: string
  indeterminate?: boolean
  unasked?: boolean
}

// The popup's Connect, which the background runs with its own request headers:
// it subscribes the user it finds, starts their first check and clears the
// warning. Quiet, as this polls: a poll that finds nobody stores no log lines.
const connect = (): Promise<Look | undefined> => browser.runtime.sendMessage({ action: 'try-reconnect', quiet: true })

const openReddit = () => {
  try {
    chrome.tabs.create({ url: 'https://www.reddit.com' })
  } catch (e) {
    console.log('chrome.tabs.create failed, falling back to window.open:', e)
    window.open('https://www.reddit.com', '_blank')
  }
}

// Private windows keep no copies, so it isn't offered there
function Copies({ on }: { on: boolean }) {
  if (inIncognitoContext()) return null
  return (
    <Part>
      <h2>See other people&apos;s removed comments</h2>
      <p>
        No login needed. It keeps a copy of what you read from now on, only in this browser. If moderators or Reddit
        remove it later, you still see it.
      </p>
      {on ? (
        <p role="status">
          <strong>✓ It&apos;s on.</strong> Read Reddit as usual. When you come back to a thread, you&apos;ll see what
          was removed since. You can clear the copies or turn this off{' '}
          <BlueLink href={chrome.runtime.getURL('src/options.html#personal-archive')} target="_blank" rel="noreferrer">
            in options
          </BlueLink>
          .
        </p>
      ) : (
        <TurnItOn />
      )}
    </Part>
  )
}

function Welcome() {
  const copiesOn = useArchiveOn()
  // Nobody at first, as the background found before it opened this page
  const [{ user, indeterminate }, setFound] = useState<Look>({})
  // While a look the person asked for is on its way
  const [checking, setChecking] = useState(false)
  const inFlight = useRef(false)
  // When it last looked, and whether that asked Reddit
  const last = useRef({ at: 0, asked: false })

  const look = useCallback(() => {
    if (inFlight.current) return
    inFlight.current = true
    last.current.at = performance.now()
    connect()
      .catch(err => {
        console.log('Error checking connection:', err)
        return undefined
      })
      .then(found => {
        inFlight.current = false
        last.current.asked = !found?.unasked
        setChecking(false)
        setFound(found || {})
      })
  }, [])

  useEffect(() => {
    if (user) {
      const timer = setTimeout(() => {
        window.location.href = chrome.runtime.getURL('src/history.html?welcome=1')
      }, 1000)
      return () => clearTimeout(timer)
    }
    look()
    const startedAt = performance.now()
    // Every 2 s for a minute, then every 4, or once a minute where each look asks
    // Reddit. By the time since the last one, less a second as a timer isn't exact:
    // a browser may run a hidden page's only once a minute.
    const timer = window.setInterval(() => {
      const now = performance.now()
      const wait = last.current.asked ? 60000 : 4000
      if (now - startedAt < 60000 || now - last.current.at > wait - 1000) look()
    }, 2000)
    // And as the person comes back to it, as from logging in in another tab
    const onShown = () => {
      if (document.visibilityState === 'visible') look()
    }
    document.addEventListener('visibilitychange', onShown)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onShown)
    }
  }, [look, user])

  // Until it's known whether copies are on, so nothing moves once it is
  if (copiesOn === null) return null

  return (
    <Page>
      <Header>
        <Logo src="/icons/icon.svg" alt="Reveddit" />
        <Title>Welcome to reveddit real-time</Title>
        <Subtitle>
          {/* No copies are kept in a private window (Copies) */}
          {inIncognitoContext()
            ? 'See which of your posts and comments get removed on Reddit.'
            : 'See what gets removed on Reddit: what you read, and what you post.'}
        </Subtitle>
      </Header>

      <Copies on={copiesOn} />

      <Part>
        <h2>Know when yours are removed</h2>
        <p>
          Log in to Reddit in this browser. It checks your account, so what you post from your phone counts too. You
          also need this to use reveddit.com.
        </p>
        <Actions>
          <Button variant="secondary" onClick={openReddit}>
            Open Reddit
          </Button>
          {indeterminate && (
            <Button
              variant="ghost"
              onClick={() => {
                setChecking(true)
                look()
              }}
              disabled={checking}
            >
              Check again
            </Button>
          )}
        </Actions>
        {/* Nobody signed in is no error, nor anything it waits for: copies work without */}
        <StatusText role="status" statusType={user ? 'success' : indeterminate && !checking ? 'error' : 'waiting'}>
          {user
            ? `Connected as ${user}! Redirecting...`
            : checking
              ? 'Checking Reddit connection...'
              : indeterminate
                ? // Signing in again wouldn't help. A www.reddit.com tab usually does.
                  "Couldn't confirm your Reddit login right now. If you're already signed in, open www.reddit.com in a " +
                  "tab and try again. There's no need to sign in again."
                : "Once you're logged in, this page moves on by itself. If you already are, open a Reddit tab so the " +
                  'extension can see it.'}
        </StatusText>
      </Part>

      <Footer>
        <BlueLink href="https://www.reveddit.com/about/faq/" target="_blank" rel="noreferrer">
          Learn more about reveddit
        </BlueLink>
      </Footer>
    </Page>
  )
}

mountPage(Welcome)
