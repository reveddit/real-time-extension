// Synced from the shared source (see shared.json): change it there, not here.
//
// A version in review at Chrome or Edge, which take no other until the review is
// over. That can take days, so an older one's can be canceled for this version, once
// it's built and right before its upload: with --cancel-review, or your yes at the
// terminal. Google does it at once, and Microsoft in 5 to 10 minutes. Firefox takes a
// version while another waits, so there's nothing to cancel there.
import { CANCEL_REVIEW, DRY_RUN, STUCK, c, getManifest, isInteractive, isOlder, logPublishEvent, prompt, stop } from './common.mjs'
import { STORE_NAMES } from './settings.mjs'
import * as chromeApi from './chrome-api.mjs'
import { atDashboard } from './listing.mjs'

// What tells each store's version in review (versionInReview) and ends the review
// (cancelReview): Google's API, and Edge's dashboard, as its API does neither
const REVIEWERS = {
    chrome: use => use(chromeApi),
    edge: (use, asks) => atDashboard('edge', use, asks),
}
const canTell = store => store in REVIEWERS
const cantTell = (store, error) =>
    console.log(c.yellow(`⚠ Can't tell whether ${STORE_NAMES[store]} has a version in review, which would stop this one there: ${error.message}`))

// Before anything's built: which of these stores have an older version in review, and
// whether you want it canceled. Answers with the stores to do that at (`cancel`), and
// the ones that have to `wait`. A dry run leaves it to each store's step to say, and
// with --cancel-review there's nothing to ask.
export async function checkReviews(stores) {
    const answers = { cancel: [], wait: [] }
    if (DRY_RUN || CANCEL_REVIEW) return answers
    const next = getManifest().version
    for (const store of stores.filter(canTell)) {
        let version
        try {
            version = await REVIEWERS[store](reviewer => reviewer.versionInReview(), false)
        } catch (error) {
            cantTell(store, error) // its step will show
            continue
        }
        if (!version || !isOlder(version)) continue
        console.log(c.yellow(`⚠ ${STORE_NAMES[store]} has ${version} in review, and won't take ${next} until that's over.`))
        const yes = isInteractive() && /^y(es)?$/i.test((await prompt(`Cancel that review, so ${next} takes its place? (y/N) > `)).trim())
        answers[yes ? 'cancel' : 'wait'].push(store)
    }
    return answers
}

// For a store's own script: whether to cancel a review there. Stops when one's in the
// way and stays.
export async function givesWay(store) {
    if (process.env.PUBLISH_ALL) return CANCEL_REVIEW // it has asked
    const { cancel, wait } = await checkReviews([store])
    if (wait.length) stop('Nothing was uploaded.', `Run this again once that's over, or with ${c.bold('--cancel-review')} to cancel it.`, 'another version is in review')
    return CANCEL_REVIEW || cancel.length > 0
}

// Right before the upload: cancels the review of an older version, if there still is
// one, and returns once it's over
export async function endReview(store) {
    const name = STORE_NAMES[store]
    let canceling = ''
    try {
        await REVIEWERS[store](async reviewer => {
            const version = await reviewer.versionInReview()
            if (!version) return
            if (!isOlder(version)) return console.log(c.yellow(`⚠ ${name} has ${version} in review. Only an older version's review gets canceled.`))
            canceling = version
            console.log('\n' + c.yellow(`Canceling ${name}'s review of ${version}${store === 'edge' ? ', which takes Microsoft 5 to 10 minutes' : ''}...`))
            await reviewer.cancelReview()
        })
    } catch (error) {
        if (!canceling) return cantTell(store, error) // the upload or the submit will
        stop(`${name}'s review of ${canceling} wasn't canceled: ${error.message}\nNothing was uploaded.`, 'Cancel it in the dashboard, then run this again.', 'review not canceled', STUCK)
    }
    if (!canceling) return
    logPublishEvent({ store, event: 'review canceled', note: `of ${canceling}` })
    console.log(c.green(`✔ ${name}'s review of ${canceling} is canceled`))
    process.on('exit', code => {
        if (code) console.error(c.yellow(`⚠ ${name} has no version in review now: ${canceling} was canceled, and ${getManifest().version} isn't there yet. Run this again to finish.`))
    })
}
