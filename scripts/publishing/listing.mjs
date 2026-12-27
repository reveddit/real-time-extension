// Synced from the shared source (see shared.json): change it there, not here.
//
// The step between a store's upload and its submit: the listing's description, video
// and pictures, and the privacy answers, which Chrome's and Edge's APIs can't set. The
// publishing Chrome puts them in and checks the store kept them. When it can't, this
// waits while you do, or, with nobody at a terminal, stops before the submit.
import fs from 'fs'
import path from 'path'
import {
    DESCRIPTION, ROOT, SETTINGS, c, copyToClipboard, descriptionChangedSince, getManifest, isInteractive, listingPictures,
    listingVideo, logPublishEvent, openUrl, prompt, readDescription, reportReview, requireEnv, stop, wouldStop,
} from './common.mjs'
import { STORE_NAMES } from './settings.mjs'
import { ChromeNotStarted, hasProfile, openForSignIn, openPublishingChrome } from './publishing-chrome.mjs'
import { SignInNeeded, dashboardName, formAnswers, openDashboard, privacyAnswers, privacyProblems, signInUrl } from './store-forms.mjs'

// What names the extension in each dashboard. AMO's API sets Firefox's listing.
const IDS = {
    chrome: { publisher: 'CHROME_DASHBOARD_ID', item: 'CHROME_EXTENSION_ID' },
    edge: { item: 'EDGE_PRODUCT_ID' },
}
export const hasForms = store => store in IDS

const NO_CHROME = "There is no publishing Chrome on this computer, the one that's signed in to the stores' dashboards."
const LOGIN = `Run ${c.bold('yarn publish:login')} and sign in, then run this again.`

// Trouble that's over once you've seen to it: a login, or a window that's in the way
const needsYou = error => error instanceof SignInNeeded || error instanceof ChromeNotStarted
const hintFor = error => (error instanceof SignInNeeded ? LOGIN : '')

function readPrivacyAnswers() {
    const file = SETTINGS.privacyFile
    if (!file) return []
    try {
        return privacyAnswers(fs.readFileSync(path.join(ROOT, file), 'utf8'))
    } catch (error) {
        return stop(`Can't read the privacy answers: ${error.message}`, '', 'no privacy file')
    }
}

// What a store's forms should hold, from the files
export const answersFor = store =>
    formAnswers(store, { description: readDescription() || '', video: listingVideo(store), answers: readPrivacyAnswers(), versionLine: SETTINGS.versionLine })

// Stop unless the files have what these stores' forms take: an answer to all they ask
// about this manifest, and a description that fits
export function assertAnswers(stores) {
    const problems = SETTINGS.privacyFile ? privacyProblems(readPrivacyAnswers(), getManifest(), SETTINGS.privacyFile) : []
    if (problems.length) stop(problems.join('\n'), '', 'privacy answers incomplete')
    try {
        stores.forEach(answersFor)
    } catch (error) {
        stop(error.message, '', "no description that fits the store's listing")
    }
}

// Runs `use(store, dashboard)` for each store, in one publishing Chrome that it
// starts and quits. Answers with { store, result } or { store, error } for each.
export async function eachDashboard(stores, use) {
    for (const store of stores) requireEnv(Object.values(IDS[store]))
    let chrome
    try {
        chrome = await openPublishingChrome()
    } catch (error) {
        return stores.map(store => ({ store, error }))
    }
    const answers = []
    for (const store of stores) {
        const ids = Object.fromEntries(Object.entries(IDS[store]).map(([id, name]) => [id, process.env[name]]))
        try {
            answers.push({ store, result: await use(store, openDashboard(chrome.page, store, ids)) })
        } catch (error) {
            answers.push({ store, error })
        }
    }
    await chrome.close()
    return answers
}

// Opens the publishing Chrome for you to sign in, and returns once you have
export async function signIn(stores) {
    console.log("\nOpening the publishing Chrome, a separate Chrome that's only for the stores' dashboards. In it:")
    console.log(`  - Sign in to ${stores.map(dashboardName).join(' and ')}, with the accounts that publish this extension and no others.`)
    console.log('  - If Chrome offers to sign in itself, choose "Use Chrome Without an Account".')
    if (stores.includes('edge')) {
        console.log('  - If Microsoft offers to keep you signed in, say yes. If it doesn\'t know your address, try "Sign-in options" there, such as GitHub.')
        console.log(`  - If Microsoft ends at an error, open ${signInUrl('edge')} again. You may be signed in already.`)
    }
    const { gone, quit } = openForSignIn(stores.map(signInUrl))
    if (isInteractive()) {
        const left = new AbortController()
        gone.then(() => left.abort())
        await prompt('\n' + c.bold('Press ENTER here once you have signed in > '), left.signal)
        await quit()
    } else {
        console.log('  - Then quit it (Cmd+Q).')
    }
    const error = await gone
    if (error) throw new Error(`The publishing Chrome didn't open: ${error}`)
}

