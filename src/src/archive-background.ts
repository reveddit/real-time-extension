// The personal archive in the background: the one door to its store
// (archive-store.ts). Every archive message passes one guard first. A Reddit
// tab may save the comments of the threads it showed, with their titles, ask
// about tombstones under the thread it shows now, drop copies its page shows
// deleted, and, for the thread it shows, list what's kept and check what the
// thread no longer shows (archive-check.ts), and open the removals page at its
// community. Old reddit's comment page of a community does the same, bound to
// that community (Step 2, archive-listing.ts), its automatic checks capped by
// the hour across every such page, and so does a community's new posts, for
// its posts (Step 3, archive-posts.ts), under the same hourly cap. A person's
// profile page saves the posts and comments of theirs it lists, bound to that
// person, while the profiles switch is on (Step 4, archive-profile.ts). The
// extension's own pages read the usage line and clear, and the
// removals page, in a tab of this browser's own identity, reads the removals
// and forgets copies. From reveddit.com only two asks reach here, which name
// comments and posts and get back only known removals of the thread, person or
// community the page shows (siteCopiesMessage, 0.0.6.2, posts since 0.0.6.9):
// the bridge's own messages never touch the archive.
import browser from 'webextension-polyfill'
import { getFullIDsFromPath, getFullIDsFromURL, isOtherIdentity, isTitleStandIn } from './common'
import { messageRedditTabs } from './www-fetcher'
import { workerSession, isFresh } from './logged-in-fetch'
import { extraReadsWait, extrasHalved, isMechanismDisabled, readLocal } from './request-gates'
import { MECHANISM_ARCHIVE_FILL, MECHANISM_ARCHIVE_CHECK, MECHANISM_ARCHIVE_LISTING } from './news'
import { isArchiveProfilesOff } from './remote-pauses'
import { dlog } from './diaglog'
import {
    ARCHIVE_SETTINGS_KEY,
    ArchiveSettings,
    archiveSettingsOf,
    getArchiveSettings,
    setArchiveSettings,
} from './storage'
import {
    ARCHIVE_STATE,
    ARCHIVE_SAVE,
    ARCHIVE_SHOW,
    ARCHIVE_DROP,
    ARCHIVE_KEPT,
    ARCHIVE_CHECK,
    ARCHIVE_INVITE,
    OPEN_REMOVALS,
    THREAD_INVITE_CLOSED,
    ARCHIVE_USAGE,
    ARCHIVE_CLEAR,
    ARCHIVE_REMOVALS,
    ARCHIVE_FORGET,
    ARCHIVE_WATCH,
    ARCHIVE_NEW_REMOVALS,
    ARCHIVE_REMOVALS_CHECK,
    ARCHIVE_THREAD,
    REMOVALS_SEEN_KEY,
    ARCHIVE_CHANGED,
    ARCHIVE_DROPPED,
    ARCHIVE_FORGOTTEN,
    ARCHIVE_TEXT_GONE,
    ARCHIVE_LISTING_SAVE,
    ARCHIVE_LISTING_GAPS,
    ARCHIVE_LISTING_SHOW,
    ARCHIVE_LISTING_CHECK,
    ARCHIVE_LISTING_DROP,
    ARCHIVE_POSTS_SAVE,
    ARCHIVE_POSTS_GAPS,
    ARCHIVE_POSTS_SHOW,
    ARCHIVE_POSTS_CHECK,
    ARCHIVE_POST_SHOW,
    ARCHIVE_POST_DROP,
    ARCHIVE_PROFILE_SAVE,
    ARCHIVE_PROFILE_DROP,
    ARCHIVE_PROFILE_GAPS,
    ARCHIVE_PROFILE_SHOW,
    ARCHIVE_PROFILE_CHECK,
    ARCHIVE_ACTIONS,
    SITE_COPIES,
    SITE_COPY,
    MAX_SITE_IDS,
    SiteCopy,
    ARCHIVE_HOSTS,
    MAX_SAVE_BATCH,
    MAX_ASKED,
    MAX_KEPT_HTML,
    MAX_KEPT_POST_HTML,
    isExternalLink,
    MAX_TITLE,
    MAX_CHECKED_AT_ONCE,
    MAX_LISTED,
    LISTING_CHECKS_PER_HOUR,
    REMOVALS_PAGE_SIZE,
    MAX_WATCHED,
    WATCHED_KEY,
    isRedditName,
    watchedOf,
    WatchedPerson,
    WATCH_CHECKS_KEY,
    QueuedChecks,
    queuedChecksOf,
    dueForCheck,
    ofPausedWatch,
    inListOrder,
    isEditSeen,
    isRedditPostMark,
    listingCommunity,
    NOT_EDITED,
    pastEditRule,
    pastPostEditRule,
    postsPageOf,
    profilePageOf,
    judgedProfileTab,
    ProfileKind,
    CheckVerdict,
    ListedComment,
    PageComment,
    PagePost,
    RemovalHow,
    ShownCopy,
} from './archive-messages'
import {
    keepComments,
    keepPosts,
    showPost,
    showRedditPost,
    dropPost,
    showCopies,
    showListedCopies,
    dropCopies,
    archiveUsage,
    clearArchive,
    pruneArchive,
    writePruned,
    seenSince,
    keptOfPost,
    keptUnder,
    keptInCommunity,
    keptOfIds,
    keptOfAuthor,
    listingGaps,
    postsGaps,
    profileGaps,
    showListedPosts,
    showProfileCopies,
    showProfilePosts,
    showListedRedditPosts,
    showProfileRedditPosts,
    keptPostsIn,
    keptPostsOf,
    recordPostChecks,
    recordProfilePostChecks,
    markChecked,
    markLive,
    keptRemovals,
    keptThread,
    listedGoneCopy,
    forgetCopies,
    markWatched,
    removedOf,
    removalsSince,
    removedCopiesOf,
    KeptComment,
    KeptPost,
    PruneWrites,
    WatchMarks,
} from './archive-store'
import { hasBrowserLogin, readOwnPages } from './archive-check'

const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * MINUTE_MS
// The most the copies may take, and the share of it known removals have,
// which have no time limit (the user, 12-11); a test lowers them
export const _archiveLimits = { capBytes: 250 * 1024 * 1024, removalsBytes: 50 * 1024 * 1024 }
// A tab's late batch from the thread it just left still lands for this long
const PREVIOUS_POST_MS = MINUTE_MS
// Tombstones a tab may ask about in a minute, and as many copies of comments
// its thread no longer shows, counted apart
export const ASKED_PER_MINUTE = 60
const DEV_DISABLE_ARCHIVE_FILL_KEY = 'dev_disable_archive_fill'
const DEV_DISABLE_ARCHIVE_CHECK_KEY = 'dev_disable_archive_check'
const DEV_DISABLE_ARCHIVE_LISTING_KEY = 'dev_disable_archive_listing'
const PRUNED_AT_KEY = 'personal_archive_pruned_at'
const ROOM_MADE_KEY = 'personal_archive_room_made'
const PRUNE_WRITES_KEY = 'personal_archive_prune_writes'

export const isArchiveAction = (action: unknown) => ARCHIVE_ACTIONS.includes(action as string)

// --- Who's asking ---

// The addresses whose thread pages the archive serves: www and old reddit, and
// sh.reddit.com, where an account set to old reddit still gets new reddit.
// More than monitoring's tabs (www-fetcher.ts isSupportedRedditTab): an sh
// tab can't fetch www for monitoring, but its threads are the same.
const isArchivePage = (url: string | undefined): boolean => {
    try {
        return ARCHIVE_HOSTS.includes(new URL(url || '').hostname)
    } catch {
        return false
    }
}

// A www, old or sh reddit page in a tab's top frame, in this browser's own
// identity, judged by the page's own address: in Chrome a page left by a link, or
// put in the back/forward cache, sends its last batch with another frameId, while
// its tab shows the next site already. Only its documentLifecycle tells it from a
// frame inside a page, or a prerendered one, which waits until it's shown
// (archive-page.ts). Or one of the extension's own pages, with or
// without a tab (Firefox's inline options page comes with the add-ons tab,
// Android's with its own), its tab kept for the messages that need one. Not
// Chrome's incognito copy, whose database is its own and empty, nor a Firefox
// private window or container, which share this background and its database.
type Sender = { tab: chrome.tabs.Tab & { id: number }; url: string } | { extensionPage: true; tab?: chrome.tabs.Tab }
const senderOf = (sender: chrome.runtime.MessageSender | undefined): Sender | undefined => {
    if (chrome.extension?.inIncognitoContext) return undefined
    const url = String(sender?.url || '')
    if (url.startsWith(chrome.runtime.getURL(''))) return { extensionPage: true, tab: sender?.tab }
    const tab = sender?.tab
    const { documentLifecycle } = (sender || {}) as { documentLifecycle?: string }
    const pageFrame =
        sender?.frameId === 0 || documentLifecycle === 'pending_deletion' || documentLifecycle === 'cached'
    if (tab?.id === undefined || !pageFrame || !isArchivePage(url) || isOtherIdentity(tab)) return undefined
    return { tab: tab as chrome.tabs.Tab & { id: number }, url }
}

// An extension page's tab, or for the popup, which has none, the tab it names
// for a watch's start and for its count (ARCHIVE_NEW_REMOVALS): the one it
// opened over, whose window is its own, while that's active, as it is while
// the popup shows
const pageTab = async (sender: { tab?: chrome.tabs.Tab }, tabId: unknown) => {
    if (sender.tab) return sender.tab
    if (typeof tabId !== 'number' || !Number.isSafeInteger(tabId)) return undefined
    try {
        const tab = (await browser.tabs.get(tabId)) as chrome.tabs.Tab
        return tab?.active ? tab : undefined
    } catch {
        return undefined
    }
}

// --- The tabs' threads ---

// Each tab's place now, and the one it showed before, with when it moved: a
// thread's post, or a community's comment page (listingPlace). Fed by
// tabs.onUpdated and by each message's tab. Chrome's worker stops between
// events, so it's kept in session storage there too. Firefox's background
// page keeps its memory, and it has none.
const TAB_POSTS_KEY = 'personal_archive_tab_posts'
type TabPost = { post: string; previous?: string; movedAt?: number }
let tabPosts: Record<string, TabPost> = {}
let tabPostsLoaded: Promise<void> | undefined
const loadTabPosts = () =>
    (tabPostsLoaded ??= (async () => {
        const stored: Record<string, any> | undefined = await workerSession()
            ?.get(TAB_POSTS_KEY)
            .catch(() => undefined)
        tabPosts = { ...(stored?.[TAB_POSTS_KEY] as Record<string, TabPost> | undefined), ...tabPosts }
    })())
const keepTabPosts = () =>
    workerSession()
        ?.set({ [TAB_POSTS_KEY]: tabPosts })
        .catch(() => {})
// The post a www, old or sh reddit address shows
const postOf = (url: string | undefined) => (isArchivePage(url) && getFullIDsFromURL(url!)[0]) || ''
// A community's comment page, old reddit's markup on www or old reddit: sh
// reddit serves new reddit, which has none. Never a post's id.
const LISTING_HOSTS = ['www.reddit.com', 'old.reddit.com']
const listingPlace = (community: string) => `listing:${community.toLowerCase()}`
// A community's pages of posts (Step 3), on any archive host: new reddit's on
// www and sh, old reddit's on old and on www for an account set to it
const postsPlace = (community: string) => `posts:${community.toLowerCase()}`
// A person's profile page (Step 4), any of its tabs, on any archive host
const profilePlace = (owner: string) => `profile:${owner.toLowerCase()}`
// The place an address shows: its post, its community's comment page, its
// community's pages of posts, or a person's profile page
const placeOf = (url: string | undefined): string => {
    const post = postOf(url)
    if (post) return post
    try {
        const { hostname, pathname } = new URL(url || '')
        const community = LISTING_HOSTS.includes(hostname) ? listingCommunity(pathname) : ''
        if (community) return listingPlace(community)
        if (!ARCHIVE_HOSTS.includes(hostname)) return ''
        const postsPage = postsPageOf(pathname)
        if (postsPage) return postsPlace(postsPage.community)
        const profile = profilePageOf(pathname)
        return profile ? profilePlace(profile.owner) : ''
    } catch {
        return ''
    }
}

// Only for a tab whose messages the guard takes: nothing is noted about where a
// Firefox private window's or container's tab goes, and nothing at all in
// Chrome's incognito copy, whose session storage would hold it
export const noteTabAddress = async (tab: chrome.tabs.Tab | undefined, url: string | undefined, now = Date.now()) => {
    const tabId = tab?.id
    if (tabId === undefined || chrome.extension?.inIncognitoContext || isOtherIdentity(tab)) return
    // Nothing to bind while the archive is off, as it is by default
    if (!(await currentSettings()).on) return
    await loadTabPosts()
    const post = placeOf(url)
    const was = tabPosts[tabId]
    if (!was ? !post : was.post === post) return
    tabPosts[tabId] = { post, ...(was?.post && { previous: was.post, movedAt: now }) }
    keepTabPosts()
}
export const forgetTab = async (tabId: number) => {
    Object.values(asked).forEach(minutes => minutes.delete(tabId))
    await loadTabPosts()
    if (!(tabId in tabPosts)) return
    delete tabPosts[tabId]
    keepTabPosts()
}
// The place a tab shows, and the one it just left. A move heard after now was
// read, as one heard while a message waited on storage, is as fresh as can be.
const threadsOf = (tab: chrome.tabs.Tab & { id: number }, now: number): string[] => {
    const { post, previous, movedAt = 0 } = tabPosts[tab.id] || { post: placeOf(tab.url) }
    return [post, ...(previous && isFresh(movedAt, PREVIOUS_POST_MS, Math.max(now, movedAt)) ? [previous] : [])].filter(
        Boolean,
    )
}
// The thread a page shows: the one its tab shows, or the page's own address,
// which a browser may not move along with Reddit's moves within the page
const showsPost = (tab: chrome.tabs.Tab, url: string, post: string) => post === postOf(tab.url) || post === postOf(url)
// The places a page's message may name: the one the page shows, and those its
// tab shows and just left, for a page Reddit moved on from within the document
const threadsFor = (tab: chrome.tabs.Tab & { id: number }, url: string, now: number): string[] => [
    ...new Set([placeOf(url), ...threadsOf(tab, now)].filter(Boolean)),
]
// The community whose comment page a page shows, as showsPost
const showsCommunity = (tab: chrome.tabs.Tab, url: string, community: string) =>
    [placeOf(tab.url), placeOf(url)].includes(listingPlace(community))
