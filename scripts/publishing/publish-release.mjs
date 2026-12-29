// Synced from the shared source (see shared.json): change it there, not here.
//
// The version's GitHub release (shared.json's githubRelease), so people can
// install it from outside the stores: the packages Chrome and Edge took, kept in
// release-files/ when each store took them, and the Firefox package Mozilla
// signed, downloaded from AMO once it's signed and checked against AMO's hash. It
// waits until every store has the version. `--without-edge` goes ahead without Edge,
// with a package built from the same code: publish:all does that by itself when Edge
// is stuck, and the same for Chrome. It tags the commit the stores got on GitHub's
// default branch. When that commit isn't there yet, it pushes it there first
// (pushCommit): that commit alone, only as a fast-forward of GitHub's branch, and
// only when your own branch of that name has it. Otherwise it stops, and the push is
// yours. It pushes the shared source's commits this version's synced files come from
// too (pushShared). The release is made as a draft, its files checked on GitHub, then
// published, so the latest release always has every file. It's the latest at once,
// while a store may still be reviewing the version: one a store refuses is pulled
// back by hand, by making its release a pre-release, which GitHub never makes the
// latest, or deleting it. publish:all runs it last. `--dry-run` makes every check
// and prints the release and the push, but changes nothing on GitHub. Through the gh
// CLI, signed in to an account that can write to the repo, and git, which pushes to
// origin.
import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawnSync } from 'child_process'
import {
    ROOT, ARTIFACTS, DESCRIPTION, RELEASE_DIR, SETTINGS, c, getManifest, assertArgs, readDescription, readPublishStatus,
    writePublishStatus, extensionChangedSince, buildFresh, releaseFile, sha256, amoAddonId, amoJwt, setupAbortHandler, startRun,
    finishRun, logPublishEvent, stop, DRY_RUN,
} from './common.mjs'
import { STORE_NAMES, RELEASE_FILES, listStores, releaseNote, compareVersions } from './settings.mjs'

// How long to wait for Mozilla to sign the version, asking AMO this often. The
// tests shorten both.
const AMO_WAIT_MS = Number(process.env.RELEASE_AMO_WAIT_MS ?? 10 * 60 * 1000)
const AMO_POLL_MS = Number(process.env.RELEASE_AMO_POLL_MS ?? 30 * 1000)
const REPO = SETTINGS.githubRelease
const short = commit => String(commit).slice(0, 7)
const name = store => STORE_NAMES[store]
// The stores it can go ahead without. Not Firefox: its file is the one Mozilla signed.
const flagFor = store => `--without-${store}`
const OPTIONAL = SETTINGS.stores.filter(store => store !== 'firefox')
// This command, as it was run
const COMMAND = c.bold(['yarn publish:release', ...process.argv.slice(2).filter(arg => arg.startsWith('--without-'))].join(' '))
const commits = n => `${n} commit${n === 1 ? '' : 's'}`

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
          `Push the tag with ${c.bold(pushTag)}, then run ${COMMAND} again.`
        : `Run ${COMMAND} again: it finishes the draft.`
    stop(`${what}: ${r.err || r.out}`, hint, what)
}

// Whether `commit` is on GitHub's `branch`, by GitHub's own answer
function onGitHub(commit, branch) {
    const compare = gh(['api', `repos/${REPO}/compare/${commit}...${branch}`, '--jq', '.status'])
    return compare.ok && ['ahead', 'identical'].includes(compare.out)
}

// Whether a push to origin goes to the release's repo, and nowhere else: every URL
// git pushes origin to ends in its owner/name, on any host (an ssh alias, say)
function originIsRepo() {
    const urls = git('config', '--get-all', 'remote.origin.pushurl').out || git('config', '--get-all', 'remote.origin.url').out
    const repoOf = url => url.replace(/\/+$/, '').replace(/\.git$/, '').split(/[/:]/).slice(-2).join('/').toLowerCase()
    const list = urls.split('\n').filter(Boolean)
    return list.length > 0 && list.every(url => repoOf(url) === REPO.toLowerCase())
}

