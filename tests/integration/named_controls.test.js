// The texts outside the extension's pages that send someone to one of its
// buttons or menu items by name: the store listing, the stores' privacy
// answers, the issue form and what the log field says when the log couldn't be
// copied. Before 0.0.6.3 all four still named what a redesign had renamed.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import { LOG_NOT_COPIED } from '../../src/src/report'

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')

// The names each text gives: in quotes, or in backticks in the listing
const named = (text, pattern = /"([^"]+)"/g) => Array.from(text.matchAll(pattern), match => match[1])

const TEXTS = {
    'the store listing': named(read('STORE_DESCRIPTION.txt').split('VERSION HISTORY')[0], /`([^`]+)`/g),
    // The notes above the first field quote the stores' own forms
    'the privacy answers': named(read('STORE_PRIVACY.txt').split('SINGLE PURPOSE')[1]),
    'the issue form': named(read('.github/ISSUE_TEMPLATE/problem.yml')),
    'the log field': named(LOG_NOT_COPIED),
}

// Every word the extension shows, but for the sentence tested here
const source = readdirSync(new URL('../../src/src', import.meta.url))
    .filter(name => /\.tsx?$/.test(name) && name !== 'report.ts')
    .map(name => read(`src/src/${name}`))
    .join('\n')

describe('a button or menu item named outside the extension', () => {
    it.each(Object.entries(TEXTS))('is one it has: %s', (_, names) => {
        expect(names).not.toEqual([])
        expect(names.filter(name => !source.includes(name))).toEqual([])
    })

    it('is found by its whole name', () => {
        expect(named('press "copy log" under Diagnostics')).toEqual(['copy log'])
        expect(source.includes('copy log')).toBe(false)
        expect(source.includes('reveddit subscribe')).toBe(false)
    })
})
