// Parser for logged-out www.reddit.com (Shreddit) profile pages.
//
// Reddit is deprecating unauthenticated old.reddit.com and .json access. The only
// remaining public view of a user's content is the server-rendered HTML on
// www.reddit.com. Removal detection works by comparing the authenticated view
// (all the user's items) against this public view: items missing from the public
// profile are removed. Removed items do not appear with an "[removed]" marker —
// they are simply absent.
//
// Only item IDs are load-bearing here. Bodies, scores, and permalinks for the
// user's own items come from the authenticated view, so parsing failures on
// those fields must never break detection. String/regex extraction (rather than
// a DOM parser) keeps this module free of dependencies, so it runs in vitest as-is.
//
// Page structure (verified live 2026-07-01; reddit.md, Logged-out views, has
// the paging and the empty state):
// - items carry thing-id="t1_xxx" / thing-id="t3_xxx" attributes
// - a post card is also <shreddit-post id="t3_xxx" author="…">, which in the
//   second profile feed (view-context="ProfileFeed2", 2026-11-17) is the only
//   place its id is
// - <shreddit-comment-action-row comment-id="t1_xxx" score="91" permalink="...">
// - <shreddit-feed-load-more-observer cursor="base64(lastThingId)">
// - further pages come from the partial endpoints in buildPartialUrl

import { newReddit, isRateLimitError } from './common'
import { getChallengeConfig } from '../challenge-config'
import { getMarkupConfig, RemovalMark } from '../markup-config'
import {
    DELETED_AUTHOR,
    getFullIDsFromPath,
    isErasedText,
    isModeratorTitleStandIn,
    isRedditRemovalText,
    isTitleStandIn,
    utcMs,
    VIEWER_BLOCKED,
} from '../common'
import { CheckVerdict, EDITED_UNTIMED, EDIT_UNSHOWN, NOT_EDITED } from '../archive-messages'
import { isLoginWallMessage } from '../login-wall-config'

interface PublicItem {
    name: string
    author: string
    score?: number
    permalink?: string
}

export interface PublicProfileData {
    items: Map<string, PublicItem>
    // True only if every fetched page was recognizably a profile page (had items
    // or the explicit empty state). False means breakage (challenge page, HTML
    // change, outage) — callers must NOT interpret 0 items as "all removed".
    valid: boolean
    // True when the whole profile is publicly empty (both tabs show the empty
    // state). With authenticated items present, this is the shadowban signature.
    emptyProfile: boolean
    // Coverage floors per item type: an id is covered by the paginated window iff
    // fullnameValue(id) >= floor. 0 means the tab was enumerated to its end.
    // Items below the floor were never reachable this cycle — their status is
    // unknown and they must be omitted from results, not marked removed/approved.
    coverage: { t1: number; t3: number }
    error?: string
    // Why pagination ended early, when a page past the first failed. The
    // lookup stays valid with the coverage reached.
    paginationStopped?: string
    // Both tabs answered 404, or with the page of an account that's gone
    // (isGoneAccountPage): logged out, the account doesn't exist
    missing?: boolean
    // A tab landed on reddit's login page (login-wall-config.ts)
    loginWall?: boolean
    // A tab's page came back but couldn't be read (fetchFirstPage's "page
    // unrecognized"): an answer from reddit, not a refusal
    unreadable?: boolean
    // The kind whose tab couldn't be read while the other tab was: the lookup
    // stands, and that kind's coverage floor is Infinity, so none of its
    // items is judged
    unreadableKind?: 't1' | 't3'
    // The kinds whose tab the owner hides from logged-out visitors: none of
    // their items is listed, so absence says nothing, and each item is
    // checked on its own page
    hidden?: { t1: boolean; t3: boolean }
}

// Fetching is delegated so www-fetcher.ts can choose the route, a www.reddit.com
// tab's content script or the background worker (reddit.md, Fetch paths). Must
// resolve to the response body text; must reject or throw on network/HTTP failure. accept
// says whether a page is one the caller can read: the fetcher counts any other
// page (the front page served in place of a permalink, a shell, a challenge
// shape the solver doesn't know) as its route being refused, and tries the
// next route.
export type FetchHtml = (url: string, accept?: (html: string) => boolean) => Promise<string>

const THING_ID_REGEX = /\bthing-id="(t[13]_[a-z0-9]+)"/g
// (?![\w-]) as in COMMENT_TAG_REGEX: <shreddit-post-overflow-menu> and
// <shreddit-post-flair> match a bare \b, and on the front page the first
// match is an ad's overflow menu.
const POST_TAG_REGEX = /<shreddit-post(?![\w-])([^>]*)>/g
const POST_FULLNAME_REGEX = /^t3_[a-z0-9]+$/
const ACTION_ROW_REGEX = /<shreddit-comment-action-row\b([^>]*)>/g
const CURSOR_REGEX = /<shreddit-feed-load-more-observer\b[^>]*\bcursor="([^"]+)"/g
// A tab can page with only its load-after partial, no observer (a posts tab,
// 2026-10-26); its after= is the same cursor
const LOAD_AFTER_REGEX = /<faceplate-partial\b[^>]*\bslot="load-after"[^>]*\bsrc="[^"]*?[?&;]after=([^&"]+)/g
const ATTR_REGEX = /([\w-]+)="([^"]*)"/g
// Apostrophe in "doesn't" may be ', ’, or an HTML entity depending on encoding
const EMPTY_STATE_REGEX = /have any (posts|comments) yet/i
// A tab its owner hid from logged-out visitors, in the feed where the empty
// state goes: "u/x likes to keep their comments hidden, but check out their
// stats to learn more about them." (verified 2026-10-26; the owner and
// logged-in visitors still see the items)
const HIDDEN_STATE_REGEX = /likes to keep their (posts|comments) hidden/i
// The page in place of an account's that others can't see: "suspended", with a 404
// (Wayback, 2025-07-03), or "banned", with a 200 (2025-12-03), of one suspended for
// good. The title's id tells it from the same words in a profile.
const GONE_ACCOUNT_REGEX = /id="shreddit-forbidden-title"[^>]*>\s*This account has been (?:suspended|banned)/i
export const isGoneAccountPage = (html: string): boolean => GONE_ACCOUNT_REGEX.test(html)
const CHALLENGE_REGEX = /js_challenge/
// The captcha interstitial is a 200 titled "Reddit - Prove your humanity".
// The page's first <title> must be exactly that, so neither a post titled
// with the phrase nor a <title> further down (an SVG's) counts.
const FIRST_TITLE_REGEX = /<title[^>]*>([^<]*)<\/title>/i
const CAPTCHA_TITLE_REGEX = /^\s*(?:Reddit\s*-\s*)?Prove your humanity\s*$/i

export const isCaptchaPage = (html: string): boolean => {
    const title = html.match(FIRST_TITLE_REGEX)
    return Boolean(title && CAPTCHA_TITLE_REGEX.test(title[1]))
}

export const fullnameValue = (fullname: string): number => parseInt(fullname.split('_')[1], 36)

// An attribute's value, own properties only, since a configured name like
// 'constructor' would otherwise read Object's
export const ownAttr = (attrs: Record<string, string>, name: string): string | undefined =>
    Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : undefined

// Whether an element carries this id under any of the attribute names the
// markup config lists. Any name, not the first one present: a feed-added name
// can hold some other value on the same element.
const hasId = (attrs: Record<string, string>, names: string[], id: string): boolean =>
    names.some(name => ownAttr(attrs, name) === id)

const parseAttrs = (tagAttrs: string): Record<string, string> => {
    const attrs: Record<string, string> = {}
    for (const a of tagAttrs.matchAll(ATTR_REGEX)) {
        attrs[a[1]] = a[2]
    }
    return attrs
}

const TAB_CONFIG = {
    comments: { path: 'comments', partialFeed: 'profile_comments-more-posts', typePrefix: 't1_' },
    posts: { path: 'submitted', partialFeed: 'profile_posts-more-posts', typePrefix: 't3_' },
} as const
type TabName = keyof typeof TAB_CONFIG

// t: the time sort=top or controversial goes over, as the site's own menu names it
export const buildTabUrl = (username: string, tab: TabName, sort = 'new', t = ''): string =>
    `${newReddit}/user/${encodeURIComponent(username)}/${TAB_CONFIG[tab].path}/?sort=${sort}${t && `&t=${t}`}`

// A feed's address names its t in capitals (saved community pages, 2026-12)
export const buildPartialUrl = (username: string, tab: TabName, cursor: string, sort = 'new', t = ''): string =>
    `${newReddit}/svc/shreddit/profiles/${TAB_CONFIG[tab].partialFeed}/${sort}/` +
    `?sort=${sort}${t && `&t=${t.toUpperCase()}`}&after=${encodeURIComponent(cursor)}` +
    `&name=${encodeURIComponent(username)}&feedLength=8`

interface ParsedPage {
    ids: string[]
    rows: Map<string, { score?: number; permalink?: string }>
    cursor: string | null
    emptyState: boolean
    // The tab is hidden from logged-out visitors (HIDDEN_STATE_REGEX)
    hidden: boolean
    // The account is gone (isGoneAccountPage)
    gone: boolean
    hasItems: boolean
}

