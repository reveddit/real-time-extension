#!/usr/bin/env node
// Takes the stores' screenshots, graphics/shot-*.png, from the extension's own
// pages, with made-up accounts and comments in them.
//
//   yarn screenshots
//
// It builds the extension, takes each page in SHOTS in Chromium, and sets it
// beside its headline in graphics/shot.html, in the look of the promo tiles
// and the demo video on reveddit.com. What's drawn there, not taken, is the
// toolbar and the notification around the popup, and a thread on Reddit with a
// saved copy in it. A publish puts the files shared.json names on the stores'
// pages.
//
// They show the extension alone, never reveddit.com: its user pages are no
// longer the main thing (the user, 12-24). Their words are the ones people use
// in the answers to why they uninstalled it: many had wanted to "see other
// people's" removed comments (the user, 12-26). They say "removed", as the
// extension doesn't show what people delete themselves.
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

// Other people's comments the account read, as their copies are kept
// (archive-store.ts), all removed since. The first one is in the drawn thread
// on Reddit too (shot.html)
const THREADS = {
    t3_th1: ['CityTransitTalk', 'New bus schedule starts Monday'],
    t3_th2: ['BackyardGrowers', 'Best places for native plants?'],
    t3_th3: ['PhoneRepairHelp', 'Is the battery recall worth it?'],
}
const copy = (id, author, score, written, post, html, found) => ({
    id,
    author,
    score,
    created: NOW - written,
    html: `<p>${html}</p>`,
    subreddit: THREADS[post][0],
    readAt: NOW - 5 * HOUR,
    post,
    parent: post,
    removedAt: NOW - found,
    how: 'thread',
})
const COPIES = {
    threads: Object.entries(THREADS).map(([post, [, title]]) => ({ post, title, lastVisit: NOW - 5 * HOUR })),
    comments: [
        copy(
            't1_cb1',
            'route_nine_rider',
            57,
            10 * HOUR,
            't3_th1',
            'The 14, after 9 PM. It’s on page 3 of the plan.',
            40 * MINUTE,
        ),
        copy(
            't1_cb2',
            'tin_kettle_tam',
            14,
            7 * HOUR,
            't3_th2',
            'It closed last spring. Call before you drive out.',
            3 * HOUR,
        ),
        copy(
            't1_cb3',
            'solder_and_tea',
            88,
            28 * HOUR,
            't3_th3',
            'It covers the older model too. Check the number under the base.',
            4 * HOUR,
        ),
    ],
}

// Each screenshot's file, headline and line, the page beside them, what has to
// be stored for it, what has to be done or show there first, and where on it
// the picture starts. Chrome's store shows two at a time, so the first two are
// what everyone sees, and takes five at most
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
        notice: ['reveddit real-time', `Your comment in r/${MINE[0].community} was removed.`], // as monitoring.ts words it
    },
    {
        file: 'shot-2-reddit.png',
        title: 'See other people’s removed comments',
        text: 'Turn on copies, and it saves what you read. If it’s removed later, you still see it.',
        name: 'reddit',
        notice: ['What everyone else sees', 'Comment removed by moderator'],
    },
    {
        file: 'shot-3-list.png',
        title: 'Find them all in one list',
        text: 'Removed comments you read, newest first or by subreddit.',
        page: 'removals.html',
        local: { personal_archive: { on: true } },
        ready: async page => {
            // Opening it made the store its copies go in
            await page.getByText('None yet.').waitFor()
            await page.evaluate(keep, COPIES)
            await page.reload()
            await page.getByText(COPIES.comments[0].author).first().waitFor()
        },
        from: 'Newest found first',
    },
    {
        file: 'shot-4-history.png',
        title: 'See your own removed comments, and what they said',
        text: 'History lists every change, newest first.',
        page: 'history.html',
        // By a key, which leaves no pointer over the page
        ready: page => page.getByRole('button', { name: 'Got it' }).press('Enter'),
    },
    {
        file: 'shot-5-options.png',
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

// In a page of the extension: what to take of it, from its title or the given
// heading down, or all of the popup, which has none
const cut = from => {
    const headings = [...document.querySelectorAll('h1, h2, h3')]
    const top = from
        ? headings.find(h => h.textContent.trim().toLowerCase() === from.toLowerCase())
        : headings.find(h => h.tagName === 'H1')
    const y = top?.getBoundingClientRect().top ?? 0
    return { x: 0, y, width: innerWidth, height: Math.min(innerHeight, document.body.offsetHeight) - y }
}

// In graphics/shot.html: sets one screenshot
const lay = async ({ name, title, text, notice, picture, count, color }) => {
    const put = (selector, words) => (document.querySelector(selector).textContent = words)
    document.body.className = name
    put('h1', title)
    put('p', text)
    put('.notice b', notice?.[0])
    put('.notice .says', notice?.[1])
    put('.count', count)
    document.querySelector('.count').style.background = `rgb(${color.slice(0, 3)})`
    await document.fonts.load('700 1em Inter')
    if (!picture) return
    const image = document.querySelector('.page img')
    image.src = `data:image/png;base64,${picture}`
    await image.decode()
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

    for (const { file, title, text, notice, name, page: at, width = 500, local = {}, ready, from } of SHOTS) {
        let picture
        if (at) {
            await write('local', local)
            // High enough that no page scrolls to what's asked for in it
            const page = await open(at, {
                width,
                height: 1500,
                status: { lastCheck: NOW / 1000, nextCheck: NOW + MINUTE },
            })
            await ready(page)
            const png = await page.screenshot({ animations: 'disabled', clip: await page.evaluate(cut, from) })
            picture = png.toString('base64')
            await page.close()
        }

        // Opened again for each: one that drew another before differs by a shade here and there
        const layout = await context.newPage()
        await layout.setViewportSize({ width: 1280, height: 800 })
        await layout.goto(pathToFileURL(path.join(GRAPHICS, 'shot.html')).href)
        await layout.evaluate(lay, {
            name: name || path.parse(at).name,
            title,
            text,
            notice,
            picture,
            count: await worker.evaluate(() => chrome.action.getBadgeText({})),
            color: await worker.evaluate(() => chrome.action.getBadgeBackgroundColor({})),
        })
        await layout.screenshot({ path: path.join(GRAPHICS, file), scale: 'css' })
        await layout.close()
        console.log(file)
    }
})
