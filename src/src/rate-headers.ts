// Reddit's rate headers on the logged-out reads: its own count of them, which
// their pace follows (read-pace.ts), and a few log lines. The cookie jar's
// webRequest listener hands over the answer to every GET marked with its token
// (public-cookies.ts), whichever route fetched it, 429s included. Only four
// headers are picked, by name: the answers carry Set-Cookie too, and no cookie
// may reach the log. Nor does the address, which names the profile.
//
// The log gets a line for every 429, with the answer before it, and a summary
// once an hour. The summary's tally is kept in session storage, as Chrome
// stops the worker between checks; Firefox's background page keeps it in
// memory. A new browser session, or the extension reloaded, starts it over.
import { dlog } from './diaglog'
import { isFresh, workerSession } from './logged-in-fetch'
import { getRemoteMechanism, MECHANISM_OLDER_PAGES_LEARN } from './news'
import { wwwPageKind } from './www-routes'

const SUMMARY_EVERY_MS = 60 * 60 * 1000
// Written a couple of seconds after an answer, and at least once a minute
// while answers keep coming, as activity-counts.ts does
const KEY = 'rate_headers'
const KEEP_EVERY_MS = 60 * 1000
const KEEP_AFTER_MS = 2000

type Label = 'remaining' | 'used' | 'reset' | 'retry-after'
const LABELS: Label[] = ['remaining', 'used', 'reset', 'retry-after']
const HEADERS = new Map<string, Label>([
    ['x-ratelimit-remaining', 'remaining'],
    ['x-ratelimit-used', 'used'],
    ['x-ratelimit-reset', 'reset'],
    ['retry-after', 'retry-after'],
])
type Values = Partial<Record<Label, string>>

interface Answer {
    t: number
    kind: string
    route: 'background' | 'tab'
    status: number
    values: Values
}

// since: when the summary's tally began
interface State {
    since: number
    answers: number
    statuses: Record<string, number>
    withHeaders: number
    remainingLow?: number
    usedHigh?: number
    previous?: Answer
}

// What the jar's listener hands over
export interface MarkedAnswer {
    url: string
    statusCode?: number
    tabId?: number
    responseHeaders?: { name?: string; value?: string }[]
}

const fresh = (now: number): State => ({ since: now, answers: 0, statuses: {}, withHeaders: 0 })
let state = fresh(Date.now())
let loaded: Promise<void> | undefined
let queue: Promise<void> = Promise.resolve()
let keptAt = -Infinity
let keepLater: ReturnType<typeof setTimeout> | undefined

const load = () =>
    (loaded ??= (async () => {
        const stored = (
            await workerSession()
                ?.get(KEY)
                .catch(() => undefined)
        )?.[KEY] as Partial<State> | undefined
        if (typeof stored?.since === 'number') state = { ...fresh(Date.now()), ...stored }
    })())
const keep = (now: number) => {
    clearTimeout(keepLater)
    keepLater = undefined
    keptAt = now
    workerSession()
        ?.set({ [KEY]: state })
        .catch(() => {})
}
const keepSoon = (now: number) => {
    if (!workerSession()) return
    if (!isFresh(keptAt, KEEP_EVERY_MS, now)) {
        keep(now)
        return
    }
    clearTimeout(keepLater)
    keepLater = setTimeout(() => keep(Date.now()), KEEP_AFTER_MS)
}

// A header's value as the log shows it: a number, or retry-after's date, so a
// few plain characters, and short
const clean = (value: unknown): string =>
    String(value ?? '')
        .trim()
        .replace(/[^A-Za-z0-9.,:+ -]/g, '?')
        .slice(0, 40)

const pick = (headers: MarkedAnswer['responseHeaders']): Values => {
    const values: Values = {}
    for (const header of headers || []) {
        const label = HEADERS.get(String(header?.name || '').toLowerCase())
        if (label) values[label] = clean(header.value)
    }
    return values
}

// Reddit's count of the logged-out reads, as its newest answer gave it
export interface RateCount {
    left: number
    used: number
    // Seconds until reddit's window ends
    reset: number
    // Another number once the window or the cookies are others: `used` starts
    // over there, so no rise is measured across it
    window: number
}

// In memory only: a check goes by what its own answers said (rateCountSince).
// t: when the newest answer came. ends: when its window does.
let count: (Omit<RateCount, 'reset'> & { t: number; ends: number; cookies: string }) | undefined
// Each answer gives the window's end anew, to about a second
const SAME_WINDOW_MS = 30 * 1000
const RESET_MAX_S = 24 * 60 * 60

