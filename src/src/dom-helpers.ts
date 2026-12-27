/**
 * Observes the DOM for elements matching a selector being added.
 * Only fires for newly added elements, not existing ones.
 * Replaces arrive.js functionality.
 */
export function observe(
    parent: Element | Document,
    selector: string,
    callback: (element: Element) => void,
): MutationObserver {
    const observer = new MutationObserver(mutations => {
        for (const mutation of mutations) {
            for (const node of Array.from(mutation.addedNodes)) {
                if (node.nodeType !== Node.ELEMENT_NODE) continue
                const el = node as Element
                if (el.matches(selector)) callback(el)
                el.querySelectorAll(selector).forEach(child => callback(child))
            }
        }
    })
    observer.observe(parent, { childList: true, subtree: true })
    return observer
}

// A page the browser loads ahead of time (prerenders) may never be shown. What's
// given to whenShown waits until it is, and on any other page runs now.
export const isPrerendering = () => !!(document as { prerendering?: boolean }).prerendering
export const whenShown = (run: () => void) => {
    if (isPrerendering()) document.addEventListener('prerenderingchange', run, { once: true })
    else run()
}

// Nothing goes on a page from an HTML string (tests/integration/rule_no_html_strings.test.js)
const HTML_NS = 'http://www.w3.org/1999/xhtml'
const SVG_NS = 'http://www.w3.org/2000/svg'

export function element(tag: string, className: string, ...children: (string | Node)[]): HTMLElement {
    const made = document.createElement(tag)
    if (className) made.className = className
    made.append(...children)
    return made
}

// A 16-pixel icon in the text's color
export function icon(path: string, evenOdd = false): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, 'svg')
    svg.setAttribute('fill', 'currentColor')
    if (evenOdd) svg.setAttribute('fill-rule', 'evenodd')
    svg.setAttribute('height', '16')
    svg.setAttribute('width', '16')
    svg.setAttribute('viewBox', '0 0 20 20')
    const shape = document.createElementNS(SVG_NS, 'path')
    shape.setAttribute('d', path)
    svg.appendChild(shape)
    return svg
}

// What Reddit's markdown makes
const MARKDOWN_TAGS = new Set(
    'a b blockquote br code del div em h1 h2 h3 h4 h5 h6 hr i img li ol p pre s span strike strong sub sup table tbody td tfoot th thead tr u ul'.split(
        ' ',
    ),
)
const MARKDOWN_ATTRIBUTES = new Set('align alt class colspan height href rel rowspan src start title width'.split(' '))
// Code and controls, not words, so what's inside goes too
const DROPPED_TAGS = new Set(
    'embed head iframe math noscript object script select style svg template textarea title'.split(' '),
)
const isWebAddress = (value: string) => {
    try {
        return ['http:', 'https:', 'mailto:'].includes(new URL(value, 'https://www.reddit.com/').protocol)
    } catch {
        return false
    }
}

// How a spoiler reads in markdown's HTML. New reddit draws its own element
// instead, which keeping words alone would turn into plain text.
export const SPOILER_CLASS = 'md-spoiler-text'
const NEW_REDDIT_SPOILER = 'shreddit-spoiler'

// What stands in for a picture, a GIF or a video in a kept comment. New reddit
// plays a comment's GIF in a shreddit-player that holds its address and no
// words, so keeping words alone would leave nothing.
const mediaLabel = (el: Element) =>
    el.localName === 'img'
        ? '[image]'
        : el.localName === 'shreddit-player' || el.localName === 'video'
          ? el.hasAttribute('gif')
              ? '[gif]'
              : '[video]'
          : undefined

// A post's text (keptPostHTML) is kept as a comment's is, but for two things.
// Reddit wraps each link in a card's text in <object role="none">, which
// otherwise goes with all it holds: there its words stay. And a picture or
// video stays a label with no link unless it's on http or https off Reddit's
// own hosts, as a post keeps no link to Reddit's media
// (SUBREDDIT-REMOVALS-PLAN-2026-12.md, Step 3; Review 2's held low 28).
type KeepAs = 'comment' | 'post'
// Reddit's own hosts, its media's among them (i.redd.it, v.redd.it,
// preview.redd.it, its galleries)
const REDDIT_HOSTS = ['reddit.com', 'redd.it', 'redditmedia.com', 'redditstatic.com', 'reddituploads.com']
export const isRedditHost = (hostname: string) => {
    const host = hostname.toLowerCase().replace(/\.$/, '')
    return REDDIT_HOSTS.some(reddit => host === reddit || host.endsWith(`.${reddit}`))
}
// Reddit's own media, which a post's text links to as new reddit draws a
// picture in it (a figure's link to preview.redd.it around the image): its
// media hosts, and its galleries and media viewer on reddit.com
const REDDIT_MEDIA_HOSTS = ['redd.it', 'redditmedia.com', 'reddituploads.com', 'redditstatic.com']
const isRedditMediaAddress = (value: string) => {
    try {
        const { hostname, pathname } = new URL(value, 'https://www.reddit.com/')
        const host = hostname.toLowerCase().replace(/\.$/, '')
        return (
            REDDIT_MEDIA_HOSTS.some(media => host === media || host.endsWith(`.${media}`)) ||
            (isRedditHost(host) && /^\/(?:gallery|media)(?:\/|$)/i.test(pathname))
        )
    } catch {
        return true
    }
}
const isPostMediaLink = (src: string) => {
    try {
        const { protocol, hostname } = new URL(src, 'https://www.reddit.com/')
        return ['http:', 'https:'].includes(protocol) && !isRedditHost(hostname)
    } catch {
        return false
    }
}

