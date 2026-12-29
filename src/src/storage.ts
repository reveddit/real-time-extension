import {
    actionApi,
    LocalStorageItem,
    sortDict_by_numberValuedAttribute,
    trimDict_by_numberValuedAttribute,
    isPlaceholderText,
    setAlarm,
    ALARM_NAME,
    andList,
    createNotification,
    PRODUCT_NAME,
} from './common'
import { oneAtATime, afterWrites } from './one-at-a-time'
import { WATCHED_KEY, watchedOf } from './archive-messages'
import browser from 'webextension-polyfill'

export const INTERVAL_DEFAULT = 1
export const SEEN_COUNT_DEFAULT = 2

// These limits are set with consideration for Chrome's sync & local storage limits,
// and for the objects stored by the extension
export const MAX_SUBSCRIPTIONS = 5
const MAX_LOCAL_STORAGE_ITEMS_PER_OBJECT = 1000
const MAX_SYNC_STORAGE_ITEMS_PER_OBJECT = 130
export const MAX_SYNC_STORAGE_CHANGES = 100
export const MAX_OTHER_SUBSCRIPTIONS = 100

// Chrome and Firefox refuse a storage.sync item whose key and value JSON pass
// 8,192 bytes, and refuse the whole set() call that carries it. 130 entries of
// about 63 bytes reach that, so the writers that add entries also trim each
// list to fit (issue #15). The margin leaves room for the writers that mark
// everything seen without trimming: "u":false is a byte longer than "u":true.
const SYNC_QUOTA_BYTES_PER_ITEM = 8192
const SYNC_ITEM_MARGIN_BYTES = 256
// Both also refuse a set() that would take all of sync storage past 102,400
// bytes, which five accounts with full lists pass. Firefox counts a few bytes
// more per key than Chrome does; the margin covers that too.
const SYNC_QUOTA_BYTES = 102400
const SYNC_TOTAL_MARGIN_BYTES = 1024

export const syncItemBytes = (key: string, value: any) => key.length + (JSON.stringify(value) ?? '').length

const syncItemValueBudget = (storageKey: string) =>
    SYNC_QUOTA_BYTES_PER_ITEM - SYNC_ITEM_MARGIN_BYTES - storageKey.length

// The entries trimDict_by_numberValuedAttribute keeps (the maxNumItems highest
// values), cut further where needed so the dict fits in one sync item, or in
// maxItemBytes when that is given
export const trimDict_toFitSyncItem = (
    dict: Record<string, any>,
    maxNumItems: number,
    numberValuedAttribute: string,
    storageKey: string,
    maxItemBytes?: number,
): Record<string, any> => {
    const budget = maxItemBytes === undefined ? syncItemValueBudget(storageKey) : maxItemBytes - storageKey.length
    const newDict: Record<string, any> = {}
    let bytes = 2 // {}
    let count = 0
    for (const [key, value] of sortDict_by_numberValuedAttribute(dict, numberValuedAttribute)) {
        if (count === maxNumItems) break
        const entryBytes = (count ? 1 : 0) + JSON.stringify(key).length + 1 + JSON.stringify(value).length
        if (bytes + entryBytes > budget) break
        newDict[key] = value
        bytes += entryBytes
        count++
    }
    return newDict
}

// Gives the dicts at trimKeys only the room under the total that the rest of
// toSave and the rest of storage leave, the smaller dict first. A set() that
// fits already is unchanged.
export const fitDicts_toSyncTotal = (
    toSave: Record<string, any>,
    storage: Record<string, any>,
    trimKeys: string[],
    numberValuedAttribute: string,
): Record<string, any> => {
    let room = SYNC_QUOTA_BYTES - SYNC_TOTAL_MARGIN_BYTES
    for (const key of Object.keys(storage)) {
        if (!(key in toSave)) room -= syncItemBytes(key, storage[key])
    }
    for (const key of Object.keys(toSave)) {
        if (!trimKeys.includes(key)) room -= syncItemBytes(key, toSave[key])
    }
    const fitted = { ...toSave }
    const bySize = trimKeys
        .filter(key => key in toSave)
        .sort((a, b) => syncItemBytes(a, toSave[a]) - syncItemBytes(b, toSave[b]))
    bySize.forEach((key, i) => {
        const share = Math.floor(room / (bySize.length - i))
        if (syncItemBytes(key, fitted[key]) > share) {
            fitted[key] = trimDict_toFitSyncItem(fitted[key], Infinity, numberValuedAttribute, key, share)
        }
        room -= syncItemBytes(key, fitted[key])
    })
    return fitted
}

// A save of status lists, each trimmed to fit one sync item, with the entries
// of alongside added as they are. Approved, unlocked, collapsed and orphaned get only the
// room left under the total: losing their oldest entries announces nothing,
// while a known removal dropped from removed would be announced again.
export const fitStatusLists = (
    lists: Record<string, any>,
    storage: Record<string, any>,
    keys: Record<string, string>,
    alongside: Record<string, any> = {},
): Record<string, any> => {
    const toSave: Record<string, any> = {}
    for (const [key, list] of Object.entries(lists)) {
        toSave[key] = trimDict_toFitSyncItem(list, MAX_SYNC_STORAGE_ITEMS_PER_OBJECT, 'c', key)
    }
    Object.assign(toSave, alongside)
    const last = ['approved', 'unlocked', 'collapsed', 'orphaned'].map(type => keys[type])
    return fitDicts_toSyncTotal(toSave, storage, last, 'c')
}

// For the diagnostic log's header: how full sync storage is, and its largest
// items, against the limits
export const formatSyncUsage = (storage: Record<string, any>): string => {
    const sizes = Object.keys(storage).map(key => ({ key, bytes: syncItemBytes(key, storage[key]) }))
    const total = sizes.reduce((sum, { bytes }) => sum + bytes, 0)
    const largest = sizes
        .sort((a, b) => b.bytes - a.bytes)
        .slice(0, 4)
        .map(({ key, bytes }) => `${key} ${bytes}`)
        .join(', ')
    return `sync storage: ${total} bytes in ${sizes.length} items, largest ${largest || 'none'} (limits ${SYNC_QUOTA_BYTES_PER_ITEM} per item, ${SYNC_QUOTA_BYTES} in all)`
}

export const getSyncUsageLine = async (): Promise<string> => {
    try {
        return formatSyncUsage(((await browser.storage.sync.get(null)) as Record<string, any>) || {})
    } catch (err: any) {
        return `sync storage: unreadable (${String(err?.message || err)})`
    }
}

