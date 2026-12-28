// The grays, and a card's links, against what they sit on, from the color tokens
// themselves (ui/tokens.ts), in both themes: small text reads at 4.5:1 or more
// (WCAG 2.2, 1.4.3).
import { describe, it, expect } from 'vitest'
import { globalTokens } from '../../src/src/ui/tokens'

const colorsIn = selector => {
    const [block] = globalTokens.styles.split(`${selector} {`)[1].split('}')
    return Object.fromEntries(
        Array.from(block.matchAll(/(--[\w-]+): (#[0-9a-f]{6});/g), ([, name, hex]) => [name, hex]),
    )
}
const dark = colorsIn(':root')
const light = colorsIn(":root[data-theme='light']")

const luminance = hex => {
    const [r, g, b] = [1, 3, 5]
        .map(at => parseInt(hex.slice(at, at + 2), 16) / 255)
        .map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (...colors) => {
    const [lighter, darker] = colors.map(luminance).sort((a, b) => b - a)
    return (lighter + 0.05) / (darker + 0.05)
}

// Muted text sits on the hover background too, on a disabled outline button
// (ui/components.ts SecondaryActionBtn)
const BACKGROUNDS = ['--bg-primary', '--bg-surface', '--bg-surface-hover']

describe.each([
    ['dark', dark],
    ['light', light],
])('in the %s theme', (_, theme) => {
    it.each(BACKGROUNDS)('muted and secondary text read on %s', background => {
        expect(contrast(theme['--text-muted'], theme[background])).toBeGreaterThanOrEqual(4.5)
        expect(contrast(theme['--text-secondary'], theme[background])).toBeGreaterThanOrEqual(4.5)
    })

    // The popup's update card and news (popup-notices.tsx NewsCard)
    it('the links and the × of a card in the popup read on its blue', () => {
        expect(contrast(theme['--link'], theme['--note-bg'])).toBeGreaterThanOrEqual(4.5)
        expect(contrast(theme['--text-secondary'], theme['--note-bg'])).toBeGreaterThanOrEqual(4.5)
    })

    it.each(BACKGROUNDS)('muted text is plainly quieter than secondary text on %s', background => {
        const [muted, secondary] = ['--text-muted', '--text-secondary'].map(c => contrast(theme[c], theme[background]))
        expect(secondary / muted).toBeGreaterThan(1.25)
    })
})
