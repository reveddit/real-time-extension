// Synced from the shared source (see shared.json): change it there, not here.
//
// The forms no store API can set, in Chrome's and Edge's dashboards: the listing's
// description, video and pictures, and the privacy answers. This puts the files' text and
// pictures in, saves them as a draft, then opens every form again and compares it with
// the files, since a save can put back what another open page of the same item still
// holds. Edge's dashboard is also the only place that tells of a review there, and
// that ends one. It never submits: it presses only the buttons named in DASHBOARDS,
// which save a draft, open a form, change a picture, or cancel a review. Whatever it
// doesn't recognize stops it, with a FormProblem that says what, before anything is
// submitted, and before anything is saved when the forms show it from the start.
import { VERSION_LINES } from './settings.mjs'
import { countRight, pixelsAt, uploadCopy, uploadName } from './pictures.mjs'
import { sleep } from './publishing-chrome.mjs'

// How often to look at a page, how long it has to stay the same to have settled, and
// how long to wait for a form, a save, and a sign-in page that passes you on by
// itself. Microsoft says a cancel takes 5 to 10 minutes. The tests shorten them.
const quicker = Number(process.env.PUBLISH_FORMS_SPEEDUP) || 1
const LOOK_MS = 500 / quicker
const SETTLED_MS = 1000 / quicker
const FORM_MS = 60_000 / quicker
const SAVE_MS = 20_000 / quicker
const SIGN_IN_MS = 10_000 / quicker
const CANCEL_LOOK_MS = 30_000 / quicker
const CANCEL_MS = 20 * 60_000 / quicker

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
        // The box in the listing for a video's address
        video: 'Global promo video',
        // For each of the listing's pictures (settings.mjs), the button that removes it and
        // the one that asks for a file. Only its place tells the boxes for the last three
        // apart. A removal is asked about first, and each change is in the draft at once,
        // though the save may still turn on.
        pictures: {
            icon: { remove: { pattern: '^Remove image Store icon$' }, add: { name: 'Drop icon here' } },
            screenshots: { remove: { pattern: '^Remove image Screenshot \\d+$' }, add: { name: 'Drop image here', nth: 0 } },
            smallTile: { remove: { pattern: '^Remove image Small promo tile$' }, add: { name: 'Drop image here', nth: 1 } },
            largeTile: { remove: { pattern: '^Remove image Marquee promo tile$' }, add: { name: 'Drop image here', nth: 2 } },
        },
        confirm: { name: 'Remove', asked: true },
        savesPictures: true,
        shows: async ({ src }, { pixels }) => (await pixelsAt(src)) === pixels,
    },
    edge: {
        name: 'Partner Center',
        origin: 'https://partner.microsoft.com',
        home: '/en-us/dashboard/microsoftedge/overview',
        // Has a card for each of the item's submissions: the live one, one in review, a draft
        overview: ({ item }) => `/en-us/dashboard/microsoftedge/${item}/packages/dashboard`,
        cancel: 'Cancel submission',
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
        video: 'YouTube video URL',
        // A removal is asked about first, and each change is in the draft at once
        pictures: Object.fromEntries(
            Object.entries({ logo: 'app-logos', smallTile: 'promo-tiles[size=Small]', largeTile: 'promo-tiles[size=Large]', screenshots: 'screenshots' }).map(
                ([kind, within]) => [kind, { remove: { within, pattern: '^Delete( screenshot .+)?$' }, add: { within, name: 'Add Image' } }],
            ),
        ),
        confirm: { name: 'Confirm', asked: true },
        // It shows a small copy of the picture, and the name of its file
        shows: ({ name }, picture) => name.endsWith(` ${uploadName(picture)}`),
    },
}
export const dashboardName = store => DASHBOARDS[store].name
export const signInUrl = store => DASHBOARDS[store].origin + DASHBOARDS[store].home