const trackTypes: Record<string, any[] | Record<string, any>> = {
    changes: [],
    removed: {},
    approved: {},
    locked: {},
    unlocked: {},
}

const getObjectName = (type: string, thing: string, isUser: boolean): string => type + (isUser ? '_u_' : '_') + thing

// An account's lists hold its comments found collapsed for everyone else too, and
// those whose parent was removed (collapse-check.ts). Nobody else's comments are
// checked for that.
const userTrackTypes: typeof trackTypes = { ...trackTypes, collapsed: {}, orphaned: {} }
const trackTypesFor = (isUser: boolean) => (isUser ? userTrackTypes : trackTypes)

const addTrackTypes = (object: Record<string, any>, thing: string, isUser = true) => {
    Object.entries(trackTypesFor(isUser)).forEach(([type, empty]) => {
        object[getObjectName(type, thing, isUser)] = empty
    })
}

export const getObjectNamesForThing = (thing: string, isUser = true): Record<string, string> => {
    const names: Record<string, string> = {}
    Object.keys(trackTypesFor(isUser)).forEach(type => {
        names[type] = getObjectName(type, thing, isUser)
    })
    return names
}

// The status lists of an account or of followed items, without its changes
const getStatusListKeys = (thing: string, isUser: boolean): Record<string, string> => {
    const keys = getObjectNamesForThing(thing, isUser)
    delete keys['changes']
    return keys
}

// Each account, then followed items. The accounts: those subscribed, and those
// with lists, as checks keep them for whoever is signed in, subscribed or not
// (addMissingUserLists). storage: all of sync storage.
const ACCOUNT_LIST = getObjectName('removed', '', true)
export const trackedThings = (storage: Record<string, any>): { thing: string; isUser: boolean }[] => {
    const lists = Object.keys(storage).filter(key => key.startsWith(ACCOUNT_LIST))
    const accounts = new Set([
        ...Object.keys(storage.user_subscriptions || {}),
        ...lists.map(key => key.slice(ACCOUNT_LIST.length)),
    ])
    return [...[...accounts].map(thing => ({ thing, isUser: true })), { thing: 'other', isUser: false }]
}

// Whether what's unseen of a thing counts: on the icon, in the popup and in the
// note of older removals. Only the account signed in is checked, so another's
// lists stay as they were when it last was, maybe years ago (before 0.0.3.2,
// every one subscribed was checked). It counts for 30 days after its last
// change, one dated ahead of now by another computer's clock too, and again once
// it's signed in. History lists its changes either way.
const COUNTS_FOR_S = 30 * 24 * 60 * 60
export const isCounted = (storage: Record<string, any>, thing: string, isUser: boolean, signedIn?: string): boolean => {
    const changes: any[] = storage[getObjectName('changes', thing, isUser)] || []
    return !isUser || thing === signedIn || changes.some(change => change.o > Date.now() / 1000 - COUNTS_FOR_S)
}

// The user's items monitoring's last pass saw in the logged-out view,
// { ids, t } in local storage (bridge.ts reads it)
export const getPublicLiveKey = (user: string): string => getObjectName('public_live', user, true)

// When a check last read the logged-in user's items, and since when the
// checks after it have read none (lookup-status.ts noteItemsCheck), for the
// status line and the history page's first scan. Not named items_…: the
// history page reloads at any change of a key so named.
export const OWN_ITEMS_CHECK_KEY = 'own_items_check'

export const getOldestDateKey = (thing: string, isUser: boolean): string => getObjectName('oldest_date', thing, isUser)

export const getUserInit = (user: string): Record<string, any> => {
    const result = {}
    addTrackTypes(result, user, true)
    return result
}

const getStorageInit = () => {
    const result = {
        user_subscriptions: {},
        user_unsubscriptions: {}, // tracks if username has ever been manually unsubscribed, so it doesn't auto-subscribe again
        other_subscriptions: {},
        options: {
            interval: INTERVAL_DEFAULT,
            seen_count: SEEN_COUNT_DEFAULT,
            removal_status: { track: true, notify: true },
            lock_status: { track: true, notify: true },
            collapse_status: { track: true, notify: true },
            highlight_own_profile_status: true,
        },
        last_check: null,
    }
    addTrackTypes(result, 'other', false)
    return result
}

// Each thing's lists in their turn (markThingSeen)
export const markEverythingAsSeen = async () => {
    for (const { thing, isUser } of trackedThings(await browser.storage.sync.get(null))) {
        await markThingSeen(thing, isUser)
    }
    updateBadgeUnseenCount()
}

// One key of local storage, with what it holds when nothing is stored there.
// Rejects when storage fails, unlike request-gates' readLocal, so a caller
// that writes back doesn't overwrite what it couldn't read.
// pick shapes the answer inside the same .then: callers depend on its timing.
const readLocal = <T, R = T>(
    key: string,
    empty: T,
    pick: (value: T) => R = value => value as unknown as R,
): Promise<R> => browser.storage.local.get({ [key]: empty }).then((r: any) => pick(r[key] || empty))

const saveLocal = (key: string, value: any) => browser.storage.local.set({ [key]: value })
// update changes the value in place, or returns its replacement. One update of
// a key at a time, in every context (one-at-a-time.ts), as each rewrites it whole.
const updateLocal = <T>(key: string, empty: T, update: (value: T) => T | void, save = saveLocal): Promise<void> =>
    oneAtATime(key, async () => {
        const value = await readLocal(key, empty)
        await save(key, update(value) ?? value)
    })

// The personal archive's switch and how many days it keeps copies (archive-*.ts).
// Kept in this browser only, apart from the synced options, which the options
// page saves whole. This is its one writer: the options page writes it the
// moment a control changes, and the invites turn it on. resetAt is when it
// was last turned off or cleared, so a batch read before then is dropped.
export const ARCHIVE_SETTINGS_KEY = 'personal_archive'
export const ARCHIVE_DAYS = [7, 30, 90]
export interface ArchiveSettings {
    on: boolean
    days: number
    resetAt: number
    // Keep what every profile page opened lists (Step 4 of
    // SUBREDDIT-REMOVALS-PLAN-2026-12.md), off by default
    profiles: boolean
    // Tell of the removals watching finds (Step 4's "Notifications"), on by
    // default
    watchNotify: boolean
}
const ARCHIVE_DEFAULTS: ArchiveSettings = { on: false, days: 30, resetAt: 0, profiles: false, watchNotify: true }
export const archiveSettingsOf = (stored: any): ArchiveSettings => ({
    on: stored?.on === true,
    days: ARCHIVE_DAYS.includes(stored?.days) ? stored.days : ARCHIVE_DEFAULTS.days,
    resetAt: Number(stored?.resetAt) || 0,
    profiles: stored?.profiles === true,
    watchNotify: stored?.watchNotify !== false,
})
export const getArchiveSettings = (): Promise<ArchiveSettings> =>
    readLocal(ARCHIVE_SETTINGS_KEY, ARCHIVE_DEFAULTS, archiveSettingsOf)
