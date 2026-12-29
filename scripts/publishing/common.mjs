// Synced from the shared source (see shared.json): change it there, not here.
//
// What the store publish scripts share: the extension's settings (shared.json,
// modules.publish), the checks a publish makes before it builds, the record of
// which store has the current version (.publish-status.json), the packages kept
// for its GitHub release (release-files/), and the publish log (.publish-log.jsonl).
// Nothing beyond node: .env through ../lib/env.mjs, the clipboard through
// pbcopy, links through `open`, and AMO's JWT through node:crypto.
import fs from 'fs'
import path from 'path'
import readline from 'readline'
import crypto from 'crypto'
import { spawnSync } from 'child_process'
import { fileURLToPath } from 'url'
import { envForBrowser, loadDotEnv } from '../lib/env.mjs'
import { pictureProblems, picturesFor } from './pictures.mjs'
import { STORE_NAMES, RELEASE_FILES, compareVersions, settingsProblems, withDefaults, hasChangelogEntry, versionLineExample } from './settings.mjs'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const DESCRIPTION = 'STORE_DESCRIPTION.txt'
export const FILES = {
    manifest: path.join(ROOT, 'src', 'manifest.json'),
    description: path.join(ROOT, DESCRIPTION),
    status: path.join(ROOT, '.publish-status.json'),
    log: path.join(ROOT, '.publish-log.jsonl'),
}
// What each store's build makes (the Firefox build's folder is what AMO signs)
export const ARTIFACTS = {
    chrome: path.join(ROOT, 'chrome.zip'),
    edge: path.join(ROOT, 'edge.zip'),
    firefox: path.join(ROOT, 'dist-firefox'),
}
// Each version's GitHub release files, kept as the stores got them:
// release-files/<version>/chrome.zip, say (gitignored)
export const RELEASE_DIR = 'release-files'
export const releaseFile = (version, store) => path.join(ROOT, RELEASE_DIR, version, RELEASE_FILES[store])
export const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex')

loadDotEnv()

// ansi
export const c = {
    red: s => `\x1b[31m${s}\x1b[0m`,
    green: s => `\x1b[32m${s}\x1b[0m`,
    yellow: s => `\x1b[33m${s}\x1b[0m`,
    magenta: s => `\x1b[35m${s}\x1b[0m`,
    cyan: s => `\x1b[36m${s}\x1b[0m`,
    bold: s => `\x1b[1m${s}\x1b[0m`,
    dim: s => `\x1b[2m${s}\x1b[0m`,
}

// Why a store's run stopped, for the publish log
let failureReason = ''

// How a store's script exits when the store can't take the version for now, whatever is
// in it: publish:all makes the GitHub release without that store
export const STUCK = 2

// Stop the run: `message` in red, then `hint`. `reason` is what the publish log keeps.
export function stop(message, hint = '', reason = '', code = 1) {
    if (reason) failureReason = reason
    console.error(c.red(message))
    if (hint) console.error(hint)
    process.exit(code)
}

// shared.json's modules.publish, with the defaults filled in
export const SETTINGS = (() => {
    let publish
    try {
        publish = JSON.parse(fs.readFileSync(path.join(ROOT, 'shared.json'), 'utf8')).modules?.publish
    } catch (error) {
        stop(`Can't read the publish settings in shared.json: ${error.message}`)
    }
    const problems = settingsProblems(publish)
    if (problems.length) stop(`shared.json's publish settings: ${problems.join('; ')}.`)
    return withDefaults(publish)
})()

// In CI and other runs with no terminal, the interactive steps (pasting a store's
// forms, the token refresh) fail fast instead of hanging on a prompt nobody will
// answer. PUBLISH_TEST_INTERACTIVE is for the tests, which
// answer the prompts through a pipe.
export const isInteractive = () => (process.stdin.isTTY || process.env.PUBLISH_TEST_INTERACTIVE === '1') && !process.env.CI

// `--dry-run`: a publish script goes as far as its store's upload, and no further. It
// changes nothing at a store, and the publish log leaves it out.
export const DRY_RUN = process.argv.includes('--dry-run')

