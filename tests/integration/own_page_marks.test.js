// The mark on a comment others could see (own-pages.ts noteListed, review 5's
// N1) where only its own page says so. A person can hide a community on their
// profile: what they write there is in no one's listing of it, though anyone
// can open its page. Read from the person's own pages such a comment is of
// unknown class, and until round 7 nothing marked it, so once its page said
// nothing it was taken for one behind the over-18 page: read every 6 hours
// with no warning, its removal told hours late or never (the runs review's B).
// Its own page showing it marks it now, on whole checks of the backup, for the
// view that read the page: signed out for every check, and a second account's
// for its own reads, by its name, however often it's connected.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { checkAt, commentOf, DAY, kindOf, MIN, setUp, tearDown, USER } from '../mocks/backup-checks.js'
import { json } from '../mocks/responses.js'
import { CAPABILITY_REST_KEY } from '../../src/src/news'
import { ownListKey } from '../../src/src/own-pages'
import { disconnectViewer, VIEWER_KEY } from '../../src/src/viewer'

const local = () => __getLocalStorage()
const LIST = ownListKey(USER)
const itemOf = id => local()[LIST].items.find(item => item.name === id)
// Hidden on the profile, made 100 minutes before the run, its own page as told
// by the minute; and one everyone sees listed
const HID = 't1_hid1'
const PUB = 't1_pub1'
const record = created => ({ t: 'words', o: 1, c: Math.floor(created / 1000), n: 0, r: 0, p: 't3_abc123', s: 'pics' })
const begin = async ({ viewer = false, own, local: more = () => ({}) }) => {
    let start = 0
    await setUp({
        viewer,
        comments: T0 => {
            start = T0
            return [
                commentOf(HID, T0 - 100 * MIN, { shown: false, own: t => own((t - T0) / MIN) }),
                commentOf(PUB, T0 - 3 * DAY),
            ]
        },
        local: T0 => ({
            items_u_alice: { [HID]: record(T0 - 100 * MIN), [PUB]: record(T0 - 3 * DAY) },
            ...more(T0),
        }),
    })
    return start
}
const VIEWS = [
    [
        'signed out',
        {
            viewer: false,
            reads: 'public:item',
            verdicts: 'www_absent_item_verdicts',
            mark: { listedOut: true },
            streak: () => local().absent_verify_consecutive_failures,
            warning: 'absent_verify_unavailable',
        },
    ],
    [
        'the second account',
        {
            viewer: true,
            reads: 'viewer:item',
            verdicts: 'viewer_page_verdicts',
            mark: { listedBy: 'bob' },
            streak: () => local().viewer_thread_consecutive_failures?.failures,
            warning: 'viewer_verify_unavailable',
        },
    ],
]
// Checks a minute apart from minute from to minute to: those that read the
// hidden comment's own page, the only one any check has to read, and those the
// warning was up at
const run = async (view, to, from = 0) => {
    const reads = []
    const warned = []
    for (let m = from; m <= to; m++) {
        if ((await checkAt(m)).includes(view.reads)) reads.push(m)
        if (local().error_status === view.warning) warned.push(m)
    }
    return { reads, warned }
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
})
afterEach(() => {
    vi.useRealTimers()
    tearDown()
})

