// The two tabs of the person's profile at their full length, 25 cards a page
// and a batch, for the whole checks of backup-checks.js, whose own fake has a
// short comments tab and no posts: as their own login reads them, signed out,
// and as a second account does, on its pages or its JSON, and, while theirs.json
// is set, their list as Reddit's JSON gives it. Import chrome-api.js first, as
// for any source import.

import { vi } from 'vitest'
import { __getLocalStorage } from './webextension-polyfill.js'
import { json, page, res } from './responses.js'
import { commentEl, commentsPage, emptyStatePage, FRONT_PAGE, loadMoreEl, thingIdEl } from './public-profile.js'
import {
    closedCommunityPage,
    commentOf,
    DAY,
    NO_TREE,
    setUp as setUpChecks,
    tabPage,
    USER,
    USER_ID,
} from './backup-checks.js'
import { CAPABILITY_REST_KEY } from '../../src/src/news'
import { OWN_LIST_REFUSALS_KEY, ownListKey } from '../../src/src/own-pages'
import { postElement, profileBatch, profileComment, profilePost } from '../reddit-markup.js'

// What the person has on Reddit now, newest first. A test deletes an item by
// taking it off its list, pins a post to the profile, above the others on the
// first page alone, by setting its pinned, has an item's JSON say something else
// by its fields, or only the second account's by its seenFields, has a post's
// card say it's NSFW by its nsfw, and whether it's removed by its marked, and
// has Reddit refuse the JSON by clearing json.
export const theirs = { comments: [], posts: [], json: false, viewerJson: false }

// A post of theirs, as commentOf makes a comment
export const postOf = (id, created, options) => commentOf(id, created, { post: id, ...options })

// 30 comments and 30 posts an hour apart, more than a tab's first page shows:
// the last of each has its card past it
export const LAST_COMMENT = 't1_a01'
export const LAST_POST = 't3_a02'
const HOUR = 3600 * 1000
export const thirtyEach = {
    comments: T0 =>
        Array.from({ length: 30 }, (_, i) => commentOf(i === 29 ? LAST_COMMENT : `t1_b${99 - i}`, T0 - (i + 1) * HOUR)),
    posts: T0 =>
        Array.from({ length: 30 }, (_, i) => postOf(i === 29 ? LAST_POST : `t3_b${99 - i}`, T0 - (i + 1.5) * HOUR)),
}
// Their list as the JSON's last answer left it: each item's name, time and
// link, and no words
export const listOf = ({ comments, posts }, T0) => ({
    [ownListKey(USER)]: {
        id: USER_ID,
        items: [...comments(T0), ...posts(T0)]
            .sort((a, b) => b.created - a.created)
            .map(({ id, created, post }) => ({
                name: id,
                created_utc: Math.floor(created / 1000),
                permalink: `/r/pics/comments/${post.slice(3)}/a_title/${id.startsWith('t1_') ? `${id.slice(3)}/` : ''}`,
            })),
    },
})

const VIEWER = { reader: 't2_bob1', name: 'bob' }
// Another account of theirs, whose profile is empty, as any but USER's is, and
// the change to one, or back, as a Reddit page they open tells of it
// (background.ts notePageLogin)
export const OTHER = 'carol'
export const signInAs = user => (__getLocalStorage().last_logged_in_user = user)
// How many cards a batch has, and a tab's first page unless a test says it's
// Reddit's own size (SMALL)
const PAGE = 25
export const SMALL = { comments: 8, posts: 3 }
let first = {}
const iso = ms => new Date(ms).toISOString().replace('Z', '000+0000')
const b64 = s => Buffer.from(s).toString('base64')
const now = value => (typeof value === 'function' ? value(Date.now()) : value)

const isPost = item => item.id.startsWith('t3_')
const cardOf = (item, reader) =>
    isPost(item)
        ? profilePost(item.id, {
              author: USER,
              subreddit: item.subreddit,
              created: iso(item.created),
              attributes: `author-id="${USER_ID}" user-id="${reader}"${item.pinned ? ' stickied' : ''}${item.nsfw ? ' nsfw' : ''}`,
              ...(item.marked && { menu: `author-id="${USER_ID}"${item.marked() ? ' has-post-removal' : ''}` }),
          })
        : profileComment(item.id, {
              author: USER,
              authorId: USER_ID,
              reader,
              created: iso(item.created),
              subreddit: item.subreddit,
              post: item.post,
          })

