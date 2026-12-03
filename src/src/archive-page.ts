// The personal archive on Reddit's thread pages, new and old. One watch per
// page arrival keeps the comments the page shows, through the background
// (archive-background.ts), and shows a kept copy in place of a moderator's
// tombstone (archive-fill.ts). It reads what the page already shows and asks
// Reddit for nothing. The next arrival stops it, as own-status.ts's watch
// stops, and the background tells it when the archive is turned off or cleared.
import browser from 'webextension-polyfill'
import { DELETED_AUTHOR, getFullIDsFromPath, isPlaceholderText, VIEWER_BLOCKED } from './common'
import {
    attributeOf,
    commentIdOf,
    commentSelector,
    newRedditCommentEl,
    newRedditTombstone,
    oldRedditCommentId,
    oldRedditTombstone,
    ownPart,
    PLACED,
} from './comment-dom'
import { getMarkupConfig } from './markup-config'
import { keptCommentHTML, keptCommentText, observe } from './dom-helpers'
import { fillTombstone, removeKeptCopies, KEPT_COPY } from './archive-fill'
import { MissingComments, message, NOTE } from './archive-missing'
import { orphaned } from './run-token'
import {
    ARCHIVE_STATE,
    ARCHIVE_SAVE,
    ARCHIVE_SHOW,
    ARCHIVE_DROP,
    ARCHIVE_CHANGED,
    ARCHIVE_DROPPED,
    MAX_SAVE_BATCH,
    MAX_ASKED,
    MAX_KEPT_HTML,
    PageComment,
    ShownCopy,
} from './archive-messages'

// Comments kept from one page arrival, counted again from the next
export const MAX_PER_ARRIVAL = 3000
export const SEND_EVERY_MS = 3000
// The background answers a few dozen tombstones a minute; the rest wait
const ASK_AGAIN_MS = 60 * 1000
// The longest a slice of reading runs, idle or not
const SLICE_MS = 10
const ID = /^t1_[a-z0-9]{1,20}$/
const OLD_REDDIT_COMMENT = '.thing.comment'

// Reddit's times: created="2026-04-01T07:52:53.242000+0000" and
// ts="2026-04-01T08:19:32.758Z" on new reddit, datetime="2021-01-28T22:46:58+00:00"
// on old. Read by a pattern, not Date.parse, whose reading of six fraction
// digits and of +0000 is each engine's own. UTC milliseconds, or 0.
const TIME = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.(\d{1,9}))?(?:Z|\+00:?00)$/
export const utcMs = (text: string | null | undefined): number => {
    const m = TIME.exec(text || '')
    if (!m) return 0
    const [, year, month, day, hour, minute, second, fraction = ''] = m
    return Date.UTC(+year, +month - 1, +day, +hour, +minute, +second, +`${fraction}000`.slice(0, 3))
}

// A comment's score, as the page shows it: none where its community hides
// scores (2026-11-27 pages). New reddit gives a hidden score as 1, as Reddit's
// API does, and marks the comment's action row is-score-hidden, drawn or still
// in the template Reddit draws it from. Old reddit shows "[score hidden]" in
// place of the score, which it gives exactly in a title, per vote.
const SCORE = /^-?\d{1,9}$/
const scoreOf = (text: string | null | undefined) => (SCORE.test(text || '') ? Number(text) : undefined)
const newRedditScore = (el: Element, id: string) => {
    const score = scoreOf(el.getAttribute('score'))
    if (score !== 1) return score
    const hiddenRow = `shreddit-comment-action-row[comment-id="${id}"][is-score-hidden]`
    const templates = Array.from(el.querySelectorAll('template'), template => (template as HTMLTemplateElement).content)
    return el.querySelector(hiddenRow) || templates.some(content => content?.querySelector(hiddenRow))
        ? undefined
        : score
}
const oldRedditScore = (el: Element) => {
    const entry = el.querySelector(':scope > .entry')
    const vote = ['likes', 'dislikes'].find(name => entry?.classList.contains(name)) || 'unvoted'
    return scoreOf(entry?.querySelector(`.tagline .score.${vote}`)?.getAttribute('title'))
}
const withScore = (score: number | undefined) => (score === undefined ? {} : { score })

