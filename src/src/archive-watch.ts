// Watching (Step 4's "Watching" of SUBREDDIT-REMOVALS-PLAN-2026-12.md): a
// watched person's newest comments and posts, read in the background from
// Reddit's JSON listings of them, comments.json and submitted.json sorted new,
// walked as monitoring's second-account lookup walks the user's own
// (viewer-lookup.ts walkListing), with whichever account's fetch is given, a
// page after the first only while the pages so far are newer than 2 days.
// What they list live is kept as a profile page keeps it, with its parent and
// its words as Reddit rendered them, marked kept only while watching where no
// page read it (archive-store.ts keepComments, keepPosts). What they no longer
// list within the 2 days is a check's to decide (archive-store.ts watchGaps),
// as on a profile tab sorted new, with the read's time as the page's. What
// the JSON says that a page doesn't is acted on: a post's removed_by_category,
// and words their author's edit erased. Nothing is drawn, nothing is kept from
// a moderator's view of an item (K2), and an item that reads "[unavailable]"
// (a block between the reading account and the person) is neither kept nor
// judged; in a read by the person's own login it pauses the watch, and while
// the second account reads, the login reads their comments' first page once
// a day for that (readDue, Step 4's "Blocks"). Reddit's own stand-in, as a
// comment's words or a post's title or text, is Reddit's removal of it, under
// the edit rule ("Reddit's own removals"). Its log lines name no one.
import browser from 'webextension-polyfill'
import {
    createNotification,
    isErasedText,
    isRedditRemovalText,
    isRemovedInModView,
    isViewerBlockedItem,
    PRODUCT_NAME,
    VIEWER_BLOCKED,
} from './common'
import { consoleOnly, dlog } from './diaglog'
import { BLOCK_PAGE_ERROR, FetchJson, ViewerListing, walkListing } from './viewer-lookup'
import { isViewerConnecting } from './viewer'
import { isCycleInFlight } from './monitoring'
import { MECHANISM_ARCHIVE_WATCH } from './news'
import { extraCap, extraReadsWait, isFresh, isMechanismDisabled, noteRateLimited, readLocal } from './request-gates'
import { messageRedditTabs } from './www-fetcher'
import {
    ARCHIVE_CHANGED,
    ARCHIVE_DROPPED,
    ARCHIVE_FORGOTTEN,
    ARCHIVE_TEXT_GONE,
    dueForCheck,
    EDITED_UNTIMED,
    isExternalLink,
    MAX_KEPT_HTML,
    MAX_WATCHED,
    MAX_KEPT_POST_HTML,
    NOT_EDITED,
    PageComment,
    PagePost,
    ProfileKind,
    QueuedChecks,
    RedditPostMark,
    WATCH_CHECKS_PER_TAB,
    WATCH_NOTICE,
    WatchedPerson,
    watchNoticeText,
} from './archive-messages'
import {
    dropPost,
    forgetCopies,
    keepComments,
    keepPosts,
    keptOfAuthor,
    keptPostsOf,
    knownRemovalsOf,
    showPost,
    showWatchRedditPosts,
    watchGaps,
} from './archive-store'
import {
    checksOff,
    checkWatched,
    currentSettings,
    dropAndTell,
    forgetQueuedChecks,
    inTurn,
    isPageComment,
    isPagePost,
    isTitle,
    keepUnderCap,
    lapsingIds,
    readQueuedChecks,
    readWatched,
    wantedSince,
    watchedNamed,
    watchMarks,
    watchRedditMarks,
    writeQueuedChecks,
    writeWatched,
} from './archive-background'
import {
    awaitReadGap,
    hasBrowserLogin,
    inReadTurn,
    loginWatchReader,
    noteRead,
    watchReader,
    WatchReader,
} from './archive-check'

const DAY_MS = 24 * 60 * 60 * 1000
// How far back a read reaches and judges (W-d)
export const WATCH_BACK_MS = 2 * DAY_MS

// --- Words ---

// Reddit's rendered words in its JSON: a comment's body_html is
// <div class="md">…</div>, and a post's selftext_html the same between
// <!-- SC_OFF --> and <!-- SC_ON --> (Phase 0 saves 74 and 75), which a fixed
// pattern takes off. Anything else is kept as it came: every drawing keeps
// only what markdown makes (dom-helpers.ts setRedditHTML).
const RENDERED = /^\s*(?:<!-- SC_OFF -->)?\s*<div class="md">([\s\S]*)<\/div>\s*(?:<!-- SC_ON -->)?\s*$/
const escaped = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
// The words to keep, past cap their markdown source as plain text, in one
// paragraph, as a page keeps words too long (dom-helpers.ts keptCommentText,
// whose squashing turns a no-break space into a space too); or none, where
// even that is too long
export const wordsOfJson = (html: unknown, source: unknown, cap: number): string | undefined => {
    if (typeof html !== 'string') return undefined
    const words = (RENDERED.exec(html)?.[1] ?? html).trim()
    if (words.length <= cap) return words
    const plain = String(source ?? '').replace(/\s+/g, ' ')
    const text = `<p>${escaped(plain.trim())}</p>`
    return text.length <= cap ? text : undefined
}

// --- What a listing shows ---

// What a watched person's listing shows of one of their items: read live,
// with its thread's title for a comment; a post's mark, removed by
// moderators ("moderator") or otherwise gone ("held", as Reddit's banner
// alone), or deleted by its author ("deleted" or "author"); a comment's words
// their author's edit erased ("deleted"); Reddit's own stand-in, its mark
// ('reddit'): a comment's the edit the listing gives, a post's that and
// whether its title is the stand-in; "[unavailable]", a block between the
// reading account and the person; or nothing to keep or change ('listed'): a
// moderator's view (K2), an item of anyone else, or one that can't be read
export type Shown<T, Mark = never> =
    | { kind: 'live'; record: T; title?: string }
    | { kind: 'reddit'; mark: Mark }
    | { kind: 'removed' | 'held' | 'deleted' | 'unavailable' | 'listed' }
const LISTED = { kind: 'listed' } as const

const theirs = (item: any, owner: string) =>
    typeof item?.author === 'string' && item.author.toLowerCase() === owner.toLowerCase()
// An item as Reddit shows it across a block between the reader and its
// author: "[unavailable]" in its author, words or title (Step 4's "Blocks";
// common.ts isViewerBlockedItem, and a post's title)
const shownBlocked = (item: any) => isViewerBlockedItem(item) || item?.title === VIEWER_BLOCKED
const createdOf = (item: any) => {
    const created = Math.round(Number(item.created_utc) * 1000)
    return created > 0 && Number.isSafeInteger(created) ? created : 0
}
const scoreOf = (item: any) =>
    item.score_hidden !== true && Number.isSafeInteger(item.score) ? { score: item.score as number } : {}
