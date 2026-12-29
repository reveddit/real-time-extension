// Remote news feed + remote options fetched from reveddit.com. Lets us push
// messages — and adjust detection behavior — on installed extensions without
// shipping a new version (a store republish can take days). The feed starts
// empty; when messages are added, the popup renders them in a banner.

import { dlog } from './diaglog'
import { sanitizeChallengeConfig, setChallengeConfig, ChallengeConfig } from './challenge-config'
import { sanitizeMarkupConfig, setMarkupConfig, MarkupConfig } from './markup-config'
import { sanitizeLoginWallConfig, setLoginWallConfig, LoginWallConfig } from './login-wall-config'
import { sanitizeWwwRouteOrder, WwwRouteOrderOption } from './www-routes'
import { sanitizePublicModlogsFeed, setPublicModlogsFeed } from './bridge-config'
import { sanitizeNameList } from './name-list'

const NEWS_URL = 'https://www.reveddit.com/extension-news.json'
export const NEWS_CACHE_KEY = 'news_cache'
const NEWS_READ_IDS_KEY = 'news_read_ids'
// Hourly, so a newly published version is noticed within the hour
// (requestStoreUpdateIfBehind, Chrome and Edge) and remote options reach every
// build within the hour. The feed is a small static file behind Cloudflare.
const MIN_FETCH_INTERVAL_MS = 60 * 60 * 1000
// After a failed fetch, so a feed outage doesn't mean a retry every minute
export const FAILED_FETCH_RETRY_MS = 10 * 60 * 1000
export const NEWS_FETCH_FAILED_AT_KEY = 'news_fetch_failed_at'

export interface NewsMessage {
    id: string
    published_utc: number
    title: string
    body_markdown: string
    severity?: 'info' | 'warning' | 'success'
    // Optional version targeting: the message only shows to installs inside
    // the range, so e.g. a "you're stuck on an old version" notice never
    // nags people who already updated.
    min_version?: string
    max_version?: string
    // Which shows first when several are unread: the higher number, then the
    // newer. Without one, 0. It only orders; nothing is hidden by it.
    priority?: number
    // A picture beside the title, to tell the extension or site a message is
    // about from the rest: a small PNG written into the feed as a data: URL,
    // so showing it asks no other site for anything (see isNewsIcon)
    icon?: string
}

