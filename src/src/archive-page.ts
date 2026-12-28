// The personal archive on Reddit's thread pages, new and old. One watch per
// page arrival keeps the comments the page shows, through the background
// (archive-background.ts), and shows a kept copy in place of a moderator's
// tombstone (archive-fill.ts). It reads what the page already shows and asks
// Reddit for nothing. The next arrival stops it, as own-status.ts's watch
// stops, and the background tells it when the archive is turned off or
// cleared, and when copies are dropped or forgotten.
import browser from 'webextension-polyfill'
import { DELETED_AUTHOR, getFullIDsFromPath, isTitleStandIn, VIEWER_BLOCKED } from './common'
import {
    attributeOf,
    commentIdOf,
    commentSelector,
    isOldRedditTakedown,
    newRedditCommentEl,
    newRedditMark,
    newRedditMarkedRemoved,
    newRedditScore,
    newRedditTombstone,
    oldRedditCommentId,
    oldRedditMarkedRemoved,
    oldRedditScore,
    oldRedditTombstone,
    ownPart,
    PLACED,
    PLACED_CHILDREN,
    utcMs,
} from './comment-dom'
import { getMarkupConfig } from './markup-config'
import { isPrerendering, observe, whenShown } from './dom-helpers'
import { wordsOf } from './archive-words'
import {
    dropKeptCopies,
    dropKeptText,
    fillTombstone,
    removeKeptCopies,
    restoreTombstones,
    KEPT_COPY,
} from './archive-fill'
import { MissingComments, message, NOTE } from './archive-missing'
import { CommentPage } from './archive-listing'
import { INVITE, ThreadInvite } from './archive-invite'
import { PostOnPage, PostsPage, showThreadPostCopy, threadPost, threadPostEl } from './archive-posts'
import { ProfilePage, ProfileWitness, profileCardsShown } from './archive-profile'
import { orphaned } from './run-token'
import {
    ARCHIVE_STATE,
    ARCHIVE_SAVE,
    ARCHIVE_SHOW,
    ARCHIVE_DROP,
    ARCHIVE_POST_SHOW,
    ARCHIVE_POST_DROP,
    ARCHIVE_CHANGED,
    ARCHIVE_DROPPED,
    ARCHIVE_FORGOTTEN,
    ARCHIVE_TEXT_GONE,
    MAX_SAVE_BATCH,
    MAX_ASKED,
    MAX_TITLE,
    listingCommunity,
    PageComment,
    PagePost,
    postsPageOf,
    profilePageOf,
    SEND_EVERY_MS,
    ShownCopy,
} from './archive-messages'

// Comments kept from one page arrival, counted again from the next
export const MAX_PER_ARRIVAL = 3000
export { SEND_EVERY_MS }
// The background answers a few dozen tombstones a minute; the rest wait
const ASK_AGAIN_MS = 60 * 1000
// The longest a slice of reading runs, idle or not
const SLICE_MS = 10
const ID = /^t1_[a-z0-9]{1,20}$/
const OLD_REDDIT_COMMENT = '.thing.comment'

// A score, where the page shows one (comment-dom.ts newRedditScore, oldRedditScore)
const withScore = (score: number | undefined) => (score === undefined ? {} : { score })

interface PageContext {
    post: string
    subreddit: string
    // A single comment's thread, whose top comment's parent isn't on the page
    single: boolean
    // The comment it focuses on
    focus: string
    me: string
}
const isOwn = (author: string, { me }: PageContext) => !!me && author.toLowerCase() === me.toLowerCase()
// Not the reader's own, which monitoring has, nor one Reddit hides from them
const isKeepable = (author: string, ctx: PageContext) => !!author && author !== VIEWER_BLOCKED && !isOwn(author, ctx)
// A comment read for keeping, or found erased (archive-words.ts wordsOf)
type Read = PageComment | 'erased' | undefined

