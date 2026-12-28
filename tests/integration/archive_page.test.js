// The personal archive on Reddit's thread pages (archive-page.ts), on pages
// built like Reddit's (../reddit-markup.js): what it sends the background for
// each kind of comment and tombstone, and where a kept copy goes. linkedom has
// no layout, so the end-to-end tests (tests/e2e/archive.test.js) check that a
// copy shows.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { parseHTML, DOMParser } from 'linkedom'
import browserMock, { __resetStorage } from '../mocks/webextension-polyfill.js'
import {
    POST,
    THREAD,
    OTHER_POST,
    OTHER_THREAD,
    CREATED_MS,
    comment,
    commentTree,
    postElement,
    slottedComment,
    slottedTombstone,
    thread,
    packedThread,
    oldComment,
    oldThread,
    WORD_FORMS,
} from '../reddit-markup.js'
import { setMarkupConfig } from '../../src/src/markup-config'
import {
    ARCHIVE_CHANGED,
    ARCHIVE_DROPPED,
    ARCHIVE_FORGOTTEN,
    MAX_KEPT_HTML,
    MAX_CHECKED_AT_ONCE,
    NOT_EDITED,
    EDITED_UNTIMED,
    dueForCheck,
} from '../../src/src/archive-messages'

const { utcMs } = await import('../../src/src/comment-dom')
const { startArchive, _resetArchivePage, MAX_PER_ARRIVAL, SEND_EVERY_MS } = await import('../../src/src/archive-page')
const { KEPT_COPY, copyDetail, copyDetailTitle } = await import('../../src/src/archive-fill')
const { missingCandidates, STABLE_MS, CHECKED_PER_VISIT } = await import('../../src/src/archive-missing')

// What the content script sent, and what the background answers
let sent, answers, tabListeners
const sentOf = action => sent.filter(m => m.action === action)
const saved = () => sentOf('archive-save').flatMap(m => m.comments)
const savedIds = () => saved().map(c => c.id)

let window, document
const open = async (path, body, { newReddit = true, prerendering = false, wait = true } = {}) => {
    ;({ window, document } = parseHTML(
        `<!doctype html><html${newReddit ? ' device="desktop"' : ''}><body><shreddit-app><main>${body}</main></shreddit-app></body></html>`,
        { location: { pathname: path } },
    ))
    if (prerendering) Object.defineProperty(document, 'prerendering', { value: true, configurable: true })
    for (const [name, value] of Object.entries({
        window,
        document,
        MutationObserver: window.MutationObserver,
        Node: window.Node,
        DOMParser,
    })) {
        vi.stubGlobal(name, value)
    }
    await startArchive(newReddit)
    if (wait) await settle()
}
// Long enough for the slices of reading and the next send
const settle = async () => {
    await vi.advanceTimersByTimeAsync(50)
    await vi.advanceTimersByTimeAsync(SEND_EVERY_MS + 10)
}
const tombstone = id => document.querySelector(`shreddit-comment[thingid="${id}"]`)
// Comments Reddit adds to the page later, made in the page's own document
const addToTree = html => {
    const box = document.createElement('div')
    box.innerHTML = html
    document.querySelector('shreddit-comment-tree').append(...box.childNodes)
}
const keptCopyOf = id => tombstone(id).querySelector(`.${KEPT_COPY}`)

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: CREATED_MS + 60 * 60 * 1000 })
    __resetStorage({}, { last_logged_in_user: 'me' })
    sent = []
    tabListeners = []
    answers = { 'archive-state': { ok: true, on: true } }
    browserMock.runtime.sendMessage = async message => {
        sent.push(structuredClone(message))
        const answer = answers[message.action]
        return typeof answer === 'function' ? answer(message) : answer
    }
    browserMock.runtime.onMessage = { addListener: listener => tabListeners.push(listener) }
})

afterEach(() => {
    _resetArchivePage()
    setMarkupConfig({})
})

describe('saving what a new reddit thread shows', () => {
    it('sends each comment with its post, parent, subreddit, author, time and words', async () => {
        await open(
            THREAD,
            thread([
                comment('t1_a', { replies: comment('t1_b', { parent: 't1_a', author: 'replier', text: 'A reply' }) }),
            ]),
        )
        expect(saved()).toEqual([
            {
                id: 't1_a',
                post: POST,
                parent: POST,
                subreddit: 'pics',
                author: 'someone',
                created: CREATED_MS,
                html: '<div><p>Words</p></div>',
                seen: expect.any(Number),
            },
            expect.objectContaining({
                id: 't1_b',
                parent: 't1_a',
                author: 'replier',
                html: '<div><p>A reply</p></div>',
            }),
        ])
    })

    it('keeps the score a comment shows, but not one its community hides, whose 1 is a stand-in', async () => {
        await open(
            THREAD,
            thread([
                comment('t1_a', { score: 42 }),
                comment('t1_b', { score: -3 }),
                comment('t1_c', { score: 1, scoreHidden: 'drawn' }),
                comment('t1_d', { score: 1, scoreHidden: 'template' }),
                comment('t1_p', {
                    score: 1,
                    replies: comment('t1_r', { parent: 't1_p', score: 1, scoreHidden: 'template' }),
                }),
                comment('t1_none'),
            ]),
        )
        expect(Object.fromEntries(saved().map(c => [c.id, c.score]))).toEqual({
            t1_a: 42,
            t1_b: -3,
            t1_c: undefined,
            t1_d: undefined,
            t1_p: 1,
            t1_r: undefined,
            t1_none: undefined,
        })
        expect(saved().find(c => c.id === 't1_d')).not.toHaveProperty('score')
    })

    // Reddit's stand-in typed as words is its author's erasure: only Reddit's
    // markup marks its own removal ("Reddit's own removals")
    it('leaves out the reader’s own comments and tombstones, dropping nothing for them, and drops a copy whose author typed Reddit’s stand-in', async () => {
        await open(
            THREAD,
            thread([
                comment('t1_mine', { author: 'Me' }),
                comment('t1_removed', { kind: 'removed' }),
                comment('t1_blocked', { author: '[unavailable]' }),
                comment('t1_standin', { text: '[ Removed by Reddit ]' }),
                comment('t1_standin2', { text: '[ Removed by Reddit on account of violating the content policy. ]' }),
                comment('t1_kept'),
            ]),
        )
        expect(savedIds()).toEqual(['t1_kept'])
        expect(sentOf('archive-drop')).toEqual([
            { action: 'archive-drop', post: POST, ids: ['t1_standin', 't1_standin2'] },
        ])
    })

    it('keeps a comment whose account was deleted since, by "[deleted]", but never a tombstone’s notice as words', async () => {
        await open(
            THREAD,
            thread([
                comment('t1_gone', { author: '[deleted]', text: 'Still shown' }),
                comment('t1_notice', { author: '[deleted]', text: 'Comment removed by moderator' }),
                comment('t1_notice2', { author: '[deleted]', text: 'Comment deleted by user' }),
            ]),
        )
        expect(saved()).toEqual([
            expect.objectContaining({ id: 't1_gone', author: '[deleted]', html: '<div><p>Still shown</p></div>' }),
        ])
        expect(sentOf('archive-drop')).toEqual([])
    })

    it('takes a live author’s words even when they read like a tombstone’s notice', async () => {
        await open(THREAD, thread([comment('t1_a', { text: 'Comment deleted by user' })]))
        expect(savedIds()).toEqual(['t1_a'])
    })

    it('keeps an old reddit comment whose account was deleted since, with its fullname and words but no author', async () => {
        const gone = oldComment('t1_gone').replace(/ data-author="[^"]*"/, '')
        await open(THREAD, oldThread([gone, oldComment('t1_live')]), { newReddit: false })
        expect(saved()).toEqual([
            expect.objectContaining({ id: 't1_gone', author: '[deleted]' }),
            expect.objectContaining({ id: 't1_live', author: 'someone' }),
        ])
    })

    it('gives the post as parent to the rest of the top level a single comment’s page loads, and none to the focused one', async () => {
        await open(`${THREAD}f/`, thread([comment('t1_f'), comment('t1_other')]))
        expect(saved()).toEqual([
            expect.objectContaining({ id: 't1_f', parent: '' }),
            expect.objectContaining({ id: 't1_other', parent: POST }),
        ])
    })

    it('gives no parent to a comment shown above the focused one for context', async () => {
        await open(`${THREAD}f/`, thread([comment('t1_p', { replies: comment('t1_f', { parent: 't1_p' }) })]))
        expect(saved()).toEqual([
            expect.objectContaining({ id: 't1_p', parent: '' }),
            expect.objectContaining({ id: 't1_f', parent: 't1_p' }),
        ])
    })

    it('drops the copy of a comment its author erased by an edit, as a deletion does (the user, 11-30)', async () => {
        await open(
            THREAD,
            thread([
                comment('t1_deleted', { text: '[deleted]' }),
                comment('t1_removed', { text: '[removed]' }),
                comment('t1_shouted', { text: ' [Deleted] ' }),
                comment('t1_nothing', { html: '<p> </p><div></div>' }),
                comment('t1_picture', { html: '<p><img src="https://i.redd.it/x.gif"></p>' }),
                comment('t1_quoting', { text: 'it said [deleted] before' }),
            ]),
        )
        expect(sentOf('archive-drop')).toEqual([
            { action: 'archive-drop', post: POST, ids: ['t1_deleted', 't1_removed', 't1_shouted', 't1_nothing'] },
        ])
        // A picture left alone isn't nothing, and words around a stand-in are words
        expect(savedIds()).toEqual(['t1_picture', 't1_quoting'])
    })

    // The same forms a check of a comment's own page reads (archive_check.test.js)
    it('takes each form of a comment’s words as a check reads it: erased or kept', async () => {
        const forms = WORD_FORMS.map(([, options, page], i) => ({ id: `t1_form${i}`, options, page }))
        await open(THREAD, thread(forms.map(({ id, options }) => comment(id, options))))
        const ids = page => forms.filter(form => form.page === page).map(form => form.id)
        expect(sentOf('archive-drop').flatMap(m => m.ids)).toEqual(ids('erased'))
        expect(savedIds()).toEqual(ids('kept'))
    })

    it('keeps a collapsed comment, whose words are still on the page', async () => {
        await open(THREAD, thread([comment('t1_a', { collapsed: true })]))
        expect(savedIds()).toEqual(['t1_a'])
    })

    it('takes a comment without postid as of its tree’s post, and none of another thread', async () => {
        await open(
            THREAD,
            thread([
                comment('t1_bare', { attributes: '' }).replace(/ postid="[^"]*"/, ''),
                comment('t1_elsewhere', { post: OTHER_POST }),
            ]),
        )
        expect(saved().map(c => [c.id, c.post])).toEqual([['t1_bare', POST]])
    })

    it('saves no parent for the top comment of a single comment’s thread', async () => {
        await open(`${THREAD}comment/a/`, thread([comment('t1_a', { replies: comment('t1_b', { parent: 't1_a' }) })]))
        expect(saved().map(c => [c.id, c.parent])).toEqual([
            ['t1_a', ''],
            ['t1_b', 't1_a'],
        ])
    })

    it('picks up comments as Reddit unpacks them, and later batches', async () => {
        await open(THREAD, packedThread([comment('t1_a')]))
        expect(savedIds()).toEqual([])
        const template = document.querySelector('template#deferred-comments')
        template.replaceWith(template.content.cloneNode(true))
        await settle()
        expect(savedIds()).toEqual(['t1_a'])
        addToTree(comment('t1_late'))
        await settle()
        expect(savedIds()).toEqual(['t1_a', 't1_late'])
    })

    it('reads past Reddit’s loaders, and the comments they bring once they load', async () => {
        // Today's loaders (2026-11-27): replies behind a partial, and the rest of the top level
        const replies =
            '<faceplate-partial class="more-comments-partial" method="post" slot="children" src="/svc/shreddit/more-comments/pics/t3_abc123?top-level=0">' +
            '<input type="hidden" name="cursor" value="Y29tbWVudHRyZWU6"></faceplate-partial>'
        const topLevel =
            '<faceplate-partial id="top-level-more-comments-partial" loading="lazy" src="/svc/shreddit/more-comments/pics/t3_abc123?top-level=1">' +
            '<span>View more comments</span></faceplate-partial>'
        await open(THREAD, thread([comment('t1_a', { replies }), topLevel]))
        expect(savedIds()).toEqual(['t1_a'])
        // Reddit puts what each loader held in its place
        document.querySelector('.more-comments-partial').replaceWith(
            ...(() => {
                const box = document.createElement('div')
                box.innerHTML = comment('t1_b', { parent: 't1_a' })
                return box.childNodes
            })(),
        )
        document.querySelector('#top-level-more-comments-partial').remove()
        addToTree(comment('t1_c'))
        await settle()
        expect(saved().map(c => [c.id, c.parent])).toEqual([
            ['t1_a', POST],
            ['t1_b', 't1_a'],
            ['t1_c', POST],
        ])
    })

    it('sends each comment once, though the page moves it', async () => {
        await open(THREAD, thread([comment('t1_a')]))
        const kept = document.querySelector('shreddit-comment')
        kept.remove()
        document.querySelector('shreddit-comment-tree').append(kept)
        await settle()
        expect(savedIds()).toEqual(['t1_a'])
    })

    it('reads nothing again from the nodes Back puts back, which show the page as it was', async () => {
        await open(THREAD, thread([comment('t1_a')]))
        // Reddit moves to another thread within the page, then Back puts the
        // very same nodes back: their words may be older than a later read's
        const main = document.querySelector('main')
        const left = [...main.childNodes]
        left.forEach(node => node.remove())
        window.location.pathname = OTHER_THREAD
        await startArchive(true)
        await settle()
        window.location.pathname = THREAD
        main.append(...left)
        await startArchive(true)
        await settle()
        expect(savedIds()).toEqual(['t1_a'])
        // A comment Reddit draws anew is read again
        addToTree(comment('t1_a', { text: 'Drawn anew' }))
        await settle()
        expect(saved().map(c => c.html)).toEqual(['<div><p>Words</p></div>', '<div><p>Drawn anew</p></div>'])
    })

    it('keeps at most a set number per page arrival', async () => {
        const many = Array.from({ length: MAX_PER_ARRIVAL + 5 }, (_, i) => comment(`t1_c${i.toString(36)}`))
        // Past the cap, an erasure is still caught
        await open(THREAD, thread([...many, comment('t1_erasedlate', { text: '[deleted]' })]))
        await vi.advanceTimersByTimeAsync(30 * 1000)
        expect(saved()).toHaveLength(MAX_PER_ARRIVAL)
        expect(Math.max(...sentOf('archive-save').map(m => m.comments.length))).toBeLessThanOrEqual(100)
        expect(sentOf('archive-drop').flatMap(m => m.ids)).toEqual(['t1_erasedlate'])
    })

    it('reads a 5,000-comment thread in slices of about 10 ms, keeping its cap', async () => {
        // An idle callback that has plenty of time, and the processor's time each slice
        // took: by the clock, a busy Mac's pause in the middle of one would count too
        const slices = []
        const worked = () => Object.values(process.threadCpuUsage()).reduce((sum, us) => sum + us / 1000, 0)
        vi.stubGlobal('requestIdleCallback', task =>
            setTimeout(() => {
                const start = worked()
                task({ timeRemaining: () => 50, didTimeout: false })
                slices.push(worked() - start)
            }, 0),
        )
        const many = Array.from({ length: 5000 }, (_, i) =>
            comment(`t1_p${i.toString(36)}`, { text: 'Words '.repeat(30) }),
        )
        await open(THREAD, thread(many))
        for (let i = 0; i < 400 && saved().length < MAX_PER_ARRIVAL; i++)
            await vi.advanceTimersByTimeAsync(SEND_EVERY_MS)
        expect(saved()).toHaveLength(MAX_PER_ARRIVAL)
        expect(slices.length).toBeGreaterThan(1)
        // The slice's budget, and the one comment read past it
        expect(Math.max(...slices)).toBeLessThan(25)
    })

    it('reduces the words to what markdown makes, links images, and keeps spoilers as spoilers', async () => {
        await open(
            THREAD,
            thread([
                comment('t1_a', {
                    html:
                        '<p class="big">See <a href="https://example.com/" onclick="x()">this</a> ' +
                        '<img src="https://i.redd.it/x.gif" alt="gif"> and <shreddit-spoiler>the end</shreddit-spoiler></p>' +
                        '<script>alert(1)</script><a href="javascript:alert(1)">bad</a>',
                }),
            ]),
        )
        expect(saved()[0].html).toBe(
            '<div><p>See <a href="https://example.com/">this</a> <a href="https://i.redd.it/x.gif">[image]</a> ' +
                'and <span class="md-spoiler-text">the end</span></p><a>bad</a></div>',
        )
    })

    it('keeps a comment too long once reduced, such as a big table, as its words alone', async () => {
        const rows = Array.from(
            { length: 1200 },
            (_, i) => `<tr><td align="center">${i}</td> <td align="center">x</td></tr>`,
        )
        await open(
            THREAD,
            thread([comment('t1_table', { html: `<table>${rows.join('\n')}</table>` }), comment('t1_next')]),
        )
        const [table, next] = saved()
        expect(table.html.length).toBeLessThanOrEqual(MAX_KEPT_HTML)
        expect(table.html).toMatch(/^<p>0 x 1 x 2 x /)
        expect(next.id).toBe('t1_next')
    })

    it('keeps a GIF or a video as a link that says so, since Reddit plays it with no words', async () => {
        const gif =
            '<div><a href="https://external-preview.redd.it/a.gif?auto=webp" rel="noopener ugc"><div>' +
            '<shreddit-async-loader><shreddit-player src="https://external-preview.redd.it/a.gif?format=mp4" gif>' +
            '<source src="https://external-preview.redd.it/a.gif?format=mp4"></shreddit-player></shreddit-async-loader>' +
            '</div></a></div>'
        const video = '<p>Look <shreddit-player src="https://v.redd.it/x/HLS.m3u8"></shreddit-player></p>'
        await open(THREAD, thread([comment('t1_gif', { html: gif }), comment('t1_video', { html: video })]))
        const [kept, played] = saved()
        expect(kept.html).toContain('href="https://external-preview.redd.it/a.gif?auto=webp"')
        expect(kept.html).toContain('[gif]')
        expect(played.html).toContain('<a href="https://v.redd.it/x/HLS.m3u8">[video]</a>')
        expect(sentOf('archive-drop')).toEqual([])
    })

    it('reads nothing on a page Chrome prerendered until it’s shown', async () => {
        await open(THREAD, thread([comment('t1_a')]), { prerendering: true })
        expect(sent).toEqual([])
        Object.defineProperty(document, 'prerendering', { value: false, configurable: true })
        document.dispatchEvent(new window.Event('prerenderingchange'))
        await settle()
        expect(savedIds()).toEqual(['t1_a'])
    })

    it('sends nothing while the background says the archive is off', async () => {
        answers['archive-state'] = { ok: false, error: 'off' }
        await open(THREAD, thread([comment('t1_a')]))
        expect(sent.map(m => m.action)).toEqual(['archive-state'])
    })

    // A community's front page is a page of posts (archive-posts.ts), whose
    // cards are each in an <article>: a thread's post and comments drawn
    // there are neither. A profile page asks whether it's kept
    // (archive-profile.ts), and keeps nothing the background doesn't say to.
    it('saves nothing on a profile it isn’t told to keep, nor a thread drawn on a community’s page of posts', async () => {
        await open('/user/someone/', thread([comment('t1_a')]))
        expect(sent).toEqual([{ action: 'archive-state', profile: 'someone' }])
        sent = []
        await open('/r/pics/', thread([comment('t1_a')]))
        expect(sent).toEqual([{ action: 'archive-state' }])
    })
})

