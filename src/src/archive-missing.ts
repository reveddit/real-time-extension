// Phase 2 of the personal archive on a thread's page
// (PERSONAL-ARCHIVE-PLAN-2026-11.md §4): comments its person read that the
// thread no longer shows, where nothing on the page can still be hiding them.
// Their copies show at once, each in its place (recovered-inserter.ts),
// ancestors first, or in the note at the top of the thread when its place isn't
// on the page. Old reddit's "[removed]" gets its copy too, labeled removed at
// once: it is a moderator's removal, whether or not its author deleted it
// afterwards (the user, 12-02), so no check reads it. So does Reddit's own mark
// on a comment there (comment-dom.ts oldRedditMark), labeled removed by Reddit,
// once the background has weighed the edit it shows (archive-messages.ts
// pastEditRule). Any other copy is labeled removed or deleted until a check of
// the comment's own page (archive-check.ts) says which, on its own as the page
// settles, a few a visit, or when its person asks: a moderator's removal is
// marked so, and an author's deletion leaves a tombstone, its author and words
// gone, its replies still under it, drawn again on later visits while copies
// under it need it (archive-store.ts dropCopies). A comment a check finds live
// comes down with no line, and isn't shown or read again on its own until it's
// read live or a removal shows (K1): a kept reply of it goes where its copy
// would have. So does a reply of a copy kept only while watching its author
// (Step 4), which the person never read: where its comment is missing, it's
// held apart (heldApart), never asked for, drawn or counted, checked after
// the copies drawn, and drawn red once a check finds it removed, while
// nothing else a check finds of it is said (Review 32, finding 126). The note
// lists each copy, with a line that scrolls to it, and links to the removals
// page for the thread's community.
import browser from 'webextension-polyfill'
import {
    commentIdOf,
    commentSelector,
    findOldRedditCommentEl,
    isOldRedditRemoval,
    newRedditCommentEl,
    oldRedditCommentId,
    oldRedditMark,
    ownPart,
    threadCommentsSelector,
} from './comment-dom'
import { getFullIDsFromPath } from './common'
import { element, setRedditHTML, SPOILER_CLASS } from './dom-helpers'
import {
    authorOf,
    CopyState,
    dropKeptCopies,
    fillOldRedditTombstone,
    FROM_STYLES,
    fromLine,
    KEPT_COPY,
    keptCopyHost,
    keptTombstoneHost,
    noteShownCopy,
    removeKeptCopies,
    setCopyState,
} from './archive-fill'
import { RecoveredCommentInserter, placedCopy, placedIds, revealCopy } from './recovered-inserter'
import {
    ARCHIVE_KEPT,
    ARCHIVE_SHOW,
    ARCHIVE_CHECK,
    OPEN_REMOVALS,
    MAX_ASKED,
    MAX_CHECKED_AT_ONCE,
    LISTING_CHECKS_PER_HOUR,
    dueForCheck,
    communityLabel,
    heldApart,
    KeptRef,
    ShownCopy,
    CheckVerdict,
} from './archive-messages'

// How long the page must pause in its changes before what it leaves out is
// counted again. The first count goes at once: nothing counts as missing that
// the page could still be loading (missingCandidates).
export const STABLE_MS = 500
// What says more is still to load. New reddit: a comment's hidden replies, an
// "N more replies" count, the depth limit's link, and the rest of the top
// level or a tree still packed. Old reddit: "load more comments" and "continue
// this thread".
const MORE_REPLIES = 'faceplate-partial.more-comments-partial'
const MORE_REPLIES_COUNT = 'a[slot="more-comments-permalink"]'
// New reddit's depth limit has drawn "N more replies" as a comment's own link
const DEPTH_LINK = 'a[slot="children"]'
const TOP_LEVEL_LOADERS = '#top-level-more-comments-partial, template#deferred-comments'
const OLD_MORE_REPLIES = ':scope > .child .morechildren, :scope > .child .deepthread'
const OLD_TOP_LEVEL_MORE = '.commentarea > .sitetable > .morechildren'
// Anything anywhere in the thread still to load: a comment can't be found
// missing until nothing could be hiding it, even with no place known for it.
const ANY_MORE = `${MORE_REPLIES}, ${TOP_LEVEL_LOADERS}, shreddit-comment > ${DEPTH_LINK}`
const OLD_ANY_MORE = '.commentarea .morechildren, .commentarea .deepthread'
export const NOTE = 'rev-archive-note'
// Over the tab's asks a minute, or another check running: again after this
export const AGAIN_MS = 60 * 1000
// Most comments a page checks on its own in one visit, each its own page read,
// so a thread that lost many costs a few reads a visit: those no check has
// read yet first, then the highest on the page. The rest wait for later
// visits, or a person's own check. One known removed is never read again
// (dueForCheck).
export const CHECKED_PER_VISIT = 3

