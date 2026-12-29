// While Reddit refuses the person's list as JSON, a comment or post past its
// tab's first page that others no longer see is told as removed once its own
// page shows it's still there, so not deleted by them (own-pages.ts confirm).
// While Reddit refuses those pages alone, its removal waits: one of minute 60
// was told at 784, with nothing up (round 7). So a warning says so (the owner,
// 12-28): from the fifth check in a row that asked for some and got none, to the
// first that gets one, only while a removal waits for one, never in place of a
// warning that says more, and for no request more. One item's page that fails
// five times by itself brings it too, whatever the others' did, but for a day
// alone, as that's then Reddit's answer for that item. Whole checks on
// tests/mocks/backup-tabs.js's fake Reddit, signed out and with a second account.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __getLocalStorage, __getSyncStorage, __resetStorage } from '../mocks/webextension-polyfill.js'
import { commentsPage } from '../mocks/public-profile.js'
import { blockPage, page, res } from '../mocks/responses.js'
import { getDiagEntries } from '../mocks/diag-entries.js'
import {
    answering,
    checkAt,
    closedCommunityPage,
    commentOf,
    MIN,
    NO_TREE,
    refuse,
    tabPage,
    tearDown,
    USER,
} from '../mocks/backup-checks.js'
import { LAST_COMMENT, LAST_POST, postOf, quickReads, setUpTabs, SMALL, theirs } from '../mocks/backup-tabs.js'
import { lookupWarningToKeep, recordOwnItemPagesOutcome, viewerCheckedLast } from '../../src/src/lookup-status'
import { CAPABILITY_REST_KEY } from '../../src/src/news'
import { ownListKey } from '../../src/src/own-pages'
import { WARNING_STATUSES } from '../../src/src/popup-notices'

const HOUR = 60 * MIN
const WARNING = 'own_item_pages_failing'
const warning = () => __getLocalStorage().error_status
const count = () => __getLocalStorage().own_item_page_failures
const isItem = kind => kind === 'own:item'
const theirsOnList = () => __getLocalStorage()[ownListKey(USER)].items.map(({ name }) => name)
// Every so many minutes from one to another, that one too
const each = (from, to, every = 1) =>
    Array.from({ length: Math.floor((to - from) / every) + 1 }, (_, i) => from + i * every)

// 30 comments and 30 posts, so many hours apart, more than a tab's first page
// shows, the last of each past it. Others no longer see the removed ones from a
// minute on, or each from its own.
const setUp = ({ removed = [LAST_COMMENT], removedAt = 60, apart = 1, ...context } = {}) => {
    const thirty = (make, last, after) => T0 =>
        each(1, 30).map(i => {
            const id = i === 30 ? last : `${last.slice(0, 3)}b${100 - i}`
            const isLive = t => !removed.includes(id) || t < T0 + (removedAt[id] ?? removedAt) * MIN
            const own = t => (isLive(t) ? 'live' : 'removed')
            return make(id, T0 - (i * apart + after) * HOUR, { shown: isLive, own })
        })
    return setUpTabs({
        interval: 1,
        ...context,
        comments: thirty(commentOf, LAST_COMMENT, 0),
        posts: thirty(postOf, LAST_POST, 0.5),
    })
}

