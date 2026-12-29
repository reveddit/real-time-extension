// A small Reddit whose items can be read as JSON and as web pages, in new
// reddit's markup or old reddit's, for what reveddit.com asks the bridge
// (bridge_pages.test.js, and the end-to-end test in Chromium). Every name, id and
// word is made up. The pages are in the shape of those saved 2026-11 and 12
// (tests/reddit-markup.js), and hold as much at a time as those did.

import {
    comment,
    communityPage,
    moreAtEnd,
    newThreadPage,
    oldComment,
    oldPost,
    oldProfileOf,
    postElement,
    profileBatch,
    profileComment,
    profilePage,
    profilePost,
    PUBLIC,
    sentOn,
} from '../reddit-markup.js'

export const ANN = { name: 'Ann_B', id: 't2_ann1', karma: [1204, 88], made: '2020-02-03T00:00:00.000Z' }
// Whose list is the same as ann's, but for the name on it
export const BEN = { name: 'Ben_C', id: 't2_ben1', karma: [12, 8], made: '2021-02-03T00:00:00.000Z' }
export const READER = { name: 'alice', id: 't2_alice1' }
const START = Date.UTC(2026, 11, 1) / 1000

// Their items, newest first: comment i is made i hours before START, and every
// 4th hour's item is a post
export const itemsOf = (comments, posts) => {
    const items = []
    for (let hour = 0; comments + posts > 0; hour++) {
        const isPost = posts > 0 && (hour % 4 === 3 || !comments)
        if (isPost) posts--
        else comments--
        const id = (5000 - hour).toString(36)
        const created = START - hour * 3600
        items.push(
            isPost
                ? { kind: 't3', id: `t3_${id}`, title: `Post ${id}`, words: `Text of ${id}`, created, score: hour + 3 }
                : { kind: 't1', id: `t1_${id}`, post: 't3_abc123', words: `Words of ${id}`, created, score: hour + 1 },
        )
    }
    return items
}
const iso = seconds => new Date(seconds * 1000).toISOString().replace('Z', '000+0000')

// An item as the JSON has it, with the fields the site reads
export const itemJson = (item, person = ANN) => ({
    kind: item.kind,
    data: {
        name: item.id,
        id: item.id.slice(3),
        author: person.name,
        subreddit: 'pics',
        created_utc: item.created,
        score: item.score,
        ...(item.kind === 't1'
            ? {
                  body: item.words,
                  link_id: item.post,
                  parent_id: item.post,
                  link_title: 'A title',
                  permalink: `/r/pics/comments/${item.post.slice(3)}/comment/${item.id.slice(3)}/`,
              }
            : {
                  title: item.title,
                  selftext: item.words,
                  is_self: true,
                  permalink: `/r/pics/comments/${item.id.slice(3)}/a_title/`,
                  is_robot_indexable: true,
              }),
    },
})
const card = (item, person, signedIn) =>
    item.kind === 't1'
        ? profileComment(item.id, {
              author: person.name,
              authorId: person.id,
              reader: READER.id,
              post: item.post,
              text: item.words,
              created: iso(item.created),
              score: item.score,
          })
        : profilePost(item.id, {
              author: person.name,
              postTitle: item.title,
              text: `<p>${item.words}</p>`,
              created: iso(item.created),
              score: item.score,
              attributes: 'post-type="text" domain="self.pics"',
              // What it carries for a signed-in reader while others can see it
              menu: signedIn ? 'is-crosspostable is-logged-in' : '',
          })
const oldCard = (item, person) =>
    item.kind === 't1'
        ? oldComment(item.id, {
              author: person.name,
              authorId: person.id,
              post: item.post,
              title: 'A title',
              text: item.words,
              created: new Date(item.created * 1000).toISOString().replace('.000Z', '+00:00'),
              score: item.score,
          })
        : oldPost(item.id, {
              author: person.name,
              authorId: person.id,
              title: item.title,
              created: item.created * 1000,
              score: item.score,
              crosspostable: true,
          })

const FIRST = { comments: 8, submitted: 3 }
const BATCH = { comments: 25, submitted: 15 }
const listOf = (items, after, limit) => {
    const from = after ? items.findIndex(({ id }) => id === after) + 1 : 0
    const shown = items.slice(from, from + limit)
    return { shown, next: from + limit < items.length ? shown[shown.length - 1].id : null }
}
const b64 = text => encodeURIComponent(Buffer.from(text).toString('base64'))

