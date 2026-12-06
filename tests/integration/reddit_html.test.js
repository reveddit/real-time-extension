// A removed comment goes back on the page through setRedditHTML, which keeps
// only what Reddit's markdown makes, by keeping's rules: a picture, GIF or
// video drawn as a link, so drawing fetches nothing, and no class of the
// page's (held low 56 of SUBREDDIT-REMOVALS-PLAN-2026-12.md, for words kept
// from Reddit's JSON while watching); and icons through icon()
import { describe, it, expect, beforeEach } from 'vitest'
import { parseHTML, DOMParser } from 'linkedom'
import { markdownToHTML } from '../../src/src/ui/markdown.ts'
import { icon, keptCommentHTML, setRedditHTML } from '../../src/src/dom-helpers.ts'

beforeEach(() => {
    globalThis.document = parseHTML('<html><body></body></html>').document
    globalThis.DOMParser = DOMParser
})

const put = html => {
    const el = document.createElement('div')
    el.appendChild(document.createTextNode('what was there'))
    setRedditHTML(el, html)
    return el
}
// Tags, attributes and words, with attributes in any order (linkedom lists them backwards)
const attributes = el => [...el.attributes].map(a => `${a.name}=${a.value}`).sort()
const shape = node =>
    node.nodeType === node.TEXT_NODE
        ? node.textContent
        : [node.localName, attributes(node), ...[...node.childNodes].map(shape)]

describe('setRedditHTML', () => {
    it("keeps all that Reddit's markdown makes, as innerHTML would", () => {
        const markdown = [
            '# Head',
            '### Small head',
            '*em* **strong** ***both*** ~~gone~~ ^up `code` and a footnote^(note)',
            '> a quote',
            '>> nested',
            '',
            '* one',
            '* two',
            '    * three',
            '',
            '3. third',
            '4. fourth',
            '',
            '    a code block',
            '',
            '| left | right | middle |',
            '|:--|--:|:-:|',
            '| a | b | c |',
            '',
            '[a link](https://example.com/x?y=1&z=2 "a title"), [a relative one](/r/sub/wiki), /r/sub, u/someone, https://auto.example.com',
            '',
            '---',
            '',
            '>!a spoiler!< and a line  ',
            'broken & <b>typed</b> &lt;i&gt;',
        ].join('\n')
        const html = markdownToHTML(markdown)
        const direct = document.createElement('div')
        direct.innerHTML = html
        expect(html).toContain('<table>')
        expect(html).toContain('title="a title"')
        expect(shape(put(html))).toEqual(shape(direct))
    })

    it('takes what was there away', () => {
        expect(put('<p>new</p>').textContent).toBe('new')
    })

    it('leaves out script, styles, frames and drawings with all that is in them', () => {
        const el = put(
            '<p>a<script>alert(1)</script><style>p { display: none }</style><iframe src="https://example.com"></iframe>' +
                '<svg><text>drawn</text></svg><math><mi>x</mi></math><template><b>t</b></template><noscript>n</noscript>b</p>',
        )
        expect(el.innerHTML).toBe('<p>ab</p>')
    })

    it('keeps words and web addresses, and no handler, style, id or class', () => {
        const el = put(
            '<p id="x" class="c" style="position: fixed" onclick="alert(1)">t' +
                '<a href="https://example.com/" class="c" title="t" onclick="alert(1)">link</a>' +
                '<img src="https://i.redd.it/a.png" onerror="alert(1)" alt="a" srcset="https://x.example/b.png 2x"></p>',
        )
        expect(attributes(el.querySelector('p'))).toEqual([])
        expect([...el.querySelectorAll('a')].map(attributes)).toEqual([
            ['href=https://example.com/', 'title=t'],
            ['href=https://i.redd.it/a.png'],
        ])
    })

    // Words kept from Reddit's JSON were never reduced as a page's are, and
    // the background has no document to reduce them in
    it('draws a picture, a GIF or a video as a link to it, so drawing fetches nothing, and a spoiler as one', () => {
        const el = put(
            '<p><img src="https://i.redd.it/a.png" alt="a"> <video src="https://v.redd.it/b"></video> ' +
                '<span class="md-spoiler-text">hidden</span> <a href="https://example.com/"><img src="https://example.com/c.png"></a></p>',
        )
        expect(el.querySelector('img, video')).toBe(null)
        expect(el.innerHTML).toBe(
            '<p><a href="https://i.redd.it/a.png">[image]</a> <a href="https://v.redd.it/b">[video]</a> ' +
                '<span class="md-spoiler-text">hidden</span> <a href="https://example.com/">[image]</a></p>',
        )
    })

    it('draws words a page kept as they were', () => {
        const source = document.createElement('div')
        source.innerHTML =
            '<p class="_1qeIAgB0cPwnLhDF9XSiJM">a <a href="https://example.com/">link</a> <img src="https://i.redd.it/a.png"> ' +
            '<shreddit-spoiler>hidden</shreddit-spoiler></p><blockquote><p>quoted</p></blockquote>'
        const kept = keptCommentHTML(source)
        expect(kept).toContain('[image]')
        expect(put(kept).innerHTML).toBe(kept)
    })

    it("gives a link that isn't a web address its words but not its address", () => {
        const el = put(
            '<a href="javascript:alert(1)">a</a><a href=" java\tscript:alert(1)">b</a><a href="data:text/html,x">c</a>' +
                '<img src="javascript:alert(1)"><a href="/r/sub">d</a><a href="#s">e</a><a href="mailto:a@example.com">f</a>',
        )
        expect([...el.querySelectorAll('a')].map(a => `${a.textContent}:${a.getAttribute('href')}`)).toEqual([
            'a:null',
            'b:null',
            'c:null',
            'd:/r/sub',
            'e:#s',
            'f:mailto:a@example.com',
        ])
        // A picture with no web address is its label alone
        expect(el.querySelector('img')).toBe(null)
        expect(el.textContent).toBe('abc[image]def')
    })

    it('lets other tags give way to their words, and leaves out comments', () => {
        const el = put(
            '<!-- SC_OFF --><div class="md"><form><button>press</button><input value="v"></form><custom-el>words</custom-el></div><!-- SC_ON -->',
        )
        expect(el.innerHTML).toBe('<div>presswords</div>')
    })

    it('keeps escaped tags as words', () => {
        const el = put('<p>&lt;img src=x onerror=alert(1)&gt;</p>')
        expect(el.querySelector('img')).toBe(null)
        expect(el.textContent).toBe('<img src=x onerror=alert(1)>')
    })
})

describe('icon', () => {
    it('draws a path in the text color', () => {
        const svg = icon('M0 0h20v20H0z', true)
        expect(svg.namespaceURI).toBe('http://www.w3.org/2000/svg')
        expect(svg.getAttribute('fill')).toBe('currentColor')
        expect(svg.getAttribute('fill-rule')).toBe('evenodd')
        expect(svg.querySelector('path').getAttribute('d')).toBe('M0 0h20v20H0z')
        expect(icon('M0 0').getAttribute('fill-rule')).toBe(null)
    })
})
