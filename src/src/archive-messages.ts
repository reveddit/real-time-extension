// The personal archive's messages. A Reddit tab's content script
// (archive-page.ts) sends the comments it reads and asks about tombstones; the
// options page asks for the usage line and clears; the removals page asks for
// its removals and a thread as kept, and forgets; a reveddit.com page asks
// which removed comments (0.0.6.2) and posts (0.0.6.9) have copies, and for one
// at a click. The background (archive-background.ts) answers each only after its guard. Its
// imports, isFresh and isRedditHost, the content script carries already: none
// of the background's code.
import { isFresh } from './logged-in-fetch'
import { isRedditHost } from './dom-helpers'

// From a Reddit tab
export const ARCHIVE_STATE = 'archive-state'
export const ARCHIVE_SAVE = 'archive-save'
// The copies of a thread's moderator tombstones and of the comments it shows
// Reddit's mark on (reddit: each one's id with the edit the page shows), and,
// with unsettled: true, of the comments it no longer shows, which aren't
// marked removed until a check
export const ARCHIVE_SHOW = 'archive-show'
export const ARCHIVE_DROP = 'archive-drop'
// Phase 2: which comments are kept for the thread, and a check of the ones it
// no longer shows (archive-check.ts), on its own as the thread settles or, with
// asked: true, when its person asks about one
export const ARCHIVE_KEPT = 'archive-kept'
export const ARCHIVE_CHECK = 'archive-check'
// While the archive is off: a person's answer to the note that offers it on a
// thread (archive-invite.ts), 'on' or 'no'
export const ARCHIVE_INVITE = 'archive-invite'
// The note's link to the removals page, for the thread's community: the page
// isn't web-accessible, so the background opens it
export const OPEN_REMOVALS = 'archive-open-removals'
// Step 2 (SUBREDDIT-REMOVALS-PLAN-2026-12.md): old reddit's comment page of one
// community, /r/SUB/comments/ (archive-listing.ts), each message bound to the
// community its tab shows. Saving the comments it lists; the kept comments its
// stretch leaves out (gaps), which a first page answers with the stretch its
// note links back to; their copies, and those of the comments it lists with
// Reddit's mark; checks across the community's posts; and drops of copies
// whose words it lists erased.
export const ARCHIVE_LISTING_SAVE = 'archive-listing-save'
export const ARCHIVE_LISTING_GAPS = 'archive-listing-gaps'
export const ARCHIVE_LISTING_SHOW = 'archive-listing-show'
export const ARCHIVE_LISTING_CHECK = 'archive-listing-check'
export const ARCHIVE_LISTING_DROP = 'archive-listing-drop'
// Step 3: a community's pages of posts (archive-posts.ts PostsPage), bound to
// the community its tab shows: saving the posts its cards show
export const ARCHIVE_POSTS_SAVE = 'archive-posts-save'
// And on its new posts alone, judged by time as a comment page is, each
// arrival of cards on its own: the kept posts its stretch leaves out (gaps),
// their copies, before anything says why they went, and checks of their own
// thread pages
export const ARCHIVE_POSTS_GAPS = 'archive-posts-gaps'
export const ARCHIVE_POSTS_SHOW = 'archive-posts-show'
export const ARCHIVE_POSTS_CHECK = 'archive-posts-check'
// And a thread page's post: the copy of one its page shows removed, by the
// moderators' mark (removed: true), by Reddit's own (removed: true, with
// reddit: the edit the page shows of its text and whether Reddit's title
// marks it, RedditPostMark) or by Reddit's banner alone, drawn under the
// post; and a drop of the copy of one its author deleted. A removal's mark
// with the post's author gone is a watched person's deletion for a copy marked
// watched (Step 4, finding 174): the moderators' mark asks with authorGone,
// and Reddit's drops with watchedOnly.
export const ARCHIVE_POST_SHOW = 'archive-post-show'
export const ARCHIVE_POST_DROP = 'archive-post-drop'
// Step 4: a person's profile page (archive-profile.ts), bound to the person
// its tab shows, kept only with the profiles switch on (or, later, while the
// person is watched): saving the posts and comments of theirs it lists, and
// drops of copies whose words it lists erased. ARCHIVE_STATE names the person
// (profile) to learn whether the page is kept.
export const ARCHIVE_PROFILE_SAVE = 'archive-profile-save'
export const ARCHIVE_PROFILE_DROP = 'archive-profile-drop'
// And on its comments tab or posts tab sorted new alone, judged by time as a
// community's new posts are, each arrival of cards on its own, by the person
// instead of a community (archive-profile-judge.ts), bound to that tab: the
// kept items of theirs its stretch leaves out (gaps), their copies, before
// anything says why they went, and checks of their own pages
export const ARCHIVE_PROFILE_GAPS = 'archive-profile-gaps'
export const ARCHIVE_PROFILE_SHOW = 'archive-profile-show'
export const ARCHIVE_PROFILE_CHECK = 'archive-profile-check'
// From the extension's own pages
export const ARCHIVE_USAGE = 'archive-usage'
export const ARCHIVE_CLEAR = 'archive-clear'
// From the removals page (removals.tsx), in a tab and this browser's own
// identity: the communities with their counts and a page of removals, of one
// community, one person's or all; and forgetting copies, by id, a community's
// every one or a person's every one
export const ARCHIVE_REMOVALS = 'archive-removals'
export const ARCHIVE_FORGET = 'archive-forget'
// And the people watched (Step 4's "Watching"): the list (op 'list'), and a
// watch started, or started again once paused ('start'), or stopped ('stop'),
// each of a person named as Reddit names one
export const ARCHIVE_WATCH = 'archive-watch'
// And the popup's count of the removals found since the removals page last
// showed them (REMOVALS_SEEN_KEY), for the list's row that opens it, never
// the toolbar's icon. The popup has no tab of its own: it names the one it
// opened over (tabId), here and in a watch's start.
export const ARCHIVE_NEW_REMOVALS = 'archive-new-removals'
// And a person's check of a copy the removals page lists grey, by its id
export const ARCHIVE_REMOVALS_CHECK = 'archive-removals-check'
// And a thread as kept, its post and comments, for a card's "See it in its
// thread" (PLAN-0.0.6.2-2026-12.md, 3a), by its post's id
export const ARCHIVE_THREAD = 'archive-thread'
export const ARCHIVE_PAGE_ACTIONS = [
    ARCHIVE_STATE,
    ARCHIVE_SAVE,
    ARCHIVE_SHOW,
    ARCHIVE_DROP,
    ARCHIVE_KEPT,
    ARCHIVE_CHECK,
    ARCHIVE_INVITE,
    OPEN_REMOVALS,
    ARCHIVE_LISTING_SAVE,
    ARCHIVE_LISTING_GAPS,
    ARCHIVE_LISTING_SHOW,
    ARCHIVE_LISTING_CHECK,
    ARCHIVE_LISTING_DROP,
    ARCHIVE_POSTS_SAVE,
    ARCHIVE_POSTS_GAPS,
    ARCHIVE_POSTS_SHOW,
    ARCHIVE_POSTS_CHECK,
    ARCHIVE_POST_SHOW,
    ARCHIVE_POST_DROP,
    ARCHIVE_PROFILE_SAVE,
    ARCHIVE_PROFILE_DROP,
    ARCHIVE_PROFILE_GAPS,
    ARCHIVE_PROFILE_SHOW,
    ARCHIVE_PROFILE_CHECK,
]
export const ARCHIVE_ACTIONS = [
    ...ARCHIVE_PAGE_ACTIONS,
    ARCHIVE_USAGE,
    ARCHIVE_CLEAR,
    ARCHIVE_REMOVALS,
    ARCHIVE_FORGET,
    ARCHIVE_WATCH,
    ARCHIVE_NEW_REMOVALS,
    ARCHIVE_REMOVALS_CHECK,
    ARCHIVE_THREAD,
]
// To Reddit tabs, when the switch changes, the copies are cleared or a
// thread's offer is closed, and when copies are dropped, so no page goes on
// showing one
export const ARCHIVE_CHANGED = 'archive-changed'
export const ARCHIVE_DROPPED = 'archive-dropped'
// And when copies are forgotten on the removals page: they come down as
// clearing takes them, never as an author's deletion (ARCHIVE_DROPPED)
export const ARCHIVE_FORGOTTEN = 'archive-forgotten'
// And when a post's kept text is deleted, as Reddit's title marks the post and
// the edit rule takes its text: a page showing its copy draws it with its
// title and any link alone, in the state it has (Review 38, finding 162)
export const ARCHIVE_TEXT_GONE = 'archive-text-gone'

