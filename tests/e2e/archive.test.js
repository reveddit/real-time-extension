// E2E tests: the personal archive in the real built extension (Chromium). It
// keeps the comments a routed stand-in thread shows, and shows a kept copy in
// place of a moderator's tombstone the next time. The copy sits in a closed
// shadow root that the page can't open, so these tests read it through the
// browser's DevTools protocol, and check that it's rendered, which linkedom
// can't (tests/integration/archive_page.test.js).
// Prerequisites: run `yarn build-chrome-dev` before running these tests.

import {
    test,
    expect,
    POST,
    THREAD,
    OTHER_POST,
    OTHER_THREAD,
    comment,
    commentTree,
    thread,
    packedThread,
    postElement,
    commentPage,
    oldComment,
    oldThread,
    listed,
    oldListing,
    oldPost,
    oldProfilePage,
    profileComment,
    profileFeed,
    profilePost,
    open,
    openNewReddit,
    settle,
    slottedComment,
    slottedTombstone,
    SLOTTED_COMMENT,
    SLOTTED_COMMENT_ON_CUE,
    startRouter,
    visit,
} from './reddit.js'

const KEPT = '.rev-kept-copy'
const WORDS = 'The words I read before they went'

// The archive on, as the options page's switch leaves it
const turnOn = worker =>
    worker.evaluate(() => chrome.storage.local.set({ personal_archive: { on: true, days: 30, resetAt: 0 } }))

// What the background kept, read from its own IndexedDB. Never opened before
// the extension makes it, which would make it with no stores.
const kept = worker =>
    worker.evaluate(async () => {
        if (!(await indexedDB.databases()).some(db => db.name === 'personal-archive')) return {}
        const db = await new Promise((resolve, reject) => {
            const r = indexedDB.open('personal-archive')
            r.onsuccess = () => resolve(r.result)
            r.onerror = () => reject(r.error)
        })
        const all = await new Promise(resolve => {
            const r = db.transaction('comments').objectStore('comments').getAll()
            r.onsuccess = () => resolve(r.result)
        })
        db.close()
        return Object.fromEntries(all.map(c => [c.id, c.post]))
    })
// The posts the background kept, by id, read the same way
const keptPosts = worker =>
    worker.evaluate(async () => {
        if (!(await indexedDB.databases()).some(db => db.name === 'personal-archive')) return {}
        const db = await new Promise((resolve, reject) => {
            const r = indexedDB.open('personal-archive')
            r.onsuccess = () => resolve(r.result)
            r.onerror = () => reject(r.error)
        })
        const all = db.objectStoreNames.contains('posts')
            ? await new Promise(resolve => {
                  const r = db.transaction('posts').objectStore('posts').getAll()
                  r.onsuccess = () => resolve(r.result)
              })
            : []
        db.close()
        return Object.fromEntries(all.map(p => [p.id, p.lastSeen]))
    })
// Batches go every few seconds
const SAVED = { timeout: 15000 }

// The page's document as DevTools sees it, closed shadow roots included: no
// locator reaches into a closed root
const pierced = async page => {
    const cdp = await page.context().newCDPSession(page)
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true })
    return { cdp, root }
}
const childrenOf = node => [...(node.children || []), ...(node.shadowRoots || [])]
const textOf = node => (node.nodeType === 3 ? node.nodeValue : '') + childrenOf(node).map(textOf).join('')
// Every node from one down, shadow roots included, that passes the test
const nodesWhere = (node, test, found = []) => {
    if (test(node)) found.push(node)
    childrenOf(node).forEach(child => nodesWhere(child, test, found))
    return found
}
const hasClass = name => node => {
    const attributes = node.attributes || []
    const at = attributes.indexOf('class')
    return at >= 0 && attributes[at + 1].split(' ').includes(name)
}

// The words inside each kept copy's closed shadow root, and its kind of root
const keptCopies = async page => {
    const { cdp, root } = await pierced(page)
    await cdp.detach()
    return nodesWhere(root, hasClass(KEPT.slice(1))).map(node => ({
        type: node.shadowRoots?.[0]?.shadowRootType,
        text: textOf(node).replace(/\s+/g, ' '),
    }))
}

// Runs fn on a part of the copy placed for a comment, inside its closed root,
// as on a node of the page, and gives back what it returns
const valueOf = (node, name) => {
    const attributes = node.attributes || []
    for (let i = 0; i < attributes.length; i += 2) if (attributes[i] === name) return attributes[i + 1]
    return undefined
}
const onPlacedCopy = (page, id, part, fn) =>
    onCopy(page, part, fn, root => {
        const [placed] = nodesWhere(
            root,
            node => hasClass('rev-inserted-comment')(node) && valueOf(node, 'data-rev-id') === id,
        )
        // Its own copy comes before the copies placed under it
        return nodesWhere(placed, hasClass(KEPT.slice(1)))[0]
    })
// The same, on the copy filled into a comment's tombstone
const onFilledCopy = (page, id, part, fn) =>
    onCopy(page, part, fn, root => {
        const [tombstone] = nodesWhere(root, node => valueOf(node, 'thingid') === id)
        return nodesWhere(tombstone, hasClass(KEPT.slice(1)))[0]
    })
const onCopy = async (page, part, fn, hostIn) => {
    const { cdp, root } = await pierced(page)
    try {
        const [node] = nodesWhere(hostIn(root), hasClass(part))
        // A copy drawn again since the snapshot, as when a check's answer
        // changes its label, has no node by that id now: answered undefined,
        // so a poll asks again (expect.poll doesn't retry a throw)
        const resolved = await cdp.send('DOM.resolveNode', { nodeId: node.nodeId }).catch(() => undefined)
        if (!resolved) return undefined
        const { object } = resolved
        const { result } = await cdp.send('Runtime.callFunctionOn', {
            objectId: object.objectId,
            functionDeclaration: fn.toString(),
            returnByValue: true,
        })
        return result.value
    } finally {
        await cdp.detach()
    }
}
// Who wrote the copy filled into a comment's tombstone, as its byline in
// Reddit's row says it (archive-fill.ts bylineApart), or '' where there's none
const bylineOf = async (page, id) => {
    const { cdp, root } = await pierced(page)
    await cdp.detach()
    const [tombstone] = nodesWhere(root, node => valueOf(node, 'thingid') === id)
    const [byline] = tombstone ? nodesWhere(tombstone, hasClass('rev-kept-byline')) : []
    const [line] = byline ? nodesWhere(byline, hasClass('author')) : []
    return line ? textOf(line).replace(/\s+/g, ' ').trim() : ''
}
const onByline = (page, id, part, fn) =>
    onCopy(page, part, fn, root => {
        const [tombstone] = nodesWhere(root, node => valueOf(node, 'thingid') === id)
        return nodesWhere(tombstone, hasClass('rev-kept-byline'))[0]
    })
// Where a part starts, from its comment's top, from inside a closed root too
const inComment = function (el) {
    const node = el || this
    const box = node.getBoundingClientRect()
    const comment = (node.getRootNode().host || node).closest('shreddit-comment')
    return { left: box.left, top: box.top - comment.getBoundingClientRect().top }
}
const press = function () {
    this.click()
}
const display = function () {
    return getComputedStyle(this).display
}
// Whether a part is drawn: not in a folded details either, which keeps its
// boxes in Chrome
const shown = function (el) {
    return (el || this).checkVisibility()
}
const textOfThis = function () {
    return this.textContent
}
// On a node of the page as a locator gives it, or inside a copy's root as this
const leftOf = function (el) {
    return (el || this).getBoundingClientRect().left
}
const middleOf = function (el) {
    const { left, width } = (el || this).getBoundingClientRect()
    return left + width / 2
}

// Reddit's layout, as far as where a comment and its words start: new reddit's
// grid, a 32px column of avatars with the words 8px past it (as on the pages
// saved 2026-11-27), and old reddit's indent, arrows and lists of replies
const NEW_REDDIT_LAYOUT =
    '<style>shreddit-comment, shreddit-comment-tree { display: block }' +
    ' summary { display: grid; grid-template-columns: 32px minmax(0, 1fr); list-style: none }' +
    ' [slot="commentMeta"] { grid-column: 2; padding-left: 8px }' +
    ' details > .grid, #comment-children { display: grid; grid-template-columns: 32px minmax(0, 1fr) }' +
    ' #comment-children { grid-column: 1 / -1 }' +
    ' .col-start-2, #comment-children > shreddit-comment { grid-column-start: 2 }' +
    ' [slot="comment"] > div, .md > div { margin: 0 8px }</style>'
const OLD_REDDIT_LAYOUT =
    '<style>.thing.comment { margin-left: 10px }' +
    ' .thing.comment > .entry { margin-left: 22px }' +
    ' .thing.comment > .child { margin-left: 15px; border-left: 1px dotted #ddf }</style>'
// The comments and copies of a list, in order
const idsIn = (page, list) =>
    page.evaluate(
        selector =>
            [...document.querySelector(selector).children]
                .map(c => c.getAttribute('thingid') || c.dataset.revId || c.dataset.fullname)
                .filter(Boolean),
        list,
    )

// The words of the note above a thread (archive-missing.ts), the copies it
// holds included
const noteText = async page => {
    const { cdp, root } = await pierced(page)
    await cdp.detach()
    const [note] = nodesWhere(root, hasClass('rev-archive-note'))
    return note ? textOf(note).replace(/\s+/g, ' ') : ''
}
const onNote = (page, part, fn) => onCopy(page, part, fn, root => nodesWhere(root, hasClass('rev-archive-note'))[0])
// Run on a line of the note's list: the top and bottom of each line its words
// take, and how far down the page its item's bullet is in the middle, found as
// the points left of the item that are the item's own
const bulletAndLines = function () {
    this.scrollIntoView({ block: 'center' })
    const item = this.closest('li')
    const words = document.createRange()
    words.selectNodeContents(this)
    const lines = [...words.getClientRects()].map(({ top, bottom }) => ({ top, bottom }))
    const { left, top, bottom } = item.getBoundingClientRect()
    const marked = []
    for (let y = Math.floor(top); y <= bottom; y++) {
        for (let x = left - 17; x < left; x++) {
            if (this.getRootNode().elementFromPoint(x, y) === item) {
                marked.push(y)
                break
            }
        }
    }
    return { lines, bullet: marked.length ? (marked[0] + marked[marked.length - 1]) / 2 : null }
}
// The offer of the archive above a thread while it's off (archive-invite.ts):
// its words, a part's own function run on it, and a person's click on a part,
// at its middle, which a script's click isn't
const INVITE = '.rev-archive-invite'
const onInvite = (page, part, fn) => onCopy(page, part, fn, root => nodesWhere(root, hasClass(INVITE.slice(1)))[0])
const inviteText = async page => {
    const { cdp, root } = await pierced(page)
    await cdp.detach()
    const [invite] = nodesWhere(root, hasClass(INVITE.slice(1)))
    return invite ? textOf(invite).replace(/\s+/g, ' ') : ''
}
const rectOfThis = function () {
    const { x, y, width, height } = this.getBoundingClientRect()
    return { x, y, width, height }
}
const clickInvite = async (page, part) => {
    const { x, y, width, height } = await onInvite(page, part, rectOfThis)
    await page.mouse.click(x + width / 2, y + height / 2)
}
const archiveOn = worker =>
    worker.evaluate(() => chrome.storage.local.get('personal_archive').then(r => !!r.personal_archive?.on))

const A = 't1_aaa'
const B = 't1_bbb'
const REPLY = 't1_reply'

// Reads a thread with A live, so A is kept, and closes it
const readFirst = async (context, worker, comments = [comment(A, { text: WORDS })]) => {
    const page = await openNewReddit(context, THREAD, thread(comments))
    await expect.poll(() => kept(worker), SAVED).toEqual({ [A]: POST })
    await page.close()
}

