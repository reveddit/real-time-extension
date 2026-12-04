// Synced from the shared source (see shared.json): change it there, not here.
//
// The publish flow end to end, with nothing sent anywhere. The real publish scripts
// run in a scratch git repo set up with this repo's publish settings (shared.json)
// and its .gitignore, against a fake yarn (the checks and the builds), fake pbcopy
// and open, a fake gh for the GitHub release, a bare repo standing in for GitHub's
// copy of the code, which the release pushes to, a fake web-ext package for AMO,
// and a fetch stub for the stores' APIs. The shared source runs them with each case
// in PUBLISH_TEST_CASES instead.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync, spawn, spawnSync } from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import { RELEASE_FILES, compareVersions, hasChangelogEntry, releaseNote, settingsProblems, versionLineExample } from '../settings.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SCRIPTS = [
    'scripts/lib/env.mjs',
    ...['settings', 'common', 'publish-all', 'publish-chrome', 'publish-edge', 'publish-firefox', 'publish-release', 'publish-log'].map(
        name => `scripts/publishing/${name}.mjs`,
    ),
]
const SLOW = { timeout: 60_000 }
const VERSION = '1.2.3'
// The package AMO's stub says Mozilla signed
const XPI = 'signed by Mozilla\n'
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
const NAMES = { chrome: 'Chrome', edge: 'Edge', firefox: 'Firefox' }
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']
// Without the GIT_* variables git hands a hook (GIT_INDEX_FILE, and GIT_DIR in a
// worktree), which would point the scratch repo's git at the real one when a
// pre-commit hook runs these tests. GIT_ALLOW_PROTOCOL: git reaches only local
// paths, so no push or fetch here, or in the scripts, can reach a real remote.
const GIT_ENV = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
    GIT_ALLOW_PROTOCOL: 'file',
}

