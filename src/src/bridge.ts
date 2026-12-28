// Typed reddit-data bridge: lets reveddit.com pages fetch public reddit JSON
// through the extension. The website's own transport is reddit's legacy JSONP
// support (it serves most pages that way with no extension installed); the
// bridge exists for the endpoints JSONP cannot serve (moderated_subreddits,
// user_data_by_account_ids, username_available, publicmodlogs, morechildren)
// and as the durable fallback if reddit removes JSONP. Background fetches run
// under host_permissions, so neither page CORS nor reddit's blocks on
// website-origin requests apply here.
//
// Reaches the page two ways, one handler: chrome.runtime.sendMessage from the
// page (externally_connectable, Chrome/Edge) and a window.postMessage relay in
// the content script (Firefox, which has no externally_connectable). The
// background checks who is asking on both (background.ts).
//
// The user's own monitoring always comes first:
// 1. While a monitoring cycle's requests run, bridge requests wait for it to
//    finish (BUSY_WAIT_MAX_MS at most); during the shared 429 backoff
//    (storage.ts) they are refused. The page then falls back to its own JSONP,
//    which spends the page's budget, not ours.
// 2. Requests serialize through one lane with spacing, and a rolling window
//    caps volume; the cap halves for an hour after any 429, mirroring
//    computeAbsentVerifyBudget.
// 3. A bridge 429 enters the same shared backoff via flagIfRateLimited: a hot
//    IP affects monitoring no matter who heated it, and the next cycle should
//    know.
// Every answer arrives inside the page's 10 s timeout (BRIDGE_DEADLINE_MS):
// an answer after it is thrown away, and its fetch would be wasted.
//
// Identity: the user's own reddit login. By 2026-10 reddit's edge answered
// every logged-out .json fetch from the extension with its 189 KB "network
// security" 403 page, in Chrome and Firefox alike, whatever cookies or headers
// it carried (the browser's loid alone had got through since 2026-09).
// Requests carrying the user's session still pass, so bridge fetches send the
// browser's reddit cookies, and without a login cookie (hasRedditLoginCookie)
// the bridge refuses with not_logged_in, which the website explains.
//
// The logged-in view is the user's, not the public's, and toPublicView turns
// it back into what logged-out visitors see:
// - Reddit shows authors their own removed items as if nothing happened. The
//   items the extension's own monitoring has confirmed removed are marked
//   removed, which costs no extra reddit requests. The user's other own items
//   carry reveddit_unverified unless monitoring's last pass saw them in the
//   logged-out view, since only that can tell (the website can say so).
// - Moderators see removed items in their subreddits with the text intact and
//   removed: true or banned_by (the remover) set, verified 2026-10-17 on
//   r/pushshift; spam marks spam-filter removals.
// - Fields that only a logged-in viewer gets (votes, saves, reports, the
//   viewer's standing in a subreddit) are set to their logged-out values.
// - Items by authors who blocked the user read [unavailable]; they carry
//   reveddit_viewer_blocked, so they aren't taken for removals.
// - Private communities' items are left out, and a private community's about
//   or thread is answered 403, as reddit does logged out.
// - While monitoring finds the user's own profile missing from the logged-out
//   view (the shadowban signature, lookup-status.ts), the bridge answers 404 for
//   it, as reddit does logged out. The page that tells the user of it asks with
//   own: true (0.0.6.6) for the items they alone can see.
// The same own: true gets two things more, on the user's own lists alone: the
// words of what was removed (reveddit_own_body, reveddit_own_selftext), beside
// [removed], and reveddit_collapsed on comments found collapsed for others, with
// when that was (reveddit_collapsed_utc, 0.0.6.7).
// They are fields of their own, so a page that doesn't know them shows what it
// always did. They go to the page in this browser and to no server. A thread
// there gets the words of the user's own removed comments too, by a question of
// its own that needs no request (answerOwnWords).
// Monitoring's own public-view fetches stay logged out.
//
// A reveddit.com tab in a Firefox private window reads with its own login
// instead (tab-login.ts), whose account, asked of reddit, is the user here.
// Nothing such a read does is saved: its log lines go to the console only, and
// a 429 starts a backoff of its own, kept in memory. Container tabs are refused
// (background.ts).

