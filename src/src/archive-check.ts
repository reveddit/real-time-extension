// The personal archive's clicked check (Phase 2). A thread's page
// (archive-page.ts) finds comments its person read that the thread no longer
// shows, where nothing on the page could still be hiding them, and a click asks
// about a few. Each is read on its own page, signed out, the way page-verify
// reads the user's own items: through the www fetcher, under a kind of page of
// its own, so a route refused to checks never rests monitoring's reads. Only
// the comment's own element decides (parse_html/new.ts ownCommentVerdict).
// Never while a second account signs in, monitoring rests or a monitoring
// cycle runs (as the bridge waits for one), one check at a time, a fixed gap
// between reads.
import { getWwwHtmlFetcher } from './www-fetcher'
import {
    buildCommentThreadUrl,
    classifyCommentPage,
    FetchHtml,
    ownCommentVerdict,
    solveChallenge,
} from './parse_html/new'
import { isViewerConnecting } from './viewer'
import { isRateLimitedNow, noteRateLimited } from './request-gates'
import { workerSession } from './logged-in-fetch'
import { isCycleInFlight } from './monitoring'
import { CheckVerdict } from './archive-messages'

// Between two reads, whichever click asked. Kept in session storage too, as
// Chrome's worker stops between clicks; a test lowers it.
export const _checkPace = { gapMs: 3000 }
const LAST_READ_KEY = 'personal_archive_check_read_at'
let lastReadAt = 0
let checking = false

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

// One comment's own page, and what its element says. A page served for
// another comment, or none, moves the fetcher to its next route.
const readOwnPage = async (
    fetchHtml: FetchHtml,
    id: string,
    post: string,
    subreddit: string,
): Promise<CheckVerdict> => {
    const url = buildCommentThreadUrl(`/r/${subreddit}/comments/${post.replace(/^t3_/, '')}/`, id)
    if (!url) return 'unknown'
    const servedForComment = (html: string) => classifyCommentPage(html, id, 'removed') !== 'unknown'
    const html = await fetchHtml(url, servedForComment)
    const verdict = ownCommentVerdict(html, id)
    if (verdict !== 'unknown' || servedForComment(html)) return verdict
    // Reddit's challenge, solved once, as page-verify solves it
    const solved = solveChallenge(html, url)
    return solved ? ownCommentVerdict(await fetchHtml(solved, servedForComment), id) : 'unknown'
}

export type CheckStop = 'busy' | 'resting' | 'failed'
export type OwnPagesRead =
    | { verdicts: Record<string, CheckVerdict>; later: string[]; stopped?: CheckStop }
    | { error: 'busy' }

// Reads each comment's own page in turn. A second account's sign-in, a rest or
// a monitoring cycle that begins during a click stops it before its next read, and what's left
// waits for another click, as does all of it while another check runs.
export const readOwnPages = async (
    comments: { id: string; post: string; subreddit: string }[],
): Promise<OwnPagesRead> => {
    if (checking) return { error: 'busy' }
    checking = true
    const verdicts: Record<string, CheckVerdict> = {}
    try {
        const session = workerSession()
        const stored: Record<string, any> | undefined = await session?.get(LAST_READ_KEY).catch(() => undefined)
        lastReadAt = Math.max(lastReadAt, Number(stored?.[LAST_READ_KEY]) || 0)
        const { fetchHtml } = await getWwwHtmlFetcher({ kind: 'archive' })
        for (const [i, { id, post, subreddit }] of comments.entries()) {
            const left = () => comments.slice(i).map(c => c.id)
            if (isCycleInFlight() || (await isViewerConnecting())) return { verdicts, later: left(), stopped: 'busy' }
            if (await isRateLimitedNow()) return { verdicts, later: left(), stopped: 'resting' }
            const wait = lastReadAt + _checkPace.gapMs - Date.now()
            if (wait > 0) await sleep(wait)
            lastReadAt = Date.now()
            session?.set({ [LAST_READ_KEY]: lastReadAt }).catch(() => {})
            try {
                verdicts[id] = await readOwnPage(fetchHtml, id, post, subreddit)
            } catch (err) {
                // No page came back, which says nothing of the comment: a 429
                // rests monitoring too, and any failure ends this click, the
                // rest asked again at the next
                return { verdicts, later: left(), stopped: noteRateLimited(err) ? 'resting' : 'failed' }
            }
        }
        return { verdicts, later: [] }
    } finally {
        checking = false
    }
}

export const _resetArchiveCheck = () => {
    lastReadAt = 0
    checking = false
}
