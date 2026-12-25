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
import { postOf, quickReads, setUpTabs, theirs } from '../mocks/backup-tabs.js'
import { CAPABILITY_REST_KEY } from '../../src/src/news'
import { oldPageShows } from '../../src/src/parse_html/profile-cards'
import { commentEl, commentsPage } from '../mocks/public-profile.js'
import { oldComment, oldListing, oldPost, oldProfilePage, oldThread } from '../reddit-markup.js'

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
        id.startsWith('t3_')
            ? oldPost(id, { author: USER, authorId: USER_ID, title: 'A title', created, subreddit })
            : oldComment(id, {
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

// Its card has its title there, and none of its text (the review of 0.0.6.5)
describe('a text post on an old reddit account’s pages', () => {
    beforeEach(quickReads)
    const postId = n => `t3_p${String(500 - n).padStart(3, '0')}`
    // As it shows it to its author, removed or not
    const itsPage = url => {
        const id = `t3_${/comments\/(\w+)/.exec(url)[1]}`
        const postThing = oldPost(id, {
            author: USER,
            authorId: USER_ID,
            title: 'A title',
            created: theirs.posts.find(post => post.id === id).created,
            subreddit: 'pics',
            text: '<p>What it says</p>',
        })
        return html(oldPage(oldThread([], { postThing })))
    }
    // So many posts, an hour apart from hours ago on, the last removed at a
    // minute, in checks so many minutes apart
    const start = async ({ count, hours = 1, removedAt = Infinity, interval = 1 }) => {
        const last = postId(count)
        const fields = { title: 'A title', selftext: 'What it says' }
        await setUpTabs({
            interval,
            posts: T0 => {
                const up = t => t < T0 + removedAt * MIN
                const removed = { shown: up, own: t => (up(t) ? 'live' : 'removed') }
                return Array.from({ length: count }, (_, i) => ({
                    ...postOf(postId(i + 1), T0 - (hours + i) * HOUR, i + 1 === count ? removed : {}),
                    fields,
                }))
            },
        })
        answering((kind, url) => {
            if (theirs.json) return undefined
            if (kind === 'own:comments') return tab('comments', url)
            if (kind === 'own:submitted') return tab('posts', url)
            return kind === 'own:item' ? itsPage(url) : undefined
        })
        const read = []
        const until = async (from, to) => {
            for (let m = from; m < to; m += interval) {
                if ((await checkAt(m)).includes('own:item')) read.push(m)
            }
        }
        const words = (id = last) => {
            const { t, b } = __getLocalStorage().items_u_alice[id]
            return [t, b]
        }
        return { last, read, until, words }
    }
    const WORDS = ['A title', 'What it says']

    it('is told removed with its text, from its own page, read as its removal is counted', async () => {
        const { last, read, until, words } = await start({ count: 30, removedAt: 12 })
        await until(0, 12)
        expect(words()).toEqual(['A title', undefined])
        await until(12, 45)
        expect(changes()).toEqual([[last, 1]])
        expect(read).toHaveLength(1)
        expect(words()).toEqual(WORDS)
    })

    it('has its text from Reddit’s JSON once that’s back, where an earlier version told it without', async () => {
        const { last, until, words } = await start({ count: 3, removedAt: 12 })
        await until(0, 45)
        expect(changes()).toEqual([[last, 1]])
        delete __getLocalStorage().items_u_alice[last].b
        theirs.json = true
        delete __getLocalStorage()[CAPABILITY_REST_KEY]
        await until(45, 60)
        expect(__getLocalStorage()).not.toHaveProperty('own_list_on_pages')
        expect(words()).toEqual(WORDS)
    })

    // Of two older ones, whose own pages are read by turns, one an hour, one's
    // is always read in a check that reads its card too
    it('has it where one check reads both its card and its own page', async () => {
        const { until, words } = await start({ count: 2, hours: 72, interval: 60 })
        await until(0, 6 * 60)
        expect([words(postId(1)), words(postId(2))]).toEqual([WORDS, WORDS])
    })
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
