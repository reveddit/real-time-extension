// Reddit's web pages in the shape its JSON gives, for what reveddit.com asks the
// bridge once Reddit refuses the JSON (bridge-pages.ts). Read from the page's
// text, as Chrome's worker has no DOM, in both markups: new reddit's, and old
// reddit's, which www sends an account set to it.
//
// A page's verdicts come from the rules the checks use (new.ts readCommentTag
// and readOwnPostPage), so the site never says more of an item than they do. An
// item whose state can't be told gets none: it's never called removed. What the
// JSON has and a page doesn't is left out, never made up.

import {
    DELETED_AUTHOR,
    getFullIDsFromPath,
    isErasedText,
    isPlaceholderText,
    isRedditRemovalText,
    utcMs,
    VIEWER_BLOCKED,
} from '../common'
import { getMarkupConfig } from '../markup-config'
import { newReddit } from './common'
import {
    cardMarkedRemoved,
    classesOf,
    decodeEntities,
    editOf,
    elementInner,
    hasBareAttr,
    isModeratorView,
    isTakenDown,
    lowercaseAttrs,
    ownAttr,
    pageCursor,
    readCommentTag,
    readOwnPostPage,
    slotMarkup,
    squashText,
} from './new'
import {
    CardMarkup,
    isOldPage,
    jsonPath,
    newCardMarkup,
    newComment as newCommentCard,
    newPost as newPostCard,
    oldThing,
    pageReader,
    ProfileCard,
    readProfilePage,
    tagIn,
} from './profile-cards'
import { toMarkdown } from './to-markdown'

type Data = Record<string, any>
export interface Thing {
    kind: 't1' | 't3' | 'more'
    data: Data
}
const comment = (data: Data): Thing => ({ kind: 't1', data })
const post = (data: Data): Thing => ({ kind: 't3', data })

const COMMENT_ID = /^t1_[a-z0-9]+$/
const ACCOUNT_ID = /^t2_[a-z0-9]+$/
const NUMBER = /^-?\d+(?:\.\d+)?$/
const numberIn = (value: string | undefined) => (NUMBER.test(value || '') ? Number(value) : undefined)
const REMOVED = '[removed]'
const DELETED = '[deleted]'
const REMOVED_BY_REDDIT = '[ Removed by Reddit ]'

// A box's words as the JSON has them. A stand-in of Reddit's stays as it is.
const words = (markup: string): string => {
    const text = squashText(markup)
    return isPlaceholderText(text) || text === VIEWER_BLOCKED ? text : toMarkdown(markup)
}
// The first <name> tag's attributes in markup, lowercased, and as written
const tagAttrsIn = (markup: string, name: string) =>
    new RegExp(`<${name}(?![\\w-])([^>]*)>`, 'i').exec(markup)?.[1] ?? undefined
const attrsIn = (markup: string, name: string) => lowercaseAttrs(tagAttrsIn(markup, name) || '')
const elementIn = (markup: string, name: string, accepts: (tagAttrs: string) => boolean = () => true) => {
    for (const m of markup.matchAll(new RegExp(`<${name}(?![\\w-])([^>]*)>`, 'gi'))) {
        if (accepts(m[1])) return elementInner(markup, (m.index || 0) + m[0].length, name)
    }
    return undefined
}
const flairIn = (markup: string | undefined) => {
    const flair = elementIn(markup || '', 'div', attrs => classesOf(attrs).includes('flair-content'))
    return flair === undefined ? undefined : squashText(flair) || undefined
}
// A card's fields the JSON has too
const jsonFields = ({
    overflowMenu: _menu,
    reader: _reader,
    moderated: _moderated,
    marked: _marked,
    ...fields
}: ProfileCard) => fields
// The JSON's edited: false, when, or true where no time is given
const editedJson = (edit: number) => (edit > 0 ? Math.floor(edit / 1000) : edit !== 0)
// Old reddit's, in the item's own part. New reddit marks a comment's (new.ts
// editOf) and never a post's.
const oldEdited = (inner: string) => {
    const tag = [...inner.matchAll(/<time(?![\w-])([^>]*)>/gi)].find(([, attrs]) =>
        classesOf(attrs).includes('edited-timestamp'),
    )
    return tag ? Math.floor(utcMs(ownAttr(lowercaseAttrs(tag[1]), 'datetime')) / 1000) || true : false
}

// ---------------------------------------------------------------------------
// Posts, on their own page, a profile or a community's page
// ---------------------------------------------------------------------------

