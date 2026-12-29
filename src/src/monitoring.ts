import { lookupItemsByID, makeOlderPagesDue, getThreadFetcher } from './requests'
import {
    findsToTell,
    findsWait,
    getFinds,
    isThreadReadDue,
    loginAnswer,
    noteLoginAsked,
    readDueThread,
    settleChecks,
} from './collapse-check'
import {
    lookupItemsByLoggedInUserWithAuth,
    getLoggedinUserDetailed,
    recordLoginDetectOutcome,
    isLoginRefusal,
    LoginDetectResult,
    whoIsSignedIn,
} from './reddit-auth'
import {
    recordCheckOutcome,
    noteItemsCheck,
    noteSuspension,
    lookupWarningToKeep,
    publicViewUncheckedReason,
    authMarksRemoved,
    PROFILE_PUBLICLY_EMPTY,
} from './lookup-status'
import { storeRedditCookies } from './reddit-cookies'
import { logActivityHourly } from './activity-counts'
import { isRateLimitedNow, flagIfRateLimited, noteCycleDone, isFresh } from './request-gates'
import { FOLLOWED_POST_IDS_KEY } from './followed-lookup'
import { withTimeout, canTabAnswer, isSupportedRedditTab } from './www-fetcher'
import { dlog } from './diaglog'
import {
    hasMainLogin,
    hasRedditLoginCookie,
    hasViewerConnectedSince,
    isViewerConnecting,
    recoverViewerConnect,
} from './viewer'
import {
    addLocalStorageItems,
    getLocalStorageItems,
    getPendingNotification,
    setPendingNotification,
    clearPendingNotification,
    appendNotificationLog,
    getNotificationLog,
    MAX_SYNC_STORAGE_CHANGES,
    SEEN_COUNT_DEFAULT,
    INTERVAL_DEFAULT,
    getCollapseStatus,
    getObjectNamesForThing,
    trackedThings,
    isCounted,
    getOldestDateKey,
    notificationName,
    getRateLimitBackoffRemainingMs,
    getUnseenIDs_thing,
    getBacklogSummaryState,
    markBacklogInitialNotified,
    markBacklogSummarySent,
    BACKLOG_SUMMARY_DELAY_MS,
    getNotifyFlags,
    getPublicLiveKey,
    fitStatusLists,
    syncItemBytes,
    PendingNotificationData,
    updateBadgeUnseenCount,
    setWarningBadge,
    statusListsLock,
    addMissingUserLists,
    inContentScript,
    byBackground,
} from './storage'
import { oneAtATime } from './one-at-a-time'
import {
    GOOD,
    OwnListAnswer,
    OwnListRoute,
    deletedEverything,
    either,
    listingAnswer,
    noteOwnListAnswer,
    noteSwitchTest,
    ownListRefusal,
    ownListRoute,
    readOwnPages,
    rememberOwnList,
    tryOwnJson,
} from './own-pages'
import {
    REMOVED,
    DELETED,
    APPROVED,
    LOCKED,
    UNLOCKED,
    COLLAPSED,
    PARENT_REMOVED,
    createNotification,
    isUserDeletedItem,
    isRemovedItem,
    isComment,
    isPlaceholderText,
    isRedditRemovalText,
    isTitleStandIn,
    ItemForStorage,
    LocalStorageItem,
    ChangeForStorage,
    getFullIDsFromURL,
    PRODUCT_NAME,
    andList,
} from './common'
import { communityLabel } from './archive-messages'
import browser from 'webextension-polyfill'

const SUBSCRIBED_FROM_REDDIT = 0
const SUBSCRIBED_FROM_REVEDDIT = 1
const SUBSCRIBED_FROM_NA = 2

const TARGET_SEEN_COUNT_FOR_PREVIOUSLY_RECORDED_CHANGE = Math.floor(Math.random() * 60) + 60

// Require multiple consecutive observations of "removed" status before alerting,
// to prevent false removal notifications from transient API failures or intermittent responses.
// Randomized per extension instance (3-5 cycles) to thwart potential anti-extension fingerprinting.
const REMOVAL_CONFIRMATION_THRESHOLD = Math.floor(Math.random() * 3) + 3
// The seconds before one told by Reddit's mark is told again while another
// computer calls it reapproved (isJustTold)
const TAKEDOWN_RETOLD_AFTER = 24 * 3600

const FULL_RESPONSE_ITEM_COUNT = 100

// A change found on the first look at an item older than this only adds to the
// badge, so a new install, account or follow isn't flooded with its history.
// A change after the first look is told whatever the item's age (markChanges).
const BACKLOG_AGE_THRESHOLD_SECONDS = 48 * 60 * 60

// A change a notification tells of: its item, and REMOVED or another type
interface Told {
    id: string
    type: number
}

// One side of a track: what this check read, its type, and the known list
interface TrackSide {
    current: string[]
    type: number
    known: Record<string, any>
}

interface MarkChangesContext {
    changes: any[]
    itemLookup: Record<string, any>
    newLocalStorageItems: Record<string, any>
    isUser: boolean
    subscribedFrom: number
    existingLocalStorageItems: Record<string, any>
    target_seen_count: number
    oldestDateThreshold: number | null
    skipConfirmationThreshold: boolean
    // Comments this check found Reddit took down itself, by its own mark
    takenDown: Set<string>
}

interface MarkChangesResult {
    num_changes: number
    told: Told[]
    // Older items not told of, which only the icon counts
    backlog: string[]
}

// Stores the oldest date a full listing of the user's items showed as the
// threshold and returns it, else null. Followed items have no listing. The
// check has read the stored date already, and most find it unchanged.
const updateOldestDateThreshold = (
    items: any[],
    itemLookup: Record<string, any>,
    thing: string,
    isUser: boolean,
    storedOldestDate: number | null,
): number | null => {
    if (!isUser || items.length < FULL_RESPONSE_ITEM_COUNT) {
        return null
    }

    const timestamps = items
        .map(itemWrap => {
            const item = itemWrap.data || itemLookup[itemWrap.name] || itemWrap
            return item.created_utc
        })
        .filter(ts => typeof ts === 'number' && ts > 0)

    if (timestamps.length === 0) {
        return null
    }

    timestamps.sort((a, b) => a - b)
    const oldestDate = timestamps[0]

    if (oldestDate !== storedOldestDate) {
        browser.storage.local.set({ [getOldestDateKey(thing, isUser)]: oldestDate })
    }
    return oldestDate
}

const getOldestDateThreshold = async (thing: string, isUser: boolean): Promise<number | null> => {
    if (!isUser) {
        return null
    }
    const key = getOldestDateKey(thing, isUser)
    return ((await browser.storage.local.get({ [key]: null })) as any)[key]
}

// Older than the oldest item a full listing showed: monitoring doesn't start
// keeping track of it
const isTooOld = (createdUtc: number | undefined, oldestDateThreshold: number | null) =>
    !!(oldestDateThreshold && createdUtc && createdUtc < oldestDateThreshold)

// postId: the comment's post, when the page knows it (an old reddit comment's
// permalink); else the post the URL names. Every follow is of the item its URL
// names (popup, context menu) or of an item on the page (its buttons), and a
// thread page shows only its own comments, so that post is the comment's even
// when the URL focuses on another comment. Settles once the check has saved.
// A content script's is the background's, which makes its saves.
export const setCurrentStateForId = (id: string, subscribedFromURL: string, postId?: string): Promise<void> =>
    inContentScript()
        ? byBackground('setCurrentStateForId', id, subscribedFromURL, postId)
        : setCurrentStateForIdHere(id, subscribedFromURL, postId)

export const setCurrentStateForIdHere = async (id: string, subscribedFromURL: string, postId?: string) => {
    // A followed comment's post: while api/info rests, the comment is read
    // through its thread, which needs it. In the followed lookup's turn, which
    // saves the same map (followed-lookup.ts).
    const post = postId || getFullIDsFromURL(subscribedFromURL || '')[0]
    if (id.startsWith('t1_') && post) {
        oneAtATime(FOLLOWED_POST_IDS_KEY, async () => {
            const res: any = await browser.storage.local.get({ [FOLLOWED_POST_IDS_KEY]: {} })
            await browser.storage.local.set({
                [FOLLOWED_POST_IDS_KEY]: { ...res[FOLLOWED_POST_IDS_KEY], [id]: post.replace(/^t3_/, '') },
            })
        }).catch(() => {})
    }
    // Not while a second account signs in: the browser's login is its. The
    // follow is saved, and the cycles check the item once that's over.
    if (await isViewerConnecting()) return
    let subscribedFrom = SUBSCRIBED_FROM_REDDIT
    if (subscribedFromURL.match(/^https:\/\/www.reveddit.com/)) {
        subscribedFrom = SUBSCRIBED_FROM_REVEDDIT
    }
    return browser.storage.sync
        .get(null)
        .then((storage: Record<string, any>) =>
            checkForChanges_thing_byId([id], 'other', false, storage, subscribedFrom, {}),
        )
}

// Random jitter (0–10s) applied to periodic polls so they don't fire at a fixed
// instant each cycle, reducing the chance of coinciding with the user's own
// browsing and tripping Reddit's rate limit (429).
const POLL_JITTER_MAX_MS = 10000

// A manual "check now" (or a slow cycle meeting the next alarm) can otherwise
// start while the previous cycle is still mid-flight — issue #14's 5.15 log
// showed two interleaved cycles doubling the instantaneous request rate right
// before Reddit's first observed 429s. The window bounds staleness: a cycle
// that dies without reaching its done/catch marker (worker killed mid-cycle)
// must not wedge monitoring until the next worker restart.
// Both times go back to 0 once the cycle ends. One dated ahead, by a clock since
// put back, counts as run out (isFresh), or every trigger would be skipped until
// the clock got there again.
let cycleStartedAtMs = 0
// When the cycle's requests began: after the start jitter, which sends nothing
let cycleBusySinceMs = 0
const CYCLE_OVERLAP_WINDOW_MS = 3 * 60 * 1000
// How long a check's news waits for its thread page, with checks far enough
// apart that a find is told in the check that makes it (collapse-check.ts)
const THREAD_PAGE_WAIT_MS = 5000
// This check's thread page, read and judged. Its followed items don't wait for
// it, only its end does.
let threadPageDone: Promise<unknown> = Promise.resolve()

