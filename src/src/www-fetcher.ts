import { LOGIN_WALL_MESSAGE, loginWallLanding, isLoginWallPage } from './login-wall-config'
import {
    WwwRouteCache,
    WwwRoute,
    isWwwRoute,
    wwwRouteOrder,
    parseWwwRoute,
    publicViewInit,
    PUBLIC_VIEW_FETCH_INIT,
    WWW_PAGE_KINDS,
    WwwPageKind,
    wwwPageKind,
    WWW_TAB_READY,
} from './www-routes'
import browser from 'webextension-polyfill'
import { isCaptchaPage, solveChallenge, isSolvedChallengeUrl, FetchHtml } from './parse_html/new'
import { getRemoteWwwRouteOrder } from './news'
import { dlog } from './diaglog'
import { WWW_FETCH_TIMEOUT_MS, withDeadline, isFresh } from './logged-in-fetch'
import {
    publicViewMarking,
    publicJarSince,
    publicCookiesSettled,
    requestPublicCookiesStartOver,
} from './public-cookies'
import { oneAtATime } from './one-at-a-time'

declare const content: { fetch?: typeof fetch } | undefined

// How a route failed. Routing reads 'unavailable' (a leg that can't run isn't
// rested); how long a refused route rests comes from the status (6 h after a
// 403 block page, else 30 min). 'refused' and 'network' only label the log.
// The text keeps the 'request failed: N' shape flagIfRateLimited reads.
// - refused: reddit turned the route away (its 403 block page, the captcha, a
//   page the caller can't read, a challenge answered with another challenge)
// - network: no answer at all (a network error, or a stall the timeout ended)
// - unavailable: the tab legs can't run (no usable tab, injection refused)
// - login: reddit sent the fetch to its login page (login-wall-config.ts).
//   Every route is logged out alike, so no other route is tried and none rests.
type RouteFailure = 'refused' | 'network' | 'unavailable' | 'login'

class RouteError extends Error {
    constructor(
        message: string,
        readonly failure: RouteFailure,
        readonly status = 0,
        // Every route that can run was tried, and each answered with a 403
        readonly everyRoute403 = false,
    ) {
        super(message)
    }
}

// A fetch every route that can run refused with a 403, not one route's 403
// among other failures (archive-check.ts reads it as the page's own refusal)
export const refusedOnEveryRoute = (err: unknown): boolean => err instanceof RouteError && err.everyRoute403

const loginWallError = (where: string) => new RouteError(`${LOGIN_WALL_MESSAGE}: ${where}`, 'login')

// Checked before the status: the login page may answer with any of them
const throwIfLoginRedirect = (redirectedTo: unknown) => {
    const landing = typeof redirectedTo === 'string' && redirectedTo ? loginWallLanding(redirectedTo) : null
    if (landing) {
        throw loginWallError(`redirected to ${landing}`)
    }
}

// Rejects when the promise hasn't settled in WWW_FETCH_TIMEOUT_MS; an answer after that is ignored
export const withTimeout = async <T>(promise: Promise<T>, what: string): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
        return await Promise.race([
            promise,
            new Promise<never>((_, reject) => {
                timer = setTimeout(
                    () => reject(new RouteError(`${what} timed out after ${WWW_FETCH_TIMEOUT_MS / 1000} s`, 'network')),
                    WWW_FETCH_TIMEOUT_MS,
                )
            }),
        ])
    } finally {
        clearTimeout(timer)
    }
}

// A tab that can answer a message or run an injected script. A discarded one
// (Chrome's Memory Saver unloads idle ones) has no page, and a frozen one may
// never answer, so both tab legs fail on them, likely the "Receiving end does
// not exist" and "Cannot access contents of the page" pair in issue #27's log.
export const canTabAnswer = (tab: { discarded?: boolean; frozen?: boolean }): boolean => !tab.discarded && !tab.frozen

// A tab on www.reddit.com or old.reddit.com, the subdomains user monitoring
// supports. Not one whose address is missing or won't parse.
// Tells every open Reddit tab's content script; a tab without one ignores it
export const messageRedditTabs = (message: object): Promise<void> =>
    browser.tabs.query({ url: '*://*.reddit.com/*' }).then(
        tabs => {
            for (const tab of tabs) {
                if (tab.id !== undefined) browser.tabs.sendMessage(tab.id, message).catch(() => {})
            }
        },
        () => {},
    )

export const isSupportedRedditTab = (tab: { url?: string }): boolean => {
    try {
        const { hostname } = new URL(tab.url!)
        return hostname === 'www.reddit.com' || hostname === 'old.reddit.com'
    } catch {
        return false
    }
}

// An HTTP failure from any leg. Reddit's block page comes with a 403, so that
// route was refused. Other statuses say nothing about the route (a 429 is rate
// limiting, which monitoring backs off from; a 404 is about the page), so they
// end the fetch.
export const httpFailure = (status: number): Error => {
    const message = `www.reddit.com request failed: ${status}`
    return status === 403 ? new RouteError(message, 'refused', 403) : new Error(message)
}

const fetchWwwHtml_viaBackground = (url: string, cache: WwwRouteCache): Promise<string> =>
    withDeadline(WWW_FETCH_TIMEOUT_MS, async signal => {
        let response: Response
        try {
            response = await fetch(url, { ...publicViewInit(cache), signal })
        } catch (err: any) {
            throw new RouteError(`www.reddit.com request error: ${String(err?.message || err)}`, 'network')
        }
        throwIfLoginRedirect(response.redirected ? response.url : '')
        if (!response.ok) {
            throw httpFailure(response.status)
        }
        try {
            return await response.text()
        } catch (err: any) {
            throw new RouteError(`www.reddit.com response error: ${String(err?.message || err)}`, 'network')
        }
    })