const squash = (text: unknown) => (typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '')
// The edit Reddit's JSON gives of an item's words (edited): none (false), or
// when, in seconds. Anything else, true included, is an edit given no time,
// past the edit rule, so a shape not seen never shows words an author's edit
// erased.
export const editOfJson = (item: any) => {
    if (item.edited === false) return NOT_EDITED
    const at = Math.round(Number(item.edited) * 1000)
    return typeof item.edited === 'number' && at > 0 && Number.isSafeInteger(at) ? at : EDITED_UNTIMED
}

// A comment of the person's comments listing. Its words reading Reddit's own
// stand-in, its author kept, are Reddit's removal of it, under the edit rule,
// which alone tells them from an author's edit here ("Reddit's mark", Step
// 4's JSON), never words; "[deleted]" or "[removed]" in them is its author's
// erasure, as on a page (archive-words.ts isErased), since a comment removed
// by moderators or deleted isn't listed to anyone else
export const commentOfJson = (item: any, owner: string, seen: number): Shown<PageComment, number> => {
    if (isRemovedInModView(item ?? {})) return LISTED
    if (shownBlocked(item)) return { kind: 'unavailable' }
    if (!theirs(item, owner)) return LISTED
    const body = squash(item.body)
    if (!body) return LISTED
    if (isRedditRemovalText(body)) return { kind: 'reddit', mark: editOfJson(item) }
    if (isErasedText(body)) return { kind: 'deleted' }
    const html = wordsOfJson(item.body_html, item.body, MAX_KEPT_HTML)
    if (html === undefined) return LISTED
    const record = {
        id: item.name,
        post: item.link_id,
        parent: item.parent_id,
        subreddit: item.subreddit,
        author: item.author,
        created: createdOf(item),
        ...scoreOf(item),
        html,
        seen,
    }
    if (!isPageComment(record) || !record.created) return LISTED
    const title = squash(item.link_title)
    return { kind: 'live', record, ...(isTitle(title) && { title }) }
}

// A post of the person's posts listing. Its author's deletion
// (removed_by_category "deleted" or "author") wins, whatever else it shows
// (held low 125). Reddit's own stand-in, its author kept, is Reddit's removal
// of it, whatever else removed_by_category says, as Reddit's mark wins within
// one read: as its title, whatever its edits, and as its text alone, under
// the edit rule, the edit the listing gives deciding its kept text either
// way ("Reddit's mark"). Otherwise removed_by_category, set, says it isn't
// live. "[removed]" or "[deleted]" for its text with none set is a shape not
// seen, which says nothing: never words, and never a live read, which would
// clear a removal (archive-store.ts keepPosts)
export const postOfJson = (item: any, owner: string, seen: number): Shown<PagePost, RedditPostMark> => {
    if (isRemovedInModView(item ?? {})) return LISTED
    if (shownBlocked(item)) return { kind: 'unavailable' }
    if (!theirs(item, owner)) return LISTED
    const category = item.removed_by_category
    if (category === 'deleted' || category === 'author') return { kind: 'deleted' }
    const title = squash(item.title)
    const text = squash(item.selftext)
    if (isRedditRemovalText(title)) return { kind: 'reddit', mark: { edited: editOfJson(item), title: true } }
    if (isRedditRemovalText(text)) return { kind: 'reddit', mark: { edited: editOfJson(item), title: false } }
    if (category === 'moderator') return { kind: 'removed' }
    if (category) return { kind: 'held' }
    if (!isTitle(title) || isErasedText(text)) return LISTED
    const record = {
        id: item.name,
        subreddit: item.subreddit,
        author: item.author,
        created: createdOf(item),
        title,
        html: item.selftext_html ? (wordsOfJson(item.selftext_html, item.selftext, MAX_KEPT_POST_HTML) ?? '') : '',
        ...(isExternalLink(item.url) && { link: item.url as string }),
        ...scoreOf(item),
        seen,
    }
    return isPagePost(record) && record.created ? { kind: 'live', record } : LISTED
}

// --- A read ---

const ID = /^t1_[a-z0-9]{1,20}$/
const POST = /^t3_[a-z0-9]{1,20}$/

export interface PersonRead {
    // Where a tab's first page got no listing, which ends the read with
    // nothing kept: its status (0 for none) and why
    failed?: { tab: ProfileKind; status: number; error: string }
    // How many items the two tabs listed, and how many of them read
    // "[unavailable]"
    listed: number
    unavailable: number
    // Whether anything listed could be judged: something not "[unavailable]"
    judged: boolean
    kept: number
    // Copies this read found removed, which nothing found before: posts by
    // their mark, and posts and comments under Reddit's own stand-in
    removed: string[]
    // How many copies its author's deletion took, an erasure Reddit's
    // stand-in past the edit rule shows included
    dropped: number
    // Kept items no longer listed within the read's stretch, each due a check
    // (dueForCheck), newest first in each tab: each one a check may find removed
    missing: { id: string; post: string; subreddit: string }[]
    // An ask of the read's found the archive off, or turned off or cleared
    // since the read began, or the person not watched or paused (or, in a try
    // of someone paused, no longer paused as they were), so that turn did
    // nothing: a read that counts for nothing. A later turn asks again, and
    // does its part if the answer is yes again (the person watched again, say;
    // held low S4e1-7).
    off?: true
    // What the read listed says Reddit isn't showing them to the watcher, as
    // its caller judges (Step 4's "Blocks"): nothing from it was kept or
    // judged. With failed, their comments said so before their posts failed.
    blocked?: true
}

// Where a tab's stretch starts: 2 days before the read, or, where Reddit's
// listing goes on past the oldest item read and that one is newer, just after
// it, as a page's stretch starts just after its oldest card's second
// (findings 82 and 83). Undefined where no item read says when it was made.
const stretchFrom = (walk: ViewerListing, readAt: number): number | undefined => {
    const back = readAt - WATCH_BACK_MS
    if (walk.floor === 0) return back
    if (walk.oldest === undefined) return undefined
    return Math.max(back, Math.floor(walk.oldest / 1000) * 1000 + 1000)
}

