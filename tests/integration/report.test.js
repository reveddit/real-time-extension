// "Report a problem": the form on feedback.reveddit.com, the details left for its
// page, and where Firefox asks about them first.

// Install chrome global BEFORE any source import
import '../mocks/chrome-api.js'

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import browser, { __getLocalStorage, __resetStorage } from 'webextension-polyfill'
import { REPORT_DETAILS, REPORT_FORM_URL } from '../../src/src/report'
import { reportProblem } from '../../src/src/popup-report'

const LOG = 'reveddit real-time diagnostic log\nabsent item verdict t1_abc123: removed'
const left = () => __getLocalStorage()[REPORT_DETAILS]
const fromOptions = () => reportProblem({ closeWindow: false })
let sent, opened, close, ask, allowed

beforeEach(() => {
    __resetStorage()
    sent = []
    opened = []
    close = vi.fn()
    ask = vi.fn(async () => true)
    allowed = vi.fn(async () => false)
    vi.stubGlobal('window', { close })
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 AppleWebKit/537.36 Chrome/145.0.0.0 Safari/537.36' })
    vi.spyOn(chrome.tabs, 'create').mockImplementation(({ url }) => void opened.push(url))
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    chrome.runtime.getManifest = () => ({ version: '0.0.6.5' })
    chrome.runtime.sendMessage = (message, answer) => {
        sent.push(message)
        answer({ text: LOG })
    }
    browser.permissions = { request: ask, contains: allowed }
})

describe('report a problem', () => {
    it('leaves the version, the browser and the log for the form, opens it and closes the popup', async () => {
        await reportProblem()
        expect(left()).toEqual({ v: '0.0.6.5', b: 'Chrome 145', l: LOG, h: false, t: 1_000_000 })
        // never the username, and no longer than the form takes
        expect(sent).toEqual([{ action: 'get-diag-log', includeUsername: false, hideIds: false, maxChars: 50000 }])
        expect(close).toHaveBeenCalled()
        expect([ask, allowed].map(({ mock }) => mock.calls)).toEqual([[], []])
    })

    // A browser keeps a link in its history, and may sync that before anything is sent
    it('has nothing in the link', async () => {
        await reportProblem()
        await reportProblem({ hideIds: true })
        expect(opened).toEqual(Array(2).fill('https://feedback.reveddit.com/report'))
    })

    it('says so when the log cannot be read, and opens the form all the same', async () => {
        for (const answer of [undefined, { error: 'no' }]) {
            chrome.runtime.sendMessage = (_, callback) => callback(answer)
            await reportProblem()
            expect(left()).toMatchObject({ v: '0.0.6.5', l: 'The extension could not read its log.' })
        }
        expect(opened).toHaveLength(2)
    })

    it('opens the form when the details cannot be left', async () => {
        vi.spyOn(browser.storage.local, 'set').mockRejectedValue(new Error('QUOTA_BYTES quota exceeded'))
        await reportProblem()
        expect(opened).toEqual([REPORT_FORM_URL])
        expect(close).toHaveBeenCalled()
    })

    describe('on Firefox', () => {
        const DATA = { data_collection: ['technicalAndInteraction'] }
        const refusesTheKey = method => () => {
            throw new Error(
                `Type error for parameter permissions (Unexpected property "data_collection") for permissions.${method}.`,
            )
        }
        beforeEach(() => {
            vi.stubGlobal('__BUILT_FOR__', 'firefox')
        })

        // On Windows its question is drawn under the open popup, and a popup closed
        // to answer it opened no form (Mozilla's bug 1798454)
        it.each([
            ['without a yes', async () => false],
            ['when the check fails', () => Promise.reject(new Error('An unexpected error occurred'))],
        ])('the popup asks nothing: %s it opens the options page, whose button asks', async (_, reply) => {
            allowed.mockImplementation(reply)
            await reportProblem()
            expect(allowed.mock.calls).toEqual([[DATA]])
            expect(opened).toEqual([chrome.runtime.getURL('src/options.html#troubleshooting')])
            expect(close).toHaveBeenCalledTimes(1)
            expect([ask.mock.calls, sent, left()]).toEqual([[], [], undefined])
        })

        it('the popup opens the form with the details once there is a yes', async () => {
            allowed.mockResolvedValue(true)
            await reportProblem()
            expect(left().l).toBe(LOG)
            expect(opened).toEqual([REPORT_FORM_URL])
            expect(close).toHaveBeenCalledTimes(1)
            expect(ask).not.toHaveBeenCalled()
        })

        it('the options page asks before anything waits, while the click counts, and reads the log only after a yes', async () => {
            let answer
            ask.mockReturnValue(new Promise(resolve => (answer = resolve)))
            const done = fromOptions()
            expect(ask.mock.calls).toEqual([[DATA]])
            await new Promise(resolve => setTimeout(resolve))
            expect([sent, opened]).toEqual([[], []])
            answer(true)
            await done
            expect(left().l).toBe(LOG)
            expect(opened).toEqual([REPORT_FORM_URL])
        })

        it.each([
            ['after a no', () => Promise.resolve(false)],
            ['when asking fails', () => Promise.reject(new Error('may only be called from a user input handler'))],
        ])('it leaves the form nothing %s, not even what an earlier report left', async (_, reply) => {
            await fromOptions()
            sent = []
            ask.mockImplementation(reply)
            await fromOptions()
            expect(left()).toBeNull()
            expect(sent).toEqual([])
            expect(opened).toEqual([REPORT_FORM_URL, REPORT_FORM_URL])
            expect(close).not.toHaveBeenCalled()
        })

        it('both leave the details on 109 to 139, which have nothing to ask', async () => {
            ask.mockImplementation(refusesTheKey('request'))
            allowed.mockImplementation(refusesTheKey('contains'))
            for (const report of [reportProblem, fromOptions]) {
                __resetStorage()
                await report()
                expect(left().l).toBe(LOG)
            }
            expect(opened).toEqual([REPORT_FORM_URL, REPORT_FORM_URL])
        })
    })
})