export const setArchiveSettings = (changes: {
    on?: boolean
    days?: number
    profiles?: boolean
    watchNotify?: boolean
    cleared?: boolean
}): Promise<void> =>
    updateLocal<ArchiveSettings>(ARCHIVE_SETTINGS_KEY, ARCHIVE_DEFAULTS, stored => {
        const settings = archiveSettingsOf(stored)
        const off = (changes.on === false && settings.on) || changes.cleared
        return archiveSettingsOf({
            ...settings,
            ...('on' in changes && { on: changes.on }),
            ...('days' in changes && { days: changes.days }),
            ...('profiles' in changes && { profiles: changes.profiles }),
            ...('watchNotify' in changes && { watchNotify: changes.watchNotify }),
            ...(off && { resetAt: Date.now() }),
        })
    })

// chrome.storage.sync as the writers below have long used it, as a promise: a
// read that fails answers undefined, and a write calls back even when refused
const syncGet = (keys: any) => new Promise<Record<string, any>>(resolve => chrome.storage.sync.get(keys, resolve))
const syncSet = (items: Record<string, any>) =>
    new Promise<void>(resolve => chrome.storage.sync.set(items, () => resolve()))

// A content script runs in reddit's or reveddit's origin, which doesn't share
// the extension's locks, so the background makes its writes of what other
// contexts write too: background.ts runs each of these by name (PAGE_WRITES),
// through its ...Here version
export const PAGE_WRITE = 'page-write'
export const inContentScript = () => /^http/.test(location.protocol)
export const byBackground = (write: string, ...args: unknown[]): Promise<any> =>
    browser.runtime
        .sendMessage({ action: PAGE_WRITE, write, args })
        .then((r: any) => (r?.ok ? r.answer : Promise.reject(new Error(r?.error || 'no answer'))))

// Followed items' notification and its pending entry, and their entry beside the
// accounts' in the popup's, the badge's and history's lists. An account's are
// named for it, and an account can be named "other".
export const FOLLOWED_NOTIFICATION = 'reveddit:followed'
export const notificationName = (thing: string, isUser: boolean) => (isUser ? thing : FOLLOWED_NOTIFICATION)

// The turn of a thing's status lists, and for followed items their list too:
// a check's save, marking seen, following and unfollowing, subscribing an
// account. Each reads them in its turn, so none undoes another's save.
export const statusListsLock = (thing: string, isUser: boolean) => `lists:${notificationName(thing, isUser)}`

const PENDING_NOTIFICATIONS_KEY = 'pending_notifications'

type PendingNotification = {
    thing: string
    message: string
    itemIds?: string[]
    firstAttemptAt: number
    attempts: number
}

export type PendingNotificationData = Omit<PendingNotification, 'thing'>

export const getPendingNotification = (thing: string): Promise<PendingNotification | null> =>
    readLocal<Record<string, PendingNotification>, PendingNotification | null>(
        PENDING_NOTIFICATIONS_KEY,
        {},
        all => all[thing] || null,
    )

export const setPendingNotification = (thing: string, data: PendingNotificationData) =>
    updateLocal<Record<string, any>>(PENDING_NOTIFICATIONS_KEY, {}, all => {
        all[thing] = { thing, ...data }
    })

export const clearPendingNotification = (thing: string) =>
    updateLocal<Record<string, any>>(PENDING_NOTIFICATIONS_KEY, {}, all => {
        delete all[thing]
    })

const NOTIFICATION_LOG_KEY = 'notification_log'
const NOTIFICATION_LOG_MAX = 50

export type NotificationLogEntry = {
    ts: number
    id: string
    title: string
    message: string
    itemIds?: string[]
    source: 'recent' | 'retry' | 'backlog_summary' | 'hidden_account'
}

export const getNotificationLog = (): Promise<NotificationLogEntry[]> =>
    readLocal<NotificationLogEntry[]>(NOTIFICATION_LOG_KEY, [])

export const appendNotificationLog = (entry: NotificationLogEntry): Promise<void> =>
    updateLocal<NotificationLogEntry[]>(NOTIFICATION_LOG_KEY, [], log => {
        log.push(entry)
        if (log.length > NOTIFICATION_LOG_MAX) {
            log.splice(0, log.length - NOTIFICATION_LOG_MAX)
        }
    })

const BACKLOG_SUMMARY_KEY = 'backlog_summary'
export const BACKLOG_SUMMARY_DELAY_MS = 12 * 60 * 60 * 1000

type BacklogSummaryState = {
    installedAt: number | null
    initialBacklogNotified: boolean
    initialNotifiedIds: string[]
    summarySent: boolean
}

export const getBacklogSummaryState = (): Promise<BacklogSummaryState> =>
    readLocal<Record<string, any>, BacklogSummaryState>(BACKLOG_SUMMARY_KEY, {}, state => ({
        installedAt: state.installedAt ?? null,
        initialBacklogNotified: !!state.initialBacklogNotified,
        initialNotifiedIds: Array.isArray(state.initialNotifiedIds) ? state.initialNotifiedIds : [],
        summarySent: !!state.summarySent,
    }))

const updateBacklogSummary = (fields: Record<string, any>): Promise<void> =>
    updateLocal<Record<string, any>>(BACKLOG_SUMMARY_KEY, {}, state => {
        Object.assign(state, fields)
    })

export const setBacklogSummaryInstalledAt = (ts: number): Promise<void> => updateBacklogSummary({ installedAt: ts })

export const markBacklogInitialNotified = (notifiedIds: string[]): Promise<void> =>
    updateBacklogSummary({ initialBacklogNotified: true, initialNotifiedIds: notifiedIds })

export const markBacklogSummarySent = (): Promise<void> =>
    updateBacklogSummary({ initialBacklogNotified: true, summarySent: true })