// One read of a watched person, by the account the fetch reads as: their
// comments, then their posts, within the pages the hour has left for
// watching, each tab's first page always (a round starts one only with 2
// left), a later page of their comments only while one is left for their
// posts after it. A tab whose first page gets no listing ends it, with
// nothing kept or judged. With the archive off, or the person not watched or
// paused, it reads nothing. After the walk it asks again, and then inside
// each store turn, which does nothing while the archive is off or has been
// cleared since the read began, or the person isn't watched or is paused, as
// a stop deletes their copies kept only while watching in a turn of its own.
// Where blockedBy says what the walk listed shows a block, nothing is kept or
// judged (Step 4's "Blocks"). With resume, it's a try of someone paused, read
// while they stay so: once both tabs have come, showing no block and listing
// anything, resume takes the pause off, and only then is anything kept or
// judged.
export const readPerson = async (
    name: string,
    fetchJson: FetchJson,
    readAt = Date.now(),
    pagesLeft = Infinity,
    blockedBy?: (walks: Record<ProfileKind, ViewerListing>) => boolean,
    resume?: () => Promise<boolean>,
): Promise<PersonRead> => {
    const stillWanted = wantedSince((await currentSettings()).resetAt)
    const read: PersonRead = { listed: 0, unavailable: 0, judged: false, kept: 0, removed: [], dropped: 0, missing: [] }
    const key = name.toLowerCase()
    let paused = !!resume
    const wanted = async () => {
        const marks = await watchMarks()
        if ((await stillWanted()) && marks.watched.has(key) && marks.paused.has(key) === paused) return true
        read.off = true
        return false
    }
    if (!(await wanted())) return read
    let pages = 0
    const counted: FetchJson = url => {
        pages++
        return fetchJson(url)
    }
    // A later page after this one: the comments' only with another left for
    // the posts' first
    const goOn = (after: number) => (walked: ViewerListing) =>
        (walked.oldest ?? 0) > readAt - WATCH_BACK_MS && pagesLeft - pages >= after
    const walks = {} as Record<ProfileKind, ViewerListing>
    for (const [kind, tab] of [
        ['comments', 'comments'],
        ['posts', 'submitted'],
    ] as const) {
        const walk = await walkListing(counted, name, tab, goOn(kind === 'comments' ? 2 : 1))
        if (walk.error !== undefined) {
            dlog('feed', `[reveddit] personal archive: a watch read's ${tab} listing failed: ${walk.error}`)
            return {
                ...read,
                failed: { tab: kind, status: walk.status ?? 0, error: walk.error },
                ...(walks.comments && blockedBy?.(walks) && { blocked: true as const }),
            }
        }
        walks[kind] = walk
    }
    if (!(await wanted())) return read
    if (blockedBy?.(walks)) return { ...read, blocked: true }
    const comments = [...walks.comments.items].filter(([id]) => ID.test(id))
    const posts = [...walks.posts.items].filter(([id]) => POST.test(id))
    const shownComments = comments.map(([id, item]) => [id, commentOfJson(item, name, readAt)] as const)
    const shownPosts = posts.map(([id, item]) => [id, postOfJson(item, name, readAt)] as const)
    const all = [...shownComments, ...shownPosts]
    read.listed = all.length
    read.unavailable = all.filter(([, shown]) => shown.kind === 'unavailable').length
    read.judged = read.listed > read.unavailable
    if (resume && read.listed) {
        if (!(await resume())) return { ...read, off: true }
        paused = false
    }

    const live = <T, Mark>(shown: Shown<T, Mark>[]) =>
        shown.flatMap(one => (one.kind === 'live' ? [one as { record: T; title?: string }] : []))
    const liveComments = live(shownComments.map(([, shown]) => shown))
    const livePosts = live(shownPosts.map(([, shown]) => shown))
    const isMarked = (kind: string) => kind === 'removed' || kind === 'held'
    const marked = new Map(shownPosts.flatMap(([id, { kind }]) => (isMarked(kind) ? [[id, kind]] : [])))
    const deletedPosts = shownPosts.filter(([, shown]) => shown.kind === 'deleted').map(([id]) => id)
    const erased = shownComments.filter(([, shown]) => shown.kind === 'deleted').map(([id]) => id)
    // Reddit's own stand-in, each with the mark the listing gives
    const redditComments: Record<string, number> = {}
    for (const [id, shown] of shownComments) if (shown.kind === 'reddit') redditComments[id] = shown.mark
    const redditPosts: Record<string, RedditPostMark> = {}
    for (const [id, shown] of shownPosts) if (shown.kind === 'reddit') redditPosts[id] = shown.mark

    if (liveComments.length || livePosts.length) {
        read.kept = await inTurn(async () => {
            if (!(await wanted())) return 0
            const marks = await watchMarks()
            const titles = new Map(liveComments.flatMap(({ record, title }) => (title ? [[record.post, title]] : [])))
            const comments = liveComments.map(({ record }) => record)
            const posts = livePosts.map(({ record }) => record)
            const kept = comments.length ? await keepComments(comments, titles, 'watch', marks) : 0
            return kept + (posts.length ? await keepPosts(posts, 'watch', marks) : 0)
        })
        await inTurn(() => keepUnderCap(Date.now()))
    }
    if (marked.size) {
        read.removed = await inTurn(async () => {
            if (!(await wanted())) return []
            const known = new Map((await keptPostsOf(name, [...marked.keys()])).map(kept => [kept.id, kept.removedAt]))
            const found: string[] = []
            for (const [id, kind] of marked) {
                if (!known.has(id)) continue
                await showPost(id, kind === 'removed', readAt, 'listing')
                if (kind === 'removed' && !known.get(id)) found.push(id)
            }
            return found
        })
    }
    const droppedPosts: string[] = []
    for (const id of deletedPosts) {
        const dropped = await inTurn(async () => ((await wanted()) ? dropPost(id) : undefined))
        if (dropped === undefined) break
        if (dropped) droppedPosts.push(id)
    }
    if (droppedPosts.length) messageRedditTabs({ action: ARCHIVE_DROPPED, ids: droppedPosts })
    read.dropped = droppedPosts.length
    if (erased.length) {
        const byPost = new Map<string, string[]>()
        for (const id of erased) {
            const post = walks.comments.items.get(id)?.link_id
            if (POST.test(post)) byPost.set(post, [...(byPost.get(post) || []), id])
        }
        if (byPost.size) read.dropped += await dropAndTell([...byPost], wanted)
    }
    // Reddit's own removals: its posts weighed as a page's cards are, its
    // comments as a profile page's, how 'listing' as the listing showed them
    if (Object.keys(redditPosts).length) {
        const weighed = await inTurn(async () =>
            (await wanted()) ? showWatchRedditPosts(name, redditPosts, readAt) : undefined,
        )
        if (weighed) {
            read.removed.push(...weighed.found)
            read.dropped += weighed.dropped.length
            if (weighed.dropped.length) messageRedditTabs({ action: ARCHIVE_DROPPED, ids: weighed.dropped })
            if (weighed.textGone.length) messageRedditTabs({ action: ARCHIVE_TEXT_GONE, ids: weighed.textGone })
        }
    }
    if (Object.keys(redditComments).length) {
        const weighed = await watchRedditMarks(name, redditComments, readAt, wanted)
        if (weighed) {
            read.removed.push(...weighed.found)
            read.dropped += weighed.dropped
        }
    }

    if (read.judged && (await wanted())) {
        for (const kind of ['comments', 'posts'] as const) {
            const from = stretchFrom(walks[kind], readAt)
            if (from === undefined) continue
            const listed = (kind === 'comments' ? comments : posts).map(([id]) => id)
            const gaps = await inTurn(async () =>
                (await wanted()) ? watchGaps(name, kind, listed, from, readAt) : undefined,
            )
            if (!gaps) {
                read.missing = []
                break
            }
            read.missing.push(
                ...gaps.map(kept => ({
                    id: kept.id,
                    post: 'post' in kept ? kept.post : kept.id,
                    subreddit: kept.subreddit,
                })),
            )
        }
    }
    dlog(
        'feed',
        `[reveddit] personal archive: a watch read listed ${read.listed} (${read.unavailable} [unavailable]), ` +
            `kept ${read.kept}, found ${read.removed.length} removed and ${read.dropped} deleted, ` +
            `${read.missing.length} missing` +
            (read.judged ? '' : ', nothing to judge') +
            (read.off ? ', off: the archive off, or the person not watched or paused' : ''),
    )
    return read
}

