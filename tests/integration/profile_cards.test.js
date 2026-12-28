// The card reader and page walker for a person's profile pages read with a
// login (parse_html/profile-cards.ts; PLAN-IF-JSON-CLOSES-2026-12.md, step 3).
// The samples are made up in the shape of the saves of 2026-12-19
// (json-backup-build/STEP-3.md), through tests/reddit-markup.js: no saved
// page, name or words. Each card is checked against the JSON item Reddit's
// listing gives for the same item.
import { describe, it, expect } from 'vitest'
import { readProfilePage, walkProfilePages } from '../../src/src/parse_html/profile-cards'
import { walkListing } from '../../src/src/viewer-lookup'
import { isModeratorView, fullnameValue } from '../../src/src/parse_html/new'
import { isRemovedItem } from '../../src/src/common'
import {
    CREATED_MS,
    oldComment,
    oldListing,
    oldPost,
    oldProfilePage,
    profileBatch,
    profileComment,
    profileFeed,
    profilePost,
} from '../reddit-markup'

const OWNER = 'example_person'
const OWNER_ID = 't2_abc12'
const VIEWER_ID = 't2_vw9'
const b64 = s => Buffer.from(s).toString('base64')
const cursor = id => encodeURIComponent(b64(id))
const seconds = ms => Math.floor(ms / 1000)

// New reddit's frame, as on every signed-in save: <shreddit-app> says a login
// reads it and whose id, and a second <shreddit-app-attrs> gives the name.
// Signed out (reader ''), neither.
const newPage = (feed, { reader = OWNER_ID, name = OWNER, route = 'profile_comments' } = {}) =>
    `<!DOCTYPE html><html lang="en"><head><title>Example</title></head><body>` +
    `<shreddit-app routeName="${route}" pageType="${route}"` +
    (reader ? ` user-logged-in="true" logged-in-user-id="${reader}"` : '') +
    `><shreddit-app-attrs routeName="${route}"></shreddit-app-attrs>` +
    (reader ? `<shreddit-app-attrs logged-in-username="${name}"></shreddit-app-attrs>` : '') +
    `${feed}</shreddit-app></body></html>`
// Old reddit's, as saves 78 to 81: its r.setup names who reads it, the
// account's id in base 10. Signed out, both are false.
const oldPage = (body, { logged = OWNER, userId = 123456789 } = {}) =>
    `<!doctype html><html><head><script>r.setup({"ajax_domain": "old.reddit.com", ` +
    `"logged": ${logged ? `"${logged}"` : 'false'}, "user_id": ${logged ? userId : 'false'}, ` +
    `"cur_screen_name": "profile_comments"})</script></head><body>${body}</body></html>`
const OLD_READER = 't2_21i3v9'

const comment = (id, options = {}) =>
    profileComment(id, { author: OWNER, authorId: OWNER_ID, reader: OWNER_ID, ...options })
const post = (id, { attributes = '', ...options } = {}) =>
    profilePost(id, {
        author: OWNER,
        attributes: `author-id="${OWNER_ID}" user-id="${OWNER_ID}" post-type="text" ${attributes}`,
        menu: `author-id="${OWNER_ID}"`,
        ...options,
    })
const onlyCard = html => {
    const { cards } = readProfilePage(html)
    expect(cards).toHaveLength(1)
    return cards[0]
}

describe('a comment card on new reddit', () => {
    it('gives each field as the JSON names it', () => {
        const card = onlyCard(newPage(profileFeed([comment('t1_c0a1', { text: 'Some words here', score: 5 })])))
        expect(card).toEqual({
            name: 't1_c0a1',
            author: OWNER,
            author_fullname: OWNER_ID,
            created_utc: seconds(CREATED_MS),
            permalink: '/r/pics/comments/abc123/a_title/c0a1/',
            subreddit: 'pics',
            link_id: 't3_abc123',
            link_title: 'A title',
            body: 'Some words here',
            score: 5,
            reader: OWNER_ID,
        })
    })

    it('never takes the reader for the author', () => {
        const page = newPage(profileFeed([comment('t1_c0a2', { reader: VIEWER_ID })]), { reader: VIEWER_ID })
        const card = onlyCard(page)
        expect(card).toMatchObject({ author: OWNER, author_fullname: OWNER_ID, reader: VIEWER_ID })
        expect(readProfilePage(page).reader).toBe(VIEWER_ID)
        // With no author-id on its menu, it gives none, never the reader's
        const unnamed = onlyCard(newPage(profileFeed([comment('t1_c0a3', { authorId: undefined })])))
        expect(unnamed.author).toBe(OWNER)
        expect(unnamed).not.toHaveProperty('author_fullname')
    })

    it("gives no words for a picture alone, and a picture's words without it", () => {
        const picture = '<figure class="rte-media"><img src="https://example.com/a.png" alt=""></figure>'
        expect(onlyCard(newPage(profileFeed([comment('t1_c0a4', { html: picture })])))).not.toHaveProperty('body')
        const both = comment('t1_c0a5', { html: `<p>A caption</p>${picture}` })
        expect(onlyCard(newPage(profileFeed([both]))).body).toBe('A caption')
    })

    it('gives no score where its community hides scores', () => {
        const card = onlyCard(newPage(profileFeed([comment('t1_c0a6', { score: 3, scoreHidden: true })])))
        expect(card).not.toHaveProperty('score')
    })

    it('gives a lock only where its badges show one, as a thread page does', () => {
        expect(onlyCard(newPage(profileFeed([comment('t1_c0a7', { locked: true })]))).locked).toBe(true)
        expect(onlyCard(newPage(profileFeed([comment('t1_c0a8')])))).not.toHaveProperty('locked')
    })
})

