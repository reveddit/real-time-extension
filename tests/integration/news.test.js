import { describe, it, expect, vi } from 'vitest'

import {
    resolveMechanismDisabled,
    getRemoteMechanism,
    MECHANISM_PUBLIC_COOKIES,
    compareVersions,
    WHATS_NEW_RELEASE,
    linksWhatsNew,
    NEW_BADGE_RELEASE,
    bringsNewBadge,
    filterMessagesForVersion,
    shouldShowUpdateNotice,
    shouldShowFolderUpdateNotice,
    UPDATE_NOTICE_GRACE_MS,
} from '../../src/src/news'

// Remote options resolution: dev override → remote state → build default.
describe('resolveMechanismDisabled', () => {
    it('dev override wins in both directions, over any remote state', () => {
        expect(resolveMechanismDisabled(true, 'on', false)).toBe(true)
        expect(resolveMechanismDisabled(false, 'off', true)).toBe(false)
    })

    it('remote off/on decides when no dev override, regardless of build default', () => {
        expect(resolveMechanismDisabled(null, 'off', false)).toBe(true)
        expect(resolveMechanismDisabled(null, 'off', true)).toBe(true)
        expect(resolveMechanismDisabled(null, 'on', false)).toBe(false)
        expect(resolveMechanismDisabled(null, 'on', true)).toBe(false)
    })

    it('remote auto defers to the build default', () => {
        expect(resolveMechanismDisabled(null, 'auto', false)).toBe(false)
        expect(resolveMechanismDisabled(null, 'auto', true)).toBe(true)
    })
})

describe('getRemoteMechanism', () => {
    it('fails safe to auto when the cache is unreadable', async () => {
        vi.stubGlobal('chrome', {
            storage: {
                local: {
                    get() {
                        throw new Error('storage unreadable')
                    },
                },
            },
        })
        expect(await getRemoteMechanism(MECHANISM_PUBLIC_COOKIES)).toBe('auto')
    })
})

// Dotted-version compare used by message targeting and update notices.
describe('compareVersions', () => {
    it('orders numerically, not lexicographically', () => {
        expect(compareVersions('0.0.5.14', '0.0.5.15')).toBeLessThan(0)
        expect(compareVersions('0.0.10.0', '0.0.9.9')).toBeGreaterThan(0)
        expect(compareVersions('0.0.5.14', '0.0.5.14')).toBe(0)
    })

    it('treats missing segments as zero', () => {
        expect(compareVersions('1.0', '1.0.0')).toBe(0)
        expect(compareVersions('1', '1.0.0.1')).toBeLessThan(0)
    })
})

// A version just past a release, in its own last number
const nextAfter = release => {
    const [major, minor, generation, patch = '0'] = release.split('.')
    return `${major}.${minor}.${generation}.${Number(patch) + 1}`
}
// Older than any release announced or with a What's new page, which began with 0.0.6.0
const BEFORE = '0.0.5.99'

// NEW on the icon for a release chosen with the user, case by case, and no tab
// on update (the user, 12-05)
describe('the release NEW announces', () => {
    const after = nextAfter(NEW_BADGE_RELEASE)

    it('comes with an update from before it, to it or past it', () => {
        expect(bringsNewBadge(BEFORE, NEW_BADGE_RELEASE)).toBe(true)
        // An update that skipped it
        expect(bringsNewBadge(BEFORE, after)).toBe(true)
    })

    it('comes once: not with a later update, a reload of the same version, or an install', () => {
        expect(bringsNewBadge(NEW_BADGE_RELEASE, after)).toBe(false)
        expect(bringsNewBadge(NEW_BADGE_RELEASE, NEW_BADGE_RELEASE)).toBe(false)
        expect(bringsNewBadge(undefined, NEW_BADGE_RELEASE)).toBe(false)
    })

    it("doesn't come with a version older than it, as while it's set ahead of its release", () => {
        expect(bringsNewBadge('0.0.5.90', BEFORE)).toBe(false)
    })
})

// Only when the page has more than the card says: its own release in full, or
// one before the installed release that's new to them too (the user, 12-24)
describe("the link from a release's card to the What's new page", () => {
    const next = nextAfter(WHATS_NEW_RELEASE)
    const last = nextAfter(next)

    it('is on the card of the release the page tells of in full', () => {
        const release = { version: WHATS_NEW_RELEASE, previous: BEFORE }
        expect(linksWhatsNew(release)).toBe(true)
        expect(linksWhatsNew(release, BEFORE)).toBe(true)
    })

    it("is on a later release's card when the release before it is new to them too", () => {
        for (const seen of [undefined, BEFORE])
            expect(linksWhatsNew({ version: next, previous: WHATS_NEW_RELEASE }, seen)).toBe(true)
        for (const seen of [undefined, BEFORE, WHATS_NEW_RELEASE])
            expect(linksWhatsNew({ version: last, previous: next }, seen)).toBe(true)
    })

    it("isn't there when the card has said all that's new to them", () => {
        expect(linksWhatsNew({ version: next, previous: WHATS_NEW_RELEASE }, WHATS_NEW_RELEASE)).toBe(false)
        expect(linksWhatsNew({ version: last, previous: next }, next)).toBe(false)
    })

    // To someone who never closed a card, what came before the page's release isn't news
    it("isn't on the card of a release from before the page's", () => {
        expect(linksWhatsNew({ version: BEFORE, previous: '0.0.5.98' })).toBe(false)
        expect(linksWhatsNew({ version: BEFORE })).toBe(false)
    })
})

