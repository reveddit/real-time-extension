// Synced from the shared source (see shared.json): change it there, not here.
//
// What the publish tests share. They run the real publish scripts in a scratch git
// repo set up with this repo's publish settings (shared.json) and its .gitignore,
// against a fake yarn (the checks and the builds), fake pbcopy and open, a fake gh
// for the GitHub release, a bare repo standing in for GitHub's copy of the code,
// which the release pushes to, a fake web-ext package for AMO, a fake Chrome with
// the stores' forms in it, and a fetch stub for the stores' APIs. The shared source runs them with each case in
// PUBLISH_TEST_CASES instead. The tests are in three files, which vitest runs side by
// side: publish.test.mjs, publish-forms.test.mjs for the stores' forms, and
// publish-release.test.mjs for the GitHub release.
import { beforeEach, afterEach } from 'vitest'
import { execFileSync, spawn, spawnSync } from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import { versionLineExample } from '../settings.mjs'

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SCRIPTS = [
    'scripts/lib/env.mjs',
    ...[
        'settings', 'common', 'publish-all', 'publish-chrome', 'publish-edge', 'publish-firefox', 'publish-release', 'publish-log',
        'publish-forms', 'listing', 'store-forms', 'publishing-chrome', 'chrome-api',
    ].map(name => `scripts/publishing/${name}.mjs`),
]
export const SLOW = { timeout: 60_000 }
export const VERSION = '1.2.3'
// The package AMO's stub says Mozilla signed
export const XPI = 'signed by Mozilla\n'
export const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
export const NAMES = { chrome: 'Chrome', edge: 'Edge', firefox: 'Firefox' }
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']
// Without the GIT_* variables git hands a hook (GIT_INDEX_FILE, and GIT_DIR in a
// worktree), which would point the scratch repo's git at the real one when a
// pre-commit hook runs these tests. GIT_ALLOW_PROTOCOL: git reaches only local
// paths, so no push or fetch here, or in the scripts, can reach a real remote.
export const GIT_ENV = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
    GIT_ALLOW_PROTOCOL: 'file',
}

// The settings under test: this repo's own, or each case the shared source lists
export const CASES = process.env.PUBLISH_TEST_CASES
    ? JSON.parse(fs.readFileSync(process.env.PUBLISH_TEST_CASES, 'utf8'))
    : [
          {
              name: "this repo's shared.json",
              settings: JSON.parse(fs.readFileSync(path.join(ROOT, 'shared.json'), 'utf8')).modules.publish,
              gitignore: fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8'),
              repo: true,
          },
      ]

// pbcopy: FAKE_REWORD_ON_COPY edits the description the first time, as you might
// while a listing step waits
const FAKE_PBCOPY = `#!/bin/sh
cat > /dev/null
echo pbcopy >> "$FAKE_LOG"
if [ -n "$FAKE_REWORD_ON_COPY" ] && [ ! -e "$FAKE_LOG.reworded" ]; then
    : > "$FAKE_LOG.reworded"
    echo 'Reworded while the listing step waited.' >> STORE_DESCRIPTION.txt
fi
`
// open: a browser it starts gets its environment
const FAKE_OPEN = `#!/bin/sh
echo "open $*" >> "$FAKE_LOG"
if env | grep -qE '^(CHROME|EDGE|FIREFOX|SECRET)_'; then echo 'SECRETS in your own browser' >> "$FAKE_LOG"; fi
`