// The one failure of an injected fetch that says no script ran
const NO_SCRIPTING = 'scripting API unavailable'

// Fallback for a tab whose content script is orphaned (every extension update
// or reinstall severs content scripts in already-open tabs — issue #14's log
// showed "Receiving end does not exist" on each cycle): inject the fetch with
// scripting.executeScript instead. It runs same-origin inside the tab, so it
// keeps the challenge-free property the content-script path has. The injected
// function must be self-contained and must never reject — a rejected promise
// doesn't surface as an error consistently across browsers — so failures come
// back as a tagged object.
export const _fetchViaExecuteScript = async (
    tabId: number,
    url: string,
    init: RequestInit = PUBLIC_VIEW_FETCH_INIT,
): Promise<string> => {
    const scripting = (browser as any).scripting || (typeof chrome !== 'undefined' && (chrome as any).scripting)
    if (!scripting) {
        throw new RouteError(NO_SCRIPTING, 'unavailable')
    }
    let results: any[]
    try {
        results = (await withTimeout(
            scripting.executeScript({
                target: { tabId },
                func: async (u: string, init: RequestInit) => {
                    try {
                        // pageContextFetch, inlined: an injected function can't call out
                        const page =
                            typeof content !== 'undefined' && content && typeof content.fetch === 'function'
                                ? content
                                : null
                        const resp = await (page ? page.fetch!(u, init) : fetch(u, init))
                        return {
                            ok: resp.ok,
                            status: resp.status,
                            text: resp.ok ? await resp.text() : '',
                            redirectedTo: resp.redirected ? resp.url : '',
                        }
                    } catch (e) {
                        return { ok: false, status: 0, text: '', err: String(e) }
                    }
                },
                args: [url, init],
            }),
            'executeScript fetch',
        )) as any[]
    } catch (err: any) {
        // Injection itself failed: the tab closed or navigated, access was
        // refused, or a frozen tab never ran the script
        throw new RouteError(String(err?.message || err), 'unavailable')
    }
    const value = results && results[0] && results[0].result
    if (!value || typeof value.text !== 'string') {
        throw new RouteError('executeScript fetch returned no result', 'unavailable')
    }
    throwIfLoginRedirect(value.redirectedTo)
    if (!value.ok) {
        // Status 0: the injected fetch got no answer (a network error, or CORS
        // after the tab navigated to another origin). The route failed, not
        // the injection.
        if (!value.status) {
            throw new RouteError(`www.reddit.com tab request error: ${value.err || 'no answer'}`, 'network')
        }
        throw httpFailure(value.status)
    }
    return value.text
}

// Which route (www-routes.ts) makes a public-view fetch is learned, not fixed.
// A www.reddit.com tab's legs fetch same-origin: its content script, else a
// script injected into it. old.reddit.com and sh.reddit.com tabs cannot help,
// since content scripts follow the page's origin rules and cross-origin reads
// to www.reddit.com are CORS-blocked from them. The background reads www
// through host_permissions and gets the JS challenge on full pages, which
// parse_html/new.ts solves.
//
// Reddit's edge judges each leg's request headers separately and has reversed
// itself more than once, answering with the 190 KB "blocked by network
// security" 403 or the "Prove your humanity" captcha:
// - about 2026-09-14, Chrome: tab fetches (no cache headers) get the 403
// - 2026-10-17: background fetches get the 403 unless they send no-cache
//   headers (cache 'reload'), in Chrome and Firefox alike; Firefox's tab gets
//   the captcha with them and real pages without
// - 2026-10-21, Chrome: reversed in the background. 'reload' gets the 403 on
//   every solved page, /svc partial and legacy request, while 'no-store',
//   'default' and 'no-cache' read real pages. In the tab, 'default' gets the
//   403 or the captcha and 'no-cache' and 'reload' read real pages. Any route
//   still draws the odd captcha.
// Issue #27 was 0.0.5.25 still sending 'reload' from the background after
// that reversal, failing every lookup, while its tab legs failed too (likely
// a discarded tab).
//
// So a fetch tries routes in order. A refusal sends it to the next route and
// makes the refused route rest: six hours after a 403 (reddit's deliberate
// verdict on that request style), half an hour after a captcha, a network
// error or a page the caller can't read (often momentary). Routes that aren't
// resting go first, in order, so a route that never got a try (a tab route
// while no tab was open) is tried as soon as it can be, and a rested route
// gets its turn again on its own. When every route is resting, a fetch tries
// only the one that comes back soonest, so a client refused everywhere makes
// one request per page. On the monitored profile's own pages, a route that got
// a 403 waits even then, and a fetch with no other route left fails at once: a
// 403 block can last hours, so asking at every check only added refused
// requests (two a minute while reddit refused profiles' older pages,
// 2026-11-11; also issue #28's log, with no www tab). Some are over within the
// hour (2026-12-15 and 16), so it waits 15 minutes, 15 more after the next 403,
// and half an hour after each one since, until a page of that kind loads by any
// route. New cookies don't end the wait: reddit kept refusing the same routes
// right after a start-over. Each route keeps its own time, so one whose tab has
// opened since is asked at once, and a fetch asks every route whose wait is
// over, as one may load while the others are refused. An install whose early
// tries don't pay stops making them (EARLY_TRIES_IN_A_ROW): a route then waits
// half an hour after every 403, and a fetch asks one of those a 403 rested. The
// profile's older pages start with the route its first pages load by, which
// reddit serves now. A solved challenge's URL still works on the next route
// (verified 2026-10-21), so a refusal right after a solve costs one request,
// not a new challenge. Kinds of page keep separate memories, since reddit has
// refused them differently, and the memory survives restarts.
// Other failures (a 429, a 404) are about the client or the page, so they
// never switch routes. Nor does a login page (login-wall-config.ts): every
// route is logged out alike, so the fetch ends there, and that kind of page is
// fetched once an hour until one loads, or, for the monitored profile's own
// pages, at once after the logged-out cookies start over. The personal
// archive's checks (archive-check.ts) name their own kind, so a route refused
// to them never rests monitoring's page reads, and a 403 on every route there
// is the page's own, which rests no route. A thread read for a collapsed
// comment (collapse-check.ts) is a kind of its own too. The kinds, and which a
// URL is, are in www-routes.ts.

