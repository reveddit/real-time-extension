import {
    ViewerAccount,
    fetchJsonAsViewer,
    fetchHtmlAsViewer,
    installViewerHeaderRule,
    checkViewerIdentity,
    hasViewerLoginCookie,
    isViewerRequestUrl,
    viewerAccountId,
    VIEWER_REST_KEY,
} from './viewer'
import { dlog, dlogSummary } from './diaglog'
import { fullnameValue } from './parse_html/new'
import { ProfileWalk, readerOf, WalkFrom, walkProfilePages } from './parse_html/profile-cards'
import { isBlockPageByWords } from './logged-in-fetch'
import { readSuspension } from './reddit-auth'
import { CAPABILITY_REST_KEY, MECHANISM_VIEWER_PAGES } from './news'
import { DEV_VIEWER_PAGES_KEY, noteListed, noteOpened, pageFetcher, pagesMode, UNCLEAR_TRY_AGAIN_MS } from './own-pages'
import { checksOlderToo, OLDER_TOO_KEY, VIEWER_PAGES_KEY } from './own-pages-pace'
import { OLDER_PAGES_MS } from './read-pace'
import { oneAtATime } from './one-at-a-time'
import { isViewerBlockedItem, isUserDeletedComment, isRemovedByCategory, isRemovedItem } from './common'
import { setWarningBadge } from './storage'
import browser from 'webextension-polyfill'
import {
    www_reddit,
    threadItemOf,
    AuthItemsMeta,
    absentLiveTtl,
    threadItemUrl,
    recordViewerOutcome,
    VIEWER_SIGNED_OUT,
    PROFILE_CONTROL_USER,
    reportPublicProfileShadowban,
    isSuspended,
    isSeenSuspended,
    LoginCheck,
    noteSeenSuspended,
    WWW_DETECT_FAILURES_KEY,
    recordAbsentVerifyOutcome,
    recordPaginationOutcome,
    recordWwwDetectOutcome,
    recordUnreadableTabOutcome,
    notePublicProfileAvailable,
    authSaysItemRemoved,
    isTakenDown,
    isYoungPost,
    publiclyInvisibleReason,
    recordViewerThreadOutcome,
    AuthItemMeta,
    Bands,
    inBand,
    isCovered,
    OlderRead,
    ProfileReading,
    ownReading,
    publicViewResult,
    recordViewerPaginationOutcome,
    withOlderPages,
} from './lookup-status'
import {
    noteRateLimited,
    readLocal,
    isFresh,
    isRestActive,
    isRateLimitedNow,
    failedStatus,
    noteCapabilityRefused,
    noteCapabilityWorked,
    postponeCapabilityRest,
} from './request-gates'
import {
    ABSENT_VERDICT_GATED_TTL_MS,
    countSilence,
    endGates,
    fetchAndClassifyItemPage,
    gatedAgain,
    GateEnd,
    inTurn,
    isAbsentUnverifiedUnknown,
    isConfirmingRemoval,
    isGone,
    isNotFound,
    isLiveFromBeforeRemoval,
    isPastNotice,
    isSilent,
    keptVerdict,
    PageVisit,
    Silence,
    takedownTtl,
} from './page-verify'

// The second account's view of the user's own items (viewer.ts): what other
// logged-in people see, for when reddit asks for a login before it shows
// profiles. Read through reddit's JSON with that account's login:
// - The user's comments and posts listings, newest first, walked until they
//   reach the oldest item asked about or VIEWER_LISTING_PAGES pages. A listed
//   comment is visible to others. A listed post is too, except a young one or
//   one recorded as removed, which its own thread decides, since held and
//   filtered posts linger in listings.
// - An item missing from the part walked is read on its own thread: reddit
//   leaves out of listings the items in subreddits the user hides from their
//   profile, so missing isn't removed.
// - Older than the part walked, or not read this cycle: no verdict.
// A few thread reads per cycle, verdicts cached, like the public view's page
// checks. Items in NSFW, quarantined and private subreddits follow the public
// view's rules (_public_view), whatever the second account can see.
// While Reddit refuses its JSON, the same from its profile pages and items'
// own pages (step 8 of PLAN-IF-JSON-CLOSES-2026-12.md, below).
const VIEWER_VERDICTS_KEY = 'viewer_item_verdicts'

const VIEWER_LISTING_PAGES = 3

const VIEWER_THREAD_READS_PER_CYCLE = 10

const VIEWER_VERDICTS_MAX = 300

export const _viewerTiming = { delayMs: 500 }

// 'reddit': a comment Reddit took down itself (page-verify.ts ItemPageStatus)
type ViewerVerdict = 'live' | 'removed' | 'reddit' | 'unknown'

// The longest each is kept: less by the item's age for 'live' (absentLiveTtl)
// and 'reddit' (takedownTtl)
const VIEWER_VERDICT_TTL_MS: Record<ViewerVerdict, number> = {
    live: 6 * 3600 * 1000,
    removed: 2 * 3600 * 1000,
    reddit: 6 * 3600 * 1000,
    unknown: 30 * 60 * 1000,
}

export interface ViewerListing {
    items: Map<string, any>
    // ids at or above it were walked; 0 when the listing was walked to its end
    floor: number
    // When the oldest item walked was made (UTC ms), where any says
    oldest?: number
    status?: number
    error?: string
}

// A JSON read of Reddit's: the second account's (fetchJsonAsViewer), or the
// person's own login's (logged-in-fetch.ts fetchJsonLoggedIn)
export type FetchJson = (url: string) => Promise<{ ok: boolean; status: number; blocked: boolean; json?: any }>
// A walk's error for the edge's block page, which a fetch's blocked says
export const BLOCK_PAGE_ERROR = 'block page'

// A person's comments or posts listing, newest first, walked with the fetch
// given: a page after the first only while goOn says the pages so far don't
// reach far enough, at most VIEWER_LISTING_PAGES pages. Monitoring's lookup
// walks the user's own down to the oldest item asked about
// (readViewerListing), and watching walks a watched person's back 2 days
// (archive-watch.ts).
export const walkListing = async (
    fetchJson: FetchJson,
    username: string,
    tab: 'comments' | 'submitted',
    goOn: (walked: ViewerListing) => boolean,
): Promise<ViewerListing> => {
    const items = new Map<string, any>()
    let floor = Infinity
    let oldest: number | undefined
    let after = ''
    for (let page = 0; page < VIEWER_LISTING_PAGES; page++) {
        const r = await fetchJson(
            `${www_reddit}user/${encodeURIComponent(username)}/${tab}.json?sort=new&limit=100&raw_json=1` +
                (after ? `&after=${encodeURIComponent(after)}` : ''),
        )
        const children = r.json?.data?.children
        if (!r.ok || !Array.isArray(children)) {
            const error = r.blocked
                ? BLOCK_PAGE_ERROR
                : r.ok
                  ? 'unreadable answer'
                  : r.status === 200
                    ? 'a page in place of JSON'
                    : `request failed: ${r.status || 'network'}`
            // A later page failing only ends the walk, as in the logged-out
            // view's pagination: what the pages before it showed still stands,
            // and the floor says how far that reached. A 429 still ends the lookup.
            if (page > 0 && r.status !== 429) {
                dlog('feed', `[reveddit] ${tab} listing stopped after ${page} pages: ${error}`)
                return { items, floor, ...(oldest !== undefined && { oldest }) }
            }
            return { items, floor, ...(oldest !== undefined && { oldest }), status: r.status, error }
        }
        for (const child of children) {
            const name = child?.data?.name
            if (typeof name === 'string' && name.startsWith(tab === 'comments' ? 't1_' : 't3_')) {
                items.set(name, child.data)
                floor = Math.min(floor, fullnameValue(name))
                const created = Number(child.data.created_utc) * 1000
                if (created > 0 && Number.isFinite(created)) oldest = Math.min(oldest ?? created, created)
            }
        }
        const walked = { items, floor, ...(oldest !== undefined && { oldest }) }
        after = String(r.json?.data?.after || '')
        if (!after) {
            return { ...walked, floor: 0 }
        }
        if (!goOn(walked)) {
            break
        }
    }
    return { items, floor, ...(oldest !== undefined && { oldest }) }
}

