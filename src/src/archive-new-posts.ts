// Step 3 of SUBREDDIT-REMOVALS-PLAN-2026-12.md: noticing removals on a
// community's new posts, the page of its posts ordered by time, on new and
// old reddit. Its cards' posts are kept as on its other pages
// (archive-posts.ts PostsPage). As on a community's comment page
// (archive-listing.ts), a removal leaves nothing there: the post just isn't
// listed. So each arrival of cards is judged by time on its own: the cards
// the server sent, and on new reddit each batch Reddit's script adds as the
// person scrolls, never cards Back put back. A kept post of the community
// posted strictly inside an arrival's stretch, a while before it came and
// last seen before then, that the page doesn't list has left it
// (archive-store.ts postsGaps). Each one's copy goes back among the cards
// where its time puts it: red when known removed; grey "Removed" once
// Reddit's banner was seen on it alone; otherwise grey "Removed or deleted",
// checked by its own thread page (archive-check.ts), a few a
// load, which its batches share, within the hour's cap shared with
// communities' comment pages, or at a person's click. A copy kept only while
// watching its author (Step 4) is held apart, as on a comment page
// (archive-listing.ts), and shown only once known removed, red, as a check
// may find it. The note above the feed says what Reddit's pages said. Never
// on a moderator's view, where PostsPage stops. Each message is bound to the
// community whose new posts the tab shows (archive-background.ts).
import { attributeOf, isModeratorView, PLACED, utcMs } from './comment-dom'
import { getMarkupConfig } from './markup-config'
import { element } from './dom-helpers'
import {
    CopyState,
    fromLine,
    keptCopyHost,
    makeFoldable,
    noteShownCopy,
    removeKeptCopies,
    setCopyState,
} from './archive-fill'
import {
    AGAIN_MS,
    CHECKED_PER_VISIT,
    message,
    NOTE,
    NOTE_STYLES,
    posts,
    removalsLink,
    restingState,
    summaryOf,
    unsettled,
    WHY_STOPPED,
} from './archive-missing'
import { CHECKED_TYPES, judgeStretch, ListedThing, RES_PAGE_MARKER } from './archive-listing'
import {
    ARCHIVE_POSTS_CHECK,
    ARCHIVE_POSTS_GAPS,
    ARCHIVE_POSTS_SHOW,
    CheckVerdict,
    communityLabel,
    dueForCheck,
    heldApart,
    MAX_ASKED,
    MAX_CHECKED_AT_ONCE,
    PostsGap,
    ShownCopy,
} from './archive-messages'

const POST = /^t3_[a-z0-9]{1,20}$/

// What the judge reads of a card: its id, when it was posted and its
// community, or nothing where any of those doesn't read
const listedPostOf = (isNewReddit: boolean, el: Element): ListedThing | undefined => {
    const id = isNewReddit
        ? attributeOf(el, getMarkupConfig().postIdAttributes)
        : el.getAttribute('data-fullname') || ''
    const created = isNewReddit
        ? utcMs(el.getAttribute('created-timestamp'))
        : Number(el.getAttribute('data-timestamp')) || 0
    const subreddit = (isNewReddit ? el.getAttribute('subreddit-name') : el.getAttribute('data-subreddit')) || ''
    return POST.test(id) && created > 0 && subreddit ? { id, created, subreddit } : undefined
}
// A card's place among the feed's: new reddit's <article> around it, old
// reddit's .thing itself
const slotOf = (isNewReddit: boolean, el: Element): Element => (isNewReddit && el.parentElement) || el

// Old reddit's list the server sent: the .thing.links of #siteTable, up to
// where RES's never-ending pages add one of their own
export const serverList = (): Element[] => {
    const found: Element[] = []
    for (const child of Array.from(document.getElementById('siteTable')?.children || [])) {
        if (child.classList.contains(RES_PAGE_MARKER)) break
        if (child.matches('.thing.link')) found.push(child)
    }
    return found
}

