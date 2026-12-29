import browser from 'webextension-polyfill'
import { dlogSummary, dlog } from './diaglog'
import {
    appendNotificationLog,
    getNotifyFlags,
    getOptions,
    getPublicLiveKey,
    OWN_ITEMS_CHECK_KEY,
    setWarningBadge,
} from './storage'
import { SECOND_ACCOUNT_NEW, VIEWER_FAILURES_KEY, ViewerAccount, getViewer, isSignedInViewer } from './viewer'
import { isLoginWalled } from './www-fetcher'
import { readLocal, isFresh } from './request-gates'
import { createNotification, PRODUCT_NAME } from './common'
import { fullnameValue } from './parse_html/new'
import { endPublicViewUnreadable } from './public-cookies'

export const www_reddit = 'https://www.reddit.com/'

// Per-item data the public-view lookup needs from the authenticated view.
// - locked/created_utc: the public HTML omits both; without them items would
//   misclassify as unlocked / never-too-old.
// - is_robot_indexable/removed_by_category: the author's own view often reveals a
//   post removal (e.g. modqueue/spam) that the public profile feed still shows
//   during a grace period. is_robot_indexable===false is a reliable POSITIVE
//   removal signal (only its "true" is unreliable, per the 24h grace window), so
//   it's used only to confirm removal, never to override one.
export interface AuthItemMeta {
    locked?: boolean
    created_utc?: number
    is_robot_indexable?: boolean
    removed_by_category?: string | null
    // Reddit's own mark on an item it took down itself (isTakenDown)
    removal_reason?: string | null
    // permalink/link_id: for building a comment's own logged-out page URL when
    // it's absent from the public feed (see verifyFeedAbsentItems).
    permalink?: string
    link_id?: string
    // Publicly-invisible classes: their own pages are gated logged-out, so feed
    // absence can't be verified — and monitoring.ts already exempts them from
    // feed-absence removal (readLookupResult). Used to skip verification.
    quarantine?: boolean
    over_18?: boolean
    subreddit_type?: string
    // Already recorded as removed in extension storage. Removed posts can linger
    // in the public feed well past creation age (verified live: a 3.5-week-old
    // post, removed a day earlier, still listed), so feed presence must never
    // flip a recorded removal back to approved without a page verdict.
    known_removed?: boolean
    // That removal was told by Reddit's own mark on a comment, and the author's
    // own view can't end it in this check (monitoring.ts): a listing of it, as
    // of a live one, says nothing
    known_takedown?: boolean
    // Monitoring is counting this item's removal and can still record it, so a
    // cached 'removed' or 'held' isn't reused: its page is read again, and a
    // read that decides nothing is cached as 'unknown', paced like any other
    confirming?: boolean
    // For a recorded removal, when it was recorded, or a later change to the
    // item such as a lock (its record's o, in seconds). A cached 'live' from
    // before then knows nothing of the removal (page-verify.ts
    // isLiveFromBeforeRemoval). Unknown while removals go untracked.
    removal_recorded_utc?: number
    // When its removal was last told, by this computer or another one that
    // shares the synced lists (page-verify.ts keptVerdict). A post's only by
    // another: this one may have told it, and its end, from the author's view.
    removal_told_utc?: number
    // Who the author's own view says wrote it: whoever the browser is signed
    // in as, even when login detection fell back to the cached username
    author?: string
    // A comment read on the person's own profile page, where nothing shows
    // whether it's NSFW, quarantined or private (own-pages.ts jsonItem): it
    // says nothing of whether an empty profile means a shadowban
    class_unknown?: boolean
    // Such a comment in a community with NSFW threads on the list: signed out,
    // its own page may be Reddit's over-18 gate, so that page saying nothing is
    // no failure, and its absence alone is no removal (review 3's F4)
    nsfw_community?: boolean
    // Such a comment others could see at some check: an outside view listed it,
    // or its own page showed it, as the lookup reading that page counts them
    // (own-pages.ts noteListed). Missing now, it's the removal case: its page
    // saying nothing is a failed read, and it's never gated (review 5's N1).
    // Set by the lookup, not by monitoring.
    was_listed?: boolean
}

export type AuthItemsMeta = Record<string, AuthItemMeta>

// Why nobody logged out can see an item, '' when they can: quarantined, NSFW
// (on a comment, its post or community is marked 18+) or in a private
// community. 'restricted' communities only limit posting; their content is
// publicly viewable.
export const publiclyInvisibleReason = (meta: AuthItemMeta | undefined): string => {
    if (meta?.quarantine) return 'quarantined'
    if (meta?.over_18) return 'NSFW'
    if (meta?.subreddit_type === 'private') return 'private'
    return ''
}

// A comment Reddit took down itself, by its mark in the JSON (removal_reason).
// Its words are Reddit's notice then, but its author's name stays, so nothing
// else tells it from a live one, or from one whose author typed that notice.
// The site's old public code gives the mark to whoever asks, its author too,
// and only for such a takedown (r2/lib/jsontemplates.py, "legal").
export const isTakenDown = (id: string, item: { removal_reason?: string | null } | undefined): boolean =>
    id.startsWith('t1_') && !!item?.removal_reason

// An item whose author's own view says it was removed: a post, or a comment
// Reddit took down. It needs no public view to judge, and monitoring marks such
// a recorded removal (a: 1) so that view can end it. is_robot_indexable ===
// false alone doesn't count here: it hasn't been checked on NSFW posts that
// weren't removed.
export const authMarksRemoved = (id: string, meta: AuthItemMeta | undefined): boolean =>
    isTakenDown(id, meta) || (id.startsWith('t3_') && !!meta?.removed_by_category)

// The author's own view already shows the item removed, which is final
export const authSaysItemRemoved = (id: string, meta: AuthItemMeta | undefined): boolean =>
    authMarksRemoved(id, meta) || (id.startsWith('t3_') && meta?.is_robot_indexable === false)

// Whether a post is young enough that its listing may still hold it back
export const isYoungPost = (meta: AuthItemMeta | undefined): boolean =>
    meta?.created_utc === undefined || Math.floor(Date.now() / 1000) - meta.created_utc <= POST_FEED_GRACE_SECONDS

// Whether a listing was walked far enough to show an item, if it were there
export const isCovered = (id: string, coverage: { t1: number; t3: number }): boolean => {
    const value = fullnameValue(id)
    return Number.isFinite(value) && value >= (id.startsWith('t3_') ? coverage.t3 : coverage.t1)
}

