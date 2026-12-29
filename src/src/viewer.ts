// The second Reddit account ("viewer") that checks the user's posts and
// comments the way other people see them, for when reddit stops showing
// profiles to logged-out visitors (login-wall-config.ts).
//
// Connecting: the user signs in to it on reddit's own login page, so passwords,
// two-factor codes and Google or Apple sign-in all stay with reddit. Before
// that, the user's own reddit cookies are saved and taken out of the browser
// (locally: reddit's log-out would end that session). Once the second account
// is signed in, its cookies are saved for the extension, taken out of the
// browser in turn, and the user's own cookies go back. Monitoring, the bridge
// and the stored-cookie helpers stand still meanwhile (isViewerConnecting), so
// nothing mistakes the second account for the user.
//
// Using it: its cookies never go back into the browser's cookie store. They
// ride only on the extension's own GET requests that carry a secret marker
// (rv_viewer=<token>, a new token each time it connects), through a header
// rule: declarativeNetRequest on Chrome and Edge (installViewerHeaderRule),
// webRequest on Firefox (header-rules.ts). Those requests omit the browser's
// cookies, so reddit's answers can't write into the user's cookie store, and
// the rule matches no other request, so pages can't borrow the login. It only
// reads: the rule matches GETs only.
//
// No username or cookie value goes into the diagnostic log from here.
import browser from 'webextension-polyfill'
import { isOtherIdentity } from './common'
import { dlogSummary } from './diaglog'
import {
    fetchLoggedIn,
    isBlockPage,
    isBlockPageByWords,
    LOGGED_IN_CACHE_MODES,
    requestKind,
    UNCACHED_MODES,
    withDeadline,
} from './logged-in-fetch'
import { getRemoteLoginCookies } from './news'
import { readLocal, isFresh, forgetCapabilityRest } from './request-gates'
import { OWN_ITEMS_CHECK_KEY, updateBadgeUnseenCount } from './storage'
import { Reader, walkProfilePages } from './parse_html/profile-cards'

export const VIEWER_KEY = 'viewer_account'
export const VIEWER_CONNECT_KEY = 'viewer_connect'
export const VIEWER_CONNECT_RESULT_KEY = 'viewer_connect_result'
export const VIEWER_LOGIN_URL = 'https://www.reddit.com/login/'
// A sign-in left open longer than this ends, and the user's own login goes back
export const VIEWER_CONNECT_TIMEOUT_MS = 15 * 60 * 1000
// The alarm that ends it on time (background.ts), rather than at the next
// monitoring tick, which can come much later
export const VIEWER_CONNECT_ALARM = 'viewer-connect-timeout'
// How long after reddit sets its login cookie the sign-in counts as done, so
// the cookies reddit sets right after it (token_v2) are saved too
export const VIEWER_SETTLE_MS = 3000
export const VIEWER_RULE_ID = 9005
const MARKER_NAME = 'rv_viewer'

export interface StoredCookie {
    name: string
    value: string
    domain: string
    path: string
    secure: boolean
    httpOnly: boolean
    hostOnly: boolean
    sameSite?: string
    expirationDate?: number
    storeId?: string
}
export interface ViewerAccount {
    name: string
    token: string
    cookies: StoredCookie[]
    connectedAt: number
}
interface ViewerConnect {
    started: number
    mainUser: string
    main: StoredCookie[]
    tabId?: number
    // Someone signed in, and reddit didn't say who when last asked, at askedAt,
    // nor at any ask since unsureSince
    unsure?: boolean
    unsureSince?: number
    askedAt?: number
}
export interface ViewerConnectResult {
    ok: boolean
    // why it didn't connect: 'same_account', 'not_signed_in', 'unconfirmed'
    // (reddit didn't say who signed in), 'cancelled', 'timed_out', 'no_tab'
    error?: string
    t: number
}

export const toStoredCookie = (c: any): StoredCookie => ({
    name: String(c.name),
    value: String(c.value),
    domain: String(c.domain),
    path: String(c.path || '/'),
    secure: !!c.secure,
    httpOnly: !!c.httpOnly,
    hostOnly: !!c.hostOnly,
    ...(c.sameSite && { sameSite: String(c.sameSite) }),
    ...(!c.session && Number(c.expirationDate) > 0 && { expirationDate: Number(c.expirationDate) }),
    ...(c.storeId && { storeId: String(c.storeId) }),
})

const cookieUrl = (c: StoredCookie) => `https://${c.domain.replace(/^\./, '')}${c.path || '/'}`

// What cookies.set needs to put a saved cookie back as it was: a host-only
// cookie gets no domain (one would make it a domain cookie), a session cookie
// no expiry, and an unspecified SameSite stays unspecified.
export const settableCookie = (c: StoredCookie) => ({
    url: cookieUrl(c),
    name: c.name,
    value: c.value,
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    ...(!c.hostOnly && { domain: c.domain }),
    ...(c.sameSite && c.sameSite !== 'unspecified' && { sameSite: c.sameSite }),
    ...(c.expirationDate && { expirationDate: c.expirationDate }),
    ...(c.storeId && { storeId: c.storeId }),
})

// A saved cookie at or past its expiry (a session cookie has none)
export const isExpired = (c: StoredCookie, nowSec = Date.now() / 1000): boolean =>
    !!c.expirationDate && c.expirationDate <= nowSec

// A saved cookie that a request to any www.reddit.com page carries: one for
// that host or reddit.com, on path /
export const sendsToWww = (c: StoredCookie): boolean => {
    const host = c.domain.replace(/^\./, '').toLowerCase()
    const forWww = c.hostOnly ? host === 'www.reddit.com' : host === 'reddit.com' || host === 'www.reddit.com'
    return forWww && (c.path || '/') === '/'
}