function newRedditComment(el: Element, ctx: PageContext, seen: number, keep: boolean): Read {
    const markup = getMarkupConfig()
    const author = el.getAttribute('author') || ''
    if (!isKeepable(author, ctx)) return undefined
    const post =
        attributeOf(el, markup.commentPostAttributes) ||
        el.closest('shreddit-comment-tree')?.getAttribute('post-id') ||
        ''
    const permalink = attributeOf(el, markup.commentPermalinkAttributes)
    const [linkPost, , , linkSubreddit] = getFullIDsFromPath(permalink)
    // Only a comment of this thread, by its own attributes
    if (post !== ctx.post || (permalink && linkPost !== post)) return undefined
    const html = wordsOf(
        markup.commentTextSlots.map(slot => ownPart(el, `[slot="${slot}"]`)).find(Boolean),
        keep,
        author,
    )
    if (html === undefined || html === 'erased') return html
    const meta = ownPart(el, '[slot="commentMeta"]')
    const id = commentIdOf(el)
    return {
        id,
        post,
        parent:
            el.getAttribute('parentid') ||
            commentIdOf(el.parentElement?.closest('shreddit-comment')) ||
            topLevelParent(el, ctx),
        subreddit: linkSubreddit || ctx.subreddit,
        author,
        created:
            utcMs(el.getAttribute('created')) || utcMs(meta?.querySelector('faceplate-timeago')?.getAttribute('ts')),
        ...withScore(newRedditScore(el, id)),
        html,
        seen,
    }
}

// A comment at the top of the page: the post's, except on a single comment's
// page, where the focused comment, or one holding it for context, has a parent
// that isn't shown. The rest of the top level, which such a page loads below
// the focused comment, is the post's.
const topLevelParent = (el: Element, ctx: PageContext) => {
    if (!ctx.single) return ctx.post
    const focused = newRedditCommentEl(ctx.focus)
    return focused && !el.contains(focused) ? ctx.post : ''
}

function oldRedditComment(el: Element, ctx: PageContext, seen: number, keep: boolean): Read {
    // A comment with its fullname and words but no author is one whose account
    // was deleted since
    const author = el.getAttribute('data-author') || DELETED_AUTHOR
    if (!isKeepable(author, ctx)) return undefined
    const [linkPost, , , linkSubreddit] = getFullIDsFromPath(el.getAttribute('data-permalink') || '')
    if ((linkPost || ctx.post) !== ctx.post) return undefined
    // Words Reddit marked as its own removal, never words or an erasure: its
    // copy shows as that removal (archive-missing.ts oldRedditView), or, with
    // no author shown, nothing changes
    if (isOldRedditTakedown(el)) return undefined
    const html = wordsOf(el.querySelector(':scope > .entry .usertext-body .md'), keep, author)
    if (html === undefined || html === 'erased') return html
    const parent = el.parentElement?.closest(OLD_REDDIT_COMMENT)
    return {
        id: el.getAttribute('data-fullname') || '',
        post: ctx.post,
        parent: (parent && oldRedditCommentId(parent)) || (ctx.single ? '' : ctx.post),
        subreddit: el.getAttribute('data-subreddit') || linkSubreddit || ctx.subreddit,
        author,
        created: utcMs(el.querySelector(':scope > .entry .tagline time')?.getAttribute('datetime')),
        ...withScore(oldRedditScore(el)),
        html,
        seen,
    }
}

// The thread's title as its page shows it, for the removals page's "On:" line:
// new reddit's post element, by its post-title or its heading, or old
// reddit's link. None while the page doesn't show it yet, nor ever Reddit's
// stand-in for a removed post's (common.ts isTitleStandIn).
const threadTitle = (isNewReddit: boolean, post: string): string => {
    let title: string | null | undefined
    if (isNewReddit) {
        const el = Array.from(document.querySelectorAll('shreddit-post')).find(
            p => attributeOf(p, getMarkupConfig().postIdAttributes) === post,
        )
        title = el?.getAttribute('post-title') || el?.querySelector(':scope > [slot="title"]')?.textContent
    } else {
        const el = Array.from(document.querySelectorAll('#siteTable > .thing.link')).find(
            p => p.getAttribute('data-fullname') === post,
        )
        title = el?.querySelector('a.title')?.textContent
    }
    const text = (title || '').replace(/\s+/g, ' ').trim()
    return text.length <= MAX_TITLE && !isTitleStandIn(text) ? text : ''
}