// The user's own listing as the second account, down to the oldest item asked about
const readViewerListing = (
    viewer: ViewerAccount,
    username: string,
    tab: 'comments' | 'submitted',
    needed: number[],
): Promise<ViewerListing> =>
    walkListing(
        url => fetchJsonAsViewer(url, viewer),
        username,
        tab,
        walked => needed.length > 0 && Math.min(...needed) < walked.floor,
    )

// An item reddit's JSON shows removed, in a listing or its thread
const showsRemoved = (id: string, item: any): boolean =>
    isRemovedItem(item) || (id.startsWith('t3_') && isRemovedByCategory(item))

// An item's verdict from its thread's JSON as the second account. Another
// account doesn't get a removed comment that has no replies at all: its own
// permalink answers with the post and no comments, where the author's view has
// the comment intact (verified 2026-10-30 on two mod-removed comments). So a
// comment missing there is removed, when the post is the right one and nothing
// else came back in its place, which would mean the permalink's focus didn't take.
const viewerVerdictOf = (id: string, postId: string, json: any): ViewerVerdict => {
    const post = json?.[0]?.data?.children?.[0]?.data
    if (!post || post.name !== `t3_${postId.replace(/^t3_/, '')}`) {
        return 'unknown'
    }
    const data = id.startsWith('t3_') ? post : threadItemOf(json, id)
    if (!data) {
        const comments = json?.[1]?.data?.children
        return Array.isArray(comments) && comments.length === 0 ? 'removed' : 'unknown'
    }
    // The author's block, or the user deleting it since: no verdict
    if (isViewerBlockedItem(data) || (!id.startsWith('t3_') && isUserDeletedComment(data))) {
        return 'unknown'
    }
    return isTakenDown(id, data) ? 'reddit' : showsRemoved(id, data) ? 'removed' : 'live'
}

// l: read while the item was listed. h: gated, as the logged-out view's are
// (page-verify.ts ABSENT_VERDICT_GATED_TTL_MS). 1: a class-unknown comment's own
// page loaded and said nothing at two reads in a row (q counts them, up to 2; a
// read that fails leaves the count), as the over-18 page does. 2, which holds
// for one others could see too: it was a page Reddit puts in its place (the
// over-18 page or a closed community's), or Reddit said its community keeps this
// account out (CLOSED_REASONS). It's kept 6 hours, or till it's over (GateEnd),
// and waits on nothing, so it's no failed cycle (review 4's M4).
// m: its page was a moderator's view with no mark of removal, which says nothing
// either way (K2), and l then that its card was on the profile, unmarked. Reddit
// answered, so that's no failed cycle either. It's read again once that card is
// gone or marked, and else as often as a 'live', as the page may be all that
// tells of a removal.
// by: whose read it was, by name in lower case, on one that says nothing: another
// second account may be let in where the last was kept out, so it reads anew.
interface ViewerEntry extends GateEnd, Silence {
    v: ViewerVerdict
    q?: number
    m?: 1
    by?: string
}

// After Reddit refuses its profile pages outright while its JSON rests, or
// its JSON with its pages off (refusedOutright, below), the second account
// rests half an hour, as the logged-out view's refused routes rest
// (noteRefusal): every cycle would otherwise send reddit the same refused
// requests from that account. Meanwhile the logged-out view checks the items
// in its place (requests.ts lookupItemsByID), and those checks count as failed
// lookups of the second account, so its warning comes up as before. Kept per
// connected account (its token).
export const VIEWER_BLOCK_REST_MS = 30 * 60 * 1000

interface StoredRest {
    token: string
    t: number
    // Whose suspension it's about (viewerRest)
    left?: string
    // Ended before its time was up (noteProfileRead)
    over?: true
}

// Kept as when the rest began, which must be in the past: a rest begun while
// the clock ran ahead then doesn't outlast its half hour once the clock is put
// right.
const readViewerRest = async (viewer: ViewerAccount): Promise<StoredRest | null> => {
    const stored = await readLocal<StoredRest | null>(VIEWER_REST_KEY, null)
    const began = Number(stored?.t)
    if (began > Date.now()) {
        // Dated ahead by a clock since put right: removed, so it doesn't
        // begin a rest of its own once real time reaches it
        await browser.storage.local.remove(VIEWER_REST_KEY).catch(() => null)
        return null
    }
    return stored?.token === viewer.token && began > 0 ? stored : null
}
const isOn = (rest: StoredRest | null): boolean => !!rest && !rest.over && rest.t + VIEWER_BLOCK_REST_MS > Date.now()

// The personal archive's checks skip a resting account too (archive-check.ts)
export const isViewerResting = async (viewer: ViewerAccount): Promise<boolean> => isOn(await readViewerRest(viewer))

// Its latest rest, for a check of this person's items: when it began, 0 for none, and
// whether it's on, over, or left to the logged-out view.
// Reddit says a person's account is suspended, as it also does of one it only asks to
// verify, which others still see (lookup-status.ts isSuspended). What another account
// gets of that one isn't known, so where it gets no profile, only the logged-out view
// tells which it is. So a rest that begins while Reddit says so is left to that view
// for as long as it does and that view reads the profile, but for one try a day. It's
// over once Reddit doesn't, and for anyone else's items.
const LEFT_REST_MS = 24 * 60 * 60 * 1000
export const viewerRest = async (
    viewer: ViewerAccount,
    username: string,
): Promise<{ began: number; state: 'on' | 'over' | 'left' }> => {
    const rest = await readViewerRest(viewer)
    const began = rest ? rest.t : 0
    const state = isOn(rest) ? 'on' : 'over'
    if (!rest?.left) return { began, state }
    const isLeft = rest.left === username.toLowerCase() && rest.t + LEFT_REST_MS > Date.now()
    if (!isLeft || !(await isSuspended(username))) return { began, state: 'over' }
    return { began, state: (await readLocal(WWW_DETECT_FAILURES_KEY, 0)) ? state : 'left' }
}

// It read this person's profile, so a rest left for them is over. When that began still
// counts (isLiveFromBeforeRemoval).
const noteProfileRead = async (viewer: ViewerAccount, username: string) => {
    await noteSeenSuspended(username, viewer.token, true)
    const { left, ...rest } = await readLocal<Partial<StoredRest>>(VIEWER_REST_KEY, {})
    if (left !== username.toLowerCase()) return
    await browser.storage.local.set({ [VIEWER_REST_KEY]: { ...rest, over: true } }).catch(() => null)
}

// gone: it got a 404 for the profile. Any other refusal of one it has read since Reddit
// said so is an ordinary one.
const restViewer = async (viewer: ViewerAccount, username: string, reason: string, gone: boolean) => {
    const t = Date.now()
    if (gone) await noteSeenSuspended(username, viewer.token, false)
    const left = (await isSuspended(username)) &&
        !(await isSeenSuspended(username, viewer.token)) && { left: username.toLowerCase() }
    await browser.storage.local.set({ [VIEWER_REST_KEY]: { token: viewer.token, t, ...left } }).catch(() => null)
    // The logged-out view checks meanwhile: the popup's line on older ones
    // is about the second account's pages
    await updatePagesState(viewer, state => void delete state.beyond)
    dlog(
        'feed',
        `[reveddit] second account: Reddit refused its listings (${reason}); resting until ` +
            `${new Date(t + VIEWER_BLOCK_REST_MS).toISOString()}, the logged-out view checking meanwhile`,
    )
}

