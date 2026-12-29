import { ReactNode, useEffect, useState } from 'react'
import styled from '@emotion/styled'
import browser from 'webextension-polyfill'
import { ActionBtn, SecondaryActionBtn, MessageBanner, Card } from './ui/components'
import { tokens } from './ui/tokens'
import { markdownToHTML, soleLink } from './ui/markdown'
import { NewsLink } from './ui/news-link'
import { LOGIN_WALL_INFO_URL, SHADOWBAN_INFO_URL, releaseUrl } from './report'
import {
  isSignedInViewer,
  inIncognitoContext,
  inIncognitoCopy,
  isBesideNormalWindows,
  LOG_IN_ELSEWHERE,
} from './viewer'
import { NewsMessage, LatestRelease, linksWhatsNew, whatsNewUrl } from './news'
import { getArchiveSettings, setArchiveSettings } from './storage'
import { ARCHIVE_INVITE_TEXT } from './archive-messages'
import {
  OLDER_LINE_OFF,
  OLDER_LINE_ON,
  OLDER_TOO_OFF_BUTTON,
  OLDER_TOO_ON_BUTTON,
  OWN_PAGES_LINE,
  ownPagesPaceText,
  refreshWords,
} from './own-pages-pace'

const NewsCard = styled(Card)`
  padding: ${tokens.space.sm} ${tokens.space.md};
  background: var(--note-bg);
  border-color: var(--border-light);
  position: relative;
  & h4 {
    margin: 0 0 4px 0;
    /* Clear of the × in the corner */
    padding-right: 16px;
    font-size: 0.92em;
    color: var(--text-primary);
  }
  & .md-body {
    font-size: 0.85em;
    color: var(--text-primary);
  }
  /* A message with an icon: the picture on the left, the title and words beside it */
  &.has-icon {
    display: grid;
    grid-template-columns: 32px 1fr;
    column-gap: ${tokens.space.sm};
  }
  & .icon {
    grid-row: 1 / span 2;
    /* As tall as the picture, so the strip under it opens nothing */
    align-self: start;
  }
  & .icon img {
    display: block;
    width: 32px;
    height: 32px;
    border-radius: 6px;
  }
  &.has-icon h4,
  &.has-icon .md-body {
    grid-column: 2;
  }
  & .whats-new {
    margin-top: 4px;
  }
  & .dismiss {
    position: absolute;
    top: 6px;
    right: 8px;
    background: none;
    border: none;
    color: var(--text-secondary);
    cursor: pointer;
    font-size: 16px;
    line-height: 1;
    padding: 2px 6px;
    &:hover {
      color: var(--text-primary);
    }
  }
`

export function NewsBanner({ message, onDismiss }: { message: NewsMessage; onDismiss: () => void }) {
  const html = markdownToHTML(message.body_markdown, true)
  const link = soleLink(html)
  return (
    <NewsCard className={message.icon ? 'has-icon' : undefined}>
      <button className="dismiss" onClick={onDismiss} aria-label="Dismiss">
        ×
      </button>
      {message.icon && (
        <NewsLink href={link} icon>
          <img src={message.icon} alt="" />
        </NewsLink>
      )}
      <h4>
        <NewsLink href={link}>{message.title}</NewsLink>
      </h4>
      <div className="md-body" dangerouslySetInnerHTML={{ __html: html }} />
    </NewsCard>
  )
}