// Returns the lists it marked, the only ones to save: a save of all of storage
// would undo whatever a check saved since it was read, and announce again a
// removal that save recorded
export const markThingAsSeen = (storage: Record<string, any>, thing: string, isUser: boolean) => {
    const marked: Record<string, any> = {}
    // An account unsubscribed since its notification, or since the popup
    // opened, no longer has lists
    Object.values(getStatusListKeys(thing, isUser)).forEach(fullKeyname => {
        if (!storage[fullKeyname]) return
        Object.values(storage[fullKeyname]).forEach((item: any) => {
            item.u = false
        })
        marked[fullKeyname] = storage[fullKeyname]
    })
    return marked
}

// Ids in the order History lists their latest changes: the latest first, and
// those one check found in the order it recorded them. Then any it no longer lists.
export const inHistoryOrder = (ids: string[], changes: any[] = []): string[] => {
    const latestFirst = [...changes].sort((a, b) => b.o - a.o).map(change => change.i)
    return [...new Set([...latestFirst.filter(id => ids.includes(id)), ...ids])]
}

// A thing's lists marked seen, read and saved in their turn: a check that saves
// meanwhile waits, rather than having its new removal undone. Answers with the
// ids that were unseen, as History lists them, even when the save is refused
// (onRefused).
export const markThingSeen = (
    thing: string,
    isUser: boolean,
    onRefused: (err: any) => void = () => {},
): Promise<string[]> =>
    oneAtATime(statusListsLock(thing, isUser), async () => {
        const storage = (await browser.storage.sync.get(null)) as Record<string, any>
        const unseen = inHistoryOrder(
            getUnseenIDs_thing(thing, isUser, storage),
            storage[getObjectName('changes', thing, isUser)],
        )
        const marked = markThingAsSeen(storage, thing, isUser)
        // A list last saved before checks left room for the marks
        // (SYNC_ITEM_MARGIN_BYTES) may be too big once marked: it's cut to fit
        await browser.storage.sync
            .set(marked)
            .catch(() => browser.storage.sync.set(fitStatusLists(marked, storage, getStatusListKeys(thing, isUser))))
            .catch(onRefused)
        return unseen
    })

// History's address for an account just marked seen, or for followed items
// (null, as its rows have them): at the first of what was unseen (markThingSeen's
// answer), or with nothing unseen, at its top
export const historyUrlFor = (user: string | null, [first]: string[]): string => {
    const whose = user === null ? '' : `u=${encodeURIComponent(user)}&`
    return chrome.runtime.getURL(`src/history.html${first ? `?${whose}at=${first}` : ''}`)
}

const markSeenForStorageKey = (
    storage: Record<string, any>,
    storage_keys: Record<string, string>,
    key: string,
    ids: Record<string, any>,
) => {
    const storage_item = storage[storage_keys[key]]
    if (!storage_item) return
    Object.keys(ids).forEach(id => {
        if (id in storage_item) storage_item[id].u = false
    })
}

// A reveddit page's items load well after the page read sync storage, and a
// check may save in between. So marking reads storage again, in the lists'
// turn, and saves only the lists it marks: the page's copy would undo that
// save, and announce again a removal the save recorded. What no check has
// recorded yet is left to it: marked seen here, its removal would never be told.
// Answers whether it saved.
export const markIDsAsSeenHere = (
    user: string,
    is_user: boolean,
    removed_ids: Record<string, any>,
    approved_ids: Record<string, any>,
    locked_ids: Record<string, any>,
    unlocked_ids: Record<string, any>,
): Promise<boolean> =>
    oneAtATime(statusListsLock(user, is_user), async () => {
        const storage_keys = getStatusListKeys(user, is_user)
        const storage = await syncGet(undefined)
        if (!storage || !trackedThings(storage).some(({ thing, isUser }) => thing === user && isUser === is_user)) {
            return false
        }
        // One that's removed was maybe found collapsed before, or its parent
        // removed, which counts on the icon as well
        for (const key of ['removed', 'collapsed', 'orphaned']) {
            markSeenForStorageKey(storage, storage_keys, key, removed_ids)
        }
        markSeenForStorageKey(storage, storage_keys, 'approved', approved_ids)
        markSeenForStorageKey(storage, storage_keys, 'locked', locked_ids)
        markSeenForStorageKey(storage, storage_keys, 'unlocked', unlocked_ids)
        // Seen takes a letter more than unseen, so they have to fit like the
        // monitoring save's
        const lists = Object.fromEntries(
            Object.values(storage_keys)
                .filter(key => storage[key])
                .map(key => [key, storage[key]]),
        )
        await syncSet(fitStatusLists(lists, storage, storage_keys))
        return true
    })

export const markIDsAsSeenIfSubscribed = (
    user: string,
    is_user: boolean,
    removed_ids: Record<string, any>,
    approved_ids: Record<string, any>,
    locked_ids: Record<string, any>,
    unlocked_ids: Record<string, any>,
    callback: () => void = () => {},
) => {
    const args = [user, is_user, removed_ids, approved_ids, locked_ids, unlocked_ids] as const
    ;(inContentScript() ? byBackground('markIDsAsSeenIfSubscribed', ...args) : markIDsAsSeenHere(...args)).then(
        saved => saved && callback(),
        () => {},
    )
}

// Following and unfollowing, in followed items' turn (statusListsLock). A
// refused save still calls back, as the switches and buttons show what's saved.
export const subscribeIdHere = (id: string): Promise<void> =>
    oneAtATime(statusListsLock('other', false), async () => {
        const key = 'other_subscriptions'
        const result = await syncGet(key)
        result[key][id] = { t: Math.floor(new Date().getTime() / 1000) }
        const itemsToSave = trimDict_by_numberValuedAttribute(result[key], MAX_OTHER_SUBSCRIPTIONS, 't')
        await syncSet({ [key]: itemsToSave })
    })
export const subscribeId = (id: string, callback: () => void = () => {}) => {
    ;(inContentScript() ? byBackground('subscribeId', id) : subscribeIdHere(id)).then(
        () => callback(),
        () => {},
    )
}
export const unsubscribeIdHere = (id: string): Promise<void> =>
    oneAtATime(statusListsLock('other', false), async () => {
        const mainKey = 'other_subscriptions'
        const otherKeys = getStatusListKeys('other', false)
        const result = await syncGet(Object.values(otherKeys).concat(mainKey))
        delete result[mainKey][id]
        Object.values(otherKeys).forEach(fullKeyname => {
            if (id in result[fullKeyname]) {
                delete result[fullKeyname][id]
            }
        })
        // In place: run for a content script, the background can't message itself
        await browser.storage.sync.set(result).then(updateBadgeUnseenCount, () => {})
    })