// A refusal of the second account's JSON: the edge's block page in both cache
// modes, a page in place of the JSON (a challenge), or a 403 that came with
// JSON. Both listings missing (404) is one only when the control profile is
// missing too.
const isRefusal = (answer: { status?: number; error?: string }): boolean =>
    answer.error === BLOCK_PAGE_ERROR || answer.error === 'a page in place of JSON' || answer.status === 403

// What the JSON's 403 gives for why, for a thread in a community that keeps the
// account out: private, for Premium members, or quarantined. It says nothing of
// the item, as that community's page does (parse_html/new.ts
// isClosedCommunityPage).
const CLOSED_REASONS = new Set(['private', 'gold_only', 'quarantined'])

// How the second account reads one item: through its thread's JSON (jsonItems),
// or its own page while its JSON rests (pageItems), each with a cache of its
// own. read gives a verdict, and with stop why no item should be read after
// it this check, or 'limited' on a 429, which reads nothing; blank, that the
// item's page loaded and said nothing; notFound, that Reddit said there's no such
// page (isNotFound); and what else it showed (visit). spent: what the reads so far
// count against VIEWER_THREAD_READS_PER_CYCLE.
interface ItemReads {
    key: string
    what: string
    read: (
        id: string,
        postId: string,
        meta: AuthItemMeta,
    ) => Promise<{ v: ViewerVerdict; stop?: string; blank?: true; notFound?: boolean; visit?: PageVisit } | 'limited'>
    spent: (read: number) => number
}
const jsonItems = (viewer: ViewerAccount): ItemReads => ({
    key: VIEWER_VERDICTS_KEY,
    what: 'thread reads',
    read: async (id, postId) => {
        const r = await fetchJsonAsViewer(threadItemUrl(id, postId), viewer)
        if (r.status === 429) {
            noteRateLimited(new Error('www.reddit.com request failed: 429'))
            return 'limited'
        }
        // Paced like an unreadable answer, so the next cycle goes on to the
        // items after this one instead of asking for it again. A page in
        // place of the JSON (a challenge) stops the reads like the block page,
        // since the next would get the same.
        if (r.blocked || (r.status === 200 && !r.ok)) {
            return { v: 'unknown', stop: r.blocked ? 'a block page' : 'a page in place of JSON' }
        }
        if (CLOSED_REASONS.has(r.reason || '')) return { v: 'unknown', visit: { gate: 'a closed community' } }
        return {
            v: viewerVerdictOf(id, postId, r.ok ? r.json : undefined),
            notFound: isNotFound(`request failed: ${r.status}`),
        }
    },
    spent: read => read,
})

// Each item through its own thread, as the second account: cached verdicts
// first, then at most VIEWER_THREAD_READS_PER_CYCLE reads, in turn (inTurn).
// read, resolved (fresh verdicts), pending (items still without one, a gated one
// aside) and silent (one of them has said nothing at five reads in a row, isSilent)
// are for recordViewerThreadOutcome: a blank load of a comment no view has listed
// is neither read nor pending, nor is a page Reddit puts in place of any item's,
// nor one that's gone (isGone). shown: the items this check's own reads found
// live. A 'live' lasts as long as the logged-out view's does for a missing item
// (absentLiveTtl: sooner for young items, when removals happen), and ends when
// an item read live while listed drops out of the listing, which is how a
// removal shows. A 'removed' isn't reused while monitoring counts it
// (isConfirmingRemoval), nor a 'live' from before a removal the other view
// recorded since this one last took over (isLiveFromBeforeRemoval, restBegan).
// One from before another computer told the removal is no approval (keptVerdict),
// nor Reddit's notice from before it was told back a removal (isPastNotice).
const readViewerThreads = async (
    viewer: ViewerAccount,
    ids: string[],
    authItemsMeta: AuthItemsMeta,
    listed: Map<string, any>,
    restBegan: number,
    how: ItemReads = jsonItems(viewer),
    // Cards of communities the account moderates, with no mark of removal
    moderated: Set<string> = new Set(),
): Promise<{
    verdicts: Record<string, ViewerVerdict>
    read: number
    resolved: number
    pending: number
    silent: boolean
    shown: Set<string>
}> => {
    const cache = await readLocal<Record<string, ViewerEntry>>(how.key, {})
    // A 'live' of an item the list now shows removed is from before that. Kept, it
    // would tell an approval once the item is off the list.
    const outdated = [...listed].filter(([id, item]) => cache[id]?.v === 'live' && showsRemoved(id, item))
    for (const [id] of outdated) delete cache[id]
    if (endGates(cache, listed.keys()) || outdated.length) {
        await browser.storage.local.set({ [how.key]: cache }).catch(() => null)
    }
    const verdicts: Record<string, ViewerVerdict> = {}
    // Items whose verdict is gated (h), kept or read now, or a past notice
    const gatedIds = new Set<string>()
    const now = Date.now()
    const unclassed = (id: string) => !!authItemsMeta[id]?.class_unknown
    // A comment of unknown class no outside view has listed (review 5's N1)
    const unlisted = (id: string) => unclassed(id) && !authItemsMeta[id]?.was_listed
    const me = viewer.name.toLowerCase()
    // The last read of it that was this account's, or that said something
    const lastOf = (id: string) => (cache[id]?.by && cache[id].by !== me ? undefined : cache[id])
    const gated = (id: string, entry: ViewerEntry) => entry.h === 2 || (!!entry.h && unlisted(id)) || isGone(entry)
    const ttl = (id: string, entry: ViewerEntry) =>
        entry.over || (entry.by && entry.by !== me)
            ? 0
            : gated(id, entry)
              ? ABSENT_VERDICT_GATED_TTL_MS
              : entry.v === 'reddit' && !isPastNotice(entry, authItemsMeta[id])
                ? takedownTtl(authItemsMeta[id]?.created_utc, now)
                : entry.v !== 'live' && entry.v !== 'reddit' && !entry.m
                  ? (VIEWER_VERDICT_TTL_MS[entry.v] ?? 0)
                  : entry.l && !(entry.m ? moderated : listed).has(id)
                    ? 0
                    : absentLiveTtl(authItemsMeta[id]?.created_utc, now)
    const due = ids.filter(id => {
        const entry = cache[id]
        const meta = authItemsMeta[id]
        if (
            entry &&
            isFresh(Number(entry.t), ttl(id, entry), now) &&
            !isConfirmingRemoval(entry, meta) &&
            !isLiveFromBeforeRemoval(entry, meta, restBegan)
        ) {
            if (isPastNotice(entry, meta) || entry.m || (entry.v === 'unknown' && gated(id, entry))) {
                gatedIds.add(id)
            } else if (entry.v !== 'unknown') {
                verdicts[id] = keptVerdict(entry, meta)
            }
            return false
        }
        return true
    })
    let read = 0
    let resolved = 0
    let note = ''
    // What each read said, for the log
    const said: ViewerVerdict[] = []
    // Reads of a page that loaded and said nothing of such a comment, gated or
    // not, of one Reddit puts in an item's place, of a moderator's view, or of one
    // that's gone: none is a failed read, from the first (review 5's N2)
    const blankIds = new Set<string>()
    const shown = new Set<string>()
    for (const id of inTurn(due, cache, authItemsMeta, ttl, now, id => listed.has(id))) {
        if (how.spent(read) >= VIEWER_THREAD_READS_PER_CYCLE) {
            break
        }
        const postId = id.startsWith('t3_') ? id : authItemsMeta[id]?.link_id
        if (!postId) {
            continue
        }
        if (read > 0 && _viewerTiming.delayMs > 0) {
            await new Promise(r => setTimeout(r, _viewerTiming.delayMs))
        }
        read++
        const answer = await how.read(id, postId, authItemsMeta[id] || {})
        if (answer === 'limited') {
            note = ', stopped on a 429'
            // Rate limited isn't refused: no count toward the warning
            read--
            break
        }
        const { v, stop, blank, notFound, visit } = answer
        said.push(v === 'reddit' ? 'removed' : v)
        const last = lastOf(id)
        const blanks = last?.q || 0
        const gate = v === 'unknown' && !!visit?.gate
        const m = v === 'unknown' && !gate && !!visit?.moderated
        // A listed comment's blank load is a failed read: it leaves the count
        const quiet = v === 'unknown' && !!blank && !m && unlisted(id)
        const q = v !== 'unknown' ? 0 : quiet ? Math.min(2, blanks + 1) : blanks
        const h = gate ? 2 : quiet && q >= 2 ? 1 : undefined
        if (h) gatedIds.add(id)
        if (quiet || gate || m) blankIds.add(id)
        cache[id] = {
            v,
            t: Date.now(),
            ...(!stop && (m ? moderated : listed).has(id) && { l: 1 as const }),
            ...(h && { h, ...gatedAgain(last, now) }),
            ...(q > 0 && { q }),
            ...(m && { m: 1 as const }),
            ...(v === 'unknown' && { by: me }),
        }
        Object.assign(cache[id], countSilence(cache[id], last, unlisted(id), cache, notFound))
        // One not found, whose removal was told, says nothing of the channel
        if (isGone(cache[id]) || (notFound && authItemsMeta[id]?.known_removed)) {
            gatedIds.add(id)
            blankIds.add(id)
        }
        if (v !== 'unknown') {
            verdicts[id] = v
            resolved++
        }
        if (v === 'live') shown.add(id)
        if (stop) {
            note = `, stopped on ${stop}`
            break
        }
    }
    if (read) {
        // One that ran out stays while there's room, as it says whose turn it is
        // (inTurn), but none from a clock that ran ahead
        const kept = Object.entries(cache)
            .filter(([, entry]) => Number(entry?.t) <= Date.now())
            .sort((a, b) => b[1].t - a[1].t)
            .slice(0, VIEWER_VERDICTS_MAX)
        await browser.storage.local.set({ [how.key]: Object.fromEntries(kept) }).catch(() => null)
    }
    dlogSummary(
        'verify',
        `[reveddit] second account: ${read} ${how.what} of ${due.length} due (` +
            (['live', 'removed', 'unknown'] as const).map(v => `${said.filter(s => s === v).length} ${v}`).join(', ') +
            `)${note}`,
    )
    const pending = ids.filter(id => !verdicts[id] && !gatedIds.has(id) && !blankIds.has(id))
    return {
        verdicts,
        read: read - blankIds.size,
        resolved,
        pending: pending.length,
        // One whose removal was told has nothing left to miss
        silent: pending.some(id => !authItemsMeta[id]?.known_removed && isSilent(lastOf(id)) && !isGone(lastOf(id))),
        shown,
    }
}

