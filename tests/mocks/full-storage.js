// Local storage with room for only so many bytes, as Chrome and Edge have it at
// 10,485,760: each key and its value's JSON in UTF-8, over every key together. A
// refused write changes nothing, and one that still fits goes in (measured in
// Chromium 145 and 158, review-0607/verifiers/D.md). Call it in a test, whose end
// puts the usual one back.
import { vi } from 'vitest'
import browserMock, { __getLocalStorage } from './webextension-polyfill.js'

export const localBytes = (stored = __getLocalStorage()) =>
    Object.entries(stored).reduce((sum, [key, value]) => sum + Buffer.byteLength(key + JSON.stringify(value)), 0)

export const limitLocalStorage = bytes => {
    const { set } = browserMock.storage.local
    return vi.spyOn(browserMock.storage.local, 'set').mockImplementation(async items => {
        if (localBytes({ ...__getLocalStorage(), ...items }) > bytes) {
            throw new Error('Resource::kQuotaBytes quota exceeded')
        }
        return set(items)
    })
}