// The community whose new posts a page shows, as showsPost: only its new
// posts, the page ordered by time, are judged (Step 3)
const newPostsOf = (url: string | undefined) => {
    try {
        const { hostname, pathname } = new URL(url || '')
        const page = ARCHIVE_HOSTS.includes(hostname) ? postsPageOf(pathname) : undefined
        return page?.from === 'new' ? postsPlace(page.community) : ''
    } catch {
        return ''
    }
}
const showsNewPosts = (tab: chrome.tabs.Tab, url: string, community: string) =>
    [newPostsOf(tab.url), newPostsOf(url)].includes(postsPlace(community))
// The person whose comments or posts tab a page shows in order of time, as
// showsPost: only that tab is judged (Step 4, judgedProfileTab)
const judgedTabOf = (url: string | undefined) => {
    try {
        const { hostname, pathname, search } = new URL(url || '')
        const page = ARCHIVE_HOSTS.includes(hostname) ? profilePageOf(pathname) : undefined
        const kind = page && judgedProfileTab(pathname, search)
        return kind ? `${profilePlace(page.owner)}:${kind}` : ''
    } catch {
        return ''
    }
}
const showsProfileTab = (tab: chrome.tabs.Tab, url: string, owner: string, kind: ProfileKind) =>
    [judgedTabOf(tab.url), judgedTabOf(url)].includes(`${profilePlace(owner)}:${kind}`)

// --- The switch ---

// Read once, then kept up by the background's own storage listener: a
// content script has none.
let settings: Promise<ArchiveSettings> | undefined
export const currentSettings = () =>
    (settings ??= getArchiveSettings().catch(() => {
        settings = undefined
        return archiveSettingsOf(undefined)
    }))

// Reddit tabs hear of a change as they hear of the bells' (BELLS_CHANGED):
// their savers stop when it's turned off or cleared, and start when it's on
export const archiveSettingsChanged = (changes: Record<string, chrome.storage.StorageChange>) => {
    if (!(ARCHIVE_SETTINGS_KEY in changes)) return
    const was = archiveSettingsOf(changes[ARCHIVE_SETTINGS_KEY].oldValue)
    const now = archiveSettingsOf(changes[ARCHIVE_SETTINGS_KEY].newValue)
    settings = Promise.resolve(now)
    if (was.on === now.on && was.resetAt === now.resetAt) {
        // The profiles switch alone: profile pages start or stop keeping
        if (was.profiles !== now.profiles) messageRedditTabs({ action: ARCHIVE_CHANGED, on: now.on, profiles: true })
        return
    }
    messageRedditTabs({ action: ARCHIVE_CHANGED, on: now.on, reset: now.resetAt !== was.resetAt })
}

// --- What a page may send ---

const ID = /^t1_[a-z0-9]{1,20}$/
const POST = /^t3_[a-z0-9]{1,20}$/
// A comment or a post, as the removals page forgets either
const ITEM = /^t[13]_[a-z0-9]{1,20}$/
// A name, or "[deleted]" for an account deleted since, whose comments Reddit still shows
const AUTHOR = /^(?:[\w-]{1,32}|\[deleted\])$/
// A name, or a community's id where Reddit shows that for its name (r/a:t5_k1hhx, 2026-12-01)
const SUBREDDIT = /^(?:[\w-]{1,32}|a:t5_[a-z0-9]{1,20})$/
const isTime = (t: unknown): t is number => typeof t === 'number' && Number.isFinite(t) && t >= 0
// Whole, and within what archive-page.ts reads
const isScore = (s: unknown) => s === undefined || (Number.isSafeInteger(s) && Math.abs(s as number) < 1e9)
export const isPageComment = (c: any): c is PageComment =>
    !!c &&
    typeof c === 'object' &&
    [c.id, c.post, c.parent, c.subreddit, c.author, c.html].every(value => typeof value === 'string') &&
    ID.test(c.id) &&
    POST.test(c.post) &&
    (c.parent === '' || ID.test(c.parent) || POST.test(c.parent)) &&
    SUBREDDIT.test(c.subreddit) &&
    AUTHOR.test(c.author) &&
    isTime(c.created) &&
    isScore(c.score) &&
    isTime(c.seen) &&
    c.html.length <= MAX_KEPT_HTML
// A post as a page read it live (Step 3): never with one of Reddit's title
// stand-ins, which a live post doesn't show, and with a link only off Reddit
export const isPagePost = (p: any): p is PagePost =>
    !!p &&
    typeof p === 'object' &&
    [p.id, p.subreddit, p.author].every(value => typeof value === 'string') &&
    POST.test(p.id) &&
    SUBREDDIT.test(p.subreddit) &&
    AUTHOR.test(p.author) &&
    isTitle(p.title) &&
    isTime(p.created) &&
    isScore(p.score) &&
    isTime(p.seen) &&
    (p.html === undefined || (typeof p.html === 'string' && p.html.length <= MAX_KEPT_POST_HTML)) &&
    (p.link === undefined || isExternalLink(p.link))
const isIds = (ids: unknown, pattern = ID): ids is string[] =>
    Array.isArray(ids) && ids.length <= MAX_ASKED && ids.every(id => typeof id === 'string' && pattern.test(id))
const isCommunity = (name: unknown): name is string => typeof name === 'string' && SUBREDDIT.test(name)
// The ids a page found Reddit's mark on, each with the edit it shows
// (archive-messages.ts isEditSeen)
const isRedditMarks = (marks: unknown): marks is Record<string, number> =>
    !!marks &&
    typeof marks === 'object' &&
    !Array.isArray(marks) &&
    Object.entries(marks).length <= MAX_ASKED &&
    Object.entries(marks).every(([id, edited]) => ID.test(id) && isEditSeen(edited))
// A thread's title as its page showed it: never one of Reddit's stand-ins for
// a removed post's, nor anything else a title can't be
export const isTitle = (title: unknown): title is string =>
    typeof title === 'string' &&
    title.length <= MAX_TITLE &&
    title.trim() === title &&
    !!title &&
    !/\p{Cc}/u.test(title) &&
    !isTitleStandIn(title)
// A community's comment page as its judge took it (archive-listing.ts): at
// least 2 of its comments, at most a page's, newest first. The background
// takes the stretch from these alone, so a page names no wider one than it
// lists (held low 14). A profile's first page may list 1 (Step 4).
const isListed = (listed: unknown, pattern = ID, least = 2): listed is ListedComment[] =>
    Array.isArray(listed) &&
    listed.length >= least &&
    listed.length <= MAX_LISTED &&
    listed.every(
        c => !!c && typeof c === 'object' && typeof c.id === 'string' && pattern.test(c.id) && isTime(c.created),
    ) &&
    listed.every((c, i) => i === 0 || inListOrder(listed[i - 1], c))

// What each tab asked about in the minute so far: tombstones, and apart from
// them the copies of comments its thread no longer shows, so a thread missing
// many never holds back a tombstone's copy. Kept in memory: a worker that
// stops only starts a tab's minute over.
type Minute = { since: number; count: number }
const asked = { tombstones: new Map<number, Minute>(), missing: new Map<number, Minute>() }
const takeAsks = (minutes: Map<number, Minute>, tabId: number, wanted: number, now: number) => {
    let minute = minutes.get(tabId)
    if (!minute || !isFresh(minute.since, MINUTE_MS, now)) minutes.set(tabId, (minute = { since: now, count: 0 }))
    const granted = Math.max(0, Math.min(wanted, ASKED_PER_MINUTE - minute.count))
    minute.count += granted
    return granted
}

// The store's writes, one after another, so a save asked for after a Clear
// reads the time of the Clear before it writes
let storeTurn: Promise<unknown> = Promise.resolve()
export const inTurn = <T>(task: () => Promise<T>): Promise<T> => {
    const run = storeTurn.then(task)
    storeTurn = run.catch(() => {})
    return run
}

const isQuotaError = (e: any) => e?.name === 'QuotaExceededError'

// A full disk, or the browser's share of it: the oldest fifth goes, once.
// Copies not known removed go first, in the cap's order, and known removals
// only if those aren't enough, the oldest removal first, stopping once enough
// is free (archive-store.ts pruneArchive, removalsToo). No share is held to
// here, so no removal goes that the room didn't need; the daily prune holds
// them to it. Its transaction only deletes, so the browser lets it through
// with no room left, and its marks and counts follow (writeHeld). Until a
// save gets through again, a later failure makes no more room, since the disk
// is full for other reasons and pruning again would only empty the archive.
// Kept in storage, as the worker stops between saves. The daily and over-cap
// prunes write in their one transaction, as 0.0.6.1's did: a full disk shows
// first as a save that fails, which makes room here.
let roomMade: Promise<boolean> | undefined
const wasRoomMade = () =>
    (roomMade ??= browser.storage.local.get({ [ROOM_MADE_KEY]: false }).then(
        stored => (stored as Record<string, unknown>)[ROOM_MADE_KEY] === true,
        () => false,
    ))
const makeRoomOnce = async (): Promise<boolean> => {
    if (await wasRoomMade()) return false
    roomMade = Promise.resolve(true)
    await browser.storage.local.set({ [ROOM_MADE_KEY]: true }).catch(() => {})
    const now = Date.now()
    const { bytes } = await archiveUsage()
    const { days } = await currentSettings()
    const before = { held: heldWrites, stored: await storedWrites() }
    const keep = async (writes: PruneWrites) => {
        if (!hasWrites(writes)) return
        heldWrites = joinWrites(before.held, writes)
        await keepStored(joinWrites(before.stored, heldWrites))
    }
    try {
        await pruneArchive(days, Math.floor(bytes * 0.8), now, await watchedNames(), {
            removalsToo: true,
            beforeCommit: keep,
        })
    } catch (e) {
        // Its deletes didn't go in, so neither do its marks
        heldWrites = before.held
        await keepStored(before.stored)
        throw e
    }
    await writeHeld(now)
    return true
}

// What a full disk's prune leaves to write (archive-store.ts PruneWrites): its
// own transaction only deletes, as Chrome and Edge refuse a commit whose
// writes don't fit in the room left, and these follow in a second one once
// the deletes have made room. Kept in storage before the deletes go in
// (pruneArchive beforeCommit), so neither that second write refused nor the
// worker stopping between the two loses a mark, and held in memory too, so
// the weekly reads pass the removals waiting for theirs (archive-watch.ts
// rereadWeekly). Any refused are written at the next prune. Every prune runs
// in the store's turn (inTurn), so none of this is read and written by two at
// once.
let heldWrites: PruneWrites | undefined
const isIdList = (ids: unknown): ids is string[] => Array.isArray(ids) && ids.every(id => typeof id === 'string')
const isPruneWrites = (writes: any): writes is PruneWrites =>
    !!writes &&
    typeof writes === 'object' &&
    isIdList(writes.comments) &&
    isIdList(writes.posts) &&
    isIdList(writes.threads) &&
    (writes.postTotals === undefined || typeof writes.postTotals === 'boolean')
const hasWrites = (writes: PruneWrites | undefined): writes is PruneWrites =>
    !!writes && (!!writes.comments.length || !!writes.posts.length || !!writes.threads.length || !!writes.postTotals)
const joinWrites = (a: PruneWrites | undefined, b: PruneWrites | undefined): PruneWrites | undefined =>
    !a || !b
        ? a || b
        : {
              comments: [...new Set([...a.comments, ...b.comments])],
              posts: [...new Set([...a.posts, ...b.posts])],
              threads: [...new Set([...a.threads, ...b.threads])],
              ...(a.postTotals || b.postTotals ? { postTotals: true } : {}),
          }
const storedWrites = async (): Promise<PruneWrites | undefined> => {
    const stored = await browser.storage.local.get(PRUNE_WRITES_KEY).catch(() => ({}))
    const writes = (stored as Record<string, unknown>)[PRUNE_WRITES_KEY]
    return isPruneWrites(writes) ? writes : undefined
}
const keepStored = (writes: PruneWrites | undefined) =>
    (writes
        ? browser.storage.local.set({ [PRUNE_WRITES_KEY]: writes })
        : browser.storage.local.remove(PRUNE_WRITES_KEY)
    ).catch(() => {})
// Writes those held, and then none are. A refusal is logged and they wait.
const writeHeld = async (now: number) => {
    const writes = joinWrites(await storedWrites(), heldWrites)
    if (!hasWrites(writes)) return
    try {
        await writePruned(writes, now)
    } catch (e) {
        console.log(
            "[reveddit] personal archive: a prune's marks and counts wait for the next",
            String((e as any)?.name || e),
        )
        return
    }
    heldWrites = undefined
    await keepStored(undefined)
}
// The known removals whose lapsed mark waits to be written
export const lapsingIds = async (): Promise<Set<string>> => {
    const writes = joinWrites(await storedWrites(), heldWrites)
    return new Set([...(writes?.comments || []), ...(writes?.posts || [])])
}
const roomFound = async () => {
    if (!(await wasRoomMade())) return
    roomMade = Promise.resolve(false)
    await browser.storage.local.remove(ROOM_MADE_KEY).catch(() => {})
}

