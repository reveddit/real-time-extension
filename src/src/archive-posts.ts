// The personal archive's posts (Step 3 of SUBREDDIT-REMOVALS-PLAN-2026-12.md):
// what a page shows of a post, read from the page alone. A thread page's post
// at the top, on new reddit its <shreddit-post>, on old reddit the .thing.link
// in #siteTable; and the cards on a community's pages of posts, the same
// elements (PostsPage). Never on a moderator's view, never the reader's own
// post, which History has, nor one Reddit hides from them.
import {
    DELETED_AUTHOR,
    getFullIDsFromPath,
    isModeratorTitleStandIn,
    isRedditRemovalText,
    isTitleStandIn,
    VIEWER_BLOCKED,
} from './common'
import {
    attributeOf,
    isModeratorView,
    isOldRedditTakedown,
    newRedditPostMarkedRemoved,
    oldRedditMarkedRemoved,
    utcMs,
} from './comment-dom'
import { getMarkupConfig } from './markup-config'
import { keptCommentText, keptPostHTML } from './dom-helpers'
import { message } from './archive-missing'
import { copyShown, CopyState, placeCardCopy, placePostCopy, postNoteOf, removeKeptCopies } from './archive-fill'
import { pageRenderedAt } from './archive-listing'
import { NewPosts, serverList } from './archive-new-posts'
import { orphaned } from './run-token'
import {
    ARCHIVE_POSTS_SAVE,
    ARCHIVE_POSTS_SHOW,
    EDITED_UNTIMED,
    EDIT_UNSHOWN,
    isExternalLink,
    ListedPostSource,
    MAX_ASKED,
    MAX_KEPT_POST_HTML,
    MAX_SAVE_BATCH,
    MAX_TITLE,
    NOT_EDITED,
    PagePost,
    RedditPostMark,
    SEND_EVERY_MS,
    ShownCopy,
} from './archive-messages'

const POST = /^t3_[a-z0-9]{1,20}$/

// What a page shows of a post: read live, with what's kept of it; removed,
// by moderators (their title stand-in, or old reddit's "[removed]") or by
// Reddit itself (its title stand-in, whether or not old reddit's
// admin_takedown box is there too, titled, or that box alone), with the edit
// the page shows of its text (none, when, or edited at a time it doesn't give;
// on new reddit, that it can't show one), and whether its author is gone,
// which for a watched person's copy is their deletion (authorGone, finding
// 174); under Reddit's banner alone, with its author kept, removed or held for
// review; or deleted by its author.
export type PostOnPage =
    | { state: 'live'; post: PagePost }
    // authorGone: shown with the post's author gone, a watched person's deletion (finding 174)
    | { state: 'removed'; byReddit: boolean; edited: number; titled?: true; authorGone?: true }
    | { state: 'banner' }
    | { state: 'deleted' }

const squash = (text: string | null | undefined) => (text || '').replace(/\s+/g, ' ').trim()
const textOf = (el: Element | null | undefined) => squash(el?.textContent)
const titleOf = (text: string) => (text.length <= MAX_TITLE ? text : '')
const scoreOf = (value: string | null) => {
    if (!value || !/^-?\d{1,9}$/.test(value.trim())) return undefined
    return Number(value.trim())
}
// A post's text as kept: its reduced HTML, or past the cap its words alone,
// or none
const keptText = (box: Element | null | undefined): string => {
    if (!box) return ''
    const html = keptPostHTML(box)
    if (html.length <= MAX_KEPT_POST_HTML) return html
    const text = keptCommentText(box)
    return text.length <= MAX_KEPT_POST_HTML ? text : ''
}
interface Reader {
    me: string
}
const isOwn = (author: string, { me }: Reader) => !!me && author.toLowerCase() === me.toLowerCase()

