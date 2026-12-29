// Minimal fetch Response fakes. Each carries only the fields the code under
// test reads, so a test that reads another one fails loudly.

const contentType = type => ({ get: name => (name.toLowerCase() === 'content-type' ? type : null) })

// A text answer, with its content type if one is given. clone gives another
// of the same, as a page read's block-page test reads one (isBlockPageByWords).
export const res = (status, body, type) => ({
    ok: status >= 200 && status < 300,
    status,
    ...(type && { headers: contentType(type) }),
    text: async () => body,
    clone: () => res(status, body, type),
})

// A JSON answer with its content type, readable either way, as a Response is
export const json = (status, data, type = 'application/json; charset=UTF-8') => ({
    ok: status >= 200 && status < 300,
    status,
    headers: contentType(type),
    json: async () => data,
    text: async () => JSON.stringify(data),
})

// A page
export const page = html => res(200, html, 'text/html; charset=utf-8')

// Reddit's edge turning a request away: its "network security" page, a 403
// that isn't JSON
export const blockPage = () => res(403, 'network security', 'text/html; charset=utf-8')

// The puzzle Reddit may put in a page's place (parse_html/new.ts solveChallenge),
// and whether a request is the second one, with its answer
export const puzzlePage = () =>
    page(
        '<html><script>await(async e=>e+e)("abc")</script><form><input name="jsc_token" value="t">' +
            '<input name="jsc_orig_r" value=""></form>js_challenge</html>',
    )
export const isAnswer = url => /[?&]js_challenge=1(&|$)/.test(url)

// A fetch whose requests reddit's edge turns away in one cache mode, or in every
// one when none is named. The rest get answer(url).
export const refusing =
    (mode, answer = () => json(200, {})) =>
    async (url, init) =>
        !mode || init?.cache === mode ? blockPage() : answer(url)

// A request, or a body, that never answers: like a real fetch's, it fails once
// the request is aborted, and without a signal it never ends
export const untilAborted = signal =>
    new Promise((_, reject) =>
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))),
    )

// A body stream that sends its start and then stalls. Like a real fetch's, it
// fails once the request is aborted, and without a signal it never ends.
export const stallingBody = (start, signal) =>
    new ReadableStream({
        start: controller => {
            controller.enqueue(new TextEncoder().encode(start))
            signal?.addEventListener('abort', () => controller.error(signal.reason))
        },
    })
