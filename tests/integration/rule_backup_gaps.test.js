// While Reddit refuses the person's list as JSON, their own profile pages give
// it (own-pages.ts): a tab's first page, 8 comments or 3 posts, then a batch at
// a time further down. A first page that shows only new items leaves a gap
// under it, which older batches fill, in turn with whatever else waits; and
// before they have, the next first page may leave another. Each gap is read in
// its turn while its items are among the newest 100, so the removals in it are
// told. Round 10's review found that a third gap took the place of the second,
// and that batches got one in three of the reads that wait: at checks 90 minutes
// or more apart, someone who writes 20 comments a day lost a fifth of their
// removals (118 of 585), with no warning.
// Whole checks on tests/mocks/backup-tabs.js's fake Reddit.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { blockPage, res } from '../mocks/responses.js'
import { answering, checkAt, commentOf, DAY, MIN, tearDown, USER } from '../mocks/backup-checks.js'
import { OTHER, postOf, quickReads, setUpTabs, signInAs, SMALL, theirs } from '../mocks/backup-tabs.js'
import { REMOVED } from '../../src/src/common'

const HOUR = 60 * MIN
const KINDS = { comments: ['t1_', commentOf], posts: ['t3_', postOf] }
// Minutes between two checks, and how many checks it takes at most for a tab's
// first page to be read again
const PACES = {
    'default settings': [1, 10],
    'checks 15 minutes apart': [15, 2],
    'checks an hour apart': [60, 2],
    'checks 4 hours apart': [240, 2],
}
const VIEWS = { 'signed out': false, 'with a second account': true }
const cases = Object.keys(KINDS).flatMap(kind =>
    Object.keys(PACES).flatMap(pace => Object.keys(VIEWS).map(view => [kind, pace, view])),
)
const signedOut = Object.keys(KINDS).flatMap(kind => Object.keys(PACES).map(pace => [kind, pace]))

// Items that come at once, more than a first page holds. A batch reaches past
// what the first page left of one burst into what it left of the burst before,
// though not to its end: its oldest item, removed as it's posted.
const SIZE = { comments: 18, posts: 17 }
const burst = (kind, n, posted) => {
    const [prefix, make] = KINDS[kind]
    return Array.from({ length: SIZE[kind] }, (_, i) =>
        make(`${prefix}d${n}${String(SIZE[kind] - i).padStart(2, '0')}`, posted - (i + 1) * 100, {
            posted,
            ...(i === SIZE[kind] - 1 && { shown: false, own: 'removed' }),
        }),
    )
}

let check
let interval
// How many batches were read since they're answered
let batches
const run = async checks => {
    batches = 0
    for (const end = check + checks; check < end; check++) {
        const own = (await checkAt(check * interval)).filter(read => read.startsWith('own:'))
        const older = own.filter(read => read === 'own:batch').length
        expect(own.length).toBeLessThanOrEqual(2)
        expect(older).toBeLessThanOrEqual(1)
        batches += older
    }
}
// Bursts of a kind, each before its tab's first page is read again. Reddit
// answers no batch till the last has come, so every gap is open at once, unless
// it answers them from the start: then one opens while an older one is read.
const openGaps = async (
    kind,
    count,
    pace = 'checks an hour apart',
    { viewer = false, answered = false, pinned = '', older = 4 } = {},
) => {
    const [every, apart] = PACES[pace]
    interval = every
    check = 0
    const bursts = T0 =>
        Array.from({ length: count }, (_, n) => burst(kind, n, T0 + (1 + n * apart) * interval * MIN - MIN / 2))
            .toReversed()
            .flat()
            .map(item => ({ ...item, pinned: item.id === pinned }))
    setUpTabs({
        interval,
        viewer,
        firstPage: SMALL,
        comments: T0 => [
            ...(kind === 'comments' ? bursts(T0) : []),
            ...Array.from({ length: older }, (_, i) => commentOf(`t1_c${100 + older - i}`, T0 - (i + 1) * HOUR)),
        ],
        // One more than two days old, whose own page is read once an hour
        posts: T0 => [...(kind === 'posts' ? bursts(T0) : []), postOf('t3_c100', T0 - 3 * DAY)],
    })
    let refused = !answered
    answering(read => (read === 'own:batch' && refused ? res(503, '') : undefined))
    await run(1 + count * apart)
    refused = false
}
const changes = () => (__getSyncStorage().changes_u_alice || []).map(change => [change.i, change.g])
const taken = () => [...theirs.comments, ...theirs.posts].filter(item => item.own === 'removed')
const listed = () => __getLocalStorage().own_list_u_alice.items.map(item => item.name)
const newest = () =>
    [...theirs.comments, ...theirs.posts]
        .sort((a, b) => b.created - a.created)
        .slice(0, 100)
        .map(item => item.id)