// The answer to one of the site's asks as JSON, or to a page's address: its
// status, its type and its body, or where a 301 leads. Undefined where this
// Reddit has no such page. The JSON takes a name in any letters, new reddit's
// pages only its own. isOld: the login is set to old reddit. signedIn: whether
// the request has one. Its hot and controversial lists are in new's order.
export const answerOf = (address, { items, isOld = false, signedIn = true }) => {
    const { pathname, search, searchParams } = new URL(address)
    const reader = signedIn ? READER.id : null
    const sort = searchParams.get('sort') || 'new'
    const ordered = sort === 'top' ? [...items].sort((a, b) => b.score - a.score) : items
    const tabItems = tab => ordered.filter(({ kind }) => kind === (tab === 'comments' ? 't1' : 't3'))
    const after = searchParams.get('after') || ''
    const html = body => ({ status: 200, type: 'text/html; charset=utf-8', body })
    const json = data => ({ status: 200, type: 'application/json; charset=UTF-8', body: JSON.stringify(data) })
    const personOf = name => [ANN, BEN].find(person => person.name.toLowerCase() === name?.toLowerCase())

    const [, listUser, list] = /^\/user\/([\w-]+)(?:\/(comments|submitted|about))?\/?\.json$/.exec(pathname) || []
    const listed = personOf(listUser)
    if (listed) {
        if (list === 'about') {
            const [link_karma, comment_karma] = listed.karma
            return json({
                kind: 't2',
                data: {
                    name: listed.name,
                    id: listed.id.slice(3),
                    link_karma,
                    comment_karma,
                    created_utc: Date.parse(listed.made) / 1000,
                },
            })
        }
        const { shown, next } = listOf(list ? tabItems(list) : ordered, after, Number(searchParams.get('limit')) || 25)
        const children = shown.map(item => itemJson(item, listed))
        return json({ kind: 'Listing', data: { after: next, before: null, children } })
    }
    const [, name, tab] = /^\/user\/([\w-]+)\/(comments|submitted)\/$/.exec(pathname) || []
    const person = personOf(name)
    if (person) {
        if (isOld) {
            const { shown, next } = listOf(tabItems(tab), after, Number(searchParams.get('limit')) || 25)
            const things = shown.map(item => oldCard(item, person))
            return html(oldProfileOf(person, things, { reader: signedIn && READER.name, after: next }))
        }
        if (name !== person.name) return html(sentOn(`/user/${person.name}/${tab}/${search}`))
        const { shown, next } = listOf(tabItems(tab), '', FIRST[tab])
        return html(
            profilePage(
                person,
                shown.map(item => card(item, person, signedIn)),
                { reader, after: next && b64(next), feed: tab === 'comments' ? tab : 'posts', sort },
            ),
        )
    }
    const [, feed] =
        /^\/svc\/shreddit\/profiles\/profile_(comments|posts)-more-posts\/(?:new|top|hot|controversial)\/$/.exec(
            pathname,
        ) || []
    // What it says of a name in other letters wasn't seen, so it has nothing for one
    const scrolled = feed && [ANN, BEN].find(({ name }) => name === searchParams.get('name'))
    if (scrolled) {
        const which = feed === 'comments' ? 'comments' : 'submitted'
        const { shown, next } = listOf(tabItems(which), Buffer.from(after, 'base64').toString(), BATCH[which])
        return html(
            profileBatch(
                shown.map(item => card(item, scrolled, signedIn)),
                { after: next && b64(next), feed, sort },
            ),
        )
    }
    const [, inPics, place, focus] =
        /^(\/r\/pics)?\/comments\/abc123\/(a_title\/|comment\/(c[1-4])\/)?$/.exec(pathname) || []
    if (inPics && place) return html(threadPage(reader, focus))
    if (inPics) return html(sentOn(`${pathname}a_title/${search}`))
    if (/^\/comments\/abc123\/(?:comment\/c[1-4]\/)?$/.test(pathname)) {
        return { status: 301, location: `/r/pics${pathname}${focus ? '' : 'a_title/'}${search}` }
    }
    const [, community] = /^\/r\/(pics|odd_one)\/hot\/$/i.exec(pathname) || []
    if (community && community !== community.toLowerCase()) {
        return html(sentOn(`/r/${community.toLowerCase()}/hot/${search}`))
    }
    if (community) {
        return html(
            communityPage(community, {
                type: PUBLIC,
                nsfw: true,
                pinned: [{ id: 't3_pin1', title: 'Read this &amp; that first' }],
                cards: [postElement('t3_hot1', { card: true, postTitle: 'Hot', subreddit: community })],
                reader,
            }),
        )
    }
    return undefined
}

// The thread the comments are in: its post, a comment with a reply, one a
// moderator removed, one its author deleted, and more that the page leaves out.
// focus: the comment it's opened at, below which it shows those it shows anyway.
export const THREAD_POST = {
    author: 'op',
    postTitle: 'A title',
    text: '<p>The <strong>post</strong></p>',
    score: 44,
    created: iso(START),
    attributes: 'post-type="text" comment-count="90" domain="self.pics"',
}
export const threadPage = (reader = READER.id, focus = '') =>
    newThreadPage(
        postElement('t3_abc123', THREAD_POST) +
            `<shreddit-comment-tree id="comment-tree" post-id="t3_abc123" total-comments="90"` +
            `${focus && ` thingId="t1_${focus}"`}>` +
            comment('t1_c1', {
                author: 'bob',
                text: 'one &lt; two',
                score: 7,
                replies: comment('t1_c2', { author: ANN.name, parent: 't1_c1', text: 'a reply', score: 2 }),
            }) +
            comment('t1_c3', { kind: 'removed' }) +
            comment('t1_c4', { kind: 'deleted' }) +
            `${moreAtEnd}</shreddit-comment-tree>`,
        { reader },
    )
