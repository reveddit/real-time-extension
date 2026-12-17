import { FetchHtml, PublicProfileData, fullnameValue, getPublicProfileItems } from './parse_html/new'
import browser from 'webextension-polyfill'
import { dlog } from './diaglog'
import { getRemoteMechanism, MECHANISM_OLDER_PAGES_PACE } from './news'
import { clearRateLimitBackoff } from './storage'
import { isRemovedItem, RedditItem } from './common'
import { fetchHtmlAsViewer, getViewer, isSignedInViewer } from './viewer'
import { isBlockPageByWords } from './logged-in-fetch'
import {
    PROFILE_CONTROL_USER,
    AuthItemsMeta,
    recordWwwDetectOutcome,
    recordUnreadableTabOutcome,
    reportPublicProfileShadowban,
    publiclyInvisibleReason,
    notePublicProfileUnavailable,
    recordPaginationOutcome,
    recordAbsentVerifyOutcome,
    authSaysPostRemoved,
    isCovered,
    publicViewUncheckedReason,
    notePublicViewUnchecked,
    viewerCheckedLast,
    VIEWER_THREAD_FAILURES_KEY,
} from './lookup-status'
import { getWwwHtmlFetcher, httpFailure, judgePage } from './www-fetcher'
import { notePublicViewUnreadable, notePublicViewLoginWall, endPublicViewLoginWall } from './public-cookies'
import { isLoginWallMessage } from './login-wall-config'
import { noteRateLimited, isRateLimitedNow, readLocal, isFresh } from './request-gates'
import {
    verifyFeedPresentPosts,
    isAbsentVerificationDisabled,
    isAbsentUnverifiedUnknown,
    verifyFeedAbsentItems,
} from './page-verify'
import { lookupOtherItemsByID_authed } from './followed-lookup'
import { lookupItemsByID_fromViewer } from './viewer-lookup'

const PROFILE_CONTROL_KEY = 'public_profile_control'

const PROFILE_CONTROL_TTL_MS = 6 * 3600 * 1000

const PROFILE_CONTROL_FAILED_TTL_MS = 30 * 60 * 1000

const controlProfileLoads = async (fetchHtml: FetchHtml): Promise<boolean> => {
    const now = Date.now()
    const stored: any = await readLocal(PROFILE_CONTROL_KEY, null)
    const t = Number(stored?.t || 0)
    if (stored?.ok === true && isFresh(t, PROFILE_CONTROL_TTL_MS, now)) {
        return true
    }
    if (stored?.ok === false && isFresh(t, PROFILE_CONTROL_FAILED_TTL_MS, now)) {
        return false
    }
    const control: PublicProfileData = await getPublicProfileItems(PROFILE_CONTROL_USER, fetchHtml, [], 0)
    if (!control.valid) {
        dlog(
            'feed',
            `[reveddit] control profile u/${PROFILE_CONTROL_USER} did not load: ${control.error || 'unrecognized'}`,
        )
    }
    try {
        await browser.storage.local.set({ [PROFILE_CONTROL_KEY]: { ok: control.valid, t: now } })
    } catch {
        /* ignored */
    }
    return control.valid
}

// The profile's older pages (its "load more" partials) are read at most every
// OLDER_PAGES_MS. Reading each tab's first page and up to 4 older ones on
// every check drew a 429 every 20 minutes (2026-12-13). The checks between
// read the first pages alone and take the items past them from the last read,
// so a removal there is seen up to OLDER_PAGES_MS later. Only a read that got
// as far as it meant to is kept: after one whose pagination stopped, or that
// left a tab unread (floor Infinity), the next check reads the older pages
// again. So does a check started from the options page (forgetOlderPages).
export const OLDER_PAGES_KEY = 'public_profile_older_pages'
const OLDER_PAGES_MS = 10 * 60 * 1000

interface OlderPages {
    user: string
    t: number
    ids: string[]
    coverage: { t1: number; t3: number }
}

