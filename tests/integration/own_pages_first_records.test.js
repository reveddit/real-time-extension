// While Reddit refuses the person's list as JSON, an item is in the checks
// after the one that read its card only through its stored record
// (own-pages.ts readOwnPages), and an older batch's cards are read once. So
// every item whose card a check reads has its record from that check on,
// whatever its lookup said (monitoring.ts checkOwnListOnPages). The seventh
// round's M1 and D: such a comment the lookup said nothing of had no record,
// was never asked about again, and its removal was never told. Whole checks
// on tests/mocks/backup-checks.js's fake Reddit, signed out and with a second
// account; the rule for every item is rule_backup_items_checked.test.js's.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { json, res } from '../mocks/responses.js'
import {
    answering,
    checkAt,
    commentOf,
    DAY,
    MIN,
    refuse,
    setUp,
    tabPage,
    tearDown,
    USER,
    USER_ID,
} from '../mocks/backup-checks.js'
import { postOf, quickReads, setUpTabs, theirs } from '../mocks/backup-tabs.js'
import { REMOVED } from '../../src/src/common'
import { CAPABILITY_REST_KEY } from '../../src/src/news'
import { ownListKey } from '../../src/src/own-pages'
import { addLocalStorageItems, getOldestDateKey } from '../../src/src/storage'
import { profilePost } from '../reddit-markup.js'

// The items each check asks about, by the lookup it makes
const asked = vi.hoisted(() => ({ ids: [] }))
vi.mock('../../src/src/requests', async importOriginal => {
    const real = await importOriginal()
    return {
        ...real,
        lookupItemsByID: (ids, ...rest) => {
            asked.ids = ids
            return real.lookupItemsByID(ids, ...rest)
        },
    }
})

const HOUR = 60 * MIN
// A comment others see, on the comments tab's first page, and one in a
// community the profile shows no one else, past that page's last card, so
// only the tab's older batch, read once at minute 1, has its card
const PUB = 't1_pub1'
const OLD = 't1_old1'
// What OLD's own page shows others, by the minute: 'gate' is Reddit's over-18
// page and 'notree' one that didn't load, which both say nothing of it, and
// 'removed' is its thread without it
const scenario = (own, { created = T0 => T0 - 30 * HOUR, ...rest } = {}) => {
    let start = 0
    return {
        comments: T0 => {
            start = T0
            return [commentOf(PUB, T0 - 20 * HOUR)]
        },
        older: T0 => [
            commentOf(OLD, created(T0), {
                subreddit: 'nsfwx',
                post: 't3_def456',
                shown: false,
                own: t => own((t - start) / MIN),
            }),
        ],
        ...rest,
    }
}

const local = () => __getLocalStorage()
const recordOf = id => local().items_u_alice?.[id]
const changes = () => (__getSyncStorage().changes_u_alice || []).map(change => [change.i, change.g])
const notices = () => (local().notification_log || []).map(({ message }) => message)
const listed = () => local()[ownListKey(USER)].items.map(item => item.name)

// The checks a minute apart from one minute to another: those that asked
// about OLD, and the first after which its removal was told
const run = async (from, to) => {
    const askedAt = []
    let toldAt
    for (let m = from; m <= to; m++) {
        asked.ids = []
        await checkAt(m)
        if (asked.ids.includes(OLD)) askedAt.push(m)
        if (toldAt === undefined && changes().length) toldAt = m
    }
    return { askedAt, toldAt }
}
const minutes = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i)

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
})
afterEach(() => {
    vi.useRealTimers()
    tearDown()
})

