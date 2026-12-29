// The What's new page: every release since the one a person last looked at (the
// user, 12-24). The popup's card for a release links here while there's more to
// see than the card says (news.ts linksWhatsNew), and no tab opens on update. Each
// release has its note, and one is told of in full, news.ts's WHATS_NEW_RELEASE:
// for 0.0.6.3 that shows the new options page and says what else is new. Near the
// end the page offers private copies of what's read to people who haven't turned
// them on (the user's ask). The news page's version history has every release.
import { useState } from 'react'
import styled from '@emotion/styled'
import { mountPage } from './ui/global'
import { setArchiveSettings } from './storage'
import { useArchiveOn } from './archive-on'
import { ARCHIVE_INVITE_TEXT } from './archive-messages'
import { goToOptions, PRODUCT_NAME } from './common'
import { inIncognitoContext, isAllPrivate } from './viewer'
import { WHATS_NEW_RELEASE, compareVersions, isNewSince, markReleaseSeen, seenInUrl } from './news'
import { Card, Button, BlueLink } from './ui/components'
import { tokens } from './ui/tokens'

// The release they last looked at, as the card's link says. Opening this page is
// a look at the installed one, so its card in the popup is done.
const INSTALLED = chrome.runtime.getManifest().version
const SEEN = seenInUrl(window.location.search, INSTALLED)
markReleaseSeen(INSTALLED)

// Up to this width the options page is pictured as a narrow window shows it, so
// its words stay readable, and what else is new is in one column
const NARROW = '(max-width: 800px)'

const Page = styled.div`
  max-width: 930px;
  margin: 0 auto;
  padding: ${tokens.space.xl};
  @media (max-width: 480px) {
    padding: ${tokens.space.lg};
  }
`

const Hero = styled.div`
  text-align: center;
  padding-top: ${tokens.space.xl};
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
  font-size: 32px;
  line-height: 1.25;
  text-wrap: balance;
  margin: 0 0 ${tokens.space.md} 0;
  h2& {
    font-size: 26px;
  }
`

const Lead = styled.p`
  max-width: 540px;
  margin: 0 auto ${tokens.space.xl};
  font-size: 1.1em;
  line-height: 1.55;
  text-wrap: balance;
  color: var(--text-secondary);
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

// A picture's two looks, the page's own showing. The extension's theme can
// differ from the system's (ui/global.tsx), so it picks the picture too.
const Looks = styled.div`
  & img {
    display: block;
    max-width: 100%;
    height: auto;
  }
  & .light {
    display: none;
  }
  [data-theme='light'] & .light {
    display: block;
  }
  [data-theme='light'] & .dark {
    display: none;
  }
`

// scripts/whatsnew-pictures.mjs takes each picture named here from the built
// extension, at twice the size given here. Run it again when what they show
// changes.
interface Shot {
  name: string
  width: number
  height: number
}
function Picture({ shot, narrow, alt }: { shot: Shot; narrow?: Shot; alt: string }) {
  return (
    <Looks>
      {['dark', 'light'].map(look => (
        <picture key={look} className={look}>
          {narrow && (
            <source
              media={NARROW}
              srcSet={`/whatsnew/${narrow.name}-${look}.webp`}
              width={narrow.width}
              height={narrow.height}
            />
          )}
          <img src={`/whatsnew/${shot.name}-${look}.webp`} width={shot.width} height={shot.height} alt={alt} />
        </picture>
      ))}
    </Looks>
  )
}

// A tab with the options page in it
const Tab = styled.div`
  width: fit-content;
  max-width: 100%;
  margin: ${tokens.space.xl} auto 0;
  border: 1px solid var(--border-light);
  border-radius: 12px;
  overflow: hidden;
  background: var(--bg-surface-hover);
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.2);
  & > .name {
    display: inline-flex;
    align-items: center;
    gap: ${tokens.space.sm};
    margin: ${tokens.space.sm} 0 0 ${tokens.space.md};
    padding: ${tokens.space.sm} ${tokens.space.lg} ${tokens.space.sm} ${tokens.space.md};
    border-radius: ${tokens.radius.lg} ${tokens.radius.lg} 0 0;
    background: var(--bg-primary);
    font-size: 12px;
  }
`

const Heading = styled.h2`
  font-size: 20px;
  text-align: center;
  margin: 48px 0 ${tokens.space.lg};
`

const Items = styled.div`
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: ${tokens.space.lg};
  @media ${NARROW} {
    grid-template-columns: 1fr;
  }
