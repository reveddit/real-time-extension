// However a check is started, and whatever fails in its first steps, two
// checks' requests never run at the same time, nothing stays marked running
// once every check has ended, and the next trigger after that runs. Marked
// running is isCycleInFlight, which the website bridge waits on and answers
// busy for, and the overlap guard, which skips a trigger while a check runs.
// Two checks at once doubled the request rate right before reddit's first 429s
// (issue #14). A new way to start a check goes in `triggers`, a new step a check
// takes before its requests in `phases` and `failures`, and anything else that
// sends requests on its own, with a guard of its own, at the end: the login
// recovery, and the personal archive's clicked check.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'
import 'fake-indexeddb/auto'

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __resetStorage, __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { cookie, fill } from '../mocks/cookies.js'
import { json, res } from '../mocks/responses.js'
import { getDiagEntries } from '../mocks/diag-entries.js'
import { clearDiagLog } from '../../src/src/diaglog'
import { _resetLoggedInFetchState } from '../../src/src/logged-in-fetch'
import { isCycleInFlight } from '../../src/src/monitoring'
import { isViewerConnecting, recoverViewerConnect, VIEWER_CONNECT_KEY } from '../../src/src/viewer'
import { createDevActionHandler } from '../../src/src/background-dev'
import { ALARM_NAME } from '../../src/src/common'
import { ARCHIVE_SETTINGS_KEY } from '../../src/src/storage'
import { keepComments, clearArchive, closeArchiveStore, showCopies } from '../../src/src/archive-store'
import { _resetArchiveBackground } from '../../src/src/archive-background'
import { _resetArchiveCheck, _checkPace } from '../../src/src/archive-check'
import { _wwwRouteTiming } from '../../src/src/www-fetcher'
import { watchRound } from '../../src/src/archive-watch'
import { WATCH_CHECKS_KEY } from '../../src/src/archive-messages'
import { commentPage } from '../reddit-markup.js'
import { OWN_LIST_REFUSALS_KEY } from '../../src/src/own-pages'

const { checks, nextCheck } = vi.hoisted(() => ({ checks: [], nextCheck: { arm: null } }))

// Every check the background starts, kept with how its call ended. arm runs as
// the next one starts, so what it sets up meets that check's own steps, not the
// trigger's.
vi.mock('../../src/src/monitoring', async importOriginal => {
    const monitoring = await importOriginal()
    return {
        ...monitoring,
        checkForChanges: (...args) => {
            const arm = nextCheck.arm
            nextCheck.arm = null
            arm?.()
            const check = { settled: false, error: null }
            checks.push(check)
            const run = monitoring.checkForChanges(...args)
            // Most triggers don't wait for their check, so a rejection would go unhandled
            run.then(
                () => (check.settled = true),
                error => Object.assign(check, { settled: true, error }),
            )
            return run
        },
    }
})
// The sign-in's steps a check waits on, which a test can make reject once
vi.mock('../../src/src/viewer', async importOriginal => {
    const viewer = await importOriginal()
    return {
        ...viewer,
        isViewerConnecting: vi.fn(viewer.isViewerConnecting),
        recoverViewerConnect: vi.fn(viewer.recoverViewerConnect),
    }
})

const USER = 'alice'
const LISTING_URL = 'https://www.reddit.com/user/me.json'

// Listeners loadBackground's stand-in events drop: the alarm's, and the cookie
// changes' and tab loads' that start the login recovery
const kept = { alarm: [], cookieChange: [], tabUpdate: [] }
const keepingEvent = list => ({ addListener: fn => list.push(fn), removeListener() {}, hasListener: () => false })
const keepListeners = (target, name, list) =>
    Object.defineProperty(target, name, { configurable: true, get: () => keepingEvent(list), set() {} })

