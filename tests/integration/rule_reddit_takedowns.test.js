// A comment Reddit itself takes down is told as any removal is. Reddit leaves
// its author's name on it, so its own page read as a live one's, as the profile
// listing it still does: it was told only where a second account's JSON showed
// Reddit's mark, and called reapproved once Reddit refused that JSON. What tells
// it is Reddit's mark: in the JSON, their own list's too (removal_reason), and
// on its own page, a notice in place of its words. An author can type the same
// words, so the words alone say nothing. No check reads a page more than for a
// live comment. How a profile's card draws one isn't known, so a listing says
// nothing either way of one told by its mark.
// Whole checks on tests/mocks/backup-tabs.js's fake Reddit, signed out and with
// a second account.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { res } from '../mocks/responses.js'
import { answering, checkAt, commentOf, MIN, refuse, takenPage, tearDown, USER } from '../mocks/backup-checks.js'
import { postOf, quickReads, setUpTabs, theirs } from '../mocks/backup-tabs.js'
import { APPROVED, ChangeForStorage, REMOVED } from '../../src/src/common'
import { toRow } from '../../src/src/history-rows'
import { VIEWER_KEY } from '../../src/src/viewer'

// A removal is told at the third check that sees it: the number, 3 to 5, is
// drawn as monitoring.ts loads
vi.hoisted(() => (Math.random = () => 0.1))

const HOUR = 60 * MIN
const COMMENT = 't1_b01'
const REMOVAL = 'Your comment in r/pics was removed.'
const BACK = 'Your comment in r/pics was reapproved.'
// What Reddit's JSON says of one, as a login other than its author's got it
// (10-29): its words are gone, its author isn't
const MARK = { body: '[ Removed by Reddit ]', removal_reason: 'legal' }

const LISTS = { "Reddit's JSON": true, 'their profile pages': false }
const VIEWS = {
    'signed out': false,
    'a second account’s pages': true,
    'a second account’s JSON': 'json',
}
const PAGE_VIEWS = Object.keys(VIEWS).filter(view => VIEWS[view] !== 'json')
const each = (...lists) => lists.reduce((rows, list) => rows.flatMap(row => list.map(value => [...row, value])), [[]])
const SHOWN = ['listed', 'hidden']
// Communities others' view can't judge a comment in
const CLASSES = {
    NSFW: { over_18: true },
    quarantined: { quarantine: true },
    private: { subreddit_type: 'private' },
}

// Checks every 5 minutes: their comment, age hours old, taken down at TAKEN, is
// told at TOLD.
// 'hidden', their profile shows others none of it, so others' view reads its
// own page. newer, how many comments they've made since. The rest is what the
// JSON says of it (backup-tabs.js).
const EVERY = 5
const TAKEN = 10
const TOLD = TAKEN + 2 * EVERY
let T0
const setUp = async ({
    list = "Reddit's JSON",
    view = 'signed out',
    shown = 'listed',
    age = 2,
    newer = 1,
    only,
    own,
    firstPage,
    interval = EVERY,
    ...says
} = {}) => {
    await setUpTabs({
        firstPage,
        interval,
        json: LISTS[list],
        viewer: VIEWS[view],
        comments: start => {
            T0 = start
            const theirs = { ...commentOf(COMMENT, T0 - age * HOUR, { shown: shown === 'listed', own }), ...says }
            const older = commentOf('t1_a01', T0 - (age + 1) * HOUR)
            const since = Array.from({ length: newer }, (_, i) =>
                commentOf(`t1_c${(newer - i).toString(36).padStart(2, 0)}`, T0 - HOUR - i),
            )
            return only ? [theirs] : [...since, theirs, older]
        },
        posts: () => (only ? [] : [postOf('t3_a02', T0 - (age + 2) * HOUR)]),
    })
}
const theComment = () => theirs.comments.find(({ id }) => id === COMMENT)
// Reddit takes it down: its page, and what the JSON says of it, if anything
const takeDown = (says = {}) => Object.assign(theComment(), { own: 'taken', ...says })
const BY_OWN_JSON = { fields: MARK }
const BY_VIEWERS_JSON = { fields: { body: MARK.body }, seenFields: MARK }

// The checks from one minute to another: how many reads they made of each
// kind, and the minutes at which they read the comment itself
const run = async (from, to) => {
    const made = {}
    const readAt = new Set()
    for (let m = from; m < to; m += EVERY) {
        const kinds = await checkAt(m)
        const urls = globalThis.fetch.mock.calls.map(([url]) => String(url))
        for (const [i, kind] of kinds.entries()) {
            made[kind] = (made[kind] || 0) + 1
            if (urls[i].includes(COMMENT.slice(3))) readAt.add(m)
        }
    }
    return { made, readAt: [...readAt] }
}
const said = () => (__getLocalStorage().notification_log || []).map(({ message }) => message)
// The checks from a minute on, till one has it: the minute of the next
const till = async (from, has) => {
    let m = from
    for (; !has() && m < from + 600; m += EVERY) await checkAt(m)
    return m
}
const told = () =>
    (__getSyncStorage().changes_u_alice || []).map(({ i, g, o }) => [i, g, Math.floor((o - T0 / 1000) / 60)])
