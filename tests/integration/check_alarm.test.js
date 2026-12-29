// The monitoring alarm, made again whenever the background starts without it
// (storage.ts restoreCheckAlarm). Chrome clears an extension's alarms when it
// updates it, a reload of a loaded build included. Only the install and the
// options page made the alarm, so checks waited for the watchdog, which needs
// the worker awake for 65 s: 16 minutes after the update to 0.0.5.28.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import browserMock, { __resetStorage } from '../mocks/webextension-polyfill.js'
import { loadBackground } from '../mocks/background.js'
import { ALARM_NAME } from '../../src/src/common'
import { INTERVAL_DEFAULT, restoreCheckAlarm } from '../../src/src/storage'

let background
beforeAll(async () => {
    // The interval the user chose, kept from before the update
    __resetStorage({ options: { interval: 5 } }, {})
    background = await loadBackground()
})

describe('when the background starts', () => {
    it('makes the missing alarm again, at the interval the user chose', async () => {
        await vi.waitFor(() =>
            expect(background.alarms.get(ALARM_NAME)).toEqual({
                name: ALARM_NAME,
                delayInMinutes: 1,
                periodInMinutes: 5,
            }),
        )
    })
})

describe('when the options change while it runs, as the browser syncs them from another computer', () => {
    const alarm = { name: ALARM_NAME, periodInMinutes: 5, scheduledTime: 1234 }
    const change = async (before, after, area = 'sync') => {
        background.alarms.clear()
        background.alarms.set(ALARM_NAME, alarm)
        __resetStorage({ options: after }, {})
        background.storageChanged({ options: { oldValue: before, newValue: after } }, area)
        await new Promise(resolve => setTimeout(resolve, 20))
        return background.alarms.get(ALARM_NAME)
    }

    it('follows a new time between checks at once', async () => {
        expect(await change({ interval: 5 }, { interval: 15 })).toEqual({
            name: ALARM_NAME,
            delayInMinutes: 1,
            periodInMinutes: 15,
        })
    })

    it('keeps the alarm and its time when something else changed', async () => {
        expect(await change({ interval: 5 }, { interval: 5, hide_subscribe: true })).toEqual(alarm)
    })

    it("sets none in Chrome's incognito copy, which has no checks", async () => {
        vi.stubGlobal('__BUILT_FOR__', 'chrome')
        globalThis.chrome.extension.inIncognitoContext = true
        try {
            expect(await change({ interval: 5 }, { interval: 15 })).toEqual(alarm)
        } finally {
            globalThis.chrome.extension.inIncognitoContext = false
        }
    })
})

describe('restoreCheckAlarm', () => {
    beforeEach(() => {
        background.alarms.clear()
    })

    it('keeps an alarm already set, and its time', async () => {
        __resetStorage({ options: { interval: 5 } }, {})
        const alarm = { name: ALARM_NAME, periodInMinutes: 5, scheduledTime: 1234 }
        background.alarms.set(ALARM_NAME, alarm)
        await restoreCheckAlarm()
        expect(background.alarms.get(ALARM_NAME)).toEqual(alarm)
    })

    // Chrome keeps an alarm's time through a restart and fires it only once the clock
    // gets there, so one set before the clock went back held up every check
    it('makes one again that waits longer than the interval, as one set before the clock went back does', async () => {
        __resetStorage({ options: { interval: 5 } }, {})
        const inMinutes = minutes => Date.now() + minutes * 60 * 1000
        const alarm = { name: ALARM_NAME, periodInMinutes: 5, scheduledTime: inMinutes(4.9) }
        background.alarms.set(ALARM_NAME, alarm)
        await restoreCheckAlarm()
        expect(background.alarms.get(ALARM_NAME)).toEqual(alarm)
        background.alarms.set(ALARM_NAME, { ...alarm, scheduledTime: inMinutes(5 * 60) })
        await restoreCheckAlarm()
        expect(background.alarms.get(ALARM_NAME)).toEqual({ name: ALARM_NAME, delayInMinutes: 1, periodInMinutes: 5 })
    })

    it("makes one at another interval than the chosen one again, as this computer's is once the number was changed on another", async () => {
        __resetStorage({ options: { interval: 5 } }, {})
        background.alarms.set(ALARM_NAME, { name: ALARM_NAME, periodInMinutes: 30, scheduledTime: 1234 })
        await restoreCheckAlarm()
        expect(background.alarms.get(ALARM_NAME)).toEqual({ name: ALARM_NAME, delayInMinutes: 1, periodInMinutes: 5 })
    })

    it.each([
        ['none is stored', {}],
        ["what's stored is no number of minutes", { options: { interval: 'often' } }],
        ['the storage fails', undefined],
    ])('keeps the one set while %s', async (_, sync) => {
        __resetStorage(sync || { options: { interval: 5 } }, {})
        if (!sync) vi.spyOn(browserMock.storage.sync, 'get').mockRejectedValue(new Error('no storage'))
        vi.spyOn(console, 'log').mockImplementation(() => {})
        const alarm = { name: ALARM_NAME, periodInMinutes: 30, scheduledTime: 1234 }
        background.alarms.set(ALARM_NAME, alarm)
        await restoreCheckAlarm()
        expect(background.alarms.get(ALARM_NAME)).toEqual(alarm)
    })

    it('makes a missing one at the interval the user chose, or the default without a good one', async () => {
        for (const [sync, period] of [
            [{ options: { interval: 7 } }, 7],
            [{ options: { interval: 0 } }, INTERVAL_DEFAULT],
            [{ options: { interval: 'often' } }, INTERVAL_DEFAULT],
            [{}, INTERVAL_DEFAULT],
        ]) {
            background.alarms.clear()
            __resetStorage(sync, {})
            await restoreCheckAlarm()
            expect(background.alarms.get(ALARM_NAME), JSON.stringify(sync)).toEqual({
                name: ALARM_NAME,
                delayInMinutes: 1,
                periodInMinutes: period,
            })
        }
    })
})
