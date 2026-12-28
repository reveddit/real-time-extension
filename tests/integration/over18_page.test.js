// Reddit's over-18 page, which a reader it doesn't let into an NSFW thread gets
// in place of a comment's own page, and which never says whether the comment is
// there (parse_html/new.ts isOver18Page). A comment behind it is read again
// only after 6 hours, or signed out after a day where no one was ever seen to
// see it, as with a thread NSFW from the start: every 6 hours took more reads
// than before round 7 (that round's long runs). None of its reads is a failed
// one or counts toward a warning, whatever is known of the comment: until round
// 7 one others could see before its thread was marked NSFW was read every half
// hour under a lasting "can't confirm removals" (the runs review's A). A page
// that says nothing and isn't known for the over-18 page stays a failed read
// for such a comment, as it may be the removal (review 5's N1). The pages are
// made up, in the shape of the Wayback Machine's copies of 2025 and 2026.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import {
    checkAt,
    commentOf,
    DAY,
    kindOf,
    MIN,
    NO_TREE,
    NSFW_GATE,
    over18Page,
    setUp,
    tearDown,
    USER,
} from '../mocks/backup-checks.js'
import { commentEl, FRONT_PAGE } from '../mocks/public-profile.js'
import { res } from '../mocks/responses.js'
import { postElement } from '../reddit-markup.js'
import { NEWS_CACHE_KEY } from '../../src/src/news'
import { ownListKey } from '../../src/src/own-pages'
import { sanitizeMarkupConfig, setMarkupConfig } from '../../src/src/markup-config'
import { fetchAndClassifyItemPage } from '../../src/src/page-verify'
import { isOver18Page } from '../../src/src/parse_html/new'

// --- What's read as it ---

const POST = 't3_def456'
const OTHER = 't3_zzz999'
const page = body => `<!DOCTYPE html><html><body><shreddit-app>${body}</shreddit-app></body></html>`
// An NSFW thread Reddit lets its reader into, as a copy of August 2026 has it
const servedWhole = comments =>
    page(
        postElement(POST, { attributes: 'nsfw subreddit-nsfw' }) +
            `<shreddit-comment-tree id="comment-tree" post-id="${POST}" is-nsfw>${comments}</shreddit-comment-tree>`,
    )

describe('a page read as the over-18 page of a comment in the thread t3_def456', () => {
    it.each([
        ['the shape of 2026: its own post marked nsfw, and no comment tree', over18Page(POST)],
        [
            'its post, an attribute a line',
            page(`<shreddit-post\n  id="${POST}"\n  nsfw\n  post-title="A"\n></shreddit-post>`),
        ],
        [
            "its post marked, another thread's beside it",
            page(postElement(OTHER) + postElement(POST, { attributes: 'nsfw' })),
        ],
        ['the element copies of 2025 had for it, with no post', NSFW_GATE],
        ["that element, with another thread's post", NSFW_GATE.replace('</shreddit-app>', postElement(OTHER))],
    ])('%s', (_, html) => {
        expect(isOver18Page(html, POST)).toBe(true)
    })

    it.each([
        ["another thread's over-18 page", over18Page(OTHER)],
        ['its own post, not marked', page(postElement(POST))],
        [
            "its own post not marked, another thread's marked",
            page(postElement(POST) + postElement(OTHER, { attributes: 'nsfw' })),
        ],
        ['the word in its title alone', page(postElement(POST, { postTitle: 'is this nsfw or not' }))],
        ['only its community marked', page(postElement(POST, { attributes: 'subreddit-nsfw' }))],
        [
            "the element's name in words and a script alone",
            page('<p>&lt;xpromo-nsfw-blocking-container&gt;</p><script>{"a":"nsfw-blocking"}</script>'),
        ],
        ['the thread served whole, with other comments', servedWhole(commentEl('t1_other1', 'someone'))],
        ['the thread served whole, with no comment', servedWhole('')],
        ["Reddit's front page", FRONT_PAGE],
        ['a page with no post and no tree', NO_TREE],
    ])('not %s', (_, html) => {
        expect(isOver18Page(html, POST)).toBe(false)
    })

    it('by names the news feed adds to those, where each is a well-formed one', () => {
        const renamed = page(postElement(POST, { attributes: 'mature' }))
        const element = page('<xpromo-age-gate-container></xpromo-age-gate-container>')
        expect([renamed, element].map(html => isOver18Page(html, POST))).toEqual([false, false])
        const fed = sanitizeMarkupConfig({
            over18_post_attributes: ['mature', 'bad name', '"x"'],
            over18_page_tags: ['age-gate', '<div', '.*'],
        })
        expect(fed).toEqual({ over18PostAttributes: ['mature'], over18PageTags: ['age-gate'] })
        setMarkupConfig(fed)
        try {
            for (const html of [renamed, element, over18Page(POST), NSFW_GATE]) {
                expect(isOver18Page(html, POST)).toBe(true)
            }
            expect(isOver18Page(page(postElement(POST)), POST)).toBe(false)
        } finally {
            setMarkupConfig({})
        }
    })
})

