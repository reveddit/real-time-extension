// Phase 2's placing of kept copies (recovered-inserter.ts), on pages built like
// Reddit's: only a confirmed moderator's removal of this thread, under a parent
// on the page or placed before it, never in an orphan box, and in a closed
// shadow root with its replies' container outside it. Whether a placed reply
// is visible needs layout, so Phase 2's end-to-end row checks that.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { parseHTML, DOMParser } from 'linkedom'
import { POST, THREAD, comment, thread, oldComment, oldThread, oldMore } from '../reddit-markup.js'
import { RecoveredCommentInserter } from '../../src/src/recovered-inserter'
import { PLACED } from '../../src/src/comment-dom'
import { KEPT_COPY, keptCopyHost } from '../../src/src/archive-fill'

let document
const open = (body, path = THREAD, search = '') => {
    let window
    ;({ window, document } = parseHTML(`<html><body><main>${body}</main></body></html>`, {
        location: { pathname: path, search },
    }))
    for (const [name, value] of Object.entries({ window, document, DOMParser })) vi.stubGlobal(name, value)
}
// The comments and copies of a list, in the page's order: the thread's own by default
const idOf = el =>
    el.getAttribute('data-rev-id') ||
    el.getAttribute('thingid') ||
    el.getAttribute('data-fullname') ||
    `t1_${el.getAttribute('data-permalink').split('/').at(-2)}`
const order = (list = document.querySelector('shreddit-comment-tree, .commentarea > .sitetable')) =>
    Array.from(list.children)
        .filter(el => el.matches(`shreddit-comment, .thing, .${PLACED}`))
        .map(idOf)
const copy = (id, parent) => ({
    id,
    parent,
    post: POST,
    author: 'someone',
    html: `<p>Words of ${id}</p>`,
    readAt: Date.UTC(2026, 10, 23),
})
const placed = id => document.querySelector(`.${PLACED}[data-rev-id="${id}"]`)
describe('folding a placed copy', () => {
    // A copy's button sits in its closed root: each root is kept as it's made
    let roots, proto, realAttach
    beforeEach(() => {
        roots = new Map()
        proto = parseHTML('<html></html>').window.HTMLElement.prototype
        realAttach = proto.attachShadow
        proto.attachShadow = function (init) {
            const root = realAttach.call(this, init)
            roots.set(this, root)
            return root
        }
    })
    afterEach(() => {
        proto.attachShadow = realAttach
    })

    it('hides the copies under it, one placed while it is folded too, until it opens', () => {
        open(thread([comment('t1_live')]))
        const inserter = new RecoveredCommentInserter(true, POST)
        expect(inserter.add(copy('t1_gone', 't1_live'))).toBe(true)
        const fold = roots.get(placed('t1_gone').querySelector(`:scope > .${KEPT_COPY}`)).querySelector('.fold')
        fold.click()
        expect(inserter.add(copy('t1_reply', 't1_gone'))).toBe(true)
        const replies = placed('t1_reply').parentElement
        expect(replies.style.display).toBe('none')
        fold.click()
        expect(replies.style.display).toBe('')
    })
})

describe("a copy's time", () => {
    it.each([
        ["links a comment's to its own page on its thread", 't1_gone', THREAD, ['A', '/r/pics/comments/abc123/comment/gone/']],
        ["links nowhere off its thread where its community isn't known", 't1_gone', '/r/pics/new/', ['SPAN', null]],
        ["links a post's nowhere, as the page is its own", POST, THREAD, ['SPAN', null]],
    ])('%s', (_, id, path, link) => {
        open('', path)
        const attached = vi.spyOn(window.HTMLElement.prototype, 'attachShadow')
        keptCopyHost({ ...copy(id, POST), created: Date.UTC(2026, 10, 22) })
        const when = attached.mock.results[0].value.querySelector('.when')
        expect([when.tagName, when.getAttribute('href')]).toEqual(link)
    })
})