// The Cookie header a www.reddit.com request would carry from saved cookies
// (the second account's, or the logged-out reads' in public-cookies.ts):
// those it sends, unexpired
export const wwwCookieHeader = (cookies: StoredCookie[], nowSec = Date.now() / 1000): string =>
    cookies
        .filter(c => sendsToWww(c) && !isExpired(c, nowSec))
        .map(c => `${c.name}=${c.value}`)
        .join('; ')

// Firefox: the Cookie header a marked request gets, made when it's sent so a
// cookie that has expired since stays off. None unless the marker carries the
// account's current token.
export const viewerCookieHeaderFor = (
    url: string,
    viewer: Pick<ViewerAccount, 'token' | 'cookies'> | null,
    nowSec = Date.now() / 1000,
): string => (viewer && isViewerRequestUrl(url, viewer.token) ? wwwCookieHeader(viewer.cookies, nowSec) : '')

// A marker: a query parameter carrying a secret token, which a header rule
// (declarativeNetRequest on Chrome and Edge, webRequest on Firefox) looks for
// to put saved cookies on the extension's own requests and on no others
export const markedUrl = (name: string, url: string, token: string): string =>
    `${url}${url.includes('?') ? '&' : '?'}${name}=${token}`
// The token is hex, so it needs no escaping. RE2 syntax, for Chrome's rules too.
export const markerPattern = (name: string, token: string): string =>
    `^https://www\\.reddit\\.com/[^#]*[?&]${name}=${token}(&|$)`
export const isMarkerToken = (token: unknown): token is string =>
    typeof token === 'string' && /^[0-9a-f]{32}$/.test(token)
export const isMarkedUrl = (name: string, url: string, token: string): boolean =>
    isMarkerToken(token) && new RegExp(markerPattern(name, token)).test(url)
export const newMarkerToken = (): string =>
    Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')

export const viewerUrl = (url: string, token: string): string => markedUrl(MARKER_NAME, url, token)
export const isViewerRequestUrl = (url: string, token: string): boolean => isMarkedUrl(MARKER_NAME, url, token)

// Whether the second account is also the one signed in to Reddit in the
// browser. It can't check its own items then: its view of them is the
// author's, where removals look live.
export const isSignedInViewer = (viewerName: string, signedIn: string): boolean =>
    !!viewerName && !!signedIn && viewerName.toLowerCase() === signedIn.toLowerCase()

export const getViewer = async (): Promise<ViewerAccount | null> => {
    const viewer: any = await readLocal(VIEWER_KEY, null)
    return viewer && typeof viewer.name === 'string' && isMarkerToken(viewer.token) && Array.isArray(viewer.cookies)
        ? viewer
        : null
}

const readConnect = async (): Promise<ViewerConnect | null> => {
    const pending: any = await readLocal(VIEWER_CONNECT_KEY, null)
    return pending && Number(pending.started) > 0 && Array.isArray(pending.main) ? pending : null
}

// Whether a sign-in is under way. The user's own cookies are out of the
// browser meanwhile, so nothing may read or write reddit cookies, or act as
// whoever the browser is logged in as.
export const isViewerConnecting = async (): Promise<boolean> => !!(await readConnect())

// Whether one has been signing in since then, over by now or not. The browser held
// its login meanwhile, so what Reddit said of who's signed in may be of that one.
// One dated ahead, by a clock since put right, was before.
export const hasViewerConnectedSince = async (since: number): Promise<boolean> => {
    if (await isViewerConnecting()) return true
    const ended = Number((await readLocal<any>(VIEWER_CONNECT_RESULT_KEY, null))?.t)
    return ended >= since && ended <= Date.now()
}

// Chrome and Edge run a second copy of the extension for incognito windows
// (incognito: 'split'), with its own cookies and tabs but the same storage. A
// sign-in sets aside and puts back the normal windows' cookies and watches a
// normal window's tab, so only the normal copy starts, finishes or ends one:
// the incognito copy would clear and restore the wrong cookies, or end a
// sign-in whose tab it can't see. The options page says so there.
export const inIncognitoContext = (): boolean => {
    try {
        return !!(globalThis as any).chrome?.extension?.inIncognitoContext
    } catch {
        return false
    }
}
// Whether this is that second copy. Firefox has none: its popup over a private window
// asks the one background, which has the normal windows' login.
export const inIncognitoCopy = (): boolean => inIncognitoContext() && __BUILT_FOR__ !== 'firefox'

// Whether this browser has private windows only: a Firefox set to never remember
// history. Its one background is private with them, so it checks by their login. A
// page there can reach that background. From a private window beside normal ones,
// Firefox answers null, as Chrome does everywhere: it has no background page.
export const isAllPrivate = (): boolean => {
    if (!inIncognitoContext()) return false
    try {
        return !!(globalThis as any).chrome.extension.getBackgroundPage?.()
    } catch {
        return false
    }
}
// Whether this is a private window beside normal ones, whose login checks go by
export const isBesideNormalWindows = (): boolean => inIncognitoContext() && !isAllPrivate()
// Whether a tab holds the login checks go by. In Firefox another container's doesn't,
// nor a private window's, unless the background is private too (isAllPrivate).
export const hasMainLogin = (tab?: chrome.tabs.Tab): boolean =>
    !isOtherIdentity(tab) || (!!tab?.incognito && inIncognitoContext())

// Checks go by the normal windows' login only, in Firefox too, so a private window's
// popup and History name those, in the options page's words (the user, 12-29)
export const LOG_IN_ELSEWHERE = 'Log in to Reddit in a normal window, not a private or incognito one.'

