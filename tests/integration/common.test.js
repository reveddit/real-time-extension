// Integration tests for common.js utility functions.
// These test pure logic with no browser dependency.

// Install chrome global BEFORE any source import that references __BUILT_FOR__
import '../mocks/chrome-api.js'

import { describe, it, expect, vi } from 'vitest'
import browserMock, { __resetStorage, __getSyncStorage, __getLocalStorage } from '../mocks/webextension-polyfill.js'
import {
    getFullIDsFromPath,
    getFullIDsFromURL,
    goToOptions,
    reformatRedditText,
    isRemovedItem,
    isRemovedComment,
    isRemovedPost,
    isRemovedByCategory,
    isPlaceholderText,
    isUserDeletedComment,
    isUserDeletedPost,
    isComment,
    trimDict_by_numberValuedAttribute,
    getPrettyTimeLength,
    ItemForStorage,
    ChangeForStorage,
    LocalStorageItem,
    feedbackFormLink,
    FEEDBACK_FORM,
} from '../../src/src/common.ts'
import {
    getTestNotificationMessage,
    sendTestNotification,
    updateBadgeUnseenCount,
    getObjectNamesForThing,
    NEW_BADGE,
    clearNewBadge,
    setWarningBadge,
} from '../../src/src/storage.ts'
import {
    recordOwnItemPagesOutcome,
    recordOwnTabOutcome,
    recordViewerOutcome,
    recordViewerPaginationOutcome,
    recordViewerThreadOutcome,
} from '../../src/src/lookup-status.ts'

describe('getFullIDsFromPath', () => {
    it('extracts post ID from a subreddit post URL', () => {
        const [postID, commentID, user, subreddit] = getFullIDsFromPath('/r/politics/comments/abc123/some_title/')
        expect(postID).toBe('t3_abc123')
        expect(commentID).toBeUndefined()
        expect(user).toBeUndefined()
        expect(subreddit).toBe('politics')
    })

    it('extracts both post and comment IDs', () => {
        const [postID, commentID, user] = getFullIDsFromPath('/r/test/comments/abc123/title/def456')
        expect(postID).toBe('t3_abc123')
        expect(commentID).toBe('t1_def456')
    })

    it('extracts user from user page URL', () => {
        const [postID, commentID, user] = getFullIDsFromPath('/user/someuser/')
        expect(user).toBe('someuser')
        expect(postID).toBeUndefined()
        expect(commentID).toBeUndefined()
    })

    it('extracts user from /u/ URL', () => {
        const [, , user] = getFullIDsFromPath('/u/testuser')
        expect(user).toBe('testuser')
    })

    it('extracts user from /y/ URL', () => {
        const [, , user] = getFullIDsFromPath('/y/testuser')
        expect(user).toBe('testuser')
    })

    it('handles user comment page', () => {
        const [postID, commentID, user] = getFullIDsFromPath('/user/someuser/comments/abc123/title/def456')
        expect(user).toBe('someuser')
        expect(postID).toBe('t3_abc123')
        expect(commentID).toBe('t1_def456')
    })

    it('handles reveddit-style /v/ prefix', () => {
        const [postID, commentID, user, subreddit] = getFullIDsFromPath('/v/politics/comments/abc123/title/')
        expect(postID).toBe('t3_abc123')
        expect(subreddit).toBe('politics')
    })

    it('reads a post link that ends at its id, or has only a query or fragment after it', () => {
        const post = ['t3_abc123', undefined, undefined, 'pics']
        expect(getFullIDsFromPath('/r/pics/comments/abc123')).toEqual(post)
        expect(getFullIDsFromPath('/r/pics/comments/abc123?utm_source=share')).toEqual(post)
        expect(getFullIDsFromPath('/r/pics/comments/abc123#top')).toEqual(post)
        expect(getFullIDsFromPath('/r/pics/comments/abc123.json')).toEqual(post)
        expect(getFullIDsFromPath('/user/bob/comments/abc123')).toEqual(['t3_abc123', undefined, 'bob', undefined])
    })

    it('reads a post link with a slash after its id as before', () => {
        const post = ['t3_abc123', undefined, undefined, 'pics']
        expect(getFullIDsFromPath('/r/pics/comments/abc123/')).toEqual(post)
        expect(getFullIDsFromPath('/r/pics/comments/abc123/?utm_source=share')).toEqual(post)
        expect(getFullIDsFromPath('/r/pics/comments/abc123/title/?context=3')).toEqual(post)
        expect(getFullIDsFromPath('/r/pics/comments/abc123/comment/def456/?context=3')[1]).toBe('t1_def456')
    })

    it('finds no post in a profile or subreddit comments tab, which has no id', () => {
        const profile = [undefined, undefined, 'bob', undefined]
        expect(getFullIDsFromPath('/user/bob/comments')).toEqual(profile)
        expect(getFullIDsFromPath('/user/bob/comments/')).toEqual(profile)
        expect(getFullIDsFromPath('/user/bob/comments/?sort=new')).toEqual(profile)
        expect(getFullIDsFromPath('/user/bob/comments/.rss?sort=new')).toEqual(profile)
        expect(getFullIDsFromPath('/r/pics/comments/')).toEqual([undefined, undefined, undefined, undefined])
        expect(getFullIDsFromPath('/r/pics/comments/?sort=new')).toEqual([undefined, undefined, undefined, undefined])
    })
})