it("isn't looked for on a post's own page, which shows the post whatever it's marked", async () => {
    const visit = {}
    const meta = { permalink: '/r/mixed/comments/def456/a_title/' }
    // As both fetchers do, which ask it of every page
    const fetchHtml = async (_, accept) => {
        expect(accept(NSFW_GATE)).toBe(false)
        return NSFW_GATE
    }
    expect(await fetchAndClassifyItemPage(POST, meta, fetchHtml, 'removed', false, visit)).toBe('unknown')
    expect(visit).toEqual({})
})

// --- What it means, on whole checks of the backup ---

const local = () => __getLocalStorage()
const LIST = ownListKey(USER)
// A comment on a thread of its own, made 100 minutes before the run, its own
// page as told by the minute; and one everyone sees listed
const C = 't1_cm1'
const PUB = 't1_pub1'
const record = (created, p, s) => ({ t: 'words', o: 1, c: Math.floor(created / 1000), n: 0, r: 0, p, s })
const begin = async ({ viewer = false, shown = () => false, own, others = () => [], local: more = () => ({}) }) =>
    setUp({
        viewer,
        comments: T0 => [
            commentOf(C, T0 - 100 * MIN, {
                subreddit: 'mixed',
                post: POST,
                shown: t => shown((t - T0) / MIN),
                own: t => own((t - T0) / MIN),
            }),
            ...others(T0),
            commentOf(PUB, T0 - 3 * DAY),
        ],
        local: T0 => ({
            items_u_alice: {
                [C]: record(T0 - 100 * MIN, POST, 'mixed'),
                [PUB]: record(T0 - 3 * DAY, 't3_abc123', 'pics'),
            },
            ...more(T0),
        }),
    })
// never: minutes until the over-18 page of one never shown is read again
const VIEWS = [
    [
        'signed out',
        {
            viewer: false,
            never: 24 * 60,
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
            never: 6 * 60,
            reads: 'viewer:item',
            verdicts: 'viewer_page_verdicts',
            streak: () => local().viewer_thread_consecutive_failures?.failures,
            warning: 'viewer_unavailable',
        },
    ],
]
// Checks from minute from to minute to, step minutes apart: those that read
// the comment's own page, those the warning was up at, and those that left a
// failed read counted toward it
const run = async (view, to, { from = 0, step = 5 } = {}) => {
    const reads = []
    const warned = []
    const counted = []
    for (let m = from; m <= to; m += step) {
        if ((await checkAt(m)).includes(view.reads)) reads.push(m)
        if (local().error_status === view.warning) warned.push(m)
        if (view.streak()) counted.push(m)
    }
    return { reads, warned, counted }
}
const listed = m => m < 20
const PAGES = [
    ['its shape of 2026', 'gate'],
    ['the element of 2025', 'gate2025'],
]

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
})
afterEach(() => {
    vi.useRealTimers()
    tearDown()
})