const LONGEST_ANSWER = 1000
const SINGLE_PURPOSE = 'Single purpose description'
// The box that shows a form has its saved text: neither is ever empty
const FIRST_BOX = { description: 'Description', privacy: SINGLE_PURPOSE }
const FORM_NAMES = { description: 'listing', privacy: 'privacy form' }
// A submission's status while its review goes on, and once it's being canceled
const IN_REVIEW = /^in review\b/i
const CANCELING = /cancell?ing/i

// Something a person has to look at. The message says what, in a sentence.
export class FormProblem extends Error {}
// The dashboard needs a sign-in, or one with another account
export class SignInNeeded extends FormProblem {}
class WrongAccount extends SignInNeeded {}

const same = (a, b) => a.toLowerCase() === b.toLowerCase()
const clean = text => text.replace(/\r\n/g, '\n').trim()

// Asks `test` until it answers with something, for at most `ms`. Answers with that.
async function until(test, ms) {
    for (const deadline = Date.now() + ms; ; await sleep(LOOK_MS)) {
        const answer = await test()
        if (answer || Date.now() >= deadline) return answer
    }
}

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

// Each form's answers for a store: [{ box, text }]. Without a `video` to put in, the
// listing's own is left alone.
export function formAnswers(store, { description, video, answers, versionLine }) {
    const { longestDescription: longest, video: videoBox } = DASHBOARDS[store]
    if (!clean(description)) throw new FormProblem('There is no description to put in the listing.')
    const text = descriptionWithin(clean(description), longest, versionLine)
    if (!text) throw new FormProblem(`The description is too long for ${dashboardName(store)}, which takes ${longest} characters, even with the newest version alone.`)
    return {
        description: [{ box: FIRST_BOX.description, text }, ...(video ? [{ box: videoBox, text: video }] : [])],
        ...(answers.length && { privacy: answers }),
    }
}

// --- Inside a store's page ---

