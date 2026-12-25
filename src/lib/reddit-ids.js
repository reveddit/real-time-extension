// Synced from the shared source (see shared.json): change it there, not here.
//
// Hides which posts and comments a diagnostic log is about. One copy, for the
// extension, which can hide them before a log leaves it, and for the report
// form, which always does before a report goes public.

/**
 * Each id becomes a stand-in the first time it appears, c_ for a comment and
 * p_ for a post, and keeps it in every later text given to the same hider, so a
 * log still shows what happened to each item. A stand-in is random, has nothing
 * of the id in it, and is made anew for each hider, so nobody can work back to
 * the id. Covers fullnames (t1_, t3_), reddit paths
 * (/comments/<post>/<slug>/<comment>, and the comment partials'), and the
 * lookups' coverage floors ("t1=<n>", "floor t1 <n>"), which are ids as numbers.
 * A path's title slug and a page's title would find the post by search, so they
 * go too, and so does a feed's place (after=), which is an id in other letters.
 * @returns {(text: string) => string}
 */
export function idHider() {
    const standIns = new Map()
    const taken = new Set()
    // kind: 'c' or 'p'
    const standIn = (kind, id) => {
        const key = `${kind}:${id.toLowerCase()}`
        let s = standIns.get(key)
        if (!s) {
            do {
                s = `${kind}_${Array.from(crypto.getRandomValues(new Uint8Array(8)), b => (b % 36).toString(36)).join('')}`
            } while (taken.has(s))
            standIns.set(key, s)
            taken.add(s)
        }
        return s
    }
    // An id ends where the next character can't continue it, so a stand-in
    // already in place (c_..., p_...) is never read as an id
    return text =>
        text
            .replace(/(?<=^|[^0-9a-z]|%[0-9a-f]{2})t([13])_([0-9a-z]+)/gi, (_, t, id) =>
                standIn(t === '1' ? 'c' : 'p', id),
            )
            .replace(
                /(\/svc\/shreddit\/comments\/(?:r|user)\/[^/\s"?#]+\/)([0-9a-z]+)(?![_0-9a-z])(?:\/([0-9a-z]+)(?![_0-9a-z]))?/gi,
                (_, head, post, comment) => head + standIn('p', post) + (comment ? `/${standIn('c', comment)}` : ''),
            )
            .replace(
                /\/comments\/(?!(?:r|user)\/)([0-9a-z]+)(?![_0-9a-z])(?:\/([^/\s"?#]+)(?:\/([0-9a-z]+)(?![_0-9a-z]))?)?/gi,
                (_, post, slug, comment) =>
                    `/comments/${standIn('p', post)}` +
                    (slug ? '/_' + (comment ? `/${standIn('c', comment)}` : '') : ''),
            )
            .replace(
                /\b(t[13])(=| |":)([1-9]\d{3,})\b/g,
                (_, t, sep, n) => `${t}${sep}${standIn(t === 't1' ? 'c' : 'p', Number(n).toString(36))}`,
            )
            .replace(/\btitle="(?:[^"\\]|\\.)*"/g, 'title=(hidden)')
            // A fullname there has its stand-in by now
            .replace(/([?&;]after=)(?![cp]_)[^&\s"]+/g, '$1(hidden)')
}
