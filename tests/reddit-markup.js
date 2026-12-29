// Stand-ins for Reddit's thread pages, for the integration tests (linkedom) and
// the end-to-end ones (Playwright) alike, so it imports neither. Their shape is
// Reddit's as read 2026-11-04, and on the pages saved 2026-11-27
// (~/Desktop/revddit/archive-phase0/). Attribute names are lowercase, as a
// browser reads them, since linkedom keeps them as written.

export const POST = 't3_abc123'
export const SUBREDDIT = 'pics'
export const THREAD = '/r/pics/comments/abc123/a_title/'
export const OTHER_POST = 't3_def456'
export const OTHER_THREAD = '/r/pics/comments/def456/another_title/'
export const CREATED = '2026-11-27T07:52:53.242000+0000'
export const CREATED_MS = Date.UTC(2026, 10, 27, 7, 52, 53, 242)

const permalinkOf = (post, id) => `/r/${SUBREDDIT}/comments/${post.slice(3)}/comment/${id.slice(3)}/`

// The title is why a post's own words must not count. A post as a thread page
// or a community's card draws it (Step 3; the saves of 2025-03-20 and 12-04)
// also gives postTitle as its post-title attribute, created (ISO, to the
// millisecond) as created-timestamp, link as content-href, score, its
// subreddit-name, text in its text-body slot, and authorDeleted marks a
// deleted account's post is-author-deleted. A card is drawn in view, the
// layout every saved card had, cardView, unless told another, in a
// community's feed unless context names another (a profile's, Step 4, whose
// value nothing reads); slim draws a pinned post's slim card, its text slot
// three divs down (save 31). menu, where given, draws its overflow menu with
// those attributes (has-post-removal on the author's own removed post, the
// saves of 12-19).
// A post's text as new reddit draws it (Phase 0, saves 27 to 31 and 37 to 46b):
// a text-body element holding the rtjson box, which on a card on a page of
// posts sits inside a link to the thread. text null draws the slot alone.
const postText = (id, text, card, subreddit) =>
    `<shreddit-post-text-body slot="text-body" post-id="${id}">` +
    (card ? `<a slot="text-body" href="/r/${subreddit}/comments/${id.slice(3)}/a_title/">` : '<div slot="text-body">') +
    `<div class="overflow-hidden" data-post-click-location="text-body">` +
    (text === null ? '' : `<div id="${id}-post-rtjson-content" class="md text-14-scalable">${text}</div>`) +
    `</div>` +
    (card ? '</a>' : '</div>') +
    `</shreddit-post-text-body>`

export const postElement = (
    id,
    {
        banner,
        author = 'someone',
        title = 'Why was my post removed by moderators?',
        postTitle,
        created,
        link,
        score,
        text,
        card = false,
        view = 'cardView',
        context = 'SubredditFeed',
        slim = false,
        subreddit = SUBREDDIT,
        authorDeleted = false,
        attributes = '',
        menu,
    } = {},
) =>
    `<shreddit-post id="${id}" author="${author}" permalink="/r/${subreddit}/comments/${id.slice(3)}/a_title/" ` +
    `subreddit-prefixed-name="r/${subreddit}"` +
    (postTitle !== undefined ? ` post-title="${postTitle}" subreddit-name="${subreddit}"` : '') +
    (created ? ` created-timestamp="${created}"` : '') +
    (link ? ` content-href="${link}"` : '') +
    (score !== undefined ? ` score="${score}"` : '') +
    (authorDeleted ? ' is-author-deleted' : '') +
    (card ? ` view-type="${view}" view-context="${context}"` : '') +
    (slim ? ' is-slim-card stickied highlighted' : '') +
    (attributes ? ` ${attributes}` : '') +
    `>` +
    (menu === undefined
        ? ''
        : `<shreddit-post-overflow-menu post-id="${id}" author-name="${author}"${menu ? ` ${menu}` : ''}></shreddit-post-overflow-menu>`) +
    `<h1 slot="title">${title}</h1>` +
    (text === undefined
        ? ''
        : slim
          ? `<div><div><div>${postText(id, text, card, subreddit)}</div></div></div>`
          : postText(id, text, card, subreddit)) +
    (banner ? `<div slot="post-removed-banner"><span>${banner}</span></div>` : '') +
    `</shreddit-post>`

