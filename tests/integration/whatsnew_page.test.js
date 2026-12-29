// The What's new page that a release's card in the popup links to, as a person
// sees it: the real whatsnew.tsx over a fake DOM. It lists each release since the
// one they last looked at, tells of 0.0.6.3 in full, with the new options page, and
// offers private copies to people who haven't turned them on. What needs a real
// browser, such as which picture shows, is in tests/e2e/whatsnew.test.js.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import fs from 'fs'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { ALL_PRIVATE } from '../mocks/background.js'
import { lastEffects, openPage } from '../mocks/extension-page.js'

const HISTORY = [
    { version: '0.0.6.6', notes: ['words of the last'] },
    { version: '0.0.6.5', notes: ['words of the third', 'more of its words'] },
    { version: '0.0.6.4', notes: ['words of the second'] },
    { version: '0.0.6.3', notes: ['words of the one told of in full'] },
    { version: '0.0.6.2', notes: ['words of the one before'] },
    { version: '0.0.6.1', notes: ['words of the first'] },
].map(release => ({ date: '2026/12/24', ...release }))

// version: the release installed. since: the one they last looked at, as the
// popup's link says it.
const openWhatsNew = async ({ local = {}, incognito = false, allPrivate, version = '0.0.6.3', since } = {}) => {
    const page = await openPage(
        () => {
            chrome.runtime.getManifest = () => ({ version })
            chrome.runtime.openOptionsPage = vi.fn()
            chrome.extension = { ...chrome.extension, inIncognitoContext: incognito, ...(allPrivate && ALL_PRIVATE) }
            if (allPrivate) vi.stubGlobal('__BUILT_FOR__', 'firefox')
            vi.stubGlobal('location', { protocol: 'chrome-extension:', search: since ? `?since=${since}` : '' })
            vi.stubGlobal('__RELEASE_HISTORY__', HISTORY.slice(HISTORY.findIndex(r => r.version === version)))
            return import('../../src/src/whatsnew.tsx')
        },
        {},
        local,
    )
    // The foot, which waits to know whether copies are on
    await vi.waitFor(() => expect(page.document.body.textContent).toContain('version history'))
    return page
}
const buttonNamed = (document, text) => [...document.querySelectorAll('button')].find(b => b.textContent === text)
const linksOf = document => [...document.querySelectorAll('a')].map(a => [a.textContent, a.getAttribute('href')])

afterEach(async () => {
    await lastEffects()
    delete chrome.runtime.getManifest
    delete chrome.runtime.openOptionsPage
    if (chrome.extension) chrome.extension.inIncognitoContext = false
})

describe("the What's new page", () => {
    it('leads with the new options page: what’s better about it, and a button that opens it', async () => {
        const { document } = await openWhatsNew()
        expect(document.querySelector('h1').textContent).toBe('Options now has a page of its own')
        expect(document.body.textContent).toContain('New in version 0.0.6.3')
        expect(document.body.textContent).toContain(
            'It opens in a tab, with your settings in groups and a sidebar to jump between them. Each change saves at once.',
        )
        const first = document.querySelector('button')
        expect(first.textContent).toBe('Open Options')
        first.click()
        expect(chrome.runtime.openOptionsPage).toHaveBeenCalledTimes(1)
    })

    it('tells what else is new', async () => {
        const { document } = await openWhatsNew()
        const items = [...document.querySelectorAll('h3')].map(h => [h.textContent, h.nextElementSibling.textContent])
        expect(items).toEqual([
            ['Notifications in plain words', 'Each one now says what happened and where.'],
            [
                'See when checks have a problem',
                'The icon shows a yellow warning mark beside your count, and the popup starts with the reason.',
            ],
            [
                'Notifications for older posts too',
                "You're now told when a post or comment more than two days old is removed, locked or approved. " +
                    'Before, only the count on the icon changed.',
            ],
            [
                'Follow and watch',
                'Follow a post or comment, or watch a person, to be told of removals. Open the popup on the page, ' +
                    'or right-click a link, where it used to say "subscribe".',
            ],
        ])
    })

    // The user's rules for its words
    it('says it in plain words, in under a minute', async () => {
        const { document } = await openWhatsNew()
        const wordsIn = node =>
            node.nodeType === 3 ? node.textContent.split(/\s+/).filter(Boolean) : [...node.childNodes].flatMap(wordsIn)
        const heard = [...document.querySelectorAll('[alt], [aria-label]')].map(
            el => el.getAttribute('aria-label') || el.getAttribute('alt'),
        )
        // The words of its pictures and those not showing yet aside
        for (const el of document.querySelectorAll('[role="img"], [aria-hidden="true"], [role="status"]')) el.remove()
        const read = wordsIn(document.body)
        expect(read.length).toBeGreaterThan(100)
        // What most people read in a minute
        expect(read.length).toBeLessThan(240)
        const words = [...read, ...heard].join(' ')
        expect(words).not.toMatch(/[—!]/)
        expect(words).not.toMatch(/chrome|firefox|\bedge\b|\bjson\b|\bapi\b|html|censor/i)
        // People see the backup only if Reddit stops answering, so it's left out
        expect(words).not.toMatch(/back ?up/i)
    })

    it('leaves earlier versions to the version history, and questions to GitHub', async () => {
        const { document } = await openWhatsNew()
        expect(linksOf(document).slice(-2)).toEqual([
            ['version history', 'chrome-extension://fakeidsrc/news-page.html#versions'],
            ['GitHub issues', 'https://github.com/reveddit/real-time-extension/issues'],
        ])
    })
})

