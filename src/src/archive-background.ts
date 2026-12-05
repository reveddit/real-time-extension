// The personal archive in the background: the one door to its store
// (archive-store.ts). Every archive message passes one guard first. A Reddit
// tab may save the comments of the threads it showed, with their titles, ask
// about tombstones under the thread it shows now, drop copies its page shows
// deleted, and, for the thread it shows, list what's kept and check what the
// thread no longer shows (archive-check.ts), and open the removals page at its
// community. The extension's own pages read the usage line and clear, and the
// removals page, in a tab of this browser's own identity, reads the removals
// and forgets copies. Nothing from reveddit.com reaches here: it sends only
// the bridge's messages.
import browser from 'webextension-polyfill'
import { getFullIDsFromURL, isOtherIdentity, isTitleStandIn } from './common'
import { messageRedditTabs } from './www-fetcher'
import { workerSession, isFresh } from './logged-in-fetch'
import { isMechanismDisabled } from './request-gates'
import { MECHANISM_ARCHIVE_FILL, MECHANISM_ARCHIVE_CHECK } from './news'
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
    ARCHIVE_CHANGED,
    ARCHIVE_DROPPED,
    ARCHIVE_FORGOTTEN,
    ARCHIVE_ACTIONS,
    MAX_SAVE_BATCH,
    MAX_ASKED,
    MAX_KEPT_HTML,
    MAX_TITLE,
    MAX_CHECKED_AT_ONCE,
    REMOVALS_PAGE_SIZE,
    dueForCheck,
    isEditSeen,
    pastEditRule,
    CheckVerdict,
    PageComment,
    RemovalHow,
    ShownCopy,
} from './archive-messages'
import {
    keepComments,
    showCopies,
    dropCopies,
    archiveUsage,
    clearArchive,
    pruneArchive,
    seenSince,
    keptOfPost,
    keptUnder,
    markChecked,
    markLive,
    keptRemovals,
    forgetCopies,
    KeptComment,
} from './archive-store'
import { readOwnPages } from './archive-check'

const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * MINUTE_MS
// The most the copies may take; a test lowers it
export const _archiveLimits = { capBytes: 250 * 1024 * 1024 }
// A tab's late batch from the thread it just left still lands for this long
const PREVIOUS_POST_MS = MINUTE_MS
// Tombstones a tab may ask about in a minute, and as many copies of comments
// its thread no longer shows, counted apart
export const ASKED_PER_MINUTE = 60
const DEV_DISABLE_ARCHIVE_FILL_KEY = 'dev_disable_archive_fill'
const DEV_DISABLE_ARCHIVE_CHECK_KEY = 'dev_disable_archive_check'
const PRUNED_AT_KEY = 'personal_archive_pruned_at'
const ROOM_MADE_KEY = 'personal_archive_room_made'

export const isArchiveAction = (action: unknown) => ARCHIVE_ACTIONS.includes(action as string)

// --- Who's asking ---

// The addresses whose thread pages the archive serves: www and old reddit, and
// sh.reddit.com, where an account set to old reddit still gets new reddit.
// More than monitoring's tabs (www-fetcher.ts isSupportedRedditTab): an sh
// tab can't fetch www for monitoring, but its threads are the same.
const ARCHIVE_HOSTS = ['www.reddit.com', 'old.reddit.com', 'sh.reddit.com']
const isArchivePage = (url: string | undefined): boolean => {
    try {
        return ARCHIVE_HOSTS.includes(new URL(url || '').hostname)
    } catch {
        return false
    }
}

// A www, old or sh reddit page in a tab's top frame, in this browser's own
// identity, judged by the page's own address: in Chrome a page being left, or
// put in the back/forward cache, sends its last batch with another frameId,
// while its tab may show the next site already. A prerendered page waits until
// it's shown (archive-page.ts). Or one of the extension's own pages, with or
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
    const { frameType, documentLifecycle } = (sender || {}) as { frameType?: string; documentLifecycle?: string }
    const pageFrame = sender?.frameId === 0 || (frameType === 'outermost_frame' && documentLifecycle !== 'prerender')
    if (tab?.id === undefined || !pageFrame || !isArchivePage(url) || isOtherIdentity(tab)) return undefined
    return { tab: tab as chrome.tabs.Tab & { id: number }, url }
}

