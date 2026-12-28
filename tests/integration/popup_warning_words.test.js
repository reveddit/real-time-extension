// The words of every warning the popup can show (popup-notices.tsx): plain,
// as all words for people are, with no em-dash and no technical term. So are
// the quiet lines it shows while Reddit isn't answering the usual way.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import {
    ErrorNotice,
    OlderPagesNotice,
    OwnPagesNotice,
    SigningInNotice,
    WARNING_STATUSES,
} from '../../src/src/popup-notices'
import {
    OLDER_LINE_OFF,
    OLDER_LINE_ON,
    OLDER_TOO_HINT,
    OLDER_TOO_OFF_BUTTON,
    OLDER_TOO_ON_BUTTON,
    OWN_PAGES_LINE,
    ownPagesPaceText,
    refreshWords,
} from '../../src/src/own-pages-pace'

// An element's words alone, without the markup around them
const wordsOf = element =>
    renderToStaticMarkup(element)
        // The styles that come inline with it, then its tags
        .replace(/<style[^>]*>[\s\S]*?<\/style>/g, ' ')
        .replace(/<[^>]*>/g, ' ')
const shown = (errorStatus, props) =>
    wordsOf(
        createElement(ErrorNotice, {
            errorStatus,
            viewerName: '',
            currentUser: 'alice',
            wwwTabOpen: false,
            wwwTabFailures: 0,
            reconnectSuccess: null,
            reconnecting: false,
            onReconnect() {},
            ...props,
        }),
    )
// A term people needn't know, or a status code like 403
const TECHNICAL = /\b(HTTP|JSON|API|HTML)\b|\b[1-5]\d\d\b/

// Without a www.reddit.com tab and with one, after the tab's checks, while
// Reddit is signed in to the second account, and after a failed reconnect
const WAYS = [
    {},
    { wwwTabOpen: true },
    { wwwTabOpen: true, wwwTabFailures: 3 },
    { viewerName: 'alice' },
    { reconnectSuccess: false },
]
// With the two the popup words apart from its list
const STATUSES = [...new Set([...WARNING_STATUSES, 'logged_in_view_unavailable', 'needs_user'])]