// `--cancel-review`: this version takes the place of an older one a store is still
// reviewing (reviews.mjs)
export const CANCEL_REVIEW = process.argv.includes('--cancel-review')

// Stop on a word this script doesn't know: a mistyped --dry-run would publish. So would
// one given to npm, which keeps it for itself.
export function assertArgs(known = []) {
    if (!DRY_RUN && process.env.npm_config_dry_run === 'true') {
        stop('npm kept --dry-run for itself, so this would publish. Nothing was done.', `Run ${c.bold('yarn publish:dry')} instead.`)
    }
    const takes = ['--dry-run', ...known]
    const unknown = process.argv.slice(2).filter(arg => !takes.includes(arg))
    if (unknown.length) stop(`This doesn't take ${unknown.join(' ')}, so nothing was done.`, `It takes ${takes.join(', ')}.`)
}

// Says what a publish would stop at, in a store's step. A dry run looks on from there,
// and exits 1 at its end. A store that has this version is one a publish would skip.
export function wouldStop(why, store) {
    const counts = DRY_RUN && !readPublishStatus().published[store]
    console.log(c.yellow(`⚠ ${counts ? 'A publish would stop here: ' : ''}${why}`))
    if (counts) process.exitCode = 1
}

// Whether `version` came before the manifest's, so its review can give way to this one's
export const isOlder = version => /^\d+(\.\d+)*$/.test(version) && compareVersions(version, getManifest().version) < 0

// Says what a publish would do about the version a store has in review
export function reportReview(store, version) {
    const has = `${STORE_NAMES[store]} has ${version} in review`
    if (CANCEL_REVIEW && isOlder(version)) return console.log(c.yellow(`⚠ ${has}, and a publish would cancel that first.`))
    wouldStop(`${has}, and won't take another until that's over.${isOlder(version) ? ' With --cancel-review, a publish cancels it.' : ''}`, store)
}

let abortHandled = false
export function setupAbortHandler() {
    if (abortHandled) return
    abortHandled = true
    process.on('SIGINT', () => {
        console.log('\n' + c.red('✖ Aborted'))
        process.exit(130)
    })
}

export function requireEnv(keys) {
    const missing = keys.filter(k => !process.env[k])
    if (missing.length) {
        stop(
            `Error: missing environment variables: ${missing.join(', ')}`,
            'Set them in .env (see .env.example) or the environment.',
            'missing environment variables',
        )
    }
}

// What each store's API needs
const NEEDS = {
    chrome: ['CHROME_EXTENSION_ID', 'CHROME_DASHBOARD_ID', 'CHROME_CLIENT_ID', 'CHROME_CLIENT_SECRET', 'CHROME_REFRESH_TOKEN'],
    edge: ['EDGE_PRODUCT_ID', 'EDGE_CLIENT_ID', 'EDGE_API_KEY'],
    firefox: ['FIREFOX_JWT_ISSUER', 'FIREFOX_JWT_SECRET'],
}
export const RENEW_EDGE_KEY =
    'Renew the API key at https://partner.microsoft.com/en-us/dashboard/microsoftedge/publishapi, then update EDGE_API_KEY and EDGE_API_KEY_EXPIRY in .env.'

// Stop unless .env has what these stores need, Edge's API key hasn't run out, and the
// listings' pictures are ones the stores take
export function assertSettings(stores) {
    requireEnv(stores.flatMap(store => NEEDS[store]))
    if (stores.includes('edge')) checkEdgeKeyExpiry()
    assertPictures()
}

// The pictures shared.json names for this store's listing (pictures.mjs)
export const listingPictures = store => picturesFor(store, SETTINGS.listingPictures, ROOT)

export function assertPictures() {
    const problems = pictureProblems(SETTINGS.listingPictures, ROOT)
    if (problems.length) stop(problems.join('\n'), "They're named in shared.json (listingPictures).", "a listing picture the stores won't take")
}

