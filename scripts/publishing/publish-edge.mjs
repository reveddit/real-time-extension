// Synced from the shared source (see shared.json): change it there, not here.
//
// Edge Add-ons: upload edge.zip, put STORE_DESCRIPTION.txt and the privacy answers in
// Partner Center (listing.mjs, since the API can't), then submit for certification.
// The Edge Add-ons API (v1.1, API key) through fetch. `--cancel-review` cancels an older
// version's review first (reviews.mjs), and `--dry-run` stops before the upload.
import fs from 'fs'
import {
    ARTIFACTS, DRY_RUN, RENEW_EDGE_KEY, SETTINGS, STUCK, c, getManifest, assertArgs, assertPublishable, assertSettings, assertStore,
    assertVersionInDescription, startRun, stop, buildFresh, markPublished,
} from './common.mjs'
import { assertAnswers, compareListing, setListing } from './listing.mjs'
import { endReview, givesWay } from './reviews.mjs'

const API_BASE = 'https://api.addons.microsoftedge.microsoft.com/v1/products'
// Edge answers an upload or a submit with 202 and an operation id in the Location
// header, then works on it: the submit can still fail (a submission already in
// review, no changes, a validation error), so each is polled until it settles.
// The tests shorten the waits.
const POLL_INTERVAL_MS = Number(process.env.EDGE_POLL_INTERVAL_MS) || 5000
const POLL_TIMEOUT_MS = Number(process.env.EDGE_POLL_TIMEOUT_MS) || 5 * 60 * 1000

// fetch, throwing on an answer that isn't 2xx, with its status and text
async function request(url, init, label) {
    const res = await fetch(url, init)
    if (res.ok) return res
    const error = new Error(`${label}: ${res.status} ${await res.text().catch(() => '')}`.trim())
    error.status = res.status
    throw error
}

const operationIdFrom = res => String(res.headers.get('location') || '').split('/').filter(Boolean).pop() || ''

async function pollOperation(url, headers, label) {
    const deadline = Date.now() + POLL_TIMEOUT_MS
    for (;;) {
        const data = await (await request(url, { headers }, label)).json()
        if (data?.status && data.status !== 'InProgress') return data
        if (Date.now() >= deadline) return { status: 'InProgress', timedOut: true }
        console.log(c.dim(`${label}: in progress...`))
        await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS))
    }
}

const describeOperation = op =>
    [op.errorCode, op.message, ...(op.errors || []).map(e => e?.message || JSON.stringify(e))].filter(Boolean).join('\n  ')

// A refused request: 401 and 403 mean the API key, which expires every few months
function requestFailed(what, error) {
    const keyHint = error.status === 401 || error.status === 403 ? `The Edge API key is likely expired. ${RENEW_EDGE_KEY}` : ''
    stop(`${what} failed: ${error.message}`, keyHint, `${what.toLowerCase()} failed`)
}

// For a dry run: whether Edge takes the key. It has nothing to read but how an
// operation went, so this asks after one that isn't there, which a good key gets a
// 404 for.
async function checkKey(productId, headers) {
    try {
        await request(`${API_BASE}/${productId}/submissions/operations/00000000-0000-0000-0000-000000000000`, { headers }, 'Key check')
    } catch (error) {
        if (error.status !== 404) requestFailed('Key check', error)
    }
    console.log(c.green('✔ Edge takes the API key'))
}