// owner is the profile's username, without which a post card's own id isn't read
export const parseProfileHtml = (html: string, typePrefix: string, owner?: string): ParsedPage => {
    const seen = new Set<string>()
    const ids: string[] = []
    const addId = (id: string) => {
        // The comments tab can also carry the parent posts' ids (and vice versa);
        // only ids of the tab's own type count toward its item list and coverage.
        if (id.startsWith(typePrefix) && !seen.has(id)) {
            seen.add(id)
            ids.push(id)
        }
    }
    for (const m of html.matchAll(THING_ID_REGEX)) {
        addId(m[1])
    }
    // The second profile feed's post cards have no thing-id, only their own
    // id. The owner's cards alone count: another author's older post shown
    // inside one would lower the floor, and the owner's items above it would
    // read as removed.
    if (owner !== undefined) {
        const { postIdAttributes } = getMarkupConfig()
        for (const m of html.matchAll(POST_TAG_REGEX)) {
            const attrs = parseAttrs(m[1])
            if (attrs['author']?.toLowerCase() !== owner.toLowerCase()) {
                continue
            }
            for (const name of postIdAttributes) {
                const id = ownAttr(attrs, name)
                if (id !== undefined && POST_FULLNAME_REGEX.test(id)) {
                    addId(id)
                }
            }
        }
    }
    const rows = new Map<string, { score?: number; permalink?: string }>()
    for (const m of html.matchAll(ACTION_ROW_REGEX)) {
        const attrs: Record<string, string> = {}
        for (const a of m[1].matchAll(ATTR_REGEX)) {
            attrs[a[1]] = a[2]
        }
        const id = attrs['comment-id']
        if (id) {
            addId(id)
            rows.set(id, {
                ...(attrs['score'] !== undefined && attrs['score'] !== '' && { score: Number(attrs['score']) }),
                ...(attrs['permalink'] && { permalink: attrs['permalink'] }),
            })
        }
    }
    return {
        ids,
        rows,
        cursor: pageCursor(html),
        emptyState: EMPTY_STATE_REGEX.test(html),
        hidden: HIDDEN_STATE_REGEX.test(html),
        gone: isGoneAccountPage(html),
        hasItems: ids.length > 0,
    }
}

// Where a tab's next batch starts, null at its end: the last load-more
// observer's cursor, or with none, the last load-after partial's after=
export const pageCursor = (html: string): string | null => {
    let cursors = [...html.matchAll(CURSOR_REGEX)].map(m => m[1])
    if (!cursors.length) {
        cursors = [...html.matchAll(LOAD_AFTER_REGEX)].flatMap(m => {
            try {
                return [decodeURIComponent(m[1])]
            } catch {
                return []
            }
        })
    }
    return cursors.length ? cursors[cursors.length - 1] : null
}

// ---------------------------------------------------------------------------
// Individual post-page classification.
//
// "Present in the profile feed" is NOT a reliable liveness signal for posts the
// way it is for comments: held and spam-removed posts linger in the author's
// public feed. The post's own logged-out page tells the truth via banner text
// inside the <shreddit-post> element (reddit.md, Logged-out views and Item pages).
//
// Only the requested post's own element decides, or with none, the post's link
// that the page sends a browser on to (removalInLink). Reddit has served its
// front page in place of a permalink, and its feed items would read as 'live'.
// Thread pages carry no canonical link to compare, so the element's id is the
// check.
// ---------------------------------------------------------------------------

export type PostPageStatus = 'live' | 'held' | 'removed' | 'unknown'
interface PostPageResult {
    status: PostPageStatus
    // The post carries reddit's banner. The status reads English wording, which
    // monitoring's fetches ask for; a page in the visitor's language has the
    // banner in that language.
    banner?: boolean
    author?: string
    title?: string
    created_utc?: number
    subreddit?: string
}

// Read only from the post's banner (classifyPostPage), never the author's
// words. Logged out, a post moderators removed and one held for review both say
// "Post is awaiting moderator approval." (verified 2026-10-26).
const POST_HELD_REGEX = /awaiting moderator approval/i
const POST_REMOVED_REGEX = /\b(removed|deleted)\b|spam filters?|banned from this community|community is private/i

export const buildPostPageUrl = (postId: string): string => `${newReddit}/comments/${postId.replace(/^t3_/, '')}/`

// postId is the fullname (t3_…), the form the element's id attribute carries
export const classifyPostPage = (html: string, postId: string): PostPageResult => {
    const { postIdAttributes } = getMarkupConfig()
    const postTag = [...html.matchAll(POST_TAG_REGEX)].find(m => hasId(parseAttrs(m[1]), postIdAttributes, postId))
    if (!postTag) {
        return { status: removalInLink(html, postId) ? 'removed' : 'unknown' }
    }
    const attrs = parseAttrs(postTag[1])
    const createdMs = attrs['created-timestamp'] ? Date.parse(attrs['created-timestamp']) : NaN
    const meta = {
        ...(attrs['author'] && { author: attrs['author'] }),
        ...(attrs['post-title'] && { title: attrs['post-title'] }),
        ...(Number.isFinite(createdMs) && { created_utc: Math.floor(createdMs / 1000) }),
        ...(attrs['subreddit-name'] && { subreddit: attrs['subreddit-name'] }),
    }
    // Search only the post's own banner. Comment text further down the page,
    // and the post's own title (its post-title attribute, its slot="title"
    // heading and that heading's aria-label) and body, are people's words: a
    // live post titled "Why was my post removed by moderators?" must not read
    // as removed. The banner renders in <div slot="post-removed-banner">
    // (verified 2026-10-26 on a held post's logged-out page).
    const start = postTag.index || 0
    const end = html.indexOf('</shreddit-post>', start)
    const postRegion = html.slice(start, end === -1 ? Math.min(html.length, start + 100000) : end)
    const bannerText = slotText(postRegion, getMarkupConfig().postBannerSlots).trim()
    const found = { ...meta, ...(bannerText && { banner: true }) }
    if (POST_HELD_REGEX.test(bannerText)) {
        return { status: 'held', ...found }
    }
    if (POST_REMOVED_REGEX.test(bannerText)) {
        return { status: 'removed', ...found }
    }
    // A banner in words these don't know is still a banner: it mustn't read live
    return { status: bannerText ? 'held' : 'live', ...found }
}

// The text of every element in html whose slot attribute is one of slots
const SLOT_TAG_REGEX = /<([a-z][\w-]*)\b[^>]*\sslot="([^"]+)"[^>]*>/gi
const slotText = (html: string, slots: string[]): string => {
    const parts: string[] = []
    for (const m of html.matchAll(SLOT_TAG_REGEX)) {
        if (slots.includes(m[2])) {
            parts.push(elementInner(html, (m.index || 0) + m[0].length, m[1]).replace(/<[^>]*>/g, ' '))
        }
    }
    return parts.join(' ')
}

// The markup from `from` (just past an element's start tag) to its matching
// end tag, counting nested elements of the same name
export const elementInner = (html: string, from: number, tag: string): string => {
    const tagRegex = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi')
    tagRegex.lastIndex = from
    let depth = 1
    for (let m = tagRegex.exec(html); m; m = tagRegex.exec(html)) {
        depth += m[1] ? -1 : 1
        if (depth === 0) {
            return html.slice(from, m.index)
        }
    }
    return html.slice(from)
}

// ---------------------------------------------------------------------------
// Individual comment-page classification.
//
// The public profile feed omits items from subreddits the user hid from their
// profile, so feed absence no longer proves a comment was removed. The
// comment's own logged-out permalink page is authoritative: a live comment is a
// <shreddit-comment thingId= author=>, a removed one without replies is absent,
// and one kept for its replies has author="[deleted]" (reddit.md, Item pages,
// verified 2026-07-20).
// ---------------------------------------------------------------------------

type CommentPageStatus = 'live' | 'removed' | 'unknown'

export const buildCommentPageUrl = (commentId: string, linkId: string): string =>
    `${newReddit}/comments/${linkId.replace(/^t3_/, '')}/comment/${commentId.replace(/^t1_/, '')}/`

