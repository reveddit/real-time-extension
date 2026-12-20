// The personal archive's check (Phase 2). A thread's page (archive-missing.ts)
// finds comments its person read that the thread no longer shows, where
// nothing on the page could still be hiding them, and asks about a few at a
// time: on its own as the page settles, or when its person asks; so do a
// community's comment page (archive-listing.ts) and its new posts
// (archive-new-posts.ts), the last for posts. Each is read on its own page
// and never through a tab, signed in wherever the browser has
// a Reddit login (SUBREDDIT-REMOVALS-PLAN-2026-12.md, "Checks signed in"; the
// user, 12-04: Reddit is moving to logged-in reads only). The accounts, in
// order: the second account when one is connected, signed in and not resting
// (viewer.ts fetchHtmlAsViewer), so the person's own account is left out of
// what's read; else the person's own login, when monitoring's login check last
// found the browser signed in (logged-in-fetch.ts fetchLoggedIn); else, with
// no Reddit login in the browser, signed out with no cookies at all
// (www-fetcher.ts UNLINKED_KINDS), under a kind of page of its own, so a route
// refused to checks never rests monitoring's reads. Only the comment's own
// element decides (parse_html/new.ts readOwnComment), or the post's
// (readOwnPost). Never while a second
// account signs in, monitoring rests or a monitoring cycle runs (as the bridge
// waits for one), one check at a time, a fixed gap between reads.
import browser from 'webextension-polyfill'
import { getWwwHtmlFetcher, refusedOnEveryRoute } from './www-fetcher'
import {
    buildCommentThreadUrl,
    buildPostThreadUrl,
    classifyCommentPage,
    FetchHtml,
    isCaptchaPage,
    isSolvedChallengeUrl,
    OwnPostPage,
    postPageServed,
    readOwnComment,
    readOwnPostPage,
    solveChallenge,
} from './parse_html/new'
import {
    checkViewerIdentity,
    fetchHtmlAsViewer,
    fetchJsonAsViewer,
    getViewer,
    hasRedditLoginCookie,
    hasViewerLoginCookie,
    installViewerHeaderRule,
    isViewerConnecting,
    VIEWER_IDENTITY_KEY,
    VIEWER_IDENTITY_TTL_MS,
    ViewerAccount,
} from './viewer'
import { FetchJson, isViewerJsonRefused, viewerRestUntil } from './viewer-lookup'
import { extraReadsWait, failedStatus, isFresh, isRateLimitedNow, noteRateLimited, readLocal } from './request-gates'
import {
    fetchJsonLoggedIn,
    fetchLoggedIn,
    isBlockPageByWords,
    withDeadline,
    workerSession,
    WWW_FETCH_TIMEOUT_MS,
} from './logged-in-fetch'
import { isCycleInFlight, LOGIN_SEEN_KEY } from './monitoring'
import { isLoginWallMessage, isLoginWallPage, loginWallLanding } from './login-wall-config'
import { dlog } from './diaglog'
import { CheckVerdict } from './archive-messages'

// Between two reads, whichever check asked, or watching (archive-watch.ts).
// Kept in session storage too, as Chrome's worker stops between checks; a
// test lowers it.
export const _checkPace = { gapMs: 3000 }
const LAST_READ_KEY = 'personal_archive_check_read_at'
let lastReadAt = 0
let checking = false

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

// The last read's time, as session storage keeps it over a stopped worker
const recallLastRead = async () => {
    const stored: Record<string, any> | undefined = await workerSession()
        ?.get(LAST_READ_KEY)
        .catch(() => undefined)
    lastReadAt = Math.max(lastReadAt, Number(stored?.[LAST_READ_KEY]) || 0)
}
// The gap since the last read, never longer than the gap, whatever the clock
// did since
export const awaitReadGap = async () => {
    const wait = Math.min(_checkPace.gapMs, lastReadAt + _checkPace.gapMs - Date.now())
    if (wait > 0) await sleep(wait)
}
// A read going out now
export const noteRead = () => {
    lastReadAt = Date.now()
    workerSession()
        ?.set({ [LAST_READ_KEY]: lastReadAt })
        .catch(() => {})
}
// Watching's reads in the checks' turn, one read at a time whoever asked:
// 'busy' while a check reads, and a check is busy while watching reads
// (archive-watch.ts; a round that meets a check waits for the next, held
// low 58)
export const inReadTurn = async <T>(read: () => Promise<T>): Promise<T | 'busy'> => {
    if (checking) return 'busy'
    checking = true
    try {
        await recallLastRead()
        return await read()
    } finally {
        checking = false
    }
}