export const forgetOlderPages = () => browser.storage.local.remove(OLDER_PAGES_KEY).catch(() => {})

// The profile as a check judges items by it
interface ProfileReading {
    profile: PublicProfileData
    // The items only an earlier read of the older pages lists
    keptOnly: ReadonlySet<string>
    // Whether an item would be listed, if the public could see it
    covers: (id: string) => boolean
    // How old that read is
    olderAge?: number
}

const ownReading = (profile: PublicProfileData): ProfileReading => ({
    profile,
    keptOnly: new Set(),
    covers: id => isCovered(id, profile.coverage),
})

// A check's first pages, with the items past them from the last read of the
// older pages, and that read's coverage where it went further. A tab the
// check couldn't read (floor Infinity) leaves its items unjudged, and a kind
// the last read listed none of (an empty or hidden tab) has nothing to go by.
// Nor does that read cover an item newer than all it lists: one that newer
// ones have pushed past the first page since was in reach of neither.
const withOlderPages = (profile: PublicProfileData, older: OlderPages, author: string): ProfileReading => {
    const items = new Map(profile.items)
    const coverage = { ...profile.coverage }
    const keptOnly = new Set<string>()
    const newest = { t1: 0, t3: 0 }
    for (const kind of ['t1', 't3'] as const) {
        const floor = profile.coverage[kind]
        const kept = older.ids.filter(id => id.startsWith(`${kind}_`))
        if (floor === Infinity || !kept.length) continue
        coverage[kind] = Math.min(floor, older.coverage[kind])
        newest[kind] = Math.max(...kept.map(fullnameValue))
        for (const id of kept) {
            if (fullnameValue(id) >= floor) continue
            items.set(id, { name: id, author })
            keptOnly.add(id)
        }
    }
    return {
        profile: { ...profile, items, coverage },
        keptOnly,
        covers: id =>
            isCovered(id, profile.coverage) ||
            (isCovered(id, coverage) && fullnameValue(id) <= newest[id.startsWith('t3_') ? 't3' : 't1']),
    }
}

// The news feed's olderPagesPace switch, 'off', reads the older pages on every check
const readPublicProfile = async (username: string, fetchHtml: FetchHtml, ids: string[]): Promise<ProfileReading> => {
    const user = username.toLowerCase()
    const now = Date.now()
    const paced = (await getRemoteMechanism(MECHANISM_OLDER_PAGES_PACE).catch(() => 'auto')) !== 'off'
    const older = paced ? await readLocal<OlderPages | null>(OLDER_PAGES_KEY, null) : null
    if (
        older?.user === user &&
        isFresh(older.t, OLDER_PAGES_MS, now) &&
        Array.isArray(older.ids) &&
        Number.isFinite(older.coverage?.t1) &&
        Number.isFinite(older.coverage?.t3)
    ) {
        const profile = await getPublicProfileItems(username, fetchHtml, ids, 0)
        const reading = profile.valid ? withOlderPages(profile, older, username) : ownReading(profile)
        return { ...reading, olderAge: now - older.t }
    }
    const profile = await getPublicProfileItems(username, fetchHtml, ids)
    const { t1, t3 } = profile.coverage
    if (paced && profile.valid && !profile.paginationStopped && Number.isFinite(t1) && Number.isFinite(t3)) {
        const kept: OlderPages = { user, t: now, ids: [...profile.items.keys()], coverage: { t1, t3 } }
        await browser.storage.local.set({ [OLDER_PAGES_KEY]: kept }).catch(() => {})
    }
    return ownReading(profile)
}

