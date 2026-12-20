// The options page as a person sees it: the real options.tsx over a fake DOM.
// Since 0.0.6.3 it's a page of its own with a sidebar, and each change saves
// the moment it's made (OPTIONS-AUDIT-2026-12.md, decided 12-19).

import { describe, it, expect, vi, afterEach } from 'vitest'
import { openPage } from '../mocks/extension-page.js'

// A test that ends just after a render leaves React a task that reads window
afterEach(async () => {
    await new Promise(resolve => setTimeout(resolve, 20))
})

const ON = { track: true, notify: true }
const BADGE = { track: true, notify: false }
const OFF = { track: false, notify: false }

const open = async ({ options = { interval: 1 }, sync = {}, local = {}, load } = {}) => {
    const page = await openPage(
        async () => {
            if (load) await load()
            return import('../../src/src/options.tsx')
        },
        options ? { options, ...sync } : sync,
        local,
    )
    const { document, window } = page
    const text = () => document.body.textContent.replace(/\s+/g, ' ')
    if (options) await vi.waitFor(() => expect(text()).toContain('Reveddit Real-Time options'))
    const labelOf = name => Array.from(document.querySelectorAll('label')).find(label => label.textContent === name)
    return {
        ...page,
        text,
        labelOf,
        // A control by the words of the label tied to it
        control: name => {
            const label = labelOf(name)
            return label && document.getElementById(label.getAttribute('for'))
        },
        // The row a control's words are in
        rowOf: name => labelOf(name)?.parentElement.parentElement,
        button: name => Array.from(document.querySelectorAll('button')).find(b => b.textContent === name),
        link: name => Array.from(document.querySelectorAll('a')).find(a => a.textContent === name),
        // react tracks an input's value, so a change has to go round it
        type: (input, value) => {
            Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value)
            input.dispatchEvent(new window.Event('input', { bubbles: true }))
        },
        leave: input => input.dispatchEvent(new window.Event('focusout', { bubbles: true })),
        pressEnter: input => {
            const event = new window.Event('keydown', { bubbles: true })
            event.key = 'Enter'
            input.dispatchEvent(event)
        },
        choose: (select, value) => {
            select.querySelector(`option[value="${value}"]`).selected = true
            select.dispatchEvent(new window.Event('change', { bubbles: true }))
        },
        flip: input => {
            input.checked = !input.checked
            input.click()
        },
    }
}

describe('opening', () => {
    // On a fresh install the page can open before the defaults are written,
    // where every setting would show as off
    it('waits until the options exist', async () => {
        const { document, storageChanged } = await open({ options: null })
        await new Promise(resolve => setTimeout(resolve, 20))
        expect(document.body.textContent).toContain('Loading')
        await chrome.storage.sync.set({ options: { interval: 4, removal_status: ON } })
        storageChanged({ options: { newValue: { interval: 4 } } }, 'sync')
        await vi.waitFor(() => expect(document.body.textContent).toContain('Minutes between checks'))
        expect(document.getElementById('interval').value).toBe('4')
    })

    it('has a group for each link in the sidebar, the old links into it included', async () => {
        const { document } = await open()
        const links = Array.from(document.querySelectorAll('nav a')).map(a => a.getAttribute('href'))
        expect(links).toEqual([
            '#notifications',
            '#whats-checked',
            '#personal-archive',
            '#second-account',
            '#checking',
            '#on-reddit',
            '#appearance',
            '#troubleshooting',
        ])
        for (const href of links) expect(document.getElementById(href.slice(1))).toBeTruthy()
    })

    // A click on the words works, and a screen reader says what each control is
    it('ties every control to its words', async () => {
        const { document } = await open({ local: { personal_archive: { on: true } } })
        const controls = Array.from(document.querySelectorAll('main input, main select'))
        expect(controls.length).toBeGreaterThan(10)
        for (const control of controls) {
            expect(control.id).toBeTruthy()
            expect(document.querySelector(`label[for="${control.id}"]`)).toBeTruthy()
        }
    })

    it('has no save button, nor the old words', async () => {
        const { text, button } = await open({
            options: { interval: 1, custom_clientid: 'mine', monitor_quarantined: true },
        })
        expect(button('save')).toBeUndefined()
        for (const words of [
            'reset to defaults',
            'same-status count before alert',
            'hide subscribe button',
            'flag your removed/locked content on your own profile',
            'badge + notifications',
            'Tracking & notification',
            'Polling',
            'client id',
            'quarantined',
            'Advanced',
        ]) {
            expect(text()).not.toContain(words)
        }
    })
})