// The cap holds between the daily prunes too: a page can send large comments
// faster than a day. Checked from the stored totals, at most once a minute.
// The removals' share is held to at each prune: found a few at a time, they
// can't outgrow it much in a day, and the store keeps no running total of them.
let capCheckedAt = -Infinity
export const keepUnderCap = async (now: number) => {
    if (isFresh(capCheckedAt, MINUTE_MS, now)) return
    capCheckedAt = now
    await writeHeld(now)
    if ((await archiveUsage()).bytes > _archiveLimits.capBytes) {
        await pruneArchive((await currentSettings()).days, _archiveLimits.capBytes, now, await watchedNames(), {
            removalsBytes: _archiveLimits.removalsBytes,
        })
    }
}

const FORBIDDEN = { ok: false, error: 'forbidden' }

// The hour's automatic checks of copies on communities' comment pages, across
// every such page (LISTING_CHECKS_PER_HOUR): when each read went. Kept in
// session storage on Chrome and Edge, so a worker that stops keeps the count;
// in memory on Firefox, whose background page lives on, and on a Chrome with
// no session storage, where it starts over with the worker, as the checks'
// pace does. A person's own check isn't counted, and thread pages keep their
// own rule, a few a visit.
const LISTING_READS_KEY = 'personal_archive_listing_reads'
const HOUR_MS = 60 * MINUTE_MS
let listingReads: number[] = []
let listingReadsLoaded: Promise<void> | undefined
const loadListingReads = () =>
    (listingReadsLoaded ??= (async () => {
        const stored: Record<string, any> | undefined = await workerSession()
            ?.get(LISTING_READS_KEY)
            .catch(() => undefined)
        const times = stored?.[LISTING_READS_KEY]
        if (Array.isArray(times)) {
            listingReads = [...times.filter(t => typeof t === 'number' && Number.isFinite(t)), ...listingReads]
        }
    })())
const keepListingReads = () =>
    workerSession()
        ?.set({ [LISTING_READS_KEY]: listingReads })
        .catch(() => {})
// Up to wanted of what's left of the hour, taken now, and whether the hour's
// cap was halved, as for a day after an extra read met a 429
// (request-gates.ts extrasHalved). A time to come, as after the clock went
// back, counts as long ago.
const takeListingChecks = async (wanted: number, now: number) => {
    await loadListingReads()
    const halved = await extrasHalved()
    const cap = halved ? LISTING_CHECKS_PER_HOUR / 2 : LISTING_CHECKS_PER_HOUR
    listingReads = listingReads.filter(t => isFresh(t, HOUR_MS, now))
    const granted = Math.max(0, Math.min(wanted, cap - listingReads.length))
    listingReads.push(...Array<number>(granted).fill(now))
    if (granted) keepListingReads()
    return { granted, halved }
}
// Those taken at that time that no page was read for, as when the check
// stopped first
const giveBackListingChecks = (unread: number, at: number) => {
    let given = 0
    for (; given < unread; given++) {
        const taken = listingReads.lastIndexOf(at)
        if (taken < 0) break
        listingReads.splice(taken, 1)
    }
    if (given) keepListingReads()
}

// Whether a thread offers the archive (archive-invite.ts): while it's off as
// it starts, never turned off or cleared, which is an answer too, and until a
// person closes the offer
const threadInvites = async (settings: ArchiveSettings) => {
    if (settings.on || settings.resetAt) return false
    const stored = await browser.storage.local.get({ [THREAD_INVITE_CLOSED]: false }).catch(() => undefined)
    return stored?.[THREAD_INVITE_CLOSED] === false
}
// A person's answer to it, by a click on the note: 'on' turns the archive on,
// as the popup's invite does, and 'no' closes the offer for good, in the other
// threads open too, each of which shows it
const answerInvite = async (answer: unknown) => {
    if (answer === 'no') {
        await browser.storage.local.set({ [THREAD_INVITE_CLOSED]: true })
        // This stops a tab's saving too, so never once it's on
        if (!(await currentSettings()).on) messageRedditTabs({ action: ARCHIVE_CHANGED, on: false })
        return { ok: true }
    }
    if (answer !== 'on') return FORBIDDEN
    if ((await currentSettings()).on) return { ok: true }
    await setArchiveSettings({ on: true })
    dlog('ui', '[reveddit] personal archive turned on from a thread')
    return { ok: true }
}

export const handleArchiveMessage = async (request: any, rawSender: chrome.runtime.MessageSender | undefined) => {
    const sender = senderOf(rawSender)
    const action = request?.action
    if (!sender) {
        // The options page of Chrome's incognito copy says the copies live in
        // normal windows, and its removals page that private windows keep none
        if (chrome.extension?.inIncognitoContext) {
            if (action === ARCHIVE_USAGE) return { ok: false, incognito: true }
            if (action === ARCHIVE_REMOVALS || action === ARCHIVE_THREAD) return { ok: false, private: true }
        }
        return FORBIDDEN
    }
    if ('extensionPage' in sender) {
        if (
            action === ARCHIVE_REMOVALS ||
            action === ARCHIVE_FORGET ||
            action === ARCHIVE_REMOVALS_CHECK ||
            action === ARCHIVE_THREAD
        ) {
            return removalsPage(request, sender.tab)
        }
        if (action === ARCHIVE_WATCH) return watchMessage(request, await pageTab(sender, request.tabId), !sender.tab)
        if (action === ARCHIVE_NEW_REMOVALS) return newRemovals(await pageTab(sender, request.tabId))
        if (action === ARCHIVE_USAGE) return { ok: true, ...(await archiveUsage()) }
        if (action === ARCHIVE_CLEAR) {
            await inTurn(async () => {
                try {
                    await setArchiveSettings({ cleared: true })
                } finally {
                    // The copies go even if the setting's write failed, and the
                    // setting is read afresh through currentSettings
                    settings = undefined
                    await clearArchive()
                    // What watching's reads left to check was of copies gone,
                    // and so was what a full disk's prune left to write
                    await browser.storage.local.remove(WATCH_CHECKS_KEY).catch(() => {})
                    heldWrites = undefined
                    await keepStored(undefined)
                }
            })
            dlog('ui', '[reveddit] personal archive cleared from the options page')
            return { ok: true }
        }
        return FORBIDDEN
    }
    const { tab, url } = sender
    const now = Date.now()
    // Each message says where its tab is, in case tabs.onUpdated hasn't yet
    await noteTabAddress(tab, tab.url, now)
    if (action === ARCHIVE_INVITE) return answerInvite(request.answer)
    if (action === OPEN_REMOVALS) return openRemovals(tab, request.community)
    const settingsNow = await currentSettings()
    if (!settingsNow.on) {
        return action === ARCHIVE_STATE && (await threadInvites(settingsNow))
            ? { ok: false, error: 'off', invite: true }
            : { ok: false, error: 'off' }
    }
    if (action === ARCHIVE_STATE) {
        // A profile page asks whether it's kept
        if (request.profile === undefined) return { ok: true, on: true }
        return isOwner(request.profile) && threadsFor(tab, url, now).includes(profilePlace(request.profile))
            ? { ok: true, on: true, profile: await profileKept(request.profile, settingsNow) }
            : FORBIDDEN
    }
    if (action === ARCHIVE_PROFILE_SAVE || action === ARCHIVE_PROFILE_DROP) {
        return profileMessage(request, tab, url, now)
    }
    if ((action === ARCHIVE_POSTS_SHOW || action === ARCHIVE_PROFILE_SHOW) && request.reddit !== undefined) {
        return listedRedditMessage(request, tab, url, now)
    }
    if (PROFILE_JUDGE_ACTIONS.includes(action)) return profileJudgeMessage(request, tab, url, now)
    if (LISTING_ACTIONS.includes(action)) return listingMessage(request, tab, url, now)
    if (action === ARCHIVE_POSTS_SAVE) return saveListedPosts(request, tab, url, now)
    if (POSTS_ACTIONS.includes(action)) return newPostsMessage(request, tab, url, now)
    if (action === ARCHIVE_SAVE) {
        const comments = request.comments
        if (!Array.isArray(comments) || comments.length > MAX_SAVE_BATCH) return FORBIDDEN
        // The thread's post, read live at its top (Step 3): one at most
        const posts = request.posts ?? []
        if (!Array.isArray(posts) || posts.length > 1) return FORBIDDEN
        const at = Date.now()
        const threads = threadsFor(tab, url, at)
        // The thread's title, kept for the removals page: only for a thread
        // this page or tab showed, and never a stand-in, which is dropped
        // with no harm to the comments
        const titles = new Map<string, string>()
        if (POST.test(request.post) && threads.includes(request.post) && isTitle(request.title)) {
            titles.set(request.post, request.title)
        }
        return savedAnswer(() =>
            inTurn(async () => {
                const { on, resetAt } = await currentSettings()
                // Not a comment's shape, or of a thread this page or tab didn't
                // show, or read before it was last turned off or cleared, or
                // claiming a later time than now: dropped, and the rest kept
                const fit = comments.filter(
                    c =>
                        on &&
                        isPageComment(c) &&
                        threads.includes(c.post) &&
                        c.seen >= resetAt &&
                        c.seen <= at + MINUTE_MS,
                )
                // The same for the post, which must be the thread's own
                const fitPosts = posts.filter(
                    p =>
                        on &&
                        isPagePost(p) &&
                        p.id === request.post &&
                        threads.includes(p.id) &&
                        p.seen >= resetAt &&
                        p.seen <= at + MINUTE_MS,
                )
                if (!fit.length && !fitPosts.length && !(on && titles.size)) return 0
                const marks = await watchMarks()
                const saved = fit.length || titles.size ? await keepComments(fit, titles, 'thread', marks) : 0
                if (fitPosts.length) await keepPosts(fitPosts, 'thread', marks)
                await keepUnderCap(at)
                return saved
            }),
        )
    }
    if (action === ARCHIVE_SHOW || action === ARCHIVE_DROP) {
        const { post, ids } = request
        if (!POST.test(post) || !isIds(ids)) return FORBIDDEN
        // The ids a page found Reddit's mark on, each with the edit it shows:
        // only in a removal's ask, and only ids it asks about
        const marks = request.reddit
        if (
            marks !== undefined &&
            (action !== ARCHIVE_SHOW ||
                request.unsettled === true ||
                !isRedditMarks(marks) ||
                Object.keys(marks).some(id => !ids.includes(id)))
        ) {
            return FORBIDDEN
        }
        // A tombstone is asked about by its own thread's page. Copies are
        // dropped by the page of their thread, or one Reddit moved on from.
        const own =
            action === ARCHIVE_SHOW ? showsPost(tab, url, post) : threadsFor(tab, url, Date.now()).includes(post)
        if (!own) return FORBIDDEN
        // The remote switch stops all a page's tombstones lead to: fills, and
        // drops, so a change in Reddit's markup can't delete the copies
        if (await isMechanismDisabled(DEV_DISABLE_ARCHIVE_FILL_KEY, MECHANISM_ARCHIVE_FILL, false)) {
            return action === ARCHIVE_DROP ? { ok: true, dropped: 0 } : { ok: true, copies: [], later: [] }
        }
        if (action === ARCHIVE_DROP) return { ok: true, dropped: await dropAndTell([[post, ids]]) }
        // The copies of comments the thread no longer shows, before a check:
        // shown, not taken for removals
        const removal = request.unsettled !== true
        const granted = takeAsks(removal ? asked.tombstones : asked.missing, tab.id, ids.length, now)
        const shown = ids.slice(0, granted)
        return {
            ok: true,
            copies: removal ? await removalsShown(post, shown, marks || {}, now) : await shownCopies(post, shown, now),
            later: ids.slice(granted),
        }
    }
    // A thread page's post its page shows removed, whose copy is asked for as a
    // tombstone's is, from that thread's page; or its author's deletion,
    // dropped by the page of its thread or one Reddit moved on from. Both stop
    // with the remote switch for all a page's tombstones lead to. A removal's
    // mark shown with the post's author gone is the deletion of a copy marked
    // watched, which goes, never drawn (finding 174): the moderators' mark
    // asks with authorGone, any other copy shown as the removal, and Reddit's
    // drops watchedOnly, as it says nothing of any other. Reddit's own with
    // its author kept asks naming its mark (reddit), weighed by the edit rule
    // as the copy is marked (showRedditPost): a copy past it under old
    // reddit's box alone goes, as its author's erasure, and tabs hear
    // ARCHIVE_DROPPED; one whose text goes under Reddit's title is shown with
    // its title and any link, and tabs hear ARCHIVE_TEXT_GONE, the asking one
    // too (Review 38, finding 162).
    if (action === ARCHIVE_POST_SHOW || action === ARCHIVE_POST_DROP) {
        const { post, removed, authorGone, watchedOnly, reddit } = request
        if (
            !POST.test(post) ||
            ![authorGone, watchedOnly].every(flag => flag === undefined || flag === true) ||
            (action === ARCHIVE_POST_SHOW ? watchedOnly !== undefined : authorGone !== undefined)
        ) {
            return FORBIDDEN
        }
        if (action === ARCHIVE_POST_SHOW && (typeof removed !== 'boolean' || (authorGone && !removed))) return FORBIDDEN
        if (
            reddit !== undefined &&
            (action !== ARCHIVE_POST_SHOW || removed !== true || authorGone !== undefined || !isRedditPostMark(reddit))
        ) {
            return FORBIDDEN
        }
        const own =
            action === ARCHIVE_POST_SHOW ? showsPost(tab, url, post) : threadsFor(tab, url, Date.now()).includes(post)
        if (!own) return FORBIDDEN
        if (await isMechanismDisabled(DEV_DISABLE_ARCHIVE_FILL_KEY, MECHANISM_ARCHIVE_FILL, false)) {
            return action === ARCHIVE_POST_DROP ? { ok: true, dropped: 0 } : { ok: true }
        }
        if (action === ARCHIVE_POST_DROP || authorGone) {
            const dropped = await inTurn(() => dropPost(post, watchedOnly === true || authorGone === true))
            if (dropped) messageRedditTabs({ action: ARCHIVE_DROPPED, ids: [post] })
            if (action === ARCHIVE_POST_DROP || dropped) return { ok: true, dropped: dropped ? 1 : 0 }
        }
        if (!takeAsks(asked.tombstones, tab.id, 1, now)) return { ok: true, later: true }
        if (reddit) {
            const { kept, dropped, textGone } = await inTurn(() => showRedditPost(post, reddit, now, 'thread'))
            if (dropped) {
                messageRedditTabs({ action: ARCHIVE_DROPPED, ids: [post] })
                return { ok: true, dropped: 1 }
            }
            if (textGone) messageRedditTabs({ action: ARCHIVE_TEXT_GONE, ids: [post] })
            return { ok: true, ...(kept && { copy: asShownPost(kept) }) }
        }
        const kept = await inTurn(() => showPost(post, removed, now))
        return { ok: true, ...(kept && { copy: asShownPost(kept) }) }
    }
    if (action === ARCHIVE_KEPT || action === ARCHIVE_CHECK) {
        const { post, ids } = request
        // Only for the thread the page shows
        if (!POST.test(post) || !showsPost(tab, url, post)) return FORBIDDEN
        if (action === ARCHIVE_KEPT) {
            const { paused } = await watchMarks()
            // Whether checks are on, so no note offers one that's switched off
            return { ok: true, kept: await keptOfPost(post, paused), checks: !(await checksOff()) }
        }
        return isIds(ids) ? checkThread(post, ids, request.asked === true) : FORBIDDEN
    }
    return FORBIDDEN
}