const recorded = () => __getSyncStorage().removed_u_alice
const counted = () => __getLocalStorage().items_u_alice?.[COMMENT]?.r
const deleteIt = (deleted = COMMENT) => (theirs.comments = theirs.comments.filter(({ id }) => id !== deleted))
const putBack = () => Object.assign(theComment(), { own: 'live', fields: undefined, seenFields: undefined })
// Synced storage as another computer's checks leave it, once it has told it
// removed, by its own JSON (a) or another view, or reapproved
const otherTells = (type, marks) => {
    const sync = __getSyncStorage()
    const [from, to] = type === REMOVED ? ['approved', 'removed'] : ['removed', 'approved']
    const { c, p } = sync[`${from}_u_alice`][COMMENT]
    sync[`${to}_u_alice`][COMMENT] = { c, u: true, p, ...marks }
    delete sync[`${from}_u_alice`][COMMENT]
    sync.changes_u_alice.push({ i: COMMENT, o: Date.now() / 1000, g: type, n: null })
}
const itsPage = html =>
    answering((kind, url) =>
        /^(public|viewer):item$/.test(kind) && url.includes(COMMENT.slice(3)) ? res(200, html, 'text/html') : undefined,
    )

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    quickReads()
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    tearDown()
})

describe('a comment Reddit takes down is told once', () => {
    it.each(each(Object.keys(LISTS), Object.keys(VIEWS)))(
        'hidden on the profile, by its own page or thread: their list from %s, checked by %s',
        async (list, view) => {
            await setUp({ list, view, shown: 'hidden' })
            await run(0, TAKEN)
            takeDown(BY_VIEWERS_JSON)
            await run(TAKEN, 400)
            expect(told().map(([id, type]) => [id, type])).toEqual([[COMMENT, REMOVED]])
            expect(said()).toEqual([REMOVAL])
        },
    )
    it.each(Object.keys(VIEWS))('still listed, by the mark in their own JSON, with their words: %s', async view => {
        await setUp({ view })
        await run(0, TAKEN)
        takeDown(BY_OWN_JSON)
        await run(TAKEN, 60)
        expect(told()).toEqual([[COMMENT, REMOVED, TOLD]])
        expect(said()).toEqual([REMOVAL])
        const change = new ChangeForStorage({ object: __getSyncStorage().changes_u_alice[0] })
        expect(toRow(Object.assign(change, { user: USER }), __getLocalStorage()).text).toBe('Words')
    })
    it.each(Object.keys(VIEWS))('as Reddit refuses their JSON partway through its count: %s', async view => {
        await setUp({ view })
        await run(0, TAKEN)
        takeDown(BY_OWN_JSON)
        await run(TAKEN, TAKEN + EVERY)
        expect(counted()).toBe(1)
        theirs.json = false
        await run(TAKEN + EVERY, 400)
        expect(said()).toEqual([REMOVAL])
        expect(recorded()[COMMENT]).toMatchObject({ a: 1, m: 1 })
    })
    it.each(each(Object.keys(CLASSES), Object.keys(VIEWS)))(
        'in a community that’s %s, which others’ view can’t judge, by that mark, and so is its end: %s',
        async (kind, view) => {
            await setUp({ view, shown: 'hidden', own: 'gate', fields: CLASSES[kind] })
            await run(0, TAKEN)
            theComment().fields = { ...CLASSES[kind], ...MARK }
            await run(TAKEN, 60)
            theComment().fields = CLASSES[kind]
            await run(60, 120)
            expect(told()).toEqual([
                [COMMENT, REMOVED, TOLD],
                [COMMENT, APPROVED, 60 + EVERY],
            ])
        },
    )
})

