// History shows what a removed comment or post said, and its ID only where
// nothing the checks read gave its words. While Reddit refuses the person's
// list as JSON, an item known from that list's last answer alone, which keeps
// no words, has a record without any unless its tab's first page shows its card
// (own-pages.ts). Its removal was told all the same, and History had only its ID
// from then on, even once Reddit answered the JSON again. Its words come from
// what a check reads anyway, so with no request more: its own page, which tells
// a removal from its author's deletion, a card of it shown later, or the JSON.
// And words a record has stay in it when Reddit takes them down itself, and its
// JSON gives their author its notice in their place.
// Whole checks on tests/mocks/backup-tabs.js's fake Reddit, signed out and with
// a second account.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { res } from '../mocks/responses.js'
import { answering, checkAt, commentOf, DAY, MIN, refuse, tearDown, USER, USER_ID } from '../mocks/backup-checks.js'
import { postOf, quickReads, setUpTabs, theirs } from '../mocks/backup-tabs.js'
import { APPROVED, ChangeForStorage, LOCKED, REMOVED } from '../../src/src/common'
import { toRow } from '../../src/src/history-rows'
import { CAPABILITY_REST_KEY } from '../../src/src/news'
import { ownListKey } from '../../src/src/own-pages'
import { wordsOnPage } from '../../src/src/parse_html/profile-cards'
import { addLocalStorageItems } from '../../src/src/storage'
import { comment, commentPage, oldComment, oldPost, oldThread, postElement, slottedComment } from '../reddit-markup.js'

// A removal is told at its third missing check here, where the extension takes 3
// to 5, by chance as it starts (monitoring.ts)
vi.hoisted(() => (Math.random = () => 0.1))

const HOUR = 60 * MIN
// 30 comments and 30 posts, a page of each tab showing 25: the last of each,
// whose cards no page shows, and a post older than two days, whose own page is
// read in its turn, once an hour
const COMMENT = 't1_a01'
const POST = 't3_a02'
const OLDER = 't3_a00'
const known = {
    comments: T0 =>
        Array.from({ length: 30 }, (_, i) => commentOf(i === 29 ? COMMENT : `t1_b${99 - i}`, T0 - (i + 1) * HOUR)),
    posts: T0 => Array.from({ length: 30 }, (_, i) => postOf(i === 29 ? POST : `t3_b${99 - i}`, T0 - (i + 1.5) * HOUR)),
}
const withOlder = { ...known, posts: T0 => [...known.posts(T0), postOf(OLDER, T0 - 4 * DAY)] }
// Their list as the JSON's last answer left it: each item's name, time and link
const setUpListed = async ({ comments, posts, local = () => ({}), ...rest } = {}) => {
    const items = { comments: comments || known.comments, posts: posts || known.posts }
    const listed = ({ id, created, post }) => ({
        name: id,
        created_utc: Math.floor(created / 1000),
        permalink: `/r/pics/comments/${post.slice(3)}/a_title/${id.startsWith('t1_') ? `${id.slice(3)}/` : ''}`,
    })
    await setUpTabs({
        ...rest,
        ...items,
        local: T0 => ({
            [ownListKey(USER)]: {
                id: USER_ID,
                items: [...items.comments(T0), ...items.posts(T0)].sort((a, b) => b.created - a.created).map(listed),
            },
            ...local(T0),
        }),
    })
}

const recordOf = id => __getLocalStorage().items_u_alice?.[id]
const changes = () => (__getSyncStorage().changes_u_alice || []).map(change => [change.i, change.g])
// What History shows of an item's last change: a comment's words or a post's
// title, and a post's own text
const inHistory = id => {
    const change = __getSyncStorage().changes_u_alice.findLast(({ i }) => i === id)
    const { text, body } = toRow(
        Object.assign(new ChangeForStorage({ object: change }), { user: USER }),
        __getLocalStorage(),
    )
    return body ? [text, body] : [text]
}
const remove = (...ids) => {
    for (const item of [...theirs.comments, ...theirs.posts]) {
        if (ids.includes(item.id)) Object.assign(item, { shown: false, own: 'removed' })
    }
}

