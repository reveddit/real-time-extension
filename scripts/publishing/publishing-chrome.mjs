// Synced from the shared source (see shared.json): change it there, not here.
//
// The publishing Chrome: the Chrome on this computer, with a profile of its own
// that you sign in to the stores' dashboards once (yarn publish:login), so the
// publish scripts can fill in the forms no store API can set. One profile serves
// every extension published from this computer, and it's kept outside the repos.
//
// You sign in with an ordinary Chrome that no script is attached to. A script
// starts it with a pipe only that script holds, so no other program can steer it,
// and its window opens behind yours: Partner Center refuses a hidden one.
//
// Nothing beyond node: the script speaks Chrome's own protocol over the pipe.
import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawn } from 'child_process'
import { envForBrowser } from '../lib/env.mjs'

const HOME = os.homedir()
const DATA = process.platform === 'darwin' ? path.join(HOME, 'Library', 'Application Support') : process.env.XDG_DATA_HOME || path.join(HOME, '.local', 'share')
export const PROFILE = process.env.PUBLISH_CHROME_PROFILE || path.join(DATA, 'Extension publishing', 'Chrome')
const MAC_CHROME = 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PROGRAMS = [`/${MAC_CHROME}`, path.join(HOME, MAC_CHROME), '/opt/google/chrome/chrome', '/usr/bin/google-chrome']
const QUIET = ['--no-first-run', '--no-default-browser-check']
// Chrome drops a login meant for one session when it starts afresh, not when it
// picks up where it left off
const KEEP_LOGINS = '--restore-last-session'
// A page in a window behind others keeps its normal speed
const AWAKE = ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling']
// The longest Chrome gets to answer one command, and a page to open its file chooser
const ANSWER_MS = 60_000
const CHOOSER_MS = 5_000

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// Google Chrome's program: PUBLISH_CHROME, or where it installs itself. '' when it isn't there.
export const chromeProgram = () => process.env.PUBLISH_CHROME || PROGRAMS.find(p => fs.existsSync(p)) || ''

// Whether yarn publish:login has opened it before: Chrome writes this file when it first starts
export const hasProfile = () => fs.existsSync(path.join(PROFILE, 'Local State'))

// It didn't start: Chrome isn't installed, or a window of it is open already
export class ChromeNotStarted extends Error {}

function start(args, stdio) {
    const program = chromeProgram()
    if (!program) throw new ChromeNotStarted("Google Chrome isn't installed here. If it's in an unusual place, set PUBLISH_CHROME to its program.")
    fs.mkdirSync(PROFILE, { recursive: true, mode: 0o700 })
    fs.chmodSync(PROFILE, 0o700) // a folder that was there keeps its own mode
    const child = spawn(program, [`--user-data-dir=${PROFILE}`, ...QUIET, KEEP_LOGINS, ...args], { stdio, env: envForBrowser() })
    const quit = () => child.kill()
    process.on('exit', quit)
    const gone = new Promise(resolve => {
        child.on('error', error => resolve(error.message))
        child.on('exit', () => resolve(''))
    }).finally(() => process.off('exit', quit))
    return { child, gone }
}

// Quits it as Cmd+Q would, so it keeps the logins, and waits until it's gone
async function quit({ child, gone }, ask) {
    ask()
    const slow = setTimeout(() => child.kill('SIGKILL'), 15_000)
    await gone
    clearTimeout(slow)
}

// For you to sign in: an ordinary window at `urls`, with nothing attached to it.
// `gone` resolves once you quit it, and `quit()` quits it for you.
export function openForSignIn(urls) {
    const chrome = start(['--new-window', ...urls], 'ignore')
    return { gone: chrome.gone, quit: () => quit(chrome, () => chrome.child.kill('SIGTERM')) }
}

