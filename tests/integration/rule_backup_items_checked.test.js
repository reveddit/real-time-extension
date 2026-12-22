// While Reddit refuses the person's list as JSON, and the checks read it on
// their own pages (own-pages.ts), every item whose card one of those pages has
// shown is asked about at every check from then on, until its removal is told,
// its author deletes it, or it's past the newest 100. Items of a tab that a
// page shows ending above them wait for the second read that decides, in
// own_list_deleted.test.js. The seventh round's M1 and D found items a lookup
// said nothing of, or that failed as an older batch was read, never asked
// about again, with no warning: 50 of 100 comments after an install while
// Reddit refused. Whole checks from an empty install on tests/mocks/
// backup-tabs.js's fake Reddit: 100 comments, and 40 comments with 40 posts,
// signed out and with a second account, at every way the pages are paced, with
// and without the lookup refused in the check that reads the first older batch.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { checkAt, commentOf, kindOf, MIN, refuse, tearDown } from '../mocks/backup-checks.js'
import { postOf, quickReads, setUpTabs, theirs } from '../mocks/backup-tabs.js'
import { REMOVED } from '../../src/src/common'

// The items each check asks about, by the lookup it makes
const asked = vi.hoisted(() => ({ ids: [] }))
vi.mock('../../src/src/requests', async importOriginal => {
    const real = await importOriginal()
    return {
        ...real,
        lookupItemsByID: (ids, ...rest) => {
            asked.ids = ids
            return real.lookupItemsByID(ids, ...rest)
        },
    }
})

const HOUR = 60 * MIN
// An item's id, the higher the newer, as Reddit's
const id = (kind, n) => `${kind}_c${String(900 - n).padStart(3, '0')}`

// What happens after everything has been read, by the check's number: a new
// comment is posted, an older one deleted, and one of each kind removed, each
// past its tab's first page, and within the three a second account reads (the
// ones past those are a choice of their own, viewer-lookup.ts)
const POSTED = 14
const DELETED = 17
const TAKEN = 20
const LAST = 60
const NEW = 't1_d001'
const KINDS = {
    '100 comments': { comments: 100, posts: 0, deleted: id('t1', 70), taken: [id('t1', 60)] },
    '40 comments and 40 posts': {
        comments: 40,
        posts: 40,
        deleted: id('t1', 30),
        taken: [id('t1', 35), id('t3', 35)],
    },
}

const PACES = [
    ['default settings', { interval: 1 }],
    ['every check chosen', { interval: 1, everyCheck: true }],
    ['checks 15 minutes apart', { interval: 15 }],
]
const CONTEXTS = PACES.flatMap(([name, context]) => [
    [`${name}, signed out`, { ...context, viewer: false }],
    [`${name}, with a second account`, { ...context, viewer: true }],
])

// The items of theirs whose cards the last check's own pages showed
const cardsRead = async () => {
    const { calls, results } = globalThis.fetch.mock
    const ids = new Set()
    for (const [i, [url, init]] of calls.entries()) {
        if (!/^own:(comments|submitted|batch)$/.test(kindOf(String(url), init))) continue
        const html = await (await results[i].value).text()
        for (const [found] of html.matchAll(/\bt[13]_\w+/g)) ids.add(found)
    }
    return [...theirs.comments, ...theirs.posts].map(item => item.id).filter(name => ids.has(name))
}
const newest = () =>
    [...theirs.comments, ...theirs.posts]
        .filter(item => Date.now() >= item.posted)
        .sort((a, b) => b.created - a.created)
        .slice(0, 100)
        .map(item => item.id)
const changes = () => (__getSyncStorage().changes_u_alice || []).map(change => [change.i, change.g])

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    quickReads()
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    tearDown()
})

