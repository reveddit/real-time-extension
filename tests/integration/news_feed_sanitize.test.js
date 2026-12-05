// What fetchNews keeps from the feed and hands on: the stored cache's shape,
// the configs it applies, and the log line. Also the solver regex rules in
// challenge-config.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { __resetStorage, __getLocalStorage } from '../mocks/webextension-polyfill.js'

import { fetchNews, NEWS_CACHE_KEY, NEWS_FETCH_FAILED_AT_KEY } from '../../src/src/news'
import {
    getChallengeConfig,
    setChallengeConfig,
    sanitizeChallengeConfig,
    DEFAULT_CHALLENGE_CONFIG,
} from '../../src/src/challenge-config'
import { getMarkupConfig, setMarkupConfig } from '../../src/src/markup-config'
import { getPublicModlogsFeed, setPublicModlogsFeed } from '../../src/src/bridge-config'
import { clearDiagLog } from '../../src/src/diaglog'
import { getDiagEntries } from '../mocks/diag-entries.js'

const serve = feed =>
    vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({ ok: true, status: 200, json: async () => feed })),
    )
const cachedFeed = () => __getLocalStorage()[NEWS_CACHE_KEY]?.feed
const goodMessage = { id: 'a', title: 't', body_markdown: 'b', published_utc: '5', severity: 'info' }

beforeEach(async () => {
    __resetStorage({}, {})
    setChallengeConfig({})
    setMarkupConfig({})
    setPublicModlogsFeed('')
    await clearDiagLog()
})

describe('a feed without a messages array', () => {
    it.each([null, {}, { messages: 'x' }, { messages: { 0: goodMessage } }])(
        'leaves the cache alone and counts as a failed fetch: %j',
        async feed => {
            serve(feed)
            await fetchNews({ force: true })
            expect(__getLocalStorage()[NEWS_CACHE_KEY]).toBeUndefined()
            expect(__getLocalStorage()[NEWS_FETCH_FAILED_AT_KEY]).toBeGreaterThan(0)
            expect((await getDiagEntries()).map(e => e.m)).toEqual([])
        },
    )

    it('waits before fetching again, rather than fetching on every alarm', async () => {
        serve({ error: 'a JSON error body' })
        await fetchNews()
        await fetchNews()
        expect(fetch).toHaveBeenCalledTimes(1)
    })

    it('does not reset a config an earlier feed set', async () => {
        setChallengeConfig({ tokenFields: ['kept_token'] })
        serve({ options: { challenge: {} } })
        await fetchNews({ force: true })
        expect(getChallengeConfig().tokenFields).toEqual(['kept_token'])
    })
})

