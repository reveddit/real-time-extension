// The popup as a person sees it: the real popup.tsx over a fake DOM.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, vi, afterEach } from 'vitest'
import { LOCKED, REMOVED } from '../../src/src/common'
import { WWW_DETECT_FAILURES_KEY, WWW_TAB_FAILURES_KEY } from '../../src/src/lookup-status'
import { releaseUrl } from '../../src/src/report'
import { WHATS_NEW_RELEASE } from '../../src/src/news'
import { ALL_PRIVATE } from '../mocks/background.js'
import { openPage } from '../mocks/extension-page.js'

const POST_URL = 'https://www.reddit.com/r/pics/comments/abc123/a_title/'

// tabs: the reddit tabs open, as the popup's query lists them after the
// storage has answered, or a promise of them for a query that answers later
// still. active: the address of the tab the popup was opened over. fakes: run
// over the extension's APIs before the popup loads.
const openPopup = ({ sync = {}, local = {}, tabs = [], active, release = null, fakes = () => {} } = {}) =>
    openPage(
        async () => {
            vi.stubGlobal('__LATEST_RELEASE__', release)
            vi.stubGlobal('fetch', () => new Promise(() => {}))
            chrome.tabs.query = (query, callback) =>
                query.active ? callback(active ? [{ id: 7, url: active }] : []) : Promise.resolve(tabs).then(callback)
            chrome.tabs.create = vi.fn()
            chrome.runtime.openOptionsPage = vi.fn()
            await fakes()
            return import('../../src/src/popup.tsx')
        },
        { user_subscriptions: {}, other_subscriptions: {}, ...sync },
        local,
    )

// The archive's answers to the popup (archive-background.ts), by action, each
// message kept in sent: a fake to pass openPopup
const archiveAnswering =
    (answers, sent = []) =>
    async () => {
        const { default: browser } = await import('../mocks/webextension-polyfill.js')
        browser.runtime.sendMessage = async message => {
            sent.push(message)
            return answers[message?.action]?.(message)
        }
    }

// Each kind of button has its own styles, so its own class
const buttonKinds = async () => {
    const { createElement } = await import('react')
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { ActionBtn, SecondaryActionBtn } = await import('../../src/src/ui/components')
    const classOf = Button => renderToStaticMarkup(createElement(Button)).match(/class="([^"]*)"/)[1]
    return { [classOf(ActionBtn)]: 'primary', [classOf(SecondaryActionBtn)]: 'secondary' }
}

// The warning's text, and its buttons with their kinds
const warningIn = async document => {
    const banner = Array.from(document.querySelectorAll('div'))
        .filter(div => div.textContent.startsWith('⚠'))
        .at(-1)
    const kinds = await buttonKinds()
    return {
        text: banner?.textContent,
        buttons: Array.from(banner?.parentElement.querySelectorAll('button') || []).map(button => [
            button.textContent,
            kinds[button.className],
        ]),
    }
}

// Two states share a status: others see no profile at all, or one with nothing
// on it, as when moderators removed all that was there. Only the record of the
// first (lookup-status.ts) lets the popup say that only its owner can see it.
describe('the warning of an account that shows nothing to others', () => {
    const HIDDEN = 'Only you can see your account'
    const EMPTY = '⚠ Your profile appears empty to logged-out users. That can mean a shadowban, or'
    const SUSPENDED = 'Reddit suspended your account'
    const UNSURE = 'Unless Reddit told you that it suspended your account'
    const open = account =>
        openPopup({
            local: {
                error_status: 'profile_publicly_empty',
                last_logged_in_user: 'Alice',
                ...(account && { public_profile_unavailable: account }),
            },
        })
    const now = Date.now()

    it.each([
        ['one that’s hidden', { alice: { t: now, since: now } }, HIDDEN, EMPTY],
        ['one that’s hidden, as another is', { bob: { t: now }, alice: { t: now, since: now } }, HIDDEN, EMPTY],
        ['one an earlier version found hidden', { user: 'Alice', t: now }, HIDDEN, EMPTY],
        ['one Reddit suspended', { alice: { t: now, since: now, suspended: true } }, SUSPENDED, HIDDEN],
        ['one Reddit doesn’t say of', { alice: { t: now, since: now, unsure: true } }, UNSURE, EMPTY],
        ['one whose profile is empty', undefined, EMPTY, HIDDEN],
        ['one whose profile is empty, another being hidden', { bob: { t: now, since: now } }, EMPTY, HIDDEN],
    ])('is right for %s', async (_, account, says, not) => {
        const { document } = await open(account)
        await vi.waitFor(() => expect(document.body.textContent).toContain(says))
        expect(document.body.textContent).not.toContain(not)
    })

    it('follows the checks while the popup is open', async () => {
        const { document, storageChanged } = await open(undefined)
        const shows = text => vi.waitFor(() => expect(document.body.textContent).toContain(text))
        await shows(EMPTY)
        storageChanged({ public_profile_unavailable: { newValue: { alice: { t: now, since: now } } } }, 'local')
        await shows(HIDDEN)
        storageChanged({ public_profile_unavailable: {} }, 'local')
        await shows(EMPTY)
    })
})

describe('the follow switch', () => {
    // A follow's first check can take as long as a read does, and the switch
    // shows what's followed, so it can't wait for that.
    it("shows the follow at once, whether or not reddit's read ever answers", async () => {
        const options = { removal_status: { track: true }, lock_status: { track: true } }
        const { document, __getSyncStorage } = await openPopup({ sync: { options }, active: POST_URL })
        const text = () => document.body.textContent
        await vi.waitFor(() => expect(text()).toContain('follow this post'))

        const label = Array.from(document.querySelectorAll('span')).find(el => el.textContent === 'follow this post')
        label.click()

        await vi.waitFor(() => expect(text()).toContain('following this post'))
        expect(Object.keys(__getSyncStorage().other_subscriptions)).toEqual(['t3_abc123'])
    })

    it('asks for the tab without waiting on the storage, which it reads whole once', async () => {
        let answer
        const storageAnswers = new Promise(resolve => (answer = resolve))
        const wholeReads = []
        let askedForTab = false
        const { document } = await openPopup({
            active: POST_URL,
            fakes: () => {
                const get = chrome.storage.sync.get
                chrome.storage.sync.get = (keys, callback) => {
                    if (keys != null) return get(keys, callback)
                    wholeReads.push(keys)
                    return storageAnswers.then(() => get(keys, callback))
                }
                const query = chrome.tabs.query
                chrome.tabs.query = (q, callback) => {
                    askedForTab ||= !!q.active
                    return query(q, callback)
                }
            },
        })
        await vi.waitFor(() => expect(askedForTab).toBe(true))
        answer()
        await vi.waitFor(() => expect(document.body.textContent).toContain('follow this post'))
        expect(wholeReads).toHaveLength(1)
    })
})

