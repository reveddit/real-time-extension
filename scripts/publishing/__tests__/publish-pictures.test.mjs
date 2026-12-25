// Synced from the shared source (see shared.json): change it there, not here.
//
// The pictures in the stores' listings, which the stores keep apart from the packages:
// a publish puts in the files shared.json names (listingPictures). The stores here are
// stand-ins (publish-harness.mjs). The shared source also runs the dashboards' part on
// copies of their pages in a real Chrome.
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { CASES, NAMES, SLOW, md5, picture, publishCase, repo, sha256, writePng } from './publish-harness.mjs'
import { pixelsOf } from '../pictures.mjs'
import { settingsProblems } from '../settings.mjs'

describe('reading a PNG', () => {
    // Seven pixels by six, see-through ones too, as RGBA
    const [width, height] = [7, 6]
    const pixels = Array.from({ length: width * height }, (_, i) => [(i * 37) % 256, (i * 91) % 256, (i * 5) % 256, [255, 255, 128, 0][i % 4]])
    const rowsOf = (list, toBytes) => Array.from({ length: height }, (_, y) => Buffer.from(list.slice(y * width, (y + 1) * width).flatMap(toBytes)))
    const hashOf = list => `${width}×${height} ${sha256(Buffer.from(list.flatMap(p => (p[3] ? p : [0, 0, 0, 0]))))}`
    const read = png => pixelsOf(writePng({ width, height, ...png }))
    const opaque = list => list.map(([r, g, b]) => [r, g, b, 255])
    const wide = byte => [byte, 7] // 16 bits, of which the upper 8 count
    // Packs numbers of fewer than 8 bits, first ones high
    const packed = (numbers, depth) =>
        Array.from({ length: height }, (_, y) => {
            const bits = numbers.slice(y * width, (y + 1) * width).map(n => n.toString(2).padStart(depth, '0')).join('')
            return Buffer.from(bits.match(/.{1,8}/g).map(byte => parseInt(byte.padEnd(8, '0'), 2)))
        })

    it('finds the same pixels however the file was written', () => {
        const plain = { color: 6, rows: rowsOf(pixels, p => p) }
        expect(read(plain)).toBe(hashOf(pixels))
        for (const filter of [1, 2, 3, 4]) expect(read({ ...plain, filters: [filter] }), `filter ${filter}`).toBe(hashOf(pixels))
        expect(read({ color: 6, depth: 16, rows: rowsOf(pixels, p => p.flatMap(wide)), filters: [0, 1, 2, 3, 4] })).toBe(hashOf(pixels))
        expect(read({ color: 2, rows: rowsOf(pixels, p => p.slice(0, 3)), filters: [4] })).toBe(hashOf(opaque(pixels)))
        expect(read({ color: 2, depth: 16, rows: rowsOf(pixels, p => p.slice(0, 3).flatMap(wide)) })).toBe(hashOf(opaque(pixels)))
        const grays = pixels.map(([gray, , , alpha]) => [gray, gray, gray, alpha])
        expect(read({ color: 4, rows: rowsOf(grays, p => [p[0], p[3]]), filters: [3] })).toBe(hashOf(grays))
        expect(read({ color: 0, rows: rowsOf(grays, p => [p[0]]) })).toBe(hashOf(opaque(grays)))
        for (const depth of [1, 2, 4]) {
            const most = 2 ** depth - 1
            const numbers = pixels.map((_, i) => i % (most + 1))
            const [gray, inPalette] = [numbers.map(n => Array(3).fill((n * 255) / most).concat(255)), numbers.map(n => pixels[n])]
            expect(read({ color: 0, depth, rows: packed(numbers, depth) }), `gray, ${depth} bits`).toBe(hashOf(gray))
            const colors = pixels.slice(0, most + 1)
            const more = [['PLTE', Buffer.from(colors.flatMap(p => p.slice(0, 3)))], ['tRNS', Buffer.from(colors.map(p => p[3]))]]
            expect(read({ color: 3, depth, rows: packed(numbers, depth), more }), `a palette, ${depth} bits`).toBe(hashOf(inPalette))
        }
    })

    it('tells two pictures apart by one pixel, or by their size', () => {
        const other = pixels.with(20, [1, 2, 3, 255])
        expect(read({ color: 6, rows: rowsOf(other, p => p) })).not.toBe(hashOf(pixels))
        expect(pixelsOf(writePng({ width: 2, height: 1, color: 0, rows: [Buffer.of(9, 9)] }))).not.toBe(pixelsOf(writePng({ width: 1, height: 2, color: 0, rows: [Buffer.of(9), Buffer.of(9)] })))
    })

    it("says what it can't read", () => {
        expect(() => pixelsOf(Buffer.from('GIF89a'))).toThrow("isn't a PNG")
        expect(() => read({ color: 6, rows: rowsOf(pixels, p => p), interlaced: 1 })).toThrow('interlaced')
    })
})

