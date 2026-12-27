# AGENTS.md

Twitch ad-blocking userscripts that run inside the twitch.tv page. Plain browser
JavaScript, no build step: files in `vaft/`, `video-swap-new/` and `strip/` ship
exactly as committed, from `master` via raw GitHub URLs. `vaft` is the primary
script; `video-swap-new` and `strip` are alternatives, and `twitch-brave-fix` is an
add-on helper.

`CLAUDE.md` is the authoritative domain guide (SSAI vs CSAI ads, backup selection,
reload/recovery rules, hidden-page behaviour, evidence policy). Read it before
changing playback logic. This file covers the operational rules agents trip over.

## Commands

| Task | Command |
|---|---|
| Install (Node 22/24) | `npm ci --ignore-scripts` |
| Full verification | `npm test` then `npm run lint` |
| One suite | `node --test tests/vaft.test.js` |
| One test | `node --test --test-name-pattern="<title>" tests/vaft.test.js` |
| Captured playlists only | `npm run test:captured` |
| Browser fixtures | `npm run test:browser -- --project=chromium` |
| Package | `npm run test:package` (userscript checksums plus Chrome/Firefox extension zips) |

- `npm test` runs `test:captured`, then `test:resilience` (`tests/test.js` plus the `synthetic resilience:` tests), then the remaining `tests/*.test.js` (project/sync/metadata/release tests). Run `test:captured` first when touching playlist parsing.
- Windows PowerShell: use `npm.cmd` / `npx.cmd`; the shims are blocked by execution policy.
- `npm test` needs Python 3 on PATH because `tests/release-workflow.test.js` shells out to `python`. `test:package` itself is Node-only. It also builds the extension, so run `npm ci --ignore-scripts` in `extension/` first if that folder has no `node_modules`.
- Run `npx playwright install` once for `test:browser`. Pull requests, master and releases run Chromium, Firefox and WebKit.
- `TWITCH_TEST_SCRIPT_REF=<ref>` reads the shipped scripts from a git ref. `npm run test:regression -- <before-ref> <test-title-pattern> <expected-error>` asserts the selected tests fail before and pass after.
- `npm run capture:playlist -- <channel> <out.json> [playerType] [v1|v2]` records a sanitized fixture. Playwright cannot emulate `document.hidden`; hidden-tab checks use `npm run live:background -- <channel>` (streamerhouse runs regular ads).
- CI is `.github/workflows/validate.yml`; the only required check is **`Checks passed`**. Markdown-only PRs run source lint only.

## Rules enforced by tests

- **Keep the vaft and video-swap-new pairs in sync.** `vaft/vaft.user.js` ↔ `vaft/vaft-ublock-origin.js` and `video-swap-new/video-swap-new.user.js` ↔ its uBlock twin must match statement-for-statement at top level and function-for-function in the worker. uBlock files begin with a non-JS resource header (`twitch-videoad.js text/javascript`; the Brave helper uses `twitch-brave-fix.js text/javascript`). The Brave helper pair uses separate versioning because the uBlock variant cannot run the userscript's manager-transport retry.
- **Worker-serialized functions have no outer scope.** Functions interpolated into the blob as `${fn.toString()}` (search `const newBlobStr`) run in a Web Worker and cannot reference page variables, outer regexes/constants, or helpers not also serialized. Put state in `declareOptions()` or inject values after `declareOptions(self)`. Tests can pass while a bad reference throws only at runtime in the worker.
- **Update the script inventory.** `tests/scripts.js` lists every shipped file; adding or removing a script without updating it fails tests, lint and packaging.
- **Bump versions with any functional change.** Change `@version` and the internal version constant together; vaft and video-swap-new must report one version across `@version` (where present), diagnostics and the settings panel.
- **Never edit captured fixtures to force a trigger.** `tests/fixtures/captured/` and `tests/fixtures/midroll/` are sanitized real responses with provenance checks; add mutations as synthetic tests.
- **Declare test evidence in the title.** Every `node:test` title in `tests/*.test.js` must start with `captured response: ` or `synthetic resilience: ` (except `tests/project.test.js` and `tests/release-workflow.test.js`).
- **Keep install metadata valid.** Userscripts need `@run-at document-start`, `@match https://*.twitch.tv/*`, `@inject-into page`, `@namespace https://github.com/xBandaku/TwitchAdSolutions`, and `@updateURL`/`@downloadURL` on `https://raw.githubusercontent.com/xBandaku/TwitchAdSolutions/master/<same path>`.

## Evidence, release and docs

- CHANGELOG entries and PRs classify evidence as `confirmed live`, `reproduced from a captured response`, `synthetic edge case` (call it preventive hardening) or `repository-only change`, and state what is unverified. Follow `.github/pull_request_template.md`.
- A green test does not prove live Twitch behaviour; browser fixtures are offline route mocks.
- `CHANGELOG.md` is `## Unreleased` then `## vX.Y.Z (date)`. Releases are manual (`workflow_dispatch` on `release.yml`, `dry_run` defaults true) and read the version from `vaft/vaft.user.js` plus notes from the matching section or `Unreleased`.
- Keep `README.md` in sync with behaviour/command/setup changes. Update `CLAUDE.md` "Current state" when it goes stale.
- Branch prefixes are `fix/`, `feat/`, `test/`, `ci/`, `release/`; PRs target `master`. No attribution trailers or session links in commits/PRs.
- Use `gh` for issues/PRs.

## Style

- 4 spaces, single quotes, semicolons, 120 columns. Don't reformat whole files.
- `eslint-suppressions.json` baselines existing violations; don't add entries to hide new ones.
- vaft logs through `tasLog()` so lines reach bug reports (redacted on export); other scripts use `console.log`.