describe('a warning that a www.reddit.com tab usually clears', () => {
    // A tab gets three failed checks of its own to clear the public view's
    // warning. Checks with no tab open don't count, however many there were.
    const TAB_CHECKS = 3
    const WWW_TAB = { url: 'https://www.reddit.com/r/pics/' }
    const OPEN_TAB = 'Opening a www.reddit.com tab usually restores it.'
    const KEEP_TAB = 'Keeping a www.reddit.com tab open usually restores this.'
    const CONNECT = 'connect a second Reddit account'

    const local = (error_status, { failures = 0, tabFailures = 0 } = {}) => ({
        error_status,
        last_logged_in_user: 'someone',
        [WWW_DETECT_FAILURES_KEY]: failures,
        [WWW_TAB_FAILURES_KEY]: tabFailures,
    })
    const warning = async (error_status, { tabs = [], ...counts } = {}) => {
        const { document } = await openPopup({ local: local(error_status, counts), tabs })
        return document
    }
    const expectButtons = (document, buttons) =>
        vi.waitFor(async () => expect((await warningIn(document)).buttons).toEqual(buttons))

    it('public view with no tab open: a tab first, a second account after, however long it has lasted', async () => {
        // The count of a tab closed since doesn't count either
        const document = await warning('public_view_unavailable', { failures: 40, tabFailures: TAB_CHECKS })
        await expectButtons(document, [
            ['Open www.reddit.com', 'primary'],
            ['Connect a second account', 'secondary'],
        ])
        expect((await warningIn(document)).text).toContain(`${OPEN_TAB} If it keeps up, ${CONNECT}.`)
    })

    // Reported 2026-11-10: a tab opened after a long time without one got the
    // second account's words and button at once
    it('public view with a tab just opened: waits on its checks, with the second account as the other choice', async () => {
        const document = await warning('public_view_unavailable', {
            failures: 40,
            tabFailures: TAB_CHECKS - 1,
            tabs: [WWW_TAB],
        })
        await expectButtons(document, [['Connect a second account', 'secondary']])
        const { text } = await warningIn(document)
        expect(text).toContain('Keeping your www.reddit.com tab open usually restores it within a few checks.')
        expect(text).not.toContain(CONNECT)
    })

    it('public view with a tab open that has had its checks: the second account is the main choice', async () => {
        const document = await warning('public_view_unavailable', { tabFailures: TAB_CHECKS, tabs: [WWW_TAB] })
        await expectButtons(document, [['Connect a second account', 'primary']])
        expect((await warningIn(document)).text).toContain(
            `isn't loading, even with your www.reddit.com tab open. To keep checking your posts and comments, ${CONNECT}.`,
        )
    })

    it('follows the checks while open: the second account comes first, then the warning goes', async () => {
        const { document, storageChanged } = await openPopup({
            local: local('public_view_unavailable', { tabFailures: TAB_CHECKS - 1 }),
            tabs: [WWW_TAB],
        })
        await expectButtons(document, [['Connect a second account', 'secondary']])
        storageChanged({ [WWW_TAB_FAILURES_KEY]: { oldValue: TAB_CHECKS - 1, newValue: TAB_CHECKS } }, 'local')
        await expectButtons(document, [['Connect a second account', 'primary']])
        storageChanged({ error_status: { oldValue: 'public_view_unavailable' } }, 'local')
        await vi.waitFor(async () => expect((await warningIn(document)).text).toBeUndefined())
    })

    it('public view with a www.reddit.com tab open: offers none even before the tab query answers', async () => {
        let answer
        const document = await warning('public_view_unavailable', { tabs: new Promise(resolve => (answer = resolve)) })
        // The storage has answered: the account's row is there
        await vi.waitFor(() => expect(document.body.textContent).toContain('someone'))
        expect(document.body.textContent).not.toContain('Open www.reddit.com')
        answer([WWW_TAB])
        await expectButtons(document, [['Connect a second account', 'secondary']])
    })

    // 2026-11-17: Reddit sent a Posts-tab layout the parser couldn't read. The
    // steps are the public view's, in words that say what Reddit sent.
    it("a page Reddit sent that couldn't be read: a tab first, a second account once the tab has had its checks", async () => {
        const UNREADABLE = "Reddit is sending pages this version can't read in place of your profile"
        const closed = await warning('public_view_unreadable', { failures: 40 })
        await expectButtons(closed, [
            ['Open www.reddit.com', 'primary'],
            ['Connect a second account', 'secondary'],
        ])
        expect((await warningIn(closed)).text).toContain(
            `${UNREADABLE}. Opening a www.reddit.com tab sometimes gets past this. If it keeps up, ${CONNECT}.`,
        )

        const open = await warning('public_view_unreadable', { tabFailures: TAB_CHECKS - 1, tabs: [WWW_TAB] })
        await expectButtons(open, [['Connect a second account', 'secondary']])
        expect((await warningIn(open)).text).toContain(
            'Keeping your www.reddit.com tab open sometimes gets past this within a few checks.',
        )

        const lasting = await warning('public_view_unreadable', { tabFailures: TAB_CHECKS, tabs: [WWW_TAB] })
        await expectButtons(lasting, [['Connect a second account', 'primary']])
        expect((await warningIn(lasting)).text).toContain(
            `${UNREADABLE}, even through your www.reddit.com tab. To keep checking your posts and comments, ${CONNECT}.`,
        )
    })

    // One tab read and the other not: that kind's removals go unchecked
    it("a tab that can't be read: names it, a tab first while none is open, a second account either way", async () => {
        const closed = await warning('profile_posts_unreadable')
        await expectButtons(closed, [
            ['Open www.reddit.com', 'primary'],
            ['Connect a second account', 'secondary'],
        ])
        expect((await warningIn(closed)).text).toBe(
            "⚠ Reddit is sending the posts on your profile in a form this version can't read, so removals of your posts " +
                "can't be checked right now. Your comments are still checked. Opening a www.reddit.com tab sometimes gets " +
                `past this. If it keeps up, ${CONNECT}.`,
        )

        const open = await warning('profile_comments_unreadable', { tabs: [WWW_TAB] })
        await expectButtons(open, [['Connect a second account', 'secondary']])
        expect((await warningIn(open)).text).toContain(
            'removals of your comments can\'t be checked right now. Your posts are still checked. ' +
                `If it keeps up with your www.reddit.com tab open, ${CONNECT}.`,
        )
    })

    // In a private window, Chrome's and Edge's second copy would open the tab there,
    // where no check can read through it, nor through a private tab that's open (the
    // user, 12-29). Firefox's one background finds a private tab as any other.
    describe('over a private window', () => {
        const over = async (built, error_status, tabs) => {
            const { document } = await openPopup({
                local: local(error_status, { tabFailures: TAB_CHECKS - 1 }),
                tabs,
                fakes: () => {
                    vi.stubGlobal('__BUILT_FOR__', built)
                    chrome.extension = { inIncognitoContext: true, getBackgroundPage: () => null }
                },
            })
            return document
        }
        const expectWarning = async (document, says, buttons) => {
            await vi.waitFor(async () => expect((await warningIn(document)).text).toContain(says))
            expect((await warningIn(document)).buttons).toEqual(buttons)
        }
        const SECOND = ['Connect a second account', 'secondary']
        const GETS_PAST = `Opening www.reddit.com in a normal window sometimes gets past this. If it keeps up, ${CONNECT}.`

        it.each([
            ['reddit_blocked', 'and opening www.reddit.com in a normal window usually clears this.', []],
            [
                'public_view_unavailable',
                `Opening www.reddit.com in a normal window usually restores it. If it keeps up, ${CONNECT}.`,
                [SECOND],
            ],
            ['public_view_unreadable', GETS_PAST, [SECOND]],
            ['profile_posts_unreadable', GETS_PAST, [SECOND]],
            ['absent_verify_unavailable', 'Keeping www.reddit.com open in a normal window usually restores this.', []],
            [
                'profile_pagination_unavailable',
                `Opening www.reddit.com in a normal window sometimes restores this. If it keeps up, ${CONNECT}.`,
                [SECOND],
            ],
        ])('%s names a normal one in Chrome and Edge, and offers no tab', async (status, says, buttons) => {
            for (const tabs of [[], [WWW_TAB]]) {
                await expectWarning(await over('chrome', status, tabs), says, buttons)
            }
        })

        it('offers a tab in Firefox, whose checks read through a private one too', async () => {
            await expectWarning(await over('firefox', 'public_view_unavailable', []), OPEN_TAB, [
                ['Open www.reddit.com', 'primary'],
                SECOND,
            ])
            await expectWarning(
                await over('firefox', 'public_view_unavailable', [{ ...WWW_TAB, incognito: true }]),
                'Keeping your www.reddit.com tab open usually restores it within a few checks.',
                [SECOND],
            )
        })
    })

    it('holds a notice with no word of a tab until the tab query answers too', async () => {
        let answer
        const document = await warning('checks_failing', { tabs: new Promise(resolve => (answer = resolve)) })
        await vi.waitFor(() => expect(document.body.textContent).toContain('someone'))
        expect((await warningIn(document)).text).toBeUndefined()
        answer([])
        await vi.waitFor(async () => expect((await warningIn(document)).text).toContain("aren't being checked right now"))
    })

    it('absent verification: offers a tab while none is open, and nothing once one is', async () => {
        const closed = await warning('absent_verify_unavailable')
        await expectButtons(closed, [['Open www.reddit.com', 'primary']])
        expect((await warningIn(closed)).text).toContain(KEEP_TAB)

        const open = await warning('absent_verify_unavailable', { tabs: [WWW_TAB] })
        await vi.waitFor(async () => expect((await warningIn(open)).text).not.toContain(KEEP_TAB))
        expect((await warningIn(open)).buttons).toEqual([])
    })

    // Reddit refused a profile's older pages through the tab too (2026-11-11),
    // which a second account doesn't read
    it("a profile's older pages: a tab might help while none is open, and a second account either way", async () => {
        const closed = await warning('profile_pagination_unavailable')
        await expectButtons(closed, [
            ['Open www.reddit.com', 'primary'],
            ['Connect a second account', 'secondary'],
        ])
        expect((await warningIn(closed)).text).toContain(
            `Opening a www.reddit.com tab sometimes restores this. If it keeps up, ${CONNECT}.`,
        )

        // A tab opened on that advice gets its checks before a second account comes first
        const open = await warning('profile_pagination_unavailable', { tabs: [WWW_TAB] })
        await expectButtons(open, [['Connect a second account', 'secondary']])
        expect((await warningIn(open)).text).toContain(
            `can't be checked right now. If it keeps up with your www.reddit.com tab open, ${CONNECT}.`,
        )
    })

    // While Reddit refuses the person's own list as JSON, one of their own
    // profile tabs keeps failing and the other is read (own-pages.ts, the
    // owner's decision of 12-19): which kind's new ones aren't picked up, and
    // what's still checked, with nothing to open or connect
    it.each([
        ['own_comments_tab_failing', 'comments', 'posts'],
        ['own_posts_tab_failing', 'posts', 'comments'],
    ])("%s: names the kind whose new ones aren't picked up, plainly, and offers nothing", async (status, what, other) => {
        const document = await warning(status, { tabs: [WWW_TAB] })
        await vi.waitFor(async () =>
            expect((await warningIn(document)).text).toBe(
                `⚠ The extension can't read the ${what} on your Reddit profile page right now, so new ${what} aren't ` +
                    `being picked up. Your ${other}, and ${what} already picked up, are still checked. ` +
                    'If it keeps up, use “report a problem” below.',
            ),
        )
        expect((await warningIn(document)).buttons).toEqual([])
        expect((await warningIn(document)).text).not.toMatch(/JSON|API|HTML|—/)
        // Neither while signed in to Reddit as a second account, as it offers none
        const viewer_account = { name: 'Someone', token: 'ab'.repeat(16), cookies: [], connectedAt: Date.now() }
        const { document: asViewer } = await openPopup({ local: { ...local(status), viewer_account } })
        await vi.waitFor(async () => expect((await warningIn(asViewer)).text).toContain(`new ${what} aren't`))
    })

    // Or it refuses the pages of single ones alone, which older ones' removals
    // wait for (the owner, 12-28): new ones are checked as before
    it('own_item_pages_failing: says older removals may be told late, plainly, and offers nothing', async () => {
        const document = await warning('own_item_pages_failing', { tabs: [WWW_TAB] })
        await vi.waitFor(async () =>
            expect((await warningIn(document)).text).toBe(
                "⚠ Reddit isn't showing the extension some of your older posts and comments right now, so if one is " +
                    'removed, you may be told late. The rest is still checked. If it keeps up, use “report a problem” below.',
            ),
        )
        expect((await warningIn(document)).buttons).toEqual([])
    })

    // Reddit signed in to the second account itself has that account's items
    // checked logged out, so connecting a second account would lead nowhere
    it.each([
        'login_required',
        'public_view_unavailable',
        'public_view_unreadable',
        'profile_posts_unreadable',
        'profile_pagination_unavailable',
    ])(
        '%s while signed in to Reddit as the second account: asks for a different one',
        async status => {
            const viewer_account = { name: 'Someone', token: 'ab'.repeat(16), cookies: [], connectedAt: Date.now() }
            const { document } = await openPopup({ local: { ...local(status), viewer_account } })
            await expectButtons(document, [['Connect a different account', 'primary']])
            expect((await warningIn(document)).text).toContain("You're signed in to Reddit with your second account")
        },
    )

    it('a blocked request: says a tab usually clears it only while none is open', async () => {
        const BLOCKED = "⚠ Reddit blocked the extension's last request. The extension keeps retrying"
        const closed = await warning('reddit_blocked')
        await vi.waitFor(async () =>
            expect((await warningIn(closed)).text).toBe(
                `${BLOCKED}, and opening a www.reddit.com tab usually clears this.`,
            ),
        )
        const open = await warning('reddit_blocked', { tabs: [WWW_TAB] })
        await vi.waitFor(async () => expect((await warningIn(open)).text).toBe(`${BLOCKED}.`))
    })

    it("still offers a tab when the open ones can't carry the extension's reads", async () => {
        const tabs = [
            { url: 'https://old.reddit.com/' },
            { url: 'https://www.reddit.com/', discarded: true },
            { url: 'https://www.reddit.com/r/pics/', frozen: true },
        ]
        const document = await warning('public_view_unavailable', { tabFailures: TAB_CHECKS, tabs })
        await expectButtons(document, [
            ['Open www.reddit.com', 'primary'],
            ['Connect a second account', 'secondary'],
        ])
    })
})

// Monitoring falls back to the cookies the extension keeps then, and still
// checks (monitoring.ts), so nothing's wrong
it('with only other Reddit subdomains open, warns of nothing and stores nothing about it', async () => {
    const { document, __getLocalStorage } = await openPopup({
        // A warning whose button waits for the query on open tabs
        local: { error_status: 'absent_verify_unavailable', last_logged_in_user: 'someone' },
        tabs: [{ url: 'https://new.reddit.com/r/pics/' }],
    })
    await vi.waitFor(async () =>
        expect((await warningIn(document)).buttons).toEqual([['Open www.reddit.com', 'primary']]),
    )
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(document.body.textContent.match(/⚠/g)).toHaveLength(1)
    expect(document.body.textContent).not.toContain('old.reddit.com')
    expect(__getLocalStorage()).not.toHaveProperty('subdomain_warning_shown')
})

describe('an account named other', () => {
    it('has its own row, apart from followed items', async () => {
        const { document } = await openPopup({
            sync: {
                user_subscriptions: { other: true },
                other_subscriptions: { t1_followed: { t: 1 }, t1_too: { t: 2 } },
                removed_u_other: { t1_mine: { u: true }, t1_also: { u: true } },
                removed_other: { t1_followed: { u: true } },
            },
            local: { last_logged_in_user: 'other' },
        })
        // The account's row reads "other", its unseen count; followed items' row says what they are, unseen of all followed
        const rows = () =>
            Array.from(document.querySelectorAll('a'))
                .filter(a => ['other', 'followed'].includes(a.firstElementChild?.textContent))
                .map(a => [a.firstElementChild.textContent, a.children[1].textContent])
        await vi.waitFor(() =>
            expect(rows()).toEqual([
                ['other', '2'],
                ['followed', '1 / 2'],
            ]),
        )
        expect(rows().length).toBe(2)
    })
})

