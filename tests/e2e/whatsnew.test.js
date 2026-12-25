// E2E tests: the What's new page, which a release's card in the popup links to.
// What takes a real browser: its pictures come with the build, the one shown is
// in the page's own look and fits the window, turning copies on moves nothing, and
// the popup's link brings the releases since the last look. Its words are in
// tests/integration/whatsnew_page.test.js.
// Prerequisites: run `yarn build-chrome-dev` before running these tests.

import fs from 'fs'
import { test, expect } from './fixtures.js'
import { parseReleaseHistory } from '../../release-history.js'

const WIDE = { width: 1280, height: 900 }
const NARROW = { width: 400, height: 900 }

// The pictures on show, by file, each with how wide it is there
const shown = page =>
    page.evaluate(() =>
        [...document.querySelectorAll('picture img')]
            .filter(img => img.checkVisibility() && img.naturalWidth)
            .map(img => [img.currentSrc.split('/').pop(), img.clientWidth]),
    )

test.describe("What's new page", () => {
    test('has every picture it names in the build, at twice the size it shows', async ({ openPage }) => {
        const page = await openPage('whatsnew.html')
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
        const named = await page.evaluate(() =>
            Promise.all(
                [...document.querySelectorAll('picture > *')].map(async el => {
                    const image = new Image()
                    image.src = el.getAttribute('src') || el.getAttribute('srcset')
                    const there = await image.decode().then(
                        () => true,
                        () => false,
                    )
                    return {
                        file: image.src,
                        there,
                        scale: [image.width / el.getAttribute('width'), image.height / el.getAttribute('height')],
                    }
                }),
            ),
        )
        // Options in a wide window and a narrow one, and the popup, each light and dark
        expect(named).toHaveLength(6)
        for (const picture of named) expect(picture).toEqual({ file: picture.file, there: true, scale: [2, 2] })
    })

    test('has the releases since they last looked, from the popup, and the same when loaded again', async ({
        context,
        worker,
        openPage,
    }) => {
        const [installed, missed, seen] = parseReleaseHistory(fs.readFileSync('STORE_DESCRIPTION.txt', 'utf8')).map(
            release => release.version,
        )
        const lastLooked = () =>
            worker.evaluate(() => chrome.storage.local.get('dismissed_release_version').then(Object.values))
        // The install counts as a look, which this comes after
        await expect.poll(lastLooked).toEqual([installed])
        await worker.evaluate(
            seen => chrome.storage.local.set({ dismissed_release_version: seen, dismissed_archive_invite: true }),
            seen,
        )
        const popup = await openPage('popup.html')
        await expect(popup.getByText(`v${installed} released`)).toBeVisible()
        const opened = context.waitForEvent('page')
        await popup.getByRole('link', { name: "See what's new since you last looked" }).click()
        const page = await opened
        // With its notes alone, or told of in full
        const told = version => page.getByText(new RegExp(`^(New in )?version ${version.replaceAll('.', '\\.')}$`, 'i'))
        for (const again of [false, true]) {
            if (again) await page.reload()
            await expect(told(installed)).toBeVisible()
            await expect(told(missed)).toBeVisible()
            await expect(told(seen)).toHaveCount(0)
            await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
            // That was a look, so the popup's card is done
            await expect.poll(lastLooked).toEqual([installed])
        }
    })

    test("shows the pictures in the extension's own theme, whatever the system's", async ({ worker, openPage }) => {
        const page = await openPage('whatsnew.html')
        await page.setViewportSize(WIDE)
        for (const [theme, system, look] of [
            [undefined, 'light', 'light'],
            [undefined, 'dark', 'dark'],
            ['light', 'dark', 'light'],
            ['dark', 'light', 'dark'],
            ['auto', 'light', 'light'],
            ['auto', 'dark', 'dark'],
        ]) {
            await page.emulateMedia({ colorScheme: system })
            // Changed while the page is open, as from the popup's button
            if (theme) await worker.evaluate(ui_theme => chrome.storage.local.set({ ui_theme }), theme)
            await expect
                .poll(() => shown(page), { message: `${theme} over a ${system} system` })
                .toEqual([
                    [`options-${look}.webp`, 880],
                    [`popup-warning-${look}.webp`, 320],
                ])
        }
    })

    test('pictures the options page as a narrow window has it in one, at full size', async ({ worker, openPage }) => {
        await worker.evaluate(() => chrome.storage.local.set({ ui_theme: 'light' }))
        const page = await openPage('whatsnew.html')
        await page.setViewportSize(NARROW)
        await expect
            .poll(() => shown(page))
            .toEqual([
                ['options-narrow-light.webp', 366],
                ['popup-warning-light.webp', 320],
            ])
        // Nothing to scroll sideways
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(NARROW.width)
    })

    test('opens the options page in a tab of its own', async ({ context, openPage, extensionId }) => {
        const page = await openPage('whatsnew.html')
        const opened = context.waitForEvent('page')
        await page.getByRole('button', { name: 'Open Options' }).click()
        const options = await opened
        await expect(options.getByRole('heading', { name: 'Reveddit Real-Time options' })).toBeVisible()
        expect(options.url()).toBe(`chrome-extension://${extensionId}/src/options.html`)
        expect(page.url()).toContain('whatsnew.html')
    })

    for (const [name, size] of Object.entries({ wide: WIDE, narrow: NARROW }))
        test(`turns copies on and says so in the button's place, in a ${name} window`, async ({ worker, openPage }) => {
            const page = await openPage('whatsnew.html')
            // Loaded again at its size: made smaller while it's open, it takes a
            // moment to change to the picture a narrow window has, a taller one
            await page.setViewportSize(size)
            await page.reload()
            const button = page.getByRole('button', { name: 'Turn it on' })
            const said = page.getByText("✓ It's on.")
            await expect(button).toBeVisible()
            await expect(said).toBeHidden()
            // Where everything after the pictures is
            const places = () =>
                page.evaluate(() =>
                    [...document.querySelectorAll('h2, h3, p, a')].map(el => {
                        const { x, y, width, height } = el.getBoundingClientRect()
                        return [el.textContent, x, y + scrollY, width, height]
                    }),
                )
            const middleOf = locator =>
                locator.evaluate(el => {
                    const { y, height } = el.getBoundingClientRect()
                    return y + scrollY + height / 2
                })
            const before = await places()
            const pressed = await middleOf(button)
            await button.click()
            await expect(said).toBeVisible()
            await expect(button).toBeHidden()
            expect(await places()).toEqual(before)
            expect(Math.abs((await middleOf(said)) - pressed)).toBeLessThan(2)
            expect(await worker.evaluate(() => chrome.storage.local.get('personal_archive'))).toMatchObject({
                personal_archive: { on: true },
            })
            // Someone who has them on isn't asked
            await page.reload()
            await expect(page.getByRole('link', { name: 'version history' })).toBeVisible()
            await expect(page.getByText('Keep a private copy')).toHaveCount(0)
        })
})