type Deadline = { timeRemaining: () => number }
const whenIdle = (task: (deadline: Deadline) => void) => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(task, { timeout: 2000 })
    else setTimeout(() => task({ timeRemaining: () => SLICE_MS }), 0)
}

// Every comment element a watch in this document took in. Back puts a left
// page's very nodes back, so one met before shows the page as it was then, not
// a new read: its old words mustn't replace newer ones, nor bring back a copy
// dropped since. A new element, as when the sort changes, is read again.
let met = new WeakSet<Element>()

// One page arrival's watch: comments are read in idle slices as they reach the
// page, and what's read goes to the background every few seconds, and at once
// when the tab is hidden or the next arrival starts. What it finds removed is
// asked about at once, so its copy comes with the page (the user, 12-09; the
// rule of 12-02 that kept copies show at once): a moderator's tombstone or
// Reddit's mark as the slice that reads it ends, and the post as soon as it
// shows removed, under a banner alone or deleted.
class Arrival {
    readonly path = window.location.pathname
    stopped = false
    // Elements to read, with when each was seen
    private queue = new Map<Element, number>()
    private kept = 0
    private toSave: PageComment[] = []
    // The thread's title, once the page shows it, sent with its comments
    private title = ''
    // The post at the top (Step 3): found once the page shows it, and never
    // one Back put back. It's read when found, again as each batch goes, so a
    // banner Reddit draws just after the post counts, and on new reddit again
    // when Reddit adds to the post later; a batch that finds it gone from the
    // page, as when new reddit's next page took its place, goes by its last
    // read. Read live, it's kept with the comments as a batch goes, read
    // again then; anything else is acted on at once, as it's found or Reddit
    // adds to it, and again as each batch goes while it waits: shown removed,
    // by the moderators' mark, by Reddit's own with its author kept, the ask
    // naming its mark and the edit the page shows, which the background
    // weighs ("Reddit's own removals"), or by a banner alone, its copy is
    // asked for and drawn under it, an ask the background puts off counting
    // as not made, and under the moderators' mark with its author gone the
    // ask says so, as a watched person's copy then goes instead (finding
    // 174); deleted by its author, its copy goes.
    // Only after a live read does a later read act again: once a removal, a
    // banner or a deletion is acted on, or a read made nothing of the post,
    // later reads change nothing. Reddit's own removal with its author gone
    // drops only a watched person's copy, as their deletion.
    private postLooked = false
    private postEl?: Element
    private postSeen = 0
    private postRead?: PostOnPage
    private postDue = false
    private postDone?: 'live' | 'removed' | 'reddit' | 'banner' | 'deleted' | 'gone'
    private postWatch?: MutationObserver
    private postToSave?: PagePost
    // Moderators' tombstones, and comments Reddit's mark is on, by id: to ask
    // about, and asked about
    private toAsk = new Map<string, Element>()
    private asking = new Map<string, Element>()
    // Of those, the ones Reddit's mark is on, each with the edit it shows
    private marks = new Map<string, number>()
    private askAfter = 0
    // Comments whose page shows their author deleted them
    private toDrop = new Set<string>()
    private watch: MutationObserver
    // Phase 2: what the page leaves out, counted once it settles
    private missing: MissingComments
    private reading = false
    private sendTimer?: ReturnType<typeof setTimeout>

    constructor(
        private isNewReddit: boolean,
        private ctx: PageContext,
        presentSeen: number,
    ) {
        this.missing = new MissingComments(isNewReddit, ctx.post, ctx.focus, ctx.subreddit)
        const selector = isNewReddit ? commentSelector() : OLD_REDDIT_COMMENT
        document.querySelectorAll(selector).forEach(el => this.take(el, presentSeen))
        this.lookAtPost(presentSeen)
        this.watch = observe(document, selector, el => {
            if (!this.stopped && this.take(el, Date.now())) this.readSoon()
        })
        document.addEventListener('visibilitychange', this.whenHidden)
        window.addEventListener('pagehide', this.whenLeft)
        this.readSoon()
        // Counted from the arrival too: a thread whose kept comments are all
        // gone may show none to read, and Back puts back nodes met before
        this.missing.soon()
    }

    // Reddit drew a tree anew on the same page: what it leaves out may differ
    recount() {
        if (!this.stopped) this.missing.soon()
    }