// The archive's checks read other people's comments the person read, signed
// in where the browser has a Reddit login (archive-check.ts). With none, they
// come here: with no cookies at all, not the logged-out jar's, which also reads
// the person's own profile, and never through a tab, whose page and address
// are the person's. A login page there is that thread's own gate, not a wall
// on every page of the kind.
const UNLINKED_KINDS: ReadonlySet<WwwPageKind> = new Set(['archive'])

// A thread read takes another request's place in its check, so it's one
// request whatever comes back. It's sent by the route the profile's pages load
// by, unless that refused a thread since it began to, and then by the route
// refused a thread longest ago, so the read after a refusal goes another way,
// also once every rest is over. A refusal there that wasn't a 403 (a captcha,
// a challenge, no answer) keeps the profile's route away for its half hour
// only, as those come and go. Routes a 403 rests for the profile's first pages
// come last: Reddit refuses every kind of page the ways it refuses (seen
// 2026-12-16). A challenge is a refusal there, as its answer would be a second
// request, and so is a tab that doesn't answer, as its content script may have
// sent the request all the same. So it asks the tab first whether a content
// script is there, which sends Reddit nothing: with none (a page still
// loading), an injected fetch sends it, as for other pages, and its failures
// are refusals too, unless the browser has no way to inject. The words a failed
// message comes back with can't tell: Firefox fails one whose page went away
// after its script sent the request as it fails one nobody got.
const ONE_REQUEST_KINDS: ReadonlySet<WwwPageKind> = new Set(['collapse'])

export { wwwPageKind }

export const WWW_ROUTE_STATE_KEY = 'www_routes_v2'

// Earlier versions' route memory, removed when found
const OLD_ROUTE_STATE_KEYS = ['www_route_state', 'www_tab_refused_at']

export const WWW_HARD_REFUSAL_MS = 6 * 3600 * 1000

export const WWW_SOFT_REFUSAL_MS = 30 * 60 * 1000

// How long a profile page's route goes unasked after its first 403, its second
// and each one after that, even when no other route is left (the profile hold).
// Counted since a page of that kind last loaded, by any route.
export const WWW_BLOCKED_WAITS_MS = [15, 15, 30].map(minutes => minutes * 60 * 1000)

// The half-hour rule: the wait after every 403 where early tries have stopped
export const WWW_BLOCKED_RETRY_MS = 30 * 60 * 1000

// An early try is one that rule wouldn't have sent yet. Whether they ever load
// a page differs by person and network, so each install judges its own, for
// both kinds of profile page together: after 20 in a row with no page it makes
// one a day until one loads. A run of 5 would also stop them where one in five
// loads. And it never makes more than 12 in 24 hours, for pages that load and
// fail by turns, where a load keeps ending the run while the checks still fail.
export const EARLY_TRIES_IN_A_ROW = 20
export const EARLY_TRIES_A_DAY = 12
const DAY_MS = 24 * 3600 * 1000

// The last 20, oldest first: when each was answered, and whether a page loaded.
// A captcha or a page the caller can't read is no page. A network error isn't
// kept, nor is an answer that says nothing about the route (a 429, a 404, a
// login page or a challenge).
export const WWW_EARLY_TRIES_KEY = 'www_early_tries'

interface EarlyTry {
    t: number
    loaded: boolean
}

// Pause before trying another route, so a refusal isn't answered with a burst
// (the captcha came in bursts during back-to-back requests, 2026-10-21).
// Mutable for tests.
export const _wwwRouteTiming = { switchDelayMs: 500 }

// A route's last outcome for a kind of page: t is when it happened, until (set
// only by a refusal) is when the route stops resting, and blocks is how many
// 403s it has got since a page of that kind last loaded. due is set only by an
// early try refused, which leaves the half hour of the 403 before it running.
interface RouteRecord {
    t: number
    until?: number
    blocks?: number
    due?: number
}

// A rest a 403 began: only a 403, or an early try refused in its rest, rests
// WWW_HARD_REFUSAL_MS from its refusal (readRouteState keeps every rest within
// that, and drops future times)
const restsAfter403 = (record: RouteRecord | undefined): boolean =>
    !!record?.until && record.until - record.t >= WWW_HARD_REFUSAL_MS

// When the half-hour rule asks a route again
const dueAt = (record: RouteRecord): number => record.due || record.t + WWW_BLOCKED_RETRY_MS

// How long the profile hold lasts from a 403: by the half-hour rule while early
// tries are stopped, else by the route's count of 403s. One with no count,
// stored before there was any or cleared since by a load, is a first one.
const holdMs = (record: RouteRecord, stopped: boolean): number =>
    stopped
        ? dueAt(record) - record.t
        : WWW_BLOCKED_WAITS_MS[Math.min(record.blocks || 1, WWW_BLOCKED_WAITS_MS.length) - 1]

// Until when early tries are stopped, and why: undefined while they aren't
const earlyStop = (tries: EarlyTry[], now: number): { until: number; why: string } | undefined => {
    const run = tries.slice(-EARLY_TRIES_IN_A_ROW)
    const last = run[EARLY_TRIES_IN_A_ROW - 1]
    if (last && now - last.t < DAY_MS && !run.some(({ loaded }) => loaded)) {
        return { until: last.t + DAY_MS, why: `${EARLY_TRIES_IN_A_ROW} in a row loaded no page` }
    }
    const first = tries[tries.length - EARLY_TRIES_A_DAY]
    if (first && now - first.t < DAY_MS) {
        return { until: first.t + DAY_MS, why: `${EARLY_TRIES_A_DAY} in 24 hours` }
    }
}

