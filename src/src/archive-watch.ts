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
// judged. Reddit's own stand-ins wait for their part of the plan ("Reddit's
// own removals"). Its log lines name no one.
import { isErasedText, isRedditRemovalText, isRemovedInModView, isViewerBlockedItem } from './common'
import { dlog } from './diaglog'
import { FetchJson, ViewerListing, walkListing } from './viewer-lookup'
import { messageRedditTabs } from './www-fetcher'
import {
    ARCHIVE_DROPPED,
    isExternalLink,
    MAX_KEPT_HTML,
    MAX_KEPT_POST_HTML,
    PageComment,
    PagePost,
    ProfileKind,
} from './archive-messages'
import { dropPost, keepComments, keepPosts, keptPostsOf, showPost, watchGaps } from './archive-store'
import {
    currentSettings,
    dropAndTell,
    inTurn,
    isPageComment,
    isPagePost,
    isTitle,
    keepUnderCap,
    wantedSince,
    watchMarks,
} from './archive-background'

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
// their author's edit erased ("deleted"); "[unavailable]", a block between
// the reading account and the person; or nothing to keep or change ('listed'):
// a moderator's view (K2), Reddit's own stand-in, an item of anyone else, or
// one that can't be read
export type Shown<T> =
    | { kind: 'live'; record: T; title?: string }
    | { kind: 'removed' | 'held' | 'deleted' | 'unavailable' | 'listed' }
const LISTED = { kind: 'listed' } as const

const theirs = (item: any, owner: string) =>
    typeof item?.author === 'string' && item.author.toLowerCase() === owner.toLowerCase()
const createdOf = (item: any) => {
    const created = Math.round(Number(item.created_utc) * 1000)
    return created > 0 && Number.isSafeInteger(created) ? created : 0
}
const scoreOf = (item: any) =>
    item.score_hidden !== true && Number.isSafeInteger(item.score) ? { score: item.score as number } : {}
const squash = (text: unknown) => (typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '')

// A comment of the person's comments listing. Its words reading Reddit's own
// stand-in wait for their part of the plan; "[deleted]" or "[removed]" in
// them is its author's erasure, as on a page (archive-words.ts isErased),
// since a comment removed or deleted isn't listed to anyone else
export const commentOfJson = (item: any, owner: string, seen: number): Shown<PageComment> => {
    if (isRemovedInModView(item ?? {})) return LISTED
    if (isViewerBlockedItem(item)) return { kind: 'unavailable' }
    if (!theirs(item, owner)) return LISTED
    const body = squash(item.body)
    if (!body || isRedditRemovalText(body)) return LISTED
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
// (held low 125). Reddit's own stand-in, as its title or text, waits for its
// part of the plan, whatever else removed_by_category says; otherwise
// removed_by_category, set, says it isn't live. A stand-in for its text with
// none set is a shape not seen, which says nothing: never words, and never a
// live read, which would clear a removal (archive-store.ts keepPosts)
export const postOfJson = (item: any, owner: string, seen: number): Shown<PagePost> => {
    if (isRemovedInModView(item ?? {})) return LISTED
    if (isViewerBlockedItem(item)) return { kind: 'unavailable' }
    if (!theirs(item, owner)) return LISTED
    const category = item.removed_by_category
    if (category === 'deleted' || category === 'author') return { kind: 'deleted' }
    const title = squash(item.title)
    const text = squash(item.selftext)
    if (isRedditRemovalText(title) || isRedditRemovalText(text)) return LISTED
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
    // Posts this read found removed, which nothing found before
    removed: string[]
    // How many copies its author's deletion took
    dropped: number
    // Kept items no longer listed within the read's stretch, newest first in
    // each tab: each one a check may find removed
    missing: { id: string; post: string; subreddit: string }[]
    // An ask of the read's found the archive off, or turned off or cleared
    // since the read began, or the person not watched or paused, so that turn
    // did nothing: a read that counts for nothing. A later turn asks again,
    // and does its part if the answer is yes again (the person watched again,
    // say; held low S4e1-7).
    off?: true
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
// comments, then their posts. A tab whose first page gets no listing ends it,
// with nothing kept or judged. With the archive off, or the person not
// watched or paused, it reads nothing. After the walk it asks again, and then
// inside each store turn, which does nothing while the archive is off or has
// been cleared since the read began, or the person isn't watched or is
// paused, as a stop deletes their copies kept only while watching in a turn
// of its own.
export const readPerson = async (name: string, fetchJson: FetchJson, readAt = Date.now()): Promise<PersonRead> => {
    const stillWanted = wantedSince((await currentSettings()).resetAt)
    const read: PersonRead = { listed: 0, unavailable: 0, judged: false, kept: 0, removed: [], dropped: 0, missing: [] }
    const key = name.toLowerCase()
    const wanted = async () => {
        const marks = await watchMarks()
        if ((await stillWanted()) && marks.watched.has(key) && !marks.paused.has(key)) return true
        read.off = true
        return false
    }
    if (!(await wanted())) return read
    const goOn = (walked: ViewerListing) => (walked.oldest ?? 0) > readAt - WATCH_BACK_MS
    const walks = {} as Record<ProfileKind, ViewerListing>
    for (const [kind, tab] of [
        ['comments', 'comments'],
        ['posts', 'submitted'],
    ] as const) {
        const walk = await walkListing(fetchJson, name, tab, goOn)
        if (walk.error !== undefined) {
            dlog('feed', `[reveddit] personal archive: a watch read's ${tab} listing failed: ${walk.error}`)
            return { ...read, failed: { tab: kind, status: walk.status ?? 0, error: walk.error } }
        }
        walks[kind] = walk
    }
    if (!(await wanted())) return read
    const comments = [...walks.comments.items].filter(([id]) => ID.test(id))
    const posts = [...walks.posts.items].filter(([id]) => POST.test(id))
    const shownComments = comments.map(([id, item]) => [id, commentOfJson(item, name, readAt)] as const)
    const shownPosts = posts.map(([id, item]) => [id, postOfJson(item, name, readAt)] as const)
    const all = [...shownComments, ...shownPosts]
    read.listed = all.length
    read.unavailable = all.filter(([, shown]) => shown.kind === 'unavailable').length
    read.judged = read.listed > read.unavailable

    const live = <T>(shown: Shown<T>[]) =>
        shown.flatMap(one => (one.kind === 'live' ? [one as { record: T; title?: string }] : []))
    const liveComments = live(shownComments.map(([, shown]) => shown))
    const livePosts = live(shownPosts.map(([, shown]) => shown))
    const isMarked = (kind: string) => kind === 'removed' || kind === 'held'
    const marked = new Map(shownPosts.flatMap(([id, { kind }]) => (isMarked(kind) ? [[id, kind]] : [])))
    const deletedPosts = shownPosts.filter(([, shown]) => shown.kind === 'deleted').map(([id]) => id)
    const erased = shownComments.filter(([, shown]) => shown.kind === 'deleted').map(([id]) => id)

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
        await keepUnderCap(Date.now())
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