let background
let devAction
beforeAll(async () => {
    keepListeners(chrome.alarms, 'onAlarm', kept.alarm)
    keepListeners(chrome.tabs, 'onUpdated', kept.tabUpdate)
    // loadBackground puts a new cookies API in place
    let cookiesApi
    Object.defineProperty(chrome, 'cookies', {
        configurable: true,
        get: () => cookiesApi,
        set: api => (cookiesApi = { ...api, onChanged: keepingEvent(kept.cookieChange) }),
    })
    background = await loadBackground()
    devAction = createDevActionHandler(async () => ({}))
})

// Each check reads the user's own listing, and that request waits for the test
// to answer it. So a check is in its requests while its listing request waits,
// and two waiting at once are two checks' requests at once. Connect and an
// install ask who's logged in before their check, which isn't a check's
// request.
let listings
let listingsSent
let mostAtOnce
const answerListings = () => listings.splice(0).forEach(answer => answer())
const stubFetch = () => {
    listings = []
    listingsSent = 0
    mostAtOnce = 0
    vi.stubGlobal('fetch', async url => {
        url = String(url)
        if (url.startsWith(LISTING_URL)) {
            listingsSent++
            return new Promise(resolve => {
                listings.push(() => resolve(res(500, '')))
                mostAtOnce = Math.max(mostAtOnce, listings.length)
            })
        }
        if (url.includes('/api/me.json')) return res(200, JSON.stringify({ data: { name: USER } }))
        // The news feed the alarm also fetches
        if (url.startsWith('https://www.reveddit.com/')) return json(200, {})
        // The user's listing and anything else: an outage, so the check ends soon
        return res(500, '')
    })
}

// Reads of local storage a test holds up or fails: each rule takes the nth read
// of its key, counted from when the rule is made, once
const realLocalGet = browserMock.storage.local.get
let readRules
const keyNames = keys =>
    keys && typeof keys === 'object' && !Array.isArray(keys) ? Object.keys(keys) : [].concat(keys ?? [])
const readRule = (key, nth, take) => {
    const rule = { key, nth, seen: 0, met: false, take }
    readRules.push(rule)
    return rule
}
// Held until released, then answered with what's stored by then
const holdRead = (key, nth = 1) => {
    let release
    const released = new Promise(resolve => (release = resolve))
    const rule = readRule(key, nth, read => released.then(read))
    return { reached: () => rule.met, release }
}
const failRead = key => {
    const rule = readRule(key, 1, () => Promise.reject(new Error('storage read failed')))
    return { met: () => rule.met }
}
// The check's read of the synced data, failing the way the browser fails a read:
// the callback gets nothing, with lastError set. It's the check's first read
// once its requests begin.
const failSyncedRead = () => {
    const realSyncGet = chrome.storage.sync.get
    let met = false
    vi.spyOn(chrome.storage.sync, 'get').mockImplementation((keys, callback) => {
        if (!met && keys === undefined && isCycleInFlight()) {
            met = true
            chrome.runtime.lastError = { message: 'IO error' }
            try {
                callback?.()
            } finally {
                chrome.runtime.lastError = null
            }
            return Promise.resolve()
        }
        return realSyncGet(keys, callback)
    })
    return { met: () => met }
}
// A mock's next answer, rejected
const rejectOnce = mock => {
    mock.mockRejectedValueOnce(new Error('storage read failed'))
    return { met: () => mock.mock.settledResults.some(result => result.type === 'rejected') }
}
const logged = (text, times = 1) => ({ met: async () => (await count(text)) === times })

const startSignIn = () => (__getLocalStorage()[VIEWER_CONNECT_KEY] = { started: Date.now(), main: [] })
const endSignIn = () => delete __getLocalStorage()[VIEWER_CONNECT_KEY]
const startBackoff = () => (__getLocalStorage().rate_limit_until = Date.now() + 60 * 1000)
const endBackoff = () => delete __getLocalStorage().rate_limit_until

const fireAlarm = async () => kept.alarm.forEach(listener => listener({ name: ALARM_NAME }))