// Remote options: an optional "options" block in the same JSON. Each mechanism
// switch is three-state — 'auto' (compiled default decides), 'on' (force-enable),
// 'off' (force-disable). Anything missing or malformed resolves to 'auto', so a
// feed outage or bad edit can never break detection.
type RemoteMechanismState = 'auto' | 'on' | 'off'
interface RemoteOptions {
    mechanisms: Record<string, RemoteMechanismState>
    // Solver inputs for the logged-out challenge page (challenge-config.ts):
    // { token_fields: string[], solution_regex: string }. Sanitized field by
    // field; stored in camelCase.
    challenge?: Partial<ChallengeConfig>
    // Order of the public-view fetch routes ('leg:cache' strings, see
    // www-routes.ts), per engine, with routes to skip:
    // { chrome: { order: [...], skip: [...] }, firefox: [...] } (Edge is
    // chrome). Listed routes go first, the built-in ones follow, and a
    // background route always stays. Only known routes survive sanitization.
    // (options.www_routes is 0.0.5.26's bare list, which this build ignores.)
    www_route_order?: WwwRouteOrderOption
    // The publicmodlogs feed token the bridge reads mod logs through
    // (bridge-config.ts), if reddit ever replaces it
    publicmodlogs_feed?: string
    // Extra names for the page classifiers (markup-config.ts):
    // { comment_id_attributes: string[], post_id_attributes: string[],
    // post_banner_slots: string[], comment_button_slots: string[],
    // post_button_slots: string[], comment_text_slots: string[],
    // author_deleted_attributes: string[], comment_post_attributes: string[],
    // comment_permalink_attributes: string[], reddit_removal_classes: string[],
    // removal_marks: { name: string, values: string[] }[],
    // removal_classes: string[], moderator_view_attributes: string[] }. Added
    // to the built-in names, and a removal mark's values to the built-in
    // values; stored in camelCase.
    markup?: Partial<MarkupConfig>
    // Names of reddit's login cookie, for the bridge's and grace mode's
    // logged-in check (viewer.ts hasRedditLoginCookie), in case reddit
    // renames reddit_session.
    login_cookies?: string[]
    // What a login wall looks like to the public-view fetches
    // (login-wall-config.ts): { paths: string[], markers: string[] }, added to
    // the built-in login paths.
    login_wall?: Partial<LoginWallConfig>
}
// Verification of feed-absent items against their own logged-out pages (the
// profile-hidden-subreddit false-alert fix, v0.0.5.14). Enabled by default;
// flip to 'off' to fall back to the older feed-absence-only classification if
// the page classifier ever misbehaves against a Reddit markup change.
export const MECHANISM_ABSENT_VERIFICATION = 'absentPageVerification'
// Challenge-solve retry when /api/me.json returns the string-doubling challenge
// instead of JSON (login detection would otherwise read it as "not logged in").
// Enabled by default; flip to 'off' if the retry ever misbehaves.
export const MECHANISM_ME_CHALLENGE = 'meJsonChallengeSolve'
// Safety valve for a comment-markup rename: when 'on', a feed-absent item that
// no page verified (verification off, or its page rendered the thread scaffold
// without the comment) is omitted instead of reported removed. Can only
// suppress alerts, never cause false ones. Default off: absence within
// coverage keeps counting as removed. Cached verdicts (6 h) are unaffected.
export const MECHANISM_ABSENT_UNVERIFIED_UNKNOWN = 'absentUnverifiedIsUnknown'
// The cookies the logged-out reads keep and send back, as a logged-out browser
// does (public-cookies.ts). On by default. Flip to 'off' if reddit ever minds
// them: the reads then go out without cookies, as they used to, and the
// kept ones are dropped.
export const MECHANISM_PUBLIC_COOKIES = 'publicViewCookies'
// The profile's older pages read only when they're due (read-pace.ts), the
// checks between taking the items past the first pages from the last read
// (requests.ts). On by default. Flip to 'off' if that ever misses or misjudges
// removals: every check reads the older pages again.
export const MECHANISM_OLDER_PAGES_PACE = 'olderPagesPace'
// The pace of the logged-out reads by reddit's own count of them, from the
// headers of its answers (rate-headers.ts, read-pace.ts). On by default. Flip
// to 'off' if that count ever misleads it: the older pages are then read every
// 10 minutes, items' own pages go by their own limits alone, and the headers
// aren't logged.
export const MECHANISM_OLDER_PAGES_LEARN = 'olderPagesLearn'
// Reading threads for the person's own comments folded for everyone else
// (collapse-check.ts), one page at most in a check, in its login check's place.
// On by default. Flip to 'off' if reddit refuses those pages, or folds comments
// for some other reason: no thread is read, no comment is told of as collapsed,
// and every check asks who's signed in again.
export const MECHANISM_COLLAPSE_CHECK = 'collapseCheck'
// What a page's tombstones lead the personal archive to do
// (archive-background.ts): show a copy in place of a moderator's tombstone,
// and drop the copy of a comment its author deleted or erased. On by default.
// Flip to 'off' if reddit's markup ever makes a deletion look like a removal,
// or a removal like a deletion: copies are still kept, and none is shown or
// dropped, by a fill or by a clicked check, which this turns off too.
export const MECHANISM_ARCHIVE_FILL = 'archiveFill'
// The personal archive's clicked checks of comments a thread no longer shows
// (archive-check.ts), each a signed-out read of the comment's own page. On by
// default. Flip to 'off' if reddit refuses or misreads those pages: no note
// offers a check, and a click on one already up checks nothing.
export const MECHANISM_ARCHIVE_CHECK = 'archiveCheck'
// The personal archive on old reddit's comment page of a community
// (archive-listing.ts): keeping what it lists, finding kept comments it no
// longer lists, showing their copies and checking them. On by default. Flip
// to 'off' if reddit changes that page: nothing more is kept or judged there,
// and its copies, checks and stretches stop. Thread pages go on as before.
export const MECHANISM_ARCHIVE_LISTING = 'archiveListing'
// The personal archive on people's profile pages (archive-profile.ts, Step 4
// of SUBREDDIT-REMOVALS-PLAN-2026-12.md): keeping what they list and judging
// what they no longer list. On by default. Flip to 'off' if reddit changes
// those pages: nothing more is kept or judged there. Thread pages go on.
export const MECHANISM_ARCHIVE_PROFILES = 'archiveProfiles'
// The personal archive's background reads of the people a person watches
// (archive-watch.ts, Step 4's "Watching"): their JSON listings, each person
// every 6 hours within 6 pages an hour. On by default. Flip to 'off' if reddit
// refuses or misreads those reads: no one is read, and the people watched and
// their copies stay as they are.
export const MECHANISM_ARCHIVE_WATCH = 'archiveWatch'
// Where the person's own list comes from while Reddit refuses it as JSON
// (own-pages.ts, PLAN-IF-JSON-CLOSES-2026-12.md): 'auto' switches to their
// profile pages by itself once the refusals last, and back once the JSON
// answers; 'on' reads the pages whatever the JSON does; 'off' never reads
// them, and sends everyone back to the JSON at their next check.
export const MECHANISM_OWN_LIST_PAGES = 'ownListPages'
// The second account's profile pages while Reddit refuses its JSON
// (viewer-lookup.ts, step 8 of PLAN-IF-JSON-CLOSES-2026-12.md): 'auto' reads
// them while its JSON rests, and tries the JSON again as each rest ends; 'on'
// reads them whatever its JSON does; 'off' never reads them, so a refused
// JSON rests the account and the logged-out view checks meanwhile, as before.
export const MECHANISM_VIEWER_PAGES = 'viewerPages'
// Reddit's web pages for what reveddit.com asks the bridge, while Reddit refuses
// it as JSON (bridge-pages.ts): 'auto' reads them while that kind of JSON rests,
// and tries the JSON again as each rest ends; 'on' reads them whatever the JSON
// does; 'off' never reads them, so the site gets the JSON's refusal, as before.
export const MECHANISM_BRIDGE_PAGES = 'bridgePages'