export const unsubscribeId = (id: string, callback: () => void = () => {}) => {
    ;(inContentScript() ? byBackground('unsubscribeId', id) : unsubscribeIdHere(id)).then(
        () => callback(),
        () => {},
    )
}

// An account's status lists that aren't stored yet, empty as an account starts
// them, added in the account's turn. Monitoring keeps lists for whoever is
// logged in, subscribed or not, and its check may save their first ones
// meanwhile: empty ones in their place would forget the account's recorded
// removals, and announce them again.
export const addMissingUserLists = (user: string): Promise<void> =>
    oneAtATime(statusListsLock(user, true), async () => {
        const userInit = getUserInit(user)
        const stored = await syncGet(Object.keys(userInit))
        const missing = Object.fromEntries(Object.entries(userInit).filter(([key]) => !(key in stored)))
        if (Object.keys(missing).length) {
            await syncSet(missing)
        }
    })

// Takes some of an account's items off its approved list, as if they had never
// been seen standing: a version before 0.0.6.5 approved the comments that Reddit
// had taken down itself, as it couldn't tell
export const forgetApprovals = (user: string, ids: string[]): Promise<void> =>
    oneAtATime(statusListsLock(user, true), async () => {
        const key = getObjectNamesForThing(user)['approved']
        const approved = (await syncGet(key))[key] || {}
        if (!ids.some(id => id in approved)) return
        for (const id of ids) delete approved[id]
        // Not syncSet, which hides a refusal
        await browser.storage.sync.set({ [key]: approved })
    })

// Answers with why it didn't subscribe, when it didn't. The subscription and
// the account's lists each in their own turn, so it never waits on two.
export const subscribeUserHere = async (user: string): Promise<string | undefined> => {
    const why = await oneAtATime('user_subscriptions', async () => {
        const { user_subscriptions } = await syncGet('user_subscriptions')
        if (user in user_subscriptions) {
            return 'already subscribed to this user'
        }
        if (Object.keys(user_subscriptions).length >= MAX_SUBSCRIPTIONS) {
            return 'maximum number of subscriptions reached'
        }
        user_subscriptions[user] = true
        await syncSet({ user_subscriptions })
    })
    if (!why) {
        await addMissingUserLists(user)
    }
    return why
}

// Every caller hears back: one that failed hears why
export const subscribeUser = (
    user: string,
    callbackSuccess: () => void = () => {},
    callbackError: (msg: string) => void = () => {},
) => {
    ;(inContentScript() ? byBackground('subscribeUser', user) : subscribeUserHere(user)).then(
        why => (why ? callbackError(why) : callbackSuccess()),
        err => callbackError(String(err?.message || err)),
    )
}

export const initStorage = (callback: () => void) => {
    chrome.storage.sync.get(undefined as any, storage => {
        if (Object.keys(storage).length === 0) {
            chrome.storage.sync.set(getStorageInit(), callback)
        } else {
            callback()
        }
    })
}

// Every account and followed items, each with its ids, unseen only where they
// count (isCounted)
export const getSubscribedUsers_withSeenAndUnseenIDs = (
    callback: (users_withIDs: Record<string, any>, storage: Record<string, any>) => void,
) => {
    chrome.storage.local.get(['last_logged_in_user'], local => {
        chrome.storage.sync.get(undefined as any, storage => {
            // Defensive check: ensure storage has required properties
            if (!storage || !storage.user_subscriptions) {
                storage = storage || {}
                storage.user_subscriptions = storage.user_subscriptions || {}
                storage.other_subscriptions = storage.other_subscriptions || {}
                storage.options = storage.options || { removal_status: { track: true }, lock_status: { track: true } }
            }
            const users_withIDs: Record<string, any> = {}
            trackedThings(storage).forEach(({ thing, isUser }) => {
                const ids = getIDs_thing(thing, isUser, storage)
                const counted = isCounted(storage, thing, isUser, local?.last_logged_in_user as string)
                users_withIDs[notificationName(thing, isUser)] = counted ? ids : { ...ids, unseen: [] }
            })
            callback(users_withIDs, storage)
        })
    })
}

export const getUnseenIDs_thing = (thing: string, isUser: boolean, storage: Record<string, any>) => {
    return getIDs_thing(thing, isUser, storage)['unseen']
}

// Get IDs of items whose status has changed
export const getIDs_thing = (thing: string, isUser: boolean, storage: Record<string, any>) => {
    // Defensive checks for options
    const options = storage.options || {}
    const removal_status = options.removal_status || {}
    const lock_status = options.lock_status || {}
    const track_removal = removal_status.track !== false
    const track_lock = lock_status.track !== false
    const unseenIDs: Record<string, boolean> = {}
    const seenIDs: Record<string, boolean> = {}
    let types = []
    const keys = getObjectNamesForThing(thing, isUser)
    if (track_removal) types.push(keys['removed'], keys['approved'])
    if (track_lock) types.push(keys['locked'], keys['unlocked'])
    if (isUser && getCollapseStatus(options).track) types.push(keys['collapsed'], keys['orphaned'])

    types.forEach(type => {
        const storageType = storage[type] || {}
        Object.keys(storageType).forEach(id => {
            const item = storageType[id]
            if (item && item.u) unseenIDs[id] = true
            else seenIDs[id] = true
        })
    })
    return { unseen: Object.keys(unseenIDs), seen: Object.keys(seenIDs) }
}

export const getLocalStorageItems = (thing: string, isUser: boolean) => {
    const key_localStorage = getObjectName('items', thing, isUser)
    return browser.storage.local.get({ [key_localStorage]: {} }).then(localStorageItems => {
        return localStorageItems[key_localStorage]
    })
}

// Chrome and Edge give the whole extension 10 MB here, and refuse a write that
// would pass it. A few hundred long posts do, and then no check could save the
// counts by which their author's removals are told. So where there's no room, the
// older half of the posts with more text than this keep only this much, then half
// of the rest, until the write goes in. That leaves room for what else is saved
// here too, such as the wait after a 429. A write that fails for another reason
// cuts nothing. Only the message tells the two apart: it isn't a DOMException, as
// the archive's is (archive-background.ts isQuotaError). A text cut here is marked
// (x), or the next check would take it for an edit and put the whole one back.
const TEXT_KEPT_WITHOUT_ROOM = 10000
const saveItems = (key: string, items: Record<string, any>): Promise<void> =>
    saveLocal(key, items).catch(error => {
        const long = sortDict_by_numberValuedAttribute(items, 'o').filter(
            ([, { b }]) => b?.length > TEXT_KEPT_WITHOUT_ROOM,
        )
        if (!long.length || !/quota/i.test(String(error?.message))) throw error
        for (const [id, item] of long.slice(long.length / 2)) {
            // Never half an emoji, which Chrome stores as another character
            const b = item.b.slice(0, TEXT_KEPT_WITHOUT_ROOM).replace(/[\ud800-\udbff]$/, '')
            items[id] = { ...item, b, x: 1 }
        }
        return saveItems(key, items)
    })

