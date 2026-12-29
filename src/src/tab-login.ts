// The bridge's reads for a reveddit.com tab in a Firefox private window, with
// that window's own Reddit login. Firefox runs one background for every window
// and container, and its fetches carry the default container's cookies
// (isOtherIdentity), so these reads leave the browser's cookies off and carry
// the ones the private window's cookie store holds as each goes out.
// header-rules.ts's listener puts them on, as it does the second account's, for
// a URL whose marker carries a token made for that one request (rv_tab=<token>)
// and forgotten once the answer is in.
//
// Container tabs are still refused (background.ts). These reads go out from the
// background (tabId -1, the default container), so a proxy or VPN location set
// for a container (Multi-Account Containers) wouldn't carry them, and the
// container's account would reach reddit by the default route.
//
// What Firefox does with them, read from its source on 2026-11-27 (163):
// - A private window's cookie store can be read only while the extension may
//   run in private windows (ext-cookies.js), the only time its content script
//   is there to ask.
// - credentials 'omit' makes a request anonymous: Firefox adds none of its own
//   cookies, and keeps none reddit sets, in any store
//   (nsContentSecurityManager.cpp, HttpBaseChannel.cpp).
// - cache 'no-store' neither reads nor writes the HTTP cache, which is the
//   regular windows' cache, on disk (HttpBaseChannel::SetFetchCacheMode). It
//   also sends Pragma and Cache-Control: no-cache, as 'reload' does, after the
//   header listener has run: if reddit's edge refuses that style, these reads
//   fail until a release (unmeasured on logged-in JSON).
// Nothing here is saved: the cookies, the tokens and whose login the store
// holds stay in memory. bridge.ts keeps these reads' log lines and 429s out of
// storage too, and background.ts the page's seen marks.
import { isOtherIdentity } from './common'
import { consoleOnly } from './diaglog'
import { isFresh, withDeadline } from './logged-in-fetch'
import { getRemoteLoginCookies } from './news'
import { probeMeJsonWithChallengeRetry } from './reddit-auth'
import { isMarkedUrl, markedUrl, newMarkerToken, redditCookies, toStoredCookie, wwwCookieHeader } from './viewer'

const MARKER_NAME = 'rv_tab'
// The webRequest filter for these reads, for Firefox's header listener
export const TAB_LOGIN_URL_FILTER = `https://www.reddit.com/*${MARKER_NAME}=*`

// The cookie store a bridge read uses: a Firefox private window's
export interface TabLogin {
    storeId: string
}

// A reveddit.com tab's own login: a Firefox private window's. Undefined for a
// regular window's tab, for a container tab (refused), and always on Chrome and
// Edge, whose incognito windows run a background of their own
export const tabLoginOf = (tab?: chrome.tabs.Tab): TabLogin | undefined =>
    isOtherIdentity(tab) && tab?.incognito
        ? { storeId: String((tab as any).cookieStoreId || 'firefox-private') }
        : undefined

// Each read's token while it's out, with the Cookie header it carries
const out = new Map<string, string>()

// A GET carrying the tab's cookies and none of the browser's
export const fetchAsTab = async (url: string, tab: TabLogin, signal?: AbortSignal): Promise<Response> => {
    const token = newMarkerToken()
    out.set(token, wwwCookieHeader((await redditCookies(tab.storeId)).map(toStoredCookie)))
    try {
        return await fetch(markedUrl(MARKER_NAME, url, token), {
            credentials: 'omit',
            cache: 'no-store',
            headers: { 'Accept-Language': 'en' },
            signal,
        })
    } finally {
        out.delete(token)
    }
}

// Where such a read landed, as an address of its own
export const withoutTabMarker = (url: string): string => url.replace(new RegExp(`[?&]${MARKER_NAME}=[0-9a-f]+$`), '')

// Firefox's listener: the Cookie header of a read that's out, or null for a
// URL that carries no token of one
export const tabCookieHeaderFor = (url: string): string | null => {
    for (const [token, header] of out) {
        if (isMarkedUrl(MARKER_NAME, url, token)) {
            return header
        }
    }
    return null
}

