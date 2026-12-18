#!/usr/bin/env node
// Runs Firefox's linter (web-ext lint) over dist-firefox, as the preflight
// does, and prints what it finds, less the warnings in KNOWN: ones accepted
// because they can't be fixed or fixing them costs users. Each is matched by
// its code, its file and what it's about, so any other warning, even one of
// the same kind, still shows. Only errors fail the run, as with web-ext lint.
// Mozilla's own report on upload still lists the known ones: this changes only
// what our checks print (the user, 12-18: keep Firefox 109 and hide them).
//
//   node scripts/firefox-lint.mjs [source dir, default dist-firefox]

import { spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { fileURLToPath, pathToFileURL } from 'url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const descriptionOf = warning => [warning.description].flat().filter(Boolean).join(' ')

// A warning that the extension's oldest Firefox (strict_min_version in
// webpack.config.js) predates this manifest key, as the linter names it
const aboutKey = (warning, key) => descriptionOf(warning).includes(`support for "${key}".`)

// React's own handler for the dangerouslySetInnerHTML prop (react-dom, in the
// vendor bundle), which the popup, news and history pages use to show rendered
// markdown: the assignment the linter points at, with the prop's name just
// before it. The column may count from 1, as the linter's do, or from 0.
export const isReactInnerHTML = (line, column) =>
    [column - 1, column].some(start => start >= 0 && /^[\w$.]*\.innerHTML\s*=/.test(line.slice(start, start + 60))) &&
    line.slice(Math.max(0, column - 400), column).includes('"dangerouslySetInnerHTML"')

export const KNOWN = [
    {
        // Mozilla requires it; older Firefox ignores it
        label: 'data_collection_permissions is newer than Firefox 109',
        matches: w =>
            w.code === 'KEY_FIREFOX_UNSUPPORTED_BY_MIN_VERSION' &&
            w.file === 'manifest.json' &&
            aboutKey(w, 'browser_specific_settings.gecko.data_collection_permissions'),
    },
    {
        label: 'data_collection_permissions is newer than Firefox for Android 109',
        matches: w =>
            w.code === 'KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION' &&
            w.file === 'manifest.json' &&
            aboutKey(w, 'browser_specific_settings.gecko.data_collection_permissions'),
    },
    {
        // The manifest's Firefox for Android settings, from Firefox for Android 113
        label: 'gecko_android is newer than Firefox for Android 109',
        matches: w =>
            w.code === 'KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION' &&
            w.file === 'manifest.json' &&
            aboutKey(w, 'browser_specific_settings.gecko_android'),
    },
    {
        // Two of them in react-dom, which can't go without React
        label: "React's own innerHTML",
        matches: (w, lineOf) =>
            w.code === 'UNSAFE_VAR_ASSIGNMENT' && w.file === 'src/vendor.js' && isReactInnerHTML(lineOf(w), w.column),
    },
]

// The linter's findings, split into what to show and what KNOWN accounts for.
// Errors and notices always show. unused: known entries it found nothing for,
// which may be past their time.
export const splitKnown = (result, lineOf, known = KNOWN) => {
    const counts = new Map(known.map(entry => [entry, 0]))
    const warnings = (result.warnings || []).filter(w => {
        const entry = known.find(k => k.matches(w, lineOf))
        if (entry) counts.set(entry, counts.get(entry) + 1)
        return !entry
    })
    const hidden = [...counts].filter(([, n]) => n).map(([entry, n]) => ({ label: entry.label, count: n }))
    const unused = [...counts].filter(([, n]) => !n).map(([entry]) => entry.label)
    return { errors: result.errors || [], warnings, notices: result.notices || [], hidden, unused }
}

const main = () => {
    const sourceDir = path.resolve(process.argv[2] || path.join(ROOT, 'dist-firefox'))
    const run = spawnSync(
        path.join(ROOT, 'node_modules', '.bin', 'web-ext'),
        ['lint', '--source-dir', sourceDir, '--output', 'json'],
        { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    )
    let result = null
    try {
        result = JSON.parse(run.stdout || '')
    } catch {
        // Handled below
    }
    if (!result || typeof result !== 'object' || !Array.isArray(result.warnings)) {
        // Not the linter's answer: show what came instead, and fail
        process.stdout.write(run.stdout || '')
        process.stderr.write(run.stderr || '')
        console.error(`web-ext lint gave no findings (exit ${run.status}${run.error ? `, ${run.error.message}` : ''})`)
        process.exit(1)
    }
    const files = new Map()
    const lineOf = w => {
        if (!files.has(w.file)) {
            let lines = []
            try {
                lines = fs.readFileSync(path.join(sourceDir, w.file), 'utf8').split('\n')
            } catch {
                // A file the linter named but that can't be read matches nothing
            }
            files.set(w.file, lines)
        }
        return files.get(w.file)[(w.line || 0) - 1] || ''
    }
    const { errors, warnings, notices, hidden, unused } = splitKnown(result, lineOf)
    for (const [kind, list] of [
        ['ERROR', errors],
        ['WARNING', warnings],
        ['NOTICE', notices],
    ]) {
        for (const w of list) {
            const where = [w.file, w.line, w.column].filter(v => v !== undefined && v !== null).join(':')
            console.log(`${kind} ${w.code}: ${w.message}${where ? ` (${where})` : ''}`)
            if (descriptionOf(w)) console.log(`    ${descriptionOf(w)}`)
        }
    }
    const left = hidden.map(h => (h.count > 1 ? `${h.label} (${h.count})` : h.label)).join('; ')
    console.log(
        `Firefox lint: ${errors.length} errors, ${warnings.length} warnings, ${notices.length} notices` +
            (left ? `. Left out as known: ${left}` : ''),
    )
    for (const label of unused) {
        console.log(`Not found, so its entry in scripts/firefox-lint.mjs may be past its time: ${label}`)
    }
    process.exit(errors.length ? 1 : 0)
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main()
