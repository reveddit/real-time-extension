// Step 4 of SUBREDDIT-REMOVALS-PLAN-2026-12.md: noticing removals on a
// person's profile page, its comments tab or its posts tab in order of time
// (archive-messages.ts judgedProfileTab), on new and old reddit. Its cards are
// kept as the page keeps them (archive-profile.ts ProfilePage). A removal
// leaves nothing there: to anyone but its author, the item just isn't listed.
// So each arrival of cards is judged by time on its own, as a community's new
// posts are (archive-new-posts.ts), by the person instead of a community: a
// kept comment or post of theirs, of the tab's kind, posted strictly inside
// the arrival's stretch, a while before it came and last read before then,
// that the page doesn't list has left it (archive-store.ts profileGaps). A
// tab's first page starts from the person's newest, so its stretch runs up to
// when it came, and one card is enough (finding 82): old reddit's server list
// with no after= or before=, by its render line; new reddit's cards a feed
// holds when it first arrives, by when the content script found them. Each
// batch new reddit's script adds as the person scrolls is judged on its own,
// strictly between its newest and oldest cards; the seams between lists, and
// what Back puts back, never are. Each copy goes back among the cards where
// its time puts it: red when known removed, otherwise grey, checked by its own
// page (archive-check.ts), 3 for a load or a new feed and all its batches
// (held low 181), within the hour's cap shared with communities' pages, or at
// a person's click. A copy kept only while watching the person is held apart,
// as on a community's comment page (archive-listing.ts), and shown only once
// known removed, red, as a check may find it. The note above the list says
// what Reddit's pages said. Never on a moderator's view. Each message is
// bound to the tab the page shows (archive-background.ts).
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
    comments,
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
import { restingPostState } from './archive-new-posts'
import {
    ARCHIVE_PROFILE_CHECK,
    ARCHIVE_PROFILE_GAPS,
    ARCHIVE_PROFILE_SHOW,
    CheckVerdict,
    compareIds,
    dueForCheck,
    heldApart,
    inListOrder,
    ListedComment,
    MAX_ASKED,
    MAX_CHECKED_AT_ONCE,
    MAX_LISTED,
    ProfileGap,
    ProfileKind,
    ShownCopy,
} from './archive-messages'

const ID = /^t1_[a-z0-9]{1,20}$/
const POST = /^t3_[a-z0-9]{1,20}$/

// What the judge reads of a card: its id, when it was posted and its author
export interface ProfileItem extends ListedComment {
    author: string
}
// New reddit's comment card names its author on the element its overflow menu
// is (save 76), never on itself
export const profileCommentAuthor = (el: Element) => {
    const config = getMarkupConfig()
    const named = config.profileAuthorAttributes.map(name => `[${name.toLowerCase()}]`).join(', ')
    const holder = named ? el.querySelector(named) : null
    return holder ? attributeOf(holder, config.profileAuthorAttributes) : ''
}
// A card as the judge reads it, or nothing where any of its parts doesn't read
const itemOf = (isNewReddit: boolean, kind: ProfileKind, el: Element): ProfileItem | undefined => {
    const config = getMarkupConfig()
    let id: string
    let created: number
    let author: string
    if (!isNewReddit) {
        id = el.getAttribute('data-fullname') || ''
        created =
            kind === 'posts'
                ? Number(el.getAttribute('data-timestamp')) || 0
                : utcMs(el.querySelector(':scope > .entry .tagline time')?.getAttribute('datetime'))
        author = el.getAttribute('data-author') || ''
    } else if (kind === 'posts') {
        id = attributeOf(el, config.postIdAttributes)
        created = utcMs(el.getAttribute('created-timestamp'))
        author = el.getAttribute('author') || ''
    } else {
        id = attributeOf(el, config.profileCommentIdAttributes)
        created = utcMs(el.querySelector('faceplate-timeago')?.getAttribute('ts'))
        author = profileCommentAuthor(el)
    }
    return (kind === 'comments' ? ID : POST).test(id) && created > 0 && author ? { id, created, author } : undefined
}