// What monitoring's login check last found, from a definite answer only: the
// browser signed in to Reddit, or not. The personal archive's checks read with
// the person's own login only when it last found the browser signed in
// (archive-check.ts). Grace mode's echo of a stored name isn't an answer.
export const LOGIN_SEEN_KEY = 'reddit_login_seen'
// What Reddit's own login check last said of the browser's login. With no
// login cookie Reddit isn't asked and nothing it said still holds, so the
// record goes: a sign-in after it counts as signed in until Reddit answers,
// even while Reddit refuses the login check (archive-check.ts)
const noteLoginSeen = (signedIn: boolean | null) =>
    (signedIn === null
        ? browser.storage.local.remove(LOGIN_SEEN_KEY)
        : browser.storage.local.set({ [LOGIN_SEEN_KEY]: { signedIn, t: Date.now() } })
    ).catch(() => {})

// The bridge (bridge.ts) yields to monitoring: it waits while a cycle's
// requests are running, using the same staleness window as the overlap guard.
export const isCycleInFlight = () => isFresh(cycleBusySinceMs, CYCLE_OVERLAP_WINDOW_MS, Date.now())

// A second account began signing in while a check ran. It's recorded before the
// user's login is set aside (viewer.ts), so what was sent went with the user's
// login, and the rest of the check waits for the next one.
const SIGN_IN_STARTED = new Error('a second account started signing in')
const stopIfSigningIn = async () => {
    if (await isViewerConnecting()) throw SIGN_IN_STARTED
}

export const checkForChanges = async (applyJitter = false, opts: { bypassBackoff?: boolean } = {}) => {
    const nowMs = Date.now()
    if (isFresh(cycleStartedAtMs, CYCLE_OVERLAP_WINDOW_MS, nowMs)) {
        dlog('cycle', '[reveddit] checkForChanges: previous cycle still running — skipping this trigger')
        return
    }
    // Claimed before anything is awaited, so a trigger meanwhile is skipped
    const startedAt = (cycleStartedAtMs = nowMs)
    logActivityHourly()
    // A cycle that a newer one overlapped doesn't end that one when it ends
    const endCycle = () => {
        if (cycleStartedAtMs === startedAt) cycleStartedAtMs = cycleBusySinceMs = 0
    }
    // A first step that fails ends the claim too, so the next trigger runs
    try {
        // A second account is signing in (viewer.ts): the browser holds its login,
        // not the user's, so nothing runs until that's over. A sign-in left too
        // long, or whose tab is gone, ends here.
        if (await isViewerConnecting()) {
            await recoverViewerConnect(whoIsSignedIn)
            if (await isViewerConnecting()) {
                dlog('cycle', '[reveddit] checkForChanges: skipping, a second account is signing in')
                endCycle()
                return
            }
        }
        // If Reddit recently rate-limited us, skip cycles until the backoff expires
        // rather than hammering and prolonging the lockout (see recordRateLimitHit).
        const backoffRemainingMs = await getRateLimitBackoffRemainingMs()
        if (backoffRemainingMs > 0) {
            if (!opts.bypassBackoff) {
                dlog(
                    'ratelimit',
                    `checkForChanges: skipping, rate-limit backoff ${Math.ceil(backoffRemainingMs / 1000)}s remaining`,
                )
                endCycle()
                return
            }
            // Manual "check now" from the options page: run anyway, but say so —
            // a paste showing a bypassed backoff reads very differently from one
            // showing a clean cycle.
            dlog(
                'ratelimit',
                `checkForChanges: running despite rate-limit backoff (${Math.ceil(backoffRemainingMs / 1000)}s remaining, manual)`,
            )
        }
        dlog('cycle', `[reveddit] checkForChanges: cycle start${opts.bypassBackoff ? ' (manual)' : ''}`)
        // A check someone asked for reads the profile's older pages too
        if (opts.bypassBackoff) await makeOlderPagesDue()
        if (applyJitter) {
            await new Promise(r => setTimeout(r, Math.floor(Math.random() * POLL_JITTER_MAX_MS)))
            // One that began during the wait
            if (await isViewerConnecting()) {
                dlog('cycle', '[reveddit] checkForChanges: skipping, a second account is signing in')
                endCycle()
                return
            }
        }
    } catch (error: any) {
        endCycle()
        dlog('cycle', 'Error in checkForChanges:', String(error?.message || error))
        return
    }
    cycleBusySinceMs = Date.now()
    // An earlier check's page is no reason for this one to wait
    threadPageDone = Promise.resolve()
    chrome.storage.sync.get(undefined as any, function (storage: Record<string, any>) {
        // A read the browser failed gives the check nothing to go on
        if (!storage) {
            endCycle()
            dlog(
                'cycle',
                'Error in checkForChanges: the synced data could not be read:',
                String((chrome.runtime as any)?.lastError?.message || 'no answer'),
            )
            return
        }
        const other = Object.keys(storage.other_subscriptions || {})
        const now = Math.floor(Date.now() / 1000)

        // Whether the user's own posts and comments were read
        let ownRead = false
        stopIfSigningIn()
            // Always check for logged-in user, regardless of subscription status
            .then(() => checkForChanges_loggedInUser(storage))
            .then(async read => {
                ownRead = read === true
                await stopIfSigningIn()
                // Also check other subscriptions if any exist
                if (other.length) {
                    return checkForChanges_other(storage)
                }
            })
            .then(async () => {
                await threadPageDone
                chrome.storage.sync.set({ last_check: now })
                endCycle()
                dlog('cycle', '[reveddit] checkForChanges: cycle done')
                // Read through to its end, the person's own posts and comments
                // read: unless a 429 came meanwhile, extra reads may go once an
                // hour has passed since the last one (request-gates.ts)
                if (ownRead) await noteCycleDone(startedAt)
                return maybeFireBacklogSummary(storage)
            })
            .catch(error => {
                endCycle()
                if (error === SIGN_IN_STARTED) {
                    dlog('cycle', '[reveddit] checkForChanges: stopped, a second account started signing in')
                    return
                }
                dlog('cycle', 'Error in checkForChanges:', String(error?.message || error))
                // Clear warning badge on error
                updateBadgeUnseenCount()
            })
    })
}

// Grace mode: when login detection is indeterminate (challenge page, 429) but a
// reddit session cookie is present and a user was previously detected, proceed
// with the cached username — the item lookups may run through a reddit tab's
// content script, which service-worker-only blocks don't reach.
const getGraceUser = async (): Promise<string | null> => {
    try {
        const local = (await browser.storage.local.get({ last_logged_in_user: '' })) as any
        const cached = local.last_logged_in_user
        if (!cached) {
            return null
        }
        return (await hasRedditLoginCookie()) ? String(cached) : null
    } catch {
        return null
    }
}

// The name to check under without asking Reddit who's signed in, so that the
// request goes to a thread page instead (collapse-check.ts): the last check's
// answer, which this check's own listing has to confirm. '' to ask.
const getStandInUser = async (options: Record<string, any>): Promise<string> => {
    try {
        const { last_logged_in_user: user } = (await browser.storage.local.get({ last_logged_in_user: '' })) as any
        if (!user || !(await isThreadReadDue(user, options)) || !(await hasRedditLoginCookie())) return ''
        // Kept before anything goes out, so a check cut short can't be followed
        // by another that doesn't ask. Where it can't be kept, this one asks.
        return (await noteLoginAsked(user, false)) ? String(user) : ''
    } catch {
        return ''
    }
}

