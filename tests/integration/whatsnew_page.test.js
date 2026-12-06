// The what's-new page the popup's release card links to, as a person sees it:
// the real whatsnew.tsx over a fake DOM. For 0.0.6.1 it's the archive's posts,
// communities and watching: what a person gets, 0.0.6.0's switch near the top,
// what's new, its picture of a kept copy in a thread, and the version history
// for the rest.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, vi, afterEach } from 'vitest'
import { DOMParser } from 'linkedom'
import { openPage } from '../mocks/extension-page.js'

// roots: each closed shadow root as it's made, so the kept copy's words can be read
const openWhatsNew = ({ local = {}, incognito = false, version = '0.0.6.1' } = {}) => {
    const roots = new Map()
    const page = openPage(
        () => {
            chrome.runtime.getManifest = () => ({ version })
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
        expect(page.document.querySelector('h1').textContent).toBe('See removed posts and comments you read, by community')
        expect(page.document.body.textContent).toContain('New in version 0.0.6.1')
        expect(page.document.body.textContent).toContain('Copies are kept only in this browser.')
        buttonNamed(page.document, 'Turn it on').click()
        await vi.waitFor(() => expect(page.__getLocalStorage().personal_archive).toMatchObject({ on: true }))
        // The write's storage event, as the browser would report it
        page.storageChanged({ personal_archive: { newValue: page.__getLocalStorage().personal_archive } }, 'local')
        await vi.waitFor(() => expect(page.document.body.textContent).toContain("It's on."))
        expect(buttonNamed(page.document, 'Turn it on')).toBeUndefined()
    })

    // Later releases' cards link here too
    it('names the release it tells of, not a later one installed', async () => {
        const page = await openWhatsNew({ version: '0.0.6.2' })
        await vi.waitFor(() => expect(page.document.querySelector('h1')).toBeTruthy())
        expect(page.document.body.textContent).toContain('New in version 0.0.6.1')
        expect(page.document.body.textContent).not.toContain('0.0.6.2')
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
        expect(copy.querySelector('.from')).toBeNull()
        expect(copy.querySelector('.check').hidden).toBe(true)
        // The copy's line in the comment's row, above its words, as in a
        // thread where it takes the place of Reddit's "[deleted]": who wrote
        // it, its label, which names the extension on hover, and when it was stored
        const byline = page.document.querySelector('.rev-kept-byline')
        expect(byline.nextElementSibling).toBeNull()
        expect(byline.parentElement.nextElementSibling.firstElementChild).toBe(page.document.querySelector('.rev-kept-copy'))
        const line = page.roots.get(byline)
        expect(line.querySelector('.author').textContent).toBe('u/marmot_tuesday · 41 points · 5 hours ago')
        expect(line.querySelector('.label').textContent).toBe('Removed by moderators')
        expect(line.querySelector('.label').title).toBe('Reveddit Real-Time note')
        expect(line.querySelector('.detail').textContent).toBe('Your copy, stored 4 hours ago')
        // Off a thread's address its time links nowhere: the comment is made up
        expect(line.querySelector('.when').tagName).toBe('SPAN')
        expect(copy.querySelector('.head').hidden).toBe(true)
        expect(page.document.body.textContent).not.toContain('[deleted]')
        expect(page.document.body.textContent).not.toContain('Comment removed by moderator')
    })

    // What people who already have it on learn of here, with no separate note
    // (the user, 12-03)
    it('tells what’s new: posts, communities’ pages, the removals page, watching, Reddit’s own removals and profiles', async () => {
        const page = await openWhatsNew({ local: { personal_archive: { on: true } } })
        await vi.waitFor(() => expect(page.document.body.textContent).toContain("It's on."))
        const text = page.document.body.textContent
        expect(text).toContain('The posts and comments you read from now on are kept in this browser.')
        expect(text).toContain("Posts are kept too, on threads and on a community's pages of posts.")
        expect(text).toContain("So are the comments on old Reddit's page of a community's newest comments.")
        expect(text).toContain(
            'A new page, Removed posts and comments you read, lists by community the ones moderators or Reddit removed.',
        )
        const removals = [...page.document.querySelectorAll('a')].find(a => a.textContent === 'Removed posts and comments you read')
        expect(removals.getAttribute('href')).toBe('chrome-extension://fakeidsrc/removals.html')
        expect(text).toContain('You can watch people you choose: their newest posts and comments are read about 4 times a day')
        expect(text).toContain('right-click a link to them and choose "reveddit subscribe".')
        expect(text).toContain('Ones Reddit removed itself show too, marked "Removed by Reddit".')
        expect(text).toContain("In options, you can also keep what's listed on every profile page you open.")
        expect(text).not.toContain('already watches')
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