const tabOf = kind => __getLocalStorage().own_pages[kind === 'posts' ? 'submitted' : kind]

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    quickReads()
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    tearDown()
})

describe('the gaps new items leave under one first page after another', () => {
    it.each(cases)('%s, %s, %s: each is read, and its removal told', async (kind, pace, view) => {
        await openGaps(kind, 3, pace, { viewer: VIEWS[view] })
        await run(30)
        expect(listed()).toEqual(newest())
        expect(changes().sort()).toEqual(
            taken()
                .map(item => [item.id, REMOVED])
                .sort(),
        )
    })

    it.each(signedOut)('%s, %s: one that opens as an older one is read costs neither', async (kind, pace) => {
        await openGaps(kind, 4, pace, { answered: true })
        await run(30)
        expect(listed()).toEqual(newest())
    })

    it.each(['comments', 'posts'])(
        '%s: a batch that reads into the next gap goes on from there, and costs no read twice',
        async kind => {
            await openGaps(kind, 3)
            await run(30)
            expect(listed()).toEqual(newest())
            expect(batches).toBe(2)
            expect(tabOf(kind)).not.toHaveProperty('more')
        },
    )

    it('nor does it down to the tab’s end, past the gap a list that began empty left', async () => {
        await openGaps('comments', 2, 'checks an hour apart', { older: 30 })
        await run(30)
        expect(listed()).toEqual(newest())
        // The 66 but the 8 on the newest first page, 25 a batch
        expect(batches).toBe(3)
    })

    it('one past the newest 100 is left, as the JSON’s list would', async () => {
        await openGaps('comments', 7)
        await run(30)
        expect(listed()).toEqual(newest())
        // The 100 but the 8 on the newest first page, 25 a batch, and one read past
        // them, as those that failed least go first
        expect(batches).toBe(5)
        expect(tabOf('comments')).not.toHaveProperty('more')
    })

    it('every other read is a batch, while an older post and a comment asked about before wait too', async () => {
        await openGaps('comments', 5)
        // Its author deletes it, and its own page never says so
        theirs.comments = theirs.comments.filter(item => item.id !== 't1_c101')
        const waited = []
        answering((read, url) => {
            if (read === 'own:batch') waited.push('batch')
            if (read !== 'own:item') return undefined
            waited.push(url.includes('/c100/') ? 'post' : 'again')
            return url.includes('/c101/') ? res(403, '') : undefined
        })
        await run(12)
        expect(waited.join(' ')).toContain('batch post batch again batch post')
    })

    // A first page that ends where a gap starts, or past there as one of the
    // newest was deleted, or a batch that ends in the next gap
    it.each([
        ['a first page', 'own:comments', 0, SMALL.comments],
        ['a first page that goes past one', 'own:comments', 1, SMALL.comments],
        ['a batch', 'own:batch', 0, SMALL.comments + 25],
    ])('none goes with %s that says, once, that the tab ends there', async (_, kind, deleted, end) => {
        await openGaps('comments', 3)
        const all = (theirs.comments = theirs.comments.slice(deleted))
        let said = 0
        answering(read => {
            if (read !== kind || said++) return
            theirs.comments = all.slice(0, end)
            queueMicrotask(() => (theirs.comments = all))
        })
        await run(30)
        expect(said).toBeGreaterThan(1)
        expect(listed()).toEqual(newest())
    })

    // A post in a gap is known once it's pinned to the profile, above the
    // others. Unpinned, it's back among its neighbors, still unknown.
    it.each([
        ['a first page', 1, 't3_d015'],
        ['a batch', 2, 't3_d010'],
    ])('none goes with %s that shows a post in it that was pinned', async (_, count, pinned) => {
        await openGaps('posts', count, 'checks an hour apart', { pinned })
        theirs.posts.find(item => item.id === pinned).pinned = false
        await run(30)
        expect(listed()).toEqual(newest())
    })

    // One read in its place, before it was pinned or since, joins the list
    it.each(['before', 'since'])('no batch goes to one read in its place %s it was pinned', async when => {
        await openGaps('posts', 1, 'checks an hour apart', { pinned: when === 'since' && 't3_d017' })
        const [top] = theirs.posts
        const pin = async pinned => {
            top.pinned = pinned
            await run(30)
        }
        await pin(false)
        if (when === 'before') await pin(true)
        const newer = ['t3_e002', 't3_e001'].map((id, i) => postOf(id, Date.now() + (2 - i) * MIN))
        theirs.posts = [...newer, ...theirs.posts]
        await pin(false)
        expect(listed()).toEqual(newest())
        expect(batches).toBe(0)
    })

    // It kept the older by itself, and neither with its oldest item. At the
    // default settings another first page is read before the older's turn.
    it('two that 0.0.6.3 kept are both read', async () => {
        await openGaps('comments', 2, 'default settings')
        const tab = tabOf('comments')
        delete tab.more.oldest
        delete tab.resume[0].oldest
        tab.resume = tab.resume[0]
        await run(30)
        expect(listed()).toEqual(newest())
    })
})

