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
import { REMOVED } from '../../src/src/common'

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

// Reddit answering each older batch with its login page, which stops the reads
// after it in its check. The rest take their turns: told are the removals of a
// comment further down, of one whose own page was refused until then, and of an
// older post.
describe('while each older batch is answered with Reddit’s login page', () => {
    it.each([
        ['default settings', 1],
        ['checks 15 minutes apart', 15],
        ['checks an hour apart', 60],
    ])(
        '%s: it holds up no other read',
        async (_, interval) => {
            const POSTED = 2
            const TAKEN = 6
            const BACK = 14
            const first = id(40)
            const again = id(42)
            const until = (T0, check) => ({
                shown: t => t < T0 + check * interval * MIN,
                own: t => (t < T0 + check * interval * MIN ? 'live' : 'removed'),
            })
            await setUpTabs({
                interval,
                // 30 at once, more than a page: what's past it takes an older batch
                comments: T0 => [
                    ...Array.from({ length: 30 }, (_item, i) => {
                        const posted = T0 + POSTED * interval * MIN
                        return commentOf(`t1_d${String(30 - i).padStart(3, '0')}`, posted - (i + 1) * 1000, { posted })
                    }),
                    ...Array.from({ length: 45 }, (_item, i) => {
                        const removed = [first, again].includes(id(i + 1))
                        return commentOf(id(i + 1), T0 - (i + 1) * 0.4 * HOUR, removed ? until(T0, TAKEN) : {})
                    }),
                ],
                posts: T0 => [postOf(OLD_POST, T0 - 3 * DAY)],
            })
            let check = 0
            answering((kind, url) => {
                if (kind === 'own:batch' && check >= POSTED)
                    return {
                        ...page('<html>log in</html>'),
                        redirected: true,
                        url: 'https://www.reddit.com/login/?dest=x',
                    }
                if (kind !== 'own:item') return undefined
                if (url.includes(`/${OLD_POST.slice(3)}/`)) return ownPost(check >= TAKEN)
                return url.includes(`/${again.slice(3)}/`) && check < BACK ? refused() : undefined
            })
            const told = {}
            const asked = []
            const last = BACK + Math.ceil(60 / interval) + 12
            for (; check <= last; check++) {
                const made = await checkAt(check * interval)
                expect(made.filter(kind => kind.startsWith('own:')).length).toBeLessThanOrEqual(2)
                if (check >= POSTED && made.includes('own:batch')) asked.push(check * interval)
                for (const [name] of changes()) told[name] ??= check
            }
            expect(Object.keys(told).sort()).toEqual([first, again, OLD_POST].sort())
            // And it's still asked for, but not at every check, as round 4's
            // review found: like any that fails, 10 minutes on, and hourly after
            // its fifth failure
            expect(asked.length).toBeGreaterThanOrEqual(5)
            const apart = asked.slice(1).map((at, i) => at - asked[i])
            expect(Math.min(...apart.slice(0, 4))).toBeGreaterThanOrEqual(10)
            expect(Math.min(...apart.slice(4))).toBeGreaterThanOrEqual(60)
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