describe('placing a removed chain', () => {
    it('puts a two-member chain under the live parent, the reply under the first, each in a closed root', () => {
        open(thread([comment('t1_live')]))
        const inserter = new RecoveredCommentInserter(true, POST)
        expect(inserter.add(copy('t1_gone', 't1_live'))).toBe(true)
        expect(inserter.add(copy('t1_reply', 't1_gone'))).toBe(true)
        const first = placed('t1_gone')
        expect(first.closest('shreddit-comment').getAttribute('thingid')).toBe('t1_live')
        // Among the parent's replies, as one of them
        expect(first.parentElement.id).toBe('comment-children')
        const reply = placed('t1_reply')
        // The reply's container is beside the copy's leaf, not inside its shadow host
        expect(reply.parentElement.className).toBe('rev-rec-children')
        expect(reply.parentElement.parentElement).toBe(first)
        expect(first.querySelector(`:scope > .${KEPT_COPY}`).children).toHaveLength(0)
        expect(first.querySelector(`.${KEPT_COPY}`).shadowRoot).toBeNull()
        expect(inserter.placedCount).toBe(2)
    })

    it("waits for a parent that isn't on the page: no orphan box", () => {
        open(thread([comment('t1_live')]))
        const inserter = new RecoveredCommentInserter(true, POST)
        expect(inserter.add(copy('t1_reply', 't1_gone'))).toBe(false)
        expect(document.querySelectorAll(`.${PLACED}`)).toHaveLength(0)
        expect(inserter.add(copy('t1_gone', 't1_live'))).toBe(true)
        expect(inserter.add(copy('t1_reply', 't1_gone'))).toBe(true)
    })

    it('puts a top-level copy among the thread’s comments, after them when nothing kept tells its place', () => {
        open(thread([comment('t1_live')]))
        expect(new RecoveredCommentInserter(true, POST).add(copy('t1_gone', POST))).toBe(true)
        expect(order()).toEqual(['t1_live', 't1_gone'])
    })

    it('starts a list of replies of its own under a comment Reddit drew none for, after its words and buttons', () => {
        open(thread([comment('t1_live', { replyList: false })]))
        expect(new RecoveredCommentInserter(true, POST).add(copy('t1_gone', 't1_live'))).toBe(true)
        const list = placed('t1_gone').parentElement
        expect(list.className).toBe('rev-rec-children')
        expect(list.previousElementSibling.querySelector('[slot="actionRow"]')).toBeTruthy()
        // Lined up as Reddit's replies are, its line by the parent's avatar
        expect([list.style.getPropertyValue('--rev-reply'), list.style.getPropertyValue('--rev-line')]).toEqual(['0px', '16px'])
    })

    it.each([
        ["another thread's comment", { ...copy('t1_gone', 't1_live'), post: 't3_other' }],
        ['a comment the page shows', copy('t1_live', POST)],
    ])('places nothing for %s', (_, unplaced) => {
        open(thread([comment('t1_live')]))
        expect(new RecoveredCommentInserter(true, POST).add(unplaced)).toBe(false)
        expect(document.querySelectorAll(`.${PLACED}`)).toHaveLength(0)
    })

    it('places nothing once the page shows another thread, and moves nothing of the page', () => {
        open(thread([comment('t1_live'), comment('t1_tomb', { kind: 'removed' })]), '/r/pics/comments/other/x/')
        expect(new RecoveredCommentInserter(true, POST).add(copy('t1_gone', 't1_live'))).toBe(false)
        open(thread([comment('t1_live'), comment('t1_tomb', { kind: 'removed' })]))
        const before = Array.from(document.querySelectorAll('shreddit-comment'))
        const inserter = new RecoveredCommentInserter(true, POST)
        expect(inserter.add(copy('t1_tomb', 't1_live'))).toBe(false)
        expect(Array.from(document.querySelectorAll('shreddit-comment'))).toEqual(before)
    })

    it("goes under an old reddit comment's replies", () => {
        open(oldThread([oldComment('t1_live')]))
        expect(new RecoveredCommentInserter(false, POST).add(copy('t1_gone', 't1_live'))).toBe(true)
        expect(placed('t1_gone').parentElement.parentElement.className).toBe('child')
        // A tombstone counts as on the page, by its permalink
        open(oldThread([oldComment('t1_tomb', { kind: 'removed' })]))
        expect(new RecoveredCommentInserter(false, POST).add(copy('t1_tomb', POST))).toBe(false)
    })
})