// fromFolder: this copy was loaded from a folder, which no store updates, so
// the new version comes from its GitHub release
export function UpdateNotice({
  version,
  fromFolder = false,
  onDismiss,
}: {
  version: string
  fromFolder?: boolean
  onDismiss: () => void
}) {
  const firefox = __STORE__ === 'firefox'
  const steps = firefox
    ? 'Open about:addons, click the gear icon at the top of the page and choose Check for Updates. ' +
      'If reveddit real-time then shows under Available Updates, press Install.'
    : 'Open chrome://extensions, turn on Developer mode (top right), and press Update.'
  const release = (
    <a href={releaseUrl(version)} target="_blank" rel="noopener noreferrer">
      {firefox ? `Install v${version}` : `Download v${version}`}
    </a>
  )
  return (
    <NewsCard>
      <button className="dismiss" onClick={onDismiss} aria-label="Dismiss">
        &times;
      </button>
      <h4>Update available: v{version}</h4>
      <div className="md-body">
        {fromFolder && firefox && (
          <>
            This copy is a temporary add-on, so it doesn't update itself, and Firefox removes it when it restarts.{' '}
            {release} from GitHub instead: Mozilla signed that file, and it updates itself.
          </>
        )}
        {fromFolder && !firefox && (
          <>
            This copy was loaded from a folder, so it doesn't update itself. {release} from GitHub, unzip it, and copy
            its files into that folder. Then press the extension's reload arrow in chrome://extensions.
          </>
        )}
        {!fromFolder && (
          <>
            Your browser hasn't installed it yet. {steps}{' '}
            <a href="https://www.reveddit.com/update-help" target="_blank" rel="noopener noreferrer">
              Still stuck?
            </a>
          </>
        )}
      </div>
    </NewsCard>
  )
}

// The personal archive's one-click invite (archive-*.ts), the same one the
// what's-new page has, until it's turned on or the invite dismissed, through
// later versions too (the user, 12-03). Not after it was turned off or cleared
// (resetAt), which is an answer too, nor in a private window, which keeps no
// copies.
const ARCHIVE_INVITE_DISMISSED = 'dismissed_archive_invite'
// The release that brought the archive. While its card would show, the invite
// is that card, so the popup doesn't say the same thing twice.
export const ARCHIVE_RELEASE = '0.0.6.0'

// Whether the invite shows: undefined until that's known, then null for no
export type InviteState = 'invite' | 'on' | null | undefined
export function useArchiveInvite() {
  const [state, setState] = useState<InviteState>(() => (inIncognitoContext() ? null : undefined))
  useEffect(() => {
    if (inIncognitoContext()) return
    Promise.all([getArchiveSettings(), browser.storage.local.get({ [ARCHIVE_INVITE_DISMISSED]: false })]).then(
      ([settings, stored]) =>
        setState(
          !settings.on && !settings.resetAt && !(stored as Record<string, unknown>)[ARCHIVE_INVITE_DISMISSED]
            ? 'invite'
            : null,
        ),
      () => setState(null),
    )
  }, [])
  return [state, setState] as const
}

// release: the archive's release, whose card this is (ARCHIVE_RELEASE). Its
// answer answers the release too: × dismisses both, and turning it on marks
// the release seen while the card stays to say it's on.
export function ArchiveInvite({
  state,
  setState,
  release,
  onRelease,
}: {
  state: InviteState
  setState: (state: InviteState) => void
  release?: string
  onRelease?: (answer: 'dismissed' | 'on') => void
}) {
  if (!state) return null
  const dismiss = () => {
    setState(null)
    browser.storage.local.set({ [ARCHIVE_INVITE_DISMISSED]: true }).catch(() => {})
    if (release) onRelease?.('dismissed')
  }
  const turnOn = () =>
    setArchiveSettings({ on: true }).then(() => {
      setState('on')
      if (release) onRelease?.('on')
    })
  return (
    <NewsCard className="archive-invite">
      <button className="dismiss" onClick={dismiss} aria-label="Dismiss">
        &times;
      </button>
      <h4>
        {/* The archive's own release (ARCHIVE_RELEASE) kept comments only, and its card says so */}
        {release
          ? `New in v${release}: keep a private copy of comments you read?`
          : 'Keep a private copy of posts and comments you read?'}
      </h4>
      <div className="md-body">
        {ARCHIVE_INVITE_TEXT}{' '}
        {state === 'on' ? <strong>It&apos;s on.</strong> : <ActionBtn onClick={turnOn}>Turn it on</ActionBtn>}
      </div>
    </NewsCard>
  )
}

// seen: the release they last looked at, if any (news.ts getSeenRelease)
export function ReleaseNotice({
  release,
  seen,
  onDismiss,
}: {
  release: LatestRelease
  seen?: string
  onDismiss: () => void
}) {
  return (
    <NewsCard>
      <button className="dismiss" onClick={onDismiss} aria-label="Dismiss">
        &times;
      </button>
      <h4>v{release.version} released</h4>
      <div className="md-body">
        {release.description}
        {/* The What's new page is reached from here alone: no tab opens on update */}
        {linksWhatsNew(release, seen) && (
          <div className="whats-new">
            <a href={whatsNewUrl(seen)} target="_blank" rel="noopener noreferrer">
              See what&apos;s new{seen ? ' since you last looked' : ''} →
            </a>
          </div>
        )}
      </div>
    </NewsCard>
  )
}

