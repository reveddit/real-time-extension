// A person's profile pages read with a login, as the JSON's items: the cards
// of their comments and posts tabs, who reads the page, and a walk of a tab's
// batches, for when Reddit closes its signed-in JSON
// (PLAN-IF-JSON-CLOSES-2026-12.md, step 3; the saves it rests on are in
// json-backup-build/STEP-3.md). Read from the page's text, as Chrome's worker
// has no DOM; archive-profile.ts reads the same cards in a tab. Both markups:
// new reddit's cards, and old reddit's .thing, which www may send an account
// set to old reddit. own-pages.ts reads the person's own tabs with it (step
// 5); viewer-lookup.ts reads the second account's view of them (step 8).
//
// The saves of 2026-12-19 say:
// - A card's user-id is the reader's id, never the author's, as is the
//   page's logged-in-user-id. Signed out, neither is there. So a page tells
//   about an item only when its reader is the account being checked.
// - The author sees their own removed comment as live: its card is a live
//   one's. Their removed post's card has has-post-removal on its overflow
//   menu, which doesn't say who removed it.
// - A post pinned to the profile sits first on the posts tab, whatever its
//   age, so a page ends at its last card, which the next batch's cursor names.

import type { ViewerListing } from '../viewer-lookup'
import { getFullIDsFromPath, isTitleStandIn, utcMs } from '../common'
import { getMarkupConfig } from '../markup-config'
import { failedStatus } from '../request-gates'
import { newReddit } from './common'
import {
    buildPartialUrl,
    buildTabUrl,
    cardMarkedRemoved,
    classesOf,
    commentWords,
    decodeCursorValue,
    decodeEntities,
    describePageForDiag,
    elementInner,
    FetchHtml,
    fullnameValue,
    hasBareAttr,
    isEndFragment,
    isModeratorView,
    lowercaseAttrs,
    ownAttr,
    pageCursor,
    solveChallenge,
    squashText,
} from './new'

// One card in the shape of the remembered list's items (own-pages.ts): the
// JSON's own field names, each only where the card gives it, and a mark only
// where the card shows it, so a card without one says nothing of it. The
// words are the card's plain text, not the JSON's markdown: none where the
// card shows none, as a picture alone. Never removed_by_category: the removal
// mark of an author's own post doesn't say whose removal it was, so it's
// is_robot_indexable: false, as the author's JSON gives every removed post
// (common.ts isRemovedPost). reader is the account reading, never the author.
// moderated: the card carries a moderator's tools (new.ts isModeratorView), as
// in a community its reader moderates, whose view shows a removed item whole.
// marked: and a mark that means removed, as that view's pages have. No save
// shows one yet, so the item's own page still decides.
export interface ProfileCard {
    name: string
    author: string
    author_fullname?: string
    created_utc: number
    permalink: string
    subreddit?: string
    link_id?: string
    link_title?: string
    body?: string
    title?: string
    selftext?: string
    url?: string
    score?: number
    stickied?: true
    over_18?: true
    subreddit_type?: 'private'
    locked?: true
    is_robot_indexable?: false
    // A post card's overflow menu, where Reddit marks the author's own removed
    // post, was on it: such a card without the mark shows the post unmarked
    overflowMenu?: true
    reader?: string
    moderated?: true
    marked?: true
}

// A page, or a batch of one, as read
export interface ProfilePage {
    // In old reddit's markup
    old: boolean
    // Whether a login reads it, by the page's frame. A batch has no frame.
    signedIn?: boolean
    // The reading account's id (t2_…): the frame's, or with none, the one
    // every card names. Signed out, none.
    reader?: string
    readerName?: string
    cards: ProfileCard[]
    // The tab's mark for no items, in no language: new reddit's, for an empty
    // tab and one hidden from signed-out readers alike, or old reddit's
    empty: boolean
    // Where the next batch starts, null at the tab's end: new reddit's
    // cursor, old reddit's after
    next: string | null
}

