// Synced from the shared source (see shared.json): change it there, not here.
//
// The version's GitHub release (shared.json's githubRelease), so people can
// install it from outside the stores: the packages Chrome and Edge took, kept in
// release-files/ when each store took them, and the Firefox package Mozilla
// signed, downloaded from AMO once it's signed and checked against AMO's hash. It
// waits until every store has the version, and tags the commit they got once
// that commit is on GitHub's default branch: it never pushes. The release is made
// as a draft, its files checked on GitHub, then published. A store that has the
// version may still be reviewing it, and may refuse it, so the release is a
// pre-release until every store serves the version: GitHub's latest release,
// which INSTALL.md and the READMEs link to, is always one they all serve. Run
// again once they do, it makes the pre-release a release, the latest unless a
// newer version has one. publish:all runs it last. `--dry-run` makes every check
// and prints the release, but changes nothing on GitHub. Through the gh CLI,
// signed in to an account that can write to the repo.
import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawnSync } from 'child_process'
import {
    ROOT, ARTIFACTS, DESCRIPTION, RELEASE_DIR, SETTINGS, c, getManifest, readDescription, readPublishStatus, writePublishStatus,
    extensionChangedSince, buildFresh, releaseFile, sha256, amoAddonId, amoJwt, setupAbortHandler, startRun,
    finishRun, stop, listed,
} from './common.mjs'
import { STORE_NAMES, RELEASE_FILES, releaseNote, compareVersions } from './settings.mjs'

const DRY_RUN = process.argv.includes('--dry-run')
// How long to wait for Mozilla to sign the version, asking AMO this often. The
// tests shorten both.
const AMO_WAIT_MS = Number(process.env.RELEASE_AMO_WAIT_MS ?? 10 * 60 * 1000)
const AMO_POLL_MS = Number(process.env.RELEASE_AMO_POLL_MS ?? 30 * 1000)
const REPO = SETTINGS.githubRelease
const short = commit => String(commit).slice(0, 7)
const name = store => STORE_NAMES[store]

// gh's answer. Without gh there's no release, so the run stops.
function gh(args) {
    const r = spawnSync('gh', args, { cwd: ROOT, encoding: 'utf8' })
    if (r.error?.code === 'ENOENT') {
        stop('The GitHub release needs the gh CLI (https://cli.github.com), signed in with gh auth login.', '', 'gh not installed')
    }
    return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() }
}

function ghJson(args, what) {
    const r = gh(args)
    if (!r.ok) stop(`${what}: ${r.err || r.out}`, '', what)
    return JSON.parse(r.out)
}

// A gh command that changes the release. A dry run only says what it would run.
// `pushTag` pushes the tag by hand, for when GitHub wants gh's workflow permission.
function ghWrite(args, what, pushTag) {
    if (DRY_RUN) {
        console.log(c.dim(`  would run: gh ${args.join(' ')}`))
        return
    }
    const r = gh(args)
    if (r.ok) return
    const hint = /workflow/i.test(r.err)
        ? `GitHub wants gh's workflow permission to tag a commit whose workflow files differ from the default branch's. ` +
          `Push the tag with ${c.bold(pushTag)}, then run ${c.bold('yarn publish:release')} again.`
        : `Run ${c.bold('yarn publish:release')} again: it finishes the draft.`
    stop(`${what}: ${r.err || r.out}`, hint, what)
}

// The package `store` took, as kept when it took it. When no copy is kept (a
// version published before copies were kept, say) and the extension's code is
// still what the stores got, a fresh build of it.
function storePackage(store, status, commit) {
    const file = releaseFile(status.version, store)
    const kept = status.uploads?.[store]
    if (fs.existsSync(file)) {
        const bytes = fs.readFileSync(file)
        if (kept && sha256(bytes) === kept.sha256) return { store, file, bytes }
        stop(
            kept
                ? `${path.relative(ROOT, file)} isn't the package ${name(store)} got: it changed after the store took it.`
                : `${path.relative(ROOT, file)} can't be checked: .publish-status.json has no record of the package ${name(store)} got.`,
            "Delete it: the release then rebuilds it, while the extension's code is the one the stores got.",
            kept ? 'kept package changed' : 'kept package not recorded',
        )
    }
    if (extensionChangedSince(commit)) {
        stop(
            `No copy of the package ${name(store)} got is kept in ${RELEASE_DIR}/${status.version}/, ` +
                `and the extension's files have changed since ${short(commit)}, so it can't be rebuilt here.`,
            `Check out ${short(commit)} and run ${c.bold('yarn publish:release')} there.`,
            'kept package missing',
        )
    }
    console.log(c.yellow(`No copy of ${name(store)}'s package is kept here, so it's rebuilt from the same code (${short(commit)}).`))
    buildFresh(store)
    const bytes = fs.readFileSync(ARTIFACTS[store])
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, bytes)
    const latest = readPublishStatus()
    latest.uploads = { ...latest.uploads, [store]: { sha256: sha256(bytes), commit, rebuilt: true } }
    writePublishStatus(latest)
    return { store, file, bytes }
}