// A new reddit comment: its parts inside <details>, its words in its own
// [slot="comment"], its buttons in [slot="actionRow"] and its replies in
// #comment-children. kind 'removed' is a moderator's tombstone, kept for its
// replies: author [deleted], no words of its own, its post and permalink
// kept. kind 'deleted' is its author's deletion: marked is-comment-deleted,
// without its post or permalink. Both start collapsed. kind 'reddit' is
// Reddit's own removal, as item 7's saves 50 and 51 of 12-04 show it: the
// moderators' tombstone's shape with its author kept, its notice in a div of
// class md with no slot. score is the comment's own; scoreHidden marks its
// action row is-score-hidden, as a community that hides scores does, the row
// 'drawn' or still in its 'template'. stickied gives it the badge of a
// comment its moderators pinned to the top. edited shows "Edited" in its row
// with a second time, when it was edited, or true, with none. redditClasses
// draws it with Reddit's own classes, which the stand-in leaves out
// elsewhere: its words box a div of class md carrying its slot, and start-md
// and px-md on boxes beside it, as on every live comment of those saves.
// Without replyList it has no list for replies, as a comment Reddit draws
// none for. verdict is the moderation-verdict a moderator's view gives it
// (the moderator round's saves 08 to 11 of 12-04: MOD_REMOVED, MOD_APPROVED),
// on its element and its action row, or only on the one verdictOn names
// ('element' or 'row'); the row is drawn, or still in its template where
// rowIn is 'template', as both sat in those saves.
export const comment = (
    id,
    {
        author = 'someone',
        parent,
        text = 'Words',
        html,
        replies = '',
        post = POST,
        kind = 'live',
        created = CREATED,
        collapsed = false,
        attributes = '',
        score,
        scoreHidden,
        stickied = false,
        edited,
        redditClasses = false,
        replyList = true,
        verdict,
        verdictOn,
        rowIn = 'drawn',
    } = {},
) => {
    const tombstone = kind === 'removed' || kind === 'deleted'
    const onElement = verdict !== undefined && verdictOn !== 'row'
    const onRow = verdict !== undefined && verdictOn !== 'element'
    const notice = {
        removed: 'Comment removed by moderator',
        deleted: 'Comment deleted by user',
        reddit: 'Comment removed by Reddit',
    }[kind]
    const shown = tombstone ? '[deleted]' : author
    const own =
        `thingid="${id}" author="${shown}" created="${created}" depth="${parent ? 1 : 0}"` +
        (parent ? ` parentid="${parent}"` : '') +
        (kind === 'deleted'
            ? ' is-comment-deleted is-author-deleted'
            : ` postid="${post}" permalink="${permalinkOf(post, id)}"`) +
        (kind === 'removed' ? ' is-author-deleted' : '') +
        (tombstone || collapsed ? ' collapsed' : '') +
        (score !== undefined ? ` score="${score}"` : '') +
        (onElement ? ` moderation-verdict="${verdict}"` : '') +
        (attributes ? ` ${attributes}` : '')
    const words = notice
        ? `<div class="md"><div><p class="text-neutral-content-weak">${notice}</p></div></div>`
        : `<div id="${id}-comment-rtjson-content" slot="comment"${redditClasses ? ' class="md text-14"' : ''}>` +
          `<div id="${id}-post-rtjson-content">${html ?? `<p>${text}</p>`}</div></div>`
    return (
        `<shreddit-comment ${own}>` +
        `<details role="article"${tombstone || collapsed ? '' : ' open'}><summary>` +
        (redditClasses
            ? '<div class="relative flex"><div class="summary-hl absolute start-md end-0"></div></div>'
            : '') +
        `<div slot="commentMeta"><span>${shown}</span>` +
        `<faceplate-timeago ts="${created.replace(/\.(\d{3})\d*\+0000$/, '.$1Z')}"><time>1h ago</time></faceplate-timeago>` +
        (stickied
            ? `<shreddit-comment-badges thing-id="${id}" distinguished-as="MODERATOR" stickied></shreddit-comment-badges>`
            : '') +
        (edited
            ? `<span>•</span><span>Edited</span><faceplate-timeago${edited === true ? '' : ` ts="${edited}"`}><time>1h ago</time></faceplate-timeago>`
            : '') +
        `</div></summary><div class="grid"><div class="col-start-2${redditClasses ? ' px-md' : ''}">${words}</div>` +
        `<div class="col-start-2">${actionRow(id, score, scoreHidden, onRow ? verdict : undefined, rowIn)}</div>` +
        (replyList ? `<div id="comment-children">${replies}</div>` : '') +
        `</div></details></shreddit-comment>`
    )
}

// A comment as Reddit's pages of 2025 drew it (the copies of r/AskHistorians
// threads saved from August 2025): its parts straight under it, each placed
// by its slot in the comment's own shadow root, no details or summary of its
// own, then the box Reddit opens a reply in where replyBox is given, then its
// replies, each in a slot named children-<its parent>-<n>. Other options are
// comment()'s.
export const slottedComment = (id, { replies = '', replyBox = false, ...options } = {}) => {
    const html = comment(id, { ...options, replyList: false })
        .replace(/<details role="article"( open)?><summary>/, '')
        .replace('</summary><div class="grid"><div class="col-start-2">', '')
        .replace('</div><div class="col-start-2">', '')
        .replace('</div></div></details></shreddit-comment>', '</shreddit-comment>')
    if (/details|summary|col-start-2|comment-children/.test(html)) throw new Error('slottedComment: comment() changed')
    const box = replyBox ? `<div id="${id}-next-reply" slot="next-reply"></div>` : ''
    return html.replace(/<\/shreddit-comment>$/, () => `${box}${replies}</shreddit-comment>`)
}
// A moderator's tombstone of those pages. Collapsed, as r/AskHistorians
// serves a removed comment.
export const slottedTombstone = (id, options = {}) => slottedComment(id, { ...options, kind: 'removed' })

