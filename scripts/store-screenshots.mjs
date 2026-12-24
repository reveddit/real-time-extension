#!/usr/bin/env node
// Takes the stores' screenshots, graphics/shot-*.png, from the extension's own
// pages, with made-up accounts and comments in them.
//
//   yarn screenshots
//
// It builds the extension, takes each page in SHOTS in Chromium, and sets it
// beside its headline in graphics/shot.html, in the look of the promo tiles.
// What's drawn there, not taken, is the toolbar and the notification around
// the popup. A publish puts the files shared.json names on the stores' pages.
//
// They show the extension alone, never reveddit.com: its user pages are no
// longer the main thing (the user, 12-24).
//
// extension-browser.mjs starts the extension, and sets its clock.

import path from 'path'
import { pathToFileURL } from 'url'
import { MINUTE, NOW, ROOT, withExtension } from './extension-browser.mjs'

const GRAPHICS = path.join(ROOT, 'graphics')
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

// The account, and what was noticed of its comments: change is a change's type
// (common.ts), and each time how long ago it was
const ME = 'plum_lantern'
const REMOVED = 1
const LOCKED = 3
const MINE = [
    {
        id: 't1_aa1',
        change: REMOVED,
        noticed: 3 * MINUTE,
        written: 2 * HOUR + 10 * MINUTE,
        community: 'BackyardGrowers',
        text: 'Skip the fertilizer the first year. My tomatoes only took off once I tested the soil and added compost.',
    },
    {
        id: 't1_aa2',
        change: REMOVED,
        noticed: 26 * HOUR,
        written: 28 * HOUR,
        community: 'CityTransitTalk',
        text: 'The new schedule drops two evening buses. Riders should have been asked first.',
    },
    {
        id: 't1_aa3',
        change: LOCKED,
        noticed: 3 * DAY,
        written: 5 * DAY,
        community: 'PhoneRepairHelp',
        text: 'Same model here, and the battery still lasts a full day after three years.',
    },
]

// A thread the account read, as its copies are kept (archive-store.ts), one of
// its comments removed since
const THREAD = 't3_th1'
const copy = (id, author, score, written, html, more) => ({
    id,
    author,
    score,
    created: NOW - written,
    html,
    subreddit: 'BackyardGrowers',
    readAt: NOW - 5 * HOUR,
    ...more,
})
const COPIES = {
    posts: [
        copy(THREAD, 'sunny_side_plot', 42, 9 * HOUR, '', {
            title: 'Best places for native plants?',
        }),
    ],
    comments: [
        copy('t1_cb1', 'north_fern_ok', 31, 8 * HOUR, '<p>The one on Mill Road has a good list.</p>', {
            post: THREAD,
            parent: THREAD,
        }),
        copy('t1_cb2', 'tin_kettle_tam', 14, 7 * HOUR, '<p>It closed last spring. Call before you drive out.</p>', {
            post: THREAD,
            parent: 't1_cb1',
            removedAt: NOW - 40 * MINUTE,
            how: 'thread',
        }),
        copy('t1_cb3', 'mapleandrain', 6, 6 * HOUR, '<p>Thanks, that saved me the trip.</p>', {
            post: THREAD,
            parent: 't1_cb2',
        }),
    ],
}

// Each screenshot's file, headline and line, the page beside them, what has to
// be stored for it, and what has to be done or show there first
const SHOTS = [
    {
        file: 'shot-1-popup.png',
        title: 'Know when your posts and comments are removed',
        text: 'You get a notification, and a count on the icon.',
        page: 'popup.html',
        width: 320,
        ready: async page => {
            await page.getByText(ME).waitFor()
            await page.evaluate(() => chrome.runtime.sendMessage({ action: 'update-badge' }))
            await page.waitForFunction(async () => /^\d+$/.test(await chrome.action.getBadgeText({})))
        },
    },
    {
        file: 'shot-2-history.png',
        title: 'See what was removed, and what it said',
        text: 'History lists them, newest first.',
        page: 'history.html',
        // By a key, which leaves no pointer over the page
        ready: page => page.getByRole('button', { name: 'Got it' }).press('Enter'),
    },
    {
        file: 'shot-3-thread.png',
        title: 'Keep what you read, even if it’s removed later',
        text: 'Optional. The copies stay in your browser.',
        page: 'removals.html',
        local: { personal_archive: { on: true } },
        ready: async page => {
            // Opening it made the store its copies go in
            await page.getByText('None yet.').waitFor()
            await page.evaluate(keep, COPIES)
            await page.goto(`${page.url()}?thread=${THREAD}&at=${COPIES.comments[1].id}`)
            await page.getByText('Found removed').waitFor()
        },
    },
    {
        file: 'shot-4-options.png',
        title: 'Choose what you hear about',
        text: 'A notification, a count on the icon, or nothing.',
        page: 'options.html',
        // Its menu is at its left from 761px up (options-shared.tsx NARROW)
        width: 768,
        ready: page => page.getByLabel('Locked', { exact: true }).waitFor(),
    },
]

