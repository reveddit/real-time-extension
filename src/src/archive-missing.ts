// Phase 2 of the personal archive on a thread's page (PERSONAL-ARCHIVE-PLAN-2026-11.md
// §4): comments its person read that the thread no longer shows, where nothing
// on the page can still be hiding them, counted in a note at the top of the
// thread. Old reddit's "[removed]" tombstones count too. A click on the note's
// check asks the background (archive-check.ts) to read a few on their own
// pages; each one a moderator removed is put back in its place
// (recovered-inserter.ts), ancestors first, and the note says what each check
// found. Nothing is read without a click.
import browser from 'webextension-polyfill'
import {
    commentIdOf,
    commentSelector,
    findOldRedditCommentEl,
    isOldRedditRemoval,
    newRedditCommentEl,
    oldRedditCommentId,
    ownPart,
} from './comment-dom'
import { getFullIDsFromPath } from './common'
import { element } from './dom-helpers'
import { isFresh } from './logged-in-fetch'
import { fillOldRedditTombstone, KEPT_COPY } from './archive-fill'
import { RecoveredCommentInserter, placedCopy, placedIds } from './recovered-inserter'
import {
    ARCHIVE_KEPT,
    ARCHIVE_CHECK,
    MAX_ASKED,
    UNKNOWN_CHECK_MS,
    KeptRef,
    ShownCopy,
    CheckVerdict,
} from './archive-messages'

// How long the page must stay as it is before what it leaves out is counted
export const STABLE_MS = 3000
// What says more is still to load. New reddit: a comment's hidden replies, an
// "N more replies" count, and the rest of the top level or a tree still
// packed. Old reddit: "load more comments" and "continue this thread".
const MORE_REPLIES = 'faceplate-partial.more-comments-partial'
const MORE_REPLIES_COUNT = 'a[slot="more-comments-permalink"]'
const TOP_LEVEL_LOADERS = '#top-level-more-comments-partial, template#deferred-comments'
const OLD_MORE_REPLIES = ':scope > .child .morechildren, :scope > .child .deepthread'
const OLD_TOP_LEVEL_MORE = '.commentarea > .sitetable > .morechildren'
export const NOTE = 'rev-archive-note'

export const message = (request: object): Promise<any> => browser.runtime.sendMessage(request).catch(() => undefined)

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
    // On the page, but to be checked anyway: old reddit's "[removed]"
    toCheck: string[]
}

// The kept comments the page leaves out, where nothing on it can still hide
// them: each one, with every missing kept ancestor between it and the nearest
// comment on the page or the post, ancestors first. A chain any of whose
// members came back unknown in the last day is left out whole, since its
// members below that one couldn't be placed. In a single comment's thread,
// only the focused comment's own missing replies count: a parent shown for
// context shows none of its other replies.
export function missingCandidates(kept: KeptRef[], page: PageView, now: number): string[] {
    const byId = new Map(kept.map(ref => [ref.id, ref]))
    const checkedLately = (ref: KeptRef) => !!ref.checkedAt && isFresh(ref.checkedAt, UNKNOWN_CHECK_MS, now)
    const candidates: string[] = []
    const taken = new Set<string>()
    const take = (id: string) => {
        if (taken.has(id)) return
        taken.add(id)
        candidates.push(id)
    }
    for (const ref of kept) {
        if (page.has(ref.id)) continue
        const chain = [ref]
        let anchor = ''
        for (let member = ref; ; ) {
            const parent = member.parent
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
        if (!anchor || chain.some(checkedLately)) continue
        const nothingHides = anchor.startsWith('t3_')
            ? page.topLevelLoaded && !page.single
            : page.showsAllReplies(anchor) && (!page.single || page.underFocus(anchor))
        if (nothingHides) chain.forEach(member => take(member.id))
    }
    for (const id of page.toCheck) {
        const ref = byId.get(id)
        if (ref && !checkedLately(ref)) take(id)
    }
    return candidates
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
            return !!el && !ownPart(el, MORE_REPLIES) && !/\d/.test(ownPart(el, MORE_REPLIES_COUNT)?.textContent || '')
        },
        topLevelLoaded: tree && !document.querySelector(TOP_LEVEL_LOADERS),
        single: !!focus,
        underFocus: id => within(newRedditCommentEl(focus), newRedditCommentEl(id) || placedCopy(id)),
        toCheck: [],
    }
}