// That comment's own shadow root, for a page that runs it, laid out as
// Reddit's comment of 2025 lays it out: a row of its avatar and who wrote it,
// then a grid whose first column, 32px wide, is left for the lines beside its
// replies, with its words, its buttons, the box for a reply and its replies
// in the second, each reply in a slot of its own named as the reply's slot,
// as Reddit's list of replies takes in an element whose slot starts with
// children. Its details fold while it's collapsed, and it's collapsed while
// they're folded, by whatever folds them, as Reddit's comment of 2025 keeps
// the two together (?open=${!collapsed}, and a toggle handler that sets
// collapsed from the details). Run in the page as written, so nothing in it
// is what a test runner would compile.
function defineSlottedComment() {
    const grid = 'display: grid; grid-template-columns: 32px minmax(0, 1fr)'
    const row = part => '<div></div><div style="min-width: 0">' + part + '</div>'
    customElements.define(
        'shreddit-comment',
        class extends HTMLElement {
            static get observedAttributes() {
                return ['collapsed']
            }
            constructor() {
                super()
                this.attachShadow({ mode: 'open' }).innerHTML =
                    '<details open><summary style="' +
                    grid +
                    '; list-style: none"><div><slot name="commentAvatar"></slot></div>' +
                    '<div style="display: flex"><slot name="commentMeta"></slot></div></summary>' +
                    '<div style="' +
                    grid +
                    '">' +
                    row('<slot></slot><slot name="comment"></slot>') +
                    row('<slot name="actionRow"></slot>') +
                    row('<slot name="next-reply"></slot>') +
                    '<div id="comment-children" style="display: contents"></div></div></details>'
                this.fold = this.shadowRoot.querySelector('details')
                this.fold.addEventListener('toggle', () => this.toggleAttribute('collapsed', !this.fold.open))
                const replies = this.shadowRoot.getElementById('comment-children')
                const takeIn = () => {
                    for (const reply of this.querySelectorAll(':scope > [slot^="children"]')) {
                        const name = reply.getAttribute('slot')
                        if (!replies.querySelector('slot[name="' + name + '"]'))
                            replies.insertAdjacentHTML('beforeend', row('<slot name="' + name + '"></slot>'))
                    }
                }
                takeIn()
                new MutationObserver(takeIn).observe(this, { childList: true })
            }
            attributeChangedCallback() {
                this.fold.open = !this.hasAttribute('collapsed')
            }
        },
    )
}
export const SLOTTED_COMMENT = `<script>(${defineSlottedComment})()</script>`
// The same, drawn only once the page gets a draw-comments event, as where
// Reddit's script comes after the extension has put its copies in
export const SLOTTED_COMMENT_ON_CUE = `<script>addEventListener('draw-comments', () => (${defineSlottedComment})())</script>`

const actionRow = (id, score, hidden, verdict, rowIn) => {
    if (!hidden && verdict === undefined) return '<div slot="actionRow"></div>'
    const row =
        `<shreddit-comment-action-row slot="actionRow" comment-id="${id}" score="${score}"` +
        (hidden ? ' is-score-hidden' : '') +
        (verdict !== undefined ? ` moderation-verdict="${verdict}" mod` : '') +
        `></shreddit-comment-action-row>`
    return hidden === 'template' || rowIn === 'template'
        ? `<ac-render-template><template>${row}</template></ac-render-template>`
        : row
}

// A comment tree, naming its post, and how many comments the thread has where
// total is given
export const commentTree = (comments, { post = POST, total } = {}) =>
    `<shreddit-comment-tree id="comment-tree" post-id="${post}"${total === undefined ? '' : ` total-comments="${total}"`}>` +
    `${[].concat(comments).join('')}</shreddit-comment-tree>`

// The button that fetches the replies a new reddit thread page left out of the
// comment it's drawn in, with how many (the saves of 12-19), and the thread's
// own at the tree's end, which gives no number
const morePartial = (query, inner) =>
    `<faceplate-partial class="more-comments-partial" src="/svc/shreddit/more-comments/${SUBREDDIT}/${POST}?${query}" method="post">` +
    `<input type="hidden" name="cursor" value="Y29tbWVudHRyZWU=">${inner}</faceplate-partial>`
export const moreReplies = count =>
    morePartial(
        'sort=TOP&amp;startingDepth=1',
        `<button type="button"><faceplate-number number="${count}" pretty></faceplate-number> more replies</button>`,
    )
export const moreAtEnd = morePartial('top-level=1&amp;comments-remaining=75', '<shreddit-loading></shreddit-loading>')

// A thread page's post and comment tree, with the sort it says it shows
// (CONFIDENCE, TOP, NEW, OLD, CONTROVERSIAL, QA) where given
export const thread = (comments, { post = POST, sort, title, total } = {}) =>
    postElement(post, { author: 'op', title }) +
    (sort ? `<shreddit-comment-tree-stats total-comments="1" sort="${sort}"></shreddit-comment-tree-stats>` : '') +
    commentTree(comments, { post, total })

// A comment's own new reddit page, as the personal archive's check reads it:
// the post, then a tree naming the comment, holding it as the page's focus.
// moderator draws a moderator's view of it, its post's moderator menu with
// mod-mode drawn, or a comment's menu with it still in a template, as on the
// moderator round's save 10 of 12-04.
const MOD_MENU = {
    drawn: '<shreddit-post-mod-actions-menu mod-mode></shreddit-post-mod-actions-menu>',
    template:
        '<template><shreddit-comment-mod-actions-menu mod-mode="true"></shreddit-comment-mod-actions-menu></template>',
}
export const commentPage = (id, { post = POST, moderator, ...options } = {}) =>
    postElement(post, { author: 'op' }) +
    (moderator ? MOD_MENU[moderator] : '') +
    `<shreddit-comment-tree id="comment-tree" thingId="${id}" post-id="${post}" total-comments="25">` +
    comment(id, {
        post,
        ...options,
        attributes: ['is-current-permalink', options.attributes].filter(Boolean).join(' '),
    }) +
    `</shreddit-comment-tree>`

