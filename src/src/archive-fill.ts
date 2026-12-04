// A kept copy shown in place of a moderator's tombstone, new reddit's
// (archive-page.ts) or old reddit's "[removed]", or where a thread no longer
// shows the comment (archive-missing.ts). It renders inside a closed shadow
// root on an element of its own, so Reddit's scripts can't read it through
// the page, and the root carries its own styles. Its first line names the
// extension and this browser, and nothing in it links to reveddit.com: the
// copy is the reader's, not the site's. A filled copy takes the tombstone's
// place (the user, 12-03): who wrote it where the tombstone says "[deleted]",
// its words where Reddit's notice was. Each of Reddit's parts is hidden only
// where it's found by what a fill reads already, and the copy shows as it did
// beside them where one isn't.
import browser from 'webextension-polyfill'
import { ShownCopy } from './archive-messages'
import { DELETED_AUTHOR, getPrettyDate } from './common'
import {
    addUnderComment,
    collapseComment,
    openComment,
    ownPart,
    PLACED,
    PLACED_CHILDREN,
    REVEDDIT_LINK,
} from './comment-dom'
import { element, setRedditHTML, SPOILER_CLASS } from './dom-helpers'

export const KEPT_COPY = 'rev-kept-copy'
// Who wrote a filled copy, in the row of Reddit's tombstone (bylineApart)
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

// A copy's time where it links to the comment's own page (authorLine): the
// time's own color, underlined when pointed at, as Reddit's are
const WHEN_LINK_STYLES = `
a.when { text-decoration: none; }
a.when:hover { text-decoration: underline; }
`

