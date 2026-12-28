// The page Reddit puts in place of every page of a community that keeps its
// reader out, one that's private, quarantined or for Premium members, which
// never says whether a post or a comment is there (parse_html/new.ts
// isClosedCommunityPage). What's behind it is read again only after 6 hours, or
// signed out after a day for a comment no one was ever seen to see, as behind
// the over-18 page (over18_page.test.js), and none of its reads is a failed one
// or counts toward a warning, for a post as for a comment, whatever is known of
// it. In rounds 7 to 10 a post in such a community, first posted in while
// Reddit refused the JSON, which alone says a community is private, was read
// every half hour under a lasting "can't confirm removals" (the user's own
// posts there are never shown to others). The second account's JSON says the
// same with a 403 that gives its reason: viewer.test.js. The pages are made up,
// in the shape of the Wayback Machine's copies of 2024 to 2026.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import {
    answering,
    checkAt,
    closedCommunityPage,
    commentOf,
    DAY,
    endedBackoff,
    kindOf,
    MIN,
    NO_TREE,
    NSFW_GATE,
    over18Page,
    tearDown,
    USER,
} from '../mocks/backup-checks.js'
import { postOf, quickReads, setUpTabs } from '../mocks/backup-tabs.js'
import { commentEl, commentsPage, FRONT_PAGE } from '../mocks/public-profile.js'
import { blockPage, json, res } from '../mocks/responses.js'
import { postElement } from '../reddit-markup.js'
import { CAPABILITY_REST_KEY } from '../../src/src/news'
import { ownListKey } from '../../src/src/own-pages'
import { sanitizeMarkupConfig, setMarkupConfig } from '../../src/src/markup-config'
import { endGates, fetchAndClassifyItemPage } from '../../src/src/page-verify'
import { isClosedCommunityPage } from '../../src/src/parse_html/new'

// --- What's read as it ---

const POST = 't3_def456'
const COMMENT = 't1_ghi789'
const page = body => `<!DOCTYPE html><html><body><shreddit-app>${body}</shreddit-app></body></html>`
const NOTICE = '<guard-community-modal subredditname="closed"></guard-community-modal>'

describe("a page read as the notice of a community that keeps its reader out, in place of an item's own", () => {
    it.each([
        ["a private community's", closedCommunityPage('closed')],
        ["a quarantined one's", closedCommunityPage('closed', 'r/closed is quarantined.')],
        ["one for Premium members'", closedCommunityPage('closed', 'r/closed is a premium community')],
        ['the element alone', page(NOTICE)],
        ['the element, an attribute a line', page('<guard-community-modal\n  isdesktop\n  country="US"\n>')],
        ["the element, beside another community's post", page(postElement('t3_zzz999') + NOTICE)],
    ])('%s', (_, html) => {
        expect(isClosedCommunityPage(html)).toBe(true)
    })

    it.each([
        ["an item's thread, with the element beside it", commentsPage(commentEl(COMMENT, USER) + NOTICE, COMMENT)],
        ['its thread without the item, with the element beside it', commentsPage(NOTICE, COMMENT)],
        [
            "the element's name in words and a script alone",
            page('<p>&lt;guard-community-modal&gt;</p><script>{"a":"guard-community"}</script>'),
        ],
        ["the element's name in an attribute alone", page('<div class="guard-community-modal"></div>')],
        ['a post by itself', page(postElement(POST))],
        ["Reddit's over-18 page", over18Page(POST)],
        ['the element of the over-18 page of 2025', NSFW_GATE],
        ["Reddit's front page", FRONT_PAGE],
        ['a page with no post and no tree', NO_TREE],
    ])('not %s', (_, html) => {
        expect(isClosedCommunityPage(html)).toBe(false)
    })

    it('by names the news feed adds to it, where each is a well-formed one', () => {
        const renamed = page('<community-wall-dialog></community-wall-dialog>')
        expect(isClosedCommunityPage(renamed)).toBe(false)
        const fed = sanitizeMarkupConfig({ closed_community_tags: ['community-wall', '<div', '.*'] })
        expect(fed).toEqual({ closedCommunityTags: ['community-wall'] })
        setMarkupConfig(fed)
        try {
            for (const html of [renamed, closedCommunityPage('closed')]) expect(isClosedCommunityPage(html)).toBe(true)
            expect(isClosedCommunityPage(NO_TREE)).toBe(false)
        } finally {
            setMarkupConfig({})
        }
    })
})