const oldRedditView = (post: string, focus: string): PageView => {
    const ids = new Set<string>(placedIds())
    const toCheck: string[] = []
    document.querySelectorAll('.thing.comment').forEach(el => {
        const id = oldRedditCommentId(el)
        if (!id) return
        ids.add(id)
        const [ofPost] = getFullIDsFromPath(el.getAttribute('data-permalink') || '')
        // A "[removed]" a check filled in already shows the copy
        const filled = el.querySelector(`:scope > .entry > .${KEPT_COPY}`)
        if (isOldRedditRemoval(el) && ofPost === post && !filled) toCheck.push(id)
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
        toCheck,
    }
}

const STYLES = `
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
button {
    margin-left: 6px;
    font: inherit;
    font-weight: 600;
    color: #0079d3;
    background: none;
    border: 1px solid currentColor;
    border-radius: 999px;
    padding: 0 10px;
    cursor: pointer;
}
button[disabled] { opacity: 0.5; cursor: default; }
`

const comments = (n: number) => `${n} ${n === 1 ? 'comment' : 'comments'}`
const WHY_STOPPED: Record<string, string> = {
    busy: 'Reddit is being read for something else just now. Try again in a minute.',
    resting: 'Reddit asked the extension to slow down. Try again later.',
    failed: "Reddit didn't answer. Try again later.",
}

// What a check found, in a sentence or two
const summaryOf = (verdicts: Record<string, CheckVerdict>, placed: number, stopped?: string) => {
    const count = (verdict: CheckVerdict) => Object.values(verdicts).filter(found => found === verdict).length
    const parts = [
        placed && `${comments(placed)} put back below: moderators removed ${placed === 1 ? 'it' : 'them'}.`,
        count('deleted') &&
            `${comments(count('deleted'))} deleted by ${count('deleted') === 1 ? 'its author' : 'their authors'}.`,
        count('unknown') && `For ${comments(count('unknown'))}, Reddit's page didn't say.`,
        stopped && WHY_STOPPED[stopped],
    ]
    return parts.filter(Boolean).join(' ')
}

// The note, and what its button does. One per page arrival (archive-page.ts).
export class MissingComments {
    private host?: HTMLElement
    private root?: ShadowRoot
    private inserter: RecoveredCommentInserter
    private kept: KeptRef[] = []
    private candidates: string[] = []
    private checking = false
    private told = ''
    private stopped = false
    private timer?: ReturnType<typeof setTimeout>

    constructor(
        private isNewReddit: boolean,
        private post: string,
        // The comment a single comment's thread focuses on, or none
        private focus: string,
    ) {
        this.inserter = new RecoveredCommentInserter(isNewReddit, post)
    }

    // The page has settled: count again once it stays so for a few seconds
    soon() {
        if (this.stopped) return
        clearTimeout(this.timer)
        this.timer = setTimeout(() => this.count(), STABLE_MS)
    }

    private async count() {
        if (this.stopped || this.checking) return
        const answer = await message({ action: ARCHIVE_KEPT, post: this.post })
        if (this.stopped) return
        this.kept = answer?.ok && answer.checks ? answer.kept : []
        const page = (this.isNewReddit ? newRedditView : oldRedditView)(this.post, this.focus)
        this.candidates = missingCandidates(this.kept, page, Date.now())
        this.render()
    }

    private async check() {
        // A note left behind on the page, as Back puts one back, asks nothing
        if (this.stopped || this.checking || !this.candidates.length) return
        this.checking = true
        this.render()
        const asked = this.candidates.slice(0, MAX_ASKED)
        const answer = await message({ action: ARCHIVE_CHECK, post: this.post, ids: asked })
        this.checking = false
        if (this.stopped) return
        // Checks turned off since the count: no note
        if (answer?.error === 'off') {
            this.candidates = []
            this.told = ''
            this.render()
            return
        }
        const parents = new Map(this.kept.map(ref => [ref.id, ref.parent]))
        const copies = new Map<string, ShownCopy>((answer?.copies || []).map((copy: ShownCopy) => [copy.id, copy]))
        let placed = 0
        // Ancestors first, so each member's parent is placed before it
        for (const id of asked) {
            const copy = copies.get(id)
            if (copy && this.place(copy, parents.get(id) || '')) placed++
        }
        this.told = answer?.ok
            ? summaryOf(answer.verdicts || {}, placed, answer.stopped)
            : WHY_STOPPED[answer?.error] || WHY_STOPPED.failed
        await this.count()
    }

    // Old reddit's "[removed]" is filled in place; a comment the page leaves
    // out goes under its parent
    private place(copy: ShownCopy, parent: string) {
        const tombstone = !this.isNewReddit ? findOldRedditCommentEl(copy.id) : null
        if (tombstone) return isOldRedditRemoval(tombstone) && fillOldRedditTombstone(tombstone, copy)
        return this.inserter.add({ ...copy, post: this.post, parent, verdict: 'removed' })
    }

    private render() {
        // One note a page: another, as Back or an update leaves, goes
        document.querySelectorAll(`.${NOTE}`).forEach(el => el !== this.host && el.remove())
        const offer = this.candidates.length
        if (!offer && !this.told) {
            this.host?.remove()
            return
        }
        if (!this.root || !this.host?.isConnected) {
            const at = this.isNewReddit
                ? document.querySelector('shreddit-comment-tree')
                : document.querySelector('.commentarea > .sitetable')
            if (!at) return
            this.host ??= element('div', NOTE)
            this.root ??= this.host.attachShadow({ mode: 'closed' })
            at.before(this.host)
        }
        const style = document.createElement('style')
        style.textContent = STYLES
        const button = element('button', '', this.checking ? 'checking…' : 'check')
        if (this.checking) button.setAttribute('disabled', '')
        button.addEventListener('click', () => this.check())
        const lines = [
            this.told && element('p', '', this.told),
            offer &&
                element(
                    'p',
                    '',
                    `${this.told ? `${comments(offer)} more` : comments(offer)} you read here ${
                        offer === 1 ? "isn't" : "aren't"
                    } shown now. Reveddit Real-Time can read each one's own page on Reddit, signed out.`,
                    button,
                ),
        ].filter(Boolean) as HTMLElement[]
        this.root.replaceChildren(style, element('div', 'note', ...lines))
    }

    stop() {
        this.stopped = true
        clearTimeout(this.timer)
        this.host?.remove()
    }
}
