// The two tabs of the person's profile at their full length, 25 cards a page
// and a batch, for the whole checks of backup-checks.js, whose own fake has a
// short comments tab and no posts: as their own login reads them, signed out,
// and as a second account does on its pages, and, while theirs.json is set,
// their list as Reddit's JSON gives it. Import chrome-api.js first, as for any
// source import.

import { vi } from 'vitest'
import { json, res } from './responses.js'
import { commentEl, commentsPage, emptyStatePage, loadMoreEl, thingIdEl } from './public-profile.js'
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
import { OWN_LIST_REFUSALS_KEY } from '../../src/src/own-pages'
import { postElement, profileBatch, profileComment, profilePost } from '../reddit-markup.js'

// What the person has on Reddit now, newest first. A test deletes an item by
// taking it off its list, and has Reddit refuse the JSON by clearing json.
export const theirs = { comments: [], posts: [], json: false }

// A post of theirs, as commentOf makes a comment
export const postOf = (id, created, options) => commentOf(id, created, { post: id, ...options })

const VIEWER = { reader: 't2_bob1', name: 'bob' }
const PAGE = 25
const iso = ms => new Date(ms).toISOString().replace('Z', '000+0000')
const b64 = s => Buffer.from(s).toString('base64')
const page = html => res(200, html, 'text/html; charset=utf-8')
const now = value => (typeof value === 'function' ? value(Date.now()) : value)

const isPost = item => item.id.startsWith('t3_')
const cardOf = (item, reader) =>
    isPost(item)
        ? profilePost(item.id, {
              author: USER,
              subreddit: item.subreddit,
              created: iso(item.created),
              attributes: `author-id="${USER_ID}" user-id="${reader}"`,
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
const part = (who, list, after) => {
    const all = list.filter(item => Date.now() >= item.posted && SEES[who](item))
    const from = after ? all.findIndex(item => item.id === after) + 1 : 0
    const cards = all.slice(from, from + PAGE)
    return { cards, after: all.length > from + PAGE ? cards.at(-1).id : undefined }
}
const signedOut = ({ cards, after }) => cards.map(({ id }) => thingIdEl(id)).join('') + (after ? loadMoreEl(after) : '')

const tab = (who, kind) => {
    const { cards, after } = part(who, theirs[kind])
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
    const { cards, after } = part(who, cursor.startsWith('t3_') ? theirs.posts : theirs.comments, cursor)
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
// but its author, 'closed' its community's notice and 'notree' a page that says
// nothing; and what Reddit leaves of what its author deleted, to everyone: a
// post's banner, or a comment's thread without it. backup-checks.js has a
// comment's that's there.
const INSTEAD = { closed: item => closedCommunityPage(item.subreddit), notree: () => NO_TREE }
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
            authorDeleted: !item,
            ...(item && { subreddit: item.subreddit }),
            ...(banner && { banner }),
        })}<shreddit-comment-tree id="comment-tree" post-id="${id}"></shreddit-comment-tree></body></html>`,
    )
}
const jsonOf = item => ({
    name: item.id,
    author: USER,
    author_fullname: USER_ID,
    created_utc: Math.floor(item.created / 1000),
    subreddit: item.subreddit,
    permalink: `/r/${item.subreddit}/comments/${item.post.slice(3)}/a_title/${isPost(item) ? '' : `${item.id.slice(3)}/`}`,
    ...(isPost(item) ? { title: 'A post of theirs' } : { link_id: item.post, body: 'Words' }),
})
const listing = () => {
    const all = [...theirs.comments, ...theirs.posts].filter(item => Date.now() >= item.posted)
    const newest = all.sort((a, b) => b.created - a.created).slice(0, 100)
    const children = newest.map(item => ({ kind: item.id.slice(0, 2), data: jsonOf(item) }))
    return json(200, { kind: 'Listing', data: { after: null, children } })
}

const answer = (kind, url) => {
    const [who, what] = kind.split(':')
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
// posts(T0), and, with json, Reddit's JSON working from the start, though not
// the second account's
export const setUpTabs = ({ comments = () => [], posts = () => [], json = false, local = () => ({}), ...rest }) =>
    setUpChecks({
        ...rest,
        comments: T0 => Object.assign(theirs, { comments: comments(T0), posts: posts(T0), json }).comments,
        local: T0 => ({
            ...(json && {
                [CAPABILITY_REST_KEY]: {
                    ...(rest.viewer && { viewer_json: { refusals: 10, until: T0 + 3 * DAY, since: T0 } }),
                },
                [OWN_LIST_REFUSALS_KEY]: null,
            }),
            ...local(T0),
        }),
        given: answer,
    })