describe('the messages and fields it keeps', () => {
    it('drops messages missing a string id, title or body, and keeps only the known fields', async () => {
        serve({
            messages: [
                { ...goodMessage, extra: 1, min_version: '0.0.1', max_version: 'bad' },
                { ...goodMessage, id: 1 },
                { ...goodMessage, title: undefined },
                { ...goodMessage, body_markdown: 3 },
                null,
                { id: 'b', title: 't', body_markdown: 'b', published_utc: 'nope', max_version: '9.0' },
            ],
            latest_version: '0.0.5.30',
            latest_version_published_utc: '1793549326167',
            something_else: true,
        })
        await fetchNews({ force: true })
        expect(cachedFeed()).toEqual({
            messages: [
                { id: 'a', published_utc: 5, title: 't', body_markdown: 'b', severity: 'info', min_version: '0.0.1' },
                { id: 'b', published_utc: 0, title: 't', body_markdown: 'b', max_version: '9.0' },
            ],
            options: { mechanisms: {} },
            latest_version: '0.0.5.30',
            latest_version_published_utc: 1793549326167,
        })
    })

    it.each([
        ['an invalid latest_version', { latest_version: 'bad' }],
        ['a numeric latest_version', { latest_version: 3 }],
    ])('leaves out %s', async (_, extra) => {
        serve({ messages: [], ...extra })
        await fetchNews({ force: true })
        expect(cachedFeed()).not.toHaveProperty('latest_version')
    })

    it.each(['x', 0, -1, undefined])('leaves out a release date of %j', async date => {
        serve({ messages: [], latest_version_published_utc: date })
        await fetchNews({ force: true })
        expect(cachedFeed()).not.toHaveProperty('latest_version_published_utc')
    })

    it('keeps every option it recognizes and nothing else', async () => {
        serve({
            messages: [],
            options: {
                mechanisms: { legacyOldReddit: 'off', publicViewCookies: 'auto', other: 'on', bad: 'maybe', worse: 1 },
                legacy_host: 'old.reddit.com',
                challenge: { token_fields: ['abc_token', 'BAD-'], solution_regex: 'a(b)' },
                www_route_order: { chrome: ['tab:reload', 'bad'] },
                markup: { comment_id_attributes: ['a-b', '1bad'] },
                login_cookies: ['sess', 'bad name'],
                login_wall: { paths: ['/signin/', 'nope'], markers: ['<auth-flow-modal'] },
                publicmodlogs_feed: 'a'.repeat(40),
                unknown_option: 1,
            },
        })
        await fetchNews({ force: true })
        const options = cachedFeed().options
        expect(Object.keys(options).sort()).toEqual(
            [
                'challenge',
                'login_cookies',
                'login_wall',
                'mechanisms',
                'markup',
                'publicmodlogs_feed',
                'www_route_order',
            ].sort(),
        )
        expect(options.mechanisms).toEqual({ legacyOldReddit: 'off', publicViewCookies: 'auto', other: 'on' })
        // an older feed's legacy_host is accepted and dropped
        expect(options).not.toHaveProperty('legacy_host')
        expect(options.markup).toEqual({ commentIdAttributes: ['a-b'] })
        expect(options.www_route_order).toEqual({ chrome: { order: ['tab:reload'], skip: [] } })
        expect(options.challenge).toEqual({ tokenFields: ['abc_token'], solutionRegex: 'a(b)' })
        expect(options.login_cookies).toEqual(['sess'])
        expect(options.login_wall).toEqual({ paths: ['/signin'], markers: ['<auth-flow-modal'] })
        expect(options.publicmodlogs_feed).toBe('a'.repeat(40))
    })

    it('keeps the classes Reddit marks its own removals by, as classes are named, and nothing else', async () => {
        const names = ['admin_takedown2', '1x', 'bad class', '.dot', 'x'.repeat(41)]
        serve({ messages: [], options: { markup: { reddit_removal_classes: names } } })
        await fetchNews({ force: true })
        expect(cachedFeed().options.markup).toEqual({ redditRemovalClasses: ['admin_takedown2', '1x'] })
    })

    // K2: a feed adds values that mark a moderator's view of a removed comment;
    // an entry with no well-formed value is dropped, never read as presence
    it('keeps the removal marks a feed adds, as attributes and values are named, and nothing else', async () => {
        const marks = [
            { name: 'moderation-verdict', values: ['MOD_FILTERED', 'bad value', 5] },
            { name: '1bad', values: ['X'] },
            { name: 'removal-state', values: [] },
            { name: 'removal-state', values: ['bad value'] },
            { name: 'removal-state' },
            { name: 'gone-mark', values: ['GONE'] },
            { name: 'Gone-Mark', values: ['DROPPED', 'GONE'] },
            { values: ['X'] },
            'moderation-verdict',
            null,
        ]
        serve({ messages: [], options: { markup: { removal_marks: marks } } })
        await fetchNews({ force: true })
        expect(cachedFeed().options.markup).toEqual({
            removalMarks: [
                { name: 'moderation-verdict', values: ['MOD_FILTERED'] },
                { name: 'gone-mark', values: ['GONE', 'DROPPED'] },
            ],
        })
    })

    it.each([
        [[{ name: 'moderation-verdict', values: [] }]],
        [[{ name: 'moderation-verdict' }]],
        [{}],
        ['MOD_REMOVED'],
    ])('keeps no removal marks from %j', async marks => {
        serve({ messages: [], options: { markup: { removal_marks: marks } } })
        await fetchNews({ force: true })
        expect(cachedFeed().options).not.toHaveProperty('markup')
    })

    it('keeps the classes and attributes a moderator’s view is read by, as each is named, and nothing else', async () => {
        serve({
            messages: [],
            options: {
                markup: {
                    removal_classes: ['filtered', 'bad class', '.dot'],
                    moderator_view_attributes: ['data-mod', '1bad', 'mod mode'],
                },
            },
        })
        await fetchNews({ force: true })
        expect(cachedFeed().options.markup).toEqual({
            removalClasses: ['filtered'],
            moderatorViewAttributes: ['data-mod'],
        })
    })

    // Step 2: old reddit's list of a community's comments, and the line saying when the server rendered it
    it('keeps the ids of a community’s comment list and the classes of its render line, as each is named, and nothing else', async () => {
        serve({
            messages: [],
            options: {
                markup: {
                    listing_table_ids: ['siteTable2', 'bad id', '#hash'],
                    render_line_classes: ['debuginfo2', '1x', 'a.b', 'x'.repeat(41)],
                },
            },
        })
        await fetchNews({ force: true })
        expect(cachedFeed().options.markup).toEqual({
            listingTableIds: ['siteTable2'],
            renderLineClasses: ['debuginfo2', '1x'],
        })
    })

    // Step 4: a person's profile page, its comments' cards and what's read from them
    it('keeps the names a profile page’s comments are read by, as each is named, and nothing else', async () => {
        serve({
            messages: [],
            options: {
                markup: {
                    profile_comment_tags: ['shreddit-profile-comment2', 'bad tag', '1x', 'a"b'],
                    profile_comment_id_attributes: ['comment-id2', 'a b'],
                    profile_author_attributes: ['author-name2', '[x]'],
                    profile_words_ids: ['-post-rtjson-content2', 'a.b', 'x"]', 'x'.repeat(41)],
                },
            },
        })
        await fetchNews({ force: true })
        expect(cachedFeed().options.markup).toEqual({
            profileCommentTags: ['shreddit-profile-comment2'],
            profileCommentIdAttributes: ['comment-id2'],
            profileAuthorAttributes: ['author-name2'],
            profileWordsIds: ['-post-rtjson-content2'],
        })
    })

    it.each(['old.reddit.com', 'evil.example', 5, null, undefined])('drops a legacy_host of %j', async host => {
        serve({ messages: [], options: { legacy_host: host } })
        await fetchNews({ force: true })
        expect(cachedFeed().options).toEqual({ mechanisms: {} })
    })

    it.each(['str', null, [], 5])('treats options of %j as none', async options => {
        serve({ messages: [], options })
        await fetchNews({ force: true })
        expect(cachedFeed().options).toEqual({ mechanisms: {} })
    })
})