// Resolves true once the user's own posts and comments were read, which lets
// extra reads go after a 429 (request-gates.ts noteCycleDone).
// listingRead: the listing this check has read already, under a name it didn't
// confirm, so now Reddit is asked who's signed in, unless asUser is the name
// it confirms (the JSON tried again from the profile pages, own-pages.ts).
// saidBefore: what that read said of Reddit's answer (own-pages.ts), which
// this pass counts.
const checkForChanges_loggedInUser = async (
    storage: Record<string, any>,
    listingRead?: any[],
    saidBefore: OwnListAnswer = null,
    asUser = '',
): Promise<any> => {
    // While Reddit refuses the list as JSON, the person's profile pages stand
    // in for it, or decide whether they will (own-pages.ts ownListRoute)
    if (!listingRead) {
        const route = await ownListRoute(storage.options)
        if (!('json' in route)) return checkOwnListOnPages(storage, route)
    }
    const standIn = asUser || (listingRead ? '' : await getStandInUser(storage.options))
    const askedAt = Date.now()
    // First get the current logged-in user — with failure class, so a broken
    // detection channel isn't mistaken for "logged out" and silently skipped.
    return (standIn ? Promise.resolve({ user: standIn, indeterminate: false }) : getLoggedinUserDetailed())
        .then(async (detect: LoginDetectResult) => {
            // A sign-in that began meanwhile, over by now or not: the name may be the
            // second account's, so the listing waits for the next check
            if (await hasViewerConnectedSince(askedAt)) return
            let loggedInUser: any = detect.user
            let usedGrace = false
            if (!loggedInUser && detect.indeterminate) {
                const graceUser = await getGraceUser()
                if (graceUser) {
                    dlog(
                        'auth',
                        `[reveddit] login detection indeterminate (${detect.reason}) — proceeding with cached user (grace mode)`,
                    )
                    loggedInUser = graceUser
                    usedGrace = true
                }
            }
            if (!loggedInUser) {
                if (detect.indeterminate) {
                    dlog('auth', `No logged-in user found, skipping user monitoring (indeterminate: ${detect.reason})`)
                } else {
                    dlog('auth', 'No logged-in user found, skipping user monitoring')
                    setWarningBadge('needs_user')
                    await noteLoginSeen(detect.unasked ? null : false)
                }
                if (!detect.indeterminate || isLoginRefusal(detect.reason)) {
                    await recordLoginDetectOutcome(detect.indeterminate)
                }
                // Reddit's JSON named nobody while the browser holds its
                // login, which counts as a refusal (own-pages.ts)
                const namedNobody = !detect.indeterminate && !detect.unasked
                await noteOwnListAnswer(either(saidBefore, namedNobody ? { refused: 'names nobody' } : null))
                // Nobody's items were read: the status line says so for the
                // account last checked, as for any check that read none
                const { last_logged_in_user: last } = (await browser.storage.local
                    .get({ last_logged_in_user: '' })
                    .catch(() => ({}))) as any
                if (last) await noteItemsCheck(String(last), false)
                return
            }
            // A name is a definite answer, so the login check isn't being refused
            if (!usedGrace && !standIn) {
                await recordLoginDetectOutcome(false)
                await noteLoginSeen(true)
                await noteSuspension(loggedInUser, detect.suspended)
            }
            if (!standIn) await noteLoginAsked(loggedInUser, !usedGrace)
            // Remember the last detected logged-in user for popup display without
            // extra network calls. Grace mode skips the write: it only ever
            // echoes the stored value back, and a stale echo must not refresh it.
            // So does a check that didn't ask.
            try {
                if (!usedGrace && !standIn) {
                    chrome.storage.local.set({ last_logged_in_user: loggedInUser })
                }
            } catch {
                /* ignored */
            }

            // Always monitor the currently logged-in user, regardless of subscription status
            // Ensure storage keys exist for the logged-in user
            addMissingUserLists(loggedInUser).catch(() => {})

            // Only a pass that actually processed items may clear the warning
            // badge below; a failed or skipped lookup must not read as a clean cycle.
            let processedItems = false
            // The lookup of the items went through too, which processedItems doesn't say
            let itemsRead = false
            let listingRefused = false
            // The listing came back but says nothing either way
            let noNews = false
            // It doesn't confirm the name this check didn't ask Reddit for
            let unconfirmed: any[] | undefined
            // What this check's reads said of Reddit's answer, counted once it ends
            let said = saidBefore
            const checkListing = async (listing: any) => {
                const ids: string[] = []
                const itemLookup: Record<string, any> = {}
                // An empty listing names nobody. Under the remembered name it's
                // no news. Once the login check names the user, it's a clean
                // pass, as a user who has posted nothing gets one, unless the
                // last good list had items: then it's no news too (below).
                // Under either name, one after a list with items counts as a
                // refusal (own-pages.ts).
                if (usedGrace && !listing.length) {
                    dlog('auth', '[reveddit] the listing is empty, which says nothing under the remembered name')
                    noNews = true
                    said = either(said, await listingAnswer(loggedInUser, listing, false))
                    return
                }
                // Any other has to be the user's: grace mode has only the
                // remembered name, and a second account's sign-in can change
                // the browser's login while the cycle runs
                const isTheirs = (item: any) =>
                    String((item.data || item).author).toLowerCase() === String(loggedInUser).toLowerCase()
                if (standIn && !listing.some(isTheirs)) {
                    dlog('auth', "[reveddit] the listing doesn't say who's signed in, so Reddit is asked after all")
                    noNews = true
                    unconfirmed = listing
                    return
                }
                if (listing.length && !listing.some(isTheirs)) {
                    dlog('auth', "[reveddit] the listing can't be taken for the user's, so it isn't checked")
                    said = either(said, await listingAnswer(loggedInUser, listing, false))
                    return
                }
                // Kept as the last good list. An empty one after a good list
                // with items says nothing of the items, so it's no news:
                // nothing is marked checked, no warning clears, the collapse
                // checks wait, and the remembered list stays as it was. Unless
                // their own pages say they deleted everything.
                let answer = await listingAnswer(loggedInUser, listing, true)
                if (answer !== GOOD && Array.isArray(listing) && !listing.length) {
                    if (!(await deletedEverything(loggedInUser, async () => !(await isViewerConnecting())))) {
                        dlog('auth', '[reveddit] the listing is empty after one with items, which says nothing')
                        noNews = true
                        said = either(said, answer)
                        return
                    }
                    answer = GOOD
                }
                said = either(said, answer)
                if (answer === GOOD) await rememberOwnList(loggedInUser, listing)
                ;(listing as any[]).forEach((item: any) => {
                    if (item.data && item.data.name) {
                        // format from reddit
                        item = item.data
                    }
                    ids.push(item.name)
                    itemLookup[item.name] = item
                })
                processedItems = true
                // Reddit answers, so the checks missed before are over, though
                // the lookup of these may fail yet
                await recordCheckOutcome(true)
                return checkForChanges_thing_byId(
                    ids,
                    loggedInUser,
                    true,
                    storage,
                    SUBSCRIBED_FROM_NA,
                    itemLookup,
                    null,
                    false,
                    !!standIn,
                )
            }
            // Use message passing to get items from content script context
            return new Promise(resolve => {
                if (listingRead) {
                    resolve(listingRead)
                    return
                }
                // Try to find a Reddit tab to make the request from
                chrome.tabs.query({ url: ['*://*.reddit.com/*'] }, tabs => {
                    if (!tabs?.length) {
                        // Use stored cookies as fallback (also when the query failed)
                        resolve('use_stored_cookies')
                        return
                    }

                    const supportedTabs = tabs.filter(tab => isSupportedRedditTab(tab) && hasMainLogin(tab))

                    if (supportedTabs.length === 0) {
                        dlog('cycle', 'No supported Reddit subdomains found (www.reddit.com or old.reddit.com)')
                        // Try to use stored cookies as fallback
                        resolve('use_stored_cookies')
                        return
                    }

                    // Store cookies for future use when no tabs are open
                    storeRedditCookies()

                    // Use the first supported Reddit tab that can answer
                    const tab = supportedTabs.find(canTabAnswer)
                    if (!tab) {
                        resolve('use_stored_cookies')
                        return
                    }

                    // One that never answers can't hold up the cycle either: it
                    // may have frozen since, or its fetch may have stalled
                    resolve(
                        withTimeout(
                            browser.tabs.sendMessage(tab.id!, { action: 'get-logged-in-user-items' }),
                            'the listing message',
                        ).catch(err => {
                            // No receiver, or no answer in time: the stored cookies' read decides
                            dlog('cycle', 'No answer from the reddit tab:', String(err?.message || err))
                            return 'use_stored_cookies'
                        }),
                    )
                })
            })
                .then(items => {
                    if (!items || (items as any).error) {
                        // The tab-side me.json fetch failed (429, block page,
                        // network). Do not record a clean pass: a 429 backs off
                        // like any other, anything else tries the stored-cookie
                        // path so the cycle still checks something.
                        const msg = String((items as any)?.error || 'no response')
                        const status = Number((msg.match(/status: (\d+)/) || [])[1])
                        dlog(
                            'cycle',
                            `tab-side me.json fetch failed (${msg}); ` +
                                (status === 429 ? 'backing off' : 'trying stored cookies'),
                        )
                        // A refusal, unless the stored cookies' read is good
                        said = either(said, ownListRefusal(msg))
                        if (status) flagIfRateLimited(new Error(`me.json request failed: ${status}`))
                        if (status === 429) return
                        items = 'use_stored_cookies'
                    }

                    // Handle stored cookies case
                    if (items === 'use_stored_cookies') {
                        // Try to fetch items using stored cookies
                        return lookupItemsByLoggedInUserWithAuth()
                            .catch(error => {
                                said = either(said, ownListRefusal(String(error?.message)))
                                throw error
                            })
                            .then(checkListing)
                    }

                    return checkListing(items)
                })
                .then(() => {
                    if (!processedItems) return
                    itemsRead = true
                    return noteOwnItemsRead(loggedInUser)
                })
                .catch(error => {
                    listingRefused = isLoginRefusal(String(error?.message))
                    throw error
                })
                .finally(async () => {
                    // Reddit refused the login check and the user's own listing
                    // too, so their login isn't working, whatever cookie is held
                    if (usedGrace && listingRefused && !processedItems) {
                        await recordLoginDetectOutcome(true)
                    }
                    // A rate limit already says it's why
                    if (!processedItems && !noNews && !(await isRateLimitedNow())) {
                        await recordCheckOutcome(false)
                    }
                    // A check that read none of the items, one with no news
                    // too, says so on the status line ("⚠ last check"); a
                    // pass that asks Reddit after all says it in its turn
                    if (!itemsRead && !unconfirmed) {
                        await noteItemsCheck(loggedInUser, false)
                    }
                    // Once a check: a pass that asks Reddit after all counts it
                    if (!unconfirmed) await noteOwnListAnswer(said)
                })
                .then(() => (unconfirmed ? checkForChanges_loggedInUser(storage, unconfirmed, said) : itemsRead))
        })
        .catch(error => {
            dlog('cycle', 'Error in checkForChanges_loggedInUser:', String(error?.message || error))
        })
}

// The user's own items were read, so their login works, even when the login
// check didn't answer, and the warning and error state clear, except a
// page-check, pagination or second-account thread-read outage, which outlives
// one pass: only its own recovery clears it.
const noteOwnItemsRead = (user: string) => {
    noteItemsCheck(user, true)
    recordLoginDetectOutcome(false)
    return lookupWarningToKeep(user).then(warning => {
        if (warning) {
            setWarningBadge(warning)
            return
        }
        chrome.storage.local.remove('error_status', () => {
            updateBadgeUnseenCount()
        })
    })
}