// What a copy says while no check reads it, as a comment's copy says
// (archive-missing.ts restingState), but held, a plain "Removed", once
// Reddit's banner was seen on it alone, on its thread page or by a check
export const restingPostState = (gap?: PostsGap, copy?: ShownCopy): CopyState => {
    const state = restingState(gap, copy)
    return state !== 'removed' && state !== 'reddit' && gap?.held ? 'held' : state
}
// Whether the page shows this post anywhere now, in any card of its own
const onPage = (isNewReddit: boolean, id: string) =>
    isNewReddit
        ? Array.from(document.querySelectorAll('shreddit-post')).some(
              el => attributeOf(el, getMarkupConfig().postIdAttributes) === id,
          )
        : Array.from(document.querySelectorAll('.thing.link')).some(el => el.getAttribute('data-fullname') === id)

// A copy the page shows where its post isn't listed now
interface Shown {
    copy: ShownCopy
    host: HTMLElement
    at: HTMLElement
    state: CopyState
}

// One community's new posts, for one page arrival (a load, or new reddit's
// move to New within the document)
export class NewPosts {
    stopped = false
    // What the background named not listed now, by id: each one's record, and
    // the places of its arrival's cards, for its copy's place among them
    private gaps = new Map<string, PostsGap>()
    private slotsOf = new Map<string, Element[]>()
    private shown = new Map<string, Shown>()
    // When each card judged, and each copy placed, was posted
    private placedAt = new WeakMap<Element, number>()
    // What the note goes above: the feed of its first arrival, which every
    // later one must be in, as another feed is another page's
    private feed?: Element
    // Whether its copies are checked on their own: old reddit's cards give
    // their community's type, and a private one's aren't (CHECKED_TYPES, as on
    // its comment page); new reddit's give none (Phase 0, save 27), so a
    // private community's gate is met by a check and noted for a day there
    // (archive-check.ts), as on its thread pages
    private checkable = true
    private checks = false
    private checking = false
    private checkAfter = 0
    private checkedHere = new Set<string>()
    private asked = new Set<string>()
    private inCheck = new Set<string>()
    private checksDone = false
    private told = ''
    private deletedFound = 0
    private liveFound = 0
    private host?: HTMLElement
    private root?: ShadowRoot
    private again?: ReturnType<typeof setTimeout>
    private waiting: string[] = []

    constructor(
        private isNewReddit: boolean,
        // As the address names it
        private community: string,
    ) {}

    // One arrival of cards, in the page's order, newest first: judged on its
    // own, renderedAt standing in for when Reddit rendered it, and the copies
    // of the posts its stretch leaves out shown in place. Old reddit's
    // promoted posts carry old times and are no part of it.
    async arrival(cards: Element[], renderedAt: number | undefined, search: string) {
        if (this.stopped || !cards.length || isModeratorView()) return
        const first = slotOf(this.isNewReddit, cards[0])
        const feed = (this.isNewReddit && first.closest('shreddit-feed')) || first.parentElement
        if (!feed || (this.feed && feed !== this.feed)) return
        this.feed = feed
        const listed = cards.filter(el => this.isNewReddit || el.getAttribute('data-promoted') !== 'true')
        const things = listed.map(el => listedPostOf(this.isNewReddit, el))
        const judged = judgeStretch(things, this.community, search, renderedAt, POST)
        if (!judged) return
        const slots = listed.map(el => slotOf(this.isNewReddit, el))
        slots.forEach((slot, i) => this.placedAt.set(slot, things[i]!.created))
        if (!this.isNewReddit) {
            this.checkable = CHECKED_TYPES.includes(listed[0].getAttribute('data-subreddit-type') || '')
        }
        const answer = await message({
            action: ARCHIVE_POSTS_GAPS,
            community: this.community,
            listed: judged.listed,
            renderedAt: judged.renderedAt,
        })
        if (this.stopped || isModeratorView() || !answer?.ok || !Array.isArray(answer.gaps)) return
        this.checks = !!answer.checks
        const fresh: string[] = []
        for (const gap of answer.gaps as PostsGap[]) {
            if (this.gaps.has(gap.id) || onPage(this.isNewReddit, gap.id)) continue
            this.gaps.set(gap.id, gap)
            this.slotsOf.set(gap.id, slots)
            fresh.push(gap.id)
        }
        await this.show(fresh.filter(id => !heldApart(this.gaps.get(id))))
        if (this.stopped) return
        this.render()
        this.checkNext()
    }