// Whose view a post's markup shows, and whether it would show a removal's mark:
// new reddit's on the post's own page, to all but its moderators
interface PostView {
    isModerated: boolean
    tellsRemoval: boolean
}
// What the JSON says of a post its page shows removed or deleted. Who removed it
// only where the page names them: Reddit's banner alone doesn't.
const removedPost = (by?: 'moderator' | 'content_takedown' | 'deleted'): Data => ({
    is_robot_indexable: false,
    is_crosspostable: false,
    ...(by && { removed_by_category: by }),
    ...(by === 'content_takedown' && { removal_reason: 'legal' }),
})
const DELETED_BY_USER = /^\[\s*deleted by user\s*\]$/i
const LIVE_POST: Data = { is_robot_indexable: true, is_crosspostable: true }
// A list's cards carry no banner, even for a removed post (reddit.md), and old
// reddit shows an author their own removed post like any other, on its page too.
// But where a signed-in reader may crosspost one, its card says so, as the JSON's
// is_crosspostable does: on the saved pages, in both markups, every post others
// can see says so and no removed one does, and the saved JSON never has it true
// for a removed or deleted post. A card without it says nothing: no card has it
// signed out, nor new reddit's of a post on its own page.
const newMayCrosspost = ({ inner }: CardMarkup, name: string) => {
    const menu = tagIn(inner, 'shreddit-post-overflow-menu', 'post-id', name)
    return !!menu && hasBareAttr(menu[1], 'is-crosspostable')
}
const oldMayCrosspost = ({ inner }: CardMarkup) =>
    [...inner.matchAll(/<a(?![\w-])([^>]*)>/gi)].some(([, attrs]) => classesOf(attrs).includes('post-crosspost-button'))
// Whether a moderator's view (new.ts isModeratorView) marks an item removed: by
// the mark the checks go by, or by any other verdict there but an approval. The
// saves have MOD_REMOVED and MOD_APPROVED alone, and Reddit may have more.
const ACTION_ROW_REGEX = /<shreddit-comment-action-row(?![\w-])([^>]*)>/gi
const isHiddenByModerators = ({ attrs, whole }: Pick<CardMarkup, 'attrs' | 'whole'>, name: string): boolean => {
    if (cardMarkedRemoved(attrs, whole, name)) return true
    const rows = [...whole.matchAll(ACTION_ROW_REGEX)]
        .map(([, row]) => lowercaseAttrs(row))
        .filter(row => ownAttr(row, 'comment-id') === name)
    return [lowercaseAttrs(attrs), ...rows].some(tag => {
        const verdict = ownAttr(tag, 'moderation-verdict')
        return !!verdict && !/APPROVED$/.test(verdict)
    })
}
// tellsRemoval: whether the markup would show a removal's mark, so that none says
// others can see the post
const postState = (
    card: ProfileCard,
    markup: CardMarkup,
    { isModerated, tellsRemoval }: PostView,
    mayCrosspost: boolean,
): Data => {
    // A moderator's view shows it whole. toPublicView hides it, as on the JSON.
    if (isModerated && isHiddenByModerators(markup, card.name)) return { ...removedPost(), removed: true }
    // The author's own view: their card's menu marks it
    if (card.is_robot_indexable === false) return removedPost()
    // Before its title, which its author may have typed as one of Reddit's stand-ins
    if (mayCrosspost) return LIVE_POST
    const title = card.title || ''
    if (isRedditRemovalText(title)) return removedPost('content_takedown')
    if (DELETED_BY_USER.test(title)) return removedPost('deleted')
    // As its author would see it on a profile's own page (asAuthor), where every
    // view is a moderator's
    const { verdict } = readOwnPostPage(markup.whole, card.name, false, isModerated)
    if (verdict === 'removed') return removedPost('moderator')
    if (verdict === 'deleted') return removedPost('deleted')
    if (verdict === 'reddit') return removedPost('content_takedown')
    if (verdict === 'held') return removedPost()
    return verdict === 'live' && tellsRemoval ? LIVE_POST : {}
}
const selftextOf = (card: ProfileCard, state: Data): string => {
    if (state.is_robot_indexable !== false || state.removed || card.is_robot_indexable === false) {
        return card.selftext || ''
    }
    if (state.removed_by_category === 'deleted') return DELETED
    return card.selftext || REMOVED
}
const PROFILE_COMMUNITY = /^u_/i
const postJson = (card: ProfileCard, markup: CardMarkup, more: Data, view: PostView, mayCrosspost: boolean): Thing => {
    const state = postState(card, markup, view, mayCrosspost)
    const isGone = !card.author || state.removed_by_category === 'deleted'
    const isSelf = more.is_self === true
    const fields = jsonFields(card)
    const permalink = jsonPath(card.permalink)
    return post({
        ...fields,
        ...more,
        permalink,
        id: card.name.slice(3),
        author: isGone ? DELETED_AUTHOR : card.author,
        ...(isGone && { author_fullname: undefined }),
        selftext: isSelf ? selftextOf(card, state) : card.selftext || '',
        url: isSelf || !card.url ? newReddit + permalink : card.url,
        subreddit_name_prefixed: PROFILE_COMMUNITY.test(card.subreddit || '')
            ? `u/${(card.subreddit || '').slice(2)}`
            : `r/${card.subreddit}`,
        score: card.score ?? 1,
        ...(card.score === undefined && { hide_score: true }),
        over_18: !!card.over_18,
        locked: !!card.locked,
        stickied: !!card.stickied,
        removal_reason: null,
        removed_by_category: null,
        ...state,
    })
}
// New reddit's <shreddit-post>
const newPostJson = (markup: CardMarkup, view: PostView): Thing | undefined => {
    const card = newPostCard(markup.attrs, markup.inner, words)
    if (!card) return undefined
    const attrs = lowercaseAttrs(markup.attrs)
    const value = (key: string) => decodeEntities(ownAttr(attrs, key) || '')
    const has = (key: string) => hasBareAttr(markup.attrs, key)
    const flair = flairIn(elementIn(markup.inner, 'shreddit-post-flair'))
    return postJson(
        card,
        markup,
        {
            num_comments: numberIn(value('comment-count')) ?? 0,
            domain: value('domain'),
            // A crosspost of a text post has that post's domain
            is_self:
                value('post-type') === 'text' ||
                (value('post-type') !== 'crosspost' && /^self\./.test(value('domain'))),
            ...(numberIn(value('upvote-ratio')) !== undefined && { upvote_ratio: numberIn(value('upvote-ratio')) }),
            ...(value('subreddit-id') && { subreddit_id: value('subreddit-id') }),
            spoiler: has('spoiler'),
            archived: has('archived'),
            contest_mode: has('is-contest-mode'),
            link_flair_text: flair ?? null,
        },
        view,
        newMayCrosspost(markup, card.name),
    )
}