// Whether text on an item is Reddit's notice in place of words it took down. On
// an item with Reddit's mark, any text in brackets is that, as it comes in the
// browser's own language.
const isTakenNotice = (text = '', item: any) =>
    isRedditRemovalText(text) || (!!item.removal_reason && /^\[.*\]$/.test(text.replace(/\\/g, '')))

// Those of a check's items that say what their record can't. An item only the
// JSON's list gave, which keeps no words, has a record with none unless a card
// showed it (own-pages.ts), and old reddit's card of a post has its title alone.
// History has only its ID, or its title, till its card, its own page, or the
// JSON, once Reddit answers it again, gives them.
const wordsLacking = (items: any[], records: Record<string, any>) =>
    items.filter(item => {
        const { name, body, title, selftext } = item
        const record = records[name]
        if (!record) return false
        const isText = !!selftext && !isPlaceholderText(selftext) && !isTakenNotice(selftext, item)
        return (!record.t && !!(body || title)) || (!record.b && isText)
    })
// Items' first records, and the words of those whose record has none
const saveFirstRecords = (items: any[], user: string) => {
    const observed_utc = Math.floor(Date.now() / 1000)
    const records = items.map(item => [item.name, new LocalStorageItem({ item, observed_utc })])
    return addLocalStorageItems(Object.fromEntries(records), user, true, true).catch(() => {})
}

// Where Reddit took the person's words down itself, it may give them its notice
// too, and their record then has the only copy left, so it keeps them: a
// comment's, a post's title, with its text where that's gone too ("[removed]"
// or none), or a post's text alone.
const keepTakenWords = (record: LocalStorageItem, { t, b }: LocalStorageItem, item: any) => {
    const isNotice = (text?: string) => isTakenNotice(text, item)
    if (t && (isNotice(record.t) || (!isComment(item.name) && isTitleStandIn(record.t)))) {
        record.t = t
        if (!record.b || isPlaceholderText(record.b) || isNotice(record.b)) record.b = b
    } else if (b && isNotice(record.b)) record.b = b
}
// So a record follows its author's edits, as the JSON gives them, till History
// has it removed: the words kept are then as they last were, and none the author
// has since erased. One locked, collapsed, or whose parent was removed, is still
// up. On their profile pages an item's words are its record's (own-pages.ts
// jsonItem), so there's no edit to follow.
const followEdits = (
    items: any[],
    changes: any[],
    kept: Record<string, any>,
    newLocalStorageItems: Record<string, any>,
) => {
    const wasRemoved = new Set(changes.filter(({ g }) => g === REMOVED || g === APPROVED).map(({ i }) => i))
    for (const item of items) {
        const { name } = item
        const had = newLocalStorageItems[name] || kept[name]
        if (!had || wasRemoved.has(name)) continue
        const record = new LocalStorageItem({ item })
        keepTakenWords(record, had, item)
        const { t, b } = record
        // One cut for want of room (x) is no edit while Reddit's still starts with it
        const isCut = !!had.x && !!b?.startsWith(had.b)
        if (t && (t !== had.t || (b !== had.b && !isCut))) {
            newLocalStorageItems[name] = Object.assign(new LocalStorageItem({ object: { ...had, x: 0 } }), { t, b })
        }
    }
}

// The person's own list from their profile pages while Reddit refuses it as
// JSON (own-pages.ts): the switch's test, or a check on the pages with the JSON
// tried first when a try is due. Its items are checked as the JSON's are, with
// no lock alert (decision 6: no saved card showed a lock) and no thread read
// for collapsed comments, as the cards don't give a comment's parent. Its
// outcome is the JSON check's: the status line, the failed checks' warning,
// and a page that reads signed out as the login check naming nobody. Resolves
// true once the person's items were read.
const checkOwnListOnPages = async (
    storage: Record<string, any>,
    route: Exclude<OwnListRoute, { json: true }>,
): Promise<any> => {
    const test = 'test' in route
    const user = test ? route.test : route.pages
    // A sign-in that began meanwhile: the browser's login is the second account's
    if (await isViewerConnecting()) return
    let check: Awaited<ReturnType<typeof readOwnPages>> | undefined
    let itemsRead = false
    try {
        let reads = 0
        if (!test && route.tryJson) {
            const tried = await tryOwnJson(user, route.tryJson)
            reads = 1
            // Back on the JSON: this check goes on with its list, as before
            if (tried.listing) return checkForChanges_loggedInUser(storage, tried.listing, GOOD, user)
            if (tried.limited) {
                await noteItemsCheck(user, false)
                return
            }
        }
        const [stored, oldest] = await Promise.all([
            getLocalStorageItems(user, true) as Promise<Record<string, any>>,
            getOldestDateThreshold(user, true),
        ])
        const kept = stored || {}
        // Items whose removal is being counted and can still be recorded, as
        // checkForChanges_thing_byId tells the lookup (confirming). Not one
        // counted by Reddit's own mark (m), which names its author: it's no
        // deletion of theirs, so its own page needn't say so.
        const records = storage.options?.removal_status?.track ? kept : {}
        const recorded = storage[getObjectNamesForThing(user, true)['removed']] || {}
        const counting = new Set(
            Object.keys(records).filter(
                id => records[id]?.r > 0 && !records[id].m && !(id in recorded) && !isTooOld(records[id]?.c, oldest),
            ),
        )
        const stillGo = async () => !(await isViewerConnecting())
        check = await readOwnPages({ user, test, reads, counting, records, stillGo })
        // Each item with no stored record gets its first one now: only a record
        // puts it in the checks after this one, as an older batch's cards are
        // read once, and those of an item only the JSON's list gave may never
        // be. Before the lookup, which may fail, say nothing of it or be cut
        // short, and though the check stops here. In this check it still counts
        // as having none, so one removed as it was posted is told at its first
        // missing check. And one whose record has no words gets them now, as
        // its own page isn't read again.
        const items = check.items || []
        const first = items.filter(item => !kept[item.name] && !isTooOld(item.created_utc, oldest))
        await saveFirstRecords([...first, ...wordsLacking(items, kept)], user)
        if (test) await noteSwitchTest(user, check)
        if (check.signedIn) await noteLoginSeen(true)
        if (check.signedOut) {
            await noteLoginSeen(false)
            // On the pages, Reddit's own page names nobody, as the login check
            // can. The test leaves the warnings to the JSON's checks around it.
            if (!test) {
                setWarningBadge('needs_user')
                await recordLoginDetectOutcome(false)
            }
        }
        if (!check.listing) return
        addMissingUserLists(user).catch(() => {})
        // Every item of the list held back, so nothing is looked up, and this
        // check says nothing of how checks go: the warning that's up, the counts
        // that lead to one and the status line stay as the last check that
        // looked left them. Not a lookup of no items, which ends the second
        // account's counts. An empty list is a good check, below.
        if (!check.listing.length && check.withheld) {
            itemsRead = true
            updateBadgeUnseenCount()
            return true
        }
        await recordCheckOutcome(true)
        // The mark the JSON last gave a comment Reddit took down, which its card
        // can't show gone, keeps a removal that was told by it, or is being
        // counted by it (m). It starts none, as another computer may have told
        // since that it's back, and keeps up none that began without it.
        const markStands = (name: string) => recorded[name]?.m || (records[name]?.r > 0 && records[name].m)
        const itemLookup = Object.fromEntries(
            check.listing.map(({ removal_reason, ...item }) => [
                item.name,
                { ...item, ...(removal_reason && markStands(item.name) && { removal_reason }) },
            ]),
        )
        await checkForChanges_thing_byId(
            Object.keys(itemLookup),
            user,
            true,
            storage,
            SUBSCRIBED_FROM_NA,
            itemLookup,
            null,
            false,
            false,
            true,
            first.map(item => item.name).filter(name => !(name in recorded)),
        ).catch(async error => {
            // Others see an empty profile: a shadowban, unless their own pages
            // are empty by now too, as they've deleted everything since
            const empty = error?.message === PROFILE_PUBLICLY_EMPTY
            if (!empty || !(await deletedEverything(user, stillGo, check))) throw error
        })
        itemsRead = true
        await noteOwnItemsRead(user)
        return true
    } catch (error: any) {
        dlog('cycle', 'Error in checkForChanges_loggedInUser:', String(error?.message || error))
    } finally {
        if (!itemsRead && check) {
            if (!check.listing && !check.limited && !(await isRateLimitedNow())) await recordCheckOutcome(false)
            await noteItemsCheck(user, false)
        }
    }
}

// The user's items the logged-out view showed this pass, for the bridge
// (bridge.ts PUBLIC_LIVE_MAX_AGE_MS trusts it for 2 h). Written when the set
// changes, else every half hour, not on every 1-minute cycle.
const PUBLIC_LIVE_REFRESH_MS = 30 * 60 * 1000
const notePubliclyLive = async (user: string, ids: string[]) => {
    const key = getPublicLiveKey(user)
    const sorted = [...ids].sort()
    const stored = ((await browser.storage.local.get({ [key]: null })) as any)[key]
    const age = Date.now() - Number(stored?.t || 0)
    const storedIds: string[] = Array.isArray(stored?.ids) ? [...stored.ids].sort() : []
    const same = storedIds.length === sorted.length && storedIds.every((id, i) => id === sorted[i])
    if (same && age >= 0 && age < PUBLIC_LIVE_REFRESH_MS) {
        return
    }
    await browser.storage.local.set({ [key]: { ids: sorted, t: Date.now() } })
}