// The kinds of page the profile hold applies to: the monitored profile's own
// pages, where a 403 is about the route. An item's page can be refused for
// itself (a members-only community), so item pages keep asking.
const HELD_KINDS: ReadonlySet<WwwPageKind> = new Set(['profile', 'profile-partial'])

// How a route ends when reddit refuses the request itself: the block page, the
// captcha, or a challenge answered with another
const START_OVER_OUTCOMES: ReadonlySet<string> = new Set(['403', 'captcha', 're-challenged'])

// A kind of page landing on reddit's login page: since is when that began, t
// the latest time, where what the log says about it. It holds until a page of
// the kind is served after t, and while it holds, a fetch of the kind goes out
// once an hour at most. The profile's own pages go out at once with cookies
// newer than t: the jar started over for them (notePublicViewLoginWall), and a
// login page shown to other cookies says nothing about these.
interface LoginWallRecord {
    since: number
    t: number
    where: string
}

interface KindState {
    routes: Partial<Record<WwwRoute, RouteRecord>>
    // The route that last served this kind of page
    served?: { route: WwwRoute; t: number }
    login?: LoginWallRecord
}

type WwwRouteState = Partial<Record<WwwPageKind, KindState>>

export const LOGIN_WALL_REST_MS = 60 * 60 * 1000

const loginWallOf = (own: KindState | undefined): LoginWallRecord | null =>
    own?.login && own.login.t > (own.served?.t || 0) ? own.login : null

// Stored state, kept to well-formed entries. A time in the future was written
// by a clock that ran ahead and has since been set back, so it says nothing
// about when the refusal, the served page or the login page came: its record
// is dropped, and the route (or the kind's login wall) is asked again. Held to
// now instead, it would be read as "just now" at every lookup, and rests and
// the profile hold would last for as long as the clock was ahead. A rest never
// lasts longer than the longest one from its refusal.
const readRouteState = (raw: any, now: number): WwwRouteState => {
    const state: WwwRouteState = {}
    const past = (t: number) => t > 0 && t <= now
    for (const kind of WWW_PAGE_KINDS) {
        const stored = raw?.[kind]
        if (!stored || typeof stored !== 'object') {
            continue
        }
        const routes: KindState['routes'] = {}
        for (const [route, record] of Object.entries(stored.routes || {})) {
            const t = Number((record as any)?.t)
            if (!isWwwRoute(route) || !past(t)) {
                continue
            }
            const until = Number((record as any)?.until)
            const blocks = Math.floor(Number((record as any)?.blocks))
            const due = Number((record as any)?.due)
            routes[route] = {
                t,
                ...(until > 0 && { until: Math.min(until, t + WWW_HARD_REFUSAL_MS) }),
                ...(blocks > 0 && { blocks }),
                ...(due > 0 && { due: Math.min(due, t + WWW_BLOCKED_RETRY_MS) }),
            }
        }
        const servedT = Number(stored.served?.t)
        const loginT = Number(stored.login?.t)
        const loginSince = Number(stored.login?.since)
        state[kind] = {
            routes,
            ...(isWwwRoute(stored.served?.route) &&
                past(servedT) && { served: { route: stored.served.route, t: servedT } }),
            ...(past(loginT) &&
                loginSince > 0 &&
                typeof stored.login.where === 'string' && {
                    login: {
                        since: Math.min(loginSince, loginT),
                        t: loginT,
                        where: stored.login.where.slice(0, 200),
                    },
                }),
        }
    }
    return state
}

// The early tries stored, without those a clock that ran ahead left in the future
const readEarlyTries = (raw: any, now: number): EarlyTry[] =>
    Array.isArray(raw) ? raw.filter(entry => entry?.t > 0 && entry.t <= now && typeof entry.loaded === 'boolean') : []

// Another lookup's saved state merged into this one's, the newest record per
// route winning, so lookups that overlap don't undo each other's refusals
const mergeRouteState = (mine: WwwRouteState, theirs: WwwRouteState) => {
    for (const kind of WWW_PAGE_KINDS) {
        const other = theirs[kind]
        if (!other) {
            continue
        }
        const own = (mine[kind] ||= { routes: {} })
        for (const [route, record] of Object.entries(other.routes) as [WwwRoute, RouteRecord][]) {
            if (!own.routes[route] || own.routes[route]!.t < record.t) {
                own.routes[route] = record
            }
        }
        if (other.served && (!own.served || own.served.t < other.served.t)) {
            own.served = other.served
        }
        if (other.login && (!own.login || own.login.t < other.login.t)) {
            own.login = other.login
        }
    }
}

type PageVerdict = 'served' | 'challenge' | 'captcha' | 're-challenged' | 'login' | 'unrecognized'

// What a 200 from a route means. A page the caller accepts is served, whatever
// else it mentions: the wall tests come after. A challenge is a step toward
// the page, not proof the route reads pages, so it changes nothing, but a
// thread read takes it as a refusal (ONE_REQUEST_KINDS); the same challenge in
// answer to an already-solved URL means the route rejected the solve. A login
// page served in place of the page asked for is known only by the news feed's
// markers. With no accept, any other page is served, a login page too.
export const judgePage = (html: string, url: string, accept?: (html: string) => boolean): PageVerdict => {
    if (accept?.(html)) {
        return 'served'
    }
    if (isCaptchaPage(html)) {
        return 'captcha'
    }
    if (solveChallenge(html, url) !== null) {
        return isSolvedChallengeUrl(url) ? 're-challenged' : 'challenge'
    }
    if (accept && isLoginWallPage(html)) {
        return 'login'
    }
    return accept ? 'unrecognized' : 'served'
}