// --- Its own profile pages while its JSON rests (step 8) ---
//
// While Reddit refuses the second account's JSON, its profile pages and items'
// own pages give what its listings and threads did, read as it with
// fetchHtmlAsViewer through the card reader and its walker
// (parse_html/profile-cards.ts), only on www.reddit.com, where its cookies'
// rule reaches (viewer.ts markerPattern, header-rules.ts for Firefox). Its
// JSON's refusal of every listing walked (with the control profile's for
// 404s, as isRefusal and refusedOutright have it) starts its rest of its own,
// viewer_json: 15 minutes, then twice as long each time, up to a week
// (request-gates.ts). As each runs out a check tries its JSON once, as the own
// list's switch does (own-pages.ts tryOwnJson): a good answer ends the rest
// and the check goes on with it; a refusal starts the next rest; anything else
// tries again in half an hour. A try that doesn't end the rest goes on with
// the pages in the same check. Its pages refused too, it rests as before
// (restViewer), the logged-out view checking meanwhile. Each check reads the
// first page of each tab it needs, as its JSON's first pages were read; the
// older ones at most every 10 minutes, as the logged-out view's
// (read-pace.ts OLDER_PAGES_MS), never in a check that tried the JSON, so no
// check reads more than its JSON's lookup could. What a read of the older
// pages listed serves the checks till the next (lookup-status.ts
// withOlderPages). Its saved cookies are never renewed, so an older batch may
// be refused when first pages aren't (as the logged-out ones were without a
// fresh token_v2, 11-15): that only ends the walk, and the next read of them
// is 10 minutes on. Who reads each page is checked (readerOf): signed out or
// another account, it's no read of the account's, and the account is signed
// out, as when its me.json names nobody (checkViewerIdentity).

// The remote option (news.ts MECHANISM_VIEWER_PAGES) and its dev override,
// which wins (own-pages.ts pagesMode):
//   chrome.storage.local.set({ dev_viewer_pages: 'on' })  // or 'off', 'auto'
//   chrome.storage.local.remove('dev_viewer_pages')       // the remote option decides
export { DEV_VIEWER_PAGES_KEY }

// Where a lookup reads the second account's view: its JSON as before, its
// pages while its JSON rests, or its JSON once as a rest runs out (a try).
// 'off' reads the JSON whatever rests; 'on' reads the pages whatever answers.
type ViewerRoute = 'json' | 'pages' | 'try'
const viewerRoute = async (): Promise<{ route: ViewerRoute; off: boolean }> => {
    const mode = await pagesMode(DEV_VIEWER_PAGES_KEY, MECHANISM_VIEWER_PAGES)
    if (mode !== 'auto') return { route: mode === 'on' ? 'pages' : 'json', off: mode === 'off' }
    const rest = (await readLocal<Record<string, any>>(CAPABILITY_REST_KEY, {})).viewer_json
    return { route: !rest ? 'json' : isRestActive(rest, Date.now()) ? 'pages' : 'try', off: false }
}

// While Reddit refuses the second account's JSON, the personal archive's
// watch reads pass it over, as during a rest, as watching reads JSON (step 10
// of the plan), and its checks of kept copies read its pages while they work
// (archive-check.ts workingViewer)
export const isViewerJsonRefused = async (): Promise<boolean> =>
    !!(await readLocal<Record<string, any>>(CAPABILITY_REST_KEY, {})).viewer_json

// What the second account's pages keep, for one connected account (its
// token): which of its views checked last, its JSON or its pages, and since
// when, as a view's cached 'live' from before it last took over may be from
// before a removal the other recorded (page-verify.ts
// isLiveFromBeforeRemoval); the last read of the older pages that nothing
// stopped, for the person it's of; when one was last asked for; why the last
// was stopped, for the log; and how many in a row were stopped since one
// read, for the person (olderFailed, review 3's F1). With the person's
// choice to check older ones too (own-pages-pace.ts OLDER_TOO_KEY): where
// each tab's next turn further down starts (deeper), the tabs whose next turn
// is from the top, as their last went further down (deeper.top), and since
// when the turns there have been refused, for the person, while deeper
// stands (deeperRefused, review 3's F2). beyond: the last read of the first
// three pages left items asked about below them, for the popup's line.
export { VIEWER_PAGES_KEY }
const VIEWER_PAGE_VERDICTS_KEY = 'viewer_page_verdicts'
type DeeperFrom = WalkFrom & { below: number }
interface ViewerPagesState {
    token: string
    view: 'json' | 'pages'
    since: number
    older?: OlderRead & { user: string }
    olderTried?: number
    olderStopped?: string
    olderFailed?: { user: string; n: number }
    deeper?: { user: string; comments?: DeeperFrom; submitted?: DeeperFrom; top?: Tab[] }
    deeperRefused?: { user: string; t: number }
    beyond?: { user: string; t: number }
}
const readPagesState = async (viewer: ViewerAccount): Promise<ViewerPagesState> => {
    const stored = await readLocal<ViewerPagesState | null>(VIEWER_PAGES_KEY, null)
    return stored?.token === viewer.token ? stored : { token: viewer.token, view: 'json', since: 0 }
}
// Each change in its turn, read again, as checks can overlap
const updatePagesState = (viewer: ViewerAccount, update: (state: ViewerPagesState) => void) =>
    oneAtATime(VIEWER_PAGES_KEY, async () => {
        const state = await readPagesState(viewer)
        const before = JSON.stringify(state)
        update(state)
        if (JSON.stringify(state) !== before) await browser.storage.local.set({ [VIEWER_PAGES_KEY]: state })
        return state
    }).catch(() => null)
