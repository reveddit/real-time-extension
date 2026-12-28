import { getSubscribedUsers_withSeenAndUnseenIDs, FOLLOWED_NOTIFICATION } from './storage'
import { redditModifications } from './content-reddit'
import { OWN_LISTING_QUERY } from './common'
import { revdditModifications } from './content-revddit'
import { pageContextFetch, publicViewInit } from './www-routes'
import { isWwwRouteCache, WWW_TAB_READY } from './www-routes'
import { SITE_ACTIONS, SITE_COPY, MAX_SITE_IDS } from './archive-messages'
import browser from 'webextension-polyfill'
;(function () {
    // Guard against double-execution: the background injects this script into
    // reddit tabs that predate the extension's install/reload (they otherwise
    // have no content script). A second run would register duplicate message
    // listeners. The flag lives in the content-script isolated world, which the
    // background's injection check reads via chrome.scripting.executeScript.
    if ((window as any).__reveddit_cs_loaded) {
        return
    }
    ;(window as any).__reveddit_cs_loaded = true

    const matches = window.location.href.match(/^https?:\/\/[^/]*(reddit\.com|reveddit\.com|localhost)/)

    const withSiteStorage = (use: (storage: Storage) => void) => {
        try {
            use(window.localStorage)
        } catch {
            /* blocked site storage throws, which mustn't stop the rest of this script */
        }
    }

    function onMessage(message: any, _sender: any, _response: any) {
        if (message.action === 'get-logged-in-user-items') {
            // Handle request for logged-in user's items from background script
            // Use the same subdomain as the current page to avoid cross-site issues
            const currentHost = window.location.hostname
            const url = `https://${currentHost}/user/me.json${OWN_LISTING_QUERY}`

            // Ask background to store cookies for future use when no tabs are open
            try {
                chrome.runtime.sendMessage({ action: 'store-reddit-cookies' })
            } catch {
                // ignore if not available
            }

            return fetch(url, { credentials: 'include' })
                .then(response => {
                    if (!response.ok) {
                        throw new Error(`HTTP error! status: ${response.status}`)
                    }
                    return response.json()
                })
                .then(data => {
                    if (data && data.data && data.data.children) {
                        return data.data.children
                    }
                    throw new Error('reddit data is not defined')
                })
                .catch(error => {
                    console.log('Error fetching logged-in user items:', error)
                    // Tell the background why, so a failed fetch is not mistaken
                    // for a clean pass (see checkForChanges_loggedInUser).
                    return { error: String(error?.message || error) }
                })
        } else if (message.action === WWW_TAB_READY) {
            return Promise.resolve(true)
        } else if (message.action === 'fetch-www-profile-public') {
            // Public-view fetch for removal detection: what logged-out users see.
            // Runs in a www.reddit.com tab so the fetch is same-origin, which is
            // verified to bypass Reddit's JS challenge (the background worker's
            // fetch may not). Firefox needs the page's own fetch for that (see
            // pageContextFetch). URLs (profile tabs, permalink pages and /svc/
            // partials) are built by parse_html/new.ts; this handler just
            // fetches. credentials MUST stay omitted (publicViewInit) or the
            // logged-in view comes back and removals become undetectable.
            const url = String(message.url || '')
            if (!url.startsWith('https://www.reddit.com/')) {
                return Promise.resolve({ success: false, error: 'invalid url' })
            }
            // The route's cache mode (see getWwwHtmlFetcher); anything else
            // gets the browser default. Where a redirect landed goes back too,
            // so the background can tell reddit's login page (login-wall-config.ts).
            let redirectedTo = ''
            return pageContextFetch(url, publicViewInit(isWwwRouteCache(message.cache) ? message.cache : 'default'))
                .then(response => {
                    redirectedTo = response.redirected ? response.url : ''
                    if (!response.ok) {
                        throw Object.assign(new Error(`www.reddit.com request failed: ${response.status}`), {
                            status: response.status,
                        })
                    }
                    return response.text()
                })
                .then(html => ({ success: true, html, redirectedTo }))
                .catch(error => {
                    console.log('Content script fetch-www-profile-public error:', error)
                    // status 0: no HTTP answer (network error)
                    return { success: false, error: error.message, status: Number(error?.status) || 0, redirectedTo }
                })
        }
    }
    if (matches?.[1] === 'reddit.com') {
        // Older versions left these in reddit.com's own storage, where its scripts
        // can read that the extension is installed
        withSiteStorage(storage => {
            for (const key of [
                'hasSeenLanguageModal',
                'extensionSaysNoSubscriptions',
                'hasNotifierExtension',
                'notifierExtensionVersion',
            ]) {
                storage.removeItem(key)
            }
        })
    }
    // Bridge relay for the website: Firefox has no externally_connectable, so
    // reveddit.com pages postMessage here and the background does the fetch
    // (typed and allowlisted in bridge.ts). Not registered on reddit.com pages.
    if (matches && matches[1] !== 'reddit.com') {
        // Presence and version stamps are for the website only. reddit.com's
        // own storage never needed them and should not learn the extension
        // is installed.
        withSiteStorage(storage => {
            storage.setItem('hasNotifierExtension', 'true')
            // Version for the website (e.g. /update-help): Firefox has no
            // externally_connectable, so the page can read this instead.
            storage.setItem('notifierExtensionVersion', browser.runtime.getManifest().version)
        })
        // A content script left behind by an extension update or reload can't
        // reach the background any more. It stops answering, so the page gets
        // the new script's answer instead of a refusal from the old one.
        const extensionAlive = () => {
            try {
                return Boolean(chrome.runtime?.id)
            } catch {
                return false
            }
        }
        const onBridgeRequest = (e: MessageEvent) => {
            const d: any = e.data
            if (e.source !== window || !d || d.type !== 'reveddit-bridge-request' || typeof d.id !== 'number') {
                return
            }
            if (!extensionAlive()) {
                window.removeEventListener('message', onBridgeRequest)
                return
            }
            Promise.resolve(
                browser.runtime.sendMessage({
                    action: 'bridge-fetch',
                    url: d.url,
                    ...(d.own === true && { own: true }),
                }),
            )
                .catch((err: any) => ({ ok: false, status: 0, error: String(err?.message || err) }))
                .then((resp: any) => {
                    window.postMessage(
                        {
                            type: 'reveddit-bridge-response',
                            id: d.id,
                            ...(resp && typeof resp === 'object'
                                ? resp
                                : { ok: false, status: 0, error: 'no response' }),
                        },
                        window.location.origin,
                    )
                })
        }
        window.addEventListener('message', onBridgeRequest)
        // The site's asks for the archive's copies of removed comments and posts
        // (archive-messages.ts SITE_ACTIONS), relayed the same way for Firefox
        // and for builds whose id the site doesn't know. What goes on is built
        // here from plain values, as a page's objects reach a Firefox content
        // script through Xrays; the background checks the rest.
        const onCopiesRequest = (e: MessageEvent) => {
            const d: any = e.data
            if (e.source !== window || !d || d.type !== 'reveddit-copies-request' || typeof d.id !== 'number') {
                return
            }
            if (!extensionAlive()) {
                window.removeEventListener('message', onCopiesRequest)
                return
            }
            const reply = (answer: unknown) =>
                window.postMessage(
                    { type: 'reveddit-copies-response', id: d.id, reply: answer },
                    window.location.origin,
                )
            const { action, ids, id } = d.message || {}
            if (!SITE_ACTIONS.includes(action)) {
                reply({ ok: false, error: 'bad_request' })
                return
            }
            const asked =
                action === SITE_COPY
                    ? { action, id: typeof id === 'string' ? id : undefined }
                    : {
                          action,
                          ids:
                              Array.isArray(ids) && ids.length <= MAX_SITE_IDS
                                  ? Array.from(ids, (one: unknown) => (typeof one === 'string' ? one : ''))
                                  : undefined,
                      }
            Promise.resolve(browser.runtime.sendMessage(asked))
                .catch(() => undefined)
                .then((answer: any) =>
                    reply(answer && typeof answer === 'object' ? answer : { ok: false, error: 'failed' }),
                )
        }
        window.addEventListener('message', onCopiesRequest)
        // The site's ask whether a user page is the visitor's own (bridge.ts
        // answerOwnPage), relayed the same way
        const onOwnPageRequest = (e: MessageEvent) => {
            const d: any = e.data
            if (e.source !== window || !d || d.type !== 'reveddit-own-page-request' || typeof d.id !== 'number') {
                return
            }
            if (!extensionAlive()) {
                window.removeEventListener('message', onOwnPageRequest)
                return
            }
            const user = typeof d.user === 'string' ? d.user : undefined
            Promise.resolve(browser.runtime.sendMessage({ action: 'own-page', user }))
                .catch(() => undefined)
                .then((answer: any) =>
                    window.postMessage(
                        {
                            type: 'reveddit-own-page-response',
                            id: d.id,
                            reply: answer && typeof answer === 'object' ? answer : { ok: false, error: 'failed' },
                        },
                        window.location.origin,
                    ),
                )
        }
        window.addEventListener('message', onOwnPageRequest)
        // And its ask for the words of the visitor's own removed comments in the
        // thread it shows (bridge.ts answerOwnWords). The names go on as plain
        // strings, as the copies' do; the background checks the rest.
        const onOwnWordsRequest = (e: MessageEvent) => {
            const d: any = e.data
            if (e.source !== window || !d || d.type !== 'reveddit-own-words-request' || typeof d.id !== 'number') {
                return
            }
            if (!extensionAlive()) {
                window.removeEventListener('message', onOwnWordsRequest)
                return
            }
            const ids =
                Array.isArray(d.ids) && d.ids.length <= MAX_SITE_IDS
                    ? Array.from(d.ids, (one: unknown) => (typeof one === 'string' ? one : ''))
                    : undefined
            Promise.resolve(browser.runtime.sendMessage({ action: 'own-words', ids }))
                .catch(() => undefined)
                .then((answer: any) =>
                    window.postMessage(
                        {
                            type: 'reveddit-own-words-response',
                            id: d.id,
                            reply: answer && typeof answer === 'object' ? answer : { ok: false, error: 'failed' },
                        },
                        window.location.origin,
                    ),
                )
        }
        window.addEventListener('message', onOwnWordsRequest)
        // Dev builds: test scripts on the local website (localhost:8080) reach
        // the background's dev actions through here, as Chrome pages do directly.
        if (__DEV__ && window.location.origin === 'http://localhost:8080') {
            const onDevRequest = (e: MessageEvent) => {
                const d: any = e.data
                if (e.source !== window || !d || d.type !== 'reveddit-dev-request' || typeof d.id !== 'number') {
                    return
                }
                if (!extensionAlive()) {
                    window.removeEventListener('message', onDevRequest)
                    return
                }
                Promise.resolve(browser.runtime.sendMessage({ action: 'dev-relay', message: d.message }))
                    .catch((err: any) => ({ error: String(err?.message || err) }))
                    .then((response: any) => {
                        window.postMessage(
                            { type: 'reveddit-dev-response', id: d.id, response },
                            window.location.origin,
                        )
                    })
            }
            window.addEventListener('message', onDevRequest)
        }
    }
    browser.runtime.onMessage.addListener(onMessage as any)

    const extensionSaysNoSubscriptions = 'extensionSaysNoSubscriptions'
    let user = 'other'
    let isUserPage = false
    let isInfoPage = false
    let isReddit = false
    const main = () => {
        if (matches) {
            isReddit = matches[1] === 'reddit.com'
            const pathParts = window.location.pathname.split('/')
            // The site's are at /y/, where /u/ and /user/ lead
            if (['y', 'u', 'user'].includes(pathParts[1]) && pathParts[2]) {
                user = pathParts[2]
                isUserPage = true
            } else if (pathParts[1] === 'info') {
                isInfoPage = true
            }
        }
        getSubscribedUsers_withSeenAndUnseenIDs((users, storage) => {
            // As its lists spell it, however the address does
            if (isUserPage) {
                const inLowerCase = user.toLowerCase()
                user = Object.keys(users).find(name => name.toLowerCase() === inLowerCase) ?? user
            }
            const subscribed_users_lowercase = Object.keys(users)
                .filter(x => x !== FOLLOWED_NOTIFICATION)
                .map(x => x.toLowerCase())
            if (isReddit) {
                redditModifications(
                    storage.other_subscriptions,
                    storage.options.hide_subscribe,
                    subscribed_users_lowercase,
                    Object.keys(storage.user_unsubscriptions || {}).map(x => x.toLowerCase()),
                )
            } else {
                // For the website only, like the stamps above
                withSiteStorage(site => {
                    if (subscribed_users_lowercase.length === 0) {
                        site.setItem(extensionSaysNoSubscriptions, 'true')
                    } else {
                        site.removeItem(extensionSaysNoSubscriptions)
                    }
                })
                revdditModifications(storage, user, isUserPage, isInfoPage)
            }
        })
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', main)
    } else {
        main()
    }
})()
