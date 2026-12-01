import { useEffect, useState } from 'react'
import styled from '@emotion/styled'
import { mountPage } from './ui/global'
import { getArchiveSettings, setArchiveSettings } from './storage'
import { ARCHIVE_INVITE_TEXT } from './archive-messages'
import { inIncognitoContext } from './viewer'
import { Card, CardBody, SectionHeader, Button, BlueLink } from './ui/components'
import { tokens } from './ui/tokens'

const Page = styled.div`
  max-width: 720px;
  margin: 0 auto;
  padding: ${tokens.space.xl};
`

const Hero = styled.div`
  text-align: center;
  padding: ${tokens.space.xl} 0;
  border-bottom: 1px solid var(--border);
  margin-bottom: ${tokens.space.xl};
`

const Title = styled.h1`
  font-size: 28px;
  margin: 0 0 ${tokens.space.sm} 0;
`

const Subtitle = styled.p`
  color: var(--text-secondary);
  margin: 0;
  font-size: 1.1em;
`

const Feature = styled.div`
  margin-bottom: ${tokens.space.lg};
  & > h3 {
    display: flex;
    align-items: center;
    gap: ${tokens.space.sm};
    margin-bottom: ${tokens.space.xs};
  }
  & > p {
    margin: 0;
    color: var(--text-secondary);
  }
`

const Footer = styled.div`
  text-align: center;
  margin-top: ${tokens.space.xl};
  padding-top: ${tokens.space.lg};
  border-top: 1px solid var(--border);
  color: var(--text-muted);
  font-size: 0.9em;
`

// The personal archive's one-click invite, the same as the popup's
function ArchiveFeature() {
  const [on, setOn] = useState<boolean | null>(null)
  useEffect(() => {
    getArchiveSettings().then(settings => setOn(settings.on), () => setOn(false))
  }, [])
  return (
    <Feature>
      <h3>Keep a private copy of comments you read</h3>
      <p>{ARCHIVE_INVITE_TEXT}</p>
      {inIncognitoContext() ? (
        <p>Private windows keep no copies. Turn it on from a normal window.</p>
      ) : on === false ? (
        <p>
          <Button variant="primary" onClick={() => setArchiveSettings({ on: true }).then(() => setOn(true))}>
            Turn it on
          </Button>
        </p>
      ) : on ? (
        <p>It&apos;s on. You can turn it off in options.</p>
      ) : null}
    </Feature>
  )
}

function WhatsNew() {
  const version = (() => {
    try {
      return chrome.runtime.getManifest().version
    } catch {
      return ''
    }
  })()

  const openHistory = () => {
    try {
      chrome.tabs.create({ url: chrome.runtime.getURL('src/history.html') })
    } catch (e) {
      console.log('openHistory failed:', e)
    }
  }

  return (
    <Page>
      <Hero>
        <Title>What's new in reveddit real-time</Title>
        <Subtitle>{version ? `Version ${version}` : ''}</Subtitle>
      </Hero>

      <SectionHeader>New</SectionHeader>

      <Card>
        <CardBody>
          <ArchiveFeature />
        </CardBody>
      </Card>

      <SectionHeader>Earlier highlights</SectionHeader>

      <Card>
        <CardBody>
          <Feature>
            <h3>Fresh look, dark by default</h3>
            <p>
              The popup, options, and history pages have been rebuilt to match the
              revddit.com design. Dark is the default, with a light mode you can pick
              from the options page.
            </p>
          </Feature>

          <Feature>
            <h3>History shows real comments and posts</h3>
            <p>
              Each removal, deletion, or lock now renders as a Reddit-style card with
              the full markdown body — no more truncated link labels. Filter and sort
              from the top of the page.
            </p>
          </Feature>

          <Feature>
            <h3>Same settings, clearer layout</h3>
            <p>
              All of your existing options and subscriptions carry over unchanged.
              The options page is now grouped into sections so nothing gets lost.
            </p>
          </Feature>
        </CardBody>
      </Card>

      <Footer>
        <Button variant="primary" onClick={openHistory}>
          Open history
        </Button>
        <div style={{ marginTop: 16 }}>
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