// A permalink in the form the site answers. A post in a user's profile has
// the API permalink /r/u_<name>/comments/<post>/<slug>/, which the site 301s
// to /user/<name>/comments/<post>/<slug>/. A cookie-less background fetch
// can't follow that: the redirect drops the solved challenge and lands on a
// new one, while the /user/ form answers the solve with the page (verified
// live 2026-10-28). Community names can't start with u_.
export const sitePermalink = (permalink: string): string => permalink.replace(/^\/r\/u_([^/]+)\//, '/user/$1/')

// Subreddit and post of a thread permalink, in the API's form
// (/r/<sub>/comments/<post>/<slug>/<comment>/) and the site's
// (/r/<sub>/comments/<post>/comment/<comment>/)
const THREAD_PERMALINK_REGEX = /^\/r\/([^/]+)\/comments\/([^/]+)\//

// The comment's own page in the form the site links to, which gets neither the
// API form's redirect-only shell nor buildCommentPageUrl's 301 (reddit.md, Item
// pages, 2026-10-17). On a profile post it's the /user/ form (sitePermalink).
export const buildCommentThreadUrl = (permalink: string, commentId: string): string | null => {
    const m = permalink.match(THREAD_PERMALINK_REGEX)
    if (!m) {
        return null
    }
    return newReddit + sitePermalink(`/r/${m[1]}/comments/${m[2]}/comment/${commentId.replace(/^t1_/, '')}/`)
}

// The /svc partial is the XHR route the site itself lazy-loads comment trees
// with. Verified live 2026-08-17 (logged-out, clean client: 200, no redirect,
// no challenge): a live comment renders <shreddit-comment thingId= author=>,
// a removed one returns the tree scaffold without the comment element — the
// exact signals classifyCommentPage already reads on full pages. Because the
// route is XHR-native (Sec-Fetch-Dest: empty is normal there, and walling it
// would break Reddit's own logged-in clients), it may stay readable for
// clients whose full permalink pages are walled (issue #14: front page or
// captcha served instead). Needs the subreddit, so it requires a permalink.
export const buildCommentPartialUrl = (permalink: string, commentId: string): string | null => {
    const m = permalink.match(THREAD_PERMALINK_REGEX)
    if (!m) {
        return null
    }
    return `${newReddit}/svc/shreddit/comments/r/${m[1]}/${m[2]}/${commentId.replace(/^t1_/, '')}?render-mode=partial`
}

// (?![\w-]) so this can't match <shreddit-comment-tree ...>, which carries the
// focal comment's thingId even when that comment is removed (verified live).
const COMMENT_TAG_REGEX = /<shreddit-comment(?![\w-])([^>]*)>/g
// That thingId is what says a page or /svc partial was served for the
// requested comment (partial verified 2026-10-17), so a missing comment
// counts only where it matches. The front page has no comment tree, and no
// thread page or partial carries a canonical link to compare (reddit.md, Item
// pages, 2026-10-17).
const COMMENT_TREE_TAG_REGEX = /<shreddit-comment-tree(?![\w-])([^>]*)>/g
// Whether any thread scaffolding rendered, for the diagnostic line. It doesn't
// say which page: the front page's feed items match it too.
const COMMENT_PAGE_VALID_REGEX = /<shreddit-comment-tree\b|<shreddit-post\b/

// scaffoldAbsence: what the comment's own thread lacking it means.
// 'removed' (default) is the ordinary reading; 'unknown' is the remote
// safety valve for a markup rename (MECHANISM_ABSENT_UNVERIFIED_UNKNOWN).
export const classifyCommentPage = (
    html: string,
    commentId: string,
    scaffoldAbsence: 'removed' | 'unknown' = 'removed',
): CommentPageStatus => {
    // Comment pages use thingId=, profile feeds thing-id=; the news feed can
    // add names (markup-config.ts)
    const { commentIdAttributes } = getMarkupConfig()
    for (const m of html.matchAll(COMMENT_TAG_REGEX)) {
        const attrs = parseAttrs(m[1])
        if (hasId(attrs, commentIdAttributes, commentId)) {
            const author = attrs['author']
            if (!author) {
                // Element matched but no author attribute: SSR structure changed.
                // Unknown (not removed) so a markup change can't fire false alerts.
                return 'unknown'
            }
            // No real username starts with '[' — same signal isRemovedComment
            // relies on, language-indifferent.
            return author.startsWith('[') ? 'removed' : 'live'
        }
    }
    const servedForComment = [...html.matchAll(COMMENT_TREE_TAG_REGEX)].some(m =>
        hasId(parseAttrs(m[1]), commentIdAttributes, commentId),
    )
    return servedForComment ? scaffoldAbsence : 'unknown'
}

// Whether a page has an element whose tag name holds one of these parts
const hasElement = (html: string, parts: string[]): boolean =>
    parts.some(part => new RegExp(`<[\\w-]*${part}`, 'i').test(html))

// Whether a page that says nothing of a comment is Reddit's over-18 page, which
// a signed-out reader gets in place of an NSFW thread's and which never will
// say. It's the thread's own post, by its id, marked nsfw, with no comment tree
// (the Wayback Machine's ten copies, August 2025 to March 2026), or shows the
// element four of those name for it, with or without the post. A page with a
// tree isn't it: Reddit let its reader in, as it does on some NSFW threads (a
// copy of August 2026), so a comment missing there isn't the gate's doing. By
// tags and attributes alone, never by words, which anyone can write.
export const isOver18Page = (html: string, postId: string): boolean => {
    const { postIdAttributes, over18PostAttributes, over18PageTags } = getMarkupConfig()
    if (html.search(COMMENT_TREE_TAG_REGEX) >= 0) return false
    return (
        [...html.matchAll(POST_TAG_REGEX)].some(
            m =>
                hasId(parseAttrs(m[1]), postIdAttributes, postId) &&
                over18PostAttributes.some(name => hasBareAttr(m[1], name)),
        ) || hasElement(html, over18PageTags)
    )
}

// Whether it's the page Reddit puts in place of every page of a community that
// keeps its reader out, a post's own page too: a private one, a quarantined one
// or one for Premium members, which never will say either. By its element,
// with no comment tree beside it, as on the Wayback Machine's copies of all
// three (January 2024 to December 2026, answered 200 since June 2025); no saved
// page of a thread or a profile has it.
export const isClosedCommunityPage = (html: string): boolean =>
    html.search(COMMENT_TREE_TAG_REGEX) < 0 && hasElement(html, getMarkupConfig().closedCommunityTags)

// ---------------------------------------------------------------------------
// Whether others see a comment collapsed (folded) in its thread
// (collapse-check.ts).
//
// Reddit marks it only where the comment sits among others: in its thread, or
// on the page opened at the comment it replies to. A page opened at the comment
// itself shows it open whatever its state, and so does its /svc fragment
// (reddit.md, Collapsed comments, 2026-12-16). The mark is a bare attribute
// with no reason given, the same one a comment folded for a low score carries,
// so only the score tells the two apart.
// ---------------------------------------------------------------------------

// A thread's comments newest first, as the site's own sort menu loads them;
// with at, the page opened at that comment. A post on a profile, whose API
// permalink is /r/u_<name>/, has the /user/ form there (sitePermalink).
export const buildNewestPartialUrl = (permalink: string, at = ''): string | null => {
    const m = permalink.match(THREAD_PERMALINK_REGEX)
    if (!m) {
        return null
    }
    const thread = sitePermalink(`/r/${m[1]}/${m[2]}`)
    const opened = at ? `/${at.replace(/^t1_/, '')}` : ''
    return `${newReddit}/svc/shreddit/comments${thread}${opened}?sort=new&render-mode=partial`
}

// 'low': folded at a score of 0 or less, as Reddit does with any comment.
// 'unknown': the page asked for, which doesn't say: the comment isn't on it, or
// its fold means something else, or can't be told from one for votes, as in a
// contest-mode thread. 'unreadable': some other page.
export type CollapseRead = 'collapsed' | 'low' | 'open' | 'unknown' | 'unreadable'

// Other people's comments that must all be folded before a page is taken to
// fold every comment, whoever wrote it
const FOLDS_ALL_MIN = 3

// What a page from buildNewestPartialUrl says of the author's comments in ids,
// all of them on the post postId and, with at, replies to it
// The tree names its post, and the comment it was opened at if there's one.
// By their values, so that renaming either attribute changes nothing.
const isTreeOf = (html: string, postId: string, at: string): boolean =>
    [...html.matchAll(COMMENT_TREE_TAG_REGEX)].some(m => {
        const values = Object.values(parseAttrs(m[1]))
        return values.includes(postId) && (values.find(value => /^t1_[a-z0-9]+$/.test(value)) || '') === at
    })

export const readCollapses = (
    html: string,
    { postId, at = '', author, ids }: { postId: string; at?: string; author: string; ids: string[] },
): Record<string, CollapseRead> => {
    const { commentIdAttributes, collapsedAttributes, contestModeAttributes } = getMarkupConfig()
    const name = author.toLowerCase()
    const reads: Record<string, CollapseRead> = {}
    const isAskedFor = isTreeOf(html, postId, at)
    const comments = [...html.matchAll(COMMENT_TAG_REGEX)].map(m => {
        const attrs = lowercaseAttrs(m[1])
        return {
            ids: commentIdAttributes.map(attribute => ownAttr(attrs, attribute.toLowerCase())),
            author: (attrs.author || '').toLowerCase(),
            // NaN when the page gives none
            score: parseInt(attrs.score, 10),
            folded: collapsedAttributes.some(
                attribute => hasBareAttr(m[1], attribute) && ownAttr(attrs, attribute.toLowerCase()) !== 'false',
            ),
        }
    })
    // A page that folds everyone's ordinary comments says nothing about this
    // one. AutoModerator's pinned comment is folded on many threads, and the
    // comment a page is opened at never is. Nor does a moderator's view, which
    // folds the comments that were removed.
    const others = comments.filter(
        comment =>
            comment.score > 0 &&
            ![name, 'automoderator', ''].includes(comment.author) &&
            !comment.author.startsWith('[') &&
            !comment.ids.includes(at),
    )
    const foldsAll = others.length >= FOLDS_ALL_MIN && others.every(comment => comment.folded)
    // Contest mode shows every comment's score as 1 and shuffles the comments
    // (the saves of 12-19), so a fold there may be one for votes, which 'low'
    // tells apart only by the score. It's the thread's, marked on each
    // comment's action row.
    const contestMode = [...html.matchAll(ACTION_ROW_TAG_REGEX)].some(row =>
        contestModeAttributes.some(attribute => hasBareAttr(row[1], attribute)),
    )
    for (const id of ids) {
        const own = comments.find(comment => comment.ids.includes(id))
        if (!isAskedFor) reads[id] = 'unreadable'
        else if (!own || own.author !== name) reads[id] = 'unknown'
        else if (!own.folded) reads[id] = 'open'
        else if (foldsAll || contestMode || isModeratorView(html)) reads[id] = 'unknown'
        else reads[id] = own.score <= 0 ? 'low' : 'collapsed'
    }
    return reads
}

// What a comment's own page says of it, for the personal archive's check
// (archive-check.ts). The same reading as a thread page's (archive-page.ts,
// comment-dom.ts), from the page's HTML, since Chrome's worker has no DOM:
// - author [deleted] and marked as its author's deletion: deleted;
// - author [deleted], unmarked, with no words of its own before its first
//   reply, and still carrying its post and permalink: a moderator's removal;
// - a real author, never a name in brackets as "[unavailable]" is across a
//   block, with words of its own in its words slot, a picture alone too: live
//   (K1); with words an author's edit erased there ("[deleted]", "[removed]"
//   or Reddit's forms typed as words, or nothing but empty wrappers): deleted,
//   as a thread page drops such a copy;
// - a real author with no words slot at all, unmarked, its post and permalink
//   kept, and the box a tombstone's notice sits in: Reddit's own removal
//   ('reddit'), with the edit its row shows, for the edit rule
//   (archive-background.ts checkThread). Should Reddit rename the slot, a
//   live comment's words box still carries one, so nothing matches.
// Anything else is unknown: a page without the comment, a challenge, a gate or
// a login wall. Never removed from absence, unlike classifyCommentPage.
// A moderator's view (moderatorViewAttributes anywhere in the page, template
// markup included), where Reddit shows a removed comment whole, reads a mark
// that means removed as removed (removalMarks on the comment's element or its
// action row, old reddit's removalClasses on its .thing), an author's deletion
// as deleted, and anything else as unknown, never live (K2, "Checks signed
// in").
// A bare attribute (is-comment-deleted), or any attribute by its name,
// outside any quoted value
const QUOTED_VALUE_REGEX = /"[^"]*"/g
export const hasBareAttr = (tagAttrs: string, name: string): boolean =>
    new RegExp(`(?:^|\\s)${name.replace(/[^\w-]/g, '')}(?=[\\s=/]|$)`, 'i').test(
        tagAttrs.replace(QUOTED_VALUE_REGEX, '""'),
    )
