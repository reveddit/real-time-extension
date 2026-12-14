// The removals page's thread view (PLAN-0.0.6.2-2026-12.md, 3a): a thread as
// the person read it, laid out from the copies kept under its post alone, so
// it still shows when Reddit's markup changes, its reads are refused, or the
// thread or its community is gone. Each comment goes under its parent, as
// kept; replies to one comment oldest first, as the copies kept know each
// one's time but not Reddit's ranking, whose scores they kept at different
// times. Drawn as rows, each with its depth, so a long chain of replies makes
// no deep nesting of elements, and a big thread can be drawn a part at a time.
import { compareIds, ThreadCopy } from './archive-messages'

// A row: a copy; a bare record of a comment its author deleted, drawn as a
// tombstone with its replies under it, as copies placed on Reddit's pages
// draw it (archive-fill.ts bury); or a comment no copy is shown of, whose
// replies are kept, with its id. That last is common: the reader's own
// comments are never kept, nor Reddit's tombstones, nor a comment deleted
// before it was read (archive-page.ts), copies are forgotten and age out, and
// one kept only while watching its author isn't shown until removed.
export type ThreadRow =
    | { kind: 'copy'; id: string; depth: number; copy: ThreadCopy }
    | { kind: 'tombstone'; id: string; depth: number; copy: ThreadCopy }
    | { kind: 'missing'; id: string; depth: number }

// The tree: the post's own replies, each with the replies kept under it. And
// apart below it, oldest first, the copies whose place in the thread isn't
// known, each with its replies too: one read where no page showed what it
// replied to (a community's comment page, a profile page, the top of a single
// comment's thread), and the replies to a comment no copy is shown of, under
// one row for it, whose own place isn't known either. Neither is drawn as the
// post's own reply, which it may not be. A tombstone, or a comment with no
// copy, shows only above a copy, as on Reddit's pages, never on its own.
export interface ThreadLayout {
    tree: ThreadRow[]
    apart: ThreadRow[]
}

// How far in a row of each depth is drawn: a full step for each of the first
// ten, as Reddit's pages show ten before "Continue this thread", then a small
// one for each after, so a reply kept from a thread's continued pages still
// steps in from what it answers however deep, never lining up with it or with
// a reply further down as if beside them. Past what a narrow page has room for,
// a row runs off its right edge rather than lose its place.
export const STEP_PX = 16
export const DEEP_STEP_PX = 4
export const FULL_STEPS = 10
export const indentOf = (depth: number) =>
    Math.min(depth, FULL_STEPS) * STEP_PX + Math.max(depth - FULL_STEPS, 0) * DEEP_STEP_PX

// Oldest first, a copy with no time last, and by id within the same time
const LAST = Number.MAX_SAFE_INTEGER
const timeOf = (copy: ThreadCopy) => copy.created ?? LAST
const oldestFirst = (a: ThreadCopy, b: ThreadCopy) => timeOf(a) - timeOf(b) || compareIds(a.id, b.id)
// Where rows start: a copy, or a comment with no copy, at its oldest reply's time
type Start = { id: string; time: number; copy?: ThreadCopy }
const startOf = (copy: ThreadCopy): Start => ({ id: copy.id, time: timeOf(copy), copy })
const byTime = (a: Start, b: Start) => a.time - b.time || compareIds(a.id, b.id)

// Each start's rows, depth first, without recursion, so no chain of replies
// is too long. Each copy is met once: it has one parent, and a walk round a
// loop of parents stops at the first copy it meets again.
const rowsFrom = (starts: Start[], children: Map<string, ThreadCopy[]>, met: Set<string>): ThreadRow[] => {
    const order: { id: string; depth: number; copy?: ThreadCopy; up: number }[] = []
    const stack = starts.map(({ id, copy }) => ({ id, depth: 0, copy, up: -1 })).reverse()
    while (stack.length) {
        const node = stack.pop()!
        if (met.has(node.id)) continue
        met.add(node.id)
        const at = order.push(node) - 1
        const under = children.get(node.id) || []
        for (let i = under.length - 1; i >= 0; i--)
            stack.push({ id: under[i].id, depth: node.depth + 1, copy: under[i], up: at })
    }
    // Whether a row has a copy to show at or under it, each before the row
    // it's under: a tombstone, or a comment with no copy, with none goes
    const shows = order.map(({ copy }) => !!copy && !copy.deleted)
    for (let i = order.length - 1; i >= 0; i--) if (shows[i] && order[i].up >= 0) shows[order[i].up] = true
    return order
        .filter((_, i) => shows[i])
        .map(
            ({ id, depth, copy }): ThreadRow =>
                !copy ? { kind: 'missing', id, depth } : { kind: copy.deleted ? 'tombstone' : 'copy', id, depth, copy },
        )
}

export const threadLayout = (post: string, copies: ThreadCopy[]): ThreadLayout => {
    const byId = new Map(copies.map(copy => [copy.id, copy]))
    const children = new Map<string, ThreadCopy[]>()
    const top: Start[] = []
    const apart: Start[] = []
    for (const copy of copies) {
        if (copy.parent === post) top.push(startOf(copy))
        else if (!copy.parent) apart.push(startOf(copy))
        else {
            const siblings = children.get(copy.parent)
            if (siblings) siblings.push(copy)
            else children.set(copy.parent, [copy])
        }
    }
    for (const [parent, siblings] of children) {
        siblings.sort(oldestFirst)
        if (!byId.has(parent)) apart.push({ id: parent, time: timeOf(siblings[0]) })
    }
    const met = new Set<string>()
    const tree = rowsFrom(top.sort(byTime), children, met)
    const away = rowsFrom(apart.sort(byTime), children, met)
    // A loop of parents, which no start leads to, starts from its oldest
    const looped = copies.filter(copy => !met.has(copy.id)).sort(oldestFirst)
    return { tree, apart: [...away, ...rowsFrom(looped.map(startOf), children, met)] }
}
