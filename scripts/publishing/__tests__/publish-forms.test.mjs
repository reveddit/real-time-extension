// Synced from the shared source (see shared.json): change it there, not here.
//
// The stores' forms, which no store API can set: what they should hold, the step
// that fills them in between a store's upload and its submit, and the commands that
// work on them outside a publish. The publishing Chrome here is a stand-in
// (publish-harness.mjs). The shared source also runs store-forms.mjs in a real one.
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { settingsProblems } from '../settings.mjs'
import { descriptionWithin, formAnswers, privacyAnswers, privacyProblems } from '../store-forms.mjs'
import { CASES, ROOT, SLOW, VERSION, VIDEO_BOX, publishCase, repo, tmp } from './publish-harness.mjs'

describe("what the stores' forms should hold", () => {
    const FILE = 'About this file.\n\nNOT A HEADING, as it goes on\n\nSINGLE PURPOSE\n\nOne thing.\n\n\nHOST PERMISSIONS\n\nWhy.\n\nMORE WHY\nin the same answer.\n\n\nDECLARATIVENETREQUEST\n\nRules.\n'
    it('takes each answer in the privacy file, with the box it goes in', () => {
        expect(privacyAnswers(FILE)).toEqual([
            { heading: 'SINGLE PURPOSE', box: 'Single purpose description', text: 'One thing.' },
            { heading: 'HOST PERMISSIONS', box: 'Host permission justification', text: 'Why.\n\nMORE WHY\nin the same answer.' },
            { heading: 'DECLARATIVENETREQUEST', box: 'DECLARATIVENETREQUEST justification', text: 'Rules.' },
        ])
        expect(privacyAnswers(FILE.replaceAll('\n', '\r\n'))).toEqual(privacyAnswers(FILE))
    })

    it('says what the privacy file is missing for a manifest', () => {
        const problems = (manifest, text = FILE) => privacyProblems(privacyAnswers(text), manifest, 'PRIVACY.txt')
        expect(problems({ permissions: ['declarativeNetRequest'], host_permissions: ['https://example.com/*'] })).toEqual([])
        expect(problems({ permissions: ['declarativeNetRequest', 'tabs'], optional_permissions: ['bookmarks'] })).toEqual([
            'PRIVACY.txt has no answer under TABS, which the stores ask about.',
            'PRIVACY.txt has no answer under BOOKMARKS, which the stores ask about.',
            'PRIVACY.txt has an answer under HOST PERMISSIONS, which the manifest gives them no reason to ask about.',
        ])
        expect(problems({ content_scripts: [{ matches: ['https://example.com/*'] }] }, 'SINGLE PURPOSE\n\nOne thing.\n')).toEqual([
            'PRIVACY.txt has no answer under HOST PERMISSIONS, which the stores ask about.',
        ])
        const everything = { permissions: ['declarativeNetRequest', 'tabs', 'alarms'], host_permissions: ['https://example.com/*'] }
        expect(problems(everything, `${FILE}\n\nSINGLE PURPOSE\n\nAnother.\n\n\nTABS\n\n\nALARMS\n\n${'x'.repeat(1001)}\n\n\nCOOKIES\n\nNo longer.\n`)).toEqual([
            'PRIVACY.txt has an answer under COOKIES, which the manifest gives them no reason to ask about.',
            'PRIVACY.txt has two SINGLE PURPOSE sections.',
            "PRIVACY.txt's TABS section is empty.",
            "PRIVACY.txt's ALARMS answer has 1001 characters, and the stores take 1000.",
        ])
    })

    it('shortens a description to the versions that fit whole', () => {
        // An old entry's date can have dashes
        const text = 'What it does.\n\nVERSION HISTORY:\n2026/12/22 - 1.2.4\n- the newest\n\n2026/12/01 - 1.2.3\n- the one before\n\n2026-11-01 - 1.2.2\n- the first'
        const upTo = version => text.slice(0, text.indexOf(version) - '2026/11/01 - '.length).trim()
        const within = longest => descriptionWithin(text, longest, 'date - version')
        expect(within(text.length)).toBe(text)
        expect(within(text.length - 1)).toBe(upTo('1.2.2'))
        expect(within(upTo('1.2.2').length)).toBe(upTo('1.2.2'))
        expect(within(upTo('1.2.2').length - 1)).toBe(upTo('1.2.3'))
        // Not even the newest version fits
        expect(within(upTo('1.2.3').length - 1)).toBe('')
        expect(descriptionWithin('x'.repeat(20), 10, 'version')).toBe('')
        const long = `${text}\n\n2026/10/01 - 1.2.1\n${'x'.repeat(10_000)}`
        expect(formAnswers('edge', { description: long, answers: [], versionLine: 'date - version' })).toEqual({ description: [{ box: 'Description', text }] })
        expect(formAnswers('chrome', { description: long, answers: [], versionLine: 'date - version' }).description[0].text).toBe(long)
        expect(() => formAnswers('edge', { description: 'x'.repeat(10_001), answers: [], versionLine: 'version' })).toThrow('too long for Partner Center')
        expect(() => formAnswers('edge', { description: ' \n', answers: [], versionLine: 'version' })).toThrow('There is no description')
    })
})