// HTML's attribute names have no case: thingId, postId
export const lowercaseAttrs = (tagAttrs: string): Record<string, string> => {
    const attrs: Record<string, string> = {}
    for (const [name, value] of Object.entries(parseAttrs(tagAttrs))) attrs[name.toLowerCase()] = value
    return attrs
}
// Where a comment's own part ends: its first reply, or its end
const OWN_PART_END_REGEX = /<shreddit-comment(?![\w-])|<\/shreddit-comment>/
// What a comment's words slot holds, in its own part, as a thread page takes
// it (archive-page.ts): the first element of the first slot name the markup
// config lists that the part has, as a page's lookup finds it. Words of its
// own, a picture alone too; or what an author's edit erased, "[deleted]" or
// "[removed]" in any case or Reddit's forms typed as words (isErasedText), or
// nothing but empty wrappers and spaces, "&nbsp;" too; or "[unavailable]",
// across a block; or no slot at all.
type SlotWords = 'words' | 'erased' | 'blocked' | 'none'
const MEDIA_TAG_REGEX = /<(?!(?:div|span|p|br)\b)[a-z]/i
// Characters written as entities, read as a page's text reads them
const NAMED_ENTITIES: Record<string, string> = {
    nbsp: ' ',
    ensp: ' ',
    emsp: ' ',
    thinsp: ' ',
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
}
export const decodeEntities = (text: string) =>
    text.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|([a-z]+));/gi, (entity, hex, decimal, name) => {
        if (name) return NAMED_ENTITIES[name.toLowerCase()] ?? entity
        const code = hex ? parseInt(hex, 16) : parseInt(decimal, 10)
        return code <= 0x10ffff ? String.fromCodePoint(code) : entity
    })
