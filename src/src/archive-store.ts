// The personal archive's store: the comments a person read on Reddit's
// threads, kept in this browser's IndexedDB by the background alone. A
// content script's IndexedDB would be reddit.com's, which Reddit's own
// scripts can read. Two stores, written together in one transaction:
// - comments, by fullname, found by their post and by when they were last seen;
// - threads, by post, with each one's comment count and bytes, so pruning by
//   size, the cap and the usage line add up those totals instead of reading
//   every comment, and its title, for the removals page. Sizes are the
//   records' JSON in UTF-8: approximate.
// Version 2 (Step 1 of SUBREDDIT-REMOVALS-PLAN-2026-12.md) finds comments by
// when they were found removed and when they went missing too, for the
// removals page (removals.tsx), and by community and time, for a community's
// comment page (Step 2, archive-listing.ts), whose first pages' stretches a
// third store keeps, for the note's link back.
import {
    compareIds,
    KeptRef,
    LISTED_AFTER_MS,
    ListedComment,
    ListingGap,
    ListingStretch,
    MAX_GAPS,
    PageComment,
    RemovalHow,
    RemovalsCommunity,
    RemovedCopy,
} from './archive-messages'

const DB_NAME = 'personal-archive'
const DB_VERSION = 2
const COMMENTS = 'comments'
const THREADS = 'threads'
const BY_POST = 'post'
const BY_LAST_SEEN = 'lastSeen'
const BY_LAST_VISIT = 'lastVisit'
// Version 2's: a record without the field stays out of its index, so each
// holds only the few it's for
const BY_REMOVED_AT = 'removedAt'
const BY_GONE_AT = 'goneAt'
// The community, lowercased, with when each comment was posted: a listing
// page's stretch in one range
const BY_COMMUNITY_CREATED = 'communityCreated'
// Each community's first-page stretches, by the community lowercased
const STRETCHES = 'stretches'
const DAY_MS = 24 * 60 * 60 * 1000

export interface KeptComment extends Omit<PageComment, 'seen'> {
    // Its subreddit lowercased, for the index by community and time. A record
    // kept before version 2 gets it in the upgrade.
    community: string
    // Read only on a community's comment page, which gives no parent: set by
    // a listing's read, and cleared by its thread's
    listingOnly?: true
    firstSeen: number
    // When it was last read live: the date its copy shows
    readAt: number
    // When it was last read live or shown in place: what its age is counted from
    lastSeen: number
    // When it was found removed: its copy shown in place of a moderator's
    // tombstone or old reddit's "[removed]", or a check found it so
    removedAt?: number
    // How, set with removedAt. A removal found before version 2 has none.
    how?: RemovalHow
    // That the latest removal seen was Reddit's own, by its mark on a page or
    // a check's 'reddit': set with removedAt, cleared when a moderator's
    // removal shows, and with removedAt when it's seen live again
    byReddit?: true
    // When a clicked check of its own page last came back unknown: not asked
    // again for a day. A later live read drops it.
    checkedAt?: number
    // When a page first showed its copy where the thread no longer shows it,
    // before anything said why: counted on the removals page, never listed.
    // A live read, a removal found or a check that finds it live clears it.
    goneAt?: number
    // When a check found it live (K1): its absence isn't shown, counted or
    // read again on its own until it's read live or a removal shows
    liveAt?: number
    // When its author's deletion was found, while a copy under it holds it up:
    // a bare record, its author and words gone (dropCopies)
    deletedAt?: number
    bytes: number
}

interface KeptThread {
    post: string
    subreddit: string
    lastVisit: number
    count: number
    bytes: number
    // As the thread page showed it when its comments were saved. Never one of
    // Reddit's stand-ins (common.ts isTitleStandIn), and once kept never
    // replaced: a post's title doesn't change.
    title?: string
}
type ThreadChange = Pick<KeptThread, 'subreddit' | 'lastVisit' | 'count' | 'bytes' | 'title'>

// A community's first-page stretches (archive-messages.ts ListingStretch): the
// latest and the one before it
interface KeptStretches {
    community: string
    latest: ListingStretch
    before?: ListingStretch
}

