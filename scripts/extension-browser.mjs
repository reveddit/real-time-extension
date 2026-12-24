// Chromium with the extension in it, for the scripts that take pictures of its
// pages: the What's new page's (whatsnew-pictures.mjs) and the stores'
// (store-screenshots.mjs).
//
// The clock and what the pages say of the last check are set here, so the same
// code gives the same pictures on the same Mac (its font draws the words).
// Needs the Bash sandbox off (it launches a browser). No request leaves it.

import { execSync } from 'child_process'
import path from 'path'
import { fileURLToPath } from 'url'
import { chromium } from '@playwright/test'

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const BUILD = path.join(ROOT, 'dist-dev-chrome')

export const MINUTE = 60 * 1000
export const NOW = Date.parse('2026-12-21T14:14:30-05:00')

// Builds the extension, starts it, and closes the browser once take is done.
// take gets the browser, the extension's background (worker), read and write
// for its storage, and open for its pages, where status is what the background
// says of its checks.
export async function withExtension(take) {
    execSync('yarn build-chrome-dev', { cwd: ROOT, stdio: 'inherit' })

    const context = await chromium.launchPersistentContext('', {
        // As tests/e2e/fixtures.js starts it, and with no host to be found, as
        // Chromium asks Google's for things of its own
        channel: 'chromium',
        headless: true,
        args: [
            `--disable-extensions-except=${BUILD}`,
            `--load-extension=${BUILD}`,
            '--no-first-run',
            '--disable-gpu',
            '--host-resolver-rules=MAP * ~NOTFOUND',
        ],
        deviceScaleFactor: 2,
        locale: 'en-US',
        timezoneId: 'America/New_York',
    })
    try {
        await context.route(/^https?:\/\//, route => route.fulfill({ status: 404, body: '' }))
        const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
        const read = (area, key) => worker.evaluate(([a, k]) => chrome.storage[a].get(k).then(s => s[k]), [area, key])
        const write = (area, values) => worker.evaluate(([a, v]) => chrome.storage[a].set(v), [area, values])
        const open = async (file, { width = 1280, height = 800, status = {} } = {}) => {
            const page = await context.newPage()
            await page.setViewportSize({ width, height })
            await page.clock.install({ time: NOW })
            await page.addInitScript(answer => {
                const send = chrome.runtime.sendMessage.bind(chrome.runtime)
                chrome.runtime.sendMessage = (message, ...rest) =>
                    message.action === 'get-diag-status' ? rest.at(-1)(answer) : send(message, ...rest)
            }, status)
            await page.goto(`chrome-extension://${worker.url().split('/')[2]}/src/${file}`)
            return page
        }

        // The install writes the default options, then finds nobody signed in
        for (let tries = 0; (await read('local', 'error_status')) !== 'needs_user'; tries++) {
            if (tries === 200) throw new Error("The install didn't finish")
            await new Promise(resolve => setTimeout(resolve, 100))
        }
        await take({ context, worker, read, write, open })
    } finally {
        await context.close()
    }
}