// One comment's own page, and what its element says; or a post's (Step 3),
// named as its own post, its thread page, and what its element says there
// (parse_html/new.ts readOwnPostPage), for a copy marked watched by its rule for
// a watched person's post (finding 174). A page served for another comment or
// post, or none, moves the signed-out fetcher to its next route. The full
// page, not page-verify's svc partial, which isn't measured to carry the
// comment's own element (PERSONAL-ARCHIVE-PLAN-2026-11.md §4).
const readOwnPage = async (
    fetchHtml: FetchHtml,
    id: string,
    post: string,
    subreddit: string,
    watched: boolean,
): Promise<OwnPostPage> => {
    const isPost = id === post
    const url = isPost
        ? buildPostThreadUrl(subreddit, post)
        : buildCommentThreadUrl(`/r/${subreddit}/comments/${post.replace(/^t3_/, '')}/`, id)
    if (!url) return { verdict: 'unknown' }
    const servedFor = isPost
        ? (html: string) => postPageServed(html, id)
        : (html: string) => classifyCommentPage(html, id, 'removed') !== 'unknown'
    const readPage = (html: string): OwnPostPage =>
        isPost ? readOwnPostPage(html, id, watched) : readOwnComment(html, id)
    const html = await fetchHtml(url, servedFor)
    const read = readPage(html)
    if (read.verdict !== 'unknown' || servedFor(html)) return read
    // Reddit's challenge, solved once, as page-verify solves it, and its answer
    // read with the same account
    const solved = solveChallenge(html, url)
    return solved ? readPage(await fetchHtml(solved, servedFor)) : { verdict: 'unknown' }
}

// What a failed read says of the page itself, which says nothing of the
// comment: gone (a 404 or 410), or the thread closed to the reading account
// (a signed-in read's SignedInRefusal 'gate'; signed out, a 403 on every route,
// or a login page), as a members-only, quarantined or adult community's is.
// Anything else, such as a network failure, or one route's 403 after another's
// captcha, says nothing.
const pageRefusal = (err: unknown): 'gone' | 'gated' | undefined => {
    if (err instanceof SignedInRefusal) return err.why === 'gate' ? 'gated' : undefined
    if (isLoginWallMessage((err as Error)?.message)) return 'gated'
    const status = failedStatus(err)
    if (status === 404 || status === 410) return 'gone'
    return refusedOnEveryRoute(err) ? 'gated' : undefined
}

// A signed-in read that got no page: the edge's block page in both cache
// modes ('blocked'), or the page's own gate ('gate'): any other 403, or a
// login page, as for a private community the account isn't in
class SignedInRefusal extends Error {
    constructor(readonly why: 'blocked' | 'gate') {
        super(`www.reddit.com refused the page: ${why}`)
    }
}
const httpFailure = (status: number) => new Error(`www.reddit.com request failed: ${status}`)

// A signed-in read's answer, as the check takes it: the page, or an error
// the check reads as the signed-out fetcher's. A page that isn't the comment's
// goes back to readOwnPage, which solves a first challenge and reads anything
// else as unknown, but a captcha or a challenge met again is no page.
const pageOf = (
    url: string,
    status: number,
    html: string | undefined,
    landed: string | undefined,
    accept?: (html: string) => boolean,
): string => {
    if (landed && loginWallLanding(landed)) throw new SignedInRefusal('gate')
    if (status === 403) throw new SignedInRefusal('gate')
    if (html === undefined || status < 200 || status >= 300) throw httpFailure(status)
    if (accept?.(html)) return html
    if (isLoginWallPage(html)) throw new SignedInRefusal('gate')
    if (isCaptchaPage(html) || (isSolvedChallengeUrl(url) && solveChallenge(html, url) !== null)) {
        throw new Error('www.reddit.com request refused: no page for a signed-in read')
    }
    return html
}

// As the second account: its marker on the address, the solved challenge's
// too, the browser's cookies left off and its own added by its header rule
const asViewer =
    (viewer: ViewerAccount): FetchHtml =>
    async (url, accept) => {
        const answer = await fetchHtmlAsViewer(url, viewer, isBlockPageByWords)
        if (answer.blocked) throw new SignedInRefusal('blocked')
        return pageOf(url, answer.status, answer.html, answer.url, accept)
    }
// With the person's own login, from the background, the body read under the
// same deadline as the request
const withLogin: FetchHtml = (url, accept) =>
    withDeadline(WWW_FETCH_TIMEOUT_MS, async signal => {
        const { response, blockPage } = await fetchLoggedIn(url, { signal, isBlock: isBlockPageByWords })
        if (blockPage) throw new SignedInRefusal('blocked')
        const html = response.ok ? await response.text() : undefined
        return pageOf(url, response.status, html, response.redirected ? response.url : undefined, accept)
    })

