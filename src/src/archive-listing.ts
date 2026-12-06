// Step 2 of SUBREDDIT-REMOVALS-PLAN-2026-12.md: the personal archive on old
// reddit's comment page of one community, /r/SUB/comments/, on www or old
// reddit, the newest comments of all its threads (the user, 12-02). The page
// keeps what the server listed, as a thread's page keeps what it shows
// (archive-page.ts), each comment with no parent, since the listing gives
// none. A removal leaves nothing there: the comment just isn't listed. So the
// page is judged by time: a kept comment of the community posted strictly
// inside the page's stretch, a while before the server rendered it and last
// read live before then, that the page doesn't list has left it
// (archive-store.ts listingGaps). Each one's copy goes back in its place in
// the list: red when known removed, otherwise grey "Removed or deleted",
// checked by its own page as a thread's are (archive-check.ts), a few a load
// and at most 10 an hour across every such page, or at a person's click. A
// copy kept only while watching its author (Step 4), which the person never
// read, is held apart (heldApart): never asked for, drawn or counted, checked
// after the copies drawn, and drawn red once a check finds it removed, while
// nothing else a check finds of it is said (Review 32, finding 126). The
// note at the top says what Reddit's pages said, and a first page's links
// back to the stretch read on the first page before. Never on a moderator's
// view, where removed comments are listed whole. Each message is bound to the
// community the tab shows (archive-background.ts).
import { getFullIDsFromPath, isTitleStandIn, VIEWER_BLOCKED, DELETED_AUTHOR } from './common'
import {
    isModeratorView,
    isOldRedditTakedown,
    oldRedditMark,
    oldRedditMarkedRemoved,
    oldRedditScore,
    PLACED,
    utcMs,
} from './comment-dom'
import { getMarkupConfig } from './markup-config'
import { element } from './dom-helpers'
import {
    ago,
    CopyState,
    fillOldRedditTombstone,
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
    removalsLink,
    restingState,
    summaryOf,
    unsettled,
    WHY_STOPPED,
} from './archive-missing'
import { wordsOf } from './archive-words'
import { orphaned } from './run-token'
import {
    ARCHIVE_LISTING_SAVE,
    ARCHIVE_LISTING_GAPS,
    ARCHIVE_LISTING_SHOW,
    ARCHIVE_LISTING_CHECK,
    ARCHIVE_LISTING_DROP,
    MAX_ASKED,
    MAX_CHECKED_AT_ONCE,
    MAX_LISTED,
    MAX_SAVE_BATCH,
    MAX_TITLE,
    CheckVerdict,
    communityLabel,
    compareIds,
    dueForCheck,
    heldApart,
    inListOrder,
    ListedComment,
    ListingGap,
    ListingStretch,
    PageComment,
    ShownCopy,
} from './archive-messages'

const ID = /^t1_[a-z0-9]{1,20}$/
const POST = /^t3_[a-z0-9]{1,20}$/
// The longest a slice of reading runs, idle or not
const SLICE_MS = 10
// RES's never-ending pages mark where each page they add starts: only the
// list the server sent is read
export const RES_PAGE_MARKER = 'NERPageMarker'
// Communities whose comments a check may read on its own: never a private one,
// whose pages the second account, which reads first, can't open
export const CHECKED_TYPES = ['public', 'restricted']

// The server's line saying when it rendered the page, read after " at ", in
// either form the saves show: "2026-12-04 20:56:35.586218+00:00" or
// "2026-12-05 05:55:21 UTC". UTC milliseconds, or none.
const RENDERED = / at (\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)(?:\.(\d{1,9}))?(?:\+00:00| UTC)/
export const renderedAtOf = (line: string | null | undefined): number | undefined => {
    const m = RENDERED.exec((line || '').replace(/\s+/g, ' '))
    if (!m) return undefined
    const [, year, month, day, hour, minute, second, fraction = ''] = m
    const at = Date.UTC(+year, +month - 1, +day, +hour, +minute, +second, +`${fraction}000`.slice(0, 3))
    return Number.isFinite(at) && at > 0 ? at : undefined
}

