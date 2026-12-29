// Synced from the shared source (see shared.json): change it there, not here.
//
// What the publish tests share. They run the real publish scripts in a scratch git
// repo set up with this repo's publish settings (shared.json) and its .gitignore,
// against a fake yarn (the checks and the builds), fake pbcopy and open, a fake gh
// for the GitHub release, a bare repo standing in for GitHub's copy of the code,
// which the release pushes to, a fake web-ext package for AMO, a fake Chrome with
// the stores' forms in it, and a fetch stub for the stores' APIs. The shared source
// runs them with each case in PUBLISH_TEST_CASES instead. The tests are in five files,
// which vitest runs side by side: publish.test.mjs, publish-forms.test.mjs for the
// stores' forms, publish-pictures.test.mjs for the pictures in their listings,
// publish-reviews.test.mjs for the versions in review, and publish-release.test.mjs
// for the GitHub release.
import { beforeEach, afterEach } from 'vitest'
import { execFileSync, spawn, spawnSync } from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import zlib from 'zlib'
import { fileURLToPath, pathToFileURL } from 'url'
import { versionLineExample } from '../settings.mjs'
import { picturesFor, uploadName } from '../pictures.mjs'

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SCRIPTS = [
    'scripts/lib/env.mjs',
    ...[
        'settings', 'common', 'publish-all', 'publish-chrome', 'publish-edge', 'publish-firefox', 'publish-release', 'publish-log',
        'publish-forms', 'listing', 'store-forms', 'publishing-chrome', 'chrome-api', 'reviews', 'pictures',
    ].map(name => `scripts/publishing/${name}.mjs`),
]
export const SLOW = { timeout: 60_000 }
export const VERSION = '1.2.3'
// The package AMO's stub says Mozilla signed
export const XPI = 'signed by Mozilla\n'
export const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
export const md5 = bytes => crypto.createHash('md5').update(bytes).digest('hex')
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

// The box in each store's listing for a video's address
export const VIDEO_BOX = { chrome: 'Global promo video', edge: 'YouTube video URL' }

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

// A PNG of these chunks: [[type, data]]
export function pngOf(chunks) {
    const written = ([type, data]) => {
        const body = Buffer.concat([Buffer.from(type), data])
        const [length, crc] = [Buffer.alloc(4), Buffer.alloc(4)]
        length.writeUInt32BE(data.length)
        crc.writeUInt32BE(zlib.crc32(body))
        return Buffer.concat([length, body, crc])
    }
    return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), ...chunks.map(written)])
}

// One of these rows, each a buffer of what its pixels hold. `filters` are taken in turn,
// a row's own being what it holds more than that filter foretells.
export function writePng({ width, height, depth = 8, color, rows, filters = [0], more = [], interlaced = 0 }) {
    const step = Math.max(1, ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[color] * depth) >> 3)
    const filtered = rows.map((row, y) => {
        const filter = filters[y % filters.length]
        if (!filter) return Buffer.concat([Buffer.of(0), row])
        const near = i => [row[i - step] || 0, rows[y - 1]?.[i] || 0, (i >= step && rows[y - 1]?.[i - step]) || 0]
        const foretold = i => {
            const [left, above, corner] = near(i)
            const closest = [left, above, corner].toSorted((a, b) => Math.abs(left + above - corner - a) - Math.abs(left + above - corner - b))[0]
            return [0, left, above, (left + above) >> 1, closest][filter]
        }
        return Buffer.concat([Buffer.of(filter), Buffer.from(row.map((byte, i) => byte - foretold(i)))])
    })
    const header = Buffer.alloc(13)
    header.writeUInt32BE(width, 0)
    header.writeUInt32BE(height, 4)
    header.set([depth, color, 0, 0, interlaced], 8)
    return pngOf([['IHDR', header], ...more, ['IDAT', zlib.deflateSync(Buffer.concat(filtered))], ['IEND', Buffer.alloc(0)]])
}