// The view a lookup checked with, and since when it has: from now where it
// differs from the last
const noteView = async (viewer: ViewerAccount, view: 'json' | 'pages'): Promise<number> => {
    const state = await updatePagesState(viewer, state => {
        if (state.view !== view) Object.assign(state, { view, since: Date.now() })
        // Its JSON reaches 300 a tab: nothing further down to go by, and no
        // stopped read of its pages to ask for again
        if (view === 'json') {
            delete state.deeper
            delete state.deeperRefused
            delete state.beyond
            delete state.olderFailed
        }
    })
    return state?.since || 0
}

// Its pages through the page fetcher the person's own pages use (own-pages.ts
// pageFetcher), as it, with its marker and cookies: reads counts the pages
// asked for. A redirect that lands without its marker was answered with no
// cookies, so as nobody: it's no read of the account's ('redirect').
const viewerPageFetcher = (viewer: ViewerAccount) => {
    let reads = 0
    const fetcher = pageFetcher(async url => {
        reads++
        const answer = await fetchHtmlAsViewer(url, viewer, isBlockPageByWords)
        const unmarked = !!answer.url && !isViewerRequestUrl(answer.url, viewer.token)
        return {
            blocked: answer.blocked,
            status: answer.status,
            landed: answer.url,
            type: answer.type,
            html: answer.html,
            ...(unmarked && { refused: 'redirect' }),
        }
    })
    return { ...fetcher, reads: () => reads }
}

// A page read's refusal of the account's pages, as isRefusal's of its JSON:
// the block page, a page in place of the profile (a login page, a challenge,
// an answer that is no page, one that can't be read, or one a redirect left
// unmarked) or a 403. A 404 only with the control profile's (refusedOutright
// below); a 401 or a 410 never.
const PAGE_REFUSALS = new Set([
    'block page',
    'login wall',
    'challenge page',
    'not HTML',
    'unreadable',
    'redirect',
    '403',
])

// Items read on their own pages, as the logged-out view reads its missing
// items (page-verify.ts fetchAndClassifyItemPage) but as the second account,
// whose moderator's view says nothing unless marked: removed or held is
// removed, live is live. A refusal that would refuse every read stops them
// (ITEM_STOPS); a page gone, or gated as a community's 403, says nothing of
// the item. The reads count by the pages asked for, a comment's partial and
// its page each, so none reads more than its JSON's ten.
const ITEM_STOPS = new Set(['block page', 'login wall', 'challenge page', 'not HTML'])
const pageItems = async (viewer: ViewerAccount): Promise<ItemReads> => {
    const { fetchHtml, refusal, reads } = viewerPageFetcher(viewer)
    const scaffold = (await isAbsentUnverifiedUnknown()) ? 'unknown' : 'removed'
    return {
        key: VIEWER_PAGE_VERDICTS_KEY,
        what: 'page reads',
        read: async (id, _postId, meta) => {
            try {
                const visit: PageVisit = {}
                const verdict = await fetchAndClassifyItemPage(id, meta, fetchHtml, scaffold, true, visit)
                const v = verdict === 'held' ? 'removed' : verdict
                // A 429 on a comment's partial, which its page read past
                if (await isRateLimitedNow()) return { v, stop: 'a 429', visit }
                // Else its page loaded, as a read that fails throws: one that
                // said nothing is blank. The remote option's thread without
                // the comment isn't nothing, though it reads 'unknown' too.
                return { v, ...(v === 'unknown' && scaffold === 'removed' && { blank: true as const }), visit }
            } catch (err) {
                if (failedStatus(err) === 429) {
                    if (!(await isRateLimitedNow())) noteRateLimited(err)
                    return 'limited'
                }
                const why = refusal()
                return ITEM_STOPS.has(why)
                    ? { v: 'unknown', stop: `a ${why}` }
                    : { v: 'unknown', notFound: isNotFound(err) }
            }
        },
        spent: () => reads(),
    }
}

// The listings a lookup reads, as walk reads them: a listing no item needs
// isn't walked, as it has nothing to decide and its failing would stop every
// check. Both listings missing is the shadowban signature, though, so a walked
// listing's 404 sends for the other too. A 429 on any enters the shared
// backoff and throws.
type Tab = 'comments' | 'submitted'
const UNWALKED: ViewerListing = { items: new Map(), floor: 0 }
const rateLimited = (): never => {
    noteRateLimited(new Error('www.reddit.com request failed: 429'))
    throw new Error('www.reddit.com request failed: 429')
}
const walkNeeded = async <L extends ViewerListing>(ids: string[], walk: (tab: Tab) => Promise<L>) => {
    const has = (prefix: string) => ids.some(id => id.startsWith(prefix) && Number.isFinite(fullnameValue(id)))
    let comments: L | ViewerListing = has('t1_') ? await walk('comments') : UNWALKED
    if (comments.status === 429) rateLimited()
    const posts: L | ViewerListing = has('t3_') || comments.status === 404 ? await walk('submitted') : UNWALKED
    if (posts.status === 404 && comments === UNWALKED) comments = await walk('comments')
    const walked = [comments, posts].filter(listing => listing !== UNWALKED) as L[]
    if (walked.some(listing => listing.status === 429)) rateLimited()
    return { comments, posts, walked }
}

const GONE_TO_SECOND = 'missing (404) to the second account'

const signedOut = (): never => {
    dlog('feed', '[reveddit] the second account is signed out; it can be connected again in options')
    setWarningBadge(VIEWER_SIGNED_OUT)
    throw new Error(VIEWER_SIGNED_OUT)
}

// The items a lookup's listings give, and how far down each reaches
type Reading = ProfileReading<{ items: Map<string, any>; coverage: { t1: number; t3: number } }>

// A listing walked and what refused it, for the log and for refusedOutright
interface Walked {
    listing: ViewerListing
    // why it failed, '' when it didn't
    error: string
    refused: boolean
}