const LISTED = CASES.filter(kase => kase.settings.stores.some(store => store !== 'firefox'))
describe.each(LISTED)("the stores' forms with $name", kase => {
    const {
        settings, stores, listing, write, read, commitAll, setVersion, privacy, forms, published, events, submitted, sorted, run, runInTerminal,
    } = publishCase(kase)

    describe('yarn publish:all', () => {
        it("stops before the checks when nobody's there to sign in to the dashboards, and only for stores that need them", SLOW, () => {
            const signedOut = run('publish-all.mjs', { FAKE_DASHBOARD: 'signed-out' })
            expect(signedOut.code).toBe(1)
            expect(signedOut.out).toContain('asks you to sign in')
            const none = { PUBLISH_CHROME_PROFILE: path.join(tmp, 'none') }
            const noChrome = run('publish-all.mjs', none)
            expect(noChrome.code).toBe(1)
            expect(noChrome.out).toContain('There is no publishing Chrome on this computer')
            for (const r of [signedOut, noChrome]) {
                expect(r.out).toContain('yarn publish:login')
                expect(r.calls).toEqual([])
            }

            const reasons = () => events().filter(e => e.event === 'publish:all stopped').map(e => e.reason)
            expect(reasons()).toEqual([expect.stringContaining('asks you to sign in'), 'no publishing Chrome'])

            // An account that can't open the extension needs you too, whatever else is wrong
            const other = `other-account@${listing[0]}`
            for (const FAKE_DASHBOARD of [other, ...listing.slice(1).map(store => `${other},blank@${store}`)]) {
                const r = run('publish-all.mjs', { FAKE_DASHBOARD })
                expect(r.code).toBe(1)
                expect(r.out).toContain("can't open this extension")
                expect(r.out).toContain('yarn publish:login')
                expect(r.calls).toEqual([])
                expect(reasons().at(-1)).toContain("can't open this extension")
            }

            for (const store of listing) expect(run(`publish-${store}.mjs`).code).toBe(0)
            const rest = run('publish-all.mjs', none)
            expect(rest.code).toBe(0)
            expect(published()).toEqual(sorted(stores))
        })

        it("goes on when a dashboard doesn't work, so only its store fails", SLOW, () => {
            const r = run('publish-all.mjs', { FAKE_DASHBOARD: 'blank' })
            expect(r.code).toBe(1)
            expect(r.out).toContain("didn't show its listing")
            expect(r.out).toContain('that step will try again')
            expect(submitted(r.calls)).toBe(false)
            expect(published()).toEqual(sorted(stores.filter(store => !listing.includes(store))))
            expect(events().filter(e => e.event === 'failed').map(e => e.store)).toEqual(listing)
        })

        it("stops before the checks when a window of the publishing Chrome is in the way, and tries again once it's gone", SLOW, async () => {
            const away = run('publish-all.mjs', { FAKE_DASHBOARD: 'open' })
            expect(away.code).toBe(1)
            // Once, though it's every store's trouble
            expect(away.out.split('If a window of it is open, quit that one first')).toHaveLength(2)
            expect(away.calls).toEqual([])
            expect(events().at(-1)).toMatchObject({ event: 'publish:all stopped', reason: expect.stringContaining('quit as it started') })

            const there = await runInTerminal('publish-all.mjs', { FAKE_DASHBOARD: 'open-once' })
            expect(there.code).toBe(0)
            expect(there.prompts).toBe(1)
            expect(there.out).toContain('Try again?')
            expect(there.calls).not.toContain('pbcopy')
            expect(published()).toEqual(sorted(stores))
        })

        const touched = ({ calls }) => calls.some(line => /^(saved|PRESSED|pbcopy|open )/.test(line) || submitted([line]))

        it('with --dry-run compares the forms and leaves them alone', SLOW, async () => {
            const before = listing.map(forms)
            const r = run('publish-all.mjs', {}, ['--dry-run'])
            expect(r.code).toBe(0)
            expect(r.out.split('these differ from the files: Description')).toHaveLength(listing.length + 1)

            // Without the publishing Chrome a publish waits for you, if you're there
            const none = { PUBLISH_CHROME_PROFILE: path.join(tmp, 'none') }
            const there = await runInTerminal('publish-all.mjs', none, 1, ['--dry-run'])
            expect(there.code).toBe(1)
            expect(there.prompts).toBe(0)
            expect(there.out.split('A publish would wait here while you paste them')).toHaveLength(listing.length + 1)
            const away = run(`publish-${listing[0]}.mjs`, none, ['--dry-run'])
            expect(away.code).toBe(1)
            expect(away.out).toContain('yarn publish:login')
            for (const each of [r, there, away]) expect(touched(each)).toBe(false)
            expect(listing.map(forms)).toEqual(before)
        })

        it.each(listing)('with --dry-run says what in the forms would stop a publish (%s)', SLOW, store => {
            const cases = [
                [`locked@${store}`, "is locked, as it is while a version is in review, and its listing doesn't match the files."],
                ...(settings.privacyFile ? [[`asks@${store}`, 'don\'t match up: no answer for "Describe the other user data".']] : []),
            ]
            const dry = (script, FAKE_DASHBOARD) => run(script, { FAKE_DASHBOARD }, ['--dry-run'])
            for (const [found, why] of cases) {
                const alone = dry(`publish-${store}.mjs`, found)
                expect(alone.code).toBe(1)
                expect(alone.out).toMatch(/A publish would stop here: \S/)
                expect(alone.out).toContain(why)
                expect(touched(alone)).toBe(false)
            }
            const all = dry('publish-all.mjs', cases.at(-1)[0])
            expect(all.code).toBe(1)
            expect(all.out).toContain(`A publish would stop, or wait for you, at ${store === 'edge' ? 'Edge' : 'Chrome'} (see above).`)

            // Not for a version the store has, which a publish would skip
            expect(run(`publish-${store}.mjs`).code).toBe(0)
            const has = dry(`publish-${store}.mjs`, cases.at(-1)[0])
            expect(has.code).toBe(0)
            expect(has.out).not.toContain('A publish would stop')
        })

        it("stops before the checks, and each store script too, when the description doesn't fit a store", SLOW, () => {
            setVersion('1.2.4', 'x'.repeat(16_000))
            commitAll('a long note')
            for (const script of ['publish-all.mjs', ...listing.map(store => `publish-${store}.mjs`)]) {
                const r = run(script)
                expect(r.code).toBe(1)
                expect(r.out).toContain('The description is too long for')
                expect(r.calls).toEqual([])
            }
        })

        it.runIf(settings.privacyFile)('stops before the checks, and each store script too, when the privacy file answers too little', SLOW, () => {
            write(settings.privacyFile, privacy().split('STORAGE')[0])
            for (const script of ['publish-all.mjs', ...listing.map(store => `publish-${store}.mjs`)]) {
                const r = run(script)
                expect(r.code).toBe(1)
                expect(r.out).toContain(`${settings.privacyFile} has no answer under STORAGE`)
                expect(r.calls).toEqual([])
            }
        })
    })

    describe('a listing step', () => {
        const urls = {
            chrome: `https://chrome.google.com/${settings.chromeDashboardUser == null ? '' : `u/${settings.chromeDashboardUser}/`}webstore/devconsole/publisher/ext/edit`,
            edge: 'https://partner.microsoft.com/en-us/dashboard/microsoftedge/product/listings',
        }
        const NO_CHROME = () => ({ PUBLISH_CHROME_PROFILE: path.join(tmp, 'none') })
        const wanted = () => ({
            Description: read('STORE_DESCRIPTION.txt').trim(),
            'Single purpose description': settings.privacyFile ? 'Testing.' : 'old',
            'Host permission justification': settings.privacyFile ? 'It reads example.com.' : 'old',
            'storage justification': settings.privacyFile ? 'It keeps settings.' : 'old',
        })

        it.each(listing)("fills in the store's forms itself, then submits (%s)", SLOW, store => {
            const r = run(`publish-${store}.mjs`)
            expect(r.code).toBe(0)
            expect(forms(store)).toEqual(wanted())
            const saves = r.calls.filter(line => line.startsWith('saved'))
            expect(saves).toHaveLength(settings.privacyFile ? 2 : 1)
            // After the upload, which brings a new permission's box, and before the submit
            const at = test => r.calls.findIndex(test)
            expect(at(line => line.startsWith('upload'))).toBeLessThan(r.calls.indexOf(saves[0]))
            expect(r.calls.lastIndexOf(saves.at(-1))).toBeLessThan(at(line => submitted([line])))
            expect(r.calls.some(line => line === 'pbcopy' || line.startsWith('PRESSED'))).toBe(false)
            expect(published()).toEqual([store])

            // Nothing to save when they have the text already
            fs.rmSync(path.join(repo, '.publish-status.json'))
            const again = run(`publish-${store}.mjs`)
            expect(again.code).toBe(0)
            expect(again.out).toContain("The forms already have the files' text")
            expect(again.calls.some(line => line.startsWith('saved'))).toBe(false)
        })

        it.each(listing)("stops before submitting when it can't, with nobody at the terminal (%s)", SLOW, store => {
            const cases = [
                [{ FAKE_DASHBOARD: 'signed-out' }, 'asks you to sign in', 'yarn publish:login'],
                [NO_CHROME(), 'There is no publishing Chrome on this computer', 'yarn publish:login'],
                [{ FAKE_DASHBOARD: 'forgets' }, "didn't keep what was saved: Description", ''],
            ]
            for (const [extra, why, hint] of cases) {
                const r = run(`publish-${store}.mjs`, extra)
                expect(r.code).toBe(1)
                expect(r.out).toContain(why)
                expect(r.out).toContain('Nothing was submitted.')
                expect(r.out.includes('yarn publish:login')).toBe(!!hint)
                expect(submitted(r.calls)).toBe(false)
                expect(events().at(-1)).toMatchObject({ store, event: 'failed', reason: expect.stringMatching(`^the store's forms weren't filled in: .*${why}`) })
            }
            expect(published()).toEqual([])
        })

        it.each(listing)('has you sign in when a login ran out, then fills them in (%s)', SLOW, async store => {
            const r = await runInTerminal(`publish-${store}.mjs`, { FAKE_DASHBOARD: 'signed-out' }, 2)
            expect(r.code).toBe(0)
            expect(r.prompts).toBe(2)
            expect(r.calls.filter(line => line.startsWith('sign-in window https://'))).toHaveLength(1)
            expect(r.calls).not.toContain('pbcopy')
            expect(forms(store)).toEqual(wanted())
            expect(published()).toEqual([store])
        })

        it.each(listing)('takes only an ENTER pressed after a question as its answer (%s)', SLOW, async store => {
            // Two questions about the sign-in, each answered twice, then a third to paste the text
            const r = await runInTerminal(`publish-${store}.mjs`, { FAKE_DASHBOARD: 'signed-out,forgets' }, 2, [], true)
            expect(r.prompts).toBe(3)
            expect(r.calls).toContain('pbcopy')
            expect(submitted(r.calls)).toBe(false)
            expect(published()).toEqual([])
        })

        it.each(listing)('puts in what you edit while it fills them in (%s)', SLOW, store => {
            const edit = file => run(`publish-${store}.mjs`, { FAKE_EDIT_ON_SAVE: file })
            if (settings.privacyFile) {
                const r = edit(settings.privacyFile)
                expect(r.code).toBe(0)
                expect(forms(store)['storage justification']).toBe('It keeps settings.\n\nEdited meanwhile.')
                // The log has what each round saved
                const saved = events().filter(e => e.event === 'forms saved').map(e => e.forms)
                expect(saved).toEqual([expect.arrayContaining(['Description']), ['storage justification']])
                fs.rmSync(path.join(repo, '.publish-status.json'))

                // An answer that's gone doesn't go in, nor does anything get submitted
                write(settings.privacyFile, privacy('Another reason.'))
                const emptied = run(`publish-${store}.mjs`, { FAKE_EDIT_ON_SAVE: settings.privacyFile, FAKE_EDIT: 'empty' })
                expect(emptied.code).toBe(1)
                expect(emptied.out).toContain("'s STORAGE section is empty")
                expect(submitted(emptied.calls)).toBe(false)
                expect(forms(store)['storage justification']).toBe('Another reason.')
                write(settings.privacyFile, privacy('One more reason.'))
            }
            const r = edit('STORE_DESCRIPTION.txt')
            // An extension that shows its release notes has the old one in the package
            expect(r.code).toBe(settings.showsReleaseNotes ? 1 : 0)
            expect(submitted(r.calls)).toBe(!settings.showsReleaseNotes)
            expect(forms(store).Description).toMatch(/Edited meanwhile\.$/)
        })

        it.each(listing)("gives the browser none of the scripts' secrets (%s)", SLOW, store => {
            write('.env', 'SECRET_PASSWORD=hidden\n')
            for (const r of [run(`publish-${store}.mjs`), run('publish-forms.mjs', {}, ['--login', store])]) {
                expect(r.code).toBe(0)
                expect(r.calls.some(line => /^(saved|sign-in window)/.test(line))).toBe(true)
                expect(r.calls.filter(line => line.startsWith('SECRETS'))).toEqual([])
            }
            // Its folder was there already, open to others
            expect(fs.statSync(path.join(tmp, 'profile')).mode & 0o077).toBe(0)
        })

        it.each(listing)("waits for you to paste them when it can't fill them in (%s)", SLOW, async store => {
            const r = await runInTerminal(`publish-${store}.mjs`, { FAKE_DASHBOARD: 'forgets' })
            expect(r.code).toBe(0)
            expect(r.prompts).toBe(1)
            expect(r.out).toContain("didn't keep what was saved")
            expect(r.calls).toContain('pbcopy')
            expect(published()).toEqual([store])
        })

        it.each(listing)('copies the description and opens the dashboard, then submits after ENTER, with no publishing Chrome (%s)', SLOW, async store => {
            write('.env', 'SECRET_PASSWORD=hidden\n')
            const r = await runInTerminal(`publish-${store}.mjs`, NO_CHROME())
            expect(r.code).toBe(0)
            expect(r.prompts).toBe(1)
            expect(r.calls).toContain('pbcopy')
            expect(r.calls).toContain(`open ${urls[store]}`)
            expect(r.calls.filter(line => line.startsWith('SECRETS'))).toEqual([])
            expect(r.calls.findIndex(line => submitted([line]))).toBeGreaterThan(r.calls.indexOf('pbcopy'))
            if (store === 'chrome') expect(r.out).toContain('Save draft')
            if (settings.privacyFile) expect(r.out).toContain(`from ${settings.privacyFile}`)
            expect(published()).toEqual([store])
        })

        it.runIf(!settings.showsReleaseNotes).each(listing)(
            'copies a description edited while it waits again, then submits (%s)',
            SLOW,
            async store => {
                const r = await runInTerminal(`publish-${store}.mjs`, { ...NO_CHROME(), FAKE_REWORD_ON_COPY: '1' }, 2)
                expect(r.code).toBe(0)
                expect(r.prompts).toBe(2)
                expect(r.calls.filter(line => line === 'pbcopy')).toHaveLength(2)
                expect(r.out).toContain('changed since it was copied')
                expect(published()).toEqual([store])
            },
        )

        it.runIf(settings.showsReleaseNotes).each(listing)(
            "stops before submitting when the description changes while it waits, since the package has the old note (%s)",
            SLOW,
            async store => {
                const r = await runInTerminal(`publish-${store}.mjs`, { ...NO_CHROME(), FAKE_REWORD_ON_COPY: '1' })
                expect(r.code).toBe(1)
                expect(r.out).toContain('the extension shows its release notes')
                expect(submitted(r.calls)).toBe(false)
                expect(published()).toEqual([])
                expect(events().at(-1)).toMatchObject({ store, event: 'failed', reason: 'description changed during the listing step' })
            },
        )
    })

    describe('yarn publish:forms and yarn publish:login', () => {
        const boxes = settings.privacyFile ? ['Description', 'Single purpose description', 'Host permission justification', 'storage justification'] : ['Description']

        it('compares the forms with the files, and saves only with --save', SLOW, () => {
            const compared = run('publish-forms.mjs')
            expect(compared.code).toBe(0)
            expect(compared.calls).toEqual([])
            expect(compared.out.split(`these differ from the files: ${boxes.join(', ')}`)).toHaveLength(listing.length + 1)

            const saved = run('publish-forms.mjs', {}, ['--save', listing[0]])
            expect(saved.code).toBe(0)
            expect(saved.calls.every(line => line.startsWith(`saved ${listing[0]}: `))).toBe(true)
            expect(forms(listing[0]).Description).toBe(read('STORE_DESCRIPTION.txt').trim())
            for (const store of listing.slice(1)) expect(forms(store).Description).toBe('old')
            expect(run('publish-forms.mjs', {}, [listing[0]]).out).toContain('its forms are as in the files')

            // It says what would stop a publish, which is no failure of its own
            const locked = run('publish-forms.mjs', { FAKE_DASHBOARD: `locked@${listing[0]}` }, [])
            expect(locked.code).toBe(0)
            write('STORE_DESCRIPTION.txt', `${read('STORE_DESCRIPTION.txt')}\nAnother line.\n`)
            const differs = run('publish-forms.mjs', { FAKE_DASHBOARD: `locked@${listing[0]}` }, [listing[0]])
            expect(differs.code).toBe(0)
            expect(differs.out).toContain('is locked')
            expect(differs.out).not.toContain('A publish would stop')
        })

        it('opens a window to sign in with, then says what it found', SLOW, async () => {
            const first = { PUBLISH_CHROME_PROFILE: path.join(tmp, 'new', 'profile'), FAKE_DASHBOARD: 'signed-out' }
            const before = run('publish-forms.mjs', first)
            expect(before.code).toBe(1)
            expect(before.out).toContain('yarn publish:login')

            const r = await runInTerminal('publish-forms.mjs', first, 1, ['--login'])
            expect(r.code).toBe(0)
            expect(r.prompts).toBe(1)
            expect(r.calls).toHaveLength(1)
            expect(r.calls[0].split(' https://')).toHaveLength(listing.length + 1)
            expect(r.out).toContain('signed in, and these differ from the files')
            for (const words of ['"Sign-in options"', 'open https://partner.microsoft.com/']) expect(r.out.includes(words)).toBe(listing.includes('edge'))
            expect(fs.statSync(first.PUBLISH_CHROME_PROFILE).mode & 0o077).toBe(0)
            // With nobody at a terminal, quitting that Chrome is the sign that you're done
            expect(run('publish-forms.mjs', first, ['--login']).code).toBe(0)
        })

        it('says when the publishing Chrome is open already, or a store has no forms', SLOW, () => {
            const open = run('publish-forms.mjs', { FAKE_DASHBOARD: 'open' })
            expect(open.code).toBe(1)
            expect(open.out).toContain('If a window of it is open, quit that one first')
            const firefox = run('publish-forms.mjs', {}, ['firefox'])
            expect(firefox.code).toBe(1)
            expect(firefox.out).toContain(`(${listing.join(', ')}): firefox`)
        })
    })

    describe.runIf(kase.repo)('in this repo', () => {
        it("has a description and privacy answers its stores' forms take", () => {
            const file = name => fs.readFileSync(path.join(ROOT, name), 'utf8')
            const answers = settings.privacyFile ? privacyAnswers(file(settings.privacyFile)) : []
            if (settings.privacyFile) expect(privacyProblems(answers, JSON.parse(file('src/manifest.json')), settings.privacyFile)).toEqual([])
            for (const store of listing) formAnswers(store, { description: file('STORE_DESCRIPTION.txt'), answers, versionLine: settings.versionLine })
        })
    })
})