// From a www.reveddit.com page (3b of PLAN-0.0.6.2-2026-12.md), in Chrome and
// Edge through externally_connectable and in every build through the content
// script's relay (content.ts): which of the removed comments and posts it shows
// (ids, 1 to MAX_SITE_IDS) this browser kept a copy of as a known removal, and
// one such copy (id), which the site asks for only at a person's click. The
// first is answered with the ids held. Those of posts kept with no text come
// again under what there is: the title and a link (linkOnly) or the title alone
// (titleOnly), so that the site offers only what its page doesn't show. Before
// 0.0.6.9 an ask that names a post was refused, whole. The background answers
// from the store alone (archive-background.ts siteCopiesMessage). Not archive
// actions: no Reddit tab or extension page sends them.
export const SITE_COPIES = 'local-copies'
export const SITE_COPY = 'local-copy'
export const SITE_ACTIONS = [SITE_COPIES, SITE_COPY]
export const MAX_SITE_IDS = 500
// What the site gets of a copy: who wrote it and when, its score as last read,
// its words as kept (Reddit's HTML, which the site draws through an
// allowlist), when it was last read live and when it was found removed, in
// ms, and whether Reddit removed it itself. Of a post its title and link too,
// and html is '' where no text was kept. Nothing of where or how it was read.
export interface SiteCopy {
    id: string
    author: string
    html: string
    created?: number
    score?: number
    readAt: number
    removedAt: number
    byReddit?: true
    title?: string
    link?: string
}

