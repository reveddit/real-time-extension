// The options page as a person sees it: the real options.tsx over a fake DOM.

import { describe, it, expect, vi } from 'vitest'
import { openPage } from '../mocks/extension-page.js'

const open = async (stored, local) => {
    const { document, window, __getSyncStorage } = await openPage(
        () => import('../../src/src/options.tsx'),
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
        sync: __getSyncStorage(),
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
            hide_subscribe: true,
            highlight_own_profile_status: false,
        }
        const { sync, save } = await open(stored)
        await save()
        expect(sync.options).toEqual(stored)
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
        await vi.waitFor(() => expect(document.body.textContent).toContain('Comments you read'))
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
})
