// The personal archive's store: the comments a person read on Reddit's
// threads, kept in this browser's IndexedDB by the background alone. A
// content script's IndexedDB would be reddit.com's, which Reddit's own
// scripts can read. Two stores, written together in one transaction:
// - comments, by fullname, found by their post and by when they were last seen;
// - threads, by post, with each one's comment count and bytes, so pruning by
//   size, the cap and the usage line add up those totals instead of reading
//   every comment. Sizes are the records' JSON in UTF-8: approximate.
import { KeptRef, PageComment } from './archive-messages'

const DB_NAME = 'personal-archive'
const COMMENTS = 'comments'
const THREADS = 'threads'
const BY_POST = 'post'
const BY_LAST_SEEN = 'lastSeen'
const BY_LAST_VISIT = 'lastVisit'
const DAY_MS = 24 * 60 * 60 * 1000

export interface KeptComment extends Omit<PageComment, 'seen'> {
    firstSeen: number
    // When it was last read live: the date its copy shows
    readAt: number
    // When it was last read live or shown in place: what its age is counted from
    lastSeen: number
    // When its copy first showed in place of a moderator's tombstone
    removedAt?: number
    // When a clicked check of its own page last came back unknown: not asked
    // again for a day. A later live read drops it.
    checkedAt?: number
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
}
type ThreadChange = Pick<KeptThread, 'subreddit' | 'lastVisit' | 'count' | 'bytes'>

const request = <T>(r: IDBRequest<T>): Promise<T> =>
    new Promise((resolve, reject) => {
        r.onsuccess = () => resolve(r.result)
        r.onerror = () => reject(r.error)
    })

let opened: Promise<IDBDatabase> | undefined
const open = (): Promise<IDBDatabase> => {
    if (opened) return opened
    const opening: Promise<IDBDatabase> = new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open(DB_NAME, 1)
        r.onupgradeneeded = () => {
            const comments = r.result.createObjectStore(COMMENTS, { keyPath: 'id' })
            comments.createIndex(BY_POST, 'post')
            comments.createIndex(BY_LAST_SEEN, 'lastSeen')
            r.result.createObjectStore(THREADS, { keyPath: 'post' }).createIndex(BY_LAST_VISIT, 'lastVisit')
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
const transaction = async (mode: IDBTransactionMode) => {
    try {
        return (await open()).transaction([COMMENTS, THREADS], mode)
    } catch (e) {
        if ((e as Error)?.name !== 'InvalidStateError') throw e
        closeArchiveStore()
        return (await open()).transaction([COMMENTS, THREADS], mode)
    }
}

export const closeArchiveStore = () => {
    const was = opened
    opened = undefined
    was?.then(db => db.close()).catch(() => {})
}

// One transaction over both stores. It ends when run's last request does, so
// run awaits only this store's requests.
const inTransaction = async <T>(
    mode: IDBTransactionMode,
    run: (comments: IDBObjectStore, threads: IDBObjectStore) => Promise<T>,
): Promise<T> => {
    const tx = await transaction(mode)
    const done = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error || new Error('aborted'))
    })
    let result: T
    try {
        result = await run(tx.objectStore(COMMENTS), tx.objectStore(THREADS))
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
    changes.set(post, {
        subreddit: change.subreddit || was.subreddit,
        lastVisit: Math.max(was.lastVisit, change.lastVisit || 0),
        count: was.count + (change.count || 0),
        bytes: was.bytes + (change.bytes || 0),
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
        threads.put({
            post,
            subreddit: change.subreddit || was?.subreddit || '',
            lastVisit: Math.max(was?.lastVisit || 0, change.lastVisit),
            count,
            bytes: Math.max(0, (was?.bytes || 0) + change.bytes),
        })
    }
}

// What a thread page showed. A later read overwrites the words and keeps when
// it was first seen. A record never moves to another post, since a comment's
// post never changes, and a parent once known stays. Returns how many it kept.
export const keepComments = (comments: PageComment[]): Promise<number> =>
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
                author: words.author,
                created: words.created || was?.created || comment.created,
                ...(score !== undefined && { score }),
                html: words.html,
                firstSeen: Math.min(was?.firstSeen ?? seen, seen),
                readAt: Math.max(was?.readAt ?? 0, seen),
                lastSeen: Math.max(was?.lastSeen ?? 0, seen),
                // Read live again after its copy showed, so it's back
                ...(was?.removedAt && was.removedAt > seen && { removedAt: was.removedAt }),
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
        await applyChanges(threads, changes)
        return kept
    })

// The copies kept under this post of the comments asked about, each now
// shown: in place of a moderator's tombstone, or once a check found it
// removed (removal), or where a thread no longer shows it, before any check,
// a bare record there as its tombstone
export const showCopies = (post: string, ids: string[], now: number, removal = true): Promise<KeptComment[]> =>
    inTransaction('readwrite', async (store, threads) => {
        const shown: KeptComment[] = []
        for (const id of ids) {
            const kept: KeptComment | undefined = await request(store.get(id))
            if (kept?.post !== post) continue
            // Nothing to fill a moderator's tombstone with
            if (removal && kept.deletedAt) continue
            kept.lastSeen = Math.max(kept.lastSeen, now)
            if (removal) kept.removedAt ??= now
            store.put(kept)
            shown.push(kept)
        }
        if (shown.length)
            await applyChanges(threads, new Map([[post, { subreddit: '', lastVisit: now, count: 0, bytes: 0 }]]))
        return shown
    })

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
// found removed, and which are bare records of comments their authors deleted
export const keptOfPost = (post: string): Promise<KeptRef[]> =>
    inTransaction('readonly', async store =>
        ((await request(store.index(BY_POST).getAll(post))) as KeptComment[]).map(
            ({ id, parent, checkedAt, removedAt, deletedAt }) => ({
                id,
                parent,
                ...(checkedAt && { checkedAt }),
                ...(removedAt && { removedAt }),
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

// Checks that came back unknown or found a removal: these comments aren't read
// again on their own for a day, or ever once removed (dueForCheck)
export const markChecked = (post: string, ids: string[], now: number): Promise<void> =>
    inTransaction('readwrite', async store => {
        for (const id of ids) {
            const kept: KeptComment | undefined = await request(store.get(id))
            if (kept?.post === post && !kept.deletedAt) store.put({ ...kept, checkedAt: now })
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

export const clearArchive = (): Promise<void> =>
    inTransaction('readwrite', async (store, threads) => {
        store.clear()
        threads.clear()
    })

// Comments not seen for days go, then whole threads, the longest unvisited
// first, until the rest fit in capBytes
export const pruneArchive = (days: number, capBytes: number, now: number) =>
    inTransaction('readwrite', async (store, threads) => {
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
