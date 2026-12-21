# 🔭 Ryanbr upstream review

> Review of `ryanbr/TwitchAdSolutions` for fixes and tests worth porting into this fork.
> Reviewed **December 6, 2026** against upstream `master` at `1a525f6`.

> [!NOTE]
> The code ports and the three midroll replay captures listed here shipped in **v68.5.51** (see [CHANGELOG](../CHANGELOG.md)). The exact-URL, fake-clock and frozen-playback test ideas under [Tests and diagnostics](#tests-and-diagnostics-worth-adapting) were ported as tests after v68.5.55 (see the Unreleased CHANGELOG section); upstream's gap seek and decoder nudge code and its PR 364 log lines were not. This file is kept as the research record. A second pass on 2026-12-21, which also covered Helli24, is summarized in the CHANGELOG entry for VAFT 68.5.58.

## Contents

1. [Follow-up after the first ports](#follow-up-after-the-first-ports)
2. [Original review](#original-review)
3. [Code worth porting](#code-worth-porting)
4. [Tests and diagnostics worth adapting](#tests-and-diagnostics-worth-adapting)
5. [Issues and branches](#issues-and-branches)
6. [Changes the fork already covers](#changes-the-fork-already-covers)

---

## Follow-up after the first ports

Upstream `master` still points to `1a525f6`. The current working tree has the worker serialization fix, the readable-playlist fallback, and the same-tab FFZ volume fix. It also excludes the metadata markers and contains all three midroll captures with replay cases for the 42, 47, and 59 polls.

🔗 [Upstream tip](https://github.com/ryanbr/TwitchAdSolutions/commit/1a525f65d0b785701ad0ce36733ff83874d2bf55) · [Worker serialization](https://github.com/ryanbr/TwitchAdSolutions/commit/cbbf228f8d6ef7546e22961ec55f2f6666119e29) · [Playlist fallback](https://github.com/ryanbr/TwitchAdSolutions/commit/a3cc8e9df8f15b1c10fa9fdfb7d629a9573f9b1a) · [FFZ volume](https://github.com/ryanbr/TwitchAdSolutions/commit/b5162cf9832f5acec703fbd19bfbcd2c78be26f9) · [Metadata markers](https://github.com/ryanbr/TwitchAdSolutions/commit/fca02d8)

| # | Fix | Scripts |
|---|---|---|
| 1 | Backup variant lookup | video-swap-new |
| 2 | Null-body responses | video-swap-new, Brave |
| 3 | Bound optional playlist work | video-swap-new |
| 4 | Bare `//` in uBlock scriptlet + issue template wording | vaft |
| 5 | Strip banner reconnect and redundant text updates | strip |

### 1. Fix video-swap-new's backup variant lookup

With LF and CRLF masters, both fork variants correctly merged a query-free backup URI. Adding `?variant=high` or `?variant=high+fps` left the native HEVC URL and codec in the merged master even though the clean backup fetched successfully. Upstream rewrote both to the backup AVC variant in all six cases.

**Fix:** match the trimmed URI line exactly and read the preceding `#EXT-X-STREAM-INF` line. Keep the fork's existing audio-only skip.

🔗 [Upstream `e62b2d3`](https://github.com/ryanbr/TwitchAdSolutions/commit/e62b2d3a09d52b6d678631c6b4e393dfc5970b0e) · [Fork variant merge](https://github.com/xBandaku/TwitchAdSolutions/blob/9e756cde337a64d8468ee9edbb0a8b91d5beeedb/video-swap-new/video-swap-new.user.js#L569-L603)

### 2. Fix null-body responses in video-swap-new and the Brave userscript

A synthetic `204`, `205`, or `304` makes both fork video-swap-new relay handlers throw after clearing the timer and deleting the pending request, leaving its promise unsettled. Upstream resolves all three and preserves headers. The fork's Brave GM converter also throws for all three, then falls back to the original integrity rejection. Status `0` already takes that fallback through an incidental `RangeError`.

**Fix:** an explicit error makes the reason clearer. The fork already returns the original native response directly.

🔗 [Upstream `cb9e3df`](https://github.com/ryanbr/TwitchAdSolutions/commit/cb9e3df8c0ba0da84587f26e7a7e8c75a658f21f) · [Fork relay](https://github.com/xBandaku/TwitchAdSolutions/blob/9e756cde337a64d8468ee9edbb0a8b91d5beeedb/video-swap-new/video-swap-new.user.js#L321-L347) · [Fork Brave fallback](https://github.com/xBandaku/TwitchAdSolutions/blob/9e756cde337a64d8468ee9edbb0a8b91d5beeedb/vaft/twitch-brave-fix.user.js#L281-L300)

### 3. Bound video-swap-new's optional playlist work

A stalled cached-variant probe leaves both fork master hooks pending without starting a timer. Player cancellation already rejects correctly via either `Request.signal` or `init.signal`.

**Fix:** borrow VAFT's deadline through body reads for optional backup and setup requests. A probe that only checks status can cancel its unused body. Upstream's eight-second timeout covers response headers, so keep the deadline active for any body the fork consumes.

🔗 [Upstream `2d6f31f`](https://github.com/ryanbr/TwitchAdSolutions/commit/2d6f31ff7828c576f2ed64b1b0b3a380d5058059) · [Fork probe](https://github.com/xBandaku/TwitchAdSolutions/blob/9e756cde337a64d8468ee9edbb0a8b91d5beeedb/video-swap-new/video-swap-new.user.js#L1135-L1159) · [Fork VAFT deadline](https://github.com/xBandaku/TwitchAdSolutions/blob/9e756cde337a64d8468ee9edbb0a8b91d5beeedb/vaft/vaft.user.js#L859-L889)

### 4. Remove the bare `//` in the VAFT uBlock scriptlet and fix the issue template's install wording

A bare `//` becomes a site-wide rule when the resource is pasted into uBlock's Filter lists. The fork's issue template still refers to a uBlock filter list.

**Fix:** use the upstream README's `userResourcesLocation` wording and assert against a standalone `//` in shipped scriptlets.

🔗 [Issue #331](https://github.com/ryanbr/TwitchAdSolutions/issues/331) · [PR #332](https://github.com/ryanbr/TwitchAdSolutions/pull/332) · [Upstream installation instructions](https://github.com/ryanbr/TwitchAdSolutions/blob/1a525f65d0b785701ad0ce36733ff83874d2bf55/README.md#L39-L47) · [Fork issue template](https://github.com/xBandaku/TwitchAdSolutions/blob/9e756cde337a64d8468ee9edbb0a8b91d5beeedb/.github/ISSUE_TEMPLATE/bug_report.yml#L28-L33)

### 5. Reconnect the strip banner and avoid redundant text updates

With a mock DOM, two identical worker messages wrote twice to the detached banner and left its replacement empty. Upstream reacquired the connected banner and wrote to it once.

🔗 [Upstream reconnect `72a3e8a`](https://github.com/ryanbr/TwitchAdSolutions/commit/72a3e8ac935c358b28f3a073e73802b4c1280382) · [Upstream text guard `756775f`](https://github.com/ryanbr/TwitchAdSolutions/commit/756775f94d7bf89ca8c9e0f643ec4afa59ca2ee0) · [Fork strip banner](https://github.com/xBandaku/TwitchAdSolutions/blob/9e756cde337a64d8468ee9edbb0a8b91d5beeedb/strip/strip.user.js#L137-L182)

> [!IMPORTANT]
> **Evidence:** the follow-up used shipped source, recorded midroll fixtures, and synthetic Node probes with mock network responses and DOM state. **Live Twitch playback remains unverified.**

---

## Original review

| | |
|---|---|
| **Upstream `master`** | `1a525f6` (VAFT release 68.5.102 and testing 715.0.61 in separate scripts) |
| **Checked-out branch** | `codex/playback-and-diagnostics-fixes` at `9e756cd` |
| **`origin/master`** | `fb0ede4` (the fork's PR #80 merge commit; same committed tree as the checked-out branch) |
| **Last common commit** | `e4dfb26` (v68.5.7) |
| **Divergence** | 192 commits unique to the checked-out branch, 270 unique to upstream |

🔗 [Upstream tip](https://github.com/ryanbr/TwitchAdSolutions/commit/1a525f65d0b785701ad0ce36733ff83874d2bf55) · [Common commit](https://github.com/ryanbr/TwitchAdSolutions/commit/e4dfb26755cb440f9ec6a2430a9b131fa1de062a) · [Fork PR #80](https://github.com/xBandaku/TwitchAdSolutions/pull/80)

---

## Code worth porting

### 1. Serialize values embedded in generated workers

The VAFT and video-swap-new worker templates interpolate player configuration and captured header strings into hand-written JavaScript literals. Upstream uses `JSON.stringify` and preserves the unset values. A synthetic probe with a quote in the authorization string failed to parse the generated worker in both fork scripts and passed for both upstream scripts.

**Port:** this small change across the fork's userscript and uBlock variants, and test the generated source.

🔗 [Upstream `cbbf228`](https://github.com/ryanbr/TwitchAdSolutions/commit/cbbf228f8d6ef7546e22961ec55f2f6666119e29) · [Fork VAFT worker](https://github.com/xBandaku/TwitchAdSolutions/blob/9e756cde337a64d8468ee9edbb0a8b91d5beeedb/vaft/vaft.user.js#L445-L455)

### 2. Keep playback viable when local playlist processing throws

An injected playlist-processing error rejects the caller in both fork VAFT and video-swap-new. Both upstream hooks returned the original readable response with headers in the same scenario and propagated an injected `AbortError` unchanged.

**Port:** adapt this for readable playlists whose transformation fails, preserving the fork's rejection behavior for network errors, interrupted bodies, and player cancellation.

> [!WARNING]
> Returning the original can expose an ad in that poll.

🔗 [Upstream `a3cc8e9`](https://github.com/ryanbr/TwitchAdSolutions/commit/a3cc8e9df8f15b1c10fa9fdfb7d629a9573f9b1a) · [Fork request tests](https://github.com/xBandaku/TwitchAdSolutions/blob/9e756cde337a64d8468ee9edbb0a8b91d5beeedb/tests/requests.test.js#L108-L130)

### 3. Finish null-body response handling in video-swap-new and Brave Fix

Fork VAFT already handles `204`, `205`, and `304` in its worker relay. Video-swap-new still reconstructs the response with a body unconditionally, and Brave Fix uses the GM response text even if the status forbids a body.

**Port:** the relevant response construction, and test null-body statuses and the Brave bridge's status `0` handling.

🔗 [Upstream `cb9e3df`](https://github.com/ryanbr/TwitchAdSolutions/commit/cb9e3df8c0ba0da84587f26e7a7e8c75a658f21f) · [Fork VAFT relay](https://github.com/xBandaku/TwitchAdSolutions/blob/9e756cde337a64d8468ee9edbb0a8b91d5beeedb/vaft/vaft.user.js#L475-L489) · [Fork video-swap-new relay](https://github.com/xBandaku/TwitchAdSolutions/blob/9e756cde337a64d8468ee9edbb0a8b91d5beeedb/video-swap-new/video-swap-new.user.js#L329-L343) · [Fork Brave bridge](https://github.com/xBandaku/TwitchAdSolutions/blob/9e756cde337a64d8468ee9edbb0a8b91d5beeedb/vaft/twitch-brave-fix.user.js#L194-L212)

### 4. Bound optional video-swap-new playlist probes

The fork's VAFT `fetchPlaylist` already bounds header and body reads for backup requests and cached-variant liveness. Video-swap-new still issues a raw `realFetch` for its cached-variant liveness probe. Upstream bounds optional requests there and drops the unused probe body.

**Port:** adapt the fork's VAFT timeout and cancellation behavior for equivalent video-swap-new sites.

🔗 [Upstream `2d6f31f`](https://github.com/ryanbr/TwitchAdSolutions/commit/2d6f31f) · [Fork video-swap-new probe](https://github.com/xBandaku/TwitchAdSolutions/blob/9e756cde337a64d8468ee9edbb0a8b91d5beeedb/video-swap-new/video-swap-new.user.js#L1135-L1155) · [Fork VAFT timeout](https://github.com/xBandaku/TwitchAdSolutions/blob/9e756cde337a64d8468ee9edbb0a8b91d5beeedb/vaft/vaft.user.js#L859-L889)

### 5. Fix banner reconnection and redundant DOM writes

`strip` caches the banner even if the player rebuild detaches it. The fork also writes identical banner text on repeated polls in `strip`, VAFT, and video-swap-new.

**Port:** reacquire `strip`'s banner on disconnection and adapt upstream's equality guard across the three existing implementations.

🔗 [Upstream reconnect `72a3e8a`](https://github.com/ryanbr/TwitchAdSolutions/commit/72a3e8ac935c358b28f3a073e73802b4c1280382) · [Upstream text guard `756775f`](https://github.com/ryanbr/TwitchAdSolutions/commit/756775f94d7bf89ca8c9e0f643ec4afa59ca2ee0) · [Fork strip banner](https://github.com/xBandaku/TwitchAdSolutions/blob/9e756cde337a64d8468ee9edbb0a8b91d5beeedb/strip/strip.user.js#L137-L182)

### 6. Remove the bare `//` line from the VAFT uBlock resource

GitHub issue #331 documents a site-wide matching rule when someone pastes the scriptlet URL into uBlock's Filter lists location. The fork still has a bare `//` in that shipped resource.

**Port:** removing it and adding a packaging assertion gives two small protections against the reported configuration error.

🔗 [Issue #331](https://github.com/ryanbr/TwitchAdSolutions/issues/331) · [Upstream `aee8b10`](https://github.com/ryanbr/TwitchAdSolutions/commit/aee8b103b0620b95350074bc469ec701e951968d) · [Fork VAFT uBlock resource](https://github.com/xBandaku/TwitchAdSolutions/blob/9e756cde337a64d8468ee9edbb0a8b91d5beeedb/vaft/vaft-ublock-origin.js#L1775-L1784)

### 7. Preserve FFZ scroll-wheel volume across reloads

In a synthetic storage probe, a same-tab property write left the fork's cached volume at `0.2`. Upstream recognized the new `0.7` value and kept it after a later `0.9` storage event from another tab.

**Port:** the same-tab write handling, while retaining the fork's per-tab isolation.

🔗 [Upstream `b5162cf`](https://github.com/ryanbr/TwitchAdSolutions/commit/b5162cf9832f5acec703fbd19bfbcd2c78be26f9) · [Fork VAFT storage hooks](https://github.com/xBandaku/TwitchAdSolutions/blob/9e756cde337a64d8468ee9edbb0a8b91d5beeedb/vaft/vaft.user.js#L4508-L4547)

---

## Tests and diagnostics worth adapting

### 🎞️ Replay full breaks, a playlist rotation, and opening a page mid-break

The fork has sanitized v1/v2 master and media exchanges and tests the shipped hooks. Upstream has a 42-poll two-ad midroll, a 47-poll rotation capture, and a 59-poll page-open capture.

**Adapt:** validate the captures with the fork's redactor and add replay cases to the existing harness for session boundaries, media sequence, ad marker persistence, and recovery across polls.

🔗 [Two-ad fixture](https://github.com/ryanbr/TwitchAdSolutions/blob/1a525f65d0b785701ad0ce36733ff83874d2bf55/tests/fixtures/midroll-2adpod-2026-12-03.json) · [Rotation fixture](https://github.com/ryanbr/TwitchAdSolutions/blob/1a525f65d0b785701ad0ce36733ff83874d2bf55/tests/fixtures/midroll-rotation-2026-12-03.json) · [Page-open fixture](https://github.com/ryanbr/TwitchAdSolutions/blob/1a525f65d0b785701ad0ce36733ff83874d2bf55/tests/fixtures/midroll-pageopen2-2026-12-03.json) · [Fork replay tests](https://github.com/xBandaku/TwitchAdSolutions/blob/9e756cde337a64d8468ee9edbb0a8b91d5beeedb/tests/captured.test.js#L40-L73)

### 🎯 Strengthen URL and timing assertions selectively

Upstream's exact URL assertions are useful where the fork currently checks a substring, such as redirected-master tests. The fake-clock pattern for expiry tests also transfers, using the fork's own per-type lockout and retry settings. Upstream's Windows changes target its separate tooling tests; the fork's existing validate matrix already includes Windows.

🔗 [Upstream PR #359](https://github.com/ryanbr/TwitchAdSolutions/pull/359) · [Upstream PR #356](https://github.com/ryanbr/TwitchAdSolutions/pull/356) · [Upstream PR #358](https://github.com/ryanbr/TwitchAdSolutions/pull/358) · [Fork request tests](https://github.com/xBandaku/TwitchAdSolutions/blob/9e756cde337a64d8468ee9edbb0a8b91d5beeedb/tests/requests.test.js#L28-L40) · [Fork validate workflow](https://github.com/xBandaku/TwitchAdSolutions/blob/9e756cde337a64d8468ee9edbb0a8b91d5beeedb/.github/workflows/validate.yml#L15-L31)

### 🧊 Improve diagnosis of frozen playback by recording evidence at the recovery decision

Upstream distinguishes a gap from a decoder frozen inside a buffered range, includes visibility across an ad break, and cancels delayed recovery if a new break, changed video element, or ended video invalidates the check. The fork already has its own visibility-aware wedge and gap-jump logic.

**Adapt:** use the upstream cases to exercise the local monitor, and use the local structured report for any new diagnostics.

🔗 [Upstream gap seek PR #346](https://github.com/ryanbr/TwitchAdSolutions/pull/346) · [Upstream decoder nudge PR #349](https://github.com/ryanbr/TwitchAdSolutions/pull/349) · [Upstream delayed recheck PR #354](https://github.com/ryanbr/TwitchAdSolutions/pull/354) · [Upstream diagnostics PR #364](https://github.com/ryanbr/TwitchAdSolutions/pull/364) · [Fork wedge tests](https://github.com/xBandaku/TwitchAdSolutions/blob/9e756cde337a64d8468ee9edbb0a8b91d5beeedb/tests/vaft.test.js#L104-L151)

---

## Issues and branches

**Upstream reports the fork can reproduce**

| Issue | What it shows |
|---|---|
| [#338](https://github.com/ryanbr/TwitchAdSolutions/issues/338) | A log where every queried backup was ad-laden, followed by recovery to 1080p |
| [#339](https://github.com/ryanbr/TwitchAdSolutions/issues/339) | Persistent buffering and a separate stuck-after-break symptom. The maintainer associates the latter with an upstream 68.5.84 skipped-reload regression. |
| [#342](https://github.com/ryanbr/TwitchAdSolutions/issues/342) | Quality drifting after a break |

**Branches and PRs**

Git advertised 186 upstream branch refs and the GitHub API returned zero open pull requests. The latest testing variants are source files on `master`. PR #365 changes the same-codec default there, and PR #361 adds release player types. Both are candidates for local playback comparison on codec, quality, and restoration. The recommended changes above all have sources on upstream `master`.

🔗 [Upstream branches](https://github.com/ryanbr/TwitchAdSolutions/branches) · [Open pull requests](https://github.com/ryanbr/TwitchAdSolutions/pulls?q=is%3Apr+is%3Aopen) · [PR #365](https://github.com/ryanbr/TwitchAdSolutions/pull/365) · [PR #361](https://github.com/ryanbr/TwitchAdSolutions/pull/361)

---

## Changes the fork already covers

- ✅ The refused video-swap master returning its original status, stale recovery-cache handling, and skipping hidden wedge and drift checks appear on both sides. Upstream credits fork changes in each case.
- ✅ The fork retains the most recently used stream.
- ✅ The fork already sets the workflow token to `contents: read`.
- ✅ The fork's capture sanitizer removes the tested assignment and ad tracking values.
- ℹ️ Upstream's newer VAFT version numbers include independent changes and fixes derived from the fork.

🔗 [Upstream refused-master fix](https://github.com/ryanbr/TwitchAdSolutions/commit/3bc4eba158cd2ddf4e62bcde346917b652cb2d8f) · [Upstream cache age fix](https://github.com/ryanbr/TwitchAdSolutions/commit/0e893c34acd1499a0ae8e61fdde940cfc7b9ce2a) · [Upstream hidden playback fix](https://github.com/ryanbr/TwitchAdSolutions/commit/c70dc59d03f6d38e0e0c63dcec5891dd44be0373) · [Upstream CI permissions PR](https://github.com/ryanbr/TwitchAdSolutions/pull/355) · [Fork capture sanitizer](https://github.com/xBandaku/TwitchAdSolutions/blob/9e756cde337a64d8468ee9edbb0a8b91d5beeedb/tests/capture.js#L25-L93)

> [!IMPORTANT]
> **Evidence:** Git history, shipped source, and GitHub issue evidence informed this review. The local `npm test` suite passed. The worker generation, playlist error, redaction, and storage probes used synthetic inputs. Playback behavior on Twitch and the upstream test suite were outside the verification performed here.