// New reddit's post element of this post: by its id attribute
export const newRedditPostEl = (post: string) =>
    Array.from(document.querySelectorAll('shreddit-post')).find(
        el => attributeOf(el, getMarkupConfig().postIdAttributes) === post,
    )
// Old reddit's: the .thing.link of #siteTable with its fullname, or with none,
// as a post removed and then deleted has (P2, save 65), its id in its address
export const oldRedditPostEl = (post: string) =>
    Array.from(document.querySelectorAll('#siteTable > .thing.link')).find(
        el =>
            (el.getAttribute('data-fullname') || getFullIDsFromPath(el.getAttribute('data-permalink') || '')[0]) ===
            post,
    )

const hasBanner = (el: Element) =>
    getMarkupConfig().postBannerSlots.some(slot => !!el.querySelector(`:scope > [slot="${slot}"]`))

// New reddit's text of a post, on its thread page and on its cards alike: the
// "-post-rtjson-content" box in its text slot, which on a card sits inside a
// link to the thread (Phase 0, saves 27 to 31 and 37 to 46b). With no text
// slot the post has no text; a slot without that box is a shape not seen,
// whose text isn't read.
const newRedditText = (el: Element, post: string): string | undefined => {
    const slot = el.querySelector(':scope > [slot="text-body"]')
    if (!slot) return ''
    const box = slot.querySelector(`[id="${post}-post-rtjson-content"]`)
    return box ? keptText(box) : undefined
}

// A thread page's post on new reddit
const newRedditPost = (el: Element, post: string, subreddit: string, reader: Reader, seen: number) => {
    const title = titleOf(squash(el.getAttribute('post-title')) || textOf(el.querySelector(':scope > [slot="title"]')))
    if (!title) return undefined
    const author = el.getAttribute('author') || ''
    const authorGone = !author || author === DELETED_AUTHOR || el.hasAttribute('is-author-deleted')
    if (author === VIEWER_BLOCKED || (!authorGone && isOwn(author, reader))) return undefined
    // Reddit's stand-in with the author kept is its own removal, whose edit
    // the page can't show; with the author gone nothing says whose it is, but
    // a watched person's copy goes (authorGone, finding 174)
    if (isRedditRemovalText(title)) {
        return {
            state: 'removed',
            byReddit: true,
            edited: EDIT_UNSHOWN,
            titled: true,
            ...(authorGone && { authorGone: true as const }),
        } as const
    }
    // The moderators' stand-in, whatever its author: a post removed and then
    // deleted keeps it (P2, 1pq8228), a removal, but for a watched person's
    // copy, whose deletion wins (authorGone, finding 174)
    if (isModeratorTitleStandIn(title)) {
        return {
            state: 'removed',
            byReddit: false,
            edited: NOT_EDITED,
            ...(authorGone && { authorGone: true as const }),
        } as const
    }
    if (isTitleStandIn(title)) return undefined
    if (hasBanner(el)) return authorGone ? ({ state: 'deleted' } as const) : ({ state: 'banner' } as const)
    const link = el.getAttribute('content-href') || ''
    const html = newRedditText(el, post)
    const read: PagePost = {
        id: post,
        subreddit:
            el.getAttribute('subreddit-name') || getFullIDsFromPath(el.getAttribute('permalink') || '')[3] || subreddit,
        author: authorGone ? DELETED_AUTHOR : author,
        created: utcMs(el.getAttribute('created-timestamp')),
        title,
        ...(html !== undefined && { html }),
        ...(isExternalLink(link) && { link }),
        ...(scoreOf(el.getAttribute('score')) !== undefined && { score: scoreOf(el.getAttribute('score')) }),
        seen,
    }
    return { state: 'live', post: read } as const
}