// What one lookup result says about removal. Quarantined, NSFW and
// private-community items never show logged out, so a result from the
// public-view comparison (_public_view) can't judge them
// (publicViewUncheckedReason). Those count as approved ('unchecked': bodies
// still get cached, no false removal alerts), except a removal already
// recorded, which stays as recorded until they can be checked again ('skip')
// rather than reading as approved. An item's own author view is that check
// when it showed the removal (authMarksRemoved, marked a: 1 in the entry):
// once it stops showing it, the item counts as approved again. Their profile
// pages (onPages) may not show a removal that stands: another computer told
// it, or it's a comment's, by Reddit's mark. So there it ends only once they've
// shown the post up (upAt, own-pages.ts) since it was told (toldAt). Results
// from any other view are read as they are.
export const readLookupResult = (
    item: any,
    authItem: any,
    knownRemoved: { a?: number; m?: number } | undefined,
    onPages = false,
    toldAt = 0,
): 'removed' | 'approved' | 'unchecked' | 'skip' => {
    if (item._public_view && authItem && publicViewUncheckedReason(item.name, authItem)) {
        const isOver = onPages ? authItem.upAt > toldAt * 1000 : knownRemoved?.a
        return knownRemoved && !isOver ? 'skip' : 'unchecked'
    }
    return isRemovedItem(item) ? 'removed' : 'approved'
}

// What a notification says: a sentence for each change, or for each set of
// changes items had together, as "Your comment in r/pics was removed and
// locked." Never who did it, as a moderator, an admin and Reddit's filters
// look the same from here.
const DONE: Record<number, string> = {
    [REMOVED]: 'removed',
    [DELETED]: 'deleted',
    [APPROVED]: 'reapproved',
    [LOCKED]: 'locked',
    [UNLOCKED]: 'unlocked',
    [COLLAPSED]: 'collapsed for others',
}
const DONE_ORDER = [REMOVED, DELETED, APPROVED, LOCKED, UNLOCKED]

const noticeOf = (told: Told[], itemLookup: Record<string, any>, isUser: boolean) => {
    const typesOf = new Map<string, Set<number>>()
    for (const { id, type } of told) typesOf.set(id, (typesOf.get(id) || new Set()).add(type))
    const idsBy = new Map<string, string[]>()
    const add = (done: string, id: string) => idsBy.set(done, [...(idsBy.get(done) || []), id])
    for (const [id, types] of typesOf) {
        const done = DONE_ORDER.filter(type => types.has(type))
        if (done.length) add(andList(done.map(type => DONE[type])), id)
        // How others see it now, not a change done once
        if (types.has(COLLAPSED)) add(DONE[COLLAPSED], id)
    }
    const replies = [...typesOf].filter(([, types]) => types.has(PARENT_REMOVED)).map(([id]) => id)
    return [
        ...[...idsBy].map(([done, ids]) => sentenceOf(done, ids, itemLookup, isUser)),
        ...(replies.length ? [parentSentenceOf(replies, itemLookup)] : []),
    ].join(' ')
}

// " in r/pics", " in 3 communities", only when every item's community is known
const placeOf = (ids: string[], itemLookup: Record<string, any>) => {
    const communities = ids.map(id => itemLookup[id]?.subreddit)
    const named = [...new Set(communities)]
    if (!communities.every(Boolean)) return ''
    return named.length > 2 ? ` in ${named.length} communities` : ` in ${andList(named.map(communityLabel))}`
}

// "The comment you replied to in r/pics was removed, so yours is harder to see."
const parentSentenceOf = (replies: string[], itemLookup: Record<string, any>) => {
    const parents = new Set(replies.map(id => itemLookup[id]?.parent_id)).size
    const what = parents === 1 ? 'The comment' : `${parents} comments`
    const yours = replies.length === 1 ? 'yours is' : 'yours are'
    const were = parents === 1 ? 'was' : 'were'
    return `${what} you replied to${placeOf(replies, itemLookup)} ${were} removed, so ${yours} harder to see.`
}

// "Your post in r/pics was locked.", "3 comments you follow in r/news were
// removed.", "4 of your comments in 3 communities were removed."
const sentenceOf = (done: string, ids: string[], itemLookup: Record<string, any>, isUser: boolean) => {
    const one = ids.length === 1
    const posts = ids.filter(id => !isComment(id)).length
    const kinds = !posts ? 'comments' : posts === ids.length ? 'posts' : 'posts and comments'
    const what = one ? kinds.slice(0, -1) : kinds
    const subject = isUser
        ? one
            ? `Your ${what}`
            : `${ids.length} of your ${what}`
        : one
          ? `A ${what} you follow`
          : `${ids.length} ${what} you follow`
    const verb = done === DONE[COLLAPSED] ? (one ? 'is' : 'are') : one ? 'was' : 'were'
    return `${subject}${placeOf(ids, itemLookup)} ${verb} ${done}.`
}

// Shows a notification of changes, keeps it as pending until it shows, and logs it either way
const announce = (thing: string, name: string, pending: PendingNotificationData, source: 'recent' | 'retry') => {
    const { message } = pending
    createNotification({ notificationId: name, title: PRODUCT_NAME, message }).then(success => {
        if (success) clearPendingNotification(name).catch(() => {})
    })
    setPendingNotification(name, pending).catch(() => {})
    appendNotificationLog({
        ts: Date.now(),
        id: thing,
        title: PRODUCT_NAME,
        message,
        itemIds: pending.itemIds,
        source,
    }).catch(() => {})
}

// Returns the lookup, so the cycle (and the bridge's wait on it) lasts until it
// ends. Its failure is logged here: reaching the cycle's catch would skip last_check,
// and reset the badge a warning had set.
function checkForChanges_other(storage: Record<string, any>) {
    const ids = Object.keys(storage.other_subscriptions)
    if (ids.length) {
        return checkForChanges_thing_byId(ids, 'other', false, storage, SUBSCRIBED_FROM_NA).catch(error => {
            dlog('cycle', 'Error checking followed items:', String(error?.message || error))
        })
    }
}

