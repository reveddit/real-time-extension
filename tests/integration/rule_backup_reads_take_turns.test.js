// While Reddit refuses the person's list as JSON, a check makes at most two
// reads with their login (own-pages.ts), and four kinds of read share them
// past the two first pages: the own page of an item found missing, which tells
// a removal from its author's deletion, the same page again after it said
// nothing, an older batch, and an older post's own page once an hour. None of
// them waits for good behind another. Two reviews found one did, with no
// warning, for as long as the JSON was refused:
// - the seventh round's: behind pages that never say anything. On an account set
//   to old reddit, one older comment its author deleted, at checks 10 minutes
//   apart or more, 2 at 5 minutes and 16 at one, and no other older removal was
//   told, nor any new item past the first page found.
// - the eighth round's: behind the older posts' hourly read, at checks an hour
//   or more apart, where one failed read of an item's own page, as when a
//   laptop wakes before its network, and its removal was never told.
// Whole checks on tests/mocks/backup-tabs.js's fake Reddit, signed out and with
// a second account, at every way the pages are paced.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { page, res } from '../mocks/responses.js'
import { answering, checkAt, commentOf, DAY, MIN, NO_TREE, oldPage, tearDown, USER } from '../mocks/backup-checks.js'
import { OTHER, postOf, quickReads, setUpTabs, signInAs, theirs } from '../mocks/backup-tabs.js'
import { oldThread, postElement } from '../reddit-markup.js'
import { APPROVED, REMOVED } from '../../src/src/common'
import { CAPABILITY_REST_KEY } from '../../src/src/news'

// A removal is told at its third missing check here, where the extension takes 3
// to 5, by chance as it starts (monitoring.ts), so each has a check it's due at
vi.hoisted(() => (Math.random = () => 0.1))

const HOUR = 60 * MIN
const id = n => `t1_c${String(900 - n).padStart(3, '0')}`
const refused = () => res(403, '<html><body>Forbidden</body></html>', 'text/html; charset=utf-8')

// Own pages that say nothing of a comment, each time they're read
const SILENT = {
    'come in old reddit’s markup, without it': () => page(oldPage(oldThread([]))),
    'are refused': () => refused(),
    'have no comments at all': () => page(NO_TREE),
}

// At the check DELETED their author deletes some comments past the first page,
// as many as a check's reads get through in the 10 minutes between two reads of
// one, or more. Once each has been asked about, by the check's number:
// - taken: first, a comment further down, is removed, and again, one further
//   still, its own page refused until back, so it's one asked about before.
//   And OLD_POST, 3 days old, which lingers in others' listings, so only its
//   own page tells.
// - posted: 30 comments at once, as after a night away. The first page shows
//   25, and BURIED, the oldest, is removed at buried, once an older batch has
//   shown it.
const DELETED = 6
const PAGE = 25
const runOf = count => {
    const taken = DELETED + count + 6
    return {
        gone: Array.from({ length: count }, (_, i) => id(PAGE + 1 + i)),
        first: id(PAGE + count + 2),
        again: id(PAGE + count + 4),
        comments: PAGE + count + 6,
        taken,
        back: taken + 8,
        posted: taken + 12,
        buried: taken + 20,
    }
}
const OLD_POST = 't3_c100'
const BURIED = 't1_d001'

const PACES = [
    ['default settings', { interval: 1 }, 24],
    ['every check chosen', { interval: 1, everyCheck: true }, 24],
    ['checks 5 minutes apart', { interval: 5 }, 8],
    ['checks 15 minutes apart', { interval: 15 }, 4],
    ['checks an hour apart', { interval: 60 }, 2],
    ['checks 4 hours apart', { interval: 240 }, 2],
]
const old = Object.keys(SILENT)[0]
const ROWS = [
    ...PACES.flatMap(([name, context, count]) => [
        [`${name}, signed out`, { ...context, viewer: false }, count, old],
        [`${name}, with a second account`, { ...context, viewer: true }, count, old],
    ]),
    ...Object.keys(SILENT)
        .filter(kind => kind !== old)
        .map(kind => ['checks 15 minutes apart, signed out', { interval: 15, viewer: false }, 4, kind]),
]

