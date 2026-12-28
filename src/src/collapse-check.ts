// Whether others see the person's own new comments collapsed (folded) in their
// threads, as Crowd Control and filters like it do. Reddit shows the author
// nothing of it, and no listing says it: only the thread does, or the page
// opened at the comment replied to (parse_html/new.ts readCollapses). That page
// also shows whether the comment replied to was removed, which makes a reply
// harder to see (0.0.6.8, the owner's idea of 2026-12-25).
//
// A check sends no more requests for this. Once a comment is due, the check
// leaves out its login check (/api/me.json), which the person's own listing
// answers as well (monitoring.ts), and reads one thread page in its place,
// never two checks in a row. The page is read as whoever judged the comment
// live in the same check: signed out, or as the second account. Never with the
// person's own login, which may see it open.
import browser from 'webextension-polyfill'
import { isComment, RedditItem } from './common'
import { dlog } from './diaglog'
import { oneAtATime } from './one-at-a-time'
import { isRateLimitError } from './parse_html/common'
import { buildNewestPartialUrl, CollapseRead, FetchHtml, isParentRemoved, readCollapses } from './parse_html/new'
import { isCollapseCheckOff as isOff } from './remote-pauses'
import { extraReadsWait, failedStatus, readLocal } from './request-gates'
import { getCollapseStatus } from './storage'

export const COLLAPSE_CHECKS_KEY = 'collapse_checks'

const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS
// A comment is read once it's a minute old, as collapses come within seconds
// to minutes, and one found open once more after a day
const FIRST_READ_AGE_MS = MINUTE_MS
const SECOND_READ_AGE_MS = 24 * HOUR_MS
const MOST_AGE_MS = 48 * HOUR_MS
// Too soon after it's posted for a low score to have built up
const EARLY_MS = 10 * MINUTE_MS
// A page that didn't say is read again once: a thread can lag behind its
// newest comment. A page that's gone (a 404) is a try too. Refusals are
// counted apart, each only once another thread's page has loaded since this
// one was last asked for: until then it's Reddit refusing the reads, not this
// page failing, and it's asked for again for as long as the comment is new.
// Two tries, or two refusals, and it's given up.
const TRY_AGAIN_MS = 10 * MINUTE_MS
const MOST_TRIES = 2
// Requests in a row that got no thread page (refused, lost, or another page),
// after which none is read for a while, one more after the rest starting
// another, and how long none is after a 429
const MOST_MISSES = 5
const MISSES_REST_MS = 6 * HOUR_MS
const LIMITED_REST_MS = HOUR_MS
// With checks closer together than this, a find waits for other news, so that
// one notification tells of both (the user, 12-16)
const GROUP_MS = 5 * MINUTE_MS

interface CommentRead {
    // when its page was last asked for, and what it said
    t: number
    r: CollapseRead
    // tries in a row that didn't say: pages that didn't, or are gone
    tries: number
    // refusals since it last said, each after another thread's page loaded
    refusals?: number
    // The comment it replies to was found removed, so a later read has no news of
    // that, though what was told is gone from full sync storage (fitStatusLists)
    parentGone?: true
}

export interface CollapseChecks {
    user: string
    // When a comment is next due to be read
    next: number | null
    // The last check asked Reddit who's signed in, and it named this person
    asked: boolean
    reads: Record<string, CommentRead>
    // Found collapsed and not told yet, with when
    found: Record<string, number>
    // Their parent found removed and not told yet, with when
    orphaned: Record<string, number>
    // Requests in a row that got no thread page
    misses: number
    // No page is read before then
    restsUntil: number
    // When a thread's page last loaded
    loaded: number
}

const noChecks = (user: string): CollapseChecks => ({
    user: user.toLowerCase(),
    next: null,
    asked: false,
    reads: {},
    found: {},
    orphaned: {},
    misses: 0,
    restsUntil: 0,
    loaded: 0,
})

// Kept for one person at a time: another's start over
const readChecks = async (user: string): Promise<CollapseChecks> => {
    const stored = await readLocal<any>(COLLAPSE_CHECKS_KEY, null)
    const none = noChecks(user)
    if (stored?.user !== none.user) return none
    const checks = { ...none, ...stored }
    // Kept by a clock since set back, it says nothing
    if (!(checks.loaded <= Date.now())) checks.loaded = 0
    return checks
}

// Most checks change nothing, and those write nothing. False when the browser
// refused the write.
const updateChecks = (user: string, update: (checks: CollapseChecks) => void): Promise<boolean> =>
    oneAtATime(COLLAPSE_CHECKS_KEY, async () => {
        const checks = await readChecks(user)
        const before = JSON.stringify(checks)
        update(checks)
        if (JSON.stringify(checks) === before) return true
        return browser.storage.local.set({ [COLLAPSE_CHECKS_KEY]: checks }).then(
            () => true,
            () => false,
        )
    })

