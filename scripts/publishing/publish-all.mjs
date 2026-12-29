// Synced from the shared source (see shared.json): change it there, not here.
//
// Publish the current version to each store, in the order shared.json lists them
// (a store whose step can wait for you goes before Firefox, whose step only waits on
// AMO). What needs you is found first, and stops the run before any store gets the
// version: a setting missing from .env, a login that ran out. A store that has an older
// version in review takes no other until that's over, so it's left out, unless you have
// the review canceled: with `--cancel-review`, or when it asks. Then the checks
// shared.json names (the preflight, say) run. Each store script builds its own fresh
// production artifact. A store that fails doesn't stop the others, and each store
// that takes the version is recorded (common.mjs), so running this again publishes
// only to the stores still missing it, and skips the checks that passed for this
// code. Once every store has the version, it makes the version's GitHub release
// (publish-release.mjs), on a rerun too, pushing the commit the stores got to GitHub
// first when it isn't there yet. A stuck Chrome or Edge, still on another version's
// review say, doesn't hold that up. Ctrl+C, at a store's prompt too, kills the current
// child and aborts. `--dry-run` (yarn publish:dry) goes through all of it, but stops
// before each upload and makes no release. It exits 1 when a publish would stop, or
// wait for you, somewhere.
import { spawn } from 'child_process'
import path from 'path'
import { fileURLToPath } from 'url'
import {
    CANCEL_REVIEW, DRY_RUN, ROOT, SETTINGS, STUCK, c, getManifest, readPublishStatus, writePublishStatus, headCommit, extensionChangedSince,
    descriptionChangedSince, assertArgs, assertSettings, assertVersionInDescription, assertPublishable, versionTaken,
    installLockedDependencies, releaseEnv, succeeds, logPublishEvent, logStops, stop,
} from './common.mjs'
import { STORE_NAMES, listStores } from './settings.mjs'
import { checkToken } from './chrome-api.mjs'
import { checkDashboards, hasForms } from './listing.mjs'
import { checkReviews } from './reviews.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const stores = SETTINGS.stores
const name = store => STORE_NAMES[store]
// How each store's listing gets a description reworded after it has the version
const LISTING = {
    chrome: "paste the current one into Chrome's dashboard if it isn't there",
    edge: "paste the current one into Partner Center if it isn't there",
    firefox: 'yarn publish:firefox:text updates it',
}

let current = null
let aborted = false
function abort() {
    console.log('\n' + c.red('✖ Publishing aborted by user'))
    aborted = true
    current?.kill('SIGINT')
    if (DRY_RUN) process.exit(130)
    const has = store => readPublishStatus().published[store]
    const done = stores.filter(has)
    const left = stores.filter(store => !has(store))
    if (done.length) console.log(c.green(`✔ Published: ${done.map(name).join(', ')}`))
    if (left.length) console.error(c.red(`✖ Not published: ${left.map(name).join(', ')}`))
    process.exit(130)
}
process.on('SIGINT', abort)

const run = (script, ...args) =>
    new Promise((resolve, reject) => {
        current = spawn(process.execPath, [path.join(HERE, script), ...(DRY_RUN ? ['--dry-run'] : []), ...args], {
            stdio: 'inherit',
            cwd: ROOT,
            env: { ...process.env, PUBLISH_ALL: '1' },
        })
        current.on('close', code => {
            current = null
            // Ctrl+C at a store's prompt reaches only its script, which exits 130
            if (code === 130) abort()
            code === 0 ? resolve() : reject(Object.assign(new Error(`${script} exited with code ${code}`), { code }))
        })
        current.on('error', err => {
            current = null
            reject(err)
        })
    })