const communityOf = (kept: Pick<KeptComment, 'subreddit'> & { community?: string }) =>
    kept.community ?? kept.subreddit.toLowerCase()

const request = <T>(r: IDBRequest<T>): Promise<T> =>
    new Promise((resolve, reject) => {
        r.onsuccess = () => resolve(r.result)
        r.onerror = () => reject(r.error)
    })

let opened: Promise<IDBDatabase> | undefined
const open = (): Promise<IDBDatabase> => {
    if (opened) return opened
    const opening: Promise<IDBDatabase> = new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open(DB_NAME, DB_VERSION)
        // Each version's changes since the one the database has: all of them
        // for a new one, and for 0.0.6.0's, version 1, only what version 2
        // adds: the indexes, which IndexedDB builds from the records already
        // there, each record's community for the one by community, and the
        // stretches. A build of version 1 can't open it again (VersionError).
        r.onupgradeneeded = event => {
            const db = r.result
            if (event.oldVersion < 1) {
                const comments = db.createObjectStore(COMMENTS, { keyPath: 'id' })
                comments.createIndex(BY_POST, 'post')
                comments.createIndex(BY_LAST_SEEN, 'lastSeen')
                db.createObjectStore(THREADS, { keyPath: 'post' }).createIndex(BY_LAST_VISIT, 'lastVisit')
            }
            if (event.oldVersion < 2) {
                const comments = r.transaction!.objectStore(COMMENTS)
                comments.createIndex(BY_REMOVED_AT, 'removedAt')
                comments.createIndex(BY_GONE_AT, 'goneAt')
                comments.createIndex(BY_COMMUNITY_CREATED, ['community', 'created'])
                db.createObjectStore(STRETCHES, { keyPath: 'community' })
                // Records version 1 kept: each its community. Its bytes stay
                // as counted, as sizes are approximate.
                if (event.oldVersion >= 1) {
                    const walking = comments.openCursor()
                    walking.onsuccess = () => {
                        const cursor = walking.result
                        if (!cursor) return
                        const kept = cursor.value as KeptComment
                        if (kept.community === undefined) {
                            cursor.update({ ...kept, community: String(kept.subreddit || '').toLowerCase() })
                        }
                        cursor.continue()
                    }
                }
            }
        }
        r.onsuccess = () => {
            r.result.onversionchange = () => closeArchiveStore()
            // Closed under it, as when the extension's data is cleared or a
            // write fails on disk: the next transaction opens it again
            r.result.onclose = () => {
                if (opened === opening) opened = undefined
            }
            resolve(r.result)
        }
        r.onerror = () => reject(r.error)
    }).catch(e => {
        if (opened === opening) opened = undefined
        throw e
    })
    opened = opening
    return opening
}

// A connection closing under it before its close event says so: once more,
// with a new one
const STORES = [COMMENTS, THREADS, STRETCHES]
const transaction = async (mode: IDBTransactionMode) => {
    try {
        return (await open()).transaction(STORES, mode)
    } catch (e) {
        if ((e as Error)?.name !== 'InvalidStateError') throw e
        closeArchiveStore()
        return (await open()).transaction(STORES, mode)
    }
}

export const closeArchiveStore = () => {
    const was = opened
    opened = undefined
    was?.then(db => db.close()).catch(() => {})
}

// One transaction over every store. It ends when run's last request does, so
// run awaits only this store's requests.
const inTransaction = async <T>(
    mode: IDBTransactionMode,
    run: (comments: IDBObjectStore, threads: IDBObjectStore, stretches: IDBObjectStore) => Promise<T>,
): Promise<T> => {
    const tx = await transaction(mode)
    const done = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error || new Error('aborted'))
    })
    let result: T
    try {
        result = await run(tx.objectStore(COMMENTS), tx.objectStore(THREADS), tx.objectStore(STRETCHES))
    } catch (e) {
        try {
            tx.abort()
        } catch {
            /* already over */
        }
        await done.catch(() => {})
        // A write that failed (a full disk, say) ended it: that's the cause,
        // not the AbortError a later request got. An abort of ours has none.
        throw tx.error || e
    }
    await done
    return result
}