// Half an hour without checks or watch reads (archive-watch.ts) for a
// signed-in account after the edge refused its read in both cache modes, so
// the next in the order takes over; its other reads (monitoring's,
// restViewer's in viewer-lookup.ts) are untouched.
// A community whose own gate the second account met is noted for a day, and
// a check's read there starts with the person's login, since a member may
// read it. Each kept as when it began, which must be in the past.
const REST_MS = 30 * 60 * 1000
const GATE_NOTE_MS = 24 * 60 * 60 * 1000
const MAX_GATED = 100
export const CHECK_REST_VIEWER_KEY = 'archive_check_rest_viewer'
export const CHECK_REST_LOGIN_KEY = 'archive_check_rest_login'
export const CHECK_GATED_KEY = 'archive_check_gated'

// A rest dated ahead by a clock since put right says nothing, and is removed,
// so it doesn't begin a rest of its own once real time reaches it
const readRest = async (key: string): Promise<any> => {
    const stored: any = await readLocal(key, null)
    if (Number(stored?.t) > Date.now()) {
        await browser.storage.local.remove(key).catch(() => {})
        return null
    }
    return stored
}
const isResting = (rest: any) => isFresh(Number(rest?.t) || 0, REST_MS, Date.now())

type Account = 'viewer' | 'login' | 'signed_out'
interface Reader {
    as: Account
    fetchHtml: FetchHtml
    viewer?: ViewerAccount
}
// The rest of the account a check or a watch read (archive-watch.ts) read as
const rest = async (reader: { as: Account; viewer?: ViewerAccount }) => {
    if (reader.as === 'signed_out') return
    const t = Date.now()
    await browser.storage.local
        .set(
            reader.as === 'viewer'
                ? { [CHECK_REST_VIEWER_KEY]: { token: reader.viewer?.token, t } }
                : { [CHECK_REST_LOGIN_KEY]: { t } },
        )
        .catch(() => {})
    dlog(
        'verify',
        `[reveddit] personal archive: Reddit's block page in both cache modes; ` +
            `${reader.as === 'viewer' ? "the second account's" : "the login's"} checks and watch reads rest half an hour`,
    )
}

const gatedNotes = async (): Promise<Record<string, number>> => {
    const now = Date.now()
    const stored = await readLocal<Record<string, number>>(CHECK_GATED_KEY, {})
    return Object.fromEntries(
        Object.entries(stored && typeof stored === 'object' ? stored : {}).filter(([, t]) =>
            isFresh(Number(t) || 0, GATE_NOTE_MS, now),
        ),
    )
}
const isGated = async (subreddit: string) => subreddit.toLowerCase() in (await gatedNotes())
const noteGated = async (subreddit: string) => {
    const kept = Object.entries(await gatedNotes())
        .sort(([, a], [, b]) => b - a)
        .slice(0, MAX_GATED - 1)
    await browser.storage.local
        .set({ [CHECK_GATED_KEY]: Object.fromEntries([...kept, [subreddit.toLowerCase(), Date.now()]]) })
        .catch(() => {})
}

// The second account, when one is connected and not known signed out (its
// login cookie expired, or Reddit last said so), nor resting from checks or
// from its own lookups. As monitoring's lookup does (viewer-lookup.ts, held
// low 55), its header rule is made again first, since a cookie may have
// expired since the worker started, and Reddit is asked who it is, at most
// every half hour (viewer.ts checkViewerIdentity), an answer naming no one or
// someone else passing it over. 'limited' after a 429 there, which rests every
// read of Reddit's, as any 429 does, and is an extra read's where extra says
// the read it's asked for is one (request-gates.ts extraReadsWait).
// While Reddit refuses its JSON (viewer-lookup.ts isViewerJsonRefused):
// watching, which reads JSON, passes it over; the checks of kept copies, which
// read pages, use it while its pages work (decision 3, the owner, 12-19), as
// monitoring's lookups read its profile pages then, keeping those reads off
// the person's own login. Reddit isn't asked who it is then, which would be a
// read of its JSON: a page of monitoring's in the last half hour must have
// said it's the account (viewer-lookup.ts readPageListings), else it's passed
// over as before.
const workingViewer = async (extra: boolean, reads: 'pages' | 'json'): Promise<ViewerAccount | null | 'limited'> => {
    const viewer = await getViewer()
    if (!viewer) return null
    if (!(await hasViewerLoginCookie(viewer))) return null
    const identity: any = await readLocal(VIEWER_IDENTITY_KEY, null)
    if (identity?.token === viewer.token && identity?.result === 'signed_out') return null
    const resting = await readRest(CHECK_REST_VIEWER_KEY)
    if (resting?.token === viewer.token && isResting(resting)) return null
    if ((await viewerRestUntil(viewer)) > Date.now()) return null
    if (await isViewerJsonRefused()) {
        const seen =
            identity?.token === viewer.token &&
            identity?.result === 'ok' &&
            isFresh(Number(identity?.t), VIEWER_IDENTITY_TTL_MS, Date.now())
        if (reads === 'json' || !seen) return null
        await installViewerHeaderRule().catch(() => {})
        return viewer
    }
    await installViewerHeaderRule().catch(() => {})
    try {
        return (await checkViewerIdentity(viewer)) === 'signed_out' ? null : viewer
    } catch (err) {
        return noteRateLimited(err, extra) ? 'limited' : null
    }
}