// 0.0.6.4 and earlier took one for standing, so an approval of theirs says
// nothing of it. The first list of a version that can tell shows the ones already
// down: an older one of those is told as an install's older finds are, not as
// news, though it was taken down years ago (the review of 0.0.6.5)
describe('one that was down before the update', () => {
    const OLDER = '1 older removed posts or comments found in your history. Click to review.'
    const DAYS = { age: 72 }
    // What they leave: the comment approved, and a list with none of Reddit's
    // marks, which those before 0.0.6.4 don't keep at all. An update sends no
    // summary of an install's (background.ts onInstalled).
    const FROM = {
        '0.0.6.4': local => delete local.own_list_u_alice.marks,
        'an earlier version': local => delete local.own_list_u_alice,
    }
    const update = (version = '0.0.6.4') => {
        const local = __getLocalStorage()
        FROM[version](local)
        local.backlog_summary = { initialBacklogNotified: true, summarySent: true }
    }
    const onIcon = () => recorded()?.[COMMENT]?.u

    it.each(each(Object.keys(FROM), Object.keys(VIEWS), SHOWN))(
        'is told once, as an older find: from %s, %s, %s',
        async (version, view, shown) => {
            await setUp({ view, shown, ...DAYS })
            await run(0, TAKEN)
            takeDown(BY_OWN_JSON)
            update(version)
            await run(TAKEN, 200)
            expect(told()).toEqual([[COMMENT, REMOVED, TOLD]])
            expect(said()).toEqual([OLDER])
            expect(onIcon()).toBe(true)
        },
    )
    it.each([
        ['is news when it’s under two days old', { age: 47 }],
        ['is news when it was put back meanwhile', DAYS, 40],
    ])('%s', async (_, age, back) => {
        await setUp(age)
        await run(0, TAKEN)
        takeDown(BY_OWN_JSON)
        update()
        if (back) {
            // One check has seen it down, and the next ones see it up
            await run(TAKEN, TAKEN + EVERY)
            putBack()
            await run(TAKEN + EVERY, back)
            takeDown(BY_OWN_JSON)
        }
        await run(back || TAKEN, 100)
        expect(said()).toEqual([REMOVAL])
    })
    it('leaves one taken down after that first list news, whatever its age', async () => {
        await setUp(DAYS)
        await run(0, TAKEN)
        update()
        await run(TAKEN, 30)
        takeDown(BY_OWN_JSON)
        await run(30, 100)
        expect(said()).toEqual([REMOVAL])
    })
    it('nor does a time on their profile pages make a later one old', async () => {
        await setUp(DAYS)
        await run(0, TAKEN)
        theirs.json = false
        await run(TAKEN, 40)
        expect(__getLocalStorage().own_list_on_pages).toBeTruthy()
        takeDown(BY_OWN_JSON)
        theirs.json = true
        await run(40, 400)
        expect(said()).toEqual([REMOVAL])
    })
    it.each([
        [
            'others’ view fails at that first list',
            () => refuse(kind => /^public:/.test(kind)),
            () => refuse(() => false),
        ],
        ['Reddit refuses their JSON until later', () => (theirs.json = false), () => (theirs.json = true)],
    ])('is still an older find where %s', async (_, refused, answered) => {
        await setUp(DAYS)
        await run(0, TAKEN)
        takeDown(BY_OWN_JSON)
        update()
        refused()
        await run(TAKEN, 40)
        expect(said()).toEqual([])
        answered()
        await run(40, 400)
        expect(said()).toEqual([OLDER])
    })
    it('is still an older find where its approval stays on at first, as browsers refuse a write now and then', async () => {
        await setUp(DAYS)
        await run(0, TAKEN)
        takeDown(BY_OWN_JSON)
        update()
        const { sync } = browserMock.storage
        const { set } = sync
        let refused = 0
        vi.spyOn(sync, 'set').mockImplementation(async items => {
            if (Object.keys(items).join() === 'approved_u_alice' && refused++ < 2) throw new Error('write limit')
            return set(items)
        })
        await run(TAKEN, 100)
        expect(refused).toBe(3)
        expect(said()).toEqual([OLDER])
    })
    // Reddit lists the newest 100 alone, so it was on none till now
    it.each([...Object.keys(VIEWS).map(view => [view, false]), ['signed out', true]])(
        'is still an older find when it comes back into the newest 100 as they delete a newer one: %s, with an older post pinned: %s',
        async (view, pinned) => {
            await setUp({ ...DAYS, view, newer: pinned ? 99 : 100 })
            theirs.posts[0].pinned = pinned
            __getSyncStorage().approved_u_alice[COMMENT] = { c: theComment().created / 1000, u: false }
            update()
            takeDown(BY_OWN_JSON)
            await run(0, 30)
            expect(said()).toEqual([])
            deleteIt('t1_c01')
            await run(30, 100)
            expect(told().map(([id, type]) => [id, type])).toEqual([[COMMENT, REMOVED]])
            expect(said()).toEqual([OLDER])
        },
    )
    it('is only counted on the icon where removals don’t notify', async () => {
        await setUp(DAYS)
        __getSyncStorage().options.removal_status.notify = false
        await run(0, TAKEN)
        takeDown(BY_OWN_JSON)
        update()
        await run(TAKEN, 100)
        expect([said(), onIcon()]).toEqual([[], true])
    })
    it('is told of where an older one moderators removed isn’t, which the icon alone counts, as before', async () => {
        await setUp({ ...DAYS, shown: 'hidden', own: 'removed' })
        update()
        await run(0, 100)
        expect([said(), onIcon()]).toEqual([[], true])
    })
    it('is told with the older ones moderators removed that the same check found, as the icon counts them all', async () => {
        await setUp(DAYS)
        takeDown(BY_OWN_JSON)
        Object.assign(
            theirs.comments.find(({ id }) => id === 't1_a01'),
            { shown: false, own: 'removed' },
        )
        update()
        await run(0, 100)
        expect(Object.keys(recorded()).sort()).toEqual(['t1_a01', COMMENT])
        expect(said()).toEqual([OLDER.replace('1', '2')])
    })
    // Vitest fails the run on a rejection nothing catches
    it('is counted on the icon alone when what the install said can’t be read', async () => {
        await setUp(DAYS)
        await run(0, TAKEN)
        takeDown(BY_OWN_JSON)
        update()
        const { get } = browserMock.storage.local
        vi.spyOn(browserMock.storage.local, 'get').mockImplementation(async keys => {
            if ('backlog_summary' in Object(keys)) throw new Error('storage failed')
            return get(keys)
        })
        await run(TAKEN, 100)
        expect([said(), onIcon()]).toEqual([[], true])
    })
    it('is in an install’s summary alone while that one is still to come', async () => {
        await setUp(DAYS)
        __getLocalStorage().backlog_summary = { installedAt: Date.now() }
        takeDown(BY_OWN_JSON)
        await run(0, 200)
        expect(said()).toEqual([OLDER.replace('removed', 'removed/locked')])
    })
})

