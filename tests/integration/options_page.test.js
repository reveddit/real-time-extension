// The options page as a person sees it: the real options.tsx over a fake DOM.
// Since 0.0.6.3 it's a page of its own with a sidebar, and each change saves
// the moment it's made (OPTIONS-AUDIT-2026-12.md, decided 12-19).

import { describe, it, expect, vi, afterEach } from 'vitest'
import { lastEffects, openPage } from '../mocks/extension-page.js'

afterEach(lastEffects)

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
    // The box gets the stored minutes just after it's drawn, over what a test typed sooner
    if (options)
        await vi.waitFor(() => {
            expect(text()).toContain('Reveddit Real-Time options')
            expect(document.getElementById('interval').value).toBe(String(options.interval ?? 1))
        })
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
        await vi.waitFor(() => expect(document.getElementById('interval')?.value).toBe('4'))
        expect(document.body.textContent).toContain('Minutes between checks')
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

    // Whatever a closing page waits for never comes, so nothing here is awaited
    it('saves a number still being typed as the tab closes, and none of it before', async () => {
        const create = vi.fn()
        const stored = { interval: 3, seen_count: 2, custom_clientid: 'mine' }
        const { control, type, window, __getSyncStorage } = await open({
            options: stored,
            load: () => {
                chrome.alarms.create = create
            },
        })
        const input = control('Minutes between checks')
        for (const typed of ['1', '15']) {
            type(input, typed)
            await vi.waitFor(() => expect(input.value).toBe(typed))
            await new Promise(resolve => setTimeout(resolve, 20))
            expect(__getSyncStorage().options).toEqual(stored)
        }
        window.dispatchEvent(new window.Event('pagehide'))
        expect(__getSyncStorage().options).toEqual({ interval: 15, seen_count: 2 })
        expect(create.mock.calls).toEqual([[expect.any(String), expect.objectContaining({ periodInMinutes: 15 })]])
    })

    it.each(['0', '1.5', 'often', '', '3'])('saves nothing as the tab closes on %o', async value => {
        const { control, type, window, default: browser } = await open({ options: { interval: 3 } })
        const set = vi.spyOn(browser.storage.sync, 'set')
        type(control('Minutes between checks'), value)
        await new Promise(resolve => setTimeout(resolve, 20))
        window.dispatchEvent(new window.Event('pagehide'))
        expect(set).not.toHaveBeenCalled()
    })

    it('saves nothing more as the tab closes once the box was left', async () => {
        const { control, type, leave, window, __getSyncStorage } = await open({ options: { interval: 3 } })
        type(control('Minutes between checks'), '15')
        leave(control('Minutes between checks'))
        await vi.waitFor(() => expect(__getSyncStorage().options.interval).toBe(15))
        // Changed on another computer since
        await chrome.storage.sync.set({ options: { interval: 6 } })
        window.dispatchEvent(new window.Event('pagehide'))
        expect(__getSyncStorage().options.interval).toBe(6)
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

describe('whose posts it checks', () => {
    it('names your account and counts what you follow and the people you watch', async () => {
        const { text, document } = await open({
            sync: { other_subscriptions: { t1_abc: { t: 1 }, t3_def: { t: 2 }, t1_ghi: { t: 3 } } },
            local: {
                last_logged_in_user: 'alice_example',
                personal_archive: { on: true },
                archive_watched: [
                    { name: 'someone_a', since: Date.now() - 1000 },
                    { name: 'someone_b', since: Date.now() - 2000 },
                ],
            },
        })
        await vi.waitFor(() =>
            expect(text()).toMatch(/Your account ?The one you're signed in.* ?u\/alice_example ?Posts/),
        )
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
        expect(text()).toMatch(/Your account ?The one you're signed in.*None yet/)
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

    // The options page is a tab of its own, which the report doesn't close. Its
    // log follows the switch that hides the ids, and never has the username,
    // which can only be added to a copy.
    it.each([
        ['with its ids', false],
        ['with its ids hidden once the switch says so', true],
    ])('opens the report form with the log, %s, and stays open', async (_, hideIds) => {
        const sent = []
        const create = vi.fn()
        const { control, flip, button, window, __getLocalStorage } = await open({
            load: () => {
                answering(sent)()
                chrome.tabs.create = create
                chrome.runtime.getManifest = () => ({ version: '0.0.6.5' })
            },
        })
        flip(control('Include your username'))
        if (hideIds) flip(control('Hide post and comment ids'))
        button('Report a problem ↗').click()
        await vi.waitFor(() => expect(create).toHaveBeenCalled())
        expect(sent.filter(m => m.action === 'get-diag-log')).toMatchObject([{ includeUsername: false, hideIds }])
        expect(create.mock.calls[0][0].url).toBe('https://feedback.reveddit.com/report')
        expect(__getLocalStorage().report_details).toMatchObject({ v: '0.0.6.5', l: 'line 1\nline 2', h: hideIds })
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
            'A reveddit.com page open in this browser can ask whether you have a copy of each removed post or comment it shows, and show that copy when you click its button.',
        )
        expect(text()).toContain(
            "A watched person's removed post or comment is checked weekly, but only for the days chosen above, so one they delete after that may still show.",
        )
    })

    it('folds how copies work under its own line', async () => {
        const { document } = await open({ local: { personal_archive: { on: true } } })
        const fold = document.querySelector('#personal-archive details')
        expect(fold.querySelector('summary').textContent).toBe('How copies work')
        expect(fold.hasAttribute('open')).toBe(false)
        expect(fold.textContent).toContain("Clearing the browser's history or site data doesn't remove them")
        expect(fold.textContent).toContain(
            "your copy shows in its place, marked as yours: on threads, on a community's pages, and on profile pages whose posts and comments are kept.",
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

// The backup (PLAN-IF-JSON-CLOSES-2026-12.md): while Reddit stops answering the
// extension the usual way, checks go on through the profile pages, and two
// choices apply. They share a card in "How often it checks", each under its
// situation with a chip saying whether that holds now, and a choice that can't
// apply is dimmed with the reason (decided 12-19). Each is kept in this browser
// and written the moment it changes, as the popup's lines write them, never in
// the synced options.
describe('when Reddit stops answering the usual way', () => {
    const EVERY = 'Pick up new posts and comments within a check or two'
    const OLDER = 'Check your older posts and comments too'
    const BELL = 'Show a bell under posts and comments, for following them'
    const VIEWER = { viewer_account: { name: 'second_example', token: 'tok', connectedAt: 1 } }
    const PAUSED = 'Paused for now while Reveddit looks into a change on Reddit. It comes back by itself.'
    const MINUTE = 60 * 1000
    const refusingWrites = async () => {
        const { default: browser } = await import('../mocks/webextension-polyfill.js')
        browser.storage.local.set = async () => {
            throw new Error('QUOTA_BYTES quota exceeded')
        }
    }
    // Once what the page reads from this browser at its start is in
    const settled = () => new Promise(resolve => setTimeout(resolve, 20))

    it('puts both choices in one card in "How often it checks", each under its situation', async () => {
        const { document, rowOf } = await open()
        const every = rowOf(EVERY).parentElement
        const older = rowOf(OLDER).parentElement
        expect(every.textContent).toMatch(/^Your posts and comments/)
        expect(older.textContent).toMatch(/^Second account/)
        expect(every.parentElement).toBe(older.parentElement)
        expect(every.parentElement.textContent).toMatch(/^When Reddit stops answering the usual way/)
        expect(document.getElementById('checking').contains(every)).toBe(true)
    })

    it('offers new posts and comments within a check or two below 5 minutes apart, off, saying what each way costs, kept in this browser as it changes', async () => {
        const { control, rowOf, flip, __getSyncStorage, __getLocalStorage } = await open()
        await settled()
        expect(control(EVERY).checked).toBe(false)
        expect(control(EVERY).disabled).toBe(false)
        const words = () => rowOf(EVERY).textContent.replace(/\s+/g, ' ')
        expect(words()).toContain(
            'New ones are picked up about every 5 minutes, so a removal right after you post can take up to about 6 minutes to show.',
        )
        expect(words()).toContain('and downloads about 290 MB a day instead of about 58 MB.')
        flip(control(EVERY))
        await vi.waitFor(() => expect(__getLocalStorage().own_pages_every_check).toBe(true))
        // Said as it is now, and saved
        await vi.waitFor(() => expect(words()).toContain('new ones are picked up within a check or two'))
        await vi.waitFor(() => expect(words()).toContain('✓ Saved'))
        // Another change writes only its own field
        flip(control(BELL))
        await vi.waitFor(() => expect(__getSyncStorage().options).toHaveProperty('hide_subscribe', true))
        expect(__getSyncStorage().options).not.toHaveProperty('own_pages_every_check')
    })

    it('dims it at 5 minutes or more apart, saying why, and leaves what was chosen as it is', async () => {
        const { control, rowOf, flip, __getSyncStorage, __getLocalStorage } = await open({
            options: { interval: 5 },
            local: { own_pages_every_check: true },
        })
        await vi.waitFor(() => expect(control(EVERY).checked).toBe(true))
        expect(control(EVERY).disabled).toBe(true)
        expect(rowOf(EVERY).textContent).toContain(
            'Your checks are 5 minutes or more apart, so new posts and comments are picked up within a check or two.',
        )
        expect(rowOf(EVERY).textContent).not.toContain('MB a day')
        flip(control(BELL))
        await vi.waitFor(() => expect(__getSyncStorage().options).toHaveProperty('hide_subscribe', true))
        expect(__getLocalStorage().own_pages_every_check).toBe(true)
        expect(__getSyncStorage().options).not.toHaveProperty('own_pages_every_check')
    })

    it('follows the minutes between checks as they are saved', async () => {
        const { control, rowOf, type, pressEnter } = await open({ options: { interval: 10 } })
        expect(control(EVERY).disabled).toBe(true)
        type(control('Minutes between checks'), '2')
        pressEnter(control('Minutes between checks'))
        await vi.waitFor(() => expect(control(EVERY).disabled).toBe(false))
        expect(rowOf(EVERY).textContent).toContain('downloads about 140 MB a day instead of about 48 MB')
    })

    it("shows what's chosen in this browser, not an option of that name in the synced options", async () => {
        const chosen = await open({ local: { own_pages_every_check: true } })
        await vi.waitFor(() => expect(chosen.control(EVERY).checked).toBe(true))
        // Where a draft before kept it
        const synced = await open({ options: { interval: 1, own_pages_every_check: true } })
        await settled()
        expect(synced.control(EVERY).checked).toBe(false)
    })

    it("follows the popup's choice made while it's open", async () => {
        const { control, storageChanged } = await open()
        await settled()
        expect(control(EVERY).checked).toBe(false)
        storageChanged({ own_pages_every_check: { newValue: true } }, 'local')
        await vi.waitFor(() => expect(control(EVERY).checked).toBe(true))
        storageChanged({ own_pages_every_check: { oldValue: true } }, 'local')
        await vi.waitFor(() => expect(control(EVERY).checked).toBe(false))
    })

    it('shows it as it was where the browser refuses the write', async () => {
        const { control, flip, __getLocalStorage } = await open({ load: refusingWrites })
        await settled()
        flip(control(EVERY))
        await vi.waitFor(() => expect(control(EVERY).checked).toBe(false))
        expect(__getLocalStorage().own_pages_every_check).toBeUndefined()
    })

    it.each([1, 10])(
        'offers older ones too at %s minutes apart with a second account, off, saying what it does, kept in this browser as it changes',
        async interval => {
            const { control, rowOf, flip, __getSyncStorage, __getLocalStorage } = await open({
                options: { interval },
                local: VIEWER,
            })
            await vi.waitFor(() => expect(control(OLDER).disabled).toBe(false))
            expect(control(OLDER).checked).toBe(false)
            expect(rowOf(OLDER).textContent).toContain(
                'Older ones are checked in turns, less often than newer ones, without reading more from Reddit at any check.',
            )
            flip(control(OLDER))
            await vi.waitFor(() => expect(__getLocalStorage().viewer_pages_older_too).toBe(true))
            expect(__getSyncStorage().options).toEqual({ interval })
        },
    )

    it('dims older ones with no second account, linking to where one is connected', async () => {
        const { control, rowOf, link } = await open()
        await settled()
        expect(control(OLDER).disabled).toBe(true)
        expect(rowOf(OLDER).textContent).toContain('Needs a second account.')
        expect(link('Connect one').getAttribute('href')).toBe('#second-account')
    })

    it("shows older ones as chosen in this browser, and follows the popup's choice made while it's open", async () => {
        const chosen = await open({ local: { ...VIEWER, viewer_pages_older_too: true } })
        await vi.waitFor(() => expect(chosen.control(OLDER).checked).toBe(true))
        const { control, storageChanged } = await open({ local: VIEWER })
        await settled()
        expect(control(OLDER).checked).toBe(false)
        storageChanged({ viewer_pages_older_too: { newValue: true } }, 'local')
        await vi.waitFor(() => expect(control(OLDER).checked).toBe(true))
        storageChanged({ viewer_pages_older_too: { oldValue: true, newValue: false } }, 'local')
        await vi.waitFor(() => expect(control(OLDER).checked).toBe(false))
    })

    it('shows older ones as they were where the browser refuses the write', async () => {
        const { control, flip, __getLocalStorage } = await open({ local: VIEWER, load: refusingWrites })
        await vi.waitFor(() => expect(control(OLDER).disabled).toBe(false))
        flip(control(OLDER))
        await vi.waitFor(() => expect(control(OLDER).checked).toBe(false))
        expect(__getLocalStorage().viewer_pages_older_too).toBeUndefined()
    })

    it('says whether each situation holds now, with a dot beside "How often it checks" while one does', async () => {
        const { document, text, storageChanged } = await open({
            local: {
                ...VIEWER,
                own_list_on_pages: { since: Date.now() - 10 * MINUTE },
                viewer_pages: { token: 'tok', view: 'pages', since: Date.now() - 5 * MINUTE },
            },
        })
        const dot = () => document.querySelector('nav a[href="#checking"] [role="img"]')
        await vi.waitFor(() => expect(text()).toContain('Checked through your profile page since '))
        expect(text()).toContain('Reading your profile pages since ')
        expect(dot().getAttribute('aria-label')).toBe("Reddit isn't answering the usual way")
        storageChanged({ own_list_on_pages: { oldValue: { since: 1 } } }, 'local')
        storageChanged({ viewer_pages: { newValue: { token: 'tok', view: 'json', since: Date.now() } } }, 'local')
        await vi.waitFor(() => expect(text()).toContain('Checked the usual way'))
        expect(text()).toContain('Reads the usual way')
        expect(dot()).toBeNull()
    })

    it("says the second account isn't connected, and goes by the connected one's pages alone", async () => {
        const none = await open({ local: { viewer_pages: { token: 'tok', view: 'pages', since: 1 } } })
        await vi.waitFor(() => expect(none.text()).toContain('Not connected'))
        expect(none.text()).not.toContain('Reading your profile pages')
        // Another account's, from before this one was connected
        const other = await open({ local: { ...VIEWER, viewer_pages: { token: 'old', view: 'pages', since: 1 } } })
        await vi.waitFor(() => expect(other.text()).toContain('Reads the usual way'))
        expect(other.document.querySelector('nav a[href="#checking"] [role="img"]')).toBeNull()
    })

    it('says a choice that is on is paused while a remote switch keeps the pages from being read', async () => {
        const { rowOf } = await open({
            local: {
                ...VIEWER,
                own_pages_every_check: true,
                viewer_pages_older_too: true,
                dev_own_list_pages: 'off',
                news_cache: { feed: { options: { mechanisms: { viewerPages: 'off' } } } },
            },
        })
        await vi.waitFor(() => expect(rowOf(EVERY).textContent).toContain(PAUSED))
        await vi.waitFor(() => expect(rowOf(OLDER).textContent).toContain(PAUSED))
    })

    it('says nothing of a pause under a choice that is off', async () => {
        const { text } = await open({ local: { ...VIEWER, dev_own_list_pages: 'off', dev_viewer_pages: 'off' } })
        await new Promise(resolve => setTimeout(resolve, 30))
        expect(text()).not.toContain(PAUSED)
    })

    it('says checks go on through the profile pages only while no remote switch keeps those from being read', async () => {
        const GO_ON = 'Checks then go on by reading your profile pages, which downloads more.'
        const { text, storageChanged, __getLocalStorage } = await open({ local: { dev_own_list_pages: 'off' } })
        await vi.waitFor(() =>
            expect(text()).toContain(
                'Sometimes Reddit stops answering the extension the usual way. These choices apply only while that lasts.',
            ),
        )
        expect(text()).not.toContain(GO_ON)
        delete __getLocalStorage().dev_own_list_pages
        storageChanged({ dev_own_list_pages: { oldValue: 'off' } }, 'local')
        await vi.waitFor(() => expect(text()).toContain(`the usual way. ${GO_ON} These choices`))
    })
})

// The status line in the header, as the popup's (diag-status.ts)
describe('the status line', () => {
    it('puts a ⚠ before the last check that read your posts and comments, with what it means', async () => {
        const now = Date.now()
        const earlier = now - 60 * 1000
        const { document } = await open({
            load: () => {
                chrome.runtime.sendMessage = (message, answer) => {
                    const reply =
                        message?.action === 'get-diag-status'
                            ? { lastCheck: now / 1000, itemsCheckedAt: earlier, itemsFailingSince: earlier + 1000 }
                            : undefined
                    if (answer) answer(reply)
                    return Promise.resolve(reply)
                }
            },
        })
        const line = () =>
            Array.from(document.querySelectorAll('span')).find(span => span.textContent.startsWith('⚠ Last check'))
        await vi.waitFor(() => expect(line()).toBeTruthy())
        expect(line().getAttribute('title')).toMatch(
            /^Checks since .+ couldn't read your posts and comments\. The extension keeps trying\.$/,
        )
    })
})
