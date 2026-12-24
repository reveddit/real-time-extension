import { browserOfUserAgent } from './diaglog'
import { newIssueUrl, REPORT_LOG_MAX_CHARS } from './report'

const runtimeAny = chrome.runtime as any

// Copies the diagnostic log and opens a new GitHub issue form that asks for it.
// The report is public, so the log never has the username. It has post and
// comment ids, which help find what was missed, unless hideIds, the options
// page's switch, swaps them for stand-ins. The popup has no such switch. The
// copy comes first: the new tab takes focus and closes the popup. The options
// page, a tab of its own, stays open.
export const reportProblem = ({ closeWindow = true, hideIds = false } = {}) => {
    const open = (logCopied: boolean) => {
        let version = ''
        try {
            version = chrome.runtime.getManifest().version
        } catch {
            /* ignored */
        }
        const runningOn = [version, browserOfUserAgent(navigator.userAgent)].filter(Boolean).join(', ')
        chrome.tabs.create({ url: newIssueUrl({ runningOn, logCopied }) })
        if (closeWindow) window.close()
    }
    runtimeAny.sendMessage(
        { action: 'get-diag-log', includeUsername: false, hideIds, maxChars: REPORT_LOG_MAX_CHARS },
        (resp: { text?: string; error?: string }) => {
            if (runtimeAny.lastError || !resp || typeof resp.text !== 'string') {
                open(false)
                return
            }
            navigator.clipboard.writeText(resp.text).then(
                () => open(true),
                () => open(false),
            )
        },
    )
}
