// Once Reddit answers normally again, no warning that says Reddit isn't
// answering, or that removals can't be confirmed, stays up past the next read
// it's about that succeeds (the owner's rule). The JSON backup's rounds broke
// it three times: review 3's F2 and F4, and review 4's M3, where a gated
// verdict froze the "can't confirm" count. Checked on whole checks of the
// backup (own-pages.ts) with the logged-out view and with a second account on
// its pages, at default settings, with "pick up new ones at every check" on,
// and at checks 15 minutes apart, through three outages: Reddit refusing items'
// own pages, only those the person's login reads, and every read. The shadowban
// warning is about the profile, not Reddit answering, so it isn't one of these.
//
// A read that succeeds is one that tells something, and a comment of unknown
// class whose page loads and says nothing, which no outside view has listed,
// tells that it may be behind Reddit's over-18 gate: no failed read from the
// first load, and gated from the second in a row (review 4's M4 and review
// 5's N2, the owner, 12-20 and 12-21), or from the first where it's known for
// that page (parse_html/new.ts isOver18Page), so the warning goes at its first
// load after the outage, wherever its verdict stood. So does the notice of a
// community that keeps its reader out (isClosedCommunityPage), of a post too.
//
// From the other side: while Reddit answers every read, and the only pages
// that say nothing are those of comments no view has listed, or such notices
// of posts and comments, none of these warnings comes at all, however many
// such items are due at once or arrive one after another, and no such page
// counts toward one (review 5's N2). Posts had no row here until round 11, and
// rounds 7 to 10 broke it for them.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { checkAt, commentOf, DAY, MIN, refuse, setUp, tearDown } from '../mocks/backup-checks.js'
import { LAST_COMMENT, postOf, quickReads, setUpTabs, thirtyEach } from '../mocks/backup-tabs.js'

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
    own_item_pages_failing: ['own:item'],
    public_view_unavailable: tabsOf(false),
    public_view_unreadable: tabsOf(false),
    profile_comments_unreadable: ['public:comments'],
    profile_posts_unreadable: ['public:submitted'],
    login_required: [...tabsOf(false), 'public:item'],
    absent_verify_unavailable: ['public:item'],
    profile_pagination_unavailable: ['public:batch'],
    viewer_unavailable: ['viewer:comments', 'viewer:submitted'],
    viewer_verify_unavailable: ['viewer:item'],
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
        { own: 'gate', verdict: T0 => ({ v: 'unknown', t: T0 + 4 * MIN - 30 * MIN }), loads: 1 },
    ],
    [
        'its gated verdict runs out, its page one the extension does not know',
        { own: 'notree', verdict: T0 => ({ v: 'unknown', t: T0 + 4 * MIN - 6 * 60 * MIN, h: 1, q: 2 }), loads: 1 },
    ],
    [
        'its page never loaded before, one the extension does not know',
        { own: 'notree', verdict: T0 => ({ v: 'unknown', t: T0 + 4 * MIN - 30 * MIN }), loads: 1 },
    ],
    [
        "its page never loaded before, its community's notice that keeps others out",
        { own: 'closed', verdict: T0 => ({ v: 'unknown', t: T0 + 4 * MIN - 30 * MIN }), loads: 1 },
    ],
]
const OUTAGES = {
    "items' own pages": kind => isItem(kind),
    "those the person's login reads": kind => kind === 'own:item',
    'every read': () => true,
}
// A comment past its tab's first page, removed in the outage, whose removal
// waits for its own page
const OLDER = {
    comments: T0 =>
        thirtyEach.comments(T0).map(c => {
            const isLive = t => c.id !== LAST_COMMENT || t < T0 + 20 * MIN
            return { ...c, shown: isLive, own: t => (isLive(t) ? 'live' : 'removed') }
        }),
    loads: 1,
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
    quickReads()
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    tearDown()
})