export const message = (request: object): Promise<any> => browser.runtime.sendMessage(request).catch(() => undefined)

// A comment known neither removed nor anything else yet: no check has read it,
// nor has a tombstone said
export const unsettled = (ref?: { checkedAt?: number; removedAt?: number }) => !ref?.checkedAt && !ref?.removedAt
// A comment a check found live, not known removed since: where the page leaves
// it out, it's neither shown nor counted, and its kept replies go where its
// copy would have (K1). A removal the page shows is shown whatever this says.
const liveGap = (ref?: KeptRef) => !!ref?.liveAt && !ref.removedAt && !ref.deleted
// What a copy says while no check reads it: removed, once found so, by the
// moderators or by Reddit itself; that Reddit's page didn't say, as the last
// check found, on later visits too (the user, 12-03) until a live read clears
// it; or that it isn't known yet
export const restingState = (
    ref?: { checkedAt?: number; removedAt?: number; byReddit?: true },
    copy?: ShownCopy,
): CopyState => {
    const removal = ref?.removedAt ? ref : copy?.removedAt ? copy : undefined
    if (removal) return removal.byReddit ? 'reddit' : 'removed'
    return ref?.checkedAt ? 'unknown' : 'unsettled'
}

// What the page shows, as the count of what it leaves out reads it
interface PageView {
    // A comment on the page, its tombstone, or a copy placed there
    has: (id: string) => boolean
    // Whether nothing more of a comment's replies is still to load
    showsAllReplies: (id: string) => boolean
    // Whether the whole top level has loaded
    topLevelLoaded: boolean
    // A single comment's thread, which shows only that comment's replies
    single: boolean
    // There, whether a comment, or a copy placed, is the focused one or inside it
    underFocus: (id: string) => boolean
    // On the page, but shown anyway: old reddit's "[removed]" and Reddit's own
    // mark, removals
    removals: string[]
    // Of those, the ones Reddit's mark is on, each with the edit it shows
    marks: Record<string, number>
    // Whether nothing anywhere in the thread is still to load
    wholeThread: boolean
}

// The kept comments the page leaves out, where nothing on it can still hide
// them: in place, each one with every missing kept ancestor between it and the
// nearest comment on the page or the post, ancestors first, and old reddit's
// "[removed]"; and those with no place known, once the page shows the whole
// thread. In a single comment's thread, only the focused comment's own missing
// replies count: a parent shown for context shows none of its other replies.
// A bare record of a comment its author deleted counts only in a chain, as an
// ancestor of a copy: never on its own. A comment a check found live is
// passed through: never shown, and a reply of it goes under the nearest
// ancestor past it, on the page or shown, or the post, as parents give it. So
// is a copy held apart (heldApart), which is named on its own (held) where it
// would be shown otherwise, for its check; old reddit's "[removed]" and
// Reddit's mark are removals, as for any copy.
export function missingCandidates(
    kept: KeptRef[],
    page: PageView,
): { inPlace: string[]; orphans: string[]; parents: Map<string, string>; held: string[] } {
    const byId = new Map(kept.map(ref => [ref.id, ref]))
    const inPlace: string[] = []
    const orphans: string[] = []
    const held: string[] = []
    const parents = new Map<string, string>()
    const taken = new Set<string>()
    const take = (into: string[], id: string) => {
        if (taken.has(id)) return
        taken.add(id)
        into.push(id)
    }
    const takeMember = (into: string[]) => (member: KeptRef) => take(heldApart(member) ? held : into, member.id)
    // A member's parent, past any comments found live, or held apart, that
    // the page leaves out
    const passes = (above: KeptRef) => liveGap(above) || heldApart(above)
    const placeOf = (member: KeptRef) => {
        let parent = member.parent
        const passed = new Set<string>()
        for (let above = byId.get(parent); above && passes(above) && !page.has(parent); above = byId.get(parent)) {
            if (passed.has(parent)) break
            passed.add(parent)
            parent = above.parent
        }
        if (passed.size) parents.set(member.id, parent)
        return parent
    }
    for (const ref of kept) {
        if (ref.deleted || page.has(ref.id) || liveGap(ref)) continue
        const chain = [ref]
        let anchor = ''
        for (let member = ref; ; ) {
            const parent = placeOf(member)
            if (parent.startsWith('t3_') || page.has(parent)) {
                anchor = parent
                break
            }
            const above = byId.get(parent)
            // Neither kept nor on the page, or no parent known: no place for it
            if (!above || chain.includes(above)) break
            chain.unshift(above)
            member = above
        }
        if (!anchor) {
            if (page.wholeThread) chain.forEach(takeMember(orphans))
            continue
        }
        const nothingHides = anchor.startsWith('t3_')
            ? page.topLevelLoaded && !page.single
            : page.showsAllReplies(anchor) && (!page.single || page.underFocus(anchor))
        if (nothingHides) chain.forEach(takeMember(inPlace))
    }
    for (const id of page.removals) if (byId.has(id) && !byId.get(id)!.deleted) take(inPlace, id)
    return { inPlace, orphans, parents, held }
}

