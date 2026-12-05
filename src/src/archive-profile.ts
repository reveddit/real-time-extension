// The personal archive on a person's profile page (Step 4 of
// SUBREDDIT-REMOVALS-PLAN-2026-12.md): the posts and comments of theirs it
// lists, kept as a community's comment page keeps comments (Step 2), with no
// parent, and its pages of posts keep posts (Step 3). Only while the profiles
// switch is on, never the reader's own profile, whose items are History's,
// and never on a moderator's view. New reddit draws each comment as a
// <shreddit-profile-comment> card and each post as Step 3's <shreddit-post>
// card, each in an <article> of the feed, some inside its load-more
// observers, or of a batch Reddit's script adds on scrolling (Phase 0 rounds
// 3 and 4, saves 76, 77, 82 and 83); old reddit lists its .thing.comment and
// .thing.link in #siteTable (saves 80 and 81). The overview mixes both. Read
// from the page alone.
import { getFullIDsFromPath, isTitleStandIn } from './common'
import {
    attributeOf,
    isModeratorView,
    isOldRedditTakedown,
    newRedditMarkedRemoved,
    oldRedditMarkedRemoved,
    oldRedditScore,
    utcMs,
} from './comment-dom'
import { getMarkupConfig } from './markup-config'
import { message } from './archive-missing'
import { wordsOf } from './archive-words'
import { listedPost } from './archive-posts'
import { orphaned } from './run-token'
import {
    ARCHIVE_PROFILE_DROP,
    ARCHIVE_PROFILE_SAVE,
    MAX_ASKED,
    MAX_SAVE_BATCH,
    MAX_TITLE,
    PageComment,
    PagePost,
    SEND_EVERY_MS,
} from './archive-messages'

const ID = /^t1_[a-z0-9]{1,20}$/
const POST = /^t3_[a-z0-9]{1,20}$/
const SCORE = /^-?\d{1,9}$/

const squash = (text: string | null | undefined) => (text || '').replace(/\s+/g, ' ').trim()
// A thread's title as a card shows it, never Reddit's stand-in for a removed
// post's
const titleText = (el: Element | null | undefined) => {
    const text = squash(el?.textContent)
    return text && text.length <= MAX_TITLE && !isTitleStandIn(text) ? text : ''
}
const sameName = (a: string, b: string) => !!a && a.toLowerCase() === b.toLowerCase()

// What a comment's card shows: the comment read live, with its thread's title
// where the card shows one; or its words an author's edit erased, whose copy
// goes, as on a thread page
type CommentRead = { comment: PageComment; title?: string } | { erased: string }

// New reddit's card (save 76): its id, its permalink naming its community,
// post and itself, its author on the element its overflow menu is, its time,
// its score on its action row, unless its community hides scores, its words
// in their box, and its thread's title in a link to that post. Only the
// profile's person's, and never one K2's marks show removed for a moderator.
const newRedditComment = (el: Element, owner: string, seen: number): CommentRead | undefined => {
    const config = getMarkupConfig()
    const id = attributeOf(el, config.profileCommentIdAttributes)
    const [post, comment, , subreddit] = getFullIDsFromPath(el.getAttribute('href') || '')
    if (!ID.test(id) || comment !== id || !POST.test(post || '') || !subreddit) return undefined
    const named = config.profileAuthorAttributes.map(name => `[${name.toLowerCase()}]`).join(', ')
    const holder = named ? el.querySelector(named) : null
    const author = holder ? attributeOf(holder, config.profileAuthorAttributes) : ''
    if (!sameName(author, owner) || newRedditMarkedRemoved(el, id)) return undefined
    const box = el.querySelector(config.profileWordsIds.map(name => `[id="${name}"]`).join(', '))
    const html = wordsOf(box, true, author)
    if (html === 'erased') return { erased: id }
    const created = utcMs(el.querySelector('faceplate-timeago')?.getAttribute('ts'))
    if (html === undefined || !created) return undefined
    const row = el.querySelector('shreddit-comment-action-row')
    const shown = row?.getAttribute('score') || ''
    const score = row && !row.hasAttribute('is-score-hidden') && SCORE.test(shown) ? Number(shown) : undefined
    const title = titleText(
        Array.from(el.querySelectorAll('h2 a')).find(a => getFullIDsFromPath(a.getAttribute('href') || '')[0] === post),
    )
    return {
        comment: {
            id,
            post: post!,
            parent: '',
            subreddit,
            author,
            created,
            ...(score !== undefined && { score }),
            html,
            seen,
        },
        ...(title && { title }),
    }
}

