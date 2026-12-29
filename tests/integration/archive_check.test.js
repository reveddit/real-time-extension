// The personal archive's clicked check (Phase 2): what a comment's own page
// says of it, and what the background does with that. Only the comment's own
// element decides, by the same positive evidence as a fill on the page: a
// moderator's removal, Reddit's own (its mark, under the edit rule), its
// author's deletion or an edit that erased it, live, or unknown. Never removed
// from absence, never while a second account signs in or monitoring rests, a
// few comments a click, a fixed gap apart, signed out.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import browserMock, { __resetStorage, makeStorageArea } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { res, blockPage, json } from '../mocks/responses.js'
import {
    POST,
    OTHER_POST,
    THREAD,
    OTHER_THREAD,
    commentPage,
    postElement,
    commentTree,
    comment,
    oldComment,
    oldPost,
    oldThread,
    sentOn,
    WORD_FORMS,
} from '../reddit-markup.js'
import { cookie, fill } from '../mocks/cookies.js'
import {
    buildPostThreadUrl,
    isModeratorView,
    ownCommentVerdict,
    postPageServed,
    readOwnComment,
    readOwnPost,
    readOwnPostPage,
} from '../../src/src/parse_html/new'
import { setMarkupConfig } from '../../src/src/markup-config'
import { ARCHIVE_SETTINGS_KEY } from '../../src/src/storage'
import {
    EDITED_UNTIMED,
    EDIT_UNSHOWN,
    MAX_ASKED,
    MAX_CHECKED_AT_ONCE,
    NOT_EDITED,
} from '../../src/src/archive-messages'
import { _resetArchiveBackground, ASKED_PER_MINUTE } from '../../src/src/archive-background'
import {
    _resetArchiveCheck,
    _checkPace,
    CHECK_GATED_KEY,
    CHECK_REST_LOGIN_KEY,
    CHECK_REST_VIEWER_KEY,
} from '../../src/src/archive-check'
import {
    keepComments,
    keepPosts,
    keptOfPost,
    keptRemovals,
    markWatched,
    showPost,
    clearArchive,
    closeArchiveStore,
} from '../../src/src/archive-store'
import { VIEWER_CONNECT_KEY, VIEWER_IDENTITY_KEY, VIEWER_KEY, _viewerFetchState } from '../../src/src/viewer'
import { _wwwRouteTiming } from '../../src/src/www-fetcher'
import { _resetLoggedInFetchState } from '../../src/src/logged-in-fetch'
import { LOGIN_SEEN_KEY } from '../../src/src/monitoring'

const ID = 't1_ouz0d47'

afterEach(() => setMarkupConfig({}))

