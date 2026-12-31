<h1 align="center">TwitchAdSolutions</h1>

<p align="center">
  Twitch ad-blocking scripts for userscript managers and uBlock Origin.<br>
  During ads they switch to an ad-free backup stream, or strip the ad segments when no backup is clean.
</p>

<p align="center">
  <a href="https://github.com/xBandaku/TwitchAdSolutions/releases"><img src="https://img.shields.io/github/v/release/xBandaku/TwitchAdSolutions?display_name=tag&label=version" alt="Latest version"></a>
  <a href="https://github.com/xBandaku/TwitchAdSolutions/actions/workflows/validate.yml"><img src="https://img.shields.io/github/actions/workflow/status/xBandaku/TwitchAdSolutions/validate.yml?branch=master&label=checks" alt="Project checks"></a>
  <a href="https://github.com/xBandaku/TwitchAdSolutions/releases"><img src="https://img.shields.io/github/downloads/xBandaku/TwitchAdSolutions/total?label=downloads" alt="Total downloads"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/xBandaku/TwitchAdSolutions" alt="MIT license"></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#browser-extension-experimental">Browser Extension</a> ·
  <a href="#settings">Settings</a> ·
  <a href="#troubleshooting">Troubleshooting</a> ·
  <a href="#development">Development</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

---

## Install