// What the popup and History say to someone no account is known for here, in place
// of a warning: nothing of theirs is checked, so nothing has stopped (the user,
// 12-29). It names whatever else needs a login, as the icon's ! stands for those
// (storage.ts marksIcon). Where every window is private nobody is watched, as that
// needs copies (archive-watch.ts).
export const loginAddsText = (): string =>
    'Want to know when your own posts and comments are removed, or ones you follow' +
    (isAllPrivate() ? '? ' : ', or ones by people you watch? ') +
    (isBesideNormalWindows() ? LOG_IN_ELSEWHERE : 'Log in to Reddit in this browser.')

// The browser's reddit cookies, or another cookie store's (storeId: a Firefox
// private window's or container's, tab-login.ts)
export const redditCookies = async (storeId?: string): Promise<any[]> => {
    try {
        return ((await browser.cookies.getAll({ domain: 'reddit.com', ...(storeId && { storeId }) })) as any[]) || []
    } catch {
        return []
    }
}
// Whether the browser holds a reddit login, by the login cookie names
// (getRemoteLoginCookies: the news feed's, in case reddit renames its session
// cookie), or another cookie store does. A sign-in that ends, grace mode and
// the bridge ask.
export const hasRedditLoginCookie = async (storeId?: string): Promise<boolean> => {
    try {
        for (const name of await getRemoteLoginCookies()) {
            if (await browser.cookies.get({ url: 'https://www.reddit.com/', name, ...(storeId && { storeId }) })) {
                return true
            }
        }
    } catch {
        // unreadable: no login known
    }
    return false
}
// Whether the person has a Reddit login of their own in this browser, which a
// sign-in under way has set aside
export const hasOwnLogin = async (): Promise<boolean> => {
    const pending = await readConnect()
    if (!pending) return hasRedditLoginCookie()
    const names = await getRemoteLoginCookies()
    return pending.main.some(c => names.includes(c.name))
}
const clearRedditCookies = async () => {
    for (const c of await redditCookies()) {
        const stored = toStoredCookie(c)
        await browser.cookies
            .remove({ url: cookieUrl(stored), name: stored.name, ...(stored.storeId && { storeId: stored.storeId }) })
            .catch(() => null)
    }
}
export const restoreCookies = async (cookies: StoredCookie[]) => {
    for (const c of cookies) {
        await browser.cookies.set(settableCookie(c) as any).catch(() => null)
    }
}

// Ends the sign-in and says how, in one write, so a check always finds it under
// way or over (hasViewerConnectedSince). It ends where that write fails too.
const setResult = async (result: Omit<ViewerConnectResult, 't'>) => {
    try {
        await browser.storage.local.set({
            [VIEWER_CONNECT_KEY]: null,
            [VIEWER_CONNECT_RESULT_KEY]: { ...result, t: Date.now() },
        })
    } finally {
        heldLogin = null
        await browser.storage.local.remove(VIEWER_CONNECT_KEY)
    }
}

// Where the sign-in tab goes when it's over: the options page's account section
const VIEWER_OPTIONS_PATH = 'src/options.html#second-account'
const leaveLoginTab = async (tabId: number | undefined) => {
    if (tabId == null) {
        return
    }
    try {
        await browser.tabs.update(tabId, { url: browser.runtime.getURL(VIEWER_OPTIONS_PATH) })
    } catch {
        // the tab is gone
    }
}

// The login a sign-in sets aside where every window is private (isAllPrivate). It's
// kept here only, as a private window's login is never saved (reddit-cookies.ts).
// Firefox's background runs until Firefox closes, and that login goes then anyway.
let heldLogin: { started: number; main: StoredCookie[] } | null = null
// What to put back once a sign-in is over: unknown where Firefox closed meanwhile, or
// the extension started anew
const loginSetAside = (pending: ViewerConnect): StoredCookie[] | undefined => {
    if (!inIncognitoContext()) return pending.main
    return heldLogin?.started === pending.started ? heldLogin.main : undefined
}

export const startViewerConnect = async (mainUser: string): Promise<{ ok: boolean; error?: string }> => {
    if (inIncognitoCopy()) {
        return { ok: false, error: 'incognito' }
    }
    if (await readConnect()) {
        return { ok: false, error: 'already_connecting' }
    }
    const main = (await redditCookies()).map(toStoredCookie)
    // Saved before anything leaves the browser, so a worker that stops halfway
    // can put the user's login back (recoverViewerConnect). Of a private window's,
    // only that there was one (hasOwnLogin).
    const started = Date.now()
    heldLogin = inIncognitoContext() ? { started, main } : null
    const saved = heldLogin ? main.map(c => ({ ...c, value: '' })) : main
    await browser.storage.local.set({ [VIEWER_CONNECT_KEY]: { started, mainUser, main: saved } })
    await browser.storage.local.remove(VIEWER_CONNECT_RESULT_KEY)
    try {
        // A little past the timeout, so recoverViewerConnect finds it over
        void Promise.resolve(
            (globalThis as any).chrome?.alarms?.create(VIEWER_CONNECT_ALARM, {
                delayInMinutes: VIEWER_CONNECT_TIMEOUT_MS / 60000 + 0.5,
            }),
        ).catch(() => {})
    } catch {
        /* no alarms here */
    }
    await clearRedditCookies()
    dlogSummary(
        'ui',
        `[reveddit] second account: sign-in started; ${main.length} reddit cookies of the main login set aside`,
    )
    try {
        const tab = await browser.tabs.create({ url: VIEWER_LOGIN_URL, active: true })
        // In turn with a cancel or a finish, and only onto this sign-in: one
        // that ended as the tab opened stays over, and its tab leaves the
        // login page like any ended sign-in's
        await inTurn(async () => {
            const pending = await readConnect()
            if (pending?.started === started) {
                await browser.storage.local.set({ [VIEWER_CONNECT_KEY]: { ...pending, tabId: tab.id } })
            } else {
                await leaveLoginTab(tab.id)
            }
        })
    } catch {
        await cancelViewerConnect('no_tab')
        return { ok: false, error: 'no_tab' }
    }
    return { ok: true }
}