// The settings under test: this repo's own, or each case the shared source lists
const CASES = process.env.PUBLISH_TEST_CASES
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
const FAKE_OPEN = `#!/bin/sh
echo "open $*" >> "$FAKE_LOG"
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

// FAKE_CHROME=fail: the submit answers without OK. FAKE_CHROME_UPLOAD or
// FAKE_CHROME_SUBMIT=<status>: that call answers Google's error body with that
// HTTP status. FAKE_EDGE: ok, unauthorized, refuse-package, refuse-submit or slow
// (the submission never settles). FAKE_COMMIT_DURING_SUBMIT: other code is
// committed while a store's step waits. FAKE_CTRL_C: the first store call gets
// Ctrl+C, as at a store's prompt (only that store's script sees it, and exits 130).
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
const googleError = status => json({ error: { code: Number(status), message: 'Backend Error', status: 'UNAVAILABLE' } }, Number(status))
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
    if (process.env.FAKE_CTRL_C) {
        process.kill(process.pid, 'SIGINT')
        await new Promise(() => setInterval(() => {}, 1000)) // waits, as at a prompt, for the signal
    }
    if (u === 'https://oauth2.googleapis.com/token') return json({ access_token: 'token' })
    if (u.startsWith('https://www.googleapis.com/upload/chromewebstore/')) {
        log('upload chrome ' + hash(init.body))
        return process.env.FAKE_CHROME_UPLOAD ? googleError(process.env.FAKE_CHROME_UPLOAD) : json({ uploadState: 'SUCCESS' })
    }
    if (u.startsWith('https://www.googleapis.com/chromewebstore/') && u.endsWith('/publish')) {
        if (process.env.FAKE_CHROME_SUBMIT) return googleError(process.env.FAKE_CHROME_SUBMIT)
        commitLater()
        return json({ status: [process.env.FAKE_CHROME === 'fail' ? 'NOT_AUTHORIZED' : 'OK'] })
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

describe('the VERSION HISTORY entry', () => {
    const history = line => `Text.\n\nVERSION HISTORY:\n${line}\nA note.\n`
    it('is found the way each kind of build reads it: the version line, then a note', () => {
        expect(hasChangelogEntry(history('1.2.3'), '1.2.3', 'version')).toBe(true)
        expect(hasChangelogEntry(history('2026/11/17 - 1.2.3'), '1.2.3', 'version')).toBe(false)
        expect(hasChangelogEntry(history('2026/11/17 - 1.2.3'), '1.2.3', 'date - version')).toBe(true)
        expect(hasChangelogEntry(history('2026/11/17-1.2.3'), '1.2.3', 'date - version')).toBe(true)
        expect(hasChangelogEntry(history('1.2.3'), '1.2.3', 'date - version')).toBe(false)
        expect(hasChangelogEntry(history('2026/11/17 - 1.2.3'), '1.2.3', 'either')).toBe(true)
        expect(hasChangelogEntry(history('1.2.3'), '1.2.3', 'either')).toBe(true)
        for (const form of ['version', 'date - version', 'either']) {
            expect(hasChangelogEntry(history(form === 'version' ? '1.2.30' : '2026/11/17 - 1.2.30'), '1.2.3', form)).toBe(false)
            expect(hasChangelogEntry('Text that mentions 1.2.3 but has no history.', '1.2.3', form)).toBe(false)
            expect(hasChangelogEntry(`VERSION HISTORY:\n${versionLineExample(form, '1.2.3')}\n`, '1.2.3', form)).toBe(false)
            expect(hasChangelogEntry(`VERSION HISTORY:\n${versionLineExample(form, '1.2.3')}\n- \n`, '1.2.3', form)).toBe(false)
            expect(hasChangelogEntry(`VERSION HISTORY:\n${versionLineExample(form, '1.2.3')}\n- a note\n`, '1.2.3', form)).toBe(true)
        }
    })
})

describe('the publish settings', () => {
    const fine = { stores: ['chrome'], showsReleaseNotes: true, versionLine: 'version', githubRelease: 'owner/name', notBuildInputs: ['tests'] }
    it('are checked before anything runs', () => {
        expect(settingsProblems(fine)).toEqual([])
        expect(settingsProblems(undefined)).toHaveLength(1)
        expect(settingsProblems({ ...fine, showReleaseNotes: true })).toContain('unknown setting "showReleaseNotes"')
        expect(settingsProblems({ ...fine, stores: ['chrome', 'safari'] })).toHaveLength(1)
        expect(settingsProblems({ ...fine, stores: ['chrome', 'chrome'] })).toHaveLength(1)
        expect(settingsProblems({ ...fine, showsReleaseNotes: false })).toContain('notesGlobal is missing (showsReleaseNotes is false)')
        expect(settingsProblems({ ...fine, versionLine: 'dated' })).toHaveLength(1)
        expect(settingsProblems({ ...fine, build: { edge: 'build-edge' } })).toContain("build names edge, which isn't in stores")
        expect(settingsProblems({ ...fine, checks: [{ script: 'preflight', skip: '--x' }] })).toHaveLength(1)
        expect(settingsProblems({ ...fine, checks: [{ script: 'preflight', remember: 'no' }] })).toHaveLength(1)
        expect(settingsProblems({ ...fine, checks: [{ script: 'preflight', remember: false, skipFlag: '--skip-it' }] })).toEqual([])
        expect(settingsProblems({ ...fine, clearEnv: ['NOT A NAME'] })).toHaveLength(1)
        expect(settingsProblems({ ...fine, sourceZip: '../source.zip' })).toHaveLength(1)
        expect(settingsProblems({ ...fine, notBuildInputs: [':(exclude)src'] })).toHaveLength(1)
        expect(settingsProblems({ ...fine, githubRelease: 'https://github.com/owner/name' })).toHaveLength(1)
        const { versionLine, ...missing } = fine
        expect(settingsProblems(missing)).toContain('versionLine is missing')
        const { githubRelease, ...noRepo } = fine
        expect(settingsProblems(noRepo)).toContain('githubRelease is missing')
    })
})

describe('versions and their notes', () => {
    it('orders dotted versions by number', () => {
        expect(compareVersions('0.0.5.10', '0.0.5.9')).toBeGreaterThan(0)
        expect(compareVersions('0.0.5', '0.0.5.1')).toBeLessThan(0)
        expect(compareVersions('1.2.3', '1.2.3')).toBe(0)
    })

    it("reads a version's note, the line after its own", () => {
        const text = 'Text.\n\nVERSION HISTORY:\n2026/11/20 - 1.2.4\n- the newest\n2026/11/19 - 1.2.3\nthe one before\n'
        expect(releaseNote(text, '1.2.3', 'date - version')).toBe('the one before')
        expect(releaseNote(text, '1.2.4', 'either')).toBe('the newest')
        expect(releaseNote(text, '1.2.5', 'either')).toBe('')
    })
})

describe.each(CASES)('publishing with $name', kase => {
    const settings = kase.settings
    const stores = settings.stores
    const checks = settings.checks || [{ script: 'preflight' }]
    const BUILD = { chrome: 'build-chrome', edge: 'build-edge', firefox: 'build-firefox', ...settings.build }
    const sourceZip = settings.sourceZip || 'source.zip'
    const FAIL = { chrome: { FAKE_CHROME: 'fail' }, edge: { FAKE_EDGE: 'refuse-submit' }, firefox: { FAKE_AMO: 'fail' } }
    // origin: the release's repo, on a host that never resolves. Only the scratch
    // repo's url.<path>.insteadOf turns it into the bare repo standing in for GitHub.
    const ORIGIN = `git@github.invalid:${settings.githubRelease}.git`
    let tmp, repo, log, remote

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
        write('src/manifest.json', JSON.stringify({ version }))
        write('STORE_DESCRIPTION.txt', description(version, note))
    }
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
    const sorted = list => [...list].sort()

    // The fake yarn. FAKE_FAILS=<script> fails that script, FAKE_EDIT_DURING=<script>
    // edits the extension while it runs. Each build makes its store's artifact, and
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
            CHROME_CLIENT_ID: 'id',
            CHROME_CLIENT_SECRET: 'secret',
            CHROME_REFRESH_TOKEN: 'refresh',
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

    // Runs it as if in a terminal, pressing ENTER at each "Press ENTER" prompt, up
    // to `presses` times. Then its input ends, as a pipe left open would keep it
    // running.
    function runInTerminal(script, extra = {}, presses = 1) {
        resetLog()
        return new Promise(resolve => {
            const child = spawn(process.execPath, [path.join('scripts', 'publishing', script)], {
                cwd: repo,
                env: env({ CI: '', PUBLISH_TEST_INTERACTIVE: '1', ...extra }),
            })
            let out = ''
            let pressed = 0
            child.stdout.on('data', chunk => {
                out += chunk
                const prompts = out.split('Press ENTER').length - 1
                for (; pressed < Math.min(prompts, presses); pressed++) child.stdin.write('\n')
                if (pressed === presses) child.stdin.end()
            })
            child.stderr.on('data', chunk => {
                out += chunk
            })
            child.on('close', code => resolve({ code, out, prompts: out.split('Press ENTER').length - 1, calls: calls() }))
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

    it('are valid', () => {
        expect(settingsProblems(settings)).toEqual([])
    })

    describe('yarn publish:all', () => {
        it('keeps going past a failed store, and a rerun publishes only the store still missing', SLOW, () => {
            const first = run('publish-all.mjs', FAIL[stores[0]])
            expect(first.code).toBe(1)
            for (const check of checks) expect(ran(first.calls, check.script)).toBe(true)
            expect(built(first.calls)).toEqual(stores)
            expect(first.out).toContain(`Not published: ${NAMES[stores[0]]}`)
            expect(published()).toEqual(sorted(stores.slice(1)))
            // Firefox's step returns once AMO has the version, without waiting for approval
            if (stores.includes('firefox')) expect(first.calls).toContain(`sign approvalTimeout=0 source=${sourceZip}`)

            const second = run('publish-all.mjs')
            expect(second.code).toBe(0)
            // The checks passed for this code already, so only one that caches itself runs
            for (const check of checks) expect(ran(second.calls, check.script)).toBe(check.remember === false)
            expect(built(second.calls)).toEqual([stores[0]])
            for (const store of stores.slice(1)) expect(second.out).toContain(`${NAMES[store]} already has ${VERSION}`)
            expect(published()).toEqual(sorted(stores))

            // Nothing left to do: not even yarn runs
            const third = run('publish-all.mjs')
            expect(third.code).toBe(0)
            expect(third.calls).toEqual([])
        })

        it("stops every store after one whose script was aborted (Ctrl+C at its prompt), and says what was published", SLOW, () => {
            const r = run('publish-all.mjs', { FAKE_CTRL_C: '1' })
            expect(r.code).toBe(130)
            expect(built(r.calls)).toEqual([stores[0]])
            expect(r.out).toContain('Publishing aborted by user')
            expect(r.out).toContain(`Not published: ${stores.map(s => NAMES[s]).join(', ')}`)
            expect(published()).toEqual([])
            expect(events().some(e => e.event === 'publish:all finished')).toBe(false)

            // Aborted in a later store, after one that has the version
            if (stores.length > 2 && stores[1] !== 'firefox') {
                expect(run(`publish-${stores[0]}.mjs`).code).toBe(0)
                const later = run('publish-all.mjs', { FAKE_CTRL_C: '1' })
                expect(later.code).toBe(130)
                expect(built(later.calls)).toEqual([stores[1]])
                expect(later.out).toContain(`Published: ${NAMES[stores[0]]}`)
                expect(later.out).toContain(`Not published: ${stores.slice(1).map(s => NAMES[s]).join(', ')}`)
                expect(published()).toEqual([stores[0]])
            }
        })

        it("never counts its own files as the extension's, whatever .gitignore says", SLOW, () => {
            const own = ['.publish-status.json', '.publish-log.jsonl', 'web-ext-artifacts/', 'release-files/']
            write('.gitignore', kase.gitignore.split('\n').filter(line => !own.includes(line)).join('\n'))
            commitAll('ignore less')
            expect(run('publish-all.mjs', FAIL[stores[0]]).code).toBe(1)
            expect(exists('.publish-log.jsonl')).toBe(true)
            const rerun = run('publish-all.mjs')
            expect(rerun.out).not.toContain('uncommitted or untracked')
            expect(rerun.code).toBe(0)
        })

        it('stops before the checks while the extension has uncommitted or untracked changes', SLOW, () => {
            write('src/main.ts', 'export const main = 2\n')
            const edited = run('publish-all.mjs')
            expect(edited.code).toBe(1)
            expect(edited.calls).toEqual([])
            expect(edited.out).toContain('src/main.ts')
            for (const store of stores) expect(run(`publish-${store}.mjs`).calls).toEqual([])

            git('checkout', '--', 'src/main.ts')
            write('src/new/added.ts', 'export const added = 1\n')
            const added = run('publish-all.mjs')
            expect(added.code).toBe(1)
            expect(added.calls).toEqual([])
            expect(added.out).toContain('src/new/added.ts')
        })

        it("doesn't count changes to the files that aren't the extension's", SLOW, () => {
            for (const file of outsideFiles()) write(file, 'edited\n')
            if (settings.notBuildInputs.includes('scripts')) write('scripts/untracked.txt', 'untracked\n')
            if (settings.notBuildInputs.includes('.gitignore')) fs.appendFileSync(path.join(repo, '.gitignore'), '# edited\n')
            const r = run('publish-all.mjs')
            expect(r.out).not.toContain('uncommitted or untracked')
            expect(r.code).toBe(0)
            expect(published()).toEqual(sorted(stores))
        })

        it('refuses other code under a version a store already has, until the version is bumped', SLOW, () => {
            expect(run(`publish-${stores[0]}.mjs`).code).toBe(0)
            expect(published()).toEqual([stores[0]])

            write('src/main.ts', 'export const main = 2\n')
            commitAll('other code')
            const refused = run('publish-all.mjs')
            expect(refused.code).toBe(1)
            expect(refused.calls).toEqual([])
            expect(refused.out).toContain(`${NAMES[stores[0]]} already got ${VERSION}`)
            // A store's own script refuses too
            for (const store of stores.slice(1)) {
                const alone = run(`publish-${store}.mjs`)
                expect(alone.code).toBe(1)
                expect(alone.calls).toEqual([])
            }

            setVersion('1.2.4')
            commitAll('bump')
            expect(run('publish-all.mjs').code).toBe(0)
            expect(status().version).toBe('1.2.4')
            expect(published()).toEqual(sorted(stores))
        })

        it('stops unless Node is the version .nvmrc names', SLOW, () => {
            write('.nvmrc', '1.2.3\n')
            commitAll('another Node')
            const all = run('publish-all.mjs')
            expect(all.code).toBe(1)
            expect(all.out).toContain('.nvmrc names 1.2.3')
            expect(all.calls).toEqual([])
            for (const store of stores) {
                const alone = run(`publish-${store}.mjs`)
                expect(alone.code).toBe(1)
                expect(alone.calls).toEqual([])
            }
        })

        it("builds with yarn.lock's dependencies, and stops if the extension changes while it builds", SLOW, () => {
            const last = stores.at(-1)
            const r = run('publish-all.mjs', { FAKE_EDIT_DURING: BUILD[last] })
            for (const store of stores) expect(r.calls[r.calls.indexOf(`yarn ${BUILD[store]}`) - 1]).toBe('yarn install --immutable')
            // ...and the checks test those dependencies too
            expect(r.calls[0]).toBe('yarn install --immutable')
            expect(r.code).toBe(1)
            expect(r.out).toContain('changed while it was building')
            if (last === 'firefox') expect(r.calls.some(line => line.startsWith('sign'))).toBe(false)
            expect(published()).toEqual(sorted(stores.slice(0, -1)))

            git('checkout', '--', 'src/main.ts')
            const failed = run(`publish-${last}.mjs`, { FAKE_FAILS: 'install' })
            expect(failed.code).toBe(1)
            expect(failed.out).toContain('yarn install --immutable failed')
            expect(built(failed.calls)).toEqual([])
        })

        it.runIf(settings.clearEnv?.length)("checks and builds without the variables that make test builds", SLOW, () => {
            const set = Object.fromEntries(settings.clearEnv.map(name => [name, 'true']))
            const r = run('publish-all.mjs', set)
            expect(r.code).toBe(0)
            const seen = fs.readFileSync(`${log}.env`, 'utf8').split('\n').filter(Boolean)
            const scripts = [...checks.map(ch => ch.script), ...stores.map(s => BUILD[s])]
            for (const script of scripts) {
                expect(seen).toContain(`${script}${settings.clearEnv.map(name => ` ${name}=unset`).join('')}`)
            }
        })

        it.runIf(!settings.showsReleaseNotes && stores.length > 1)(
            'lets a reworded store description go to the stores still missing the version, since the code is the same',
            SLOW,
            () => {
                const builtFrom = git('rev-parse', 'HEAD')
                expect(run(`publish-${stores[0]}.mjs`).code).toBe(0)
                setVersion(VERSION, `A reworded note for ${VERSION}.`)
                commitAll('reword the note')
                const r = run('publish-all.mjs')
                expect(r.code).toBe(0)
                expect(built(r.calls)).toEqual(stores.slice(1))
                expect(r.out).toContain('Its listing text is from an earlier STORE_DESCRIPTION.txt')
                expect(published()).toEqual(sorted(stores))
                expect(status().commit).toBe(builtFrom)
                // So does the GitHub release
                expect(JSON.parse(fs.readFileSync(path.join(tmp, 'gh.json'), 'utf8')).releases[0].notes).toContain(`A reworded note for ${VERSION}.`)
                // AMO's listing gets the reworded note
                if (stores.slice(1).includes('firefox')) {
                    expect(r.calls).toContain(`amo description ${JSON.stringify(read('STORE_DESCRIPTION.txt').trim())}`)
                }
            },
        )

        it.runIf(settings.showsReleaseNotes)(
            'refuses a reworded release note under a version a store already has, since the extension shows it',
            SLOW,
            () => {
                expect(run(`publish-${stores[0]}.mjs`).code).toBe(0)
                setVersion(VERSION, `A reworded note for ${VERSION}.`)
                commitAll('reword the note')
                const r = run('publish-all.mjs')
                expect(r.code).toBe(1)
                expect(r.calls).toEqual([])
                expect(r.out).toContain(`${NAMES[stores[0]]} already got ${VERSION}`)
            },
        )

        it('still wants the store description committed', SLOW, () => {
            write('STORE_DESCRIPTION.txt', description(VERSION, 'Not committed.'))
            const r = run('publish-all.mjs')
            expect(r.code).toBe(1)
            expect(r.calls).toEqual([])
            expect(r.out).toContain('STORE_DESCRIPTION.txt')
        })

        it('stops before the checks, and each store script too, when VERSION HISTORY has no entry for the version', SLOW, () => {
            write('src/manifest.json', JSON.stringify({ version: '1.2.5' }))
            commitAll('no note for 1.2.5')
            const all = run('publish-all.mjs')
            expect(all.code).toBe(1)
            expect(all.out).toContain('no VERSION HISTORY entry for 1.2.5')
            expect(all.out).toContain(versionLineExample(settings.versionLine, '1.2.5'))
            expect(all.calls).toEqual([])
            for (const store of stores) expect(run(`publish-${store}.mjs`).calls).toEqual([])
        })

        it.runIf(stores.length > 1 && stores[0] !== 'firefox')(
            'records the commit a store was built from, though HEAD moves while its step waits',
            SLOW,
            () => {
                const builtFrom = git('rev-parse', 'HEAD')
                const r = run('publish-all.mjs', { FAKE_COMMIT_DURING_SUBMIT: '1' })
                expect(status().commit).toBe(builtFrom)
                // So the next store isn't given the code committed after the first one's build
                expect(r.code).toBe(1)
                expect(built(r.calls)).toEqual([stores[0]])
                expect(r.out).toContain(`${NAMES[stores[0]]} already got ${VERSION}`)
                expect(published()).toEqual([stores[0]])
            },
        )
    })

    describe('the checks before any store', () => {
        it('stop everything when one fails', SLOW, () => {
            const check = checks.at(-1)
            const r = run('publish-all.mjs', { FAKE_FAILS: check.script })
            expect(r.code).toBe(1)
            expect(r.out).toContain(`${check.label || `yarn ${check.script}`} failed, so nothing was published.`)
            expect(built(r.calls)).toEqual([])
            expect(published()).toEqual([])
        })

        it('run again once the code changes', SLOW, () => {
            // Firefox fails in its build, before AMO could hold a submission of this code
            const failAll = { ...FAIL.chrome, ...FAIL.edge, FAKE_FAILS: BUILD.firefox }
            expect(run('publish-all.mjs', failAll).code).toBe(1)
            expect(published()).toEqual([])
            const same = run('publish-all.mjs', failAll)
            for (const check of checks) expect(ran(same.calls, check.script)).toBe(check.remember === false)

            write('src/main.ts', 'export const main = 2\n')
            commitAll('other code')
            const changed = run('publish-all.mjs')
            expect(changed.code).toBe(0)
            for (const check of checks) expect(ran(changed.calls, check.script)).toBe(true)
        })

        const skippable = checks.find(check => check.skipFlag && check.remember !== false)
        it.runIf(skippable)('can be skipped with their flag, which later runs remember for this code', SLOW, () => {
            const label = skippable.label || `yarn ${skippable.script}`
            const r = run('publish-all.mjs', FAIL[stores[0]], [skippable.skipFlag])
            expect(ran(r.calls, skippable.script)).toBe(false)
            expect(r.out).toContain(`${label} not run (${skippable.skipFlag})`)
            expect(status().checks[skippable.script].skipped).toBe(true)
            expect(events().some(e => e.event === 'check skipped' && e.reason === skippable.skipFlag)).toBe(true)

            const again = run('publish-all.mjs')
            expect(again.code).toBe(0)
            expect(ran(again.calls, skippable.script)).toBe(false)
            expect(again.out).toContain(`${label} was skipped for this code`)
        })
    })

    describe('a listing step', () => {
        const listing = stores.filter(store => store !== 'firefox')
        const urls = {
            chrome: `https://chrome.google.com/${settings.chromeDashboardUser == null ? '' : `u/${settings.chromeDashboardUser}/`}webstore/devconsole/ext/edit`,
            edge: 'https://partner.microsoft.com/en-us/dashboard/microsoftedge/product/listings',
        }

        it.runIf(listing.length).each(listing)('copies the description and opens the dashboard, then submits after ENTER (%s)', SLOW, async store => {
            const r = await runInTerminal(`publish-${store}.mjs`)
            expect(r.code).toBe(0)
            expect(r.prompts).toBe(1)
            expect(r.calls).toContain('pbcopy')
            expect(r.calls).toContain(`open ${urls[store]}`)
            const submit = r.calls.findIndex(line => line.endsWith('/publish') || line.endsWith('/submissions'))
            expect(submit).toBeGreaterThan(r.calls.indexOf('pbcopy'))
            if (store === 'chrome') {
                expect(r.out).toContain('Save draft')
                if (settings.privacyFile) expect(r.out).toContain(`paste it from ${settings.privacyFile}`)
            }
            expect(published()).toEqual([store])
        })

        it.runIf(listing.length && !settings.showsReleaseNotes).each(listing)(
            'copies a description edited while it waits again, then submits (%s)',
            SLOW,
            async store => {
                const r = await runInTerminal(`publish-${store}.mjs`, { FAKE_REWORD_ON_COPY: '1' }, 2)
                expect(r.code).toBe(0)
                expect(r.prompts).toBe(2)
                expect(r.calls.filter(line => line === 'pbcopy')).toHaveLength(2)
                expect(r.out).toContain('changed since it was copied')
                expect(published()).toEqual([store])
            },
        )

        it.runIf(listing.length && settings.showsReleaseNotes).each(listing)(
            "stops before submitting when the description changes while it waits, since the package has the old note (%s)",
            SLOW,
            async store => {
                const r = await runInTerminal(`publish-${store}.mjs`, { FAKE_REWORD_ON_COPY: '1' })
                expect(r.code).toBe(1)
                expect(r.out).toContain('the extension shows its release notes')
                expect(r.calls.some(line => line.endsWith('/publish') || line.endsWith('/submissions'))).toBe(false)
                expect(published()).toEqual([])
                expect(events().at(-1)).toMatchObject({ store, event: 'failed', reason: 'description changed during the listing step' })
            },
        )
    })

    describe.runIf(stores.includes('chrome'))('Chrome', () => {
        it.each(['503', '429', '401'])('stops on an upload Google answers with HTTP %s, before submitting', SLOW, code => {
            const r = run('publish-chrome.mjs', { FAKE_CHROME_UPLOAD: code })
            expect(r.code).toBe(1)
            expect(r.out).toContain(`Upload failed: HTTP ${code}`)
            expect(r.out).toContain('Backend Error')
            expect(r.out).not.toContain('Upload accepted')
            expect(r.calls.some(line => line.endsWith('/publish'))).toBe(false)
            expect(published()).toEqual([])
            expect(events().at(-1)).toMatchObject({ store: 'chrome', event: 'failed', reason: `upload refused (HTTP ${code})` })
        })

        it('stops on a submit Google answers with HTTP 503, saying so', SLOW, () => {
            const r = run('publish-chrome.mjs', { FAKE_CHROME_SUBMIT: '503' })
            expect(r.code).toBe(1)
            expect(r.out).toContain('Submit failed: HTTP 503')
            expect(published()).toEqual([])
        })
    })

    describe.runIf(stores.includes('edge'))('Edge', () => {
        it('uploads, waits for the package, then submits and waits for the submission', SLOW, () => {
            const r = run('publish-edge.mjs')
            expect(r.code).toBe(0)
            const api = 'https://api.addons.microsoftedge.microsoft.com/v1/products/product/submissions'
            expect(r.calls.filter(line => line.startsWith('fetch'))).toEqual([
                `fetch POST ${api}/draft/package`,
                `fetch GET ${api}/draft/package/operations/op-package`,
                `fetch POST ${api}`,
                `fetch GET ${api}/operations/op-submit`,
            ])
            expect(published()).toEqual(['edge'])
        })

        it('stops on a package Edge refuses, before submitting', SLOW, () => {
            const r = run('publish-edge.mjs', { FAKE_EDGE: 'refuse-package' })
            expect(r.code).toBe(1)
            expect(r.out).toContain('refused the package')
            expect(r.out).toContain('The package is not valid.')
            expect(r.calls.some(line => line.endsWith('/submissions'))).toBe(false)
            expect(published()).toEqual([])
        })

        it('says the API key is likely expired when Edge answers 401', SLOW, () => {
            const r = run('publish-edge.mjs', { FAKE_EDGE: 'unauthorized' })
            expect(r.code).toBe(1)
            expect(r.out).toContain('The Edge API key is likely expired')
        })

        it('stops before building once EDGE_API_KEY_EXPIRY has passed', SLOW, () => {
            const r = run('publish-edge.mjs', { EDGE_API_KEY_EXPIRY: '2020-01-01' })
            expect(r.code).toBe(1)
            expect(r.out).toContain('expired on 2020-01-01')
            expect(r.calls).toEqual([])
        })

        it("leaves a submission Edge hasn't settled unrecorded, and publish:all calls it unconfirmed", SLOW, () => {
            const alone = run('publish-edge.mjs', { FAKE_EDGE: 'slow' })
            expect(alone.code).toBe(0)
            expect(alone.out).toContain('still processing the submission')
            expect(published()).toEqual([])
            expect(events().at(-1)).toMatchObject({ store: 'edge', event: 'unconfirmed' })

            const all = run('publish-all.mjs', { FAKE_EDGE: 'slow' })
            expect(all.code).toBe(1)
            expect(all.out).toContain('Not confirmed by the store: Edge')
            expect(events().at(-1)).toMatchObject({ event: 'publish:all finished', unconfirmed: ['edge'] })
        })
    })

    describe.runIf(stores.includes('firefox'))('Firefox', () => {
        it('sends the commit that was built as source, and nothing uncommitted, untracked or secret', SLOW, () => {
            const committed = git('ls-files', '--', '.', ...(settings.sourceZipExcludes || []).map(p => `:(exclude)${p}`))
                .split('\n')
                .sort()
            if (settings.notBuildInputs.includes('scripts')) {
                write('scripts/x.txt', 'uncommitted\n')
                write('scripts/notes.txt', 'untracked\n')
            }
            write('.env', 'FIREFOX_JWT_SECRET=secret\n')
            const r = run('publish-firefox.mjs', { FAKE_ZIP_SHOW: 'scripts/x.txt' })
            expect(r.code).toBe(0)
            expect(r.calls).toContain(`sign approvalTimeout=0 source=${sourceZip}`)
            const zipped = JSON.parse(r.calls.find(line => line.startsWith('zip [')).slice('zip '.length))
            expect(zipped).toEqual(committed)
            expect(zipped).not.toContain('.env')
            if (committed.includes('scripts/x.txt')) expect(r.calls).toContain('zip scripts/x.txt: not the extension')
            // The zip goes once AMO has it
            expect(exists(sourceZip)).toBe(false)
            expect(r.calls).toContain(`amo description ${JSON.stringify(read('STORE_DESCRIPTION.txt').trim())}`)
        })

        it('sets the listing description alone with --text-only', SLOW, () => {
            // No build yet to read the add-on id from
            const r = run('publish-firefox.mjs', { FIREFOX_EXTENSION_ID: 'test@example.com' }, ['--text-only'])
            expect(r.code).toBe(0)
            expect(built(r.calls)).toEqual([])
            expect(r.calls).toContain(`amo description ${JSON.stringify(read('STORE_DESCRIPTION.txt').trim())}`)
            expect(published()).toEqual([])
        })

        describe('after a run that stopped once AMO took the version', () => {
            it('counts as published on the rerun when the earlier submission was this code', SLOW, () => {
                expect(run('publish-firefox.mjs', { FAKE_AMO: 'fail' }).code).toBe(1)
                expect(published()).toEqual([])
                expect(status().firefoxSubmissions).toHaveLength(1)

                const rerun = run('publish-firefox.mjs', { FAKE_AMO: 'exists' })
                expect(rerun.code).toBe(0)
                expect(rerun.out).toContain(`AMO already has ${VERSION} from this code`)
                expect(published()).toEqual(['firefox'])
                // The refused submission isn't kept as one AMO may hold
                expect(status().firefoxSubmissions).toHaveLength(1)
            })

            it("isn't counted when nothing here shows AMO got this code, unless accepted by hand", SLOW, () => {
                const refused = run('publish-firefox.mjs', { FAKE_AMO: 'exists' })
                expect(refused.code).toBe(1)
                expect(refused.out).toContain('PUBLISH_FIREFOX_ACCEPT_EXISTING=1')
                expect(published()).toEqual([])

                const accepted = run('publish-firefox.mjs', { FAKE_AMO: 'exists', PUBLISH_FIREFOX_ACCEPT_EXISTING: '1' })
                expect(accepted.code).toBe(0)
                expect(published()).toEqual(['firefox'])
            })

            it('stops every store from shipping other code under that version', SLOW, () => {
                expect(run('publish-firefox.mjs', { FAKE_AMO: 'fail' }).code).toBe(1)
                write('src/main.ts', 'export const main = 2\n')
                commitAll('other code')
                const r = run('publish-all.mjs')
                expect(r.code).toBe(1)
                expect(r.calls).toEqual([])
                expect(r.out).toContain("didn't finish, so AMO may have that code")
            })
        })
    })

    describe('the GitHub release', () => {
        const TAG = `v${VERSION}`
        const gh = () => JSON.parse(fs.readFileSync(path.join(tmp, 'gh.json'), 'utf8'))
        const ghWrites = lines => lines.filter(line => /^gh release (create|upload|edit) /.test(line))
        const zipStores = stores.filter(store => store !== 'firefox')
        const kept = store => path.join('release-files', VERSION, RELEASE_FILES[store])
        const short = sha => sha.slice(0, 7)
        // The commit GitHub's main is at
        const githubMain = () => gitIn(remote, 'rev-parse', 'refs/heads/main')

        it('is made once every store has the version, with the packages they got, at the commit they got', SLOW, () => {
            const builtFrom = git('rev-parse', 'HEAD')
            const first = run('publish-all.mjs', FAIL[stores[0]])
            expect(ghWrites(first.calls)).toEqual([])
            const uploaded = Object.fromEntries(first.calls.filter(l => l.startsWith('upload ')).map(l => l.split(' ').slice(1)))

            const r = run('publish-all.mjs')
            expect(r.code).toBe(0)
            for (const line of r.calls.filter(l => l.startsWith('upload '))) uploaded[line.split(' ')[1]] = line.split(' ')[2]
            // Made as a draft, checked, then published
            const writes = ghWrites(r.calls)
            expect(writes[0]).toMatch(new RegExp(`^gh release create ${TAG} .*--draft --target ${builtFrom}`))
            expect(writes.at(-1)).toMatch(new RegExp(`^gh release edit ${TAG} .*--draft=false .*--latest=true`))
            const [release] = gh().releases
            expect(gh().releases).toHaveLength(1)
            expect(release).toMatchObject({ tag: TAG, draft: false, target: builtFrom, title: VERSION })
            expect(gh().tags[TAG]).toBe(builtFrom)
            expect(release.assets.map(a => a.name).sort()).toEqual(stores.map(s => RELEASE_FILES[s]).sort())
            // The same bytes each store took, and the file Mozilla signed
            const digest = file => release.assets.find(a => a.name === file).digest
            for (const store of zipStores) expect(digest(RELEASE_FILES[store])).toBe(`sha256:${uploaded[store]}`)
            if (stores.includes('firefox')) expect(digest('firefox.xpi')).toBe(`sha256:${sha256(XPI)}`)
            // Only the store that was missing built: the release rebuilt nothing
            expect(built(r.calls)).toEqual([stores[0]])
            expect(release.notes).toContain(`A note for ${VERSION}.`)
            expect(release.notes).toContain(builtFrom)
            expect(status().release).toMatchObject({ tag: TAG, commit: builtFrom })

            const again = run('publish-release.mjs')
            expect(again.code).toBe(0)
            expect(again.out).toContain(`${VERSION} is already released`)
            expect(again.calls).toEqual([])
        })

        describe("when GitHub's main doesn't have the commit the stores got", () => {
            // Two commits GitHub doesn't have: the stores get the second
            const commitTwo = () => {
                for (const n of [2, 3]) {
                    write('src/main.ts', `export const main = ${n}\n`)
                    commitAll(`main ${n}`)
                }
                return git('rev-parse', 'HEAD')
            }
            // The release stopped with the message it gave before it pushed, and why it didn't push
            const leftToYou = (r, builtFrom, why) => {
                expect(r.out).toContain(`${short(builtFrom)}, the commit the stores got, isn't on GitHub's main yet. It wasn't pushed: ${why}.`)
                expect(r.out).toContain('Push it, then run')
                expect(ghWrites(r.calls)).toEqual([])
                expect(events().some(e => e.event === 'pushed')).toBe(false)
                expect(events().at(-1)).toMatchObject({ store: 'github', event: 'failed', reason: `commit not on GitHub: ${why}` })
            }

            it('publish:all pushes it there, saying what it pushes, then makes the release', SLOW, () => {
                const builtFrom = commitTwo()
                const r = run('publish-all.mjs')
                expect(r.code).toBe(0)
                expect(r.out).toContain(`Pushing ${short(builtFrom)}, the commit the stores got, to GitHub's main: 2 commits GitHub doesn't have yet.`)
                expect(githubMain()).toBe(builtFrom)
                expect(gh().releases[0]).toMatchObject({ tag: TAG, draft: false, target: builtFrom })
                const github = events().filter(e => e.store === 'github')
                expect(github.map(e => e.event)).toEqual(['started', 'pushed', 'released'])
                expect(github[1]).toMatchObject({ commit: short(builtFrom), branch: 'main', commits: 2 })
                expect(run('publish-log.mjs').out).toContain('2 commits to main')
            })

            // One check fails at each step while the others pass, so each step shows
            // that check alone keeping the commit off GitHub
            it("leaves the push to you while your main lacks it, origin is another repo, it wouldn't fast-forward or GitHub refuses it, then pushes that commit alone", SLOW, () => {
                const start = githubMain()
                git('checkout', '-q', '-b', 'side')
                const builtFrom = commitTwo()
                const first = run('publish-all.mjs')
                expect(first.code).toBe(0)
                expect(published()).toEqual(sorted(stores))
                leftToYou(first, builtFrom, "your main doesn't have it")
                git('checkout', '-q', 'main')
                git('merge', '-q', '--ff-only', 'side')

                // origin is another repo, which a push would reach here too
                const elsewhere = 'git@github.invalid:someone/else.git'
                git('remote', 'set-url', 'origin', elsewhere)
                git('config', '--add', `url.${remote}.insteadOf`, elsewhere)
                const notOrigin = run('publish-release.mjs')
                expect(notOrigin.code).toBe(1)
                leftToYou(notOrigin, builtFrom, `origin here isn't ${settings.githubRelease}`)
                git('remote', 'set-url', 'origin', ORIGIN)

                // GitHub's main has a commit pushed from another clone
                const other = path.join(tmp, 'other')
                gitIn(tmp, 'clone', '-q', remote, other)
                fs.writeFileSync(path.join(other, 'elsewhere.txt'), 'pushed from another clone\n')
                gitIn(other, 'add', '-A')
                gitIn(other, 'commit', '-qm', 'elsewhere')
                gitIn(other, 'push', '-q', 'origin', 'main')
                const theirs = githubMain()
                const diverged = run('publish-release.mjs')
                expect(diverged.code).toBe(1)
                leftToYou(diverged, builtFrom, "GitHub's main has commits it doesn't build on, so pushing it wouldn't be a fast-forward")
                expect(githubMain()).toBe(theirs)
                gitIn(remote, 'update-ref', 'refs/heads/main', start)

                // GitHub refuses the push, as its branch protection would
                const hook = path.join(remote, 'hooks', 'pre-receive')
                fs.mkdirSync(path.dirname(hook), { recursive: true })
                fs.writeFileSync(hook, '#!/bin/sh\necho "main is protected" >&2\nexit 1\n', { mode: 0o755 })
                gitIn(remote, 'config', 'core.hooksPath', path.dirname(hook))
                const refused = run('publish-release.mjs')
                expect(refused.code).toBe(1)
                expect(refused.out).toContain(`Pushing ${short(builtFrom)}`)
                expect(refused.out).toContain('main is protected')
                expect(refused.out).toContain("It wasn't pushed: the push failed")
                expect(ghWrites(refused.calls)).toEqual([])
                expect(events().at(-1)).toMatchObject({ store: 'github', event: 'failed', reason: 'push failed' })
                fs.rmSync(hook)
                expect(githubMain()).toBe(start)
                expect(events().some(e => e.event === 'pushed')).toBe(false)

                // Then yarn publish:release pushes that commit, not your main's later one
                write('NOTES.md', 'a later commit\n')
                commitAll('later')
                const later = run('publish-release.mjs')
                expect(later.code).toBe(0)
                expect(later.out).toContain(`Pushing ${short(builtFrom)}, the commit the stores got, to GitHub's main: 2 commits GitHub doesn't have yet.`)
                expect(githubMain()).toBe(builtFrom)
                expect(gh().releases[0]).toMatchObject({ tag: TAG, draft: false, target: builtFrom })
                expect(events().filter(e => e.store === 'github').slice(-3).map(e => e.event)).toEqual(['started', 'pushed', 'released'])
            })
        })

        it("pushes nothing when GitHub's main has the commit, though GitHub's compare API errs", SLOW, () => {
            const r = run('publish-all.mjs', { FAKE_GH_FAIL: 'compare' })
            expect(r.code).toBe(0)
            expect(r.out).not.toContain('Pushing')
            expect(events().some(e => e.event === 'pushed')).toBe(false)
            expect(gh().releases[0]).toMatchObject({ tag: TAG, draft: false })
        })

        it('needs every store to have the version first', SLOW, () => {
            expect(run(`publish-${stores[0]}.mjs`).code).toBe(0)
            const r = run('publish-release.mjs')
            expect(r.code).toBe(1)
            expect(r.out).toContain(`got ${VERSION} yet`)
            expect(r.calls).toEqual([])
        })

        it.runIf(stores.includes('firefox'))("waits for Mozilla's signature, and leaves the release to a rerun when it doesn't come", SLOW, () => {
            const waits = { RELEASE_AMO_POLL_MS: '20', RELEASE_AMO_WAIT_MS: '150' }
            const unsigned = run('publish-all.mjs', { FAKE_AMO_SIGNED: 'unreviewed', ...waits })
            expect(unsigned.code).toBe(0)
            expect(unsigned.out).toContain("Mozilla hasn't signed")
            expect(ghWrites(unsigned.calls)).toEqual([])

            const later = run('publish-release.mjs', { FAKE_AMO_SIGNED: 'later', ...waits })
            expect(later.code).toBe(0)
            expect(later.out).toContain('Waiting for Mozilla to sign')
            expect(gh().releases[0].draft).toBe(false)
        })

        it.runIf(stores.includes('firefox'))("refuses a signed package that isn't the file AMO describes", SLOW, () => {
            const r = run('publish-all.mjs', { FAKE_AMO_SIGNED: 'badhash' })
            expect(r.out).toContain("doesn't match AMO's hash")
            expect(ghWrites(r.calls)).toEqual([])
            expect(exists(kept('firefox'))).toBe(false)
        })

        it.runIf(zipStores.length)('uses the packages the stores took, and rebuilds one only while the code is the same', SLOW, () => {
            const store = zipStores[0]
            // The release waits: GitHub doesn't answer
            expect(run('publish-all.mjs', { FAKE_GH_DOWN: '1' }).code).toBe(0)
            write(kept(store), 'changed\n')
            const changed = run('publish-release.mjs')
            expect(changed.code).toBe(1)
            expect(changed.out).toContain(`isn't the package ${NAMES[store]} got`)
            expect(ghWrites(changed.calls)).toEqual([])
            // A kept file with no record of what the store took can't be checked
            const unrecorded = status()
            delete unrecorded.uploads[store]
            write('.publish-status.json', JSON.stringify(unrecorded))
            const unchecked = run('publish-release.mjs')
            expect(unchecked.code).toBe(1)
            expect(unchecked.out).toContain(`no record of the package ${NAMES[store]} got`)
            expect(unchecked.out).not.toContain('changed after')

            fs.rmSync(path.join(repo, kept(store)))
            write('src/main.ts', 'export const main = 2\n')
            commitAll('other code')
            const other = run('publish-release.mjs')
            expect(other.code).toBe(1)
            expect(other.out).toContain("can't be rebuilt here")
            expect(built(other.calls)).toEqual([])

            write('src/main.ts', 'export const main = 1\n')
            commitAll('the same code again')
            const rebuilt = run('publish-release.mjs')
            expect(rebuilt.out).not.toContain('failed')
            expect(rebuilt.code).toBe(0)
            expect(built(rebuilt.calls)).toEqual([store])
            const asset = gh().releases[0].assets.find(a => a.name === RELEASE_FILES[store])
            expect(asset.digest).toBe(`sha256:${sha256(fs.readFileSync(path.join(repo, kept(store))))}`)
        })

        it('--dry-run makes every check, says what it would push, and changes nothing on GitHub', SLOW, () => {
            write('src/main.ts', 'export const main = 2\n')
            commitAll('not on GitHub yet')
            const builtFrom = git('rev-parse', 'HEAD')
            const before = githubMain()
            // The release waits: GitHub doesn't answer
            expect(run('publish-all.mjs', { FAKE_GH_DOWN: '1' }).code).toBe(0)
            const dry = run('publish-release.mjs', {}, ['--dry-run'])
            expect(dry.code).toBe(0)
            expect(dry.out).toContain(`would push ${short(builtFrom)}, the commit the stores got, to GitHub's main: 1 commit GitHub doesn't have yet`)
            expect(dry.out).toContain(`would run: git push --no-follow-tags origin ${builtFrom}:refs/heads/main`)
            expect(dry.out).toContain(`${TAG} is ready to release`)
            for (const store of stores) expect(dry.out).toContain(RELEASE_FILES[store])
            expect(dry.out).toContain(`would run: gh release create ${TAG}`)
            expect(ghWrites(dry.calls)).toEqual([])
            expect(githubMain()).toBe(before)
            expect(fs.existsSync(path.join(tmp, 'gh.json'))).toBe(false)
            expect(status().release).toBeUndefined()
            // A dry run logs nothing: the last entry is the run GitHub didn't answer
            expect(events().at(-1)).toMatchObject({ store: 'github', event: 'failed' })
        })

        it('finishes a draft an earlier run left', SLOW, () => {
            expect(run('publish-all.mjs', { FAKE_GH_FAIL: 'upload' }).code).toBe(0)
            expect(gh().releases[0]).toMatchObject({ draft: true, assets: [] })
            const again = run('publish-release.mjs')
            expect(again.code).toBe(0)
            expect(ghWrites(again.calls)[0]).toMatch(new RegExp(`^gh release upload ${TAG} .*--clobber`))
            expect(gh().releases).toHaveLength(1)
            expect(gh().releases[0].draft).toBe(false)
            expect(gh().releases[0].assets).toHaveLength(stores.length)
        })

        it('uses a tag already on GitHub at the commit as it is, naming no target', SLOW, () => {
            const builtFrom = git('rev-parse', 'HEAD')
            fs.writeFileSync(path.join(tmp, 'gh.json'), JSON.stringify({ tags: { [TAG]: builtFrom }, releases: [] }))
            expect(run('publish-all.mjs').code).toBe(0)
            const r = run('publish-release.mjs')
            expect(r.out).toContain('already released')
            expect(gh().releases[0]).toMatchObject({ tag: TAG, draft: false })
            expect(gh().tags[TAG]).toBe(builtFrom)
        })

        it("says how to push the tag when GitHub wants gh's workflow permission, then uses the pushed tag", SLOW, () => {
            const builtFrom = git('rev-parse', 'HEAD')
            const refused = run('publish-all.mjs', { FAKE_GH_FAIL: 'workflow' })
            expect(refused.code).toBe(0)
            expect(refused.out).toContain(`git push origin ${builtFrom}:refs/tags/${TAG}`)
            // Nothing was made on GitHub
            expect(fs.existsSync(path.join(tmp, 'gh.json'))).toBe(false)
            // The push, by hand
            fs.writeFileSync(path.join(tmp, 'gh.json'), JSON.stringify({ tags: { [TAG]: builtFrom }, releases: [] }))
            const r = run('publish-release.mjs', { FAKE_GH_FAIL: 'workflow' })
            expect(r.code).toBe(0)
            expect(ghWrites(r.calls).some(line => line.includes('--target'))).toBe(false)
            expect(gh().releases[0]).toMatchObject({ tag: TAG, draft: false })
        })

        it('stops when GitHub has the tag at another commit', SLOW, () => {
            fs.writeFileSync(path.join(tmp, 'gh.json'), JSON.stringify({ tags: { [TAG]: 'f'.repeat(40) }, releases: [] }))
            const r = run('publish-all.mjs')
            expect(r.out).toContain(`The tag ${TAG} on GitHub is at fffffff`)
            expect(ghWrites(r.calls)).toEqual([])
        })

        it("stops when gh's account can't write to the repo", SLOW, () => {
            const r = run('publish-all.mjs', { FAKE_GH_PERMISSION: 'READ' })
            expect(r.out).toContain("gh's account can't make releases")
            expect(ghWrites(r.calls)).toEqual([])
        })

        it("leaves Latest with a newer version's release", SLOW, () => {
            const newer = { tag: 'v9.9.9', draft: false, target: 'a'.repeat(40), assets: [] }
            fs.writeFileSync(path.join(tmp, 'gh.json'), JSON.stringify({ tags: { 'v9.9.9': newer.target }, releases: [newer] }))
            expect(run('publish-all.mjs').code).toBe(0)
            expect(gh().releases.find(r => r.tag === TAG)).toMatchObject({ draft: false, latest: false })
        })

        it('takes Latest from a newer version pulled back to a pre-release after a store refused it', SLOW, () => {
            const pulled = { tag: 'v9.9.9', draft: false, prerelease: true, target: 'a'.repeat(40), assets: [] }
            fs.writeFileSync(path.join(tmp, 'gh.json'), JSON.stringify({ tags: { 'v9.9.9': pulled.target }, releases: [pulled] }))
            expect(run('publish-all.mjs').code).toBe(0)
            expect(gh().releases.find(r => r.tag === TAG)).toMatchObject({ draft: false, prerelease: false, latest: true })
        })
    })

    describe('the publish log', () => {
        it('keeps every run, and yarn publish:log prints it', SLOW, () => {
            const builtFrom = git('rev-parse', 'HEAD').slice(0, 7)
            run('publish-all.mjs', FAIL[stores[0]])
            run('publish-all.mjs')
            const seen = events().map(e => [e.store || '', e.event])
            expect(seen).toEqual([
                [stores[0], 'started'],
                [stores[0], 'failed'],
                ...stores.slice(1).flatMap(store => [
                    [store, 'started'],
                    [store, 'published'],
                ]),
                ['', 'publish:all finished'],
                [stores[0], 'started'],
                [stores[0], 'published'],
                ['', 'publish:all finished'],
                ['github', 'started'],
                ['github', 'released'],
            ])
            expect(events().find(e => e.event === 'published')).toMatchObject({ version: VERSION, commit: builtFrom })
            expect(events()[3 + 2 * (stores.length - 1) - 1]).toMatchObject({ failed: [stores[0]] })

            const printed = run('publish-log.mjs')
            expect(printed.code).toBe(0)
            expect(printed.out).toMatch(/when\s+version\s+store\s+event\s+commit\s+detail/)
            expect(printed.out).toContain('publish:all finished')
            if (settings.storeCheck) expect(printed.out).toContain(settings.storeCheck)
        })
    })

    describe('shared.json', () => {
        it('stops every script before anything runs when its publish settings are wrong', SLOW, () => {
            write('shared.json', JSON.stringify({ modules: { publish: { ...settings, unknownSetting: true } } }))
            commitAll('a bad setting')
            for (const script of ['publish-all.mjs', ...stores.map(store => `publish-${store}.mjs`), 'publish-log.mjs']) {
                const r = run(script)
                expect(r.code).toBe(1)
                expect(r.out).toContain('unknown setting "unknownSetting"')
                expect(r.calls).toEqual([])
            }
        })

        it("keeps a store it doesn't list from being published to", SLOW, () => {
            for (const store of ['chrome', 'edge', 'firefox'].filter(s => !stores.includes(s))) {
                const r = run(`publish-${store}.mjs`)
                expect(r.code).toBe(1)
                expect(r.out).toContain(`${NAMES[store]} isn't one of this extension's stores`)
                expect(r.calls).toEqual([])
            }
        })
    })

    describe.runIf(kase.repo)('in this repo', () => {
        it("names yarn scripts package.json has", () => {
            const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts || {}
            // publish:all tells you to run publish:release when the release has to wait
            for (const script of [...stores.map(store => BUILD[store]), ...checks.map(check => check.script), 'publish:release']) {
                expect(scripts, `package.json has no "${script}" script`).toHaveProperty([script])
            }
        })

        it('points its README to the install steps and the latest release', () => {
            const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
            expect(readme).toContain('(INSTALL.md)')
            expect(readme).toContain(`https://github.com/${settings.githubRelease}/releases/latest`)
        })

        it('keeps the release packages out of git', () => {
            const ignored = spawnSync('git', ['check-ignore', '-q', 'release-files/1.2.3/chrome.zip'], { cwd: ROOT, env: GIT_ENV })
            expect(ignored.status, '.gitignore should cover release-files/').toBe(0)
        })

        // The same-code checks leave STORE_DESCRIPTION.txt out when shared.json says the
        // extension never shows its release notes. If its code starts reading them
        // (notesGlobal, which webpack fills from the description), a reworded note
        // changes the code: set showsReleaseNotes to true.
        it.runIf(!settings.showsReleaseNotes)("doesn't show its release notes, as shared.json says", () => {
            const src = path.join(ROOT, 'src')
            const readers = fs
                .readdirSync(src, { recursive: true })
                .filter(f => /\.(m?[jt]sx?|html)$/.test(f) && !/__tests__|\.d\.ts$/.test(f))
                .filter(f => fs.readFileSync(path.join(src, f), 'utf8').includes(settings.notesGlobal))
            expect(readers).toEqual([])
        })
    })
})