interface NewsFeed {
    messages: NewsMessage[]
    options?: RemoteOptions
    // Latest published store version and its release date (epoch ms). Lets a
    // client notice that its browser has failed to apply an update for days
    // (see the 0.0.5.14 stuck-cohort incident, Aug 2026).
    latest_version?: string
    latest_version_published_utc?: number
    // Each store's live version. Stores review at different speeds, so a build
    // compares with its own store's entry to update as soon as that store
    // publishes, rather than waiting for latest_version, the minimum across
    // stores. Both are written by the website's scripts/sync-store-version.py.
    store_versions?: StoreVersions
}

const STORES = ['chrome', 'edge', 'firefox'] as const
type StoreVersions = Partial<Record<(typeof STORES)[number], string>>

interface NewsCache {
    feed: NewsFeed
    lastFetched: number
}

// Not request-gates' or storage's readLocal: this module can't import either.
// Takes several keys and returns the record. Nothing stored and nothing
// readable (no chrome in tests, a content script orphaned by an update) both
// read as {}
const readLocal = (...keys: string[]): Promise<Record<string, any>> =>
    new Promise(resolve => {
        try {
            chrome.storage.local.get(keys, res => resolve(res || {}))
        } catch {
            resolve({})
        }
    })

const writeLocal = (items: Record<string, any>): Promise<void> =>
    new Promise(resolve => chrome.storage.local.set(items, () => resolve()))

export const getCachedNews = async (): Promise<NewsCache | null> =>
    (await readLocal(NEWS_CACHE_KEY))[NEWS_CACHE_KEY] || null

