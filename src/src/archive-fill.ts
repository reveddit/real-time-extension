// A kept copy shown in place of a moderator's tombstone on new reddit
// (archive-page.ts), or where a thread no longer shows the comment
// (archive-missing.ts). It renders inside a closed shadow root on an element
// of its own, so Reddit's scripts can't read it through the page, and the
// root carries its own styles. The label names the extension and this browser,
// and nothing in it links to reveddit.com: the copy is the reader's, not the
// site's.
import browser from 'webextension-polyfill'
import { ShownCopy } from './archive-messages'
import { DELETED_AUTHOR } from './common'
import { addUnderComment, ownPart, PLACED_CHILDREN, REVEDDIT_LINK } from './comment-dom'
import { element, setRedditHTML, SPOILER_CLASS } from './dom-helpers'

export const KEPT_COPY = 'rev-kept-copy'
const REVEALED = 'revealed'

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
export const fromLine = () => element('p', 'from', extensionNameLink(), ' note')

const STYLES = `
:host { display: block; margin: 4px 0 8px; }
.copy {
    border-left: 3px solid #ff585b;
    background: rgba(255, 88, 91, 0.07);
    border-radius: 4px;
    padding: 6px 10px;
    font-size: 14px;
    line-height: 1.45;
    overflow-wrap: anywhere;
}
.copy.unsettled { border-left-color: #8c8c8c; background: rgba(128, 128, 128, 0.08); }
${FROM_STYLES}
.status { margin: 0 0 2px; font-weight: 700; }
.detail { margin: 0 0 6px; font-size: 12px; color: var(--color-neutral-content-weak, #787c7e); }
.author { margin: 0 0 4px; font-size: 12px; font-weight: 600; }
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
    margin-left: 6px;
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

// In the reader's own time zone, with the year when it isn't this one
const dayOf = (ms: number) => {
    const day = new Date(ms)
    return day.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        ...(day.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }),
    })
}
export const copyDetail = (readAt: number) => `Your copy, kept in this browser when you read it on ${dayOf(readAt)}.`

// What a copy's status says: a removal known by its tombstone or by a check;
// before a check, or when one couldn't tell, that it's gone either way
export type CopyState = 'removed' | 'unsettled' | 'checking' | 'unknown'
const STATUS: Record<CopyState, string> = {
    removed: 'Removed by moderators',
    unsettled: 'Not shown on Reddit: removed by a moderator, or deleted by its author',
    checking: 'Not shown on Reddit. Checking whether moderators removed it…',
    unknown: "Not shown on Reddit, and its page doesn't say whether moderators removed it or its author deleted it",
}

// As Reddit names an account deleted since: no u/
export const authorOf = (copy: ShownCopy) => (copy.author === DELETED_AUTHOR ? DELETED_AUTHOR : `u/${copy.author}`)

// Each copy's status and check button, to change as a check goes
const parts = new WeakMap<HTMLElement, { box: HTMLElement; said: HTMLElement; check: HTMLElement; checks: boolean }>()

// The copy on an element of its own, its words in a closed shadow root: a leaf
// that holds only the note's lines, who wrote it and the words. What goes
// beside it in the page, such as a placed copy's replies
// (recovered-inserter.ts), stays outside, since a shadow host's own children
// don't show without a slot. With onCheck, a copy not yet known removed has a
// button to check which it was.
export function keptCopyHost(copy: ShownCopy, state: CopyState = 'removed', onCheck?: () => void): HTMLElement {
    const host = element('div', KEPT_COPY)
    const root = host.attachShadow({ mode: 'closed' })
    const style = document.createElement('style')
    style.textContent = STYLES
    const body = element('div', 'body')
    setRedditHTML(body, copy.html)
    const said = element('span', 'said')
    const check = element('button', 'check')
    check.addEventListener('click', event => {
        event.preventDefault()
        onCheck?.()
    })
    const box = element(
        'div',
        'copy',
        fromLine(),
        element('p', 'status', said, check),
        element('p', 'detail', copyDetail(copy.readAt)),
        element('p', 'author', authorOf(copy)),
        body,
    )
    root.append(style, box)
    parts.set(host, { box, said, check, checks: !!onCheck })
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

// A copy's status, and its check button where a person can ask
export function setCopyState(host: HTMLElement, state: CopyState) {
    const own = parts.get(host)
    if (!own) return
    own.said.textContent = STATUS[state]
    own.box.classList.toggle('unsettled', state !== 'removed')
    own.check.textContent = state === 'unknown' ? 'check again' : 'check which'
    own.check.hidden = !own.checks || state === 'removed' || state === 'checking'
}

// Every copy shown in this document, filled or placed (recovered-inserter.ts),
// on the page or not: Reddit keeps a left page's nodes, copies included, to put
// back on Back. Held weakly, so a page Reddit lets go of isn't kept alive.
let shown: { id: string; el: WeakRef<HTMLElement> }[] = []
export const noteShownCopy = (id: string, el: HTMLElement) => {
    shown = shown.filter(entry => entry.el.deref())
    shown.push({ id, el: new WeakRef(el) })
}

// Puts the copy under the tombstone's notice. False when it's there already, or
// the tombstone has no place for it.
export function fillTombstone(tombstone: HTMLElement, copy: ShownCopy): boolean {
    if (ownPart(tombstone, `.${KEPT_COPY}`)) return false
    const host = keptCopyHost(copy)
    if (!addUnderComment(tombstone, host)) return false
    noteShownCopy(copy.id, host)
    // Nothing beside the copy suggests reveddit.com had it
    tombstone.querySelectorAll(`.${REVEDDIT_LINK}`).forEach(link => {
        if (link.closest('shreddit-comment') === tombstone) link.remove()
    })
    return true
}

// Old reddit's "[removed]" (archive-missing.ts), which can also be a removal
// its author then deleted, so its label waits for a check of the comment's
// own page: the copy goes under the tombstone's own words. False when it's
// there already, or there's no place for it.
export function fillOldRedditTombstone(tombstone: HTMLElement, copy: ShownCopy, host = keptCopyHost(copy)): boolean {
    const entry = tombstone.querySelector(':scope > .entry')
    if (!entry || entry.querySelector(`:scope > .${KEPT_COPY}`)) return false
    entry.append(host)
    noteShownCopy(copy.id, host)
    return true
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