const within = (focused: Element | null | undefined, el: Element | null | undefined) =>
    !!focused && !!el && focused.contains(el)

const newRedditView = (post: string, focus: string): PageView => {
    const ids = new Set<string>(placedIds())
    document.querySelectorAll(commentSelector()).forEach(el => ids.add(commentIdOf(el)))
    const tree = Array.from(document.querySelectorAll('shreddit-comment-tree')).some(
        el => el.getAttribute('post-id') === post,
    )
    return {
        has: id => ids.has(id),
        showsAllReplies: id => {
            if (placedCopy(id)) return true
            const el = newRedditCommentEl(id)
            return (
                !!el &&
                !ownPart(el, MORE_REPLIES) &&
                !ownPart(el, DEPTH_LINK) &&
                !/\d/.test(ownPart(el, MORE_REPLIES_COUNT)?.textContent || '')
            )
        },
        topLevelLoaded: tree && !document.querySelector(TOP_LEVEL_LOADERS),
        single: !!focus,
        underFocus: id => within(newRedditCommentEl(focus), newRedditCommentEl(id) || placedCopy(id)),
        // A moderator's tombstone and Reddit's mark are filled where the page
        // reads them (archive-page.ts)
        removals: [],
        marks: {},
        wholeThread: tree && !focus && !document.querySelector(ANY_MORE),
    }
}

const oldRedditView = (post: string, focus: string): PageView => {
    const ids = new Set<string>(placedIds())
    const removals: string[] = []
    const marks: Record<string, number> = {}
    document.querySelectorAll('.thing.comment').forEach(el => {
        const id = oldRedditCommentId(el)
        if (!id) return
        ids.add(id)
        const [ofPost] = getFullIDsFromPath(el.getAttribute('data-permalink') || '')
        // A "[removed]" filled in already shows the copy
        const filled = el.querySelector(`:scope > .entry .${KEPT_COPY}`)
        const mark = oldRedditMark(el)
        if ((isOldRedditRemoval(el) || mark !== undefined) && ofPost === post && !filled) {
            removals.push(id)
            if (mark !== undefined) marks[id] = mark
        }
    })
    return {
        has: id => ids.has(id),
        showsAllReplies: id => {
            if (placedCopy(id)) return true
            const el = findOldRedditCommentEl(id)
            return !!el && !el.querySelector(OLD_MORE_REPLIES)
        },
        topLevelLoaded: !document.querySelector(OLD_TOP_LEVEL_MORE),
        single: !!focus,
        underFocus: id => within(findOldRedditCommentEl(focus), findOldRedditCommentEl(id) || placedCopy(id)),
        removals,
        marks,
        wholeThread: !focus && !!document.querySelector('.commentarea') && !document.querySelector(OLD_ANY_MORE),
    }
}

export const NOTE_STYLES = `
:host { display: block; margin: 8px 0; }
.note {
    border-left: 3px solid #ff585b;
    background: rgba(255, 88, 91, 0.07);
    border-radius: 4px;
    padding: 6px 10px;
    font-size: 13px;
    line-height: 1.45;
}
.note p { margin: 0; }
${FROM_STYLES}
.status { font-size: 14px; font-weight: 700; }
.list { margin: 4px 0; padding-left: 18px; }
/* A bullet lines up with its item's first line, where a button sits by its
   own last line, so an entry that wraps would have its bullet beside its last
   line. Set at the top of that line, the button starts beside its bullet */
.jump {
    vertical-align: top;
    margin: 0;
    padding: 0;
    font: inherit;
    text-align: left;
    color: #0079d3;
    background: none;
    border: none;
    cursor: pointer;
}
.jump:hover { text-decoration: underline; }
.told { margin-top: 4px; }
.more a { color: #0079d3; text-decoration: none; }
.more a:hover { text-decoration: underline; }
`

// A note above a thread's comments on old reddit, this one and the archive's
// offer (archive-invite.ts): it starts where they do, 10px in, and ends where
// their words do, 60em of 14px past their arrows' 22px (the user, 12-27). The
// margins are the note's, as reddit's own div { margin: 0 } outranks :host, and
// as a flow-root it stops at the sidebar instead of running under it.
export const OLD_REDDIT_THREAD_NOTE = `
.note { display: flow-root; box-sizing: border-box; max-width: 862px; margin: 8px 0 8px 10px; }
`