// A check can find someone else signed in while the popup is open
describe('an account signed in while the popup is open', () => {
    const OLD_CHANGES = { changes_u_bob: [{ i: 't1_b', n: 'removed', o: 1 }], removed_u_bob: { t1_b: { u: true } } }
    const rows = document =>
        Array.from(document.querySelectorAll('a'))
            .filter(a => a.children.length > 1)
            .map(a => [a.firstElementChild.textContent, a.children[1].textContent])

    it('has the row in place of the one before, with its own changes', async () => {
        const { document, storageChanged, __getLocalStorage } = await openPopup({
            sync: { user_subscriptions: { alice: true, bob: true }, ...OLD_CHANGES },
            local: { last_logged_in_user: 'alice' },
        })
        await vi.waitFor(() => expect(rows(document)[0]).toEqual(['alice', '0']))
        __getLocalStorage().last_logged_in_user = 'bob'
        storageChanged({ last_logged_in_user: { oldValue: 'alice', newValue: 'bob' } }, 'local')
        await vi.waitFor(() => expect(rows(document)[0]).toEqual(['bob', '1']))
        expect(rows(document).map(([name]) => name)).not.toContain('alice')
    })

    it('leaves a first one to Connect, which says who it connected before their row shows', async () => {
        const { document, storageChanged, __getLocalStorage } = await openPopup({
            fakes: () => {
                chrome.runtime.sendMessage = (message, answer) => {
                    if (message.action !== 'try-reconnect') return answer?.()
                    __getLocalStorage().last_logged_in_user = 'alice'
                    storageChanged({ last_logged_in_user: { newValue: 'alice' } }, 'local')
                    answer({ success: true, user: 'alice' })
                }
            },
        })
        const connect = () => Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Connect')
        await vi.waitFor(() => expect(connect()).toBeTruthy())
        connect().click()
        await new Promise(resolve => setTimeout(resolve, 50))
        expect(document.body.textContent).toContain('✓ Connected as alice!')
        await vi.waitFor(() => expect(rows(document)[0]).toEqual(['alice', '0']), { timeout: 3000 })
    })
})

// A click on a row can't read what's unseen, or mark it
const unreadable = async () => {
    const { default: browser } = await import('../mocks/webextension-polyfill.js')
    vi.spyOn(browser.storage.sync, 'get').mockRejectedValue(new Error('no storage'))
}

// It opened History at its top, so an account whose changes were old, below
// another's newer ones, seemed to have none (the user, 12-24)
describe("a click on an account's row", () => {
    // One check found t1_first, then t1_second. The latest was seen on
    // reveddit.com, and History no longer lists t1_unlisted.
    const LISTS = ['t1_unlisted', 't1_second', 't1_older', 't1_first', 't1_latest']
    const sync = {
        user_subscriptions: { alice: true },
        removed_u_alice: Object.fromEntries(LISTS.map(id => [id, { c: 1, u: id !== 't1_latest' }])),
        changes_u_alice: [['t1_older', 10], ['t1_first', 20], ['t1_second', 20], ['t1_latest', 30]].map(([i, o]) => ({
            i,
            o,
            g: 1,
            n: 0,
        })),
    }
    const seen = { ...sync, removed_u_alice: Object.fromEntries(LISTS.map(id => [id, { c: 1, u: false }])) }
    it.each([
        ['at the first of its changes not seen yet, as History lists them', sync, undefined, '?u=alice&at=t1_first'],
        ['at the top with all of them seen', seen, undefined, ''],
        ["at the top when it can't read or mark them", sync, unreadable, ''],
    ])('opens History %s, and the popup closes', async (_, stored, fakes, at) => {
        const { document, window } = await openPopup({
            sync: stored,
            local: { last_logged_in_user: 'alice' },
            fakes,
        })
        const row = () => Array.from(document.querySelectorAll('a')).find(a => a.firstElementChild?.textContent === 'alice')
        await vi.waitFor(() => expect(row()).toBeTruthy())
        row().click()
        await vi.waitFor(() => expect(window.close).toHaveBeenCalled())
        expect(chrome.tabs.create.mock.calls).toEqual([[{ url: chrome.runtime.getURL(`src/history.html${at}`) }]])
    })

    // The popup's page ends as the tab opens, and what it hadn't done yet with
    // it: the icon kept the old number till the next check
    it('takes them off the icon before History opens', async () => {
        const { document, window } = await openPopup({ sync, local: { last_logged_in_user: 'alice' } })
        const row = () => Array.from(document.querySelectorAll('a')).find(a => a.firstElementChild?.textContent === 'alice')
        await vi.waitFor(() => expect(row()).toBeTruthy())
        // A browser's storage never answers at once
        const read = chrome.storage.sync.get.bind(chrome.storage.sync)
        vi.spyOn(chrome.storage.sync, 'get').mockImplementation((keys, answer) => setTimeout(() => read(keys, answer)))
        const icon = vi.spyOn(chrome.action, 'setBadgeText')
        const before = []
        chrome.tabs.create.mockImplementation(() => void before.push(...icon.mock.calls.map(([{ text }]) => text)))
        row().click()
        await vi.waitFor(() => expect(window.close).toHaveBeenCalled())
        expect(before).toEqual([''])
    })
})

// Its link goes by the order they're stored in, by id in Chrome and Edge, and a
// click went by it too: History opened at an older change, with the latest, a row
// above, marked seen as well
describe("a click on followed items' row", () => {
    const unseen = (...ids) => Object.fromEntries(ids.map(id => [id, { c: 1, u: true }]))
    const change = (i, o, g = REMOVED) => ({ i, o, g, n: 0 })
    const removed = { removed_other: unseen('t1_a', 't1_b') }
    const latestStoredLast = { ...removed, changes_other: [change('t1_a', 10), change('t1_b', 20)] }
    it.each([
        ['History at the latest change, stored last', latestStoredLast, 'history.html?at=t1_b'],
        [
            'History at the latest change, stored first',
            { ...removed, changes_other: [change('t1_b', 10), change('t1_a', 20)] },
            'history.html?at=t1_a',
        ],
        [
            'History at a lock later than a removal',
            {
                removed_other: unseen('t1_a'),
                locked_other: unseen('t1_b'),
                changes_other: [change('t1_a', 10), change('t1_b', 20, LOCKED)],
            },
            'history.html?at=t1_b',
        ],
        [
            'the list of them with nothing unseen',
            { removed_other: { t1_a: { c: 1, u: false } }, changes_other: [change('t1_a', 10)] },
            'other.html',
        ],
        ["History at the latest change when it can't read or mark them", latestStoredLast, 'history.html?at=t1_b', unreadable],
        [
            'History at the latest change when all were marked seen since, on another computer',
            latestStoredLast,
            'history.html?at=t1_b',
            undefined,
            sync => Object.values(sync.removed_other).forEach(item => (item.u = false)),
        ],
    ])('opens %s, and the popup closes', async (_, stored, page, fakes, meanwhile = () => {}) => {
        const { document, window, __getSyncStorage } = await openPopup({
            sync: { other_subscriptions: { t1_a: { t: 1 }, t1_b: { t: 1 } }, ...structuredClone(stored) },
            fakes,
        })
        const row = () =>
            Array.from(document.querySelectorAll('a')).find(a => a.firstElementChild?.textContent === 'followed')
        await vi.waitFor(() => expect(row()).toBeTruthy())
        meanwhile(__getSyncStorage())
        row().click()
        await vi.waitFor(() => expect(window.close).toHaveBeenCalled())
        expect(chrome.tabs.create.mock.calls).toEqual([[{ url: chrome.runtime.getURL(`src/${page}`) }]])
    })
})

describe('the test notification', () => {
    const openWithLink = async () => {
        const { document } = await openPopup()
        const link = () =>
            Array.from(document.querySelectorAll('a')).find(a => a.textContent === 'send a test notification')
        await vi.waitFor(() => expect(link()).toBeTruthy())
        return { document, link: link() }
    }

    it('has the id the background knows only to close (background_clicks.test.js)', async () => {
        const { link } = await openWithLink()
        vi.spyOn(chrome.notifications, 'create')
        link.click()
        // After reading what's set to notify, watched people's included (12-19)
        await vi.waitFor(() => expect(chrome.notifications.create).toHaveBeenCalled())
        expect(chrome.notifications.create.mock.calls[0][0]).toMatch(/^reveddit:test\|/)
    })

    // As the options page does (options_words.test.js)
    it.each([
        ['shown', (id, options, callback) => callback(id)],
        [
            'refused by the browser',
            () => {
                throw new Error('no notifications here')
            },
        ],
    ])('says under its link that one %s was sent, and where to look if none shows', async (_, create) => {
        const { document, link } = await openWithLink()
        vi.spyOn(chrome.notifications, 'create').mockImplementation(create)
        const said = () => document.querySelector('[role="status"]')
        expect(said()).toBeNull()
        link.click()
        await vi.waitFor(() => expect(said()).toBeTruthy())
        expect(said().textContent).toBe("Sent. If none shows, notifications may be off in your system's settings.")
        expect(link.parentElement.nextElementSibling).toBe(said())
    })
})

describe('the header', () => {
    // 12-19: all three, as the options page names them, so a click never
    // leaves "match your system" unseen. From it, the look the system isn't
    // showing (dark here, with no system setting to read)
    it('goes through the three themes, its tooltip naming the one in use', async () => {
        const { document, __getLocalStorage } = await openPopup()
        const button = () => document.querySelector('button[aria-label^="Theme: "]')
        await vi.waitFor(() => expect(button()?.getAttribute('title')).toBe('Theme: Match your system'))
        const seen = []
        for (let i = 0; i < 3; i++) {
            button().click()
            await vi.waitFor(() => expect(__getLocalStorage().ui_theme).toBe(['light', 'dark', 'auto'][i]))
            seen.push(button().getAttribute('title'))
        }
        expect(seen).toEqual(['Theme: Light', 'Theme: Dark', 'Theme: Match your system'])
        expect(button().getAttribute('aria-label')).toBe('Theme: Match your system')
    })

    it('opens History and Options from named icons, and the popup closes after either', async () => {
        const { document, window } = await openPopup()
        const icon = name => document.querySelector(`button[aria-label="${name}"]`)
        await vi.waitFor(() => expect(icon('History')).toBeTruthy())
        for (const name of ['History', 'Options']) {
            expect(icon(name).getAttribute('title')).toBe(name)
            expect(icon(name).querySelector('svg')).toBeTruthy()
        }
        // No other button says them: the row of big ones is gone
        const labels = Array.from(document.querySelectorAll('button')).map(button => button.textContent)
        expect(labels).not.toContain('History')
        expect(labels).not.toContain('Options')

        icon('History').click()
        expect(chrome.tabs.create).toHaveBeenCalledWith({ url: chrome.runtime.getURL('src/history.html') })
        expect(window.close).toHaveBeenCalledTimes(1)

        icon('Options').click()
        expect(chrome.runtime.openOptionsPage).toHaveBeenCalledTimes(1)
        expect(window.close).toHaveBeenCalledTimes(2)
    })

    // No count on the icon: the list's row has it (the user, 12-09)
    it('opens the removals page from its own icon while the archive is on, and shows none while it’s off', async () => {
        const NAME = 'Removed posts and comments you read'
        const { document, window, storageChanged } = await openPopup({ local: { personal_archive: { on: true, days: 30 } } })
        const icon = () => document.querySelector(`button[aria-label="${NAME}"]`)
        await vi.waitFor(() => expect(icon()).toBeTruthy())
        expect(icon().getAttribute('title')).toBe(NAME)
        expect(icon().querySelector('svg')).toBeTruthy()
        expect(icon().textContent).toBe('')
        // Beside History
        const icons = Array.from(document.querySelectorAll('button[aria-label]')).map(b => b.getAttribute('aria-label'))
        expect(icons.indexOf(NAME)).toBe(icons.indexOf('History') + 1)
        icon().click()
        expect(chrome.tabs.create).toHaveBeenCalledWith({ url: chrome.runtime.getURL('src/removals.html') })
        expect(window.close).toHaveBeenCalledTimes(1)
        storageChanged({ personal_archive: { newValue: { on: false } } }, 'local')
        await vi.waitFor(() => expect(icon()).toBeNull())
    })

    it('shows no removals icon while the archive was never turned on', async () => {
        const { document } = await openPopup()
        await vi.waitFor(() => expect(document.querySelector('button[aria-label="History"]')).toBeTruthy())
        expect(document.querySelector('button[aria-label="Removed posts and comments you read"]')).toBeNull()
    })

    // The way back to a message dismissed from the card
    it('opens the news page from its icon, and the popup closes', async () => {
        const { document, window } = await openPopup()
        const news = () => document.querySelector('button[aria-label="News"]')
        await vi.waitFor(() => expect(news()).toBeTruthy())
        expect(news().getAttribute('title')).toBe('News')
        expect(news().querySelector('svg')).toBeTruthy()

        news().click()
        expect(chrome.tabs.create).toHaveBeenCalledWith({ url: chrome.runtime.getURL('src/news-page.html') })
        expect(window.close).toHaveBeenCalledTimes(1)
    })
})