// A thread page's post on old reddit. Its text, on its thread page, is open
// in its expando: a .md in its words box, or the box holding "[removed]" or
// "[deleted]" alone, with no .md (P1, P2: saves 25 and 65).
const oldRedditPost = (el: Element, post: string, subreddit: string, reader: Reader, seen: number) => {
    const title = titleOf(textOf(el.querySelector(':scope > .entry a.title')))
    if (!title) return undefined
    const author = el.getAttribute('data-author') || ''
    const authorGone = !author || author === DELETED_AUTHOR
    if (author === VIEWER_BLOCKED || (!authorGone && isOwn(author, reader))) return undefined
    const box = el.querySelector(':scope > .entry .usertext-body')
    const md = box?.querySelector('.md')
    const boxWords = box && !md ? textOf(box) : ''
    // Reddit's own: its title stand-in, or its admin_takedown box, with the
    // author kept, over the "[removed]" that box holds; with the edit the
    // tagline shows of the text
    if (!authorGone && (isRedditRemovalText(title) || isOldRedditTakedown(el))) {
        const edit = el.querySelector(':scope > .entry .tagline time.edited-timestamp')
        return {
            state: 'removed',
            byReddit: true,
            edited: edit ? utcMs(edit.getAttribute('datetime')) || EDITED_UNTIMED : NOT_EDITED,
            ...(isRedditRemovalText(title) && { titled: true as const }),
        } as const
    }
    // With the author gone, Reddit's stand-in says nothing of whose it is, but
    // a watched person's copy goes (authorGone, finding 174)
    if (isRedditRemovalText(title)) {
        return { state: 'removed', byReddit: true, edited: NOT_EDITED, authorGone: true } as const
    }
    // The moderators' stand-in, or "[removed]" in a box Reddit didn't mark as
    // its own, whatever its author (the user's 12-02 call, as for comments),
    // and with the author gone a watched person's deletion (finding 174)
    if (isModeratorTitleStandIn(title) || (boxWords === '[removed]' && !isOldRedditTakedown(el))) {
        return {
            state: 'removed',
            byReddit: false,
            edited: NOT_EDITED,
            ...(authorGone && { authorGone: true as const }),
        } as const
    }
    // Reddit's box with the author gone says nothing of whose it is either,
    // but a watched person's copy goes (finding 174)
    if (isOldRedditTakedown(el)) {
        return { state: 'removed', byReddit: true, edited: NOT_EDITED, authorGone: true } as const
    }
    if (boxWords === '[deleted]') return { state: 'deleted' } as const
    if (isTitleStandIn(title) || (box && !md && boxWords)) return undefined
    // Its author deleted it: old reddit draws it with the class deleted and no
    // fullname (P2, save 65), and a link or title-only post has no words box
    // to say "[deleted]" (Review 40's note after its held lows). A thing with
    // no fullname and no such class is a shape not seen, which says nothing.
    if (el.classList.contains('deleted')) return { state: 'deleted' } as const
    if (!el.getAttribute('data-fullname')) return undefined
    const link = el.getAttribute('data-url') || ''
    const read: PagePost = {
        id: post,
        subreddit: el.getAttribute('data-subreddit') || subreddit,
        author: authorGone ? DELETED_AUTHOR : author,
        created:
            Number(el.getAttribute('data-timestamp')) ||
            utcMs(el.querySelector(':scope > .entry .tagline time')?.getAttribute('datetime')),
        title,
        html: keptText(md),
        ...(isExternalLink(link) && { link }),
        ...(scoreOf(el.getAttribute('data-score')) !== undefined && { score: scoreOf(el.getAttribute('data-score')) }),
        seen,
    }
    return { state: 'live', post: read } as const
}

// The post at the top of this thread's page, if the page shows it yet
export const threadPostEl = (isNewReddit: boolean, post: string) =>
    POST.test(post) ? (isNewReddit ? newRedditPostEl(post) : oldRedditPostEl(post)) : undefined

