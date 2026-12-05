// The personal archive's posts (Step 3 of SUBREDDIT-REMOVALS-PLAN-2026-12.md):
// what a page shows of a post, read from the page alone. A thread page's post
// at the top, on new reddit its <shreddit-post>, on old reddit the .thing.link
// in #siteTable. Never on a moderator's view, never the reader's own post,
// which History has, nor one Reddit hides from them.
import {
    DELETED_AUTHOR,
    getFullIDsFromPath,
    isModeratorTitleStandIn,
    isRedditRemovalText,
    isTitleStandIn,
    VIEWER_BLOCKED,
} from './common'
import { attributeOf, isModeratorView, isOldRedditTakedown, utcMs } from './comment-dom'
import { getMarkupConfig } from './markup-config'
import { keptCommentText, keptPostHTML } from './dom-helpers'
import {
    EDITED_UNTIMED,
    EDIT_UNSHOWN,
    isExternalLink,
    MAX_KEPT_POST_HTML,
    MAX_TITLE,
    NOT_EDITED,
    PagePost,
} from './archive-messages'

const POST = /^t3_[a-z0-9]{1,20}$/

// What a page shows of a post: read live, with what's kept of it; removed,
// by moderators (their title stand-in, or old reddit's "[removed]") or by
// Reddit itself (its title stand-in, or old reddit's admin_takedown box, with
// the author kept), with the edit the page shows of its text (none, when, or
// edited at a time it doesn't give; on new reddit, that it can't show one);
// under Reddit's banner alone, with its author kept, removed or held for
// review; or deleted by its author.
export type PostOnPage =
    | { state: 'live'; post: PagePost }
    | { state: 'removed'; byReddit: boolean; edited: number }
    | { state: 'banner' }
    | { state: 'deleted' }

const squash = (text: string | null | undefined) => (text || '').replace(/\s+/g, ' ').trim()
const textOf = (el: Element | null | undefined) => squash(el?.textContent)
const titleOf = (text: string) => (text.length <= MAX_TITLE ? text : '')
const scoreOf = (value: string | null) => {
    if (!value || !/^-?\d{1,9}$/.test(value.trim())) return undefined
    return Number(value.trim())
}
// A post's text as kept: its reduced HTML, or past the cap its words alone,
// or none
const keptText = (box: Element | null | undefined): string => {
    if (!box) return ''
    const html = keptPostHTML(box)
    if (html.length <= MAX_KEPT_POST_HTML) return html
    const text = keptCommentText(box)
    return text.length <= MAX_KEPT_POST_HTML ? text : ''
}
interface Reader {
    me: string
}
const isOwn = (author: string, { me }: Reader) => !!me && author.toLowerCase() === me.toLowerCase()

// New reddit's post element of this post: by its id attribute
export const newRedditPostEl = (post: string) =>
    Array.from(document.querySelectorAll('shreddit-post')).find(
        el => attributeOf(el, getMarkupConfig().postIdAttributes) === post,
    )
// Old reddit's: the .thing.link of #siteTable with its fullname, or with none,
// as a post removed and then deleted has (P2, save 65), its id in its address
export const oldRedditPostEl = (post: string) =>
    Array.from(document.querySelectorAll('#siteTable > .thing.link')).find(
        el =>
            (el.getAttribute('data-fullname') || getFullIDsFromPath(el.getAttribute('data-permalink') || '')[0]) ===
            post,
    )

const hasBanner = (el: Element) =>
    getMarkupConfig().postBannerSlots.some(slot => !!el.querySelector(`:scope > [slot="${slot}"]`))

// A thread page's post on new reddit
const newRedditPost = (el: Element, post: string, subreddit: string, reader: Reader, seen: number) => {
    const title = titleOf(squash(el.getAttribute('post-title')) || textOf(el.querySelector(':scope > [slot="title"]')))
    if (!title) return undefined
    const author = el.getAttribute('author') || ''
    const authorGone = !author || author === DELETED_AUTHOR || el.hasAttribute('is-author-deleted')
    if (author === VIEWER_BLOCKED || (!authorGone && isOwn(author, reader))) return undefined
    // Reddit's stand-in with the author kept is its own removal, whose edit
    // the page can't show; with the author gone nothing says whose it is
    if (isRedditRemovalText(title)) {
        return authorGone ? undefined : ({ state: 'removed', byReddit: true, edited: EDIT_UNSHOWN } as const)
    }
    // The moderators' stand-in, whatever its author: a post removed and then
    // deleted keeps it (P2, 1pq8228)
    if (isModeratorTitleStandIn(title)) return { state: 'removed', byReddit: false, edited: NOT_EDITED } as const
    if (isTitleStandIn(title)) return undefined
    if (hasBanner(el)) return authorGone ? ({ state: 'deleted' } as const) : ({ state: 'banner' } as const)
    const link = el.getAttribute('content-href') || ''
    const read: PagePost = {
        id: post,
        subreddit:
            el.getAttribute('subreddit-name') || getFullIDsFromPath(el.getAttribute('permalink') || '')[3] || subreddit,
        author: authorGone ? DELETED_AUTHOR : author,
        created: utcMs(el.getAttribute('created-timestamp')),
        title,
        html: keptText(el.querySelector(':scope > [slot="text-body"]')),
        ...(isExternalLink(link) && { link }),
        ...(scoreOf(el.getAttribute('score')) !== undefined && { score: scoreOf(el.getAttribute('score')) }),
        seen,
    }
    return { state: 'live', post: read } as const
}