test.describe('the personal archive', () => {
    // As someone has it who installs it with nobody signed in to Reddit
    test('needs no login: turned on from the welcome page, it takes the ! off the icon and shows a removed comment', async ({
        context,
        worker,
    }) => {
        test.setTimeout(60000)
        const icon = () => worker.evaluate(() => chrome.action.getBadgeText({}))
        // The page the install opens itself
        const welcome = () => context.pages().find(page => page.url().endsWith('/src/welcome.html'))
        await expect.poll(() => !!welcome(), SAVED).toBe(true)
        await expect.poll(icon).toBe('!')
        await welcome().getByRole('button', { name: 'Turn it on' }).click()
        await expect(welcome().getByText("✓ It's on.")).toBeVisible()
        await expect.poll(icon).toBe('')
        await readFirst(context, worker)
        const page = await openNewReddit(context, THREAD, thread([comment(A, { kind: 'removed' })]))
        await expect(page.locator(KEPT)).toBeVisible()
        expect((await keptCopies(page))[0].text).toContain(WORDS)
        expect(await icon()).toBe('')
    })

    test('keeps a comment from a thread, and shows it in place of its tombstone the next time', async ({
        context,
        worker,
    }) => {
        await turnOn(worker)
        await readFirst(context, worker)
        const page = await openNewReddit(
            context,
            THREAD,
            thread([comment(A, { kind: 'removed', replies: comment(REPLY, { parent: A, text: 'A reply' }) })]),
        )
        await expect(page.locator(KEPT)).toBeVisible()
        const [copy] = await keptCopies(page)
        expect(copy.type).toBe('closed')
        expect(copy.text).toContain(WORDS)
        // Its line names the extension only on hover, and says when it was stored
        expect(copy.text).not.toContain('Reveddit Real-Time')
        expect(copy.text).toMatch(/Your copy, stored .+ ago/)
        expect(copy.text).not.toMatch(/reveddit\.com/i)
        // The page's own scripts get nothing through it
        expect(await page.evaluate(sel => document.querySelector(sel).shadowRoot, KEPT)).toBeNull()
        // In the tombstone's place: Reddit's notice and its row saying
        // "[deleted]" out of sight, who wrote the copy in that row, and its
        // reply below
        // Reddit's own row, beside which the byline takes the same slot
        const row = page.locator(
            `shreddit-comment[thingid="${A}"] > details > summary > [slot="commentMeta"]:not(.rev-kept-byline)`,
        )
        await expect(page.getByText('Comment removed by moderator')).toBeHidden()
        await expect(row).toBeHidden()
        expect(await bylineOf(page, A)).toMatch(/^u\/someone · .+ ago$/)
        expect(await onByline(page, A, 'label', textOfThis)).toBe('Removed by moderators')
        expect(await onByline(page, A, 'detail', textOfThis)).toMatch(/^Your copy, stored .+ ago$/)
        expect(await onFilledCopy(page, A, 'head', display)).toBe('none')
        await expect(page.getByText('A reply')).toBeVisible()
        // Turned off, the tombstone is Reddit's again, as it drew it
        await worker.evaluate(() => chrome.storage.local.set({ personal_archive: { on: false, days: 30, resetAt: 0 } }))
        await expect(page.getByText('Comment removed by moderator')).toBeVisible()
        await expect(row).toBeVisible()
        expect(await row.getAttribute('style')).toBeNull()
        expect(await keptCopies(page)).toEqual([])
        expect(await bylineOf(page, A)).toBe('')
    })

    // Reddit's own removal ("Reddit's own removals" in SUBREDDIT-REMOVALS-PLAN-2026-12.md)
    test('shows the copy of a comment Reddit removed itself in its place on both sites, red "Removed by Reddit", its warning shown by a press that folds nothing', async ({
        context,
        worker,
    }) => {
        test.setTimeout(60000)
        await turnOn(worker)
        await readFirst(context, worker)
        const WARNING =
            'Reveddit Real-Time note: Reddit removed this itself. Your copy stays in this browser. ' +
            'Reposting it could put your account at risk.'
        const labelOf = function () {
            return {
                tag: this.tagName,
                text: this.textContent,
                title: this.title,
                expanded: this.getAttribute('aria-expanded'),
                background: getComputedStyle(this).backgroundColor,
            }
        }
        const page = await openNewReddit(
            context,
            THREAD,
            thread([comment(A, { kind: 'reddit', replies: comment(REPLY, { parent: A, text: 'A reply' }) })]),
        )
        await expect(page.locator(KEPT)).toBeVisible()
        const [copy] = await keptCopies(page)
        expect(copy.text).toContain(WORDS)
        await expect(page.getByText('Comment removed by Reddit')).toBeHidden()
        expect(await onByline(page, A, 'label', labelOf)).toEqual({
            tag: 'BUTTON',
            text: 'Removed by Reddit',
            title: WARNING,
            expanded: 'false',
            background: 'rgb(200, 50, 45)',
        })
        expect(await onByline(page, A, 'warning', shown)).toBe(false)
        // A press shows the warning under the copy's line, and never folds
        // the comment, whose row the line is in
        const details = page.locator(`shreddit-comment[thingid="${A}"] > details`)
        await onByline(page, A, 'label', press)
        expect(await onByline(page, A, 'warning', shown)).toBe(true)
        expect(await onByline(page, A, 'warning', textOfThis)).toBe(WARNING)
        expect((await onByline(page, A, 'label', labelOf)).expanded).toBe('true')
        expect(await details.evaluate(el => el.open)).toBe(true)
        await expect(page.getByText('A reply')).toBeVisible()
        await onByline(page, A, 'label', press)
        expect(await onByline(page, A, 'warning', shown)).toBe(false)
        expect(await details.evaluate(el => el.open)).toBe(true)
        await page.close()

        // Old reddit: Reddit's box filled at once, and counted in the note as Reddit's
        const old = await open(
            context,
            `https://old.reddit.com${THREAD}`,
            `<!doctype html><html><body>${OLD_REDDIT_LAYOUT}${oldThread([oldComment(A, { kind: 'reddit' })])}</body></html>`,
        )
        const tombstone = old.locator(`.thing.comment[data-fullname="${A}"]`)
        await expect(tombstone.locator(`> .entry ${KEPT}`)).toBeVisible({ timeout: 30000 })
        await expect(tombstone.getByText('[ Removed by Reddit ]')).toBeHidden()
        const onOldFilled = (part, fn) =>
            onCopy(old, part, fn, root => {
                const [at] = nodesWhere(root, node => valueOf(node, 'data-fullname') === A)
                const [entry] = nodesWhere(at, hasClass('entry'))
                return nodesWhere(entry, hasClass(KEPT.slice(1)))[0]
            })
        expect(await onOldFilled('label', labelOf)).toMatchObject({
            tag: 'BUTTON',
            text: 'Removed by Reddit',
            title: WARNING,
        })
        await expect.poll(() => noteText(old), { timeout: 30000 }).toContain('Reddit removed 1 comment itself.')
        // Never kept as its words, nor dropped as its author's erasure
        expect((await kept(worker))[A]).toBe(POST)
    })

    test("lines a filled copy up with the comment beside it: who wrote it where that comment's author is, its lines where its words are", async ({
        context,
        worker,
    }) => {
        await turnOn(worker)
        await readFirst(context, worker)
        // Each row set off by padding and a margin of its class, as the pages of
        // 2025 set it off by "ml-xs": nothing the byline gets by the row's slot
        const byClass = '<style>[slot="commentMeta"].ml-xs { padding-left: 4px; margin: 2px 0 0 4px }</style>'
        const page = await openNewReddit(
            context,
            THREAD,
            NEW_REDDIT_LAYOUT +
                byClass +
                thread([
                    comment(A, { kind: 'removed', replies: comment(REPLY, { parent: A, text: 'A reply' }) }),
                    comment(B, { text: 'Words of B' }),
                ]).replaceAll('<div slot="commentMeta">', '<div slot="commentMeta" class="ml-xs">'),
        )
        await expect(page.locator(KEPT)).toBeVisible()
        // Its lines start where Reddit's words do, which Reddit indents in their column
        const words = await page.locator(`shreddit-comment[thingid="${B}"] [slot="comment"] > div`).evaluate(leftOf)
        expect(await onFilledCopy(page, A, 'copy', leftOf)).toBeCloseTo(words, 0)
        expect(words - (await page.locator(KEPT).evaluate(leftOf))).toBeCloseTo(8, 0)
        // Who wrote it, in the row Reddit's tombstone said "[deleted]" in,
        // starts where who wrote the comment beside it does in that one's row
        const theirs = await page
            .locator(`shreddit-comment[thingid="${B}"] [slot="commentMeta"] > span`)
            .evaluate(inComment)
        // The copy's line, which starts with who wrote it
        const ours = await onByline(page, A, 'head', inComment)
        expect(ours.left).toBeCloseTo(theirs.left, 0)
        expect(ours.top).toBeCloseTo(theirs.top, 0)
    })

    test("opens a filled copy's comment that Reddit folded in its own shadow root, as in 2025, saying who wrote it in its row, where a click folds it again", async ({
        context,
        worker,
    }) => {
        await turnOn(worker)
        await readFirst(context, worker)
        // Both folded, as Reddit serves a removed comment on r/AskHistorians;
        // only A was read, so only A has a copy
        const page = await openNewReddit(
            context,
            THREAD,
            SLOTTED_COMMENT + thread([slottedTombstone(A), slottedTombstone(B)]),
        )
        const foldOf = id => () =>
            page.locator(`shreddit-comment[thingid="${id}"]`).evaluate(el => ({
                open: el.shadowRoot.querySelector('details').open,
                collapsed: el.hasAttribute('collapsed'),
            }))
        const fold = foldOf(A)
        await expect.poll(() => bylineOf(page, A)).toMatch(/^u\/someone · .+ ago$/)
        // Opened at once, so the copy's words show, and the comment's own fold
        // follows its details, as Reddit's does; the one without a copy stays folded
        await expect.poll(fold).toEqual({ open: true, collapsed: false })
        expect(await foldOf(B)()).toEqual({ open: false, collapsed: true })
        expect(await onFilledCopy(page, A, 'copy', shown)).toBe(true)
        expect(await onByline(page, A, 'author', shown)).toBe(true)
        // Reddit's own row, beside which the byline takes the same slot
        await expect(
            page.locator(`shreddit-comment[thingid="${A}"] > [slot="commentMeta"]:not(.rev-kept-byline)`),
        ).toBeHidden()
        // A person's click on who wrote it folds the comment, as one on Reddit's
        // row does, and still says who wrote it there; another opens it again
        const { x, y, width, height } = await onByline(page, A, 'name', rectOfThis)
        await page.mouse.click(x + width / 2, y + height / 2)
        await expect.poll(fold).toEqual({ open: false, collapsed: true })
        expect(await onByline(page, A, 'author', shown)).toBe(true)
        expect(await onFilledCopy(page, A, 'copy', shown)).toBe(false)
        await page.mouse.click(x + width / 2, y + height / 2)
        await expect.poll(fold).toEqual({ open: true, collapsed: false })
        expect(await onFilledCopy(page, A, 'copy', shown)).toBe(true)
    })

    test("links a filled copy's time to the comment's own page, which a click there opens without folding the comment", async ({
        context,
        worker,
        tabAddresses,
    }) => {
        await turnOn(worker)
        await readFirst(context, worker)
        const page = await openNewReddit(context, THREAD, thread([comment(A, { kind: 'removed' })]))
        await expect.poll(() => bylineOf(page, A)).toMatch(/^u\/someone · .+ ago$/)
        const link = 'https://www.reddit.com/r/pics/comments/abc123/comment/aaa/'
        // What a script of Reddit's listening on the row would hear
        await page.evaluate(id => {
            window.rowClicks = 0
            document
                .querySelector(`shreddit-comment[thingid="${id}"] > details > summary`)
                .addEventListener('click', () => window.rowClicks++)
        }, A)
        // A person's click with the key for a new tab, so the thread stays to look at
        const { x, y, width, height } = await onByline(page, A, 'when', rectOfThis)
        expect(await tabAddresses()).not.toContain(link)
        await page.keyboard.down('ControlOrMeta')
        await page.mouse.click(x + width / 2, y + height / 2)
        await page.keyboard.up('ControlOrMeta')
        await expect.poll(tabAddresses).toContain(link)
        // The comment as it was: open, its row never pressed
        expect(await page.evaluate(() => window.rowClicks)).toBe(0)
        await expect(page.locator(`shreddit-comment[thingid="${A}"] > details`)).toHaveAttribute('open', '')
    })

    test("shows nothing for an author's deletion, and lets the copy go", async ({ context, worker }) => {
        await turnOn(worker)
        await readFirst(context, worker)
        const page = await openNewReddit(context, THREAD, thread([comment(A, { kind: 'deleted' })]))
        await expect.poll(() => kept(worker), SAVED).toEqual({})
        expect(await keptCopies(page)).toEqual([])
    })

    test('lets the copy go when its author erases the comment by an edit', async ({ context, worker }) => {
        await turnOn(worker)
        await readFirst(context, worker)
        const page = await openNewReddit(context, THREAD, thread([comment(A, { text: '[deleted]' })]))
        await expect.poll(() => kept(worker), SAVED).toEqual({})
        expect(await keptCopies(page)).toEqual([])
    })

    // Batches go every 3 seconds, and the last one as the page goes. By a link, its
    // tab shows the next page by then
    test('keeps what was read just before its page was left, by a link, a reload or closing its tab', async ({
        context,
        worker,
    }) => {
        await turnOn(worker)
        await context.route('https://example.com/**', route =>
            route.fulfill({ contentType: 'text/html', body: '<!doctype html><p>Elsewhere</p>' }),
        )
        const leave = {
            t1_link: page => page.goto('https://example.com/'),
            t1_reload: page => page.reload(),
            t1_close: page => page.close(),
        }
        for (const [id, by] of Object.entries(leave)) {
            const page = await openNewReddit(context, THREAD, thread([comment(id, { text: WORDS })]))
            await settle(page)
            expect(await kept(worker)).not.toHaveProperty(id)
            await by(page)
            // Sooner than the reloaded page sends a batch of its own
            await expect.poll(() => kept(worker), { timeout: 2000 }).toHaveProperty(id)
        }
    })

    test('keeps nothing while it is off', async ({ context, worker }) => {
        const page = await openNewReddit(context, THREAD, thread([comment(A)]))
        await page.waitForTimeout(4000)
        expect(await kept(worker)).toEqual({})
    })

    // While it's off, a thread offers it in a note above its comments
    // (archive-invite.ts), and only a person's own click, a trusted one,
    // answers it
    test('offers itself on a thread while it’s off, and a person’s click turns it on', async ({ context, worker }) => {
        const page = await openNewReddit(context, THREAD, thread([comment(A, { text: WORDS })]))
        await expect(page.locator(INVITE)).toBeVisible()
        expect(await inviteText(page)).toContain('Reveddit Real-Time note')
        expect(await inviteText(page)).toContain('Keep a copy of the posts and comments you read?')
        expect(await page.evaluate(sel => document.querySelector(sel).nextElementSibling.tagName, INVITE)).toBe(
            'SHREDDIT-COMMENT-TREE',
        )
        // Its button stands clear of the words above it
        const words = await onInvite(page, 'detail', rectOfThis)
        const button = await onInvite(page, 'turn-on', rectOfThis)
        expect(button.y - (words.y + words.height)).toBeCloseTo(8, 0)
        // A click a script makes does nothing
        await onInvite(page, 'turn-on', press)
        await page.waitForTimeout(500)
        expect(await archiveOn(worker)).toBe(false)
        await clickInvite(page, 'turn-on')
        await expect.poll(() => archiveOn(worker)).toBe(true)
        await expect.poll(() => inviteText(page)).toContain('Copies of the posts and comments you read are on')
        // And the thread's comments are kept from then on
        await expect.poll(() => kept(worker), SAVED).toEqual({ [A]: POST })
    })

    test('closes its offer for good by a person’s click on its ×, in the other threads open too', async ({
        context,
        worker,
    }) => {
        const other = await openNewReddit(
            context,
            OTHER_THREAD,
            thread([comment(B, { post: OTHER_POST })], { post: OTHER_POST }),
        )
        await expect(other.locator(INVITE)).toBeVisible()
        const page = await openNewReddit(context, THREAD, thread([comment(A)]))
        await expect(page.locator(INVITE)).toBeVisible()
        await clickInvite(page, 'close')
        await expect(page.locator(INVITE)).toHaveCount(0)
        await expect(other.locator(INVITE)).toHaveCount(0)
        const again = await openNewReddit(context, THREAD, thread([comment(A)]))
        await again.waitForTimeout(2000)
        await expect(again.locator(INVITE)).toHaveCount(0)
        expect(await archiveOn(worker)).toBe(false)
    })

    // Its box starts where old reddit's comments do and ends where their words
    // do, whatever reddit's reset does to margins, and stops at a sidebar as
    // long as the page, which reddit floats beside it, so its × is never on it
    test("lines its offer up with old reddit's comments, no wider than their words, and beside the sidebar", async ({
        context,
    }) => {
        const layout =
            OLD_REDDIT_LAYOUT +
            '<style>body, div, p { margin: 0; padding: 0 } .content { margin: 7px 5px 0 }' +
            ' .side { float: right; width: 300px; height: 3000px; margin: 0 5px }' +
            ' .md { max-width: 840px }</style><div class="side"></div>'
        const words = 'Words enough to fill a line of the widest that old reddit draws a comment. '.repeat(4)
        const page = await open(
            context,
            `https://old.reddit.com${THREAD}`,
            `<!doctype html><html><body>${layout}${oldThread([oldComment(A, { text: words })])}</body></html>`,
        )
        await expect(page.locator(INVITE)).toBeVisible()
        const boxOf = selector =>
            page.locator(selector).evaluate(el => {
                const { left, right, top } = el.getBoundingClientRect()
                return { left, right, top }
            })
        for (const width of [1600, 900]) {
            await page.setViewportSize({ width, height: 800 })
            const note = await onInvite(page, 'note', rectOfThis)
            const first = await boxOf('.thing.comment')
            const text = await boxOf('.thing.comment .md')
            const side = await boxOf('.side')
            expect(note.x).toBeCloseTo(first.left, 0)
            // 5px of margin on the sidebar's side
            expect(note.x + note.width).toBeCloseTo(Math.min(text.right, side.left - 5), 0)
            expect(first.top - (note.y + note.height)).toBeCloseTo(8, 0)
            // Wide enough for the words' whole width at the first, and not at the second
            expect(text.right < side.left).toBe(width === 1600)
        }
    })

    test('keeps each thread’s comments under it through moves within the page and back, and fills only its own', async ({
        context,
        worker,
    }) => {
        await turnOn(worker)
        await readFirst(context, worker)
        const page = await openNewReddit(context, THREAD, thread([comment(A, { kind: 'removed' })]))
        await expect(page.locator(KEPT)).toHaveCount(1)
        await startRouter(page)
        // Thread B shows its own comment, and a tombstone claiming A's id under B
        await visit(
            page,
            OTHER_THREAD,
            postElement(OTHER_POST),
            commentTree([comment(B, { post: OTHER_POST }), comment(A, { kind: 'removed', post: OTHER_POST })], {
                post: OTHER_POST,
            }),
        )
        await expect.poll(() => kept(worker), SAVED).toEqual({ [A]: POST, [B]: OTHER_POST })
        await settle(page)
        await expect(page.locator(KEPT)).toHaveCount(0)
        // Back: Reddit puts thread A's elements back, its copy still in place, once
        await page.goBack()
        await expect(page.locator(KEPT)).toHaveCount(1)
        await page.waitForTimeout(4000)
        await expect(page.locator(KEPT)).toHaveCount(1)
        expect((await keptCopies(page)).map(copy => copy.text)).toEqual([expect.stringContaining(WORDS)])
    })

    test('reads a tree Reddit unpacks from its template after the page loads', async ({ context, worker }) => {
        await turnOn(worker)
        await readFirst(context, worker)
        const page = await openNewReddit(
            context,
            THREAD,
            packedThread([comment(B, { text: 'Unpacked words' }), comment(A, { kind: 'removed' })]),
        )
        await settle(page)
        await expect(page.locator(KEPT)).toHaveCount(0)
        await page.evaluate(() => {
            const packed = document.querySelector('template#deferred-comments')
            packed.replaceWith(packed.content.cloneNode(true))
        })
        await expect(page.locator(KEPT)).toBeVisible()
        await expect.poll(() => kept(worker), SAVED).toEqual({ [A]: POST, [B]: POST })
    })

    test('fills a tombstone in a batch of comments that loads later', async ({ context, worker }) => {
        await turnOn(worker)
        await readFirst(context, worker)
        const page = await openNewReddit(context, THREAD, thread([comment(B)]))
        await settle(page)
        await page.evaluate(
            late => {
                const box = document.createElement('div')
                box.innerHTML = late
                document.querySelector('shreddit-comment-tree').append(...box.childNodes)
            },
            comment(A, { kind: 'removed' }) + comment('t1_ccc'),
        )
        await expect(page.locator(KEPT)).toBeVisible()
        await expect.poll(() => kept(worker), SAVED).toEqual({ [A]: POST, [B]: POST, t1_ccc: POST })
    })

    test('the options page turns it on and sets its days at once, and clears only after asking', async ({
        worker,
        openPage,
        installed,
    }) => {
        const options = await installed()
        const page = await openPage('options.html')
        const settings = () =>
            worker.evaluate(() => chrome.storage.local.get('personal_archive').then(r => r.personal_archive))
        // Each control by the words tied to it (12-19)
        const box = page.getByLabel('Keep a private copy of posts and comments you read')
        await expect(box).not.toBeChecked()
        await box.check()
        await expect.poll(settings).toMatchObject({ on: true, days: 30 })
        await page.getByLabel('Keep each copy for').selectOption('7')
        await expect.poll(settings).toMatchObject({ on: true, days: 7 })
        // Profile pages only by a choice of the person's, off until then (Step 4)
        const profiles = page.getByLabel('Also keep the ones on every profile page you open')
        await expect(profiles).not.toBeChecked()
        await profiles.check()
        await expect.poll(settings).toMatchObject({ on: true, days: 7, profiles: true })
        // Kept in this browser, apart from the synced options
        expect(await worker.evaluate(() => chrome.storage.sync.get('options').then(r => r.options))).toEqual(options)
        await expect(page.locator('#personal-archive').getByText('None yet', { exact: true })).toBeVisible()
        await page.getByRole('button', { name: 'Clear all copies' }).click()
        const dialog = page.getByRole('dialog', { name: 'Clear all copies' })
        await expect(dialog).toBeVisible()
        await dialog.getByRole('button', { name: 'Cancel' }).click()
        expect((await settings()).resetAt).toBe(0)
        await page.getByRole('button', { name: 'Clear all copies' }).click()
        await dialog.getByRole('button', { name: 'Clear', exact: true }).click()
        await expect.poll(async () => (await settings()).resetAt).toBeGreaterThan(0)
    })

    test('reads a 5,000-comment thread without a long task, keeping its cap, while the page scrolls', async ({
        context,
        worker,
    }) => {
        test.setTimeout(90000)
        await turnOn(worker)
        const many = Array.from({ length: 5000 }, (_, i) =>
            comment(`t1_p${i.toString(36)}`, { text: `Comment ${i}: ${'some words, '.repeat(12)}` }),
        )
        // Long tasks once the page has loaded: the archive's reading would be among them
        await context.addInitScript(() => {
            window.__longTasks = []
            new PerformanceObserver(list => {
                for (const entry of list.getEntries()) window.__longTasks.push(entry)
            }).observe({ type: 'longtask', buffered: true })
        })
        const page = await openNewReddit(context, THREAD, thread(many))
        await page.waitForLoadState('load')
        // A long task for the watch to see: Chromium 161 parses even this page in short
        // ones, and can miss one while a page loads. In a timer, as the watch never
        // counts what evaluate itself runs
        await page.evaluate(
            () =>
                new Promise(done =>
                    setTimeout(() => {
                        const end = performance.now() + 100
                        while (performance.now() < end);
                        done()
                    }),
                ),
        )
        const loadedAt = await page.evaluate(() => performance.now())
        for (let i = 0; i < 20; i++) {
            await page.mouse.wheel(0, 1500)
            await page.waitForTimeout(100)
        }
        await expect.poll(async () => Object.keys(await kept(worker)).length, { timeout: 60000 }).toBe(3000)
        const [before, late] = await page.evaluate(
            after => [
                window.__longTasks.filter(t => t.startTime <= after).length,
                window.__longTasks.filter(t => t.startTime > after).map(t => Math.round(t.duration)),
            ],
            loadedAt + 500,
        )
        // The one made above, so the watch on long tasks works
        expect(before).toBeGreaterThan(0)
        expect(late).toEqual([])
        expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
    })

    test('puts back a removed chain of two that the thread now leaves out, on its own, its reply shown, and checks each', async ({
        context,
        worker,
    }) => {
        test.setTimeout(60000)
        await turnOn(worker)
        const first = await openNewReddit(
            context,
            THREAD,
            thread([comment(A, { text: WORDS, replies: comment(REPLY, { parent: A, text: 'A reply' }) }), comment(B)]),
        )
        await expect.poll(() => kept(worker), SAVED).toEqual({ [A]: POST, [REPLY]: POST, [B]: POST })
        await first.close()
        // Removed with its only reply, so the thread shows neither (Phase 0,
        // result 1), and each one's own page shows a moderator's removal
        for (const id of [A, REPLY]) {
            await context.route(`https://www.reddit.com/r/pics/comments/abc123/comment/${id.slice(3)}/**`, route =>
                route.fulfill({
                    contentType: 'text/html',
                    body: commentPage(id, { kind: 'removed', parent: id === REPLY ? A : undefined }),
                }),
            )
        }
        const page = await openNewReddit(context, THREAD, thread([comment(B)]))
        await expect
            .poll(() => noteText(page), { timeout: 15000 })
            .toContain("2 comments you read here aren't shown on Reddit now")
        const placedFirst = page.locator(`.rev-inserted-comment[data-rev-id="${A}"]`)
        const placedReply = placedFirst.locator(`.rev-rec-children .rev-inserted-comment[data-rev-id="${REPLY}"]`)
        await expect(placedReply).toBeVisible({ timeout: 30000 })
        await expect(placedFirst).toBeVisible()
        await expect
            .poll(() => noteText(page), { timeout: 30000 })
            .toContain("Reddit's pages say moderators removed 2 comments")
        expect((await keptCopies(page)).map(copy => copy.text)).toEqual([
            expect.stringMatching(new RegExp(`Removed by moderators.*${WORDS}`)),
            expect.stringMatching(/Removed by moderators.*A reply/),
        ])
        // It folds as Reddit's comments do: its words and its reply hide
        await onPlacedCopy(page, A, 'fold', press)
        await expect(placedReply).toBeHidden()
        expect(await onPlacedCopy(page, A, 'body', display)).toBe('none')
        await onPlacedCopy(page, A, 'fold', press)
        await expect(placedReply).toBeVisible()
        expect(await onPlacedCopy(page, A, 'body', display)).toBe('block')
    })

    test("leaves a tombstone where a comment its author deleted was, its reply's copy under it, and again on the next visit", async ({
        context,
        worker,
    }) => {
        test.setTimeout(90000)
        await turnOn(worker)
        const first = await openNewReddit(
            context,
            THREAD,
            thread([
                comment(A, {
                    author: 'changed_mind',
                    text: WORDS,
                    replies: comment(REPLY, { parent: A, text: 'A reply' }),
                }),
                comment(B),
            ]),
        )
        await expect.poll(() => kept(worker), SAVED).toEqual({ [A]: POST, [REPLY]: POST, [B]: POST })
        await first.close()
        // Its author deleted A, and a moderator removed the reply, so the
        // thread shows neither; each one's own page says which
        for (const [id, kind, parent] of [
            [A, 'deleted'],
            [REPLY, 'removed', A],
        ]) {
            await context.route(`https://www.reddit.com/r/pics/comments/abc123/comment/${id.slice(3)}/**`, route =>
                route.fulfill({ contentType: 'text/html', body: commentPage(id, { kind, parent }) }),
            )
        }
        const tombstoneShows = async page => {
            const reply = page.locator(
                `.rev-inserted-comment[data-rev-id="${A}"] .rev-rec-children .rev-inserted-comment[data-rev-id="${REPLY}"]`,
            )
            await expect(reply).toBeVisible({ timeout: 30000 })
            await expect
                .poll(() => onPlacedCopy(page, A, 'label', textOfThis), { timeout: 30000 })
                .toBe('Deleted by its author')
            await expect
                .poll(() => onPlacedCopy(page, REPLY, 'label', textOfThis), { timeout: 30000 })
                .toBe('Removed by moderators')
            const [tombstone, copy] = (await keptCopies(page)).map(shown => shown.text)
            expect(tombstone).toContain('[deleted]')
            expect(tombstone).toContain('Your copy is gone with it.')
            expect(tombstone).not.toMatch(new RegExp(`${WORDS}|changed_mind`))
            expect(copy).toContain('A reply')
        }
        const second = await openNewReddit(context, THREAD, thread([comment(B)]))
        await tombstoneShows(second)
        await second.close()
        // All the store keeps of A: where it was, for its tombstone
        const bare = await worker.evaluate(async id => {
            const db = await new Promise((resolve, reject) => {
                const r = indexedDB.open('personal-archive')
                r.onsuccess = () => resolve(r.result)
                r.onerror = () => reject(r.error)
            })
            const record = await new Promise(resolve => {
                const r = db.transaction('comments').objectStore('comments').get(id)
                r.onsuccess = () => resolve(r.result)
            })
            db.close()
            return record
        }, A)
        expect(bare).toMatchObject({ id: A, post: POST, author: '', html: '', deletedAt: expect.any(Number) })
        expect(JSON.stringify(bare)).not.toMatch(new RegExp(`${WORDS}|changed_mind`))
        const third = await openNewReddit(context, THREAD, thread([comment(B)]))
        await tombstoneShows(third)
        expect(await noteText(third)).toContain("1 comment you read here isn't shown on Reddit now")
    })

    test('keeps and shows copies on sh.reddit.com, new reddit for an account set to old reddit', async ({
        context,
        worker,
    }) => {
        await turnOn(worker)
        const first = await openNewReddit(context, THREAD, thread([comment(A, { text: WORDS })]), 'sh.reddit.com')
        await expect.poll(() => kept(worker), SAVED).toEqual({ [A]: POST })
        await first.close()
        const page = await openNewReddit(
            context,
            THREAD,
            thread([comment(A, { kind: 'removed', replies: comment(REPLY, { parent: A, text: 'A reply' }) })]),
            'sh.reddit.com',
        )
        await expect(page.locator(KEPT)).toBeVisible()
        expect((await keptCopies(page)).map(copy => copy.text)).toEqual([expect.stringContaining(WORDS)])
    })

    // A was read between B and C, its score between theirs, and the thread
    // now leaves it out. Its own page answers its check as a removal.
    const STICKY = 't1_sticky'
    const C = 't1_ccc'
    const answersCheckOf = (context, id, parent) =>
        context.route(`https://www.reddit.com/r/pics/comments/abc123/comment/${id.slice(3)}/**`, route =>
            route.fulfill({ contentType: 'text/html', body: commentPage(id, { kind: 'removed', parent }) }),
        )
    const answersCheckOfA = context => answersCheckOf(context, A)

    test('puts a copy back below the sticky, where the sort puts it, lined up with the comments beside it', async ({
        context,
        worker,
    }) => {
        test.setTimeout(60000)
        await turnOn(worker)
        const comments = [
            comment(STICKY, { stickied: true, score: 1 }),
            comment(B, { score: 50 }),
            comment(C, { score: 2 }),
        ]
        const first = await openNewReddit(
            context,
            THREAD,
            thread([...comments.slice(0, 2), comment(A, { text: WORDS, score: 10 }), comments[2]]),
        )
        await expect.poll(() => kept(worker), SAVED).toMatchObject({ [A]: POST, [B]: POST, [C]: POST })
        await first.close()
        await answersCheckOfA(context)
        const page = await openNewReddit(context, THREAD, NEW_REDDIT_LAYOUT + thread(comments, { sort: 'CONFIDENCE' }))
        const placed = page.locator(`.rev-inserted-comment[data-rev-id="${A}"]`)
        await expect(placed).toBeVisible({ timeout: 30000 })
        expect(await idsIn(page, 'shreddit-comment-tree')).toEqual([STICKY, B, A, C])
        // It starts where they do, its box where their words do, and its fold
        // is in the middle of their column of avatars
        const beside = page.locator(`shreddit-comment[thingid="${B}"]`)
        const edge = await beside.evaluate(leftOf)
        expect(await placed.evaluate(leftOf)).toBeCloseTo(edge, 0)
        expect(await onPlacedCopy(page, A, 'copy', leftOf)).toBeCloseTo(
            await beside.locator('[slot="comment"] > div').evaluate(leftOf),
            0,
        )
        expect(await onPlacedCopy(page, A, 'fold', middleOf)).toBeCloseTo(edge + 16, 0)
    })

    test('lists a copy it puts back in the note above the comments, with its bullet beside the first of the lines it wraps onto', async ({
        context,
        worker,
    }) => {
        test.setTimeout(60000)
        await turnOn(worker)
        const long =
            'A comment long enough that its line in the note above the comments wraps onto a second line, then a third'
        const first = await openNewReddit(context, THREAD, thread([comment(A, { text: long }), comment(B)]))
        await expect.poll(() => kept(worker), SAVED).toMatchObject({ [A]: POST, [B]: POST })
        await first.close()
        await answersCheckOfA(context)
        const page = await openNewReddit(context, THREAD, thread([comment(B)]))
        await expect
            .poll(() => noteText(page), { timeout: 30000 })
            .toContain("Reddit's page says moderators removed 1 comment")
        expect(await noteText(page)).toContain('Your copy is back in its place:')
        // A narrow column, where its line wraps
        await page.addStyleTag({ content: '.rev-archive-note { width: 320px }' })
        // The note's list is drawn again just after its words appear, and a read
        // of it just then is answered undefined
        let read
        await expect
            .poll(async () => (read = await onNote(page, 'jump', bulletAndLines))?.lines.length)
            .toBeGreaterThan(1)
        const { lines, bullet } = read
        expect(bullet).toBeGreaterThan(lines[0].top)
        expect(bullet).toBeLessThan(lines[0].bottom)
    })

    test('puts a reply back among the replies Reddit shows, or under a comment it shows none for, lined up with them', async ({
        context,
        worker,
    }) => {
        test.setTimeout(60000)
        await turnOn(worker)
        const D = 't1_ddd'
        const shownReply = comment(REPLY, { parent: B, score: 5 })
        const first = await openNewReddit(
            context,
            THREAD,
            thread([
                comment(B, { score: 50, replies: shownReply + comment(A, { parent: B, text: WORDS, score: 3 }) }),
                comment(C, { score: 2, replies: comment(D, { parent: C, text: 'Words of D', score: 1 }) }),
            ]),
        )
        await expect
            .poll(() => kept(worker), SAVED)
            .toEqual({ [B]: POST, [REPLY]: POST, [A]: POST, [C]: POST, [D]: POST })
        await first.close()
        await answersCheckOf(context, A, B)
        await answersCheckOf(context, D, C)
        const page = await openNewReddit(
            context,
            THREAD,
            NEW_REDDIT_LAYOUT +
                thread([comment(B, { score: 50, replies: shownReply }), comment(C, { score: 2, replyList: false })], {
                    sort: 'CONFIDENCE',
                }),
        )
        const placedA = page.locator(`.rev-inserted-comment[data-rev-id="${A}"]`)
        const placedD = page.locator(
            `shreddit-comment[thingid="${C}"] .rev-rec-children > .rev-inserted-comment[data-rev-id="${D}"]`,
        )
        await expect(placedA).toBeVisible({ timeout: 30000 })
        await expect(placedD).toBeVisible({ timeout: 30000 })
        expect(await idsIn(page, `shreddit-comment[thingid="${B}"] #comment-children`)).toEqual([REPLY, A])
        // Each starts where a reply does, its box where a reply's words do
        const reply = page.locator(`shreddit-comment[thingid="${REPLY}"]`)
        const edge = await reply.evaluate(leftOf)
        const words = await reply.locator('[slot="comment"] > div').evaluate(leftOf)
        expect(edge).toBeCloseTo((await page.locator(`shreddit-comment[thingid="${B}"]`).evaluate(leftOf)) + 32, 0)
        for (const [id, placed] of [
            [A, placedA],
            [D, placedD],
        ]) {
            expect(await placed.evaluate(leftOf)).toBeCloseTo(edge, 0)
            expect(await onPlacedCopy(page, id, 'copy', leftOf)).toBeCloseTo(words, 0)
        }
    })

    for (const onCue of [false, true]) {
        test(`puts a reply back under its own comment where comments draw themselves in their own shadow roots, as on Reddit’s pages of 2025: past its buttons, ahead of its replies, lined up with them${onCue ? ', drawn by Reddit’s script only after the copies go in' : ''}`, async ({
            context,
            worker,
        }) => {
            test.setTimeout(60000)
            await turnOn(worker)
            const D = 't1_ddd'
            const first = await openNewReddit(
                context,
                THREAD,
                thread([
                    comment(B, {
                        score: 50,
                        replies:
                            comment(REPLY, { parent: B, score: 5 }) + comment(A, { parent: B, text: WORDS, score: 3 }),
                    }),
                    comment(C, { score: 2, replies: comment(D, { parent: C, text: 'Words of D', score: 1 }) }),
                ]),
            )
            await expect
                .poll(() => kept(worker), SAVED)
                .toEqual({ [B]: POST, [REPLY]: POST, [A]: POST, [C]: POST, [D]: POST })
            await first.close()
            await answersCheckOf(context, A, B)
            await answersCheckOf(context, D, C)
            // What Reddit's page styles give the parts by their classes: the row
            // of who wrote a comment set off by a margin, "ml-xs", as on those
            // pages, and its words indented in their column
            const styles =
                '<style>shreddit-comment, shreddit-comment-tree { display: block } .ml-xs { margin-left: 8px }' +
                ' [slot="comment"] > div, .md > div { margin: 0 8px }</style>'
            // B shows one of its replies, after the box Reddit opens a reply in; C shows none
            const shown = slottedComment(REPLY, { parent: B, score: 5, attributes: 'slot="children-t1_bbb-0"' })
            const comments = [
                slottedComment(B, { score: 50, replyBox: true, replies: shown }),
                slottedComment(C, { score: 2 }),
            ]
            const page = await openNewReddit(
                context,
                THREAD,
                (onCue ? SLOTTED_COMMENT_ON_CUE : SLOTTED_COMMENT) +
                    styles +
                    thread(comments, { sort: 'CONFIDENCE' }).replaceAll(
                        '<div slot="commentMeta">',
                        '<div slot="commentMeta" class="ml-xs">',
                    ),
            )
            const commentOf = id => page.locator(`shreddit-comment[thingid="${id}"]`)
            const listOf = id => page.locator(`shreddit-comment[thingid="${id}"] > .rev-rec-children`)
            const placedA = page.locator(
                `shreddit-comment[thingid="${B}"] > .rev-rec-children > .rev-inserted-comment[data-rev-id="${A}"]`,
            )
            const placedD = page.locator(
                `shreddit-comment[thingid="${C}"] > .rev-rec-children > .rev-inserted-comment[data-rev-id="${D}"]`,
            )
            await expect(placedA).toBeVisible({ timeout: 30000 })
            await expect(placedD).toBeVisible({ timeout: 30000 })
            if (onCue) {
                // The comments drawn only now, their copies' lists in them already
                await page.evaluate(() => dispatchEvent(new Event('draw-comments')))
                for (const id of [B, C])
                    await expect.poll(() => listOf(id).evaluate(list => !!list.assignedSlot)).toBe(true)
            }
            // Each list in the slot past its comment's buttons, where Reddit opens
            // the box for a reply, after that box where there is one; never in a
            // slot of Reddit's replies, whose own slots stay as they were
            const placeOf = id =>
                listOf(id).evaluate(list => ({
                    slot: list.getAttribute('slot'),
                    shownIn: list.assignedSlot?.name,
                    after: list.previousElementSibling.getAttribute('slot'),
                }))
            expect(await placeOf(B)).toEqual({ slot: 'next-reply', shownIn: 'next-reply', after: 'next-reply' })
            expect(await placeOf(C)).toEqual({ slot: 'next-reply', shownIn: 'next-reply', after: 'actionRow' })
            const reply = commentOf(REPLY)
            expect(await reply.getAttribute('slot')).toBe('children-t1_bbb-0')
            // Below B's buttons, above the reply Reddit shows
            const verticalOf = el => {
                const { top, bottom } = el.getBoundingClientRect()
                return { top, bottom }
            }
            const copyA = await placedA.evaluate(verticalOf)
            const buttons = page.locator(`shreddit-comment[thingid="${B}"] > [slot="actionRow"]`)
            expect(copyA.top).toBeGreaterThanOrEqual((await buttons.evaluate(verticalOf)).bottom)
            expect(copyA.bottom).toBeLessThanOrEqual((await reply.evaluate(verticalOf)).top)
            // Each starts where a reply does, past its comment's column of
            // avatars, its box where a reply's words do, its fold in the middle of
            // the replies' column of avatars, and its list's line where the lines
            // beside a comment's replies run, in the middle of its own column
            const edge = await reply.evaluate(leftOf)
            expect(edge).toBeCloseTo((await commentOf(B).evaluate(leftOf)) + 32, 0)
            const words = (await reply.locator('[slot="comment"] > div').evaluate(leftOf)) - edge
            const lineOf = list =>
                list.evaluate(el => el.getBoundingClientRect().left + parseFloat(getComputedStyle(el, '::before').left))
            for (const [id, parent] of [
                [A, B],
                [D, C],
            ]) {
                const start = (await commentOf(parent).evaluate(leftOf)) + 32
                expect(await page.locator(`.rev-inserted-comment[data-rev-id="${id}"]`).evaluate(leftOf)).toBeCloseTo(
                    start,
                    0,
                )
                expect(await onPlacedCopy(page, id, 'copy', leftOf)).toBeCloseTo(start + words, 0)
                expect(await onPlacedCopy(page, id, 'fold', middleOf)).toBeCloseTo(start + 16, 0)
                expect(await lineOf(listOf(parent))).toBeCloseTo(start - 16, 0)
            }
        })
    }

    test('puts a copy back below the sticky on old reddit, where the sort puts it, lined up with the comments beside it', async ({
        context,
        worker,
    }) => {
        test.setTimeout(60000)
        await turnOn(worker)
        const openOldReddit = shown =>
            open(
                context,
                `https://old.reddit.com${THREAD}`,
                `<!doctype html><html><body>${OLD_REDDIT_LAYOUT}${oldThread(shown, { sort: 'top' })}</body></html>`,
            )
        const comments = [
            oldComment(STICKY, { stickied: true, score: 1 }),
            oldComment(B, { score: 50 }),
            oldComment(C, { score: 2 }),
        ]
        const first = await openOldReddit([
            ...comments.slice(0, 2),
            oldComment(A, { text: WORDS, score: 10 }),
            comments[2],
        ])
        await expect.poll(() => kept(worker), SAVED).toMatchObject({ [A]: POST, [B]: POST, [C]: POST })
        await first.close()
        await answersCheckOfA(context)
        const page = await openOldReddit(comments)
        const placed = page.locator(`.rev-inserted-comment[data-rev-id="${A}"]`)
        await expect(placed).toBeVisible({ timeout: 30000 })
        expect(await idsIn(page, '.commentarea > .sitetable')).toEqual([STICKY, B, A, C])
        const beside = page.locator(`.thing.comment[data-fullname="${B}"]`)
        expect(await placed.evaluate(leftOf)).toBeCloseTo(await beside.evaluate(leftOf), 0)
        expect(await onPlacedCopy(page, A, 'copy', leftOf)).toBeCloseTo(
            await beside.locator(':scope > .entry').evaluate(leftOf),
            0,
        )
        // And the note above them starts where they do
        expect(await onNote(page, 'note', leftOf)).toBeCloseTo(await beside.evaluate(leftOf), 0)
    })

    test("draws a removed copy's words as your own removed comment's are, the same line and tint down the same column, unsure ones too", async ({
        context,
        worker,
    }) => {
        test.setTimeout(90000)
        await turnOn(worker)
        // Yours, as own-status.ts marks it: its words on new reddit, its entry on old
        const OWN = 't1_own'
        const looks = function (el) {
            const style = getComputedStyle(el || this)
            return {
                line: [style.borderLeftStyle, style.borderLeftWidth, style.borderLeftColor],
                tint: style.backgroundColor,
                left: (el || this).getBoundingClientRect().left,
            }
        }
        const sameLook = (copy, own) => {
            expect(copy.line).toEqual(own.line)
            expect(copy.tint).toBe(own.tint)
            expect(copy.left).toBeCloseTo(own.left, 0)
        }
        const first = await openNewReddit(
            context,
            THREAD,
            thread([
                comment(A, { text: WORDS, score: 10 }),
                comment(B, { text: 'Words of B', replies: comment(REPLY, { parent: B }) }),
                comment(C, { text: 'Words of C', score: 2 }),
            ]),
        )
        await expect.poll(() => kept(worker), SAVED).toMatchObject({ [A]: POST, [B]: POST, [C]: POST })
        await first.close()
        // C's own page doesn't come back (the fixture's 404), so its copy
        // stays "Removed or deleted"
        await answersCheckOfA(context)

        // New reddit: B filled under its tombstone, A put back, once checked,
        // and C put back, not known removed
        const yours = comment(OWN, { author: 'you', score: 5 }).replace(
            'slot="comment">',
            'slot="comment" class="rev-removed-highlight">',
        )
        const page = await openNewReddit(
            context,
            THREAD,
            NEW_REDDIT_LAYOUT +
                thread([yours, comment(B, { kind: 'removed', replies: comment(REPLY, { parent: B }) })]),
        )
        await expect(page.locator(`shreddit-comment[thingid="${B}"] ${KEPT}`)).toBeVisible({ timeout: 30000 })
        await expect(page.locator(`.rev-inserted-comment[data-rev-id="${A}"]`)).toBeVisible({ timeout: 30000 })
        await expect
            .poll(() => onPlacedCopy(page, A, 'label', textOfThis), { timeout: 30000 })
            .toBe('Removed by moderators')
        await expect
            .poll(() => onPlacedCopy(page, C, 'label', textOfThis), { timeout: 30000 })
            .toBe('Removed or deleted')
        const own = await page.locator(`shreddit-comment[thingid="${OWN}"] [slot="comment"]`).evaluate(looks)
        sameLook(await onPlacedCopy(page, A, 'body', looks), own)
        sameLook(await onFilledCopy(page, B, 'body', looks), own)
        sameLook(await onPlacedCopy(page, C, 'body', looks), own)
        await page.close()

        // Old reddit: B's "[removed]" filled, A put back, both known removed
        const old = await open(
            context,
            `https://old.reddit.com${THREAD}`,
            `<!doctype html><html><body>${OLD_REDDIT_LAYOUT}${oldThread([
                oldComment(OWN, { author: 'you', score: 5 }).replace(
                    '<div class="entry unvoted">',
                    '<div class="entry unvoted rev-removed-highlight">',
                ),
                oldComment(B, { kind: 'removed' }),
            ])}</body></html>`,
        )
        await expect(old.locator(`.rev-inserted-comment[data-rev-id="${A}"]`)).toBeVisible({ timeout: 30000 })
        await expect(old.locator(`.rev-inserted-comment[data-rev-id="${C}"]`)).toBeVisible({ timeout: 30000 })
        const tombstone = old.locator(`.thing.comment[data-permalink*="/${B.slice(3)}/"]`)
        await expect(tombstone.locator(`> .entry ${KEPT}`)).toBeVisible({ timeout: 30000 })
        // In the tombstone's place, as a placed copy looks: its "[removed]"
        // and its tagline out of sight, the copy's own line where the tagline was
        await expect(tombstone.getByText('[removed]')).toBeHidden()
        await expect(tombstone.locator('> .entry > .tagline')).toBeHidden()
        const onOldFilled = (part, fn) =>
            onCopy(old, part, fn, root => {
                const [at] = nodesWhere(root, node =>
                    (valueOf(node, 'data-permalink') || '').includes(`/${B.slice(3)}/`),
                )
                const [entry] = nodesWhere(at, hasClass('entry'))
                return nodesWhere(entry, hasClass(KEPT.slice(1)))[0]
            })
        expect(await onOldFilled('name', textOfThis)).toBe('u/someone')
        expect(await onOldFilled('fold', textOfThis)).toBe('[–]')
        expect(await onOldFilled('head', display)).toBe('block')
        expect(await onPlacedCopy(old, C, 'label', textOfThis)).toBe('Removed or deleted')
        const ownOld = await old.locator(`.thing.comment[data-fullname="${OWN}"] > .entry`).evaluate(looks)
        sameLook(await onPlacedCopy(old, A, 'body', looks), ownOld)
        sameLook(await onPlacedCopy(old, C, 'body', looks), ownOld)
        const filled = await onCopy(old, 'body', looks, root => {
            const [tombstone] = nodesWhere(root, node =>
                (valueOf(node, 'data-permalink') || '').includes(`/${B.slice(3)}/`),
            )
            const [entry] = nodesWhere(tombstone, hasClass('entry'))
            return nodesWhere(entry, hasClass(KEPT.slice(1)))[0]
        })
        expect(filled.line).toEqual(ownOld.line)
        expect(filled.tint).toBe(ownOld.tint)
    })
})

