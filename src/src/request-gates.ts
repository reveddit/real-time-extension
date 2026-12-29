import browser from 'webextension-polyfill'
import { CAPABILITY_REST_KEY, getRemoteMechanism, resolveMechanismDisabled } from './news'
import { dlogSummary, dlog } from './diaglog'
import {
    recordRateLimitHit,
    getRateLimitBackoffRemainingMs,
    getRateLimitHits,
    CLEAN_CYCLE_KEY,
    EXTRAS_HALVED_MS,
    setWarningBadge,
} from './storage'
import { isRateLimitError } from './parse_html/common'
import { oneAtATime } from './one-at-a-time'

// Methods reddit can refuse outright, each resting on its own: 'api_info'
// (api/info.json with the user's login, refused everywhere tried on
// 2026-10-24), 'thread_json' (a thread's JSON with the user's login, which
// followed items read while api/info rests), 'own_json' (the person's own
// list as JSON, which their profile pages stand in for while it rests,
// own-pages.ts), 'viewer_json' (the second account's JSON, whose profile
// pages it reads in its place meanwhile, viewer-lookup.ts), and what the bridge
// asks for reveddit.com, by kind, with the web pages that stand in for it
// (bridge-pages.ts): 'bridge_lists', 'bridge_abouts', 'bridge_threads',
// 'bridge_subreddits' and 'bridge_pages'. One kind's refusal
// says nothing about another's, so they don't share a rest. A refused method
// rests, and each refusal in a row doubles the rest, up to a week. A blocked
// method then costs almost nothing, yet is tried again at least weekly, in
// case reddit restores it; one success ends the rest. Nothing gives up for good.
const BRIDGE_CAPABILITIES = [
    'bridge_lists',
    'bridge_abouts',
    'bridge_threads',
    'bridge_subreddits',
    'bridge_pages',
] as const
const RESTING_CAPABILITIES = ['api_info', 'thread_json', 'own_json', 'viewer_json', ...BRIDGE_CAPABILITIES] as const
export type RestingCapability = (typeof RESTING_CAPABILITIES)[number]

export const CAPABILITY_FIRST_REST_MS = 6 * 3600 * 1000

export const CAPABILITY_MAX_REST_MS = 7 * 24 * 3600 * 1000

// The own list's first rest is short (the owner, 12-19): its profile pages
// check less than the JSON does, so the JSON is tried again after 15 minutes,
// then 30, and so on. The second account's pages too (step 8), and the bridge's,
// which give the site less at a time than the JSON.
export const OWN_JSON_FIRST_REST_MS = 15 * 60 * 1000
const FIRST_REST_MS: Partial<Record<RestingCapability, number>> = {
    own_json: OWN_JSON_FIRST_REST_MS,
    viewer_json: OWN_JSON_FIRST_REST_MS,
    ...Object.fromEntries(BRIDGE_CAPABILITIES.map(name => [name, OWN_JSON_FIRST_REST_MS])),
}
// The bridge asks only when someone uses the site, so a try costs little: the
// JSON gets one at least every 6 hours, and the pages, which nothing stands in
// for, every hour
const BRIDGE_MAX_REST_MS = 6 * 3600 * 1000
const MAX_REST_MS: Partial<Record<RestingCapability, number>> = {
    ...Object.fromEntries(BRIDGE_CAPABILITIES.map(name => [name, BRIDGE_MAX_REST_MS])),
    bridge_pages: 3600 * 1000,
}

interface CapabilityRest {
    // refusals in a row
    refusals: number
    until: number
    // when the first of them came
    since: number
}

export const capabilityRestMs = (refusals: number, capability?: RestingCapability): number =>
    Math.min(
        (FIRST_REST_MS[capability!] ?? CAPABILITY_FIRST_REST_MS) * 2 ** Math.max(0, refusals - 1),
        MAX_REST_MS[capability!] ?? CAPABILITY_MAX_REST_MS,
    )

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
export const isRestActive = (rest: CapabilityRest | undefined, now: number): boolean => {
    const left = Number(rest?.until) - now
    return left > 0 && left <= CAPABILITY_MAX_REST_MS
}

export const isCapabilityResting = async (capability: RestingCapability): Promise<boolean> =>
    isRestActive((await readCapabilityRests())[capability], Date.now())

// Hours, or minutes for a rest under an hour
const durationText = (ms: number) => (ms < 3600000 ? `${Math.round(ms / 60000)} min` : `${Math.round(ms / 3600000)} h`)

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
        const restMs = capabilityRestMs(refusals, capability)
        rests[capability] = { refusals, until: now + restMs, since: before?.since || now }
        await browser.storage.local.set({ [CAPABILITY_REST_KEY]: rests })
        dlogSummary(
            'cycle',
            `[reveddit] ${capability} refused (${why}): resting ${durationText(restMs)}, ` +
                `refusal ${refusals} in a row since ${new Date(rests[capability]!.since).toISOString()}`,
        )
    }).catch(() => {})