// A live author's comment, its words in each form an author's edit leaves them
// (comment's options), with how a thread page takes it (archive-page.ts):
// erased, so its copy goes as a deletion's does, or kept, as words of its own.
// Reddit's stand-in typed as words is an erasure too, as only Reddit's markup
// marks its own removal (comment's kind 'reddit'). A check of its own page
// reads 'live' what a thread page keeps, and 'deleted' what it drops (K1).
export const WORD_FORMS = [
    ['"[deleted]"', { text: '[deleted]' }, 'erased'],
    ['"[removed]"', { text: '[removed]' }, 'erased'],
    ['" [Deleted] ", in another case', { text: ' [Deleted] ' }, 'erased'],
    ['"[REMOVED]"', { text: '[REMOVED]' }, 'erased'],
    ['nothing but empty wrappers', { html: '<p> </p><div></div>' }, 'erased'],
    ['only a space written as "&nbsp;"', { html: '<p>&nbsp;</p>' }, 'erased'],
    ['only spaces written by their numbers', { html: '<p>&#160;&#x2003;</p>' }, 'erased'],
    ['"[deleted]" written with an entity', { html: '<p>&#91;deleted]</p>' }, 'erased'],
    ['Reddit’s stand-in', { text: '[ Removed by Reddit ]' }, 'erased'],
    [
        'Reddit’s stand-in with its reason',
        { text: '[ Removed by Reddit on account of violating the content policy. ]' },
        'erased',
    ],
    [
        'Reddit’s stand-in with its link',
        {
            html: '<p>[ Removed by Reddit on account of violating the <a href="https://www.redditinc.com/policies/content-policy">content policy</a>. ]</p>',
        },
        'erased',
    ],
    ['a picture alone', { html: '<p><img src="https://i.redd.it/x.gif"></p>' }, 'kept'],
    ['words around "[deleted]"', { text: 'it said [deleted] before' }, 'kept'],
    ['words with an entity', { text: 'fish &amp; chips' }, 'kept'],
]

// A new reddit page as served: the comment tree packed in a <template>, which
// Reddit's script unpacks after the page loads
export const packedThread = (comments, { post = POST } = {}) =>
    postElement(post, { author: 'op' }) +
    `<template id="deferred-comments"><shreddit-comment-tree id="comment-tree" post-id="${post}">${[]
        .concat(comments)
        .join('')}</shreddit-comment-tree></template>`

// An old reddit comment, as old reddit marks it up. Its tombstone has no
// author or fullname, takes its id from data-permalink, and shows "[removed]"
// for a moderator's removal and "[deleted]" for its author's deletion. kind
// 'reddit' is Reddit's own removal, as item 7's save 52 shows it: its author
// and fullname kept, and its words' box marked admin_takedown around Reddit's
// stand-in, or the text given. Its score shows as the reader voted (vote):
// each vote's score is in a title, a point apart. scoreHidden shows "[score
// hidden]" in their place. created is its time, as its tagline's datetime;
// edited, when it was last edited, or true, with no time; stickied pins it to
// the top. A moderator's view (canBan) marks it data-can-ban, and spam is old
// reddit's class on a comment removed, written as Reddit writes it, with an
// entity for its space (the moderator round's saves 06 and 09 of 12-04).
// subreddit is its community, type the community's data-subreddit-type, and
// title its thread's title in the line above it, as a community's comment
// page lists it (oldListing). html, where given, is a live comment's words
// box as old reddit draws it, in place of text's paragraph. authorId is its
// data-author-fullname, locked old reddit's class for a lock, written with
// an entity as spam is, and nsfw the stamp of a comment in an NSFW thread.
export const oldComment = (
    id,
    {
        author = 'someone',
        authorId,
        locked = false,
        nsfw = false,
        text,
        replies = '',
        post = POST,
        kind = 'live',
        score,
        vote = 'unvoted',
        scoreHidden = false,
        created = '2026-11-27T07:52:53+00:00',
        edited,
        stickied = false,
        spam = false,
        canBan = false,
        subreddit = SUBREDDIT,
        type,
        title,
        html,
    } = {},
) => {
    const permalink = `/r/${subreddit}/comments/${post.slice(3)}/a_title/${id.slice(3)}/`
    const takedown = kind === 'reddit'
    const live = kind === 'live' || takedown
    const words = text ?? (takedown ? '[ Removed by Reddit ]' : 'Words')
    return (
        `<div class=" thing ${live ? `id-${id}${stickied ? ' stickied' : ''} noncollapsed${spam ? '&#32;spam' : ''}${locked ? '&#32;locked' : ''}` : 'collapsed deleted'} comment "` +
        (live ? ` id="thing_${id}" data-fullname="${id}" data-author="${author}"` : '') +
        (live && authorId ? ` data-author-fullname="${authorId}"` : '') +
        (canBan ? ' data-can-ban="true"' : '') +
        ` data-type="comment" data-subreddit="${subreddit}"` +
        (type ? ` data-subreddit-type="${type}"` : '') +
        ` data-permalink="${permalink}">` +
        `<p class="parent">` +
        (title === undefined
            ? ''
            : `<a name="${id.slice(3)}"></a><a href="/r/${subreddit}/comments/${post.slice(3)}/a_title/" class="title">${title}</a>` +
              ` by <a href="/user/op" class="author may-blank">op</a> in <a href="/r/${subreddit}/" class="subreddit hover">${subreddit}</a>`) +
        `</p><div class="entry ${vote}"><p class="tagline">` +
        `<a href="javascript:void(0)" class="expand">${live ? '[–]' : '[+]'}</a>` +
        (live ? `<a href="/user/${author}" class="author">${author}</a>` : '<em>[deleted]</em>') +
        (scoreHidden
            ? ' <span class="score-hidden" title="this subreddit hides comment scores for 90 minutes">[score hidden]</span>'
            : '') +
        (score !== undefined && !scoreHidden ? oldScores(score, vote) : '') +
        ` <time datetime="${created}" class="live-timestamp">1 hour ago</time>` +
        (nsfw
            ? ' <span class="nsfw-stamp stamp"><acronym title="Adult content: Not Safe For Work">NSFW</acronym></span>'
            : '') +
        (edited
            ? `<time class="edited-timestamp" title="last edited 1 hour ago"${edited === true ? '' : ` datetime="${edited}"`}>*</time>`
            : '') +
        `</p>` +
        `<form class="usertext"><div class="usertext-body may-blank-within md-container${takedown ? ' admin_takedown' : ''} ">` +
        `<div class="md">${live && html !== undefined ? html : `<p>${live ? words : kind === 'removed' ? '[removed]' : '[deleted]'}</p>`}</div></div></form>` +
        `<ul class="flat-list buttons"></ul></div>` +
        `<div class="child">${replies ? `<div class="sitetable listing">${replies}</div>` : ''}</div></div>`
    )
}