// Whose login a store holds, from its me.json. An author sees their own removed
// items as if live, so the bridge needs it to mark the window's own items
// unverified. Asked again after half an hour, or once the store's login cookie
// changes; kept with a fingerprint of that cookie rather than the cookie. The
// question in flight is kept too, so a page's reads at once ask it once, and so
// is a miss reddit gave (a block page, an unsolved challenge, a 5xx), for 5
// minutes, or until a web page names the login (noteTabLoginName), so a page's
// reads don't each ask again.
const NAME_TTL_MS = 30 * 60 * 1000
const MISS_TTL_MS = 5 * 60 * 1000
// For each of an ask's reads, two when reddit sends a challenge. Each caller
// waits for the answer only as long as its own time allows (within).
const NAME_ASK_MS = 6000
type LoginName = { name?: string; status: number }
type Known = { login: string; t: number; ttl: number; answer: Promise<LoginName> }
const names = new Map<string, Known>()

// FNV-1a over a store's login cookies, the browser's own store where none is
// named: enough to tell they changed
export const loginFingerprint = async (storeId?: string): Promise<string> => {
    const loginNames = await getRemoteLoginCookies()
    let hash = 0x811c9dc5
    for (const c of await redditCookies(storeId)) {
        if (loginNames.includes(c.name)) {
            for (const char of `${c.name}=${c.value};`) {
                hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193)
            }
        }
    }
    return (hash >>> 0).toString(16)
}

// Asked the way the browser's own login is (reddit-auth.ts), its challenge
// solved the same way, but with the window's cookies, and of www only: the
// marker can't reach old.reddit's requests
const askName = async (tab: TabLogin, onRequest: () => void): Promise<LoginName> => {
    const probe = await probeMeJsonWithChallengeRetry(
        'www.reddit.com',
        consoleOnly,
        (url, signal) => {
            onRequest()
            return fetchAsTab(url, tab, signal)
        },
        NAME_ASK_MS,
    )
    return probe.state === 'user'
        ? { name: probe.user, status: 200 }
        : probe.state === 'loggedOut'
          ? { name: '', status: 200 }
          : { status: probe.status ?? 0 }
}

// The shared answer, or status 0 once this caller's own ms are up
const within = (answer: Promise<LoginName>, ms: number): Promise<LoginName> =>
    withDeadline(ms, signal =>
        Promise.race([
            answer,
            new Promise<LoginName>(resolve => signal.addEventListener('abort', () => resolve({ status: 0 }))),
        ]),
    )

// The name, '' when reddit says nobody is signed in, and the answer's status.
// No name for an answer that didn't say (a block page, a 429, a challenge
// page), or for none in time (status 0, not kept). onRequest: as each of the
// ask's reads goes out.
export const tabLoginName = async (tab: TabLogin, ms: number, onRequest: () => void): Promise<LoginName> => {
    const now = Date.now()
    for (const [storeId, known] of names) {
        if (!isFresh(known.t, known.ttl, now)) names.delete(storeId)
    }
    const login = await loginFingerprint(tab.storeId)
    let known = names.get(tab.storeId)
    if (known?.login !== login) {
        const entry: Known = { login, t: now, ttl: NAME_TTL_MS, answer: askName(tab, onRequest) }
        names.set(tab.storeId, entry)
        entry.answer.then(({ name, status }) => {
            if (name === undefined && names.get(tab.storeId) === entry) {
                if (status) {
                    entry.ttl = MISS_TTL_MS
                } else {
                    names.delete(tab.storeId)
                }
            }
        })
        known = entry
    }
    return within(known.answer, ms)
}

// The name a web page gave its reader, read with the store's login while me.json was
// refused. login is that login's fingerprint, and the name holds as long as it does.
export const noteTabLoginName = (tab: TabLogin, login: string, name: string) => {
    if (names.get(tab.storeId)?.login !== login) return
    names.set(tab.storeId, { login, t: Date.now(), ttl: Infinity, answer: Promise.resolve({ name, status: 200 }) })
}

// Tests: forget whose login each store holds
export const _resetTabLogins = () => names.clear()
