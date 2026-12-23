// Synced from the shared source (see shared.json): change it there, not here.
//
// The forms no store API can set, in Chrome's and Edge's dashboards: the listing's
// description and the privacy answers. This puts the files' text in, saves it as a
// draft, then opens every form again and compares it with the files, since a save
// can put back what another open page of the same item still holds. It never
// submits: it presses only the buttons named in DASHBOARDS, which save a draft or
// open a form. Whatever it doesn't recognize stops it, with a FormProblem that
// says what, before anything is submitted, and before anything is saved when the
// forms show it from the start.
import { VERSION_LINES } from './settings.mjs'
import { sleep } from './publishing-chrome.mjs'

// How often to look at a page, how long it has to stay the same to have settled, and
// how long to wait for a form, a save, and a sign-in page that passes you on by
// itself. The tests shorten them.
const quicker = Number(process.env.PUBLISH_FORMS_SPEEDUP) || 1
const LOOK_MS = 500 / quicker
const SETTLED_MS = 1000 / quicker
const FORM_MS = 60_000 / quicker
const SAVE_MS = 20_000 / quicker
const SIGN_IN_MS = 10_000 / quicker

const DASHBOARDS = {
    chrome: {
        name: "Chrome's dashboard",
        origin: 'https://chrome.google.com',
        home: '/webstore/devconsole',
        // A browser signed in to several Google accounts has an address for each
        tries: 4,
        // Google says at once that it wants a sign-in
        patience: SIGN_IN_MS / 5,
        url: ({ publisher, item }, page, account) => `/u/${account}/webstore/devconsole/${publisher}/${item}/edit/${page}`,
        longestDescription: 16_000,
        forms: {
            description: { page: 'listing', save: 'Save draft', saved: 'Item saved' },
            privacy: { page: 'privacy', save: 'Save draft', saved: 'Item saved' },
        },
    },
    edge: {
        name: 'Partner Center',
        origin: 'https://partner.microsoft.com',
        home: '/en-us/dashboard/microsoftedge/overview',
        listsStatus: true,
        // A sign-in page that passes you on can leave you at another page than you asked for
        tries: 2,
        patience: SIGN_IN_MS,
        url: ({ item }, page) => `/en-us/dashboard/microsoftedge/${item}/${page}`,
        longestDescription: 10_000,
        forms: {
            // The listing of each language is a step further in
            description: { page: 'listings', open: '^Edit .+ language details page$', save: 'Save draft', saved: 'Draft saved successfully' },
            privacy: { page: 'privacy', save: 'Save & Continue', saved: 'Draft saved successfully' },
        },
    },
}
export const dashboardName = store => DASHBOARDS[store].name
export const signInUrl = store => DASHBOARDS[store].origin + DASHBOARDS[store].home

const LONGEST_ANSWER = 1000
const SINGLE_PURPOSE = 'Single purpose description'
// The box that shows a form has its saved text: neither is ever empty
const FIRST_BOX = { description: 'Description', privacy: SINGLE_PURPOSE }
const FORM_NAMES = { description: 'listing', privacy: 'privacy form' }

// Something a person has to look at. The message says what, in a sentence.
export class FormProblem extends Error {}
// The dashboard needs a sign-in, or one with another account
export class SignInNeeded extends FormProblem {}
class WrongAccount extends SignInNeeded {}

const same = (a, b) => a.toLowerCase() === b.toLowerCase()
const clean = text => text.replace(/\r\n/g, '\n').trim()

// --- What the forms should hold ---

// The answers in the privacy file (STORE_PRIVACY.txt), each with the box it goes
// in: a line in capitals names the box, and the text under it is the answer.
// Permissions are named as in the manifest ("ALARMS").
export function privacyAnswers(text) {
    const lines = text.split(/\r?\n/)
    const blank = i => !lines[i]?.trim()
    const headings = lines.flatMap((line, i) => (/^[A-Z][A-Z0-9_. ]+$/.test(line.trim()) && blank(i - 1) && blank(i + 1) ? [i] : []))
    return headings.map((start, n) => {
        const heading = lines[start].trim()
        const box = { 'SINGLE PURPOSE': SINGLE_PURPOSE, 'HOST PERMISSIONS': 'Host permission justification' }[heading] || `${heading} justification`
        return { heading, box, text: clean(lines.slice(start + 1, headings[n + 1]).join('\n')) }
    })
}