// Every way a check starts. fire resolves once the trigger has asked for its
// check, or chosen not to. declines says when it doesn't ask.
const CHECK_NOW = "the options page's check now"
const triggers = [
    { name: 'the alarm', jitters: true, fire: fireAlarm },
    {
        name: CHECK_NOW,
        // At most once a minute
        declines: first => first.name === CHECK_NOW,
        fire: () => background.send({ action: 'run-check-now' }),
    },
    {
        name: "Connect, or the welcome page's poll",
        // It answers that a second account is signing in
        declinesDuringSignIn: true,
        declines: (first, phase) => !!phase.signIn,
        fire: () => background.send({ action: 'try-reconnect', quiet: true }),
    },
    {
        name: 'an install',
        fire: async () => {
            const before = checks.length
            background.install({ reason: 'install' })
            // 3 s after the user is subscribed
            await until('checked after the install', () => checks.length > before)
        },
    },
    // It answers once the check's call returns, which a held check's doesn't
    { name: 'the dev action', fire: async () => devAction({ action: 'dev-run-check' }, () => {}) },
]

// Long enough for every promise chain the fakes answer at once
const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve))
}
// A tenth of a second on each time, for a jitter or a timer to run out
const until = async (what, done) => {
    for (let i = 0; i < 100; i++) {
        if (await done()) return
        await settle()
        await vi.advanceTimersByTimeAsync(100)
    }
    throw new Error(`never ${what}`)
}
const count = async text => (await getDiagEntries()).filter(entry => entry.m.includes(text)).length
const STARTED = 'checkForChanges: cycle start'
const DONE = 'checkForChanges: cycle done'
const SKIPPED = 'previous cycle still running'

// Every check ends: its requests are answered, and a jitter or a wait runs out
const endEveryCheck = async () => {
    for (let i = 0; i < 4; i++) {
        answerListings()
        await vi.advanceTimersByTimeAsync(10 * 1000)
        await settle()
    }
    expect(listings).toHaveLength(0)
    expect(checks.every(check => check.settled)).toBe(true)
}

// The rule, once every check has ended
const expectTheRule = async () => {
    expect.soft(mostAtOnce, "two checks' requests at once").toBeLessThanOrEqual(1)
    expect.soft(isCycleInFlight(), 'a check still marked in flight').toBe(false)
    const started = await count(STARTED)
    const skipped = await count(SKIPPED)
    const sent = listingsSent
    await fireAlarm()
    await endEveryCheck()
    expect.soft(await count(SKIPPED), 'the next trigger skipped').toBe(skipped)
    expect.soft(await count(STARTED), "the next trigger's check started").toBe(started + 1)
    expect.soft(listingsSent, "the next trigger's check sent").toBe(sent + 1)
}

// The checks' times outlive a test, so each test starts an hour on, past
// whatever a test before it left. A millisecond on with every reading, so no
// two steps share one.
let clock = Date.now()
// How far back a test has put it
let putBack
beforeEach(async () => {
    await clearDiagLog()
    clock += 60 * 60 * 1000
    putBack = 0
    vi.spyOn(Date, 'now').mockImplementation(() => ++clock - putBack)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    // The alarm's jitter: a tenth of a second
    vi.spyOn(Math, 'random').mockReturnValue(0.01)
    __resetStorage({
        options: { removal_status: { track: true }, lock_status: { track: true } },
        user_subscriptions: {},
        other_subscriptions: {},
    })
    fill([cookie('reddit_session', 'S1')])
    _resetLoggedInFetchState()
    stubFetch()
    checks.length = 0
    nextCheck.arm = null
    isViewerConnecting.mockReset()
    recoverViewerConnect.mockReset()
    readRules = []
    vi.spyOn(browserMock.storage.local, 'get').mockImplementation((keys, ...rest) => {
        for (const rule of readRules) {
            if (!rule.met && keyNames(keys).includes(rule.key) && ++rule.seen === rule.nth) {
                rule.met = true
                return rule.take(() => realLocalGet(keys, ...rest))
            }
        }
        return realLocalGet(keys, ...rest)
    })
})