// A picture of a kind (settings.mjs) in one color, which its `name` picks
const SIZES = { icon: [128, 128], logo: [300, 300], smallTile: [440, 280], largeTile: [1400, 560], screenshots: [640, 400] }
const drawn = new Map()
export function picture(kind, name, [width, height] = SIZES[kind]) {
    const key = [name, width, height].join()
    if (!drawn.has(key)) {
        const row = Buffer.alloc(width * 3, crypto.createHash('md5').update(name).digest().subarray(0, 3))
        drawn.set(key, writePng({ width, height, color: 2, rows: Array(height).fill(row) }))
    }
    return drawn.get(key)
}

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

// What the stores say of a version in review, for the two fakes that speak for them.
// FAKE_IN_REVIEW names it for each ({"chrome":"1.2.2"}). Once it's canceled a store
// still shows it, the first time it's asked. FAKE_CANCEL=refused: it doesn't get canceled.
const REVIEWS = `
const canceledFile = process.env.FAKE_LOG + '.canceled'
const canceled = () => (fs.existsSync(canceledFile) ? JSON.parse(fs.readFileSync(canceledFile, 'utf8')) : {})
const cancelIn = (store, looks) => fs.writeFileSync(canceledFile, JSON.stringify({ ...canceled(), [store]: looks }))
function reviewAt(store) {
    const version = JSON.parse(process.env.FAKE_IN_REVIEW || '{}')[store]
    const looks = canceled()[store]
    return version && looks !== 0 ? { version, looks } : null
}
`

// The pictures each store's listing shows, for the same two: $FAKE_PICTURES/shown.json
// has { store: { kind: [{ name, md5 }] } }, and each picture is there by its MD5
const SHOWN = `
const pictureFile = name => process.env.FAKE_PICTURES + '/' + name
const shownAt = store => JSON.parse(fs.readFileSync(pictureFile('shown.json'), 'utf8'))[store] || {}
const showAt = (store, shown) => fs.writeFileSync(pictureFile('shown.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(pictureFile('shown.json'), 'utf8')), [store]: shown }))
const takePicture = (name, bytes) => {
    const md5 = crypto.createHash('md5').update(bytes).digest('hex')
    fs.writeFileSync(pictureFile(md5), bytes)
    return { name, md5 }
}
`

