// No answer Reddit could give everyone takes a copy kept of a person watched,
// or ends their watch. It answered 404 for everyone when it closed its feeds
// (2026-11-13), and may close its JSON listings the same way. A listing that's
// gone, refused or empty is also how it shows someone suspended, or someone it
// removed everything of. None of these says the person deleted anything, so
// nothing of theirs is deleted here for one, and nothing is asked to find out
// which it was (the user, 12-08): a round asks for their own listings as ever,
// and, once the watch is paused, for what paused it again, 6 hours later and
// then once a day, or 6 hours after an answer that says nothing of them. Once
// Reddit lists them as before, every watch goes on by itself (the user, 12-16:
// "for anything i add to the extension, i wouldnt want it to break
// unnecsearily").
//
// Each row is one such answer, given to every listing once everyone watched has
// been read, on the real background (archive-watch.ts pause), to each account
// that reads them, and then taken back. Add every new answer a watch read can
// get to ROWS. What shows a block takes all but the known removals:
// archive_watch_blocks.test.js.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage, __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { blockPage, json, res } from '../mocks/responses.js'
import { cookie, fill } from '../mocks/cookies.js'
import { ARCHIVE_SETTINGS_KEY } from '../../src/src/storage'
import { _resetArchiveBackground } from '../../src/src/archive-background'
import { clearArchive, closeArchiveStore, keepComments, keepPosts, showCopies } from '../../src/src/archive-store'
import { _checkPace, _resetArchiveCheck } from '../../src/src/archive-check'
import { _resetArchiveWatch, watchRound } from '../../src/src/archive-watch'
import { VIEWER_IDENTITY_KEY, VIEWER_KEY, _viewerFetchState } from '../../src/src/viewer'
import { _resetLoggedInFetchState } from '../../src/src/logged-in-fetch'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const START = Date.UTC(2026, 11, 16, 12)
const TOKEN = 'ab'.repeat(16)
const PEOPLE = ['ann', 'ben', 'cat']

const listing = (kind, items) =>
    json(200, {
        kind: 'Listing',
        data: { after: null, before: null, dist: items.length, children: items.map(data => ({ kind, data })) },
    })

// A live comment of someone's
const live = name => ({
    name: `t1_${name}live`,
    author: name,
    body: 'Words',
    body_html: '<div class="md"><p>Words</p>\n</div>',
    parent_id: 't3_post',
    link_id: 't3_post',
    link_title: 'A title',
    subreddit: 'pics',
    created_utc: (START - HOUR) / 1000,
    score: 5,
    banned_by: null,
})

// An answer, by the kind of listing asked for and whose, and, where it pauses
// the watch, how many of a read's two tabs it's met on first: one refusal is
// enough, while a listing of nothing takes both. With none, the watch goes on
// or waits: lists marks one that lists something, with which a pause ends, and
// unanswered none, or what the login's read can't tell from none
// (logged-in-fetch.ts fetchJsonLoggedIn), which leaves anyone due.
const ROWS = [
    {
        name: 'gone (404), as its feeds answered',
        answer: () => json(404, { message: 'Not Found', error: 404 }),
        pausesAt: 1,
    },
    { name: 'gone (410)', answer: () => res(410, 'gone'), pausesAt: 1 },
    { name: 'a 403 in JSON', answer: () => json(403, { message: 'Forbidden', error: 403 }), pausesAt: 1 },
    { name: 'listings of nothing', answer: kind => listing(kind, []), pausesAt: 2 },
    {
        name: 'listings that name no one',
        answer: (kind, name) => listing(kind, kind === 't1' ? [{ ...live(name), author: '[deleted]' }] : []),
        lists: true,
    },
    { name: 'a listing of another shape', answer: () => json(200, { kind: 'Listing', data: {} }) },
    { name: 'a 401 in JSON', answer: () => json(401, { message: 'Unauthorized', error: 401 }) },
    { name: 'the edge’s block page', answer: blockPage },
    {
        name: 'a web page in place of JSON',
        answer: () => ({
            ...res(200, '<!doctype html><p>Log in', 'text/html; charset=utf-8'),
            json: async () => {
                throw new SyntaxError('Unexpected token')
            },
        }),
        unanswered: true,
    },
    { name: 'a 429', answer: () => res(429, 'too many') },
    { name: 'a 500', answer: () => res(500, 'oops') },
    {
        name: 'no answer',
        answer: () => {
            throw new TypeError('Failed to fetch')
        },
        unanswered: true,
    },
]