describe.each(CONTEXTS)('%s', (_, context) => {
    it.each(
        Object.entries(KINDS).flatMap(([name, items]) => [
            [name, 'every lookup answered', { ...items, failing: false }],
            [name, 'the lookup refused as the first older batch is read', { ...items, failing: true }],
        ]),
    )(
        '%s, %s: each item is asked about at every check from the one that read its card',
        async (__, ___, { comments, posts, deleted, taken, failing }) => {
            const at = check => check * context.interval * MIN
            const list = (kind, count, make) => T0 =>
                Array.from({ length: count }, (_item, i) => {
                    const name = id(kind, i + 1)
                    const until = t => t < T0 + at(TAKEN)
                    // All within two days, comments and posts in turn
                    return make(name, T0 - (i + 1) * 0.4 * HOUR - (kind === 't3' ? 0.2 * HOUR : 0), {
                        ...(taken.includes(name) && { shown: until, own: t => (until(t) ? 'live' : 'removed') }),
                    })
                })
            await setUpTabs({
                ...context,
                comments: T0 => [
                    commentOf(NEW, T0 + at(POSTED), { posted: T0 + at(POSTED) }),
                    ...list('t1', comments, commentOf)(T0),
                ],
                posts: list('t3', posts, postOf),
            })
            // Others' views refused from the first older batch to that check's end
            let refused = failing ? 'waiting' : 'over'
            refuse(kind => {
                if (refused === 'waiting' && kind === 'own:batch') refused = 'now'
                return refused === 'now' && /^(public|viewer):/.test(kind)
            })
            const shown = new Set()
            const off = new Set()
            const held = {}
            for (let check = 0; check <= LAST; check++) {
                if (check === DELETED) {
                    theirs.comments.splice(
                        theirs.comments.findIndex(item => item.id === deleted),
                        1,
                    )
                }
                const told = changes().map(([name]) => name)
                asked.ids = []
                const made = await checkAt(check * context.interval)
                if (refused === 'now') refused = 'over'
                for (const name of await cardsRead()) shown.add(name)
                const on = newest()
                for (const name of shown) if (!on.includes(name)) off.add(name)
                const due = [...shown].filter(name => !off.has(name) && !told.includes(name))
                expect(due.length, `items read by check ${check}`).toBeGreaterThan(0)
                // One found missing waits for its own page to say it's still
                // theirs: a check or two, as at most two pages are read in one
                const out = due.filter(name => !asked.ids.includes(name))
                for (const name of out) held[name] = (held[name] || 0) + 1
                expect(
                    out.filter(name => check <= TAKEN || !taken.includes(name) || held[name] > 2),
                    `left out of check ${check}`,
                ).toEqual([])
                expect(made.filter(kind => kind.startsWith('own:')).length).toBeLessThanOrEqual(2)
                if (check === POSTED - 1) expect(shown.size, 'all of theirs').toBe(comments + posts)
            }
            expect(refused).toBe('over')
            expect(shown).toContain(NEW)
            // What it's for: a removal anywhere on the list is told, and only that
            expect(changes().sort()).toEqual(taken.map(name => [name, REMOVED]).sort())
            expect(__getLocalStorage().error_status).toBeUndefined()
        },
        120000,
    )

    // The JSON answered while others' views were refused, so none of its items
    // got a record, and most lie past the pages' first ones
    it.each(Object.entries(KINDS))(
        '%s the JSON last gave, none checked yet: each is asked about at every check on the pages after the first',
        async (__, { comments, posts, taken }) => {
            const list = (kind, count, make) => T0 =>
                Array.from({ length: count }, (_item, i) => make(id(kind, i + 1), T0 - (i + 1) * 0.4 * HOUR))
            await setUpTabs({
                ...context,
                json: true,
                comments: list('t1', comments, commentOf),
                posts: list('t3', posts, postOf),
            })
            const listed = [...theirs.comments, ...theirs.posts].map(item => item.id)
            refuse(kind => /^(public|viewer):/.test(kind))
            let check = 0
            for (; check < 3; check++) await checkAt(check * context.interval)
            expect(__getLocalStorage().items_u_alice).toBeUndefined()
            theirs.json = false
            for (let made = []; !made.includes('own:comments'); check++) {
                expect(check).toBeLessThan(LAST)
                made = await checkAt(check * context.interval)
            }
            refuse(() => false)
            for (const from = check; check < from + LAST; check++) {
                const removed = check >= from + 5
                for (const item of [...theirs.comments, ...theirs.posts]) {
                    if (removed && taken.includes(item.id)) Object.assign(item, { shown: false, own: 'removed' })
                }
                const told = changes().map(([name]) => name)
                asked.ids = []
                await checkAt(check * context.interval)
                expect(
                    listed.filter(
                        name => !asked.ids.includes(name) && !told.includes(name) && !(removed && taken.includes(name)),
                    ),
                    `left out of check ${check}, on the pages since ${from - 1}`,
                ).toEqual([])
            }
            expect(changes().sort()).toEqual(taken.map(name => [name, REMOVED]).sort())
        },
        120000,
    )
})