// What the invites on the popup and the welcome banner say
export const ARCHIVE_INVITE_TEXT =
    'When moderators or Reddit remove a post or comment you read, your copy can show in its place, marked as ' +
    'yours. Copies are kept only in this browser, and you can clear them in options.'
// What a copy of a comment Reddit removed itself says when its label is
// pointed at or pressed, on Reddit's pages (archive-fill.ts) and the removals
// page (the user's warning, 12-04)
export const REDDIT_REMOVAL_WARNING =
    'Reddit removed this itself. Your copy stays in this browser. Reposting it could put your account at risk.'
// Set when a person closes a thread's invite by its ×: no thread offers it again
export const THREAD_INVITE_CLOSED = 'archive_thread_invite_closed'
// When the removals page last showed its removals, or the popup's "mark all as
// seen" was pressed: the popup's row counts the removals found since
export const REMOVALS_SEEN_KEY = 'archive_removals_seen'

// Most comments in one save, and most tombstones in one question
export const MAX_SAVE_BATCH = 100
// How often a page sends what it read: every few seconds while it reads, and
// at once when its tab is hidden or it's left. A thread page's asks for the
// copies of what it finds removed go at once (archive-page.ts).
export const SEND_EVERY_MS = 3000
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
// ago (the user, 12-04), until it's read live or a removal shows. Nor one a
// thread's list marks as of a paused watch (KeptRef). A time to come, as
// after the clock went back, counts as long ago, as isFresh reads it.
export const dueForCheck = (
    ref: { checkedAt?: number; removedAt?: number; liveAt?: number; paused?: true },
    now: number,
) => !ref.removedAt && !ref.liveAt && !ref.paused && (!ref.checkedAt || !isFresh(ref.checkedAt, UNKNOWN_CHECK_MS, now))
// What a check finds on a comment's own page: a moderator's removal, or
// Reddit's own (its mark, "Reddit's own removals" in
// SUBREDDIT-REMOVALS-PLAN-2026-12.md), its author's deletion or an edit that
// erased it, live, or none of these. On a post's own page (Step 3), also
// Reddit's banner alone with its author kept (held): removed or held for
// review, as the banner shows for both.
export type CheckVerdict = 'removed' | 'reddit' | 'deleted' | 'live' | 'unknown' | 'held'
// How a removal was found: where the thread showed it (a moderator's
// tombstone, old reddit's "[removed]", Reddit's mark), by a check of its own
// page, or where a watched person's listing showed it (Step 4's "Judging a
// read": a post's removed_by_category "moderator")
export type RemovalHow = 'thread' | 'check' | 'listing'
// The edit a page shows on a comment or a post that bears Reddit's mark:
// none, when it was (UTC ms), or edited at a time the page doesn't give
export const NOT_EDITED = 0
export const EDITED_UNTIMED = -1
// A post on new reddit, whose pages show a post's edit nowhere (Step 3): its
// text stays on a copy without the watched mark, whose words are the ones its
// reader last saw, and goes from one with it (Review 36, finding 150). Never
// past the rule for any other copy (pastEditRule).
export const EDIT_UNSHOWN = -2
// The edit rule: an author can type Reddit's stand-in too, which erases their
// words. Reddit's replacement isn't an edit, so its mark counts only on a
// comment not edited since its copy's words were last read live (readAt). One
// edited later, or at a time the page doesn't give, reads as an erasure.
export const pastEditRule = (edited: number, readAt: number) =>
    edited !== NOT_EDITED && (edited === EDITED_UNTIMED || edited > readAt)
