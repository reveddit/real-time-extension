// How often the person's own list is refreshed from their profile pages while
// Reddit refuses it as JSON (own-pages.ts), and what each choice costs, for
// the popup's and the options page's words. No imports: the pages import it.
//
// Decision 5 (the owner, 12-19): every 5 minutes, or at every check where the
// person chooses it (EVERY_CHECK_KEY, off by default). Checks go on at their
// own interval either way, and items already on the list are checked at each
// one; only new items wait for a refresh. A profile tab whose warning is up
// is asked again at this pace too (own-pages.ts, the owner, 12-19).
export const OWN_PAGES_REFRESH_MS = 5 * 60 * 1000
// Checks start up to 10 s late, so one within half a minute of the 5 minutes
// counts, and at one check a minute a refresh is every 5th check
export const REFRESH_SLACK_MS = 30 * 1000
// The choice, true for every check, kept in this browser's local storage (the
// owner, 12-19): it's about this browser's connection, and the options page
// stays the one writer of the synced options. The popup's line and the
// options page both write it, whole, the moment it's changed.
export const EVERY_CHECK_KEY = 'own_pages_every_check'
// The other choice of the backup's (decisions 4 and 6, the owner, 12-19):
// while the second account reads the person's profile pages, read further
// down them in turns, so posts and comments older than its three pages a tab
// get checked too, less often (viewer-lookup.ts). True for on, off by
// default, kept and written as EVERY_CHECK_KEY is.
export const OLDER_TOO_KEY = 'viewer_pages_older_too'
export const checksOlderToo = (stored: unknown): boolean => stored === true

// What the second account's pages keep (viewer-lookup.ts), here for the popup,
// which reads it to know when its line on older ones shows: while the second
// account last checked through the person's profile pages, and its last read
// of the first three pages left items of the person's below them. viewerToken:
// the connected account's, whose state it must be.
export const VIEWER_PAGES_KEY = 'viewer_pages'
export const showsOlderLine = (pages: unknown, viewerToken: unknown, user: unknown): boolean => {
    const state = pages as { token?: unknown; view?: unknown; beyond?: { user?: unknown } } | null | undefined
    return (
        !!state &&
        !!viewerToken &&
        state.token === viewerToken &&
        state.view === 'pages' &&
        typeof user === 'string' &&
        !!user &&
        state.beyond?.user === user.toLowerCase()
    )
}
// The line's words and its button, each way, and the options page's box
export const OLDER_LINE_OFF = "Some of your older posts and comments aren't being checked right now."
export const OLDER_LINE_ON = 'Your older posts and comments are checked too, less often than newer ones.'
export const OLDER_TOO_ON_BUTTON = 'Check older ones too'
export const OLDER_TOO_OFF_BUTTON = 'Stop checking older ones'
export const OLDER_TOO_HINT =
    "Only matters while Reddit isn't answering the usual way and your second account checks your posts and comments " +
    'through your Reddit profile page. Older ones are then checked in turns, less often than newer ones, with no ' +
    'more reads from Reddit at any check.'

// What a refresh downloads: two pages, the comments tab's first and the posts
// tab's, about 100 KB each as Reddit sends them signed in, compressed
// (PLAN-IF-JSON-CLOSES-2026-12.md's data figures)
const PAGE_KB = 100
const PAGES_A_REFRESH = 2
const DAY_MINUTES = 24 * 60

// Whether the person chose a refresh at every check, by what's stored
export const refreshesEveryCheck = (stored: unknown): boolean => stored === true

// The least time between refreshes, 0 for every check
export const refreshEveryMs = (everyCheck: boolean): number => (everyCheck ? 0 : OWN_PAGES_REFRESH_MS)

// The check interval the options give, in whole minutes, 1 by default
const intervalOf = (options: Record<string, unknown> | undefined): number => {
    const interval = Number(options?.interval)
    return Number.isInteger(interval) && interval > 0 ? interval : 1
}

// Whether the choice changes anything: checks 5 minutes or more apart refresh
// as often as it would either way
export const refreshChoiceMatters = (options: Record<string, unknown> | undefined): boolean =>
    intervalOf(options) * 60 * 1000 < OWN_PAGES_REFRESH_MS

// Minutes between refreshes, as checks at the interval chosen fall
const refreshMinutes = (options: Record<string, unknown> | undefined, everyCheck: boolean): number => {
    const interval = intervalOf(options)
    if (everyCheck) return interval
    return interval * Math.ceil((OWN_PAGES_REFRESH_MS - REFRESH_SLACK_MS) / 60000 / interval)
}

// What refreshing downloads a day, in MB, rounded as the words say it
const refreshMbPerDay = (options: Record<string, unknown> | undefined, everyCheck: boolean): number => {
    const mb = ((DAY_MINUTES / refreshMinutes(options, everyCheck)) * PAGES_A_REFRESH * PAGE_KB) / 1000
    return mb >= 100 ? Math.round(mb / 10) * 10 : Math.round(mb)
}

// The words for how often new posts and comments join the list. Where both
// kinds are due while other reads wait, one of them waits a check (review 2's
// M5), so a refresh at every check comes within a check or two, and one every
// 5 minutes about then (the owner, 12-19: say the pace honestly).
export const refreshWords = (options: Record<string, unknown> | undefined, everyCheck: boolean): string =>
    everyCheck || !refreshChoiceMatters(options)
        ? 'within a check or two'
        : `about every ${refreshMinutes(options, false)} minutes`

// The popup's line while the list comes from the pages (decision 7, 12-19)
export const OWN_PAGES_LINE =
    "Your posts and comments are being checked through your Reddit profile page, because Reddit isn't answering the usual way."

// What the pace means, and what the faster choice costs, in the words the
// popup's info and the options page both use. No cost where the choice changes
// nothing.
export const ownPagesPaceText = (
    options: Record<string, unknown> | undefined,
    everyCheck: boolean,
): { now: string; cost?: string } => {
    if (!refreshChoiceMatters(options)) {
        return {
            now: 'Your checks are 5 minutes or more apart, so new posts and comments join your list within a check or two.',
        }
    }
    const minutes = refreshMinutes(options, false)
    // The longest a new one waits: its refresh's time, and a check where the
    // other kind's refresh comes first (review 2's M5)
    const most = minutes + intervalOf(options)
    return {
        now: everyCheck
            ? 'Removals of posts and comments already on your list are noticed at every check, and new ones join the list within a check or two.'
            : 'Removals of posts and comments already on your list are still noticed at every check. ' +
              `New ones join the list about every ${minutes} minutes, so a removal right after you post can take up to about ${most} minutes to show.`,
        cost:
            'Picking up new ones within a check or two reads more from Reddit, as many pages a check as before Reddit stopped ' +
            `answering the usual way, and downloads about ${refreshMbPerDay(options, true)} MB a day instead of about ` +
            `${refreshMbPerDay(options, false)} MB.`,
    }
}