    // Copies dropped, in this tab or another: off the note's list too
    dropped(ids: string[]) {
        this.missing.dropped(ids)
    }

    // Copies forgotten on the removals page: off the note's list, never left
    // as an author's tombstone
    forgotten(ids: string[]) {
        this.missing.forgotten(ids)
    }

    private take(el: Element, seen: number) {
        if (met.has(el)) return false
        met.add(el)
        this.queue.set(el, seen)
        return true
    }

    // The post, once its element is on the page, read now and acted on when
    // the next batch goes
    private lookAtPost(seen: number) {
        if (this.postLooked || this.stopped) return
        const el = threadPostEl(this.isNewReddit, this.ctx.post)
        if (!el) return
        this.postLooked = true
        if (met.has(el)) return
        met.add(el)
        this.postEl = el
        this.postSeen = seen
        this.readPost()
        this.postDue = true
        // Reddit adding to the post, as a banner, on new reddit: read again,
        // and acted on before anything was, or once it read live
        if (this.isNewReddit) {
            this.postWatch = new MutationObserver(() => {
                if (this.stopped) return
                this.readPost()
                if (this.postDone === 'live') this.postDue = true
                else if (this.postDone) return
                this.askPost()
                this.sendSoon()
            })
            this.postWatch.observe(el, { childList: true })
        }
        this.askPost()
        this.sendSoon()
    }

    // The post acted on at once unless it reads live (postNow): its copy
    // asked for, or dropped as its author's deletion. Read live, it waits for
    // the batch, which reads it again, so a banner Reddit draws just after it
    // counts.
    private askPost() {
        if (this.stopped || !this.postDue || !this.postEl) return
        this.readPost()
        const state = this.postRead?.state
        if (state && state !== 'live') this.postNow(true)
    }

    // The post's read, only while it's on the page
    private readPost() {
        const el = this.postEl
        if (el?.isConnected) this.postRead = threadPost(this.isNewReddit, el, this.ctx, this.postSeen)
    }

    // What the post shows now, or last showed on the page, done as the note on
    // its fields says: its live read goes with the next batch, its author's
    // deletion at once, and its copy is asked for as a tombstone's is, never
    // as the page is left
    private postNow(ask: boolean) {
        if (!this.postDue || !this.postEl) return
        this.readPost()
        const shown = this.postRead
        if (shown?.state === 'live') {
            this.postDue = false
            if (!this.postDone) this.postToSave = shown.post
            this.postDone ??= 'live'
            return
        }
        // Reddit's removal with its author kept asks as a removal, naming
        // Reddit's mark; with the author gone it's 'gone', which drops only a
        // watched person's copy, and the moderators' with the author gone asks
        // saying so, as a watched person's copy goes then (finding 174)
        const gone = shown?.state === 'removed' && shown.authorGone === true
        const state =
            shown?.state === 'removed' ? (shown.byReddit ? (gone ? 'gone' : 'reddit') : 'removed') : shown?.state
        const reddit =
            shown?.state === 'removed' && state === 'reddit'
                ? { edited: shown.edited, title: shown.titled === true }
                : undefined
        if (!state || state === this.postDone) {
            this.postDue = false
            return
        }
        if (state === 'deleted' || state === 'gone') {
            this.postDue = false
            this.postDone = state
            message({ action: ARCHIVE_POST_DROP, post: this.ctx.post, ...(state === 'gone' && { watchedOnly: true }) })
            return
        }
        if (!ask || Date.now() < this.askAfter) return
        const before = this.postDone
        this.postDue = false
        this.postDone = state
        message({
            action: ARCHIVE_POST_SHOW,
            post: this.ctx.post,
            removed: state === 'removed' || state === 'reddit',
            ...(gone && { authorGone: true }),
            ...(reddit && { reddit }),
        }).then(answer => this.postAnswered(answer, before))
    }