describe.each(VIEWS)("a comment's own page read by %s, the over-18 page", (_, view) => {
    it.each(PAGES)(
        'from the first, for one no view has shown (%s): gated at its first load, none a failed read',
        async (__, own) => {
            await begin({ viewer: view.viewer, own: () => own })
            const { reads, warned, counted } = await run(view, view.never + 5)
            expect(reads).toEqual([0, view.never])
            expect([warned, counted]).toEqual([[], []])
            expect(local()[view.verdicts][C]).toMatchObject({ v: 'unknown', h: 2 })
        },
        30000,
    )

    it.each(PAGES)(
        'after the view listed it until minute 20 (%s): one read, then 6 hours on, none a failed read',
        async (__, own) => {
            await begin({ viewer: view.viewer, shown: listed, own: m => (listed(m) ? 'live' : own) })
            const { reads, warned, counted } = await run(view, 385)
            expect(reads).toEqual([20, 380])
            expect([warned, counted]).toEqual([[], []])
            expect(local()[LIST].items.find(item => item.name === C)).toMatchObject(
                view.viewer ? { listedBy: 'bob' } : { listedOut: true },
            )
            expect(local()[view.verdicts][C]).toMatchObject({ v: 'unknown', h: 2 })
        },
        30000,
    )

    it('after its own page showed it, hidden on the profile: one read, then 6 hours on, none a failed read', async () => {
        await begin({ viewer: view.viewer, own: m => (listed(m) ? 'live' : 'gate') })
        const { reads, warned, counted } = await run(view, 400)
        const after = reads.filter(m => m >= 20)
        expect(after).toHaveLength(2)
        expect(after[1] - after[0]).toBe(360)
        expect([warned, counted]).toEqual([[], []])
    }, 30000)

    it('of one the JSON knew before, its class known: one read, then 6 hours on, none a failed read', async () => {
        const known = T0 => ({
            [LIST]: {
                id: 't2_alice1',
                items: [
                    {
                        name: C,
                        created_utc: Math.floor((T0 - 100 * MIN) / 1000),
                        permalink: `/r/mixed/comments/def456/a_title/${C.slice(3)}/`,
                    },
                ],
            },
        })
        await begin({ viewer: view.viewer, own: () => 'gate', local: known })
        const { reads, warned, counted } = await run(view, 365)
        expect(local()[LIST].items.find(item => item.name === C)).not.toHaveProperty('fromPage')
        expect(reads).toEqual([0, 360])
        expect([warned, counted]).toEqual([[], []])
    }, 30000)

    // The option makes a thread without the comment 'unknown' too (its valve
    // for a change of Reddit's), which is no reason to doubt this page
    it('with the remote option absentUnverifiedIsUnknown on: known for what it is still', async () => {
        await begin({
            viewer: view.viewer,
            shown: listed,
            own: m => (listed(m) ? 'live' : 'gate'),
            local: T0 => ({
                [NEWS_CACHE_KEY]: {
                    feed: { messages: [], options: { mechanisms: { absentUnverifiedIsUnknown: 'on' } } },
                    lastFetched: T0,
                },
            }),
        })
        const { reads, warned, counted } = await run(view, 200)
        expect(reads).toEqual([20])
        expect([warned, counted]).toEqual([[], []])
    }, 30000)

    it('past a 429 on the shorter page read before it: known for what it is still, no failed read', async () => {
        await begin({ viewer: view.viewer, shown: listed, own: m => (listed(m) ? 'live' : 'gate') })
        const answer = globalThis.fetch
        vi.stubGlobal(
            'fetch',
            vi.fn(async (url, init) =>
                kindOf(String(url), init) === view.reads && String(url).includes('/svc/')
                    ? res(429, '')
                    : answer(url, init),
            ),
        )
        const { reads, warned, counted } = await run(view, 200)
        expect(reads).toEqual([20])
        expect([warned, counted]).toEqual([[], []])
        expect(local()[view.verdicts][C]).toMatchObject({ v: 'unknown', h: 2 })
    }, 30000)

    it('after pages that said nothing until the warning came: the warning goes with the check that reads it', async () => {
        await begin({
            viewer: view.viewer,
            shown: listed,
            own: m => (listed(m) ? 'live' : m < 145 ? 'notree' : 'gate'),
        })
        const { reads, warned, counted } = await run(view, 200)
        expect(reads).toEqual([20, 50, 80, 110, 140, 170])
        expect(warned).toEqual([140, 145, 150, 155, 160, 165])
        expect(counted.at(-1)).toBe(165)
    }, 30000)

    // At minute 35 its page is the only one read, as the other's waits out its
    // half hour
    it("beside one whose page says nothing: that one's reads alone count toward the warning, which comes at its fifth", async () => {
        const X = 't1_cx1'
        const at = (T0, t, m) => t < T0 + m * MIN
        await begin({
            viewer: view.viewer,
            shown: m => m < 35,
            own: m => (m < 35 ? 'live' : 'gate'),
            others: T0 => [
                commentOf(X, T0 - 120 * MIN, {
                    post: 't3_xyz123',
                    shown: t => at(T0, t, 20),
                    own: t => (at(T0, t, 20) ? 'live' : 'notree'),
                }),
            ],
            local: T0 => ({
                items_u_alice: {
                    [C]: record(T0 - 100 * MIN, POST, 'mixed'),
                    [X]: record(T0 - 120 * MIN, 't3_xyz123', 'pics'),
                    [PUB]: record(T0 - 3 * DAY, 't3_abc123', 'pics'),
                },
            }),
        })
        const reads = []
        const rises = []
        let last = 0
        for (let m = 0; m <= 145; m += 5) {
            if ((await checkAt(m)).includes(view.reads)) reads.push(m)
            const now = view.streak() || 0
            if (now !== last) rises.push([m, now])
            last = now
        }
        expect(reads).toEqual([20, 35, 50, 80, 110, 140])
        expect(rises).toEqual([
            [20, 1],
            [50, 2],
            [80, 3],
            [110, 4],
            [140, 5],
        ])
        expect(local().error_status).toBe(view.warning)
        expect(local()[view.verdicts][C]).toMatchObject({ v: 'unknown', h: 2 })
    }, 30000)

    it('then a page that says nothing and is no over-18 page: failed reads every half hour, and the warning at the fifth', async () => {
        await begin({
            viewer: view.viewer,
            shown: listed,
            own: m => (listed(m) ? 'live' : m < 60 ? 'gate' : 'notree'),
        })
        const { reads, warned } = await run(view, 500)
        expect(reads).toEqual([20, 380, 410, 440, 470, 500])
        expect(warned).toEqual([500])
        expect(local()[view.verdicts][C]).not.toHaveProperty('h')
    }, 30000)
})