// AMO's record of the version's file: { status, url, hash }. A version AMO
// doesn't show (401 or 404: not uploaded, or still in review without the AMO
// keys) counts as not signed.
async function amoVersion(id, version) {
    const url = `https://addons.mozilla.org/api/v5/addons/addon/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}/`
    const { FIREFOX_JWT_ISSUER: issuer, FIREFOX_JWT_SECRET: secret } = process.env
    const headers = issuer && secret ? { Authorization: `JWT ${amoJwt(issuer, secret)}` } : {}
    let res
    try {
        res = await fetch(url, { headers })
    } catch (error) {
        return { status: `unreachable, ${error.message}` }
    }
    if (!res.ok) return { status: `HTTP ${res.status}` }
    const file = (await res.json().catch(() => ({}))).file || {}
    if (file.status === 'public' && /^sha256:[0-9a-f]{64}$/.test(file.hash) && /^https:\/\//.test(file.url)) {
        return { status: 'public', url: file.url, hash: file.hash.slice('sha256:'.length) }
    }
    return { status: file.status || 'no file yet' }
}

// The package Mozilla signed for the version, once it has signed it
async function signedPackage(version) {
    const id = amoAddonId()
    let amo = await amoVersion(id, version)
    const deadline = Date.now() + AMO_WAIT_MS
    while (amo.status !== 'public' && !DRY_RUN && Date.now() < deadline) {
        console.log(c.dim(`Waiting for Mozilla to sign ${version} (AMO: ${amo.status})...`))
        await new Promise(resolve => setTimeout(resolve, AMO_POLL_MS))
        amo = await amoVersion(id, version)
    }
    if (amo.status !== 'public') {
        stop(
            `Mozilla hasn't signed ${version} yet (AMO: ${amo.status}).`,
            `Run ${c.bold('yarn publish:release')} again once it has: AMO usually signs a version within minutes.`,
            'not signed yet',
        )
    }
    const file = releaseFile(version, 'firefox')
    if (fs.existsSync(file) && sha256(fs.readFileSync(file)) === amo.hash) return { store: 'firefox', file, bytes: fs.readFileSync(file) }
    const res = await fetch(amo.url).catch(error => stop(`Couldn't download the signed package from AMO: ${error.message}`, '', 'download failed'))
    if (!res.ok) stop(`Couldn't download the signed package from AMO: HTTP ${res.status}`, '', 'download failed')
    const bytes = Buffer.from(await res.arrayBuffer())
    if (sha256(bytes) !== amo.hash) {
        stop(`The package downloaded from AMO doesn't match AMO's hash for it (${amo.url}).`, 'Run it again.', 'signed package hash mismatch')
    }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, bytes)
    return { store: 'firefox', file, bytes }
}

// The version each store's listing serves now, asked as browsers and store pages
// ask: Chrome's update check, Edge Add-ons' product details, AMO's add-on. Each
// answers the version, or throws why it can't tell.
const LISTINGS = {
    async chrome() {
        const id = process.env.CHROME_EXTENSION_ID
        if (!id) throw new Error('CHROME_EXTENSION_ID is not set')
        const xml = await fetchText(
            `https://clients2.google.com/service/update2/crx?response=updatecheck&prodversion=999&acceptformat=crx3&x=id%3D${encodeURIComponent(id)}%26uc`,
        )
        const app = attributes(xml, 'app')
        const check = attributes(xml, 'updatecheck')
        if (app.appid !== id || app.status !== 'ok' || check.status !== 'ok') {
            throw new Error(`its update check answers ${check.status || app.status || 'nothing'} for ${id}`)
        }
        return check.version
    },
    async edge() {
        const id = SETTINGS.edgeCrxId
        const details = JSON.parse(await fetchText(`https://microsoftedge.microsoft.com/addons/getproductdetailsbycrxid/${id}`))
        if (details.crxId !== id) throw new Error(`it answers for ${details.crxId || 'no extension'}, not ${id}`)
        return details.version
    },
    async firefox() {
        const addon = JSON.parse(await fetchText(`https://addons.mozilla.org/api/v5/addons/addon/${encodeURIComponent(amoAddonId())}/`))
        return addon.current_version?.version
    },
}

