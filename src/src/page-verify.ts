import { getRemoteMechanism, MECHANISM_ABSENT_UNVERIFIED_UNKNOWN, MECHANISM_ABSENT_VERIFICATION } from './news'
import {
    PostPageStatus,
    FetchHtml,
    buildCommentThreadUrl,
    sitePermalink,
    buildPostPageUrl,
    buildCommentPageUrl,
    classifyPostPage,
    classifyCommentPage,
    isClosedCommunityPage,
    isOver18Page,
    buildCommentPartialUrl,
    describePageForDiag,
    solveChallenge,
    isModeratorView,
    isTakenDownPage,
    readOwnComment,
    readOwnPostPage,
} from './parse_html/new'
import browser from 'webextension-polyfill'
import { getMsSinceLastRateLimitHit } from './storage'
import { dlog, dlogSummary } from './diaglog'
import { newReddit } from './parse_html/common'
import {
    AuthItemsMeta,
    isYoungPost,
    authSaysItemRemoved,
    AuthItemMeta,
    absentLiveTtl,
    recordAbsentVerifyOutcome,
    STREAK_WARN_AT,
} from './lookup-status'
import {
    failedStatus,
    noteRateLimited,
    isRateLimitedNow,
    RECENT_RATE_LIMIT_WINDOW_MS,
    readLocal,
    isFresh,
    isMechanismDisabled,
} from './request-gates'

// What an item's own page says. 'reddit', of a comment: Reddit took it down
// itself and left its author's name on it (parse_html/new.ts isTakenDownPage).
// It's told as a removal, and its page read as seldom as a live one's, which it
// was taken for before (takedownTtl), counting it too (isConfirmingRemoval).
export type ItemPageStatus = PostPageStatus | 'reddit'

export const isAbsentUnverifiedUnknown = async (): Promise<boolean> =>
    (await getRemoteMechanism(MECHANISM_ABSENT_UNVERIFIED_UNKNOWN).catch(() => 'auto')) === 'on'

const POST_VERDICT_CACHE_KEY = 'www_post_page_verdicts'

const POST_VERDICT_TTL_MS = 2 * 3600 * 1000

const POST_VERDICT_UNKNOWN_TTL_MS = 30 * 60 * 1000

const POST_VERDICT_CACHE_MAX = 200

const POST_VERIFY_MAX_PER_CYCLE = 10

interface PostVerdictEntry {
    v: ItemPageStatus
    t: number // epoch ms of verification
    // Once held or removed: an 'unknown' since keeps the post re-verified at any age
    adverse?: boolean
    // POST_CLASSIFIER, when it was a post page's
    k?: number
    // Of a 'live' read before the last one had run out (isBeforeRemoval): what that
    // one had left, which this one counts for too, so it costs no read more
    more?: number
}

// Which post-page classifier a cached post verdict came from. 2 (0.0.5.28)
// reads only the banner's slot; the one before read the post's own title and
// body too, so its 'removed' or 'held' may have been the author's words. Such
// a verdict is read again rather than reused.
const POST_CLASSIFIER = 2

const isStalePostVerdict = (id: string, entry: { v: ItemPageStatus; k?: number }): boolean =>
    id.startsWith('t3_') && (entry.v === 'removed' || entry.v === 'held') && entry.k !== POST_CLASSIFIER

const classifierMark = (id: string) => (id.startsWith('t3_') ? { k: POST_CLASSIFIER } : {})

// A post once seen held or removed, or read 'unknown' since then (adverse):
// such a post is re-verified at any age, and its entry kept while there's room
const isAdverseVerdict = (e: PostVerdictEntry | undefined): boolean =>
    Boolean(e && (e.adverse || e.v === 'held' || e.v === 'removed'))

const postVerdictTtl = (e: PostVerdictEntry): number =>
    e.v === 'unknown' ? POST_VERDICT_UNKNOWN_TTL_MS : POST_VERDICT_TTL_MS + (e.more || 0)

// A post has one answer kept from when its profile listed it, and another from
// when it didn't. So as it comes back on the list, or goes again, the one in turn
// may be a 'live' from before a removal the other has read since, which says
// nothing of the post now: its page is read again. Not for one the other read
// while the clock ran ahead, until the clock reaches it.
const isBeforeRemoval = (
    entry: PostVerdictEntry | undefined,
    other: PostVerdictEntry | undefined,
    now: number,
): boolean => entry?.v === 'live' && isAdverseVerdict(other) && other!.t > entry.t && other!.t <= now

// Monitoring reports a removal once 3 to 5 cycles in a row read it, to ride
// out a stray answer, and marks each item it's counting and can still record
// (confirming). Every one of those cycles needs a read of its own, so for such
// an item a cached 'removed' or 'held' isn't reused. A read that decides
// nothing is cached as 'unknown', as any item's is: no verdict, and no read
// again for half an hour, so a removal counted while reddit refuses isn't
// asked for every cycle. Both caches here and the second account's
// (viewer-lookup.ts) work this way.
export const isConfirmingRemoval = (entry: { v: string } | undefined, meta: AuthItemMeta | undefined): boolean =>
    !!meta?.confirming && (entry?.v === 'removed' || entry?.v === 'held')