// Who meets the answer first, with how long after everyone was read it comes
// (people are due every 6 hours, and the login's block read, which the second
// account's reads start with, every 23), and what a read of someone asks for,
// by the tabs it meets the answer on before it pauses; and what a try of them
// asks for, which starts as a watch does, with the block read
const asLogin = tabs => tabs.map(tab => `login ${tab}`)
const asSecond = tabs => tabs.map(tab => `second ${tab}`)
const afterBlockRead = tabs => ['login comments', ...(tabs.length > 1 ? asSecond(tabs) : [])]
const READERS = [
    { reader: 'the person’s own login', second: false, after: 7 * HOUR, reads: asLogin, tries: asLogin },
    { reader: 'the second account', second: true, after: 7 * HOUR, reads: asSecond, tries: afterBlockRead },
    {
        reader: 'the login’s daily block read',
        second: true,
        after: 25 * HOUR,
        reads: afterBlockRead,
        tries: afterBlockRead,
    },
]
const TABS = ['comments', 'submitted']

// Reddit's listings, answering as they do now or with a row's answer, and
// every request made, by account: a listing by its tab and person, or me.json,
// which names the account it's asked as, or any other by its address
let closed
let asked
const answer = async url => {
    url = String(url)
    const as = url.includes(`rv_viewer=${TOKEN}`) ? 'second' : 'login'
    const [, name, tab] = /\/user\/([^/]+)\/(comments|submitted)\.json\?/.exec(url) || []
    const me = /\/api\/me\.json/.test(url)
    asked.push(me ? `${as} me.json` : name ? `${as} ${tab} of ${name}` : url)
    if (me) return json(200, { data: { name: 'second' } })
    if (!name) return res(404, 'nothing here')
    const kind = tab === 'comments' ? 't1' : 't3'
    return closed?.(kind, name, as) ?? listing(kind, kind === 't1' ? [live(name)] : [])
}

const watched = () => __getLocalStorage().archive_watched
// The ids of every copy kept
const stored = async () => {
    const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('personal-archive')
        request.onupgradeneeded = () => request.transaction.abort()
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
    })
    try {
        const all = name =>
            new Promise(resolve => {
                const request = db.transaction(name).objectStore(name).getAllKeys()
                request.onsuccess = () => resolve(request.result)
            })
        return [...(await all('comments')), ...(await all('posts'))].sort()
    } finally {
        db.close()
    }
}
// Copies read on Reddit before the watch, older than a read judges: a comment,
// a post, and a comment found removed
const keepRead = async () => {
    const read = { subreddit: 'pics', created: START - 5 * DAY, seen: START - 4 * DAY }
    const comment = { ...read, post: 't3_post', parent: 't3_post', html: '<p>Words</p>' }
    await keepComments(
        PEOPLE.flatMap(author => ['read', 'gone'].map(what => ({ ...comment, id: `t1_${author}${what}`, author }))),
    )
    await keepPosts(
        PEOPLE.map(author => ({ ...read, id: `t3_${author}read`, author, title: 'A title' })),
        'thread',
    )
    const gone = PEOPLE.map(author => `t1_${author}gone`)
    await showCopies('t3_post', gone, START - 3 * DAY, 'thread')
}
// A second account, found signed in
const connect = async () => {
    const login = { ...cookie('reddit_session', 'second'), expirationDate: START / 1000 + 30 * 86400 }
    await browserMock.storage.local.set({
        [VIEWER_KEY]: { name: 'second', token: TOKEN, cookies: [login], connectedAt: 1 },
        [VIEWER_IDENTITY_KEY]: { token: TOKEN, result: 'ok', t: START },
    })
}
// Rounds every 15 minutes for as long as given, from a time on
const rounds = async (from, long) => {
    for (let t = from; t < from + long; t += 15 * MINUTE) {
        vi.setSystemTime(t)
        await watchRound()
    }
}

beforeAll(async () => {
    await loadBackground()
})

let told
beforeEach(async () => {
    vi.useFakeTimers({ now: START, toFake: ['Date'] })
    __resetStorage(
        {},
        {
            [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: 0, profiles: false },
            last_logged_in_user: 'Me_Myself',
            archive_watched: PEOPLE.map(name => ({ name, since: START - MINUTE })),
        },
    )
    chrome.extension.inIncognitoContext = false
    _resetArchiveBackground()
    _resetArchiveCheck()
    _resetArchiveWatch()
    _resetLoggedInFetchState()
    for (const memory of Object.values(_viewerFetchState)) for (const key of Object.keys(memory)) delete memory[key]
    _checkPace.gapMs = 0
    closed = undefined
    asked = []
    globalThis.fetch = vi.fn(answer)
    fill([cookie('reddit_session', 'mine')])
    told = []
    vi.spyOn(browserMock.tabs, 'query').mockResolvedValue([{ id: 7, url: 'https://www.reddit.com/user/ann/' }])
    vi.spyOn(browserMock.tabs, 'sendMessage').mockImplementation(async (id, message) => {
        told.push(message.action)
    })
    await clearArchive()
})
afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    _checkPace.gapMs = 3000
    fill([])
    closeArchiveStore()
})