// The link to put in this store's listing as its video, '' for none: shared.json's
// (listingVideo) goes in with the one version it names, until the store has that one
export function listingVideo(store) {
    const { version, url } = SETTINGS.listingVideo || {}
    const status = readPublishStatus()
    return version === status.version && !status.published[store] ? url : ''
}

// EDGE_API_KEY_EXPIRY, when it's set, warns two weeks ahead and stops once it's passed
function checkEdgeKeyExpiry() {
    const expiry = process.env.EDGE_API_KEY_EXPIRY
    if (!expiry) return console.warn(c.yellow("Warning: EDGE_API_KEY_EXPIRY isn't set in .env, so the key's expiry can't be checked."))
    const date = new Date(expiry)
    if (isNaN(date)) return console.warn(c.yellow(`Warning: can't read EDGE_API_KEY_EXPIRY: "${expiry}"`))
    const daysLeft = (date - Date.now()) / (24 * 60 * 60 * 1000)
    if (daysLeft < 0) stop(`The Edge API key expired on ${expiry}.`, RENEW_EDGE_KEY, 'Edge API key expired')
    if (daysLeft < 14) console.warn(c.yellow(`Warning: the Edge API key expires in ${Math.ceil(daysLeft)} day(s) (${expiry}). ${RENEW_EDGE_KEY}`))
}

export function getManifest() {
    return JSON.parse(fs.readFileSync(FILES.manifest, 'utf8'))
}

export function readDescription() {
    try {
        return fs.readFileSync(FILES.description, 'utf8').trim()
    } catch {
        console.warn(c.yellow(`Warning: no description file at ${FILES.description}`))
        return null
    }
}

// Refuse a version with no release note: the build would stop on it anyway,
// later, after the checks
export function assertVersionInDescription(version) {
    if (hasChangelogEntry(readDescription(), version, SETTINGS.versionLine)) return
    stop(
        `${DESCRIPTION} has no VERSION HISTORY entry for ${version}.`,
        `Add "${versionLineExample(SETTINGS.versionLine, version)}" at the top of VERSION HISTORY, with its note on the next line.`,
        'no release note for this version',
    )
}

// Stop unless shared.json lists `store` among the extension's stores
export function assertStore(store) {
    if (SETTINGS.stores.includes(store)) return
    stop(`${STORE_NAMES[store]} isn't one of this extension's stores: shared.json's publish stores are ${SETTINGS.stores.join(', ')}.`)
}

// Asks at the terminal. An ENTER pressed before the question shows isn't an answer to
// it, so what was typed until then is dropped (a test makes that wait longer). `signal`
// calls the question off, answering ''.
export async function prompt(query, signal) {
    process.stdin.resume()
    await new Promise(resolve => setTimeout(resolve, Number(process.env.PUBLISH_PROMPT_WAIT_MS) || 50))
    process.stdin.pause()
    if (signal?.aborted) return ''
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
    return new Promise(resolve => {
        signal?.addEventListener('abort', () => {
            rl.close()
            console.log('')
            resolve('')
        })
        rl.on('SIGINT', () => {
            rl.close()
            console.log('\n' + c.red('✖ Aborted'))
            process.exit(130)
        })
        rl.question(query, answer => {
            rl.close()
            resolve(answer)
        })
    })
}

export function copyToClipboard(text, label = 'Text') {
    const r = spawnSync('pbcopy', { input: text })
    if (r.status === 0) {
        console.log(c.green(`✔ ${label} copied to clipboard!`))
        return true
    }
    console.log(c.yellow(`⚠ Could not copy ${label.toLowerCase()} to clipboard.`))
    return false
}

export function openUrl(url) {
    if (!isInteractive()) return
    // A browser that wasn't running gets this environment
    spawnSync('open', [url], { stdio: 'ignore', env: envForBrowser() })
}

// Which stores already have the current manifest version, so a publish:all that
// failed partway finishes when it's run again: it skips those stores. Kept in
// .publish-status.json (gitignored); deleting it starts over. Publishing needs the
// build inputs committed (assertCleanBuildInputs), so the commit recorded there is
// what the stores got.

