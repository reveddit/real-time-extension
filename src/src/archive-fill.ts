// A kept copy shown in place of a moderator's tombstone, new reddit's
// (archive-page.ts) or old reddit's "[removed]", or where a thread no longer
// shows the comment (archive-missing.ts). It renders inside a closed shadow
// root on an element of its own, so Reddit's scripts can't read it through
// the page, and the root carries its own styles. Its first line names the
// extension and this browser, and nothing in it links to reveddit.com: the
// copy is the reader's, not the site's.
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

// Who wrote it, its score and how long ago, as Reddit shows them, where known.
// The time says its date when hovered.
const authorLine = (copy: ShownCopy) => {
    const line = element('p', 'author', element('span', 'name', authorOf(copy)))
    if (copy.score !== undefined) {
        line.append(
            ' · ',
            element('span', 'points', `${copy.score.toLocaleString('en-US')} ${copy.score === 1 ? 'point' : 'points'}`),
        )
    }
    if (copy.created) {
        const when = element('span', 'when', ago(copy.created))
        when.title = fullTime(copy.created)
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

// Puts the copy under the tombstone's notice, lined up with it, folding with
// it: its lines where the notice's start, the line beside its words where the
// column they're both in does. False when it's there already, or the tombstone
// has no place for it.
export function fillTombstone(tombstone: HTMLElement, copy: ShownCopy): boolean {
    if (ownPart(tombstone, `.${KEPT_COPY}`)) return false
    const host = keptCopyHost(copy)
    if (!addUnderComment(tombstone, host)) return false
    const indent = `${indentOf(tombstone, host)}px`
    host.style.setProperty('--rev-text', indent)
    host.style.setProperty('--rev-inset', indent)
    foldsWithComment(host, tombstone, true)
    noteShownCopy(copy.id, host)
    // Nothing beside the copy suggests reveddit.com had it
    tombstone.querySelectorAll(`.${REVEDDIT_LINK}`).forEach(link => {
        if (link.closest('shreddit-comment') === tombstone) link.remove()
    })
    return true
}

// Old reddit's "[removed]" (archive-missing.ts), a moderator's removal whether
// or not its author deleted it afterwards: the copy goes under the tombstone's
// own words, the tombstone opened so it shows at once, as a filled tombstone is
// on new reddit. It then folds with the tombstone, by the tombstone's own [–]
// or the copy's, whatever Reddit's styles hide. False when it's there already,
// or there's no place for it.
export function fillOldRedditTombstone(tombstone: HTMLElement, copy: ShownCopy, host = keptCopyHost(copy)): boolean {
    const entry = tombstone.querySelector(':scope > .entry')
    if (!entry || entry.querySelector(`:scope > .${KEPT_COPY}`)) return false
    entry.append(host)
    foldsWithComment(host, tombstone, false)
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
            copy.remove()
            return false
        }
        bury(host)
        return true
    })
}

// Takes copies down, from the page and from the nodes Back would put back: all
// of them when the archive is turned off or cleared, or those of the comments
// whose copies were dropped. A placed copy's replies stay where it was. The
// tombstone's own link returns with the next page's links (content-reddit.ts).
export function removeKeptCopies(ids?: string[]) {
    shown = shown.filter(({ id, el }) => {
        const copy = el.deref()
        if (!copy) return false
        if (ids && !ids.includes(id)) return true
        const replies = copy.querySelector(`:scope > .${PLACED_CHILDREN}`)
        if (replies?.children.length) copy.replaceWith(...Array.from(replies.children))
        else copy.remove()
        return false
    })
}