// While the person's own list comes from their profile pages (own-pages.ts),
// one quiet line says so and how often new posts and comments are picked up,
// with no warning and no badge, as the checks go on and there's nothing to do
// (decisions 5 and 7, 12-19). Its info icon says what the pace costs a
// removal right after posting, offers the faster choice, and says what that
// costs. The options page uses the same words (own-pages-pace.ts).
const PagesLine = styled.div`
  font-size: 11px;
  line-height: 1.4;
  color: var(--text-secondary);
  margin: -2px 0 8px;
`
const InfoButton = styled.button`
  background: none;
  border: none;
  padding: 0 2px;
  color: var(--text-secondary);
  cursor: pointer;
  font-size: 12px;
  line-height: 1;
  &:hover {
    color: var(--text-primary);
  }
`
const PagesInfo = styled.div`
  margin-top: 4px;
  & p {
    margin: 4px 0;
  }
  & label {
    display: flex;
    gap: 6px;
    align-items: center;
    color: var(--text-primary);
  }
`

// everyCheck: the person's choice of a refresh at every check, kept in this
// browser (own-pages-pace.ts EVERY_CHECK_KEY). tabFailing: the warning above
// says new ones of a kind aren't picked up, so the line doesn't say how often.
export function OwnPagesNotice({
  options,
  everyCheck,
  onEveryCheck,
  tabFailing = false,
}: {
  options: Record<string, unknown>
  everyCheck: boolean
  onEveryCheck: (on: boolean) => void
  tabFailing?: boolean
}) {
  const [open, setOpen] = useState(false)
  if (tabFailing) return <PagesLine>{OWN_PAGES_LINE}</PagesLine>
  const { now, cost } = ownPagesPaceText(options, everyCheck)
  return (
    <PagesLine>
      {OWN_PAGES_LINE} New ones are picked up {refreshWords(options, everyCheck)}.{' '}
      <InfoButton
        aria-label="How often new posts and comments are picked up"
        aria-expanded={open}
        title={now}
        onClick={() => setOpen(!open)}
      >
        ⓘ
      </InfoButton>
      {open && (
        <PagesInfo>
          <p>{now}</p>
          {cost && (
            <>
              <label>
                <input type="checkbox" checked={everyCheck} onChange={e => onEveryCheck(e.target.checked)} />
                Pick up new ones within a check or two
              </label>
              <p>{cost}</p>
            </>
          )}
        </PagesInfo>
      )}
    </PagesLine>
  )
}

// While the second account checks through the person's profile pages and
// their list has posts or comments older than its three pages a tab reach,
// a plain line, no warning, says older ones aren't checked, with a button
// that has them read further down in turns, and once on, one to stop that
// (decisions 4 and 6, the owner, 12-19). Kept in this browser
// (own-pages-pace.ts OLDER_TOO_KEY), as Options shows it too.
const LineButton = styled.button`
  background: none;
  border: none;
  padding: 0;
  margin-left: 4px;
  color: var(--link);
  text-decoration: underline;
  cursor: pointer;
  font-size: inherit;
  &:hover {
    color: var(--link-hover);
  }
`
export function OlderPagesNotice({ olderToo, onOlderToo }: { olderToo: boolean; onOlderToo: (on: boolean) => void }) {
  return (
    <PagesLine>
      {olderToo ? OLDER_LINE_ON : OLDER_LINE_OFF}
      <LineButton onClick={() => onOlderToo(!olderToo)}>
        {olderToo ? OLDER_TOO_OFF_BUTTON : OLDER_TOO_ON_BUTTON}
      </LineButton>
    </PagesLine>
  )
}

// The options page's second-account section (viewer.ts), where its sign-in starts
const openSecondAccount = () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('src/options.html#second-account') })
  window.close()
}
const openWww = () => chrome.tabs.create({ url: 'https://www.reddit.com/', active: true })

const Why = () => (
  <a href={LOGIN_WALL_INFO_URL} target="_blank" rel="noopener noreferrer">
    Why?
  </a>
)