describe('one told is called reapproved only once it’s back', () => {
    // Told by the second account's JSON, and then checked by a view that lists
    // it on, or by its own page
    const AFTER = {
        'Reddit refuses the second account’s JSON': () => (theirs.viewerJson = false),
        'the second account is disconnected': () => delete __getLocalStorage()[VIEWER_KEY],
    }
    it.each(each(Object.keys(AFTER), Object.keys(LISTS), SHOWN))(
        'not as %s: their list from %s, %s',
        async (what, list, shown) => {
            await setUp({ list, shown, view: 'a second account’s JSON' })
            await run(0, TAKEN)
            takeDown(BY_VIEWERS_JSON)
            await run(TAKEN, 60)
            expect(said()).toEqual([REMOVAL])
            AFTER[what]()
            await run(60, 600)
            expect(said()).toEqual([REMOVAL])
            expect(recorded()).toHaveProperty(COMMENT)
        },
    )
    it.each(each(PAGE_VIEWS, SHOWN))('not as Reddit refuses the JSON that told it: %s, %s', async (view, shown) => {
        await setUp({ view, shown })
        await run(0, TAKEN)
        takeDown(BY_OWN_JSON)
        await run(TAKEN, 60)
        theirs.json = false
        await run(60, 600)
        expect(said()).toEqual([REMOVAL])
        expect(recorded()).toHaveProperty(COMMENT)
    })
    it.each(each(Object.keys(LISTS), PAGE_VIEWS))(
        'not as they show their comments on their profile again: their list from %s, %s',
        async (list, view) => {
            await setUp({ list, view, shown: 'hidden' })
            await run(0, TAKEN)
            takeDown()
            await run(TAKEN, 200)
            expect(said()).toEqual([REMOVAL])
            theComment().shown = true
            await run(200, 700)
            expect(said()).toEqual([REMOVAL])
        },
    )
    // Told by the other's own JSON (a), which this one's says too while Reddit
    // answers it, or by another view
    it.each(each(Object.keys(LISTS), PAGE_VIEWS, [{ a: 1, m: 1 }, { m: 1 }]))(
        'not on another computer, which still lists it: their list from %s, %s, marked %o',
        async (list, view, marks) => {
            await setUp({ list, view })
            await run(0, TAKEN)
            otherTells(REMOVED, marks)
            takeDown(marks.a && BY_OWN_JSON)
            await run(TAKEN, 300)
            expect(told().length).toBe(1)
            expect(recorded()[COMMENT]).toMatchObject(marks)
        },
    )
    it.each(each(Object.keys(CLASSES), Object.keys(VIEWS)))(
        'not on another computer that Reddit refuses the JSON, in a community that’s %s: %s',
        async (kind, view) => {
            await setUp({ view, shown: 'hidden', own: 'gate', fields: CLASSES[kind] })
            await run(0, TAKEN)
            theirs.json = false
            await run(TAKEN, 60)
            otherTells(REMOVED, { a: 1, m: 1 })
            theComment().fields = { ...CLASSES[kind], ...MARK }
            await run(60, 400)
            expect(told().map(([, type]) => type)).toEqual([REMOVED])
            // Its JSON's word, once Reddit answers it again
            theirs.json = true
            theComment().fields = CLASSES[kind]
            await run(400, 900)
            expect(told().map(([, type]) => type)).toEqual([REMOVED, APPROVED])
        },
    )
    // By the JSON at the second check that says so, by its own page once that's
    // read again
    it.each([
        ['their own JSON', 'signed out', 'listed', BY_OWN_JSON],
        ['their own JSON', 'a second account’s pages', 'listed', BY_OWN_JSON],
        ['the second account’s JSON', 'a second account’s JSON', 'listed', BY_VIEWERS_JSON],
        ['its thread', 'a second account’s JSON', 'hidden', BY_VIEWERS_JSON],
        ['its own page', 'signed out', 'hidden', {}],
        ['its own page', 'a second account’s pages', 'hidden', {}],
    ])('put back up, it’s told once, by %s: %s, %s', async (by, view, shown, says) => {
        await setUp({ view, shown })
        await run(0, TAKEN)
        takeDown(says)
        await run(TAKEN, 200)
        expect(said()).toEqual([REMOVAL])
        putBack()
        await run(200, 900)
        expect(said()).toEqual([REMOVAL, BACK])
        if (shown === 'listed') expect(told()[1]).toEqual([COMMENT, APPROVED, 200 + EVERY])
    })
})