// What a read of a profile's older pages listed, kept for the checks after it:
// when, every item it listed, and how far down each tab it got (requests.ts
// for the logged-out view, viewer-lookup.ts for the second account's pages).
// bands: of a kind read further down in turns (the second account's pages,
// the person's choice), the values of the ids it covered, from where it got
// down to up to where it began, the ids being only its own. moderated: those in
// a community the second account moderates, whose cards don't say that others
// see them (parse_html/profile-cards.ts), and marked: of those, the ones marked
// removed.
export type Bands = { t1?: [number, number]; t3?: [number, number] }
export interface OlderRead {
    t: number
    ids: string[]
    coverage: { t1: number; t3: number }
    bands?: Bands
    moderated?: string[]
    marked?: string[]
}

// Whether a read further down a tab covers an item (OlderRead's bands)
export const inBand = (id: string, bands: Bands | undefined): boolean => {
    const band = bands?.[id.startsWith('t3_') ? 't3' : 't1']
    const value = fullnameValue(id)
    return !!band && Number.isFinite(value) && value >= band[0] && value < band[1]
}

// A profile's listing as a check judges items by it: its items, how far down
// it reaches, the items only an earlier read of the older pages lists, and
// whether an item would be listed, if the view could see it
interface Listed {
    items: Map<string, any>
    coverage: { t1: number; t3: number }
}
export interface ProfileReading<P extends Listed> {
    profile: P
    keptOnly: ReadonlySet<string>
    covers: (id: string) => boolean
}