// When a comment's page is next due, null once it's done with
const dueAt = (item: RedditItem, read: CommentRead | undefined): number | null => {
    const created = item.created_utc * 1000
    if (!read) return created + FIRST_READ_AGE_MS
    if (read.r === 'collapsed') return null
    if (read.r === 'open' || read.r === 'low') {
        const second = created + SECOND_READ_AGE_MS
        return read.t < second ? second : null
    }
    return read.tries < MOST_TRIES && (read.refusals || 0) < MOST_TRIES ? read.t + TRY_AGAIN_MS : null
}

// Reddit folds any comment with a low score, which is no news. While a
// community hides scores, Reddit gives 1 for any of them, on the thread's page
// too, so a comment past its first minutes waits until its score shows.
const isScorePositive = (item: RedditItem, now: number): boolean =>
    item.score > 0 && (!item.score_hidden || now - item.created_utc * 1000 < EARLY_MS)

// The comments worth asking about: the person's own, new, in live (seen live by
// others in this check, and not locked), and at a positive score. Not one
// that's pinned or marked as a moderator's.
const isAskable = (item: RedditItem, live: ReadonlySet<string>, now: number): boolean =>
    isComment(item.name) &&
    live.has(item.name) &&
    isScorePositive(item, now) &&
    !item.stickied &&
    !item.distinguished &&
    now - item.created_utc * 1000 < MOST_AGE_MS &&
    !!pageOf(item)

// The page that shows a comment among others: its thread's, or the one opened
// at the comment it replies to
const pageOf = (item: RedditItem): { url: string; at: string } | null => {
    const parent = String(item.parent_id || '')
    if (!item.link_id || !(parent === item.link_id || parent.startsWith('t1_'))) return null
    const at = parent === item.link_id ? '' : parent
    const url = buildNewestPartialUrl(String(item.permalink || ''), at)
    return url ? { url, at } : null
}

// Whether this check may leave out its login check for a thread page
export const isThreadReadDue = async (user: string, options: Record<string, any>): Promise<boolean> => {
    if (!getCollapseStatus(options).track) return false
    const { asked, next, restsUntil } = await readChecks(user)
    const now = Date.now()
    if (!asked || next === null || next > now) return false
    // One further ahead than the longest rest is from a clock since put right
    if (restsUntil > now && restsUntil - now <= MISSES_REST_MS) return false
    return !(await isOff()) && !(await extraReadsWait())
}

// Whether a check asked Reddit who's signed in, and it named this person.
// False when that can't be kept.
export const noteLoginAsked = (user: string, asked: boolean): Promise<boolean> =>
    updateChecks(user, checks => {
        checks.asked = asked
    })
export const loginAnswer = async (user: string): Promise<'answered' | 'unanswered'> =>
    !user || (await readChecks(user)).asked ? 'answered' : 'unanswered'

// Reads one page for a due comment, and for any other due comment of theirs on
// the same page: one never asked about, the newest first, or else the one asked
// about longest ago, so that one whose page keeps failing takes no other's turn
export const readDueThread = async (
    user: string,
    listing: Record<string, RedditItem>,
    live: ReadonlySet<string>,
    fetchHtml: FetchHtml,
): Promise<void> => {
    const now = Date.now()
    const { reads } = await readChecks(user)
    const due = Object.values(listing)
        .filter(item => isAskable(item, live, now) && (dueAt(item, reads[item.name]) ?? Infinity) <= now)
        .sort((a, b) => {
            const [readA, readB] = [reads[a.name], reads[b.name]]
            return Number(!!readA) - Number(!!readB) || (readA ? readA.t - readB.t : b.created_utc - a.created_utc)
        })
    if (!due.length) return
    const { url, at } = pageOf(due[0])!
    const ids = due.filter(item => pageOf(item)!.url === url).map(item => item.name)
    let said: Record<string, CollapseRead>
    let why = ''
    // Reddit refused the request, failed it (a server error), or it got lost,
    // which says nothing of the page by itself. One that's gone (a 404) does.
    let refused = false
    // A parent of the person's own is told of itself
    let parentRemoved = false
    try {
        const html = await fetchHtml(url)
        const postId = String(due[0].link_id)
        said = readCollapses(html, { postId, at, author: user, ids })
        parentRemoved = !!at && !(at in listing) && isParentRemoved(html, postId, at)
    } catch (err: any) {
        // A 429 says nothing of the page, so the comments stay due. It rests
        // these reads alone, as the checks go on as they would without them.
        if (isRateLimitError(err)) {
            dlog('ratelimit', '[reveddit] collapse check: 429, so no thread is read for an hour')
            await updateChecks(user, checks => {
                checks.restsUntil = now + LIMITED_REST_MS
            })
            return
        }
        why = ` (${String(err?.message || err)})`
        refused = ![404, 410].includes(failedStatus(err))
        said = Object.fromEntries(ids.map(id => [id, 'unreadable' as const]))
    }
    const list = ids.map(id => `${id} ${said[id]}`).join(', ')
    const page = at ? `opened at ${at}${parentRemoved ? ' (removed)' : ''}` : 'whole thread'
    dlog('feed', `[reveddit] collapse check, ${page}: ${list}${why}`)
    await updateChecks(user, checks => {
        const missed = ids.every(id => said[id] === 'unreadable')
        checks.misses = missed ? checks.misses + 1 : 0
        if (checks.misses >= MOST_MISSES) checks.restsUntil = now + MISSES_REST_MS
        for (const id of ids) {
            const before = checks.reads[id]
            const isSaid = said[id] !== 'unknown' && said[id] !== 'unreadable'
            const counted = refused && !!before && checks.loaded > before.t
            const tries = isSaid ? 0 : (before?.tries || 0) + (refused ? 0 : 1)
            const refusals = isSaid ? 0 : (before?.refusals || 0) + (counted ? 1 : 0)
            const parentGone = (parentRemoved || !!before?.parentGone) && { parentGone: true as const }
            checks.reads[id] = { t: now, r: said[id], tries, ...(refusals && { refusals }), ...parentGone }
            if (said[id] === 'collapsed') checks.found[id] ||= now
            if (parentRemoved && !before?.parentGone) checks.orphaned[id] ||= now
        }
        if (!missed) checks.loaded = now
    })
}

