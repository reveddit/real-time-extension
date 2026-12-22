// Attribute names the page classifiers (parse_html/new.ts) read an item's id
// from, and the slot a post's removal banner renders in. Every page verdict
// hinges on them: if reddit renamed the comment tree's id attribute, removed
// comments would read 'unknown' and their alerts would stop; if it moved the
// banner to another slot, held and removed posts would read live. Reddit
// renamed the challenge's token field once (challenge-config.ts), so these too
// can come from the news feed (options.markup) without a store release. The
// feed only adds names; the built-in ones always stay.
//
// Imports only name-list.ts, which is import-free: news.ts, parse_html/new.ts
// and three content-script modules import this module.
import { sanitizeNameList } from './name-list'

export interface MarkupConfig {
    // On <shreddit-comment> and <shreddit-comment-tree>
    commentIdAttributes: string[]
    // On <shreddit-post>
    postIdAttributes: string[]
    // Slots inside <shreddit-post> that hold its held/removed/deleted banner
    postBannerSlots: string[]
    // Slots of a comment's action row, the first of which takes our buttons
    commentButtonSlots: string[]
    // Slots inside <shreddit-post>, the first of which takes the subscribe button
    postButtonSlots: string[]
    // What the personal archive (archive-page.ts, and a clicked check's read of
    // a comment's own page in parse_html/new.ts readOwnComment) reads a
    // moderator's tombstone and Reddit's mark from, on <shreddit-comment>: the
    // slot holding a comment's own words, which a tombstone lacks; the attributes marking its author's deletion, which a
    // moderator's removal lacks; and its post and its permalink, which only a
    // moderator's removal keeps. An added text slot makes a tombstone harder to
    // fill, and an added post or permalink name easier. An added deletion name
    // reads every tombstone carrying it as the author's deletion, which drops
    // its copy. So fills and drops alike have a remote off switch (news.ts
    // MECHANISM_ARCHIVE_FILL).
    commentTextSlots: string[]
    authorDeletedAttributes: string[]
    commentPostAttributes: string[]
    commentPermalinkAttributes: string[]
    // On <shreddit-comment> in a thread: folded for whoever the page is served
    // to (parse_html/new.ts readCollapses), read by presence. An added name can
    // mark more comments, which the remote switch stops (news.ts
    // MECHANISM_COLLAPSE_CHECK).
    collapsedAttributes: string[]
    // On a comment's <shreddit-comment-action-row>: its thread is in contest
    // mode, which shows every comment's score as 1, so a fold there can't be
    // told from one for votes and reads unknown (parse_html/new.ts
    // readCollapses). Read by presence. An added name reads more folds as
    // unknown, never one as collapsed.
    contestModeAttributes: string[]
    // Classes on old reddit's words box (.usertext-body) that mark Reddit's own
    // removal of the words, which no author can type (comment-dom.ts
    // oldRedditMark). An added class marks more comments as Reddit's removal,
    // which the same remote switch stops.
    redditRemovalClasses: string[]
    // A moderator's view of a thread (K2): what marks a comment Reddit shows
    // them as removed, read on a thread page (archive-page.ts) and in a check
    // (parse_html/new.ts readOwnComment). On new reddit an attribute with one
    // of the values that mean removed, on <shreddit-comment> or its action row,
    // drawn or still in its template; an entry with no values, which only the
    // built-in list may hold, matches by presence. On old reddit a class on
    // its .thing. Such a comment is neither kept nor changed, so a moderator's
    // read never clears a known removal. An added value or class leaves more
    // comments as they were.
    removalMarks: RemovalMark[]
    removalClasses: string[]
    // Attributes, read by presence on any element of a page, template markup
    // included, that mark a moderator's view: a check there reads only a
    // removal mark, an author's deletion or nothing, never live
    moderatorViewAttributes: string[]
    // Old reddit's comment page of a community (archive-listing.ts): the id of
    // the list the server sent, whose comments are kept and judged, and the
    // class of the line that says when the server rendered the page. A name
    // added finds them where Reddit moves them; neither can mark a comment.
    listingTableIds: string[]
    renderLineClasses: string[]
    // New reddit's profile pages (archive-profile.ts, Step 4): the element of
    // a comment's card, the attribute on it holding the comment's id, the
    // attribute on an element in it naming its author, and the id of the box
    // holding its words (Phase 0 rounds 3 and 4, saves 76 and 82). A name
    // added finds them where Reddit moves them; a card is kept only by its
    // profile's person, so none can keep another's comment.
    profileCommentTags: string[]
    profileCommentIdAttributes: string[]
    profileAuthorAttributes: string[]
    profileWordsIds: string[]
    // Reddit's over-18 page, which a signed-out reader gets in place of an NSFW
    // thread's (parse_html/new.ts isOver18Page): an attribute on the thread's
    // own <shreddit-post>, read by presence, or an element anywhere whose tag
    // name holds one of these, whole or in part. An added name reads more pages
    // as the over-18 page, so more comments whose page says nothing are read
    // only every 6 hours, or once a day signed out where no one was seen to see
    // them, with no warning and their removals told that late.
    over18PostAttributes: string[]
    over18PageTags: string[]
    // The page Reddit puts in place of every page of a community that keeps
    // its reader out: private, quarantined or for Premium members (parse_html/
    // new.ts isClosedCommunityPage). An element whose tag name holds one of
    // these, whole or in part. An added name reads more pages as that one, of
    // posts too, with what an added over-18 name does.
    closedCommunityTags: string[]
}
export interface RemovalMark {
    name: string
    values: string[]
}