export const isEditSeen = (edited: unknown): edited is number =>
    typeof edited === 'number' && Number.isSafeInteger(edited) && edited >= EDITED_UNTIMED
// A post's text's: as a comment's, but on new reddit's markup, which shows no
// post's edit (EDIT_UNSHOWN), past it for a copy marked watched alone, whose
// words a background read may have refreshed (Review 37, finding 157)
export const pastPostEditRule = (edited: number, kept: { readAt: number; watched?: true }) =>
    edited === EDIT_UNSHOWN ? !!kept.watched : pastEditRule(edited, kept.readAt)
// Reddit's own removal of a post, as a page or a check reads it: the edit it
// shows of the post's text, and whether Reddit's title marks it (title),
// which no edit undoes, rather than old reddit's admin_takedown box alone,
// which past the edit rule is its author's erasure. New reddit's markup shows
// only the title, and no edit.
export interface RedditPostMark {
    edited: number
    title: boolean
}
export const isRedditPostMark = (mark: any): mark is RedditPostMark =>
    !!mark &&
    typeof mark === 'object' &&
    typeof mark.title === 'boolean' &&
    (isEditSeen(mark.edited) || (mark.title && mark.edited === EDIT_UNSHOWN))
// Where a copy was read only, never on its thread page: on a person's profile
// page the person opened ('visit'), or, later in Step 4, by a background read
// while watching its author ('watch'), which the person never read
export type ProfileOnly = 'visit' | 'watch'
// A comment kept for a thread, as its page compares them with what it shows
export interface KeptRef {
    id: string
    parent: string
    // When a check last read its own page (dueForCheck)
    checkedAt?: number
    // When it was found removed: by its tombstone, or by a check
    removedAt?: number
    // That removal was Reddit's own, by the latest removal seen
    byReddit?: true
    // When a check found it live: its absence isn't shown, counted or read
    // again on its own until it's read live or a removal shows (K1)
    liveAt?: number
    // A bare record of a comment its author deleted, kept while copies under it
    // hold it up: shown only as their tombstone, never on its own
    deleted?: true
    // Read only on its author's profile page, or kept only while watching them
    profileOnly?: ProfileOnly
    // Kept only while watching someone now paused (ofPausedWatch)
    paused?: true
}
// A copy kept only while watching its author (Step 4), which the person never
// read, and not known removed: where its item is missing, a page holds it
// apart, never asking for it, drawing it or counting it, and checks it after
// the copies drawn, as only a removal found shows it, red (Review 31, finding
// 118), but never while its author is paused. One a page shows removed is
// asked for as a removal, as any is.
export const heldApart = (ref?: { profileOnly?: ProfileOnly; removedAt?: number; deleted?: true }) =>
    ref?.profileOnly === 'watch' && !ref.removedAt && !ref.deleted
// One whose author is paused now, by the key their copies are kept under,
// which is never read on its own: Reddit may have refused them to the
// person's login as a block does, and a check, made as the second account
// first, would read past it (Step 4's "Blocks"). So no page is told that one
// is missing, or its few checks would go on them; a thread's list marks it
// instead (KeptRef), as replies are placed past it.
export const ofPausedWatch = (
    kept: { profileOnly?: ProfileOnly; removedAt?: number; authorKey?: string },
    paused: ReadonlySet<string>,
) => heldApart(kept) && paused.has(kept.authorKey ?? '')
// The longest a comment's kept words may be. A big table or list can reduce to
// more, under Reddit's 10,000 characters of markdown: its words alone are kept.
export const MAX_KEPT_HTML = 40000