// One step of a sign-in at a time: a finish or a cancel that comes while
// another is under way waits for it, then looks again, since that one may have
// ended the sign-in. So a cancel never lands in the middle of a finish saving
// the second account's cookies, and a finish never drops a cancel.
let step: Promise<void> = Promise.resolve()
const inTurn = (run: () => Promise<void>): Promise<void> => {
    const next = step.then(run, run)
    step = next.catch(() => {})
    return next
}

// Puts the user's own login back and records why the sign-in ended (detail:
// more of it, for the log)
export const cancelViewerConnect = (why: string): Promise<void> => inTurn(() => endConnect(why))
const endConnect = async (why: string, detail = '') => {
    const pending = inIncognitoCopy() ? null : await readConnect()
    if (!pending) {
        return
    }
    const main = loginSetAside(pending)
    // With nothing to put back, a login made since stays
    if (main) {
        await clearRedditCookies()
        await restoreCookies(main)
    }
    await setResult({ ok: false, error: why })
    const told = detail ? `${why}: ${detail}` : why
    dlogSummary(
        'ui',
        `[reveddit] second account: sign-in ended without connecting (${told})` +
            (main ? '; the main login is back' : ''),
    )
    await leaveLoginTab(pending.tabId)
}

// Ends a sign-in: whoever the browser is logged in as now (whoAmI, the
// background's login detection) becomes the second account, unless that's the
// user's own account or nobody. orCancel ends it either way; without it, a
// sign-in nobody completed yet keeps waiting. Finishes without orCancel that
// come while one waits its turn or runs are that same finish.
let finishing: Promise<void> | null = null
// How long a finish waits for reddit to say who's signed in, so a stalled
// answer can't hold up the steps behind it (a cancel, the tab closing). No
// answer in time, or no clean one (whoAmI rejects) and none from a page
// either, is unsure, with why: nobody yet for now, but a sign-in it ends says
// reddit didn't confirm, not that nobody signed in.
export const VIEWER_WHO_AM_I_TIMEOUT_MS = 20 * 1000
interface WhoSignedIn {
    name: string | null
    unsure: string
}
const askWhoAmI = (whoAmI: () => Promise<string | null>, mainUser: string): Promise<WhoSignedIn> =>
    withDeadline(VIEWER_WHO_AM_I_TIMEOUT_MS, signal =>
        Promise.race([
            whoAmI()
                .catch(() => nameOnPage(mainUser, signal))
                .then(
                    name => ({ name, unsure: '' }),
                    err => ({ name: null, unsure: String(err?.message || err) }),
                ),
            new Promise<WhoSignedIn>(resolve =>
                signal.addEventListener('abort', () => resolve({ name: null, unsure: 'no answer in time' })),
            ),
        ]),
    )

// While reddit refuses the login check, a page says who signed in: the main
// account's comments, read with the login the browser holds, as the person's
// own pages are (own-pages.ts). The cookies saved go by the name, so it counts
// only on that page, read signed in, where reddit's own frame names the reader
// (parse_html/profile-cards.ts). One page for each time a sign-in asks, none
// within 10 seconds of the last, and none once the wait is over (signal), as
// its cookies could land on the main login, back by then.
const PAGE_EVERY_MS = 10 * 1000
const REDDIT_NAME = /^[A-Za-z0-9_-]{3,20}$/
let pageAskedAt = -Infinity
const nameOnPage = async (mainUser: string, signal: AbortSignal): Promise<string> => {
    if (!mainUser) throw new Error('no main account to read a page of')
    const now = Date.now()
    if (isFresh(pageAskedAt, PAGE_EVERY_MS, now)) {
        await new Promise(resolve => setTimeout(resolve, pageAskedAt + PAGE_EVERY_MS - now))
    }
    signal.throwIfAborted()
    pageAskedAt = Date.now()
    const fetchHtml = async (url: string) => {
        const { response, blockPage } = await fetchLoggedIn(url, {
            signal,
            modes: UNCACHED_MODES,
            isBlock: isBlockPageByWords,
        })
        if (blockPage || !response.ok) throw new Error(`www.reddit.com request failed: ${response.status}`)
        return response.text()
    }
    const walk = await walkProfilePages(fetchHtml, mainUser, 'comments', () => false, 1)
    // Without the page's description, whose title can name someone
    if (walk.error) throw new Error(walk.error.split(': bytes=')[0])
    if (!walk.signedIn || !REDDIT_NAME.test(walk.readerName || '')) throw new Error('its page names no one')
    return walk.readerName!
}

// The browser's reddit cookies, and the login among them (hasRedditLoginCookie)
const cookiesAndLogin = async () => {
    const names = await getRemoteLoginCookies()
    const cookies = (await redditCookies()).map(toStoredCookie)
    const logins = cookies.filter(c => names.includes(c.name)).map(c => c.value)
    return { cookies, login: logins.sort().join() }
}

