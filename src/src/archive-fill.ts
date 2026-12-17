// A kept copy shown in place of a moderator's tombstone, new reddit's
// (archive-page.ts) or old reddit's "[removed]", or of Reddit's mark on a
// comment it removed itself, or where a thread no longer shows the comment
// (archive-missing.ts). It renders inside a closed shadow root on an element
// of its own, so Reddit's scripts can't read it through the page, and the
// root carries its own styles. One line heads it: who wrote it, its score and
// how long ago, then its label, which names the extension when pointed at, and
// when it was stored, which says where when pointed at (the user, 12-03
// night). Reddit's own removal's label warns against reposting, when pointed
// at and, as a button, on a click, a tap or Enter. Nothing in it links to
// reveddit.com: the copy is the reader's, not the site's. A filled copy takes
// the tombstone's place (the user, 12-03): that line where the tombstone says
// "[deleted]", its words where Reddit's notice was. Each of Reddit's parts is
// hidden only where it's found by what a fill reads already, and the copy
// shows as it did beside them where one isn't.
import browser from 'webextension-polyfill'
import { communityLabel, isExternalLink, REDDIT_REMOVAL_WARNING, ShownCopy } from './archive-messages'
import { DELETED_AUTHOR, getPrettyDate } from './common'
import {
    addUnderComment,
    collapseComment,
    openComment,
    ownPart,
    PLACED,
    PLACED_CHILDREN,
    REVEDDIT_LINK,
    unfoldComment,
} from './comment-dom'
import { element, setRedditHTML, SPOILER_CLASS } from './dom-helpers'

export const KEPT_COPY = 'rev-kept-copy'
// A filled copy's line, in the row of Reddit's tombstone (bylineApart)
export const KEPT_BYLINE = 'rev-kept-byline'
const REVEALED = 'revealed'
const FOLDED = 'folded'

// The line that says a note is the extension's, as its post notices say
// (content-reddit.ts), its name opening the options
export const FROM_STYLES = `
.from { margin: 0 0 2px; font-size: 12px; font-weight: 700; }
.from a { color: #0079d3; text-decoration: none; }
.from a:hover { text-decoration: underline; }
`
export const extensionNameLink = () => {
    const name = element('a', '', 'Reveddit Real-Time') as HTMLAnchorElement
    name.href = '#'
    name.addEventListener('click', event => {
        event.preventDefault()
        browser.runtime.sendMessage({ action: 'open-options' }).catch(() => {})
    })
    return name
}
// A line of its own in the note, the start of a copy's first line
export const fromLine = (tag: 'p' | 'span' = 'p') => element(tag, 'from', extensionNameLink(), ' note')

// A copy's line (headLine): its time, where it links to the comment's own
// page, in the time's own color, underlined when pointed at, as Reddit's are;
// its label, a pill, red for a known removal; the rest grey. What tells more
// when pointed at says so by the pointer.
const HEAD_STYLES = `
.name { font-weight: 600; }
.detail, .aside, .when, .points { color: var(--color-neutral-content-weak, #787c7e); }
a.when { text-decoration: none; }
a.when:hover { text-decoration: underline; }
.label {
    display: inline-block;
    margin: 0 2px;
    padding: 0 7px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 700;
    line-height: 16px;
    color: #fff;
    background: #c8322d;
}
.label[title], .detail[title] { cursor: help; }
/* Reddit's own removal's label, a button that shows its warning */
button.label, button.label[title] { border: 0; font-family: inherit; cursor: pointer; }
.warning { margin: 2px 0 4px; font-size: 12px; color: var(--color-neutral-content-weak, #787c7e); }
/* Where the line can't be one, it breaks between its parts, not inside one */
.points, .when { white-space: nowrap; }
.detail, .aside { display: inline-block; }
.aside:empty { display: none; }
`

