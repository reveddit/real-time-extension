import { noteLoginAsked } from './collapse-check'
import { dlog } from './diaglog'
import { OWN_LISTING_QUERY } from './common'
import { setWarningBadge } from './storage'
import { hasRedditLoginCookie, isViewerConnecting } from './viewer'
import { MECHANISM_ME_CHALLENGE } from './news'
import { solveChallenge } from './parse_html/new'
import {
    getHiddenAccount,
    isStreakLong,
    isSuspended,
    isSuspensionAskDue,
    LoginCheck,
    noteSuspension,
    recordStreak,
    SuspensionReading,
} from './lookup-status'
import { rehydrateStoredRedditCookies } from './reddit-cookies'
import { flagIfRateLimited, isMechanismDisabled } from './request-gates'
import { fetchLoggedIn, withDeadline, UNCACHED_MODES, WWW_FETCH_TIMEOUT_MS } from './logged-in-fetch'

// Consecutive refusals of the logged-in detection path, mirroring
// recordWwwDetectOutcome in lookup-status.ts: one is noise, a streak means
// reddit isn't accepting the login. Definite outcomes (a username, or a clean logged-out
// response) reset the streak. Only the monitoring cycle records outcomes.
export const LOGGED_IN_VIEW_UNAVAILABLE = 'logged_in_view_unavailable'

// The warnings that finding the user signed in settles: nobody was signed in,
// or the login check wasn't answering. The rest are about checks a login
// doesn't fix (the logged-out view, a login wall, the second account), which
// only their own recovery ends.
export const isSettledByLogin = (status: unknown): boolean =>
    status === 'needs_user' || status === LOGGED_IN_VIEW_UNAVAILABLE

const LOGIN_DETECT_FAILURES_KEY = 'login_detect_consecutive_failures'

// Reddit turned a login check or a listing away. A network error, an outage or a
// rate limit is no such answer, and says nothing about the login.
export const isLoginRefusal = (failure = ''): boolean => /(status|request failed:) 40[13]\b|non-JSON/.test(failure)

// Reddit keeps refusing the login check and the user's listing
export const isLoginKeptOut = () => isStreakLong(LOGIN_DETECT_FAILURES_KEY)

export const recordLoginDetectOutcome = (indeterminate: boolean) =>
    recordStreak(
        LOGIN_DETECT_FAILURES_KEY,
        !indeterminate,
        n => dlog('auth', `[reveddit] login detection indeterminate — consecutive failures: ${n}`),
        () => setWarningBadge(LOGGED_IN_VIEW_UNAVAILABLE),
    )

// The logged-in user's own listing, read with their login, which is put back
// first if the browser lost it. flag: what a failed read's status sets off, a
// 429's backoff and a 403's warning; the JSON tried from the profile pages
// (own-pages.ts tryOwnJson) keeps the backoff and no warning.
export const lookupItemsByLoggedInUserWithAuth = (flag: (error: Error) => void = flagIfRateLimited) =>
    rehydrateStoredRedditCookies().then(() => {
        const url = `https://www.reddit.com/user/me.json${OWN_LISTING_QUERY}`
        // The body too: one that stalls would hold up the cycle
        return withDeadline(WWW_FETCH_TIMEOUT_MS, signal =>
            fetchLoggedIn(url, { signal, modes: UNCACHED_MODES })
                .then(({ response }) => {
                    if (response.ok) {
                        // A challenge comes with a 200, and it's a refusal all
                        // the same. A body the deadline cut off isn't one.
                        return response.json().catch(error => {
                            throw signal.aborted ? error : new Error('non-JSON listing from www.reddit.com')
                        })
                    } else {
                        throw new Error(`www.reddit.com request failed: ${response.status}`)
                    }
                })
                .then(data => {
                    if (data && data.data && data.data.children) {
                        return data.data.children
                    }
                    throw new Error('Invalid data format from www.reddit.com')
                }),
        ).catch(error => {
            flag(error)
            throw error
        })
    })

// --- Logged-in-user detection ---
// Tri-state so callers can tell "definitely logged out" from "couldn't
// determine" (challenge page, 429, network failure). The old boolean-null shape
// collapsed both into null, and monitoring silently skipped every cycle when a
// client's /api/me.json was WAF-challenged — zero detections, no visible error.
export interface LoginDetectResult {
    user: string | null
    // True when no probe produced a definite answer. Monitoring treats this as
    // "detection channel broken" (badge after a streak, grace mode), never as
    // "logged out".
    indeterminate: boolean
    reason?: string
    // True when the browser holds no login cookie, so Reddit wasn't asked:
    // its "nobody" is the browser's word, not Reddit's
    unasked?: boolean
    // Reddit says the account is suspended, as it also does of one it only asks to
    // verify (lookup-status.ts isSuspended)
    suspended?: boolean
}

