// Synced from the shared source (see shared.json): change it there, not here.
//
// The publish scripts' settings, shared.json's modules.publish, and the rule for
// a version's release note. Plain functions with no side effects, so tests can
// import them.

export const STORES = ['chrome', 'edge', 'firefox']
export const STORE_NAMES = { chrome: 'Chrome', edge: 'Edge', firefox: 'Firefox' }
// Stores named in a sentence: "Chrome and Edge", or "Chrome, Edge and Firefox"
export const listStores = (stores, word = 'and') => stores.map(store => STORE_NAMES[store]).join(', ').replace(/, (\w+)$/, ` ${word} $1`)
// Each store's file in a GitHub release: the package Chrome and Edge got, and the
// one Mozilla signed. Names that never change, so releases/latest/download/<name>
// always fetches the newest.
export const RELEASE_FILES = { chrome: 'chrome.zip', edge: 'edge.zip', firefox: 'firefox.xpi' }
const DEFAULT_BUILD = { chrome: 'build-chrome', edge: 'build-edge', firefox: 'build-firefox' }

// How the extension's build finds a version's line in VERSION HISTORY: the
// version alone ("0.0.7"), its date and version ("2026/11/16 - 0.0.1"), or
// either. Each gives the version a line names, which the build compares with the
// manifest's. The note is the line after it.
export const VERSION_LINES = {
    version: line => line,
    'date - version': line => line.match(/^[\d/-]+\s*-\s*(.+)$/)?.[1],
    either: line => line.match(/^(?:\d{4}\/\d{2}\/\d{2} - )?(\d+(?:\.\d+)+)$/)?.[1],
}

// The note under `version`'s line in VERSION HISTORY, in the form `versionLine`
// names: the next line, which may start with "- ". '' when there's none.
export function releaseNote(description, version, versionLine) {
    const versionOf = VERSION_LINES[versionLine]
    const lines = String(description || '').split('\n')
    const start = lines.findIndex(l => l.startsWith('VERSION HISTORY'))
    if (start === -1 || !versionOf) return ''
    for (let i = start + 1; i < lines.length; i++) {
        if (versionOf(lines[i].trim()) !== version) continue
        const note = (lines[i + 1] || '').trim().replace(/^-\s*/, '')
        if (note) return note
    }
    return ''
}

// Whether VERSION HISTORY has a line for `version` with a note on the next line
export const hasChangelogEntry = (description, version, versionLine) => !!releaseNote(description, version, versionLine)

// Orders dotted versions (1.2.10 after 1.2.9): below 0 when `a` is older than `b`
export function compareVersions(a, b) {
    const pa = String(a).split('.').map(Number)
    const pb = String(b).split('.').map(Number)
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const d = (pa[i] || 0) - (pb[i] || 0)
        if (d) return d
    }
    return 0
}

// The line a new version's entry starts with, for the message that asks for one
export function versionLineExample(versionLine, version, now = new Date()) {
    if (versionLine === 'version') return version
    const pad = n => String(n).padStart(2, '0')
    return `${now.getFullYear()}/${pad(now.getMonth() + 1)}/${pad(now.getDate())} - ${version}`
}

// The pictures a store's listing shows, which the stores keep apart from the packages:
// what each is called, the stores that show it, and the size they take. All are PNG.
export const PICTURES = {
    icon: { name: 'icon', stores: ['chrome', 'firefox'], takes: '128×128', fits: (w, h) => w === 128 && h === 128 },
    logo: { name: 'logo', stores: ['edge'], takes: 'square, 300×300 or at least 128×128', fits: (w, h) => w === h && w >= 128 },
    smallTile: { name: 'small promo tile', stores: ['chrome', 'edge'], takes: '440×280', fits: (w, h) => w === 440 && h === 280 },
    largeTile: { name: 'large promo tile', stores: ['chrome', 'edge'], takes: '1400×560', fits: (w, h) => w === 1400 && h === 560 },
    screenshots: {
        name: 'screenshots',
        stores: ['chrome', 'edge', 'firefox'],
        takes: '1280×800 or 640×400',
        fits: (w, h) => (w === 1280 && h === 800) || (w === 640 && h === 400),
    },
}
const MOST_SCREENSHOTS = 5 // Chrome's limit, the lowest
const MOST_SUMMARY = 250 // AMO's limit
const LINK = /https?:\/\/\S/i // as AMO spots one (addons-server's URL_RE)

// The one way to write a video's address that Chrome's and Edge's listings both take
const VIDEO_LINK = /^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/

const isText = v => typeof v === 'string' && v.length > 0
const isTextList = v => Array.isArray(v) && v.every(isText)
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