// What's wrong with those answers for an extension with this manifest, as sentences
export function privacyProblems(answers, manifest, file) {
    const has = heading => answers.some(a => same(a.heading, heading))
    const sites = [manifest.host_permissions, manifest.optional_host_permissions, manifest.content_scripts].some(list => list?.length)
    const wanted = ['SINGLE PURPOSE', ...(sites ? ['HOST PERMISSIONS'] : []), ...(manifest.permissions || []), ...(manifest.optional_permissions || [])]
    return [
        ...wanted.filter(heading => !has(heading)).map(heading => `${file} has no answer under ${heading.toUpperCase()}, which the stores ask about.`),
        ...answers.filter(a => !wanted.some(heading => same(heading, a.heading))).map(a => `${file} has an answer under ${a.heading}, which the manifest gives them no reason to ask about.`),
        ...answers.filter((a, i) => answers.findIndex(b => b.heading === a.heading) !== i).map(a => `${file} has two ${a.heading} sections.`),
        ...answers.filter(a => !a.text).map(a => `${file}'s ${a.heading} section is empty.`),
        ...answers
            .filter(a => a.text.length > LONGEST_ANSWER)
            .map(a => `${file}'s ${a.heading} answer has ${a.text.length} characters, and the stores take ${LONGEST_ANSWER}.`),
    ]
}

// The description as a store that takes `longest` characters can hold it: all of
// it, or its start up to the last version entry that fits whole. '' when even its
// newest entry doesn't fit.
export function descriptionWithin(description, longest, versionLine) {
    if (description.length <= longest) return description
    const lines = description.split('\n')
    const history = lines.findIndex(l => l.startsWith('VERSION HISTORY'))
    const isEntry = line => /^\d+(\.\d+)+$/.test(VERSION_LINES[versionLine](line.trim()) || '')
    const entries = history === -1 ? [] : lines.flatMap((line, i) => (i > history && isEntry(line) ? [i] : []))
    const cuts = entries.slice(1).map(i => lines.slice(0, i).join('\n').trim())
    return cuts.findLast(cut => cut.length <= longest) || ''
}

// Each form's answers for a store: [{ box, text }]
export function formAnswers(store, { description, answers, versionLine }) {
    const longest = DASHBOARDS[store].longestDescription
    if (!clean(description)) throw new FormProblem('There is no description to put in the listing.')
    const text = descriptionWithin(clean(description), longest, versionLine)
    if (!text) throw new FormProblem(`The description is too long for ${dashboardName(store)}, which takes ${longest} characters, even with the newest version alone.`)
    return { description: [{ box: FIRST_BOX.description, text }], ...(answers.length && { privacy: answers }) }
}

// --- Inside a store's page ---