async function fetchText(url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return res.text()
}

// The attributes of an XML answer's first `tag`, as { name: value }
function attributes(xml, tag) {
    const found = String(xml).match(new RegExp(`<${tag}\\s([^>]*)>`))
    return Object.fromEntries([...(found?.[1] || '').matchAll(/([\w:-]+)="([^"]*)"/g)].map(m => [m[1], m[2]]))
}

// The stores whose listing doesn't serve `version` yet (a newer one counts), each
// as { store, serves } or, when it can't tell, { store, error }
async function storesBehind(version) {
    console.log('\nWhat each store serves now:')
    const behind = []
    for (const store of SETTINGS.stores) {
        let answer
        try {
            const serves = await LISTINGS[store]()
            answer = /^\d+(\.\d+)*$/.test(serves || '') ? { serves } : { error: 'it answers no version' }
        } catch (error) {
            answer = { error: error.message }
        }
        console.log(`  ${name(store)}: ${answer.serves || `can't tell (${answer.error})`}`)
        if (answer.error || compareVersions(answer.serves, version) < 0) behind.push({ store, ...answer })
    }
    return behind
}

// The release's text: the version's note as the stores got it, then the files
function releaseText(note, files, commit, branch) {
    const forWhom = {
        chrome: SETTINGS.stores.includes('edge') ? 'Chrome and other Chromium browsers' : 'Chrome, Edge and other Chromium browsers',
        edge: 'Edge',
        firefox: 'Firefox, signed by Mozilla',
    }
    return [
        note,
        '',
        `The files the stores got, built from ${commit}. [How to install or update](https://github.com/${REPO}/blob/${branch}/INSTALL.md)`,
        '',
        '| File | For | SHA-256 |',
        '| --- | --- | --- |',
        ...files.map(f => `| ${RELEASE_FILES[f.store]} | ${forWhom[f.store]} | \`${sha256(f.bytes)}\` |`),
        '',
    ].join('\n')
}

// Stop unless GitHub's release holds exactly these files
function assertReleaseFiles(tag, files) {
    const held = ghJson(['release', 'view', tag, '--repo', REPO, '--json', 'assets'], `Can't read the ${tag} release`).assets || []
    const want = new Map(files.map(f => [RELEASE_FILES[f.store], f.bytes]))
    for (const [file, bytes] of want) {
        const asset = held.find(a => a.name === file)
        const same = asset && asset.size === bytes.length && (!asset.digest || asset.digest === `sha256:${sha256(bytes)}`)
        if (!same) stop(`GitHub's ${tag} release doesn't hold ${file} as it is here.`, `Run ${c.bold('yarn publish:release')} again.`, 'release files differ')
    }
    const others = held.filter(a => !want.has(a.name)).map(a => a.name)
    if (others.length) stop(`GitHub's ${tag} release holds files this one doesn't: ${others.join(', ')}.`, 'Remove them there, then run it again.', 'release has other files')
}

async function main() {
    setupAbortHandler()
    const { version } = getManifest()
    const tag = `v${version}`
    const status = readPublishStatus()
    console.log(c.cyan(`🚀 GitHub release ${tag} in ${REPO}${DRY_RUN ? ' (dry run: nothing changes on GitHub)' : ''}`))

    const missing = SETTINGS.stores.filter(store => !status.published[store])
    if (missing.length) {
        stop(
            `${missing.map(name).join(', ')} ${missing.length > 1 ? "haven't" : "hasn't"} got ${version} yet, and the release holds what every store got.`,
            `Run ${c.bold('yarn publish:all')} first.`,
        )
    }
    if (status.release && !status.release.prerelease) {
        console.log(c.green(`✔ ${version} is already released: ${status.release.url}`))
        return
    }
    if (!DRY_RUN) startRun('github')
    const commit = status.commit

    // The account gh uses can write to the repo
    const repo = ghJson(['repo', 'view', REPO, '--json', 'viewerPermission,defaultBranchRef'], `Can't read ${REPO} on GitHub`)
    if (!['ADMIN', 'MAINTAIN', 'WRITE'].includes(repo.viewerPermission)) {
        stop(
            `gh's account can't make releases in ${REPO} (its permission there: ${repo.viewerPermission || 'none'}).`,
            'gh auth status shows the accounts it has, and gh auth switch picks another.',
            'no write access to the repo',
        )
    }
    const branch = repo.defaultBranchRef?.name
    // The commit the stores got, on GitHub's default branch. Pushing is yours.
    const compare = gh(['api', `repos/${REPO}/compare/${commit}...${branch}`, '--jq', '.status'])
    if (!compare.ok || !['ahead', 'identical'].includes(compare.out)) {
        stop(
            `${short(commit)}, the commit the stores got, isn't on GitHub's ${branch} yet.`,
            `Push it, then run ${c.bold('yarn publish:release')}.`,
            'commit not on GitHub',
        )
    }
    // A tag for this version must be that commit. One already there (pushed by
    // hand, say) is used as it is, naming no target: a target whose workflow files
    // differ from the default branch's makes GitHub want gh's workflow permission.
    const tagged = gh(['api', `repos/${REPO}/commits/${tag}`, '--jq', '.sha'])
    if (tagged.ok && tagged.out !== commit) {
        stop(
            `The tag ${tag} on GitHub is at ${short(tagged.out)}, not ${short(commit)}, the commit the stores got.`,
            'Delete or move that tag on GitHub, then run it again.',
            'tag at another commit',
        )
    }
    const target = tagged.ok ? [] : ['--target', commit]
    const pushTag = `git push origin ${commit}:refs/tags/${tag}`
    // A release made already (a pre-release an earlier run made, say), or a draft an earlier run left
    const found = gh(['release', 'view', tag, '--repo', REPO, '--json', 'isDraft,isPrerelease,url'])
    if (!found.ok && !/release not found/i.test(found.err)) stop(`Can't read the ${tag} release: ${found.err}`, '', "can't read the release")
    const existing = found.ok ? JSON.parse(found.out) : null

    const files = []
    for (const store of SETTINGS.stores) files.push(store === 'firefox' ? await signedPackage(version) : storePackage(store, status, commit))

    if (existing && !existing.isDraft && !existing.isPrerelease) {
        // Made by hand, or by a run that stopped before recording it
        assertReleaseFiles(tag, files)
        if (!DRY_RUN) record('released', tag, existing.url, commit)
        console.log(c.green(`✔ GitHub already has ${tag} with these files: ${existing.url}`))
        return
    }

    // GitHub's latest release is one every store serves. Until they all serve
    // this version, it's a pre-release, which is never Latest.
    const behind = await storesBehind(version)
    const waiting = listed(behind.map(b => name(b.store)))
    const serve = behind.length === 1 ? 'serves' : 'serve'
    const releases = ghJson(
        ['release', 'list', '--repo', REPO, '--json', 'tagName,isDraft,isPrerelease', '--limit', '100'],
        `Can't list ${REPO}'s releases`,
    )
    // A release of a newer version keeps Latest
    const newer = releases.some(r => !r.isDraft && !r.isPrerelease && /^v\d+(\.\d+)*$/.test(r.tagName) && compareVersions(r.tagName.slice(1), version) > 0)
    const latest = !behind.length && !newer

    if (existing && !existing.isDraft) {
        // A pre-release: a release once every store serves the version
        assertReleaseFiles(tag, files)
        if (behind.length) {
            if (!DRY_RUN) record('waiting', tag, existing.url, commit, behind)
            console.log('\n' + c.yellow(`${tag} stays a pre-release until ${waiting} ${serve} ${version}: ${existing.url}`))
            console.log(`Run ${c.bold('yarn publish:release')} again once ${behind.length === 1 ? 'it does' : 'they do'}.`)
            return
        }
        ghWrite(['release', 'edit', tag, '--repo', REPO, '--prerelease=false', `--latest=${latest}`], "Couldn't make the pre-release a release", pushTag)
        if (DRY_RUN) {
            console.log('\n' + c.green(`✔ Dry run: every store serves ${version}, so ${tag} is ready to be a release${latest ? ', the latest' : ''}. Nothing changed on GitHub.`))
            return
        }
        const url = assertPublished(tag, commit, false)
        record('released', tag, url, commit)
        console.log('\n' + c.green(`✔ Every store serves ${version}, so ${tag} is a release now${latest ? ', the latest' : ''}: ${url}`))
        return
    }

    // The note as STORE_DESCRIPTION.txt words it now, which the listings get (a
    // note the extension doesn't show can be reworded after a store took it),
    // else as the commit the stores got had it
    const noteIn = text => releaseNote(text, version, SETTINGS.versionLine)
    const note = noteIn(readDescription()) || noteIn(git('show', `${commit}:${DESCRIPTION}`))
    const text = releaseText(note, files, commit, branch)
    const how = behind.length ? `a pre-release until ${waiting} ${serve} it` : latest ? 'marked Latest' : 'not Latest: a newer version has a release'
    console.log(`\n${c.bold(tag)} at ${commit} (on ${branch}), ${how}:`)
    for (const f of files) console.log(`  ${RELEASE_FILES[f.store].padEnd(12)} ${String(f.bytes.length).padStart(9)} bytes  sha256 ${sha256(f.bytes)}`)
    console.log(c.dim(text.replace(/^/gm, '  | ')))

    const textFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'release-')), 'notes.md')
    fs.writeFileSync(textFile, text)
    const paths = files.map(f => f.file)
    if (existing) ghWrite(['release', 'upload', tag, '--repo', REPO, '--clobber', ...paths], 'Uploading to the draft failed', pushTag)
    else ghWrite(['release', 'create', tag, '--repo', REPO, '--draft', ...target, '--title', version, '--notes-file', textFile, ...paths], "Couldn't make the draft", pushTag)
    const kind = behind.length ? ['--prerelease', '--latest=false'] : [`--latest=${latest}`]
    if (DRY_RUN) {
        console.log(c.dim(`  would check the draft's files on GitHub, then run: gh release edit ${tag} --repo ${REPO} --draft=false ${kind.join(' ')} ...`))
        console.log('\n' + c.green(`✔ Dry run: ${tag} is ready to release${behind.length ? ' as a pre-release' : ''}. Nothing changed on GitHub.`))
        return
    }
    assertReleaseFiles(tag, files)
    ghWrite(
        ['release', 'edit', tag, '--repo', REPO, '--draft=false', ...target, '--title', version, '--notes-file', textFile, ...kind],
        "Couldn't publish the draft",
        pushTag,
    )
    const url = assertPublished(tag, commit, behind.length > 0)
    if (!behind.length) {
        record('released', tag, url, commit)
        console.log('\n' + c.green(`✔ Released ${tag}: ${url}`))
        return
    }
    record('prereleased', tag, url, commit, behind)
    console.log('\n' + c.green(`✔ Released ${tag} as a pre-release: ${url}`))
    console.log(`Once ${waiting} ${serve} ${version}, run ${c.bold('yarn publish:release')}: it makes ${tag} a release${newer ? '' : ', the latest'}.`)
}

