// Phase 2 of the personal archive (PERSONAL-ARCHIVE-PLAN-2026-11.md §4): a kept
// copy put back where it belongs when the page leaves its comment out
// (archive-missing.ts), labeled removed or deleted until a check of the
// comment's own page says which, and left a tombstone, its author and words
// gone, if its author deleted it (archive-fill.ts dropKeptCopies).
// Restored from the scans' inserter (59b1dab), with the archive plan's review's
// changes:
// - only a copy of this page's thread is placed;
// - a copy goes under its parent when the parent is on the page or placed
//   before it, the chain's top first, and otherwise waits: no orphan box;
// - no element of the page moves, and no tombstone is filled here (that's
//   archive-fill.ts);
// - the copy renders in a closed shadow root on a leaf of its own
//   (archive-fill.ts keptCopyHost), with its replies' container beside it;
// - a copy placed before, by another click or before Back, counts as placed,
//   and its replies go under it;
// - it folds as Reddit's comments do (archive-fill.ts makeFoldable), the
//   copies placed under it with it;
// - among the comments beside it, it goes where the page's sort would put it,
//   as far as what's kept of it tells, and never above a stickied comment (the
//   user, 12-03), and it lines up with them (lineUp).
import { DELETED_AUTHOR, getFullIDsFromPath } from './common'
import {
    commentIdOf,
    findOldRedditCommentEl,
    isStickied,
    newRedditCommentEl,
    newRedditScore,
    oldRedditScore,
    openComment,
    ownPart,
    PLACED,
    PLACED_CHILDREN,
    utcMs,
} from './comment-dom'
import { KEPT_COPY, keptCopyHost, makeFoldable, noteShownCopy, unfold } from './archive-fill'
import { ShownCopy } from './archive-messages'

// A placed copy folded by its button, its replies hidden with it
const FOLDED = 'rev-folded'
const REDDIT_COMMENTS = 'shreddit-comment, .thing.comment'
const COMMENTS = `${REDDIT_COMMENTS}, .${PLACED}`

// A copy placed on the page, by any inserter of this run or an earlier one
export const placedCopy = (id: string): HTMLElement | undefined =>
    document.querySelector<HTMLElement>(`.${PLACED}[data-rev-id="${id}"]`) || undefined
export const placedIds = (): string[] =>
    Array.from(document.querySelectorAll(`.${PLACED}[data-rev-id]`), el => el.getAttribute('data-rev-id') || '')

// Opens what folds a copy, as when its line in the note is clicked: its own
// fold, those of the copies it's placed under, and Reddit's comments around it
export function revealCopy(el: Element) {
    for (let at = el.closest(`.${PLACED}`); at; at = at.parentElement?.closest(`.${PLACED}`) || null) {
        const host = at.querySelector(`:scope > .${KEPT_COPY}`)
        if (host) unfold(host)
    }
    const comment = el.closest('shreddit-comment, .thing.comment')
    if (comment) openComment(comment)
}

export interface PlacedCopy extends ShownCopy {
    post: string
    parent: string
}

// A container's direct child of a class, made when it isn't there yet
const childDiv = (host: Element, className: string): HTMLElement => {
    let child = Array.from(host.children).find(el => el.classList.contains(className)) as HTMLElement | undefined
    if (!child) {
        child = document.createElement('div')
        child.className = className
        host.append(child)
    }
    return child
}

// The page's sort, where what's kept of a copy tells its place in it: by score
// for best and top, by time for new and old, and old reddit's live, which is
// new's. Controversial, Q&A and random go by what isn't kept, so there a copy
// goes after the comments beside it.
type By = 'score' | 'created'
interface Order {
    by: By
    down: boolean
}
const ORDERS: Record<string, Order> = {
    confidence: { by: 'score', down: true },
    top: { by: 'score', down: true },
    new: { by: 'created', down: true },
    live: { by: 'created', down: true },
    old: { by: 'created', down: false },
}
// Old reddit's sort menu names three of them its own way
const MENU_NAMES: Record<string, string> = { best: 'confidence', 'live (beta)': 'live', 'q&a': 'qa' }
// The sort the address asks for, else the one the page says it shows, else
// Reddit's default, best
const pageOrder = (isNewReddit: boolean): Order | undefined => {
    const shown = isNewReddit
        ? document.querySelector('shreddit-comment-tree-stats[sort]')?.getAttribute('sort')
        : document.querySelector('.commentarea .menuarea .dropdown.lightdrop .selected')?.textContent?.trim()
    const sort = (new URLSearchParams(window.location.search || '').get('sort') || shown || 'confidence').toLowerCase()
    return ORDERS[MENU_NAMES[sort] || sort]
}

