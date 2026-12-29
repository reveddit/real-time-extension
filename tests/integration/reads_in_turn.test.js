// A check reads only so many items' own pages: 20 of what isn't on the person's
// profile, 10 of the posts on it, or 10 with a second account. Someone who writes
// often in a community hidden there, or whose checks are far apart, has more due
// than that, and new ones come due more often than old ones. Read newest first,
// the older ones were never read again, so their removals were never told. Each
// is read in its turn now (page-verify.ts inTurn). Whole checks, over two days.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { answering, checkAt, closedCommunityPage, commentOf, DAY, MIN, tearDown } from '../mocks/backup-checks.js'
import { postOf, quickReads, setUpTabs } from '../mocks/backup-tabs.js'
import { page, res } from '../mocks/responses.js'
import { inTurn } from '../../src/src/page-verify'

const HOUR = 60 * MIN
const HOURS = 40

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    quickReads()
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    tearDown()
})

// Reddit's puzzle in place of a page, until it's solved: each read is two then
const PUZZLE =
    '<html><script>await(async e=>e+e)("abc")</script><form><input name="jsc_token" value="tok">' +
    '<input name="jsc_orig_r" value=""></form>js_challenge</html>'
const record = (created, p, s) => ({ t: 'words', o: 1, c: Math.floor(created / 1000), n: 0, r: 0, p, s })

// A comment an hour, for a day before the first check and through them all.
// Every fifth made in the first hours is removed when it's 5 hours old.
const GONE_AT = 5 * HOUR
const hidden = T0 =>
    Array.from({ length: 24 + HOURS }, (_, i) => {
        const created = T0 + (i - 24) * HOUR
        const goes = i % 5 === 2 && i > 20 && i < 38
        return commentOf(`t1_n${String(i).padStart(2, '0')}${goes ? 'x' : ''}`, created, {
            subreddit: 'hid',
            post: 't3_hid1',
            shown: false,
            posted: created,
            own: t => (goes && t >= created + GONE_AT ? 'removed' : 'live'),
        })
    }).reverse()

it.each([15, 30, 60])(
    'checks %i minutes apart: each removal is told within 15 hours, and nothing else is',
    async interval => {
        let started
        const comments = T0 => {
            started = T0
            return [...hidden(T0), commentOf('t1_pub1', T0 - 3 * DAY)]
        }
        await setUpTabs({
            viewer: true,
            interval,
            comments,
            posts: () => [],
            local: T0 => ({
                items_u_alice: Object.fromEntries(
                    comments(T0)
                        .filter(c => c.created < T0)
                        .map(c => [c.id, record(c.created, c.post, c.subreddit)]),
                ),
            }),
        })
        answering((kind, url) =>
            /^viewer:(comments|submitted|item)$/.test(kind) && !url.includes('js_challenge=1')
                ? page(PUZZLE)
                : undefined,
        )
        const told = {}
        for (let m = 0; m <= HOURS * 60; m += interval) {
            await checkAt(m)
            for (const { i } of __getSyncStorage().changes_u_alice || []) told[i] ??= m
        }
        const removals = hidden(started).filter(c => c.id.endsWith('x'))
        expect(Object.keys(told).sort()).toEqual(removals.map(c => c.id).sort())
        for (const { id, created } of removals) {
            expect(told[id] * MIN - (created + GONE_AT - started), id).toBeLessThanOrEqual(15 * HOUR)
        }
    },
    60000,
)

// Those whose removal is being counted are read first. Where a whole community's
// comments are removed and then their pages say nothing, as once it's banned or
// private, none of those removals is ever told, and they'd take every read at
// every check. A private one's are read again after 6 hours.
const GONE_PAGES = { banned: () => res(404, 'not found'), private: () => page(closedCommunityPage('odd')) }
it.each([
    ['as the second account', 6, 'banned', 60],
    ['as the second account', 6, 'private', 720],
    ['signed out', 24, 'banned', 60],
    ['signed out', 24, 'private', 720],
])(
    'read %s: %i removed at once, their community then %s, hold up no others with checks %i minutes apart',
    async (who, count, what, interval) => {
        const CHECK = interval * MIN
        let started
        const goneAt = { t1_n03: 20, t1_n07: 28 }
        const comments = T0 => {
            started = T0
            const own = id => t =>
                t >= T0 + (id.startsWith('t1_o') ? 8 : (goneAt[id] ?? Infinity)) * CHECK ? 'removed' : 'live'
            const make = (name, subreddit, many) =>
                Array.from({ length: many }, (_, i) => {
                    const id = `t1_${name}${String(i).padStart(2, '0')}`
                    return commentOf(id, T0 - (i + 2) * HOUR, {
                        subreddit,
                        post: `t3_${subreddit}1`,
                        shown: false,
                        own: own(id),
                    })
                })
            return [...make('o', 'odd', count), ...make('n', 'hid', 12), commentOf('t1_pub1', T0 - 30 * DAY)]
        }
        await setUpTabs({
            viewer: who !== 'signed out',
            json: who === 'signed out',
            interval,
            comments,
            local: T0 => ({
                items_u_alice: Object.fromEntries(
                    comments(T0).map(c => [c.id, record(c.created, c.post, c.subreddit)]),
                ),
            }),
        })
        const readAt = {}
        answering((kind, url) => {
            const id = /^(viewer|public):item$/.test(kind) && /\bo\d\d\b/.exec(url)?.[0]
            const check = (Date.now() - started) / CHECK
            if (!id || check < 8) return undefined
            // Gone from their third read since, which is too soon to tell a removal
            const at = (readAt[id] ??= new Set()).add(check)
            return at.size > 2 ? GONE_PAGES[what]() : undefined
        })
        const told = {}
        for (let check = 0; check <= 44; check++) {
            await checkAt(check * interval)
            for (const { i } of __getSyncStorage().changes_u_alice || []) told[i] ??= check
        }
        expect(Object.keys(told).sort()).toEqual(Object.keys(goneAt))
        for (const [id, at] of Object.entries(goneAt)) expect(told[id] - at, id).toBeLessThanOrEqual(15)
    },
    60000,
)