// What that element shows. Nothing on a moderator's view: their page shows a
// removed post whole, and reading it as live would clear its known removal
// (K2's rule, for posts).
export const threadPost = (
    isNewReddit: boolean,
    el: Element,
    { post, subreddit, me }: { post: string; subreddit: string; me: string },
    seen: number,
): PostOnPage | undefined => {
    if (isModeratorView()) return undefined
    return (isNewReddit ? newRedditPost : oldRedditPost)(el, post, subreddit, { me }, seen)
}

// Where a thread page's post's copy goes when the page shows it removed, and
// what it stands in for. On new reddit, right under the post, where the
// extension's post note goes (content-reddit.ts), and in its place. On old
// reddit, in the post's entry after its text's place, with the "[removed]"
// Reddit left there alone in its words' box (P1, P2: saves 25 and 65) hidden,
// and the note at the top of the page too. Its link only where the page no
// longer shows the same one.
export const showThreadPostCopy = (isNewReddit: boolean, el: Element, copy: ShownCopy, state: CopyState) => {
    const pageLink = el.getAttribute(isNewReddit ? 'content-href' : 'data-url') || ''
    const shown = copy.link && pageLink === copy.link ? { ...copy, link: undefined } : copy
    const note = postNoteOf(copy.id)
    if (isNewReddit) return placePostCopy(el, shown, state, [note])
    const entry = el.querySelector(':scope > .entry')
    const box = entry?.querySelector('.usertext-body')
    const removedWords = box && !box.querySelector('.md') ? box : undefined
    const after = entry?.querySelector(':scope > .expando') || entry?.querySelector(':scope > .top-matter')
    return after ? placePostCopy(after, shown, state, [removedWords, note]) : undefined
}

// --- A community's pages of posts ---

// A card: new reddit's <shreddit-post>, each in an <article> of the feed or of
// a batch Reddit's script adds (Phase 0, saves 04, 12 and 27 to 31; its ads
// are <shreddit-ad-post>, never read); old reddit's .thing.link in #siteTable,
// never a promoted one
const NEW_REDDIT_CARD = 'article > shreddit-post'
const OLD_REDDIT_CARD = '#siteTable > .thing.link'
// The layout every saved card had, which draws a post's whole text (P3)
const WHOLE_TEXT_VIEW = 'cardView'
const sameCommunity = (subreddit: string, community: string) => subreddit.toLowerCase() === community.toLowerCase()

// What a card shows of its post read live, of the community the page is. Its
// text comes only from new reddit's cards in the layout and the shape every
// saved card with a text had: the text's box directly in its text slot (P3).
// Any other card is a read that lists the post: old reddit's, whose text opens
// only on a click; another layout, which may leave the text out; a pinned
// post's slim card, whose slot sits deeper (save 31); and a card with no text
// slot, which can't say a text is gone. So no card writes an empty text over a
// kept one.
export const cardPost = (
    isNewReddit: boolean,
    el: Element,
    community: string,
    me: string,
    seen: number,
): PagePost | undefined => {
    const post = listedPost(isNewReddit, el, me, seen, community)
    return post && sameCommunity(post.subreddit, community) ? post : undefined
}
// The same of a card of any community, as a person's profile page lists them
// (Step 4, archive-profile.ts), its community the card's own. Never a card
// K2's marks show removed, as a moderator's view would draw it, which read
// live would clear a known removal (held low 172).
export const listedPost = (
    isNewReddit: boolean,
    el: Element,
    me: string,
    seen: number,
    community = '',
): PagePost | undefined => {
    const id = isNewReddit
        ? attributeOf(el, getMarkupConfig().postIdAttributes)
        : el.getAttribute('data-fullname') || ''
    if (!POST.test(id) || (!isNewReddit && el.getAttribute('data-promoted') === 'true')) return undefined
    if (isNewReddit ? newRedditPostMarkedRemoved(el) : oldRedditMarkedRemoved(el)) return undefined
    const shown = (isNewReddit ? newRedditPost : oldRedditPost)(el, id, community, { me }, seen)
    if (shown?.state !== 'live') return undefined
    if (isNewReddit && el.getAttribute('view-type') === WHOLE_TEXT_VIEW && shown.post.html) return shown.post
    const { html: _, ...listed } = shown.post
    return listed
}

