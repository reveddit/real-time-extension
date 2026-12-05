// The personal archive's check (Phase 2). A thread's page (archive-missing.ts)
// finds comments its person read that the thread no longer shows, where
// nothing on the page could still be hiding them, and asks about a few at a
// time: on its own as the page settles, or when its person asks. Each is read
// on its own page, signed out with no cookies at all and never through a tab
// (www-fetcher.ts UNLINKED_KINDS), under a kind of page of its own, so a route
// refused to checks never rests monitoring's reads. Only the comment's own
// element decides (parse_html/new.ts readOwnComment). Never while a second
// account signs in, monitoring rests or a monitoring cycle runs (as the bridge
// waits for one), one check at a time, a fixed gap between reads.
import { getWwwHtmlFetcher, refusedOnEveryRoute } from './www-fetcher'
import {
    buildCommentThreadUrl,
    classifyCommentPage,
    FetchHtml,
    OwnCommentRead,
    readOwnComment,
    solveChallenge,
} from './parse_html/new'
import { isViewerConnecting } from './viewer'
import { failedStatus, isRateLimitedNow, noteRateLimited } from './request-gates'
import { workerSession } from './logged-in-fetch'
import { isCycleInFlight } from './monitoring'
import { isLoginWallMessage } from './login-wall-config'
import { CheckVerdict } from './archive-messages'

// Between two reads, whichever check asked. Kept in session storage too, as
// Chrome's worker stops between checks; a test lowers it.
export const _checkPace = { gapMs: 3000 }
const LAST_READ_KEY = 'personal_archive_check_read_at'
let lastReadAt = 0
let checking = false

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

// One comment's own page, and what its element says. A page served for
// another comment, or none, moves the fetcher to its next route. The full
// page, not page-verify's svc partial, which isn't measured to carry the
// comment's own element (PERSONAL-ARCHIVE-PLAN-2026-11.md §4).
const readOwnPage = async (
    fetchHtml: FetchHtml,
    id: string,
    post: string,
    subreddit: string,
): Promise<OwnCommentRead> => {
    const url = buildCommentThreadUrl(`/r/${subreddit}/comments/${post.replace(/^t3_/, '')}/`, id)
    if (!url) return { verdict: 'unknown' }
    const servedForComment = (html: string) => classifyCommentPage(html, id, 'removed') !== 'unknown'
    const html = await fetchHtml(url, servedForComment)
    const read = readOwnComment(html, id)
    if (read.verdict !== 'unknown' || servedForComment(html)) return read
    // Reddit's challenge, solved once, as page-verify solves it
    const solved = solveChallenge(html, url)
    return solved ? readOwnComment(await fetchHtml(solved, servedForComment), id) : { verdict: 'unknown' }
}

// What a failed read says of the page itself, which says nothing of the
// comment: gone (a 404 or 410), or the thread kept from signed-out readers (a
// 403 on every route, or a login page), as a members-only, quarantined or adult
// community's is. Anything else, such as a network failure, or one route's 403
// after another's captcha, says nothing.
const pageRefusal = (err: unknown): 'gone' | 'gated' | undefined => {
    if (isLoginWallMessage((err as Error)?.message)) return 'gated'
    const status = failedStatus(err)
    if (status === 404 || status === 410) return 'gone'
    return refusedOnEveryRoute(err) ? 'gated' : undefined
}

type CheckStop = 'busy' | 'resting' | 'failed' | 'off'
// The verdicts, and for each 'reddit' the edit its page showed, which the
// background weighs before it answers (archive-background.ts checkThread)
type OwnPagesRead =
    | {
          verdicts: Record<string, CheckVerdict>
          edits: Record<string, number>
          later: string[]
          stopped?: CheckStop
          gated?: boolean
      }
    | { error: 'busy' }

// Reads each comment's own page in turn. Right before each read, after the gap:
// a second account's sign-in, a rest or a monitoring cycle stops the check, and
// so does the archive turned off or cleared (stillWanted); what's left waits for
// another check, as does all of it while another check runs. A thread kept from
// signed-out readers ends the check with the rest of it unknown.
export const readOwnPages = async (
    comments: { id: string; post: string; subreddit: string }[],
    stillWanted: () => Promise<boolean>,
): Promise<OwnPagesRead> => {
    if (checking) return { error: 'busy' }
    checking = true
    const verdicts: Record<string, CheckVerdict> = {}
    const edits: Record<string, number> = {}
    try {
        const session = workerSession()
        const stored: Record<string, any> | undefined = await session?.get(LAST_READ_KEY).catch(() => undefined)
        lastReadAt = Math.max(lastReadAt, Number(stored?.[LAST_READ_KEY]) || 0)
        let fetchHtml: FetchHtml | undefined
        for (const [i, { id, post, subreddit }] of comments.entries()) {
            const left = () => comments.slice(i).map(c => c.id)
            // Never longer than the gap, whatever the clock did since
            const wait = Math.min(_checkPace.gapMs, lastReadAt + _checkPace.gapMs - Date.now())
            if (wait > 0) await sleep(wait)
            if (!(await stillWanted())) return { verdicts, edits, later: left(), stopped: 'off' }
            if (isCycleInFlight() || (await isViewerConnecting())) {
                return { verdicts, edits, later: left(), stopped: 'busy' }
            }
            if (await isRateLimitedNow()) return { verdicts, edits, later: left(), stopped: 'resting' }
            fetchHtml ??= (await getWwwHtmlFetcher({ kind: 'archive' })).fetchHtml
            lastReadAt = Date.now()
            session?.set({ [LAST_READ_KEY]: lastReadAt }).catch(() => {})
            try {
                const { verdict, edited } = await readOwnPage(fetchHtml, id, post, subreddit)
                verdicts[id] = verdict
                if (edited !== undefined) edits[id] = edited
            } catch (err) {
                // A 429 rests monitoring too
                if (noteRateLimited(err)) return { verdicts, edits, later: left(), stopped: 'resting' }
                const refusal = pageRefusal(err)
                if (refusal === 'gone') {
                    verdicts[id] = 'unknown'
                    continue
                }
                if (refusal === 'gated') {
                    comments.slice(i).forEach(c => (verdicts[c.id] = 'unknown'))
                    return { verdicts, edits, later: [], gated: true }
                }
                // No page came back: the rest wait for another check
                return { verdicts, edits, later: left(), stopped: 'failed' }
            }
        }
        return { verdicts, edits, later: [] }
    } finally {
        checking = false
    }
}

export const _resetArchiveCheck = () => {
    lastReadAt = 0
    checking = false
}