// Each record a cursor walks, until visit returns false
const walk = (r: IDBRequest<IDBCursorWithValue | null>, visit: (cursor: IDBCursorWithValue) => boolean | void) =>
    new Promise<void>((resolve, reject) => {
        r.onsuccess = () => {
            const cursor = r.result
            if (!cursor || visit(cursor) === false) resolve()
            else cursor.continue()
        }
        r.onerror = () => reject(r.error)
    })

const encoder = new TextEncoder()
const sizeOf = (record: object) => encoder.encode(JSON.stringify(record)).length

const addChange = (changes: Map<string, ThreadChange>, post: string, change: Partial<ThreadChange>) => {
    const was = changes.get(post) || { subreddit: '', lastVisit: 0, count: 0, bytes: 0 }
    const title = was.title || change.title
    changes.set(post, {
        subreddit: change.subreddit || was.subreddit,
        lastVisit: Math.max(was.lastVisit, change.lastVisit || 0),
        count: was.count + (change.count || 0),
        bytes: was.bytes + (change.bytes || 0),
        ...(title && { title }),
    })
}

const applyChanges = async (threads: IDBObjectStore, changes: Map<string, ThreadChange>) => {
    for (const [post, change] of changes) {
        const was: KeptThread | undefined = await request(threads.get(post))
        const count = (was?.count || 0) + change.count
        if (count <= 0) {
            threads.delete(post)
            continue
        }
        const title = was?.title || change.title
        threads.put({
            post,
            subreddit: change.subreddit || was?.subreddit || '',
            lastVisit: Math.max(was?.lastVisit || 0, change.lastVisit),
            count,
            bytes: Math.max(0, (was?.bytes || 0) + change.bytes),
            ...(title && { title }),
        })
    }
}

// What a thread page showed, or a community's comment page listed
// (fromListing), which gives no parent: its copies stay marked read only
// there until their thread's page reads them. A later read overwrites the
// words and keeps when it was first seen. A record never moves to another
// post, since a comment's post never changes, and a parent once known stays.
// A read later than a removal, a check's live answer or the copy's showing
// where the thread no longer showed it clears each, as it does a check's
// unknown answer. With the titles of the threads the page showed, each kept
// on its thread's record if it has none. Returns how many it kept.
export const keepComments = (
    comments: PageComment[],
    titles = new Map<string, string>(),
    fromListing = false,
): Promise<number> =>
    inTransaction('readwrite', async (store, threads) => {
        const changes = new Map<string, ThreadChange>()
        let kept = 0
        for (const { seen, ...comment } of comments) {
            const was: KeptComment | undefined = await request(store.get(comment.id))
            if (was && was.post !== comment.post) continue
            // A bare record's comment read live after its deletion was found is
            // back, as one dropped would be kept anew; a read from before that
            // doesn't bring its words back
            const bare = !!was?.deletedAt
            if (bare && seen <= was.deletedAt!) continue
            // Its author's own edits too, made before deleting the account, whose
            // later read names the author "[deleted]" (the user, 11-30)
            const words = !was || bare || seen >= was.readAt ? comment : was
            // A score once shown stays, should a later read find it hidden
            const score = words.score ?? was?.score ?? comment.score
            const record: KeptComment = {
                id: comment.id,
                post: comment.post,
                parent: was?.parent || comment.parent,
                subreddit: words.subreddit,
                community: words.subreddit.toLowerCase(),
                ...(fromListing && (!was || bare || was.listingOnly) && { listingOnly: true as const }),
                author: words.author,
                created: words.created || was?.created || comment.created,
                ...(score !== undefined && { score }),
                html: words.html,
                firstSeen: Math.min(was?.firstSeen ?? seen, seen),
                readAt: Math.max(was?.readAt ?? 0, seen),
                lastSeen: Math.max(was?.lastSeen ?? 0, seen),
                // Read live again after its copy showed, so it's back
                ...(was?.removedAt &&
                    was.removedAt > seen && {
                        removedAt: was.removedAt,
                        ...(was.how && { how: was.how }),
                        ...(was.byReddit && { byReddit: true as const }),
                    }),
                ...(was?.goneAt && was.goneAt > seen && { goneAt: was.goneAt }),
                ...(was?.liveAt && was.liveAt > seen && { liveAt: was.liveAt }),
                bytes: 0,
            }
            record.bytes = sizeOf(record)
            store.put(record)
            addChange(changes, comment.post, {
                subreddit: comment.subreddit,
                lastVisit: seen,
                count: was && !bare ? 0 : 1,
                bytes: record.bytes - (was?.bytes || 0),
            })
            kept++
        }
        for (const [post, title] of titles) {
            if (changes.has(post)) {
                addChange(changes, post, { title })
                continue
            }
            const thread: KeptThread | undefined = await request(threads.get(post))
            if (thread && !thread.title) threads.put({ ...thread, title })
        }
        await applyChanges(threads, changes)
        return kept
    })

