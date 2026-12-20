// The options page as a person sees it: the real options.tsx over a fake DOM.

import { describe, it, expect, vi } from 'vitest'
import { openPage } from '../mocks/extension-page.js'

const open = async (stored, local, fakes = () => {}) => {
    const { document, window, __getSyncStorage, __getLocalStorage, storageChanged } = await openPage(
        async () => {
            await fakes()
            return import('../../src/src/options.tsx')
        },
        { options: stored },
        local,
    )
    const text = () => document.body.textContent
    await vi.waitFor(() => expect(text()).toContain('Polling'))
    const type = (input, value) => {
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value)
        input.dispatchEvent(new window.Event('input', { bubbles: true }))
    }
    return {
        text,
        storageChanged,
        sync: __getSyncStorage(),
        local: __getLocalStorage(),
        // react tracks the input's value, so a change has to go round it
        type,
        inputLabelled: name =>
            Array.from(document.querySelectorAll('label'))
                .find(label => label.textContent.includes(name))
                .parentElement.querySelector('input'),
        clickSave: () => document.querySelector('button').click(),
        resetDefaults: () =>
            Array.from(document.querySelectorAll('a, button'))
                .find(el => el.textContent.includes('reset to defaults'))
                .click(),
        save: async () => {
            document.querySelector('button').click()
            await vi.waitFor(() => expect(window.close).toHaveBeenCalled())
        },
    }
}


describe('the retired client id and quarantined-content options', () => {
    it('are not on the page, whatever is stored', async () => {
        const { text } = await open({ custom_clientid: 'mine', monitor_quarantined: true })
        expect(text()).not.toContain('client id')
        expect(text()).not.toContain('quarantined')
        expect(text()).not.toContain('Advanced')
    })

    it('are left out of a save', async () => {
        const { sync, save } = await open({ custom_clientid: 'mine', monitor_quarantined: true })
        await save()
        expect(sync.options).not.toHaveProperty('custom_clientid')
        expect(sync.options).not.toHaveProperty('monitor_quarantined')
    })
})

describe('a save', () => {
    it('writes every option under its stored name', async () => {
        const stored = {
            seen_count: 3,
            interval: 5,
            removal_status: { track: true, notify: false },
            lock_status: { track: false, notify: false },
            collapse_status: { track: true, notify: true },
            hide_subscribe: true,
            highlight_own_profile_status: false,
        }
        const { sync, save } = await open(stored)
        await save()
        expect(sync.options).toEqual(stored)
    })

    it('takes the choice for removed content for collapsed comments where none is stored', async () => {
        const { sync, save } = await open({
            removal_status: { track: true, notify: false },
            lock_status: { track: true, notify: true },
        })
        await save()
        expect(sync.options.collapse_status).toEqual({ track: true, notify: false })
    })
})