`

const Item = styled(Card)`
  margin: 0;
  padding: 0;
  overflow: hidden;
  & > .picture {
    /* Grows with its words, which text-only zoom makes bigger */
    min-height: 272px;
    overflow: hidden;
    border-bottom: 1px solid var(--border);
    background: var(--bg-primary);
    @media ${NARROW} {
      min-height: 0;
    }
  }
  & > h3 {
    margin: ${tokens.space.lg} ${tokens.space.lg} ${tokens.space.xs};
    font-size: 15px;
  }
  & > p {
    margin: 0 ${tokens.space.lg} ${tokens.space.lg};
    line-height: 1.55;
    color: var(--text-secondary);
  }
`

// Releases with their notes alone. The notes start in lowercase, as the popup's
// card has them.
const Notes = styled(Items)`
  grid-template-columns: repeat(auto-fit, minmax(min(380px, 100%), 1fr));
  margin: 20px 0 40px;
  & p::first-letter {
    text-transform: uppercase;
  }
`

// Notifications in the words monitoring.ts gives them, about made-up communities
const NOTICES = [
  'Your comment in r/QuietTeapots was removed.',
  'A post you follow in r/CloudKnitting was locked.',
  'Your post in r/QuietTeapots was reapproved.',
]
const Notices = styled.div`
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: ${tokens.space.md};
  padding: ${tokens.space.lg};
  & > div {
    display: flex;
    align-items: center;
    gap: ${tokens.space.md};
    width: 100%;
    max-width: 380px;
    padding: 10px ${tokens.space.md};
    font-size: 13px;
    line-height: 1.4;
    border: 1px solid var(--border-light);
    border-radius: 12px;
    background: var(--bg-surface);
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.12);
  }
  & strong {
    display: block;
  }
`

// The browser's toolbar with the extension's icon, marked as storage.ts marks
// it for three changes and a warning, over the popup it opens
const Toolbar = styled.div`
  display: flex;
  align-items: center;
  gap: ${tokens.space.md};
  height: 44px;
  padding: 0 ${tokens.space.lg};
  background: var(--bg-surface-hover);
  &::before {
    content: '';
    flex: 1;
    height: 24px;
    border-radius: ${tokens.radius.pill};
    background: var(--bg-primary);
  }
  & > div {
    position: relative;
  }
  & img {
    display: block;
  }
  & span {
    position: absolute;
    right: -7px;
    bottom: -5px;
    padding: 0 4px;
    border-radius: ${tokens.radius.sm};
    font-size: 11px;
    font-weight: 700;
    line-height: 14px;
    color: #000;
  }
`
const Popup = styled.div`
  width: 322px;
  max-width: calc(100% - 16px);
  margin: ${tokens.space.xs} ${tokens.space.sm} 0 auto;
  border: 1px solid var(--border-light);
  border-bottom: 0;
  border-radius: 12px 12px 0 0;
  overflow: hidden;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.12);
`

const Offer = styled(Card)`
  margin: ${tokens.space.xl} 0 0;
  padding: ${tokens.space.xl};
  text-align: center;
  & > .words {
    max-width: 560px;
    margin: 0 auto ${tokens.space.lg};
    line-height: 1.55;
    text-wrap: balance;
    color: var(--text-secondary);
  }