// Whether a find waits a check for other news to be told with
export const findsWait = (intervalMinutes: number): boolean => intervalMinutes * MINUTE_MS < GROUP_MS

// What a check does with the finds not told yet. Run in the turn of the
// account's lists (monitoring.ts), once the check's other news is known.
interface Telling {
    // Seen live by others in this check, and not locked
    live: ReadonlySet<string>
    // This check tells of something else
    otherNews: boolean
    // A removal or a lock still being confirmed may soon be told
    confirming: boolean
    // Another comment is due a read, which may find more
    more: boolean
    intervalMinutes: number
}
// A kind of find: collapsed, or the parent removed
interface FindKind {
    found: Record<string, number>
    // Removed, locked or told of already
    isSettled: (id: string) => boolean
}
// Which finds to tell of now, for each kind: all of them, or none. They wait while
// the next check comes within 5 minutes of the first, give or take half a minute.
export const findsToTell = (
    kinds: FindKind[],
    { live, otherNews, confirming, more, intervalMinutes }: Telling,
): string[][] => {
    const next = Date.now() + intervalMinutes * MINUTE_MS
    const ids = kinds.map(({ found, isSettled }) => Object.keys(found).filter(id => live.has(id) && !isSettled(id)))
    const isRecent = ({ found }: FindKind, i: number) => ids[i].every(id => next - found[id] < GROUP_MS + MINUTE_MS / 2)
    const waits = findsWait(intervalMinutes) && !otherNews && (confirming || more)
    return waits && kinds.every(isRecent) ? kinds.map(() => []) : ids
}

// The finds not told of yet, with when each was made, and whether another
// comment is due a read. None while the check is switched off.
export const getFinds = async (
    user: string,
): Promise<Pick<CollapseChecks, 'found' | 'orphaned'> & { more: boolean }> => {
    const { found, orphaned, next } = await readChecks(user)
    const none = !Object.keys({ ...found, ...orphaned }).length || (await isOff())
    return { ...(none ? { found: {}, orphaned: {} } : { found, orphaned }), more: next !== null && next <= Date.now() }
}

// After each check: forgets comments that are gone, old or settled, and works
// out when one is next due. A parent's removal is settled apart: once it's told,
// its reply's second read still comes.
export const settleChecks = (
    user: string,
    listing: Record<string, RedditItem>,
    live: ReadonlySet<string>,
    isSettled: (id: string) => boolean,
    isParentSettled: (id: string) => boolean,
): Promise<unknown> =>
    updateChecks(user, checks => {
        const now = Date.now()
        const isNew = (id: string) => id in listing && now - listing[id].created_utc * 1000 < MOST_AGE_MS
        for (const id of Object.keys(checks.found)) if (!isNew(id) || isSettled(id)) delete checks.found[id]
        for (const id of Object.keys(checks.orphaned)) if (!isNew(id) || isParentSettled(id)) delete checks.orphaned[id]
        for (const id of Object.keys(checks.reads)) if (!(id in listing)) delete checks.reads[id]
        const dues = Object.values(listing)
            .filter(item => isAskable(item, live, now) && !isSettled(item.name))
            .map(item => dueAt(item, checks.reads[item.name]))
            .filter((at): at is number => at !== null)
        checks.next = dues.length ? Math.min(...dues) : null
    })