const LINK = 'https://www.youtube.com/watch?v=1234567890A'

it("the listing's video is a link both stores take, with the version it goes in with", () => {
    const problemsOf = listingVideo =>
        settingsProblems({ stores: ['chrome'], showsReleaseNotes: true, versionLine: 'version', githubRelease: 'owner/name', notBuildInputs: [], listingVideo })
    expect(problemsOf({ version: '1.2.3', url: LINK })).toEqual([])
    const urls = ['https://youtu.be/1234567890A', `${LINK}&t=10s`, LINK.replace('https', 'http'), LINK.slice(0, -1), 'demo.mp4']
    for (const wrong of [null, LINK, [], {}, { url: LINK }, { version: '1.2.3' }, { version: 1.2, url: LINK }, { version: 'next', url: LINK }, { version: '1.2.3', url: LINK, store: 'chrome' }, ...urls.map(url => ({ version: '1.2.3', url }))]) {
        expect(problemsOf(wrong), JSON.stringify(wrong)).toEqual([expect.stringMatching(/^listingVideo must be/)])
    }
})

it("Firefox's summary is one line that AMO takes", () => {
    const problemsOf = firefoxSummary =>
        settingsProblems({ stores: ['firefox'], showsReleaseNotes: true, versionLine: 'version', githubRelease: 'owner/name', notBuildInputs: [], firefoxSummary })
    for (const right of ['Tells you.', 'Works with example.com.', 'x'.repeat(250)]) expect(problemsOf(right)).toEqual([])
    const links = ['See https://example.com/ for more.', 'See HTTP://example.com']
    for (const wrong of [null, '', ' ', 'Two\nlines.', 'Ends in a space. ', 'x'.repeat(251), ['Tells you.'], { 'en-US': 'Tells you.' }, ...links]) {
        expect(problemsOf(wrong), JSON.stringify(wrong)).toEqual([expect.stringMatching(/^firefoxSummary must be/)])
    }
})