// The personal archive's controls are kept in this browser, apart from the
// synced options: each writes the moment it changes, not with the page's save,
// and the section follows a change made elsewhere, such as an invite. Its
// controls need a real browser (tests/e2e/archive.test.js).
describe("the personal archive's section", () => {
    const openArchive = async local => {
        const page = await openPage(() => import('../../src/src/options.tsx'), { options: { interval: 1 } }, local)
        const { document } = page
        await vi.waitFor(() => expect(document.body.textContent).toContain('Posts and comments you read'))
        const control = (label, tag) =>
            Array.from(document.querySelectorAll('label'))
                .find(el => el.textContent.startsWith(label))
                .parentElement.querySelector(tag)
        return { ...page, control }
    }

    it('follows a change made elsewhere', async () => {
        const { control, storageChanged } = await openArchive()
        expect(control('Keep a private copy', 'input').hasAttribute('checked')).toBe(false)
        storageChanged({ personal_archive: { newValue: { on: true, days: 90 } } }, 'local')
        await vi.waitFor(() => expect(control('keep each copy for', 'select').value).toBe('90'))
    })

    // 0.0.6.2: known removals have no time limit, in a share of their own
    it('says by the days that removed ones have no time limit, and how their space works', async () => {
        const { document, control } = await openArchive({ personal_archive: { on: true } })
        const days = control('keep each copy for', 'select').parentElement
        expect(days.textContent).toContain('Ones moderators or Reddit removed have no time limit.')
        const text = document.body.textContent.replace(/\s+/g, ' ')
        expect(text).toContain(
            'Ones moderators or Reddit removed have no time limit, but once they fill about 50 MB, the oldest removal goes first.',
        )
        // Not a promise to keep them for good: clearing, forgetting, a live
        // read and the browser can still take them
        expect(text).not.toMatch(/forever/i)
        expect(text).not.toContain(
            'A copy goes once you haven’t seen it for the days chosen above, and if the disk gets nearly full the browser may remove them.',
        )
        expect(text).not.toContain(
            "A copy goes once you haven't seen it for the days chosen above, and if the disk gets nearly full the browser may remove them.",
        )
    })

    // 0.0.6.2: what reveddit.com pages may ask (3b), and where watching's weekly
    // checks stop following a deletion (the user's 12-08 rule: say where we
    // fall short)
    it('says reveddit.com pages can ask about copies, and that a watched removal is checked only for the days', async () => {
        const { document } = await openArchive({ personal_archive: { on: true } })
        const text = document.body.textContent.replace(/\s+/g, ' ')
        expect(text).toContain(
            'Reveddit.com pages open in this browser can ask which of the removed comments they show you have copies of, and show one when you click its button.',
        )
        expect(text).toContain(
            "A watched person's removed post or comment is checked weekly only for the days chosen above, so one they delete after that may still show.",
        )
    })

    it('links to the removals page while it’s on, and not while it’s off', async () => {
        const { document, storageChanged } = await openArchive({ personal_archive: { on: true } })
        const link = () => Array.from(document.querySelectorAll('a')).find(a => a.textContent === 'see the ones moderators or Reddit removed ↗')
        await vi.waitFor(() => expect(link()).toBeTruthy())
        expect(link().getAttribute('href')).toBe('/src/removals.html')
        expect(link().getAttribute('target')).toBe('_blank')
        expect(link().parentElement.textContent).toContain('removed after you read them')
        storageChanged({ personal_archive: { newValue: { on: false } } }, 'local')
        await vi.waitFor(() => expect(link()).toBeUndefined())
    })

    // Step 4: profile pages kept only by a choice of the person's, off by default
    it('offers the profiles switch while it’s on, off by default, and follows a change made elsewhere', async () => {
        const { document, control, storageChanged } = await openArchive({ personal_archive: { on: true } })
        const LABEL = 'Keep posts and comments from every profile page I open'
        const profiles = () => Array.from(document.querySelectorAll('label')).find(el => el.textContent === LABEL)
        await vi.waitFor(() => expect(profiles()).toBeTruthy())
        expect(control(LABEL, 'input').checked).toBe(false)
        storageChanged({ personal_archive: { newValue: { on: true, profiles: true } } }, 'local')
        await vi.waitFor(() => expect(control(LABEL, 'input').checked).toBe(true))
        storageChanged({ personal_archive: { newValue: { on: false, profiles: true } } }, 'local')
        await vi.waitFor(() => expect(profiles()).toBeUndefined())
    })

    // Step 4: watching's notifications, on by default
    it('offers the switch for watching’s notifications while it’s on, on by default, and follows a change made elsewhere', async () => {
        const { document, control, storageChanged } = await openArchive({ personal_archive: { on: true } })
        const LABEL = 'Tell me when someone I watch has a post or comment removed'
        const notify = () => Array.from(document.querySelectorAll('label')).find(el => el.textContent === LABEL)
        await vi.waitFor(() => expect(notify()).toBeTruthy())
        expect(control(LABEL, 'input').checked).toBe(true)
        storageChanged({ personal_archive: { newValue: { on: true, watchNotify: false } } }, 'local')
        await vi.waitFor(() => expect(control(LABEL, 'input').checked).toBe(false))
        storageChanged({ personal_archive: { newValue: { on: false } } }, 'local')
        await vi.waitFor(() => expect(notify()).toBeUndefined())
    })

    it('turns watching’s notifications off with “turn off all notifications”, at once', async () => {
        // With the person's own removals told by notifications, so the link shows
        const { document, __getLocalStorage } = await openPage(
            () => import('../../src/src/options.tsx'),
            { options: { interval: 1, removal_status: { track: true, notify: true } } },
            { personal_archive: { on: true } },
        )
        await vi.waitFor(() => expect(document.body.textContent).toContain('turn off all notifications'))
        const turnOffAll = Array.from(document.querySelectorAll('a')).find(
            a => a.textContent === 'turn off all notifications',
        )
        turnOffAll.click()
        await vi.waitFor(() =>
            expect(__getLocalStorage().personal_archive).toMatchObject({ on: true, watchNotify: false }),
        )
    })

    it('says what clearing history leaves', async () => {
        const { document } = await openArchive({ personal_archive: { on: true } })
        expect(document.body.textContent).toContain("Clearing the browser's history or site data doesn't remove them")
    })

    // Posts are kept since Step 3, and community and profile pages and
    // watching since Steps 2 and 4, so the section's words name them all
    it('names posts and comments, the pages they’re kept from, and watching', async () => {
        const { document, control } = await openArchive({ personal_archive: { on: true } })
        const text = document.body.textContent
        expect(text).toContain('Posts and comments you read')
        expect(control('Keep a private copy of posts and comments you read (only in this browser)', 'input')).toBeTruthy()
        expect(text).toContain(
            "your copy shows in its place, marked as yours: on threads, on a community's pages, and on profile pages when they're kept.",
        )
        expect(text).toContain('For people you watch, it reads their newest posts and comments about 4 times a day, signed in')
        expect(text).not.toContain('copy of comments you read')
        expect(text).not.toContain('Comments you read')
    })

    // The store's totals as the background answers them, posts counted apart
    // from comments (Step 3), and a kind with none left out
    it.each([
        [{ comments: 0, posts: 0, bytes: 0 }, 'No posts or comments kept yet.'],
        [{ comments: 1, posts: 0, bytes: 2048 }, '1 comment kept, about 2 KB'],
        [{ comments: 0, posts: 3, bytes: 5000 }, '3 posts kept, about 5 KB'],
        [{ comments: 12345, posts: 1, bytes: 9.4 * 1024 * 1024 }, '12,345 comments and 1 post kept, about 9 MB'],
        [{ comments: 2, posts: 67, bytes: 300 }, '2 comments and 67 posts kept, about 1 KB'],
    ])('says what’s kept, from %o', async (usage, line) => {
        const { document } = await openPage(
            () => {
                chrome.runtime.sendMessage = (message, answer) => {
                    const reply = message?.action === 'archive-usage' ? { ok: true, ...usage } : undefined
                    if (answer) answer(reply)
                    return Promise.resolve(reply)
                }
                return import('../../src/src/options.tsx')
            },
            { options: { interval: 1 } },
            { personal_archive: { on: true } },
        )
        await vi.waitFor(() => expect(document.body.textContent).toContain(line))
    })
})

