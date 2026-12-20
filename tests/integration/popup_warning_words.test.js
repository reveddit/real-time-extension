// The words of every warning the popup can show (popup-notices.tsx): plain,
// as all words for people are, with no em-dash and no technical term

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { ErrorNotice, WARNING_STATUSES } from '../../src/src/popup-notices'

// Its words alone, without the markup around them
const shown = (errorStatus, props) =>
    renderToStaticMarkup(
        createElement(ErrorNotice, {
            errorStatus,
            viewerName: '',
            currentUser: 'alice',
            wwwTabOpen: false,
            wwwTabFailures: 0,
            reconnectSuccess: null,
            reconnecting: false,
            onReconnect() {},
            ...props,
        }),
    )
        // The styles that come inline with it, then its tags
        .replace(/<style[^>]*>[\s\S]*?<\/style>/g, ' ')
        .replace(/<[^>]*>/g, ' ')
// A term people needn't know, or a status code like 403
const TECHNICAL = /\b(HTTP|JSON|API|HTML)\b|\b[1-5]\d\d\b/

// Without a www.reddit.com tab and with one, after the tab's checks, while
// Reddit is signed in to the second account, and after a failed reconnect
const WAYS = [
    {},
    { wwwTabOpen: true },
    { wwwTabOpen: true, wwwTabFailures: 3 },
    { viewerName: 'alice' },
    { reconnectSuccess: false },
]
// With the two the popup words apart from its list
const STATUSES = [...new Set([...WARNING_STATUSES, 'logged_in_view_unavailable', 'needs_user'])]

describe("the popup's warnings", () => {
    it('are all here', () => expect(WARNING_STATUSES.length).toBeGreaterThan(10))

    it.each(STATUSES)('%s holds no em-dash and no technical term', status => {
        for (const way of WAYS) {
            const words = shown(status, way)
            expect(words).toContain('⚠')
            expect(words, JSON.stringify(way)).not.toContain('—')
            expect(words, JSON.stringify(way)).not.toMatch(TECHNICAL)
        }
    })

    it('would catch the term the blocked-request warning had', () => {
        expect("⚠ Reddit blocked the extension's last request (HTTP 403). It keeps retrying.").toMatch(TECHNICAL)
    })
})
