// The bridge's reads for a reveddit.com tab in a Firefox private window or a
// container tab, with that tab's own Reddit login. Firefox runs one background
// for every window and container, and its fetches carry the default
// container's cookies (isOtherIdentity), so these reads leave the browser's
// cookies off and carry the ones the tab's cookie store holds as each goes
// out. header-rules.ts's listener puts them on, as it does the second
// account's, for a URL whose marker carries a token made for that one request
// (rv_tab=<token>) and forgotten once the answer is in.
//
// What Firefox does with them, read from its source on 2026-11-27 (163):
// - A private window's cookie store can be read only while the extension may
//   run in private windows (ext-cookies.js), the only time its content script
//   is there to ask.
// - credentials 'omit' makes a request anonymous: Firefox adds none of its own
//   cookies, and keeps none reddit sets, in any store
//   (nsContentSecurityManager.cpp, HttpBaseChannel.cpp).
// - cache 'no-store' neither reads nor writes the HTTP cache, which is the
//   regular windows' cache, on disk (HttpBaseChannel::SetFetchCacheMode).
// Nothing here is saved: the cookies, the tokens and whose login each store
// holds stay in memory. bridge.ts keeps a private window's log lines and 429s
// out of storage too.
import { isOtherIdentity } from './common'
import { isFresh, withDeadline } from './logged-in-fetch'
import { getRemoteLoginCookies } from './news'
import { isMarkedUrl, markedUrl, newMarkerToken, redditCookies, toStoredCookie, wwwCookieHeader } from './viewer'

const MARKER_NAME = 'rv_tab'
// The webRequest filter for these reads, for Firefox's header listener
export const TAB_LOGIN_URL_FILTER = `https://www.reddit.com/*${MARKER_NAME}=*`

// The cookie store a bridge read uses, and whether it's a private window's
export interface TabLogin {
    storeId: string
    private: boolean
}

// A reveddit.com tab's own login, or undefined where it's the browser's: always
// on Chrome and Edge, whose incognito windows run a background of their own
export const tabLoginOf = (tab?: chrome.tabs.Tab): TabLogin | undefined =>
    isOtherIdentity(tab)
        ? { storeId: String((tab as any).cookieStoreId || 'firefox-private'), private: !!tab?.incognito }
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
// items as if live, so the bridge needs it to mark the tab's own items
// unverified. Asked again after half an hour, or once the store's login cookie
// changes; kept with a fingerprint of that cookie rather than the cookie. The
// question in flight is kept too, so a page's reads at once ask it once.
const NAME_TTL_MS = 30 * 60 * 1000
type LoginName = { name?: string; status: number }
const names = new Map<string, { login: string; t: number; answer: Promise<LoginName> }>()

// FNV-1a over the store's login cookies: enough to tell they changed
const loginFingerprint = async (storeId: string): Promise<string> => {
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

const askName = (tab: TabLogin, ms: number): Promise<LoginName> =>
    withDeadline(ms, async signal => {
        try {
            const response = await fetchAsTab('https://www.reddit.com/api/me.json', tab, signal)
            const json = response.ok ? await response.json().catch(() => undefined) : undefined
            return json === undefined
                ? { status: response.status }
                : { name: json?.data?.name ? String(json.data.name) : '', status: response.status }
        } catch {
            return { status: 0 }
        }
    })

// The name, '' when reddit says nobody is signed in, and the answer's status.
// No name for an answer that didn't say (a block page, a 429, a challenge
// page), or for none in ms (status 0), which isn't kept. onAsk: just before
// me.json goes out.
export const tabLoginName = async (tab: TabLogin, ms: number, onAsk: () => void): Promise<LoginName> => {
    const now = Date.now()
    for (const [storeId, known] of names) {
        if (!isFresh(known.t, NAME_TTL_MS, now)) names.delete(storeId)
    }
    const login = await loginFingerprint(tab.storeId)
    const known = names.get(tab.storeId)
    if (known?.login === login) {
        return known.answer
    }
    onAsk()
    const answer = askName(tab, ms)
    names.set(tab.storeId, { login, t: now, answer })
    const { name, status } = await answer
    if (name === undefined && names.get(tab.storeId)?.answer === answer) {
        names.delete(tab.storeId)
    }
    return { name, status }
}

// Tests: forget whose login each store holds
export const _resetTabLogins = () => names.clear()