// Push one commit alone, never forced, from the repository in `folder` to `branch` at its
// origin, which is at `tip` now. `what` and `where` name the commit and the branch, and
// `logged` the branch in the log. Returns why it couldn't, if so. A dry run says what it
// would push.
function push(sha, { folder = ROOT, branch, tip, what, where, logged }) {
    const here = (...args) => git('-C', folder, ...args)
    if (!here('merge-base', '--is-ancestor', tip, sha).ok) {
        return { why: `${where} has commits it doesn't build on, so pushing it wouldn't be a fast-forward` }
    }
    const count = Number(here('rev-list', '--count', `${tip}..${sha}`).out)
    const said = `${short(sha)}, ${what}, to ${where}: ${commits(count)} GitHub doesn't have yet`
    const args = ['push', '--no-follow-tags', 'origin', `${sha}:refs/heads/${branch}`]
    if (DRY_RUN) {
        console.log(c.dim(`  would push ${said}`))
        console.log(c.dim(`  would run: git ${folder === ROOT ? '' : `-C ${path.relative(ROOT, folder)} `}${args.join(' ')}`))
        return null
    }
    console.log(c.cyan(`⬆ Pushing ${said}.`))
    const pushed = spawnSync('git', args, { cwd: folder, stdio: 'inherit' })
    if (pushed.signal === 'SIGINT') process.exit(130)
    if (pushed.status !== 0) return { why: 'the push failed (git says why above)', reason: 'push failed' }
    logPublishEvent({ store: 'github', event: 'pushed', commit: short(sha), branch: logged, commits: count })
    return null
}

// Push the commit the stores got to GitHub's default branch, where the release's
// tag goes: that commit alone (never a branch's tip, never forced), and only when
// origin is the release's repo, your own `branch` has the commit, and it's a
// fast-forward of GitHub's. Otherwise the run stops, and the push is yours. A dry
// run says what it would push.
function pushCommit(commit, branch) {
    const leave = (why, reason = `commit not on GitHub: ${why}`) =>
        stop(
            `${short(commit)}, the commit the stores got, isn't on GitHub's ${branch} yet. It wasn't pushed: ${why}.`,
            `Push it, then run ${COMMAND}.`,
            reason,
        )
    const sha = git('rev-parse', '--verify', '--quiet', `${commit}^{commit}`).out
    if (!sha) leave("this clone doesn't have it")
    if (!originIsRepo()) leave(`origin here isn't ${REPO}`)
    if (!git('merge-base', '--is-ancestor', sha, `refs/heads/${branch}`).ok) leave(`your ${branch} doesn't have it`)
    // GitHub's branch as git sees it, at the remote the push goes to
    const listed = git('ls-remote', 'origin', `refs/heads/${branch}`)
    const tip = listed.out.split('\n').map(line => line.split('\t')).find(([, ref]) => ref === `refs/heads/${branch}`)?.[0]
    if (!tip) leave(`git couldn't read GitHub's ${branch} (${listed.ok ? 'no such branch' : listed.err.split('\n')[0] || 'no answer'})`)
    // There already, though GitHub's answer above didn't say so
    if (git('merge-base', '--is-ancestor', sha, tip).ok) return
    const kept = push(sha, { branch, tip, what: 'the commit the stores got', where: `GitHub's ${branch}`, logged: branch })
    if (kept) leave(kept.why, kept.reason)
    if (DRY_RUN) return
    if (!onGitHub(sha, branch)) {
        stop(
            `${short(sha)} was pushed, but GitHub doesn't show it on ${branch} yet.`,
            `Run ${COMMAND} again in a minute.`,
            'pushed commit not on GitHub yet',
        )
    }
    console.log(c.green(`✔ GitHub's ${branch} is at ${short(sha)} now.`))
}