// New nodes in doc made of only what markdown makes: another tag gives way to
// its words, links and images keep only web addresses, and no other attribute
// (onerror, style) comes along. Keeping a comment (keep) also turns its images,
// GIFs and videos into links, so showing it later fetches nothing, keeps new
// reddit's spoilers, and drops the page's own classes; keeping a post's text
// (keepAs 'post') keeps the words of its links' <object> wrappers too, and
// its links to Reddit's own media lose their addresses.
function markdownNodes(
    parent: Node,
    doc: Document = document,
    keep = false,
    inLink = false,
    keepAs: KeepAs = 'comment',
): Node[] {
    return Array.from(parent.childNodes).flatMap((node): Node[] => {
        if (node.nodeType === node.TEXT_NODE) return [doc.createTextNode(node.textContent || '')]
        if (node.nodeType !== node.ELEMENT_NODE) return []
        const el = node as Element
        if (el.namespaceURI !== HTML_NS) return []
        if (keepAs === 'post' && el.localName === 'object') return markdownNodes(el, doc, keep, inLink, keepAs)
        if (DROPPED_TAGS.has(el.localName)) return []
        const isLink = inLink || el.localName === 'a'
        const label = keep ? mediaLabel(el) : undefined
        if (label) {
            const src = el.getAttribute('src') || ''
            if (inLink || !isWebAddress(src) || (keepAs === 'post' && !isPostMediaLink(src))) {
                return [doc.createTextNode(label)]
            }
            const link = doc.createElement('a')
            link.setAttribute('href', src)
            link.textContent = label
            return [link]
        }
        const children = markdownNodes(el, doc, keep, isLink, keepAs)
        const spoiler = keep && el.localName === NEW_REDDIT_SPOILER
        if (!spoiler && !MARKDOWN_TAGS.has(el.localName)) return children
        const copy = doc.createElement(spoiler ? 'span' : el.localName)
        for (const { name, value } of Array.from(el.attributes)) {
            if (!MARKDOWN_ATTRIBUTES.has(name) || (keep && name === 'class')) continue
            if ((name === 'href' || name === 'src') && !isWebAddress(value)) continue
            if (keepAs === 'post' && name === 'href' && isRedditMediaAddress(value)) continue
            copy.setAttribute(name, value)
        }
        if (spoiler || (keep && el.classList.contains(SPOILER_CLASS))) copy.setAttribute('class', SPOILER_CLASS)
        copy.append(...children)
        return [copy]
    })
}

// A comment's words as the page shows them, reduced to what markdown makes, in
// a document of their own: one with no window, so an image there fetches
// nothing and nothing runs. For keeping, so the reduced HTML is a string.
let inert: Document | undefined
const inertBox = () => (inert ??= new DOMParser().parseFromString('', 'text/html')).createElement('div')
export function keptCommentHTML(source: Element): string {
    const box = inertBox()
    box.append(...markdownNodes(source, box.ownerDocument, true))
    return box.innerHTML
}
// A post's text, kept as a comment's words are, with its links' <object>
// wrappers kept and no link to Reddit's own media
export function keptPostHTML(source: Element): string {
    const box = inertBox()
    box.append(...markdownNodes(source, box.ownerDocument, true, false, 'post'))
    return box.innerHTML
}
// Its words alone, in one paragraph: for a comment whose reduced HTML runs too
// long, such as a big table, and a post's text too
export function keptCommentText(source: Element): string {
    const box = inertBox()
    const words = box.ownerDocument.createElement('p')
    words.textContent = (source.textContent || '').replace(/\s+/g, ' ').trim()
    box.append(words)
    return box.innerHTML
}

// A comment's HTML as Reddit rendered it (its feeds, old pages and JSON).
// Reddit escapes what people type, and keeping only what markdown makes means
// a slip there still can't run script on reddit.com. Drawn as kept words are,
// with keeping's media rule, so a copy kept from Reddit's JSON while watching
// (archive-watch.ts) fetches nothing either (held low 56); words a page kept
// are drawn as they were.
export function setRedditHTML(target: Element, html: string) {
    const parsed = new DOMParser().parseFromString(`<html><body>${html}`, 'text/html')
    target.replaceChildren(...markdownNodes(parsed.body, document, true))
}

/**
 * Find elements by tag name whose text content matches (case-insensitive).
 * Replaces the custom jQuery :equalsi selector.
 */
export function findByText(parent: Element | Document, tagName: string, text: string): Element[] {
    const lowerText = text.toLowerCase().trim()
    return Array.from(parent.querySelectorAll(tagName)).filter(
        el => (el.textContent || '').toLowerCase().trim() === lowerText,
    )
}