// What an author's edit erased: words of "[deleted]" or "[removed]", or none at
// all, with nothing but empty wrappers left. Its copy goes, as a deletion's
// does (the user, 11-30). A picture or anything else unknown left in it isn't
// nothing.
const ERASED = /^\[(deleted|removed)\]$/i
const isErased = (words: Element) => {
    const text = (words.textContent || '').trim()
    return ERASED.test(text) || (!text && !words.querySelector(':not(div, p, span, br)'))
}
// Reddit's own stand-in for words it took away, such as "[ Removed by Reddit ]",
// which neither replaces a copy nor drops it
const isRedditStandIn = (text: string) => isPlaceholderText(text) && !ERASED.test(text)
// A tombstone's notice, should one ever sit where the words of an account
// deleted since go: Reddit's, not the author's, so the same
const NOTICE = /^comment (?:removed by (?:moderator|reddit)|deleted by user)$/i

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
// A comment read for keeping, or found erased. Past the cap only an erasure
// is looked for, which costs no reduction of the words. Words whose reduced
// HTML runs too long, such as a big table, are kept as their words alone.
type Read = PageComment | 'erased' | undefined
const wordsOf = (words: Element | null | undefined, keep: boolean, author: string): string | 'erased' | undefined => {
    if (!words) return undefined
    const shown = (words.textContent || '').trim()
    if (author === DELETED_AUTHOR && NOTICE.test(shown)) return undefined
    if (isErased(words)) return 'erased'
    if (!keep || isRedditStandIn(shown)) return undefined
    const html = keptCommentHTML(words)
    if (html.length <= MAX_KEPT_HTML) return html
    const text = keptCommentText(words)
    return text.length <= MAX_KEPT_HTML ? text : undefined
}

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
// when the tab is hidden or the next arrival starts.
class Arrival {
    readonly path = window.location.pathname
    stopped = false
    // Elements to read, with when each was seen
    private queue = new Map<Element, number>()
    private kept = 0
    private toSave: PageComment[] = []
    // Moderators' tombstones, by id: to ask about, and asked about
    private toAsk = new Map<string, Element>()
    private asking = new Map<string, Element>()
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
        this.missing = new MissingComments(isNewReddit, ctx.post, ctx.focus)
        const selector = isNewReddit ? commentSelector() : OLD_REDDIT_COMMENT
        document.querySelectorAll(selector).forEach(el => this.take(el, presentSeen))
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

    private take(el: Element, seen: number) {
        if (met.has(el)) return false
        met.add(el)
        this.queue.set(el, seen)
        return true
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
            this.sendSoon()
            this.readSoon()
            if (!this.queue.size) this.missing.soon()
        })
    }

    private look(el: Element, seen: number) {
        const id = this.isNewReddit ? commentIdOf(el) : oldRedditCommentId(el)
        if (!ID.test(id)) return
        if (this.isNewReddit) {
            const tombstone = newRedditTombstone(el)
            if (tombstone === 'removed') this.toAsk.set(id, el)
            if (tombstone === 'deleted' && this.isOfThisThread(el)) this.toDrop.add(id)
            // Anything else is kept, even by an account deleted since, whose
            // comments Reddit still shows, by "[deleted]"
            if (tombstone) return
        } else if (!el.hasAttribute('data-author') && !el.hasAttribute('data-fullname')) {
            // A tombstone, with no author or fullname. Old reddit's
            // "[removed]" could be a removal its author then deleted, so it
            // isn't filled in (Phase 2 checks it on the comment's own page).
            const [post] = getFullIDsFromPath(el.getAttribute('data-permalink') || '')
            if (oldRedditTombstone(el) === 'deleted' && post === this.ctx.post) this.toDrop.add(id)
            return
        }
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
        if (this.sendTimer || this.stopped || !(this.toSave.length || this.toAsk.size || this.toDrop.size)) return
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
        while (this.toSave.length) message({ action: ARCHIVE_SAVE, comments: this.toSave.splice(0, MAX_SAVE_BATCH) })
        while (this.toDrop.size) {
            const ids = [...this.toDrop].slice(0, MAX_ASKED)
            ids.forEach(id => this.toDrop.delete(id))
            message({ action: ARCHIVE_DROP, post: this.ctx.post, ids })
        }
        if (ask && this.toAsk.size && Date.now() >= this.askAfter) {
            const ids = [...this.toAsk.keys()].slice(0, MAX_ASKED)
            for (const id of ids) {
                this.asking.set(id, this.toAsk.get(id)!)
                this.toAsk.delete(id)
            }
            message({ action: ARCHIVE_SHOW, post: this.ctx.post, ids }).then(answer => this.answered(ids, answer))
        }
        this.sendSoon()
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

    // Only the tombstone reported, still on the page and still a moderator's,
    // under the post this answer is for, on the page of that post
    private fill(tombstone: Element, copy: ShownCopy) {
        if (
            !tombstone.isConnected ||
            commentIdOf(tombstone) !== copy.id ||
            newRedditTombstone(tombstone) !== 'removed' ||
            attributeOf(tombstone, getMarkupConfig().commentPostAttributes) !== this.ctx.post ||
            !this.isOfThisThread(tombstone)
        ) {
            return
        }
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
        this.toDrop.clear()
        this.toSave = []
    }
}