afterEach(async () => {
    // Whatever a failed test left waiting ends here, not in the next test
    readRules = []
    answerListings()
    await vi.advanceTimersByTimeAsync(60 * 1000)
    await settle()
})

// Where the first check is when a second trigger comes. arm stops it there as
// it starts; reached says it has got there.
const phases = [
    {
        name: 'its sign-in check',
        arm: () => holdRead(VIEWER_CONNECT_KEY),
    },
    {
        name: 'its sign-in recovery',
        signIn: true,
        // The check's second read of the sign-in, in recoverViewerConnect.
        // Meanwhile the sign-in ends.
        arm: () => holdRead(VIEWER_CONNECT_KEY, 2),
        inside: () => expect(recoverViewerConnect).toHaveBeenCalledTimes(1),
        beforeRelease: endSignIn,
    },
    {
        name: 'its backoff read',
        arm: () => holdRead('rate_limit_until'),
    },
    {
        // Whether the person's own list comes as JSON or from their profile
        // pages, or a page decides (own-pages.ts ownListRoute), which a check
        // asks once it's marked running
        name: 'its choice of where the own list comes from',
        arm: () => holdRead(OWN_LIST_REFUSALS_KEY),
    },
    {
        name: 'its jitter',
        onlyFor: trigger => trigger.jitters,
        // 9 s, past an install's 3 s
        random: 0.9,
        reached: async () => (await count(STARTED)) === 1 && listingsSent === 0,
    },
    {
        name: 'its requests',
        reached: () => listings.length === 1,
    },
    {
        name: 'after it ends',
        reached: async () => {
            answerListings()
            return (await count(DONE)) === 1
        },
    },
]

describe('a second trigger while a check runs', () => {
    describe.each(triggers)('a check started by $name', first => {
        describe.each(
            phases.filter(
                phase => (!phase.onlyFor || phase.onlyFor(first)) && !(phase.signIn && first.declinesDuringSignIn),
            ),
        )('with a second trigger during $name', phase => {
            it.each(triggers)('from $name', async second => {
                if (phase.random) Math.random.mockReturnValue(phase.random)
                if (phase.signIn) startSignIn()
                let hold
                nextCheck.arm = () => (hold = phase.arm?.())
                await first.fire()
                await until(`reached ${phase.name}`, () => (phase.arm ? hold?.reached() : phase.reached()))
                phase.inside?.()

                const before = checks.length
                await second.fire()
                await settle()
                expect(checks.length - before, 'the second trigger asked for a check').toBe(
                    second.declines?.(first, phase) ? 0 : 1,
                )
                if (hold) {
                    phase.beforeRelease?.()
                    hold.release()
                }
                // Every check going ahead asks for its listing before any is answered
                await vi.advanceTimersByTimeAsync(10 * 1000)
                await settle()
                await endEveryCheck()
                expect(listingsSent, 'the first check sent').toBeGreaterThanOrEqual(1)
                await expectTheRule()
            })
        })
    })
})

// A check's steps before its requests, failing or skipping the check. met says
// the failure or skip came in the check.
const failures = [
    {
        name: 'its sign-in check rejects',
        arm: () => rejectOnce(isViewerConnecting),
    },
    {
        name: 'its sign-in recovery rejects',
        before: startSignIn,
        after: endSignIn,
        signIn: true,
        arm: () => rejectOnce(recoverViewerConnect),
    },
    {
        name: 'its backoff read rejects',
        arm: () => failRead('rate_limit_until'),
    },
    {
        // Taken as no sign-in
        name: "its sign-in check's storage read rejects",
        arm: () => failRead(VIEWER_CONNECT_KEY),
    },
    {
        name: 'it skips for a sign-in',
        before: startSignIn,
        after: endSignIn,
        signIn: true,
        arm: () => logged('skipping, a second account is signing in'),
    },
    {
        // Check now runs anyway, and says so
        name: 'it skips for a rate-limit backoff',
        before: startBackoff,
        after: endBackoff,
        arm: () => logged('rate-limit backoff'),
    },
    {
        name: 'its read of the synced data fails',
        arm: () => failSyncedRead(),
    },
    {
        // Taken as the JSON, as before
        name: 'its choice of where the own list comes from fails to read storage',
        arm: () => failRead(OWN_LIST_REFUSALS_KEY),
    },
]

