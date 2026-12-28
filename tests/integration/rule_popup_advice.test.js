// Whatever the popup advises can be done in the state that shows it (round 7's
// M3). Its warnings advise connecting a second account, or connecting it
// again, and they come while Reddit refuses the login check too, which the
// sign-in used to wait for: it was undone after 15 minutes, and someone who
// disconnected a working account to connect it again had lost it. Here whole
// checks of the backup (tests/mocks/backup-checks.js) raise each warning, and
// in the state they leave, the login check still refused:
//   the popup's button leads to Options, whose button starts the sign-in, a
//     working account being connected again without being disconnected first,
//   the sign-in ends connected, and with that the warning, whose advice has
//     been followed, though no other warning does. In its place the popup says
//     that no check has got through yet, until one does, and
//   however else it ends, the account connected before is still there.
//
// Add every new warning that advises either.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import browserMock, { __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { checkAt, commentOf, DAY, kindOf, MIN, NO_TREE, setUp, tearDown, USER } from '../mocks/backup-checks.js'
import { cookie, fill, find } from '../mocks/cookies.js'
import { lastEffects, openPage } from '../mocks/extension-page.js'
import { loadMoreEl, thingIdEl } from '../mocks/public-profile.js'
import { blockPage, res } from '../mocks/responses.js'
import { profileComment, profileFeed, profilePost } from '../reddit-markup.js'
import { WWW_TAB_FAILURES_KEY } from '../../src/src/lookup-status'
import { ErrorNotice, WARNING_STATUSES } from '../../src/src/popup-notices'
import { whoIsSignedIn } from '../../src/src/reddit-auth'
import {
    cancelViewerConnect,
    finishViewerConnect,
    recoverViewerConnect,
    SECOND_ACCOUNT_NEW,
    startViewerConnect,
    VIEWER_CONNECT_RESULT_KEY,
    VIEWER_CONNECT_TIMEOUT_MS,
    VIEWER_KEY,
} from '../../src/src/viewer'

// alice's comments, and older ones past her first page, each with its stored
// record, so every check looks for them
const comments = T0 => [commentOf('t1_c0b2', T0 - DAY), commentOf('t1_c0a1', T0 - 2 * DAY)]
const older = T0 => [4, 5, 6].map(days => commentOf(`t1_b${10 - days}zz`, T0 - days * DAY))
const recordOf = c => ({ t: 'words', o: 1, c: Math.floor(c.created / 1000), n: 0, r: 0, p: c.post, s: c.subreddit })
const stored = theirs => T0 => ({
    [`items_u_${USER}`]: Object.fromEntries(theirs(T0).map(c => [c.id, recordOf(c)])),
})
const WITH_OLDER = { older, local: stored(T0 => [...comments(T0), ...older(T0)]) }
// Five of them go from the profile a minute apart, and their own pages say nothing
const going = T0 => [
    commentOf('t1_c0b2', T0 - DAY),
    ...[2, 3, 4, 5, 6].map(n =>
        commentOf(`t1_c0a${9 - n}`, T0 - n * DAY, { shown: t => t < T0 + n * MIN, own: 'notree' }),
    ),
]

// Reddit's pages, as saved in December: a tab of alice's as a login reads it,
// which names that login, and the pages that come in place of one
const html = body => res(200, body, 'text/html; charset=utf-8')
const iso = ms => new Date(ms).toISOString().replace('Z', '000+0000')
const tab = (feed, name, route = 'profile_comments') =>
    html(
        `<!DOCTYPE html><html lang="en"><body><shreddit-app routeName="${route}" user-logged-in="true" ` +
            `logged-in-user-id="t2_${name}1"><shreddit-app-attrs logged-in-username="${name}"></shreddit-app-attrs>` +
            `${feed}</shreddit-app></body></html>`,
    )
const cards = name =>
    ['t1_c0b2', 't1_c0a1'].map((id, i) =>
        profileComment(id, {
            author: USER,
            authorId: 't2_alice1',
            reader: `t2_${name}1`,
            created: iso(Date.now() - (i + 1) * DAY),
        }),
    )