// The second account's listings as JSON (walkListing), as before: a failed
// lookup counts and throws. Every listing refusing outright starts the rest of
// its JSON (viewer_json), whose pages check from the next check, or with
// 'off', rests the account as before (restViewer). A try that doesn't end the
// rest gives null: the pages read in the same check. A good answer ends a rest.
const readJsonListings = async (
    viewer: ViewerAccount,
    username: string,
    ids: string[],
    route: 'json' | 'try',
    off: boolean,
    login: LoginCheck,
): Promise<Reading | null> => {
    // A 429 there enters the shared backoff like any other
    const identity = await checkViewerIdentity(viewer).catch(err => {
        noteRateLimited(err)
        throw err
    })
    if (identity === 'signed_out') signedOut()
    const { comments, posts, walked } = await walkNeeded(ids, tab =>
        readViewerListing(viewer, username, tab, needed(ids, tab)),
    )
    const failed = walked.filter(listing => listing.error)
    // Every listing walked refused, or missing as the control profile is too
    let refusedOutright = failed.length > 0 && failed.length === walked.length && failed.every(isRefusal)
    let controlMissing = false
    const gone = failed.length === 2 && failed.every(listing => listing.status === 404) && ids.length > 0
    if (gone && !(await isSuspended(username))) {
        // Both listings missing: logged in or out, the account doesn't exist for
        // others, which is how a sitewide shadowban looks, while a profile known
        // to exist still loads
        const control = await fetchJsonAsViewer(
            `${www_reddit}user/${PROFILE_CONTROL_USER}/comments.json?limit=1`,
            viewer,
        )
        if (control.status === 429) {
            rateLimited()
        }
        const reading = control.ok && (await readSuspension(username, login))
        if (reading && !reading.suspended) {
            await noteCapabilityWorked('viewer_json')
            await recordViewerOutcome(true)
            return reportPublicProfileShadowban(username, GONE_TO_SECOND, true, reading)
        }
        controlMissing = control.status === 404
    }
    // Missing too: Reddit refuses the second account's JSON, whatever the profile
    // is. Of one Reddit says is suspended, a 404 is only a refusal (viewerRest).
    if (gone) refusedOutright = controlMissing || (await isSuspended(username))
    if (failed.length) {
        const reason = failed.map(listing => listing.error).join('; ')
        const told = controlMissing ? `${reason}, and the control profile's too` : reason
        if (route === 'try') {
            if (refusedOutright) await noteCapabilityRefused('viewer_json', told)
            else await postponeCapabilityRest('viewer_json', UNCLEAR_TRY_AGAIN_MS)
            dlog('feed', `[reveddit] second account: its JSON tried again: ${told}; its profile pages check meanwhile`)
            return null
        }
        await recordViewerOutcome(false, reason)
        if (refusedOutright && off) {
            await restViewer(viewer, username, told, gone)
        } else if (refusedOutright) {
            await noteCapabilityRefused('viewer_json', told)
            dlog(
                'feed',
                `[reveddit] second account: Reddit refused its JSON (${told}); its profile pages check from the next check`,
            )
        }
        throw new Error(`second-account lookup failed: ${reason}`)
    }
    await noteCapabilityWorked('viewer_json')
    return ownReading({
        items: new Map([...comments.items, ...posts.items]),
        coverage: { t1: comments.floor, t3: posts.floor },
    })
}

// The ids of a kind an item asks about, as values
const needed = (ids: string[], tab: Tab) =>
    ids
        .filter(id => id.startsWith(tab === 'comments' ? 't1_' : 't3_'))
        .map(fullnameValue)
        .filter(Number.isFinite)

