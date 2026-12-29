// The background script as built for Firefox, over the extension API fakes.
// It returns what the script listens to, so a test can send it messages, click
// its notifications and install or update it. Call it once per file, before
// anything imports the script. allPrivate: in a Firefox set to never remember
// history, whose one background is private as all its windows are. A page there
// gets that background, as the background itself does.
import browserMock from './webextension-polyfill.js'
import { cookiesApi } from './cookies.js'

// Who a message is from while the browser loads its page ahead of time (prerenders
// it), with another page still on screen in its tab, as Chromium 145 and 158 fill
// it in (review-0607/verifiers/D.md)
export const loadedAhead = (url, onScreen = 'https://www.reddit.com/r/pics/') => ({
    url,
    frameId: 8,
    documentLifecycle: 'prerender',
    tab: { id: 9, url: onScreen, incognito: false, cookieStoreId: 'firefox-default' },
})

// What chrome.extension says in that Firefox
export const ALL_PRIVATE = { inIncognitoContext: true, getBackgroundPage: () => globalThis }

const event = listeners => ({ addListener: fn => listeners?.push(fn), removeListener() {}, hasListener: () => false })

export const loadBackground = async ({ allPrivate = false } = {}) => {
    globalThis.__BUILT_FOR__ = 'firefox'
    globalThis.__STORE__ = 'firefox'
    const c = globalThis.chrome
    const messages = []
    const clicks = []
    const installs = []
    const startups = []
    const cookieChanges = []
    const storageChanges = []
    const tabUpdates = []
    for (const name of ['onMessageExternal', 'onUpdateAvailable']) c.runtime[name] = event()
    c.runtime.onStartup = event(startups)
    c.runtime.onInstalled = event(installs)
    c.runtime.onMessage = event(messages)
    c.runtime.getManifest = () => ({ version: '0.0.5.30' })
    c.tabs.onUpdated = event(tabUpdates)
    for (const name of ['onRemoved', 'onActivated']) c.tabs[name] = event()
    // The alarms set, by name, as the browser keeps them, and their listeners,
    // so a test can ring one
    const alarms = new Map()
    const alarmListeners = []
    c.alarms.onAlarm = event(alarmListeners)
    c.alarms.create = (name, info) => void alarms.set(name, { name, ...info })
    c.alarms.get = (name, callback) => callback?.(alarms.get(name) ?? null)
    c.alarms.getAll = callback => callback?.([...alarms.values()])
    c.alarms.clear = (name, callback) => {
        const had = alarms.delete(name)
        callback?.(had)
    }
    c.cookies = {
        onChanged: event(cookieChanges),
        getAll: (query, callback) => callback([]),
        get: (query, callback) => callback(null),
    }
    c.extension = allPrivate ? { ...ALL_PRIVATE } : { inIncognitoContext: false }
    c.notifications.onClicked = event(clicks)
    for (const name of ['onClosed', 'onButtonClicked']) c.notifications[name] = event()
    c.notifications.clear = () => {}
    // Manifest V2's name for the toolbar button
    c.browserAction = c.action
    c.contextMenus.removeAll = callback => callback?.()
    c.storage.onChanged = event(storageChanges)
    browserMock.cookies = cookiesApi
    browserMock.storage.onChanged = event(storageChanges)
    const sendingHeaders = []
    const headersReceived = []
    browserMock.webRequest = { onBeforeSendHeaders: event(sendingHeaders), onHeadersReceived: event(headersReceived) }
    browserMock.runtime = { ...browserMock.runtime, onInstalled: event() }
    // Nothing the script sends goes out, at load or in any test that doesn't stub
    // fetch itself. Not stubGlobal, which the config undoes before every test.
    globalThis.fetch = () => new Promise(() => {})
    // The set-up a start makes when Firefox told it of no install waits for a test to
    // ask for it, or it would come in the middle of one that stores no options
    const { HELD_BACK_INSTALL_WAIT_MS } = await import('../../src/src/storage')
    const { setTimeout: realSetTimeout } = globalThis
    let heldBackInstall
    globalThis.setTimeout = (fn, ms, ...args) =>
        ms === HELD_BACK_INSTALL_WAIT_MS ? void (heldBackInstall = fn) : realSetTimeout(fn, ms, ...args)
    try {
        await import('../../src/background.ts')
    } finally {
        globalThis.setTimeout = realSetTimeout
    }
    // The fakes report no answers to webRequest, so a fetch doesn't wait for
    // its answer's cookies; a test that reports answers sets this back
    const { _publicCookieTiming } = await import('../../src/src/public-cookies')
    _publicCookieTiming.settleMs = 0
    return {
        // What webRequest would report: a request about to go out (the
        // background's blocking listener answers with its headers, or a
        // promise of them) and an answer's headers arriving
        beforeSendHeaders: details => sendingHeaders.map(listener => listener(details)).find(Boolean),
        headersReceived: details => headersReceived.forEach(listener => listener(details)),
        // The first listener that takes the message answers it
        send: (request, sender = {}) =>
            new Promise(resolve => {
                for (const listener of messages) {
                    if (listener(request, sender, resolve)) return
                }
            }),
        clickNotification: id => clicks.forEach(listener => listener(id)),
        // The alarms set, and one ringing
        alarms,
        alarm: name => alarmListeners.forEach(listener => listener({ name })),
        install: details => installs.forEach(listener => listener(details)),
        // The end of the wait for an install, at the background's start
        heldBackInstall,
        startUp: () => startups.forEach(listener => listener()),
        // What the browser reports: a cookie set or removed, a storage write and
        // a page that finished loading in a tab (the fakes report none themselves)
        cookieChanged: info => cookieChanges.forEach(listener => listener(info)),
        storageChanged: (changes, area) => storageChanges.forEach(listener => listener(changes, area)),
        pageLoaded: (tabId, url) =>
            tabUpdates.forEach(listener => listener(tabId, { status: 'complete' }, { id: tabId, url })),
        // A tab's address changing, as Reddit's own moves between pages do
        tabMoved: (tabId, url, tab = {}) =>
            tabUpdates.forEach(listener => listener(tabId, { url }, { id: tabId, url, ...tab })),
    }
}