// The person whose profile page the popup opened over, watched after the
// popup's own confirmation while the archive is on (the user's ask, 12-09),
// and the removals page's while it's off (Step 4's "Watching"): never the
// person signed in, and never over a private window, a container tab or
// Chrome's incognito copy, whose pages keep nothing
describe('watching the person whose profile is open', () => {
    const PROFILE_URL = 'https://old.reddit.com/user/SomeOne/comments/'
    const watchButton = document =>
        Array.from(document.querySelectorAll('button')).find(button => button.textContent.includes('u/SomeOne'))
    // The row of the person signed in, which shows once the popup knows them
    const userRow = (document, name) =>
        Array.from(document.querySelectorAll('a')).some(a => a.firstElementChild?.textContent === name)
    const removalsWith = query => ({ url: `${chrome.runtime.getURL('src/removals.html')}?${query}` })

    afterEach(() => {
        delete chrome.extension
    })

    it.each([PROFILE_URL, 'https://www.reddit.com/user/SomeOne/', 'https://sh.reddit.com/u/SomeOne/submitted/'])(
        'offers to watch them on %s, and while the archive is off opens the removals page, which says it must be on, and closes',
        async active => {
            const { document, window } = await openPopup({ active, local: { last_logged_in_user: 'Me_Myself' } })
            await vi.waitFor(() => expect(watchButton(document)?.textContent).toBe('Watch u/SomeOne'))
            watchButton(document).click()
            expect(chrome.tabs.create).toHaveBeenCalledWith(removalsWith('watch=SomeOne'))
            expect(window.close).toHaveBeenCalledTimes(1)
        },
    )

    // While the archive is on, known once the removals icon shows
    const ON = { last_logged_in_user: 'Me_Myself', personal_archive: { on: true, days: 30 } }
    const archiveKnownOn = document => document.querySelector('button[aria-label="Removed posts and comments you read"]')
    const confirmation = document => document.querySelector('[role="group"][aria-label="Watch u/SomeOne?"]')
    const buttonIn = (element, label) => Array.from(element.querySelectorAll('button')).find(b => b.textContent === label)
    const askToWatch = async fakes => {
        const opened = await openPopup({ active: PROFILE_URL, local: ON, fakes })
        const { document } = opened
        await vi.waitFor(() => expect(archiveKnownOn(document) && watchButton(document)).toBeTruthy())
        watchButton(document).click()
        await vi.waitFor(() => expect(confirmation(document)).toBeTruthy())
        return opened
    }

    it('asks in the popup while the archive is on, in short, and watches them on its yes, for its tab', async () => {
        const sent = []
        const { document, window } = await askToWatch(archiveAnswering({ 'archive-watch': () => ({ ok: true }) }, sent))
        expect(confirmation(document).textContent).toBe(
            'Watch u/SomeOne?' +
                'Reads their newest posts and comments about 4 times a day, signed in as you or your second account. ' +
                'Kept only in this browser. More about watching ↗' +
                'WatchCancel',
        )
        buttonIn(confirmation(document), 'Cancel').click()
        await vi.waitFor(() => expect(confirmation(document)).toBeNull())
        expect(watchButton(document).textContent).toBe('Watch u/SomeOne')
        expect(sent.filter(m => m.action === 'archive-watch')).toEqual([])
        watchButton(document).click()
        await vi.waitFor(() => expect(confirmation(document)).toBeTruthy())
        buttonIn(confirmation(document), 'Watch').click()
        await vi.waitFor(() =>
            expect(watchButton(document)?.textContent).toBe('You watch u/SomeOne · see their removals'),
        )
        expect(sent.filter(m => m.action === 'archive-watch')).toEqual([
            { action: 'archive-watch', op: 'start', name: 'SomeOne', tabId: 7 },
        ])
        // The popup stays, and opens nothing
        expect(chrome.tabs.create).not.toHaveBeenCalled()
        expect(window.close).not.toHaveBeenCalled()
    })

    it('opens the whole confirmation on the removals page from its link, and closes', async () => {
        const { document, window } = await askToWatch()
        const link = Array.from(confirmation(document).querySelectorAll('a')).find(
            a => a.textContent === 'More about watching ↗',
        )
        expect(link.getAttribute('href')).toBe(removalsWith('watch=SomeOne').url)
        link.click()
        expect(chrome.tabs.create).toHaveBeenCalledWith(removalsWith('watch=SomeOne'))
        expect(window.close).toHaveBeenCalledTimes(1)
    })

    it.each([
        ['they watch the most already', { ok: false, error: 'full' }, 'You watch 10 people, the most at once. Stop watching someone first ↗'],
        ['they’re the person signed in', { ok: false, error: 'me' }, "That's you. Your own posts and comments are on History."],
        ['the background doesn’t answer', undefined, "Watching didn't start. Try again."],
    ])('says why when %s, and offers the watch again', async (_, answer, why) => {
        const { document } = await askToWatch(archiveAnswering({ 'archive-watch': () => answer }))
        buttonIn(confirmation(document), 'Watch').click()
        await vi.waitFor(() => expect(document.body.textContent).toContain(why))
        expect(confirmation(document)).toBeNull()
        expect(watchButton(document).textContent).toBe('Watch u/SomeOne')
        expect(chrome.tabs.create).not.toHaveBeenCalled()
        // Asked again, the reason goes
        watchButton(document).click()
        await vi.waitFor(() => expect(document.body.textContent).not.toContain(why))
    })

    it('opens the removals page, where they stop watching someone, from the reason ten is the most', async () => {
        const { document, window } = await askToWatch(archiveAnswering({ 'archive-watch': () => ({ ok: false, error: 'full' }) }))
        buttonIn(confirmation(document), 'Watch').click()
        const link = () => Array.from(document.querySelectorAll('a')).find(a => a.textContent === 'Stop watching someone first ↗')
        await vi.waitFor(() => expect(link()).toBeDefined())
        link().click()
        expect(chrome.tabs.create).toHaveBeenCalledWith({ url: chrome.runtime.getURL('src/removals.html') })
        expect(window.close).toHaveBeenCalledTimes(1)
    })

    it('opens the removals page’s confirmation when the archive was turned off since the popup opened', async () => {
        const { document, window } = await askToWatch(archiveAnswering({ 'archive-watch': () => ({ ok: false, error: 'off' }) }))
        buttonIn(confirmation(document), 'Watch').click()
        await vi.waitFor(() => expect(chrome.tabs.create).toHaveBeenCalledWith(removalsWith('watch=SomeOne')))
        expect(window.close).toHaveBeenCalledTimes(1)
    })

    it('says they’re watched, in any case, and opens their removals', async () => {
        const { document, window } = await openPopup({
            active: PROFILE_URL,
            local: { last_logged_in_user: 'Me_Myself', archive_watched: [{ name: 'someone', since: 1 }] },
        })
        await vi.waitFor(() =>
            expect(watchButton(document)?.textContent).toBe('You watch u/SomeOne · see their removals'),
        )
        watchButton(document).click()
        expect(chrome.tabs.create).toHaveBeenCalledWith(removalsWith('u=SomeOne'))
        expect(window.close).toHaveBeenCalledTimes(1)
    })

    // A Firefox build's tab of another identity, or Chrome's incognito copy
    const overTab = tab => () => {
        vi.stubGlobal('__BUILT_FOR__', 'firefox')
        const query = chrome.tabs.query
        chrome.tabs.query = (q, callback) => (q.active ? callback([{ url: PROFILE_URL, ...tab }]) : query(q, callback))
    }
    it.each([
        ['the person signed in, in any case', { active: PROFILE_URL, local: { last_logged_in_user: 'someone' } }],
        ['a page that isn’t a profile', { active: POST_URL }],
        ['a profile on another site', { active: 'https://www.reveddit.com/user/SomeOne/' }],
        ['the address of one’s own profile', { active: 'https://www.reddit.com/user/me/' }],
        ['a name Reddit doesn’t give', { active: 'https://www.reddit.com/user/ab/' }],
        ['a Firefox private window', { fakes: overTab({ incognito: true }) }],
        ['a Firefox container tab', { fakes: overTab({ incognito: false, cookieStoreId: 'firefox-container-1' }) }],
        [
            'Chrome’s incognito copy',
            { active: PROFILE_URL, fakes: () => (chrome.extension = { inIncognitoContext: true }) },
        ],
    ])('offers nothing over %s', async (_, popup) => {
        const local = { last_logged_in_user: 'Me_Myself', ...popup.local }
        const { document } = await openPopup({ ...popup, local })
        await vi.waitFor(() => expect(userRow(document, local.last_logged_in_user)).toBe(true))
        await new Promise(resolve => setTimeout(resolve, 20))
        expect(watchButton(document)).toBeUndefined()
        expect(document.body.textContent).not.toMatch(/Watch u\/|You watch/)
    })
})

