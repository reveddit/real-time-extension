// Synced from the shared source (see shared.json): change it there, not here.
//
// A version in review at Chrome or Edge, which take no other until it's over: a
// publish leaves that store out, or cancels an older version's review for this one.
// The stores here are stand-ins (publish-harness.mjs). The shared source also runs
// Edge's cancel, which only its dashboard has, on a copy of that page in a real Chrome.
import { describe, it, expect } from 'vitest'
import path from 'path'
import { CASES, NAMES, SLOW, VERSION, publishCase, tmp } from './publish-harness.mjs'

const OLDER = '1.2.2'
const FLAG = '--cancel-review'

describe.each(CASES.filter(kase => kase.settings.stores.some(store => store !== 'firefox')))('a version in review with $name', kase => {
    const { stores, listing, BUILD, published, events, built, submitted, sorted, setVersion, commitAll, run, runInTerminal } = publishCase(kase)

    const inReview = (at, version = OLDER) => ({ FAKE_IN_REVIEW: JSON.stringify(Object.fromEntries(at.map(store => [store, version]))) })
    const names = at => at.map(store => NAMES[store]).join(', ')
    const canceled = ({ calls }) => calls.filter(line => line.startsWith('cancel ')).map(line => line.slice('cancel '.length))
    const uploaded = ({ calls }) => calls.filter(line => line.startsWith('upload ')).map(line => line.split(' ')[1])
    const others = stores.filter(store => !listing.includes(store))
    const has = store => `${NAMES[store]} has ${OLDER} in review, and won't take ${VERSION} until that's over.`

    describe('yarn publish:all', () => {
        it("leaves out the stores that have one, when nobody's there to ask, and a rerun finishes them", SLOW, () => {
            const r = run('publish-all.mjs', inReview(listing))
            expect(r.code).toBe(1)
            for (const store of listing) {
                expect(r.out).toContain(has(store))
                expect(r.out).toContain(`${NAMES[store]} is left out`)
            }
            expect(canceled(r)).toEqual([])
            expect(uploaded(r)).toEqual([])
            expect(published()).toEqual(others)
            expect(r.out).toContain(`Not published, with another version in review: ${names(listing)}`)
            expect(r.out).toMatch(/To finish, run .*yarn publish:all.* again once that's over, or with .*--cancel-review/)
            expect(r.out).not.toContain('✖')
            const finished = events().find(e => e.event === 'publish:all finished')
            expect(finished).toMatchObject({ published: others, waiting: listing })
            expect(finished).not.toHaveProperty('failed')
            expect(run('publish-log.mjs').out).toContain(`another version in review: ${listing.join(', ')}`)

            // With no store left to publish to, it stops before the checks
            const only = run('publish-all.mjs', inReview(listing))
            expect(only.code).toBe(1)
            expect(only.out).toContain(`Nothing was published to ${names(listing).replace(', ', ' or ')}.`)
            expect(only.calls.some(line => line.startsWith('yarn'))).toBe(false)
            expect(events().at(-1)).toMatchObject({ event: 'publish:all stopped', reason: 'another version is in review' })

            const over = run('publish-all.mjs')
            expect(over.code).toBe(0)
            expect(built(over.calls)).toEqual(listing)
            expect(published()).toEqual(sorted(stores))
        })

        it(`cancels them with ${FLAG}, each once its package is built and before the upload`, SLOW, () => {
            const r = run('publish-all.mjs', inReview(listing), [FLAG])
            expect(r.code).toBe(0)
            expect(canceled(r)).toEqual(listing)
            for (const store of listing) {
                const at = start => r.calls.findIndex(line => line.startsWith(start))
                expect(at(`yarn ${BUILD[store]}`)).toBeLessThan(at(`cancel ${store}`))
                expect(at(`cancel ${store}`)).toBeLessThan(at(`upload ${store}`))
                expect(r.out).toContain(`✔ ${NAMES[store]}'s review of ${OLDER} is canceled`)
            }
            expect(published()).toEqual(sorted(stores))
            expect(events().filter(e => e.event === 'review canceled')).toMatchObject(listing.map(store => ({ store, note: `of ${OLDER}` })))
            expect(run('publish-log.mjs').out).toMatch(/review canceled .* of 1\.2\.2/)
        })

        it('asks about each at a terminal, and cancels one only on a yes', SLOW, async () => {
            const r = await runInTerminal('publish-all.mjs', inReview(listing), ['y', ...listing.slice(1).map(() => '')])
            expect(r.prompts).toBe(listing.length)
            expect(r.out).toContain(`Cancel that review, so ${VERSION} takes its place? (y/N)`)
            expect(canceled(r)).toEqual([listing[0]])
            expect(published()).toEqual(sorted([listing[0], ...others]))
            expect(r.code).toBe(listing.length > 1 ? 1 : 0)
        })

        it("never cancels a review of this version, or a newer one", SLOW, () => {
            for (const version of [VERSION, '1.2.10']) {
                const r = run('publish-all.mjs', inReview(listing, version), [FLAG])
                expect(r.code).toBe(1)
                expect(canceled(r)).toEqual([])
                for (const store of listing) expect(r.out).toContain(`${NAMES[store]} has ${version} in review. Only an older version's review gets canceled.`)
                expect(r.out).toContain(`Not published: ${names(listing)}`)
            }
            // Nor does it ask to
            const asked = run('publish-all.mjs', inReview(listing, VERSION))
            expect(asked.out).not.toContain('is left out')
        })

        it('uploads nothing to a store that keeps its review', SLOW, () => {
            const r = run('publish-all.mjs', { ...inReview(listing), FAKE_CANCEL: 'refused' }, [FLAG])
            expect(r.code).toBe(1)
            expect(uploaded(r)).toEqual([])
            for (const store of listing) expect(r.out).toContain(`${NAMES[store]}'s review of ${OLDER} wasn't canceled: `)
            expect(r.out).toContain('Nothing was uploaded.')
            expect(published()).toEqual(others)
            expect(events().filter(e => e.event === 'failed').map(e => e.reason)).toEqual(listing.map(() => 'review not canceled'))
        })

        it('says that nothing is in review there when a store fails after the cancel', SLOW, () => {
            const refuses = { FAKE_CHROME_UPLOAD: '503', FAKE_EDGE: 'refuse-package' }
            const r = run('publish-all.mjs', { ...inReview(listing), ...refuses }, [FLAG])
            expect(r.code).toBe(1)
            for (const store of listing) expect(r.out).toContain(`${NAMES[store]} has no version in review now: ${OLDER} was canceled, and ${VERSION} isn't there yet.`)
            // Not once it's there
            const again = run('publish-all.mjs')
            expect(again.code).toBe(0)
            expect(again.out).not.toContain('has no version in review now')
        })

        it('with --dry-run says what a publish would do about them, and changes nothing', SLOW, () => {
            const left = run('publish-all.mjs', inReview(listing), ['--dry-run'])
            expect(left.code).toBe(1)
            for (const store of listing) {
                expect(left.out).toContain(`A publish would stop here: ${NAMES[store]} has ${OLDER} in review, and won't take another until that's over. With --cancel-review, a publish cancels it.`)
            }
            expect(left.out).toContain(`A publish would stop, or wait for you, at ${names(listing)} (see above).`)
            const cancels = run('publish-all.mjs', inReview(listing), ['--dry-run', FLAG])
            expect(cancels.code).toBe(0)
            for (const store of listing) expect(cancels.out).toContain(`${NAMES[store]} has ${OLDER} in review, and a publish would cancel that first.`)
            for (const r of [left, cancels]) {
                expect(canceled(r)).toEqual([])
                expect(uploaded(r)).toEqual([])
                expect(submitted(r.calls)).toBe(false)
            }
            expect(events()).toEqual([])
        })
    })

    describe.each(listing)("a store's own script (%s)", store => {
        const script = `publish-${store}.mjs`

        it("stops before the build when nobody's there to ask, or you say no", SLOW, async () => {
            const away = run(script, inReview([store]))
            const no = await runInTerminal(script, inReview([store]), [''])
            expect(no.prompts).toBe(1)
            for (const r of [away, no]) {
                expect(r.code).toBe(1)
                expect(r.out).toContain(has(store))
                expect(r.out).toMatch(/Run this again once that's over, or with .*--cancel-review.* to cancel it\./)
                expect(r.calls.some(line => line.startsWith('yarn'))).toBe(false)
                expect(canceled(r)).toEqual([])
            }
            expect(events().at(-1)).toMatchObject({ store, event: 'failed', reason: 'another version is in review' })
        })

        it(`cancels it on your yes, or with ${FLAG}, then publishes`, SLOW, async () => {
            const yes = await runInTerminal(script, inReview([store]), ['y'])
            expect(yes.code).toBe(0)
            expect(canceled(yes)).toEqual([store])
            expect(published()).toEqual([store])

            setVersion('1.2.4')
            commitAll('the next version')
            const flag = run(script, inReview([store], VERSION), [FLAG])
            expect(flag.code).toBe(0)
            expect(canceled(flag)).toEqual([store])
            expect(uploaded(flag)).toEqual([store])

            // With nothing in review, the flag does nothing
            setVersion('1.2.5')
            commitAll('and the next')
            const none = run(script, {}, [FLAG])
            expect(none.code).toBe(0)
            expect(canceled(none)).toEqual([])
        })

        it("goes on when it can't tell, as the store will", SLOW, () => {
            const blind = {
                chrome: [{ FAKE_CHROME_STATUS: '503' }],
                edge: [{ FAKE_DASHBOARD: 'no-cards@edge' }, { FAKE_DASHBOARD: 'no-overview@edge' }],
            }
            for (const extra of blind[store]) {
                for (const args of [[], [FLAG]]) {
                    const r = run(script, { ...inReview([store]), ...extra }, args)
                    // Edge names what's in the way at the submit, and Google doesn't
                    expect(r.code).toBe(store === 'edge' ? 2 : 1)
                    expect(r.out).toContain(`Can't tell whether ${NAMES[store]} has a version in review`)
                    expect(uploaded(r)).toEqual([store])
                    expect(canceled(r)).toEqual([])
                    if (store === 'edge') expect(r.out).toMatch(/InProgressSubmission[^]*Another version is in review there\. Run this again once that's over, or with .*--cancel-review/)
                }
            }
            if (store !== 'edge') return
            const dry = run(script, blind.edge[0], ['--dry-run'])
            expect(dry.code).toBe(0)
            expect(dry.out).toContain("didn't show whether a version is in review")
            // Edge's API doesn't tell, so without the publishing Chrome nothing does
            const none = run(script, { PUBLISH_CHROME_PROFILE: path.join(tmp, 'none') })
            expect(none.out).toContain("Can't tell whether Edge has a version in review")
        })
    })

    it('says a store with this very version in review takes no other, which stops no publish', SLOW, () => {
        for (const store of listing) {
            expect(run(`publish-${store}.mjs`).code).toBe(0)
            const has = run(`publish-${store}.mjs`, inReview([store], VERSION), ['--dry-run'])
            expect(has.code).toBe(0)
            expect(has.out).toContain(`⚠ ${NAMES[store]} has ${VERSION} in review, and won't take another until that's over.`)
            expect(has.out).not.toContain(FLAG)
        }
        if (listing.includes('chrome')) expect(run('publish-chrome.mjs', inReview(['chrome']), ['--dry-run']).out).toContain(`Google takes the keys (live 1.2.1, in review ${OLDER})`)
        expect(run('publish-firefox.mjs', {}, [FLAG]).out).toContain(`This doesn't take ${FLAG}`)
    })
})