// What was kept of it from before then, a reading of its page or the mark their
// JSON last gave, is no removal of its own
describe('one back up isn’t told removed again', () => {
    const SWITCH = {
        'Reddit refuses the second account’s JSON for a while': on => (theirs.viewerJson = on),
        'the second account is disconnected for a while': on => {
            const local = __getLocalStorage()
            if (on) local[VIEWER_KEY] = local.aside
            else {
                local.aside = local[VIEWER_KEY]
                delete local[VIEWER_KEY]
            }
        },
    }
    // Hours old, so that a reading of its page is kept for hours
    const OLDER = { shown: 'hidden', age: 20 }
    it.each(Object.keys(SWITCH))('by the view that comes back, as %s', async what => {
        await setUp({ ...OLDER, view: 'a second account’s JSON' })
        await run(0, TAKEN)
        takeDown(BY_VIEWERS_JSON)
        const removed = await till(TAKEN, () => said().length === 1)
        putBack()
        SWITCH[what](false)
        const back = await till(removed, () => said().length === 2)
        SWITCH[what](true)
        await run(back, back + 400)
        expect(said()).toEqual([REMOVAL, BACK])
    })
    it.each(each(Object.keys(LISTS), Object.keys(VIEWS)))(
        'where another computer told it’s back: their list from %s, %s',
        async (list, view) => {
            await setUp({ list, view, shown: 'hidden' })
            await run(0, TAKEN)
            takeDown(BY_VIEWERS_JSON)
            await run(TAKEN, 200)
            expect(said()).toEqual([REMOVAL])
            putBack()
            otherTells(APPROVED)
            await run(200, 700)
            expect(said()).toEqual([REMOVAL])
        },
    )
    it.each(each(Object.keys(VIEWS), SHOWN))(
        'where another computer told it’s back, by the mark their JSON gave before Reddit refused it: %s, %s',
        async (view, shown) => {
            await setUp({ view, shown })
            await run(0, TAKEN)
            takeDown(BY_OWN_JSON)
            await run(TAKEN, 40)
            theirs.json = false
            // Till then that mark keeps it told, with no read of its page
            expect((await run(40, 200)).readAt).toEqual([])
            expect(said()).toEqual([REMOVAL])
            putBack()
            otherTells(APPROVED)
            await run(200, 700)
            expect(said()).toEqual([REMOVAL])
        },
    )
    it.each(each(Object.keys(LISTS), Object.keys(VIEWS)))(
        'where another computer told both before its count here was up: their list from %s, %s',
        async (list, view) => {
            await setUp({ ...OLDER, list, view })
            await run(0, TAKEN)
            takeDown(BY_VIEWERS_JSON)
            const m = await till(TAKEN, counted)
            otherTells(REMOVED, { m: 1 })
            await run(m, m + 2 * EVERY)
            putBack()
            otherTells(APPROVED)
            await run(m + 2 * EVERY, m + 500)
            expect(said()).toEqual([])
        },
    )
    // The mark is still kept then, and holds up a count of its own alone
    const comeBack = async (view, shown) => {
        await setUp({ view, shown })
        await run(0, TAKEN)
        takeDown(BY_OWN_JSON)
        await run(TAKEN, 40)
        theirs.json = false
        await run(40, 200)
        putBack()
        otherTells(APPROVED)
        await run(200, 300)
        expect(said()).toEqual([REMOVAL])
        // Others don't see it, on their profile or its own page
        Object.assign(theComment(), { shown: false, own: 'removed' })
    }
    it.each(each(Object.keys(VIEWS), SHOWN))(
        'by that mark, as others’ view misses it once since: %s, %s',
        async (view, shown) => {
            await comeBack(view, shown)
            const m = await till(300, counted)
            Object.assign(theComment(), { shown: shown === 'listed', own: 'live' })
            await run(m, m + 400)
            expect(said()).toEqual([REMOVAL])
        },
    )
    it.each(each(Object.keys(VIEWS), SHOWN))(
        'and a moderators’ removal since is told, and its end, while Reddit still refuses that JSON: %s, %s',
        async (view, shown) => {
            await comeBack(view, shown)
            const m = await till(300, () => said().length === 2)
            Object.assign(theComment(), { shown: shown === 'listed', own: 'live' })
            // Said once before, "reapproved" needs some 60 checks in a row
            await run(m, m + 600)
            expect(said()).toEqual([REMOVAL, REMOVAL, BACK])
        },
    )
    it.each(Object.keys(VIEWS))('nor is what was kept a failed read, so a count of those ends: %s', async view => {
        // With no post of theirs, whose thread a second account may read then
        await setUp({ ...OLDER, view, only: !!VIEWS[view] })
        await run(0, TAKEN)
        takeDown(BY_VIEWERS_JSON)
        const m = await till(TAKEN, () => said().length)
        putBack()
        otherTells(APPROVED)
        const local = __getLocalStorage()
        const [key, count] = VIEWS[view]
            ? ['viewer_thread_consecutive_failures', { token: local[VIEWER_KEY].token, failures: 4 }]
            : ['absent_verify_consecutive_failures', 4]
        local[key] = count
        expect((await run(m, m + EVERY)).readAt).toEqual([])
        expect(local[key]).toBeUndefined()
    })
    it.each(each(Object.keys(VIEWS), SHOWN, ['its page', 'their JSON']))(
        'taken down and back while removals weren’t tracked: %s, %s, by %s',
        async (view, shown, by) => {
            await setUp({ ...OLDER, view, shown })
            await run(0, TAKEN)
            const track = on => (__getSyncStorage().options.removal_status.track = on)
            track(false)
            takeDown(by === 'its page' ? BY_VIEWERS_JSON : BY_OWN_JSON)
            // Its page is read by then
            await run(TAKEN, 180)
            if (by === 'their JSON') theirs.json = false
            await run(180, 190)
            putBack()
            track(true)
            await run(190, 600)
            expect(said()).toEqual([])
        },
    )
    it.each(Object.keys(VIEWS))('taken down once more, it’s told again: %s', async view => {
        await setUp({ view, shown: 'hidden' })
        await run(0, TAKEN)
        takeDown(BY_VIEWERS_JSON)
        await run(TAKEN, 200)
        putBack()
        await run(200, 600)
        expect(said()).toEqual([REMOVAL, BACK])
        takeDown(BY_VIEWERS_JSON)
        await run(600, 1200)
        expect(said()).toEqual([REMOVAL, BACK, REMOVAL])
    })
})