// Primary detection path: compare the requested (authenticated) ids against the
// logged-out www.reddit.com profile. Present → not removed. Missing within the
// paginated coverage window → removed. Missing below the window → status unknown,
// omitted entirely so the caller neither alerts nor resets removal counts.
export const lookupItemsByID_fromPublicProfile = async (
    ids: string[],
    username: string,
    authItemsMeta: AuthItemsMeta = {},
) => {
    const fetcher = await getWwwHtmlFetcher()
    const { fetchHtml } = fetcher
    const { profile, keptOnly, covers, olderAge } = await readPublicProfile(username, fetchHtml, ids)
    if (!profile.valid) {
        const reason = profile.error || 'unrecognized response'
        // Both profile tabs are a 404 while the logged-in view lists items:
        // logged out, the account doesn't exist, which is how a site-wide
        // shadowban (or a suspension) looks. Same warning as an empty profile,
        // once a profile known to exist still loads.
        if (ids.length && profile.missing) {
            if (await controlProfileLoads(fetchHtml)) {
                await recordWwwDetectOutcome(true)
                return reportPublicProfileShadowban(username, 'missing (404)', true)
            }
            dlog('feed', `[reveddit] public profile for ${username} is a 404, but so is the control; not a shadowban`)
        }
        await recordWwwDetectOutcome(false, {
            reason,
            loginWall: !!profile.loginWall,
            withTab: fetcher.withTab,
            unreadable: !!profile.unreadable,
        })
        if (profile.unreadable) {
            await notePublicViewUnreadable()
        }
        // Reddit may ask only these cookies for a login: new ones may read
        if (profile.loginWall) {
            await notePublicViewLoginWall()
        }
        // A 429 enters the shared backoff. Refusals don't touch the status:
        // recordWwwDetectOutcome reports a persistent failure itself.
        noteRateLimited(new Error(reason))
        throw new Error(`www profile lookup invalid: ${reason}`)
    }
    // Read, though maybe not one tab, whose items go unchecked: they're
    // uncovered (coverage Infinity), so they're left out below
    await recordWwwDetectOutcome(true, { unreadable: !!profile.unreadable })
    await recordUnreadableTabOutcome(profile.unreadableKind, profile.error)
    if (profile.hidden) {
        const tabs = [profile.hidden.t1 && 'comments', profile.hidden.t3 && 'posts'].filter(Boolean).join(' and ')
        dlog(
            'feed',
            `[reveddit] u/${username} hides their ${tabs} from logged-out visitors; each is checked on its own page`,
        )
    }
    if (profile.emptyProfile && ids.length) {
        // An account whose every item is NSFW, quarantined or in a private
        // subreddit is publicly empty by design, not shadowbanned: fall through
        // so the classification loop reads those (readLookupResult) instead
        // of parking the account behind a permanent banner. An id with
        // no meta could be visible, so it keeps the shadowban reading.
        const anyPubliclyVisibleClass = ids.some(id => !publiclyInvisibleReason(authItemsMeta[id]))
        if (!anyPubliclyVisibleClass) {
            dlog(
                'feed',
                `[reveddit] public profile for ${username} is empty, but every item is NSFW, quarantined or private; not treated as a shadowban`,
            )
        } else {
            // The whole profile is publicly empty while the authenticated view has
            // items — the shadowban signature
            await reportPublicProfileShadowban(username, 'empty', false)
        }
    }
    await notePublicProfileUnavailable(null)
    await recordPaginationOutcome(profile.paginationStopped)
    const { verdicts: postVerdicts, owed: postsOwed } = await verifyFeedPresentPosts(
        ids,
        new Set(profile.items.keys()),
        authItemsMeta,
        fetchHtml,
    )
    // Feed-absent items within coverage can be profile-hidden rather than
    // removed — verify against their own pages before concluding anything.
    // Skipped: auth-confirmed removals, and publicly-invisible classes whose
    // pages are gated logged-out (monitoring exempts those from removal anyway).
    const absentVerificationDisabled = await isAbsentVerificationDisabled()
    const absentUnverifiedIsUnknown = await isAbsentUnverifiedUnknown()
    const absentToVerify = ids.filter(id => {
        if (absentVerificationDisabled) {
            return false
        }
        if (profile.items.has(id)) {
            return false
        }
        const meta = authItemsMeta[id] || {}
        if (authSaysPostRemoved(id, meta)) {
            return false
        }
        if (publiclyInvisibleReason(meta)) {
            return false
        }
        return covers(id)
    })
    // A post page's 429 (verifyFeedPresentPosts) ends this cycle's page
    // checks: the absent items get no verdict, which is no news
    const rateLimited = absentToVerify.length > 0 && (await isRateLimitedNow())
    if (rateLimited) {
        dlog('feed', `[reveddit] ${absentToVerify.length} feed-absent items not verified: rate limited`)
    }
    const absentVerdicts =
        absentToVerify.length && !rateLimited
            ? await verifyFeedAbsentItems(absentToVerify, authItemsMeta, fetchHtml)
            : {}
    if (!absentToVerify.length) {
        // Nothing absent needs a page verdict (or verification is off), so the
        // "can't confirm removals" warning has nothing left to warn about
        await recordAbsentVerifyOutcome(true)
    }
    const results: { data: Record<string, any> }[] = []
    for (const id of ids) {
        const meta = authItemsMeta[id] || {}
        const carried = {
            locked: !!meta.locked,
            ...(meta.created_utc !== undefined && { created_utc: meta.created_utc }),
            // Marks results whose removed/approved status came from the public
            // profile comparison. Quarantined/NSFW/private-sub items are never
            // visible in that view, so their "missing" must not count as removed —
            // the classification loop uses this flag to exempt them.
            _public_view: true,
        }
        const isPost = id.startsWith('t3_')
        // The author's own view is authoritative when it already shows removal.
        const authSaysRemoved = authSaysPostRemoved(id, meta)
        const publicItem = profile.items.get(id)
        if (
            keptOnly.has(id) &&
            (meta.known_removed || meta.confirming) &&
            !authSaysRemoved &&
            (postVerdicts[id] || 'live') === 'live'
        ) {
            // Its removal has been seen, and the read that lists it may be from
            // before that. So may a post's own page that says live, as that's
            // kept for two hours: no news, until a new read says.
            continue
        }
        if (publicItem) {
            if (!isPost) {
                // Present comment → live (removed comments vanish from the feed).
                results.push({ data: { ...publicItem, ...carried } })
            } else if (authSaysRemoved) {
                // In the public feed but the authenticated view already flags it
                // removed (modqueue/spam grace period). is_robot_indexable:false
                // makes isRemovedPost() fire.
                results.push({ data: { ...publicItem, is_robot_indexable: false, ...carried } })
            } else {
                const verdict = postVerdicts[id]
                if (verdict === 'held' || verdict === 'removed') {
                    // The post's own page shows it held/removed even though it
                    // lingers in the feed and the auth view hasn't caught up.
                    results.push({ data: { ...publicItem, is_robot_indexable: false, ...carried } })
                } else if ((meta.known_removed || (meta.confirming && postsOwed.has(id))) && verdict !== 'live') {
                    // Recorded as removed, or with its removal being counted and
                    // a page read owed, still lingering in the feed, and no page
                    // verdict landed this cycle (no tab, challenge, shell, paced,
                    // past the cycle's reads). Omit: feed presence alone must not
                    // flip a recorded removal back to approved or start a count
                    // over on fetch luck — that oscillates. A real re-approval
                    // flips it once a 'live' page verdict arrives.
                    // Owed, not young as in viewer-lookup.ts: this path also reads a mature post once seen held
                } else {
                    // No removal signal from any source → live. (verdict 'live',
                    // 'unknown', or unfetched: the auth view says not-removed and
                    // it's publicly visible, so treat as live and cache the body.)
                    // A post owed a page read that didn't land, young or once seen
                    // held, may still be held or spam-filtered, so the bridge isn't
                    // told it's publicly live.
                    results.push({
                        data: {
                            ...publicItem,
                            is_robot_indexable: true,
                            ...carried,
                            ...(postsOwed.has(id) && { _public_view_unverified: true }),
                        },
                    })
                }
            }
        } else {
            const covered = covers(id)
            const publiclyInvisible = !!publiclyInvisibleReason(meta)
            // The synthetic removed shape passes isRemovedComment (author+body
            // start with '[') and isRemovedPost (is_robot_indexable === false).
            const syntheticRemoved = {
                data: {
                    name: id,
                    author: '[deleted]',
                    body: '[removed]',
                    is_robot_indexable: false,
                    ...carried,
                },
            }
            if (authSaysRemoved) {
                // The auth view already flags it removed — authoritative. For a
                // post nobody logged out can see, only by removed_by_category
                // (publicViewUncheckedReason).
                results.push(syntheticRemoved)
            } else if (covered && publiclyInvisible) {
                // Never publicly visible, so nothing here can judge it; same
                // synthetic shape as before. Monitoring counts it approved, which
                // also refreshes the body cache, except a removal it already
                // recorded, which stays as recorded (readLookupResult).
                results.push(syntheticRemoved)
            } else if (covered) {
                if (absentVerificationDisabled) {
                    // Remote fallback: pre-verification behavior — absence
                    // within coverage counts as removed, unless the
                    // unverified-is-unknown valve says omit. Not for a kind the
                    // owner hides: nothing of it is listed, so absence says nothing.
                    const hiddenKind = isPost ? profile.hidden?.t3 : profile.hidden?.t1
                    if (!absentUnverifiedIsUnknown && !hiddenKind) results.push(syntheticRemoved)
                } else {
                    const verdict = absentVerdicts[id]
                    if (verdict === 'live') {
                        // Renders on its own page → not removed; it's absent from
                        // the feed because its subreddit is hidden from the profile.
                        results.push({ data: { name: id, author: username, is_robot_indexable: true, ...carried } })
                    } else if (verdict === 'removed' || verdict === 'held') {
                        results.push(syntheticRemoved)
                    }
                    // No verdict ('unknown' or over the per-cycle budget) → omit:
                    // feed absence alone is ambiguous, so neither alert nor reset.
                }
            }
        }
    }
    // Counted the way monitoring reads them (readLookupResult): what nobody
    // logged out can see is neither removed nor live, and is named once, in the
    // copied log's header, instead of on every cycle's line
    const unchecked: Record<string, string> = {}
    let removedCount = 0
    for (const { data } of results) {
        const reason = publicViewUncheckedReason(data.name, authItemsMeta[data.name])
        if (reason) {
            unchecked[data.name] = reason
        } else if (isRemovedItem(data as RedditItem)) {
            removedCount++
        }
    }
    await notePublicViewUnchecked(unchecked)
    // Only the page verdicts that aren't 'live' are named. Every item of a
    // profile that hides them is checked on its own page, so the whole map was
    // about 100 ids, 3 KB, on every cycle's line.
    const notLive = Object.fromEntries(Object.entries(absentVerdicts).filter(([, v]) => v !== 'live'))
    const liveCount = Object.keys(absentVerdicts).length - Object.keys(notLive).length
    dlog(
        'feed',
        `[reveddit] www lookup ${username}: ${ids.length} requested, ${results.length} returned ` +
            `(${removedCount} removed, ${Object.keys(unchecked).length} can't be checked logged out, ` +
            `${ids.length - results.length} omitted/uncovered), ` +
            `coverage t1=${profile.coverage.t1} t3=${profile.coverage.t3}, verdicts=${JSON.stringify(postVerdicts)}, ` +
            `absentVerdicts=${JSON.stringify(notLive)}${liveCount ? ` +${liveCount} live` : ''}, ` +
            // routes= names the route that last served each kind of page;
            // "www route for ... is now" lines record any change.
            `routes=${JSON.stringify(fetcher.servedRoutes())}` +
            (profile.paginationStopped ? `, ${profile.paginationStopped}` : '') +
            (olderAge !== undefined ? `, older pages read ${Math.round(olderAge / 60000)} min ago` : ''),
    )
    // Last, since a start-over changes the cookies the page checks above read with
    if (profile.unreadable) {
        await notePublicViewUnreadable()
    }
    // The profile's older pages asked for a login, or nothing did
    if (isLoginWallMessage(profile.paginationStopped)) {
        await notePublicViewLoginWall()
    } else {
        await endPublicViewLoginWall()
    }
    return results
}