const checkForChanges_thing_byId = async (
    ids: string[],
    thing: string,
    isUser: boolean,
    storage: Record<string, any>,
    subscribedFrom: number,
    itemLookup: Record<string, any> = {},
    // Tests hand the lookup's answer in here, and skip the confirmation count
    preFetchedItems: any[] | null = null,
    skipConfirmationThreshold = false,
    // This check left out its login check, so it may read one thread page
    // (collapse-check.ts)
    mayReadThread = false,
    // The list came from the person's profile pages (own-pages.ts): no lock or
    // unlock is told, nor counted, until the JSON is back (decision 6)
    onPages = false,
    // Items whose first record this check has just saved, which count as having
    // none (checkOwnListOnPages)
    justRecorded: string[] = [],
) => {
    let promise: Promise<any>
    // For user-tracked lookups, `thing` is the username — the www.reddit.com
    // public-profile comparison needs it. The public HTML lacks locked/created_utc,
    // so carry those per-item from the authenticated view (itemLookup).
    const username = isUser ? thing : ''
    const authItemsMeta: Record<string, any> = {}
    if (isUser) {
        const keys = getObjectNamesForThing(thing, isUser)
        const knownRemovedHash = storage[keys['removed']] || {}
        const removedAt = lastRemovals(storage[keys['changes']])
        // The user's records, read to tell the lookup which removals are being
        // confirmed. A check that overlaps this one may save them while the
        // lookup runs, so they're read again after it.
        let records: Record<string, any> | undefined
        let oldestDateThreshold: number | null = null
        if (!preFetchedItems && storage.options.removal_status.track) {
            ;[records, oldestDateThreshold] = (await Promise.all([
                getLocalStorageItems(thing, isUser),
                getOldestDateThreshold(thing, isUser),
            ])) as [any, any]
            await saveFirstRecords(wordsLacking(Object.values(itemLookup), records || {}), thing)
        }
        for (const [name, authItem] of Object.entries(itemLookup)) {
            const recorded = name in knownRemovedHash
            const { a: byAuthor, m: byMark } = knownRemovedHash[name] || {}
            const told = (recorded && removedAt.get(name)) || 0
            authItemsMeta[name] = {
                locked: !!authItem.locked,
                created_utc: authItem.created_utc,
                // Positive removal signals from the author's own view — used to
                // confirm post removals the public feed hides during the grace period.
                is_robot_indexable: authItem.is_robot_indexable,
                removed_by_category: authItem.removed_by_category,
                // Reddit's own mark on a comment, which others' profile view
                // may list on, or can't judge
                removal_reason: authItem.removal_reason,
                // For verifying feed-absent comments against their own logged-out
                // page (profile-hidden subreddits vanish from the public feed).
                permalink: authItem.permalink,
                link_id: authItem.link_id,
                // Publicly-invisible classes — lets the lookup skip unverifiable
                // page fetches for them.
                quarantine: !!authItem.quarantine,
                over_18: !!authItem.over_18,
                subreddit_type: authItem.subreddit_type,
                // Removed posts can linger in the public feed long past creation
                // age — feed presence must not flip a recorded removal back to
                // approved without a page verdict.
                known_removed: recorded,
                // Told by Reddit's own mark (markChanges). Its author's JSON
                // ends that by no longer showing the mark, where it showed it
                // (a); a profile page can't say.
                ...(byMark && (onPages || !byAuthor) && { known_takedown: true }),
                // Its removal is being counted (r, markChanges) and isn't
                // recorded yet, which it still can be
                confirming: !recorded && records?.[name]?.r > 0 && !isTooOld(authItem.created_utc, oldestDateThreshold),
                // When its removal, or a later change to it, was recorded
                // (markChanges). Unknown while removals go untracked.
                removal_recorded_utc: (recorded && records?.[name]?.o) || undefined,
                ...(told > (isComment(name) ? 0 : records?.[name]?.o || 0) && { removal_told_utc: told }),
                // Whoever the browser is signed in as (lookupItemsByID)
                author: authItem.author,
                // Read on a profile page, where its class doesn't show
                // (own-pages.ts jsonItem), and in a community with NSFW threads
                ...(authItem._class_unknown && { class_unknown: true }),
                ...(authItem._nsfw_community && { nsfw_community: true }),
            }
        }
    }
    if (preFetchedItems) {
        promise = Promise.resolve(preFetchedItems)
    } else {
        const login = onPages ? 'never' : mayReadThread ? 'skipped' : await loginAnswer(username)
        promise = lookupItemsByID(ids, username, authItemsMeta, login)
    }
    return promise.then(async result => {
        if (!result) return // handle expected errors
        const found = Array.isArray(result) ? result : result.items
        if (!found) return // handle expected errors from obj
        const removal_status = storage.options.removal_status
        const lock_status = storage.options.lock_status
        const collapse_status = getCollapseStatus(storage.options)
        const target_seen_count = storage.options.seen_count || SEEN_COUNT_DEFAULT
        const intervalMinutes = storage.options.interval || INTERVAL_DEFAULT
        const keys = getObjectNamesForThing(thing, isUser)
        const notification = notificationName(thing, isUser)
        // Of the person's own, what others see live in this check, and not locked
        const liveForOthers = new Set<string>()
        const checksCollapse = isUser && collapse_status.track
        let threadRead: Promise<unknown> | undefined
        if (checksCollapse) {
            const recorded = storage[keys['removed']] || {}
            for (const { data } of found) {
                const result = readLookupResult(data, itemLookup[data.name], recorded[data.name])
                if (result === 'approved' && !data.locked) liveForOthers.add(data.name)
            }
            // Not after a 429 of this check's own, as with its later steps
            if (mayReadThread && !(await isRateLimitedNow())) {
                threadRead = getThreadFetcher(thing)
                    .then(fetchHtml => readDueThread(thing, itemLookup, liveForOthers, fetchHtml))
                    .catch(err => dlog('feed', '[reveddit] collapse check failed:', String(err?.message || err)))
                // The check's other news doesn't wait for it, and a find is
                // told in the next check. With checks far apart it waits a
                // moment, for the find to be told with it.
                if (!findsWait(intervalMinutes)) {
                    await Promise.race([threadRead, new Promise(r => setTimeout(r, THREAD_PAGE_WAIT_MS))])
                }
            }
        }
        // Local storage is read first, so that the lists' turn below waits on
        // nothing but their re-read and their save
        const [storedItems, storedOldestDate, finds] = (await Promise.all([
            getLocalStorageItems(thing, isUser),
            getOldestDateThreshold(thing, isUser),
            checksCollapse ? getFinds(thing) : null,
        ])) as [any, any, Awaited<ReturnType<typeof getFinds>> | null]
        const existingLocalStorageItems = { ...storedItems }
        for (const name of justRecorded) delete existingLocalStorageItems[name]
        // Not one to ask about any more: told of, or removed or locked since. The
        // same of a parent's removal.
        let isSettled = (_id: string) => false
        let isParentSettled = isSettled
        const newLocalStorageItems: Record<string, any> = {}
        // The user, a reveddit page or another check may have saved while the
        // lookup ran. So what this check compares and saves is read again, into
        // storage, which the cycle's later checks size their saves by, and saved
        // in the lists' turn, so a save meanwhile waits rather than being lost.
        // If that read fails, it goes on with the copy it has.
        await oneAtATime(statusListsLock(thing, isUser), async () => {
            const followedBefore = storage.other_subscriptions || {}
            const savedKeys = [...Object.values(keys), ...(isUser ? [] : ['other_subscriptions'])]
            const saved = await browser.storage.sync.get(savedKeys).catch(() => null)
            if (saved) {
                for (const key of savedKeys) storage[key] = saved[key]
            }
            // Nothing about an item unfollowed since then is saved or told
            const isUnfollowed = (name: string) =>
                name in followedBefore && !(name in (storage.other_subscriptions || {}))
            const items = isUser ? found : found.filter((itemWrap: any) => !isUnfollowed(itemWrap.data.name))

            const known_removed = storage[keys['removed']] || {}
            const known_approved = storage[keys['approved']] || {}
            const known_locked = storage[keys['locked']] || {}
            const known_unlocked = storage[keys['unlocked']] || {}
            const known_collapsed = (isUser && storage[keys['collapsed']]) || {}
            const known_orphaned = (isUser && storage[keys['orphaned']]) || {}
            const changes = storage[keys['changes']] || []
            const removedAt = lastRemovals(changes)
            if (!isUser) {
                itemLookup = {}
            }
            const removed: string[] = [],
                approved: string[] = [],
                locked: string[] = [],
                unlocked: string[] = [],
                // seen live in the logged-out view this pass
                publiclyLive: string[] = []
            const takenDown = new Set<string>()
            items.forEach((itemWrap: any) => {
                const item = itemWrap.data
                if (!isUser) {
                    itemLookup[item.name] = item
                }
                const authItem = isUser ? itemLookup[item.name] : null
                const toldAt = removedAt.get(item.name)
                const reading = readLookupResult(item, authItem, known_removed[item.name], onPages, toldAt)
                if (reading === 'removed') {
                    removed.push(item.name)
                    if (item._taken_down) takenDown.add(item.name)
                } else if (reading === 'unchecked') {
                    approved.push(item.name)
                } else if (reading === 'approved') {
                    approved.push(item.name)
                    // A post still owed a page read (young, or once seen held) may
                    // be held or spam-filtered while it still shows in the feed
                    if (item._public_view && !item._public_view_unverified) {
                        publiclyLive.push(item.name)
                    }
                }
                if (item.locked) {
                    locked.push(item.name)
                } else {
                    unlocked.push(item.name)
                }
            })

            if (isUser && items.some((itemWrap: any) => itemWrap.data?._public_view)) {
                notePubliclyLive(thing, publiclyLive).catch(() => {})
            }

            const oldestDateThreshold =
                updateOldestDateThreshold(items, itemLookup, thing, isUser, storedOldestDate) ?? storedOldestDate

            // mark items that do not exist in arrays
            // change happens if:
            //      tracking removals && item is removed
            //      tracking removals && item was in removed, now in approved

            let num_changes = 0
            // What this check's notification tells of
            const told: Told[] = []
            let backlogCount = 0
            const mergeResult = (r: MarkChangesResult) => {
                num_changes += r.num_changes
                told.push(...r.told)
                backlogCount += r.backlog.length
                return r
            }
            // Older removals to tell of: all this check found, as the icon counts
            // them, where Reddit itself took one of them down
            let olderRemovals: string[] = []
            const context: MarkChangesContext = {
                changes,
                itemLookup,
                newLocalStorageItems,
                isUser,
                subscribedFrom,
                existingLocalStorageItems,
                target_seen_count,
                oldestDateThreshold,
                skipConfirmationThreshold,
                takenDown,
            }
            if (removal_status.track) {
                const { backlog } = mergeResult(
                    markChanges(
                        { current: removed, type: REMOVED, known: known_removed },
                        { current: approved, type: APPROVED, known: known_approved },
                        removal_status.notify,
                        context,
                    ),
                )
                if (backlog.some(id => takenDown.has(id))) olderRemovals = backlog
            }
            if (lock_status.track && !onPages) {
                mergeResult(
                    markChanges(
                        { current: locked, type: LOCKED, known: known_locked },
                        { current: unlocked, type: UNLOCKED, known: known_unlocked },
                        lock_status.notify,
                        context,
                    ),
                )
            }
            if (finds) {
                isSettled = id => [known_removed, known_locked, known_collapsed].some(known => id in known)
                // One removed parent is told of once: not again for another reply to
                // it, nor on another computer. By History's changes, as the lists are
                // cut before them when sync storage is full.
                const parentOf = (id: string) => itemLookup[id]?.parent_id
                const parentsTold = new Set(
                    (changes as any[]).filter(({ g }) => g === PARENT_REMOVED).map(({ i }) => parentOf(i)),
                )
                isParentSettled = id =>
                    [known_removed, known_locked, known_orphaned].some(known => id in known) ||
                    (!!parentOf(id) && parentsTold.has(parentOf(id)))
                // Seen removed or locked in this check, and not told of yet
                const isConfirming = (ids: string[], known: Record<string, any>) =>
                    ids.some(id => !(id in known) && !isTooOld(itemLookup[id]?.created_utc, oldestDateThreshold))
                const kinds = [
                    { type: COLLAPSED, found: finds.found, known: known_collapsed, isSettled },
                    {
                        type: PARENT_REMOVED,
                        found: finds.orphaned,
                        known: known_orphaned,
                        isSettled: isParentSettled,
                    },
                ]
                const toTell = findsToTell(kinds, {
                    live: liveForOthers,
                    otherNews: told.length > 0,
                    confirming:
                        (removal_status.track && isConfirming(removed, known_removed)) ||
                        (lock_status.track && !onPages && isConfirming(locked, known_locked)),
                    more: finds.more,
                    intervalMinutes,
                })
                toTell.forEach((ids, i) => {
                    const { type, found, known } = kinds[i]
                    for (const id of ids) {
                        const item = itemLookup[id]
                        const observed_utc = Math.floor(found[id] / 1000)
                        known[id] = new ItemForStorage(item.created_utc, true, item.link_id)
                        changes.push(new ChangeForStorage({ id, observed_utc, change_type: type }))
                        // Its words, for the history page, where neither removals
                        // nor locks are tracked, which keep them
                        if (!existingLocalStorageItems[id]) {
                            newLocalStorageItems[id] ||= new LocalStorageItem({ item, observed_utc })
                        }
                    }
                    mergeResult({
                        num_changes: ids.length,
                        told: collapse_status.notify ? ids.map(id => ({ id, type })) : [],
                        backlog: [],
                    })
                })
            }
            if (isUser && !onPages) {
                followEdits(Object.values(itemLookup), changes, existingLocalStorageItems, newLocalStorageItems)
            }
            console.log('[debug] post-markChanges', {
                thing,
                isUser,
                subscribedFrom,
                removed: removed.length,
                approved: approved.length,
                locked: locked.length,
                unlocked: unlocked.length,
                known_removed: Object.keys(known_removed).length,
                known_approved: Object.keys(known_approved).length,
                existingLS: Object.keys(existingLocalStorageItems || {}).length,
                num_changes,
                realtimeCount: told.length,
                backlogCount,
            })
            if (told.length > 0) {
                announce(
                    thing,
                    notification,
                    {
                        message: noticeOf(told, itemLookup, isUser),
                        itemIds: [...new Set(told.map(change => change.id))],
                        firstAttemptAt: Date.now(),
                        attempts: 1,
                    },
                    'recent',
                )
            }
            if (olderRemovals.length && removal_status.notify) {
                // An install's summary has them while it's still to come
                getBacklogSummaryState()
                    .then(({ summarySent }) => {
                        if (summarySent) announceBacklog(`${olderRemovals.length} older`, 'removed', olderRemovals)
                    })
                    .catch(() => {})
            }
            if (backlogCount > 0) {
                console.log(
                    `Backlog for ${thing}: ${backlogCount} older changes collected (badge-only, no notification)`,
                )
            }
            if (num_changes === 0) {
                // No new changes this cycle — but retry any pending
                // notification from a prior cycle that may have silently
                // failed to display (e.g. install-time on Firefox Android).
                const unseen = getUnseenIDs_thing(thing, isUser, storage)
                getPendingNotification(notification)
                    .then(pending => {
                        if (!pending) return
                        // The user turned notifications off after this entry
                        // was queued, or has seen its items since (Mark all
                        // seen, a reveddit page), or an earlier version queued
                        // it without its words: drop it rather than retry.
                        // The badge still counts what's unseen.
                        if (
                            (!removal_status.notify && !lock_status.notify && !collapse_status.notify) ||
                            !pending.itemIds?.some(id => unseen.includes(id)) ||
                            !pending.message
                        ) {
                            clearPendingNotification(notification).catch(() => {})
                            return
                        }
                        const MAX_RETRY_ATTEMPTS = 5
                        if (pending.attempts >= MAX_RETRY_ATTEMPTS) return
                        const MIN_RETRY_DELAY_MS = 2 * 60 * 1000
                        if (Date.now() - pending.firstAttemptAt < MIN_RETRY_DELAY_MS) return
                        console.log(`Retrying pending notification for ${thing} (attempt ${pending.attempts + 1})`)
                        announce(thing, notification, { ...pending, attempts: pending.attempts + 1 }, 'retry')
                    })
                    .catch(() => {})
            }
            const toSave = fitStatusLists(
                {
                    [keys['removed']]: known_removed,
                    [keys['approved']]: known_approved,
                    [keys['locked']]: known_locked,
                    [keys['unlocked']]: known_unlocked,
                    ...(isUser && { [keys['collapsed']]: known_collapsed, [keys['orphaned']]: known_orphaned }),
                },
                storage,
                keys,
                // 100 entries come to about 5 KB, well inside one item
                { [keys['changes']]: changes.slice(-MAX_SYNC_STORAGE_CHANGES) },
            )
            await browser.storage.sync.set(toSave).catch(err => {
                // A refused save is otherwise silent, and the next check
                // announces its changes again (issue #15)
                const sizes = Object.entries(toSave)
                    .map(([key, value]) => `${key} ${syncItemBytes(key, value)}`)
                    .join(', ')
                dlog('cycle', `[reveddit] sync save refused (${String(err?.message || err)}): ${sizes}`)
            })
        })
        updateBadgeUnseenCount()
        console.log('[debug] addLocalStorageItems', {
            thing,
            isUser,
            keys: Object.keys(newLocalStorageItems),
            sample: Object.keys(newLocalStorageItems)
                .slice(0, 2)
                .map(k => ({
                    id: k,
                    t: newLocalStorageItems[k]?.t?.slice(0, 60),
                })),
        })
        if (checksCollapse) {
            threadPageDone = Promise.resolve(threadRead)
                .then(() => settleChecks(thing, itemLookup, liveForOthers, isSettled, isParentSettled))
                .catch(() => {})
        }
        return addLocalStorageItems(newLocalStorageItems, thing, isUser)
    })
}
// For tests
export const _checkForChanges_thing_byId = checkForChanges_thing_byId