import browser from 'webextension-polyfill'
import {
    getCollapseStatus,
    getLocalStorageItems,
    getRateLimitBackoffRemainingMs,
    getMsSinceLastRateLimitHit,
    getObjectNamesForThing,
    getPublicLiveKey,
    OWN_ITEMS_CHECK_KEY,
    RATE_LIMIT_BASE_MS,
} from './storage'
import { flagIfRateLimited, RECENT_RATE_LIMIT_WINDOW_MS, readLocal, isFresh } from './request-gates'
import { getHiddenAccount, isPublicProfileUnavailable } from './lookup-status'
import { isCycleInFlight } from './monitoring'
import {
    ChangeForStorage,
    COLLAPSED,
    getFullIDsFromPath,
    isPlaceholderText,
    isRemovedInModView,
    isTitleStandIn,
    isViewerBlockedItem,
} from './common'
import { dlog, consoleOnly } from './diaglog'
import { isCollapseCheckOff } from './remote-pauses'
import { getPublicModlogsFeed } from './bridge-config'
import { fetchLoggedIn, isBlockPage, withDeadline } from './logged-in-fetch'
import { isViewerConnecting, hasRedditLoginCookie, inIncognitoContext } from './viewer'
import { fetchAsTab, tabLoginName, TabLogin } from './tab-login'

const www_reddit = 'https://www.reddit.com'

// A user's listings and abouts, as the website requests them: the overview
// (/user/<name>/.json, normalized below to /user/<name>.json), a tab, the
// about, the moderated subreddits. Group 1 is the name.
const USER_PATH =
    /^\/user\/([\w-]{1,30})(?:\.json|\/(?:comments|submitted|overview|gilded|about|moderated_subreddits)\.json)$/

// Public JSON the website is allowed to request — a closed list, not a URL
// proxy. Anything else (including any non-reddit host) is refused.
const ALLOWED_PATHS = [
    /^\/api\/info\.json$/,
    /^\/api\/morechildren\.json$/,
    /^\/api\/username_available\.json$/,
    /^\/api\/user_data_by_account_ids\.json$/,
    /^\/search\.json$/,
    /^\/comments\/[a-z0-9]{1,20}\.json$/,
    /^\/r\/[\w+.-]{1,60}\/(new|hot|top|rising|controversial)\.json$/,
    /^\/r\/[\w+.-]{1,60}\/comments(\/[a-z0-9]{1,20})?\.json$/,
    /^\/r\/[\w+.-]{1,60}\/about\.json$/,
    /^\/r\/[\w+.-]{1,60}\/about\/(log|spam)\.json$/,
    /^\/r\/[\w+.-]{1,60}\/search\.json$/,
    USER_PATH,
]

// Listings whose content depends on who is logged in: /user/me is the viewer,
// r/mod the subreddits they moderate, r/friends their friends' posts
const VIEWER_USER = /^\/user\/me(\/|\.json$)/i
const VIEWER_SUBREDDITS = new Set(['mod', 'friends'])

