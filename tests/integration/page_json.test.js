// Reddit's web pages read into the shape of its JSON (page-json.ts), for what
// reveddit.com asks the bridge while Reddit refuses the JSON: a thread, a
// profile's list, an account and a community, in new reddit's markup and in old
// reddit's. Every page is made up, in the shape of the saves of 2026-11 and 12
// (tests/reddit-markup.js).

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect } from 'vitest'
import {
    closedCommunityReason,
    readAccount,
    readCommunityPage,
    readListPage,
    readThreadPage,
    threadJson,
} from '../../src/src/parse_html/page-json'
import { closedCommunityPage } from '../mocks/backup-checks.js'
import { ANN, READER, THREAD_POST, threadPage } from '../mocks/reddit-site.js'
import {
    comment,
    commentTree,
    communityPage,
    moreAtEnd,
    moreReplies,
    newThreadPage,
    oldComment,
    oldDeeper,
    oldMoreReplies,
    oldPost,
    oldProfileOf,
    oldThread,
    postElement,
    profileBatch,
    profileComment,
    profilePage,
    profilePost,
    PUBLIC,
} from '../reddit-markup.js'

const POST = 't3_abc123'
const MADE = Date.UTC(2026, 10, 27, 7, 52, 53) / 1000
// The post, the comments and what's left out, of a thread as the site gets it
const parts = json => {
    const [posts, comments] = json.map(({ data }) => data.children)
    return {
        post: posts[0].data,
        comments: comments.filter(({ kind }) => kind === 't1').map(({ data }) => data),
        more: comments.filter(({ kind }) => kind === 'more').map(({ data }) => data),
    }
}
const read = (html, linked, above) => {
    const page = readThreadPage(html, POST)
    const json = page && threadJson(page, linked, above)
    return json && parts(json)
}
const threadOf = (comments, { post = {}, ...options } = {}) =>
    newThreadPage(postElement(POST, { ...THREAD_POST, ...post }) + commentTree(comments, options))
const oldThreadOf = (comments, postThing = oldPost(POST, { title: 'A title' })) =>
    `<html><head><script>r.setup({"logged": "alice"})</script></head><body>${oldThread(comments, { postThing })}</body></html>`
const names = list => list.map(({ name }) => name)

