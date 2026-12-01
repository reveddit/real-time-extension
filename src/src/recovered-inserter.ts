// Phase 2 of the personal archive (PERSONAL-ARCHIVE-PLAN-2026-11.md §4): a kept
// copy that a check of the comment's own page confirmed a moderator removed,
// put back where it belongs when the page leaves it out. Nothing calls this
// until Phase 2's checks exist. Restored from the scans' inserter (59b1dab),
// with the archive plan's review's changes:
// - only a confirmed moderator's removal is placed, of this page's thread;
// - a copy goes under its parent when the parent is on the page or placed
//   before it, the chain's top first, and otherwise waits: no orphan box;
// - no element of the page moves, and no tombstone is filled here (that's
//   archive-fill.ts);
// - the copy renders in a closed shadow root on a leaf of its own
//   (archive-fill.ts keptCopyHost), with its replies' container beside it.
import { getFullIDsFromPath } from './common'
import { findOldRedditCommentEl, newRedditCommentEl, openComment, ownPart } from './comment-dom'
import { keptCopyHost } from './archive-fill'
import { ShownCopy } from './archive-messages'

export const PLACED = 'rev-inserted-comment'
const CHILDREN = 'rev-rec-children'

export interface CheckedCopy extends ShownCopy {
    post: string
    parent: string
    // What the comment's own page showed
    verdict: 'removed' | 'deleted' | 'unknown'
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

    // Places one copy. False when it isn't a confirmed removal of this thread,
    // when the comment is on the page or placed already, or when its parent
    // isn't on the page yet.
    add(copy: CheckedCopy): boolean {
        if (copy.verdict !== 'removed' || copy.post !== this.post || !this.showsThisThread()) return false
        if (this.placed.has(copy.id) || this.onPage(copy.id)) return false
        const place = this.placeUnder(copy.parent)
        if (!place) return false
        const el = document.createElement('div')
        el.className = PLACED
        el.setAttribute('data-rev-id', copy.id)
        el.append(keptCopyHost(copy))
        if (place.top) place.container.prepend(el)
        else place.container.append(el)
        this.placed.set(copy.id, el)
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

    // Where a copy with this parent goes: under a copy placed before, under the
    // parent on the page, or at the top of the thread, ahead of its comments
    private placeUnder(parent: string): { container: HTMLElement; top?: boolean } | undefined {
        const placedParent = this.placed.get(parent)
        if (placedParent) return { container: childDiv(placedParent, CHILDREN) }
        if (parent === this.post) {
            const top = this.isNewReddit
                ? document.querySelector('shreddit-comment-tree')
                : document.querySelector('.commentarea > .sitetable')
            return top ? { container: top as HTMLElement, top: true } : undefined
        }
        if (!parent.startsWith('t1_')) return undefined
        const onPage = this.isNewReddit ? newRedditCommentEl(parent) : findOldRedditCommentEl(parent)
        if (!onPage) return undefined
        openComment(onPage)
        return {
            container: this.isNewReddit
                ? childDiv(ownPart(onPage, '#comment-children') || onPage, CHILDREN)
                : childDiv(childDiv(onPage, 'child'), 'sitetable'),
        }
    }
}
