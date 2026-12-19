import { describe, it, expect, afterEach } from 'vitest'
import { buildNewestPartialUrl, readCollapses } from '../../src/src/parse_html/new'
import { sanitizeMarkupConfig, setMarkupConfig } from '../../src/src/markup-config'
import { CONTEST_ROW, POST, contestOthers, openOthers, threadComment, threadPage } from '../mocks/collapse'

const ME = 'TestUser'
const MINE = 't1_mine11'
const PARENT = 't1_parent1'

const read = (html, ask = {}) => readCollapses(html, { postId: POST, author: ME, ids: [MINE], ...ask })[MINE]
const mine = (opts = {}) => threadComment(MINE, ME, opts)

afterEach(() => setMarkupConfig({}))

describe('buildNewestPartialUrl', () => {
    const API = '/r/news/comments/1ykqhuv/a_title/19u4axnf6lcua/'

    it("asks for the thread's comments newest first", () => {
        expect(buildNewestPartialUrl(API)).toBe(
            'https://www.reddit.com/svc/shreddit/comments/r/news/1ykqhuv?sort=new&render-mode=partial',
        )
    })

    it('opens the page at a comment, with or without its type prefix', () => {
        const url = 'https://www.reddit.com/svc/shreddit/comments/r/news/1ykqhuv/abc?sort=new&render-mode=partial'
        expect(buildNewestPartialUrl(API, 't1_abc')).toBe(url)
        expect(buildNewestPartialUrl(API, 'abc')).toBe(url)
    })

    it("has the /user/ form for a post on someone's profile", () => {
        expect(buildNewestPartialUrl('/r/u_someone/comments/1abc/title/x/', 't1_p')).toBe(
            'https://www.reddit.com/svc/shreddit/comments/user/someone/1abc/p?sort=new&render-mode=partial',
        )
    })

    it('builds nothing without a thread permalink', () => {
        expect(buildNewestPartialUrl('')).toBeNull()
        expect(buildNewestPartialUrl('/user/someone/')).toBeNull()
    })
})