// What each placed copy's place goes by, as kept
const keptOrder = new WeakMap<Element, Partial<Record<By, number>>>()
// What a comment beside a copy shows of what the sort goes by: nothing for a
// score its community hides, nor for a tombstone's, which isn't its comment's
const orderValue = (el: Element, by: By): number | undefined => {
    if (el.classList.contains(PLACED)) return keptOrder.get(el)?.[by]
    if (el.matches('shreddit-comment')) {
        if (by === 'created') return utcMs(el.getAttribute('created')) || undefined
        return el.getAttribute('author') === DELETED_AUTHOR ? undefined : newRedditScore(el, commentIdOf(el))
    }
    if (by === 'created')
        return utcMs(el.querySelector(':scope > .entry .tagline time')?.getAttribute('datetime')) || undefined
    return oldRedditScore(el)
}

// Lengths, in pixels, that line a placed copy up with Reddit's comments beside
// it (content.css, and the gutter of archive-fill.ts's shadow root), each read
// from one of them: lead, from where its list's content starts to the
// comment's edge; text, from that edge to its words; avatar, the width of new
// reddit's column of avatars; reply, from the edge to where its replies' list
// starts; line, where the line beside its replies runs, from that list's start;
// inset, how far its words' column starts left of its words, new reddit's (the
// column your own removed comment's red line runs down, content.css
// .rev-removed-highlight)
interface Layout {
    lead: number
    text: number
    avatar: number
    reply: number
    line: number
    inset: number
}
// For a page with none of Reddit's comments drawn: new reddit's as of 12-03
const NEW_REDDIT_LAYOUT: Layout = { lead: 0, text: 40, avatar: 32, reply: 0, line: 16, inset: 8 }
const OLD_REDDIT_LAYOUT: Layout = { lead: 0, text: 0, avatar: 0, reply: 16, line: -1, inset: 0 }

const leftOf = (el: Element) => el.getBoundingClientRect().left
const px = (value: string) => parseFloat(value) || 0
// Where an element's content starts, inside its border and padding
const contentLeft = (el: Element) => {
    const style = getComputedStyle(el)
    return leftOf(el) + px(style.borderLeftWidth) + px(style.paddingLeft)
}
// Laid out, not inside a folded comment
const drawn = (el: Element | null | undefined): el is Element =>
    !!el && typeof el.getClientRects === 'function' && el.getClientRects().length > 0
const sane = (layout: Layout) => (Object.values(layout).every(Number.isFinite) ? layout : undefined)

// A drawn comment of Reddit's own layout: new reddit's by its row of who wrote
// it, its words past the column of avatars and the row's own padding; old
// reddit's by its entry, beside its voting arrows
function layoutOf(comment: Element, isNewReddit: boolean): Layout | undefined {
    const list = comment.parentElement
    if (!list || !drawn(comment)) return undefined
    const edge = leftOf(comment)
    const lead = edge - contentLeft(list)
    if (isNewReddit) {
        const meta = ownPart(comment, '[slot="commentMeta"]')
        if (!drawn(meta)) return undefined
        // The row's space before who wrote it, its padding on Reddit's pages of
        // 2026 and its margin on those of 2025, starts where its column of
        // avatars ends
        const style = getComputedStyle(meta)
        const avatar = leftOf(meta) - px(style.marginLeft) - edge
        if (avatar <= 0) return undefined
        const replies = ownPart(comment, '#comment-children')
        const reply = drawn(replies) ? contentLeft(replies) - edge : 0
        const inset = px(style.marginLeft) + px(style.paddingLeft)
        return sane({ lead, text: avatar + inset, avatar, reply, line: avatar / 2 - reply, inset })
    }
    const entry = comment.querySelector(':scope > .entry')
    if (!drawn(entry)) return undefined
    const child = comment.querySelector(':scope > .child')
    return sane({
        lead,
        text: leftOf(entry) - edge,
        avatar: 0,
        reply: drawn(child) ? contentLeft(child) - edge : OLD_REDDIT_LAYOUT.reply,
        line: drawn(child) ? leftOf(child) - contentLeft(child) : OLD_REDDIT_LAYOUT.line,
        inset: 0,
    })
}

// Sets the lengths on a placed copy, or on a list of replies it makes
const lineUp = (el: HTMLElement, layout: Layout) => {
    for (const [name, value] of Object.entries(layout))
        el.style.setProperty(`--rev-${name}`, `${Math.round(value * 10) / 10}px`)
}

