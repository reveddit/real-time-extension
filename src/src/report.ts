// "Report a problem", in the popup and in the options page, opens the form on
// feedback.reveddit.com and leaves the details for it in storage.local: the
// version, the browser and the diagnostic log. The form's page asks the
// extension's script there for them (content-revddit-start.ts), shows them, and
// sends them only when the person presses Send. They aren't in the form's link,
// as a browser keeps links in its history, which many people sync. The log never
// has the username. It has the ids of posts and comments, which help find what
// was missed, unless the options page's switch hides them first. The form can
// hide them too, and always does in a report posted on GitHub.
//
// Import-free, so tests, any page and the script on the form's page can use it.

// A version's GitHub release, which holds the files the stores got, for a copy
// loaded from a folder. Its own page rather than releases/latest, so the download
// is the version the card names: the feed names a version once every store
// serves it, and by then the latest release can be a newer one, or an older one
// when a store refused the newest and its release was pulled back.
export const releaseUrl = (version: string) =>
    `https://github.com/reveddit/real-time-extension/releases/tag/v${version}`
export const REPORT_FORM_URL = 'https://feedback.reveddit.com/report'
// Where the details wait for the form's page, and for how long. When it never
// opens, they shouldn't fill in some later visit.
export const REPORT_DETAILS = 'report_details'
export const REPORT_DETAILS_MS = 5 * 60 * 1000
// The longest log the form takes. A report is filed as a GitHub issue, whose text
// can have 65,536 characters.
export const REPORT_LOG_MAX_CHARS = 50000
// Why reddit's login screen means connecting a second account, on reveddit.com
export const LOGIN_WALL_INFO_URL = 'https://www.reveddit.com/about/reddit-login/'
// What a shadowban is, on reveddit.com
export const SHADOWBAN_INFO_URL = 'https://www.reveddit.com/about/faq/#shadowban'

// Whether they were just left. A time ahead of now, as after the clock was set
// back, counts by how far it is, as one before now does.
export const isReportFresh = ({ t }: ReportDetails) => Math.abs(Date.now() - t) < REPORT_DETAILS_MS

export interface ReportDetails {
    v: string // version
    b: string // browser
    l: string // diagnostic log
    h: boolean // whether the log's ids are hidden already
    t: number // when they were left
}