describe('a thread’s page on new reddit', () => {
    it('gives its post and its comments in one list, as the site asks the JSON for them', () => {
        const { post, comments, more } = read(threadPage())
        expect(post).toMatchObject({
            name: POST,
            id: 'abc123',
            author: 'op',
            title: 'A title',
            selftext: 'The **post**',
            is_self: true,
            score: 44,
            num_comments: 90,
            subreddit: 'pics',
            subreddit_name_prefixed: 'r/pics',
            permalink: '/r/pics/comments/abc123/a_title/',
            is_robot_indexable: true,
            removed_by_category: null,
            created_utc: Date.UTC(2026, 11, 1) / 1000,
        })
        expect(comments[0]).toMatchObject({
            name: 't1_c1',
            id: 'c1',
            author: 'bob',
            body: 'one < two',
            score: 7,
            parent_id: POST,
            link_id: POST,
            subreddit: 'pics',
            permalink: '/r/pics/comments/abc123/a_title/c1/',
            created_utc: MADE,
            edited: false,
            is_submitter: false,
            stickied: false,
            locked: false,
            distinguished: null,
        })
        expect(comments.map(({ name, parent_id }) => [name, parent_id])).toEqual([
            ['t1_c1', POST],
            ['t1_c2', 't1_c1'],
            ['t1_c3', POST],
            ['t1_c4', POST],
        ])
        // Of the 90 it counts, 4 are here
        expect(more).toEqual([{ count: 86, parent_id: POST, children: [] }])
    })

    it('tells a moderator’s removal, its author’s deletion, Reddit’s removal and a deleted account apart', () => {
        const { comments } = read(
            threadOf([
                comment('t1_r1', { kind: 'removed' }),
                comment('t1_d1', { kind: 'deleted' }),
                comment('t1_t1', { kind: 'reddit', author: 'bob' }),
                comment('t1_g1', { author: '[deleted]', attributes: 'is-author-deleted', text: 'still here' }),
                comment('t1_e1', { author: 'bob', text: '[removed]' }),
            ]),
        )
        expect(comments.map(({ author, body, removal_reason }) => [author, body, removal_reason])).toEqual([
            ['[deleted]', '[removed]', null],
            ['[deleted]', '[deleted]', null],
            ['bob', '[ Removed by Reddit ]', 'legal'],
            ['[deleted]', 'still here', null],
            ['bob', '[removed]', null],
        ])
    })

    it('gives what a comment’s own marks say', () => {
        const [one, two, three] = read(
            threadOf([
                comment('t1_s1', { stickied: true, attributes: 'is-op', edited: '2026-11-27T08:00:00.000Z' }),
                comment('t1_s2', { score: 5, scoreHidden: true, edited: true }),
                comment('t1_s3', { collapsed: true }),
            ]),
        ).comments
        expect(one).toMatchObject({
            stickied: true,
            distinguished: 'moderator',
            is_submitter: true,
            edited: Date.UTC(2026, 10, 27, 8) / 1000,
        })
        expect(two).toMatchObject({ score_hidden: true, edited: true })
        expect(three).toMatchObject({ collapsed: true, score_hidden: true })
        expect(one).not.toHaveProperty('author_fullname')
    })

    // "İ" is one letter longer in lower case, where a moderator's tools are looked for
    it.each(['Istanbul', 'İstanbul'])('marks what a moderator’s view shows as removed, under the title %s', title => {
        const attributes = 'post-type="text" moderation-verdict="MOD_REMOVED"'
        const tools = '<shreddit-post-mod-actions-menu mod-mode></shreddit-post-mod-actions-menu>'
        const page = newThreadPage(
            postElement(POST, { ...THREAD_POST, title, postTitle: title, attributes }) +
                tools +
                commentTree([comment('t1_c1', { author: 'ann', verdict: 'MOD_REMOVED' }), comment('t1_c2')]),
        )
        const { post, comments } = read(page)
        expect([post, ...comments].map(({ removed }) => removed)).toEqual([true, true, undefined])
        expect(post.is_robot_indexable).toBe(false)
    })

    it('says which replies the page left out, and how many', () => {
        const { more } = read(
            threadOf([comment('t1_c1', { replies: comment('t1_c2', { parent: 't1_c1', replies: moreReplies(12) }) })]),
        )
        expect(more).toEqual([{ count: 12, parent_id: 't1_c2', children: [] }])
    })

    // Reddit has sent thread pages with none of their comments (the save of 11-27 counts 25)
    it('says that every comment was left out where the page counts some and shows none', () => {
        expect(read(threadOf([], { total: 25 }))).toMatchObject({
            comments: [],
            more: [{ count: 25, parent_id: POST, children: [] }],
        })
        expect(read(threadOf([], { total: 0 })).more).toEqual([])
    })

    it('isn’t read from a page of another thread, or one without its comments’ place', () => {
        expect(readThreadPage(threadPage(), 't3_other1')).toBeUndefined()
        expect(readThreadPage(newThreadPage(postElement(POST, THREAD_POST)), POST)).toBeUndefined()
        expect(readThreadPage('<html><body>Something went wrong</body></html>', POST)).toBeUndefined()
    })

    describe('its post', () => {
        const postOf = options => read(threadOf([], { post: options })).post
        it('is removed where its banner says so, with its title and its author kept', () => {
            const post = postOf({
                banner: 'Sorry, this post was removed by the moderators of r/pics.',
                text: '<p>[removed]</p>',
            })
            expect(post).toMatchObject({ is_robot_indexable: false, title: 'A title', selftext: '[removed]' })
            expect(post.author).toBe('op')
        })
        it('is its author’s deletion where its title and its author are gone', () => {
            expect(
                postOf({ postTitle: '[deleted by user]', author: '[deleted]', text: '<p>[removed]</p>' }),
            ).toMatchObject({ author: '[deleted]', selftext: '[deleted]', removed_by_category: 'deleted' })
        })
        it('is Reddit’s own removal where its title says that', () => {
            expect(postOf({ postTitle: '[ Removed by Reddit ]' })).toMatchObject({
                is_robot_indexable: false,
                removed_by_category: 'content_takedown',
            })
        })
    })
})