const post = () =>
    profilePost('t3_p1x', {
        author: USER,
        attributes: 'author-id="t2_alice1" user-id="t2_alice1" post-type="text"',
        menu: 'author-id="t2_alice1"',
        created: iso(Date.now() - DAY),
    })
const loginPage = () => ({
    ...html('<!DOCTYPE html><html><body><h1>Log In</h1></body></html>'),
    redirected: true,
    url: 'https://www.reddit.com/login/?dest=https%3A%2F%2Fwww.reddit.com%2F',
})
const SIGNED_OUT_TAB =
    '<!DOCTYPE html><html><body><shreddit-app routeName="profile_comments"><shreddit-feed>' +
    '<div id="empty-feed-content">nothing yet</div></shreddit-feed></shreddit-app></body></html>'

// Each state: the warning, and what Reddit answers in it (by kindOf), where
// that isn't its usual answer. The list as JSON and the login check are
// refused in all of them. viewer: a second account, bob, is connected.
const isPublic = kind => kind.startsWith('public:')
const isTab = kind => /:(comments|submitted)$/.test(kind)
const STATES = {
    login_required: { answers: kind => isPublic(kind) && loginPage() },
    public_view_unavailable: { answers: kind => isPublic(kind) && blockPage() },
    public_view_unreadable: { answers: kind => isPublic(kind) && isTab(kind) && html(NO_TREE) },
    profile_posts_unreadable: { answers: kind => kind === 'public:submitted' && html(NO_TREE) },
    profile_comments_unreadable: {
        answers: kind =>
            ({
                'public:comments': () => html(NO_TREE),
                'public:submitted': () => html(thingIdEl('t3_p1x')),
                'own:submitted': () => tab(profileFeed([post()]), USER, 'profile_posts'),
            })[kind]?.(),
    },
    profile_pagination_unavailable: {
        ...WITH_OLDER,
        answers: kind =>
            ({
                'public:comments': () => html(thingIdEl('t1_c0b2') + thingIdEl('t1_c0a1') + loadMoreEl('t1_c0a1')),
                'public:batch': blockPage,
            })[kind]?.(),
    },
    viewer_signed_out: { viewer: true, answers: kind => /^viewer:/.test(kind) && isTab(kind) && html(SIGNED_OUT_TAB) },
    viewer_unavailable: { viewer: true, answers: kind => /^viewer:/.test(kind) && blockPage() },
    viewer_verify_unavailable: { viewer: true, comments: going, local: stored(going), answers: () => undefined },
    viewer_pagination_unavailable: {
        ...WITH_OLDER,
        viewer: true,
        answers: kind =>
            ({
                'viewer:comments': () =>
                    tab(profileFeed(cards('bob'), { after: encodeURIComponent(btoa('t1_c0a1')) }), 'bob'),
                'viewer:batch': blockPage,
            })[kind]?.(),
    },
    // Signed in to Reddit as the second account, which can't check itself
    'login_required, as the second account': {
        warning: 'login_required',
        answers: kind => isPublic(kind) && loginPage(),
        local: () => ({ [VIEWER_KEY]: { name: USER, token: 'ef'.repeat(16), cookies: [], connectedAt: 1 } }),
    },
}

const local = () => __getLocalStorage()
const account = () => local()[VIEWER_KEY]
// The page Reddit gives whoever is signing in, as the browser holds their
// login then: alice's comments, naming them
let signInPage
// Whole checks, a minute apart, until the warning is up
const raise = async (name, { warning = name, answers, ...state }) => {
    signInPage = undefined
    await setUp({ comments, ...state })
    const { fetch } = globalThis
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url, init) => {
            const kind = kindOf(String(url), init)
            return (kind === 'own:comments' && signInPage?.()) || answers(kind) || fetch(url, init)
        }),
    )
    for (let m = 0; m < 30 && local().error_status !== warning; m++) await checkAt(m)
    expect(local().error_status).toBe(warning)
}

