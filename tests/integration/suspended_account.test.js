// An account Reddit suspended. The popup and reveddit.com say so, where up to
// 0.0.6.7 they took it for a likely shadowban (the owner, 2026-12-27). It takes two
// things: others get no profile, a 404 or the page Reddit puts in its place (Wayback,
// 2025-07-03 with a 404, 2025-12-03 with a 200), and Reddit says so to the login
// check (is_suspended). Neither is enough alone: Reddit says the same of an account
// whose owner is only asked to verify it, which others still see (the canary's runs
// of 2026-11-13 and 2026-12-05, the review of 2026-12-27).

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __resetStorage, __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import {
    getHiddenAccount,
    isSuspended,
    notePublicProfileAvailable,
    noteSuspension,
    PUBLIC_PROFILE_UNAVAILABLE_KEY,
} from '../../src/src/lookup-status'
import { parseProfileHtml } from '../../src/src/parse_html/new'
import { lookupItemsByID_fromPublicProfile } from '../../src/src/requests'
import { USER, emptyStatePage, FRONT_PAGE, GONE, meta } from '../mocks/public-profile.js'
import { answering, checkAt, commentOf, DAY as A_DAY, setUp, tearDown, USER as ALICE } from '../mocks/backup-checks.js'
import { blockPage, json, res } from '../mocks/responses.js'
import { CAPABILITY_REST_KEY } from '../../src/src/news'
import { OWN_LIST_REFUSALS_KEY } from '../../src/src/own-pages'

const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE
const START = Date.UTC(2026, 11, 27, 9)

// Reddit's page in place of something it won't show, trimmed
const forbidden = title =>
    '<html><body><div id="shreddit-forbidden" class="box-border flex"><div id="shreddit-forbidden-not_found">' +
    `<h1 id="shreddit-forbidden-title" class=" text-[2em] font-semibold">\n          ${title}\n        </h1>` +
    '<p class="mt-md"></p></div></div></body></html>'
const BANNED = forbidden('This account has been banned')

let notified, asked
beforeEach(() => {
    __resetStorage({}, {})
    vi.useFakeTimers({ toFake: ['Date'], now: START })
    notified = []
    asked = []
    vi.spyOn(chrome.notifications, 'create').mockImplementation((id, options, done) => {
        notified.push(options.message)
        done?.(id)
    })
})
afterEach(() => vi.useRealTimers())

// What others get of the profile, in every way it's asked for. The profile known to
// exist (lookup-status.ts PROFILE_CONTROL_USER) loads.
const others = answer => {
    globalThis.fetch = vi.fn(async url => {
        asked.push(new URL(String(url)).pathname)
        return String(url).includes('/user/reddit/') ? res(200, emptyStatePage('comments')) : answer()
    })
}
const check = () => lookupItemsByID_fromPublicProfile([GONE], USER, { [GONE]: meta(GONE) })
const paused = () => expect(check()).rejects.toThrow('profile_publicly_empty')
const later = minutes => vi.setSystemTime(Date.now() + minutes * MINUTE)
const SUSPENDED = { hiddenSince: START, suspended: true }
const NOTICE = 'Only you can see your Reddit account. It may be shadowbanned.'

describe('the page in place of its profile', () => {
    it.each(['suspended', 'banned'])('is known by its title, with "%s"', word => {
        const page = parseProfileHtml(forbidden(`This account has been ${word}`), 't1_', USER)
        expect(page).toMatchObject({ gone: true, hasItems: false })
    })

    it.each([
        ['another page Reddit won’t show', forbidden('This community is private')],
        ['the same words in a profile', `${emptyStatePage('comments')}<p>This account has been banned</p>`],
        ['a profile', emptyStatePage('comments')],
    ])('is not %s', (_, html) => {
        expect(parseProfileHtml(html, 't1_', USER).gone).toBe(false)
    })
})