// In a page of the extension: puts the copies in their store
const keep = async copies => {
    const done = request =>
        new Promise((resolve, reject) => {
            request.onsuccess = request.oncomplete = () => resolve(request.result)
            request.onerror = () => reject(request.error)
        })
    const db = await done(indexedDB.open('personal-archive'))
    const writing = db.transaction(Object.keys(copies), 'readwrite')
    for (const [store, records] of Object.entries(copies)) {
        for (const record of records) writing.objectStore(store).put(record)
    }
    await done(writing)
    db.close()
}

// In a page of the extension: what to take of it, from its title down, or all
// of the popup, which has none
const cut = () => {
    const y = document.querySelector('h1')?.getBoundingClientRect().top ?? 0
    return { x: 0, y, width: innerWidth, height: Math.min(innerHeight, document.body.offsetHeight) - y }
}

// In graphics/shot.html: sets one screenshot
const lay = async ({ name, title, text, notice, picture, count, color }) => {
    const put = (selector, words) => (document.querySelector(selector).textContent = words)
    document.body.className = name
    put('h1', title)
    put('p', text)
    put('.notice span', notice)
    put('.count', count)
    document.querySelector('.count').style.background = `rgb(${color.slice(0, 3)})`
    const image = document.querySelector('.page img')
    image.src = `data:image/png;base64,${picture}`
    await Promise.all([image.decode(), document.fonts.load('700 1em Inter')])
}

await withExtension(async ({ context, worker, read, write, open }) => {
    // No more checks: each would find nobody signed in, and warn of it
    await worker.evaluate(() => Promise.all([chrome.alarms.clearAll(), chrome.storage.local.remove('error_status')]))
    const seconds = ago => (NOW - ago) / 1000
    const byId = (comments, stored) => Object.fromEntries(comments.map(comment => [comment.id, stored(comment)]))
    await write('sync', {
        options: {
            ...(await read('sync', 'options')),
            lock_status: { track: true, notify: false },
            collapse_status: { track: false, notify: false },
        },
        user_subscriptions: { [ME]: true },
        other_subscriptions: { t3_ff1: { t: 0 }, t3_ff2: { t: 0 }, t1_ff3: { t: 0 } },
        [`changes_u_${ME}`]: MINE.map(c => ({ i: c.id, o: seconds(c.noticed), g: c.change, n: null })),
        [`removed_u_${ME}`]: byId(
            MINE.filter(c => c.change === REMOVED),
            c => ({ c: seconds(c.written), u: true }),
        ),
    })
    await write('local', {
        ui_theme: 'light',
        last_logged_in_user: ME,
        [`items_u_${ME}`]: byId(MINE, c => ({
            t: c.text,
            o: seconds(c.noticed),
            c: seconds(c.written),
            p: 't3_pp1',
            s: c.community,
        })),
        // The popup's cards, once closed
        dismissed_release_version: await worker.evaluate(() => chrome.runtime.getManifest().version),
        dismissed_archive_invite: true,
    })

    for (const { file, title, text, page: from, width = 500, local = {}, ready } of SHOTS) {
        await write('local', local)
        // High enough that no page scrolls to what's asked for in it
        const page = await open(from, {
            width,
            height: 900,
            status: { lastCheck: NOW / 1000, nextCheck: NOW + MINUTE },
        })
        await ready(page)
        const png = await page.screenshot({ animations: 'disabled', clip: await page.evaluate(cut) })
        await page.close()

        // Opened again for each: one that drew another before differs by a shade here and there
        const layout = await context.newPage()
        await layout.setViewportSize({ width: 1280, height: 800 })
        await layout.goto(pathToFileURL(path.join(GRAPHICS, 'shot.html')).href)
        await layout.evaluate(lay, {
            name: path.parse(from).name,
            title,
            text,
            // As monitoring.ts words it
            notice: `Your comment in r/${MINE[0].community} was removed.`,
            picture: png.toString('base64'),
            count: await worker.evaluate(() => chrome.action.getBadgeText({})),
            color: await worker.evaluate(() => chrome.action.getBadgeBackgroundColor({})),
        })
        await layout.screenshot({ path: path.join(GRAPHICS, file), scale: 'css' })
        await layout.close()
        console.log(file)
    }
})
