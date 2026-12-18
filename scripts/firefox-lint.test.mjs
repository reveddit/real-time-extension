import { describe, expect, it } from 'vitest'
import { isReactInnerHTML, KNOWN, splitKnown } from './firefox-lint.mjs'

// As web-ext lint 9 gave them for 0.0.6.2's dist-firefox (12-18)
const minVersion = (code, version, key) => ({
    _type: 'warning',
    code,
    message: 'Manifest key not supported by the specified minimum Firefox version',
    description: `"strict_min_version" requires Firefox 109, which was released before version ${version} introduced support for "${key}".`,
    file: 'manifest.json',
})
const DATA = 'browser_specific_settings.gecko.data_collection_permissions'
const DESKTOP = minVersion('KEY_FIREFOX_UNSUPPORTED_BY_MIN_VERSION', 140, DATA)
const ANDROID = minVersion('KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION', 142, DATA)
const GECKO_ANDROID = minVersion(
    'KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION',
    113,
    'browser_specific_settings.gecko_android',
)

// react-dom's handler for the prop, minified as in the vendor bundle
const REACT_LINE =
    'case"style":Pt(e,r,l);break;case"dangerouslySetInnerHTML":if(null!=r){if("object"!=typeof r||!("__html"in r))' +
    'throw Error(o(61));if(null!=(n=r.__html)){if(null!=a.children)throw Error(o(60));e.innerHTML=n}}break;'
const REACT_COLUMN = REACT_LINE.indexOf('e.innerHTML') + 1
const OTHER_LINE = 'function show(t,h){t.innerHTML=h}'
const OTHER_COLUMN = OTHER_LINE.indexOf('t.innerHTML') + 1
const innerHTML = (file, line, column, _type = 'warning') => ({
    _type,
    code: 'UNSAFE_VAR_ASSIGNMENT',
    message: 'Unsafe assignment to innerHTML',
    description: 'Due to both security and performance concerns, this may not be set using dynamic values.',
    file,
    line,
    column,
})
const lines = { 'src/vendor.js': { 10: REACT_LINE, 11: OTHER_LINE }, 'src/popup.js': { 3: REACT_LINE } }
const lineOf = w => lines[w.file]?.[w.line] || ''

describe('the Firefox lint check leaves out only the known warnings', () => {
    it("hides the five of 0.0.6.2's build and shows nothing else", () => {
        const result = {
            errors: [],
            notices: [],
            warnings: [
                DESKTOP,
                ANDROID,
                GECKO_ANDROID,
                innerHTML('src/vendor.js', 10, REACT_COLUMN),
                innerHTML('src/vendor.js', 10, REACT_COLUMN),
            ],
        }
        const split = splitKnown(result, lineOf)
        expect(split.warnings).toEqual([])
        expect(split.hidden).toEqual([
            { label: 'data_collection_permissions is newer than Firefox 109', count: 1 },
            { label: 'data_collection_permissions is newer than Firefox for Android 109', count: 1 },
            { label: 'gecko_android is newer than Firefox for Android 109', count: 1 },
            { label: "React's own innerHTML", count: 2 },
        ])
        expect(split.unused).toEqual([])
    })

    it.each([
        [
            'another manifest key newer than 109',
            minVersion('KEY_FIREFOX_UNSUPPORTED_BY_MIN_VERSION', 128, 'options_ui'),
        ],
        ['the same key named only in passing', { ...DESKTOP, description: `See "${DATA}" and its docs.` }],
        ['a known code in another file', { ...DESKTOP, file: 'src/manifest.json' }],
        ['innerHTML in the vendor bundle that is not React', innerHTML('src/vendor.js', 11, OTHER_COLUMN)],
        ["React's code outside the vendor bundle", innerHTML('src/popup.js', 3, REACT_COLUMN)],
        ['innerHTML whose line no longer reads', innerHTML('src/vendor.js', 12, REACT_COLUMN)],
    ])('shows %s', (_, warning) => {
        const split = splitKnown({ errors: [], notices: [], warnings: [warning] }, lineOf)
        expect(split.warnings).toEqual([warning])
        expect(split.hidden).toEqual([])
    })

    it('never hides an error or a notice', () => {
        const error = innerHTML('src/vendor.js', 10, REACT_COLUMN, 'error')
        const notice = { ...GECKO_ANDROID, _type: 'notice' }
        const split = splitKnown({ errors: [error], notices: [notice], warnings: [] }, lineOf)
        expect(split.errors).toEqual([error])
        expect(split.notices).toEqual([notice])
    })

    it('names the known entries it found nothing for', () => {
        const split = splitKnown({ errors: [], notices: [], warnings: [DESKTOP] }, lineOf)
        expect(split.unused).toEqual(KNOWN.slice(1).map(k => k.label))
    })
})

describe("React's innerHTML is told by the prop's name before the assignment", () => {
    it('at a column counted from 1 or from 0', () => {
        expect(isReactInnerHTML(REACT_LINE, REACT_COLUMN)).toBe(true)
        expect(isReactInnerHTML(REACT_LINE, REACT_COLUMN - 1)).toBe(true)
    })

    it('not at another spot on the same line', () => {
        expect(isReactInnerHTML(REACT_LINE, REACT_LINE.indexOf('Pt(e') + 1)).toBe(false)
    })

    it('not without the prop name before it', () => {
        expect(isReactInnerHTML(OTHER_LINE, OTHER_COLUMN)).toBe(false)
    })
})