// The second account's listings from its profile pages, in what its JSON's
// would give. tried: this check tried its JSON already, so it reads no older
// pages. A failed lookup counts and throws; its pages refused outright rest
// the account as before (restViewer), the logged-out view checking meanwhile.
// Older pages every 10 minutes, at most three a tab: the first three, or with
// the person's choice to check older ones too, the first three every other
// turn, as the newest matter most (decisions 4 and 6, the owner, 12-19), and
// between them the first page and the next two batches past where the last
// turn further down got to, from the first three's end again once one reaches
// the tab's end or the oldest item asked about. A read that stops is asked for
// again at the next lookup, once; a turn further down refused again keeps its
// place, the next turn from the top (review 3's F1 and F2).
const readPageListings = async (
    viewer: ViewerAccount,
    username: string,
    ids: string[],
    tried: boolean,
    login: LoginCheck,
): Promise<Reading> => {
    // Its login cookie expired: signed out, with nothing asked, as before
    if (!(await hasViewerLoginCookie(viewer))) {
        await checkViewerIdentity(viewer)
        signedOut()
    }
    const now = Date.now()
    const user = username.toLowerCase()
    const state = await readPagesState(viewer)
    // The last read of the older pages that nothing stopped, while it serves
    const kept = state.older?.user === user && isFresh(state.older.t, OLDER_PAGES_MS, now) ? state.older : undefined
    // Older reads stopped in a row since one read, for the person. After the
    // first, they're asked for again at the next lookup while no read serves,
    // as the logged-out view's are (requests.ts readPublicProfile's again), so
    // one failed page is no refusal (review 3's F1).
    const failedBefore = state.olderFailed?.user === user ? state.olderFailed.n : 0
    const again = failedBefore === 1 && !kept
    const olderDue = !tried && (again || !isFresh(state.olderTried || 0, OLDER_PAGES_MS, now))
    const olderToo = checksOlderToo(await readLocal(OLDER_TOO_KEY, false))
    const deeper = olderToo && state.deeper?.user === user ? state.deeper : undefined
    const { fetchHtml, refusal } = viewerPageFetcher(viewer)
    let askedOlder = false
    const refusals: Partial<Record<Tab, string>> = {}
    // Per tab: an item asked about lies below its first page; its turn
    // further down this check, from where it began; and what's still below
    // the pages this check read, where it could go on
    const below: Partial<Record<Tab, boolean>> = {}
    const bands: Partial<Record<Tab, { walk: ProfileWalk; from: DeeperFrom }>> = {}
    const onward: Partial<Record<Tab, DeeperFrom>> = {}
    const walk = async (tab: Tab): Promise<ProfileWalk> => {
        const need = needed(ids, tab)
        const lower = (walked: ViewerListing) => need.length > 0 && Math.min(...need) < walked.floor
        // Its last turn went further down: this one is from the top
        const fromTop = !!deeper?.top?.includes(tab)
        const from = olderDue && !fromTop ? deeper?.[tab] : undefined
        // On past the first page while an item asked about lies below it
        const goOn = (walked: ViewerListing) => {
            const go = lower(walked)
            if (go) below[tab] = true
            if (go && olderDue && !from) askedOlder = true
            return go && olderDue && !from
        }
        const listing = await walkProfilePages(
            fetchHtml,
            username,
            tab,
            goOn,
            olderDue && !from ? VIEWER_LISTING_PAGES : 1,
        )
        refusals[tab] = refusal()
        const top = olderDue && !from && !listing.error && !listing.stopped
        if (top && listing.next && listing.reader && lower(listing)) {
            onward[tab] = { url: listing.next, reader: listing.reader, below: listing.floor }
        }
        // A turn further down: the batches after the last turn's, as many as
        // the first page leaves of the tab's three
        if (from && !listing.error && below[tab]) {
            askedOlder = true
            const band = await walkProfilePages(fetchHtml, username, tab, lower, VIEWER_LISTING_PAGES - 1, from)
            if (band.status === 429) rateLimited()
            bands[tab] = { walk: band, from }
            if (!band.stopped && band.next && lower(band)) {
                onward[tab] = { url: band.next, reader: from.reader, below: band.floor }
            }
        }
        return listing
    }
    const { comments, posts, walked } = await walkNeeded(ids, walk)
    // Who read each page: another account's, or one signed out, is no read of
    // the account's, and says it's signed out; one that can't say is a refusal
    const id = await viewerAccountId(viewer)
    const tabOf = (listing: ViewerListing): Tab => (listing === comments ? 'comments' : 'submitted')
    const reads: Walked[] = []
    for (const listing of walked) {
        const who = listing.error ? undefined : readerOf(listing, viewer.name, id)
        if (who === 'signed out' || who === 'another account') {
            await checkViewerIdentity(viewer, who)
            signedOut()
        }
        const why = who === 'unknown' ? 'unreadable' : refusals[tabOf(listing)] || ''
        const error = who === 'unknown' ? `${tabOf(listing)} page unreadable: no reader named` : listing.error || ''
        reads.push({ listing, error, refused: PAGE_REFUSALS.has(why) || /unreadable/.test(error) })
    }
    const failed = reads.filter(read => read.error)
    let refusedOutright = failed.length > 0 && failed.length === reads.length && failed.every(read => read.refused)
    let controlMissing = false
    const gone = failed.length === 2 && failed.every(read => read.listing.status === 404) && ids.length > 0
    if (gone && !(await isSuspended(username))) {
        // As its JSON's: the account missing for others while a profile known
        // to exist loads is the shadowban signature
        const control = await walkProfilePages(fetchHtml, PROFILE_CONTROL_USER, 'comments', () => false, 1)
        if (control.status === 429) rateLimited()
        // Loaded as the account, never as nobody
        const who = control.error ? undefined : readerOf(control, viewer.name, id)
        if (who === 'signed out' || who === 'another account') {
            await checkViewerIdentity(viewer, who)
            signedOut()
        }
        const reading = who === 'same' && (await readSuspension(username, login))
        if (reading && !reading.suspended) {
            await recordViewerOutcome(true)
            return reportPublicProfileShadowban(username, GONE_TO_SECOND, true, reading)
        }
        controlMissing = control.status === 404
    }
    if (gone) refusedOutright = controlMissing || (await isSuspended(username))
    if (failed.length) {
        const reason = failed.map(read => read.error).join('; ')
        await recordViewerOutcome(false, reason)
        if (refusedOutright) {
            await restViewer(
                viewer,
                username,
                controlMissing ? `${reason}, and the control profile's too` : reason,
                gone,
            )
        }
        throw new Error(`second-account lookup failed: ${reason}`)
    }
    if (reads.length) await checkViewerIdentity(viewer, 'same')
    // A read of the older pages that nothing stopped serves the checks till the next
    const bandOf = (tab: Tab) => bands[tab]
    const stopped = [
        ...walked.map(listing => (listing as ProfileWalk).stopped),
        ...TABS.map(tab => bandOf(tab)?.walk.stopped),
    ].filter(Boolean) as string[]
    const fresh = askedOlder && !stopped.length
    // What each turn further down covers: from its floor up to where it began
    const reach: Bands = {}
    for (const tab of TABS) {
        const band = bandOf(tab)
        if (band && !band.walk.stopped) reach[kindOf(tab)] = [band.walk.floor, band.from.below]
    }
    const bandStopped = TABS.some(tab => bandOf(tab)?.walk.stopped)
    const bandRead = TABS.some(tab => bandOf(tab) && !bandOf(tab)!.walk.stopped)
    // A turn from the top that stopped past its first page
    const topStopped = (tab: Tab) => !bandOf(tab) && !!((tab === 'comments' ? comments : posts) as ProfileWalk).stopped
    // Older reads stopped in a row for the person, this lookup's included
    const failedRun = fresh ? 0 : askedOlder ? failedBefore + 1 : failedBefore
    let after = state
    if (askedOlder || (olderDue && (state.beyond || state.deeper))) {
        const why = stopped.join('; ')
        if (askedOlder && why && why !== state.olderStopped) {
            dlog('feed', `[reveddit] second account: its older pages stopped: ${why}`)
        } else if (askedOlder && !why && state.olderStopped) {
            dlog('feed', '[reveddit] second account: its older pages read again')
        }
        const updated = await updatePagesState(viewer, s => {
            if (askedOlder) {
                s.olderTried = now
                if (why) s.olderStopped = why
                else delete s.olderStopped
                if (fresh) delete s.olderFailed
                else s.olderFailed = { user, n: failedRun }
            }
            if (fresh) {
                const cards = [
                    ...[...comments.items, ...posts.items].filter(
                        ([name]) => !reach[name.startsWith('t3_') ? 't3' : 't1'],
                    ),
                    ...TABS.flatMap(tab => [...(bandOf(tab)?.walk.items || [])]),
                ]
                const namesOf = (mark: 'moderated' | 'marked') =>
                    cards.filter(([, card]) => card[mark]).map(([name]) => name)
                const moderated = namesOf('moderated')
                const marked = namesOf('marked')
                s.older = {
                    user,
                    t: now,
                    ids: cards.map(([name]) => name),
                    coverage: { t1: comments.floor, t3: posts.floor },
                    ...(Object.keys(reach).length && { bands: reach }),
                    ...(moderated.length && { moderated }),
                    ...(marked.length && { marked }),
                }
            }
            // The popup's line: items asked about below the first three pages
            const tops = TABS.filter(tab => !bandOf(tab) && (tab === 'comments' ? comments : posts) !== UNWALKED)
            const beyond = TABS.some(tab => onward[tab] || bandOf(tab))
            if (beyond) s.beyond = { user, t: now }
            else if (tops.length && !stopped.length) delete s.beyond
            // Further down every other turn, with the person's choice: where
            // each tab's next turn further down starts, and which tabs' next
            // turn is from the top. Since when the turns down there have been
            // refused stands only with them (review 3's F2).
            if (!olderToo) {
                delete s.deeper
                delete s.deeperRefused
                return
            }
            const next: NonNullable<ViewerPagesState['deeper']> = { user }
            const top: Tab[] = []
            for (const tab of TABS) {
                const band = bandOf(tab)
                if (band?.walk.stopped) {
                    // Stopped further down: its place kept, asked for again at
                    // the next lookup the first time, else the next turn from
                    // the top and the one after from there again
                    next[tab] = band.from
                    if (failedRun > 1) top.push(tab)
                } else if (band) {
                    // Gone further down: the next turn from the top, and the
                    // one after on from where this one got to
                    top.push(tab)
                    if (onward[tab]) next[tab] = onward[tab]
                } else if (onward[tab]) {
                    // From the top: the turn after goes on from the place
                    // further down kept, or from where this one got to
                    next[tab] = (deeper?.top?.includes(tab) && deeper[tab]) || onward[tab]
                } else if (topStopped(tab)) {
                    // From the top, stopped: asked for again as it was
                    if (deeper?.[tab]) next[tab] = deeper[tab]
                    if (deeper?.top?.includes(tab)) top.push(tab)
                }
            }
            if (top.length) next.top = top
            const refused = s.deeperRefused?.user === user ? s.deeperRefused : undefined
            if (!next.comments && !next.submitted) {
                // Nothing further down to go on to
                delete s.deeper
                delete s.deeperRefused
            } else {
                s.deeper = next
                // Refused again once asked for again: counted from then
                if (bandStopped && failedRun > 1) s.deeperRefused = refused || { user, t: now }
                else if (bandRead || !refused) delete s.deeperRefused
            }
        })
        if (updated) after = updated
    }
    // Older pages unread this check, as the logged-out view counts them
    // (recordPaginationOutcome): an item asked about lies past the first page,
    // neither this check nor the last 10 minutes read them, and they were
    // asked for again after the read that stopped first (review 3's F1); or,
    // checking older ones too, the turns further down are refused for the
    // person
    const refusedDeeper = olderToo && after.deeperRefused?.user === user && !bandRead
    const needOlder = TABS.some(tab => below[tab])
    await recordViewerPaginationOutcome(viewer, (needOlder && !fresh && !kept && failedRun > 1) || refusedDeeper)
    const listing = {
        items: new Map<string, any>([
            ...comments.items,
            ...posts.items,
            ...TABS.flatMap(tab => (fresh && bandOf(tab) ? [...bandOf(tab)!.walk.items] : [])),
        ]),
        coverage: { t1: comments.floor, t3: posts.floor },
    }
    if (fresh && Object.keys(reach).length) {
        // This check's turn further down, read now: its items listed
        return {
            profile: listing,
            keptOnly: new Set(),
            covers: id => isCovered(id, listing.coverage) || inBand(id, reach),
        }
    }
    return fresh || !kept ? ownReading(listing) : withOlderPages(listing, kept, username)
}

const TABS: Tab[] = ['comments', 'submitted']
const kindOf = (tab: Tab): 't1' | 't3' => (tab === 'comments' ? 't1' : 't3')