// --- Rounds (Step 4's "Reads", "Budget", "Blocks" and "When Reddit stops showing them") ---

const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS
// The round's alarm, every 15 minutes while rounds read someone (isRead) with
// the archive on (background.ts)
export const WATCH_ALARM = 'archive-watch'
const ROUND_MINUTES = 15
// Each person is due 6 hours after their last read
export const WATCH_DUE_MS = 6 * HOUR_MS
// And someone paused with their copies staying, a day after each try that
// still finds them not listed
const TRY_AGAIN_MS = DAY_MS
// At most 6 reads an hour for everyone watched (W-d), each read's time kept in
// local storage, so a stopped worker or browser keeps the count (held low 53);
// 3 while the extras' caps are halved, for a day after one of them met a 429
// (request-gates.ts extrasHalved)
export const WATCH_READS_PER_HOUR = 6
export const WATCH_READS_KEY = 'archive_watch_reads'
// The refused reads in a row, when the last came and whose they were, in
// local storage too: the next round waits twice as long after each, from 15
// minutes, 6 hours at most, and reads anyone else due before those people
export const WATCH_BACKOFF_KEY = 'archive_watch_backoff'
const MOST_REFUSED = 5
const LONGEST_WAIT_MS = 6 * HOUR_MS
// An alarm may ring a little early: a person due, or a wait over, within a
// minute counts
const EARLY_MS = MINUTE_MS
// Reads in a row that can't be judged, which pause the person
const UNJUDGED_PAUSE = 4
const DEV_DISABLE_ARCHIVE_WATCH_KEY = 'dev_disable_archive_watch'

// Chrome's incognito copy, whose storage is this one's: it sets no alarm and
// reads no one
const isIncognitoCopy = () => !!(globalThis as any).chrome?.extension?.inIncognitoContext

// Whether rounds read a person: anyone watched and not paused, and someone
// paused with their copies staying, to find whether Reddit lists them again,
// so an answer it gave everyone ends no watch (the user, 12-16). Never someone
// paused at a block, nor by 0.0.6.1, whose entry doesn't say why: those wait
// to be started again by hand.
const isRead = (person: WatchedPerson) => !person.paused || !!person.copiesStay

// The round's alarm: set while the archive is on and rounds read someone, and
// cleared otherwise; one already set keeps its time
export const syncWatchAlarm = async () => {
    if (isIncognitoCopy()) return
    const wanted = (await currentSettings()).on && (await readWatched()).some(isRead)
    const alarm = await new Promise(resolve => chrome.alarms.get(WATCH_ALARM, resolve))
    if (wanted && !alarm) chrome.alarms.create(WATCH_ALARM, { delayInMinutes: 1, periodInMinutes: ROUND_MINUTES })
    if (!wanted && alarm) chrome.alarms.clear(WATCH_ALARM)
}

// Each read's time this past hour; one dated ahead of now, by a clock since
// put right, counts for nothing
const readsThisHour = async (now: number): Promise<number[]> => {
    const stored = await readLocal<unknown>(WATCH_READS_KEY, [])
    return (Array.isArray(stored) ? stored : []).map(Number).filter(t => isFresh(t, HOUR_MS, now))
}
const takeRead = async () => {
    const now = Date.now()
    await browser.storage.local.set({ [WATCH_READS_KEY]: [...(await readsThisHour(now)), now] }).catch(() => {})
}
// For checks, the reads they may make, taken at once before the first goes,
// and those no page was read for given back after
const takeReads = async (count: number, at: number) => {
    if (count <= 0) return
    const times = [...(await readsThisHour(at)), ...Array<number>(count).fill(at)]
    await browser.storage.local.set({ [WATCH_READS_KEY]: times }).catch(() => {})
}
const giveBackReads = async (count: number, at: number) => {
    if (count <= 0) return
    const times = await readsThisHour(Date.now())
    for (let given = 0; given < count; given++) {
        const taken = times.lastIndexOf(at)
        if (taken < 0) break
        times.splice(taken, 1)
    }
    await browser.storage.local.set({ [WATCH_READS_KEY]: times }).catch(() => {})
}

// The refused reads in a row, and whose they were, by their names in lower
// case, the one refused longest ago first; dated ahead of now, by a clock
// since put right, they say nothing and are removed, as a check's rest is
// (archive-check.ts)
interface Refused {
    refused: number
    t: number
    who: string[]
}
const refusedSoFar = async (now: number): Promise<Refused | undefined> => {
    const stored: any = await readLocal(WATCH_BACKOFF_KEY, null)
    const refused = Number(stored?.refused)
    const t = Number(stored?.t)
    if (t > now) {
        await browser.storage.local.remove(WATCH_BACKOFF_KEY).catch(() => {})
        return undefined
    }
    const who = Array.isArray(stored?.who) ? stored.who.filter((name: unknown) => typeof name === 'string') : []
    return refused > 0 && t > 0 ? { refused, t, who } : undefined
}
const waitAfter = (refused: number) => Math.min(ROUND_MINUTES * MINUTE_MS * 2 ** refused, LONGEST_WAIT_MS)
const refuse = async (person: WatchedPerson): Promise<number> => {
    const now = Date.now()
    const before = await refusedSoFar(now)
    const refused = Math.min((before?.refused ?? 0) + 1, MOST_REFUSED)
    const name = person.name.toLowerCase()
    const who = [...(before?.who ?? []).filter(other => other !== name), name].slice(-MAX_WATCHED)
    await browser.storage.local.set({ [WATCH_BACKOFF_KEY]: { refused, t: now, who } }).catch(() => {})
    return refused
}
// Reddit answered: rounds go back to every 15 minutes
const answered = async () => {
    if (await readLocal(WATCH_BACKOFF_KEY, null)) await browser.storage.local.remove(WATCH_BACKOFF_KEY).catch(() => {})
}