// A batch Reddit has no page for fails for good. It's asked for ever more
// seldom, and stays first: round 5's review found the gaps behind it waiting for
// good.
describe('a gap whose batch keeps failing', () => {
    it.each(signedOut)(
        '%s, %s: the ones behind it are read, for no more reads with their login',
        async (kind, pace) => {
            let failing
            const ownReads = async dropped => {
                await openGaps(kind, 3, pace)
                const { more } = tabOf(kind)
                // Its 11th failure in a row is the next
                Object.assign(more, { fails: 10, failedAt: 0 })
                if (dropped) delete tabOf(kind).resume
                failing = true
                let reads = 0
                answering((read, url) => {
                    if (read.startsWith('own:')) reads++
                    return read === 'own:batch' && failing && url === more.url ? res(404, '') : undefined
                })
                await run(40)
                return reads
            }
            const dropped = await ownReads(true)
            const others = newest().filter(id => !id.includes('_d2'))
            expect(listed()).not.toEqual(expect.arrayContaining(others))
            tearDown()
            expect(await ownReads(false)).toBeLessThanOrEqual(dropped)
            expect(listed()).toEqual(expect.arrayContaining(others))
            // It takes no first page's turn itself
            let first = 0
            answering(read => void (read === `own:${kind === 'posts' ? 'submitted' : kind}` && first++))
            await run(6 * PACES[pace][1])
            expect(first).toBeGreaterThanOrEqual(6)
            // And it's still asked for, every 6 hours
            failing = false
            await run((7 * 60) / interval + 4)
            expect(listed()).toEqual(newest())
        },
    )
})

// The checks go on as whichever account the person is signed in to. The max
// review of 0.0.6.4 found that a change of accounts, and back, forgot the gaps
// of the first, for as long as Reddit refused the JSON.
// A removal is told once an own page shows the item is still there, so not deleted
// by its author, and the older batch that fills a gap may be that page
it.each(Object.keys(PACES))('%s: one whose own page fails is told once a batch shows it', async pace => {
    await openGaps('comments', 1, pace)
    const item = theirs.comments.find(({ id }) => id === 't1_c102')
    Object.assign(item, { shown: false, own: 'removed' })
    let asked = 0
    answering((read, url) => {
        if (read === 'own:item' && url.includes('/c102/')) asked++
        return read === 'own:item' || (read === 'own:batch' && asked < 2) ? res(503, '') : undefined
    })
    await run(Math.max(60, 400 / interval))
    expect(asked).toBeGreaterThan(1)
    expect(changes()).toContainEqual([item.id, REMOVED])
})

// Each has failures of its own, so asked for one after another they'd cost as many
// reads as they are
it.each(signedOut.filter(([, pace]) => PACES[pace][0] >= 15))(
    '%s, %s: three gaps whose batches all fail cost no more reads than one',
    async (kind, pace) => {
        const asked = async count => {
            await openGaps(kind, count, pace)
            answering(read => (read === 'own:batch' ? res(503, '') : undefined))
            await run(40)
            return batches
        }
        const one = await asked(1)
        expect(one).toBeGreaterThan(5)
        tearDown()
        expect(await asked(3)).toBeLessThanOrEqual(one)
    },
)