// When each item's removal was last told. The changes are synced, so another
// computer may have told it.
const lastRemovals = (changes: any[] = []): Map<string, number> =>
    new Map(changes.filter(({ g }) => g === REMOVED).map(({ i, o }) => [i, o]))

const changeIsPreviouslyRecorded = (name: string, change_type: number | string, changes: any[]) => {
    for (const change of changes) {
        let change_obj = change
        if (!(change_obj instanceof ChangeForStorage)) {
            change_obj = new ChangeForStorage({ object: change })
        }
        if (change_obj.getID() === name && change_type === change_obj.g) {
            return true
        }
    }
    return false
}

// newLocalStorageItems operates as a return value
function markChanges(
    alert: TrackSide,
    normal: TrackSide,
    notify: boolean,
    {
        changes,
        itemLookup,
        newLocalStorageItems,
        isUser,
        subscribedFrom,
        existingLocalStorageItems,
        target_seen_count,
        oldestDateThreshold,
        skipConfirmationThreshold,
        takenDown,
    }: MarkChangesContext,
) {
    const { current: alert_current_list, type: alert_type, known: alert_known_hash } = alert
    const { current: normal_current_list, type: normal_type, known: normal_known_hash } = normal
    const alert_unseen_ids: string[] = [],
        normal_unseen_ids: string[] = [],
        alert_userDeleted_unseen_ids: string[] = [],
        now = Math.floor(Date.now() / 1000)
    // Changed after the extension saw the item the other way: on the normal
    // list before its removal or lock, on the alert list before its approval
    // or unlock. Not a record alone, which a removal trimmed from its list
    // still has (fitStatusLists): that one would be told again.
    const seenBefore = new Set<string>()
    // Removal and lock tracking share one record per item, and each keeps its
    // own counts there, so an item can be approved while it stays locked
    const [seen_key, alert_key] = alert_type === REMOVED ? (['n', 'r'] as const) : (['ln', 'lr'] as const)
    // Told here by Reddit's mark (m), and called reapproved since by another
    // computer. On a version before 0.0.6.5, that one can't see the mark, and
    // does so for as long as the removal stands: it's told again once a day. One
    // dated ahead of now, by that computer's clock, is just told too.
    const isJustTold = (name: string, record: LocalStorageItem) =>
        alert_type === REMOVED &&
        takenDown.has(name) &&
        !!record.m &&
        !record.getCount('r') &&
        now - (lastRemovals(changes).get(name) || 0) < TAKEDOWN_RETOLD_AFTER
    // With what this check has done so far: the removal pass runs first
    const currentRecord = (name: string) =>
        new LocalStorageItem({ object: newLocalStorageItems[name] || existingLocalStorageItems[name] })
    // A change's record holds the item as it is now, but for words Reddit has
    // taken down. This track's counts start over, and the other track's carry on,
    // the removal's with its mark.
    const changeRecord = (name: string) => {
        const had = currentRecord(name)
        const { n, r, m, ln, lr } = had
        const record = new LocalStorageItem({ item: itemLookup[name], observed_utc: now })
        // Someone else's item comes here only while it isn't removed, so what
        // it says then is its author's doing
        if (isUser) keepTakenWords(record, had, itemLookup[name])
        return Object.assign(record, alert_type === REMOVED ? { ln, lr } : { n, r, m })
    }

    alert_current_list.forEach(name => {
        const item = itemLookup[name]
        // 1. in the case of a non-userpage-tracked (isUser=false) removed comment, don't overwrite local storage b/c
        // if it were overwritten, body would appear on history page as [removed]
        // 2. in the case of userpage tracking (isUser=true), only need to save the text in local storage
        // when there is a change. user page lookup (itemLookup) will have original text, but for words
        // Reddit took down itself (keepTakenWords)
        const existingLocalStorageItem = existingLocalStorageItems[name]
        if (!isUser && !existingLocalStorageItem) {
            newLocalStorageItems[name] = new LocalStorageItem({ item: item, observed_utc: now })
        } else if (existingLocalStorageItem) {
            // reset seen_count so that items observed as approved/normal must be consecutively seen w/that state
            const newLocalStorageItem = currentRecord(name)
            if (name in alert_known_hash) {
                // Recorded already, so its alert count is never read: the
                // record is saved only when its seen count starts over, and
                // most checks of it write nothing. But a count begun here of
                // the person's own item, which another computer told first,
                // starts over too: a mark still kept here would go on with it
                // once that one tells it's back (isPastNotice, markStands,
                // own-pages.ts listedCard).
                const cutShort = alert_type === REMOVED && isUser && newLocalStorageItem.getCount('r') > 0
                if (newLocalStorageItem.getCount(seen_key) > 0 || cutShort) {
                    newLocalStorageItem.resetCount(seen_key)
                    if (cutShort) newLocalStorageItem.resetCount('r')
                    // One check that saw it live has taken this off (isJustTold)
                    if (alert_type === REMOVED && takenDown.has(name)) newLocalStorageItem.m = 1
                    newLocalStorageItems[name] = newLocalStorageItem
                }
            } else if (isJustTold(name, newLocalStorageItem)) {
                return
            } else {
                newLocalStorageItem.resetCount(seen_key)
                // Track how many consecutive times this item has been observed as removed or locked.
                // Only fire an alert after REMOVAL_CONFIRMATION_THRESHOLD consecutive observations,
                // which prevents false alerts from transient API failures or intermittent data.
                const alert_count = newLocalStorageItem.incrementCount(alert_key)
                // Whether by Reddit's own mark, as of this check (checkOwnListOnPages,
                // isJustTold)
                if (alert_type === REMOVED) {
                    if (takenDown.has(name)) newLocalStorageItem.m = 1
                    else delete newLocalStorageItem.m
                }
                newLocalStorageItems[name] = newLocalStorageItem
                if (!skipConfirmationThreshold && alert_count < REMOVAL_CONFIRMATION_THRESHOLD) {
                    return // skip this item — not yet confirmed
                }
            }
        }
        if (!(name in alert_known_hash) && !isTooOld(item.created_utc, oldestDateThreshold)) {
            // markUnseen is always true except when subscribing via a reddit (not reveddit) page to a new ID for 'other'
            // subscriptions. As long as the item is not 'removed', the current state is stored as 'seen' (unseen=false).
            // It is assumed that users subscribing from reveddit pages will already have seen all the current mod actions,
            // and users subscribing from a reddit page will already know about locked items
            let markUnseen = true
            if (
                (subscribedFrom === SUBSCRIBED_FROM_REDDIT && alert_type !== REMOVED) ||
                subscribedFrom === SUBSCRIBED_FROM_REVEDDIT
            ) {
                markUnseen = false
            }
            alert_known_hash[name] = new ItemForStorage(
                item.created_utc,
                markUnseen,
                isComment(item.name) && item.link_id ? item.link_id : undefined,
            )
            if (name in normal_known_hash) seenBefore.add(name)
            delete normal_known_hash[name]
            if (markUnseen) {
                let alert_type_var = alert_type
                if (alert_type === REMOVED && isUserDeletedItem(item)) {
                    alert_type_var = DELETED
                    alert_userDeleted_unseen_ids.push(name)
                } else {
                    alert_unseen_ids.push(name)
                }
                changes.push(new ChangeForStorage({ id: name, observed_utc: now, change_type: alert_type_var }))
            }
            if (isUser) {
                newLocalStorageItems[name] = changeRecord(name)
                if (alert_type === REMOVED && takenDown.has(name)) newLocalStorageItems[name].m = 1
            }
        }
        // A removal the item's own author view shows is marked so: when that
        // view stops showing it, it ends, even where nothing else can see the
        // item (readLookupResult). So is one told by Reddit's own mark on a
        // comment (m), which a listing that can't show the mark never ends
        // (known_takedown).
        if (alert_type === REMOVED && isUser && name in alert_known_hash) {
            if (authMarksRemoved(name, item)) alert_known_hash[name].a = 1
            if (takenDown.has(name)) alert_known_hash[name].m = 1
        }
    })
    normal_current_list.forEach(name => {
        const item = itemLookup[name]
        // save original text for all non-userpage-tracked items since comment text can disappear
        if (!isUser && !existingLocalStorageItems[name]) {
            newLocalStorageItems[name] = new LocalStorageItem({ item: item, observed_utc: now })
        }
        // Reset the confirmation count when item appears approved/normal,
        // so transient false alerts don't accumulate across separate incidents
        if (existingLocalStorageItems[name]) {
            const lsi = currentRecord(name)
            const marked = alert_type === REMOVED && !!lsi.m
            if (lsi.getCount(alert_key) > 0 || marked) {
                lsi.resetCount(alert_key)
                if (marked) delete lsi.m
                // Preserve this in newLocalStorageItems so it gets saved
                newLocalStorageItems[name] = lsi
            }
        }
        if (name in alert_known_hash) {
            const this_localStorageItem = currentRecord(name)
            // Track the seen count, aka 'observed same status' count
            // Doing so allows sending an alert only after N times a new status has been observed.
            // See: https://www.reddit.com/r/reveddit/comments/zc7tcm/reveddit_sending_repetitive_notifications/
            const seen_count = this_localStorageItem.incrementCount(seen_key)
            if (seen_count >= target_seen_count) {
                const change_is_previously_recorded = changeIsPreviouslyRecorded(name, normal_type, changes)
                // To prevent repeat notifications, whose non-deterministic cause I haven't yet figured out,
                // only notify about the second observed change in status back to 'normal' (approved/unlocked)
                // if a higher threshold of consecutive normal statuses has been observed
                if (!change_is_previously_recorded || seen_count >= TARGET_SEEN_COUNT_FOR_PREVIOUSLY_RECORDED_CHANGE) {
                    normal_known_hash[name] = new ItemForStorage(
                        item.created_utc,
                        true,
                        isComment(item.name) && item.link_id ? item.link_id : undefined,
                    )
                    delete alert_known_hash[name]

                    changes.push(
                        new ChangeForStorage({ id: name, observed_utc: now, change_type: normal_type, seen_count }),
                    )
                    normal_unseen_ids.push(name)
                    seenBefore.add(name)

                    // A removed followed item keeps its record, as above: the
                    // lookup's copy would show [removed] on the history page
                    newLocalStorageItems[name] =
                        isUser || !isRemovedItem(item) ? changeRecord(name) : this_localStorageItem
                } else {
                    newLocalStorageItems[name] = this_localStorageItem
                }
            } else {
                newLocalStorageItems[name] = this_localStorageItem
            }
        } else if (!isTooOld(item.created_utc, oldestDateThreshold)) {
            // This runs on every check, so it keeps the unseen flag: an
            // approval or unlock stays unseen until it's viewed
            normal_known_hash[name] = new ItemForStorage(
                item.created_utc,
                !!normal_known_hash[name]?.u,
                isComment(item.name) && item.link_id ? item.link_id : undefined,
            )
            // Cache the body on first observation. The authenticated view (itemLookup) is the
            // only place the original text is guaranteed to exist — once Reddit removes the
            // item, no public source can recover it.
            if (isUser && !existingLocalStorageItems[name]) {
                newLocalStorageItems[name] = new LocalStorageItem({ item: item, observed_utc: now })
            }
        }
    })
    const allUnseen: Told[] = [
        ...alert_unseen_ids.map(id => ({ id, type: alert_type })),
        ...alert_userDeleted_unseen_ids.map(id => ({ id, type: DELETED })),
        ...normal_unseen_ids.map(id => ({ id, type: normal_type })),
    ]
    const told: Told[] = []
    const backlog: string[] = []
    for (const change of allUnseen) {
        const created = itemLookup[change.id]?.created_utc
        if (created && now - created > BACKLOG_AGE_THRESHOLD_SECONDS && !seenBefore.has(change.id)) {
            backlog.push(change.id)
        } else if (notify) {
            told.push(change)
        }
    }
    return { num_changes: allUnseen.length, told, backlog } as MarkChangesResult
}

