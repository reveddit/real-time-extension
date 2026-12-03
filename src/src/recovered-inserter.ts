// Phase 2 of the personal archive (PERSONAL-ARCHIVE-PLAN-2026-11.md §4): a kept
// copy put back where it belongs when the page leaves its comment out
// (archive-missing.ts), labeled removed or deleted until a check of the
// comment's own page says which, and taken down if its author deleted it.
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
//   copies placed under it with it.
import { getFullIDsFromPath } from './common'
import {
    findOldRedditCommentEl,
    newRedditCommentEl,
    openComment,
    ownPart,
    PLACED,
    PLACED_CHILDREN,
} from './comment-dom'
import { KEPT_COPY, keptCopyHost, makeFoldable, noteShownCopy, unfold } from './archive-fill'
import { ShownCopy } from './archive-messages'

// A placed copy folded by its button, its replies hidden with it
const FOLDED = 'rev-folded'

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
        if (place.top) place.container.prepend(el)
        else place.container.append(el)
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

    // Where a copy with this parent goes: under a copy placed before, under the
    // parent on the page, or at the top of the thread, ahead of its comments
    private placeUnder(parent: string): { container: HTMLElement; top?: boolean } | undefined {
        const placedParent = this.placedCopy(parent)
        if (placedParent) {
            const container = childDiv(placedParent, PLACED_CHILDREN)
            // Under a folded copy, hidden with the rest of its replies
            if (placedParent.classList.contains(FOLDED)) container.style.display = 'none'
            return { container }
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
        return {
            container: this.isNewReddit
                ? childDiv(ownPart(onPage, '#comment-children') || onPage, PLACED_CHILDREN)
                : childDiv(childDiv(onPage, 'child'), 'sitetable'),
        }
    }
}