// Signed out while Reddit answers the usual way, or through the second account
// while it doesn't: 90 items before the first check and more through them all, one
// an hour, or every 3 hours for the second account, which reads fewer. Every
// seventh of the 90's newer half is removed, at hours of their own: of its newer
// third for posts, as one still on the profile is only looked at for two days.
const BEFORE = 90
it.each([
    ['comments', 'signed out', 60],
    ['comments', 'signed out', 120],
    ['posts', 'signed out', 60],
    ['posts', 'signed out', 120],
    ['comments', 'as the second account', 60, 3],
])(
    '%s read %s, checks %i minutes apart: the older ones are read in time too',
    async (tab, who, interval, gap = 1) => {
        const make = tab === 'posts' ? postOf : commentOf
        const goneAt = i => (i % 7 === 3 && i < BEFORE && i > (tab === 'posts' ? 60 : 40) ? 2 + (i % 5) * 2 : Infinity)
        const nameOf = i => `${tab === 'posts' ? 't3' : 't1'}_n${String(i).padStart(3, '0')}`
        const items = T0 =>
            Array.from({ length: BEFORE + Math.ceil(HOURS / gap) }, (_, i) => {
                const created = T0 + (i - BEFORE) * gap * HOUR
                return make(nameOf(i), created, {
                    subreddit: 'hid',
                    ...(tab === 'comments' && { post: 't3_hid1' }),
                    shown: tab === 'posts',
                    posted: created,
                    own: t => (t >= T0 + goneAt(i) * HOUR ? 'removed' : 'live'),
                })
            }).reverse()
        await setUpTabs({
            viewer: who !== 'signed out',
            json: who === 'signed out',
            interval,
            comments: T0 => [...(tab === 'comments' ? items(T0) : []), commentOf('t1_pub1', T0 - 30 * DAY)],
            posts: T0 => (tab === 'posts' ? items(T0) : []),
            local: T0 => ({
                items_u_alice: Object.fromEntries(
                    items(T0)
                        .filter(c => c.created < T0)
                        .map(c => [c.id, record(c.created, c.post, c.subreddit)]),
                ),
            }),
        })
        const told = new Set()
        for (let m = 0; m <= HOURS * 60; m += interval) {
            await checkAt(m)
            for (const { i } of __getSyncStorage().changes_u_alice || []) told.add(i)
        }
        const removals = Array.from({ length: BEFORE }, (_, i) => i).filter(i => goneAt(i) < Infinity)
        expect([...told].sort()).toEqual(removals.map(nameOf))
    },
    60000,
)

// The order alone, of items given newest first, each read so many hours ago and
// its answer kept for so many
describe('the order', () => {
    const NOW = Date.UTC(2027, 2, 1)
    const orderOf = (items, isListed) => {
        const read = Object.entries(items).filter(([, { ago }]) => ago !== undefined)
        return inTurn(
            Object.keys(items),
            Object.fromEntries(
                read.map(([id, { ago, ...entry }]) => [id, { v: 'live', t: NOW - ago * HOUR, ...entry }]),
            ),
            Object.fromEntries(Object.entries(items).map(([id, { confirming }]) => [id, { confirming }])),
            id => (items[id].kept || 0) * HOUR,
            NOW,
            isListed,
        )
    }
    it('those being counted, then those never read, then whichever has waited the most times over', () => {
        const items = {
            once: { ago: 8, kept: 6 },
            twice: { ago: 5, kept: 2.5 },
            thrice: { ago: 1.5, kept: 0.5 },
            new2: {},
            new1: {},
            ahead: { ago: -5, kept: 1 },
            over: { ago: 1, kept: 0 },
            counted: { ago: 0.1, kept: 0.5, confirming: true },
        }
        expect(orderOf(items)).toEqual(['counted', 'new2', 'new1', 'ahead', 'over', 'thrice', 'twice', 'once'])
    })

    it('one being counted whose page says nothing, or can’t, waits its turn', () => {
        const items = {
            silent: { ago: 1, kept: 0.5, confirming: true, f: 5 },
            failed: { ago: 1, kept: 0.5, confirming: true, f: 4 },
            closed: { ago: 7, kept: 6, confirming: true, h: 2 },
            other: { ago: 3, kept: 1 },
        }
        expect(orderOf(items)).toEqual(['failed', 'other', 'silent', 'closed'])
    })

    it('posts still listed have every third turn, and the rest once nothing else waits', () => {
        const items = Object.fromEntries(['l1', 'l2', 'l3', 'l4', 'm1', 'm2', 'm3'].map(id => [id, {}]))
        expect(orderOf(items, id => id.startsWith('l'))).toEqual(['m1', 'm2', 'l1', 'm3', 'l2', 'l3', 'l4'])
    })
})
