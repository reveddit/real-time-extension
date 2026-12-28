// What's up from the moment a second account connects until a check gets through:
// SECOND_ACCOUNT_NEW (viewer.ts), in place of the warning it was connected for. No
// screen may say that the checks go on while they read nothing, whether that
// account is refused too or is disconnected again.
import '../mocks/chrome-api.js'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import browserMock, { __getLocalStorage } from '../mocks/webextension-polyfill.js'
import { checkAt, commentOf, DAY, refuse, setUp, tearDown, USER } from '../mocks/backup-checks.js'
import { cookie, fill } from '../mocks/cookies.js'
import { haveChecksStopped } from '../../src/src/lookup-status'
import { disconnectViewer, finishViewerConnect, SECOND_ACCOUNT_NEW, startViewerConnect } from '../../src/src/viewer'

const local = () => __getLocalStorage()
const warning = () => local().error_status
// What the popup, Options and History go by
const stopped = () => haveChecksStopped(warning() || '', local().own_items_check)
const connect = async name => {
    expect(await startViewerConnect(USER)).toEqual({ ok: true })
    fill([cookie('reddit_session', `S-${name}`)])
    await finishViewerConnect(async () => name)
}

let minute
const checks = async n => {
    const seen = []
    for (let i = 0; i < n; i++) {
        await checkAt(minute++)
        seen.push(stopped())
    }
    return seen
}
beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    browserMock.tabs.create = async () => ({ id: 42 })
    browserMock.tabs.update = async () => ({})
    browserMock.tabs.get = async id => ({ id })
    await setUp({ comments: T0 => [commentOf('t1_c0a1', T0 - DAY)] })
    minute = 0
    // Reddit answers the person themselves alone, so nothing is checked
    refuse(kind => /^(public|viewer):/.test(kind))
    await checks(6)
    expect(warning()).toBe('public_view_unavailable')
})
afterEach(() => {
    vi.useRealTimers()
    tearDown()
    for (const name of ['create', 'update', 'get']) delete browserMock.tabs[name]
})

describe('a second account connected because nothing was checked', () => {
    it('is said not to have checked yet, until a check gets through', async () => {
        await connect('bob')
        expect([warning(), stopped()]).toEqual([SECOND_ACCOUNT_NEW, true])
        refuse(() => false)
        await checks(2)
        expect([warning(), stopped()]).toEqual([undefined, false])
    })

    it('has no screen say the checks go on while Reddit refuses it too, till its own warning says so', async () => {
        await connect('carol')
        expect(await checks(4)).toEqual([true, true, true, true])
        expect(warning()).toBe(SECOND_ACCOUNT_NEW)
        await checks(1)
        expect(warning()).toBe('viewer_unavailable')
    })

    it.each([
        ['at once', 0],
        ['after two checks', 2],
    ])('leaves a warning up where it is disconnected again %s, and so does the next one', async (_, before) => {
        await connect('carol')
        await checks(before)
        await disconnectViewer()
        expect([warning(), stopped()]).toEqual(['checks_failing', true])
        expect(await checks(4)).toEqual([true, true, true, true])
        await connect('bob')
        expect([warning(), stopped()]).toEqual([SECOND_ACCOUNT_NEW, true])
        refuse(() => false)
        await checks(2)
        expect(warning()).toBeUndefined()
    })
})