// The publishing Chrome, as far as the scripts can tell. It speaks Chrome's protocol
// over the pipe, and answers what store-forms.mjs asks a page as the stores' forms
// would, with each store's draft kept in $FAKE_FORMS: { chrome: { box: text }, edge }.
// (The shared source's tests ask real pages the same.) It logs each save, any button
// pressed but the ones that save, and any of the scripts' secrets it was started with.
// FAKE_DASHBOARD, one or more of these, at one store alone when it's named
// (blank@edge): signed-out (until someone signs in), other-account (it can't open the
// extension), forgets (a save isn't kept), blank (a page without its form), locked
// (its boxes are closed), asks (the privacy form has a question nobody answered),
// in-review and unlisted (what the list of extensions says of it, or that it isn't
// there), no-list (that page doesn't open). And for all of them: open (a window of it is open already, so this one hands
// over to it and quits) and open-once (you quit that window after the first try).
// FAKE_EDIT_ON_SAVE names a file you edit as the first save goes in: a line more, or
// its last line gone with FAKE_EDIT=empty. Without the pipe it's the window you sign in
// with: open until it's told to quit, or, in CI, as if you had quit it yourself.
const FAKE_CHROME = `#!/usr/bin/env node
import fs from 'fs'
const args = process.argv.slice(2)
const log = line => fs.appendFileSync(process.env.FAKE_LOG, line + '\\n')
const profile = args.find(a => a.startsWith('--user-data-dir=')).split('=')[1]
const secrets = Object.keys(process.env).filter(name => /^(CHROME|EDGE|FIREFOX|SECRET)_/.test(name))
if (secrets.length) log('SECRETS in the browser: ' + secrets.join(' '))
if (!args.includes('--remote-debugging-pipe')) {
    for (const file of ['Local State', 'signed-in']) fs.writeFileSync(profile + '/' + file, '')
    log('sign-in window ' + args.filter(a => a.startsWith('https:')).join(' '))
    if (process.env.CI) process.exit(0)
    setInterval(() => {}, 1000)
} else {
    const modes = (process.env.FAKE_DASHBOARD || '').split(',')
    const mode = name => modes.includes(name) || modes.includes(name + '@' + store)
    if (modes.includes('open')) process.exit(0)
    const tried = profile + '/tried'
    if (modes.includes('open-once') && !fs.existsSync(tried)) {
        fs.writeFileSync(tried, '')
        process.exit(0)
    }
    const forms = JSON.parse(fs.readFileSync(process.env.FAKE_FORMS, 'utf8'))
    let at, store, opened, typed, saved
    const page = {
        read() {
            const seen = { origin: at.origin, path: at.pathname, status: 200, boxes: [], ticks: ['on: I certify'], buttons: [] }
            if (mode('signed-out') && !fs.existsSync(profile + '/signed-in')) return { ...seen, origin: 'https://sign-in.invalid' }
            // The second Google account signed in there has the extension
            if (at.pathname.startsWith('/u/0/') || mode('other-account')) return { ...seen, status: 404 }
            if (!opened || mode('blank')) return seen
            const privacy = at.pathname.endsWith('/privacy')
            const names = Object.keys(forms[store]).filter(name => (name === 'Description') !== privacy)
            const asked = privacy && mode('asks') ? [{ name: 'Describe the other user data', value: '', open: true }] : []
            return { ...seen, boxes: [...names.map(name => ({ name, value: typed[name] ?? forms[store][name], open: !mode('locked') })), ...asked] }
        },
        row: () => (mode('unlisted') ? [] : ['An extension', mode('in-review') ? 'In review' : 'In the Store']),
        fill({ name, text }) {
            typed[name] = text
            return true
        },
        press({ name, pattern }) {
            if (pattern) {
                opened = true
                return 'pressed'
            }
            log((/^Save /.test(name) ? 'saved ' + store + ': ' : 'PRESSED ' + name + ': ') + Object.keys(typed).join(', '))
            if (!mode('forgets')) Object.assign(forms[store], typed)
            fs.writeFileSync(process.env.FAKE_FORMS, JSON.stringify(forms))
            const edited = process.env.FAKE_LOG + '.edited'
            if (process.env.FAKE_EDIT_ON_SAVE && !fs.existsSync(edited)) {
                fs.writeFileSync(edited, '')
                const file = process.env.FAKE_EDIT_ON_SAVE
                const text = fs.readFileSync(file, 'utf8')
                fs.writeFileSync(file, process.env.FAKE_EDIT === 'empty' ? text.trimEnd().split('\\n').slice(0, -1).join('\\n') : text + '\\nEdited meanwhile.\\n')
            }
            saved = true
            return 'pressed'
        },
        says: () => saved,
    }
    const commands = {
        'Target.createTarget': () => ({ targetId: 'target' }),
        'Target.attachToTarget': () => ({ sessionId: 'session' }),
        'Page.navigate'({ url }) {
            at = new URL(url)
            store = at.host === 'partner.microsoft.com' ? 'edge' : 'chrome'
            // Edge's listing is a click further in
            opened = !at.pathname.endsWith('/listings')
            typed = {}
            saved = false
            return at.pathname.endsWith('/overview') && mode('no-list') ? { errorText: 'net::ERR_TIMED_OUT' } : {}
        },
        'Runtime.evaluate'({ expression }) {
            const [job, options] = JSON.parse(expression.slice(expression.indexOf(')(...[') + 5, -1))
            return { result: { value: job ? page[job](options) : true } }
        },
    }
    let held = ''
    fs.createReadStream(null, { fd: 3, encoding: 'utf8' }).on('data', chunk => {
        const messages = (held + chunk).split('\\0')
        held = messages.pop()
        for (const { id, method, params } of messages.map(text => JSON.parse(text))) {
            fs.writeSync(4, JSON.stringify({ id, result: commands[method]?.(params) || {} }) + '\\0')
            if (method === 'Browser.close') process.exit(0)
        }
    })
}
`