// A computer on a version from before Reddit's mark was read sees it live, so
// for as long as it's down it calls each telling of it reapproved
describe('one still down that another computer calls reapproved each time', () => {
    const DAY = 24 * 60
    const HOW = {
        'by their JSON, listed': { marks: BY_OWN_JSON },
        'by their JSON, in an NSFW community': {
            shown: 'hidden',
            own: 'gate',
            fields: CLASSES.NSFW,
            marks: BY_OWN_JSON,
        },
        'by a second account’s JSON': { view: 'a second account’s JSON', marks: BY_VIEWERS_JSON },
        'by its own page': { shown: 'hidden', marks: BY_VIEWERS_JSON },
        'by its own page, their list from their profile pages': { list: 'their profile pages', shown: 'hidden' },
    }
    const calledBack = async (from, to) => {
        for (let m = from; m < to; m += EVERY) {
            await run(m, m + EVERY)
            if (COMMENT in recorded()) otherTells(APPROVED)
        }
    }
    const start = async ({ marks = {}, ...options }) => {
        await setUp(options)
        await run(0, TAKEN)
        const fields = { ...options.fields, ...marks.fields }
        Object.assign(theComment(), { own: options.own || 'taken', ...marks, fields })
    }
    it.each(Object.keys(HOW))('is told once a day: %s', async how => {
        await start(HOW[how])
        // A page is read again after an eighth of its comment's age, as a live one's is
        const within = how.includes('own page') ? 4 * 60 : 30
        await calledBack(TAKEN, TAKEN + DAY + within)
        const [first, second] = told().flatMap(([, type, at]) => (type === REMOVED ? [at] : []))
        expect(said()).toEqual([REMOVAL, REMOVAL])
        expect(second - first).toBeGreaterThanOrEqual(DAY)
    })
    it('is told no sooner for being locked meanwhile', async () => {
        await start(HOW['by their JSON, listed'])
        await calledBack(TAKEN, 60)
        theComment().fields = { ...MARK, locked: true }
        await calledBack(60, 600)
        expect(said()).toEqual([REMOVAL, 'Your comment in r/pics was locked.'])
    })
    it('nor for one answer of their JSON without its mark', async () => {
        await start(HOW['by their JSON, listed'])
        await run(TAKEN, 60)
        theComment().fields = undefined
        await run(60, 60 + EVERY)
        theComment().fields = MARK
        await run(60 + EVERY, 80)
        await calledBack(80, 600)
        expect(said()).toEqual([REMOVAL])
    })
    it.each(Object.keys(HOW))('is told at once when it’s taken down again: %s', async how => {
        await start(HOW[how])
        const down = { ...theComment() }
        await calledBack(TAKEN, 60)
        expect(said()).toEqual([REMOVAL])
        Object.assign(theComment(), { own: HOW[how].own || 'live', fields: HOW[how].fields, seenFields: undefined })
        await run(60, 240)
        Object.assign(theComment(), down)
        await run(240, 360)
        expect(said()).toEqual([REMOVAL, REMOVAL])
    })
    // Its page is read again as soon as a live one's, and shows it
    it.each(each(Object.keys(LISTS), Object.keys(VIEWS)))(
        'is told when moderators remove it too: their list from %s, %s',
        async (list, view) => {
            await start({ list, view, shown: 'hidden', marks: BY_VIEWERS_JSON })
            await calledBack(TAKEN, 60)
            expect(said()).toEqual([REMOVAL])
            Object.assign(theComment(), { own: 'removed', fields: undefined, seenFields: undefined })
            await run(60, 100)
            expect(said()).toEqual([REMOVAL, REMOVAL])
        },
    )
})