// A write rewrites the whole object, up to 1,000 items with their text, and
// most checks have nothing to add. onlyNew: first records, which take the
// place of none kept meanwhile, as one kept has its counts and its words. One
// kept without words, or without a post's text, takes theirs (monitoring.ts
// wordsLacking).
export const addLocalStorageItems = async (
    items: Record<string, any>,
    thing: string,
    isUser: boolean,
    onlyNew = false,
) => {
    if (!Object.keys(items).length) {
        return
    }
    const update = (storedItems: Record<string, any>) => {
        for (const [id, item] of Object.entries(items)) {
            const kept = onlyNew && storedItems[id]
            const b = kept?.b || item.b
            storedItems[id] = kept ? { ...kept, t: kept.t || item.t, ...(b && { b }) } : item
        }
        if (Object.keys(storedItems).length > MAX_LOCAL_STORAGE_ITEMS_PER_OBJECT) {
            return trimDict_by_numberValuedAttribute(storedItems, MAX_LOCAL_STORAGE_ITEMS_PER_OBJECT, 'o')
        }
    }
    await updateLocal(getObjectName('items', thing, isUser), {}, update, saveItems)
}

// The words a page shows for a followed comment, on its record in place of
// text reddit no longer gives: what reddit gave keeps its markdown, which the
// page's text has lost
export const keepPageTextHere = (id: string, text: string): Promise<void> => {
    const key = getObjectName('items', 'other', false)
    return oneAtATime(key, async () => {
        const storedItems = await readLocal<Record<string, any>>(key, {})
        const item = storedItems[id]
        if (item && isPlaceholderText(item.t)) {
            const itemObj = new LocalStorageItem({ object: item })
            itemObj.setText(text)
            storedItems[id] = itemObj
            await browser.storage.local.set({ [key]: storedItems })
        }
    })
}
export const keepPageText = (id: string, text: string): Promise<void> =>
    inContentScript() ? byBackground('keepPageText', id, text) : keepPageTextHere(id, text)

export const getItemFromLocalStorage = (
    thing: string,
    isUser: boolean,
    id: string,
    localStorage: Record<string, any>,
) => {
    const key = getObjectName('items', thing, isUser)
    if (key in localStorage) {
        if (id in localStorage[key]) {
            return new LocalStorageItem({ object: localStorage[key][id] })
        }
    }
    return ''
}

export const getAllChanges = (callback: (changesByUser: Record<string, any[]>) => void) => {
    chrome.storage.sync.get(undefined as any, (storage = {}) => {
        const changesByUser: Record<string, any[]> = {}
        trackedThings(storage).forEach(({ thing, isUser }) => {
            const changes = storage[getObjectName('changes', thing, isUser)] as any[] | undefined
            if (changes?.length) changesByUser[notificationName(thing, isUser)] = changes
        })
        callback(changesByUser)
    })
}

// What's chosen for the person's own comments collapsed for others, and for those
// whose parent was removed. With
// nothing stored, as after the update that brought the choice, it goes by the
// one for removed content, so no one who turned notifications off gets these.
export const getCollapseStatus = (options: Record<string, any>): { track: boolean; notify: boolean } => {
    const { track, notify } = options?.collapse_status || options?.removal_status || {}
    return { track: track !== false, notify: notify !== false }
}

// Per-type notification eligibility: a change type can produce system
// notifications only when it is both tracked and notify-enabled. Track alone
// still records changes for the badge and history. Missing settings default
// to enabled, matching the stored defaults.
export const getNotifyFlags = (
    options: Record<string, any>,
): { removal: boolean; lock: boolean; collapse: boolean } => {
    const removal = (options || {}).removal_status || {}
    const lock = (options || {}).lock_status || {}
    const collapse = getCollapseStatus(options)
    return {
        removal: removal.track !== false && removal.notify !== false,
        lock: lock.track !== false && lock.notify !== false,
        collapse: collapse.track && collapse.notify,
    }
}

export const getOptions = (callback: (options: Record<string, any>) => any) => {
    return browser.storage.sync
        .get(['options'])
        .then((result: Record<string, any>) => callback((result || {}).options))
        .catch(err => {
            console.log(err)
            return callback({})
        })
}

// The minutes between checks the user chose on the options page, if they're stored
const chosenInterval = (options: Record<string, any> | undefined): number | undefined => {
    const interval = Number(options?.interval)
    return Number.isInteger(interval) && interval > 0 ? interval : undefined
}

// The monitoring alarm at the interval the user chose on the options page,
// never the compiled default, so that making it again never undoes a raised
// interval
export const setAlarmFromOptions = (): Promise<void> =>
    getOptions(options => setAlarm(chosenInterval(options) ?? INTERVAL_DEFAULT))

// Chrome clears an extension's alarms when it updates it, a reload of a loaded
// build included, and only the install and the options page make the
// monitoring alarm. Checks then waited for the watchdog (background.ts), which
// needs the worker awake for 65 s: none ran for 16 minutes after Chrome updated
// the store copy to 0.0.5.28 (2026-10-26), nor in the minutes after a loaded
// build was reloaded (2026-12-14). So each start of the background makes a
// missing alarm again, and one at another interval than the chosen one, which
// another computer may have changed: the browser syncs the number, not the
// alarm. So too one that waits longer than its interval: it was set before the
// clock went back, and Chrome, which keeps its time through a restart, would run
// no check until the clock got there again. One already right keeps its time, as
// does any while no number is read.
export const restoreCheckAlarm = async (): Promise<void> => {
    const alarm: any = await new Promise(resolve => chrome.alarms.get(ALARM_NAME, resolve))
    if (!alarm) return setAlarmFromOptions()
    const isTooFar = alarm.scheduledTime - Date.now() > alarm.periodInMinutes * 60 * 1000
    await getOptions(options => {
        const interval = chosenInterval(options)
        if (interval && (isTooFar || interval !== alarm.periodInMinutes)) setAlarm(interval)
    })
}