// Never while a monitoring cycle runs, a second account signs in or Reddit
// limits the extension, nor after a 429 until the person's own posts and
// comments have been read: every watch read is an extra read
// (request-gates.ts extraReadsWait)
const mustWait = async () => isCycleInFlight() || (await isViewerConnecting()) || (await extraReadsWait())

// When a person is due: 6 hours after their last read, or, never read, or read
// at a time ahead of now by a clock since put right, from the watch's start.
// Someone paused is tried as long after the pause, when their next read would
// have come, so one odd answer costs one read; and then when their last try
// put the next (pause), a day on at most.
const dueAt = (person: WatchedPerson, now: number) => {
    if (person.tryAt) return person.tryAt > now + TRY_AGAIN_MS ? person.since : person.tryAt
    const last = person.paused ?? person.readAt
    return last === undefined || last > now ? person.since : last + WATCH_DUE_MS
}
// The person waiting longest of those due whom rounds read: anyone else due
// before those whose reads were refused since a read last answered, and of
// them the one refused longest ago first, so profiles Reddit keeps refusing
// don't keep the rest from being read
const waitingLongest = (people: WatchedPerson[], now: number, refused: string[] = []) => {
    const order = (person: WatchedPerson) => refused.indexOf(person.name.toLowerCase())
    return people
        .filter(person => isRead(person) && dueAt(person, now) <= now + EARLY_MS)
        .sort((a, b) => order(a) - order(b) || dueAt(a, now) - dueAt(b, now))[0] as WatchedPerson | undefined
}
// The day's block read (Step 4's "Blocks"): due with the first read 23 hours
// or more after the last one, so with every fourth while reads go every 6
// hours, and at a watch's start, or where the last is dated ahead of now, by
// a clock since put right, or before the watch began
const BLOCK_READ_EVERY_MS = DAY_MS - HOUR_MS
const blockReadDue = (person: WatchedPerson, now: number) =>
    !person.blockReadAt ||
    person.blockReadAt < person.since ||
    person.blockReadAt > now ||
    now - person.blockReadAt >= BLOCK_READ_EVERY_MS
// Whether the watch read is still the person's: not stopped, paused, or
// stopped and started again meanwhile; or, tried while paused, still so
const isSameWatch = (person: WatchedPerson, people: WatchedPerson[]) => {
    const now = watchedNamed(people, person.name)
    return !!now && now.since === person.since && now.paused === person.paused
}

// --- Telling (Step 4's "Notifications") ---

// One notification of the removals a read, or a round's checks, of a person
// were the first to find, by moderators or by Reddit alike: so each is told
// once, and one a page found first never (held lows 152 and 158). By the name
// as watched, under an id of its own, which the notification log, about the
// person's own posts and comments, leaves out. None with the options' switch
// off, nor once the watch was stopped, paused or started again, or the
// archive turned off or cleared. Its log line names no one.
const tell = async (person: WatchedPerson, removed: string[], stillWanted: () => Promise<boolean>) => {
    const posts = removed.filter(id => POST.test(id)).length
    const comments = removed.filter(id => ID.test(id)).length
    if (!posts && !comments) return
    if (!(await currentSettings()).watchNotify || !(await stillWanted())) return
    const people = await readWatched()
    const watch = watchedNamed(people, person.name)
    if (!watch || !isSameWatch(person, people)) return
    dlog(
        'feed',
        `[reveddit] personal archive: a watch notification, posts removed ${posts}, comments removed ${comments}`,
    )
    // Not waited for: the round goes on whatever the browser does with it
    void createNotification({
        notificationId: `${WATCH_NOTICE}${watch.name}`,
        title: PRODUCT_NAME,
        message: watchNoticeText(watch.name, posts, comments),
    })
}

// --- Checks a read started (Step 4's "Budget": checks a read started first) ---

// A read's checks, in place of those the person's last read started: its
// newest copies due one, at most WATCH_CHECKS_PER_TAB of each tab, as a
// profile page's load starts 3 (Step 4's "Noticing removals on a profile
// page"); none, when it found none. In the store turn that writes the read.
const queueChecks = async (person: WatchedPerson, missing: PersonRead['missing'], at: number, resetAt: number) => {
    const ids = [
        ...missing.filter(gap => ID.test(gap.id)).slice(0, WATCH_CHECKS_PER_TAB),
        ...missing.filter(gap => POST.test(gap.id)).slice(0, WATCH_CHECKS_PER_TAB),
    ].map(gap => gap.id)
    const queue = await readQueuedChecks()
    const key = person.name.toLowerCase()
    if (!ids.length && !(key in queue)) return
    if (ids.length) queue[key] = { since: person.since, resetAt, at, ids }
    else delete queue[key]
    await writeQueuedChecks(queue)
}

// Takes ids out of a person's checks, in a store turn, unless a read has put
// others in their place; all of them once the person isn't the same watch, or
// the archive was turned off or cleared since their read
const settle = (key: string, entry: QueuedChecks, ids: string[]) =>
    inTurn(async () => {
        const queue = await readQueuedChecks()
        const stored = queue[key]
        if (!stored || stored.at !== entry.at) return
        const kept =
            isSameWatch({ name: key, since: entry.since }, await readWatched()) &&
            (await currentSettings()).resetAt === entry.resetAt
        const left = kept ? stored.ids.filter(id => !ids.includes(id)) : []
        if (left.length === stored.ids.length) return
        if (left.length) queue[key] = { ...stored, ids: left }
        else delete queue[key]
        await writeQueuedChecks(queue)
    })