const html = body => res(200, body, 'text/html; charset=utf-8')
// As Reddit serves it: a page read back from a tab has its attributes in small letters
const newPage = body =>
    `<!DOCTYPE html><html><body><shreddit-app>${body.replaceAll('thingid=', 'thingId=')}</shreddit-app></body></html>`
// As www sends it to an account set to old reddit
const oldPage = body =>
    `<!doctype html><html><head><script>r.setup({"logged": "${USER}", "user_id": ${parseInt(USER_ID.slice(3), 36)}})</script>` +
    `</head><body>${body}</body></html>`
const commentIn = options => newPage(commentPage(COMMENT, { author: USER, ...options }))
const postIn = options => newPage(postElement(POST, { author: USER, ...options }))
const oldCommentIn = options =>
    oldPage(oldThread([oldComment(COMMENT, { author: USER, ...options })], { title: 'The post’s title' }))
const oldPostIn = options => oldPage(oldThread([], { postThing: oldPost(POST, { author: USER, ...options }) }))
// The items' own pages, as their login reads them
const ownPages = pages =>
    answering((kind, url) => {
        const id = kind === 'own:item' && Object.keys(pages).find(name => url.includes(`/${name.slice(3)}/`))
        return id ? (typeof pages[id] === 'function' ? pages[id]() : html(pages[id])) : undefined
    })

// Checks a minute apart from one minute to another, or till the items' removals
// are told: the reads of an item's own page with their login, by the minute,
// and the last minute checked. Never more than two reads with it a check.
const run = async (from, to, ...told) => {
    const read = []
    let m = from
    for (; m <= to; m++) {
        const own = (await checkAt(m)).filter(kind => kind.startsWith('own:'))
        expect(own.length, `reads by their login at minute ${m}`).toBeLessThanOrEqual(2)
        for (const kind of own) if (kind === 'own:item') read.push(m)
        if (told.length && told.every(id => changes().some(([name]) => name === id))) break
    }
    return { read, last: Math.min(m, to) }
}
// Reddit answers their JSON again
const jsonBack = () => {
    theirs.json = true
    delete __getLocalStorage()[CAPABILITY_REST_KEY].own_json
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    quickReads()
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    tearDown()
})

const PAGES = [
    [
        'a comment',
        COMMENT,
        commentIn({ text: 'It&#39;s what they wrote &amp; meant' }),
        ["It's what they wrote & meant"],
    ],
    ['a post', POST, postIn({ postTitle: 'What they asked', text: '<p>And why</p>' }), ['What they asked', 'And why']],
    ['a comment in old reddit’s markup', COMMENT, oldCommentIn({ text: 'What they wrote' }), ['What they wrote']],
    ['a post in old reddit’s markup', POST, oldPostIn({ title: 'What they asked' }), ['What they asked']],
]
describe.each([
    ['signed out', false],
    ['with a second account', true],
])('%s, the removal of an item the JSON’s list alone gave', (_, viewer) => {
    it.each(PAGES)('%s: History has its words from its own page, read once as before', async (__, id, page, words) => {
        await setUpListed({ viewer })
        ownPages({ [id]: page })
        await run(0, 1)
        expect(recordOf(id)).toMatchObject({ t: '', r: 0 })
        remove(id)
        const { read } = await run(2, 90, id)
        expect(changes()).toEqual([[id, REMOVED]])
        expect(read).toHaveLength(1)
        expect(inHistory(id)).toEqual(words)
    })

    it('its lookup refused in the check that read its page: its words are kept for when it’s told', async () => {
        await setUpListed({ viewer })
        ownPages({ [COMMENT]: commentIn({ text: 'What they wrote' }) })
        let refused = false
        let done = false
        answering(kind => {
            refused ||= !done && kind === 'own:item'
            return undefined
        })
        refuse(kind => refused && /^(public|viewer):/.test(kind))
        await run(0, 1)
        remove(COMMENT)
        for (let m = 2; !done && m < 90; m++) {
            await checkAt(m)
            if (refused) [refused, done] = [false, true]
        }
        expect(recordOf(COMMENT)).toMatchObject({ t: 'What they wrote' })
        expect(changes()).toEqual([])
        await run(90, 240, COMMENT)
        expect(inHistory(COMMENT)).toEqual(['What they wrote'])
    })
})