describe('saving', () => {
    it('writes a choice the moment it is made, and only that field', async () => {
        const stored = {
            seen_count: 3,
            interval: 5,
            removal_status: ON,
            lock_status: OFF,
            collapse_status: ON,
            hide_subscribe: true,
            highlight_own_profile_status: false,
        }
        const { control, choose, rowOf, __getSyncStorage } = await open({ options: stored })
        choose(control('Removed'), 'badge')
        await vi.waitFor(() => expect(__getSyncStorage().options).toEqual({ ...stored, removal_status: BADGE }))
        await vi.waitFor(() => expect(rowOf('Removed').textContent).toContain('Saved'))
    })

    // Collapsed comments go by the choice for removed content until they have
    // one of their own (getCollapseStatus)
    it('keeps what collapsed comments showed when removed changes and theirs is not stored', async () => {
        const { control, choose, __getSyncStorage } = await open({
            options: { removal_status: BADGE, lock_status: ON },
        })
        expect(control('Collapsed for others').value).toBe('badge')
        choose(control('Removed'), 'notify')
        await vi.waitFor(() =>
            expect(__getSyncStorage().options).toMatchObject({ removal_status: ON, collapse_status: BADGE }),
        )
    })

    it('updates the icon after a change to what is counted', async () => {
        const sent = []
        const { control, choose } = await open({
            load: () => {
                chrome.runtime.sendMessage = (message, answer) => {
                    sent.push(message?.action)
                    if (answer) answer()
                    return Promise.resolve()
                }
            },
        })
        choose(control('Locked'), 'off')
        await vi.waitFor(() => expect(sent).toContain('update-badge'))
    })

    // Off the page since 12-19, and still read as stored
    it('keeps the same-status count it no longer shows', async () => {
        const { control, flip, __getSyncStorage } = await open({ options: { interval: 1, seen_count: 7 } })
        flip(control('Mark your removed and locked posts and comments'))
        await vi.waitFor(() => expect(__getSyncStorage().options.highlight_own_profile_status).toBe(false))
        expect(__getSyncStorage().options.seen_count).toBe(7)
    })

    it('drops the retired client id and quarantined-content options at the next change', async () => {
        const { control, choose, __getSyncStorage } = await open({
            options: { interval: 1, custom_clientid: 'mine', monitor_quarantined: true },
        })
        choose(control('Removed'), 'off')
        await vi.waitFor(() => expect(__getSyncStorage().options.removal_status).toEqual(OFF))
        expect(__getSyncStorage().options).not.toHaveProperty('custom_clientid')
        expect(__getSyncStorage().options).not.toHaveProperty('monitor_quarantined')
    })

    it('follows a change made elsewhere', async () => {
        const { control, storageChanged } = await open({ options: { interval: 1, removal_status: ON } })
        await chrome.storage.sync.set({ options: { interval: 6, removal_status: OFF } })
        storageChanged({ options: { newValue: { interval: 6, removal_status: OFF } } }, 'sync')
        await vi.waitFor(() => expect(control('Minutes between checks').value).toBe('6'))
        expect(control('Removed').value).toBe('off')
    })
})