// The checks reads started, before anyone is read: the oldest read's first,
// each copy still kept and due a check (dueForCheck) read on its own page
// (archive-background.ts checkWatched), as many as the hour's reads have room
// for, taken from them before the first goes; then the next read's. None
// while the checks' remote switch is off, nor with no Reddit login in the
// browser, whose reads wait as watching's do ("Sign in to Reddit to watch").
// Before each page, the person still the same watch, the archive on and not
// cleared, both remote switches on and the login there, or the check stops
// and its copies wait for the next round. A copy with a verdict, or no longer
// kept or due, leaves its person's checks, and so does one whose page didn't
// come back, which the person's next read finds again while it's missing;
// a person stopped, paused or started again since their read, or an archive
// turned off or cleared since, leaves none. Says whether the round goes on to
// read someone: not once a check stops, the hour has no room for one, or a
// check of a page's is reading (held low 58).
const checkStarted = async (resetAt: number): Promise<boolean> => {
    if ((await checksOff()) || !(await hasBrowserLogin())) return true
    const stillWanted = wantedSince(resetAt)
    const entries = Object.entries(await readQueuedChecks()).sort(([, a], [, b]) => a.at - b.at)
    for (const [key, entry] of entries) {
        const watch = { name: key, since: entry.since }
        if (entry.resetAt !== resetAt || !isSameWatch(watch, await readWatched())) {
            await settle(key, entry, entry.ids)
            continue
        }
        const now = Date.now()
        const due = <T extends { id: string; checkedAt?: number; removedAt?: number; liveAt?: number }>(kept: T[]) =>
            kept.filter(one => dueForCheck(one, now))
        const comments = due(
            await keptOfAuthor(
                key,
                entry.ids.filter(id => ID.test(id)),
            ),
        )
        const posts = due(
            await keptPostsOf(
                key,
                entry.ids.filter(id => POST.test(id)),
            ),
        )
        const checkable = new Set([...comments, ...posts].map(kept => kept.id))
        const gone = entry.ids.filter(id => !checkable.has(id))
        const left = (await extraCap(WATCH_READS_PER_HOUR)) - (await readsThisHour(now)).length
        const reading = new Set(entry.ids.filter(id => checkable.has(id)).slice(0, Math.max(0, left)))
        if (!reading.size) {
            await settle(key, entry, gone)
            if (checkable.size) return false
            continue
        }
        await takeReads(reading.size, now)
        const read = await checkWatched(
            key,
            comments.filter(kept => reading.has(kept.id)),
            posts.filter(kept => reading.has(kept.id)),
            checkGoing(watch, stillWanted),
            resetAt,
        )
        await giveBackReads(reading.size - ('error' in read ? 0 : read.reads), now)
        if ('error' in read) {
            await settle(key, entry, gone)
            return false
        }
        // The copy whose page didn't come back, the first of those left
        const failed = read.stopped === 'failed' ? read.later.slice(0, 1) : []
        await settle(key, entry, [...gone, ...(read.recorded ? Object.keys(read.verdicts) : []), ...failed])
        await tell(watch, read.removed, stillWanted)
        if (read.stopped || reading.size < checkable.size) return false
    }
    return true
}

// Whether a check, or a weekly read, still goes on before its next page: the
// archive on and not cleared, watching's and the checks' remote switches on,
// the login there, and the person still the same watch
const checkGoing = (watch: WatchedPerson, stillWanted: () => Promise<boolean>) => async () =>
    (await stillWanted()) &&
    !(await isOff()) &&
    !(await checksOff()) &&
    (await hasBrowserLogin()) &&
    isSameWatch(watch, await readWatched())

// --- Weekly reads (Step 4's "The author's deletion wins" and "Budget") ---

const WEEK_MS = 7 * DAY_MS
// The hour's reads a weekly read leaves for a person's: their block read and
// the first page of each tab, so none goes while the hour's cap is halved
const READ_ROOM = 3
// When a known removal is due its weekly read: a week after the later of when
// its own page was last read and when it was found, of those not dated ahead
// of now, by a clock since put right; at once where neither is past, then a
// week after that read, so never every round
const rereadAt = (kept: { removedAt?: number; checkedAt?: number }, now: number) =>
    Math.max(0, ...[kept.removedAt ?? 0, kept.checkedAt ?? 0].filter(at => at <= now)) + WEEK_MS

// Last in the budget, in a round whose checks are done and with no one due to
// be read: each known removal of a person watched and not paused, comments
// and posts, read again on its own page a week after the last, as a check
// reads it (checkWatched, weekly): their deletion drops it, an approval takes
// it down, and a removal stays, Reddit's or the moderators' as it now shows.
// The person whose removal waited longest first, and of theirs those that
// waited longest, as many as the hour's reads have room for beyond a person's
// read, taken before the first goes and those not read given back; one
// person's a round. None while the checks' remote switch is off or with no
// Reddit login in the browser, and each page gated as a check's is. A removal
// is told only where a page saw its copy live meanwhile, so the weekly read
// set it first. Only one 0.0.6.1 would still have kept: seen within the days
// chosen, and never marked lapsed (archive-store.ts lapsedAt), as pruning marks
// one where 0.0.6.1's let its copy go, past its days or with its thread for
// space, however it's seen or the days set after, nor one whose mark a full
// disk's prune left waiting to be written (archive-background.ts lapsingIds).
// Its copy stays, with no time limit since 0.0.6.2, but a deletion by its
// author after that goes unfollowed.
const rereadWeekly = async (people: WatchedPerson[], resetAt: number) => {
    if ((await checksOff()) || !(await hasBrowserLogin())) return
    const now = Date.now()
    const room = (await extraCap(WATCH_READS_PER_HOUR)) - READ_ROOM - (await readsThisHour(now)).length
    if (room <= 0) return
    const watching = people.filter(person => !person.paused)
    const since = now - (await currentSettings()).days * DAY_MS
    // In the store's turn, so a full disk's prune is wholly before it, or
    // after it with its marks written or held
    const { lapsing, comments, posts } = await inTurn(async () => ({
        lapsing: await lapsingIds(),
        ...(await knownRemovalsOf(watching.map(person => person.name))),
    }))
    const due = [...comments, ...posts]
        .filter(kept => !kept.lapsedAt && !lapsing.has(kept.id))
        .filter(kept => kept.lastSeen >= since && rereadAt(kept, now) <= now + EARLY_MS)
        .sort((a, b) => rereadAt(a, now) - rereadAt(b, now))
    const person = due.length ? watchedNamed(watching, due[0].authorKey!) : undefined
    if (!person) return
    const key = person.name.toLowerCase()
    const reading = new Set(
        due
            .filter(kept => kept.authorKey === key)
            .slice(0, room)
            .map(kept => kept.id),
    )
    await takeReads(reading.size, now)
    const stillWanted = wantedSince(resetAt)
    const read = await checkWatched(
        key,
        comments.filter(kept => reading.has(kept.id)),
        posts.filter(kept => reading.has(kept.id)),
        checkGoing(person, stillWanted),
        resetAt,
        true,
    )
    await giveBackReads(reading.size - ('error' in read ? 0 : read.reads), now)
    if (!('error' in read)) await tell(person, read.removed, stillWanted)
}

