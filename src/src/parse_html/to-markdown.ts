// The markdown an item's words were written in, from the HTML its page shows.
// Reddit's JSON gives markdown, so the bridge does too when it reads a page in
// the JSON's place (bridge-pages.ts, PLAN-PAGE-BRIDGE-2026-12.md). Read from
// text, as Chrome's worker has no DOM.
//
// The saved pages have p, a, em, strong, s, code, pre, blockquote, ul, ol, li,
// h1, h3, br, hr, figures, players and shreddit-spoiler. Tables and superscript
// are read as HTML has them, seen on no save. Anything else is looked through,
// so its words stay.

import { decodeEntities } from './new'

interface Element {
    tag: string
    attrs: string
    inside: (Element | string)[]
}

// A comment, a tag with its attributes, a ">" in a quoted value among them, or text
const PIECES = /<!--[\s\S]*?-->|<(\/?)([a-z][\w-]*)((?:[^>"]|"[^"]*")*)>|[^<]+|</gi
const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'source', 'path', 'link', 'meta', 'wbr'])
// Their text isn't the author's
const UNREAD_TAGS = new Set(['svg', 'style', 'script', 'template'])

const parse = (html: string): Element => {
    const root: Element = { tag: '', attrs: '', inside: [] }
    const open = [root]
    for (const [piece, slash, name, attrs] of html.matchAll(PIECES)) {
        const at = open[open.length - 1]
        if (piece.startsWith('<!--')) continue
        if (!name) {
            at.inside.push(decodeEntities(piece))
            continue
        }
        const tag = name.toLowerCase()
        if (slash) {
            // An end tag closes the last one open of its name, and one with none closes nothing
            const from = open.map(element => element.tag).lastIndexOf(tag)
            if (from > 0) open.length = from
            continue
        }
        const element: Element = { tag, attrs, inside: [] }
        at.inside.push(element)
        if (!VOID_TAGS.has(tag) && !/\/\s*$/.test(attrs)) open.push(element)
    }
    return root
}

const attrOf = ({ attrs }: Element, name: string): string => {
    const value = new RegExp(`(?:^|\\s)${name}="([^"]*)"`, 'i').exec(attrs)?.[1]
    return value === undefined ? '' : decodeEntities(value)
}
const isElement = (node: Element | string): node is Element => typeof node !== 'string'
const find = (element: Element, tag: string): Element | undefined => {
    for (const node of element.inside) {
        if (!isElement(node)) continue
        const found = node.tag === tag ? node : find(node, tag)
        if (found) return found
    }
    return undefined
}
// The spaces HTML and markdown drop at an edge. A no-break space is a character
// to both, and "&nbsp;" alone is how people leave a line empty. By hand, as a
// pattern for the end starts over at each space of a long run in the middle.
const EDGE_SPACES = ' \t\n\r\f'
const trimmed = (text: string) => {
    let [from, to] = [0, text.length]
    while (from < to && EDGE_SPACES.includes(text[from])) from++
    while (to > from && EDGE_SPACES.includes(text[to - 1])) to--
    return text.slice(from, to)
}
const rawText = (element: Element): string =>
    UNREAD_TAGS.has(element.tag)
        ? ''
        : element.inside.map(node => (isElement(node) ? (node.tag === 'br' ? '\n' : rawText(node)) : node)).join('')

// What markdown would act on, escaped. An underscore inside a word does nothing
// there, so a name like some_name stays as it is, unless another underscore ends
// a word after it: Reddit's markdown takes even an escaped one for the end of italics.
const SPECIAL = /[\\`*[\]^]|~(?=~)|&(?=#?\w+;)|>(?=!)/g
const LOOSE_UNDERSCORE = /(?<![^\W_])_|_(?![^\W_])/
const escapeText = (text: string) => {
    const escaped = text.replace(SPECIAL, '\\$&')
    return LOOSE_UNDERSCORE.test(text) ? escaped.replace(/_/g, '\\_') : escaped
}
// What starts a heading, a quote, a list or a rule at the start of a line. A ">!"
// there is a spoiler's own, as an author's is escaped by now.
const escapeLineStart = (line: string) =>
    line.replace(/^( *)(?=#|>(?!!)|[+-](?:\s|$)|-{2,}\s*$)/, '$1\\').replace(/^( *\d+)([.)])(?=\s|$)/, '$1\\$2')

const reddit = 'https://www.reddit.com'
const absolute = (href: string) => (/^\/(?!\/)/.test(href) ? reddit + href : href)
const SIMPLE_URL = /^https?:\/\/[^\s<>()[\]\\*~^`]+[\w/]$/

