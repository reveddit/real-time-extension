// Once Reddit answers again after an outage, the popup says what fails now, not
// that Reddit or the connection may be down. In the user's log of 2026-12-25 a
// Mac offline for five checks came back while Reddit refused the logged-out
// reads, and the popup blamed the connection for five more, without the
// www.reddit.com tab its own warning for that offers. So the first check that
// reads the person's list and can't look its items up says so at once, where
// that otherwise takes five in a row.
//
// Not when Reddit asks for a login: that warning sends the person to connect a
// second account, and the next check's new cookies may get past it
// (public-cookies.ts notePublicViewLoginWall), so it keeps its five.
//
// Add every new warning that a whole lookup failed.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { answering, checkAt, commentOf, DAY, NO_TREE, setUp, tearDown, USER } from '../mocks/backup-checks.js'
import { blockPage, json, page } from '../mocks/responses.js'
import { CAPABILITY_REST_KEY } from '../../src/src/news'
import { OWN_LIST_REFUSALS_KEY } from '../../src/src/own-pages'

const isPublic = kind => kind.startsWith('public:')
const isViewer = kind => kind.startsWith('viewer:') && kind !== 'viewer:me'
const loginPage = () => ({ ...page('<html></html>'), redirected: true, url: 'https://www.reddit.com/login/?dest=x' })

// What Reddit answers once it's back, and what the first two checks then say
const ROWS = {
    'refuses the logged-out view': {
        answer: kind => isPublic(kind) && blockPage(),
        says: ['public_view_unavailable', 'public_view_unavailable'],
    },
    'sends the logged-out view pages it cannot read': {
        answer: kind => isPublic(kind) && page(NO_TREE),
        says: ['public_view_unreadable', 'public_view_unreadable'],
    },
    'asks the logged-out view for a login': {
        answer: kind => isPublic(kind) && loginPage(),
        says: ['checks_failing', 'checks_failing'],
    },
    // Which then rests, so the logged-out view checks in its place
    'refuses the second account': {
        viewer: true,
        answer: kind => isViewer(kind) && blockPage(),
        says: ['viewer_unavailable', undefined],
    },
    'refuses the second account and the logged-out view': {
        viewer: true,
        answer: kind => (isViewer(kind) || isPublic(kind)) && blockPage(),
        says: ['viewer_unavailable', 'viewer_unavailable'],
    },
}
// Where the person's list comes from
const LISTS = ['its JSON', 'their profile pages']

let net
beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }))
afterEach(() => {
    tearDown()
    vi.useRealTimers()
    vi.unstubAllGlobals()
})

const status = () => __getLocalStorage().error_status
const start = ({ viewer = false, answer, list }) => {
    let T0
    const comments = t => [commentOf('t1_aaa1', (T0 = t) - DAY)]
    setUp({ viewer, comments })
    if (list === 'its JSON') {
        delete __getLocalStorage()[CAPABILITY_REST_KEY].own_json
        delete __getLocalStorage()[OWN_LIST_REFUSALS_KEY]
    }
    const listing = () =>
        comments(T0).map(({ id, created }) => ({
            kind: 't1',
            data: {
                name: id,
                author: USER,
                created_utc: created / 1000,
                permalink: `/r/pics/comments/abc123/t/${id.slice(3)}/`,
            },
        }))
    net = 'up'
    answering(kind => {
        if (net === 'offline') throw new TypeError('Failed to fetch')
        if (list === 'its JSON' && kind === 'login') return json(200, { data: { name: USER } })
        if (list === 'its JSON' && kind === 'json') return json(200, { data: { children: listing() } })
        return (net === 'refusing' && answer(kind)) || undefined
    })
}

describe.each(LISTS)('back from an outage, the list read from %s', list => {
    it.each(Object.entries(ROWS))('where Reddit %s', async (_, row) => {
        start({ ...row, list })
        await checkAt(0)
        expect(status()).toBeUndefined()
        // As after a sleep, past the ten minutes a list read from the pages serves
        net = 'offline'
        for (let m = 11; m <= 15; m++) await checkAt(m)
        expect(status()).toBe('checks_failing')
        // Five minutes on, when a tab of the pages that failed five times is
        // asked again (own-pages.ts tabDue)
        net = 'refusing'
        const says = []
        for (let m = 20; m <= 21; m++) {
            await checkAt(m)
            says.push(status())
        }
        expect(says).toEqual(row.says)
        // Past the hour a login page is remembered, with a check for each of
        // the person's own tabs, which are read in turn
        net = 'up'
        await checkAt(80)
        await checkAt(81)
        expect(status()).toBeUndefined()
    })
})

// Its advice, such as a www.reddit.com tab, is no help while nothing answers
it.each(['refuses the logged-out view', 'sends the logged-out view pages it cannot read'])(
    'says Reddit or the connection may be down once that comes back, where Reddit %s',
    async name => {
        const row = ROWS[name]
        start({ ...row, list: 'its JSON' })
        await checkAt(0)
        net = 'refusing'
        for (let m = 1; m <= 6; m++) await checkAt(m)
        expect(status()).toBe(row.says[0])
        // A check that failed once or twice is no outage yet
        net = 'offline'
        const says = []
        for (let m = 20; m <= 24; m++) {
            await checkAt(m)
            says.push(status())
        }
        expect(says).toEqual([...Array(4).fill(row.says[0]), 'checks_failing'])
        net = 'refusing'
        await checkAt(30)
        expect(status()).toBe(row.says[0])
    },
)

// Each check that reads the person's list ends the count of those that read
// nothing, though Reddit refuses the logged-out view, for hours at times
it.each(LISTS)('goes on saying what fails through a check missed since, the list read from %s', async list => {
    start({ ...ROWS['refuses the logged-out view'], list })
    await checkAt(0)
    net = 'offline'
    for (let m = 11; m <= 15; m++) await checkAt(m)
    expect(status()).toBe('checks_failing')
    net = 'refusing'
    for (let m = 20; m <= 60; m += 10) await checkAt(m)
    expect(status()).toBe('public_view_unavailable')
    net = 'offline'
    await checkAt(75)
    expect(status()).toBe('public_view_unavailable')
    // Five in a row are an outage again
    net = 'refusing'
    await checkAt(80)
    net = 'offline'
    const says = []
    for (let m = 95; m <= 99; m++) {
        await checkAt(m)
        says.push(status())
    }
    expect(says).toEqual([...Array(4).fill('public_view_unavailable'), 'checks_failing'])
})

it('says nothing at the first refusal with no outage before it, as one is often gone by the next check', async () => {
    start({ ...ROWS['refuses the logged-out view'], list: 'its JSON' })
    await checkAt(0)
    net = 'refusing'
    await checkAt(1)
    expect(status()).toBeUndefined()
})
