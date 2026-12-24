import browser from 'webextension-polyfill'
import { browserOfUserAgent } from './diaglog'
import { REPORT_DETAILS, REPORT_FORM_URL, REPORT_LOG_MAX_CHARS } from './report'
import type { ReportDetails } from './report'

const runtimeAny = chrome.runtime as any

// Firefox asks people about "technical and interaction data" (the manifest's
// optional data_collection), which a report's details are, so there they go into
// the form only with a yes. After one it answers without asking, and after a no
// it asks again at the next click. Firefox 109 to 139 have nothing to ask and
// refuse the key. Only a tab may ask: on Windows the question is drawn under an
// open popup (Mozilla's bug 1798454), and closing the popup to answer ends its
// page, and with it whatever was to come after the answer.
const detailsAllowed = async (mayAsk: boolean): Promise<boolean> => {
    if (__BUILT_FOR__ !== 'firefox') return true
    try {
        return await browser.permissions[mayAsk ? 'request' : 'contains']({
            data_collection: ['technicalAndInteraction'],
        })
    } catch (error) {
        return /data_collection/.test(String(error))
    }
}

const readLog = (hideIds: boolean): Promise<string> =>
    new Promise(resolve =>
        runtimeAny.sendMessage(
            { action: 'get-diag-log', includeUsername: false, hideIds, maxChars: REPORT_LOG_MAX_CHARS },
            (resp?: { text?: string }) =>
                resolve((!runtimeAny.lastError && resp?.text) || 'The extension could not read its log.'),
        ),
    )

// Opens the report form, which fills in the details left here. From the options
// page, a tab of its own that stays open, Firefox's question comes first, as it
// can only be asked while the click still counts as the person's own, and a
// switch there says whether to hide the ids. The popup closes, and has no such
// switch: where Firefox has yet to get a yes, it opens the options page at that
// button instead.
export const reportProblem = async ({ closeWindow = true, hideIds = false } = {}) => {
    const allowed = await detailsAllowed(!closeWindow)
    if (closeWindow && !allowed) {
        chrome.tabs.create({ url: chrome.runtime.getURL('src/options.html#troubleshooting') })
        window.close()
        return
    }
    // After a no, nothing, in place of any that an earlier report left
    const details: ReportDetails | null = allowed
        ? {
              v: chrome.runtime.getManifest().version,
              b: browserOfUserAgent(navigator.userAgent) || 'unknown browser',
              l: await readLog(hideIds),
              h: hideIds,
              t: Date.now(),
          }
        : null
    // Full storage is a problem to report too: the form opens without them
    await browser.storage.local.set({ [REPORT_DETAILS]: details }).catch(() => {})
    chrome.tabs.create({ url: REPORT_FORM_URL })
    if (closeWindow) window.close()
}
