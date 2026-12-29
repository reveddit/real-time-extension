import { useState, useEffect } from 'react'
import { BlueLink, Button, MessageBanner } from './ui/components'
import {
  VIEWER_KEY,
  VIEWER_CONNECT_KEY,
  VIEWER_CONNECT_RESULT_KEY,
  VIEWER_IDENTITY_KEY,
  ViewerConnectResult,
  isSignedInViewer,
  isViewerSignedOut,
  isBesideNormalWindows,
  hasOwnLogin,
} from './viewer'
import { LOGIN_WALL_INFO_URL } from './report'
import { Actions, Card, ConfirmDialog, Group, Note, sendMessageAny, runtimeAny } from './options-shared'

// The second Reddit account (viewer.ts): connect it, cancel a sign-in, or
// disconnect it. The popup's login-required warning links here
// (#second-account), and the sign-in tab comes back here when it's over.
const SIGN_IN_ENDED: Record<string, string> = {
  same_account: "That's your main account. Connect a different one.",
  not_signed_in: 'The sign-in ended before an account signed in. Your own login is back.',
  unconfirmed:
    "Reddit didn't say which account signed in, so the sign-in was undone. Your own login is back. Try again in a few minutes.",
  cancelled: 'Sign-in cancelled. Your own login is back.',
  timed_out: 'The sign-in took too long, so it ended. Your own login is back.',
  no_tab: "Couldn't open Reddit's login page.",
}
// Not said to someone who had no login of their own to put back
const LOGIN_BACK = ' Your own login is back.'
const SIGN_IN_RESULT_SHOWN_MS = 10 * 60 * 1000