// The items due in the order a check reads them, as it may not get to them all.
// First those whose removal is being counted, unless their pages say nothing, as
// enough of those would hold up the rest for good. Then those with no answer that
// still counts, newest first, then whichever has waited the most times over for
// how long its answer counts. Newest first alone would leave the older ones of a
// long list unread for good where checks are far apart, as the newer ones are due
// again each time, and by the wait alone the newest's removals, which are the
// most, would be told hours later. Posts still listed (isListed) have every third
// turn. keptFor: how long an item's answer counts, 0 if it no longer does.
export const inTurn = <E extends { t: number; h?: 1 | 2 } & Silence>(
    due: string[],
    cache: Record<string, E>,
    authItemsMeta: AuthItemsMeta,
    keptFor: (id: string, entry: E) => number,
    now: number,
    isListed: (id: string) => boolean = () => false,
): string[] => {
    const isCounted = (id: string) => !!authItemsMeta[id]?.confirming && !cache[id]?.h && !isSilent(cache[id])
    const waits = new Map(
        due.map(id => {
            const entry = cache[id]
            const kept = entry ? keptFor(id, entry) : 0
            const since = now - Number(entry?.t)
            // Nor does one from a clock that ran ahead count
            return [id, kept > 0 && since >= 0 ? since / kept : Number.MAX_VALUE]
        }),
    )
    const byWait = due.filter(id => !isCounted(id)).sort((a, b) => waits.get(b)! - waits.get(a)!)
    const listed = byWait.filter(isListed)
    const missing = byWait.filter(id => !isListed(id))
    const order = due.filter(isCounted)
    while (missing.length || listed.length) order.push(...missing.splice(0, 2), ...listed.splice(0, 1))
    return order
}

// The other way round: a second account's rest switches views and back
// (requests.ts lookupItemsByID), and the view that comes back may hold a
// 'live' cached before a removal the other view recorded meanwhile. Such a
// 'live', from before both the removal was recorded and the rest began
// (restBegan, 0 when the second account hasn't rested), isn't reused: the item
// is read again, as with nothing cached, and what that read says is reused as
// any verdict is. Without a rest, nothing changes. Nor while removals go
// untracked, when nothing records an approval, nor for a removal recorded
// while the clock ran ahead, until the clock reaches it.
export const isLiveFromBeforeRemoval = (
    entry: { v: string; t: number } | undefined,
    meta: AuthItemMeta | undefined,
    restBegan: number,
): boolean => {
    const recorded = Number(meta?.known_removed && meta.removal_recorded_utc) * 1000
    return (
        entry?.v === 'live' &&
        recorded > 0 &&
        recorded <= Date.now() &&
        Number(entry.t) < Math.min(recorded + 1000, restBegan)
    )
}

// What a kept answer says. A 'live' from before the item's removal was told,
// as another computer on the same browser account may tell it, is no approval:
// the removal stands till that answer runs out and the item is read again. So
// that costs no read, and the item's locks are told meanwhile.
export const keptVerdict = <V extends string>(entry: { v: V; t: number }, meta: AuthItemMeta | undefined) =>
    entry.v === 'live' && entry.t < (meta?.removal_told_utc || 0) * 1000 ? 'removed' : entry.v

// A kept read of Reddit's notice on a comment that's neither told removed nor
// being counted. The check that made it began a count, so it's from before
// another view or computer told it's back, or from while removals went
// untracked, unless that check was cut short before it saved the count. It
// starts no removal: it says nothing till the comment is read again, as soon as
// a live one is.
export const isPastNotice = (entry: { v: string }, meta: AuthItemMeta | undefined): boolean =>
    entry.v === 'reddit' && !meta?.known_removed && !meta?.confirming