// A comment as the judge reads it: its id, when it was posted and its
// community, or nothing where any of those doesn't read
export interface ListedThing extends ListedComment {
    subreddit: string
}
export interface Judged {
    listed: ListedComment[]
    renderedAt: number
    // Neither after= nor before= in the address: the community's newest
    first: boolean
}
// Whether the page can be judged, and its stretch if so: every comment read,
// at least 2 and at most MAX_LISTED, all of the address's community, newest
// first by time and by id (inListOrder), the render line read, and every
// comment on the right side of an after= or before= in the address, so a page
// served from elsewhere is left alone. A page that fails is still kept, never
// judged. judgeStretch is the rule, for any kind of id (pattern), with the
// time the page was rendered or read: a community's new posts judge each
// arrival of their cards by it (archive-new-posts.ts).
export function judgeListing(
    things: (ListedThing | undefined)[],
    community: string,
    search: string,
    renderLine: string | null | undefined,
): Judged | undefined {
    return judgeStretch(things, community, search, renderedAtOf(renderLine), ID)
}
export function judgeStretch(
    things: (ListedThing | undefined)[],
    community: string,
    search: string,
    renderedAt: number | undefined,
    pattern: RegExp,
): Judged | undefined {
    if (things.length < 2 || things.length > MAX_LISTED || things.some(thing => !thing)) return undefined
    const listed = things as ListedThing[]
    const wanted = community.toLowerCase()
    if (listed.some(thing => thing.subreddit.toLowerCase() !== wanted)) return undefined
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
    return {
        listed: listed.map(({ id, created }) => ({ id, created })),
        renderedAt,
        first: after === null && before === null,
    }
}

// The list the server sent, by its id (markup-config.ts listingTableIds)
const listOf = (): HTMLElement | null =>
    getMarkupConfig()
        .listingTableIds.map(id => document.getElementById(id))
        .find(Boolean) || null
// Its comments, in its order, up to where RES added a page of its own
const listedElements = (list: Element): HTMLElement[] => {
    const found: HTMLElement[] = []
    for (const child of Array.from(list.children)) {
        if (child.classList.contains(RES_PAGE_MARKER)) break
        if (child.matches('.thing.comment')) found.push(child as HTMLElement)
    }
    return found
}
// The server's render line (markup-config.ts renderLineClasses), by class
// list, which takes any name the feed may give, one starting with a digit too
const renderLine = () =>
    getMarkupConfig()
        .renderLineClasses.map(name => document.getElementsByClassName(name)[0])
        .find(Boolean)?.textContent
// When old reddit's server rendered this page, by that line
export const pageRenderedAt = () => renderedAtOf(renderLine())
// A comment the list shows, with what the judge reads of it
interface Thing {
    el: HTMLElement
    judged?: ListedThing
    id: string
    post: string
    created: number
}
const thingOf = (el: HTMLElement): Thing => {
    const id = el.getAttribute('data-fullname') || ''
    const subreddit = el.getAttribute('data-subreddit') || ''
    const [post] = getFullIDsFromPath(el.getAttribute('data-permalink') || '')
    const created = utcMs(el.querySelector(':scope > .entry .tagline time')?.getAttribute('datetime'))
    const read = ID.test(id) && !!subreddit && POST.test(post || '') && created > 0
    return { el, id, post: post || '', created, ...(read && { judged: { id, created, subreddit } }) }
}
// The title of a comment's thread, from the line above it, never Reddit's
// stand-in for a removed post's
const titleOf = (el: Element) => {
    const text = (el.querySelector(':scope > p.parent a.title')?.textContent || '').replace(/\s+/g, ' ').trim()
    return text && text.length <= MAX_TITLE && !isTitleStandIn(text) ? text : ''
}

type Deadline = { timeRemaining: () => number }
const whenIdle = (task: (deadline: Deadline) => void) => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(task, { timeout: 2000 })
    else setTimeout(() => task({ timeRemaining: () => SLICE_MS }), 0)
}

// A copy the page shows where its comment isn't listed now
interface Shown {
    copy: ShownCopy
    host: HTMLElement
    at: HTMLElement
    state: CopyState
}

// One community's comment page, for the life of its document
export class CommentPage {
    readonly path = window.location.pathname
    stopped = false
    private list: HTMLElement | null
    private things: Thing[] = []
    private toRead: Thing[] = []
    private reading = false
    private toSave: PageComment[] = []
    private titles: Record<string, string> = {}
    private toDrop = new Set<string>()
    // Comments it lists with Reddit's mark, each with the edit it shows
    private marks = new Map<string, number>()
    // Its community's type, which says whether its copies are checked on their own
    private type = ''
    // What the background named not listed now, by id: each one's record
    private gaps = new Map<string, ListingGap>()
    private shown = new Map<string, Shown>()
    // Copies filled in for Reddit's mark on a comment it lists, and copies
    // buried as their authors deleted them: not counted, taken down with it
    private filled = new Set<string>()
    private buried = new Set<string>()
    // When each comment it lists, and each copy placed, was posted, for the
    // next copy's place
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
    // The stretch read on the first page before, where it reaches below this
    // page's oldest comment
    private link?: ListingStretch
    private host?: HTMLElement
    private root?: ShadowRoot
    private again?: ReturnType<typeof setTimeout>
    private waiting: string[] = []