// A save's answer: how many it kept. Out of room, room is made once and the
// batch tried again.
const savedAnswer = async (save: () => Promise<number>) => {
    try {
        const kept = await save().catch(async e => {
            if (!isQuotaError(e) || !(await inTurn(makeRoomOnce).catch(() => false))) throw e
            return save()
        })
        roomFound().catch(() => {})
        return { ok: true, kept }
    } catch (e) {
        console.log('[reveddit] personal archive: a save failed', String((e as any)?.name || e))
        return { ok: false, error: 'not saved' }
    }
}

// What a page gets of the copies it shows, filled or placed: removals found
// (how), each one's byReddit set or cleared as showCopies takes it, or copies
// of comments the thread no longer shows, and whether each was read only on a
// community's comment page or its author's profile page, which its words say
const asShown = ({
    id,
    author,
    html,
    readAt,
    created,
    score,
    removedAt,
    byReddit,
    deletedAt,
    listingOnly,
    profileOnly,
    subreddit,
}: KeptComment): ShownCopy => ({
    id,
    author,
    html,
    readAt,
    ...(created && { created }),
    ...(score !== undefined && { score }),
    ...(removedAt && { removedAt }),
    ...(removedAt && byReddit && { byReddit }),
    ...(deletedAt && { deleted: true as const }),
    ...(listingOnly && { listingOnly: true as const, subreddit }),
    ...(profileOnly && { profileOnly }),
})
// A thread page's post's copy: what was read of it, with its title and link,
// and when it was found removed, and whether by Reddit, and whether it was
// read only on its author's profile page, which its words say (Step 4)
const asShownPost = ({
    id,
    author,
    html,
    readAt,
    created,
    score,
    removedAt,
    byReddit,
    title,
    link,
    profileOnly,
}: KeptPost): ShownCopy => ({
    id,
    author,
    html,
    readAt,
    ...(created && { created }),
    ...(score !== undefined && { score }),
    ...(removedAt && { removedAt }),
    ...(removedAt && byReddit && { byReddit }),
    title,
    ...(link && { link }),
    ...(profileOnly && { profileOnly }),
})
// On a community's comment page, where each copy is of its own thread: with
// that thread's post, community and title, where kept, for its "on" line
const asListed = (kept: KeptComment, titles: Map<string, string>): ShownCopy => ({
    ...asShown(kept),
    post: kept.post,
    subreddit: kept.subreddit,
    ...(titles.has(kept.post) && { title: titles.get(kept.post) }),
})
// Ids by the thread each record is of, for the store's calls a thread at a
// time; an id with no record is of fallback's, or of none
const byPost = (ids: string[], records: KeptComment[], fallback = ''): [string, string[]][] => {
    const postOf = new Map(records.map(kept => [kept.id, kept.post]))
    const groups = new Map<string, string[]>()
    for (const id of ids) {
        const post = postOf.get(id) || fallback
        if (!post) continue
        const group = groups.get(post)
        if (group) group.push(id)
        else groups.set(post, [id])
    }
    return [...groups]
}
const shownCopies = async (
    post: string,
    ids: string[],
    now: number,
    how?: RemovalHow,
    byReddit?: Map<string, boolean>,
): Promise<ShownCopy[]> => (await inTurn(() => showCopies(post, ids, now, how, byReddit))).map(asShown)

// A page's removal ask: the moderators' tombstones and old reddit's
// "[removed]" it found, and the comments it found Reddit's mark on (marks),
// each with the edit it shows. The edit rule comes first, before anything is
// marked, in the same turn: a copy past it is its author's erasure, dropped
// as a deletion's is (dropCopies, and tabs hear ARCHIVE_DROPPED), unless it's
// a known removal already, which stays as it was, but not one marked watched,
// whose author's erasure wins (Step 4, held low 122). The rest of Reddit's
// set byReddit, and the moderators' clear it.
const removalsShown = async (post: string, ids: string[], marks: Record<string, number>, now: number) => {
    const { dropped, shown } = await inTurn(async () => {
        const named = ids.filter(id => id in marks)
        const records = named.length ? await keptUnder(post, named) : []
        const past = records.filter(kept => pastEditRule(marks[kept.id], kept.readAt))
        const erased = past.filter(kept => !kept.removedAt || kept.watched)
        const stays = new Set(past.filter(kept => kept.removedAt && !kept.watched).map(kept => kept.id))
        const dropped = erased.length
            ? await dropCopiesOf(
                  byPost(
                      erased.map(kept => kept.id),
                      erased,
                  ),
                  now,
              )
            : []
        const byReddit = new Map(ids.filter(id => !stays.has(id)).map(id => [id, id in marks]))
        const rest = ids.filter(id => !erased.some(kept => kept.id === id))
        return { dropped, shown: await showCopies(post, rest, now, 'thread', byReddit) }
    })
    if (dropped.length) messageRedditTabs({ action: ARCHIVE_DROPPED, ids: dropped })
    return shown.map(asShown)
}

// Drops the copies, a thread's at a time, and a page showing one of them, in
// any tab, leaves a tombstone in its place or takes it down (archive-fill.ts
// dropKeptCopies). Tabs hear only of the copies dropped, never of one kept as
// a removal.
const dropCopiesOf = async (groups: [string, string[]][], now = Date.now()) => {
    const dropped: string[] = []
    for (const [post, ids] of groups) dropped.push(...(await dropCopies(post, ids, now)))
    return dropped
}
// wanted: asked again in the store's turn, as a watch read asks whether its
// person is still watched (archive-watch.ts)
export const dropAndTell = async (groups: [string, string[]][], wanted?: () => Promise<boolean>) => {
    const dropped = await inTurn(async () => (!wanted || (await wanted()) ? dropCopiesOf(groups) : []))
    if (dropped.length) messageRedditTabs({ action: ARCHIVE_DROPPED, ids: dropped })
    return dropped.length
}

// Checks stop with either remote switch: their own, and the one for all a
// page's tombstones lead to, since a check reads the same markup names
// (parse_html/new.ts ownCommentVerdict) and shows and drops copies too
export const checksOff = async () =>
    (await isMechanismDisabled(DEV_DISABLE_ARCHIVE_CHECK_KEY, MECHANISM_ARCHIVE_CHECK, false)) ||
    (await isMechanismDisabled(DEV_DISABLE_ARCHIVE_FILL_KEY, MECHANISM_ARCHIVE_FILL, false))

// The copies a page's check on its own reads: those due one (dueForCheck),
// but none of a paused watch (ofPausedWatch), which a page open since before
// the pause may still ask about. What was read on Reddit is checked as
// anyone's.
const dueOnItsOwn = async <T extends KeptComment | KeptPost>(kept: T[], now: number): Promise<T[]> => {
    const { paused } = await watchMarks()
    return kept.filter(record => dueForCheck(record, now) && !ofPausedWatch(record, paused))
}

// A check (archive-check.ts), on its own as a thread settles or one its person
// asked for, and what each verdict does: a moderator's removal is marked, and
// never read again on its own, and so is Reddit's own, with byReddit, under
// the edit rule: past it, Reddit's mark is its author's erasure, a deletion;
// its author's deletion drops the copy, a bare record left while copies under
// it hold it up (dropCopies); a comment found live isn't shown or read again
// on its own until it's read live or a removal shows (markLive, K1); an
// unknown isn't read again on its own for a day (dueForCheck). The page never
// hears of an edit. A person's own check reads whatever they asked about,
// and one on its own waits after a 429 until the person's own posts and
// comments have been read (readOwnPages, extra). A thread closed to the
// reading account (archive-check.ts: the person's login, or the only account
// there is) leaves every comment asked about but those read unknown, and the
// answer says so: its page reads no more of it on its own that visit. A few
// comments at once; the rest wait. Turned off or
// cleared meanwhile, the check stops and changes nothing. Its one log line
// holds counts only.
const checkThread = async (post: string, ids: string[], asked: boolean) => {
    if (await checksOff()) return { ok: false, error: 'off' }
    const stillWanted = wantedSince((await currentSettings()).resetAt)
    const now = Date.now()
    const kept = await keptUnder(post, ids.slice(0, MAX_CHECKED_AT_ONCE))
    const records = asked ? kept : await dueOnItsOwn(kept, now)
    const read = await readOwnPages(records, stillWanted, !asked)
    if ('error' in read) return { ok: false, error: read.error }
    const { verdicts, stopped, gated } = read
    if (stopped === 'off' || !(await stillWanted())) return { ok: false, error: 'off' }
    const answered = new Set(Object.keys(weighVerdicts(records, read)).filter(id => verdicts[id] !== 'unknown'))
    const unknown = gated ? ids.filter(id => !answered.has(id)) : idsOf(verdicts, 'unknown')
    const { copies, counts } = await recordVerdicts(records, verdicts, unknown, post, (found, byReddit) =>
        shownCopies(post, found, Date.now(), 'check', byReddit),
    )
    logCheck(asked ? 'an asked check' : 'a check', counts, unknown.length, gated, stopped)
    return {
        ok: true,
        verdicts,
        copies,
        later: gated ? [] : [...read.later, ...ids.slice(MAX_CHECKED_AT_ONCE)],
        ...(stopped && { stopped }),
        ...(gated && { gated: true }),
    }
}

// Whether a check still goes on: the archive on, and not cleared since it began
export const wantedSince = (resetAt: number) => async () => {
    const settingsNow = await currentSettings()
    return settingsNow.on && settingsNow.resetAt === resetAt
}
const idsOf = (verdicts: Record<string, CheckVerdict>, verdict: CheckVerdict) =>
    Object.keys(verdicts).filter(id => verdicts[id] === verdict)

// A post check's 'reddit' weighed against each record, as weighVerdicts
// weighs a comment's: old reddit's admin_takedown box alone, past the edit
// rule, is its author's erasure, 'deleted'. Reddit's title is never undone:
// returned with the edit its page showed, for the store, which deletes the
// kept text of a copy past the rule as it marks it, unless it's a known
// removal already (recordPostChecks; Review 37, finding 155).
const weighPostVerdicts = (
    records: KeptPost[],
    verdicts: Record<string, CheckVerdict>,
    { edits, retitled }: { edits: Record<string, number>; retitled: string[] },
): Record<string, number> => {
    const titled: Record<string, number> = {}
    for (const post of records) {
        if (verdicts[post.id] !== 'reddit') continue
        const edited = edits[post.id] ?? NOT_EDITED
        if (retitled.includes(post.id)) titled[post.id] = edited
        else if (pastPostEditRule(edited, post)) verdicts[post.id] = 'deleted'
    }
    return titled
}

// What the reads said, weighed against each record: Reddit's mark on a
// comment edited since its copy's words were last read live is its author's
// erasure; and only a person's own check reads a comment known removed, whose
// author deleting it afterwards leaves the removal as it was (dropCopies),
// which new reddit's page draws as its author's deletion: the moderators', or
// Reddit's own. A copy marked watched is never so kept: its author's deletion
// wins, and dropCopies drops it (Step 4, finding 46).
const weighVerdicts = (
    records: KeptComment[],
    { verdicts, edits }: { verdicts: Record<string, CheckVerdict>; edits: Record<string, number> },
) => {
    for (const kept of records) {
        if (verdicts[kept.id] === 'reddit' && pastEditRule(edits[kept.id] ?? 0, kept.readAt)) {
            verdicts[kept.id] = 'deleted'
        }
        if (kept.removedAt && !kept.watched && verdicts[kept.id] === 'deleted') {
            verdicts[kept.id] = kept.byReddit ? 'reddit' : 'removed'
        }
    }
    return verdicts
}

// Each verdict into the store, a thread at a time: removals marked and their
// copies returned (show), deletions dropped, live ones marked so, and removals
// and unknowns not read again on their own (markChecked). An id with no record
// is of fallback's thread.
const recordVerdicts = async (
    records: KeptComment[],
    verdicts: Record<string, CheckVerdict>,
    unknown: string[],
    fallback: string,
    show: (found: string[], byReddit: Map<string, boolean>) => Promise<ShownCopy[]>,
) => {
    const [removed, byReddit, deleted, live] = (['removed', 'reddit', 'deleted', 'live'] as const).map(verdict =>
        idsOf(verdicts, verdict),
    )
    const found = [...removed, ...byReddit]
    const copies = found.length ? await show(found, new Map(found.map(id => [id, verdicts[id] === 'reddit']))) : []
    if (deleted.length) await dropAndTell(byPost(deleted, records, fallback))
    for (const [post, ids] of byPost(live, records, fallback)) await inTurn(() => markLive(post, ids, Date.now()))
    for (const [post, ids] of byPost([...found, ...unknown], records, fallback)) {
        await inTurn(() => markChecked(post, ids, Date.now()))
    }
    return {
        copies,
        counts: { removed: removed.length, byReddit: byReddit.length, deleted: deleted.length, live: live.length },
    }
}

