// A comment's own page as www sends it to an account set to old reddit: in
// old reddit's markup (own-pages.ts readAsAuthor, round 7's M4). An older
// comment whose removal is being counted stays in the checks only once an own
// page has shown it since, and its page in that markup was taken for one that
// can't be read, so its removal was never told. It counts where it shows the
// comment as theirs, and says nothing in any other case, as before.
import './../mocks/chrome-api.js'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { res } from '../mocks/responses.js'
import { answering, checkAt, commentOf, MIN, tearDown, USER, USER_ID } from '../mocks/backup-checks.js'
import { setUpTabs, theirs } from '../mocks/backup-tabs.js'
import { oldPageShows } from '../../src/src/parse_html/profile-cards'
import { commentEl, commentsPage } from '../mocks/public-profile.js'
import { oldComment, oldListing, oldProfilePage, oldThread } from '../reddit-markup.js'

const HOUR = 60 * MIN
// Old reddit's page as their login reads it: its r.setup names the reader, the
// account's id in base 10
const oldPage = body =>
    `<!doctype html><html><head><script>r.setup({"ajax_domain": "old.reddit.com", "logged": "${USER}", ` +
    `"user_id": ${parseInt(USER_ID.slice(3), 36)}, "cur_screen_name": "comments"})</script></head><body>${body}</body></html>`
const html = body => res(200, body, 'text/html; charset=utf-8')

const PAGE = 25
// The tab of theirs, a page of 25 from after's on: all their comments, or none
const tab = (kind, url) => {
    const after = new URL(url).searchParams.get('after')
    const from = after ? theirs[kind].findIndex(({ id }) => id === after) + 1 : 0
    const shown = theirs[kind].slice(from, from + PAGE)
    if (!shown.length) return html(oldPage(oldProfilePage([]) + '<p id="noresults" class="error">nothing</p>'))
    const card = ({ id, created, subreddit, post }) =>
        oldComment(id, {
            author: USER,
            authorId: USER_ID,
            type: 'public',
            title: 'A title',
            created: new Date(created).toISOString(),
            subreddit,
            post,
        })
    const more = theirs[kind].length > from + PAGE
    return html(oldPage(oldListing(shown.map(card), { ...(more && { after: shown.at(-1).id }) })))
}

// 40 comments an hour apart, so the first page ends at the 25th; the 30th is
// removed 12 minutes in, its author seeing it as before
const COUNT = 40
const id = n => `t1_c${String(500 - n).padStart(3, '0')}`
const REMOVED = id(30)
const REMOVED_AT = 12
const mine = T0 =>
    Array.from({ length: COUNT }, (_, i) => {
        const removed = id(i + 1) === REMOVED && {
            shown: t => t < T0 + REMOVED_AT * MIN,
            own: t => (t < T0 + REMOVED_AT * MIN ? 'live' : 'removed'),
        }
        return commentOf(id(i + 1), T0 - (i + 1) * HOUR, { ...removed })
    })

const changes = () => (__getSyncStorage().changes_u_alice || []).map(({ i, g }) => [i, g])
const notices = () => (__getLocalStorage().notification_log || []).map(({ message }) => message)
const record = () => __getLocalStorage().items_u_alice[REMOVED]
const onList = () => __getLocalStorage().own_list_u_alice.items.some(({ name }) => name === REMOVED)

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }))
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    tearDown()
})

// 45 minutes of checks a minute apart, each own page in old markup and the
// removed comment's own as given: the checks that read it, and the one that
// first found it missing
const run = async ownPage => {
    await setUpTabs({ comments: mine })
    answering((kind, url) => {
        if (kind === 'own:comments') return tab('comments', url)
        if (kind === 'own:submitted') return tab('posts', url)
        return kind === 'own:item' ? html(ownPage) : undefined
    })
    const read = []
    let missing
    for (let m = 0; m <= 45; m++) {
        const made = await checkAt(m)
        const own = made.filter(kind => kind.startsWith('own:'))
        expect(own.length, `reads by their login at minute ${m}`).toBeLessThanOrEqual(2)
        if (own.includes('own:item')) read.push(m)
        // Its record is there from the check that read its card
        if (m === REMOVED_AT - 1) expect(record()).toMatchObject({ r: 0 })
        if (record()?.r === 1) missing ??= m
    }
    return { read, missing }
}

const theirsIn = (options = {}) => oldComment(REMOVED, { author: USER, authorId: USER_ID, ...options })
const SHOWN = [
    ['alone', oldThread([theirsIn()])],
    ['among others', oldThread([oldComment('t1_x1'), theirsIn(), oldComment('t1_x2')])],
    ['under another’s', oldThread([oldComment('t1_x1', { replies: theirsIn() })])],
    ['with their name in other letters', oldThread([theirsIn({ author: 'ALICE' })])],
    ['removed by Reddit, which leaves their name on it', oldThread([theirsIn({ kind: 'reddit' })])],
]
const NOT_SHOWN = [
    ['is its thread without it', oldPage(oldThread([oldComment('t1_x1')]))],
    ['has no comments', oldPage(oldThread([]))],
    ['shows it as [deleted]', oldPage(oldThread([oldComment(REMOVED, { kind: 'deleted' })]))],
    ['shows it as [removed]', oldPage(oldThread([oldComment(REMOVED, { kind: 'removed' })]))],
    ['shows it as another’s', oldPage(oldThread([oldComment(REMOVED, { author: 'someone' })]))],
    ['shows another comment of theirs', oldPage(oldThread([oldComment('t1_x1', { author: USER, authorId: USER_ID })]))],
    ['isn’t old reddit’s, though it has its marks', `<html><body>${oldThread([theirsIn()])}</body></html>`],
]

describe('an older comment removed while the checks read an old reddit account’s pages', () => {
    it.each(SHOWN)('is told, its own page read once, where it shows it %s', async (_, body) => {
        const { read, missing } = await run(oldPage(body))
        expect(changes()).toEqual([[REMOVED, 1]])
        expect(notices()).toEqual(['Your comment in r/pics was removed.'])
        expect(read).toEqual([missing + 1])
    })

    // Deleted by its author it looks removed to others, so what the page
    // doesn't say is never taken for a removal, nor for a deletion
    it.each(NOT_SHOWN)(
        'isn’t told, nor taken off, where its own page %s, which is read again every 10 minutes',
        async (_, page) => {
            const { read, missing } = await run(page)
            expect([changes(), notices()]).toEqual([[], []])
            expect(onList()).toBe(true)
            expect(record()).toMatchObject({ r: 1 })
            expect(read).toEqual([missing + 1, missing + 11, missing + 21])
        },
    )
})

describe('oldPageShows', () => {
    it.each(SHOWN)('says a comment is there %s', (_, body) => {
        expect(oldPageShows(oldPage(body), REMOVED, USER)).toBe(true)
    })

    it.each(NOT_SHOWN)('says nothing of a page that %s', (_, page) => {
        expect(oldPageShows(page, REMOVED, USER)).toBe(false)
    })

    it('says nothing of new reddit’s markup, which has a reader of its own', () => {
        expect(oldPageShows(commentsPage(commentEl(REMOVED, USER), REMOVED), REMOVED, USER)).toBe(false)
        const app = `<shreddit-app>${oldPage(oldThread([theirsIn()]))}</shreddit-app>`
        expect(oldPageShows(app, REMOVED, USER)).toBe(false)
    })
})