// The page verdicts, and the posts owed one that got none this cycle (paced
// after an 'unknown', undecided, or past the cycle's reads). mayRead is asked
// before each page, here and for the absent items: read-pace.ts's ownPagePace.
// restBegan: when a resting second account's rest began (isLiveFromBeforeRemoval).
// keptOnly: posts only the last read of the older pages lists, maybe from before
// their removal (requests.ts), so they aren't back on the list (isBeforeRemoval).
export const verifyFeedPresentPosts = async (
    ids: string[],
    presentIds: Set<string>,
    authItemsMeta: AuthItemsMeta,
    fetchHtml: FetchHtml,
    mayRead: () => boolean = () => true,
    restBegan = 0,
    keptOnly: ReadonlySet<string> = new Set(),
): Promise<{ verdicts: Record<string, ItemPageStatus>; owed: Set<string> }> => {
    const nowMs = Date.now()
    let cache = await readLocal<Record<string, PostVerdictEntry>>(POST_VERDICT_CACHE_KEY, {})
    const whenMissing = await readLocal<Record<string, AbsentVerdictEntry>>(ABSENT_VERDICT_CACHE_KEY, {})
    const isOutdated = (id: string) => !keptOnly.has(id) && isBeforeRemoval(cache[id], whenMissing[id], nowMs)
    const keptFor = (id: string, entry: PostVerdictEntry) =>
        isStalePostVerdict(id, entry) || isOutdated(id) || isLiveFromBeforeRemoval(entry, authItemsMeta[id], restBegan)
            ? 0
            : postVerdictTtl(entry)
    const verdicts: Record<string, ItemPageStatus> = {}
    // The posts only their page decides
    const needed: string[] = []
    const toFetch: string[] = []
    for (const id of ids) {
        if (!id.startsWith('t3_') || !presentIds.has(id)) {
            continue
        }
        const m = authItemsMeta[id]
        // Auth view already flags it removed → the caller uses that directly; no
        // page fetch needed.
        if (authSaysItemRemoved(id, m)) {
            continue
        }
        const cached = cache[id]
        // Mature + no adverse history → the feed is trustworthy, skip the page.
        // An adverse cached verdict — or a removal already recorded in storage
        // (which a fresh verdict cache knows nothing about) — forces
        // re-verification at any age so a post once seen as held/removed can't
        // silently flip back to approved.
        if (!isYoungPost(m) && !isAdverseVerdict(cached) && !m?.known_removed) {
            continue
        }
        needed.push(id)
        if (cached && !isConfirmingRemoval(cached, m) && isFresh(cached.t, keptFor(id, cached), nowMs)) {
            // A recent 'unknown' is paced, not returned: callers treat a
            // missing verdict as unresolved
            if (cached.v !== 'unknown') {
                verdicts[id] = keptVerdict(cached, m)
            }
            continue
        }
        toFetch.push(id)
    }
    // Paced like absent-item verification, and slower after a recent 429
    const budget = computeAbsentVerifyBudget(await getMsSinceLastRateLimitHit())
    const batch = inTurn(toFetch, cache, authItemsMeta, keptFor, nowMs).slice(
        0,
        Math.min(POST_VERIFY_MAX_PER_CYCLE, budget.maxPerCycle),
    )
    const wasAdverse = (id: string) => isAdverseVerdict(cache[id])
    let fetched = 0
    for (const id of batch) {
        if (!mayRead()) {
            break
        }
        if (fetched > 0) {
            await new Promise(r => setTimeout(r, budget.delayMs))
        }
        fetched++
        try {
            const verdict = await fetchAndClassifyItemPage(id, authItemsMeta[id] || {}, fetchHtml)
            dlog('verify', `[reveddit] post page verdict ${id}: ${verdict}`)
            const more = verdict === 'live' && isOutdated(id) ? cache[id].t + POST_VERDICT_TTL_MS - nowMs : 0
            cache[id] = {
                v: verdict,
                t: nowMs,
                k: POST_CLASSIFIER,
                ...(verdict === 'unknown' && wasAdverse(id) && { adverse: true }),
                ...(more > 0 && { more }),
            }
            if (verdict !== 'unknown') {
                verdicts[id] = verdict
            }
        } catch (err: any) {
            dlog('verify', `[reveddit] post page fetch failed ${id}:`, String(err?.message || err))
            cache[id] = { v: 'unknown', t: nowMs, k: POST_CLASSIFIER, ...(wasAdverse(id) && { adverse: true }) }
            if (noteRateLimited(err)) {
                break
            }
        }
    }
    if (fetched) {
        // Expired entries go first (an adverse one stays while there's room,
        // since it decides whether a mature post is verified), then the oldest.
        // Till then one says whose turn it is (inTurn).
        const counts = (e: PostVerdictEntry) => isAdverseVerdict(e) || isFresh(e.t, postVerdictTtl(e), nowMs)
        const entries = Object.entries(cache).sort(
            (a, b) => Number(counts(b[1])) - Number(counts(a[1])) || b[1].t - a[1].t,
        )
        cache = Object.fromEntries(entries.slice(0, POST_VERDICT_CACHE_MAX))
        try {
            await browser.storage.local.set({ [POST_VERDICT_CACHE_KEY]: cache })
        } catch {
            /* ignored */
        }
    }
    return { verdicts, owed: new Set(needed.filter(id => !verdicts[id])) }
}

// Feed absence stopped being a sufficient removal signal in ~2026-07: Reddit now
// also omits items from profile-hidden subreddits ("curate your profile") from
// the logged-out feed, so an unverified "missing" would flag every hidden-sub
// item as mod-removed. A feed-absent item's own logged-out page is authoritative:
// live items render there (profile-hidden included), removed ones don't (see
// classifyCommentPage / classifyPostPage). Verdicts are cached so each hidden
// item costs one page fetch per TTL, not per cycle; 'live' entries get a longer
// TTL since their only interesting transition (a later real removal) just waits
// for the next expiry. The challenge solve works without cookies (verified live
// 2026-07-20), so this runs in both tab and background modes.
const ABSENT_VERDICT_CACHE_KEY = 'www_absent_item_verdicts'

