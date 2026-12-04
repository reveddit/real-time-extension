// Synced from the shared source (see shared.json): change it there, not here.
//
// The version's GitHub release end to end (yarn publish:release, and the last step
// of yarn publish:all), with nothing sent anywhere. Its tests are apart from
// publish.test.mjs, the rest of the publish flow, so vitest runs the two side by
// side. publish-harness.mjs has the scratch repo and the fakes they share.
import { describe, it, expect } from 'vitest'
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
            expect(release.notes).toContain(builtFrom)
            expect(status().release).toMatchObject({ tag: TAG, commit: builtFrom })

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

        it('needs every store to have the version first', SLOW, () => {
            expect(run(`publish-${stores[0]}.mjs`).code).toBe(0)
            const r = run('publish-release.mjs')
            expect(r.code).toBe(1)
            expect(r.out).toContain(`got ${VERSION} yet`)
            expect(r.calls).toEqual([])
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