// The extension's script on a reveddit.com page
describe("the form's page", () => {
    const DETAILS = { v: '0.0.6.5', b: 'Chrome 145', l: LOG, h: false, t: 1_000_000 }
    const open = async url => {
        const listeners = []
        const page = {
            addEventListener: (type, listener) => void (type === 'message' && listeners.push(listener)),
            postMessage: (data, origin) => void page.posted.push([data, origin]),
            posted: [],
        }
        page.ask = ({ source = page, type = 'reveddit-report-request' } = {}) =>
            listeners.forEach(listener => listener({ source, data: { type } }))
        vi.stubGlobal('window', page)
        vi.stubGlobal('location', new URL(url))
        vi.stubGlobal('document', { documentElement: { setAttribute() {} } })
        vi.resetModules()
        await import('../../src/src/content-revddit-start')
        return page
    }
    const answer = details => [{ type: 'reveddit-report-response', details }, 'https://feedback.reveddit.com']

    it('gets the details left for it, and again once reloaded, or in a second form', async () => {
        __resetStorage({}, { [REPORT_DETAILS]: DETAILS })
        for (let i = 0; i < 2; i++) {
            const page = await open(REPORT_FORM_URL)
            expect(page.posted).toEqual([])
            page.ask()
            expect(page.posted).toEqual([answer(DETAILS)])
        }
        expect(sent).toEqual([])
    })

    it('is told there are none where the browser can’t read its storage', async () => {
        vi.spyOn(chrome.storage.local, 'get').mockImplementation((_, callback) => callback(undefined))
        const page = await open(REPORT_FORM_URL)
        page.ask()
        expect(page.posted).toEqual([answer(null)])
    })

    it.each([
        ['none were left', {}],
        ['Firefox got a no', { [REPORT_DETAILS]: null }],
    ])('is told so when %s', async (_, stored) => {
        __resetStorage({}, stored)
        const page = await open(REPORT_FORM_URL)
        page.ask()
        expect(page.posted).toEqual([answer(null)])
        expect(sent).toEqual([])
    })

    it.each([
        ['from more than 5 minutes ago', -5],
        ['from as far ahead, as after the clock was set back', 5],
    ])('gets none %s, which the background then forgets', async (_, minutes) => {
        __resetStorage({}, { [REPORT_DETAILS]: { ...DETAILS, t: 1_000_000 + minutes * 60 * 1000 } })
        const page = await open(REPORT_FORM_URL)
        page.ask()
        expect(page.posted).toEqual([answer(null)])
        expect(sent).toEqual([{ action: 'forget-report' }])
    })

    it('is the only one that gets them, and only when it asks itself', async () => {
        __resetStorage({}, { [REPORT_DETAILS]: DETAILS })
        for (const url of [
            'https://www.reveddit.com/report',
            'https://feedback.reveddit.com/uninstalled',
            'http://feedback.reveddit.com/report',
        ]) {
            const page = await open(url)
            page.ask()
            expect(page.posted).toEqual([])
        }
        const page = await open(REPORT_FORM_URL)
        page.ask({ source: {} })
        page.ask({ type: 'reveddit-bridge-request' })
        expect(page.posted).toEqual([])
        expect(sent).toEqual([])
    })
})

describe("GitHub's forms", () => {
    const read = name => readFileSync(new URL(`../../.github/ISSUE_TEMPLATE/${name}`, import.meta.url), 'utf8')

    it('have the fields the report form fills in, and ask for nothing else first', () => {
        const form = read('problem.yml')
        for (const id of ['what-happened', 'version', 'log']) expect(form).toMatch(new RegExp(`^\\s+id: ${id}$`, 'm'))
        // the log goes by the clipboard
        expect(form).toMatch(/already on your clipboard/)
        // only "What happened?" is required
        expect(form.match(/required: true/g)).toHaveLength(1)
    })

    it('lead to the private one', () => {
        expect(read('config.yml')).toContain(`url: ${REPORT_FORM_URL}\n`)
    })
})