// Thrown by a read's fetch when the round must end before a page goes out:
// nothing of that read is kept or judged, and the person stays due
class RoundStop extends Error {}

let rounding = false

// A round, at each tick of the alarm: first the checks reads started
// (checkStarted), then the person waiting longest of those due, anyone else
// before those refused since a read last answered, within the hour's reads,
// read by the checks' account order (archive-check.ts watchReader), starting
// with the day's block read by the person's own login while the second
// account reads (readDue); with no one due, the week's reads of known
// removals (rereadWeekly). One page at a time with the checks, the same gap
// before each, in their turn: a check reading makes the round wait for the
// next (held low 58). Nothing while a monitoring cycle runs, a second account
// signs in or Reddit limits the extension, asked again before each page; nor
// with the archive or the remote switch off, nor in the wait after a refused
// read. Its log lines name no one.
export const watchRound = async (): Promise<void> => {
    if (isIncognitoCopy() || rounding) return
    rounding = true
    try {
        await round()
    } catch (err) {
        consoleOnly('feed', `[reveddit] personal archive: a watch round failed: ${(err as Error)?.message ?? err}`)
    } finally {
        rounding = false
    }
}

const isOff = () => isMechanismDisabled(DEV_DISABLE_ARCHIVE_WATCH_KEY, MECHANISM_ARCHIVE_WATCH, false)

const round = async () => {
    const now = Date.now()
    const { on, resetAt } = await currentSettings()
    if (!on || (await isOff())) return
    const refused = await refusedSoFar(now)
    if (refused && now < refused.t + waitAfter(refused.refused) - EARLY_MS) return
    if (await mustWait()) return
    if (!(await checkStarted(resetAt))) return
    // After the checks, whose reads are dated as they began
    const then = Date.now()
    const people = await readWatched()
    const person = waitingLongest(people, then, refused?.who)
    if (await mustWait()) return
    if (!person) return rereadWeekly(people, resetAt)
    // Room for a read's first page of each tab
    const left = (await extraCap(WATCH_READS_PER_HOUR)) - (await readsThisHour(then)).length
    if (left < 2) return
    await inReadTurn(() => readDue(person, left, resetAt))
}

// A watch read's fetch as the account given: each page after the checks'
// gap, the round's gates asked again first, and counted in the hour's reads
const pacedAs =
    (as: WatchReader, person: WatchedPerson, stillWanted: () => Promise<boolean>): FetchJson =>
    async url => {
        await awaitReadGap()
        if (
            !(await stillWanted()) ||
            (await isOff()) ||
            (await mustWait()) ||
            !isSameWatch(person, await readWatched())
        ) {
            throw new RoundStop()
        }
        await takeRead()
        noteRead()
        return as.fetchJson(url)
    }

// A watch read whose first page got no listing from the account given, and
// how their comments, read before it, showed a block, where they did
const noListing = async (
    person: WatchedPerson,
    as: WatchReader,
    { status, error }: { status: number; error: string },
    stillWanted: () => Promise<boolean>,
    block = '',
) => {
    const blocked = error === BLOCK_PAGE_ERROR
    // Gone, or refused for the profile, as a suspended account's is: a 403
    // that isn't the edge's block page. Or Reddit closing its listings to
    // everyone, so with no block shown their copies stay (pause).
    if (status === 404 || status === 410 || (status === 403 && !blocked)) {
        await answered()
        return block
            ? pause(person, stillWanted, block)
            : pause(person, stillWanted, `its listing answered ${status}`, true)
    }
    // A 429 rests every read of Reddit's, and halves the extras' caps; the
    // edge's block page in both cache modes, that account's checks and watch
    // reads
    if (status === 429) noteRateLimited(new Error('www.reddit.com request failed: 429'), true)
    if (blocked) await as.rest()
    const refused = await refuse(person)
    dlog(
        'feed',
        `[reveddit] personal archive: a watch read ${as.as === 'viewer' ? 'as the second account' : 'with the login'} ` +
            `got no listing (${error}); the next round waits ${waitAfter(refused) / MINUTE_MS} minutes`,
    )
    // Someone paused has had this try: still due, they'd be tried every round,
    // as others' reads end the wait. But Reddit may be refusing the
    // extension's requests, as its edge does in spells, and not them, so the
    // next comes as soon as a read would, not a day on. With no answer, as
    // just after the computer wakes, they stay due, and with a web page in
    // place of JSON, which the login's read takes for none.
    if (person.paused && status) await pause(person, stillWanted, `no listing came (${error})`, true, WATCH_DUE_MS)
}

