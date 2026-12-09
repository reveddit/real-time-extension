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
// from the page alone. Its comments tab and its posts tab sorted new are
// judged too (archive-profile-judge.ts). On any tab, Reddit's own removal of
// an item of theirs it lists asks for that item's copy, drawn in its place:
// its title over a post's card, and old reddit's admin_takedown box on a
// comment ("Reddit's own removals").
import { getFullIDsFromPath, isTitleStandIn } from './common'
import {
    attributeOf,
    isModeratorView,
    isOldRedditTakedown,
    newRedditMarkedRemoved,
    oldRedditMark,
    oldRedditMarkedRemoved,
    oldRedditScore,
    utcMs,
} from './comment-dom'
import { getMarkupConfig } from './markup-config'
import { message } from './archive-missing'
import { isStandInOrBlank, wordsOf } from './archive-words'
import { cardRedditMark, drawCardCopy, listedPost, MarkedCards } from './archive-posts'
import { fillOldRedditTombstone } from './archive-fill'
import { pageRenderedAt, RES_PAGE_MARKER } from './archive-listing'
import { ProfileJudge, profileCommentAuthor } from './archive-profile-judge'
import { orphaned } from './run-token'
import {
    ARCHIVE_PROFILE_DROP,
    ARCHIVE_PROFILE_SAVE,
    ARCHIVE_PROFILE_SHOW,
    judgedProfileTab,
    MAX_ASKED,
    MAX_SAVE_BATCH,
    MAX_TITLE,
    PageComment,
    PagePost,
    ProfileKind,
    RedditPostMark,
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
// where the card shows one; its words an author's edit erased, whose copy
// goes, as on a thread page; or Reddit's own removal of it, with the edit the
// card shows, its copy asked for as a removal naming it
type CommentRead = { comment: PageComment; title?: string } | { erased: string } | { reddit: string; edited: number }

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
    const author = profileCommentAuthor(el)
    if (!sameName(author, owner) || newRedditMarkedRemoved(el, id)) return undefined
    const box = el.querySelector(config.profileWordsIds.map(name => `[id="${name}"]`).join(', '))
    // Reddit's stand-in in the words, or none: no save shows how a card draws
    // a comment Reddit removed, so its copy is neither shown nor dropped
    if (box && isStandInOrBlank(box)) return undefined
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
// marked on its words' box, as that page reads it (oldRedditMark), its box's
// words never kept; K2's marks as on a thread page.
const oldRedditComment = (el: Element, owner: string, seen: number): CommentRead | undefined => {
    const id = el.getAttribute('data-fullname') || ''
    const subreddit = el.getAttribute('data-subreddit') || ''
    const author = el.getAttribute('data-author') || ''
    const [post] = getFullIDsFromPath(el.getAttribute('data-permalink') || '')
    if (!ID.test(id) || !POST.test(post || '') || !subreddit || !sameName(author, owner)) return undefined
    if (oldRedditMarkedRemoved(el)) return undefined
    if (isOldRedditTakedown(el)) {
        const edited = oldRedditMark(el)
        return edited === undefined ? undefined : { reddit: id, edited }
    }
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

// New reddit's lists: a feed, whose own cards are its first page, and each
// batch Reddit's script adds inside it as the person scrolls, in the place of
// the feed's load-after placeholder (saves 82 and 83)
const FEED = 'shreddit-feed'
const listOf = (card: Element) => card.closest(`faceplate-batch, ${FEED}`)
// Old reddit's list the server sent: the cards of #siteTable, up to where RES's
// never-ending pages add one of their own
const serverCards = (list: Element, selector: string) => {
    const found: Element[] = []
    for (const child of Array.from(list.children)) {
        if (child.classList.contains(RES_PAGE_MARKER)) break
        if (child.matches(selector)) found.push(child)
    }
    return found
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
// page's nodes back, isn't read again. On its comments tab or posts tab
// sorted new, each list of cards that came at once is judged too: on new
// reddit a feed new to the document starts a judge afresh with its first
// page, whether a page load, a click on a name or a new sort put it there,
// never by the address alone, and a feed met before, as Back puts one back,
// is judged only by the batches added to it after; on old reddit the
// server's list. A start that isn't a page's arrival (judgeNow false: the
// switch turned on while it shows) judges only what comes after. A card shown
// while the page wasn't kept is taken as read when it showed (ProfileWitness).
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
    private selector: string
    private judge?: ProfileJudge
    private markedPosts?: MarkedCards<RedditPostMark>
    private markedComments?: MarkedCards<number>

    constructor(
        private isNewReddit: boolean,
        // As the address names them
        private owner: string,
        private me: string,
        private met: WeakSet<Element>,
        private shownAt: WeakMap<Element, number>,
        presentSeen: number,
        judgeNow = true,
    ) {
        this.cards = cardsOf(isNewReddit)
        this.selector = `${this.cards.comments}, ${this.cards.posts}`
        if (isModeratorView() || sameName(me, owner)) {
            this.stopped = true
            return
        }
        this.markedPosts = new MarkedCards(
            (ids, reddit) => message({ action: ARCHIVE_PROFILE_SHOW, owner, kind: 'posts', ids, reddit }),
            drawCardCopy(isNewReddit, me),
        )
        this.markedComments = new MarkedCards(
            (ids, reddit) => message({ action: ARCHIVE_PROFILE_SHOW, owner, kind: 'comments', ids, reddit }),
            (el, copy) =>
                !!copy.removedAt && oldRedditMark(el) !== undefined && fillOldRedditTombstone(el as HTMLElement, copy),
        )
        const fresh = Array.from(document.querySelectorAll(this.selector)).filter(el => this.take(el, presentSeen))
        if (isNewReddit) {
            if (judgeNow) this.judgeLists(fresh, presentSeen, window.location.search)
            else fresh.forEach(card => this.metFeed(card))
        } else if (judgeNow) this.judgeServerList()
        this.watch = new MutationObserver(records => this.added(records))
        this.watch.observe(document, { childList: true, subtree: true })
        document.addEventListener('visibilitychange', this.whenHidden)
        window.addEventListener('pagehide', this.whenLeft)
        this.readSoon()
    }

    // Shown again from the back/forward cache, or a new feed within the
    // document: its cards are read, and judged, as they come
    recount() {}
    dropped(ids: string[]) {
        this.judge?.dropped(ids)
    }
    forgotten(ids: string[]) {
        this.judge?.forgotten(ids)
        this.markedPosts?.forgotten(ids)
        this.markedComments?.forgotten(ids)
    }

    // The tab's kind as the address shows it sorted new, or none
    private judgedKind(): ProfileKind | undefined {
        return window.location.pathname === this.path ? judgedProfileTab(this.path, window.location.search) : undefined
    }
    private kindOf(card: Element): ProfileKind {
        return card.matches(this.cards.comments) ? 'comments' : 'posts'
    }
    // A feed met: never a first page after this
    private metFeed(card: Element) {
        const feed = card.closest(FEED)
        if (feed) this.met.add(feed)
    }

    // Old reddit's server list, by its render line: a first page with no
    // after= or before= in the address
    private judgeServerList() {
        const kind = this.judgedKind()
        const list = getMarkupConfig()
            .listingTableIds.map(id => document.getElementById(id))
            .find(Boolean)
        if (!kind || !list) return
        const cards = serverCards(list, this.selector)
        if (cards.some(card => this.kindOf(card) !== kind)) return
        this.judge = new ProfileJudge(false, this.owner, kind, list)
        this.judge.arrival(cards, pageRenderedAt(), window.location.search, true).catch(() => {})
    }

    // New reddit's cards that came at once, judged by the list each is in
    // (listOf): a feed's own, its first page, only when the feed itself is new
    // to the document, which starts a judge afresh, the last one's copies and
    // note gone with its feed; or a batch, judged on its own by the judge of
    // its feed, or, for a feed met before, a judge of its own from then on. A
    // list holding a card met before, as Back puts a left page's nodes back,
    // isn't judged, nor are the seams between lists. Judged only while the
    // address shows this tab sorted new.
    private judgeLists(fresh: Element[], at: number, search: string) {
        const came = new Set(fresh)
        const lists = new Set(fresh.map(listOf).filter(Boolean) as Element[])
        for (const list of lists) {
            const feed = list.matches(FEED) ? list : list.closest(FEED)
            if (!feed) continue
            const firstPage = list === feed
            const newFeed = firstPage && !this.met.has(feed)
            this.met.add(feed)
            if (newFeed) {
                this.judge?.stop()
                this.judge = undefined
            }
            if (firstPage && !newFeed) continue
            const kind = this.judgedKind()
            const cards = Array.from(list.querySelectorAll(this.selector)).filter(card => listOf(card) === list)
            if (!kind || !cards.every(card => came.has(card) && this.kindOf(card) === kind)) continue
            if (!firstPage && (this.judge?.feed !== feed || this.judge.stopped)) {
                this.judge?.stop()
                this.judge = undefined
            }
            this.judge ??= new ProfileJudge(true, this.owner, kind, feed)
            this.judge.arrival(cards, at, firstPage ? search : '', firstPage).catch(() => {})
        }
    }

    private take(el: Element, seen: number) {
        if (this.met.has(el)) return false
        this.met.add(el)
        this.queue.set(el, this.shownAt.get(el) ?? seen)
        return true
    }

    private added(records: MutationRecord[]) {
        if (this.stopped) return
        const now = Date.now()
        const fresh: Element[] = []
        for (const record of records) {
            for (const node of Array.from(record.addedNodes)) {
                if (node.nodeType !== Node.ELEMENT_NODE) continue
                const el = node as Element
                for (const card of [
                    ...(el.matches(this.selector) ? [el] : []),
                    ...Array.from(el.querySelectorAll(this.selector)),
                ]) {
                    if (this.take(card, now)) fresh.push(card)
                }
            }
        }
        if (!fresh.length) return
        this.readSoon()
        if (this.isNewReddit) this.judgeLists(fresh, now, window.location.search)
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

    // A card of theirs: kept read live; or, under Reddit's own removal, its
    // copy asked for (MarkedCards)
    private look(el: Element, seen: number) {
        if (el.matches(this.cards.posts)) {
            const post = listedPost(this.isNewReddit, el, this.me, seen)
            if (post && sameName(post.author, this.owner)) this.postsToSave.push(post)
            const marked = post ? undefined : cardRedditMark(this.isNewReddit, el, this.me)
            if (marked && sameName(marked.author, this.owner)) this.markedPosts?.add(marked.id, el, marked.mark)
            return
        }
        const read = (this.isNewReddit ? newRedditComment : oldRedditComment)(el, this.owner, seen)
        if (!read) return
        if ('erased' in read) {
            this.toDrop.add(read.erased)
            return
        }
        if ('reddit' in read) {
            this.markedComments?.add(read.reddit, el, read.edited)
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
        this.judge?.stop()
        this.markedPosts?.stop()
        this.markedComments?.stop()
        clearTimeout(this.sendTimer)
        document.removeEventListener('visibilitychange', this.whenHidden)
        window.removeEventListener('pagehide', this.whenLeft)
        this.queue.clear()
        this.toSave = []
        this.postsToSave = []
        this.toDrop.clear()
    }
}

// The cards a profile page shows now, which a turn-on or a clear takes as
// shown then (archive-page.ts shownAt)
export const profileCardsShown = (isNewReddit: boolean): Element[] => {
    const cards = cardsOf(isNewReddit)
    return Array.from(document.querySelectorAll(`${cards.comments}, ${cards.posts}`))
}

// A person's profile page the archive doesn't keep now: the profiles switch
// off and the person not watched, or cleared while it shows. Nothing on it is
// read, kept or judged. Only when each card first showed in this document is
// noted (shownAt), and each feed is noted met. So a later start that keeps
// the page (the switch turned on, or a watch of the person started) takes each
// card as read when it showed, never later, which would read a removal found
// since as live again; so does Back putting these very nodes back once the
// page is kept, and no feed shown before is judged as a first page then
// (Step 4c's review of its fix round).
export class ProfileWitness {
    readonly path = window.location.pathname
    stopped = false
    private watch: MutationObserver
    private selector: string

    constructor(
        isNewReddit: boolean,
        private shownAt: WeakMap<Element, number>,
        private met: WeakSet<Element>,
        presentSeen: number,
    ) {
        const cards = cardsOf(isNewReddit)
        this.selector = `${cards.comments}, ${cards.posts}`
        document.querySelectorAll(this.selector).forEach(card => this.note(card, presentSeen))
        this.watch = new MutationObserver(records => {
            if (this.stopped) return
            const now = Date.now()
            for (const record of records) {
                for (const node of Array.from(record.addedNodes)) {
                    if (node.nodeType !== Node.ELEMENT_NODE) continue
                    const el = node as Element
                    if (el.matches(this.selector)) this.note(el, now)
                    el.querySelectorAll(this.selector).forEach(card => this.note(card, now))
                }
            }
        })
        this.watch.observe(document, { childList: true, subtree: true })
    }

    private note(card: Element, at: number) {
        if (!this.shownAt.has(card)) this.shownAt.set(card, at)
        const feed = card.closest(FEED)
        if (feed) this.met.add(feed)
    }

    recount() {}
    dropped() {}
    forgotten() {}
    stop() {
        if (this.stopped) return
        this.stopped = true
        this.watch.disconnect()
    }
}