// The copies kept under this post of the comments asked about, each now
// shown: a removal found (how), in place of a moderator's tombstone, old
// reddit's "[removed]" or Reddit's mark, or once a check found it removed; or,
// with no how, where a thread no longer shows it, before anything says why, a
// bare record there as its tombstone. A removal found clears what a check
// found live and its going missing; one shown missing is counted so until
// then, unless a check found it live, whose absence isn't shown. byReddit
// follows the removal each id's read showed: true sets it, as Reddit's mark
// does, and false clears it, as a moderator's does; an id it doesn't name
// keeps what it had.
export const showCopies = (
    post: string,
    ids: string[],
    now: number,
    how?: RemovalHow,
    byReddit = new Map<string, boolean>(),
): Promise<KeptComment[]> =>
    inTransaction('readwrite', (store, threads) =>
        showWhere(store, threads, kept => kept.post === post, ids, now, how, byReddit),
    )

// The same for a community's comment page, whose copies are of any of its
// threads, with the titles kept for them: never a bare record, which it has
// no tombstone to draw for
export const showListedCopies = (
    community: string,
    ids: string[],
    now: number,
    how?: RemovalHow,
    byReddit = new Map<string, boolean>(),
): Promise<{ shown: KeptComment[]; titles: Map<string, string> }> =>
    inTransaction('readwrite', async (store, threads) => {
        const wanted = community.toLowerCase()
        const shown = await showWhere(
            store,
            threads,
            kept => communityOf(kept) === wanted && !kept.deletedAt,
            ids,
            now,
            how,
            byReddit,
        )
        return { shown, titles: await titlesOf(threads, shown) }
    })

const titlesOf = async (threads: IDBObjectStore, kept: { post: string }[]) => {
    const titles = new Map<string, string>()
    for (const post of new Set(kept.map(k => k.post))) {
        const thread: KeptThread | undefined = await request(threads.get(post))
        if (thread?.title) titles.set(post, thread.title)
    }
    return titles
}

const showWhere = async (
    store: IDBObjectStore,
    threads: IDBObjectStore,
    inScope: (kept: KeptComment) => boolean,
    ids: string[],
    now: number,
    how?: RemovalHow,
    byReddit = new Map<string, boolean>(),
): Promise<KeptComment[]> => {
    const shown: KeptComment[] = []
    for (const id of ids) {
        const kept: KeptComment | undefined = await request(store.get(id))
        if (!kept || !inScope(kept)) continue
        // Nothing to fill a moderator's tombstone with
        if (how && kept.deletedAt) continue
        if (!how && kept.liveAt && !kept.removedAt) continue
        kept.lastSeen = Math.max(kept.lastSeen, now)
        if (how) {
            if (!kept.removedAt) Object.assign(kept, { removedAt: now, how })
            if (byReddit.get(id) === true) kept.byReddit = true
            else if (byReddit.get(id) === false) delete kept.byReddit
            delete kept.goneAt
            delete kept.liveAt
        } else if (!kept.removedAt && !kept.deletedAt) kept.goneAt ??= now
        store.put(kept)
        shown.push(kept)
    }
    const changes = new Map<string, ThreadChange>()
    for (const kept of shown) addChange(changes, kept.post, { lastVisit: now })
    await applyChanges(threads, changes)
    return shown
}