    constructor(
        // As the address names it
        private community: string,
        private me: string,
        private seen: number,
    ) {
        this.list = listOf()
        // A moderator's view: nothing kept or judged
        if (!this.list || isModeratorView()) {
            this.stopped = true
            return
        }
        this.things = listedElements(this.list).map(thingOf)
        for (const { el, created } of this.things) if (created) this.placedAt.set(el, created)
        this.type = this.things[0]?.el.getAttribute('data-subreddit-type') || ''
        this.toRead = this.things.slice()
        this.readSoon()
    }

    // Shown again from the back/forward cache: the same list, judged already
    recount() {}

    private isOwn = (author: string) => !!this.me && author.toLowerCase() === this.me.toLowerCase()

    // The words of each comment, in idle slices; then what was read goes
    private readSoon() {
        if (this.reading || this.stopped) return
        this.reading = true
        whenIdle(deadline => {
            this.reading = false
            if (this.stopped) return
            const until = performance.now() + Math.min(Math.max(deadline.timeRemaining(), 2), SLICE_MS)
            while (this.toRead.length) {
                const thing = this.toRead.shift()!
                if (thing.el.isConnected) this.look(thing)
                if (performance.now() >= until) break
            }
            if (this.toRead.length) this.readSoon()
            else this.afterReading().catch(() => {})
        })
    }

    // As a thread page reads a comment (archive-page.ts), of the community
    // the address names: never the reader's own, one Reddit hides from them
    // or one marked removed for a moderator; Reddit's mark asked about as a
    // removal; an erasure dropped. One with words but no author is of an
    // account deleted since.
    private look({ el, id, post, created }: Thing) {
        const subreddit = el.getAttribute('data-subreddit') || ''
        if (!ID.test(id) || !POST.test(post) || subreddit.toLowerCase() !== this.community.toLowerCase()) return
        const author = el.getAttribute('data-author') || DELETED_AUTHOR
        if (author === VIEWER_BLOCKED || this.isOwn(author)) return
        if (oldRedditMarkedRemoved(el)) return
        if (isOldRedditTakedown(el)) {
            const mark = oldRedditMark(el)
            if (mark !== undefined) this.marks.set(id, mark)
            return
        }
        const html = wordsOf(el.querySelector(':scope > .entry .usertext-body .md'), true, author)
        if (html === 'erased') this.toDrop.add(id)
        if (html === undefined || html === 'erased') return
        const score = oldRedditScore(el)
        this.toSave.push({
            id,
            post,
            parent: '',
            subreddit,
            author,
            created,
            ...(score !== undefined && { score }),
            html,
            seen: this.seen,
        })
        const title = titleOf(el)
        if (title) this.titles[post] = title
    }

    // What was read goes to the background; then Reddit's marks are asked
    // about, and the page judged
    private async afterReading() {
        this.send()
        await this.fillMarks()
        if (this.stopped) return
        await this.judge()
    }

    send() {
        if (this.stopped) return
        if (orphaned()) {
            this.stop(false)
            return
        }
        while (this.toSave.length) {
            const batch = this.toSave.splice(0, MAX_SAVE_BATCH)
            const posts = new Set(batch.map(c => c.post))
            const titles = Object.fromEntries(Object.entries(this.titles).filter(([post]) => posts.has(post)))
            message({ action: ARCHIVE_LISTING_SAVE, community: this.community, comments: batch, titles })
        }
        while (this.toDrop.size) {
            const ids = [...this.toDrop].slice(0, MAX_ASKED)
            ids.forEach(id => this.toDrop.delete(id))
            message({ action: ARCHIVE_LISTING_DROP, community: this.community, ids })
        }
    }

    // Reddit's own removal of a comment it lists: its copy in the comment's
    // place, red, once the background has weighed the edit it shows. It's
    // listed, so the note doesn't count it.
    private async fillMarks() {
        const marked = [...this.marks.keys()]
        for (let i = 0; i < marked.length && !this.stopped; i += MAX_ASKED) {
            const ids = marked.slice(i, i + MAX_ASKED)
            const reddit = Object.fromEntries(ids.map(id => [id, this.marks.get(id)]))
            const answer = await message({ action: ARCHIVE_LISTING_SHOW, community: this.community, ids, reddit })
            if (this.stopped) return
            for (const copy of (answer?.copies || []) as ShownCopy[]) {
                const thing = this.things.find(t => t.id === copy.id)
                if (!thing?.el.isConnected || oldRedditMark(thing.el) === undefined || copy.deleted) continue
                if (fillOldRedditTombstone(thing.el, copy)) this.filled.add(copy.id)
            }
        }
    }