// Runs in the page, which gets only this function's text, so it uses nothing from
// outside itself. Edge keeps its boxes and buttons in shadow roots, which a plain
// querySelectorAll doesn't look into.
export function inPage(job, { name, pattern, within, nth, last, asked, text, kinds, line } = {}) {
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
    // Of the boxes for a single line, only the one of that name: the others aren't filled in
    const isLine = e => e.matches('input[type=text], input[type=url]') && nameOf(e) === line
    const boxes = all.filter(e => (e.tagName === 'TEXTAREA' || isLine(e)) && shown(e))
    const isOn = e => e.checked ?? e.getAttribute('aria-checked') === 'true'
    const isButton = e => e.matches('button, [role=button]') || /-button$/i.test(e.tagName)
    const buttons = all.filter(e => isButton(e) && shown(e))
    const namesOf = button => [button.innerText, button.getAttribute('aria-label')].map(words)
    // Whether it's in a question the page asks, which Edge puts in a shadow root's slot
    const isAsked = e => !!e && (e.matches('[role=dialog], dialog') || isAsked(e.assignedSlot || e.parentElement || host(e)))
    // Edge's buttons hold a second one inside: the outer one counts
    const isIn = (e, outer) => e && (e === outer || isIn(e.parentElement || host(e), outer))
    // The buttons with that name, or one like the pattern: only those in the part of the
    // page that `within` selects, or in a question it asks (`asked`), or the `nth` of
    // them, counting the ones that aren't shown
    function find({ name, pattern, within, nth, asked }) {
        const found = (nth === undefined ? buttons : all.filter(isButton)).filter(
            b => namesOf(b).some(text => (name ? text === name : new RegExp(pattern).test(text))) && (!within || b.closest(within)) && (!asked || isAsked(b)),
        )
        const outer = found.filter(b => !found.some(other => other !== b && isIn(b, other)))
        return nth === undefined ? outer : outer.slice(nth, nth + 1).filter(shown)
    }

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
            submissions: all
                .filter(e => e.localName === 'app-extension-overview-card')
                .map(card => ['.extension-name', '#extension-status'].map(part => words(card.querySelector(part)?.innerText)))
                .map(([title, status]) => ({ version: title.match(/\d+(\.\d+)+$/)?.[0] || '', status })),
        }
    }
    if (job === 'fill') {
        const box = boxes.find(b => nameOf(b) === name)
        if (!box) return false
        box.focus()
        // Past the page's own setter, then the events that tell the page of the change
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value').set.call(box, text)
        for (const type of ['input', 'change']) box.dispatchEvent(new Event(type, { bubbles: true, composed: true }))
        box.blur()
        // Partner Center takes in a single line as you leave its box, which a page in a
        // window behind others isn't told of
        if (isLine(box)) for (const type of ['blur', 'focusout']) box.dispatchEvent(new FocusEvent(type, { bubbles: type === 'focusout', composed: true }))
        return true
    }
    if (job === 'pictures') {
        // Each kind's, by the buttons that remove them: a picture is the one image beside its own
        const removers = Object.fromEntries(Object.entries(kinds).map(([kind, { remove }]) => [kind, find(remove)]))
        const imageIn = e => [...(e?.querySelectorAll('img') || [])].find(img => !img.closest('button, [role=button]'))
        const imageBy = button => {
            let around = button.parentElement
            while (around && !imageIn(around)) around = around.parentElement
            const isShared = Object.values(removers).flat().some(b => b !== button && around?.contains(b))
            const image = isShared ? null : imageIn(around)
            return { name: image?.alt || '', src: image?.src || '' }
        }
        // None yet while a kind has neither a picture nor a place for one
        if (Object.entries(kinds).some(([kind, { add }]) => !removers[kind].length && !find(add).length)) return null
        return Object.fromEntries(Object.entries(removers).map(([kind, found]) => [kind, found.map(imageBy)]))
    }
    if (job === 'press') {
        const found = find({ name, pattern, within, nth, asked }).slice(last ? -1 : 0)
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
    const { name, overview, cancel, tries, patience, url, forms, video, pictures, savesPictures, confirm, shows } = DASHBOARDS[store]
    const wrongAccount = `The account signed in to ${name} can't open this extension.`
    let account = null
    // What the page answers, null while it's between two addresses
    const ask = (...job) =>
        page.run(inPage, ...job).catch(error => {
            if (page.closed()) throw error
            return null
        })
    const look = () => ask('read', { line: video })

    const press = async (button, form) => {
        const answer = await page.run(inPage, 'press', button)
        if (answer === 'several') throw new FormProblem(`${name} has more than one "${button.name || 'Edit'}" button on its ${form}, so it's not clear which to press.`)
        return answer
    }
    // The same once the button is there and on, which it may only be in a while
    async function pressWhenOn(button, form) {
        let answer
        await until(async () => (answer = await press(button, form)) === 'pressed', SAVE_MS)
        return answer
    }

    // Opens a page of the item, and looks at it until it has settled and `isReady` says
    // it shows what's wanted. Answers with what it showed last, and whether it was ready.
    async function visit(path, isReady, title) {
        await page.goto(origin + path)
        let away = 0
        let last = ''
        let since = 0
        let now = null
        for (const deadline = Date.now() + FORM_MS; Date.now() < deadline; await sleep(LOOK_MS)) {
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
            const state = JSON.stringify([now.boxes, now.ticks, now.buttons, now.submissions])
            if (state !== last) since = Date.now()
            last = state
            if (Date.now() - since >= SETTLED_MS && (await isReady(now))) return { now, isReady: true }
        }
        if (now?.status >= 400) throw new FormProblem(`${name} answered with HTTP ${now.status} instead of its ${title}.`)
        return { now, isReady: false }
    }
    const notShown = title => new FormProblem(`${name} didn't show its ${title}, so its page may have changed.`)

    // Opens a form and waits for its saved text, which the page can show late: until
    // then its boxes are empty and its ticks aren't the saved ones, so nothing may be
    // saved. Answers with what the form holds.
    async function openAs(which, what) {
        const form = forms[what]
        const title = FORM_NAMES[what]
        const firstBox = now => now?.boxes.find(b => same(b.name, FIRST_BOX[what]))
        let pressed = 0
        const { now, isReady } = await visit(
            url(ids, form.page, which),
            async now => {
                if (firstBox(now)) return clean(firstBox(now).value)
                // Again after a while, for a press that came before the page was listening
                if (form.open && Date.now() - pressed > 10 * LOOK_MS) {
                    await press({ pattern: form.open }, title)
                    pressed = Date.now()
                }
            },
            title,
        )
        if (isReady) return now
        if (!firstBox(now)) throw notShown(title)
        throw new FormProblem(`${name}'s "${FIRST_BOX[what]}" box stayed empty, so its saved text may not have loaded. If it has none yet, fill in that form there once.`)
    }

    // Does `visiting(which)` as the first signed-in account that can open the item
    async function asAccount(visiting) {
        if (account !== null) return visiting(account)
        const refusals = []
        for (let which = 0; which < tries; which++) {
            try {
                const answer = await visiting(which)
                account = which
                return answer
            } catch (error) {
                if (!(error instanceof SignInNeeded)) throw error
                refusals.push(error)
            }
        }
        throw refusals.find(error => error instanceof WrongAccount) || refusals[0]
    }
    const open = what => asAccount(which => openAs(which, what))

    // The submission that's in review, or that was and is being canceled. The page has
    // the cards before it knows what goes in them, and takes them away while it asks.
    const underReview = page => page.submissions.find(s => IN_REVIEW.test(s.status) || CANCELING.test(s.status))
    const isWhole = page => !!page?.submissions.length && page.submissions.every(s => s.status) && underReview(page)?.version !== ''
    async function findReview() {
        const { now, isReady } = await asAccount(() => visit(overview(ids), isWhole, 'overview'))
        if (!isReady) throw notShown('overview')
        return underReview(now)
    }

    // The listing's pictures of the kinds in `wanted` (pictures.mjs), as its page shows them
    async function findPictures(wanted) {
        await open('description')
        const kinds = Object.fromEntries(wanted.map(({ kind }) => [kind, pictures[kind]]))
        let last
        const found = await until(async () => {
            const now = await ask('pictures', { kinds })
            const hasSettled = now && JSON.stringify(now) === JSON.stringify(last)
            last = now
            return hasSettled && now
        }, FORM_MS)
        if (!found) throw notShown("listing's pictures")
        return found
    }
    const countOf = async kind => (await ask('pictures', { kinds: { [kind]: pictures[kind] } }))?.[kind].length

    // The kinds that aren't as in the files, each with how many of its pictures the page
    // shows, and how many of those are right, from the first on
    async function wrongPictures(wanted) {
        const found = wanted.length ? await findPictures(wanted) : {}
        const wrong = []
        for (const { kind, name: what, files } of wanted) {
            const shown = found[kind]
            const right = await countRight(shown, files, shows).catch(error => {
                throw new FormProblem(`${name} shows the listing's ${what} in a way this can't read (${error.message}), so its page may have changed.`)
            })
            if (right < Math.max(shown.length, files.length)) wrong.push({ kind, what, files, right, shown: shown.length })
        }
        return wrong
    }

    // Does that with one of them, and waits until the page shows as many as it should then
    async function changePicture({ kind, what }, button, count, then) {
        const answer = await pressWhenOn(button, 'listing')
        if (answer !== 'pressed') throw new FormProblem(`${name}'s button to change the listing's ${what} ${answer === 'off' ? 'is off' : "isn't there"}.`)
        await then?.()
        if (!(await until(async () => (await countOf(kind)) === count, FORM_MS))) throw new FormProblem(`${name} didn't take the change to the listing's ${what}.`)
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

    // With `mayBeKept`, the page may have kept the change by itself, and its button stays off
    async function save(what, { mayBeKept = false } = {}) {
        const { save: button, saved } = forms[what]
        // The button turns on once the page has taken in the change
        const answer = await pressWhenOn({ name: button }, FORM_NAMES[what])
        if (answer === 'off' && mayBeKept) return
        if (answer !== 'pressed') throw new FormProblem(`${name}'s ${FORM_NAMES[what]} ${answer === 'off' ? `kept its "${button}" button off` : `has no "${button}" button`}, so nothing was saved.`)
        // Without the store's word on it, the check after the save still tells
        await until(() => ask('says', { text: saved }), SAVE_MS)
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

        // The pictures that aren't as in the files, in words
        pictureDifferences: async wanted => (await wrongPictures(wanted)).map(({ what }) => what),

        // Puts the files' pictures in place of those, and saves them. Answers with what it
        // changed, once the listing shows every picture as in the files.
        async setPictures(wanted) {
            const wrong = await wrongPictures(wanted)
            for (const kind of wrong) {
                const { remove, add } = pictures[kind.kind]
                // The last ones first, as the ones after a removed one move up
                for (let count = kind.shown - 1; count >= kind.right; count--) {
                    await changePicture(kind, { ...remove, last: true }, count, confirm && (() => pressWhenOn(confirm, 'listing')))
                }
                for (let count = kind.right + 1; count <= kind.files.length; count++) {
                    await changePicture(kind, add, count, async () => {
                        if (!(await page.choose(uploadCopy(kind.files[count - 1])))) throw new FormProblem(`${name} didn't ask for a file for the listing's ${kind.what}.`)
                    })
                }
            }
            if (!wrong.length) return []
            if (savesPictures) await save('description', { mayBeKept: true })
            const lost = (await wrongPictures(wanted)).map(({ what }) => what)
            if (lost.length) throw new FormProblem(`${name} didn't keep the pictures: ${lost.join(', ')}.`)
            return wrong.map(({ what }) => what)
        },

        // The version that's in review, '' for none. Only Edge's dashboard is asked: its
        // API doesn't tell, and its forms look the same meanwhile. Chrome's API does.
        versionInReview: async () => (overview && (await findReview())?.version) || '',

        // Ends that review, and returns once it's over
        async cancelReview() {
            const review = await findReview()
            if (!review) return
            const since = Date.now()
            if (!CANCELING.test(review.status)) {
                // The page asks whether you mean it, with a button of the same name
                for (const button of [{ name: cancel }, { name: cancel, asked: true }]) {
                    const answer = await pressWhenOn(button, 'overview')
                    if (answer !== 'pressed') throw new FormProblem(`${name}'s "${cancel}" button ${answer === 'off' ? 'is off' : "isn't there"}.`)
                }
                // Leaving the page before it has an answer to this could call it off
                const isAnswered = page => isWhole(page) && !page.submissions.some(s => IN_REVIEW.test(s.status))
                await until(async () => isAnswered(await look()), FORM_MS)
            }
            // The page says when it's over only once it's opened again. If it doesn't open
            // one time, the next will do.
            const lookAgain = () =>
                findReview().catch(error => {
                    if (error instanceof SignInNeeded || page.closed()) throw error
                    return review
                })
            for (let isTaken = false; ; await sleep(CANCEL_LOOK_MS)) {
                const now = await lookAgain()
                if (!now) return
                isTaken ||= CANCELING.test(now.status)
                const waited = Date.now() - since
                if (!isTaken && waited > 2 * FORM_MS) throw new FormProblem(`${name} still has the version in review, as if it hadn't been asked.`)
                if (waited > CANCEL_MS) throw new FormProblem(`${name} was still canceling the review after ${Math.round(CANCEL_MS / 60_000)} minutes.`)
            }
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
                    if (!(await page.run(inPage, 'fill', { name: box, text, line: video }))) throw new FormProblem(`${name}'s ${FORM_NAMES[what]} changed while it was being filled in, so it wasn't saved.`)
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
