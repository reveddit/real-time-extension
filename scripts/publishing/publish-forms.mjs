// Synced from the shared source (see shared.json): change it there, not here.
//
// The stores' forms on their own, outside a publish. It never submits anything.
//   yarn publish:login           sign in to the stores' dashboards, then compare
//   yarn publish:forms           compare the forms with the files, changing nothing
//   yarn publish:forms --save    put the files' text and pictures in, as a draft
// Each takes store names too (yarn publish:forms edge), and does them all without.
import { SETTINGS, assertPictures, c, setupAbortHandler, stop } from './common.mjs'
import { hasProfile } from './publishing-chrome.mjs'
import { dashboardName } from './store-forms.mjs'
import { assertAnswers, hasForms, reportForms, signIn } from './listing.mjs'

const args = process.argv.slice(2)
const known = SETTINGS.stores.filter(hasForms)
const login = args.includes('--login')
const save = args.includes('--save')
const named = args.filter(a => !['--login', '--save'].includes(a))
const stores = named.length ? named : known

async function main() {
    setupAbortHandler()
    const unknown = named.filter(a => !known.includes(a))
    if (unknown.length) stop(`Not one of this extension's stores with forms to fill in (${known.join(', ')}): ${unknown.join(', ')}`)
    if (!stores.length) stop("None of this extension's stores has forms to fill in.")
    assertAnswers(stores)
    assertPictures()
    if (login) await signIn(stores)
    else if (!hasProfile()) stop('There is no publishing Chrome on this computer yet.', `Run ${c.bold('yarn publish:login')} first.`)

    console.log(c.yellow(`\n${save ? 'Filling in' : 'Comparing'} the forms in ${stores.map(dashboardName).join(' and ')}...`))
    if ((await reportForms(stores, save)).some(({ error }) => error)) process.exitCode = 1
}

main().catch(e => stop(e.message || String(e)))