// The markup in that slot: undefined where the part has none
export const slotMarkup = (own: string, slots: string[]): string | undefined => {
    for (const slot of slots) {
        const m = [...own.matchAll(SLOT_TAG_REGEX)].find(tag => tag[2] === slot)
        if (m) return elementInner(own, (m.index || 0) + m[0].length, m[1])
    }
    return undefined
}
const slotWords = (own: string, slots: string[]): SlotWords => {
    const markup = slotMarkup(own, slots)
    if (markup === undefined) return 'none'
    const inner = markup.replace(/<!--[\s\S]*?-->/g, '')
    const text = decodeEntities(inner.replace(/<[^>]*>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim()
    if (text === VIEWER_BLOCKED) return 'blocked'
    return (text ? isErasedText(text) : !MEDIA_TAG_REGEX.test(inner)) ? 'erased' : 'words'
}
// The box a tombstone's notice sits in, in a comment's own part: a div whose
// class holds the token md itself, read whole as a page's classList reads it
// (start-md and px-md, on other boxes of every live comment, are other
// classes), with no slot on that same element. A live comment's words box is
// a div.md too, carrying its slot (saves 50 and 51 of 12-04).
const DIV_TAG_REGEX = /<div(?![\w-])([^>]*)>/gi
const noticeBox = (own: string): RegExpMatchArray | undefined =>
    [...own.matchAll(DIV_TAG_REGEX)].find(
        m => !hasBareAttr(m[1], 'slot') && (ownAttr(lowercaseAttrs(m[1]), 'class') || '').split(/\s+/).includes('md'),
    )
// The edit a comment's row shows: Reddit's row (commentMeta) gives the time it
// was written, and after "Edited", in the page's language, a second time, when
// it was edited (19ruj4tanq31h, saves 50 and 51). A second time the page
// doesn't give is an edit at a time it doesn't say.
const TIMEAGO_TAG_REGEX = /<faceplate-timeago(?![\w-])([^>]*)>/gi
export const editOf = (own: string): number => {
    const meta = [...own.matchAll(SLOT_TAG_REGEX)].find(tag => tag[2] === 'commentMeta')
    if (!meta) return NOT_EDITED
    const row = elementInner(own, (meta.index || 0) + meta[0].length, meta[1])
    const edit = [...row.matchAll(TIMEAGO_TAG_REGEX)][1]
    if (!edit) return NOT_EDITED
    return utcMs(ownAttr(lowercaseAttrs(edit[1]), 'ts')) || EDITED_UNTIMED
}
// The verdict, and with 'reddit' the edit the comment's row shows (NOT_EDITED,
// its time, or EDITED_UNTIMED)
export interface OwnCommentRead {
    verdict: CheckVerdict
    edited?: number
}
// The comment's own tag and its own part: from the tag to its first reply
export interface OwnCommentTag {
    tagAttrs: string
    attrs: Record<string, string>
    own: string
}
const ownCommentTag = (html: string, commentId: string): OwnCommentTag | undefined => {
    const { commentIdAttributes } = getMarkupConfig()
    for (const m of html.matchAll(COMMENT_TAG_REGEX)) {
        const attrs = lowercaseAttrs(m[1])
        if (!commentIdAttributes.some(name => ownAttr(attrs, name.toLowerCase()) === commentId)) continue
        const rest = html.slice((m.index || 0) + m[0].length)
        const end = rest.search(OWN_PART_END_REGEX)
        return { tagAttrs: m[1], attrs, own: end < 0 ? rest : rest.slice(0, end) }
    }
    return undefined
}
// A comment's own words as text, as its own page shows them (profile-cards.ts
// wordsOnPage)
export const commentWords = (html: string, commentId: string): string =>
    squashText(slotText(ownCommentTag(html, commentId)?.own || '', getMarkupConfig().commentTextSlots))
export const readCommentTag = ({ tagAttrs, attrs, own }: OwnCommentTag): OwnCommentRead => {
    const markup = getMarkupConfig()
    const valueOf = (names: string[]) => names.map(name => ownAttr(attrs, name.toLowerCase())).find(Boolean)
    const author = ownAttr(attrs, 'author') || ''
    const markedDeleted = markup.authorDeletedAttributes.some(name => hasBareAttr(tagAttrs, name))
    // A tombstone's shape: unmarked, its post and permalink kept
    const tombstone =
        !markedDeleted && !!valueOf(markup.commentPostAttributes) && !!valueOf(markup.commentPermalinkAttributes)
    if (author !== DELETED_AUTHOR) {
        // No real author: "[unavailable]" across a block, or none
        if (!author || author.startsWith('[')) return { verdict: 'unknown' }
        const words = slotWords(own, markup.commentTextSlots)
        if (words === 'words') return { verdict: 'live' }
        if (words === 'erased') return { verdict: 'deleted' }
        return words === 'none' && tombstone && noticeBox(own)
            ? { verdict: 'reddit', edited: editOf(own) }
            : { verdict: 'unknown' }
    }
    if (markedDeleted) return { verdict: 'deleted' }
    if (!tombstone) return { verdict: 'unknown' }
    return { verdict: markup.commentTextSlots.some(slot => own.includes(`slot="${slot}"`)) ? 'unknown' : 'removed' }
}

// A moderator's view: any tag of the page, template markup included, carrying
// one of moderatorViewAttributes by name, outside any quoted value. Each place
// a name appears is read in the tag around it, if it sits inside one. The tag is
// cut out of the lower case too: "İ" is one letter longer there.
const OPEN_TAG_REGEX = /^<[a-z][\w-]*(\s[^>]*)$/i
export const isModeratorView = (html: string): boolean => {
    const lower = html.toLowerCase()
    for (const name of getMarkupConfig().moderatorViewAttributes.map(n => n.toLowerCase())) {
        for (let at = lower.indexOf(name); at >= 0; at = lower.indexOf(name, at + name.length)) {
            const open = lower.lastIndexOf('<', at)
            const close = lower.indexOf('>', at)
            if (open < 0 || close < 0 || lower.lastIndexOf('>', at) > open) continue
            const tag = OPEN_TAG_REGEX.exec(lower.slice(open, close))
            if (tag && hasBareAttr(tag[1], name)) return true
        }
    }
    return false
}
// A mark that means removed on one tag: one of its entry's values exactly, or,
// for a built-in entry with none, the attribute itself
const hasRemovalMark = (tagAttrs: string, marks: RemovalMark[]): boolean => {
    const attrs = lowercaseAttrs(tagAttrs)
    return marks.some(({ name, values }) => {
        if (!values.length) return hasBareAttr(tagAttrs, name)
        const value = ownAttr(attrs, name.toLowerCase())
        return value !== undefined && values.includes(value)
    })
}
// The comment's action row, drawn or still in its template, in its own part,
// by the comment's id
const ACTION_ROW_TAG_REGEX = /<shreddit-comment-action-row(?![\w-])([^>]*)>/gi
const markedRemoved = ({ tagAttrs, own }: OwnCommentTag, commentId: string): boolean => {
    const marks = getMarkupConfig().removalMarks
    if (hasRemovalMark(tagAttrs, marks)) return true
    return [...own.matchAll(ACTION_ROW_TAG_REGEX)].some(
        row => ownAttr(lowercaseAttrs(row[1]), 'comment-id') === commentId && hasRemovalMark(row[1], marks),
    )
}
// Old reddit's .thing for the comment, with a class that means removed. Its
// classes are read as a page reads them, entities decoded ("&#32;spam").
const OLD_THING_TAG_REGEX = /<div(?![\w-])([^>]*\sdata-fullname="([^"]*)"[^>]*)>/gi
const oldRedditMarkedRemoved = (html: string, commentId: string): boolean => {
    const removalClasses = getMarkupConfig().removalClasses
    for (const m of html.matchAll(OLD_THING_TAG_REGEX)) {
        if (m[2] !== commentId) continue
        const classes = decodeEntities(ownAttr(lowercaseAttrs(m[1]), 'class') || '').split(/\s+/)
        return classes.includes('thing') && removalClasses.some(name => classes.includes(name))
    }
    return false
}

// Whether a profile card marks its item removed, as a moderator's view of that
// item's own page does. card: its own tag's attributes, and all of its markup
export const cardMarkedRemoved = (tagAttrs: string, card: string, id: string): boolean =>
    markedRemoved({ tagAttrs, attrs: {}, own: card }, id) || oldRedditMarkedRemoved(card, id)

export const readOwnComment = (html: string, commentId: string): OwnCommentRead => {
    const tag = ownCommentTag(html, commentId)
    if (!isModeratorView(html)) return tag ? readCommentTag(tag) : { verdict: 'unknown' }
    if (tag ? markedRemoved(tag, commentId) : oldRedditMarkedRemoved(html, commentId)) return { verdict: 'removed' }
    return tag && readCommentTag(tag).verdict === 'deleted' ? { verdict: 'deleted' } : { verdict: 'unknown' }
}
export const ownCommentVerdict = (html: string, commentId: string): CheckVerdict =>
    readOwnComment(html, commentId).verdict

// Whether a comment's own page, which classifyCommentPage reads as live by its
// author's name, shows that Reddit took it down itself (readCommentTag's
// 'reddit'), for monitoring's checks (page-verify.ts). An alert hangs on it, so
// it asks more: that the notice names Reddit, as it does in any language, some
// of which inflect the name, since what else Reddit may put there, as for an
// account the reader blocked, isn't known; and that it's Reddit's own paragraph,
// one with a class, as each of the 54 notices saved is and none of the 1,721
// paragraphs people wrote. So should Reddit draw comments without a slot, one
// whose words name Reddit reads live.
const REDDITS_NOTICE_REGEX = /<p\s[^>]*\bclass="[^"]*"[^>]*>[^<]*\breddit(?!or)/i
export const isTakenDown = (tag: OwnCommentTag): boolean => {
    const box = readCommentTag(tag).verdict === 'reddit' ? noticeBox(tag.own) : undefined
    return !!box && REDDITS_NOTICE_REGEX.test(elementInner(tag.own, (box.index || 0) + box[0].length, 'div'))
}
export const isTakenDownPage = (html: string, commentId: string): boolean => {
    const tag = ownCommentTag(html, commentId)
    return !!tag && isTakenDown(tag)
}

// Whether the page opened at a comment, which readCollapses reads for a reply to
// it, shows the comment removed, by moderators or by Reddit (the short page saved
// 2026-12-27). Never its author's deletion, nor one that can't be told from it.
export const isParentRemoved = (html: string, postId: string, parentId: string): boolean =>
    isTreeOf(html, postId, parentId) &&
    (ownCommentVerdict(html, parentId) === 'removed' || isTakenDownPage(html, parentId))

// The end of a post's link, which Reddit makes from the title it shows: the
// letters and digits of any alphabet in it, an underscore for each space, and no
// more than 50 characters, a word cut there left out. As for all 186 posts on the
// pages and lists saved by 2026-12-29, one with a letter beyond a to z.
const titleInLink = (title: string): string => {
    const words = title
        .replace(/\s+/g, '_')
        .replace(/[^\p{L}\p{N}_]/gu, '')
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '')
        .toLowerCase()
    const [start] = /^.{0,50}/u.exec(words)!
    return (start === words ? words : start.replace(/(.)_[^_]*$/, '$1')) || '_'
}

// A post's own page, for the personal archive's check of a post a community's
// new posts no longer list (Step 3 of SUBREDDIT-REMOVALS-PLAN-2026-12.md), in
// the form the site links to: on a profile's post, the /user/ form. With its
// title, as a fetch of the address without it gets no post, only a script that
// sends a browser on (reddit.md, Item pages, 2026-12-29).
const COMMUNITY_NAME_REGEX = /^[\w-]{1,32}$/
export const buildPostThreadUrl = (subreddit: string, postId: string, title: string): string | null =>
    COMMUNITY_NAME_REGEX.test(subreddit) && POST_FULLNAME_REGEX.test(postId)
        ? newReddit +
          sitePermalink(`/r/${subreddit}/comments/${postId.replace(/^t3_/, '')}/`) +
          `${encodeURIComponent(titleInLink(title))}/`
        : null

