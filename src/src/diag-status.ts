import { useEffect, useState } from 'react'

// One status line shared by the popup, the options page and History: answers
// "is it still checking?" without a diagnostic log. Times come from the background's
// get-diag-status handler (last_check in seconds, the alarm's next fire in ms).
export interface DiagStatus {
    backoffRemainingMs?: number
    lastCheck?: number
    nextCheck?: number
    // When a check last read the user's items, and since when the checks after
    // it have read none (ms, lookup-status.ts noteItemsCheck)
    itemsCheckedAt?: number
    itemsFailingSince?: number
    error?: string
}

// The line, and while checks read none of the person's items, a ⚠ before it
// (warning) with words that say so, for its hover and for screen readers
// (title). The toolbar's badge waits for five failed checks in a row; this
// shows from the first.
export interface StatusLine {
    text: string
    warning: boolean
    title?: string
}

// The time, and the day when it isn't today
export const clock = (ms: number, now: number) => {
    const at = new Date(ms)
    const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    return at.toDateString() === new Date(now).toDateString()
        ? time
        : `${at.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`
}

export const formatDiagStatus = (resp: DiagStatus, now = Date.now()): StatusLine => {
    const parts: string[] = []
    let title: string | undefined
    // A cycle that read none of the user's items still ends, so while checks
    // fail, the time that counts is the last one that read them
    if (resp.itemsFailingSince) {
        const since = clock(resp.itemsCheckedAt || resp.itemsFailingSince, now)
        parts.push(resp.itemsCheckedAt ? `last check ${since}` : `checks failing since ${since}`)
        title = `Checks since ${since} couldn't read your posts and comments. The extension keeps trying.`
    } else if (resp.lastCheck) {
        parts.push(`last check ${clock(resp.lastCheck * 1000, now)}`)
    }
    if (resp.backoffRemainingMs && resp.backoffRemainingMs > 0) {
        parts.push(`paused ~${Math.max(1, Math.ceil(resp.backoffRemainingMs / 60000))} min (Reddit rate limit)`)
    } else if (resp.nextCheck && resp.nextCheck > now) {
        parts.push(`next ~${clock(resp.nextCheck, now)}`)
    }
    return { text: parts.join(' · '), warning: !!title, ...(title && { title }) }
}

// The line for a page that stays open, asked again every 30 s: null until the
// background answers
export const useDiagStatus = () => {
    const [line, setLine] = useState<StatusLine | null>(null)
    useEffect(() => {
        const refresh = () => {
            try {
                ;(chrome.runtime.sendMessage as any)({ action: 'get-diag-status' }, (resp: DiagStatus) => {
                    if ((chrome.runtime as any).lastError || !resp || resp.error) return
                    setLine(formatDiagStatus(resp))
                })
            } catch {
                /* ignored */
            }
        }
        refresh()
        const timer = window.setInterval(refresh, 30000)
        return () => window.clearInterval(timer)
    }, [])
    return line
}