// The removals page's row (the user's ask, 12-09): the removals found since
// the page last showed them, from the archive, which answers only over a tab
// of this browser's own identity while it's on (rule_archive_identity.test.js)
describe('the removals row', () => {
    const ON = { personal_archive: { on: true, days: 30 } }
    const LABEL = 'removed: watched & read'
    const rowNamed = (document, label) =>
        Array.from(document.querySelectorAll('a')).find(a => a.firstElementChild?.textContent === label)
    const row = document => rowNamed(document, LABEL)
    const pill = document => row(document)?.children[1]
    const counting = (answer, sent) => archiveAnswering({ 'archive-new-removals': () => answer }, sent)

    it('shows the count the archive gives for the tab the popup opened over, under "other", and opens the page', async () => {
        const sent = []
        const { document, window } = await openPopup({ active: POST_URL, local: ON, fakes: counting({ ok: true, count: 3 }, sent) })
        await vi.waitFor(() => expect(pill(document)?.textContent).toBe('3'))
        expect(sent.filter(m => m.action === 'archive-new-removals')).toEqual([{ action: 'archive-new-removals', tabId: 7 }])
        expect(row(document).getAttribute('title')).toBe(
            'Posts and comments that moderators or Reddit removed, of people you watch and that you read, ' +
                "and ones you read that Reddit's pages stopped showing",
        )
        const labels = Array.from(document.querySelectorAll('a')).map(a => a.firstElementChild?.textContent)
        expect(labels.indexOf(LABEL)).toBe(labels.indexOf('followed') + 1)
        row(document).click()
        expect(chrome.tabs.create).toHaveBeenCalledWith({ url: chrome.runtime.getURL('src/removals.html') })
        expect(window.close).toHaveBeenCalledTimes(1)
    })

    it.each([
        [0, true],
        [2, false],
    ])('draws a count of %s as a row with nothing unseen: %s', async (count, same) => {
        const { document } = await openPopup({ active: POST_URL, local: ON, fakes: counting({ ok: true, count }) })
        await vi.waitFor(() => expect(pill(document)?.textContent).toBe(String(count)))
        const otherPill = rowNamed(document, 'followed').children[1]
        expect(otherPill.textContent).toBe('0 / 0')
        expect(pill(document).className === otherPill.className).toBe(same)
    })

    it.each([
        ['while the archive is off', {}, { ok: true, count: 1 }, false],
        ['over a window the archive doesn’t answer, as a private one', ON, { ok: false, private: true }, true],
        ['when the background doesn’t answer', ON, undefined, true],
    ])('shows none %s', async (_, local, answer, asks) => {
        const sent = []
        const { document } = await openPopup({ active: POST_URL, local, fakes: counting(answer, sent) })
        await vi.waitFor(() => expect(rowNamed(document, 'followed')).toBeDefined())
        await new Promise(resolve => setTimeout(resolve, 20))
        expect(row(document)).toBeUndefined()
        expect(sent.some(m => m.action === 'archive-new-removals')).toBe(asks)
    })

    it('shows once the archive is turned on while the popup shows', async () => {
        const { document, storageChanged } = await openPopup({ active: POST_URL, fakes: counting({ ok: true, count: 0 }) })
        await vi.waitFor(() => expect(rowNamed(document, 'followed')).toBeDefined())
        expect(row(document)).toBeUndefined()
        storageChanged({ personal_archive: { newValue: { on: true, days: 30 } } }, 'local')
        await vi.waitFor(() => expect(pill(document)?.textContent).toBe('0'))
    })

    it('counts toward "mark all as seen", which sees them too', async () => {
        const { document, __getLocalStorage } = await openPopup({
            active: POST_URL,
            local: ON,
            fakes: counting({ ok: true, count: 2 }),
        })
        await vi.waitFor(() => expect(pill(document)?.textContent).toBe('2'))
        const markSeen = () => Array.from(document.querySelectorAll('a')).find(a => a.textContent === 'mark all as seen')
        expect(markSeen().getAttribute('aria-disabled')).toBe('false')
        const before = Date.now()
        markSeen().click()
        await vi.waitFor(() => expect(pill(document)?.textContent).toBe('0'))
        expect(__getLocalStorage().archive_removals_seen).toBeGreaterThanOrEqual(before)
        await vi.waitFor(() => expect(markSeen().getAttribute('aria-disabled')).toBe('true'))
    })
})

// News messages as the popup shows them. The cache is what a fetch stored, a
// fresh one, so the popup fetches nothing. The feed's side is in
// news_messages.test.js.
describe('the news message', () => {
    const newsMessage = (id, extra = {}) => ({
        id,
        title: `Title ${id}`,
        body_markdown: `Words of ${id}`,
        published_utc: 1,
        ...extra,
    })
    const newsCache = (...messages) => ({ news_cache: { feed: { messages }, lastFetched: Date.now() } })
    // Not the personal archive's invite, which has its own rows below
    const card = document => document.querySelector(':not(.archive-invite) > button[aria-label="Dismiss"]')?.parentElement
    const title = document => card(document)?.querySelector('h4').textContent
    const dismiss = document => card(document).querySelector('button[aria-label="Dismiss"]').click()
    const PNG = 'data:image/png;base64,iVBORw0KGgo='

    it('opens a link in a new tab, since a plain click on one does nothing in the popup', async () => {
        const body = '[Get it free →](https://twisitter.com)'
        const { document } = await openPopup({ local: newsCache(newsMessage('a', { body_markdown: body })) })
        await vi.waitFor(() => expect(card(document)).toBeTruthy())
        const link = card(document).querySelector('.md-body a')
        expect([link.getAttribute('href'), link.getAttribute('target')]).toEqual(['https://twisitter.com', '_blank'])
    })

    it('shows a higher priority first, then the newest', async () => {
        const local = newsCache(
            newsMessage('new', { published_utc: 9 }),
            newsMessage('old', { published_utc: 1 }),
            newsMessage('first', { published_utc: 5, priority: 3 }),
        )
        const { document } = await openPopup({ local })
        await vi.waitFor(() => expect(title(document)).toBe('Title first'))
    })

    // A second tap on × would otherwise dismiss a message nobody saw
    it('holds the next message until the popup opens again', async () => {
        const local = newsCache(newsMessage('old', { published_utc: 1 }), newsMessage('new', { published_utc: 2 }))
        const first = await openPopup({ local })
        await vi.waitFor(() => expect(title(first.document)).toBe('Title new'))

        dismiss(first.document)
        await vi.waitFor(() => expect(card(first.document)).toBeFalsy())

        const second = await openPopup({ local: first.__getLocalStorage() })
        await vi.waitFor(() => expect(title(second.document)).toBe('Title old'))
    })

    it('shows an icon beside the title', async () => {
        const { document } = await openPopup({ local: newsCache(newsMessage('a', { icon: PNG })) })
        await vi.waitFor(() => expect(card(document)).toBeTruthy())
        expect(card(document).className).toContain('has-icon')
        expect(card(document).querySelector('.icon img').getAttribute('src')).toBe(PNG)
    })

    // People expect a card's title and picture to open it, not only its small link
    it('opens the place its words link to from the title and icon too', async () => {
        const url = "https://example.com/?a=1&b=it's"
        const body = `Words. [Get it free →](${url}), or [here](${url}).`
        const { document } = await openPopup({ local: newsCache(newsMessage('a', { body_markdown: body, icon: PNG })) })
        await vi.waitFor(() => expect(card(document)).toBeTruthy())
        const [icon, title] = ['.icon', 'h4 a'].map(selector => card(document).querySelector(selector))
        for (const link of [icon, title]) {
            expect([link.tagName, link.getAttribute('href'), link.getAttribute('target')]).toEqual(['A', url, '_blank'])
        }
        expect(title.textContent).toBe('Title a')
        // One stop for the keyboard and screen readers, the title
        expect([icon.getAttribute('tabindex'), icon.getAttribute('aria-hidden')]).toEqual(['-1', 'true'])
        expect(title.getAttribute('tabindex')).toBeNull()
    })

    it('leaves the title and icon plain when its words link nowhere, or to more than one place', async () => {
        for (const body of ['Words of a', '[One](https://one.example) and [two](https://two.example)']) {
            const { document } = await openPopup({ local: newsCache(newsMessage('a', { body_markdown: body, icon: PNG })) })
            await vi.waitFor(() => expect(title(document)).toBe('Title a'))
            expect(card(document).querySelector('h4 a, a.icon')).toBeNull()
            expect(card(document).querySelector('.icon img').getAttribute('src')).toBe(PNG)
        }
    })

    it('shows no picture for a message without an icon', async () => {
        const { document } = await openPopup({ local: newsCache(newsMessage('a')) })
        await vi.waitFor(() => expect(card(document)).toBeTruthy())
        expect(card(document).className).not.toContain('has-icon')
        expect(card(document).querySelector('img')).toBeNull()
    })
})

// Checks may be stopped, which matters more than any card
describe('a warning about checks', () => {
    it('comes first, under the status line and above the news', async () => {
        const messages = [{ id: 'a', title: 'Title a', body_markdown: 'Words of a', published_utc: 1 }]
        const local = {
            error_status: 'checks_failing',
            last_logged_in_user: 'someone',
            news_cache: { feed: { messages }, lastFetched: Date.now() },
        }
        const { document } = await openPopup({ local })
        const all = () => Array.from(document.querySelectorAll('*'))
        const warning = () => all().filter(element => element.textContent.startsWith('⚠')).at(-1)
        const news = () => all().find(element => element.tagName === 'H4' && element.textContent === 'Title a')
        await vi.waitFor(() => expect(warning() && news()).toBeTruthy())
        expect(all().indexOf(warning())).toBeLessThan(all().indexOf(news()))
    })

    // While Reddit refuses its usual answers (PLAN-IF-JSON-CLOSES-2026-12.md),
    // the backup's own warnings come first too, and its quiet lines about the
    // profile pages, which aren't warnings, after them
    it.each([
        'own_comments_tab_failing',
        'own_posts_tab_failing',
        'own_item_pages_failing',
        'viewer_pagination_unavailable',
        'viewer_unavailable',
        'viewer_verify_unavailable',
    ])('%s comes first, above the quiet lines about the profile pages', async error_status => {
        const token = 'ab'.repeat(16)
        const local = {
            error_status,
            last_logged_in_user: 'someone',
            own_list_on_pages: { since: 1 },
            viewer_account: { name: 'Second', token, cookies: [], connectedAt: 1 },
            viewer_pages: { token, view: 'pages', since: 1, beyond: { user: 'someone', t: 1 } },
        }
        const { document } = await openPopup({ sync: { options: { interval: 1 } }, local })
        const all = () => Array.from(document.querySelectorAll('*'))
        const startingWith = words =>
            all()
                .filter(element => element.textContent.startsWith(words))
                .at(-1)
        const warning = () => startingWith('⚠')
        const pagesLine = () =>
            startingWith('Your posts and comments are being checked through your Reddit profile page')
        const olderLine = () => startingWith("Some of your older posts and comments aren't being checked right now.")
        await vi.waitFor(() => expect(warning() && pagesLine() && olderLine()).toBeTruthy())
        expect(all().indexOf(warning())).toBeLessThan(all().indexOf(pagesLine()))
        expect(all().indexOf(warning())).toBeLessThan(all().indexOf(olderLine()))
        // Neither quiet line is a warning
        expect(pagesLine().textContent).not.toContain('⚠')
        expect(olderLine().textContent).not.toContain('⚠')
    })
})