// A try the rest allowed that said nothing either way (an outage, no answer):
// the next try comes after ms, with no refusal added. Only for a rest kept.
export const postponeCapabilityRest = (capability: RestingCapability, ms: number) =>
    oneAtATime(CAPABILITY_REST_KEY, async () => {
        const rests = await readCapabilityRests()
        const before = rests[capability]
        if (!before) return
        rests[capability] = { ...before, until: Date.now() + ms }
        await browser.storage.local.set({ [CAPABILITY_REST_KEY]: rests })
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

// A rest that says nothing any more, as the second account's when another
// connects or it disconnects: dropped with no line, as nothing was tried
export const forgetCapabilityRest = (capability: RestingCapability) =>
    oneAtATime(CAPABILITY_REST_KEY, async () => {
        const rests = await readCapabilityRests()
        if (!rests[capability]) return
        delete rests[capability]
        await browser.storage.local.set({ [CAPABILITY_REST_KEY]: rests })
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

// extra: an extra read met it (extraReadsWait), which halves the extras' caps
export const flagIfRateLimited = (err: Error, extra = false) => {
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
        recordRateLimitHit(extra)
    }
}

// Reddit is rate limiting: a 429 started a backoff that hasn't run out. A 429
// stops the loop that saw it (noteRateLimited); the later steps of the cycle
// ask this before sending anything.
export const isRateLimitedNow = async (): Promise<boolean> => (await getRateLimitBackoffRemainingMs()) > 0

// A 429 enters the shared backoff and tells the caller to stop its loop. Only
// a 429: a 403 is about one route, which the fetcher already moved off.
// extra: an extra read met it (extraReadsWait).
export const noteRateLimited = (err: any, extra = false): boolean => {
    if (!isRateLimitError(err)) {
        return false
    }
    flagIfRateLimited(err instanceof Error ? err : new Error(String(err)), extra)
    return true
}

// Gentle resume after a 429: for a while after the last recorded hit, halve the
// verification burst and double its spacing, so the first cycle back from a
// backoff doesn't immediately re-trip the limiter (which for a heavy commenter
// turns into a permanent skip-verify-skip loop — issue #14's suspected shape).
export const RECENT_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000

// Your own posts and comments first (the user, 12-04). Extra reads are those
// the personal archive makes on its own: a thread page's few checks a visit,
// the checks of communities' comment pages, pages of posts and profile pages,
// and every watch read (its listings, the checks it starts, its block and
// weekly reads). A click on a copy's check button isn't one, nor is
// monitoring. After any 429 they wait an hour from it, and for a monitoring
// cycle begun after it that reads the person's own posts and comments and
// reads through to "cycle done" with no 429 (noteCycleDone), so theirs are
// read first; if none gets there, as with monitoring off or no one signed
// in, two hours. The cycle's start is kept in local storage, as the last
// 429's time is, so a stopped worker keeps both.
export const EXTRA_READS_WAIT_MS = RECENT_RATE_LIMIT_WINDOW_MS
export const EXTRA_READS_WAIT_MOST_MS = 2 * RECENT_RATE_LIMIT_WINDOW_MS

// A monitoring cycle that began at startedAt read the person's own posts and
// comments and reached "cycle done": kept unless a 429 came since it began,
// one it met or any other's
export const noteCycleDone = async (startedAt: number) => {
    try {
        const { last } = await getRateLimitHits()
        if (last < startedAt) await browser.storage.local.set({ [CLEAN_CYCLE_KEY]: startedAt })
    } catch {}
}

// Whether extra reads wait: while the backoff runs, and after it, as above.
// A 429 dated ahead of now, by a clock since put right, holds them no longer
// than its backoff.
export const extraReadsWait = async (): Promise<boolean> => {
    if (await isRateLimitedNow()) return true
    const { last } = await getRateLimitHits()
    const since = Date.now() - last
    if (!last || since < 0 || since >= EXTRA_READS_WAIT_MOST_MS) return false
    if (since < EXTRA_READS_WAIT_MS) return true
    return (await readLocal(CLEAN_CYCLE_KEY, 0)) <= last
}

// Whether the extras' hourly caps are halved: an extra read met a 429, and a
// day hasn't passed with none since (storage.ts recordRateLimitHit). A 429
// dated ahead of now halves nothing.
export const extrasHalved = async (): Promise<boolean> => {
    const { last, extra } = await getRateLimitHits()
    const since = Date.now() - last
    return !!extra && since >= 0 && since < EXTRAS_HALVED_MS
}
// An extra hourly cap as it stands now: halved, rounded down, while extrasHalved
export const extraCap = async (cap: number) => ((await extrasHalved()) ? Math.floor(cap / 2) : cap)