describe('readCollapses', () => {
    it('reads a folded comment at a positive score as collapsed, and an open one as open', () => {
        expect(read(threadPage(openOthers() + mine({ folded: true })))).toBe('collapsed')
        expect(read(threadPage(openOthers() + mine()))).toBe('open')
    })

    it('reads a fold at a score of 0 or less as a low score', () => {
        expect(read(threadPage(openOthers() + mine({ folded: true, score: 0 })))).toBe('low')
        expect(read(threadPage(openOthers() + mine({ folded: true, score: -5 })))).toBe('low')
    })

    it("goes by the fold alone where the page gives no score, as the listing's decides", () => {
        expect(read(threadPage(openOthers() + mine({ folded: true, score: null })))).toBe('collapsed')
    })

    it('needs the page that was asked for', () => {
        const inner = openOthers() + mine({ folded: true })
        expect(read(threadPage(inner, { post: 't3_other' }))).toBe('unreadable')
        // opened at a comment when the whole thread was asked for, and the other way round
        expect(read(threadPage(inner, { at: PARENT }))).toBe('unreadable')
        expect(read(threadPage(inner), { at: PARENT })).toBe('unreadable')
        expect(read(threadPage(inner, { at: PARENT }), { at: PARENT })).toBe('collapsed')
        // the front page, a challenge, nothing at all
        expect(read('<shreddit-feed></shreddit-feed>')).toBe('unreadable')
        expect(read('')).toBe('unreadable')
    })

    it('never takes a page opened at the comment itself, which shows it open', () => {
        expect(read(threadPage(mine(), { at: MINE }))).toBe('unreadable')
        expect(read(threadPage(mine(), { at: MINE }), { at: PARENT })).toBe('unreadable')
    })

    it("says nothing of a comment that isn't on the page, or whose name is gone", () => {
        expect(read(threadPage(openOthers()))).toBe('unknown')
        expect(read(threadPage(openOthers() + threadComment(MINE, '[deleted]', { folded: true })))).toBe('unknown')
        expect(read(threadPage(openOthers() + threadComment(MINE, 'someoneelse', { folded: true })))).toBe('unknown')
    })

    it('matches the name whatever its case', () => {
        expect(read(threadPage(openOthers() + threadComment(MINE, 'testuser', { folded: true })))).toBe('collapsed')
    })

    it("says nothing on a page that folds everyone's comments", () => {
        const folded = n => Array.from({ length: n }, (_, i) => threadComment(`t1_f${i}`, `p${i}`, { folded: true }))
        expect(read(threadPage(folded(3).join('') + mine({ folded: true })))).toBe('unknown')
        // one other left open, or too few to tell
        expect(read(threadPage(folded(3).join('') + openOthers(1) + mine({ folded: true })))).toBe('collapsed')
        expect(read(threadPage(folded(2).join('') + mine({ folded: true })))).toBe('collapsed')
    })

    it("doesn't count the parent, a low score, a deleted comment or AutoModerator as someone else's open comment", () => {
        const folded = [0, 1, 2].map(i => threadComment(`t1_f${i}`, `p${i}`, { folded: true })).join('')
        const openOnes =
            threadComment(PARENT, 'opener') +
            threadComment('t1_low', 'downvoted', { score: -1 }) +
            threadComment('t1_gone', '[deleted]') +
            threadComment('t1_auto', 'AutoModerator')
        const html = threadPage(openOnes + folded + mine({ folded: true }), { at: PARENT })
        expect(read(html, { at: PARENT })).toBe('unknown')
    })

    it("says nothing on a moderator's view, which folds removed comments", () => {
        const html = threadPage(openOthers() + mine({ folded: true, attrs: 'moderation-verdict="MOD_REMOVED"' }))
        expect(
            read(
                html.replace(
                    '<details',
                    '<shreddit-comment-action-row mod-mode></shreddit-comment-action-row><details',
                ),
            ),
        ).toBe('unknown')
    })

    it("isn't misled by the word in a value or in a longer name", () => {
        expect(read(threadPage(openOthers() + mine({ attrs: 'label="now collapsed here"' })))).toBe('open')
        expect(read(threadPage(openOthers() + mine({ attrs: 'collapsed-preview' })))).toBe('open')
        expect(read(threadPage(openOthers() + mine({ attrs: 'pdp-comment-collapse-preview' })))).toBe('open')
        expect(read(threadPage(openOthers() + mine({ attrs: 'collapsed="false"' })))).toBe('open')
        expect(read(threadPage(openOthers() + mine({ attrs: 'collapsed=""' })))).toBe('collapsed')
    })

    it('reads several comments from one page', () => {
        const html = threadPage(openOthers() + mine({ folded: true }) + threadComment('t1_mine22', ME))
        expect(readCollapses(html, { postId: POST, author: ME, ids: [MINE, 't1_mine22', 't1_mine33'] })).toEqual({
            [MINE]: 'collapsed',
            t1_mine22: 'open',
            t1_mine33: 'unknown',
        })
    })

    it('says nothing of a fold in a contest-mode thread, where every score shows as 1', () => {
        const page = (opts = {}) => threadPage(contestOthers() + mine({ row: CONTEST_ROW, ...opts }))
        expect(read(page({ folded: true }))).toBe('unknown')
        expect(read(page())).toBe('open')
        // the same fold, its action row drawn, out of contest mode
        expect(read(threadPage(openOthers() + mine({ folded: true, row: '' })))).toBe('collapsed')
    })

    it("takes contest mode as the thread's, from any comment's action row", () => {
        expect(read(threadPage(contestOthers() + mine({ folded: true })))).toBe('unknown')
        // opened at a comment, as a reply's read is
        const parent = threadComment(PARENT, 'someoneElse', { row: CONTEST_ROW })
        const opened = threadPage(parent + contestOthers() + mine({ folded: true, parent: PARENT }), { at: PARENT })
        expect(read(opened, { at: PARENT })).toBe('unknown')
    })

    it('reads the contest mark only as an attribute, never in a value, such as an author named after it', () => {
        const named = threadComment('t1_named1', 'is-contest-mode', { row: '' })
        const html = threadPage(openOthers() + named + mine({ folded: true, row: 'aria-label="is-contest-mode"' }))
        expect(read(html)).toBe('collapsed')
    })

    it('takes another name for the contest mark from the news feed', () => {
        const html = threadPage(openOthers() + mine({ folded: true, row: 'is-contest' }))
        expect(read(html)).toBe('collapsed')
        setMarkupConfig(sanitizeMarkupConfig({ contest_mode_attributes: ['is-contest'] }))
        expect(read(html)).toBe('unknown')
        // the built-in one stays
        expect(read(threadPage(contestOthers() + mine({ folded: true })))).toBe('unknown')
    })

    it('takes another name for the mark from the news feed', () => {
        const html = threadPage(openOthers() + mine({ attrs: 'is-folded' }))
        expect(read(html)).toBe('open')
        setMarkupConfig(sanitizeMarkupConfig({ collapsed_attributes: ['is-folded'] }))
        expect(read(html)).toBe('collapsed')
        // the built-in one stays
        expect(read(threadPage(openOthers() + mine({ folded: true })))).toBe('collapsed')
    })
})