// Old reddit's three score spans, of which the reader's vote picks the one shown
const oldScores = (score, vote) => {
    const unvoted = score - (vote === 'likes' ? 1 : vote === 'dislikes' ? -1 : 0)
    return (
        ` <span class="score dislikes" title="${unvoted - 1}">${unvoted - 1} points</span>` +
        `<span class="score unvoted" title="${unvoted}">${unvoted} points</span>` +
        `<span class="score likes" title="${unvoted + 1}">${unvoted + 1} points</span>`
    )
}

// Old reddit's post on its thread page, as P1 and P2's saves (12-04, 12-05)
// show it: a .thing.link with its fullname, author, time in milliseconds, link
// and score, its title, and on a text post its words box, open in its expando,
// holding text in a .md, or boxText alone, as "[removed]" and "[deleted]"
// stand there with no .md. takedown marks that box admin_takedown, Reddit's
// own removal (item 7). Without author, an account deleted since; deleted
// draws a post removed and then deleted: class deleted, and no fullname or
// author, its id only in its permalink. type is its community's type.
// authorId is its data-author-fullname; nsfw, locked and stickied are old
// reddit's marks for those, as a listing draws them. crosspostable draws the
// button a signed-in reader gets on a post others can see (saves 25, 55, 79, 81).
export const oldPost = (
    post,
    {
        author = 'op',
        authorId,
        nsfw = false,
        locked = false,
        stickied = false,
        title,
        created,
        url,
        score,
        text,
        boxText,
        takedown = false,
        edited,
        deleted = false,
        promoted = false,
        subreddit = SUBREDDIT,
        type = 'public',
        crosspostable = false,
    } = {},
) =>
    `<div class=" thing id-${post}${stickied ? ' stickied' : ''}${nsfw ? ' over18' : ''}${locked ? ' locked' : ''} link self${deleted ? ' deleted' : ''}" data-promoted="${promoted}"` +
    (deleted ? '' : ` data-fullname="${post}"`) +
    ` data-permalink="/r/${subreddit}/comments/${post.slice(3)}/a_title/"` +
    (author && !deleted ? ` data-author="${author}"` : '') +
    (authorId && !deleted ? ` data-author-fullname="${authorId}"` : '') +
    (created ? ` data-timestamp="${created}"` : '') +
    (url ? ` data-url="${url}"` : '') +
    (score !== undefined ? ` data-score="${score}"` : '') +
    ` data-subreddit="${subreddit}" data-subreddit-type="${type}" data-nsfw="${nsfw}">` +
    `<div class="entry unvoted"><div class="top-matter">` +
    (title !== undefined
        ? `<p class="title"><a class="title may-blank" href="/r/${subreddit}/comments/${post.slice(3)}/a_title/">${title}</a></p>`
        : '') +
    `<p class="tagline">submitted by <a class="author">${author || '[deleted]'}</a>` +
    (edited ? `<time class="edited-timestamp" datetime="${edited === true ? '' : edited}">*</time>` : '') +
    `</p></div>` +
    (text !== undefined || boxText !== undefined
        ? `<div class="expando"><form class="usertext"><div class="usertext-body may-blank-within md-container${takedown ? ' admin_takedown' : ''}">` +
          (text !== undefined ? `<div class="md">${text}</div>` : boxText) +
          `</div></form></div>`
        : '') +
    (crosspostable
        ? `<ul class="flat-list buttons"><li class="crosspost-button"><a class="post-crosspost-button" href="javascript: void 0;" ` +
          `data-crosspost-fullname="${post}">crosspost</a></li></ul>`
        : '') +
    `</div></div>`

// An old reddit thread, its sort menu showing the sort given (best, top, new,
// old, controversial, q&a) where given; postThing in place of its post
export const oldThread = (comments, { post = POST, sort, title, postThing } = {}) =>
    `<div id="header"></div><div class="content" role="main"><div id="siteTable" class="sitetable linklisting">` +
    (postThing ??
        `<div class=" thing id-${post} link self" data-fullname="${post}" data-subreddit="${SUBREDDIT}" ` +
            `data-subreddit-type="public" data-nsfw="false">` +
            (title
                ? `<div class="entry unvoted"><div class="top-matter"><p class="title">` +
                  `<a class="title may-blank" href="/r/${SUBREDDIT}/comments/${post.slice(3)}/a_title/">${title}</a></p></div></div>`
                : '') +
            `</div>`) +
    `</div>` +
    `<div class="commentarea">` +
    (sort
        ? `<div class="menuarea"><div class="spacer"><span class="dropdown-title lightdrop">sorted by: </span>` +
          `<div class="dropdown lightdrop"><span class="selected">${sort}</span></div></div></div>`
        : '') +
    `<div class="sitetable nestedlisting">${[].concat(comments).join('')}</div></div></div>`

// Old reddit's link to more of a list's comments, at its end
export const oldMore = id =>
    `<div class=" thing id-${id} noncollapsed morechildren " data-fullname="${id}" data-type="morechildren">` +
    `<p class="parent"></p><div class="entry unvoted"><span class="morecomments"><a class="button">load more comments</a></span></div></div>`