describe('a check of it', () => {
    // What others get where the account is gone
    const GONE_AS = [
        ['a 404', () => res(404, 'Not Found')],
        ['Reddit’s page in its place', () => res(200, BANNED)],
    ]

    it.each(GONE_AS)(
        'says Reddit suspended it once the login check heard it, for %s, and tells nothing by notification',
        async (_, answer) => {
            others(answer)
            await noteSuspension(USER, true)
            await paused()
            // One request for each tab, and for the profile known to exist, which is
            // asked for again only 6 hours on
            const theirs = asked.filter(path => path.includes(USER)).sort()
            expect(theirs).toEqual([`/user/${USER}/comments/`, `/user/${USER}/submitted/`])
            expect(asked).toContain('/user/reddit/comments/')
            expect(await getHiddenAccount(USER)).toEqual(SUSPENDED)
            expect(__getLocalStorage().error_status).toBe('profile_publicly_empty')
            for (const minutes of [15, 60, 3 * 24 * 60]) {
                later(minutes)
                await noteSuspension(USER, true)
                await paused()
            }
            expect(await getHiddenAccount(USER)).toEqual(SUSPENDED)
            expect(notified).toEqual([])
        },
    )

    // Whether Reddit's page ever says "banned" of a shadowbanned account isn't known
    it.each(GONE_AS)(
        'takes %s for a likely shadowban where the login check heard of no suspension',
        async (_, answer) => {
            others(answer)
            await noteSuspension(USER)
            await paused()
            expect(asked).toContain('/user/reddit/comments/')
            later(20)
            await paused()
            expect(await getHiddenAccount(USER)).toEqual({ hiddenSince: START })
            expect(notified).toEqual([NOTICE])
        },
    )

    // A check as it ends may still get no profile
    it('counts a likely shadowban from the end of a suspension, not from its start', async () => {
        others(() => res(404, 'Not Found'))
        await noteSuspension(USER, true)
        await paused()
        later(3 * 24 * 60)
        await noteSuspension(USER)
        await paused()
        expect(notified).toEqual([])
        expect(await getHiddenAccount(USER)).toEqual({ hiddenSince: START + 3 * DAY })
        later(10)
        await paused()
        expect(notified).toEqual([NOTICE])
    })

    // As Reddit did with every feed: then it says nothing of this account
    it('says nothing of it while Reddit gives a 404 for every profile', async () => {
        globalThis.fetch = vi.fn(async () => res(404, 'Not Found'))
        await noteSuspension(USER, true)
        await expect(check()).rejects.toThrow('www profile lookup invalid')
        expect(await getHiddenAccount(USER)).toBeUndefined()
        expect(__getLocalStorage().error_status).not.toBe('profile_publicly_empty')
    })

    it('keeps the day a likely shadowban was noticed over a suspension after it was told', async () => {
        others(() => res(404, 'Not Found'))
        await paused()
        later(15)
        await paused()
        expect(notified).toEqual([NOTICE])
        await noteSuspension(USER, true)
        later(9 * 24 * 60)
        await noteSuspension(USER, true)
        await paused()
        expect(await getHiddenAccount(USER)).toEqual(SUSPENDED)
        await noteSuspension(USER)
        await paused()
        expect(await getHiddenAccount(USER)).toEqual({ hiddenSince: START })
        expect(notified).toEqual([NOTICE])
    })

    it('ends it once others see the profile', async () => {
        others(() => res(200, BANNED))
        await noteSuspension(USER, true)
        await paused()
        await notePublicProfileAvailable(USER)
        expect(await getHiddenAccount(USER)).toBeUndefined()
    })

    // The end Reddit gives of one isn't gone by. Nor does it end for want of a login
    // check, as while the person's list comes from their profile pages.
    it('goes on saying so until a login check hears it’s over, and only then of a shadowban', async () => {
        others(() => res(404, 'Not Found'))
        await noteSuspension(USER, true)
        await paused()
        for (let day = 1; day <= 3; day++) {
            later(24 * 60)
            await paused()
            expect(await getHiddenAccount(USER)).toEqual(SUSPENDED)
        }
        await noteSuspension(USER)
        await paused()
        expect(await getHiddenAccount(USER)).toEqual({ hiddenSince: START + 3 * DAY })
        expect(notified).toEqual([])
    })

    // Others may well see the account then, so its checks go on as anyone's
    it.each([
        ['a refusal', () => blockPage()],
        ['a page that can’t be read', () => res(200, FRONT_PAGE)],
        ['a server error', () => res(500, '')],
        ['a 429', () => res(429, 'Too Many Requests')],
    ])('takes %s for no more than it is, whatever Reddit says of the account', async (_, answer) => {
        others(answer)
        await noteSuspension(USER, true)
        await expect(check()).rejects.toThrow('www profile lookup invalid')
        expect(__getLocalStorage()).not.toHaveProperty(PUBLIC_PROFILE_UNAVAILABLE_KEY)
        expect(__getLocalStorage().www_detect_consecutive_failures).toBe(1)
        expect(__getLocalStorage().error_status).not.toBe('profile_publicly_empty')
    })
})

