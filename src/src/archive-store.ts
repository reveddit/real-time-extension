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
// third store keeps, for the note's link back. Step 3's posts have a store of
// their own, apart from threads, whose lastVisit a post glimpsed on a list
// mustn't move, with a running count and size in a fifth (totals), so the cap
// and the usage line read no post records. Step 4 finds comments and posts by
// their author too, lowercased, and time: a person's profile page in one
// range.
import {
    CheckVerdict,
    CommentSource,
    compareIds,
    dueForCheck,
    heldApart,
    KeptRef,
    LISTED_AFTER_MS,
    ListedComment,
    ListingGap,
    ListingStretch,
    MAX_GAPS,
    ofPausedWatch,
    PageComment,
    PagePost,
    pastPostEditRule,
    PostSource,
    PostsGap,
    ProfileGap,
    ProfileKind,
    ProfileOnly,
    RedditPostMark,
    RemovalHow,
    RemovalsCommunity,
    RemovedCopy,
    KeptThreadShown,
} from './archive-messages'
import { DELETED_AUTHOR, isTitleStandIn } from './common'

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
// The author, lowercased, with when each was posted: a person's profile page's
// stretch in one range (Step 4)
const BY_AUTHOR_CREATED = 'authorCreated'
// Each community's first-page stretches, by the community lowercased
const STRETCHES = 'stretches'
// Step 3's posts, by id, found as comments are: by when they were found
// removed or missing, by community and time, and by when they were last seen.
// Their running count and size sit in totals, under POST_TOTALS.
const POSTS = 'posts'
const TOTALS = 'totals'
const POST_TOTALS = 'posts'
const DAY_MS = 24 * 60 * 60 * 1000