// Who reddit says is signed in, with the cookies to save. Someone can sign in as
// another account before it answers, and its answer is of the first. So where the
// login changed meanwhile it's asked once more, unless nobody is signed in now.
// Where it doesn't say this time the first name stands: reddit may only have
// renewed the cookie.
const askWithCookies = async (whoAmI: () => Promise<string | null>, mainUser: string) => {
    const before = await cookiesAndLogin()
    let said = await askWhoAmI(whoAmI, mainUser)
    let now = await cookiesAndLogin()
    if (said.name && before.login && now.login !== before.login) {
        if (!now.login) return { name: null, unsure: '', cookies: now.cookies }
        await new Promise(resolve => setTimeout(resolve, VIEWER_SETTLE_MS))
        const again = await askWhoAmI(whoAmI, mainUser)
        if (!again.unsure) said = again
        now = await cookiesAndLogin()
    }
    return { ...said, cookies: now.cookies }
}

export const finishViewerConnect = (
    whoAmI: () => Promise<string | null>,
    orCancel: string | false = false,
): Promise<void> => {
    if (inIncognitoCopy()) {
        return Promise.resolve()
    }
    if (!orCancel && finishing) {
        return finishing
    }
    const run = inTurn(async () => {
        const pending = await readConnect()
        if (!pending) {
            return
        }
        // Ending with no login cookie in the browser: nobody signed in, and
        // reddit isn't asked, while the user's own login is still set aside.
        // Reddit can answer a logged-out check with a block page anyway.
        if (orCancel && !(await hasRedditLoginCookie())) {
            await endConnect(orCancel === 'timed_out' ? 'timed_out' : 'not_signed_in')
            return
        }
        const { name, unsure, cookies } = await askWithCookies(whoAmI, pending.mainUser)
        if (!name) {
            if (orCancel) {
                const why = orCancel === 'timed_out' ? 'timed_out' : unsure ? 'unconfirmed' : 'not_signed_in'
                await endConnect(why, unsure)
            } else if (unsure || pending.unsure) {
                const askedAt = Date.now()
                const unsureSince = (pending.unsure && pending.unsureSince) || askedAt
                await browser.storage.local.set({
                    [VIEWER_CONNECT_KEY]: { ...pending, unsure: !!unsure, unsureSince, askedAt },
                })
            }
            return
        }
        if (pending.mainUser && name.toLowerCase() === pending.mainUser.toLowerCase()) {
            await endConnect('same_account')
            return
        }
        const account: ViewerAccount = { name, token: newMarkerToken(), cookies, connectedAt: Date.now() }
        await browser.storage.local.set({ [VIEWER_KEY]: account })
        await forgetViewerWarnings(true)
        await forgetLoggedOutCounts()
        // A rest of the last account's JSON says nothing of this one's
        await forgetCapabilityRest('viewer_json')
        await clearRedditCookies()
        await restoreCookies(loginSetAside(pending) || [])
        await setResult({ ok: true })
        dlogSummary(
            'ui',
            `[reveddit] second account connected (${account.cookies.length} cookies kept for the extension); ` +
                'the main login is back',
        )
        await installViewerHeaderRule()
        await leaveLoginTab(pending.tabId)
    })
    if (!orCancel) {
        finishing = run
        run.finally(() => {
            if (finishing === run) {
                finishing = null
            }
        }).catch(() => {})
    }
    return run
}

// Whether a tick asks again. Reddit can go on refusing for all of a sign-in's 15
// minutes, as through a 429, and each ask is three requests or more. So each waits
// as long again as reddit hasn't said by then: about 1, 2, 4 and 8 minutes after it
// first didn't, with ticks a minute apart, which can come this much early.
const TICK_EARLY_MS = 30 * 1000
const isAskDue = ({ unsureSince = 0, askedAt = 0 }: ViewerConnect) =>
    !isFresh(askedAt, askedAt - unsureSince - TICK_EARLY_MS, Date.now())

// After the worker starts, and on each monitoring tick: a sign-in whose tab is
// gone, or that has run too long, ends now. A tick also asks once more who
// signed in where reddit last didn't say, as the browser may have no more to
// tell of it (askAgain), if there's a main account whose page can say.
export const recoverViewerConnect = async (whoAmI: () => Promise<string | null>, askAgain = true) => {
    const pending = inIncognitoCopy() ? null : await readConnect()
    if (!pending) {
        return
    }
    // One from before Firefox closed, where every window is private: its login went
    // then, so whoever is logged in now isn't its second account
    if (!loginSetAside(pending)) {
        await cancelViewerConnect('not_signed_in')
        return
    }
    if (Date.now() - pending.started > VIEWER_CONNECT_TIMEOUT_MS) {
        await finishViewerConnect(whoAmI, 'timed_out')
        return
    }
    if (pending.tabId != null) {
        const tab = await browser.tabs.get(pending.tabId).catch(() => null)
        if (!tab) {
            await finishViewerConnect(whoAmI, 'not_signed_in')
        }
    }
    if (askAgain && pending.unsure && pending.mainUser && isAskDue(pending)) {
        await finishViewerConnect(whoAmI)
    }
}

// The browser events a sign-in waits on, wired in background.ts
export const isLoginTab = async (tabId: number): Promise<boolean> => (await readConnect())?.tabId === tabId

export const disconnectViewer = async () => {
    await browser.storage.local.remove([VIEWER_KEY, VIEWER_CONNECT_RESULT_KEY, VIEWER_IDENTITY_KEY])
    await forgetViewerWarnings()
    await forgetCapabilityRest('viewer_json')
    dlogSummary('ui', '[reveddit] second account disconnected')
    await installViewerHeaderRule()
}

// The warning and failure count a second account left (lookup-status.ts), which
// say nothing about the next one, or about none. Each of its warnings advises
// connecting it again (popup-notices.tsx), which Options offers then.
export const VIEWER_FAILURES_KEY = 'viewer_lookup_consecutive_failures'
export const isViewerWarning = (status: unknown): boolean => String(status).startsWith('viewer_')