// A check every release passes before any store gets it, run as `yarn <script>`.
// One that passed, or was skipped with its skipFlag, for this exact code isn't run
// again, so a rerun that only finishes the stores a failure left starts at once,
// unless its `remember` is false: then it runs each time (it may cache itself).
async function runCheck(status, check) {
    const label = check.label || `yarn ${check.script}`
    const done = check.remember !== false && status.checks[check.script]
    if (done && !extensionChangedSince(done.commit)) {
        console.log(c.green(`✔ ${label} ${done.skipped ? 'was skipped' : 'already passed'} for this code (${done.at}), skipping it\n`))
        return
    }
    if (check.skipFlag && process.argv.includes(check.skipFlag)) {
        console.log(c.yellow(`⚠ ${label} not run (${check.skipFlag})\n`))
        logPublishEvent({ event: 'check skipped', check: label, reason: check.skipFlag })
        pinResult(status, check, { skipped: true })
        return
    }
    console.log(c.yellow(`Running yarn ${check.script}...`))
    if (!(await succeeds('yarn', [check.script], releaseEnv()))) {
        const without = check.skipFlag ? `To publish without it, run ${c.bold(`yarn publish:all ${check.skipFlag}`)}.` : ''
        stop(`${label} failed, so nothing was published.`, without, `${label} failed`)
    }
    pinResult(status, check, {})
}

// The stores that can't take the version for now, whatever is in it: another version is
// in review there, or the store doesn't get done with this one. The GitHub release
// goes ahead without them. It waits for any other store that's missing, and always for
// Firefox, whose file in it is the one Mozilla signed.
const stuck = []
const holdsRelease = store => store === 'firefox' || !stuck.includes(store)

// The version's GitHub release, once the stores `left` without it are all stuck. When it
// can't be made yet (the commit isn't on GitHub and isn't safe to push, Mozilla hasn't
// signed it), the stores' run still stands: it says what's left, and yarn publish:release
// or a rerun makes it.
async function release(left = []) {
    if (readPublishStatus().release || left.some(holdsRelease)) return
    const flags = left.map(store => `--without-${store}`)
    console.log('')
    try {
        await run('publish-release.mjs', ...flags)
    } catch {
        if (aborted) return
        const command = ['yarn publish:release', ...flags].join(' ')
        console.log('\n' + c.yellow(`⚠ No GitHub release of ${version} yet (see above). Once that's sorted, run ${c.bold(command)}.`))
    }
}

// Only committed code pins a check's result: with local edits, the next run checks again
function pinResult(status, check, result) {
    const head = headCommit()
    if (check.remember === false || extensionChangedSince(head)) return
    // A check that passed has passed. Skipping one is for each publish to say.
    if (DRY_RUN && result.skipped) return
    status.checks[check.script] = { commit: head, at: new Date().toISOString(), ...result }
    writePublishStatus(status)
}

assertArgs(['--cancel-review', ...SETTINGS.checks.flatMap(check => check.skipFlag || [])])
const { version } = getManifest()
const publishedAt = store => readPublishStatus().published[store]
console.log(c.cyan(`🚀 ${DRY_RUN ? 'Dry run: publish' : 'Publish'} all ${version}: ${stores.map(name).join(' → ')} (each builds fresh prod)\n`))

logStops()
// Before the checks, so a refusal comes at once (each store's script checks again)
assertVersionInDescription(version)
assertPublishable()
const missing = stores.filter(store => !publishedAt(store))
if (!missing.length && !DRY_RUN) {
    console.log(c.green(`✔ Every store already has ${version}.`))
    await release()
    process.exit(0)
}
// A dry run goes to the stores a publish would. With none left, or other code under the
// version, the next publish is another version's, so it goes to them all.
const taken = DRY_RUN && versionTaken()
if (!missing.length && !taken) console.log(c.yellow(`⚠ Every store already has ${version}, so a publish would skip them all. This goes through their steps anyway.\n`))
const due = DRY_RUN && (taken || !missing.length) ? stores : missing
// Before the checks too, so what needs you is found while you're here, and before one
// store has a version another can't get
assertSettings(due)
await checkDashboards(due.filter(hasForms))
if (due.includes('chrome')) await checkToken()
const reviews = await checkReviews(due)
const WAITING = `once that's over, or with ${c.bold('--cancel-review')} to cancel it`
stuck.push(...reviews.wait)
if (reviews.wait.length === due.length) {
    await release(due)
    stop(`Nothing was published to ${listStores(due, 'or')}.`, `Run this again ${WAITING}.`, 'another version is in review')
}
// The checks test the dependencies the stores' builds get
await installLockedDependencies()
const status = readPublishStatus()
for (const check of SETTINGS.checks) await runCheck(status, check)