const STYLES = `
:host { display: block; margin: 4px 0 8px; }
/* A placed copy's gutter reaches to where the words of Reddit's comments
   beside it start (recovered-inserter.ts lineUp); elsewhere it's empty */
.row { display: flex; align-items: flex-start; }
.gutter { flex: none; width: var(--rev-text, 0px); }
.row > .copy { flex: 1; min-width: 0; }
/* Its two lines start where Reddit's words do, as a comment's lines. The words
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
${FROM_STYLES}
.head { margin: 0 0 4px; font-size: 12px; }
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
.copy.unsettled .label { background: #65686b; }
.detail, .aside, .when, .points { color: var(--color-neutral-content-weak, #787c7e); }
${WHEN_LINK_STYLES}
.aside:empty { display: none; }
.author { margin: 0 0 4px; font-size: 12px; }
.name { font-weight: 600; }
.author .gone { color: var(--color-neutral-content-weak, #787c7e); }
.byline { display: flex; align-items: baseline; gap: 6px; margin: 0 0 4px; }
.byline .author { margin: 0; }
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

// How long ago, to two units ("3 days, 4 hours ago"), as the extension's
// pages say it. A time ahead of this browser's clock counts as now.
const ago = (ms: number) => getPrettyDate(Math.floor(Math.min(ms, Date.now()) / 1000))
const fullTime = (ms: number) => new Date(ms).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })
export const copyDetail = (readAt: number) => `Your copy, kept in this browser when you read it ${ago(readAt)}.`

// What a copy's label says: a removal known by its tombstone or by a check;
// before a check, or when one couldn't tell, that it's gone either way, with
// what a check did beside it
export type CopyState = 'removed' | 'unsettled' | 'checking' | 'unknown'
const LABEL: Record<CopyState, string> = {
    removed: 'Removed by moderators',
    unsettled: 'Removed or deleted',
    checking: 'Removed or deleted',
    unknown: 'Removed or deleted',
}
const ASIDE: Partial<Record<CopyState, string>> = {
    checking: 'Checking which…',
    unknown: "Reddit's page didn't say which.",
}
const EITHER = 'Not shown on Reddit: removed by a moderator, or deleted by its author'

// As Reddit names an account deleted since: no u/
export const authorOf = (copy: ShownCopy) => (copy.author === DELETED_AUTHOR ? DELETED_AUTHOR : `u/${copy.author}`)

// The comment's own page on Reddit, which Reddit's row links a comment's time
// to: this thread's address with the comment's id after it, so nothing of
// Reddit's markup is read. None off a thread's address, as on the extension's
// own pages, where the time is plain.
const THREAD_PATH = /^\/(?:v|r|user)\/[^/?#]+\/comments\/[^/?#.]+/
const linkOf = (id: string): string | undefined => {
    const thread = (typeof window !== 'undefined' && window.location?.pathname?.match(THREAD_PATH)?.[0]) || ''
    const comment = /^t1_([a-z0-9]+)$/i.exec(id)?.[1]
    return thread && comment ? `${thread}/comment/${comment}/` : undefined
}

// Who wrote it, its score and how long ago, as Reddit shows them, where known.
// The time says its date when hovered, and links to the comment's own page
// where that's known. A click there opens the page and never folds the
// comment, whatever listens on the row of Reddit's that holds it.
const authorLine = (copy: ShownCopy) => {
    const line = element('p', 'author', element('span', 'name', authorOf(copy)))
    if (copy.score !== undefined) {
        line.append(
            ' · ',
            element('span', 'points', `${copy.score.toLocaleString('en-US')} ${copy.score === 1 ? 'point' : 'points'}`),
        )
    }
    if (copy.created) {
        const link = linkOf(copy.id)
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
// check goes; who wrote it, the gutter beside it, and its fold where it has one
// (makeFoldable, foldsWithComment)
interface Parts {
    box: HTMLElement
    label: HTMLElement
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
// that holds only a line of the note's words, who wrote it and the words. What
// goes beside it in the page, such as a placed copy's replies
// (recovered-inserter.ts), stays outside, since a shadow host's own children
// don't show without a slot. With onCheck, a copy not yet known removed has a
// button to check which it was, right beside its label (the user, 12-03), as
// is "Checking which…" while a check reads it, then why it's still unknown,
// then when it was kept.
export function keptCopyHost(copy: ShownCopy, state: CopyState = 'removed', onCheck?: () => void): HTMLElement {
    const host = element('div', KEPT_COPY)
    const root = host.attachShadow({ mode: 'closed' })
    const style = document.createElement('style')
    style.textContent = STYLES
    const body = element('div', 'body')
    setRedditHTML(body, copy.html)
    const label = element('span', 'label')
    const aside = element('span', 'aside')
    const check = element('button', 'check')
    check.addEventListener('click', event => {
        event.preventDefault()
        onCheck?.()
    })
    const detail = element('span', 'detail', copyDetail(copy.readAt))
    const head = element('p', 'head', fromLine('span'), ' ', label, ' ', check, ' ', aside, ' ', detail)
    const author = authorLine(copy)
    const box = element('div', 'copy', head, author, body)
    const gutter = element('div', 'gutter')
    root.append(style, element('div', 'row', gutter, box))
    parts.set(host, { box, label, aside, check, checks: !!onCheck, author, gutter, detail })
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

// Who wrote a copy, on an element of its own in the row of Reddit's tombstone,
// where it says "[deleted]": on new reddit the copy's own line, who wrote it,
// its score and how long ago; on old reddit the name alone, in the tagline
// beside Reddit's own score and time, as old reddit names a comment's author
const BYLINE_STYLES = `
:host { display: block; min-width: 0; }
.author { margin: 0; font-size: 12px; line-height: 16px; }
.name { font-weight: 600; }
.points, .when { color: var(--color-neutral-content-weak, #787c7e); }
${WHEN_LINK_STYLES}
`
const OLD_BYLINE_STYLES = `
:host { display: inline; }
.name { font-weight: bold; color: #369; }
`
// The copy whose byline it is, and whose place a part of Reddit's is hidden for
const COPY_ID = 'data-rev-copy'

// Takes who wrote a copy out of it, to an element of its own: for the row of
// Reddit's tombstone it fills (inRedditRow), and for the what's-new page's
// picture of a filled copy (whatsnew.tsx)
export function bylineApart(host: HTMLElement, copy: ShownCopy, oldReddit = false): HTMLElement {
    const own = parts.get(host)
    if (own) own.author.hidden = true
    const byline = element(oldReddit ? 'span' : 'div', KEPT_BYLINE)
    byline.setAttribute(COPY_ID, copy.id)
    const root = byline.attachShadow({ mode: 'closed' })
    const style = document.createElement('style')
    style.textContent = oldReddit ? OLD_BYLINE_STYLES : BYLINE_STYLES
    root.append(style, oldReddit ? element('span', 'name', copy.author) : authorLine(copy))
    return byline
}

// A copy's label, and its check button where a person can ask
export function setCopyState(host: HTMLElement, state: CopyState) {
    const own = parts.get(host)
    if (!own || own.buried) return
    own.label.textContent = LABEL[state]
    own.label.title = state === 'removed' ? '' : EITHER
    own.aside.textContent = ASIDE[state] || ''
    own.box.classList.toggle('unsettled', state !== 'removed')
    own.check.textContent = state === 'unknown' ? 'check again' : 'check which'
    own.check.hidden = !own.checks || state === 'removed' || state === 'checking'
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
// Before who wrote the copy, as old reddit's [–] is before who wrote a comment
const beforeAuthor = (own: Parts, button: HTMLElement) => {
    const byline = element('div', 'byline')
    own.author.replaceWith(byline)
    byline.append(button, own.author)
}

// A copy placed in the thread folds as Reddit's comments do: by a "[–]" before
// who wrote it on old reddit, and on new reddit by a round "−" in its gutter,
// where Reddit's column of avatars has a folded comment's "+". Folded, it keeps
// its first line and who wrote it, and hides its words, and onFold hides
// what's placed under it (recovered-inserter.ts).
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

// A filled copy folds with the comment it fills: its button before who wrote
// it is that comment's own, and the copy goes and comes back with the
// comment's words, as it's inside the comment on new reddit and follows it on
// old (fillOldRedditTombstone). Reddit's own button opens it again.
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

// Who wrote the copy, in place of the line of Reddit's tombstone that says
// "[deleted]": new reddit's row of who wrote a comment, laid out as it was, or
// the name in old reddit's tagline. The copy no longer says it itself. False
// where there's no such line, and the copy keeps its own.
// A line placed by its slot goes in the same slot: where the comment draws
// its rows in its own shadow root, as Reddit's pages of 2025 did, a byline
// without one would land with the words, out of sight while the comment is
// folded, and the folded comment would show no one.
function inRedditRow(
    host: HTMLElement,
    copy: ShownCopy,
    line: Element | null | undefined,
    keep: (Element | null | undefined)[],
    oldReddit: boolean,
): boolean {
    if (!hideable(line, keep)) return false
    const byline = bylineApart(host, copy, oldReddit)
    if (!oldReddit) layOutAs(byline, line)
    const slot = line.getAttribute('slot')
    if (slot) byline.setAttribute('slot', slot)
    hide(line, copy.id)
    line.after(byline)
    return true
}

// Puts the copy in the tombstone's place, its lines where the notice's started,
// the line beside its words where the column they're both in does: above the
// tombstone's buttons, the notice hidden, and who wrote it in the row that said
// "[deleted]", which folds the comment, as a comment's row does. Where the
// notice isn't found it stays, and where the row isn't, the copy says who
// wrote it itself, below Reddit's row, and folds with the comment by a button
// of its own there. False when it's there already, or the tombstone has no
// place for it.
export function fillTombstone(tombstone: HTMLElement, copy: ShownCopy): boolean {
    if (ownPart(tombstone, `.${KEPT_COPY}`)) return false
    const host = keptCopyHost(copy)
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
    if (!inRedditRow(host, copy, row, keep, false)) foldsWithComment(host, tombstone, true)
    noteShownCopy(copy.id, host)
    // Nothing beside the copy suggests reveddit.com had it
    tombstone.querySelectorAll(`.${REVEDDIT_LINK}`).forEach(link => {
        if (link.closest('shreddit-comment') === tombstone) link.remove()
    })
    return true
}

// Old reddit's "[removed]" (archive-missing.ts), a moderator's removal whether
// or not its author deleted it afterwards: the copy goes in the tombstone's
// place, its words where the "[removed]" was, hidden, and who wrote it where
// the tagline says "[deleted]", beside the tombstone's own [–], which folds it.
// Where the tagline doesn't say it, the copy says who wrote it itself, its own
// [–] before, and folds by either, whatever Reddit's styles hide. The
// tombstone is opened so the copy shows at once, as a filled tombstone is on
// new reddit. False when it's there already, or there's no place for it.
export function fillOldRedditTombstone(tombstone: HTMLElement, copy: ShownCopy, host = keptCopyHost(copy)): boolean {
    const entry = tombstone.querySelector(':scope > .entry')
    if (!entry || entry.querySelector(`.${KEPT_COPY}`)) return false
    const words = entry.querySelector('.usertext-body .md')
    if (hideable(words, [])) {
        words.after(host)
        hide(words, copy.id)
    } else entry.append(host)
    filledIn.set(host, tombstone)
    const tagline = entry.querySelector('.tagline')
    const deleted = tagline && Array.from(tagline.children).find(el => el.textContent?.trim() === DELETED_AUTHOR)
    if (!inRedditRow(host, copy, deleted, [host], true)) foldsWithComment(host, tombstone, false)
    noteShownCopy(copy.id, host)
    openComment(tombstone)
    const follow = () => (host.style.display = tombstone.classList.contains('collapsed') ? 'none' : '')
    new MutationObserver(follow).observe(tombstone, { attributes: true, attributeFilter: ['class'] })
    follow()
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
    own.label.textContent = 'Deleted by its author'
    own.label.title = ''
    own.aside.textContent = ''
    own.box.classList.add('unsettled')
    own.detail.textContent = 'Your copy is gone with it.'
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
// any other comes down, a filled one leaving Reddit's own tombstone
export function dropKeptCopies(ids: string[]) {
    shown = shown.filter(({ id, el }) => {
        const copy = el.deref()
        if (!copy) return false
        if (!ids.includes(id)) return true
        const host = copy.classList.contains(PLACED) && copy.querySelector<HTMLElement>(`:scope > .${KEPT_COPY}`)
        if (!host) {
            takeDown(copy, id)
            return false
        }
        bury(host)
        return true
    })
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