const ownPost = removed =>
    page(
        `<html><body>${postElement(OLD_POST, {
            author: USER,
            postTitle: 'A post',
            ...(removed && { banner: 'Post is awaiting moderator approval.' }),
        })}</body></html>`,
    )
const changes = () => (__getSyncStorage().changes_u_alice || []).map(change => [change.i, change.g])

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    quickReads()
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    tearDown()
})

describe('while the own pages of comments their author deleted say nothing', () => {
    it.each(ROWS)(
        '%s: %o, %i of them, whose pages %s, hold up no other read',
        async (_, context, count, silent) => {
            const at = check => check * context.interval * MIN
            const { gone, first, again, comments, taken, back, posted, buried } = runOf(count)
            const until = (T0, check) => ({
                shown: t => t < T0 + at(check),
                own: t => (t < T0 + at(check) ? 'live' : 'removed'),
            })
            await setUpTabs({
                ...context,
                comments: T0 => [
                    ...Array.from({ length: 30 }, (_item, i) => {
                        const name = `t1_d${String(30 - i).padStart(3, '0')}`
                        return commentOf(name, T0 + at(posted) - (i + 1) * 1000, {
                            posted: T0 + at(posted),
                            ...(name === BURIED && until(T0, buried)),
                        })
                    }),
                    ...Array.from({ length: comments }, (_item, i) => {
                        const name = id(i + 1)
                        const removed = name === first || name === again
                        return commentOf(name, T0 - (i + 1) * 0.4 * HOUR, removed ? until(T0, taken) : {})
                    }),
                ],
                posts: T0 => [postOf(OLD_POST, T0 - 3 * DAY)],
            })
            let check = 0
            const asks = {}
            answering((kind, url) => {
                if (kind !== 'own:item') return undefined
                const name = [...gone, first, again, BURIED, OLD_POST].find(item => url.includes(`/${item.slice(3)}/`))
                asks[name] = (asks[name] || 0) + 1
                if (gone.includes(name)) return SILENT[silent]()
                if (name === OLD_POST) return ownPost(check >= taken)
                return name === again && check < back ? refused() : undefined
            })
            // Others' older pages are read every 5 minutes, and a removal is
            // told two checks after the one that finds the item missing: its own
            // page, not read before, comes ahead of all else that waits. An older
            // post's turn comes hourly, and a page asked again waits its 10
            // minutes and each of the silent ones, at checks an hour or more
            // apart with a turn of the older post's between each two
            const within = minutes => Math.ceil(minutes / context.interval) + 2
            const due = {
                [first]: taken + within(5),
                [BURIED]: buried + within(5),
                [OLD_POST]: taken + within(60),
                [again]: back + within(10) + count * (context.interval < 60 ? 1 : 2),
            }
            const told = {}
            for (; check <= Math.max(...Object.values(due)); check++) {
                if (check === DELETED) theirs.comments = theirs.comments.filter(item => !gone.includes(item.id))
                if (check === taken) expect(gone.filter(name => !asks[name])).toEqual([])
                const made = await checkAt(check * context.interval)
                expect(made.filter(kind => kind.startsWith('own:')).length).toBeLessThanOrEqual(2)
                for (const [name] of changes()) told[name] ??= check
            }
            expect(asks[again]).toBeGreaterThan(1)
            // The silent ones too are asked in turn, none left waiting for good
            const times = gone.map(name => asks[name])
            expect(Math.max(...times) - Math.min(...times)).toBeLessThanOrEqual(1)
            // Told are the four removals, each in time, and nothing of what was deleted
            expect(changes().map(([, change]) => change)).toEqual(Object.keys(due).map(() => REMOVED))
            expect(Object.keys(told).sort()).toEqual(Object.keys(due).sort())
            expect(Object.keys(due).filter(name => told[name] > due[name])).toEqual([])
            expect(__getLocalStorage().error_status).toBeUndefined()
        },
        120000,
    )
})

