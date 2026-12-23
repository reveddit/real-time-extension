// Synced from the shared source (see shared.json): change it there, not here.
//
// The Chrome Web Store API, version 2, through fetch: uploading a package and
// submitting it for review. (Version 1 stops answering on June 30, 2027.) It
// addresses an item by its publisher's id and its own.
import path from 'path'
import { spawnSync } from 'child_process'
import { fileURLToPath } from 'url'
import { loadDotEnv } from '../lib/env.mjs'
import { c, getManifest, isInteractive, prompt, readPublishStatus, stop, wouldStop } from './common.mjs'
import { compareVersions } from './settings.mjs'

const API = 'https://chromewebstore.googleapis.com'
// An upload Google is still working on is asked about until it settles. The tests
// shorten the waits.
const POLL_INTERVAL_MS = Number(process.env.CHROME_POLL_INTERVAL_MS) || 5000
const POLL_TIMEOUT_MS = Number(process.env.CHROME_POLL_TIMEOUT_MS) || 5 * 60 * 1000
// What a submitted item can be: in review, or out already when it needs none
const SUBMITTED = ['PENDING_REVIEW', 'PUBLISHED', 'PUBLISHED_TO_TESTERS']

const item = () => `publishers/${process.env.CHROME_DASHBOARD_ID}/items/${process.env.CHROME_EXTENSION_ID}`

// A fresh access token, good for about an hour. A refresh token that has run out
// throws an error with `invalidGrant` set.
async function accessToken() {
    const res = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            client_id: process.env.CHROME_CLIENT_ID,
            client_secret: process.env.CHROME_CLIENT_SECRET,
            refresh_token: process.env.CHROME_REFRESH_TOKEN,
            grant_type: 'refresh_token',
        }),
    })
    const data = await res.json()
    if (data.error) {
        const err = new Error(`token: ${data.error} ${data.error_description || ''}`)
        err.invalidGrant = data.error === 'invalid_grant'
        throw err
    }
    return data.access_token
}

// Stop when Google no longer takes the refresh token, after offering to renew it if
// someone's at a terminal. Other trouble with it is left to the upload, which asks
// again, so it fails Chrome alone.
export async function checkToken() {
    try {
        await accessToken()
        return
    } catch (error) {
        if (!error.invalidGrant) return console.log(c.yellow(`⚠ Can't check the login the Chrome Web Store API uses now: ${error.message}\n`))
    }
    console.error(c.red('The login the Chrome Web Store API uses (CHROME_REFRESH_TOKEN) has expired.'))
    const RENEW = `Renew it with ${c.bold('yarn refresh:chrome')}, then run this again.`
    if (!isInteractive()) stop('Nothing was uploaded.', RENEW, 'Chrome token expired')
    const answer = (await prompt('\nRenew it now, in your browser? (Y/n) > ')).trim().toLowerCase()
    if (answer && answer !== 'y') stop('Not renewed, so nothing was uploaded.', RENEW, 'Chrome token expired')
    const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'refresh-chrome-token.mjs')
    if (spawnSync(process.execPath, [script], { stdio: 'inherit' }).status !== 0) stop('It was not renewed, so nothing was uploaded.', '', 'Chrome token refresh failed')
    delete process.env.CHROME_REFRESH_TOKEN // read the value just saved in .env
    loadDotEnv()
    console.log(c.green('✔ Renewed\n'))
}

// Google's error in words: its message, then its code for it and what it found
// wrong, one per line
function describeError(body) {
    try {
        const { message, details = [] } = JSON.parse(body).error
        const found = details.flatMap(d => [d.reason, ...[...(d.violations || []), ...(d.fieldViolations || [])].map(v => v.description)])
        return [message, ...found].filter(Boolean).join('\n  ')
    } catch {
        return body
    }
}

// Calls the API and returns its answer, stopping on one that isn't 2xx
async function call(url, init, { what, reason }) {
    const token = await accessToken()
    const res = await fetch(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } })
    if (!res.ok) stop(`${what}: HTTP ${res.status} ${describeError(await res.text().catch(() => ''))}`.trim(), '', `${reason} (HTTP ${res.status})`)
    return res.json()
}

// For a dry run: which versions Google has, which it says only to keys that work
export async function describeItem() {
    const status = await call(`${API}/v2/${item()}:fetchStatus`, {}, { what: "Can't read the extension's status", reason: 'no status from Google' })
    const versions = revision => (revision?.distributionChannels || []).map(channel => channel.crxVersion)
    const [live, submitted] = [versions(status.publishedItemRevisionStatus), versions(status.submittedItemRevisionStatus)]
    const inReview = status.submittedItemRevisionStatus?.state === 'PENDING_REVIEW'
    const has = [live.length && `live ${live.join(', ')}`, submitted.length && `${inReview ? 'in review' : 'submitted'} ${submitted.join(', ')}`].filter(Boolean)
    console.log(c.green(`✔ Google takes the keys${has.length ? ` (${has.join(', ')})` : ''}`))
    // One that isn't in the record here, in a new clone say
    const newest = [...live, ...submitted].find(version => compareVersions(version, getManifest().version) >= 0)
    if (newest && !readPublishStatus().published.chrome) wouldStop(`Google has ${newest} already, and takes only a newer version.`, 'chrome')
    if (inReview) wouldStop("Google won't take another upload until that review is over.", 'chrome')
}

// Uploads the package, and returns once Google has taken it
export async function uploadPackage(zip) {
    const failure = { what: 'Upload failed', reason: 'upload refused' }
    let { uploadState } = await call(`${API}/upload/v2/${item()}:upload`, { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: zip }, failure)
    const deadline = Date.now() + POLL_TIMEOUT_MS
    while (uploadState === 'IN_PROGRESS' && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS))
        uploadState = (await call(`${API}/v2/${item()}:fetchStatus`, {}, failure)).lastAsyncUploadState
    }
    if (uploadState !== 'SUCCEEDED') stop(`Upload failed: Google says ${uploadState || 'nothing about it'}.`, '', failure.reason)
}

// Submits the uploaded package, with the draft saved in the dashboard, for review.
// Returns Google's warnings, which don't hold it up.
export async function submitForReview() {
    const failure = { what: 'Submit failed', reason: 'submit not accepted' }
    const answer = await call(
        `${API}/v2/${item()}:publish`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ publishType: 'DEFAULT_PUBLISH' }) },
        failure,
    )
    if (!SUBMITTED.includes(answer.state)) stop(`Submit failed: ${JSON.stringify(answer)}`, '', failure.reason)
    return (answer.warningInfo?.warnings || []).map(w => w.description || w.reason)
}