// What a route's refusal was, for the log: the HTTP status, else 'network'
// (unavailable legs are skipped, not logged)
const describeFailure = (err: RouteError): string => String(err.status || 'network')

// The copied log's header line: each kind of page that lands on reddit's login
// page, since when and where it landed
export const getLoginWallLine = async (): Promise<string> => {
    try {
        const now = Date.now()
        const stored = ((await browser.storage.local.get({ [WWW_ROUTE_STATE_KEY]: null })) as any)[WWW_ROUTE_STATE_KEY]
        const state = readRouteState(stored, now)
        const walls = WWW_PAGE_KINDS.flatMap(kind => {
            const wall = loginWallOf(state[kind])
            return wall
                ? [
                      `${kind} pages since ${new Date(wall.since).toISOString()}, ` +
                          `last ${new Date(wall.t).toISOString()} (${wall.where})`,
                  ]
                : []
        })
        return `login wall: ${walls.length ? walls.join('; ') : 'none seen'}`
    } catch {
        return 'login wall: unknown'
    }
}

// Whether reddit asks for a login on any of these kinds of page, until one of
// them loads again
export const isLoginWalled = async (kinds: WwwPageKind[]): Promise<boolean> => {
    try {
        const stored = ((await browser.storage.local.get({ [WWW_ROUTE_STATE_KEY]: null })) as any)[WWW_ROUTE_STATE_KEY]
        const state = readRouteState(stored, Date.now())
        return kinds.some(kind => !!loginWallOf(state[kind]))
    } catch {
        return false
    }
}

export interface WwwHtmlFetcher {
    fetchHtml: FetchHtml
    // The route that last served each kind of page, for the lookup's log line
    servedRoutes: () => Partial<Record<WwwPageKind, WwwRoute>>
    // Whether a request for this kind of page went out. None does while its
    // routes or its login page rest.
    asked: (kind: WwwPageKind) => boolean
    // A www.reddit.com tab that can answer was open, as the popup counts one
    withTab: boolean
}