// Reddit's own removal a card shows, on a community's pages of posts or a
// person's profile page ("Reddit's own removals"): its title stand-in over a
// post whose author is kept, a real one and not the reader, with the edit the
// card shows of its text. Old reddit's card shows it in its tagline, as its
// thread page does (save 05); new reddit's cards show none (held low 164:
// 1yckcan, edited, shows none on its cards, saves 28 to 31), so they say they
// can't. Only the title: no card opens its text's box, where old reddit's
// admin_takedown would show. Never a promoted card, nor one K2's marks show
// removed, as a moderator's view draws it.
export const cardRedditMark = (
    isNewReddit: boolean,
    el: Element,
    me: string,
): { id: string; subreddit: string; author: string; mark: RedditPostMark } | undefined => {
    const id = isNewReddit
        ? attributeOf(el, getMarkupConfig().postIdAttributes)
        : el.getAttribute('data-fullname') || ''
    if (!POST.test(id) || (!isNewReddit && el.getAttribute('data-promoted') === 'true')) return undefined
    if (isNewReddit ? newRedditPostMarkedRemoved(el) : oldRedditMarkedRemoved(el)) return undefined
    const shown: PostOnPage | undefined = (isNewReddit ? newRedditPost : oldRedditPost)(el, id, '', { me }, 0)
    if (shown?.state !== 'removed' || !shown.byReddit || !shown.titled || shown.authorGone) return undefined
    const subreddit = isNewReddit
        ? el.getAttribute('subreddit-name') || getFullIDsFromPath(el.getAttribute('permalink') || '')[3] || ''
        : el.getAttribute('data-subreddit') || ''
    const author = el.getAttribute(isNewReddit ? 'author' : 'data-author') || ''
    return { id, subreddit, author, mark: { edited: shown.edited, title: true } }
}

// How long an ask the background put off waits, as a thread page's does
const ASK_AGAIN_MS = 60 * 1000

// The copies of what a page of cards lists under Reddit's own mark, asked for
// as its cards are read: each card's mark named, the background weighing it
// before anything is marked, and each copy drawn in its card's place (draw)
// while the card is there, the drawing saying whether it still shows the
// mark. A card Reddit draws again is asked for again only once the copy drawn
// is gone from the page, as when Reddit draws its whole feed again. What the
// background puts off is asked again in a minute; an ask it doesn't answer
// isn't. Its copies come down when it stops.
export class MarkedCards<Mark> {
    stopped = false
    private waiting = new Map<string, { el: Element; mark: Mark }>()
    private drawn = new Set<string>()
    private asking = false
    private again?: ReturnType<typeof setTimeout>
    private askAfter = 0

    constructor(
        private ask: (ids: string[], marks: Record<string, Mark>) => Promise<any>,
        private draw: (el: Element, copy: ShownCopy) => boolean,
    ) {}

    add(id: string, el: Element, mark: Mark) {
        if (this.stopped || (this.drawn.has(id) && copyShown(id))) return
        this.waiting.set(id, { el, mark })
        this.askSoon()
    }
    forgotten(ids: string[]) {
        ids.forEach(id => this.drawn.delete(id))
    }

    private askSoon() {
        if (this.stopped || this.asking || this.again || !this.waiting.size) return
        const wait = this.askAfter - Date.now()
        if (wait > 0) {
            this.again = setTimeout(() => {
                this.again = undefined
                this.askSoon()
            }, wait)
            return
        }
        this.asking = true
        this.askAll()
            .catch(() => {})
            .finally(() => {
                this.asking = false
                this.askSoon()
            })
    }