// What who sees of a tab, from the item after the one named on: a page of it,
// and the id the next one starts after
const SEES = {
    own: () => true,
    public: item => now(item.shown),
    viewer: item => now(item.seen ?? item.shown),
}
const part = (who, kind, after) => {
    const there = theirs[kind].filter(item => Date.now() >= item.posted && SEES[who](item))
    const all = [...there.filter(item => item.pinned), ...there.filter(item => !item.pinned)]
    const from = after ? all.findIndex(item => item.id === after) + 1 : 0
    const to = from + ((!after && first[kind]) || PAGE)
    const cards = all.slice(from, to)
    return { cards, after: all.length > to ? cards.at(-1).id : undefined }
}
const signedOut = ({ cards, after }) => cards.map(({ id }) => thingIdEl(id)).join('') + (after ? loadMoreEl(after) : '')

const tab = (who, kind) => {
    const { cards, after } = part(who, kind)
    if (who === 'public') return res(200, signedOut({ cards, after }) || emptyStatePage(kind))
    const reader = who === 'viewer' ? VIEWER : { reader: USER_ID, name: USER }
    return page(
        tabPage(
            cards.map(item => cardOf(item, reader.reader)),
            { ...reader, after, route: `profile_${kind}` },
        ),
    )
}
const batch = (who, url) => {
    const cursor = Buffer.from(new URL(url).searchParams.get('after'), 'base64').toString()
    const { cards, after } = part(who, cursor.startsWith('t3_') ? 'posts' : 'comments', cursor)
    if (who === 'public') return res(200, signedOut({ cards, after }))
    const reader = who === 'viewer' ? VIEWER.reader : USER_ID
    return page(
        profileBatch(
            cards.map(item => cardOf(item, reader)),
            { ...(after && { after: encodeURIComponent(b64(after)) }) },
        ),
    )
}
// An item's own page: a post's, 'removed' with a moderator's banner, or, to all
// but its author, 'closed' its community's notice, 'front' Reddit's front page
// and 'notree' a page that says nothing; and what Reddit leaves of what its
// author deleted, to everyone: a post's banner, or a comment's thread without
// it. backup-checks.js has a comment's that's there.
const INSTEAD = {
    closed: item => closedCommunityPage(item.subreddit),
    front: () => FRONT_PAGE,
    notree: () => NO_TREE,
}
const itemPage = (url, author) => {
    const [, post, comment] = /\/comments\/(\w+)\/(?:comment\/(\w+)\/)?/.exec(new URL(url).pathname)
    if (comment) {
        const there = theirs.comments.some(({ id }) => id === `t1_${comment}`)
        return there ? undefined : page(commentsPage(commentEl('t1_other1', 'someone'), `t1_${comment}`))
    }
    const id = `t3_${post}`
    const item = theirs.posts.find(item => item.id === id)
    const instead = item && !author && INSTEAD[now(item.own)]
    if (instead) return page(instead(item))
    const banner = !item
        ? 'Sorry, this post was deleted by the person who originally posted it.'
        : now(item.own) === 'removed' && 'Sorry, this post has been removed by the moderators of r/pics.'
    return page(
        `<html><body>${postElement(id, {
            author: item ? USER : '[deleted]',
            postTitle: 'A post of theirs',
            authorDeleted: !item,
            ...(item && { subreddit: item.subreddit }),
            ...(banner && { banner }),
        })}<shreddit-comment-tree id="comment-tree" post-id="${id}"></shreddit-comment-tree></body></html>`,
    )
}
const jsonOf = (item, fields = item.fields) => ({
    name: item.id,
    author: USER,
    author_fullname: USER_ID,
    created_utc: Math.floor(item.created / 1000),
    subreddit: item.subreddit,
    permalink: `/r/${item.subreddit}/comments/${item.post.slice(3)}/a_title/${isPost(item) ? '' : `${item.id.slice(3)}/`}`,
    locked: !!now(item.locked),
    ...(isPost(item)
        ? { title: 'A post of theirs', removed_by_category: now(item.by) ?? null }
        : { link_id: item.post, body: 'Words' }),
    ...now(fields),
})
const listing = () => {
    const all = [...theirs.comments, ...theirs.posts].filter(item => Date.now() >= item.posted)
    // One pinned to the profile comes first, however old it is
    const order = item => (item.pinned ? Infinity : item.created)
    const newest = all.sort((a, b) => order(b) - order(a)).slice(0, 100)
    const children = newest.map(item => ({ kind: item.id.slice(0, 2), data: jsonOf(item) }))
    return json(200, { kind: 'Listing', data: { after: null, children } })
}