describe.each([
    ['signed out', false],
    ['with a second account', true],
])('an older comment whose card is read once, %s', (_, viewer) => {
    it('its page saying nothing at first: its record is its card’s, every check asks about it, and its removal is told once its page is read again', async () => {
        // Two loads that say nothing leave its page unread for 6 hours, so its
        // removal at minute 60 shows only after them
        await setUp({ viewer, ...scenario(m => (m < 60 ? 'notree' : 'removed')) })
        await run(0, 0)
        expect(recordOf(OLD)).toBeUndefined()
        const first = await run(1, 1)
        expect(first.askedAt).toEqual([1])
        const created = Math.floor((Date.now() - 1 * MIN - 30 * HOUR) / 1000)
        expect(recordOf(OLD)).toMatchObject({ t: 'Words', s: 'nsfwx', p: 't3_def456', r: 0, n: 0 })
        expect(Math.abs(recordOf(OLD).c - created)).toBeLessThan(5)
        const { askedAt, toldAt } = await run(2, 420)
        expect(askedAt).toEqual(minutes(2, 420))
        expect(toldAt).toBeGreaterThan(60)
        expect(toldAt).toBeLessThanOrEqual(60 + 6 * 60 + 10)
        expect(changes()).toEqual([[OLD, REMOVED]])
        expect(notices()).toEqual(['Your comment in r/nsfwx was removed.'])
    }, 60000)

    it('its lookup refused in the check that read its card: its record is kept all the same, and its removal told', async () => {
        await setUp({ viewer, ...scenario(() => 'removed') })
        let refused = false
        refuse(kind => refused && /^(public|viewer):/.test(kind))
        await run(0, 0)
        refused = true
        await run(1, 1)
        expect(recordOf(OLD)).toMatchObject({ t: 'Words', s: 'nsfwx', r: 0 })
        expect(changes()).toEqual([])
        refused = false
        // The view that was refused rests half an hour
        const { askedAt, toldAt } = await run(2, 60)
        expect(askedAt).toEqual(minutes(2, 60))
        expect(toldAt).toBeDefined()
        expect(changes()).toEqual([[OLD, REMOVED]])
    }, 60000)

    it('removed before its card was read, told in the check that read it, as before', async () => {
        await setUp({ viewer, ...scenario(() => 'removed') })
        const { toldAt } = await run(0, 3)
        expect(toldAt).toBe(1)
        expect(changes()).toEqual([[OLD, REMOVED]])
        expect(notices()).toEqual(['Your comment in r/nsfwx was removed.'])
        expect(recordOf(OLD)).toMatchObject({ t: 'Words', s: 'nsfwx' })
    }, 60000)

    it('its author deleting it once it has its record: never told, and off the list', async () => {
        await setUp({ viewer, ...scenario(m => (m < 60 ? 'notree' : 'removed')) })
        // Gone from its author's own view of it too
        answering(kind =>
            kind === 'own:item'
                ? res(
                      200,
                      `<html><body><shreddit-comment-tree thingId="${OLD}"><shreddit-comment thingId="${OLD}" author="[deleted]" is-comment-deleted>` +
                          `</shreddit-comment></shreddit-comment-tree></body></html>`,
                      'text/html; charset=utf-8',
                  )
                : undefined,
        )
        await run(0, 420)
        expect(changes()).toEqual([])
        expect(__getSyncStorage().removed_u_alice).toEqual({})
        expect(listed()).toEqual([PUB])
    }, 60000)
})

describe('what its record alone changes', () => {
    it('older than two days, no one having seen it live: its removal, found later, only counts on the badge', async () => {
        await setUp(scenario(m => (m < 60 ? 'notree' : 'removed'), { created: T0 => T0 - 3 * DAY }))
        await run(0, 420)
        expect(changes()).toEqual([[OLD, REMOVED]])
        expect(__getSyncStorage().removed_u_alice[OLD].u).toBe(true)
        expect(notices()).toEqual([])
    }, 60000)

    it('older than two days, seen live by others first: its removal gets a notification, as with the JSON', async () => {
        await setUp(scenario(m => (m < 60 ? 'live' : 'removed'), { created: T0 => T0 - 3 * DAY }))
        await run(0, 420)
        expect(changes()).toEqual([[OLD, REMOVED]])
        expect(notices()).toEqual(['Your comment in r/nsfwx was removed.'])
    }, 60000)

    it('older than anything checked for changes: no record, and no check asks about it but the one that read its card', async () => {
        await setUp(
            scenario(() => 'gate', { local: T0 => ({ [getOldestDateKey(USER, true)]: (T0 - 25 * HOUR) / 1000 }) }),
        )
        const { askedAt } = await run(0, 6)
        expect(askedAt).toEqual([1])
        expect(recordOf(OLD)).toBeUndefined()
        expect(recordOf(PUB)).toBeDefined()
    })

    it('removals off as its card is read: its record is kept, and checks ask about it once they are on', async () => {
        await setUp(scenario(m => (m < 5 ? 'gate' : 'removed')))
        const { options } = __getSyncStorage()
        options.removal_status.track = false
        const off = await run(0, 4)
        // Its record is what puts it in a check, and with removals off none is
        // read for that, as before
        expect(off.askedAt).toEqual([1])
        expect(recordOf(OLD)).toMatchObject({ t: 'Words', s: 'nsfwx' })
        options.removal_status.track = true
        expect((await run(5, 8)).askedAt).toEqual([5, 6, 7, 8])
    })
})