describe.each([
    ['a post', POST, { permalink: '/r/closed/comments/def456/a_title/' }],
    ['a comment', COMMENT, { permalink: '/r/closed/comments/def456/a_title/ghi789/', link_id: POST }],
])("%s's own page", (_, id, meta) => {
    const read = async (html, signedIn) => {
        const visit = {}
        // As both fetchers do, which ask it of every page
        const fetchHtml = async (__, accept) => {
            accept(html)
            return html
        }
        const verdict = await fetchAndClassifyItemPage(id, meta, fetchHtml, 'removed', signedIn, visit)
        return { verdict, visit }
    }

    it.each([
        ['signed out', false],
        ['the second account', true],
    ])('that notice, read by %s: no verdict, and known for what it is', async (__, signedIn) => {
        expect(await read(closedCommunityPage('closed'), signedIn)).toEqual({
            verdict: 'unknown',
            visit: { gate: "a closed community's page" },
        })
    })

    it('a page that says nothing: no verdict, and known for nothing', async () => {
        expect(await read(NO_TREE, false)).toEqual({ verdict: 'unknown', visit: {} })
    })
})

// --- What it means, on whole checks of the backup ---

const local = () => __getLocalStorage()
const LIST = ownListKey(USER)
const told = () => (__getSyncStorage().changes_u_alice || []).map(change => change.i)
const PUB = 't1_pub1'
const KINDS = [
    ['a post', { id: 't3_cl1', make: postOf }],
    ['a comment', { id: 't1_cl1', make: (id, created, options) => commentOf(id, created, { post: POST, ...options }) }],
]
// The item in question, made 100 minutes before the run, with its own page as
// told by the minute, and one everyone sees listed. Each has its stored
// record, so each is in every check's lookup.
const record = (created, p, s) => ({ t: 'words', o: 1, c: Math.floor(created / 1000), n: 0, r: 0, p, s })
const begin = async (kind, { viewer = false, shown = () => false, own, others = () => [] }) => {
    const all = T0 => [
        kind.make(kind.id, T0 - 100 * MIN, {
            subreddit: 'closed',
            shown: t => shown((t - T0) / MIN),
            own: t => own((t - T0) / MIN),
        }),
        ...others(T0),
        commentOf(PUB, T0 - 3 * DAY),
    ]
    const of = prefix => T0 => all(T0).filter(item => item.id.startsWith(prefix))
    await setUpTabs({
        viewer,
        comments: of('t1_'),
        posts: of('t3_'),
        local: T0 => ({
            items_u_alice: Object.fromEntries(
                all(T0).map(({ id, created, post, subreddit }) => [id, record(created, post, subreddit)]),
            ),
        }),
    })
}
// never: minutes until the notice of one never shown is read again
const VIEWS = [
    [
        'signed out',
        {
            viewer: false,
            never: { t1: 24 * 60, t3: 6 * 60 },
            reads: 'public:item',
            verdicts: 'www_absent_item_verdicts',
            streak: () => local().absent_verify_consecutive_failures,
            warning: 'absent_verify_unavailable',
        },
    ],
    [
        'the second account',
        {
            viewer: true,
            never: { t1: 6 * 60, t3: 6 * 60 },
            reads: 'viewer:item',
            verdicts: 'viewer_page_verdicts',
            streak: () => local().viewer_thread_consecutive_failures?.failures,
            warning: 'viewer_verify_unavailable',
        },
    ],
]
// Checks from minute 0 to minute to, step minutes apart: those that read an
// item's own page, those the warning was up at, and those that left a failed
// read counted toward it
const run = async (view, to, step = 5) => {
    const reads = []
    const warned = []
    const counted = []
    for (let m = 0; m <= to; m += step) {
        if ((await checkAt(m)).includes(view.reads)) reads.push(m)
        if (local().error_status === view.warning) warned.push(m)
        if (view.streak()) counted.push(m)
    }
    return { reads, warned, counted }
}
const listed = m => m < 20
// Reddit's challenge, which each reader solves, before a page
const CHALLENGE =
    '<html><body><script>const solution = await(async e=>e+e)("ab");</script><form hidden method="GET">' +
    '<input type="hidden" name="js_challenge" value="1"/><input type="hidden" name="jsc_token" value="tok1"/>' +
    '</form></body></html>'