// Retry-with-solution when me.json serves the string-doubling challenge, same
// solver as the absent-verification path. Remote-gated (MECHANISM_ME_CHALLENGE)
// with the usual dev override (highest priority):
//   chrome.storage.local.set({ dev_disable_me_challenge_solve: true })  // or false
//   chrome.storage.local.remove('dev_disable_me_challenge_solve')       // defaults
const DEV_DISABLE_ME_CHALLENGE_KEY = 'dev_disable_me_challenge_solve'

const isMeChallengeSolveDisabled = () =>
    isMechanismDisabled(DEV_DISABLE_ME_CHALLENGE_KEY, MECHANISM_ME_CHALLENGE, false)

type MeProbe =
    | { state: 'user'; user: string; suspended?: boolean }
    | { state: 'loggedOut' }
    // status: reddit's answer's, when there was one
    | { state: 'indeterminate'; reason: string; html?: string; status?: number }

// How one read of a me.json URL goes out: with the browser's login, or with a
// Firefox private window's own (tab-login.ts)
export type MeSend = (url: string, signal: AbortSignal) => Promise<Response>
const sendWithLogin: MeSend = async (url, signal) =>
    (await fetchLoggedIn(url, { signal, modes: UNCACHED_MODES })).response

// One read of an /api/me.json URL, classified. Logged-out is only concluded
// from a clean 2xx JSON body without a username; every other shape (non-2xx,
// HTML/challenge, network error, no answer by the deadline) is indeterminate.
// The deadline covers the body too: one that stalls would hold up the cycle.
const probeMeJson = (url: string, send: MeSend = sendWithLogin, ms = WWW_FETCH_TIMEOUT_MS): Promise<MeProbe> =>
    withDeadline(ms, async signal => {
        let response: Response
        try {
            response = await send(url, signal)
        } catch (err: any) {
            return { state: 'indeterminate', reason: `network error: ${String(err?.message || err)}` }
        }
        if (!response.ok) {
            return { state: 'indeterminate', reason: `status ${response.status}`, status: response.status }
        }
        let text: string
        try {
            text = await response.text()
        } catch (err: any) {
            return { state: 'indeterminate', reason: `body read failed: ${String(err?.message || err)}` }
        }
        try {
            const data = JSON.parse(text)
            const { name, is_suspended } = data?.data || {}
            if (!name) return { state: 'loggedOut' }
            return { state: 'user', user: String(name), ...(is_suspended === true && { suspended: true }) }
        } catch {
            return {
                state: 'indeterminate',
                reason: 'non-JSON response (challenge or HTML page)',
                html: text,
                status: response.status,
            }
        }
    })

// send and ms: as probeMeJson's, for each of its reads
export const probeMeJsonWithChallengeRetry = async (
    host: string,
    log = dlog,
    send?: MeSend,
    ms?: number,
): Promise<MeProbe> => {
    const targetUrl = `https://${host}/api/me.json`
    let probe = await probeMeJson(targetUrl, send, ms)
    if (probe.state === 'indeterminate' && probe.html && !(await isMeChallengeSolveDisabled())) {
        const solutionUrl = solveChallenge(probe.html, targetUrl)
        if (solutionUrl) {
            log('auth', `[reveddit] me.json challenge detected on ${host} — retrying with solution`)
            probe = await probeMeJson(solutionUrl, send, ms)
        }
    }
    if (probe.state === 'indeterminate') {
        // Keep the historical line shape: a challenge/HTML response is otherwise
        // indistinguishable from "not logged in" when debugging connect issues.
        log('auth', `getLoggedinUser direct fetch failed (${targetUrl}): ${probe.reason}`)
    }
    return probe
}