// Decision 5 (12-19): while Reddit refuses the person's own list as JSON, new
// posts and comments join it from their profile page about every 5 minutes,
// or within a check or two where they choose it here, off by default. Checks 5
// minutes or more apart pick them up as often either way, so the choice hides
// then.
// It's kept in this browser, as the archive's controls are, and written the
// moment it changes: the synced options stay this page's save alone (12-19).
describe('the choice to pick up new posts and comments within a check or two', () => {
    const LABEL = 'pick up new posts and comments within a check or two'

    it('shows below 5 minutes between checks, off by default, says when it matters and what it costs, and is kept in this browser as it changes', async () => {
        const { text, sync, local, save, inputLabelled } = await open({ interval: 1 })
        const box = inputLabelled(LABEL)
        expect(box.checked).toBe(false)
        const words = text().replace(/\s+/g, ' ')
        expect(words).toContain(
            "Only matters while Reddit isn't answering the usual way and your posts and comments are checked through your Reddit profile page.",
        )
        expect(words).toContain(
            'New ones join the list about every 5 minutes, so a removal right after you post can take up to about 6 minutes to show.',
        )
        expect(words).toContain('and downloads about 290 MB a day instead of about 58 MB.')
        // The page has other words; these are the choice's own
        expect(box.parentElement.textContent).not.toMatch(/JSON|API|HTML|—/)
        box.checked = true
        box.dispatchEvent(new box.ownerDocument.defaultView.Event('click', { bubbles: true }))
        await vi.waitFor(() => expect(local.own_pages_every_check).toBe(true))
        expect(sync.options).toEqual({ interval: 1 })
        await save()
        expect(sync.options).not.toHaveProperty('own_pages_every_check')
        expect(local.own_pages_every_check).toBe(true)
    })

    it('hides at 5 minutes or more between checks, and a save leaves what was chosen as it is', async () => {
        const { text, sync, local, save } = await open({ interval: 5 }, { own_pages_every_check: true })
        expect(text()).not.toContain(LABEL)
        await save()
        expect(local.own_pages_every_check).toBe(true)
        expect(sync.options).not.toHaveProperty('own_pages_every_check')
    })

    it("shows what's chosen in this browser, not an option of that name in the synced options", async () => {
        const chosen = await open({ interval: 1 }, { own_pages_every_check: true })
        expect(chosen.inputLabelled(LABEL).checked).toBe(true)
        // Where a draft before kept it
        const synced = await open({ interval: 1, own_pages_every_check: true })
        expect(synced.inputLabelled(LABEL).checked).toBe(false)
        await synced.save()
        expect(synced.sync.options).not.toHaveProperty('own_pages_every_check')
    })

    it("follows the popup's choice made while it's open", async () => {
        const { storageChanged, inputLabelled } = await open({ interval: 1 })
        expect(inputLabelled(LABEL).checked).toBe(false)
        storageChanged({ own_pages_every_check: { newValue: true } }, 'local')
        await vi.waitFor(() => expect(inputLabelled(LABEL).checked).toBe(true))
        storageChanged({ own_pages_every_check: { oldValue: true } }, 'local')
        await vi.waitFor(() => expect(inputLabelled(LABEL).checked).toBe(false))
    })

    it('shows the box as it was where the browser refuses the write', async () => {
        const { local, inputLabelled } = await open({ interval: 1 }, {}, async () => {
            const { default: browser } = await import('../mocks/webextension-polyfill.js')
            browser.storage.local.set = async () => {
                throw new Error('QUOTA_BYTES quota exceeded')
            }
        })
        const box = inputLabelled(LABEL)
        box.checked = true
        box.dispatchEvent(new box.ownerDocument.defaultView.Event('click', { bubbles: true }))
        await vi.waitFor(() => expect(inputLabelled(LABEL).checked).toBe(false))
        expect(local.own_pages_every_check).toBeUndefined()
    })

    it('shows again as the interval typed drops below 5 minutes', async () => {
        const { text, type, inputLabelled } = await open({ interval: 10 })
        expect(text()).not.toContain(LABEL)
        type(inputLabelled('minutes between Reddit checks'), '2')
        await vi.waitFor(() => expect(text()).toContain(LABEL))
        expect(inputLabelled(LABEL).parentElement.textContent).toContain(
            'downloads about 140 MB a day instead of about 48 MB',
        )
    })
})