    // The copy, under the post, if the page still shows it: red for a known
    // removal, and grey under a banner alone, as no one knows yet whether it
    // was removed or waits for review. Asked again in a minute when the
    // background has answered enough of this tab's tombstones.
    private postAnswered(answer: { copy?: ShownCopy; later?: boolean } | undefined, before: typeof this.postDone) {
        if (this.stopped) return
        if (answer?.later) {
            this.postDone = before
            this.postDue = true
            this.askAfter = Date.now() + ASK_AGAIN_MS
            this.sendSoon()
            return
        }
        const el = this.postEl
        const copy = answer?.copy
        if (!copy || copy.id !== this.ctx.post || !el?.isConnected) return
        const state = copy.removedAt ? (copy.byReddit ? 'reddit' : 'removed') : 'held'
        showThreadPostCopy(this.isNewReddit, el, copy, state)
    }

    private whenHidden = () => {
        if (document.visibilityState === 'hidden') this.send()
    }
    private whenLeft = () => this.send(false)

    private readSoon() {
        if (this.reading || this.stopped || !this.queue.size) return
        this.reading = true
        whenIdle(deadline => {
            this.reading = false
            if (this.stopped) return
            const until = performance.now() + Math.min(Math.max(deadline.timeRemaining(), 2), SLICE_MS)
            for (const [el, seen] of this.queue) {
                this.queue.delete(el)
                if (el.isConnected) this.look(el, seen)
                if (performance.now() >= until) break
            }
            this.askTombstones()
            this.sendSoon()
            this.readSoon()
            if (!this.queue.size) {
                this.lookAtPost(Date.now())
                this.missing.soon()
            }
        })
    }

    private look(el: Element, seen: number) {
        const id = this.isNewReddit ? commentIdOf(el) : oldRedditCommentId(el)
        if (!ID.test(id)) return
        if (this.isNewReddit) {
            const tombstone = newRedditTombstone(el)
            if (tombstone) this.marks.delete(id)
            if (tombstone === 'removed') this.toAsk.set(id, el)
            if (tombstone === 'deleted' && this.isOfThisThread(el)) this.toDrop.add(id)
            // Anything else is kept, even by an account deleted since, whose
            // comments Reddit still shows, by "[deleted]"
            if (tombstone) return
            // Reddit's own removal, asked about as a moderator's tombstone is,
            // with the edit it shows. Never the reader's own, or one Reddit
            // hides from them.
            const mark = newRedditMark(el)
            if (mark !== undefined) {
                if (isKeepable(el.getAttribute('author') || '', this.ctx)) {
                    this.toAsk.set(id, el)
                    this.marks.set(id, mark)
                }
                return
            }
        } else if (!el.hasAttribute('data-author') && !el.hasAttribute('data-fullname')) {
            // A tombstone, with no author or fullname. Old reddit's
            // "[removed]" gets its copy, as a removal, with the comments the
            // thread leaves out (archive-missing.ts).
            const [post] = getFullIDsFromPath(el.getAttribute('data-permalink') || '')
            if (oldRedditTombstone(el) === 'deleted' && post === this.ctx.post) this.toDrop.add(id)
            return
        }
        // A moderator's view (K2): a comment Reddit marks removed for them,
        // shown whole, is neither kept nor changed, so their read never clears
        // its known removal or drops its copy. The rest are kept as usual,
        // an approved one too.
        if (this.isNewReddit ? newRedditMarkedRemoved(el, id) : oldRedditMarkedRemoved(el)) return
        const keep = this.kept < MAX_PER_ARRIVAL
        const comment = (this.isNewReddit ? newRedditComment : oldRedditComment)(el, this.ctx, seen, keep)
        // An edit that erased it, under this thread's post: its copy goes
        if (comment === 'erased') this.toDrop.add(id)
        if (!comment || comment === 'erased') return
        this.toSave.push(comment)
        this.kept++
    }

    // A tombstone's comment tree names its post, as its attributes may not
    private isOfThisThread = (el: Element) =>
        (el.closest('shreddit-comment-tree')?.getAttribute('post-id') || this.ctx.post) === this.ctx.post &&
        getFullIDsFromPath(window.location.pathname)[0] === this.ctx.post

    private sendSoon() {
        if (
            this.sendTimer ||
            this.stopped ||
            !(this.toSave.length || this.toAsk.size || this.toDrop.size || this.postToSave || this.postDue)
        ) {
            return
        }
        this.sendTimer = setTimeout(() => {
            this.sendTimer = undefined
            this.send()
        }, SEND_EVERY_MS)
    }

