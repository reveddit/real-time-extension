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
    // Classes on old reddit's words box (.usertext-body) that mark Reddit's own
    // removal of the words, which no author can type (comment-dom.ts
    // oldRedditMark). An added class marks more comments as Reddit's removal,
    // which the same remote switch stops.
    redditRemovalClasses: string[]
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
    redditRemovalClasses: ['admin_takedown'],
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
    redditRemovalClasses: 'reddit_removal_classes',
}
const FIELDS = Object.keys(FEED_NAMES) as (keyof MarkupConfig)[]

const ATTRIBUTE_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/
// A class name: letters, digits, _ and -, up to 40 characters
const CLASS_NAME = /^[A-Za-z0-9_-]{1,40}$/
const PATTERNS: Partial<Record<keyof MarkupConfig, RegExp>> = { redditRemovalClasses: CLASS_NAME }

const withDefaults = (partial: Partial<MarkupConfig>): MarkupConfig =>
    Object.fromEntries(
        FIELDS.map(field => {
            const extra = partial[field] || []
            return [field, [...extra, ...DEFAULT_MARKUP_CONFIG[field].filter(name => !extra.includes(name))]]
        }),
    ) as unknown as MarkupConfig

let current: MarkupConfig = withDefaults({})

export const getMarkupConfig = (): MarkupConfig => current

// Accepts the feed's untrusted object; anything malformed is ignored field by
// field. Stored in camelCase.
export const sanitizeMarkupConfig = (raw: any): Partial<MarkupConfig> => {
    const out: Partial<MarkupConfig> = {}
    if (raw && typeof raw === 'object') {
        for (const field of FIELDS) {
            const names = sanitizeNameList(raw[FEED_NAMES[field]] ?? raw[field], PATTERNS[field] || ATTRIBUTE_NAME, 8)
            if (names.length) out[field] = names
        }
    }
    return out
}

export const setMarkupConfig = (partial: Partial<MarkupConfig>) => {
    current = withDefaults(partial)
}