describe.each(VIEWS)('a comment hidden on the profile, its own page read by %s', (_, view) => {
    it('its page showing it marks it for that view, and the list is written once for it', async () => {
        await begin({ viewer: view.viewer, own: () => 'live' })
        const set = vi.spyOn(browserMock.storage.local, 'set')
        const { reads } = await run(view, 20)
        expect(reads.length).toBeGreaterThan(1)
        expect(itemOf(HID)).toMatchObject({ fromPage: true, ...view.mark })
        const other = view.viewer ? 'listedOut' : 'listedBy'
        expect(itemOf(HID)).not.toHaveProperty(other)
        const marking = set.mock.calls
            .filter(([items]) => LIST in items)
            .map(([items]) => items[LIST].items.find(item => item.name === HID))
            .filter(item => Object.keys(view.mark)[0] in item)
        expect(marking).toHaveLength(1)
    })

    it('its page saying nothing from minute 20: a failed read every half hour, never gated, and the warning at the fifth', async () => {
        await begin({ viewer: view.viewer, own: m => (m < 20 ? 'live' : 'notree') })
        const { reads, warned } = await run(view, 160)
        const after = reads.filter(m => m >= 20)
        expect(after).toHaveLength(5)
        expect(after.slice(1).map((m, i) => m - after[i])).toEqual([30, 30, 30, 30])
        expect(view.streak()).toBe(5)
        expect(warned[0]).toBe(after[4])
        expect(warned).toHaveLength(160 - after[4] + 1)
        expect(local()[view.verdicts][HID]).toMatchObject({ v: 'unknown' })
        expect(local()[view.verdicts][HID]).not.toHaveProperty('h')
    }, 30000)

    it('a page that never showed it marks nothing: gated after two loads, with no warning, as before', async () => {
        await begin({ viewer: view.viewer, own: () => 'notree' })
        const { reads, warned } = await run(view, 160)
        expect(reads).toEqual([0, 30])
        expect(warned).toEqual([])
        expect(local()[view.verdicts][HID]).toMatchObject({ v: 'unknown', h: 1, q: 2 })
        expect(itemOf(HID)).not.toHaveProperty(Object.keys(view.mark)[0])
    }, 30000)
})