describe('the page of one comment', () => {
    // The page shows the comments above it, and some of the thread around them
    const page = threadOf([
        comment('t1_a1', {
            replies: [
                comment('t1_a2', {
                    parent: 't1_a1',
                    replies:
                        comment('t1_a3', {
                            parent: 't1_a2',
                            replies: comment('t1_a4', { parent: 't1_a3', replies: moreReplies(3) }),
                        }) + moreReplies(5),
                }),
            ].join(''),
        }),
        comment('t1_z1'),
        moreAtEnd,
    ]).replace('<shreddit-comment-tree id="comment-tree"', '<shreddit-comment-tree id="comment-tree" thingId="t1_a3"')

    it('gives it, what’s under it, and as many above it as were asked for', () => {
        expect(names(read(page, 't1_a3', 0).comments)).toEqual(['t1_a3', 't1_a4'])
        expect(names(read(page, 't1_a3', 1).comments)).toEqual(['t1_a2', 't1_a3', 't1_a4'])
        expect(names(read(page, 't1_a3', 9).comments)).toEqual(['t1_a1', 't1_a2', 't1_a3', 't1_a4'])
    })
    it('leaves out what the page doesn’t say of the rest of the thread', () => {
        expect(read(page, 't1_a3', 9).more).toEqual([{ count: 3, parent_id: 't1_a4', children: [] }])
    })
    it('isn’t taken for another comment’s', () => {
        expect(read(page, 't1_z1', 0)).toBeUndefined()
    })
    it('has none where the thread no longer has that comment, as the JSON has it', () => {
        const gone = threadOf([comment('t1_z1')]).replace('id="comment-tree"', 'id="comment-tree" thingId="t1_a3"')
        expect(read(gone, 't1_a3', 0).comments).toEqual([])
    })
    it('says nothing where the page came without any comments', () => {
        expect(read(threadOf([], { total: 25 }), 't1_a3', 0)).toBeUndefined()
    })
})

describe('a thread’s page on old reddit', () => {
    const page = oldThreadOf([
        oldComment('t1_c1', {
            author: 'bob',
            authorId: 't2_bob1',
            html: '<p>one <em>two</em></p>',
            score: 7,
            replies:
                oldComment('t1_c2', { author: 'op', edited: '2026-11-27T08:00:00+00:00' }) +
                oldMoreReplies(['t1_m1', 't1_m2'], 6) +
                oldComment('t1_c5', { replies: oldDeeper('/r/pics/comments/abc123/a_title/c5/') }),
        }),
        oldComment('t1_c3', { kind: 'removed' }),
        oldComment('t1_c4', { kind: 'deleted' }),
        oldComment('t1_c6', { kind: 'reddit', author: 'bob' }),
    ])

    it('gives the same as new reddit’s', () => {
        const { post, comments, more } = read(page)
        expect(post).toMatchObject({ name: POST, author: 'op', title: 'A title', is_self: true, subreddit: 'pics' })
        expect(comments.map(({ name, parent_id, author, body }) => [name, parent_id, author, body])).toEqual([
            ['t1_c1', POST, 'bob', 'one *two*'],
            ['t1_c2', 't1_c1', 'op', 'Words'],
            ['t1_c5', 't1_c1', 'someone', 'Words'],
            ['t1_c3', POST, '[deleted]', '[removed]'],
            ['t1_c4', POST, '[deleted]', '[deleted]'],
            ['t1_c6', POST, 'bob', '[ Removed by Reddit ]'],
        ])
        expect(comments[0]).toMatchObject({ score: 7, created_utc: MADE, author_fullname: 't2_bob1', edited: false })
        expect(comments[1].edited).toBe(Date.UTC(2026, 10, 27, 8) / 1000)
        // Its button names what it fetches. A thread that goes on elsewhere says no number.
        expect(more).toEqual([
            { count: 6, parent_id: 't1_c1', children: ['m1', 'm2'] },
            { count: 0, parent_id: 't1_c5', children: [] },
        ])
    })
    it('gives one comment with what’s under it, wherever it stands on the page', () => {
        expect(names(read(page, 't1_c1', 3).comments)).toEqual(['t1_c1', 't1_c2', 't1_c5'])
        expect(names(read(page, 't1_c2', 1).comments)).toEqual(['t1_c1', 't1_c2'])
        expect(read(page, 't1_none', 0)).toBeUndefined()
    })
    it('tells a removed post by the words in its box', () => {
        const removed = oldPost(POST, { title: 'A title', boxText: '[removed]' })
        expect(read(oldThreadOf([], removed)).post).toMatchObject({ is_robot_indexable: false, selftext: '[removed]' })
    })
    // It shows an author their own removed post like any other (reddit.md)
    it('says that others can see its post only where the reader may crosspost it', () => {
        const live = read(oldThreadOf([], oldPost(POST, { title: 'A title', crosspostable: true }))).post
        expect(live).toMatchObject({ is_robot_indexable: true, is_crosspostable: true })
        const unsaid = read(oldThreadOf([], oldPost(POST, { title: 'A title' }))).post
        expect(unsaid).not.toHaveProperty('is_robot_indexable')
        expect(unsaid).not.toHaveProperty('is_crosspostable')
    })
})