// "December 23", with its year once that's over
const dayOf = (ms: number) => {
  const day = new Date(ms)
  const thisYear = day.getFullYear() === new Date().getFullYear()
  return day.toLocaleDateString('en-US', { month: 'long', day: 'numeric', ...(!thisYear && { year: 'numeric' }) })
}

type Action = [string, () => void]
type Warning = {
  title?: string
  // A function of whether a www.reddit.com tab is open, for a text that would ask for one
  text: ReactNode | ((wwwTabOpen: boolean) => ReactNode)
  button?: Action
  fallback?: Action
  // Its text says the rest is still checked
  restChecked?: true
  // A line under the buttons. hiddenSince: when the account was first found
  // hidden from others (ms), if known.
  note?: (hiddenSince?: number) => string
  // The warning once an open tab has had its checks
  lasting?: Warning
}
const OPEN_WWW: Action = ['Open www.reddit.com', openWww]
// The tab a warning asks for. In a private window, Chrome's and Edge's second copy
// would open it there, where no check can read through it, so it names a normal window
// and has no button (the user, 12-29). Firefox's one background finds a private tab too.
const aTab = (open = '') =>
  inIncognitoCopy() ? `www.reddit.com${open} in a normal window` : `a www.reddit.com tab${open}`
const CONNECT_SECOND: Action = ['Connect a second account', openSecondAccount]

// The failed checks in a row a www.reddit.com tab gets to clear the public
// view's warning (WWW_TAB_FAILURES_KEY), a few minutes at the default of a
// check a minute. Until then, the second account is only the other choice.
const CHECKS_FOR_A_TAB = 3

// A warning that offers a second account, while Reddit is signed in to the second account
const SIGNED_IN_AS_VIEWER: Warning = {
  text: (
    <>
      ⚠ You&apos;re signed in to Reddit with your second account, which can&apos;t check its own posts and comments. To
      keep checking them, connect a different account. <Why />
    </>
  ),
  button: ['Connect a different account', openSecondAccount],
}

// One tab of the profile came back unreadable while the other was read
// (getPublicProfileItems' unreadableKind): that kind's removals go unchecked,
// the other's are still checked. The steps are profile_pagination_unavailable's.
const tabUnreadable = (what: string, other: string): Warning => ({
  text: tabOpen =>
    `⚠ Reddit is sending the ${what} on your profile in a form this version can't read, so removals of your ${what} ` +
    `can't be checked right now. Your ${other} are still checked. ` +
    (tabOpen
      ? 'If it keeps up with your www.reddit.com tab open, connect a second Reddit account.'
      : `Opening ${aTab()} sometimes gets past this. If it keeps up, connect a second Reddit account.`),
  button: OPEN_WWW,
  fallback: CONNECT_SECOND,
  restChecked: true,
})

// One tab of the person's own profile, read with their login while Reddit
// isn't answering the usual way (own-pages.ts), keeps failing while the other
// is read: that kind's new ones aren't picked up, and the rest are still
// checked (the owner, 12-19). Nothing to open or connect helps with this.
const ownTabFailing = (what: string, other: string): Warning => ({
  text:
    `⚠ The extension can't read the ${what} on your Reddit profile page right now, so new ${what} aren't being ` +
    `picked up. Your ${other}, and ${what} already picked up, are still checked. ` +
    'If it keeps up, use “report a problem” below.',
  restChecked: true,
})