// null = refused. Returns the normalized URL string to fetch.
export const validateBridgeUrl = (raw: any): string | null => {
    let u: URL
    try {
        u = new URL(String(raw))
    } catch {
        return null
    }
    if (u.protocol !== 'https:' || u.hostname !== 'www.reddit.com') {
        return null
    }
    // the website uses both the '/.json' and '.json' forms
    const path = u.pathname.replace(/\/{2,}/g, '/').replace(/\/\.json$/, '.json')
    if (!ALLOWED_PATHS.some(re => re.test(path))) {
        return null
    }
    if (VIEWER_USER.test(path)) {
        return null
    }
    const subreddits = path.match(/^\/r\/([^/]+)\//)?.[1]
    if (subreddits && subreddits.split('+').some(name => VIEWER_SUBREDDITS.has(name.toLowerCase()))) {
        return null
    }
    // A mod log or spam queue only as reddit publishes it: the publicmodlogs
    // feed, under its one token. Any other feed, or a second feed or user
    // parameter reddit might read instead, would let the user's login read a
    // log they moderate.
    if (/\/about\/(log|spam)\.json$/.test(path)) {
        const feeds = u.searchParams.getAll('feed')
        const users = u.searchParams.getAll('user')
        if (
            feeds.length !== 1 ||
            users.length !== 1 ||
            users[0] !== 'publicmodlogs' ||
            feeds[0] !== getPublicModlogsFeed()
        ) {
            return null
        }
    }
    u.pathname = path
    u.searchParams.delete('jsonp')
    return www_reddit + u.pathname + u.search
}

// The account the bridge's cookies belong to, as the last check found it, or the
// first Reddit page since a switch of accounts (background.ts notePageLogin)
const getLoggedInUser = async (): Promise<string> => {
    try {
        const local = (await browser.storage.local.get({ last_logged_in_user: '' })) as any
        return String(local.last_logged_in_user || '')
    } catch {
        return ''
    }
}

// Only a pass this recent counts as having seen an item live
const PUBLIC_LIVE_MAX_AGE_MS = 2 * 3600 * 1000

interface PublicViewContext {
    // Fullnames monitoring has confirmed removed
    knownRemoved: Set<string>
    // The logged-in user, lowercased; '' when unknown
    me: string
    // The user's items monitoring's last pass saw in the logged-out view
    verifiedLive: Set<string>
    // On a list of the user's own that asked for more (own: true): their
    // comments found collapsed for others, each with when, in seconds, or 0 where
    // the changes kept no longer say. Missing on any other.
    ownCollapsed?: Map<string, number>
}

// current: me is the browser's logged-in account, whose lists monitoring keeps
// up to date. A private window signed in as another account isn't. ownList: a
// list of theirs whose page asked for what only they see of it.
const getPublicViewContext = async (me: string, current = true, ownList = false): Promise<PublicViewContext> => {
    const context: PublicViewContext = {
        knownRemoved: new Set(),
        me: me.toLowerCase(),
        verifiedLive: new Set(),
        ...(ownList && { ownCollapsed: new Map<string, number>() }),
    }
    try {
        // The logged-in account's removed hash is the one monitoring keeps
        // current; other subscribed accounts' hashes go stale while it's
        // logged in as someone else, and an item approved since would read
        // removed. Followed items ('other') are checked whoever is logged in.
        const keys = [getObjectNamesForThing('other', false).removed]
        const own = getObjectNamesForThing(me, true)
        if (me && current) {
            keys.push(own.removed)
        }
        const withCollapsed = me && current && context.ownCollapsed
        const stored = (await browser.storage.sync.get([
            ...keys,
            ...(withCollapsed ? [own.collapsed, own.changes, 'options'] : []),
        ])) as Record<string, any>
        keys.forEach(key => Object.keys(stored[key] || {}).forEach(id => context.knownRemoved.add(id)))
        // Each was seen collapsed once, in its first two days, and isn't read
        // again. None is passed on while the check is off, by the person's choice
        // or by the remote switch, which is for when it finds what isn't so.
        if (withCollapsed && getCollapseStatus(stored.options).track && !(await isCollapseCheckOff())) {
            Object.keys(stored[own.collapsed] || {}).forEach(id => withCollapsed.set(id, 0))
            const changes: ChangeForStorage[] = stored[own.changes] || []
            for (const { i: id, o: observed_utc, g: change_type } of changes) {
                if (id && observed_utc && change_type === COLLAPSED && withCollapsed.has(id)) {
                    withCollapsed.set(id, observed_utc)
                }
            }
        }
        if (me) {
            const liveKey = getPublicLiveKey(me)
            const live: any = await readLocal(liveKey, null)
            if (Array.isArray(live?.ids) && isFresh(Number(live?.t), PUBLIC_LIVE_MAX_AGE_MS, Date.now())) {
                live.ids.forEach((id: string) => context.verifiedLive.add(id))
            }
        }
    } catch {
        // storage unreadable: nothing known
    }
    return context
}

const REMOVED_BODY_HTML = '&lt;div class="md"&gt;&lt;p&gt;[removed]&lt;/p&gt;\n&lt;/div&gt;'
const REMOVED_SELFTEXT_HTML = '&lt;!-- SC_OFF --&gt;' + REMOVED_BODY_HTML + '&lt;!-- SC_ON --&gt;'

// A removed comment's author as logged-out JSON hides it: [deleted], with no
// account id, flair or badges (a moderator's view keeps them all)
const REMOVED_COMMENT_AUTHOR_FIELDS = /^author_(?:fullname|flair_\w+|premium|patreon_flair|cakeday)$/

// One item rewritten to what logged-out visitors see, in the shape the
// website reads (its utils.tsx commentIsRemoved and itemIsRemovedOrDeleted).
// Items their authors deleted already read [deleted] in every view and are
// left alone. So are comments reddit removed, which others see as
// "[ Removed by Reddit ]" with the author kept (archived copies): the website
// reads that as reddit's removal, not a moderator's.
const markPubliclyRemoved = (kind: string, item: any) => {
    if (kind === 't1') {
        if (!isPlaceholderText(item.body ?? '')) {
            item.body = '[removed]'
            item.author = '[deleted]'
            if ('body_html' in item) {
                item.body_html = REMOVED_BODY_HTML
            }
            for (const key of Object.keys(item)) {
                if (REMOVED_COMMENT_AUTHOR_FIELDS.test(key)) {
                    delete item[key]
                }
            }
            if ('is_submitter' in item) {
                item.is_submitter = false
            }
        }
    } else if (item.author !== '[deleted]') {
        item.is_robot_indexable = false
        if (item.is_self) {
            item.selftext = '[removed]'
            if ('selftext_html' in item) {
                item.selftext_html = REMOVED_SELFTEXT_HTML
            }
        }
    }
}

// The user's own item on their own list, with what only they see of it (see the
// top). Before markPubliclyRemoved, which writes over the words. What Reddit
// itself removed has none: its author reads "[ Removed by Reddit ]" too.
const addOwnView = (kind: string, item: any, isRemoved: boolean, collapsed: Map<string, number>) => {
    const [field, words] = kind === 't1' ? ['body', item.body] : ['selftext', item.selftext]
    if (isRemoved && typeof words === 'string' && words && !isPlaceholderText(words)) {
        item['reveddit_own_' + field] = words
    }
    const seenCollapsed = collapsed.get(item.name)
    if (seenCollapsed !== undefined) {
        item.reveddit_collapsed = true
        if (seenCollapsed) item.reveddit_collapsed_utc = seenCollapsed
    }
}

// Fields only a logged-in viewer gets, with the values logged-out JSON has.
// Read after the removal check: moderators' removed/spam/banned_by are what
// isRemovedInModView reads.
const LOGGED_OUT_VALUES: Record<string, any> = {
    // the logged-in session's anti-forgery token
    modhash: '',
    likes: null,
    saved: false,
    hidden: false,
    visited: false,
    removed_by: null,
    is_friend: false,
    is_blocked: false,
    author_is_blocked: false,
    can_mod_post: false,
    mod_reports: [],
    user_reports: [],
    num_reports: null,
    report_reasons: null,
    banned_by: null,
    banned_at_utc: null,
    approved_by: null,
    approved_at_utc: null,
    mod_note: null,
    mod_reason_by: null,
    mod_reason_title: null,
    user_is_banned: null,
    user_is_moderator: null,
    user_is_subscriber: null,
    user_is_contributor: null,
    user_is_muted: null,
    user_has_favorited: null,
    user_can_flair_in_sr: null,
    user_flair_enabled_in_sr: null,
    user_sr_flair_enabled: null,
    user_sr_theme_enabled: null,
    user_flair_text: null,
    user_flair_css_class: null,
    user_flair_richtext: [],
    user_flair_template_id: null,
    user_flair_background_color: null,
    user_flair_text_color: null,
}
// What reddit adds to the logged-in account's own about (its identity:
// inbox, subscriptions, settings), absent from what anyone else sees
const OWN_ACCOUNT_ONLY = [
    'has_mail',
    'has_mod_mail',
    'inbox_count',
    'new_modmail_exists',
    'coins',
    'gold_creddits',
    'gold_expiration',
    'has_gold_subscription',
    'has_subscribed_to_premium',
    'has_android_subscription',
    'has_ios_subscription',
    'has_paypal_subscription',
    'has_stripe_subscription',
    'has_external_account',
    'password_set',
    'force_password_reset',
    'can_create_subreddit',
    'can_edit_name',
    'linked_identities',
    'num_friends',
    'oauth_client_id',
    'features',
    'in_beta',
    'in_chat',
    'in_redesign_beta',
    'has_visited_new_profile',
    'suspension_expiration_utc',
    'email',
]
// Settings and onboarding flags; pref_show_snoovatar is public
const OWN_ACCOUNT_PREFIX = /^(?:seen_|pref_(?!show_snoovatar$))/

// Moderator-only fields, absent from logged-out JSON
const MODERATOR_ONLY = [
    'removed',
    'approved',
    'spam',
    'ignore_reports',
    'mod_reports_dismissed',
    'user_reports_dismissed',
]

const resetViewerFields = (data: any) => {
    for (const key of Object.keys(LOGGED_OUT_VALUES)) {
        if (key in data) {
            const value = LOGGED_OUT_VALUES[key]
            data[key] = Array.isArray(value) ? [] : value
        }
    }
    for (const key of MODERATOR_ONLY) {
        delete data[key]
    }
}

// Communities only their members can read: logged out, reddit answers 403
// for them and leaves their items out of listings. (Quarantined ones are
// readable logged out with the opt-in, which reveddit gets.)
const MEMBERS_ONLY_SUBREDDIT_TYPES = new Set(['private', 'employees_only'])
const isMembersOnly = (data: any): boolean => MEMBERS_ONLY_SUBREDDIT_TYPES.has(data?.subreddit_type)

// An answer that is wholly a members-only community's: its about, or a
// thread whose post is in one. The bridge answers those as reddit does
// logged out.
const isMembersOnlyAnswer = (json: any): boolean =>
    (json?.kind === 't5' && isMembersOnly(json.data)) ||
    (Array.isArray(json) && json[0]?.kind === 'Listing' && isMembersOnly(json[0].data?.children?.[0]?.data))
const MEMBERS_ONLY_ANSWER = { reason: 'private', message: 'Forbidden', error: 403 }

// The logged-in view rewritten to the public one (see the top). Walks the
// shapes the allowlisted endpoints return: listings, a thread's [post,
// comments] pair, nested replies, crossposts' parents, morechildren's
// json.data.things, subreddit and account abouts, and moderated_subreddits'
// plain array.
export const toPublicView = (json: any, context: PublicViewContext): any => {
    const visit = (node: any): void => {
        if (!node || typeof node !== 'object') {
            return
        }
        if (Array.isArray(node)) {
            node.forEach(visit)
            return
        }
        const data = node.data
        if ((node.kind === 't1' || node.kind === 't3') && data && typeof data === 'object') {
            const isRemoved = context.knownRemoved.has(data.name) || isRemovedInModView(data)
            const isOwn = Boolean(context.me) && String(data.author || '').toLowerCase() === context.me
            if (isOwn && context.ownCollapsed) {
                addOwnView(node.kind, data, isRemoved, context.ownCollapsed)
            }
            if (isRemoved) {
                markPubliclyRemoved(node.kind, data)
            } else if (isOwn && !context.verifiedLive.has(data.name)) {
                data.reveddit_unverified = true
            }
            if (isViewerBlockedItem(data)) {
                data.reveddit_viewer_blocked = true
            }
            resetViewerFields(data)
            visit(data.replies)
            // A crosspost carries its parent posts whole, without a kind
            if (Array.isArray(data.crosspost_parent_list)) {
                data.crosspost_parent_list = data.crosspost_parent_list.filter((parent: any) => !isMembersOnly(parent))
                data.crosspost_parent_list.forEach((parent: any) => visit({ kind: 't3', data: parent }))
            }
        } else if (node.kind === 't2' && data && typeof data === 'object') {
            resetViewerFields(data)
            // The account's profile subreddit: whether the viewer follows,
            // moderates or is banned from it
            if (data.subreddit && typeof data.subreddit === 'object') {
                resetViewerFields(data.subreddit)
            }
            for (const key of Object.keys(data)) {
                if (OWN_ACCOUNT_ONLY.includes(key) || OWN_ACCOUNT_PREFIX.test(key)) {
                    delete data[key]
                }
            }
        } else if (node.kind === 't5' && data && typeof data === 'object') {
            resetViewerFields(data)
        } else if (node.kind === 'Listing') {
            if (data && typeof data === 'object' && 'modhash' in data) {
                data.modhash = ''
            }
            if (Array.isArray(data?.children)) {
                data.children = data.children.filter((child: any) => !isMembersOnly(child?.data))
            }
            visit(data?.children)
        } else if (node.kind === 'ModeratedList' && Array.isArray(data)) {
            node.data = data.filter(entry => !isMembersOnly(entry))
            node.data.forEach((entry: any) => entry && typeof entry === 'object' && resetViewerFields(entry))
        } else if (Array.isArray(node.json?.data?.things)) {
            node.json.data.things = node.json.data.things.filter((thing: any) => !isMembersOnly(thing?.data))
            visit(node.json.data.things)
        }
    }
    visit(json)
    return json
}

const BRIDGE_WINDOW_MS = 10 * 60 * 1000
const BRIDGE_MAX_PER_WINDOW = 100
const BRIDGE_SPACING_MS = 300

export const computeBridgeBudget = (msSinceLastRateLimitHit: number | null): number =>
    msSinceLastRateLimitHit !== null && msSinceLastRateLimitHit < RECENT_RATE_LIMIT_WINDOW_MS
        ? Math.floor(BRIDGE_MAX_PER_WINDOW / 2)
        : BRIDGE_MAX_PER_WINDOW

// A monitoring cycle takes seconds (about 6 s in a 2026-10-17 Firefox log).
// Waiting it out beats refusing at once, which made the page sit out a flat
// 15 s before its one retry. Every request answers within BRIDGE_DEADLINE_MS
// of arriving, inside the page's 10 s timeout (website bridge.ts
// BRIDGE_TIMEOUT_MS), and starts no fetch with less than MIN_FETCH_MS left.
const BRIDGE_DEADLINE_MS = 9000
const MIN_FETCH_MS = 2000
const BUSY_WAIT_MAX_MS = 6000
const BUSY_POLL_MS = 250
const BUSY_RETRY_AFTER_MS = 5000

// Resolves true once isBusy() turns false, or false when maxMs runs out first
export const waitUntilIdle = async (isBusy: () => boolean, maxMs: number, pollMs: number): Promise<boolean> => {
    const deadline = Date.now() + maxMs
    while (isBusy()) {
        if (Date.now() >= deadline) {
            return false
        }
        await new Promise(resolve => setTimeout(resolve, pollMs))
    }
    return true
}

let recentTimes: number[] = []
// single-lane serialization with spacing between fetches
let lane: Promise<void> = Promise.resolve()

interface BridgeResponse {
    ok: boolean
    status: number
    data?: any
    error?: string
    retryAfterMs?: number
    // Fetched with the user's login and rewritten to the public view (above)
    view?: 'logged_in'
}

const busy = (): BridgeResponse => ({ ok: false, status: 0, error: 'busy', retryAfterMs: BUSY_RETRY_AFTER_MS })

// The user's own listings and abouts, under /user/<name>
const ownProfileUser = (url: string, me: string): boolean => {
    const name = new URL(url).pathname.match(USER_PATH)?.[1]
    return Boolean(me && name && name.toLowerCase() === me.toLowerCase())
}

// The account a reveddit.com page may be told of: the one monitoring knows,
// while the browser is signed in to reddit. The name stays stored after a
// sign-out, and whoever uses the browser then may be someone else.
// otherIdentity: a private window's or a container's tab, whose account isn't
// the stored one.
const accountToTell = async (otherIdentity: boolean) =>
    otherIdentity || inIncognitoContext() || !(await hasRedditLoginCookie()) ? '' : await getLoggedInUser()

// Whether the user page reveddit.com is about to load is the visitor's own
// (0.0.6.6), so that it reads that one here even when it has an API key, which
// can't tell what was removed, and doesn't take a page whose removals a
// moderator sees for the moderator's own. From what monitoring stored, with no
// request to reddit. It never names the account: a page that knows a name gets
// yes or no, as that person's items here already say (reveddit_unverified),
// and with nobody signed in it's told neither. While others can't see the
// account, hiddenSince says since when (ms), and suspended (0.0.6.8) that it's
// because Reddit suspended it, or unsure (0.0.6.9) that it may be, as Reddit didn't
// say. unchecked (0.0.6.8): no check has read their items
// since they signed in, so no mark on one says nothing of it.
export const answerOwnPage = async (user: any, otherIdentity: boolean) => {
    if (typeof user !== 'string' || !/^[\w-]{1,30}$/.test(user)) {
        return { ok: false, error: 'bad_request' }
    }
    const me = await accountToTell(otherIdentity)
    if (!me) {
        return { ok: true, own: 'unknown' }
    }
    if (me.toLowerCase() !== user.toLowerCase()) {
        return { ok: true, own: 'no' }
    }
    const check: any = await readLocal(OWN_ITEMS_CHECK_KEY, null)
    const isChecked = !!check?.ok && String(check.user).toLowerCase() === me.toLowerCase()
    return { ok: true, own: 'yes', ...(await getHiddenAccount(me)), ...(!isChecked && { unchecked: true }) }
}

// As many as the site asks about at once, for the copies too (archive-messages.ts)
const MAX_OWN_WORDS_IDS = 500
const ITEM_NAME = /^t[13]_[a-z0-9]{1,13}$/

// The words of the user's own removed comments, and of their removed post, for
// the reveddit.com thread that shows them as [removed] (0.0.6.6). From what
// monitoring stored, with no request to reddit, whichever way the page read the
// thread. Of the names asked about, only the user's own, only while monitoring
// has them as removed, and only in the thread at the page's address (url). That's no
// wall against a script on the site, which could change the address first, or ask
// answerOwnPage about any name. The answer names the account only along with its
// words, as the page shows who wrote them. What Reddit's own staff took down is
// among them where its record kept the words (monitoring.ts keepTakenWords), as in
// History. A record of their notice alone gives none.
export const answerOwnWords = async (ids: any, { url, otherIdentity }: { url: string; otherIdentity: boolean }) => {
    if (
        !Array.isArray(ids) ||
        !ids.length ||
        ids.length > MAX_OWN_WORDS_IDS ||
        !ids.every(id => typeof id === 'string' && ITEM_NAME.test(id))
    ) {
        return { ok: false, error: 'bad_request' }
    }
    const none = { ok: true, words: {} }
    let path = ''
    try {
        path = new URL(url).pathname.toLowerCase()
    } catch {
        // no address, no thread
    }
    const [thread] = getFullIDsFromPath(path)
    const me = thread ? await accountToTell(otherIdentity) : ''
    if (!me) {
        return none
    }
    const { removed } = getObjectNamesForThing(me, true)
    const [records, known]: Record<string, any>[] = await Promise.all([
        getLocalStorageItems(me, true) as Promise<Record<string, any>>,
        browser.storage.sync.get({ [removed]: {} }).then((stored: any) => stored[removed] as Record<string, any>),
    ]).catch(() => [{}, {}])
    const words: Record<string, { body: string } | { title: string; selftext: string }> = {}
    for (const id of new Set<string>(ids)) {
        const record = records[id]
        // Removed at the last check, though not told of yet, or too long ago
        // for the list of known removals
        const isRemoved = record && (id in known || record.r > 0)
        const isComment = id.startsWith('t1_')
        if (!isRemoved || !record.t || isTitleStandIn(record.t) || (isComment ? record.p : id) !== thread) {
            continue
        }
        words[id] = isComment
            ? { body: record.t }
            : { title: record.t, selftext: isPlaceholderText(record.b) ? '' : record.b || '' }
    }
    return Object.keys(words).length ? { ok: true, author: me, words } : none
}

// A bridge 429 must enter the shared backoff; monitoring's next cycle needs to
// know the IP is hot (message shape matters, see flagIfRateLimited). Other
// statuses are about one resource and leave the user's warning alone. A
// private window's reads store nothing, so theirs starts a backoff of their
// own instead, in memory, as long as the shared one's first.
let privateBackoffUntil = 0
const noteRateLimited = (tab?: TabLogin) => {
    if (tab) {
        privateBackoffUntil = Date.now() + RATE_LIMIT_BASE_MS
    } else {
        flagIfRateLimited(new Error('www.reddit.com request failed: 429'))
    }
}

// tab: a Firefox private window's own login (tab-login.ts)
export const handleBridgeFetch = async (request: any, tab?: TabLogin): Promise<BridgeResponse> => {
    const deadline = Date.now() + BRIDGE_DEADLINE_MS
    const log = tab ? consoleOnly : dlog
    const url = validateBridgeUrl(request?.url)
    if (!url) {
        return { ok: false, status: 0, error: 'invalid url' }
    }
    // A second account is signing in (viewer.ts): the browser's login isn't
    // the user's for that minute
    if (await isViewerConnecting()) {
        return busy()
    }
    // Before any wait: someone logged out shouldn't wait to be told so
    if (!(await hasRedditLoginCookie(tab?.storeId))) {
        return { ok: false, status: 0, error: 'not_logged_in' }
    }
    // Before the backoff check: a cycle that ends in a 429 starts one
    if (isCycleInFlight()) {
        const waitStart = Date.now()
        const maxWait = Math.min(BUSY_WAIT_MAX_MS, deadline - Date.now() - MIN_FETCH_MS)
        const idle = await waitUntilIdle(isCycleInFlight, maxWait, BUSY_POLL_MS)
        log(
            'bridge',
            `[reveddit] bridge: ${idle ? 'waited' : 'gave up after'} ${Date.now() - waitStart}ms for a monitoring cycle`,
        )
        if (!idle) {
            return busy()
        }
    }
    const backoffMs = Math.max(await getRateLimitBackoffRemainingMs(), tab ? privateBackoffUntil - Date.now() : 0)
    if (backoffMs > 0) {
        log('bridge', `[reveddit] bridge: refusing during rate-limit backoff (${Math.ceil(backoffMs / 1000)}s left)`)
        return { ok: false, status: 0, error: 'rate_limited', retryAfterMs: backoffMs }
    }
    const now = Date.now()
    recentTimes = recentTimes.filter(t => now - t < BRIDGE_WINDOW_MS)
    const budget = computeBridgeBudget(await getMsSinceLastRateLimitHit())
    if (recentTimes.length >= budget) {
        log('bridge', `[reveddit] bridge: window budget exhausted (${budget}/${BRIDGE_WINDOW_MS / 60000}min)`)
        return { ok: false, status: 0, error: 'budget_exhausted', retryAfterMs: 60 * 1000 }
    }
    // Whose view reddit answers with: the user's, as monitoring last saw it, or
    // a private window's own login's, which reddit is asked for
    let me = await getLoggedInUser()
    let current = true
    if (tab) {
        // me.json is a request too. Reads that came at once share its answer,
        // and only the one that asked enters a 429 in the backoff.
        let asked = false
        const who = await tabLoginName(tab, deadline - Date.now(), () => {
            asked = true
            recentTimes.push(Date.now())
        })
        if (asked && who.status === 429) {
            noteRateLimited(tab)
        }
        if (who.name === undefined) {
            log('bridge', `[reveddit] bridge: a private window's login unconfirmed (me.json -> ${who.status})`)
            return { ok: false, status: who.status, error: 'login_unconfirmed' }
        }
        if (!who.name) {
            return { ok: false, status: 0, error: 'not_logged_in' }
        }
        current = who.name.toLowerCase() === me.toLowerCase()
        me = who.name
    }
    const isOwnList = ownProfileUser(url, me)
    const asksAsOwner = request?.own === true
    if (!asksAsOwner && isOwnList && (await isPublicProfileUnavailable(me))) {
        return { ok: false, status: 404 }
    }
    recentTimes.push(now)
    const run = lane.then(async (): Promise<BridgeResponse> => {
        // Queued behind other requests past the point an answer could arrive in
        // time, or while a second account began signing in
        if (deadline - Date.now() < MIN_FETCH_MS || (await isViewerConnecting())) {
            return busy()
        }
        return withDeadline(deadline - Date.now(), async signal => {
            try {
                const { response: r, blockPage } = tab
                    ? await fetchAsTab(url, tab, signal).then(response => ({
                          response,
                          blockPage: isBlockPage(response),
                      }))
                    : await fetchLoggedIn(url, {
                          signal,
                          canRetry: () => deadline - Date.now() >= MIN_FETCH_MS,
                          // the retry is a request too
                          onRetry: () => recentTimes.push(Date.now()),
                          onSwitched: (blocked, answered, status) =>
                              log(
                                  'bridge',
                                  `[reveddit] bridge: block page in cache mode ${blocked}, ${answered} got through (${status})`,
                              ),
                      })
                if (!r.ok) {
                    log(
                        'bridge',
                        `[reveddit] bridge: ${url.split('?')[0]} -> ${r.status}${blockPage ? ' (block page)' : ''}`,
                    )
                    if (r.status === 429) {
                        noteRateLimited(tab)
                    }
                    return { ok: false, status: r.status, data: null }
                }
                const json = await r.json()
                if (isMembersOnlyAnswer(json)) {
                    log('bridge', `[reveddit] bridge: ${url.split('?')[0]} -> members-only community, answered 403`)
                    return { ok: false, status: 403, data: MEMBERS_ONLY_ANSWER }
                }
                return {
                    ok: true,
                    status: r.status,
                    data: toPublicView(json, await getPublicViewContext(me, current, isOwnList && asksAsOwner)),
                    view: 'logged_in',
                }
            } catch (err: any) {
                return { ok: false, status: 0, error: signal.aborted ? 'timeout' : String(err?.message || err) }
            }
        })
    })
    lane = run
        .then(
            () => undefined,
            () => undefined,
        )
        .then(() => new Promise<void>(resolve => setTimeout(resolve, BRIDGE_SPACING_MS)))
    try {
        return await run
    } catch (err: any) {
        return { ok: false, status: 0, error: String(err?.message || err) }
    }
}
