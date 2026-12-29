// A community that's private when Reddit begins to refuse the JSON may open again
// while Reddit still refuses, and a removal there is told from then on, as it is
// anywhere else. Only the JSON says that a community is private, so its mark
// stayed on the person's items there, new ones too, and left them unchecked for as
// long as Reddit refused (the max review of 0.0.6.9). Now the mark goes once
// others' view lists one of them (own-pages.ts noteOpened). The community may
// close again, and a second account may be one of its members, so a profile that's
// empty to others is no sign of a shadowban then. Whole checks on
// tests/mocks/backup-tabs.js's fake Reddit, signed out, and with a second account
// on its pages or its JSON.
//
// One case is left: no view lists what the person hides on their profile, so
// their items in such a community go unchecked until the JSON is back.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { checkAt, commentOf, DAY, MIN, refuse, tearDown, USER } from '../mocks/backup-checks.js'
import { postOf, quickReads, setUpTabs, theirs } from '../mocks/backup-tabs.js'
import { REMOVED } from '../../src/src/common'
import { ownListKey } from '../../src/src/own-pages'

// A removal is told at the third check that sees it: the number, 3 to 5, is drawn
// as monitoring.ts loads
vi.hoisted(() => (Math.random = () => 0.1))

const HOUR = 60 * MIN
// By the minute: closed, the JSON refused, their pages read in its place, open
// again, and a removal there
const EVERY = 5
const SHUT = 10
const REFUSED = 30
const ON_PAGES = 50
const OPEN = 60
const TAKEN = 90
const TOLD = TAKEN + 2 * EVERY

const VIEWS = {
    'signed out': false,
    'a second account on its pages': true,
    'a second account on its JSON': 'json',
}