const FILES = {
    icon: 'graphics/icon.png',
    logo: 'graphics/logo.png',
    smallTile: 'graphics/small.png',
    largeTile: 'graphics/large.png',
    screenshots: ['graphics/shot-1.png', 'graphics/shot-2.png', 'graphics/shot-3.png'],
}
const KINDS = {
    chrome: ['icon', 'smallTile', 'largeTile', 'screenshots'],
    edge: ['logo', 'smallTile', 'largeTile', 'screenshots'],
    firefox: ['icon', 'screenshots'],
}
const TITLES = { icon: 'icon', logo: 'logo', smallTile: 'small promo tile', largeTile: 'large promo tile', screenshots: 'screenshots' }
const titles = store => KINDS[store].map(kind => TITLES[kind]).join(', ')

it('the setting names a file for each kind of picture, and a list for screenshots', () => {
    const problemsOf = listingPictures =>
        settingsProblems({ stores: ['chrome'], showsReleaseNotes: true, versionLine: 'version', githubRelease: 'owner/name', notBuildInputs: [], listingPictures })
    expect(problemsOf(FILES)).toEqual([])
    expect(problemsOf({})).toEqual([])
    for (const wrong of [[], 'icon.png', { favicon: 'icon.png' }, { icon: ['icon.png'] }, { icon: '' }, { screenshots: 'one.png' }, { screenshots: [] }, { screenshots: Array(6).fill('one.png') }]) {
        expect(problemsOf(wrong), JSON.stringify(wrong)).toEqual([expect.stringMatching(/^listingPictures must map/)])
    }
})

// Each case with all of them, in a folder that isn't the extension's code
const pictured = kase => ({
    ...kase,
    settings: { ...kase.settings, listingPictures: FILES, notBuildInputs: [...new Set([...kase.settings.notBuildInputs, 'graphics'])] },
})