    send(ask = true) {
        if (this.stopped) return
        if (orphaned()) {
            this.stop(false)
            return
        }
        this.lookAtPost(Date.now())
        this.postNow(ask)
        if (this.toSave.length) this.title ||= threadTitle(this.isNewReddit, this.ctx.post)
        const title = this.title ? { post: this.ctx.post, title: this.title } : {}
        // The post goes with the first batch, or on its own
        const posts = this.postToSave ? { post: this.ctx.post, posts: [this.postToSave] } : {}
        this.postToSave = undefined
        if (posts.posts && !this.toSave.length) message({ action: ARCHIVE_SAVE, comments: [], ...title, ...posts })
        let first = true
        while (this.toSave.length) {
            const batch = this.toSave.splice(0, MAX_SAVE_BATCH)
            message({ action: ARCHIVE_SAVE, comments: batch, ...title, ...(first && posts) })
            first = false
        }
        while (this.toDrop.size) {
            const ids = [...this.toDrop].slice(0, MAX_ASKED)
            ids.forEach(id => this.toDrop.delete(id))
            message({ action: ARCHIVE_DROP, post: this.ctx.post, ids })
        }
        if (ask) this.askTombstones()
        this.sendSoon()
    }

    // The copies of the tombstones and Reddit's marks read, asked for at once
    // (readSoon), and with each send while some wait for the background's
    // turn
    private askTombstones() {
        if (this.stopped || !this.toAsk.size || Date.now() < this.askAfter) return
        const ids = [...this.toAsk.keys()].slice(0, MAX_ASKED)
        for (const id of ids) {
            this.asking.set(id, this.toAsk.get(id)!)
            this.toAsk.delete(id)
        }
        const marked = ids.filter(id => this.marks.has(id))
        const reddit = marked.length ? { reddit: Object.fromEntries(marked.map(id => [id, this.marks.get(id)])) } : {}
        message({ action: ARCHIVE_SHOW, post: this.ctx.post, ids, ...reddit }).then(answer =>
            this.answered(ids, answer),
        )
    }

    private answered(ids: string[], answer: { copies?: ShownCopy[]; later?: string[] } | undefined) {
        if (this.stopped) return
        for (const copy of answer?.copies || []) {
            const tombstone = ids.includes(copy.id) && this.asking.get(copy.id)
            if (tombstone) this.fill(tombstone, copy)
        }
        for (const id of ids) {
            const tombstone = this.asking.get(id)
            this.asking.delete(id)
            // Asked again later, unless Reddit has drawn it anew meanwhile, which waits already
            if (tombstone && answer?.later?.includes(id) && !this.toAsk.has(id)) this.toAsk.set(id, tombstone)
        }
        if (answer?.later?.length) {
            this.askAfter = Date.now() + ASK_AGAIN_MS
            this.sendSoon()
        }
    }

    // Only the tombstone reported, still on the page and still a moderator's
    // or bearing Reddit's mark, under the post this answer is for, on the page
    // of that post
    private fill(tombstone: Element, copy: ShownCopy) {
        if (
            !tombstone.isConnected ||
            commentIdOf(tombstone) !== copy.id ||
            (newRedditTombstone(tombstone) !== 'removed' && newRedditMark(tombstone) === undefined) ||
            attributeOf(tombstone, getMarkupConfig().commentPostAttributes) !== this.ctx.post ||
            !this.isOfThisThread(tombstone)
        ) {
            return
        }
        this.missing.drawn(copy.id)
        fillTombstone(tombstone as HTMLElement, copy)
    }

    // Moving to another page sends what was read; turning the archive off or
    // clearing it drops that too
    stop(sendFirst = true) {
        if (this.stopped) return
        if (sendFirst) this.send(false)
        this.stopped = true
        this.watch.disconnect()
        this.missing.stop()
        clearTimeout(this.sendTimer)
        document.removeEventListener('visibilitychange', this.whenHidden)
        window.removeEventListener('pagehide', this.whenLeft)
        this.queue.clear()
        this.toAsk.clear()
        this.asking.clear()
        this.marks.clear()
        this.toDrop.clear()
        this.toSave = []
        this.postToSave = undefined
        this.postWatch?.disconnect()
        this.postDue = false
    }
}