export interface ProfileJudged {
    listed: ListedComment[]
    renderedAt: number
    // The person's newest: a tab's first page
    first: boolean
}
// Whether an arrival can be judged, and its stretch if so: every card read,
// each the person's, at most MAX_LISTED, newest first by time and by id
// (inListOrder), the time it came known, and every card on the right side of
// an after= or before= in the address, so a page served from elsewhere is left
// alone. A tab's first page (arrivedFirst, with neither in the address) needs
// one card, any other list two. A list Reddit sorts some other way, as a
// pinned post put first, fails the order and is only kept from.
export const judgeProfile = (
    things: (ProfileItem | undefined)[],
    owner: string,
    search: string,
    renderedAt: number | undefined,
    kind: ProfileKind,
    arrivedFirst: boolean,
): ProfileJudged | undefined => {
    if (!things.length || things.length > MAX_LISTED || things.some(thing => !thing)) return undefined
    const listed = things as ProfileItem[]
    const pattern = kind === 'comments' ? ID : POST
    const wanted = owner.toLowerCase()
    if (listed.some(({ id, author }) => !pattern.test(id) || author.toLowerCase() !== wanted)) return undefined
    if (listed.some((thing, i) => i > 0 && !inListOrder(listed[i - 1], thing))) return undefined
    if (!renderedAt) return undefined
    const params = new URLSearchParams(search)
    const after = params.get('after')
    const before = params.get('before')
    for (const [bound, older] of [
        [after, true],
        [before, false],
    ] as const) {
        if (bound === null) continue
        if (!pattern.test(bound)) return undefined
        if (listed.some(({ id }) => (older ? compareIds(id, bound) >= 0 : compareIds(id, bound) <= 0))) return undefined
    }
    const first = arrivedFirst && after === null && before === null
    if (!first && listed.length < 2) return undefined
    return { listed: listed.map(({ id, created }) => ({ id, created })), renderedAt, first }
}

// A card's place among the list's: new reddit's <article> around it, old
// reddit's .thing itself
const slotOf = (isNewReddit: boolean, el: Element): Element => (isNewReddit && el.closest('article')) || el
// Whether the page shows this item anywhere now, in any card of its kind
const onPage = (isNewReddit: boolean, kind: ProfileKind, id: string) => {
    if (!isNewReddit) {
        const cards = kind === 'comments' ? '.thing.comment' : '.thing.link'
        return Array.from(document.querySelectorAll(cards)).some(el => el.getAttribute('data-fullname') === id)
    }
    const config = getMarkupConfig()
    const tags = kind === 'comments' ? config.profileCommentTags.join(', ') : 'shreddit-post'
    const names = kind === 'comments' ? config.profileCommentIdAttributes : config.postIdAttributes
    return !!tags && Array.from(document.querySelectorAll(tags)).some(el => attributeOf(el, names) === id)
}

// A copy the page shows where its item isn't listed now
interface Shown {
    copy: ShownCopy
    host: HTMLElement
    at: HTMLElement
    state: CopyState
}