// Its button for the replies a thread's page left out, naming them (the saves of
// 12-19), and the link in place of those too deep for the page (save 52)
export const oldMoreReplies = (ids, count = ids.length, post = POST) =>
    `<div class=" thing noncollapsed morechildren " data-type="morechildren"><p class="parent"></p><div class="entry unvoted">` +
    `<span class="morecomments"><a class="button" href="javascript:void(0)" ` +
    `onclick="return morechildren(this, '${post}', 'top', '${ids.join(',')}', 'False')">load more comments` +
    `<span class="gray">&nbsp;(${count} replies)</span></a></span></div></div>`
export const oldDeeper = path =>
    `<div class=" thing id-t1__ noncollapsed morerecursion " data-fullname="t1__" data-type="morerecursion"><p class="parent"></p>` +
    `<div class="entry unvoted"><span class="deepthread"><a href="${path}">continue this thread</a></span></div></div>`

// Old reddit's comment page of one community, /r/SUB/comments/ (Step 2), as the
// Phase 0 saves of 12-04 draw it, their structure only: each comment listed
// with its thread's title above it (listed) and a clearleft after it, the next
// page's link at the list's end, and the server's render line at the page's
// foot, saying when it rendered the page (rendered, in ms; none, no line).
// Ids, names and words are made up. A listed comment's time is to the second,
// as old reddit's datetime gives it.
export const isoSecond = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, '+00:00')
export const listed = (id, created, options = {}) =>
    oldComment(id, { type: 'public', title: 'A title', created: isoSecond(created), ...options })
export const renderLine = ms =>
    `<p class="bottommenu debuginfo"><span class="icon">&pi;</span>&nbsp;<span class="content">` +
    `Rendered by PID 4242 on reddit-service-r2-listing-0 at ${new Date(ms)
        .toISOString()
        .replace('T', ' ')
        .replace(/\.(\d{3})Z$/, '.$1123+00:00')} ` +
    `running 1a2b3c4 country code: US.</span></p>`
export const oldListing = (comments, { rendered, after, subreddit = SUBREDDIT } = {}) =>
    `<div id="header"></div><div class="content" role="main"><div id="siteTable" class="sitetable linklisting">` +
    []
        .concat(comments)
        .map(c => `${c}<div class="clearleft"></div>`)
        .join('') +
    (after
        ? `<div class="nav-buttons"><span class="nextprev">view more:&#32;<span class="next-button">` +
          `<a href="/r/${subreddit}/comments/?limit=100&amp;count=100&amp;after=${after}" rel="nofollow next">next &rsaquo;</a>` +
          `</span></span></div>`
        : '') +
    `</div></div>` +
    (rendered === undefined ? '' : renderLine(rendered))

// A community's page of posts on new reddit (Phase 0, saves 27 to 31): each
// card a <shreddit-post> in an <article> in the feed, its text in a link to the
// thread, and its ads <shreddit-ad-post> among them
const AD = '<shreddit-ad-post id="t3_ad" post-title="An ad"></shreddit-ad-post>'
const articles = cards =>
    []
        .concat(cards)
        .map(card => `<article>${card}</article>`)
        .join('')
export const postsFeed = (cards, { ads = 0 } = {}) =>
    `<shreddit-feed>${articles(cards)}${AD.repeat(ads)}</shreddit-feed>`
// A batch Reddit's script adds to the feed as the person scrolls (save 31):
// its cards in a faceplate-batch, an ad among them
export const postsBatch = (cards, { ads = 0 } = {}) =>
    `<faceplate-batch>${articles(cards)}${AD.repeat(ads)}</faceplate-batch>`
// And on old reddit (saves 05 and 32): its things in #siteTable, no text, each
// with a clearleft after it, and the server's render line where rendered is
// given (in ms)
export const oldPostsPage = (things, { rendered } = {}) =>
    `<div id="header"></div><div class="content" role="main">` +
    `<div id="siteTable" class="sitetable linklisting">${[]
        .concat(things)
        .map(thing => `${thing}<div class="clearleft"></div>`)
        .join('')}</div></div>` +
    (rendered === undefined ? '' : renderLine(rendered))

// A person's profile page on new reddit (Step 4; Phase 0 rounds 3 and 4, saves
// 76, 77, 82 and 83, their structure only). Each comment a
// <shreddit-profile-comment> card naming itself (comment-id) and its permalink
// (href, with ?context=3), its community's link and its thread's title in a
// link in an h2, its author's link and its time in the meta beside it, its
// words in a box whose id is "-post-rtjson-content", nothing before the dash,
// and its action row, which carries its score, a moderation-verdict that's
// empty unless verdict gives one, and its overflow menu naming its author
// (author-name, and author-id where authorId gives one). words false draws the
// box empty. reader is the reading account's id, its user-id, and locked
// marks its badges as a thread page marks a locked comment's. Names, ids and
// words are made up.
export const profileComment = (
    id,
    {
        author = 'someone',
        authorId,
        reader = 't2_x',
        post = POST,
        subreddit = SUBREDDIT,
        title = 'A title',
        text = 'Words',
        html,
        created = CREATED,
        score = 1,
        scoreHidden = false,
        verdict = '',
        locked = false,
    } = {},
) => {
    const permalink = `/r/${subreddit}/comments/${post.slice(3)}/comment/${id.slice(3)}/?context=3`
    const ts = created.replace(/\.(\d{3})\d*\+0000$/, '.$1Z')
    const hover = (href, inner) => `<faceplate-hovercard><a href="${href}">${inner}</a></faceplate-hovercard>`
    return (
        `<shreddit-profile-comment comment-id="${id}" href="${permalink}" user-id="${reader}">` +
        `<div><a aria-label="${title}" href="${permalink}"></a><div><div>` +
        `<div><faceplate-tracker>${hover(`/r/${subreddit}/`, '<span avatar></span>')}</faceplate-tracker>` +
        `<div><faceplate-tracker>${hover(`/r/${subreddit}/`, `r/${subreddit}`)}</faceplate-tracker><span>•</span>` +
        `<h2><a href="/r/${subreddit}/comments/${post.slice(3)}/a_title/" target="_self">${title}</a></h2></div></div>` +
        `<shreddit-stop-propagation><div><span id="comment-author-meta-${id}">${hover(`/user/${author}/`, author)}</span>` +
        `<faceplate-timeago short ts="${ts}"><time>1h</time></faceplate-timeago>` +
        `<shreddit-comment-badges thing-id="${id}"${locked ? ' locked' : ''}></shreddit-comment-badges></div></shreddit-stop-propagation></div>` +
        `<div><div><div id="-post-rtjson-content" dir="auto">${html ?? `<p>${text}</p>`}</div></div></div>` +
        `<faceplate-perfmark></faceplate-perfmark>` +
        `<div><shreddit-comment-action-row slot="actionRow" comment-id="${id}" permalink="${permalink}" score="${score}"` +
        ` moderation-verdict="${verdict}"${scoreHidden ? ' is-score-hidden' : ''}>` +
        `<shreddit-overflow-menu slot="overflow" author-name="${author}"${authorId ? ` author-id="${authorId}"` : ''} comment-id="${id}" post-id="${post}"` +
        ` comment-created-timestamp="${ts}" permalink="${permalink}"></shreddit-overflow-menu>` +
        `</shreddit-comment-action-row></div></div></div></shreddit-profile-comment>`
    )
}
// A profile's post: Step 3's card, in a profile's feed
export const profilePost = (id, options = {}) =>
    postElement(id, { card: true, context: 'ProfileFeed', postTitle: 'A post of theirs', ...options })