// Checks from one minute to another: those that asked for an item's own page,
// those that left each warning up, and the first with each change told
const checks = async (from, to, interval = 1) => {
    const found = { asked: [], warned: {}, told: {} }
    for (const m of each(from, to, interval)) {
        if ((await checkAt(m)).some(isItem)) found.asked.push(m)
        if (warning()) (found.warned[warning()] ??= []).push(m)
        for (const { i } of __getSyncStorage().changes_u_alice || []) found.told[i] ??= m
    }
    return found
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

describe("while Reddit refuses items' own pages alone", () => {
    const VIEWS = { 'signed out': false, 'with a second account': true }
    const KINDS = { 'an older comment': LAST_COMMENT, 'an older post': LAST_POST }
    const ROWS = Object.keys(VIEWS).flatMap(view =>
        Object.keys(KINDS).flatMap(kind => [1, 5, 15].map(interval => [view, kind, interval])),
    )
    it.each(ROWS)(
        '%s, %s removed, checks %i minutes apart: the warning is up from the fifth that asks for its page to the first that gets it, for no request more',
        async (view, kind, interval) => {
            const BACK = 200
            await setUp({ viewer: VIEWS[view], interval, removed: [KINDS[kind]] })
            const start = Date.now()
            refuse(what => isItem(what) && Date.now() < start + BACK * MIN)
            const { asked, warned, told } = await checks(0, BACK + 60, interval)
            // Every 10 minutes, or at every check, before the warning and after
            const came = asked.at(-1)
            expect(asked).toEqual(each(asked[0], came, Math.max(interval, 10)))
            expect(asked.filter(m => m >= BACK)).toEqual([came])
            expect(warned).toEqual({ [WARNING]: each(asked[4], came - interval, interval) })
            expect(Object.keys(told)).toEqual([KINDS[kind]])
            expect(told[KINDS[kind]]).toBeGreaterThanOrEqual(came)
            expect(count()).toBeUndefined()
            // The saved log says as it starts, as the warning comes and as it
            // ends, with counts alone, as people post it
            const none = 'checks in a row that got none'
            const lines = (await getDiagEntries()).map(entry => entry.m).filter(line => line.includes(none))
            const failed = `[reveddit] own pages: the own pages of items others no longer see failed (block page); ${none}`
            expect(lines).toEqual([
                `${failed}: 1`,
                `${failed}: 5`,
                "[reveddit] own pages: an item's own page came, or none is waited for any more, " +
                    `after ${asked.length - 1} ${none}`,
            ])
        },
        60000,
    )

    // The other's fails from minute 92 on, so for the fifth time at 132
    it('goes with the first of them that comes, till another has failed five times in a row by itself', async () => {
        const removedAt = { [LAST_COMMENT]: 60, t1_b71: 90 }
        await setUp({ removed: Object.keys(removedAt), removedAt })
        const back = Date.now() + 115 * MIN
        answering((kind, url) =>
            isItem(kind) && (Date.now() < back || url.includes('/b71/')) ? blockPage() : undefined,
        )
        const { asked, warned, told } = await checks(0, 145)
        expect(asked).toEqual(each(62, 142, 10))
        expect(warned).toEqual({ [WARNING]: [...each(102, 121), ...each(132, 145)] })
        expect(Object.keys(told)).toEqual([LAST_COMMENT])
    })

    // As in the minutes after a switch of accounts that no page has told of: a
    // comment's thread without it, as anyone but its author sees it, and a closed
    // community's notice, signed out, aren't theirs come
    const asCarol = () => {
        const frame = tabPage([], { reader: 't2_carol1', name: 'carol' }).split('<shreddit-feed>')[0]
        return page(commentsPage('', LAST_COMMENT).replace('<html><body>', frame))
    }
    it.each([
        ['another account reads a comment', LAST_COMMENT, asCarol],
        ['no one reads a post', LAST_POST, () => page(closedCommunityPage('pics'))],
    ])("stays while %s's own page once, and says no more or less of the ones after", async (_, name, others) => {
        await setUp({ removed: [name] })
        const start = Date.now()
        const minutes = new Set()
        answering(kind => {
            if (!isItem(kind)) return undefined
            minutes.add(Math.round((Date.now() - start) / MIN))
            return minutes.size === 6 ? others() : blockPage()
        })
        const { asked, warned, told } = await checks(0, 145)
        expect(asked).toEqual(each(asked[0], 145, 10))
        expect(asked.length).toBeGreaterThan(7)
        expect(warned).toEqual({ [WARNING]: each(asked[4], 145) })
        expect(told).toEqual({})
        expect(theirsOnList()).toContain(name)
    })

    // Older posts' come meanwhile, each read in its turn. It's removed once its
    // batch was read, which would show it.
    const later = interval => ({ interval, apart: 3, removedAt: Math.max(60, 4.5 * interval) })
    // The minutes at which LAST_COMMENT's page is read from now on, and what each
    // item's gives instead of itself, as answer(minute, whether it's that one) says
    const itsReads = answer => {
        const start = Date.now()
        const readAt = []
        answering((kind, url) => {
            if (!isItem(kind)) return undefined
            const isIts = url.includes(`/${LAST_COMMENT.slice(3)}`)
            const minute = Math.round((Date.now() - start) / MIN)
            if (isIts && readAt.at(-1) !== minute) readAt.push(minute)
            return answer(minute, isIts)
        })
        return readAt
    }
    const ONE_FAILS = {
        'a 503': () => res(503, 'try later'),
        'a 451': () => res(451, 'unavailable for legal reasons'),
        'a 503 five times and then as another account reads it': n => (n > 5 ? asCarol() : res(503, 'try later')),
    }
    it.each(Object.keys(ONE_FAILS).flatMap(what => [10, 60, 240].map(interval => [what, interval])))(
        "one item's fails for good, %s, checks %i minutes apart: warned of from its fifth on, for a day, and then it's read every 6 hours",
        async (what, interval) => {
            await setUp(later(interval))
            const readAt = itsReads((_, isIts) => (isIts ? ONE_FAILS[what](readAt.length) : undefined))
            const DAY_OF = 24 * 60
            const { warned, told } = await checks(0, 110 * 60, interval)
            const until = readAt[4] + DAY_OF
            expect(warned).toEqual({ [WARNING]: each(readAt[4], until - interval, interval) })
            // The read a day after is the last that's asked for as often
            const onceGone = readAt.slice(readAt.findIndex(m => m >= until))
            expect(onceGone.length).toBeGreaterThanOrEqual(4)
            const apart = onceGone.slice(1).map((m, i) => m - onceGone[i])
            expect(Math.min(...apart)).toBeGreaterThanOrEqual(360)
            expect(Math.max(...apart)).toBeLessThanOrEqual(360 + 2 * interval)
            expect(told).toEqual({})
            expect(count()).toBeUndefined()
        },
        60000,
    )

    // The one read as another account has still failed five times
    it("stays as another's comes, the page of one that failed five times read as another account since", async () => {
        const removedAt = { [LAST_COMMENT]: 60, t1_b75: 125 }
        await setUp({ removed: Object.keys(removedAt), removedAt })
        const readAt = itsReads((minute, isIts) => (!isIts ? undefined : minute === 112 ? asCarol() : blockPage()))
        const { warned, told } = await checks(0, 145)
        expect(readAt).toEqual(each(62, 142, 10))
        expect(warned).toEqual({ [WARNING]: each(102, 145) })
        expect(Object.keys(told)).toEqual(['t1_b75'])
    })

    // It isn't gone where none come, as while Reddit refuses them all
    it.each([10, 60])(
        'all of them fail for 40 hours, checks %i minutes apart: warned of till they come, and its own is read again within 10 minutes, or two checks',
        async interval => {
            const BACK = 40 * 60 + 5
            await setUp(later(interval))
            const readAt = itsReads(minute => (minute < BACK ? blockPage() : undefined))
            const { warned, told } = await checks(0, 50 * 60, interval)
            const came = readAt.find(m => m > BACK)
            expect(came).toBeLessThanOrEqual(BACK + Math.max(10, 2 * interval))
            expect(warned).toEqual({ [WARNING]: each(readAt[4], came - interval, interval) })
            expect(told[LAST_COMMENT]).toBeLessThanOrEqual(came + 5 * interval)
        },
        60000,
    )

    // Up to two are asked for in a check
    it('counts the checks that got none, not the pages, of many removed at once', async () => {
        await setUp({ viewer: true, firstPage: SMALL, removed: each(75, 90).map(n => `t1_b${n}`) })
        refuse(isItem)
        const { asked, warned } = await checks(0, 70)
        expect(asked.slice(0, 5)).toEqual(each(62, 66))
        expect(warned).toEqual({ [WARNING]: each(66, 70) })
    })

    // Between two reads of the tabs their own pages are asked for too
    it.each([0, 1, 2, 3, 4])(
        'says nothing of all on the first pages removed at once, %i minutes after those were read, which soon show them',
        async after => {
            const removed = [...each(92, 99).map(n => `t1_b${n}`), ...each(97, 99).map(n => `t3_b${n}`)]
            await setUp({ firstPage: SMALL, removed, removedAt: 60 + after })
            refuse(isItem)
            const { asked, warned, told } = await checks(0, 80)
            expect(asked.length).toBeGreaterThan(0)
            expect(warned).toEqual({})
            expect(Object.keys(told).sort()).toEqual(removed.sort())
        },
    )
})

describe('goes while Reddit still refuses those pages, once none is waited for', () => {
    const upAt = async (last, context) => {
        await setUp(context)
        refuse(isItem)
        expect((await checks(0, last)).warned).toEqual({ [WARNING]: each(102, last) })
    }

    it("as its tab's first page shows it, those above it deleted", async () => {
        await upAt(111)
        theirs.comments.splice(3, 20)
        const { warned, told } = await checks(112, 125)
        expect(warned).toEqual({ [WARNING]: each(112, 114) })
        expect(Object.keys(told)).toEqual([LAST_COMMENT])
        expect(count()).toBeUndefined()
    })

    it('as Reddit gives the list as JSON again', async () => {
        const own_json = T0 => ({ refusals: 10, until: T0 + 112 * MIN, since: T0 - 20 * MIN })
        await upAt(111, { local: T0 => ({ [CAPABILITY_REST_KEY]: { own_json: own_json(T0) } }) })
        theirs.json = true
        const { warned, told } = await checks(112, 125)
        expect(warned).toEqual({})
        expect(Object.keys(told)).toEqual([LAST_COMMENT])
        expect(count()).toBeUndefined()
    })
})

describe('is brought by nothing else', () => {
    // As for a private community the person is no longer in, whose page says so
    // for good: no page that comes is a failed read (rule_backup_warnings_end)
    it.each([
        ['a page that says nothing', () => page(NO_TREE)],
        ["its community's notice", () => page(closedCommunityPage('pics'))],
        ['a 403 of its own', () => res(403, '<html><body>You must be invited to visit this community</body></html>')],
        [
            'a login page',
            () => ({ ...page('<html>log in</html>'), redirected: true, url: 'https://www.reddit.com/login/?dest=x' }),
        ],
    ])('%s in place of the item, though its removal waits', async (_, answer) => {
        await setUp()
        answering(kind => (isItem(kind) ? answer() : undefined))
        const { asked, warned, told } = await checks(0, 125)
        expect(asked).toEqual(each(62, 122, 10))
        expect({ warned, told, count: count() }).toEqual({ warned: {}, told: {}, count: undefined })
    })

    it("the hourly read of an older post's own page, refused, with no removal waiting", async () => {
        await setUp({ interval: 10, apart: 3, removed: [] })
        refuse(isItem)
        const { asked, warned } = await checks(0, 480, 10)
        expect(asked).toEqual(each(20, 440, 60))
        expect({ warned, count: count() }).toEqual({ warned: {}, count: undefined })
    })
})

describe('never takes the place of another', () => {
    it("the person's comments tab failing too: that one is up until it ends, and then this one", async () => {
        await setUp()
        await checks(0, 59)
        refuse(kind => isItem(kind) || kind === 'own:comments')
        const { warned } = await checks(60, 125)
        expect(count()).toBeGreaterThanOrEqual(5)
        expect(Object.keys(warned)).toEqual(['own_comments_tab_failing'])
        refuse(isItem)
        await checks(126, 135)
        expect(warning()).toBe(WARNING)
    })

    // Every other a check's end keeps, and the count it goes by
    const token = 'ab'.repeat(16)
    it.each([
        ['own_comments_tab_failing', { own_comments_tab_failures: 5 }],
        ['own_posts_tab_failing', { own_posts_tab_failures: 5 }],
        ['profile_comments_unreadable', { comments_tab_unreadable_consecutive: 5 }],
        ['profile_posts_unreadable', { posts_tab_unreadable_consecutive: 5 }],
        ['absent_verify_unavailable', { absent_verify_consecutive_failures: 5 }],
        ['profile_pagination_unavailable', { profile_pagination_consecutive_shortfalls: 5 }],
        ['viewer_verify_unavailable', { viewer_thread_consecutive_failures: { token, failures: 5 } }],
        ['viewer_pagination_unavailable', { viewer_pagination_consecutive_shortfalls: { token, failures: 5 } }],
    ])("%s, at a check's end", async (other, counts) => {
        const viewer = other.startsWith('viewer_') && {
            viewer_account: { name: 'bob', token, cookies: [], connectedAt: 1 },
        }
        viewerCheckedLast.clear()
        __resetStorage({}, { own_item_page_failures: 9, ...viewer, ...counts })
        expect(await lookupWarningToKeep('alice')).toBe(other)
        for (const key of Object.keys(counts)) delete __getLocalStorage()[key]
        expect(await lookupWarningToKeep('alice')).toBe(WARNING)
    })

    it.each(WARNING_STATUSES.filter(status => status !== WARNING))('%s, up as its count goes on', async status => {
        __resetStorage({}, { error_status: status })
        for (let i = 0; i < 6; i++) await recordOwnItemPagesOutcome(false, 'block page')
        expect(warning()).toBe(status)
        delete __getLocalStorage().error_status
        await recordOwnItemPagesOutcome(false, 'block page')
        expect(warning()).toBe(WARNING)
    })
})