describe("a check's first steps that fail", () => {
    describe.each(triggers)('a check started by $name', trigger => {
        it.each(failures.filter(failure => !(failure.signIn && trigger.declinesDuringSignIn)))(
            'where $name',
            async failure => {
                failure.before?.()
                let failed
                nextCheck.arm = () => (failed = failure.arm())
                await trigger.fire()
                await until('started a check', () => checks.length === 1)
                await endEveryCheck()
                expect(await failed.met(), 'the failure came in the check').toBe(true)
                failure.after?.()
                await expectTheRule()
            },
        )
    })
})

// A clock put right, backwards, leaves the check's start ahead of now. In Firefox,
// whose background never stops, every trigger was then skipped until the clock had
// passed that start by 3 minutes.
describe('a clock put back', () => {
    describe.each([
        ['5 seconds', 5000],
        ['5 hours', 5 * 60 * 60 * 1000],
    ])('by %s while a check runs', (_, back) => {
        it.each(triggers)('holds up nothing after one started by $name', async trigger => {
            await trigger.fire()
            await until('reached its requests', () => listings.length === 1)
            putBack = back
            await endEveryCheck()
            await expectTheRule()
        })
    })

    it("lets the options page's check now start another at once", async () => {
        const checkNow = () => background.send({ action: 'run-check-now' })
        expect(await checkNow()).toEqual({ started: true })
        expect(await checkNow()).toEqual({ throttled: true })
        await endEveryCheck()
        putBack = 5 * 60 * 60 * 1000
        expect(await checkNow()).toEqual({ started: true })
        await endEveryCheck()
        await expectTheRule()
    })
})

// background.ts recoverIfDegraded: while the warning says nobody's logged in, a
// reddit cookie that changes or a reddit tab that loads asks reddit who is, one
// at a time (recoveringMe) and at most twice a minute
describe("the login recovery, which asks reddit who's logged in on its own", () => {
    let asks
    let mostAsksAtOnce
    beforeEach(() => {
        __getLocalStorage().error_status = 'needs_user'
        asks = []
        mostAsksAtOnce = 0
        vi.stubGlobal('fetch', async url => {
            if (!String(url).includes('/api/me.json')) return res(500, '')
            return new Promise(resolve => {
                asks.push(() => resolve(res(200, JSON.stringify({ data: { name: USER } }))))
                mostAsksAtOnce = Math.max(mostAsksAtOnce, asks.length)
            })
        })
    })
    afterEach(async () => {
        asks.splice(0).forEach(answer => answer())
        await settle()
    })
    const changeCookies = (...names) =>
        names.forEach(name =>
            kept.cookieChange.forEach(listener =>
                listener({ cookie: { name, domain: '.reddit.com' }, removed: false, cause: 'explicit' }),
            ),
        )
    const loadTabs = (...ids) =>
        ids.forEach(id =>
            kept.tabUpdate.forEach(listener =>
                listener(id, { status: 'complete' }, { id, url: 'https://www.reddit.com/r/test/' }),
            ),
        )

    const recoveryTriggers = [
        {
            name: 'a login, which sets several reddit cookies at once',
            fire: () => changeCookies('reddit_session', 'token_v2', 'loid', 'session_tracker'),
            fireOne: () => changeCookies('reddit_session'),
        },
        {
            name: 'reddit tabs that load at once, as when the browser restores them',
            fire: () => loadTabs(11, 12, 13),
            fireOne: () => loadTabs(11),
        },
    ]

    it.each(recoveryTriggers)('asks one at a time after $name', async trigger => {
        trigger.fire()
        await until('asked', () => asks.length > 0)
        expect(mostAsksAtOnce).toBe(1)
    })

    it.each(recoveryTriggers)(
        'asks again after $name, once the last ask has ended and half a minute has passed',
        async trigger => {
            trigger.fireOne()
            await until('asked', () => asks.length === 1)
            asks.splice(0).forEach(answer => answer())
            await settle()
            // Still nobody, say the login was refused since
            __getLocalStorage().error_status = 'needs_user'
            clock += 31 * 1000
            trigger.fireOne()
            await until('asked again', () => asks.length === 1)
        },
    )
})