// --- The tabs' threads ---

// Each tab's post now, and the one it showed before, with when it moved. Fed
// by tabs.onUpdated and by each message's tab. Chrome's worker stops between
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

// Only for a tab whose messages the guard takes: nothing is noted about where a
// Firefox private window's or container's tab goes, and nothing at all in
// Chrome's incognito copy, whose session storage would hold it
export const noteTabAddress = async (tab: chrome.tabs.Tab | undefined, url: string | undefined, now = Date.now()) => {
    const tabId = tab?.id
    if (tabId === undefined || chrome.extension?.inIncognitoContext || isOtherIdentity(tab)) return
    // Nothing to bind while the archive is off, as it is by default
    if (!(await currentSettings()).on) return
    await loadTabPosts()
    const post = postOf(url)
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
// The thread a tab shows, and the one it just left. A move heard after now was
// read, as one heard while a message waited on storage, is as fresh as can be.
const threadsOf = (tab: chrome.tabs.Tab & { id: number }, now: number): string[] => {
    const { post, previous, movedAt = 0 } = tabPosts[tab.id] || { post: postOf(tab.url) }
    return [post, ...(previous && isFresh(movedAt, PREVIOUS_POST_MS, Math.max(now, movedAt)) ? [previous] : [])].filter(
        Boolean,
    )
}
// The thread a page shows: the one its tab shows, or the page's own address,
// which a browser may not move along with Reddit's moves within the page
const showsPost = (tab: chrome.tabs.Tab, url: string, post: string) => post === postOf(tab.url) || post === postOf(url)
// The threads a page's message may name: the one the page shows, and those its
// tab shows and just left, for a page Reddit moved on from within the document
const threadsFor = (tab: chrome.tabs.Tab & { id: number }, url: string, now: number): string[] => [
    ...new Set([postOf(url), ...threadsOf(tab, now)].filter(Boolean)),
]

// --- The switch ---

// Read once, then kept up by the background's own storage listener: a
// content script has none.
let settings: Promise<ArchiveSettings> | undefined
const currentSettings = () =>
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
    if (was.on === now.on && was.resetAt === now.resetAt) return
    messageRedditTabs({ action: ARCHIVE_CHANGED, on: now.on, reset: now.resetAt !== was.resetAt })
}

// --- What a page may send ---

const ID = /^t1_[a-z0-9]{1,20}$/
const POST = /^t3_[a-z0-9]{1,20}$/
// A name, or "[deleted]" for an account deleted since, whose comments Reddit still shows
const AUTHOR = /^(?:[\w-]{1,32}|\[deleted\])$/
// A name, or a community's id where Reddit shows that for its name (r/a:t5_k1hhx, 2026-12-01)
const SUBREDDIT = /^(?:[\w-]{1,32}|a:t5_[a-z0-9]{1,20})$/
const isTime = (t: unknown): t is number => typeof t === 'number' && Number.isFinite(t) && t >= 0
// Whole, and within what archive-page.ts reads
const isScore = (s: unknown) => s === undefined || (Number.isSafeInteger(s) && Math.abs(s as number) < 1e9)
const isPageComment = (c: any): c is PageComment =>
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
const isIds = (ids: unknown): ids is string[] =>
    Array.isArray(ids) && ids.length <= MAX_ASKED && ids.every(id => typeof id === 'string' && ID.test(id))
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
const isTitle = (title: unknown): title is string =>
    typeof title === 'string' &&
    title.length <= MAX_TITLE &&
    title.trim() === title &&
    !!title &&
    !/\p{Cc}/u.test(title) &&
    !isTitleStandIn(title)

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
const inTurn = <T>(task: () => Promise<T>): Promise<T> => {
    const run = storeTurn.then(task)
    storeTurn = run.catch(() => {})
    return run
}

const isQuotaError = (e: any) => e?.name === 'QuotaExceededError'