// The status line in Diagnostics, as the popup's (diag-status.ts)
describe('the status line', () => {
    it('puts a ⚠ before the last check that read your posts and comments, with what it means', async () => {
        const now = Date.now()
        const earlier = now - 60 * 1000
        const { document } = await openPage(
            () => {
                chrome.runtime.sendMessage = (message, answer) => {
                    const reply =
                        message?.action === 'get-diag-status'
                            ? { lastCheck: now / 1000, itemsCheckedAt: earlier, itemsFailingSince: earlier + 1000 }
                            : undefined
                    if (answer) answer(reply)
                    return Promise.resolve(reply)
                }
                return import('../../src/src/options.tsx')
            },
            { options: { interval: 1 } },
        )
        const line = () =>
            Array.from(document.querySelectorAll('span')).find(span => span.textContent.startsWith('⚠ last check'))
        await vi.waitFor(() => expect(line()).toBeTruthy())
        expect(line().getAttribute('title')).toMatch(
            /^Checks since .+ couldn't read your posts and comments\. The extension keeps trying\.$/,
        )
    })
})

// Decisions 4 and 6 (the owner, 12-19): while the second account checks
// through the person's profile pages, older posts and comments past the three
// pages a tab it reads can be checked too, in turns. Off by default, chosen
// here or from the popup's line, kept in this browser and written the moment
// it changes, beside the every-check choice.
describe('the choice to check older posts and comments too', () => {
    const LABEL = 'check older posts and comments too'

    it.each([1, 10])(
        'shows at %s minutes between checks, off by default, says when it matters, and is kept in this browser as it changes',
        async interval => {
            const { text, sync, local, save, inputLabelled } = await open({ interval })
            const box = inputLabelled(LABEL)
            expect(box.checked).toBe(false)
            const words = text().replace(/\s+/g, ' ')
            expect(words).toContain(
                "Only matters while Reddit isn't answering the usual way and your second account checks your posts and " +
                    'comments through your Reddit profile page. Older ones are then checked in turns, less often than ' +
                    'newer ones, with no more reads from Reddit at any check.',
            )
            expect(box.parentElement.textContent).not.toMatch(/JSON|API|HTML|—/)
            box.checked = true
            box.dispatchEvent(new box.ownerDocument.defaultView.Event('click', { bubbles: true }))
            await vi.waitFor(() => expect(local.viewer_pages_older_too).toBe(true))
            expect(sync.options).toEqual({ interval })
            await save()
            expect(sync.options).not.toHaveProperty('viewer_pages_older_too')
            expect(local.viewer_pages_older_too).toBe(true)
        },
    )

    it("sits beside the every-check choice, which stays", async () => {
        const { inputLabelled } = await open({ interval: 1 })
        const older = inputLabelled(LABEL).parentElement
        const every = inputLabelled('pick up new posts and comments within a check or two').parentElement
        expect(older.parentElement).toBe(every.parentElement)
        expect(every.nextElementSibling).toBe(older)
    })

    it("shows what's chosen in this browser, and follows the popup's choice made while it's open", async () => {
        const chosen = await open({ interval: 1 }, { viewer_pages_older_too: true })
        expect(chosen.inputLabelled(LABEL).checked).toBe(true)
        const { storageChanged, inputLabelled } = await open({ interval: 1 })
        expect(inputLabelled(LABEL).checked).toBe(false)
        storageChanged({ viewer_pages_older_too: { newValue: true } }, 'local')
        await vi.waitFor(() => expect(inputLabelled(LABEL).checked).toBe(true))
        storageChanged({ viewer_pages_older_too: { oldValue: true, newValue: false } }, 'local')
        await vi.waitFor(() => expect(inputLabelled(LABEL).checked).toBe(false))
    })

    it('shows the box as it was where the browser refuses the write', async () => {
        const { local, inputLabelled } = await open({ interval: 1 }, {}, async () => {
            const { default: browser } = await import('../mocks/webextension-polyfill.js')
            browser.storage.local.set = async () => {
                throw new Error('QUOTA_BYTES quota exceeded')
            }
        })
        const box = inputLabelled(LABEL)
        box.checked = true
        box.dispatchEvent(new box.ownerDocument.defaultView.Event('click', { bubbles: true }))
        await vi.waitFor(() => expect(inputLabelled(LABEL).checked).toBe(false))
        expect(local.viewer_pages_older_too).toBeUndefined()
    })
})