const logCheck = (
    which: string,
    counts: { removed: number; byReddit: number; deleted: number; live: number; held?: number },
    unknown: number,
    gated: boolean | undefined,
    stopped: string | undefined,
) =>
    dlog(
        'verify',
        `[reveddit] personal archive: ${which} found ` +
            `${counts.removed} removed, ${counts.byReddit} removed by Reddit, ${counts.deleted} deleted, ` +
            `${counts.live} live, ` +
            (counts.held !== undefined ? `${counts.held} under Reddit's banner alone, ` : '') +
            `${unknown} unknown` +
            (gated ? ', a thread closed to the reading account' : '') +
            (stopped ? `, stopped (${stopped})` : ''),
    )

// --- A community's comment page (Step 2, archive-listing.ts) ---

const LISTING_ACTIONS = [
    ARCHIVE_LISTING_SAVE,
    ARCHIVE_LISTING_GAPS,
    ARCHIVE_LISTING_SHOW,
    ARCHIVE_LISTING_CHECK,
    ARCHIVE_LISTING_DROP,
]

// Each message is bound to the community whose comment page the tab shows: a
// save or a drop to that page or one the tab just left, as a thread's are, the
// rest to the page it shows now. Every comment named must be of that
// community. Its own remote switch stops all of it; a copy's showing and
// dropping stop with the fills' switch too, and checks with the checks'.
const listingMessage = async (request: any, tab: chrome.tabs.Tab & { id: number }, url: string, now: number) => {
    const { action, community } = request
    if (!isCommunity(community)) return FORBIDDEN
    const bound =
        action === ARCHIVE_LISTING_SAVE || action === ARCHIVE_LISTING_DROP
            ? threadsFor(tab, url, now).includes(listingPlace(community))
            : showsCommunity(tab, url, community)
    if (!bound) return FORBIDDEN
    if (await isMechanismDisabled(DEV_DISABLE_ARCHIVE_LISTING_KEY, MECHANISM_ARCHIVE_LISTING, false)) {
        return { ok: false, error: 'off' }
    }
    if (action === ARCHIVE_LISTING_SAVE) return saveListed(request, community)
    if (action === ARCHIVE_LISTING_GAPS) {
        const { listed, renderedAt, first } = request
        if (!isListed(listed) || !isTime(renderedAt) || typeof first !== 'boolean') return FORBIDDEN
        const stretch = listed.map(({ id, created }) => ({ id, created }))
        const answer = await inTurn(async () =>
            listingGaps(community, stretch, renderedAt, first, now, (await watchMarks()).paused),
        )
        // Whether checks are on, so no copy offers one that's switched off
        return { ok: true, ...answer, checks: !(await checksOff()) }
    }
    const { ids } = request
    if (!isIds(ids)) return FORBIDDEN
    if (action === ARCHIVE_LISTING_CHECK) return checkListing(community, ids, request.asked === true)
    // A removal the listing itself shows is only Reddit's mark on a comment it
    // lists: a moderator's removal leaves it unlisted. So a removal's ask names
    // each id with the edit it shows.
    const marks = request.reddit
    const removal = action === ARCHIVE_LISTING_SHOW && request.unsettled !== true
    if (
        marks !== undefined
            ? !removal ||
              !isRedditMarks(marks) ||
              ids.some(id => !(id in marks)) ||
              Object.keys(marks).length !== ids.length
            : removal
    ) {
        return FORBIDDEN
    }
    if (await isMechanismDisabled(DEV_DISABLE_ARCHIVE_FILL_KEY, MECHANISM_ARCHIVE_FILL, false)) {
        return action === ARCHIVE_LISTING_DROP ? { ok: true, dropped: 0 } : { ok: true, copies: [], later: [] }
    }
    if (action === ARCHIVE_LISTING_DROP) {
        return { ok: true, dropped: await dropAndTell(byPost(ids, await keptInCommunity(community, ids))) }
    }
    const granted = takeAsks(removal ? asked.tombstones : asked.missing, tab.id, ids.length, now)
    const shown = ids.slice(0, granted)
    return {
        ok: true,
        copies: removal
            ? await listedRemovalsShown(community, shown, marks, now)
            : await listedShown(community, shown, now),
        later: ids.slice(granted),
    }
}

// The posts a community's page of posts shows (Step 3), each of that
// community, bound to it as a comment page's saves are, and off with the
// listings' remote switch. Its new posts, or its other pages, whose posts are
// only glimpsed; old reddit's cards come without their text.
const saveListedPosts = async (request: any, tab: chrome.tabs.Tab & { id: number }, url: string, now: number) => {
    const { community, from, posts } = request
    if (!isCommunity(community) || (from !== 'new' && from !== 'ranked')) return FORBIDDEN
    if (!Array.isArray(posts) || posts.length > MAX_SAVE_BATCH) return FORBIDDEN
    if (!threadsFor(tab, url, now).includes(postsPlace(community))) return FORBIDDEN
    if (await isMechanismDisabled(DEV_DISABLE_ARCHIVE_LISTING_KEY, MECHANISM_ARCHIVE_LISTING, false)) {
        return { ok: false, error: 'off' }
    }
    const wanted = community.toLowerCase()
    const at = Date.now()
    return savedAnswer(() =>
        inTurn(async () => {
            const { on, resetAt } = await currentSettings()
            const fit = posts.filter(
                p =>
                    on &&
                    isPagePost(p) &&
                    p.subreddit.toLowerCase() === wanted &&
                    p.seen >= resetAt &&
                    p.seen <= at + MINUTE_MS,
            )
            if (!fit.length) return 0
            const kept = await keepPosts(fit, from, await watchMarks())
            await keepUnderCap(at)
            return kept
        }),
    )
}

// The comments a community's comment page lists, each with no parent, as the
// listing gives none, and of that community, with their threads' titles,
// each only for a thread a comment saved is of, and never a stand-in
const saveListed = async (request: any, community: string) => {
    const { comments, titles } = request
    if (!Array.isArray(comments) || comments.length > MAX_SAVE_BATCH) return FORBIDDEN
    if (
        titles !== undefined &&
        (!titles || typeof titles !== 'object' || Array.isArray(titles) || Object.keys(titles).length > MAX_SAVE_BATCH)
    ) {
        return FORBIDDEN
    }
    const wanted = community.toLowerCase()
    const at = Date.now()
    return savedAnswer(() =>
        inTurn(async () => {
            const { on, resetAt } = await currentSettings()
            const fit = comments.filter(
                c =>
                    on &&
                    isPageComment(c) &&
                    c.parent === '' &&
                    c.subreddit.toLowerCase() === wanted &&
                    c.seen >= resetAt &&
                    c.seen <= at + MINUTE_MS,
            )
            if (!fit.length) return 0
            const kept = new Map<string, string>()
            for (const [post, title] of Object.entries(titles || {})) {
                if (POST.test(post) && isTitle(title) && fit.some(c => c.post === post)) kept.set(post, title)
            }
            const saved = await keepComments(fit, kept, 'listing', await watchMarks())
            await keepUnderCap(at)
            return saved
        }),
    )
}

// The copies of comments a community's comment page no longer lists, before a
// check: shown, not taken for removals
const listedShown = async (community: string, ids: string[], now: number): Promise<ShownCopy[]> => {
    const { shown, titles } = await inTurn(() => showListedCopies(community, ids, now))
    return shown.map(kept => asListed(kept, titles))
}

// The comments it lists with Reddit's mark: the edit rule first, as on a
// thread's page (removalsShown), a watched person's erasure winning there too,
// then the rest marked Reddit's removals
const listedRemovalsShown = (community: string, ids: string[], marks: Record<string, number>, now: number) =>
    redditMarksShown(
        wanted => keptInCommunity(community, wanted),
        (wanted, at, how, byReddit) => showListedCopies(community, wanted, at, how, byReddit),
        ids,
        marks,
        now,
    )
// The same for any page that lists comments without their threads, by the
// records of the ids that are its own (kept) and its way of showing them
// (show)
const redditMarksShown = async (
    kept: (ids: string[]) => Promise<KeptComment[]>,
    show: ShowMarked,
    ids: string[],
    marks: Record<string, number>,
    now: number,
) => {
    const { shown, titles } = (await weighRedditMarks(kept, show, ids, marks, now, 'thread'))!
    return shown.map(kept => asListed(kept, titles))
}
type ShowMarked = (
    ids: string[],
    now: number,
    how: RemovalHow,
    byReddit: Map<string, boolean>,
) => Promise<{ shown: KeptComment[]; titles: Map<string, string> }>
// Reddit's mark on the comments named, with the edit each read showed, in one
// store turn: past the edit rule, its author's erasure, its copy dropped,
// unless it's a known removal not marked watched, which stays as it was; the
// rest marked Reddit's removals, how as the read showed them. Tabs hear of
// the copies dropped. Returns the records shown, their threads' titles, the
// ids of the copies that went, and of those it found removed, which nothing
// had found before; or nothing, where wanted, asked in the turn, says the
// read no longer counts (archive-watch.ts)
const weighRedditMarks = async (
    kept: (ids: string[]) => Promise<KeptComment[]>,
    show: ShowMarked,
    ids: string[],
    marks: Record<string, number>,
    now: number,
    how: RemovalHow,
    wanted?: () => Promise<boolean>,
) => {
    const weighed = await inTurn(async () => {
        if (wanted && !(await wanted())) return undefined
        const records = await kept(ids)
        const known = new Set(records.filter(kept => kept.removedAt).map(kept => kept.id))
        const past = records.filter(kept => pastEditRule(marks[kept.id], kept.readAt))
        const erased = past.filter(kept => !kept.removedAt || kept.watched)
        const stays = new Set(past.filter(kept => kept.removedAt && !kept.watched).map(kept => kept.id))
        const dropped = erased.length
            ? await dropCopiesOf(
                  byPost(
                      erased.map(kept => kept.id),
                      erased,
                  ),
                  now,
              )
            : []
        const rest = ids.filter(id => !erased.some(kept => kept.id === id))
        const byReddit = new Map(rest.filter(id => !stays.has(id)).map(id => [id, true]))
        const { shown, titles } = await show(rest, now, how, byReddit)
        const found = shown.filter(kept => kept.removedAt && !known.has(kept.id)).map(kept => kept.id)
        return { shown, titles, dropped, found }
    })
    if (weighed?.dropped.length) messageRedditTabs({ action: ARCHIVE_DROPPED, ids: weighed.dropped })
    return weighed
}
// Reddit's stand-in as the words of a watched person's comments, in their
// comments listing (archive-watch.ts), with the edit the listing gives each:
// weighed as a profile page's are, how 'listing' as the listing showed them,
// moving no thread's last visit. Returns the ids of the copies it found
// removed and how many went, or nothing where wanted says the read no longer
// counts.
export const watchRedditMarks = async (
    owner: string,
    marks: Record<string, number>,
    now: number,
    wanted: () => Promise<boolean>,
) => {
    const weighed = await weighRedditMarks(
        ids => keptOfAuthor(owner, ids),
        (ids, at, how, byReddit) => showProfileCopies(owner, ids, at, how, byReddit, 'watch check'),
        Object.keys(marks),
        marks,
        now,
        'listing',
        wanted,
    )
    return weighed && { found: weighed.found, dropped: weighed.dropped.length }
}

// A check of copies a page that lists comments no longer lists, as a thread's
// (checkThread), across threads: a community's comment page, of its
// community's, or a person's comments tab, of theirs (kept). One its page
// asks for on its own takes from the hour's checks across every such page,
// and what the hour has no room for waits ('hourly', or 'halved' while the
// hour's cap is halved); a person's own isn't counted, nor waits after a 429
// for the person's own posts and comments to be read first, as one on its
// own does (readOwnPages, extra). A thread closed to the reading account
// leaves its own comments unknown, and the rest wait.
const checkListedComments = async (
    which: string,
    kept: (ids: string[]) => Promise<KeptComment[]>,
    show: (found: string[], byReddit: Map<string, boolean>) => Promise<ShownCopy[]>,
    ids: string[],
    asked: boolean,
) => {
    if (await checksOff()) return { ok: false, error: 'off' }
    const stillWanted = wantedSince((await currentSettings()).resetAt)
    const now = Date.now()
    const all = await kept(ids.slice(0, MAX_CHECKED_AT_ONCE))
    const records = asked ? all : await dueOnItsOwn(all, now)
    const { granted, halved } = asked
        ? { granted: records.length, halved: false }
        : await takeListingChecks(records.length, now)
    const capped = records.slice(granted).map(record => record.id)
    const reading = records.slice(0, granted)
    const read: Awaited<ReturnType<typeof readOwnPages>> = reading.length
        ? await readOwnPages(reading, stillWanted, !asked)
        : { verdicts: {}, edits: {}, retitled: [], later: [], reads: 0 }
    if (!asked) giveBackListingChecks(granted - ('error' in read ? 0 : read.reads), now)
    if ('error' in read) return { ok: false, error: read.error }
    const { verdicts, gated } = read
    const stopped = read.stopped || (capped.length ? (halved ? 'halved' : 'hourly') : undefined)
    if (stopped === 'off' || !(await stillWanted())) return { ok: false, error: 'off' }
    weighVerdicts(reading, read)
    const unknown = idsOf(verdicts, 'unknown')
    const { copies, counts } = await recordVerdicts(reading, verdicts, unknown, '', show)
    logCheck(asked ? `an asked ${which}'s check` : `a ${which}'s check`, counts, unknown.length, gated, stopped)
    return {
        ok: true,
        verdicts,
        copies,
        later: [...read.later, ...capped, ...ids.slice(MAX_CHECKED_AT_ONCE)],
        ...(stopped && { stopped }),
        ...(gated && { gated: true }),
    }
}
const checkListing = (community: string, ids: string[], asked: boolean) =>
    checkListedComments(
        'listing page',
        wanted => keptInCommunity(community, wanted),
        async (found, byReddit) => {
            const { shown, titles } = await inTurn(() =>
                showListedCopies(community, found, Date.now(), 'check', byReddit),
            )
            return shown.map(kept => asListed(kept, titles))
        },
        ids,
        asked,
    )

