## Direct Installation

This extension can be installed directly via [Chrome](https://chrome.google.com/webstore/detail/reveddit-real-time/ickfhlplfbipnfahjbeongebnmojbnhm) or [Firefox](https://addons.mozilla.org/en-US/firefox/addon/reveddit-real-time/):

<p align="center">
  <a href="https://chrome.google.com/webstore/detail/reveddit-real-time/ickfhlplfbipnfahjbeongebnmojbnhm">
    <img src="https://i.imgur.com/B0i5sn3.png" alt="Chrome Web Store"></a>
  <a href="https://addons.mozilla.org/en-US/firefox/addon/reveddit-real-time/">
    <img src="https://i.imgur.com/dvof8rG.png" alt="Firefox add-ons"></a>
</p>


![chrome](images/chrome.png) Note: the Chrome Store can lag behind the newest release. The version history is in [STORE_DESCRIPTION.txt](STORE_DESCRIPTION.txt); questions and bug reports go to [GitHub issues](https://github.com/reveddit/real-time-extension/issues).

## Install from GitHub

When a store doesn't offer it, or not its newest version yet, the [latest release](https://github.com/reveddit/real-time-extension/releases/latest) has the files for each browser: [firefox.xpi](https://github.com/reveddit/real-time-extension/releases/latest/download/firefox.xpi), signed by Mozilla, and [chrome.zip](https://github.com/reveddit/real-time-extension/releases/latest/download/chrome.zip) or [edge.zip](https://github.com/reveddit/real-time-extension/releases/latest/download/edge.zip) to load in Chrome or Edge. These links always download the latest release's files. [INSTALL.md](INSTALL.md) has the steps.

Loaded `dist-chrome/` or `dist-edge/` from a clone of this repository? The repository no longer holds those folders, so `git pull` deletes them and the browser stops loading the extension. Unzip `chrome.zip` or `edge.zip` into that same folder, which git now ignores, then click the extension's reload arrow on the browser's extensions page. If the extension is no longer listed, use Load unpacked on that folder again. Using the same folder keeps your settings. For Firefox, install `firefox.xpi`.

## Dev: Hot reloading

Chrome: Run `yarn start`, load `dist-dev-chrome/` in the browser, and visit a targeted content URL. Subsequent code changes will rebuild the code, reload the extension in the browser, and reload any impacted tabs.

Firefox: `yarn start-firefox`, load `dist-dev-firefox/`

## Dev: Manual development build

`yarn build-chrome-dev` and `yarn build-firefox-dev` build for the respective browsers, or `yarn build-dev` to build for both. Using this option requires manually reloading the extension and any impacted tabs after any code change.

## Dev: Production build

`yarn build-prod` builds Chrome, Firefox and Edge code and packages it into zip files.

## Dev: Testing

`yarn test` — unit and integration tests (Vitest)

`yarn test:watch` — Vitest in watch mode

`yarn test:e2e` — Playwright E2E tests against a real Chromium instance with the extension loaded. Runs headless, with no window (`E2E_HEADED=1 yarn test:e2e` shows the browser). Requires a fresh build first:

```bash
yarn build-chrome-dev
npx playwright install chromium   # first time only
yarn test:e2e
```

`yarn test:all` — run both Vitest and Playwright suites

`yarn preflight` — full pre-publish verification: typecheck, unit tests, `yarn test:firefox` (Firefox build, load test and web-ext lint), dev build, then E2E

## Dev: Checking a build in real Firefox

Playwright can't load extensions into Firefox, so `scripts/firefox-bidi.cjs` drives a Firefox you start yourself with its remote-control port open (WebDriver BiDi, nothing to install in Firefox):

1. Make the launcher once, then keep it in the Dock: `osacompile -o ~/Applications/"Firefox for Claude.app" scripts/firefox-for-claude.applescript`. It starts Firefox with `--remote-debugging-port 9222`; quit Firefox first, since a running Firefox ignores startup flags. While it's open that way, Firefox shows its remote-control icon, so use it for test sessions.
2. `yarn build-firefox-dev`, and copy `dist-dev-firefox` out of `~/Desktop` (Firefox asks for Desktop access otherwise).
3. `node --experimental-websocket scripts/firefox-bidi.cjs --install <copy> https://www.reveddit.com/y/<user>/`

It loads the build as a temporary add-on, opens its own tab, and prints the page's items (removed ones marked), any connect error, and each bridge request with its answer. On macOS, don't launch Firefox from an automated session: a Firefox started that way cost the session its `~/Desktop` access.

To run one monitoring check in that Firefox and read the diagnostic log it wrote, start the dev site (`yarn start` in the website repo), then run `node --experimental-websocket scripts/firefox-run-check.cjs [--install <copy>] [--reddit-tab]`. Dev builds pass the same test actions Chrome dev builds take through externally_connectable (`dev-run-check`, `dev-get-log`, `dev-get-storage`, …) from the localhost page's content script to the background. `--reddit-tab` opens www.reddit.com first, so the check can take the tab path.

## Dev: Icons and store pictures

`yarn icons` draws the extension's icons (`src/icons/*.png`) from the SVGs beside them, and the stores' logo and promo tiles (`graphics/logo-300.png`, `graphics/tile-*.png`). Run it after a change to one of those SVGs.

`yarn screenshots` takes the stores' screenshots (`graphics/shot-*.png`) from the extension's own pages, with made-up accounts and comments, and sets each beside its headline in `graphics/shot.html`, where a thread on Reddit with a saved copy in it is drawn too. Run it after a change to a page they show. Their headlines are in `scripts/store-screenshots.mjs`.

The stores keep the pictures on their pages apart from the packages, so a publish puts the ones `shared.json` names there (see [Publishing](#publishing)).

## Dev: Code quality

`yarn lint` / `yarn lint:fix` — ESLint

`yarn format` / `yarn format:check` — Prettier

`yarn typecheck` — TypeScript type checking

## CI and pre-commit hooks

[Husky](https://typicode.github.io/husky/) pre-commit hooks run automatically on each commit: lint:fix, format, typecheck, and unit tests.

[GitHub Actions](.github/workflows/ci.yml) runs on push/PR to master/main: lint, typecheck, unit tests and dev builds. The Playwright E2E tests run locally (`yarn test:e2e`, part of `yarn preflight`).

## Publishing

`yarn publish:all` runs `yarn preflight` and `yarn test:signin:chrome`, then publishes to Chrome, Edge and Firefox in turn. A store that fails doesn't stop the others. A login that ran out (to a store's dashboard, or the one Google's API uses) stops it before it starts, or, in a terminal, it offers to sign in or renew it. Each store that takes the current version is recorded in `.publish-status.json` (gitignored), so after fixing a failure (an expired key, say), run `yarn publish:all` again: it publishes only to the stores still missing this version, and skips those two checks while the extension's files are unchanged since they passed. Reddit sometimes refuses the sign-in test's login, since automation drives that test's browser: `yarn publish:all --skip-signin` then publishes without it, records the skip in `.publish-status.json` and the publish log, and later runs skip it too until the extension's files change. It refuses to go on if the extension's files changed after a store got the version; bump the version instead. It also refuses uncommitted or untracked changes to the extension's files, so each store gets a commit. Each store's build first runs `yarn install --immutable`, so it uses the dependencies `yarn.lock` names, and builds without `STAGING` or `SIMULATE_DEPRECATION`; it stops if the extension's files change while it builds, or if Node isn't the version `.nvmrc` names, which Mozilla's reviewers rebuild with. Firefox's source zip is the commit that was built (`git archive`), so it matches the build and holds nothing uncommitted or untracked. `yarn publish:chrome`, `publish:edge` and `publish:firefox` publish to one store (after the same two checks) and record it the same way. To publish to one store without them, run its script directly, e.g. `node scripts/publishing/publish-firefox.mjs`. After each upload, the Chrome and Edge steps put `STORE_DESCRIPTION.txt` and the answers in `STORE_PRIVACY.txt` into the store's dashboard, since their APIs can't, check that the store kept them, and only then submit. The pictures on the stores' pages go in there too: the stores keep them apart from the packages, so `shared.json` names the files (`listingPictures`), and only the ones a store doesn't show yet change. Firefox's go in through AMO's API, with its description and `firefoxSummary`, the short text under its name there. Chrome's and Edge's pages can have a YouTube video too: `listingVideo` in `shared.json` has its link and the one version it goes in with, and later versions leave the video on those pages alone. Chrome and Edge do it in the publishing Chrome, a Chrome profile of its own that `yarn publish:login` has you sign in to once. `yarn publish:forms` compares the dashboards with the files, and `yarn publish:forms --save` fills them in without publishing. Chrome and Edge take no other version while they review one. When that's an older version, `yarn publish:all` asks whether to cancel its review, or leaves that store out for a later run, and `yarn publish:all --cancel-review` cancels it without asking. `yarn publish:dry` rehearses the whole run: the same checks, sign-ins and builds, a look at whether each store takes its keys, and that comparison. It stops before each upload, and says where a publish would stop or wait for you. When that Chrome isn't there or can't fill them in, a step waits while you paste the text yourself, or stops before submitting when it isn't run in a terminal. The popup shows the latest release note, so if `STORE_DESCRIPTION.txt` changes while a step waits, it stops before submitting: the package already uploaded has the old note. `yarn publish:log` prints `.publish-log.jsonl`, the record of every run.

Once every store has the version, `yarn publish:all` makes its GitHub release, which [INSTALL.md](INSTALL.md) points to: the packages Chrome and Edge took (kept in `release-files/`, gitignored) and Firefox's, signed by Mozilla, downloaded from AMO once it's signed. A stuck Chrome or Edge doesn't hold the release up: when the store still has another version in review, or doesn't get done with this one, the release goes ahead with a package built from the same code. `yarn publish:release --without-edge` does that by hand. The release tags the commit the stores got on GitHub's master. When that commit isn't there yet, it pushes it there first: that commit alone, never your master's later commits and never forced, and only when your master has it and the push is a fast-forward of GitHub's master. It says what it pushes, and `yarn publish:log` shows the push. Otherwise it says why it didn't push: push, then run `yarn publish:release`, which makes the release alone (`--dry-run` shows the release and the push without doing either). It runs `gh`, signed in to an account that can write to the repo, and `git push` to origin. The release is the latest at once, while a store may still be reviewing the version. If a store refuses it, pull it back: `gh release edit v<version> --prerelease` (GitHub never makes a pre-release the latest), or delete the release.

The publish scripts (`scripts/publishing/`, `scripts/lib/env.mjs`) are synced copies, with this extension's settings in `shared.json`. A test fails if one is edited here. When the repository they come from is in a folder beside this one, a GitHub release also pushes that repository's commits up to the one the copies match.

## Smoke testing

See [SMOKE_TESTS.md](SMOKE_TESTS.md) for the manual pre-release verification checklist.

## Claude Code MCP browser integration

Claude Code can drive a real Chromium instance with the extension loaded for visual verification via Playwright MCP. See [.claude-mcp/README.md](.claude-mcp/README.md) for per-machine setup instructions.

## Future work

* Monitor parent comments / posts of subscribed users' comments + other subscribed comments
* Track edits to parent comments