export const ownReading = <P extends Listed>(profile: P): ProfileReading<P> => ({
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
export const withOlderPages = <P extends Listed>(profile: P, older: OlderRead, author: string): ProfileReading<P> => {
    const items = new Map(profile.items)
    const coverage = { ...profile.coverage }
    const keptOnly = new Set<string>()
    const newest = { t1: 0, t3: 0 }
    // A read further down covers just where it went, from where it began, so
    // an item newer than all it lists is in it if it lies below that start
    const bands: Bands = {}
    for (const kind of ['t1', 't3'] as const) {
        const floor = profile.coverage[kind]
        const kept = older.ids.filter(id => id.startsWith(`${kind}_`))
        const band = older.bands?.[kind]
        if (floor === Infinity || (!kept.length && !band)) continue
        if (band) bands[kind] = band
        else {
            coverage[kind] = Math.min(floor, older.coverage[kind])
            newest[kind] = Math.max(...kept.map(fullnameValue))
        }
        for (const id of kept) {
            if (fullnameValue(id) >= floor) continue
            items.set(id, {
                name: id,
                author,
                ...(older.moderated?.includes(id) && { moderated: true }),
                ...(older.marked?.includes(id) && { marked: true }),
            })
            keptOnly.add(id)
        }
    }
    return {
        profile: { ...profile, items, coverage },
        keptOnly,
        covers: id =>
            isCovered(id, profile.coverage) ||
            inBand(id, bands) ||
            (isCovered(id, coverage) && fullnameValue(id) <= newest[id.startsWith('t3_') ? 't3' : 't1']),
    }
}

// Why the public view can't judge an item, '' when it can
export const publicViewUncheckedReason = (id: string, meta: AuthItemMeta | undefined): string =>
    authMarksRemoved(id, meta) ? '' : publiclyInvisibleReason(meta)

// The lookups' result for an item in others' view: what every result carries
// from its author's own JSON, and the whole of one they can't see
export const publicViewResult = (id: string, meta: AuthItemMeta, takenDown: boolean) => {
    const carried = {
        locked: !!meta.locked,
        ...(meta.created_utc !== undefined && { created_utc: meta.created_utc }),
        // Marks results whose removed/approved status came from the public
        // profile comparison. Quarantined/NSFW/private-sub items are never
        // visible in that view, so their "missing" must not count as removed —
        // the classification loop uses this flag to exempt them.
        _public_view: true,
        // Removed by Reddit's own mark (monitoring.ts markChanges)
        ...(takenDown && { _taken_down: true }),
    }
    // The synthetic removed shape passes isRemovedComment (author+body
    // start with '[') and isRemovedPost (is_robot_indexable === false).
    const syntheticRemoved = {
        data: { name: id, author: '[deleted]', body: '[removed]', is_robot_indexable: false, ...carried },
    }
    return { carried, syntheticRemoved }
}

export const PROFILE_PUBLICLY_EMPTY = 'profile_publicly_empty'

export const WWW_DETECT_FAILURES_KEY = 'www_detect_consecutive_failures'

// Feed presence is not a liveness signal for POSTS: held ("awaiting moderator
// approval") and spam-removed posts linger in the author's public feed for a
// grace period (verified live — same anomaly as is_robot_indexable staying true
// for the author for ~24h). Young feed-present posts are verified against their
// own logged-out page, where the true status shows, through whichever route
// reads pages. Verdicts are cached so each young post costs one page fetch per
// TTL, not per cycle: an unreadable page ('unknown', e.g. the front page served
// in place of the post) is paced like the feed-absent path's, and no cycle
// fetches more than POST_VERIFY_MAX_PER_CYCLE pages.
const POST_FEED_GRACE_SECONDS = 48 * 3600

const ABSENT_VERDICT_LIVE_TTL_MS = 6 * 3600 * 1000

// A young item's 'live' is read again sooner, since that's when removals
// happen: after an eighth of its age, at least 10 minutes, at most the 6 h
// above. A tab the owner hides lists nothing, so every item of it is checked
// this way, and a removal minutes after posting mustn't wait out 6 h.
const ABSENT_VERDICT_LIVE_MIN_TTL_MS = 10 * 60 * 1000

export const absentLiveTtl = (createdUtc: number | undefined, nowMs: number): number =>
    createdUtc === undefined
        ? ABSENT_VERDICT_LIVE_TTL_MS
        : Math.min(
              ABSENT_VERDICT_LIVE_TTL_MS,
              Math.max(ABSENT_VERDICT_LIVE_MIN_TTL_MS, (nowMs - createdUtc * 1000) / 8),
          )

// F4 (issue #14): consecutive cycles where absent-item verification fetched
// pages but resolved nothing — every page unreadable. Without this, that state
// is invisible: removals in profile-hidden subs simply stop being detected.
// Mirrors recordWwwDetectOutcome; any fresh definitive verdict from a page
// fetch resets the streak.
// Cycles that fetch nothing (all verdicts cached) are neutral, but for one
// whose items are all decided or gated, which resets it (page-verify.ts,
// review 4's M3).
export const ABSENT_VERIFY_UNAVAILABLE = 'absent_verify_unavailable'

const ABSENT_VERIFY_FAILURES_KEY = 'absent_verify_consecutive_failures'

// Whether verification has resolved nothing for enough cycles to warn. A
// processed monitoring pass clears error_status, and must keep this warning:
// only a cycle that resolves a verdict clears it (recordAbsentVerifyOutcome).
const isAbsentVerifyUnavailable = () => isStreakLong(ABSENT_VERIFY_FAILURES_KEY)

// silent: some item's page has said nothing that often by itself, whatever the
// others' did (page-verify.ts isSilent), so the warning comes at once.
export const recordAbsentVerifyOutcome = (ok: boolean, silent = false) =>
    recordStreak(
        ABSENT_VERIFY_FAILURES_KEY,
        ok,
        n => dlogSummary('verify', `[reveddit] absent verification resolved nothing — consecutive cycles: ${n}`),
        async () => setWarningBadge(await absentVerifyWarning()),
        false,
        silent ? STREAK_WARN_AT : 1,
    )

// When the pages it checks (the comment partial, then the page) ask for a
// login, the warning says so: a second account helps then, not a tab
const absentVerifyWarning = async () =>
    (await isLoginWalled(['partial', 'page'])) ? LOGIN_REQUIRED : ABSENT_VERIFY_UNAVAILABLE

// Streaks of failures kept in storage. One failure is noise; a warning comes
// after STREAK_WARN_AT in a row.
export const STREAK_WARN_AT = 5

export const isStreakLong = async (key: string): Promise<boolean> => {
    return Number(await readLocal(key, 0)) >= STREAK_WARN_AT
}

// ok ends the streak. Else it grows by one, say logs it, and at STREAK_WARN_AT
// warn raises the warning. listRead: a failure of this kind comes once the
// person's list was read, so Reddit answers, and where the failed checks'
// warning (CHECKS_FAILING) is still up, warn takes its place at the first one.
// atLeast: how long a failure makes the streak, where it says more than one.
// A storage failure anywhere in this stops it there, unreported.
export const recordStreak = async (
    key: string,
    ok: boolean,
    say?: (failures: number) => void,
    warn?: () => void | Promise<void>,
    listRead = false,
    atLeast = 1,
) => {
    try {
        if (ok) {
            await browser.storage.local.remove(key)
            return
        }
        const stored = (await browser.storage.local.get({ [key]: 0 })) as any
        const failures = Math.max(Number(stored[key] || 0) + 1, atLeast)
        await browser.storage.local.set({ [key]: failures })
        say?.(failures)
        if (failures >= STREAK_WARN_AT || (listRead && (await readLocal('error_status', '')) === CHECKS_FAILING)) {
            await warn?.()
        }
    } catch {
        /* ignored */
    }
}

// Cycles in a row that checked none of the user's items, for any reason. A
// refusal, a rate limit or a block says so in its own words. This is for the
// rest, such as an outage, so a check that read nothing can't pass for a clean one.
export const CHECKS_FAILING = 'checks_failing'

const CHECK_FAILURES_KEY = 'check_consecutive_failures'

export const recordCheckOutcome = (checked: boolean) =>
    recordStreak(
        CHECK_FAILURES_KEY,
        checked,
        n => dlog('cycle', `[reveddit] nothing checked this cycle — consecutive failures: ${n}`),
        async () => {
            const { error_status } = (await browser.storage.local.get({ error_status: '' })) as any
            if (!error_status || PARTIAL_WARNINGS.has(error_status) || PUBLIC_VIEW_WARNINGS.has(error_status)) {
                setWarningBadge(CHECKS_FAILING)
            }
        },
    )

// OWN_ITEMS_CHECK_KEY is when a check last read the user's items, and since
// when the checks after it have read none. Not the streak above: a lookup
// that fails after the listing came back isn't counted there.

// A check of the user's items ended, having read them or not. Rewritten on
// each read; on a failure, only at the first of a run, or for another user.
export const noteItemsCheck = async (user: string, read: boolean) => {
    try {
        const name = user.toLowerCase()
        if (read) {
            await browser.storage.local.set({ [OWN_ITEMS_CHECK_KEY]: { user: name, ok: Date.now() } })
            return
        }
        const stored: any = await readLocal(OWN_ITEMS_CHECK_KEY, null)
        const same = stored?.user === name
        if (!same || !stored.failing) {
            await browser.storage.local.set({
                [OWN_ITEMS_CHECK_KEY]: { user: name, ...(same && stored.ok && { ok: stored.ok }), failing: Date.now() },
            })
        }
    } catch {
        /* ignored */
    }
}

export const getItemsCheckStatus = async (): Promise<{ itemsCheckedAt: number; itemsFailingSince: number }> => {
    const stored: any = await readLocal(OWN_ITEMS_CHECK_KEY, null)
    return { itemsCheckedAt: Number(stored?.ok) || 0, itemsFailingSince: Number(stored?.failing) || 0 }
}

// Track consecutive failures of the www public-view path. One failure is noise
// (deploys, blips); persistent failure means the detection path is broken and
// the user should know — without it they'd assume monitoring still works. The
// line carries the reason: issue #27's log showed thousands of failures and
// nothing about why. When reddit asks for a login, the warning says so
// instead, since opening a tab doesn't help with that.
export const LOGIN_REQUIRED = 'login_required'

// The warning when the failure was a page reddit sent that couldn't be read,
// not a refusal or no answer: the same advice in other words (2026-11-17)
export const PUBLIC_VIEW_UNREADABLE = 'public_view_unreadable'

// The failed lookups in a row that had a www.reddit.com tab open. The popup
// gives a tab a few of them to clear the public view's warning before it puts
// the second account first. A lookup with no tab starts the count again.
export const WWW_TAB_FAILURES_KEY = 'www_detect_tab_failures'

export const recordWwwDetectOutcome = async (
    ok: boolean,
    { reason = '', loginWall = false, withTab = false, unreadable = false } = {},
) => {
    // First, since the streak below raises the warning: the popup never shows it with an old count
    await recordStreak(WWW_TAB_FAILURES_KEY, ok || !withTab)
    // A lookup that read one tab while the other came back unreadable stands,
    // but the unreadable pages go on (public-cookies.ts)
    if (ok && !unreadable) {
        await endPublicViewUnreadable()
    }
    await recordStreak(
        WWW_DETECT_FAILURES_KEY,
        ok,
        n =>
            dlog(
                'feed',
                `[reveddit] www public-view lookup failed — consecutive failures: ${n}` +
                    (reason ? ` (${reason})` : ''),
            ),
        // The latest failure picks the words: both offer a tab, then a second account
        () =>
            setWarningBadge(
                loginWall ? LOGIN_REQUIRED : unreadable ? PUBLIC_VIEW_UNREADABLE : 'public_view_unavailable',
            ),
        // The login page's warning asks for a second account, and the next
        // check's new cookies may get past it, so it keeps its five
        !loginWall,
    )
}

// The logged-in user's profile is publicly empty or missing (the shadowban
// signature), as the last lookup found it. The bridge reads it so reveddit.com
// shows that user's own profile as logged-out visitors see it, not as their
// login does.
export const PUBLIC_PROFILE_UNAVAILABLE_KEY = 'public_profile_unavailable'

const PUBLIC_PROFILE_UNAVAILABLE_MAX_AGE_MS = 24 * 3600 * 1000

// An account whose profile is a 404 to others, stored under its name in lower
// case. Kept until a check loads it again, over checks that failed or of another
// account, so since is when it was first noticed. One that loads and lists
// nothing isn't hidden: moderators may have removed all that was on it.
interface UnavailableProfile {
    // The last check that found it so
    t: number
    // The first one. 0.0.6.5 and earlier kept t alone.
    since?: number
    // Because Reddit suspended the account, as the last check found
    suspended?: true
    // When Reddit was last asked whether it did
    asked?: number
    // And didn't say, so that may be why
    unsure?: true
    // Its one notification was sent
    told?: true
}

// 0.0.6.6 and earlier kept one account's, with its name in it
const hiddenAccounts = (stored: any): Map<string, UnavailableProfile> =>
    new Map(typeof stored?.user === 'string' ? [[stored.user.toLowerCase(), stored]] : Object.entries(stored || {}))
// An account's, out of what's stored
export const hiddenAccountOf = (stored: unknown, username: string): UnavailableProfile | undefined =>
    hiddenAccounts(stored).get(username.toLowerCase())

const readUnavailableProfile = async (username: string): Promise<UnavailableProfile | undefined> =>
    hiddenAccountOf(await readLocal(PUBLIC_PROFILE_UNAVAILABLE_KEY, null), username)

// A check loaded the account's profile as others see it
export const notePublicProfileAvailable = async (username: string) => {
    try {
        const accounts = hiddenAccounts(await readLocal(PUBLIC_PROFILE_UNAVAILABLE_KEY, null))
        // Saved only when it was there: this runs on every good lookup
        if (!accounts.delete(username.toLowerCase())) return
        if (accounts.size) {
            await browser.storage.local.set({ [PUBLIC_PROFILE_UNAVAILABLE_KEY]: Object.fromEntries(accounts) })
        } else {
            await browser.storage.local.remove(PUBLIC_PROFILE_UNAVAILABLE_KEY)
        }
    } catch {
        /* ignored */
    }
}

// One notification for a shadowban, once a second check finds it too, this long
// after the first: checks can run every minute, and one bad answer of Reddit's
// can last for two of them (the owner, 12-25). Its ID ends in the account's
// name, for the click on it: another account may be signed in by then.
export const HIDDEN_ACCOUNT_NOTICE = 'reveddit:hidden_account:'
const HIDDEN_ACCOUNT_TELL_MS = 10 * 60 * 1000

// How a check asked Reddit who's signed in, whose answer alone tells of a suspension:
// answered or not, left out for once to read a thread (collapse-check.ts), or never, as on
// the person's profile pages (own-pages.ts)
export type LoginCheck = 'answered' | 'unanswered' | 'skipped' | 'never'

// What a check that finds the profile missing knows of a suspension (reddit-auth.ts
// readSuspension): asked, whether Reddit was asked for it, and unsure, that it didn't say
export interface SuspensionReading {
    suspended: boolean
    asked: boolean
    unsure?: boolean
}

// Whether a check that never asks is to ask now: when it's the first to find the profile
// missing, again before it tells of a likely shadowban, as Reddit may be a check late in
// saying so, and once a day after that
export const isSuspensionAskDue = async (username: string): Promise<boolean> => {
    const [hidden, suspension] = await Promise.all([readUnavailableProfile(username), suspensionOf(username)])
    const now = Date.now()
    if (isFresh(Number(suspension?.t), SUSPENSION_MAX_AGE_MS, now)) return false
    const asked = Number(hidden?.asked)
    if (!hidden || !isFresh(asked, SUSPENSION_MAX_AGE_MS, now)) return true
    const tellsAt = Number(hidden.since) + HIDDEN_ACCOUNT_TELL_MS
    return asked < tellsAt && now >= tellsAt
}

// Only a check that asked tells of a likely shadowban
const notePublicProfileUnavailable = async (username: string, { suspended, asked, unsure }: SuspensionReading) => {
    try {
        const now = Date.now()
        const accounts = hiddenAccounts(await readLocal(PUBLIC_PROFILE_UNAVAILABLE_KEY, null))
        const before = accounts.get(username.toLowerCase())
        // One ahead of now, by a clock since put right, is counted from now. So is
        // one that began as a suspension: a check as it ends may still get no
        // profile, which is no shadowban yet. Unless one was told of before it.
        const isNew = !!before?.suspended && !suspended && !before.told
        const since = isNew ? now : Math.min(before?.since || before?.t || now, now)
        // Reddit tells people of a suspension itself
        const tell =
            !suspended &&
            asked &&
            !before?.told &&
            now - since >= HIDDEN_ACCOUNT_TELL_MS &&
            (await getOptions(options => getNotifyFlags(options).removal))
        accounts.set(username.toLowerCase(), {
            t: now,
            since,
            ...(suspended && { suspended: true }),
            ...((asked || before?.asked) && { asked: asked ? now : before!.asked }),
            ...(!suspended && (asked ? unsure : before?.unsure) && { unsure: true }),
            ...((tell || before?.told) && { told: true }),
        })
        // Saved first: one that can't be saved would be told again at every check
        await browser.storage.local.set({ [PUBLIC_PROFILE_UNAVAILABLE_KEY]: Object.fromEntries(accounts) })
        if (tell) {
            const notice = {
                title: PRODUCT_NAME,
                message:
                    'Only you can see your Reddit account. ' +
                    (unsure
                        ? 'Unless Reddit told you it’s suspended, it may be shadowbanned.'
                        : 'It may be shadowbanned.'),
            }
            void createNotification({ notificationId: `${HIDDEN_ACCOUNT_NOTICE}${username}`, ...notice })
            await appendNotificationLog({ ts: now, id: username, ...notice, source: 'hidden_account' })
        }
    } catch {
        /* ignored */
    }
}

// Whether the profile is a 404 for others, as the bridge then answers too
export const isPublicProfileUnavailable = async (username: string): Promise<boolean> => {
    const stored = await readUnavailableProfile(username)
    return !!stored && isFresh(Number(stored.t), PUBLIC_PROFILE_UNAVAILABLE_MAX_AGE_MS, Date.now())
}

// While others can't see the account: when that was first found, and whether it's
// because Reddit suspended it, or may be, as Reddit didn't say (unsure)
export const getHiddenAccount = async (
    username: string,
): Promise<{ hiddenSince: number; suspended?: true; unsure?: true } | undefined> => {
    const stored = await readUnavailableProfile(username)
    return stored && isFresh(Number(stored.t), PUBLIC_PROFILE_UNAVAILABLE_MAX_AGE_MS, Date.now())
        ? {
              hiddenSince: Number(stored.since) || Number(stored.t),
              ...(stored.suspended && { suspended: true }),
              ...(stored.unsure && { unsure: true }),
          }
        : undefined
}

// Reddit says the account is suspended, in the answer that names who's signed in
// (reddit-auth.ts). Its end, where Reddit gives one, isn't gone by: this computer's
// clock could be wrong, and the next such answer says when it's over.
const SUSPENSION_KEY = 'account_suspension'
// How long it counts once no login check says so any more, as while the person's
// list comes from their profile pages, and how often it's kept afresh meanwhile
const SUSPENSION_MAX_AGE_MS = 24 * 3600 * 1000
const SUSPENSION_REFRESH_MS = 3600 * 1000

// By the account's name in lower case, as another may be signed in between two of
// its checks. 0.0.6.8 kept one account's, with its name in it.
interface Suspension {
    // When Reddit last said so
    t: number
    // The second account that got its profile since, by its token
    seenBy?: string
}
const readSuspensions = async (): Promise<Map<string, Suspension>> => {
    const stored = await readLocal<any>(SUSPENSION_KEY, null)
    if (typeof stored?.user !== 'string') return new Map(Object.entries(stored || {}))
    const { user, ...suspension } = stored
    return new Map([[user, suspension]])
}
const suspensionOf = async (username: string) => (await readSuspensions()).get(username.toLowerCase())

// What the login check just heard of the account signed in
export const noteSuspension = async (user: string, suspended = false) => {
    try {
        const name = user.toLowerCase()
        const suspensions = await readSuspensions()
        const before = suspensions.get(name)
        if (suspended && before && isFresh(Number(before.t), SUSPENSION_REFRESH_MS, Date.now())) return
        if (suspended === !before) {
            dlog('auth', `[reveddit] Reddit says the account is ${suspended ? 'suspended' : 'no longer suspended'}`)
        }
        if (suspended) suspensions.set(name, { ...before, t: Date.now() })
        else if (!suspensions.delete(name)) return
        if (suspensions.size) await browser.storage.local.set({ [SUSPENSION_KEY]: Object.fromEntries(suspensions) })
        else await browser.storage.local.remove(SUSPENSION_KEY)
    } catch {
        /* ignored */
    }
}

// Whether a second account, by its token, got the profile when it last heard anything
// of it, while Reddit says so. Then what keeps it out later is no suspension.
export const noteSeenSuspended = async (username: string, token: string, seen: boolean) => {
    const suspensions = await readSuspensions()
    const stored = suspensions.get(username.toLowerCase())
    if (!stored || (stored.seenBy === token) === seen) return
    suspensions.set(username.toLowerCase(), { t: stored.t, ...(seen && { seenBy: token }) })
    await browser.storage.local.set({ [SUSPENSION_KEY]: Object.fromEntries(suspensions) }).catch(() => null)
}
export const isSeenSuspended = async (username: string, token: string): Promise<boolean> =>
    (await suspensionOf(username))?.seenBy === token

// Whether that explains a profile that's missing for others. It explains nothing
// else: Reddit says the same, with no end, of an account whose owner is only asked to
// verify it. Others still see that one signed out, though its listings are a 403 to
// another account (the canary's runs of 2026-11-13 and 2026-12-05). So an account
// others can't read just now is no suspended one, and its checks go on. The login
// check that hears it's over takes the word away. Until one does, an account already
// found suspended stays so, however long none has asked.
export const isSuspended = async (username: string): Promise<boolean> => {
    const stored = await suspensionOf(username)
    if (!stored) return false
    return (
        isFresh(Number(stored.t), SUSPENSION_MAX_AGE_MS, Date.now()) ||
        !!(await readUnavailableProfile(username))?.suspended
    )
}

// The shadowban signature, as one warning instead of N removal alerts. Thrown
// (not returned) so monitoring skips this cycle without clearing the warning.
// missing: the profile is a 404 logged out, which the bridge then answers for
// it too, and which the person is told of as an account only they can see. An
// empty profile still exists, so the bridge keeps serving it, and the popup says
// no more than that (popup-notices.tsx). reading: whether it's missing because
// Reddit suspended the account, which the popup says instead.
export const reportPublicProfileShadowban = async (
    username: string,
    what: string,
    missing: boolean,
    reading: SuspensionReading = { suspended: false, asked: true },
): Promise<never> => {
    const why = reading.suspended ? 'Reddit suspended the account' : 'possible shadowban'
    dlog('feed', `[reveddit] public profile for ${username} is ${what} - ${why}`)
    if (missing) await notePublicProfileUnavailable(username, reading)
    // Missing or empty, none of the user's items shows logged out: the bridge
    // must not keep presenting the last pass's as seen publicly
    try {
        await browser.storage.local.remove(getPublicLiveKey(username))
    } catch {
        /* ignored */
    }
    // Not for an account signed out of since the check began (background.ts noteNewAccount)
    const signedIn = String(await readLocal('last_logged_in_user', username))
    if (signedIn.toLowerCase() === username.toLowerCase()) setWarningBadge(PROFILE_PUBLICLY_EMPTY)
    throw new Error(PROFILE_PUBLICLY_EMPTY)
}

// A missing profile reads as a shadowban only while reddit serves a profile
// known to exist: a 404 for every profile (a route or markup change, an
// outage) would otherwise put every user behind the banner. A good answer is
// remembered for 6 hours, a bad one for half an hour, so a reddit-wide 404
// doesn't fetch the control's two tabs on every cycle.
export const PROFILE_CONTROL_USER = 'reddit'

// Consecutive lookups that left the items past the profile's first pages
// unread: reddit refused an older page, or its count left no room for them
// (read-pace.ts), and no earlier read of them still served. Those items are
// omitted as unknown, so their removals go unseen; a streak gets its own
// warning, kept at the end of a pass like absent_verify_unavailable.
const PROFILE_PAGINATION_UNAVAILABLE = 'profile_pagination_unavailable'

const PAGINATION_SHORTFALL_KEY = 'profile_pagination_consecutive_shortfalls'

export const isProfilePaginationShort = () => isStreakLong(PAGINATION_SHORTFALL_KEY)

export const recordPaginationOutcome = (unread: boolean) =>
    recordStreak(
        PAGINATION_SHORTFALL_KEY,
        !unread,
        n => dlogSummary('feed', `[reveddit] the profile's older pages went unread — consecutive lookups: ${n}`),
        async () => setWarningBadge(await paginationWarning()),
    )

// When the profile's older pages ask for a login, the warning says so
const paginationWarning = async () =>
    (await isLoginWalled(['profile-partial'])) ? LOGIN_REQUIRED : PROFILE_PAGINATION_UNAVAILABLE

// Consecutive lookups that read one profile tab while the other came back
// unreadable (getPublicProfileItems' unreadableKind): that kind's items go
// unchecked and the other's are checked. Each tab's streak has its own
// warning, kept at the end of a pass like pagination's. The line keeps the
// words "www public-view lookup failed … consecutive failures: N (reason)",
// which the extension canary looks for.
const TAB_UNREADABLE = {
    t1: { key: 'comments_tab_unreadable_consecutive', warning: 'profile_comments_unreadable', tab: 'comments' },
    t3: { key: 'posts_tab_unreadable_consecutive', warning: 'profile_posts_unreadable', tab: 'posts' },
} as const

// After a lookup that read the profile: kind is the tab that couldn't be read, if one
export const recordUnreadableTabOutcome = async (kind: 't1' | 't3' | undefined, reason = '') => {
    for (const k of ['t1', 't3'] as const) {
        const { key, warning, tab } = TAB_UNREADABLE[k]
        await recordStreak(
            key,
            kind !== k,
            n =>
                dlog(
                    'feed',
                    `[reveddit] www public-view lookup failed for the ${tab} tab, the other one was checked; ` +
                        `consecutive failures: ${n}` +
                        (reason ? ` (${reason})` : ''),
                ),
            () => setWarningBadge(warning),
        )
    }
}

const unreadableTabWarning = async (): Promise<string | null> => {
    for (const k of ['t3', 't1'] as const) {
        if (await isStreakLong(TAB_UNREADABLE[k].key)) {
            return TAB_UNREADABLE[k].warning
        }
    }
    return null
}

// The person's own profile tabs, read with their login while Reddit refuses
// their list as JSON (own-pages.ts): reads of one tab in a row that failed.
// The other kind goes on being checked, and so do this kind's items already
// on the list, but its new ones aren't picked up, which its warning says once
// it keeps failing (the owner, 12-19). Kept at the end of a pass like the
// unreadable tabs' warnings. The saved log gets a line as the failures start,
// as the warning comes, and as the tab is read again.
const OWN_TAB_FAILING = {
    comments: { key: 'own_comments_tab_failures', warning: 'own_comments_tab_failing' },
    submitted: { key: 'own_posts_tab_failures', warning: 'own_posts_tab_failing' },
} as const

// The two warnings, for the screens: under either, new ones of a kind aren't picked up
export const OWN_TAB_WARNINGS = new Set<string>(Object.values(OWN_TAB_FAILING).map(tab => tab.warning))

// failed and over: what the log says of failures in a row, and of their end.
// atLeast: as recordStreak takes it
const recordOwnPageOutcome = async (
    { key, warning }: { key: string; warning: string },
    ok: boolean,
    failed: (n: number) => string,
    over: (n: number) => string,
    atLeast = 1,
) => {
    const before = ok ? Number(await readLocal(key, 0)) : 0
    await recordStreak(
        key,
        ok,
        n => void ((n === 1 || n === STREAK_WARN_AT) && dlog('feed', `[reveddit] own pages: ${failed(n)}`)),
        // Not over one that's up: the check's end puts up the one that comes first
        async () => {
            if (!(await readLocal('error_status', ''))) setWarningBadge(warning)
        },
        false,
        atLeast,
    )
    if (before) dlog('feed', `[reveddit] own pages: ${over(before)}`)
}

export const recordOwnTabOutcome = (tab: 'comments' | 'submitted', ok: boolean, why = '') =>
    recordOwnPageOutcome(
        OWN_TAB_FAILING[tab],
        ok,
        n => `the ${tab} tab failed (${why}); failed reads of it in a row: ${n}`,
        n => `the ${tab} tab read again after ${n} failed reads in a row`,
    )

// Whether a tab's warning is up, its reads having failed STREAK_WARN_AT times
// in a row or more: it's asked again at the 5-minute pace from then on
// (own-pages.ts, the owner, 12-19)
export const ownTabWarned = (tab: 'comments' | 'submitted'): Promise<boolean> => isStreakLong(OWN_TAB_FAILING[tab].key)

// The own pages of their single posts and comments, read the same way. One past
// its tab's first page that others no longer see is told as removed only once
// its own page shows it's still there (own-pages.ts confirm), so while Reddit
// refuses those pages, its removal waits. The checks in a row that asked for
// some and got none, ended by the first that gets one, or once no item waits for
// its own, so the warning is up only while a removal does (the owner, 12-28).
// silent: one item's own has failed that often by itself, whatever the others'
// did, so the warning comes at once.
const OWN_ITEM_PAGES_FAILING = { key: 'own_item_page_failures', warning: 'own_item_pages_failing' }

export const recordOwnItemPagesOutcome = (ok: boolean, why = '', silent = false) =>
    recordOwnPageOutcome(
        OWN_ITEM_PAGES_FAILING,
        ok,
        n => `the own pages of items others no longer see failed (${why}); checks in a row that got none: ${n}`,
        n => `an item's own page came, or none is waited for any more, after ${n} checks in a row that got none`,
        silent ? STREAK_WARN_AT : 1,
    )

// Back on the JSON, what these counted says nothing
export const endOwnTabStreaks = () =>
    browser.storage.local
        .remove([...Object.values(OWN_TAB_FAILING), OWN_ITEM_PAGES_FAILING].map(({ key }) => key))
        .catch(() => {})

const ownPagesWarning = async (): Promise<string | null> => {
    for (const { key, warning } of [OWN_TAB_FAILING.comments, OWN_TAB_FAILING.submitted, OWN_ITEM_PAGES_FAILING]) {
        if (await isStreakLong(key)) return warning
    }
    return null
}

// The items the last lookup couldn't judge because nobody logged out can see
// them (publicViewUncheckedReason), for the copied log's header. Written when
// the set changes, else every half hour, so the header's time says how
// current it is.
export const PUBLIC_VIEW_UNCHECKED_KEY = 'public_view_unchecked'

const PUBLIC_VIEW_UNCHECKED_REFRESH_MS = 30 * 60 * 1000

export const notePublicViewUnchecked = async (unchecked: Record<string, string>) => {
    try {
        const stored = ((await browser.storage.local.get({ [PUBLIC_VIEW_UNCHECKED_KEY]: null })) as any)[
            PUBLIC_VIEW_UNCHECKED_KEY
        ]
        const storedIds: Record<string, string> = stored?.ids || {}
        const same =
            Object.keys(storedIds).length === Object.keys(unchecked).length &&
            Object.entries(unchecked).every(([id, reason]) => storedIds[id] === reason)
        if (stored && same && isFresh(Number(stored.t), PUBLIC_VIEW_UNCHECKED_REFRESH_MS, Date.now())) {
            return
        }
        await browser.storage.local.set({ [PUBLIC_VIEW_UNCHECKED_KEY]: { ids: unchecked, t: Date.now() } })
    } catch {
        /* ignored */
    }
}

// The copied log's header line for them. It names ids only in a copy that
// includes the username: anyone can look an id up, and the list says which of
// the reporter's items are NSFW or in a private community. The default copy
// counts them by reason.
export const formatPublicViewUnchecked = (stored: any, includeIds = false): string => {
    const label = "can't be checked logged out"
    if (!stored?.ids || typeof stored.ids !== 'object') {
        return `${label}: no lookup recorded`
    }
    const entries = Object.entries(stored.ids as Record<string, string>)
    let list = 'none'
    if (entries.length && includeIds) {
        list = entries.map(([id, reason]) => `${id} (${reason})`).join(', ')
    } else if (entries.length) {
        const counts: Record<string, number> = {}
        for (const [, reason] of entries) {
            counts[reason] = (counts[reason] || 0) + 1
        }
        list = Object.entries(counts)
            .map(([reason, n]) => `${n} ${reason}`)
            .join(', ')
    }
    return `${label}: ${list}; as of ${new Date(Number(stored.t) || 0).toISOString()}`
}

export const getPublicViewUncheckedLine = async (includeIds = false): Promise<string> => {
    try {
        return formatPublicViewUnchecked(await readLocal(PUBLIC_VIEW_UNCHECKED_KEY, null), includeIds)
    } catch {
        return formatPublicViewUnchecked(null)
    }
}

export const threadItemUrl = (id: string, postId: string): string => {
    const post = postId.replace(/^t3_/, '')
    return id.startsWith('t3_')
        ? `${www_reddit}comments/${post}.json?limit=1&raw_json=1`
        : `${www_reddit}comments/${post}/_/${id.slice(3)}.json?limit=1&depth=1&raw_json=1`
}

export const threadItemOf = (json: any, id: string): any => {
    const data = id.startsWith('t3_') ? json?.[0]?.data?.children?.[0]?.data : json?.[1]?.data?.children?.[0]?.data
    return data?.name === id ? data : undefined
}

export const VIEWER_SIGNED_OUT = 'viewer_signed_out'

export const VIEWER_UNAVAILABLE = 'viewer_unavailable'

// It reads the person's profile, but the threads of what's missing there say
// nothing to it: as ABSENT_VERIFY_UNAVAILABLE, for the second account
export const VIEWER_VERIFY_UNAVAILABLE = 'viewer_verify_unavailable'

// Consecutive failed lookups through the second account, warned about after a
// streak like the public view's (recordWwwDetectOutcome)
export const recordViewerOutcome = (ok: boolean, reason = '') =>
    recordStreak(
        VIEWER_FAILURES_KEY,
        ok,
        n => dlog('feed', `[reveddit] second-account lookup failed — consecutive failures: ${n} (${reason})`),
        () => setWarningBadge(VIEWER_UNAVAILABLE),
        true,
    )

// While the second account rests after Reddit refused its JSON, the logged-out
// view checks in its place (requests.ts lookupItemsByID). The second account's
// warning, once its lookups' or its thread reads' failures say so, stays up in
// place of any the logged-out view raises meanwhile, as it did when resting
// checks read nothing.
const viewerWarningDue = async (viewer: ViewerAccount): Promise<string | null> => {
    if (await isStreakLong(VIEWER_FAILURES_KEY)) return VIEWER_UNAVAILABLE
    return (await viewerThreadFailures(viewer)) >= STREAK_WARN_AT ? VIEWER_VERIFY_UNAVAILABLE : null
}

export const keepViewerWarning = async (viewer: ViewerAccount) => {
    const warning = await viewerWarningDue(viewer)
    if (warning) setWarningBadge(warning)
}

// Consecutive cycles whose thread reads as the second account all came back
// without a verdict (block pages, unreadable answers), warned about like the
// logged-out view's page checks (recordAbsentVerifyOutcome): a removed comment
// drops out of the listings, so it goes unseen without its thread read. A
// fresh verdict ends the streak, and so does nothing being left without one;
// a cycle that reads no thread while items wait leaves it as it is. silent: as
// there, one item's thread has said nothing that often by itself. Kept per
// connected account (its token), so another starts afresh.
export const VIEWER_THREAD_FAILURES_KEY = 'viewer_thread_consecutive_failures'

const viewerThreadFailures = async (viewer: ViewerAccount): Promise<number> => {
    const stored: any = await readLocal(VIEWER_THREAD_FAILURES_KEY, null)
    return stored?.token === viewer.token ? Number(stored.failures) || 0 : 0
}

export const recordViewerThreadOutcome = async (
    viewer: ViewerAccount,
    read: number,
    resolved: number,
    pending: number,
    silent = false,
) => {
    if (!read && pending) {
        return
    }
    try {
        const before = await viewerThreadFailures(viewer)
        if ((resolved && !silent) || !pending) {
            if (before) {
                await browser.storage.local.remove(VIEWER_THREAD_FAILURES_KEY)
            }
            return
        }
        const failures = Math.max(before + 1, silent ? STREAK_WARN_AT : 1)
        await browser.storage.local.set({ [VIEWER_THREAD_FAILURES_KEY]: { token: viewer.token, failures } })
        dlogSummary(
            'verify',
            `[reveddit] second-account thread reads resolved nothing — consecutive cycles: ${failures}`,
        )
        if (failures >= STREAK_WARN_AT) {
            setWarningBadge(VIEWER_VERIFY_UNAVAILABLE)
        }
    } catch {
        /* ignored */
    }
}

// Lookups in a row through the second account's profile pages (viewer-
// lookup.ts readPageListings) that left the items past its first pages
// unread: Reddit refused its older pages, and no read of them in the last 10
// minutes served; with the person's choice to read further down in turns,
// also while the last turn further down was refused. As the logged-out
// view's pagination warning (decision 2, the owner, 12-19), with connecting
// it again as the advice. Its lookups on its JSON end it. Kept per connected
// account (its token), so another starts afresh. The saved log gets a line as
// the warning comes, once: its older pages' own lines say as their refusals
// start and as they're read again (viewer-lookup.ts).
export const VIEWER_PAGINATION_UNAVAILABLE = 'viewer_pagination_unavailable'
export const VIEWER_PAGINATION_KEY = 'viewer_pagination_consecutive_shortfalls'

const viewerPaginationShortfalls = async (viewer: ViewerAccount): Promise<number> => {
    const stored: any = await readLocal(VIEWER_PAGINATION_KEY, null)
    return stored?.token === viewer.token ? Number(stored.failures) || 0 : 0
}

export const recordViewerPaginationOutcome = async (viewer: ViewerAccount, unread: boolean) => {
    try {
        const before = await viewerPaginationShortfalls(viewer)
        if (!unread) {
            if (before) await browser.storage.local.remove(VIEWER_PAGINATION_KEY)
            return
        }
        const failures = before + 1
        await browser.storage.local.set({ [VIEWER_PAGINATION_KEY]: { token: viewer.token, failures } })
        if (failures === STREAK_WARN_AT) {
            dlogSummary(
                'feed',
                `[reveddit] second account: the profile's older pages went unread in ${failures} lookups in a row; its warning is up`,
            )
        }
        if (failures >= STREAK_WARN_AT) {
            setWarningBadge(VIEWER_PAGINATION_UNAVAILABLE)
        }
    } catch {
        /* ignored */
    }
}

// Which view last checked each user's items (lookupItemsByID),
// so the pass's end keeps that view's warnings (lookupWarningToKeep)
export const viewerCheckedLast = new Map<string, boolean>()

// The users whose items the logged-out view last checked in place of a
// resting second account (keepViewerWarning)
export const viewerRestingFor = new Set<string>()

// Warnings about part of the check. A cycle that read nothing takes over from
// them (recordCheckOutcome), and the next pass puts back the one still true.
const PARTIAL_WARNINGS = new Set<string>([
    SECOND_ACCOUNT_NEW,
    VIEWER_UNAVAILABLE,
    VIEWER_VERIFY_UNAVAILABLE,
    VIEWER_PAGINATION_UNAVAILABLE,
    ABSENT_VERIFY_UNAVAILABLE,
    PROFILE_PAGINATION_UNAVAILABLE,
    TAB_UNREADABLE.t1.warning,
    TAB_UNREADABLE.t3.warning,
    ...OWN_TAB_WARNINGS,
    OWN_ITEM_PAGES_FAILING.warning,
])

// The public view's own, which stop the checks. A cycle that read nothing at all,
// the person's list neither, says more, so it takes over from them too: their
// advice doesn't help while Reddit or the connection is down. Not partial ones,
// as haveChecksStopped tells those apart.
const PUBLIC_VIEW_WARNINGS = new Set<string>(['public_view_unavailable', PUBLIC_VIEW_UNREADABLE])

// Warnings that don't say whether the checks go on, and are up either way: one
// request was blocked while another answered, or Reddit asks for a login only
// before older or single pages
const UP_EITHER_WAY = new Set<string>(['reddit_blocked', LOGIN_REQUIRED])

// Whether the checks of the person's posts and comments have stopped, for the
// screens that say how they go on: the options page's chips and the popup's
// quiet lines (round 7's M6). Only under a warning, and by its own words
// (popup-notices.tsx): any that isn't about part of the check says so, one
// not known here too. The last check, as stored under OWN_ITEMS_CHECK_KEY,
// goes before the words where it read nothing at all, as while the second
// account's reads fail, and where a warning is up either way.
export const haveChecksStopped = (warning: string, itemsCheck: any): boolean => {
    if (!warning) return false
    if (itemsCheck?.failing) return true
    if (itemsCheck?.ok && UP_EITHER_WAY.has(warning)) return false
    return !PARTIAL_WARNINGS.has(warning)
}

// The warning a processed monitoring pass keeps, though a pass otherwise
// clears error_status: the outage of a check a pass completes without, which
// only that check's own recovery ends. With a second account checking, that's
// its thread reads; in the logged-out view, an unreadable tab, page checks
// and pagination. When the logged-out view checked in place of a resting
// second account, that account's own warning comes first (keepViewerWarning).
// After the view's, one of the person's own tabs failing on the pages, and then
// their items' own pages.
export const lookupWarningToKeep = async (username: string): Promise<string | null> =>
    (await viewWarningToKeep(username)) ?? (await ownPagesWarning())

const viewWarningToKeep = async (username: string): Promise<string | null> => {
    const viewer = await getViewer()
    const viaViewer = viewerCheckedLast.get(username.toLowerCase()) ?? !isSignedInViewer(viewer?.name || '', username)
    if (viewer && viaViewer) {
        if ((await viewerThreadFailures(viewer)) >= STREAK_WARN_AT) return VIEWER_VERIFY_UNAVAILABLE
        return (await viewerPaginationShortfalls(viewer)) >= STREAK_WARN_AT ? VIEWER_PAGINATION_UNAVAILABLE : null
    }
    const resting = viewer && viewerRestingFor.has(username.toLowerCase())
    const restingWarning = resting ? await viewerWarningDue(viewer) : null
    if (restingWarning) {
        return restingWarning
    }
    const tabWarning = await unreadableTabWarning()
    if (tabWarning) {
        return tabWarning
    }
    if (await isAbsentVerifyUnavailable()) {
        return absentVerifyWarning()
    }
    if (await isProfilePaginationShort()) {
        return paginationWarning()
    }
    return null
}