describe('a post card on new reddit', () => {
    const created = '2026-11-04T03:41:27.407000+0000'

    it('gives each field as the JSON names it', () => {
        const card = onlyCard(
            newPage(
                profileFeed([
                    post('t3_p1x', {
                        postTitle: 'A post   of theirs',
                        created,
                        score: 3,
                        link: 'https://www.reddit.com/r/pics/comments/p1x/a_title/',
                        text: '<p>Its own words</p>',
                    }),
                ]),
                { route: 'profile_posts' },
            ),
        )
        expect(card).toEqual({
            name: 't3_p1x',
            author: OWNER,
            author_fullname: OWNER_ID,
            created_utc: 1793763687,
            permalink: '/r/pics/comments/p1x/a_title/',
            subreddit: 'pics',
            title: 'A post of theirs',
            selftext: 'Its own words',
            url: 'https://www.reddit.com/r/pics/comments/p1x/a_title/',
            score: 3,
            overflowMenu: true,
            reader: OWNER_ID,
        })
    })

    it("marks its author's own removed post as the JSON does, without saying whose removal", () => {
        const removed = onlyCard(newPage(profileFeed([post('t3_p1y', { menu: 'has-post-removal' })])))
        expect(removed.is_robot_indexable).toBe(false)
        expect(removed).not.toHaveProperty('removed_by_category')
        expect(isRemovedItem(removed)).toBe(true)
        const live = onlyCard(newPage(profileFeed([post('t3_p1z')])))
        expect(live).not.toHaveProperty('is_robot_indexable')
        expect(isRemovedItem(live)).toBe(false)
    })

    // Review 2's M1: a card without the menu says nothing of a removal, so a
    // mark read from an earlier card stays; one with the menu and no mark
    // takes it back (own-pages.ts listedCard)
    it('says whether the menu where Reddit puts that mark was on the card', () => {
        expect(onlyCard(newPage(profileFeed([post('t3_p2a')]))).overflowMenu).toBe(true)
        expect(onlyCard(newPage(profileFeed([post('t3_p2b', { menu: 'has-post-removal' })]))).overflowMenu).toBe(true)
        const bare = onlyCard(newPage(profileFeed([post('t3_p2c', { menu: undefined })])))
        expect(bare).not.toHaveProperty('overflowMenu')
        expect(bare).not.toHaveProperty('is_robot_indexable')
    })

    it("gives a profile's own post the JSON's permalink, under /r/u_NAME/", () => {
        const card = post('t3_p2a', { subreddit: `u_${OWNER}` }).replace(
            `permalink="/r/u_${OWNER}/`,
            `permalink="/user/${OWNER}/`,
        )
        expect(onlyCard(newPage(profileFeed([card]))).permalink).toBe(`/r/u_${OWNER}/comments/p2a/a_title/`)
    })

    it("reads no words for a crosspost, whose box holds its parent's", () => {
        const card = onlyCard(
            newPage(
                profileFeed([
                    post('t3_p2b', {
                        attributes: 'post-type="crosspost"',
                        link: '/r/other/comments/p0a/a_title/',
                        text: '<p>The parent post’s words</p>',
                    }),
                ]),
            ),
        )
        expect(card).not.toHaveProperty('selftext')
        expect(card.url).toBe('https://www.reddit.com/r/other/comments/p0a/a_title/')
    })

    it('gives no words for a post with no text', () => {
        expect(onlyCard(newPage(profileFeed([post('t3_p2c')])))).not.toHaveProperty('selftext')
    })

    it('gives the marks a card shows: pinned, NSFW and locked', () => {
        const card = onlyCard(newPage(profileFeed([post('t3_p2d', { attributes: 'stickied nsfw locked' })])))
        expect(card).toMatchObject({ stickied: true, over_18: true, locked: true })
        expect(onlyCard(newPage(profileFeed([post('t3_p2e')])))).not.toHaveProperty('over_18')
    })

    // Marked so, as a second account that moderates a community sees its
    // removed items too (viewer-lookup.ts)
    it("reads a pinned post's card the same under its community's moderator tools, marked moderated", () => {
        const plain = post('t3_p2f', { attributes: 'stickied', text: '<p>Pinned words</p>' })
        const moderated = plain.replace(
            '</shreddit-post>',
            '<shreddit-mod-inline-actions mod-mode item-state="UNMODERATED"></shreddit-mod-inline-actions></shreddit-post>',
        )
        const page = newPage(profileFeed([moderated]), { route: 'profile_posts' })
        expect(isModeratorView(page)).toBe(true)
        const card = onlyCard(newPage(profileFeed([plain])))
        expect(card).not.toHaveProperty('moderated')
        expect(onlyCard(page)).toEqual({ ...card, moderated: true })
    })

    it('marks only the cards that carry moderator tools, of either kind and either markup', () => {
        const tools = '<shreddit-mod-inline-actions mod-mode></shreddit-mod-inline-actions>'
        const comment = profileComment('t1_m0d', { author: OWNER, reader: 't2_viewer' }).replace(
            '</shreddit-comment-action-row>',
            `${tools}</shreddit-comment-action-row>`,
        )
        const page = newPage(profileFeed([comment, profileComment('t1_p1n', { author: OWNER, reader: 't2_viewer' })]))
        expect(readProfilePage(page).cards.map(card => [card.name, !!card.moderated])).toEqual([
            ['t1_m0d', true],
            ['t1_p1n', false],
        ])
        // Old reddit's: a moderator's thing carries data-can-ban
        const old = oldComment('t1_o1d', { author: OWNER, canBan: true })
        const plainOld = oldComment('t1_o2d', { author: OWNER })
        const oldCards = readProfilePage(oldPage(oldProfilePage([old, plainOld]))).cards
        expect(oldCards.map(card => [card.name, !!card.moderated])).toEqual([
            ['t1_o1d', true],
            ['t1_o2d', false],
        ])
    })

    // The mark a moderator's view of an item's own page has (new.ts K2), on its
    // element or its action row, or old reddit's class. No save has one on a card.
    it('says which of them are marked removed too, of either kind and either markup, and no card without the tools', () => {
        const tools = '<shreddit-mod-inline-actions mod-mode></shreddit-mod-inline-actions>'
        const as = { author: OWNER, reader: 't2_viewer' }
        const removed = { ...as, verdict: 'MOD_REMOVED' }
        const comment = (id, options) =>
            profileComment(id, options).replace('</shreddit-comment-action-row>', `${tools}</shreddit-comment-action-row>`)
        const modPost = (id, attributes) => post(id, { attributes }).replace('</shreddit-post>', `${tools}</shreddit-post>`)
        const marks = page => readProfilePage(page).cards.map(card => [card.name, card.moderated, card.marked])
        const comments = [
            comment('t1_a1', removed),
            comment('t1_a2', { ...as, verdict: 'MOD_APPROVED' }),
            comment('t1_a3', as),
            profileComment('t1_a4', removed),
        ]
        expect(marks(newPage(profileFeed(comments)))).toEqual([
            ['t1_a1', true, true],
            ['t1_a2', true, undefined],
            ['t1_a3', true, undefined],
            ['t1_a4', undefined, undefined],
        ])
        const posts = [modPost('t3_b1', 'moderation-verdict="MOD_REMOVED"'), modPost('t3_b2', 'moderation-verdict=""')]
        expect(marks(newPage(profileFeed(posts), { route: 'profile_posts' }))).toEqual([
            ['t3_b1', true, true],
            ['t3_b2', true, undefined],
        ])
        const old = [
            oldComment('t1_c1', { author: OWNER, canBan: true, spam: true }),
            oldComment('t1_c2', { author: OWNER, canBan: true }),
            oldComment('t1_c3', { author: OWNER, spam: true }),
        ]
        expect(marks(oldPage(oldProfilePage(old)))).toEqual([
            ['t1_c1', true, true],
            ['t1_c2', true, undefined],
            ['t1_c3', undefined, undefined],
        ])
    })
})