// The options under their stored names, the ones the defaults leave unset too
export type SavedOptions = ReturnType<typeof getStorageInit>['options'] & {
    hide_subscribe: boolean
}
// Retired, and dropped from the stored options when they're next written
const RETIRED_OPTIONS = ['custom_clientid', 'monitor_quarantined']

// The options page saves each change the moment it's made: the fields given,
// the rest as stored. One write at a time, so two changes made quickly both
// land. A write the browser refuses rejects, and the page shows what's stored.
export const updateOptions = (changes: Partial<SavedOptions>): Promise<void> =>
    oneAtATime('options', async () => {
        const { options } = (await browser.storage.sync.get('options')) as Record<string, any>
        await writeOptions(options, changes)
    })
// The write alone, over the options as the page has them: for one that's closing,
// which nothing it waits for reaches
export const writeOptions = (options: Partial<SavedOptions>, changes: Partial<SavedOptions>): Promise<void> => {
    const next: Record<string, any> = { ...options, ...changes }
    for (const key of RETIRED_OPTIONS) delete next[key]
    return browser.storage.sync.set({ options: next })
}

// --- Rate-limit backoff (shared across the monitoring alarm) ---
// Reddit returns 403/429 when too many requests come from one client in a short
// window, which on old.reddit can lock the user out of browsing for minutes.
// Instead of hammering at the fixed poll interval, back off exponentially and
// skip cycles until the cooldown expires.
const RATE_LIMIT_UNTIL_KEY = 'rate_limit_until'
const RATE_LIMIT_LEVEL_KEY = 'rate_limit_level'
// Last 429 timestamp, kept across clearRateLimitBackoff: the backoff keys reset
// on the first success, but the verification budget stays reduced for a while
// after (see computeAbsentVerifyBudget) so a recovered cycle doesn't burst
// straight back into the limiter.
export const RATE_LIMIT_LAST_HIT_KEY = 'rate_limit_last_hit'
export const RATE_LIMIT_BASE_MS = 2 * 60 * 1000 // 2 minutes
const RATE_LIMIT_MAX_MS = 30 * 60 * 1000 // 30 minutes

// Hits and clears run one at a time, in the order they're called, in every
// context (the popup's follow lookup sees 429s too): callers don't await a hit
// (flagIfRateLimited), and a clear that started before the hit was written
// would otherwise erase it
const BACKOFF_LOCK = 'rate_limit_backoff'

// When a monitoring cycle began that read the person's own posts and
// comments through to its end with no 429 (request-gates.ts noteCycleDone),
// which lets extra reads go an hour after the last 429
export const CLEAN_CYCLE_KEY = 'monitoring_clean_cycle'
// When an extra read (request-gates.ts extraReadsWait: one the personal
// archive makes on its own) last met a 429, which halves the extras' hourly
// caps until a day passes with no 429 ("Your own posts and comments first"):
// kept through any 429 less than a day after the one before, and cleared by
// the first 429 after a day with none, unless an extra read met that one too.
// A 429 that monitoring met sets nothing.
const RATE_LIMIT_EXTRA_HIT_KEY = 'rate_limit_extra_hit'
export const EXTRAS_HALVED_MS = 24 * 60 * 60 * 1000

export const recordRateLimitHit = (extra = false): Promise<number> =>
    oneAtATime(BACKOFF_LOCK, async () => {
        const result = await browser.storage.local.get({
            [RATE_LIMIT_LEVEL_KEY]: 0,
            [RATE_LIMIT_LAST_HIT_KEY]: 0,
            [RATE_LIMIT_EXTRA_HIT_KEY]: 0,
        })
        const level = (result[RATE_LIMIT_LEVEL_KEY] as number) || 0
        const waitMs = Math.min(RATE_LIMIT_BASE_MS * Math.pow(2, level), RATE_LIMIT_MAX_MS)
        const now = Date.now()
        const last = Number(result[RATE_LIMIT_LAST_HIT_KEY]) || 0
        const kept = Number(result[RATE_LIMIT_EXTRA_HIT_KEY]) || 0
        const extraHit = extra ? now : now - last < EXTRAS_HALVED_MS ? kept : 0
        await browser.storage.local.set({
            [RATE_LIMIT_UNTIL_KEY]: now + waitMs,
            [RATE_LIMIT_LEVEL_KEY]: level + 1,
            [RATE_LIMIT_LAST_HIT_KEY]: now,
            ...(extraHit && { [RATE_LIMIT_EXTRA_HIT_KEY]: extraHit }),
        })
        if (kept && !extraHit) await browser.storage.local.remove(RATE_LIMIT_EXTRA_HIT_KEY)
        return waitMs
    })

// When the last 429 came, and the last an extra read met, 0 for none, after
// any hit still being written
export const getRateLimitHits = (): Promise<{ last: number; extra: number }> =>
    afterWrites(BACKOFF_LOCK, async () => {
        const result = await browser.storage.local.get({ [RATE_LIMIT_LAST_HIT_KEY]: 0, [RATE_LIMIT_EXTRA_HIT_KEY]: 0 })
        return {
            last: Number(result[RATE_LIMIT_LAST_HIT_KEY]) || 0,
            extra: Number(result[RATE_LIMIT_EXTRA_HIT_KEY]) || 0,
        }
    })

export const getMsSinceLastRateLimitHit = async (): Promise<number | null> => {
    const result = await browser.storage.local.get({ [RATE_LIMIT_LAST_HIT_KEY]: 0 })
    const last = (result[RATE_LIMIT_LAST_HIT_KEY] as number) || 0
    return last > 0 ? Math.max(0, Date.now() - last) : null
}

// How long a backoff until then still runs. One further ahead than the longest was
// started before the clock went back, and is over.
const backoffLeft = (until: unknown): number => {
    const left = Number(until) - Date.now()
    return left > 0 && left <= RATE_LIMIT_MAX_MS ? left : 0
}

// A lookup that answered ends the backoff, but only once it has run out. A
// lookup that hit a 429 stops its own loop and still answers with what it
// read, and a later lookup in the same cycle answers too; neither may erase
// the backoff that 429 started, or the next cycle runs straight back into the
// limiter and the level never climbs.
export const clearRateLimitBackoff = (): Promise<void> =>
    oneAtATime(BACKOFF_LOCK, async () => {
        const result = await browser.storage.local.get({ [RATE_LIMIT_LEVEL_KEY]: 0, [RATE_LIMIT_UNTIL_KEY]: 0 })
        const until = Number(result[RATE_LIMIT_UNTIL_KEY]) || 0
        if (backoffLeft(until)) {
            return
        }
        if (result[RATE_LIMIT_LEVEL_KEY] || until) {
            await browser.storage.local.set({ [RATE_LIMIT_UNTIL_KEY]: 0, [RATE_LIMIT_LEVEL_KEY]: 0 })
        }
    })