const COMMENT_ID = /^t1_[a-z0-9]+$/
const POST_ID = /^t3_[a-z0-9]+$/
const ACCOUNT_ID = /^t2_[a-z0-9]+$/
const SCORE = /^-?\d+$/
const ANY_TAG_REGEX = /<[a-z][\w-]*(\s[^>]*)>/gi
const APP_TAG_REGEX = /<shreddit-app(?![\w-])([^>]*)>/i
const USERNAME_REGEX = /<shreddit-app(?:-attrs)?(?=\s)[^>]*?\slogged-in-username="([^"]+)"/
const EMPTY_REGEX = /\sid="empty-feed-content"/
const OLD_EMPTY_REGEX = /\sid="noresults"/
const OLD_NEXT_REGEX = /<span class="next-button">\s*<a\b[^>]*\bhref="([^"]*)"/

// Every <name> tag and its attributes, not <name-…>
const tagsNamed = (name: string) => new RegExp(`<${name}(?![\\w-])([^>]*)>`, 'gi')
// The first <name> tag in markup, by an attribute's value where one is given
export const tagIn = (markup: string, name: string, key?: string, value?: string) =>
    [...markup.matchAll(tagsNamed(name))].find(m => !key || ownAttr(lowercaseAttrs(m[1]), key) === value)
const attrOf = (tag: RegExpMatchArray | undefined, key: string) =>
    tag ? ownAttr(lowercaseAttrs(tag[1]), key) : undefined
const textIn = (markup: string, tag: RegExpMatchArray, name: string) =>
    squashText(elementInner(markup, (tag.index || 0) + tag[0].length, name))
// The first tag carrying one of names, as a page's querySelector finds it
const carrying = (markup: string, names: string[]) =>
    [...markup.matchAll(ANY_TAG_REGEX)].find(m => names.some(name => hasBareAttr(m[1], name)))
