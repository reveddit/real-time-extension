// The person deletes everything they posted, so their list comes back empty
// for good (own-pages.ts deletedEverything, the seventh round's M2). While
// Reddit's JSON works, an empty list after one with items counts as a refusal,
// as Reddit may be hiding it, unless their own pages say so too: each tab read
// as them, and ending with nothing on it. Then the check is a good one, the
// remembered list empties, and nothing is told or warned of. The pages are
// asked once, not at every check. On the pages, what a tab's first page ends
// above isn't looked up until a second read, 5 minutes on, decides: deleted,
// it would look removed, or the whole profile shadowbanned.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { blockPage, json, res } from '../mocks/responses.js'
import { getDiagEntries } from '../mocks/diag-entries.js'
import {
    answering,
    checkAt,
    commentOf,
    DAY,
    endedBackoff,
    MIN,
    refuse,
    requests,
    tabPage,
    tearDown,
    USER,
} from '../mocks/backup-checks.js'
import { postOf, setUpTabs, theirs } from '../mocks/backup-tabs.js'
import { oldComment, oldProfilePage } from '../reddit-markup.js'
import { checkForChanges } from '../../src/src/monitoring'
import { ownListKey, OWN_LIST_REFUSALS_KEY } from '../../src/src/own-pages'
import { OWN_ITEMS_CHECK_KEY } from '../../src/src/storage'
import { VIEWER_CONNECT_KEY } from '../../src/src/viewer'

// The items each check asks about, by the lookup it makes
const asked = vi.hoisted(() => ({ ids: undefined }))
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
const A = 't1_a1'
const B = 't1_b1'
const P = 't3_p1'
const COMMENTS = T0 => [commentOf(B, T0 - HOUR), commentOf(A, T0 - 5 * DAY)]
const POSTS = T0 => [postOf(P, T0 - 9 * DAY)]
const HTML = 'text/html; charset=utf-8'

const local = () => __getLocalStorage()
const list = () => local()[ownListKey(USER)].items.map(item => item.name)
const told = () => (__getSyncStorage()[`changes_u_${USER}`] || []).map(({ i, g }) => [i, g])
const notices = () => local().notification_log || []
const lines = async text => (await getDiagEntries()).map(entry => entry.m).filter(line => line.includes(text))
const isOwn = kind => kind.startsWith('own:')
// What the popup says: no warning, and a status line without its "⚠"
const wellAt = at => {
    expect(local().error_status, at).toBeUndefined()
    expect(local()[OWN_ITEMS_CHECK_KEY], at).toEqual({ user: USER, ok: expect.any(Number) })
}
// Each check from one minute to another: its reads, what it asked about, and
// what was up after it
const run = async (from, to, step = 1, each = () => {}) => {
    const checks = []
    for (let m = from; m <= to; m += step) {
        asked.ids = undefined
        const made = await checkAt(m)
        const failing = local()[OWN_ITEMS_CHECK_KEY]?.failing !== undefined
        checks.push({ m, made, own: made.filter(isOwn), ids: asked.ids, warning: local().error_status, failing })
        await each(m)
    }
    return checks
}
const deleteAll = () => {
    theirs.comments.length = 0
    theirs.posts.length = 0
}

// Own pages that don't say all was deleted, as they still show some of it or
// can't say, and how many tabs are read before that's clear
const FEED = '<shreddit-feed><div id="empty-feed-content">nothing yet</div></shreddit-feed>'
const STILL_THERE = [
    ['their pages still show them', () => undefined, 1],
    ['only the posts tab shows any', kind => (kind === 'own:comments' ? res(200, tabPage([]), HTML) : undefined), 2],
    [
        'an old reddit page shows one',
        kind =>
            isOwn(kind)
                ? res(
                      200,
                      `<html><head><script>r.setup({"logged": "${USER}"})</script></head><body>${oldProfilePage([
                          oldComment(A, {
                              author: USER,
                              type: 'public',
                              title: 'A title',
                              created: '2026-11-27T07:52:53+00:00',
                          }),
                      ])}</body></html>`,
                      HTML,
                  )
                : undefined,
        1,
    ],
    ['the comments tab is refused', kind => (kind === 'own:comments' ? blockPage() : undefined), 1],
    [
        'the posts tab is refused, the comments tab empty',
        kind =>
            kind === 'own:comments' ? res(200, tabPage([]), HTML) : kind === 'own:submitted' ? blockPage() : undefined,
        2,
    ],
    ['they give no answer', kind => (isOwn(kind) ? res(503, 'busy', HTML) : undefined), 1],
    [
        'they read signed out',
        kind => (isOwn(kind) ? res(200, `<shreddit-app>${FEED}</shreddit-app>`, HTML) : undefined),
        1,
    ],
    [
        'they read as another account',
        kind => (isOwn(kind) ? res(200, tabPage([], { reader: 't2_carol1', name: 'carol' }), HTML) : undefined),
        1,
    ],
    [
        'they can’t be read',
        kind => (isOwn(kind) ? res(200, '<html><body>something new</body></html>', HTML) : undefined),
        1,
    ],
]

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
})
afterEach(() => {
    vi.useRealTimers()
    tearDown()
})