const DEFAULT_MARKUP_CONFIG: MarkupConfig = {
    commentIdAttributes: ['thingId', 'thing-id'],
    postIdAttributes: ['id'],
    postBannerSlots: ['post-removed-banner'],
    commentButtonSlots: ['comment-share'],
    postButtonSlots: ['action-row-whitespace'],
    commentTextSlots: ['comment'],
    authorDeletedAttributes: ['is-comment-deleted'],
    commentPostAttributes: ['postId'],
    commentPermalinkAttributes: ['permalink'],
    collapsedAttributes: ['collapsed'],
    // The contest-mode saves (12-19): on every comment's action row, with
    // is-score-hidden
    contestModeAttributes: ['is-contest-mode'],
    redditRemovalClasses: ['admin_takedown'],
    // The moderator round's saves (12-04): new reddit's verdict on a comment a
    // moderator removed, on its element and its action row, and old reddit's
    // class on its .thing; MOD_APPROVED and the empty value never match
    removalMarks: [{ name: 'moderation-verdict', values: ['MOD_REMOVED'] }],
    removalClasses: ['spam'],
    // New reddit's moderator menus, old reddit's things
    moderatorViewAttributes: ['mod-mode', 'data-can-ban'],
    // #siteTable, and the footer's <p class="bottommenu debuginfo">
    listingTableIds: ['siteTable'],
    renderLineClasses: ['debuginfo'],
    // <shreddit-profile-comment comment-id>, its overflow menu's author-name,
    // and <div id="-post-rtjson-content">
    profileCommentTags: ['shreddit-profile-comment'],
    profileCommentIdAttributes: ['comment-id'],
    profileAuthorAttributes: ['author-name'],
    profileWordsIds: ['-post-rtjson-content'],
    // The ten copies the Wayback Machine has of it (August 2025 to March
    // 2026): nsfw on each, <xpromo-nsfw-blocking-container> on four of 2025's
    over18PostAttributes: ['nsfw'],
    over18PageTags: ['nsfw-blocking'],
    // <guard-community-modal>, on each of its copies there, January 2024 to
    // December 2026
    closedCommunityTags: ['guard-community'],
}

// Each list's name in the feed
const FEED_NAMES: Record<keyof MarkupConfig, string> = {
    commentIdAttributes: 'comment_id_attributes',
    postIdAttributes: 'post_id_attributes',
    postBannerSlots: 'post_banner_slots',
    commentButtonSlots: 'comment_button_slots',
    postButtonSlots: 'post_button_slots',
    commentTextSlots: 'comment_text_slots',
    authorDeletedAttributes: 'author_deleted_attributes',
    commentPostAttributes: 'comment_post_attributes',
    commentPermalinkAttributes: 'comment_permalink_attributes',
    collapsedAttributes: 'collapsed_attributes',
    contestModeAttributes: 'contest_mode_attributes',
    redditRemovalClasses: 'reddit_removal_classes',
    removalMarks: 'removal_marks',
    removalClasses: 'removal_classes',
    moderatorViewAttributes: 'moderator_view_attributes',
    listingTableIds: 'listing_table_ids',
    renderLineClasses: 'render_line_classes',
    profileCommentTags: 'profile_comment_tags',
    profileCommentIdAttributes: 'profile_comment_id_attributes',
    profileAuthorAttributes: 'profile_author_attributes',
    profileWordsIds: 'profile_words_ids',
    over18PostAttributes: 'over18_post_attributes',
    over18PageTags: 'over18_page_tags',
    closedCommunityTags: 'closed_community_tags',
}
// The lists of names; removalMarks, whose entries carry values, is merged apart
type NameField = Exclude<keyof MarkupConfig, 'removalMarks'>
const FIELDS = (Object.keys(FEED_NAMES) as (keyof MarkupConfig)[]).filter(
    (field): field is NameField => field !== 'removalMarks',
)