// The slot a list of copies goes in among a comment's parts on Reddit's pages
// of 2025: past its buttons, where Reddit opens the box for a reply, or else
// the buttons' own, where the drawn comment has no slot for that box. Only the
// drawn comment tells, so until Reddit's script draws it the list waits in the
// box's slot, which every build of that script seen draws (comment-client-js,
// 2025). True once the comment is drawn.
const slotPastButtons = (list: HTMLElement, comment: Element): boolean => {
    const drawn = !!comment.shadowRoot?.querySelector('slot[name="actionRow"]')
    const box = comment.shadowRoot?.querySelector('slot[name="next-reply"]')
    list.setAttribute('slot', drawn && !box ? 'actionRow' : 'next-reply')
    return drawn
}
// Slotted again until the comment is drawn, for half a minute: Reddit's script
// may come well after the copies, on a slow connection
const DRAW_WAIT_MS = 250
const DRAW_TRIES = 120
const slotOnceDrawn = (list: HTMLElement, comment: Element, tries = DRAW_TRIES) => {
    if (slotPastButtons(list, comment) || tries <= 0 || !list.isConnected) return
    setTimeout(() => slotOnceDrawn(list, comment, tries - 1), DRAW_WAIT_MS)
}

export class RecoveredCommentInserter {
    private placed = new Map<string, HTMLElement>()

    constructor(
        private isNewReddit: boolean,
        private post: string,
    ) {}

    // Places one copy, in the host given (archive-fill.ts keptCopyHost). False
    // when it isn't of this thread, when the comment is on the page or placed
    // already, or when its parent isn't on the page yet.
    add(copy: PlacedCopy, host: HTMLElement = keptCopyHost(copy)): boolean {
        if (copy.post !== this.post || !this.showsThisThread()) return false
        if (this.placedCopy(copy.id) || this.onPage(copy.id)) return false
        const place = this.placeUnder(copy.parent)
        if (!place) return false
        const el = document.createElement('div')
        el.className = PLACED
        el.setAttribute('data-rev-id', copy.id)
        el.append(host)
        makeFoldable(host, this.isNewReddit, folded => {
            el.classList.toggle(FOLDED, folded)
            const replies = el.querySelector<HTMLElement>(`:scope > .${PLACED_CHILDREN}`)
            if (replies) replies.style.display = folded ? 'none' : ''
        })
        keptOrder.set(el, { score: copy.score, created: copy.created || undefined })
        // Read before it goes in, which would lay the page out again
        lineUp(el, this.lengths(place.container, place.top))
        this.insert(el, place.container)
        this.placed.set(copy.id, el)
        noteShownCopy(copy.id, el)
        return true
    }

    get placedCount() {
        return this.placed.size
    }

    private showsThisThread() {
        const tree = this.isNewReddit && document.querySelector('shreddit-comment-tree')?.getAttribute('post-id')
        return getFullIDsFromPath(window.location.pathname)[0] === this.post && (!tree || tree === this.post)
    }

    private onPage = (id: string) => !!(this.isNewReddit ? newRedditCommentEl(id) : findOldRedditCommentEl(id))
    // Placed by this inserter while still on the page, or by another before
    // it. Reddit drawing the tree anew, as when the sort changes, takes the
    // copies with the old one, and the next check places them again.
    private placedCopy = (id: string): HTMLElement | undefined => {
        const el = this.placed.get(id)
        return el?.isConnected ? el : placedCopy(id)
    }

    // The list a copy with this parent goes in, and whether it's the thread's
    // own: under a copy placed before, among the replies of the parent on the
    // page, or among the thread's comments
    private placeUnder(parent: string): { container: HTMLElement; top: boolean } | undefined {
        const placedParent = this.placedCopy(parent)
        if (placedParent) {
            const container = childDiv(placedParent, PLACED_CHILDREN)
            // Under a folded copy, hidden with the rest of its replies
            if (placedParent.classList.contains(FOLDED)) container.style.display = 'none'
            return { container, top: false }
        }
        if (parent === this.post) {
            // New reddit's comments sit in a part of the tree, after its own parts
            const tree = this.isNewReddit && document.querySelector('shreddit-comment-tree')
            const top = this.isNewReddit
                ? tree && (tree.querySelector('shreddit-comment')?.parentElement || tree)
                : document.querySelector('.commentarea > .sitetable')
            return top ? { container: top as HTMLElement, top: true } : undefined
        }
        if (!parent.startsWith('t1_')) return undefined
        const onPage = this.isNewReddit ? newRedditCommentEl(parent) : findOldRedditCommentEl(parent)
        if (!onPage) return undefined
        openComment(onPage)
        if (!this.isNewReddit) return { container: childDiv(childDiv(onPage, 'child'), 'sitetable'), top: false }
        const replies = ownPart(onPage, '#comment-children')
        if (replies) return { container: replies, top: false }
        // A comment with no replies drawn has no list for them: a list of the
        // copies' own, past its words and buttons, lined up as its replies' is
        const layout = this.lengths(onPage.parentElement || onPage, !onPage.parentElement?.closest('shreddit-comment'))
        const actionRow = ownPart(onPage, '[slot="actionRow"]')
        if (actionRow?.parentElement === onPage)
            return { container: this.slottedList(onPage, actionRow, layout), top: false }
        const list = childDiv(actionRow?.parentElement?.parentElement || onPage, PLACED_CHILDREN)
        lineUp(list, layout)
        return { container: list, top: false }
    }