    private async askAll() {
        while (this.waiting.size && !this.stopped && Date.now() >= this.askAfter) {
            const batch = [...this.waiting].slice(0, MAX_ASKED)
            batch.forEach(([id]) => this.waiting.delete(id))
            const cards = new Map(batch)
            const ids = batch.map(([id]) => id)
            const answer = await this.ask(ids, Object.fromEntries(batch.map(([id, { mark }]) => [id, mark])))
            if (this.stopped) return
            for (const copy of (answer?.copies || []) as ShownCopy[]) {
                const card = cards.get(copy.id)
                if (card?.el.isConnected && !copy.deleted && this.draw(card.el, copy)) this.drawn.add(copy.id)
            }
            const later = ((answer?.later as string[]) || []).filter(id => cards.has(id) && !this.waiting.has(id))
            if (!later.length) continue
            later.forEach(id => this.waiting.set(id, cards.get(id)!))
            this.askAfter = Date.now() + ASK_AGAIN_MS
        }
    }

    stop() {
        if (this.stopped) return
        this.stopped = true
        clearTimeout(this.again)
        this.waiting.clear()
        removeKeptCopies([...this.drawn])
    }
}

// A card's post's copy, drawn after it red while the card still shows
// Reddit's title over that post
export const drawCardCopy = (isNewReddit: boolean, me: string) => (el: Element, copy: ShownCopy) =>
    !!copy.removedAt &&
    cardRedditMark(isNewReddit, el, me)?.id === copy.id &&
    !!placeCardCopy(isNewReddit, el, copy, copy.byReddit ? 'reddit' : 'removed')

// The longest a slice of reading runs, idle or not
const SLICE_MS = 10
type Deadline = { timeRemaining: () => number }
const whenIdle = (task: (deadline: Deadline) => void) => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(task, { timeout: 2000 })
    else setTimeout(() => task({ timeRemaining: () => SLICE_MS }), 0)
}

// One arrival on a community's page of posts (its front page, new, hot, best,
// top or rising): the cards the server sent and those Reddit's script adds as
// the person scrolls, read in idle slices and sent every few seconds, and at
// once when the tab is hidden or the next arrival starts. A card met before in
// this document, as Back puts a left page's nodes back, isn't read again. On
// its new posts, each list of cards that came at once is judged too
// (archive-new-posts.ts). On every one, a card of its community under
// Reddit's title asks for its post's copy, drawn after the card (MarkedCards).
// Nothing on a moderator's view, whose cards carry the moderators' menus.
export class PostsPage {
    readonly path = window.location.pathname
    stopped = false
    private queue = new Map<Element, number>()
    private reading = false
    private toSave: PagePost[] = []
    private sendTimer?: ReturnType<typeof setTimeout>
    private watch?: MutationObserver
    private judge?: NewPosts
    private marked?: MarkedCards<RedditPostMark>

    constructor(
        private isNewReddit: boolean,
        // As the address names it
        private community: string,
        private from: ListedPostSource,
        private me: string,
        private met: WeakSet<Element>,
        presentSeen: number,
    ) {
        if (isModeratorView()) {
            this.stopped = true
            return
        }
        const selector = isNewReddit ? NEW_REDDIT_CARD : OLD_REDDIT_CARD
        if (from === 'new') this.judge = new NewPosts(isNewReddit, community)
        this.marked = new MarkedCards(
            (ids, reddit) => message({ action: ARCHIVE_POSTS_SHOW, community, ids, reddit }),
            drawCardCopy(isNewReddit, me),
        )
        const fresh = Array.from(document.querySelectorAll(selector)).filter(el => this.take(el, presentSeen))
        // The server's list, judged by its render line on old reddit, and on
        // new reddit by when it came, as is a fresh list a move within the
        // document brought
        if (this.judge && isNewReddit) this.judgeLists(fresh, presentSeen, window.location.search)
        else this.judge?.arrival(serverList(), pageRenderedAt(), window.location.search).catch(() => {})
        this.watch = new MutationObserver(records => this.added(records, selector))
        this.watch.observe(document, { childList: true, subtree: true })
        document.addEventListener('visibilitychange', this.whenHidden)
        window.addEventListener('pagehide', this.whenLeft)
        this.readSoon()
    }