describe('goToOptions', () => {
    it("opens the options page from a service worker, which has no window, so a message's answer still goes out", () => {
        const opened = vi.fn()
        vi.stubGlobal('chrome', { ...chrome, runtime: { ...chrome.runtime, openOptionsPage: opened } })
        expect(typeof window).toBe('undefined')
        goToOptions()
        expect(opened).toHaveBeenCalledTimes(1)
    })
})

describe('getFullIDsFromURL', () => {
    it('extracts IDs from full reddit URL', () => {
        const [postID] = getFullIDsFromURL('https://www.reddit.com/r/test/comments/abc123/title/')
        expect(postID).toBe('t3_abc123')
    })

    it('extracts IDs from reveddit URL', () => {
        const [postID] = getFullIDsFromURL('https://www.reveddit.com/r/test/comments/abc123/title/')
        expect(postID).toBe('t3_abc123')
    })
})

describe('reformatRedditText', () => {
    it('decodes HTML entities', () => {
        expect(reformatRedditText('hello &amp; world &gt; &lt;')).toBe('hello & world > <')
    })

    it('makes one space of those between words', () => {
        expect(reformatRedditText('a   b \t c')).toBe('a b c')
        expect(reformatRedditText('a  b  c  d')).toBe('a b c d')
    })

    // The site draws a thread's own removed comments from these words
    it.each([
        ['a line break', 'one  \ntwo'],
        ['a list in a list', '* one\n    * two'],
        ['code', '    if (a) {\n        b()'],
        ['paragraphs', 'one\n\ntwo'],
    ])('keeps the spaces markdown reads as %s', (_, text) => {
        expect(reformatRedditText(text)).toBe(text)
    })

    it("keeps as much as Reddit's longest post", () => {
        expect(reformatRedditText('a'.repeat(40001))).toHaveLength(40000)
    })
})