// Its latest rest (viewer-lookup.ts viewerRest). Where that names whose checks
// it's left out of, it checks nothing of theirs until it's over, though none of
// its lookups fails, so Options says no more than that it's connected.
export const VIEWER_REST_KEY = 'viewer_rest'
export const isLeftOutFor = (rest: any, token: string, username: string): boolean =>
    !!rest?.left && !rest.over && rest.token === token && rest.left === username.toLowerCase()

// The logged-out view's warnings that advise connecting one (popup-notices.tsx
// CONNECT_SECOND). Once one connects that's done, so they go too.
const ADVISE_CONNECTING = [
    'login_required',
    'public_view_unavailable',
    'public_view_unreadable',
    'profile_posts_unreadable',
    'profile_comments_unreadable',
    'profile_pagination_unavailable',
]
// What's up in their place, until a check gets through or finds what's wrong: no
// check has shown yet that connecting helped. Not a viewer_ one, as each of those
// advises connecting it again.
export const SECOND_ACCOUNT_NEW = 'second_account_new'
const forgetViewerWarnings = async (connected = false) => {
    try {
        const { error_status: status, [OWN_ITEMS_CHECK_KEY]: last } = (await browser.storage.local.get({
            error_status: '',
            [OWN_ITEMS_CHECK_KEY]: null,
        })) as any
        const isOver =
            isViewerWarning(status) ||
            status === SECOND_ACCOUNT_NEW ||
            (connected && ADVISE_CONNECTING.includes(status))
        // Disconnecting it checks nothing either, where the last check didn't
        const next = connected ? SECOND_ACCOUNT_NEW : last?.failing ? 'checks_failing' : ''
        await browser.storage.local.remove([VIEWER_FAILURES_KEY, ...(isOver && !next ? ['error_status'] : [])])
        if (isOver && next) await browser.storage.local.set({ error_status: next })
        // The icon's ! goes with the warning
        if (isOver) await updateBadgeUnseenCount()
    } catch {
        /* ignored */
    }
}

// The logged-out view's failures in a row (lookup-status.ts), which describe
// the checks before a second account connected. A good lookup through it ends
// them (viewer-lookup.ts). One that never gets one would carry them into its
// rests, where the logged-out view checks in its place (requests.ts
// lookupItemsByID), so they end as it connects too. Not when it disconnects:
// the logged-out view takes over then, with what it counted in those rests.
// Named here, as lookup-status.ts imports this file.
const LOGGED_OUT_COUNT_KEYS = [
    'www_detect_consecutive_failures',
    'www_detect_tab_failures',
    'comments_tab_unreadable_consecutive',
    'posts_tab_unreadable_consecutive',
    'absent_verify_consecutive_failures',
    'profile_pagination_consecutive_shortfalls',
]
const forgetLoggedOutCounts = () => browser.storage.local.remove(LOGGED_OUT_COUNT_KEYS).catch(() => {})

// declarativeNetRequest, for its session rules: Chrome and Edge builds only.
// Firefox exposes the API without the permission, and its methods then return
// undefined (header-rules.ts installDnrHeaderRules).
const sessionRulesApi = (): any => {
    if (typeof __BUILT_FOR__ !== 'undefined' && __BUILT_FOR__ !== 'chrome') {
        return null
    }
    const dnr = (globalThis as any).chrome?.declarativeNetRequest
    return dnr?.updateSessionRules ? dnr : null
}

// Chrome and Edge: the session rule that puts saved cookies on GETs whose URL
// carries a marker with the holder's token, made again each time from the
// cookies as they are. With none to send, removeWhenEmpty takes the request's
// Cookie header off instead (the logged-out reads, which carry their own
// cookies or none); otherwise the rule goes. Firefox does this in
// header-rules.ts. Never throws.
export const installMarkerCookieRule = async (rule: {
    id: number
    marker: string
    holder: { token: string; cookies: StoredCookie[] } | null
    condition?: Record<string, unknown>
    removeWhenEmpty?: boolean
    onError: (message: string) => void
}) => {
    const dnr = sessionRulesApi()
    if (!dnr) {
        return
    }
    try {
        const header = rule.holder ? wwwCookieHeader(rule.holder.cookies) : ''
        const requestHeaders = header
            ? [{ header: 'cookie', operation: 'set', value: header }]
            : rule.removeWhenEmpty
              ? [{ header: 'cookie', operation: 'remove' }]
              : null
        await dnr.updateSessionRules({
            removeRuleIds: [rule.id],
            addRules:
                rule.holder && requestHeaders
                    ? [
                          {
                              id: rule.id,
                              priority: 3,
                              action: { type: 'modifyHeaders', requestHeaders },
                              condition: {
                                  regexFilter: markerPattern(rule.marker, rule.holder.token),
                                  resourceTypes: ['xmlhttprequest', 'other'],
                                  requestMethods: ['get'],
                                  ...rule.condition,
                              },
                          },
                      ]
                    : [],
        })
    } catch (e: any) {
        rule.onError(String(e?.message || e))
    }
}

// Chrome and Edge: the rule that puts the second account's cookies on the
// extension's own marked GET requests (tabId -1: not from any tab). Replaced
// whenever the account changes, on every worker start, since session rules
// don't outlive the browser, and before each lookup through the account
// (viewer-lookup.ts), so a cookie that has expired since drops off.
export const installViewerHeaderRule = async () => {
    if (!sessionRulesApi()) {
        return
    }
    await installMarkerCookieRule({
        id: VIEWER_RULE_ID,
        marker: MARKER_NAME,
        holder: await getViewer(),
        condition: { tabIds: [-1], initiatorDomains: [chrome.runtime.id] },
        onError: message => dlogSummary('ui', `[reveddit] second account: header rule not installed: ${message}`),
    })
}