const WARNINGS: Record<string, Warning> = {
  rate_limited: { text: '⚠ Reddit is rate-limiting requests. Monitoring will resume automatically.' },
  reddit_blocked: {
    text: tabOpen =>
      "⚠ Reddit blocked the extension's last request. The extension keeps retrying" +
      (tabOpen ? '.' : `, and opening ${aTab()} usually clears this.`),
  },
  checks_failing: {
    text: "⚠ Your posts and comments aren't being checked right now. Reddit or your connection may be down. The extension keeps trying.",
  },
  // Others see a profile with nothing on it. Moderators may have removed all
  // that was there, or it may all be what Reddit leaves off a profile it shows
  // someone signed out, which only reading each item would tell, so this claims
  // no more. Without a profile, it's HIDDEN_ACCOUNT.
  profile_publicly_empty: {
    text:
      '⚠ Your profile appears empty to logged-out users. That can mean a shadowban, or that everything on it was ' +
      'removed, or is NSFW, quarantined or in private subreddits. Removal alerts are paused. You can appeal a shadowban ' +
      'at reddit.com/appeals.',
  },
  login_required: {
    text: (
      <>
        ⚠ Reddit now asks for a login before it shows profiles. To keep checking your posts and comments, connect a
        second Reddit account. <Why />
      </>
    ),
    button: CONNECT_SECOND,
  },
  // In place of the warning it was connected for, until a check gets through
  second_account_new: {
    text: "⚠ Your second account is connected, but it hasn't checked your posts and comments yet. The extension keeps trying.",
  },
  viewer_signed_out: {
    text: "⚠ Your second Reddit account was signed out, so your posts and comments aren't being checked. Connect it again to pick up where it left off.",
    button: ['Connect it again', openSecondAccount],
  },
  viewer_unavailable: {
    text: "⚠ Reddit isn't answering checks through your second account right now. They keep retrying. If this keeps up, connect the account again, or use “report a problem” below.",
    button: ['Second account settings', openSecondAccount],
  },
  // As absent_verify_unavailable, for the second account
  viewer_verify_unavailable: {
    text:
      "⚠ Reddit isn't letting your second account confirm whether missing content was removed, so some removals can't " +
      'be detected. If it keeps up, connect the account again, or use “report a problem” below.',
    button: ['Second account settings', openSecondAccount],
  },
  // As profile_pagination_unavailable, for the second account's reads of the
  // person's profile pages while Reddit refuses it the usual way (decision 2,
  // the owner, 12-19): connecting it again is what there is to do
  viewer_pagination_unavailable: {
    text: "⚠ Reddit isn't letting your second account read the older pages of your profile, so removals of your older posts and comments can't be checked right now. If it keeps up, connect the second account again.",
    button: ['Connect it again', openSecondAccount],
  },
  // Reddit refused the profile's pages or they didn't come, which a
  // www.reddit.com tab's reads often get past
  public_view_unavailable: {
    text: tabOpen =>
      "⚠ Removal monitoring is paused because Reddit's public view isn't loading. " +
      (tabOpen
        ? 'Keeping your www.reddit.com tab open usually restores it within a few checks.'
        : `Opening ${aTab()} usually restores it. If it keeps up, connect a second Reddit account.`),
    button: OPEN_WWW,
    fallback: CONNECT_SECOND,
    lasting: {
      text:
        "⚠ Removal monitoring is paused because Reddit's public view isn't loading, even with your www.reddit.com tab open. " +
        'To keep checking your posts and comments, connect a second Reddit account.',
      button: CONNECT_SECOND,
    },
  },
  // Reddit sent a page in place of the profile that couldn't be read: a
  // layout this version doesn't know (2026-11-17, picked by the cookies, which
  // a tab's reads carry too), a challenge only the background gets, or a login
  // wall that neither redirects nor matches the news feed's markers
  // (login-wall-config.ts). A tab helps with some of these, so the steps are
  // public_view_unavailable's, in words that say what reddit sent.
  public_view_unreadable: {
    text: tabOpen =>
      "⚠ Removal monitoring is paused: Reddit is sending pages this version can't read in place of your profile. " +
      (tabOpen
        ? 'Keeping your www.reddit.com tab open sometimes gets past this within a few checks.'
        : `Opening ${aTab()} sometimes gets past this. If it keeps up, connect a second Reddit account.`),
    button: OPEN_WWW,
    fallback: CONNECT_SECOND,
    lasting: {
      text:
        "⚠ Removal monitoring is paused: Reddit is sending pages this version can't read in place of your profile, " +
        'even through your www.reddit.com tab. To keep checking your posts and comments, connect a second Reddit ' +
        'account. If it keeps up, use “report a problem” below.',
      button: CONNECT_SECOND,
    },
  },
  profile_posts_unreadable: tabUnreadable('posts', 'comments'),
  profile_comments_unreadable: tabUnreadable('comments', 'posts'),
  own_posts_tab_failing: ownTabFailing('posts', 'comments'),
  own_comments_tab_failing: ownTabFailing('comments', 'posts'),
  // While Reddit refuses the own pages that older ones wait for (lookup-status.ts
  // OWN_ITEM_PAGES_FAILING, the owner, 12-28)
  own_item_pages_failing: {
    text:
      "⚠ Reddit isn't showing the extension some of your older posts and comments right now, so if one is removed, " +
      'you may be told late. The rest is still checked. If it keeps up, use “report a problem” below.',
    restChecked: true,
  },
  absent_verify_unavailable: {
    text: tabOpen =>
      "⚠ Reddit isn't letting the extension confirm whether missing content was removed, so some removals can't be detected. " +
      (tabOpen ? '' : `Keeping ${aTab(' open')} usually restores this. `) +
      'If it keeps up, use “report a problem” below.',
    button: OPEN_WWW,
  },
  // A second account reads the profile's JSON listing, not the older pages
  // reddit refused here, which it refused through the tab too (2026-11-11)
  profile_pagination_unavailable: {
    text: tabOpen =>
      "⚠ Reddit isn't letting the extension read the older pages of your public profile, so removals of your older posts and comments can't be checked right now. " +
      (tabOpen
        ? 'If it keeps up with your www.reddit.com tab open, connect a second Reddit account.'
        : `Opening ${aTab()} sometimes restores this. If it keeps up, connect a second Reddit account.`),
    button: OPEN_WWW,
    fallback: CONNECT_SECOND,
  },
}
// Others see no profile (lookup-status.ts). Its words and buttons are the
// owner's pick (12-25), and reveddit.com's box on the person's own page says the
// same.
const HIDDEN_ACCOUNT: Warning = {
  title: 'Only you can see your account',
  text:
    'Reddit hides your profile, posts and comments from everyone else, most likely with a shadowban. ' +
    "Reddit doesn't tell people about those.",
  button: ['Appeal to Reddit', () => chrome.tabs.create({ url: 'https://www.reddit.com/appeals', active: true })],
  fallback: ['What does this mean?', () => chrome.tabs.create({ url: SHADOWBAN_INFO_URL, active: true })],
  note: since => `${since ? `Noticed on ${dayOf(since)}. ` : ''}Removal alerts are paused until it ends.`,
}
// The same, where Reddit didn't say whether it suspended the account
const UNSURE_ACCOUNT: Warning = {
  ...HIDDEN_ACCOUNT,
  text:
    "Others can't see your profile. Unless Reddit told you that it suspended your account, that's most likely a " +
    "shadowban. Reddit doesn't tell people about those.",
}
// The same, where Reddit suspended the account (the owner, 12-27)
const SUSPENDED_ACCOUNT: Warning = {
  ...HIDDEN_ACCOUNT,
  title: 'Reddit suspended your account',
  text:
    "Others can't see your profile while it's suspended, and your posts and comments may be hidden too. " +
    'Reddit sends a message that says why.',
  fallback: undefined,
}
const WarningTitle = styled.strong`
  display: block;
  margin-bottom: 2px;
  font-size: 1.12em;
`
const WarningNote = styled.div`
  margin: 6px 2px 8px;
  font-size: 0.85em;
  line-height: 1.45;
  color: var(--text-secondary);
`
// A warning with its buttons, as far from what's below as the cards are from each other
const Notice = styled.div`
  margin-bottom: ${tokens.space.md};
`