const { chrome } = globalThis
beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    browserMock.tabs.create = vi.fn(async () => ({ id: 42 }))
    browserMock.tabs.update = vi.fn(async () => ({}))
    browserMock.tabs.get = vi.fn(async id => ({ id }))
})
afterEach(async () => {
    await lastEffects()
    vi.useRealTimers()
    // The one the checks use, where a page put its own
    globalThis.chrome = chrome
    tearDown()
    for (const name of ['create', 'update', 'get']) delete browserMock.tabs[name]
})

// No www.reddit.com tab open, one just opened, and one open for the checks it gets
const WWW_TAB = { url: 'https://www.reddit.com/r/pics/' }
const WAYS = [
    { tabs: [], failures: 0 },
    { tabs: [WWW_TAB], failures: 0 },
    { tabs: [WWW_TAB], failures: 3 },
]
const buttonsIn = element => Array.from(element.querySelectorAll('button'))

// The warnings that advise connecting a second account, or connecting it again
const advising = () => {
    const says = (errorStatus, { tabs, failures }, viewerName) =>
        renderToStaticMarkup(
            createElement(ErrorNotice, {
                errorStatus,
                viewerName,
                currentUser: USER,
                wwwTabOpen: !!tabs.length,
                wwwTabFailures: failures,
                reconnectSuccess: null,
                reconnecting: false,
                onReconnect() {},
            }),
        ).replace(/<style[^>]*>[\s\S]*?<\/style>|<[^>]*>/g, ' ')
    // One names the account that's connected, and advises nothing
    return ALL_WARNINGS.filter(status => status !== SECOND_ACCOUNT_NEW).filter(status =>
        WAYS.some(way => ['', USER].some(viewer => /\bconnect\b|second account/i.test(says(status, way, viewer)))),
    )
}
const ALL_WARNINGS = [...WARNING_STATUSES, 'needs_user', 'logged_in_view_unavailable']

it('every warning that advises connecting a second account, or connecting it again, is here', () => {
    expect(new Set(Object.entries(STATES).map(([name, state]) => state.warning || name))).toEqual(new Set(advising()))
})