// Offers to put right what needs you, for a list of { store, error }: true to try
// again. No is fine: the forms are pasted by hand then.
async function putRight(yours) {
    const signingIn = yours.some(({ error }) => error instanceof SignInNeeded)
    const answer = (await prompt(`\n${signingIn ? 'Sign in to it now' : 'Try again'}? (Y/n) > `)).trim().toLowerCase()
    if (answer && answer !== 'y') return false
    if (signingIn) await signIn(yours.map(({ store }) => store))
    return true
}

// Runs `use(dashboard)` at one store, and answers with what that does. When it `asks`,
// what needs you can be put right first. Any other trouble is thrown.
export async function atDashboard(store, use, asks = isInteractive()) {
    if (!hasProfile()) throw new SignInNeeded(NO_CHROME)
    for (;;) {
        const [{ result, error }] = await eachDashboard([store], (_, dashboard) => use(dashboard))
        if (!error) return result
        if (!asks || !needsYou(error)) throw error
        console.log(c.yellow(error.message))
        if (!(await putRight([{ store, error }]))) throw error
    }
}

// Before publish:all's checks, which can take a while: whether the steps of these
// stores will be able to fill in their forms
export async function checkDashboards(stores) {
    if (!stores.length) return
    assertAnswers(stores)
    if (!hasProfile()) {
        if (!isInteractive()) stop(NO_CHROME, LOGIN, 'no publishing Chrome')
        console.log(c.yellow(`⚠ ${NO_CHROME} You'll be asked to paste them: ${c.bold('yarn publish:login')} sets it up for the next time.\n`))
        return
    }
    for (;;) {
        console.log(c.yellow(`Checking the sign-in to ${stores.map(dashboardName).join(' and ')}...`))
        const failed = (await eachDashboard(stores, (store, dashboard) => dashboard.signedIn())).filter(({ error }) => error)
        if (!failed.length) {
            console.log(c.green('✔ Signed in\n'))
            return
        }
        const yours = failed.filter(({ error }) => needsYou(error))
        // One Chrome that didn't start is every store's trouble
        const why = [...new Set(failed.map(({ error }) => error.message))].join('\n')
        if (yours.length && !isInteractive()) stop(why, hintFor(yours[0].error), yours[0].error.message)
        console.log(c.yellow(why))
        if (yours.length && (await putRight(yours))) continue
        // Other trouble may pass. That store's step tries again, and fails alone if it hasn't.
        console.log(c.yellow(isInteractive() ? "⚠ You'll be asked to paste the forms this can't fill in.\n" : '⚠ The run goes on, and that step will try again.\n'))
        return
    }
}

// The package already uploaded was built from `commit`, and an extension that shows
// its release notes has that commit's note in it
function stopIfNoteChanged(store, commit) {
    if (!SETTINGS.showsReleaseNotes || !descriptionChangedSince(commit)) return
    stop(
        `${DESCRIPTION} changed since the package was built, and the extension shows its release notes, ` +
            `so the package uploaded to ${STORE_NAMES[store]} has the old note. Nothing was submitted.`,
        'Commit the change, then run it again: it builds and uploads the new note.',
        'description changed during the listing step',
    )
}

// Says how the stores' forms compare with the files, changing nothing, and what a
// publish would stop at. With `save` it puts the files' text and pictures in instead,
// and saves them as a draft. Answers with { store, error } for each: no error if it
// could read (and save) them all.
export async function reportForms(stores, save = false) {
    const answers = await eachDashboard(stores, async (store, dashboard) => {
        const pictures = listingPictures(store)
        if (save) return { boxes: [...(await dashboard.fill(answersFor(store))), ...(await dashboard.setPictures(pictures))], stops: [] }
        const { boxes, stops } = await dashboard.differences(answersFor(store))
        boxes.push(...(await dashboard.pictureDifferences(pictures)))
        return { boxes, stops, inReview: await dashboard.versionInReview().catch(() => null) }
    })
    for (const { store, result, error } of answers) {
        const name = dashboardName(store)
        if (error) {
            console.error(c.red(`✖ ${error.message}`))
            continue
        }
        const { boxes, stops, inReview } = result
        if (save && boxes.length) console.log(c.green(`✔ ${name}: saved ${boxes.join(', ')}`))
        else if (boxes.length) console.log(c.yellow(`⚠ ${name}: signed in, and these differ from the files: ${boxes.join(', ')}`))
        else if (!stops.length) console.log(c.green(`✔ ${name}: signed in, and its forms are as in the files`))
        for (const why of stops) wouldStop(why, store)
        if (inReview) reportReview(store, inReview)
        if (inReview === null) console.log(c.yellow(`⚠ ${name} didn't show whether a version is in review, which would stop a publish.`))
    }
    return answers
}