describe('the configs a fetch applies', () => {
    it('sets the solver, markup and public modlogs feed from the feed', async () => {
        serve({
            messages: [],
            options: {
                challenge: { token_fields: ['renamed_token'] },
                markup: { comment_id_attributes: ['data-x'] },
                publicmodlogs_feed: 'b'.repeat(40),
            },
        })
        await fetchNews({ force: true })
        expect(getChallengeConfig()).toEqual({ ...DEFAULT_CHALLENGE_CONFIG, tokenFields: ['renamed_token'] })
        expect(getMarkupConfig().commentIdAttributes).toEqual(['data-x', 'thingId', 'thing-id'])
        expect(getPublicModlogsFeed()).toBe('b'.repeat(40))
    })

    it('adds a feed’s removal marks to the built-in one, never taking its value away, and its classes and attributes to the built-in ones', async () => {
        serve({
            messages: [],
            options: {
                markup: {
                    removal_marks: [
                        { name: 'Moderation-Verdict', values: ['MOD_FILTERED', 'MOD_REMOVED'] },
                        { name: 'removal-state', values: ['GONE'] },
                    ],
                    removal_classes: ['filtered', 'spam'],
                    moderator_view_attributes: ['data-mod'],
                },
            },
        })
        await fetchNews({ force: true })
        const config = getMarkupConfig()
        expect(config.removalMarks).toEqual([
            { name: 'removal-state', values: ['GONE'] },
            { name: 'moderation-verdict', values: ['MOD_REMOVED', 'MOD_FILTERED'] },
        ])
        expect(config.removalClasses).toEqual(['filtered', 'spam'])
        expect(config.moderatorViewAttributes).toEqual(['data-mod', 'mod-mode', 'data-can-ban'])
    })

    it('reads a community’s comment list and its render line by the feed’s names first, then the built-in ones', async () => {
        serve({
            messages: [],
            options: { markup: { listing_table_ids: ['siteTable2'], render_line_classes: ['debuginfo2'] } },
        })
        await fetchNews({ force: true })
        expect(getMarkupConfig().listingTableIds).toEqual(['siteTable2', 'siteTable'])
        expect(getMarkupConfig().renderLineClasses).toEqual(['debuginfo2', 'debuginfo'])
    })

    it('keeps the built-in removal mark when a feed names its attribute with no value', async () => {
        serve({ messages: [], options: { markup: { removal_marks: [{ name: 'moderation-verdict', values: [] }] } } })
        await fetchNews({ force: true })
        expect(getMarkupConfig().removalMarks).toEqual([{ name: 'moderation-verdict', values: ['MOD_REMOVED'] }])
    })

    it('returns each to its default when a later feed leaves it out', async () => {
        serve({ messages: [], options: { challenge: { token_fields: ['renamed_token'] } } })
        await fetchNews({ force: true })
        serve({ messages: [] })
        await fetchNews({ force: true })
        expect(getChallengeConfig()).toEqual(DEFAULT_CHALLENGE_CONFIG)
    })
})