describe('removal detection', () => {
    it('detects removed comment by author and body', () => {
        expect(isRemovedComment({ author: '[removed]', body: '[removed]' })).toBe(true)
    })

    it('does not flag non-removed comment', () => {
        expect(isRemovedComment({ author: 'realuser', body: 'hello world' })).toBe(false)
    })

    it('detects removed post by is_robot_indexable', () => {
        expect(isRemovedPost({ is_robot_indexable: false })).toBe(true)
    })

    it('does not flag indexable post as removed', () => {
        expect(isRemovedPost({ is_robot_indexable: true })).toBe(false)
    })

    it("a post's removed_by_category counts unless it says the author deleted it", () => {
        expect(isRemovedByCategory({ removed_by_category: 'moderator' })).toBe(true)
        expect(isRemovedByCategory({ removed_by_category: 'deleted' })).toBe(false)
        expect(isRemovedByCategory({ removed_by_category: null })).toBe(false)
        expect(isRemovedByCategory({})).toBe(false)
    })

    it('detects user-deleted comment', () => {
        expect(isUserDeletedComment({ author: '[deleted]', body: '[deleted]' })).toBe(true)
    })

    it('detects user-deleted post', () => {
        expect(isUserDeletedPost({ is_robot_indexable: false, author: '[deleted]' })).toBe(true)
    })

    it('does not flag removed-by-mod post as user-deleted', () => {
        expect(isUserDeletedPost({ is_robot_indexable: false, author: 'realuser' })).toBe(false)
    })
})

describe('isPlaceholderText', () => {
    it.each([
        '[removed]',
        '[deleted]',
        '[ Removed by Reddit ]',
        '[ Removed by Reddit on account of violating the [content policy](/help/contentpolicy). ]',
        '[ Removed by Reddit in response to a copyright notice. ]',
        // A feed gives a link's text, not the link
        '[ Removed by Reddit on account of violating the content policy. ]',
    ])("reads %s as reddit's text in place of the item's", text => {
        expect(isPlaceholderText(text)).toBe(true)
    })

    it.each(['[Removed by Reddit] why? [Help]', '[removed by reddit admins] sad [vent]'])(
        "reads %s as a person's own text, which goes on past the bracket",
        text => {
            expect(isPlaceholderText(text)).toBe(false)
        },
    )
})

// A moderator's logged-in view of a removal in their subreddit keeps the text
// and sets the moderation flags (shape verified on r/pushshift 2026-10-17)
describe("removal detection in a moderator's view", () => {
    const modView = (name, flags) => ({
        name,
        author: 'someone',
        body: 'still readable',
        title: 'still readable',
        created_utc: 1,
        is_robot_indexable: true,
        removal_reason: null,
        approved: false,
        removed: false,
        spam: false,
        banned_by: null,
        ...flags,
    })

    it('reads removed, spam or banned_by as removed, for comments and posts', () => {
        for (const name of ['t1_c1', 't3_p1']) {
            expect(isRemovedItem(modView(name, { removed: true, banned_by: 'a_mod' }))).toBe(true)
            expect(isRemovedItem(modView(name, { removed: true }))).toBe(true)
            expect(isRemovedItem(modView(name, { spam: true, banned_by: true }))).toBe(true)
            expect(isRemovedItem(modView(name, { banned_by: 'AutoModerator' }))).toBe(true)
        }
    })

    it('leaves approved and untouched items live', () => {
        for (const name of ['t1_c1', 't3_p1']) {
            expect(isRemovedItem(modView(name, {}))).toBe(false)
            expect(isRemovedItem(modView(name, { approved: true, approved_by: 'a_mod' }))).toBe(false)
        }
        // other views carry no flags at all
        expect(isRemovedItem({ name: 't1_c2', author: 'someone', body: 'hi', created_utc: 1 })).toBe(false)
    })
})

describe('isComment', () => {
    it('identifies t1_ as comment', () => {
        expect(isComment('t1_abc123')).toBe(true)
    })

    it('identifies t3_ as not comment', () => {
        expect(isComment('t3_abc123')).toBe(false)
    })
})