// So nobody misses a release that a later one follows within days (the user, 12-24)
describe("the What's new page's list of releases", () => {
    // Its title, then each release it tells of, in order
    const told = document => [
        ...[...document.querySelectorAll('h1')].map(h => h.textContent),
        ...[...document.querySelectorAll('p, h3')].flatMap(el => {
            const [, inFull] = /^New in version (.+)$/.exec(el.textContent) || []
            const [, noted] = /^Version (.+)$/.exec(el.textContent) || []
            return inFull ? [`${inFull} in full`] : noted || []
        }),
    ]
    const SINCE = "What's new since you last looked"
    const AFTER = ['0.0.6.6', '0.0.6.5', '0.0.6.4']

    it.each([
        ['0.0.6.5', [SINCE, '0.0.6.6']],
        ['0.0.6.3', [SINCE, ...AFTER]],
        ['0.0.6.2', [SINCE, ...AFTER, '0.0.6.3 in full']],
        ['0.0.6.1', [SINCE, ...AFTER, '0.0.6.3 in full', '0.0.6.2']],
        ['0.0.5.39', [SINCE, ...AFTER, '0.0.6.3 in full', '0.0.6.2', '0.0.6.1']],
    ])('has every one since they last looked, at %s', async (since, expected) => {
        const { document } = await openWhatsNew({ version: '0.0.6.6', since })
        expect(told(document)).toEqual(expected)
    })

    // Nothing is new since the installed release, or a later one
    it.each([undefined, 'junk', '0.0.6.6', '0.0.7.0'])(
        "starts with the one told of in full when it isn't told of an earlier look: %s",
        async since => {
            const { document } = await openWhatsNew({ version: '0.0.6.6', since })
            expect(told(document)).toEqual(["What's new", ...AFTER, '0.0.6.3 in full'])
        },
    )

    it("has the one told of in full lead when it's the installed one", async () => {
        const { document } = await openWhatsNew({ since: '0.0.6.1' })
        expect(told(document)).toEqual(['Options now has a page of its own', '0.0.6.3 in full', '0.0.6.2'])
    })

    it('gives each all its notes', async () => {
        const { document } = await openWhatsNew({ version: '0.0.6.6', since: '0.0.6.3' })
        const notes = [...document.querySelectorAll('h3')].map(h =>
            [...h.parentElement.querySelectorAll('p')].map(p => p.textContent),
        )
        expect(notes).toEqual(HISTORY.slice(0, 3).map(release => release.notes))
    })

    it('counts as a look at the installed one, whose card in the popup is then done', async () => {
        const page = await openWhatsNew({
            version: '0.0.6.6',
            since: '0.0.6.2',
            local: { dismissed_release_version: '0.0.6.2' },
        })
        await vi.waitFor(() => expect(page.__getLocalStorage().dismissed_release_version).toBe('0.0.6.6'))
    })
})