// Its lines go to log, so the welcome page's poll can keep its misses out of the
// stored log (background.ts)
export const getLoggedinUserDetailed = async (log = dlog): Promise<LoginDetectResult> => {
    // Reddit answers a browser with no login with a refusal, not a clean
    // "nobody", so with none there's nothing to ask it. A login the browser
    // lost is put back first.
    if (!(await hasRedditLoginCookie())) {
        await rehydrateStoredRedditCookies()
        if (!(await hasRedditLoginCookie())) {
            return { user: null, indeterminate: false, unasked: true }
        }
    }

    // Pick a host: prefer old.reddit.com if an old.reddit tab is open (quarantine
    // opt-in lives there), otherwise default to www.reddit.com. With `cookies`
    // permission + reddit host_permissions the browser includes the user's real
    // session cookies even with no tab open.
    const pickHost = (): Promise<string> =>
        new Promise(hostResolve => {
            try {
                chrome.tabs.query({ url: ['*://old.reddit.com/*'] }, tabs => {
                    hostResolve(tabs && tabs.length > 0 ? 'old.reddit.com' : 'www.reddit.com')
                })
            } catch {
                hostResolve('www.reddit.com')
            }
        })

    const primaryHost = await pickHost()

    let probe = await probeMeJsonWithChallengeRetry(primaryHost, log)
    if (probe.state === 'user') {
        return { user: probe.user, indeterminate: false, suspended: probe.suspended }
    }
    let sawLoggedOut = probe.state === 'loggedOut'
    let lastReason: string | undefined = probe.state === 'indeterminate' ? probe.reason : undefined

    if (probe.state === 'indeterminate') {
        // Challenge/throttle flags are often per-host — a definite answer from
        // the other host is just as authoritative.
        const fallbackHost = primaryHost === 'www.reddit.com' ? 'old.reddit.com' : 'www.reddit.com'
        probe = await probeMeJsonWithChallengeRetry(fallbackHost, log)
        if (probe.state === 'user') {
            return { user: probe.user, indeterminate: false, suspended: probe.suspended }
        }
        sawLoggedOut = sawLoggedOut || probe.state === 'loggedOut'
        lastReason = probe.state === 'indeterminate' ? probe.reason : lastReason
    }

    // Last resort (pre-existing behavior): rehydrate any previously-stored
    // cookies and retry the primary host once.
    if (!sawLoggedOut) {
        const rehydrated = await rehydrateStoredRedditCookies()
        if (rehydrated) {
            probe = await probeMeJsonWithChallengeRetry(primaryHost, log)
            if (probe.state === 'user') {
                return { user: probe.user, indeterminate: false, suspended: probe.suspended }
            }
            if (probe.state === 'indeterminate') {
                log('auth', 'Failed to authenticate with stored cookies')
                lastReason = probe.reason
            }
            sawLoggedOut = sawLoggedOut || probe.state === 'loggedOut'
        }
    }

    if (sawLoggedOut) {
        return { user: null, indeterminate: false }
    }
    return { user: null, indeterminate: true, reason: lastReason || 'unknown' }
}

// Whether Reddit suspended the account, for a check that finds its profile missing.
// One that left out its login check to read a thread (collapse-check.ts) asks now,
// before it's the first to say that others can't see the account. It reads no thread
// then, and the next check may leave out its own instead. One on the person's profile
// pages, where none asks, does so now and then (lookup-status.ts isSuspensionAskDue).
export const readSuspension = async (username: string, login: LoginCheck): Promise<SuspensionReading> => {
    const isFirst = async () => !(await isSuspended(username)) && !(await getHiddenAccount(username))
    const asksNow = login === 'skipped' ? await isFirst() : login === 'never' && (await isSuspensionAskDue(username))
    let unsure = login === 'unanswered'
    if (asksNow) {
        // Not while a second account signs in, which Reddit would name instead
        const answer = (await isViewerConnecting()) ? undefined : await getLoggedinUserDetailed()
        unsure = answer?.user?.toLowerCase() !== username.toLowerCase()
        if (!unsure) await noteSuspension(username, answer?.suspended)
        if (!unsure && login === 'skipped') await noteLoginAsked(username, true)
    }
    const asked = asksNow || login === 'answered' || login === 'unanswered'
    return { suspended: await isSuspended(username), asked, unsure }
}

// Back-compat shape for callers that only care about the username (recovery,
// startup and install): resolves the username or null, never rejects.
export const getLoggedinUser = (log = dlog): Promise<string | null> => getLoggedinUserDetailed(log).then(r => r.user)

// Who the browser is signed in to reddit as, for the second account's sign-in
// (viewer.ts): it rejects when reddit gave no clean answer, which isn't the
// same as nobody being signed in
export const whoIsSignedIn = (log = dlog): Promise<string | null> =>
    getLoggedinUserDetailed(log).then(detail => {
        if (detail.indeterminate) {
            throw new Error(`reddit didn't say who's signed in (${detail.reason})`)
        }
        return detail.user
    })