// The removals page (removals.tsx): what moderators removed after it was read,
// by community, from the copies kept. Records beyond what a routed thread
// keeps are written into the extension's own store once it has made it.
// Step 2: old reddit's comment page of one community, /r/SUB/comments/
test.describe('a community’s comment page', () => {
    const LISTING = 'https://old.reddit.com/r/pics/comments/'
    const MINUTE = 60 * 1000
    // 100 comments, one a minute, posted hours ago, each id rising with its time
    const START = Date.now() - 3 * 60 * MINUTE
    const idOf = i => `t1_n${(1300 + i).toString(36)}`
    const wordsOf = i => `Listed ${i}: ${WORDS}`
    const newestFirst = is => [...is].sort((a, b) => b - a)
    const listingPage = is =>
        `<!doctype html><html><body>${OLD_REDDIT_LAYOUT}` +
        oldListing(
            newestFirst(is).map(i => listed(idOf(i), START + i * MINUTE, { text: wordsOf(i) })),
            { rendered: Date.now(), after: idOf(Math.min(...is)) },
        ) +
        `</body></html>`
    // What the list shows, in order: each comment by its id, each copy as "copy"
    const listOrder = page =>
        page.evaluate(() =>
            [...document.querySelector('#siteTable').children]
                .map(c => c.dataset.fullname || (c.classList.contains('rev-inserted-comment') ? 'copy' : ''))
                .filter(Boolean),
        )
    const REMOVED = 60
    const DELETED = 50

    test('puts back in place what it no longer lists, checks it, and shows a removal on the removals page and a deletion nowhere', async ({
        context,
        worker,
        openPage,
    }) => {
        test.setTimeout(90000)
        await turnOn(worker)
        for (const [i, kind] of [
            [REMOVED, 'removed'],
            [DELETED, 'deleted'],
        ]) {
            await context.route(`https://www.reddit.com/r/pics/comments/abc123/comment/${idOf(i).slice(3)}/**`, route =>
                route.fulfill({ contentType: 'text/html', body: commentPage(idOf(i), { kind }) }),
            )
        }
        // Long tasks once the page has loaded: the archive's reading would be among them
        await context.addInitScript(() => {
            window.__longTasks = []
            new PerformanceObserver(list => {
                for (const entry of list.getEntries()) window.__longTasks.push(entry)
            }).observe({ type: 'longtask', buffered: true })
        })
        const all = Array.from({ length: 100 }, (_, i) => i)
        const first = await open(context, LISTING, listingPage(all))
        await first.waitForLoadState('load')
        const loadedAt = await first.evaluate(() => performance.now())
        await expect.poll(async () => Object.keys(await kept(worker)).length, SAVED).toBe(100)
        expect(
            await first.evaluate(after => window.__longTasks.filter(t => t.startTime > after).length, loadedAt + 500),
        ).toBe(0)
        await first.close()
        await context.unroute(LISTING)

        const page = await open(context, LISTING, listingPage(all.filter(i => i !== REMOVED && i !== DELETED)))
        await expect
            .poll(() => noteText(page), { timeout: 15000 })
            .toContain("2 comments you read in this stretch of r/pics aren't listed now")
        const order = await listOrder(page)
        expect(order.slice(order.indexOf(idOf(REMOVED + 1)), order.indexOf(idOf(REMOVED - 1)) + 1)).toEqual([
            idOf(REMOVED + 1),
            'copy',
            idOf(REMOVED - 1),
        ])
        expect(order.slice(order.indexOf(idOf(DELETED + 1)), order.indexOf(idOf(DELETED - 1)) + 1)).toEqual([
            idOf(DELETED + 1),
            'copy',
            idOf(DELETED - 1),
        ])
        // Its own checks read each comment's own page
        await expect
            .poll(async () => (await keptCopies(page)).map(copy => copy.text).join(' | '), { timeout: 30000 })
            .toMatch(/Removed by moderators.*Listed 60/)
        await expect
            .poll(async () => (await keptCopies(page)).map(copy => copy.text).join(' | '), { timeout: 30000 })
            .toContain('Deleted by its author')
        const texts = (await keptCopies(page)).map(copy => copy.text)
        expect(texts.join(' | ')).not.toContain(wordsOf(DELETED))
        await expect
            .poll(() => noteText(page), { timeout: 15000 })
            .toContain("Reddit's page says moderators removed 1 comment.")
        expect(await noteText(page)).toContain('1 comment was deleted by its author, so its copy is gone.')
        expect(Object.keys(await kept(worker))).not.toContain(idOf(DELETED))

        const removals = await openPage('removals.html')
        await expect(removals.locator('li').first()).toHaveText(/^r\/pics\s*1 removed$/)
        await expect(removals.getByText(wordsOf(REMOVED))).toBeVisible()
        await expect(removals.getByText(wordsOf(DELETED))).toHaveCount(0)
    })
})

