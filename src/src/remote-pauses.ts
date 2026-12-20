import { MECHANISM_ARCHIVE_PROFILES, MECHANISM_ARCHIVE_WATCH, MECHANISM_COLLAPSE_CHECK, NEWS_CACHE_KEY } from './news'
import { isMechanismDisabled } from './request-gates'

// The remote switches (news.ts) that pause all of what a setting on the
// options page governs, each with the dev key that beats it. The code they
// pause and the page that says so read them here, so the two always agree.

// chrome.storage.local.set({ dev_disable_collapse_check: true })  // or false
const DEV_DISABLE_COLLAPSE_CHECK_KEY = 'dev_disable_collapse_check'
const DEV_DISABLE_ARCHIVE_WATCH_KEY = 'dev_disable_archive_watch'
const DEV_DISABLE_ARCHIVE_PROFILES_KEY = 'dev_disable_archive_profiles'

// Thread reads for the person's comments collapsed for others (collapse-check.ts)
export const isCollapseCheckOff = () =>
    isMechanismDisabled(DEV_DISABLE_COLLAPSE_CHECK_KEY, MECHANISM_COLLAPSE_CHECK, false)
// Reads of the people watched (archive-watch.ts)
export const isArchiveWatchOff = () =>
    isMechanismDisabled(DEV_DISABLE_ARCHIVE_WATCH_KEY, MECHANISM_ARCHIVE_WATCH, false)
// Keeping and judging what profile pages list (archive-background.ts)
export const isArchiveProfilesOff = () =>
    isMechanismDisabled(DEV_DISABLE_ARCHIVE_PROFILES_KEY, MECHANISM_ARCHIVE_PROFILES, false)

// For the options page: each pause, and the local keys whose change can end or
// start one (the cached feed and the dev keys)
export const readPauses = async () => {
    const [collapse, watch, profiles] = await Promise.all([
        isCollapseCheckOff(),
        isArchiveWatchOff(),
        isArchiveProfilesOff(),
    ])
    return { collapse, watch, profiles }
}
export const PAUSE_KEYS = [
    NEWS_CACHE_KEY,
    DEV_DISABLE_COLLAPSE_CHECK_KEY,
    DEV_DISABLE_ARCHIVE_WATCH_KEY,
    DEV_DISABLE_ARCHIVE_PROFILES_KEY,
]