describe.each(CASES.map(pictured))("the listings' pictures with $name", kase => {
    const { settings, stores, listing, write, git, commitAll, shown, setShown, published, events, submitted, run, runInTerminal } = publishCase(kase)

    const inFiles = store => Object.fromEntries(KINDS[store].map(kind => [kind, [FILES[kind]].flat().map(file => md5(fs.readFileSync(path.join(repo, file))))]))
    // A store that has the first screenshot, two others after it, and another of the rest.
    // One was put in by hand, as a JPEG.
    const other = (kind, name) => ({ name, bytes: picture(kind, name) })
    const jpeg = { name: 'old-2.jpg', bytes: Buffer.from('ffd8ffe000104a464946', 'hex') }
    const outdated = store =>
        setShown(store, {
            ...Object.fromEntries(KINDS[store].map(kind => [kind, [other(kind, 'old.png')]])),
            screenshots: [other('screenshots', FILES.screenshots[0]), jpeg, other('screenshots', 'old-3.png')],
        })
    const putIn = ({ calls }, store) => calls.filter(line => line.startsWith(`picture ${store} `)).map(line => line.split(' ')[2])

    it("go in before each submission, only the ones that aren't there, and the log says which", SLOW, () => {
        for (const store of stores) outdated(store)
        // Edge knows a picture by the name of its file
        const [first] = FILES.screenshots
        if (stores.includes('edge')) setShown('edge', { screenshots: [{ name: `shot-1.${md5(picture('screenshots', first)).slice(0, 8)}.png`, bytes: picture('screenshots', first) }, other('screenshots', 'old.png')] })
        const r = run('publish-all.mjs')
        expect(r.code, r.out).toBe(0)
        for (const store of stores) expect(shown(store), store).toEqual(inFiles(store))
        for (const store of listing) {
            expect(putIn(r, store)).toEqual([...KINDS[store].slice(0, 3), 'screenshots', 'screenshots'])
            const last = r.calls.findLastIndex(line => line.startsWith(`picture ${store} `))
            expect(last).toBeLessThan(r.calls.findIndex(line => line.startsWith('fetch POST') && line.endsWith({ chrome: ':publish', edge: '/submissions' }[store])))
            expect(r.out).toContain(`✔ Put in and saved: ${titles(store)}`)
        }
        if (stores.includes('firefox')) expect(putIn(r, 'firefox')).toEqual(['icon', 'image', 'image'])
        expect(events().filter(e => e.event === 'pictures saved')).toMatchObject(listing.map(store => ({ store, note: titles(store) })))
        if (listing.length) expect(run('publish-log.mjs').out).toMatch(/pictures saved .*large promo tile, screenshots/)

        // Then they're all as in the files
        for (const store of stores) {
            const again = run(`publish-${store}.mjs`)
            expect(again.code, again.out).toBe(0)
            expect(putIn(again, store)).toEqual([])
            if (store !== 'firefox') expect(again.out).toContain("The listing already has the files' pictures")
        }
    })

    it("leaves a picture shared.json doesn't name as the store has it", SLOW, () => {
        for (const store of stores) outdated(store)
        write('shared.json', JSON.stringify({ modules: { publish: { ...settings, listingPictures: { smallTile: FILES.smallTile, icon: FILES.icon } } } }))
        commitAll('name two')
        const before = Object.fromEntries(stores.map(store => [store, shown(store)]))
        expect(run('publish-all.mjs').code).toBe(0)
        for (const store of stores) {
            const { icon, smallTile } = inFiles(store)
            expect(shown(store)).toEqual({ ...before[store], ...(icon && { icon }), ...(smallTile && { smallTile }) })
        }
    })

    it('stops before anything runs when a file is missing or not one the stores take', SLOW, () => {
        git('rm', '-q', FILES.icon)
        write(FILES.smallTile, picture('smallTile', 'small', [441, 280]))
        write(FILES.screenshots[1], 'not a picture')
        commitAll('spoil three')
        for (const script of ['publish-all.mjs', ...stores.map(store => `publish-${store}.mjs`), ...(listing.length ? ['publish-forms.mjs'] : [])]) {
            const r = run(script)
            expect(r.code).toBe(1)
            expect(r.out).toContain("graphics/icon.png, the listing's icon, isn't there.")
            expect(r.out).toContain("graphics/small.png, the listing's small promo tile, is 441×280 pixels, and the stores take 440×280.")
            expect(r.out).toContain("graphics/shot-2.png, the listing's screenshots, isn't a PNG.")
            expect(r.calls).toEqual([])
        }
    })

    it.each(listing)("stops before %s's submission when they don't go in, or waits at a terminal while you put them there", SLOW, async store => {
        outdated(store)
        const says = { 'no-pictures': "didn't show its listing's pictures", 'no-chooser': "didn't ask for a file for the listing's", 'forgets-pictures': `didn't keep the pictures: ${titles(store)}` }
        for (const [mode, why] of Object.entries(says)) {
            const r = run(`publish-${store}.mjs`, { FAKE_DASHBOARD: `${mode}@${store}` })
            expect(r.code, mode).toBe(1)
            expect(r.out).toContain(why)
            expect(r.out).toContain('Nothing was submitted.')
            expect(submitted(r.calls)).toBe(false)
            expect(published()).toEqual([])
        }
        const r = await runInTerminal(`publish-${store}.mjs`, { FAKE_DASHBOARD: 'no-pictures' })
        expect(r.code).toBe(0)
        expect(r.prompts).toBe(1)
        expect(r.out).toContain('Press ENTER once the pictures are saved')
        for (const kind of KINDS[store]) for (const file of [FILES[kind]].flat()) expect(r.out).toContain(`  - ${TITLES[kind]}: ${file}\n`)
        // The text went in by itself
        expect(r.calls).not.toContain('pbcopy')
        expect(r.calls.some(line => line.startsWith('open https://'))).toBe(true)
        expect(submitted(r.calls)).toBe(true)
        expect(published()).toEqual([store])
    })

    it('are compared in a dry run, which changes none', SLOW, () => {
        for (const store of stores) outdated(store)
        const before = Object.fromEntries(stores.map(store => [store, shown(store)]))
        const r = run('publish-all.mjs', {}, ['--dry-run'])
        expect(r.code, r.out).toBe(0)
        for (const store of listing) expect(r.out).toMatch(new RegExp(`these differ from the files: .*Description.*, ${titles(store)}`))
        if (stores.includes('firefox')) expect(r.out).toContain(`These differ from the files at AMO: ${titles('firefox')}`)
        expect(r.calls.filter(line => /^(picture|saved|fetch (PATCH|DELETE|PUT))/.test(line))).toEqual([])
        for (const store of stores) expect(shown(store)).toEqual(before[store])
    })

    it.runIf(stores.includes('firefox'))("a dry run that can't compare AMO's says so, and that a publish would go on", SLOW, () => {
        const unread = { FAKE_AMO_PICTURES: 'down' }
        const dry = run('publish-firefox.mjs', unread, ['--dry-run'])
        expect(dry.code, dry.out).toBe(0)
        expect(dry.out).toContain("The pictures at AMO couldn't be compared, which wouldn't stop a publish: HTTP 503")
        expect(run('publish-firefox.mjs', unread).code).toBe(0)
        expect(published()).toEqual(['firefox'])
    })

    it.runIf(listing.length)('go in outside a publish with yarn publish:forms --save', SLOW, () => {
        for (const store of listing) outdated(store)
        const compared = run('publish-forms.mjs')
        expect(compared.code).toBe(0)
        expect(compared.calls).toEqual([])
        const saved = run('publish-forms.mjs', {}, ['--save'])
        expect(saved.code).toBe(0)
        for (const store of listing) {
            expect(compared.out).toContain(titles(store))
            expect(saved.out).toContain(titles(store))
            expect(shown(store)).toEqual(inFiles(store))
        }
        expect(submitted(saved.calls)).toBe(false)
        expect(run('publish-forms.mjs').out.split('its forms are as in the files')).toHaveLength(listing.length + 1)
    })

    it.runIf(stores.includes('firefox'))("go in at AMO without a new version too, and a refusal doesn't undo a publish", SLOW, () => {
        const id = { FIREFOX_EXTENSION_ID: 'test@example.com' }
        outdated('firefox')
        const refused = run('publish-firefox.mjs', { FAKE_AMO_PICTURES: 'refused' })
        expect(refused.code).toBe(0)
        expect(published()).toEqual(['firefox'])
        expect(refused.out).toContain('Store listing update failed')
        expect(refused.out).toContain('Images must be either PNG or JPG.')
        expect(refused.out).toContain('yarn publish:firefox:text')

        const alone = run('publish-firefox.mjs', id, ['--text-only'])
        expect(alone.code).toBe(0)
        expect(alone.out).toContain('✔ Put in: screenshots')
        expect(alone.calls.some(line => line.startsWith('sign '))).toBe(false)
        expect(shown('firefox')).toEqual(inFiles('firefox'))

        // A new one goes in at its place among the ones that stay, and one too many goes
        const [one, two, three] = FILES.screenshots.map(file => ({ name: NAMES.firefox, bytes: fs.readFileSync(path.join(repo, file)) }))
        const icon = [{ name: 'icon.png', bytes: fs.readFileSync(path.join(repo, FILES.icon)) }]
        for (const screenshots of [[one, two], [one, two, three, one], [two, one, three], []]) {
            setShown('firefox', { icon, screenshots })
            expect(run('publish-firefox.mjs', id, ['--text-only']).code).toBe(0)
            expect(shown('firefox')).toEqual(inFiles('firefox'))
        }
    })
})