const ABSENT_VERDICT_ADVERSE_TTL_MS = 2 * 3600 * 1000

// A comment Reddit took down itself is read again no sooner than a removed one,
// nor than a live one of its age
export const takedownTtl = (createdUtc: number | undefined, nowMs: number): number =>
    Math.max(ABSENT_VERDICT_ADVERSE_TTL_MS, absentLiveTtl(createdUtc, nowMs))

// 'unknown' is cached too, briefly: when the channel is dead (unreadable pages,
// issue #14) an uncached unknown means the same newest-N items are re-fetched
// every cycle forever (~29k requests/day at the 1-min interval) while items
// past the per-cycle budget are never attempted. Pacing retries lets the budget
// rotate through the whole absent set and stops the extension's own traffic
// from feeding whatever flagging causes the unreadable pages. Unknowns stay out
// of the returned verdicts — callers still treat them as unresolved.
const ABSENT_VERDICT_UNKNOWN_TTL_MS = 30 * 60 * 1000

// A comment whose own page is Reddit's over-18 page (h: 2, parse_html/new.ts
// isOver18Page), or an item whose page is its community's keeping the reader
// out (isClosedCommunityPage), neither of which ever says whether it's there:
// read again only after 6 hours, and no failure of the channel, whatever is
// known of the item (the runs review's A; from round 7, a post in a private
// community the list didn't know for one brought a lasting warning). The same
// where such a page isn't recognized but likely (h: 1): for a comment in a
// community with NSFW threads on the list whose own page read and said nothing
// (review 3's F4), and for any comment of unknown class whose own page loaded
// and said nothing at two reads in a row, as that page does at every read,
// whatever its community (review 4's M4): a comment no page shows gets no
// warning then, which the owner accepted (12-20).
export const ABSENT_VERDICT_GATED_TTL_MS = 6 * 3600 * 1000

// Signed out, such a page itself (h: 2) of a comment no outside view or page of
// its own has ever shown is read again only after a day: its thread was most
// likely behind it from the start, and that page says nothing for as long as it
// is. Every 6 hours, for each such comment on the list, took more reads than
// before round 7 (that round's long runs). One others could see before, or
// whose class is known, is asked about as above, as its thread may be unmarked,
// or its community opened, again.
const GATED_NEVER_SHOWN_TTL_MS = 24 * 3600 * 1000

const ABSENT_VERDICT_CACHE_MAX = 200

// Bounds the burst when a user newly hides a large subreddit: at most this many
// page fetches per cycle; the rest stay unverified (omitted) until later cycles.
const ABSENT_VERIFY_MAX_PER_CYCLE = 20

const ABSENT_VERIFY_DELAY_MS = 500

export const computeAbsentVerifyBudget = (
    msSinceLastRateLimitHit: number | null,
): { maxPerCycle: number; delayMs: number } => {
    if (msSinceLastRateLimitHit !== null && msSinceLastRateLimitHit < RECENT_RATE_LIMIT_WINDOW_MS) {
        return {
            maxPerCycle: Math.max(3, Math.floor(ABSENT_VERIFY_MAX_PER_CYCLE / 2)),
            delayMs: ABSENT_VERIFY_DELAY_MS * 2,
        }
    }
    return { maxPerCycle: ABSENT_VERIFY_MAX_PER_CYCLE, delayMs: ABSENT_VERIFY_DELAY_MS }
}

interface AbsentVerdictEntry {
    v: ItemPageStatus
    t: number // epoch ms of verification
    // POST_CLASSIFIER, for a post
    k?: number
    // an 'unknown' that's gated (ABSENT_VERDICT_GATED_TTL_MS). 2: its page was
    // one Reddit puts in its place, the over-18 page or a closed community's,
    // which holds whatever is known of the item since. 1: likely that, from a
    // page of a comment in a community with NSFW threads, or of one whose page
    // twice in a row loaded and said nothing
    h?: 1 | 2
    // reads in a row, up to 2, that loaded a class-unknown comment's own page
    // and said nothing of it; a read that failed leaves the count as it was
    q?: number
    // over: its item was listed since, so what kept others out has ended.
    // again: gated anew within the time the last one would have been kept
    // (GateEnd)
    over?: 1
    again?: 1
    // Silence
    f?: number
    s?: number
}

// Remote gate for the whole feed-absent verification path. Default: enabled
// (no extension-news.json entry needed). Remotely flipping the mechanism 'off'
// reverts to the pre-0.0.5.14 classification — feed absence within coverage
// counts as removed, no page fetches — as field insurance against a Reddit
// markup change the classifier misreads. Dev override (highest priority):
//   chrome.storage.local.set({ dev_disable_absent_verification: true })  // or false
//   chrome.storage.local.remove('dev_disable_absent_verification')       // defaults
const DEV_DISABLE_ABSENT_VERIFICATION_KEY = 'dev_disable_absent_verification'