// gh, with GitHub's side kept in $FAKE_GH_STATE: { tags: { name: sha }, releases:
// [{ tag, draft, prerelease, target, title, notes, latest, assets }] }, and the
// repo's commits in $FAKE_GH_REMOTE, the bare repo origin's pushes reach. Like
// GitHub, it refuses to make a draft or a pre-release Latest, or a release at a
// commit it hasn't got. FAKE_GH_DOWN: GitHub doesn't answer. FAKE_GH_PERMISSION: the
// account's permission (ADMIN). FAKE_GH_FAIL=compare: the compare API errs.
// FAKE_GH_FAIL=upload: making a release leaves a draft with no files, as a failed
// upload does. FAKE_GH_FAIL=workflow: a release naming a target commit is refused,
// as GitHub refuses one whose workflow files differ without gh's workflow permission.
const FAKE_GH = `#!/usr/bin/env node
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { spawnSync } from 'child_process'
const args = process.argv.slice(2)
fs.appendFileSync(process.env.FAKE_LOG, 'gh ' + args.join(' ') + '\\n')
const file = process.env.FAKE_GH_STATE
const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { tags: {}, releases: [] }
const save = () => fs.writeFileSync(file, JSON.stringify(state, null, 2))
const fail = message => {
    process.stderr.write(message + '\\n')
    process.exit(1)
}
if (process.env.FAKE_GH_DOWN) fail('error connecting to api.github.com')
const github = (...a) => spawnSync('git', ['-C', process.env.FAKE_GH_REMOTE, ...a], { encoding: 'utf8' })
const has = sha => github('cat-file', '-e', sha + '^{commit}').status === 0
const before = (a, b) => github('merge-base', '--is-ancestor', a, b).status === 0
const print = value => process.stdout.write((typeof value === 'string' ? value : JSON.stringify(value)) + '\\n')
const flags = {}
const positional = []
for (let i = 2; i < args.length; i++) {
    const a = args[i]
    if (!a.startsWith('--')) positional.push(a)
    else if (a.includes('=')) flags[a.slice(0, a.indexOf('='))] = a.slice(a.indexOf('=') + 1)
    else if (['--draft', '--clobber', '--latest', '--prerelease'].includes(a)) flags[a] = 'true'
    else flags[a] = args[++i]
}
const asset = f => {
    const bytes = fs.readFileSync(f)
    return { name: path.basename(f), size: bytes.length, digest: 'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex') }
}
const find = tag => state.releases.find(r => r.tag === tag)
const [area, command] = args
if (area === 'repo' && command === 'view') {
    print({ viewerPermission: process.env.FAKE_GH_PERMISSION || 'ADMIN', defaultBranchRef: { name: 'main' } })
} else if (area === 'api' && command.includes('/compare/')) {
    // GitHub's answer from its copy of the repo: 404 for a commit it hasn't got
    if (process.env.FAKE_GH_FAIL === 'compare') fail('gh: Server Error (HTTP 502)')
    const [base, head] = command.split('/compare/')[1].split('...')
    const tip = github('rev-parse', 'refs/heads/' + head).stdout.trim()
    if (base === tip) print('identical')
    else if (before(base, tip)) print('ahead')
    else if (!has(base)) fail('gh: Not Found (HTTP 404)')
    else print(before(tip, base) ? 'behind' : 'diverged')
} else if (area === 'api' && command.includes('/commits/')) {
    const sha = state.tags[command.split('/commits/')[1]]
    if (!sha) fail('gh: No commit found for SHA (HTTP 422)')
    print(sha)
} else if (area === 'release' && command === 'view') {
    const r = find(positional[0])
    if (!r) fail('release not found')
    print({ isDraft: r.draft, isPrerelease: !!r.prerelease, url: r.url, assets: r.assets })
} else if (area === 'release' && command === 'list') {
    print(state.releases.map(r => ({ tagName: r.tag, isDraft: r.draft, isPrerelease: !!r.prerelease })))
} else if (area === 'release' && command === 'create') {
    const [tag, ...files] = positional
    if (find(tag)) fail('a release with the same tag name already exists: ' + tag)
    if (flags['--target'] && !has(flags['--target'])) fail('HTTP 422: Validation Failed (target_commitish is invalid)')
    if (process.env.FAKE_GH_FAIL === 'workflow' && flags['--target']) fail('! Failed to create release, "workflow" scope may be required.')
    const r = { tag, draft: flags['--draft'] === 'true', prerelease: flags['--prerelease'] === 'true', target: flags['--target'], title: flags['--title'], notes: fs.readFileSync(flags['--notes-file'], 'utf8'), assets: [], url: 'https://github.com/x/y/releases/tag/' + tag }
    state.releases.push(r)
    if (process.env.FAKE_GH_FAIL === 'upload') {
        save()
        fail('upload failed')
    }
    r.assets = files.map(asset)
    if (!r.draft) state.tags[tag] = r.target
    save()
} else if (area === 'release' && command === 'upload') {
    const [tag, ...files] = positional
    const r = find(tag)
    if (!r) fail('release not found')
    for (const f of files.map(asset)) r.assets = [...r.assets.filter(a => a.name !== f.name), f]
    save()
} else if (area === 'release' && command === 'edit') {
    const r = find(positional[0])
    if (!r) fail('release not found')
    if (process.env.FAKE_GH_FAIL === 'workflow' && flags['--target']) fail('! Failed to update release, "workflow" scope may be required.')
    if (flags['--draft']) r.draft = flags['--draft'] === 'true'
    if (flags['--prerelease']) r.prerelease = flags['--prerelease'] === 'true'
    if (flags['--target']) r.target = flags['--target']
    if (flags['--notes-file']) r.notes = fs.readFileSync(flags['--notes-file'], 'utf8')
    if (flags['--latest'] === 'true' && (r.draft || r.prerelease)) fail('Drafts and prereleases cannot be set as latest')
    if (flags['--latest']) r.latest = flags['--latest'] === 'true'
    if (!r.draft && !state.tags[r.tag]) state.tags[r.tag] = r.target
    save()
} else {
    fail('fake gh: unexpected ' + args.join(' '))
}
`