// A community with another NSFW thread on the list is marked as one
// (own-pages.ts _nsfw_community), which says nothing of whether anyone saw the
// comment: that alone tells how long its over-18 page waits
it.each([
    ['one others saw until minute 20 is read again after 6 hours', listed, [20, 380]],
    ['one no one was seen to see, after a day', () => false, [0, 24 * 60]],
])(
    'signed out, in a community with another NSFW thread on the list: %s',
    async (_, shown, expected) => {
        const view = VIEWS[0][1]
        const N = 't1_cn1'
        await begin({
            shown,
            own: m => (shown(m) ? 'live' : 'gate'),
            others: T0 => [
                commentOf(N, T0 - 110 * MIN, { subreddit: 'mixed', post: OTHER, shown: false, own: 'gate' }),
            ],
            local: T0 => ({
                [LIST]: {
                    id: 't2_alice1',
                    items: [
                        {
                            name: N,
                            created_utc: Math.floor((T0 - 110 * MIN) / 1000),
                            permalink: `/r/mixed/comments/zzz999/a_title/${N.slice(3)}/`,
                            over_18: true,
                        },
                    ],
                },
            }),
        })
        const { reads, warned, counted } = await run(view, expected[1] + 5)
        expect(reads).toEqual(expected)
        expect([warned, counted]).toEqual([[], []])
        expect(local()[view.verdicts][C]).toMatchObject({ v: 'unknown', h: 2 })
    },
    30000,
)

// Signed out a page is asked for in several ways, until one gives a page that
// decides. Where none does, the reader gets the last it couldn't read
// (www-fetcher.ts), which needn't be the over-18 page another way gave it.
it.each([
    ['the first', 'no-store'],
    ['the last', 'reload'],
])(
    "signed out, %s way of asking given the over-18 page and the others Reddit's front page: known for what it is still, no failed read",
    async (_, way) => {
        const view = VIEWS[0][1]
        await begin({ shown: listed, own: m => (listed(m) ? 'live' : 'gate') })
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
        expect(reads).toEqual([20])
        expect([warned, counted]).toEqual([[], []])
        expect(local()[view.verdicts][C]).toMatchObject({ v: 'unknown', h: 2 })
    },
    30000,
)

// Its thread NSFW from the start, so no one was seen to see it, and no longer
// from minute 60, so the view lists it until its removal at 80. Its over-18
// page was read at 0 and may be asked about again only 6 hours on, but no later.
it('signed out, one the view lists once its thread is no longer NSFW: its removal after that is told within 6 hours, not a day', async () => {
    const view = VIEWS[0][1]
    await begin({ shown: m => m >= 60 && m < 80, own: m => (m < 60 ? 'gate' : m < 80 ? 'live' : 'removed') })
    const { reads } = await run(view, 400)
    expect(reads.slice(0, 2)).toEqual([0, 360])
    expect((__getSyncStorage().changes_u_alice || []).map(change => change.i)).toEqual([C])
}, 30000)
