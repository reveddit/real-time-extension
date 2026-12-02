import browser from 'webextension-polyfill'
import { CAPABILITY_REST_KEY, getRemoteMechanism, resolveMechanismDisabled } from './news'
import { dlogSummary, dlog } from './diaglog'
import { setWarningBadge } from './common'
import { recordRateLimitHit, getRateLimitBackoffRemainingMs } from './storage'
import { isRateLimitError } from './parse_html/common'
import { oneAtATime } from './one-at-a-time'

// Methods reddit can refuse outright, each resting on its own: 'api_info'
// (api/info.json with the user's login, refused everywhere tried on
// 2026-10-24) and 'thread_json' (a thread's JSON with the user's login, which
// followed items read while api/info rests). One kind's refusal says nothing
// about another's, so they don't share a rest. A refused method rests, and each
// refusal in a row doubles the rest, up to a week. A blocked method then costs
// almost nothing, yet is tried again at least weekly, in case reddit restores
// it; one success ends the rest. Nothing gives up for good.
const RESTING_CAPABILITIES = ['api_info', 'thread_json'] as const
type RestingCapability = (typeof RESTING_CAPABILITIES)[number]

export const CAPABILITY_FIRST_REST_MS = 6 * 3600 * 1000

export const CAPABILITY_MAX_REST_MS = 7 * 24 * 3600 * 1000

interface CapabilityRest {
    // refusals in a row
    refusals: number
    until: number
    // when the first of them came
    since: number
}

export const capabilityRestMs = (refusals: number): number =>
    Math.min(CAPABILITY_FIRST_REST_MS * 2 ** Math.max(0, refusals - 1), CAPABILITY_MAX_REST_MS)

// A value from local storage: the fallback when it's missing or storage fails.
// storage.ts and news.ts each have their own readLocal: storage's must reject
// (its callers write back), and news can't import this module.
export const readLocal = async <T>(key: string, fallback: T): Promise<T> => {
    try {
        return ((await browser.storage.local.get({ [key]: fallback })) as any)[key] || fallback
    } catch {
        return fallback
    }
}

// Whether a stored time is recent, kept where the import-free logged-in fetch can use it
export { isFresh } from './logged-in-fetch'

// Whether a mechanism is switched off: the dev override in local storage wins,
// then the remote option, then the build default (also the answer if storage
// fails)
export const isMechanismDisabled = (devKey: string, mechanism: string, buildDefault: boolean): Promise<boolean> =>
    browser.storage.local
        .get({ [devKey]: null })
        .then(async (r: any) => {
            const dev = r[devKey]
            const remote = await getRemoteMechanism(mechanism)
            return resolveMechanismDisabled(dev === null ? null : !!dev, remote, buildDefault)
        })
        .catch(() => buildDefault)

const readCapabilityRests = () => readLocal<Partial<Record<RestingCapability, CapabilityRest>>>(CAPABILITY_REST_KEY, {})

// A rest further ahead than the longest one (the clock was set back) is
// ignored, so the next refusal starts a new rest rather than finding the old
// one still running
const isRestActive = (rest: CapabilityRest | undefined, now: number): boolean => {
    const left = Number(rest?.until) - now
    return left > 0 && left <= CAPABILITY_MAX_REST_MS
}

export const isCapabilityResting = async (capability: RestingCapability): Promise<boolean> =>
    isRestActive((await readCapabilityRests())[capability], Date.now())

const hoursText = (ms: number) => `${Math.round(ms / 3600000)} h`