// Ids that the backlog notifications may announce — a type counts only when
// its notify setting (and track) is on; see getNotifyFlags in storage. An
// account counts here as it does on the icon.
export const getUnseenBacklogItemIds = (storage: Record<string, any>, signedIn?: string): string[] => {
    const now = Math.floor(Date.now() / 1000)
    const { removal: notifyRemoval, lock: notifyLock } = getNotifyFlags(storage.options || {})

    // One both removed and locked counts once
    const ids = new Set<string>()
    for (const { thing, isUser } of trackedThings(storage)) {
        if (!isCounted(storage, thing, isUser, signedIn)) continue
        const keys = getObjectNamesForThing(thing, isUser)
        const typesToCount: string[] = []
        if (notifyRemoval) typesToCount.push(keys['removed'])
        if (notifyLock) typesToCount.push(keys['locked'])

        for (const key of typesToCount) {
            const obj = storage[key] || {}
            for (const id of Object.keys(obj)) {
                const item = obj[id]
                if (item && item.u === true && item.c && now - item.c > BACKLOG_AGE_THRESHOLD_SECONDS) {
                    ids.add(id)
                }
            }
        }
    }
    return [...ids]
}

const announceBacklog = (count: string, typeText: string, itemIds: string[]) => {
    const id = 'backlog_summary'
    const title = PRODUCT_NAME
    const message = `${count} ${typeText} posts or comments found in your history. Click to review.`
    // Kept apart from accounts' notifications, which are named for the account
    createNotification({ notificationId: `reveddit:${id}`, title, message })
    return appendNotificationLog({ ts: Date.now(), id, title, message, itemIds, source: id }).catch(() => {})
}

// Old (backlog) content notifies in two phases: one notification as soon as the
// first backlog items are found after install, then a single follow-up summary
// after BACKLOG_SUMMARY_DELAY_MS covering only items gathered since that first
// notification. The ids announced in phase 1 are snapshotted because "unseen"
// (item.u) tracks whether the user has reviewed an item, not whether it was
// already announced — without the snapshot, an unreviewed backlog would be
// re-announced identically by the summary.
export const maybeFireBacklogSummary = async (storage: Record<string, any>): Promise<void> => {
    const state = await getBacklogSummaryState()
    if (state.summarySent) return
    if (state.installedAt == null) return

    const notifyFlags = getNotifyFlags(storage.options || {})
    // Notifications are off for every type: return before consuming either
    // one-shot phase marker, so a user who re-enables notifications later
    // still gets the backlog notice.
    if (!notifyFlags.removal && !notifyFlags.lock) return
    const typeText = [notifyFlags.removal ? 'removed' : '', notifyFlags.lock ? 'locked' : ''].filter(Boolean).join('/')

    // Not what a notification of its own told of: a change to an older item
    // after its first look (markChanges), or a recent one that has aged since
    const told = new Set((await getNotificationLog()).flatMap(entry => entry.itemIds || []))
    const { last_logged_in_user: signedIn } = await browser.storage.local.get({ last_logged_in_user: '' })
    const unseenBacklogIds = getUnseenBacklogItemIds(storage, signedIn as string).filter(id => !told.has(id))

    if (!state.initialBacklogNotified) {
        if (unseenBacklogIds.length === 0) return
        await markBacklogInitialNotified(unseenBacklogIds)
        // Logged in its turn, which this waits for
        await announceBacklog(`${unseenBacklogIds.length} older`, typeText, unseenBacklogIds)
        return
    }

    if (Date.now() - state.installedAt < BACKLOG_SUMMARY_DELAY_MS) return

    await markBacklogSummarySent()
    const alreadyNotified = new Set(state.initialNotifiedIds)
    const newIds = unseenBacklogIds.filter(id => !alreadyNotified.has(id))
    if (newIds.length === 0) return

    await announceBacklog(`${newIds.length} more older`, typeText, newIds)
}