// The login check's answer is read at the start of the check that needs it
it('a whole check goes from Reddit’s answer to the login check to the popup’s words, and back', async () => {
    let suspended = true
    let created
    const comments = t => [commentOf('t1_aaa1', (created = t - A_DAY))]
    setUp({ viewer: false, comments })
    delete __getLocalStorage()[CAPABILITY_REST_KEY].own_json
    delete __getLocalStorage()[OWN_LIST_REFUSALS_KEY]
    const item = () => ({
        kind: 't1',
        data: {
            name: 't1_aaa1',
            author: ALICE,
            created_utc: created / 1000,
            permalink: '/r/pics/comments/abc123/t/aaa1/',
        },
    })
    answering(kind => {
        if (kind === 'login') {
            const data = { name: ALICE, is_suspended: suspended, suspension_expiration_utc: null }
            return json(200, { kind: 't2', data })
        }
        if (kind === 'json') return json(200, { data: { children: [item()] } })
        if (kind === 'public:control') return res(200, emptyStatePage('comments'))
        return suspended && kind.startsWith('public:') ? res(404, 'Not Found') : undefined
    })
    await checkAt(0)
    expect(__getLocalStorage().error_status).toBe('profile_publicly_empty')
    expect(await getHiddenAccount(ALICE)).toMatchObject({ suspended: true })
    suspended = false
    await checkAt(1)
    expect(__getLocalStorage().error_status).toBeUndefined()
    expect(await getHiddenAccount(ALICE)).toBeUndefined()
    expect(__getLocalStorage()).not.toHaveProperty('account_suspension')
    tearDown()
})