The latest release is [v68.5.67](https://github.com/xBandaku/TwitchAdSolutions/releases/tag/v68.5.67), which includes versioned downloads of vaft, both extension builds, the full archive and `SHA256SUMS`. The links in the table below install the current files from `master`.

> [!IMPORTANT]
> Run one Twitch ad blocker at a time. Remove any older TwitchAdSolutions install before adding a new one.

| Script | Userscript | uBlock Origin | Use it when |
| --- | --- | --- | --- |
| ⭐ **vaft** | [Install](https://raw.githubusercontent.com/xBandaku/TwitchAdSolutions/master/vaft/vaft.user.js) | [Resource URL](https://raw.githubusercontent.com/xBandaku/TwitchAdSolutions/master/vaft/vaft-ublock-origin.js) | Start here. |
| video-swap-new | [Install](https://raw.githubusercontent.com/xBandaku/TwitchAdSolutions/master/video-swap-new/video-swap-new.user.js) | [Resource URL](https://raw.githubusercontent.com/xBandaku/TwitchAdSolutions/master/video-swap-new/video-swap-new-ublock-origin.js) | vaft misbehaves for you. It uses a different backup-stream implementation. |
| twitch-brave-fix | [Install](https://raw.githubusercontent.com/xBandaku/TwitchAdSolutions/master/vaft/twitch-brave-fix.user.js) | [Resource URL](https://raw.githubusercontent.com/xBandaku/TwitchAdSolutions/master/vaft/twitch-brave-fix-ublock-origin.js) | You use Brave. Add it next to vaft or video-swap-new, not instead of them. The userscript version covers more than the uBlock Origin version. |

A fourth script, [strip](https://raw.githubusercontent.com/xBandaku/TwitchAdSolutions/master/strip/strip.user.js), only removes ad segments and never switches streams, so playback stops until the break ends. It is userscript only and has no settings panel.

> [!NOTE]
> Playback can pause briefly or drop to 360p while an ad break runs. vaft tries to restore full quality when the break ends. During a blocked break the scripts also hide leftover ad labels and separate ad players that Twitch places beside the stream or in chat. Those hides stay on the ad slot and leave the browse page, navigation and main content visible.

### Userscript manager

1. Install [Violentmonkey](https://violentmonkey.github.io/), [Tampermonkey](https://www.tampermonkey.net/) or [Userscripts for Safari](https://apps.apple.com/us/app/userscripts/id1463298887). Greasemonkey does not work.
2. Open the vaft **Install** link above and confirm. If the browser downloads the file instead, import it from the manager's dashboard.
3. Reload Twitch. vaft, strip and the Brave helper match `https://*.twitch.tv/*` only.

If you already installed a userscript from this fork, remove it and install it again. The scripts now use the namespace `https://github.com/xBandaku/TwitchAdSolutions`, so the manager treats them as a different script from the earlier install.

> [!TIP]
> On Chrome with a Manifest V3 manager such as Tampermonkey, turn on **Allow user scripts** in the extension's details page first ([more](issues.md)).

### uBlock Origin

1. In the uBlock Origin dashboard, add this line to **My filters** and apply:

   ```text
   twitch.tv##+js(twitch-videoad)
   ```

2. In **Settings**, tick **I am an advanced user**, then click the cog next to it.
3. Set `userResourcesLocation` to the resource URL and apply:

   ```text
   userResourcesLocation https://raw.githubusercontent.com/xBandaku/TwitchAdSolutions/master/vaft/vaft-ublock-origin.js
   ```

   If the setting already holds other URLs, add this one after them, separated by a space ([uBlock docs](https://github.com/gorhill/uBlock/wiki/Advanced-settings#userresourceslocation)).
4. Disable and re-enable uBlock Origin, or restart the browser, then reload Twitch.

<details>
<summary>Uninstalling the uBlock Origin version</summary>

Remove the `twitch.tv##+js(twitch-videoad)` filter and the resource URL. Set `userResourcesLocation` back to `unset` only if no other custom resources are left.

</details>

---

## Browser Extension (Experimental)

This is a **standalone Chrome and Firefox browser extension**. It is not a userscript. Do not install it in Violentmonkey, Tampermonkey, Userscripts, or any other userscript manager. Run only one Twitch ad blocker at a time: turn off vaft, video-swap-new, strip, and any other Twitch ad blocker before you use the extension.

> [!WARNING]
> The browser extension is **experimental**. Use it at your own risk.

It blocks local CSAI ads, Twitch `FetchAds` responses, and ad overlays. When the live playlist has ads, it swaps to a signed-out clean backup stream. On channels that keep a public recording, it can fall back to that live-archive VOD. A bring-your-own relay is optional, off until you enter a URL, and needs no account.

### Install from GitHub Releases

Prebuilt zips need no Node.js and no build step.

1. From [v68.5.67](https://github.com/xBandaku/TwitchAdSolutions/releases/tag/v68.5.67), download [`TwitchAdSolutions-extension-chrome-v68.5.67.zip`](https://github.com/xBandaku/TwitchAdSolutions/releases/download/v68.5.67/TwitchAdSolutions-extension-chrome-v68.5.67.zip) for Chrome, Brave, or Edge, or [`TwitchAdSolutions-extension-firefox-v68.5.67.zip`](https://github.com/xBandaku/TwitchAdSolutions/releases/download/v68.5.67/TwitchAdSolutions-extension-firefox-v68.5.67.zip) for Firefox.
2. Unzip it into an empty folder. `manifest.json` sits at the root of that folder, so the folder is ready to load.

If a release does not list those zip files yet, [build from source](extension/README.md#build-from-source).

**Chrome, Brave, or Edge**

1. Open `chrome://extensions`. In Edge, open `edge://extensions`. In Brave, open `brave://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose the unzipped folder.

**Firefox**

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on**.
3. Choose `manifest.json` in the unzipped folder.

Firefox removes a temporary add-on when the browser restarts.

Its toolbar popup can pause the extension, allow ads on the current channel, switch the live archive fallback and overlay hiding, and save a relay URL. Options, the optional relay, and building from source are in [`extension/README.md`](extension/README.md).

---

## Settings

Nothing needs configuring. To change behaviour in vaft or video-swap-new, click **Ad blocker settings** in the bottom-right corner of Twitch. From there you can:

- change playback and recovery options (reload Twitch after saving)
- move or hide the button; **Alt+Shift+A** reopens the panel when it is hidden
- read **Recent playback improvements**
- export or import your settings as JSON

vaft puts its extra options under **Advanced recovery settings**. One of them, **Refresh the page if player recovery fails**, is off by default because a page refresh can start another ad and interrupts chat. When on, it runs at most once every 5 minutes per tab.

### Diagnostics

Turn on **Show backup and recovery status** to see the active backup type, resolution, worker hook status and latest recovery request on the player. **Playback timeline** lists recent events. **Export diagnostics** saves the local event log, and **Generate bug report** fills in an issue template; in vaft it includes recent `[AD DEBUG]` console lines with channel names, URLs and tokens redacted.

> [!NOTE]
> Nothing is sent anywhere until you submit it yourself, so read it first.

<details>
<summary>All settings as <code>localStorage</code> keys</summary>

<br>

Every setting is stored in `localStorage` under the prefix `twitchAdSolutions_`, so you can also set one from the browser console on twitch.tv and reload:

```js
localStorage.setItem('twitchAdSolutions_hideAdOverlay', 'true');   // set
localStorage.removeItem('twitchAdSolutions_hideAdOverlay');        // back to default
```

**vaft and video-swap-new**

| Key | Default | Effect |
| --- | --- | --- |
| `playerType` | `popout` | Player type for token requests: `popout`, `embed`, `site`, `mobile_web` or `autoplay`. `autoplay` can cap quality at 360p. Also works in strip, where the default is `site`. |
| `reloadPlayerAfterAd` | `true` | Reload the player after ads. `false` prefers pause/play, though required recovery reloads still run. |
| `pinBackupPlayerType` | vaft `true`, video-swap-new `false` | Remember the backup type that worked last. `autoplay` is never pinned. |
| `hideAdOverlay` | `false` | Hide the "Blocking ads" banner. |
| `reloadCooldownSeconds` | `30` | Minimum seconds between reloads. `0` disables it; some recovery paths ignore it. |
| `earlyReloadPollThreshold` | vaft `3`, video-swap-new `5` | Fully stripped playlist polls (about 2 s each) before an early reload. `0` disables. |
| `disableVodAdBlock` | `false` | Let the ad requests on replay (VOD) pages through. Blocked by default; also works in strip. |

**vaft only**

| Key | Default | Effect |
| --- | --- | --- |
| `backupSwapFirst` | `true` | Try backup streams first. `false` strips ad segments first. |
| `preferLowQualityBackup` | `true` | Allow the 360p `autoplay` fallback and stalled-stripping recovery. |
| `fastAutoplayFirstTry` | `true` | Try `autoplay` first when the previous break ended on it. `false` always probes full-quality backups first. |
| `driftCorrectionRate` | `1.1` | Playback speed used to catch up to live after a reload. `0` disables. |
| `recoverFromSilentMute` | `true` | Unmute after a reload if you had unmuted earlier in the session. |
| `alignBackupSequence` | `true` | Number backup segments to match the live stream so the player does not skip them. |
| `keepBackupSessions` | `true` | Reuse a backup session that still has ads for up to 60 s instead of requesting a new preroll on every poll. |
| `backupTokensSignedOut` | `true` | Request backup tokens as a signed-out viewer so backups do not inherit your account's ad break. Your own stream stays signed in. If signed-out backups are refused or return no usable playlist, vaft switches to signed-in backups for that stream. |
| `openBackupEarly` | `false` | Experimental. Keep one backup stream open between ad breaks, because streams opened during a break often have ads. Adds a small playlist request every 6 s while you watch. Does not help with an ad that plays when you open a stream. |
| `liveRecordingBackup` | `false` | Experimental. When every backup has ads, play the recording that Twitch makes of the running stream. Works on channels that save their broadcasts for everyone. The picture runs about 25 seconds behind during the ad, then the player reloads and jumps back to live, so you miss that part. In a hidden tab the jump waits until you are back on the page, and in Picture-in-Picture playback can stay behind live until the next reload. Adds about three small requests at the start of each break. |
| `extraBackupTypes` | `true` | When every web backup has ads, also try the Android app's stream and the 360p mini player. They use your account's token when you are logged in, and the mini player is then tried first when you open a stream into an ad. |
| `replayDvrPlaylists` | `true` | Play a replay's plain files when Twitch sends one with ads stitched into the video. |
| `liveMarkerBreakEnd` | `true` | End a break as soon as Twitch marks the stream live again, instead of waiting 20-30 s for old ad markers to leave the playlist. |
| `untrackedReload` | `true` | Reload the player, up to twice in 10 minutes, when an untracked live playlist carries ads. |
| `unhookedPageReload` | `true` | Refresh the page, at most once every 10 minutes per tab, if a player reload fails to attach vaft. |
| `pageRefreshFallback` | `false` | Refresh the page after two failed player resets. At most once every 5 minutes per tab. |
| `disableAdSpoofing` | `true` | Skip sending ad-completion beacons. |
| `disablePostBreakWedge` | `false` | Turn off recovery for video that freezes after a break while audio keeps playing. |
| `disableReloadCap` | `false` | Allow repeated buffer-monitor reloads. Can cause reload loops. |
| `iosSoftReload` | `true` | Keep the existing player element when reloading on Apple touch devices. |

During an `autoplay` backup, Twitch's quality menu can still say Source while the video is 360p.

</details>

---

## Troubleshooting

First check that the script is enabled and has the permissions it needs, that no other Twitch ad blocker is running, and reload the page. Open the developer console on a stream: vaft prints `[AD DEBUG] TwitchAdSolutions vaft v<version> loading` when it starts.

### Known extension conflicts

> [!WARNING]
> These extensions change the same Twitch requests and are known to break the scripts: **7TV, TTV-AB, Purple AdBlock and TwitchNoSub**. Disable them on twitch.tv.

### More help

- 🛠️ [issues.md](issues.md): freezing, buffering, black screens and scripts that never load
- 🔍 [DEBUG.md](DEBUG.md): opening the console and reading the `[AD DEBUG]` lines
- 📋 [full-list.md](full-list.md): other ways to block Twitch ads, including mobile
- 🐛 [Open a bug report](https://github.com/xBandaku/TwitchAdSolutions/issues/new?template=bug_report.yml) with your browser, script version, extensions and console log, or attach the output of **Generate bug report**

---

## Development

Plain browser JavaScript with no build step; every script ships exactly as committed. The browser extension is built separately from `extension/`. [REQUIREMENTS.md](REQUIREMENTS.md) covers prerequisites and setup, including Windows.

```sh
npm ci --ignore-scripts
npm test               # captured playlist replays, synthetic resilience checks, repository and sync tests
npm run lint
npm run test:browser   # offline Twitch fixtures in Chromium, Firefox and WebKit (run npx playwright install once)
npm run test:package   # builds release-artifact/ with SHA256SUMS and the extension zips
```

`npm run test:package` also builds the Chrome and Firefox extension zips. It runs `npm ci --ignore-scripts` in `extension/` automatically if esbuild is not installed there.

CI runs the tests on Node 24 (Ubuntu) and Node 22 (Windows) and the browser fixtures in Chromium, Firefox and WebKit on pull requests and code pushes to master. The release workflow runs the tests on Node 24 (Ubuntu) along with the browser fixtures. PRs that only touch Markdown run source lint only.

<details>
<summary>Live testing</summary>

<br>

- `npm run capture:playlist -- <channel> <out.json> [playerType] [v1|v2]` records a sanitized live playlist fixture.
- `npm run live:background -- <channel>` runs a hidden-tab playback check in Chrome; `--help` lists the options. Its `log.txt` includes vaft's worker-side `[AD DEBUG]` lines.
- [streamerhouse](https://www.twitch.tv/streamerhouse) runs ads regularly, which makes it a good channel for live ad-break checks.
- Joining a channel usually lands in a preroll or a break already in progress. To test a break that starts while the stream is playing, add `--skip-breaks 1` and a longer `--seconds`.

</details>

---

## Credits and license

Fork of [ryanbr/TwitchAdSolutions](https://github.com/ryanbr/TwitchAdSolutions), itself based on [pixeltris/TwitchAdSolutions](https://github.com/pixeltris/TwitchAdSolutions). Thanks to [@ryanbr](https://github.com/ryanbr) for maintaining upstream and for the research and fixes ported here, and to [@Helli24](https://github.com/Helli24) ([Helli24/TwitchAdSolutions](https://github.com/Helli24/TwitchAdSolutions)) for the vaft alignment, recovery and live-marker fixes. The live-recording fallback in vaft is adapted from his code ([#73](https://github.com/Helli24/TwitchAdSolutions/pull/73), [#74](https://github.com/Helli24/TwitchAdSolutions/pull/74), [#75](https://github.com/Helli24/TwitchAdSolutions/pull/75), MIT).

Several vaft recovery steps follow [TTV-AB](https://github.com/GosuDRM/TTV-AB) by GosuDRM ([license](https://github.com/GosuDRM/TTV-AB/blob/HEAD/LICENSE)), most of them by way of ryanbr's version.

These projects gave ideas only. The code here was written separately and none of theirs is included.

| Project | License | Idea |
| --- | --- | --- |
| [adparry](https://github.com/adparry/adparry) | GPL-3.0 | Keeping a backup open before ads, lining up backups by segment number |
| [ViolaTV](https://github.com/sabopura/violatv-morphe-patches) | GPL-3.0 | Refusing backups that have ended, lining up by segment number |
| [TwitchPlus](https://github.com/Kite1219/TwitchPlus-AdBlock-Rewind) | None given | Lining up by segment number |
| [MATTEO12SA/TwitchAdBlockDirectsVOD](https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD) | MIT | Keeping a backup open before ads, lining up by segment number |
| [ad-skipper-for-twitch](https://github.com/berkaymhc/ad-skipper-for-twitch) | MIT | Keeping a backup open before ads |
| [scamorza/TwitchAdBlock](https://github.com/scamorza/TwitchAdBlock), [W-A-T-T-E/Twitch-AdBlock](https://github.com/W-A-T-T-E/Twitch-AdBlock) | MIT | Lining up by segment number |
| [twitch-adswap](https://github.com/wojciechjablonski96/twitch-adswap) | MIT | Warning about Twitch's second web player |
| [purple-imp](https://github.com/Banobo/purple-imp) | MIT | uBlock Origin files must have no blank lines |
| [Purple AdBlock](https://github.com/arthurbolsoni/Purple-adblock), [TTV-AB](https://github.com/GosuDRM/TTV-AB) by GosuDRM | Apache-2.0, modified MIT | Playing the live recording when every backup has ads |

Released under the [MIT license](LICENSE). Versioned downloads are on the [releases page](https://github.com/xBandaku/TwitchAdSolutions/releases) and history is in [CHANGELOG.md](CHANGELOG.md).