describe('minutes between checks', () => {
    it('saves a whole number on Enter, and checks that often', async () => {
        const create = vi.fn()
        const { control, type, pressEnter, __getSyncStorage } = await open({
            load: () => {
                chrome.alarms.create = create
            },
        })
        type(control('Minutes between checks'), '5')
        pressEnter(control('Minutes between checks'))
        await vi.waitFor(() => expect(__getSyncStorage().options.interval).toBe(5))
        await vi.waitFor(() =>
            expect(create).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ periodInMinutes: 5 })),
        )
    })

    it.each(['0', '-2', '1.5', 'often', ''])(
        'refuses %o when the box is left, keeping what was stored',
        async value => {
            const { control, type, leave, text, __getSyncStorage } = await open({ options: { interval: 3 } })
            type(control('Minutes between checks'), value)
            leave(control('Minutes between checks'))
            await vi.waitFor(() => expect(text()).toContain('Not saved: enter a whole number of minutes, 1 or more.'))
            expect(control('Minutes between checks').value).toBe('3')
            expect(__getSyncStorage().options.interval).toBe(3)
        },
    )
})

describe('notifications', () => {
    it('names the three choices in words', async () => {
        const { control } = await open()
        const labels = Array.from(control('Removed').querySelectorAll('option')).map(o => o.textContent)
        expect(labels).toEqual(['Notify and count on the icon', 'Count on the icon only', 'Off'])
    })

    // A button that applies at once, with an undo (12-19)
    it('turns off every notification at once, leaves off what was off, and undoes it', async () => {
        const options = { interval: 1, removal_status: ON, lock_status: BADGE, collapse_status: OFF }
        const { button, text, __getSyncStorage, __getLocalStorage, storageChanged } = await open({
            options,
            local: { personal_archive: { on: true } },
        })
        button('Turn off all notifications').click()
        await vi.waitFor(() =>
            expect(__getSyncStorage().options).toMatchObject({
                removal_status: BADGE,
                lock_status: BADGE,
                collapse_status: OFF,
            }),
        )
        await vi.waitFor(() =>
            expect(__getLocalStorage().personal_archive).toMatchObject({ on: true, watchNotify: false }),
        )
        expect(text()).toContain('Notifications are off. Counts on the icon stay.')
        storageChanged({ personal_archive: { newValue: __getLocalStorage().personal_archive } }, 'local')
        button('Undo').click()
        await vi.waitFor(() =>
            expect(__getSyncStorage().options).toMatchObject({ removal_status: ON, lock_status: BADGE }),
        )
        await vi.waitFor(() => expect(__getLocalStorage().personal_archive).toMatchObject({ watchNotify: true }))
        await vi.waitFor(() => expect(text()).not.toContain('Notifications are off.'))
    })

    it('offers no turning off when nothing notifies', async () => {
        const { button } = await open({
            options: { interval: 1, removal_status: BADGE, lock_status: OFF, collapse_status: BADGE },
        })
        expect(button('Turn off all notifications').disabled).toBe(true)
    })

    // Watching needs copies: dimmed while they're off, with the button that
    // turns them on
    it("dims watching's notifications while copies are off, and turns copies on from there", async () => {
        const { control, rowOf, button, __getLocalStorage } = await open()
        const LABEL = 'Notify me of their removed posts and comments'
        expect(control(LABEL).disabled).toBe(true)
        expect(control(LABEL).checked).toBe(true)
        expect(rowOf(LABEL).textContent).toContain('Watching people needs copies of what you read.')
        Array.from(rowOf(LABEL).querySelectorAll('button'))
            .find(b => b.textContent === 'Turn it on')
            .click()
        await vi.waitFor(() => expect(__getLocalStorage().personal_archive).toMatchObject({ on: true }))
        await vi.waitFor(() => expect(control(LABEL).disabled).toBe(false))
        expect(button('Turn it on')).toBeUndefined()
    })

    it("writes watching's notifications in this browser, and follows a change made elsewhere", async () => {
        const LABEL = 'Notify me of their removed posts and comments'
        const { control, flip, storageChanged, __getLocalStorage } = await open({
            local: { personal_archive: { on: true } },
        })
        flip(control(LABEL))
        await vi.waitFor(() => expect(__getLocalStorage().personal_archive).toMatchObject({ watchNotify: false }))
        storageChanged({ personal_archive: { newValue: { on: true, watchNotify: true } } }, 'local')
        await vi.waitFor(() => expect(control(LABEL).checked).toBe(true))
    })
})