// Reddit counts each set of cookies apart, in windows. Two reads at once can
// be answered out of turn, so in one window the highest `used` is the newest.
const noteCount = (values: Values, cookies: string) => {
    const t = Date.now()
    const [left, used, reset] = [values.remaining, values.used, values.reset].map(value => Number(value || NaN))
    if (![left, used, reset].every(n => Number.isFinite(n) && n >= 0) || reset > RESET_MAX_S) return
    const ends = t + reset * 1000
    if (count?.cookies !== cookies || Math.abs(ends - count.ends) >= SAME_WINDOW_MS) {
        count = { left, used, ends, t, cookies, window: (count?.window ?? 0) + 1 }
    } else {
        count = { ...count, ...(used >= count.used && { left, used, ends }), t }
    }
}

// The count, when an answer since then gave it and its window isn't over
export const rateCountSince = (since: number): RateCount | undefined => {
    const reset = count ? (count.ends - Date.now()) / 1000 : 0
    return count && count.t >= since && reset > 0
        ? { left: count.left, used: count.used, reset, window: count.window }
        : undefined
}

const valuesText = (values: Values): string =>
    LABELS.filter(label => values[label] !== undefined)
        .map(label => `${label} ${values[label] || '(empty)'}`)
        .join(', ') || 'none'

const answerText = (a: Answer): string => `${a.kind} ${a.route} ${a.status || '?'}, ${valuesText(a.values)}`

const agoText = (ms: number): string => {
    const s = Math.max(0, Math.round(ms / 1000))
    return s < 120 ? `${s} s` : `${Math.round(s / 60)} min`
}

const summaryText = (s: State): string => {
    const statuses = Object.keys(s.statuses)
        .sort()
        .map(status => `${status}: ${s.statuses[status]}`)
        .join(', ')
    const headers = s.withHeaders
        ? [
              `${s.withHeaders} with rate headers`,
              ...(s.remainingLow !== undefined ? [`remaining as low as ${s.remainingLow}`] : []),
              ...(s.usedHigh !== undefined ? [`used as high as ${s.usedHigh}`] : []),
          ].join(', ')
        : 'none with rate headers'
    const since = new Date(s.since).toISOString().slice(0, 16)
    const answers = `${s.answers} answer${s.answers === 1 ? '' : 's'}`
    return `[reveddit] rate headers since ${since}Z: ${answers} (${statuses}), ${headers}`
}

const take = async (answer: MarkedAnswer, values: Values) => {
    if ((await getRemoteMechanism(MECHANISM_OLDER_PAGES_LEARN).catch(() => 'auto')) === 'off') return
    await load()
    const now = Date.now()
    const seen: Answer = {
        t: now,
        kind: wwwPageKind(answer.url),
        route: answer.tabId === undefined || answer.tabId < 0 ? 'background' : 'tab',
        status: Number.isInteger(answer.statusCode) ? Number(answer.statusCode) : 0,
        values,
    }
    // The hour's summary, at the first answer after it: a clock set back
    // since the tally began ends it too
    if (!isFresh(state.since, SUMMARY_EVERY_MS, now)) {
        if (state.answers) dlog('ratelimit', summaryText(state))
        state = { ...fresh(now), ...(state.previous && { previous: state.previous }) }
    }
    state.answers++
    state.statuses[seen.status] = (state.statuses[seen.status] || 0) + 1
    if (Object.keys(seen.values).length) state.withHeaders++
    const remaining = parseFloat(seen.values.remaining ?? '')
    const used = parseFloat(seen.values.used ?? '')
    if (Number.isFinite(remaining)) state.remainingLow = Math.min(state.remainingLow ?? Infinity, remaining)
    if (Number.isFinite(used)) state.usedHigh = Math.max(state.usedHigh ?? -Infinity, used)
    // Never the words "429 from Reddit", which the shared backoff logs and
    // the canary counts
    if (seen.status === 429) {
        const before = state.previous
            ? `; the answer before, ${agoText(now - state.previous.t)} earlier: ${answerText(state.previous)}`
            : ''
        dlog('ratelimit', `[reveddit] rate headers: ${answerText(seen)}${before}`)
    }
    state.previous = seen
    keepSoon(now)
}

// The answer to a GET marked with the jar's token, and the token, which names
// the set of cookies. The count is in place before this returns, so before the
// fetch does. The log takes its turn, so that its lines come in the order the
// answers did. Never rejects.
export const noteRateHeaders = (answer: MarkedAnswer, cookies = ''): Promise<void> => {
    const values = pick(answer.responseHeaders)
    noteCount(values, cookies)
    return (queue = queue.then(() => take(answer, values)).catch(() => {}))
}

// Tests: wait for the answers handed over so far, and forget everything
export const _rateHeadersIdle = (): Promise<void> => queue
export const _resetRateHeaders = () => {
    clearTimeout(keepLater)
    keepLater = undefined
    state = fresh(Date.now())
    count = undefined
    loaded = undefined
    queue = Promise.resolve()
    keptAt = -Infinity
}