// --- A person's profile page (Step 4, archive-profile.ts) ---

// A profile's person as an address names one
const isOwner = (name: unknown): name is string => typeof name === 'string' && /^[\w-]{1,32}$/.test(name)
// The person signed in to Reddit here, whose own posts and comments are
// History's, never kept from their own profile page
const isMe = async (name: string) => {
    const stored: Record<string, unknown> = await browser.storage.local
        .get({ last_logged_in_user: '' })
        .catch(() => ({ last_logged_in_user: '' }))
    const me = String(stored.last_logged_in_user || '')
    return !!me && me.toLowerCase() === name.toLowerCase()
}
// Whether a person's profile page is kept: with the profiles switch on, or
// while they're watched whatever it says (Step 4's "Three ways in"); never
// while they're paused, even where their copies stay and other pages keep
// theirs, as the page also judges their copies, and checks one kept only
// while watching them (ofPausedWatch); nor the person's own, nor with the
// remote switch off
const profileKept = async (owner: string, settingsNow: ArchiveSettings) => {
    if (!settingsNow.on || (await isMe(owner))) return false
    if (await isArchiveProfilesOff()) return false
    const watched = watchedNamed(await readWatched(), owner)
    return !watched?.paused && (settingsNow.profiles || !!watched)
}

// --- Watching (Step 4's "Watching") ---

// The people watched (archive-messages.ts watchedOf), read afresh each time,
// and written in a store turn (inTurn) by whatever changes them
export const readWatched = async (): Promise<WatchedPerson[]> => {
    const stored: Record<string, unknown> = await browser.storage.local
        .get({ [WATCHED_KEY]: [] })
        .catch(() => ({ [WATCHED_KEY]: [] }))
    return watchedOf(stored[WATCHED_KEY])
}
export const writeWatched = (people: WatchedPerson[]) => browser.storage.local.set({ [WATCHED_KEY]: people })
export const watchedNamed = (people: WatchedPerson[], name: string) =>
    people.find(person => person.name.toLowerCase() === name.toLowerCase())
// The names of the people watched, paused ones too, whose copies kept only
// while watching the size pass drops first (pruneArchive)
const watchedNames = async () => (await readWatched()).map(person => person.name)
// Whose copies keeping marks, and whose it skips (archive-store.ts WatchMarks)
export const watchMarks = async (): Promise<WatchMarks> => {
    const people = await readWatched()
    const named = (which: (person: WatchedPerson) => boolean) =>
        new Set(people.filter(which).map(person => person.name.toLowerCase()))
    return {
        watched: named(() => true),
        paused: named(person => !!person.paused),
        copiesStay: named(person => !!person.paused && !!person.copiesStay),
    }
}

// The checks watching's reads started (archive-watch.ts), read afresh each
// time, and written in a store turn by whatever changes them: a read, a
// round's checks, a pause, a stop, a clear
export const readQueuedChecks = async (): Promise<Record<string, QueuedChecks>> =>
    queuedChecksOf(await readLocal<unknown>(WATCH_CHECKS_KEY, {}))
export const writeQueuedChecks = (queue: Record<string, QueuedChecks>) =>
    (Object.keys(queue).length
        ? browser.storage.local.set({ [WATCH_CHECKS_KEY]: queue })
        : browser.storage.local.remove(WATCH_CHECKS_KEY)
    ).catch(() => {})
// A person's, at a stop or a pause, as watching reads no more of theirs
export const forgetQueuedChecks = async (name: string) => {
    const queue = await readQueuedChecks()
    const key = name.toLowerCase()
    if (!(key in queue)) return
    delete queue[key]
    await writeQueuedChecks(queue)
}

// The removals page's people watched (removals.tsx), in a tab of this
// browser's own identity, as its removals are, and only while the archive is
// on, whose copies watching keeps; and whether the browser has a Reddit login,
// without which no one is read ("Sign in to Reddit to watch",
// archive-check.ts watchReader); and whether extra reads wait after a 429
// and whether their hourly caps are halved (request-gates.ts extraReadsWait,
// extrasHalved), which the page says. A start names a person as Reddit names
// one, never the person signed in, at most 10 at once, and marks every copy
// of theirs kept already; one of a paused person starts them again. A stop
// deletes the copies kept only while watching them, outright, as forgetting
// does, and tells Reddit tabs so. Their profile tabs hear of either, as of the
// profiles switch. The popup starts a watch too, over the tab it opened over
// (pageTab). Its log lines name no one.
const watchMessage = async (request: any, tab: chrome.tabs.Tab | undefined, fromPopup = false) => {
    if (tab?.id === undefined) return FORBIDDEN
    if (isOtherIdentity(tab)) return { ok: false, private: true }
    const { op, name } = request
    if (op === 'list' ? name !== undefined : (op !== 'start' && op !== 'stop') || !isRedditName(name)) {
        return FORBIDDEN
    }
    if (!(await currentSettings()).on) return { ok: false, error: 'off' }
    if (op === 'list') {
        const people = await readWatched()
        const removed = await removedOf(people.map(person => person.name))
        const stored: Record<string, unknown> = await browser.storage.local
            .get({ last_logged_in_user: '' })
            .catch(() => ({ last_logged_in_user: '' }))
        return {
            ok: true,
            people: people.map(person => ({ ...person, removed: removed.get(person.name.toLowerCase()) || 0 })),
            me: String(stored.last_logged_in_user || ''),
            signedIn: await hasBrowserLogin(),
            wait: await extraReadsWait(),
            halved: await extrasHalved(),
        }
    }
    if (op === 'start') {
        const answer = await inTurn(async (): Promise<{ ok: boolean; error?: string; started?: true }> => {
            if (await isMe(name)) return { ok: false, error: 'me' }
            const people = await readWatched()
            const was = watchedNamed(people, name)
            if (was && !was.paused) return { ok: true }
            if (!was && people.length >= MAX_WATCHED) return { ok: false, error: 'full' }
            const started: WatchedPerson = { name: was?.name ?? name, since: Date.now() }
            await writeWatched(was ? people.map(person => (person === was ? started : person)) : [...people, started])
            await markWatched(name)
            return { ok: true, started: true }
        })
        if (!answer.started) return answer
        messageRedditTabs({ action: ARCHIVE_CHANGED, on: true, profiles: true, owner: name })
        dlog('ui', `[reveddit] personal archive: a watch started from the ${fromPopup ? 'popup' : 'removals page'}`)
        return { ok: true }
    }
    const forgotten = await inTurn(async () => {
        const people = await readWatched()
        const left = people.filter(person => person.name.toLowerCase() !== name.toLowerCase())
        if (left.length !== people.length) await writeWatched(left)
        await forgetQueuedChecks(name)
        return forgetCopies({ author: name, watchOnly: true })
    })
    if (forgotten.length) messageRedditTabs({ action: ARCHIVE_FORGOTTEN, ids: forgotten })
    messageRedditTabs({ action: ARCHIVE_CHANGED, on: true, profiles: true, owner: name })
    dlog(
        'ui',
        `[reveddit] personal archive: a watch stopped from the removals page, ${forgotten.length} kept only while watching forgotten`,
    )
    return { ok: true, forgotten: forgotten.length }
}

// The popup's count of the removals found since the removals page last showed
// them, or "mark all as seen" was pressed (REMOVALS_SEEN_KEY), a watched
// person's too, for the list's row that opens the page, never the toolbar's
// icon: over a tab of this browser's own identity, as the page's removals are,
// and only while the archive is on. Asked the first time, it counts from then,
// so an update shows no pile of the removals found before.
const newRemovals = async (tab: chrome.tabs.Tab | undefined) => {
    if (tab?.id === undefined) return FORBIDDEN
    if (isOtherIdentity(tab)) return { ok: false, private: true }
    if (!(await currentSettings()).on) return { ok: false, error: 'off' }
    const stored = await browser.storage.local.get(REMOVALS_SEEN_KEY).catch(() => undefined)
    if (!stored) return { ok: false, error: 'failed' }
    const seenAt = stored[REMOVALS_SEEN_KEY]
    if (typeof seenAt !== 'number' || !Number.isFinite(seenAt)) {
        await browser.storage.local.set({ [REMOVALS_SEEN_KEY]: Date.now() }).catch(() => {})
        return { ok: true, count: 0 }
    }
    return { ok: true, count: await removalsSince(seenAt) }
}

// Each message is bound to the person whose profile page the tab shows, or one
// it just left, as a thread's saves are: only their posts and comments, each
// with no parent, as a profile page gives none, with their threads' titles,
// each only for a thread a comment saved is of, and never a stand-in; and
// drops of their comments' copies whose words it lists erased
const profileMessage = async (request: any, tab: chrome.tabs.Tab & { id: number }, url: string, now: number) => {
    const { action, owner } = request
    if (!isOwner(owner) || !threadsFor(tab, url, now).includes(profilePlace(owner))) return FORBIDDEN
    if (!(await profileKept(owner, await currentSettings()))) return { ok: false, error: 'off' }
    const theirs = (author: unknown) => typeof author === 'string' && author.toLowerCase() === owner.toLowerCase()
    if (action === ARCHIVE_PROFILE_DROP) {
        const { ids } = request
        if (!isIds(ids)) return FORBIDDEN
        if (await isMechanismDisabled(DEV_DISABLE_ARCHIVE_FILL_KEY, MECHANISM_ARCHIVE_FILL, false)) {
            return { ok: true, dropped: 0 }
        }
        const records = (await keptOfIds(ids)).filter(kept => kept.authorKey === owner.toLowerCase())
        return {
            ok: true,
            dropped: await dropAndTell(
                byPost(
                    records.map(kept => kept.id),
                    records,
                ),
            ),
        }
    }
    const { comments = [], posts = [], titles } = request
    if (!Array.isArray(comments) || comments.length > MAX_SAVE_BATCH) return FORBIDDEN
    if (!Array.isArray(posts) || posts.length > MAX_SAVE_BATCH) return FORBIDDEN
    if (
        titles !== undefined &&
        (!titles || typeof titles !== 'object' || Array.isArray(titles) || Object.keys(titles).length > MAX_SAVE_BATCH)
    ) {
        return FORBIDDEN
    }
    const at = Date.now()
    return savedAnswer(() =>
        inTurn(async () => {
            const { on, resetAt } = await currentSettings()
            const inTime = (seen: number) => seen >= resetAt && seen <= at + MINUTE_MS
            const fit = comments.filter(
                c => on && isPageComment(c) && c.parent === '' && theirs(c.author) && inTime(c.seen),
            )
            const fitPosts = posts.filter(p => on && isPagePost(p) && theirs(p.author) && inTime(p.seen))
            if (!fit.length && !fitPosts.length) return 0
            const kept = new Map<string, string>()
            for (const [post, title] of Object.entries(titles || {})) {
                if (POST.test(post) && isTitle(title) && fit.some(c => c.post === post)) kept.set(post, title)
            }
            const marks = await watchMarks()
            const saved = fit.length ? await keepComments(fit, kept, 'profile', marks) : 0
            const savedPosts = fitPosts.length ? await keepPosts(fitPosts, 'profile', marks) : 0
            await keepUnderCap(at)
            return saved + savedPosts
        }),
    )
}

const PROFILE_JUDGE_ACTIONS = [ARCHIVE_PROFILE_GAPS, ARCHIVE_PROFILE_SHOW, ARCHIVE_PROFILE_CHECK]

// A person's comments or posts tab sorted new, judged (Step 4,
// archive-profile-judge.ts): each message is bound to that tab of that person
// as the tab shows it now, and stops as the page's keeping does
// (profileKept: the switch, the person signed in, the remote switch). Every
// item named must be the person's and of the tab's kind. A copy's showing
// stops with the fills' switch too, and checks with the checks'.
const profileJudgeMessage = async (request: any, tab: chrome.tabs.Tab & { id: number }, url: string, now: number) => {
    const { action, owner, kind } = request
    if (!isOwner(owner) || (kind !== 'comments' && kind !== 'posts')) return FORBIDDEN
    if (!showsProfileTab(tab, url, owner, kind)) return FORBIDDEN
    if (!(await profileKept(owner, await currentSettings()))) return { ok: false, error: 'off' }
    const pattern = kind === 'comments' ? ID : POST
    if (action === ARCHIVE_PROFILE_GAPS) {
        const { listed, renderedAt, first } = request
        if (typeof first !== 'boolean' || !isListed(listed, pattern, first ? 1 : 2) || !isTime(renderedAt)) {
            return FORBIDDEN
        }
        const stretch = listed.map(({ id, created }) => ({ id, created }))
        const gaps = await inTurn(() => profileGaps(owner, kind, stretch, renderedAt, first))
        // Whether checks are on, so no copy offers one that's switched off
        return { ok: true, gaps, checks: !(await checksOff()) }
    }
    const { ids } = request
    if (!isIds(ids, pattern)) return FORBIDDEN
    if (action === ARCHIVE_PROFILE_CHECK) {
        return kind === 'comments'
            ? checkListedComments(
                  'profile page',
                  wanted => keptOfAuthor(owner, wanted),
                  async (found, byReddit) => {
                      const { shown, titles } = await inTurn(() =>
                          showProfileCopies(owner, found, Date.now(), 'check', byReddit),
                      )
                      return shown.map(kept => asListed(kept, titles))
                  },
                  ids,
                  request.asked === true,
              )
            : checkListedPosts(
                  'profile page',
                  wanted => keptPostsOf(owner, wanted),
                  (verdicts, at, retitled) => recordProfilePostChecks(owner, verdicts, at, retitled),
                  ids,
                  request.asked === true,
              )
    }
    // Only the copies of items it no longer lists, before a check: Reddit's
    // own marks on what it lists ask apart (listedRedditMessage)
    if (request.unsettled !== true) return FORBIDDEN
    if (await isMechanismDisabled(DEV_DISABLE_ARCHIVE_FILL_KEY, MECHANISM_ARCHIVE_FILL, false)) {
        return { ok: true, copies: [], later: [] }
    }
    const granted = takeAsks(asked.missing, tab.id, ids.length, now)
    const wanted = ids.slice(0, granted)
    const copies =
        kind === 'comments'
            ? await inTurn(async () => {
                  const { shown, titles } = await showProfileCopies(owner, wanted, now)
                  return shown.map(kept => asListed(kept, titles))
              })
            : (await inTurn(() => showProfilePosts(owner, wanted, now))).map(asShownPost)
    return { ok: true, copies, later: ids.slice(granted) }
}