export const isAbsentVerificationDisabled = () =>
    isMechanismDisabled(DEV_DISABLE_ABSENT_VERIFICATION_KEY, MECHANISM_ABSENT_VERIFICATION, false)

// What the pages read for an item showed beside its verdict. gate: one was a
// page Reddit puts in its place, in the log's words, which means something for
// an item they left unknown: the over-18 page, or a closed community's.
// moderated: one was a moderator's view, which decides only a removal (K2)
export interface PageVisit {
    gate?: string
    moderated?: true
}
const CLOSED_GATE = "a closed community's page"

// An item's own logged-out page, classified: for feed-absent items of either
// kind, and for young feed-present posts (verifyFeedPresentPosts). scaffoldAbsence
// is what a comment's thread page without the comment reads as. signedIn: the
// second account reads it (viewer-lookup.ts), which may moderate there, and a
// moderator's view shows a removed item whole: only a mark that means removed
// decides there, and anything else says nothing (parse_html/new.ts K2). visit
// takes what else its pages showed.
export const fetchAndClassifyItemPage = async (
    id: string,
    meta: AuthItemMeta,
    fetchHtml: FetchHtml,
    scaffoldAbsence: 'removed' | 'unknown' = 'removed',
    signedIn = false,
    visit: PageVisit = {},
): Promise<ItemPageStatus> => {
    // URLs reddit answers without a redirect. A background fetch loses its
    // solved challenge on one and gets a new challenge (2026-10-17), so
    // /comments/<id>/ is the fallback for posts: it 301s to the permalink.
    // A profile post's /r/u_<name>/ permalink 301s too, so it's read at
    // /user/<name>/ (sitePermalink). Comments get the site's form, since the
    // API's permalink form is a redirect shell (see buildCommentThreadUrl).
    const threadUrl = !id.startsWith('t3_') && meta.permalink ? buildCommentThreadUrl(meta.permalink, id) : null
    let url: string
    if (id.startsWith('t3_')) {
        url =
            meta.permalink && /^\/(r|user)\//.test(meta.permalink)
                ? newReddit + sitePermalink(meta.permalink)
                : buildPostPageUrl(id)
    } else if (threadUrl) {
        url = threadUrl
    } else if (meta.link_id) {
        url = buildCommentPageUrl(id, meta.link_id)
    } else if (meta.permalink) {
        url = newReddit + sitePermalink(meta.permalink)
    } else {
        return 'unknown'
    }
    const classify = (html: string): ItemPageStatus => {
        if (signedIn && isModeratorView(html)) {
            visit.moderated = true
            const read = id.startsWith('t3_') ? readOwnPostPage(html, id) : readOwnComment(html, id)
            return read.verdict === 'removed' ? 'removed' : 'unknown'
        }
        if (id.startsWith('t3_')) return classifyPostPage(html, id).status
        const read = classifyCommentPage(html, id, scaffoldAbsence)
        return read === 'live' && isTakenDownPage(html, id) ? 'reddit' : read
    }
    // A page that doesn't decide this item is a route the fetcher should move
    // off (see FetchHtml). Judged on the page itself: a thread served without
    // the comment is a real answer, even while the remote valve
    // (MECHANISM_ABSENT_UNVERIFIED_UNKNOWN) turns its verdict into 'unknown'.
    // A page Reddit puts in its place is looked for here, on every route's
    // page, as the fetcher gives back only the last where none decides.
    const readable = (html: string) => {
        if (id.startsWith('t1_') && isOver18Page(html, meta.link_id || '')) visit.gate = 'the over-18 page'
        else if (isClosedCommunityPage(html)) visit.gate = CLOSED_GATE
        return (
            (id.startsWith('t3_') ? classifyPostPage(html, id).status : classifyCommentPage(html, id, 'removed')) !==
            'unknown'
        )
    }
    // Comments: try the site's own /svc comment-tree partial first — same
    // classifier signals, a fraction of the page weight, and the route most
    // likely to stay readable for clients whose full permalink pages are
    // walled (see buildCommentPartialUrl). Unreadable or failed → fall through
    // to the full page exactly as before.
    if (!id.startsWith('t3_') && meta.permalink) {
        const partialUrl = buildCommentPartialUrl(meta.permalink, id)
        if (partialUrl) {
            try {
                const partial = await fetchHtml(partialUrl, readable)
                const verdict = classify(partial)
                if (verdict !== 'unknown') {
                    return verdict
                }
                dlog(
                    'verify',
                    `[reveddit] ${id} svc partial unreadable, trying full page`,
                    describePageForDiag(partial),
                )
            } catch (err: any) {
                // A 429 on the partial is a real client-level signal even if
                // the full-page fallback below happens to be served. Only a
                // 429: a 403 is about the route, which the fetcher moved off.
                noteRateLimited(err)
                dlog(
                    'verify',
                    `[reveddit] ${id} svc partial fetch failed, trying full page:`,
                    String(err?.message || err),
                )
            }
        }
    }
    // Where the shorter page was one Reddit puts in the item's place, that's the
    // answer if the full one is refused, or its puzzle's solution is, but for a
    // 429, which ends the check. A community's notice on both needs no other route.
    const noticed = visit.gate === CLOSED_GATE
    const readFull = (address: string): Promise<string> =>
        fetchHtml(address, page => readable(page) || (noticed && isClosedCommunityPage(page))).catch(err => {
            if (!visit.gate || failedStatus(err) === 429) throw err
            return ''
        })
    let html = await readFull(url)
    let verdict = classify(html)
    if (verdict === 'unknown') {
        const firstPage = describePageForDiag(html)
        const solutionUrl = solveChallenge(html, url)
        if (solutionUrl) {
            html = await readFull(solutionUrl)
            verdict = classify(html)
            if (verdict === 'unknown') {
                dlog(
                    'verify',
                    `[reveddit] ${id} page unreadable after challenge solve`,
                    `${firstPage} → ${describePageForDiag(html)}`,
                )
            }
        } else {
            dlog('verify', `[reveddit] ${id} page unreadable (no solvable challenge)`, firstPage)
        }
    }
    return verdict
}