describe('tombstones on new reddit', () => {
    const copy = { id: 't1_removed', author: 'someone', html: '<p>The removed words</p>', readAt: CREATED_MS }
    const withCopy = () => {
        answers['archive-show'] = ({ ids }) => ({ ok: true, copies: ids.includes(copy.id) ? [copy] : [], later: [] })
    }

    it('asks about a moderator’s tombstone under the thread’s post, and fills it in', async () => {
        withCopy()
        await open(
            THREAD,
            thread([
                comment('t1_removed', { kind: 'removed', replies: comment('t1_reply', { parent: 't1_removed' }) }),
            ]),
        )
        expect(sentOf('archive-show')).toEqual([{ action: 'archive-show', post: POST, ids: ['t1_removed'] }])
        const host = keptCopyOf('t1_removed')
        expect(host).toBeTruthy()
        // Inside the tombstone, above its buttons, not below its replies
        expect(host.nextElementSibling.getAttribute('slot')).toBe('actionRow')
        // Closed: the page's scripts get no root through it
        expect(host.shadowRoot).toBeNull()
        expect(tombstone('t1_removed').querySelector('details').hasAttribute('open')).toBe(true)
    })

    // Its copy comes with the page, never with the first save of what the
    // page read (the user, 12-09; the rule of 12-02, rule_copies_at_once)
    it('asks about a moderator’s tombstone and Reddit’s mark as the slice that read them ends, before the first save', async () => {
        answers['archive-show'] = ({ ids }) => ({
            ok: true,
            copies: ids.map(id => ({ ...copy, id })),
            later: [],
        })
        await open(
            THREAD,
            thread([comment('t1_removed', { kind: 'removed' }), comment('t1_red', { kind: 'reddit' }), comment('t1_live')]),
            { wait: false },
        )
        await vi.advanceTimersByTimeAsync(0)
        expect(sentOf('archive-show')).toEqual([
            { action: 'archive-show', post: POST, ids: ['t1_removed', 't1_red'], reddit: { t1_red: NOT_EDITED } },
        ])
        expect(keptCopyOf('t1_removed')).toBeTruthy()
        expect(keptCopyOf('t1_red')).toBeTruthy()
        expect(sentOf('archive-save')).toEqual([])
        await vi.advanceTimersByTimeAsync(SEND_EVERY_MS + 10)
        expect(savedIds()).toEqual(['t1_live'])
        expect(sentOf('archive-show')).toHaveLength(1)
    })

    // A tombstone Reddit adds later, as its "more replies" brings it
    it('asks about a tombstone Reddit adds later as the slice that reads it ends', async () => {
        withCopy()
        await open(THREAD, thread([comment('t1_a')]))
        expect(sentOf('archive-show')).toEqual([])
        addToTree(comment('t1_removed', { kind: 'removed', parent: 't1_a' }))
        await vi.advanceTimersByTimeAsync(0)
        expect(sentOf('archive-show')).toEqual([{ action: 'archive-show', post: POST, ids: ['t1_removed'] }])
        expect(keptCopyOf('t1_removed')).toBeTruthy()
    })

    // Reddit's own removal ("Reddit's own removals" in
    // SUBREDDIT-REMOVALS-PLAN-2026-12.md): asked about as a removal is, naming
    // the edit each one's row shows, for the background's edit rule
    it('asks about the comments Reddit removed itself, with the edit each one’s row shows, and keeps nothing of them as words', async () => {
        await open(
            THREAD,
            thread([
                comment('t1_red', { kind: 'reddit', replies: comment('t1_reply', { parent: 't1_red' }) }),
                comment('t1_edited', { kind: 'reddit', edited: '2026-11-27T08:01:02.345Z' }),
                comment('t1_untimed', { kind: 'reddit', edited: true }),
                comment('t1_removed', { kind: 'removed' }),
            ]),
        )
        expect(sentOf('archive-show')).toEqual([
            {
                action: 'archive-show',
                post: POST,
                ids: ['t1_red', 't1_edited', 't1_untimed', 't1_removed'],
                reddit: {
                    t1_red: NOT_EDITED,
                    t1_edited: Date.UTC(2026, 10, 27, 8, 1, 2, 345),
                    t1_untimed: EDITED_UNTIMED,
                },
            },
        ])
        expect(savedIds()).toEqual(['t1_reply'])
        expect(sentOf('archive-drop')).toEqual([])
    })

    it.each([
        ['on the reader’s own comment', { kind: 'reddit', author: 'Me' }],
        ['with "[unavailable]" for its author', { kind: 'reddit', author: '[unavailable]' }],
        [
            'with a slot on its notice’s box',
            { kind: 'reddit' },
            c => c.replace('<div class="md">', '<div class="md" slot="notice">'),
        ],
        [
            'with only start-md and px-md for classes',
            { kind: 'reddit' },
            c => c.replace('<div class="md">', '<div class="start-md px-md">'),
        ],
        ['without its post', { kind: 'reddit' }, c => c.replace(/ postid="[^"]*"/, '')],
        // Its words box still carries a slot, so nothing matches (Review 34, finding 141)
        [
            'on a live comment whose words slot Reddit renamed',
            { redditClasses: true },
            c => c.replace('slot="comment"', 'slot="comment-text"'),
        ],
    ])('reads no mark of Reddit’s %s: nothing asked, kept or dropped', async (_, options, change = c => c) => {
        answers['archive-show'] = () => {
            throw new Error('asked')
        }
        await open(THREAD, thread([change(comment('t1_x', options))]))
        // The thread's post, read live at its top, is kept on its own (Step 3)
        const postOnly = m => m.action === 'archive-save' && !m.comments.length && m.posts?.length === 1
        expect(sent.filter(m => !['archive-state', 'archive-kept'].includes(m.action) && !postOnly(m))).toEqual([])
    })

    it('fills in nothing for an author’s deletion, and drops its copy', async () => {
        withCopy()
        await open(THREAD, thread([comment('t1_removed', { kind: 'deleted' })]))
        expect(sentOf('archive-show')).toEqual([])
        expect(sentOf('archive-drop')).toEqual([{ action: 'archive-drop', post: POST, ids: ['t1_removed'] }])
        expect(keptCopyOf('t1_removed')).toBeNull()
    })

    it.each([
        ['without its post', c => c.replace(/ postid="[^"]*"/, ''), []],
        ['without its permalink', c => c.replace(/ permalink="[^"]*"/, ''), []],
        // As an account deleted since leaves its comments, so it's kept, though
        // its words never replace a copy's (archive-store.ts)
        [
            'with words of its own',
            c => c.replace('<div class="md">', '<div slot="comment"><p>x</p></div><div class="md">'),
            ['t1_removed'],
        ],
    ])('reads a tombstone %s as unknown: nothing asked, filled or dropped', async (_, change, kept) => {
        withCopy()
        await open(THREAD, thread([change(comment('t1_removed', { kind: 'removed' }))]))
        expect(sent.filter(m => !['archive-state', 'archive-kept', 'archive-save'].includes(m.action))).toEqual([])
        expect(savedIds()).toEqual(kept)
    })

    it('fills nothing once the feed names a new mark of an author’s deletion', async () => {
        setMarkupConfig({ authorDeletedAttributes: ['is-gone'] })
        withCopy()
        await open(THREAD, thread([comment('t1_removed', { kind: 'removed', attributes: 'is-gone' })]))
        expect(sentOf('archive-show')).toEqual([])
        expect(sentOf('archive-drop')).toHaveLength(1)
    })

    it('fills only the tombstone reported, still on the page, under the answer’s post', async () => {
        withCopy()
        let answer
        answers['archive-show'] = () => new Promise(resolve => (answer = resolve))
        await open(THREAD, thread([comment('t1_removed', { kind: 'removed' })]))
        // The page moved its tombstone out, and put a forged one in its place
        const real = tombstone('t1_removed')
        real.remove()
        addToTree(comment('t1_removed', { kind: 'removed' }))
        answer({ ok: true, copies: [copy], later: [] })
        await settle()
        expect(document.querySelectorAll(`.${KEPT_COPY}`)).toHaveLength(0)
    })

    it('fills nothing after the tab moved to another thread', async () => {
        let answer
        answers['archive-show'] = () => new Promise(resolve => (answer = resolve))
        await open(THREAD, thread([comment('t1_removed', { kind: 'removed' })]))
        window.location.pathname = '/r/pics/comments/def456/another_title/'
        answer({ ok: true, copies: [copy], later: [] })
        await settle()
        expect(keptCopyOf('t1_removed')).toBeNull()
    })

    it('asks again a minute later about tombstones the background had no turn for', async () => {
        let asked = 0
        answers['archive-show'] = ({ ids }) =>
            ++asked === 1 ? { ok: true, copies: [], later: ids } : { ok: true, copies: [copy], later: [] }
        await open(THREAD, thread([comment('t1_removed', { kind: 'removed' })]))
        expect(keptCopyOf('t1_removed')).toBeNull()
        await vi.advanceTimersByTimeAsync(30 * 1000)
        expect(asked).toBe(1)
        await vi.advanceTimersByTimeAsync(35 * 1000)
        expect(asked).toBe(2)
        expect(keptCopyOf('t1_removed')).toBeTruthy()
    })

    it('never fills a tombstone twice, as when the page puts it back', async () => {
        withCopy()
        await open(THREAD, thread([comment('t1_removed', { kind: 'removed' })]))
        const { fillTombstone } = await import('../../src/src/archive-fill')
        expect(fillTombstone(tombstone('t1_removed'), copy)).toBe(false)
        expect(document.querySelectorAll(`.${KEPT_COPY}`)).toHaveLength(1)
    })

    it('says the copy is the reader’s own and how long ago it was stored, to two units, and on hover that it’s kept in this browser and when', () => {
        // Now is an hour past CREATED_MS: Nov 27, 08:52 UTC
        expect(copyDetail(Date.UTC(2026, 10, 23, 12))).toBe('Your copy, stored 3 days, 21 hours ago')
        expect(copyDetail(Date.UTC(2024, 0, 5, 12))).toBe('Your copy, stored 2 years, 11 months ago')
        expect(copyDetail(CREATED_MS + 60 * 60 * 1000 - 30 * 1000)).toBe('Your copy, stored 30 seconds ago')
        const readAt = Date.UTC(2026, 10, 23, 12)
        const title = copyDetailTitle({ readAt })
        expect(title.startsWith('Stored locally in this browser when you read it, ')).toBe(true)
        expect(title).toContain('2026')
        // Where a copy no thread page showed was read (Steps 2 and 4)
        expect(copyDetailTitle({ readAt, listingOnly: true, subreddit: 'Pics' })).toMatch(
            /^Stored locally in this browser when you read it on r\/Pics's comment page, .*2026/,
        )
        expect(copyDetailTitle({ readAt, profileOnly: 'visit', author: 'someone' })).toMatch(
            /^Stored locally in this browser when you read it on u\/someone's profile, .*2026/,
        )
        expect(copyDetailTitle({ readAt, profileOnly: 'watch', author: 'someone' })).toMatch(
            /^Stored locally in this browser while watching u\/someone, .*2026/,
        )
    })

    it('fills a tombstone Reddit draws anew on the same page, as when the sort changes', async () => {
        withCopy()
        await open(THREAD, thread([comment('t1_removed', { kind: 'removed' })]))
        expect(keptCopyOf('t1_removed')).toBeTruthy()
        // The new sort's tree takes the old one's place, at the same address
        const fresh = document.createElement('div')
        fresh.innerHTML = commentTree([comment('t1_removed', { kind: 'removed' })])
        document.querySelector('shreddit-comment-tree').replaceWith(...fresh.childNodes)
        expect(keptCopyOf('t1_removed')).toBeNull()
        await settle()
        expect(sentOf('archive-show')).toHaveLength(2)
        expect(keptCopyOf('t1_removed')).toBeTruthy()
    })

    // A tombstone's row of who wrote it and its notice, as Reddit drew them
    const asDrawn = (html, id) => {
        const { document: drawn } = parseHTML(`<html><body>${html}</body></html>`)
        const own = drawn.querySelector(`shreddit-comment[thingid="${id}"]`)
        return [own.querySelector('[slot="commentMeta"]').outerHTML, own.querySelector('.md').outerHTML]
    }
    const asShown = id => [
        tombstone(id).querySelector('[slot="commentMeta"]').outerHTML,
        tombstone(id).querySelector('.md').outerHTML,
    ]
    // What a copy leaves in its tombstone: the parts of Reddit's it hides, and who wrote it
    const leftIn = id =>
        [...tombstone(id).querySelectorAll('[data-rev-hidden], .rev-kept-byline')].filter(
            el => el.closest('shreddit-comment') === tombstone(id),
        )

    it('takes Reddit’s row and notice out of sight while the copy is in their place', async () => {
        withCopy()
        await open(THREAD, thread([comment('t1_removed', { kind: 'removed' })]))
        expect(leftIn('t1_removed').map(el => el.className || el.getAttribute('slot'))).toEqual([
            'commentMeta',
            'rev-kept-byline',
            'md',
        ])
        expect(tombstone('t1_removed').querySelector('.md').getAttribute('data-rev-hidden')).toBe('t1_removed')
    })

    it('puts who wrote it in the slot of Reddit’s row where the comment draws its rows in its own shadow root, as on Reddit’s pages of 2025', async () => {
        withCopy()
        const html = thread([slottedTombstone('t1_removed')])
        await open(THREAD, html)
        const own = tombstone('t1_removed')
        expect([...own.children].map(el => el.className || el.getAttribute('slot'))).toEqual([
            'commentMeta',
            'rev-kept-byline',
            'md',
            KEPT_COPY,
            'actionRow',
        ])
        const [row, byline, notice, host] = own.children
        expect([row.style.display, notice.style.display]).toEqual(['none', 'none'])
        // In the row's slot, Reddit's folded comment still says who wrote it;
        // the copy goes with the words, as the notice did
        expect([byline.getAttribute('slot'), byline.getAttribute('data-rev-copy')]).toEqual([
            'commentMeta',
            't1_removed',
        ])
        expect(host.hasAttribute('slot')).toBe(false)
        // Turned off, Reddit's tombstone as it drew it
        tabListeners.forEach(listener => listener({ action: ARCHIVE_CHANGED, on: false, reset: true }))
        expect(leftIn('t1_removed')).toEqual([])
        expect(asShown('t1_removed')).toEqual(asDrawn(html, 't1_removed'))
    })

    it('opens a comment Reddit folded in its own shadow root, as on its pages of 2025, so the copy shows at once, and the comment it’s a reply in', async () => {
        answers['archive-show'] = ({ ids }) => ({
            ok: true,
            copies: ids.filter(id => id === 't1_reply').map(id => ({ ...copy, id })),
            later: [],
        })
        const reply = slottedTombstone('t1_reply', { parent: 't1_removed', attributes: 'slot="children-t1_removed-0"' })
        await open(THREAD, thread([slottedTombstone('t1_removed', { replies: reply })]), { wait: false })
        // Each drawn by Reddit's script in its own shadow root, folded
        const folds = ['t1_removed', 't1_reply'].map(id => {
            const root = tombstone(id).attachShadow({ mode: 'open' })
            root.innerHTML = '<details><summary><slot name="commentMeta"></slot></summary><slot></slot></details>'
            return root.querySelector('details')
        })
        expect(keptCopyOf('t1_reply')).toBeNull()
        await settle()
        expect(keptCopyOf('t1_reply')).toBeTruthy()
        expect(folds.map(details => details.hasAttribute('open'))).toEqual([true, true])
    })

    it.each([
        ['turned off', { on: false, reset: true }],
        ['cleared', { on: true, reset: true }],
    ])(
        'takes shown copies down when the archive is %s, from the nodes Back would put back too, and gives Reddit its tombstone as it drew it',
        async (_, change) => {
            withCopy()
            const html = thread([comment('t1_removed', { kind: 'removed' })])
            await open(THREAD, html)
            // Reddit has moved on within the page, keeping this thread's nodes for Back
            const main = document.querySelector('main')
            const left = [...main.childNodes]
            left.forEach(node => node.remove())
            tabListeners.forEach(listener => listener({ action: ARCHIVE_CHANGED, ...change }))
            main.append(...left)
            expect(tombstone('t1_removed')).toBeTruthy()
            expect(keptCopyOf('t1_removed')).toBeNull()
            expect(leftIn('t1_removed')).toEqual([])
            expect(asShown('t1_removed')).toEqual(asDrawn(html, 't1_removed'))
        },
    )

    it('takes down only the copies another tab dropped, giving back only their tombstones, not a reply’s inside one', async () => {
        answers['archive-show'] = ({ ids }) => ({ ok: true, copies: ids.map(id => ({ ...copy, id })), later: [] })
        const html = thread([
            comment('t1_removed', {
                kind: 'removed',
                replies: comment('t1_reply', { kind: 'removed', parent: 't1_removed' }),
            }),
            comment('t1_kept', { kind: 'removed' }),
        ])
        await open(THREAD, html)
        expect(document.querySelectorAll(`.${KEPT_COPY}`)).toHaveLength(3)
        tabListeners.forEach(listener => listener({ action: ARCHIVE_DROPPED, ids: ['t1_removed'] }))
        expect(keptCopyOf('t1_removed')?.closest('shreddit-comment')).not.toBe(tombstone('t1_removed'))
        expect(leftIn('t1_removed')).toEqual([])
        expect(asShown('t1_removed')).toEqual(asDrawn(html, 't1_removed'))
        for (const id of ['t1_reply', 't1_kept']) {
            expect(keptCopyOf(id)).toBeTruthy()
            expect(leftIn(id)).toHaveLength(3)
        }
    })

    it('gives back a filled tombstone as Reddit drew it when its copy is forgotten on the removals page, never as its author’s deletion', async () => {
        answers['archive-show'] = ({ ids }) => ({ ok: true, copies: ids.map(id => ({ ...copy, id })), later: [] })
        const html = thread([
            comment('t1_removed', {
                kind: 'removed',
                replies: comment('t1_reply', { kind: 'removed', parent: 't1_removed' }),
            }),
        ])
        await open(THREAD, html)
        tabListeners.forEach(listener => listener({ action: ARCHIVE_FORGOTTEN, ids: ['t1_removed'] }))
        expect(keptCopyOf('t1_removed')?.closest('shreddit-comment')).not.toBe(tombstone('t1_removed'))
        expect(leftIn('t1_removed')).toEqual([])
        expect(asShown('t1_removed')).toEqual(asDrawn(html, 't1_removed'))
        expect(keptCopyOf('t1_reply')).toBeTruthy()
        expect(sentOf('archive-drop')).toEqual([])
    })

    it('shows again what an earlier run hid in Reddit’s tombstones, as after an update injects it again', async () => {
        answers['archive-show'] = { ok: true, copies: [], later: [] }
        const drawn = comment('t1_removed', { kind: 'removed' })
        const html = thread([drawn])
        const hid = drawn
            .replace(
                '<div slot="commentMeta">',
                '<div slot="commentMeta" data-rev-hidden="t1_removed" style="display:none">',
            )
            .replace('</summary>', '<div class="rev-kept-byline" data-rev-copy="t1_removed"></div></summary>')
            .replace('<div class="md">', '<div class="md" data-rev-hidden="t1_removed" style="display:none">')
        await open(THREAD, thread([hid]))
        expect(leftIn('t1_removed')).toEqual([])
        expect(asShown('t1_removed')).toEqual(asDrawn(html, 't1_removed'))
    })

    it('removes a "view on Reveddit" link from a tombstone it fills', async () => {
        withCopy()
        const linked = comment('t1_removed', { kind: 'removed' }).replace(
            '<div class="col-start-2"><div slot="actionRow">',
            '<div class="RevedditLink"><a href="https://www.reveddit.com/">view on Reveddit</a></div><div class="col-start-2"><div slot="actionRow">',
        )
        await open(THREAD, thread([linked]))
        expect(keptCopyOf('t1_removed')).toBeTruthy()
        expect(tombstone('t1_removed').querySelector('.RevedditLink')).toBeNull()
    })
})

describe('old reddit', () => {
    it('saves its comments, and fills in none of its tombstones', async () => {
        answers['archive-show'] = () => {
            throw new Error('asked')
        }
        await open(
            THREAD,
            oldThread([
                oldComment('t1_a', { replies: oldComment('t1_b', { author: 'replier' }) }),
                oldComment('t1_removed', { kind: 'removed' }),
                oldComment('t1_mine', { author: 'me' }),
            ]),
            { newReddit: false },
        )
        expect(saved()).toEqual([
            expect.objectContaining({
                id: 't1_a',
                post: POST,
                parent: POST,
                subreddit: 'pics',
                created: Date.UTC(2026, 10, 27, 7, 52, 53),
            }),
            expect.objectContaining({ id: 't1_b', parent: 't1_a', author: 'replier', html: '<p>Words</p>' }),
        ])
        expect(sentOf('archive-show')).toEqual([])
        expect(sentOf('archive-drop')).toEqual([])
    })

    it('keeps the score old reddit shows, as the reader voted, but not one its community hides', async () => {
        await open(
            THREAD,
            oldThread([
                oldComment('t1_a', { score: 42 }),
                oldComment('t1_up', { score: 43, vote: 'likes' }),
                oldComment('t1_down', { score: 41, vote: 'dislikes' }),
                oldComment('t1_hidden', { scoreHidden: true }),
            ]),
            { newReddit: false },
        )
        expect(Object.fromEntries(saved().map(c => [c.id, c.score]))).toEqual({
            t1_a: 42,
            t1_up: 43,
            t1_down: 41,
            t1_hidden: undefined,
        })
    })

    it('drops the copy of a comment its page shows deleted, or its author erased by an edit', async () => {
        await open(
            THREAD,
            oldThread([
                oldComment('t1_deleted', { kind: 'deleted' }),
                oldComment('t1_erased', { text: '[removed]' }),
                // Reddit's stand-in outside Reddit's box: typed by its author
                oldComment('t1_typed', { text: '[ Removed by Reddit ]' }),
            ]),
            { newReddit: false },
        )
        expect(sentOf('archive-drop')).toEqual([
            { action: 'archive-drop', post: POST, ids: ['t1_deleted', 't1_erased', 't1_typed'] },
        ])
        expect(savedIds()).toEqual([])
    })

    // Reddit's box (admin_takedown) is tested before an erasure: Reddit's
    // stand-in in it is never words, nor its author's edit
    it('never keeps or drops a comment in Reddit’s own box, with its author or without', async () => {
        await open(
            THREAD,
            oldThread([
                oldComment('t1_red', { kind: 'reddit' }),
                oldComment('t1_anon', { kind: 'reddit' }).replace(/ data-author="[^"]*"/, ''),
                oldComment('t1_text', { kind: 'reddit', text: '[removed]' }),
            ]),
            { newReddit: false },
        )
        expect(savedIds()).toEqual([])
        expect(sentOf('archive-drop')).toEqual([])
    })

    it('saves no parent for the top comment of a single comment’s thread', async () => {
        await open(`${THREAD}a/`, oldThread([oldComment('t1_a')]), { newReddit: false })
        expect(saved().map(c => [c.id, c.parent])).toEqual([['t1_a', '']])
    })

    it('skips a copy the extension placed, which has no author', async () => {
        await open(
            THREAD,
            oldThread([
                '<div class="thing comment rev-inserted-comment" data-fullname="t1_placed"><div class="rev-rec-entry">x</div></div>',
            ]),
            { newReddit: false },
        )
        expect(sent.filter(m => !['archive-state', 'archive-kept'].includes(m.action))).toEqual([])
    })
})

// A moderator's view of a thread (K2): Reddit shows a moderator a removed
// comment whole, with its mark (the moderator round's saves 06 to 11b of
// 12-04). Kept as read live, it would clear its known removal (keepComments),
// so it's neither kept nor changed, and nothing is sent for it; the thread's
// other comments are kept as usual, an approved one too, which a moderator's
// read still clears.
describe('a moderator’s view of a thread (K2)', () => {
    it('neither keeps nor changes a comment new reddit marks removed, on its element or its row, the row drawn or in its template', async () => {
        await open(
            THREAD,
            thread([
                comment('t1_both', { verdict: 'MOD_REMOVED' }),
                comment('t1_row', { verdict: 'MOD_REMOVED', verdictOn: 'row' }),
                comment('t1_tpl', { verdict: 'MOD_REMOVED', verdictOn: 'row', rowIn: 'template' }),
                comment('t1_el', { verdict: 'MOD_REMOVED', verdictOn: 'element' }),
                comment('t1_erased', { verdict: 'MOD_REMOVED', text: '[deleted]' }),
                comment('t1_parent', { replies: comment('t1_child', { parent: 't1_parent', verdict: 'MOD_REMOVED' }) }),
                comment('t1_approved', { verdict: 'MOD_APPROVED' }),
                comment('t1_empty', { verdict: '' }),
                comment('t1_live'),
            ]),
        )
        expect(savedIds()).toEqual(['t1_parent', 't1_approved', 't1_empty', 't1_live'])
        expect(sentOf('archive-drop')).toEqual([])
    })

    it('neither keeps nor changes one old reddit marks spam, a moderator’s removal or a filter’s, and keeps an approved one', async () => {
        await open(
            THREAD,
            oldThread([
                oldComment('t1_mod', { spam: true, canBan: true, text: 'Shown whole' }),
                oldComment('t1_filtered', { spam: true, canBan: true, text: '[ removed ]' }),
                oldComment('t1_erased', { spam: true, canBan: true, text: '[deleted]' }),
                oldComment('t1_approved', { canBan: true }),
                oldComment('t1_live', { canBan: true }),
            ]),
            { newReddit: false },
        )
        expect(savedIds()).toEqual(['t1_approved', 't1_live'])
        expect(sentOf('archive-drop')).toEqual([])
    })

    it('leaves out a comment carrying a mark the feed adds, the built-in one still, and keeps one whose attribute holds another value', async () => {
        setMarkupConfig({
            removalMarks: [
                { name: 'moderation-verdict', values: ['MOD_FILTERED'] },
                { name: 'removal-state', values: ['GONE'] },
            ],
        })
        await open(
            THREAD,
            thread([
                comment('t1_filtered', { verdict: 'MOD_FILTERED', verdictOn: 'row', rowIn: 'template' }),
                comment('t1_removed', { verdict: 'MOD_REMOVED' }),
                comment('t1_gone', { attributes: 'removal-state="GONE"' }),
                comment('t1_other', { attributes: 'removal-state="OTHER"' }),
                comment('t1_bare', { attributes: 'removal-state' }),
            ]),
        )
        expect(savedIds()).toEqual(['t1_other', 't1_bare'])
    })

    it('leaves out an old reddit comment with a class the feed adds', async () => {
        setMarkupConfig({ removalClasses: ['filtered'] })
        const filtered = oldComment('t1_filtered', { canBan: true }).replace(' comment "', ' filtered comment "')
        await open(
            THREAD,
            oldThread([filtered, oldComment('t1_spam', { spam: true, canBan: true }), oldComment('t1_live')]),
            {
                newReddit: false,
            },
        )
        expect(savedIds()).toEqual(['t1_live'])
    })
})

describe('the background’s word', () => {
    it('stops at once when the archive is turned off, and on again reads what it hadn’t', async () => {
        await open(THREAD, thread([comment('t1_a')]))
        sent = []
        tabListeners.forEach(listener => listener({ action: ARCHIVE_CHANGED, on: false, reset: true }))
        addToTree(comment('t1_late'))
        await settle()
        expect(sent).toEqual([])
        tabListeners.forEach(listener => listener({ action: ARCHIVE_CHANGED, on: true, reset: false }))
        await settle()
        // t1_a was read and sent before: read again, it would stamp the page's old words as new
        expect(savedIds()).toEqual(['t1_late'])
    })

    it('sends every drop when the page is left, however many', async () => {
        await open(THREAD, thread([]))
        addToTree(Array.from({ length: 120 }, (_, i) => comment(`t1_d${i.toString(36)}`, { kind: 'deleted' })).join(''))
        await vi.advanceTimersByTimeAsync(50)
        expect(sentOf('archive-drop')).toEqual([])
        // The next page arrival sends what this one read, all of it
        window.location.pathname = OTHER_THREAD
        await startArchive(true)
        const drops = sentOf('archive-drop')
        expect(new Set(drops.flatMap(m => m.ids)).size).toBe(120)
        expect(drops.every(m => m.post === POST && m.ids.length <= 50)).toBe(true)
    })

    it('drops what it read but hadn’t sent when the copies are cleared', async () => {
        await open(THREAD, thread([]))
        addToTree(comment('t1_a'))
        await vi.advanceTimersByTimeAsync(50)
        tabListeners.forEach(listener => listener({ action: ARCHIVE_CHANGED, on: true, reset: true }))
        await settle()
        expect(savedIds()).toEqual([])
    })

    it('sends what it read at once when the tab is hidden', async () => {
        await open(THREAD, thread([]))
        addToTree(comment('t1_a'))
        await vi.advanceTimersByTimeAsync(50)
        expect(savedIds()).toEqual([])
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
        document.dispatchEvent(new window.Event('visibilitychange'))
        expect(savedIds()).toEqual(['t1_a'])
    })
})

describe('Reddit’s times', () => {
    it('read the same in every engine, by a pattern', () => {
        expect(utcMs('2026-04-01T07:52:53.242000+0000')).toBe(Date.UTC(2026, 3, 1, 7, 52, 53, 242))
        expect(utcMs('2026-04-01T08:19:32.758Z')).toBe(Date.UTC(2026, 3, 1, 8, 19, 32, 758))
        expect(utcMs('2021-01-28T22:46:58+00:00')).toBe(Date.UTC(2021, 0, 28, 22, 46, 58))
        expect(utcMs('2021-01-28T22:46:58+05:00')).toBe(0)
        expect(utcMs('yesterday')).toBe(0)
    })
})

// Phase 2 (archive-missing.ts): which comments read here the thread leaves out,
// where nothing on the page could still hide them, ancestors first, and those
// with no place known once the whole thread shows
describe('a thread’s title, sent with its comments for the removals page', () => {
    const titlesSent = () => sentOf('archive-save').map(({ post, title }) => ({ post, title }))

    it('reads new reddit’s post title, its spaces as one', async () => {
        await open(THREAD, thread([comment('t1_a')], { title: 'Why did  the Romans\n build roads?' }))
        expect(titlesSent()).toEqual([{ post: POST, title: 'Why did the Romans build roads?' }])
    })

    it('reads old reddit’s post title', async () => {
        await open(THREAD, oldThread([oldComment('t1_a')], { title: 'Why did the Romans build roads?' }), {
            newReddit: false,
        })
        expect(titlesSent()).toEqual([{ post: POST, title: 'Why did the Romans build roads?' }])
    })

    it.each([
        ['a moderator’s stand-in', '[ Removed by moderator ]'],
        ['Reddit’s stand-in', '[ Removed by Reddit ]'],
        ['old reddit’s stand-in', '[removed]'],
        ['an author’s deletion', '[deleted by user]'],
        ['none at all', ''],
        ['one longer than any title', 'x'.repeat(601)],
    ])('sends none for %s', async (_, title) => {
        await open(THREAD, thread([comment('t1_a')], { title }))
        expect(savedIds()).toEqual(['t1_a'])
        expect(titlesSent()).toEqual([{ post: undefined, title: undefined }])
    })

    it('sends none with no comment to save, only the post read live at the top (Step 3)', async () => {
        await open(THREAD, thread([comment('t1_rem', { kind: 'removed' })]))
        expect(sentOf('archive-save')).toEqual([
            { action: 'archive-save', comments: [], post: POST, posts: [expect.objectContaining({ id: POST })] },
        ])
    })
})

describe('what the page leaves out, as counted', () => {
    const page = ({
        on = [],
        loaded = true,
        complete = [],
        single = false,
        focus = [],
        removals = [],
        whole = false,
    } = {}) => ({
        has: id => on.includes(id),
        showsAllReplies: id => complete.includes(id),
        topLevelLoaded: loaded,
        single,
        underFocus: id => focus.includes(id),
        removals,
        wholeThread: whole,
    })

    it.each([
        [
            'under a comment showing all its replies',
            [{ id: 't1_b', parent: 't1_a' }],
            { on: ['t1_a'], complete: ['t1_a'] },
            ['t1_b'],
        ],
        ['not under a comment with replies still to load', [{ id: 't1_b', parent: 't1_a' }], { on: ['t1_a'] }, []],
        ['at the top level once it has loaded', [{ id: 't1_top', parent: POST }], {}, ['t1_top']],
        ['not at the top level while more is to load', [{ id: 't1_top', parent: POST }], { loaded: false }, []],
        ['not at the top level of a single comment’s view', [{ id: 't1_top', parent: POST }], { single: true }, []],
        [
            'a chain, every member, ancestors first, under the nearest comment on the page',
            [
                { id: 't1_c', parent: 't1_b' },
                { id: 't1_b', parent: 't1_a' },
            ],
            { on: ['t1_a'], complete: ['t1_a'] },
            ['t1_b', 't1_c'],
        ],
        [
            'old reddit’s "[removed]", which is on the page',
            [{ id: 't1_rem', parent: POST }],
            { on: ['t1_rem'], removals: ['t1_rem'] },
            ['t1_rem'],
        ],
        [
            'in a single comment’s view, only under the focused comment, not under a parent shown for context',
            [
                { id: 't1_s', parent: 't1_p' },
                { id: 't1_m', parent: 't1_f' },
            ],
            { on: ['t1_p', 't1_f'], complete: ['t1_p', 't1_f'], single: true, focus: ['t1_f'] },
            ['t1_m'],
        ],
        [
            'whatever a check said of it before, which decides only whether it’s checked again',
            [{ id: 't1_b', parent: 't1_a', checkedAt: CREATED_MS }],
            { on: ['t1_a'], complete: ['t1_a'] },
            ['t1_b'],
        ],
        [
            'a bare record of a comment its author deleted, as the ancestor of a copy, ahead of it',
            [
                { id: 't1_r', parent: 't1_d' },
                { id: 't1_d', parent: POST, deleted: true },
            ],
            {},
            ['t1_d', 't1_r'],
        ],
        ['never a bare record on its own', [{ id: 't1_d', parent: POST, deleted: true }], {}, []],
        [
            'never a bare record over a reply the page shows',
            [
                { id: 't1_d', parent: POST, deleted: true },
                { id: 't1_r', parent: 't1_d' },
            ],
            { on: ['t1_r'] },
            [],
        ],
        [
            'never a bare record for old reddit’s "[removed]"',
            [{ id: 't1_d', parent: POST, deleted: true }],
            { on: ['t1_d'], removals: ['t1_d'] },
            [],
        ],
    ])('in place: %s', (_, kept, view, inPlace) => {
        expect(missingCandidates(kept, page(view))).toEqual({ inPlace, orphans: [], parents: new Map(), held: [] })
    })

    it.each([
        ['a parent neither kept nor on the page', { id: 't1_b', parent: 't1_nobody' }],
        ['no parent known', { id: 't1_b', parent: '' }],
    ])('with %s: listed apart once the whole thread shows, and not before', (_, ref) => {
        expect(missingCandidates([ref], page({ whole: true }))).toEqual({
            inPlace: [],
            orphans: ['t1_b'],
            parents: new Map(),
            held: [],
        })
        expect(missingCandidates([ref], page())).toEqual({ inPlace: [], orphans: [], parents: new Map(), held: [] })
    })

    it('lists a bare record apart with the copy under it, never on its own', () => {
        const chain = [
            { id: 't1_d', parent: 't1_nobody', deleted: true },
            { id: 't1_r', parent: 't1_d' },
        ]
        expect(missingCandidates(chain, page({ whole: true }))).toEqual({
            inPlace: [],
            orphans: ['t1_d', 't1_r'],
            parents: new Map(),
            held: [],
        })
        expect(missingCandidates(chain.slice(0, 1), page({ whole: true }))).toEqual({
            inPlace: [],
            orphans: [],
            parents: new Map(),
            held: [],
        })
    })

    // K1: a comment a check found live, which the page leaves out
    const LIVE = CREATED_MS
    it.each([
        ['never the comment itself', [{ id: 't1_live', parent: POST, liveAt: LIVE }], {}, [], []],
        [
            'its reply, under the comment on the page above it',
            [
                { id: 't1_r', parent: 't1_live' },
                { id: 't1_live', parent: 't1_a', liveAt: LIVE },
            ],
            { on: ['t1_a'], complete: ['t1_a'] },
            ['t1_r'],
            [['t1_r', 't1_a']],
        ],
        [
            'its reply at the top level, where it was',
            [
                { id: 't1_r', parent: 't1_live' },
                { id: 't1_live', parent: POST, liveAt: LIVE },
            ],
            {},
            ['t1_r'],
            [['t1_r', POST]],
        ],
        [
            'a reply past two in a row',
            [
                { id: 't1_r', parent: 't1_l2' },
                { id: 't1_l2', parent: 't1_l1', liveAt: LIVE },
                { id: 't1_l1', parent: 't1_a', liveAt: LIVE },
            ],
            { on: ['t1_a'], complete: ['t1_a'] },
            ['t1_r'],
            [['t1_r', 't1_a']],
        ],
        [
            'its reply under a missing comment above it, which comes first',
            [
                { id: 't1_r', parent: 't1_live' },
                { id: 't1_live', parent: 't1_gone', liveAt: LIVE },
                { id: 't1_gone', parent: POST },
            ],
            {},
            ['t1_gone', 't1_r'],
            [['t1_r', 't1_gone']],
        ],
        [
            'its reply under it, where the page shows it',
            [
                { id: 't1_r', parent: 't1_live' },
                { id: 't1_live', parent: POST, liveAt: LIVE },
            ],
            { on: ['t1_live'], complete: ['t1_live'] },
            ['t1_r'],
            [],
        ],
        [
            'not its reply while the comment above may still load it',
            [
                { id: 't1_r', parent: 't1_live' },
                { id: 't1_live', parent: 't1_a', liveAt: LIVE },
            ],
            { on: ['t1_a'] },
            [],
            [['t1_r', 't1_a']],
        ],
        [
            'old reddit’s "[removed]" on it, at once',
            [{ id: 't1_rem', parent: POST, liveAt: LIVE }],
            { on: ['t1_rem'], removals: ['t1_rem'] },
            ['t1_rem'],
            [],
        ],
        [
            'one with a removal known, whatever a check said before',
            [{ id: 't1_rem', parent: POST, liveAt: LIVE, removedAt: LIVE + 1 }],
            {},
            ['t1_rem'],
            [],
        ],
    ])('past one found live: %s', (_, kept, view, inPlace, parents) => {
        expect(missingCandidates(kept, page(view))).toEqual({
            inPlace,
            orphans: [],
            parents: new Map(parents),
            held: [],
        })
    })

    it('lists apart the reply of one found live with no place, never the one found live', () => {
        const kept = [
            { id: 't1_r', parent: 't1_live' },
            { id: 't1_live', parent: 't1_nobody', liveAt: LIVE },
        ]
        expect(missingCandidates(kept, page({ whole: true }))).toEqual({
            inPlace: [],
            orphans: ['t1_r'],
            parents: new Map([['t1_r', 't1_nobody']]),
            held: [],
        })
    })

    // Step 4: a copy kept only while watching its author, not known removed
    const WATCH = { profileOnly: 'watch' }
    it.each([
        [
            'held apart where it would be in place, never drawn',
            [{ id: 't1_w', parent: 't1_a', ...WATCH }],
            { on: ['t1_a'], complete: ['t1_a'] },
            { inPlace: [], held: ['t1_w'] },
        ],
        [
            'not named while the page may still load it',
            [{ id: 't1_w', parent: 't1_a', ...WATCH }],
            { on: ['t1_a'] },
            { inPlace: [], held: [] },
        ],
        [
            'held apart where its place isn’t known, once the whole thread shows',
            [{ id: 't1_w', parent: 't1_nobody', ...WATCH }],
            { whole: true },
            { inPlace: [], held: ['t1_w'] },
        ],
        [
            'its reply in place under the nearest ancestor past it, passed through for placing',
            [
                { id: 't1_r', parent: 't1_w' },
                { id: 't1_w', parent: 't1_a', ...WATCH },
            ],
            { on: ['t1_a'], complete: ['t1_a'] },
            { inPlace: ['t1_r'], held: ['t1_w'], parents: [['t1_r', 't1_a']] },
        ],
        [
            'its reply at the top level, past two, one found live',
            [
                { id: 't1_r', parent: 't1_w' },
                { id: 't1_w', parent: 't1_live', ...WATCH },
                { id: 't1_live', parent: POST, liveAt: CREATED_MS },
            ],
            {},
            // Itself past the one found live, for when it's drawn
            {
                inPlace: ['t1_r'],
                held: ['t1_w'],
                parents: [
                    ['t1_r', POST],
                    ['t1_w', POST],
                ],
            },
        ],
        [
            'its missing parent in place, ahead, and it held apart',
            [
                { id: 't1_w', parent: 't1_m', ...WATCH },
                { id: 't1_m', parent: 't1_a' },
            ],
            { on: ['t1_a'], complete: ['t1_a'] },
            { inPlace: ['t1_m'], held: ['t1_w'] },
        ],
        [
            'in place once known removed',
            [{ id: 't1_w', parent: 't1_a', ...WATCH, removedAt: CREATED_MS }],
            { on: ['t1_a'], complete: ['t1_a'] },
            { inPlace: ['t1_w'], held: [] },
        ],
        [
            'old reddit’s "[removed]" on it, asked for as a removal',
            [{ id: 't1_w', parent: POST, ...WATCH }],
            { on: ['t1_w'], removals: ['t1_w'] },
            { inPlace: ['t1_w'], held: [] },
        ],
        [
            'one read only on its author’s profile page, shown as any',
            [{ id: 't1_v', parent: 't1_a', profileOnly: 'visit' }],
            { on: ['t1_a'], complete: ['t1_a'] },
            { inPlace: ['t1_v'], held: [] },
        ],
    ])('kept only while watching: %s', (_, kept, view, { inPlace, held, parents = [] }) => {
        const found = missingCandidates(kept, page(view))
        expect(found).toEqual({
            inPlace: view.whole ? [] : inPlace,
            orphans: view.whole ? inPlace : [],
            parents: new Map(parents),
            held,
        })
    })
})

describe('when a copy is checked again on its own', () => {
    const DAY = 24 * 60 * 60 * 1000
    it.each([
        ['never checked', {}, 0, true],
        ['unknown a moment ago', { checkedAt: 0 }, 1000, false],
        ['unknown a day ago', { checkedAt: 0 }, DAY, true],
        ['marked at a time to come, as after the clock went back', { checkedAt: DAY }, 0, true],
        // A removal never is: its author deleting it later still reads as removed
        ['found removed by a check a moment ago', { checkedAt: 0, removedAt: 0 }, 1000, false],
        ['found removed by a check a year ago', { checkedAt: 0, removedAt: 0 }, 365 * DAY, false],
        ['known removed from its tombstone, never checked', { removedAt: 0 }, 0, false],
        ['known removed from its tombstone a year ago', { removedAt: 0 }, 365 * DAY, false],
        ['found removed at a time to come', { checkedAt: DAY, removedAt: DAY }, 0, false],
        // Nor one a check found live, until it's read live or a removal shows (K1)
        ['found live by a check a moment ago', { liveAt: 0 }, 1000, false],
        ['found live by a check a year ago', { liveAt: 0 }, 365 * DAY, false],
    ])('%s', (_, ref, now, due) => {
        const at = CREATED_MS
        const shifted = Object.fromEntries(Object.entries(ref).map(([key, value]) => [key, value + at]))
        expect(dueForCheck(shifted, at + now)).toBe(due)
    })
})

describe('copies of what a thread leaves out, and their checks (Phase 2)', () => {
    // The note and the copies sit in closed shadow roots: each root is kept as
    // it's made, so its words can be read and its buttons pressed
    let roots, realAttach, realScroll, proto
    beforeEach(() => {
        roots = new Map()
        proto = parseHTML('<html></html>').window.HTMLElement.prototype
        realAttach = proto.attachShadow
        realScroll = proto.scrollIntoView
        proto.attachShadow = function (init) {
            const root = realAttach.call(this, init)
            roots.set(this, root)
            return root
        }
        proto.scrollIntoView = vi.fn()
        answers['archive-show'] = ({ ids }) => ({ ok: true, copies: ids.map(copyOf), later: [] })
        answers['archive-check'] = removedAll
    })
    afterEach(() => {
        proto.attachShadow = realAttach
        proto.scrollIntoView = realScroll
    })
    const copyOf = id => ({ id, author: 'someone', html: `<p>Words of ${id}</p>`, readAt: CREATED_MS })
    const verdictsAll =
        verdict =>
        ({ ids }) => ({
            ok: true,
            verdicts: Object.fromEntries(ids.map(id => [id, verdict])),
            copies: [],
            later: [],
        })
    const removedAll = verdictsAll('removed')
    const note = () => [...roots].find(([host]) => host.className === 'rev-archive-note' && host.isConnected)?.[1]
    // linkedom gives a shadow root no text of its own
    const noteText = () => note()?.querySelector('.note')?.textContent || ''
    const keptHere = (...kept) => (answers['archive-kept'] = { ok: true, checks: true, kept })
    const settled = async () => vi.advanceTimersByTimeAsync(STABLE_MS + 50)
    const placed = id => document.querySelector(`.rev-inserted-comment[data-rev-id="${id}"]`)
    const hostOf = id => placed(id)?.querySelector(':scope > .rev-kept-copy')
    const saidOf = host => roots.get(host)?.querySelector('.label')?.textContent || ''
    const asideOf = host => roots.get(host)?.querySelector('.aside')?.textContent || ''
    const buttonOf = host => roots.get(host)?.querySelector('.check')
    const unsettledShows = shown =>
        (answers['archive-show'] = ({ ids, unsettled }) =>
            unsettled ? shown(ids) : { ok: true, copies: [], later: [] })

    // Its tombstone filled at once (12-09), before the next count could take
    // the placed copy down: the comment never shows twice
    it('takes down the copy of a comment shown missing as Reddit draws its tombstone, which takes the copy at once', async () => {
        keptHere({ id: 't1_gone', parent: POST }, { id: 't1_a', parent: POST })
        answers['archive-show'] = ({ ids }) => ({ ok: true, copies: ids.map(copyOf), later: [] })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(hostOf('t1_gone')).toBeTruthy()
        addToTree(comment('t1_gone', { kind: 'removed' }))
        await vi.advanceTimersByTimeAsync(0)
        expect(placed('t1_gone')).toBeNull()
        expect(document.querySelectorAll(`.${KEPT_COPY}`)).toHaveLength(1)
        expect(keptCopyOf('t1_gone')).toBeTruthy()
        await settled()
        expect(document.querySelectorAll(`.${KEPT_COPY}`)).toHaveLength(1)
        expect(keptCopyOf('t1_gone')).toBeTruthy()
    })

    it('shows the copy of a comment the thread no longer shows at once, in its place, and checks it on its own', async () => {
        keptHere({ id: 't1_gone', parent: 't1_a' }, { id: 't1_a', parent: POST })
        let answer
        answers['archive-check'] = () => new Promise(resolve => (answer = resolve))
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(sentOf('archive-show')).toEqual([
            { action: 'archive-show', post: POST, ids: ['t1_gone'], unsettled: true },
        ])
        expect(placed('t1_gone').closest('shreddit-comment').getAttribute('thingid')).toBe('t1_a')
        expect(saidOf(hostOf('t1_gone'))).toBe('Removed or deleted')
        expect(asideOf(hostOf('t1_gone'))).toBe('Checking which…')
        expect(sentOf('archive-check')).toEqual([
            { action: 'archive-check', post: POST, ids: ['t1_gone'], asked: false },
        ])
        answer(removedAll({ ids: ['t1_gone'] }))
        await vi.advanceTimersByTimeAsync(50)
        expect(saidOf(hostOf('t1_gone'))).toBe('Removed by moderators')
        expect(noteText()).toContain("1 comment you read here isn't shown on Reddit now")
    })

    it('shows who wrote each copy, its score and how long ago, as Reddit does, where they’re known', async () => {
        answers['archive-kept'] = {
            ok: true,
            checks: false,
            kept: ['t1_a', 't1_b', 't1_c'].map(id => ({ id, parent: POST })),
        }
        const extra = { t1_a: { score: 42, created: CREATED_MS - 26 * 60 * 60 * 1000 }, t1_b: { score: 1 }, t1_c: {} }
        answers['archive-show'] = ({ ids }) => ({
            ok: true,
            copies: ids.map(id => ({ ...copyOf(id), ...extra[id] })),
            later: [],
        })
        await open(THREAD, thread([comment('t1_x')]))
        await settled()
        const authorOf = id => roots.get(hostOf(id)).querySelector('.author')
        expect(authorOf('t1_a').textContent).toBe('u/someone · 42 points · 1 day, 3 hours ago')
        expect(authorOf('t1_a').querySelector('.when').title).toContain('2026')
        // The time links to the comment's own page, from the thread's address
        // and the comment's id, as Reddit's row links a comment's time
        const when = authorOf('t1_a').querySelector('.when')
        expect([when.tagName, when.getAttribute('href')]).toEqual(['A', '/r/pics/comments/abc123/comment/a/'])
        expect(authorOf('t1_b').textContent).toBe('u/someone · 1 point')
        expect(authorOf('t1_c').textContent).toBe('u/someone')
        // One line: who wrote it, its label, which names the extension on
        // hover, and when it was stored, which says where on hover
        const head = roots.get(hostOf('t1_a')).querySelector('.head')
        expect(head.querySelector('.from')).toBeNull()
        expect(head.firstElementChild).toBe(authorOf('t1_a'))
        expect([...head.children].map(el => el.className)).toEqual(['author', 'label', 'check', 'aside', 'detail'])
        expect(head.querySelector('.label').textContent).toBe('Removed or deleted')
        expect(head.querySelector('.label').title).toBe(
            'Reveddit Real-Time note: not shown on Reddit, removed by a moderator or deleted by its author',
        )
        expect(head.querySelector('.detail').textContent).toBe('Your copy, stored 1 hour ago')
        expect(head.querySelector('.detail').title).toMatch(/^Stored locally in this browser when you read it, .*2026/)
    })

    it('shows the copies and the note as soon as the page arrives, with no wait for the page to settle', async () => {
        keptHere({ id: 't1_gone', parent: 't1_a' }, { id: 't1_a', parent: POST })
        await open(THREAD, thread([comment('t1_a')]), { wait: false })
        await vi.advanceTimersByTimeAsync(0)
        expect(placed('t1_gone')).toBeTruthy()
        expect(note().querySelector('.from').textContent).toBe('Reveddit Real-Time note')
        expect(note().querySelector('.status').textContent).toBe("1 comment you read here isn't shown on Reddit now")
        expect(roots.get(hostOf('t1_gone')).querySelector('.label').title).toMatch(/^Reveddit Real-Time note/)
        expect(roots.get(hostOf('t1_gone')).querySelector('.detail').textContent).toBe('Your copy, stored 1 hour ago')
    })

    it('takes a copy down when Reddit draws its comment after all', async () => {
        keptHere({ id: 't1_gone', parent: 't1_a' }, { id: 't1_a', parent: POST })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(placed('t1_gone')).toBeTruthy()
        const drawn = document.createElement('div')
        drawn.innerHTML = comment('t1_gone', { parent: 't1_a' })
        tombstone('t1_a')
            .querySelector('#comment-children')
            .append(...drawn.childNodes)
        await settled()
        expect(placed('t1_gone')).toBeNull()
        expect(note()).toBeUndefined()
    })

    it('puts back a chain under its nearest comment, ancestors first, with a line in the note that goes to each', async () => {
        keptHere({ id: 't1_reply', parent: 't1_gone' }, { id: 't1_gone', parent: 't1_a' }, { id: 't1_a', parent: POST })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(placed('t1_reply').parentElement.closest('.rev-inserted-comment')).toBe(placed('t1_gone'))
        expect(noteText()).toContain('2 comments you read here aren')
        expect(noteText()).toContain('u/someone, removed by moderators: “Words of t1_gone”')
        note().querySelector('.jump').click()
        await vi.advanceTimersByTimeAsync(0)
        expect(proto.scrollIntoView.mock.contexts[0]).toBe(placed('t1_gone'))
    })

    // A comment as Reddit's script of 2025 draws it, in a shadow root of its
    // own: its parts by their slots, then the slot of the box for a reply,
    // where its template has one, then the list of its replies
    const drawAsIn2025 = (id, { replyBox = true } = {}) => {
        const root = tombstone(id).attachShadow({ mode: 'open' })
        root.innerHTML =
            '<details open><summary><slot name="commentMeta"></slot></summary><slot></slot><slot name="comment"></slot>' +
            `<slot name="actionRow"></slot>${replyBox ? '<slot name="next-reply"></slot>' : ''}<div id="comment-children"></div></details>`
    }
    const partsOf = id =>
        [...tombstone(id).children].map(el =>
            el.classList.contains('rev-rec-children')
                ? `copies in ${el.getAttribute('slot')}`
                : el.getAttribute('slot'),
        )

    it('puts copies of replies under their own comment where it draws itself in its own shadow root, as on Reddit’s pages of 2025: in the slot past its buttons, after the box for a reply, ahead of its replies', async () => {
        keptHere(
            { id: 't1_gone', parent: 't1_a' },
            { id: 't1_also', parent: 't1_a' },
            { id: 't1_a', parent: POST },
            { id: 't1_shown', parent: 't1_a' },
        )
        const shown = slottedComment('t1_shown', { parent: 't1_a', attributes: 'slot="children-t1_a-0"' })
        await open(THREAD, thread([slottedComment('t1_a', { replyBox: true, replies: shown })]), { wait: false })
        drawAsIn2025('t1_a')
        await settle()
        await settled()
        // One list for both, among the comment's own parts, in the slot of the
        // box for a reply, after that box: never a slot of Reddit's list of
        // replies, which takes in any part whose slot starts with children,
        // and the reply Reddit shows keeps its own
        expect(partsOf('t1_a')).toEqual([
            'commentMeta',
            'comment',
            'actionRow',
            'next-reply',
            'copies in next-reply',
            'children-t1_a-0',
        ])
        const list = tombstone('t1_a').querySelector(':scope > .rev-rec-children')
        expect([...list.children].map(el => el.getAttribute('data-rev-id')).sort()).toEqual(['t1_also', 't1_gone'])
        expect(list.previousElementSibling.id).toBe('t1_a-next-reply')
        // That slot starts past the comment's column of avatars, as its
        // replies do: the list reaches back as far, to where their list would
        // start, so that its line and its copies line up with them
        expect(list.style.getPropertyValue('--rev-reply')).toBe('-32px')
    })

    it('puts that list in the slot of the comment’s buttons, past them, where its drawn shadow root has no slot for the box for a reply, and chooses again once Reddit’s script draws a comment it hadn’t yet', async () => {
        keptHere(
            { id: 't1_gone', parent: 't1_a' },
            { id: 't1_lost', parent: 't1_b' },
            { id: 't1_left', parent: 't1_c' },
            { id: 't1_a', parent: POST },
            { id: 't1_b', parent: POST },
            { id: 't1_c', parent: POST },
        )
        await open(THREAD, thread(['t1_a', 't1_b', 't1_c'].map(id => slottedComment(id))), { wait: false })
        // t1_b and t1_c not drawn by Reddit's script yet
        drawAsIn2025('t1_a', { replyBox: false })
        await settle()
        await settled()
        const copies = [
            ['t1_a', 't1_gone'],
            ['t1_b', 't1_lost'],
            ['t1_c', 't1_left'],
        ]
        for (const [parent, copy] of copies) expect(placed(copy).parentElement.parentElement).toBe(tombstone(parent))
        const parts = slot => ['commentMeta', 'comment', 'actionRow', `copies in ${slot}`]
        expect(partsOf('t1_a')).toEqual(parts('actionRow'))
        // Not drawn yet, so no telling: the slot of the box for a reply, which
        // Reddit's builds of 2025 draw, and so shown there once drawn
        expect(partsOf('t1_b')).toEqual(parts('next-reply'))
        expect(partsOf('t1_c')).toEqual(parts('next-reply'))
        drawAsIn2025('t1_b')
        drawAsIn2025('t1_c', { replyBox: false })
        await vi.advanceTimersByTimeAsync(1000)
        expect(partsOf('t1_b')).toEqual(parts('next-reply'))
        expect(partsOf('t1_c')).toEqual(parts('actionRow'))
    })

    it('hides a spoiler in the note’s line for a copy, as the copy hides it', async () => {
        answers['archive-kept'] = { ok: true, checks: false, kept: [{ id: 't1_gone', parent: POST }] }
        const html = '<p>The twist: <span class="md-spoiler-text">he was dead</span> all along</p>'
        answers['archive-show'] = ({ ids }) => ({
            ok: true,
            copies: ids.map(id => ({ ...copyOf(id), html })),
            later: [],
        })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(note().querySelector('.jump').textContent).toBe(
            'u/someone, removed or deleted: “The twist: [spoiler] all along”',
        )
    })

    it('leaves a tombstone for a copy its author deleted, with no author or words, its replies still under it', async () => {
        keptHere({ id: 't1_reply', parent: 't1_gone' }, { id: 't1_gone', parent: 't1_a' }, { id: 't1_a', parent: POST })
        answers['archive-check'] = () => {
            // The background drops the deletion's copy before it answers
            answers['archive-kept'].kept = answers['archive-kept'].kept.filter(ref => ref.id !== 't1_gone')
            return { ok: true, verdicts: { t1_gone: 'deleted', t1_reply: 'removed' }, copies: [], later: [] }
        }
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        const tombstone = roots.get(hostOf('t1_gone'))
        expect(saidOf(hostOf('t1_gone'))).toBe('Deleted by its author')
        expect(tombstone.querySelector('.copy').textContent).not.toContain('t1_gone')
        expect(tombstone.querySelector('.copy').textContent).not.toContain('someone')
        expect(tombstone.querySelector('.author').textContent).toBe('[deleted]')
        expect(tombstone.querySelector('.detail').textContent).toBe('Your copy is gone with it.')
        expect(tombstone.querySelector('.body')).toBeNull()
        expect(buttonOf(hostOf('t1_gone')).hidden).toBe(true)
        // Its reply's copy stays under it, not moved up beside it
        expect(placed('t1_reply').parentElement.closest('.rev-inserted-comment').dataset.revId).toBe('t1_gone')
        expect(noteText()).toContain('1 comment was deleted by its author, so its copy is gone.')
        expect(noteText()).toContain("1 comment you read here isn't shown on Reddit now")
        expect(note().querySelectorAll('.jump')).toHaveLength(1)
        // Another tab's word that it's dropped changes nothing more
        tabListeners.forEach(listener => listener({ action: ARCHIVE_DROPPED, ids: ['t1_gone'] }))
        expect(saidOf(hostOf('t1_gone'))).toBe('Deleted by its author')
        // Turned off, the tombstone goes with the copies
        tabListeners.forEach(listener => listener({ action: ARCHIVE_CHANGED, on: false, reset: true }))
        expect(placed('t1_gone')).toBeNull()
    })

    it('takes down a copy whose comment a check finds still on Reddit, with no line of its own, its reply moved up into its place (K1)', async () => {
        keptHere(
            { id: 't1_reply', parent: 't1_live' },
            { id: 't1_live', parent: 't1_a' },
            { id: 't1_gone', parent: 't1_a' },
            { id: 't1_a', parent: POST },
        )
        answers['archive-check'] = () => ({
            ok: true,
            verdicts: { t1_reply: 'removed', t1_live: 'live', t1_gone: 'unknown' },
            copies: [],
            later: [],
        })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(sentOf('archive-check')).toHaveLength(1)
        expect(placed('t1_live')).toBeNull()
        expect(placed('t1_reply').closest('shreddit-comment').getAttribute('thingid')).toBe('t1_a')
        expect(placed('t1_reply').parentElement.closest('.rev-inserted-comment')).toBeNull()
        expect(saidOf(hostOf('t1_reply'))).toBe('Removed by moderators')
        expect(noteText()).toContain("2 comments you read here aren't shown on Reddit now")
        expect(noteText()).toContain('1 comment is still on Reddit, so its copy is gone.')
        expect(noteText()).toContain("For 1 comment, Reddit's page didn't say which.")
        expect(note().querySelectorAll('.jump')).toHaveLength(2)
        // Nothing more is read of it on this visit
        await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
        expect(
            sentOf('archive-check')
                .slice(1)
                .flatMap(m => m.ids),
        ).not.toContain('t1_live')
    })

    it('on later visits, days later too, shows no copy of a comment a check found live, and reads it no more (K1)', async () => {
        keptHere(
            { id: 't1_live', parent: 't1_a', liveAt: CREATED_MS - 30 * 24 * 60 * 60 * 1000 },
            { id: 't1_a', parent: POST },
        )
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
        expect(placed('t1_live')).toBeNull()
        expect(sentOf('archive-show')).toEqual([])
        expect(sentOf('archive-check')).toEqual([])
        expect(note()).toBeUndefined()
    })

    it('puts a kept reply of a comment found live where that copy would have gone, under the comment on the page or the copy above it (K1)', async () => {
        keptHere(
            { id: 't1_r1', parent: 't1_live' },
            { id: 't1_live', parent: 't1_a', liveAt: CREATED_MS },
            { id: 't1_a', parent: POST },
        )
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(sentOf('archive-show')).toEqual([
            { action: 'archive-show', post: POST, ids: ['t1_r1'], unsettled: true },
        ])
        expect(placed('t1_r1').closest('shreddit-comment').getAttribute('thingid')).toBe('t1_a')
        expect(placed('t1_live')).toBeNull()
    })

    it('puts it under the copy above the comment found live, where that copy is placed (K1)', async () => {
        keptHere(
            { id: 't1_r1', parent: 't1_live' },
            { id: 't1_live', parent: 't1_gone', liveAt: CREATED_MS },
            { id: 't1_gone', parent: 't1_a' },
            { id: 't1_a', parent: POST },
        )
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(placed('t1_r1').parentElement.closest('.rev-inserted-comment').dataset.revId).toBe('t1_gone')
        expect(placed('t1_live')).toBeNull()
    })

    it('fills old reddit’s "[removed]" at once though a check found the comment live before (K1)', async () => {
        keptHere({ id: 't1_rem', parent: POST, liveAt: CREATED_MS })
        answers['archive-show'] = ({ ids, unsettled }) => ({
            ok: true,
            copies: ids.map(id => ({ ...copyOf(id), ...(!unsettled && { removedAt: Date.now() }) })),
            later: [],
        })
        await open(THREAD, oldThread([oldComment('t1_rem', { kind: 'removed' })]), { newReddit: false })
        await settled()
        expect(sentOf('archive-show')).toEqual([{ action: 'archive-show', post: POST, ids: ['t1_rem'] }])
        expect(saidOf(document.querySelector('.thing.comment.deleted > .entry .rev-kept-copy'))).toBe(
            'Removed by moderators',
        )
    })

    it('takes down copies forgotten on the removals page as clearing does, never as its author’s tombstone, the reply under one moved up', async () => {
        keptHere({ id: 't1_reply', parent: 't1_gone' }, { id: 't1_gone', parent: 't1_a' }, { id: 't1_a', parent: POST })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(saidOf(hostOf('t1_gone'))).toBe('Removed by moderators')
        tabListeners.forEach(listener => listener({ action: ARCHIVE_FORGOTTEN, ids: ['t1_gone'] }))
        expect(placed('t1_gone')).toBeNull()
        expect(document.querySelectorAll('.rev-kept-copy')).toHaveLength(1)
        expect(placed('t1_reply').closest('shreddit-comment').getAttribute('thingid')).toBe('t1_a')
        expect(noteText()).toContain("1 comment you read here isn't shown on Reddit now")
        expect(noteText()).not.toContain('deleted by its author')
        expect(note().querySelectorAll('.jump')).toHaveLength(1)
        // The next count shows it no more, as the store forgot it too
        answers['archive-kept'].kept = answers['archive-kept'].kept.filter(ref => ref.id !== 't1_gone')
        addToTree(comment('t1_more'))
        await settled()
        expect(placed('t1_gone')).toBeNull()
    })

    it('links its note to the removals page for the thread’s community, which the background opens', async () => {
        keptHere({ id: 't1_gone', parent: 't1_a' }, { id: 't1_a', parent: POST })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        const link = note().querySelector('.more a')
        expect(note().querySelector('.more').textContent).toBe('See the removed posts and comments you read in r/pics')
        link.click()
        expect(sentOf('archive-open-removals')).toEqual([{ action: 'archive-open-removals', community: 'pics' }])
    })

    it('leaves a tombstone for a copy another tab found its author deleted', async () => {
        keptHere({ id: 't1_gone', parent: 't1_a' }, { id: 't1_a', parent: POST })
        answers['archive-check'] = () => ({ ok: false, error: 'busy' })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(saidOf(hostOf('t1_gone'))).toBe('Removed or deleted')
        tabListeners.forEach(listener => listener({ action: ARCHIVE_DROPPED, ids: ['t1_gone'] }))
        expect(saidOf(hostOf('t1_gone'))).toBe('Deleted by its author')
        expect(roots.get(hostOf('t1_gone')).querySelector('.body')).toBeNull()
    })

    // What the background gives for a bare record (archive-store.ts dropCopies)
    const bareOf = id => ({ id, author: '', html: '', readAt: CREATED_MS, deleted: true })

    it('draws the tombstone on a later visit from its bare record, the copy under it in place, and neither checks nor lists it', async () => {
        keptHere(
            { id: 't1_reply', parent: 't1_gone' },
            { id: 't1_gone', parent: 't1_a', deleted: true },
            { id: 't1_a', parent: POST },
        )
        answers['archive-show'] = ({ ids }) => ({
            ok: true,
            copies: ids.map(id => (id === 't1_gone' ? bareOf(id) : copyOf(id))),
            later: [],
        })
        answers['archive-check'] = verdictsAll('unknown')
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(sentOf('archive-show')).toEqual([
            { action: 'archive-show', post: POST, ids: ['t1_gone', 't1_reply'], unsettled: true },
        ])
        const tombstone = roots.get(hostOf('t1_gone'))
        expect(saidOf(hostOf('t1_gone'))).toBe('Deleted by its author')
        expect(tombstone.querySelector('.author').textContent).toBe('[deleted]')
        expect(tombstone.querySelector('.detail').textContent).toBe('Your copy is gone with it.')
        expect(tombstone.querySelector('.body')).toBeNull()
        expect(buttonOf(hostOf('t1_gone')).hidden).toBe(true)
        expect(placed('t1_gone').closest('shreddit-comment').getAttribute('thingid')).toBe('t1_a')
        expect(placed('t1_reply').parentElement.closest('.rev-inserted-comment').dataset.revId).toBe('t1_gone')
        expect(sentOf('archive-check').flatMap(sent => sent.ids)).toEqual(['t1_reply'])
        expect(noteText()).toContain("1 comment you read here isn't shown on Reddit now")
        expect(note().querySelectorAll('.jump')).toHaveLength(1)
        // Reddit draws the comment after all: its tombstone goes, the copy under it staying in the thread
        addToTree(comment('t1_gone', { parent: 't1_a', kind: 'deleted' }))
        await settled()
        expect(placed('t1_gone')).toBeNull()
        expect(placed('t1_reply')).toBeTruthy()
    })

    it('draws nothing for a bare record with no copy under it, and asks for nothing', async () => {
        keptHere({ id: 't1_gone', parent: POST, deleted: true })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(placed('t1_gone')).toBeNull()
        expect(sentOf('archive-show')).toEqual([])
        expect(note()).toBeUndefined()
    })

    it('draws the tombstone again, the copy under it, when Reddit draws the thread anew after the deletion was found', async () => {
        keptHere({ id: 't1_reply', parent: 't1_gone' }, { id: 't1_gone', parent: 't1_a' }, { id: 't1_a', parent: POST })
        const kept = answers['archive-kept']
        answers['archive-check'] = () => {
            // The background keeps a bare record, the reply's copy holding it up
            kept.kept = kept.kept.map(ref => (ref.id === 't1_gone' ? { ...ref, deleted: true } : ref))
            return { ok: true, verdicts: { t1_gone: 'deleted', t1_reply: 'removed' }, copies: [], later: [] }
        }
        answers['archive-show'] = ({ ids }) => ({
            ok: true,
            copies: ids.map(id => (kept.kept.find(ref => ref.id === id)?.deleted ? bareOf(id) : copyOf(id))),
            later: [],
        })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(saidOf(hostOf('t1_gone'))).toBe('Deleted by its author')
        // Another sort: the same comments, in a tree drawn anew without the copies
        document.querySelector('shreddit-comment-tree').replaceChildren()
        addToTree(comment('t1_a'))
        await settled()
        expect(saidOf(hostOf('t1_gone'))).toBe('Deleted by its author')
        expect(roots.get(hostOf('t1_gone')).querySelector('.body')).toBeNull()
        expect(placed('t1_reply').parentElement.closest('.rev-inserted-comment').dataset.revId).toBe('t1_gone')
        expect(note().querySelectorAll('.jump')).toHaveLength(1)
    })

    it('leaves the copy marked removed or deleted when Reddit’s page doesn’t say, with a button to check again', async () => {
        keptHere({ id: 't1_gone', parent: POST })
        answers['archive-check'] = verdictsAll('unknown')
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(saidOf(hostOf('t1_gone'))).toBe('Removed or deleted')
        expect(asideOf(hostOf('t1_gone'))).toBe("Reddit's page didn't say which.")
        const button = buttonOf(hostOf('t1_gone'))
        expect(button.hidden).toBe(false)
        expect(button.textContent).toBe('check again')
        // Right beside its label, then why it's still unknown, then when it was stored
        const head = roots.get(hostOf('t1_gone')).querySelector('.head')
        expect([...head.children].map(el => el.className)).toEqual(['author', 'label', 'check', 'aside', 'detail'])
        answers['archive-check'] = removedAll
        button.click()
        await vi.advanceTimersByTimeAsync(50)
        expect(sentOf('archive-check').at(-1)).toEqual({
            action: 'archive-check',
            post: POST,
            ids: ['t1_gone'],
            asked: true,
        })
        expect(saidOf(hostOf('t1_gone'))).toBe('Removed by moderators')
    })

    it('still says Reddit’s page didn’t say which on a later visit, with its button to check again', async () => {
        keptHere({ id: 't1_unk', parent: POST, checkedAt: Date.now() - 1000 })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(sentOf('archive-check')).toEqual([])
        expect(saidOf(hostOf('t1_unk'))).toBe('Removed or deleted')
        expect(asideOf(hostOf('t1_unk'))).toBe("Reddit's page didn't say which.")
        const button = buttonOf(hostOf('t1_unk'))
        expect(button.hidden).toBe(false)
        expect(button.textContent).toBe('check again')
    })

    it('says in its note what the copies it lists say, from earlier visits’ checks too', async () => {
        const now = Date.now()
        keptHere(
            { id: 't1_rem', parent: POST, removedAt: now - 1000, checkedAt: now - 1000 },
            { id: 't1_unk', parent: POST, checkedAt: now - 1000 },
            { id: 't1_unk2', parent: POST, checkedAt: now - 1000 },
        )
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(sentOf('archive-check')).toEqual([])
        expect(note().querySelector('.told').textContent).toBe(
            "Reddit's page says moderators removed 1 comment. For 2 comments, Reddit's page didn't say which.",
        )
    })

    it('counts in its note what each copy says after a person’s own check, keeping what the visit’s checks found', async () => {
        keptHere(
            { id: 't1_r', parent: POST },
            { id: 't1_d', parent: POST },
            { id: 't1_u', parent: POST },
            { id: 't1_v', parent: POST },
        )
        answers['archive-check'] = () => {
            answers['archive-kept'].kept = answers['archive-kept'].kept.filter(ref => ref.id !== 't1_d')
            return { ok: true, verdicts: { t1_r: 'removed', t1_d: 'deleted', t1_u: 'unknown' }, copies: [], later: [] }
        }
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(sentOf('archive-check').map(m => m.ids)).toEqual([['t1_r', 't1_d', 't1_u']])
        expect(note().querySelector('.told').textContent).toBe(
            "Reddit's page says moderators removed 1 comment. 1 comment was deleted by its author, so its copy is gone. " +
                "For 1 comment, Reddit's page didn't say which.",
        )
        answers['archive-check'] = verdictsAll('unknown')
        buttonOf(hostOf('t1_v')).click()
        await vi.advanceTimersByTimeAsync(50)
        expect(sentOf('archive-check').at(-1).ids).toEqual(['t1_v'])
        expect(note().querySelector('.told').textContent).toBe(
            "Reddit's page says moderators removed 1 comment. 1 comment was deleted by its author, so its copy is gone. " +
                "For 2 comments, Reddit's page didn't say which.",
        )
    })

    it('goes back to what the last check found when the next check isn’t read', async () => {
        keptHere(
            { id: 't1_new', parent: POST },
            { id: 't1_old', parent: POST, checkedAt: Date.now() - 2 * 24 * 60 * 60 * 1000 },
        )
        answers['archive-check'] = () => ({ ok: false, error: 'failed' })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(sentOf('archive-check').map(m => m.ids)).toEqual([['t1_new', 't1_old']])
        // Never read: not known yet
        expect(asideOf(hostOf('t1_new'))).toBe('')
        expect(buttonOf(hostOf('t1_new')).textContent).toBe('check which')
        // Read before, and Reddit's page didn't say
        expect(asideOf(hostOf('t1_old'))).toBe("Reddit's page didn't say which.")
        expect(buttonOf(hostOf('t1_old')).textContent).toBe('check again')
        expect(noteText()).toContain("Reddit didn't answer")
    })

    it('checks only what is due: never a copy known removed, nor one unknown today', async () => {
        const now = Date.now()
        const year = 365 * 24 * 60 * 60 * 1000
        keptHere(
            // Found removed by a check a year ago, and by its tombstone with no check
            { id: 't1_rem', parent: POST, removedAt: now - year, checkedAt: now - year },
            { id: 't1_tomb', parent: POST, removedAt: now - 1000 },
            { id: 't1_unk', parent: POST, checkedAt: now - 1000 },
        )
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(saidOf(hostOf('t1_rem'))).toBe('Removed by moderators')
        expect(saidOf(hostOf('t1_tomb'))).toBe('Removed by moderators')
        expect(saidOf(hostOf('t1_unk'))).toBe('Removed or deleted')
        expect(sentOf('archive-check')).toEqual([])
    })

    it('checks those no check has read yet first, then the highest on the page', async () => {
        const now = Date.now()
        const days = 2 * 24 * 60 * 60 * 1000
        keptHere(
            // Known removed from its tombstone, and the highest: never read
            { id: 't1_tomb', parent: 't1_x', removedAt: now - days },
            // Found neither way two days ago: due again, but after those never
            // read, though higher on the page than t1_low
            { id: 't1_old', parent: 't1_y', checkedAt: now - days },
            { id: 't1_low', parent: 't1_z' },
            { id: 't1_high', parent: 't1_x' },
        )
        await open(THREAD, thread([comment('t1_x'), comment('t1_y'), comment('t1_z')]))
        await settled()
        expect(sentOf('archive-check').map(m => m.ids)).toEqual([['t1_high', 't1_low', 't1_old']])
    })

    it('says why a check stopped, and checks again in a minute when another check was running', async () => {
        keptHere({ id: 't1_gone', parent: POST })
        answers['archive-check'] = () => ({ ok: false, error: 'busy' })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(noteText()).toContain('being read for something else')
        answers['archive-check'] = removedAll
        await vi.advanceTimersByTimeAsync(60 * 1000 + 50)
        expect(sentOf('archive-check')).toHaveLength(2)
        expect(saidOf(hostOf('t1_gone'))).toBe('Removed by moderators')
    })

    it('checks again in a minute after another check was running, when copies still to show had set a timer first', async () => {
        keptHere({ id: 't1_gone', parent: POST }, { id: 't1_late', parent: POST })
        let shows = 0
        unsettledShows(ids =>
            ++shows === 1
                ? { ok: true, copies: [copyOf('t1_gone')], later: ['t1_late'] }
                : { ok: true, copies: ids.map(copyOf), later: [] },
        )
        let answer
        answers['archive-check'] = () => new Promise(resolve => (answer = resolve))
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        await vi.advanceTimersByTimeAsync(5000)
        answers['archive-check'] = removedAll
        answer({ ok: false, error: 'busy' })
        await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
        expect(sentOf('archive-check')).toHaveLength(2)
        // The highest on the page first: with no score kept, each copy goes after those before it
        expect(sentOf('archive-check')[1].ids).toEqual(['t1_gone', 't1_late'])
        expect(saidOf(hostOf('t1_gone'))).toBe('Removed by moderators')
    })

    it('reads nothing again on this visit after Reddit didn’t answer, whatever the page does next', async () => {
        keptHere({ id: 't1_gone', parent: POST })
        answers['archive-check'] = ({ ids }) => ({ ok: true, verdicts: {}, copies: [], later: ids, stopped: 'failed' })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        addToTree(comment('t1_new'))
        await settled()
        await vi.advanceTimersByTimeAsync(60 * 1000 + 50)
        expect(sentOf('archive-check')).toHaveLength(1)
        expect(noteText()).toContain("Reddit didn't answer")
    })

    it('checks a copy shown during another check once that check ends, while the visit has room', async () => {
        keptHere({ id: 't1_gone', parent: POST })
        let answer
        answers['archive-check'] = () => new Promise(resolve => (answer = resolve))
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        answers['archive-kept'].kept.push({ id: 't1_more', parent: POST })
        addToTree(comment('t1_new'))
        await settled()
        expect(placed('t1_more')).toBeTruthy()
        answers['archive-check'] = removedAll
        answer(removedAll({ ids: ['t1_gone'] }))
        await vi.advanceTimersByTimeAsync(50)
        expect(sentOf('archive-check').map(m => m.ids)).toEqual([['t1_gone'], ['t1_more']])
    })

    it('checks only a few copies on its own in one visit, however many the thread lost', async () => {
        const ids = Array.from({ length: 5 * MAX_CHECKED_AT_ONCE }, (_, i) => `t1_m${i.toString(36)}`)
        keptHere(...ids.map(id => ({ id, parent: POST })))
        answers['archive-check'] = verdictsAll('unknown')
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        addToTree(comment('t1_new'))
        await settled()
        await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
        const highest = Array.from(document.querySelectorAll('.rev-inserted-comment[data-rev-id]'), el =>
            el.getAttribute('data-rev-id'),
        )
        expect(CHECKED_PER_VISIT).toBe(3)
        expect(sentOf('archive-check').map(m => m.ids)).toEqual([highest.slice(0, CHECKED_PER_VISIT)])
    })

    it('checks a copy its person asks about at once, while another check’s minute is waited out', async () => {
        keptHere({ id: 't1_due', parent: POST }, { id: 't1_unk', parent: POST, checkedAt: Date.now() - 1000 })
        answers['archive-check'] = () => ({ ok: false, error: 'busy' })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(noteText()).toContain('being read for something else')
        answers['archive-check'] = removedAll
        buttonOf(hostOf('t1_unk')).click()
        await vi.advanceTimersByTimeAsync(50)
        expect(sentOf('archive-check').at(-1)).toEqual({
            action: 'archive-check',
            post: POST,
            ids: ['t1_unk'],
            asked: true,
        })
        expect(saidOf(hostOf('t1_unk'))).toBe('Removed by moderators')
    })

    it('checks again after another check’s minute, though the clock went back meanwhile', async () => {
        keptHere({ id: 't1_gone', parent: POST })
        answers['archive-check'] = () => ({ ok: false, error: 'busy' })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        vi.setSystemTime(Date.now() - 10 * 60 * 1000)
        answers['archive-check'] = removedAll
        await vi.advanceTimersByTimeAsync(60 * 1000 + 50)
        expect(sentOf('archive-check')).toHaveLength(2)
        expect(saidOf(hostOf('t1_gone'))).toBe('Removed by moderators')
    })

    it.each([
        [
            'keeps the thread from signed-out readers',
            ({ ids }) => ({ ...verdictsAll('unknown')({ ids }), gated: true }),
        ],
        [
            'asks the extension to slow down',
            ({ ids }) => ({ ok: true, verdicts: {}, copies: [], later: ids, stopped: 'resting' }),
        ],
        ['doesn’t answer', ({ ids }) => ({ ok: true, verdicts: {}, copies: [], later: ids, stopped: 'failed' })],
        ['isn’t reached', () => undefined],
    ])('reads no more on its own this visit once Reddit %s', async (_, answer) => {
        keptHere({ id: 't1_gone', parent: POST })
        answers['archive-check'] = answer
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        // Another copy to show, with the visit's room for it
        answers['archive-kept'].kept.push({ id: 't1_more', parent: POST })
        addToTree(comment('t1_new'))
        await settled()
        expect(placed('t1_more')).toBeTruthy()
        await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
        expect(sentOf('archive-check')).toHaveLength(1)
    })

    it('shows a copy again at once when Reddit draws the thread anew while its check runs', async () => {
        keptHere({ id: 't1_gone', parent: 't1_a' }, { id: 't1_a', parent: POST })
        let answer
        answers['archive-check'] = () => new Promise(resolve => (answer = resolve))
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(placed('t1_gone')).toBeTruthy()
        // Another sort: the same comments, in a tree drawn anew without the copy
        document.querySelector('shreddit-comment-tree').replaceChildren()
        addToTree(comment('t1_a'))
        await settled()
        expect(placed('t1_gone')).toBeTruthy()
        expect(asideOf(hostOf('t1_gone'))).toBe('Checking which…')
        answer(removedAll({ ids: ['t1_gone'] }))
        await vi.advanceTimersByTimeAsync(50)
        expect(saidOf(hostOf('t1_gone'))).toBe('Removed by moderators')
        expect(sentOf('archive-check')).toHaveLength(1)
    })

    it('checks a copy its person asks about while another check runs, once that check ends', async () => {
        keptHere({ id: 't1_due', parent: POST }, { id: 't1_unk', parent: POST, checkedAt: Date.now() - 1000 })
        let answer
        answers['archive-check'] = () => new Promise(resolve => (answer = resolve))
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(sentOf('archive-check').map(m => m.ids)).toEqual([['t1_due']])
        buttonOf(hostOf('t1_unk')).click()
        expect(asideOf(hostOf('t1_unk'))).toBe('Checking which…')
        expect(buttonOf(hostOf('t1_unk')).hidden).toBe(true)
        answers['archive-check'] = removedAll
        answer(removedAll({ ids: ['t1_due'] }))
        await vi.advanceTimersByTimeAsync(50)
        expect(sentOf('archive-check').at(-1)).toEqual({
            action: 'archive-check',
            post: POST,
            ids: ['t1_unk'],
            asked: true,
        })
        expect(saidOf(hostOf('t1_unk'))).toBe('Removed by moderators')
    })

    it('reads in a minute a copy its person asked about, though not due on its own, when another check was running', async () => {
        keptHere({ id: 't1_unk', parent: POST, checkedAt: Date.now() - 1000 })
        answers['archive-check'] = () => ({ ok: false, error: 'busy' })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(sentOf('archive-check')).toEqual([])
        buttonOf(hostOf('t1_unk')).click()
        await vi.advanceTimersByTimeAsync(50)
        expect(noteText()).toContain('being read for something else')
        expect(asideOf(hostOf('t1_unk'))).toBe('Checking which…')
        answers['archive-check'] = removedAll
        await vi.advanceTimersByTimeAsync(60 * 1000 + 50)
        expect(sentOf('archive-check').map(m => [m.ids, m.asked])).toEqual([
            [['t1_unk'], true],
            [['t1_unk'], true],
        ])
        expect(saidOf(hostOf('t1_unk'))).toBe('Removed by moderators')
    })

    it.each([
        [
            'a comment’s hidden replies',
            thread([
                comment('t1_a', {
                    replies: '<faceplate-partial class="more-comments-partial" slot="children"></faceplate-partial>',
                }),
            ]),
            { id: 't1_gone', parent: 't1_a' },
        ],
        [
            'an "N more replies" count',
            thread([comment('t1_a', { replies: '<a slot="more-comments-permalink" href="#">3 more replies</a>' })]),
            { id: 't1_gone', parent: 't1_a' },
        ],
        // As Reddit draws it, the comment's own last child
        [
            'the depth limit’s "N more replies" link',
            thread([
                comment('t1_a').replace(
                    /<\/shreddit-comment>$/,
                    '<a slot="children" href="#">1 more reply</a></shreddit-comment>',
                ),
            ]),
            { id: 't1_gone', parent: 't1_a' },
        ],
        [
            'the rest of the top level',
            thread([comment('t1_a'), '<faceplate-partial id="top-level-more-comments-partial"></faceplate-partial>']),
            { id: 't1_top', parent: POST },
        ],
    ])('shows nothing while %s may still load', async (_, body, missing) => {
        keptHere(missing, { id: 't1_a', parent: POST })
        await open(THREAD, body)
        await settled()
        expect(note()).toBeUndefined()
        expect(sentOf('archive-show')).toEqual([])
    })

    it('shows copies, but checks nothing and offers no check, while checks are switched off', async () => {
        answers['archive-kept'] = { ok: true, checks: false, kept: [{ id: 't1_gone', parent: POST }] }
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(saidOf(hostOf('t1_gone'))).toBe('Removed or deleted')
        expect(buttonOf(hostOf('t1_gone')).hidden).toBe(true)
        expect(sentOf('archive-check')).toEqual([])
    })

    it('shows in the note a copy whose place isn’t on the page, once nothing in the thread is still to load', async () => {
        keptHere({ id: 't1_orphan', parent: 't1_nobody' })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(noteText()).toContain("One whose place isn't on the page:")
        const [host] = note().querySelectorAll('.rev-kept-copy')
        expect(saidOf(host)).toBe('Removed by moderators')
        _resetArchivePage()
        await open(
            THREAD,
            thread([comment('t1_a'), '<faceplate-partial id="top-level-more-comments-partial"></faceplate-partial>']),
        )
        await settled()
        expect(note()).toBeUndefined()
    })

    // The background marks a removal as it shows its copy
    // As the background answers: a removal ask's copies marked removed, and
    // by Reddit where the page named Reddit's mark
    const showsRemovals = () =>
        (answers['archive-show'] = ({ ids, unsettled, reddit = {} }) => ({
            ok: true,
            copies: ids.map(id => ({
                ...copyOf(id),
                ...(!unsettled && { removedAt: Date.now(), ...(id in reddit && { byReddit: true }) }),
            })),
            later: [],
        }))

    it('fills old reddit’s "[removed]" at once as a moderator’s removal, and never checks it', async () => {
        keptHere({ id: 't1_rem', parent: POST })
        showsRemovals()
        await open(THREAD, oldThread([oldComment('t1_rem', { kind: 'removed' })]), { newReddit: false })
        await settled()
        expect(sentOf('archive-show')).toEqual([{ action: 'archive-show', post: POST, ids: ['t1_rem'] }])
        const host = document.querySelector('.thing.comment.deleted > .entry .rev-kept-copy')
        expect(saidOf(host)).toBe('Removed by moderators')
        expect(buttonOf(host).hidden).toBe(true)
        // Where the tagline was, and the "[removed]" after it, both hidden
        expect(host.previousElementSibling.className).toBe('tagline')
        expect(host.previousElementSibling.style.display).toBe('none')
        expect(host.nextElementSibling.textContent).toBe('[removed]')
        expect(host.nextElementSibling.style.display).toBe('none')
        await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
        expect(sentOf('archive-check')).toEqual([])
        expect(document.querySelectorAll('.rev-kept-copy')).toHaveLength(1)
    })

    it('gives back old reddit’s "[removed]" when its copy is forgotten on the removals page', async () => {
        keptHere({ id: 't1_rem', parent: POST })
        showsRemovals()
        await open(THREAD, oldThread([oldComment('t1_rem', { kind: 'removed' })]), { newReddit: false })
        await settled()
        const entry = document.querySelector('.thing.comment.deleted > .entry')
        expect(entry.querySelector('.rev-kept-copy')).toBeTruthy()
        tabListeners.forEach(listener => listener({ action: ARCHIVE_FORGOTTEN, ids: ['t1_rem'] }))
        expect(document.querySelectorAll('.rev-kept-copy')).toHaveLength(0)
        expect(entry.querySelector('.tagline').style.display).not.toBe('none')
        expect([...entry.querySelectorAll('[data-rev-hidden]')]).toEqual([])
        expect(note()).toBeUndefined()
    })

    // Reddit's own removal ("Reddit's own removals"): filled at once in red,
    // its label a button that shows its warning against reposting
    const WARNING =
        'Reveddit Real-Time note: Reddit removed this itself. Your copy stays in this browser. ' +
        'Reposting it could put your account at risk.'
    // A press on a label, as a click, a tap or Enter gives one. linkedom takes
    // no event out of a shadow root, so what the label did with it is read
    // from the event (the end-to-end tests press it in Chromium).
    const press = label => {
        const event = new window.Event('click', { bubbles: true, cancelable: true })
        label.dispatchEvent(event)
        return event
    }

    it('fills Reddit’s mark on new reddit at once, red "Removed by Reddit" in the row that showed who wrote it, its warning on hover and on a press, never checked or counted', async () => {
        keptHere({ id: 't1_red', parent: POST })
        showsRemovals()
        await open(THREAD, thread([comment('t1_red', { kind: 'reddit' })]))
        await settled()
        expect(sentOf('archive-show')).toEqual([
            { action: 'archive-show', post: POST, ids: ['t1_red'], reddit: { t1_red: NOT_EDITED } },
        ])
        const host = keptCopyOf('t1_red')
        expect(roots.get(host).querySelector('.body').textContent).toBe('Words of t1_red')
        // Reddit's notice out of sight, as a moderator's tombstone's is
        expect(tombstone('t1_red').querySelector('.md').style.display).toBe('none')
        const root = roots.get(bylineIn(tombstone('t1_red')))
        const label = root.querySelector('.label')
        const warning = root.querySelector('.warning')
        expect([label.tagName, label.textContent, label.title, label.getAttribute('type')]).toEqual([
            'BUTTON',
            'Removed by Reddit',
            WARNING,
            'button',
        ])
        expect([warning.textContent, warning.hidden, label.getAttribute('aria-expanded')]).toEqual([
            WARNING,
            true,
            'false',
        ])
        // A press shows it under the line, and is never the press that folds the comment
        const event = press(label)
        expect([event.defaultPrevented, event.cancelBubble]).toEqual([true, true])
        expect([warning.hidden, label.getAttribute('aria-expanded')]).toEqual([false, 'true'])
        press(label)
        expect([warning.hidden, label.getAttribute('aria-expanded')]).toEqual([true, 'false'])
        await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
        expect(sentOf('archive-check')).toEqual([])
        expect(note()).toBeUndefined()
    })

    it('fills Reddit’s box on old reddit at once, red "Removed by Reddit", counted in the note as Reddit’s, never checked', async () => {
        keptHere({ id: 't1_red', parent: POST })
        showsRemovals()
        await open(
            THREAD,
            oldThread([
                oldComment('t1_red', { kind: 'reddit', edited: '2026-11-27T08:01:02+00:00' }),
                oldComment('t1_a'),
            ]),
            {
                newReddit: false,
            },
        )
        await settled()
        expect(sentOf('archive-show')).toEqual([
            {
                action: 'archive-show',
                post: POST,
                ids: ['t1_red'],
                reddit: { t1_red: Date.UTC(2026, 10, 27, 8, 1, 2) },
            },
        ])
        const host = document.querySelector('.thing.comment[data-fullname="t1_red"] > .entry .rev-kept-copy')
        expect(saidOf(host)).toBe('Removed by Reddit')
        expect(buttonOf(host).hidden).toBe(true)
        const label = roots.get(host).querySelector('.label')
        const warning = roots.get(host).querySelector('.copy > .warning')
        expect([label.tagName, label.title, warning.hidden]).toEqual(['BUTTON', WARNING, true])
        press(label)
        expect([warning.hidden, label.getAttribute('aria-expanded')]).toEqual([false, 'true'])
        // In the tombstone's place: the tagline and Reddit's box out of sight
        expect(host.previousElementSibling.className).toBe('tagline')
        expect(host.previousElementSibling.style.display).toBe('none')
        expect(host.nextElementSibling.querySelector('.admin_takedown')).toBeTruthy()
        expect(host.nextElementSibling.style.display).toBe('none')
        expect(note().querySelector('.told').textContent).toBe('Reddit removed 1 comment itself.')
        expect(noteText()).toContain('u/someone, removed by Reddit: “Words of t1_red”')
        await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
        expect(sentOf('archive-check')).toEqual([])
    })

    it('leaves old reddit’s box of Reddit’s with no author as before: nothing asked or filled', async () => {
        keptHere({ id: 't1_anon', parent: POST })
        showsRemovals()
        await open(THREAD, oldThread([oldComment('t1_anon', { kind: 'reddit' }).replace(/ data-author="[^"]*"/, '')]), {
            newReddit: false,
        })
        await settled()
        expect(sentOf('archive-show')).toEqual([])
        expect(document.querySelectorAll('.rev-kept-copy')).toHaveLength(0)
    })

    it('draws a copy known removed by Reddit red "Removed by Reddit" on a later visit, from its record, and counts it as Reddit’s', async () => {
        const now = Date.now()
        keptHere({ id: 't1_red', parent: POST, removedAt: now - 1000, checkedAt: now - 1000, byReddit: true })
        answers['archive-show'] = ({ ids }) => ({
            ok: true,
            copies: ids.map(id => ({ ...copyOf(id), removedAt: now - 1000, byReddit: true })),
            later: [],
        })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(sentOf('archive-check')).toEqual([])
        expect(saidOf(hostOf('t1_red'))).toBe('Removed by Reddit')
        expect(buttonOf(hostOf('t1_red')).hidden).toBe(true)
        expect(note().querySelector('.told').textContent).toBe('Reddit removed 1 comment itself.')
        expect(noteText()).toContain('u/someone, removed by Reddit: “Words of t1_red”')
    })

    it('turns a copy red "Removed by Reddit" when its check reads Reddit’s removal, and counts each removal as whose it was', async () => {
        keptHere({ id: 't1_mod', parent: 't1_a' }, { id: 't1_red', parent: 't1_a' }, { id: 't1_a', parent: POST })
        answers['archive-check'] = () => ({
            ok: true,
            verdicts: { t1_mod: 'removed', t1_red: 'reddit' },
            copies: [],
            later: [],
        })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(saidOf(hostOf('t1_red'))).toBe('Removed by Reddit')
        expect(roots.get(hostOf('t1_red')).querySelector('.label').tagName).toBe('BUTTON')
        expect(buttonOf(hostOf('t1_red')).hidden).toBe(true)
        expect(saidOf(hostOf('t1_mod'))).toBe('Removed by moderators')
        expect(roots.get(hostOf('t1_mod')).querySelector('.label').tagName).toBe('SPAN')
        // Only Reddit's own removal holds its warning, hidden until a press
        const warningOf = id => roots.get(hostOf(id)).querySelector('.warning')
        expect([warningOf('t1_red').textContent, warningOf('t1_red').hidden]).toEqual([WARNING, true])
        expect(warningOf('t1_mod').textContent).toBe('')
        expect(roots.get(hostOf('t1_mod')).querySelector('.copy').textContent).not.toContain(
            'Reddit removed this itself',
        )
        expect(note().querySelector('.told').textContent).toBe(
            "Reddit's page says moderators removed 1 comment. Reddit removed 1 comment itself.",
        )
    })

    // Step 4: a copy kept only while watching its author, which the person
    // never read, is drawn only once known removed (findings 118 and 126)
    const WATCH = { profileOnly: 'watch' }
    const watchCopyOf = (id, removedAt) => ({ ...copyOf(id), ...WATCH, ...(removedAt && { removedAt }) })

    it('holds apart a missing copy kept only while watching: never asked for or drawn, checked after the copies drawn, and drawn red once a check reads it removed, its reply under the comment above meanwhile', async () => {
        let removedAt
        answers['archive-kept'] = () => ({
            ok: true,
            checks: true,
            kept: [
                { id: 't1_reply', parent: 't1_w' },
                { id: 't1_w', parent: 't1_a', ...WATCH, ...(removedAt && { removedAt }) },
                { id: 't1_gone', parent: 't1_a' },
                { id: 't1_a', parent: POST },
            ],
        })
        answers['archive-show'] = ({ ids }) => ({
            ok: true,
            copies: ids.map(id => (id === 't1_w' ? watchCopyOf(id, removedAt) : copyOf(id))),
            later: [],
        })
        let answer
        answers['archive-check'] = () => new Promise(resolve => (answer = resolve))
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(sentOf('archive-show').flatMap(m => m.ids)).not.toContain('t1_w')
        expect(placed('t1_w')).toBeNull()
        expect(placed('t1_reply').closest('shreddit-comment').getAttribute('thingid')).toBe('t1_a')
        expect(noteText()).toContain("2 comments you read here aren't shown on Reddit now")
        expect(note().querySelectorAll('.jump')).toHaveLength(2)
        // After the copies drawn, in the visit's room
        expect(sentOf('archive-check')).toHaveLength(1)
        expect(sentOf('archive-check')[0].ids).toHaveLength(3)
        expect(sentOf('archive-check')[0].ids.at(-1)).toBe('t1_w')
        removedAt = Date.now()
        answer({
            ok: true,
            verdicts: { t1_reply: 'unknown', t1_gone: 'unknown', t1_w: 'removed' },
            copies: [],
            later: [],
        })
        await settled()
        // Counted again: known removed now, it's asked for and drawn red in its place
        expect(sentOf('archive-show').at(-1)).toEqual({
            action: 'archive-show',
            post: POST,
            ids: ['t1_w'],
            unsettled: true,
        })
        expect(placed('t1_w').closest('shreddit-comment').getAttribute('thingid')).toBe('t1_a')
        expect(saidOf(hostOf('t1_w'))).toBe('Removed by moderators')
        expect(buttonOf(hostOf('t1_w')).hidden).toBe(true)
        expect(noteText()).toContain("3 comments kept in this browser aren't shown on Reddit now")
        expect(noteText()).toContain("Reddit's page says moderators removed 1 comment.")
        expect(sentOf('archive-check')).toHaveLength(1)
    })

    it('asks no check of a copy kept only while watching someone paused since, its reply still under the comment above', async () => {
        answers['archive-kept'] = () => ({
            ok: true,
            checks: true,
            kept: [
                { id: 't1_reply', parent: 't1_w', checkedAt: Date.now() },
                { id: 't1_w', parent: 't1_a', ...WATCH, paused: true },
                { id: 't1_a', parent: POST },
            ],
        })
        answers['archive-show'] = ({ ids }) => ({ ok: true, copies: ids.map(id => copyOf(id)), later: [] })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(placed('t1_w')).toBeNull()
        expect(placed('t1_reply').closest('shreddit-comment').getAttribute('thingid')).toBe('t1_a')
        expect(sentOf('archive-check')).toEqual([])
    })

    it('draws a copy kept only while watching red "Removed by Reddit" once its check reads Reddit’s removal', async () => {
        let removedAt
        answers['archive-kept'] = () => ({
            ok: true,
            checks: true,
            kept: [
                { id: 't1_w', parent: 't1_a', ...WATCH, ...(removedAt && { removedAt, byReddit: true }) },
                { id: 't1_a', parent: POST },
            ],
        })
        answers['archive-show'] = ({ ids }) => ({
            ok: true,
            copies: ids.map(id => ({ ...watchCopyOf(id, removedAt), byReddit: true })),
            later: [],
        })
        let answer
        answers['archive-check'] = () => new Promise(resolve => (answer = resolve))
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(sentOf('archive-check')).toEqual([{ action: 'archive-check', post: POST, ids: ['t1_w'], asked: false }])
        removedAt = Date.now()
        answer({ ok: true, verdicts: { t1_w: 'reddit' }, copies: [], later: [] })
        await settled()
        expect(saidOf(hostOf('t1_w'))).toBe('Removed by Reddit')
        expect(noteText()).toContain("1 comment kept in this browser isn't shown on Reddit now")
        expect(noteText()).toContain('Reddit removed 1 comment itself.')
    })

    it.each([
        ['its author’s deletion, live or neither', { t1_w1: 'deleted', t1_w2: 'live', t1_w3: 'unknown' }, {}],
        ['a check Reddit stops', {}, { stopped: 'resting' }],
        ['a check Reddit doesn’t answer', {}, { stopped: 'failed' }],
    ])('says nothing of copies kept only while watching that a check reads %s', async (_, verdicts, how) => {
        keptHere(
            { id: 't1_w1', parent: 't1_a', ...WATCH },
            { id: 't1_w2', parent: 't1_a', ...WATCH },
            { id: 't1_w3', parent: POST, ...WATCH },
            { id: 't1_a', parent: POST },
        )
        answers['archive-check'] = ({ ids }) => ({
            ok: true,
            verdicts,
            copies: [],
            later: ids.filter(id => !(id in verdicts)),
            ...how,
        })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
        expect(sentOf('archive-show')).toEqual([])
        expect(sentOf('archive-check')).toEqual([
            { action: 'archive-check', post: POST, ids: ['t1_w1', 't1_w2', 't1_w3'], asked: false },
        ])
        expect(document.querySelectorAll('.rev-kept-copy')).toHaveLength(0)
        expect(note()).toBeUndefined()
    })

    it('keeps what the note said of the copies drawn through a check that reads one kept only while watching deleted', async () => {
        keptHere(
            { id: 't1_gone', parent: 't1_a' },
            { id: 't1_w', parent: 't1_a', ...WATCH },
            { id: 't1_a', parent: POST },
        )
        answers['archive-check'] = () => ({
            ok: true,
            verdicts: { t1_gone: 'deleted', t1_w: 'deleted' },
            copies: [],
            later: [],
        })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(sentOf('archive-check')[0].ids).toEqual(['t1_gone', 't1_w'])
        expect(noteText()).toContain('1 comment was deleted by its author, so its copy is gone.')
    })

    it.each([
        ['only those due', ['t1_wa', 't1_wb'], [['t1_wb']]],
        [
            'those no check has read yet first, within the visit’s room',
            ['t1_wa', 't1_wb', 't1_wc', 't1_wd', 't1_we'],
            [['t1_wc', 't1_wd', 't1_we']],
        ],
    ])('checks copies kept only while watching as it checks those drawn: %s', async (_, ids, checked) => {
        const now = Date.now()
        const refs = {
            // Read today, and Reddit's page didn't say: not due
            t1_wa: { checkedAt: now - 1000 },
            // Read two days ago: due again, after those never read
            t1_wb: { checkedAt: now - 2 * 24 * 60 * 60 * 1000 },
        }
        keptHere(...ids.map(id => ({ id, parent: POST, ...WATCH, ...refs[id] })))
        answers['archive-check'] = verdictsAll('unknown')
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
        expect(sentOf('archive-check').map(m => m.ids)).toEqual(checked)
    })

    it('checks a copy kept only while watching once a visit, though its check didn’t read it', async () => {
        keptHere({ id: 't1_w', parent: POST, ...WATCH })
        let calls = 0
        answers['archive-check'] = ({ ids }) =>
            ++calls > 2 ? new Promise(() => {}) : { ok: true, verdicts: {}, copies: [], later: ids }
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
        expect(sentOf('archive-check')).toEqual([{ action: 'archive-check', post: POST, ids: ['t1_w'], asked: false }])
    })

    it('fills old reddit’s "[removed]" on a copy kept only while watching at once, asked for as a removal, and never checks it', async () => {
        keptHere({ id: 't1_w', parent: POST, ...WATCH })
        answers['archive-show'] = ({ ids, unsettled }) => ({
            ok: true,
            copies: unsettled ? [] : ids.map(id => watchCopyOf(id, Date.now())),
            later: [],
        })
        await open(THREAD, oldThread([oldComment('t1_w', { kind: 'removed' })]), { newReddit: false })
        await settled()
        expect(sentOf('archive-show')).toEqual([{ action: 'archive-show', post: POST, ids: ['t1_w'] }])
        const host = document.querySelector('.thing.comment.deleted > .entry .rev-kept-copy')
        expect(saidOf(host)).toBe('Removed by moderators')
        expect(noteText()).toContain("1 comment kept in this browser isn't shown on Reddit now")
        await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
        expect(sentOf('archive-check')).toEqual([])
    })

    it('draws a copy kept only while watching that is known removed at once on a later visit, red, and says it was kept in this browser', async () => {
        keptHere(
            { id: 't1_w', parent: 't1_a', ...WATCH, removedAt: CREATED_MS },
            { id: 't1_gone', parent: 't1_a' },
            { id: 't1_a', parent: POST },
        )
        answers['archive-show'] = ({ ids }) => ({
            ok: true,
            copies: ids.map(id => (id === 't1_w' ? watchCopyOf(id, CREATED_MS) : copyOf(id))),
            later: [],
        })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(saidOf(hostOf('t1_w'))).toBe('Removed by moderators')
        expect(noteText()).toContain("2 comments kept in this browser aren't shown on Reddit now")
        expect(sentOf('archive-check').flatMap(m => m.ids)).not.toContain('t1_w')
    })

    // A copy placed in the thread folds by a button before who wrote it
    const foldOf = host => roots.get(host)?.querySelector('.fold') || null
    const folded = host => roots.get(host).querySelector('.copy').classList.contains('folded')
    const lineOf = id => [...note().querySelectorAll('.jump')].find(line => line.textContent.includes(`Words of ${id}`))

    it('folds a copy placed in the thread by its own button, as Reddit folds a comment, the copies under it with it', async () => {
        keptHere({ id: 't1_gone', parent: 't1_a' }, { id: 't1_reply', parent: 't1_gone' }, { id: 't1_a', parent: POST })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        const fold = foldOf(hostOf('t1_gone'))
        const replies = placed('t1_gone').querySelector(':scope > .rev-rec-children')
        expect(replies.contains(placed('t1_reply'))).toBe(true)
        expect([fold.textContent, fold.getAttribute('aria-expanded')]).toEqual(['−', 'true'])
        fold.click()
        expect(folded(hostOf('t1_gone'))).toBe(true)
        expect([fold.textContent, fold.getAttribute('aria-expanded')]).toEqual(['+', 'false'])
        expect(replies.style.display).toBe('none')
        // Who wrote it stays in sight, the button in the gutter where Reddit's
        // column of avatars has a folded comment's "+"
        expect(roots.get(hostOf('t1_gone')).querySelector('.copy .author').textContent).toBe('u/someone')
        expect(fold.parentElement.className).toBe('gutter')
        fold.click()
        expect(folded(hostOf('t1_gone'))).toBe(false)
        expect(replies.style.display).toBe('')
    })

    it('folds a copy placed on old reddit by "[–]", as old reddit does', async () => {
        keptHere({ id: 't1_gone', parent: POST })
        await open(THREAD, oldThread([oldComment('t1_a')]), { newReddit: false })
        await settled()
        const fold = foldOf(hostOf('t1_gone'))
        expect(fold.textContent).toBe('[–]')
        fold.click()
        expect(fold.textContent).toBe('[+]')
        expect(folded(hostOf('t1_gone'))).toBe(true)
    })

    it('draws a bare record’s tombstone on old reddit too, the copy under it, and folds them by its "[–]"', async () => {
        keptHere({ id: 't1_reply', parent: 't1_gone' }, { id: 't1_gone', parent: POST, deleted: true })
        answers['archive-show'] = ({ ids }) => ({
            ok: true,
            copies: ids.map(id => (id === 't1_gone' ? bareOf(id) : copyOf(id))),
            later: [],
        })
        await open(THREAD, oldThread([oldComment('t1_a')]), { newReddit: false })
        await settled()
        expect(saidOf(hostOf('t1_gone'))).toBe('Deleted by its author')
        expect(roots.get(hostOf('t1_gone')).querySelector('.author').textContent).toBe('[deleted]')
        expect(placed('t1_reply').parentElement.closest('.rev-inserted-comment').dataset.revId).toBe('t1_gone')
        foldOf(hostOf('t1_gone')).click()
        expect(folded(hostOf('t1_gone'))).toBe(true)
        expect(placed('t1_gone').querySelector(':scope > .rev-rec-children').style.display).toBe('none')
    })

    it('opens a folded copy, and the folded copies it sits under, when its line in the note is clicked', async () => {
        keptHere({ id: 't1_gone', parent: POST }, { id: 't1_reply', parent: 't1_gone' })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        foldOf(hostOf('t1_reply')).click()
        foldOf(hostOf('t1_gone')).click()
        lineOf('t1_reply').click()
        await vi.advanceTimersByTimeAsync(0)
        expect(folded(hostOf('t1_gone'))).toBe(false)
        expect(folded(hostOf('t1_reply'))).toBe(false)
        expect(placed('t1_gone').querySelector(':scope > .rev-rec-children').style.display).toBe('')
        expect(proto.scrollIntoView).toHaveBeenCalled()
    })

    // Who wrote a filled copy, in Reddit's row (archive-fill.ts bylineApart)
    const bylineIn = el => el.querySelector('.rev-kept-byline')
    const oldTombstone = () => document.querySelector('.thing.comment.deleted')

    it('opens a collapsed "[removed]" on old reddit and puts its copy in the tombstone’s place, looking as a placed copy does: its line for the tagline, its words for the "[removed]"', async () => {
        keptHere({ id: 't1_rem', parent: POST })
        showsRemovals()
        await open(THREAD, oldThread([oldComment('t1_rem', { kind: 'removed' })]), { newReddit: false })
        await settled()
        const tombstone = oldTombstone()
        const entry = tombstone.querySelector(':scope > .entry')
        const host = entry.querySelector(':scope > .rev-kept-copy')
        expect(tombstone.classList.contains('collapsed')).toBe(false)
        expect(tombstone.querySelector('.expand').textContent).toBe('[–]')
        // The tagline hidden, the copy's line in its place, with a [–] before
        // it, as a placed copy's; nothing of the copy's in the tagline
        const tagline = entry.querySelector(':scope > .tagline')
        expect(host.previousElementSibling).toBe(tagline)
        expect(tagline.style.display).toBe('none')
        expect(bylineIn(tombstone)).toBeNull()
        const head = roots.get(host).querySelector('.copy .head')
        expect(head.hidden).toBe(false)
        expect(head.querySelector('.author').textContent).toBe('u/someone')
        expect(head.querySelector('.label').textContent).toBe('Removed by moderators')
        const fold = foldOf(host)
        expect([fold.textContent, fold.parentElement.className]).toEqual(['[–]', 'byline'])
        // Reddit's box of the "[removed]" hidden whole, the copy outside it,
        // as a community's style may set that box off
        const box = entry.querySelector(':scope > .usertext')
        expect(box.style.display).toBe('none')
        expect(box.contains(host)).toBe(false)
        expect(roots.get(host).querySelector('.body').textContent).toBe('Words of t1_rem')
        // The tombstone's buttons stay
        expect(entry.querySelector(':scope > .buttons').hasAttribute('style')).toBe(false)
        // Folded by Reddit's own [–] (hidden with the tagline) or anything else,
        // the copy folds with it, its line staying, as a folded comment's tagline does
        tombstone.classList.remove('noncollapsed')
        tombstone.classList.add('collapsed')
        await vi.advanceTimersByTimeAsync(0)
        expect([host.getAttribute('style'), folded(host), fold.textContent]).toEqual([null, true, '[+]'])
        // Its line in the note opens the tombstone again, then goes to the copy shown
        const scrolledTo = []
        proto.scrollIntoView.mockImplementation(function () {
            scrolledTo.push([this, this.getAttribute('style')])
        })
        lineOf('t1_rem').click()
        await vi.advanceTimersByTimeAsync(0)
        expect(tombstone.classList.contains('collapsed')).toBe(false)
        expect([folded(host), fold.textContent]).toEqual([false, '[–]'])
        expect(scrolledTo).toEqual([[host, null]])
        // Taken down, the tombstone is Reddit's again
        tabListeners.forEach(listener => listener({ action: ARCHIVE_CHANGED, on: false, reset: true }))
        expect(entry.querySelector('.rev-kept-copy')).toBeNull()
        expect([tagline.hasAttribute('style'), box.hasAttribute('style')]).toEqual([false, false])
    })

    it('folds a filled "[removed]" on old reddit by the copy’s own [–], as Reddit’s does, and opens it again by its [+]', async () => {
        keptHere({ id: 't1_rem', parent: POST })
        showsRemovals()
        await open(THREAD, oldThread([oldComment('t1_rem', { kind: 'removed' })]), { newReddit: false })
        await settled()
        const tombstone = oldTombstone()
        const host = tombstone.querySelector(':scope > .entry .rev-kept-copy')
        // The copy's own [–] presses Reddit's, hidden in the tagline, as
        // Reddit's script answers it; where nothing does, old reddit's classes
        // are set as Reddit sets them
        const fold = foldOf(host)
        const reddit = tombstone.querySelector('.expand')
        let answered = 0
        const togglecomment = () => {
            answered++
            tombstone.classList.toggle('collapsed')
            tombstone.classList.toggle('noncollapsed')
            reddit.textContent = tombstone.classList.contains('collapsed') ? '[+]' : '[–]'
        }
        reddit.addEventListener('click', togglecomment)
        fold.click()
        await vi.advanceTimersByTimeAsync(0)
        expect([answered, tombstone.classList.contains('collapsed'), reddit.textContent]).toEqual([1, true, '[+]'])
        expect([folded(host), fold.textContent]).toEqual([true, '[+]'])
        fold.click()
        await vi.advanceTimersByTimeAsync(0)
        expect([answered, tombstone.classList.contains('collapsed'), reddit.textContent]).toEqual([2, false, '[–]'])
        expect([folded(host), fold.textContent]).toEqual([false, '[–]'])
        reddit.removeEventListener('click', togglecomment)
        fold.click()
        await vi.advanceTimersByTimeAsync(0)
        expect([answered, tombstone.classList.contains('collapsed'), reddit.textContent]).toEqual([2, true, '[+]'])
        expect(folded(host)).toBe(true)
        fold.click()
        await vi.advanceTimersByTimeAsync(0)
        expect([tombstone.classList.contains('collapsed'), reddit.textContent]).toEqual([false, '[–]'])
        expect(folded(host)).toBe(false)
    })

    it('fills an old reddit "[removed]" whose words aren’t in Reddit’s usual box, hiding the "[removed]" alone', async () => {
        keptHere({ id: 't1_rem', parent: POST })
        showsRemovals()
        // As Reddit might draw it anew: the words with no form around them
        const html = oldComment('t1_rem', { kind: 'removed' })
            .replace('<form class="usertext">', '<div class="words">')
            .replace('</div></div></form>', '</div></div></div>')
        await open(THREAD, oldThread([html]), { newReddit: false })
        await settled()
        const tombstone = oldTombstone()
        const entry = tombstone.querySelector(':scope > .entry')
        const host = entry.querySelector(':scope > .rev-kept-copy')
        expect(host.previousElementSibling).toBe(entry.querySelector(':scope > .tagline'))
        expect(entry.querySelector('.md').style.display).toBe('none')
        expect(entry.querySelector('.words').hasAttribute('style')).toBe(false)
        expect(roots.get(host).querySelector('.body').textContent).toBe('Words of t1_rem')
    })

    it('puts a filled copy in its tombstone’s place on new reddit: who wrote it in the row that said "[deleted]", which folds it, its words where the notice was', async () => {
        keptHere({ id: 't1_rem', parent: POST })
        await open(THREAD, thread([comment('t1_rem', { kind: 'removed' })]))
        await settled()
        const details = tombstone('t1_rem').querySelector(':scope > details')
        const host = keptCopyOf('t1_rem')
        expect(details.hasAttribute('open')).toBe(true)
        // Reddit's row of who wrote it, hidden, and the copy's in its place
        const row = details.querySelector(':scope > summary > [slot="commentMeta"]')
        expect(row.style.display).toBe('none')
        const byline = row.nextElementSibling
        expect(byline.className).toBe('rev-kept-byline')
        // The copy's whole line there: who wrote it, its label, when it was stored
        const line = roots.get(byline).querySelector('.head')
        expect([...line.children].map(el => el.className)).toEqual(['author', 'label', 'detail'])
        expect(line.querySelector('.author').textContent).toBe('u/someone')
        expect(line.querySelector('.label').textContent).toBe('Removed by moderators')
        expect(line.querySelector('.label').title).toBe('Reveddit Real-Time note')
        expect(line.querySelector('.detail').textContent).toBe('Your copy, stored 1 hour ago')
        // Reddit's notice hidden, the copy saying only its words
        expect(tombstone('t1_rem').querySelector('.md').style.display).toBe('none')
        expect(roots.get(host).querySelector('.copy .head').hidden).toBe(true)
        expect(roots.get(host).querySelector('.body').textContent).toBe('Words of t1_rem')
        // No fold of its own: a press on who wrote it is a press on Reddit's
        // row, which folds a comment
        expect(foldOf(host)).toBeNull()
        let pressed = 0
        details.querySelector(':scope > summary').addEventListener('click', () => pressed++)
        byline.click()
        expect(pressed).toBe(1)
    })

    it('where a comment draws itself in its own shadow root, as in 2025, and its row isn’t found, the copy’s own button folds it by the summary there', async () => {
        keptHere({ id: 't1_rem', parent: POST })
        // Its row in a slot of another name, so the copy keeps its own author line and button
        const html = thread([slottedTombstone('t1_rem').replace('slot="commentMeta"', 'slot="meta"')])
        await open(THREAD, html, { wait: false })
        const root = tombstone('t1_rem').attachShadow({ mode: 'open' })
        root.innerHTML =
            '<details><summary><slot name="meta"></slot></summary><slot></slot><slot name="actionRow"></slot></details>'
        const details = root.querySelector('details')
        await settle()
        await settled()
        const host = keptCopyOf('t1_rem')
        expect(bylineIn(tombstone('t1_rem'))).toBeNull()
        expect(details.hasAttribute('open')).toBe(true)
        // A press on the copy's own button is one on Reddit's summary, as a
        // person's on the row would be; where nothing answers it, the details
        // fold once Reddit's script has had its turn
        let pressed = 0
        details.querySelector(':scope > summary').addEventListener('click', () => pressed++)
        foldOf(host).click()
        expect(pressed).toBe(1)
        await vi.advanceTimersByTimeAsync(0)
        expect(details.hasAttribute('open')).toBe(false)
    })

    it('links the time in a filled copy’s byline to the comment’s own page, as Reddit’s row did', async () => {
        keptHere({ id: 't1_rem', parent: POST })
        answers['archive-show'] = ({ ids }) => ({
            ok: true,
            copies: ids.map(id => ({ ...copyOf(id), created: CREATED_MS })),
            later: [],
        })
        await open(THREAD, thread([comment('t1_rem', { kind: 'removed' })]))
        await settled()
        const when = roots.get(bylineIn(tombstone('t1_rem'))).querySelector('.when')
        expect([when.tagName, when.getAttribute('href')]).toEqual(['A', '/r/pics/comments/abc123/comment/rem/'])
        expect(when.title).toContain('2026')
    })

    it('where Reddit’s row isn’t found, the filled copy says who wrote it, and folds with its tombstone by a "−" that presses the row', async () => {
        keptHere({ id: 't1_rem', parent: POST })
        // As Reddit might name its row anew
        const renamed = comment('t1_rem', { kind: 'removed' }).replace('slot="commentMeta"', 'slot="commentHeader"')
        await open(THREAD, thread([renamed]))
        await settled()
        const details = tombstone('t1_rem').querySelector(':scope > details')
        const host = keptCopyOf('t1_rem')
        expect(bylineIn(tombstone('t1_rem'))).toBeNull()
        expect(details.querySelector('[slot="commentHeader"]').hasAttribute('style')).toBe(false)
        expect(roots.get(host).querySelector('.copy .head').hidden).toBe(false)
        // Its notice found all the same, and hidden
        expect(tombstone('t1_rem').querySelector('.md').style.display).toBe('none')
        const fold = foldOf(host)
        expect(details.hasAttribute('open')).toBe(true)
        expect([fold.textContent, fold.parentElement.className]).toEqual(['−', 'byline'])
        // Reddit's script hears the press on the row that folds a comment
        let pressed = 0
        details.querySelector(':scope > summary').addEventListener('click', () => pressed++)
        fold.click()
        // Folded as Reddit folds it, where Reddit's script hasn't, once it's had its turn
        expect([pressed, details.hasAttribute('open')]).toEqual([1, true])
        await vi.advanceTimersByTimeAsync(0)
        expect(details.hasAttribute('open')).toBe(false)
        // Folded already, it's Reddit's own control that opens it again
        fold.click()
        await vi.advanceTimersByTimeAsync(0)
        expect([pressed, details.hasAttribute('open')]).toEqual([1, false])
    })

    it('leaves Reddit’s notice where it isn’t found as the tombstone’s own, and never hides a part holding its buttons', async () => {
        keptHere({ id: 't1_a', parent: POST }, { id: 't1_b', parent: POST })
        const unnamed = comment('t1_a', { kind: 'removed' }).replace('<div class="md">', '<div class="notice">')
        // A part Reddit drew anew around the notice and the buttons alike
        const around = comment('t1_b', { kind: 'removed' })
            .replace('<div class="col-start-2"><div class="md">', '<div class="col-start-2 md"><div>')
            .replace('</div></div><div class="col-start-2"><div slot="actionRow">', '</div><div slot="actionRow">')
        await open(THREAD, thread([unnamed, around]))
        await settled()
        expect(keptCopyOf('t1_a')).toBeTruthy()
        expect(tombstone('t1_a').querySelector('.notice').hasAttribute('style')).toBe(false)
        // Who wrote it in Reddit's row all the same
        expect(bylineIn(tombstone('t1_a'))).toBeTruthy()
        const host = keptCopyOf('t1_b')
        expect(host).toBeTruthy()
        expect(tombstone('t1_b').querySelector('.md').contains(host)).toBe(true)
        expect(tombstone('t1_b').querySelectorAll('[data-rev-hidden]')).toHaveLength(1)
        expect(tombstone('t1_b').querySelector('[data-rev-hidden]').getAttribute('slot')).toBe('commentMeta')
    })

    it('on old reddit, asks for a "[removed]" as a removal and a comment the thread left out as unsettled, and checks only that one', async () => {
        keptHere({ id: 't1_rem', parent: POST }, { id: 't1_gone', parent: POST })
        showsRemovals()
        answers['archive-check'] = removedAll
        await open(THREAD, oldThread([oldComment('t1_a'), oldComment('t1_rem', { kind: 'removed' })]), {
            newReddit: false,
        })
        await settled()
        expect(sentOf('archive-show')).toEqual([
            { action: 'archive-show', post: POST, ids: ['t1_rem'] },
            { action: 'archive-show', post: POST, ids: ['t1_gone'], unsettled: true },
        ])
        expect(sentOf('archive-check').map(m => m.ids)).toEqual([['t1_gone']])
    })

    it('counts what a thread leaves out though it shows no comment at all, on new and old reddit', async () => {
        keptHere({ id: 't1_gone', parent: POST })
        await open(THREAD, thread([]))
        await settled()
        expect(noteText()).toContain("1 comment you read here isn't shown on Reddit now")
        _resetArchivePage()
        await open(THREAD, oldThread([]), { newReddit: false })
        await settled()
        expect(noteText()).toContain("1 comment you read here isn't shown on Reddit now")
    })

    it('counts again after Back, though every comment the page puts back was met before', async () => {
        keptHere({ id: 't1_gone', parent: POST })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(note()).toBeDefined()
        window.location.pathname = OTHER_THREAD
        await startArchive(true)
        expect(note()).toBeUndefined()
        window.location.pathname = THREAD
        await startArchive(true)
        await settled()
        expect(noteText()).toContain("1 comment you read here isn't shown on Reddit now")
    })

    it('asks nothing from a copy whose page moved on', async () => {
        keptHere({ id: 't1_gone', parent: POST })
        answers['archive-check'] = verdictsAll('unknown')
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        const button = buttonOf(hostOf('t1_gone'))
        window.location.pathname = OTHER_THREAD
        await startArchive(true)
        button.click()
        await vi.advanceTimersByTimeAsync(50)
        expect(sentOf('archive-check')).toHaveLength(1)
    })

    it('takes down what an earlier run of the script left, as after an update injects it again', async () => {
        keptHere({ id: 't1_gone', parent: POST })
        const leftovers =
            '<div class="rev-archive-note"></div><div class="rev-inserted-comment" data-rev-id="t1_old"></div>'
        // Its list for copies under a comment Reddit drew no replies for
        const leaf = comment('t1_a', { replyList: false }).replace(
            '</div></details>',
            '<div class="rev-rec-children"></div></div></details>',
        )
        await open(THREAD, leftovers + thread([leaf]))
        expect(document.querySelector('[data-rev-id="t1_old"]')).toBeNull()
        expect(document.querySelector('.rev-rec-children')).toBeNull()
        await settled()
        expect(document.querySelectorAll('.rev-archive-note')).toHaveLength(1)
    })

    it('puts a copy back again after Reddit draws the tree anew at the same address', async () => {
        keptHere({ id: 't1_gone', parent: 't1_a' }, { id: 't1_a', parent: POST })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(placed('t1_gone')).toBeTruthy()
        const fresh = document.createElement('div')
        fresh.innerHTML = commentTree([comment('t1_a')])
        document.querySelector('shreddit-comment-tree').replaceWith(...fresh.childNodes)
        expect(placed('t1_gone')).toBeNull()
        await startArchive(true)
        await settled()
        expect(placed('t1_gone')).toBeTruthy()
    })

    it('fills a tombstone though one of its replies was put back under it first', async () => {
        keptHere({ id: 't1_r', parent: 't1_t' })
        let answerTombstone
        answers['archive-show'] = ({ ids, unsettled }) =>
            unsettled
                ? { ok: true, copies: ids.map(copyOf), later: [] }
                : new Promise(resolve => (answerTombstone = resolve))
        await open(
            THREAD,
            thread([comment('t1_t', { kind: 'removed', replies: comment('t1_live', { parent: 't1_t' }) })]),
        )
        await settled()
        expect(placed('t1_r')).toBeTruthy()
        answerTombstone({ ok: true, copies: [copyOf('t1_t')], later: [] })
        await vi.advanceTimersByTimeAsync(50)
        // The reply's copy, and the tombstone's own
        expect(tombstone('t1_t').querySelectorAll('.rev-kept-copy')).toHaveLength(2)
    })

    it('shows only the focused comment’s own missing replies in a single comment’s thread', async () => {
        keptHere({ id: 't1_s', parent: 't1_p' }, { id: 't1_m', parent: 't1_f' })
        await open(`${THREAD}f/`, thread([comment('t1_p', { replies: comment('t1_f', { parent: 't1_p' }) })]))
        await settled()
        expect(placed('t1_m')).toBeTruthy()
        expect(placed('t1_s')).toBeNull()
        expect(sentOf('archive-check')[0].ids).toEqual(['t1_m'])
    })

    it('names a copy’s author as Reddit does, "[deleted]" for an account deleted since', async () => {
        const copies = [
            { id: 't1_named', author: 'someone', html: '<p>Words</p>', readAt: CREATED_MS },
            { id: 't1_gone', author: '[deleted]', html: '<p>Words</p>', readAt: CREATED_MS },
        ]
        answers['archive-show'] = ({ ids }) => ({ ok: true, copies: copies.filter(c => ids.includes(c.id)), later: [] })
        const removed = (id, reply) => comment(id, { kind: 'removed', replies: comment(reply, { parent: id }) })
        await open(THREAD, thread([removed('t1_named', 't1_r1'), removed('t1_gone', 't1_r2')]))
        const authorOf = id => roots.get(keptCopyOf(id)).querySelector('.author').textContent
        expect(authorOf('t1_named')).toBe('u/someone')
        expect(authorOf('t1_gone')).toBe('[deleted]')
    })

    it('takes the note away when the page moves on', async () => {
        keptHere({ id: 't1_gone', parent: POST })
        await open(THREAD, thread([comment('t1_a')]))
        await settled()
        expect(note()).toBeDefined()
        window.location.pathname = OTHER_THREAD
        await startArchive(true)
        expect(note()).toBeUndefined()
    })
})

// While the archive is off, every thread offers it in a note above its
// comments (archive-invite.ts), when the background says to, until a person
// turns it on or closes the note (the user, 12-03 and 12-27)
describe('the offer of the archive on a thread while it’s off', () => {
    let roots, realAttach, proto
    beforeEach(() => {
        roots = new Map()
        proto = parseHTML('<html></html>').window.HTMLElement.prototype
        realAttach = proto.attachShadow
        proto.attachShadow = function (init) {
            const root = realAttach.call(this, init)
            roots.set(this, root)
            return root
        }
        answers['archive-state'] = { ok: false, error: 'off', invite: true }
        answers['archive-invite'] = { ok: true }
    })
    afterEach(() => {
        proto.attachShadow = realAttach
    })
    const offer = () => document.querySelector('.rev-archive-invite')
    const part = selector => roots.get(offer())?.querySelector(selector)
    // A person's click. A page's own script can only make an untrusted one.
    const press = (button, trusted = true) => {
        const event = new window.Event('click', { bubbles: true, cancelable: true })
        Object.defineProperty(event, 'isTrusted', { value: trusted })
        button.dispatchEvent(event)
    }
    const plainThread = () => thread([comment('t1_a')])
    const change = change => tabListeners.forEach(listener => listener({ action: ARCHIVE_CHANGED, ...change }))

    it('offers it above the comments of a new reddit thread, saving nothing', async () => {
        await open(THREAD, plainThread())
        expect(offer().nextElementSibling.tagName.toLowerCase()).toBe('shreddit-comment-tree')
        expect(part('.from').textContent).toBe('Reveddit Real-Time note')
        expect(part('.status').textContent).toBe('Keep a copy of the posts and comments you read?')
        expect(part('.detail').textContent).toContain('your copy can show in its place')
        expect(part('.turn-on').textContent).toBe('Turn it on')
        expect(part('.close').getAttribute('aria-label')).toBe('Close')
        expect(sentOf('archive-save')).toEqual([])
    })

    it('offers it above an old reddit thread’s comments', async () => {
        await open(THREAD, oldThread([oldComment('t1_a')]), { newReddit: false })
        expect(offer().nextElementSibling.matches('.commentarea > .sitetable')).toBe(true)
    })

    it('offers it whatever a thread shows: a removal, an author’s deletion, or no comment yet', async () => {
        for (const kind of ['removed', 'deleted', undefined]) {
            for (const newReddit of [true, false]) {
                _resetArchivePage()
                const make = newReddit ? comment : oldComment
                const comments = kind ? [make('t1_a'), make('t1_x', { kind })] : []
                await open(THREAD, newReddit ? thread(comments) : oldThread(comments), { newReddit })
                expect(offer(), `${kind}, new reddit: ${newReddit}`).toBeTruthy()
            }
        }
    })

    it('offers it as soon as a thread’s comments come, where they come after its post', async () => {
        await open(THREAD, postElement(POST))
        expect(offer()).toBeNull()
        const late = document.createElement('div')
        late.innerHTML = commentTree([comment('t1_a')])
        document.querySelector('main').append(late.firstElementChild)
        await vi.advanceTimersByTimeAsync(0)
        expect(offer().nextElementSibling.tagName.toLowerCase()).toBe('shreddit-comment-tree')
    })

    it('offers nothing when the background says not to', async () => {
        for (const answer of [{ ok: false, error: 'off' }, { ok: false, error: 'forbidden' }, undefined]) {
            answers['archive-state'] = answer
            _resetArchivePage()
            await open(THREAD, plainThread())
            expect(offer()).toBeNull()
        }
    })

    it('offers nothing on a post on someone’s profile, whose comments aren’t kept', async () => {
        for (const newReddit of [true, false]) {
            _resetArchivePage()
            const shown = newReddit ? plainThread() : oldThread([oldComment('t1_a')])
            await open('/user/someone/comments/abc123/a_title/', shown, { newReddit })
            expect(offer()).toBeNull()
        }
    })

    it('is one note however often the page arrives, and comes back when Reddit draws the thread anew', async () => {
        await open(THREAD, plainThread())
        await startArchive(true)
        await startArchive(true)
        expect(document.querySelectorAll('.rev-archive-invite').length).toBe(1)
        const tree = document.querySelector('shreddit-comment-tree')
        offer().remove()
        tree.replaceWith(tree.cloneNode(true))
        await startArchive(true)
        expect(offer().nextElementSibling.tagName.toLowerCase()).toBe('shreddit-comment-tree')
    })

    it('stays off the next page, whose address comes before its comments', async () => {
        await open(THREAD, plainThread())
        offer().remove()
        window.location.pathname = OTHER_THREAD
        const next = document.createElement('div')
        next.innerHTML = commentTree([comment('t1_next', { post: OTHER_POST })], { post: OTHER_POST })
        document.querySelector('shreddit-comment-tree').replaceWith(next.firstElementChild)
        await vi.advanceTimersByTimeAsync(0)
        expect(offer()).toBeNull()
    })

    it('turns it on by a person’s click, keeping the note through the start that follows, which says it’s on', async () => {
        let answer
        answers['archive-invite'] = () => new Promise(resolve => (answer = resolve))
        await open(THREAD, plainThread())
        press(part('.turn-on'))
        expect(sentOf('archive-invite')).toEqual([{ action: 'archive-invite', answer: 'on' }])
        expect(part('.turn-on').disabled).toBe(true)
        // The background turns it on, and its tabs hear before the answer comes
        answers['archive-state'] = { ok: true, on: true }
        change({ on: true, reset: false })
        await settle()
        expect(offer()).toBeTruthy()
        answer({ ok: true })
        await vi.advanceTimersByTimeAsync(0)
        expect(part('.status').textContent).toBe('Copies of the posts and comments you read are on')
        expect(part('.turn-on')).toBeNull()
        expect(savedIds()).toEqual(['t1_a'])
    })

    it('says so when it didn’t turn on, and offers it again', async () => {
        answers['archive-invite'] = { ok: false, error: 'failed' }
        await open(THREAD, plainThread())
        press(part('.turn-on'))
        await vi.advanceTimersByTimeAsync(0)
        expect(part('.failed').textContent).toContain("It didn't turn on")
        expect(part('.turn-on').disabled).toBe(false)
    })

    it('closes for good by its ×, which the background keeps', async () => {
        await open(THREAD, plainThread())
        press(part('.close'))
        expect(sentOf('archive-invite')).toEqual([{ action: 'archive-invite', answer: 'no' }])
        expect(offer()).toBeNull()
    })

    it('takes no click a page’s own script makes', async () => {
        await open(THREAD, plainThread())
        press(part('.turn-on'), false)
        press(part('.close'), false)
        expect(sentOf('archive-invite')).toEqual([])
        expect(offer()).toBeTruthy()
    })

    it('goes when it’s turned on elsewhere or turned off, when closed in another tab, and when the page moves on', async () => {
        for (const changed of [{ on: true, reset: false }, { on: false, reset: true }, { on: false }]) {
            _resetArchivePage()
            answers['archive-state'] = { ok: false, error: 'off', invite: true }
            await open(THREAD, plainThread())
            expect(offer()).toBeTruthy()
            if (changed.on) answers['archive-state'] = { ok: true, on: true }
            change(changed)
            await settle()
            expect(offer()).toBeNull()
        }
        _resetArchivePage()
        answers['archive-state'] = { ok: false, error: 'off', invite: true }
        await open(THREAD, plainThread())
        window.location.pathname = '/user/someone/'
        await startArchive(true)
        expect(offer()).toBeNull()
    })

    // Old Reddit's pages can be put away for Back, as they were
    it('asks no more on a page Back brings out again, once closed or turned on elsewhere', async () => {
        const shows = async persisted => {
            window.dispatchEvent(Object.assign(new window.Event('pageshow'), { persisted }))
            await settle()
        }
        for (const state of [{ ok: false, error: 'off' }, { ok: true, on: true }]) {
            _resetArchivePage()
            answers['archive-state'] = { ok: false, error: 'off', invite: true }
            await open(THREAD, oldThread([oldComment('t1_a')]), { newReddit: false })
            await shows(true)
            expect(document.querySelectorAll('.rev-archive-invite')).toHaveLength(1)
            answers['archive-state'] = state
            await shows(false)
            expect(offer()).toBeTruthy()
            await shows(true)
            expect(offer()).toBeNull()
        }
    })
})