describe('a thing on old reddit', () => {
    it("gives a comment's fields as the JSON names them", () => {
        const thing = oldComment('t1_o1d', {
            author: OWNER,
            authorId: OWNER_ID,
            type: 'public',
            title: 'A title',
            created: '2026-11-27T07:52:53+00:00',
            score: 4,
            vote: 'likes',
            text: 'Old words',
        })
        expect(onlyCard(oldPage(oldProfilePage([thing])))).toEqual({
            name: 't1_o1d',
            author: OWNER,
            author_fullname: OWNER_ID,
            created_utc: 1795765973,
            permalink: '/r/pics/comments/abc123/a_title/o1d/',
            subreddit: 'pics',
            link_id: 't3_abc123',
            link_title: 'A title',
            body: 'Old words',
            score: 4,
        })
    })

    it("gives a comment's marks: private, NSFW and locked, its class written with an entity", () => {
        const thing = oldComment('t1_o1e', { author: OWNER, type: 'private', nsfw: true, locked: true, score: 2 })
        expect(onlyCard(oldPage(oldProfilePage([thing])))).toMatchObject({
            subreddit_type: 'private',
            over_18: true,
            locked: true,
        })
        const plain = onlyCard(oldPage(oldProfilePage([oldComment('t1_o1f', { author: OWNER, type: 'public' })])))
        for (const mark of ['subreddit_type', 'over_18', 'locked', 'stickied']) expect(plain).not.toHaveProperty(mark)
    })

    it('gives no score where its community hides scores', () => {
        const thing = oldComment('t1_o1g', { author: OWNER, scoreHidden: true })
        expect(onlyCard(oldPage(oldProfilePage([thing])))).not.toHaveProperty('score')
    })

    it("gives a post's fields as the JSON names them", () => {
        const thing = oldPost('t3_o2p', {
            author: OWNER,
            authorId: OWNER_ID,
            title: 'An old post',
            created: 1785117221000,
            url: '/r/pics/comments/o2p/a_title/',
            score: 8,
        })
        expect(onlyCard(oldPage(oldProfilePage([thing])))).toEqual({
            name: 't3_o2p',
            author: OWNER,
            author_fullname: OWNER_ID,
            created_utc: 1785117221,
            permalink: '/r/pics/comments/o2p/a_title/',
            subreddit: 'pics',
            title: 'An old post',
            url: 'https://www.reddit.com/r/pics/comments/o2p/a_title/',
            score: 8,
        })
    })

    // A listing's card has no text: the post's own page shows it
    it("gives a post its text, but none for a crosspost, whose box holds its parent's", () => {
        const thing = oldPost('t3_o2r', { author: OWNER, title: 'An old post', text: '<p>Some words</p>' })
        expect(onlyCard(oldPage(oldProfilePage([thing]))).selftext).toBe('Some words')
        const crosspost = thing
            .replace('<form', '<div class="crosspost-preview"><div class="crosspost-preview-content"><form')
            .replace('</form>', '</form></div></div>')
        const card = onlyCard(oldPage(oldProfilePage([crosspost])))
        expect(card.title).toBe('An old post')
        expect(card).not.toHaveProperty('selftext')
    })

    // Old Reddit gives a comment a moderator pinned to its thread the same class
    // (its lists of comments outside a thread show it), which says nothing of
    // a profile: only posts are pinned there
    it('takes no comment for one pinned to the profile', () => {
        const thing = oldComment('t1_o4q', { author: OWNER, stickied: true })
        const card = onlyCard(oldPage(oldProfilePage([thing])))
        expect(card.name).toBe('t1_o4q')
        expect(card).not.toHaveProperty('stickied')
    })

    it("gives a post's marks: pinned, NSFW, locked and private", () => {
        const thing = oldPost('t3_o2q', { author: OWNER, stickied: true, nsfw: true, locked: true, type: 'private' })
        expect(onlyCard(oldPage(oldProfilePage([thing])))).toMatchObject({
            stickied: true,
            over_18: true,
            locked: true,
            subreddit_type: 'private',
        })
    })
})

