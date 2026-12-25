// Runs on reveddit.com at document_start, before any of the page's own scripts.
// It marks the page: <html data-reveddit-extension="version"
// data-reveddit-extension-store="chrome|edge|firefox">. The website
// (src/api/reddit/extensionStatus.ts) reads it to know right away that the
// extension is running, in every browser, and which store's version to compare
// it with (Edge can also install the Chrome store's build). Unlike the
// localStorage stamps content.ts writes at document_idle, the mark can't
// outlive a disabled or removed extension. Not registered on reddit.com, which
// should not learn the extension is installed.
import { REPORT_DETAILS, REPORT_DETAILS_MS, REPORT_FORM_URL } from './report'
import type { ReportDetails } from './report'

document.documentElement.setAttribute('data-reveddit-extension', chrome.runtime.getManifest().version)
document.documentElement.setAttribute('data-reveddit-extension-store', __STORE__)

// On the report form's page it also gives the details "Report a problem" left
// (popup-report.ts), when the page asks for them: again to a reload, or a second
// form, until they're too old and the background deletes them.
if (location.origin + location.pathname === REPORT_FORM_URL) {
    const runtimeAny = chrome.runtime as any
    window.addEventListener('message', ({ source, data }) => {
        if (source !== window || data?.type !== 'reveddit-report-request') return
        chrome.storage.local.get(REPORT_DETAILS, stored => {
            const left = stored?.[REPORT_DETAILS] as ReportDetails | null | undefined
            // A time ahead of now, as after the clock was set back, counts as recent
            const details = left && Date.now() - left.t < REPORT_DETAILS_MS ? left : null
            window.postMessage({ type: 'reveddit-report-response', details }, location.origin)
            if (left && !details) runtimeAny.sendMessage({ action: 'forget-report' }, () => void runtimeAny.lastError)
        })
    })
}