const deletedPost = name => ({
    name,
    author: '[deleted]',
    is_robot_indexable: false,
    removed_by_category: 'deleted',
})

const seenJsonOf = item => jsonOf(item, item.seenFields ?? item.fields)

// What a second account's JSON says: the person's two tabs, and an item's own
// page, a comment's thread without it, or a post marked, once it's removed or
// its author has deleted it
const viewerJson = url => {
    const { pathname } = new URL(url)
    const [, list] = /^\/user\/\w+\/(comments|submitted)\.json/.exec(pathname) || []
    const [, post, comment] = /^\/comments\/(\w+)(?:\/_\/(\w+))?/.exec(pathname) || []
    const items = list && theirs[list === 'comments' ? list : 'posts'].filter(SEES.viewer)
    const own = [...theirs.comments, ...theirs.posts].find(
        ({ id }) => id === (comment ? `t1_${comment}` : `t3_${post}`),
    )
    const taken = now(own?.own) === 'removed'
    const listings = items
        ? [items.map(seenJsonOf)]
        : comment
          ? [[{ name: `t3_${post}` }], taken || !own ? [] : [seenJsonOf(own)]]
          : [[own ? { ...seenJsonOf(own), is_robot_indexable: !taken } : deletedPost(`t3_${post}`)], []]
    const answers = listings.map(all => ({ data: { after: null, children: all.map(data => ({ data })) } }))
    return json(200, items ? answers[0] : answers)
}

const otherTab = (who, name, kind) => {
    if (who === 'public') return res(200, emptyStatePage(kind))
    const reader = who === 'viewer' ? VIEWER : { reader: `t2_${name}1`, name }
    return page(tabPage([], { ...reader, route: `profile_${kind}` }))
}

const answer = (kind, url) => {
    const [who, what] = kind.split(':')
    const [, name, path] = /\/user\/(?!reddit\/)(\w+)\/(comments|submitted)\//.exec(url) || []
    if (name && name !== USER) return otherTab(who, name, path === 'comments' ? path : 'posts')
    if (kind === 'viewer:json') return theirs.viewerJson ? viewerJson(url) : undefined
    if (kind === 'login') return theirs.json ? json(200, { data: { name: USER } }) : undefined
    if (kind === 'json') return theirs.json ? listing() : undefined
    if (what === 'comments') return tab(who, 'comments')
    if (what === 'submitted') return tab(who, 'posts')
    if (what === 'batch') return batch(who, url)
    return what === 'item' ? itemPage(url, who === 'own') : undefined
}

// The pauses between two signed-out reads (page-verify.ts) end at once, till
// the test unstubs its globals: many posts are read one by one
export const quickReads = () => {
    const wait = globalThis.setTimeout
    vi.stubGlobal('setTimeout', (task, ms = 0, ...args) => wait(task, ms > 1000 ? ms : 0, ...args))
}

// A run as backup-checks.js sets one up, with these tabs: comments(T0) and
// posts(T0), their first pages as long as firstPage says, and, with json,
// Reddit's JSON working from the start, though not the second account's unless
// viewer is 'json'
export const setUpTabs = ({
    comments = () => [],
    posts = () => [],
    firstPage = {},
    json = false,
    local = () => ({}),
    ...rest
}) => {
    first = firstPage
    return setUpChecks({
        ...rest,
        comments: T0 =>
            Object.assign(theirs, {
                comments: comments(T0),
                posts: posts(T0),
                json,
                viewerJson: rest.viewer === 'json',
            }).comments,
        local: T0 => ({
            ...(json && {
                [CAPABILITY_REST_KEY]: {
                    ...(rest.viewer &&
                        rest.viewer !== 'json' && { viewer_json: { refusals: 10, until: T0 + 3 * DAY, since: T0 } }),
                },
                [OWN_LIST_REFUSALS_KEY]: null,
            }),
            ...local(T0),
        }),
        given: answer,
    })
}