// A dry run's listing step: what a publish would find in the store's forms
export async function compareListing(store) {
    if (!hasProfile()) console.log(c.yellow(`⚠ ${NO_CHROME}`))
    const error = hasProfile() ? (await reportForms([store]))[0].error : new SignInNeeded(NO_CHROME)
    if (!error) return
    if (!isInteractive()) stop(`${STORE_NAMES[store]}'s forms can't be filled in.`, hintFor(error))
    console.log(c.yellow('⚠ A publish would wait here while you paste them.'))
    process.exitCode = 1
}

// Has the publishing Chrome fill in the store's forms, until they hold the files' text
async function fillForms(store) {
    for (;;) {
        assertAnswers([store]) // again, as the files can have changed since the run began
        const answers = answersFor(store)
        const changed = await atDashboard(store, dashboard => dashboard.fill(answers))
        if (changed.length) logPublishEvent({ store, event: 'forms saved', forms: changed })
        console.log(c.green(changed.length ? `✔ Filled in and saved: ${changed.join(', ')}` : "✔ The forms already have the files' text"))
        if (JSON.stringify(answersFor(store)) === JSON.stringify(answers)) return
        console.log(c.yellow('The files changed while their text was going in, so it goes in again...'))
    }
}

// The same for the pictures shared.json names
async function fillPictures(store) {
    const pictures = listingPictures(store)
    if (!pictures.length) return
    const changed = await atDashboard(store, dashboard => dashboard.setPictures(pictures))
    if (changed.length) logPublishEvent({ store, event: 'pictures saved', note: changed.join(', ') })
    console.log(c.green(changed.length ? `✔ Put in and saved: ${changed.join(', ')}` : "✔ The listing already has the files' pictures"))
}

// The step itself. `url` is the dashboard's page to paste into, `explain` lines say
// what the API can't do, `save` how to keep the edit for the submission, and `enter`
// is the prompt.
export async function setListing({ store, commit, url, explain, save, enter }) {
    let hasText = false
    try {
        await fillForms(store)
        hasText = true
        await fillPictures(store)
        return stopIfNoteChanged(store, commit)
    } catch (error) {
        if (!isInteractive()) stop(`${error.message} Nothing was submitted.`, hintFor(error), `the store's forms weren't filled in: ${error.message}`)
        console.log(c.yellow(`⚠ ${error.message}`))
    }
    if (!hasText) {
        const video = listingVideo(store)
        for (const line of explain) console.log(line)
        if (video) console.log(`Put this in there too, as the listing's video: ${video}`)
    }
    const pictures = listingPictures(store).flatMap(({ name, files }) => files.map(({ file }) => `  - ${name}: ${file}`))
    if (pictures.length) console.log(['Put these pictures in there too, where it has others:', ...pictures].join('\n'))
    await pauseForListing({ store, commit, url, save, hasText, enter: hasText ? 'Press ENTER once the pictures are saved > ' : enter })
}

// The description, as much of it as the store takes, goes to the clipboard unless it's
// in already, the dashboard opens, and this waits for ENTER. A description edited during
// the pause (a reworded note, say) is copied again, so the listing gets the new text.
async function pauseForListing({ store, commit, url, save, hasText, enter }) {
    const toPaste = () => answersFor(store).description[0].text
    let description = toPaste()
    if (!hasText) copyToClipboard(description, 'Description')
    console.log(c.magenta('📋 Dashboard: ') + url)
    openUrl(url)
    console.log(save)
    for (;;) {
        await prompt('\n' + c.bold(enter))
        stopIfNoteChanged(store, commit)
        const now = toPaste()
        if (now === description) return
        console.log(c.yellow(`${DESCRIPTION} changed since it was copied.`))
        copyToClipboard(now, 'The new description')
        description = now
    }
}