// A profile tab's feed as the server sends it, and a batch Reddit's script adds
// as the person scrolls (saves 76 and 82): each card in an <article>, the last
// `observed` inside the load-more observer Reddit puts among them, and, where
// after is given, the next batch's partial at the end, its cursor after, in the
// tab and the order the page is in
const profileArticles = (cards, observed) => {
    const all = [].concat(cards)
    const cut = all.length - Math.min(observed, all.length)
    return (
        articles(all.slice(0, cut)) +
        (cut < all.length
            ? `<shreddit-feed-load-more-observer>${articles(all.slice(cut))}</shreddit-feed-load-more-observer>`
            : '')
    )
}
const loadAfter = ({ after, feed = 'comments', sort = 'new' }) =>
    after
        ? `<faceplate-partial slot="load-after" loading="lazy" src="/svc/shreddit/profiles/profile_${feed}-more-posts/${sort}/?after=${after}"></faceplate-partial>`
        : ''
export const profileFeed = (cards, { observed = 0, ...next } = {}) =>
    `<shreddit-feed>${profileArticles(cards, observed)}${loadAfter(next)}</shreddit-feed>`
export const profileBatch = (cards, { observed = 0, ...next } = {}) =>
    `<faceplate-batch>${profileArticles(cards, observed)}${loadAfter(next)}</faceplate-batch>`
// And on old reddit (saves 80 and 81): its things in #siteTable, each with a
// clearleft after it, comments with their thread's title above them (listed)
// and posts without their text (oldPost), and the server's render line where
// rendered is given (in ms)
export const oldProfilePage = (things, options) => oldPostsPage(things, options)

// What a new reddit page says of the account or the community it's about, for its
// own scripts (saves 27 to 31 and 72 to 77)
const pageDataTag = (name, data) => `<${name} data="${JSON.stringify(data).replaceAll('"', '&quot;')}"></${name}>`
// A new reddit page around main, as Reddit sends it to the login whose id is
// reader, or to a signed-out reader where that's null
const newFrame = (main, reader) =>
    `<!DOCTYPE html><html lang="en"><body><shreddit-app${reader ? ` user-logged-in="true" logged-in-user-id="${reader}"` : ''}>` +
    `${main}</shreddit-app></body></html>`
export const newThreadPage = (main, { reader = 't2_reader1' } = {}) => newFrame(main, reader)
// A profile's: the account's name and id, its card with its karma and the day it
// was made, then the feed of one tab, or the tab's mark for none
export const profilePage = (
    { name, id = 't2_owner1', karma = [157, 5114], made = '2021-11-06T00:00:00.000Z', nsfw = false },
    cards = [],
    { reader = 't2_reader1', ...options } = {},
) =>
    newFrame(
        pageDataTag('reddit-page-data', { profile: { id, name, isNsfw: nsfw } }) +
            `<p><faceplate-tooltip><span slot="trigger" data-testid="karma-number">${karma[0] + karma[1]}</span>` +
            `<span>${karma[0].toLocaleString('en-US')} post karma, ${karma[1].toLocaleString('en-US')} comment karma</span></faceplate-tooltip></p>` +
            `<p><faceplate-tooltip><span slot="trigger"><time datetime="${made}" data-testid="cake-day">5 y</time></span></faceplate-tooltip></p>` +
            (cards.length
                ? profileFeed(cards, options)
                : '<shreddit-feed><div id="empty-feed-content">nothing yet</div></shreddit-feed>'),
        reader,
    )
