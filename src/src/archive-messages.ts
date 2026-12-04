// The personal archive's messages. A Reddit tab's content script
// (archive-page.ts) sends the comments it reads and asks about tombstones; the
// options page asks for the usage line and clears; the removals page asks for
// its removals and forgets. The background
// (archive-background.ts) answers each only after its guard. Its one import,
// isFresh, the content script carries already: none of the background's code.
import { isFresh } from './logged-in-fetch'

// From a Reddit tab
export const ARCHIVE_STATE = 'archive-state'
export const ARCHIVE_SAVE = 'archive-save'
// The copies of a thread's moderator tombstones, and, with unsettled: true, of
// the comments it no longer shows, which aren't marked removed until a check
export const ARCHIVE_SHOW = 'archive-show'
export const ARCHIVE_DROP = 'archive-drop'
// Phase 2: which comments are kept for the thread, and a check of the ones it
// no longer shows (archive-check.ts), on its own as the thread settles or, with
// asked: true, when its person asks about one
export const ARCHIVE_KEPT = 'archive-kept'
export const ARCHIVE_CHECK = 'archive-check'
// While the archive is off: a person's answer to the note that offers it on a
// thread showing a moderator's removal (archive-invite.ts), 'on' or 'no'
export const ARCHIVE_INVITE = 'archive-invite'
// The note's link to the removals page, for the thread's community: the page
// isn't web-accessible, so the background opens it
export const OPEN_REMOVALS = 'archive-open-removals'
// From the extension's own pages
export const ARCHIVE_USAGE = 'archive-usage'
export const ARCHIVE_CLEAR = 'archive-clear'
// From the removals page (removals.tsx), in a tab and this browser's own
// identity: the communities with their counts and a page of removals, of one
// community or all; and forgetting copies, by id or a community's every one
export const ARCHIVE_REMOVALS = 'archive-removals'
export const ARCHIVE_FORGET = 'archive-forget'
export const ARCHIVE_PAGE_ACTIONS = [
    ARCHIVE_STATE,
    ARCHIVE_SAVE,
    ARCHIVE_SHOW,
    ARCHIVE_DROP,
    ARCHIVE_KEPT,
    ARCHIVE_CHECK,
    ARCHIVE_INVITE,
    OPEN_REMOVALS,
]
export const ARCHIVE_ACTIONS = [...ARCHIVE_PAGE_ACTIONS, ARCHIVE_USAGE, ARCHIVE_CLEAR, ARCHIVE_REMOVALS, ARCHIVE_FORGET]
// To Reddit tabs, when the switch changes or the copies are cleared, and when
// copies are dropped, so no page goes on showing one
export const ARCHIVE_CHANGED = 'archive-changed'
export const ARCHIVE_DROPPED = 'archive-dropped'
// And when copies are forgotten on the removals page: they come down as
// clearing takes them, never as an author's deletion (ARCHIVE_DROPPED)
export const ARCHIVE_FORGOTTEN = 'archive-forgotten'

// What the invites on the popup and the welcome banner say
export const ARCHIVE_INVITE_TEXT =
    'When a moderator removes a comment you read on a Reddit thread, your copy can show in its place, marked ' +
    'as yours. Copies are kept only in this browser, and you can clear them in options.'
// Set when a person closes a thread's invite by its ×: no thread offers it again
export const THREAD_INVITE_CLOSED = 'archive_thread_invite_closed'

// Most comments in one save, and most tombstones in one question
export const MAX_SAVE_BATCH = 100
export const MAX_ASKED = 50
// Removals the removals page shows at a time
export const REMOVALS_PAGE_SIZE = 50
// The longest title a thread's record keeps: Reddit's limit is 300 characters
export const MAX_TITLE = 600
// Most comments one check reads, each its own page; the rest come back as
// later. A thread's page asks about a few a visit on its own
// (archive-missing.ts CHECKED_PER_VISIT), and what a person asked about.
export const MAX_CHECKED_AT_ONCE = 10
// How long a comment whose check came back unknown isn't read again on its own
export const UNKNOWN_CHECK_MS = 24 * 60 * 60 * 1000
// Whether a comment is due a check on its own: one no check has read, or one
// last found neither way a day or more ago. Never one known removed, by its
// tombstone or a check: a removal stays one if its author deletes it
// afterwards (the user, 12-02), though new reddit's page, which a check
// reads, would then call it deleted. Nor one a check found live, however long
// ago (the user, 12-04), until it's read live or a removal shows. A time to
// come, as after the clock went back, counts as long ago, as isFresh reads it.
export const dueForCheck = (ref: { checkedAt?: number; removedAt?: number; liveAt?: number }, now: number) =>
    !ref.removedAt && !ref.liveAt && (!ref.checkedAt || !isFresh(ref.checkedAt, UNKNOWN_CHECK_MS, now))
// What a check finds on a comment's own page
export type CheckVerdict = 'removed' | 'deleted' | 'live' | 'unknown'
// How a removal was found: where the thread showed it (a moderator's
// tombstone, old reddit's "[removed]"), or by a check of its own page
export type RemovalHow = 'thread' | 'check'
// A comment kept for a thread, as its page compares them with what it shows
export interface KeptRef {
    id: string
    parent: string
    // When a check last read its own page (dueForCheck)
    checkedAt?: number
    // When it was found removed: by its tombstone, or by a check
    removedAt?: number
    // When a check found it live: its absence isn't shown, counted or read
    // again on its own until it's read live or a removal shows (K1)
    liveAt?: number
    // A bare record of a comment its author deleted, kept while copies under it
    // hold it up: shown only as their tombstone, never on its own
    deleted?: true
}
// The longest a comment's kept words may be. A big table or list can reduce to
// more, under Reddit's 10,000 characters of markdown: its words alone are kept.
export const MAX_KEPT_HTML = 40000

// A comment as a thread page shows it. seen is when it was read there.
export interface PageComment {
    id: string
    post: string
    // '' where the page doesn't show it: the top of a single comment's thread
    parent: string
    subreddit: string
    author: string
    created: number
    // As the page showed it, where its community doesn't hide scores
    score?: number
    html: string
    seen: number
}

// What a tab gets back for a copy it shows: the words, who wrote them and
// when, its score as last read, when the copy was last read live, and when it
// was found removed, if it was. A bare record's has no author or words, and
// is drawn as a tombstone.
export interface ShownCopy {
    id: string
    author: string
    html: string
    readAt: number
    created?: number
    score?: number
    removedAt?: number
    deleted?: true
}

// A community as Reddit names it: a profile's (u_name) as u/name
export const communityLabel = (name: string) => (name.startsWith('u_') ? `u/${name.slice(2)}` : `r/${name}`)

// What the removals page gets: each community with a kept comment found
// removed, or missing and not known why, as a number; and a page of removals,
// newest found first, with their threads' titles where kept
export interface RemovalsCommunity {
    name: string
    removed: number
    unconfirmed: number
}
export interface RemovedCopy {
    id: string
    post: string
    subreddit: string
    author: string
    created?: number
    score?: number
    html: string
    readAt: number
    removedAt: number
    how?: RemovalHow
    title?: string
}