// Reddit's own marks on what a page of cards lists ("Reddit's own removals"):
// a community's pages of posts, any sort, and a person's profile page, any
// tab. Each is a removal the page itself shows, so its copy is asked for as a
// tombstone's is, bound to the place the tab shows now, its community's or
// its person's, every id named with the mark its card shows. A post's only
// under Reddit's title, as no card opens its text's box, weighed as a thread
// page's post is (showRedditPost); a comment's only on a profile page, old
// reddit's admin_takedown box, weighed as a comment page's are
// (redditMarksShown). A copy that goes tells Reddit's tabs ARCHIVE_DROPPED,
// and one whose text goes tells them ARCHIVE_TEXT_GONE, the asking one too.
// Off with the place's own switches, and with the fills'.
const listedRedditMessage = async (request: any, tab: chrome.tabs.Tab & { id: number }, url: string, now: number) => {
    const { action, community, owner, kind, ids, reddit, unsettled } = request
    const onPosts = action === ARCHIVE_POSTS_SHOW
    if (onPosts ? !isCommunity(community) : !isOwner(owner) || (kind !== 'comments' && kind !== 'posts')) {
        return FORBIDDEN
    }
    const ofPosts = onPosts || kind === 'posts'
    if (unsettled !== undefined || !isIds(ids, ofPosts ? POST : ID)) return FORBIDDEN
    if (
        !reddit ||
        typeof reddit !== 'object' ||
        Array.isArray(reddit) ||
        Object.keys(reddit).length !== ids.length ||
        ids.some(id => !(id in reddit)) ||
        (ofPosts ? !ids.every(id => isRedditPostMark(reddit[id]) && reddit[id].title) : !isRedditMarks(reddit))
    ) {
        return FORBIDDEN
    }
    if (![placeOf(tab.url), placeOf(url)].includes(onPosts ? postsPlace(community) : profilePlace(owner))) {
        return FORBIDDEN
    }
    if (
        onPosts
            ? await isMechanismDisabled(DEV_DISABLE_ARCHIVE_LISTING_KEY, MECHANISM_ARCHIVE_LISTING, false)
            : !(await profileKept(owner, await currentSettings()))
    ) {
        return { ok: false, error: 'off' }
    }
    if (await isMechanismDisabled(DEV_DISABLE_ARCHIVE_FILL_KEY, MECHANISM_ARCHIVE_FILL, false)) {
        return { ok: true, copies: [], later: [] }
    }
    const granted = takeAsks(asked.tombstones, tab.id, ids.length, now)
    const marks = Object.fromEntries(ids.slice(0, granted).map(id => [id, reddit[id]]))
    const later = ids.slice(granted)
    if (!ofPosts) {
        const copies = await redditMarksShown(
            wanted => keptOfAuthor(owner, wanted),
            (wanted, at, how, byReddit) => showProfileCopies(owner, wanted, at, how, byReddit),
            Object.keys(marks),
            marks,
            now,
        )
        return { ok: true, copies, later }
    }
    const { shown, dropped, textGone } = await inTurn(() =>
        onPosts ? showListedRedditPosts(community, marks, now) : showProfileRedditPosts(owner, marks, now),
    )
    if (dropped.length) messageRedditTabs({ action: ARCHIVE_DROPPED, ids: dropped })
    if (textGone.length) messageRedditTabs({ action: ARCHIVE_TEXT_GONE, ids: textGone })
    return { ok: true, copies: shown.map(asShownPost), later }
}

// --- A community's new posts (Step 3, archive-posts.ts) ---

const POSTS_ACTIONS = [ARCHIVE_POSTS_GAPS, ARCHIVE_POSTS_SHOW, ARCHIVE_POSTS_CHECK]

// Each message is bound to the community whose new posts the tab shows, and
// every post named must be of that community. They stop with the listings'
// remote switch, as the pages of posts' saves do; a copy's showing stops with
// the fills' switch too, and checks with the checks'.
const newPostsMessage = async (request: any, tab: chrome.tabs.Tab & { id: number }, url: string, now: number) => {
    const { action, community } = request
    if (!isCommunity(community) || !showsNewPosts(tab, url, community)) return FORBIDDEN
    if (await isMechanismDisabled(DEV_DISABLE_ARCHIVE_LISTING_KEY, MECHANISM_ARCHIVE_LISTING, false)) {
        return { ok: false, error: 'off' }
    }
    if (action === ARCHIVE_POSTS_GAPS) {
        const { listed, renderedAt } = request
        if (!isListed(listed, POST) || !isTime(renderedAt)) return FORBIDDEN
        const stretch = listed.map(({ id, created }) => ({ id, created }))
        const gaps = await inTurn(async () => postsGaps(community, stretch, renderedAt, (await watchMarks()).paused))
        // Whether checks are on, so no copy offers one that's switched off
        return { ok: true, gaps, checks: !(await checksOff()) }
    }
    const { ids } = request
    if (!isIds(ids, POST)) return FORBIDDEN
    if (action === ARCHIVE_POSTS_CHECK) return checkPosts(community, ids, request.asked === true)
    // Only the copies of posts it no longer lists, before a check: a post's
    // removal shows on its own thread page, and Reddit's title over a card it
    // lists asks apart (listedRedditMessage)
    if (request.unsettled !== true) return FORBIDDEN
    if (await isMechanismDisabled(DEV_DISABLE_ARCHIVE_FILL_KEY, MECHANISM_ARCHIVE_FILL, false)) {
        return { ok: true, copies: [], later: [] }
    }
    const granted = takeAsks(asked.missing, tab.id, ids.length, now)
    const shown = await inTurn(() => showListedPosts(community, ids.slice(0, granted), now))
    return { ok: true, copies: shown.map(asShownPost), later: ids.slice(granted) }
}

// A check of the posts a page that lists posts by time no longer lists, each
// read on its own thread page as a comment is (archive-check.ts): a
// community's new posts, of its community's, or a person's posts tab, of
// theirs (kept, record). Under the hour's cap shared with communities' comment
// pages (checkListedComments): one its page asks for on its own takes from
// it, and what the hour has no room for waits ('hourly', or 'halved'); a
// person's own isn't counted, nor waits as one on its own does after a 429.
// Reddit's own removal is weighed by the edit rule
// (weighPostVerdicts). A known removal stays one under a banner or its
// author's deletion, as a comment's does (weighVerdicts), but a copy marked
// watched goes on its author's deletion, which for it includes a removal's
// mark shown with the author gone (readOwnPost, finding 174). Each verdict
// goes into the store (recordPostChecks), a deletion tells Reddit's tabs,
// whose copies come down, and a post's text deleted under Reddit's title
// tells them too, whose copies show their titles and any links alone, the
// asking page's among them (Review 38, finding 162).
const checkListedPosts = async (
    which: string,
    kept: (ids: string[]) => Promise<KeptPost[]>,
    record: (
        verdicts: Record<string, CheckVerdict>,
        now: number,
        retitled: Record<string, number>,
    ) => Promise<{ shown: KeptPost[]; dropped: string[]; textGone: string[] }>,
    ids: string[],
    asked: boolean,
) => {
    if (await checksOff()) return { ok: false, error: 'off' }
    const stillWanted = wantedSince((await currentSettings()).resetAt)
    const now = Date.now()
    const all = await kept(ids.slice(0, MAX_CHECKED_AT_ONCE))
    const records = asked ? all : await dueOnItsOwn(all, now)
    const { granted, halved } = asked
        ? { granted: records.length, halved: false }
        : await takeListingChecks(records.length, now)
    const capped = records.slice(granted).map(post => post.id)
    const reading = records.slice(0, granted)
    const read: Awaited<ReturnType<typeof readOwnPages>> = reading.length
        ? await readOwnPages(
              reading.map(({ id, subreddit, title, watched }) => ({ id, post: id, subreddit, title, watched })),
              stillWanted,
              !asked,
          )
        : { verdicts: {}, edits: {}, retitled: [], later: [], reads: 0 }
    if (!asked) giveBackListingChecks(granted - ('error' in read ? 0 : read.reads), now)
    if ('error' in read) return { ok: false, error: read.error }
    const { verdicts, gated } = read
    const stopped = read.stopped || (capped.length ? (halved ? 'halved' : 'hourly') : undefined)
    if (stopped === 'off' || !(await stillWanted())) return { ok: false, error: 'off' }
    const retitled = weighPostVerdicts(reading, verdicts, read)
    for (const post of reading) {
        const verdict = verdicts[post.id]
        if (post.removedAt && ((verdict === 'deleted' && !post.watched) || verdict === 'held')) {
            verdicts[post.id] = post.byReddit ? 'reddit' : 'removed'
        }
    }
    const { shown, dropped, textGone } = await inTurn(() => record(verdicts, Date.now(), retitled))
    if (dropped.length) messageRedditTabs({ action: ARCHIVE_DROPPED, ids: dropped })
    if (textGone.length) messageRedditTabs({ action: ARCHIVE_TEXT_GONE, ids: textGone })
    const [removed, byReddit, deleted, live, held] = (['removed', 'reddit', 'deleted', 'live', 'held'] as const).map(
        verdict => idsOf(verdicts, verdict).length,
    )
    logCheck(
        asked ? `an asked ${which}'s check` : `a ${which}'s check`,
        { removed, byReddit, deleted, live, held },
        idsOf(verdicts, 'unknown').length,
        gated,
        stopped,
    )
    return {
        ok: true,
        verdicts,
        copies: shown.map(asShownPost),
        later: [...read.later, ...capped, ...ids.slice(MAX_CHECKED_AT_ONCE)],
        ...(stopped && { stopped }),
        ...(gated && { gated: true }),
    }
}
const checkPosts = (community: string, ids: string[], asked: boolean) =>
    checkListedPosts(
        'new posts page',
        wanted => keptPostsIn(community, wanted),
        (verdicts, now, retitled) => recordPostChecks(community, verdicts, now, retitled),
        ids,
        asked,
    )

// --- Checks watching's reads started (Step 4's "Checks", archive-watch.ts) ---

// A check of a watched person's copies that their listing no longer lists,
// each due one: read on its own page by the account order, as a profile
// page's check reads them (checkListedComments, checkListedPosts), under
// watching's budget, which the round keeps, and stopped before any read once
// going says no, as a read's pages are. Its verdicts go into the store as a
// profile page's check's go, unless the archive was turned off or cleared
// since resetAt: a removal marked, with how 'check' and no thread's last visit
// moved, as no one visited one; Reddit's mark past the edit rule taken as its
// author's erasure (weighVerdicts); a deletion dropping the copy, which is
// marked watched (finding 46). A post's are weighed as a page's check weighs
// them (weighPostVerdicts), Reddit's title taking the text of a copy past the
// edit rule, and tabs told so (ARCHIVE_TEXT_GONE), and go in as
// recordProfilePostChecks takes them, which keeps a known removal of an
// unmarked copy through a deletion itself, as checkListedPosts' weighing
// does; a round's checks read none known
// removed, and a weekly read's, marked watched as every copy of a watched
// person is, a deletion drops. recorded says whether they went in, and removed which
// removals they were the first to find: copies that had no removedAt in the
// store turn that marked them, so a removal a page found first is never told
// (Step 4's "Notifications"). Its log line holds counts only. And, weekly, a
// watch's weekly read of known removals (Step 4's "The author's deletion
// wins"), whose verdicts go in the same way, a 'removed' clearing byReddit as
// a check's does, but whose removals still shown keep their last seen
// (ShownFor), and whose first copy whose page failed is marked unknown, read
// again a week later as one whose page answered nothing is, so a page Reddit
// keeps failing takes no read every round, nor holds up the rest.
export const checkWatched = async (
    owner: string,
    comments: KeptComment[],
    posts: KeptPost[],
    going: () => Promise<boolean>,
    resetAt: number,
    weekly = false,
) => {
    const read = await readOwnPages(
        [
            ...comments.map(({ id, post, subreddit, watched }) => ({
                id,
                post,
                subreddit,
                ...(watched && { watched }),
            })),
            ...posts.map(({ id, subreddit, title, watched, removedAt, byReddit }) => ({
                id,
                post: id,
                subreddit,
                // As a known removal's link has it now, so its page takes one request
                title: removedAt ? `Removed by ${byReddit ? 'Reddit' : 'moderator'}` : title,
                ...(watched && { watched }),
            })),
        ],
        going,
        true,
    )
    if ('error' in read) return read
    if (!(await wantedSince(resetAt)())) return { ...read, recorded: false, removed: [] }
    if (weekly && read.stopped === 'failed' && read.later.length) read.verdicts[read.later[0]] = 'unknown'
    const verdictsOf = (kept: { id: string }[]) =>
        Object.fromEntries(kept.flatMap(({ id }) => (id in read.verdicts ? [[id, read.verdicts[id]]] : [])))
    const ofComments: Record<string, CheckVerdict> = verdictsOf(comments)
    const ofPosts: Record<string, CheckVerdict> = verdictsOf(posts)
    weighVerdicts(comments, { verdicts: ofComments, edits: read.edits })
    const unknown = idsOf(ofComments, 'unknown')
    const newly: string[] = []
    const firstFound = (kept: { id: string; removedAt?: number }[]) =>
        newly.push(...kept.filter(one => !one.removedAt).map(one => one.id))
    await recordVerdicts(comments, ofComments, unknown, '', async (found, byReddit) => {
        await inTurn(async () => {
            firstFound(await keptOfAuthor(owner, found))
            await showProfileCopies(owner, found, Date.now(), 'check', byReddit, weekly ? 'weekly read' : 'watch check')
        })
        return []
    })
    if (Object.keys(ofPosts).length) {
        const retitled = weighPostVerdicts(posts, ofPosts, read)
        const { dropped, textGone } = await inTurn(async () => {
            firstFound(await keptPostsOf(owner, [...idsOf(ofPosts, 'removed'), ...idsOf(ofPosts, 'reddit')]))
            return recordProfilePostChecks(owner, ofPosts, Date.now(), retitled)
        })
        if (dropped.length) messageRedditTabs({ action: ARCHIVE_DROPPED, ids: dropped })
        if (textGone.length) messageRedditTabs({ action: ARCHIVE_TEXT_GONE, ids: textGone })
    }
    const [removed, byReddit, deleted, live, held] = (['removed', 'reddit', 'deleted', 'live', 'held'] as const).map(
        verdict => idsOf(ofComments, verdict).length + idsOf(ofPosts, verdict).length,
    )
    logCheck(
        weekly ? "a watch's weekly read" : "a watch read's check",
        { removed, byReddit, deleted, live, held },
        unknown.length + idsOf(ofPosts, 'unknown').length,
        read.gated,
        read.stopped,
    )
    return { ...read, recorded: true, removed: newly }
}