// A listed post's own page is read too while it's young (page-verify.ts
// verifyFeedPresentPosts), so where one was listed only later reads tell
const since = (reads, minute) => reads.filter(m => m >= minute)

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    quickReads()
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    tearDown()
})

describe.each(VIEWS)("the notice in place of an item's own page, read by %s", (_, view) => {
    describe.each(KINDS)('%s', (__, kind) => {
        const never = view.never[kind.id.slice(0, 2)]

        it(`no view has shown: read once, then ${never / 60} hours on, none a failed read`, async () => {
            await begin(kind, { viewer: view.viewer, own: () => 'closed' })
            const { reads, warned, counted } = await run(view, never + 5)
            expect(reads).toEqual([0, never])
            expect([warned, counted]).toEqual([[], []])
            expect(local()[view.verdicts][kind.id]).toMatchObject({ v: 'unknown', h: 2 })
            expect(told()).toEqual([])
        }, 30000)

        it('listed until its community closed at minute 20: one read, then 6 hours on, none a failed read', async () => {
            await begin(kind, { viewer: view.viewer, shown: listed, own: m => (listed(m) ? 'live' : 'closed') })
            const { reads, warned, counted } = await run(view, 385)
            expect(since(reads, 20)).toEqual([20, 380])
            expect([warned, counted]).toEqual([[], []])
            expect(local()[view.verdicts][kind.id]).toMatchObject({ v: 'unknown', h: 2 })
            expect(told()).toEqual([])
        }, 30000)

        it('after pages that said nothing until the warning came: the warning goes with the check that reads it', async () => {
            await begin(kind, {
                viewer: view.viewer,
                shown: listed,
                own: m => (listed(m) ? 'live' : m < 145 ? 'notree' : 'closed'),
            })
            const { reads, warned, counted } = await run(view, 200)
            expect(since(reads, 20)).toEqual([20, 50, 80, 110, 140, 170])
            expect(warned).toEqual([140, 145, 150, 155, 160, 165])
            expect(counted.at(-1)).toBe(165)
        }, 30000)

        it('behind a challenge at every read: known for what it is still, none a failed read', async () => {
            await begin(kind, { viewer: view.viewer, own: () => 'closed' })
            answering((what, url) =>
                what === view.reads && !url.includes('solution=') ? res(200, CHALLENGE) : undefined,
            )
            const { reads, warned, counted } = await run(view, 355)
            expect(reads).toEqual([0])
            expect([warned, counted]).toEqual([[], []])
        }, 30000)

        // The other's reads alone, every half hour from its going at minute 20
        it('beside a comment others saw whose page says nothing: only that one counts toward the warning, which comes', async () => {
            const X = 't1_cx1'
            await begin(kind, {
                viewer: view.viewer,
                own: () => 'closed',
                others: T0 => [
                    commentOf(X, T0 - 120 * MIN, {
                        post: 't3_xyz123',
                        shown: t => t < T0 + 20 * MIN,
                        own: t => (t < T0 + 20 * MIN ? 'live' : 'notree'),
                    }),
                ],
            })
            const { reads, warned, counted } = await run(view, 145)
            expect(reads).toEqual([0, 20, 50, 80, 110, 140])
            expect(counted[0]).toBe(20)
            expect(warned).toEqual([140, 145])
            expect(local()[view.verdicts][kind.id]).toMatchObject({ v: 'unknown', h: 2 })
            expect(local()[view.verdicts][X]).not.toHaveProperty('h')
        }, 30000)

        it("kept from before as another comment's failed reads end, listed again: the warning goes at that check", async () => {
            const others = T0 => {
                const away = t => t >= T0 + 20 * MIN && t < T0 + 170 * MIN
                return [
                    commentOf('t1_cx1', T0 - 120 * MIN, {
                        post: 't3_xyz123',
                        shown: t => !away(t),
                        own: t => (t < T0 + 20 * MIN ? 'live' : 'notree'),
                    }),
                ]
            }
            await begin(kind, { viewer: view.viewer, own: () => 'closed', others })
            const { warned, counted } = await run(view, 200)
            expect(warned).toEqual([140, 145, 150, 155, 160, 165])
            expect(counted.at(-1)).toBe(165)
        }, 30000)

        it("read in the same check as another post's page that says nothing: that one counts toward the warning", async () => {
            const others = T0 => [postOf('t3_cx1', T0 - 120 * MIN, { shown: false, own: 'notree' })]
            await begin(kind, { viewer: view.viewer, own: () => 'closed', others })
            const { reads, warned, counted } = await run(view, 130)
            expect(reads).toEqual([0, 30, 60, 90, 120])
            expect(counted[0]).toBe(0)
            expect(warned).toEqual([120, 125, 130])
        }, 30000)

        // The notice was read at 0. Until 0.0.6.9 its page was asked for again
        // only 6 hours on, whatever the view had listed since.
        it('its community opens at minute 60 and it is removed at 80: told by the checks after, as any removal', async () => {
            await begin(kind, {
                viewer: view.viewer,
                shown: m => m >= 60 && m < 80,
                own: m => (m < 60 ? 'closed' : m < 80 ? 'live' : 'removed'),
            })
            const { warned, counted } = await run(view, 100)
            expect(told()).toEqual([kind.id])
            expect([warned, counted]).toEqual([[], []])
        }, 30000)

        it('then a page that says nothing and is no notice, for one others saw: failed reads every half hour, and the warning at the fifth', async () => {
            await begin(kind, {
                viewer: view.viewer,
                shown: listed,
                own: m => (listed(m) ? 'live' : m < 60 ? 'closed' : 'notree'),
            })
            const { reads, warned } = await run(view, 500)
            expect(since(reads, 20)).toEqual([20, 380, 410, 440, 470, 500])
            expect(warned).toEqual([500])
            expect(local()[view.verdicts][kind.id]).not.toHaveProperty('h')
        }, 30000)
    })
})