// A GET as the second account: its marker on the URL, the browser's own
// cookies left off. After the edge's block page it tries once more with the
// other cache mode and keeps the mode that got past the edge. blocked means
// both modes got the block page, or one did while that kind of request, with a
// mode of its own, was refused in both a few minutes ago: the retry is skipped
// for a while then. A kind with no mode of its own keeps looking, unlike the
// user's reads (logged-in-fetch.ts), as this account's me.json is cached 30
// minutes and refused listings rest the account. That memory is per account
// and kind of request (me.json, each listing, thread reads), so one refused
// kind doesn't keep another from finding the mode that works. The lookup rests
// a second account refused outright (restViewer in viewer-lookup.ts).
interface ViewerJson {
    ok: boolean
    status: number
    blocked: boolean
    json?: any
    // What a 403 of the resource's own gives for why, as 'private'
    reason?: string
}
export const VIEWER_FETCH_TIMEOUT_MS = 20 * 1000
const VIEWER_DOUBLE_BLOCK_MEMORY_MS = 5 * 60 * 1000
// Mutable for tests, like _loggedInFetchState. Per account and kind of
// request: the mode that last got past the edge, and when both modes last got
// the block page (a time it happened, so a clock put right can't stretch it).
// A kind with no mode of its own yet starts from the account's latest, since
// reddit has refused a request style across every kind of page at once.
export const _viewerFetchState = {
    preferredCacheMode: {} as Record<string, number>,
    latestMode: {} as Record<string, number>,
    doubleBlockAt: {} as Record<string, number>,
}
// The second account's request, the browser's cookies left off and its own
// added by the header rule. The body is read under the same deadline as the
// request, so an answer that stalls partway can't hold up the monitoring cycle.
const viewerFetch = <T extends ViewerAnswer>(
    url: string,
    viewer: ViewerAccount,
    cache: RequestCache,
    read: (response: Response) => Promise<T>,
): Promise<T | ViewerAnswer> =>
    withDeadline(VIEWER_FETCH_TIMEOUT_MS, async signal => {
        try {
            const response = await fetch(viewerUrl(url, viewer.token), {
                credentials: 'omit',
                cache,
                headers: { 'Accept-Language': 'en' },
                signal,
            })
            return await read(response)
        } catch {
            return { ok: false, status: 0, blocked: false }
        }
    })
interface ViewerAnswer {
    ok: boolean
    status: number
    blocked: boolean
}
// kindOf: a kind of request of its own, as watching's reads of other people's
// listings (archive-watch.ts) have, apart from monitoring's of the user's own
export const fetchJsonAsViewer = (url: string, viewer: ViewerAccount, kindOf = ''): Promise<ViewerJson> =>
    inModes(
        url,
        viewer,
        cache =>
            viewerFetch<ViewerJson>(url, viewer, cache, async response => {
                const blocked = isBlockPage(response)
                if (blocked || !response.ok) {
                    const said = !blocked && response.status === 403 ? await response.json().catch(() => null) : null
                    return { ok: false, status: response.status, blocked, ...(said?.reason && { reason: said.reason }) }
                }
                try {
                    return { ok: true, status: response.status, blocked: false, json: await response.json() }
                } catch {
                    // not JSON (a challenge or some other page), or out of time
                    return { ok: false, status: response.status, blocked: false }
                }
            }),
        // A 200 that isn't JSON is a challenge or some other page in its
        // place, not the edge letting the request through
        answer => answer.ok || answer.status !== 200,
        kindOf,
    )

// A page as the second account, for a check of an item's own page
// (archive-check.ts), or its profile pages and items' own pages while its
// JSON rests (viewer-lookup.ts): made as fetchJsonAsViewer is, but an HTML
// page's own 403 isn't JSON either, so isBlock tells the edge's block page
// (logged-in-fetch.ts isBlockPageByWords). The words come with a 2xx answer,
// as does its content type, where it landed with any (a login page's address,
// after a redirect). once: one request, with no retry in the other cache mode
// (collapse-check.ts).
export interface ViewerHtml extends ViewerAnswer {
    html?: string
    type?: string
    url?: string
}
export const fetchHtmlAsViewer = (
    url: string,
    viewer: ViewerAccount,
    isBlock: (response: Response) => Promise<boolean>,
    once = false,
): Promise<ViewerHtml> =>
    inModes(
        url,
        viewer,
        cache =>
            viewerFetch<ViewerHtml>(url, viewer, cache, async response => {
                if (await isBlock(response)) return { ok: false, status: response.status, blocked: true }
                const landed = response.redirected ? { url: response.url } : {}
                if (!response.ok) return { ok: false, status: response.status, blocked: false, ...landed }
                const type = response.headers?.get?.('content-type') || ''
                return {
                    ok: true,
                    status: response.status,
                    blocked: false,
                    html: await response.text(),
                    type,
                    ...landed,
                }
            }),
        () => true,
        '',
        once,
    )