it.each(each(Object.keys(LISTS), Object.keys(VIEWS)))(
    'one moderators removed and put back is told the same day when Reddit takes it down: their list from %s, %s',
    async (list, view) => {
        await setUp({ list, view, shown: 'hidden', own: 'removed' })
        await run(0, 60)
        putBack()
        await run(60, 240)
        expect(said()).toEqual([REMOVAL, BACK])
        takeDown(BY_VIEWERS_JSON)
        await run(240, 360)
        expect(said()).toEqual([REMOVAL, BACK, REMOVAL])
    },
)

describe('nothing is told of', () => {
    it.each(each(Object.keys(VIEWS), SHOWN))(
        'Reddit’s own words where their author typed them: %s, %s',
        async (view, shown) => {
            await setUp({ view, shown, fields: { body: MARK.body } })
            itsPage(takenPage(COMMENT, { kind: 'live', text: MARK.body }))
            await run(0, 200)
            expect(told()).toEqual([])
        },
    )
    it.each(PAGE_VIEWS)('a notice in place of its words that names someone else: %s', async view => {
        await setUp({ view, shown: 'hidden' })
        itsPage(takenPage(COMMENT, { notice: 'Comment from an account you blocked' }))
        await run(0, 200)
        expect(told()).toEqual([])
    })
    it.each(each(Object.keys(LISTS), Object.keys(VIEWS)))(
        'one its author deletes while its removal is counted: their list from %s, %s',
        async (list, view) => {
            await setUp({ list, view, shown: 'hidden' })
            await run(0, TAKEN)
            takeDown(BY_VIEWERS_JSON)
            let m = TAKEN
            for (; !counted() && m < 400; m += EVERY) await checkAt(m)
            expect(counted()).toBe(1)
            deleteIt()
            await run(m, m + 400)
            expect(told()).toEqual([])
        },
    )
    // Past the first page of their list, only its own page says who took it down
    it.each(PAGE_VIEWS)('one its author deletes, though Reddit’s mark on it was counted once: %s', async view => {
        await setUp({ view, shown: 'hidden', firstPage: { comments: 1 } })
        await run(0, TAKEN)
        takeDown(BY_OWN_JSON)
        await run(TAKEN, TAKEN + EVERY)
        expect(counted()).toBe(1)
        Object.assign(theComment(), { own: 'live', fields: undefined })
        await run(TAKEN + EVERY, 60)
        expect(counted()).toBe(0)
        theirs.json = false
        await run(60, 200)
        deleteIt()
        await run(200, 700)
        expect(told()).toEqual([])
    })
    it.each(PAGE_VIEWS)(
        'one its author deletes between checks 3 hours apart, once its notice was counted: %s',
        async view => {
            const pages = { list: 'their profile pages', firstPage: { comments: 1 }, interval: 180 }
            await setUp({ ...pages, view, shown: 'hidden' })
            let m = 0
            for (; m < 720; m += 180) await checkAt(m)
            theComment().own = 'taken'
            for (; !counted() && m < 3600; m += 180) await checkAt(m)
            expect(counted()).toBe(1)
            deleteIt()
            for (const end = m + 1800; m < end; m += 180) await checkAt(m)
            expect(told()).toEqual([])
        },
    )
    it('Reddit’s notice in the view of a second account that moderates there, as any other of its views', async () => {
        await setUp({ view: 'a second account’s pages', shown: 'hidden' })
        itsPage(takenPage(COMMENT, { moderator: 'drawn' }))
        await run(0, 200)
        expect(told()).toEqual([])
    })
})