// Whether a comment's page saying nothing may be its removal: others could see
// it (review 5's N1), and it's in no community with NSFW threads on the list,
// where the over-18 page explains it, as until round 6 (the runs review's A)
const wasSeen = (meta: AuthItemMeta | undefined): boolean => !!meta?.was_listed && !meta.nsfw_community

// A private community keeps others out of an item's page for as long as it's
// private, and the view lists the item again once it opens. So what a gated
// verdict said is over then: an item that goes missing later is read anew, not
// after the rest of the 6 hours, as that may be its removal. But only once in
// those 6 hours, which go on from the first read (again), for a community that
// closes again and again. l: read while listed, which being listed then doesn't
// contradict.
export interface GateEnd {
    h?: 1 | 2
    t: number
    l?: 1
    over?: 1
    again?: 1
}
// Marks the listed items' gated verdicts over, and ends their silence (Silence),
// so one that goes missing later starts its count anew. True when it changed any.
export const endGates = (cache: Record<string, GateEnd & Silence>, listed: Iterable<string>): boolean => {
    let changed = false
    for (const id of listed) {
        const entry = cache[id]
        if (!entry || entry.l) continue
        const isOver = !!entry.h && !entry.over && !entry.again
        if (!isOver && !entry.f) continue
        const { f: _reads, s: _since, ...rest } = entry
        cache[id] = { ...rest, ...(isOver && { over: 1 as const }) }
        changed = true
    }
    return changed
}
// What a verdict that's gated keeps of the last one
export const gatedAgain = (last: GateEnd | undefined, now: number): { again?: 1; t?: number } =>
    last?.over && isFresh(last.t, ABSENT_VERDICT_GATED_TTL_MS, now) ? { again: 1, t: last.t } : {}

// The same for the logged-out view, from what it lists in this check
export const noteListedAgain = async (listed: string[]): Promise<void> => {
    const cache = await readLocal<Record<string, AbsentVerdictEntry>>(ABSENT_VERDICT_CACHE_KEY, {})
    if (!endGates(cache, listed)) return
    await browser.storage.local.set({ [ABSENT_VERDICT_CACHE_KEY]: cache }).catch(() => {})
}

// Reddit's answer that there's no such page, not its refusal to give it
export const isNotFound = (err: unknown): boolean => [404, 410].includes(failedStatus(err))

// An item's reads in a row that failed, or said nothing its removal couldn't be
// behind (f), and since when it's been silent (isSilent) while others' pages
// answered (s). Not a page Reddit puts in its place (h), a moderator's view of it
// (m), nor a blank load (q) of a comment no outside view has seen.
export interface Silence {
    f?: number
    s?: number
}
// An answer counts for up to 6 hours (lookup-status.ts absentLiveTtl), so where
// pages answer at all, some has within this
const SOME_ANSWER_MS = 7 * 3600 * 1000
// notFound: Reddit answered that there's no such page (isNotFound), as it does in
// a banned community. That's about this page alone, so it needs no others' answers.
export const countSilence = (
    entry: { v: string; t: number; h?: 1 | 2; q?: number; m?: 1 },
    last: ({ t: number } & Silence) | undefined,
    isUnseen: boolean,
    cache: Record<string, { v: string; t: number }>,
    notFound = false,
): Silence => {
    if (entry.v !== 'unknown' || entry.m || entry.h === 2 || (isUnseen && (entry.h || entry.q))) return {}
    if (!last?.f) return { f: 1, s: entry.t }
    const answers = notFound || Object.values(cache).some(({ v, t }) => v !== 'unknown' && t > last.t - SOME_ANSWER_MS)
    return { f: last.f + 1, s: isSilent(last) && answers ? last.s : entry.t }
}
// One such read is noise, and with many items some page fails at most checks. So
// an item is silent from the fifth in a row, and then warned about whatever the
// others' pages answer: those of items that are up answer all along.
export const isSilent = (entry: Silence | undefined): boolean => (entry?.f || 0) >= STREAK_WARN_AT
// After a day of it, while others' pages answered or its own wasn't found, its
// page is gone for a reason of its own, such as its community's ban, and not
// refused. It's read every 6 hours then, like one Reddit puts in its place, and
// nothing warns of it.
const GONE_AFTER_MS = 24 * 3600 * 1000
export const isGone = (entry: ({ t: number } & Silence) | undefined): boolean =>
    !!entry && isSilent(entry) && entry.t - Number(entry.s) >= GONE_AFTER_MS