// Runs in the page, which gets only this function's text, so it uses nothing from
// outside itself. Edge keeps its boxes and buttons in shadow roots, which a plain
// querySelectorAll doesn't look into.
export function inPage(job, { name, pattern, text } = {}) {
    const inside = root => [...root.querySelectorAll('*')].flatMap(e => (e.shadowRoot ? [e, ...inside(e.shadowRoot)] : [e]))
    const all = inside(document)
    const shown = e => e.getClientRects().length > 0
    const host = e => e.getRootNode().host
    const words = s => (s || '').replace(/\s+/g, ' ').trim()
    const firstLine = e => words((e?.innerText || '').trim().split('\n')[0])
    const attribute = (e, a) => words(e.getAttribute(a) || host(e)?.getAttribute(a))
    const nameOf = box => {
        const label = attribute(box, 'aria-label') || attribute(box, 'label') || firstLine(box.closest('label')) || firstLine(box.labels?.[0])
        return label.replace(/\s*\*$/, '') // the star of a required one
    }
    const boxes = all.filter(e => e.tagName === 'TEXTAREA' && shown(e))
    const isOn = e => e.checked ?? e.getAttribute('aria-checked') === 'true'
    const buttons = all.filter(e => (e.matches('button, [role=button]') || /-button$/i.test(e.tagName)) && shown(e))
    const namesOf = button => [button.innerText, button.getAttribute('aria-label')].map(words)

    if (job === 'read') {
        return {
            origin: location.origin,
            path: location.pathname,
            status: performance.getEntriesByType('navigation')[0]?.responseStatus,
            boxes: boxes.map(box => ({ name: nameOf(box), value: box.value, open: !box.disabled && !box.readOnly })),
            ticks: all
                .filter(e => e.matches('input[type=checkbox], input[type=radio], [role=checkbox], [role=radio]'))
                .map(e => `${isOn(e) ? 'on' : 'off'}: ${words(attribute(e, 'aria-label') || (host(e) || e.closest('label') || e.labels?.[0] || e).innerText).slice(0, 80)}`),
            buttons: buttons.map(b => namesOf(b).find(Boolean) || ''),
        }
    }
    // The table row that links to `text`, cell by cell
    if (job === 'row') {
        const row = all.filter(e => e.tagName === 'A' && e.pathname.includes(text)).map(e => e.closest('tr')).find(Boolean)
        return [...(row?.cells || [])].map(cell => words(cell.innerText))
    }
    if (job === 'fill') {
        const box = boxes.find(b => nameOf(b) === name)
        if (!box) return false
        box.focus()
        // Past the page's own setter, then the events that tell the page of the change
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, text)
        for (const type of ['input', 'change']) box.dispatchEvent(new Event(type, { bubbles: true, composed: true }))
        box.blur()
        return true
    }
    if (job === 'press') {
        const called = buttons.filter(b => namesOf(b).some(text => (name ? text === name : new RegExp(pattern).test(text))))
        // Edge's buttons hold a second one inside: the outer one counts
        const within = (e, outer) => e && (e === outer || within(e.parentElement || host(e), outer))
        const found = called.filter(b => !called.some(outer => outer !== b && within(b, outer)))
        if (found.length !== 1) return found.length ? 'several' : 'none'
        const [button] = found
        if (button.disabled || button.getAttribute('aria-disabled') === 'true') return 'off'
        // The button itself, not its place on the screen: Publish sits beside Save
        button.click()
        return 'pressed'
    }
    if (job === 'says') return all.some(e => shown(e) && [...e.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.data.includes(text)))
}

// --- From the script's side ---