// What a www.reveddit.com page may ask of the archive (3b of
// PLAN-0.0.6.2-2026-12.md): which of the removed comments and posts it shows
// have a copy kept here as a known removal (SITE_COPIES), and one such copy
// (SITE_COPY), which the site asks for only at a person's click on its button.
// The user lifted the 11-23 rule on 12-07 for copies found removed, and had
// posts join the comments on 12-28 (0.0.6.9): the copy goes only to a page in
// this browser, nothing is stored on any reveddit server, and the site says
// it's a local copy. So only known removals with something to show
// (removedCopiesOf), never an ordinary copy, a missing one not known removed or
// a bare record; only of the thread, person or community the page shows, so a
// script on reveddit.com can't name ids from anywhere on Reddit and learn which
// removals this person read (plan review, finding 2); only to a page the
// bridge would serve (fromSite, judged in background.ts); and only in this
// browser's own identity, never Chrome's incognito copy or its tabs, nor a
// Firefox private window or container. Those, and keeping switched off, are
// answered as a page with nothing kept, which browsers keep from a site
// (review of 3b's website half): only the sender and the ask itself are
// refused by name. The switch is read before the store is, so a profile never
// switched on gets no store, and the store by id alone.
const SITE_ID = /^t[13]_[a-z0-9]{1,13}$/
const isSiteId = (id: unknown): id is string => typeof id === 'string' && SITE_ID.test(id)
const BAD_REQUEST = { ok: false, error: 'bad_request' }
// The comments and posts an ask names, each once in the order asked, or none for
// an ask that isn't one of the two
const askedIds = (request: any): string[] | undefined => {
    if (request?.action === SITE_COPIES) {
        const { ids } = request
        return Array.isArray(ids) && ids.length && ids.length <= MAX_SITE_IDS && ids.every(isSiteId)
            ? [...new Set(ids)]
            : undefined
    }
    return request?.action === SITE_COPY && isSiteId(request.id) ? [request.id] : undefined
}
// What a reveddit.com page shows, by its address as the browser has it now,
// which follows the site's own moves between pages: one thread, one person's
// page or one community's. Any other page, or one of several communities,
// shows none the archive may name, and so does a person's page for no real
// name: "[deleted]" is every deleted account's, from every thread (review of
// 3b's extension half).
type SitePage = { post: string } | { author: string } | { community: string }
const sitePageOf = (url: string): SitePage | undefined => {
    let path: string
    try {
        path = new URL(url).pathname.toLowerCase()
    } catch {
        return undefined
    }
    const [post, , author] = getFullIDsFromPath(path)
    if (post) return { post }
    if (author) return /^[\w-]{1,32}$/.test(author) ? { author } : undefined
    const community = /^\/[vr]\/([a-z0-9_]+)(?:\/|$)/.exec(path)?.[1]
    return community ? { community } : undefined
}
// A copy kept only while watching its author, which the person never read,
// shows only on its author's page, as on the removals page (keptRemovals). A
// post is its own thread.
const onSitePage = (page: SitePage, kept: KeptComment | KeptPost) =>
    'author' in page
        ? kept.authorKey === page.author
        : kept.profileOnly !== 'watch' &&
          ('post' in page
              ? ('post' in kept ? kept.post : kept.id).toLowerCase() === page.post
              : kept.community === page.community)
// The one test both asks pass: known removals with something to show, of the
// page shown
const siteCopiesOf = async (ids: string[], page: SitePage | undefined) =>
    page ? (await removedCopiesOf(ids)).filter(kept => onSitePage(page, kept)) : []
export const siteCopiesMessage = async (
    request: any,
    { url, fromSite, tab }: { url: string; fromSite: boolean; tab?: chrome.tabs.Tab },
) => {
    if (!fromSite || !tab) return FORBIDDEN
    const asked = askedIds(request)
    if (!asked) return BAD_REQUEST
    // Another identity, or keeping off: no page, so the answer of one with
    // nothing kept, and no store read
    const page =
        chrome.extension?.inIncognitoContext || tab.incognito || isOtherIdentity(tab) || !(await currentSettings()).on
            ? undefined
            : sitePageOf(url)
    const kept = await siteCopiesOf(asked, page)
    if (request.action === SITE_COPIES) {
        const found = new Map(kept.map(copy => [copy.id, asSiteCopy(copy)]))
        const ids = asked.filter(id => found.has(id))
        const textless = ids.filter(id => !found.get(id)!.html?.trim())
        const linkOnly = textless.filter(id => found.get(id)!.link)
        const titleOnly = textless.filter(id => !found.get(id)!.link)
        return { ok: true, ids, ...(linkOnly.length && { linkOnly }), ...(titleOnly.length && { titleOnly }) }
    }
    return kept.length ? { ok: true, copy: asSiteCopy(kept[0]) } : { ok: false, error: 'not_found' }
}
// Not asShown, which tells a Reddit tab where a copy was read: one kept only
// while watching would tell the site whom the person watches. Of a post, with
// its title and its link, and html is '' where no text was kept.
const asSiteCopy = (kept: KeptComment | KeptPost): SiteCopy => {
    const { id, author, html, created, score, readAt, removedAt, byReddit } = kept
    return {
        id,
        author,
        html,
        ...(created && { created }),
        ...(score !== undefined && { score }),
        readAt,
        removedAt: removedAt!,
        ...(byReddit && { byReddit }),
        ...(!('post' in kept) && { title: kept.title, ...(kept.link && { link: kept.link }) }),
    }
}

// The removals page (removals.tsx), only in a tab of this browser's own
// identity: a Firefox private window's or container's gets the private
// window's note and nothing else, and one with no tab nothing. With the
// archive off it shows the invite, though the copies stay until cleared.
// Its thread view (3a) asks for a thread as kept, from the store alone.
// Forgetting tells Reddit tabs, whose copies come down as clearing takes them.
// Its log line holds a count only.
const removalsPage = async (request: any, tab: chrome.tabs.Tab | undefined) => {
    if (tab?.id === undefined) return FORBIDDEN
    if (isOtherIdentity(tab)) return { ok: false, private: true }
    const { on, resetAt } = await currentSettings()
    if (!on) {
        // Turned off after copies were kept: they stay until cleared, and the
        // page says so. Never turned on, there's no database to open.
        const kept =
            !!resetAt &&
            (await archiveUsage().then(
                usage => usage.comments + usage.posts > 0,
                () => false,
            ))
        return { ok: false, error: 'off', ...(kept && { kept: true }) }
    }
    if (request.action === ARCHIVE_REMOVALS) {
        const community = request.community ?? ''
        const author = request.author ?? ''
        const offset = request.offset ?? 0
        if ((community !== '' && !isCommunity(community)) || !Number.isSafeInteger(offset) || offset < 0) {
            return FORBIDDEN
        }
        // A person's (Step 4), apart from any community
        if (author !== '' && (!isRedditName(author) || community !== '')) return FORBIDDEN
        // And whether checks are on, so no grey copy offers one that's off
        return {
            ok: true,
            ...(await keptRemovals(community, offset, REMOVALS_PAGE_SIZE, author)),
            checks: !(await checksOff()),
        }
    }
    // A thread as kept, by its post's id (PLAN-0.0.6.2-2026-12.md, 3a): read
    // from the store alone, nothing of Reddit's, with whether checks are on,
    // so no grey copy offers one that's off
    if (request.action === ARCHIVE_THREAD) {
        const { post } = request
        if (typeof post !== 'string' || !POST.test(post)) return FORBIDDEN
        return { ok: true, ...(await keptThread(post)), checks: !(await checksOff()) }
    }
    // A grey copy's check, at its person's click (the user's call, 12-09):
    // one read, as its button on Reddit's pages makes (checkThread,
    // checkPosts), never under the hour's cap, nor waiting after a 429 longer
    // than the backoff. Only a copy the page lists grey (listedGoneCopy).
    if (request.action === ARCHIVE_REMOVALS_CHECK) {
        const { id } = request
        if (typeof id !== 'string' || !ITEM.test(id)) return FORBIDDEN
        const kept = await listedGoneCopy(id)
        if (!kept) return { ok: false, error: 'gone' }
        return 'post' in kept ? checkThread(kept.post, [id], true) : checkPosts(kept.subreddit, [id], true)
    }
    const { ids, community, author } = request
    const named = [ids, community, author].filter(value => value !== undefined).length
    if (
        named !== 1 ||
        (ids !== undefined && !isIds(ids, ITEM)) ||
        (community !== undefined && !isCommunity(community)) ||
        (author !== undefined && !isRedditName(author))
    ) {
        return FORBIDDEN
    }
    const forgotten = await inTurn(() =>
        forgetCopies(ids !== undefined ? { ids } : community !== undefined ? { community } : { author }),
    )
    if (forgotten.length) messageRedditTabs({ action: ARCHIVE_FORGOTTEN, ids: forgotten })
    dlog('ui', `[reveddit] personal archive: ${forgotten.length} forgotten from the removals page`)
    return { ok: true, forgotten: forgotten.length }
}

// The thread note's link to the removals page (archive-missing.ts), which
// isn't web-accessible: opened here, for a community named as Reddit names
// one, or whole for a profile's note, beside the tab that asked where the
// browser has windows
const openRemovals = async (tab: chrome.tabs.Tab & { id: number }, community: unknown) => {
    if (community !== undefined && !isCommunity(community)) return FORBIDDEN
    const url = browser.runtime.getURL(
        `src/removals.html${community === undefined ? '' : `?sr=${encodeURIComponent(community)}`}`,
    )
    try {
        await browser.tabs.create({
            url,
            active: true,
            ...(chrome.windows && tab.windowId !== undefined && { windowId: tab.windowId, index: tab.index + 1 }),
        })
        return { ok: true }
    } catch {
        return { ok: false, error: 'failed' }
    }
}

// Once a day, on the monitoring alarm: comments past their days but known
// removals, removals over their share and anything over the cap go. The
// day's start is kept before the prune runs, so a prune that fails or stops
// the worker isn't tried again at every tick. Its line holds counts only,
// since the log goes into public issues; a removal over its share counts
// with those over the cap.
export const pruneArchiveDaily = async (now = Date.now()) => {
    // Where every window is private (viewer.ts isAllPrivate) none are kept
    if (chrome.extension?.inIncognitoContext) return
    const { on, days, resetAt } = await currentSettings()
    // Never turned on: nothing to prune, and no database to make
    if (!on && !resetAt) return
    const stored: any = await browser.storage.local.get({ [PRUNED_AT_KEY]: 0 })
    const prunedAt = Number(stored[PRUNED_AT_KEY]) || 0
    if (isFresh(prunedAt, DAY_MS, now)) return
    await browser.storage.local.set({ [PRUNED_AT_KEY]: now })
    try {
        const { byAge, bySize } = await inTurn(async () => {
            await writeHeld(now)
            return pruneArchive(days, _archiveLimits.capBytes, now, await watchedNames(), {
                removalsBytes: _archiveLimits.removalsBytes,
            })
        })
        const [{ comments, bytes }, seen] = await Promise.all([archiveUsage(), seenSince(prunedAt || now - DAY_MS)])
        dlog(
            'cycle',
            `[reveddit] personal archive: ${seen} comments read or shown since the last prune, ${comments} kept ` +
                `(about ${Math.round(bytes / 1024 / 1024)} MB), ${byAge} past ${days} days and ${bySize} over the cap removed`,
        )
    } catch (e) {
        dlog('cycle', `[reveddit] personal archive: the daily prune failed (${String((e as any)?.name || e)})`)
    }
}

export const _resetArchiveBackground = () => {
    tabPosts = {}
    tabPostsLoaded = undefined
    settings = undefined
    Object.values(asked).forEach(minutes => minutes.clear())
    listingReads = []
    listingReadsLoaded = undefined
    storeTurn = Promise.resolve()
    capCheckedAt = -Infinity
    roomMade = undefined
    heldWrites = undefined
}