// The shared source, which the files in shared.lock.json are synced from: the folder
// beside this repo (beside its main checkout, for a worktree) whose targets.json lists
// it. There's none beside anyone else's clone.
function sharedSource() {
    const home = path.dirname(path.resolve(ROOT, git('rev-parse', '--git-common-dir').out))
    const lists = folder => {
        try {
            return JSON.parse(fs.readFileSync(path.join(folder, 'targets.json'), 'utf8')).targets.some(target => path.resolve(folder, target) === home)
        } catch {
            return false // it has none, or it's another project's
        }
    }
    const beside = path.dirname(home)
    return fs.readdirSync(beside).map(folder => path.join(beside, folder)).find(lists)
}

// Each file's content in a commit, as git's id of it, which is the same in every repository
const contents = (folder, commit) =>
    new Map(git('-C', folder, 'ls-tree', '-r', commit).out.split('\n').map(line => line.split('\t')).map(([about, file]) => [file, about.split(' ')[2]]))

// Push the shared source's commits that this version has, to its own GitHub repository:
// up to the last one that changed the modules this repo takes and has their files as
// they are at `commit`, never a later one. This doesn't hold up the release: what isn't
// pushed goes with the next one.
function pushShared(commit) {
    const folder = sharedSource()
    if (!folder) return
    const called = path.basename(folder)
    const there = (...args) => git('-C', folder, ...args)
    const leave = why => console.log(c.yellow(`⚠ ${called}'s commits for this version weren't pushed: ${why}. The release goes on, and the next one tries again.`))

    const { modules } = JSON.parse(git('show', `${commit}:shared.lock.json`).out)
    const ours = contents(ROOT, commit)
    const synced = Object.entries(modules).flatMap(([module, files]) => Object.keys(files).map(file => [`modules/${module}/files/${file}`, ours.get(file)]))
    const isSource = other => {
        const theirs = contents(folder, other)
        return synced.every(([file, content]) => theirs.get(file) === content)
    }
    // Its default branch on GitHub, and the commit that's at
    const [, branch, tip] = there('ls-remote', '--symref', 'origin', 'HEAD').out.match(/^ref: refs\/heads\/(\S+)\tHEAD\n(\w+)\tHEAD/) || []
    if (!tip) return leave("git couldn't read its repository on GitHub")
    // One pushed from another clone, which this one hasn't seen
    if (!there('cat-file', '-e', tip).ok) there('fetch', '--quiet', '--no-tags', 'origin', branch)
    const changes = there('rev-list', `refs/heads/${branch}`, '--', ...Object.keys(modules).map(module => `modules/${module}`)).out
    const source = changes.split('\n').filter(Boolean).find(isSource)
    if (!source) return leave(`its ${branch} here has no commit with this version's shared files`)
    if (there('merge-base', '--is-ancestor', source, tip).ok) return
    const where = `${called}'s ${branch}`
    const kept = push(source, { folder, branch, tip, what: "which this version's shared files come from", where: `${where} on GitHub`, logged: where })
    if (kept) return leave(kept.why)
    if (!DRY_RUN) console.log(c.green(`✔ ${where} is at ${short(source)} on GitHub now.`))
}

// The package `store` took, as kept when it took it. When no copy is kept (the store
// hasn't taken it, say) and the extension's code is still what the stores got, a fresh
// build of it.
async function storePackage(store, status, commit) {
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
            `No copy of ${name(store)}'s package is kept in ${RELEASE_DIR}/${status.version}/, ` +
                `and the extension's files have changed since ${short(commit)}, so it can't be rebuilt here.`,
            `Check out ${short(commit)} and run ${COMMAND} there.`,
            'kept package missing',
        )
    }
    const why = status.published[store] ? `No copy of ${name(store)}'s package is kept here, so it's rebuilt` : `${name(store)} hasn't got ${status.version}, so its package is built`
    console.log(c.yellow(`${why} from the same code (${short(commit)}).`))
    await buildFresh(store)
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
            `Run ${COMMAND} again once it has: AMO usually signs a version within minutes.`,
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