describe.each(ROWS)('every listing answering $name', ({ answer: given, pausesAt }) => {
    it.each(READERS)('takes no copy, asks nothing more and ends no watch, $reader meeting it', async ({ second, after, reads, tries }) => {
        await keepRead()
        if (second) await connect()
        await rounds(START, 3 * HOUR)
        // Everyone read, a comment of each kept only while watching
        const kept = PEOPLE.flatMap(name => [
            `t1_${name}gone`,
            `t1_${name}live`,
            `t1_${name}read`,
            `t3_${name}read`,
        ]).sort()
        expect(await stored()).toEqual(kept)
        expect(watched().map(person => !!person.readAt)).toEqual([true, true, true])

        closed = given
        asked = []
        told.length = 0
        await rounds(START + after, 12 * HOUR)
        expect(await stored()).toEqual(kept)
        expect(told).not.toContain('archive-forgotten')
        expect(told).not.toContain('archive-dropped')
        // Who the second account is, asked as it, before its first read and
        // again half an hour on, as for any read of its
        const listings = asked.filter(request => request !== 'second me.json')
        if (pausesAt) {
            // Each paused as they were read, and tried again once since
            expect(watched()).toEqual(
                PEOPLE.map(name => ({
                    name,
                    since: START - MINUTE,
                    paused: expect.any(Number),
                    copiesStay: true,
                    tryAt: expect.any(Number),
                })),
            )
            for (const { paused, tryAt } of watched()) expect(tryAt - paused).toBeGreaterThanOrEqual(6 * HOUR + DAY)
            const everyone = read =>
                PEOPLE.flatMap(name => read(TABS.slice(0, pausesAt)).map(request => `${request} of ${name}`))
            expect(listings).toEqual([...everyone(reads), ...everyone(tries)])
            expect(asked.length - listings.length).toBe(second ? 4 : 0)
        } else {
            expect(watched().some(person => person.paused)).toBe(false)
            expect(listings[0]).toBe(`${reads(TABS)[0]} of ann`)
            for (const request of listings) {
                expect(request).toMatch(/^(login|second) (comments|submitted) of (ann|ben|cat)$/)
            }
            // No more than they ask while Reddit lists everyone: each person's
            // two reads in those 12 hours
            expect(listings.length).toBeLessThanOrEqual(PEOPLE.length * 2 * reads(TABS).length)
        }

        // Reddit lists them again, with no one starting anything
        closed = undefined
        const back = START + after + 12 * HOUR
        await rounds(back, DAY)
        for (const person of watched()) {
            expect(person).not.toHaveProperty('paused')
            expect(person.readAt).toBeGreaterThanOrEqual(back)
        }
        expect(await stored()).toEqual(kept)
        expect(told).not.toContain('archive-forgotten')
        expect(told).not.toContain('archive-dropped')
    })
})

// Given to one of them alone, paused already, while Reddit lists the others,
// whose reads bring the rounds back to every 15 minutes: the tries come a day
// apart, or as far apart as reads where the answer says nothing of them
describe.each(ROWS.filter(({ lists, unanswered }) => !lists && !unanswered))(
    'someone paused whose listings alone answer $name',
    ({ answer: given, pausesAt }) => {
        it.each([
            ['the person’s own login', false],
            ['the login’s block read', true],
            ['the second account, after that block read,', true, 'second'],
        ])('is tried no more often than that, %s meeting it, no copy of theirs going', async (_, second, only) => {
            await keepRead()
            if (second) await connect()
            const kept = await stored()
            const [ann, ...others] = PEOPLE
            await browserMock.storage.local.set({
                archive_watched: [
                    { name: ann, since: START - DAY, paused: START - 6 * HOUR, copiesStay: true },
                    ...others.map((name, i) => ({ name, since: START - DAY, readAt: START - (2 * i + 1) * HOUR })),
                ],
            })
            const tries = new Set()
            closed = (kind, name, as) => {
                if (name !== ann) return undefined
                tries.add(Date.now())
                return only && as !== only ? undefined : given(kind, name)
            }
            await rounds(START, 3 * DAY)
            const every = pausesAt ? DAY : 6 * HOUR
            const times = [...tries]
            expect(times[0]).toBe(START)
            expect(times.length).toBeGreaterThanOrEqual(3)
            for (const [i, time] of times.slice(1).entries()) {
                expect(time - times[i]).toBeGreaterThanOrEqual(every)
                expect(time - times[i]).toBeLessThan(every + 2 * HOUR)
            }
            expect(watched()[0]).toMatchObject({ name: ann, paused: START - 6 * HOUR, copiesStay: true })
            for (const person of watched().slice(1)) expect(person.readAt).toBeGreaterThan(START + 2 * DAY)
            expect(await stored()).toEqual(expect.arrayContaining(kept))
        })
    },
)
