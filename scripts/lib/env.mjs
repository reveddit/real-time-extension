// Synced from the shared source (see shared.json): change it there, not here.
//
// Tiny .env support, with no dotenv dependency.
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const ENV_PATH = path.join(ROOT, '.env')

// .env's settings, as [name, value]. None when there's no .env.
export function readDotEnv() {
    let text
    try {
        text = fs.readFileSync(ENV_PATH, 'utf8')
    } catch {
        return []
    }
    return text.split('\n').flatMap(line => {
        const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/)
        return m && !line.trim().startsWith('#') ? [[m[1], m[2].replace(/^['"]|['"]$/g, '')]] : []
    })
}

// Populate process.env from .env (existing env vars win). Safe if .env is absent.
export function loadDotEnv() {
    for (const [name, value] of readDotEnv()) if (!(name in process.env)) process.env[name] = value
}

// This script's environment for a browser it starts: without what .env holds (the
// stores' keys, a test account's password) and the stores' keys set some other way
export function envForBrowser() {
    const ours = new Set(readDotEnv().map(([name]) => name))
    return Object.fromEntries(Object.entries(process.env).filter(([name]) => !ours.has(name) && !/^(CHROME|EDGE|FIREFOX)_/.test(name)))
}

// Set or replace one KEY=value line in .env (the Chrome token refresh uses it).
export function saveEnvVar(key, value) {
    let text = ''
    try {
        text = fs.readFileSync(ENV_PATH, 'utf8')
    } catch {
        /* create it */
    }
    const line = `${key}=${value}`
    const re = new RegExp(`^${key}=.*$`, 'm')
    text = re.test(text) ? text.replace(re, line) : text + (text.endsWith('\n') || !text ? '' : '\n') + line + '\n'
    fs.writeFileSync(ENV_PATH, text)
    process.env[key] = value
}