// Step 4: a person's profile page, kept while the profiles switch is on, and
// read again: its posts tab with no sort is kept from but never judged, as its
// order isn't by time, and its comments tab with no sort is judged as sorted
// new (SUBREDDIT-REMOVALS-PLAN-2026-12.md, Step 4's end-to-end tests)
test.describe('a person’s profile page', () => {
    const OWNER = 'someone'
    const MINUTE = 60 * 1000
    // Their comments and posts, one a minute, posted hours ago, each id rising with its time
    const START = Date.now() - 3 * 60 * MINUTE
    const commentIdOf = i => `t1_m${(1300 + i).toString(36)}`
    const postIdOf = i => `t3_m${(1300 + i).toString(36)}`
    const timeOf = i => START + i * MINUTE
    const commentWords = i => `Comment ${i}: ${WORDS}`
    const newestFirst = is => [...is].sort((a, b) => b - a)
    const ALL = [1, 2, 3, 4, 5]
    const MISSING = 3
    const BUT_ONE = ALL.filter(i => i !== MISSING)
    // Each tab on each site, as the server sends it
    const newTab = {
        comments: is =>
            profileFeed(
                newestFirst(is).map(i =>
                    profileComment(commentIdOf(i), {
                        author: OWNER,
                        created: new Date(timeOf(i)).toISOString().replace(/Z$/, '000+0000'),
                        text: commentWords(i),
                    }),
                ),
            ),
        posts: is =>
            profileFeed(
                newestFirst(is).map(i =>
                    profilePost(postIdOf(i), {
                        author: OWNER,
                        postTitle: `Post ${i}`,
                        created: new Date(timeOf(i)).toISOString(),
                        text: `<p>Post ${i}: ${WORDS}</p>`,
                    }),
                ),
            ),
    }
    const oldTab = {
        comments: is =>
            `<!doctype html><html><body>${OLD_REDDIT_LAYOUT}` +
            oldProfilePage(
                newestFirst(is).map(i => listed(commentIdOf(i), timeOf(i), { author: OWNER, text: commentWords(i) })),
                { rendered: Date.now() },
            ) +
            `</body></html>`,
        posts: is =>
            `<!doctype html><html><body>` +
            oldProfilePage(
                newestFirst(is).map(i => oldPost(postIdOf(i), { author: OWNER, title: `Post ${i}`, created: timeOf(i) })),
                { rendered: Date.now() },
            ) +
            `</body></html>`,
    }
    const COMMENTS_TAB = `/user/${OWNER}/comments/`
    const POSTS_TAB = `/user/${OWNER}/submitted/`
    // What the list shows, in order: each item by its id, each copy as "copy"
    const listOrder = page =>
        page.evaluate(() => {
            const shown = []
            const walk = parent => {
                for (const child of parent.children) {
                    if (child.localName === 'article') {
                        const item = child.firstElementChild
                        shown.push(item.getAttribute('comment-id') || item.id)
                    } else if (child.classList.contains('thing')) shown.push(child.dataset.fullname)
                    else if (child.classList.contains('rev-inserted-comment')) shown.push('copy')
                    else walk(child)
                }
            }
            walk(document.querySelector('shreddit-feed') || document.querySelector('#siteTable'))
            return shown
        })

    for (const site of ['www.reddit.com', 'old.reddit.com']) {
        test(`keeps from the posts tab with no sort and never judges it, and judges the comments tab with no sort, on ${site}`, async ({
            context,
            worker,
        }) => {
            test.setTimeout(90000)
            await worker.evaluate(() =>
                chrome.storage.local.set({
                    personal_archive: { on: true, days: 30, resetAt: 0, profiles: true },
                    last_logged_in_user: 'me',
                }),
            )
            // The missing comment's own page, as its check reads it
            await context.route(
                `https://www.reddit.com/r/pics/comments/abc123/comment/${commentIdOf(MISSING).slice(3)}/**`,
                route => route.fulfill({ contentType: 'text/html', body: commentPage(commentIdOf(MISSING), { kind: 'removed' }) }),
            )
            const visit = async (path, tab, is) => {
                const url = `https://${site}${path}`
                await context.unroute(url)
                return site === 'old.reddit.com'
                    ? open(context, url, oldTab[tab](is))
                    : openNewReddit(context, path, newTab[tab](is))
            }
            const first = await visit(POSTS_TAB, 'posts', ALL)
            await expect.poll(async () => Object.keys(await keptPosts(worker)).length, SAVED).toBe(ALL.length)
            await first.close()
            const seenFirst = (await keptPosts(worker))[postIdOf(1)]
            const posts = await visit(POSTS_TAB, 'posts', BUT_ONE)
            // Kept from: what it lists is seen again
            await expect.poll(async () => (await keptPosts(worker))[postIdOf(1)], SAVED).toBeGreaterThan(seenFirst)
            expect(await listOrder(posts)).toEqual(newestFirst(BUT_ONE).map(postIdOf))
            expect(await noteText(posts)).toBe('')
            await posts.close()

            const before = await visit(COMMENTS_TAB, 'comments', ALL)
            await expect.poll(async () => Object.keys(await kept(worker)).length, SAVED).toBe(ALL.length)
            await before.close()
            const comments = await visit(COMMENTS_TAB, 'comments', BUT_ONE)
            await expect
                .poll(() => noteText(comments), { timeout: 15000 })
                .toContain("1 comment you read on u/someone's profile isn't listed now")
            expect(await listOrder(comments)).toEqual([commentIdOf(5), commentIdOf(4), 'copy', commentIdOf(2), commentIdOf(1)])
            // Its check reads its own page
            await expect
                .poll(async () => (await keptCopies(comments)).map(copy => copy.text).join(' | '), { timeout: 30000 })
                .toMatch(new RegExp(`Removed by moderators.*${commentWords(MISSING)}`))
            await comments.close()
        })
    }
})