describe('trimDict_by_numberValuedAttribute', () => {
    it('trims dictionary to max size keeping highest values', () => {
        const dict = {
            a: { c: 100 },
            b: { c: 300 },
            c: { c: 200 },
        }
        const result = trimDict_by_numberValuedAttribute(dict, 2, 'c')
        expect(Object.keys(result)).toHaveLength(2)
        expect(result.b).toBeDefined()
        expect(result.c).toBeDefined()
        expect(result.a).toBeUndefined()
    })

    it('returns all items when under max', () => {
        const dict = { a: { c: 1 }, b: { c: 2 } }
        const result = trimDict_by_numberValuedAttribute(dict, 5, 'c')
        expect(Object.keys(result)).toHaveLength(2)
    })
})

describe('getPrettyTimeLength', () => {
    it('formats seconds', () => {
        expect(getPrettyTimeLength(30)).toBe('30 seconds')
    })

    it('formats minutes', () => {
        const result = getPrettyTimeLength(90)
        expect(result).toMatch(/1 minute/)
    })

    it('formats hours', () => {
        const result = getPrettyTimeLength(3600)
        expect(result).toMatch(/1 hour/)
    })

    it('formats days', () => {
        const result = getPrettyTimeLength(86400)
        expect(result).toMatch(/1 day/)
    })
})

describe('ItemForStorage', () => {
    it('stores created_utc and unseen flag', () => {
        const item = new ItemForStorage(1000, true)
        expect(item.c).toBe(1000)
        expect(item.u).toBe(true)
    })

    it('stores post_id for comments', () => {
        const item = new ItemForStorage(1000, true, 't3_abc')
        expect(item.p).toBe('t3_abc')
    })
})

describe('ChangeForStorage', () => {
    it('stores change details', () => {
        const change = new ChangeForStorage({ id: 't1_x', observed_utc: 5000, change_type: 1 })
        expect(change.getID()).toBe('t1_x')
        expect(change.getObservedUTC()).toBe(5000)
        expect(change.getChangeType()).toBe('removed')
    })

    it('maps all change type labels', () => {
        expect(new ChangeForStorage({ change_type: 1 }).getChangeType()).toBe('removed')
        expect(new ChangeForStorage({ change_type: 2 }).getChangeType()).toBe('approved')
        expect(new ChangeForStorage({ change_type: 3 }).getChangeType()).toBe('locked')
        expect(new ChangeForStorage({ change_type: 4 }).getChangeType()).toBe('unlocked')
        expect(new ChangeForStorage({ change_type: 6 }).getChangeType()).toBe('user deleted')
    })

    it('reconstructs from serialized object', () => {
        const change = new ChangeForStorage({ object: { i: 't1_y', o: 6000, g: 2, n: 3 } })
        expect(change.getID()).toBe('t1_y')
        expect(change.getChangeType()).toBe('approved')
        expect(change.getSeenCount()).toBe(3)
    })
})

describe('LocalStorageItem', () => {
    it('creates from a comment item', () => {
        const item = new LocalStorageItem({
            item: { name: 't1_abc', body: 'hello &amp; world', created_utc: 1000, link_id: 't3_post1' },
            observed_utc: 2000,
        })
        expect(item.getText()).toBe('hello & world')
        expect(item.getCreatedUTC()).toBe(1000)
        expect(item.getObservedUTC()).toBe(2000)
        expect(item.getCount('n')).toBe(0)
        expect(item.getCount('r')).toBe(0)
        expect(item.getPostID()).toBe('t3_post1')
    })

    it('creates from a post item', () => {
        const item = new LocalStorageItem({
            item: { name: 't3_xyz', title: 'My Post Title', created_utc: 3000 },
            observed_utc: 4000,
        })
        expect(item.getText()).toBe('My Post Title')
    })

    it('counts each of its counts apart', () => {
        const item = new LocalStorageItem({
            item: { name: 't1_x', body: 'test', created_utc: 1, link_id: 't3_p' },
            observed_utc: 2,
        })
        for (const count of ['n', 'r', 'ln', 'lr']) {
            expect(item.getCount(count)).toBe(0)
            expect(item.incrementCount(count)).toBe(1)
            expect(item.incrementCount(count)).toBe(2)
            expect(item.getCount(count)).toBe(2)
            item.resetCount(count)
            expect(item.getCount(count)).toBe(0)
        }
    })

    it('reconstructs from serialized object', () => {
        const item = new LocalStorageItem({
            object: { t: 'saved text', o: 100, c: 50, n: 5, r: 2, ln: 1, lr: 7, p: 't3_post' },
        })
        expect(item.getText()).toBe('saved text')
        expect(item.getCount('n')).toBe(5)
        expect(item.getCount('r')).toBe(2)
        expect(item.getCount('ln')).toBe(1)
        expect(item.getCount('lr')).toBe(7)
        expect(item.getPostID()).toBe('t3_post')
    })

    it('adds nothing to a record lock tracking has not counted', () => {
        const item = new LocalStorageItem({ object: { t: 'saved text', o: 100, c: 50, n: 5, r: 2 } })
        expect(JSON.parse(JSON.stringify(item))).toEqual({ t: 'saved text', o: 100, c: 50, n: 5, r: 2 })
    })
})