    private async judge() {
        const judged = judgeListing(
            this.things.map(thing => thing.judged),
            this.community,
            window.location.search,
            renderLine(),
        )
        if (!judged) return
        const answer = await message({ action: ARCHIVE_LISTING_GAPS, community: this.community, ...judged })
        if (this.stopped || !answer?.ok || !Array.isArray(answer.gaps)) return
        this.checks = !!answer.checks
        const oldest = judged.listed[judged.listed.length - 1].id
        const link = answer.link as ListingStretch | undefined
        if (link && ID.test(String(link.oldest)) && compareIds(link.oldest, oldest) < 0) this.link = link
        for (const gap of answer.gaps as ListingGap[]) this.gaps.set(gap.id, gap)
        await this.show([...this.gaps.values()].filter(gap => !heldApart(gap)).map(gap => gap.id))
        if (this.stopped) return
        this.render()
        this.checkNext()
    }

    // The copies of the comments it no longer lists, each in its place: a
    // known removal red, the rest grey until a check says which. Past the
    // tab's asks a minute, the rest in a minute.
    private async show(ids: string[]) {
        const later: string[] = []
        for (let i = 0; i < ids.length && !this.stopped; i += MAX_ASKED) {
            const batch = ids.slice(i, i + MAX_ASKED)
            const answer = await message({
                action: ARCHIVE_LISTING_SHOW,
                community: this.community,
                ids: batch,
                unsettled: true,
            })
            if (this.stopped) return
            for (const copy of (answer?.copies || []) as ShownCopy[]) this.place(copy)
            later.push(...((answer?.later as string[]) || []))
        }
        if (later.length) {
            this.waiting = later
            this.soonAgain()
        }
    }

    private place(copy: ShownCopy) {
        const gap = this.gaps.get(copy.id)
        if (!gap || copy.deleted || this.shown.has(copy.id) || !this.list?.isConnected) return
        // Known removed now, by the moderators or by Reddit itself: no check
        // of this visit reads it
        if (copy.removedAt) {
            gap.removedAt ??= copy.removedAt
            if (copy.byReddit) gap.byReddit = true
            else delete gap.byReddit
        }
        const id = copy.id
        const state: CopyState = this.pending(id) ? 'checking' : restingState(gap)
        const host = keptCopyHost(copy, state, this.checks ? () => this.ask(id) : undefined)
        // Ids stay out of the page (held low 14): the copy's place is kept here
        const at = element('div', PLACED, host)
        const created = copy.created || gap.created
        this.placedAt.set(at, created)
        const older = Array.from(this.list.children).find(child => (this.placedAt.get(child) ?? Infinity) < created)
        if (older) older.before(at)
        else {
            const last = this.things[this.things.length - 1]?.el
            if (last?.parentElement === this.list) last.after(at)
            else this.list.append(at)
        }
        makeFoldable(host, false, () => {})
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
    // CHECKED_PER_VISIT a load, never-checked first, then highest on the page,
    // and after every copy drawn, those held apart, the newest first. None on
    // their own in a community that isn't public or restricted.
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
        if (this.checksDone || room <= 0 || !CHECKED_TYPES.includes(this.type)) return
        const now = Date.now()
        const order = new Map(Array.from(this.list?.children || [], (child, i) => [child, i]))
        const due = [...this.shown]
            .filter(
                ([id, entry]) =>
                    !this.checkedHere.has(id) && order.has(entry.at) && dueForCheck(this.gaps.get(id) || {}, now),
            )
            .sort(
                ([a, x], [b, y]) =>
                    Number(!unsettled(this.gaps.get(a))) - Number(!unsettled(this.gaps.get(b))) ||
                    order.get(x.at)! - order.get(y.at)!,
            )
            .slice(0, room)
            .map(([id]) => id)
        const held = [...this.gaps.values()]
            .filter(gap => heldApart(gap) && !this.checkedHere.has(gap.id) && dueForCheck(gap, now))
            .sort((a, b) => Number(!unsettled(a)) - Number(!unsettled(b)) || b.created - a.created)
            .slice(0, room - due.length)
            .map(gap => gap.id)
        if (due.length || held.length) this.check([...due, ...held], false).catch(() => {})
    }

