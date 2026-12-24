import browser from 'webextension-polyfill'
import { browserOfUserAgent } from './diaglog'
import { REPORT_DETAILS, REPORT_FORM_URL, REPORT_LOG_MAX_CHARS } from './report'
import type { ReportDetails } from './report'

const runtimeAny = chrome.runtime as any

// Firefox asks people about "technical and interaction data" (the manifest's
// optional data_collection), which a report's details are, so there they go into
// the form only with a yes. After one it answers without asking, and after a no
// it asks again at the next click. Firefox 109 to 139 have nothing to ask and
// refuse the key.
const detailsAllowed = async (): Promise<boolean> => {
    if (__BUILT_FOR__ !== 'firefox') return true
    try {
        return await browser.permissions.request({ data_collection: ['technicalAndInteraction'] })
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

// Opens the report form, which fills in the details left here. Firefox's
// question comes first, as it can only be asked while the click still counts as
// the person's own. The popup then closes. The options page, a tab of its own,
// stays open, and its switch says whether to hide the ids; the popup has no such
// switch.
export const reportProblem = async ({ closeWindow = true, hideIds = false } = {}) => {
    // After a no, nothing, in place of any that an earlier report left
    const details: ReportDetails | null = (await detailsAllowed())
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