// The publishing Chrome, as far as the scripts can tell. It speaks Chrome's protocol
// over the pipe, and answers what store-forms.mjs asks a page as the stores' forms
// would, with each store's draft kept in $FAKE_FORMS: { chrome: { box: text }, edge },
// and its pictures as SHOWN keeps them. (The shared source's tests ask real pages the
// same.) It logs each save, each picture put in, any button pressed but the ones for
// those, and any of the scripts' secrets it was started with.
// FAKE_DASHBOARD, one or more of these, at one store alone when it's named
// (blank@edge): signed-out (until someone signs in), other-account (it can't open the
// extension), forgets (a save isn't kept), blank (a page without its form), locked
// (its boxes are closed), asks (the privacy form has a question nobody answered),
// no-cards (Edge's overview shows no submissions), no-overview (it doesn't open),
// no-pictures (the listing doesn't show where they go), no-chooser (its button for one
// asks for no file) and forgets-pictures (they aren't kept).
// And for all of them: open (a window of it is open already, so this one hands over to
// it and quits) and open-once (you quit that window after the first try).
// FAKE_EDIT_ON_SAVE names a file you edit as the first save goes in: a line more, or
// its last line gone with FAKE_EDIT=empty. Without the pipe it's the window you sign in
// with: open until it's told to quit, or, in CI, as if you had quit it yourself.
const FAKE_CHROME = `#!/usr/bin/env node
import fs from 'fs'
import crypto from 'crypto'
const args = process.argv.slice(2)
const log = line => fs.appendFileSync(process.env.FAKE_LOG, line + '\\n')
${REVIEWS}
${SHOWN}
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
    let at, store, opened, typed, saved, cancelAsked
    // The pictures its page shows, each kind's buttons as the script names them, and the
    // kind being changed. Edge keeps each change at once, and Chrome with the save.
    let shown, changing
    const buttons = {}
    const keepPictures = () => mode('forgets-pictures') || showAt(store, shown)
    const changed = () => store === 'edge' && keepPictures()
    const removeLast = () => {
        shown[changing].pop()
        changed()
    }
    const isOverview = () => at.pathname.endsWith('/packages/dashboard')
    // Edge's cards, whose page has to be opened again to show that a cancel is over
    let review
    const cards = () => [
        { version: '1.2.1', status: 'Live' },
        ...(review ? [{ version: review.version, status: review.looks === undefined ? 'In review\u200b' : "We're cancelling the submission. Cancellation may take a while." }] : []),
    ]
    const page = {
        read(options = {}) {
            if (!options) throw new Error('A page takes no null here.')
            const seen = { origin: at.origin, path: at.pathname, status: 200, boxes: [], ticks: ['on: I certify'], buttons: [], submissions: [] }
            if (mode('signed-out') && !fs.existsSync(profile + '/signed-in')) return { ...seen, origin: 'https://sign-in.invalid' }
            // The second Google account signed in there has the extension
            if (at.pathname.startsWith('/u/0/') || mode('other-account')) return { ...seen, status: 404 }
            if (!opened || mode('blank')) return seen
            if (isOverview()) return { ...seen, submissions: mode('no-cards') ? [] : cards() }
            const privacy = at.pathname.endsWith('/privacy')
            // The listing has a box for a video too, empty until one is saved
            const names = privacy ? Object.keys(forms[store]).filter(name => !['Description', options.line].includes(name)) : ['Description', options.line]
            const asked = privacy && mode('asks') ? [{ name: 'Describe the other user data', value: '', open: true }] : []
            return { ...seen, boxes: [...names.map(name => ({ name, value: typed[name] ?? forms[store][name] ?? '', open: !mode('locked') })), ...asked] }
        },
        fill({ name, text }) {
            typed[name] = text
            return true
        },
        pictures({ kinds }) {
            Object.assign(buttons, kinds)
            if (mode('no-pictures')) return null
            const shownAs = ({ name, md5 }) => ({ name: 'Picture ' + name, src: 'https://lh3.googleusercontent.com/' + md5 + '=w128-h128' })
            return Object.fromEntries(Object.keys(kinds).map(kind => [kind, (shown[kind] || []).map(shownAs)]))
        },
        press({ last, ...button }) {
            const { name, pattern, asked } = button
            const isIt = other => JSON.stringify(other) === JSON.stringify(button)
            const kind = Object.keys(buttons).find(kind => isIt(buttons[kind].add) || isIt(buttons[kind].remove))
            if (kind) {
                changing = kind
                if (isIt(buttons[kind].add)) mode('no-chooser') || say({ method: 'Page.fileChooserOpened', params: { backendNodeId: 7 }, sessionId: 'session' })
                else if (store === 'chrome') removeLast()
                return 'pressed'
            }
            if (name === 'Confirm') {
                removeLast()
                return 'pressed'
            }
            if (pattern) {
                opened = true
                return 'pressed'
            }
            if (name === 'Cancel submission') {
                if (process.env.FAKE_CANCEL === 'refused') return 'off'
                if (asked && !cancelAsked) return 'none'
                if (asked) {
                    log('cancel ' + store)
                    cancelIn(store, 1)
                    review = reviewAt(store)
                }
                cancelAsked = !asked
                return 'pressed'
            }
            log((/^Save /.test(name) ? 'saved ' + store + ': ' : 'PRESSED ' + name + ': ') + (Object.keys(typed).join(', ') || 'pictures'))
            if (store === 'chrome') keepPictures()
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
            shown = shownAt(store)
            saved = false
            if (!isOverview()) return {}
            cancelAsked = false
            review = reviewAt(store)
            if (review?.looks) cancelIn(store, review.looks - 1)
            return mode('no-overview') ? { errorText: 'net::ERR_TIMED_OUT' } : {}
        },
        'Runtime.evaluate'({ expression }) {
            const [job, options] = JSON.parse(expression.slice(expression.indexOf(')(...[') + 5, -1))
            return { result: { value: job ? page[job](options) : true } }
        },
        'DOM.setFileInputFiles'({ files: [file], backendNodeId }) {
            if (backendNodeId !== 7) return {}
            const name = file.split('/').pop()
            log('picture ' + store + ' ' + changing + ' ' + name)
            ;(shown[changing] ||= []).push(takePicture(name, fs.readFileSync(file)))
            changed()
        },
    }
    const say = message => fs.writeSync(4, JSON.stringify(message) + '\\0')
    let held = ''
    fs.createReadStream(null, { fd: 3, encoding: 'utf8' }).on('data', chunk => {
        const messages = (held + chunk).split('\\0')
        held = messages.pop()
        for (const { id, method, params } of messages.map(text => JSON.parse(text))) {
            say({ id, result: commands[method]?.(params) || {} })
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
// working on the upload after it answers), stuck (it never gets done with it) or warns
// (it takes the submit, with a warning). FAKE_CHROME_UPLOAD, FAKE_CHROME_SUBMIT or
// FAKE_CHROME_STATUS=<status>: that call answers Google's error body with that HTTP
// status. FAKE_EDGE: ok, unauthorized, refuse-package, refuse-submit, slow (the submission
// never settles) or slow-package (the package doesn't). With a version in review
// (REVIEWS), Google refuses an upload and Edge a submission.
// FAKE_COMMIT_DURING_SUBMIT: other code is committed while a store's step waits.
// FAKE_CTRL_C: the first store call of a store's own script, after its login, gets
// Ctrl+C, as at that store's prompt (only that script sees it, and exits 130).
// FAKE_TOKEN: expired (Google no longer takes the refresh token) or down (it doesn't
// answer).
// FAKE_AMO_SIGNED: public (default), unreviewed, later (unreviewed the first time
// it's asked), missing (404), down (it doesn't answer) or badhash (the download isn't the
// file AMO describes).
// FAKE_AMO_PICTURES: refused (it takes no picture) or down (it doesn't say what it shows).
// Google's picture host sends a small one unless it's asked for the original, which here is
// a 404. Each call is logged, but for a look at a picture Google's page shows, as the
// page's other reads aren't. Each package uploaded is logged with its hash.
const STUB_FETCH = `import fs from 'fs'
import crypto from 'crypto'
import { execFileSync } from 'child_process'
const log = line => fs.appendFileSync(process.env.FAKE_LOG, line + '\\n')
${REVIEWS}
${SHOWN}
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
// AMO's API for the listing. It lists the screenshots in another order than it shows them.
async function amoListing(method, rest, { headers, body }) {
    const { icon = [], screenshots = [] } = shownAt('firefox')
    const show = changed => showAt('firefox', { icon, screenshots, ...changed })
    if (!headers?.Authorization?.startsWith('JWT ')) return json({ detail: 'Authentication credentials were not provided.' }, 401)
    if (method === 'GET' && !rest) {
        if (process.env.FAKE_AMO_PICTURES === 'down') return json({}, 503)
        const previews = screenshots.map(({ id, position, md5 }) => ({ id, position, image_url: 'https://addons.mozilla.org/user-media/previews/full/' + md5 }))
        return json({ icon_url: 'https://addons.mozilla.org/user-media/addon_icons/0/1-64.png?modified=' + icon[0]?.md5.slice(0, 8), previews: previews.reverse() })
    }
    if (method === 'PATCH' && !rest && headers['Content-Type'] === 'application/json') {
        for (const [field, text] of Object.entries(JSON.parse(body))) log('amo ' + field + ' ' + JSON.stringify(text['en-US']))
        return json({})
    }
    if (method === 'DELETE' && rest.startsWith('previews/')) {
        show({ screenshots: screenshots.filter(({ id }) => rest !== 'previews/' + id + '/') })
        return new Response(null, { status: 204 })
    }
    // A form names its own content type, with what parts it
    const field = { PATCH: 'icon', POST: 'image' }[method]
    if (rest !== { PATCH: '', POST: 'previews/' }[method] || !(body instanceof FormData) || headers['Content-Type']) throw new Error('unexpected request to AMO: ' + method + ' ' + rest)
    if (process.env.FAKE_AMO_PICTURES === 'refused') return json({ [field]: ['Images must be either PNG or JPG.'] }, 400)
    const file = body.get(field)
    const taken = takePicture(file.name, Buffer.from(await file.arrayBuffer()))
    log('picture firefox ' + field + ' ' + file.name)
    if (field === 'icon') show({ icon: [taken] })
    else show({ screenshots: [...screenshots, { ...taken, id: 1 + Math.max(0, ...screenshots.map(({ id }) => id)), position: Number(body.get('position')) }].sort((a, b) => a.position - b.position) })
    return json({})
}
globalThis.fetch = async (url, init = {}) => {
    const u = String(url)
    const method = init.method || 'GET'
    if (!u.startsWith('https://lh3.googleusercontent.com/')) log(\`fetch \${method} \${u}\`)
    if (u === 'https://oauth2.googleapis.com/token') {
        if (process.env.FAKE_TOKEN === 'down') throw new TypeError('fetch failed')
        return process.env.FAKE_TOKEN === 'expired' ? json({ error: 'invalid_grant', error_description: 'Expired.' }, 400) : json({ access_token: 'token' })
    }
    if (process.env.FAKE_CTRL_C && !process.argv[1].endsWith('publish-all.mjs')) {
        process.kill(process.pid, 'SIGINT')
        await new Promise(() => setInterval(() => {}, 1000)) // waits, as at a prompt, for the signal
    }
    const store = 'https://chromewebstore.googleapis.com'
    const mode = process.env.FAKE_CHROME
    if (u.startsWith(store) && init.headers?.Authorization !== 'Bearer token') return googleError(401)
    if (u === store + '/upload/v2/publishers/publisher/items/ext:upload' && method === 'POST') {
        log('upload chrome ' + hash(init.body))
        if (reviewAt('chrome')) return googleError(400)
        return process.env.FAKE_CHROME_UPLOAD ? googleError(process.env.FAKE_CHROME_UPLOAD) : json({ uploadState: ['slow', 'stuck'].includes(mode) ? 'IN_PROGRESS' : 'SUCCEEDED' })
    }
    if (u === store + '/v2/publishers/publisher/items/ext:fetchStatus') {
        if (process.env.FAKE_CHROME_STATUS) return googleError(process.env.FAKE_CHROME_STATUS)
        const revision = (state, crxVersion) => ({ state, distributionChannels: [{ crxVersion }] })
        const review = reviewAt('chrome')
        if (review?.looks) cancelIn('chrome', review.looks - 1)
        return json({
            lastAsyncUploadState: mode === 'stuck' ? 'IN_PROGRESS' : 'SUCCEEDED',
            publishedItemRevisionStatus: revision('PUBLISHED', '1.2.1'),
            ...(review && { submittedItemRevisionStatus: revision('PENDING_REVIEW', review.version) }),
        })
    }
    if (u === store + '/v2/publishers/publisher/items/ext:cancelSubmission' && method === 'POST') {
        // Its body has to be empty, and so is Google's
        if (init.body || process.env.FAKE_CANCEL === 'refused') return googleError(400)
        log('cancel chrome')
        cancelIn('chrome', 1)
        return new Response(null)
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
            if (mode === 'slow-package') return json({ status: 'InProgress' })
            return json(mode === 'refuse-package' ? { status: 'Failed', errorCode: 'InvalidPackage', message: 'The package is not valid.' } : { status: 'Succeeded' })
        }
        if (method === 'POST' && u.endsWith('/submissions')) {
            commitLater()
            return accepted('op-submit')
        }
        if (u.endsWith('/operations/op-submit')) {
            if (mode === 'slow') return json({ status: 'InProgress' })
            if (mode === 'refuse-submit' || reviewAt('edge')) return json({ status: 'Failed', errorCode: 'InProgressSubmission', message: 'A submission is in review.' })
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
        if (signed === 'down') throw new TypeError('fetch failed')
        if (signed === 'unreviewed') return json({ file: { status: 'unreviewed' } })
        const file = { status: 'public', url: 'https://addons.mozilla.org/firefox/downloads/file/1/x.xpi', hash: 'sha256:' + hash(signed === 'badhash' ? 'other' : XPI) }
        return json({ file })
    }
    if (u === 'https://addons.mozilla.org/firefox/downloads/file/1/x.xpi') return new Response(XPI)
    const listing = u.match(/^https:\\/\\/addons\\.mozilla\\.org\\/api\\/v5\\/addons\\/addon\\/[^/]+\\/(.*)$/)
    if (listing) return amoListing(method, listing[1], init)
    const [, id] = u.match(/^https:\\/\\/(?:lh3\\.googleusercontent\\.com\\/(\\w+)=s0|addons\\.mozilla\\.org\\/user-media\\/previews\\/full\\/(\\w+))$/)?.filter(Boolean) || []
    if (id) return new Response(fs.readFileSync(pictureFile(id)))
    if (u.startsWith('https://lh3.googleusercontent.com/')) return new Response(null, { status: 404 })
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
    const allForms = () => JSON.parse(fs.readFileSync(path.join(tmp, 'forms.json'), 'utf8'))
    const forms = store => allForms()[store]
    // Puts text in one of a store's boxes, as you would in its dashboard
    const setForm = (store, box, text) => fs.writeFileSync(path.join(tmp, 'forms.json'), JSON.stringify({ ...allForms(), [store]: { ...forms(store), [box]: text } }))
    // The pictures a store's listing shows, by their MD5: { kind: [md5] }. `setShown` has it
    // show others, each { name, bytes }.
    const shownFile = () => path.join(tmp, 'pictures', 'shown.json')
    const allShown = () => JSON.parse(fs.readFileSync(shownFile(), 'utf8'))
    const shown = store => Object.fromEntries(Object.entries(allShown()[store]).map(([kind, list]) => [kind, list.map(({ md5 }) => md5)]))
    const setShown = (store, pictures) => {
        const keep = ({ name, bytes }, position) => {
            fs.writeFileSync(path.join(tmp, 'pictures', md5(bytes)), bytes)
            return { name, md5: md5(bytes), id: position + 1, position }
        }
        fs.writeFileSync(shownFile(), JSON.stringify({ ...allShown(), [store]: Object.fromEntries(Object.entries(pictures).map(([kind, list]) => [kind, list.map(keep)])) }))
    }
    const named = settings.listingPictures || {}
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
            FAKE_PICTURES: path.join(tmp, 'pictures'),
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
        fs.rmSync(`${log}.canceled`, { force: true })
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
    // question with its usual answer in capitals), up to `presses` times, or typing each
    // of `presses` when it's a list of answers. Then its input ends, as a pipe left open
    // would keep it running. `again`: ENTER gets pressed a second time each time, once
    // the script has gone on, and its input ends at the question after those. The next
    // question comes a second later then, so it can't be there yet.
    function runInTerminal(script, extra = {}, presses = 1, args = [], again = false) {
        const promptsIn = out => out.match(/Press ENTER|\((Y\/n|y\/N)\)/g)?.length || 0
        const answers = Array.isArray(presses) ? presses : Array(presses).fill('')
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
                for (; pressed < Math.min(promptsIn(out), answers.length); pressed++) {
                    child.stdin.write(`${answers[pressed]}\n`)
                    if (again) setTimeout(() => child.stdin.write('\n'), 100)
                }
                if (again ? promptsIn(out) > answers.length : pressed === answers.length) child.stdin.end()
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
        for (const [kind, files] of Object.entries(named)) for (const file of [files].flat()) write(file, picture(kind, file))
        for (const file of outsideFiles()) write(file, 'not the extension\n')
        if (settings.privacyFile) write(settings.privacyFile, privacy())
        // The stores show the same pictures, which an earlier version put in
        fs.mkdirSync(path.join(tmp, 'pictures'))
        fs.writeFileSync(shownFile(), '{}')
        for (const store of stores) {
            const there = picturesFor(store, named, repo).map(({ kind, files }) => [kind, files.map(file => ({ name: uploadName(file), bytes: file.bytes }))])
            setShown(store, Object.fromEntries(there))
        }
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
        write, read, exists, gitIn, git, commitAll, description, setVersion, privacy, forms, setForm, shown, setShown, status, published, events, built, ran,
        submitted, sorted, outsideFiles, run, runInTerminal,
    }
}