// After any hit still being written, so a loop that just saw a 429 reads it
export const getRateLimitBackoffRemainingMs = (): Promise<number> =>
    afterWrites(BACKOFF_LOCK, async () => {
        const result = await browser.storage.local.get({ [RATE_LIMIT_UNTIL_KEY]: 0 })
        return backoffLeft(result[RATE_LIMIT_UNTIL_KEY])
    })

// Message for the popup's "send a test notification" link: confirms the
// system-level pipeline works, and flags any notification types turned off in
// options so a quiet extension isn't mistaken for a broken one.
// watched: whether watched people's removals notify, undefined while copies
// are off, since then no one is watched
export const getTestNotificationMessage = (options: Record<string, any>, watched?: boolean): string => {
    const flags = getNotifyFlags(options)
    const off = [flags.removal ? '' : 'removed', flags.lock ? '' : 'locked', flags.collapse ? '' : 'collapsed'].filter(
        Boolean,
    )
    const kinds = [off.length ? `${andList(off)} content` : '', watched === false ? 'people you watch' : ''].filter(
        Boolean,
    )
    if (!kinds.length) return 'If you see this, notifications are working.'
    const note = `notifications for ${kinds.join(' and for ')} are turned off in options.`
    return off.length === Object.keys(flags).length && watched !== true
        ? `If you see this, notifications are working, but ${note}`
        : `If you see this, notifications are working. Note: ${note}`
}

// The test notification, from the popup or the options page
export const sendTestNotification = async (): Promise<void> => {
    const [{ options }, archive] = await Promise.all([
        browser.storage.sync.get('options') as Promise<Record<string, any>>,
        getArchiveSettings(),
    ])
    await createNotification({
        notificationId: 'reveddit:test',
        title: 'Reveddit test notification',
        message: getTestNotificationMessage(options || {}, archive.on ? archive.watchNotify : undefined),
    })
}
// What the popup and the options page say once it's sent
export const TEST_SENT_TEXT = "Sent. If none shows, notifications may be off in your system's settings."

// NEW on the toolbar icon once an update brings a release announced by it
// (news.ts bringsNewBadge), until the popup next opens. A count of removals or
// a warning's ! shows in its place meanwhile.
export const NEW_BADGE = 'new_badge'
export const showNewBadge = () =>
    browser.storage.local.set({ [NEW_BADGE]: true }).then(updateBadgeUnseenCount, () => {})
// The popup calls it as it opens: that's the person seeing what NEW pointed to
export const clearNewBadge = async () => {
    try {
        if (!(await browser.storage.local.get(NEW_BADGE))[NEW_BADGE]) return
        await browser.storage.local.remove(NEW_BADGE)
        updateBadgeUnseenCount()
    } catch {
        /* ignored */
    }
}

// A warning: kept for the popup to explain, and marked on the toolbar icon
export const setWarningBadge = (errorStatus: string) =>
    browser.storage.local.set({ error_status: errorStatus }).then(updateBadgeUnseenCount, () => {})

// The toolbar icon's mark: the count of changes not seen yet, with a ! after
// it while a warning stands, so neither hides the other
const badgeOf = (total: number, warning: boolean, isNew: boolean) => {
    // A ! after three characters still fits
    if (warning) return { text: `${total > 99 ? '99+' : total || ''}!`, color: '#ffcc00' }
    if (total) return { text: String(total), color: 'red' }
    return isNew ? { text: 'NEW', color: '#1c7ed6' } : { text: '', color: 'red' }
}

// And its tooltip, which says what the mark counts or warns of
const badgeTitle = (total: number, warning: boolean) => {
    const unseen = `${total} ${total === 1 ? 'change' : 'changes'} you haven't seen`
    if (warning) return `${PRODUCT_NAME}: ${total ? `${unseen}, and a` : 'a'} warning about checks. Click to read it.`
    return total ? `${PRODUCT_NAME}: ${unseen}` : PRODUCT_NAME
}

// Whether a warning marks the icon. Not one that nobody is signed in to Reddit,
// for someone who never has been here, keeps copies of what they read, which need
// no login, and follows nothing and watches nobody, which do: nothing of theirs
// has stopped. The popup says what a login adds.
const marksIcon = (local: Record<string, any>, sync: Record<string, any>) =>
    !!local.error_status &&
    !(
        local.error_status === 'needs_user' &&
        !local.last_logged_in_user &&
        archiveSettingsOf(local[ARCHIVE_SETTINGS_KEY]).on &&
        !Object.keys(sync.other_subscriptions || {}).length &&
        !watchedOf(local[WATCHED_KEY]).length
    )

// What the popup and History say to someone no account is known for here, in place
// of a warning: nothing of theirs is checked, so nothing has stopped (the user,
// 12-29). It names whatever else needs a login, as the icon's ! stands for those.
export const LOGIN_ADDS_TEXT =
    'Want to know when your own posts and comments are removed, or ones you follow, or ones by people you watch? Log in to Reddit in this browser.'

// The warnings that they get all the same, as they may be logged in: Reddit
// doesn't accept the login, or doesn't answer
export const warnsWithoutAccount = (errorStatus: string | null) =>
    errorStatus === 'logged_in_view_unavailable' || errorStatus === 'checks_failing'

// Every check ends here, so a warning still standing keeps its mark. Ends once
// the icon is told, for a page about to close, whose reads would end with it.
export const updateBadgeUnseenCount = () =>
    new Promise<void>(resolve => {
        if (inContentScript()) {
            browser.runtime.sendMessage({ action: 'update-badge' }).catch(() => {})
            resolve()
            return
        }
        // A failed read counts nothing, and a warning still shows
        getSubscribedUsers_withSeenAndUnseenIDs((users, sync) => {
            const total = Object.values(users).reduce((sum, { unseen }) => sum + unseen.length, 0)
            const keys = ['error_status', NEW_BADGE, 'last_logged_in_user', ARCHIVE_SETTINGS_KEY, WATCHED_KEY]
            chrome.storage.local.get(keys, local => {
                const warning = marksIcon(local || {}, sync)
                const { text, color } = badgeOf(total, warning, !!local?.[NEW_BADGE])
                actionApi().setBadgeBackgroundColor({ color })
                actionApi().setBadgeText({ text })
                actionApi().setTitle({ title: badgeTitle(total, warning) })
                resolve()
            })
        })
    })