async function main() {
    assertArgs(['--cancel-review'])
    startRun('edge')
    assertStore('edge')
    assertSettings(['edge'])
    const version = getManifest().version
    assertVersionInDescription(version)
    assertAnswers(['edge'])
    console.log(c.cyan(`🚀 Edge publish flow for v${version}`))

    // Before the build, so a review in the way is found while you're here
    assertPublishable()
    const cancels = await givesWay('edge')

    // Always upload a freshly built edge.zip: a stale one could be from an older commit
    const commit = await buildFresh('edge')
    const productId = process.env.EDGE_PRODUCT_ID
    const headers = { Authorization: `ApiKey ${process.env.EDGE_API_KEY}`, 'X-ClientID': process.env.EDGE_CLIENT_ID }
    if (DRY_RUN) {
        await checkKey(productId, headers)
        return compareListing('edge')
    }
    if (cancels) await endReview('edge')

    console.log('\n' + c.yellow('[1/3] Uploading edge.zip...'))
    const uploadUrl = `${API_BASE}/${productId}/submissions/draft/package`
    // Kept for the GitHub release once the store takes it
    const zip = fs.readFileSync(ARTIFACTS.edge)
    let op, operationId
    try {
        const res = await request(
            uploadUrl,
            { method: 'POST', headers: { ...headers, 'Content-Type': 'application/zip' }, body: zip },
            'Upload',
        )
        operationId = operationIdFrom(res)
        if (!operationId) throw new Error('the answer had no operation id (Location header)')
        op = await pollOperation(`${uploadUrl}/operations/${operationId}`, headers, 'Package processing')
    } catch (error) {
        requestFailed('Upload', error)
    }
    if (op.status !== 'Succeeded') {
        stop(
            `Edge ${op.timedOut ? 'is still processing the package' : 'refused the package'} (operation ${operationId}):\n  ${describeOperation(op)}`,
            '',
            op.timedOut ? 'package still processing' : 'package refused',
            op.timedOut ? STUCK : 1,
        )
    }
    console.log(c.green('✔ Package uploaded and processed'))

    const privacy = SETTINGS.privacyFile
    console.log('\n' + c.yellow(privacy ? '[2/3] Store listing description and privacy...' : '[2/3] Store listing description...'))
    await setListing({
        store: 'edge',
        commit,
        url: `https://partner.microsoft.com/en-us/dashboard/microsoftedge/${productId}/listings`,
        explain: [
            `The Edge Add-ons API can't set the listing text${privacy ? ' or the privacy answers: do both' : ': paste it'} in Partner Center.`,
            ...(privacy ? [`Paste any privacy answer that changed from ${privacy}.`] : []),
        ],
        save: "Save there, but don't publish from Partner Center: the next step submits the upload and the saved draft together.",
        enter: 'Press ENTER once that is saved > ',
    })

    console.log('\n' + c.yellow('[3/3] Submitting for certification...'))
    const submitUrl = `${API_BASE}/${productId}/submissions`
    try {
        const res = await request(
            submitUrl,
            {
                method: 'POST',
                headers: { ...headers, 'Content-Type': 'application/json' },
                body: JSON.stringify({ notes: `Version ${version} automated submission` }),
            },
            'Submit',
        )
        operationId = operationIdFrom(res)
        if (!operationId) throw new Error('the answer had no operation id (Location header)')
        op = await pollOperation(`${submitUrl}/operations/${operationId}`, headers, 'Submission')
    } catch (error) {
        requestFailed('Submit', error)
    }
    if (op.timedOut) {
        // Exits cleanly without recording it: publish-all reports Edge as unconfirmed
        console.warn(
            c.yellow(`⚠ Edge is still processing the submission (operation ${operationId}). Check Partner Center, then run publish:all again if it failed.`),
        )
        return
    }
    if (op.status !== 'Succeeded') {
        const isWaiting = op.errorCode === 'InProgressSubmission'
        const hint = isWaiting ? `Another version is in review there. Run this again once that's over, or with ${c.bold('--cancel-review')} to cancel it.` : ''
        stop(`Edge didn't accept the submission (operation ${operationId}):\n  ${describeOperation(op)}`, hint, 'submission refused', isWaiting ? STUCK : 1)
    }
    console.log(c.green('✔ Submitted for certification. It goes live once Microsoft certifies it, which can take days.'))
    markPublished('edge', commit, zip)
}

main().catch(e => stop(`Edge publish failed: ${e.message || e}`, '', String(e.message || e).slice(0, 200)))
