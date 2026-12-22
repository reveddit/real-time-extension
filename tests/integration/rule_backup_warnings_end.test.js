// Once Reddit answers normally again, no warning that says Reddit isn't
// answering, or that removals can't be confirmed, stays up past the next read
// it's about that succeeds (the owner's rule). The JSON backup's rounds broke
// it three times: review 3's F2 and F4, and review 4's M3, where a gated
// verdict froze the "can't confirm" count. Checked on whole checks of the
// backup (own-pages.ts) with the logged-out view and with a second account on
// its pages, at default settings, with "pick up new ones at every check" on,
// and at checks 15 minutes apart, through two outages: Reddit refusing items'
// own pages, and refusing every read. The shadowban warning is about the
// profile, not Reddit answering, so it isn't one of these.
//
// A read that succeeds is one that tells something: a comment of unknown
// class whose page says nothing tells nothing the first time, and the second
// time in a row it's taken as Reddit's over-18 gate (review 4's M4, the owner,
// 12-20), so where its page hadn't loaded before the outage, the warning goes
// at its second load after it.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { checkAt, commentOf, DAY, MIN, refuse, setUp, tearDown } from '../mocks/backup-checks.js'

const OWN_TABS = ['own:comments', 'own:submitted']
const tabsOf = viewer => (viewer ? ['viewer:comments', 'viewer:submitted'] : ['public:comments', 'public:submitted'])
// Each warning in the rule, and the reads it's about: once each of them that
// Reddit refused in the outage has been answered since, it's down
const aboutOf = viewer => ({
    rate_limited: [...OWN_TABS, ...tabsOf(viewer)],
    reddit_blocked: [...OWN_TABS, ...tabsOf(viewer)],
    checks_failing: [...OWN_TABS, ...tabsOf(viewer)],
    own_comments_tab_failing: ['own:comments'],
    own_posts_tab_failing: ['own:submitted'],
    public_view_unavailable: tabsOf(false),
    public_view_unreadable: tabsOf(false),
    profile_comments_unreadable: ['public:comments'],
    profile_posts_unreadable: ['public:submitted'],
    login_required: [...tabsOf(false), 'public:item'],
    absent_verify_unavailable: ['public:item'],
    profile_pagination_unavailable: ['public:batch'],
    viewer_unavailable: ['viewer:comments', 'viewer:submitted', 'viewer:item'],
    viewer_pagination_unavailable: ['viewer:batch'],
})
const isItem = kind => kind.endsWith(':item')

// A comment in r/pics everyone sees, and a newer one in r/nsfwx, on a thread
// of its own, read from the person's pages so its class is unknown, which
// the profile shows no one else. Each has its stored record, so each is in
// every check's lookup, not only those that read the pages.
const PUB = 't1_pub1'
const Z = 't1_zz9'
const comments = own => T0 => [
    commentOf(Z, T0 - 2 * DAY, { subreddit: 'nsfwx', post: 't3_def456', shown: false, own }),
    commentOf(PUB, T0 - 3 * DAY),
]
const record = (created, p, s) => ({ t: 'words', o: 1, c: Math.floor(created / 1000), n: 0, r: 0, p, s })
const records = T0 => ({
    [Z]: record(T0 - 2 * DAY, 't3_def456', 'nsfwx'),
    [PUB]: record(T0 - 3 * DAY, 't3_abc123', 'pics'),
})
// Z's verdict as the run starts, in both views' caches, running out at
// minute 4: what its page last said, and how many loads of it the first after
// the outage needs to tell something
const SCENARIOS = [
    [
        'its gated verdict runs out',
        { own: 'gate', verdict: T0 => ({ v: 'unknown', t: T0 + 4 * MIN - 6 * 60 * MIN, h: 1, q: 2 }), loads: 1 },
    ],
    [
        'its live verdict runs out (a community the profile hides)',
        { own: 'live', verdict: T0 => ({ v: 'live', t: T0 + 4 * MIN - 6 * 60 * MIN }), loads: 1 },
    ],
    [
        'its page never loaded before',
        { own: 'gate', verdict: T0 => ({ v: 'unknown', t: T0 + 4 * MIN - 30 * MIN }), loads: 2 },
    ],
]
const OUTAGES = {
    "items' own pages": kind => isItem(kind),
    'every read': () => true,
}
// Refused from minute 1 to here; answered at the check at 0 and from here on
const END = 150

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

const run = async ({ context, scenario, outage, until = 240 }) => {
    let T0 = 0
    await setUp({
        ...context,
        comments: comments(scenario.own),
        local: t => {
            T0 = t
            const verdict = scenario.verdict(t)
            return {
                items_u_alice: records(t),
                www_absent_item_verdicts: { [Z]: verdict },
                viewer_page_verdicts: { [Z]: verdict },
            }
        },
    })
    const about = aboutOf(context.viewer)
    const refused = new Set()
    const answered = {}
    const warned = []
    refuse(kind => Date.now() >= T0 + MIN && Date.now() < T0 + END * MIN && OUTAGES[outage](kind))
    for (let m = 0; m <= until; m += context.interval) {
        // Each kind once a check: a read may take more than one request
        const made = new Set(await checkAt(m))
        if (m > 0 && m < END) made.forEach(kind => refused.add(kind))
        if (m >= END) made.forEach(kind => (answered[kind] = (answered[kind] || 0) + 1))
        const warning = __getLocalStorage().error_status
        if (!about[warning]) continue
        warned.push([m, warning])
        if (m < END) continue
        const kinds = about[warning].filter(kind => refused.has(kind))
        const allAnswered = kinds.every(kind => (answered[kind] || 0) >= (isItem(kind) ? scenario.loads : 1))
        expect(
            kinds.length > 0 && allAnswered,
            `${warning} still up at minute ${m}, after ${kinds.join(', ')} answered since minute ${END}`,
        ).toBe(false)
    }
    // Some warning came in the outage, and none is up at the end
    expect(warned.filter(([m]) => m < END).length).toBeGreaterThan(0)
    expect(about[__getLocalStorage().error_status]).toBeUndefined()
    return { warned, answered }
}

describe.each(CONTEXTS)('%s', (_, context) => {
    describe.each(SCENARIOS)("Z's %s", (__, scenario) => {
        it("Reddit refusing items' own pages from minute 1 to 150: its warning came, and goes with the first read after that tells something", async () => {
            const { warned } = await run({ context, scenario, outage: "items' own pages" })
            // The warning about items' own pages, in the view checking
            const expected = context.viewer ? 'viewer_unavailable' : 'absent_verify_unavailable'
            expect(warned.filter(([m]) => m < END).map(([, w]) => w)).toContain(expected)
        }, 30000)
    })

    it("Reddit refusing every read from minute 1 to 150, Z's gated verdict running out: every warning goes with the reads it's about", async () => {
        await run({ context, scenario: SCENARIOS[0][1], outage: 'every read' })
    }, 30000)
})