export const comments = (n: number) => `${n} ${n === 1 ? 'comment' : 'comments'}`
export const posts = (n: number) => `${n} ${n === 1 ? 'post' : 'posts'}`
export const WHY_STOPPED: Record<string, string> = {
    busy: 'Reddit is being read for something else just now, so checks go on in a minute.',
    resting: 'Reddit asked the extension to slow down, so checks wait for your next visit.',
    failed: "Reddit didn't answer, so checks wait for your next visit.",
    // Only on communities' comment pages and new posts and people's profile
    // pages, whose checks share the hour (archive-background.ts
    // checkListedComments, checkListedPosts)
    hourly:
        `Communities' comment pages and new posts, and profile pages, share at most ${LISTING_CHECKS_PER_HOUR} ` +
        'checks an hour, so further checks wait for a later visit.',
    // The same while that hour's cap is halved, for a day after a check or a
    // watch read met a 429 (request-gates.ts extrasHalved)
    halved:
        "Reddit asked the extension to slow down, so communities' comment pages and new posts, and profile pages, " +
        `share at most ${LISTING_CHECKS_PER_HOUR / 2} checks an hour for now, and further checks wait for a later visit.`,
}
export const STATE_WORDS: Record<CopyState, string> = {
    removed: 'removed by moderators',
    reddit: 'removed by Reddit',
    unsettled: 'removed or deleted',
    unknown: 'removed or deleted',
    checking: 'checking…',
    // A post's, never in a comments' note
    held: 'removed',
}

// What Reddit's pages said, in a sentence or two: of the copies the note
// lists, counted from the states they show, so the note says what the copies
// do, on later visits too (the user, 12-03); the deletions and the comments
// still on Reddit that this visit's checks found, whose copies are gone; and
// why the checks stopped. Of posts too, named by noun.
export const summaryOf = (
    removed: number,
    reddit: number,
    deleted: number,
    live: number,
    unknown: number,
    why: string,
    noun = comments,
) =>
    [
        removed && `Reddit's ${removed === 1 ? 'page says' : 'pages say'} moderators removed ${noun(removed)}.`,
        reddit && `Reddit removed ${noun(reddit)} itself.`,
        deleted &&
            `${noun(deleted)} ${deleted === 1 ? 'was' : 'were'} deleted by ${deleted === 1 ? 'its author' : 'their authors'}, ` +
                `so ${deleted === 1 ? 'its copy is' : 'their copies are'} gone.`,
        live &&
            `${noun(live)} ${live === 1 ? 'is' : 'are'} still on Reddit, ` +
                `so ${live === 1 ? 'its copy is' : 'their copies are'} gone.`,
        unknown && `For ${noun(unknown)}, Reddit's page didn't say which.`,
        why,
    ]
        .filter(Boolean)
        .join(' ')

// A copy's first words, for its line in the note
export const firstWords = (html: string) => {
    const box = document.createElement('div')
    setRedditHTML(box, html)
    // Hidden, as the copy hides it until clicked
    box.querySelectorAll(`.${SPOILER_CLASS}`).forEach(spoiler => spoiler.replaceWith('[spoiler]'))
    const text = (box.textContent || '').replace(/\s+/g, ' ').trim()
    return text.length > 80 ? `${text.slice(0, 80)}…` : text
}

// A note's link to the removals page, at a community, or whole for a
// profile's note, whose copies are of many, opened by the background, as the
// page isn't web-accessible
export const removalsLink = (community?: string) => {
    const link = element(
        'a',
        '',
        `removed posts and comments you read${community ? ` in ${communityLabel(community)}` : ''}`,
    )
    link.setAttribute('href', '#')
    link.addEventListener('click', event => {
        event.preventDefault()
        message({ action: OPEN_REMOVALS, ...(community && { community }) })
    })
    return element('p', 'more', 'See the ', link)
}

// One copy the note shows: in the thread, or in the note when its place isn't
// on the page
interface Shown {
    copy: ShownCopy
    host: HTMLElement
    // What its line in the note scrolls to
    at: HTMLElement
    inNote: boolean
    state: CopyState
}

// The note and the copies it shows. One per page arrival (archive-page.ts).
export class MissingComments {
    private host?: HTMLElement
    private root?: ShadowRoot
    private inserter: RecoveredCommentInserter
    private kept: KeptRef[] = []
    private checks = false
    private shown = new Map<string, Shown>()
    private counting = false
    private countAgain = false
    private checking = false
    private counted = false
    // Another check was running: none before this time
    private checkAfter = 0
    // Each comment is checked on its own once a visit
    private checkedHere = new Set<string>()
    // Copies a person asked to check, not yet read: read next, before any due
    // on its own
    private asked = new Set<string>()
    // Tombstones of comments their authors deleted, where each one's copy was
    // placed or its bare record drawn, copies under them
    private tombstones = new Map<string, HTMLElement>()
    // What the running check reads
    private inCheck = new Set<string>()
    // Reddit resting or not answering, or the thread closed to the reading
    // account: nothing more is read on its own this visit
    private checksDone = false
    // What the note says that no copy does: why the last check stopped, and
    // how many comments this visit's checks found deleted by their authors or
    // still on Reddit
    private told = ''
    private deletedFound = 0
    private liveFound = 0
    // Where each copy goes whose parent a check found live, or is held apart
    // (missingCandidates)
    private parents = new Map<string, string>()
    // Copies held apart where their comments are missing, for checks alone,
    // as the last count found them (heldApart)
    private held: string[] = []
    private stopped = false
    private timer?: ReturnType<typeof setTimeout>
    private again?: ReturnType<typeof setTimeout>