describe('a check that reads a card and then stops', () => {
    const HTML = 'text/html; charset=utf-8'
    const SIGNED_OUT =
        `<html><body><shreddit-app routeName="profile_posts">` +
        `<shreddit-feed><div id="empty-feed-content">nothing yet</div></shreddit-feed></shreddit-app></body></html>`
    // The posts tab, read after the comments tab, which had PUB's card
    const STOPS = [
        ['Reddit saying it reads too much', () => res(429, 'Too Many Requests', HTML)],
        ['the posts tab read signed out', () => res(200, SIGNED_OUT, HTML)],
        [
            'the posts tab read as another account',
            () => res(200, tabPage([], { reader: 't2_carol1', name: 'carol' }), HTML),
        ],
    ]
    it.each(STOPS)('%s: the card’s item has its record, though nothing was checked', async (_, answer) => {
        await setUp(scenario(() => 'gate'))
        answering(kind => (kind === 'own:submitted' ? answer() : undefined))
        asked.ids = []
        const made = await checkAt(0)
        expect(made).toEqual(expect.arrayContaining(['own:comments', 'own:submitted']))
        expect(asked.ids).toEqual([])
        expect(recordOf(PUB)).toMatchObject({ t: 'Words', s: 'pics', r: 0 })
    })
})

// The JSON's list gives names and no words, and an item on it may never have
// had a record, as when others' views were refused while the JSON answered
describe('an item only the JSON’s list gave', () => {
    beforeEach(quickReads)
    afterEach(() => vi.unstubAllGlobals())
    // Two pages of comments, a post past its tab's first page, and one on it
    const LAST = 't1_a01'
    const POSTS = ['t3_b99', 't3_a01']
    const HOURS = 3600 * 1000
    const known = {
        comments: T0 =>
            Array.from({ length: 30 }, (_, i) => commentOf(i === 29 ? LAST : `t1_b${99 - i}`, T0 - (i + 1) * HOURS)),
        posts: T0 =>
            Array.from({ length: 30 }, (_, i) =>
                postOf(i === 29 ? POSTS[1] : i ? `t3_b${99 - i}` : POSTS[0], T0 - (i + 1.5) * HOURS),
            ),
    }
    const onList = T0 => ({
        [ownListKey(USER)]: {
            id: USER_ID,
            items: [...known.comments(T0), ...known.posts(T0)]
                .sort((a, b) => b.created - a.created)
                .map(({ id, created, post }) => ({
                    name: id,
                    created_utc: Math.floor(created / 1000),
                    permalink: `/r/pics/comments/${post.slice(3)}/a_title/${id.startsWith('t1_') ? `${id.slice(3)}/` : ''}`,
                })),
        },
    })

    it('has its record once its tab’s first page is read, with its card’s words if that shows it, else with none', async () => {
        await setUpTabs({ ...known, local: onList })
        await checkAt(0)
        expect(Object.keys(local().items_u_alice)).toHaveLength(60)
        const hours = id => Math.round((Date.now() / 1000 - recordOf(id).c) / 3600)
        expect(recordOf(LAST)).toMatchObject({ t: '', p: 't3_abc123', s: 'pics', n: 0, r: 0 })
        expect(hours(LAST)).toBe(30)
        expect(recordOf(POSTS[1])).toMatchObject({ t: '', s: 'pics', n: 0, r: 0 })
        expect(recordOf('t1_b99')).toMatchObject({ t: 'Words' })
        expect(recordOf(POSTS[0])).toMatchObject({ t: 'A post of theirs' })
        asked.ids = []
        await checkAt(1)
        expect(asked.ids).toHaveLength(60)
        expect(changes()).toEqual([])
    })

    it('has none from a tab not read yet, so a post on its first page gets its title a check later', async () => {
        // An older post's own page is due as both tabs are, so one tab waits
        const old = { ...known, posts: T0 => [...known.posts(T0), postOf('t3_a00', T0 - 4 * DAY)] }
        await setUpTabs({ ...old, local: onList })
        local()[ownListKey(USER)].items.push({
            name: 't3_a00',
            created_utc: Math.floor((Date.now() - 4 * DAY) / 1000),
            permalink: '/r/pics/comments/a00/a_title/',
        })
        const made = await checkAt(0)
        expect(made.filter(kind => kind.startsWith('own:'))).toEqual(['own:comments', 'own:item'])
        expect(recordOf(POSTS[0])).toBeUndefined()
        expect(recordOf(LAST)).toMatchObject({ t: '' })
        expect(await checkAt(1)).toContain('own:submitted')
        expect(recordOf(POSTS[0])).toMatchObject({ t: 'A post of theirs' })
    })

    it.each([
        ['a comment', 't1_b99', { t: 'Words' }],
        ['a post', POSTS[0], { t: 'Its title', b: 'What it says' }],
    ])('takes its words from %s’s card, where its record has none, as its removal is told', async (_, id, words) => {
        const wordless = T0 => ({ t: '', o: 1, c: Math.floor(T0 / 1000) - 3600, n: 0, r: 9, p: 't3_abc123', s: 'pics' })
        // Its own tab's read is due, and the other's isn't
        const read = T0 => kind => ({ at: id.startsWith(kind) ? 0 : T0 - MIN })
        const tabs = T0 => ({ user: USER, comments: read(T0)('t1_'), submitted: read(T0)('t3_') })
        await setUpTabs({
            ...known,
            local: T0 => ({ ...onList(T0), items_u_alice: { [id]: wordless(T0) }, own_pages: tabs(T0) }),
        })
        for (const item of [...theirs.comments, ...theirs.posts]) {
            if (item.id === id) Object.assign(item, { shown: false, own: 'removed' })
        }
        const card = profilePost(POSTS[0], {
            author: USER,
            created: new Date(Date.now() - 1.5 * HOURS).toISOString(),
            subreddit: 'pics',
            postTitle: 'Its title',
            text: 'What it says',
            attributes: `author-id="${USER_ID}" user-id="${USER_ID}" post-type="text"`,
        })
        answering(kind =>
            kind === 'own:submitted'
                ? res(200, tabPage([card], { route: 'profile_posts' }), 'text/html; charset=utf-8')
                : undefined,
        )
        await checkAt(0)
        expect(changes()).toEqual([[id, REMOVED]])
        expect(recordOf(id)).toMatchObject(words)
    })
})