// A full disk, or the browser's share of it: the oldest fifth goes, once. Until
// a save gets through again, a later failure makes no more room, since the
// disk is full for other reasons and pruning again would only empty the archive.
// Kept in storage, as the worker stops between saves.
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
    const { bytes } = await archiveUsage()
    const { days } = await currentSettings()
    await pruneArchive(days, Math.floor(bytes * 0.8), Date.now())
    return true
}
const roomFound = async () => {
    if (!(await wasRoomMade())) return
    roomMade = Promise.resolve(false)
    await browser.storage.local.remove(ROOM_MADE_KEY).catch(() => {})
}

// The cap holds between the daily prunes too: a page can send large comments
// faster than a day. Checked from the stored totals, at most once a minute.
let capCheckedAt = -Infinity
const keepUnderCap = async (now: number) => {
    if (isFresh(capCheckedAt, MINUTE_MS, now)) return
    capCheckedAt = now
    if ((await archiveUsage()).bytes > _archiveLimits.capBytes) {
        await pruneArchive((await currentSettings()).days, _archiveLimits.capBytes, now)
    }
}

const FORBIDDEN = { ok: false, error: 'forbidden' }

// Whether a thread showing a moderator's removal offers the archive
// (archive-invite.ts): while it's off as it starts, never turned off or
// cleared, which is an answer too, and until a person closes the offer
const threadInvites = async (settings: ArchiveSettings) => {
    if (settings.on || settings.resetAt) return false
    const stored = await browser.storage.local.get({ [THREAD_INVITE_CLOSED]: false }).catch(() => undefined)
    return stored?.[THREAD_INVITE_CLOSED] === false
}
// A person's answer to it, by a click on the note: 'on' turns the archive on,
// as the popup's invite does, and 'no' closes the offer for good
const answerInvite = async (answer: unknown) => {
    if (answer === 'no') {
        await browser.storage.local.set({ [THREAD_INVITE_CLOSED]: true })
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
            if (action === ARCHIVE_REMOVALS) return { ok: false, private: true }
        }
        return FORBIDDEN
    }
    if ('extensionPage' in sender) {
        if (action === ARCHIVE_REMOVALS || action === ARCHIVE_FORGET) return removalsPage(request, sender.tab)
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
    if (action === ARCHIVE_STATE) return { ok: true, on: true }
    if (action === ARCHIVE_SAVE) {
        const comments = request.comments
        if (!Array.isArray(comments) || comments.length > MAX_SAVE_BATCH) return FORBIDDEN
        const at = Date.now()
        const threads = threadsFor(tab, url, at)
        // The thread's title, kept for the removals page: only for a thread
        // this page or tab showed, and never a stand-in, which is dropped
        // with no harm to the comments
        const titles = new Map<string, string>()
        if (POST.test(request.post) && threads.includes(request.post) && isTitle(request.title)) {
            titles.set(request.post, request.title)
        }
        const save = () =>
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
                if (!fit.length && !(on && titles.size)) return 0
                const saved = await keepComments(fit, titles)
                await keepUnderCap(at)
                return saved
            })
        try {
            const kept = await save().catch(async e => {
                // Out of room: room is made once, and the batch tried again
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
        if (action === ARCHIVE_DROP) return { ok: true, dropped: await dropAndTell(post, ids) }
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
    if (action === ARCHIVE_KEPT || action === ARCHIVE_CHECK) {
        const { post, ids } = request
        // Only for the thread the page shows
        if (!POST.test(post) || !showsPost(tab, url, post)) return FORBIDDEN
        if (action === ARCHIVE_KEPT) {
            // Whether checks are on, so no note offers one that's switched off
            return { ok: true, kept: await keptOfPost(post), checks: !(await checksOff()) }
        }
        return isIds(ids) ? checkThread(post, ids, request.asked === true) : FORBIDDEN
    }
    return FORBIDDEN
}

// What a page gets of the copies it shows, filled or placed: removals found
// (how), each one's byReddit set or cleared as showCopies takes it, or copies
// of comments the thread no longer shows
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
})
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
// a known removal already, which stays as it was. The rest of Reddit's set
// byReddit, and the moderators' clear it.
const removalsShown = async (post: string, ids: string[], marks: Record<string, number>, now: number) => {
    const { dropped, shown } = await inTurn(async () => {
        const named = ids.filter(id => id in marks)
        const records = named.length ? await keptUnder(post, named) : []
        const erased = records.filter(kept => !kept.removedAt && pastEditRule(marks[kept.id], kept.readAt))
        const stays = new Set(
            records.filter(kept => kept.removedAt && pastEditRule(marks[kept.id], kept.readAt)).map(kept => kept.id),
        )
        const dropped = erased.length
            ? await dropCopies(
                  post,
                  erased.map(kept => kept.id),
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

// Drops the copies, and a page showing one of them, in any tab, leaves a
// tombstone in its place or takes it down (archive-fill.ts dropKeptCopies).
// Tabs hear only of the copies dropped, never of one kept as a removal.
const dropAndTell = async (post: string, ids: string[]) => {
    const dropped = await inTurn(() => dropCopies(post, ids))
    if (dropped.length) messageRedditTabs({ action: ARCHIVE_DROPPED, ids: dropped })
    return dropped.length
}

// Checks stop with either remote switch: their own, and the one for all a
// page's tombstones lead to, since a check reads the same markup names
// (parse_html/new.ts ownCommentVerdict) and shows and drops copies too
const checksOff = async () =>
    (await isMechanismDisabled(DEV_DISABLE_ARCHIVE_CHECK_KEY, MECHANISM_ARCHIVE_CHECK, false)) ||
    (await isMechanismDisabled(DEV_DISABLE_ARCHIVE_FILL_KEY, MECHANISM_ARCHIVE_FILL, false))

// A check (archive-check.ts), on its own as a thread settles or one its person
// asked for, and what each verdict does: a moderator's removal is marked, and
// never read again on its own, and so is Reddit's own, with byReddit, under
// the edit rule: past it, Reddit's mark is its author's erasure, a deletion;
// its author's deletion drops the copy, a bare record left while copies under
// it hold it up (dropCopies); a comment found live isn't shown or read again
// on its own until it's read live or a removal shows (markLive, K1); an
// unknown isn't read again on its own for a day (dueForCheck). The page never
// hears of an edit. A person's own check reads whatever they asked about. A
// thread closed to the reading account (archive-check.ts: the person's login,
// or the only account there is) leaves every comment asked about but those
// read unknown, and the answer says so: its page reads no more of it on its
// own that visit. A few comments at once; the rest wait. Turned off or
// cleared meanwhile, the check stops and changes nothing. Its one log line
// holds counts only.
const checkThread = async (post: string, ids: string[], asked: boolean) => {
    if (await checksOff()) return { ok: false, error: 'off' }
    const { resetAt } = await currentSettings()
    const stillWanted = async () => {
        const settingsNow = await currentSettings()
        return settingsNow.on && settingsNow.resetAt === resetAt
    }
    const now = Date.now()
    const records = (await keptUnder(post, ids.slice(0, MAX_CHECKED_AT_ONCE))).filter(
        kept => asked || dueForCheck(kept, now),
    )
    const read = await readOwnPages(records, stillWanted)
    if ('error' in read) return { ok: false, error: read.error }
    const { verdicts, edits, stopped, gated } = read
    if (stopped === 'off' || !(await stillWanted())) return { ok: false, error: 'off' }
    for (const kept of records) {
        // Reddit's mark on a comment edited since its copy's words were last
        // read live is its author's erasure
        if (verdicts[kept.id] === 'reddit' && pastEditRule(edits[kept.id] ?? 0, kept.readAt)) {
            verdicts[kept.id] = 'deleted'
        }
        // Only a person's own check reads a comment known removed. Its author
        // deleting it afterwards leaves the removal as it was (dropCopies),
        // which new reddit's page draws as its author's deletion: the
        // moderators', or Reddit's own.
        if (kept.removedAt && verdicts[kept.id] === 'deleted') verdicts[kept.id] = kept.byReddit ? 'reddit' : 'removed'
    }
    const of = (verdict: CheckVerdict) => Object.keys(verdicts).filter(id => verdicts[id] === verdict)
    const [removed, byReddit, deleted, live] = [of('removed'), of('reddit'), of('deleted'), of('live')]
    const answered = new Set([...removed, ...byReddit, ...deleted, ...live])
    const unknown = gated ? ids.filter(id => !answered.has(id)) : of('unknown')
    const found = [...removed, ...byReddit]
    const copies = found.length
        ? await shownCopies(post, found, Date.now(), 'check', new Map(found.map(id => [id, verdicts[id] === 'reddit'])))
        : []
    if (deleted.length) await dropAndTell(post, deleted)
    if (live.length) await inTurn(() => markLive(post, live, Date.now()))
    if (found.length || unknown.length) await inTurn(() => markChecked(post, [...found, ...unknown], Date.now()))
    dlog(
        'verify',
        `[reveddit] personal archive: ${asked ? 'an asked' : 'a'} check found ` +
            `${removed.length} removed, ${byReddit.length} removed by Reddit, ${deleted.length} deleted, ` +
            `${live.length} live, ${unknown.length} unknown` +
            (gated ? ', the thread closed to the reading account' : '') +
            (stopped ? `, stopped (${stopped})` : ''),
    )
    return {
        ok: true,
        verdicts,
        copies,
        later: gated ? [] : [...read.later, ...ids.slice(MAX_CHECKED_AT_ONCE)],
        ...(stopped && { stopped }),
        ...(gated && { gated: true }),
    }
}

// The removals page (removals.tsx), only in a tab of this browser's own
// identity: a Firefox private window's or container's gets the private
// window's note and nothing else, and one with no tab nothing. With the
// archive off it shows the invite, though the copies stay until cleared.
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
                usage => usage.comments > 0,
                () => false,
            ))
        return { ok: false, error: 'off', ...(kept && { kept: true }) }
    }
    if (request.action === ARCHIVE_REMOVALS) {
        const community = request.community ?? ''
        const offset = request.offset ?? 0
        if ((community !== '' && !isCommunity(community)) || !Number.isSafeInteger(offset) || offset < 0) {
            return FORBIDDEN
        }
        return { ok: true, ...(await keptRemovals(community, offset, REMOVALS_PAGE_SIZE)) }
    }
    const { ids, community } = request
    if (ids !== undefined ? !isIds(ids) || community !== undefined : !isCommunity(community)) return FORBIDDEN
    const forgotten = await inTurn(() => forgetCopies(ids !== undefined ? { ids } : { community }))
    if (forgotten.length) messageRedditTabs({ action: ARCHIVE_FORGOTTEN, ids: forgotten })
    dlog('ui', `[reveddit] personal archive: ${forgotten.length} forgotten from the removals page`)
    return { ok: true, forgotten: forgotten.length }
}