const seconds = (ms: number) => Math.floor(ms / 1000)
// A path in the JSON's form: no host or query, and a profile's own post under
// /r/u_NAME/, where the site writes /user/NAME/ (new.ts sitePermalink)
export const jsonPath = (href = '') =>
    decodeEntities(href)
        .replace(/^https?:\/\/[^/]+/, '')
        .replace(/[?#].*$/, '')
        .replace(/^\/user\/([^/]+)\//, '/r/u_$1/')
const absolute = (href: string) => (href.startsWith('/') ? newReddit + href : href)
// How a card's words are read from their box: as plain text, or as the JSON's
// markdown for reveddit.com (page-json.ts)
export type ReadWords = (markup: string) => string
// A box's words, by its id: none where it holds no text
const wordsIn = (inner: string, ids: string[], readWords: ReadWords) => {
    const box = [...inner.matchAll(tagsNamed('div'))].find(m => ids.includes(ownAttr(lowercaseAttrs(m[1]), 'id') || ''))
    return (box && readWords(elementInner(inner, (box.index || 0) + box[0].length, 'div'))) || undefined
}

// New reddit's comment card (Phase 0's save 76, and the own tabs saved
// 12-19): its id, its permalink naming its community, post and itself, its
// author on the element its overflow menu is, its time, its words in their
// box, its score on its action row unless its community hides scores, its
// post's title in a link in an h2, and a lock as thread pages show one, on
// its badges (seen on no card yet)
export const newComment = (tagAttrs: string, inner: string, readWords: ReadWords): ProfileCard | undefined => {
    const markup = getMarkupConfig()
    const attrs = lowercaseAttrs(tagAttrs)
    const name = markup.profileCommentIdAttributes
        .map(key => ownAttr(attrs, key.toLowerCase()))
        .find(id => COMMENT_ID.test(id || ''))
    if (!name) return undefined
    const href = jsonPath(ownAttr(attrs, 'href'))
    const [post, , , subreddit] = getFullIDsFromPath(href)
    const holder = carrying(inner, markup.profileAuthorAttributes)
    const author = markup.profileAuthorAttributes.map(key => attrOf(holder, key.toLowerCase())).find(Boolean)
    const authorId = attrOf(holder, 'author-id')
    const row = tagIn(inner, 'shreddit-comment-action-row', 'comment-id', name)
    const score = attrOf(row, 'score') || ''
    const h2 = tagIn(inner, 'h2')
    const h2Inner = h2 ? elementInner(inner, (h2.index || 0) + h2[0].length, 'h2') : ''
    const link = tagIn(h2Inner, 'a')
    const postPath = jsonPath(attrOf(link, 'href'))
    const ofPost = !!link && !!post && getFullIDsFromPath(postPath)[0] === post
    const body = wordsIn(inner, markup.profileWordsIds, readWords)
    const badges = tagIn(inner, 'shreddit-comment-badges', 'thing-id', name)
    const reader = ownAttr(attrs, 'user-id')
    return {
        name,
        author: author || '',
        ...(authorId && { author_fullname: authorId }),
        created_utc: seconds(utcMs(attrOf(tagIn(inner, 'faceplate-timeago'), 'ts'))),
        // The JSON's permalink is its post's with its own id after it; with
        // no link to its post, the site's form of its own
        permalink: ofPost ? `${postPath.replace(/\/?$/, '/')}${name.slice(3)}/` : href,
        ...(subreddit && { subreddit }),
        ...(post && { link_id: post }),
        ...(ofPost && { link_title: textIn(h2Inner, link, 'a') }),
        ...(body !== undefined && { body }),
        ...(row && !hasBareAttr(row[1], 'is-score-hidden') && SCORE.test(score) && { score: Number(score) }),
        ...(badges && hasBareAttr(badges[1], 'locked') && { locked: true as const }),
        ...(reader && ACCOUNT_ID.test(reader) && { reader }),
    }
}

// New reddit's post card (Phase 0's save 77, and the own tab saved 12-19):
// its attributes give nearly all, its words are in the box named for it, and
// its overflow menu marks the author's own removed post. A crosspost's box
// holds its parent's words, so none are read. NSFW and a lock as community
// pages show them (Phase 0's save 31, r/news saved 12-16), seen on no
// profile yet.
export const newPost = (tagAttrs: string, inner: string, readWords: ReadWords): ProfileCard | undefined => {
    const { postIdAttributes, profileWordsIds } = getMarkupConfig()
    const attrs = lowercaseAttrs(tagAttrs)
    const name = postIdAttributes.map(key => ownAttr(attrs, key.toLowerCase())).find(id => POST_ID.test(id || ''))
    if (!name) return undefined
    const value = (key: string) => ownAttr(attrs, key) || ''
    const boxes = profileWordsIds.map(id => name + id)
    const selftext = value('post-type') === 'crosspost' ? undefined : wordsIn(inner, boxes, readWords)
    const menu = tagIn(inner, 'shreddit-post-overflow-menu', 'post-id', name)
    const has = (key: string) => hasBareAttr(tagAttrs, key)
    const reader = value('user-id')
    return {
        name,
        author: value('author'),
        ...(value('author-id') && { author_fullname: value('author-id') }),
        created_utc: seconds(utcMs(value('created-timestamp'))),
        permalink: jsonPath(value('permalink')),
        ...(value('subreddit-name') && { subreddit: value('subreddit-name') }),
        title: decodeEntities(value('post-title')).replace(/\s+/g, ' ').trim(),
        ...(selftext !== undefined && { selftext }),
        ...(value('content-href') && { url: absolute(decodeEntities(value('content-href'))) }),
        ...(SCORE.test(value('score')) && { score: Number(value('score')) }),
        ...(has('stickied') && { stickied: true as const }),
        ...(has('nsfw') && { over_18: true as const }),
        ...(has('locked') && { locked: true as const }),
        ...(menu && hasBareAttr(menu[1], 'has-post-removal') && { is_robot_indexable: false as const }),
        ...(menu && { overflowMenu: true as const }),
        ...(ACCOUNT_ID.test(reader) && { reader }),
    }
}

// Old reddit's .thing (Phase 0's saves 80 and 81): its data- attributes, a comment's
// time in its tagline, words in its box, its post's title in the line above it
// and its score in the span its reader's vote shows, and a post's NSFW mark.
// Comments in an NSFW thread carry a stamp, a lock is the class locked, as a
// community's listing shows it (seen on no profile yet). A removed or deleted
// one's id is in its address alone.
export const oldThing = (tagAttrs: string, whole: string, readWords: ReadWords, id = ''): ProfileCard | undefined => {
    const classes = classesOf(tagAttrs)
    const attrs = lowercaseAttrs(tagAttrs)
    const value = (key: string) => decodeEntities(ownAttr(attrs, key) || '')
    const name = value('data-fullname') || id
    const comment = classes.includes('comment') && COMMENT_ID.test(name)
    if (!classes.includes('thing') || !(comment || (classes.includes('link') && POST_ID.test(name)))) return undefined
    // On its thread's page a comment's replies are in a box after its own part
    const replies = comment && [...whole.matchAll(tagsNamed('div'))].find(d => classesOf(d[1]).includes('child'))
    const inner = replies ? whole.slice(0, replies.index) : whole
    const permalink = value('data-permalink')
    const title = [...inner.matchAll(tagsNamed('a'))].find(a => classesOf(a[1]).includes('title'))
    const titleText = title ? textIn(inner, title, 'a') : ''
    const time = [...inner.matchAll(tagsNamed('time'))].find(t => !classesOf(t[1]).includes('edited-timestamp'))
    const created = Number(value('data-timestamp')) || utcMs(attrOf(time, 'datetime'))
    const divs = [...inner.matchAll(tagsNamed('div'))]
    const box = divs.find(d => classesOf(d[1]).includes('usertext-body'))
    const inBox = box ? inner.slice(box.index) : ''
    const md = [...inBox.matchAll(tagsNamed('div'))].find(d => classesOf(d[1]).includes('md'))
    const body = (md && readWords(elementInner(inBox, (md.index || 0) + md[0].length, 'div'))) || undefined
    // Its box holds its parent's words, as on new reddit (newPost)
    const crosspost = divs.some(d => /\bcrosspost-preview/.test(d[1]))
    const vote = classesOf(divs.find(d => classesOf(d[1]).includes('entry'))?.[1] || '').find(c =>
        ['likes', 'dislikes', 'unvoted'].includes(c),
    )
    const span = [...inner.matchAll(tagsNamed('span'))].find(s => {
        const c = classesOf(s[1])
        return c.includes('score') && !!vote && c.includes(vote)
    })
    const score = comment ? (attrOf(span, 'title') ?? '') : value('data-score')
    const url = value('data-url')
    return {
        name,
        author: value('data-author'),
        ...(value('data-author-fullname') && { author_fullname: value('data-author-fullname') }),
        created_utc: seconds(created),
        permalink,
        ...(value('data-subreddit') && { subreddit: value('data-subreddit') }),
        ...(comment
            ? {
                  ...(getFullIDsFromPath(permalink)[0] && { link_id: getFullIDsFromPath(permalink)[0] }),
                  ...(titleText && { link_title: titleText }),
                  ...(body !== undefined && { body }),
              }
            : {
                  title: titleText,
                  // On the post's own page alone
                  ...(body !== undefined && !crosspost && { selftext: body }),
                  ...(url && { url: absolute(url) }),
              }),
        ...(!classes.includes('score-hidden') && SCORE.test(score) && { score: Number(score) }),
        // On a comment the class says a moderator pinned it to its thread
        ...(!comment && classes.includes('stickied') && { stickied: true as const }),
        ...((value('data-nsfw') === 'true' || /\bclass="[^"]*\bnsfw-stamp\b/.test(inner)) && {
            over_18: true as const,
        }),
        ...(value('data-subreddit-type') === 'private' && { subreddit_type: 'private' as const }),
        ...(classes.includes('locked') && { locked: true as const }),
    }
}

// The cards of a page or a batch, in its order: each one's tag name, the tag's
// attributes, what it holds, and all of it
export interface CardMarkup {
    tag: string
    attrs: string
    inner: string
    whole: string
}
export const newCardMarkup = (html: string): CardMarkup[] => {
    const tags = getMarkupConfig()
        .profileCommentTags.map(tag => tag.toLowerCase().replace(/[^\w-]/g, ''))
        .filter(Boolean)
    const cardTags = new RegExp(`<(${['shreddit-post', ...tags].join('|')})(?![\\w-])([^>]*)>`, 'gi')
    return [...html.matchAll(cardTags)].map(m => {
        const tag = m[1].toLowerCase()
        const from = (m.index || 0) + m[0].length
        // Cards don't nest: each ends at its own end tag
        const end = html.indexOf(`</${tag}>`, from)
        const inner = html.slice(from, end < 0 ? html.length : end)
        return { tag, attrs: m[2], inner, whole: m[0] + inner }
    })
}
const newCards = (html: string): ProfileCard[] =>
    newCardMarkup(html).flatMap(({ tag, attrs, inner, whole }) => {
        const card = (tag === 'shreddit-post' ? newPost : newComment)(attrs, inner, squashText)
        return card ? [moderatedIf(card, attrs, whole)] : []
    })
const moderatedIf = (card: ProfileCard, tagAttrs: string, markup: string): ProfileCard =>
    isModeratorView(markup)
        ? { ...card, moderated: true, ...(cardMarkedRemoved(tagAttrs, markup, card.name) && { marked: true }) }
        : card
const oldCards = (html: string): ProfileCard[] =>
    [...html.matchAll(tagsNamed('div'))].flatMap(m => {
        const inner = classesOf(m[1]).includes('thing') ? elementInner(html, (m.index || 0) + m[0].length, 'div') : ''
        const card = inner ? oldThing(m[1], inner, squashText) : undefined
        return card ? [moderatedIf(card, m[1], m[0] + inner)] : []
    })

// Who reads the page, by old reddit's r.setup: its "logged" name, and its
// "user_id", the account's id in base 10. Signed out, both are false.
const OLD_SETUP_REGEX = /<script(?![\w-])[^>]*>\s*r\.setup\(/i
const oldReader = (html: string) => {
    const setup = html.slice(html.search(OLD_SETUP_REGEX))
    const name = /"logged": (?:false|"([^"]+)")/.exec(setup)?.[1]
    const id = /"user_id": (\d+)/.exec(setup)?.[1]
    return {
        signedIn: !!name,
        ...(id && { reader: `t2_${Number(id).toString(36)}` }),
        ...(name && { readerName: name }),
    }
}
// Who reads it, by new reddit's frame (<shreddit-app> and the name on
// <shreddit-app-attrs>), or a batch's cards, where all name the same reader
const newReader = (html: string, cards: ProfileCard[]) => {
    const app = APP_TAG_REGEX.exec(html)
    if (!app) {
        const readers = new Set(cards.map(card => card.reader))
        const [only] = readers
        return readers.size === 1 && only ? { reader: only } : {}
    }
    const attrs = lowercaseAttrs(app[1])
    const reader = ownAttr(attrs, 'logged-in-user-id') || ''
    const name = USERNAME_REGEX.exec(html)?.[1]
    return {
        signedIn: ownAttr(attrs, 'user-logged-in') === 'true',
        ...(ACCOUNT_ID.test(reader) && { reader }),
        ...(name && { readerName: name }),
    }
}
// Old reddit's next page, by its link's after=
const oldNext = (html: string): string | null => {
    const after = /[?&]after=([^&#]*)/.exec(decodeEntities(OLD_NEXT_REGEX.exec(html)?.[1] || ''))?.[1] || ''
    return COMMENT_ID.test(after) || POST_ID.test(after) ? after : null
}

// By its own script: a comment's words can hold "logger.setup(" on any page
export const isOldPage = (html: string) => !APP_TAG_REGEX.test(html) && OLD_SETUP_REGEX.test(html)

// Who reads a page of either markup, by its frame, whatever the page shows
export const pageReader = (html: string): { signedIn?: boolean; reader?: string; readerName?: string } =>
    isOldPage(html) ? oldReader(html) : newReader(html, [])

// Whether a page in old reddit's markup, as www sends one to an account set to
// old reddit, shows a comment under this name (own-pages.ts readAsAuthor)
export const oldPageShows = (html: string, commentId: string, author: string): boolean =>
    isOldPage(html) &&
    oldCards(html).some(card => card.name === commentId && card.author.toLowerCase() === author.toLowerCase())

// What an item says, on its own page (own-pages.ts readAsAuthor), in its card's
// fields. A post is on that page as on a profile, and so is a comment in old
// reddit's markup; new reddit draws a comment its own way there. None where a
// stand-in of Reddit's, or what its author's edit left, is in their place.
export const wordsOnPage = (html: string, name: string): Partial<ProfileCard> | undefined => {
    const old = isOldPage(html)
    const card: Partial<ProfileCard> | undefined =
        !old && COMMENT_ID.test(name)
            ? { body: commentWords(html, name) }
            : (old ? oldCards(html) : newCards(html)).find(card => card.name === name)
    const words = card?.body || card?.title
    return words && !isTitleStandIn(words) ? card : undefined
}

// A profile page, or a batch of one, of either markup
export const readProfilePage = (html: string): ProfilePage => {
    const old = isOldPage(html)
    const cards = old ? oldCards(html) : newCards(html)
    return {
        old,
        ...(old ? oldReader(html) : newReader(html, cards)),
        cards,
        empty: (old ? OLD_EMPTY_REGEX : EMPTY_REGEX).test(html),
        next: old ? oldNext(html) : pageCursor(html),
    }
}

// The pages a walk reads at most, as walkListing's
const PROFILE_WALK_PAGES = 3

// What walkListing gives, and who read it: the first page's reader, by
// which every later batch is read too, or the walk ends there
export interface ProfileWalk extends ViewerListing {
    signedIn?: boolean
    reader?: string
    readerName?: string
    // The tab's first page showed its mark for no items
    empty?: true
    // Why a later page ended the walk, for the log
    stopped?: string
    // Where the walk can go on later (walkProfilePages' from): the address of
    // the batch after the last page read, null at the tab's end. None where a
    // page ended the walk.
    next?: string | null
}

// Who a walk's first page reads as, against the account meant to read it: by
// name where the page gives one, which Reddit never changes, else by the
// account's id (t2_…). The person's own pages (own-pages.ts) and the second
// account's (viewer-lookup.ts) trust a page only read as that account.
export type Reader = 'same' | 'another account' | 'signed out' | 'unknown'
export const readerOf = (
    walk: Pick<ProfileWalk, 'signedIn' | 'reader' | 'readerName'>,
    name: string,
    id: string,
): Reader => {
    if (walk.signedIn === false) return 'signed out'
    if (walk.readerName) return walk.readerName.toLowerCase() === name.toLowerCase() ? 'same' : 'another account'
    if (walk.reader && id) return walk.reader === id ? 'same' : 'another account'
    return 'unknown'
}

// Where a walk goes on from: the address a walk gave as its next, and the
// reader of that walk's first page, by whom the batch has to be read too
export interface WalkFrom {
    url: string
    reader: string
}

// A person's comments or posts tab, newest first, as viewer-lookup.ts
// walkListing walks the JSON: a batch after the first page only while goOn
// says the pages so far don't reach far enough, at most maxPages. Only the
// person's own cards count. Its floor is where the last page read ends, the
// id its next batch's cursor names, never its smallest id, as a pinned post
// sits first whatever its age; oldest leaves a pinned post out for the same
// reason. A failed first page gives the error, a 429 on any page too; any
// other failure of a later page only ends the walk. On new reddit's markup a
// batch comes from the profile's own feed (new.ts buildPartialUrl), on old
// reddit's from the next page, 100 at a time. With from, the walk goes on from
// a batch an earlier walk stopped before, as that walk's later pages, read by
// its first page's reader.
export const walkProfilePages = async (
    fetchHtml: FetchHtml,
    username: string,
    tab: 'comments' | 'submitted',
    goOn: (walked: ViewerListing) => boolean,
    maxPages = PROFILE_WALK_PAGES,
    from?: WalkFrom,
): Promise<ProfileWalk> => {
    const kind = tab === 'comments' ? 't1_' : 't3_'
    const tabName = tab === 'comments' ? 'comments' : 'posts'
    const owner = username.toLowerCase()
    const items = new Map<string, ProfileCard>()
    let floor = Infinity
    let oldest: number | undefined
    let first: ProfilePage | undefined = from && {
        old: false,
        cards: [],
        empty: false,
        next: null,
        reader: from.reader,
    }
    const ownCards = (page: ProfilePage) =>
        page.cards.filter(card => card.name.startsWith(kind) && card.author.toLowerCase() === owner)
    const walked = (): ProfileWalk => ({
        items,
        floor,
        ...(oldest !== undefined && { oldest }),
        ...(first?.signedIn !== undefined && { signedIn: first.signedIn }),
        ...(first?.reader && { reader: first.reader }),
        ...(first?.readerName && { readerName: first.readerName }),
        ...(first?.empty && { empty: true as const }),
    })
    let url = from?.url ?? buildTabUrl(username, tabName)
    const start = from ? 1 : 0
    for (let page = start; page < start + maxPages; page++) {
        // A page the walk can read: one with the person's cards, their tab's
        // mark for none, or later, the small fragment that can end a tab
        const readableAs = (read: ProfilePage, html: string) =>
            ownCards(read).length > 0 ||
            read.empty ||
            (page > 0 && !read.cards.length && read.next === null && isEndFragment(html))
        const readable = (html: string) => readableAs(readProfilePage(html), html)
        let html: string
        let read: ProfilePage
        try {
            html = await fetchHtml(url, readable)
            read = readProfilePage(html)
            // A first page's challenge, solved once, as new.ts fetchFirstPage does
            const solved = page || readableAs(read, html) ? null : solveChallenge(html, url)
            if (solved) {
                html = await fetchHtml(solved, readable)
                read = readProfilePage(html)
            }
        } catch (err) {
            const status = failedStatus(err)
            const error = String((err as Error)?.message || err).slice(0, 160)
            if (page > 0 && status !== 429) return { ...walked(), stopped: error }
            return { ...walked(), ...(status ? { status } : {}), error }
        }
        if (!readableAs(read, html)) {
            const error = `${tab} page unreadable: ${describePageForDiag(html)}`
            return page ? { ...walked(), stopped: error } : { ...walked(), error }
        }
        const own = ownCards(read)
        if (page === 0) first = read
        // A first page with none of the person's cards shows their tab empty.
        // A later one that is the small fragment ending a tab, nothing on it
        // and no cursor, is the tab's end too, as a page without a cursor is
        // to the logged-out reader (new.ts addPage) and an end of the JSON's
        // is to walkListing (review 2's M7). One with only other people's
        // cards ends the walk where it is.
        if (!own.length) {
            const ends = !page || (!read.cards.length && read.next === null && isEndFragment(html))
            return ends ? { ...walked(), floor: 0, next: null } : { ...walked(), next: null }
        }
        if (read.reader !== first?.reader) return { ...walked(), stopped: 'a later page read as another account' }
        for (const card of own) {
            items.set(card.name, card)
            const created = card.created_utc * 1000
            if (created > 0 && !card.stickied) oldest = Math.min(oldest ?? created, created)
        }
        if (read.next === null) return { ...walked(), floor: 0, next: null }
        const last = own[own.length - 1]
        const end = (read.old ? fullnameValue(read.next) : decodeCursorValue(read.next)) ?? fullnameValue(last.name)
        floor = Math.min(floor, end)
        url = read.old
            ? `${newReddit}/user/${encodeURIComponent(username)}/${tab}/?sort=new&limit=100&after=${read.next}`
            : buildPartialUrl(username, tabName, read.next)
        if (!goOn(walked())) break
    }
    return { ...walked(), next: url }
}