// Drops the copies kept under this post of the comments asked about, their
// authors having deleted them. One that a copy kept under the post answers,
// or answers through others dropped, leaves a bare record: where it was (its
// parent, time and score, for its place) and nothing of what it said or who
// said it, so its page draws a tombstone there with those copies under it, as
// Reddit leaves one (the user, 12-03). It leaves the count as a copy dropped
// does. A bare record dropped again, as Reddit's own tombstone shows at each
// visit, stays as it is. A copy known removed stays too: a removal its author
// deletes afterwards is still a moderator's removal (the user, 12-02), which
// new reddit draws "Comment deleted by user" and old reddit "[removed]"
// (t1_n67nggh). Returns the ids of the copies it dropped.
export const dropCopies = (post: string, ids: string[], now = Date.now()): Promise<string[]> =>
    inTransaction('readwrite', async (store, threads) => {
        const fresh: KeptComment[] = []
        for (const id of new Set(ids)) {
            const kept: KeptComment | undefined = await request(store.get(id))
            if (kept?.post === post && !kept.deletedAt && !kept.removedAt) fresh.push(kept)
        }
        // Most drops are of comments dropped before: the thread is read only
        // for one dropped now
        if (!fresh.length) return []
        const dropping = new Set(fresh.map(kept => kept.id))
        const children = new Map<string, KeptComment[]>()
        for (const kept of (await request(store.index(BY_POST).getAll(post))) as KeptComment[]) {
            const siblings = children.get(kept.parent)
            if (siblings) siblings.push(kept)
            else children.set(kept.parent, [kept])
        }
        const holdsUp = (id: string, seen = new Set<string>()): boolean =>
            (children.get(id) || []).some(child => {
                if (seen.has(child.id)) return false
                seen.add(child.id)
                return (!child.deletedAt && !dropping.has(child.id)) || holdsUp(child.id, seen)
            })
        const changes = new Map<string, ThreadChange>()
        for (const kept of fresh) {
            const id = kept.id
            if (!holdsUp(id)) {
                store.delete(id)
                addChange(changes, post, { count: -1, bytes: -kept.bytes })
                continue
            }
            const bare: KeptComment = {
                id,
                post,
                parent: kept.parent,
                subreddit: kept.subreddit,
                community: communityOf(kept),
                author: '',
                created: kept.created,
                ...(kept.score !== undefined && { score: kept.score }),
                html: '',
                firstSeen: kept.firstSeen,
                readAt: kept.readAt,
                // Seen now, where its page showed it, so it outlives the copies under it
                lastSeen: Math.max(kept.lastSeen, now),
                deletedAt: now,
                bytes: 0,
            }
            bare.bytes = sizeOf(bare)
            store.put(bare)
            addChange(changes, post, { count: -1, bytes: bare.bytes - kept.bytes })
        }
        await applyChanges(threads, changes)
        return [...dropping]
    })

// The comments kept under a post, for its page to find the ones it no longer
// shows: their ids and parents, when a check last read them, when they were
// found removed or live, and which are bare records of comments their authors
// deleted
export const keptOfPost = (post: string): Promise<KeptRef[]> =>
    inTransaction('readonly', async store =>
        ((await request(store.index(BY_POST).getAll(post))) as KeptComment[]).map(
            ({ id, parent, checkedAt, removedAt, byReddit, liveAt, deletedAt }) => ({
                id,
                parent,
                ...(checkedAt && { checkedAt }),
                ...(removedAt && { removedAt }),
                ...(removedAt && byReddit && { byReddit }),
                ...(liveAt && { liveAt }),
                ...(deletedAt && { deleted: true as const }),
            }),
        ),
    )

// The records of these comments kept under this post, for a check to build
// each one's own page from. Never a bare record: its deletion is known.
export const keptUnder = (post: string, ids: string[]): Promise<KeptComment[]> =>
    inTransaction('readonly', async store => {
        const found: KeptComment[] = []
        for (const id of ids) {
            const kept: KeptComment | undefined = await request(store.get(id))
            if (kept?.post === post && !kept.deletedAt) found.push(kept)
        }
        return found
    })