// Old reddit's (save 80), as its community's comment page lists one (Step 2):
// the thing's fullname, author, community and permalink, its time, score and
// words, and its thread's title in the line above it. Reddit's own removal,
// marked on its words' box, is left for later; K2's marks as on a thread page.
const oldRedditComment = (el: Element, owner: string, seen: number): CommentRead | undefined => {
    const id = el.getAttribute('data-fullname') || ''
    const subreddit = el.getAttribute('data-subreddit') || ''
    const author = el.getAttribute('data-author') || ''
    const [post] = getFullIDsFromPath(el.getAttribute('data-permalink') || '')
    if (!ID.test(id) || !POST.test(post || '') || !subreddit || !sameName(author, owner)) return undefined
    if (oldRedditMarkedRemoved(el) || isOldRedditTakedown(el)) return undefined
    const html = wordsOf(el.querySelector(':scope > .entry .usertext-body .md'), true, author)
    if (html === 'erased') return { erased: id }
    const created = utcMs(el.querySelector(':scope > .entry .tagline time')?.getAttribute('datetime'))
    if (html === undefined || !created) return undefined
    const score = oldRedditScore(el)
    const title = titleText(el.querySelector(':scope > p.parent a.title'))
    return {
        comment: {
            id,
            post: post!,
            parent: '',
            subreddit,
            author,
            created,
            ...(score !== undefined && { score }),
            html,
            seen,
        },
        ...(title && { title }),
    }
}

// The cards a profile page lists, each a comment's or a post's
const cardsOf = (isNewReddit: boolean) => {
    if (isNewReddit) {
        const config = getMarkupConfig()
        return { comments: config.profileCommentTags.join(', '), posts: 'article > shreddit-post' }
    }
    const lists = getMarkupConfig().listingTableIds.map(id => `[id="${id}"]`)
    return {
        comments: lists.map(list => `${list} > .thing.comment`).join(', '),
        posts: lists.map(list => `${list} > .thing.link`).join(', '),
    }
}

// The longest a slice of reading runs, idle or not
const SLICE_MS = 10
type Deadline = { timeRemaining: () => number }
const whenIdle = (task: (deadline: Deadline) => void) => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(task, { timeout: 2000 })
    else setTimeout(() => task({ timeRemaining: () => SLICE_MS }), 0)
}

// One person's profile page: the cards the server sent and those Reddit's
// script adds, a batch at a time as the person scrolls or the whole feed at
// once when the sort changes within the document, read in idle slices and
// sent every few seconds, and at once when the tab is hidden or the next
// arrival starts. A card met before in this document, as Back puts a left
// page's nodes back, isn't read again.
export class ProfilePage {
    readonly path = window.location.pathname
    stopped = false
    private queue = new Map<Element, number>()
    private reading = false
    private toSave: PageComment[] = []
    private postsToSave: PagePost[] = []
    private titles: Record<string, string> = {}
    private toDrop = new Set<string>()
    private sendTimer?: ReturnType<typeof setTimeout>
    private watch?: MutationObserver
    private cards: { comments: string; posts: string }

    constructor(
        private isNewReddit: boolean,
        // As the address names them
        private owner: string,
        private me: string,
        private met: WeakSet<Element>,
        presentSeen: number,
    ) {
        this.cards = cardsOf(isNewReddit)
        if (isModeratorView() || sameName(me, owner)) {
            this.stopped = true
            return
        }
        const selector = `${this.cards.comments}, ${this.cards.posts}`
        document.querySelectorAll(selector).forEach(el => this.take(el, presentSeen))
        this.watch = new MutationObserver(records => this.added(records, selector))
        this.watch.observe(document, { childList: true, subtree: true })
        document.addEventListener('visibilitychange', this.whenHidden)
        window.addEventListener('pagehide', this.whenLeft)
        this.readSoon()
    }