// A post as a page shows it (Step 3 of SUBREDDIT-REMOVALS-PLAN-2026-12.md): a
// thread page's post at the top, or a card on a community's page of posts.
// html is its text as kept, '' where it has none, and left out where the read
// doesn't show it, as old reddit's pages of posts don't: such a read moves
// neither the kept text nor readAt. link is where it leads, only off Reddit
// (isExternalLink). seen is when it was read there.
export interface PagePost {
    id: string
    subreddit: string
    author: string
    created: number
    title: string
    html?: string
    link?: string
    score?: number
    seen: number
}
// Where a post was read: its thread page, a community's new posts, or its
// front page, hot, best, top or rising, whose posts are only glimpsed (the
// size pass drops those first), or its author's profile page (Step 4), or a
// background read of its author's listing while watching them, which no one
// read (Step 4's "Watching", archive-watch.ts)
export type PostSource = 'thread' | 'new' | 'ranked' | 'profile' | 'watch'
export type ListedPostSource = 'new' | 'ranked'
// And a comment: its thread page, a community's comment page, which gives no
// parent, or its author's profile page, which gives none either, or a
// background read while watching its author, which gives its parent
export type CommentSource = 'thread' | 'listing' | 'profile' | 'watch'
// The longest a post's kept text may be: Reddit allows 40,000 characters of
// it, which runs longer as HTML. Past it, its words alone.
export const MAX_KEPT_POST_HTML = 120000
// A link a kept post may carry: http or https, leaving Reddit, of a sane
// length. A post's link to Reddit's own hosts, its media's among them
// (dom-helpers.ts isRedditHost), isn't kept, so a media post keeps its title
// and any text alone. Drawn with its domain, opened in a new tab with no
// opener and no referrer, and never fetched.
export const MAX_LINK = 2000
export const isExternalLink = (link: unknown): link is string => {
    if (typeof link !== 'string' || !link || link.length > MAX_LINK || /\s/.test(link)) return false
    try {
        const { protocol, hostname } = new URL(link)
        return (protocol === 'https:' || protocol === 'http:') && !!hostname && !isRedditHost(hostname)
    } catch {
        return false
    }
}

// A comment as a thread page shows it, or a community's comment page lists
// it, whose parent it doesn't give. seen is when it was read there.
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
// was found removed, if it was, and whether by Reddit itself. A bare record's
// has no author or words, and is drawn as a tombstone.
export interface ShownCopy {
    id: string
    author: string
    html: string
    readAt: number
    created?: number
    score?: number
    removedAt?: number
    byReddit?: true
    deleted?: true
    // Read only on a community's comment page, never on its thread's
    listingOnly?: true
    // Read only on its author's profile page (Step 4), never on its thread's
    profileOnly?: ProfileOnly
    // On a community's comment page, where each copy names its thread: its
    // post, community and title, where kept. A post's own copy (Step 3) has
    // its title here too, and its link where it has one.
    post?: string
    subreddit?: string
    title?: string
    link?: string
}

// Step 2's judge, on a community's comment page
// Most comments a listing page lists, at limit=100
export const MAX_LISTED = 100
// Most kept comments one stretch's answer names
export const MAX_GAPS = 200
// A comment posted less than this before the page was rendered may not be
// listed yet: a margin, not a measured lag (Phase 0 item 2)
export const LISTED_AFTER_MS = 5 * 60 * 1000
// Automatic checks of listings' copies an hour, across every listing page
// (archive-background.ts); a person's own check isn't counted
export const LISTING_CHECKS_PER_HOUR = 10
// Comment ids as Reddit gives them out, in order: by length, then as strings.
// Never as numbers: 13 base36 characters are past what a JavaScript number
// holds exactly, and a 7-character id is older than any 13-character one.
export const compareIds = (a: string, b: string) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0)
// A comment as a listing page lists it, for the background's answer
export interface ListedComment {
    id: string
    created: number
}
// Two comments next to each other on a listing page, newest first: times
// never rising, and ids falling, except within one second, where Reddit's
// order of ids can swap (held low 10)
export const inListOrder = (newer: ListedComment, older: ListedComment) =>
    newer.created >= older.created &&
    newer.id !== older.id &&
    (compareIds(newer.id, older.id) > 0 || Math.floor(newer.created / 1000) === Math.floor(older.created / 1000))