const STYLES = `
:host { display: block; margin: 4px 0 8px; }
/* A placed copy's gutter reaches to where the words of Reddit's comments
   beside it start (recovered-inserter.ts lineUp); elsewhere it's empty */
.row { display: flex; align-items: flex-start; }
.gutter { flex: none; width: var(--rev-text, 0px); }
.row > .copy { flex: 1; min-width: 0; }
/* Its line starts where Reddit's words do, as a comment's line. The words
   kept have the red line and faint red tint of your own removed comments
   (content.css .rev-removed-highlight), the same while it isn't known whether a
   moderator removed it, only its label grey: one look for a removed comment,
   the label and "Your copy" telling a copy apart (the user, 12-03). Beside the
   words only, not around the whole copy: a tinted card with a colored line
   down its side is how new reddit marks an awarded comment. The line runs
   where yours does, at the start of the column Reddit's words are in, a little
   left of a comment's lines on new reddit (--rev-inset, recovered-inserter.ts
   lineUp). */
.copy {
    font-size: 14px;
    line-height: 1.45;
    overflow-wrap: anywhere;
}
.body {
    margin-left: calc(-1 * var(--rev-inset, 0px));
    border-left: 3px solid var(--rev-removed-line, #ff585b);
    background: var(--rev-removed-tint, rgba(255, 88, 91, 0.05));
    padding: 4px 8px;
}
${HEAD_STYLES}
.head { margin: 0 0 4px; font-size: 12px; }
.on { margin: 0 0 2px; font-size: 12px; color: var(--color-neutral-content-weak, #787c7e); }
/* A post's copy: its title, and its link's domain */
.title { margin: 0 0 2px; font-size: 16px; font-weight: 600; line-height: 1.3; }
.on a.link { color: #0079d3; }
.on a { color: #0079d3; text-decoration: none; }
.on a:hover { text-decoration: underline; }
.copy.unsettled .label { background: #65686b; }
.author .gone { color: var(--color-neutral-content-weak, #787c7e); }
.byline { display: flex; align-items: baseline; gap: 6px; margin: 0 0 4px; }
.byline .head { margin: 0; }
.fold {
    flex: none;
    font: inherit;
    font-size: 12px;
    color: #369;
    background: none;
    border: 0;
    padding: 0;
    cursor: pointer;
}
.fold.round {
    align-self: center;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    width: 16px;
    height: 16px;
    border: 1px solid currentColor;
    border-radius: 50%;
    color: var(--color-neutral-content-weak, #787c7e);
    font-size: 14px;
    line-height: 1;
}
/* In the middle of new reddit's column of avatars, by the copy's first line */
.gutter .fold.round { margin: 1px 0 0 calc(var(--rev-avatar, 32px) / 2 - 8px); }
.copy.${FOLDED} .body { display: none; }
.body p { margin: 0 0 8px; }
.body > :last-child, .body p:last-child { margin-bottom: 0; }
.body a { color: inherit; text-decoration: underline; }
.body blockquote { margin: 4px 0; padding-left: 8px; border-left: 2px solid rgba(128, 128, 128, 0.5); }
.body pre, .body code { font-family: ui-monospace, monospace; white-space: pre-wrap; }
.body table { border-collapse: collapse; }
.body th, .body td { border: 1px solid rgba(128, 128, 128, 0.4); padding: 2px 6px; }
.${SPOILER_CLASS}:not(.${REVEALED}) { background: currentColor; border-radius: 2px; cursor: pointer; }
.${SPOILER_CLASS}:not(.${REVEALED}) * { visibility: hidden; }
.check {
    margin-left: 2px;
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    color: #0079d3;
    background: none;
    border: 1px solid currentColor;
    border-radius: 999px;
    padding: 0 8px;
    cursor: pointer;
}
.check[hidden] { display: none; }
`

// How long ago, to two units ("3 days, 4 hours ago"), as the user asked
// (12-02), the date and time on hover. A time ahead of this browser's clock
// counts as now.
export const ago = (ms: number) => getPrettyDate(Math.floor(Math.min(ms, Date.now()) / 1000))
const fullTime = (ms: number) => new Date(ms).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })
// When the copy was stored, short in its line, and where, when pointed at:
// on a community's comment page, for one read only there (held low 33), or on
// its author's profile page (Step 4), or while watching its author, for one
// the person never read
export const copyDetail = (readAt: number) => `Your copy, stored ${ago(readAt)}`
export const copyDetailTitle = ({
    readAt,
    listingOnly,
    profileOnly,
    subreddit,
    author,
}: Pick<ShownCopy, 'readAt' | 'listingOnly' | 'profileOnly' | 'subreddit' | 'author'>) =>
    (profileOnly === 'watch'
        ? `Stored locally in this browser while watching u/${author}`
        : `Stored locally in this browser when you read it` +
          (profileOnly === 'visit'
              ? ` on u/${author}'s profile`
              : listingOnly && subreddit
                ? ` on ${communityLabel(subreddit)}'s comment page`
                : '')) + `, ${fullTime(readAt)}`
const storedLine = (copy: ShownCopy) => {
    const detail = element('span', 'detail', copyDetail(copy.readAt))
    detail.title = copyDetailTitle(copy)
    return detail
}

// What a copy's label says: a removal known by its tombstone or by a check,
// the moderators' or Reddit's own; before a check, or when one couldn't tell,
// that it's gone either way, with what a check did beside it; or, for a post
// under Reddit's banner alone (held), only that it's removed: the banner
// reads alike for a post removed and one held for review, so it doesn't say
// by whom, and the extension can't tell what the post's author was told (the
// user, 12-17). Pointed at, it names the extension, which the copy's line
// doesn't in words (the user, 12-03 night), and says what gone either way
// means, or, for Reddit's own removal, warns against reposting (the user,
// 12-04).
export type CopyState = 'removed' | 'reddit' | 'unsettled' | 'checking' | 'unknown' | 'held'
const LABEL: Record<CopyState, string> = {
    removed: 'Removed by moderators',
    reddit: 'Removed by Reddit',
    unsettled: 'Removed or deleted',
    checking: 'Removed or deleted',
    unknown: 'Removed or deleted',
    held: 'Removed',
}
const ASIDE: Partial<Record<CopyState, string>> = {
    checking: 'Checking which…',
    unknown: "Reddit's page didn't say which.",
}
const FROM = 'Reveddit Real-Time note'
export const REDDIT_WARNING = `${FROM}: ${REDDIT_REMOVAL_WARNING}`
const labelTitle = (state: CopyState) =>
    state === 'removed'
        ? FROM
        : state === 'reddit'
          ? REDDIT_WARNING
          : state === 'held'
            ? `${FROM}: Reddit's notice on this post doesn't say who removed it`
            : `${FROM}: not shown on Reddit, removed by a moderator or deleted by its author`
