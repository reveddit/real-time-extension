// These tests send nothing to a live site, whatever they open. Playwright's
// routes miss the first request of a tab the extension opens, so the fixture's
// browser resolves no host's name (fixtures.js). A server on this Mac stands in
// for a live site here, as no test may try a real one.
// Prerequisites: run `yarn build-chrome-dev` before running these tests.

import http from 'node:http'
import { test, expect } from './fixtures.js'

test('a tab the extension opens reaches no host', async ({ worker }) => {
    const asked = []
    const server = http.createServer((request, response) => {
        asked.push(request.url)
        response.end('A page')
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
        const { port } = server.address()
        for (const host of ['localhost', '127.0.0.1']) {
            const id = await worker.evaluate(
                url => chrome.tabs.create({ url }).then(tab => tab.id),
                `http://${host}:${port}/${host}`,
            )
            await expect
                .poll(() => worker.evaluate(id => chrome.tabs.get(id).then(tab => tab.status), id))
                .toBe('complete')
        }
        expect(asked).toEqual([])
    } finally {
        server.close()
    }
})