// A thread page's post on old reddit. Its text, on its thread page, is open
// in its expando: a .md in its words box, or the box holding "[removed]" or
// "[deleted]" alone, with no .md (P1, P2: saves 25 and 65).
const oldRedditPost = (el: Element, post: string, subreddit: string, reader: Reader, seen: number) => {
    const title = titleOf(textOf(el.querySelector(':scope > .entry a.title')))
    if (!title) return undefined
    const author = el.getAttribute('data-author') || ''
    const authorGone = !author || author === DELETED_AUTHOR
    if (author === VIEWER_BLOCKED || (!authorGone && isOwn(author, reader))) return undefined
    const box = el.querySelector(':scope > .entry .usertext-body')
    const md = box?.querySelector('.md')
    const boxWords = box && !md ? textOf(box) : ''
    // Reddit's own: its title stand-in, or its admin_takedown box, with the
    // author kept, over the "[removed]" that box holds; with the edit the
    // tagline shows of the text
    if (!authorGone && (isRedditRemovalText(title) || isOldRedditTakedown(el))) {
        const edit = el.querySelector(':scope > .entry .tagline time.edited-timestamp')
        return {
            state: 'removed',
            byReddit: true,
            edited: edit ? utcMs(edit.getAttribute('datetime')) || EDITED_UNTIMED : NOT_EDITED,
        } as const
    }
    if (isRedditRemovalText(title)) return undefined
    // The moderators' stand-in, or "[removed]" in a box Reddit didn't mark as
    // its own, whatever its author (the user's 12-02 call, as for comments)
    if (isModeratorTitleStandIn(title) || (boxWords === '[removed]' && !isOldRedditTakedown(el))) {
        return { state: 'removed', byReddit: false, edited: NOT_EDITED } as const
    }
    if (boxWords === '[deleted]') return { state: 'deleted' } as const
    if (isTitleStandIn(title) || isOldRedditTakedown(el) || (box && !md && boxWords)) return undefined
    // Its author deleted it: old reddit draws it with the class deleted and no
    // fullname (P2, save 65), and a link or title-only post has no words box
    // to say "[deleted]" (Review 40's held low 178). A thing with no fullname
    // and no such class is a shape not seen, which says nothing.
    if (el.classList.contains('deleted')) return { state: 'deleted' } as const
    if (!el.getAttribute('data-fullname')) return undefined
    const link = el.getAttribute('data-url') || ''
    const read: PagePost = {
        id: post,
        subreddit: el.getAttribute('data-subreddit') || subreddit,
        author: authorGone ? DELETED_AUTHOR : author,
        created:
            Number(el.getAttribute('data-timestamp')) ||
            utcMs(el.querySelector(':scope > .entry .tagline time')?.getAttribute('datetime')),
        title,
        html: keptText(md),
        ...(isExternalLink(link) && { link }),
        ...(scoreOf(el.getAttribute('data-score')) !== undefined && { score: scoreOf(el.getAttribute('data-score')) }),
        seen,
    }
    return { state: 'live', post: read } as const
}

// The post at the top of this thread's page, if the page shows it yet
export const threadPostEl = (isNewReddit: boolean, post: string) =>
    POST.test(post) ? (isNewReddit ? newRedditPostEl(post) : oldRedditPostEl(post)) : undefined

// What that element shows. Nothing on a moderator's view: their page shows a
// removed post whole, and reading it as live would clear its known removal
// (K2's rule, for posts).
export const threadPost = (
    isNewReddit: boolean,
    el: Element,
    { post, subreddit, me }: { post: string; subreddit: string; me: string },
    seen: number,
): PostOnPage | undefined => {
    if (isModeratorView()) return undefined
    return (isNewReddit ? newRedditPost : oldRedditPost)(el, post, subreddit, { me }, seen)
}