// The rests are one object, which a refusal, a success and the news feed
// (news.ts) each rewrite whole, so each in its turn
export const noteCapabilityRefused = (capability: RestingCapability, why: string) =>
    oneAtATime(CAPABILITY_REST_KEY, async () => {
        const rests = await readCapabilityRests()
        const now = Date.now()
        const before = rests[capability]
        // Already resting: a path that doesn't honor the rest (a restore the
        // user started) adds no refusal; only the tries the rest allows count
        if (isRestActive(before, now)) {
            return
        }
        const refusals = (before?.refusals || 0) + 1
        const restMs = capabilityRestMs(refusals)
        rests[capability] = { refusals, until: now + restMs, since: before?.since || now }
        await browser.storage.local.set({ [CAPABILITY_REST_KEY]: rests })
        dlogSummary(
            'cycle',
            `[reveddit] ${capability} refused (${why}): resting ${hoursText(restMs)}, ` +
                `refusal ${refusals} in a row since ${new Date(rests[capability]!.since).toISOString()}`,
        )
    }).catch(() => {})

// Rests of methods this version no longer has ('legacy', 'legacy_info' and
// 'oauth', which 0.0.5.37 and earlier kept), in the rests' turn
export const dropRetiredRests = () =>
    oneAtATime(CAPABILITY_REST_KEY, async () => {
        const rests = await readLocal<Record<string, unknown>>(CAPABILITY_REST_KEY, {})
        const kept = Object.fromEntries(
            Object.entries(rests).filter(([name]) => (RESTING_CAPABILITIES as readonly string[]).includes(name)),
        )
        if (Object.keys(kept).length < Object.keys(rests).length) {
            await browser.storage.local.set({ [CAPABILITY_REST_KEY]: kept })
        }
    }).catch(() => {})

export const noteCapabilityWorked = (capability: RestingCapability) =>
    oneAtATime(CAPABILITY_REST_KEY, async () => {
        const rests = await readCapabilityRests()
        const before = rests[capability]
        if (!before) {
            return
        }
        delete rests[capability]
        await browser.storage.local.set({ [CAPABILITY_REST_KEY]: rests })
        dlogSummary(
            'cycle',
            `[reveddit] ${capability} works again, after ${before.refusals} refusals since ${new Date(before.since).toISOString()}`,
        )
    }).catch(() => {})

// Only a 429 is rate limiting. A 403 is a block (challenge page, structural
// block on unauthenticated JSON) and gets its own status so the popup and
// support triage stop calling it rate limiting.
const RATE_LIMIT_STATUSES = new Set([429])

// The HTTP status a failed request's message names ('request failed: 403'), or 0
export const failedStatus = (err: unknown): number =>
    Number(/request failed: (\d+)/.exec(String((err as Error)?.message ?? err ?? ''))?.[1]) || 0

export const flagIfRateLimited = (err: Error) => {
    const status = failedStatus(err)
    if (!status) return
    if (RATE_LIMIT_STATUSES.has(status)) {
        setWarningBadge('rate_limited')
    } else if (status === 403) {
        setWarningBadge('reddit_blocked')
    }
    // Only a real 429 means rate-limited. A 403 is Reddit's structural block on
    // unauthenticated JSON requests (it happens every cycle now), so it must NOT
    // trigger backoff — otherwise the alarm would needlessly pause monitoring.
    if (status === 429) {
        dlog('ratelimit', '[reveddit] 429 from Reddit — scheduling monitoring backoff')
        recordRateLimitHit()
    }
}

// Reddit is rate limiting: a 429 started a backoff that hasn't run out. A 429
// stops the loop that saw it (noteRateLimited); the later steps of the cycle
// ask this before sending anything.
export const isRateLimitedNow = async (): Promise<boolean> => (await getRateLimitBackoffRemainingMs()) > 0

// A 429 enters the shared backoff and tells the caller to stop its loop. Only
// a 429: a 403 is about one route, which the fetcher already moved off.
export const noteRateLimited = (err: any): boolean => {
    if (!isRateLimitError(err)) {
        return false
    }
    flagIfRateLimited(err instanceof Error ? err : new Error(String(err)))
    return true
}

// Gentle resume after a 429: for a while after the last recorded hit, halve the
// verification burst and double its spacing, so the first cycle back from a
// backoff doesn't immediately re-trip the limiter (which for a heavy commenter
// turns into a permanent skip-verify-skip loop — issue #14's suspected shape).
export const RECENT_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000