describe('while Reddit’s JSON works', () => {
    const LISTS = [
        ['comments and posts', { comments: COMMENTS, posts: POSTS }],
        ['comments', { comments: COMMENTS }],
        ['posts', { posts: POSTS }],
    ]
    const CONTEXTS = [
        ['default settings', { interval: 1 }],
        ['every check chosen', { interval: 1, everyCheck: true }],
        ['checks 15 minutes apart', { interval: 15 }],
        ['checks an hour apart', { interval: 60 }],
        ['a second account', { interval: 1, viewer: true }],
    ]
    it.each(
        CONTEXTS.flatMap(([name, context]) => LISTS.map(([kinds, lists]) => [name, kinds, { ...context, ...lists }])),
    )(
        'at %s, everything deleted, %s: a good check, the list empties, and the own pages are asked once',
        async (_, __, { interval, ...rest }) => {
            await setUpTabs({ ...rest, interval, json: true })
            await run(0, 2 * interval, interval, m => wellAt(`minute ${m}`))
            expect(list()).not.toEqual([])
            deleteAll()
            const [first, ...later] = await run(3 * interval, 30 * interval, interval, m => wellAt(`minute ${m}`))
            expect(first.made).toEqual(['login', 'json', 'own:comments', 'own:submitted'])
            for (const { made } of later) expect(made).toEqual(['login', 'json'])
            expect(list()).toEqual([])
            expect(local()[OWN_LIST_REFUSALS_KEY]).toBeFalsy()
            expect([told(), notices()]).toEqual([[], []])
            expect(await lines('own list:')).toEqual([
                '[reveddit] own list: empty after one with items, as their own pages are too, so all was deleted',
            ])
        },
    )

    it('what’s written after that is checked as any, and deleting that too is asked about at once', async () => {
        await setUpTabs({ comments: COMMENTS, posts: POSTS, json: true })
        await run(0, 2)
        deleteAll()
        await run(3, 5, 1, m => wellAt(`minute ${m}`))
        theirs.comments.push(commentOf('t1_c1', Date.now()))
        const written = await run(6, 8, 1, m => wellAt(`minute ${m}`))
        expect(written.map(({ ids }) => ids)).toEqual([['t1_c1'], ['t1_c1'], ['t1_c1']])
        expect(list()).toEqual(['t1_c1'])
        deleteAll()
        const [first, ...later] = await run(9, 40, 1, m => wellAt(`minute ${m}`))
        expect(first.own).toEqual(['own:comments', 'own:submitted'])
        expect(later.flatMap(({ own }) => own)).toEqual([])
        expect(list()).toEqual([])
        expect([told(), notices()]).toEqual([[], []])
    })

    it('that yes isn’t the first of the two reads that empty the list once the checks are on the pages', async () => {
        await setUpTabs({ comments: COMMENTS, posts: POSTS, json: true })
        await run(0, 2)
        deleteAll()
        await run(3, 3)
        theirs.comments.push(commentOf('t1_c1', Date.now()))
        await run(10, 12)
        // With the pages always on there's no test, which starts them afresh
        local().dev_own_list_pages = 'on'
        answering(kind => (isOwn(kind) ? res(200, tabPage([]), HTML) : undefined))
        const [{ own }] = await run(20, 20)
        expect(own).toEqual(['own:comments', 'own:submitted'])
        expect(list()).toEqual(['t1_c1'])
    })

    it('is asked in old reddit’s markup too, as www sends it to an account set to old reddit', async () => {
        await setUpTabs({ comments: COMMENTS, posts: POSTS, json: true })
        await run(0, 2)
        deleteAll()
        const empty =
            `<!DOCTYPE html><html><head><script>r.setup({"logged": "${USER}", "user_id": ${parseInt('alice1', 36)}})</script></head>` +
            `<body><div class="content"><p id="noresults" class="error">nothing here</p></div></body></html>`
        answering(kind => (isOwn(kind) ? res(200, empty, HTML) : undefined))
        await run(3, 10, 1, m => wellAt(`minute ${m}`))
        expect(list()).toEqual([])
    })

    // Reddit hides the list, or may: as before the pages were asked
    it.each(STILL_THERE)(
        'an empty list is still a refusal when %s, and the pages are asked once',
        async (_, answer, reads) => {
            await setUpTabs({ comments: COMMENTS, posts: POSTS, json: true })
            await run(0, 2)
            const before = list()
            answering((kind, url) =>
                kind === 'json' ? json(200, { kind: 'Listing', data: { children: [] } }) : answer(kind, url),
            )
            const checks = await run(3, 17)
            // A block page is asked for in both of a read's cache modes
            expect([...new Set(checks[0].own)]).toHaveLength(reads)
            expect(checks.slice(1).flatMap(({ own }) => own)).toEqual([])
            expect(checks.map(({ failing }) => failing)).toEqual(checks.map(() => true))
            expect(local()[OWN_LIST_REFUSALS_KEY]).toMatchObject({ n: 15, why: 'empty list' })
            expect(list()).toEqual(before)
            expect([told(), notices()]).toEqual([[], []])
        },
    )

    it('a 429 to the pages is waited out as any', async () => {
        await setUpTabs({ comments: COMMENTS, posts: POSTS, json: true })
        await run(0, 2)
        deleteAll()
        answering(kind => (kind === 'own:comments' ? res(429, 'slow down', HTML) : undefined))
        const [first] = await run(3, 3)
        expect(first.own).toEqual(['own:comments'])
        expect(endedBackoff()).toBeGreaterThan(Date.now())
        expect(list()).toEqual([B, A, P])
    })

    it('a list that keeps coming back empty and full asks the pages every 6 hours at most', async () => {
        await setUpTabs({ comments: COMMENTS, posts: POSTS, json: true, interval: 30 })
        await run(0, 30, 30)
        let empty = false
        answering(kind =>
            kind === 'json' && empty ? json(200, { kind: 'Listing', data: { children: [] } }) : undefined,
        )
        const asks = []
        for (let m = 60; m <= 13 * 60; m += 30) {
            empty = m % 60 === 0
            const [{ own }] = await run(m, m)
            if (own.length) asks.push(m)
        }
        expect(asks).toEqual([60, 7 * 60, 13 * 60])
        expect(list()).toEqual([B, A, P])
    })

    it('with the pages switched off, isn’t asked, and stays a refusal', async () => {
        await setUpTabs({ comments: COMMENTS, posts: POSTS, json: true, local: () => ({ dev_own_list_pages: 'off' }) })
        await run(0, 2)
        deleteAll()
        const checks = await run(3, 20)
        expect(checks.flatMap(({ own }) => own)).toEqual([])
        expect(checks.every(({ failing }) => failing)).toBe(true)
        expect(list()).toEqual([B, A, P])
    })

    it('reads nothing more once a second account starts signing in', async () => {
        await setUpTabs({ comments: COMMENTS, posts: POSTS, json: true })
        await run(0, 2)
        deleteAll()
        answering(kind => {
            if (kind === 'own:comments') local()[VIEWER_CONNECT_KEY] = { started: Date.now(), mainUser: USER, main: [] }
        })
        globalThis.fetch.mockClear()
        await checkForChanges()
        await vi.waitFor(() => expect(requests()).toEqual(['login', 'json', 'own:comments']))
        await new Promise(resolve => setTimeout(resolve, 50))
        expect(requests()).toEqual(['login', 'json', 'own:comments'])
        expect(list()).toEqual([B, A, P])
    })

    it('a shadowban with the items still there is warned of at the first check that finds it, and the pages aren’t asked', async () => {
        await setUpTabs({ comments: COMMENTS, posts: POSTS, json: true })
        await run(0, 2, 1, m => wellAt(`minute ${m}`))
        for (const item of [...theirs.comments, ...theirs.posts]) item.shown = false
        const checks = await run(3, 10)
        expect(checks.map(({ warning }) => warning)).toEqual(checks.map(() => 'profile_publicly_empty'))
        expect(checks.flatMap(({ own }) => own)).toEqual([])
        expect(told()).toEqual([])
    })
})