// The release's text: the version's note as the stores got it, then the files
function releaseText(note, files, commit, branch, without) {
    const forWhom = {
        chrome: SETTINGS.stores.includes('edge') ? 'Chrome and other Chromium browsers' : 'Chrome, Edge and other Chromium browsers',
        edge: 'Edge',
        firefox: 'Firefox, signed by Mozilla',
    }
    return [
        note,
        '',
        `The files ${without.length ? 'for each browser' : 'the stores got'}, built from ${commit}. [How to install or update](https://github.com/${REPO}/blob/${branch}/INSTALL.md)`,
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
        if (!same) stop(`GitHub's ${tag} release doesn't hold ${file} as it is here.`, `Run ${COMMAND} again.`, 'release files differ')
    }
    const others = held.filter(a => !want.has(a.name)).map(a => a.name)
    if (others.length) stop(`GitHub's ${tag} release holds files this one doesn't: ${others.join(', ')}.`, 'Remove them there, then run it again.', 'release has other files')
}

// What GitHub says of the repo, once it's clear that gh's account can write to it
function writableRepo() {
    const repo = ghJson(['repo', 'view', REPO, '--json', 'viewerPermission,defaultBranchRef'], `Can't read ${REPO} on GitHub`)
    if (['ADMIN', 'MAINTAIN', 'WRITE'].includes(repo.viewerPermission)) return repo
    return stop(
        `gh's account can't make releases in ${REPO} (its permission there: ${repo.viewerPermission || 'none'}).`,
        'gh auth status shows the accounts it has, and gh auth switch picks another.',
        'no write access to the repo',
    )
}