describe('getTestNotificationMessage', () => {
    const base = 'If you see this, notifications are working.'

    it('plain message when all notification types are on', () => {
        const msg = getTestNotificationMessage({
            removal_status: { track: true, notify: true },
            lock_status: { track: true, notify: true },
        })
        expect(msg).toBe(base)
    })

    it('defaults to on when options are missing', () => {
        expect(getTestNotificationMessage({})).toBe(base)
    })

    it('notes a single disabled type', () => {
        const msg = getTestNotificationMessage({
            removal_status: { track: true, notify: false },
            lock_status: { track: true, notify: true },
        })
        expect(msg).toContain('notifications are working')
        // Comments collapsed for others go by the choice for removed content
        // until one of their own is stored
        expect(msg).toContain('removed and collapsed content')
        expect(msg).not.toContain('locked')
    })

    it('notes collapsed comments by their own choice once there is one', () => {
        const on = { track: true, notify: true }
        const off = { track: true, notify: false }
        expect(getTestNotificationMessage({ removal_status: on, lock_status: on, collapse_status: off })).toContain(
            'Note: notifications for collapsed content are',
        )
        const msg = getTestNotificationMessage({ removal_status: off, lock_status: on, collapse_status: on })
        expect(msg).toContain('Note: notifications for removed content are')
    })

    it('treats untracked ("off") the same as notify-off', () => {
        const msg = getTestNotificationMessage({
            removal_status: { track: true, notify: true },
            lock_status: { track: false, notify: false },
        })
        expect(msg).toContain('locked content')
        expect(msg).not.toContain('removed content')
    })

    it('notes every disabled type', () => {
        const msg = getTestNotificationMessage({
            removal_status: { track: true, notify: false },
            lock_status: { track: false },
        })
        expect(msg).toContain('but notifications for removed, locked and collapsed content are turned off')
    })

    // 12-19: the people you watch are named too, while copies are on (O8)
    it('names people you watch when theirs are off', () => {
        const on = { track: true, notify: true }
        const all = { removal_status: on, lock_status: on, collapse_status: on }
        expect(getTestNotificationMessage(all, false)).toBe(
            'If you see this, notifications are working. Note: notifications for people you watch are turned off in options.',
        )
        expect(getTestNotificationMessage(all, true)).toBe(base)
        expect(getTestNotificationMessage(all)).toBe(base)
        expect(getTestNotificationMessage({ ...all, lock_status: { track: true, notify: false } }, false)).toContain(
            'Note: notifications for locked content and for people you watch are turned off',
        )
    })

    it('says "but" only when nothing at all notifies', () => {
        const quiet = { track: true, notify: false }
        const all = { removal_status: quiet, lock_status: quiet, collapse_status: quiet }
        expect(getTestNotificationMessage(all, false)).toBe(
            'If you see this, notifications are working, but notifications for removed, locked and collapsed content and for people you watch are turned off in options.',
        )
        expect(getTestNotificationMessage(all, true)).toContain(
            'working. Note: notifications for removed, locked and collapsed content are turned off',
        )
    })
})

