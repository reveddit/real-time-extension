// An item's words as markdown, from the HTML its page shows (to-markdown.ts), for
// reveddit.com, which gets markdown from Reddit's JSON. The markup is in the shape
// of the pages saved 2026-11 and 12, its words made up.

import { describe, it, expect } from 'vitest'
import { toMarkdown } from '../../src/src/parse_html/to-markdown'

const cases = rows => rows.forEach(([what, html, markdown]) => it(what, () => expect(toMarkdown(html)).toBe(markdown)))

describe('the words of one paragraph', () => {
    cases([
        [
            'bold, italics, both and struck through',
            '<p><strong>a</strong> <em>b</em> <strong><em>c</em></strong> <s>d</s></p>',
            '**a** *b* **_c_** ~~d~~',
        ],
        ['spaces inside the marks go outside them', '<p>so<em> very </em>true</p>', 'so *very* true'],
        ['two bold parts in a row are one', '<p><strong>a</strong><strong>b</strong></p>', '**ab**'],
        ['a line break', '<p>one<br>two</p>', 'one  \ntwo'],
        ['code, also with a backtick in it', '<p><code>a*b</code> and <code>c`d</code></p>', '`a*b` and `` c`d ``'],
        [
            'a spoiler and raised words',
            '<p><shreddit-spoiler>the end</shreddit-spoiler> x<sup>2</sup></p>',
            '>!the end!< x^(2)',
        ],
        ['entities, as their characters', '<p>Tom &amp; Jerry &lt;3 &#39;&#x27;</p>', "Tom & Jerry <3 ''"],
        ['no comment of the markup, nor what a drawing says', '<p>a<!-- b --><svg><title>c</title></svg></p>', 'a'],
        ['a tag it doesn’t know is looked through', '<p>a <span class="x">b</span> <foo-bar>c</foo-bar></p>', 'a b c'],
    ])
})

describe('what markdown would act on', () => {
    cases([
        ['is escaped', '<p>2 * 3 * 4 [a] a^b ~~c~~ \\ `d`</p>', '2 \\* 3 \\* 4 \\[a\\] a\\^b \\~~c\\~~ \\\\ \\`d\\`'],
        [
            'an underscore only where it could start or end italics',
            '<p>some_name</p><p>_some_name</p>',
            'some_name\n\n\\_some\\_name',
        ],
        [
            'a heading, a quote and a list at the start of a line',
            '<p># a</p><p>&gt; b</p><p>- c</p><p>1. d</p>',
            '\\# a\n\n\\> b\n\n\\- c\n\n1\\. d',
        ],
        ['but not inside one', '<p>a - b # c 1. d</p>', 'a - b # c 1. d'],
        [
            'a spoiler’s own mark, only where the author wrote it out',
            '<p>&gt;!a!&lt;</p><p>b &gt;!</p>',
            '\\>!a!<\n\nb \\>!',
        ],
        ['an entity someone wrote out stays one', '<p>&amp;amp; is and</p>', '\\&amp; is and'],
    ])
})

describe('links', () => {
    cases([
        ['with words', '<p><a href="https://a.example/b?c=d&amp;e">here</a></p>', '[here](https://a.example/b?c=d&e)'],
        [
            'bare, as the author wrote it',
            '<p><a href="https://a.example/b">https://a.example/b</a></p>',
            'https://a.example/b',
        ],
        [
            'a path of Reddit’s gets its host',
            '<p><a href="/r/pics/wiki/a">rules</a></p>',
            '[rules](https://www.reddit.com/r/pics/wiki/a)',
        ],
        [
            'a community or an account by its name alone',
            '<p><a href="/r/pics/">r/pics</a>, <a href="/user/ann/">u/ann</a></p>',
            'r/pics, u/ann',
        ],
        [
            'parentheses in the address',
            '<p><a href="https://a.example/b_(c)">d</a></p>',
            '[d](https://a.example/b_\\(c\\))',
        ],
        // Reddit makes some words in a comment links to its search. The author didn't.
        [
            'none that Reddit added itself',
            '<p>a <a href="/search/?q=cats&amp;cId=1&amp;iId=2">cats</a> b</p>',
            'a cats b',
        ],
    ])
})

describe('more than one paragraph', () => {
    cases([
        ['paragraphs', '<p>a</p><p>b</p>', 'a\n\nb'],
        ['a heading and a line', '<h1>a</h1><p>b</p><hr><h3>c</h3>', '# a\n\nb\n\n---\n\n### c'],
        [
            'a quote in a quote',
            '<blockquote><p>a</p><blockquote><p>b</p></blockquote></blockquote><p>c</p>',
            '> a\n>\n> > b\n\nc',
        ],
        [
            'code keeps its lines and spaces',
            '<pre><code>if a:\n    b &lt; c\n</code></pre>',
            '    if a:\n        b < c',
        ],
        ['a list', '<ul><li>a</li><li>b</li></ul>', '* a\n* b'],
        ['a numbered list from its own start', '<ol start="3"><li>a</li><li>b</li></ol>', '3. a\n4. b'],
        ['a list in a list', '<ul><li>a<ul><li>b</li></ul></li></ul>', '* a\n    * b'],
        ['a list of paragraphs', '<ul><li><p>a</p><p>b</p></li><li><p>c</p></li></ul>', '* a\n\n    b\n\n* c'],
        [
            'a table',
            '<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>c|d</td><td>e</td></tr></tbody></table>',
            '|a|b|\n|:-|:-|\n|c&#124;d|e|',
        ],
        [
            'a picture by its address, with its caption',
            '<figure><a href="https://i.example/a.png"><img src="https://p.example/a.png"></a><figcaption>b</figcaption></figure>',
            '[b](https://i.example/a.png)',
        ],
        ['the box around them says nothing', '<div class="md"><div><p>a</p></div></div>', 'a'],
        // On r/AskHistorians' pages, saved 2025-08 and 2026-12
        [
            'nor does Reddit’s line over a moderator’s pinned comment',
            '<shreddit-mod-comment><faceplate-tracker action="click"><div>Moderator Announcement <a href="#">Read More »</a></div>' +
                '</faceplate-tracker><span class="hidden"><div><p>a</p><p>b</p></div></span></shreddit-mod-comment>',
            'a\n\nb',
        ],
        ['empty lines around a paragraph', '<p> <br> <br>a<br> <br>b<br> </p>', 'a  \n  \nb'],
        ['nothing', '<div> </div>', ''],
    ])
    // Reddit takes 40,000 characters, and a page has up to 500 comments
    it.each([
        ['spaces in code', n => `<pre><code>a${' '.repeat(n)}b</code></pre>`],
        ['spaces in a line', n => `<p>a${' '.repeat(n)}b</p>`],
        ['tabs in a line', n => `<p>a${'\t'.repeat(n)}b</p>`],
        ['line breaks', n => `<p>a${'<br>'.repeat(n / 4)}b</p>`],
        ['lines in code', n => `<pre><code>a${'\n'.repeat(n)}b</code></pre>`],
    ])('takes no longer than its length for a long run of %s', (_what, make) => {
        const html = make(39000)
        const start = performance.now()
        expect(toMarkdown(html)).toMatch(/^\s*a[^]*b$/)
        expect(performance.now() - start).toBeLessThan(400)
    })
})