// ---------------------------------------------------------------------------
// Old reddit's .thing: each one's own part, up to the box its replies are in,
// and the one it's in, found in one pass over the page's divs
// ---------------------------------------------------------------------------
interface OldThing extends CardMarkup {
    classes: string[]
    attributes: Record<string, string>
    // t1_ or t3_: of a removed or deleted one, by its address
    name: string
    parent?: OldThing
}
const DIV_REGEX = /<(\/?)div(?![\w-])((?:[^>"]*"[^"]*")*[^>"]*)>/gi
const oldThings = (html: string): OldThing[] => {
    const things: OldThing[] = []
    // The divs open here, with the thing each is, or whose replies it holds
    const open: { thing?: OldThing; from: number; replies?: OldThing }[] = []
    const endOwn = (thing: OldThing, from: number, at: number) => {
        if (thing.inner) return
        thing.inner = html.slice(from, at)
        thing.whole = `<div${thing.attrs}>${thing.inner}`
    }
    for (const m of html.matchAll(DIV_REGEX)) {
        const at = m.index || 0
        if (m[1]) {
            const closed = open.pop()
            if (closed?.thing) endOwn(closed.thing, closed.from, at)
            continue
        }
        const from = at + m[0].length
        const classes = classesOf(m[2])
        const around = open[open.length - 1]
        if (around?.thing && classes.includes('child')) {
            endOwn(around.thing, around.from, at)
            open.push({ from, replies: around.thing })
            continue
        }
        if (!classes.includes('thing')) {
            open.push({ from, ...(around?.replies && { replies: around.replies }) })
            continue
        }
        const attributes = lowercaseAttrs(m[2])
        const [postId, commentId] = getFullIDsFromPath(decodeEntities(ownAttr(attributes, 'data-permalink') || ''))
        const thing: OldThing = {
            tag: 'div',
            attrs: m[2],
            inner: '',
            whole: '',
            classes,
            attributes,
            name: ownAttr(attributes, 'data-fullname') || (classes.includes('comment') ? commentId : postId) || '',
            ...(around?.replies && { parent: around.replies }),
        }
        things.push(thing)
        open.push({ thing, from })
    }
    return things
}
const oldPostJson = (thing: OldThing, view: PostView): Thing | undefined => {
    const card = oldThing(thing.attrs, thing.inner, words, thing.name)
    if (!card) return undefined
    const value = (key: string) => decodeEntities(ownAttr(thing.attributes, key) || '')
    const flair = elementIn(thing.inner, 'span', attrs => classesOf(attrs).includes('linkflairlabel'))
    return postJson(
        card,
        thing,
        {
            num_comments: numberIn(value('data-comments-count')) ?? 0,
            domain: value('data-domain'),
            is_self: thing.classes.includes('self'),
            ...(value('data-subreddit-fullname') && { subreddit_id: value('data-subreddit-fullname') }),
            ...(value('data-subreddit-type') && { subreddit_type: value('data-subreddit-type') }),
            spoiler: value('data-spoiler') === 'true',
            edited: oldEdited(thing.inner),
            link_flair_text: (flair && squashText(flair)) || null,
        },
        view,
        oldMayCrosspost(thing),
    )
}

// ---------------------------------------------------------------------------
// A thread's page
// ---------------------------------------------------------------------------

export interface PageReader {
    signedIn?: boolean
    reader?: string
    readerName?: string
}
// Replies the page left out: how many, and whose, or the thread's own
interface LeftOut {
    parent: string
    count: number
    ids: string[]
}
export interface ThreadPage extends PageReader {
    post: Thing
    comments: Thing[]
    leftOut: LeftOut[]
    // The comment a page was opened at, which it shows among others
    focus?: string
}

// What the JSON shows of a comment's author and words, by what its page does
const commentState = (verdict: string, author: string, body: string | undefined, takenDown: boolean): Data => {
    const isGone = !author || author === DELETED_AUTHOR
    if (author === VIEWER_BLOCKED || body === VIEWER_BLOCKED) return { author: VIEWER_BLOCKED, body: VIEWER_BLOCKED }
    if (verdict === 'removed') return { author: DELETED_AUTHOR, body: REMOVED }
    if (verdict === 'deleted' && isGone) return { author: DELETED_AUTHOR, body: DELETED }
    if (takenDown) return { author, body: REMOVED_BY_REDDIT, removal_reason: 'legal' }
    return { author: author || DELETED_AUTHOR, body: body ?? '' }
}
const isGoneComment = ({ author, body }: Data) => author === DELETED_AUTHOR && isErasedText(body)

interface ThreadContext {
    post: Data
    isModerated: boolean
}
const commentJson = (
    name: string,
    parent: string,
    { post: { name: link, permalink, subreddit, subreddit_id, subreddit_type } }: ThreadContext,
    state: Data,
    more: Data,
): Thing => {
    const { author_fullname, author_flair_text, is_submitter, ...fields } = more
    return comment({
        name,
        id: name.slice(3),
        parent_id: parent || link,
        link_id: link,
        permalink: `${permalink}${name.slice(3)}/`,
        subreddit,
        ...(subreddit_id && { subreddit_id }),
        ...(subreddit_type && { subreddit_type }),
        removal_reason: null,
        ...fields,
        // The JSON says nothing more of who wrote a removed or deleted one
        is_submitter: !isGoneComment(state) && !!is_submitter,
        author_flair_text: isGoneComment(state) ? null : (author_flair_text ?? null),
        ...(author_fullname && state.author !== DELETED_AUTHOR && { author_fullname }),
        ...state,
    })
}

// New reddit's comments, nested in the page's tree, and between them the
// buttons that fetch what the page left out. A button gives the number of
// replies it hides; the thread's own, at its end, says only that there are more.
const COMMENT_PIECES_REGEX =
    /<(\/?)shreddit-comment(?![\w-])([^>]*)>|<faceplate-partial(?![\w-])([^>]*\/svc\/shreddit\/more-comments\/[^>]*)>/gi
const LEFT_OUT_NUMBER_REGEX = /<faceplate-number(?![\w-])[^>]*\snumber="(\d+)"/i
const TREE_REGEX = /<shreddit-comment-tree(?![\w-])([^>]*)>/i
const newThreadComments = (
    html: string,
    context: ThreadContext,
): Pick<ThreadPage, 'comments' | 'leftOut' | 'focus'> => {
    const { commentIdAttributes, commentTextSlots } = getMarkupConfig()
    const idIn = (attrs: Record<string, string>) =>
        commentIdAttributes.map(key => ownAttr(attrs, key.toLowerCase())).find(id => COMMENT_ID.test(id || '')) || ''
    interface OpenComment {
        name: string
        parent: string
        tagAttrs: string
        tag: string
        from: number
        own?: string
    }
    const all: OpenComment[] = []
    const open: OpenComment[] = []
    const leftOut: LeftOut[] = []
    let hasMoreAtEnd = false
    const pieces = [...html.matchAll(COMMENT_PIECES_REGEX)]
    pieces.forEach((m, i) => {
        const at = m.index || 0
        const around = open[open.length - 1]
        if (m[3]) {
            if (/[?&;]top-level=1\b/.test(m[3])) {
                hasMoreAtEnd = true
                return
            }
            // Its number, up to whatever comes next
            const until = pieces[i + 1]?.index ?? html.length
            const count = Number(LEFT_OUT_NUMBER_REGEX.exec(html.slice(at + m[0].length, until))?.[1])
            if (around) leftOut.push({ parent: around.name, count: count || 1, ids: [] })
            return
        }
        if (around && around.own === undefined) around.own = html.slice(around.from, at)
        if (m[1]) {
            open.pop()
            return
        }
        const attrs = lowercaseAttrs(m[2])
        const parent = ownAttr(attrs, 'parentid') || ''
        const next: OpenComment = {
            name: idIn(attrs),
            parent: COMMENT_ID.test(parent) ? parent : around?.name || '',
            tagAttrs: m[2],
            tag: m[0],
            from: at + m[0].length,
        }
        if (next.name) all.push(next)
        open.push(next)
    })
    const comments = all.map(({ name, parent, tagAttrs, tag, from, own = html.slice(from) }) => {
        const attrs = lowercaseAttrs(tagAttrs)
        const value = (key: string) => decodeEntities(ownAttr(attrs, key) || '')
        const part = { tagAttrs, attrs, own }
        const box = slotMarkup(own, commentTextSlots)
        const state = commentState(
            readCommentTag(part).verdict,
            value('author'),
            box === undefined ? undefined : words(box),
            isTakenDown(part),
        )
        const badges = tagAttrsIn(own, 'shreddit-comment-badges') || ''
        const row = tagAttrsIn(own, 'shreddit-comment-action-row') || ''
        const isScoreHidden = hasBareAttr(row, 'is-score-hidden')
        const score = numberIn(value('score'))
        const flair = elementIn(own, 'author-flair-event-handler')
        const accountId = ownAttr(attrsIn(own, 'author-flair-event-handler'), 'userid') || ''
        return commentJson(name, parent, context, state, {
            created_utc: Math.floor(utcMs(value('created')) / 1000),
            edited: editedJson(editOf(own)),
            score: score ?? 1,
            ...((isScoreHidden || score === undefined) && { score_hidden: true }),
            is_submitter: hasBareAttr(tagAttrs, 'is-op'),
            distinguished: (ownAttr(lowercaseAttrs(badges), 'distinguished-as') || '').toLowerCase() || null,
            stickied: hasBareAttr(badges, 'stickied'),
            locked: hasBareAttr(badges, 'locked'),
            collapsed: hasBareAttr(tagAttrs, 'collapsed'),
            ...(ACCOUNT_ID.test(accountId) && { author_fullname: accountId }),
            author_flair_text: flairIn(flair),
            ...(context.isModerated &&
                isHiddenByModerators({ attrs: tagAttrs, whole: tag + own }, name) && { removed: true }),
        })
    })
    const tree = lowercaseAttrs(TREE_REGEX.exec(html)?.[1] || '')
    const focus = idIn(tree)
    const total = numberIn(ownAttr(tree, 'total-comments') ?? ownAttr(tree, 'totalcomments')) || 0
    // Reddit has sent thread pages without any of their comments (reddit.md; a page
    // saved in 2026-11 counts 25), which say nothing of them either
    if (hasMoreAtEnd || (!comments.length && total)) {
        const counted = comments.length + leftOut.reduce((sum, { count }) => sum + count, 0)
        leftOut.push({ parent: '', count: Math.max(1, total - counted), ids: [] })
    }
    return { comments, leftOut, ...(focus && { focus }) }
}

const MORE_IDS_REGEX = /\bmorechildren\(this,(?:[^,]*,){2}\s*'([^']*)'/
// Where its "parent" link leads: to its place on the page, or to its own page
const parentLinked = (inner: string): string => {
    const link = [...inner.matchAll(/<a(?![\w-])([^>]*)>/gi)]
        .map(([, attrs]) => lowercaseAttrs(attrs))
        .find(attrs => ownAttr(attrs, 'data-event-action') === 'parent')
    const href = decodeEntities((link && ownAttr(link, 'href')) || '')
    const place = /^#([a-z0-9]+)$/.exec(href)?.[1]
    return place ? 't1_' + place : getFullIDsFromPath(href.replace(/^https?:\/\/[^/]+/, ''))[1] || ''
}
const oldThreadComments = (things: OldThing[], context: ThreadContext): Pick<ThreadPage, 'comments' | 'leftOut'> => {
    const comments: Thing[] = []
    const leftOut: LeftOut[] = []
    for (const thing of things) {
        const parent = thing.parent?.name || ''
        if (thing.classes.includes('morechildren')) {
            const ids = decodeEntities(MORE_IDS_REGEX.exec(thing.inner)?.[1] || '')
                .split(/[,:]/)
                .filter(id => COMMENT_ID.test(id))
                .map(id => id.slice(3))
            const number = /\d[\d.,]*/.exec(
                elementIn(thing.inner, 'span', attrs => classesOf(attrs).includes('gray')) || '',
            )
            leftOut.push({ parent, count: Number(number?.[0].replace(/\D/g, '')) || ids.length || 1, ids })
            continue
        }
        // "continue this thread", which the JSON gives as none left out
        if (thing.classes.includes('morerecursion')) leftOut.push({ parent, count: 0, ids: [] })
        if (!thing.classes.includes('comment') || !COMMENT_ID.test(thing.name)) continue
        const card = oldThing(thing.attrs, thing.inner, words, thing.name)
        if (!card) continue
        const parentName = parent || parentLinked(thing.inner)
        const isTakedown = getMarkupConfig().redditRemovalClasses.some(name => {
            const box = elementIn(thing.whole, 'div', attrs => classesOf(attrs).includes(name))
            return box !== undefined
        })
        const verdict = card.author ? '' : card.body === REMOVED ? 'removed' : card.body === DELETED ? 'deleted' : ''
        const flair = elementIn(thing.inner, 'span', attrs => classesOf(attrs).includes('flair'))
        const author = [...thing.inner.matchAll(/<a(?![\w-])([^>]*)>/gi)].find(m => classesOf(m[1]).includes('author'))
        const authorClasses = author ? classesOf(author[1]) : []
        comments.push(
            commentJson(
                thing.name,
                parentName,
                context,
                commentState(verdict, card.author, card.body, !!card.author && isTakedown),
                {
                    created_utc: card.created_utc,
                    edited: oldEdited(thing.inner),
                    score: card.score ?? 1,
                    ...(card.score === undefined && { score_hidden: true }),
                    is_submitter: authorClasses.includes('submitter'),
                    distinguished: ['moderator', 'admin'].find(role => authorClasses.includes(role)) || null,
                    stickied: thing.classes.includes('stickied'),
                    locked: thing.classes.includes('locked'),
                    collapsed: thing.classes.includes('collapsed'),
                    ...(card.author_fullname && { author_fullname: card.author_fullname }),
                    author_flair_text: flair && squashText(flair),
                    ...(context.isModerated && isHiddenByModerators(thing, thing.name) && { removed: true }),
                },
            ),
        )
    }
    return { comments, leftOut }
}

// What a page's own data say of its community (new reddit): its name in its own
// case, whether it's 18+, quarantined or closed to others
const PAGE_DATA_TAGS = ['reddit-page-data', 'shreddit-screenview-data']
const pageData = (html: string): Data[] =>
    PAGE_DATA_TAGS.flatMap(tag => {
        try {
            return [JSON.parse(decodeEntities(ownAttr(attrsIn(html, tag), 'data') || '')) as Data]
        } catch {
            return []
        }
    })
// Whether it's public, restricted or private. A thread's page names it. A
// community's own has it in its header alone, as a word in the reader's language
// beside a drawing, which was world-outline in 2025 and is browser since for a
// public one. The saves have no other kind, so one whose drawing isn't known and
// whose word isn't English gets none.
const PUBLIC_ICONS = new Set(['browser', 'world-outline'])
const TYPE_WORDS = new Set(['public', 'restricted', 'private'])
const communityType = (html: string): string | undefined => {
    const named = ownAttr(attrsIn(html, 'protected-community-modal'), 'subreddittype')
    if (named) return named
    const header = elementIn(html, 'shreddit-subreddit-header') || ''
    for (const [, attrs, beside] of header.matchAll(/<svg(?=\s)([^>]*)>[\s\S]*?<\/svg>([^<]*)/gi)) {
        const word = squashText(beside).toLowerCase()
        if (TYPE_WORDS.has(word)) return word
        if (word && PUBLIC_ICONS.has(ownAttr(lowercaseAttrs(attrs), 'icon-name') || '')) return 'public'
    }
    return undefined
}

// A thread's page, where it is this thread's: by its post, and on new reddit the
// tree its comments are in, never by its title or address, as Reddit has served
// its front page for a thread's (reddit.md)
export const readThreadPage = (html: string, postId: string): ThreadPage | undefined => {
    const isModerated = isModeratorView(html)
    if (isOldPage(html)) {
        const things = oldThings(html)
        const thing = things.find(({ classes, name }) => classes.includes('link') && name === postId)
        const thread = thing && oldPostJson(thing, { isModerated, tellsRemoval: false })
        if (!thread) return undefined
        const comments = things.filter(({ classes }) => !classes.includes('link'))
        return { ...pageReader(html), post: thread, ...oldThreadComments(comments, { post: thread.data, isModerated }) }
    }
    const markup = newCardMarkup(html).find(
        ({ tag, attrs }) => tag === 'shreddit-post' && ownAttr(lowercaseAttrs(attrs), 'id') === postId,
    )
    const thread = markup && newPostJson(markup, { isModerated, tellsRemoval: !isModerated })
    if (!thread || !TREE_REGEX.test(html)) return undefined
    const type = communityType(html)
    const about = pageData(html).map(data => data.subreddit || {})
    if (about.some(({ quarantined, isQuarantined }) => quarantined === true || isQuarantined === true)) {
        thread.data.quarantine = true
    }
    if (PROFILE_COMMUNITY.test(thread.data.subreddit || '')) thread.data.subreddit_type = 'user'
    else if (type) thread.data.subreddit_type = type
    return { ...pageReader(html), post: thread, ...newThreadComments(html, { post: thread.data, isModerated }) }
}

// The JSON's wrapper of a list
export const listing = (children: Thing[], after: string | null = null) => ({
    kind: 'Listing',
    data: { after, before: null, children },
})

// The comment a page was opened at, what's under it, and as many of those above it
// as were asked for, as the page shows the rest of the thread around them. None
// where its page has no such comment, as the JSON has it of one removed. Undefined
// where the page isn't that comment's.
const aroundComment = ({ comments, leftOut, focus }: ThreadPage, name: string, above: number): Thing[] | undefined => {
    const byName = new Map(comments.map(thing => [thing.data.name as string, thing]))
    // Old reddit's page doesn't say which it was opened at
    if (focus ? focus !== name : comments.length && !byName.has(name)) return undefined
    // A page that came without any comments doesn't say that this one is gone
    if (!comments.length && leftOut.length) return undefined
    const kept = new Set(byName.has(name) ? [name] : [])
    // A page lists each comment before its replies
    for (const { data } of comments) if (kept.has(data.parent_id)) kept.add(data.name)
    let top = name
    for (let i = 0; i < above; i++) {
        const parent: string = byName.get(top)?.data.parent_id || ''
        if (!byName.has(parent)) break
        kept.add((top = parent))
    }
    return comments.filter(({ data }) => kept.has(data.name))
}
// A thread as its JSON has it: its post, then its comments in one flat list, as
// the site asks for them, with what the page left out at the end
export const threadJson = (page: ThreadPage, comment?: string, above = 0) => {
    const comments = comment ? aroundComment(page, comment, above) : page.comments
    if (!comments) return undefined
    // Of the comments above a linked one, the JSON doesn't count the other replies
    const isUnder = new Set(comments.map(({ data }) => data.name))
    if (comment) {
        for (const { data } of comments) {
            if (data.name === comment) break
            isUnder.delete(data.name)
        }
    }
    const left = page.leftOut
        .filter(({ parent }) => !comment || isUnder.has(parent))
        .map(({ parent, count, ids }): Thing => ({
            kind: 'more',
            data: { count, parent_id: parent || page.post.data.name, children: ids },
        }))
    return [listing([page.post]), listing([...comments, ...left])]
}

// ---------------------------------------------------------------------------
// A list: a profile's tab, a batch of one, or a community's page
// ---------------------------------------------------------------------------

export interface ListPage extends PageReader {
    old: boolean
    items: Thing[]
    // The tab's own mark for no items (profile-cards.ts ProfilePage)
    empty: boolean
    // Where the next batch starts, null at the end
    next: string | null
    // The order the page's next address names (new reddit), and over which time
    sort?: string
    t?: string
}

// A thread's path in an item's: up to its title, where the path has one
const THREAD_PATH_REGEX = /^\/r\/[^/]+\/comments\/[^/]+\/(?:(?!comment\/)[^/]+\/)?/
const profileCommentJson = (card: ProfileCard, markup: CardMarkup, isModerated: boolean): Thing => {
    const { body = '', ...fields } = jsonFields(card)
    const permalink = jsonPath(card.permalink)
    const thread = THREAD_PATH_REGEX.exec(permalink)?.[0]
    return comment({
        ...fields,
        permalink,
        id: card.name.slice(3),
        body,
        ...(thread && { link_permalink: newReddit + thread }),
        score: card.score ?? 1,
        ...(card.score === undefined && { score_hidden: true }),
        locked: !!card.locked,
        removal_reason: null,
        ...(isModerated && isHiddenByModerators(markup, card.name) && { removed: true }),
    })
}
const newItems = (html: string): Thing[] =>
    newCardMarkup(html).flatMap(markup => {
        const isModerated = isModeratorView(markup.whole)
        if (markup.tag === 'shreddit-post') return newPostJson(markup, { isModerated, tellsRemoval: false }) ?? []
        const card = newCommentCard(markup.attrs, markup.inner, words)
        return card ? profileCommentJson(card, markup, isModerated) : []
    })
const oldItems = (html: string): Thing[] =>
    oldThings(html).flatMap(thing => {
        const isModerated = isModeratorView(thing.whole)
        if (thing.classes.includes('link')) return oldPostJson(thing, { isModerated, tellsRemoval: false }) ?? []
        const card = thing.classes.includes('comment') && oldThing(thing.attrs, thing.inner, words, thing.name)
        return card ? profileCommentJson(card, thing, isModerated) : []
    })
// Only as a tag's own address: a comment's words can hold one too
const NEXT_ADDRESS_REGEX =
    /<faceplate-partial(?=\s)[^>]*\ssrc="\/svc\/shreddit\/(?:profiles\/profile_[a-z]+-more-posts|community-more-posts)\/([a-z]+)\/\?([^"\s]*)/
export const readListPage = (html: string): ListPage => {
    const { old, empty, next, signedIn, reader, readerName } = readProfilePage(html)
    const [, sort, query = ''] = NEXT_ADDRESS_REGEX.exec(html) || []
    const t = /(?:^|[&;])t=([a-z]+)/i.exec(query)?.[1]
    return {
        old,
        items: old ? oldItems(html) : newItems(html),
        empty,
        next: old ? next : pageCursor(html),
        ...(sort && { sort }),
        ...(t && { t: t.toLowerCase() }),
        ...(signedIn !== undefined && { signedIn }),
        ...(reader && { reader }),
        ...(readerName && { readerName }),
    }
}

// The account a profile's frame is about, as its about.json: its name as Reddit
// writes it, its karma, and when it was made, which new reddit gives to the day
const wholeNumbers = (text: string) =>
    [...text.matchAll(/\d+(?:[.,'\u2019\u00a0\u202f]\d{3})*/g)].map(([n]) => Number(n.replace(/\D/g, '')))
const KARMA_REGEX = /\sdata-testid="karma-number"[^>]*>[^<]*<\/span>([\s\S]*?)<\/faceplate-tooltip>/
export const readAccount = (html: string): Data | undefined => {
    const old = isOldPage(html)
    const [profile] = pageData(html).flatMap(data => data.profile ?? [])
    const titlebox = old ? /<div class="titlebox"[\s\S]*?<\/time>/.exec(html)?.[0] || '' : ''
    const name = old ? squashText(elementIn(titlebox, 'h1') || '') : profile?.name
    if (!name) return undefined
    const id = old ? /\sdata-fullname="(t2_[a-z0-9]+)"/.exec(titlebox)?.[1] : profile.id
    const karma = old
        ? [...titlebox.matchAll(/<span class="karma[^"]*">([^<]*)</g)].flatMap(([, n]) => wholeNumbers(n))
        : wholeNumbers(squashText(KARMA_REGEX.exec(html)?.[1] || ''))
    const madeTag = old
        ? /<time(?![\w-])([^>]*)>/.exec(titlebox)
        : [...html.matchAll(/<time(?![\w-])([^>]*)>/g)].find(([, a]) => /\sdata-testid="cake-day"/.test(a))
    const made = utcMs(ownAttr(lowercaseAttrs(madeTag?.[1] || ''), 'datetime'))
    return {
        name,
        ...(ACCOUNT_ID.test(id || '') && { id: id.slice(3) }),
        ...(karma.length === 2 && {
            link_karma: karma[0],
            comment_karma: karma[1],
            total_karma: karma[0] + karma[1],
        }),
        ...(made > 0 && { created_utc: made / 1000 }),
        ...(typeof profile?.isNsfw === 'boolean' && { subreddit: { over_18: profile.isNsfw } }),
    }
}

// A community's page: what its about.json says of it, and its posts as its
// listing has them, those its moderators pinned first
export interface CommunityPage extends ListPage {
    about: Data
}
export const readCommunityPage = (html: string, subreddit: string): CommunityPage | undefined => {
    const page = readListPage(html)
    const isIt = (name: unknown) => String(name || '').toLowerCase() === subreddit.toLowerCase()
    if (page.old) {
        const ofIt = page.items.filter(({ data }) => isIt(data.subreddit))
        const [first] = ofIt
        if (!first) return undefined
        // Its posts say what it is; whether it's 18+ or quarantined, nothing does
        const { subreddit: display_name, subreddit_id: name, subreddit_type } = first.data
        return { ...page, items: ofIt, about: { display_name, name, subreddit_type } }
    }
    const data = pageData(html)
        .map(({ subreddit }) => subreddit || {})
        .filter(({ name }) => isIt(name))
    const [about] = data
    if (!about) return undefined
    const says = (...keys: string[]) => data.some(d => keys.some(key => d[key] === true))
    const pinned = pinnedPosts(html, about.name)
    const type = communityType(html)
    const items = [...pinned, ...page.items.filter(({ data: { name } }) => !pinned.some(p => p.data.name === name))]
    // Its cards don't say what kind of community they're from
    if (type) items.forEach(({ data }) => (data.subreddit_type = type))
    return {
        ...page,
        items,
        about: {
            display_name: about.name,
            name: about.id,
            over18: says('isNsfw', 'nsfw'),
            quarantine: says('isQuarantined', 'quarantined'),
            ...(type && { subreddit_type: type }),
        },
    }
}
// Its pinned posts, in a row of cards of their own, each in its post's link
const PINNED_REGEX =
    /<a(?=\s)([^>]*)>\s*<community-highlight-card(?![\w-])[^>]*\sid="highlight_card_(t3_[a-z0-9]+)"[^>]*>([\s\S]*?)<\/community-highlight-card>/g
const pinnedPosts = (html: string, subreddit: string): Thing[] =>
    [...html.matchAll(PINNED_REGEX)].map(([, link, name, inner]) =>
        post({
            name,
            id: name.slice(3),
            subreddit,
            title: squashText(elementIn(inner, 'h2') || ''),
            permalink: decodeEntities(ownAttr(lowercaseAttrs(link), 'href') || ''),
            stickied: true,
        }),
    )

// Why a community that keeps its reader out does so, in the JSON's words, where
// its notice (new.ts isClosedCommunityPage) says: the quarantined one's by its
// button, the others by their English title
export const closedCommunityReason = (html: string): string | undefined => {
    if (/\sid="quarantine-action-button"/.test(html)) return 'quarantined'
    const title = squashText(slotMarkup(html, ['title']) || '')
    if (/\bis private\b/i.test(title)) return 'private'
    if (/\bpremium\b/i.test(title)) return 'gold_only'
    return undefined
}
