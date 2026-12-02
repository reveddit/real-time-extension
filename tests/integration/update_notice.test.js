// The popup's notice that an update hasn't arrived (popup-notices.tsx): each
// store's build says how its browser checks for updates, and a copy loaded from
// a folder, which no store updates, where the new version is.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, afterEach } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { UpdateNotice } from '../../src/src/popup-notices'
import { releaseUrl } from '../../src/src/report'

const notice = (store, fromFolder = false) => {
    globalThis.__STORE__ = store
    return renderToStaticMarkup(createElement(UpdateNotice, { version: '1.2', fromFolder, onDismiss() {} }))
}

afterEach(() => {
    globalThis.__STORE__ = 'chrome'
})

describe('the update notice', () => {
    it('gives Firefox its add-ons page and update check', () => {
        const text = notice('firefox')
        expect(text).toContain('about:addons')
        expect(text).toContain('Check for Updates')
        expect(text).not.toContain('chrome://extensions')
    })

    it.each(['chrome', 'edge'])('gives the %s build the extensions page', store => {
        const text = notice(store)
        expect(text).toContain('chrome://extensions')
        expect(text).not.toContain('about:addons')
    })

    it('links to the full steps in every build', () => {
        expect(notice('firefox')).toContain('https://www.reveddit.com/update-help')
        expect(notice('chrome')).toContain('https://www.reveddit.com/update-help')
    })

    // The version's own release: GitHub's latest release can be an older version
    it.each(['chrome', 'edge'])("sends the %s build's copy loaded from a folder to that version's GitHub release", store => {
        const text = notice(store, true)
        expect(releaseUrl('1.2')).toBe('https://github.com/reveddit/real-time-extension/releases/tag/v1.2')
        expect(text).toContain(`href="${releaseUrl('1.2')}"`)
        expect(text).toContain('Download v1.2')
        expect(text).toContain('loaded from a folder')
        expect(text).toContain('chrome://extensions')
        expect(text).not.toContain('update-help')
        expect(text).not.toContain('Developer mode')
    })

    it("sends Firefox's temporary add-on to the signed file in that version's GitHub release", () => {
        const text = notice('firefox', true)
        expect(text).toContain(`href="${releaseUrl('1.2')}"`)
        expect(text).toContain('Install v1.2')
        expect(text).toContain('temporary add-on')
        expect(text).not.toContain('about:addons')
        expect(text).not.toContain('update-help')
    })
})