describe('who reads a page', () => {
    const feed = profileFeed([comment('t1_c1a')])

    it('is the account new reddit names, with its name', () => {
        expect(readProfilePage(newPage(feed))).toMatchObject({ signedIn: true, reader: OWNER_ID, readerName: OWNER })
        const out = readProfilePage(newPage(feed, { reader: '' }))
        expect(out.signedIn).toBe(false)
        expect(out).not.toHaveProperty('reader')
        expect(out).not.toHaveProperty('readerName')
    })

    it("is the one a batch's cards all name, where it has no frame", () => {
        const batch = readProfilePage(profileBatch([comment('t1_c1b'), comment('t1_c1c')]))
        expect(batch.reader).toBe(OWNER_ID)
        expect(batch).not.toHaveProperty('signedIn')
        const mixed = readProfilePage(profileBatch([comment('t1_c1d'), comment('t1_c1e', { reader: VIEWER_ID })]))
        expect(mixed).not.toHaveProperty('reader')
        const signedOut = readProfilePage(profileBatch([comment('t1_c1f', { reader: '' })]))
        expect(signedOut).not.toHaveProperty('reader')
    })

    it("is old reddit's logged account, its id from base 10", () => {
        const things = oldProfilePage([oldComment('t1_o3a', { author: OWNER })])
        expect(readProfilePage(oldPage(things))).toMatchObject({
            old: true,
            signedIn: true,
            reader: OLD_READER,
            readerName: OWNER,
        })
        const out = readProfilePage(oldPage(things, { logged: false }))
        expect(out.signedIn).toBe(false)
        expect(out).not.toHaveProperty('reader')
    })
})