    // On Reddit's pages of 2025 a comment draws itself in its own shadow root,
    // its parts and replies straight under it, each shown where its slot is
    // there, the list its replies show in too. So the copies' list goes in the
    // slot past its buttons, where Reddit opens the box for a reply: under the
    // buttons, ahead of Reddit's replies (slotPastButtons). Never a slot named
    // children, which is how Reddit's list of replies takes in a reply,
    // renaming its slot. The slot starts where the comment's replies do, past
    // its column of avatars, so the list reaches back to where their list
    // would start, as far as they start past the edge of the comment they
    // reply to, for its line and its copies to line up with them.
    private slottedList(comment: Element, actionRow: Element, layout: Layout): HTMLElement {
        let list = comment.querySelector<HTMLElement>(`:scope > .${PLACED_CHILDREN}`)
        if (!list) {
            list = document.createElement('div')
            list.className = PLACED_CHILDREN
            // Past the box for a reply too, which then opens above the copies
            ;(comment.querySelector(':scope > [slot="next-reply"]') || actionRow).after(list)
            slotOnceDrawn(list, comment)
        } else slotPastButtons(list, comment)
        lineUp(list, { ...layout, reply: layout.reply - this.lengths(list, false).lead })
        return list
    }

    // Reddit's lengths at a level, the thread's or a reply's, read once for
    // all the copies placed at a time: they're the same for every comment of a
    // level, and each reading after a copy goes in lays the page out again
    private layouts = new Map<boolean, Layout>()
    private lengths(container: Element, top: boolean): Layout {
        let layout = this.layouts.get(top)
        if (!layout) {
            if (!this.layouts.size) setTimeout(() => this.layouts.clear())
            layout = this.layoutFor(container, top)
            this.layouts.set(top, layout)
        }
        return layout
    }

    // Puts a copy among the comments beside it, where the page's sort puts it as
    // far as what's kept of it tells: below any stickied comment, before the
    // first that the sort puts after it, passing over those that hide what it
    // goes by, or else after the last of them, ahead of Reddit's links to more
    private insert(el: HTMLElement, container: HTMLElement) {
        const beside = Array.from(container.children).filter(c => c !== el && c.matches(COMMENTS))
        let free = 0
        beside.forEach((c, i) => {
            if (isStickied(c)) free = i + 1
        })
        const order = pageOrder(this.isNewReddit)
        const own = order && keptOrder.get(el)?.[order.by]
        const later =
            order && own !== undefined
                ? beside.slice(free).find(c => {
                      const theirs = orderValue(c, order.by)
                      return theirs !== undefined && (order.down ? own > theirs : own < theirs)
                  })
                : undefined
        if (later) later.before(el)
        else if (beside.length) beside[beside.length - 1].after(el)
        else container.prepend(el)
    }

    // The layout of Reddit's comments where a copy goes: one beside it, or else
    // one at its level, the thread's or a reply. With none at its level,
    // another level's, new reddit's replies starting past their parent's
    // avatars.
    private layoutFor(container: Element, top: boolean): Layout {
        const level = this.levelLayout(container, top)
        if (level) return level
        const other = this.levelLayout(undefined, !top)
        const fallback = other || (this.isNewReddit ? NEW_REDDIT_LAYOUT : OLD_REDDIT_LAYOUT)
        return this.isNewReddit ? { ...fallback, lead: top ? 0 : fallback.avatar } : fallback
    }

    // Old reddit's comments with voting arrows first, then any: the arrows are
    // what a comment's words start past
    private levelLayout(container: Element | undefined, top: boolean): Layout | undefined {
        const beside = () => (container ? Array.from(container.children).filter(c => c.matches(REDDIT_COMMENTS)) : [])
        const level = () => this.levelComments(top)
        const voted = (comments: () => Element[]) => () => comments().filter(c => c.hasAttribute('data-fullname'))
        const lists = this.isNewReddit ? [beside, level] : [voted(beside), voted(level), beside, level]
        for (const list of lists) {
            for (const comment of list()) {
                const layout = layoutOf(comment, this.isNewReddit)
                if (layout) return layout
            }
        }
        return undefined
    }

    // Reddit's comments at the thread's own level, or replies
    private levelComments(top: boolean): Element[] {
        if (!this.isNewReddit) {
            return Array.from(
                document.querySelectorAll(
                    top
                        ? '.commentarea > .sitetable > .thing.comment'
                        : '.commentarea .child > .sitetable > .thing.comment',
                ),
            )
        }
        return Array.from(document.querySelectorAll('shreddit-comment')).filter(
            c => !c.parentElement?.closest('shreddit-comment') === top,
        )
    }
}
