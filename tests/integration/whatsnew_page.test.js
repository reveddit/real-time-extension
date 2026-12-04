// The what's-new page an update opens (background.ts) as a person sees it: the
// real whatsnew.tsx over a fake DOM. For 0.0.6.0 it's the personal archive's
// (the user, 12-03): what a person gets, its switch near the top, a picture of
// a kept copy in a thread, and the version history for the rest.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, vi, afterEach } from 'vitest'
import { DOMParser } from 'linkedom'
import { openPage } from '../mocks/extension-page.js'

// roots: each closed shadow root as it's made, so the kept copy's words can be read
const openWhatsNew = ({ local = {}, incognito = false } = {}) => {
    const roots = new Map()
    const page = openPage(
        () => {
            chrome.runtime.getManifest = () => ({ version: '0.0.6.0' })
            chrome.extension = { ...chrome.extension, inIncognitoContext: incognito }
            // What the kept copy's words are read with, as a browser has it
            vi.stubGlobal('DOMParser', DOMParser)
            const proto = window.HTMLElement.prototype
            const attach = proto.attachShadow
            proto.attachShadow = function (init) {
                const root = attach.call(this, init)
                roots.set(this, root)
                return root
            }
            return import('../../src/src/whatsnew.tsx')
        },
        {},
        local,
    )
    return page.then(opened => ({ ...opened, roots }))
}
const buttonNamed = (document, text) => [...document.querySelectorAll('button')].find(b => b.textContent === text)

afterEach(() => {
    delete chrome.runtime.getManifest
    if (chrome.extension) chrome.extension.inIncognitoContext = false
})

describe("the what's-new page", () => {
    it('leads with what the archive gives, and turns it on with one click', async () => {
        const page = await openWhatsNew()
        await vi.waitFor(() => expect(buttonNamed(page.document, 'Turn it on')).toBeTruthy())
        expect(page.document.querySelector('h1').textContent).toBe('See comments moderators removed after you read them')
        expect(page.document.body.textContent).toContain('New in version 0.0.6.0')
        expect(page.document.body.textContent).toContain('Copies are kept only in this browser.')
        buttonNamed(page.document, 'Turn it on').click()
        await vi.waitFor(() => expect(page.__getLocalStorage().personal_archive).toMatchObject({ on: true }))
        // The write's storage event, as the browser would report it
        page.storageChanged({ personal_archive: { newValue: page.__getLocalStorage().personal_archive } }, 'local')
        await vi.waitFor(() => expect(page.document.body.textContent).toContain("It's on."))
        expect(buttonNamed(page.document, 'Turn it on')).toBeUndefined()
    })

    it('says it’s on when it is, as when it was turned on from the popup', async () => {
        const page = await openWhatsNew({ local: { personal_archive: { on: true } } })
        await vi.waitFor(() => expect(page.document.body.textContent).toContain("It's on."))
        expect(buttonNamed(page.document, 'Turn it on')).toBeUndefined()
    })

    it('offers nothing in a private window, which keeps no copies', async () => {
        const page = await openWhatsNew({ incognito: true })
        await vi.waitFor(() => expect(page.document.body.textContent).toContain('Private windows keep no copies.'))
        expect(buttonNamed(page.document, 'Turn it on')).toBeUndefined()
    })

    it('pictures a kept copy in a thread, drawn as a thread draws it, in its tombstone’s place', async () => {
        const page = await openWhatsNew()
        await vi.waitFor(() => expect(page.document.querySelector('.rev-kept-copy')).toBeTruthy())
        const copy = page.roots.get(page.document.querySelector('.rev-kept-copy'))
        expect(copy.querySelector('.from').textContent).toBe('Reveddit Real-Time note')
        expect(copy.querySelector('.label').textContent).toBe('Removed by moderators')
        expect(copy.querySelector('.check').hidden).toBe(true)
        // Who wrote it in the comment's row, above the note, as in a thread
        // where it takes the place of Reddit's "[deleted]"
        const byline = page.document.querySelector('.rev-kept-byline')
        expect(byline.nextElementSibling).toBeNull()
        expect(byline.parentElement.nextElementSibling.firstElementChild).toBe(page.document.querySelector('.rev-kept-copy'))
        expect(page.roots.get(byline).querySelector('.author').textContent).toBe('u/marmot_tuesday · 41 points · 5 hours ago')
        // Off a thread's address its time links nowhere: the comment is made up
        expect(page.roots.get(byline).querySelector('.when').tagName).toBe('SPAN')
        expect(copy.querySelector('.author').hidden).toBe(true)
        expect(page.document.body.textContent).not.toContain('[deleted]')
        expect(page.document.body.textContent).not.toContain('Comment removed by moderator')
    })

    it('leaves earlier versions to the version history', async () => {
        const page = await openWhatsNew()
        await vi.waitFor(() => expect(page.document.querySelector('h1')).toBeTruthy())
        expect(page.document.body.textContent).not.toContain('Earlier highlights')
        const links = [...page.document.querySelectorAll('a')].map(a => a.getAttribute('href'))
        expect(links).toContain('chrome-extension://fakeidsrc/news-page.html#versions')
        expect(links).toContain('chrome-extension://fakeidsrc/options.html#personal-archive')
    })
})