// The community whose comment page a path is, old reddit's /r/SUB/comments/,
// or none: never r/all, r/popular, r/friends or r/mod, nor communities
// combined (r/a+b), whose comments come from many (the user, 12-03)
const LISTING_PATH = /^\/r\/([A-Za-z0-9_]{1,32})\/comments\/?$/
const NOT_LISTINGS = ['all', 'popular', 'friends', 'mod']
export const listingCommunity = (path: string): string => {
    const name = LISTING_PATH.exec(path)?.[1] || ''
    return name && !NOT_LISTINGS.includes(name.toLowerCase()) ? name : ''
}
// The community whose page of posts a path is, and how it lists them: its new
// posts by time, or its front page, hot, best, top or rising by rank (Step 3,
// and Review 2's held low 34 for the front page and best). Never r/all,
// r/popular, r/friends or r/mod, nor communities combined.
const POSTS_PATH = /^\/r\/([A-Za-z0-9_]{1,32})(?:\/(?:(new|hot|best|top|rising)\/?)?)?$/
export const postsPageOf = (path: string): { community: string; from: ListedPostSource } | undefined => {
    const [, name, sort] = POSTS_PATH.exec(path) || []
    if (!name || NOT_LISTINGS.includes(name.toLowerCase())) return undefined
    return { community: name, from: sort === 'new' ? 'new' : 'ranked' }
}
// A kept comment of the page's community posted inside its stretch that it
// doesn't list, by the judge's rule (archive-store.ts listingGaps)
export interface ListingGap {
    id: string
    post: string
    created: number
    checkedAt?: number
    removedAt?: number
    byReddit?: true
    // Kept only while watching its author, or read only on their profile
    profileOnly?: ProfileOnly
}
// A kept post of the community a new posts page's stretch doesn't list, by
// the same rule (archive-store.ts postsGaps): when a check last read it, when
// it was found removed and whether by Reddit, with no removal known, whether
// Reddit's banner was seen on it alone (held), and where it was read only, as
// a comment's (heldApart)
export interface PostsGap {
    id: string
    created: number
    checkedAt?: number
    removedAt?: number
    byReddit?: true
    held?: true
    profileOnly?: ProfileOnly
}
// A kept comment or post of a person a profile tab's stretch doesn't list, by
// the same rule (archive-store.ts profileGaps): a comment's as a comment
// page's, with its post, and a post's as a new posts page's
export type ProfileGap = PostsGap & { post?: string }
// A first page's stretch: its oldest and newest comments, and when it was
// read. The store keeps two a community, the latest and the one before it,
// for the note's link back.
export interface ListingStretch {
    oldest: string
    newest: string
    readAt: number
}

// A person's profile page (Step 4): its comments tab, its posts tab
// (submitted) or its overview, which mixes both, of the person the address
// names. Never another of its lists (saved, upvoted and the like), which
// aren't the person's own items.
const PROFILE_PATH = /^\/(?:user|u)\/([A-Za-z0-9_-]{1,32})(?:\/(comments|submitted|overview)?)?\/?$/
export type ProfileTab = 'comments' | 'posts' | 'overview'
export const profilePageOf = (path: string): { owner: string; tab: ProfileTab } | undefined => {
    const [, owner, tab] = PROFILE_PATH.exec(path) || []
    if (!owner || owner.toLowerCase() === 'me') return undefined
    return { owner, tab: tab === 'comments' ? 'comments' : tab === 'submitted' ? 'posts' : 'overview' }
}
// The kind of a profile tab that is judged: its comments or its posts
export type ProfileKind = 'comments' | 'posts'
// The tab of a profile an address shows in order of time, the only one judged:
// its comments tab sorted new, or not sorted, which both sites sort new by
// default (W1 and W2, 12-05), and its posts tab sorted new (old reddit sorts
// it hot by default, save 81, and new reddit's wasn't seen). The overview,
// other sorts and a posts tab with no sort are kept from, never judged.
export const judgedProfileTab = (path: string, search: string): ProfileKind | undefined => {
    const page = profilePageOf(path)
    if (!page || page.tab === 'overview') return undefined
    const sort = new URLSearchParams(search).get('sort')?.toLowerCase()
    if (sort === 'new' || (sort === undefined && page.tab === 'comments')) return page.tab
    return undefined
}

// A community as Reddit names it: a profile's (u_name) as u/name
export const communityLabel = (name: string) => (name.startsWith('u_') ? `u/${name.slice(2)}` : `r/${name}`)

// The sites whose pages the archive reads: www, old and sh reddit
export const ARCHIVE_HOSTS = ['www.reddit.com', 'old.reddit.com', 'sh.reddit.com']

// What the removals page gets: each community with a kept comment or post
// found removed, or missing and not known why, as a number; and a page of
// copies, newest found first, the removals and, grey, the copies missing and
// not known why (goneAt, with checkedAt once a check couldn't tell; held, a
// post under Reddit's banner alone), as Reddit's pages show them: a removal
// can't be told from its author's deletion before a check, and the user's
// rule is to show it then (12-09: the rule against it "is inconsistent"). A
// comment with its thread's title where kept, a post (a t3_ id, its own post)
// with its own title and its link where it has one (isExternalLink).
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
    removedAt?: number
    how?: RemovalHow
    byReddit?: true
    goneAt?: number
    checkedAt?: number
    held?: true
    // Kept only while watching its author (profileOnly 'watch'): no one here
    // read it
    watchOnly?: true
    title?: string
    link?: string
}
// What the removals page's thread view gets (3a): the thread's community and
// title as kept, the post's own copy where one is kept, and every comment kept
// under it, each a copy as a card shows it, a removal or grey, or else plain,
// with its parent, '' where no page that read it showed one. A bare record of
// a comment its author deleted (deleted) has no author or words: a tombstone.
// Never a copy kept only while watching its author and not known removed
// (heldApart), which no one here read.
export interface ThreadCopy extends RemovedCopy {
    parent: string
    deleted?: true
}
export interface KeptThreadShown {
    subreddit: string
    title?: string
    postCopy?: RemovedCopy
    comments: ThreadCopy[]
}