// Its community closes for the last 20 minutes of every hour. Each time it goes
// from the list, which may be its removal, so its page is read, but only twice
// in the 6 hours a notice is kept.
it.each(VIEWS)(
    'a comment in a community that closes every hour, read by %s: two reads, then two more 6 hours on',
    async (_, view) => {
        const closed = m => m % 60 >= 40
        await begin(KINDS[1][1], {
            viewer: view.viewer,
            shown: m => !closed(m),
            own: m => (closed(m) ? 'closed' : 'live'),
        })
        const { reads, warned, counted } = await run(view, 800)
        expect(reads).toEqual([40, 100, 400, 460, 760])
        expect([warned, counted]).toEqual([[], []])
        expect(told()).toEqual([])
    },
    30000,
)

// Its removal may be behind the second notice, which is kept no longer than the
// first one would have been
it.each(VIEWS)(
    'a comment whose community closes twice, removed the second time, read by %s: told once 6 hours are over since the first',
    async (_, view) => {
        const closed = m => (m >= 20 && m < 80) || (m >= 300 && m < 310)
        await begin(KINDS[1][1], {
            viewer: view.viewer,
            shown: m => !closed(m) && m < 305,
            own: m => (closed(m) ? 'closed' : m < 305 ? 'live' : 'removed'),
        })
        const { reads, warned } = await run(view, 400)
        expect(reads.slice(0, 3)).toEqual([20, 300, 380])
        expect(warned).toEqual([])
        expect(told()).toEqual([KINDS[1][1].id])
    },
    30000,
)

it.each(VIEWS)(
    'a comment whose community closes again after those 6 hours, read by %s: once, as the first time',
    async (_, view) => {
        const closed = m => (m >= 20 && m < 80) || m >= 400
        await begin(KINDS[1][1], {
            viewer: view.viewer,
            shown: m => !closed(m),
            own: m => (closed(m) ? 'closed' : 'live'),
        })
        const { reads, warned } = await run(view, 700)
        expect(reads).toEqual([20, 400])
        expect(warned).toEqual([])
    },
    30000,
)

it('a notice is over from the first list that shows its item, and is saved so once', () => {
    const kept = { t1_a: { h: 2, t: 1 }, t1_b: { h: 2, t: 1, l: 1 }, t1_c: { t: 1 } }
    expect(endGates(kept, ['t1_a', 't1_b', 't1_c'])).toBe(true)
    expect(kept).toEqual({ t1_a: { h: 2, t: 1, over: 1 }, t1_b: { h: 2, t: 1, l: 1 }, t1_c: { t: 1 } })
    expect(endGates(kept, ['t1_a', 't1_b', 't1_c'])).toBe(false)
})