const cachedOptions = async (): Promise<Partial<RemoteOptions>> => (await getCachedNews())?.feed?.options || {}

const getReadIds = async (): Promise<Record<string, true>> =>
    (await readLocal(NEWS_READ_IDS_KEY))[NEWS_READ_IDS_KEY] || {}

export const markNewsRead = async (id: string): Promise<void> => {
    const readIds = await getReadIds()
    readIds[id] = true
    await writeLocal({ [NEWS_READ_IDS_KEY]: readIds }).catch(() => {})
}

const VERSION_RE = /^\d+(\.\d+){0,3}$/

const isValidVersion = (v: unknown): v is string => typeof v === 'string' && VERSION_RE.test(v)

// Numeric dotted-version compare: negative when a < b, zero when equal.
export const compareVersions = (a: string, b: string): number => {
    const pa = a.split('.').map(n => parseInt(n, 10) || 0)
    const pb = b.split('.').map(n => parseInt(n, 10) || 0)
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const d = (pa[i] || 0) - (pb[i] || 0)
        if (d !== 0) {
            return d
        }
    }
    return 0
}

// The release the What's new page (whatsnew.tsx) tells of in full. Set it to a
// release's version when the page is rewritten for that release.
export const WHATS_NEW_RELEASE = '0.0.6.3'

// The release a person last looked at: the last whose card they closed in the
// popup, or the one they had when they opened the What's new page. Its card is
// gone, and that page lists every release since (the user, 12-24).
const SEEN_RELEASE_KEY = 'dismissed_release_version'
export const markReleaseSeen = (version: string): Promise<void> =>
    writeLocal({ [SEEN_RELEASE_KEY]: version }).catch(() => {})
export const getSeenRelease = async (): Promise<string | undefined> => {
    const seen = (await readLocal(SEEN_RELEASE_KEY))[SEEN_RELEASE_KEY]
    return isValidVersion(seen) ? seen : undefined
}

// Whether a release is new to someone who last looked at seen. To someone who
// never looked at one, those from the page's own release on are.
export const isNewSince = (version: string, seen?: string): boolean =>
    seen ? compareVersions(version, seen) > 0 : compareVersions(version, WHATS_NEW_RELEASE) >= 0

// The installed release, as the build puts it in for the popup's card, with the
// one before it
export interface LatestRelease {
    version: string
    description: string
    previous?: string
}

// Whether that card links to the What's new page: only when the page has more
// than the card says, so a small release's card never leads to an old page
export const linksWhatsNew = ({ version, previous }: LatestRelease, seen?: string): boolean =>
    version === WHATS_NEW_RELEASE || (!!previous && isNewSince(previous, seen))

// The page's address for someone who last looked at seen. It says so, as opening
// the page is a look, and the page has to show the same when it's loaded again.
export const whatsNewUrl = (seen?: string): string =>
    chrome.runtime.getURL(`src/whatsnew.html${seen ? `?since=${seen}` : ''}`)

// What such an address says of that. Nothing is new since the installed release,
// so one that names it says nothing.
export const seenInUrl = (search: string, installed: string): string | undefined => {
    const seen = new URLSearchParams(search).get('since')
    return isValidVersion(seen) && isNewSince(installed, seen) ? seen : undefined
}

// The last release announced by NEW on the toolbar icon, which stays until the
// popup next opens. Chosen release by release, only with the user's yes
// (12-05): for something a person can act on, like turning on 0.0.6.0's
// archive, or an important fix to something that was broken, never for every
// release. 0.0.6.5's is so that people who look for the old icon find the new
// one (the user, 12-24). A release not announced leaves this as it is. No tab
// opens on update (the user, 12-05): 0.0.6.0's came up over what people were
// doing, restoring minimized windows, and read as spam.
export const NEW_BADGE_RELEASE = '0.0.6.5'

// An update from before the announced release to it or past it, so an update
// that skips over it counts too
export const bringsNewBadge = (previous: string | undefined, current: string): boolean =>
    isValidVersion(previous) &&
    compareVersions(previous, NEW_BADGE_RELEASE) < 0 &&
    compareVersions(current, NEW_BADGE_RELEASE) >= 0