// kind: one kind of page for every fetch, rather than each URL's own
export const getWwwHtmlFetcher = async ({ kind: ownKind }: { kind?: WwwPageKind } = {}): Promise<WwwHtmlFetcher> => {
    const unlinked = !!ownKind && UNLINKED_KINDS.has(ownKind)
    const once = !!ownKind && ONE_REQUEST_KINDS.has(ownKind)
    let tabs: any[] = []
    try {
        if (!unlinked && typeof chrome !== 'undefined' && chrome.tabs) {
            tabs = await browser.tabs.query({ url: ['https://www.reddit.com/*'] })
        }
    } catch {
        /* no tabs API in this context */
    }
    const tab = tabs.find(t => t.id != null && canTabAnswer(t))
    let contentScriptAlive = !!tab
    let injectionUsable = !!tab
    const tabUsable = () => contentScriptAlive || injectionUsable

    let state: WwwRouteState = {}
    // The early tries as last read or saved, and this fetcher's own since
    let savedTries: EarlyTry[] = []
    const newTries: EarlyTry[] = []
    const earlyTries = () => [...savedTries, ...newTries]
    try {
        const stored = (await browser.storage.local.get([
            WWW_ROUTE_STATE_KEY,
            WWW_EARLY_TRIES_KEY,
            ...OLD_ROUTE_STATE_KEYS,
        ])) as any
        state = readRouteState(stored[WWW_ROUTE_STATE_KEY], Date.now())
        savedTries = readEarlyTries(stored[WWW_EARLY_TRIES_KEY], Date.now())
        if (OLD_ROUTE_STATE_KEYS.some(key => stored[key] !== undefined)) {
            await browser.storage.local.remove(OLD_ROUTE_STATE_KEYS)
        }
    } catch {
        /* ignored */
    }
    const order = wwwRouteOrder(await getRemoteWwwRouteOrder().catch(() => ({})))
    // Every route's request carries the logged-out cookie jar's marker, so
    // reddit gets back the cookies it set (public-cookies.ts). A fault there
    // never stops a lookup: its requests then go out as they used to.
    const mark = unlinked ? (url: string) => url : await publicViewMarking().catch(() => (url: string) => url)
    // When the jar those cookies come from began, or 0 for none
    const jarSince = unlinked ? 0 : await publicJarSince()
    let dirty = false
    // One fetcher's save at a time: a check's fetcher and monitoring's can
    // save at once, and the later write would put back the other's stale copy
    const saveState = async () => {
        if (!dirty) {
            return
        }
        dirty = false
        try {
            await oneAtATime(WWW_ROUTE_STATE_KEY, async () => {
                const stored = (await browser.storage.local.get([WWW_ROUTE_STATE_KEY, WWW_EARLY_TRIES_KEY])) as any
                mergeRouteState(state, readRouteState(stored[WWW_ROUTE_STATE_KEY], Date.now()))
                // Another lookup's early tries stay beside this one's
                const mine = newTries.length
                const tries = [...readEarlyTries(stored[WWW_EARLY_TRIES_KEY], Date.now()), ...newTries]
                    .sort((a, b) => a.t - b.t)
                    .slice(-EARLY_TRIES_IN_A_ROW)
                await browser.storage.local.set({
                    [WWW_ROUTE_STATE_KEY]: state,
                    ...(mine > 0 && { [WWW_EARLY_TRIES_KEY]: tries }),
                })
                savedTries = tries
                newTries.splice(0, mine)
            })
        } catch {
            /* ignored */
        }
    }
    const kindState = (kind: WwwPageKind): KindState => (state[kind] ||= { routes: {} })

    // Whether the tab's content script answers a message that sends Reddit
    // nothing. Anything but its true (no script yet, an older one, no answer in
    // time) is a no.
    const tabAnswers = async (): Promise<boolean> => {
        try {
            return (
                (await withTimeout(browser.tabs.sendMessage(tab.id, { action: WWW_TAB_READY }), 'tab check')) === true
            )
        } catch {
            return false
        }
    }

    // Rejects with Reddit's HTTP failure when the tab got one, and with an
    // 'unavailable' RouteError when neither tab leg can run.
    const fetchViaTab = async (url: string, cache: WwwRouteCache): Promise<string> => {
        // A thread read asks first whether a content script is there to send
        // its one request (ONE_REQUEST_KINDS): asking sends Reddit nothing
        if (once && contentScriptAlive && !(await tabAnswers())) {
            contentScriptAlive = false
            dlog('feed', '[reveddit] no content script answered in the www tab, so the thread read is injected')
        }
        if (contentScriptAlive) {
            let response: any
            try {
                response = await withTimeout(
                    browser.tabs.sendMessage(tab.id, { action: 'fetch-www-profile-public', url, cache }),
                    'content-script fetch',
                )
            } catch (err: any) {
                response = undefined
                // No receiver (the tab predates the extension's install or
                // update, so its content script is orphaned) or no answer in
                // time. Logged because this transition decides which leg
                // produced every page — without it, "tab open but still
                // unknown" can't distinguish a dead tab leg from Reddit
                // serving the tab's same-origin fetches unreadable pages
                // (issue #14, 2nd paste).
                dlog(
                    'feed',
                    `[reveddit] content-script www fetch failed${once ? '' : ', trying an injected fetch'}:`,
                    String(err?.message || err),
                )
            }
            if (response === undefined) {
                contentScriptAlive = false
                if (once) {
                    throw new RouteError('www.reddit.com tab request error: no answer', 'network')
                }
            } else {
                // The content script answered, so Reddit answered the tab. The
                // injected fetch would make the same request and get the same
                // answer.
                throwIfLoginRedirect(response?.redirectedTo)
                if (response?.success && typeof response.html === 'string') {
                    return response.html
                }
                const status = Number(response?.status)
                if (status) {
                    throw httpFailure(status)
                }
                throw new RouteError(`www.reddit.com tab request error: ${response?.error || 'no answer'}`, 'network')
            }
        }
        if (injectionUsable) {
            try {
                return await _fetchViaExecuteScript(tab.id, url, publicViewInit(cache))
            } catch (err: any) {
                if (!(err instanceof RouteError) || err.failure !== 'unavailable') {
                    throw err
                }
                // Injection itself unavailable (tab closed/navigated mid-cycle,
                // API missing): no tab route is tried again this lookup.
                injectionUsable = false
                // A thread read's injected script may have sent its request
                // before it failed: its page went away, or it didn't end in time
                if (once && err.message !== NO_SCRIPTING) {
                    throw new RouteError(`www.reddit.com tab request error: ${err.message}`, 'network')
                }
                dlog('feed', '[reveddit] executeScript fetch unavailable, skipping tab routes:', err.message)
            }
        }
        throw new RouteError('www tab fetch unavailable', 'unavailable')
    }

    // The URL goes out marked; the caller keeps the plain one, which a
    // challenge's answer builds on. Once reddit answers, the next request waits
    // for the answer's cookies to be kept: the block page sets some too.
    const fetchOnRoute = async (route: WwwRoute, url: string): Promise<string> => {
        const { leg, cache } = parseWwwRoute(route)
        const sent = mark(url)
        const since = Date.now()
        try {
            const html = await (leg === 'tab' ? fetchViaTab(sent, cache) : fetchWwwHtml_viaBackground(sent, cache))
            await publicCookiesSettled(sent, since)
            return html
        } catch (err: any) {
            if (!(err instanceof RouteError) || err.status) {
                await publicCookiesSettled(sent, since)
            }
            throw err
        }
    }

    const noteRefusal = (kind: WwwPageKind, route: WwwRoute, err: RouteError, early: boolean) => {
        const now = Date.now()
        const own = kindState(kind).routes
        const is403 = err.status === 403
        own[route] = {
            t: now,
            until: now + (is403 || early ? WWW_HARD_REFUSAL_MS : WWW_SOFT_REFUSAL_MS),
            blocks: (own[route]?.blocks || 0) + (is403 ? 1 : 0),
            ...(early && { due: dueAt(own[route]!) }),
        }
        dirty = true
    }
    // The log says when early tries stop, and when they go on after that
    const noteEarlyTry = (loaded: boolean) => {
        const before = earlyTries()
        newTries.push({ t: Date.now(), loaded })
        const stop = earlyStop(earlyTries(), Date.now())
        if (stop || (before.length && earlyStop(before, before[before.length - 1].t))) {
            const how = stop ? `stop until ${new Date(stop.until).toISOString()}: ${stop.why}` : 'go on again'
            dlog('feed', `[reveddit] early tries at www profile pages after a 403 ${how}`)
        }
    }
    // A served page also ends the kind's login wall: served moves past it. And
    // every route's count of 403s starts over.
    const noteServed = (kind: WwwPageKind, route: WwwRoute, refused: string[]) => {
        const own = kindState(kind)
        const now = Date.now()
        const wall = loginWallOf(own)
        if (own.routes[route]?.until) {
            own.routes[route] = { t: now }
            dirty = true
        }
        for (const record of Object.values(own.routes)) {
            if (record.blocks) {
                record.blocks = 0
                dirty = true
            }
        }
        if (own.served?.route !== route || wall) {
            const changed = own.served?.route !== route
            own.served = { route, t: now }
            dirty = true
            if (wall) {
                dlog(
                    'feed',
                    `[reveddit] www ${kind} pages load logged out again, after asking for a login since ` +
                        new Date(wall.since).toISOString(),
                )
            }
            if (changed) {
                dlog(
                    'feed',
                    `[reveddit] www route for ${kind} pages is now ${route}` +
                        (refused.length ? ` (refused: ${refused.join(', ')})` : ''),
                )
            }
        }
    }
    const noteLoginWall = (kind: WwwPageKind, route: WwwRoute, err: RouteError) => {
        if (unlinked) return
        const own = kindState(kind)
        const now = Date.now()
        const ongoing = loginWallOf(own)
        const where = err.message.replace(`${LOGIN_WALL_MESSAGE}: `, '')
        own.login = { since: ongoing?.since || now, t: now, where }
        dirty = true
        if (!ongoing) {
            dlog(
                'feed',
                `[reveddit] www ${kind} pages ask for a login (${route}: ${where}); no other route is tried, ` +
                    `and ${kind} pages are fetched once an hour until one loads` +
                    (HELD_KINDS.has(kind) ? ', or at once after the logged-out cookies start over' : ''),
            )
        }
    }

    const failureLogged = new Set<WwwPageKind>()
    const asked = new Set<WwwPageKind>()
    const fetchKind = async (kind: WwwPageKind, url: string, accept?: (html: string) => boolean) => {
        const routes = kindState(kind).routes
        const now = Date.now()
        const wall = loginWallOf(state[kind])
        if (wall && now - wall.t < LOGIN_WALL_REST_MS && !(HELD_KINDS.has(kind) && jarSince >= wall.t)) {
            throw new RouteError(
                `${LOGIN_WALL_MESSAGE}: ${wall.where}, since ${new Date(wall.since).toISOString()} ` +
                    `(next try after ${new Date(wall.t + LOGIN_WALL_REST_MS).toISOString()})`,
                'login',
            )
        }
        const restingUntil = (route: WwwRoute) => routes[route]?.until || 0
        // When a route was last refused this kind of page: 0 when it never was,
        // or has served one since, which ends its record's rest
        const refusedAt = (route: WwwRoute) => (routes[route]?.until ? routes[route]!.t : 0)
        const usable = order.filter(route => !route.startsWith('tab:') || tabUsable())
        const resting = new Set(usable.filter(route => restingUntil(route) > now))
        // The profile hold (explained above): each route a 403 rested waits out
        // its own time, and is then tried in the next fetch that needs it
        const blocked = new Set([...resting].filter(route => HELD_KINDS.has(kind) && restsAfter403(routes[route])))
        const stopped = !!earlyStop(earlyTries(), now)
        const held = new Set(
            [...blocked].filter(route => isFresh(routes[route]!.t, holdMs(routes[route]!, stopped), now)),
        )
        // Resting routes follow the rest, soonest back first. All stay
        // fallbacks, since one may turn out unable to run (a tab route with
        // its tab gone), but of those with no hold, only the first that sends a
        // request is tried, and the same of those whose hold is over while early
        // tries are stopped.
        const candidates = [
            ...usable.filter(route => !resting.has(route)),
            ...[...resting].filter(route => !held.has(route)).sort((a, b) => restingUntil(a) - restingUntil(b)),
        ]
        // The profile's older pages start with the route its first pages load
        // by, unless it's resting after a refusal here since it began to
        const first = kind === 'profile-partial' ? state.profile?.served : undefined
        if (first && !(resting.has(first.route) && routes[first.route]!.t > first.t)) {
            candidates.sort((a, b) => Number(b === first.route) - Number(a === first.route))
        }
        // A thread read (ONE_REQUEST_KINDS): the profile's route, then the one
        // refused longest ago, then resting routes, and last the routes a 403
        // rests for the profile's first pages
        if (once) {
            const served = state.profile?.served
            const isProfileRoute = (route: WwwRoute) =>
                served?.route === route &&
                (refusedAt(route) <= served.t || (!restsAfter403(routes[route]) && !resting.has(route)))
            const profileRefused = (route: WwwRoute) => {
                const record = state.profile?.routes[route]
                return restsAfter403(record) && record!.until! > now
            }
            const rank = (route: WwwRoute) =>
                profileRefused(route) ? 3 : isProfileRoute(route) ? 0 : resting.has(route) ? 2 : 1
            candidates.sort((a, b) => rank(a) - rank(b) || (rank(a) === 1 ? refusedAt(a) - refusedAt(b) : 0))
        }
        const refused: string[] = []
        // How each route tried ended: a status, 'network', or the page's verdict
        const outcomes: string[] = []
        // The same for starting the cookies over (below), without the route
        // tried while it rests for a reason other than a 403
        const deciding: string[] = []
        const ended = (outcome: string, oneOfMany: boolean) => {
            outcomes.push(outcome)
            if (!oneOfMany) deciding.push(outcome)
        }
        let failure: RouteError | null = null
        let unreadable: string | null = null
        // Which resting routes were tried: blocked ones (true), others (false)
        const restingTried = new Set<boolean>()
        // A resting route left untried, so not every route answered
        let untried = false
        const refusedEverywhere = () => !untried && outcomes.length > 0 && outcomes.every(o => o === '403')
        // The routes' records as this fetch found them
        const before = { ...routes }
        // What each route asked again after its hold got, to judge the waits by
        const again: string[] = []
        const noteAgain = (route: WwwRoute, answer: string, early: boolean) => {
            if (blocked.has(route)) {
                again.push(`${route} ${answer} after ${Math.round((now - before[route]!.t) / 60000)} min`)
            }
            if (early && answer !== 'network') noteEarlyTry(answer === 'loaded')
        }
        try {
            for (const route of candidates) {
                if (route.startsWith('tab:') && !tabUsable()) {
                    continue
                }
                if (once && outcomes.length) {
                    untried = true
                    break
                }
                const oneOfMany = resting.has(route) && !blocked.has(route)
                if (resting.has(route) && (oneOfMany || stopped) && restingTried.has(blocked.has(route))) {
                    untried = true
                    continue
                }
                // The try before this one may have been the last, or the day's one
                const early = blocked.has(route) && Date.now() < dueAt(routes[route]!)
                if (early && earlyStop(earlyTries(), Date.now())) {
                    untried = true
                    continue
                }
                if (refused.length && _wwwRouteTiming.switchDelayMs > 0) {
                    await new Promise(r => setTimeout(r, _wwwRouteTiming.switchDelayMs))
                }
                let html: string
                try {
                    html = await fetchOnRoute(route, url)
                    asked.add(kind)
                } catch (err: any) {
                    if (err.failure === 'unavailable') {
                        continue
                    }
                    asked.add(kind)
                    if (!(err instanceof RouteError)) {
                        throw err
                    }
                    if (err.failure === 'login') {
                        noteLoginWall(kind, route, err)
                        throw err
                    }
                    if (resting.has(route)) restingTried.add(blocked.has(route))
                    noteRefusal(kind, route, err, early)
                    noteAgain(route, describeFailure(err), early)
                    ended(describeFailure(err), oneOfMany)
                    refused.push(`${route} ${describeFailure(err)}`)
                    // A 403 decides what the whole fetch reports
                    if (!failure || (err.status === 403 && failure.status !== 403)) {
                        failure = err
                    }
                    continue
                }
                if (resting.has(route)) restingTried.add(blocked.has(route))
                const verdict = judgePage(html, url, accept)
                if (verdict === 'challenge' && !once) {
                    return html
                }
                if (verdict === 'served') {
                    noteAgain(route, 'loaded', early)
                    noteServed(kind, route, refused)
                    return html
                }
                if (verdict === 'login') {
                    const err = loginWallError('served a login page in place of the page asked for')
                    noteLoginWall(kind, route, err)
                    throw err
                }
                const err = new RouteError(`www.reddit.com request refused: ${verdict}`, 'refused')
                noteRefusal(kind, route, err, early)
                noteAgain(route, verdict, early)
                ended(verdict, oneOfMany)
                refused.push(`${route} ${verdict}`)
                if (verdict === 'unrecognized') {
                    unreadable = html
                }
                failure ||= err
            }
            // An unlinked kind's read carries no cookies at all, so a 403 from
            // every route is its page kept from every signed-out reader (a
            // members-only community's), not the routes refused: none rests
            if (unlinked && refusedEverywhere()) {
                for (const route of candidates) {
                    if (before[route]) routes[route] = before[route]
                    else delete routes[route]
                }
            }
        } finally {
            if (again.length) {
                dlog('feed', `[reveddit] www ${kind} pages asked for again after a 403: ${again.join(', ')}`)
            }
            await saveState()
        }
        // Reddit refused the monitored profile's own page on every route that
        // tried it, with its block page, its captcha or a challenge it wouldn't
        // take: the logged-out cookies may be what it refuses, so the next
        // lookup may start them over (public-cookies.ts). Not a network error,
        // which says nothing about them; a page the parsers can't read has a
        // slower start-over of its own (notePublicViewUnreadable), and a login
        // page a faster one (notePublicViewLoginWall). A route tried while it
        // rests for another reason counts only when no other answered: a tab
        // whose requests keep failing would otherwise keep the cookies for as
        // long as they fail.
        const said = deciding.length ? deciding : outcomes
        if (HELD_KINDS.has(kind) && said.length && said.every(o => START_OVER_OUTCOMES.has(o))) {
            await requestPublicCookiesStartOver(`${kind} pages refused (${refused.join(', ')})`)
        }
        if (refused.length > 1 && !failureLogged.has(kind) && !(unlinked && refusedEverywhere())) {
            failureLogged.add(kind)
            dlog(
                'feed',
                `[reveddit] every www route tried for ${kind} pages failed (${refused.join(', ')}); ` +
                    `refused routes rest ${WWW_SOFT_REFUSAL_MS / 60000} min, or ${WWW_HARD_REFUSAL_MS / 3600000} h after a 403`,
            )
        }
        // A page no route could read goes back to the caller, which says why
        if (unreadable !== null) {
            return unreadable
        }
        if (!failure && held.size) {
            const next = Math.min(...[...held].map(route => routes[route]!.t + holdMs(routes[route]!, stopped)))
            throw new RouteError(
                `${httpFailure(403).message} (every route that can run got a 403 for ${kind} pages; ` +
                    `next try after ${new Date(next).toISOString()})`,
                'refused',
                403,
            )
        }
        if (!failure) {
            throw new RouteError('no www fetch route available', 'unavailable')
        }
        throw new RouteError(
            `${failure.message} (refused: ${refused.join(', ')})`,
            failure.failure,
            failure.status,
            refusedEverywhere(),
        )
    }

    // One fetch at a time per kind of page, so the comments and posts feeds
    // (fetched in parallel) don't both try a refused route, and each fetch
    // starts from what the one before it learned. The queue keeps only the
    // settled outcome, not the page.
    const queues: Partial<Record<WwwPageKind, Promise<unknown>>> = {}
    const fetchHtml: FetchHtml = (url, accept) => {
        const kind = ownKind || wwwPageKind(url)
        const run = (queues[kind] || Promise.resolve()).then(() => fetchKind(kind, url, accept))
        queues[kind] = run.then(
            () => undefined,
            () => undefined,
        )
        return run
    }
    return {
        fetchHtml,
        servedRoutes: () =>
            Object.fromEntries(
                WWW_PAGE_KINDS.filter(kind => state[kind]?.served).map(kind => [kind, state[kind]!.served!.route]),
            ),
        asked: kind => asked.has(kind),
        withTab: !!tab,
    }
}