describe('the log line', () => {
    it('lists the optional parts that are present', async () => {
        serve({
            messages: [goodMessage],
            options: {
                mechanisms: { legacyOldReddit: 'off' },
                www_route_order: { chrome: ['tab:reload'] },
                markup: { comment_id_attributes: ['data-x'] },
                login_wall: { markers: ['<auth-flow-modal'] },
                publicmodlogs_feed: 'a'.repeat(40),
            },
        })
        await fetchNews({ force: true })
        const [line] = (await getDiagEntries()).map(e => e.m)
        expect(line).toMatch(/^\[reveddit\] news fetch ok: 1 messages, mechanisms=\{"legacyOldReddit":"off"\}/)
        expect(line).toContain(', www_route_order=')
        expect(line).toContain(', markup=')
        expect(line).toContain(', login_wall={')
        expect(line).toMatch(/, publicmodlogs_feed set$/)
    })

    it('is bare when the feed sets nothing', async () => {
        serve({ messages: [] })
        await fetchNews({ force: true })
        expect((await getDiagEntries()).map(e => e.m)).toEqual(['[reveddit] news fetch ok: 0 messages, mechanisms={}'])
    })
})

describe('sanitizeChallengeConfig solution_regex', () => {
    const regex = value => sanitizeChallengeConfig({ solution_regex: value })

    it('keeps a valid pattern with a capture group', () => {
        expect(regex('a(b)')).toEqual({ solutionRegex: 'a(b)' })
    })
    it('ignores one without a group', () => {
        expect(regex('nogroup')).toEqual({})
    })
    it('ignores an invalid pattern, even with a paren', () => {
        expect(regex('(')).toEqual({})
        expect(regex('a(b')).toEqual({})
    })
    it('ignores a pattern over 200 characters and keeps one of exactly 200', () => {
        expect(regex('(' + 'a'.repeat(199) + ')')).toEqual({})
        expect(regex('(' + 'a'.repeat(198) + ')')).toEqual({ solutionRegex: '(' + 'a'.repeat(198) + ')' })
    })
    it('ignores a non-string', () => {
        expect(regex(5)).toEqual({})
        expect(regex(['(a)'])).toEqual({})
    })
    it('judges the two fields apart', () => {
        expect(sanitizeChallengeConfig({ token_fields: ['abc_token'], solution_regex: 'nogroup' })).toEqual({
            tokenFields: ['abc_token'],
        })
    })
    it.each([undefined, null, 'x', 5])('returns nothing for %j', raw => {
        expect(sanitizeChallengeConfig(raw)).toEqual({})
    })
    // The pattern runs over a 189 KB page in the background: one that can
    // backtrack without end would hang monitoring wherever the feed reaches
    it.each([
        DEFAULT_CHALLENGE_CONFIG.solutionRegex,
        '"puzzle":"([^"]*)"',
        'data-s="([A-Za-z0-9_-]{1,64})"',
        '(?:jsc|js)_puzzle="([^"]+)"',
        'x\\{(\\w+)\\}y',
    ])('keeps the safe pattern %s', pattern => {
        expect(regex(pattern)).toEqual({ solutionRegex: pattern })
    })
    it.each([
        '(a+)+b',
        '(\\w*)*"',
        '(x|x)*(y)',
        '(.*)"',
        '(a).*.*.*.*b',
        '([^"]*)[^"]*[^"]*z',
        '(a)\\1',
        '(?=a)(b)',
        '(?<n>a)',
        'a{1,5000}(b)',
        'a**(b)',
        '(a){2}',
    ])('ignores the pattern %s, which could backtrack without end', pattern => {
        expect(regex(pattern)).toEqual({})
    })
})