// Reddit makes some words in a comment links to its own search. The author didn't.
const isRedditsOwnLink = (href: string) => /^\/search\/?\?.*\bcId=/.test(href)

const link = (element: Element, words: string): string => {
    const href = attrOf(element, 'href')
    const text = trimmed(rawText(element))
    if (!href || isRedditsOwnLink(href)) return words
    if (!trimmed(words)) return find(element, 'img') || find(element, 'shreddit-player') ? absolute(href) : ''
    // u/name and r/name are links by themselves
    const mention = /^\/?(u|r)\/([\w-]+)$/.exec(text)
    const path = href
        .replace(/^https?:\/\/(?:www\.)?reddit\.com/, '')
        .replace(/\/$/, '')
        .replace(/^\/u\//i, '/user/')
    if (mention && path.toLowerCase() === `/${mention[1] === 'u' ? 'user' : 'r'}/${mention[2]}`.toLowerCase())
        return text
    if (text === href && SIMPLE_URL.test(href)) return href
    return `[${trimmed(words)}](${absolute(href)
        .replace(/[()\\]/g, '\\$&')
        .replace(/\s/g, '%20')})`
}

// Markdown reads no emphasis with a space just inside its marks, so spaces go outside
const wrapped = (mark: string, words: string, end = mark) => {
    const [, before, inner, after] = /^([ \n]*)([\s\S]*?)([ \n]*)$/.exec(words) as RegExpExecArray
    return inner ? before + mark + inner + end + after : words
}
// Its brackets hold no escaped character and no ")": words with one stay plain
const raised = (words: string) => (/[\\)]/.test(words) ? words : wrapped('^(', words, ')'))
const code = (text: string) => {
    if (!trimmed(text)) return text
    const mark = text.includes('`') ? '``' : '`'
    return mark.length > 1 ? `${mark} ${text} ${mark}` : mark + text + mark
}

const INLINE_MARKS: Record<string, string> = {
    strong: '**',
    b: '**',
    em: '*',
    i: '*',
    s: '~~',
    del: '~~',
    strike: '~~',
}
const isBold = ({ tag }: Element) => INLINE_MARKS[tag] === '**'
const inline = (element: Element, isInBold = isBold(element)): string => {
    let out = ''
    for (const node of element.inside) {
        let piece: string
        if (!isElement(node)) piece = escapeText(node.replace(/[ \t\n\r\f]+/g, ' '))
        else if (UNREAD_TAGS.has(node.tag)) continue
        else if (node.tag === 'br') piece = '\n'
        else if (node.tag === 'a') piece = link(node, inline(node, isInBold))
        else if (node.tag === 'code') piece = code(rawText(node))
        else if (node.tag === 'sup') piece = raised(inline(node, isInBold))
        else if (node.tag === 'shreddit-spoiler') piece = wrapped('>!', inline(node, isInBold), '!<')
        else if (node.tag === 'img') piece = escapeText(attrOf(node, 'alt'))
        else {
            // Bold and italics together need marks that can't be taken for each other's
            const isMixed = isInBold || !!find(node, 'strong') || !!find(node, 'b')
            const mark = INLINE_MARKS[node.tag] === '*' && isMixed ? '_' : INLINE_MARKS[node.tag]
            piece = mark ? wrapped(mark, inline(node, isInBold || isBold(node))) : inline(node, isInBold)
            // Two in a row are one to markdown, which reads four marks as none
            if (mark && out.endsWith(mark) && piece.startsWith(mark) && !out.endsWith('\\' + mark)) {
                out = out.slice(0, -mark.length)
                piece = piece.slice(mark.length)
            }
        }
        out += piece
    }
    return out
}

const BLOCK_TAGS = new Set([
    ...['p', 'div', 'blockquote', 'pre', 'ul', 'ol', 'li', 'hr', 'figure', 'figcaption', 'table'],
    ...['h1', 'h2', 'h3', 'h4', 'h5', 'h6'],
])
const holdsBlocks = (element: Element): boolean =>
    element.inside.some(node => isElement(node) && (BLOCK_TAGS.has(node.tag) || holdsBlocks(node)))