// A remote switch can pause what a setting governs (remote-pauses.ts); the
// setting then says so, in the owner's words (12-19)
describe('a paused setting', () => {
    const PAUSED = 'Paused for now while Reveddit looks into a change on Reddit. It comes back by itself.'

    it('says so under collapsed comments while their check is paused, and stops once it ends', async () => {
        const { rowOf, storageChanged, __getLocalStorage } = await open({
            local: { dev_disable_collapse_check: true },
        })
        await vi.waitFor(() => expect(rowOf('Collapsed for others').textContent).toContain(PAUSED))
        __getLocalStorage().dev_disable_collapse_check = false
        storageChanged({ dev_disable_collapse_check: { newValue: false } }, 'local')
        await vi.waitFor(() => expect(rowOf('Collapsed for others').textContent).not.toContain(PAUSED))
    })

    it('reads the pause from the news feed the extension last fetched', async () => {
        const { rowOf } = await open({
            local: {
                personal_archive: { on: true, profiles: true },
                news_cache: { feed: { options: { mechanisms: { archiveProfiles: 'off' } } } },
            },
        })
        await vi.waitFor(() =>
            expect(rowOf('Also keep the ones on every profile page you open').textContent).toContain(PAUSED),
        )
        expect(rowOf('Collapsed for others').textContent).not.toContain(PAUSED)
    })

    it('says nothing under a setting that is off', async () => {
        const { text } = await open({
            options: { interval: 1, removal_status: ON, lock_status: ON, collapse_status: OFF },
            local: { dev_disable_collapse_check: true },
        })
        await new Promise(resolve => setTimeout(resolve, 30))
        expect(text()).not.toContain(PAUSED)
    })
})

describe("what's checked", () => {
    it('lists your accounts and counts what you follow and the people you watch', async () => {
        const { text, document } = await open({
            sync: {
                user_subscriptions: { alice_example: true, bob_example: true },
                other_subscriptions: { t1_abc: { t: 1 }, t3_def: { t: 2 }, t1_ghi: { t: 3 } },
            },
            local: {
                personal_archive: { on: true },
                archive_watched: [
                    { name: 'someone_a', since: Date.now() - 1000 },
                    { name: 'someone_b', since: Date.now() - 2000 },
                ],
            },
        })
        await vi.waitFor(() => expect(text()).toContain('u/alice_example, u/bob_example'))
        expect(text()).toMatch(/Posts and comments you follow.*Up to 100\. ?3 ?Manage ↗/)
        expect(text()).toMatch(/People you watch ?Watch someone.*Up to 10\. ?2 ?Manage ↗/)
        // Each to its list: the followed ones' page, and the removals page at the people watched
        expect(
            Array.from(document.querySelectorAll('a'))
                .filter(a => a.textContent === 'Manage ↗')
                .map(a => a.getAttribute('href')),
        ).toEqual(['/src/other.html', '/src/removals.html#watched'])
    })

    it('says when no account is checked yet', async () => {
        const { text } = await open()
        expect(text()).toMatch(/Your accounts.*None yet/)
    })
})