async function main() {
    assertArgs(OPTIONAL.map(flagFor))
    setupAbortHandler()
    const { version } = getManifest()
    const tag = `v${version}`
    const status = readPublishStatus()
    console.log(c.cyan(`🚀 GitHub release ${tag} in ${REPO}${DRY_RUN ? ' (dry run: nothing changes on GitHub)' : ''}`))

    const lacking = SETTINGS.stores.filter(store => !status.published[store])
    const isBegun = lacking.length < SETTINGS.stores.length
    const without = isBegun ? lacking.filter(store => process.argv.includes(flagFor(store))) : []
    const missing = lacking.filter(store => !without.includes(store))
    // The end of publish:all's dry run, with no release to make: whether gh could make one
    if (DRY_RUN && process.env.PUBLISH_ALL && (missing.length || status.release)) {
        writableRepo()
        console.log(c.green(`✔ gh's account can make releases in ${REPO}`))
        return
    }
    // Whichever stores it was made without
    if (status.release) {
        console.log(c.green(`✔ ${version} is already released: ${status.release.url}`))
        return
    }
    if (missing.length) {
        const flags = isBegun && missing.every(store => OPTIONAL.includes(store)) ? lacking.map(flagFor) : []
        const goesOn = flags.length ? `, or ${c.bold(`yarn publish:release ${flags.join(' ')}`)} to release it without ${listStores(lacking)}` : ''
        stop(`${listStores(missing)} ${missing.length > 1 ? "haven't" : "hasn't"} got ${version} yet.`, `Run ${c.bold('yarn publish:all')} first${goesOn}.`)
    }
    if (!DRY_RUN) startRun('github')
    const commit = status.commit

    const branch = writableRepo().defaultBranchRef?.name
    if (!branch) stop(`${REPO} has no default branch on GitHub yet.`, 'Push its first commit, then run it again.', 'no default branch')
    // The commit the stores got, on GitHub's default branch: pushed there now when
    // it isn't yet
    if (!onGitHub(commit, branch)) pushCommit(commit, branch)
    try {
        pushShared(commit)
    } catch (e) {
        console.log(c.yellow(`⚠ Couldn't tell which of the shared source's commits this version has: ${e.message}. The release goes on.`))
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
    // A release made already, or a draft an earlier run left
    const found = gh(['release', 'view', tag, '--repo', REPO, '--json', 'isDraft,url'])
    if (!found.ok && !/release not found/i.test(found.err)) stop(`Can't read the ${tag} release: ${found.err}`, '', "can't read the release")
    const existing = found.ok ? JSON.parse(found.out) : null

    const files = []
    for (const store of SETTINGS.stores) files.push(await (store === 'firefox' ? signedPackage(version) : storePackage(store, status, commit)))

    if (existing && !existing.isDraft) {
        // Made by hand, or by a run that stopped before recording it
        assertReleaseFiles(tag, files)
        if (!DRY_RUN) record(tag, existing.url, commit, without)
        console.log(c.green(`✔ GitHub already has ${tag} with these files: ${existing.url}`))
        return
    }

    // The note as STORE_DESCRIPTION.txt words it now, which the listings get (a
    // note the extension doesn't show can be reworded after a store took it),
    // else as the commit the stores got had it
    const noteIn = text => releaseNote(text, version, SETTINGS.versionLine)
    const note = noteIn(readDescription()) || noteIn(git('show', `${commit}:${DESCRIPTION}`).out)
    const text = releaseText(note, files, commit, branch, without)
    const releases = ghJson(
        ['release', 'list', '--repo', REPO, '--json', 'tagName,isDraft,isPrerelease', '--limit', '100'],
        `Can't list ${REPO}'s releases`,
    )
    // A release of a newer version keeps Latest. A pre-release (a version pulled
    // back after a store refused it) doesn't: GitHub never makes one the latest.
    const latest = !releases.some(
        r => !r.isDraft && !r.isPrerelease && /^v\d+(\.\d+)*$/.test(r.tagName) && compareVersions(r.tagName.slice(1), version) > 0,
    )

    console.log(`\n${c.bold(tag)} at ${commit} (on ${branch})${latest ? ', marked Latest' : ''}:`)
    for (const f of files) console.log(`  ${RELEASE_FILES[f.store].padEnd(12)} ${String(f.bytes.length).padStart(9)} bytes  sha256 ${sha256(f.bytes)}`)
    console.log(c.dim(text.replace(/^/gm, '  | ')))

    const textFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'release-')), 'notes.md')
    fs.writeFileSync(textFile, text)
    const paths = files.map(f => f.file)
    if (existing) ghWrite(['release', 'upload', tag, '--repo', REPO, '--clobber', ...paths], 'Uploading to the draft failed', pushTag)
    else ghWrite(['release', 'create', tag, '--repo', REPO, '--draft', ...target, '--title', version, '--notes-file', textFile, ...paths], "Couldn't make the draft", pushTag)
    if (DRY_RUN) {
        console.log(c.dim(`  would check the draft's files on GitHub, then run: gh release edit ${tag} --repo ${REPO} --draft=false --latest=${latest} ...`))
        console.log('\n' + c.green(`✔ Dry run: ${tag} is ready to release. Nothing changed on GitHub.`))
        return
    }
    assertReleaseFiles(tag, files)
    ghWrite(
        ['release', 'edit', tag, '--repo', REPO, '--draft=false', ...target, '--title', version, '--notes-file', textFile, `--latest=${latest}`],
        "Couldn't publish the draft",
        pushTag,
    )
    const made = ghJson(['release', 'view', tag, '--repo', REPO, '--json', 'isDraft,url'], `Can't read the ${tag} release`)
    const at = gh(['api', `repos/${REPO}/commits/${tag}`, '--jq', '.sha']).out
    if (made.isDraft || at !== commit) stop(`GitHub's ${tag} release isn't published at ${short(commit)}: check ${made.url}.`, '', 'release not published')
    record(tag, made.url, commit, without)
    console.log('\n' + c.green(`✔ Released ${tag}${without.length ? ` without ${listStores(without)}` : ''}: ${made.url}`))
}

function git(...args) {
    const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' })
    return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() }
}

function record(tag, url, commit, without) {
    const lacked = without.length ? { without } : {}
    const status = readPublishStatus()
    status.release = { tag, url, commit, at: new Date().toISOString(), ...lacked }
    writePublishStatus(status)
    finishRun('github', 'released', { url, ...lacked })
}

main().catch(e => stop(`GitHub release failed: ${e.message || e}`, '', String(e.message || e).slice(0, 200)))