// Their items in the community, each [id, the minute it's made, the minute it's
// removed, another community's name], among others elsewhere unless these are all
// they have. shut: when it's closed, to all but a member, though others' lists may
// show its items on (staysListed). page: what a removed item's own page shows
// others. nsfw: the ids of their NSFW ones. at: what happens before a check.
const play = async ({
    viewer = false,
    items,
    shut = [[SHUT, OPEN]],
    isAll = false,
    isMember = false,
    staysListed = false,
    page = () => 'removed',
    nsfw = [],
    refused = REFUSED,
    until = 120,
    at = {},
}) => {
    let T0
    const minute = () => (Date.now() - T0) / MIN
    const isShut = () => shut.some(([from, to]) => minute() >= from && minute() < to)
    const there = ([id, made, out = Infinity, subreddit = 'closed']) => {
        const isClosed = () => subreddit === 'other' || isShut()
        const isOut = () => minute() >= out
        const created = T0 + made * MIN
        const options = {
            subreddit,
            posted: created,
            shown: () => !isOut() && (!isClosed() || staysListed),
            ...(isMember && { seen: () => !isOut() }),
            own: () => (isClosed() ? 'closed' : isOut() ? page(minute()) : 'live'),
        }
        const item = id.startsWith('t3_')
            ? postOf(id, created, options)
            : commentOf(id, created, { post: 't3_h00', ...options })
        const fields = () => ({
            subreddit_type: isClosed() ? 'private' : 'public',
            ...(nsfw.includes(id) && { over_18: true }),
        })
        return Object.assign(item, { fields })
    }
    const of = (kind, elsewhere) => start => {
        T0 = start
        const all = [...items.filter(([id]) => id.startsWith(kind)).map(there), ...(isAll ? [] : elsewhere())]
        return all.sort((a, b) => b.created - a.created)
    }
    await setUpTabs({
        interval: EVERY,
        viewer,
        json: true,
        comments: of('t1_', () => [commentOf('t1_pub', T0 - HOUR)]),
        posts: of('t3_', () => [postOf('t3_pub', T0 - 3 * DAY)]),
    })
    const warnings = []
    const marks = []
    for (let check = 0; check <= until; check += EVERY) {
        theirs.json = check < refused
        at[check]?.()
        await checkAt(check)
        const warning = __getLocalStorage().error_status
        if (warning && check >= ON_PAGES) warnings.push([check, warning])
        const list = __getLocalStorage()[ownListKey(USER)].items
        marks.push(list.filter(item => item.subreddit_type).map(item => item.name))
    }
    const told = (__getSyncStorage().changes_u_alice || []).map(({ i, g, o }) => [
        i,
        g,
        Math.floor((o - T0 / 1000) / 60),
    ])
    return { told: told.sort(), warnings, marks }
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

describe.each(Object.entries(VIEWS))('a community open again while Reddit refuses the JSON, %s', (_, viewer) => {
    it('its removals are told, of what was made there since too', async () => {
        const { told, warnings, marks } = await play({
            viewer,
            items: [
                ['t1_h01', -300],
                ['t1_h02', -240, TAKEN],
                ['t1_h09', 70, TAKEN],
                ['t3_h05', -600, TAKEN],
                ['t1_h03', -200, Infinity, 'other'],
            ],
        })
        expect(told).toEqual([
            ['t1_h02', REMOVED, TOLD],
            ['t1_h09', REMOVED, TOLD],
            // A check reads two pages with the login, and each item's own page is one
            ['t3_h05', REMOVED, TOLD + EVERY],
        ])
        expect(warnings).toEqual([])
        // Another community that's still private keeps its mark
        expect(marks.at(-1)).toEqual(['t1_h03'])
    })

    it('the removal of all they have there is told, which no view lists by then', async () => {
        const { told } = await play({ viewer, items: [['t1_h02', -240, TAKEN]] })
        expect(told).toEqual([['t1_h02', REMOVED, TOLD]])
    })

    it('closed once more, with all they have there: nothing is told, a shadowban neither', async () => {
        const { told, warnings } = await play({
            viewer,
            isAll: true,
            items: [
                ['t1_h01', -300],
                ['t3_h03', -3000],
                ['t3_h09', 70],
            ],
            shut: [
                [SHUT, OPEN],
                [TAKEN, Infinity],
            ],
            until: 240,
        })
        expect(told).toEqual([])
        expect(warnings).toEqual([])
    })
})

// An NSFW thread there says nothing of a comment the JSON called otherwise
it.each(Object.entries(VIEWS).filter(([, viewer]) => viewer !== 'json'))(
    'a removal there whose page says nothing at first is told once that page is read again, in half an hour, %s',
    async (_, viewer) => {
        const { told } = await play({
            viewer,
            items: [
                ['t1_h02', -240, TAKEN],
                ['t3_h06', -700],
            ],
            nsfw: ['t3_h06'],
            page: minute => (minute < TAKEN + EVERY ? 'notree' : 'removed'),
            until: 150,
        })
        expect(told).toEqual([['t1_h02', REMOVED, TOLD + 30]])
    },
)

describe('a community still closed while Reddit refuses the JSON', () => {
    // It's open to that account alone, so the logged-out view finds the profile
    // empty while it checks in that account's place
    it('listed by a second account that’s a member: once that account rests, nothing is told, a shadowban neither', async () => {
        const isViewer = kind => kind.startsWith('viewer:')
        const { told, warnings, marks } = await play({
            viewer: true,
            isMember: true,
            isAll: true,
            items: [
                ['t1_h01', -300],
                ['t3_h03', -3000],
            ],
            shut: [[SHUT, Infinity]],
            at: { [TAKEN]: () => refuse(isViewer), [TAKEN + 60]: () => refuse(() => false) },
            until: 240,
        })
        expect(marks.at(-1)).toEqual([])
        expect(told).toEqual([])
        expect(new Set(warnings.map(([, warning]) => warning))).toEqual(new Set(['viewer_unavailable']))
    })
})

it.each(Object.entries(VIEWS))(
    'while the JSON answers, it alone says whether a community is private, whatever others’ view lists, %s',
    async (_, viewer) => {
        const { marks } = await play({
            viewer,
            items: [['t1_h01', -300]],
            shut: [[SHUT, Infinity]],
            staysListed: true,
            refused: Infinity,
        })
        expect(marks.slice(SHUT / EVERY)).toEqual(marks.slice(SHUT / EVERY).map(() => ['t1_h01']))
    },
)