describe('signing in to another account with gaps open, and back', () => {
    // Another burst comes while they're away
    const away = async (kind, n = 2) => {
        signInAs(OTHER)
        await run(3)
        theirs[kind].unshift(...burst(kind, n, Date.now()))
        signInAs(USER)
    }

    it.each(cases)('%s, %s, %s: each is read, and its removal told', async (kind, pace, view) => {
        await openGaps(kind, 2, pace, { viewer: VIEWS[view] })
        await away(kind)
        await run(60)
        expect(listed()).toEqual(newest())
        expect(changes().sort()).toEqual(
            taken()
                .map(item => [item.id, REMOVED])
                .sort(),
        )
        expect(tabOf(kind)).not.toHaveProperty('more')
    })

    it.each(['comments', 'posts'])(
        '%s: the newest, whose batch fails once, isn’t lost to an older one’s',
        async kind => {
            await openGaps(kind, 2, 'checks 15 minutes apart')
            await away(kind)
            let failed = 0
            answering(read => (read === 'own:batch' && !failed++ ? res(503, '') : undefined))
            await run(30)
            expect(failed).toBeGreaterThan(1)
            expect(listed()).toEqual(newest())
        },
    )

    it.each(['comments', 'posts'])('%s: nor does the newest wait for an older one’s', async kind => {
        await openGaps(kind, 2, 'default settings')
        await away(kind)
        let failed = 0
        answering(read => (read === 'own:batch' && !failed++ ? res(503, '') : undefined))
        // It fails at the second check, and is read again 10 minutes on
        await run(12)
        const last = theirs[kind].slice(0, SIZE[kind]).map(item => item.id)
        expect(listed()).toEqual(expect.arrayContaining(last))
    })

    it.each(signedOut)('%s, %s: nor do the others wait for one whose batch keeps failing', async (kind, pace) => {
        await openGaps(kind, 3, pace)
        const { url } = tabOf(kind).more
        signInAs(OTHER)
        await run(3)
        signInAs(USER)
        answering((read, asked) => (read === 'own:batch' && asked === url ? res(404, '') : undefined))
        await run(60)
        expect(listed()).toEqual(expect.arrayContaining(newest().filter(id => !id.includes('_d2'))))
    })

    // Each batch is read in place of a first page, every other time. With five
    // new ones between two of those, the next first page may show none it knows.
    it.each([...signedOut.map(row => [...row, 0]), ['comments', 'default settings', 5]])(
        '%s, %s, %i new every 5 checks: costs no more reads with their login than starting afresh',
        async (kind, pace, more) => {
            const ownReads = async afresh => {
                await openGaps(kind, 2, pace)
                await away(kind)
                if (afresh) delete __getLocalStorage().own_pages.others
                let reads = 0
                answering(read => void (read.startsWith('own:') && reads++))
                for (let n = 3; n < 15; n++) {
                    theirs[kind].unshift(...burst(kind, n, Date.now()).slice(0, more))
                    await run(5)
                }
                return reads
            }
            const afresh = await ownReads(true)
            expect(listed()).not.toEqual(newest())
            tearDown()
            expect(await ownReads(false)).toBeLessThanOrEqual(afresh)
            if (!more) expect(listed()).toEqual(newest())
        },
    )

    // A page Reddit blocks is asked for once more in another way, where the
    // first page a batch stands in for may take one request
    it.each(signedOut)('%s, %s: nor does a batch that Reddit blocks cost more', async (kind, pace) => {
        const requests = async afresh => {
            await openGaps(kind, 2, pace)
            signInAs(OTHER)
            await run(3)
            signInAs(USER)
            if (afresh) delete __getLocalStorage().own_pages.others
            const made = { own: 0, batches: 0 }
            answering(read => {
                if (read.startsWith('own:')) made.own++
                if (read !== 'own:batch') return undefined
                made.batches++
                return blockPage()
            })
            await run(40)
            return made
        }
        const afresh = await requests(true)
        expect(afresh.batches).toBe(0)
        tearDown()
        const kept = await requests(false)
        expect(kept.batches).toBeGreaterThan(3)
        expect(kept.own).toBeLessThanOrEqual(afresh.own)
    })

    // Asked for once each time, so in one cache mode: by turns with the other
    it.each(signedOut.filter(([, pace]) => PACES[pace][0] <= 15))(
        '%s, %s: a batch that Reddit gives in the other cache mode alone is read too',
        async (kind, pace) => {
            await openGaps(kind, 2, pace)
            signInAs(OTHER)
            await run(3)
            signInAs(USER)
            let usual
            answering((read, _, init) => {
                if (read !== 'own:batch') return undefined
                usual ??= init.cache
                return init.cache === usual ? blockPage() : undefined
            })
            await run((9 * 60) / interval)
            expect(listed()).toEqual(newest())
        },
    )

    it('gaps on both tabs are read, one batch a check', async () => {
        await openGaps('comments', 2, 'default settings')
        theirs.posts.unshift(...burst('posts', 1, Date.now()))
        let refused = true
        answering(read => (read === 'own:batch' && refused ? res(503, '') : undefined))
        await run(10)
        refused = false
        expect(tabOf('posts')).toHaveProperty('more')
        await away('comments')
        await run(60)
        expect(listed()).toEqual(newest())
    })

    // At checks 10 minutes or more apart a batch takes its turn among what waits,
    // not the first page's, which shows the newest: after a change of accounts, and
    // back, a busy one's older comments took it for days
    it.each([
        ['an hour', 60, 12, 'answered'],
        ['an hour', 60, 12, 'refused'],
        ['4 hours', 240, 40, 'answered'],
        ['4 hours', 240, 40, 'refused'],
    ])(
        'checks %s apart, a comment every %i/%i minutes, batches %s: removals are told as soon as with no change',
        async (_, every, apart, batchesAre) => {
            const CHECKS = 70
            const removedAt = {}
            const older = (make, prefix, count, hours, from) => T0 =>
                Array.from({ length: count }, (_, i) => make(`${prefix}${900 - i}`, T0 - (from + i * hours) * HOUR))
            // One in seven is removed 5 minutes after it's posted
            const told = async isAway => {
                interval = every
                check = 0
                setUpTabs({
                    interval,
                    firstPage: SMALL,
                    posts: older(postOf, 't3_c', 4, 1, 60),
                    comments: T0 => [
                        ...Array.from({ length: Math.floor((CHECKS * every * 0.85) / apart) }, (_, i) => {
                            const posted = T0 + ((i + 1) * apart + 0.5) * MIN
                            const id = `t1_d${(20000 + i).toString(36)}`
                            if (i % 7) return commentOf(id, posted, { posted })
                            removedAt[id] = (posted - T0) / MIN + 5
                            const isLive = t => t < posted + 5 * MIN
                            return commentOf(id, posted, {
                                posted,
                                shown: isLive,
                                own: t => (isLive(t) ? 'live' : 'removed'),
                            })
                        }).toReversed(),
                        ...older(commentOf, 't1_c', 60, 3, 3)(T0),
                    ],
                })
                if (batchesAre === 'refused') answering(read => (read === 'own:batch' ? res(503, '') : undefined))
                const at = {}
                for (; check < CHECKS; check++) {
                    if (isAway && check === 2) signInAs(OTHER)
                    if (isAway && check === 4) signInAs(USER)
                    await checkAt(check * every)
                    for (const [id] of changes()) at[id] ??= check * every
                }
                tearDown()
                const waits = Object.entries(at).map(([id, m]) => m - removedAt[id])
                return { count: waits.length, mean: waits.reduce((sum, m) => sum + m, 0) / waits.length / every }
            }
            const [stayed, away] = [await told(false), await told(true)]
            expect(stayed.count).toBeGreaterThan(5)
            // Refused, what was posted while they were away is past reach
            expect(away.count).toBeGreaterThanOrEqual(stayed.count * (batchesAre === 'refused' ? 0.85 : 1))
            expect(away.mean).toBeLessThanOrEqual(stayed.mean * 1.2)
        },
        60000,
    )

    // The first page is read first, for what's new, then every other time
    it('new ones are found meanwhile', async () => {
        await openGaps('comments', 5, 'default settings')
        await away('comments', 5)
        await run(1)
        expect(listed()).toContain('t1_d518')
        theirs.comments.unshift(commentOf('t1_e001', Date.now(), { posted: Date.now() }))
        await run(12)
        expect(tabOf('comments')).toHaveProperty('more')
        expect(listed()).toContain('t1_e001')
    })

    // Or its own page would be read too
    it('one others no longer see is looked for on the first page, not passed over for a batch', async () => {
        await openGaps('comments', 2, 'default settings')
        await away('comments')
        await run(4)
        const [top] = theirs.comments
        Object.assign(top, { shown: false, own: 'removed' })
        const asked = []
        answering((read, url) => void (read === 'own:item' && asked.push(url)))
        await run(10)
        expect(changes()).toContainEqual([top.id, REMOVED])
        expect(asked.join()).not.toContain(`/${top.id.slice(3)}/`)
    })

    it('keeps the gaps of the last five accounts', async () => {
        await openGaps('comments', 1)
        const users = () => __getLocalStorage().own_pages.others.map(({ user }) => user)
        for (const user of ['user1', 'user2', 'user3', 'user4', 'user5']) {
            signInAs(user)
            await run(1)
        }
        expect(users()).toEqual(['user4', 'user3', 'user2', 'user1', USER])
        signInAs('user6')
        await run(1)
        expect(users()).toEqual(['user5', 'user4', 'user3', 'user2', 'user1'])
        signInAs('user3')
        await run(1)
        expect(users()).toEqual(['user6', 'user5', 'user4', 'user2', 'user1'])
    })
})