    // The copies of the posts it no longer lists, each in its place: a known
    // removal red, the rest grey until a check says which. Past the tab's asks
    // a minute, the rest in a minute.
    private async show(ids: string[]) {
        const later: string[] = []
        for (let i = 0; i < ids.length && !this.stopped; i += MAX_ASKED) {
            const answer = await message({
                action: ARCHIVE_POSTS_SHOW,
                community: this.community,
                ids: ids.slice(i, i + MAX_ASKED),
                unsettled: true,
            })
            if (this.stopped) return
            for (const copy of (answer?.copies || []) as ShownCopy[]) this.place(copy)
            later.push(...((answer?.later as string[]) || []))
        }
        if (later.length) {
            this.waiting.push(...later)
            this.soonAgain()
        }
    }

    // Before the first card of its arrival posted before it, after the copies
    // placed there already that were posted later; on new reddit, before that
    // card's <article>, after Reddit's line between it and the newer card
    private place(copy: ShownCopy) {
        const id = copy.id
        const gap = this.gaps.get(id)
        const slots = this.slotsOf.get(id)
        if (!gap || !slots || copy.deleted || this.shown.has(id) || onPage(this.isNewReddit, id)) return
        // Known removed now: no check of this visit reads it
        if (copy.removedAt) {
            gap.removedAt ??= copy.removedAt
            if (copy.byReddit) gap.byReddit = true
            else delete gap.byReddit
        }
        const created = copy.created || gap.created
        const older = slots.find(slot => slot.isConnected && (this.placedAt.get(slot) ?? Infinity) < created)
        if (!older) return
        const state: CopyState = this.pending(id) ? 'checking' : restingPostState(gap)
        const host = keptCopyHost(copy, state, this.checks ? () => this.ask(id) : undefined)
        // Ids stay out of the page (held low 14): the copy's place is kept here
        const at = element('div', PLACED, host)
        this.placedAt.set(at, created)
        let before: Element = older
        for (
            let prev = older.previousElementSibling;
            prev?.classList.contains(PLACED) && (this.placedAt.get(prev) ?? Infinity) < created;
            prev = prev.previousElementSibling
        ) {
            before = prev
        }
        before.before(at)
        // Its text folds as a comment page's copies do; a post with none has none to fold
        if (copy.html) makeFoldable(host, false, () => {})
        noteShownCopy(id, at)
        this.shown.set(id, { copy, host, at, state })
    }

    // A person's own check of a copy: at once, or once the running check ends
    private ask(id: string) {
        if (this.stopped || !this.checks || this.pending(id)) return
        this.asked.add(id)
        this.setState(id, 'checking')
        this.render()
        this.checkNext(true)
    }

    private pending(id: string) {
        return this.asked.has(id) || this.inCheck.has(id)
    }