// Per-message version targeting: min/max_version bound who sees a message.
describe('filterMessagesForVersion', () => {
    const stuckNotice = { id: 'stuck', max_version: '0.0.5.14' }
    const newFeature = { id: 'feature', min_version: '0.0.5.20' }
    const everyone = { id: 'all' }
    const messages = [stuckNotice, newFeature, everyone]

    it('a stuck install sees the stuck notice but not the new-feature note', () => {
        expect(filterMessagesForVersion(messages, '0.0.5.14').map(m => m.id)).toEqual(['stuck', 'all'])
    })

    it('a current install sees neither bounded message', () => {
        expect(filterMessagesForVersion(messages, '0.0.5.19').map(m => m.id)).toEqual(['all'])
    })

    it('a future install sees the min_version message', () => {
        expect(filterMessagesForVersion(messages, '0.0.5.21').map(m => m.id)).toEqual(['feature', 'all'])
    })

    it('an invalid bound never hides a message', () => {
        expect(filterMessagesForVersion([{ id: 'x', max_version: 'not-a-version' }], '9.9.9').map(m => m.id)).toEqual(['x'])
    })
})

// Update notice: only alert when a newer version has been out past the grace
// window, so normal store-review and rollout lag never nags anyone.
describe('shouldShowUpdateNotice', () => {
    const DAY = 24 * 60 * 60 * 1000
    const now = 1787850000000

    it('alerts when behind and the release is older than the grace window', () => {
        expect(shouldShowUpdateNotice('0.0.5.14', '0.0.5.19', now - UPDATE_NOTICE_GRACE_MS - DAY, now)).toBe(true)
    })

    it('stays quiet during a normal rollout (inside the grace window)', () => {
        expect(shouldShowUpdateNotice('0.0.5.18', '0.0.5.19', now - DAY, now)).toBe(false)
    })

    it('stays quiet when current or ahead', () => {
        const old = now - UPDATE_NOTICE_GRACE_MS - DAY
        expect(shouldShowUpdateNotice('0.0.5.19', '0.0.5.19', old, now)).toBe(false)
        expect(shouldShowUpdateNotice('0.0.5.20', '0.0.5.19', old, now)).toBe(false)
    })

    it('never alerts without a valid release date or version', () => {
        expect(shouldShowUpdateNotice('0.0.5.14', '0.0.5.19', undefined, now)).toBe(false)
        expect(shouldShowUpdateNotice('0.0.5.14', '0.0.5.19', 0, now)).toBe(false)
        expect(shouldShowUpdateNotice('0.0.5.14', 'not-a-version', now - UPDATE_NOTICE_GRACE_MS - DAY, now)).toBe(false)
        expect(shouldShowUpdateNotice('0.0.5.14', undefined, now - UPDATE_NOTICE_GRACE_MS - DAY, now)).toBe(false)
    })

    it('honors a custom grace window', () => {
        expect(shouldShowUpdateNotice('0.0.5.14', '0.0.5.19', now - 2 * DAY, now, DAY)).toBe(true)
        expect(shouldShowUpdateNotice('0.0.5.14', '0.0.5.19', now - 2 * DAY, now, 3 * DAY)).toBe(false)
    })
})

// A copy loaded from a folder never updates itself, so it hears of a newer
// version at once: the feed names one only after every store serves it.
describe('shouldShowFolderUpdateNotice', () => {
    it('alerts as soon as the feed names a newer version, with or without its date', () => {
        expect(shouldShowFolderUpdateNotice('0.0.5.39', '0.0.5.40')).toBe(true)
        expect(shouldShowFolderUpdateNotice('0.0.5.9', '0.0.5.10')).toBe(true)
    })

    it('stays quiet when current, ahead, or without a valid version', () => {
        expect(shouldShowFolderUpdateNotice('0.0.5.40', '0.0.5.40')).toBe(false)
        expect(shouldShowFolderUpdateNotice('0.0.5.41', '0.0.5.40')).toBe(false)
        expect(shouldShowFolderUpdateNotice('0.0.5.39', '')).toBe(false)
        expect(shouldShowFolderUpdateNotice('0.0.5.39', undefined)).toBe(false)
        expect(shouldShowFolderUpdateNotice('0.0.5.39', 'not-a-version')).toBe(false)
    })
})