// Pure, unit-tested: applies each message's min/max_version range.
export const filterMessagesForVersion = (messages: NewsMessage[], ownVersion: string): NewsMessage[] =>
    messages.filter(m => {
        if (isValidVersion(m.min_version) && compareVersions(ownVersion, m.min_version) < 0) {
            return false
        }
        if (isValidVersion(m.max_version) && compareVersions(ownVersion, m.max_version) > 0) {
            return false
        }
        return true
    })

// Grace window before the "your browser hasn't installed the update" notice:
// store review and rollout normally take days, so only a client still behind
// this long after the release date is worth alerting.
export const UPDATE_NOTICE_GRACE_MS = 5 * 24 * 60 * 60 * 1000

// Pure, unit-tested. True when latest_version is valid, newer than the
// running version, and released at least the grace window ago. A missing or
// invalid release date never alerts: without it there is no way to tell a
// stuck client from a normal rollout in progress.
export const shouldShowUpdateNotice = (
    ownVersion: string,
    latestVersion: unknown,
    latestPublishedUtcMs: unknown,
    nowMs: number,
    graceMs: number = UPDATE_NOTICE_GRACE_MS,
): boolean => {
    if (!isValidVersion(latestVersion)) {
        return false
    }
    const published = Number(latestPublishedUtcMs)
    if (!published || !Number.isFinite(published)) {
        return false
    }
    if (compareVersions(ownVersion, latestVersion) >= 0) {
        return false
    }
    return nowMs - published >= graceMs
}

// Pure, unit-tested. A copy loaded from a folder never updates itself, so it
// hears of a newer version as soon as the feed names one: the feed names a
// version only once every store serves it, so no grace window.
export const shouldShowFolderUpdateNotice = (ownVersion: string, latestVersion: unknown): latestVersion is string =>
    isValidVersion(latestVersion) && compareVersions(ownVersion, latestVersion) < 0

// Whether this copy was loaded from a folder (Load unpacked, or Firefox's
// temporary add-on), which no store updates. getSelf needs no permission.
export const isLoadedFromFolder = (): Promise<boolean> =>
    new Promise(resolve => {
        try {
            chrome.management.getSelf(info => {
                void (chrome.runtime as any).lastError
                resolve(info?.installType === 'development')
            })
        } catch {
            resolve(false)
        }
    })

export interface PendingUpdate {
    version: string
    // Loaded from a folder: the new version comes from GitHub, not a store
    fromFolder: boolean
}

// The newer version this copy should have by now, or null when up to date,
// unknown, or a store's update still within the rollout grace window.
export const getPendingUpdate = async (): Promise<PendingUpdate | null> => {
    try {
        const feed = (await getCachedNews())?.feed
        if (!feed) return null
        const own = chrome.runtime.getManifest().version
        if (await isLoadedFromFolder()) {
            return shouldShowFolderUpdateNotice(own, feed.latest_version)
                ? { version: feed.latest_version, fromFolder: true }
                : null
        }
        if (shouldShowUpdateNotice(own, feed.latest_version, feed.latest_version_published_utc, Date.now())) {
            return { version: feed.latest_version as string, fromFolder: false }
        }
    } catch {
        /* ignored */
    }
    return null
}

export const UPDATE_CHECK_REQUESTED_KEY = 'update_check_requested_version'
export const UPDATE_CHECK_ASKED_AT_KEY = 'update_check_asked_at'
// How long before asking again for a version already asked for. The browser
// can answer no_update while the store's update service lags its listing (the
// feed reads Edge's listing), or throttled; asking once would end the faster
// update for that version.
export const UPDATE_CHECK_RETRY_MS = 3 * 3600 * 1000

