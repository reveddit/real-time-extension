// "Your account" in Options: the one account the checks go by, never the list
// of every account signed in to before, which nothing checks (round 7, M5).

import { describe, it, expect, vi, afterEach } from 'vitest'
import { openPage } from '../mocks/extension-page.js'

// A test that ends just after a render leaves React a task that reads window
afterEach(async () => {
    await new Promise(resolve => setTimeout(resolve, 20))
})

// Added as each was signed in to, and never taken off (storage.ts)
const SIGNED_IN_BEFORE = { alice_example: true, bob_example: true, carol_example: true }

const open = async ({ sync = {}, local = {} } = {}) => {
    const page = await openPage(() => import('../../src/src/options.tsx'), { options: { interval: 1 }, ...sync }, local)
    const { document } = page
    await vi.waitFor(() => expect(document.getElementById('whats-checked')).toBeTruthy())
    // The rows of the group, as read: words, hint and value
    const rows = () =>
        Array.from(document.querySelectorAll('#whats-checked span'))
            .filter(span => span.parentElement.firstElementChild === span)
            .map(span => span.parentElement.parentElement.textContent.replace(/\s+/g, ' '))
    const row = words => rows().find(text => text.startsWith(words))
    return { ...page, row }
}

const HINT = "The one you're signed in to Reddit with. Your other accounts aren't checked."

describe('your account', () => {
    it('is the one the checks go by, not every one signed in to before', async () => {
        const { row, document } = await open({
            sync: { user_subscriptions: SIGNED_IN_BEFORE },
            local: { last_logged_in_user: 'dave_example' },
        })
        await vi.waitFor(() => expect(row('Your account')).toBe(`Your account${HINT}u/dave_example`))
        for (const name of Object.keys(SIGNED_IN_BEFORE)) expect(document.body.textContent).not.toContain(name)
    })

    it('says None yet while no check has found an account signed in, whatever was signed in to before', async () => {
        const { row } = await open({ sync: { user_subscriptions: SIGNED_IN_BEFORE } })
        await new Promise(resolve => setTimeout(resolve, 20))
        expect(row('Your account')).toBe(`Your account${HINT}None yet`)
    })

    it('changes with the account signed in while the page is open', async () => {
        const { row, storageChanged } = await open({ local: { last_logged_in_user: 'alice_example' } })
        await vi.waitFor(() => expect(row('Your account')).toMatch(/u\/alice_example$/))
        await chrome.storage.local.set({ last_logged_in_user: 'bob_example' })
        storageChanged({ last_logged_in_user: { oldValue: 'alice_example', newValue: 'bob_example' } }, 'local')
        await vi.waitFor(() => expect(row('Your account')).toMatch(/u\/bob_example$/))
    })
})

describe('the count beside it', () => {
    it('still follows what you follow while the page is open', async () => {
        const { row, storageChanged } = await open({ sync: { other_subscriptions: { t1_abc: { t: 1 } } } })
        await vi.waitFor(() => expect(row('Posts and comments you follow')).toMatch(/ ?1 ?Manage ↗$/))
        const other_subscriptions = { t1_abc: { t: 1 }, t3_def: { t: 2 } }
        await chrome.storage.sync.set({ other_subscriptions })
        storageChanged({ other_subscriptions: { newValue: other_subscriptions } }, 'sync')
        await vi.waitFor(() => expect(row('Posts and comments you follow')).toMatch(/\D ?2 ?Manage ↗$/))
    })
})