// Each setting, with what makes it wrong ('' when it's fine)
const RULES = {
    // The stores to publish to, in the order publish:all goes through them
    stores: v =>
        Array.isArray(v) && v.length && v.every(s => STORES.includes(s)) && new Set(v).size === v.length
            ? ''
            : `stores must list some of ${STORES.join(', ')}, each once`,
    // Whether the extension shows its release notes (a popup card, say): then the
    // description is part of its code
    showsReleaseNotes: v => (typeof v === 'boolean' ? '' : 'showsReleaseNotes must be true or false'),
    // The build-time name the notes would reach the extension's code by, which a
    // test checks nothing reads when showsReleaseNotes is false
    notesGlobal: v => (isText(v) ? '' : 'notesGlobal must name the build-time global that holds the notes'),
    versionLine: v => (v in VERSION_LINES ? '' : `versionLine must be one of: ${Object.keys(VERSION_LINES).join(', ')}`),
    // The store privacy answers, which go in Chrome's and Edge's privacy forms
    privacyFile: v => (isText(v) ? '' : 'privacyFile must be a file name'),
    // The PNG files that go in the stores' listings (PICTURES). What isn't named is left
    // as the stores have it.
    listingPictures: v =>
        v &&
        typeof v === 'object' &&
        !Array.isArray(v) &&
        Object.entries(v).every(([kind, files]) =>
            kind === 'screenshots' ? isTextList(files) && files.length > 0 && files.length <= MOST_SCREENSHOTS : kind in PICTURES && isText(files),
        )
            ? ''
            : `listingPictures must map some of icon, logo, smallTile and largeTile to a file, and screenshots to a list of 1 to ${MOST_SCREENSHOTS}`,
    // The YouTube video for Chrome's and Edge's listings, and the one version it goes in
    // with. Once a store has that version, its listing's video is left as the store has it.
    listingVideo: v =>
        v && Object.keys(v).sort().join() === 'url,version' && isText(v.version) && /^\d+(\.\d+)*$/.test(v.version) && VIDEO_LINK.test(v.url)
            ? ''
            : 'listingVideo must be { version, url }, with the version it goes in with and a link like https://www.youtube.com/watch?v=1234567890A',
    // The short text under the add-on's name at Firefox's store, which AMO keeps apart from
    // the manifest's description (Chrome and Edge show that one). AMO refuses one with a
    // link, and the description sent with it.
    firefoxSummary: v =>
        isText(v) && v.trim() === v && !v.includes('\n') && v.length <= MOST_SUMMARY && !LINK.test(v)
            ? ''
            : `firefoxSummary must be one line of 1 to ${MOST_SUMMARY} characters with no link in it, which AMO refuses`,
    // The yarn script that makes each store's production build
    build: v =>
        v && typeof v === 'object' && !Array.isArray(v) && Object.entries(v).every(([s, script]) => STORES.includes(s) && isText(script))
            ? ''
            : `build must map stores (${STORES.join(', ')}) to yarn scripts`,
    // The checks publish:all runs first, each a yarn script. A pass is remembered
    // for the code it passed on, unless `remember` is false (a check with its own
    // cache, say).
    checks: v =>
        Array.isArray(v) &&
        v.every(
            ch =>
                ch &&
                isText(ch.script) &&
                Object.keys(ch).every(k => ['script', 'label', 'skipFlag', 'remember'].includes(k)) &&
                (ch.label === undefined || isText(ch.label)) &&
                (ch.skipFlag === undefined || /^--[a-z0-9-]+$/.test(ch.skipFlag)) &&
                (ch.remember === undefined || typeof ch.remember === 'boolean'),
        )
            ? ''
            : 'checks must be a list of { script, label?, skipFlag?, remember? }, with skipFlag like --skip-name',
    // The GitHub repo, owner/name, that gets a release of each version with the
    // files the stores got, for installs from outside the stores
    githubRelease: v => (isText(v) && /^[\w.-]+\/[\w.-]+$/.test(v) ? '' : 'githubRelease must be a GitHub repo, as owner/name'),
    // The tracked files that aren't the extension's code: git pathspecs
    notBuildInputs: v => (isTextList(v) && !v.some(p => p.startsWith(':')) ? '' : 'notBuildInputs must be a list of paths'),
    // Variables that make test builds, dropped from the checks' and builds' environment
    clearEnv: v => (Array.isArray(v) && v.every(n => ENV_NAME.test(n)) ? '' : 'clearEnv must be a list of variable names'),
    // The name of the source zip Firefox's reviewers get, and what it leaves out
    sourceZip: v => (isText(v) && /^[\w.-]+\.zip$/.test(v) ? '' : 'sourceZip must be a .zip file name'),
    sourceZipExcludes: v => (isTextList(v) ? '' : 'sourceZipExcludes must be a list of paths'),
    // The /u/<n>/ of the Chrome dashboard link opened in your own browser, for a
    // publisher account that isn't its first
    chromeDashboardUser: v => (Number.isInteger(v) && v >= 0 ? '' : 'chromeDashboardUser must be a whole number'),
    // A command the publish log suggests for what each store serves now
    storeCheck: v => (isText(v) ? '' : 'storeCheck must be a command'),
}
const REQUIRED = ['stores', 'showsReleaseNotes', 'versionLine', 'githubRelease', 'notBuildInputs']

// What's wrong with a modules.publish object, as a list of sentences
export function settingsProblems(s) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return ['shared.json has no publish settings (modules.publish)']
    const problems = []
    for (const key of Object.keys(s)) {
        if (!RULES[key]) problems.push(`unknown setting "${key}"`)
        else if (RULES[key](s[key])) problems.push(RULES[key](s[key]))
    }
    for (const key of REQUIRED) if (!(key in s)) problems.push(`${key} is missing`)
    if (s.showsReleaseNotes === false && !('notesGlobal' in s)) problems.push('notesGlobal is missing (showsReleaseNotes is false)')
    for (const store of Object.keys(s.build || {})) {
        if (Array.isArray(s.stores) && !s.stores.includes(store)) problems.push(`build names ${store}, which isn't in stores`)
    }
    return problems
}

// The settings with their defaults filled in
export function withDefaults(s) {
    return {
        notesGlobal: '',
        privacyFile: '',
        listingPictures: {},
        listingVideo: null,
        firefoxSummary: '',
        checks: [{ script: 'preflight' }],
        clearEnv: [],
        sourceZip: 'source.zip',
        sourceZipExcludes: [],
        chromeDashboardUser: null,
        storeCheck: '',
        ...s,
        build: { ...DEFAULT_BUILD, ...s.build },
    }
}
