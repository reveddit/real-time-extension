#!/usr/bin/env node
// Takes the pictures on the What's new page (src/src/whatsnew.tsx) and saves
// them in src/whatsnew/, which webpack copies into every store's package.
//
//   node scripts/whatsnew-pictures.mjs
//
// It builds the extension, opens its What's new page in Chromium, and takes
// each picture named there, at twice the size given there, from the
// extension's own pages. So a picture's size is changed on the page, and a new
// picture needs its scene here. Build again afterwards to package them.
//
// extension-browser.mjs starts the extension, and sets its clock.

import fs from 'fs'
import path from 'path'
import { MINUTE, NOW, ROOT, withExtension } from './extension-browser.mjs'

const PICTURES = path.join(ROOT, 'src', 'whatsnew')
const MOST_KB = 100

// The first group of the options page, one of its settings just changed
const options = {
    page: 'options.html',
    status: { lastCheck: NOW / 1000, nextCheck: NOW + MINUTE },
    ready: async page => {
        await page.getByLabel('Locked', { exact: true }).selectOption('badge')
        await page.getByText('✓ Saved').waitFor()
    },
}
// Each picture's page, what the background says of its checks there, and what
// has to show first
const SCENES = {
    options,
    'options-narrow': options,
    // Checks stopped as nobody is signed in to Reddit, which is so here
    'popup-warning': {
        page: 'popup.html',
        status: { nextCheck: NOW + MINUTE, itemsCheckedAt: NOW - 12 * MINUTE, itemsFailingSince: NOW - 11 * MINUTE },
        ready: page => page.getByRole('button', { name: 'Check again' }).waitFor(),
    },
}

// A screenshot as WebP, in a page: Chromium's own encoder, as Playwright has
// none. Its lossless one, at quality 1, takes 5 times the room.
const toWebp = async png => {
    const image = new Image()
    image.src = `data:image/png;base64,${png}`
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    canvas.getContext('2d').drawImage(image, 0, 0)
    return canvas.toDataURL('image/webp', 0.85).split(',')[1]
}

await withExtension(async ({ worker, read, write, open }) => {
    const defaults = await read('sync', 'options')
    const version = await worker.evaluate(() => chrome.runtime.getManifest().version)

    const whatsNew = await open('whatsnew.html')
    await whatsNew.getByRole('heading', { level: 1 }).waitFor()
    const named = await whatsNew.evaluate(() =>
        [...document.querySelectorAll('img, source')]
            .map(element => ({
                file: element.getAttribute('src') || element.getAttribute('srcset'),
                width: Number(element.getAttribute('width')),
                height: Number(element.getAttribute('height')),
            }))
            .filter(({ file }) => file.startsWith('/whatsnew/')),
    )

    const taken = []
    for (const { file, width, height } of named) {
        const [, name, look] = /^\/whatsnew\/(.+)-(dark|light)\.webp$/.exec(file) || []
        const scene = SCENES[name]
        if (!scene) throw new Error(`No scene for ${file}`)
        await write('sync', { options: defaults })
        await write('local', {
            ui_theme: look,
            last_logged_in_user: 'plum_lantern',
            error_status: 'needs_user',
            personal_archive: { on: true },
            // The popup's card on this release, once closed
            dismissed_release_version: version,
        })
        const page = await open(scene.page, { width, height, status: scene.status })
        // Stopped, so "Saved" stays
        await page.clock.pauseAt(NOW + 1000)
        await scene.ready(page)
        const png = await page.screenshot({ animations: 'disabled' })
        await page.close()
        const webp = await whatsNew.evaluate(toWebp, png.toString('base64'))
        taken.push({ file: path.basename(file), size: `${width}x${height}`, bytes: Buffer.from(webp, 'base64') })
    }

    fs.rmSync(PICTURES, { recursive: true, force: true })
    fs.mkdirSync(PICTURES)
    for (const { file, size, bytes } of taken) {
        const kb = Math.round(bytes.length / 1024)
        fs.writeFileSync(path.join(PICTURES, file), bytes)
        console.log(`${file}  ${size} at 2x  ${kb} KB${kb > MOST_KB ? `, over ${MOST_KB} KB` : ''}`)
        if (kb > MOST_KB) process.exitCode = 1
    }
})