// The watch of the page now: a thread's, a community's comment page's
// (archive-listing.ts), one of its pages of posts (archive-posts.ts), or a
// person's profile page (archive-profile.ts)
interface PageWatch {
    readonly path: string
    stopped: boolean
    stop(sendFirst?: boolean): void
    recount(): void
    dropped(ids: string[]): void
    forgotten(ids: string[]): void
}
let current: PageWatch | undefined
// The thread's offer of the archive while it's off (archive-invite.ts), which
// stays on its thread's page
let invite: ThreadInvite | undefined
const dropInvite = () => {
    invite?.stop()
    invite = undefined
}
// Each start's number, so a start the next one overtook starts nothing
let starts = 0
// The document's first page: what's on it was read when it loaded, which for a
// tab open through an update was before this script came
let firstArrival = true
// When each card of a profile page first showed in this document, noted while
// the page wasn't kept (archive-profile.ts ProfileWitness), so a later start
// that keeps it takes each as read when it showed. The cards shown as the
// archive is turned on again or cleared are taken as shown then (shownAfresh).
// A card of a page left before keeps its time, so one Back puts back after a
// turn-off or a clear is read before it, and isn't kept (Step 4c's review of
// its second fix round).
let shownAt = new WeakMap<Element, number>()
const shownAfresh = (isNewReddit: boolean) => profileCardsShown(isNewReddit).forEach(card => shownAt.delete(card))

export const stopArchive = (sendFirst = true) => {
    starts++
    current?.stop(sendFirst)
    current = undefined
}

// A page Chrome prerenders may never be shown: nothing on it is read until it is
let awaitingShow = false

// At each page arrival (content-reddit.ts). The same page keeps its watch.
// arrived false: a start as the archive is turned on, as the profiles switch
// is turned on or off, or as a watch of the person starts or stops, with the
// page shown already, whose profile page judges only what comes after
// (archive-profile.ts). Such a start takes what the page shows as read now,
// but a profile page's cards shown while it wasn't kept as read when they
// showed (shownAt).
export async function startArchive(isNewReddit: boolean, arrived = true) {
    listen(isNewReddit)
    if (isPrerendering()) {
        if (awaitingShow) return
        awaitingShow = true
        whenShown(() => {
            awaitingShow = false
            startArchive(isNewReddit)
        })
        return
    }
    clearEarlierRuns()
    if (invite && invite.path !== window.location.pathname) dropInvite()
    if (current && !current.stopped && current.path === window.location.pathname) {
        current.recount()
        return
    }
    stopArchive()
    const presentSeen = firstArrival ? Math.floor(performance.timeOrigin) : Date.now()
    firstArrival = false
    const path = window.location.pathname
    const [post, comment, , subreddit] = getFullIDsFromPath(path)
    // Threads, old reddit's comment page of one community (Step 2), which new
    // reddit hasn't, one community's pages of posts on either (Step 3), and a
    // person's profile page, which the background says whether to keep (Step
    // 4); not other listings
    const community = isNewReddit ? '' : listingCommunity(path)
    const postsPage = post ? undefined : postsPageOf(path)
    const profile = post || community || postsPage ? undefined : profilePageOf(path)
    if (!community && !postsPage && !profile && (!post || !subreddit)) return
    const start = starts
    const [state, stored] = await Promise.all([
        message({ action: ARCHIVE_STATE, ...(profile && { profile: profile.owner }) }),
        browser.storage.local.get({ last_logged_in_user: '' }).catch(() => ({}) as any),
    ])
    if (start !== starts || window.location.pathname !== path) return
    if (!state?.ok) {
        // Off: a thread offers it, if the background says to
        if (!state?.invite || !post) dropInvite()
        else if (invite) invite.place()
        else invite = new ThreadInvite(isNewReddit)
        return
    }
    // On: an offer still asking goes, and one its person answered here stays, saying it's on
    if (!invite?.turnedOnHere) dropInvite()
    const me = String(stored.last_logged_in_user || '')
    // A profile page not kept is witnessed, never one's own
    if (profile) {
        if (state.profile === true) {
            current = new ProfilePage(isNewReddit, profile.owner, me, met, shownAt, presentSeen, arrived)
        } else if (me.toLowerCase() !== profile.owner.toLowerCase()) {
            current = new ProfileWitness(isNewReddit, shownAt, met, presentSeen)
        }
        return
    }
    current = community
        ? new CommentPage(community, me, presentSeen)
        : postsPage
          ? new PostsPage(isNewReddit, postsPage.community, postsPage.from, me, met, presentSeen)
          : new Arrival(
                isNewReddit,
                { post: post!, subreddit: subreddit!, single: !!comment, focus: comment || '', me },
                presentSeen,
            )
}

