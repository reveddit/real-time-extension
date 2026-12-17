// Reddit's rate headers on the logged-out reads, logged so that the pace of
// those reads can later follow reddit's own numbers. Nothing here changes what
// is read or when: it only writes log lines. The cookie jar's webRequest
// listener hands over the answer to every GET marked with its token
// (public-cookies.ts), whichever route fetched it, 429s included. Only four
// headers are picked, by name: the answers carry Set-Cookie too, and no cookie
// may reach the log. Nor does the address, which names the profile.
//
// The first EACH_ANSWER_LINES answers each get a line, so that answers in a
// row show what one read costs and how long reddit's window lasts. After that,
// every 429 gets one, with the answer before it, and a summary comes once an
// hour. Counted in session storage, as Chrome stops the worker between checks;
// Firefox's background page keeps the count in memory. A new browser session,
// or the extension reloaded, starts it over.
import { dlog } from './diaglog'
import { isFresh, workerSession } from './logged-in-fetch'
import { getRemoteMechanism, MECHANISM_OLDER_PAGES_LEARN } from './news'
import { wwwPageKind } from './www-routes'

export const EACH_ANSWER_LINES = 300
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

// lines: answers that got a line of their own. since: when the summary's
// tally began.
interface State {
    lines: number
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

const fresh = (now: number): State => ({ lines: 0, since: now, answers: 0, statuses: {}, withHeaders: 0 })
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

const take = async (answer: MarkedAnswer) => {
    if ((await getRemoteMechanism(MECHANISM_OLDER_PAGES_LEARN).catch(() => 'auto')) === 'off') return
    await load()
    const now = Date.now()
    const seen: Answer = {
        t: now,
        kind: wwwPageKind(answer.url),
        route: answer.tabId === undefined || answer.tabId < 0 ? 'background' : 'tab',
        status: Number.isInteger(answer.statusCode) ? Number(answer.statusCode) : 0,
        values: pick(answer.responseHeaders),
    }
    // The hour's summary, at the first answer after it: a clock set back
    // since the tally began ends it too
    if (!isFresh(state.since, SUMMARY_EVERY_MS, now)) {
        if (state.answers) dlog('ratelimit', summaryText(state))
        state = { ...fresh(now), lines: state.lines, ...(state.previous && { previous: state.previous }) }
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
    if (seen.status === 429 || state.lines < EACH_ANSWER_LINES) {
        state.lines++
        const before =
            seen.status === 429 && state.previous
                ? `; the answer before, ${agoText(now - state.previous.t)} earlier: ${answerText(state.previous)}`
                : ''
        dlog('ratelimit', `[reveddit] rate headers: ${answerText(seen)}${before}`)
    }
    state.previous = seen
    keepSoon(now)
}

// The answer to a GET marked with the jar's token, taken in turn, so that the
// lines come in the order the answers did. Never rejects.
export const noteRateHeaders = (answer: MarkedAnswer): Promise<void> =>
    (queue = queue.then(() => take(answer)).catch(() => {}))

// Tests: wait for the answers handed over so far, and forget everything
export const _rateHeadersIdle = (): Promise<void> => queue
export const _resetRateHeaders = () => {
    clearTimeout(keepLater)
    keepLater = undefined
    state = fresh(Date.now())
    loaded = undefined
    queue = Promise.resolve()
    keptAt = -Infinity
}