    // The next check, once none runs and none is held off: what a person asked
    // about first, then copies due on their own (dueForCheck), up to
    // CHECKED_PER_VISIT for the page and all its batches, never-checked first,
    // then highest on the page, the newest, and after every copy drawn, those
    // held apart whose arrival is still on the page, in the same order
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
        if (this.checksDone || room <= 0 || !this.checkable) return
        const now = Date.now()
        const due = [...this.shown]
            .filter(
                ([id, entry]) =>
                    !this.checkedHere.has(id) && entry.at.isConnected && dueForCheck(this.gaps.get(id) || {}, now),
            )
            .map(([id]) => this.gaps.get(id)!)
            .sort((a, b) => Number(!unsettled(a)) - Number(!unsettled(b)) || b.created - a.created)
            .slice(0, room)
            .map(gap => gap.id)
        const held = [...this.gaps.values()]
            .filter(
                gap =>
                    heldApart(gap) &&
                    !this.checkedHere.has(gap.id) &&
                    !!this.slotsOf.get(gap.id)?.some(slot => slot.isConnected) &&
                    dueForCheck(gap, now),
            )
            .sort((a, b) => Number(!unsettled(a)) - Number(!unsettled(b)) || b.created - a.created)
            .slice(0, room - due.length)
            .map(gap => gap.id)
        if (due.length || held.length) this.check([...due, ...held], false).catch(() => {})
    }

    // A check of these posts' own thread pages, as the comment page's
    // (archive-listing.ts CommentPage.check): a copy held apart is drawn,
    // red, once it reads removed, and nothing else it reads is said, Reddit's
    // banner alone included
    private async check(ids: string[], asked: boolean) {
        if (this.stopped || this.checking || !this.checks) return
        const held = new Set(ids.filter(id => heldApart(this.gaps.get(id))))
        this.checking = true
        for (const id of ids) {
            this.inCheck.add(id)
            this.checkedHere.add(id)
            this.setState(id, 'checking')
        }
        this.render()
        const answer = await message({ action: ARCHIVE_POSTS_CHECK, community: this.community, ids, asked })
        this.checking = false
        this.inCheck.clear()
        if (this.stopped) return
        const verdicts: Record<string, CheckVerdict> = (answer?.ok && answer.verdicts) || {}
        const now = Date.now()
        const busy = answer?.error === 'busy' || answer?.stopped === 'busy'
        const deleted: string[] = []
        const live: string[] = []
        for (const id of ids) {
            const gap = this.gaps.get(id)
            const verdict = verdicts[id]
            if (verdict === 'deleted') deleted.push(id)
            else if (verdict === 'live') live.push(id)
            else if (verdict) {
                if (gap) {
                    gap.checkedAt = now
                    if (verdict === 'removed' || verdict === 'reddit') {
                        gap.removedAt = now
                        if (verdict === 'reddit') gap.byReddit = true
                        else delete gap.byReddit
                    } else if (verdict === 'held') gap.held = true
                }
                this.setState(id, verdict === 'held' || verdict === 'unknown' ? restingPostState(gap) : verdict)
            } else if (busy && asked) {
                this.asked.add(id)
                this.setState(id, 'checking')
            } else {
                if (busy) this.checkedHere.delete(id)
                this.setState(id, restingPostState(gap, this.shown.get(id)?.copy))
            }
        }
        // Its author's deletion, or the post still on Reddit: the copy comes down
        this.takeDown([...deleted, ...live])
        // Held apart, found removed: its copy, as the check marked it
        for (const copy of (answer?.ok && Array.isArray(answer.copies) ? answer.copies : []) as ShownCopy[]) {
            if (held.has(copy.id) && copy.removedAt) this.place(copy)
        }
        if (answer?.error === 'off') this.checks = false
        // Reddit resting or not answering, a post closed to the reading
        // account, or the hour's checks spent: nothing more on its own this load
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
            clearTimeout(this.again)
            this.again = undefined
            this.soonAgain()
        }
        this.render()
        this.checkNext()
    }

    // In a minute: copies past the tab's asks shown, or a check another held off
    private soonAgain() {
        if (this.again || this.stopped) return
        this.again = setTimeout(async () => {
            this.again = undefined
            this.checkAfter = 0
            const waiting = this.waiting
            this.waiting = []
            if (waiting.length) await this.show(waiting)
            if (this.stopped) return
            this.render()
            this.checkNext()
        }, AGAIN_MS)
    }

    private setState(id: string, state: CopyState) {
        const entry = this.shown.get(id)
        if (!entry) return
        entry.state = state
        setCopyState(entry.host, state)
    }

    private forget(ids: string[]) {
        for (const id of ids) {
            this.shown.delete(id)
            this.gaps.delete(id)
            this.slotsOf.delete(id)
            this.asked.delete(id)
        }
        if (!this.stopped) this.render()
    }
    private takeDown(ids: string[]) {
        if (!ids.length) return
        removeKeptCopies(ids)
        this.forget(ids)
    }
    // Copies dropped as their authors deleted the posts, in this tab or
    // another, which come down as such (archive-fill.ts dropKeptCopies), and
    // copies forgotten on the removals page, which come down as clearing
    // takes them
    dropped(ids: string[]) {
        this.forget(ids)
    }
    forgotten(ids: string[]) {
        this.takeDown(ids)
    }

    private render() {
        if (this.stopped) return
        document.querySelectorAll(`.${NOTE}`).forEach(el => el !== this.host && el.remove())
        const entries = [...this.shown.values()]
        const count = (state: CopyState) => entries.filter(entry => entry.state === state).length
        const [removed, reddit, held, unknown] = [count('removed'), count('reddit'), count('held'), count('unknown')]
        const waiting = entries.length - removed - reddit - held - unknown
        const browsing =
            !waiting || !this.checks || !this.checkable
                ? ''
                : waiting === entries.length
                  ? waiting === 1
                      ? "It's checked as you browse."
                      : "They're checked a few at a time as you browse."
                  : waiting === 1
                    ? 'The other one is checked as you browse.'
                    : `The other ${waiting} are checked a few at a time as you browse.`
        const said = [
            entries.length &&
                (entries.length === 1 ? 'Your copy is back in its place.' : 'Your copies are back in their places.'),
            summaryOf(removed, reddit, 0, 0, 0, '', posts),
            held &&
                `${posts(held)} ${held === 1 ? 'is' : 'are'} removed: ` +
                    (held === 1 ? "Reddit's notice doesn't say by whom." : "Reddit's notices don't say by whom."),
            browsing,
            summaryOf(0, 0, this.deletedFound, this.liveFound, unknown, this.told, posts),
        ]
            .filter(Boolean)
            .join(' ')
        if (!entries.length && !said) {
            this.host?.remove()
            return
        }
        if (!this.root || !this.host?.isConnected) {
            if (!this.feed?.isConnected) return
            this.host ??= element('div', NOTE)
            this.root ??= this.host.attachShadow({ mode: 'closed' })
            this.feed.before(this.host)
        }
        const style = document.createElement('style')
        style.textContent = NOTE_STYLES
        const lines = [
            fromLine(),
            entries.length &&
                element(
                    'p',
                    'status',
                    // Not read at all where one was kept only while watching its author
                    entries.some(entry => entry.copy.profileOnly === 'watch')
                        ? `${posts(entries.length)} kept in this browser ${entries.length === 1 ? "isn't" : "aren't"} ` +
                              `listed in this stretch of ${communityLabel(this.community)} now`
                        : `${posts(entries.length)} you read in this stretch of ${communityLabel(this.community)} ` +
                              `${entries.length === 1 ? "isn't" : "aren't"} listed now`,
                ),
            said && element('p', 'told', said),
            said && removalsLink(this.community),
        ].filter(Boolean) as HTMLElement[]
        this.root.replaceChildren(style, element('div', 'note', ...lines))
    }

    // Left, turned off or cleared: its copies and note come down, the note
    // emptied first, so the nodes Back puts back hold neither
    stop() {
        if (this.stopped) return
        this.stopped = true
        clearTimeout(this.again)
        removeKeptCopies([...this.shown.keys()])
        this.root?.replaceChildren()
        this.host?.remove()
    }
}