// FAKE_AMO: ok (default), exists (AMO already has the version) or fail (no answer).
// It lists the source zip it's handed, and FAKE_ZIP_SHOW names a file in it to print.
const FAKE_WEB_EXT = `import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
const log = line => fs.appendFileSync(process.env.FAKE_LOG, line + '\\n')
export default {
    cmd: {
        async sign(opts) {
            const zip = opts.uploadSourceCode
            const there = !!zip && fs.existsSync(zip)
            log(\`sign approvalTimeout=\${opts.approvalTimeout} source=\${there ? path.basename(zip) : 'missing'}\`)
            if (there) {
                const files = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).split('\\n').filter(f => f && !f.endsWith('/'))
                log('zip ' + JSON.stringify(files.sort()))
                const show = process.env.FAKE_ZIP_SHOW
                if (show) log(\`zip \${show}: \${execFileSync('unzip', ['-p', zip, show], { encoding: 'utf8' }).trim()}\`)
            }
            if (process.env.FAKE_AMO === 'exists') throw new Error('Submission failed (2): Bad Request\\n{"version": ["Version already exists."]}')
            if (process.env.FAKE_AMO === 'fail') throw new Error('Submission failed (2): 503.')
        },
    },
}
`

// FAKE_CHROME: fail (the submit leaves the item out of review), slow (Google goes on
// working on the upload after it answers), warns (it takes the submit, with a
// warning) or in-review (the version before is). FAKE_CHROME_UPLOAD or FAKE_CHROME_SUBMIT=<status>: that call answers
// Google's error body with that HTTP status. FAKE_EDGE: ok, unauthorized, refuse-package, refuse-submit or slow
// (the submission never settles). FAKE_COMMIT_DURING_SUBMIT: other code is
// committed while a store's step waits. FAKE_CTRL_C: the first store call after the
// logins gets Ctrl+C, as at a store's prompt (only that store's script sees it, and
// exits 130). FAKE_TOKEN: expired (Google no longer takes the refresh token) or down
// (it doesn't answer).
// FAKE_AMO_SIGNED: public (default), unreviewed, later (unreviewed the first time
// it's asked), missing (404) or badhash (the download isn't the file AMO describes).
// Each package uploaded is logged with its hash.
const STUB_FETCH = `import fs from 'fs'
import crypto from 'crypto'
import { execFileSync } from 'child_process'
const log = line => fs.appendFileSync(process.env.FAKE_LOG, line + '\\n')
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
const XPI = ${JSON.stringify(XPI)}
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const accepted = operation => new Response(null, { status: 202, headers: { location: operation } })
const googleError = status =>
    json({ error: { code: Number(status), message: 'Backend Error', details: [{ reason: 'A_REASON' }, { fieldViolations: [{ description: 'What it found.' }] }] } }, Number(status))
const GIT_ID = ${JSON.stringify(GIT_ID)}
function commitLater() {
    if (!process.env.FAKE_COMMIT_DURING_SUBMIT) return
    fs.writeFileSync('src/later.ts', 'export const later = 1\\n')
    execFileSync('git', [...GIT_ID, 'add', '-A'])
    execFileSync('git', [...GIT_ID, 'commit', '-qm', 'later'])
}
globalThis.fetch = async (url, init = {}) => {
    const u = String(url)
    const method = init.method || 'GET'
    log(\`fetch \${method} \${u}\`)
    if (u === 'https://oauth2.googleapis.com/token') {
        if (process.env.FAKE_TOKEN === 'down') throw new TypeError('fetch failed')
        return process.env.FAKE_TOKEN === 'expired' ? json({ error: 'invalid_grant', error_description: 'Expired.' }, 400) : json({ access_token: 'token' })
    }
    if (process.env.FAKE_CTRL_C) {
        process.kill(process.pid, 'SIGINT')
        await new Promise(() => setInterval(() => {}, 1000)) // waits, as at a prompt, for the signal
    }
    const store = 'https://chromewebstore.googleapis.com'
    const mode = process.env.FAKE_CHROME
    if (u.startsWith(store) && init.headers?.Authorization !== 'Bearer token') return googleError(401)
    if (u === store + '/upload/v2/publishers/publisher/items/ext:upload' && method === 'POST') {
        log('upload chrome ' + hash(init.body))
        return process.env.FAKE_CHROME_UPLOAD ? googleError(process.env.FAKE_CHROME_UPLOAD) : json({ uploadState: mode === 'slow' ? 'IN_PROGRESS' : 'SUCCEEDED' })
    }
    if (u === store + '/v2/publishers/publisher/items/ext:fetchStatus') {
        const revision = (state, crxVersion) => ({ state, distributionChannels: [{ crxVersion }] })
        return json({
            lastAsyncUploadState: 'SUCCEEDED',
            publishedItemRevisionStatus: revision('PUBLISHED', '1.2.1'),
            ...(mode === 'in-review' && { submittedItemRevisionStatus: revision('PENDING_REVIEW', '1.2.2') }),
        })
    }
    if (u === store + '/v2/publishers/publisher/items/ext:publish' && method === 'POST') {
        if (process.env.FAKE_CHROME_SUBMIT) return googleError(process.env.FAKE_CHROME_SUBMIT)
        // Another type holds the version back once it's through its review
        if (JSON.parse(init.body).publishType !== 'DEFAULT_PUBLISH') return googleError(400)
        commitLater()
        return json({
            state: mode === 'fail' ? 'CANCELLED' : 'PENDING_REVIEW',
            ...(mode === 'warns' && { warningInfo: { warnings: [{ reason: 'SOME_REASON', description: 'A warning.' }] } }),
        })
    }
    if (u.startsWith('https://api.addons.microsoftedge.microsoft.com/')) {
        const mode = process.env.FAKE_EDGE || 'ok'
        if (mode === 'unauthorized') return json({ message: 'Unauthorized' }, 401)
        if (method === 'POST' && u.endsWith('/submissions/draft/package')) {
            log('upload edge ' + hash(init.body))
            return accepted('op-package')
        }
        if (u.endsWith('/operations/op-package')) {
            return json(mode === 'refuse-package' ? { status: 'Failed', errorCode: 'InvalidPackage', message: 'The package is not valid.' } : { status: 'Succeeded' })
        }
        if (method === 'POST' && u.endsWith('/submissions')) {
            commitLater()
            return accepted('op-submit')
        }
        if (u.endsWith('/operations/op-submit')) {
            if (mode === 'slow') return json({ status: 'InProgress' })
            if (mode === 'refuse-submit') return json({ status: 'Failed', errorCode: 'InProgressSubmission', message: 'A submission is in review.' })
            return json({ status: 'Succeeded' })
        }
        if (method === 'GET' && u.includes('/operations/')) return json({}, 404)
    }
    if (u.startsWith('https://addons.mozilla.org/api/v5/addons/addon/') && u.includes('/versions/')) {
        let signed = process.env.FAKE_AMO_SIGNED || 'public'
        if (signed === 'later') {
            const asked = process.env.FAKE_LOG + '.amo-asked'
            signed = fs.existsSync(asked) ? 'public' : 'unreviewed'
            fs.writeFileSync(asked, '')
        }
        if (signed === 'missing') return json({ detail: 'Not found.' }, 404)
        if (signed === 'unreviewed') return json({ file: { status: 'unreviewed' } })
        const file = { status: 'public', url: 'https://addons.mozilla.org/firefox/downloads/file/1/x.xpi', hash: 'sha256:' + hash(signed === 'badhash' ? 'other' : XPI) }
        return json({ file })
    }
    if (u === 'https://addons.mozilla.org/firefox/downloads/file/1/x.xpi') return new Response(XPI)
    if (u.startsWith('https://addons.mozilla.org/')) {
        if (init.body) log('amo description ' + JSON.stringify(JSON.parse(init.body).description['en-US']))
        return json({})
    }
    throw new Error('unexpected fetch: ' + u)
}
`