describe('where a copy goes among the comments beside it', () => {
    const scored = (id, parent, score) => ({ ...copy(id, parent), score })
    const timed = (id, parent, hour) => ({ ...copy(id, parent), created: Date.UTC(2026, 10, 27, hour) })
    const at = hour => `2026-11-27T${String(hour).padStart(2, '0')}:00:00.000000+0000`
    const oldAt = hour => `2026-11-27T${String(hour).padStart(2, '0')}:00:00+00:00`

    it('goes below a stickied comment and, on best, before the first comment scored lower', () => {
        open(
            thread(
                [
                    comment('t1_sticky', { stickied: true, score: 1, scoreHidden: 'drawn' }),
                    comment('t1_high', { score: 50 }),
                    comment('t1_even', { score: 8 }),
                    comment('t1_low', { score: 5 }),
                ],
                { sort: 'CONFIDENCE' },
            ),
        )
        expect(new RecoveredCommentInserter(true, POST).add(scored('t1_gone', POST, 8))).toBe(true)
        // Of equal scores, Reddit's stays ahead
        expect(order()).toEqual(['t1_sticky', 't1_high', 't1_even', 't1_gone', 't1_low'])
    })

    it('never goes above a stickied comment, whatever its score', () => {
        open(thread([comment('t1_sticky', { stickied: true, score: 1, scoreHidden: 'drawn' }), comment('t1_a', { score: 5 })]))
        expect(new RecoveredCommentInserter(true, POST).add(scored('t1_gone', POST, 900))).toBe(true)
        expect(order()).toEqual(['t1_sticky', 't1_gone', 't1_a'])
    })

    it('passes over a score its community hides, and a tombstone’s, which isn’t its comment’s', () => {
        open(
            thread([
                comment('t1_hidden', { score: 1, scoreHidden: 'template' }),
                comment('t1_tomb', { kind: 'removed', score: 1 }),
                comment('t1_b', { score: 3 }),
            ]),
        )
        expect(new RecoveredCommentInserter(true, POST).add(scored('t1_gone', POST, 8))).toBe(true)
        expect(order()).toEqual(['t1_hidden', 't1_tomb', 't1_gone', 't1_b'])
    })

    it('goes newest first on new, as the page says it shows', () => {
        open(thread([10, 8, 6].map(hour => comment(`t1_h${hour}`, { created: at(hour) })), { sort: 'NEW' }))
        expect(new RecoveredCommentInserter(true, POST).add(timed('t1_gone', POST, 7))).toBe(true)
        expect(order()).toEqual(['t1_h10', 't1_h8', 't1_gone', 't1_h6'])
    })

    it('goes oldest first on old, as the address asks, over the sort the page names', () => {
        open(
            oldThread([6, 8, 10].map(hour => oldComment(`t1_h${hour}`, { created: oldAt(hour) })), { sort: 'best' }),
            THREAD,
            '?sort=old',
        )
        expect(new RecoveredCommentInserter(false, POST).add(timed('t1_gone', POST, 7))).toBe(true)
        expect(order()).toEqual(['t1_h6', 't1_gone', 't1_h8', 't1_h10'])
    })

    it('reads old reddit’s sort from its menu, its stickied comment from its class, and stays ahead of its link to more', () => {
        open(
            oldThread(
                [
                    oldComment('t1_sticky', { stickied: true, scoreHidden: true }),
                    oldComment('t1_a', { score: 20 }),
                    oldComment('t1_b', { score: 3 }),
                    oldMore('t1_more'),
                ],
                { sort: 'top' },
            ),
        )
        const inserter = new RecoveredCommentInserter(false, POST)
        expect(inserter.add(scored('t1_low', POST, 2))).toBe(true)
        expect(inserter.add(scored('t1_mid', POST, 10))).toBe(true)
        expect(order()).toEqual(['t1_sticky', 't1_a', 't1_mid', 't1_b', 't1_low', 't1_more'])
    })

    it('goes after the comments beside it on a sort that goes by what isn’t kept, ahead of the link to more', () => {
        open(oldThread([oldComment('t1_a', { score: 20 }), oldComment('t1_b', { score: 3 }), oldMore('t1_more')], { sort: 'controversial' }))
        expect(new RecoveredCommentInserter(false, POST).add(scored('t1_gone', POST, 100))).toBe(true)
        expect(order()).toEqual(['t1_a', 't1_b', 't1_gone', 't1_more'])
    })

    it('goes among copies placed before by what was kept of each, and among a parent’s replies the same way', () => {
        open(
            thread([
                comment('t1_a', {
                    score: 50,
                    replies: comment('t1_r9', { parent: 't1_a', score: 9 }) + comment('t1_r2', { parent: 't1_a', score: 2 }),
                }),
            ]),
        )
        const inserter = new RecoveredCommentInserter(true, POST)
        expect(inserter.add(scored('t1_x', POST, 3))).toBe(true)
        expect(inserter.add(scored('t1_y', POST, 10))).toBe(true)
        expect(order()).toEqual(['t1_a', 't1_y', 't1_x'])
        expect(inserter.add(scored('t1_reply', 't1_a', 5))).toBe(true)
        expect(order(document.querySelector('#comment-children'))).toEqual(['t1_r9', 't1_reply', 't1_r2'])
    })
})

describe('lining a copy up with Reddit’s comments', () => {
    const lengths = el =>
        ['lead', 'text', 'avatar', 'reply', 'line', 'inset'].map(name => el.style.getPropertyValue(`--rev-${name}`))

    it('sets the lengths it lines up by, Reddit’s own of 12-03 where no comment of the page is drawn', () => {
        // linkedom draws nothing; the end-to-end tests measure a drawn page
        open(thread([comment('t1_live')]))
        const inserter = new RecoveredCommentInserter(true, POST)
        expect(inserter.add(copy('t1_top', POST))).toBe(true)
        expect(inserter.add(copy('t1_reply', 't1_live'))).toBe(true)
        expect(lengths(placed('t1_top'))).toEqual(['0px', '40px', '32px', '0px', '16px', '8px'])
        // A reply starts past its parent's column of avatars
        expect(lengths(placed('t1_reply'))[0]).toBe('32px')
        open(oldThread([oldComment('t1_live')]))
        expect(new RecoveredCommentInserter(false, POST).add(copy('t1_old', POST))).toBe(true)
        expect(lengths(placed('t1_old'))).toEqual(['0px', '0px', '0px', '16px', '-1px', '0px'])
    })
})
