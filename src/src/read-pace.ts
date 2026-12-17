// The pace of the logged-out reads, by reddit's own count of them
// (rate-headers.ts): numbers in, yes or no out. A check always reads the first
// page of the profile's two tabs. Paced here are the tabs' older pages, and the
// own pages of the items it checks one by one (page-verify.ts).
//
// Measured on 2026-12-15 and 16, over 288 answers: reddit counts each set of
// logged-out cookies, in windows of ten minutes, and allows 275 units in one,
// or 200 just after the cookies start over. A first page costs 1, an older
// page 5, a comment's own page 3, and most refused reads count too. Of all
// that, only OWN_PAGE_COST is written down here. Each answer says what's used,
// what's left and how long the window still runs, and what a read of the older
// pages costs is measured, so a change of reddit's is followed at the next check.
import type { RateCount } from './rate-headers'

// How often the older pages are read with nothing better to go by, and how
// long what they listed serves the checks after that (requests.ts)
export const OLDER_PAGES_MS = 10 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
// What an own page is taken to cost until one costs more
const OWN_PAGE_COST = 3

// What's left, less a tenth of the whole: by the costs above, reddit's 429s of
// 2026-12-13 came at 236 to 288 units
const room = ({ left, used }: RateCount): number => left - (left + used) / 10

// Whether a check goes on to the older pages, once its first pages are in and
// don't reach every item. sinceTry: since a check last asked for an older page,
// NaN when none has. again: that try failed, the first to since a read, and what
// the read listed no longer serves. cost: what reading them adds to the count,
// 0 while that isn't known. since429: since the last 429, null when none is on
// record.
export const olderPagesDue = ({
    sinceTry,
    again,
    cost,
    count,
    since429,
}: {
    sinceTry: number
    again: boolean
    cost: number
    count: RateCount | undefined
    since429: number | null
}): boolean => {
    // Once an hour whatever the count says, so that a wrong one can slow them
    // down but never stop them. A clock set back reads as due too.
    if (!(sinceTry >= 0 && sinceTry < HOUR_MS)) return true
    // One failed try doesn't cost ten more minutes: after four of the five in 32
    // hours of one log, the next check read everything (2026-12-15 and 16)
    const usual = again || sinceTry >= OLDER_PAGES_MS
    if (!count || !cost) return usual
    // At the usual pace, when they fit beside the first pages still to come
    // before the window ends, two a minute
    if (usual) return room(count) >= cost + count.reset / 30
    // Sooner, they may use up to half of the window: what's left of that half,
    // spread evenly over the time left. Not for a day after a 429, which means
    // a limit the count doesn't show.
    const half = (count.left - count.used) / 2
    return !(since429 !== null && since429 < DAY_MS) && half > 0 && sinceTry >= (count.reset * 1000 * cost) / half
}

// Asked before each own page a check reads, whichever list it's for. The first
// is always read: a removed item is only reported once its own page was read,
// so with none read every alert would stop, and nothing would say so. More are
// read while there's room, until the window ends, for two first pages and an
// own page a minute, and a minute's more. The rest wait for a later check.
// countNow: the count as the check's answers have it so far.
export const ownPagePace = (countNow: () => RateCount | undefined): (() => boolean) => {
    let first = true
    let cost = OWN_PAGE_COST
    let before: RateCount | undefined
    return () => {
        const count = countNow()
        // What the page before this one added
        if (before && count?.window === before.window) cost = Math.max(cost, count.used - before.used)
        before = count
        if (first || !count) {
            first = false
            return true
        }
        return room(count) >= (2 + cost) * (count.reset / 60 + 1)
    }
}