// Two removals being counted already, both tabs read a minute ago, so the next
// check reads the items' own pages, the comment's first
const counted = T0 => {
    const record = { t: '', o: 1, c: Math.floor((T0 - 30 * HOUR) / 1000), n: 0, r: 1, s: 'pics' }
    const read = { at: T0 - MIN }
    return {
        items_u_alice: { [COMMENT]: { ...record, p: 't3_abc123' }, [POST]: record },
        own_pages: { user: USER, comments: read, submitted: read },
    }
}
describe('what a check reads and then can’t go on with', () => {
    it('a 429 on the read after its page: its words are kept', async () => {
        await setUpListed({ local: counted })
        remove(COMMENT, POST)
        const answers = [res(429, 'Too Many Requests', 'text/html; charset=utf-8')]
        ownPages({
            [COMMENT]: commentIn({ text: 'What they wrote' }),
            [POST]: () => answers.shift() || html(postIn({ postTitle: 'What they asked' })),
        })
        expect(await checkAt(0)).toEqual(['own:item', 'own:item'])
        expect([recordOf(COMMENT), recordOf(POST)]).toMatchObject([
            { t: 'What they wrote', r: 1 },
            { t: '', r: 1 },
        ])
        const { read } = await run(1, 60, COMMENT, POST)
        expect(read).toEqual([1])
        expect([inHistory(COMMENT), inHistory(POST)]).toEqual([['What they wrote'], ['What they asked']])
    })

    it('another check counting it meanwhile: its counts stay, and it has its words', async () => {
        await setUpListed()
        const saved = []
        ownPages({
            [COMMENT]: () => {
                const mine = { ...recordOf(COMMENT), r: 2, o: 5 }
                saved.push(addLocalStorageItems({ [COMMENT]: mine }, USER, true))
                return html(commentIn({ text: 'What they wrote' }))
            },
        })
        // Others' views say nothing from then on, so this check counts nothing
        refuse(kind => saved.length > 0 && /^public:/.test(kind))
        await run(0, 1)
        remove(COMMENT)
        for (let m = 2; !saved.length && m < 90; m++) await checkAt(m)
        await Promise.all(saved)
        expect(recordOf(COMMENT)).toMatchObject({ t: 'What they wrote', r: 2, o: 5 })
    })
})