// --- Watching (Step 4's "Watching") ---

// The people watched, in local storage, never sync storage, where every
// synced browser would read them too: each by the name first given, when the
// watch started, when they were last read, when the person's own login last
// read them while the second account reads them (the block read, Step 4's
// "Blocks"), and when they were paused, where they were, and whether their
// copies stay, as they do where it may not be them, so they're tried again,
// with when the next try is, once one has failed; and how many reads in a row
// since the last judged one couldn't be judged (archive-watch.ts)
export const WATCHED_KEY = 'archive_watched'
export const MAX_WATCHED = 10
export interface WatchedPerson {
    name: string
    since: number
    readAt?: number
    blockReadAt?: number
    paused?: number
    copiesStay?: true
    tryAt?: number
    unjudged?: number
}
// A name as Reddit gives one at sign-up: 3 to 20 letters, digits, - or _
export const isRedditName = (name: unknown): name is string =>
    typeof name === 'string' && /^[A-Za-z0-9_-]{3,20}$/.test(name)
const isWhen = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0
// The list as stored, each person once in any case, the first 10, and nothing
// that isn't a person's entry
export const watchedOf = (stored: unknown): WatchedPerson[] => {
    if (!Array.isArray(stored)) return []
    const people: WatchedPerson[] = []
    for (const entry of stored) {
        if (people.length >= MAX_WATCHED) break
        const { name, since, readAt, blockReadAt, paused, copiesStay, tryAt, unjudged } = (entry ||
            {}) as Partial<WatchedPerson>
        if (!isRedditName(name) || !isWhen(since)) continue
        if (people.some(person => person.name.toLowerCase() === name.toLowerCase())) continue
        people.push({
            name,
            since,
            ...(isWhen(readAt) && { readAt }),
            ...(isWhen(blockReadAt) && { blockReadAt }),
            ...(isWhen(paused) && { paused }),
            ...(isWhen(paused) && copiesStay === true && { copiesStay, ...(isWhen(tryAt) && { tryAt }) }),
            ...(isWhen(unjudged) && { unjudged }),
        })
    }
    return people
}
// The checks watching's reads started (archive-watch.ts, Step 4's "Budget":
// checks a read started first), in local storage, so a stopped worker or
// browser keeps them: by person, their name in lower case, each with the
// watch they're of (its since), the archive's last clear or turn off before
// the read (its resetAt), when the read was, and the ids of the copies to
// check, a read's comments and then its posts, newest first, at most
// WATCH_CHECKS_PER_TAB of each, as a profile page's load starts 3
export const WATCH_CHECKS_KEY = 'archive_watch_checks'
export const WATCH_CHECKS_PER_TAB = 3
export interface QueuedChecks {
    since: number
    resetAt: number
    at: number
    ids: string[]
}
// The checks as stored: of people as names are kept, each at most once, the
// first 10, each with the ids of its copies, and nothing else
export const queuedChecksOf = (stored: unknown): Record<string, QueuedChecks> => {
    const queue: Record<string, QueuedChecks> = {}
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return queue
    for (const [key, entry] of Object.entries(stored)) {
        if (Object.keys(queue).length >= MAX_WATCHED) break
        const { since, resetAt, at, ids } = (entry || {}) as Partial<QueuedChecks>
        if (!isRedditName(key) || key !== key.toLowerCase() || !isWhen(since) || !isWhen(at)) continue
        if (typeof resetAt !== 'number' || !Number.isSafeInteger(resetAt) || resetAt < 0 || !Array.isArray(ids))
            continue
        const comments = ids.filter(id => typeof id === 'string' && /^t1_[a-z0-9]{1,20}$/.test(id))
        const posts = ids.filter(id => typeof id === 'string' && /^t3_[a-z0-9]{1,20}$/.test(id))
        const kept = [...new Set(comments)].slice(0, WATCH_CHECKS_PER_TAB)
        kept.push(...[...new Set(posts)].slice(0, WATCH_CHECKS_PER_TAB))
        if (kept.length) queue[key] = { since, resetAt, at, ids: kept }
    }
    return queue
}
// As the removals page lists them: with how many of their posts and comments
// are known removed
export interface WatchedShown extends WatchedPerson {
    removed: number
}
// What the confirmation says, once per person, before anything is read. With
// a second account, the person's own login also reads at the watch's start and
// about once a day (archive-watch.ts, Step 4's "Blocks"), which it says too.
export const watchConfirmText = (name: string) =>
    `Reveddit Real-Time will read u/${name}'s newest posts and comments about 4 times a day, signed in to Reddit ` +
    'as your second account if you connected one, otherwise as you, and tell you when moderators or Reddit ' +
    `remove one. With a second account, it also reads u/${name}'s newest comments as you once a day, to check ` +
    'that Reddit still shows them to you. ' +
    'Reddit limits how much an account reads, so these reads stay few: at most 6 pages an hour for ' +
    'everyone you watch, and fewer when Reddit pushes back. Their posts and comments are kept only in this ' +
    'browser and shown only once moderators or Reddit remove them. One they delete themselves is deleted from ' +
    'this browser too, once Reveddit Real-Time finds out. ' +
    `If Reddit stops showing u/${name}'s profile, watching pauses and Reveddit Real-Time tries again 1 to 4 ` +
    'times a day, while their posts and comments you read in threads and communities are still kept. The ' +
    'removals found stay, and the rest stays for the days you chose in options. If Reddit shows that one of you ' +
    'blocked the other, the rest is deleted, and watching pauses, keeping nothing more, until you start again.'