// The test that's running: its scratch folder, the repo in it the scripts run in,
// the log the fakes record their calls in, and the bare repo standing in for
// GitHub's copy. publishCase's beforeEach sets them before each test. The test
// files import them, and an import reads the module's current value, so each test
// sees its own.
export let tmp, repo, log, remote

// One case of the settings under test: the values the tests take from it, the
// helpers, and the scratch repo, set up with the case before each test in the
// describe that calls this, and removed after it.
export function publishCase(kase) {
    const settings = kase.settings
    const stores = settings.stores
    // Chrome and Edge, whose forms are filled in in their dashboards
    const listing = stores.filter(store => store !== 'firefox')
    const checks = settings.checks || [{ script: 'preflight' }]
    const BUILD = { chrome: 'build-chrome', edge: 'build-edge', firefox: 'build-firefox', ...settings.build }
    const sourceZip = settings.sourceZip || 'source.zip'
    const FAIL = { chrome: { FAKE_CHROME: 'fail' }, edge: { FAKE_EDGE: 'refuse-submit' }, firefox: { FAKE_AMO: 'fail' } }
    // origin: the release's repo, on a host that never resolves. Only the scratch
    // repo's url.<path>.insteadOf turns it into the bare repo standing in for GitHub.
    const ORIGIN = `git@github.invalid:${settings.githubRelease}.git`

    const write = (file, text) => {
        fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true })
        fs.writeFileSync(path.join(repo, file), text)
    }
    const read = file => fs.readFileSync(path.join(repo, file), 'utf8')
    const exists = file => fs.existsSync(path.join(repo, file))
    const gitIn = (dir, ...args) => execFileSync('git', [...GIT_ID, ...args], { cwd: dir, encoding: 'utf8', env: GIT_ENV }).trim()
    const git = (...args) => gitIn(repo, ...args)
    const commitAll = message => {
        git('add', '-A')
        git('commit', '-qm', message)
    }
    const description = (version, note) =>
        `A description.\n\nVERSION HISTORY:\n${versionLineExample(settings.versionLine, version, new Date(2026, 10, 20))}\n${note || `A note for ${version}.`}\n`
    const setVersion = (version, note) => {
        write('src/manifest.json', JSON.stringify({ version, permissions: ['storage'], host_permissions: ['https://example.com/*'] }))
        write('STORE_DESCRIPTION.txt', description(version, note))
    }
    // The answers to what the stores ask about that manifest
    const privacy = (reason = 'It keeps settings.') =>
        `The stores' questions, answered.\n\nSINGLE PURPOSE\n\nTesting.\n\n\nHOST PERMISSIONS\n\nIt reads example.com.\n\n\nSTORAGE\n\n${reason}\n`
    // What the fake Chrome's forms hold for a store
    const forms = store => JSON.parse(fs.readFileSync(path.join(tmp, 'forms.json'), 'utf8'))[store]
    const status = () => JSON.parse(read('.publish-status.json'))
    const published = () => (exists('.publish-status.json') ? Object.keys(status().published).sort() : [])
    const events = () =>
        exists('.publish-log.jsonl')
            ? read('.publish-log.jsonl')
                  .split('\n')
                  .filter(Boolean)
                  .map(line => JSON.parse(line))
            : []
    const calls = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean)
    // The stores whose build ran, in order
    const built = lines => lines.map(l => stores.find(s => l === `yarn ${BUILD[s]}`)).filter(Boolean)
    const ran = (lines, script) => lines.includes(`yarn ${script}`)
    const submitted = lines => lines.some(l => l.endsWith(':publish') || l.endsWith('/submissions'))
    const sorted = list => [...list].sort()

    // The fake yarn. FAKE_FAILS=<script> fails that script, FAKE_EDIT_DURING=<script>
    // edits the extension while it runs, and FAKE_INTERRUPT=<script> gets Ctrl+C, which
    // reaches the script that runs yarn too. Each build makes its store's artifact, and
    // the clearEnv variables each script saw go to $FAKE_LOG.env.
    function fakeYarn() {
        const make = {
            chrome: 'echo "chrome $$" > chrome.zip',
            edge: 'echo "edge $$" > edge.zip',
            firefox: `mkdir -p dist-firefox && echo '{"browser_specific_settings":{"gecko":{"id":"test@example.com"}}}' > dist-firefox/manifest.json`,
        }
        const envs = (settings.clearEnv || []).map(n => ` ${n}=\${${n}-unset}`).join('')
        return [
            '#!/bin/sh',
            'echo "yarn $*" >> "$FAKE_LOG"',
            envs ? `echo "$1${envs}" >> "$FAKE_LOG.env"` : '',
            `if [ "$1" = "$FAKE_EDIT_DURING" ]; then echo '// edited' >> src/main.ts; fi`,
            'if [ "$1" = "$FAKE_FAILS" ]; then exit 1; fi',
            'if [ "$1" = "$FAKE_INTERRUPT" ]; then kill -INT $PPID; exit 1; fi',
            'case "$1" in',
            ...stores.map(store => `    ${BUILD[store]}) ${make[store]} ;;`),
            'esac',
            'exit 0',
            '',
        ].join('\n')
    }

    // A committed file at a path each of notBuildInputs covers
    function outsideFiles() {
        return settings.notBuildInputs
            .filter(p => !['.gitignore', 'shared.json', 'shared.lock.json'].includes(p))
            .map(p => p.replace(/\*/g, 'x'))
            .map(p => (exists(p) && fs.statSync(path.join(repo, p)).isDirectory() ? `${p}/x.txt` : p))
    }

    function env(extra) {
        return {
            PATH: `${path.join(tmp, 'bin')}${path.delimiter}${process.env.PATH}`,
            HOME: process.env.HOME,
            TMPDIR: os.tmpdir(),
            NODE_OPTIONS: `--import=${pathToFileURL(path.join(tmp, 'stub-fetch.mjs')).href}`,
            FAKE_LOG: log,
            CI: '1',
            CHROME_EXTENSION_ID: 'ext',
            CHROME_DASHBOARD_ID: 'publisher',
            CHROME_CLIENT_ID: 'id',
            CHROME_CLIENT_SECRET: 'secret',
            CHROME_REFRESH_TOKEN: 'refresh',
            CHROME_POLL_INTERVAL_MS: '20',
            PUBLISH_CHROME: path.join(tmp, 'bin', 'chrome'),
            PUBLISH_CHROME_PROFILE: path.join(tmp, 'profile'),
            PUBLISH_FORMS_SPEEDUP: '50',
            FAKE_FORMS: path.join(tmp, 'forms.json'),
            EDGE_PRODUCT_ID: 'product',
            EDGE_CLIENT_ID: 'client',
            EDGE_API_KEY: 'key',
            EDGE_POLL_INTERVAL_MS: '20',
            EDGE_POLL_TIMEOUT_MS: '300',
            FIREFOX_JWT_ISSUER: 'issuer',
            FIREFOX_JWT_SECRET: 'secret',
            FAKE_GH_STATE: path.join(tmp, 'gh.json'),
            FAKE_GH_REMOTE: remote,
            GIT_ALLOW_PROTOCOL: GIT_ENV.GIT_ALLOW_PROTOCOL,
            ...extra,
        }
    }

    const resetLog = () => {
        fs.writeFileSync(log, '')
        fs.rmSync(`${log}.env`, { force: true })
        fs.rmSync(`${log}.reworded`, { force: true })
        fs.rmSync(`${log}.edited`, { force: true })
        fs.rmSync(`${log}.amo-asked`, { force: true })
    }

    // Runs one publish script as `node scripts/publishing/<script>` in the repo
    function run(script, extra = {}, args = []) {
        resetLog()
        const r = spawnSync(process.execPath, [path.join('scripts', 'publishing', script), ...args], {
            cwd: repo,
            encoding: 'utf8',
            env: env(extra),
        })
        return { code: r.status, out: r.stdout + r.stderr, calls: calls() }
    }

    // Runs it as if in a terminal, pressing ENTER at each prompt ("Press ENTER", or a
    // question it means yes to), up to `presses` times. Then its input ends, as a pipe
    // left open would keep it running. `again`: ENTER gets pressed a second time each
    // time, once the script has gone on, and its input ends at the question after those.
    // The next question comes a second later then, so it can't be there yet.
    function runInTerminal(script, extra = {}, presses = 1, args = [], again = false) {
        const promptsIn = out => out.match(/Press ENTER|\(Y\/n\)/g)?.length || 0
        resetLog()
        return new Promise(resolve => {
            const child = spawn(process.execPath, [path.join('scripts', 'publishing', script), ...args], {
                cwd: repo,
                env: env({ CI: '', PUBLISH_TEST_INTERACTIVE: '1', ...(again && { PUBLISH_PROMPT_WAIT_MS: '1000' }), ...extra }),
            })
            let out = ''
            let pressed = 0
            const answer = () => {
                // Nobody has signed in before the window to do it in has opened
                const early = out.includes('once you have signed in') && !calls().some(line => line.startsWith('sign-in window'))
                if (early) return child.exitCode === null && setTimeout(answer, 20)
                for (; pressed < Math.min(promptsIn(out), presses); pressed++) {
                    child.stdin.write('\n')
                    if (again) setTimeout(() => child.stdin.write('\n'), 100)
                }
                if (again ? promptsIn(out) > presses : pressed === presses) child.stdin.end()
            }
            child.stdout.on('data', chunk => {
                out += chunk
                answer()
            })
            child.stderr.on('data', chunk => {
                out += chunk
            })
            child.on('close', code => resolve({ code, out, prompts: promptsIn(out), calls: calls() }))
        })
    }

    beforeEach(() => {
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-test-'))
        repo = path.join(tmp, 'repo')
        remote = path.join(tmp, 'github.git')
        log = path.join(tmp, 'calls.log')
        fs.mkdirSync(path.join(tmp, 'bin'))
        fs.writeFileSync(path.join(tmp, 'bin', 'yarn'), fakeYarn(), { mode: 0o755 })
        fs.writeFileSync(path.join(tmp, 'bin', 'pbcopy'), FAKE_PBCOPY, { mode: 0o755 })
        fs.writeFileSync(path.join(tmp, 'bin', 'open'), FAKE_OPEN, { mode: 0o755 })
        fs.writeFileSync(path.join(tmp, 'bin', 'gh'), FAKE_GH, { mode: 0o755 })
        fs.writeFileSync(path.join(tmp, 'bin', 'chrome'), FAKE_CHROME, { mode: 0o755 })
        // Someone has signed in to the publishing Chrome, and the forms are the last version's
        fs.mkdirSync(path.join(tmp, 'profile'))
        fs.writeFileSync(path.join(tmp, 'profile', 'Local State'), '')
        const old = Object.fromEntries(['Description', 'Single purpose description', 'Host permission justification', 'storage justification'].map(box => [box, 'old']))
        fs.writeFileSync(path.join(tmp, 'forms.json'), JSON.stringify({ chrome: old, edge: old }))
        // Outside the repo, where node finds it walking up from scripts/publishing
        fs.mkdirSync(path.join(tmp, 'node_modules', 'web-ext'), { recursive: true })
        fs.writeFileSync(path.join(tmp, 'node_modules', 'web-ext', 'package.json'), '{"name":"web-ext","type":"module","main":"index.js"}')
        fs.writeFileSync(path.join(tmp, 'node_modules', 'web-ext', 'index.js'), FAKE_WEB_EXT)
        fs.writeFileSync(path.join(tmp, 'stub-fetch.mjs'), STUB_FETCH)

        fs.mkdirSync(repo)
        for (const file of SCRIPTS) write(file, fs.readFileSync(path.join(ROOT, file), 'utf8'))
        write('shared.json', JSON.stringify({ modules: { publish: settings } }, null, 2) + '\n')
        write('.gitignore', kase.gitignore)
        setVersion(VERSION)
        write('src/main.ts', 'export const main = 1\n')
        write('.nvmrc', `${process.version.slice(1)}\n`)
        for (const file of outsideFiles()) write(file, 'not the extension\n')
        if (settings.privacyFile) write(settings.privacyFile, privacy())
        // no template: git copies no hook samples, which a sandbox may not let it write
        git('init', '-q', '--template=', '--initial-branch=main')
        commitAll('start')
        // GitHub's copy, which has this first commit, and origin, as git remote add
        // and git config would write them (one git run here, not three, in every test)
        git('clone', '-q', '--bare', '--template=', repo, remote)
        fs.appendFileSync(
            path.join(repo, '.git', 'config'),
            `[remote "origin"]\n\turl = ${ORIGIN}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[url "${remote}"]\n\tinsteadOf = ${ORIGIN}\n`,
        )
    })

    afterEach(() => {
        fs.rmSync(tmp, { recursive: true, force: true })
    })

    return {
        settings, stores, listing, checks, BUILD, sourceZip, FAIL, ORIGIN,
        write, read, exists, gitIn, git, commitAll, description, setVersion, privacy, forms, status, published, events, built, ran,
        submitted, sorted, outsideFiles, run, runInTerminal,
    }
}