// A known removal, red: the moderators' or Reddit's own
const isRemoval = (state: CopyState) => state === 'removed' || state === 'reddit'

// Reddit's own removal's label is a button, since a touch screen has no
// hover: a click, a tap or Enter shows its warning on a line of its own under
// the copy's line, which stays one line, and another hides it. Never the click
// that folds the comment, where the line sits in Reddit's row of a comment.
// Each new label starts with that line hidden, and holding words only for
// Reddit's own removal.
const labelElement = (state: CopyState, warning: HTMLElement) => {
    const label = element(state === 'reddit' ? 'button' : 'span', 'label', LABEL[state])
    label.title = labelTitle(state)
    warning.hidden = true
    warning.textContent = state === 'reddit' ? REDDIT_WARNING : ''
    if (state !== 'reddit') return label
    label.setAttribute('type', 'button')
    label.setAttribute('aria-expanded', 'false')
    label.addEventListener('click', event => {
        event.preventDefault()
        event.stopPropagation()
        warning.hidden = !warning.hidden
        label.setAttribute('aria-expanded', String(!warning.hidden))
    })
    return label
}
const warningLine = () => element('p', 'warning')

// As Reddit names an account deleted since: no u/
export const authorOf = (copy: ShownCopy) => (copy.author === DELETED_AUTHOR ? DELETED_AUTHOR : `u/${copy.author}`)

