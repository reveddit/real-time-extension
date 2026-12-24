// Synced from the shared source (see shared.json): change it there, not here.
//
// Chrome Web Store: upload chrome.zip, put STORE_DESCRIPTION.txt and the privacy
// answers (when shared.json names a privacy file) in the dashboard (listing.mjs,
// since the API can't), then submit for review. `--cancel-review` cancels an older
// version's review first (reviews.mjs), and `--dry-run` stops before the upload.
import fs from 'fs'
import {
    ARTIFACTS, DRY_RUN, SETTINGS, c, getManifest, assertArgs, assertPublishable, assertSettings, assertStore, assertVersionInDescription,
    startRun, stop, buildFresh, markPublished,
} from './common.mjs'
import { checkToken, describeItem, submitForReview, uploadPackage } from './chrome-api.mjs'
import { assertAnswers, compareListing, setListing } from './listing.mjs'
import { endReview, givesWay } from './reviews.mjs'

// The item's edit page in your own browser: /u/<n>/ picks the Google account there
// that publishes it
function dashboardUrl() {
    const user = SETTINGS.chromeDashboardUser === null ? '' : `u/${SETTINGS.chromeDashboardUser}/`
    return `https://chrome.google.com/${user}webstore/devconsole/${process.env.CHROME_DASHBOARD_ID}/${process.env.CHROME_EXTENSION_ID}/edit`
}

async function uploadAndSubmit(commit) {
    console.log('\n' + c.yellow('[1/3] Uploading chrome.zip...'))
    // Kept for the GitHub release once the store takes it
    const zip = fs.readFileSync(ARTIFACTS.chrome)
    await uploadPackage(zip)
    console.log(c.green('✔ Uploaded'))

    const privacy = SETTINGS.privacyFile
    console.log('\n' + c.yellow(privacy ? '[2/3] Store listing description and privacy...' : '[2/3] Store listing description...'))
    await setListing({
        store: 'chrome',
        commit,
        url: dashboardUrl(),
        explain: privacy
            ? [
                  'The Chrome Web Store API sets neither the listing text nor the Privacy tab: do both in the dashboard.',
                  `A permission new in this version gets its justification field only now, with the upload: paste it from ${privacy}.`,
              ]
            : ["The Chrome Web Store API can't set the listing text: paste it in the dashboard."],
        // The submit below takes the saved draft, so an edit not yet saved is left
        // out, and a submission from the dashboard locks the item until its review ends
        save: 'Click Save draft there, not Submit for review: the next step submits the upload and the saved listing together.',
        enter: privacy
            ? 'Press ENTER once the listing description and the Privacy tab are saved > '
            : 'Press ENTER once the listing is saved > ',
    })

    console.log('\n' + c.yellow('[3/3] Submitting for review...'))
    for (const warning of await submitForReview()) console.warn(c.yellow(`⚠ Google says: ${warning}`))
    console.log(c.green("✔ Submitted for review. It goes live once the review clears; until then the dashboard won't take another submission."))
    markPublished('chrome', commit, zip)
}

async function main() {
    assertArgs(['--cancel-review'])
    startRun('chrome')
    assertStore('chrome')
    assertSettings(['chrome'])
    const version = getManifest().version
    assertVersionInDescription(version)
    assertAnswers(['chrome'])
    console.log(c.cyan(`🚀 Chrome publish flow for v${version}`))

    // Before the build, so a login that ran out, or a review in the way, is found while
    // you're here
    assertPublishable()
    await checkToken()
    const cancels = await givesWay('chrome')

    // Always upload a freshly built chrome.zip: a stale one could be from an older commit
    const commit = await buildFresh('chrome')
    if (!DRY_RUN) {
        if (cancels) await endReview('chrome')
        return uploadAndSubmit(commit)
    }
    await describeItem()
    await compareListing('chrome')
}

main().catch(e => stop(`Chrome publish failed: ${e.message || e}`, '', String(e.message || e).slice(0, 200)))