// No check goes by a private window's login, so the popup sends people to a normal
// window for that, and opens no login over a private one (the user, 12-29). Chrome's
// and Edge's copy of the extension for those windows checks nothing (page_login.test.js),
// while Firefox's popup asks the normal windows' background
describe('the ways to be checked, over a private window', () => {
    // Firefox gives a page in a private window beside normal ones no background
    const PRIVATE = { inIncognitoContext: true, getBackgroundPage: () => null }
    const NORMAL = { inIncognitoContext: false }
    const LOG_IN = 'Log in to Reddit in a normal window, not a private or incognito one.'
    const LOGGED_OUT = { last_logged_in_user: 'alice', error_status: 'needs_user' }
    const reads = ({ document }, text) => [...document.querySelectorAll('div')].some(div => div.textContent === text)
    const waysIn = ({ document }) =>
        Array.from(document.querySelectorAll('button'))
            .map(button => button.textContent)
            .filter(text => ['Connect', 'Log in to Reddit', 'Check again'].includes(text))
    const over = (built, local, extension = PRIVATE) =>
        openPopup({
            local,
            fakes: () => {
                vi.stubGlobal('__BUILT_FOR__', built)
                chrome.extension = { ...extension }
            },
        })
    const states = [
        [
            'no one known',
            {},
            'Want to know when your own posts and comments are removed, or ones you follow, or ones by people you watch?',
            ['Connect'],
        ],
        [
            'no one signed in',
            LOGGED_OUT,
            "⚠ You don't seem to be logged in to Reddit, so your posts and comments aren't being checked.",
            ['Check again'],
        ],
        [
            'a login Reddit refuses',
            { ...LOGGED_OUT, error_status: 'logged_in_view_unavailable' },
            "⚠ Reddit isn't accepting your login, so your posts and comments aren't being checked.",
            ['Check again'],
        ],
    ]

    it.each(states)('are not offered in Chrome or Edge, only named, with %s', async (_, local, says) => {
        const page = await over('chrome', local)
        await vi.waitFor(() => expect(reads(page, `${says} ${LOG_IN}`)).toBe(true))
        expect(waysIn(page)).toEqual([])
    })

    it.each(states)('are named in Firefox, and offered but for the login, with %s', async (_, local, says, ways) => {
        const page = await over('firefox', local)
        await vi.waitFor(() => expect(reads(page, `${says} ${LOG_IN}`)).toBe(true))
        expect(waysIn(page)).toEqual(ways)
    })

    it.each(states)('are all offered in a normal one, which isn’t named, with %s', async (_, local, says, ways) => {
        for (const built of ['chrome', 'firefox']) {
            const page = await over(built, local, NORMAL)
            await vi.waitFor(() => expect(page.document.body.textContent).toContain(says))
            expect(page.document.body.textContent).not.toContain('normal window')
            expect(waysIn(page)).toEqual(ways[0] === 'Connect' ? ways : ['Log in to Reddit', ...ways])
        }
    })

    // Set to never remember history, Firefox has no other windows, and its background
    // is private with them, so checks go by their login. Nobody is watched there.
    it.each(states)('are all offered where every window is private, with %s', async (_, local, says, ways) => {
        const page = await over('firefox', local, ALL_PRIVATE)
        const words = says.replace(', or ones by people you watch?', '? Log in to Reddit in this browser.')
        await vi.waitFor(() => expect(page.document.body.textContent).toContain(words))
        expect(page.document.body.textContent).not.toMatch(/normal window|people you watch/)
        expect(waysIn(page)).toEqual(ways[0] === 'Connect' ? ways : ['Log in to Reddit', ...ways])
    })

    // Nobody is signed in to Reddit in the normal windows, whatever a private one has
    it.each([
        ['Connect', {}, 'Could not detect user.', 'Could not detect user. Make sure you are logged in to Reddit.'],
        ['Check again', LOGGED_OUT, "⚠ Reddit still isn't showing you as logged in."],
    ])('are named once more in Firefox when a click on %s finds nobody', async (way, local, says, normally = says) => {
        for (const [extension, answer] of [[PRIVATE, `${says} ${LOG_IN}`], [NORMAL, normally], [ALL_PRIVATE, normally]]) {
            const page = await over('firefox', local, extension)
            const button = () => [...page.document.querySelectorAll('button')].find(b => b.textContent === way)
            await vi.waitFor(() => expect(button()).toBeTruthy())
            expect(reads(page, answer)).toBe(false)
            button().click()
            await vi.waitFor(() => expect(reads(page, answer)).toBe(true), { timeout: 3000 })
        }
    })
})

// The personal archive is off until the person turns it on: the popup asks
// once, with one click to turn it on, until it's on, the invite is dismissed,
// or it was turned off again
describe("the personal archive's invite", () => {
    const invite = document => document.querySelector('.archive-invite')
    const button = (document, text) => Array.from(invite(document).querySelectorAll('button')).find(b => b.textContent === text)

    it('asks while the archive is off, and turns it on with one click', async () => {
        const page = await openPopup()
        await vi.waitFor(() => expect(invite(page.document)).toBeTruthy())
        button(page.document, 'Turn it on').click()
        await vi.waitFor(() => expect(page.__getLocalStorage().personal_archive).toMatchObject({ on: true }))
        await vi.waitFor(() => expect(invite(page.document).textContent).toContain("It's on."))
    })

    it('stays away once dismissed, and while the archive is on', async () => {
        const page = await openPopup()
        await vi.waitFor(() => expect(invite(page.document)).toBeTruthy())
        button(page.document, '×').click()
        await vi.waitFor(() => expect(invite(page.document)).toBeNull())
        expect(page.__getLocalStorage().personal_archive?.on).not.toBe(true)
        for (const local of [page.__getLocalStorage(), { personal_archive: { on: true } }]) {
            const again = await openPopup({ local })
            await vi.waitFor(() => expect(again.document.querySelector('h1, h2, button')).toBeTruthy())
            await new Promise(resolve => setTimeout(resolve, 50))
            expect(invite(again.document)).toBeNull()
        }
    })

    it('asks no more once the archive was turned off or cleared, which is an answer too', async () => {
        const page = await openPopup({ local: { personal_archive: { on: false, days: 30, resetAt: Date.now() - 1000 } } })
        await vi.waitFor(() => expect(page.document.querySelector('h1, h2, button')).toBeTruthy())
        await new Promise(resolve => setTimeout(resolve, 50))
        expect(invite(page.document)).toBeNull()
    })
})

// The release that brought the archive has one card, the invite with its
// version, and the invite stays through later versions until it's answered
// (the user, 12-03)
describe("the personal archive's release card", () => {
    const ARCHIVE = {
        version: '0.0.6.0',
        description: 'optional private copies of comments you read, shown after moderators remove them',
    }
    const LATER = { version: '0.0.6.1', description: 'Words of the next version' }
    const headings = document => [...document.querySelectorAll('h4')].map(h => h.textContent)
    const invite = document => document.querySelector('.archive-invite')
    const button = (document, text) => [...invite(document).querySelectorAll('button')].find(b => b.textContent === text)
    // Both reads have answered, so any card would be up by now
    const reopened = async local => {
        const page = await openPopup({ release: ARCHIVE, local })
        await vi.waitFor(() => expect(page.document.querySelector('h1, h2, button')).toBeTruthy())
        await new Promise(resolve => setTimeout(resolve, 50))
        return page
    }

    it('is the invite, with its version, in place of the release card', async () => {
        const { document } = await reopened()
        expect(headings(document)).toEqual(['New in v0.0.6.0: keep a private copy of comments you read?'])
        expect(button(document, 'Turn it on')).toBeTruthy()
    })

    it('answers both by its ×, so neither shows, then or again', async () => {
        const page = await reopened()
        button(page.document, '×').click()
        await vi.waitFor(() => expect(invite(page.document)).toBeNull())
        await new Promise(resolve => setTimeout(resolve, 50))
        expect(headings(page.document)).toEqual([])
        expect(headings((await reopened(page.__getLocalStorage())).document)).toEqual([])
    })

    it('turns it on, which marks the release seen, so the next popup shows neither', async () => {
        const page = await reopened()
        button(page.document, 'Turn it on').click()
        await vi.waitFor(() => expect(invite(page.document).textContent).toContain("It's on."))
        expect(headings(page.document)).toEqual(['New in v0.0.6.0: keep a private copy of comments you read?'])
        expect(headings((await reopened(page.__getLocalStorage())).document)).toEqual([])
    })

    it('is the plain release card while the archive is on, or once the invite was dismissed', async () => {
        for (const local of [{ personal_archive: { on: true } }, { dismissed_archive_invite: true }]) {
            const { document } = await reopened(local)
            expect(headings(document)).toEqual(['v0.0.6.0 released'])
        }
    })

    it('leaves a later release its own card, with the invite below it until it’s answered', async () => {
        const { document } = await openPopup({ release: LATER })
        await vi.waitFor(() => expect(invite(document)).toBeTruthy())
        await new Promise(resolve => setTimeout(resolve, 50))
        expect(headings(document)).toEqual(['v0.0.6.1 released', 'Keep a private copy of posts and comments you read?'])
    })
})

// With nobody signed in to Reddit it still has copies of what one reads to
// offer, so a login is something it can use, not what it needs to start
it('says what a login is for to someone who never signed in here, below the offer of copies', async () => {
    const { document } = await openPopup({ local: { error_status: 'needs_user' } })
    const line =
        'Want to know when your own posts and comments are removed, or ones you follow, or ones by people you watch? Log in to Reddit in this browser.'
    const at = found => [...document.querySelectorAll('*')].findIndex(found)
    const lineAt = () => at(e => e.textContent === line)
    const inviteAt = () => at(e => e.classList?.contains('archive-invite'))
    await vi.waitFor(() => expect(Math.min(lineAt(), inviteAt())).toBeGreaterThan(-1))
    expect(inviteAt()).toBeLessThan(lineAt())
    expect([...document.querySelectorAll('button')].map(b => b.textContent)).toContain('Connect')
    // No warning: nothing of theirs has stopped
    expect(document.body.textContent).not.toContain('⚠')
})

// They may be logged in all the same: Reddit doesn't accept the login, or doesn't answer
it.each([
    ['logged_in_view_unavailable', "⚠ Reddit isn't accepting your login"],
    ['checks_failing', "⚠ Your posts and comments aren't being checked right now"],
])('warns of %s with no account known here', async (error_status, words) => {
    const { document } = await openPopup({ local: { error_status } })
    await vi.waitFor(() => expect(document.body.textContent).toContain(words))
})

// The What's new page is reached from the release card alone, and opening the
// popup takes the icon's NEW off: an update opens no tab (the user, 12-05)
describe("the way to the What's new page", () => {
    const whatsNewLink = document => [...document.querySelectorAll('a')].find(a => a.textContent.startsWith("See what's new"))
    const cardsUp = async document => {
        await vi.waitFor(() => expect(document.querySelector('h4')).toBeTruthy())
        await new Promise(resolve => setTimeout(resolve, 50))
    }

    it("is a link on its release's card, which opens it in a tab", async () => {
        const { document } = await openPopup({
            release: { version: WHATS_NEW_RELEASE, description: 'Words of the release' },
            // The plain card, not the archive's invite in its place
            local: { dismissed_archive_invite: true },
        })
        await cardsUp(document)
        expect(document.querySelector('h4').textContent).toBe(`v${WHATS_NEW_RELEASE} released`)
        expect(whatsNewLink(document).textContent).toBe("See what's new →")
        expect(whatsNewLink(document).getAttribute('href')).toBe(chrome.runtime.getURL('src/whatsnew.html'))
        expect(whatsNewLink(document).getAttribute('target')).toBe('_blank')
    })

    // Which later releases have it is in news.test.js
    describe("on a later release's card", () => {
        const LATER = { version: '99.0.0.2', description: 'Words of the release', previous: '99.0.0.1' }
        const headings = document => [...document.querySelectorAll('h4')].map(h => h.textContent)
        const openCard = async seen => {
            const page = await openPopup({
                release: LATER,
                local: { dismissed_archive_invite: true, ...(seen && { dismissed_release_version: seen }) },
            })
            await cardsUp(page.document)
            expect(headings(page.document)).toEqual(['v99.0.0.2 released'])
            return page
        }

        it("goes to what's new since they last looked, and says when that was", async () => {
            const link = whatsNewLink((await openCard('0.0.6.2')).document)
            expect(link.textContent).toBe("See what's new since you last looked →")
            expect(link.getAttribute('href')).toBe(chrome.runtime.getURL('src/whatsnew.html?since=0.0.6.2'))
        })

        it.each([undefined, 42, 'junk'])("leaves that to the page when it isn't known: %s", async seen => {
            const link = whatsNewLink((await openCard(seen)).document)
            expect(link.textContent).toBe("See what's new →")
            expect(link.getAttribute('href')).toBe(chrome.runtime.getURL('src/whatsnew.html'))
        })

        it("isn't there when that release is all that's new to them", async () => {
            expect(whatsNewLink((await openCard('99.0.0.1')).document)).toBeUndefined()
        })

        it("isn't needed once the card is closed with its ×, which is a look too", async () => {
            const page = await openCard('0.0.6.2')
            ;[...page.document.querySelectorAll('button')].find(b => b.textContent === '×').click()
            await vi.waitFor(() => expect(headings(page.document)).toEqual([]))
            const local = page.__getLocalStorage()
            expect(local.dismissed_release_version).toBe('99.0.0.2')
            const next = await openPopup({ release: LATER, local })
            await vi.waitFor(() => expect(next.document.querySelector('h1, h2, button')).toBeTruthy())
            await new Promise(resolve => setTimeout(resolve, 50))
            expect(headings(next.document)).toEqual([])
        })
    })

    it("takes the icon's NEW off as it opens", async () => {
        const page = await openPopup({ local: { new_badge: true } })
        await vi.waitFor(() => expect(page.__getLocalStorage()).not.toHaveProperty('new_badge'))
    })
})