describe('a profile’s list', () => {
    const cards = [
        profileComment('t1_c1', { author: ANN.name, text: 'a <a href="/r/pics/">r/pics</a>', score: 3 }),
        profileComment('t1_c2', { author: ANN.name, scoreHidden: true }),
    ]
    it('gives each comment as the JSON has it, without what its card doesn’t say', () => {
        const { items, next, old, empty, signedIn, reader } = readListPage(
            profilePage(ANN, cards, { after: encodeURIComponent(btoa('t1_c2')), reader: READER.id }),
        )
        expect({ old, empty, signedIn, reader }).toEqual({
            old: false,
            empty: false,
            signedIn: true,
            reader: READER.id,
        })
        expect(atob(next)).toBe('t1_c2')
        const [{ data: one }, { data: two }] = items
        expect(one).toMatchObject({
            name: 't1_c1',
            author: ANN.name,
            body: 'a r/pics',
            link_id: POST,
            link_title: 'A title',
            subreddit: 'pics',
            score: 3,
            created_utc: MADE,
            permalink: '/r/pics/comments/abc123/a_title/c1/',
            link_permalink: 'https://www.reddit.com/r/pics/comments/abc123/a_title/',
        })
        expect(two.score_hidden).toBe(true)
        for (const field of ['parent_id', 'num_comments', 'over_18', 'edited', 'subreddit_type']) {
            expect(one, field).not.toHaveProperty(field)
        }
    })
    // A list's cards carry no banner, even for a removed post. On every saved list a
    // post others can see may be crossposted by a signed-in reader, and says so.
    it('says of a post in a list that it was removed, or that it wasn’t, only where its card does', () => {
        const posts = readListPage(
            profilePage(ANN, [
                profilePost('t3_p1', { author: ANN.name, menu: 'is-crosspostable is-logged-in' }),
                profilePost('t3_p2', { author: ANN.name, menu: 'has-post-removal is-logged-in' }),
                profilePost('t3_p3', { author: ANN.name, menu: 'is-logged-in' }),
                profilePost('t3_p4', { author: ANN.name }),
            ]),
        ).items.map(({ data }) => data)
        expect(posts.map(post => post.is_robot_indexable)).toEqual([true, false, undefined, undefined])
        expect(posts.map(post => post.is_crosspostable)).toEqual([true, false, undefined, undefined])
        expect(posts[2]).not.toHaveProperty('is_robot_indexable')
    })
    it('says so of a post in old Reddit’s list too', () => {
        const [live, unsaid] = readListPage(
            oldProfileOf(ANN, [
                oldPost('t3_p1', { author: ANN.name, title: 'One', crosspostable: true }),
                oldPost('t3_p2', { author: ANN.name, title: 'Two' }),
            ]),
        ).items.map(({ data }) => data)
        expect(live).toMatchObject({ is_robot_indexable: true, is_crosspostable: true })
        expect(unsaid).not.toHaveProperty('is_robot_indexable')
    })
    it.each(['[ Removed by moderator ]', '[ Removed by Reddit ]', '[deleted by user]', '[removed]'])(
        'takes %s for its author’s own title where others can see the post',
        postTitle => {
            const options = { author: ANN.name, postTitle, text: '<p>Words</p>', attributes: 'post-type="text"' }
            const stateOf = menu => {
                const [post] = readListPage(profilePage(ANN, [profilePost('t3_p1', { ...options, menu })])).items
                return [post.data.author, post.data.title, post.data.selftext, post.data.is_robot_indexable]
            }
            expect(stateOf('is-crosspostable is-logged-in')).toEqual([ANN.name, postTitle, 'Words', true])
            expect(stateOf('is-logged-in')[3]).not.toBe(true)
        },
    )
    it('gives a crosspost the address of the post it shares, whose domain it has, and none of that post’s words', () => {
        const original = '/r/other/comments/xyz999/the_original/'
        const attributes = `post-type="crosspost" domain="self.other" content-href="${original}"`
        const [post] = readListPage(
            profilePage(ANN, [profilePost('t3_p1', { author: ANN.name, text: '<p>Its words</p>', attributes })]),
        ).items.map(({ data }) => data)
        expect(post).toMatchObject({ is_self: false, url: `https://www.reddit.com${original}`, selftext: '' })
        // While a text post with a picture in it has a type of its own, and is one
        const [media] = readListPage(
            profilePage(ANN, [
                profilePost('t3_p2', { author: ANN.name, attributes: 'post-type="multi_media" domain="self.pics"' }),
            ]),
        ).items.map(({ data }) => data)
        expect(media.is_self).toBe(true)
    })
    it('takes a post it may crosspost for removed all the same where its card marks a removal', () => {
        const [post] = readListPage(
            profilePage(ANN, [profilePost('t3_p1', { author: ANN.name, menu: 'has-post-removal is-crosspostable' })]),
        ).items.map(({ data }) => data)
        expect(post.is_robot_indexable).toBe(false)
    })
    it('marks what a moderator’s view shows as removed, for the public view to hide', () => {
        const tools = '<shreddit-mod-inline-actions mod-mode></shreddit-mod-inline-actions>'
        const card = (id, verdict) =>
            profileComment(id, { author: ANN.name, verdict }).replace(
                '</shreddit-comment-action-row>',
                `${tools}</shreddit-comment-action-row>`,
            )
        const { items } = readListPage(profilePage(ANN, [card('t1_c1', 'MOD_REMOVED'), card('t1_c2', '')]))
        expect(items.map(({ data }) => data.removed)).toEqual([true, undefined])
    })
    it('is empty where the tab says so, and has no such mark on another page', () => {
        expect(readListPage(profilePage(ANN))).toMatchObject({ items: [], empty: true, next: null })
        expect(readListPage('<html><body>Something went wrong</body></html>')).toMatchObject({
            items: [],
            empty: false,
        })
    })
    it('names the order and the time its next batch goes on in', () => {
        const page = profilePage(ANN, cards, { after: 'abc' })
        expect(readListPage(page).sort).toBe('new')
        const top = page.replace('/new/?after=', '/top/?sort=top&amp;t=ALL&amp;after=')
        expect(readListPage(top)).toMatchObject({ sort: 'top', t: 'all' })
    })
    it('goes by the page’s own tags, never by what a comment says', () => {
        const said = [
            'try logger.setup(app) first',
            'see /svc/shreddit/profiles/profile_comments-more-posts/top/?after=x',
            '&lt;script&gt;r.setup({&quot;logged&quot;: &quot;eve&quot;})',
        ].map((text, i) => profileComment(`t1_c${i}`, { author: ANN.name, text }))
        const batch = readListPage(profileBatch(said, { after: 'abc' }))
        expect(batch).toMatchObject({ old: false, sort: 'new', next: 'abc' })
        expect(batch.items).toHaveLength(3)
        expect(readListPage(profileBatch(said))).not.toHaveProperty('sort')
    })
    it('reads old reddit’s, with where its next page starts', () => {
        const things = [
            oldComment('t1_c1', { author: ANN.name, html: '<p>a <strong>b</strong></p>', title: 'A title', score: 2 }),
            oldPost('t3_p1', { author: ANN.name, title: 'A post' }),
        ]
        const page = readListPage(oldProfileOf(ANN, things, { reader: READER.name, after: 't3_p1' }))
        expect(page).toMatchObject({ old: true, next: 't3_p1', readerName: READER.name })
        expect(page.items.map(({ kind, data }) => [kind, data.name, data.body ?? data.title])).toEqual([
            ['t1', 't1_c1', 'a **b**'],
            ['t3', 't3_p1', 'A post'],
        ])
        expect(readListPage(oldProfileOf(ANN))).toMatchObject({ items: [], empty: true, next: null })
    })
})

