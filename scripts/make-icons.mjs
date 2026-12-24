#!/usr/bin/env node
// Draws the extension's icons, src/icons/*.png, from the SVGs beside them.
//
//   yarn icons
//
// 16, 24 and 32 have drawings of their own, set on whole pixels to stay sharp
// in the toolbar. The rest come from icon.svg. 128 is the store's, and keeps
// 16px clear around 96px of artwork as the Chrome Web Store asks. So the pages
// and notifications use icon.svg and 96, which fill their square.

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { chromium } from '@playwright/test'

const ICONS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'icons')
const CLEAR = { 128: 16 }

const browser = await chromium.launch({ channel: 'chromium' })
for (const size of [16, 24, 32, 48, 96, 128]) {
    const own = path.join(ICONS, `${size}.svg`)
    const svg = fs.readFileSync(fs.existsSync(own) ? own : path.join(ICONS, 'icon.svg'), 'utf8')
    const clear = CLEAR[size] ?? 0
    const page = await browser.newPage({ viewport: { width: size, height: size } })
    await page.setContent(`<style>body{margin:${clear}px}svg{display:block;width:${size - 2 * clear}px}</style>${svg}`)
    await page.screenshot({ path: path.join(ICONS, `${size}.png`), omitBackground: true })
    await page.close()
}
await browser.close()