let current: Arrival | undefined
// Each start's number, so a start the next one overtook starts nothing
let starts = 0
// The document's first page: what's on it was read when it loaded, which for a
// tab open through an update was before this script came
let firstArrival = true

export const stopArchive = (sendFirst = true) => {
    starts++
    current?.stop(sendFirst)
    current = undefined
}

// A page Chrome prerenders may never be shown: nothing on it is read until it is
let awaitingShow = false

// At each page arrival (content-reddit.ts). The same page keeps its watch.
export async function startArchive(isNewReddit: boolean) {
    listen(isNewReddit)
    if ((document as { prerendering?: boolean }).prerendering) {
        if (awaitingShow) return
        awaitingShow = true
        document.addEventListener(
            'prerenderingchange',
            () => {
                awaitingShow = false
                startArchive(isNewReddit)
            },
            { once: true },
        )
        return
    }
    clearEarlierRuns()
    if (current && !current.stopped && current.path === window.location.pathname) {
        current.recount()
        return
    }
    stopArchive()
    const presentSeen = firstArrival ? Math.floor(performance.timeOrigin) : Date.now()
    firstArrival = false
    const path = window.location.pathname
    const [post, comment, , subreddit] = getFullIDsFromPath(path)
    // Threads only, not profiles or listings
    if (!post || !subreddit) return
    const start = starts
    const [state, stored] = await Promise.all([
        message({ action: ARCHIVE_STATE }),
        browser.storage.local.get({ last_logged_in_user: '' }).catch(() => ({}) as any),
    ])
    if (start !== starts || !state?.ok || window.location.pathname !== path) return
    current = new Arrival(
        isNewReddit,
        { post, subreddit, single: !!comment, focus: comment || '', me: String(stored.last_logged_in_user || '') },
        presentSeen,
    )
}

// What an earlier run of this script left on the page, as when an update
// injects it again (background.ts): its note, and the copies it filled or
// placed, which only it could take down. This run shows its own.
let earlierRunsCleared = false
const clearEarlierRuns = () => {
    if (earlierRunsCleared) return
    earlierRunsCleared = true
    document.querySelectorAll(`.${NOTE}, .${PLACED}, .${KEPT_COPY}`).forEach(el => el.remove())
}

let listening = false
function listen(isNewReddit: boolean) {
    if (listening) return
    listening = true
    // No storage listener here: the background tells Reddit tabs
    browser.runtime.onMessage.addListener((request: any) => {
        // Copies dropped, in this tab or another: no page goes on showing one
        if (request?.action === ARCHIVE_DROPPED) {
            if (!Array.isArray(request.ids)) return
            const ids = request.ids.map(String)
            removeKeptCopies(ids)
            current?.dropped(ids)
            return
        }
        if (request?.action !== ARCHIVE_CHANGED) return
        if (!request.on || request.reset) {
            // Off, or cleared: what this page read goes unsaved, and its copies
            // come off the page and out of what Back puts back. Cleared while
            // on, saving starts again at the next page.
            stopArchive(false)
            removeKeptCopies()
        } else startArchive(isNewReddit)
    })
}

export const _resetArchivePage = () => {
    stopArchive(false)
    firstArrival = true
    listening = false
    awaitingShow = false
    earlierRunsCleared = false
    met = new WeakSet()
}
