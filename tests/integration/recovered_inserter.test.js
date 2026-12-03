// Phase 2's placing of kept copies (recovered-inserter.ts), on pages built like
// Reddit's: only a confirmed moderator's removal of this thread, under a parent
// on the page or placed before it, never in an orphan box, and in a closed
// shadow root with its replies' container outside it. Whether a placed reply
// is visible needs layout, so Phase 2's end-to-end row checks that.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { parseHTML, DOMParser } from 'linkedom'
import { POST, THREAD, comment, thread, oldComment, oldThread } from '../reddit-markup.js'
import { RecoveredCommentInserter } from '../../src/src/recovered-inserter'
import { PLACED } from '../../src/src/comment-dom'
import { KEPT_COPY } from '../../src/src/archive-fill'

let document
const open = (body, path = THREAD) => {
    let window
    ;({ window, document } = parseHTML(`<html><body><main>${body}</main></body></html>`, { location: { pathname: path } }))
    for (const [name, value] of Object.entries({ window, document, DOMParser })) vi.stubGlobal(name, value)
}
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

describe('placing a removed chain', () => {
    it('puts a two-member chain under the live parent, the reply under the first, each in a closed root', () => {
        open(thread([comment('t1_live')]))
        const inserter = new RecoveredCommentInserter(true, POST)
        expect(inserter.add(copy('t1_gone', 't1_live'))).toBe(true)
        expect(inserter.add(copy('t1_reply', 't1_gone'))).toBe(true)
        const first = placed('t1_gone')
        expect(first.closest('shreddit-comment').getAttribute('thingid')).toBe('t1_live')
        expect(first.parentElement.className).toBe('rev-rec-children')
        expect(first.parentElement.parentElement.id).toBe('comment-children')
        const reply = placed('t1_reply')
        // The reply's container is beside the copy's leaf, not inside its shadow host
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

    it('puts a top-level copy at the top of the thread', () => {
        open(thread([comment('t1_live')]))
        expect(new RecoveredCommentInserter(true, POST).add(copy('t1_gone', POST))).toBe(true)
        expect(document.querySelector('shreddit-comment-tree').firstElementChild).toBe(placed('t1_gone'))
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