// readThrough: no warning says the checks have stopped, or that its reads aren't
// answered (options.tsx viewerNotRead). again: the popup's warning advises
// connecting it again, which a working account can do without being
// disconnected, and lost, first.
export function SecondAccount({ readThrough, again }: { readThrough: boolean; again: boolean }) {
  const [viewer, setViewer] = useState<{ name: string; connectedAt: number } | null>(null)
  // Reddit signed the second account out (checkViewerIdentity found it so)
  const [viewerSignedOut, setViewerSignedOut] = useState(false)
  const [signedIn, setSignedIn] = useState('')
  const [connecting, setConnecting] = useState(false)
  // Reddit was asked who's signed in, and hasn't said (viewer.ts)
  const [unsure, setUnsure] = useState(false)
  const [result, setResult] = useState<ViewerConnectResult | null>(null)
  // Whether the words may speak of the person's own login
  const [ownLogin, setOwnLogin] = useState(false)
  const [busy, setBusy] = useState(false)
  // The button that opened the confirm dialog, while it's open
  const [confirmFrom, setConfirmFrom] = useState<HTMLElement | null>(null)

  useEffect(() => {
    const keys = [VIEWER_KEY, VIEWER_CONNECT_KEY, VIEWER_CONNECT_RESULT_KEY, VIEWER_IDENTITY_KEY, 'last_logged_in_user']
    const load = () => {
      chrome.storage.local.get(keys, res => {
        const v = res?.[VIEWER_KEY]
        setViewer(v && typeof v.name === 'string' ? { name: v.name, connectedAt: Number(v.connectedAt) || 0 } : null)
        setViewerSignedOut(isViewerSignedOut(v, res?.[VIEWER_IDENTITY_KEY]))
        setSignedIn(String(res?.last_logged_in_user || ''))
        setConnecting(!!res?.[VIEWER_CONNECT_KEY])
        setUnsure(!!res?.[VIEWER_CONNECT_KEY]?.unsure)
        const r = res?.[VIEWER_CONNECT_RESULT_KEY]
        setResult(r && Date.now() - Number(r.t) < SIGN_IN_RESULT_SHOWN_MS ? r : null)
        // The person's own cookies are back in the browser by the time there's a result
        void hasOwnLogin().then(setOwnLogin)
      })
    }
    const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && keys.some(key => key in changes)) load()
    }
    load()
    chrome.storage.onChanged.addListener(onStorageChanged)
    return () => chrome.storage.onChanged.removeListener(onStorageChanged)
  }, [])

  const askFirst = async (button: HTMLElement) => {
    setOwnLogin(await hasOwnLogin())
    setConfirmFrom(button)
  }
  const send = (action: string) => {
    setBusy(true)
    sendMessageAny({ action }, () => {
      void runtimeAny.lastError
      setBusy(false)
    })
  }

  return (
    <Group
      id="second-account"
      title="Second account"
      lead="When Reddit asks for a login before it shows profiles, the extension can check your posts and comments through a second Reddit account you connect, the way other people see them. That account is only used to read: the extension never posts, votes or joins anything with it, and its own posts and comments aren't checked."
    >
      <Card>
        {isBesideNormalWindows() ? (
          // Only the normal windows' copy of the extension signs in (viewer.ts)
          <Note>
            {viewer ? `Connected: u/${viewer.name}. ` : ''}To connect or change the second account, open these options
            in a normal window, not a private or incognito one.
          </Note>
        ) : connecting ? (
          <>
            <Note>
              {unsure
                ? `Reddit hasn't said yet who's signed in. The extension keeps asking${ownLogin ? ', then puts your own login back' : ''}.`
                : `Waiting for you to sign in on Reddit's page.${ownLogin ? ' Your other Reddit tabs are signed out until then.' : ''}`}
            </Note>
            <Actions>
              <Button variant="secondary" onClick={() => send('viewer-connect-cancel')} disabled={busy}>
                Cancel the sign-in
              </Button>
            </Actions>
          </>
        ) : viewer && !isSignedInViewer(viewer.name, signedIn) && !viewerSignedOut ? (
          <>
            <Note>
              Connected: u/{viewer.name}
              {viewer.connectedAt ? `, since ${new Date(viewer.connectedAt).toLocaleDateString()}` : ''}.
              {readThrough && ' Your posts and comments are checked through it.'}
            </Note>
            <Actions>
              {again && (
                <Button variant="primary" onClick={e => void askFirst(e.currentTarget)} disabled={busy}>
                  Connect it again
                </Button>
              )}
              <Button variant="secondary" onClick={() => send('viewer-disconnect')} disabled={busy}>
                Disconnect
              </Button>
            </Actions>
          </>
        ) : (
          <>
            <Note>
              {viewer && isSignedInViewer(viewer.name, signedIn) ? (
                <>
                  u/{viewer.name} is connected, but it&apos;s also the account you&apos;re signed in to Reddit with, so
                  it can&apos;t check its own posts and comments. Connect a different account to check them.
                </>
              ) : viewer ? (
                <>
                  u/{viewer.name} was signed out of Reddit, so your posts and comments aren&apos;t being checked.
                  Connect it again to pick up where it left off.
                </>
              ) : (
                <>
                  Use an account that isn&apos;t your main one, isn&apos;t a moderator where you post, and that you
                  haven&apos;t blocked. You&apos;ll sign in on Reddit&apos;s own page.
                </>
              )}
            </Note>
            <Actions>
              <Button variant="primary" onClick={e => void askFirst(e.currentTarget)} disabled={busy}>
                {!viewer
                  ? 'Connect a second account'
                  : isSignedInViewer(viewer.name, signedIn)
                    ? 'Connect a different account'
                    : 'Connect it again'}
              </Button>
              {viewer && (
                <Button variant="secondary" onClick={() => send('viewer-disconnect')} disabled={busy}>
                  Disconnect
                </Button>
              )}
              <BlueLink target="_blank" href={LOGIN_WALL_INFO_URL}>
                Why?
              </BlueLink>
            </Actions>
          </>
        )}
        {result?.ok && viewer && (
          <MessageBanner variant="success">✓ Connected{ownLogin && ', and your own login is back'}.</MessageBanner>
        )}
        {result && !result.ok && result.error && SIGN_IN_ENDED[result.error] && (
          <MessageBanner variant="warning">
            {ownLogin ? SIGN_IN_ENDED[result.error] : SIGN_IN_ENDED[result.error].replace(LOGIN_BACK, '')}
          </MessageBanner>
        )}
      </Card>
      <ConfirmDialog
        anchor={confirmFrom}
        title="Connect a second account"
        text={
          ownLogin
            ? "You'll be briefly signed out of Reddit while you sign in to the second account. But you'll be signed back in automatically when you finish."
            : "You'll sign in to it on Reddit's own page. When you finish, you'll be signed out of Reddit again, as you are now."
        }
        cancelLabel="Cancel"
        confirmLabel="Continue"
        onConfirm={() => {
          setConfirmFrom(null)
          send('viewer-connect-start')
        }}
        onCancel={() => setConfirmFrom(null)}
      />
    </Group>
  )
}
