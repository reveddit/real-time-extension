import { getMarkupConfig } from './markup-config'
import { DELETED_AUTHOR, getFullIDsFromPath } from './common'

// A comment's replies sit inside it, so a plain lookup can land on a reply's part
export function ownPart(comment: Element, selector: string): HTMLElement | undefined {
    return Array.from(comment.querySelectorAll(selector)).find(el => el.closest(NESTED) === comment) as
        | HTMLElement
        | undefined
}
// A copy the personal archive put back under a comment (recovered-inserter.ts)
// is a reply too, so its parts aren't the comment's own
export const PLACED = 'rev-inserted-comment'
// Where a placed copy's own replies go, beside its shadow host
export const PLACED_CHILDREN = 'rev-rec-children'
const NESTED = `shreddit-comment, .${PLACED}`

// Reddit has spelled this thingId and thing-id. Attribute names on a page read lowercase.
const commentIdAttributes = () => getMarkupConfig().commentIdAttributes.map(name => name.toLowerCase())

export const commentIdOf = (comment: Element | null | undefined): string => {
    for (const name of commentIdAttributes()) {
        const id = comment?.getAttribute(name)
        if (id) return id
    }
    return ''
}

export const commentSelector = (id?: string): string =>
    commentIdAttributes()
        .map(name => `shreddit-comment[${name}${id ? `="${id}"` : ''}]`)
        .join(', ')

export const newRedditCommentEl = (id: string) => document.querySelector(commentSelector(id)) as HTMLElement | null

// The "view on Reveddit" link content-reddit.ts puts beside a removal notice
export const REVEDDIT_LINK = 'RevedditLink'

// The first of an element's attributes, by any of its names, that has a value
export const attributeOf = (el: Element, names: string[]): string =>
    names.map(name => el.getAttribute(name.toLowerCase())).find(Boolean) || ''

// What a new reddit tombstone shows, read from its markup alone, since its
// words may follow the page's language (2026-11-27 pages):
// - a moderator's removal, kept for its replies: no author, no words of its
//   own, not marked as its author's deletion, and still carrying its post and
//   permalink, which an author's deletion loses;
// - an author's deletion: marked so.
// Anything else is neither, so nothing is filled in or dropped for it.
export function newRedditTombstone(comment: Element): 'removed' | 'deleted' | undefined {
    const markup = getMarkupConfig()
    if (comment.getAttribute('author') !== DELETED_AUTHOR) return undefined
    if (markup.authorDeletedAttributes.some(name => comment.hasAttribute(name.toLowerCase()))) return 'deleted'
    const ownWords = markup.commentTextSlots.some(slot => ownPart(comment, `[slot="${slot}"]`))
    return !ownWords &&
        attributeOf(comment, markup.commentPostAttributes) &&
        attributeOf(comment, markup.commentPermalinkAttributes)
        ? 'removed'
        : undefined
}

// Reddit collapses removed comments, and old reddit low-scored ones, with their
// replies inside, so something placed in one needs it and all around it open.
export function openComment(comment: Element) {
    let c: Element | null | undefined = comment
    for (; c; c = c.parentElement?.closest('shreddit-comment, .thing.comment')) {
        c.querySelector(':scope > details')?.setAttribute('open', '')
        expandComment(c)
    }
}

// Under the comment's words, above its own buttons, not below its replies.
// False when the comment has no row of buttons to go above.
export function addUnderComment(comment: HTMLElement, ...els: HTMLElement[]): boolean {
    const actionRow = ownPart(comment, '[slot="actionRow"]')
    if (!actionRow) return false
    actionRow.before(...els)
    openComment(comment)
    return true
}

// An old reddit comment by its fullname. A tombstone has no data-fullname, so
// its id comes from the end of its data-permalink.
export function findOldRedditCommentEl(commentId: string): HTMLElement | null {
    const byFullname = document.querySelector(`.thing.comment[data-fullname="${commentId}"]`)
    if (byFullname) return byFullname as HTMLElement
    for (const el of Array.from(document.querySelectorAll('.commentarea .thing.comment'))) {
        if (oldRedditCommentId(el) === commentId) return el as HTMLElement
    }
    return null
}

export const oldRedditCommentId = (el: Element): string =>
    el.getAttribute('data-fullname') || getFullIDsFromPath(el.getAttribute('data-permalink') || '')[1] || ''

// An old reddit tombstone has no author or fullname, and words reddit put in
// place of the comment's: "[deleted]" when its author deleted it. "[removed]"
// is isOldRedditRemoval's.
export function oldRedditTombstone(el: Element): 'deleted' | undefined {
    return oldRedditTombstoneWords(el) === DELETED_AUTHOR ? 'deleted' : undefined
}
// Old reddit's "[removed]": a moderator's removal, even one its author deleted
// afterwards (t1_n67nggh), its copy shown at once with no check
// (archive-missing.ts)
export const isOldRedditRemoval = (el: Element) => oldRedditTombstoneWords(el) === '[removed]'
const oldRedditTombstoneWords = (el: Element) =>
    el.hasAttribute('data-author') || el.hasAttribute('data-fullname')
        ? undefined
        : el.querySelector(':scope > .entry .usertext-body .md')?.textContent?.trim()

export function expandComment(el: Element) {
    if (!el.classList.contains('collapsed')) return
    el.classList.remove('collapsed')
    el.classList.add('noncollapsed')
    const btn = el.querySelector(':scope > .entry .expand')
    if (btn) btn.textContent = '[–]'
}