    // A check of these comments' own pages, as a thread page's
    // (archive-missing.ts MissingComments.check): a copy held apart is drawn,
    // red, once it reads removed, and nothing else it reads is said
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
        const answer = await message({ action: ARCHIVE_LISTING_CHECK, community: this.community, ids, asked })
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
                    }
                }
                this.setState(id, verdict)
            } else if (busy && asked) {
                this.asked.add(id)
                this.setState(id, 'checking')
            } else {
                if (busy) this.checkedHere.delete(id)
                this.setState(id, restingState(gap, this.shown.get(id)?.copy))
            }
        }
        if (deleted.length) this.dropped(deleted)
        if (live.length) this.cameLive(live)
        // Held apart, found removed: its copy, as the check marked it
        for (const copy of (answer?.ok && Array.isArray(answer.copies) ? answer.copies : []) as ShownCopy[]) {
            if (held.has(copy.id) && copy.removedAt) this.place(copy)
        }
        if (answer?.error === 'off') this.checks = false
        // Reddit resting or not answering, a thread closed to the reading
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
            // From now, so the check it starts may go: a timer set earlier,
            // for copies still to show, would come before checkAfter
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

    // Copies dropped as their authors deleted the comments, in this tab or
    // another: a placed one is left a tombstone (archive-fill.ts
    // dropKeptCopies), off the note
    dropped(ids: string[]) {
        for (const id of ids) {
            if (this.shown.delete(id)) this.buried.add(id)
            this.gaps.delete(id)
            this.asked.delete(id)
        }
        if (!this.stopped) this.render()
    }

    // Copies of comments a check found live: down with no line
    private cameLive(ids: string[]) {
        for (const id of ids) {
            this.shown.delete(id)
            this.gaps.delete(id)
        }
        removeKeptCopies(ids)
        if (!this.stopped) this.render()
    }

    // Copies forgotten on the removals page, in any tab: down as clearing
    // takes them, never left as an author's tombstone
    forgotten(ids: string[]) {
        for (const id of ids) {
            this.shown.delete(id)
            this.gaps.delete(id)
            this.asked.delete(id)
            this.filled.delete(id)
            this.buried.delete(id)
        }
        removeKeptCopies(ids)
        if (!this.stopped) this.render()
    }

    // The link back to the stretch read on the first page before: the
    // listing's own paging link, the 100 comments just newer than that
    // stretch's oldest, on this page's host. Following it is the person's own
    // page view.
    private linkBack(link: ListingStretch) {
        const a = element('a', '', `the stretch you read ${ago(link.readAt)}`)
        a.setAttribute(
            'href',
            `${window.location.origin}/r/${this.community}/comments/?limit=100&before=${encodeURIComponent(link.oldest)}`,
        )
        return element('p', 'more', 'See ', a)
    }

    private render() {
        if (this.stopped) return
        document.querySelectorAll(`.${NOTE}`).forEach(el => el !== this.host && el.remove())
        const entries = [...this.shown.values()]
        const count = (state: CopyState) => entries.filter(entry => entry.state === state).length
        const [removed, reddit, unknown] = [count('removed'), count('reddit'), count('unknown')]
        const waiting = entries.length - removed - reddit - unknown
        const browsing =
            !waiting || !this.checks || !CHECKED_TYPES.includes(this.type)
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
            summaryOf(removed, reddit, 0, 0, 0, ''),
            browsing,
            summaryOf(0, 0, this.deletedFound, this.liveFound, unknown, this.told),
        ]
            .filter(Boolean)
            .join(' ')
        if (!entries.length && !said && !this.link) {
            this.host?.remove()
            return
        }
        if (!this.root || !this.host?.isConnected) {
            if (!this.list?.isConnected) return
            this.host ??= element('div', NOTE)
            this.root ??= this.host.attachShadow({ mode: 'closed' })
            this.list.before(this.host)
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
                        ? `${comments(entries.length)} kept in this browser ${entries.length === 1 ? "isn't" : "aren't"} ` +
                              `listed in this stretch of ${communityLabel(this.community)} now`
                        : `${comments(entries.length)} you read in this stretch of ${communityLabel(this.community)} ` +
                              `${entries.length === 1 ? "isn't" : "aren't"} listed now`,
                ),
            said && element('p', 'told', said),
            this.link && this.linkBack(this.link),
            said && removalsLink(this.community),
        ].filter(Boolean) as HTMLElement[]
        this.root.replaceChildren(style, element('div', 'note', ...lines))
    }

    // Left, turned off or cleared: what was read goes first unless dropped,
    // and its copies and note come down
    stop(sendFirst = true) {
        if (this.stopped) return
        if (sendFirst) this.send()
        this.stopped = true
        clearTimeout(this.again)
        removeKeptCopies([...this.shown.keys(), ...this.filled, ...this.buried])
        this.host?.remove()
        this.toRead = []
        this.toSave = []
        this.toDrop.clear()
    }
}
