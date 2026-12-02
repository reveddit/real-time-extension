// A kept copy shown in place of a moderator's tombstone on new reddit
// (archive-page.ts). It renders inside a closed shadow root on an element of
// its own, so Reddit's scripts can't read it through the page, and the root
// carries its own styles. The label names the extension and this browser, and
// nothing in it links to reveddit.com: the copy is the reader's, not the site's.
import { ShownCopy } from './archive-messages'
import { DELETED_AUTHOR } from './common'
import { addUnderComment, ownPart, REVEDDIT_LINK } from './comment-dom'
import { element, setRedditHTML, SPOILER_CLASS } from './dom-helpers'

export const KEPT_COPY = 'rev-kept-copy'
const REVEALED = 'revealed'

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
.label, .author { margin: 0 0 4px; font-size: 12px; }
.label { color: var(--color-neutral-content-weak, #787c7e); }
.author { font-weight: 600; }
.body p { margin: 0 0 8px; }
.body > :last-child, .body p:last-child { margin-bottom: 0; }
.body a { color: inherit; text-decoration: underline; }
.body blockquote { margin: 4px 0; padding-left: 8px; border-left: 2px solid rgba(128, 128, 128, 0.5); }
.body pre, .body code { font-family: ui-monospace, monospace; white-space: pre-wrap; }
.body table { border-collapse: collapse; }
.body th, .body td { border: 1px solid rgba(128, 128, 128, 0.4); padding: 2px 6px; }
.${SPOILER_CLASS}:not(.${REVEALED}) { background: currentColor; border-radius: 2px; cursor: pointer; }
.${SPOILER_CLASS}:not(.${REVEALED}) * { visibility: hidden; }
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
export const keptCopyLabel = (readAt: number) =>
    `Reveddit Real-Time kept this copy in this browser when you read it on ${dayOf(readAt)}. ` +
    'Moderators removed it after that.'

// The copy on an element of its own, its words in a closed shadow root: a leaf
// that holds only the label, who wrote it and the words. What goes beside it
// in the page, such as a placed copy's replies (recovered-inserter.ts), stays
// outside, since a shadow host's own children don't show without a slot.
export function keptCopyHost(copy: ShownCopy): HTMLElement {
    const host = element('div', KEPT_COPY)
    const root = host.attachShadow({ mode: 'closed' })
    const style = document.createElement('style')
    style.textContent = STYLES
    const body = element('div', 'body')
    setRedditHTML(body, copy.html)
    root.append(
        style,
        element(
            'div',
            'copy',
            element('p', 'label', keptCopyLabel(copy.readAt)),
            // As Reddit names an account deleted since: no u/
            element('p', 'author', copy.author === DELETED_AUTHOR ? DELETED_AUTHOR : `u/${copy.author}`),
            body,
        ),
    )
    // A spoiler shows its words when clicked, as on Reddit
    root.addEventListener('click', event => {
        const spoiler = (event.target as Element | null)?.closest?.(`.${SPOILER_CLASS}:not(.${REVEALED})`)
        if (!spoiler) return
        spoiler.classList.add(REVEALED)
        event.preventDefault()
    })
    return host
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

// Old reddit's "[removed]", once a clicked check of the comment's own page
// confirmed a moderator removed it (archive-missing.ts): the copy goes under
// the tombstone's own words. False when it's there already, or there's no
// place for it.
export function fillOldRedditTombstone(tombstone: HTMLElement, copy: ShownCopy): boolean {
    const entry = tombstone.querySelector(':scope > .entry')
    if (!entry || entry.querySelector(`:scope > .${KEPT_COPY}`)) return false
    const host = keptCopyHost(copy)
    entry.append(host)
    noteShownCopy(copy.id, host)
    return true
}

// Takes copies down, from the page and from the nodes Back would put back: all
// of them when the archive is turned off or cleared, or those of the comments
// whose copies were dropped. The tombstone's own link returns with the next
// page's links (content-reddit.ts).
export function removeKeptCopies(ids?: string[]) {
    shown = shown.filter(({ id, el }) => {
        const copy = el.deref()
        if (!copy) return false
        if (ids && !ids.includes(id)) return true
        copy.remove()
        return false
    })
}