describe('an item whose record has no words gets them from', () => {
    it('its card, once a page shows it', async () => {
        await setUpListed()
        await run(0, 1)
        expect([recordOf(COMMENT).t, recordOf(POST).t]).toEqual(['', ''])
        // Newer ones deleted, so each is on its tab's first page
        theirs.comments.splice(0, 10)
        theirs.posts.splice(0, 10)
        await run(2, 8)
        expect([recordOf(COMMENT).t, recordOf(POST).t]).toEqual(['Words', 'A post of theirs'])
    })

    it('its own page, read before its tab’s first page is', async () => {
        // It takes the posts tab's turn, both tabs being due
        await setUpListed({ local: T0 => ({ items_u_alice: { [POST]: counted(T0).items_u_alice[POST] } }) })
        remove(POST)
        const made = await checkAt(0)
        expect(made.filter(kind => kind.startsWith('own:'))).toEqual(['own:comments', 'own:item'])
        expect(recordOf(POST)).toMatchObject({ t: 'A post of theirs', r: 2 })
    })

    it('an older post’s own page, in its hourly turn', async () => {
        await setUpListed(withOlder)
        // Read before its tab is, so before it has a record, then an hour later
        expect((await run(0, 59)).read).toEqual([0])
        expect(recordOf(OLDER)).toMatchObject({ t: '', r: 0 })
        expect((await run(60, 60)).read).toEqual([60])
        expect(recordOf(OLDER)).toMatchObject({ t: 'A post of theirs', r: 0 })
    })

    it('the JSON, once Reddit answers it again, its removal told or not', async () => {
        await setUpListed()
        // A picture alone, so its page has no words either
        ownPages({ [COMMENT]: commentIn({ html: '<p><img src="https://i.redd.it/a.png"></p>' }) })
        await run(0, 1)
        remove(COMMENT)
        const { last } = await run(2, 90, COMMENT)
        expect(inHistory(COMMENT)).toEqual([COMMENT])
        expect(recordOf(POST).t).toBe('')
        const before = recordOf(COMMENT)
        jsonBack()
        await run(last + 1, last + 1)
        expect(recordOf(COMMENT)).toEqual({ ...before, t: 'Words' })
        expect(inHistory(COMMENT)).toEqual(['Words'])
        expect(recordOf(POST).t).toBe('A post of theirs')
        expect(changes()).toEqual([[COMMENT, REMOVED]])
    })
})