// The update notice as the popup shows it, from a fresh fetch's cache, so the
// popup fetches nothing. Its words are in update_notice.test.js.
describe('the update notice', () => {
    const DAY = 24 * 60 * 60 * 1000
    const feedFrom = published => ({
        news_cache: {
            feed: { messages: [], latest_version: '0.0.5.40', latest_version_published_utc: published },
            lastFetched: Date.now(),
        },
    })
    // installType: how this copy was installed, as management.getSelf says
    const installed = installType => () => {
        chrome.runtime.getManifest = () => ({ version: '0.0.5.39' })
        chrome.runtime.requestUpdateCheck = vi.fn()
        chrome.management = { getSelf: vi.fn(callback => callback({ installType })) }
    }
    const notice = document =>
        [...document.querySelectorAll('h4')].find(h => h.textContent.startsWith('Update available'))?.parentElement
    // The popup has asked how it was installed, so a notice would be up by now
    const settled = async () => {
        await vi.waitFor(() => expect(chrome.management.getSelf).toHaveBeenCalled())
        await new Promise(resolve => setTimeout(resolve, 50))
    }

    afterEach(() => {
        delete chrome.management
        delete chrome.runtime.getManifest
        delete chrome.runtime.requestUpdateCheck
    })

    it('tells a copy loaded from a folder of a newer version at once, with the GitHub release, and asks no store', async () => {
        const { document } = await openPopup({ local: feedFrom(Date.now()), fakes: installed('development') })
        await vi.waitFor(() => expect(notice(document)).toBeTruthy())
        expect(notice(document).querySelector('h4').textContent).toBe('Update available: v0.0.5.40')
        expect(notice(document).textContent).toContain('loaded from a folder')
        expect(notice(document).querySelector('a').getAttribute('href')).toBe(releaseUrl('0.0.5.40'))
        expect(chrome.runtime.requestUpdateCheck).not.toHaveBeenCalled()
    })

    it("leaves a store's install alone while its update may still be rolling out", async () => {
        const { document } = await openPopup({ local: feedFrom(Date.now()), fakes: installed('normal') })
        await settled()
        expect(notice(document)).toBeUndefined()
        expect(chrome.runtime.requestUpdateCheck).not.toHaveBeenCalled()
    })

    it("gives a store's install still behind after the grace window the store's steps, and asks the browser to update", async () => {
        const { document } = await openPopup({ local: feedFrom(Date.now() - 6 * DAY), fakes: installed('normal') })
        await vi.waitFor(() => expect(notice(document)).toBeTruthy())
        expect(notice(document).textContent).toContain("Your browser hasn't installed it yet")
        expect(chrome.runtime.requestUpdateCheck).toHaveBeenCalledTimes(1)
    })

    it('stays away for a version whose notice was dismissed', async () => {
        const local = { ...feedFrom(Date.now()), dismissed_update_notice_version: '0.0.5.40' }
        const { document } = await openPopup({ local, fakes: installed('development') })
        await settled()
        expect(notice(document)).toBeUndefined()
    })
})

// Steps 5 and 7 of PLAN-IF-JSON-CLOSES-2026-12.md: while Reddit refuses the
// person's own list as JSON, one quiet line says the checks go through their
// profile page and how often new ones are picked up, with no warning and no
// badge; its info icon says what that costs and offers the faster choice
// (decisions 5 and 7, 12-19)
describe('the line while your posts and comments are checked through your profile page', () => {
    const LINE =
        "Your posts and comments are being checked through your Reddit profile page, because Reddit isn't answering the usual way."
    const ON_PAGES = { own_list_on_pages: { since: 1 }, last_logged_in_user: 'someone' }
    // The innermost element whose words start with the line's
    const line = document =>
        [...document.querySelectorAll('div')].filter(div => div.textContent.startsWith(LINE)).at(-1)
    const info = document => line(document)?.querySelector('button')
    const open = async (options, local = ON_PAGES) => {
        const page = await openPopup({ sync: { options: { interval: 1, ...options } }, local })
        await vi.waitFor(() => expect(line(page.document)).toBeTruthy())
        return page
    }

    it('says how often new ones are picked up, about every 5 minutes by default, with no warning', async () => {
        const { document } = await open({})
        expect(line(document).textContent).toBe(`${LINE} New ones are picked up about every 5 minutes. ⓘ`)
        expect((await warningIn(document)).text).toBeUndefined()
        expect(document.body.textContent).not.toMatch(/JSON|API|HTML|—/)
    })

    it('its info says what the pace costs a removal right after posting, offers every check, and what that costs', async () => {
        const { document, window, __getSyncStorage, __getLocalStorage } = await open({})
        expect(info(document).getAttribute('aria-expanded')).toBe('false')
        // Its hover gives the words that say what the pace means
        expect(info(document).getAttribute('title')).toBe(
            'Removals of posts and comments already picked up are still noticed at every check. ' +
                'New ones are picked up about every 5 minutes, so a removal right after you post can take up to about 6 minutes to show.',
        )
        info(document).click()
        await vi.waitFor(() => expect(info(document).getAttribute('aria-expanded')).toBe('true'))
        const text = line(document).textContent
        expect(text).toContain('a removal right after you post can take up to about 6 minutes to show')
        expect(text).toContain('Pick up new ones within a check or two')
        expect(text).toContain(
            'Picking up new ones within a check or two reads more from Reddit, as many pages a check as before Reddit stopped ' +
                'answering the usual way, and downloads about 290 MB a day instead of about 58 MB.',
        )
        expect(text).not.toMatch(/JSON|API|HTML|—/)
        // Chosen here, kept in this browser, and the synced options left to the options page
        const box = line(document).querySelector('input[type="checkbox"]')
        expect(box.checked).toBe(false)
        // A tick, as a browser makes one: the box checked, then its click
        box.checked = true
        box.dispatchEvent(new window.Event('click', { bubbles: true }))
        await vi.waitFor(() => expect(__getLocalStorage().own_pages_every_check).toBe(true))
        expect(__getSyncStorage().options).toEqual({ interval: 1 })
        await vi.waitFor(() => expect(line(document).textContent).toContain('New ones are picked up within a check or two.'))
    })

    it('changes the box at once, before the browser has written it', async () => {
        let written
        const { document, window, __getLocalStorage } = await openPopup({
            sync: { options: { interval: 1 } },
            local: ON_PAGES,
            fakes: async () => {
                const { default: browser } = await import('../mocks/webextension-polyfill.js')
                const set = browser.storage.local.set.bind(browser.storage.local)
                browser.storage.local.set = values => new Promise(resolve => (written = () => resolve(set(values))))
            },
        })
        await vi.waitFor(() => expect(line(document)).toBeTruthy())
        info(document).click()
        await vi.waitFor(() => expect(line(document).querySelector('input[type="checkbox"]')).toBeTruthy())
        const box = () => line(document).querySelector('input[type="checkbox"]')
        box().checked = true
        box().dispatchEvent(new window.Event('click', { bubbles: true }))
        await vi.waitFor(() => expect(written).toBeTypeOf('function'))
        expect(box().checked).toBe(true)
        expect(line(document).textContent).toContain('New ones are picked up within a check or two.')
        written()
        await vi.waitFor(() => expect(__getLocalStorage().own_pages_every_check).toBe(true))
        expect(box().checked).toBe(true)
    })

    it('changes the box at once, and back where the browser refuses the write', async () => {
        const { document, window, __getLocalStorage } = await openPopup({
            sync: { options: { interval: 1 } },
            local: ON_PAGES,
            fakes: async () => {
                const { default: browser } = await import('../mocks/webextension-polyfill.js')
                browser.storage.local.set = async () => {
                    throw new Error('QUOTA_BYTES quota exceeded')
                }
            },
        })
        await vi.waitFor(() => expect(line(document)).toBeTruthy())
        info(document).click()
        await vi.waitFor(() => expect(line(document).querySelector('input[type="checkbox"]')).toBeTruthy())
        const box = () => line(document).querySelector('input[type="checkbox"]')
        box().checked = true
        box().dispatchEvent(new window.Event('click', { bubbles: true }))
        await vi.waitFor(() => expect(box().checked).toBe(false))
        expect(line(document).textContent).toContain('New ones are picked up about every 5 minutes.')
        expect(__getLocalStorage().own_pages_every_check).toBeUndefined()
    })

    it('says within a check or two once that is chosen, with its cost at the interval chosen', async () => {
        const { document } = await open({ interval: 2 }, { ...ON_PAGES, own_pages_every_check: true })
        expect(line(document).textContent).toContain('New ones are picked up within a check or two.')
        info(document).click()
        await vi.waitFor(() =>
            expect(line(document).textContent).toContain('new ones are picked up within a check or two'),
        )
        // Checks 2 minutes apart: every check against every 6 minutes
        expect(line(document).textContent).toContain('downloads about 140 MB a day instead of about 48 MB')
        expect(line(document).querySelector('input[type="checkbox"]').checked).toBe(true)
    })

    // One kind can wait a check past its refresh while the other's comes
    // first (review 2's M5), so the longest a new one waits is a check more
    it('at checks 2 minutes apart, says about every 6 minutes, and up to about 8 for a removal right after posting', async () => {
        const { document } = await open({ interval: 2 })
        expect(line(document).textContent).toContain('New ones are picked up about every 6 minutes.')
        expect(info(document).getAttribute('title')).toContain(
            'New ones are picked up about every 6 minutes, so a removal right after you post can take up to about 8 minutes to show.',
        )
    })

    it('says within a check or two, with no choice, when checks are 5 minutes or more apart', async () => {
        const { document } = await open({ interval: 5 })
        expect(line(document).textContent).toContain('New ones are picked up within a check or two.')
        info(document).click()
        await vi.waitFor(() =>
            expect(line(document).textContent).toContain(
                'Your checks are 5 minutes or more apart, so new posts and comments are picked up within a check or two.',
            ),
        )
        expect(line(document).querySelector('input')).toBeNull()
    })

    it('follows a choice made on the options page while open, and takes none from the synced options', async () => {
        // An option of that name in the synced options, where a draft before kept it, chooses nothing
        const { document, storageChanged } = await open({ own_pages_every_check: true })
        expect(line(document).textContent).toContain('New ones are picked up about every 5 minutes.')
        storageChanged({ own_pages_every_check: { newValue: true } }, 'local')
        await vi.waitFor(() => expect(line(document).textContent).toContain('New ones are picked up within a check or two.'))
        storageChanged({ own_pages_every_check: { oldValue: true } }, 'local')
        await vi.waitFor(() => expect(line(document).textContent).toContain('New ones are picked up about every 5 minutes.'))
    })

    // One of the two tabs keeps failing: the warning above says its new ones aren't picked up
    it.each(['own_comments_tab_failing', 'own_posts_tab_failing'])(
        'says nothing of how often new ones are picked up under %s, and follows it while open',
        async status => {
            const { document, storageChanged } = await open({}, { ...ON_PAGES, error_status: status })
            await vi.waitFor(async () => expect((await warningIn(document)).text).toContain("aren't being picked up"))
            expect(line(document).textContent).toBe(LINE)
            storageChanged({ error_status: { oldValue: status } }, 'local')
            await vi.waitFor(() =>
                expect(line(document).textContent).toBe(`${LINE} New ones are picked up about every 5 minutes. ⓘ`),
            )
            storageChanged({ error_status: { newValue: status } }, 'local')
            await vi.waitFor(() => expect(line(document).textContent).toBe(LINE))
            // Another warning leaves it
            storageChanged({ error_status: { newValue: 'absent_verify_unavailable' } }, 'local')
            await vi.waitFor(() => expect(line(document).textContent).toContain('New ones are picked up about every 5 minutes.'))
        },
    )

    it("says how often new ones are picked up while only older ones' own pages fail", async () => {
        const { document } = await open({}, { ...ON_PAGES, error_status: 'own_item_pages_failing' })
        await vi.waitFor(async () => expect((await warningIn(document)).text).toContain('The rest is still checked.'))
        expect(line(document).textContent).toBe(`${LINE} New ones are picked up about every 5 minutes. ⓘ`)
    })

    it('shows no line while the list comes as before, and follows a switch while open', async () => {
        const { document, storageChanged } = await openPopup({
            sync: { options: { interval: 1 } },
            local: { last_logged_in_user: 'someone' },
        })
        await vi.waitFor(() => expect(document.body.textContent).toContain('mark all as seen'))
        expect(line(document)).toBeUndefined()
        storageChanged({ own_list_on_pages: { newValue: { since: 2 } } }, 'local')
        await vi.waitFor(() => expect(line(document)).toBeTruthy())
        storageChanged({ own_list_on_pages: { oldValue: { since: 2 } } }, 'local')
        await vi.waitFor(() => expect(line(document)).toBeUndefined())
    })
})