    constructor(
        private isNewReddit: boolean,
        private post: string,
        // The comment a single comment's thread focuses on, or none
        private focus: string,
        // The thread's community, for the note's link to the removals page
        private subreddit: string,
    ) {
        this.inserter = new RecoveredCommentInserter(isNewReddit, post)
    }

    // At the page's arrival, at once; after that, once its changes pause
    soon() {
        if (this.stopped) return
        clearTimeout(this.timer)
        if (!this.counted) {
            this.counted = true
            this.count().catch(() => {})
            return
        }
        this.timer = setTimeout(() => this.count().catch(() => {}), STABLE_MS)
    }

    private async count() {
        if (this.stopped) return
        // One count at a time. A check may run meanwhile, so copies a tree
        // Reddit drew anew took show again at once.
        if (this.counting) {
            this.countAgain = true
            return
        }
        this.counting = true
        try {
            const answer = await message({ action: ARCHIVE_KEPT, post: this.post })
            if (this.stopped) return
            this.kept = answer?.ok && Array.isArray(answer.kept) ? answer.kept : []
            this.checks = !!answer?.checks
            const page = (this.isNewReddit ? newRedditView : oldRedditView)(this.post, this.focus)
            const { inPlace, orphans, parents, held } = missingCandidates(this.kept, page)
            this.parents = parents
            this.held = held
            await this.show(inPlace, orphans, page.removals, page.marks)
            if (this.stopped) return
            this.render()
            this.checkNext()
        } finally {
            this.counting = false
        }
        this.afterwards()
    }

    // A count asked for while another ran
    private afterwards() {
        if (!this.countAgain || this.stopped) return
        this.countAgain = false
        this.soon()
    }

    // The copies of comments the thread leaves out, each in its place, or in
    // the note when its place isn't on the page. One Reddit took with a tree it
    // drew anew, as when the sort changes, is shown again; one whose comment
    // Reddit drew after all comes down.
    private async show(inPlace: string[], orphans: string[], removals: string[], marks: Record<string, number>) {
        // A tombstone left for an author's deletion goes once Reddit draws the
        // comment after all, with its own; one Reddit took with a tree it drew
        // anew is drawn again while copies under it need it
        for (const [id, at] of this.tombstones) {
            if (this.isNewReddit ? newRedditCommentEl(id) : findOldRedditCommentEl(id)) {
                removeKeptCopies([id])
                this.tombstones.delete(id)
            } else if (!at.isConnected) this.tombstones.delete(id)
        }
        for (const [id, entry] of this.shown) {
            const filled = entry.at === entry.host && !entry.inNote
            if (!filled && (this.isNewReddit ? newRedditCommentEl(id) : findOldRedditCommentEl(id))) {
                removeKeptCopies([id])
                this.shown.delete(id)
                this.told = ''
                this.deletedFound = 0
                this.liveFound = 0
            } else if (!entry.inNote && !entry.at.isConnected) this.shown.delete(id)
        }
        const need = [...inPlace, ...orphans].filter(id => !this.shown.has(id) && !this.tombstones.has(id))
        const copies = new Map<string, ShownCopy>()
        // Old reddit's "[removed]" and Reddit's mark asked for as the removals
        // they are, as a moderator's tombstone is, Reddit's with the edit each
        // shows; the rest shown, not taken for removals
        const asks: [string[], boolean][] = [
            [need.filter(id => removals.includes(id)), false],
            [need.filter(id => !removals.includes(id)), true],
        ]
        for (const [asked, unsettled] of asks) {
            for (let i = 0; i < asked.length; i += MAX_ASKED) {
                const ids = asked.slice(i, i + MAX_ASKED)
                const marked = ids.filter(id => id in marks)
                const how = unsettled
                    ? { unsettled: true }
                    : marked.length
                      ? { reddit: Object.fromEntries(marked.map(id => [id, marks[id]])) }
                      : {}
                const answer = await message({ action: ARCHIVE_SHOW, post: this.post, ids, ...how })
                if (this.stopped) return
                for (const copy of answer?.copies || []) copies.set(copy.id, copy)
                // Past the tab's asks a minute: the rest in a minute
                if (answer?.later?.length) this.soonAgain()
            }
        }
        const refs = new Map(this.kept.map(ref => [ref.id, ref]))
        // Ancestors first, so each member's parent is placed before it
        for (const id of need) {
            const copy = copies.get(id)
            const ref = refs.get(id)
            // Dropped meanwhile, by a check here or in another tab
            if (!copy || !ref) continue
            // A bare record: its tombstone where it was, never in the note
            if (copy.deleted) {
                if (orphans.includes(id)) continue
                const at = this.place(copy, this.parentOf(ref), keptTombstoneHost(copy))
                if (at) this.tombstones.set(id, at)
                continue
            }
            // Known removed now, as by its tombstone just now: no check of
            // this visit reads it (dueForCheck). By Reddit itself, or not, as
            // the latest removal seen says.
            if (copy.removedAt) {
                ref.removedAt ??= copy.removedAt
                if (copy.byReddit) ref.byReddit = true
                else delete ref.byReddit
            }
            const state: CopyState = this.pending(id) ? 'checking' : restingState(ref)
            const host = keptCopyHost(copy, state, this.checks ? () => this.ask(id) : undefined)
            const inNote = orphans.includes(id)
            const at = inNote ? host : this.place(copy, this.parentOf(ref), host)
            if (!at) continue
            if (inNote) noteShownCopy(id, host)
            this.shown.set(id, { copy, host, at, inNote, state })
        }
    }