// Reddit's JSON of three comments it took down itself, their authors kept
// (u/spez's thread, 2026-10-29), and of a post, whose title it replaced and whose
// text its pages give as "[removed]" (r/AskHistorians, 2026-12-04). Read by
// another account: that their author gets the same is one person's account.
describe('Reddit takes the words down itself and gives its notice in their place', () => {
    const NOTICE = '[ Removed by Reddit ]'
    const LONGER = '[ Removed by Reddit on account of violating the [content policy](/help/contentpolicy). ]'
    const IN_GERMAN = '[ Von Reddit entfernt ]'
    const TAKEN = { body: NOTICE, removal_reason: 'legal' }
    const few = {
        json: true,
        comments: T0 => [commentOf('t1_b01', T0 - HOUR), commentOf(COMMENT, T0 - 2 * HOUR)],
        posts: T0 => [
            postOf(POST, T0 - 3 * HOUR, { subreddit: 'news' }),
            postOf('t3_b02', T0 - 4 * HOUR, { subreddit: 'news' }),
        ],
    }
    const item = id => [...theirs.comments, ...theirs.posts].find(item => item.id === id)
    const gone = { shown: false, own: 'removed' }
    // Their words kept as the JSON first gives them, then what Reddit makes of
    // the item, till that's told
    const after = async (id, change, { fields, locks = true, ...rest } = {}) => {
        await setUpTabs({ ...few, ...rest })
        __getSyncStorage().options.lock_status.track = locks
        item(id).fields = fields
        await run(0, 2)
        Object.assign(item(id), change)
        return (await run(3, 90, id)).last
    }

    it.each([
        [
            'a comment, which a second account sees taken down',
            COMMENT,
            { fields: TAKEN },
            { viewer: 'json' },
            ['Words'],
        ],
        ['a comment moderators had removed', COMMENT, { ...gone, fields: TAKEN }, {}, ['Words']],
        ['a comment, the notice giving a reason', COMMENT, { ...gone, fields: { body: LONGER } }, {}, ['Words']],
        // As a browser in another language may get it, its brackets escaped
        ['a comment, the notice in German', COMMENT, { fields: { ...TAKEN, body: IN_GERMAN } }, {}, ['Words']],
        [
            'a comment, the notice in German, its brackets escaped',
            COMMENT,
            { fields: { ...TAKEN, body: String.raw`\[ Von Reddit entfernt \]` } },
            {},
            ['Words'],
        ],
        [
            'a post, its title and text in German',
            POST,
            { ...gone, fields: { title: IN_GERMAN, selftext: '[entfernt]', removal_reason: 'legal' } },
            { fields: { selftext: 'And why' } },
            ['A post of theirs', 'And why'],
        ],
        [
            'a post, its text alone in German',
            POST,
            { ...gone, fields: { selftext: IN_GERMAN, removal_reason: 'legal' } },
            { fields: { selftext: 'And why' } },
            ['A post of theirs', 'And why'],
        ],
        [
            'a post, its title and text',
            POST,
            { ...gone, fields: { title: NOTICE, selftext: '[removed]' } },
            { fields: { selftext: 'And why' } },
            ['A post of theirs', 'And why'],
        ],
        [
            'a post, its title, with no text left',
            POST,
            { ...gone, fields: { title: NOTICE, selftext: '' } },
            { fields: { selftext: 'And why' } },
            ['A post of theirs', 'And why'],
        ],
        [
            'a post, its text alone',
            POST,
            { ...gone, fields: { selftext: LONGER } },
            { fields: { selftext: 'And why' } },
            ['A post of theirs', 'And why'],
        ],
        [
            'a post that had no text',
            POST,
            { ...gone, fields: { title: NOTICE, selftext: '[removed]' } },
            {},
            ['A post of theirs'],
        ],
        [
            'a post whose title the moderators’ removal replaced, its text edited since',
            POST,
            { ...gone, fields: { title: '[ Removed by moderator ]', selftext: 'And why, in short' } },
            { fields: { selftext: 'And why' } },
            ['A post of theirs', 'And why, in short'],
        ],
    ])('%s: History keeps the words it had', async (_, id, change, options, words) => {
        await after(id, change, options)
        expect(changes()).toEqual([[id, REMOVED]])
        expect(inHistory(id)).toEqual(words)
    })

    // Their JSON without Reddit's mark, which would tell the removal too
    it('a lock alone told then: History keeps the words it had', async () => {
        await after(COMMENT, { locked: true, fields: { body: NOTICE } })
        expect(changes()).toEqual([[COMMENT, LOCKED]])
        expect(inHistory(COMMENT)).toEqual(['Words'])
    })

    it('a removal and a lock told together: History keeps the words it had', async () => {
        await after(COMMENT, { ...gone, locked: true, fields: TAKEN })
        expect(changes()).toEqual([
            [COMMENT, REMOVED],
            [COMMENT, LOCKED],
        ])
        expect(inHistory(COMMENT)).toEqual(['Words'])
    })

    it('Reddit puts it back up: History has its words as they are then', async () => {
        const last = await after(COMMENT, { ...gone, fields: TAKEN })
        Object.assign(item(COMMENT), { shown: true, own: 'live', fields: { body: 'Words, put another way' } })
        for (let m = last + 1; changes().length < 2 && m < last + 200; m++) await checkAt(m)
        expect(changes()).toEqual([
            [COMMENT, REMOVED],
            [COMMENT, APPROVED],
        ])
        expect(inHistory(COMMENT)).toEqual(['Words, put another way'])
    })

    it.each([
        ['other words', { body: 'Other words' }, ['Other words']],
        ['nothing but “[deleted]”', { body: '[deleted]' }, ['[deleted]']],
        ['words in brackets, on an item without Reddit’s mark', { body: '[ see below ]' }, ['[ see below ]']],
        ['other words, on one with it', { ...TAKEN, body: 'Other words [1]' }, ['Other words [1]']],
    ])('their author’s own edit leaves %s: History has it as it is', async (_, fields, words) => {
        await after(COMMENT, { ...gone, fields })
        expect(changes()).toEqual([[COMMENT, REMOVED]])
        expect(inHistory(COMMENT)).toEqual(words)
    })

    it('its author’s edit takes a post’s text away: History has its title alone', async () => {
        await after(POST, { ...gone, fields: { selftext: '' } }, { fields: { selftext: 'And why' } })
        expect(changes()).toEqual([[POST, REMOVED]])
        expect(inHistory(POST)).toEqual(['A post of theirs'])
    })

    // Its record follows its author's edits till History shows it
    it.each([
        ['a comment', COMMENT, {}, { body: 'Other words' }, TAKEN, ['Other words']],
        ['a comment, all its words', COMMENT, {}, { body: '[deleted]' }, TAKEN, ['[deleted]']],
        [
            'a post',
            POST,
            { selftext: 'And why' },
            { selftext: 'And why, in short' },
            { title: NOTICE, selftext: '[removed]' },
            ['A post of theirs', 'And why, in short'],
        ],
        [
            'a post, its text away',
            POST,
            { selftext: 'And why' },
            { selftext: '' },
            { title: NOTICE, selftext: '' },
            ['A post of theirs'],
        ],
    ])('its author had edited %s: History has its words as last edited', async (_, id, first, edit, notice, words) => {
        await setUpTabs(few)
        item(id).fields = first
        await run(0, 2)
        const { t: _was, b: _text, ...counts } = recordOf(id)
        item(id).fields = edit
        await run(3, 3)
        expect(recordOf(id)).toMatchObject({ ...counts, t: words[0] })
        Object.assign(item(id), { ...gone, fields: notice })
        await run(4, 90, id)
        expect(changes()).toEqual([[id, REMOVED]])
        expect(inHistory(id)).toEqual(words)
    })
    it('its author edits it as it’s removed: that check has its new words, and counts it', async () => {
        await setUpTabs(few)
        await run(0, 2)
        Object.assign(item(COMMENT), { ...gone, fields: { body: 'Other words' } })
        await run(3, 3)
        expect(recordOf(COMMENT)).toMatchObject({ t: 'Other words', r: 1 })
    })
    it.each([
        ['the JSON gives none', () => (item(COMMENT).fields = { body: '' })],
        ['Reddit refuses the JSON, so they come from its record', () => (theirs.json = false)],
    ])('no edit, as %s: its record keeps its words', async (_, change) => {
        await setUpTabs(few)
        // As its author typed them: What **they** wrote &amp; meant
        item(COMMENT).fields = { body: 'What **they** wrote &amp;amp; meant' }
        await run(0, 2)
        const before = recordOf(COMMENT)
        expect(before.t).toBe('What **they** wrote &amp; meant')
        change()
        await run(3, 60)
        expect(!!__getLocalStorage().own_list_on_pages).toBe(!theirs.json)
        expect(recordOf(COMMENT)).toEqual(before)
    })
    it('its author edits it once it’s told: History has its words as they were', async () => {
        const last = await after(COMMENT, gone)
        item(COMMENT).fields = { body: 'Other words' }
        await run(last + 1, last + 10)
        expect(inHistory(COMMENT)).toEqual(['Words'])
    })

    // The notice says more than an ID
    it.each([
        ['a comment first seen with the notice', COMMENT, gone, { fields: TAKEN }, [NOTICE]],
        [
            'a comment first seen already removed, locks not followed',
            COMMENT,
            {},
            {
                fields: TAKEN,
                locks: false,
                comments: T0 => [commentOf(COMMENT, T0 - HOUR, { ...gone, posted: T0 + 3 * MIN })],
            },
            [NOTICE],
        ],
        [
            'a post whose text no check had seen',
            POST,
            { ...gone, fields: { selftext: NOTICE } },
            {},
            ['A post of theirs', NOTICE],
        ],
    ])('%s: History has the notice', async (_, id, change, options, words) => {
        await after(id, change, options)
        expect(changes()).toEqual([[id, REMOVED]])
        expect(inHistory(id)).toEqual(words)
    })

    it('an item History has only the ID of: it has the notice, once Reddit answers the JSON with it', async () => {
        await setUpListed()
        ownPages({ [COMMENT]: commentIn({ kind: 'reddit' }) })
        await run(0, 1)
        remove(COMMENT)
        const { last } = await run(2, 90, COMMENT)
        expect(inHistory(COMMENT)).toEqual([COMMENT])
        item(COMMENT).fields = TAKEN
        jsonBack()
        await run(last + 1, last + 1)
        expect(inHistory(COMMENT)).toEqual([NOTICE])
    })
})

