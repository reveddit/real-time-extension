// What the personal archive keeps of a comment's words, as Reddit's pages show
// them: a thread's (archive-page.ts) and a community's comment page
// (archive-listing.ts). Read from the page alone.
import { DELETED_AUTHOR, isErasedText } from './common'
import { keptCommentHTML, keptCommentText } from './dom-helpers'
import { MAX_KEPT_HTML } from './archive-messages'

// What an author's edit erased: words of "[deleted]" or "[removed]", or
// Reddit's own forms typed as words (isErasedText), or none at all, with
// nothing but empty wrappers left. Its copy goes, as a deletion's does (the
// user, 11-30). A picture or anything else unknown left in it isn't nothing.
// Reddit's own stand-in, which its markup marks as its removal (comment-dom.ts
// newRedditMark, oldRedditMark), is read before this, never as words.
const isErased = (words: Element) => {
    const text = (words.textContent || '').trim()
    return isErasedText(text) || (!text && !words.querySelector(':not(div, p, span, br)'))
}
// A tombstone's notice, should one ever sit where the words of an account
// deleted since go: Reddit's, not the author's, so the same
const NOTICE = /^comment (?:removed by (?:moderator|reddit)|deleted by user)$/i

// A comment's words read for keeping, or found erased. Past the cap only an
// erasure is looked for, which costs no reduction of the words. Words whose
// reduced HTML runs too long, such as a big table, are kept as their words
// alone.
export const wordsOf = (
    words: Element | null | undefined,
    keep: boolean,
    author: string,
): string | 'erased' | undefined => {
    if (!words) return undefined
    const shown = (words.textContent || '').trim()
    if (author === DELETED_AUTHOR && NOTICE.test(shown)) return undefined
    if (isErased(words)) return 'erased'
    if (!keep) return undefined
    const html = keptCommentHTML(words)
    if (html.length <= MAX_KEPT_HTML) return html
    const text = keptCommentText(words)
    return text.length <= MAX_KEPT_HTML ? text : undefined
}
