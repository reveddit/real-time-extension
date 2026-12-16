// The monitoring alarm, made again whenever the background starts without it
// (storage.ts restoreCheckAlarm). Chrome clears an extension's alarms when it
// updates it, a reload of a loaded build included. Only the install and the
// options page made the alarm, so checks waited for the watchdog, which needs
// the worker awake for 65 s: 16 minutes after the update to 0.0.5.28.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { __resetStorage } from '../mocks/webextension-polyfill.js'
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