// What the built extension is made from: every tracked file but shared.json's
// notBuildInputs and these scripts' own files (the dependencies count). One
// version must not ship different code to different stores.
const OWN_FILES = ['.publish-status.json', '.publish-log.jsonl', 'web-ext-artifacts', RELEASE_DIR, SETTINGS.sourceZip]
const BUILD_INPUTS = ['.', ...[...SETTINGS.notBuildInputs, ...OWN_FILES].map(p => `:(exclude)${p}`)]
// The store description reaches the build through its release notes. When the
// extension doesn't show them (its build reads them only to refuse a version
// without one), rewording the description after a store has the version leaves
// the code the same, like any listing text, so the same-code checks leave it out.
// It still has to be committed (assertCleanBuildInputs): the listings and
// Firefox's source zip come from it. When the extension shows them, a reworded
// note is new code.
const CODE_INPUTS = SETTINGS.showsReleaseNotes ? BUILD_INPUTS : [...BUILD_INPUTS, `:(exclude)${DESCRIPTION}`]

function git(...args) {
    const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' })
    return { ok: r.status === 0, out: (r.stdout || '').trim() }
}

export const headCommit = () => git('rev-parse', 'HEAD').out

// Whether the extension's code differs from `commit`, committed or not. A missing
// commit, or one git can't find, counts as changed.
export const extensionChangedSince = commit => !commit || !git('diff', '--quiet', commit, '--', ...CODE_INPUTS).ok
// Whether the store description differs from `commit`'s, the same way
export const descriptionChangedSince = commit => !commit || !git('diff', '--quiet', commit, '--', DESCRIPTION).ok

// The build inputs' uncommitted and untracked changes, one per line ('' for none),
// every untracked file whatever status.showUntrackedFiles says
function buildInputChanges() {
    const status = git('status', '--porcelain', '--untracked-files=all', '--', ...BUILD_INPUTS)
    return status.ok ? status.out : '(git status failed)'
}

// Stop unless the build inputs match HEAD, so HEAD is what a build ships (and the
// Firefox source zip, made from that commit, matches the build).
function assertCleanBuildInputs() {
    const changes = buildInputChanges()
    if (!changes) return
    stop(
        "The extension's files have uncommitted or untracked changes:\n" + changes,
        'Commit or stash them first, so the version in each store is a commit.',
        'uncommitted changes',
    )
}

// Stop unless this is the Node that .nvmrc names, which Mozilla's reviewers rebuild
// with, so their build comes out the same.
function assertNodeVersion() {
    let wanted = ''
    try {
        wanted = fs.readFileSync(path.join(ROOT, '.nvmrc'), 'utf8').trim().replace(/^v/, '')
    } catch {
        // missing: nothing names the version, so it's refused below
    }
    const running = process.version.slice(1)
    if (wanted && (running === wanted || running.startsWith(`${wanted}.`))) return
    stop(
        `This is Node ${running}, but .nvmrc names ${wanted || 'no version'}, which Mozilla's reviewers rebuild with.`,
        'Switch with `nvm use`, then run it again.',
        'not the Node version .nvmrc names',
    )
}

// Why this code can't go out under this version, as stop()'s arguments, or null: one
// version must be the same code in every store
export function versionTaken() {
    const status = readPublishStatus()
    // AMO may hold a Firefox submission whose run stopped before recording it
    // (publish-firefox.mjs), so other code under this version can't go out
    const otherFirefox =
        !status.published.firefox && (status.firefoxSubmissions || []).find(s => extensionChangedSince(s.commit))
    if (otherFirefox) {
        return [
            `A Firefox submission of ${status.version} from ${otherFirefox.commit?.slice(0, 7) || 'uncommitted files'} (${otherFirefox.at}) didn't finish, ` +
                "so AMO may have that code, and the extension's files differ from it.",
            'Bump the version and add its VERSION HISTORY line. If you know AMO never got it, delete firefoxSubmissions from .publish-status.json.',
            'AMO may have this version from other code',
        ]
    }
    const already = Object.keys(status.published)
    if (already.length && extensionChangedSince(status.commit)) {
        return [
            `${already.map(s => STORE_NAMES[s] || s).join(', ')} already got ${status.version} from ${status.commit?.slice(0, 7)}, and the extension's files have changed since.`,
            'Bump the version and add its VERSION HISTORY line, so every store gets the same code for one version.',
            'another store has this version from other code',
        ]
    }
    return null
}