describe('on the pages', () => {
    // The first pages are refreshed every 5 minutes, both at minutes 0, 5, 10
    // and so on. With one of a kind left on Reddit, the other's tab ends above
    // everything the list has of its kind.
    const names = kind => list().filter(name => name.startsWith(kind))
    const asks = checks => checks.map(({ m, ids = [] }) => [m, [...ids].sort()])

    it('everything deleted as a refresh is due: nothing is looked up until the second read, which empties the list', async () => {
        await setUpTabs({ comments: COMMENTS, posts: POSTS })
        await run(0, 4)
        deleteAll()
        const before = list()
        const held = await run(5, 9, 1, m => {
            wellAt(`minute ${m}`)
            expect(list()).toEqual(before)
        })
        expect(held.map(({ ids }) => ids)).toEqual(held.map(() => undefined))
        expect(held.map(({ made }) => made)).toEqual([['own:comments', 'own:submitted'], [], [], [], []])
        const after = await run(10, 30, 1, m => wellAt(`minute ${m}`))
        expect(after[0].made).toEqual(['own:comments', 'own:submitted'])
        expect(list()).toEqual([])
        expect([told(), notices()]).toEqual([[], []])
    })

    it.each([
        ['every check chosen', { interval: 1, everyCheck: true }, 5],
        ['checks 15 minutes apart', { interval: 15 }, 1],
        ['every check chosen, a second account', { interval: 1, everyCheck: true, viewer: true }, 5],
    ])(
        'at %s, everything deleted at any check: nothing is looked up or warned of, and the list empties',
        async (_, context, held) => {
            const { interval } = context
            await setUpTabs({ ...context, comments: COMMENTS, posts: POSTS })
            await run(0, 2 * interval, interval)
            deleteAll()
            const checks = await run(3 * interval, 12 * interval, interval, m => wellAt(`minute ${m}`))
            expect(checks.flatMap(({ ids }) => ids || [])).toEqual([])
            expect(checks.findIndex(({ ids }) => ids)).toBe(held)
            expect(list()).toEqual([])
            expect([told(), notices()]).toEqual([[], []])
        },
    )

    it.each([
        ['comments', 'posts', 't1_', [P]],
        ['posts', 'comments', 't3_', [A, B]],
    ])(
        'only the %s deleted: they aren’t looked up from the refresh on, and the %s are, at every check',
        async (kind, _, prefix, left) => {
            await setUpTabs({ comments: COMMENTS, posts: POSTS })
            await run(0, 4)
            theirs[kind].length = 0
            const checks = await run(5, 20, 1, m => {
                wellAt(`minute ${m}`)
                expect(names(prefix).length > 0, `on the list at minute ${m}`).toBe(m < 10)
            })
            expect(asks(checks)).toEqual(checks.map(({ m }) => [m, left]))
            expect([told(), notices()]).toEqual([[], []])
        },
    )

    it('a page that ends above them once, and shows them at the next refresh, has them looked up again from then on', async () => {
        await setUpTabs({ comments: COMMENTS, posts: POSTS })
        const glitch = Date.now() + 5 * MIN
        answering(kind =>
            kind === 'own:comments' && Date.now() < glitch + MIN && Date.now() >= glitch
                ? res(200, tabPage([]), HTML)
                : undefined,
        )
        const checks = await run(0, 15)
        expect(asks(checks)).toEqual(checks.map(({ m }) => [m, m >= 5 && m < 10 ? [P] : [A, B, P]]))
        expect(list()).toEqual([B, A, P])
    })

    it('a page that ends above them once, and can’t be read after that, leaves them out only until that tab’s warning, which says they’re still checked', async () => {
        await setUpTabs({ comments: COMMENTS, posts: POSTS })
        const start = Date.now()
        answering(kind =>
            kind !== 'own:comments' || Date.now() < start + 5 * MIN
                ? undefined
                : Date.now() < start + 6 * MIN
                  ? res(200, tabPage([]), HTML)
                  : res(503, 'busy', HTML),
        )
        const checks = await run(0, 20)
        const warnedAt = checks.find(({ warning }) => warning)
        expect(warnedAt).toMatchObject({ m: 14, warning: 'own_comments_tab_failing' })
        expect(asks(checks)).toEqual(checks.map(({ m }) => [m, m >= 5 && m < 15 ? [P] : [A, B, P]]))
    })

    it('everything deleted and something new written: the new one is checked, the rest aren’t, and go at the second read', async () => {
        await setUpTabs({ comments: COMMENTS, posts: POSTS })
        await run(0, 4)
        deleteAll()
        theirs.comments.push(commentOf('t1_c1', Date.now()))
        const checks = await run(5, 20, 1, m => wellAt(`minute ${m}`))
        expect(asks(checks)).toEqual(checks.map(({ m }) => [m, ['t1_c1']]))
        expect(list()).toEqual(['t1_c1'])
        expect([told(), notices()]).toEqual([[], []])
    })

    it('a shadowban with the items still there is warned of at the first check that finds it', async () => {
        await setUpTabs({ comments: COMMENTS, posts: POSTS })
        await run(0, 2, 1, m => wellAt(`minute ${m}`))
        for (const item of [...theirs.comments, ...theirs.posts]) item.shown = false
        const checks = await run(3, 20)
        expect(checks.map(({ warning }) => warning)).toEqual(checks.map(() => 'profile_publicly_empty'))
        expect(told()).toEqual([])
    })

    // Deleted between two refreshes, everything looks gone to others before the
    // person's own pages have said so: they're asked before it's a shadowban
    const EMPTY_TO_OTHERS = [
        ['comments and posts', { comments: COMMENTS, posts: POSTS }, ['own:comments', 'own:submitted']],
        ['comments', { comments: COMMENTS }, ['own:comments']],
        ['posts', { posts: POSTS }, ['own:submitted']],
    ]
    it.each(
        EMPTY_TO_OTHERS.flatMap(([kinds, lists, reads]) => [6, 7, 8, 9].map(minute => [kinds, minute, lists, reads])),
    )(
        'everything deleted between two refreshes, %s, before the check at minute %i: no shadowban, as the own pages are asked in it',
        async (_, minute, lists, reads) => {
            await setUpTabs(lists)
            await run(0, minute - 1)
            const before = list()
            deleteAll()
            const [first, ...held] = await run(minute, minute + 4, 1, m => {
                wellAt(`minute ${m}`)
                expect(list()).toEqual(before)
            })
            // Only the tabs of what it looked up, after others' view of it
            expect(first.own).toEqual(reads)
            expect(first.made.at(-1)).toBe(reads.at(-1))
            // The first of the two reads: the second is 5 minutes later
            expect(held.flatMap(({ ids }) => ids || [])).toEqual([])
            await run(minute + 5, 30, 1, m => {
                wellAt(`minute ${m}`)
                expect(list()).toEqual([])
            })
            expect(await lines('own list:')).toEqual([
                '[reveddit] own list: to others the profile is empty, as their own pages are too, so all was deleted',
            ])
            expect([told(), notices()]).toEqual([[], []])
        },
    )

    // A tab whose warning is up can be read again by then. Round 7's review found
    // the warning up for good, and the list full: each yes put off the read that
    // would have ended both.
    it.each([
        ['comments', 'own_comments_tab_failing'],
        ['submitted', 'own_posts_tab_failing'],
    ])('nor does the %s tab’s warning stay up, once its page has said so too', async (tab, warning) => {
        await setUpTabs({ comments: COMMENTS, posts: POSTS })
        let busy = false
        answering(kind => (kind === `own:${tab}` && busy ? res(503, 'busy', HTML) : undefined))
        await run(0, 4)
        busy = true
        expect((await run(5, 9)).at(-1).warning).toBe(warning)
        busy = false
        deleteAll()
        const [first, ...held] = await run(10, 14, 1, m => wellAt(`minute ${m}`))
        // The other tab's refresh is due too
        expect(first.own.toSorted()).toEqual(['own:comments', 'own:submitted'])
        expect(held.flatMap(({ own }) => own)).toEqual([])
        const [second] = await run(15, 30, 1, m => wellAt(`minute ${m}`))
        expect(second.own).toEqual(['own:comments', 'own:submitted'])
        expect(list()).toEqual([])
        expect([told(), notices()]).toEqual([[], []])
    })

    it('at checks an hour apart, where an older post’s own page takes a tab’s place: no shadowban either', async () => {
        const posts = T0 => [postOf('t3_p2', T0 - 8 * DAY), ...POSTS(T0)]
        await setUpTabs({ comments: COMMENTS, posts, interval: 60 })
        await run(0, 120, 60)
        deleteAll()
        await run(180, 720, 60, m => wellAt(`minute ${m}`))
        expect(list()).toEqual([])
        expect([told(), notices()]).toEqual([[], []])
    })

    it.each([
        ['between two refreshes', 6, [[6, ['own:comments']]]],
        // The refresh has just shown them, so it's the check after that asks
        ['at a refresh', 5, [[6, ['own:comments']]]],
    ])(
        'a shadowban with the items still there, found %s, is warned of at once, and the own pages are asked every 6 hours at most',
        async (_, minute, asks) => {
            await setUpTabs({ comments: COMMENTS, posts: POSTS })
            await run(0, minute - 1)
            for (const item of [...theirs.comments, ...theirs.posts]) item.shown = false
            const checks = await run(minute, 6 + 7 * 60)
            expect(checks.map(({ warning }) => warning)).toEqual(checks.map(() => 'profile_publicly_empty'))
            // Besides a refresh of both every 5 minutes, and the post's own
            // page every hour: the comments page alone, whose items answer it
            const refreshes = checks.filter(({ m }) => m % 5 === 0)
            expect(new Set(refreshes.map(({ own }) => own.length))).toEqual(new Set([2]))
            const besides = checks
                .filter(({ m, own }) => m % 5 && own.includes('own:comments'))
                .map(({ m, own }) => [m, own])
            expect(besides).toEqual([...asks, [6 + 6 * 60, ['own:comments']]])
            expect(await lines('to others the profile is empty')).toEqual(
                besides.map(
                    () => '[reveddit] own list: to others the profile is empty, and the comments page has items',
                ),
            )
            expect(told()).toEqual([])
        },
        60000,
    )

    it('others’ view refused, or failing, says nothing of what they have, so the own pages aren’t asked', async () => {
        await setUpTabs({ comments: COMMENTS, posts: POSTS })
        await run(0, 5)
        refuse(kind => kind.startsWith('public:'))
        const refused = await run(6, 9)
        answering(kind => (kind.startsWith('public:') ? res(503, 'busy', HTML) : undefined))
        const failing = await run(11, 14)
        expect([...refused, ...failing].map(({ failing }) => failing)).toEqual(Array(8).fill(true))
        expect([...refused, ...failing].flatMap(({ own }) => own)).toEqual(['own:comments', 'own:submitted'])
    })

    it.each(STILL_THERE.slice(3))('is still taken for a shadowban when %s', async (_, answer) => {
        await setUpTabs({ comments: COMMENTS, posts: POSTS })
        await run(0, 5)
        deleteAll()
        answering(answer)
        const [first] = await run(6, 6)
        expect(first.warning).toBe('profile_publicly_empty')
        expect(list()).toEqual([B, A, P])
    })

    it('all pages empty at once, to everyone, and back at the next refresh: no warning, and the list keeps its items and their marks', async () => {
        const marked = T0 => ({
            [ownListKey(USER)]: {
                id: 't2_alice1',
                items: [
                    {
                        name: B,
                        created_utc: (T0 - HOUR) / 1000,
                        permalink: '/r/pics/comments/abc123/a_title/b1/',
                        over_18: true,
                    },
                    { name: A, created_utc: (T0 - 5 * DAY) / 1000, permalink: '/r/pics/comments/abc123/a_title/a1/' },
                ],
            },
        })
        await setUpTabs({ comments: COMMENTS, local: marked })
        await run(0, 5)
        const before = structuredClone(local()[ownListKey(USER)])
        expect(before.items[0]).toMatchObject({ name: B, over_18: true })
        const kept = [...theirs.comments]
        theirs.comments.length = 0
        await run(6, 6, 1, m => wellAt(`minute ${m}`))
        theirs.comments.push(...kept)
        const checks = await run(7, 20, 1, m => wellAt(`minute ${m}`))
        expect(asks(checks)).toEqual(checks.map(({ m }) => [m, m < 11 ? [] : [A, B]]))
        expect(local()[ownListKey(USER)]).toEqual(before)
        expect([told(), notices()]).toEqual([[], []])
    })
})