// Stop unless GitHub's release is published at `commit`, as a pre-release or not.
// Its address.
function assertPublished(tag, commit, prerelease) {
    const made = ghJson(['release', 'view', tag, '--repo', REPO, '--json', 'isDraft,isPrerelease,url'], `Can't read the ${tag} release`)
    const at = gh(['api', `repos/${REPO}/commits/${tag}`, '--jq', '.sha']).out
    if (made.isDraft || made.isPrerelease !== prerelease || at !== commit) {
        stop(`GitHub's ${tag} release isn't published${prerelease ? ' as a pre-release' : ''} at ${short(commit)}: check ${made.url}.`, '', 'release not published')
    }
    return made.url
}

function git(...args) {
    return spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' }).stdout || ''
}

// The release in .publish-status.json and the publish log. `behind`: the stores
// that don't serve the version yet, while it's a pre-release.
function record(event, tag, url, commit, behind = []) {
    const status = readPublishStatus()
    const waiting = behind.map(b => b.store)
    status.release = { tag, url, commit, at: new Date().toISOString(), ...(waiting.length && { prerelease: true, waiting }) }
    writePublishStatus(status)
    finishRun('github', event, { url, ...(waiting.length && { waiting }) })
}

main().catch(e => stop(`GitHub release failed: ${e.message || e}`, '', String(e.message || e).slice(0, 200)))
