// Nothing the JSON backup stops or spaces out after failures stays stopped for
// good: once the failures end, each read resumes within its spacing (the
// owner's rule: what stops on Reddit's answer retries sparingly and never
// waits for a manual restart). Review 4's M2 found the comments tab's older
// batch dropped for good after its fifth failure. Checked on whole checks of
// the backup (own-pages.ts) with the logged-out view and with a second account
// on its pages, at default settings, with "pick up new ones at every check"
// on, and at checks 15 minutes apart, through Reddit refusing every read for
// 7 h 30 m, long enough for the older batch to reach its 6-hour spacing, and
// refusing items' own pages alone for 2 h 30 m.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { checkAt, commentOf, DAY, MIN, refuse, setUp, tearDown, USER } from '../mocks/backup-checks.js'
import { ownListKey } from '../../src/src/own-pages'

// A comment in r/pics everyone sees, a newer one in r/nsfwx behind the over-18
// gate signed out, read from the person's pages so its class is unknown and
// its verdict gated, running out at minute 4, and three older ones past the
// first page's last card, which the comments tab's older batch reads
const PUB = 't1_pub1'
const Z = 't1_zz9'
const OLDER = ['t1_old3', 't1_old2', 't1_old1']
const record = (created, p, s) => ({ t: 'words', o: 1, c: Math.floor(created / 1000), n: 0, r: 0, p, s })
const scenario = {
    comments: T0 => [
        commentOf(Z, T0 - 2 * DAY, { subreddit: 'nsfwx', post: 't3_def456', shown: false, own: 'gate' }),
        commentOf(PUB, T0 - 3 * DAY),
    ],
    older: T0 => OLDER.map((id, i) => commentOf(id, T0 - (4 + i) * DAY)),
    local: T0 => {
        const verdict = { v: 'unknown', t: T0 + 4 * MIN - 6 * 60 * MIN, h: 1, q: 2 }
        return {
            items_u_alice: {
                [Z]: record(T0 - 2 * DAY, 't3_def456', 'nsfwx'),
                [PUB]: record(T0 - 3 * DAY, 't3_abc123', 'pics'),
            },
            www_absent_item_verdicts: { [Z]: verdict },
            viewer_page_verdicts: { [Z]: verdict },
        }
    },
}

const CONTEXTS = [
    ['default settings', { interval: 1 }],
    ['every check chosen', { interval: 1, everyCheck: true }],
    ['checks 15 minutes apart', { interval: 15 }],
].flatMap(([name, context]) => [
    [`${name}, logged out`, { ...context, viewer: false }],
    [`${name}, with a second account`, { ...context, viewer: true }],
])

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
})
afterEach(() => {
    vi.useRealTimers()
    tearDown()
})

// Checks from minute 0 to until, Reddit refusing what refused(kind) says from
// minute 1 to end: when each kind of read was made, in minutes
const run = async ({ context, refused, end, until }) => {
    let T0 = 0
    await setUp({
        ...context,
        ...scenario,
        local: t => {
            T0 = t
            return scenario.local(t)
        },
    })
    refuse(kind => Date.now() >= T0 + MIN && Date.now() < T0 + end * MIN && refused(kind))
    const when = {}
    for (let m = 0; m <= until; m += context.interval) {
        for (const kind of new Set(await checkAt(m))) (when[kind] = when[kind] || []).push(m)
    }
    // The first of each kind once the failures end
    const resumed = kind => (when[kind] || []).find(m => m >= end)
    return { when, resumed }
}

describe.each(CONTEXTS)('%s', (_, context) => {
    const view = context.viewer ? 'viewer' : 'public'
    // A check's two reads with the login may both go to other reads due, so
    // a read due waits a check more
    const late = 2 * context.interval

    it('every read refused for 7 h 30 m: each resumes within its spacing once Reddit answers, and the list fills', async () => {
        const end = 450
        const { when, resumed } = await run({ context, refused: () => true, end, until: end + 6 * 60 + late + 5 })
        // Each was asked in the outage, and refused: the view's profile only
        // while the list from minute 0 served, for 10 minutes
        const asked = [
            'own:comments',
            'own:submitted',
            'own:batch',
            ...(context.interval < 10 ? [`${view}:comments`] : []),
        ]
        for (const kind of asked) {
            expect((when[kind] || []).filter(m => m > 0 && m < end).length, kind).toBeGreaterThan(0)
        }
        // A tab whose warning is up is asked every 5 minutes
        expect(resumed('own:comments')).toBeLessThanOrEqual(end + 5 + late)
        expect(resumed('own:submitted')).toBeLessThanOrEqual(end + 5 + late)
        // The older batch, past its fifth failure hourly, then every 6 hours
        expect(resumed('own:batch')).toBeLessThanOrEqual(end + 6 * 60 + late)
        // The logged-out profile held 30 minutes after a 403, or the second
        // account resting as long, and Z's page read again 30 minutes after it
        // failed
        expect(resumed(`${view}:comments`)).toBeLessThanOrEqual(end + 30 + late)
        expect(resumed(`${view}:item`)).toBeLessThanOrEqual(end + 60 + late)
        const listed = __getLocalStorage()[ownListKey(USER)].items.map(item => item.name)
        expect(listed).toEqual(expect.arrayContaining([Z, PUB, ...OLDER]))
    }, 60000)

    it("items' own pages refused for 2 h 30 m: Z's page is read again within half an hour once Reddit answers", async () => {
        const end = 150
        const { when, resumed } = await run({
            context,
            refused: kind => kind.endsWith(':item'),
            end,
            until: end + 30 + late + 5,
        })
        expect((when[`${view}:item`] || []).filter(m => m > 0 && m < end).length).toBeGreaterThan(0)
        expect(resumed(`${view}:item`)).toBeLessThanOrEqual(end + 30 + late)
    }, 60000)
})