describe("a tab's end and its next batch", () => {
    it('tells an empty tab in any language, by its mark alone', () => {
        const german =
            '<shreddit-feed><div id="empty-feed-content"><p>u/beispiel hat noch keine Beiträge</p></div></shreddit-feed>'
        expect(readProfilePage(newPage(german))).toMatchObject({ empty: true, cards: [], next: null })
        const old =
            '<div id="siteTable" class="sitetable linklisting"><p id="noresults" class="error">rien ici</p></div>'
        expect(readProfilePage(oldPage(old))).toMatchObject({ old: true, empty: true, cards: [], next: null })
        expect(readProfilePage(newPage(profileFeed([comment('t1_c2a')]))).empty).toBe(false)
    })

    it("reads the next batch's cursor: the load-more observer's, else the load-after partial's", () => {
        expect(readProfilePage(newPage(profileFeed([comment('t1_c2b')], { after: cursor('t1_c2b') }))).next).toBe(
            b64('t1_c2b'),
        )
        const both =
            profileFeed([comment('t1_c2c')], { after: cursor('t1_zzz') }) +
            `<shreddit-feed-load-more-observer cursor="${b64('t1_c2c')}"></shreddit-feed-load-more-observer>`
        expect(readProfilePage(newPage(both)).next).toBe(b64('t1_c2c'))
        expect(readProfilePage(newPage(profileFeed([comment('t1_c2d')]))).next).toBeNull()
    })

    it("reads old reddit's next link", () => {
        const page = oldPage(oldListing([oldComment('t1_o4a', { author: OWNER })], { after: 't1_o4a' }))
        expect(readProfilePage(page).next).toBe('t1_o4a')
    })
})

// A tab's items, newest first: ids and times falling one hour apart
const ids = (prefix, n, from = 0) => Array.from({ length: n }, (_, i) => `${prefix}${(5000 - from - i).toString(36)}`)
const timeOf = id => Date.UTC(2026, 11, 1) - (5000 - parseInt(id.slice(3), 36)) * 3600 * 1000
const comments = list => list.map(id => comment(id, { created: new Date(timeOf(id)).toISOString() }))
// The same items as Reddit's JSON lists them, one page, for walkListing
const jsonListing = (list, after = null) => {
    const children = list.map(id => ({
        data: { name: id, author: OWNER, author_fullname: OWNER_ID, created_utc: timeOf(id) / 1000 },
    }))
    return async () => ({ ok: true, status: 200, blocked: false, json: { data: { children, after } } })
}
// A fetch that answers each address from a list, in turn, and keeps them
const answering = answers => {
    const asked = []
    const fetchHtml = async url => {
        asked.push(url)
        const answer = answers[asked.length - 1]
        if (answer instanceof Error) throw answer
        if (answer === undefined) throw new Error('www.reddit.com request failed: 404')
        return answer
    }
    return { asked, fetchHtml }
}
const FIRST_URL = `https://www.reddit.com/user/${OWNER}/comments/?sort=new`
const batchUrl = id =>
    `https://www.reddit.com/svc/shreddit/profiles/profile_comments-more-posts/new/` +
    `?sort=new&after=${cursor(id)}&name=${OWNER}&feedLength=8`
const shape = walk => ({ names: [...walk.items.keys()], floor: walk.floor, oldest: walk.oldest })

