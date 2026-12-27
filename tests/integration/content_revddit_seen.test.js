// The user's own page on reveddit.com takes the removals it shows off the icon's
// count (content-revddit.ts findIDsForUserAndMark), once it's on screen. One the
// browser loads ahead of time (prerenders) may never be shown, so nobody has
// seen what's on it yet.

import { describe, it, expect, vi } from 'vitest'
import { parseHTML } from 'linkedom'

const PAGE = 'https://www.reveddit.com/y/alice/'
const item = (id, kind) => `<div class="comment ${kind}" id="${id}" data-created_utc="1798000000"></div>`

// The page as the site draws it: its items come well after the page, with a
// count of them (its ItemList.tsx)
const open = async ({ prerendering = false } = {}) => {
    vi.resetModules()
    const { window, document } = parseHTML('<!doctype html><html><body><main class="main"></main></body></html>', {
        location: new URL(PAGE),
        localStorage: { setItem() {}, removeItem() {} },
    })
    const showing = value => Object.defineProperty(document, 'prerendering', { value: !value, configurable: true })
    showing(!prerendering)
    // A browser calls back with the observer as `this`, which linkedom leaves out
    class MutationObserver {
        constructor(callback) {
            return new window.MutationObserver((records, observer) => callback.call(observer, records, observer))
        }
    }
    for (const [name, value] of Object.entries({
        window,
        document,
        location: window.location,
        MutationObserver,
        Node: window.Node,
        // The script's mark that it ran, which linkedom's window keeps for the next test
        __reveddit_cs_loaded: undefined,
    })) {
        vi.stubGlobal(name, value)
    }
    await import('../mocks/chrome-api.js')
    const { default: browser, __resetStorage } = await import('../mocks/webextension-polyfill.js')
    __resetStorage({ user_subscriptions: { Alice: true }, other_subscriptions: {}, options: {} })
    const sent = []
    browser.runtime.onMessage = { addListener() {} }
    browser.runtime.getManifest = () => ({ version: '1.2.3' })
    browser.runtime.sendMessage = async message => {
        sent.push(message)
        return { ok: true, answer: true }
    }
    await import('../../src/src/content.ts')
    const settled = () => new Promise(resolve => setTimeout(resolve, 0))
    return {
        // What the page asked to mark as seen: whose, and the removals
        marked: () => sent.filter(m => m.action === 'page-write').map(({ args }) => [args[0], Object.keys(args[2])]),
        draw: async (...items) => {
            const main = document.querySelector('main')
            main.innerHTML = `<span id="numItemsLoaded" data-numitemsloaded="${items.length}"></span>${items.join('')}`
            await settled()
        },
        show: async () => {
            showing(true)
            document.dispatchEvent(new window.Event('prerenderingchange'))
            await settled()
        },
    }
}

describe("the user's own page on reveddit.com", () => {
    it('marks the removals it shows as seen', async () => {
        const { marked, draw } = await open()
        await draw(item('t1_gone', 'removed'), item('t1_up', ''))
        expect(marked()).toEqual([['Alice', ['t1_gone']]])
    })

    it('loaded ahead of time, marks nothing until it’s shown, then what it shows by then', async () => {
        const { marked, draw, show } = await open({ prerendering: true })
        await draw(item('t1_gone', 'removed'))
        expect(marked()).toEqual([])
        await draw(item('t1_gone', 'removed'), item('t1_later', 'removed'))
        expect(marked()).toEqual([])
        await show()
        expect(marked()).toEqual([['Alice', ['t1_gone', 't1_later']]])
    })

    it('shown before its items come, marks them as they come', async () => {
        const { marked, draw, show } = await open({ prerendering: true })
        await show()
        expect(marked()).toEqual([])
        await draw(item('t1_gone', 'removed'))
        expect(marked()).toEqual([['Alice', ['t1_gone']]])
    })
})