// The records of these comments kept from a community, named in any case, of
// any of its threads, for a check on its comment page. Never a bare record.
export const keptInCommunity = (community: string, ids: string[]): Promise<KeptComment[]> =>
    inTransaction('readonly', async store => {
        const wanted = community.toLowerCase()
        const found: KeptComment[] = []
        for (const id of ids) {
            const kept: KeptComment | undefined = await request(store.get(id))
            if (kept && communityOf(kept) === wanted && !kept.deletedAt) found.push(kept)
        }
        return found
    })

// A community's comment page the judge took (archive-listing.ts): the kept
// comments of the community it doesn't list that were posted strictly inside
// its stretch, after its oldest comment's second and before its newest's
// (one in the same second as either end may sit on the next page), at least
// LISTED_AFTER_MS before it was rendered, and last read live before then.
// Never a bare record, nor one a check found live, until it's read live or a
// removal shows. Newest first, at most MAX_GAPS. A first page also keeps its
// stretch, in the same transaction, and answers with the stretch before it
// as that write leaves it, for its note's link back: a page whose stretch
// reaches down into the latest (its oldest no newer than the latest's
// newest) widens the latest, and the one before stays; any other makes the
// latest the one before, and itself the latest. So a page never links to
// its own stretch. listed: the page's comments, newest first.
export const listingGaps = (
    community: string,
    listed: ListedComment[],
    renderedAt: number,
    first: boolean,
    now: number,
): Promise<{ gaps: ListingGap[]; link?: ListingStretch }> =>
    inTransaction(first ? 'readwrite' : 'readonly', async (store, _threads, stretches) => {
        const wanted = community.toLowerCase()
        const newest = listed[0]
        const oldest = listed[listed.length - 1]
        const after = Math.floor(oldest.created / 1000) * 1000 + 1000
        const before = Math.floor(newest.created / 1000) * 1000
        const onPage = new Set(listed.map(c => c.id))
        const gaps: ListingGap[] = []
        if (after < before) {
            const range = IDBKeyRange.bound([wanted, after], [wanted, before], false, true)
            const found = (await request(store.index(BY_COMMUNITY_CREATED).getAll(range))) as KeptComment[]
            for (const kept of found.reverse()) {
                if (gaps.length >= MAX_GAPS) break
                if (kept.deletedAt || onPage.has(kept.id) || (kept.liveAt && !kept.removedAt)) continue
                if (kept.created > renderedAt - LISTED_AFTER_MS || kept.readAt >= renderedAt) continue
                gaps.push({
                    id: kept.id,
                    post: kept.post,
                    created: kept.created,
                    ...(kept.checkedAt && { checkedAt: kept.checkedAt }),
                    ...(kept.removedAt && { removedAt: kept.removedAt }),
                    ...(kept.removedAt && kept.byReddit && { byReddit: true as const }),
                })
            }
        }
        if (!first) return { gaps }
        const page: ListingStretch = { oldest: oldest.id, newest: newest.id, readAt: now }
        const was: KeptStretches | undefined = await request(stretches.get(wanted))
        const widens = !!was && compareIds(page.oldest, was.latest.newest) <= 0
        const latest = widens
            ? {
                  oldest: compareIds(page.oldest, was!.latest.oldest) < 0 ? page.oldest : was!.latest.oldest,
                  newest: compareIds(page.newest, was!.latest.newest) > 0 ? page.newest : was!.latest.newest,
                  readAt: now,
              }
            : page
        const link = widens ? was!.before : was?.latest
        stretches.put({ community: wanted, latest, ...(link && { before: link }) })
        return { gaps, ...(link && { link }) }
    })

// Checks that came back unknown or found a removal: these comments aren't read
// again on their own for a day, or ever once removed (dueForCheck)
export const markChecked = (post: string, ids: string[], now: number): Promise<void> =>
    inTransaction('readwrite', async store => {
        for (const id of ids) {
            const kept: KeptComment | undefined = await request(store.get(id))
            if (kept?.post === post && !kept.deletedAt) store.put({ ...kept, checkedAt: now })
        }
    })