// A user's items are compared against the logged-out www.reddit.com profile.
// With a second account connected (viewer.ts), it checks the user's items
// instead, and the logged-out view isn't tried. Followed items have no profile
// to compare, so api/info says (followed-lookup.ts).
export const lookupItemsByID = (ids: string | string[], username = '', authItemsMeta: AuthItemsMeta = {}) => {
    const idsArray = (Array.isArray(ids) ? ids : String(ids).split(',')).filter(x => x)
    if (!idsArray.length) {
        if (username) {
            // None of the user's items left to check: nothing to ask reddit,
            // and a second account's thread reads have nothing left to warn
            // about (recordViewerThreadOutcome). No view checked, so the pass
            // keeps warnings by the usual rule (lookupWarningToKeep).
            viewerCheckedLast.delete(username.toLowerCase())
            return browser.storage.local
                .remove(VIEWER_THREAD_FAILURES_KEY)
                .catch(() => null)
                .then(() => [])
        }
        return Promise.resolve([])
    }
    if (!username) {
        // "Other" (non-profile) subscriptions: no public profile to diff against
        return lookupOtherItemsByID_authed(idsArray)
            .then(result => {
                clearRateLimitBackoff()
                return result
            })
            .catch((authedError: Error) => {
                console.log('authenticated api/info lookup failed:', authedError.message)
                // A 429 on monitoring's own lookup enters the shared backoff
                noteRateLimited(authedError)
                throw authedError
            })
    }
    return getViewer().then(viewer => {
        // Signed in to the browser as the second account itself: its view of
        // its own items is the author's, where removals look live. The
        // logged-out view checks them while it can; when it can't, the popup
        // asks for a different second account (isSignedInViewer). When login
        // detection fell back to the cached username, the items' author says
        // who's signed in.
        const signedInAs = [username, ...Object.values(authItemsMeta).map(meta => meta.author || '')]
        if (viewer && signedInAs.some(name => isSignedInViewer(viewer!.name, name))) {
            dlog('feed', '[reveddit] the second account is the one signed in, so the logged-out view checks its items')
            viewer = null
        }
        viewerCheckedLast.set(username.toLowerCase(), !!viewer)
        return viewer
            ? lookupItemsByID_fromViewer(idsArray, username, authItemsMeta, viewer).then(result => {
                  clearRateLimitBackoff()
                  return result
              })
            : lookupItemsByID_fromPublicProfile(idsArray, username, authItemsMeta).then(result => {
                  clearRateLimitBackoff()
                  return result
              })
    })
}

// Reads a thread page as whoever last checked this account's items: the second
// account, or signed out (collapse-check.ts). One request a page.
export const getThreadFetcher = async (username: string): Promise<FetchHtml> => {
    const viewer = viewerCheckedLast.get(username.toLowerCase()) ? await getViewer() : null
    if (!viewer) {
        return (await getWwwHtmlFetcher({ kind: 'collapse' })).fetchHtml
    }
    return async url => {
        const { html, status } = await fetchHtmlAsViewer(url, viewer, isBlockPageByWords, true)
        if (html === undefined) {
            throw httpFailure(status)
        }
        const verdict = judgePage(html, url)
        if (verdict !== 'served') {
            throw new Error(`www.reddit.com request refused: ${verdict}`)
        }
        return html
    }
}