// The shorter page is read before the full one. The full one is asked for all the
// same, as it may show the item or that it's gone. Refused, the notice is what's
// known, and that's no failed read.
describe.each(VIEWS)("a comment's own page read by %s, the notice on the shorter page", (_, view) => {
    const kind = KINDS[1][1]
    // The full page's answer from minute 20, when it's listed no more
    const beginWith = async full => {
        await begin(kind, { viewer: view.viewer, shown: listed, own: m => (listed(m) ? 'live' : 'removed') })
        const start = Date.now()
        answering((what, url) => {
            if (what !== view.reads || Date.now() < start + 20 * MIN) return undefined
            return url.includes('/svc/') ? res(200, closedCommunityPage('closed')) : full()
        })
    }

    it('and Reddit refusing the full one: read once in 6 hours, and none is a failed read', async () => {
        await beginWith(blockPage)
        const { reads, warned, counted } = await run(view, 385)
        expect(since(reads, 20)).toEqual([20, 380])
        expect([warned, counted]).toEqual([[], []])
        expect(local()[view.verdicts][kind.id]).toMatchObject({ v: 'unknown', h: 2 })
        expect(told()).toEqual([])
    }, 30000)

    // Until 0.0.6.9's review this was a failed read each half hour, under a
    // warning that never ended
    it("and the full one Reddit's puzzle, whose solution is refused: the same", async () => {
        await beginWith(() => res(200, CHALLENGE))
        const { reads, warned, counted } = await run(view, 385)
        expect(since(reads, 20)).toEqual([20, 380])
        expect([warned, counted]).toEqual([[], []])
        expect(local()[view.verdicts][kind.id]).toMatchObject({ v: 'unknown', h: 2 })
    }, 30000)

    it('and on the full one: that is asked for one way only', async () => {
        const full = vi.fn(() => res(200, closedCommunityPage('closed')))
        await beginWith(full)
        const { reads } = await run(view, 300)
        expect(since(reads, 20)).toEqual([20])
        expect(full).toHaveBeenCalledTimes(1)
    }, 30000)

    it('and the full one its thread without it: its removal is told', async () => {
        await beginWith(() => undefined)
        await run(view, 45)
        expect(told()).toEqual([kind.id])
    }, 30000)

    it("and a 429 on the full one: that ends the check, and isn't taken for the notice", async () => {
        let limited = true
        await beginWith(() => (limited ? json(429, {}) : undefined))
        await run(view, 20)
        expect(endedBackoff()).toBeGreaterThan(Date.now())
        limited = false
        for (let m = 25; m <= 75; m += 5) await checkAt(m)
        expect(told()).toEqual([kind.id])
    }, 30000)
})

// Signed out a page is asked for in several ways, until one gives a page that
// decides. Where none does, the reader gets the last it couldn't read
// (www-fetcher.ts), which needn't be the notice another way gave it.
describe.each(KINDS)('%s signed out', (_, kind) => {
    it.each([
        ['the first', 'no-store'],
        ['the last', 'reload'],
    ])(
        "%s way of asking given the notice and the others Reddit's front page: known for what it is still, no failed read",
        async (__, way) => {
            const view = VIEWS[0][1]
            await begin(kind, { shown: listed, own: m => (listed(m) ? 'live' : 'closed') })
            const answer = globalThis.fetch
            const ways = new Set()
            vi.stubGlobal(
                'fetch',
                vi.fn(async (url, init) => {
                    if (kindOf(String(url), init) !== view.reads) return answer(url, init)
                    ways.add(init.cache)
                    return init.cache === way ? answer(url, init) : res(200, FRONT_PAGE)
                }),
            )
            const { reads, warned, counted } = await run(view, 200)
            expect([...ways]).toEqual(['no-store', 'no-cache', 'reload'])
            expect(since(reads, 20)).toEqual([20])
            expect([warned, counted]).toEqual([[], []])
            expect(local()[view.verdicts][kind.id]).toMatchObject({ v: 'unknown', h: 2 })
        },
        30000,
    )
})