// One list of a person's tab: new reddit's feed for its life in the document,
// from its first page or, for a feed Back put back, its first batch; old
// reddit's server list
export class ProfileJudge {
    stopped = false
    // What the background named not listed now, by id: each one's record, and
    // the places of its arrival's cards, for its copy's place among them
    private gaps = new Map<string, ProfileGap>()
    private slotsOf = new Map<string, Element[]>()
    private shown = new Map<string, Shown>()
    // Copies of comments buried as their authors deleted them (archive-fill.ts
    // dropKeptCopies): off the note, taken down with it
    private buried = new Set<string>()
    // When each card judged, and each copy placed, was posted
    private placedAt = new WeakMap<Element, number>()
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
        // As the address names them
        private owner: string,
        private kind: ProfileKind,
        // What the note goes above, and every arrival is in: new reddit's
        // <shreddit-feed>, old reddit's #siteTable
        readonly feed: Element,
    ) {}

    // One arrival of cards, in the page's order, newest first: judged on its
    // own, renderedAt standing in for when Reddit rendered it, and the copies
    // of the items its stretch leaves out shown in place
    async arrival(cards: Element[], renderedAt: number | undefined, search: string, first: boolean) {
        if (this.stopped || !cards.length || isModeratorView()) return
        if (!cards.every(card => this.feed.contains(card))) return
        const listed = cards.filter(el => this.isNewReddit || el.getAttribute('data-promoted') !== 'true')
        const things = listed.map(el => itemOf(this.isNewReddit, this.kind, el))
        const judged = judgeProfile(things, this.owner, search, renderedAt, this.kind, first)
        if (!judged) return
        const slots = listed.map(el => slotOf(this.isNewReddit, el))
        slots.forEach((slot, i) => this.placedAt.set(slot, things[i]!.created))
        const answer = await message({ action: ARCHIVE_PROFILE_GAPS, owner: this.owner, kind: this.kind, ...judged })
        if (this.stopped || isModeratorView() || !answer?.ok || !Array.isArray(answer.gaps)) return
        this.checks = !!answer.checks
        const fresh: string[] = []
        for (const gap of answer.gaps as ProfileGap[]) {
            if (this.gaps.has(gap.id) || onPage(this.isNewReddit, this.kind, gap.id)) continue
            this.gaps.set(gap.id, gap)
            this.slotsOf.set(gap.id, slots)
            fresh.push(gap.id)
        }
        await this.show(fresh.filter(id => !heldApart(this.gaps.get(id))))
        if (this.stopped) return
        this.render()
        this.checkNext()
    }

    // The copies of the items it no longer lists, each in its place: a known
    // removal red, the rest grey until a check says which. Past the tab's asks
    // a minute, the rest in a minute.
    private async show(ids: string[]) {
        const later: string[] = []
        for (let i = 0; i < ids.length && !this.stopped; i += MAX_ASKED) {
            const answer = await message({
                action: ARCHIVE_PROFILE_SHOW,
                owner: this.owner,
                kind: this.kind,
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

    private resting(id: string): CopyState {
        const gap = this.gaps.get(id)
        const copy = this.shown.get(id)?.copy
        return this.kind === 'posts' ? restingPostState(gap, copy) : restingState(gap, copy)
    }

    // Before the first card of its arrival posted before it, after the copies
    // placed there already that were posted later; on new reddit, before that
    // card's <article>
    private place(copy: ShownCopy) {
        const id = copy.id
        const gap = this.gaps.get(id)
        const slots = this.slotsOf.get(id)
        if (!gap || !slots || copy.deleted || this.shown.has(id) || onPage(this.isNewReddit, this.kind, id)) return
        // Known removed now: no check of this visit reads it
        if (copy.removedAt) {
            gap.removedAt ??= copy.removedAt
            if (copy.byReddit) gap.byReddit = true
            else delete gap.byReddit
        }
        const created = copy.created || gap.created
        const older = slots.find(slot => slot.isConnected && (this.placedAt.get(slot) ?? Infinity) < created)
        if (!older) return
        const state: CopyState = this.pending(id)
            ? 'checking'
            : this.kind === 'posts'
              ? restingPostState(gap)
              : restingState(gap)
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
        // Its words fold as a comment page's copies do; a post with none has none to fold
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
    // CHECKED_PER_VISIT for the list and all its batches, never-checked first,
    // then the newest, and after every copy drawn, those held apart whose
    // arrival is still on the page, in the same order. A community closed to
    // the reading account is met by a check and noted for a day
    // (archive-check.ts), as on new reddit's new posts, whose cards don't give
    // their community's type either.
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

    // A check of these items' own pages, as a community's pages check theirs:
    // a copy held apart is drawn, red, once it reads removed, and nothing else
    // it reads is said, Reddit's banner alone included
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
        const answer = await message({
            action: ARCHIVE_PROFILE_CHECK,
            owner: this.owner,
            kind: this.kind,
            ids,
            asked,
        })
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
                this.setState(id, verdict === 'held' || verdict === 'unknown' ? this.resting(id) : verdict)
            } else if (busy && asked) {
                this.asked.add(id)
                this.setState(id, 'checking')
            } else {
                if (busy) this.checkedHere.delete(id)
                this.setState(id, this.resting(id))
            }
        }
        // Its author's deletion: a comment's copy becomes a tombstone where it
        // was, as the background's word to every tab does (dropped), and a
        // post's comes down. Still on Reddit: the copy comes down.
        if (this.kind === 'comments') this.dropped(deleted)
        else this.takeDown(deleted)
        this.takeDown(live)
        // Held apart, found removed: its copy, as the check marked it
        for (const copy of (answer?.ok && Array.isArray(answer.copies) ? answer.copies : []) as ShownCopy[]) {
            if (held.has(copy.id) && copy.removedAt) this.place(copy)
        }
        if (answer?.error === 'off') this.checks = false
        // Reddit resting or not answering, a community closed to the reading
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
    // Copies dropped as their authors deleted the items, in this tab or
    // another: a comment's is left a tombstone in its place and a post's comes
    // down (archive-fill.ts dropKeptCopies), off the note either way
    dropped(ids: string[]) {
        if (this.kind === 'comments') for (const id of ids) if (this.shown.has(id)) this.buried.add(id)
        this.forget(ids)
    }
    // Copies forgotten on the removals page: down as clearing takes them
    forgotten(ids: string[]) {
        ids.forEach(id => this.buried.delete(id))
        this.takeDown(ids)
    }

    private render() {
        if (this.stopped) return
        document.querySelectorAll(`.${NOTE}`).forEach(el => el !== this.host && el.remove())
        const noun = this.kind === 'comments' ? comments : posts
        const entries = [...this.shown.values()]
        const count = (state: CopyState) => entries.filter(entry => entry.state === state).length
        const [removed, reddit, held, unknown] = [count('removed'), count('reddit'), count('held'), count('unknown')]
        const waiting = entries.length - removed - reddit - held - unknown
        const browsing =
            !waiting || !this.checks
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
            summaryOf(removed, reddit, 0, 0, 0, '', noun),
            held &&
                `${noun(held)} ${held === 1 ? 'is' : 'are'} removed: ` +
                    (held === 1 ? "Reddit's notice doesn't say by whom." : "Reddit's notices don't say by whom."),
            browsing,
            summaryOf(0, 0, this.deletedFound, this.liveFound, unknown, this.told, noun),
        ]
            .filter(Boolean)
            .join(' ')
        if (!entries.length && !said) {
            this.host?.remove()
            return
        }
        if (!this.root || !this.host?.isConnected) {
            if (!this.feed.isConnected) return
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
                    // Not read at all where one was kept only while watching the person
                    entries.some(entry => entry.copy.profileOnly === 'watch')
                        ? `${noun(entries.length)} kept in this browser ${entries.length === 1 ? "isn't" : "aren't"} ` +
                              `listed on u/${this.owner}'s profile now`
                        : `${noun(entries.length)} you read on u/${this.owner}'s profile ` +
                              `${entries.length === 1 ? "isn't" : "aren't"} listed now`,
                ),
            said && element('p', 'told', said),
            said && removalsLink(),
        ].filter(Boolean) as HTMLElement[]
        this.root.replaceChildren(style, element('div', 'note', ...lines))
    }

    // Left, turned off, cleared, or a new list in its feed's place: its
    // copies and note come down, the note emptied first, so the nodes Back
    // puts back hold neither
    stop() {
        if (this.stopped) return
        this.stopped = true
        clearTimeout(this.again)
        removeKeptCopies([...this.shown.keys(), ...this.buried])
        this.root?.replaceChildren()
        this.host?.remove()
    }
}