`

// Two states in one place, as big as the bigger one at any width, so nothing
// moves as one gives way to the other. The button comes last, so it lies on top,
// where a click finds it.
const Swap = styled.div`
  display: grid;
  align-items: center;
  & > * {
    grid-area: 1 / 1;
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

// The invite, as the popup words it, for people whose copies were off as the
// page opened. It stays to say they're on. A private window keeps none, and there may
// be no other kind to turn them on from.
function CopiesOffer({ on }: { on: boolean }) {
  const [wasOff] = useState(!on)
  if (!wasOff || isAllPrivate()) return null
  return (
    <Offer>
      <h2>Keep a private copy of posts and comments you read?</h2>
      <p className="words">{ARCHIVE_INVITE_TEXT}</p>
      {inIncognitoContext() ? (
        <strong>Private windows keep no copies. Turn it on from a normal window.</strong>
      ) : (
        <>
          <Swap>
            <div role="status">
              <strong style={{ visibility: on ? 'visible' : 'hidden' }}>
                ✓ It&apos;s on. The posts and comments you read from now on are kept in this browser.
              </strong>
            </div>
            <div style={{ visibility: on ? 'hidden' : 'visible' }}>
              <BigButton variant="primary" onClick={() => setArchiveSettings({ on: true }).catch(() => {})}>
                Turn it on
              </BigButton>
            </div>
          </Swap>
          <Small>
            <BlueLink
              href={chrome.runtime.getURL('src/options.html#personal-archive')}
              target="_blank"
              rel="noreferrer"
            >
              How copies work
            </BlueLink>
          </Small>
        </>
      )}
    </Offer>
  )
}

function Releases({ releases }: { releases: typeof __RELEASE_HISTORY__ }) {
  return (
    <Notes>
      {releases.map(({ version, notes }) => (
        <Item key={version}>
          <h3>Version {version}</h3>
          {notes.map(note => (
            <p key={note}>{note}</p>
          ))}
        </Item>
      ))}
    </Notes>
  )
}

// WHATS_NEW_RELEASE. Its title is the page's, unless newer releases come first.
function InFull({ title }: { title: 'h1' | 'h2' }) {
  return (
    <>
      <Hero>
        <Kicker>New in version {WHATS_NEW_RELEASE}</Kicker>
        <Title as={title}>Options now has a page of its own</Title>
        <Lead>
          It opens in a tab, with your settings in groups and a sidebar to jump between them. Each change saves at once.
        </Lead>
        <BigButton variant="primary" onClick={goToOptions}>
          Open Options
        </BigButton>
        <Small>The gear in the popup opens it too.</Small>
      </Hero>
      <Tab>
        <div className="name" aria-hidden="true">
          <img src="/icons/48.png" width="16" height="16" alt="" />
          Options · Reveddit Real-Time
        </div>
        <Picture
          shot={{ name: 'options', width: 880, height: 667 }}
          narrow={{ name: 'options-narrow', width: 366, height: 486 }}
          alt="The options page, with links to its groups of settings. The first group, Notifications, has a choice for removed and one for locked, which was just changed and says Saved."
        />
      </Tab>

      <Heading>Also new</Heading>
      <Items>
        <Item>
          <Notices className="picture" role="img" aria-label={`Three notifications: ${NOTICES.join(' ')}`}>
            {NOTICES.map(message => (
              <div key={message}>
                <img src="/icons/96.png" width="32" height="32" alt="" />
                <div>
                  <strong>{PRODUCT_NAME}</strong>
                  {message}
                </div>
              </div>
            ))}
          </Notices>
          <h3>Notifications in plain words</h3>
          <p>Each one now says what happened and where.</p>
        </Item>
        <Item>
          <div className="picture">
            <Toolbar>
              <div role="img" aria-label="The extension's icon, its count of 3 in yellow with a warning mark">
                <img src="/icons/48.png" width="24" height="24" alt="" />
                <span style={{ background: '#ffcc00' }}>3!</span>
              </div>
            </Toolbar>
            <Popup>
              <Picture
                shot={{ name: 'popup-warning', width: 320, height: 222 }}
                alt="The popup, starting with a warning: You don't seem to be logged in to Reddit, so your posts and comments aren't being checked. Under it are two buttons, Log in to Reddit and Check again."
              />
            </Popup>
          </div>
          <h3>See when checks have a problem</h3>
          <p>The icon shows a yellow warning mark beside your count, and the popup starts with the reason.</p>
        </Item>
        <Item>
          <h3>Notifications for older posts too</h3>
          <p>
            You&apos;re now told when a post or comment more than two days old is removed, locked or approved. Before,
            only the count on the icon changed.
          </p>
        </Item>
        <Item>
          <h3>Follow and watch</h3>
          <p>
            Follow a post or comment, or watch a person, to be told of removals. Open the popup on the page, or
            right-click a link, where it used to say &quot;subscribe&quot;.
          </p>
        </Item>
      </Items>
    </>
  )
}

function WhatsNew() {
  const copiesOn = useArchiveOn()
  const isNew = isNewSince(WHATS_NEW_RELEASE, SEEN)
  // The other releases new to them, newest first: those after that one, then those before it
  const newerBy = (sign: number) =>
    __RELEASE_HISTORY__.filter(
      ({ version }) => isNewSince(version, SEEN) && Math.sign(compareVersions(version, WHATS_NEW_RELEASE)) === sign,
    )
  const [later, earlier] = [newerBy(1), newerBy(-1)]
  return (
    <Page>
      {later.length > 0 && (
        <>
          <Hero>
            <Title>What&apos;s new{SEEN ? ' since you last looked' : ''}</Title>
          </Hero>
          <Releases releases={later} />
        </>
      )}
      {isNew && <InFull title={later.length ? 'h2' : 'h1'} />}
      {earlier.length > 0 && (
        <>
          <Heading>Also since you last looked</Heading>
          <Releases releases={earlier} />
        </>
      )}

      {/* Once it's known whether copies are on, so the foot never moves */}
      {copiesOn !== null && (
        <>
          <CopiesOffer on={copiesOn} />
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
        </>
      )}
    </Page>
  )
}

mountPage(WhatsNew)