// The status line under the brand (diag-status.ts): a ⚠ from the first check
// that read none of the person's items, with words for its hover and screen
// readers (the owner, 12-19)
describe('the status line', () => {
    // The popup's own clock: the time, and the day when it isn't today
    const noon = Date.now()
    const time = ms => {
        const at = new Date(ms)
        const clock = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
        return at.toDateString() === new Date().toDateString()
            ? clock
            : `${at.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${clock}`
    }
    const answering = status => () => {
        chrome.runtime.sendMessage = (message, callback) =>
            message?.action === 'get-diag-status' ? callback?.(status) : callback?.()
    }
    const statusLine = document =>
        [...document.querySelectorAll('span')].find(span => /^(⚠ )?(last check|checks failing)/.test(span.textContent))

    it('puts a ⚠ before the last check that read your posts and comments, with what it means', async () => {
        const earlier = noon - 3 * 3600 * 1000
        const { document } = await openPopup({
            fakes: answering({ lastCheck: noon / 1000, itemsCheckedAt: earlier, itemsFailingSince: earlier + 60000 }),
        })
        await vi.waitFor(() => expect(statusLine(document)).toBeTruthy())
        const words = `Checks since ${time(earlier)} couldn't read your posts and comments. The extension keeps trying.`
        expect(statusLine(document).textContent).toBe(`⚠ last check ${time(earlier)}`)
        expect(statusLine(document).getAttribute('title')).toBe(words)
        expect(statusLine(document).querySelector('[role="img"]').getAttribute('aria-label')).toBe(words)
    })

    it('has no ⚠ while checks read them', async () => {
        const { document } = await openPopup({ fakes: answering({ lastCheck: noon / 1000, itemsCheckedAt: noon }) })
        await vi.waitFor(() => expect(statusLine(document)).toBeTruthy())
        expect(statusLine(document).textContent).toBe(`last check ${time(noon)}`)
        expect(statusLine(document).hasAttribute('title')).toBe(false)
        expect(statusLine(document).querySelector('[role="img"]')).toBeNull()
    })
})

// While Reddit refuses the second account's usual way and it checks through
// the person's profile pages, it reads three pages a tab. Decision 2 (the
// owner, 12-19): a warning when Reddit keeps refusing it those pages, as the
// logged-out view's on a profile's older pages, with connecting it again as
// the advice. Decisions 4 and 6: a plain line, no warning, when the person
// has posts or comments older than those pages reach, with a button that has
// those checked too, in turns, kept in this browser.
describe("the second account's reads of your profile pages", () => {
    const TOKEN = 'ab'.repeat(16)
    const viewer_account = { name: 'Second', token: TOKEN, cookies: [], connectedAt: 1 }
    const OFF = "Some of your older posts and comments aren't being checked right now."
    const ON = 'Your older posts and comments are checked too, less often than newer ones.'
    const reading = (changes = {}) => ({
        token: TOKEN,
        view: 'pages',
        since: 1,
        beyond: { user: 'someone', t: 1 },
        ...changes,
    })
    const base = { last_logged_in_user: 'Someone', viewer_account }
    // The innermost element whose words start with the line's, either way
    const line = document =>
        [...document.querySelectorAll('div')]
            .filter(div => div.textContent.startsWith(OFF) || div.textContent.startsWith(ON))
            .at(-1)
    const button = document => line(document)?.querySelector('button')
    const shown = async (local, more = {}) => {
        const page = await openPopup({ local: { ...base, ...local }, ...more })
        await vi.waitFor(() => expect(line(page.document)).toBeTruthy())
        return page
    }

    it('warns as Reddit keeps refusing it the older pages, with connecting it again as the advice', async () => {
        const { document } = await openPopup({
            local: { ...base, error_status: 'viewer_pagination_unavailable', viewer_pages: reading() },
        })
        await vi.waitFor(async () =>
            expect((await warningIn(document)).text).toBe(
                "⚠ Reddit isn't letting your second account read the older pages of your profile, so removals of your " +
                    "older posts and comments can't be checked right now. If it keeps up, connect the second account again.",
            ),
        )
        expect((await warningIn(document)).buttons).toEqual([['Connect it again', 'primary']])
        expect((await warningIn(document)).text).not.toMatch(/JSON|API|HTML|—/)
        // To the options page's second-account section
        const connect = [...document.querySelectorAll('button')].find(b => b.textContent === 'Connect it again')
        connect.click()
        expect(chrome.tabs.create).toHaveBeenCalledWith({
            url: expect.stringContaining('src/options.html#second-account'),
        })
    })

    it("says plainly, with no warning, when older ones past what it reads aren't checked, and offers to check them too", async () => {
        const { document } = await shown({ viewer_pages: reading() })
        expect(line(document).textContent).toBe(`${OFF}Check older ones too`)
        expect(button(document).textContent).toBe('Check older ones too')
        expect(line(document).textContent).not.toContain('⚠')
        expect((await warningIn(document)).text).toBeUndefined()
        expect(line(document).textContent).not.toMatch(/JSON|API|HTML|—/)
    })

    it('its button chooses it in this browser, the line saying so, and a second click stops it', async () => {
        const { document, __getLocalStorage, __getSyncStorage } = await shown({ viewer_pages: reading() })
        button(document).click()
        await vi.waitFor(() => expect(__getLocalStorage().viewer_pages_older_too).toBe(true))
        await vi.waitFor(() => expect(line(document).textContent).toBe(`${ON}Stop checking older ones`))
        expect(__getSyncStorage().options || {}).not.toHaveProperty('viewer_pages_older_too')
        button(document).click()
        await vi.waitFor(() => expect(__getLocalStorage().viewer_pages_older_too).toBe(false))
        await vi.waitFor(() => expect(line(document).textContent).toBe(`${OFF}Check older ones too`))
    })

    it('shows what was chosen, and changes back where the browser refuses the write', async () => {
        const chosen = await shown({ viewer_pages: reading(), viewer_pages_older_too: true })
        expect(line(chosen.document).textContent).toBe(`${ON}Stop checking older ones`)
        let refuse
        const refused = await shown(
            { viewer_pages: reading() },
            {
                fakes: async () => {
                    const { default: browser } = await import('../mocks/webextension-polyfill.js')
                    const set = browser.storage.local.set.bind(browser.storage.local)
                    // The choice's write held till the test refuses it, the others as usual
                    browser.storage.local.set = values =>
                        'viewer_pages_older_too' in values
                            ? new Promise((_, reject) => {
                                  refuse = () => reject(new Error('QUOTA_BYTES quota exceeded'))
                              })
                            : set(values)
                },
            },
        )
        button(refused.document).click()
        // At once, before the browser answers
        await vi.waitFor(() => expect(line(refused.document).textContent).toBe(`${ON}Stop checking older ones`))
        expect(refuse).toBeTypeOf('function')
        refuse()
        await vi.waitFor(() => expect(line(refused.document).textContent).toBe(`${OFF}Check older ones too`))
        expect(refused.__getLocalStorage().viewer_pages_older_too).toBeUndefined()
    })

    it.each([
        ['no second account connected', { viewer_account: undefined, viewer_pages: reading() }],
        ["another account's reads", { viewer_pages: reading({ token: 'cd'.repeat(16) }) }],
        ['its usual way back', { viewer_pages: reading({ view: 'json' }) }],
        ['every item asked about within the pages it reads', { viewer_pages: reading({ beyond: undefined }) }],
        ["another person's items past them", { viewer_pages: reading({ beyond: { user: 'other', t: 1 } }) }],
    ])('shows no line with %s', async (_, local) => {
        const { document } = await openPopup({ local: { ...base, ...local } })
        await vi.waitFor(() => expect(document.body.textContent).toContain('mark all as seen'))
        expect(line(document)).toBeUndefined()
    })

    it('follows its reads and the options page while open', async () => {
        const { document, storageChanged } = await openPopup({ local: base })
        await vi.waitFor(() => expect(document.body.textContent).toContain('mark all as seen'))
        expect(line(document)).toBeUndefined()
        storageChanged({ viewer_pages: { newValue: reading() } }, 'local')
        await vi.waitFor(() => expect(line(document).textContent).toBe(`${OFF}Check older ones too`))
        storageChanged({ viewer_pages_older_too: { newValue: true } }, 'local')
        await vi.waitFor(() => expect(line(document).textContent).toBe(`${ON}Stop checking older ones`))
        storageChanged({ viewer_pages: { newValue: reading({ view: 'json' }) } }, 'local')
        await vi.waitFor(() => expect(line(document)).toBeUndefined())
    })
})