// The personal archive's clicked check (archive-check.ts) reads comments' own
// pages on its own: one check at a time, and nothing while a monitoring check
// runs, as the bridge waits for one. Two clicks at once read one page at a
// time, and a click that fails leaves nothing marked running.
describe("the personal archive's clicked check, which reads pages on its own", () => {
    const THREAD_PAGE = 'https://www.reddit.com/r/pics/comments/abc123/a_title/'
    const fromTab = id => ({ tab: { id, url: THREAD_PAGE }, frameId: 0, url: THREAD_PAGE })
    const read = id => ({
        id,
        post: 't3_abc123',
        parent: 't3_abc123',
        subreddit: 'pics',
        author: 'someone',
        created: 1,
        html: '<p>Words</p>',
        seen: Date.now(),
    })
    const check = (tab, ids) => background.send({ action: 'archive-check', post: 't3_abc123', ids }, fromTab(tab))
    // An answer, with the fake clock moved on meanwhile for the fetcher's deadlines
    const answered = async promise => {
        let answer
        promise.then(value => (answer = { value }))
        await until('answered', () => answer)
        return answer.value
    }
    const removedPage = url =>
        res(
            200,
            commentPage(`t1_${String(url).match(/\/comment\/([a-z0-9]+)\//)[1]}`, { kind: 'removed' }),
            'text/html',
        )
    beforeEach(async () => {
        await browserMock.storage.local.set({ [ARCHIVE_SETTINGS_KEY]: { on: true, days: 30, resetAt: 0 } })
        _resetArchiveBackground()
        _resetArchiveCheck()
        _checkPace.gapMs = 0
        _wwwRouteTiming.switchDelayMs = 0
        await clearArchive()
        await keepComments([read('t1_a'), read('t1_b')])
    })
    afterEach(() => {
        _checkPace.gapMs = 3000
        closeArchiveStore()
    })

    it('reads one page at a time, though clicks from two tabs come in at once', async () => {
        const pages = []
        let mostPages = 0
        vi.stubGlobal('fetch', async url => {
            if (!String(url).includes('/comment/')) return res(500, '')
            return new Promise(resolve => {
                pages.push(() => resolve(removedPage(url)))
                mostPages = Math.max(mostPages, pages.length)
            })
        })
        const first = check(1, ['t1_a'])
        await until('a page asked for', () => pages.length === 1)
        expect(await answered(check(2, ['t1_b']))).toEqual({ ok: false, error: 'busy' })
        pages.splice(0).forEach(answer => answer())
        expect(await answered(first)).toMatchObject({ ok: true, verdicts: { t1_a: 'removed' } })
        expect(mostPages).toBe(1)
    })

    it('reads nothing while a monitoring check runs, and says so', async () => {
        stubFetch()
        const listingFetch = globalThis.fetch
        let pagesAsked = 0
        vi.stubGlobal('fetch', async url => {
            if (String(url).includes('/comment/')) pagesAsked++
            return listingFetch(url)
        })
        await fireAlarm()
        await until('a check is out', () => listings.length > 0)
        expect(await check(1, ['t1_a'])).toMatchObject({ ok: true, verdicts: {}, later: ['t1_a'], stopped: 'busy' })
        expect(pagesAsked).toBe(0)
        await endEveryCheck()
        await expectTheRule()
    })

    // A community's comment page checks the same pages on its own (archive-listing.ts)
    it("reads one page at a time when a community comment page's own check and a thread's click come at once", async () => {
        const LISTING = 'https://old.reddit.com/r/pics/comments/'
        await keepComments([{ ...read('t1_c'), parent: '' }])
        const pages = []
        let mostPages = 0
        vi.stubGlobal('fetch', async url => {
            if (!String(url).includes('/comment/')) return res(500, '')
            return new Promise(resolve => {
                pages.push(() => resolve(removedPage(url)))
                mostPages = Math.max(mostPages, pages.length)
            })
        })
        const listing = background.send(
            { action: 'archive-listing-check', community: 'pics', ids: ['t1_c'] },
            { tab: { id: 3, url: LISTING }, frameId: 0, url: LISTING },
        )
        await until('a page asked for', () => pages.length === 1)
        expect(await answered(check(2, ['t1_b']))).toEqual({ ok: false, error: 'busy' })
        pages.splice(0).forEach(answer => answer())
        expect(await answered(listing)).toMatchObject({ ok: true, verdicts: { t1_c: 'removed' } })
        expect(mostPages).toBe(1)
    })

    // Watching's rounds (archive-watch.ts) read pages and listings on their
    // own: first the checks a person's read started, then someone due
    it("leaves watching's round reading nothing while a monitoring check runs, and reading once it's over", async () => {
        stubFetch()
        const listingFetch = globalThis.fetch
        let watchReads = 0
        vi.stubGlobal('fetch', async url => {
            if (/\/comment\/|\/user\/(someone|other)\//.test(String(url))) watchReads++
            return listingFetch(url)
        })
        const since = Date.now() - 60 * 60 * 1000
        await browserMock.storage.local.set({
            archive_watched: [
                { name: 'someone', since, readAt: Date.now() - 60 * 1000 },
                { name: 'other', since },
            ],
            [WATCH_CHECKS_KEY]: { someone: { since, resetAt: 0, at: Date.now() - 60 * 1000, ids: ['t1_a'] } },
        })
        await fireAlarm()
        await until('a check is out', () => listings.length > 0)
        await watchRound()
        expect(watchReads).toBe(0)
        await endEveryCheck()
        await watchRound()
        expect(watchReads).toBeGreaterThan(0)
        await expectTheRule()
    })

    // And, with no one due, the week's reads of known removals
    it("leaves watching's weekly read reading nothing while a monitoring check runs, and reading once it's over", async () => {
        stubFetch()
        const listingFetch = globalThis.fetch
        let watchReads = 0
        vi.stubGlobal('fetch', async url => {
            if (/\/comment\/|\/user\/someone\//.test(String(url))) watchReads++
            return listingFetch(url)
        })
        const day = 24 * 60 * 60 * 1000
        // Read a minute ago, so no one is due, and their comment found removed
        // 8 days ago due its weekly read
        await browserMock.storage.local.set({
            archive_watched: [{ name: 'someone', since: Date.now() - day, readAt: Date.now() - 60 * 1000 }],
        })
        await showCopies('t3_abc123', ['t1_a'], Date.now() - 8 * day, 'thread')
        await fireAlarm()
        await until('a check is out', () => listings.length > 0)
        await watchRound()
        expect(watchReads).toBe(0)
        await endEveryCheck()
        await watchRound()
        expect(watchReads).toBe(1)
        await expectTheRule()
    })

    it('leaves nothing marked running after a click whose read failed: the next click reads', async () => {
        vi.stubGlobal('fetch', async () => {
            throw new TypeError('Failed to fetch')
        })
        expect(await answered(check(1, ['t1_a']))).toMatchObject({ ok: true, stopped: 'failed' })
        let pagesAsked = 0
        vi.stubGlobal('fetch', async url => {
            if (!String(url).includes('/comment/')) return res(500, '')
            pagesAsked++
            return removedPage(url)
        })
        expect(await answered(check(2, ['t1_a']))).toMatchObject({ ok: true, verdicts: { t1_a: 'removed' } })
        expect(pagesAsked).toBe(1)
    })
})