describe('sendTestNotification', () => {
    it("reads the options and watching's setting, from the popup or the options page", async () => {
        __resetStorage(
            { options: { removal_status: { track: true, notify: true }, lock_status: { track: true, notify: true } } },
            { personal_archive: { on: true, watchNotify: false } },
        )
        const create = vi.spyOn(chrome.notifications, 'create')
        await sendTestNotification()
        expect(create).toHaveBeenCalledWith(
            expect.stringMatching(/^reveddit:test\|/),
            expect.objectContaining({
                title: 'Reveddit test notification',
                message: expect.stringContaining('notifications for people you watch are turned off'),
            }),
            expect.anything(),
        )
    })
})

describe('updateBadgeUnseenCount', () => {
    it('asks the background from a content script on Firefox, where a promise-style chrome.runtime.sendMessage returns undefined', () => {
        vi.stubGlobal('location', { protocol: 'https:' })
        vi.spyOn(chrome.runtime, 'sendMessage').mockReturnValue(undefined)
        const send = vi.spyOn(browserMock.runtime, 'sendMessage')
        updateBadgeUnseenCount()
        expect(send).toHaveBeenCalledWith({ action: 'update-badge' })
    })
    // Followed items' lists are named "other" too
    it.each(['someuser', 'other'])('totals unseen items across an account named %s and followed items', async USER => {
        const keys = getObjectNamesForThing(USER, true)
        const other = getObjectNamesForThing('other', false)
        __resetStorage(
            {
                options: {},
                user_subscriptions: { [USER]: true },
                other_subscriptions: {},
                [keys.removed]: { t1_a: { u: true }, t1_b: { u: false } },
                [other.removed]: { t1_c: { u: true } },
            },
            { last_logged_in_user: USER },
        )
        vi.stubGlobal('location', { protocol: 'chrome-extension:' })
        const badge = vi.spyOn(chrome.action, 'setBadgeText')
        updateBadgeUnseenCount()
        await vi.waitFor(() => expect(badge).toHaveBeenCalled())
        expect(badge.mock.calls.at(-1)[0]).toEqual({ text: '2' })
    })

    // After an update into a release NEW announces (news.ts bringsNewBadge),
    // until the popup next opens
    describe('the NEW mark', () => {
        const badgeWith = async (local, sync = {}) => {
            __resetStorage(
                { options: {}, user_subscriptions: {}, other_subscriptions: {}, ...sync },
                { last_logged_in_user: 'someuser', ...local },
            )
            vi.stubGlobal('location', { protocol: 'chrome-extension:' })
            const text = vi.spyOn(chrome.action, 'setBadgeText')
            const color = vi.spyOn(chrome.action, 'setBadgeBackgroundColor')
            updateBadgeUnseenCount()
            await vi.waitFor(() => expect(text).toHaveBeenCalled())
            return { text: text.mock.calls.at(-1)[0].text, color: color.mock.calls.at(-1)?.[0].color }
        }

        it('shows NEW, in blue, while nothing else does', async () => {
            expect(await badgeWith({ [NEW_BADGE]: true })).toEqual({ text: 'NEW', color: '#1c7ed6' })
        })

        it("gives way to a count of removals and to a warning's !", async () => {
            const keys = getObjectNamesForThing('someuser', true)
            const unseen = { user_subscriptions: { someuser: true }, [keys.removed]: { t1_a: { u: true } } }
            expect(await badgeWith({ [NEW_BADGE]: true }, unseen)).toEqual({ text: '1', color: 'red' })
            expect((await badgeWith({ [NEW_BADGE]: true, error_status: 'checks_failing' })).text).toBe('!')
        })

        it('comes off when the popup opens', async () => {
            __resetStorage({ options: {}, user_subscriptions: {}, other_subscriptions: {} }, { [NEW_BADGE]: true })
            vi.stubGlobal('location', { protocol: 'chrome-extension:' })
            const text = vi.spyOn(chrome.action, 'setBadgeText')
            await clearNewBadge()
            expect(__getLocalStorage()).not.toHaveProperty(NEW_BADGE)
            await vi.waitFor(() => expect(text).toHaveBeenCalledWith({ text: '' }))
        })

        it("leaves the badge alone when there's no NEW to take off", async () => {
            __resetStorage({ options: {}, user_subscriptions: {}, other_subscriptions: {} }, {})
            vi.stubGlobal('location', { protocol: 'chrome-extension:' })
            const text = vi.spyOn(chrome.action, 'setBadgeText')
            await clearNewBadge()
            await new Promise(resolve => setTimeout(resolve, 20))
            expect(text).not.toHaveBeenCalled()
        })
    })

    // A warning stands until a check finds it gone. Its ! used to give way to
    // a count, so a person with changes unseen never saw it.
    describe('a warning beside the count', () => {
        const WARNING = { error_status: 'checks_failing' }
        const keys = getObjectNamesForThing('someuser', true)
        const withUnseen = (count, local = {}) => {
            const removed = Object.fromEntries(Array.from({ length: count }, (_, i) => [`t1_${i}`, { u: true }]))
            const sync = { options: {}, user_subscriptions: { someuser: true }, other_subscriptions: {} }
            __resetStorage({ ...sync, [keys.removed]: removed }, { last_logged_in_user: 'someuser', ...local })
            vi.stubGlobal('location', { protocol: 'chrome-extension:' })
            return {
                text: vi.spyOn(chrome.action, 'setBadgeText'),
                color: vi.spyOn(chrome.action, 'setBadgeBackgroundColor'),
                title: vi.spyOn(chrome.action, 'setTitle'),
            }
        }
        const last = spy => Object.values(spy.mock.calls.at(-1)[0])[0]

        it.each([
            [
                'a count and a warning',
                3,
                WARNING,
                '3!',
                '#ffcc00',
                "reveddit real-time: 3 changes you haven't seen, and a warning about checks. Click to read it.",
            ],
            [
                'a warning alone',
                0,
                WARNING,
                '!',
                '#ffcc00',
                'reveddit real-time: a warning about checks. Click to read it.',
            ],
            ['a count past 99 and a warning', 120, WARNING, '99+!', '#ffcc00', expect.stringContaining('120 changes')],
            ['a count alone', 1, {}, '1', 'red', "reveddit real-time: 1 change you haven't seen"],
            ['nothing', 0, {}, '', 'red', 'reveddit real-time'],
            ['NEW, its tooltip the name alone', 0, { [NEW_BADGE]: true }, 'NEW', '#1c7ed6', 'reveddit real-time'],
        ])('shows %s, with a tooltip', async (_, count, local, text, color, title) => {
            const spies = withUnseen(count, local)
            updateBadgeUnseenCount()
            await vi.waitFor(() => expect(spies.title).toHaveBeenCalled())
            expect([last(spies.text), last(spies.color), last(spies.title)]).toEqual([text, color, title])
        })

        // Copies of what they read need no login. What they follow and who they
        // watch do, and so do checks of their own, which have stopped for someone
        // signed in before.
        describe('that nobody is signed in', () => {
            const NOBODY = { error_status: 'needs_user', last_logged_in_user: undefined }
            const COPIES = { personal_archive: { on: true } }
            const WATCHING = { archive_watched: [{ name: 'someone_a', since: 1 }] }
            it.each([
                ['no mark to someone who never was here and keeps copies', { ...NOBODY, ...COPIES }, {}, ''],
                ['a ! to them with copies off', NOBODY, {}, '!'],
                ['a ! to them while they follow something', { ...NOBODY, ...COPIES }, { t3_a: { t: 1 } }, '!'],
                ['a ! to them while they watch someone', { ...NOBODY, ...COPIES, ...WATCHING }, {}, '!'],
                ['a ! to someone who was', { error_status: 'needs_user', ...COPIES }, {}, '!'],
                ['a ! for any other warning', { ...NOBODY, ...COPIES, error_status: 'checks_failing' }, {}, '!'],
            ])('gives %s', async (_, local, other_subscriptions, text) => {
                const spies = withUnseen(0, local)
                __getSyncStorage().other_subscriptions = other_subscriptions
                updateBadgeUnseenCount()
                await vi.waitFor(() => expect(spies.title).toHaveBeenCalled())
                expect([last(spies.text), last(spies.title)]).toEqual([
                    text,
                    `reveddit real-time${text && ': a warning about checks. Click to read it.'}`,
                ])
            })
        })

        it('marks a warning set while changes are unseen, and keeps it for the popup', async () => {
            const spies = withUnseen(2)
            await setWarningBadge('checks_failing')
            await vi.waitFor(() => expect(spies.text).toHaveBeenCalledWith({ text: '2!' }))
            expect(__getLocalStorage().error_status).toBe('checks_failing')
        })

        // The backup's warnings (PLAN-IF-JSON-CLOSES-2026-12.md) stand like
        // any other, raised by their own counts at the fifth failure in a row:
        // one of the person's own profile tabs, their items' own pages, the
        // second account's older pages, the second account itself, and its reads
        // of what's missing
        const SECOND = { name: 'Second', token: 'ab'.repeat(16), cookies: [], connectedAt: 1 }
        it.each([
            ['own_comments_tab_failing', () => recordOwnTabOutcome('comments', false, 'block page')],
            ['own_posts_tab_failing', () => recordOwnTabOutcome('submitted', false, 'block page')],
            ['own_item_pages_failing', () => recordOwnItemPagesOutcome(false, 'block page')],
            ['viewer_pagination_unavailable', () => recordViewerPaginationOutcome(SECOND, true)],
            ['viewer_unavailable', () => recordViewerOutcome(false, 'refused')],
            ['viewer_verify_unavailable', () => recordViewerThreadOutcome(SECOND, 1, 0, 1)],
        ])('shows %s beside the count, with a tooltip, from the fifth failure of its own', async (status, fail) => {
            const spies = withUnseen(2)
            for (let i = 1; i < 5; i++) await fail()
            expect(__getLocalStorage().error_status).toBeUndefined()
            await fail()
            expect(__getLocalStorage().error_status).toBe(status)
            await vi.waitFor(() => expect(spies.text).toHaveBeenCalledWith({ text: '2!' }))
            expect(last(spies.color)).toBe('#ffcc00')
            expect(last(spies.title)).toBe(
                "reveddit real-time: 2 changes you haven't seen, and a warning about checks. Click to read it.",
            )
        })
    })
})

// The survey after an uninstall gets the version, so an answer says which one
// it's about
describe('feedbackFormLink', () => {
    it('has the version after the #, which a browser sends to no one', () => {
        const link = new URL(feedbackFormLink('0.0.6.5'))
        expect(link.hash).toBe('#v=0.0.6.5')
        expect(link.href.replace(link.hash, '')).toBe(FEEDBACK_FORM)
        expect(link.search).toBe('')
    })

    it('is the plain survey on Firefox', () => {
        const builtFor = globalThis.__BUILT_FOR__
        globalThis.__BUILT_FOR__ = 'firefox'
        try {
            expect(feedbackFormLink('0.0.6.5')).toBe(FEEDBACK_FORM)
        } finally {
            globalThis.__BUILT_FOR__ = builtFor
        }
    })
})