// What an earlier run of this script left on the page, as when an update
// injects it again (background.ts): its note, the copies it filled or placed,
// the lists it made for them under Reddit's comments, and what of Reddit's
// tombstones it hid for its copies, which only it could take down or show
// again. This run shows its own.
let earlierRunsCleared = false
const clearEarlierRuns = () => {
    if (earlierRunsCleared) return
    earlierRunsCleared = true
    document
        .querySelectorAll(`.${NOTE}, .${PLACED}, .${PLACED_CHILDREN}, .${KEPT_COPY}, .${INVITE}`)
        .forEach(el => el.remove())
    restoreTombstones()
}

let listening = false
function listen(isNewReddit: boolean) {
    if (listening) return
    listening = true
    // A page the browser put away for Back hears nothing meanwhile, so an offer it
    // shows may have been answered on the next page
    window.addEventListener('pageshow', event => {
        if (event.persisted && invite) startArchive(isNewReddit)
    })
    // No storage listener here: the background tells Reddit tabs
    browser.runtime.onMessage.addListener((request: any) => {
        // Copies dropped, in this tab or another: no page goes on showing one
        if (request?.action === ARCHIVE_DROPPED) {
            if (!Array.isArray(request.ids)) return
            const ids = request.ids.map(String)
            dropKeptCopies(ids)
            current?.dropped(ids)
            return
        }
        // Copies forgotten on the removals page: down as clearing takes them,
        // from what Back would put back too
        if (request?.action === ARCHIVE_FORGOTTEN) {
            if (!Array.isArray(request.ids)) return
            const ids = request.ids.map(String)
            removeKeptCopies(ids)
            current?.forgotten(ids)
            return
        }
        // Posts' kept text deleted, in this tab or another: each copy shown
        // keeps its state, its title and any link
        if (request?.action === ARCHIVE_TEXT_GONE) {
            if (!Array.isArray(request.ids)) return
            dropKeptText(request.ids.map(String))
            return
        }
        if (request?.action !== ARCHIVE_CHANGED) return
        // The profiles switch alone, or a watch of the person named started or
        // stopped (owner): a profile page starts or stops keeping, what it
        // read unsaved if it stops
        if (request.profiles === true) {
            const page = profilePageOf(window.location.pathname)
            if (!page) return
            if (request.owner !== undefined && String(request.owner).toLowerCase() !== page.owner.toLowerCase()) return
            stopArchive(false)
            startArchive(isNewReddit, false)
            return
        }
        if (!request.on || request.reset) {
            // Off, or cleared: what this page read goes unsaved, and its copies
            // come off the page and out of what Back puts back. Cleared while
            // on, saving starts again at the next page, and a profile page is
            // witnessed afresh, its cards as shown now. Turned off is an
            // answer to an offer too, and so is one closed in another tab.
            stopArchive(false)
            removeKeptCopies()
            dropInvite()
            if (request.on) {
                shownAfresh(isNewReddit)
                if (profilePageOf(window.location.pathname)) {
                    current = new ProfileWitness(isNewReddit, shownAt, met, Date.now())
                }
            }
        } else {
            // On again: what the page shows is read now
            shownAfresh(isNewReddit)
            startArchive(isNewReddit, false)
        }
    })
}

export const _resetArchivePage = () => {
    stopArchive(false)
    dropInvite()
    firstArrival = true
    shownAt = new WeakMap()
    listening = false
    awaitingShow = false
    earlierRunsCleared = false
    met = new WeakSet()
}
