#!/usr/bin/env node
// Draws the extension's icons, src/icons/*.png, from the SVGs beside them, and
// the stores' logo and promo tiles, graphics/*.png.
//
//   yarn icons
//
// 16, 24 and 32 have drawings of their own, set on whole pixels to stay sharp
// in the toolbar. The rest come from icon.svg. 128 is the store's, and keeps
// 16px clear around 96px of artwork as the Chrome Web Store asks. So the pages
// and notifications use icon.svg and 96, which fill their square.
//
// The tiles' letters are in the site's font, which comes from Google Fonts as
// it does there.

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { chromium } from '@playwright/test'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const ICONS = path.join(ROOT, 'src', 'icons')
const GRAPHICS = path.join(ROOT, 'graphics')
const CLEAR = { 128: 16 }
const FONT = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@600;700&display=block">'

const browser = await chromium.launch({ channel: 'chromium' })
async function draw(from, to, [width, height], { clear = 0, font = '' } = {}) {
    const page = await browser.newPage({ viewport: { width, height } })
    const style = `<style>body{margin:${clear}px}svg{display:block;width:${width - 2 * clear}px}</style>`
    await page.setContent(font + style + fs.readFileSync(from, 'utf8'), { waitUntil: 'networkidle' })
    if (font && !(await page.evaluate(() => [...document.fonts].some(f => f.status === 'loaded')))) {
        throw new Error(`The font for ${path.basename(to)} didn't load.`)
    }
    await page.screenshot({ path: to, omitBackground: !font })
    await page.close()
}

const icon = path.join(ICONS, 'icon.svg')
for (const size of [16, 24, 32, 48, 96, 128]) {
    const own = path.join(ICONS, `${size}.svg`)
    await draw(fs.existsSync(own) ? own : icon, path.join(ICONS, `${size}.png`), [size, size], { clear: CLEAR[size] })
}
await draw(icon, path.join(GRAPHICS, 'logo-300.png'), [300, 300])
for (const size of [
    [440, 280],
    [1400, 560],
]) {
    const tile = path.join(GRAPHICS, `tile-${size.join('x')}`)
    await draw(`${tile}.svg`, `${tile}.png`, size, { font: FONT })
}
await browser.close()