// The comment's own page on Reddit, which Reddit's row links a comment's time
// to: this thread's address with the comment's id after it, so nothing of
// Reddit's markup is read; or, for a copy on a community's comment page, its
// own thread's, from the post and community kept with it. None off a thread's
// address otherwise, as on the extension's own pages, where the time is plain.
const THREAD_PATH = /^\/(?:v|r|user)\/[^/?#]+\/comments\/[^/?#.]+/
const COMMUNITY = /^[\w-]{1,32}$/
const linkOf = (copy: ShownCopy): string | undefined => {
    const comment = /^t1_([a-z0-9]+)$/i.exec(copy.id)?.[1]
    const post = /^t3_([a-z0-9]+)$/i.exec(copy.post || '')?.[1]
    if (comment && post && COMMUNITY.test(copy.subreddit || '')) {
        return `/r/${copy.subreddit}/comments/${post}/comment/${comment}/`
    }
    const thread = (typeof window !== 'undefined' && window.location?.pathname?.match(THREAD_PATH)?.[0]) || ''
    return thread && comment ? `${thread}/comment/${comment}/` : undefined
}
// A post's copy (Step 3) names its title, which Reddit replaces on a post it
// removes, and its link, by the link's domain, where it has one and the page
// no longer shows it: opened in a new tab, with no referrer, and only over
// http or https off Reddit's hosts, as it was kept
const POST_ID = /^t3_[a-z0-9]{1,20}$/
const postLines = (copy: ShownCopy) => {
    const lines = [element('p', 'title', copy.title || '')]
    if (isExternalLink(copy.link)) {
        const link = element('a', 'link', new URL(copy.link).hostname.replace(/^www\./, '')) as HTMLAnchorElement
        link.href = copy.link
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
        link.referrerPolicy = 'no-referrer'
        lines.push(element('p', 'on', link))
    }
    return lines
}
// A copy on a community's comment page names its thread, as the page's
// comments do: "on" its title, or "its thread" where none was kept, linking
// to the comment there
const threadLine = (copy: ShownCopy) => {
    const link = linkOf(copy)
    const title = element(link ? 'a' : 'span', 'thread', copy.title || 'its thread')
    if (link) title.setAttribute('href', link)
    return element('p', 'on', 'on ', title)
}

// Who wrote it, its score and how long ago, as Reddit shows them, where known.
// The time says its date when hovered, and links to the comment's own page
// where that's known. A click there opens the page and never folds the
// comment, whatever listens on the row of Reddit's that holds it.
const authorLine = (copy: ShownCopy) => {
    const line = element('span', 'author', element('span', 'name', authorOf(copy)))
    if (copy.score !== undefined) {
        line.append(
            ' · ',
            element('span', 'points', `${copy.score.toLocaleString('en-US')} ${copy.score === 1 ? 'point' : 'points'}`),
        )
    }
    if (copy.created) {
        const link = linkOf(copy)
        const when = element(link ? 'a' : 'span', 'when', ago(copy.created))
        when.title = fullTime(copy.created)
        if (link) {
            when.setAttribute('href', link)
            when.addEventListener('click', event => event.stopPropagation())
        }
        line.append(' · ', when)
    }
    return line
}

// Each copy's label, what a check did, and its check button, to change as a
// check goes; its line, who wrote it, the gutter beside it, and its fold where
// it has one (makeFoldable, foldsWithComment, foldsWithOldComment)
interface Parts {
    box: HTMLElement
    head: HTMLElement
    label: HTMLElement
    // Its state, and the line its label's warning shows on (labelElement)
    state: CopyState
    warning: HTMLElement
    aside: HTMLElement
    check: HTMLElement
    checks: boolean
    author: HTMLElement
    gutter: HTMLElement
    detail: HTMLElement
    fold?: (folded: boolean) => void
    // A tombstone now (bury)
    buried?: boolean
}
const parts = new WeakMap<HTMLElement, Parts>()

// The copy on an element of its own, its words in a closed shadow root: a leaf
// that holds only its line and its words. What goes beside it in the page,
// such as a placed copy's replies (recovered-inserter.ts), stays outside,
// since a shadow host's own children don't show without a slot. Its line is
// one, as far as the width allows (the user, 12-03 night): who wrote it, its
// score and how long ago, its label, and when it was stored. With onCheck, a
// copy not yet known removed has a button to check which it was, right beside
// its label (the user, 12-03), as is "Checking which…" while a check reads
// it, then why it's still unknown.
export function keptCopyHost(copy: ShownCopy, state: CopyState = 'removed', onCheck?: () => void): HTMLElement {
    const host = element('div', KEPT_COPY)
    const root = host.attachShadow({ mode: 'closed' })
    const style = document.createElement('style')
    style.textContent = STYLES
    const body = element('div', 'body')
    setRedditHTML(body, copy.html)
    // A post kept with no text (a link or image post, or one only seen listed)
    // has no words to show, so no empty strip (held low S3c-3)
    body.hidden = POST_ID.test(copy.id) && !copy.html
    const warning = warningLine()
    const label = labelElement(state, warning)
    const aside = element('span', 'aside')
    const check = element('button', 'check')
    check.addEventListener('click', event => {
        event.preventDefault()
        onCheck?.()
    })
    const detail = storedLine(copy)
    const author = authorLine(copy)
    const head = element('p', 'head', author, ' ', label, ' ', check, ' ', aside, ' ', detail)
    const lead = POST_ID.test(copy.id) ? postLines(copy) : copy.post ? [threadLine(copy)] : []
    const box = element('div', 'copy', ...lead, head, warning, body)
    const gutter = element('div', 'gutter')
    root.append(style, element('div', 'row', gutter, box))
    parts.set(host, { box, head, label, state, warning, aside, check, checks: !!onCheck, author, gutter, detail })
    setCopyState(host, state)
    // A spoiler shows its words when clicked, as on Reddit
    root.addEventListener('click', event => {
        const spoiler = (event.target as Element | null)?.closest?.(`.${SPOILER_CLASS}:not(.${REVEALED})`)
        if (!spoiler) return
        spoiler.classList.add(REVEALED)
        event.preventDefault()
    })
    return host
}

// A filled copy's line, on an element of its own in the row of Reddit's
// tombstone on new reddit, where it says "[deleted]"
const BYLINE_STYLES = `
:host { display: block; min-width: 0; }
.head { margin: 0; font-size: 12px; line-height: 16px; }
${HEAD_STYLES}
.warning { margin: 2px 0 0; }
`
// The copy whose line it is, and whose place a part of Reddit's is hidden for
const COPY_ID = 'data-rev-copy'

// Takes a copy's line out of it, to an element of its own: for the row of
// Reddit's tombstone it fills on new reddit (inRedditRow), and for the
// what's-new page's picture of a filled copy (whatsnew.tsx). Its label says
// what the copy's says, a filled copy's being known removed, and Reddit's own
// removal's shows its warning under that line.
export function bylineApart(host: HTMLElement, copy: ShownCopy): HTMLElement {
    const own = parts.get(host)
    if (own) own.head.hidden = true
    const byline = element('div', KEPT_BYLINE)
    byline.setAttribute(COPY_ID, copy.id)
    const root = byline.attachShadow({ mode: 'closed' })
    const style = document.createElement('style')
    style.textContent = BYLINE_STYLES
    const warning = warningLine()
    const label = labelElement(own?.state ?? 'removed', warning)
    root.append(style, element('p', 'head', authorLine(copy), ' ', label, ' ', storedLine(copy)), warning)
    return byline
}

// A copy's label, and its check button where a person can ask. Reddit's own
// removal's label is a button for its warning, and none other's is.
export function setCopyState(host: HTMLElement, state: CopyState) {
    const own = parts.get(host)
    if (!own || own.buried) return
    // A post's copy under Reddit's banner alone keeps saying so while a check
    // reads it (archive-new-posts.ts)
    const labelled = state === 'checking' && own.state === 'held' ? 'held' : state
    if (labelled !== own.state) {
        const label = labelElement(labelled, own.warning)
        own.label.replaceWith(label)
        own.label = label
        own.state = labelled
    }
    own.aside.textContent = ASIDE[state] || ''
    own.box.classList.toggle('unsettled', !isRemoval(state))
    own.check.textContent = state === 'unknown' ? 'check again' : 'check which'
    own.check.hidden = !own.checks || isRemoval(state) || state === 'checking'
}

// A copy's fold button, as Reddit's comments have: "[–]" on old reddit, a round
// "−" on new reddit, each saying what a click does
const foldButton = (round: boolean) => element('button', round ? 'fold round' : 'fold')
const showFold = (button: HTMLElement, round: boolean, folded: boolean) => {
    button.textContent = round ? (folded ? '+' : '−') : folded ? '[+]' : '[–]'
    button.title = folded ? 'Expand' : 'Collapse'
    button.setAttribute('aria-label', button.title)
    button.setAttribute('aria-expanded', String(!folded))
}
// Before the copy's line, as old reddit's [–] is before who wrote a comment
const beforeAuthor = (own: Parts, button: HTMLElement) => {
    const byline = element('div', 'byline')
    own.head.replaceWith(byline)
    byline.append(button, own.head)
}

// A copy placed in the thread folds as Reddit's comments do: by a "[–]" before
// its line on old reddit, and on new reddit by a round "−" in its gutter,
// where Reddit's column of avatars has a folded comment's "+". Folded, it keeps
// its line and hides its words, and onFold hides what's placed under it
// (recovered-inserter.ts).
export function makeFoldable(host: HTMLElement, round: boolean, onFold: (folded: boolean) => void) {
    const own = parts.get(host)
    if (!own || own.fold) return
    const button = foldButton(round)
    const fold = (folded: boolean) => {
        own.box.classList.toggle(FOLDED, folded)
        showFold(button, round, folded)
        onFold(folded)
    }
    button.addEventListener('click', event => {
        event.preventDefault()
        fold(!own.box.classList.contains(FOLDED))
    })
    if (round) own.gutter.append(button)
    else beforeAuthor(own, button)
    own.fold = fold
    fold(false)
}

// A filled copy on new reddit whose line stays in it folds with the comment it
// fills: its button before its line is that comment's own, and the copy goes
// and comes back with the comment's words, as it's inside the comment.
// Reddit's own button opens it again.
function foldsWithComment(host: HTMLElement, comment: Element, round: boolean) {
    const own = parts.get(host)
    if (!own || own.fold) return
    const button = foldButton(round)
    showFold(button, round, false)
    button.addEventListener('click', event => {
        event.preventDefault()
        collapseComment(comment)
    })
    beforeAuthor(own, button)
    own.fold = folded => {
        if (folded) collapseComment(comment)
    }
}

// A filled copy on old reddit folds as the comment it fills does, its line
// staying, as a folded comment's tagline does, and its words going: by its
// "[–]" before its line, which is that comment's own, and by anything else
// that folds or opens the comment, which it follows. The tagline's own [–] is
// hidden with the tagline where the copy's line takes its place.
function foldsWithOldComment(host: HTMLElement, comment: Element) {
    const own = parts.get(host)
    if (!own || own.fold) return
    const button = foldButton(false)
    const folded = () => comment.classList.contains('collapsed')
    const fold = (shut: boolean) => (shut ? collapseComment(comment) : unfoldComment(comment))
    button.addEventListener('click', event => {
        event.preventDefault()
        fold(!folded())
    })
    beforeAuthor(own, button)
    own.fold = fold
    const follow = () => {
        own.box.classList.toggle(FOLDED, folded())
        showFold(button, false, folded())
    }
    new MutationObserver(follow).observe(comment, { attributes: true, attributeFilter: ['class'] })
    follow()
}

// Opens a copy its own button folded, as when its line in the note is clicked
export const unfold = (host: Element) => parts.get(host as HTMLElement)?.fold?.(false)

// Every copy shown in this document, filled or placed (recovered-inserter.ts),
// on the page or not: Reddit keeps a left page's nodes, copies included, to put
// back on Back. Held weakly, so a page Reddit lets go of isn't kept alive.
let shown: { id: string; el: WeakRef<HTMLElement> }[] = []
export const noteShownCopy = (id: string, el: HTMLElement) => {
    shown = shown.filter(entry => entry.el.deref())
    shown.push({ id, el: new WeakRef(el) })
}
// Whether a copy of this id shows on the page now, however it was drawn
export const copyShown = (id: string) => shown.some(entry => entry.id === id && !!entry.el.deref()?.isConnected)

// A thread page's post's copy (archive-posts.ts) and the note it stands in for:
// the extension's post note (content-reddit.ts), which names its post, and
// whose place the copy takes while it shows
export const POST_NOTE = 'rev-post-note'
const KEPT_POST = 'data-rev-post'
export const postNoteOf = (post: string) =>
    Array.from(document.querySelectorAll<HTMLElement>(`.${POST_NOTE}`)).find(note => note.dataset.post === post)
export const postCopyShown = (post: string) =>
    Array.from(document.querySelectorAll(`[${KEPT_POST}]`)).some(copy => copy.getAttribute(KEPT_POST) === post)
// A post note drawn while its post's copy shows, as when Reddit draws its
// banner after the copy went in: hidden as one drawn before the copy is, to
// show again when the copy goes
export const noteGivesWay = (note: HTMLElement, post: string) => {
    if (postCopyShown(post)) hide(note, post)
}

// The copy right after the element given, and what of Reddit's and the
// extension's it stands in for hidden while it shows: one extension box for
// the post, none of which links to reveddit.com. They show again when it goes
// (takeDown) while the page shows them; a note Back puts back, if the copy
// went while its page was away, stays hidden (held low S3c-1). None when one
// shows already.
export function placePostCopy(
    after: Element,
    copy: ShownCopy,
    state: CopyState,
    standsFor: (Element | null | undefined)[],
): HTMLElement | undefined {
    if (postCopyShown(copy.id)) return undefined
    const host = keptCopyHost(copy, state)
    host.setAttribute(KEPT_POST, copy.id)
    after.after(host)
    for (const part of standsFor) if (hideable(part, [host])) hide(part, copy.id)
    filledIn.set(host, document.documentElement)
    noteShownCopy(copy.id, host)
    return host
}

// The copy of a post whose card shows it removed (Reddit's title over a card
// of a community's pages of posts or a person's profile page), right after
// the card: after new reddit's <article> around it, and after old reddit's
// thing and the clearleft its row ends with, in a wrapper of its own, as a
// page of posts puts the copies of the posts it no longer lists. Its text
// folds as theirs does. None when a copy of the post shows already, however
// it was drawn: a judge's of a post its list left out included.
export function placeCardCopy(
    isNewReddit: boolean,
    card: Element,
    copy: ShownCopy,
    state: CopyState,
): HTMLElement | undefined {
    if (copyShown(copy.id)) return undefined
    const slot = (isNewReddit && card.closest('article')) || card
    const next = slot.nextElementSibling
    const after = !isNewReddit && next?.classList.contains('clearleft') ? next : slot
    const host = keptCopyHost(copy, state)
    host.setAttribute(KEPT_POST, copy.id)
    const at = element('div', PLACED, host)
    after.after(at)
    if (copy.html) makeFoldable(host, false, () => {})
    noteShownCopy(copy.id, at)
    return at
}

// How far in from the copy's edge the tombstone's notice starts: Reddit
// indents a comment's words in the column the copy goes in (4px or 8px,
// by the window's width, on the pages saved 2026-11-27), and the copy's lines
// start where they do. Read once for the tombstones filled at a time, as each
// read after a copy goes in lays the page out again.
let noticeIndent: number | undefined
const indentOf = (tombstone: Element, host: HTMLElement): number => {
    if (noticeIndent !== undefined) return noticeIndent
    const words = ownPart(tombstone, '.md')?.firstElementChild
    const drawn = !!words && typeof words.getClientRects === 'function' && words.getClientRects().length > 0
    const indent = drawn ? words.getBoundingClientRect().left - host.getBoundingClientRect().left : 0
    noticeIndent = Number.isFinite(indent) ? Math.max(0, Math.round(indent * 10) / 10) : 0
    setTimeout(() => (noticeIndent = undefined))
    return noticeIndent
}

// The parts of Reddit's tombstone a filled copy shows in place of, hidden while
// it does, each marked with the copy's id: they show again when it goes, and
// when an update's next run finds them (restoreTombstones). An inline style,
// which none of Reddit's classes outrank.
const HIDDEN_FOR = 'data-rev-hidden'
// One of the tombstone's own parts, never one holding the copy, the
// tombstone's buttons or a comment, as a part Reddit drew anew around them
// might: hiding it would hide them.
const hideable = (part: Element | null | undefined, keep: (Element | null | undefined)[]): part is HTMLElement =>
    !!part && !keep.some(el => el && part.contains(el)) && !part.querySelector('shreddit-comment, .thing')
const hide = (part: HTMLElement, id: string) => {
    part.setAttribute(HIDDEN_FOR, id)
    part.style.setProperty('display', 'none', 'important')
}
const unhide = (part: HTMLElement) => {
    part.removeAttribute(HIDDEN_FOR)
    part.style.removeProperty('display')
    if (!part.getAttribute('style')) part.removeAttribute('style')
}

// The tombstone each filled copy is in, to give back to Reddit as it drew it
// when the copy goes. Weak, so a page Reddit lets go of isn't kept alive.
const filledIn = new WeakMap<HTMLElement, Element>()

// A tombstone as Reddit drew it: what a copy hid there shows again, and who
// wrote the copy leaves its row. Only the copy given's, where it's given: a
// reply's tombstone, inside this one, may hold another copy.
function restoreTombstone(tombstone: ParentNode, id?: string) {
    tombstone.querySelectorAll<HTMLElement>(`.${KEPT_BYLINE}`).forEach(byline => {
        if (!id || byline.getAttribute(COPY_ID) === id) byline.remove()
    })
    tombstone.querySelectorAll<HTMLElement>(`[${HIDDEN_FOR}]`).forEach(part => {
        if (!id || part.getAttribute(HIDDEN_FOR) === id) unhide(part)
    })
}
// What an earlier run of this script left in Reddit's tombstones, as when an
// update injects it again (archive-page.ts clearEarlierRuns)
export const restoreTombstones = () => restoreTombstone(document)

// Its layout, for an element that stands in for a line of Reddit's: the
// line's padding, margins and place in the row, read before the line is
// hidden, so its words start where the line's did. Nothing is read where
// nothing lays the page out.
const LAID_OUT = [
    'paddingTop',
    'paddingRight',
    'paddingBottom',
    'paddingLeft',
    'marginTop',
    'marginRight',
    'marginBottom',
    'marginLeft',
    'gridColumnStart',
    'gridColumnEnd',
    'gridRowStart',
    'gridRowEnd',
    'order',
] as const
const layOutAs = (el: HTMLElement, line: Element) => {
    if (typeof getComputedStyle !== 'function') return
    const style = getComputedStyle(line)
    for (const name of LAID_OUT) {
        if (style[name]) el.style[name] = style[name]
    }
}

// The copy's line, in place of the row of new reddit's tombstone that says
// "[deleted]", laid out as that row was. The copy no longer shows it itself.
// False where there's no such row, and the copy keeps its own.
// A row placed by its slot goes in the same slot: where the comment draws
// its rows in its own shadow root, as Reddit's pages of 2025 did, a line
// without one would land with the words, out of sight while the comment is
// folded, and the folded comment would show no one.
function inRedditRow(
    host: HTMLElement,
    copy: ShownCopy,
    line: Element | null | undefined,
    keep: (Element | null | undefined)[],
): boolean {
    if (!hideable(line, keep)) return false
    const byline = bylineApart(host, copy)
    layOutAs(byline, line)
    const slot = line.getAttribute('slot')
    if (slot) byline.setAttribute('slot', slot)
    hide(line, copy.id)
    line.after(byline)
    return true
}

// Puts the copy in the tombstone's place, its words where the notice's
// started, the line beside them where the column they're both in does: above
// the tombstone's buttons, the notice hidden, and the copy's line in the row
// that said "[deleted]", which folds the comment, as a comment's row does.
// Where the notice isn't found it stays, and where the row isn't, the copy
// keeps its line, below Reddit's row, and folds with the comment by a button
// of its own there. False when it's there already, or the tombstone has no
// place for it.
export function fillTombstone(tombstone: HTMLElement, copy: ShownCopy): boolean {
    if (ownPart(tombstone, `.${KEPT_COPY}`)) return false
    const host = keptCopyHost(copy, copy.byReddit ? 'reddit' : 'removed')
    if (!addUnderComment(tombstone, host)) return false
    // Read while the notice shows
    const indent = `${indentOf(tombstone, host)}px`
    host.style.setProperty('--rev-text', indent)
    host.style.setProperty('--rev-inset', indent)
    filledIn.set(host, tombstone)
    const keep = [host, ownPart(tombstone, '[slot="actionRow"]')]
    const notice = ownPart(tombstone, '.md')
    if (hideable(notice, keep)) hide(notice, copy.id)
    const row = ownPart(tombstone, '[slot="commentMeta"]')
    if (!inRedditRow(host, copy, row, keep)) foldsWithComment(host, tombstone, true)
    noteShownCopy(copy.id, host)
    // Nothing beside the copy suggests reveddit.com had it
    tombstone.querySelectorAll(`.${REVEDDIT_LINK}`).forEach(link => {
        if (link.closest('shreddit-comment') === tombstone) link.remove()
    })
    return true
}

// Old reddit's "[removed]" (archive-missing.ts), a moderator's removal whether
// or not its author deleted it afterwards: the copy takes the tombstone's
// place looking as a copy placed in the thread does (the user, 12-03 night),
// its line where the tagline was and its words where the "[removed]" was. The
// tagline is hidden, and the box of Reddit's that holds the "[removed]" with
// it, outside which the copy goes, as a community's style may set that box
// off, or else the "[removed]" alone. Each is hidden only where it's found,
// the copy after the first found, and it folds as the comment does
// (foldsWithOldComment). The tombstone is opened so the copy shows at once, as
// a filled tombstone is on new reddit. False when it's there already, or
// there's no place for it.
export function fillOldRedditTombstone(
    tombstone: HTMLElement,
    copy: ShownCopy,
    host = keptCopyHost(copy, copy.byReddit ? 'reddit' : 'removed'),
): boolean {
    const entry = tombstone.querySelector(':scope > .entry')
    if (!entry || entry.querySelector(`.${KEPT_COPY}`)) return false
    const box = entry.querySelector(':scope > .usertext')
    const words = hideable(box, []) ? box : entry.querySelector('.usertext-body .md')
    const found = [entry.querySelector('.tagline'), words].filter((part): part is HTMLElement => hideable(part, []))
    if (found.length) found[0].after(host)
    else entry.append(host)
    found.forEach(part => hide(part, copy.id))
    filledIn.set(host, tombstone)
    foldsWithOldComment(host, tombstone)
    noteShownCopy(copy.id, host)
    openComment(tombstone)
    return true
}

// What's left of a placed copy whose author deleted the comment: a tombstone,
// as Reddit leaves one, with no author and no words (the user, 12-03), its
// replies still under it and its fold still folding them. The words leave the
// page.
function bury(host: HTMLElement) {
    const own = parts.get(host)
    if (!own || own.buried) return
    own.buried = true
    own.checks = false
    own.check.hidden = true
    own.warning.hidden = true
    own.warning.textContent = ''
    const label = element('span', 'label', 'Deleted by its author')
    label.title = FROM
    own.label.replaceWith(label)
    own.label = label
    own.aside.textContent = ''
    own.box.classList.add('unsettled')
    own.detail.textContent = 'Your copy is gone with it.'
    own.detail.removeAttribute('title')
    own.author.replaceChildren(element('span', 'gone', DELETED_AUTHOR))
    own.box.querySelector(':scope > .body')?.remove()
}

// The tombstone of a comment its author deleted, as a later visit draws it
// from its bare record (archive-store.ts dropCopies), for the copies under it
export function keptTombstoneHost(copy: ShownCopy): HTMLElement {
    const host = keptCopyHost({ ...copy, author: '', html: '' }, 'unsettled')
    bury(host)
    return host
}

// A copy off the page, and a filled one's tombstone as Reddit drew it
const takeDown = (copy: HTMLElement, id: string) => {
    copy.remove()
    const tombstone = filledIn.get(copy)
    if (tombstone) restoreTombstone(tombstone, id)
}

// Copies dropped as their authors deleted the comments, by a check or a page,
// in this tab or another: one placed in the thread becomes a tombstone (bury),
// any other comes down, a filled one leaving Reddit's own tombstone. A post's
// always comes down: no page draws a post its author deleted (Step 3).
export function dropKeptCopies(ids: string[]) {
    shown = shown.filter(({ id, el }) => {
        const copy = el.deref()
        if (!copy) return false
        if (!ids.includes(id)) return true
        const host =
            !POST_ID.test(id) &&
            copy.classList.contains(PLACED) &&
            copy.querySelector<HTMLElement>(`:scope > .${KEPT_COPY}`)
        if (!host) {
            takeDown(copy, id)
            return false
        }
        bury(host)
        return true
    })
}

// Posts' kept text the background deleted (ARCHIVE_TEXT_GONE), in this tab or
// another: each copy shown of one keeps its state, its title and any link,
// and loses its text, unfolded first, with the fold that folded it
export function dropKeptText(ids: string[]) {
    for (const { id, el } of shown) {
        const copy = el.deref()
        if (!copy || !POST_ID.test(id) || !ids.includes(id)) continue
        const host = copy.classList.contains(KEPT_COPY)
            ? copy
            : copy.querySelector<HTMLElement>(`:scope > .${KEPT_COPY}`)
        const own = host ? parts.get(host) : undefined
        if (!own) continue
        own.fold?.(false)
        own.box.querySelector(':scope > .byline > .fold')?.remove()
        const body = own.box.querySelector<HTMLElement>(':scope > .body')
        body?.replaceChildren()
        if (body) body.hidden = true
    }
}

// Takes copies down, from the page and from the nodes Back would put back: all
// of them when the archive is turned off or cleared, or those of the comments
// whose copies were dropped. A placed copy's replies stay where it was, and a
// filled one's tombstone is Reddit's again. The tombstone's own link returns
// with the next page's links (content-reddit.ts).
export function removeKeptCopies(ids?: string[]) {
    shown = shown.filter(({ id, el }) => {
        const copy = el.deref()
        if (!copy) return false
        if (ids && !ids.includes(id)) return true
        const replies = copy.querySelector(`:scope > .${PLACED_CHILDREN}`)
        if (replies?.children.length) copy.replaceWith(...Array.from(replies.children))
        else takeDown(copy, id)
        return false
    })
}