describe('what is kept already', () => {
    it('a record saved while the pages were read stays as it is, its counts and its words', async () => {
        await setUp(scenario(() => 'gate'))
        await run(0, 0)
        const mine = { t: 'what they wrote', o: 1, c: 2, n: 0, r: 2, p: 't3_def456', s: 'nsfwx' }
        answering(kind => {
            // Another check saving it as this one reads the batch
            if (kind === 'own:batch') addLocalStorageItems({ [OLD]: mine }, USER, true)
            return undefined
        })
        // Nothing of it in this check's lookup but its page saying nothing
        await run(1, 1)
        expect(recordOf(OLD)).toEqual(mine)
    })

    it('told of in another browser, whose lists this one shares, and approved since: its words are its card’s', async () => {
        await setUp(scenario(() => 'live'))
        __getSyncStorage().removed_u_alice = { [OLD]: { c: Math.floor(Date.now() / 1000) - 30 * 3600, u: false } }
        await run(0, 6)
        expect(changes().map(([id]) => id)).toEqual([OLD])
        expect(__getSyncStorage().removed_u_alice).toEqual({})
        expect(recordOf(OLD)).toMatchObject({ t: 'Words', s: 'nsfwx' })
    })

    it('storage refusing the first records stops no check: the item is asked about in the check that read its card', async () => {
        await setUp(scenario(() => 'removed'))
        await run(0, 0)
        const { set } = browserMock.storage.local
        const refusals = vi.spyOn(browserMock.storage.local, 'set').mockImplementation(async (items, ...rest) => {
            if ('items_u_alice' in items) throw new Error('quota')
            return set.call(browserMock.storage.local, items, ...rest)
        })
        const { toldAt } = await run(1, 1)
        refusals.mockRestore()
        expect(toldAt).toBe(1)
        expect(changes()).toEqual([[OLD, REMOVED]])
    })

    it('while Reddit answers the JSON, a comment a check says nothing of still gets no record', async () => {
        const item = (name, created, extra) => ({
            name,
            author: USER,
            author_fullname: 't2_alice1',
            created_utc: Math.floor(created / 1000),
            permalink: `/r/pics/comments/abc123/a_title/${name.slice(3)}/`,
            body: 'words',
            link_id: 't3_abc123',
            subreddit: 'pics',
            ...extra,
        })
        await setUp(scenario(() => 'gate', { local: () => ({ [CAPABILITY_REST_KEY]: {}, own_list_refusals: null }) }))
        const T = Date.now()
        answering(kind => {
            if (kind === 'login') return json(200, { data: { name: USER } })
            if (kind !== 'json') return undefined
            const children = [item(PUB, T - 20 * HOUR), item(OLD, T - 30 * HOUR)].map(data => ({ kind: 't1', data }))
            return json(200, { kind: 'Listing', data: { after: null, children } })
        })
        const { askedAt } = await run(0, 5)
        expect(askedAt).toEqual(minutes(0, 5))
        expect(recordOf(PUB)).toBeDefined()
        expect(recordOf(OLD)).toBeUndefined()
        expect(changes()).toEqual([])
    })
})