describe("the popup's warnings", () => {
    it('are all here', () => expect(WARNING_STATUSES.length).toBeGreaterThan(10))

    it.each(STATUSES)('%s holds no em-dash and no technical term', status => {
        for (const way of WAYS) {
            const words = shown(status, way)
            expect(words).toContain('⚠')
            expect(words, JSON.stringify(way)).not.toContain('—')
            expect(words, JSON.stringify(way)).not.toMatch(TECHNICAL)
        }
    })

    it('while a second account signs in holds none either', () => {
        const words = wordsOf(createElement(SigningInNotice))
        expect(words).toContain('⚠')
        expect(words).not.toContain('—')
        expect(words).not.toMatch(TECHNICAL)
    })

    // The owner's pick (12-25)
    it('for an account others can’t see says so, since when, and what to do', () => {
        const words = since =>
            shown('profile_publicly_empty', { isHidden: true, hiddenSince: since }).replace(/\s+/g, ' ')
        const thisYear = new Date().getFullYear()
        expect(words(new Date(thisYear, 11, 23, 9).getTime()).trim()).toBe(
            'Only you can see your account Reddit hides your profile, posts and comments from everyone else, most ' +
                'likely with a shadowban. Reddit doesn&#x27;t tell people about those. Appeal to Reddit What does ' +
                'this mean? Noticed on December 23. Removal alerts are paused until it ends.',
        )
        expect(words(new Date(thisYear - 1, 11, 23, 9).getTime())).toContain(`Noticed on December 23, ${thisYear - 1}.`)
        // A warning kept from before the update, until the next check
        expect(words(undefined)).toContain('What does this mean? Removal alerts are paused until it ends.')
        expect(words(undefined)).not.toMatch(TECHNICAL)
        expect(words(undefined)).not.toContain('—')
    })

    it('for one that may be suspended, as Reddit doesn’t say, tells how to know', () => {
        const words = shown('profile_publicly_empty', { isHidden: true, isUnsure: true }).replace(/\s+/g, ' ')
        expect(words.trim()).toBe(
            'Only you can see your account Others can&#x27;t see your profile. Unless Reddit told you that it ' +
                'suspended your account, that&#x27;s most likely a shadowban. Reddit doesn&#x27;t tell people about ' +
                'those. Appeal to Reddit What does this mean? Removal alerts are paused until it ends.',
        )
    })

    // The owner's pick (12-27)
    it('for one Reddit suspended says that, and nothing of a shadowban', () => {
        const words = since =>
            shown('profile_publicly_empty', { isHidden: true, isSuspended: true, hiddenSince: since })
                .replace(/\s+/g, ' ')
                .trim()
        expect(words(new Date(new Date().getFullYear(), 11, 27, 9).getTime())).toBe(
            'Reddit suspended your account Others can&#x27;t see your profile while it&#x27;s suspended, and ' +
                'your posts and comments may be hidden too. Reddit sends a message that says why. ' +
                'Appeal to Reddit Noticed on December 27. Removal alerts are paused until it ends.',
        )
    })

    // Moderators' removals can empty a profile that anyone can still open, and
    // so can what Reddit leaves off one it shows someone signed out
    it('for a profile with nothing on it says only that, and each reason it can have', () => {
        const words = shown('profile_publicly_empty', {}).replace(/\s+/g, ' ').trim()
        expect(words).toBe(
            '⚠ Your profile appears empty to logged-out users. That can mean a shadowban, or that everything on it ' +
                'was removed, or is NSFW, quarantined or in private subreddits. Removal alerts are paused. ' +
                'You can appeal a shadowban at reddit.com/appeals.',
        )
    })

    it('of a hidden account doesn’t take another warning’s place', () => {
        for (const status of STATUSES.filter(status => status !== 'profile_publicly_empty'))
            expect(shown(status, { isHidden: true }), status).toBe(shown(status, {}))
    })

    it('would catch the term the blocked-request warning had', () => {
        expect("⚠ Reddit blocked the extension's last request (HTTP 403). It keeps retrying.").toMatch(TECHNICAL)
    })

    // The backup's (PLAN-IF-JSON-CLOSES-2026-12.md): one of the person's own
    // profile tabs failing, their items' own pages, and the second account
    // refused its older pages
    it.each([
        'own_comments_tab_failing',
        'own_posts_tab_failing',
        'own_item_pages_failing',
        'viewer_pagination_unavailable',
    ])('%s is among them, so held to the same words', status => expect(STATUSES).toContain(status))
})

// While Reddit isn't answering the usual way, the popup's quiet lines say how
// the checks go on through the profile pages (popup-notices.tsx
// OwnPagesNotice, OlderPagesNotice), with the words the options page's two
// choices use too (own-pages-pace.ts). They aren't warnings, so no ⚠. A day's
// download in MB is no status code.
describe("the popup's quiet lines about the profile pages", () => {
    const AMOUNT = /\b\d+ MB\b/g
    const plain = text => {
        expect(text).not.toContain('⚠')
        expect(text).not.toContain('—')
        expect(text.replace(AMOUNT, ' ')).not.toMatch(TECHNICAL)
    }

    it.each([1, 2, 3, 4, 5, 10].flatMap(interval => [false, true].map(everyCheck => [interval, everyCheck])))(
        'at checks %i minutes apart, a check every time chosen %s: plain, with no ⚠',
        (interval, everyCheck) => {
            const options = { interval }
            const pace = ownPagesPaceText(options, everyCheck)
            plain(wordsOf(createElement(OwnPagesNotice, { options, everyCheck, onEveryCheck() {} })))
            for (const text of [OWN_PAGES_LINE, refreshWords(options, everyCheck), pace.now, pace.cost || ''])
                plain(text)
        },
    )

    it('the line on older ones, either way, and the choice it offers: plain, with no ⚠', () => {
        for (const olderToo of [false, true])
            plain(wordsOf(createElement(OlderPagesNotice, { olderToo, onOlderToo() {} })))
        for (const text of [OLDER_LINE_OFF, OLDER_LINE_ON, OLDER_TOO_ON_BUTTON, OLDER_TOO_OFF_BUTTON, OLDER_TOO_HINT]) {
            plain(text)
        }
    })

    it("would catch a status code, though not a day's download", () => {
        expect('and downloads about 290 MB a day instead of about 58 MB.'.replace(AMOUNT, ' ')).not.toMatch(TECHNICAL)
        expect('Reddit refused the page (403).'.replace(AMOUNT, ' ')).toMatch(TECHNICAL)
    })
})