describe("on Reddit's pages", () => {
    it('shows the bell by the stored hide_subscribe read the other way round', async () => {
        const LABEL = 'Show a bell under posts and comments, for following them'
        const { control, flip, __getSyncStorage } = await open({ options: { interval: 1, hide_subscribe: true } })
        expect(control(LABEL).checked).toBe(false)
        flip(control(LABEL))
        await vi.waitFor(() => expect(__getSyncStorage().options.hide_subscribe).toBe(false))
    })

    it('marks removed and locked posts and comments unless that is turned off', async () => {
        const LABEL = 'Mark your removed and locked posts and comments'
        expect((await open()).control(LABEL).checked).toBe(true)
        const off = await open({ options: { interval: 1, highlight_own_profile_status: false } })
        expect(off.control(LABEL).checked).toBe(false)
    })
})

describe('appearance', () => {
    it('saves the theme in this browser, named in words', async () => {
        const { control, choose, __getLocalStorage } = await open({ local: { ui_theme: 'dark' } })
        expect(Array.from(control('Theme').querySelectorAll('option')).map(o => o.textContent)).toEqual([
            'Match your system',
            'Dark',
            'Light',
        ])
        await vi.waitFor(() => expect(control('Theme').value).toBe('dark'))
        choose(control('Theme'), 'auto')
        await vi.waitFor(() => expect(__getLocalStorage().ui_theme).toBe('auto'))
    })
})

describe('troubleshooting', () => {
    const answering = sent => () => {
        chrome.runtime.sendMessage = (message, answer) => {
            sent.push(message)
            const reply = message?.action === 'get-diag-log' ? { text: 'line 1\nline 2' } : undefined
            if (answer) answer(reply)
            return Promise.resolve(reply)
        }
    }

    it('copies the log with the choices for this copy', async () => {
        const sent = []
        const { control, flip, button, text, window } = await open({ load: answering(sent) })
        const writeText = vi.fn(() => Promise.resolve())
        globalThis.navigator.clipboard = { writeText }
        flip(control('Hide post and comment ids'))
        button('Copy the log').click()
        await vi.waitFor(() => expect(text()).toContain('Copied 2 lines.'))
        expect(sent.find(m => m.action === 'get-diag-log')).toMatchObject({ includeUsername: false, hideIds: true })
        expect(writeText).toHaveBeenCalledWith('line 1\nline 2')
        expect(window.close).not.toHaveBeenCalled()
    })

    // The options page is a tab of its own, which the report doesn't close
    it('opens a report and stays open', async () => {
        const sent = []
        const create = vi.fn()
        const { button, window } = await open({
            load: () => {
                answering(sent)()
                chrome.tabs.create = create
            },
        })
        globalThis.navigator.clipboard = { writeText: () => Promise.resolve() }
        button('Report a problem ↗').click()
        await vi.waitFor(() => expect(create).toHaveBeenCalled())
        expect(create.mock.calls[0][0].url).toContain('github.com')
        expect(window.close).not.toHaveBeenCalled()
    })
})

