// While Reddit refuses the usual way, the second account reads what isn't on the
// person's profile from its own pages, at most ten a check. Someone who writes
// often in a community hidden there, or whose checks are far apart, has more due
// than that, and new ones come due more often than old ones. Read newest first,
// the older ones were never read again, so their removals were never told. Each
// is read in its turn now (viewer-lookup.ts ranOut). Whole checks, over two days.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { answering, checkAt, commentOf, DAY, MIN, tearDown } from '../mocks/backup-checks.js'
import { quickReads, setUpTabs } from '../mocks/backup-tabs.js'
import { page } from '../mocks/responses.js'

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
    'checks %i minutes apart: each removal is told within 12 hours, and nothing else is',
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
            expect(told[id] * MIN - (created + GONE_AT - started), id).toBeLessThanOrEqual(12 * HOUR)
        }
    },
    60000,
)