// profileEmpty: the profile reads empty to others this check. A removal being
// counted then keeps its cached verdict, as the shadowban answer it gives
// (requests.ts) holds the count where it is: its page is read once in the
// verdict's life, not at every check (review 4's M1).
export const verifyFeedAbsentItems = async (
    ids: string[],
    authItemsMeta: AuthItemsMeta,
    fetchHtml: FetchHtml,
    mayRead: () => boolean = () => true,
    restBegan = 0,
    profileEmpty = false,
): Promise<Record<string, ItemPageStatus>> => {
    const nowMs = Date.now()
    let cache = await readLocal<Record<string, AbsentVerdictEntry>>(ABSENT_VERDICT_CACHE_KEY, {})
    const whenListed = await readLocal<Record<string, PostVerdictEntry>>(POST_VERDICT_CACHE_KEY, {})
    const verdicts: Record<string, ItemPageStatus> = {}
    const toFetch: string[] = []
    let recentUnknownSkipped = 0
    // Items whose verdict is gated (h), kept or read this cycle, the blank loads
    // read this cycle of comments no outside view has listed, and past notices
    let gatedItems = 0
    const isGated = (entry: AbsentVerdictEntry, meta: AuthItemMeta | undefined) =>
        entry.h === 2 || (!!entry.h && !!meta?.class_unknown && !wasSeen(meta)) || isGone(entry)
    const keptFor = (id: string, entry: AbsentVerdictEntry): number => {
        const meta = authItemsMeta[id]
        if (entry.over || isStalePostVerdict(id, entry) || isLiveFromBeforeRemoval(entry, meta, restBegan)) return 0
        if (isBeforeRemoval(entry, whenListed[id], nowMs)) return 0
        if (entry.v === 'live' || isPastNotice(entry, meta)) return absentLiveTtl(meta?.created_utc, nowMs)
        if (entry.v === 'reddit') return takedownTtl(meta?.created_utc, nowMs)
        if (entry.v === 'removed') return ABSENT_VERDICT_ADVERSE_TTL_MS
        if (entry.h === 2 && meta?.class_unknown && !meta.was_listed) return GATED_NEVER_SHOWN_TTL_MS
        return isGated(entry, meta) ? ABSENT_VERDICT_GATED_TTL_MS : ABSENT_VERDICT_UNKNOWN_TTL_MS
    }
    for (const id of ids) {
        const cached = cache[id]
        const meta = authItemsMeta[id]
        if (
            cached &&
            !(isConfirmingRemoval(cached, meta) && !profileEmpty) &&
            isFresh(cached.t, keptFor(id, cached), nowMs)
        ) {
            if (isPastNotice(cached, meta) || (cached.v === 'unknown' && isGated(cached, meta))) {
                gatedItems++
            } else if (cached.v === 'unknown') {
                // Recently confirmed unreadable — pace instead of retrying
                // every cycle. Stays out of `verdicts` (callers treat it as
                // unresolved, fail-open).
                recentUnknownSkipped++
            } else {
                verdicts[id] = keptVerdict(cached, meta)
            }
            continue
        }
        toFetch.push(id)
    }
    const budget = computeAbsentVerifyBudget(await getMsSinceLastRateLimitHit())
    if (toFetch.length && budget.maxPerCycle < ABSENT_VERIFY_MAX_PER_CYCLE) {
        dlog('ratelimit', `[reveddit] absent verification budget reduced to ${budget.maxPerCycle}/cycle (recent 429)`)
    }
    const scaffoldAbsence = (await isAbsentUnverifiedUnknown()) ? 'unknown' : 'removed'
    let fetched = 0
    let freshDefinitive = 0
    const isUnseen = (id: string) => !!authItemsMeta[id]?.class_unknown && !wasSeen(authItemsMeta[id])
    // Reads that say how the channel does: not a page Reddit puts in the
    // item's place, nor one that loaded and said nothing of a comment that may
    // be behind such a page, gated or not yet (review 5's N2), unless an
    // outside view has listed it, as then it may be the removal (N1)
    let counted = 0
    for (const id of inTurn(toFetch, cache, authItemsMeta, keptFor, nowMs)) {
        if (fetched >= budget.maxPerCycle || !mayRead()) {
            break
        }
        if (fetched > 0) {
            await new Promise(r => setTimeout(r, budget.delayMs))
        }
        fetched++
        const last = cache[id]
        const blanks = last?.q || 0
        try {
            const visit: PageVisit = {}
            const verdict = await fetchAndClassifyItemPage(
                id,
                authItemsMeta[id] || {},
                fetchHtml,
                scaffoldAbsence,
                false,
                visit,
            )
            const gate = verdict === 'unknown' ? visit.gate : undefined
            dlog('verify', `[reveddit] absent item verdict ${id}: ${verdict}${gate ? ` (${gate})` : ''}`)
            // A class-unknown comment's own page loaded and said nothing (a
            // read that fails throws). The remote option's thread without the
            // comment isn't nothing, though it reads 'unknown' too.
            const blank = verdict === 'unknown' && !!authItemsMeta[id]?.class_unknown && scaffoldAbsence === 'removed'
            // A listed comment's is a failed read: it leaves the count, and
            // only a page put in its place gates it
            const listed = wasSeen(authItemsMeta[id])
            const q = blank && !listed ? Math.min(2, blanks + 1) : blank ? blanks : 0
            const gated =
                !!gate || (verdict === 'unknown' && !listed && (!!authItemsMeta[id]?.nsfw_community || q >= 2))
            cache[id] = {
                v: verdict,
                t: nowMs,
                ...classifierMark(id),
                ...(gated && { h: gate ? (2 as const) : (1 as const), ...gatedAgain(last, nowMs) }),
                ...(q > 0 && { q }),
            }
            Object.assign(cache[id], countSilence(cache[id], last, isUnseen(id), cache))
            if (gated || (blank && !listed) || isGone(cache[id])) gatedItems++
            else counted++
            if (verdict !== 'unknown') {
                verdicts[id] = verdict
                freshDefinitive++
            }
        } catch (err: any) {
            dlog('verify', `[reveddit] absent item verification failed ${id}:`, String(err?.message || err))
            // Paced like an unreadable page. A wall on every route (the
            // captcha, the block page) must not be retried every cycle.
            const notFound = isNotFound(err)
            cache[id] = { v: 'unknown', t: nowMs, ...classifierMark(id), ...(blanks > 0 && { q: blanks }) }
            Object.assign(cache[id], countSilence(cache[id], last, isUnseen(id), cache, notFound))
            // One not found, whose removal was told, says nothing of the channel
            if (isGone(cache[id]) || (notFound && authItemsMeta[id]?.known_removed)) gatedItems++
            else counted++
            // One hit an item: a 429 on its partial has already started the
            // backoff, and two would double the wait
            if (!(await isRateLimitedNow())) {
                noteRateLimited(err)
            }
        }
        // A 429 on any of the item's reads ends this cycle's checks: without
        // this, a rate-limited client burns the whole verification budget every
        // cycle producing silent unknowns (no alert, no Paused banner).
        if (await isRateLimitedNow()) {
            break
        }
    }
    if (fetched > 0 || recentUnknownSkipped > 0) {
        dlogSummary(
            'verify',
            `[reveddit] absent verify: ${fetched} fetched, ${recentUnknownSkipped} paced (recent unknown), ` +
                `${gatedItems} gated (their pages can't say), ${freshDefinitive} resolved this cycle`,
        )
    }
    // One whose removal was told has nothing left to miss
    const silent = ids.some(id => !authItemsMeta[id]?.known_removed && isSilent(cache[id]) && !isGone(cache[id]))
    if (counted > 0) {
        await recordAbsentVerifyOutcome(freshDefinitive > 0 && !silent, silent)
    } else if (gatedItems + Object.keys(verdicts).length === ids.length) {
        // Every item decided or gated: as with nothing absent (requests.ts),
        // nothing is left to warn about, so a streak of failed reads ends once
        // Reddit answers again, though only gated items are absent (review 4's
        // M3), and once the item that failed is listed again or deleted, though
        // the others' answers are kept. A blank load of a comment no view has
        // listed counts as gated, from the first (review 5's N2); a listed one's
        // never does (N1).
        await recordAbsentVerifyOutcome(true)
    }
    if (fetched > 0) {
        const entries = Object.entries(cache).sort((a, b) => b[1].t - a[1].t)
        cache = Object.fromEntries(entries.slice(0, ABSENT_VERDICT_CACHE_MAX))
        try {
            await browser.storage.local.set({ [ABSENT_VERDICT_CACHE_KEY]: cache })
        } catch {
            /* ignored */
        }
    }
    return verdicts
}