// What a post's own page says of it, by the thread page's rule
// (archive-posts.ts threadPost), from the page's HTML, on new reddit's markup
// or old reddit's, which www serves an account set to old reddit (Review 35's
// held low 163):
// - the moderators' title stand-in, whatever its author, which a post removed
//   and then deleted keeps (P2), or old reddit's "[removed]" in a words box
//   Reddit didn't mark as its own: removed;
// - Reddit's banner alone, its author kept: held, as the banner shows alike
//   for a post removed and one held for review;
// - the banner with its author gone under its own title (Review 40's held low
//   175), old reddit's "[deleted]", or old reddit's .thing of the class
//   deleted, which a link or title-only post its author deleted may carry
//   with no words to say so (Review 40's note after its held lows): deleted;
// - none of these, under its own title, by a real author or by [deleted] with
//   no banner, as a deleted account's post reads (P2, 1xwjayr): live;
// - Reddit's own removal, its author kept ("Reddit's own removals"): its title
//   stand-in, over whatever else the page shows (titled), or old reddit's
//   admin_takedown box under the post's own title, the background weighing
//   either by the edit rule (archive-background.ts weighPostVerdicts), with
//   the edit the page shows of its text: old reddit's tagline's
//   edited-timestamp, and on new reddit's markup none (EDIT_UNSHOWN): reddit.
// Any other stand-in, Reddit's mark with the author gone, a post Reddit hides
// from the reading account, and a page without the post read unknown. On a
// moderator's view
// (isModeratorView), where Reddit shows a removed post whole under its own
// title (save 15), a mark that means removed decides (removalMarks on the
// post's element, removalClasses on old reddit's .thing, or the moderators'
// stand-in), so does a deletion, and anything else is unknown, never live
// (K2), Reddit's own included, as nothing more is built for moderators. For
// a copy marked watched, a removal's mark with the post's author gone is its
// author's deletion, which wins: deleted (Step 4, finding 174). A removed
// post whose account was deleted later reads the same, and goes too, which
// fails closed.
interface OwnPostRead {
    verdict: CheckVerdict
    // With 'reddit': the edit the page shows of the post's text, and whether
    // Reddit's title marks it
    edited: number
    titled: boolean
    // A moderator's mark that means removed
    marked: boolean
    // A removal's mark with the post's author gone: the moderators' or
    // Reddit's title stand-in, old reddit's "[removed]" or its admin_takedown
    // box, or a moderator's mark that means removed
    goneMark: boolean
    // Read from old reddit's markup
    old?: true
}
export const squashText = (markup: string) =>
    decodeEntities(markup.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]*>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim()
export const classesOf = (tagAttrs: string) =>
    decodeEntities(ownAttr(lowercaseAttrs(tagAttrs), 'class') || '').split(/\s+/)
// The rule on new reddit's markup: its title, its author, whether the author
// is gone, and whether Reddit's banner is on it
const newRedditPostVerdict = (title: string, author: string, authorGone: boolean, banner: boolean): CheckVerdict => {
    if (!title || author === VIEWER_BLOCKED) return 'unknown'
    if (isRedditRemovalText(title)) return authorGone ? 'unknown' : 'reddit'
    if (isModeratorTitleStandIn(title)) return 'removed'
    if (isTitleStandIn(title)) return 'unknown'
    if (banner) return authorGone ? 'deleted' : 'held'
    return 'live'
}
// New reddit's <shreddit-post> of the post, by its id, and its own part, to
// its end tag, where the banner sits (saves 23, 53 and 63)
const newRedditOwnPost = (html: string, postId: string): OwnPostRead | undefined => {
    const { postIdAttributes, postBannerSlots, removalMarks } = getMarkupConfig()
    for (const m of html.matchAll(POST_TAG_REGEX)) {
        const attrs = lowercaseAttrs(m[1])
        if (!postIdAttributes.some(name => ownAttr(attrs, name.toLowerCase()) === postId)) continue
        const from = (m.index || 0) + m[0].length
        const end = html.indexOf('</shreddit-post>', from)
        const own = html.slice(from, end < 0 ? html.length : end)
        const title = decodeEntities(ownAttr(attrs, 'post-title') || '')
            .replace(/\s+/g, ' ')
            .trim()
        const author = ownAttr(attrs, 'author') || ''
        const authorGone = !author || author === DELETED_AUTHOR || hasBareAttr(m[1], 'is-author-deleted')
        const banner = [...own.matchAll(SLOT_TAG_REGEX)].some(tag => postBannerSlots.includes(tag[2]))
        const marked = hasRemovalMark(m[1], removalMarks)
        return {
            verdict: newRedditPostVerdict(title, author, authorGone, banner),
            edited: EDIT_UNSHOWN,
            titled: isRedditRemovalText(title),
            marked,
            goneMark: authorGone && (isRedditRemovalText(title) || isModeratorTitleStandIn(title) || marked),
        }
    }
    return undefined
}
// Old reddit's .thing.link of the post: by its fullname, or with none, as a
// post removed and then deleted has (P2, save 65), by the post in its address
const DIV_OPEN_REGEX = /<div(?![\w-])([^>]*)>/gi
const A_OPEN_REGEX = /<a(?![\w-])([^>]*)>/gi
// The edit its tagline shows of its text: old reddit's "last edited" time
// (time.edited-timestamp, save 05), none, or one whose time doesn't read
const TIME_OPEN_REGEX = /<time(?![\w-])([^>]*)>/gi
const oldRedditPostEdit = (own: string): number => {
    const edit = [...own.matchAll(TIME_OPEN_REGEX)].find(tag => classesOf(tag[1]).includes('edited-timestamp'))
    if (!edit) return NOT_EDITED
    return utcMs(ownAttr(lowercaseAttrs(edit[1]), 'datetime')) || EDITED_UNTIMED
}
const oldRedditOwnPost = (html: string, postId: string): OwnPostRead | undefined => {
    const markup = getMarkupConfig()
    for (const m of html.matchAll(DIV_OPEN_REGEX)) {
        const classes = classesOf(m[1])
        if (!classes.includes('thing') || !classes.includes('link')) continue
        const attrs = lowercaseAttrs(m[1])
        const fullname = ownAttr(attrs, 'data-fullname') || ''
        const id = fullname || getFullIDsFromPath(decodeEntities(ownAttr(attrs, 'data-permalink') || ''))[0] || ''
        if (id !== postId) continue
        const own = elementInner(html, (m.index || 0) + m[0].length, 'div')
        const titleTag = [...own.matchAll(A_OPEN_REGEX)].find(a => classesOf(a[1]).includes('title'))
        const title = titleTag ? squashText(elementInner(own, (titleTag.index || 0) + titleTag[0].length, 'a')) : ''
        const author = ownAttr(attrs, 'data-author') || ''
        const authorGone = !author || author === DELETED_AUTHOR
        const boxTag = [...own.matchAll(DIV_OPEN_REGEX)].find(div => classesOf(div[1]).includes('usertext-body'))
        const box = boxTag ? elementInner(own, (boxTag.index || 0) + boxTag[0].length, 'div') : undefined
        const md = !!box && [...box.matchAll(DIV_OPEN_REGEX)].some(div => classesOf(div[1]).includes('md'))
        const boxWords = box !== undefined && !md ? squashText(box) : ''
        const takedown = !!boxTag && markup.redditRemovalClasses.some(name => classesOf(boxTag[1]).includes(name))
        const verdict = ((): CheckVerdict => {
            if (!title || author === VIEWER_BLOCKED) return 'unknown'
            // Reddit's own, with the author kept, over the "[removed]" its box holds
            if (!authorGone && (isRedditRemovalText(title) || takedown)) return 'reddit'
            if (isRedditRemovalText(title)) return 'unknown'
            if (isModeratorTitleStandIn(title) || (boxWords === '[removed]' && !takedown)) return 'removed'
            if (boxWords === '[deleted]') return 'deleted'
            if (isTitleStandIn(title) || takedown || boxWords) return 'unknown'
            if (classes.includes('deleted')) return 'deleted'
            return fullname ? 'live' : 'unknown'
        })()
        const marked = markup.removalClasses.some(name => classes.includes(name))
        const goneMark =
            authorGone &&
            (isRedditRemovalText(title) ||
                isModeratorTitleStandIn(title) ||
                boxWords === '[removed]' ||
                takedown ||
                marked)
        return {
            verdict,
            edited: oldRedditPostEdit(own),
            titled: isRedditRemovalText(title),
            marked,
            goneMark,
            old: true,
        }
    }
    return undefined
}
const ownPostOf = (html: string, postId: string) => newRedditOwnPost(html, postId) ?? oldRedditOwnPost(html, postId)
// Whether a page answers for the post: its own element is on it, or the post's link
// that it sends a browser on to says the post was removed
export const postPageServed = (html: string, postId: string): boolean =>
    !!ownPostOf(html, postId) || !!removalInLink(html, postId)
// Whether the post's page came in old reddit's markup, which www sends an
// account set to old reddit and which shows an author their own removed post
// as any other (own-pages.ts, review 2's M3)
export const isOldPostPage = (html: string, postId: string): boolean => !!ownPostOf(html, postId)?.old
// The verdict, and with 'reddit' the edit the page shows of the post's text
// and whether Reddit's title marks it (titled)
export interface OwnPostPage {
    verdict: CheckVerdict
    edited?: number
    titled?: boolean
}
// asAuthor: the page is read as the post's author in their own profile's
// community, which they moderate by owning it (own-pages.ts), so its
// moderator's view says nothing of the post and the author's rule applies
export const readOwnPostPage = (html: string, postId: string, watched = false, asAuthor = false): OwnPostPage => {
    const read = ownPostOf(html, postId)
    if (!read) {
        const inLink = removalInLink(html, postId)
        // As new reddit's page has it under Reddit's title, with no edit shown
        if (inLink === 'reddit') return { verdict: inLink, edited: EDIT_UNSHOWN, titled: true }
        return { verdict: inLink || 'unknown' }
    }
    if (watched && read.goneMark) return { verdict: 'deleted' }
    if (asAuthor || !isModeratorView(html)) {
        return read.verdict === 'reddit'
            ? { verdict: 'reddit', edited: read.edited, titled: read.titled }
            : { verdict: read.verdict }
    }
    if (read.marked) return { verdict: 'removed' }
    return { verdict: read.verdict === 'removed' || read.verdict === 'deleted' ? read.verdict : 'unknown' }
}
export const readOwnPost = (html: string, postId: string, watched = false): CheckVerdict =>
    readOwnPostPage(html, postId, watched).verdict

