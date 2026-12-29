// Synced from the shared source (see shared.json): change it there, not here.
//
// The version's GitHub release end to end (yarn publish:release, and the last step
// of yarn publish:all), with nothing sent anywhere. Its tests are apart from
// publish.test.mjs, the rest of the publish flow, so vitest runs the two side by
// side. publish-harness.mjs has the scratch repo and the fakes they share.
import { beforeEach, describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { RELEASE_FILES } from '../settings.mjs'
import { CASES, NAMES, SLOW, VERSION, XPI, publishCase, remote, repo, sha256, tmp } from './publish-harness.mjs'

describe.each(CASES)('publishing with $name', kase => {
    const {
        settings, stores, FAIL, ORIGIN, write, exists, gitIn, git, commitAll, status, published, events, built, sorted, run,
    } = publishCase(kase)

    describe('the GitHub release', () => {
        const TAG = `v${VERSION}`
        const gh = () => JSON.parse(fs.readFileSync(path.join(tmp, 'gh.json'), 'utf8'))
        const ghWrites = lines => lines.filter(line => /^gh release (create|upload|edit) /.test(line))
        const zipStores = stores.filter(store => store !== 'firefox')
        const kept = store => path.join('release-files', VERSION, RELEASE_FILES[store])
        const short = sha => sha.slice(0, 7)
        // The commit GitHub's main is at
        const githubMain = () => gitIn(remote, 'rev-parse', 'refs/heads/main')

        it('is made once every store has the version, with the packages they got, at the commit they got', SLOW, () => {
            const builtFrom = git('rev-parse', 'HEAD')
            const first = run('publish-all.mjs', FAIL[stores[0]])
            expect(ghWrites(first.calls)).toEqual([])
            const uploaded = Object.fromEntries(first.calls.filter(l => l.startsWith('upload ')).map(l => l.split(' ').slice(1)))

            const r = run('publish-all.mjs')
            expect(r.code).toBe(0)
            for (const line of r.calls.filter(l => l.startsWith('upload '))) uploaded[line.split(' ')[1]] = line.split(' ')[2]
            // Made as a draft, checked, then published
            const writes = ghWrites(r.calls)
            expect(writes[0]).toMatch(new RegExp(`^gh release create ${TAG} .*--draft --target ${builtFrom}`))
            expect(writes.at(-1)).toMatch(new RegExp(`^gh release edit ${TAG} .*--draft=false .*--latest=true`))
            const [release] = gh().releases
            expect(gh().releases).toHaveLength(1)
            expect(release).toMatchObject({ tag: TAG, draft: false, target: builtFrom, title: VERSION })
            expect(gh().tags[TAG]).toBe(builtFrom)
            expect(release.assets.map(a => a.name).sort()).toEqual(stores.map(s => RELEASE_FILES[s]).sort())
            // The same bytes each store took, and the file Mozilla signed
            const digest = file => release.assets.find(a => a.name === file).digest
            for (const store of zipStores) expect(digest(RELEASE_FILES[store])).toBe(`sha256:${uploaded[store]}`)
            if (stores.includes('firefox')) expect(digest('firefox.xpi')).toBe(`sha256:${sha256(XPI)}`)
            // Only the store that was missing built: the release rebuilt nothing
            expect(built(r.calls)).toEqual([stores[0]])
            expect(release.notes).toContain(`A note for ${VERSION}.`)
            expect(release.notes).toContain(`The files the stores got, built from ${builtFrom}.`)
            expect(status().release).toMatchObject({ tag: TAG, commit: builtFrom })
            expect(status().release).not.toHaveProperty('without')

            const again = run('publish-release.mjs')
            expect(again.code).toBe(0)
            expect(again.out).toContain(`${VERSION} is already released`)
            expect(again.calls).toEqual([])
        })

        describe("when GitHub's main doesn't have the commit the stores got", () => {
            // Two commits GitHub doesn't have: the stores get the second
            const commitTwo = () => {
                for (const n of [2, 3]) {
                    write('src/main.ts', `export const main = ${n}\n`)
                    commitAll(`main ${n}`)
                }
                return git('rev-parse', 'HEAD')
            }
            // The release stopped with the message it gave before it pushed, and why it didn't push
            const leftToYou = (r, builtFrom, why) => {
                expect(r.out).toContain(`${short(builtFrom)}, the commit the stores got, isn't on GitHub's main yet. It wasn't pushed: ${why}.`)
                expect(r.out).toContain('Push it, then run')
                expect(ghWrites(r.calls)).toEqual([])
                expect(events().some(e => e.event === 'pushed')).toBe(false)
                expect(events().at(-1)).toMatchObject({ store: 'github', event: 'failed', reason: `commit not on GitHub: ${why}` })
            }

            it('publish:all pushes it there, saying what it pushes, then makes the release', SLOW, () => {
                const builtFrom = commitTwo()
                const r = run('publish-all.mjs')
                expect(r.code).toBe(0)
                expect(r.out).toContain(`Pushing ${short(builtFrom)}, the commit the stores got, to GitHub's main: 2 commits GitHub doesn't have yet.`)
                expect(githubMain()).toBe(builtFrom)
                expect(gh().releases[0]).toMatchObject({ tag: TAG, draft: false, target: builtFrom })
                const github = events().filter(e => e.store === 'github')
                expect(github.map(e => e.event)).toEqual(['started', 'pushed', 'released'])
                expect(github[1]).toMatchObject({ commit: short(builtFrom), branch: 'main', commits: 2 })
                expect(run('publish-log.mjs').out).toContain('2 commits to main')
            })

            // One check fails at each step while the others pass, so each step shows
            // that check alone keeping the commit off GitHub
            it("leaves the push to you while your main lacks it, origin is another repo, it wouldn't fast-forward or GitHub refuses it, then pushes that commit alone", SLOW, () => {
                const start = githubMain()
                git('checkout', '-q', '-b', 'side')
                const builtFrom = commitTwo()
                const first = run('publish-all.mjs')
                expect(first.code).toBe(0)
                expect(published()).toEqual(sorted(stores))
                leftToYou(first, builtFrom, "your main doesn't have it")
                git('checkout', '-q', 'main')
                git('merge', '-q', '--ff-only', 'side')

                // origin is another repo, which a push would reach here too
                const elsewhere = 'git@github.invalid:someone/else.git'
                git('remote', 'set-url', 'origin', elsewhere)
                git('config', '--add', `url.${remote}.insteadOf`, elsewhere)
                const notOrigin = run('publish-release.mjs')
                expect(notOrigin.code).toBe(1)
                leftToYou(notOrigin, builtFrom, `origin here isn't ${settings.githubRelease}`)
                git('remote', 'set-url', 'origin', ORIGIN)

                // GitHub's main has a commit pushed from another clone
                const other = path.join(tmp, 'other')
                gitIn(tmp, 'clone', '-q', remote, other)
                fs.writeFileSync(path.join(other, 'elsewhere.txt'), 'pushed from another clone\n')
                gitIn(other, 'add', '-A')
                gitIn(other, 'commit', '-qm', 'elsewhere')
                gitIn(other, 'push', '-q', 'origin', 'main')
                const theirs = githubMain()
                const diverged = run('publish-release.mjs')
                expect(diverged.code).toBe(1)
                leftToYou(diverged, builtFrom, "GitHub's main has commits it doesn't build on, so pushing it wouldn't be a fast-forward")
                expect(githubMain()).toBe(theirs)
                gitIn(remote, 'update-ref', 'refs/heads/main', start)

                // GitHub refuses the push, as its branch protection would
                const hook = path.join(remote, 'hooks', 'pre-receive')
                fs.mkdirSync(path.dirname(hook), { recursive: true })
                fs.writeFileSync(hook, '#!/bin/sh\necho "main is protected" >&2\nexit 1\n', { mode: 0o755 })
                gitIn(remote, 'config', 'core.hooksPath', path.dirname(hook))
                const refused = run('publish-release.mjs')
                expect(refused.code).toBe(1)
                expect(refused.out).toContain(`Pushing ${short(builtFrom)}`)
                expect(refused.out).toContain('main is protected')
                expect(refused.out).toContain("It wasn't pushed: the push failed")
                expect(ghWrites(refused.calls)).toEqual([])
                expect(events().at(-1)).toMatchObject({ store: 'github', event: 'failed', reason: 'push failed' })
                fs.rmSync(hook)
                expect(githubMain()).toBe(start)
                expect(events().some(e => e.event === 'pushed')).toBe(false)

                // Then yarn publish:release pushes that commit, not your main's later one
                write('NOTES.md', 'a later commit\n')
                commitAll('later')
                const later = run('publish-release.mjs')
                expect(later.code).toBe(0)
                expect(later.out).toContain(`Pushing ${short(builtFrom)}, the commit the stores got, to GitHub's main: 2 commits GitHub doesn't have yet.`)
                expect(githubMain()).toBe(builtFrom)
                expect(gh().releases[0]).toMatchObject({ tag: TAG, draft: false, target: builtFrom })
                expect(events().filter(e => e.store === 'github').slice(-3).map(e => e.event)).toEqual(['started', 'pushed', 'released'])
            })
        })

        it("pushes nothing when GitHub's main has the commit, though GitHub's compare API errs", SLOW, () => {
            const r = run('publish-all.mjs', { FAKE_GH_FAIL: 'compare' })
            expect(r.code).toBe(0)
            expect(r.out).not.toContain('Pushing')
            expect(events().some(e => e.event === 'pushed')).toBe(false)
            expect(gh().releases[0]).toMatchObject({ tag: TAG, draft: false })
        })

        // The same for any stores, so one case has them
        describe.runIf(kase === CASES[0])('with the shared source beside the repo', () => {
            const FILE = 'scripts/shared.txt'
            const source = () => path.join(tmp, 'shared-source')
            const sourceRemote = () => path.join(tmp, 'shared-source.git')
            const sharedMain = () => gitIn(sourceRemote(), 'rev-parse', 'refs/heads/main')
            // A commit there of the one file this repo takes, or of another module's
            const share = (text, module = 'core') => {
                const file = path.join(source(), 'modules', module, 'files', FILE)
                fs.mkdirSync(path.dirname(file), { recursive: true })
                fs.writeFileSync(file, text)
                gitIn(source(), 'add', '-A')
                gitIn(source(), 'commit', '-qm', `${module}: ${text}`)
                return gitIn(source(), 'rev-parse', 'HEAD')
            }
            // What a sync writes here, committed
            const take = text => {
                write(FILE, text)
                write('shared.lock.json', JSON.stringify({ modules: { core: { [FILE]: sha256(text) } } }))
                commitAll(`Sync ${text}`)
                return git('rev-parse', 'HEAD')
            }

            beforeEach(() => {
                fs.mkdirSync(source())
                gitIn(source(), 'init', '-q', '--template=', '--initial-branch=main')
                fs.writeFileSync(path.join(source(), 'targets.json'), JSON.stringify({ targets: ['../another', '../repo'] }))
                // Other projects', found first
                for (const [name, targets] of [['a-project', 'all'], ['b-project', ['../another']]]) {
                    fs.mkdirSync(path.join(tmp, name))
                    fs.writeFileSync(path.join(tmp, name, 'targets.json'), JSON.stringify({ targets }))
                }
                share('one')
                gitIn(tmp, 'clone', '-q', '--bare', '--template=', source(), sourceRemote())
                gitIn(source(), 'remote', 'add', 'origin', sourceRemote())
            })

            it('pushes its commits up to the one this version has the files of, and no later one', SLOW, () => {
                share('two')
                const three = share('three')
                const builtFrom = take('three')
                share('elsewhere', 'reports')
                share('four')
                const r = run('publish-all.mjs')
                expect(r.code).toBe(0)
                expect(r.out).toContain(`Pushing ${short(three)}, which this version's shared files come from, to shared-source's main on GitHub: 2 commits GitHub doesn't have yet.`)
                expect(sharedMain()).toBe(three)
                expect(gh().releases[0]).toMatchObject({ tag: TAG, draft: false, target: builtFrom })
                expect(events().filter(e => e.event === 'pushed')).toMatchObject([
                    { commit: short(builtFrom), branch: 'main', commits: 1 },
                    { commit: short(three), branch: "shared-source's main", commits: 2 },
                ])
                expect(run('publish-log.mjs').out).toContain("2 commits to shared-source's main")
            })

            it("goes on with the release when it can't read which files are shared", SLOW, () => {
                write('shared.lock.json', '')
                commitAll('no lock')
                const r = run('publish-all.mjs')
                expect(r.out).toContain("Couldn't tell which of the shared source's commits this version has")
                expect(gh().releases[0]).toMatchObject({ tag: TAG, draft: false })
            })

            it("goes on with the release when it can't push them, and says why", SLOW, () => {
                take('two')
                // The release waits: GitHub doesn't answer
                expect(run('publish-all.mjs', { FAKE_GH_DOWN: '1' }).code).toBe(0)
                const start = sharedMain()
                const dry = () => {
                    const r = run('publish-release.mjs', {}, ['--dry-run'])
                    expect(r.code).toBe(0)
                    expect(sharedMain()).toBe(start)
                    return r.out
                }
                const kept = why => `shared-source's commits for this version weren't pushed: ${why}. The release goes on`
                expect(dry()).toContain(kept("its main here has no commit with this version's shared files"))

                const two = share('two')
                expect(dry()).toContain(`would push ${short(two)}, which this version's shared files come from, to shared-source's main on GitHub: 1 commit GitHub doesn't have yet`)

                gitIn(source(), 'remote', 'set-url', 'origin', path.join(tmp, 'gone.git'))
                expect(dry()).toContain(kept("git couldn't read its repository on GitHub"))
                gitIn(source(), 'remote', 'set-url', 'origin', sourceRemote())

                // GitHub's main has a commit pushed from another computer's clone
                const other = path.join(tmp, 'elsewhere', 'shared-source')
                gitIn(tmp, 'clone', '-q', sourceRemote(), other)
                gitIn(other, 'commit', '-q', '--allow-empty', '-m', 'elsewhere')
                gitIn(other, 'push', '-q', 'origin', 'main')
                const diverged = run('publish-release.mjs', {}, ['--dry-run'])
                expect(diverged.out).toContain(kept("shared-source's main on GitHub has commits it doesn't build on, so pushing it wouldn't be a fast-forward"))
                // There already, and then under another clone's commit
                gitIn(sourceRemote(), 'fetch', '-q', source(), '+main:main')
                expect(run('publish-release.mjs', {}, ['--dry-run']).out).not.toContain('shared-source')
                gitIn(other, 'fetch', '-q')
                gitIn(other, 'reset', '-q', '--hard', 'origin/main')
                gitIn(other, 'commit', '-q', '--allow-empty', '-m', 'elsewhere again')
                gitIn(other, 'push', '-q', 'origin', 'main')
                expect(run('publish-release.mjs', {}, ['--dry-run']).out).not.toContain('shared-source')
                gitIn(sourceRemote(), 'update-ref', 'refs/heads/main', start)

                const hook = path.join(sourceRemote(), 'hooks', 'pre-receive')
                fs.mkdirSync(path.dirname(hook), { recursive: true })
                fs.writeFileSync(hook, '#!/bin/sh\necho "main is protected" >&2\nexit 1\n', { mode: 0o755 })
                gitIn(sourceRemote(), 'config', 'core.hooksPath', path.dirname(hook))
                const refused = run('publish-release.mjs')
                expect(refused.code).toBe(0)
                expect(refused.out).toContain('main is protected')
                expect(refused.out).toContain(kept('the push failed (git says why above)'))
                expect(sharedMain()).toBe(start)
                expect(gh().releases[0]).toMatchObject({ tag: TAG, draft: false })
            })
        })

        it('needs every store to have the version first', SLOW, () => {
            expect(run(`publish-${stores[0]}.mjs`).code).toBe(0)
            const r = run('publish-release.mjs')
            expect(r.code).toBe(1)
            expect(r.out).toContain(`got ${VERSION} yet`)
            expect(r.calls).toEqual([])
        })

        // Chrome or Edge, with nothing against the package
        describe.runIf(stores.includes('firefox') && zipStores.length)('with a store stuck', () => {
            const inReview = { FAKE_IN_REVIEW: JSON.stringify(Object.fromEntries(zipStores.map(store => [store, '1.2.2']))) }
            const named = (at, word) => at.map(store => NAMES[store]).join(` ${word} `)
            const command = at => ['yarn publish:release', ...at.map(store => `--without-${store}`)].join(' ')
            // The release has every file, the ones for these stores built from the same code
            const releasedWithout = (at, builtFrom = git('rev-parse', 'HEAD')) => {
                const [release] = gh().releases
                expect(release).toMatchObject({ tag: TAG, draft: false, latest: true, target: builtFrom })
                expect(release.assets.map(a => a.name).sort()).toEqual(stores.map(s => RELEASE_FILES[s]).sort())
                expect(release.notes).toContain(`The files for each browser, built from ${builtFrom}.`)
                expect(status().release).toMatchObject({ tag: TAG, commit: builtFrom, without: at })
                expect(events().at(-1)).toMatchObject({ store: 'github', event: 'released', without: at })
            }

            it('is made without it, and stays as it is once that store has the version', SLOW, () => {
                const r = run('publish-all.mjs', inReview)
                expect(r.code).toBe(1)
                expect(published()).toEqual(['firefox'])
                expect(built(r.calls)).toEqual(['firefox', ...zipStores])
                for (const store of zipStores) expect(r.out).toContain(`${NAMES[store]} hasn't got ${VERSION}, so its package is built from the same code`)
                expect(r.out).toContain(`✔ Released ${TAG} without ${named(zipStores, 'and')}`)
                expect(r.out).not.toContain('The GitHub release waits')
                releasedWithout(zipStores)
                expect(run('publish-log.mjs').out).toContain(`without ${zipStores.join(', ')}`)

                // By hand, while that store still lacks it
                const again = run('publish-release.mjs')
                expect(again.out).toContain(`${VERSION} is already released`)
                expect(again).toMatchObject({ code: 0, calls: [] })

                const before = gh()
                const over = run('publish-all.mjs')
                expect(over.code).toBe(0)
                expect(published()).toEqual(sorted(stores))
                expect(over.calls.filter(line => line.startsWith('gh '))).toEqual([])
                expect(gh()).toEqual(before)
            })

            const WAYS = [
                ['whose review of an older version stays, though canceled', zipStores, { ...inReview, FAKE_CANCEL: 'refused' }, ['--cancel-review']],
                ["that doesn't get done with the package", ['chrome'], { FAKE_CHROME: 'stuck', CHROME_POLL_TIMEOUT_MS: '60' }],
                ["that doesn't get done with the package", ['edge'], { FAKE_EDGE: 'slow-package' }],
                ["that doesn't get done with the submission", ['edge'], { FAKE_EDGE: 'slow' }],
                ['that has another submission in review', ['edge'], { FAKE_EDGE: 'refuse-submit' }],
            ]
            const ways = WAYS.filter(([, at]) => at.every(store => stores.includes(store))).map(([way, at, ...rest]) => [`${named(at, 'and')}, ${way}`, at, ...rest])
            it.each(ways)('is made without %s', SLOW, (_, at, extra, args = []) => {
                expect(run('publish-all.mjs', extra, args).code).toBe(1)
                expect(published()).toEqual(sorted(stores.filter(store => !at.includes(store))))
                releasedWithout(at)
            })

            const HOLDS = [
                ['chrome', 'refuses the package', { FAKE_CHROME_UPLOAD: '400' }],
                ['chrome', "doesn't take the submission", { FAKE_CHROME: 'fail' }],
                ['edge', 'refuses the package', { FAKE_EDGE: 'refuse-package' }],
                ['edge', 'no longer takes the key', { FAKE_EDGE: 'unauthorized' }],
                ['firefox', "doesn't answer", { FAKE_AMO: 'fail' }],
            ]
            const holds = HOLDS.filter(([store]) => stores.includes(store)).map(([store, how, extra]) => [NAMES[store], how, store, extra])
            it.each(holds)('waits for %s when it %s, whichever store is stuck', SLOW, (name, _, store, extra) => {
                const stuck = zipStores.filter(other => other !== store).map(other => [other, '1.2.2'])
                const r = run('publish-all.mjs', { ...extra, FAKE_IN_REVIEW: JSON.stringify(Object.fromEntries(stuck)) })
                expect(r.code).toBe(1)
                expect(r.out).toContain(`The GitHub release waits for ${name}.`)
                expect(r.calls.filter(line => line.startsWith('gh '))).toEqual([])
                expect(status().release).toBeUndefined()
            })

            it('is finished on a rerun, though every store left is stuck', SLOW, () => {
                const first = run('publish-all.mjs', { ...inReview, FAKE_GH_FAIL: 'upload' })
                // Both what the release says and what publish:all says of it name the command
                expect(first.out.split(command(zipStores))).toHaveLength(3)
                expect(gh().releases[0]).toMatchObject({ draft: true, assets: [] })
                expect(status().release).toBeUndefined()

                const again = run('publish-all.mjs', inReview)
                expect(again.code).toBe(1)
                expect(again.out).toContain(`Nothing was published to ${named(zipStores, 'or')}.`)
                // With the packages the first run built
                expect(built(again.calls)).toEqual([])
                expect(gh().releases).toHaveLength(1)
                expect(gh().releases[0]).toMatchObject({ draft: false, latest: true })
                expect(status().release.without).toEqual(zipStores)
            })

            it('is made by hand without a store you name, but never without Firefox or before any store has the version', SLOW, () => {
                const flags = command(zipStores).split(' ').slice(2)
                const none = run('publish-release.mjs', {}, flags)
                expect(none.code).toBe(1)
                const others = stores.slice(0, -1).map(store => NAMES[store]).join(', ')
                expect(none.out).toContain(`${others} and ${NAMES[stores.at(-1)]} haven't got ${VERSION} yet`)
                expect(none.out).not.toContain('--without-')
                expect(none.calls).toEqual([])

                const [store] = zipStores
                expect(run(`publish-${store}.mjs`).code).toBe(0)
                const noFirefox = run('publish-release.mjs', {}, ['--without-firefox'])
                expect(noFirefox.code).toBe(1)
                expect(noFirefox.out).toContain('--without-firefox')
                expect(run('publish-release.mjs').out).not.toContain('--without-')

                expect(run('publish-firefox.mjs').code).toBe(0)
                const rest = zipStores.slice(1)
                if (rest.length) {
                    const refused = run('publish-release.mjs')
                    expect(refused.code).toBe(1)
                    expect(refused.out).toContain(command(rest))
                    expect(refused.calls).toEqual([])
                }
                // One that has the version isn't left out, though you name it
                const r = run('publish-release.mjs', {}, flags)
                expect(r.code).toBe(0)
                expect(built(r.calls)).toEqual(rest)
                if (rest.length) releasedWithout(rest)
                else expect(status().release).not.toHaveProperty('without')
            })
        })

        it.runIf(stores.includes('firefox'))("waits for Mozilla's signature, and leaves the release to a rerun when it doesn't come", SLOW, () => {
            const waits = { RELEASE_AMO_POLL_MS: '20', RELEASE_AMO_WAIT_MS: '150' }
            const unsigned = run('publish-all.mjs', { FAKE_AMO_SIGNED: 'unreviewed', ...waits })
            expect(unsigned.code).toBe(0)
            expect(unsigned.out).toContain("Mozilla hasn't signed")
            expect(ghWrites(unsigned.calls)).toEqual([])

            const later = run('publish-release.mjs', { FAKE_AMO_SIGNED: 'later', ...waits })
            expect(later.code).toBe(0)
            expect(later.out).toContain('Waiting for Mozilla to sign')
            expect(gh().releases[0].draft).toBe(false)
        })

        it.runIf(stores.includes('firefox'))("refuses a signed package that isn't the file AMO describes", SLOW, () => {
            const r = run('publish-all.mjs', { FAKE_AMO_SIGNED: 'badhash' })
            expect(r.out).toContain("doesn't match AMO's hash")
            expect(ghWrites(r.calls)).toEqual([])
            expect(exists(kept('firefox'))).toBe(false)
        })

        it.runIf(zipStores.length)('uses the packages the stores took, and rebuilds one only while the code is the same', SLOW, () => {
            const store = zipStores[0]
            // The release waits: GitHub doesn't answer
            expect(run('publish-all.mjs', { FAKE_GH_DOWN: '1' }).code).toBe(0)
            write(kept(store), 'changed\n')
            const changed = run('publish-release.mjs')
            expect(changed.code).toBe(1)
            expect(changed.out).toContain(`isn't the package ${NAMES[store]} got`)
            expect(ghWrites(changed.calls)).toEqual([])
            // A kept file with no record of what the store took can't be checked
            const unrecorded = status()
            delete unrecorded.uploads[store]
            write('.publish-status.json', JSON.stringify(unrecorded))
            const unchecked = run('publish-release.mjs')
            expect(unchecked.code).toBe(1)
            expect(unchecked.out).toContain(`no record of the package ${NAMES[store]} got`)
            expect(unchecked.out).not.toContain('changed after')

            fs.rmSync(path.join(repo, kept(store)))
            write('src/main.ts', 'export const main = 2\n')
            commitAll('other code')
            const other = run('publish-release.mjs')
            expect(other.code).toBe(1)
            expect(other.out).toContain("can't be rebuilt here")
            expect(built(other.calls)).toEqual([])

            write('src/main.ts', 'export const main = 1\n')
            commitAll('the same code again')
            const rebuilt = run('publish-release.mjs')
            expect(rebuilt.out).not.toContain('failed')
            expect(rebuilt.code).toBe(0)
            expect(built(rebuilt.calls)).toEqual([store])
            const asset = gh().releases[0].assets.find(a => a.name === RELEASE_FILES[store])
            expect(asset.digest).toBe(`sha256:${sha256(fs.readFileSync(path.join(repo, kept(store))))}`)
        })

        it('--dry-run makes every check, says what it would push, and changes nothing on GitHub', SLOW, () => {
            write('src/main.ts', 'export const main = 2\n')
            commitAll('not on GitHub yet')
            const builtFrom = git('rev-parse', 'HEAD')
            const before = githubMain()
            // The release waits: GitHub doesn't answer
            expect(run('publish-all.mjs', { FAKE_GH_DOWN: '1' }).code).toBe(0)
            const dry = run('publish-release.mjs', {}, ['--dry-run'])
            expect(dry.code).toBe(0)
            expect(dry.out).toContain(`would push ${short(builtFrom)}, the commit the stores got, to GitHub's main: 1 commit GitHub doesn't have yet`)
            expect(dry.out).toContain(`would run: git push --no-follow-tags origin ${builtFrom}:refs/heads/main`)
            expect(dry.out).toContain(`${TAG} is ready to release`)
            for (const store of stores) expect(dry.out).toContain(RELEASE_FILES[store])
            expect(dry.out).toContain(`would run: gh release create ${TAG}`)
            expect(ghWrites(dry.calls)).toEqual([])
            expect(githubMain()).toBe(before)
            expect(fs.existsSync(path.join(tmp, 'gh.json'))).toBe(false)
            expect(status().release).toBeUndefined()
            // A dry run logs nothing: the last entry is the run GitHub didn't answer
            expect(events().at(-1)).toMatchObject({ store: 'github', event: 'failed' })
        })

        it('finishes a draft an earlier run left', SLOW, () => {
            expect(run('publish-all.mjs', { FAKE_GH_FAIL: 'upload' }).code).toBe(0)
            expect(gh().releases[0]).toMatchObject({ draft: true, assets: [] })
            const again = run('publish-release.mjs')
            expect(again.code).toBe(0)
            expect(ghWrites(again.calls)[0]).toMatch(new RegExp(`^gh release upload ${TAG} .*--clobber`))
            expect(gh().releases).toHaveLength(1)
            expect(gh().releases[0].draft).toBe(false)
            expect(gh().releases[0].assets).toHaveLength(stores.length)
        })

        it('uses a tag already on GitHub at the commit as it is, naming no target', SLOW, () => {
            const builtFrom = git('rev-parse', 'HEAD')
            fs.writeFileSync(path.join(tmp, 'gh.json'), JSON.stringify({ tags: { [TAG]: builtFrom }, releases: [] }))
            expect(run('publish-all.mjs').code).toBe(0)
            const r = run('publish-release.mjs')
            expect(r.out).toContain('already released')
            expect(gh().releases[0]).toMatchObject({ tag: TAG, draft: false })
            expect(gh().tags[TAG]).toBe(builtFrom)
        })

        it("says how to push the tag when GitHub wants gh's workflow permission, then uses the pushed tag", SLOW, () => {
            const builtFrom = git('rev-parse', 'HEAD')
            const refused = run('publish-all.mjs', { FAKE_GH_FAIL: 'workflow' })
            expect(refused.code).toBe(0)
            expect(refused.out).toContain(`git push origin ${builtFrom}:refs/tags/${TAG}`)
            // Nothing was made on GitHub
            expect(fs.existsSync(path.join(tmp, 'gh.json'))).toBe(false)
            // The push, by hand
            fs.writeFileSync(path.join(tmp, 'gh.json'), JSON.stringify({ tags: { [TAG]: builtFrom }, releases: [] }))
            const r = run('publish-release.mjs', { FAKE_GH_FAIL: 'workflow' })
            expect(r.code).toBe(0)
            expect(ghWrites(r.calls).some(line => line.includes('--target'))).toBe(false)
            expect(gh().releases[0]).toMatchObject({ tag: TAG, draft: false })
        })

        it('stops when GitHub has the tag at another commit', SLOW, () => {
            fs.writeFileSync(path.join(tmp, 'gh.json'), JSON.stringify({ tags: { [TAG]: 'f'.repeat(40) }, releases: [] }))
            const r = run('publish-all.mjs')
            expect(r.out).toContain(`The tag ${TAG} on GitHub is at fffffff`)
            expect(ghWrites(r.calls)).toEqual([])
        })

        it("stops when gh's account can't write to the repo", SLOW, () => {
            const r = run('publish-all.mjs', { FAKE_GH_PERMISSION: 'READ' })
            expect(r.out).toContain("gh's account can't make releases")
            expect(ghWrites(r.calls)).toEqual([])
        })

        it("leaves Latest with a newer version's release", SLOW, () => {
            const newer = { tag: 'v9.9.9', draft: false, target: 'a'.repeat(40), assets: [] }
            fs.writeFileSync(path.join(tmp, 'gh.json'), JSON.stringify({ tags: { 'v9.9.9': newer.target }, releases: [newer] }))
            expect(run('publish-all.mjs').code).toBe(0)
            expect(gh().releases.find(r => r.tag === TAG)).toMatchObject({ draft: false, latest: false })
        })

        it('takes Latest from a newer version pulled back to a pre-release after a store refused it', SLOW, () => {
            const pulled = { tag: 'v9.9.9', draft: false, prerelease: true, target: 'a'.repeat(40), assets: [] }
            fs.writeFileSync(path.join(tmp, 'gh.json'), JSON.stringify({ tags: { 'v9.9.9': pulled.target }, releases: [pulled] }))
            expect(run('publish-all.mjs').code).toBe(0)
            expect(gh().releases.find(r => r.tag === TAG)).toMatchObject({ draft: false, prerelease: false, latest: true })
        })
    })
})