    // Shown again from the back/forward cache, or a new feed within the
    // document: its cards are read as they come
    recount() {}
    // Its copies come with the judge
    dropped(_ids: string[]) {}
    forgotten(_ids: string[]) {}

    private take(el: Element, seen: number) {
        if (this.met.has(el)) return false
        this.met.add(el)
        this.queue.set(el, seen)
        return true
    }

    private added(records: MutationRecord[], selector: string) {
        if (this.stopped) return
        const now = Date.now()
        let fresh = false
        for (const record of records) {
            for (const node of Array.from(record.addedNodes)) {
                if (node.nodeType !== Node.ELEMENT_NODE) continue
                const el = node as Element
                for (const card of [
                    ...(el.matches(selector) ? [el] : []),
                    ...Array.from(el.querySelectorAll(selector)),
                ]) {
                    if (this.take(card, now)) fresh = true
                }
            }
        }
        if (fresh) this.readSoon()
    }

    private whenHidden = () => {
        if (document.visibilityState === 'hidden') this.send()
    }
    private whenLeft = () => this.send()

    private readSoon() {
        if (this.reading || this.stopped || !this.queue.size) return
        this.reading = true
        whenIdle(deadline => {
            this.reading = false
            if (this.stopped) return
            // A moderator's menus drawn since: nothing of this page is kept
            if (isModeratorView()) {
                this.stop(false)
                return
            }
            const until = performance.now() + Math.min(Math.max(deadline.timeRemaining(), 2), SLICE_MS)
            for (const [el, seen] of this.queue) {
                this.queue.delete(el)
                if (el.isConnected) this.look(el, seen)
                if (performance.now() >= until) break
            }
            this.sendSoon()
            this.readSoon()
        })
    }

    private look(el: Element, seen: number) {
        if (el.matches(this.cards.posts)) {
            const post = listedPost(this.isNewReddit, el, this.me, seen)
            if (post && sameName(post.author, this.owner)) this.postsToSave.push(post)
            return
        }
        const read = (this.isNewReddit ? newRedditComment : oldRedditComment)(el, this.owner, seen)
        if (!read) return
        if ('erased' in read) {
            this.toDrop.add(read.erased)
            return
        }
        this.toSave.push(read.comment)
        if (read.title) this.titles[read.comment.post] = read.title
    }

    private sendSoon() {
        if (this.sendTimer || this.stopped || (!this.toSave.length && !this.postsToSave.length && !this.toDrop.size)) {
            return
        }
        this.sendTimer = setTimeout(() => {
            this.sendTimer = undefined
            this.send()
        }, SEND_EVERY_MS)
    }

    send() {
        if (this.stopped) return
        if (orphaned()) {
            this.stop(false)
            return
        }
        while (this.toSave.length || this.postsToSave.length) {
            const comments = this.toSave.splice(0, MAX_SAVE_BATCH)
            const posts = this.postsToSave.splice(0, MAX_SAVE_BATCH)
            const threads = new Set(comments.map(c => c.post))
            const titles = Object.fromEntries(Object.entries(this.titles).filter(([post]) => threads.has(post)))
            message({ action: ARCHIVE_PROFILE_SAVE, owner: this.owner, comments, posts, titles })
        }
        while (this.toDrop.size) {
            const ids = [...this.toDrop].slice(0, MAX_ASKED)
            ids.forEach(id => this.toDrop.delete(id))
            message({ action: ARCHIVE_PROFILE_DROP, owner: this.owner, ids })
        }
    }

    // Moving to another page sends what was read; turning the archive or the
    // profiles switch off, or clearing, drops that too
    stop(sendFirst = true) {
        if (this.stopped) return
        if (sendFirst) this.send()
        this.stopped = true
        this.watch?.disconnect()
        clearTimeout(this.sendTimer)
        document.removeEventListener('visibilitychange', this.whenHidden)
        window.removeEventListener('pagehide', this.whenLeft)
        this.queue.clear()
        this.toSave = []
        this.postsToSave = []
        this.toDrop.clear()
    }
}