const ATTRIBUTE_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/
// A class name, or a value that marks a removal: letters, digits, _ and -, up
// to 40 characters
const CLASS_NAME = /^[A-Za-z0-9_-]{1,40}$/
const PATTERNS: Partial<Record<NameField, RegExp>> = {
    redditRemovalClasses: CLASS_NAME,
    removalClasses: CLASS_NAME,
    listingTableIds: CLASS_NAME,
    renderLineClasses: CLASS_NAME,
    profileWordsIds: CLASS_NAME,
}
const MAX_NAMES = 8

// The built-in marks with the feed's: a feed entry for an attribute already
// listed adds its values to that entry's and never replaces them, and one for
// a new attribute comes first, as the other lists' names do
const withMarks = (fed: RemovalMark[]): RemovalMark[] => {
    const builtIn = DEFAULT_MARKUP_CONFIG.removalMarks
    // Only the built-in list matches by presence
    const extra = fed.filter(entry => entry.values.length)
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
    return [
        ...extra.filter(entry => !builtIn.some(mark => same(mark.name, entry.name))),
        ...builtIn.map(mark => {
            const added = extra.filter(entry => same(entry.name, mark.name)).flatMap(entry => entry.values)
            return { name: mark.name, values: [...new Set([...mark.values, ...added])] }
        }),
    ]
}

const withDefaults = (partial: Partial<MarkupConfig>): MarkupConfig => ({
    ...(Object.fromEntries(
        FIELDS.map(field => {
            const extra = partial[field] || []
            return [field, [...extra, ...DEFAULT_MARKUP_CONFIG[field].filter(name => !extra.includes(name))]]
        }),
    ) as Omit<MarkupConfig, 'removalMarks'>),
    removalMarks: withMarks(partial.removalMarks || []),
})

// The feed's removal marks: each an attribute name with the values that mean
// removed, every one matched exactly. A feed adds values only: an entry with
// no well-formed value is dropped whole, never read as presence, and entries
// naming one attribute are one entry.
const sanitizeMarks = (raw: unknown): RemovalMark[] => {
    if (!Array.isArray(raw)) return []
    const marks: RemovalMark[] = []
    for (const entry of raw) {
        const name = entry?.name
        if (typeof name !== 'string' || !ATTRIBUTE_NAME.test(name)) continue
        const values = sanitizeNameList(entry.values, CLASS_NAME, MAX_NAMES)
        if (!values.length) continue
        const listed = marks.find(mark => mark.name.toLowerCase() === name.toLowerCase())
        if (listed) listed.values = [...new Set([...listed.values, ...values])].slice(0, MAX_NAMES)
        else if (marks.length < MAX_NAMES) marks.push({ name, values })
    }
    return marks
}

let current: MarkupConfig = withDefaults({})

export const getMarkupConfig = (): MarkupConfig => current

// Accepts the feed's untrusted object; anything malformed is ignored field by
// field. Stored in camelCase.
export const sanitizeMarkupConfig = (raw: any): Partial<MarkupConfig> => {
    const out: Partial<MarkupConfig> = {}
    if (raw && typeof raw === 'object') {
        for (const field of FIELDS) {
            const names = sanitizeNameList(
                raw[FEED_NAMES[field]] ?? raw[field],
                PATTERNS[field] || ATTRIBUTE_NAME,
                MAX_NAMES,
            )
            if (names.length) out[field] = names
        }
        const marks = sanitizeMarks(raw[FEED_NAMES.removalMarks] ?? raw.removalMarks)
        if (marks.length) out.removalMarks = marks
    }
    return out
}

export const setMarkupConfig = (partial: Partial<MarkupConfig>) => {
    current = withDefaults(partial)
}