// restBegan: when its latest rest began, 0 if it hasn't rested (requests.ts)
export const lookupItemsByID_fromViewer = async (
    ids: string[],
    username: string,
    authItemsMeta: AuthItemsMeta,
    viewer: ViewerAccount,
    restBegan = 0,
    login: LoginCheck = 'answered',
) => {
    // Chrome and Edge: the rule carrying its cookies dates from the worker's
    // start, and a cookie may have expired since. Made again, it leaves it out.
    await installViewerHeaderRule()
    const { route, off } = await viewerRoute()
    const json = route === 'pages' ? null : await readJsonListings(viewer, username, ids, route, off, login)
    const reading = json || (await readPageListings(viewer, username, ids, route === 'try', login))
    const onPages = !json
    await recordViewerOutcome(true)
    await noteProfileRead(viewer, username)
    // Its JSON reads its listings 300 a tab: its pages' older ones say nothing
    if (!onPages) await recordViewerPaginationOutcome(viewer, false)
    // The logged-out view's own warnings outlive a pass until that view
    // recovers. It isn't used while a second account checks, so they end here,
    // the unreadable tabs' too, and so does a missing-profile reading: another
    // account sees the profile. In a rest, that view's checks count afresh
    // (requests.ts lookupItemsByID). The thread reads below keep their own
    // streak.
    await recordAbsentVerifyOutcome(true)
    await recordPaginationOutcome(false)
    await recordWwwDetectOutcome(true)
    await recordUnreadableTabOutcome(undefined)
    await notePublicProfileAvailable(username)
    // Since this view took over: a 'live' it cached before then is read again
    // for an item recorded removed since (isLiveFromBeforeRemoval)
    const since = await noteView(viewer, onPages ? 'pages' : 'json')

    // An item the second account gets as [unavailable] (one of the accounts
    // blocked the other) says nothing about how others see it, and would read
    // as removed. It's left to its thread, which can't decide it either, so it
    // gets no verdict, and cycles of nothing else count toward the warning.
    // A card in a community it moderates shows a removed item too, so it's
    // left to its own page, where only a mark of removal decides (pageItems).
    const all = [...reading.profile.items]
    const listed = new Map(all.filter(([, item]) => !isViewerBlockedItem(item) && !item.moderated))
    const moderated = new Set(all.filter(([, item]) => item.moderated && !item.marked).map(([id]) => id))
    const blocked = all.filter(([, item]) => isViewerBlockedItem(item)).length
    if (blocked) {
        dlog('feed', `[reveddit] second account: ${blocked} listed items read [unavailable] (a block)`)
    }
    // Comments of unknown class an outside view has listed: the logged-out
    // view, or this account's, now or at an earlier check (own-pages.ts
    // noteListed, review 5's N1). Not one whose card shows it's in a community
    // the account moderates: that view shows it whole though others can't see
    // it, so a page saying nothing isn't its removal (K2).
    // Its marks go by its name, which connecting it again doesn't change, as
    // its token does.
    const markedBy = viewer.name.toLowerCase()
    const unclassed = ids.filter(id => authItemsMeta[id]?.class_unknown)
    const marked = unclassed.length
        ? await noteListed(
              username,
              unclassed.filter(id => listed.has(id)),
              markedBy,
          )
        : new Set<string>()
    const withMarks: AuthItemsMeta = { ...authItemsMeta }
    for (const id of unclassed) {
        if (marked.has(id) && !reading.profile.items.get(id)?.moderated) {
            withMarks[id] = { ...authItemsMeta[id], was_listed: true }
        }
    }
    const meta = (id: string) => authItemsMeta[id] || {}
    // As the logged-out view does (requests.ts), or this account is a member of it
    if (login === 'never') {
        await noteOpened(
            username,
            ids.filter(id => meta(id).subreddit_type === 'private' && listed.has(id)),
        )
    }
    const covered = reading.covers
    const authSaysRemoved = (id: string) => authSaysItemRemoved(id, meta(id))
    const young = (id: string) => isYoungPost(meta(id))
    // Missing items first, each a possible removal; then listed posts a
    // listing can't clear
    const threads = await readViewerThreads(
        viewer,
        [
            ...ids.filter(
                id => !listed.has(id) && covered(id) && !authSaysRemoved(id) && !publiclyInvisibleReason(meta(id)),
            ),
            ...ids.filter(
                id =>
                    id.startsWith('t3_') &&
                    listed.has(id) &&
                    !authSaysRemoved(id) &&
                    !showsRemoved(id, listed.get(id)) &&
                    (young(id) || meta(id).known_removed),
            ),
        ],
        withMarks,
        listed,
        Math.max(restBegan, since),
        onPages ? await pageItems(viewer) : jsonItems(viewer),
        moderated,
    )
    await recordViewerThreadOutcome(viewer, threads.read, threads.resolved, threads.pending, threads.silent)
    const verdicts = threads.verdicts
    // One its own page shows is seen by others too, though no view lists what
    // the person hides from their profile: marked as listed, for when that
    // page stops showing it (the runs review's B). Only from a page read in
    // this check, as a kept verdict may be the last account's, and not from
    // its JSON, which may show what its pages won't. A moderator's view, which
    // shows it whatever others see, never reads live (K2).
    const shownLive = onPages ? unclassed.filter(id => threads.shown.has(id) && !marked.has(id)) : []
    if (shownLive.length) await noteListed(username, shownLive, markedBy)
    const results: { data: Record<string, any> }[] = []
    for (const id of ids) {
        const m = meta(id)
        const item = listed.get(id)
        const verdict = verdicts[id]
        const takenDown = isTakenDown(id, m) || isTakenDown(id, item) || verdict === 'reddit'
        const { carried, syntheticRemoved } = publicViewResult(id, m, takenDown)
        if (
            reading.keptOnly.has(id) &&
            (m.known_removed || m.confirming) &&
            !authSaysRemoved(id) &&
            (verdict || 'live') === 'live'
        ) {
            // Only the last read of the older pages lists it, which may be from
            // before its removal: no news, as the logged-out view has it
            // (requests.ts lookupItemsByID_fromPublicProfile)
            continue
        }
        if (authSaysRemoved(id) || takenDown || (item && showsRemoved(id, item)) || verdict === 'removed') {
            results.push(syntheticRemoved)
        } else if (item && onPages && m.known_takedown) {
            // Its card can't say whether Reddit's notice is gone, as its JSON
            // can: no news, as the logged-out view has it
        } else if (item) {
            if (!id.startsWith('t3_') || verdict === 'live') {
                results.push({ data: { ...item, ...carried } })
            } else if (!m.known_removed && !(m.confirming && young(id))) {
                // No thread verdict yet: listed, so visible, but a young post
                // may still be held, so the bridge isn't told it's publicly live
                results.push({
                    data: {
                        ...item,
                        is_robot_indexable: true,
                        ...carried,
                        ...(young(id) && { _public_view_unverified: true }),
                    },
                })
            }
            // Recorded removed, or young with its removal being counted, still
            // listed, no thread verdict: no news, so a listing alone never
            // flips a recorded removal back or starts a count over.
            // Young, not owed as in requests.ts: this path reads no mature post unless recorded removed
        } else if (covered(id) && publiclyInvisibleReason(m)) {
            // Monitoring reads these as unchecked, as for the public view
            results.push(syntheticRemoved)
        } else if (covered(id) && verdict === 'live') {
            results.push({ data: { name: id, author: username, is_robot_indexable: true, ...carried } })
        }
        // Not read this cycle, unreadable, or older than the part walked: no news
    }
    const { t1, t3 } = reading.profile.coverage
    dlog(
        'feed',
        `[reveddit] second-account lookup: ${ids.length} requested, ${results.length} returned, ` +
            `${listed.size} listed (floor t1 ${t1}, t3 ${t3})${onPages ? ', from its profile pages' : ''}`,
    )
    return results
}
