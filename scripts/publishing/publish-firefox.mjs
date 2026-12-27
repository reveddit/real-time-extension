// Synced from the shared source (see shared.json): change it there, not here.
//
// Firefox Add-ons (AMO): zip the source for review (a git archive of the commit
// built: AMO needs readable source for webpack builds), sign and submit the listed
// version through web-ext, then set the store description, summary and pictures through
// the AMO API, which shows them at once. `--text-only` sets those without publishing, and
// `--dry-run` stops before AMO gets anything. The add-on id comes from the built
// manifest's gecko id unless FIREFOX_EXTENSION_ID is set.
import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import webExt from 'web-ext'
import {
    ARTIFACTS, ROOT, SETTINGS, c, getManifest, readDescription, assertArgs, assertSettings, assertStore, assertVersionInDescription,
    amoJwt, amoAddonId, setupAbortHandler, startRun, stop, buildFresh, markPublished, readPublishStatus,
    writePublishStatus, extensionChangedSince, listingPictures, DRY_RUN,
} from './common.mjs'
import { countRight, pixelsAt } from './pictures.mjs'

// Asks AMO's API about this add-on, at `rest` in its address, and answers with what it says
async function amo(rest = '', { headers, ...init } = {}) {
    const res = await fetch(`https://addons.mozilla.org/api/v5/addons/addon/${encodeURIComponent(amoAddonId())}/${rest}`, {
        ...init,
        headers: { Authorization: `JWT ${amoJwt(process.env.FIREFOX_JWT_ISSUER, process.env.FIREFOX_JWT_SECRET)}`, ...headers },
    })
    const body = await res.text().catch(() => '')
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status} ${body}`.trim()), { status: res.status })
    return body && JSON.parse(body)
}

function createSourceZip(commit) {
    console.log('\n' + c.yellow('[1/3] Zipping source for review...'))
    const zip = path.join(ROOT, SETTINGS.sourceZip)
    fs.rmSync(zip, { force: true })
    // The commit that was built, committed files only: never .env or other
    // untracked or ignored content, and none of shared.json's sourceZipExcludes
    const excludes = SETTINGS.sourceZipExcludes.map(p => `:(exclude)${p}`)
    const paths = excludes.length ? ['--', '.', ...excludes] : []
    execFileSync('git', ['archive', '--format=zip', '-o', SETTINGS.sourceZip, commit, ...paths], { cwd: ROOT, stdio: 'inherit' })
    console.log(c.green(`✔ ${SETTINGS.sourceZip} written (git archive ${commit.slice(0, 7)})`))
    return zip
}

// AMO refused the version as one it already has: an earlier run submitted it and
// stopped before recording it. That counts as published only if every earlier
// submission, any of which AMO may have kept, was these files.
function acceptExistingVersion(version, submission, earlier) {
    const status = readPublishStatus()
    // AMO refused this one, so it holds none of its files
    status.firefoxSubmissions = (status.firefoxSubmissions || []).filter(s => s.at !== submission.at)
    writePublishStatus(status)
    if (earlier.length && earlier.every(s => !extensionChangedSince(s.commit))) {
        console.warn(c.yellow(`AMO already has ${version} from this code (submitted ${earlier.at(-1).at}); recording it as published.`))
    } else if (process.env.PUBLISH_FIREFOX_ACCEPT_EXISTING) {
        console.warn(c.yellow(`AMO already has ${version}; recording it as published (PUBLISH_FIREFOX_ACCEPT_EXISTING).`))
    } else {
        stop(
            `AMO already has ${version}, and nothing here shows it was submitted from these files.`,
            'Bump the version, or if you know AMO has this code, run again with PUBLISH_FIREFOX_ACCEPT_EXISTING=1.',
            'AMO already has this version',
        )
    }
}

const pictureForm = (field, { file, bytes }, more = {}) => {
    const form = new FormData()
    form.set(field, new Blob([bytes], { type: 'image/png' }), path.basename(file))
    for (const [name, value] of Object.entries(more)) form.set(name, String(value))
    return form
}

// The listing's pictures that aren't as in the files, each with what puts it right:
// [{ name, set }]
async function wrongPictures() {
    const wanted = listingPictures('firefox')
    if (!wanted.length) return []
    const { icon_url: iconUrl, previews } = await amo()
    const wrong = []
    for (const { kind, name, files } of wanted) {
        if (kind === 'icon') {
            // Its address ends in the start of its file's MD5
            if (iconUrl.endsWith(`=${files[0].md5.slice(0, 8)}`)) continue
            wrong.push({ name, set: () => amo('', { method: 'PATCH', body: pictureForm('icon', files[0]) }) })
            continue
        }
        const shown = previews.toSorted((a, b) => a.position - b.position)
        const right = await countRight(shown, files, async (preview, { pixels }) => (await pixelsAt(preview.image_url)) === pixels)
        if (right === shown.length && right === files.length) continue
        const set = async () => {
            // The new ones first, so the page is never without any
            const next = right ? shown[right - 1].position + 1 : 0
            for (const [i, file] of files.slice(right).entries()) await amo('previews/', { method: 'POST', body: pictureForm('image', file, { position: next + i }) })
            for (const { id } of shown.slice(right)) await amo(`previews/${id}/`, { method: 'DELETE' })
        }
        wrong.push({ name, set })
    }
    return wrong
}

async function updateStoreListing(version) {
    console.log('\n' + c.yellow('[3/3] Updating the AMO store listing...'))
    try {
        // The summary is left as AMO has it when shared.json names none
        const texts = Object.entries({ description: readDescription(), summary: SETTINGS.firefoxSummary }).filter(([, text]) => text)
        if (!texts.some(([field]) => field === 'description')) console.log('No description file: skipping the description.')
        if (texts.length) {
            const body = JSON.stringify(Object.fromEntries(texts.map(([field, text]) => [field, { 'en-US': text }])))
            await amo('', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body })
            console.log(c.green(`✔ Store ${texts.map(([field]) => field).join(' and ')} updated!`))
        }
        for (const { name, set } of await wrongPictures()) {
            await set()
            console.log(c.green(`✔ Put in: ${name}`))
        }
    } catch (error) {
        // Not fatal: the version submission already succeeded
        console.error(c.red('Store listing update failed:'), error.message)
        console.error(`Update it by hand or retry with: yarn publish:firefox:text  (v${version})`)
    }
}

// For a dry run: whether AMO takes the keys, asking for what only the add-on's
// developers may see, and which pictures a publish would put in
async function checkListing() {
    await amo('versions/?filter=all_with_unlisted&page_size=1').catch(error => {
        const refused = [401, 403, 404].includes(error.status)
        stop(`${refused ? 'AMO refused the keys for this add-on' : "AMO couldn't be asked about the keys"}: ${error.message}`)
    })
    console.log(c.green('✔ AMO takes the keys'))
    try {
        const wrong = (await wrongPictures()).map(({ name }) => name)
        if (wrong.length) console.log(c.yellow(`⚠ These differ from the files at AMO: ${wrong.join(', ')}`))
    } catch (error) {
        // As in a publish, which has submitted the version by then (updateStoreListing)
        console.log(c.yellow(`⚠ The pictures at AMO couldn't be compared, which wouldn't stop a publish: ${error.message}`))
    }
}

async function main() {
    assertArgs(['--text-only'])
    const textOnly = process.argv.includes('--text-only')
    if (textOnly) setupAbortHandler()
    else startRun('firefox')
    assertStore('firefox')
    assertSettings(['firefox'])
    const version = getManifest().version
    assertVersionInDescription(version)

    if (textOnly) {
        console.log(c.cyan(`🚀 Updating the Firefox store listing only (v${version})`))
        if (DRY_RUN) return checkListing()
        await updateStoreListing(version)
        return
    }

    console.log(c.cyan(`🚀 Firefox publish flow for v${version}`))

    // Always sign a freshly built dist-firefox: a stale one could be from an older commit
    const commit = await buildFresh('firefox')
    const sourceZip = createSourceZip(commit)
    if (DRY_RUN) {
        fs.rmSync(sourceZip, { force: true })
        return checkListing()
    }

    // Each submission of this version is recorded before AMO sees it: when a run
    // stops after AMO has the version, the next run's "already exists" is checked
    // against the code of each submission AMO may have kept
    const status = readPublishStatus()
    const earlier = status.firefoxSubmissions || []
    const submission = { commit, at: new Date().toISOString() }
    writePublishStatus({ ...status, firefoxSubmissions: [...earlier, submission] })

    console.log('\n' + c.yellow('[2/3] Signing & submitting to AMO (listed channel)...'))
    try {
        await webExt.cmd.sign(
            {
                apiKey: process.env.FIREFOX_JWT_ISSUER,
                apiSecret: process.env.FIREFOX_JWT_SECRET,
                sourceDir: ARTIFACTS.firefox,
                artifactsDir: path.join(ROOT, 'web-ext-artifacts'),
                channel: 'listed',
                amoBaseUrl: 'https://addons.mozilla.org/api/v5/',
                uploadSourceCode: sourceZip,
                // Return once AMO has the version. Waiting for approval (15 min by
                // default) can throw after the version already exists on AMO, and
                // every rerun would then fail on it.
                approvalTimeout: 0,
            },
            { shouldExitProgram: false },
        )
        console.log(c.green('✔ Submitted to AMO! (review usually clears quickly)'))
    } catch (error) {
        if (!/already exists/i.test(String(error?.message || error))) throw error
        acceptExistingVersion(version, submission, earlier)
    }
    markPublished('firefox', commit)
    fs.rmSync(sourceZip, { force: true })

    await updateStoreListing(version)
}

main().catch(e => stop(`Firefox publish failed: ${e.message || e}`, '', String(e.message || e).slice(0, 200)))