describe('no other words', () => {
    it('a check that gives a record none, and one whose records have theirs, save no record', async () => {
        await setUpListed()
        await run(0, 1)
        const save = vi.spyOn(browserMock.storage.local, 'set')
        const saves = () => save.mock.calls.filter(([items]) => 'items_u_alice' in items)
        await run(2, 6)
        expect([recordOf(COMMENT).t, recordOf('t1_b99').t]).toEqual(['', 'Words'])
        expect(saves()).toHaveLength(0)
        // Once for the two that lacked them, as the JSON gives them
        jsonBack()
        await run(7, 9)
        expect([recordOf(COMMENT).t, recordOf(POST).t]).toEqual(['Words', 'A post of theirs'])
        expect(saves()).toHaveLength(1)
    })

    it('a record that has the words Reddit’s JSON gave keeps them, with their markdown', async () => {
        // Counted twice, so the check that reads its page tells its removal too,
        // which rebuilds its record
        const mine = T0 => ({ ...counted(T0).items_u_alice[COMMENT], t: 'What **they** wrote', r: 2 })
        await setUpListed({ local: T0 => ({ ...counted(T0), items_u_alice: { [COMMENT]: mine(T0) } }) })
        ownPages({ [COMMENT]: commentIn({ text: 'What they wrote' }) })
        remove(COMMENT)
        expect((await run(0, 0)).read).toEqual([0])
        expect(changes()).toEqual([[COMMENT, REMOVED]])
        expect(inHistory(COMMENT)).toEqual(['What **they** wrote'])
    })

    const REPLY = { author: 'someone', text: 'Not this one' }
    const oldReplied = oldComment(COMMENT, { replies: oldComment('t1_x1', REPLY) })
    const NONE = [
        ['words its author’s edit erased', commentIn({ text: '[deleted]' })],
        ['Reddit’s notice in their place', commentIn({ kind: 'reddit' })],
        ['Reddit’s stand-in, in old reddit’s markup', oldCommentIn({ kind: 'reddit' })],
        ['a post’s title replaced by the moderators’', postIn({ postTitle: '[ Removed by moderator ]' })],
        ['another comment alone', newPage(commentPage('t1_x1', { author: USER, text: 'Not this one' }))],
        ['no comment', newPage('')],
        [
            'a reply, in old reddit’s markup, the comment’s own box empty',
            oldPage(oldThread([oldReplied.replace('<div class="md"><p>Words</p></div>', '')])),
        ],
        [
            'a reply, in old reddit’s markup, the comment’s own box missing',
            oldPage(oldThread([oldReplied.replace(/<form[\s\S]*?<\/form>/, '')])),
        ],
    ]
    it.each(NONE)('%s: none are taken from its page', (_, page) => {
        expect([wordsOnPage(page, COMMENT), wordsOnPage(page, POST)]).toEqual([undefined, undefined])
    })

    it('a post beside another: its own alone', () => {
        const [other, own] = ['t3_x1', POST].map(id => postElement(id, { postTitle: `The title of ${id}` }))
        expect(wordsOnPage(newPage(other + own), POST)).toMatchObject({ title: `The title of ${POST}` })
    })
    const OWN = [
        ['with a reply under it', newPage(comment(COMMENT, { replies: comment('t1_x1', REPLY) }))],
        ['under another’s', newPage(comment('t1_x1', { ...REPLY, replies: comment(COMMENT) }))],
        ['in the markup of 2025', newPage(slottedComment(COMMENT, { replyBox: true }))],
        ['with a reply under it, in old reddit’s markup', oldPage(oldThread([oldReplied]))],
    ]
    it.each(OWN)('a comment %s: its own alone', (_, page) => {
        expect(wordsOnPage(page, COMMENT)).toMatchObject({ body: 'Words' })
    })
})