describe('whose reads make the mark', () => {
    const [[, signedOut], [, second]] = VIEWS
    const keptLive = verdicts => T0 => ({ [verdicts]: { [HID]: { v: 'live', t: T0 - MIN } } })
    // The list holding the hidden comment with a mark, as earlier checks left it
    const marked = mark => T0 => ({
        [LIST]: {
            id: 't2_alice1',
            items: [
                {
                    name: HID,
                    created_utc: Math.floor((T0 - 100 * MIN) / 1000),
                    permalink: `/r/pics/comments/abc123/a_title/${HID.slice(3)}/`,
                    fromPage: true,
                    ...mark,
                },
            ],
        },
    })

    it('signed out, a live verdict kept from an earlier check marks it too, with no read', async () => {
        await begin({ own: () => 'live', local: keptLive(signedOut.verdicts) })
        const { reads } = await run(signedOut, 2)
        expect(reads).toEqual([])
        expect(itemOf(HID)).toMatchObject({ listedOut: true })
    })

    // viewer_page_verdicts are kept through a change of the second account
    it("the second account's kept live verdict marks nothing, as the account connected before may have read it", async () => {
        await begin({ viewer: true, own: () => 'notree', local: keptLive(second.verdicts) })
        const { reads, warned } = await run(second, 160)
        // Kept an eighth of its age, then two loads that say nothing
        expect(reads).toHaveLength(2)
        expect(reads[0]).toBeGreaterThan(5)
        expect(reads[1] - reads[0]).toBe(30)
        expect(warned).toEqual([])
        expect(itemOf(HID)).not.toHaveProperty('listedBy')
        expect(local().viewer_page_verdicts[HID]).toMatchObject({ v: 'unknown', h: 1, q: 2 })
    }, 30000)

    // Its JSON may show what its pages never will, as an NSFW thread to an
    // account with mature content off
    it("the second account's JSON showing it marks nothing", async () => {
        await begin({
            viewer: true,
            own: () => 'notree',
            local: T0 => ({
                [CAPABILITY_REST_KEY]: { own_json: { refusals: 10, until: T0 + 3 * DAY, since: T0 - 20 * MIN } },
            }),
        })
        const answer = globalThis.fetch
        const thing = (name, extra) => ({ data: { name, author: USER, body: 'words', ...extra } })
        const listing = children => ({ data: { children, after: null } })
        vi.stubGlobal(
            'fetch',
            vi.fn(async (url, init) => {
                if (kindOf(String(url), init) !== 'viewer:json') return answer(url, init)
                if (!String(url).includes('/comments/abc123')) return json(200, listing([thing(PUB)]))
                return json(200, [listing([thing('t3_abc123', { title: 'A title' })]), listing([thing(HID)])])
            }),
        )
        await run(second, 5)
        expect(local().viewer_item_verdicts[HID]).toMatchObject({ v: 'live' })
        expect(itemOf(PUB)).toMatchObject({ listedBy: 'bob' })
        expect(itemOf(HID)).not.toHaveProperty('listedBy')
    })

    // K2: a moderator's page shows a comment whatever others see. With no card
    // of it on the profile, that page alone tells of its removal, so it's read
    // as often as one that shows it live: 100 minutes old at the start, after an
    // eighth of its age.
    const AS_LIVE = [0, 15, 32, 51, 73, 98, 127, 160]
    it("a moderator's view that shows it whole marks nothing for either view: read as often as a live one, with no warning", async () => {
        await begin({ viewer: true, own: () => 'mod' })
        const { reads, warned } = await run(second, 160)
        expect(reads).toEqual(AS_LIVE)
        expect(warned).toEqual([])
        expect(itemOf(HID)).not.toHaveProperty('listedBy')
        expect(itemOf(HID)).not.toHaveProperty('listedOut')
    }, 30000)

    // Its page there decides only a removal (K2). A comment on the profile is
    // told by its card, but one hidden on it has none (the code review's low 8,
    // which a mark from the comment's own page would have made common)
    it.each([
        ['signed out', { listedOut: true }],
        ['by it before it moderated there', { listedBy: 'bob' }],
    ])(
        'marked %s, the second account a moderator there: its page shows it whole, which is no failed read, so the same',
        async (_, mark) => {
            await begin({ viewer: true, own: () => 'mod', local: marked(mark) })
            const { reads, warned } = await run(second, 160)
            expect(reads).toEqual(AS_LIVE)
            expect(warned).toEqual([])
            expect(second.streak()).toBeUndefined()
            expect(itemOf(HID)).toMatchObject(mark)
        },
        30000,
    )

    // Until 0.0.6.9 each of its reads was a failed one, every half hour, and
    // the fifth brought the warning
    it("a moderator's view of a comment of known class: the same", async () => {
        const known = T0 => ({
            [LIST]: {
                id: 't2_alice1',
                items: [
                    {
                        name: HID,
                        created_utc: Math.floor((T0 - 100 * MIN) / 1000),
                        permalink: `/r/pics/comments/abc123/a_title/${HID.slice(3)}/`,
                    },
                ],
            },
        })
        await begin({ viewer: true, own: () => 'mod', local: known })
        const { reads, warned } = await run(second, 160)
        expect(itemOf(HID)).not.toHaveProperty('fromPage')
        expect(reads).toEqual(AS_LIVE)
        expect(warned).toEqual([])
    }, 30000)

    it("the second account's mark counts for its own reads only: disconnected, a page that says nothing signed out is gated after two loads", async () => {
        await begin({ viewer: true, own: m => (m < 5 ? 'live' : 'notree') })
        await run(second, 4)
        expect(itemOf(HID)).toMatchObject(second.mark)
        await disconnectViewer()
        const { reads, warned } = await run(signedOut, 160, 5)
        expect(reads).toEqual([5, 35])
        expect(warned).toEqual([])
        expect(itemOf(HID)).not.toHaveProperty('listedOut')
    }, 30000)

    // Each connection has its own token, which the mark went by until round 7
    // (the runs review's C). Another account's mark: viewer_pages.test.js
    it('the same second account connected again, its name in other letters: its mark still counts, so a page that says nothing is a failed read', async () => {
        await begin({ viewer: true, own: m => (m < 8 ? 'live' : 'notree') })
        await run(second, 9)
        expect(itemOf(HID)).toMatchObject(second.mark)
        local()[VIEWER_KEY] = { ...local()[VIEWER_KEY], name: 'Bob', token: 'ef'.repeat(16), connectedAt: 2 }
        // Its page read again at minute 20, whatever was kept of it
        delete local().viewer_page_verdicts
        const { reads, warned } = await run(second, 150, 20)
        expect(reads).toEqual([20, 50, 80, 110, 140])
        expect(warned[0]).toBe(140)
        expect(itemOf(HID)).toMatchObject(second.mark)
    }, 30000)

    it("signed out's mark counts for the second account connected since: a page that says nothing to it is a failed read", async () => {
        await begin({ viewer: true, own: () => 'notree', local: marked({ listedOut: true }) })
        const { reads, warned } = await run(second, 125)
        expect(reads).toEqual([0, 30, 60, 90, 120])
        expect(warned[0]).toBe(120)
        expect(itemOf(HID)).not.toHaveProperty('listedBy')
    }, 30000)
})