// Checks that found these comments live (K1): their absence isn't shown,
// counted or read again on its own until they're read live or a removal
// shows. What an earlier check found goes, and so does a removal found
// before, as a live read clears one: the comment shows again, as when a
// moderator approves it after removing it.
export const markLive = (post: string, ids: string[], now: number): Promise<void> =>
    inTransaction('readwrite', async store => {
        for (const id of ids) {
            const kept: KeptComment | undefined = await request(store.get(id))
            if (kept?.post !== post || kept.deletedAt) continue
            const {
                checkedAt: _checked,
                goneAt: _gone,
                removedAt: _removed,
                how: _how,
                byReddit: _byReddit,
                ...live
            } = kept
            store.put({ ...live, liveAt: now })
        }
    })

export const archiveUsage = (): Promise<{ comments: number; bytes: number }> =>
    inTransaction('readonly', async (_store, threads) =>
        ((await request(threads.getAll())) as KeptThread[]).reduce(
            (usage, thread) => ({ comments: usage.comments + thread.count, bytes: usage.bytes + thread.bytes }),
            { comments: 0, bytes: 0 },
        ),
    )

// How many were read or shown since then, for the daily line
export const seenSince = (since: number): Promise<number> =>
    inTransaction('readonly', (store: IDBObjectStore) =>
        request(store.index(BY_LAST_SEEN).count(IDBKeyRange.lowerBound(since))),
    )

// The removals page's read: each community with a kept comment found removed
// or missing, the newest removal's first, with how many of each; and one
// community's removals, named in any case, or all of them, newest found
// first, a page at a time, with their threads' titles. A community shows by
// the name its newest record gives it. A bare record is no removal.
export const keptRemovals = (
    community: string,
    offset: number,
    limit: number,
): Promise<{ communities: RemovalsCommunity[]; copies: RemovedCopy[]; total: number }> =>
    inTransaction('readonly', async (store, threads) => {
        // Found removed, newest first, and missing but not known why: each
        // index holds only those
        const removals = ((await request(store.index(BY_REMOVED_AT).getAll())) as KeptComment[])
            .filter(kept => !kept.deletedAt)
            .reverse()
        const missing = ((await request(store.index(BY_GONE_AT).getAll())) as KeptComment[])
            .filter(kept => !kept.removedAt && !kept.deletedAt && !kept.liveAt)
            .reverse()
        type Counted = RemovalsCommunity & { newest: number; lastGone: number }
        const counts = new Map<string, Counted>()
        const countOf = (name: string) => {
            const key = name.toLowerCase()
            let counted = counts.get(key)
            if (!counted) counts.set(key, (counted = { name, removed: 0, unconfirmed: 0, newest: 0, lastGone: 0 }))
            return counted
        }
        for (const kept of removals) {
            const counted = countOf(kept.subreddit)
            counted.removed++
            counted.newest = Math.max(counted.newest, kept.removedAt!)
        }
        for (const kept of missing) {
            const counted = countOf(kept.subreddit)
            counted.unconfirmed++
            counted.lastGone = Math.max(counted.lastGone, kept.goneAt!)
        }
        const communities = [...counts.values()]
            .sort((a, b) => b.newest - a.newest || b.lastGone - a.lastGone || a.name.localeCompare(b.name))
            .map(({ name, removed, unconfirmed }) => ({ name, removed, unconfirmed }))
        const wanted = community.toLowerCase()
        const matching = wanted ? removals.filter(kept => kept.subreddit.toLowerCase() === wanted) : removals
        const page = matching.slice(offset, offset + limit)
        const titles = new Map<string, string>()
        for (const post of new Set(page.map(kept => kept.post))) {
            const thread: KeptThread | undefined = await request(threads.get(post))
            if (thread?.title) titles.set(post, thread.title)
        }
        const copies = page.map(
            ({ id, post, subreddit, author, created, score, html, readAt, removedAt, how, byReddit }) => ({
                id,
                post,
                subreddit,
                author,
                ...(created && { created }),
                ...(score !== undefined && { score }),
                html,
                readAt,
                removedAt: removedAt!,
                ...(how && { how }),
                ...(byReddit && { byReddit }),
                ...(titles.has(post) && { title: titles.get(post) }),
            }),
        )
        return { communities, copies, total: matching.length }
    })