// One paragraph's text: its spaces as a page shows them, two before a line break
const paragraph = (words: string): string => {
    const lines = words.split('\n').map(line => escapeLineStart(trimmed(line.replace(/ +/g, ' '))))
    // Without the empty ones at either end
    while (lines.length && !lines[lines.length - 1]) lines.pop()
    return lines.slice(Math.max(0, lines.findIndex(Boolean))).join('  \n')
}
const indented = (text: string, by: string) => text.replace(/\n(?=[^\n])/g, '\n' + by)

const list = (element: Element): string => {
    const first = Number(attrOf(element, 'start')) || 1
    const items = element.inside.filter(isElement).filter(node => node.tag === 'li')
    const parts = items.map((item, i) => {
        const blocks = blocksIn(item)
        const isTight = blocks.every(({ tag }, n) => !n || tag === 'ul' || tag === 'ol')
        const marker = element.tag === 'ol' ? `${first + i}. ` : '* '
        return {
            isTight,
            text: marker + indented(blocks.map(({ text }) => text).join(isTight ? '\n' : '\n\n'), '    '),
        }
    })
    return parts.map(({ text }) => text).join(parts.every(({ isTight }) => isTight) ? '\n' : '\n\n')
}

const table = (element: Element): string => {
    const rows: Element[] = []
    const collect = (node: Element) =>
        node.inside.filter(isElement).forEach(child => (child.tag === 'tr' ? rows.push(child) : collect(child)))
    collect(element)
    const lines = rows.map(
        row =>
            '|' +
            row.inside
                .filter(isElement)
                .map(cell => paragraph(inline(cell)).replace(/\s*\n/g, ' ').replace(/\|/g, '&#124;') + '|')
                .join(''),
    )
    const columns = rows[0]?.inside.filter(isElement).length || 0
    return [lines[0], '|' + ':-|'.repeat(columns), ...lines.slice(1)].join('\n')
}

// A picture or a player, by its link, as the JSON's words have one
const figure = (element: Element): string => {
    const media = find(element, 'img') || find(element, 'shreddit-player')
    const link = find(element, 'a')
    const url = absolute((link && attrOf(link, 'href')) || (media ? attrOf(media, 'src') : ''))
    const caption = find(element, 'figcaption')
    const words = caption ? paragraph(inline(caption)) : ''
    return words && url ? `[${words}](${url})` : url || words
}

interface Block {
    tag: string
    text: string
}
const blocksIn = (element: Element): Block[] => {
    const blocks: Block[] = []
    let run: Element = { tag: '', attrs: '', inside: [] }
    const add = (tag: string, text: string) => text && blocks.push({ tag, text })
    const endRun = () => {
        add('p', paragraph(inline(run)))
        run = { tag: '', attrs: '', inside: [] }
    }
    for (const node of element.inside) {
        // Reddit's own line over a moderator's pinned comment: "Moderator Announcement Read More »"
        if (element.tag === 'shreddit-mod-comment' && isElement(node) && node.tag === 'faceplate-tracker') continue
        // Words with no block among them, and what they're in, are one paragraph
        if (!isElement(node) || !(BLOCK_TAGS.has(node.tag) || holdsBlocks(node))) {
            run.inside.push(node)
            continue
        }
        endRun()
        const { tag } = node
        if (UNREAD_TAGS.has(tag)) continue
        if (tag === 'hr') add(tag, '---')
        else if (tag === 'pre') {
            const lines = rawText(node).replace(/^\n/, '').trimEnd()
            add(tag, lines && '    ' + indented(lines, '    '))
        } else if (/^h\d$/.test(tag)) {
            const words = paragraph(inline(node)).replace(/\s*\n/g, ' ')
            add(tag, words && `${'#'.repeat(Number(tag[1]))} ${words}`)
        } else if (tag === 'blockquote') {
            const words = blocksIn(node)
                .map(({ text }) => text)
                .join('\n\n')
            add(tag, words && words.replace(/^/gm, '> ').replace(/ +$/gm, end => (end.length > 1 ? '  ' : '')))
        } else if (tag === 'ul' || tag === 'ol') add(tag, list(node))
        else if (tag === 'table') add(tag, table(node))
        else if (tag === 'figure') add('p', figure(node))
        else blocks.push(...blocksIn(node))
    }
    endRun()
    return blocks
}

export const toMarkdown = (html: string): string =>
    blocksIn(parse(html))
        .map(({ text }) => text)
        .join('\n\n')