// The challenge is a string-doubling puzzle served instead of the real page:
// solution string in await(async e=>e+e)("..."), token in a hidden input.
// Best-effort fallback for the fetches that meet it: the background's and a
// Firefox content script's, not a page's own fetch (reddit.md, Fetch paths).
//
// Two page shapes exist. The original form carried the token as
// name="token". Since 2026-08-31 the form is a hidden GET one with
// name="jsc_token" plus a "jsc_orig_r" field (empty in the wild), and the
// solved request must echo each under its own name (reddit.md, Fetch paths).
// Verified live 2026-09-03: the jsc_token shape solved this way returns the
// real profile page (thing-ids + cursors) from a challenged IP.
// Field names and the puzzle regex come from challenge-config.ts (defaults
// there; overridable from the news feed).
// A URL solveChallenge produced: the same challenge in answer to one means the
// route rejected the solve
const SOLVED_CHALLENGE_PARAM = /[?&]js_challenge=1(&|$)/
export const isSolvedChallengeUrl = (url: string): boolean => SOLVED_CHALLENGE_PARAM.test(url)

export const solveChallenge = (html: string, originalUrl: string): string | null => {
    if (!CHALLENGE_REGEX.test(html)) {
        return null
    }
    const config = getChallengeConfig()
    const matchSolution = (): RegExpMatchArray | null => {
        try {
            return html.match(new RegExp(config.solutionRegex))
        } catch {
            return null
        }
    }
    const stringMatch = matchSolution()
    if (!stringMatch || stringMatch[1] === undefined) {
        return null
    }
    const hiddenInput = (name: string): string | null => {
        const m = html.match(new RegExp(`<input[^>]*\\bname="${name}"[^>]*\\bvalue="([^"]*)"`))
        return m ? m[1] : null
    }
    let tokenField: string | null = null
    let token: string | null = null
    for (const field of config.tokenFields) {
        token = hiddenInput(field)
        if (token !== null) {
            tokenField = field
            break
        }
    }
    if (tokenField === null || token === null) {
        return null
    }
    const solution = stringMatch[1] + stringMatch[1]
    const sep = originalUrl.includes('?') ? '&' : '?'
    let solved =
        `${originalUrl}${sep}solution=${encodeURIComponent(solution)}` +
        `&js_challenge=1&${tokenField}=${encodeURIComponent(token)}`
    const origR = hiddenInput('jsc_orig_r')
    if (origR !== null) {
        solved += `&jsc_orig_r=${encodeURIComponent(origR)}`
    }
    return solved
}