// Pure, unit-tested. The version to ask the browser for: this store's version
// in the feed, when it is newer than the running version, and either newer
// than the last one asked for or asked for at least UPDATE_CHECK_RETRY_MS ago.
// Otherwise null.
export const storeUpdateToRequest = (
    ownVersion: string,
    storeVersion: unknown,
    lastRequested: unknown,
    lastAskedAtMs = 0,
    nowMs = Date.now(),
): string | null => {
    if (!isValidVersion(storeVersion) || compareVersions(ownVersion, storeVersion) >= 0) {
        return null
    }
    if (isValidVersion(lastRequested) && compareVersions(storeVersion, lastRequested) <= 0) {
        const sinceAsked = nowMs - lastAskedAtMs
        if (sinceAsked >= 0 && sinceAsked < UPDATE_CHECK_RETRY_MS) {
            return null
        }
    }
    return storeVersion
}

const getRequested = async (): Promise<{ version: unknown; askedAt: number }> => {
    const res = await readLocal(UPDATE_CHECK_REQUESTED_KEY, UPDATE_CHECK_ASKED_AT_KEY)
    return { version: res[UPDATE_CHECK_REQUESTED_KEY], askedAt: Number(res[UPDATE_CHECK_ASKED_AT_KEY]) || 0 }
}

// When the cached feed shows a newer version in this build's store, ask the
// browser to check for updates now instead of on its own schedule (about every
// 5 hours in Chrome and Edge). The onUpdateAvailable listener in background.ts
// then applies the download right away. Chrome throttles extra checks to about
// one per update period, so this asks once per new version, and again only
// every UPDATE_CHECK_RETRY_MS while still behind. Firefox has no
// requestUpdateCheck; reveddit.com tells its users how to update by hand.
export const requestStoreUpdateIfBehind = async (): Promise<void> => {
    if (__STORE__ === 'firefox' || typeof chrome.runtime?.requestUpdateCheck !== 'function') {
        return
    }
    try {
        const [cache, requested] = await Promise.all([getCachedNews(), getRequested()])
        const own = chrome.runtime.getManifest().version
        const target = storeUpdateToRequest(
            own,
            cache?.feed?.store_versions?.[__STORE__],
            requested.version,
            requested.askedAt,
        )
        if (!target) {
            return
        }
        // Remembered before asking, so a worker that stops mid-check doesn't ask again
        await writeLocal({ [UPDATE_CHECK_REQUESTED_KEY]: target, [UPDATE_CHECK_ASKED_AT_KEY]: Date.now() })
        const result: any = await chrome.runtime.requestUpdateCheck()
        dlog(
            'news',
            `[reveddit] ${__STORE__} store has ${target}, running ${own}: update check ${result?.status ?? result}${
                result?.version ? ` (${result.version})` : ''
            }`,
        )
    } catch (err: any) {
        dlog('news', `[reveddit] update check error: ${String(err?.message || err)}`)
    }
}

// What the cached feed holds for this install, in the order it shows: a higher
// priority first, then the newest. Read ones too; the news page lists them all.
export const getMessages = async (): Promise<NewsMessage[]> => {
    const feed = (await getCachedNews())?.feed || { messages: [] }
    let ownVersion = ''
    try {
        ownVersion = chrome.runtime.getManifest().version
    } catch {
        /* ignored: no chrome in tests; empty version skips targeting */
    }
    const targeted = ownVersion ? filterMessagesForVersion(feed.messages, ownVersion) : feed.messages
    return [...targeted].sort(
        (a, b) => (b.priority || 0) - (a.priority || 0) || (b.published_utc || 0) - (a.published_utc || 0),
    )
}

export const getUnreadMessages = async (): Promise<NewsMessage[]> => {
    const [messages, readIds] = await Promise.all([getMessages(), getReadIds()])
    return messages.filter(m => !readIds[m.id])
}

// Current remote state of a mechanism switch, from the cached feed. 'auto' when
// unset, unfetched, or unreadable — the caller falls back to its compiled default.
export const getRemoteMechanism = async (name: string): Promise<RemoteMechanismState> => {
    const value = (await cachedOptions()).mechanisms?.[name]
    return value === 'on' || value === 'off' ? value : 'auto'
}