describe("the What's new page's pictures", () => {
    // Every picture file it names, a narrow window's too, with the size it's shown at
    const picturesOf = document =>
        [...document.querySelectorAll('picture')].flatMap(picture =>
            [...picture.querySelectorAll('source, img')].map(el => ({
                look: picture.className,
                file: el.getAttribute('src') || el.getAttribute('srcset') || el.getAttribute('srcSet'),
                size: [Number(el.getAttribute('width')), Number(el.getAttribute('height'))],
            })),
        )
    // A WebP's size in pixels, which Chromium's starts with
    const sizeOf = bytes => {
        expect(bytes.toString('latin1', 8, 16)).toBe('WEBPVP8X')
        return [1 + bytes.readUIntLE(24, 3), 1 + bytes.readUIntLE(27, 3)]
    }

    it('are each in src/whatsnew, light and dark, sharp and light to load, with none left over', async () => {
        const { document } = await openWhatsNew()
        const pictures = picturesOf(document)
        for (const { look, file, size } of pictures) {
            expect(file).toMatch(new RegExp(`^/whatsnew/[a-z-]+-${look}\\.webp$`))
            const bytes = fs.readFileSync(`src${file}`)
            expect([file, ...sizeOf(bytes)]).toEqual([file, ...size.map(side => 2 * side)])
            expect(bytes.length).toBeLessThanOrEqual(100 * 1024)
        }
        const names = look => pictures.filter(p => p.look === look).map(p => p.file.replace(`-${look}.webp`, ''))
        expect(names('dark')).toEqual(['/whatsnew/options-narrow', '/whatsnew/options', '/whatsnew/popup-warning'])
        expect(names('light')).toEqual(names('dark'))
        expect(
            fs
                .readdirSync('src/whatsnew')
                .map(name => `/whatsnew/${name}`)
                .sort(),
        ).toEqual(pictures.map(p => p.file).sort())
    })

    // By their styles in the source, as nothing here lays a page out: while their
    // height was fixed, Firefox's text-only zoom cut the notifications' top and bottom
    it('grow with their words', () => {
        const [, styles] = /& > \.picture \{([\s\S]*?)\n {2}\}/.exec(fs.readFileSync('src/src/whatsnew.tsx', 'utf8'))
        expect(styles.match(/[\w-]*height: \w+/g)).toEqual(['min-height: 272px', 'min-height: 0'])
    })

    it('say what they show, to someone who can’t see them', async () => {
        const { document } = await openWhatsNew()
        const alts = [...document.querySelectorAll('picture img')].map(img => img.getAttribute('alt'))
        expect(alts).toHaveLength(4)
        for (const alt of alts) expect(alt).toMatch(/^The (options page|popup), .{40,}\.$/)
        expect(document.querySelector('[aria-label^="Three notifications"]').getAttribute('aria-label')).toBe(
            'Three notifications: Your comment in r/QuietTeapots was removed. A post you follow in r/CloudKnitting ' +
                'was locked. Your post in r/QuietTeapots was reapproved.',
        )
    })

    // What's drawn on the page, not photographed, is held to what the extension shows
    it('draw the options page in a tab of its own title', async () => {
        const { document } = await openWhatsNew()
        const [, title] = /<title>(.+)<\/title>/.exec(fs.readFileSync('src/src/options.html', 'utf8'))
        expect(document.querySelector('[aria-hidden="true"]').textContent).toBe(title)
    })

    it('draw its notifications in the words a check gives them', async () => {
        const page = await openWhatsNew()
        const drawn = [...page.document.querySelectorAll('[aria-label^="Three notifications"] strong')].map(title => ({
            title: title.textContent,
            message: title.parentElement.textContent.replace(title.textContent, ''),
        }))
        expect(drawn).toHaveLength(3)

        const { _checkForChanges_thing_byId: check } = await import('../../src/src/monitoring.ts')
        const { getObjectNamesForThing } = await import('../../src/src/storage.ts')
        const created_utc = Math.floor(Date.now() / 1000) - 600
        const post = { author: 'plum_lantern', title: 'title', selftext: 'text', created_utc, locked: false }
        const own = { ...post, name: 't3_own', subreddit: 'QuietTeapots' }
        const comment = { ...own, name: 't1_own', body: 'text', link_id: 't3_post' }
        const followed = { ...post, name: 't3_followed', subreddit: 'CloudKnitting', locked: true }
        // One check of an item as others see it now, and as its author does
        const announced = async (thing, shown, authored, known = {}, record = {}) => {
            const isUser = thing !== 'other'
            const names = getObjectNamesForThing(thing, isUser)
            const lists = Object.values(names).map(key => [key, key.startsWith('changes') ? [] : {}])
            page.__resetStorage(
                {
                    options: {
                        seen_count: 2,
                        interval: 1,
                        removal_status: { track: true, notify: true },
                        lock_status: { track: true, notify: true },
                    },
                    user_subscriptions: { plum_lantern: true },
                    other_subscriptions: {},
                    ...Object.fromEntries(lists),
                    [names.removed]: known,
                },
                { items_u_plum_lantern: record },
            )
            const subscribedFrom = 2
            await check(
                [shown.name],
                thing,
                isUser,
                structuredClone(page.__getSyncStorage()),
                subscribedFrom,
                authored ? { [authored.name]: authored } : {},
                [{ data: { ...shown } }],
            )
            await new Promise(resolve => setImmediate(resolve))
            return page.__getLocalStorage().notification_log.map(({ title, message }) => ({ title, message }))
        }
        expect(drawn).toEqual([
            ...(await announced('plum_lantern', { ...comment, author: '[deleted]', body: '[removed]' }, comment)),
            ...(await announced('other', followed)),
            // Removed before, and shown to others at the last check too
            ...(await announced(
                'plum_lantern',
                own,
                own,
                { t3_own: { c: created_utc, u: false } },
                { t3_own: { t: 'text', o: 1, c: created_utc, n: 1, r: 0 } },
            )),
        ])
    })

    it('draw the icon’s mark as it is with three changes unseen and a warning', async () => {
        const page = await openWhatsNew()
        const mark = page.document.querySelector('[aria-label^="The extension\'s icon"] span')
        const { updateBadgeUnseenCount, getObjectNamesForThing } = await import('../../src/src/storage.ts')
        const text = vi.spyOn(chrome.action, 'setBadgeText')
        const color = vi.spyOn(chrome.action, 'setBadgeBackgroundColor')
        const unseen = Object.fromEntries(['t1_a', 't1_b', 't1_c'].map(id => [id, { u: true }]))
        page.__resetStorage(
            {
                options: {},
                user_subscriptions: { plum_lantern: true },
                other_subscriptions: {},
                [getObjectNamesForThing('plum_lantern', true).removed]: unseen,
            },
            { error_status: 'needs_user', last_logged_in_user: 'plum_lantern' },
        )
        vi.stubGlobal('location', { protocol: 'chrome-extension:' })
        updateBadgeUnseenCount()
        await vi.waitFor(() => expect(text).toHaveBeenCalled())
        expect(text.mock.calls.at(-1)[0]).toEqual({ text: mark.textContent })
        expect(color.mock.calls.at(-1)[0]).toEqual({ color: mark.style.background })
    })
})