// Whether the browser has a Reddit login: its login cookie, unless
// monitoring's login check last found nobody signed in with it (held low 54).
// A cookie the check hasn't answered for yet counts, so a login check Reddit
// keeps refusing doesn't hold checks up, and its reads go with the login all
// the same.
export const hasBrowserLogin = async (): Promise<boolean> => {
    if (!(await hasRedditLoginCookie())) return false
    const seen: any = await readLocal(LOGIN_SEEN_KEY, null)
    return seen?.signedIn !== false
}

type CheckStop = 'busy' | 'resting' | 'failed' | 'off'
// Who reads a comment in this community now, or why no one may: with every
// signed-in account resting while the browser has a login, the check waits
// ('resting'), never reading signed out
const readerFor = async (
    subreddit: string,
    signedOut: () => Promise<FetchHtml>,
    extra: boolean,
): Promise<Reader | CheckStop> => {
    const login = await hasBrowserLogin()
    if (!(login && (await isGated(subreddit)))) {
        const viewer = await workingViewer(extra, 'pages')
        if (viewer === 'limited') return 'resting'
        if (viewer) return { as: 'viewer', fetchHtml: asViewer(viewer), viewer }
    }
    if (login) {
        return isResting(await readRest(CHECK_REST_LOGIN_KEY)) ? 'resting' : { as: 'login', fetchHtml: withLogin }
    }
    return { as: 'signed_out', fetchHtml: await signedOut() }
}

// Who reads a watched person's listings now (archive-watch.ts), by the
// checks' order, or why no one may. Never signed out: with no Reddit login in
// the browser, 'signed_out', second account or not, as blocks are checked
// with the person's own login (Step 4's "Reads"). Then the second account
// when it works, else the person's login unless it rests ('resting', as with
// a 429 asking who the second account is). Each read is a kind of request of
// its own, apart from monitoring's lookups of the user's own listings (held
// low 52). rest: after Reddit's block page in both cache modes, that
// account's checks and watch reads rest half an hour.
export const WATCH_KIND = 'watch:'
export interface WatchReader {
    as: 'viewer' | 'login'
    fetchJson: FetchJson
    rest: () => Promise<void>
}
export const watchReader = async (): Promise<WatchReader | 'signed_out' | 'resting'> => {
    if (!(await hasBrowserLogin())) return 'signed_out'
    // Every watch read is an extra read
    const viewer = await workingViewer(true, 'json')
    if (viewer === 'limited') return 'resting'
    if (viewer) {
        return {
            as: 'viewer',
            fetchJson: url => fetchJsonAsViewer(url, viewer, WATCH_KIND),
            rest: () => rest({ as: 'viewer', viewer }),
        }
    }
    return loginReader()
}
// The person's own login for a watch's block read (archive-watch.ts, Step 4's
// "Blocks"), or why it may not read: never with no Reddit login in the
// browser, nor while it rests
export const loginWatchReader = async (): Promise<WatchReader | 'signed_out' | 'resting'> =>
    (await hasBrowserLogin()) ? loginReader() : 'signed_out'
// The person's own login, unless it rests
const loginReader = async (): Promise<WatchReader | 'resting'> =>
    isResting(await readRest(CHECK_REST_LOGIN_KEY))
        ? 'resting'
        : { as: 'login', fetchJson: url => fetchJsonLoggedIn(url, WATCH_KIND), rest: () => rest({ as: 'login' }) }

// The verdicts, and for each 'reddit' the edit its page showed, which the
// background weighs before it answers (archive-background.ts checkThread),
// and the posts Reddit's title marked (retitled), which no edit undoes, with
// how many pages it read, which a listing's hourly cap counts
type OwnPagesRead =
    | {
          verdicts: Record<string, CheckVerdict>
          edits: Record<string, number>
          retitled: string[]
          later: string[]
          reads: number
          stopped?: CheckStop
          gated?: boolean
      }
    | { error: 'busy' }