// Every warning the popup can show, for a test of their words
export const WARNING_STATUSES = Object.keys(WARNINGS)

export function ErrorNotice({
  errorStatus: stored,
  checksStopped = false,
  viewerName,
  currentUser,
  wwwTabOpen,
  wwwTabFailures,
  isHidden = false,
  isSuspended = false,
  isUnsure = false,
  hiddenSince,
  reconnectSuccess,
  reconnecting,
  onReconnect,
}: {
  errorStatus: string
  // Nothing is checked (lookup-status.ts haveChecksStopped)
  checksStopped?: boolean
  viewerName: string
  currentUser: string | null | undefined
  // A www.reddit.com tab that can carry the extension's reads is open
  wwwTabOpen: boolean
  // The public view's lookups in a row that failed with a tab open (lookup-status.ts)
  wwwTabFailures: number
  // Others see no profile at all, whether that's because Reddit suspended the
  // account, or may be, as Reddit didn't say, and since when (ms), if known
  isHidden?: boolean
  isSuspended?: boolean
  isUnsure?: boolean
  hiddenSince?: number
  reconnectSuccess: boolean | null
  reconnecting: boolean
  onReconnect: () => void
}) {
  if (reconnectSuccess)
    return (
      <Notice>
        <MessageBanner variant="success">✓ Connected!</MessageBanner>
      </Notice>
    )
  // Nor is the rest checked then, which its own warning says only after five failed checks in a row
  const errorStatus = checksStopped && WARNINGS[stored]?.restChecked ? 'checks_failing' : stored
  const offersSecondAccount = (w?: Warning) => !!w && [w.button, w.fallback, w.lasting?.button].includes(CONNECT_SECOND)
  const asViewer = offersSecondAccount(WARNINGS[errorStatus]) && isSignedInViewer(viewerName, currentUser || '')
  const warning = asViewer
    ? SIGNED_IN_AS_VIEWER
    : isHidden && errorStatus === 'profile_publicly_empty'
      ? isSuspended
        ? SUSPENDED_ACCOUNT
        : isUnsure
          ? UNSURE_ACCOUNT
          : HIDDEN_ACCOUNT
      : WARNINGS[errorStatus]
  if (!warning) {
    return (
      <Notice>
        <MessageBanner variant="warning">
          {reconnectSuccess === false
            ? "⚠ Reddit still isn't showing you as logged in."
            : errorStatus === 'logged_in_view_unavailable'
              ? "⚠ Reddit isn't accepting your login, so your posts and comments aren't being checked."
              : "⚠ You don't seem to be logged in to Reddit, so your posts and comments aren't being checked."}
          {isBesideNormalWindows() && ` ${LOG_IN_ELSEWHERE}`}
        </MessageBanner>
        {/* It would open in the private window, whose login no check goes by */}
        {!isBesideNormalWindows() && (
          <ActionBtn onClick={() => chrome.tabs.create({ url: 'https://www.reddit.com/login', active: true })}>
            Log in to Reddit
          </ActionBtn>
        )}
        {/* Chrome's and Edge's second copy checks nothing. Firefox's popup asks the one
            background, which has the normal windows' login. */}
        {!inIncognitoCopy() && (
          <SecondaryActionBtn onClick={onReconnect} disabled={reconnecting}>
            {reconnecting ? 'Checking...' : 'Check again'}
          </SecondaryActionBtn>
        )}
      </Notice>
    )
  }
  // Checks without a tab don't count, so opening one always gets its checks
  const lasting = wwwTabOpen && wwwTabFailures >= CHECKS_FOR_A_TAB
  const chosen = (lasting && warning.lasting) || warning
  // With a tab open, there's none to open
  const offered = (action?: Action) => ((wwwTabOpen || inIncognitoCopy()) && action === OPEN_WWW ? undefined : action)
  const button = offered(chosen.button)
  const fallback = offered(chosen.fallback)
  return (
    <Notice>
      <MessageBanner variant="warning">
        {chosen.title && <WarningTitle>{chosen.title}</WarningTitle>}
        {typeof chosen.text === 'function' ? chosen.text(wwwTabOpen) : chosen.text}
      </MessageBanner>
      {button && <ActionBtn onClick={button[1]}>{button[0]}</ActionBtn>}
      {fallback && <SecondaryActionBtn onClick={fallback[1]}>{fallback[0]}</SecondaryActionBtn>}
      {chosen.note && <WarningNote>{chosen.note(hiddenSince)}</WarningNote>}
    </Notice>
  )
}

// While a second account signs in nothing is checked, and no warning says so
// (monitoring.ts). In the words of checks_failing and of Options, whose section
// has the button that ends the sign-in.
export function SigningInNotice({ unsure = false }: { unsure?: boolean }) {
  return (
    <Notice>
      <MessageBanner variant="warning">
        ⚠ Your posts and comments aren&apos;t being checked right now.{' '}
        {unsure
          ? "Reddit hasn't said yet who's signed in. The extension keeps asking."
          : "Waiting for you to sign in on Reddit's page."}
      </MessageBanner>
      <ActionBtn onClick={openSecondAccount}>Second account settings</ActionBtn>
    </Notice>
  )
}