// At the check POSTED 30 comments come at once, more than a page shows: what's
// past it takes an older batch. At TAKEN three are removed: a comment further
// down, one further still, whose own page is refused until BACK, and an older
// post. Gives which were told, and the minutes each kind of read was made at.
const POSTED = 2
const TAKEN = 6
const BACK = 14
const FIRST = id(40)
const AGAIN = id(42)
const threeTaken = async (interval, checks, { local, answer }) => {
    const until = (T0, check) => ({
        shown: t => t < T0 + check * interval * MIN,
        own: t => (t < T0 + check * interval * MIN ? 'live' : 'removed'),
    })
    await setUpTabs({
        interval,
        local,
        comments: T0 => [
            ...Array.from({ length: 30 }, (_item, i) => {
                const posted = T0 + POSTED * interval * MIN
                return commentOf(`t1_d${String(30 - i).padStart(3, '0')}`, posted - (i + 1) * 1000, { posted })
            }),
            ...Array.from({ length: 45 }, (_item, i) => {
                const removed = [FIRST, AGAIN].includes(id(i + 1))
                return commentOf(id(i + 1), T0 - (i + 1) * 0.4 * HOUR, removed ? until(T0, TAKEN) : {})
            }),
        ],
        posts: T0 => [postOf(OLD_POST, T0 - 3 * DAY)],
    })
    let check = 0
    answering((kind, url) => {
        if (kind !== 'own:item') return answer(kind, check)
        if (url.includes(`/${OLD_POST.slice(3)}/`)) return ownPost(check >= TAKEN)
        return url.includes(`/${AGAIN.slice(3)}/`) && check < BACK ? refused() : undefined
    })
    const told = {}
    const reads = []
    for (; check < BACK + checks; check++) {
        const made = await checkAt(check * interval)
        const theirs = made.filter(kind => kind.startsWith('own:') || kind === 'json')
        expect(theirs.length).toBeLessThanOrEqual(2)
        reads.push(...theirs.map(kind => [kind, check * interval]))
        for (const [name] of changes()) told[name] ??= check
    }
    return {
        told: Object.keys(told).sort(),
        asked: kind => reads.filter(([read]) => read === kind).map(([, at]) => at),
    }
}
const THREE = [FIRST, AGAIN, OLD_POST].sort()

// Reddit answering each older batch with its login page, which stops the reads
// after it in its check. The rest take their turns.
describe('while each older batch is answered with Reddit’s login page', () => {
    it.each([
        ['default settings', 1],
        ['checks 15 minutes apart', 15],
        ['checks an hour apart', 60],
    ])(
        '%s: it holds up no other read',
        async (_, interval) => {
            const wall = {
                ...page('<html>log in</html>'),
                redirected: true,
                url: 'https://www.reddit.com/login/?dest=x',
            }
            const { told, asked } = await threeTaken(interval, Math.ceil(60 / interval) + 13, {
                answer: (kind, check) => (kind === 'own:batch' && check >= POSTED ? wall : undefined),
            })
            expect(told).toEqual(THREE)
            // And it's still asked for, but not at every check, as round 4's
            // review found: like any that fails, 10 minutes on, and hourly after
            // its fifth failure
            const batches = asked('own:batch').filter(at => at >= POSTED * interval)
            expect(batches.length).toBeGreaterThanOrEqual(5)
            const apart = batches.slice(1).map((at, i) => at - batches[i])
            expect(Math.min(...apart.slice(0, 4))).toBeGreaterThanOrEqual(10)
            expect(Math.min(...apart.slice(4))).toBeGreaterThanOrEqual(60)
        },
        120000,
    )
})

// A try of Reddit's JSON takes the place of a page, and one that says nothing
// comes again half an hour later. Round 10's review found it due at every check,
// at half an hour apart or more, and none of the rest ever read, with no warning.
describe('while each try of the JSON says nothing', () => {
    it.each([30, 60, 240])(
        'checks %i minutes apart: it holds up no other read, and is tried all the same',
        async interval => {
            const { told, asked } = await threeTaken(interval, 40, {
                local: T0 => ({ [CAPABILITY_REST_KEY]: { own_json: { refusals: 3, until: T0, since: T0 - HOUR } } }),
                answer: kind => (kind === 'json' ? res(503, '') : undefined),
            })
            expect(told).toEqual(THREE)
            // The older batch's
            expect(__getLocalStorage().own_list_u_alice.items.map(item => item.name)).toContain('t1_d001')
            const tries = asked('json')
            expect(tries).toEqual(tries.map((_try, i) => 2 * i * interval))
            expect(tries.length).toBe((BACK + 40) / 2)
        },
        120000,
    )
})