// A due person's read, in the checks' turn, and what follows from it. While
// the second account reads, the read starts with the day's block read when
// one is due (Step 4's "Blocks" and "Budget"): the person's own login reads
// their comments listing's first page, which needs the login there and not
// resting, and room in the hour for it and the read's two pages, or no one is
// read. Reddit isn't showing them to the watcher where that page lists any
// item that reads "[unavailable]", or lists nothing of theirs while the
// second account's read of their comments, next, lists some; and where a
// read by the login, every read with no second account, lists any item that
// reads "[unavailable]". Nothing from the read is kept then, and the watch
// pauses. A block read stopped, refused or followed by a refused read is
// due again at the next. A try of someone paused is the same read, as at a
// watch's start: the block read first, so the second account never reads past
// one that a refused listing hid; and it pauses them again, or takes the pause
// off (unpause) and goes on as any.
const readDue = async (person: WatchedPerson, left: number, resetAt: number) => {
    const stillWanted = wantedSince(resetAt)
    const reader = await watchReader()
    if (typeof reader === 'string') return
    const readAt = Date.now()
    const login = reader.as === 'viewer' && blockReadDue(person, readAt) ? await loginWatchReader() : undefined
    if (typeof login === 'string' || (login && left < 3)) return
    let blockedBy: ((walks: Record<ProfileKind, ViewerListing>) => boolean) | undefined
    let why = ''
    if (reader.as === 'login') {
        blockedBy = walks => Object.values(walks).some(walk => [...walk.items.values()].some(shownBlocked))
        why = "the login's read lists [unavailable]"
    }
    if (login) {
        let walk: ViewerListing
        try {
            walk = await walkListing(pacedAs(login, person, stillWanted), person.name, 'comments', () => false)
        } catch (err) {
            if (err instanceof RoundStop) return
            throw err
        }
        if (walk.error !== undefined) {
            return noListing(person, login, { status: walk.status ?? 0, error: walk.error }, stillWanted)
        }
        const items = [...walk.items.values()]
        const unavailable = items.filter(shownBlocked).length
        const mine = items.filter(item => theirs(item, person.name) && !shownBlocked(item)).length
        dlog(
            'feed',
            `[reveddit] personal archive: a watch's block read with the login listed ${items.length} ` +
                `(${unavailable} [unavailable]), ${mine} of theirs`,
        )
        if (unavailable) {
            await answered()
            return pause(person, stillWanted, "the login's block read lists [unavailable]")
        }
        if (!mine) {
            // Not just any item: what names no one may be all anyone gets
            blockedBy = walks =>
                [...walks.comments.items.values()].some(item => theirs(item, person.name) || shownBlocked(item))
            why = "the login's block read lists nothing of theirs while the second account's lists comments"
        }
    }
    let read: PersonRead
    try {
        read = await readPerson(
            person.name,
            pacedAs(reader, person, stillWanted),
            readAt,
            login ? left - 1 : left,
            blockedBy,
            person.paused ? () => unpause(person, stillWanted) : undefined,
        )
    } catch (err) {
        if (err instanceof RoundStop) return
        throw err
    }
    if (read.failed) return noListing(person, reader, read.failed, stillWanted, read.blocked && why)
    await answered()
    if (read.off) return
    if (read.blocked) return pause(person, stillWanted, why)
    // Empty in both tabs, as a profile hidden whole answers (W3), at the
    // watch's first read too, and as anyone's would where Reddit removed all
    // they wrote, or lists nothing for anyone: their copies stay (pause)
    if (read.listed === 0) return pause(person, stillWanted, 'both listings empty', true)
    // Not paused, or no longer
    const watch = unpaused(person)
    const unjudged = read.judged ? 0 : (watch.unjudged ?? 0) + 1
    if (unjudged >= UNJUDGED_PAUSE) return pause(watch, stillWanted, `${unjudged} reads in a row with nothing to judge`)
    const wrote = await inTurn(async () => {
        if (!(await stillWanted())) return false
        const people = await readWatched()
        if (!isSameWatch(watch, people)) return false
        const blockReadAt = login ? readAt : watch.blockReadAt
        const done: WatchedPerson = {
            name: watch.name,
            since: watch.since,
            readAt,
            ...(blockReadAt && { blockReadAt }),
            ...(unjudged > 0 && { unjudged }),
        }
        await writeWatched(people.map(other => (other.name === watch.name ? done : other)))
        await queueChecks(watch, read.missing, readAt, resetAt)
        return true
    })
    if (wrote) await tell(watch, read.removed, stillWanted)
}

// A person Reddit no longer shows is paused: listed still, counted in the 10,
// with their state line. A listing that's missing,
// refused or empty doesn't say it's them: Reddit answered 404 for everyone
// when it closed its feeds (11-13), and an empty profile can be Reddit
// removing all they wrote (review-0601 W1). So there every copy of theirs
// stays (copiesStay), to go as anyone's does, with no read made to tell which
// (the user, 12-08: nothing is taken for a person's own deletion unless the
// site plainly shows it, and no extra reads to find out), and they're tried
// again (isRead, dueAt): a try that finds no more pauses them as they were,
// telling no one, with the next tryIn on. Where "[unavailable]" items, or a
// listing only the second account gets, show a block, they're read no more
// until started again by hand, their known removals stay, and the rest goes at
// once, posts and comments, page copies too, as "Forget their copies" deletes
// (ARCHIVE_FORGOTTEN, never ARCHIVE_DROPPED, which says its author deleted
// it). Either way watching reads nothing of theirs meanwhile, so a removal
// they delete later shows until a page shows its deletion, as their state line
// says; and no page's own check reads a copy kept only while watching them
// (archive-messages.ts ofPausedWatch). Only the watch that was read, in the
// turn that pauses it, with the archive still on; keeping takes nothing new
// of a paused person's from then on, but what pages show of theirs where their
// copies stay (archive-store.ts WatchMarks).
const pause = async (
    person: WatchedPerson,
    stillWanted: () => Promise<boolean>,
    why: string,
    copiesStay = false,
    tryIn = TRY_AGAIN_MS,
) => {
    const stays = copiesStay ? person.paused : undefined
    const forgotten = await inTurn(async () => {
        if (!(await stillWanted())) return undefined
        const people = await readWatched()
        if (!isSameWatch(person, people)) return undefined
        const now = Date.now()
        const paused: WatchedPerson = {
            name: person.name,
            since: person.since,
            paused: stays ?? now,
            ...(copiesStay && { copiesStay: true as const }),
            ...(stays && { tryAt: now + tryIn }),
        }
        await writeWatched(people.map(other => (other.name === person.name ? paused : other)))
        await forgetQueuedChecks(person.name)
        return copiesStay ? [] : forgetCopies({ author: person.name, removalsStay: true })
    })
    if (!forgotten) return
    if (stays) {
        dlog('feed', `[reveddit] personal archive: a paused watch tried again, ${why}; it stays paused`)
        return
    }
    if (forgotten.length) messageRedditTabs({ action: ARCHIVE_FORGOTTEN, ids: forgotten })
    messageRedditTabs({ action: ARCHIVE_CHANGED, on: true, profiles: true, owner: person.name })
    dlog(
        'feed',
        `[reveddit] personal archive: a watch paused, ${why}; ` +
            (copiesStay ? 'their copies stay' : `${forgotten.length} of theirs forgotten`),
    )
}

// A person's watch with its pause off, if it has one, as a start by hand
// leaves it, but the same watch
const unpaused = (person: WatchedPerson): WatchedPerson =>
    person.paused ? { name: person.name, since: person.since } : person
// Takes the pause off someone Reddit lists again, so the try that found them
// keeps and judges as any read (readPerson), and their profile tabs keep
// again. Only the watch that was tried, with the archive still on; says
// whether it did.
const unpause = async (person: WatchedPerson, stillWanted: () => Promise<boolean>): Promise<boolean> => {
    const done = await inTurn(async () => {
        if (!(await stillWanted())) return false
        const people = await readWatched()
        if (!isSameWatch(person, people)) return false
        await writeWatched(people.map(other => (other.name === person.name ? unpaused(person) : other)))
        return true
    })
    if (!done) return false
    messageRedditTabs({ action: ARCHIVE_CHANGED, on: true, profiles: true, owner: person.name })
    dlog('feed', '[reveddit] personal archive: a paused watch goes on, its listings back')
    return true
}

export const _resetArchiveWatch = () => {
    rounding = false
}