test.describe('the removals page', () => {
    const DAY = 24 * 60 * 60 * 1000
    const NAME = 'Removed posts and comments you read'
    const FORGET = { name: 'Forget this copy' }
    const removal = (id, post, subreddit, removedAt) => ({
        id,
        post,
        parent: post,
        subreddit,
        author: 'someone',
        created: removedAt - 3 * DAY,
        html: `<p>Words of ${id}</p>`,
        firstSeen: removedAt - DAY,
        readAt: removedAt - DAY,
        lastSeen: removedAt,
        bytes: 200,
        removedAt,
        how: 'check',
    })
    // In the worker, which opens the store as the extension made it
    const seed = (worker, comments, threads = []) =>
        worker.evaluate(
            async ([comments, threads]) => {
                const db = await new Promise((resolve, reject) => {
                    const r = indexedDB.open('personal-archive')
                    r.onsuccess = () => resolve(r.result)
                    r.onerror = () => reject(r.error)
                })
                await new Promise((resolve, reject) => {
                    const tx = db.transaction(['comments', 'threads'], 'readwrite')
                    comments.forEach(c => tx.objectStore('comments').put(c))
                    threads.forEach(t => tx.objectStore('threads').put(t))
                    tx.oncomplete = resolve
                    tx.onerror = () => reject(tx.error)
                })
                db.close()
            },
            [comments, threads],
        )
    // A post's copy (Step 3), with the posts' running total, as the store keeps them
    const seedPosts = (worker, posts) =>
        worker.evaluate(async posts => {
            const db = await new Promise((resolve, reject) => {
                const r = indexedDB.open('personal-archive')
                r.onsuccess = () => resolve(r.result)
                r.onerror = () => reject(r.error)
            })
            await new Promise((resolve, reject) => {
                const tx = db.transaction(['posts', 'totals'], 'readwrite')
                posts.forEach(p => tx.objectStore('posts').put(p))
                tx.objectStore('totals').put(
                    { count: posts.length, bytes: posts.reduce((sum, p) => sum + p.bytes, 0) },
                    'posts',
                )
                tx.oncomplete = resolve
                tx.onerror = () => reject(tx.error)
            })
            db.close()
        }, posts)
    // The comments kept, by id, with their community
    const communitiesKept = worker =>
        worker.evaluate(async () => {
            const db = await new Promise((resolve, reject) => {
                const r = indexedDB.open('personal-archive')
                r.onsuccess = () => resolve(r.result)
                r.onerror = () => reject(r.error)
            })
            const all = await new Promise(resolve => {
                const r = db.transaction('comments').objectStore('comments').getAll()
                r.onsuccess = () => resolve(r.result)
            })
            db.close()
            return Object.fromEntries(all.map(c => [c.id, c.subreddit]))
        })
    // The extension makes its store at the page's first read
    const madeEmpty = async openPage => {
        const page = await openPage('removals.html')
        await expect(
            page.getByText('None yet. When moderators or Reddit remove a post or comment you read, it shows here.'),
        ).toBeVisible()
        await page.close()
    }
    const ask = Array.from({ length: 60 }, (_, i) =>
        removal(`t1_q${i.toString(36)}`, 't3_ask', 'AskHistorians', Date.now() - DAY - i * 1000),
    )

    test('lists removals by community, one or all, 50 at a time, and forgets a copy, which leaves an open thread too, and a community', async ({
        context,
        worker,
        openPage,
    }) => {
        test.setTimeout(60000)
        await turnOn(worker)
        await readFirst(context, worker)
        // A's tombstone, the next time: found removed, its copy in its place
        const threadPage = await openNewReddit(context, THREAD, thread([comment(A, { kind: 'removed' })]))
        await expect(threadPage.locator(KEPT)).toBeVisible()
        await seed(worker, ask, [
            {
                post: 't3_ask',
                subreddit: 'AskHistorians',
                lastVisit: Date.now() - DAY,
                count: 60,
                bytes: 12000,
                title: 'Why did the Romans build roads?',
            },
        ])
        const page = await openPage('removals.html')
        await expect(page.getByRole('heading', { name: NAME })).toBeVisible()
        await expect(page.getByRole('button', FORGET)).toHaveCount(50)
        // The newest removal's community first
        const communities = page.locator('li')
        await expect(communities).toHaveText([/^r\/pics\s*1 removed$/, /^r\/AskHistorians\s*60 removed$/])
        // A first, newest found: its words as kept, the thread's title, how it was found
        await expect(page.locator('.md-body').first()).toHaveText(WORDS)
        await expect(page.getByText('On: Why was my post removed by moderators?')).toBeVisible()
        await expect(
            page.getByText(/Found removed .+ ago, where the thread showed a moderator's removal\./),
        ).toBeVisible()
        await expect(page.getByText('On: Why did the Romans build roads?').first()).toBeVisible()
        await expect(page.getByText(/Found removed 1 day ago, by its own page on Reddit\./).first()).toBeVisible()
        // Its words in red, as the copies on Reddit's pages are
        expect(
            await page
                .locator('.md-body')
                .first()
                .evaluate(el => getComputedStyle(el).borderLeftColor),
        ).toBe('rgb(255, 88, 91)')
        await page.getByRole('button', { name: 'show more' }).click()
        await expect(page.getByRole('button', FORGET)).toHaveCount(61)
        await expect(page.getByRole('button', { name: 'show more' })).toHaveCount(0)
        // One community, in the address too
        await page.getByRole('button', { name: 'r/AskHistorians' }).click()
        await expect(page.getByRole('button', FORGET)).toHaveCount(50)
        expect(new URL(page.url()).searchParams.get('sr')).toBe('AskHistorians')
        await expect(page.getByText(WORDS)).toHaveCount(0)
        await page.getByRole('button', { name: 'all communities' }).click()
        await expect(page.locator('.md-body').first()).toHaveText(WORDS)
        expect(new URL(page.url()).searchParams.get('sr')).toBeNull()
        // Forgetting A's copy takes it down in the open thread too, giving
        // back Reddit's tombstone, never as its author's deletion
        await page.getByRole('button', FORGET).first().click()
        await expect(page.getByText(WORDS)).toHaveCount(0)
        await expect(threadPage.getByText('Comment removed by moderator')).toBeVisible()
        await expect.poll(() => keptCopies(threadPage)).toEqual([])
        expect(await communitiesKept(worker)).not.toHaveProperty(A)
        // A community whole, after asking
        await page.getByRole('button', { name: 'r/AskHistorians' }).click()
        await page.getByRole('button', { name: 'Forget all copies from r/AskHistorians' }).click()
        const dialog = page.getByRole('dialog', { name: 'Forget all copies from r/AskHistorians' })
        await expect(dialog).toBeVisible()
        await expect(dialog).toContainText("not only the ones shown here. It can't be undone.")
        await dialog.getByRole('button', { name: 'forget' }).click()
        await expect(
            page.getByText('None yet. When moderators or Reddit remove a post or comment you read, it shows here.'),
        ).toBeVisible()
        expect(new URL(page.url()).searchParams.get('sr')).toBeNull()
        expect(Object.values(await communitiesKept(worker))).not.toContain('AskHistorians')
    })

    // Step 3: a removed post's own card, in Chromium's layout
    test('shows a removed post as its own card, its link by its domain with no referrer, and forgets it', async ({
        worker,
        openPage,
    }) => {
        await turnOn(worker)
        await madeEmpty(openPage)
        const removedAt = Date.now() - DAY
        await seedPosts(worker, [
            {
                id: 't3_rp',
                subreddit: 'AskHistorians',
                community: 'askhistorians',
                author: 'op',
                created: removedAt - 3 * DAY,
                title: 'Why did the Romans build roads?',
                html: '<p>Words of t3_rp</p>',
                link: 'https://www.example.com/story',
                score: 7,
                firstSeen: removedAt - DAY,
                readAt: removedAt - DAY,
                lastSeen: removedAt,
                bytes: 300,
                removedAt,
                how: 'check',
            },
        ])
        const page = await openPage('removals.html')
        await expect(page.locator('li')).toHaveText([/^r\/AskHistorians\s*1 removed$/])
        await expect(page.getByText('post by u/op in r/AskHistorians')).toBeVisible()
        await expect(page.getByText('Why did the Romans build roads?')).toBeVisible()
        await expect(page.getByText(/^On:/)).toHaveCount(0)
        await expect(page.getByText(/Found removed 1 day ago, by its own page on Reddit\./)).toBeVisible()
        const away = page.getByRole('link', { name: 'example.com' })
        await expect(away).toHaveAttribute('href', 'https://www.example.com/story')
        await expect(away).toHaveAttribute('target', '_blank')
        await expect(away).toHaveAttribute('rel', 'noopener noreferrer')
        expect(await away.evaluate(a => a.referrerPolicy)).toBe('no-referrer')
        await expect(page.getByRole('link', { name: 'Open on Reddit ↗' })).toHaveAttribute(
            'href',
            'https://www.reddit.com/comments/rp',
        )
        // Its words in red, as a comment's are
        await expect(page.locator('.md-body')).toHaveText('Words of t3_rp')
        expect(await page.locator('.md-body').evaluate(el => getComputedStyle(el).borderLeftColor)).toBe(
            'rgb(255, 88, 91)',
        )
        await page.getByRole('button', FORGET).click()
        await expect(
            page.getByText('None yet. When moderators or Reddit remove a post or comment you read, it shows here.'),
        ).toBeVisible()
    })

    test('opens from the popup’s icon, from options, and from the link in a thread’s note', async ({
        context,
        worker,
        openPage,
        extensionId,
    }) => {
        test.setTimeout(60000)
        const at = `chrome-extension://${extensionId}/src/removals.html`
        // No icon while the archive is off
        const off = await openPage('popup.html')
        await expect(off.getByRole('button', { name: 'History' })).toBeVisible()
        await expect(off.getByRole('button', { name: NAME })).toHaveCount(0)
        await turnOn(worker)
        const popup = await openPage('popup.html')
        const [fromPopup] = await Promise.all([
            context.waitForEvent('page'),
            popup.getByRole('button', { name: NAME }).click(),
        ])
        await expect(fromPopup).toHaveURL(at)
        await expect(fromPopup.getByRole('heading', { name: NAME })).toBeVisible()
        const options = await openPage('options.html')
        const [fromOptions] = await Promise.all([
            context.waitForEvent('page'),
            options.getByRole('link', { name: 'See the removed ones ↗' }).click(),
        ])
        await expect(fromOptions).toHaveURL(at)
        // A thread that no longer shows a comment read on it
        await readFirst(context, worker)
        const threadPage = await openNewReddit(context, THREAD, thread([comment(B)]))
        await expect
            .poll(() => noteText(threadPage), { timeout: 15000 })
            .toContain('See the removed posts and comments you read in r/pics')
        const [fromNote] = await Promise.all([
            context.waitForEvent('page'),
            onNote(threadPage, 'more', function () {
                this.querySelector('a').click()
            }),
        ])
        await expect(fromNote).toHaveURL(`${at}?sr=pics`)
        await expect(fromNote.getByRole('heading', { name: 'r/pics' })).toBeVisible()
    })

    test('offers the copies while off with a button of its own, and says none yet once on', async ({
        worker,
        openPage,
    }) => {
        const page = await openPage('removals.html')
        await expect(page.getByText(/^When moderators or Reddit remove a post or comment you read/)).toBeVisible()
        await page.getByRole('button', { name: 'Turn it on' }).click()
        await expect(
            page.getByText('None yet. When moderators or Reddit remove a post or comment you read, it shows here.'),
        ).toBeVisible()
        await expect
            .poll(() => worker.evaluate(() => chrome.storage.local.get('personal_archive').then(r => r.personal_archive)))
            .toMatchObject({ on: true })
    })

    // Options' "Manage ↗" for the people you watch links here (12-19)
    test('lands on the people watched, its box their notifications, from a link that names them', async ({
        worker,
        context,
        extensionId,
    }) => {
        await turnOn(worker)
        const page = await context.newPage()
        await page.setViewportSize({ width: 800, height: 220 })
        await page.goto(`chrome-extension://${extensionId}/src/removals.html#watched`)
        const heading = page.getByRole('heading', { name: 'People you watch' })
        await expect(heading).toBeVisible()
        await expect.poll(async () => (await heading.boundingBox()).y).toBeLessThan(40)
        const box = page.getByLabel('Notify me of their removed posts and comments')
        await expect(box).toBeChecked()
        await box.uncheck()
        await expect
            .poll(() => worker.evaluate(() => chrome.storage.local.get('personal_archive').then(r => r.personal_archive)))
            .toMatchObject({ watchNotify: false })
    })

    test('opens quickly with 5,000 copies kept', async ({ worker, openPage }) => {
        test.setTimeout(60000)
        await turnOn(worker)
        await madeEmpty(openPage)
        const many = Array.from({ length: 5000 }, (_, i) =>
            removal(
                `t1_n${i.toString(36)}`,
                `t3_p${(i % 250).toString(36)}`,
                `sub${i % 25}`,
                Date.now() - DAY - i * 1000,
            ),
        )
        await seed(worker, many)
        const started = Date.now()
        const page = await openPage('removals.html')
        await expect(page.getByRole('button', FORGET)).toHaveCount(50)
        const took = Date.now() - started
        await expect(page.locator('li')).toHaveCount(25)
        console.log(`removals page with 5,000 copies: ${took} ms to its first 50`)
        expect(took).toBeLessThan(3000)
    })

    test('upgrades 0.0.6.0’s store before it first answers, its records untouched but for their community', async ({
        worker,
        openPage,
    }) => {
        test.setTimeout(90000)
        const COUNT = 20000
        // Version 1 as 0.0.6.0 made it, before this version opens it
        await worker.evaluate(async count => {
            const db = await new Promise((resolve, reject) => {
                const r = indexedDB.open('personal-archive', 1)
                r.onupgradeneeded = () => {
                    const store = r.result.createObjectStore('comments', { keyPath: 'id' })
                    store.createIndex('post', 'post')
                    store.createIndex('lastSeen', 'lastSeen')
                    r.result.createObjectStore('threads', { keyPath: 'post' }).createIndex('lastVisit', 'lastVisit')
                }
                r.onsuccess = () => resolve(r.result)
                r.onerror = () => reject(r.error)
            })
            await new Promise((resolve, reject) => {
                const tx = db.transaction('comments', 'readwrite')
                const now = Date.now()
                for (let i = 0; i < count; i++) {
                    tx.objectStore('comments').put({
                        id: `t1_v${i.toString(36)}`,
                        post: `t3_t${(i % 500).toString(36)}`,
                        parent: `t3_t${(i % 500).toString(36)}`,
                        subreddit: 'pics',
                        author: 'someone',
                        created: now - 3 * 86400000,
                        html: `<p>${'Words read before, '.repeat(20)}</p>`,
                        firstSeen: now - 86400000,
                        readAt: now - 86400000,
                        lastSeen: now - 86400000,
                        bytes: 600,
                        ...(i % 10 === 0 && { removedAt: now - i, checkedAt: now - i }),
                    })
                }
                tx.oncomplete = resolve
                tx.onerror = () => reject(tx.error)
            })
            db.close()
        }, COUNT)
        await turnOn(worker)
        const started = Date.now()
        const page = await openPage('removals.html')
        // Within the bound below: the upgrade takes about 4 seconds alone, and
        // longer beside the other tests
        await expect(page.getByRole('button', FORGET)).toHaveCount(50, { timeout: 15000 })
        const took = Date.now() - started
        console.log(`version 1 to 2 with ${COUNT.toLocaleString('en-US')} comments: ${took} ms to the page's first 50`)
        await expect(page.locator('li')).toHaveText([/^r\/pics\s*2,000 removed$/])
        const after = await worker.evaluate(async () => {
            const db = await new Promise((resolve, reject) => {
                const r = indexedDB.open('personal-archive')
                r.onsuccess = () => resolve(r.result)
                r.onerror = () => reject(r.error)
            })
            const tx = db.transaction(['comments', 'threads'])
            const comments = tx.objectStore('comments')
            const found = {
                version: db.version,
                stores: Array.from(db.objectStoreNames).sort(),
                indexes: Array.from(comments.indexNames).sort(),
                count: await new Promise(resolve => (comments.count().onsuccess = e => resolve(e.target.result))),
                first: await new Promise(resolve => (comments.get('t1_v0').onsuccess = e => resolve(e.target.result))),
            }
            db.close()
            return found
        })
        expect(after).toMatchObject({
            version: 2,
            stores: ['comments', 'posts', 'stretches', 'threads', 'totals'],
            indexes: ['authorCreated', 'communityCreated', 'goneAt', 'lastSeen', 'post', 'removedAt'],
            count: COUNT,
        })
        expect(after.first).toMatchObject({
            id: 't1_v0',
            community: 'pics',
            authorKey: 'someone',
            removedAt: expect.any(Number),
            checkedAt: expect.any(Number),
            bytes: 600,
        })
        expect(after.first).not.toHaveProperty('how')
        expect(took).toBeLessThan(15000)
    })

    // "Copy a note for u/AUTHOR" (Step 4's "Telling them"): a moderator's
    // removal, never Reddit's own, in words its author can paste
    test("copies a note for a moderator's removal to its author, and offers none for Reddit's own", async ({
        worker,
        openPage,
    }) => {
        await turnOn(worker)
        await madeEmpty(openPage)
        const at = Date.now() - DAY
        await seed(worker, [
            { ...removal('t1_mod', 't3_one', 'pics', at), authorKey: 'someone' },
            { ...removal('t1_red', 't3_one', 'pics', at - 1000), author: 'other', authorKey: 'other', byReddit: true },
        ])
        const page = await openPage('removals.html')
        // Chromium grants no clipboard access to extension pages under test
        await page.evaluate(() => {
            navigator.clipboard.writeText = async text => {
                window.__copied = text
            }
        })
        await expect(page.getByRole('button', FORGET)).toHaveCount(2)
        await expect(page.getByRole('button', { name: /^Copy a note/ })).toHaveCount(1)
        await page.getByRole('button', { name: 'Copy a note for u/someone' }).click()
        await expect(page.getByRole('status').filter({ hasText: 'Copied' })).toHaveText(
            'Copied. Paste it in a message to them.',
        )
        expect(await page.evaluate(() => window.__copied)).toMatch(
            /^Your comment in r\/pics from [A-Z][a-z]+ \d{1,2}(, \d{4})? was removed by moderators\. Reddit may still show it to you, but not to others\. I saw it with Reveddit Real-Time: https:\/\/www\.reveddit\.com\/add-ons\/real-time\/$/,
        )
    })

    // "See it in its thread" (PLAN-0.0.6.2-2026-12.md, 3a): the thread as
    // read, from the copies alone, in a tab of its own
    const threadCopy = (id, parent, minute, changes = {}) => ({
        id,
        post: 't3_tv',
        parent,
        subreddit: 'pics',
        community: 'pics',
        author: 'someone',
        authorKey: 'someone',
        created: Date.now() - 3 * DAY + minute * 60000,
        score: 5,
        html: `<p>Words of ${id}</p>`,
        firstSeen: Date.now() - 2 * DAY,
        readAt: Date.now() - 2 * DAY,
        lastSeen: Date.now() - 2 * DAY,
        bytes: 200,
        ...changes,
    })
    const TV_THREAD = {
        post: 't3_tv',
        subreddit: 'pics',
        lastVisit: Date.now() - DAY,
        count: 0,
        bytes: 0,
        title: 'Why did the Romans build roads?',
    }

    test("opens a card's thread as kept in a tab of its own, each reply under its parent, the card's comment outlined in view", async ({
        context,
        worker,
        openPage,
    }) => {
        test.setTimeout(60000)
        await turnOn(worker)
        await madeEmpty(openPage)
        const at = Date.now() - DAY
        // Plain comments above, so the card's comment starts out of view
        const above = Array.from({ length: 40 }, (_, i) => threadCopy(`t1_tvp${i.toString(36)}`, 't3_tv', i))
        await seed(
            worker,
            [
                ...above,
                threadCopy('t1_tva', 't3_tv', 100),
                threadCopy('t1_tvb', 't1_tva', 101, { removedAt: at, how: 'thread' }),
                threadCopy('t1_tvc', 't1_tvb', 102),
                threadCopy('t1_tvd', 't3_tv', 103, { goneAt: at - 1000 }),
                threadCopy('t1_tvdel', 't3_tv', 104, { author: '', html: '', deletedAt: at }),
                threadCopy('t1_tvu', 't1_tvdel', 105),
                threadCopy('t1_tvl', '', 106, { listingOnly: true }),
                // A removed reply to the reader's own comment, which is never kept
                threadCopy('t1_tvm', 't1_tvmine', 107, { removedAt: at - 2000, how: 'thread' }),
            ],
            [TV_THREAD],
        )
        await seedPosts(worker, [
            {
                id: 't3_tv',
                subreddit: 'pics',
                community: 'pics',
                author: 'op',
                authorKey: 'op',
                created: Date.now() - 4 * DAY,
                title: 'Why did the Romans build roads?',
                html: '<p>The post itself</p>',
                score: 40,
                firstSeen: Date.now() - 2 * DAY,
                readAt: Date.now() - 2 * DAY,
                lastSeen: Date.now() - 2 * DAY,
                bytes: 300,
            },
        ])
        const page = await openPage('removals.html')
        await expect(page.getByRole('button', FORGET)).toHaveCount(3)
        // The removal's card, found newest
        await expect(page.locator('.md-body').first()).toHaveText('Words of t1_tvb')
        const [view] = await Promise.all([
            context.waitForEvent('page'),
            page.getByRole('link', { name: 'See it in its thread ↗' }).first().click(),
        ])
        await expect(view.getByRole('heading', { name: 'Why did the Romans build roads?' })).toBeVisible()
        expect(new URL(view.url()).search).toBe('?thread=t3_tv&at=t1_tvb')
        // The post, then the tree, oldest first, then the copies apart
        await expect(view.locator('.md-body')).toHaveCount(48)
        const words = await view.locator('.md-body').allTextContents()
        expect(words.slice(0, 2)).toEqual(['The post itself', 'Words of t1_tvp0'])
        expect(words.slice(41)).toEqual([
            'Words of t1_tva',
            'Words of t1_tvb',
            'Words of t1_tvc',
            'Words of t1_tvd',
            'Words of t1_tvu',
            'Words of t1_tvl',
            'Words of t1_tvm',
        ])
        // Each reply a step in from its parent
        const stepIn = id =>
            view
                .locator('.md-body', { hasText: `Words of ${id}` })
                .evaluate(el => el.parentElement.getBoundingClientRect().left)
        const [a, b, c, d, l, m] = await Promise.all(
            ['t1_tva', 't1_tvb', 't1_tvc', 't1_tvd', 't1_tvl', 't1_tvm'].map(stepIn),
        )
        expect(b - a).toBe(16)
        expect(c - b).toBe(16)
        expect(d).toBe(a)
        // Apart, the reply to the comment not kept a step in from a row for it
        expect(l).toBe(a)
        expect(m - l).toBe(16)
        await expect(view.getByText('No copy of this comment to show.')).toBeVisible()
        // The removal red as its card, the grey one with its check, the
        // deleted comment's tombstone over its reply
        const red = view.locator('.md-body', { hasText: 'Words of t1_tvb' })
        expect(await red.evaluate(el => getComputedStyle(el).borderLeftColor)).toBe('rgb(255, 88, 91)')
        expect(
            await view
                .locator('.md-body', { hasText: 'Words of t1_tva' })
                .evaluate(el => getComputedStyle(el).borderLeftColor),
        ).toBe('rgba(0, 0, 0, 0)')
        await expect(view.getByText('Removed by moderators')).toHaveCount(2)
        await expect(view.getByText('Removed or deleted')).toBeVisible()
        await expect(view.getByRole('button', { name: 'Check which' })).toHaveCount(1)
        await expect(view.getByText('Deleted by its author')).toBeVisible()
        await expect(view.getByRole('heading', { name: 'Elsewhere in the thread' })).toBeVisible()
        await expect(view.getByRole('link', { name: 'Open the thread on Reddit ↗' })).toHaveAttribute(
            'href',
            'https://www.reddit.com/comments/tv',
        )
        // The card's comment outlined, focused and in view
        const focused = view.locator('[tabindex="-1"]')
        await expect(focused).toContainText('Words of t1_tvb')
        await expect(focused).toBeFocused()
        await expect(focused).toBeInViewport()
        expect(await focused.evaluate(el => getComputedStyle(el).boxShadow)).toMatch(/2px/)
        await expect(view.locator('.md-body', { hasText: 'Words of t1_tvp0' })).not.toBeInViewport()
    })

    // Reddit's pages show ten levels before "Continue this thread": replies
    // kept from a continued page go deeper, and still step in from what they
    // answer, so none lines up under a comment it doesn't answer
    test('steps each reply in from what it answers past ten levels, never lining up under one it doesn’t answer', async ({
        context,
        worker,
        openPage,
    }) => {
        test.setTimeout(60000)
        await turnOn(worker)
        await madeEmpty(openPage)
        // A chain fourteen deep, and a later reply to the comment ten levels in
        const chain = Array.from({ length: 14 }, (_, i) =>
            threadCopy(`t1_tvk${i.toString(36)}`, i ? `t1_tvk${(i - 1).toString(36)}` : 't3_tv', i),
        )
        await seed(
            worker,
            [...chain, threadCopy('t1_tvside', 't1_tvka', 20, { removedAt: Date.now() - DAY, how: 'thread' })],
            [TV_THREAD],
        )
        const page = await openPage('removals.html')
        await expect(page.getByRole('button', FORGET)).toHaveCount(1)
        const [view] = await Promise.all([
            context.waitForEvent('page'),
            page.getByRole('link', { name: 'See it in its thread ↗' }).click(),
        ])
        await expect(view.locator('.md-body')).toHaveCount(15)
        const words = await view.locator('.md-body').allTextContents()
        expect(words.slice(10)).toEqual([
            'Words of t1_tvka',
            'Words of t1_tvkb',
            'Words of t1_tvkc',
            'Words of t1_tvkd',
            'Words of t1_tvside',
        ])
        const leftOf = id =>
            view
                .locator('.md-body', { hasText: `Words of ${id}` })
                .evaluate(el => el.parentElement.getBoundingClientRect().left)
        const lefts = await Promise.all(chain.map(copy => leftOf(copy.id)))
        for (let i = 1; i < lefts.length; i++) expect(lefts[i]).toBeGreaterThan(lefts[i - 1])
        // Beside the other reply to the comment it answers, short of the row above it
        const side = await leftOf('t1_tvside')
        expect(side).toBe(lefts[11])
        expect(side).toBeLessThan(lefts[13])
        await expect(view.locator('[tabindex="-1"]')).toContainText('Words of t1_tvside')
        await expect(view.locator('[tabindex="-1"]')).toBeInViewport()
    })

    test('opens a thread of 3,000 kept comments quickly, at the card’s comment deep in it', async ({
        context,
        worker,
        openPage,
    }) => {
        test.setTimeout(60000)
        await turnOn(worker)
        await madeEmpty(openPage)
        // Threes: a comment and two replies under it, the card's near the end
        const many = Array.from({ length: 3000 }, (_, i) =>
            threadCopy(
                `t1_tv${i.toString(36)}`,
                i % 3 ? `t1_tv${(i - (i % 3)).toString(36)}` : 't3_tv',
                i,
                i === 2701 ? { removedAt: Date.now() - DAY, how: 'thread' } : {},
            ),
        )
        await seed(worker, many, [TV_THREAD])
        const page = await openPage('removals.html')
        await expect(page.getByRole('button', FORGET)).toHaveCount(1)
        const started = Date.now()
        const [view] = await Promise.all([
            context.waitForEvent('page'),
            page.getByRole('link', { name: 'See it in its thread ↗' }).click(),
        ])
        const focused = view.locator('[tabindex="-1"]')
        await expect(focused).toBeInViewport()
        const took = Date.now() - started
        await expect(focused).toContainText(`Words of t1_tv${(2701).toString(36)}`)
        await expect(view.locator('.md-body')).toHaveCount(3000)
        const whole = Date.now() - started
        console.log(`thread of 3,000 kept comments: ${took} ms to the card's comment, ${whole} ms to all of them`)
        expect(took).toBeLessThan(5000)
    })
})

// Watching a person (Step 4's "Watching"): the popup over their profile asks
// itself while the archive is on (the user's ask, 12-09), and links to the
// removals page's whole confirmation, which a person named in its address gets.
// A user link's "reveddit watch" opens that page, which a test can't
// right-click (context_menu.test.js).
test.describe('watching a person', () => {
    const PROFILE_URL = 'https://www.reddit.com/user/SomeOne/'
    // The popup as it opens over a tab showing an address: its tab query
    // answers with it, the tabs it'd open are recorded, and it stays open
    const popupOver = async (context, extensionId, url) => {
        const page = await context.newPage()
        await page.addInitScript(url => {
            const query = chrome.tabs.query.bind(chrome.tabs)
            chrome.tabs.query = (q, callback) =>
                q.active ? callback([{ id: 1, url, incognito: false }]) : query(q, callback)
            window.__opened = []
            chrome.tabs.create = options => window.__opened.push(options.url)
            window.close = () => {}
        }, url)
        await page.goto(`chrome-extension://${extensionId}/src/popup.html`)
        return page
    }
    const watched = worker =>
        worker.evaluate(() => chrome.storage.local.get('archive_watched').then(stored => stored.archive_watched))

    test("watches a profile's person after the popup's own confirmation, and the removals page lists them and stops", async ({
        context,
        worker,
        extensionId,
        openPage,
    }) => {
        await turnOn(worker)
        await worker.evaluate(() => chrome.storage.local.set({ last_logged_in_user: 'Me_Myself' }))
        const removalsAt = `chrome-extension://${extensionId}/src/removals.html`
        const popup = await popupOver(context, extensionId, PROFILE_URL)
        await popup.getByRole('button', { name: 'Watch u/SomeOne' }).click()
        const asked = popup.getByRole('group', { name: 'Watch u/SomeOne?' })
        await expect(asked).toContainText(
            'Reads their newest posts and comments about 4 times a day, signed in as you or your second account. ' +
                'Kept only in this browser.',
        )
        await expect(asked.getByRole('link', { name: 'More about watching ↗' })).toHaveAttribute(
            'href',
            `${removalsAt}?watch=SomeOne`,
        )
        await asked.getByRole('button', { name: 'Watch', exact: true }).click()
        await expect(popup.getByRole('button', { name: 'You watch u/SomeOne · see their removals' })).toBeVisible()
        expect(await popup.evaluate(() => window.__opened)).toEqual([])
        expect(await watched(worker)).toEqual([{ name: 'SomeOne', since: expect.any(Number) }])
        await popup.close()
        const page = await openPage('removals.html')
        await expect(page.getByText('0 removed · not read yet')).toBeVisible()
        // The popup over their profile says so, and opens their removals
        const again = await popupOver(context, extensionId, PROFILE_URL)
        await again.getByRole('button', { name: 'You watch u/SomeOne · see their removals' }).click()
        await expect.poll(() => again.evaluate(() => window.__opened)).toEqual([`${removalsAt}?u=SomeOne`])
        await again.close()
        await page.getByRole('button', { name: 'u/SomeOne', exact: true }).click()
        await page.getByRole('button', { name: 'Stop watching u/SomeOne' }).click()
        await page
            .getByRole('dialog', { name: 'Stop watching u/SomeOne?' })
            .getByRole('button', { name: 'stop watching' })
            .click()
        await expect(page.getByText('No one yet.')).toBeVisible()
        expect(await watched(worker)).toEqual([])
    })

    // The one place for the removals of people watched and of what was read,
    // counted from the popup's first look while the archive is on
    test("lists the removals page in the popup's list, with the removals found since it last showed", async ({
        context,
        worker,
        extensionId,
    }) => {
        await turnOn(worker)
        const popup = await popupOver(context, extensionId, 'https://www.reddit.com/r/pics/')
        const row = popup.getByRole('link', { name: /^removed: watched & read/ })
        await expect(row).toHaveText('removed: watched & read0›')
        const seen = await worker.evaluate(() =>
            chrome.storage.local.get('archive_removals_seen').then(stored => stored.archive_removals_seen),
        )
        expect(seen).toEqual(expect.any(Number))
        await row.click()
        await expect
            .poll(() => popup.evaluate(() => window.__opened))
            .toEqual([`chrome-extension://${extensionId}/src/removals.html`])
    })

    test('asks about the person its address names in the whole confirmation, and lists them on its yes', async ({
        worker,
        openPage,
    }) => {
        await turnOn(worker)
        const page = await openPage('removals.html?watch=SomeOne')
        const dialog = page.getByRole('dialog', { name: 'Watch u/SomeOne?' })
        await expect(dialog).toContainText(
            "Reveddit Real-Time will read u/SomeOne's newest posts and comments about 4 times a day",
        )
        // Asked once: the address no longer names them, so a reload doesn't ask again
        expect(new URL(page.url()).searchParams.get('watch')).toBeNull()
        await dialog.getByRole('button', { name: 'watch', exact: true }).click()
        await expect(page.getByRole('heading', { name: 'u/SomeOne', exact: true })).toBeVisible()
        await expect(page.getByText('0 removed · not read yet')).toBeVisible()
        expect(new URL(page.url()).searchParams.get('u')).toBe('SomeOne')
        expect(await watched(worker)).toEqual([{ name: 'SomeOne', since: expect.any(Number) }])
    })

    test('says the archive must be on first when the address names a person while it’s off', async ({
        worker,
        openPage,
    }) => {
        const page = await openPage('removals.html?watch=SomeOne')
        const dialog = page.getByRole('dialog', { name: 'Watch u/SomeOne?' })
        await expect(dialog).toContainText(
            'Watching keeps their copies with yours, so it needs "Keep a private copy of posts and comments you read" on.',
        )
        await expect(dialog.getByRole('button', { name: 'Turn it on' })).toBeVisible()
        await expect(dialog.getByRole('button', { name: 'watch', exact: true })).toHaveCount(0)
        expect(await watched(worker)).toBeUndefined()
    })

    test('pauses a person whose profile Reddit hides whole, at their first read, and says so, the copy of theirs read before staying, and watches them on by itself once Reddit lists them', async ({
        context,
        worker,
        openPage,
    }) => {
        await turnOn(worker)
        await readFirst(context, worker)
        // The browser's Reddit login, without which no one is read
        await context.addCookies([
            {
                name: 'reddit_session',
                value: 'mine',
                domain: '.reddit.com',
                path: '/',
                secure: true,
                httpOnly: true,
                sameSite: 'None',
                expires: Math.floor(Date.now() / 1000) + 86400,
            },
        ])
        await worker.evaluate(
            since => chrome.storage.local.set({ archive_watched: [{ name: 'SomeOne', since }] }),
            Date.now(),
        )
        // Both listings empty, as a profile hidden whole answers (W3)
        const asked = []
        let listed = []
        await context.route(/^https:\/\/www\.reddit\.com\/user\/SomeOne\/(comments|submitted)\.json/, route => {
            const { pathname } = new URL(route.request().url())
            asked.push(pathname)
            const children = pathname.endsWith('/comments.json') ? listed : []
            return route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ kind: 'Listing', data: { after: null, before: null, dist: 0, children } }),
            })
        })
        // A round now, as its alarm would run one, until one reads: a
        // monitoring cycle running makes a round wait for the next
        const round = () =>
            expect.poll(
                async () => {
                    await worker.evaluate(
                        () => new Promise(resolve => globalThis.__devAction({ action: 'dev-watch-round' }, resolve)),
                    )
                    return (await watched(worker))[0]
                },
                { timeout: 15000 },
            )
        await round().toEqual({
            name: 'SomeOne',
            since: expect.any(Number),
            paused: expect.any(Number),
            copiesStay: true,
        })
        expect(asked).toEqual(['/user/SomeOne/comments.json', '/user/SomeOne/submitted.json'])
        expect(await kept(worker)).toEqual({ [A]: POST })
        const page = await openPage('removals.html')
        await expect(
            page.getByText(
                "Reddit's list of u/SomeOne's posts or comments was missing or empty at the last read, so watching " +
                    'is paused. Reveddit Real-Time tries again 1 to 4 times a day, and watching goes on once the list ' +
                    'is back. Meanwhile, their posts and comments you read in threads and communities are still ' +
                    'kept. Removals found stay, though one they delete later may still show. Anything else of theirs ' +
                    'kept in this browser stays for the days you chose in options.',
            ),
        ).toBeVisible()
        await expect(page.getByRole('button', { name: 'Start again' })).toBeVisible()
        await expect(page.getByText('Sign in to Reddit to watch')).toHaveCount(0)

        // Their profile shown again, and 6 hours gone since the pause
        listed = [
            {
                kind: 't1',
                data: {
                    name: 't1_shown',
                    author: 'SomeOne',
                    body: 'Shown again',
                    body_html: '<div class="md"><p>Shown again</p>\n</div>',
                    parent_id: POST,
                    link_id: POST,
                    link_title: 'A title',
                    subreddit: 'pics',
                    created_utc: Date.now() / 1000 - 3600,
                    score: 1,
                    banned_by: null,
                },
            },
        ]
        await worker.evaluate(async () => {
            const { archive_watched: people } = await chrome.storage.local.get('archive_watched')
            const paused = people[0].paused - 6 * 60 * 60 * 1000
            await chrome.storage.local.set({ archive_watched: [{ ...people[0], paused }] })
        })
        asked.length = 0
        await round().toEqual({ name: 'SomeOne', since: expect.any(Number), readAt: expect.any(Number) })
        expect(asked).toEqual(['/user/SomeOne/comments.json', '/user/SomeOne/submitted.json'])
        expect(await kept(worker)).toEqual({ [A]: POST, t1_shown: POST })
        await page.reload()
        await expect(page.getByText(/^0 removed · read \d+ seconds? ago$/)).toBeVisible()
        await expect(page.getByRole('button', { name: 'Start again' })).toHaveCount(0)
    })

    test('checks the copy a read found missing on its own page as the second account, tells its removal, and lists it under them', async ({
        context,
        worker,
        openPage,
    }) => {
        test.setTimeout(60000)
        await turnOn(worker)
        const HOUR = 60 * 60 * 1000
        const TOKEN = 'ab'.repeat(16)
        const login = (value, expires) => ({
            name: 'reddit_session',
            value,
            domain: '.reddit.com',
            path: '/',
            secure: true,
            httpOnly: true,
            ...expires,
        })
        // The browser's Reddit login, without which no one is read, and a
        // second account, which reads first
        await context.addCookies([
            { ...login('mine', { expires: Math.floor(Date.now() / 1000) + 86400 }), sameSite: 'None' },
        ])
        await worker.evaluate(
            ({ second, token, since }) =>
                chrome.storage.local.set({
                    viewer_account: { name: 'second', token, cookies: [second], connectedAt: Date.now() },
                    viewer_identity: { token, result: 'ok', t: Date.now() },
                    archive_watched: [{ name: 'SomeOne', since }],
                }),
            {
                second: { ...login('second', { expirationDate: Date.now() / 1000 + 86400 }), hostOnly: false },
                token: TOKEN,
                since: Date.now() - 24 * HOUR,
            },
        )
        // Two comments of theirs, the second gone from their listing at its
        // next read, and its own page showing the moderators' removal
        const A = 't1_wa1'
        const B = 't1_wb1'
        const item = id => ({
            name: id,
            author: 'SomeOne',
            body: `Words of ${id}`,
            body_html: `<div class="md"><p>Words of ${id}</p>\n</div>`,
            parent_id: POST,
            link_id: POST,
            link_title: 'A title',
            subreddit: 'pics',
            created_utc: (Date.now() - 2 * HOUR) / 1000,
            score: 3,
            banned_by: null,
        })
        let listed = [item(A), item(B)]
        const asked = []
        const askedAs = url =>
            `${url.pathname}${url.searchParams.get('rv_viewer') === TOKEN ? ' as the second account' : ''}`
        await context.route(/^https:\/\/www\.reddit\.com\/user\/SomeOne\/(comments|submitted)\.json/, route => {
            const url = new URL(route.request().url())
            asked.push(askedAs(url))
            const children = url.pathname.endsWith('/comments.json') ? listed.map(data => ({ kind: 't1', data })) : []
            return route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    kind: 'Listing',
                    data: { after: null, before: null, dist: children.length, children },
                }),
            })
        })
        await context.route(`https://www.reddit.com/r/pics/comments/abc123/comment/${B.slice(3)}/**`, route => {
            asked.push(askedAs(new URL(route.request().url())))
            return route.fulfill({ contentType: 'text/html', body: commentPage(B, { kind: 'removed' }) })
        })
        // Rounds now, as the alarm would run them, until one does what's
        // asked: a monitoring cycle running makes a round wait for the next
        const roundsUntil = (what, expected) =>
            expect
                .poll(
                    async () => {
                        await worker.evaluate(
                            () =>
                                new Promise(resolve => globalThis.__devAction({ action: 'dev-watch-round' }, resolve)),
                        )
                        return what()
                    },
                    { timeout: 15000 },
                )
                .toEqual(expected)
        const queued = () =>
            worker.evaluate(() =>
                chrome.storage.local.get('archive_watch_checks').then(stored => stored.archive_watch_checks),
            )
        await roundsUntil(async () => Object.keys(await kept(worker)).sort(), [A, B])
        expect(await queued()).toBeUndefined()
        // Their next read, six hours on, lists the first alone
        listed = [item(A)]
        await worker.evaluate(
            readAt =>
                chrome.storage.local.get('archive_watched').then(({ archive_watched }) =>
                    chrome.storage.local.set({
                        archive_watched: archive_watched.map(person => ({ ...person, readAt })),
                    }),
                ),
            Date.now() - 7 * HOUR,
        )
        await roundsUntil(async () => (await queued())?.someone?.ids, [B])
        // The notifications asked for from here on
        await worker.evaluate(() => {
            globalThis.__notices = []
            const create = chrome.notifications.create.bind(chrome.notifications)
            chrome.notifications.create = (id, options, callback) => {
                globalThis.__notices.push({ id, title: options.title, message: options.message })
                return create(id, options, callback)
            }
        })
        // B's record, with how its removal was found
        const howFound = () =>
            worker.evaluate(
                id =>
                    new Promise((resolve, reject) => {
                        const r = indexedDB.open('personal-archive')
                        r.onerror = () => reject(r.error)
                        r.onsuccess = () => {
                            const get = r.result.transaction('comments').objectStore('comments').get(id)
                            get.onsuccess = () => {
                                r.result.close()
                                resolve(get.result?.removedAt ? get.result.how : undefined)
                            }
                        }
                    }),
                B,
            )
        await roundsUntil(howFound, 'check')
        expect(asked).toEqual([
            // The day's block read, with the browser's login, before the
            // second account's first read
            '/user/SomeOne/comments.json',
            ...['/user/SomeOne/comments.json', '/user/SomeOne/submitted.json'].map(
                path => `${path} as the second account`,
            ),
            ...['/user/SomeOne/comments.json', '/user/SomeOne/submitted.json'].map(
                path => `${path} as the second account`,
            ),
            `/r/pics/comments/abc123/comment/${B.slice(3)}/ as the second account`,
        ])
        expect(await queued()).toBeUndefined()
        // One notification, by the name as watched, opening their removals
        expect(await worker.evaluate(() => globalThis.__notices)).toEqual([
            {
                id: expect.stringMatching(/^reveddit:watch:SomeOne\|\d+$/),
                title: 'reveddit real-time',
                message: "1 of u/SomeOne's comments was removed",
            },
        ])
        const page = await openPage('removals.html?u=SomeOne')
        await expect(page.getByText(`Words of ${B}`)).toBeVisible()
        await expect(
            page.getByText(
                /kept in this browser while watching u\/SomeOne, .*Found removed .*, by its own page on Reddit\./,
            ),
        ).toBeVisible()
        await expect(page.getByText(`Words of ${A}`)).toHaveCount(0)
    })

    test('pauses a person whose comments the login’s block read finds across a block, before the second account reads them', async ({
        context,
        worker,
        openPage,
    }) => {
        await turnOn(worker)
        const TOKEN = 'ab'.repeat(16)
        const login = (value, expires) => ({
            name: 'reddit_session',
            value,
            domain: '.reddit.com',
            path: '/',
            secure: true,
            httpOnly: true,
            ...expires,
        })
        // The browser's Reddit login and a second account
        await context.addCookies([
            { ...login('mine', { expires: Math.floor(Date.now() / 1000) + 86400 }), sameSite: 'None' },
        ])
        await worker.evaluate(
            ({ second, token, since }) =>
                chrome.storage.local.set({
                    viewer_account: { name: 'second', token, cookies: [second], connectedAt: Date.now() },
                    viewer_identity: { token, result: 'ok', t: Date.now() },
                    archive_watched: [{ name: 'SomeOne', since }],
                }),
            {
                second: { ...login('second', { expirationDate: Date.now() / 1000 + 86400 }), hostOnly: false },
                token: TOKEN,
                since: Date.now(),
            },
        )
        // Their comments as the login reads them across a block: one reads
        // "[unavailable]"
        const asked = []
        await context.route(/^https:\/\/www\.reddit\.com\/user\/SomeOne\/(comments|submitted)\.json/, route => {
            const url = new URL(route.request().url())
            asked.push(`${url.pathname}${url.searchParams.get('rv_viewer') === TOKEN ? ' as the second account' : ''}`)
            const children = [
                {
                    kind: 't1',
                    data: {
                        name: 't1_wc1',
                        author: '[unavailable]',
                        body: '[unavailable]',
                        parent_id: POST,
                        link_id: POST,
                        subreddit: 'pics',
                        created_utc: Date.now() / 1000 - 3600,
                    },
                },
            ]
            return route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ kind: 'Listing', data: { after: null, before: null, dist: 1, children } }),
            })
        })
        // A round now, as its alarm would run one, until one reads: a
        // monitoring cycle running makes a round wait for the next
        await expect
            .poll(
                async () => {
                    await worker.evaluate(
                        () => new Promise(resolve => globalThis.__devAction({ action: 'dev-watch-round' }, resolve)),
                    )
                    return (await watched(worker))[0]
                },
                { timeout: 15000 },
            )
            .toEqual({ name: 'SomeOne', since: expect.any(Number), paused: expect.any(Number) })
        expect(asked).toEqual(['/user/SomeOne/comments.json'])
        const page = await openPage('removals.html')
        await expect(
            page.getByText(
                "Reddit doesn't show u/SomeOne's profile now. The removals found before stay, though one they " +
                    'delete later may still show. Everything else of theirs kept in this browser was deleted, and ' +
                    'nothing more is kept until you start again.',
            ),
        ).toBeVisible()
    })
})