// The description reworded since a store got this version (the code is the same)
const recorded = readPublishStatus().commit
const reworded = !!recorded && descriptionChangedSince(recorded)

const unconfirmed = []
const failed = []
for (const store of stores) {
    if (aborted) break
    const when = publishedAt(store)
    if (when && !(DRY_RUN && due.includes(store))) {
        console.log(c.green(`✔ ${name(store)} already has ${version} (${when}), skipping`))
        if (reworded) console.log(c.yellow(`  Its listing text is from an earlier STORE_DESCRIPTION.txt: ${LISTING[store]}.`))
        continue
    }
    if (reviews.wait.includes(store)) {
        console.log(c.yellow(`⚠ ${name(store)} is left out, as it has another version in review`))
        continue
    }
    try {
        const cancels = hasForms(store) && (CANCEL_REVIEW || reviews.cancel.includes(store))
        await run(`publish-${store}.mjs`, ...(cancels ? ['--cancel-review'] : []))
        // Exited cleanly without recording it: the store didn't confirm it (Edge
        // still processing the submission, say)
        if (!publishedAt(store)) {
            unconfirmed.push(store)
            stuck.push(store)
        }
    } catch (error) {
        if (aborted) break
        // One store failing doesn't stop the others
        if (!DRY_RUN) console.error(c.red(`Failed: ${error.message}`))
        failed.push(name(store))
        if (error.code === STUCK) stuck.push(store)
    }
}

if (DRY_RUN && !aborted) {
    console.log('')
    await run('publish-release.mjs').catch(() => failed.push('the GitHub release'))
    console.log('')
    if (failed.length) console.error(c.red(`✖ A publish would stop, or wait for you, at ${failed.join(', ')} (see above).`))
    else console.log(c.green("✔ Every store's step got as far as its upload."))
    if (taken) console.error(c.red(`✖ A publish would stop at its start: ${taken.slice(0, 2).join('\n  ')}`))
    console.log('Nothing was uploaded, saved or submitted.')
    process.exit(failed.length || taken ? 1 : 0)
}

if (!aborted) {
    // A store counts once its script recorded it, not because it exited cleanly
    const left = stores.filter(store => !publishedAt(store))
    const waiting = left.filter(store => reviews.wait.includes(store))
    const notConfirmed = left.filter(store => unconfirmed.includes(store))
    const notPublished = left.filter(store => ![...waiting, ...notConfirmed].includes(store))
    logPublishEvent({
        event: 'publish:all finished',
        published: stores.filter(publishedAt),
        ...(notPublished.length && { failed: notPublished }),
        ...(notConfirmed.length && { unconfirmed: notConfirmed }),
        ...(waiting.length && { waiting }),
    })
    if (!left.length) console.log('\n' + c.green(`✔ Every store has ${version}!`))
    await release(left)
    if (left.length) {
        console.log('')
        if (notPublished.length) console.error(c.red(`✖ Not published: ${notPublished.map(name).join(', ')} (see its output above)`))
        if (notConfirmed.length) console.error(c.yellow(`⚠ Not confirmed by the store: ${notConfirmed.map(name).join(', ')} (see its output above)`))
        if (waiting.length) console.error(c.yellow(`⚠ Not published, with another version in review: ${waiting.map(name).join(', ')}`))
        const again = `run ${c.bold('yarn publish:all')} again`
        const holding = left.filter(holdsRelease)
        console.log(
            `${waiting.length === left.length ? `To finish, ${again} ${WAITING}` : `Fix that, then ${again}`}. It publishes only to the stores ` +
                `still missing ${version}, and skips the checks that already passed for this code.` +
                (holding.length ? ` The GitHub release waits for ${listStores(holding)}.` : ''),
        )
        process.exit(1)
    }
}
