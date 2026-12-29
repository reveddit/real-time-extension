// Synced from the shared source (see shared.json): change it there, not here.
//
// The publish flow end to end, with nothing sent anywhere: the settings, the
// checks, each store's step, yarn publish:all and the publish log. The stores' forms
// have their tests in publish-forms.test.mjs, the versions in review in
// publish-reviews.test.mjs and the GitHub release in publish-release.test.mjs, so
// vitest runs the four files side by side, and publish-harness.mjs has what they
// share: the scratch repo each test runs the real publish scripts in, and the fakes
// they run against.
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { compareVersions, hasChangelogEntry, releaseNote, settingsProblems, versionLineExample } from '../settings.mjs'
import { pictureProblems } from '../pictures.mjs'
import { CASES, GIT_ENV, NAMES, ROOT, SLOW, VERSION, log, publishCase, repo, tmp } from './publish-harness.mjs'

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
    const {
        settings, stores, listing, checks, BUILD, sourceZip, FAIL, write, read, exists, git, commitAll, description, setVersion,
        privacy, status, published, events, built, ran, submitted, sorted, outsideFiles, run, runInTerminal,
    } = publishCase(kase)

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

        it("stops on a word it doesn't know, since a mistyped --dry-run would publish", SLOW, () => {
            const scripts = ['publish-all.mjs', 'publish-release.mjs', ...stores.map(store => `publish-${store}.mjs`)]
            for (const [script, typo] of [...scripts.map(script => [script, '--dryrun']), ['publish-all.mjs', '--dry-run=true'], ['publish-all.mjs', 'dry-run']]) {
                const r = run(script, {}, [typo])
                expect(r.code).toBe(1)
                expect(r.out).toContain(`This doesn't take ${typo}, so nothing was done.`)
                expect(r.calls).toEqual([])
            }
            // npm keeps the word for itself, and only says so in the environment
            const npm = { npm_config_dry_run: 'true' }
            for (const script of scripts) {
                const r = run(script, npm)
                expect(r.code).toBe(1)
                expect(r.out).toContain('npm kept --dry-run for itself')
                expect(r.calls).toEqual([])
            }
            expect(run('publish-all.mjs', npm, ['--dry-run']).out).toContain('Nothing was uploaded, saved or submitted')
            // A check's flag counts where shared.json has it
            const flags = checks.flatMap(check => check.skipFlag || [])
            const skipped = run('publish-all.mjs', { FAKE_FAILS: 'install' }, ['--skip-signin'])
            expect(skipped.out.includes("doesn't take")).toBe(!flags.includes('--skip-signin'))
            expect(events().filter(e => e.event !== 'publish:all stopped')).toEqual([])
        })

        // Every call that could change something: what a store got, saved or was sent, and
        // whatever ran on this computer besides yarn. Asking Google for a token is a POST.
        const changes = calls => calls.filter(line => !/^(yarn |fetch GET |fetch POST https:\/\/oauth2\.googleapis\.com\/token$|gh repo view )/.test(line))
        it('with --dry-run goes through every step up to the uploads, and changes nothing', SLOW, () => {
            const dry = run('publish-all.mjs', {}, ['--dry-run'])
            expect(dry.code).toBe(0)
            for (const check of checks) expect(ran(dry.calls, check.script)).toBe(true)
            expect(built(dry.calls)).toEqual(stores)
            expect(changes(dry.calls)).toEqual([])
            expect(dry.out).toContain("Every store's step got as far as its upload")
            expect(dry.out).toContain(`gh's account can make releases in ${settings.githubRelease}`)
            expect(dry.out).toContain('Nothing was uploaded, saved or submitted')
            expect(dry.out).not.toContain('⚠ A publish would')
            expect(published()).toEqual([])
            expect(events()).toEqual([])
            expect(exists(sourceZip)).toBe(false)

            // The publish after it needn't repeat the checks
            const r = run('publish-all.mjs')
            expect(r.code).toBe(0)
            for (const check of checks) expect(ran(r.calls, check.script)).toBe(check.remember === false)
            expect(published()).toEqual(sorted(stores))

            // Nor does it need a new version, or the code the stores have
            const recorded = [read('.publish-status.json'), read('.publish-log.jsonl')]
            const again = run('publish-all.mjs', {}, ['--dry-run'])
            expect(again.code).toBe(0)
            expect(again.out).toContain(`Every store already has ${VERSION}, so a publish would skip them all`)
            write('src/main.ts', 'export const main = 2\n')
            commitAll('other code')
            // That code can't go out under the version, which it says at once and at its end
            const other = run('publish-all.mjs', {}, ['--dry-run', ...checks.flatMap(check => check.skipFlag || [])])
            expect(other.code).toBe(1)
            const taken = `${stores.map(s => NAMES[s]).join(', ')} already got ${VERSION}`
            expect(other.out.split(taken)).toHaveLength(3)
            expect(other.out).toContain(`A publish would stop here: ${taken}`)
            expect(other.out).toContain(`A publish would stop at its start: ${taken}`)
            expect(run(`publish-${stores[0]}.mjs`, {}, ['--dry-run'])).toMatchObject({ code: 1, out: expect.stringContaining(`A publish would stop here: ${taken}`) })
            for (const later of [again, other]) {
                expect(later.out).toContain("Every store's step got as far as its upload")
                expect(built(later.calls)).toEqual(stores)
                expect(changes(later.calls)).toEqual([])
            }
            // A check skipped in a dry run isn't skipped for the publish
            expect(Object.values(status().checks).some(check => check.skipped)).toBe(false)
            expect(status().published).toEqual(JSON.parse(recorded[0]).published)
            expect(read('.publish-log.jsonl')).toBe(recorded[1])
        })

        it('with --dry-run says where a publish would fail, after trying every store', SLOW, () => {
            const refusals = [
                ['edge', { FAKE_EDGE: 'unauthorized' }, 'API key is likely expired'],
                ['firefox', { FAKE_AMO_SIGNED: 'missing' }, 'AMO refused the keys'],
                ['firefox', { FAKE_AMO_SIGNED: 'down' }, "AMO couldn't be asked about the keys: fetch failed"],
            ]
            for (const [store, refuses, why] of refusals.filter(([s]) => stores.includes(s))) {
                const r = run('publish-all.mjs', refuses, ['--dry-run'])
                expect(r.code).toBe(1)
                expect(r.out).toContain(why)
                expect(r.out).toContain(`A publish would stop, or wait for you, at ${NAMES[store]} (see above).`)
                expect(r.out).toContain('Nothing was uploaded, saved or submitted.')
                expect(built(r.calls)).toEqual(stores)
                expect(changes(r.calls)).toEqual([])
            }
            const noAccess = run('publish-all.mjs', { FAKE_GH_PERMISSION: 'READ' }, ['--dry-run'])
            expect(noAccess.code).toBe(1)
            expect(noAccess.out).toContain('A publish would stop, or wait for you, at the GitHub release')
            const stopped = run('publish-all.mjs', { FAKE_CTRL_C: '1' }, ['--dry-run'])
            expect(stopped.code).toBe(130)
            expect(stopped.out).not.toContain('Not published')
            expect(events()).toEqual([])
        })

        it.runIf(stores.includes('chrome'))("with --dry-run says when Chrome has the version, though it isn't in the record here", SLOW, () => {
            setVersion('1.2.1')
            commitAll('an older version')
            const old = run('publish-chrome.mjs', {}, ['--dry-run'])
            expect(old.code).toBe(1)
            expect(old.out).toContain('A publish would stop here: Google has 1.2.1 already, and takes only a newer version.')
        })

        it('with --dry-run goes only to the stores a publish would, while some have the version', SLOW, () => {
            const [first, ...left] = stores
            expect(run(`publish-${first}.mjs`).code).toBe(0)
            // Trouble at the one a publish would skip
            const r = run('publish-all.mjs', { ...FAIL[first], CHROME_REFRESH_TOKEN: '' }, ['--dry-run'])
            expect(r.code).toBe(0)
            expect(r.out).toContain(`${NAMES[first]} already has ${VERSION}`)
            expect(built(r.calls)).toEqual(left)
            expect(published()).toEqual([first])

            // Other code needs another version, which all of them are missing
            write('src/main.ts', 'export const main = 2\n')
            commitAll('other code')
            const other = run('publish-all.mjs', {}, ['--dry-run'])
            expect(other.code).toBe(1)
            expect(built(other.calls)).toEqual(stores)
        })

        it('with --dry-run keeps the record of another version while that one is partly out, and only then', SLOW, () => {
            const bump = version => {
                setVersion(version)
                commitAll('bump')
            }
            const rehearse = before => {
                if (before) write('.publish-status.json', JSON.stringify(before))
                expect(run('publish-all.mjs', {}, ['--dry-run']).code).toBe(0)
            }
            // The checks a rehearsal passed count for the publish after it
            const counted = r => {
                for (const check of checks) expect(ran(r.calls, check.script)).toBe(check.remember === false)
            }

            // Rehearsed, but never sent anywhere
            rehearse()
            bump('1.2.4')
            rehearse()
            counted(run('publish-all.mjs', { FAKE_GH_PERMISSION: 'READ' }))
            const everywhere = status()
            expect(everywhere).toMatchObject({ version: '1.2.4', published: Object.fromEntries(stores.map(store => [store, expect.any(String)])) })

            bump('1.2.5')
            const { commit, published: { [stores[0]]: at } } = everywhere
            const release = { tag: 'v1.2.4', url: 'x' }
            const partly = [
                everywhere, // its GitHub release not made yet
                { ...everywhere, published: { [stores[0]]: at }, release },
                { version: '1.2.4', firefoxSubmissions: [{ commit, at }] }, // one that didn't finish, which AMO may have
            ]
            for (const before of partly) {
                rehearse(before)
                expect(status()).toEqual(before)
            }
            // A publish takes its place
            expect(run(`publish-${stores[0]}.mjs`).code).toBe(0)
            expect(status()).toMatchObject({ version: '1.2.5', published: { [stores[0]]: expect.any(String) } })

            // Out, but for a stuck store its release was made without. What a rehearsal
            // writes is the checks it remembers.
            const others = Object.fromEntries(Object.entries(everywhere.published).slice(1))
            rehearse({ ...everywhere, published: others, release: { ...release, without: [stores[0]] } })
            expect(status().version).toBe(checks.some(check => check.remember !== false) ? '1.2.5' : '1.2.4')

            // Out everywhere
            rehearse({ ...everywhere, release })
            counted(run('publish-all.mjs'))
        })

        it("stops before the checks when a store's settings are missing, or Edge's API key has expired", SLOW, () => {
            const needs = { chrome: ['CHROME_CLIENT_SECRET', 'CHROME_REFRESH_TOKEN'], edge: ['EDGE_CLIENT_ID', 'EDGE_API_KEY'], firefox: ['FIREFOX_JWT_ISSUER', 'FIREFOX_JWT_SECRET'] }
            for (const store of stores) {
                for (const name of needs[store]) {
                    for (const script of ['publish-all.mjs', `publish-${store}.mjs`]) {
                        const r = run(script, { [name]: '' })
                        expect(r.code).toBe(1)
                        expect(r.out).toContain(`missing environment variables: ${name}`)
                        expect(r.calls).toEqual([])
                    }
                }
            }
            if (stores.includes('edge')) {
                const r = run('publish-all.mjs', { EDGE_API_KEY_EXPIRY: '2020-01-01' })
                expect(r.code).toBe(1)
                expect(r.out).toContain('The Edge API key expired on 2020-01-01.')
                expect(r.calls).toEqual([])
                expect(events().at(-1)).toMatchObject({ event: 'publish:all stopped', reason: 'Edge API key expired' })
            }
            // Only the stores still missing the version count
            expect(run(`publish-${stores[0]}.mjs`).code).toBe(0)
            expect(run('publish-all.mjs', { [needs[stores[0]][0]]: '' }).code).toBe(0)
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
            for (const file of outsideFiles()) write(file, file === settings.privacyFile ? privacy('Edited.') : 'edited\n')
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
            expect(r.calls.find(line => line.startsWith('yarn'))).toBe('yarn install --immutable')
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
            expect(events()).toMatchObject([{ event: 'publish:all stopped', reason: `${check.label || `yarn ${check.script}`} failed` }])
        })

        it('count as aborted, not failed, when Ctrl+C ends one, or a build', SLOW, () => {
            for (const script of ['install', checks[0].script]) {
                const r = run('publish-all.mjs', { FAKE_INTERRUPT: script })
                expect(r.code).toBe(130)
                expect(r.out).toContain('Publishing aborted by user')
                expect(r.out).not.toContain('failed')
            }
            expect(events()).toEqual([])
            expect(run('publish-all.mjs', { FAKE_INTERRUPT: BUILD[stores[0]] }).code).toBe(130)
            expect(events().map(e => e.event)).toEqual(['started', 'aborted'])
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

    describe.runIf(stores.includes('chrome'))('Chrome', () => {
        it.each(['503', '429', '401'])('stops on an upload Google answers with HTTP %s, before submitting', SLOW, code => {
            const r = run('publish-chrome.mjs', { FAKE_CHROME_UPLOAD: code })
            expect(r.code).toBe(1)
            expect(r.out).toContain(`Upload failed: HTTP ${code}`)
            expect(r.out).toContain('Backend Error\n  A_REASON\n  What it found.')
            expect(r.out).not.toContain('✔ Uploaded')
            expect(submitted(r.calls)).toBe(false)
            expect(published()).toEqual([])
            expect(events().at(-1)).toMatchObject({ store: 'chrome', event: 'failed', reason: `upload refused (HTTP ${code})` })
        })

        it("stops before the checks and the build when Google no longer takes the saved login", SLOW, async () => {
            for (const script of ['publish-all.mjs', 'publish-chrome.mjs']) {
                const r = run(script, { FAKE_TOKEN: 'expired' })
                expect(r.code).toBe(1)
                expect(r.out).toContain('has expired')
                expect(r.out).toContain('yarn refresh:chrome')
                expect(r.calls).toEqual(['fetch POST https://oauth2.googleapis.com/token'])
            }
            expect(events()).toMatchObject([
                { event: 'publish:all stopped', reason: 'Chrome token expired' },
                { store: 'chrome', event: 'started' },
                { store: 'chrome', event: 'failed', reason: 'Chrome token expired' },
            ])
            // At a terminal it offers to renew it (there's no script to do it with here)
            const asked = await runInTerminal('publish-chrome.mjs', { FAKE_TOKEN: 'expired' })
            expect(asked.prompts).toBe(1)
            expect(asked.out).toContain('Renew it now')
            expect(asked.out).toContain('It was not renewed')
            expect(asked.code).toBe(1)
        })

        it("fails alone when Google doesn't answer about the login", SLOW, () => {
            const r = run('publish-all.mjs', { FAKE_TOKEN: 'down' })
            expect(r.code).toBe(1)
            expect(r.out).toContain("Can't check the login")
            expect(published()).toEqual(sorted(stores.filter(store => store !== 'chrome')))
            expect(events().filter(e => e.event === 'failed')).toMatchObject([{ store: 'chrome', reason: 'fetch failed' }])
        })

        it('stops on a submit Google answers with HTTP 503, saying so', SLOW, () => {
            const r = run('publish-chrome.mjs', { FAKE_CHROME_SUBMIT: '503' })
            expect(r.code).toBe(1)
            expect(r.out).toContain('Submit failed: HTTP 503')
            expect(published()).toEqual([])
        })

        it("waits for an upload Google hasn't finished with, and passes on its warnings", SLOW, () => {
            const slow = run('publish-chrome.mjs', { FAKE_CHROME: 'slow' })
            expect(slow.code).toBe(0)
            const item = 'https://chromewebstore.googleapis.com/v2/publishers/publisher/items/ext'
            const asked = slow.calls.filter(line => line.startsWith('fetch') && !line.includes('oauth2'))
            // First of all, whether another version is in review
            expect(asked).toEqual([`fetch GET ${item}:fetchStatus`, `fetch POST ${item.replace('/v2/', '/upload/v2/')}:upload`, `fetch GET ${item}:fetchStatus`, `fetch POST ${item}:publish`])

            fs.rmSync(path.join(repo, '.publish-status.json'))
            const warned = run('publish-chrome.mjs', { FAKE_CHROME: 'warns' })
            expect(warned.code).toBe(0)
            expect(warned.out).toContain('Google says: A warning.')
            expect(published()).toEqual(['chrome'])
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
            expect(submitted(r.calls)).toBe(false)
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
            expect(events().find(e => e.event === 'publish:all finished')).toMatchObject({ unconfirmed: ['edge'] })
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
            // AMO's summary stays unless shared.json names one
            const { firefoxSummary } = kase.settings
            expect(r.calls.filter(line => line.startsWith('amo summary'))).toEqual(firefoxSummary ? [`amo summary ${JSON.stringify(firefoxSummary)}`] : [])
            expect(published()).toEqual([])

            const dry = run('publish-firefox.mjs', { FIREFOX_EXTENSION_ID: 'test@example.com' }, ['--text-only', '--dry-run'])
            expect(dry.code).toBe(0)
            expect(dry.out).toContain('AMO takes the keys')
            expect(dry.calls.filter(line => !line.startsWith('fetch GET '))).toEqual([])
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

    describe('the publish log', () => {
        it('keeps every run, and yarn publish:log prints it', SLOW, () => {
            const builtFrom = git('rev-parse', 'HEAD').slice(0, 7)
            run('publish-all.mjs', FAIL[stores[0]])
            run('publish-all.mjs')
            const seen = events().map(e => [e.store || '', e.event])
            // The first run fills in the forms, and the second finds them filled in
            const formsSaved = store => (listing.includes(store) ? [[store, 'forms saved']] : [])
            expect(seen).toEqual([
                [stores[0], 'started'],
                ...formsSaved(stores[0]),
                [stores[0], 'failed'],
                ...stores.slice(1).flatMap(store => [
                    [store, 'started'],
                    ...formsSaved(store),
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
            expect(events().find(e => e.event === 'publish:all finished')).toMatchObject({ failed: [stores[0]] })

            const printed = run('publish-log.mjs')
            expect(printed.code).toBe(0)
            expect(printed.out).toMatch(/when\s+version\s+store\s+event\s+commit\s+detail/)
            expect(printed.out).toContain('publish:all finished')
            if (listing.length) expect(printed.out).toMatch(/forms saved .*Description/)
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
            // publish:all tells you to run publish:release when the release has to wait, and
            // publish:login when it can't fill in a store's forms
            const told = ['publish:release', 'publish:dry', ...(listing.length ? ['publish:login', 'publish:forms'] : [])]
            for (const script of [...stores.map(store => BUILD[store]), ...checks.map(check => check.script), ...told]) {
                expect(scripts, `package.json has no "${script}" script`).toHaveProperty([script])
            }
            expect(scripts['publish:dry']).toMatch(/publish-all\.mjs --dry-run$/)
        })

        it("names listing pictures the stores take", () => {
            expect(pictureProblems(settings.listingPictures || {}, ROOT)).toEqual([])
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