describe('the walk of a tab', () => {
    const first = ids('t1_', 8)
    const rest = ids('t1_', 4, 8)
    const firstPage = newPage(profileFeed(comments(first), { after: cursor(first[7]) }))

    it("reads to the tab's end, as walkListing reads the JSON of the same items", async () => {
        const { asked, fetchHtml } = answering([firstPage, profileBatch(comments(rest))])
        const walk = await walkProfilePages(fetchHtml, OWNER, 'comments', () => true)
        expect(asked).toEqual([FIRST_URL, batchUrl(first[7])])
        expect(walk).toMatchObject({ floor: 0, signedIn: true, reader: OWNER_ID, readerName: OWNER })
        expect(walk).not.toHaveProperty('error')
        const listing = await walkListing(jsonListing([...first, ...rest]), OWNER, 'comments', () => true)
        expect(shape(walk)).toEqual(shape(listing))
        expect(walk.oldest).toBe(timeOf(rest[3]))
    })

    it('stops where goOn says, its floor and oldest as walkListing gives them', async () => {
        const walk = await walkProfilePages(answering([firstPage]).fetchHtml, OWNER, 'comments', () => false)
        const listing = await walkListing(jsonListing(first, first[7]), OWNER, 'comments', () => false)
        expect(shape(walk)).toEqual(shape(listing))
        expect(walk.floor).toBe(fullnameValue(first[7]))
    })

    it('reads no further than maxPages', async () => {
        const second = profileBatch(comments(rest.slice(0, 2)), { after: cursor(rest[1]) })
        const { asked, fetchHtml } = answering([firstPage, second, profileBatch(comments(rest.slice(2)))])
        const walk = await walkProfilePages(fetchHtml, OWNER, 'comments', () => true, 2)
        expect(asked).toHaveLength(2)
        expect(walk.items.size).toBe(10)
        expect(walk.floor).toBe(fullnameValue(rest[1]))
    })

    it('ends an older pinned post first at its last card', async () => {
        const [a, b] = ids('t3_', 2)
        const pinned = 't3_1ab'
        const cards = [
            post(pinned, { attributes: 'stickied', created: new Date(timeOf(pinned)).toISOString() }),
            post(a, { created: new Date(timeOf(a)).toISOString() }),
            post(b, { created: new Date(timeOf(b)).toISOString() }),
        ]
        const page = newPage(profileFeed(cards, { after: cursor(b) }), { route: 'profile_posts' })
        const walk = await walkProfilePages(answering([page]).fetchHtml, OWNER, 'submitted', () => false)
        expect([...walk.items.keys()]).toEqual([pinned, a, b])
        expect(walk.floor).toBe(fullnameValue(b))
        expect(walk.oldest).toBe(timeOf(b))
        // walkListing takes the smallest id, the pinned post's, and its time
        const listing = await walkListing(jsonListing([pinned, a, b], b), OWNER, 'submitted', () => false)
        expect(listing).toMatchObject({ floor: fullnameValue(pinned), oldest: timeOf(pinned) })
    })

    it("takes only the person's own cards", async () => {
        const [a, b] = ids('t3_', 2)
        const page = newPage(profileFeed([post(a), post(b, { author: 'someone_else' })]), { route: 'profile_posts' })
        const walk = await walkProfilePages(answering([page]).fetchHtml, OWNER, 'submitted', () => true)
        expect([...walk.items.keys()]).toEqual([a])
        expect(walk.floor).toBe(0)
    })

    it("reads a posts tab's batches from its own feed", async () => {
        const [a, b] = ids('t3_', 2)
        const page = newPage(profileFeed([post(a)], { after: cursor(a) }), { route: 'profile_posts' })
        const { asked, fetchHtml } = answering([page, profileBatch([post(b)])])
        const walk = await walkProfilePages(fetchHtml, OWNER, 'submitted', () => true)
        expect(asked).toEqual([
            `https://www.reddit.com/user/${OWNER}/submitted/?sort=new`,
            `https://www.reddit.com/svc/shreddit/profiles/profile_posts-more-posts/new/` +
                `?sort=new&after=${cursor(a)}&name=${OWNER}&feedLength=8`,
        ])
        expect([...walk.items.keys()]).toEqual([a, b])
    })

    it('shows an empty tab, in any language, as read to its end', async () => {
        const german = newPage('<shreddit-feed><div id="empty-feed-content"><p>Nichts hier</p></div></shreddit-feed>')
        const walk = await walkProfilePages(answering([german]).fetchHtml, OWNER, 'comments', () => true)
        expect(walk).toMatchObject({ floor: 0, empty: true, signedIn: true, reader: OWNER_ID })
        expect(walk.items.size).toBe(0)
    })

    it('ends at a later batch another account reads, or nobody does', async () => {
        for (const reader of [VIEWER_ID, '']) {
            const batch = profileBatch(rest.map(id => comment(id, { reader })))
            const walk = await walkProfilePages(answering([firstPage, batch]).fetchHtml, OWNER, 'comments', () => true)
            expect([...walk.items.keys()]).toEqual(first)
            expect(walk.floor).toBe(fullnameValue(first[7]))
            expect(walk.reader).toBe(OWNER_ID)
            expect(walk.stopped).toBe('a later page read as another account')
        }
    })

    it('gives a first page refused as an error, with its status', async () => {
        const walk = await walkProfilePages(
            answering([new Error('www.reddit.com request failed: 403')]).fetchHtml,
            OWNER,
            'comments',
            () => true,
        )
        expect(walk).toMatchObject({ status: 403, error: 'www.reddit.com request failed: 403', floor: Infinity })
        expect(walk.items.size).toBe(0)
    })

    it('keeps the first pages when a later one fails, and still gives a 429', async () => {
        const failed = await walkProfilePages(
            answering([firstPage, new Error('www.reddit.com request failed: 500')]).fetchHtml,
            OWNER,
            'comments',
            () => true,
        )
        expect(failed).toMatchObject({ floor: fullnameValue(first[7]), stopped: 'www.reddit.com request failed: 500' })
        expect(failed).not.toHaveProperty('error')
        expect(failed.items.size).toBe(8)
        const limited = await walkProfilePages(
            answering([firstPage, new Error('www.reddit.com request failed: 429')]).fetchHtml,
            OWNER,
            'comments',
            () => true,
        )
        expect(limited).toMatchObject({ status: 429, error: 'www.reddit.com request failed: 429' })
        expect(limited.items.size).toBe(8)
    })

    // Review 2's M7: as the logged-out reader takes a page without a cursor
    // (new.ts addPage), and walkListing an end of the JSON's, so an item older
    // than all the tab shows is covered and read on its own page
    it("takes a later batch that's empty, the small fragment that ends a tab, for the tab's end", async () => {
        const walk = await walkProfilePages(
            answering([firstPage, '<div></div>']).fetchHtml,
            OWNER,
            'comments',
            () => true,
        )
        expect(walk.floor).toBe(0)
        expect(walk.next).toBeNull()
        expect(walk).not.toHaveProperty('stopped')
        expect(walk).not.toHaveProperty('error')
        expect(walk.items.size).toBe(8)
        // The same for a batch walked on from an earlier walk
        const from = { url: 'https://www.reddit.com/svc/next', reader: OWNER_ID }
        const on = await walkProfilePages(
            answering([profileBatch([])]).fetchHtml,
            OWNER,
            'comments',
            () => true,
            1,
            from,
        )
        expect(on).toMatchObject({ floor: 0, next: null })
    })

    it("ends where a later batch has only other people's cards, keeping its floor", async () => {
        const others = profileBatch([profileComment('t1_zzz1', { author: 'someone_else', reader: OWNER_ID })], {
            after: cursor('t1_zzz1'),
        })
        const walk = await walkProfilePages(answering([firstPage, others]).fetchHtml, OWNER, 'comments', () => true)
        expect(walk.floor).toBe(fullnameValue(first[7]))
        expect(walk.stopped).toMatch(/^comments page unreadable/)
        expect(walk.items.size).toBe(8)
    })

    it('ends at a later page it cannot read, and says what it was', async () => {
        const login = '<html><head><title>Log in</title></head><body><form></form></body></html>'
        const walk = await walkProfilePages(answering([firstPage, login]).fetchHtml, OWNER, 'comments', () => true)
        expect(walk.stopped).toMatch(/^comments page unreadable: bytes=\d+/)
        expect(walk).not.toHaveProperty('error')
        expect(walk.items.size).toBe(8)
    })

    it("solves a first page's challenge once, and says what a page it can't read was", async () => {
        const challenge =
            `<html><body><form method="get"><input type="hidden" name="token" value="abc"/>` +
            `<input type="hidden" name="js_challenge" value="1"/></form>` +
            `<script>const solution = await(async e=>e+e)("dbl");</script></body></html>`
        const { asked, fetchHtml } = answering([challenge, firstPage])
        const walk = await walkProfilePages(fetchHtml, OWNER, 'comments', () => false)
        expect(asked).toEqual([FIRST_URL, `${FIRST_URL}&solution=dbldbl&js_challenge=1&token=abc`])
        expect(walk.items.size).toBe(8)
        const login = '<html><head><title>Log in</title></head><body><form></form></body></html>'
        const unread = await walkProfilePages(answering([login]).fetchHtml, OWNER, 'comments', () => true)
        expect(unread.error).toMatch(/^comments page unreadable: bytes=\d+ challenge=0/)
        expect(unread.items.size).toBe(0)
    })

    it("walks old reddit's pages by their next link, 100 at a time", async () => {
        const [a, b, c] = ids('t1_', 3)
        const thing = id =>
            oldComment(id, {
                author: OWNER,
                created: new Date(timeOf(id)).toISOString().replace(/\.\d{3}Z$/, '+00:00'),
            })
        const { asked, fetchHtml } = answering([
            oldPage(oldListing([thing(a), thing(b)], { after: b })),
            oldPage(oldProfilePage([thing(c)])),
        ])
        const walk = await walkProfilePages(fetchHtml, OWNER, 'comments', () => true)
        expect(asked).toEqual([
            FIRST_URL,
            `https://www.reddit.com/user/${OWNER}/comments/?sort=new&limit=100&after=${b}`,
        ])
        expect(walk).toMatchObject({ floor: 0, oldest: timeOf(c), signedIn: true, reader: OLD_READER })
        expect([...walk.items.keys()]).toEqual([a, b, c])
    })
})

