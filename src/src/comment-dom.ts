import { getMarkupConfig, RemovalMark } from './markup-config'
import { DELETED_AUTHOR, getFullIDsFromPath, utcMs } from './common'
import { EDITED_UNTIMED, NOT_EDITED } from './archive-messages'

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

// What holds a thread's comments, which a note above them goes before. A
// thread with no comments yet has it too.
export const threadCommentsSelector = (isNewReddit: boolean) =>
    isNewReddit ? 'shreddit-comment-tree' : '.commentarea > .sitetable'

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

// Reddit's own removal of a comment on new reddit (SUBREDDIT-REMOVALS-PLAN-2026-12.md,
// "Reddit's own removals", item 7's saves 50 and 51): a moderator's tombstone's
// shape with its author kept, a real one, never a name in brackets as
// "[unavailable]" is: unmarked as its author's deletion, no words slot at all,
// its post and permalink kept, and the box a tombstone's notice sits in, a
// div of class md with no slot on it, as Reddit's "Comment removed by Reddit"
// is. A live comment's words box is a div.md too, carrying its slot, so a slot
// Reddit renamed matches nothing. With the edit its row shows: Reddit's row
// gives when it was written, and after "Edited" a second time, when it was
// edited (NOT_EDITED, its time, or EDITED_UNTIMED where that time can't be
// read). Undefined for anything else. Whether it's the reader's own is the
// page's to say.
export function newRedditMark(comment: Element): number | undefined {
    const markup = getMarkupConfig()
    const author = comment.getAttribute('author') || ''
    if (!author || author.startsWith('[')) return undefined
    if (markup.authorDeletedAttributes.some(name => comment.hasAttribute(name.toLowerCase()))) return undefined
    if (markup.commentTextSlots.some(slot => ownPart(comment, `[slot="${slot}"]`))) return undefined
    if (
        !attributeOf(comment, markup.commentPostAttributes) ||
        !attributeOf(comment, markup.commentPermalinkAttributes)
    ) {
        return undefined
    }
    if (!ownPart(comment, 'div.md:not([slot])')) return undefined
    const edit = ownPart(comment, '[slot="commentMeta"]')?.querySelectorAll('faceplate-timeago')[1]
    return edit ? utcMs(edit.getAttribute('ts')) || EDITED_UNTIMED : NOT_EDITED
}

// A moderator's view: any element of the page, template markup included,
// carrying one of moderatorViewAttributes, as old reddit's data-can-ban on
// every comment of a moderator's listing (the moderator round, save 06) and
// new reddit's mod-mode on the moderators' menus drawn with a post. Nothing is
// kept or judged on a community's comment page or pages of posts so shown,
// nor of a thread page's post (SUBREDDIT-REMOVALS-PLAN-2026-12.md, Steps 2 and 3).
export const isModeratorView = () => {
    const selector = getMarkupConfig()
        .moderatorViewAttributes.map(name => `[${name.toLowerCase()}]`)
        .join(', ')
    if (!selector) return false
    if (document.querySelector(selector)) return true
    return Array.from(document.querySelectorAll('template')).some(
        template => !!(template as HTMLTemplateElement).content?.querySelector(selector),
    )
}

// Old reddit's mark of Reddit's own removal: the comment's words box
// (.entry .usertext-body) carries a class of Reddit's own, admin_takedown
// (markup-config.ts redditRemovalClasses), whatever it holds, which no author
// can type (item 7's save 52)
export const isOldRedditTakedown = (el: Element) => {
    const box = el.querySelector(':scope > .entry .usertext-body')
    return !!box && getMarkupConfig().redditRemovalClasses.some(name => box.classList.contains(name))
}
// Reddit's own removal of a comment on old reddit: that box, on a comment that
// keeps its author, a real one. One with no data-author, as one in save 52, is
// left as before, since nothing shows its author kept. With the edit its
// tagline shows (time.edited-timestamp), as newRedditMark's.
export function oldRedditMark(el: Element): number | undefined {
    const author = el.getAttribute('data-author') || ''
    if (!author || author.startsWith('[') || !isOldRedditTakedown(el)) return undefined
    const edit = el.querySelector(':scope > .entry .tagline time.edited-timestamp')
    return edit ? utcMs(edit.getAttribute('datetime')) || EDITED_UNTIMED : NOT_EDITED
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

// Reddit's times (common.ts), as the pages here read them
export { utcMs } from './common'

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
// A moderator's view of a thread (K2): whether a comment's own markup marks it
// removed (markup-config.ts removalMarks, removalClasses). On new reddit an
// attribute with a value that means removed, on the comment or on its action
// row, drawn or still in the template Reddit stamps it from, found by the
// comment's id as newRedditScore finds it, since the row is drawn only once
// the comment scrolls into view. On old reddit a class on its .thing.
const hasRemovalMark = (el: Element | null | undefined, marks: RemovalMark[]) =>
    !!el &&
    marks.some(({ name, values }) => {
        const value = el.getAttribute(name)
        return value !== null && (!values.length || values.includes(value))
    })
export const newRedditMarkedRemoved = (el: Element, id: string): boolean => {
    const marks = getMarkupConfig().removalMarks
    if (hasRemovalMark(el, marks)) return true
    const row = `shreddit-comment-action-row[comment-id="${id}"]`
    const templates = Array.from(el.querySelectorAll('template'), template => (template as HTMLTemplateElement).content)
    return [el.querySelector(row), ...templates.map(content => content?.querySelector(row))].some(found =>
        hasRemovalMark(found, marks),
    )
}
export const oldRedditMarkedRemoved = (el: Element): boolean =>
    getMarkupConfig().removalClasses.some(name => el.classList.contains(name))
// The same on a post's card in a list of posts, new reddit's <shreddit-post>,
// whose attributes would carry it (Step 4, held low 172)
export const newRedditPostMarkedRemoved = (el: Element): boolean => hasRemovalMark(el, getMarkupConfig().removalMarks)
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