describe("a comment's own page", () => {
    it.each([
        ['a moderator’s removal', commentPage(ID, { kind: 'removed' }), 'removed'],
        ['its author’s deletion', commentPage(ID, { kind: 'deleted' }), 'deleted'],
        ['the comment live', commentPage(ID), 'live'],
        ['the comment live with a picture alone', commentPage(ID, { html: '<figure><img src="https://preview.redd.it/x.png"></figure>' }), 'live'],
        // A block between the reader and its author: no real author (VIEWER_BLOCKED)
        ['"[unavailable]" for its author', commentPage(ID, { author: '[unavailable]' }), 'unknown'],
        ['no author named', commentPage(ID, { author: '' }), 'unknown'],
        // Typed as words by its author: an erasure, as a thread page takes it
        ['Reddit’s own stand-in for its words', commentPage(ID, { text: '[ Removed by Reddit ]' }), 'deleted'],
        ['"[unavailable]" for its words', commentPage(ID, { text: '[unavailable]' }), 'unknown'],
        ['no words of its own', commentPage(ID, { html: '' }), 'deleted'],
        ['no words of its own, only its reply’s', commentPage(ID, { html: '', replies: comment('t1_reply', { parent: ID }) }), 'deleted'],
        ['Reddit’s own removal', commentPage(ID, { kind: 'reddit' }), 'reddit'],
        // The tree names the comment, and the comment isn't there: never removed from absence
        ['its thread without it', postElement(POST) + commentTree([]).replace('post-id', `thingId="${ID}" post-id`), 'unknown'],
        ['another page', '<html><body><shreddit-feed></shreddit-feed></body></html>', 'unknown'],
        ['Reddit’s challenge', '<html><body><form><input name="jsc_token" value="x"></form>js_challenge</body></html>', 'unknown'],
    ])('reads %s', (_, html, verdict) => {
        expect(ownCommentVerdict(html, ID)).toBe(verdict)
    })

    // Never live for what an author's edit erased, Reddit's stand-in typed as
    // words among them, which a thread page drops as a deletion's
    it.each(WORD_FORMS)('reads %s with a live author as a thread page takes it', (_, options, page) => {
        expect(ownCommentVerdict(commentPage(ID, options), ID)).toBe(page === 'kept' ? 'live' : 'deleted')
    })

    // Reddit's mark (SUBREDDIT-REMOVALS-PLAN-2026-12.md, "Reddit's own
    // removals"): a real author, unmarked, no words slot, its post and
    // permalink kept, and the notice's box, a div of class md with no slot,
    // with the edit its row shows for the background's rule
    it.each([
        ['not edited', {}, NOT_EDITED],
        ['edited at a time its row gives', { edited: '2026-11-27T08:01:02.345Z' }, Date.UTC(2026, 10, 27, 8, 1, 2, 345)],
        ['edited at a time its row doesn’t give', { edited: true }, EDITED_UNTIMED],
        ['edited at a time its row gives unreadably', { edited: 'yesterday' }, EDITED_UNTIMED],
    ])('reads Reddit’s own removal %s, with that edit', (_, options, edited) => {
        expect(readOwnComment(commentPage(ID, { kind: 'reddit', ...options }), ID)).toEqual({ verdict: 'reddit', edited })
    })

    it('reads the edit from the comment’s own row, never a reply’s', () => {
        const reply = comment('t1_reply', { parent: ID, kind: 'reddit', edited: '2026-11-27T08:01:02.345Z' })
        expect(readOwnComment(commentPage(ID, { kind: 'reddit', replies: reply }), ID)).toEqual({ verdict: 'reddit', edited: NOT_EDITED })
    })

    it.each([
        ['"[unavailable]" for its author', commentPage(ID, { kind: 'reddit', author: '[unavailable]' })],
        ['no author named', commentPage(ID, { kind: 'reddit', author: '' })],
        ['marked as its author’s deletion', commentPage(ID, { kind: 'reddit', attributes: 'is-comment-deleted' })],
        ['without its post', commentPage(ID, { kind: 'reddit' }).replace(/ postid="[^"]*"/, '')],
        ['without its permalink', commentPage(ID, { kind: 'reddit' }).replace(/ permalink="[^"]*\/comment\/[^"]*"/, '')],
        ['its notice’s box carrying a slot', commentPage(ID, { kind: 'reddit' }).replace('<div class="md">', '<div class="md" slot="notice">')],
        // Class tokens are read whole: these are other classes
        ['only start-md and px-md for classes', commentPage(ID, { kind: 'reddit' }).replace('<div class="md">', '<div class="start-md px-md">')],
        // A live comment drawn with Reddit's classes, its slot renamed: its
        // words box still carries a slot, so nothing matches (Review 34,
        // finding 141)
        ['a live comment whose words slot Reddit renamed', commentPage(ID, { redditClasses: true }).replace('slot="comment"', 'slot="comment-text"')],
        [
            'a live comment whose slot Reddit renamed, over a reply’s tombstone',
            commentPage(ID, { redditClasses: true, replies: comment('t1_reply', { parent: ID, kind: 'removed' }) }).replace(
                'slot="comment"',
                'slot="comment-text"',
            ),
        ],
    ])('reads Reddit’s mark with %s as unknown', (_, html) => {
        expect(ownCommentVerdict(html, ID)).toBe('unknown')
    })

    it('reads a live comment drawn with Reddit’s classes as live', () => {
        expect(ownCommentVerdict(commentPage(ID, { redditClasses: true }), ID)).toBe('live')
    })

    it('reads Reddit’s mark with the attributes in any case, as Reddit serves them', () => {
        const served = commentPage(ID, { kind: 'reddit' }).replace('thingid=', 'thingId=').replace('postid=', 'postId=')
        expect(ownCommentVerdict(served, ID)).toBe('reddit')
    })

    it('reads the attributes in any case, as Reddit serves them (thingId, postId)', () => {
        const served = commentPage(ID, { kind: 'removed' }).replace('thingid=', 'thingId=').replace('postid=', 'postId=')
        expect(ownCommentVerdict(served, ID)).toBe('removed')
    })

    it.each([
        ['without its post', html => html.replace(/ postid="[^"]*"/, '')],
        // The comment's, not the post's, which comes first
        ['without its permalink', html => html.replace(/ permalink="[^"]*\/comment\/[^"]*"/, '')],
        ['with words of its own', html => html.replace('<div class="md">', '<div slot="comment"><p>x</p></div><div class="md">')],
    ])('reads a tombstone %s as unknown', (_, change) => {
        expect(ownCommentVerdict(change(commentPage(ID, { kind: 'removed' })), ID)).toBe('unknown')
    })

    it('reads only the comment’s own part for its words, not its replies', () => {
        const page = commentPage(ID, { kind: 'removed', replies: comment('t1_reply', { parent: ID }) })
        expect(ownCommentVerdict(page, ID)).toBe('removed')
    })

    it('counts a deletion mark only as an attribute, not as words inside a value', () => {
        const page = commentPage(ID, { kind: 'removed', attributes: 'arialabel="is-comment-deleted"' })
        expect(ownCommentVerdict(page, ID)).toBe('removed')
    })

    it('reads a deletion mark the feed adds', () => {
        setMarkupConfig({ authorDeletedAttributes: ['is-gone'] })
        expect(ownCommentVerdict(commentPage(ID, { kind: 'removed', attributes: 'is-gone' }), ID)).toBe('deleted')
    })

    // A moderator's view (K2, "Checks signed in"): Reddit shows a removed
    // comment whole, with its mark, and the page carries the moderators'
    // menus (mod-mode), drawn or still in template markup, as on the moderator
    // round's save 10 of 12-04. Only a mark that means removed, or an author's
    // deletion, says anything there: never live.
    describe('in a moderator’s view', () => {
        it.each([
            ['marked removed on its element and its row', { verdict: 'MOD_REMOVED' }, 'removed'],
            ['marked removed on its row alone, still in its template', { verdict: 'MOD_REMOVED', verdictOn: 'row', rowIn: 'template' }, 'removed'],
            ['marked removed on its row alone, drawn', { verdict: 'MOD_REMOVED', verdictOn: 'row' }, 'removed'],
            ['marked removed on its element alone', { verdict: 'MOD_REMOVED', verdictOn: 'element' }, 'removed'],
            ['marked removed, its words erased since', { verdict: 'MOD_REMOVED', text: '[deleted]' }, 'removed'],
            ['approved after a removal', { verdict: 'MOD_APPROVED' }, 'unknown'],
            ['with an empty verdict', { verdict: '' }, 'unknown'],
            ['live, with no verdict', {}, 'unknown'],
            ['deleted by its author', { kind: 'deleted' }, 'deleted'],
            ['with words its author’s edit erased', { text: '[deleted]' }, 'deleted'],
            ['in a moderator’s tombstone’s shape', { kind: 'removed' }, 'unknown'],
            ['in Reddit’s own removal’s shape', { kind: 'reddit' }, 'unknown'],
        ])('reads a comment %s', (_, options, verdict) => {
            for (const moderator of ['drawn', 'template']) {
                expect(ownCommentVerdict(commentPage(ID, { moderator, ...options }), ID), moderator).toBe(verdict)
            }
        })

        it('reads a reply’s mark as the reply’s, never its parent’s', () => {
            const reply = comment('t1_reply', { parent: ID, verdict: 'MOD_REMOVED' })
            expect(ownCommentVerdict(commentPage(ID, { moderator: 'drawn', replies: reply }), ID)).toBe('unknown')
            expect(ownCommentVerdict(commentPage(ID, { moderator: 'drawn', replies: reply }), 't1_reply')).toBe('removed')
        })

        it('reads the view only by an attribute, never by words inside a value or the page’s text', () => {
            const named = commentPage(ID, { verdict: 'MOD_REMOVED', attributes: 'arialabel="mod-mode data-can-ban"' })
            expect(ownCommentVerdict(named, ID)).toBe('live')
            const told = commentPage(ID, { verdict: 'MOD_REMOVED', text: 'mod-mode data-can-ban' })
            expect(ownCommentVerdict(told, ID)).toBe('live')
        })

        // Turkish's and Azeri's capital "İ" is one letter longer in lower case
        it('reads the view after a title with "İ" in it', () => {
            const title = '<title>İstanbul İzmir</title>'
            const page = title + commentPage(ID, { moderator: 'drawn', verdict: 'MOD_REMOVED' })
            expect(ownCommentVerdict(page, ID)).toBe('removed')
            const old = title + oldThread([oldComment(ID, { spam: true, canBan: true })])
            expect(ownCommentVerdict(old, ID)).toBe('removed')
        })

        it('reads a mark the feed adds, and the built-in one still', () => {
            setMarkupConfig({
                removalMarks: [
                    { name: 'moderation-verdict', values: ['MOD_FILTERED'] },
                    { name: 'removal-state', values: ['GONE'] },
                ],
            })
            const verdictOf = options => ownCommentVerdict(commentPage(ID, { moderator: 'drawn', ...options }), ID)
            expect(verdictOf({ verdict: 'MOD_FILTERED' })).toBe('removed')
            expect(verdictOf({ verdict: 'MOD_REMOVED' })).toBe('removed')
            expect(verdictOf({ attributes: 'removal-state="GONE"' })).toBe('removed')
            expect(verdictOf({ attributes: 'removal-state="OTHER"' })).toBe('unknown')
            expect(verdictOf({ attributes: 'removal-state' })).toBe('unknown')
        })

        it('reads the view by an attribute the feed adds', () => {
            setMarkupConfig({ moderatorViewAttributes: ['mod-view'] })
            const page = commentPage(ID, { verdict: 'MOD_REMOVED' }).replace('<shreddit-comment-tree', '<div mod-view></div><shreddit-comment-tree')
            expect(ownCommentVerdict(page, ID)).toBe('removed')
        })

        // www serves old reddit's markup to an account set to old reddit
        it('reads old reddit’s markup by its class, in a moderator’s view alone', () => {
            expect(ownCommentVerdict(oldThread([oldComment(ID, { spam: true, canBan: true })]), ID)).toBe('removed')
            expect(ownCommentVerdict(oldThread([oldComment(ID, { canBan: true })]), ID)).toBe('unknown')
            expect(ownCommentVerdict(oldThread([oldComment(ID, { spam: true })]), ID)).toBe('unknown')
            setMarkupConfig({ removalClasses: ['filtered'] })
            const filtered = oldComment(ID, { canBan: true }).replace(' comment "', ' filtered comment "')
            expect(ownCommentVerdict(oldThread([filtered]), ID)).toBe('removed')
        })
    })
})

// A post's own page, as a check of a post a community's new posts no longer
// list reads it (Step 3d), by the thread page's rule: on new reddit's markup,
// and on old reddit's, which www serves an account set to old reddit (held low
// 163)
describe("a post's own page", () => {
    const BANNER = 'Sorry, this post has been removed by the moderators of r/pics.'
    const page = options => postElement(POST, { author: 'op', postTitle: 'Why did the Romans build roads?', ...options })
    const oldPage = options =>
        oldThread([], { postThing: oldPost(POST, { title: 'Why did the Romans build roads?', ...options }) })

    it.each([
        ['live, under its own title', {}, 'live'],
        ['under the moderators’ title', { postTitle: '[ Removed by moderator ]' }, 'removed'],
        ['removed and then deleted: the moderators’ title, its author gone, under the banner', { postTitle: '[ Removed by moderator ]', author: '[deleted]', banner: BANNER }, 'removed'],
        ['under Reddit’s banner alone, its author kept', { banner: BANNER }, 'held'],
        ['deleted: the banner, its author [deleted], its own title (low 175)', { author: '[deleted]', banner: BANNER }, 'deleted'],
        ['deleted: the banner, its author marked deleted', { authorDeleted: true, banner: BANNER }, 'deleted'],
        ['by an account deleted since: [deleted], no banner', { author: '[deleted]', authorDeleted: true }, 'live'],
        [
            'under Reddit’s own title, its author kept: Reddit’s removal',
            { postTitle: '[ Removed by Reddit ]' },
            'reddit',
        ],
        [
            'under Reddit’s own title and its banner, its author kept',
            { postTitle: '[ Removed by Reddit ]', banner: BANNER },
            'reddit',
        ],
        ['by someone the reading account blocked', { author: '[unavailable]' }, 'unknown'],
        ['with no title to read', { postTitle: undefined }, 'unknown'],
    ])('reads new reddit’s post %s', (_, options, verdict) => {
        expect(readOwnPost(page(options), POST)).toBe(verdict)
        expect(postPageServed(page(options), POST)).toBe(true)
    })

    // Signed out, a post's page carries item-state="UNMODERATED", removed or
    // not (round 2), so it marks neither a removal nor a moderator's view
    it.each([
        ['live', {}, 'live'],
        ['under Reddit’s banner alone', { banner: BANNER }, 'held'],
        ['under the moderators’ title', { postTitle: '[ Removed by moderator ]' }, 'removed'],
    ])('reads a post %s as signed out, its item-state="UNMODERATED" marking nothing', (_, options, verdict) => {
        const html = page({ ...options, attributes: 'item-state="UNMODERATED"' })
        expect(isModeratorView(html)).toBe(false)
        expect(readOwnPost(html, POST)).toBe(verdict)
    })

    it('reads nothing of a page served for another post', () => {
        expect(readOwnPost(page({ postTitle: '[ Removed by moderator ]' }), OTHER_POST)).toBe('unknown')
        expect(postPageServed(page(), OTHER_POST)).toBe(false)
        expect(postPageServed(commentPage('t1_a'), POST)).toBe(true)
    })

    // As the link a post had before its removal is answered (2026-12-29)
    it.each([
        ['its link under the moderators’ title', '/r/pics/comments/abc123/removed_by_moderator/', 'removed'],
        ['the same on a profile', '/user/Some-One/comments/abc123/removed_by_moderator/?x=1', 'removed'],
        ['another post’s', '/r/pics/comments/def456/removed_by_moderator/', 'unknown'],
        ['its link under a title of its own', '/r/pics/comments/abc123/why_was_it_removed_by_moderator/', 'unknown'],
        ['its link under Reddit’s title', '/r/pics/comments/abc123/removed_by_reddit/', 'reddit'],
        ['its link under a title that begins so', '/r/pics/comments/abc123/removed_by_reddit_admins_why/', 'unknown'],
        ['its link under a word every object knows', '/r/pics/comments/abc123/constructor/', 'unknown'],
        ['a comment’s', '/r/pics/comments/abc123/comment/removed_by_moderator/', 'unknown'],
    ])('reads a page that only sends a browser on to %s, the same for a copy marked watched', (_, link, verdict) => {
        expect(readOwnPost(sentOn(link), POST)).toBe(verdict)
        expect(readOwnPost(sentOn(link), POST, true)).toBe(verdict)
        expect(postPageServed(sentOn(link), POST)).toBe(verdict !== 'unknown')
    })

    it('reads the banner only as the post’s own child, never one a comment below it draws', () => {
        const below = `${page()}<div slot="post-removed-banner"></div>`
        expect(readOwnPost(below, POST)).toBe('live')
    })

    it.each([
        ['live, its text open', { text: '<p>Words</p>' }, 'live'],
        ['live, a link with no words box', {}, 'live'],
        ['holding “[removed]”', { boxText: '<em>[removed]</em>' }, 'removed'],
        ['under the moderators’ title', { title: '[ Removed by moderator ]' }, 'removed'],
        ['removed and then deleted: class deleted, no fullname, the moderators’ title', { deleted: true, title: '[ Removed by moderator ]', boxText: '<em>[removed]</em>' }, 'removed'],
        ['holding “[deleted]”', { boxText: '[deleted]', author: '' }, 'deleted'],
        ['its author’s deletion of a link: class deleted, no words box (Review 40’s note)', { deleted: true }, 'deleted'],
        [
            'Reddit’s own, its box marked admin_takedown, its author kept',
            { boxText: '[removed]', takedown: true },
            'reddit',
        ],
        ['under Reddit’s own title', { title: '[ Removed by Reddit ]' }, 'reddit'],
        [
            'under Reddit’s own title over “[removed]” in a box not marked Reddit’s: one read with both marks',
            { title: '[ Removed by Reddit ]', boxText: '<em>[removed]</em>' },
            'reddit',
        ],
    ])('reads old reddit’s post %s, as www serves it to an account set to old reddit', (_, options, verdict) => {
        expect(readOwnPost(oldPage(options), POST)).toBe(verdict)
    })

    it('reads nothing of old reddit’s thing with no fullname and no class deleted, a shape not seen', () => {
        const shapeless = oldPage().replace(` data-fullname="${POST}"`, '')
        expect(readOwnPost(shapeless, POST)).toBe('unknown')
    })

    // A moderator's view: Reddit shows a removed post whole under its own
    // title (save 15), so only a mark that means removed, or a deletion, says
    // anything, and nothing reads live (K2)
    it.each([
        ['marked removed', { attributes: 'moderation-verdict="MOD_REMOVED"' }, 'removed'],
        ['under the moderators’ title', { postTitle: '[ Removed by moderator ]' }, 'removed'],
        ['deleted by its author', { author: '[deleted]', banner: BANNER }, 'deleted'],
        ['live, with no mark', {}, 'unknown'],
        ['under the banner alone', { banner: BANNER }, 'unknown'],
        ['approved after a removal', { attributes: 'moderation-verdict="MOD_APPROVED"' }, 'unknown'],
        [
            'under Reddit’s own title, its author kept, as nothing more is built for moderators (K2)',
            { postTitle: '[ Removed by Reddit ]' },
            'unknown',
        ],
    ])('reads a moderator’s view of a post %s', (_, options, verdict) => {
        const menu = '<shreddit-post-mod-actions-menu mod-mode></shreddit-post-mod-actions-menu>'
        expect(readOwnPost(page(options) + menu, POST)).toBe(verdict)
    })

    // A copy marked watched (Step 4d): a removal's mark with the post's author
    // gone is its author's deletion, which wins (finding 174), on both sites
    // and on a moderator's view; anything else reads as for any copy
    it.each([
        [
            'removed and then deleted: the moderators’ title, its author gone, under the banner (1pq8228)',
            { postTitle: '[ Removed by moderator ]', author: '[deleted]', banner: BANNER },
            'removed',
            'deleted',
        ],
        ['under Reddit’s own title, its author gone', { postTitle: '[ Removed by Reddit ]', author: '[deleted]' }, 'unknown', 'deleted'],
        ['under the moderators’ title, its author kept', { postTitle: '[ Removed by moderator ]' }, 'removed', 'removed'],
        ['under Reddit’s own title, its author kept', { postTitle: '[ Removed by Reddit ]' }, 'reddit', 'reddit'],
        ['under Reddit’s banner alone, its author kept', { banner: BANNER }, 'held', 'held'],
        ['by an account deleted since: [deleted], no banner', { author: '[deleted]', authorDeleted: true }, 'live', 'live'],
    ])('reads new reddit’s post %s, the same for a copy marked watched or as its deletion', (_, options, verdict, watched) => {
        expect(readOwnPost(page(options), POST)).toBe(verdict)
        expect(readOwnPost(page(options), POST, true)).toBe(watched)
    })

    it.each([
        [
            'removed and then deleted: class deleted, no fullname, the moderators’ title, “[removed]” (1pq8228)',
            { deleted: true, title: '[ Removed by moderator ]', boxText: '<em>[removed]</em>' },
            'removed',
            'deleted',
        ],
        ['holding “[removed]”, its author gone', { author: '', boxText: '<em>[removed]</em>' }, 'removed', 'deleted'],
        ['under Reddit’s own title, its author gone', { author: '', title: '[ Removed by Reddit ]' }, 'unknown', 'deleted'],
        ['Reddit’s box marked admin_takedown, its author gone', { author: '', boxText: '[removed]', takedown: true }, 'unknown', 'deleted'],
        ['Reddit’s box marked admin_takedown holding nothing, its author gone', { author: '', boxText: '', takedown: true }, 'unknown', 'deleted'],
        ['holding “[removed]”, its author kept', { boxText: '<em>[removed]</em>' }, 'removed', 'removed'],
        [
            'Reddit’s box marked admin_takedown, its author kept',
            { boxText: '[removed]', takedown: true },
            'reddit',
            'reddit',
        ],
        ['live, by an account deleted since', { author: '', text: '<p>Words</p>' }, 'live', 'live'],
    ])('reads old reddit’s post %s, the same for a copy marked watched or as its deletion', (_, options, verdict, watched) => {
        expect(readOwnPost(oldPage(options), POST)).toBe(verdict)
        expect(readOwnPost(oldPage(options), POST, true)).toBe(watched)
    })

    it.each([
        ['marked removed, its author gone', { attributes: 'moderation-verdict="MOD_REMOVED"', author: '[deleted]' }, 'removed', 'deleted'],
        ['marked removed, its author kept', { attributes: 'moderation-verdict="MOD_REMOVED"' }, 'removed', 'removed'],
        ['with no mark, by an account deleted since', { author: '[deleted]', authorDeleted: true }, 'unknown', 'unknown'],
    ])('reads a moderator’s view of a post %s, the same for a copy marked watched or as its deletion', (_, options, verdict, watched) => {
        const menu = '<shreddit-post-mod-actions-menu mod-mode></shreddit-post-mod-actions-menu>'
        expect(readOwnPost(page(options) + menu, POST)).toBe(verdict)
        expect(readOwnPost(page(options) + menu, POST, true)).toBe(watched)
    })

    // Reddit's own removal with its author kept, as a check gives it to the
    // background, which weighs it by the edit rule: the edit the page shows of
    // the post's text, none on new reddit's markup (EDIT_UNSHOWN) and old
    // reddit's tagline's last edited time, and whether Reddit's title marks
    // it, which no edit undoes ("Reddit's own removals"); any other verdict
    // gives nothing more
    const MENU = '<shreddit-post-mod-actions-menu mod-mode></shreddit-post-mod-actions-menu>'
    const EDITED_AT = '2026-11-28T10:00:00+00:00'
    // Old reddit's tagline as Reddit draws it, with the time of posting
    // before any edit's
    const submittedAt = html =>
        html.replace(
            'submitted by',
            'submitted <time title="Fri Nov 27 07:00:00 2026 UTC" datetime="2026-11-27T07:00:00+00:00" class="live-timestamp">3 days ago</time> by',
        )
    it.each([
        [
            'new reddit’s post under Reddit’s title and its banner',
            () => page({ postTitle: '[ Removed by Reddit ]', banner: BANNER }),
            { verdict: 'reddit', edited: EDIT_UNSHOWN, titled: true },
        ],
        [
            'old reddit’s post under Reddit’s title, not edited',
            () => oldPage({ title: '[ Removed by Reddit ]' }),
            { verdict: 'reddit', edited: NOT_EDITED, titled: true },
        ],
        [
            'old reddit’s post under Reddit’s title and in its box, its text edited at a time shown',
            () => oldPage({ title: '[ Removed by Reddit ]', boxText: '[removed]', takedown: true, edited: EDITED_AT }),
            { verdict: 'reddit', edited: Date.UTC(2026, 10, 28, 10), titled: true },
        ],
        [
            'old reddit’s post under Reddit’s title, its text edited at a time not shown',
            () => oldPage({ title: '[ Removed by Reddit ]', edited: true }),
            { verdict: 'reddit', edited: EDITED_UNTIMED, titled: true },
        ],
        [
            'old reddit’s post in Reddit’s box alone, its text edited at a time shown',
            () => oldPage({ boxText: '[removed]', takedown: true, edited: EDITED_AT }),
            { verdict: 'reddit', edited: Date.UTC(2026, 10, 28, 10), titled: false },
        ],
        [
            'old reddit’s post under Reddit’s title, not edited, under a comment that was',
            () =>
                oldThread([oldComment('t1_a', { edited: EDITED_AT })], {
                    postThing: oldPost(POST, { title: '[ Removed by Reddit ]' }),
                }),
            { verdict: 'reddit', edited: NOT_EDITED, titled: true },
        ],
        [
            'old reddit’s post under Reddit’s title, its tagline’s time of posting before its edit',
            () => submittedAt(oldPage({ title: '[ Removed by Reddit ]', edited: EDITED_AT })),
            { verdict: 'reddit', edited: Date.UTC(2026, 10, 28, 10), titled: true },
        ],
        [
            'old reddit’s post under Reddit’s title, its tagline’s time of posting and no edit',
            () => submittedAt(oldPage({ title: '[ Removed by Reddit ]' })),
            { verdict: 'reddit', edited: NOT_EDITED, titled: true },
        ],
        [
            'a moderator’s view of Reddit’s title, which says nothing (K2)',
            () => page({ postTitle: '[ Removed by Reddit ]' }) + MENU,
            { verdict: 'unknown' },
        ],
        [
            'the moderators’ title on a post edited',
            () => oldPage({ title: '[ Removed by moderator ]', edited: true }),
            { verdict: 'removed' },
        ],
        ['a live post edited', () => oldPage({ text: '<p>Words</p>', edited: EDITED_AT }), { verdict: 'live' }],
    ])('gives a check %s', (_, html, read) => {
        expect(readOwnPostPage(html(), POST)).toEqual(read)
    })

    it('gives a watched person’s post under Reddit’s title with its author gone as deleted, and nothing more', () => {
        expect(readOwnPostPage(page({ postTitle: '[ Removed by Reddit ]', author: '[deleted]' }), POST, true)).toEqual({
            verdict: 'deleted',
        })
        expect(readOwnPostPage(oldPage({ author: '', title: '[ Removed by Reddit ]' }), POST, true)).toEqual({
            verdict: 'deleted',
        })
    })

    it.each([
        ['A title', 'a_title'],
        ['Its  title,\tin 2 – or 3 – words', 'its_title_in_2_or_3_words'],
        ['“Quoted” isn’t it? 9-year-old’s U.S. trip_2', 'quoted_isnt_it_9yearolds_us_trip_2'],
        ['_Under_ __scores__', 'under_scores'],
        // Letters of any alphabet
        ['Où est Łódź? Где?', 'où_est_łódź_где'],
        ['É'.repeat(60), 'é'.repeat(50)],
        [`x${'𝒜'.repeat(60)}`, `x${'𝒜'.repeat(49)}`],
        // 50 characters at most, the last word in them left out, cut or whole
        ['Which of the older bridges in this town was the first to close?', 'which_of_the_older_bridges_in_this_town_was_the'],
        [`Which of the older bridges in this town is open ${'x'.repeat(9)}`, 'which_of_the_older_bridges_in_this_town_is_open'],
        ['x'.repeat(60), 'x'.repeat(50)],
        ['¿…?', '_'],
    ])('reads its own www page at the link Reddit gives it, by its title: %s', (title, inLink) => {
        const url = `https://www.reddit.com/r/pics/comments/abc123/${encodeURIComponent(inLink)}/`
        expect(buildPostThreadUrl('pics', POST, title)).toBe(url)
    })

    it('reads a post of a profile’s own under /user/, and builds no address for a bad name', () => {
        expect(buildPostThreadUrl('u_Some-One', POST, 'A title')).toBe(
            'https://www.reddit.com/user/Some-One/comments/abc123/a_title/',
        )
        expect(buildPostThreadUrl('a b', POST, 'A title')).toBeNull()
        expect(buildPostThreadUrl('pics', 't1_abc', 'A title')).toBeNull()
    })
})

const WWW = 'https://www.reddit.com'
const DAY = 24 * 60 * 60 * 1000
const fromThread = {
    tab: { id: 5, url: WWW + THREAD, incognito: false, cookieStoreId: 'firefox-default' },
    frameId: 0,
    url: WWW + THREAD,
}
const fromRemovals = {
    tab: { id: 8, url: 'chrome-extension://fakeid/src/removals.html', incognito: false, cookieStoreId: 'firefox-default' },
    url: 'chrome-extension://fakeid/src/removals.html',
}
const record = (id, changes = {}) => ({
    id,
    post: POST,
    parent: POST,
    subreddit: 'pics',
    author: 'someone',
    created: Date.now() - 60000,
    html: '<p>Words</p>',
    seen: Date.now() - 1000,
    ...changes,
})
// Reddit's answer for each comment's own page, by id; each request, with when
// it went out and whether it carried cookies
let pages, requests
const idOf = url => `t1_${(String(url).match(/\/comment\/([a-z0-9]+)\//) || [])[1]}`
// A comment's own page that says neither way: its author blocked from the reader
const unknownPage = id => commentPage(id, { author: '[unavailable]' })

describe('the background’s check', () => {
    let background
    beforeAll(async () => {
        background = await loadBackground()
    })

    beforeEach(async () => {
        __resetStorage({}, { [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: 0 } })
        delete browserMock.storage.session
        chrome.extension.inIncognitoContext = false
        _resetArchiveBackground()
        _resetArchiveCheck()
        _checkPace.gapMs = 0
        _wwwRouteTiming.switchDelayMs = 0
        browserMock.tabs.query = async () => []
        pages = {}
        requests = []
        globalThis.fetch = vi.fn(async (url, init) => {
            requests.push({ url: String(url), at: Date.now(), credentials: init?.credentials })
            const page = pages[idOf(url)]
            if (typeof page === 'function') return page()
            return page === undefined ? res(404, 'nothing here') : res(200, page, 'text/html; charset=utf-8')
        })
        await clearArchive()
    })

    afterEach(() => {
        _checkPace.gapMs = 3000
        closeArchiveStore()
    })

    const check = (ids, sender = fromThread) => background.send({ action: 'archive-check', post: POST, ids }, sender)

    it("lists what's kept for the thread the page shows, and no other thread's", async () => {
        await keepComments([record('t1_a'), record('t1_b', { parent: 't1_a' }), record('t1_c', { post: OTHER_POST, parent: OTHER_POST })])
        expect(await background.send({ action: 'archive-kept', post: POST }, fromThread)).toEqual({
            ok: true,
            checks: true,
            kept: [
                { id: 't1_a', parent: POST },
                { id: 't1_b', parent: 't1_a' },
            ],
        })
        expect(await background.send({ action: 'archive-kept', post: OTHER_POST }, fromThread)).toEqual({
            ok: false,
            error: 'forbidden',
        })
    })

    it('reads each comment’s own page, signed out, and acts on what it says', async () => {
        await keepComments([record('t1_rem'), record('t1_del'), record('t1_unk')])
        pages = {
            t1_rem: commentPage('t1_rem', { kind: 'removed' }),
            t1_del: commentPage('t1_del', { kind: 'deleted' }),
            t1_unk: unknownPage('t1_unk'),
            t1_live: commentPage('t1_live'),
        }
        await keepComments([record('t1_live')])
        const answer = await check(['t1_rem', 't1_del', 't1_unk', 't1_live'])
        expect(answer).toMatchObject({
            ok: true,
            verdicts: { t1_rem: 'removed', t1_del: 'deleted', t1_unk: 'unknown', t1_live: 'live' },
            copies: [expect.objectContaining({ id: 't1_rem', html: '<p>Words</p>' })],
            later: [],
        })
        // Built from the kept record, never from the page's message, and with no cookies
        expect(requests.map(r => r.url.replace(/\?.*$/, ''))).toEqual([
            `${WWW}/r/pics/comments/abc123/comment/rem/`,
            `${WWW}/r/pics/comments/abc123/comment/del/`,
            `${WWW}/r/pics/comments/abc123/comment/unk/`,
            `${WWW}/r/pics/comments/abc123/comment/live/`,
        ])
        expect(requests.every(r => r.credentials === 'omit')).toBe(true)
        // The deletion's copy went; the removal is never read again on its own,
        // the unknown one not for a day, the live one not until it's read live
        // or a removal shows (K1)
        expect(await keptOfPost(POST)).toEqual([
            { id: 't1_live', parent: POST, liveAt: expect.any(Number) },
            { id: 't1_rem', parent: POST, checkedAt: expect.any(Number), removedAt: expect.any(Number) },
            { id: 't1_unk', parent: POST, checkedAt: expect.any(Number) },
        ])
    })

    // The removals page's grey copies (the user's call, 12-09): its person's
    // check, named by the copy's id alone, read as a thread page's button
    // reads it, and only of a copy the page lists grey
    it('checks a grey copy the removals page names by its id, a comment or a post, and no copy that isn’t grey', async () => {
        const checkHere = id => background.send({ action: 'archive-removals-check', id }, fromRemovals)
        await keepComments([record('t1_gone'), record('t1_del'), record('t1_known'), record('t1_listed')])
        await keepPosts(
            [{ id: POST, subreddit: 'pics', author: 'op', created: Date.now() - DAY, title: 'A title', html: '', seen: Date.now() - 1000 }],
            'thread',
        )
        // Missing from its thread; one known removed by its tombstone; a post
        // under Reddit's banner alone
        await background.send({ action: 'archive-show', post: POST, ids: ['t1_gone', 't1_del'], unsettled: true }, fromThread)
        await background.send({ action: 'archive-show', post: POST, ids: ['t1_known'] }, fromThread)
        await showPost(POST, false, Date.now())
        const listed = await keptRemovals('', 0, 50)
        expect(Object.fromEntries(listed.copies.map(copy => [copy.id, !!copy.removedAt]))).toEqual({
            [POST]: false,
            t1_del: false,
            t1_gone: false,
            t1_known: true,
        })
        pages = {
            t1_gone: commentPage('t1_gone', { kind: 'removed' }),
            t1_del: commentPage('t1_del', { kind: 'deleted' }),
            t1_known: commentPage('t1_known', { kind: 'removed' }),
            t1_listed: commentPage('t1_listed', { kind: 'removed' }),
        }
        const postPage = postElement(POST, { author: 'op', postTitle: '[ Removed by moderator ]' })
        const comments = globalThis.fetch
        globalThis.fetch = vi.fn(async (url, init) =>
            /\/comment\//.test(String(url))
                ? comments(url, init)
                : (requests.push({ url: String(url) }), res(200, postPage, 'text/html; charset=utf-8')),
        )
        expect(await checkHere('t1_gone')).toMatchObject({ ok: true, verdicts: { t1_gone: 'removed' } })
        expect(await checkHere('t1_del')).toMatchObject({ ok: true, verdicts: { t1_del: 'deleted' } })
        expect(await checkHere(POST)).toMatchObject({ ok: true, verdicts: { [POST]: 'removed' } })
        // Known removed, never missing, gone since, or never kept: nothing read
        const read = requests.length
        for (const id of ['t1_known', 't1_listed', 't1_del', 't1_gone', POST, 't1_never', 't3_never']) {
            expect(await checkHere(id)).toEqual({ ok: false, error: 'gone' })
        }
        expect(requests).toHaveLength(read)
        expect(requests.map(r => r.url.replace(/\?.*$/, ''))).toEqual([
            `${WWW}/r/pics/comments/abc123/comment/gone/`,
            `${WWW}/r/pics/comments/abc123/comment/del/`,
            `${WWW}/r/pics/comments/abc123/a_title/`,
        ])
        const after = await keptRemovals('', 0, 50)
        expect(Object.fromEntries(after.copies.map(copy => [copy.id, copy.how]))).toEqual({
            [POST]: 'check',
            t1_gone: 'check',
            t1_known: 'thread',
        })
        // Named wrongly: refused
        for (const id of [undefined, ['t1_gone'], 't2_someone', 'T1_GONE']) {
            expect(await checkHere(id)).toEqual({ ok: false, error: 'forbidden' })
        }
    })

    it('never reads a comment known removed again on its own, found by a check or its tombstone, but does when its person asks', async () => {
        await keepComments([record('t1_rem'), record('t1_tomb')])
        pages = {
            t1_rem: commentPage('t1_rem', { kind: 'removed' }),
            t1_tomb: commentPage('t1_tomb', { kind: 'removed' }),
        }
        await check(['t1_rem'])
        expect(requests).toHaveLength(1)
        // Its tombstone said so, and no check has read it
        await background.send({ action: 'archive-show', post: POST, ids: ['t1_tomb'] }, fromThread)
        const realNow = Date.now
        try {
            for (const later of [0, 8 * DAY, 29 * DAY]) {
                Date.now = () => realNow() + later
                expect(await check(['t1_rem', 't1_tomb'])).toMatchObject({ ok: true, verdicts: {} })
            }
        } finally {
            Date.now = realNow
        }
        expect(requests).toHaveLength(1)
        const asked = { action: 'archive-check', post: POST, ids: ['t1_rem', 't1_tomb'], asked: true }
        expect(await background.send(asked, fromThread)).toMatchObject({
            ok: true,
            verdicts: { t1_rem: 'removed', t1_tomb: 'removed' },
        })
        expect(requests).toHaveLength(3)
    })

    it('keeps a comment known removed that its author deleted afterwards, as a removal, and tells tabs only of the copies dropped', async () => {
        await keepComments([record('t1_rem'), record('t1_reply', { parent: 't1_rem' }), record('t1_del')])
        // Its tombstone showed it removed
        await background.send({ action: 'archive-show', post: POST, ids: ['t1_rem'] }, fromThread)
        const toTabs = []
        const [query, sendMessage] = [browserMock.tabs.query, browserMock.tabs.sendMessage]
        browserMock.tabs.query = async () => [{ id: 7, url: WWW + THREAD }]
        browserMock.tabs.sendMessage = async (...args) => toTabs.push(args)
        try {
            // New reddit draws it "Comment deleted by user" (t1_n67nggh), beside a fresh deletion
            const drop = { action: 'archive-drop', post: POST, ids: ['t1_rem', 't1_del'] }
            expect(await background.send(drop, fromThread)).toEqual({ ok: true, dropped: 1 })
            // Its own page draws it the same way, for a person's own check:
            // still a removal, its copy shown
            pages = { t1_rem: commentPage('t1_rem', { kind: 'deleted' }) }
            const asked = { action: 'archive-check', post: POST, ids: ['t1_rem'], asked: true }
            expect(await background.send(asked, fromThread)).toMatchObject({
                ok: true,
                verdicts: { t1_rem: 'removed' },
                copies: [expect.objectContaining({ id: 't1_rem', html: '<p>Words</p>' })],
            })
        } finally {
            Object.assign(browserMock.tabs, { query, sendMessage })
        }
        expect(requests).toHaveLength(1)
        expect(toTabs).toEqual([[7, { action: 'archive-dropped', ids: ['t1_del'] }]])
        expect(await keptOfPost(POST)).toEqual([
            { id: 't1_rem', parent: POST, checkedAt: expect.any(Number), removedAt: expect.any(Number) },
            { id: 't1_reply', parent: 't1_rem' },
        ])
    })

    // Step 4d: a watched person's copy, marked, goes on its author's
    // deletion, a known removal too, never turned into 'removed' (finding 46)
    it('drops a watched person’s comment known removed that its author deleted afterwards, by its tombstone or an asked check, and keeps another’s', async () => {
        const marks = { watched: new Set(['someone']), paused: new Set() }
        await keepComments(
            [record('t1_rem'), record('t1_rem2'), record('t1_other', { author: 'other' })],
            new Map(),
            'thread',
            marks,
        )
        await background.send({ action: 'archive-show', post: POST, ids: ['t1_rem', 't1_rem2', 't1_other'] }, fromThread)
        const toTabs = []
        const [query, sendMessage] = [browserMock.tabs.query, browserMock.tabs.sendMessage]
        browserMock.tabs.query = async () => [{ id: 7, url: WWW + THREAD }]
        browserMock.tabs.sendMessage = async (...args) => toTabs.push(args)
        try {
            // Its "deleted by user" tombstone, beside another's known removal
            const drop = { action: 'archive-drop', post: POST, ids: ['t1_rem', 't1_other'] }
            expect(await background.send(drop, fromThread)).toEqual({ ok: true, dropped: 1 })
            // Its own page drawn as its author's deletion, for a person's own check
            pages = {
                t1_rem2: commentPage('t1_rem2', { kind: 'deleted' }),
                t1_other: commentPage('t1_other', { kind: 'deleted' }),
            }
            const asked = { action: 'archive-check', post: POST, ids: ['t1_rem2', 't1_other'], asked: true }
            expect(await background.send(asked, fromThread)).toMatchObject({
                ok: true,
                verdicts: { t1_rem2: 'deleted', t1_other: 'removed' },
                copies: [expect.objectContaining({ id: 't1_other' })],
            })
        } finally {
            Object.assign(browserMock.tabs, { query, sendMessage })
        }
        expect(toTabs).toEqual([
            [7, { action: 'archive-dropped', ids: ['t1_rem'] }],
            [7, { action: 'archive-dropped', ids: ['t1_rem2'] }],
        ])
        expect(await keptOfPost(POST)).toEqual([
            { id: 't1_other', parent: POST, checkedAt: expect.any(Number), removedAt: expect.any(Number) },
        ])
    })

    it('shows the copy of a comment the thread no longer shows without taking it for a removal', async () => {
        await keepComments([record('t1_gone', { score: 42 }), record('t1_tomb')])
        const show = (ids, extra = {}) => background.send({ action: 'archive-show', post: POST, ids, ...extra }, fromThread)
        const [unsettled] = (await show(['t1_gone'], { unsettled: true })).copies
        expect(unsettled).toEqual({
            id: 't1_gone',
            author: 'someone',
            html: '<p>Words</p>',
            readAt: expect.any(Number),
            created: expect.any(Number),
            score: 42,
        })
        // A moderator's tombstone is a removal
        const [filled] = (await show(['t1_tomb'])).copies
        expect(filled).toMatchObject({ id: 't1_tomb', removedAt: expect.any(Number) })
        expect(await keptOfPost(POST)).toEqual([
            { id: 't1_gone', parent: POST },
            { id: 't1_tomb', parent: POST, removedAt: expect.any(Number) },
        ])
        expect(requests).toEqual([])
    })

    it('asks nothing again for a day about a comment whose check came back unknown', async () => {
        await keepComments([record('t1_unk')])
        pages = { t1_unk: unknownPage('t1_unk') }
        await check(['t1_unk'])
        expect(await check(['t1_unk'])).toMatchObject({ ok: true, verdicts: {} })
        expect(requests).toHaveLength(1)
        const realNow = Date.now
        try {
            Date.now = () => realNow() + DAY + 1000
            await check(['t1_unk'])
        } finally {
            Date.now = realNow
        }
        expect(requests).toHaveLength(2)
    })

    it('reads nothing during a second account’s sign-in, nor while monitoring rests', async () => {
        await keepComments([record('t1_a')])
        pages = { t1_a: commentPage('t1_a', { kind: 'removed' }) }
        await browserMock.storage.local.set({ [VIEWER_CONNECT_KEY]: { started: Date.now(), main: [] } })
        expect(await check(['t1_a'])).toMatchObject({ ok: true, verdicts: {}, later: ['t1_a'], stopped: 'busy' })
        await browserMock.storage.local.remove(VIEWER_CONNECT_KEY)
        await browserMock.storage.local.set({ rate_limit_until: Date.now() + 60000 })
        expect(await check(['t1_a'])).toMatchObject({ ok: true, verdicts: {}, later: ['t1_a'], stopped: 'resting' })
        expect(requests).toEqual([])
    })

    it('checks a few comments a click, a fixed gap apart, and leaves the rest for the next', async () => {
        const ids = Array.from({ length: MAX_CHECKED_AT_ONCE + 2 }, (_, i) => `t1_m${i.toString(36)}`)
        await keepComments(ids.map(id => record(id)))
        ids.forEach(id => (pages[id] = commentPage(id)))
        _checkPace.gapMs = 40
        const answer = await check(ids)
        expect(Object.keys(answer.verdicts)).toEqual(ids.slice(0, MAX_CHECKED_AT_ONCE))
        expect(answer.later).toEqual(ids.slice(MAX_CHECKED_AT_ONCE))
        const gaps = requests.slice(1).map((r, i) => r.at - requests[i].at)
        expect(Math.min(...gaps)).toBeGreaterThanOrEqual(35)
    })

    it('checks one click at a time', async () => {
        await keepComments([record('t1_a')])
        let answer
        pages = { t1_a: () => new Promise(resolve => (answer = resolve)) }
        const first = check(['t1_a'])
        await vi.waitFor(() => expect(requests).toHaveLength(1))
        expect(await check(['t1_a'])).toEqual({ ok: false, error: 'busy' })
        answer(res(200, commentPage('t1_a', { kind: 'removed' }), 'text/html'))
        expect(await first).toMatchObject({ ok: true, verdicts: { t1_a: 'removed' } })
    })

    it('ends a click when Reddit answers nothing, and marks nothing', async () => {
        await keepComments([record('t1_a'), record('t1_b')])
        globalThis.fetch = vi.fn(async () => {
            throw new TypeError('Failed to fetch')
        })
        expect(await check(['t1_a', 't1_b'])).toMatchObject({ ok: true, verdicts: {}, later: ['t1_a', 't1_b'], stopped: 'failed' })
        expect(await keptOfPost(POST)).toEqual([
            { id: 't1_a', parent: POST },
            { id: 't1_b', parent: POST },
        ])
    })

    it('checks nothing while the remote switch is off, and the kept list says so', async () => {
        await keepComments([record('t1_a')])
        await browserMock.storage.local.set({ dev_disable_archive_check: true })
        expect(await check(['t1_a'])).toEqual({ ok: false, error: 'off' })
        expect(await background.send({ action: 'archive-kept', post: POST }, fromThread)).toMatchObject({ checks: false })
        expect(requests).toEqual([])
    })

    it('checks nothing while the fills’ remote switch is off, since a check shows and drops copies too', async () => {
        await keepComments([record('t1_a')])
        pages = { t1_a: commentPage('t1_a', { kind: 'deleted' }) }
        await browserMock.storage.local.set({ dev_disable_archive_fill: true })
        expect(await check(['t1_a'])).toEqual({ ok: false, error: 'off' })
        expect(await background.send({ action: 'archive-kept', post: POST }, fromThread)).toMatchObject({ checks: false })
        expect(requests).toEqual([])
        expect(await keptOfPost(POST)).toHaveLength(1)
    })

    it('reads with no cookies and no marker, and never through a tab, so nothing ties it to the account', async () => {
        await keepComments([record('t1_rem')])
        pages = { t1_rem: commentPage('t1_rem', { kind: 'removed' }) }
        const toTabs = []
        const [query, sendMessage] = [browserMock.tabs.query, browserMock.tabs.sendMessage]
        browserMock.tabs.query = async () => [{ id: 7, url: `${WWW}/user/someone/` }]
        browserMock.tabs.sendMessage = async (...args) => toTabs.push(args)
        try {
            expect(await check(['t1_rem'])).toMatchObject({ ok: true, verdicts: { t1_rem: 'removed' } })
        } finally {
            Object.assign(browserMock.tabs, { query, sendMessage })
        }
        expect(toTabs).toEqual([])
        expect(requests).toEqual([expect.objectContaining({ credentials: 'omit' })])
        expect(requests[0].url).not.toContain('rv_public')
    })

    it('reads a thread kept from signed-out readers as unknown, every comment the click asked about', async () => {
        await keepComments([record('t1_a'), record('t1_b'), record('t1_c')])
        globalThis.fetch = vi.fn(async url => {
            requests.push({ url: String(url) })
            return res(403, 'forbidden')
        })
        expect(await check(['t1_a', 't1_b', 't1_c'])).toMatchObject({
            ok: true,
            verdicts: { t1_a: 'unknown', t1_b: 'unknown', t1_c: 'unknown' },
            later: [],
        })
        expect((await keptOfPost(POST)).every(ref => ref.checkedAt)).toBe(true)
        // Not asked again for a day, and nothing read for the comments after the first
        const reads = requests.length
        expect(await check(['t1_a', 't1_b', 't1_c'])).toMatchObject({ ok: true, verdicts: {} })
        expect(requests).toHaveLength(reads)
        expect(requests.every(r => r.url.includes('/comment/a/'))).toBe(true)
    })

    const CAPTCHA = '<html><head><title>Reddit - Prove your humanity</title></head><body></body></html>'

    it.each([
        ['a captcha', () => res(200, CAPTCHA, 'text/html; charset=utf-8')],
        [
            'no answer',
            () => {
                throw new TypeError('Failed to fetch')
            },
        ],
    ])('reads %s on the first routes and the block page on the last as no page, not a thread kept from signed-out readers', async (_, first) => {
        await keepComments([record('t1_a'), record('t1_b')])
        globalThis.fetch = vi.fn(async url => {
            requests.push({ url: String(url) })
            return requests.length < 3 ? first() : blockPage()
        })
        expect(await check(['t1_a', 't1_b'])).toMatchObject({ ok: true, verdicts: {}, later: ['t1_a', 't1_b'], stopped: 'failed' })
        expect(requests).toHaveLength(3)
        expect(await keptOfPost(POST)).toEqual([
            { id: 't1_a', parent: POST },
            { id: 't1_b', parent: POST },
        ])
    })

    it('rests no route after a thread every route refuses with a 403, so the next check tries them all', async () => {
        await keepComments([record('t1_a'), record('t1_b')])
        globalThis.fetch = vi.fn(async url => {
            requests.push({ url: String(url) })
            return res(403, 'forbidden')
        })
        expect(await check(['t1_a'])).toMatchObject({ ok: true, verdicts: { t1_a: 'unknown' }, gated: true })
        expect(requests).toHaveLength(3)
        // The first route draws a captcha, the next serves the page
        let n = 0
        globalThis.fetch = vi.fn(async () =>
            ++n === 1
                ? res(200, CAPTCHA, 'text/html; charset=utf-8')
                : res(200, commentPage('t1_b', { kind: 'removed' }), 'text/html; charset=utf-8'),
        )
        expect(await check(['t1_b'])).toMatchObject({ ok: true, verdicts: { t1_b: 'removed' } })
    })

    it('gives a tab’s tombstones a minute’s asks of their own, whatever copies of missing comments its page asked for', async () => {
        const missing = Array.from({ length: ASKED_PER_MINUTE }, (_, i) => `t1_m${i.toString(36)}`)
        await keepComments([...missing.map(id => record(id)), record('t1_tomb')])
        const show = (ids, extra = {}) => background.send({ action: 'archive-show', post: POST, ids, ...extra }, fromThread)
        for (let i = 0; i < missing.length; i += MAX_ASKED) {
            expect((await show(missing.slice(i, i + MAX_ASKED), { unsettled: true })).later).toEqual([])
        }
        expect(await show(['t1_tomb'])).toMatchObject({ copies: [expect.objectContaining({ id: 't1_tomb' })], later: [] })
        // The copies of missing comments have had their minute
        expect(await show(['t1_m0'], { unsettled: true })).toEqual({ ok: true, copies: [], later: ['t1_m0'] })
    })

    it('reads a comment whose page is gone as unknown, and goes on to the next', async () => {
        await keepComments([record('t1_gone'), record('t1_rem')])
        pages = { t1_rem: commentPage('t1_rem', { kind: 'removed' }) }
        expect(await check(['t1_gone', 't1_rem'])).toMatchObject({
            ok: true,
            verdicts: { t1_gone: 'unknown', t1_rem: 'removed' },
            later: [],
        })
    })

    it('asks its gates right before each read, after the gap', async () => {
        await keepComments([record('t1_a'), record('t1_b')])
        _checkPace.gapMs = 60
        pages = {
            t1_a: () => {
                // A second account starts signing in while the check waits out its gap
                setTimeout(() => browserMock.storage.local.set({ [VIEWER_CONNECT_KEY]: { started: Date.now(), main: [] } }), 10)
                return res(200, commentPage('t1_a'), 'text/html; charset=utf-8')
            },
            t1_b: commentPage('t1_b'),
        }
        expect(await check(['t1_a', 't1_b'])).toMatchObject({ verdicts: { t1_a: 'live' }, later: ['t1_b'], stopped: 'busy' })
        expect(requests).toHaveLength(1)
        // What was read before the gate is kept, and what wasn't stays as it was
        expect(await keptOfPost(POST)).toEqual([
            { id: 't1_a', parent: POST, liveAt: expect.any(Number) },
            { id: 't1_b', parent: POST },
        ])
        await browserMock.storage.local.remove(VIEWER_CONNECT_KEY)
    })

    it('stops, and changes nothing, once the archive is turned off during a check', async () => {
        await keepComments([record('t1_a'), record('t1_b')])
        _checkPace.gapMs = 20
        const turnedOff = { on: false, days: 30, resetAt: Date.now() }
        pages = {
            t1_a: async () => {
                await browserMock.storage.local.set({ [ARCHIVE_SETTINGS_KEY]: turnedOff })
                background.storageChanged(
                    { [ARCHIVE_SETTINGS_KEY]: { oldValue: { on: true, days: 30, resetAt: 0 }, newValue: turnedOff } },
                    'local',
                )
                return res(200, commentPage('t1_a', { kind: 'removed' }), 'text/html; charset=utf-8')
            },
            t1_b: commentPage('t1_b', { kind: 'deleted' }),
        }
        expect(await check(['t1_a', 't1_b'])).toEqual({ ok: false, error: 'off' })
        expect(requests).toHaveLength(1)
        expect(await keptOfPost(POST)).toEqual([
            { id: 't1_a', parent: POST },
            { id: 't1_b', parent: POST },
        ])
    })

    it('waits no longer than the gap between reads, even after the clock went back', async () => {
        await keepComments([record('t1_a')])
        pages = { t1_a: commentPage('t1_a') }
        _checkPace.gapMs = 40
        const session = {}
        browserMock.storage.session = makeStorageArea(() => session)
        session.personal_archive_check_read_at = Date.now() + 60 * 60 * 1000
        const started = Date.now()
        expect(await check(['t1_a'])).toMatchObject({ ok: true, verdicts: { t1_a: 'live' } })
        expect(Date.now() - started).toBeLessThan(1000)
    })

    it('never reads a comment found live again on its own, days later too, but does when its person asks (K1)', async () => {
        await keepComments([record('t1_live')])
        pages = { t1_live: commentPage('t1_live') }
        expect(await check(['t1_live'])).toMatchObject({ ok: true, verdicts: { t1_live: 'live' }, copies: [], later: [] })
        const realNow = Date.now
        try {
            for (const later of [DAY + 1000, 30 * DAY]) {
                Date.now = () => realNow() + later
                expect(await check(['t1_live'])).toMatchObject({ ok: true, verdicts: {} })
            }
        } finally {
            Date.now = realNow
        }
        expect(requests).toHaveLength(1)
        const asked = { action: 'archive-check', post: POST, ids: ['t1_live'], asked: true }
        expect(await background.send(asked, fromThread)).toMatchObject({ ok: true, verdicts: { t1_live: 'live' } })
        expect(requests).toHaveLength(2)
    })

    it('ends what a check found live once a tombstone shows a removal, or a page reads the comment live (K1)', async () => {
        await keepComments([record('t1_rem'), record('t1_read')])
        pages = { t1_rem: commentPage('t1_rem'), t1_read: commentPage('t1_read') }
        await check(['t1_rem', 't1_read'])
        const [filled] = (await background.send({ action: 'archive-show', post: POST, ids: ['t1_rem'] }, fromThread)).copies
        expect(filled).toMatchObject({ id: 't1_rem', removedAt: expect.any(Number) })
        const realNow = Date.now
        try {
            Date.now = () => realNow() + 1000
            const save = { action: 'archive-save', comments: [record('t1_read', { seen: Date.now() })] }
            expect(await background.send(save, fromThread)).toMatchObject({ ok: true })
        } finally {
            Date.now = realNow
        }
        expect(await keptOfPost(POST)).toEqual([
            { id: 't1_read', parent: POST },
            { id: 't1_rem', parent: POST, removedAt: expect.any(Number) },
        ])
    })

    it('ends a removal found before when its person asks and the comment’s own page shows it live again (K1)', async () => {
        await keepComments([record('t1_a')])
        await background.send({ action: 'archive-show', post: POST, ids: ['t1_a'] }, fromThread)
        pages = { t1_a: commentPage('t1_a') }
        const asked = { action: 'archive-check', post: POST, ids: ['t1_a'], asked: true }
        expect(await background.send(asked, fromThread)).toMatchObject({ ok: true, verdicts: { t1_a: 'live' }, copies: [] })
        expect(await keptOfPost(POST)).toEqual([{ id: 't1_a', parent: POST, liveAt: expect.any(Number) }])
    })

    it('marks a comment read live before a thread kept from signed-out readers live, the rest unknown (K1)', async () => {
        await keepComments([record('t1_a'), record('t1_b')])
        globalThis.fetch = vi.fn(async url => {
            requests.push({ url: String(url) })
            return idOf(url) === 't1_a' ? res(200, commentPage('t1_a'), 'text/html; charset=utf-8') : res(403, 'forbidden')
        })
        expect(await check(['t1_a', 't1_b'])).toMatchObject({ ok: true, verdicts: { t1_a: 'live', t1_b: 'unknown' }, gated: true })
        expect(await keptOfPost(POST)).toEqual([
            { id: 't1_a', parent: POST, liveAt: expect.any(Number) },
            { id: 't1_b', parent: POST, checkedAt: expect.any(Number) },
        ])
    })

    it('checks only for the thread the page shows', async () => {
        await keepComments([record('t1_a')])
        const elsewhere = { ...fromThread, tab: { ...fromThread.tab, url: WWW + OTHER_THREAD }, url: WWW + OTHER_THREAD }
        expect(await check(['t1_a'], elsewhere)).toEqual({ ok: false, error: 'forbidden' })
        expect(requests).toEqual([])
    })

    // "Checks signed in" (SUBREDDIT-REMOVALS-PLAN-2026-12.md): the second
    // account when one is connected and working, else the person's login,
    // else, with no Reddit login in the browser, signed out with no cookies.
    // Never through a tab, never signed out while the browser has a login.
    describe('the account it reads as', () => {
        const TOKEN = 'ab'.repeat(16)
        const LOGIN_COOKIE = 'reddit_session'
        const HALF_HOUR = 30 * 60 * 1000
        const viewerCookie = (expires = Date.now() / 1000 + 86400) => ({
            name: LOGIN_COOKIE,
            value: 'second',
            domain: '.reddit.com',
            path: '/',
            secure: true,
            httpOnly: true,
            hostOnly: false,
            expirationDate: expires,
        })
        // Connected, and found signed in by Reddit's me.json within the half
        // hour, so a check asks no more (held low 55), unless asked otherwise
        const connect = (changes = {}, identity = 'ok') =>
            browserMock.storage.local.set({
                [VIEWER_KEY]: { name: 'second', token: TOKEN, cookies: [viewerCookie()], connectedAt: 1, ...changes },
                ...(identity && { [VIEWER_IDENTITY_KEY]: { token: TOKEN, result: identity, t: Date.now() } }),
            })
        const signIn = () => fill([cookie(LOGIN_COOKIE, 'mine')])
        const as = request =>
            request.url.includes(`rv_viewer=${TOKEN}`)
                ? 'viewer'
                : request.credentials === 'include'
                  ? 'login'
                  : request.credentials === 'omit'
                    ? 'signed out'
                    : '?'
        const reads = () => requests.map(r => [as(r), idOf(r.url)])
        const local = async key => (await browserMock.storage.local.get(key))[key]
        const asked = ids => background.send({ action: 'archive-check', post: POST, ids, asked: true }, fromThread)
        // A private community's own page for an account that isn't a member:
        // a 403 that isn't the edge's block page
        const privatePage = () => res(403, '<html><body>This community is private</body></html>', 'text/html; charset=utf-8')
        const answering = byAccount =>
            (globalThis.fetch = vi.fn(async (url, init) => {
                const request = { url: String(url), at: Date.now(), credentials: init?.credentials, cache: init?.cache }
                requests.push(request)
                const answer = byAccount[as(request)]
                return answer ? answer(url) : res(200, commentPage(idOf(url), { kind: 'removed' }), 'text/html; charset=utf-8')
            }))

        beforeEach(() => {
            fill([])
            _resetLoggedInFetchState()
            for (const memory of Object.values(_viewerFetchState)) for (const key of Object.keys(memory)) delete memory[key]
        })
        afterEach(() => fill([]))

        it('reads as the second account when one is connected, its marker on the address and none of the browser’s cookies, though the person is signed in', async () => {
            await keepComments([record('t1_a')])
            pages = { t1_a: commentPage('t1_a', { kind: 'removed' }) }
            await connect()
            signIn()
            expect(await check(['t1_a'])).toMatchObject({ ok: true, verdicts: { t1_a: 'removed' } })
            expect(reads()).toEqual([['viewer', 't1_a']])
            expect(requests[0].credentials).toBe('omit')
        })

        it('reads with the person’s login with no second account, and signed out with no login in the browser', async () => {
            await keepComments([record('t1_a'), record('t1_b')])
            pages = { t1_a: commentPage('t1_a', { kind: 'removed' }), t1_b: commentPage('t1_b', { kind: 'removed' }) }
            signIn()
            expect(await check(['t1_a'])).toMatchObject({ ok: true, verdicts: { t1_a: 'removed' } })
            fill([])
            expect(await check(['t1_b'])).toMatchObject({ ok: true, verdicts: { t1_b: 'removed' } })
            expect(reads()).toEqual([
                ['login', 't1_a'],
                ['signed out', 't1_b'],
            ])
            expect(requests.some(r => r.url.includes('rv_'))).toBe(false)
        })

        it('reads signed out where the login check last found nobody signed in with the browser’s cookie', async () => {
            await keepComments([record('t1_a')])
            pages = { t1_a: commentPage('t1_a', { kind: 'removed' }) }
            signIn()
            await browserMock.storage.local.set({ [LOGIN_SEEN_KEY]: { signedIn: false, t: Date.now() } })
            expect(await check(['t1_a'])).toMatchObject({ ok: true, verdicts: { t1_a: 'removed' } })
            expect(reads()).toEqual([['signed out', 't1_a']])
        })

        it.each([
            ['its login cookie expired', () => connect({ cookies: [viewerCookie(1)] })],
            [
                'Reddit last said it’s signed out',
                async () => {
                    await connect()
                    await browserMock.storage.local.set({ [VIEWER_IDENTITY_KEY]: { token: TOKEN, result: 'signed_out', t: Date.now() } })
                },
            ],
            [
                'its own lookups rest it',
                async () => {
                    await connect()
                    await browserMock.storage.local.set({ viewer_rest: { token: TOKEN, t: Date.now() } })
                },
            ],
            [
                'Reddit refuses its JSON and its own lookups rest it',
                async () => {
                    await connect()
                    await refuseItsJson()
                    await browserMock.storage.local.set({ viewer_rest: { token: TOKEN, t: Date.now() } })
                },
            ],
        ])('passes over a second account when %s, to the person’s login', async (_, setUp) => {
            await keepComments([record('t1_a')])
            pages = { t1_a: commentPage('t1_a', { kind: 'removed' }) }
            await setUp()
            signIn()
            expect(await check(['t1_a'])).toMatchObject({ ok: true, verdicts: { t1_a: 'removed' } })
            expect(reads()).toEqual([['login', 't1_a']])
        })

        // While Reddit refuses its JSON, its profile pages stand in for it in
        // monitoring's lookups (viewer-lookup.ts, step 8), and a check reads
        // pages, so it reads as the second account while those work, keeping
        // its reads off the person's own login (decision 3, the owner, 12-19).
        // Watching reads JSON, and passes it over (archive_watch_round.test.js).
        const refuseItsJson = () =>
            browserMock.storage.local.set({
                capability_rest: { viewer_json: { refusals: 1, until: Date.now() + 15 * 60 * 1000, since: Date.now() } },
            })
        describe('while Reddit refuses its JSON', () => {
            it('reads as the second account once its pages said who it is within the half hour, asking Reddit nothing first', async () => {
                await keepComments([record('t1_a'), record('t1_b')])
                pages = { t1_a: commentPage('t1_a', { kind: 'removed' }), t1_b: commentPage('t1_b') }
                await connect()
                await refuseItsJson()
                signIn()
                expect(await check(['t1_a', 't1_b'])).toMatchObject({
                    ok: true,
                    verdicts: { t1_a: 'removed', t1_b: 'live' },
                })
                // A page read each, as with its JSON working: none more, and no me.json
                expect(reads()).toEqual([
                    ['viewer', 't1_a'],
                    ['viewer', 't1_b'],
                ])
                expect(requests.some(r => /\/api\/me\.json/.test(r.url))).toBe(false)
                expect(requests.every(r => r.credentials === 'omit')).toBe(true)
            })

            it.each([
                ['no page has said who it is', null, 0],
                ['its pages last said who it is over half an hour ago', 'ok', 30 * 60 * 1000 + 1],
                ['its pages last gave no clear answer who reads them', 'unknown', 0],
            ])('passes it over to the person’s login when %s, asking Reddit nothing', async (_, identity, ago) => {
                await keepComments([record('t1_a')])
                pages = { t1_a: commentPage('t1_a', { kind: 'removed' }) }
                await connect({}, null)
                if (identity) {
                    await browserMock.storage.local.set({
                        [VIEWER_IDENTITY_KEY]: { token: TOKEN, result: identity, t: Date.now() - ago },
                    })
                }
                await refuseItsJson()
                signIn()
                expect(await check(['t1_a'])).toMatchObject({ ok: true, verdicts: { t1_a: 'removed' } })
                expect(reads()).toEqual([['login', 't1_a']])
            })

            it('passes it over for a fresh answer about another account it once was', async () => {
                await keepComments([record('t1_a')])
                pages = { t1_a: commentPage('t1_a', { kind: 'removed' }) }
                await connect({}, null)
                await browserMock.storage.local.set({
                    [VIEWER_IDENTITY_KEY]: { token: 'ef'.repeat(16), result: 'ok', t: Date.now() },
                })
                await refuseItsJson()
                signIn()
                expect(await check(['t1_a'])).toMatchObject({ ok: true, verdicts: { t1_a: 'removed' } })
                expect(reads()).toEqual([['login', 't1_a']])
            })
        })

        // Held low 55: as monitoring's lookup does, at most every half hour
        describe('asking Reddit first who the second account is', () => {
            const ME = /\/api\/me\.json/
            const said = () => requests.map(r => [as(r), ME.test(r.url) ? 'me.json' : idOf(r.url)])
            const meSays = me =>
                answering({
                    viewer: url =>
                        ME.test(url)
                            ? me()
                            : res(200, commentPage(idOf(url), { kind: 'removed' }), 'text/html; charset=utf-8'),
                })

            it('reads as it once me.json names it, and asks no more within the half hour', async () => {
                await keepComments([record('t1_a'), record('t1_b')])
                await connect({}, null)
                signIn()
                meSays(() => json(200, { data: { name: 'Second' } }))
                expect(await check(['t1_a'])).toMatchObject({ ok: true, verdicts: { t1_a: 'removed' } })
                expect(await check(['t1_b'])).toMatchObject({ ok: true, verdicts: { t1_b: 'removed' } })
                expect(said()).toEqual([
                    ['viewer', 'me.json'],
                    ['viewer', 't1_a'],
                    ['viewer', 't1_b'],
                ])
                expect(await local(VIEWER_IDENTITY_KEY)).toEqual({ token: TOKEN, result: 'ok', t: expect.any(Number) })
            })

            it.each([
                ['names no one', () => json(200, { data: {} })],
                ['names someone else', () => json(200, { data: { name: 'someone_else' } })],
            ])('passes it over to the person’s login when me.json %s', async (_, me) => {
                await keepComments([record('t1_a')])
                await connect({}, null)
                signIn()
                meSays(me)
                expect(await check(['t1_a'])).toMatchObject({ ok: true, verdicts: { t1_a: 'removed' } })
                expect(said()).toEqual([
                    ['viewer', 'me.json'],
                    ['login', 't1_a'],
                ])
                expect(await local(VIEWER_IDENTITY_KEY)).toMatchObject({ token: TOKEN, result: 'signed_out' })
            })

            it('stops the check on a 429 there, which rests every read of Reddit’s', async () => {
                await keepComments([record('t1_a')])
                await connect({}, null)
                signIn()
                meSays(() => res(429, 'too many'))
                expect(await check(['t1_a'])).toMatchObject({
                    ok: true,
                    verdicts: {},
                    later: ['t1_a'],
                    stopped: 'resting',
                })
                expect(said()).toEqual([['viewer', 'me.json']])
                await vi.waitFor(async () => expect(await local('rate_limit_until')).toBeGreaterThan(Date.now()))
            })
        })

        it('rests the second account’s checks half an hour after Reddit’s block page in both cache modes, and the person’s login takes over', async () => {
            await keepComments([record('t1_a'), record('t1_b')])
            await connect()
            signIn()
            answering({ viewer: blockPage })
            expect(await check(['t1_a', 't1_b'])).toMatchObject({ ok: true, verdicts: {}, later: ['t1_a', 't1_b'], stopped: 'failed' })
            expect(requests.map(r => [as(r), r.cache])).toEqual([
                ['viewer', 'default'],
                ['viewer', 'no-cache'],
            ])
            expect(await local(CHECK_REST_VIEWER_KEY)).toEqual({ token: TOKEN, t: expect.any(Number) })
            // Its own lookups' rest, and monitoring's, are untouched
            expect(await local('viewer_rest')).toBeUndefined()
            requests = []
            expect(await check(['t1_a'])).toMatchObject({ ok: true, verdicts: { t1_a: 'removed' } })
            expect(reads()).toEqual([['login', 't1_a']])
            // Half an hour on, the second account reads again
            const realNow = Date.now
            try {
                Date.now = () => realNow() + HALF_HOUR + 1000
                // Found signed in again by then, as the half hour's me.json
                // would be asked again first
                await connect()
                requests = []
                answering({})
                expect(await check(['t1_b'])).toMatchObject({ ok: true, verdicts: { t1_b: 'removed' } })
                expect(reads()).toEqual([['viewer', 't1_b']])
            } finally {
                Date.now = realNow
            }
        })

        it('waits, never reading signed out, while every signed-in account rests and the browser has a login', async () => {
            await keepComments([record('t1_a')])
            signIn()
            answering({ login: blockPage })
            expect(await check(['t1_a'])).toMatchObject({ ok: true, verdicts: {}, later: ['t1_a'], stopped: 'failed' })
            expect(await local(CHECK_REST_LOGIN_KEY)).toEqual({ t: expect.any(Number) })
            expect(reads()).toEqual([
                ['login', 't1_a'],
                ['login', 't1_a'],
            ])
            requests = []
            expect(await check(['t1_a'])).toMatchObject({ ok: true, verdicts: {}, later: ['t1_a'], stopped: 'resting' })
            await connect({ cookies: [viewerCookie(1)] })
            expect(await check(['t1_a'])).toMatchObject({ ok: true, stopped: 'resting' })
            expect(requests).toEqual([])
        })

        it('takes a rest dated ahead by a clock since put right for none', async () => {
            await keepComments([record('t1_a')])
            pages = { t1_a: commentPage('t1_a', { kind: 'removed' }) }
            await connect()
            await browserMock.storage.local.set({ [CHECK_REST_VIEWER_KEY]: { token: TOKEN, t: Date.now() + HALF_HOUR } })
            expect(await check(['t1_a'])).toMatchObject({ ok: true, verdicts: { t1_a: 'removed' } })
            expect(reads()).toEqual([['viewer', 't1_a']])
            expect(await local(CHECK_REST_VIEWER_KEY)).toBeUndefined()
        })

        it('reads a challenge’s solved address as the same account, its marker kept', async () => {
            await keepComments([record('t1_a')])
            const challenge =
                '<html><body><script>const solution = await(async e=>e+e)("ab");</script>' +
                '<form hidden method="GET"><input type="hidden" name="js_challenge" value="1"/>' +
                '<input type="hidden" name="jsc_token" value="tok1"/><input type="hidden" name="jsc_orig_r" value=""/></form></body></html>'
            await connect()
            signIn()
            answering({
                viewer: url =>
                    String(url).includes('js_challenge=1')
                        ? res(200, commentPage('t1_a', { kind: 'removed' }), 'text/html; charset=utf-8')
                        : res(200, challenge, 'text/html; charset=utf-8'),
            })
            expect(await check(['t1_a'])).toMatchObject({ ok: true, verdicts: { t1_a: 'removed' } })
            expect(reads()).toEqual([
                ['viewer', 't1_a'],
                ['viewer', 't1_a'],
            ])
            expect(requests[1].url).toMatch(/solution=abab&js_challenge=1&jsc_token=tok1&jsc_orig_r=&rv_viewer=/)
        })

        // A post's link ends with the title Reddit shows, so its removal moves
        // it, and only a browser is sent on from the one it was kept with
        describe('of a post removed since, by the link it was kept with', () => {
            const [MODERATORS, REDDITS] = ['[ Removed by moderator ]', '[ Removed by Reddit ]']
            const link = title => `/r/pics/comments/${POST.slice(3)}/${title}/`
            // now: the post's page, at the link its title gives it (inLink)
            const checked = async (now, inLink, { watched = false } = {}) => {
                await keepPosts(
                    [{ id: POST, subreddit: 'pics', author: 'op', created: Date.now() - DAY, title: 'A title', html: '', seen: Date.now() - 1000 }],
                    'thread',
                )
                if (watched) await markWatched('op')
                await showPost(POST, false, Date.now())
                globalThis.fetch = vi.fn(async (url, init) => {
                    requests.push({ url: String(url), credentials: init?.credentials })
                    const { pathname, search } = new URL(url)
                    const html = pathname === link(inLink) ? postElement(POST, now) : sentOn(link(inLink) + search)
                    return res(200, html, 'text/html; charset=utf-8')
                })
                return background.send({ action: 'archive-removals-check', id: POST }, fromRemovals)
            }
            const asked = () => requests.map(r => [as(r), new URL(r.url).pathname])
            const kept = async () => (await keptRemovals('', 0, 50)).copies

            it.each([
                ['the second account', 'viewer', async () => (await connect(), signIn())],
                ['the person’s login', 'login', signIn],
                ['no account', 'signed out', () => {}],
            ])('takes the title in its new link for the answer, as %s, in one request', async (_, account, setUp) => {
                await setUp()
                const answer = await checked({ author: 'op', postTitle: MODERATORS }, 'removed_by_moderator')
                expect(answer).toMatchObject({ ok: true, verdicts: { [POST]: 'removed' } })
                expect(asked()).toEqual([[account, link('a_title')]])
                expect(await kept()).toEqual([
                    expect.objectContaining({ id: POST, title: 'A title', removedAt: expect.any(Number) }),
                ])
            })

            // Only its page would say that its author deleted it too, which
            // is never asked for (the owner, 12-29)
            it.each([
                ['removed by Reddit itself', { author: 'op', postTitle: REDDITS }, false],
                ['removed by Reddit itself, its author gone', { author: '[deleted]', postTitle: REDDITS }, false],
                ['of a person watched', { author: 'op', postTitle: MODERATORS }, true],
                ['of a person watched, who deleted it since', { author: '[deleted]', postTitle: MODERATORS }, true],
                ['of a person watched, removed by Reddit itself', { author: 'op', postTitle: REDDITS }, true],
            ])('takes it for one %s too, in one request, and keeps the copy', async (_, now, watched) => {
                const [inLink, verdict] = now.postTitle === REDDITS ? ['removed_by_reddit', 'reddit'] : ['removed_by_moderator', 'removed']
                await connect()
                expect(await checked(now, inLink, { watched })).toMatchObject({ ok: true, verdicts: { [POST]: verdict } })
                expect(asked()).toEqual([['viewer', link('a_title')]])
                const [copy] = await kept()
                expect(copy).toMatchObject({ id: POST, removedAt: expect.any(Number) })
                expect(copy.byReddit).toBe(verdict === 'reddit' || undefined)
            })

            // As where Reddit makes a link of the title in a way titleInLink doesn't
            it('goes on to a link that says nothing of a removal, as the same account', async () => {
                await connect()
                const answer = await checked({ author: 'op', postTitle: 'A title' }, 'a_title_of_its_own')
                expect(answer).toMatchObject({ ok: true, verdicts: { [POST]: 'live' } })
                expect(asked()).toEqual([
                    ['viewer', link('a_title')],
                    ['viewer', link('a_title_of_its_own')],
                ])
                // With its marker once, as on the first
                expect(new URL(requests[1].url).search).toBe(new URL(requests[0].url).search)
            })
        })

        it('reads a private community’s own 403 to the second account as its gate: no retry, no rest, and the person’s login reads it, never more pages than comments', async () => {
            await keepComments([record('t1_a'), record('t1_b'), record('t1_c')])
            await connect()
            signIn()
            answering({ viewer: privatePage })
            expect(await check(['t1_a', 't1_b', 't1_c'])).toMatchObject({
                ok: true,
                verdicts: { t1_a: 'removed', t1_b: 'removed' },
                later: ['t1_c'],
            })
            // The gated comment again in the last comment's turn, which waits
            expect(reads()).toEqual([
                ['viewer', 't1_a'],
                ['login', 't1_b'],
                ['login', 't1_a'],
            ])
            expect(await local(CHECK_REST_VIEWER_KEY)).toBeUndefined()
            expect(await local(CHECK_REST_LOGIN_KEY)).toBeUndefined()
            expect(await local(CHECK_GATED_KEY)).toEqual({ pics: expect.any(Number) })
            expect((await keptOfPost(POST)).find(ref => ref.id === 't1_c')).toEqual({ id: 't1_c', parent: POST })
            // The next check there starts with the person's login, for a day
            requests = []
            expect(await check(['t1_c'])).toMatchObject({ ok: true, verdicts: { t1_c: 'removed' } })
            expect(reads()).toEqual([['login', 't1_c']])
        })

        it('gives a click’s one comment back unread when the second account meets the gate, and the next click reads it with the person’s login', async () => {
            await keepComments([record('t1_a')])
            await connect()
            signIn()
            answering({ viewer: privatePage })
            expect(await asked(['t1_a'])).toMatchObject({ ok: true, verdicts: {}, later: ['t1_a'] })
            expect(await local(CHECK_GATED_KEY)).toEqual({ pics: expect.any(Number) })
            expect(await keptOfPost(POST)).toEqual([{ id: 't1_a', parent: POST }])
            expect(await asked(['t1_a'])).toMatchObject({ ok: true, verdicts: { t1_a: 'removed' } })
            expect(reads()).toEqual([
                ['viewer', 't1_a'],
                ['login', 't1_a'],
            ])
        })

        it('waits in a noted community while the person’s login rests, and reads it as the second account a day after the note', async () => {
            await keepComments([record('t1_a')])
            pages = { t1_a: commentPage('t1_a', { kind: 'removed' }) }
            await connect()
            signIn()
            await browserMock.storage.local.set({
                [CHECK_GATED_KEY]: { pics: Date.now() },
                [CHECK_REST_LOGIN_KEY]: { t: Date.now() },
            })
            expect(await check(['t1_a'])).toMatchObject({ ok: true, verdicts: {}, stopped: 'resting' })
            expect(requests).toEqual([])
            await browserMock.storage.local.set({ [CHECK_GATED_KEY]: { pics: Date.now() - DAY - 1000 } })
            expect(await check(['t1_a'])).toMatchObject({ ok: true, verdicts: { t1_a: 'removed' } })
            expect(reads()).toEqual([['viewer', 't1_a']])
        })

        it('ends the check as a gate does when the person’s login meets it, or the second account with no login in the browser, and rests no account', async () => {
            await keepComments([record('t1_a'), record('t1_b')])
            signIn()
            answering({ login: privatePage })
            expect(await check(['t1_a', 't1_b'])).toMatchObject({
                ok: true,
                verdicts: { t1_a: 'unknown', t1_b: 'unknown' },
                later: [],
                gated: true,
            })
            expect(reads()).toEqual([['login', 't1_a']])
            await keepComments([record('t1_c'), record('t1_d')])
            fill([])
            await connect()
            requests = []
            answering({ viewer: privatePage })
            expect(await check(['t1_c', 't1_d'])).toMatchObject({
                ok: true,
                verdicts: { t1_c: 'unknown', t1_d: 'unknown' },
                gated: true,
            })
            expect(reads()).toEqual([['viewer', 't1_c']])
            for (const key of [CHECK_REST_VIEWER_KEY, CHECK_REST_LOGIN_KEY, CHECK_GATED_KEY]) {
                expect(await local(key)).toBeUndefined()
            }
        })

        it('reads a comment whose page is gone as unknown, signed in too, and goes on', async () => {
            await keepComments([record('t1_a'), record('t1_b')])
            signIn()
            answering({ login: url => (idOf(url) === 't1_a' ? res(404, 'gone', 'text/html') : res(200, commentPage('t1_b'), 'text/html')) })
            expect(await check(['t1_a', 't1_b'])).toMatchObject({ ok: true, verdicts: { t1_a: 'unknown', t1_b: 'live' }, later: [] })
        })

        it('reads a signed-in read sent to the login page as the thread’s gate', async () => {
            await keepComments([record('t1_a')])
            signIn()
            const toLogin = () => ({
                ...res(200, '<html><body>Log in</body></html>', 'text/html'),
                redirected: true,
                url: `${WWW}/login/?dest=${encodeURIComponent(WWW + THREAD)}`,
            })
            answering({ login: toLogin })
            expect(await check(['t1_a'])).toMatchObject({ ok: true, verdicts: { t1_a: 'unknown' }, gated: true })
            expect(reads()).toEqual([['login', 't1_a']])
        })
    })

    // Reddit's own removals (SUBREDDIT-REMOVALS-PLAN-2026-12.md): a thread's
    // page names the comments it shows Reddit's mark on, each with the edit it
    // shows, and a check reads the mark on a comment's own page. The background
    // weighs that edit against when the copy's words were last read live
    // before it marks anything: Reddit's replacement isn't an edit, an
    // author's is.
    describe('Reddit’s own removals', () => {
        const HOUR = 60 * 60 * 1000
        const show = (ids, extra = {}) => background.send({ action: 'archive-show', post: POST, ids, ...extra }, fromThread)
        const asked = ids => background.send({ action: 'archive-check', post: POST, ids, asked: true }, fromThread)
        const byId = copies => Object.fromEntries(copies.map(copy => [copy.id, copy]))
        // What Reddit tabs are told while it runs
        const toldTabs = async run => {
            const told = []
            const [query, sendMessage] = [browserMock.tabs.query, browserMock.tabs.sendMessage]
            browserMock.tabs.query = async () => [{ id: 7, url: WWW + THREAD }]
            browserMock.tabs.sendMessage = async (...args) => told.push(args)
            try {
                await run()
            } finally {
                Object.assign(browserMock.tabs, { query, sendMessage })
            }
            return told
        }

        it('marks a copy removed by Reddit where its thread shows Reddit’s mark, unedited since the copy was read, and a tombstone’s as before', async () => {
            await keepComments([record('t1_red'), record('t1_early', { seen: Date.now() - HOUR }), record('t1_tomb')])
            const answer = await show(['t1_red', 't1_early', 't1_tomb'], {
                reddit: { t1_red: NOT_EDITED, t1_early: Date.now() - 2 * HOUR },
            })
            const copies = byId(answer.copies)
            expect(copies.t1_red).toMatchObject({ html: '<p>Words</p>', removedAt: expect.any(Number), byReddit: true })
            expect(copies.t1_early).toMatchObject({ removedAt: expect.any(Number), byReddit: true })
            expect(copies.t1_tomb).toMatchObject({ removedAt: expect.any(Number) })
            expect(copies.t1_tomb.byReddit).toBeUndefined()
            expect(await keptOfPost(POST)).toEqual([
                { id: 't1_early', parent: POST, removedAt: expect.any(Number), byReddit: true },
                { id: 't1_red', parent: POST, removedAt: expect.any(Number), byReddit: true },
                { id: 't1_tomb', parent: POST, removedAt: expect.any(Number) },
            ])
            expect(requests).toEqual([])
        })

        it('drops the copy of a comment bearing Reddit’s mark that was edited after it was read, or at a time its page doesn’t give, as its author’s erasure, before marking anything', async () => {
            await keepComments([
                record('t1_late', { seen: Date.now() - HOUR }),
                record('t1_untimed'),
                record('t1_reply', { parent: 't1_late' }),
            ])
            let answer
            const told = await toldTabs(async () => {
                answer = await show(['t1_late', 't1_untimed'], {
                    reddit: { t1_late: Date.now() - HOUR / 2, t1_untimed: EDITED_UNTIMED },
                })
            })
            expect(answer).toEqual({ ok: true, copies: [], later: [] })
            expect(told).toEqual([[7, { action: 'archive-dropped', ids: ['t1_late', 't1_untimed'] }]])
            // A bare record holds up the reply's copy under it, as for a deletion
            expect(await keptOfPost(POST)).toEqual([
                { id: 't1_late', parent: POST, deleted: true },
                { id: 't1_reply', parent: 't1_late' },
            ])
        })

        it('keeps a known removal as it was where Reddit’s mark shows past the edit rule, and its byReddit with it', async () => {
            await keepComments([record('t1_mod'), record('t1_red')])
            await show(['t1_mod'])
            await show(['t1_red'], { reddit: { t1_red: NOT_EDITED } })
            let answer
            const told = await toldTabs(async () => {
                answer = await show(['t1_mod', 't1_red'], { reddit: { t1_mod: EDITED_UNTIMED, t1_red: EDITED_UNTIMED } })
            })
            const copies = byId(answer.copies)
            expect(copies.t1_mod.byReddit).toBeUndefined()
            expect(copies.t1_red.byReddit).toBe(true)
            expect(told).toEqual([])
            expect(await keptOfPost(POST)).toEqual([
                { id: 't1_mod', parent: POST, removedAt: expect.any(Number) },
                { id: 't1_red', parent: POST, removedAt: expect.any(Number), byReddit: true },
            ])
        })

        it('follows the latest removal seen: a moderator’s tombstone clears byReddit, and Reddit’s mark sets it again', async () => {
            await keepComments([record('t1_a')])
            await show(['t1_a'], { reddit: { t1_a: NOT_EDITED } })
            expect((await show(['t1_a'])).copies[0].byReddit).toBeUndefined()
            expect(await keptOfPost(POST)).toEqual([{ id: 't1_a', parent: POST, removedAt: expect.any(Number) }])
            expect((await show(['t1_a'], { reddit: { t1_a: NOT_EDITED } })).copies[0].byReddit).toBe(true)
        })

        it('marks a copy shown before it was known removed, and a comment a check found live, at once (K1)', async () => {
            await keepComments([record('t1_gone'), record('t1_live')])
            await show(['t1_gone'], { unsettled: true })
            pages = { t1_live: commentPage('t1_live') }
            await check(['t1_live'])
            await show(['t1_gone', 't1_live'], { reddit: { t1_gone: NOT_EDITED, t1_live: NOT_EDITED } })
            expect(await keptOfPost(POST)).toEqual([
                { id: 't1_gone', parent: POST, removedAt: expect.any(Number), byReddit: true },
                { id: 't1_live', parent: POST, removedAt: expect.any(Number), byReddit: true },
            ])
        })

        it.each([
            ['in a copy’s ask before a check', { unsettled: true, reddit: { t1_a: NOT_EDITED } }],
            ['for an id it doesn’t ask about', { reddit: { t1_b: NOT_EDITED } }],
            ['as a list', { reddit: ['t1_a'] }],
            ['as words', { reddit: 't1_a' }],
            ['with an edit as words', { reddit: { t1_a: '0' } }],
            ['with an edit before any time', { reddit: { t1_a: -2 } }],
            ['with an edit not a whole number', { reddit: { t1_a: 1.5 } }],
            ['with an edit of no number', { reddit: { t1_a: null } }],
            ['for an id of no comment', { reddit: { t3_a: NOT_EDITED } }],
        ])('refuses a show naming Reddit’s mark %s, and changes nothing', async (_, extra) => {
            await keepComments([record('t1_a')])
            expect(await show(['t1_a'], extra)).toEqual({ ok: false, error: 'forbidden' })
            expect(await keptOfPost(POST)).toEqual([{ id: 't1_a', parent: POST }])
        })

        it('refuses a drop naming Reddit’s mark', async () => {
            await keepComments([record('t1_a')])
            const drop = { action: 'archive-drop', post: POST, ids: ['t1_a'], reddit: { t1_a: NOT_EDITED } }
            expect(await background.send(drop, fromThread)).toEqual({ ok: false, error: 'forbidden' })
            expect(await keptOfPost(POST)).toEqual([{ id: 't1_a', parent: POST }])
        })

        it('refuses more of Reddit’s marks than a show may ask about', async () => {
            await keepComments([record('t1_a')])
            const reddit = Object.fromEntries(Array.from({ length: MAX_ASKED + 1 }, (_, i) => [`t1_m${i}`, NOT_EDITED]))
            const ids = Object.keys(reddit).slice(0, MAX_ASKED)
            expect(await show(ids, { reddit })).toEqual({ ok: false, error: 'forbidden' })
        })

        it('reads Reddit’s mark on a comment’s own page as Reddit’s removal, under the edit rule', async () => {
            await keepComments([
                record('t1_red'),
                record('t1_early', { seen: Date.now() - HOUR }),
                record('t1_late', { seen: Date.now() - HOUR }),
                record('t1_untimed'),
            ])
            pages = {
                t1_red: commentPage('t1_red', { kind: 'reddit' }),
                t1_early: commentPage('t1_early', { kind: 'reddit', edited: new Date(Date.now() - 2 * HOUR).toISOString() }),
                t1_late: commentPage('t1_late', { kind: 'reddit', edited: new Date(Date.now() - HOUR / 2).toISOString() }),
                t1_untimed: commentPage('t1_untimed', { kind: 'reddit', edited: true }),
            }
            let answer
            const told = await toldTabs(async () => {
                answer = await check(['t1_red', 't1_early', 't1_late', 't1_untimed'])
            })
            expect(answer).toMatchObject({
                ok: true,
                verdicts: { t1_red: 'reddit', t1_early: 'reddit', t1_late: 'deleted', t1_untimed: 'deleted' },
                later: [],
            })
            const copies = byId(answer.copies)
            expect(Object.keys(copies).sort()).toEqual(['t1_early', 't1_red'])
            expect(copies.t1_red).toMatchObject({ removedAt: expect.any(Number), byReddit: true })
            expect(told).toEqual([[7, { action: 'archive-dropped', ids: ['t1_late', 't1_untimed'] }]])
            expect(await keptOfPost(POST)).toEqual([
                { id: 't1_early', parent: POST, checkedAt: expect.any(Number), removedAt: expect.any(Number), byReddit: true },
                { id: 't1_red', parent: POST, checkedAt: expect.any(Number), removedAt: expect.any(Number), byReddit: true },
            ])
        })

        it('keeps a known removal whose own page shows Reddit’s mark past the edit rule, or its author’s deletion, as the removal it was', async () => {
            await keepComments([record('t1_mod'), record('t1_red')])
            await show(['t1_mod'])
            await show(['t1_red'], { reddit: { t1_red: NOT_EDITED } })
            pages = {
                t1_mod: commentPage('t1_mod', { kind: 'reddit', edited: true }),
                t1_red: commentPage('t1_red', { kind: 'deleted' }),
            }
            expect(await asked(['t1_mod', 't1_red'])).toMatchObject({
                ok: true,
                verdicts: { t1_mod: 'removed', t1_red: 'reddit' },
            })
            expect(await keptOfPost(POST)).toEqual([
                { id: 't1_mod', parent: POST, checkedAt: expect.any(Number), removedAt: expect.any(Number) },
                { id: 't1_red', parent: POST, checkedAt: expect.any(Number), removedAt: expect.any(Number), byReddit: true },
            ])
        })

        it('clears byReddit when a check reads a moderator’s removal, and with the removal when it reads the comment live', async () => {
            await keepComments([record('t1_mod'), record('t1_live')])
            await show(['t1_mod', 't1_live'], { reddit: { t1_mod: NOT_EDITED, t1_live: NOT_EDITED } })
            pages = { t1_mod: commentPage('t1_mod', { kind: 'removed' }), t1_live: commentPage('t1_live') }
            const answer = await asked(['t1_mod', 't1_live'])
            expect(answer).toMatchObject({ ok: true, verdicts: { t1_mod: 'removed', t1_live: 'live' } })
            expect(answer.copies.map(copy => [copy.id, copy.byReddit])).toEqual([['t1_mod', undefined]])
            expect(await keptOfPost(POST)).toEqual([
                { id: 't1_live', parent: POST, liveAt: expect.any(Number) },
                { id: 't1_mod', parent: POST, checkedAt: expect.any(Number), removedAt: expect.any(Number) },
            ])
            // Found removed again by its tombstone: no byReddit left over
            await show(['t1_live'])
            expect(await keptOfPost(POST)).toContainEqual({ id: 't1_live', parent: POST, removedAt: expect.any(Number) })
        })
    })
})
