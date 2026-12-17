// A thread's comments as Reddit's newest-first address serves them
// (parse_html/new.ts buildNewestPartialUrl), modeled on pages saved on
// 2026-12-16: the fold is a bare attribute on the comment's tag, and its
// <details> has no open.
export const POST = 't3_abc123'

export const threadComment = (id, author, { score = 1, folded = false, parent = '', attrs = '' } = {}) =>
    `<shreddit-comment created="2026-12-16T21:11:01.687000+0000" author="${author}" thingId="${id}" ` +
    `depth="${parent ? 1 : 0}" ${parent ? `parentId="${parent}" ` : ''}comment-position="0" ` +
    `comment-parent-positions="[]" permalink="/r/test/comments/abc123/comment/${id.slice(3)}/" ` +
    `reload-url="/svc/shreddit/comment/${id}?depth=0&amp;subredditName=test" ` +
    `${score === null ? '' : `score="${score}" `}paid-award-only-comment-highlighting-enabled ` +
    `postId="${POST}" content-type="text" ${folded ? 'collapsed ' : ''}${attrs} highlight-variant="" ` +
    `ariaLabel="Comment from ${author}" class="relative [contain:style] col-start-2">` +
    `<details role="article"${folded ? '' : ' open'}><div slot="comment">some text</div></details></shreddit-comment>`

// at: the comment the page was opened at, which its tree then names
export const threadPage = (inner, { post = POST, at = '' } = {}) =>
    `<shreddit-comment-tree id="comment-tree" ${at ? `thingId="${at}" ` : ''}post-id="${post}" total-comments="9" ` +
    `permalink="/r/test/comments/abc123/title/" ui="desktop" class="block mt-sm">${inner}</shreddit-comment-tree>`

// Other people's comments, open, so a page doesn't seem to fold everyone's
export const openOthers = (n = 3) =>
    Array.from({ length: n }, (_, i) => threadComment(`t1_other${i}`, `person${i}`, { score: i + 1 })).join('')
