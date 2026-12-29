// An install Firefox held back. With every window private (a Firefox set to never
// remember history) it starts an extension only once that is allowed in private
// windows, and doesn't tell it of its install then. Firefox 128 asked about private
// windows only after the install, so there nothing was ever set up for anyone with
// that setting: no options, no account, and each check failed over the options.
//
// The real background runs here, over the extension API fakes and a Reddit that says
// who's logged in.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { __resetStorage, __getLocalStorage, __getSyncStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { cookie, fill } from '../mocks/cookies.js'
import { blockPage, json } from '../mocks/responses.js'
import { ALARM_NAME } from '../../src/src/common'
import { INTERVAL_DEFAULT } from '../../src/src/storage'

const LAST_CHECK = 1700000000
const HISTORY = 'src/history.html?welcome=1'
let background
let opened
beforeAll(async () => {
    __resetStorage({}, {})
    background = await loadBackground({ allPrivate: true })
})
beforeEach(() => {
    opened = []
    chrome.tabs.create = ({ url }) => void opened.push(url.replace(/^.*?src\//, 'src/'))
    fill([cookie('reddit_session', 'alices')])
    vi.stubGlobal('fetch', async url =>
        String(url).includes('/api/me.json') ? json(200, { data: { name: 'Alice' } }) : blockPage(),
    )
})
const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms))

describe('a start of the background in Firefox', () => {
    it('sets nothing up again where the options are stored', async () => {
        __resetStorage({ options: { interval: 5 } }, {})
        background.heldBackInstall()
        await settle()
        expect(opened).toEqual([])
        expect(__getSyncStorage()).toEqual({ options: { interval: 5 } })
    })

    it('sets nothing up where they could not be read', async () => {
        __resetStorage({}, {})
        const { default: browserMock } = await import('../mocks/webextension-polyfill.js')
        vi.spyOn(browserMock.storage.sync, 'get').mockRejectedValueOnce(new Error('no answer'))
        background.heldBackInstall()
        await settle()
        expect(opened).toEqual([])
        expect(__getSyncStorage()).toEqual({})
    })

    // What the checks and Connect left before is kept
    it('does what the install would have, where Firefox told it of none', async () => {
        __resetStorage({ last_check: LAST_CHECK }, {})
        background.alarms.clear()
        chrome.runtime.setUninstallURL = vi.fn()
        background.heldBackInstall()
        await vi.waitFor(() => expect(opened).toEqual([HISTORY]), { interval: 5 })
        expect(__getSyncStorage()).toMatchObject({
            options: { interval: INTERVAL_DEFAULT, removal_status: { track: true, notify: true } },
            user_subscriptions: { Alice: true },
            last_check: LAST_CHECK,
        })
        expect(__getLocalStorage().last_logged_in_user).toBe('Alice')
        expect(background.alarms.get(ALARM_NAME)).toMatchObject({ periodInMinutes: INTERVAL_DEFAULT })
        expect(chrome.runtime.setUninstallURL).toHaveBeenCalledTimes(1)
        delete chrome.runtime.setUninstallURL
    })
})