// A store's dashboard in the publishing Chrome's page. `ids` name the item
// ({ publisher, item }), and `origin` is for the tests.
export function openDashboard(page, store, ids, origin = DASHBOARDS[store].origin) {
    const { name, home, listsStatus, tries, patience, url, forms } = DASHBOARDS[store]
    const wrongAccount = `The account signed in to ${name} can't open this extension.`
    let account = null
    // Null while the page is between two addresses
    const look = () =>
        page.run(inPage, 'read').catch(error => {
            if (page.closed()) throw error
            return null
        })

    const press = async (button, form) => {
        const answer = await page.run(inPage, 'press', button)
        if (answer === 'several') throw new FormProblem(`${name} has more than one "${button.name || 'Edit'}" button on its ${form}, so it's not clear which to press.`)
        return answer
    }

    // Opens a form and waits for its saved text, which the page can show late: until
    // then its boxes are empty and its ticks aren't the saved ones, so nothing may be
    // saved. Answers with what the form holds.
    async function openAs(which, what) {
        const form = forms[what]
        await page.goto(origin + url(ids, form.page, which))
        const deadline = Date.now() + FORM_MS
        let away = 0
        let pressed = 0
        let last = ''
        let since = 0
        let now = null
        for (; Date.now() < deadline; await sleep(LOOK_MS)) {
            now = await look()
            if (!now) continue
            if ([403, 404].includes(now.status) && now.origin === origin) throw new WrongAccount(wrongAccount)
            // Sent elsewhere: to a sign-in page, which can pass a signed-in browser back
            // by itself, or to a page of an account that hasn't got the item
            if (now.origin !== origin || !now.path.includes(ids.item)) {
                away ||= Date.now()
                if (Date.now() - away < patience) continue
                throw now.origin === origin ? new WrongAccount(wrongAccount) : new SignInNeeded(`${name} asks you to sign in.`)
            }
            away = 0
            const state = JSON.stringify([now.boxes, now.ticks, now.buttons])
            if (state !== last) since = Date.now()
            last = state
            if (Date.now() - since < SETTLED_MS) continue
            const first = now.boxes.find(b => same(b.name, FIRST_BOX[what]))
            if (first && clean(first.value)) return now
            // Again after a while, for a press that came before the page was listening
            if (form.open && !first && Date.now() - pressed > 10 * LOOK_MS) {
                await press({ pattern: form.open }, FORM_NAMES[what])
                pressed = Date.now()
            }
        }
        if (now?.status >= 400) throw new FormProblem(`${name} answered with HTTP ${now.status} instead of its ${FORM_NAMES[what]}.`)
        if (now?.boxes.some(b => same(b.name, FIRST_BOX[what]))) {
            throw new FormProblem(`${name}'s "${FIRST_BOX[what]}" box stayed empty, so its saved text may not have loaded. If it has none yet, fill in that form there once.`)
        }
        throw new FormProblem(`${name} didn't show its ${FORM_NAMES[what]}, so its page may have changed.`)
    }

    // The same, in the first signed-in account that can open the item
    async function open(what) {
        if (account !== null) return openAs(account, what)
        const refusals = []
        for (let which = 0; which < tries; which++) {
            try {
                const form = await openAs(which, what)
                account = which
                return form
            } catch (error) {
                if (!(error instanceof SignInNeeded)) throw error
                refusals.push(error)
            }
        }
        throw refusals.find(error => error instanceof WrongAccount) || refusals[0]
    }

    // How a form differs from the files: the boxes with other text, and what doesn't
    // pair up, an answer without its box or a question without its answer. An upload can
    // put a permission's right (`passing`): it brings a new one's box, and takes away one
    // that's gone.
    function compare(what, { boxes }, answers) {
        const found = answers.map(answer => ({ ...answer, boxes: boxes.filter(b => same(b.name, answer.box)) }))
        const isPermission = box => / justification$/i.test(box)
        // A permission's question, the one about remote code (closed at Edge while the
        // form says there's none), or a new one nobody has answered on the form either
        const asks = b => isPermission(b.name) || (b.open && (same(b.name, 'Justification') || (what === 'privacy' && !clean(b.value))))
        return {
            different: found.flatMap(({ text, boxes: [box, second] }) => (box && !second && clean(box.value) !== text ? [{ ...box, text }] : [])),
            unpaired: [
                ...found.filter(f => !f.boxes.length).map(f => ({ says: `no box for "${f.box}"`, passing: isPermission(f.box) })),
                ...found.filter(f => f.boxes.length > 1).map(f => ({ says: `${f.boxes.length} boxes for "${f.box}"`, passing: false })),
                ...boxes.filter(b => asks(b) && !answers.some(a => same(a.box, b.name))).map(b => ({ says: `no answer for "${b.name}"`, passing: isPermission(b.name) })),
            ],
        }
    }
    const mismatch = (what, unpaired) => `${name}'s ${FORM_NAMES[what]} and the files don't match up: ${unpaired.map(u => u.says).join('; ')}.`
    const locked = what => `${name} is locked, as it is while a version is in review, and its ${FORM_NAMES[what]} doesn't match the files.`

    // The boxes to change, once every answer has its box and every question its answer
    function toChange(what, form, answers) {
        const { different, unpaired } = compare(what, form, answers)
        if (unpaired.length) throw new FormProblem(mismatch(what, unpaired))
        return different
    }

    async function save(what) {
        const { save: button, saved } = forms[what]
        let deadline = Date.now() + SAVE_MS
        let answer
        // The button turns on once the page has taken in the change
        while ((answer = await press({ name: button }, FORM_NAMES[what])) === 'off' && Date.now() < deadline) await sleep(LOOK_MS)
        if (answer !== 'pressed') throw new FormProblem(`${name}'s ${FORM_NAMES[what]} ${answer === 'off' ? `kept its "${button}" button off` : `has no "${button}" button`}, so nothing was saved.`)
        // Without the store's word on it, the check after the save still tells
        deadline = Date.now() + SAVE_MS
        while (!(await page.run(inPage, 'says', { text: saved }).catch(() => page.closed())) && Date.now() < deadline) await sleep(LOOK_MS)
    }

    return {
        // Resolves when the script can open the item's forms there
        signedIn: () => open('description').then(() => {}),

        // How the forms compare with the files, in words: `boxes`, what a publish would
        // put right, some of it with its upload, and `stops`, what would stop it
        async differences(answers) {
            const boxes = []
            const stops = []
            for (const what of Object.keys(answers)) {
                const { different, unpaired } = compare(what, await open(what), answers[what])
                const staying = unpaired.filter(u => !u.passing)
                boxes.push(...different.map(b => b.name), ...unpaired.filter(u => u.passing).map(u => u.says))
                if (staying.length) stops.push(mismatch(what, staying))
                if (different.some(b => !b.open)) stops.push(locked(what))
            }
            return { boxes, stops }
        },

        // Whether a version is in review, as the page that lists the extensions says.
        // Null when it doesn't. Only Edge needs it: its forms look the same meanwhile,
        // where Chrome's are locked, and its API doesn't tell.
        async inReview() {
            if (!listsStatus) return false
            await page.goto(origin + home)
            for (const deadline = Date.now() + FORM_MS; Date.now() < deadline; await sleep(LOOK_MS)) {
                const [, ...cells] = (await page.run(inPage, 'row', { text: ids.item }).catch(() => null)) || []
                if (cells.some(Boolean)) return cells.some(cell => /^in review\b/i.test(cell))
            }
            return null
        },

        // Puts the files' text in and saves it. Answers with the boxes it changed, once
        // every form holds the files' text.
        async fill(answers) {
            const check = async what => {
                const form = await open(what)
                const different = toChange(what, form, answers[what])
                if (different.some(b => !b.open)) throw new FormProblem(locked(what))
                return { different, ticks: form.ticks }
            }
            // Every form before any save, so what one of them stops leaves the draft as it was
            const before = {}
            for (const what of Object.keys(answers)) before[what] = await check(what)
            const changed = []
            for (const what of Object.keys(answers)) {
                if (!before[what].different.length) continue
                const { different } = await check(what)
                for (const { name: box, text } of different) {
                    if (!(await page.run(inPage, 'fill', { name: box, text }))) throw new FormProblem(`${name}'s ${FORM_NAMES[what]} changed while it was being filled in, so it wasn't saved.`)
                }
                await save(what)
                changed.push(...different.map(b => b.name))
            }
            if (!changed.length) return changed
            for (const what of Object.keys(answers)) {
                const form = await open(what)
                const lost = toChange(what, form, answers[what]).map(b => b.name)
                if (lost.length) throw new FormProblem(`${name} didn't keep what was saved: ${lost.join(', ')}.`)
                // One by one, since two questions can have the same choices ("Yes", "No")
                const [was, is] = [before[what].ticks, form.ticks]
                const at = Array.from({ length: Math.max(was.length, is.length) }, (_, i) => i).filter(i => was[i] !== is[i])
                if (at.length) throw new FormProblem(`Ticks on ${name}'s ${FORM_NAMES[what]} changed with the save: ${at.map(i => `"${was[i] || 'nothing'}" is now "${is[i] || 'nothing'}"`).join('; ')}.`)
            }
            return changed
        },
    }
}