// Push the cached feed's options into the modules that read them on every
// page (the challenge solver, the page classifiers, the bridge's mod-log
// guard). Called on service-worker start: the cache outlives the worker, the
// modules don't. The markup names are sanitized again, since any version's
// cache can be read here.
export const applyRemoteConfig = async (): Promise<void> => applyOptions(await cachedOptions())

const applyOptions = (options: any) => {
    setChallengeConfig(options.challenge || {})
    setMarkupConfig(sanitizeMarkupConfig(options.markup))
    setLoginWallConfig(sanitizeLoginWallConfig(options.login_wall))
    setPublicModlogsFeed(options.publicmodlogs_feed || '')
}

// Public-view fetch route order from the cached feed, per engine; empty when
// unset, and the caller keeps its built-in order. Sanitized again on read.
export const getRemoteWwwRouteOrder = async (): Promise<WwwRouteOrderOption> =>
    sanitizeWwwRouteOrder((await cachedOptions()).www_route_order)

const COOKIE_NAME = /^[A-Za-z0-9_.-]{1,64}$/
const sanitizeLoginCookies = (raw: unknown): string[] => sanitizeNameList(raw, COOKIE_NAME, 4)

// Methods reddit refused outright rest for a while, longer with each refusal
// in a row (request-gates.ts noteCapabilityRefused), keyed by name ('api_info',
// 'thread_json').
export const CAPABILITY_REST_KEY = 'capability_rest'

// The login cookie names (viewer.ts hasRedditLoginCookie): the feed's, else reddit_session
export const getRemoteLoginCookies = async (): Promise<string[]> => {
    const names = sanitizeLoginCookies((await cachedOptions()).login_cookies)
    return names.length ? names : ['reddit_session']
}

// Resolution for a three-state mechanism switch, returning whether the mechanism
// is DISABLED: an explicit dev override wins, then the remote state ('off' →
// disabled, 'on' → enabled), then the compiled default. Pure, for testability.
export const resolveMechanismDisabled = (
    devOverride: boolean | null,
    remote: RemoteMechanismState,
    buildDefaultDisabled: boolean,
): boolean => {
    if (devOverride !== null) return devOverride
    if (remote === 'off') return true
    if (remote === 'on') return false
    return buildDefaultDisabled
}

// Only recognized mechanism values survive sanitization; anything else is
// dropped so a typo in the served JSON degrades to 'auto', never to a flip.
const sanitizeMechanisms = (raw: any) => {
    const mechanisms: Record<string, RemoteMechanismState> = {}
    if (raw && typeof raw === 'object') {
        for (const [name, value] of Object.entries(raw)) {
            if (value === 'auto' || value === 'on' || value === 'off') {
                mechanisms[name] = value
            }
        }
    }
    return mechanisms
}

const sanitizeStoreVersions = (raw: any) => {
    const storeVersions: StoreVersions = {}
    if (raw && typeof raw === 'object') {
        for (const store of STORES) {
            if (isValidVersion(raw[store])) {
                storeVersions[store] = raw[store]
            }
        }
    }
    return storeVersions
}

// The fields that hold something: not '', 0, or an empty list or object
const nonEmpty = <T extends Record<string, any>>(fields: T): Partial<T> =>
    Object.fromEntries(
        Object.entries(fields).filter(([, value]) =>
            value && typeof value === 'object' ? Object.keys(value).length : value,
        ),
    ) as Partial<T>

// A message's icon is a small PNG data: URL, so the popup fetches nothing to
// show it and no other site learns who has the popup open. Anything else is
// dropped, as is a picture too big for a 32 px icon.
const MAX_NEWS_ICON_LENGTH = 8000
const NEWS_ICON_RE = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/
const isNewsIcon = (v: unknown): v is string =>
    typeof v === 'string' && v.length <= MAX_NEWS_ICON_LENGTH && NEWS_ICON_RE.test(v)