describe.each(Object.entries(STATES))('%s', (name, state) => {
    it("the popup's button leads to Options, and Options' starts the sign-in, with nothing disconnected first", async () => {
        await raise(name, state)
        const stored = structuredClone(local())
        const sync = structuredClone(__getSyncStorage())
        for (const { tabs, failures } of WAYS) {
            const { document } = await openPage(
                () => {
                    vi.stubGlobal('__LATEST_RELEASE__', null)
                    globalThis.chrome.tabs.query = (query, callback) => callback(query.active ? [] : tabs)
                    globalThis.chrome.tabs.create = vi.fn()
                    return import('../../src/src/popup.tsx')
                },
                sync,
                { ...stored, [WWW_TAB_FAILURES_KEY]: failures },
            )
            const leads = () => buttonsIn(document).filter(b => /^Connect |^Second account/.test(b.textContent))
            await vi.waitFor(() => expect(leads()).toHaveLength(1))
            leads()[0].click()
            expect(globalThis.chrome.tabs.create.mock.calls).toEqual([
                [{ url: expect.stringMatching(/src\/options\.html#second-account$/) }],
            ])
        }

        const sent = []
        const { document, window } = await openPage(
            () => {
                globalThis.chrome.runtime.sendMessage = message => sent.push(message.action)
                return import('../../src/src/options.tsx')
            },
            sync,
            stored,
        )
        // The dialog's own parts, which the fake DOM hasn't
        Object.assign(window.HTMLElement.prototype, {
            showModal() {
                this.open = true
            },
            close() {
                this.open = false
            },
            getBoundingClientRect: () => ({ top: 0, height: 0 }),
        })
        const offered = () =>
            buttonsIn(document.getElementById('second-account') || document).filter(b =>
                /^Connect /.test(b.textContent),
            )
        await vi.waitFor(() => expect(offered()).toHaveLength(1))
        offered()[0].click()
        const dialog = Array.from(document.querySelectorAll('dialog')).find(d => /second account/.test(d.textContent))
        await vi.waitFor(() => expect(dialog.open).toBe(true))
        buttonsIn(dialog)
            .find(b => b.textContent === 'Continue')
            .click()
        await vi.waitFor(() => expect(dialog.open).toBe(false))
        expect(sent.filter(action => /^viewer-/.test(action))).toEqual(['viewer-connect-start'])
    })

    // As the background starts one for Options, the person then signing in as bob
    const signIn = async (session = 'B-NEW') => {
        expect(await startViewerConnect(local().last_logged_in_user)).toEqual({ ok: true })
        fill([cookie('reddit_session', session)])
    }
    const result = () => local()[VIEWER_CONNECT_RESULT_KEY]
    const pageFor = reader => () => tab(profileFeed(cards(reader)), reader)

    it('the sign-in ends connected', async () => {
        await raise(name, state)
        signInPage = pageFor('bob')
        await signIn()
        await finishViewerConnect(whoIsSignedIn)
        expect(result()).toMatchObject({ ok: true })
        expect(account()).toMatchObject({ name: 'bob', cookies: [{ name: 'reddit_session', value: 'B-NEW' }] })
        expect(find('reddit_session').value).toBe('A-SESSION')
        expect(local().error_status).toBe(SECOND_ACCOUNT_NEW)
    })

    it('however else the sign-in ends, the account connected before is still there', async () => {
        await raise(name, state)
        const before = structuredClone(account())
        expect(!!before).toBe(!!(state.viewer || state.warning))
        const namesNobody = () => html(NO_TREE)
        const closeTab = () => finishViewerConnect(whoIsSignedIn, 'not_signed_in')
        const ENDS = {
            cancelled: () => cancelViewerConnect('cancelled'),
            not_signed_in: () => (fill([]), closeTab()),
            unconfirmed: () => ((signInPage = namesNobody), closeTab()),
            timed_out: async () => {
                signInPage = namesNobody
                await finishViewerConnect(whoIsSignedIn)
                vi.setSystemTime(Date.now() + VIEWER_CONNECT_TIMEOUT_MS + MIN)
                await recoverViewerConnect(whoIsSignedIn)
            },
            same_account: () => ((signInPage = pageFor(USER)), finishViewerConnect(whoIsSignedIn)),
        }
        for (const [error, end] of Object.entries(ENDS)) {
            await signIn()
            await end()
            expect(result()).toMatchObject({ ok: false, error })
            expect(account()).toEqual(before)
            expect(find('reddit_session').value).toBe('A-SESSION')
            // Past the pace of the pages a sign-in reads
            vi.setSystemTime(Date.now() + MIN)
        }
        browserMock.tabs.create = async () => {
            throw new Error('no window')
        }
        expect(await startViewerConnect(USER)).toEqual({ ok: false, error: 'no_tab' })
        expect(account()).toEqual(before)
    })
})

it('a second account that connects ends no other warning', async () => {
    const others = ALL_WARNINGS.filter(status => !advising().includes(status))
    expect(others).toContain('checks_failing')
    for (const status of others) {
        await setUp({ comments })
        local().error_status = status
        expect(await startViewerConnect(USER)).toEqual({ ok: true })
        fill([cookie('reddit_session', 'B-NEW')])
        await finishViewerConnect(async () => 'bob')
        expect(account()).toMatchObject({ name: 'bob' })
        expect(local().error_status, status).toBe(status)
    }
})

it('Options offers a working account the sign-in again only while a warning advises it', async () => {
    const { document, storageChanged } = await openPage(
        () => import('../../src/src/options.tsx'),
        { options: { interval: 1 }, user_subscriptions: {}, other_subscriptions: {} },
        {
            last_logged_in_user: USER,
            [VIEWER_KEY]: { name: 'bob', token: 'ab'.repeat(16), cookies: [], connectedAt: Date.now() },
        },
    )
    const offers = () =>
        buttonsIn(document.getElementById('second-account') || document)
            .filter(b => !b.closest('dialog'))
            .map(b => b.textContent)
    await vi.waitFor(() => expect(offers()).toEqual(['Disconnect']))
    for (const newValue of [...WARNING_STATUSES, undefined]) {
        storageChanged({ error_status: { newValue } }, 'local')
        const again = !!newValue?.startsWith('viewer_')
        await vi.waitFor(() => expect(offers()).toEqual([...(again ? ['Connect it again'] : []), 'Disconnect']))
    }
})