    // Where a copy goes: under its parent, or past one a check found live
    private parentOf(ref: KeptRef) {
        return this.parents.get(ref.id) ?? (ref.parent || '')
    }

    // Old reddit's "[removed]" and Reddit's mark are filled in place; a
    // comment the page leaves out goes under its parent. What its line in the
    // note scrolls to.
    private place(copy: ShownCopy, parent: string, host: HTMLElement): HTMLElement | undefined {
        const tombstone = !this.isNewReddit ? findOldRedditCommentEl(copy.id) : null
        if (tombstone) {
            const removal = isOldRedditRemoval(tombstone) || oldRedditMark(tombstone) !== undefined
            return removal && fillOldRedditTombstone(tombstone, copy, host) ? host : undefined
        }
        return this.inserter.add({ ...copy, post: this.post, parent }, host) ? placedCopy(copy.id) : undefined
    }

    // A person's own check of a copy: at once, or once the running check ends
    private ask(id: string) {
        if (this.stopped || !this.checks || this.pending(id)) return
        this.asked.add(id)
        this.setState(id, 'checking')
        this.render()
        // Asked for now, even while another check's minute is waited out
        this.checkNext(true)
    }

    // Asked about, or being read
    private pending(id: string) {
        return this.asked.has(id) || this.inCheck.has(id)
    }

    // The next check, once none runs and none is held off: copies a person
    // asked about first, then those due on their own (dueForCheck), up to
    // CHECKED_PER_VISIT a visit, each once: those no check has read yet
    // first, then the highest on the page, and after every copy drawn, those
    // held apart, which have no place
    private checkNext(byPerson = false) {
        if (!this.checks || this.checking || this.stopped || (!byPerson && Date.now() < this.checkAfter)) return
        for (const id of this.asked) if (!this.shown.has(id)) this.asked.delete(id)
        if (this.asked.size) {
            const ids = [...this.asked].slice(0, MAX_CHECKED_AT_ONCE)
            ids.forEach(id => this.asked.delete(id))
            this.check(ids, true).catch(() => {})
            return
        }
        const room = Math.min(MAX_CHECKED_AT_ONCE, CHECKED_PER_VISIT - this.checkedHere.size)
        if (this.checksDone || room <= 0) return
        const now = Date.now()
        const refs = new Map(this.kept.map(ref => [ref.id, ref]))
        // Where each copy stands: one in the note above the comments, then the
        // rest in the page's order. None off the page, as while Reddit draws
        // the tree anew.
        const order = new Map(Array.from(document.querySelectorAll(`.${KEPT_COPY}`), (host, i) => [host, i]))
        const spot = ({ inNote, host }: Shown) => (inNote ? (this.host?.isConnected ? -1 : undefined) : order.get(host))
        const due = [...this.shown]
            .filter(
                ([id, entry]) =>
                    !this.checkedHere.has(id) && spot(entry) !== undefined && dueForCheck(refs.get(id) || {}, now),
            )
            .sort(
                ([a, x], [b, y]) =>
                    Number(!unsettled(refs.get(a))) - Number(!unsettled(refs.get(b))) ||
                    (spot(x) ?? 0) - (spot(y) ?? 0),
            )
            .slice(0, room)
            .map(([id]) => id)
        const held = this.held
            .filter(id => {
                const ref = refs.get(id)
                return !this.checkedHere.has(id) && !!ref && heldApart(ref) && dueForCheck(ref, now)
            })
            .sort((a, b) => Number(!unsettled(refs.get(a))) - Number(!unsettled(refs.get(b))))
            .slice(0, room - due.length)
        if (due.length || held.length) this.check([...due, ...held], false).catch(() => {})
    }