// The cache mode kept per account and kind of request, and the retry in the
// other mode after the edge's block page. passed: whether an answer that isn't
// the block page got past the edge.
const inModes = async <T extends ViewerAnswer>(
    url: string,
    viewer: ViewerAccount,
    once: (cache: RequestCache) => Promise<T | ViewerAnswer>,
    passed: (answer: T | ViewerAnswer) => boolean,
    kindOf = '',
    noRetry = false,
): Promise<T | ViewerAnswer> => {
    const kind = `${viewer.token}:${kindOf}${requestKind(url)}`
    // Past the edge, whatever the resource said: keep that mode. No answer at
    // all (status 0) says nothing about it.
    // An answer past the edge also ends any memory of both modes refused.
    const keep = (answer: T | ViewerAnswer, used: number) => {
        if (!answer.blocked && answer.status && passed(answer)) {
            _viewerFetchState.preferredCacheMode[kind] = used
            _viewerFetchState.latestMode[viewer.token] = used
            delete _viewerFetchState.doubleBlockAt[kind]
        }
    }
    const own = _viewerFetchState.preferredCacheMode[kind]
    const mode = own ?? _viewerFetchState.latestMode[viewer.token] ?? 0
    const first = await once(LOGGED_IN_CACHE_MODES[mode])
    keep(first, mode)
    if (!first.blocked) {
        return first
    }
    const other = (mode + 1) % LOGGED_IN_CACHE_MODES.length
    if (noRetry) {
        // The next one of its kind tries the other mode
        _viewerFetchState.preferredCacheMode[kind] = other
        return first
    }
    const sinceDoubleBlock = Date.now() - (_viewerFetchState.doubleBlockAt[kind] ?? -Infinity)
    if (sinceDoubleBlock < 0) {
        // Dated ahead by a clock since put right: it says nothing
        delete _viewerFetchState.doubleBlockAt[kind]
    }
    // Only a kind that has found its own working mode skips the retry for a
    // while; one that hasn't keeps looking
    if (own !== undefined && sinceDoubleBlock >= 0 && sinceDoubleBlock < VIEWER_DOUBLE_BLOCK_MEMORY_MS) {
        return first
    }
    const second = await once(LOGGED_IN_CACHE_MODES[other])
    keep(second, other)
    if (second.blocked) {
        _viewerFetchState.doubleBlockAt[kind] = Date.now()
    }
    return second
}

// Whether the second account still holds an unexpired login cookie: once it
// has expired the account is signed out, though reddit may answer that with a
// block page rather than a me.json with no user
export const hasViewerLoginCookie = async (viewer: ViewerAccount): Promise<boolean> => {
    const loginNames = await getRemoteLoginCookies()
    return viewer.cookies.some(c => loginNames.includes(c.name) && !isExpired(c))
}

// Whether the second account is still signed in, from its /api/me.json:
// 'ok', 'signed_out' (an answer with no user, or another user) or 'unknown'
// (no clean answer). 'ok' is remembered for half an hour, and so is 'unknown',
// so a me.json reddit refuses isn't asked again every cycle. A 429 throws, for
// the shared backoff. While its JSON rests, its profile page says who reads it
// (fromPage, parse_html/profile-cards.ts readerOf): by its name, else by its
// account id, which is kept from its me.json while that answers
// (viewerAccountId). Signed out or another account, it's signed out.
export const VIEWER_IDENTITY_KEY = 'viewer_identity'
export const VIEWER_IDENTITY_TTL_MS = 30 * 60 * 1000
type ViewerIdentity = 'ok' | 'signed_out' | 'unknown'
// Whether Reddit signed the connected account out, by what's stored of it
// (VIEWER_KEY, VIEWER_IDENTITY_KEY), as the options page shows it
export const isViewerSignedOut = (viewer: any, identity: any): boolean =>
    !!viewer && identity?.token === viewer.token && identity?.result === 'signed_out'
export const checkViewerIdentity = async (viewer: ViewerAccount, fromPage?: Reader): Promise<ViewerIdentity> => {
    if (!(await hasViewerLoginCookie(viewer))) {
        return rememberIdentity(viewer, 'signed_out')
    }
    const stored: any = await readLocal(VIEWER_IDENTITY_KEY, null)
    const id = stored?.token === viewer.token ? stored.id : undefined
    if (fromPage) {
        return rememberIdentity(
            viewer,
            fromPage === 'same' ? 'ok' : fromPage === 'unknown' ? 'unknown' : 'signed_out',
            id,
        )
    }
    if (
        stored?.token === viewer.token &&
        (stored?.result === 'ok' || stored?.result === 'unknown') &&
        isFresh(Number(stored?.t), VIEWER_IDENTITY_TTL_MS, Date.now())
    ) {
        return stored.result
    }
    const r = await fetchJsonAsViewer('https://www.reddit.com/api/me.json', viewer)
    if (r.status === 429) {
        throw new Error('www.reddit.com request failed: 429')
    }
    const name = r.json?.data?.name
    const result =
        !r.ok || !r.json || typeof r.json !== 'object'
            ? 'unknown'
            : typeof name === 'string' && name.toLowerCase() === viewer.name.toLowerCase()
              ? 'ok'
              : 'signed_out'
    const ownId = r.json?.data?.id
    const named = result === 'ok' && typeof ownId === 'string' && ACCOUNT_ID.test(ownId)
    return rememberIdentity(viewer, result, named ? `t2_${ownId}` : id)
}
// me.json's id, an account's t2_ id without the prefix
const ACCOUNT_ID = /^[a-z0-9]+$/
const rememberIdentity = async (
    viewer: ViewerAccount,
    result: ViewerIdentity,
    id?: string,
): Promise<ViewerIdentity> => {
    await browser.storage.local
        .set({ [VIEWER_IDENTITY_KEY]: { token: viewer.token, result, t: Date.now(), ...(id && { id }) } })
        .catch(() => null)
    return result
}
// The second account's own id (t2_…), as its me.json last gave it, '' if none
export const viewerAccountId = async (viewer: ViewerAccount): Promise<string> => {
    const stored: any = await readLocal(VIEWER_IDENTITY_KEY, null)
    return stored?.token === viewer.token && typeof stored.id === 'string' ? stored.id : ''
}