// Posts pinned to the profile, up to four, come first on its posts tab, whose
// first page has three cards: with three pinned it shows no other post, and
// says nothing of the ones after them. The max review of 0.0.6.4 found every
// newer post taken off the list then, and none found again.
describe('three or four posts pinned to the profile', () => {
    // Twelve known posts, the newest, the oldest and ones between them pinned,
    // or those told
    const pinSome = async (pins, every, viewer = false, pinned = [0, 5, 11, 8].slice(0, pins)) => {
        interval = every
        check = 0
        const known = T0 => Array.from({ length: 12 }, (_, i) => postOf(`t3_b${20 - i}`, T0 - (i + 1) * 5 * HOUR))
        setUpTabs({
            interval,
            viewer,
            firstPage: SMALL,
            comments: T0 => [commentOf('t1_c100', T0 - HOUR)],
            posts: T0 => known(T0).map((post, i) => ({ ...post, pinned: pinned.includes(i) })),
            local: T0 => ({
                own_list_u_alice: {
                    id: 't2_alice1',
                    items: known(T0).map(({ id, created }) => ({
                        name: id,
                        created_utc: created / 1000,
                        permalink: `/r/pics/comments/${id.slice(3)}/a_title/`,
                    })),
                },
            }),
        })
    }
    const post = async () => {
        const item = postOf('t3_c050', Date.now(), { posted: Date.now() })
        theirs.posts = [item, ...theirs.posts]
        return item
    }

    const views = { ...VIEWS, "with a second account's JSON": 'json' }
    const some = Object.keys(PACES).flatMap(pace => Object.keys(views).map(view => [pace, view]))
    it.each([3, 4].flatMap(pins => some.map(row => [pins, ...row])))(
        '%i pinned, %s, %s: the others stay on the list, a new one joins it, and its removal is told',
        async (pins, pace, view) => {
            await pinSome(pins, PACES[pace][0], views[view])
            await run(3)
            expect(listed().sort()).toEqual(newest().sort())
            const item = await post()
            await run(20)
            expect(listed().sort()).toEqual(newest().sort())
            Object.assign(item, { shown: false, own: 'removed' })
            // One its author deletes is no removal
            theirs.posts = theirs.posts.filter(({ id }) => id !== 't3_b19')
            await run(30)
            expect(changes()).toEqual([['t3_c050', REMOVED]])
        },
    )

    // At checks 5 minutes or more apart, both reads of each go out either way
    it.each([1, 2, 3, 4])(
        'checks %i minutes apart: costs no more reads with their login than none pinned',
        async every => {
            const ownReads = async pins => {
                await pinSome(pins, every)
                let reads = 0
                answering(read => void (read.startsWith('own:') && reads++))
                await run(120)
                return reads
            }
            const none = await ownReads(0)
            tearDown()
            expect(await ownReads(3)).toBeLessThanOrEqual(none)
        },
    )

    const manyAtOnce = count => {
        const at = Date.now()
        const many = Array.from({ length: count }, (_, i) => postOf(`t3_e${170 - i}`, at - i * 100, { posted: at }))
        theirs.posts.unshift(...many)
    }
    // Whether a batch is the one after them, which goes first each time their
    // page is read, and shows the newest of the others
    const isFirst = (read, url) => {
        const last = theirs.posts.findLast(item => item.pinned).id
        return read === 'own:batch' && new URL(url).searchParams.get('after') === Buffer.from(last).toString('base64')
    }

    // Unpinned, the last of them is back among its neighbors, and so is where the
    // first batch starts. The max review of 0.0.6.4 found the gap above it taken
    // for read.
    it.each([1, 5, 15, 60])(
        'checks %i minutes apart: one unpinned costs none of what the first batch left, nor any more reads with their login',
        async every => {
            const ownReads = async dropped => {
                await pinSome(3, every, false, [0, 2, 5])
                await run(8)
                manyAtOnce(60)
                let failing = true
                let reads = 0
                answering((read, url) => {
                    if (read.startsWith('own:')) reads++
                    return read === 'own:batch' && failing && !isFirst(read, url) ? res(503, '') : undefined
                })
                const waits = () => tabOf('posts').more?.below === 0 && !!tabOf('posts').resume
                for (let n = 0; n < 40 && !waits(); n++) await run(1)
                expect(waits()).toBe(true)
                theirs.posts.find(({ id }) => id === 't3_b15').pinned = false
                if (dropped) delete tabOf('posts').resume
                failing = false
                reads = 0
                await run(60)
                return reads
            }
            const dropped = await ownReads(true)
            expect(listed().sort()).not.toEqual(newest().sort())
            tearDown()
            expect(await ownReads(false)).toBeLessThanOrEqual(dropped)
            expect(listed().sort()).toEqual(newest().sort())
        },
    )

    // What the first batch leaves got no turn at checks 15 minutes apart or more,
    // while an older post and a comment whose own page can't be read took theirs.
    // The max review of 0.0.6.4 found it.
    const deepGap = async every => {
        await pinSome(3, every)
        const T0 = Date.now()
        const others = Array.from({ length: 9 }, (_, i) => commentOf(`t1_c${108 - i}`, T0 - (i + 1) * HOUR))
        const gone = { shown: () => Date.now() < T0 + 4 * every * MIN, own: 'removed' }
        theirs.comments.splice(0, 1, ...others, commentOf('t1_c99', T0 - DAY, gone))
        answering((read, url) => (read === 'own:item' && url.includes('/c99/') ? res(403, '') : undefined))
        await run(8)
        manyAtOnce(70)
    }
    it.each([15, 60, 240])('checks %i minutes apart: what the first batch leaves gets its turn', async every => {
        await deepGap(every)
        await run(10)
        expect(listed().sort()).toEqual(newest().sort())
    })

    // Nor does it take the first batch's
    it.each([15, 60, 240])(
        'checks %i minutes apart: a new one joins the list while the rest of a gap keeps failing',
        async every => {
            await deepGap(every)
            let others = 0
            answering((read, url) =>
                read === 'own:batch' && !isFirst(read, url) && ++others > 1 ? res(503, '') : undefined,
            )
            await run(20)
            expect(others).toBeGreaterThan(1)
            await post()
            await run(20)
            expect(listed()).toContain('t3_c050')
        },
    )

    // Off the list, one unpinned before its tab's first page shows it again
    // would be lost
    it.each([1, 3])('%i pinned: each stays on the list as batches go past its age', async pins => {
        await pinSome(pins, 1, false, [3, 0, 5].slice(0, pins))
        await run(8)
        manyAtOnce(60)
        const pinned = theirs.posts.filter(item => item.pinned).map(item => item.id)
        for (let n = 0; n < 24; n++) {
            await run(1)
            expect(listed()).toEqual(expect.arrayContaining(pinned))
        }
        expect(listed().sort()).toEqual(newest().sort())
    })

    // Their page, which says what's pinned, is read first once the person is back.
    // It may fail, and the batch left from before go ahead of it, which shows none
    // of them (the review of 0.0.6.9).
    it.each([15, 60])(
        'checks %i minutes apart: one pinned stays on the list after a change of accounts, though their page fails',
        async every => {
            await pinSome(1, every, false, [3])
            await run(8)
            manyAtOnce(60)
            let refused = 'own:batch'
            answering(read => (read === refused ? res(503, '') : undefined))
            do await run(1)
            while (!tabOf('posts').more)
            signInAs(OTHER)
            await run(3)
            signInAs(USER)
            refused = 'own:submitted'
            for (let n = 0; n < 16; n++) {
                await run(1)
                expect(listed()).toContain('t3_b17')
            }
            expect(listed()).toContain('t3_e111')
            refused = ''
            await run(20)
            expect(listed().sort()).toEqual(newest().sort())
        },
    )

    // Newer ones deleted, the batch after them reads past where the gap starts
    it('a gap it has read into goes on from there', async () => {
        await pinSome(3, 1)
        await run(8)
        manyAtOnce(60)
        let older = 0
        answering(read => (read === 'own:batch' && ++older === 2 ? res(503, '') : undefined))
        await run(14)
        theirs.posts.splice(0, 10)
        await run(10)
        expect(listed().sort()).toEqual(newest().sort())
    })

    it('one posted while signed in to another account joins the list as soon as they’re back', async () => {
        await pinSome(3, 1)
        await run(12)
        signInAs(OTHER)
        await run(3)
        await post()
        signInAs(USER)
        await run(2)
        expect(listed()).toContain('t3_c050')
    })

    it('a gap from before a change of accounts costs no more reads with their login than starting afresh', async () => {
        const ownReads = async afresh => {
            await pinSome(3, 1)
            await run(12)
            const at = Date.now()
            const many = Array.from({ length: 60 }, (_, i) => postOf(`t3_e${160 - i}`, at - i * 100, { posted: at }))
            theirs.posts.unshift(...many)
            do await run(1)
            while (!batches)
            signInAs(OTHER)
            await run(3)
            signInAs(USER)
            if (afresh) delete __getLocalStorage().own_pages.others
            let reads = 0
            answering(read => void (read.startsWith('own:') && reads++))
            await run(120)
            return reads
        }
        const afresh = await ownReads(true)
        expect(listed().sort()).not.toEqual(newest().sort())
        tearDown()
        expect(await ownReads(false)).toBeLessThanOrEqual(afresh)
        expect(listed().sort()).toEqual(newest().sort())
    })

    // Their tab is refreshed at every other time it's due, but not one time
    // later once the computer has slept, here before the next was passed over
    it.each([
        [1, 12],
        [4, 10],
    ])('checks %i minutes apart: their page is read in the first two after a night', async (every, before) => {
        await pinSome(3, every)
        await run(before)
        check += (8 * 60) / every
        const reads = [...(await checkAt(check++ * every)), ...(await checkAt(check++ * every))]
        expect(reads).toContain('own:submitted')
    })

    // A refresh passed over is no failed one: with the comments tab failing,
    // the posts on the list are looked up at every check all the same, and none
    // counts as a check whose reads all failed
    it.each([2, 4])('checks %i minutes apart, the comments tab failing: each check looks them up', async every => {
        await pinSome(3, every)
        await run(2)
        answering(read => (read === 'own:comments' ? res(503, '') : undefined))
        const idle = []
        const failed = []
        for (const end = check + 40; check < end; check++) {
            const reads = await checkAt(check * every)
            if (reads.every(read => read.startsWith('own:'))) idle.push(check)
            if (__getLocalStorage().own_pages.failed) failed.push(check)
        }
        expect({ idle, failed }).toEqual({ idle: [], failed: [] })
    })

    it('the batch after them, while it fails, is asked for no more often than any other', async () => {
        await pinSome(3, 1)
        const asked = []
        let refused = true
        answering(read => {
            if (read !== 'own:batch') return undefined
            asked.push(check)
            return refused ? res(503, '') : undefined
        })
        await run(150)
        // Every 10 minutes 5 times, then hourly
        expect(asked.map((at, i) => at - (asked[i - 1] ?? at))).toEqual([0, 10, 10, 10, 10, 60])
        refused = false
        await post()
        await run(90)
        expect(listed().sort()).toEqual(newest().sort())
    })
})