    // A check of these comments' own pages: on its own, or one a person asked
    // for with a copy's button. A copy held apart is drawn once it reads
    // removed, by the count that follows, and nothing else it reads is said:
    // its deletion adds nothing to the note's, and a check of such copies
    // alone leaves the note's word as it was (Review 32, finding 126).
    private async check(ids: string[], asked: boolean) {
        if (this.stopped || this.checking || !this.checks) return
        const held = new Set(ids.filter(id => heldApart(this.kept.find(ref => ref.id === id))))
        this.checking = true
        for (const id of ids) {
            this.inCheck.add(id)
            this.checkedHere.add(id)
            this.setState(id, 'checking')
        }
        this.render()
        const answer = await message({ action: ARCHIVE_CHECK, post: this.post, ids, asked })
        this.checking = false
        this.inCheck.clear()
        if (this.stopped) return
        const verdicts: Record<string, CheckVerdict> = (answer?.ok && answer.verdicts) || {}
        const now = Date.now()
        const busy = answer?.error === 'busy' || answer?.stopped === 'busy'
        const deleted: string[] = []
        const live: string[] = []
        for (const id of ids) {
            const ref = this.kept.find(kept => kept.id === id)
            const verdict = verdicts[id]
            if (verdict === 'deleted') {
                deleted.push(id)
            } else if (verdict === 'live') {
                if (ref) {
                    ref.liveAt = now
                    delete ref.checkedAt
                    delete ref.removedAt
                }
                live.push(id)
            } else if (verdict) {
                if (ref) {
                    ref.checkedAt = now
                    // Found removed now, by the moderators or by Reddit itself
                    if (verdict === 'removed' || verdict === 'reddit') {
                        ref.removedAt = now
                        if (verdict === 'reddit') ref.byReddit = true
                        else delete ref.byReddit
                    }
                }
                this.setState(id, verdict)
            } else if (busy && asked) {
                // Another check running: what a person asked about is read in
                // a minute, before anything due on its own
                this.asked.add(id)
                this.setState(id, 'checking')
            } else {
                // Not read: as it was. Another check running, it's asked again
                // in a minute; Reddit resting or not answering, at the next visit.
                if (busy) this.checkedHere.delete(id)
                this.setState(id, restingState(ref, this.shown.get(id)?.copy))
            }
        }
        if (deleted.length) this.dropped(deleted)
        if (live.length) this.cameLive(live)
        if (answer?.error === 'off') this.checks = false
        // Reddit resting or not answering, or the thread closed to the reading
        // account: the rest wait for the next visit, or a person's own check
        if (!busy && (!answer?.ok || answer.stopped || answer.gated)) this.checksDone = true
        const shownOf = (found: string[]) => found.filter(id => !held.has(id)).length
        this.deletedFound += shownOf(deleted)
        this.liveFound += shownOf(live)
        if (shownOf(ids)) {
            this.told = answer?.ok
                ? (answer.stopped && WHY_STOPPED[answer.stopped]) || ''
                : answer?.error === 'off'
                  ? ''
                  : WHY_STOPPED[answer?.error] || WHY_STOPPED.failed
        }
        if (busy) {
            this.checkAfter = now + AGAIN_MS
            // From now, so the count it starts can check: a timer set earlier,
            // for copies still to show, would come before checkAfter
            clearTimeout(this.again)
            this.again = undefined
            this.soonAgain()
        }
        this.render()
        // One held apart, found removed, is drawn as the known removal it is now
        if ([...held].some(id => verdicts[id] === 'removed' || verdicts[id] === 'reddit')) this.soon()
        this.checkNext()
    }

    private soonAgain() {
        if (this.again || this.stopped) return
        this.again = setTimeout(() => {
            this.again = undefined
            // The minute is over, whatever the clock did meanwhile
            this.checkAfter = 0
            this.count().catch(() => {})
        }, AGAIN_MS)
    }

    private setState(id: string, state: CopyState) {
        const entry = this.shown.get(id)
        if (!entry) return
        entry.state = state
        setCopyState(entry.host, state)
    }

    // Copies dropped, as their authors deleted the comments, by a check here
    // or in another tab: one placed in the thread left as a tombstone, its
    // replies under it, any other taken down. Off the note's list either way,
    // and out of the comments kept until the next count reads which the store
    // keeps a bare record of.
    dropped(ids: string[]) {
        for (const id of ids) {
            const entry = this.shown.get(id)
            if (entry && !entry.inNote && entry.at !== entry.host) this.tombstones.set(id, entry.at)
            this.shown.delete(id)
        }
        dropKeptCopies(ids)
        this.kept = this.kept.filter(ref => !ids.includes(ref.id))
        this.held = this.held.filter(id => !ids.includes(id))
        if (!this.stopped) this.render()
    }