// What .publish-status.json holds, whichever version it's about
function recordedStatus() {
    try {
        return JSON.parse(fs.readFileSync(FILES.status, 'utf8')) || {}
    } catch {
        return {} // missing or unreadable: nothing recorded yet
    }
}

export function readPublishStatus() {
    const { version } = getManifest()
    const status = recordedStatus()
    if (status.version === version) return { ...status, published: status.published || {}, checks: status.checks || {} }
    return { version, published: {}, checks: {} }
}

export function writePublishStatus(status) {
    // A dry run keeps another version's record while that one is partly out, since it
    // says which stores have it. One released without a stuck store is out too.
    const { version, published = {}, firefoxSubmissions = [], release } = recordedStatus()
    const isBegun = Object.keys(published).length || firefoxSubmissions.length
    const isOut = release && SETTINGS.stores.every(store => published[store] || release.without?.includes(store))
    if (DRY_RUN && version !== status.version && isBegun && !isOut) return
    fs.writeFileSync(FILES.status, JSON.stringify(status, null, 2) + '\n')
}

// Whether a dry run has said the version is taken: publish:all says it for its stores' scripts
let saidTaken = !!process.env.PUBLISH_ALL

// What this computer can tell before anything's built or sent: the version is a
// commit, no store has it from other code, and the build will be a reviewer's too
export function assertPublishable() {
    assertCleanBuildInputs()
    const taken = versionTaken()
    if (taken && !DRY_RUN) stop(...taken)
    if (taken && !saidTaken) wouldStop(taken.slice(0, 2).join('\n  '))
    saidTaken = true
    assertNodeVersion()
}

// Runs a command here to its end: whether it worked. Ctrl+C meanwhile is for this
// script too, whose own handler exits: it gets its turn before the script goes on.
export async function succeeds(command, args, env = process.env) {
    const { status } = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit', env })
    await new Promise(resolve => setTimeout(resolve, 100))
    return status === 0
}

// Install the dependencies yarn.lock names, which a reviewer's rebuild installs:
// a merge or checkout can change yarn.lock without anyone running yarn install
export async function installLockedDependencies() {
    if (await succeeds('yarn', ['install', '--immutable'])) return
    stop(
        "yarn install --immutable failed, so the build wouldn't use the dependencies yarn.lock names.",
        '',
        'yarn install --immutable failed',
    )
}

// The environment a release's checks and builds run in, without shared.json's
// clearEnv: variables that make test builds, so one exported in the shell can't
// reach a store, or make a check test a build other than the one that ships
export function releaseEnv() {
    const env = { ...process.env }
    for (const name of SETTINGS.clearEnv) delete env[name]
    return env
}

// Build a store's production artifact right before it's uploaded, so nothing stale
// or dev ships, after the checks above (here too, so a standalone publish:<store>
// can't give a store other code under a version another store has). Returns the
// commit built, which the store script hands to markPublished: HEAD can move
// while a store's step waits on you.
export async function buildFresh(store) {
    assertPublishable()
    const commit = headCommit()
    await installLockedDependencies()
    const script = SETTINGS.build[store]
    const artifact = store === 'firefox' ? path.join(ARTIFACTS.firefox, 'manifest.json') : ARTIFACTS[store]
    console.log(c.yellow(`Building fresh production package (yarn ${script})...`))
    if (!(await succeeds('yarn', [script], releaseEnv())) || !fs.existsSync(artifact)) stop(`yarn ${script} failed.`, '', `yarn ${script} failed`)
    // A file edited while the build ran may be in the build but not in the commit
    if (buildInputChanges() || extensionChangedSince(commit)) {
        stop(
            "The extension's files changed while it was building, so the build may not match the commit.",
            'Commit or undo the change, then run it again.',
            'files changed during the build',
        )
    }
    return commit
}