// Step 5 reads a tab's first page in one check and its next batch in a later
// one (own-pages.ts): a walk says where it can go on, and goes on from there
// as that walk's later pages, read by its first page's reader
describe('a walk gone on with later', () => {
    const first = ids('t1_', 8)
    const rest = ids('t1_', 4, 8)
    const firstPage = newPage(profileFeed(comments(first), { after: cursor(first[7]) }))

    it("says where the next batch starts when it stops, none at the tab's end, and none where a page ended it", async () => {
        const stopped = await walkProfilePages(answering([firstPage]).fetchHtml, OWNER, 'comments', () => false, 1)
        expect(stopped.next).toBe(batchUrl(first[7]))
        const ended = await walkProfilePages(
            answering([firstPage, profileBatch(comments(rest))]).fetchHtml,
            OWNER,
            'comments',
            () => true,
        )
        expect(ended.next).toBeNull()
        const emptyTab = newPage('<shreddit-feed><div id="empty-feed-content"><p>Nothing yet</p></div></shreddit-feed>')
        const empty = await walkProfilePages(answering([emptyTab]).fetchHtml, OWNER, 'comments', () => true)
        expect(empty.next).toBeNull()
        const failed = await walkProfilePages(
            answering([firstPage, new Error('www.reddit.com request failed: 500')]).fetchHtml,
            OWNER,
            'comments',
            () => true,
        )
        expect(failed).not.toHaveProperty('next')
    })

    it('goes on from there as a later page, read by the first page’s reader', async () => {
        const { asked, fetchHtml } = answering([profileBatch(comments(rest))])
        const walk = await walkProfilePages(fetchHtml, OWNER, 'comments', () => true, 1, {
            url: batchUrl(first[7]),
            reader: OWNER_ID,
        })
        expect(asked).toEqual([batchUrl(first[7])])
        expect([...walk.items.keys()]).toEqual(rest)
        expect(walk).toMatchObject({ floor: 0, reader: OWNER_ID, next: null })
        expect(walk).not.toHaveProperty('signedIn')
        expect(walk).not.toHaveProperty('error')
    })

    it('ends there where another account reads the batch, and takes no challenge for a first page', async () => {
        const other = await walkProfilePages(
            answering([profileBatch(rest.map(id => comment(id, { reader: VIEWER_ID })))]).fetchHtml,
            OWNER,
            'comments',
            () => true,
            1,
            { url: batchUrl(first[7]), reader: OWNER_ID },
        )
        expect(other.items.size).toBe(0)
        expect(other.stopped).toBe('a later page read as another account')
        const challenged = answering([
            '<html><body>js_challenge <script>await(async e=>e+e)("abc")</script></body></html>',
        ])
        const walk = await walkProfilePages(challenged.fetchHtml, OWNER, 'comments', () => true, 1, {
            url: batchUrl(first[7]),
            reader: OWNER_ID,
        })
        expect(challenged.asked).toHaveLength(1)
        expect(walk.stopped).toMatch(/^comments page unreadable: /)
    })
})