describe("the What's new page's offer of private copies", () => {
    const OFFER = 'Keep a private copy of posts and comments you read?'
    const ON = "✓ It's on. The posts and comments you read from now on are kept in this browser."
    const offered = document => [...document.querySelectorAll('h2')].some(h => h.textContent === OFFER)
    // Both stay laid out, so nothing moves as one gives way to the other, and
    // only one is seen
    const seen = document => {
        const button = buttonNamed(document, 'Turn it on')
        const on = document.querySelector('[role="status"]').firstElementChild
        expect(on.textContent).toBe(ON)
        return { button: button.parentElement.style.visibility, on: on.style.visibility }
    }
    // A write's storage event, as the browser would report it
    const reported = page =>
        page.storageChanged({ personal_archive: { newValue: page.__getLocalStorage().personal_archive } }, 'local')

    it('is there while they’re off, and turns them on with one click, saying so in its place', async () => {
        const page = await openWhatsNew()
        const { document } = page
        expect(offered(document)).toBe(true)
        expect(document.body.textContent).toContain(
            'Copies are kept only in this browser, and you can clear them in options.',
        )
        expect(linksOf(document)[0]).toEqual([
            'How copies work',
            'chrome-extension://fakeidsrc/options.html#personal-archive',
        ])
        expect(seen(document)).toEqual({ button: 'visible', on: 'hidden' })
        buttonNamed(document, 'Turn it on').click()
        await vi.waitFor(() => expect(page.__getLocalStorage().personal_archive).toMatchObject({ on: true }))
        reported(page)
        await vi.waitFor(() => expect(seen(document)).toEqual({ button: 'hidden', on: 'visible' }))
        expect(offered(document)).toBe(true)
    })

    it('isn’t there for people who have them on', async () => {
        const { document } = await openWhatsNew({ local: { personal_archive: { on: true } } })
        expect(offered(document)).toBe(false)
        expect(document.body.textContent).not.toContain("It's on.")
        expect(buttonNamed(document, 'Turn it on')).toBeUndefined()
    })

    it('says so when they’re turned on elsewhere meanwhile, and offers it again if they’re turned off', async () => {
        const page = await openWhatsNew()
        page.__getLocalStorage().personal_archive = { on: true }
        reported(page)
        await vi.waitFor(() => expect(seen(page.document)).toEqual({ button: 'hidden', on: 'visible' }))
        page.__getLocalStorage().personal_archive = { on: false }
        reported(page)
        await vi.waitFor(() => expect(seen(page.document)).toEqual({ button: 'visible', on: 'hidden' }))
    })

    it('has no button in a private window, which keeps no copies', async () => {
        const { document } = await openWhatsNew({ incognito: true })
        expect(offered(document)).toBe(true)
        expect(document.body.textContent).toContain('Private windows keep no copies. Turn it on from a normal window.')
        expect(buttonNamed(document, 'Turn it on')).toBeUndefined()
    })

    // Set to never remember history, Firefox has no normal window to turn them on from
    it('isn’t there where every window is private', async () => {
        const { document } = await openWhatsNew({ allPrivate: true })
        expect(offered(document)).toBe(false)
        expect(document.body.textContent).not.toContain('normal window')
    })
})