// Forgets copies outright, at their person's ask on the removals page: no bare
// record stays, unlike an author's deletion (dropCopies), so no page draws a
// moderator's removal as "Deleted by its author". By id, or every comment kept
// from a community, named in any case, removed or not: its threads' comments,
// and any other the removals page lists under that name. Returns the ids
// forgotten.
export const forgetCopies = ({ ids, community }: { ids?: string[]; community?: string }): Promise<string[]> =>
    inTransaction('readwrite', async (store, threads, stretches) => {
        const forgotten = new Set<string>()
        const changes = new Map<string, ThreadChange>()
        const forget = (kept: KeptComment) => {
            if (forgotten.has(kept.id)) return
            forgotten.add(kept.id)
            store.delete(kept.id)
            // A bare record was never counted
            addChange(changes, kept.post, { count: kept.deletedAt ? 0 : -1, bytes: -kept.bytes })
        }
        for (const id of new Set(ids || [])) {
            const kept: KeptComment | undefined = await request(store.get(id))
            if (kept) forget(kept)
        }
        const wanted = community?.toLowerCase()
        if (wanted) {
            for (const thread of (await request(threads.getAll())) as KeptThread[]) {
                if (thread.subreddit.toLowerCase() !== wanted) continue
                for (const id of (await request(store.index(BY_POST).getAllKeys(thread.post))) as string[]) {
                    forgotten.add(id)
                    store.delete(id)
                }
                threads.delete(thread.post)
            }
            for (const index of [BY_REMOVED_AT, BY_GONE_AT]) {
                for (const kept of (await request(store.index(index).getAll())) as KeptComment[]) {
                    if (kept.subreddit.toLowerCase() === wanted) forget(kept)
                }
            }
            // Its comment page's stretches go with its copies
            stretches.delete(wanted)
        }
        await applyChanges(threads, changes)
        return [...forgotten]
    })

export const clearArchive = (): Promise<void> =>
    inTransaction('readwrite', async (store, threads, stretches) => {
        store.clear()
        threads.clear()
        stretches.clear()
    })

// Comments not seen for days go, then whole threads, the longest unvisited
// first, until the rest fit in capBytes. A community's comment-page stretches
// read longer ago than the days go too.
export const pruneArchive = (days: number, capBytes: number, now: number) =>
    inTransaction('readwrite', async (store, threads, stretches) => {
        const since = now - days * DAY_MS
        await walk(stretches.openCursor(), cursor => {
            const kept = cursor.value as KeptStretches
            if (kept.latest.readAt < since) cursor.delete()
            else if (kept.before && kept.before.readAt < since)
                cursor.update({ community: kept.community, latest: kept.latest })
        })
        const changes = new Map<string, ThreadChange>()
        let byAge = 0
        await walk(store.index(BY_LAST_SEEN).openCursor(IDBKeyRange.upperBound(now - days * DAY_MS, true)), cursor => {
            const kept = cursor.value as KeptComment
            cursor.delete()
            // A bare record was never counted
            addChange(changes, kept.post, { count: kept.deletedAt ? 0 : -1, bytes: -kept.bytes })
            if (!kept.deletedAt) byAge++
        })
        await applyChanges(threads, changes)
        let bytes = ((await request(threads.getAll())) as KeptThread[]).reduce((sum, t) => sum + t.bytes, 0)
        const over: KeptThread[] = []
        if (bytes > capBytes) {
            await walk(threads.index(BY_LAST_VISIT).openCursor(), cursor => {
                const thread = cursor.value as KeptThread
                over.push(thread)
                bytes -= thread.bytes
                return bytes > capBytes
            })
        }
        let bySize = 0
        for (const thread of over) {
            for (const id of await request(store.index(BY_POST).getAllKeys(thread.post))) store.delete(id)
            threads.delete(thread.post)
            bySize += thread.count
        }
        return { byAge, bySize }
    })