// Older posts are read one an hour, each in its turn, which goes on from where
// it was as the person comes back from another account. The max review of
// 0.0.6.4 found it started again, so someone who changes accounts every other
// hour got the same two read each time, and no removal of the others was told.
describe('while the person changes accounts every 2 hours', () => {
    it.each([
        ['default settings', 1],
        ['checks 15 minutes apart', 15],
        ['checks an hour apart', 60],
    ])(
        '%s: each older post gets its turn',
        async (_, interval) => {
            const posts = Array.from({ length: 5 }, (_item, i) => `t3_c${105 - i}`)
            await setUpTabs({
                interval,
                // Still listed to others, so only their own pages tell
                posts: T0 => posts.map((name, i) => postOf(name, T0 - (3 + i) * DAY, { own: 'removed' })),
            })
            for (let minutes = 0; minutes < 24 * 60; minutes += interval) {
                signInAs(Math.floor(minutes / 120) % 2 ? OTHER : USER)
                await checkAt(minutes)
            }
            expect(changes().sort()).toEqual(posts.map(name => [name, REMOVED]).sort())
        },
        120000,
    )
})

// Nor does the turn through older posts start again when the person deletes the
// one read last. The posts after it waited another round then (max review of
// 0.0.6.9).
it('while the person deletes the older post read last: the turn goes on with the one after it', async () => {
    const posts = Array.from({ length: 6 }, (_item, i) => `t3_c${106 - i}`)
    await setUpTabs({
        interval: 15,
        posts: T0 => posts.map((name, i) => postOf(name, T0 - (3 + i) * DAY)),
    })
    const read = []
    answering((kind, url) => {
        if (kind === 'own:item') read.push(posts.find(name => url.includes(`/${name.slice(3)}/`)))
    })
    for (let minutes = 0; read.length < posts.length; minutes += 15) {
        await checkAt(minutes)
        if (read.length === 3) theirs.posts = theirs.posts.filter(post => post.id !== posts[2])
    }
    expect(read).toEqual(posts)
})

// Nor is a younger post left out that Reddit's JSON called removed before it was
// refused, whichever of its two marks the JSON gave. By who removed it alone, the
// removal is told all the same, but its own page wasn't read for its approval,
// which waited till the post was two days old (max review of 0.0.6.9).
it.each([
    ['both its marks', { is_robot_indexable: false, removed_by_category: 'moderator' }],
    ['who removed it alone', { is_robot_indexable: true, removed_by_category: 'moderator' }],
    ['its being out of search alone', { is_robot_indexable: false }],
])(
    'a post the JSON called removed by %s, approved once the JSON is refused: told within an hour and a half',
    async (_, marks) => {
        const POST = 't3_c050'
        const REFUSED = 60
        const BACK = 125
        let minute = 0
        const isDown = () => minute >= 10 && minute < BACK
        await setUpTabs({
            interval: 5,
            json: true,
            comments: T0 => [commentOf(id(1), T0 - HOUR)],
            // And one older than two days, which takes turns with it
            posts: T0 => [
                Object.assign(
                    postOf(POST, T0 - 2 * HOUR, { shown: () => !isDown(), own: () => (isDown() ? 'removed' : 'live') }),
                    { fields: () => (isDown() ? marks : { is_robot_indexable: true }) },
                ),
                postOf(OLD_POST, T0 - 4 * DAY),
            ],
        })
        for (; minute <= BACK + 90; minute += 5) {
            if (minute === REFUSED) {
                expect(changes()).toEqual([[POST, REMOVED]])
                theirs.json = false
            }
            await checkAt(minute)
        }
        expect(changes()).toEqual([
            [POST, REMOVED],
            [POST, APPROVED],
        ])
    },
)