// Every publish action, appended and never rewritten, in .publish-log.jsonl
// (gitignored). .publish-status.json resets with each version; this is the
// history of what went to which store and when. `yarn publish:log` prints it.
let publishedThisRun = false

export function logPublishEvent(event) {
    if (DRY_RUN) return
    try {
        const entry = { at: new Date().toISOString(), version: getManifest().version, commit: headCommit().slice(0, 7), ...event }
        fs.appendFileSync(FILES.log, JSON.stringify(entry) + '\n')
    } catch {
        // A publish never stops for its log
    }
}

// The start of a store's run (or the GitHub release's): Ctrl+C aborts it, and the
// log gets its start now and, on exit, whether it did its job (finishRun), failed,
// was aborted, or exited without the store confirming it
export function startRun(store) {
    setupAbortHandler()
    logPublishEvent({ store, event: 'started' })
    process.on('exit', code => {
        if (publishedThisRun) return
        const event = code === 0 ? 'unconfirmed' : code === 130 ? 'aborted' : 'failed'
        logPublishEvent({ store, event, exitCode: code, ...(failureReason && { reason: failureReason }) })
    })
}

// For publish:all: a run that stops before its stores (stop() with a reason) is in the
// log too
export function logStops() {
    process.on('exit', () => failureReason && logPublishEvent({ event: 'publish:all stopped', reason: failureReason }))
}

// The end of a run that did its job: the log gets `event` in place of the failed
// or unconfirmed startRun would log on exit
export function finishRun(store, event, details = {}) {
    publishedThisRun = true
    logPublishEvent({ store, event, ...details })
}

// Record that a store accepted the current version, built from `commit`. Each
// store script calls this once its store has it, whether or not publish-all
// started it. `upload`, the package the store took, is kept for the version's
// GitHub release: the same bytes.
export function markPublished(store, commit, upload) {
    finishRun(store, 'published', { commit: commit.slice(0, 7) })
    const status = readPublishStatus()
    status.commit = status.commit || commit
    status.published[store] = new Date().toISOString()
    if (upload) {
        try {
            const file = releaseFile(status.version, store)
            fs.mkdirSync(path.dirname(file), { recursive: true })
            fs.writeFileSync(file, upload)
            status.uploads = { ...status.uploads, [store]: { sha256: sha256(upload), commit } }
        } catch (error) {
            // The store has it either way. The release rebuilds it while the code is the same.
            console.warn(c.yellow(`⚠ Couldn't keep a copy of ${RELEASE_FILES[store]} for the GitHub release: ${error.message}`))
        }
    }
    writePublishStatus(status)
}

// The add-on's id on AMO: FIREFOX_EXTENSION_ID, else the built manifest's gecko id
export function amoAddonId() {
    if (process.env.FIREFOX_EXTENSION_ID) return process.env.FIREFOX_EXTENSION_ID
    try {
        const dist = JSON.parse(fs.readFileSync(path.join(ARTIFACTS.firefox, 'manifest.json'), 'utf8'))
        return dist.browser_specific_settings.gecko.id
    } catch {
        stop("Can't tell the AMO add-on id: build dist-firefox or set FIREFOX_EXTENSION_ID.")
    }
}

// HS256 JWT for the AMO API
export function amoJwt(issuer, secret) {
    const b64url = obj => Buffer.from(JSON.stringify(obj)).toString('base64url')
    const iat = Math.floor(Date.now() / 1000)
    const head = b64url({ alg: 'HS256', typ: 'JWT' })
    const body = b64url({ iss: issuer, jti: crypto.randomUUID(), iat, exp: iat + 60 })
    const sig = crypto.createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url')
    return `${head}.${body}.${sig}`
}