// What the cache keeps of a served feed: the known fields, each sanitized
const sanitizeFeed = (feed: NewsFeed): NewsFeed => {
    const options = (feed.options || {}) as any
    return {
        messages: feed.messages
            .filter(
                m =>
                    m && typeof m.id === 'string' && typeof m.title === 'string' && typeof m.body_markdown === 'string',
            )
            .map(m => ({
                id: m.id,
                published_utc: Number(m.published_utc) || 0,
                title: m.title,
                body_markdown: m.body_markdown,
                severity: m.severity,
                ...(isValidVersion(m.min_version) ? { min_version: m.min_version } : {}),
                ...(isValidVersion(m.max_version) ? { max_version: m.max_version } : {}),
                ...(Number(m.priority) ? { priority: Number(m.priority) } : {}),
                ...(isNewsIcon(m.icon) ? { icon: m.icon } : {}),
            })),
        options: {
            mechanisms: sanitizeMechanisms(options.mechanisms),
            ...nonEmpty({
                challenge: sanitizeChallengeConfig(options.challenge),
                www_route_order: sanitizeWwwRouteOrder(options.www_route_order),
                markup: sanitizeMarkupConfig(options.markup),
                login_cookies: sanitizeLoginCookies(options.login_cookies),
                login_wall: sanitizeLoginWallConfig(options.login_wall),
                publicmodlogs_feed: sanitizePublicModlogsFeed(options.publicmodlogs_feed),
            }),
        },
        ...nonEmpty({
            latest_version: isValidVersion(feed.latest_version) ? feed.latest_version : '',
            latest_version_published_utc: Math.max(Number(feed.latest_version_published_utc) || 0, 0),
            store_versions: sanitizeStoreVersions((feed as any).store_versions),
        }),
    }
}

// Fetch the feed with the hourly throttle. Silent on failure — missing/404 feed
// simply leaves the cache untouched so the popup shows no banner.
export const fetchNews = async (opts: { force?: boolean } = {}): Promise<void> => {
    const cache = await getCachedNews()
    const now = Date.now()
    const age = cache ? now - cache.lastFetched : Infinity
    if (!opts.force && age >= 0 && age < MIN_FETCH_INTERVAL_MS) {
        return
    }
    const noteFailure = () => chrome.storage.local.set({ [NEWS_FETCH_FAILED_AT_KEY]: now })
    if (!opts.force) {
        const failedAt = Number((await readLocal(NEWS_FETCH_FAILED_AT_KEY))[NEWS_FETCH_FAILED_AT_KEY]) || 0
        if (now - failedAt >= 0 && now - failedAt < FAILED_FETCH_RETRY_MS) {
            return
        }
    }
    try {
        const res = await fetch(NEWS_URL, { credentials: 'omit', cache: 'no-cache' })
        if (!res.ok) {
            dlog('news', `[reveddit] news fetch failed: ${res.status}`)
            noteFailure()
            return
        }
        const feed = (await res.json()) as NewsFeed
        if (!feed || !Array.isArray(feed.messages)) {
            noteFailure()
            return
        }
        const sanitized = sanitizeFeed(feed)
        const options = sanitized.options as RemoteOptions
        const newCache: NewsCache = { feed: sanitized, lastFetched: now }
        chrome.storage.local.set({ [NEWS_CACHE_KEY]: newCache })
        applyOptions(options)
        dlog(
            'news',
            `[reveddit] news fetch ok: ${sanitized.messages.length} messages, mechanisms=${JSON.stringify(options.mechanisms)}` +
                (options.www_route_order ? `, www_route_order=${JSON.stringify(options.www_route_order)}` : '') +
                (options.markup ? `, markup=${JSON.stringify(options.markup)}` : '') +
                (options.login_wall ? `, login_wall=${JSON.stringify(options.login_wall)}` : '') +
                (options.publicmodlogs_feed ? ', publicmodlogs_feed set' : ''),
        )
    } catch (err: any) {
        // Network failures are expected and the cached feed keeps working, but
        // record them — remote-gate staleness matters when reading a diag log.
        dlog('news', `[reveddit] news fetch error: ${String(err?.message || err)}`)
        noteFailure()
    }
}