// Reads each comment's own page in turn, and each post's, named as its own
// post. Right before each read, after the gap:
// a second account's sign-in, a rest or a monitoring cycle stops the check, and
// so does the archive turned off or cleared (stillWanted); what's left waits for
// another check, as does all of it while another check runs. Never more reads
// than comments: a comment whose community's gate the second account met is
// read again with the person's login in the last comment's turn, and the last
// goes back unread. A thread closed to the person's login, or to the only
// account there is, ends the check: its comments left are unknown, and those of
// any other thread, as a community's comment page asks about many, wait
// (held low 15), since a gate may be one thread's alone, as an adult post's.
// extra: the check is an extra read, one the archive makes on its own, which
// also waits after a 429 until the person's own posts and comments have been
// read (request-gates.ts extraReadsWait), and whose 429 halves the extras'
// caps; a person's click isn't one, and waits only for the backoff.
export const readOwnPages = async (
    comments: { id: string; post: string; subreddit: string; watched?: true }[],
    stillWanted: () => Promise<boolean>,
    extra: boolean,
): Promise<OwnPagesRead> => {
    if (checking) return { error: 'busy' }
    checking = true
    const verdicts: Record<string, CheckVerdict> = {}
    const edits: Record<string, number> = {}
    const retitled: string[] = []
    const posts = new Map(comments.map(c => [c.id, c.post]))
    let reads = 0
    try {
        await recallLastRead()
        // Still to read, the next first, and given back unread
        const queue = comments.slice()
        const later: string[] = []
        const left = () => [...queue.map(c => c.id), ...later]
        let signedOut: FetchHtml | undefined
        const signedOutFetch = async () => (signedOut ??= (await getWwwHtmlFetcher({ kind: 'archive' })).fetchHtml)
        while (queue.length) {
            const comment = queue[0]
            const { id, post, subreddit, watched } = comment
            await awaitReadGap()
            if (!(await stillWanted())) return { verdicts, edits, retitled, later: left(), reads, stopped: 'off' }
            if (isCycleInFlight() || (await isViewerConnecting())) {
                return { verdicts, edits, retitled, later: left(), reads, stopped: 'busy' }
            }
            if (extra ? await extraReadsWait() : await isRateLimitedNow()) {
                return { verdicts, edits, retitled, later: left(), reads, stopped: 'resting' }
            }
            const reader = await readerFor(subreddit, signedOutFetch, extra)
            if (typeof reader === 'string') return { verdicts, edits, retitled, later: left(), reads, stopped: reader }
            noteRead()
            reads++
            try {
                const { verdict, edited, titled } = await readOwnPage(
                    reader.fetchHtml,
                    id,
                    post,
                    subreddit,
                    watched === true,
                )
                queue.shift()
                verdicts[id] = verdict
                if (edited !== undefined) edits[id] = edited
                if (titled) retitled.push(id)
            } catch (err) {
                // A 429 rests monitoring too
                if (noteRateLimited(err, extra)) {
                    return { verdicts, edits, retitled, later: left(), reads, stopped: 'resting' }
                }
                if (err instanceof SignedInRefusal && err.why === 'blocked') {
                    await rest(reader)
                    return { verdicts, edits, retitled, later: left(), reads, stopped: 'failed' }
                }
                const refusal = pageRefusal(err)
                if (refusal === 'gone') {
                    queue.shift()
                    verdicts[id] = 'unknown'
                    continue
                }
                if (refusal === 'gated') {
                    if (reader.as === 'viewer' && (await hasBrowserLogin())) {
                        // A member may read it: the person's login reads it in
                        // the last comment's turn, and that one waits
                        await noteGated(subreddit)
                        queue.shift()
                        const last = queue.pop()
                        if (last) queue.push(comment)
                        later.unshift((last || comment).id)
                        continue
                    }
                    const unread = left()
                    unread.filter(other => posts.get(other) === post).forEach(other => (verdicts[other] = 'unknown'))
                    return {
                        verdicts,
                        edits,
                        retitled,
                        later: unread.filter(other => posts.get(other) !== post),
                        reads,
                        gated: true,
                    }
                }
                // No page came back: the rest wait for another check
                return { verdicts, edits, retitled, later: left(), reads, stopped: 'failed' }
            }
        }
        return { verdicts, edits, retitled, later, reads }
    } finally {
        checking = false
    }
}

export const _resetArchiveCheck = () => {
    lastReadAt = 0
    checking = false
}