// Where a page that only sends a browser on by script points it, which a fetch
// doesn't follow, as it does a 301. Reddit answers so for an address with a name
// in other letters than its own, a post's without its title, and a removed post's
// with the title it had (reddit.md, Item pages, 2026-12-29).
const SCRIPT_REDIRECT_REGEX = /\bid="shreddit-redirect"[\s\S]{0,500}?\blocation\.replace\((&quot;[^"]*?&quot;)\)/
const scriptTarget = (html: string): URL | null => {
    const [, quoted] = SCRIPT_REDIRECT_REGEX.exec(html) || []
    try {
        return quoted ? new URL(JSON.parse(decodeEntities(quoted)), newReddit) : null
    } catch {
        return null
    }
}
// Only for the same thing: the address asked for, in any letters, with its
// community before it, for a post asked for by its id, or its title after it, or
// another title
export const scriptRedirect = (html: string, url: string): string | null => {
    const target = scriptTarget(html)
    const asked = new URL(url)
    const thing = asked.pathname.replace(/(\/comments\/\w+\/)[^/]+\/$/, '$1').toLowerCase()
    const isSame =
        target?.origin === asked.origin && target.pathname.toLowerCase().includes(thing) && target.href !== asked.href
    return isSame ? target.href : null
}
// Whose removal the post's link there tells of, by the title it ends with: the
// moderators' stand-in or Reddit's, whole, as people's titles can begin so too.
// It's the whole answer. Only the post's page would say whether its author deleted
// it as well, and nothing is asked of Reddit to learn that (the owner, 12-29).
const REMOVALS_IN_LINKS = new Map<string | undefined, 'removed' | 'reddit'>([
    ['removed_by_moderator', 'removed'],
    ['removed_by_reddit', 'reddit'],
])
const removalInLink = (html: string, postId: string): 'removed' | 'reddit' | undefined => {
    const [, id, title] = /\/comments\/(\w+)\/(\w+)\/$/.exec(scriptTarget(html)?.pathname || '') || []
    return `t3_${id}` === postId ? REMOVALS_IN_LINKS.get(title) : undefined
}

// An item's own page, past what Reddit may send a fetch in its place: a challenge,
// solved once at an address, and a page that only sends a browser on, followed once
// where mayFollow says so. served: whether a page is the item's. Gives the last page
// that came, for its reader to judge.
export const fetchItemPage = async (
    fetchHtml: FetchHtml,
    url: string,
    served: (html: string) => boolean,
    mayFollow = () => true,
): Promise<string> => {
    const readable = (html: string) => served(html) || scriptRedirect(html, url) !== null
    const pageAt = async (address: string) => {
        const html = await fetchHtml(address, readable)
        const solved = readable(html) ? null : solveChallenge(html, address)
        return solved ? fetchHtml(solved, readable) : html
    }
    const html = await pageAt(url)
    const target = served(html) ? null : scriptRedirect(html, url)
    // Without the solution its address may still carry, as a challenge there is a new one
    return target && mayFollow() ? pageAt(target.replace(/\?.*$/, '')) : html
}

// Compact page-shape line for the diagnostic log: enough to tell a challenge
// page, an SSR shell, and a block page apart without recording page content.
// (Issue #14's log had verdicts but no reason — this is the missing "why".)
export const describePageForDiag = (html: string): string => {
    const title = (html.match(/<title[^>]*>([^<]{0,60})/) || [])[1] || ''
    // Which page reddit actually served, from its canonical URL rather than
    // its title. Issue #14's 2026-08-17 log had the front page served in place
    // of a permalink (even after an accepted challenge solve); that shows as
    // canonical="/". The old test matched the front page's title, and by
    // 2026-10 reddit gave every page that title.
    const canonicalTag = (html.match(/<link\b[^>]*\brel="canonical"[^>]*>/) || [])[0]
    const canonical = canonicalTag && (canonicalTag.match(/\bhref="(?:https?:\/\/[^/"]+)?([^"]{0,80})"/) || [])[1]
    // The captcha interstitial is still named by its title, which the log
    // keeps either way. (challenge= is a plain substring test: full pages
    // embed "js_challenge" incidentally, so only the solver's puzzle regexes
    // prove a real one.)
    const wall = isCaptchaPage(html) ? ' wall=captcha' : ''
    // A page whose only job is a script redirect, as the API's comment
    // permalinks came back on 2026-10-17 (see buildCommentThreadUrl). Tagged
    // rather than logging the target, whose path names the thread.
    const shell = /\bid="shreddit-redirect"/.test(html) ? ' shell=redirect' : ''
    return (
        `bytes=${html.length} challenge=${CHALLENGE_REGEX.test(html) ? 1 : 0} ` +
        `scaffold=${COMMENT_PAGE_VALID_REGEX.test(html) ? 1 : 0} title=${JSON.stringify(title)}` +
        (canonical !== undefined ? ` canonical=${JSON.stringify(canonical)}` : '') +
        wall +
        shell
    )
}

export const decodeCursorValue = (cursor: string): number | null => {
    try {
        const value = fullnameValue(atob(cursor))
        return Number.isFinite(value) ? value : null
    } catch {
        return null
    }
}

interface TabResult {
    items: Map<string, PublicItem>
    valid: boolean
    emptyState: boolean
    // Hidden from logged-out visitors: none of its items is listed, so every
    // one is covered (floor 0) and checked on its own page
    hidden?: boolean
    gone?: boolean
    floor: number
    // Where its next page starts, null once it was read to its end
    cursor: string | null
    // Why the tab is invalid, for the diagnostic log
    error?: string
    // Why pagination stopped before reaching what was needed
    stopped?: string
}

// A pagination fragment the fetcher should accept: one with items, or the
// small empty fragment that can end a profile (no items, no cursor, not a
// whole page). Anything else counts against the route.
const EMPTY_FRAGMENT_MAX_BYTES = 4096
// Small enough, and no whole page, to be that fragment
export const isEndFragment = (h: string): boolean => !/<html\b/i.test(h) && h.length < EMPTY_FRAGMENT_MAX_BYTES
const isPartialPageFor = (typePrefix: string, owner: string) => (h: string) => {
    const p = parseProfileHtml(h, typePrefix, owner)
    return p.hasItems || (p.cursor === null && isEndFragment(h))
}

// Adds a page's items to its tab's. The floor is the smallest id value actually
// seen: everything at or above it was reachable, so a needed id in that range
// that's absent is genuinely gone. The cursor decodes to the last item's id,
// but deriving the floor from collected ids also survives a cursor-format
// change. With no cursor left, the tab was read to its end, and everything is
// covered (floor 0).
const addPage = (result: TabResult, page: ParsedPage, username: string) => {
    for (const id of page.ids) {
        result.items.set(id, { name: id, author: username, ...page.rows.get(id) })
    }
    result.cursor = page.cursor
    result.floor =
        page.cursor === null ? 0 : Math.min(result.floor, ...page.ids.map(fullnameValue).filter(Number.isFinite))
}

const fetchFirstPage = async (username: string, tab: TabName, fetchHtml: FetchHtml): Promise<TabResult> => {
    const { typePrefix } = TAB_CONFIG[tab]
    const unread = { items: new Map<string, PublicItem>(), emptyState: false, floor: Infinity, cursor: null }
    const invalid = (error: string): TabResult => ({ ...unread, valid: false, error })

    const recognized = (p: ParsedPage) => p.hasItems || p.emptyState || p.hidden || p.gone
    const isProfilePage = (h: string) => recognized(parseProfileHtml(h, typePrefix, username))
    const url = buildTabUrl(username, tab)
    let html = await fetchHtml(url, isProfilePage)
    let page = parseProfileHtml(html, typePrefix, username)
    if (!recognized(page)) {
        // Not recognizable — try the challenge solver once, then give up
        const solutionUrl = solveChallenge(html, url)
        if (!solutionUrl) {
            return invalid(`${tab} page unrecognized: ${describePageForDiag(html)}`)
        }
        html = await fetchHtml(solutionUrl, isProfilePage)
        page = parseProfileHtml(html, typePrefix, username)
        if (!recognized(page)) {
            return invalid(`${tab} page unrecognized after challenge solve: ${describePageForDiag(html)}`)
        }
    }
    if (page.gone) {
        return { ...invalid(`${tab} page says the account is gone`), gone: true }
    }
    if (page.hidden && !page.hasItems) {
        return { ...unread, valid: true, hidden: true, floor: 0 }
    }
    const result: TabResult = { ...unread, valid: true, emptyState: page.emptyState }
    addPage(result, page, username)
    if (page.cursor !== null && result.floor === Infinity) {
        // Items parsed but none decodable (unexpected): fall back to the cursor
        result.floor = decodeCursorValue(page.cursor) ?? Infinity
    }
    return result
}

// Needed items past the pages read so far
const goesPast = ({ cursor, floor }: TabResult, neededValues: number[]): boolean =>
    cursor !== null && neededValues.some(v => v < floor)

const addOlderPages = async (
    result: TabResult,
    username: string,
    tab: TabName,
    fetchHtml: FetchHtml,
    neededValues: number[],
    maxPartialPages: number,
) => {
    const { typePrefix } = TAB_CONFIG[tab]
    const isPartialPage = isPartialPageFor(typePrefix, username)
    for (let pages = 0; pages < maxPartialPages && goesPast(result, neededValues); pages++) {
        let partialHtml: string
        try {
            partialHtml = await fetchHtml(buildPartialUrl(username, tab, result.cursor!), isPartialPage)
        } catch (err: any) {
            // A 429 means the client is rate limited, and the caller must back
            // off. Anything else (every route refused, a network failure) only
            // ends the pagination: what the first pages showed still stands.
            if (isRateLimitError(err)) {
                throw err
            }
            result.stopped = `${tab} pagination stopped: ${String(err?.message || err).slice(0, 160)}`
            return
        }
        const partialPage = parseProfileHtml(partialHtml, typePrefix, username)
        if (!partialPage.hasItems) {
            // Partial pages have no empty-state message. A page with no items is
            // the small fragment that can end a profile, or a page no route
            // could read (the fetcher hands back the last one, or a challenge
            // to solve), which ends the pagination like a refusal. Keep what we
            // have: the floor already reflects how deep we actually got.
            if (!isPartialPage(partialHtml)) {
                result.stopped = `${tab} pagination stopped: unreadable page: ${describePageForDiag(partialHtml)}`
            }
            return
        }
        addPage(result, partialPage, username)
    }
}

// Fetch the public (logged-out) view of a user's profile: the comments and
// submitted tabs, paginated until `neededIds` are covered or the page budget is
// exhausted. The overview tab is intentionally NOT used — it omits items that
// the individual tabs show (verified). goOn is asked once, when both tabs'
// first pages are in and a needed id lies past them: whether to read the older
// pages now.
export const getPublicProfileItems = async (
    username: string,
    fetchHtml: FetchHtml,
    neededIds: string[] = [],
    maxPartialPages = 4,
    goOn: () => Promise<boolean> = async () => true,
): Promise<PublicProfileData> => {
    const neededValues = (prefix: string) =>
        neededIds
            .filter(id => id.startsWith(prefix))
            .map(fullnameValue)
            .filter(Number.isFinite)
    const failed = (error: string): PublicProfileData => ({
        items: new Map(),
        valid: false,
        emptyProfile: false,
        coverage: { t1: Infinity, t3: Infinity },
        error,
    })
    try {
        const [commentsResult, postsResult] = await Promise.allSettled([
            fetchFirstPage(username, 'comments', fetchHtml),
            fetchFirstPage(username, 'posts', fetchHtml),
        ])
        const tabs = [commentsResult, postsResult]
        const why = (r: PromiseSettledResult<TabResult>) =>
            r.status === 'rejected' ? String(r.reason?.message || r.reason) : r.value.error || ''
        const isGone = (r: PromiseSettledResult<TabResult>) =>
            r.status === 'rejected' ? /request failed: 404\b/.test(why(r)) : !!r.value.gone
        // A missing profile is gone on both tabs, the shadowban signature
        if (tabs.every(isGone)) {
            return { ...failed(why(commentsResult)), missing: true }
        }
        if (commentsResult.status === 'rejected' || postsResult.status === 'rejected') {
            // Else one tab's message, as callers and the diagnostic log read
            // it: a 429 from either tab, so it reaches the backoff, then a
            // login page, else the first failing tab's. One tab's 404 says
            // something about that tab.
            const rejected = tabs.filter(r => r.status === 'rejected')
            const loginWall = rejected.find(r => isLoginWallMessage(why(r)))
            const error = why(rejected.find(r => isRateLimitError(why(r))) || loginWall || rejected[0])
            return {
                ...failed(error.replace(/request failed: 404\b/g, 'answered 404 (the other tab did not)')),
                ...(loginWall && { loginWall: true }),
            }
        }
        const comments = commentsResult.value
        const posts = postsResult.value
        const short = [
            { tab: 'comments' as const, result: comments, needed: neededValues('t1_') },
            { tab: 'posts' as const, result: posts, needed: neededValues('t3_') },
        ].filter(({ result, needed }) => goesPast(result, needed))
        if (maxPartialPages && short.length && (await goOn())) {
            const older = await Promise.allSettled(
                short.map(({ tab, result, needed }) =>
                    addOlderPages(result, username, tab, fetchHtml, needed, maxPartialPages),
                ),
            )
            // Only a 429 rejects, and it fails the read
            const limited = older.find(r => r.status === 'rejected')
            if (limited) throw limited.reason
        }
        const items = new Map([...comments.items, ...posts.items])
        const error = comments.error || posts.error
        const paginationStopped = [comments.stopped, posts.stopped].filter(Boolean).join('; ')
        // One tab that couldn't be read leaves its kind unchecked while the
        // other tab's items stand (2026-11-17: only the Posts tab changed, and
        // comments went unchecked too). Only when that tab listed items: an
        // empty one beside an unreadable one could be a shadowban, which
        // takes both tabs to tell (emptyProfile).
        const unreadableKind =
            !comments.valid && posts.valid && posts.items.size
                ? 't1'
                : comments.valid && !posts.valid && comments.items.size
                  ? 't3'
                  : undefined
        const bothRead = comments.valid && posts.valid
        return {
            items,
            valid: bothRead || !!unreadableKind,
            ...(!bothRead && { unreadable: true }),
            ...(unreadableKind && { unreadableKind }),
            // A hidden tab isn't an empty one: it's no shadowban signature
            emptyProfile: comments.emptyState && posts.emptyState && items.size === 0,
            coverage: { t1: comments.floor, t3: posts.floor },
            ...(error && { error }),
            ...(paginationStopped && { paginationStopped }),
            ...((comments.hidden || posts.hidden) && { hidden: { t1: !!comments.hidden, t3: !!posts.hidden } }),
        }
    } catch (error: any) {
        return failed(String(error?.message || error))
    }
}