describe('an account', () => {
    it('has its name as Reddit writes it, its karma and when it was made', () => {
        expect(readAccount(profilePage({ ...ANN, nsfw: true }))).toEqual({
            name: 'Ann_B',
            id: 'ann1',
            link_karma: 1204,
            comment_karma: 88,
            total_karma: 1292,
            created_utc: Date.UTC(2020, 1, 3) / 1000,
            subreddit: { over_18: true },
        })
        expect(readAccount(oldProfileOf({ ...ANN, made: '2020-02-03T04:05:06+00:00' }))).toEqual({
            name: 'Ann_B',
            id: 'ann1',
            link_karma: 1204,
            comment_karma: 88,
            total_karma: 1292,
            created_utc: Date.UTC(2020, 1, 3, 4, 5, 6) / 1000,
        })
    })
    it('isn’t read from another page', () => {
        expect(readAccount(threadPage())).toBeUndefined()
    })
})

describe('a community', () => {
    const page = communityPage('Pics', {
        nsfw: true,
        type: { icon: 'something', word: 'Restricted' },
        pinned: [{ id: 't3_p1', title: 'Rules &amp; more' }],
        cards: [
            postElement('t3_p1', { card: true, postTitle: 'Rules', subreddit: 'Pics' }),
            postElement('t3_h1', { card: true, postTitle: 'Hot', subreddit: 'Pics' }),
        ],
    })
    it('gives what it is, and its posts, those its moderators pinned first and once', () => {
        const { about, items } = readCommunityPage(page, 'pics')
        expect(about).toEqual({
            display_name: 'Pics',
            name: 't5_abc12',
            over18: true,
            quarantine: false,
            subreddit_type: 'restricted',
        })
        expect(items.map(({ data }) => [data.name, data.title, data.stickied, data.subreddit_type])).toEqual([
            ['t3_p1', 'Rules & more', true, 'restricted'],
            ['t3_h1', 'Hot', false, 'restricted'],
        ])
    })
    // Its header names it in the reader's language, beside a drawing that's the same in all
    it.each([
        [PUBLIC, 'public'],
        [{ icon: 'world-outline', word: 'Public' }, 'public'],
        [{ icon: 'browser', word: 'Öffentlich' }, 'public'],
        [{ icon: 'lock', word: 'Private' }, 'private'],
        [{ icon: 'lock', word: 'Privat' }, undefined],
        [undefined, undefined],
    ])('knows whether others can read it by its header: %o', (type, subreddit_type) => {
        const { about, items } = readCommunityPage(
            communityPage('Pics', { type, cards: [postElement('t3_h1', { card: true, subreddit: 'Pics' })] }),
            'pics',
        )
        expect([about.subreddit_type, items[0].data.subreddit_type]).toEqual([subreddit_type, subreddit_type])
    })
    it('isn’t read from another community’s page', () => {
        expect(readCommunityPage(page, 'cats')).toBeUndefined()
    })
    it('says why one that keeps its reader out does, where its notice says', () => {
        expect(closedCommunityReason(closedCommunityPage('pics'))).toBe('private')
        expect(closedCommunityReason(closedCommunityPage('pics', 'Join Premium to see r/pics'))).toBe('gold_only')
        expect(
            closedCommunityReason(closedCommunityPage('pics', 'Dieses Subreddit ist nichts für dich')),
        ).toBeUndefined()
        expect(
            closedCommunityReason(
                closedCommunityPage('pics').replace('<p>', '<button id="quarantine-action-button"></button><p>'),
            ),
        ).toBe('quarantined')
    })
})