describe.each(CASES.filter(kase => kase.settings.stores.includes('firefox')).map(kase => ({ ...kase, settings: { ...kase.settings, firefoxSummary: "Tells you what's removed." } })))(
    "Firefox's summary with $name",
    kase => {
        const { read, run } = publishCase(kase)

        it('goes in with the description, with a version and without one', SLOW, () => {
            for (const args of [[], ['--text-only']]) {
                const r = run('publish-firefox.mjs', { FIREFOX_EXTENSION_ID: 'test@example.com' }, args)
                expect(r.code, r.out).toBe(0)
                expect(r.out).toContain('Store description and summary updated!')
                expect(r.calls.filter(line => line.startsWith('amo '))).toEqual([
                    `amo description ${JSON.stringify(read('STORE_DESCRIPTION.txt').trim())}`,
                    'amo summary "Tells you what\'s removed."',
                ])
            }
        })
    },
)

// Each case with a video that goes in with the version under test
const withVideo = kase => ({ ...kase, settings: { ...kase.settings, listingVideo: { version: VERSION, url: LINK } } })

describe.each(LISTED.map(withVideo))("the listings' video with $name", kase => {
    const { listing, commitAll, setVersion, forms, setForm, events, submitted, run, runInTerminal } = publishCase(kase)
    const nextVersion = () => {
        setVersion('1.2.4')
        commitAll('the next version')
    }

    it.each(listing)('goes in with the version the setting names, and never again (%s)', SLOW, store => {
        const box = VIDEO_BOX[store]
        const first = run(`publish-${store}.mjs`)
        expect(first.code, first.out).toBe(0)
        expect(forms(store)[box]).toBe(LINK)
        expect(first.out).toContain(`Filled in and saved: Description, ${box}`)
        expect(events().find(e => e.event === 'forms saved').forms).toContain(box)

        // Then the store's own stays, whether you changed it or took it out
        for (const yours of ['https://www.youtube.com/watch?v=A0987654321', '']) {
            setForm(store, box, yours)
            expect(run('publish-forms.mjs', {}, [store]).out).toContain('its forms are as in the files')
            for (const again of [run('publish-forms.mjs', {}, ['--save', store]), run(`publish-${store}.mjs`)]) expect(again.code, again.out).toBe(0)
            expect(forms(store)[box]).toBe(yours)
        }
        // The other store hasn't got this version yet
        for (const other of listing.filter(s => s !== store)) expect(run('publish-forms.mjs', {}, [other]).out).toContain(VIDEO_BOX[other])

        nextVersion()
        const next = run(`publish-${store}.mjs`)
        expect(next.code, next.out).toBe(0)
        expect(forms(store).Description).toContain('1.2.4')
        expect(forms(store)[box]).toBe('')
        for (const other of listing) expect(run('publish-forms.mjs', {}, [other]).out).not.toContain(VIDEO_BOX[other])
    })

    it.each(listing)("stops before submitting when the store doesn't keep it (%s)", SLOW, store => {
        const r = run(`publish-${store}.mjs`, { FAKE_DASHBOARD: 'forgets' })
        expect(r.code).toBe(1)
        expect(r.out).toContain(`didn't keep what was saved: Description, ${VIDEO_BOX[store]}`)
        expect(submitted(r.calls)).toBe(false)
        // It's still to go in, then
        expect(run(`publish-${store}.mjs`).code).toBe(0)
        expect(forms(store)[VIDEO_BOX[store]]).toBe(LINK)
    })

    it.each(listing)('is named in a dry run, and when you paste the forms yourself (%s)', SLOW, async store => {
        const dry = run(`publish-${store}.mjs`, {}, ['--dry-run'])
        expect(dry.code, dry.out).toBe(0)
        expect(dry.out).toContain(`these differ from the files: Description, ${VIDEO_BOX[store]}`)
        expect(forms(store)[VIDEO_BOX[store]]).toBeUndefined()

        const byHand = () => runInTerminal(`publish-${store}.mjs`, { PUBLISH_CHROME_PROFILE: path.join(tmp, 'none') })
        const there = await byHand()
        expect(there.code, there.out).toBe(0)
        expect(there.out).toContain(`as the listing's video: ${LINK}\n`)
        nextVersion()
        const next = await byHand()
        expect(next.code, next.out).toBe(0)
        expect(next.out).not.toContain(LINK)
    })
})