export interface KeptComment extends Omit<PageComment, 'seen'> {
    // Its subreddit lowercased, for the index by community and time. A record
    // kept before version 2 gets it in the upgrade.
    community: string
    // Its author lowercased, for the index by author and time (Step 4): kept
    // from the first read that named a real author, so an account deleted
    // since, which a later read names "[deleted]", is still found as theirs
    // (held low 178). A bare record has none. A record kept before version 2
    // gets it in the upgrade.
    authorKey?: string
    // Read only on a community's comment page, which gives no parent: set by
    // a listing's read, and cleared by its thread's
    listingOnly?: true
    // Read only on its author's profile page, which gives no parent either:
    // set by a profile page's read, and cleared by its thread's, as
    // listingOnly. Of the two, the latest such read's.
    profileOnly?: ProfileOnly
    // Kept while its author was watched (Step 4's "The author's deletion
    // wins"): set when it's kept from any page or read while they're watched,
    // and on every copy of theirs when a watch starts, and never cleared, so
    // it stays after the watch stops
    watched?: true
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
    // When pruning found this known removal where 0.0.6.1 let a copy go, past
    // its days or with its thread for space: the copy stays, with no time
    // limit since 0.0.6.2, but its weekly reads end for good (archive-watch.ts
    // rereadWeekly), as they did with the copy. Set once, kept through any
    // later showing or longer days, and cleared with removedAt when it's seen
    // live again, an ordinary copy then.
    lapsedAt?: number
    // When a clicked check of its own page last came back unknown: not asked
    // again for a day. A later live read drops it.
    checkedAt?: number
    // When a page first showed its copy where the thread no longer shows it,
    // before anything said why: listed grey on the removals page (isListedGone).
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

// A post as kept (Step 3): its title, never one of Reddit's stand-ins, and
// once kept never replaced, as authors can't edit titles; its text as last
// read, '' where it has none or no read showed it; its link only off Reddit.
// readAt is when its text was last read: a read that lists a post without its
// text moves firstSeen and lastSeen alone, and is a live read all the same
// for the removal fields. The removal fields are the comments'.
export interface KeptPost extends Omit<PagePost, 'seen' | 'html'> {
    community: string
    // Its author lowercased, as a comment's
    authorKey: string
    html: string
    // Read only on pages of posts, never on its thread page
    listingOnly?: true
    // Read only on its author's profile page, never on its thread page or a
    // page of posts, as a comment's
    profileOnly?: ProfileOnly
    // Kept while its author was watched, as a comment's
    watched?: true
    // Kept only from a community's hot, top or rising, never its thread page
    // or its new posts: the size pass drops these first
    glimpsed?: true
    // No read so far showed its text: readAt is when it was first seen
    // (Review 39, finding 167), and any read of its text is taken
    textUnread?: true
    firstSeen: number
    readAt: number
    lastSeen: number
    removedAt?: number
    how?: RemovalHow
    byReddit?: true
    // As a comment's: past its days, or passed by the cap where 0.0.6.1's
    // dropped it
    lapsedAt?: number
    checkedAt?: number
    goneAt?: number
    liveAt?: number
    bytes: number
}
interface Totals {
    count: number
    bytes: number
}

// A community's first-page stretches (archive-messages.ts ListingStretch): the
// latest and the one before it
interface KeptStretches {
    community: string
    latest: ListingStretch
    before?: ListingStretch
}

// Who is watched now, by their names lowercased, and which of them are paused,
// whose posts and comments no page or read keeps anew until the pause ends,
// while a page that shows one kept from before it renews its copy as anyone's
// (Step 4's "When Reddit stops showing them"). Those paused where Reddit's
// answer didn't say it was them (copiesStay, archive-watch.ts pause) have what
// pages show of theirs kept as anyone's, marked as any watched person's (the
// user, 12-17: "keep them"), though no read of the watch keeps anew while
// they're paused, nor their profile page (archive-background.ts profileKept).
export interface WatchMarks {
    watched: ReadonlySet<string>
    paused: ReadonlySet<string>
    copiesStay: ReadonlySet<string>
}
const NO_MARKS: WatchMarks = { watched: new Set(), paused: new Set(), copiesStay: new Set() }
// One that keeping takes nothing new of: paused, but for a page's where their
// copies stay
const keepsNoneOf = (marks: WatchMarks, authorKey: string, from: CommentSource | PostSource) =>
    marks.paused.has(authorKey) && (from === 'watch' || !marks.copiesStay.has(authorKey))

const communityOf = (kept: Pick<KeptComment, 'subreddit'> & { community?: string }) =>
    kept.community ?? kept.subreddit.toLowerCase()
// An author's key: their name lowercased, or, for an account deleted since,
// the key an earlier read gave
const authorKeyOf = (author: string, was?: { authorKey?: string }) =>
    author && author !== DELETED_AUTHOR ? author.toLowerCase() : (was?.authorKey ?? author.toLowerCase())
// Where a copy was read only, as the pages that read it left it, which a
// background read while watching leaves as they are
const pagesOf = (was: { listingOnly?: true; profileOnly?: ProfileOnly }) => ({
    ...(was.listingOnly && { listingOnly: true as const }),
    ...(was.profileOnly && { profileOnly: was.profileOnly }),
})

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
                comments.createIndex(BY_AUTHOR_CREATED, ['authorKey', 'created'])
                db.createObjectStore(STRETCHES, { keyPath: 'community' })
                const posts = db.createObjectStore(POSTS, { keyPath: 'id' })
                posts.createIndex(BY_REMOVED_AT, 'removedAt')
                posts.createIndex(BY_GONE_AT, 'goneAt')
                posts.createIndex(BY_COMMUNITY_CREATED, ['community', 'created'])
                posts.createIndex(BY_AUTHOR_CREATED, ['authorKey', 'created'])
                posts.createIndex(BY_LAST_SEEN, 'lastSeen')
                db.createObjectStore(TOTALS)
                // Records version 1 kept: each its community, and its author
                // lowercased, but a bare record, which keeps no author. Its
                // bytes stay as counted, as sizes are approximate.
                if (event.oldVersion >= 1) {
                    const walking = comments.openCursor()
                    walking.onsuccess = () => {
                        const cursor = walking.result
                        if (!cursor) return
                        const kept = cursor.value as KeptComment
                        const author = String(kept.author || '')
                        if (kept.community === undefined || (author && kept.authorKey === undefined)) {
                            cursor.update({
                                ...kept,
                                community: kept.community ?? String(kept.subreddit || '').toLowerCase(),
                                ...(author && { authorKey: author.toLowerCase() }),
                            })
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
const STORES = [COMMENTS, THREADS, STRETCHES, POSTS, TOTALS]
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
    run: (
        comments: IDBObjectStore,
        threads: IDBObjectStore,
        stretches: IDBObjectStore,
        posts: IDBObjectStore,
        totals: IDBObjectStore,
    ) => Promise<T>,
): Promise<T> => {
    const tx = await transaction(mode)
    const done = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error || new Error('aborted'))
    })
    let result: T
    try {
        result = await run(
            tx.objectStore(COMMENTS),
            tx.objectStore(THREADS),
            tx.objectStore(STRETCHES),
            tx.objectStore(POSTS),
            tx.objectStore(TOTALS),
        )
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

// The posts' running count and size
const postTotals = async (totals: IDBObjectStore): Promise<Totals> => {
    const kept = (await request(totals.get(POST_TOTALS))) as Totals | undefined
    return { count: kept?.count || 0, bytes: kept?.bytes || 0 }
}
const addToPostTotals = async (totals: IDBObjectStore, count: number, bytes: number) => {
    if (!count && !bytes) return
    const was = await postTotals(totals)
    totals.put({ count: Math.max(0, was.count + count), bytes: Math.max(0, was.bytes + bytes) }, POST_TOTALS)
}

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

// What a thread page showed, or a community's comment page listed, or a
// person's profile page (from), which give no parent: its copies stay marked
// read only there until their thread's page reads them, by the latest such
// page. Or a background read while watching their author ('watch'), which
// no one here read: a copy it keeps first is kept only while watching, one a
// page read stays as that page left it, and the thread's last visit doesn't
// move (held low 60). A later read overwrites the words and keeps when it was
// first seen.
// A record never moves to another post, since a comment's post never changes,
// and a parent once known stays. A read later than a removal, a check's live
// answer or the copy's showing where the thread no longer showed it clears
// each, as it does a check's unknown answer. With the titles of the threads
// the page showed, each kept on its thread's record if it has none. A watched
// person's carries the mark (marks), which stays; a paused person's isn't
// kept anew, but from a page where their copies stay (keepsNoneOf), while one
// of theirs kept from before the pause is read as anyone's, so a known removal
// read live again is back. Returns how many it kept.
export const keepComments = (
    comments: PageComment[],
    titles = new Map<string, string>(),
    from: CommentSource = 'thread',
    marks: WatchMarks = NO_MARKS,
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
            // Never read on its thread page so far
            const pageOnly = !was || bare || !!was.listingOnly || !!was.profileOnly
            const authorKey = authorKeyOf(words.author, bare ? undefined : was)
            if (keepsNoneOf(marks, authorKey, from) && (!was || bare)) continue
            const record: KeptComment = {
                id: comment.id,
                post: comment.post,
                parent: was?.parent || comment.parent,
                subreddit: words.subreddit,
                community: words.subreddit.toLowerCase(),
                authorKey,
                ...(from === 'listing' && pageOnly && { listingOnly: true as const }),
                ...(from === 'profile' && pageOnly && { profileOnly: 'visit' as const }),
                ...(from === 'watch' && (!was || bare ? { profileOnly: 'watch' as const } : pagesOf(was))),
                ...(((!bare && was?.watched) || marks.watched.has(authorKey)) && { watched: true as const }),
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
                        ...(was.lapsedAt && { lapsedAt: was.lapsedAt }),
                    }),
                ...(was?.goneAt && was.goneAt > seen && { goneAt: was.goneAt }),
                ...(was?.liveAt && was.liveAt > seen && { liveAt: was.liveAt }),
                bytes: 0,
            }
            record.bytes = sizeOf(record)
            store.put(record)
            addChange(changes, comment.post, {
                subreddit: comment.subreddit,
                lastVisit: from === 'watch' ? 0 : seen,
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

// The posts a page showed live (Step 3): a thread page's post, or the cards of
// a community's pages of posts or of its author's profile page (from). A read
// that shows a post's text keeps it, and moves readAt, unless an earlier
// read's is newer; one that lists the post without it (html left out) leaves
// the text and readAt as they were. A title is kept once and never replaced,
// and never one of Reddit's stand-ins: a read showing one isn't live and
// keeps nothing. Any read clears a removal,
// a check's answers and the post's going missing found before it, as for
// comments. A post read on its thread page is no longer one only listed or
// only on a profile page, by the latest such page, as a comment, nor one read
// on hot, top or rising (glimpsed) once any other page showed it. A
// background read while watching its author ('watch') changes none of these
// for a post a page read, as for a comment. A watched person's carries the
// mark, as a comment's, and a paused person's isn't kept anew, as a
// comment's (keepsNoneOf). Returns how many it kept.
export const keepPosts = (posts: PagePost[], from: PostSource, marks: WatchMarks = NO_MARKS): Promise<number> =>
    inTransaction('readwrite', async (_comments, _threads, _stretches, store, totals) => {
        let kept = 0
        let count = 0
        let bytes = 0
        for (const { seen, html, ...post } of posts) {
            if (isTitleStandIn(post.title)) continue
            const was: KeptPost | undefined = await request(store.get(post.id))
            // A read of the whole post, the latest or the first with its
            // text, gives the text, author and score; one that lists it
            // without its text moves only when it was seen, unless it's the
            // first (SUBREDDIT-REMOVALS-PLAN-2026-12.md, Step 3's store)
            const takeText = html !== undefined && (!was || !!was.textUnread || seen >= was.readAt)
            const fresh = takeText || !was
            const score = fresh ? (post.score ?? was?.score) : was.score
            const link = was?.link || post.link
            const subreddit = was?.subreddit || post.subreddit
            const author = fresh ? post.author : was.author
            // Never read on its thread page so far
            const pageOnly = !was || !!was.listingOnly || !!was.profileOnly
            const authorKey = authorKeyOf(author, was)
            if (keepsNoneOf(marks, authorKey, from) && !was) continue
            const record: KeptPost = {
                id: post.id,
                subreddit,
                community: subreddit.toLowerCase(),
                authorKey,
                ...((was?.watched || marks.watched.has(authorKey)) && { watched: true as const }),
                author,
                created: was?.created || post.created,
                title: was?.title || post.title,
                html: takeText ? html : (was?.html ?? ''),
                ...(link && { link }),
                ...(score !== undefined && { score }),
                ...((from === 'new' || from === 'ranked') && pageOnly && { listingOnly: true as const }),
                ...(from === 'profile' && pageOnly && { profileOnly: 'visit' as const }),
                ...(from === 'ranked' && (!was || was.glimpsed) && { glimpsed: true as const }),
                ...(from === 'watch' &&
                    (!was
                        ? { profileOnly: 'watch' as const }
                        : { ...pagesOf(was), ...(was.glimpsed && { glimpsed: true as const }) })),
                ...(!takeText && (!was || was.textUnread) && { textUnread: true as const }),
                firstSeen: Math.min(was?.firstSeen ?? seen, seen),
                readAt: takeText || !was ? seen : was.readAt,
                lastSeen: Math.max(was?.lastSeen ?? 0, seen),
                // Read live again after its copy showed, so it's back. What
                // was found after this read stays: a removal, and a banner
                // alone (goneAt with how 'thread', showPost)
                ...(was?.removedAt &&
                    was.removedAt > seen && {
                        removedAt: was.removedAt,
                        ...(was.byReddit && { byReddit: true as const }),
                        ...(was.lapsedAt && { lapsedAt: was.lapsedAt }),
                    }),
                ...(was?.how && Math.max(was.removedAt ?? 0, was.goneAt ?? 0) > seen && { how: was.how }),
                ...(was?.goneAt && was.goneAt > seen && { goneAt: was.goneAt }),
                ...(was?.liveAt && was.liveAt > seen && { liveAt: was.liveAt }),
                bytes: 0,
            }
            record.bytes = sizeOf(record)
            store.put(record)
            count += was ? 0 : 1
            bytes += record.bytes - (was?.bytes || 0)
            kept++
        }
        await addToPostTotals(totals, count, bytes)
        return kept
    })

// A post its thread page shows removed (Step 3). By the moderators' mark: a
// removal found there (how 'thread'), which clears Reddit's label, its going
// missing and a check's live answer. By Reddit's banner alone, which shows
// alike for a post removed and one held for review: gone (goneAt), never a
// removal, with how 'thread', which tells a page of posts a banner was seen,
// and newer than a check's live answer, which it clears (Review 5, finding
// 40); a known removal stays one under it. Seen now, either way. Or what a
// watched person's listing marks it (how 'listing', archive-watch.ts): its
// removed_by_category "moderator" as the moderators' mark, and any other but
// its author's deletion as the banner. Returns the record, where one is
// kept. A copy kept only while watching that isn't known removed is no copy
// under a banner alone on its thread page, and nothing moves for it, so the
// post keeps the extension's post note (heldApart, Step 4's "Watched people").
export const showPost = (
    post: string,
    removed: boolean,
    now: number,
    how: RemovalHow = 'thread',
): Promise<KeptPost | undefined> =>
    inTransaction('readwrite', async (_comments, _threads, _stretches, store, totals) => {
        const kept: KeptPost | undefined = await request(store.get(post))
        if (!kept || (!removed && how === 'thread' && heldApart(kept))) return undefined
        const was = kept.bytes
        kept.lastSeen = Math.max(kept.lastSeen, now)
        if (removed) {
            if (!kept.removedAt) Object.assign(kept, { removedAt: now, how })
            delete kept.byReddit
            delete kept.goneAt
        } else if (!kept.removedAt) Object.assign(kept, { goneAt: kept.goneAt ?? now, how })
        delete kept.liveAt
        kept.bytes = 0
        kept.bytes = sizeOf(kept)
        store.put(kept)
        await addToPostTotals(totals, 0, kept.bytes - was)
        return kept
    })

// Reddit's own removal of a post, as its thread page shows it (how 'thread'),
// weighed by the edit rule in the same turn, before anything is marked
// ("Reddit's own removals", Review 30, finding 109; Review 37, finding 155).
// Reddit's title marks the post whatever its edits: never dropped, it's
// marked (removedAt and how where it had none, its going missing and a
// check's live answer cleared) and takes Reddit's label, and past the rule
// its kept text is deleted, unless it was a known removal already, which
// keeps its text, removedAt and how (Review 38, low 165). Old reddit's
// admin_takedown box alone, past the rule, is its author's erasure: the copy
// goes as dropPost takes one, unless it's a known removal not marked watched,
// which stays as it was; short of the rule it's marked as under the title.
// Seen now, unless it went. Returns the record, where one is kept, whether it
// went, and whether its text did.
export const showRedditPost = (
    post: string,
    mark: RedditPostMark,
    now: number,
    how: RemovalHow,
): Promise<{ kept?: KeptPost; dropped?: true; textGone?: true }> =>
    inTransaction('readwrite', async (_comments, _threads, _stretches, store, totals) => {
        const kept: KeptPost | undefined = await request(store.get(post))
        if (!kept) return {}
        const was = kept.bytes
        const weighed = markRedditPost(kept, mark, now, how)
        if (weighed === 'dropped') {
            store.delete(post)
            await addToPostTotals(totals, -1, -was)
            return { dropped: true }
        }
        store.put(kept)
        await addToPostTotals(totals, 0, kept.bytes - was)
        return { kept, ...(weighed === 'text gone' && { textGone: true as const }) }
    })
// What Reddit's mark does to a kept post's record, as showRedditPost says:
// 'dropped' when the copy goes, for its caller to delete; otherwise the
// record changed in place, its size counted again, and 'text gone' where its
// text went
const markRedditPost = (
    kept: KeptPost,
    { edited, title }: RedditPostMark,
    now: number,
    how: RemovalHow,
): 'dropped' | 'text gone' | 'marked' => {
    const past = pastPostEditRule(edited, kept)
    if (!title && past && (!kept.removedAt || kept.watched)) return 'dropped'
    kept.lastSeen = Math.max(kept.lastSeen, now)
    const known = !!kept.removedAt
    const textGone = title && past && !known && !!kept.html
    if (title || !past) {
        if (!known) Object.assign(kept, { removedAt: now, how })
        kept.byReddit = true
        delete kept.goneAt
        delete kept.liveAt
    }
    if (textGone) kept.html = ''
    kept.bytes = 0
    kept.bytes = sizeOf(kept)
    return textGone ? 'text gone' : 'marked'
}

// Reddit's title over the posts a page of cards lists ("Reddit's own
// removals"): a community's pages of posts, any sort, of its community, or a
// person's profile page, any tab, of theirs. Each copy is weighed as
// showRedditPost weighs a thread page's post, all in one turn, how 'thread'
// as a page showed it. Returns the records kept, and the ids of the copies
// that went, of those whose text did, and of those it found removed, which
// nothing had found before.
export const showListedRedditPosts = (community: string, marks: Record<string, RedditPostMark>, now: number) =>
    showRedditPostsWhere(ofCommunity(community), marks, now, 'thread')
export const showProfileRedditPosts = (author: string, marks: Record<string, RedditPostMark>, now: number) =>
    showRedditPostsWhere(ofAuthor(author), marks, now, 'thread')
// And Reddit's stand-in, as a post's title or text, in a watched person's
// posts listing (archive-watch.ts), each of theirs, how 'listing' as that
// listing showed it
export const showWatchRedditPosts = (author: string, marks: Record<string, RedditPostMark>, now: number) =>
    showRedditPostsWhere(ofAuthor(author), marks, now, 'listing')
const showRedditPostsWhere = (
    inScope: (kept: KeptPost) => boolean,
    marks: Record<string, RedditPostMark>,
    now: number,
    how: RemovalHow,
): Promise<{ shown: KeptPost[]; dropped: string[]; textGone: string[]; found: string[] }> =>
    inTransaction('readwrite', async (_comments, _threads, _stretches, store, totals) => {
        const shown: KeptPost[] = []
        const dropped: string[] = []
        const textGone: string[] = []
        const found: string[] = []
        let count = 0
        let bytes = 0
        for (const [id, mark] of Object.entries(marks)) {
            const kept: KeptPost | undefined = await request(store.get(id))
            if (!kept || !inScope(kept)) continue
            const was = kept.bytes
            const known = !!kept.removedAt
            const weighed = markRedditPost(kept, mark, now, how)
            if (weighed === 'dropped') {
                store.delete(id)
                count--
                bytes -= was
                dropped.push(id)
                continue
            }
            store.put(kept)
            bytes += kept.bytes - was
            shown.push(kept)
            if (weighed === 'text gone') textGone.push(id)
            if (!known && kept.removedAt) found.push(id)
        }
        await addToPostTotals(totals, count, bytes)
        return { shown, dropped, textGone, found }
    })

// A post its author deleted, as its thread page shows: its copy goes, deleted
// outright, as nothing hangs under a post's record, unless it's a known
// removal, which stays one (the user, 12-02, as for comments), but not one
// marked watched, whose author's deletion wins (Step 4). watchedOnly: only a
// copy marked watched goes, a known removal too, for a removal's mark shown
// with the post's author gone, which is the deletion only of a watched
// person's (finding 174). Returns whether it went.
export const dropPost = (post: string, watchedOnly = false): Promise<boolean> =>
    inTransaction('readwrite', async (_comments, _threads, _stretches, store, totals) => {
        const kept: KeptPost | undefined = await request(store.get(post))
        if (!kept || (watchedOnly ? !kept.watched : kept.removedAt && !kept.watched)) return false
        store.delete(post)
        await addToPostTotals(totals, -1, -kept.bytes)
        return true
    })

// A community's new posts the judge took (archive-posts.ts PostsPage), one
// arrival of its cards at a time: the kept posts of the community it doesn't
// list that were posted strictly inside its stretch, at least LISTED_AFTER_MS
// before it was read, and last seen before then, as listingGaps judges
// comments. lastSeen moves with every read, with its text or without, and
// with every showing of its copy, so a post seen in any way at or after that
// read isn't named: of a post's reads, only those of its text move readAt.
// Never one of a paused watch, nor one a check found live, until it's read
// live or a removal shows. Newest first, at most MAX_GAPS. listed: the
// arrival's posts, newest first.
export const postsGaps = (
    community: string,
    listed: ListedComment[],
    renderedAt: number,
    paused = NO_MARKS.paused,
): Promise<PostsGap[]> =>
    inTransaction('readonly', async (_comments, _threads, _stretches, store) => {
        const wanted = community.toLowerCase()
        const newest = listed[0]
        const oldest = listed[listed.length - 1]
        const after = Math.floor(oldest.created / 1000) * 1000 + 1000
        const before = Math.floor(newest.created / 1000) * 1000
        const onPage = new Set(listed.map(p => p.id))
        const gaps: PostsGap[] = []
        if (after >= before) return gaps
        const range = IDBKeyRange.bound([wanted, after], [wanted, before], false, true)
        const found = (await request(store.index(BY_COMMUNITY_CREATED).getAll(range))) as KeptPost[]
        for (const kept of found.reverse()) {
            if (gaps.length >= MAX_GAPS) break
            if (onPage.has(kept.id) || (kept.liveAt && !kept.removedAt) || ofPausedWatch(kept, paused)) continue
            if (kept.created > renderedAt - LISTED_AFTER_MS || kept.lastSeen >= renderedAt) continue
            gaps.push({
                id: kept.id,
                created: kept.created,
                ...(kept.checkedAt && { checkedAt: kept.checkedAt }),
                ...(kept.removedAt && { removedAt: kept.removedAt }),
                ...(kept.removedAt && kept.byReddit && { byReddit: true as const }),
                ...(!kept.removedAt && kept.goneAt && kept.how && { held: true as const }),
                ...(kept.profileOnly && { profileOnly: kept.profileOnly }),
            })
        }
        return gaps
    })

// The copies of posts a community's new posts no longer list, before a
// check: each seen now, and gone from now (goneAt) unless known removed or
// gone already, as showListedCopies does for comments. Never one a check
// found live, until it's read live or a removal shows, nor one of another
// community, nor one kept only while watching that isn't known removed, for
// which nothing moves (heldApart). Returns the records shown.
export const showListedPosts = (community: string, ids: string[], now: number): Promise<KeptPost[]> =>
    showPostsWhere(ofCommunity(community), ids, now)
// The same for a person's profile tab (Step 4), each of theirs
export const showProfilePosts = (author: string, ids: string[], now: number): Promise<KeptPost[]> =>
    showPostsWhere(ofAuthor(author), ids, now)
// A post of a community, as its pages name one in any case; or a comment or
// post of a person, as their profile does (authorKey)
const ofCommunity =
    (community: string) =>
    (kept: KeptPost): boolean =>
        kept.community === community.toLowerCase()
// Every copy of a person's, comments and posts, by the author index: their
// name lowercased, as kept from the first read that named them (held low 178)
const authorRange = (author: string) => {
    const key = author.toLowerCase()
    return IDBKeyRange.bound([key, -Infinity], [key, Infinity])
}

// A watch started (Step 4): every copy of the person's already kept takes the
// mark, which stays. Returns how many took it.
export const markWatched = (author: string): Promise<number> =>
    inTransaction('readwrite', async (comments, threads, _stretches, posts, totals) => {
        let marked = 0
        const changes = new Map<string, ThreadChange>()
        for (const kept of (await request(
            comments.index(BY_AUTHOR_CREATED).getAll(authorRange(author)),
        )) as KeptComment[]) {
            if (kept.watched) continue
            const was = kept.bytes
            kept.watched = true
            kept.bytes = 0
            kept.bytes = sizeOf(kept)
            comments.put(kept)
            addChange(changes, kept.post, { bytes: kept.bytes - was })
            marked++
        }
        let bytes = 0
        for (const kept of (await request(posts.index(BY_AUTHOR_CREATED).getAll(authorRange(author)))) as KeptPost[]) {
            if (kept.watched) continue
            const was = kept.bytes
            kept.watched = true
            kept.bytes = 0
            kept.bytes = sizeOf(kept)
            posts.put(kept)
            bytes += kept.bytes - was
            marked++
        }
        await applyChanges(threads, changes)
        await addToPostTotals(totals, 0, bytes)
        return marked
    })

const ofAuthor =
    (author: string) =>
    (kept: { authorKey?: string }): boolean =>
        kept.authorKey === author.toLowerCase()
const showPostsWhere = (inScope: (kept: KeptPost) => boolean, ids: string[], now: number): Promise<KeptPost[]> =>
    inTransaction('readwrite', async (_comments, _threads, _stretches, store, totals) => {
        const shown: KeptPost[] = []
        let bytes = 0
        for (const id of new Set(ids)) {
            const kept: KeptPost | undefined = await request(store.get(id))
            if (!kept || !inScope(kept) || (kept.liveAt && !kept.removedAt) || heldApart(kept)) continue
            const was = kept.bytes
            kept.lastSeen = Math.max(kept.lastSeen, now)
            if (!kept.removedAt) kept.goneAt ??= now
            kept.bytes = 0
            kept.bytes = sizeOf(kept)
            store.put(kept)
            bytes += kept.bytes - was
            shown.push(kept)
        }
        await addToPostTotals(totals, 0, bytes)
        return shown
    })

// The records of these posts kept from a community, named in any case, for a
// check on its new posts
export const keptPostsIn = (community: string, ids: string[]): Promise<KeptPost[]> =>
    keptPostsWhere(ofCommunity(community), ids)
// And of a person, for a check on their profile's posts tab (Step 4)
export const keptPostsOf = (author: string, ids: string[]): Promise<KeptPost[]> => keptPostsWhere(ofAuthor(author), ids)
const keptPostsWhere = (inScope: (kept: KeptPost) => boolean, ids: string[]): Promise<KeptPost[]> =>
    inTransaction('readonly', async (_comments, _threads, _stretches, store) => {
        const found: KeptPost[] = []
        for (const id of new Set(ids)) {
            const kept: KeptPost | undefined = await request(store.get(id))
            if (kept && inScope(kept)) found.push(kept)
        }
        return found
    })

// What checks of these posts' own pages found (archive-check.ts), each into
// its record at once, as the comments' are: a removal marked (how 'check',
// byReddit by its verdict), its going missing and a live answer cleared, and
// not read again on its own; Reddit's banner alone, with no removal known,
// marked gone, with how 'check' where nothing said how yet, so its copy stays
// grey "Removed" and is read again a day later at the
// soonest; its author's deletion, the copy deleted outright, unless it's a
// known removal not marked watched, as dropPost; live, marked so, and what was found before
// cleared, a removal too, as markLive; unknown, not read again on its own for
// a day (dueForCheck). Reddit's own removal under its title (retitled, each
// with the edit its page showed of the text) loses its kept text past the
// edit rule in the same turn, unless it was a known removal already, as
// showRedditPost's does (Review 37, finding 155). Returns the removals'
// records, for their copies, the ids of the copies deleted, and those of the
// copies whose text was.
type PostChecksRecorded = { shown: KeptPost[]; dropped: string[]; textGone: string[] }
export const recordPostChecks = (
    community: string,
    verdicts: Record<string, CheckVerdict>,
    now: number,
    retitled: Record<string, number> = {},
): Promise<PostChecksRecorded> => recordPostChecksWhere(ofCommunity(community), verdicts, now, retitled)
// And of a person's posts their profile's posts tab checked (Step 4)
export const recordProfilePostChecks = (
    author: string,
    verdicts: Record<string, CheckVerdict>,
    now: number,
    retitled: Record<string, number> = {},
): Promise<PostChecksRecorded> => recordPostChecksWhere(ofAuthor(author), verdicts, now, retitled)
const recordPostChecksWhere = (
    inScope: (kept: KeptPost) => boolean,
    verdicts: Record<string, CheckVerdict>,
    now: number,
    retitled: Record<string, number>,
): Promise<PostChecksRecorded> =>
    inTransaction('readwrite', async (_comments, _threads, _stretches, store, totals) => {
        const shown: KeptPost[] = []
        const dropped: string[] = []
        const textGone: string[] = []
        let count = 0
        let bytes = 0
        for (const [id, verdict] of Object.entries(verdicts)) {
            const kept: KeptPost | undefined = await request(store.get(id))
            if (!kept || !inScope(kept)) continue
            const was = kept.bytes
            if (verdict === 'deleted') {
                if (kept.removedAt && !kept.watched) continue
                store.delete(id)
                count--
                bytes -= was
                dropped.push(id)
                continue
            }
            let record = kept
            if (verdict === 'live') {
                const {
                    checkedAt: _checked,
                    goneAt: _gone,
                    removedAt: _removed,
                    how: _how,
                    byReddit: _byReddit,
                    lapsedAt: _lapsed,
                    ...live
                } = kept
                record = { ...live, liveAt: now }
            } else {
                record.checkedAt = now
                if (verdict === 'removed' || verdict === 'reddit') {
                    if (
                        verdict === 'reddit' &&
                        id in retitled &&
                        !record.removedAt &&
                        record.html &&
                        pastPostEditRule(retitled[id], record)
                    ) {
                        record.html = ''
                        textGone.push(id)
                    }
                    if (!record.removedAt) Object.assign(record, { removedAt: now, how: 'check' as const })
                    if (verdict === 'reddit') record.byReddit = true
                    else delete record.byReddit
                    delete record.goneAt
                    delete record.liveAt
                    shown.push(record)
                } else if (verdict === 'held' && !record.removedAt) {
                    record.goneAt ??= now
                    record.how ??= 'check'
                    delete record.liveAt
                }
            }
            record.bytes = 0
            record.bytes = sizeOf(record)
            store.put(record)
            bytes += record.bytes - was
        }
        await addToPostTotals(totals, count, bytes)
        return { shown, dropped, textGone }
    })

// The copies kept under this post of the comments asked about, each now
// shown: a removal found (how), in place of a moderator's tombstone, old
// reddit's "[removed]" or Reddit's mark, or once a check found it removed; or,
// with no how, where a thread no longer shows it, before anything says why, a
// bare record there as its tombstone, but never a copy kept only while
// watching that isn't known removed, for which nothing moves (heldApart,
// Review 31, findings 118 and 120). A removal found clears what a check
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
    showOnListing(kept => communityOf(kept) === community.toLowerCase(), ids, now, how, byReddit)
// And for a person's profile tab (Step 4), each of theirs, of any community;
// or for watching (archive-watch.ts, ShownFor)
export const showProfileCopies = (
    author: string,
    ids: string[],
    now: number,
    how?: RemovalHow,
    byReddit = new Map<string, boolean>(),
    shownFor: ShownFor = 'page',
): Promise<{ shown: KeptComment[]; titles: Map<string, string> }> =>
    showOnListing(ofAuthor(author), ids, now, how, byReddit, shownFor)
// What copies are shown for: a page read, whose threads' last visit moves; a
// check watching started, which no one read a page for, so no thread's last
// visit moves, as a read moves none; or a watch's weekly read of known
// removals (Step 4's "The author's deletion wins"), which moves neither, nor
// such a removal's last seen, as no one here read or saw it then: once its
// person hasn't seen it for the days chosen, or pruning has marked it lapsed,
// its weekly reads end (archive-watch.ts rereadWeekly), though the copy stays,
// with no time limit since 0.0.6.2
export type ShownFor = 'page' | 'watch check' | 'weekly read'
const showOnListing = (
    inScope: (kept: KeptComment) => boolean,
    ids: string[],
    now: number,
    how?: RemovalHow,
    byReddit = new Map<string, boolean>(),
    shownFor: ShownFor = 'page',
): Promise<{ shown: KeptComment[]; titles: Map<string, string> }> =>
    inTransaction('readwrite', async (store, threads) => {
        const shown = await showWhere(
            store,
            threads,
            kept => inScope(kept) && !kept.deletedAt,
            ids,
            now,
            how,
            byReddit,
            shownFor,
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
    shownFor: ShownFor = 'page',
): Promise<KeptComment[]> => {
    const shown: KeptComment[] = []
    for (const id of ids) {
        const kept: KeptComment | undefined = await request(store.get(id))
        if (!kept || !inScope(kept)) continue
        // Nothing to fill a moderator's tombstone with
        if (how && kept.deletedAt) continue
        if (!how && ((kept.liveAt && !kept.removedAt) || heldApart(kept))) continue
        if (shownFor !== 'weekly read' || !kept.removedAt) kept.lastSeen = Math.max(kept.lastSeen, now)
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
    if (shownFor !== 'page') return shown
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
// (t1_n67nggh); but not one marked watched, whose author's deletion wins
// (Step 4's "The author's deletion wins"), as every drop here is a deletion
// found. Returns the ids of the copies it dropped.
export const dropCopies = (post: string, ids: string[], now = Date.now()): Promise<string[]> =>
    inTransaction('readwrite', async (store, threads) => {
        const fresh: KeptComment[] = []
        for (const id of new Set(ids)) {
            const kept: KeptComment | undefined = await request(store.get(id))
            if (kept?.post === post && !kept.deletedAt && (!kept.removedAt || kept.watched)) fresh.push(kept)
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
// found removed or live, which are bare records of comments their authors
// deleted, and which were read only on their authors' profiles or kept only
// while watching them, which the page holds apart (heldApart), those of a
// paused watch marked
export const keptOfPost = (post: string, paused = NO_MARKS.paused): Promise<KeptRef[]> =>
    inTransaction('readonly', async store =>
        ((await request(store.index(BY_POST).getAll(post))) as KeptComment[]).map(kept => ({
            id: kept.id,
            parent: kept.parent,
            ...(kept.checkedAt && { checkedAt: kept.checkedAt }),
            ...(kept.removedAt && { removedAt: kept.removedAt }),
            ...(kept.removedAt && kept.byReddit && { byReddit: kept.byReddit }),
            ...(kept.liveAt && { liveAt: kept.liveAt }),
            ...(kept.deletedAt && { deleted: true as const }),
            ...(kept.profileOnly && { profileOnly: kept.profileOnly }),
            ...(ofPausedWatch(kept, paused) && { paused: true as const }),
        })),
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

// And of a person, of any community, for a check on their profile's comments
// tab (Step 4). Never a bare record.
export const keptOfAuthor = (author: string, ids: string[]): Promise<KeptComment[]> =>
    inTransaction('readonly', async store => {
        const found: KeptComment[] = []
        for (const id of new Set(ids)) {
            const kept: KeptComment | undefined = await request(store.get(id))
            if (kept && ofAuthor(author)(kept) && !kept.deletedAt) found.push(kept)
        }
        return found
    })

// The records of these comments, of any community, for a person's profile
// page (Step 4) to weigh by their author. Never a bare record.
export const keptOfIds = (ids: string[]): Promise<KeptComment[]> =>
    inTransaction('readonly', async store => {
        const found: KeptComment[] = []
        for (const id of new Set(ids)) {
            const kept: KeptComment | undefined = await request(store.get(id))
            if (kept && !kept.deletedAt) found.push(kept)
        }
        return found
    })

// A community's comment page the judge took (archive-listing.ts): the kept
// comments of the community it doesn't list that were posted strictly inside
// its stretch, after its oldest comment's second and before its newest's
// (one in the same second as either end may sit on the next page), at least
// LISTED_AFTER_MS before it was rendered, and last read live before then.
// Never a bare record, nor one of a paused watch, nor one a check found live,
// until it's read live or a removal shows. Newest first, at most MAX_GAPS. A
// first page also keeps its stretch, in the same transaction, and answers
// with the stretch before it as that write leaves it, for its note's link
// back: a page whose stretch reaches down into the latest (its oldest no
// newer than the latest's newest) widens the latest, and the one before
// stays; any other makes the latest the one before, and itself the latest. So
// a page never links to its own stretch. listed: the page's comments, newest
// first.
export const listingGaps = (
    community: string,
    listed: ListedComment[],
    renderedAt: number,
    first: boolean,
    now: number,
    paused = NO_MARKS.paused,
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
                if (ofPausedWatch(kept, paused)) continue
                if (kept.created > renderedAt - LISTED_AFTER_MS || kept.readAt >= renderedAt) continue
                gaps.push({
                    id: kept.id,
                    post: kept.post,
                    created: kept.created,
                    ...(kept.checkedAt && { checkedAt: kept.checkedAt }),
                    ...(kept.removedAt && { removedAt: kept.removedAt }),
                    ...(kept.removedAt && kept.byReddit && { byReddit: true as const }),
                    ...(kept.profileOnly && { profileOnly: kept.profileOnly }),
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

// A person's profile tab sorted new the judge took (archive-profile-judge.ts,
// Step 4), one arrival of its cards at a time: their kept comments, or posts,
// it doesn't list that were posted strictly inside its stretch, at least
// LISTED_AFTER_MS before it came, and last read before then, as a community's
// comment page (comments, by readAt) or new posts (posts, by lastSeen) judges
// them, by the author index. A first page starts from the person's newest, so
// its stretch runs from its oldest card's second up to when it came, past its
// newest card (finding 82); any other runs strictly between its oldest and
// newest cards' seconds. Never a bare record, nor one a check found live,
// until it's read live or a removal shows. Newest first, at most MAX_GAPS.
// listed: the arrival's items, newest first.
export const profileGaps = (
    author: string,
    kind: ProfileKind,
    listed: ListedComment[],
    renderedAt: number,
    first: boolean,
): Promise<ProfileGap[]> =>
    inTransaction('readonly', async (comments, _threads, _stretches, posts) => {
        const newest = listed[0]
        const oldest = listed[listed.length - 1]
        const after = Math.floor(oldest.created / 1000) * 1000 + 1000
        const latest = renderedAt - LISTED_AFTER_MS
        const before = first ? latest : Math.floor(newest.created / 1000) * 1000
        if (first ? after > before : after >= before) return []
        const range = IDBKeyRange.bound([author.toLowerCase(), after], [author.toLowerCase(), before], false, !first)
        const found = await missingOfAuthor(kind === 'comments' ? comments : posts, range, listed, renderedAt)
        const gaps: ProfileGap[] = []
        for (const kept of found) {
            if (gaps.length >= MAX_GAPS) break
            gaps.push({
                id: kept.id,
                created: kept.created,
                ...(kind === 'comments' && { post: (kept as KeptComment).post }),
                ...(kept.checkedAt && { checkedAt: kept.checkedAt }),
                ...(kept.removedAt && { removedAt: kept.removedAt }),
                ...(kept.removedAt && kept.byReddit && { byReddit: true as const }),
                ...(kind === 'posts' &&
                    !kept.removedAt &&
                    (kept as KeptPost).goneAt &&
                    (kept as KeptPost).how && { held: true as const }),
                ...(kept.profileOnly && { profileOnly: kept.profileOnly }),
            })
        }
        return gaps
    })
// A watched person's kept comments, or posts, that a background read of
// their listing (archive-watch.ts) doesn't list, made from `from` until
// LISTED_AFTER_MS before the read, each due a check: one a check may find
// removed, unless it's known removed already, a check found it live, or one
// found it neither way within the day (dueForCheck; Step 4's "Judging a
// read"). Newest first, at most MAX_GAPS.
export const watchGaps = (
    author: string,
    kind: ProfileKind,
    listed: string[],
    from: number,
    readAt: number,
): Promise<(KeptComment | KeptPost)[]> =>
    inTransaction('readonly', async (comments, _threads, _stretches, posts) => {
        const latest = readAt - LISTED_AFTER_MS
        if (from > latest) return []
        const range = IDBKeyRange.bound([author.toLowerCase(), from], [author.toLowerCase(), latest])
        const found = await missingOfAuthor(
            kind === 'comments' ? comments : posts,
            range,
            listed.map(id => ({ id })),
            readAt,
        )
        return found.filter(kept => dueForCheck(kept, readAt)).slice(0, MAX_GAPS)
    })
// A person's kept comments, or posts, made within range (by the author
// index) that a read listing them doesn't list and that weren't read at or
// after it, newest first: a comment by readAt, a post by lastSeen, which
// every read of it moves. Never a bare record, nor one a check found live,
// until it's read live or a removal shows, nor one made later than
// LISTED_AFTER_MS before the read.
const missingOfAuthor = async (
    store: IDBObjectStore,
    range: IDBKeyRange,
    listed: { id: string }[],
    renderedAt: number,
): Promise<(KeptComment | KeptPost)[]> => {
    const onPage = new Set(listed.map(item => item.id))
    const found = (await request(store.index(BY_AUTHOR_CREATED).getAll(range))) as (KeptComment | KeptPost)[]
    return found.reverse().filter(kept => {
        if (onPage.has(kept.id) || (kept.liveAt && !kept.removedAt)) return false
        if (kept.created > renderedAt - LISTED_AFTER_MS) return false
        if ('deletedAt' in kept && kept.deletedAt) return false
        return ('post' in kept ? kept.readAt : kept.lastSeen) < renderedAt
    })
}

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
                lapsedAt: _lapsed,
                ...live
            } = kept
            store.put({ ...live, liveAt: now })
        }
    })

// The comments and posts kept and their size, from the threads' and the
// posts' running totals
export const archiveUsage = (): Promise<{ comments: number; posts: number; bytes: number }> =>
    inTransaction('readonly', async (_store, threads, _stretches, _posts, totals) => {
        const posts = await postTotals(totals)
        return ((await request(threads.getAll())) as KeptThread[]).reduce(
            (usage, thread) => ({
                ...usage,
                comments: usage.comments + thread.count,
                bytes: usage.bytes + thread.bytes,
            }),
            { comments: 0, posts: posts.count, bytes: posts.bytes },
        )
    })

// How many were read or shown since then, for the daily line
export const seenSince = (since: number): Promise<number> =>
    inTransaction('readonly', (store: IDBObjectStore) =>
        request(store.index(BY_LAST_SEEN).count(IDBKeyRange.lowerBound(since))),
    )

// A copy the removals page lists grey (the user's call, 12-09): one the person
// read, which Reddit's pages stopped showing, or show under Reddit's banner
// alone (a post), and that no check found removed, deleted by its author or
// live. Never a bare record, nor one kept only while watching its author, which
// shows only once known removed (Step 4's "Watched people").
const isListedGone = (kept: KeptComment | KeptPost) =>
    !!kept.goneAt &&
    !kept.removedAt &&
    !kept.liveAt &&
    kept.profileOnly !== 'watch' &&
    !('deletedAt' in kept && kept.deletedAt)

// One copy the removals page lists grey, by its id, for a check its person
// asks for there; none for any other copy, or none kept
export const listedGoneCopy = (id: string): Promise<KeptComment | KeptPost | undefined> =>
    inTransaction('readonly', async (comments, _threads, _stretches, posts) => {
        const kept: KeptComment | KeptPost | undefined = await request(
            (id.startsWith('t3_') ? posts : comments).get(id),
        )
        return kept && isListedGone(kept) ? kept : undefined
    })

// The removals page's read: each community with a kept comment or post found
// removed or missing, the newest removal's first, with how many of each; and
// one community's copies, named in any case, or all of them, or one person's
// (author, Step 4), newest found first, comments and posts together (Step 3),
// a page at a time, a comment with its thread's title and a post with its own
// and its link: the removals, and the copies missing and not known why
// (isListedGone), by when each was found removed or found missing. A
// community shows by the name its newest record gives it. A bare record is no
// removal. A copy kept only while watching its author, which the person never
// read, shows only under that person, never under its community or among all
// of them, and only once known removed (Step 4's "On the removals page").
export const keptRemovals = (
    community: string,
    offset: number,
    limit: number,
    author = '',
): Promise<{ communities: RemovalsCommunity[]; copies: RemovedCopy[]; total: number }> =>
    inTransaction('readonly', async (store, threads, _stretches, posts) => {
        // Found removed, newest first, and missing but not known why: each
        // index holds only those. Each kind is read newest first, then the two
        // merged, keeping that order where two were found at once.
        const allRemovals = [
            ...((await request(store.index(BY_REMOVED_AT).getAll())) as KeptComment[])
                .filter(kept => !kept.deletedAt)
                .reverse(),
            ...((await request(posts.index(BY_REMOVED_AT).getAll())) as KeptPost[]).reverse(),
        ].sort((a, b) => b.removedAt! - a.removedAt!)
        const read = (kept: KeptComment | KeptPost) => kept.profileOnly !== 'watch'
        const removals = allRemovals.filter(read)
        const missing = [
            ...((await request(store.index(BY_GONE_AT).getAll())) as KeptComment[]).filter(isListedGone).reverse(),
            ...((await request(posts.index(BY_GONE_AT).getAll())) as KeptPost[]).filter(isListedGone).reverse(),
        ].sort((a, b) => b.goneAt! - a.goneAt!)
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
        const person = author.toLowerCase()
        const foundAt = (kept: KeptComment | KeptPost) => kept.removedAt ?? kept.goneAt!
        const matching = (
            person
                ? [...allRemovals, ...missing].filter(kept => kept.authorKey === person)
                : wanted
                  ? [...removals, ...missing].filter(kept => kept.subreddit.toLowerCase() === wanted)
                  : [...removals, ...missing]
        ).sort((a, b) => foundAt(b) - foundAt(a))
        const page = matching.slice(offset, offset + limit)
        const titles = new Map<string, string>()
        for (const kept of page) {
            if (!('post' in kept) || titles.has(kept.post)) continue
            const thread: KeptThread | undefined = await request(threads.get(kept.post))
            if (thread?.title) titles.set(kept.post, thread.title)
        }
        const copies = page.map(kept => removedCopyOf(kept, titles))
        return { communities, copies, total: matching.length }
    })

// A copy as the removals page shows it: a removal, with when and how it was
// found; a copy missing and not known why (isListedGone), with when it went;
// or, in a thread as kept (keptThread), neither, a plain copy. A comment names
// its thread, with the thread's title where kept (titles).
const removedCopyOf = (kept: KeptComment | KeptPost, titles: Map<string, string>): RemovedCopy => {
    const { id, subreddit, author, created, score, html, readAt, removedAt, how, byReddit } = kept
    const shown = {
        id,
        subreddit,
        author,
        ...(created && { created }),
        ...(score !== undefined && { score }),
        html,
        readAt,
        ...(removedAt
            ? { removedAt, ...(how && { how }), ...(byReddit && { byReddit }) }
            : isListedGone(kept) && {
                  goneAt: kept.goneAt!,
                  ...(kept.checkedAt && { checkedAt: kept.checkedAt }),
                  // A post under Reddit's banner alone, which it shows
                  // for a removal and while it's held for review
                  ...(!('post' in kept) && how && { held: true as const }),
              }),
        ...(kept.profileOnly === 'watch' && { watchOnly: true as const }),
    }
    // A post is its own thread: its title is its own, and its link
    // where it has one
    if (!('post' in kept)) {
        return { ...shown, post: id, title: kept.title, ...(kept.link && { link: kept.link }) }
    }
    return { ...shown, post: kept.post, ...(titles.has(kept.post) && { title: titles.get(kept.post) }) }
}

// A thread as kept, for the removals page's thread view (PLAN-0.0.6.2-2026-12.md,
// 3a): its community and title, the post's own copy where one is kept, and
// every comment kept under it, by the post index, bare records too, which the
// view draws as tombstones under which their replies stay. Never a copy kept
// only while watching its author and not known removed (heldApart), post or
// comment, which no one here read and only a removal shows (Step 4's "On the
// removals page"). Reads only the store.
export const keptThread = (post: string): Promise<KeptThreadShown> =>
    inTransaction('readonly', async (store, threads, _stretches, posts) => {
        const comments = ((await request(store.index(BY_POST).getAll(post))) as KeptComment[]).filter(
            kept => !heldApart(kept),
        )
        const thread: KeptThread | undefined = await request(threads.get(post))
        const kept: KeptPost | undefined = await request(posts.get(post))
        const own = kept && !heldApart(kept) ? kept : undefined
        const title = own?.title || thread?.title
        const none = new Map<string, string>()
        return {
            subreddit: own?.subreddit || thread?.subreddit || comments[0]?.subreddit || '',
            ...(title && { title }),
            ...(own && { postCopy: removedCopyOf(own, none) }),
            comments: comments.map(comment => ({
                ...removedCopyOf(comment, none),
                parent: comment.parent,
                ...(comment.deletedAt && { deleted: true as const }),
            })),
        }
    })

// How many of each person's posts and comments are known removed, by their
// names lowercased: what the removals page lists beside each person watched.
// With no one watched the store isn't opened, as the page's first read may be
// its upgrade.
export const removedOf = (authors: string[]): Promise<Map<string, number>> =>
    !authors.length
        ? Promise.resolve(new Map())
        : inTransaction('readonly', async (store, _threads, _stretches, posts) => {
              const counts = new Map(authors.map(author => [author.toLowerCase(), 0]))
              const count = (kept: { authorKey?: string }) => {
                  const was = kept.authorKey === undefined ? undefined : counts.get(kept.authorKey)
                  if (was !== undefined) counts.set(kept.authorKey!, was + 1)
              }
              for (const kept of (await request(store.index(BY_REMOVED_AT).getAll())) as KeptComment[]) {
                  if (!kept.deletedAt) count(kept)
              }
              for (const kept of (await request(posts.index(BY_REMOVED_AT).getAll())) as KeptPost[]) count(kept)
              return counts
          })

// How many removals were found after a time, comments (never a bare record)
// and posts, a watched person's too, and how many copies were found missing
// after it that the removals page lists grey (isListedGone): the popup's
// count of what was found since the removals page last showed it
export const removalsSince = (since: number): Promise<number> =>
    inTransaction('readonly', async (store, _threads, _stretches, posts) => {
        const after = IDBKeyRange.lowerBound(since, true)
        const comments = (await request(store.index(BY_REMOVED_AT).getAll(after))) as KeptComment[]
        const postCount = await request(posts.index(BY_REMOVED_AT).count(after))
        const gone = [
            ...((await request(store.index(BY_GONE_AT).getAll(after))) as KeptComment[]),
            ...((await request(posts.index(BY_GONE_AT).getAll(after))) as KeptPost[]),
        ]
        return comments.filter(kept => !kept.deletedAt).length + postCount + gone.filter(isListedGone).length
    })

// The known removals of these people, by their names in any case, comments
// (never a bare record) and posts, for watching's weekly reads (Step 4's "The
// author's deletion wins", archive-watch.ts). With no one named the store
// isn't opened.
export const knownRemovalsOf = (authors: string[]): Promise<{ comments: KeptComment[]; posts: KeptPost[] }> =>
    !authors.length
        ? Promise.resolve({ comments: [], posts: [] })
        : inTransaction('readonly', async (store, _threads, _stretches, posts) => {
              const wanted = new Set(authors.map(author => author.toLowerCase()))
              const theirs = (kept: { authorKey?: string }) =>
                  kept.authorKey !== undefined && wanted.has(kept.authorKey)
              return {
                  comments: ((await request(store.index(BY_REMOVED_AT).getAll())) as KeptComment[]).filter(
                      kept => !kept.deletedAt && theirs(kept),
                  ),
                  posts: ((await request(posts.index(BY_REMOVED_AT).getAll())) as KeptPost[]).filter(theirs),
              }
          })

// Of these comments and posts, by id, the known removals that keep something
// to show: all a reveddit.com page may learn of or be shown (3b,
// archive-background.ts siteCopiesMessage). Never an ordinary copy, a missing
// one not known removed (the removals page's grey "Removed or deleted"), a post
// under Reddit's banner alone, a bare record or a comment kept with no words. A
// post always keeps its title, which Reddit writes over whoever removed it
// (common.ts isTitleStandIn).
export const removedCopiesOf = (ids: string[]): Promise<(KeptComment | KeptPost)[]> =>
    inTransaction('readonly', async (comments, _threads, _stretches, posts) => {
        const kept: (KeptComment | KeptPost | undefined)[] = await Promise.all(
            [...new Set(ids)].map(id => request((id.startsWith('t3_') ? posts : comments).get(id))),
        )
        return kept.filter(
            (one): one is KeptComment | KeptPost =>
                !!one?.removedAt && (!('post' in one) || (!one.deletedAt && !!one.html?.trim())),
        )
    })

// Forgets copies outright, at their person's ask on the removals page: no bare
// record stays, unlike an author's deletion (dropCopies), so no page draws a
// moderator's removal as "Deleted by its author". By id, or every comment kept
// from a community, named in any case, removed or not: its threads' comments,
// and any other the removals page lists under that name. Or every post and
// comment of a person's, by the author index ("Forget their copies", Step 4),
// or only those kept only while watching them (watchOnly, as a watch stops),
// or all but their known removals (removalsStay, as a watch pauses at a
// block: those removedOf counts, so never a bare record). Returns the ids
// forgotten.
export const forgetCopies = ({
    ids,
    community,
    author,
    watchOnly = false,
    removalsStay = false,
}: {
    ids?: string[]
    community?: string
    author?: string
    watchOnly?: boolean
    removalsStay?: boolean
}): Promise<string[]> =>
    inTransaction('readwrite', async (store, threads, stretches, posts, totals) => {
        const forgotten = new Set<string>()
        const changes = new Map<string, ThreadChange>()
        const forget = (kept: KeptComment) => {
            if (forgotten.has(kept.id)) return
            forgotten.add(kept.id)
            store.delete(kept.id)
            // A bare record was never counted
            addChange(changes, kept.post, { count: kept.deletedAt ? 0 : -1, bytes: -kept.bytes })
        }
        // A post's copy (Step 3), out of the posts' totals
        let postCount = 0
        let postBytes = 0
        const forgetPost = (kept: KeptPost) => {
            if (forgotten.has(kept.id)) return
            forgotten.add(kept.id)
            posts.delete(kept.id)
            postCount--
            postBytes -= kept.bytes
        }
        for (const id of new Set(ids || [])) {
            const kept: KeptComment | undefined = await request(store.get(id))
            if (kept) forget(kept)
            const post: KeptPost | undefined = await request(posts.get(id))
            if (post) forgetPost(post)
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
            // And its posts, kept under the name it's asked by in any case
            const range = IDBKeyRange.bound([wanted, -Infinity], [wanted, Infinity])
            for (const post of (await request(posts.index(BY_COMMUNITY_CREATED).getAll(range))) as KeptPost[]) {
                forgetPost(post)
            }
        }
        if (author) {
            const stays = (kept: { removedAt?: number; deletedAt?: number }) =>
                removalsStay && !!kept.removedAt && !kept.deletedAt
            const theirs = (kept: KeptComment | KeptPost) =>
                (!watchOnly || kept.profileOnly === 'watch') && !stays(kept)
            for (const kept of (await request(
                store.index(BY_AUTHOR_CREATED).getAll(authorRange(author)),
            )) as KeptComment[]) {
                if (theirs(kept)) forget(kept)
            }
            for (const post of (await request(
                posts.index(BY_AUTHOR_CREATED).getAll(authorRange(author)),
            )) as KeptPost[]) {
                if (theirs(post)) forgetPost(post)
            }
        }
        await applyChanges(threads, changes)
        await addToPostTotals(totals, postCount, postBytes)
        return [...forgotten]
    })

export const clearArchive = (): Promise<void> =>
    inTransaction('readwrite', async (store, threads, stretches, posts, totals) => {
        store.clear()
        threads.clear()
        stretches.clear()
        posts.clear()
        totals.clear()
    })

// A known removal as pruning weighs it: a comment's post and parent, or no
// post for a post, a record of its own, and whether it's marked lapsed
interface Removal {
    id: string
    post?: string
    parent?: string
    removedAt: number
    bytes: number
    lapsed: boolean
}

// Marks a known removal found where 0.0.6.1's pruning let a copy go (lapsedAt),
// once. Its size isn't counted again, as showWhere's marks aren't.
const markLapsed = (target: IDBObjectStore, kept: KeptComment | KeptPost, now: number) => {
    if (!kept.lapsedAt) target.put({ ...kept, lapsedAt: now })
}

// How many records pruning reads at a time: never a request per record, which
// tens of thousands of known removals would make slow at each prune, nor one
// answer holding them all
export const _pruneBatch = { size: 1000 }

// Each record an index holds, in its order, until visit returns false: a batch
// at a time, those at a batch's last key read again whole, as they may go on
// past it, then on from after that key
const eachInOrder = async <T>(
    index: IDBIndex,
    keyOf: (kept: T) => number,
    visit: (kept: T) => boolean | void | Promise<boolean | void>,
) => {
    const goesOn = async (kept: T) => {
        const went = visit(kept)
        return (went instanceof Promise ? await went : went) !== false
    }
    let range: IDBKeyRange | undefined
    for (;;) {
        const batch = (await request(index.getAll(range, _pruneBatch.size))) as T[]
        const whole = batch.length < _pruneBatch.size
        const last = whole ? Infinity : keyOf(batch[batch.length - 1])
        for (const kept of batch) {
            if (keyOf(kept) >= last) break
            if (!(await goesOn(kept))) return
        }
        if (whole) return
        for (const kept of (await request(index.getAll(IDBKeyRange.only(last)))) as T[]) {
            if (!(await goesOn(kept))) return
        }
        range = IDBKeyRange.lowerBound(last, true)
    }
}

// Each of these records, a batch's reads sent at once and visited before the
// next is read, so no more than a batch is held; those gone left out
const readEach = async <T>(store: IDBObjectStore, ids: string[], visit: (kept: T) => void) => {
    for (let i = 0; i < ids.length; i += _pruneBatch.size) {
        const batch = ids.slice(i, i + _pruneBatch.size)
        for (const kept of await Promise.all(batch.map(id => request<T | undefined>(store.get(id))))) {
            if (kept) visit(kept)
        }
    }
}

// The known removals (removedAt set), comments and posts, the oldest removal
// first. Never a bare record, which no page lists as a removal. One not seen
// since `since`, which 0.0.6.1's pruning let go by its days, is marked lapsed
// (lapse) as it's read.
type Lapse = (kind: 'comments' | 'posts', kept: KeptComment | KeptPost) => void
const removalsByAge = async (
    comments: IDBObjectStore,
    posts: IDBObjectStore,
    since: number,
    lapse: Lapse,
): Promise<Removal[]> => {
    const removals: Removal[] = []
    const lapsed = (kind: 'comments' | 'posts', kept: KeptComment | KeptPost) => {
        if (!kept.lapsedAt && kept.lastSeen >= since) return false
        lapse(kind, kept)
        return true
    }
    await eachInOrder<KeptComment>(
        comments.index(BY_REMOVED_AT),
        kept => kept.removedAt!,
        kept => {
            if (kept.deletedAt) return
            const { id, post, parent, removedAt, bytes } = kept
            removals.push({ id, post, parent, removedAt: removedAt!, bytes, lapsed: lapsed('comments', kept) })
        },
    )
    await eachInOrder<KeptPost>(
        posts.index(BY_REMOVED_AT),
        kept => kept.removedAt!,
        kept => {
            const { id, removedAt, bytes } = kept
            removals.push({ id, removedAt: removedAt!, bytes, lapsed: lapsed('posts', kept) })
        },
    )
    return removals.sort((a, b) => a.removedAt - b.removedAt)
}

// Of a thread's records, those its pruning by age and for space leaves: its
// known removals, and each bare record holding one up, or holding up a bare
// record that does (dropCopies' holdsUp, with only the removals kept), which
// stays as long as the removal does; with their count (the removals, as a
// bare record is never counted) and bytes
const heldIn = (records: KeptComment[]) => {
    const byId = new Map(records.map(kept => [kept.id, kept]))
    const ids = new Set<string>()
    let count = 0
    let bytes = 0
    for (const kept of records) {
        if (!kept.removedAt || kept.deletedAt) continue
        ids.add(kept.id)
        count++
        bytes += kept.bytes
        for (
            let above = byId.get(kept.parent);
            above?.deletedAt && !ids.has(above.id);
            above = byId.get(above.parent)
        ) {
            ids.add(above.id)
            bytes += above.bytes
        }
    }
    return { ids, count, bytes }
}

// Of these bare records past their days, those holding up a known removal, or
// a bare record that does: found by the removals' parents among them, without
// a read, and in a thread with a removal where that isn't enough, as a chain
// may go through one seen since, by reading the thread
const holdingUp = async (comments: IDBObjectStore, bare: KeptComment[], removals: Removal[]) => {
    const byId = new Map(bare.map(kept => [kept.id, kept]))
    const holding = new Set<string>()
    const withRemovals = new Set<string>()
    for (const { post, parent } of removals) {
        if (post === undefined) continue
        withRemovals.add(post)
        for (
            let above = byId.get(parent || '');
            above?.post === post && !holding.has(above.id);
            above = byId.get(above.parent)
        ) {
            holding.add(above.id)
        }
    }
    const unsure = new Set(
        bare.filter(kept => !holding.has(kept.id) && withRemovals.has(kept.post)).map(kept => kept.post),
    )
    for (const post of unsure) {
        const { ids } = heldIn((await request(comments.index(BY_POST).getAll(post))) as KeptComment[])
        for (const kept of bare) if (kept.post === post && ids.has(kept.id)) holding.add(kept.id)
    }
    return holding
}

// Pruning's changes to the threads. A thread left with no copies loses the
// bare records left in it too: they hold up nothing now, and no thread would
// count their bytes once its record goes.
const applyPruned = async (comments: IDBObjectStore, threads: IDBObjectStore, changes: Map<string, ThreadChange>) => {
    for (const [post, change] of changes) {
        const thread: KeptThread | undefined = await request(threads.get(post))
        if ((thread?.count || 0) + change.count > 0) continue
        for (const kept of (await request(comments.index(BY_POST).getAll(post))) as KeptComment[]) {
            if (kept.deletedAt) comments.delete(kept.id)
        }
    }
    await applyChanges(threads, changes)
}

// What a prune on a full disk (removalsToo) leaves to a second transaction, as
// Chrome and Edge commit one only if what it writes fits in the room left,
// while one that only deletes always goes through: the known removals to mark
// lapsed, the threads whose count and bytes changed, counted again from their
// records, and whether a post went, so the posts' totals are counted again
export interface PruneWrites {
    comments: string[]
    posts: string[]
    threads: string[]
    postTotals?: boolean
}
export interface Pruned {
    byAge: number
    bySize: number
    postsByAge: number
    postsBySize: number
    writes?: PruneWrites
}

// The posts' count and size, from the posts themselves, a batch at a time
const countPosts = async (posts: IDBObjectStore): Promise<Totals> => {
    const counted = { count: 0, bytes: 0 }
    let range: IDBKeyRange | undefined
    for (;;) {
        const batch = (await request(posts.getAll(range, _pruneBatch.size))) as KeptPost[]
        for (const kept of batch) {
            counted.count++
            counted.bytes += kept.bytes
        }
        if (batch.length < _pruneBatch.size) return counted
        range = IDBKeyRange.lowerBound(batch[batch.length - 1].id, true)
    }
}

// Writes what a full disk's prune left (PruneWrites), once its deletes have
// made room, and as often as it's tried: a mark only where its record is
// still a known removal, and each count and bytes as its records add up then,
// so a write tried again, or one after other changes, counts nothing twice. A
// thread with no copy left goes, with the bare records left in it, as
// applyPruned's do.
export const writePruned = (writes: PruneWrites, now: number): Promise<void> =>
    inTransaction('readwrite', async (store, threads, _stretches, posts, totals) => {
        await readEach<KeptComment>(store, writes.comments, kept => {
            if (kept.removedAt && !kept.deletedAt) markLapsed(store, kept, now)
        })
        await readEach<KeptPost>(posts, writes.posts, kept => {
            if (kept.removedAt) markLapsed(posts, kept, now)
        })
        for (const post of writes.threads) {
            const thread: KeptThread | undefined = await request(threads.get(post))
            const records = (await request(store.index(BY_POST).getAll(post))) as KeptComment[]
            const count = records.filter(kept => !kept.deletedAt).length
            if (!count) {
                for (const kept of records) store.delete(kept.id)
                if (thread) threads.delete(post)
                continue
            }
            const bytes = records.reduce((sum, kept) => sum + kept.bytes, 0)
            if (thread && (thread.count !== count || thread.bytes !== bytes)) threads.put({ ...thread, count, bytes })
        }
        if (writes.postTotals) totals.put(await countPosts(posts), POST_TOTALS)
    })

// Keeps a transaction open, a read at a time, until `done` settles, so what
// it waits on before it commits needn't be a request of its own. Gives up
// after HOLD_READS, committing then all the same.
const HOLD_READS = 10_000
const holdOpen = async (store: IDBObjectStore, done: Promise<unknown>) => {
    let settled = false
    done.then(
        () => (settled = true),
        () => (settled = true),
    )
    for (let reads = 0; !settled && reads < HOLD_READS; reads++) await request(store.get(''))
}

// Comments and posts not seen for days go, but known removals (removedAt set),
// which have no time limit, and the bare records holding one up. Known
// removals have a share of the space of their own inside capBytes
// (removalsBytes): over it, the oldest removal goes first, comments and posts
// in one order, until they fit (the user, 12-11: "Removed copies stay until
// their share of space fills. Then the oldest removal goes first."). Then,
// over capBytes: first the copies kept only while watching their author,
// which no one here read, not known removed, comments and posts in one
// order, the longest unseen first (Step 4's store), read by the author index
// for the people watched, paused ones too, named in any case, as stopping a
// watch forgets theirs, so with no one watched it reads nothing; then the posts
// only glimpsed on a community's hot, top or rising, never read on their
// thread or its new posts and not known removed, the longest unseen first,
// so neither ever pushes out a thread; then whole threads, by their last
// visit, and the other posts not known removed, by when they were last seen,
// in one order, the oldest first, until the rest fit. A thread's known
// removals and the bare records holding one up stay, and so does its record,
// whose title the removals page shows, counting only them. On a full disk
// (removalsToo) the known removals go too, the oldest first, once nothing
// else is left to go. A known removal found where 0.0.6.1's pruning let its
// copy go, past the days or reached over capBytes in a thread or with the
// posts, is marked lapsed (lapsedAt), once, so its weekly reads end as they
// did with the copy (0.0.6.2's fix-round review, 12-11). A community's
// comment-page stretches read longer ago than the days go too. Counts
// comments and posts apart, a removal gone with those that went for space.
// The known removals are read once, a batch at a time, for their share, and
// passed by their ids after that, so a prune makes no more requests for
// keeping more of them, but a write to mark each lapsed, once: a thread
// holding only them is passed unread, but for those not yet marked when it's
// reached, and one is read only when its other copies go. Copies past the
// days are read a batch at a time too, and of them only the bare records are
// held, to find those holding a removal up. On a full disk it only deletes,
// as 0.0.6.1's room-making did, since Chrome and Edge refuse a commit whose
// writes don't fit in the room left, and returns the marks, counts and
// totals it would have written (PruneWrites) for writePruned to write once
// its deletes have made room (0.0.6.2's third fix-round review, 12-12).
export const pruneArchive = (
    days: number,
    capBytes: number,
    now: number,
    watched: string[] = [],
    {
        removalsBytes = Infinity,
        removalsToo = false,
        beforeCommit,
    }: {
        removalsBytes?: number
        removalsToo?: boolean
        // On a full disk, given what's left to write before the deletes go in
        beforeCommit?: (writes: PruneWrites) => Promise<unknown>
    } = {},
): Promise<Pruned> =>
    inTransaction('readwrite', async (store, threads, stretches, posts, totals) => {
        const since = now - days * DAY_MS
        // On a full disk it only deletes, what it would write held for
        // writePruned (PruneWrites)
        const held = removalsToo
        await walk(stretches.openCursor(), cursor => {
            const kept = cursor.value as KeptStretches
            if (kept.latest.readAt < since) cursor.delete()
            // A write, left on a full disk to the next prune
            else if (!held && kept.before && kept.before.readAt < since)
                cursor.update({ community: kept.community, latest: kept.latest })
        })
        // What a full disk's prune holds back: the marks, each thread's
        // change of count and bytes, which the walk counts in as it goes, and
        // the size of the posts gone, which their totals still count
        const marks = { comments: new Set<string>(), posts: new Set<string>() }
        const heldThreads = new Map<string, Totals>()
        let postsHeld = false
        let postBytesHeld = 0
        const lapse: Lapse = (kind, kept) => {
            if (kept.lapsedAt) return
            if (held) marks[kind].add(kept.id)
            else markLapsed(kind === 'posts' ? posts : store, kept, now)
        }
        const changes = new Map<string, ThreadChange>()
        let bySize = 0
        let postsBySize = 0
        // Posts deleted that the posts' totals still count
        let postsGone = 0
        let postBytesGone = 0
        const postGone = (bytes: number) => {
            postsGone++
            postBytesGone += bytes
        }
        const takeFromPostTotals = async () => {
            if (!held) await addToPostTotals(totals, -postsGone, -postBytesGone)
            else if (postsGone) {
                postsHeld = true
                postBytesHeld += postBytesGone
            }
            postsGone = 0
            postBytesGone = 0
        }
        // Pruning's changes to the threads (applyPruned), or on a full disk
        // held, but for a thread left with no copies, which goes with its bare
        // records all the same
        const settle = async (changes: Map<string, ThreadChange>) => {
            if (!held) return applyPruned(store, threads, changes)
            for (const [post, change] of changes) {
                const thread: KeptThread | undefined = await request(threads.get(post))
                const was = heldThreads.get(post) || { count: 0, bytes: 0 }
                const count = was.count + change.count
                heldThreads.set(post, { count, bytes: was.bytes + change.bytes })
                if ((thread?.count || 0) + count > 0) continue
                for (const kept of (await request(store.index(BY_POST).getAll(post))) as KeptComment[]) {
                    if (kept.deletedAt) store.delete(kept.id)
                }
                threads.delete(post)
                heldThreads.delete(post)
            }
        }
        // The threads, the oldest visit first, with what's held counted in
        const byVisit = async () =>
            ((await request(threads.index(BY_LAST_VISIT).getAll())) as KeptThread[]).map(thread => {
                const was = heldThreads.get(thread.post)
                if (!was) return thread
                return { ...thread, count: thread.count + was.count, bytes: Math.max(0, thread.bytes + was.bytes) }
            })
        // A known removal going, over their share or on a full disk
        const dropRemoval = ({ id, post, bytes }: Removal) => {
            if (post === undefined) {
                posts.delete(id)
                marks.posts.delete(id)
                postGone(bytes)
                postsBySize++
            } else {
                store.delete(id)
                marks.comments.delete(id)
                addChange(changes, post, { count: -1, bytes: -bytes })
                bySize++
            }
        }
        const allRemovals = await removalsByAge(store, posts, since, lapse)
        let removalBytes = allRemovals.reduce((sum, removal) => sum + removal.bytes, 0)
        let overShare = 0
        while (overShare < allRemovals.length && removalBytes > removalsBytes) {
            removalBytes -= allRemovals[overShare].bytes
            dropRemoval(allRemovals[overShare++])
        }
        const removals = allRemovals.slice(overShare)
        // Those left by id, each thread's count of them, and each thread's not
        // yet marked lapsed
        const removalIds = new Set(removals.map(removal => removal.id))
        const removedIn = new Map<string, number>()
        const unlapsedIn = new Map<string, string[]>()
        for (const { id, post, lapsed } of removals) {
            if (post === undefined) continue
            removedIn.set(post, (removedIn.get(post) || 0) + 1)
            if (lapsed) continue
            const ids = unlapsedIn.get(post)
            if (ids) ids.push(id)
            else unlapsedIn.set(post, [id])
        }
        // Past the days, by id: the known removals passed unread, and the rest
        // read a batch at a time to go, the bare records last, but those
        // holding a removal up
        const pastDays = IDBKeyRange.upperBound(since, true)
        const unseen = async (index: IDBIndex) =>
            ((await request(index.getAllKeys(pastDays))) as string[]).filter(id => !removalIds.has(id))
        let byAge = 0
        const bare: KeptComment[] = []
        await readEach<KeptComment>(store, await unseen(store.index(BY_LAST_SEEN)), kept => {
            if (kept.deletedAt) {
                bare.push(kept)
                return
            }
            store.delete(kept.id)
            addChange(changes, kept.post, { count: -1, bytes: -kept.bytes })
            byAge++
        })
        const holding = await holdingUp(store, bare, removals)
        for (const kept of bare) {
            if (holding.has(kept.id)) continue
            store.delete(kept.id)
            // A bare record was never counted
            addChange(changes, kept.post, { count: 0, bytes: -kept.bytes })
        }
        await settle(changes)
        changes.clear()
        let postsByAge = 0
        await readEach<KeptPost>(posts, await unseen(posts.index(BY_LAST_SEEN)), kept => {
            posts.delete(kept.id)
            postGone(kept.bytes)
            postsByAge++
        })
        await takeFromPostTotals()
        let threadsByVisit = await byVisit()
        let bytes =
            threadsByVisit.reduce((sum, t) => sum + t.bytes, 0) +
            Math.max(0, (await postTotals(totals)).bytes - postBytesHeld)
        if (bytes > capBytes && watched.length) {
            // Only what's needed of each, to order them
            const watchOnly: { id: string; post?: string; lastSeen: number; bytes: number }[] = []
            for (const author of new Set(watched.map(name => name.toLowerCase()))) {
                for (const kept of (await request(
                    store.index(BY_AUTHOR_CREATED).getAll(authorRange(author)),
                )) as KeptComment[]) {
                    if (kept.profileOnly !== 'watch' || kept.removedAt || kept.deletedAt) continue
                    watchOnly.push({ id: kept.id, post: kept.post, lastSeen: kept.lastSeen, bytes: kept.bytes })
                }
                for (const kept of (await request(
                    posts.index(BY_AUTHOR_CREATED).getAll(authorRange(author)),
                )) as KeptPost[]) {
                    if (kept.profileOnly !== 'watch' || kept.removedAt) continue
                    watchOnly.push({ id: kept.id, lastSeen: kept.lastSeen, bytes: kept.bytes })
                }
            }
            const changes = new Map<string, ThreadChange>()
            for (const kept of watchOnly.sort((a, b) => a.lastSeen - b.lastSeen)) {
                if (bytes <= capBytes) break
                bytes -= kept.bytes
                if (kept.post === undefined) {
                    posts.delete(kept.id)
                    postGone(kept.bytes)
                    postsBySize++
                } else {
                    store.delete(kept.id)
                    addChange(changes, kept.post, { count: -1, bytes: -kept.bytes })
                    bySize++
                }
            }
            if (changes.size) {
                await settle(changes)
                threadsByVisit = await byVisit()
            }
        }
        const dropPost = (kept: KeptPost) => {
            posts.delete(kept.id)
            postGone(kept.bytes)
            postsBySize++
            bytes -= kept.bytes
        }
        if (bytes > capBytes) {
            await eachInOrder<KeptPost>(
                posts.index(BY_LAST_SEEN),
                kept => kept.lastSeen,
                kept => {
                    if (kept.glimpsed && !removalIds.has(kept.id)) dropPost(kept)
                    return bytes > capBytes
                },
            )
        }
        // Each thread as it's reached, the oldest visit first: one with no
        // known removals goes whole, as 0.0.6.1's did; of one with removals,
        // only what doesn't stay goes, and its removals, which 0.0.6.1 let go
        // with it, are marked lapsed
        let next = 0
        const threadsUntil = async (time: number) => {
            while (bytes > capBytes && next < threadsByVisit.length && threadsByVisit[next].lastVisit <= time) {
                const thread = threadsByVisit[next++]
                const removed = removedIn.get(thread.post) || 0
                if (!removed) {
                    for (const id of (await request(store.index(BY_POST).getAllKeys(thread.post))) as string[]) {
                        store.delete(id)
                    }
                    threads.delete(thread.post)
                    heldThreads.delete(thread.post)
                    bySize += thread.count
                    bytes -= thread.bytes
                    continue
                }
                // Holding only its removals: nothing of it goes for space, and
                // a bare record left over goes by its days
                if (thread.count <= removed) {
                    const ids = unlapsedIn.get(thread.post) || []
                    if (held) for (const id of ids) marks.comments.add(id)
                    else await readEach<KeptComment>(store, ids, kept => lapse('comments', kept))
                    continue
                }
                const records = (await request(store.index(BY_POST).getAll(thread.post))) as KeptComment[]
                const stays = heldIn(records)
                for (const kept of records) if (kept.removedAt && !kept.deletedAt) lapse('comments', kept)
                // What stays of it frees nothing
                const freed = thread.bytes - stays.bytes
                if (freed <= 0) continue
                for (const kept of records) if (!stays.ids.has(kept.id)) store.delete(kept.id)
                // What stays keeps the thread's record, counting only it
                addChange(changes, thread.post, {
                    count: stays.count - thread.count,
                    bytes: stays.bytes - thread.bytes,
                })
                bySize += Math.max(0, thread.count - stays.count)
                bytes -= freed
            }
        }
        if (bytes > capBytes) {
            await eachInOrder<KeptPost>(
                posts.index(BY_LAST_SEEN),
                kept => kept.lastSeen,
                async kept => {
                    await threadsUntil(kept.lastSeen)
                    if (bytes <= capBytes) return false
                    // A known removal stays, marked lapsed, where 0.0.6.1's went
                    if (removalIds.has(kept.id)) lapse('posts', kept)
                    else dropPost(kept)
                    return bytes > capBytes
                },
            )
            await threadsUntil(Infinity)
        }
        if (removalsToo) {
            for (const removal of removals) {
                if (bytes <= capBytes) break
                bytes -= removal.bytes
                dropRemoval(removal)
            }
        }
        await settle(changes)
        await takeFromPostTotals()
        const counts = { byAge, bySize, postsByAge, postsBySize }
        if (!held) return counts
        const writes: PruneWrites = {
            comments: [...marks.comments],
            posts: [...marks.posts],
            threads: [...heldThreads].filter(([, { count, bytes }]) => count || bytes).map(([post]) => post),
            ...(postsHeld ? { postTotals: true } : {}),
        }
        // Kept before the deletes go in, so that neither the second
        // transaction refused nor the worker stopping between the two loses
        // a mark
        if (beforeCommit) await holdOpen(store, beforeCommit(writes))
        return { ...counts, writes }
    })