    // A comment shown missing that Reddit drew after all as a tombstone, which
    // the page fills with its copy at once (archive-page.ts): its placed copy
    // comes down first, as the next count would take it, so the comment never
    // shows twice
    drawn(id: string) {
        const entry = this.shown.get(id)
        if (!entry || (entry.at === entry.host && !entry.inNote)) return
        removeKeptCopies([id])
        this.shown.delete(id)
        this.told = ''
        this.deletedFound = 0
        this.liveFound = 0
        if (!this.stopped) this.render()
    }

    // Copies of comments a check found live: down with no line, their replies
    // left where they were (removeKeptCopies), and off the note's list. Not
    // shown again while the record says live (missingCandidates).
    private cameLive(ids: string[]) {
        for (const id of ids) this.shown.delete(id)
        removeKeptCopies(ids)
        if (!this.stopped) this.render()
    }

    // Copies forgotten on the removals page, in any tab: taken down as
    // clearing takes them, a placed one's replies left where it was, never
    // left as an author's tombstone, and out of the note and of the comments
    // kept
    forgotten(ids: string[]) {
        const gone = new Set(ids)
        for (const id of gone) {
            this.shown.delete(id)
            this.tombstones.delete(id)
            this.asked.delete(id)
        }
        removeKeptCopies(ids)
        this.kept = this.kept.filter(ref => !gone.has(ref.id))
        this.held = this.held.filter(id => !gone.has(id))
        if (!this.stopped) this.render()
    }

    // A copy's line in the note, which opens it where it was folded and
    // scrolls to it
    private jump({ copy, at, state }: Shown) {
        const line = element('button', 'jump', `${authorOf(copy)}, ${STATE_WORDS[state]}: “${firstWords(copy.html)}”`)
        line.addEventListener('click', () => {
            revealCopy(at)
            // Once an old reddit tombstone's copy follows it open (archive-fill.ts)
            queueMicrotask(() => at.scrollIntoView({ block: 'center', behavior: 'smooth' }))
        })
        return line
    }

    private render() {
        // One note a page: another, as Back or an update leaves, goes
        document.querySelectorAll(`.${NOTE}`).forEach(el => el !== this.host && el.remove())
        const entries = [...this.shown.values()]
        const count = (state: CopyState) => entries.filter(entry => entry.state === state).length
        const said = summaryOf(
            count('removed'),
            count('reddit'),
            this.deletedFound,
            this.liveFound,
            count('unknown'),
            this.told,
        )
        if (!entries.length && !said) {
            this.host?.remove()
            return
        }
        if (!this.root || !this.host?.isConnected) {
            const at = document.querySelector(threadCommentsSelector(this.isNewReddit))
            if (!at) return
            this.host ??= element('div', NOTE)
            this.root ??= this.host.attachShadow({ mode: 'closed' })
            at.before(this.host)
        }
        const style = document.createElement('style')
        style.textContent = NOTE_STYLES + (this.isNewReddit ? '' : OLD_REDDIT_THREAD_NOTE)
        const inThread = entries.filter(entry => !entry.inNote)
        const inNote = entries.filter(entry => entry.inNote)
        // Not "here" when one was read only on a community's comment page or
        // a person's profile page, and not read at all when one was kept only
        // while watching its author (Step 4's "Thread pages")
        const where = entries.some(entry => entry.copy.listingOnly || entry.copy.profileOnly) ? '' : ' here'
        const which = entries.some(entry => entry.copy.profileOnly === 'watch')
            ? 'kept in this browser'
            : `you read${where}`
        const lines = [
            fromLine(),
            entries.length &&
                element(
                    'p',
                    'status',
                    `${comments(entries.length)} ${which} ${entries.length === 1 ? "isn't" : "aren't"} shown on Reddit now`,
                ),
            inThread.length &&
                element(
                    'p',
                    '',
                    inThread.length === 1 ? 'Your copy is back in its place:' : 'Your copies are back in their places:',
                ),
            inThread.length && element('ul', 'list', ...inThread.map(entry => element('li', '', this.jump(entry)))),
            inNote.length &&
                element(
                    'p',
                    '',
                    inNote.length === 1
                        ? "One whose place isn't on the page:"
                        : `${inNote.length} whose places aren't on the page:`,
                ),
            ...inNote.map(entry => entry.host),
            said && element('p', 'told', said),
            this.subreddit && removalsLink(this.subreddit),
        ].filter(Boolean) as HTMLElement[]
        this.root.replaceChildren(style, element('div', 'note', ...lines))
    }

    // The page moved on: its copies go with the note, from what Back would put
    // back too, and the next arrival shows them again with a note of its own
    stop() {
        this.stopped = true
        clearTimeout(this.timer)
        clearTimeout(this.again)
        removeKeptCopies([...this.shown.keys(), ...this.tombstones.keys()])
        this.host?.remove()
    }
}