// A community's: what it is, the posts its moderators pinned in a row of cards of
// their own, then its feed. pinned: { id, title } each. type: { icon, word }, the
// drawing and the word its header says who can read it with, which nothing else on
// the page does. No save is of a community that isn't public.
export const PUBLIC = { icon: 'browser', word: 'Public' }
const communityHeader = ({ icon, word }) => {
    const line = (name, words) =>
        `<rpl-tooltip appearance="inverted"><div class="flex items-center w-max"> <svg rpl class="me-xs" height="16" icon-name="${name}" width="16"><path d="M0 0Z"></path></svg> ${words} </div>` +
        `<span slot="content"><p class="my-0">About it</p></span></rpl-tooltip>`
    return `<shreddit-subreddit-header>${line('cake', 'Created Aug 28, 2011')}${line(icon, word)}</shreddit-subreddit-header>`
}
export const communityPage = (
    name,
    { id = 't5_abc12', nsfw = false, quarantined = false, type, pinned = [], cards = [], reader = 't2_reader1' } = {},
) =>
    newFrame(
        pageDataTag('reddit-page-data', { subreddit: { id, name, isNsfw: nsfw, isQuarantined: quarantined } }) +
            pageDataTag('shreddit-screenview-data', {
                subreddit: { id, name: name.toLowerCase(), nsfw, quarantined },
            }) +
            (type ? communityHeader(type) : '') +
            `<ul>${pinned
                .map(
                    post =>
                        `<li><a class="block" href="/r/${name}/comments/${post.id.slice(3)}/a_title/">` +
                        `<community-highlight-card clickable highlighted id="highlight_card_${post.id}" subreddit-prefixed-name="r/${name}">` +
                        `<h2 slot="title">${post.title}</h2></community-highlight-card></a></li>`,
                )
                .join('')}</ul>` +
            postsFeed(cards),
        reader,
    )
// Old reddit's profile, for the login named reader: its things, and beside them
// the box that names the account, with its karma and when it was made (saves 80
// and 81). after: the item its next link starts after.
export const oldProfileOf = (
    { name, id = 't2_owner1', karma = [157, 5114], made = '2021-11-06T19:11:50+00:00' },
    things = [],
    { reader = 'reader', after } = {},
) =>
    `<!doctype html><html><head><script>r.setup({"logged": ${reader ? `"${reader}"` : false}})</script></head><body>` +
    `<div class="side"><div class="titlebox"><h1>${name}</h1><span class="karma">${karma[0].toLocaleString('en-US')}</span>&#32; post karma<br/>` +
    `<span class="karma comment-karma">${karma[1].toLocaleString('en-US')}</span>&#32; comment karma` +
    `<a href="/premium" data-type="account" data-fullname="${id}">give premium</a>` +
    `<span class="age">redditor for&#32;<time title="a day" datetime="${made}">5 years</time></span></div></div>` +
    `<div class="content" role="main"><div id="siteTable" class="sitetable linklisting">` +
    (things.length
        ? things.map(thing => `${thing}<div class="clearleft"></div>`).join('')
        : '<p id="noresults" class="error">nothing here</p>') +
    (after
        ? `<div class="nav-buttons"><span class="nextprev">view more:&#32;<span class="next-button">` +
          `<a href="https://old.reddit.com/user/${name}/comments/?count=25&amp;after=${after}" rel="nofollow next">next &rsaquo;</a></span></span></div>`
        : '') +
    `</div></div></body></html>`

// A page as Reddit makes it for a login, or with no name for a signed-out
// reader: its frame alone, which names the account (the saves of 12-19 and
// 12-21). New reddit's has the name in a <template>, which no selector reaches,
// until Reddit's script puts it on the app (nameOnApp), here a moment after the
// page loads. Old reddit's has it in the header, in a link to the account's own
// profile, where a signed-out reader gets links to the login page.
export const nameOnApp = document => {
    const attrs = document.querySelector('shreddit-page-meta template')?.content.firstElementChild
    const name = attrs?.getAttribute('logged-in-username')
    if (name) document.querySelector('shreddit-app').setAttribute('logged-in-username', name)
}
export const newPageFor = (name, main = '') =>
    `<!doctype html><html device="desktop"><body>` +
    `<shreddit-app${name ? ' user-logged-in="true" logged-in-user-id="t2_abc123"' : ''}>` +
    (name
        ? `<shreddit-page-meta><template><shreddit-app-attrs logged-in-username="${name}"></shreddit-app-attrs></template>` +
          `</shreddit-page-meta>`
        : '') +
    `<div><main id="main-content">${main}</main></div></shreddit-app>` +
    `<script>setTimeout(() => (${nameOnApp})(document), 300)</script></body></html>`
export const oldPageFor = (name, main = '') =>
    `<!doctype html><html><head><script>r.setup({"logged": ${name ? `"${name}"` : false}})</script></head>` +
    `<body${name ? ' class="loggedin"' : ''}><div id="header" role="banner"><div id="header-bottom-right"><span class="user">` +
    (name
        ? `<a href="https://old.reddit.com/user/${name}/">${name}</a>&nbsp;(<span class="userkarma" title="post karma">1</span>)`
        : `Want to join?&#32;<a href="https://www.reddit.com/login" class="login-required login-link">Log in</a>&#32;or&#32;` +
          `<a href="https://www.reddit.com/login" class="login-required">sign up</a>&#32;in seconds.`) +
    `</span></div></div><div class="content" role="main">${main}</div></body></html>`
// The page for an address with a name in other letters than its own, a post's
// without its title, or a removed post's with the title it had, which sends only a
// browser on, by script (four pages of 2026-12-29, trimmed)
export const sentOn = path =>
    `<html><head><title>Reddit - The heart of the internet</title></head><body>` +
    `<shreddit-app user-logged-in="true" logged-in-user-id="t2_abc123"><div><ac-dispatch detail="{&quot;value&quot;:` +
    `&quot;https://www.reddit.com${path.split('?')[0]}&quot;}" event-name="canonical-url-updated" trigger="init">` +
    `</ac-dispatch>     </div>   <div id="shreddit-redirect">     <ac-call nonce="N_0" delay="0" ` +
    `method="location.replace(&quot;${path.replaceAll('&', '&amp;')}&quot;)" target="window" trigger="init"></ac-call>` +
    `   </div></shreddit-app></body></html>`