it.each(Object.keys(VIEWS))(
    'an empty profile isn’t called a shadowban by its page, which names its author: %s',
    async view => {
        await setUp({ list: 'their profile pages', view, shown: 'hidden', only: true, own: 'taken', seenFields: MARK })
        await run(0, 60)
        expect(__getLocalStorage().error_status).toBeUndefined()
    },
)

describe('no page is read more than for a live comment', () => {
    it.each(each(Object.keys(LISTS), Object.keys(VIEWS), SHOWN, ['its own mark alone', 'their own JSON’s too']))(
        'their list from %s, %s, %s, %s',
        async (list, view, shown, by) => {
            const reads = async taken => {
                await setUp({ list, view, shown })
                const before = await run(0, TAKEN)
                if (taken) takeDown(by === 'its own mark alone' ? BY_VIEWERS_JSON : BY_OWN_JSON)
                return { before, after: await run(TAKEN, 700) }
            }
            const live = await reads(false)
            const taken = await reads(true)
            expect(taken.before).toEqual(live.before)
            for (const [kind, count] of Object.entries(taken.after.made)) {
                expect(count, kind).toBeLessThanOrEqual(live.after.made[kind] || 0)
            }
            // Their own JSON says it all
            if (by !== 'its own mark alone' && LISTS[list]) expect(taken.after.readAt).toEqual([])
        },
    )
    it.each(Object.keys(VIEWS))('nor one that’s two days old, whose page is read every 6 hours: %s', async view => {
        const reads = async taken => {
            await setUp({ view, shown: 'hidden', age: 48 })
            await run(0, TAKEN)
            if (taken) takeDown(BY_VIEWERS_JSON)
            return (await run(TAKEN, 1500)).readAt.length
        }
        const live = await reads(false)
        expect(live).toBe(4)
        expect(await reads(true)).toBe(live)
    })
    // Past the first page of their list, their own view of an item is read to
    // tell their deletion from a removal, once one is counted. Reddit's mark
    // says by itself that it's no deletion.
    it.each([
        ['signed out', 'taken', undefined],
        ['a second account’s pages', 'taken', undefined],
        ['signed out', 'removed', 1],
        ['a second account’s pages', 'removed', 1],
    ])('nor its page as they see it, past the first page of their list: %s, %s', async (view, own, reads) => {
        await setUp({ list: 'their profile pages', view, shown: 'hidden', firstPage: { comments: 1 } })
        await run(0, 60)
        theComment().own = own
        const { made } = await run(60, 500)
        expect(said()).toEqual([REMOVAL])
        expect(made['own:item']).toBe(reads)
    })
    it.each(PAGE_VIEWS)(
        'nor once it was locked at the same check, before Reddit refused their JSON: %s',
        async view => {
            await setUp({ view, shown: 'hidden', firstPage: { comments: 1 } })
            await run(0, TAKEN)
            takeDown({ ...BY_OWN_JSON, locked: true })
            await run(TAKEN, TAKEN + EVERY)
            expect(counted()).toBe(1)
            theirs.json = false
            const { made } = await run(TAKEN + EVERY, 400)
            expect(said()).toContain(REMOVAL)
            expect(made['own:item']).toBeUndefined()
        },
    )
    it.each(Object.keys(VIEWS))('its page, which says so for good, isn’t read again to count it: %s', async view => {
        await setUp({ view, shown: 'hidden' })
        await run(0, TAKEN)
        takeDown(BY_VIEWERS_JSON)
        const { readAt } = await run(TAKEN, 700)
        expect(told()).toEqual([[COMMENT, REMOVED, readAt[0] + 2 * EVERY]])
        // Only to see whether it's back, as a moderators' removal's is
        expect(readAt.slice(1).map((m, i) => m - readAt[i])).toEqual(readAt.slice(1).map(() => 120))
    })
    it('the log of a second account’s reads counts it as removed', async () => {
        const log = vi.spyOn(console, 'log').mockImplementation(() => {})
        await setUp({ view: 'a second account’s JSON', shown: 'hidden', own: 'taken', seenFields: MARK })
        await checkAt(0) // and their post's, a young one's, live
        const lines = log.mock.calls.map(([line]) => String(line)).filter(line => /thread reads/.test(line))
        log.mockRestore()
        expect(lines).toEqual([expect.stringContaining('(1 live, 1 removed, 0 unknown)')])
    })
})
