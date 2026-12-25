// An extension page as a person sees it: the real page over a fake DOM, with
// fresh modules, so chrome and browser share the storage the page reads. load
// imports the page, after any fakes it needs. Returns the DOM, the storage
// mock's helpers and storageChanged, which reports a storage write to the page
// as the browser would (the fakes report none themselves).
import { vi } from 'vitest'
import { parseHTML } from 'linkedom'

export const openPage = async (load, sync = {}, local = {}) => {
    vi.resetModules()
    const { document, window } = parseHTML('<html><head></head><body><div id="root"></div></body></html>')
    window.close = vi.fn()
    // What react and emotion look for when they load
    document.oninput = null
    vi.stubGlobal('document', document)
    vi.stubGlobal('window', window)
    vi.stubGlobal('HTMLElement', window.HTMLElement)
    // With the origin's locks, which the page shares with the background
    vi.stubGlobal('navigator', { userAgent: '', locks: navigator.locks })
    await import('./chrome-api.js')
    const storage = await import('./webextension-polyfill.js')
    storage.__resetStorage(sync, local)
    const listeners = []
    chrome.storage.onChanged = { addListener: fn => listeners.push(fn), removeListener() {} }
    await load()
    const storageChanged = (changes, area) => listeners.forEach(listener => listener(changes, area))
    return { document, window, ...storage, storageChanged }
}

// The History page, with its welcome banner dismissed unless it's asked for.
// prepare: a test's own fakes, once the page's window is there.
export const openHistory = ({ sync, local, search = '', banner = false, prepare = () => {} } = {}) =>
    openPage(
        () => {
            globalThis.window.location = { search }
            vi.stubGlobal('localStorage', { getItem: () => (banner ? null : '1'), setItem() {}, removeItem() {} })
            prepare()
            return import('../../src/src/history.tsx')
        },
        { user_subscriptions: {}, other_subscriptions: {}, ...sync },
        local,
    )

// React runs a page's last effects in a task of its own: a test file that opens
// one lets it after each test, before the next one takes the page's window away
export const lastEffects = () => new Promise(resolve => setTimeout(resolve, 20))