// The thread note's link to the removals page (archive-missing.ts), which
// isn't web-accessible: opened here, for a community named as Reddit names
// one, beside the tab that asked where the browser has windows
const openRemovals = async (tab: chrome.tabs.Tab & { id: number }, community: unknown) => {
    if (!isCommunity(community)) return FORBIDDEN
    const url = browser.runtime.getURL(`src/removals.html?sr=${encodeURIComponent(community)}`)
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

// Once a day, on the monitoring alarm: comments past their days and over the
// cap go. The day's start is kept before the prune runs, so a prune that
// fails or stops the worker isn't tried again at every tick. Its line holds
// counts only, since the log goes into public issues.
export const pruneArchiveDaily = async (now = Date.now()) => {
    const { on, days, resetAt } = await currentSettings()
    // Never turned on: nothing to prune, and no database to make
    if (!on && !resetAt) return
    const stored: any = await browser.storage.local.get({ [PRUNED_AT_KEY]: 0 })
    const prunedAt = Number(stored[PRUNED_AT_KEY]) || 0
    if (isFresh(prunedAt, DAY_MS, now)) return
    await browser.storage.local.set({ [PRUNED_AT_KEY]: now })
    try {
        const { byAge, bySize } = await inTurn(() => pruneArchive(days, _archiveLimits.capBytes, now))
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
    storeTurn = Promise.resolve()
    capCheckedAt = -Infinity
    roomMade = undefined
}