// The popup's own confirmation, in short (the user's ask, 12-09), the whole
// of it a link away on the removals page, which the link menu still opens
export const WATCH_CONFIRM_SHORT_TEXT =
    'Reads their newest posts and comments about 4 times a day, signed in as you or your second account. ' +
    'Kept only in this browser.'
// A paused person's state line, which says what it can't know, as no read
// follows the removals that stay. Where the answer didn't say it was them
// (copiesStay, archive-watch.ts pause), it says what was wrong with it and no
// more, as their profile may well show, and one of their two lists may have
// come; how often they're tried again, a day or 6 hours after the last try;
// that pages other than their profile still keep theirs (archive-store.ts
// WatchMarks); and what becomes of any copy of theirs still here, as more may
// be found removed on a page, and "Forget their copies" takes all.
export const watchPausedText = (name: string, copiesStay = false) =>
    copiesStay
        ? `Reddit's list of u/${name}'s posts or comments was missing or empty at the last read, so watching is ` +
          'paused. Reveddit Real-Time tries again 1 to 4 times a day, and watching goes on once the list is back. ' +
          'Meanwhile, their posts and comments you read in threads and communities are still kept. Removals found ' +
          'stay, though one they delete later may still show. Anything else of theirs kept in this browser stays ' +
          'for the days you chose in options.'
        : `Reddit doesn't show u/${name}'s profile now. The removals found before stay, though one they delete ` +
          'later may still show. Everything else of theirs kept in this browser was deleted, and nothing more is ' +
          'kept until you start again.'
// The notification of removals a watch read or check found (archive-watch.ts,
// Step 4's "Notifications"): its id, the person's name after this, which no
// account's notification shares, as no Reddit name has a colon; and what it
// says, of posts, comments, or both
export const WATCH_NOTICE = 'reveddit:watch:'
const howMany = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`
export const watchNoticeText = (name: string, posts: number, comments: number) =>
    posts && comments
        ? `u/${name}: ${howMany(posts, 'post')} and ${howMany(comments, 'comment')} removed`
        : `${posts || comments} of u/${name}'s ${posts ? 'posts' : 'comments'} ${(posts || comments) === 1 ? 'was' : 'were'} removed`

// "Copy a note for u/AUTHOR" on a card of a moderator's removal: plain text
// for the person to send its author themselves. The extension sends nothing.
export const REAL_TIME_PAGE = 'https://www.reveddit.com/add-ons/real-time/'
export const removalNoteText = (
    copy: { id: string; subreddit: string; created?: number; title?: string },
    now = Date.now(),
) => {
    const what = !copy.id.startsWith('t3_') ? 'Your comment' : copy.title ? `Your post "${copy.title}"` : 'Your post'
    const day = copy.created ? new Date(copy.created) : undefined
    const when = day
        ? ` from ${day.toLocaleDateString('en-US', {
              month: 'long',
              day: 'numeric',
              ...(day.getFullYear() !== new Date(now).getFullYear() && { year: 'numeric' }),
          })}`
        : ''
    return (
        `${what} in ${communityLabel(copy.subreddit)}${when} was removed by moderators. Reddit may still show it ` +
        `to you, but not to others. I saw it with Reveddit Real-Time: ${REAL_TIME_PAGE}`
    )
}