// The second account's JSON may still answer while the person's own is refused
it.each(KINDS)(
    "%s no view has shown, the second account's JSON saying its community is private: asked for once, then 6 hours on, none a failed read",
    async (_, kind) => {
        const view = VIEWS[1][1]
        await begin(kind, { viewer: true, own: () => 'closed' })
        delete local()[CAPABILITY_REST_KEY].viewer_json
        let threads = 0
        answering((what, url) => {
            if (what !== 'viewer:json') return undefined
            if (url.includes('/comments/')) {
                threads++
                return json(403, { reason: 'private', message: 'Forbidden', error: 403 })
            }
            const listed = url.includes('/comments.json') ? [{ data: { name: PUB, author: USER, body: 'Words' } }] : []
            return json(200, { data: { after: null, children: listed } })
        })
        const asked = []
        const failing = []
        for (let m = 0; m <= 365; m += 5) {
            const before = threads
            await checkAt(m)
            if (threads > before) asked.push(m)
            if (view.streak() || local().error_status) failing.push([m, local().error_status])
        }
        expect(asked).toEqual([0, 360])
        expect(failing).toEqual([])
        expect(told()).toEqual([])
    },
    30000,
)
// Listed though its thread is closed to that account, as in a quarantined
// community it hasn't opted in to: that it's listed says nothing new
it('a post that JSON lists, saying its community is quarantined: asked for once too', async () => {
    const { id } = KINDS[0][1]
    await begin(KINDS[0][1], { viewer: true, shown: () => true, own: () => 'closed' })
    delete local()[CAPABILITY_REST_KEY].viewer_json
    const asked = []
    let now
    const thing = (name, extra) => ({ data: { name, author: USER, ...extra } })
    answering((what, url) => {
        if (what !== 'viewer:json') return undefined
        if (url.includes('/comments/')) {
            asked.push(now)
            return json(403, { reason: 'quarantined', message: 'Forbidden', error: 403 })
        }
        const shown = url.includes('/comments.json') ? thing(PUB, { body: 'Words' }) : thing(id, { title: 'A title' })
        return json(200, { data: { after: null, children: [shown] } })
    })
    for (now = 0; now <= 100; now += 5) await checkAt(now)
    expect(asked).toEqual([0])
    expect(told()).toEqual([])
}, 30000)
it("the same comment, then listed by that JSON from minute 60 and gone from it at 80, removed: its thread is asked for again at once, and it's told", async () => {
    const { id } = KINDS[1][1]
    await begin(KINDS[1][1], { viewer: true, own: () => 'closed' })
    delete local()[CAPABILITY_REST_KEY].viewer_json
    const asked = []
    let now
    const thing = name => ({ data: { name, author: USER, body: 'Words' } })
    const listing = children => ({ data: { after: null, children } })
    answering((what, url) => {
        if (what !== 'viewer:json') return undefined
        if (url.includes('/comments/')) {
            asked.push(now)
            return now < 80
                ? json(403, { reason: 'private', message: 'Forbidden', error: 403 })
                : json(200, [listing([{ data: { name: POST, title: 'A title' } }]), listing([])])
        }
        const shown = now >= 60 && now < 80 ? [thing(id)] : []
        return json(200, listing(url.includes('/comments.json') ? [...shown, thing(PUB)] : []))
    })
    for (now = 0; now <= 100; now += 5) await checkAt(now)
    expect(asked.slice(0, 2)).toEqual([0, 80])
    expect(told()).toEqual([id])
}, 30000)

// What the JSON knew of a community before Reddit refused it spreads to a new
// item in it from the remembered list (own-pages.ts pageMarks), so there not
// even the notice is asked for
it.each(KINDS)(
    '%s in a community the JSON knew as private: nothing read, no warning',
    async (_, kind) => {
        const view = VIEWS[0][1]
        const known = T0 => commentOf('t1_old1', T0 - 2 * DAY, { subreddit: 'closed', post: 't3_abc999', shown: false })
        await begin(kind, { own: () => 'closed', others: T0 => [known(T0)] })
        const { created } = known(Date.now())
        local()[LIST].items = [
            {
                name: 't1_old1',
                created_utc: Math.floor(created / 1000),
                permalink: '/r/closed/comments/abc999/a_title/old1/',
                subreddit_type: 'private',
            },
        ]
        const { reads, warned, counted } = await run(view, 100)
        expect([reads, warned, counted]).toEqual([[], [], []])
        expect(told()).toEqual([])
    },
    30000,
)