const run = async ({ context, scenario, outage, until = 240 }) => {
    let T0 = 0
    await (scenario === OLDER ? setUpTabs : setUp)({
        ...context,
        comments: scenario.comments || comments(scenario.own),
        local: t => {
            T0 = t
            if (scenario === OLDER) return {}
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
        if (!warning) continue
        // Every one that comes has its reads in the table above
        expect(about, `a warning at minute ${m}`).toHaveProperty(warning)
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
    expect(__getLocalStorage().error_status).toBeUndefined()
    return { warned, answered }
}

describe.each(CONTEXTS)('%s', (_, context) => {
    describe.each(SCENARIOS)("Z's %s", (__, scenario) => {
        it("Reddit refusing items' own pages from minute 1 to 150: its warning came, and goes with the first read after that tells something", async () => {
            const { warned } = await run({ context, scenario, outage: "items' own pages" })
            // The warning about items' own pages, in the view checking
            const expected = context.viewer ? 'viewer_verify_unavailable' : 'absent_verify_unavailable'
            expect(warned.filter(([m]) => m < END).map(([, w]) => w)).toContain(expected)
        }, 30000)
    })

    it("Reddit refusing items' own pages to the person's login alone from minute 1 to 150, an older comment removed: its warning came, and goes with the first read after", async () => {
        const { warned } = await run({ context, scenario: OLDER, outage: "those the person's login reads" })
        expect(new Set(warned.map(([, w]) => w))).toEqual(new Set(['own_item_pages_failing']))
    }, 30000)

    it("Reddit refusing every read from minute 1 to 150, Z's gated verdict running out: every warning goes with the reads it's about", async () => {
        await run({ context, scenario: SCENARIOS[0][1], outage: 'every read' })
    }, 30000)
})

// --- From the other side: no warning while every read is answered ---

// Comments in r/nsfwx, each on a thread of its own, read from the person's
// pages so their class is unknown, that no view lists: missing from the
// profile signed out and from the second account's view of it, as for an
// account with mature content off. Each one's own page is Reddit's over-18
// page, or one that says nothing and that the extension doesn't know for it.
// PUB, in r/pics, is listed and live. Due together: on the list with their
// records from the start, so the first check finds them all missing, as when
// a second account is connected, or Reddit starts refusing its JSON, while
// the list holds such comments. Signed out only the 6: up to 20 pages a check
// are read there, half a second apart in real time. Arriving: each new on the
// person's tab 15 or 25 minutes after the one before. Posts as well where each
// one's page is its community's notice, up to a page of their tab.
const unlisted =
    (n, own, posted = () => -Infinity, make = (id, i, ...rest) => commentOf(`t1_${id}`, ...rest)) =>
    T0 =>
        Array.from({ length: n }, (_, i) => {
            const at = String(i).padStart(2, '0')
            return make(`q${at}`, i, T0 - DAY + i * MIN, {
                subreddit: 'nsfwx',
                post: `t3_n${at}`,
                shown: false,
                own,
                posted: posted(T0, i),
            })
        }).reverse()
const post = (id, _, created, options) => postOf(`t3_${id}`, created, { ...options, post: `t3_${id}` })
const ARRIVALS = [0, 15, 40, 55, 80]
const QUIET = [
    ['comments', 'the over-18 page', 'gate', [6, 11, 25, 40]],
    ['comments', 'a page that says nothing', 'notree', [6, 11, 25, 40]],
    ['comments', "its community's notice", 'closed', [6, 11, 25, 40]],
    ['posts', "its community's notice", 'closed', [6, 11, 25]],
].flatMap(([kind, page, own, counts]) => {
    const make = kind === 'posts' ? post : undefined
    return [
        ...counts.map(n => [
            `${n} ${kind} due together, none listed, each page ${page}`,
            { [kind]: unlisted(n, own, undefined, make), records: n, minutes: [120, 300], signedOut: n === 6 },
        ]),
        [
            `5 ${kind} arriving 15 and 25 minutes apart, none listed, each page ${page}`,
            {
                [kind]: unlisted(ARRIVALS.length, own, (T0, i) => T0 + ARRIVALS[ARRIVALS.length - 1 - i] * MIN, make),
                records: 0,
                minutes: [240, 300],
                signedOut: true,
            },
        ],
    ]
})

// The failed reads in a row that lead to the warning about items' own pages,
// in each view
const streakOf = viewer => (viewer ? 'viewer_thread_consecutive_failures' : 'absent_verify_consecutive_failures')

describe.each(CONTEXTS)('%s, every read answered', (_, context) => {
    it.each(QUIET.filter(([, row]) => context.viewer || row.signedOut))(
        '%s: no warning at any check, and no page counted toward one',
        async (__, { comments: theirs = () => [], posts, records: n, minutes }) => {
            const all = T0 => [...theirs(T0), ...(posts ? posts(T0) : [])]
            await (posts ? setUpTabs : setUp)({
                ...context,
                comments: T0 => [...theirs(T0), commentOf(PUB, T0 - 3 * DAY)],
                ...(posts && { posts }),
                local: T0 => ({
                    items_u_alice: Object.fromEntries([
                        [PUB, record(T0 - 3 * DAY, 't3_abc123', 'pics')],
                        ...all(T0)
                            .slice(0, n)
                            .map(c => [c.id, record(c.created, c.post, c.subreddit)]),
                    ]),
                }),
            })
            const warned = []
            const counted = []
            const until = minutes[context.interval === 15 ? 1 : 0]
            for (let m = 0; m <= until; m += context.interval) {
                await checkAt(m)
                const warning = __getLocalStorage().error_status
                if (warning) warned.push([m, warning])
                if (__getLocalStorage()[streakOf(context.viewer)]) counted.push(m)
            }
            expect(warned).toEqual([])
            expect(counted).toEqual([])
        },
        120000,
    )
})