// The personal archive's settings are kept in this browser, apart from the
// synced options, and the group follows a change made elsewhere, such as an
// invite. Its controls also need a real browser (tests/e2e/archive.test.js).
describe('copies of what you read', () => {
    it('follows a change made elsewhere', async () => {
        const { control, storageChanged } = await open()
        expect(control('Keep a private copy of posts and comments you read').checked).toBe(false)
        storageChanged({ personal_archive: { newValue: { on: true, days: 90 } } }, 'local')
        await vi.waitFor(() => expect(control('Keep each copy for').value).toBe('90'))
        expect(control('Keep a private copy of posts and comments you read').checked).toBe(true)
    })

    // 0.0.6.2: known removals have no time limit, in a share of their own
    it('says by the days that removed ones have no time limit, and how their space works', async () => {
        const { rowOf, text } = await open({ local: { personal_archive: { on: true } } })
        expect(rowOf('Keep each copy for').textContent).toContain(
            'Ones moderators or Reddit removed have no time limit.',
        )
        expect(text()).toContain(
            'Ones moderators or Reddit removed have no time limit, but once they fill about 50 MB, the oldest removal goes first.',
        )
        // Not a promise to keep them for good: clearing, forgetting, a live
        // read and the browser can still take them
        expect(text()).not.toMatch(/forever/i)
    })

    // 0.0.6.2: what reveddit.com pages may ask (3b), and where watching's weekly
    // checks stop following a deletion (the user's 12-08 rule: say where we
    // fall short)
    it('says reveddit.com pages can ask about copies, and that a watched removal is checked only for the days', async () => {
        const { text } = await open({ local: { personal_archive: { on: true } } })
        expect(text()).toContain(
            'Reveddit.com pages open in this browser can ask which of the removed comments they show you have copies of, and show one when you click its button.',
        )
        expect(text()).toContain(
            "A watched person's removed post or comment is checked weekly only for the days chosen above, so one they delete after that may still show.",
        )
    })

    it('folds how copies work under its own line', async () => {
        const { document } = await open({ local: { personal_archive: { on: true } } })
        const fold = document.querySelector('#personal-archive details')
        expect(fold.querySelector('summary').textContent).toBe('How copies work')
        expect(fold.hasAttribute('open')).toBe(false)
        expect(fold.textContent).toContain("Clearing the browser's history or site data doesn't remove them")
        expect(fold.textContent).toContain(
            "your copy shows in its place, marked as yours: on threads, on a community's pages, and on profile pages when they're kept.",
        )
        expect(fold.textContent).toContain(
            'For people you watch, it reads their newest posts and comments about 4 times a day, signed in',
        )
    })

    it('links to the removed ones beside clearing them', async () => {
        const { link, button } = await open({ local: { personal_archive: { on: true } } })
        expect(link('See the removed ones ↗').getAttribute('href')).toBe('/src/removals.html')
        expect(link('See the removed ones ↗').getAttribute('target')).toBe('_blank')
        expect(link('See the removed ones ↗').parentElement.contains(button('Clear all copies'))).toBe(true)
        expect(link('see the ones moderators or Reddit removed ↗')).toBeUndefined()
    })

    // Step 4: profile pages kept only by a choice of the person's, off by
    // default, dimmed while copies are off
    it('offers profile pages, off by default and dimmed while copies are off', async () => {
        const LABEL = 'Also keep the ones on every profile page you open'
        const { control, storageChanged } = await open()
        expect(control(LABEL).checked).toBe(false)
        expect(control(LABEL).disabled).toBe(true)
        storageChanged({ personal_archive: { newValue: { on: true, profiles: true } } }, 'local')
        await vi.waitFor(() => expect(control(LABEL).checked).toBe(true))
        expect(control(LABEL).disabled).toBe(false)
    })

    // The store's totals as the background answers them, posts counted apart
    // from comments (Step 3), and a kind with none left out
    it.each([
        [{ comments: 0, posts: 0, bytes: 0 }, 'None yet'],
        [{ comments: 1, posts: 0, bytes: 2048 }, '1 comment, about 2 KB'],
        [{ comments: 0, posts: 3, bytes: 5000 }, '3 posts, about 5 KB'],
        [{ comments: 12345, posts: 1, bytes: 9.4 * 1024 * 1024 }, '12,345 comments and 1 post, about 9 MB'],
        [{ comments: 2, posts: 67, bytes: 300 }, '2 comments and 67 posts, about 1 KB'],
    ])('says what’s kept, from %o', async (usage, line) => {
        const { text } = await open({
            local: { personal_archive: { on: true } },
            load: () => {
                chrome.runtime.sendMessage = (message, answer) => {
                    const reply = message?.action === 'archive-usage' ? { ok: true, ...usage } : undefined
                    if (answer) answer(reply)
                    return Promise.resolve(reply)
                }
            },
        })
        await vi.waitFor(() => expect(text()).toContain(`Kept in this browser${line}`))
    })
})