// Chrome's protocol over the pipe: JSON messages, each ended by a zero byte
function speak({ child, gone }) {
    const [, , , toChrome, fromChrome] = child.stdio
    const waiting = new Map()
    const listeners = []
    let last = 0
    let answered = false
    let ended = null
    const settle = (id, act) => {
        const asked = waiting.get(id)
        if (!asked) return
        waiting.delete(id)
        clearTimeout(asked.timer)
        act(asked)
    }
    gone.then(error => {
        // A second Chrome on a profile hands over to the one that has it open, and quits
        ended = answered
            ? new Error('The publishing Chrome quit.')
            : new ChromeNotStarted(error || 'The publishing Chrome quit as it started. If a window of it is open, quit that one first (Cmd+Q there).')
        for (const id of [...waiting.keys()]) settle(id, ({ reject }) => reject(ended))
    })
    toChrome.on('error', () => {}) // it quit: `gone` says so
    let held = Buffer.alloc(0)
    fromChrome.on('data', chunk => {
        held = Buffer.concat([held, chunk])
        for (let end = held.indexOf(0); end !== -1; end = held.indexOf(0)) {
            const message = JSON.parse(held.subarray(0, end).toString())
            held = held.subarray(end + 1)
            answered = true
            if (!message.id) for (const listen of listeners) listen(message)
            else settle(message.id, ({ resolve, reject }) => (message.error ? reject(new Error(message.error.message)) : resolve(message.result)))
        }
    })
    const send = (method, params = {}, sessionId = undefined) =>
        new Promise((resolve, reject) => {
            if (ended) return reject(ended)
            const id = ++last
            const timer = setTimeout(() => settle(id, () => reject(new Error(`Chrome didn't answer ${method}.`))), ANSWER_MS)
            waiting.set(id, { resolve, reject, timer })
            toChrome.write(JSON.stringify({ id, method, params, sessionId }) + '\0')
        })
    return { send, listen: fn => listeners.push(fn), closed: () => ended !== null }
}

// Starts it for a script, with one page. `page.goto(url)` opens an address in it,
// and `page.run(fn, ...args)` runs `fn` inside that page and returns its answer:
// the page gets fn's text, so fn can use nothing from outside itself. When that made
// the page ask for a file, `page.choose(file)` hands it one.
export async function openPublishingChrome({ flags = [] } = {}) {
    const chrome = start(['--remote-debugging-pipe', '--no-startup-window', ...AWAKE, ...flags], ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'])
    const { send, listen, closed } = speak(chrome)
    const close = () => quit(chrome, () => send('Browser.close').catch(() => chrome.child.kill()))
    try {
        const { targetId } = await send('Target.createTarget', { url: 'about:blank', newWindow: true, background: true })
        const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
        const tell = (method, params) => send(method, params, sessionId)
        // "Leave site?" is fine to leave. Anything else a page asks gets a no.
        listen(({ method, params, sessionId: from }) => {
            if (method !== 'Page.javascriptDialogOpening' || from !== sessionId) return
            tell('Page.handleJavaScriptDialog', { accept: params.type === 'beforeunload' }).catch(() => {})
        })
        // The box a file chooser would fill, which this does in its place
        let fileBox = null
        listen(({ method, params, sessionId: from }) => {
            if (method === 'Page.fileChooserOpened' && from === sessionId) fileBox = params.backendNodeId
        })
        await tell('Page.enable')
        await tell('Page.setInterceptFileChooserDialog', { enabled: true })
        const run = async (fn, ...args) => {
            const { result, exceptionDetails } = await tell('Runtime.evaluate', {
                expression: `(${fn})(...${JSON.stringify(args)})`,
                awaitPromise: true,
                returnByValue: true,
                userGesture: true, // a page opens a file chooser only for a person
            })
            if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text)
            return result.value
        }
        const goto = async url => {
            // Marks the page being left, which can go on answering for a moment
            await run(() => void (window.beingLeft = true)).catch(() => {})
            fileBox = null
            const { errorText } = await tell('Page.navigate', { url })
            // Aborted: the page sent the browser on to another address itself
            if (errorText && errorText !== 'net::ERR_ABORTED') throw new Error(`${new URL(url).host} didn't open: ${errorText}`)
            const deadline = Date.now() + ANSWER_MS
            while (!(await run(() => !window.beingLeft && document.readyState !== 'loading').catch(() => false))) {
                if (closed()) throw new Error('The publishing Chrome quit.')
                if (Date.now() > deadline) throw new Error(`${new URL(url).host} didn't finish loading.`)
                await sleep(50)
            }
        }
        // False when the page asked for none
        const choose = async file => {
            for (const deadline = Date.now() + CHOOSER_MS; !fileBox; await sleep(50)) if (Date.now() > deadline) return false
            const box = fileBox
            fileBox = null
            await tell('DOM.setFileInputFiles', { files: [file], backendNodeId: box })
            return true
        }
        return { page: { goto, run, choose, closed }, close }
    } catch (error) {
        chrome.child.kill()
        throw error
    }
}