// Reddit asks an account's owner to verify it, and says is_suspended with no end
// meanwhile. Signed out, its profile loads as ever; another account gets a 403 for
// its listings (the canary's run of 2026-12-05, 19:20 UTC).
describe('an account whose owner is only asked to verify it', () => {
    let T0, profile
    // pages: what a second account gets of its profile's pages
    const start = (viewer, pages = () => undefined) => {
        const isGone = () => Date.now() - T0 >= 5 * MINUTE
        setUp({
            viewer: viewer && 'json',
            comments: t => {
                T0 = t
                return [
                    commentOf('t1_aaa2', t - 60 * MINUTE),
                    commentOf('t1_aaa1', t - DAY, {
                        shown: () => !isGone(),
                        own: () => (isGone() ? 'removed' : 'live'),
                    }),
                ]
            },
        })
        delete __getLocalStorage()[CAPABILITY_REST_KEY].own_json
        delete __getLocalStorage()[OWN_LIST_REFUSALS_KEY]
        profile = () => undefined
        const item = (name, created) => ({
            kind: 't1',
            data: {
                name,
                author: ALICE,
                created_utc: created / 1000,
                body: `words of ${name}`,
                permalink: `/r/pics/comments/abc123/t/${name.slice(3)}/`,
                link_id: 't3_abc123',
                subreddit: 'pics',
            },
        })
        answering((kind, url) => {
            if (kind === 'login') {
                const data = { name: ALICE, is_suspended: true, suspension_expiration_utc: null }
                return json(200, { kind: 't2', data })
            }
            if (kind === 'json') {
                return json(200, { data: { children: [item('t1_aaa2', T0 - 60 * MINUTE), item('t1_aaa1', T0 - DAY)] } })
            }
            if (kind === 'viewer:json') {
                return url.includes('/user/reddit/')
                    ? json(200, { data: { children: [] } })
                    : json(403, { message: 'Forbidden', error: 403 })
            }
            if (/^viewer:(comments|submitted)$/.test(kind)) return pages()
            if (kind === 'public:control') return res(200, emptyStatePage('comments'))
            return /^public:(comments|submitted)$/.test(kind) ? profile() : undefined
        })
    }
    const told = () => (__getLocalStorage().notification_log || []).map(({ message }) => message)
    afterEach(tearDown)

    it.each([
        ['', false],
        [' with a second account connected', true],
        // Whether Reddit gives it that isn't known
        [' with one that gets a 404 for it', true, () => res(404, 'Not Found')],
    ])('is checked%s as any other, and its removals told', async (_, viewer, pages) => {
        start(viewer, pages)
        const made = []
        for (let i = 0; i < 25; i++) made.push(...(await checkAt(i)))
        expect(told()).toEqual(['Your comment in r/pics was removed.'])
        expect(await getHiddenAccount(ALICE)).toBeUndefined()
        // No refused read at every check, as the second account
        expect(made.filter(kind => kind === 'viewer:json').length).toBeLessThan(10)
    })

    // Then it's one Reddit suspended, whatever the second account gets of it
    it.each([
        ['a 404', () => res(404, 'Not Found')],
        ['Reddit’s page in its place', () => res(200, BANNED)],
        ['a refusal', () => res(403, 'Forbidden')],
    ])('is suspended once others get no profile, and goes on being so, where a second account gets %s', async (_, pages) => {
        start(true, pages)
        profile = () => res(404, 'Not Found')
        for (let i = 0; i < 12; i++) {
            const made = await checkAt(i)
            if (i > 1) {
                expect(__getLocalStorage().error_status).toBe('profile_publicly_empty')
                expect(await getHiddenAccount(ALICE)).toMatchObject({ suspended: true })
                expect(made.filter(kind => kind.startsWith('viewer:'))).toEqual([])
            }
        }
        expect(told()).toEqual([])
        // And checked again as soon as others see it
        profile = () => undefined
        await checkAt(12)
        expect(__getLocalStorage().error_status).toBeUndefined()
        expect(await getHiddenAccount(ALICE)).toBeUndefined()
    })

    it('isn’t said to be hidden after a read that failed', async () => {
        start(false)
        await checkAt(0)
        profile = () => res(500, '')
        await checkAt(1)
        expect(__getLocalStorage().error_status).not.toBe('profile_publicly_empty')
        expect(await getHiddenAccount(ALICE)).toBeUndefined()
    })
})

describe('what the login check heard', () => {
    it('is of the account it names, however it’s spelled, and of no other', async () => {
        await noteSuspension('Alice', true)
        expect(await isSuspended('alice')).toBe(true)
        expect(await isSuspended('bob')).toBe(false)
        // Another signs in, who isn't
        await noteSuspension('bob')
        expect(await isSuspended('alice')).toBe(false)
    })

    // While the person's list comes from their profile pages no login check says
    it('is kept afresh once an hour, and counts for a day after the last word of it', async () => {
        const kept = () => __getLocalStorage().account_suspension
        await noteSuspension('alice', true)
        later(59)
        await noteSuspension('alice', true)
        expect(kept()).toEqual({ user: 'alice', t: START })
        later(1)
        await noteSuspension('alice', true)
        expect(kept().t).toBe(START + 60 * MINUTE)
        later(24 * 60 - 1)
        expect(await isSuspended('alice')).toBe(true)
        later(1)
        expect(await isSuspended('alice')).toBe(false)
        await noteSuspension('alice')
        expect(kept()).toBeUndefined()
    })

    it('stays in this browser', async () => {
        await noteSuspension('alice', true)
        expect(JSON.stringify(__getSyncStorage())).not.toContain('suspen')
    })
})
