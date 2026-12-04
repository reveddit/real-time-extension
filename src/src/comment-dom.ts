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

// The <details> a new reddit comment folds by: its own, or the one in the
// shadow root it draws itself in, as on Reddit's pages of 2025, its own parts
// slotted into it. Reddit's script follows the details' own toggle in both, so
// opening or folding the details opens or folds the comment. None on old
// reddit, and none on a comment not drawn yet, which stays as Reddit draws it.
const detailsOf = (comment: Element): Element | null | undefined =>
    comment.querySelector(':scope > details') || comment.shadowRoot?.querySelector('details')

// Reddit collapses removed comments, and old reddit low-scored ones, with their
// replies inside, so something placed in one needs it and all around it open.
export function openComment(comment: Element) {
    let c: Element | null | undefined = comment
    for (; c; c = c.parentElement?.closest('shreddit-comment, .thing.comment')) {
        detailsOf(c)?.setAttribute('open', '')
        expandComment(c)
    }
}

// Folds a comment as a click on its own [–] does, by Reddit's own control, so
// Reddit's script and RES's see it: new reddit's row of who wrote it, old
// reddit's [–]. Where nothing answers the click, the markup is set as Reddit
// sets it: on new reddit only once Reddit's script has had its turn, as it may
// answer the click by folding the comment itself a moment later, and a second
// fold would open it again.
export function collapseComment(comment: Element) {
    const details = detailsOf(comment)
    if (details) {
        if (!details.hasAttribute('open')) return
        details.querySelector<HTMLElement>(':scope > summary')?.click()
        setTimeout(() => details.removeAttribute('open'))
        return
    }
    if (comment.classList.contains('collapsed')) return
    const button = comment.querySelector<HTMLElement>(':scope > .entry .expand')
    button?.click()
    if (comment.classList.contains('collapsed')) return
    comment.classList.remove('noncollapsed')
    comment.classList.add('collapsed')
    if (button) button.textContent = '[+]'
}

// Opens an old reddit comment folded as a click on its own [+] does, by
// Reddit's own control even where it's hidden, and by the markup where nothing
// answers the click
export function unfoldComment(comment: Element) {
    if (!comment.classList.contains('collapsed')) return
    comment.querySelector<HTMLElement>(':scope > .entry .expand')?.click()
    expandComment(comment)
}

// A comment the community's moderators pinned to the top of the thread: old
// reddit's thing is stickied, new reddit's has a stickied badge by who wrote it
export const isStickied = (comment: Element) =>
    comment.classList.contains('stickied') ||
    !!comment.querySelector(':scope > details > summary shreddit-comment-badges[stickied]')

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
export const newRedditScore = (el: Element, id: string) => {
    const score = scoreOf(el.getAttribute('score'))
    if (score !== 1) return score
    const hiddenRow = `shreddit-comment-action-row[comment-id="${id}"][is-score-hidden]`
    const templates = Array.from(el.querySelectorAll('template'), template => (template as HTMLTemplateElement).content)
    return el.querySelector(hiddenRow) || templates.some(content => content?.querySelector(hiddenRow))
        ? undefined
        : score
}
export const oldRedditScore = (el: Element) => {
    const entry = el.querySelector(':scope > .entry')
    const vote = ['likes', 'dislikes'].find(name => entry?.classList.contains(name)) || 'unvoted'
    return scoreOf(entry?.querySelector(`.tagline .score.${vote}`)?.getAttribute('title'))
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