    // Shown again from the back/forward cache: the same cards, read already
    recount() {}
    // Copies dropped come down wherever they're drawn (archive-fill.ts
    // dropKeptCopies): only the judge, on its new posts, counts them
    dropped(ids: string[]) {
        this.judge?.dropped(ids)
    }
    forgotten(ids: string[]) {
        this.judge?.forgotten(ids)
        this.marked?.forgotten(ids)
    }

    private take(el: Element, seen: number) {
        if (this.met.has(el)) return false
        this.met.add(el)
        this.queue.set(el, seen)
        return true
    }

    // The cards one change to the page added, each read once, and on new
    // reddit's new posts judged by the list they came in
    private added(records: MutationRecord[], selector: string) {
        if (this.stopped) return
        const now = Date.now()
        const fresh: Element[] = []
        for (const record of records) {
            for (const node of Array.from(record.addedNodes)) {
                if (node.nodeType !== Node.ELEMENT_NODE) continue
                const el = node as Element
                const cards = [...(el.matches(selector) ? [el] : []), ...Array.from(el.querySelectorAll(selector))]
                for (const card of cards) if (this.take(card, now)) fresh.push(card)
            }
        }
        if (!fresh.length) return
        this.readSoon()
        // Judged only while the address still shows this page
        if (this.judge && this.isNewReddit && window.location.pathname === this.path) this.judgeLists(fresh, now, '')
    }

    // New reddit's cards that came at once, judged by the list each is in: the
    // feed's own, which the server sent or a move within the document brought,
    // or a batch Reddit's script added as the person scrolled, its address
    // unchanged (Phase 0, saves 27 and 31). A list holding a card met before,
    // as Back puts a left page's nodes back, isn't judged, nor are the seams
    // between lists.
    private judgeLists(fresh: Element[], at: number, search: string) {
        const came = new Set(fresh)
        const lists = new Set(fresh.map(el => el.parentElement?.parentElement).filter(Boolean) as Element[])
        for (const list of lists) {
            const cards = Array.from(list.querySelectorAll(`:scope > ${NEW_REDDIT_CARD}`))
            if (cards.every(el => came.has(el))) this.judge?.arrival(cards, at, search).catch(() => {})
        }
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
                const post = el.isConnected && cardPost(this.isNewReddit, el, this.community, this.me, seen)
                if (post) this.toSave.push(post)
                else if (el.isConnected) this.markOf(el)
                if (performance.now() >= until) break
            }
            this.sendSoon()
            this.readSoon()
        })
    }

    // Reddit's title over a card of its community: its copy asked for
    private markOf(el: Element) {
        const marked = cardRedditMark(this.isNewReddit, el, this.me)
        if (marked && sameCommunity(marked.subreddit, this.community)) this.marked?.add(marked.id, el, marked.mark)
    }

    private sendSoon() {
        if (this.sendTimer || this.stopped || !this.toSave.length) return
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
        while (this.toSave.length) {
            const posts = this.toSave.splice(0, MAX_SAVE_BATCH)
            message({ action: ARCHIVE_POSTS_SAVE, community: this.community, from: this.from, posts })
        }
    }

    // Moving to another page sends what was read; turning the archive off or
    // clearing it drops that too
    stop(sendFirst = true) {
        if (this.stopped) return
        if (sendFirst) this.send()
        this.stopped = true
        this.watch?.disconnect()
        this.judge?.stop()
        this.marked?.stop()
        clearTimeout(this.sendTimer)
        document.removeEventListener('visibilitychange', this.whenHidden)
        window.removeEventListener('pagehide', this.whenLeft)
        this.queue.clear()
        this.toSave = []
    }
}
