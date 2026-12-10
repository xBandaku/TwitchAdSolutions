<h1 align="center">TwitchAdSolutions</h1>

<p align="center">
  <a href="https://github.com/xBandaku/TwitchAdSolutions/releases"><img src="https://img.shields.io/github/v/release/xBandaku/TwitchAdSolutions?display_name=tag&label=version" alt="Latest version"></a>
  <a href="https://github.com/xBandaku/TwitchAdSolutions/stargazers"><img src="https://img.shields.io/github/stars/xBandaku/TwitchAdSolutions?style=flat" alt="GitHub stars"></a>
  <a href="https://github.com/xBandaku/TwitchAdSolutions/releases"><img src="https://img.shields.io/github/downloads/xBandaku/TwitchAdSolutions/total?label=downloads" alt="Total downloads"></a>
</p>

<p align="center">
  Twitch ad-blocking scripts for userscript managers and uBlock Origin. Start with <strong>vaft</strong>.<br>
  Playback may pause or temporarily drop to 360p during ads.
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#scripts">Scripts</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#troubleshooting">Troubleshooting</a> ·
  <a href="#development">Development</a>
</p>

---

## Install

> [!IMPORTANT]
> Use **one** Twitch-specific ad blocker at a time. Remove older TwitchAdSolutions installations first, then choose one method below.

### Option A: Violentmonkey (userscript)

1. Install [Violentmonkey](https://violentmonkey.github.io/).
2. Open [vaft.user.js](https://raw.githubusercontent.com/xBandaku/TwitchAdSolutions/master/vaft/vaft.user.js) and confirm installation. If your browser downloads the file, import it through Violentmonkey's dashboard.
3. Reload Twitch.

| Userscript manager | Status |
|---|---|
| [Violentmonkey](https://violentmonkey.github.io/) | ✅ Works |
| [Tampermonkey](https://www.tampermonkey.net/) | ✅ Works |
| [Userscripts for Safari](https://apps.apple.com/us/app/userscripts/id1463298887) | ✅ Works |
| Greasemonkey | ❌ Incompatible |

See [troubleshooting](issues.md) for userscript permissions.

### Option B: uBlock Origin

1. Open the uBlock Origin dashboard, add this to **My filters**, and apply changes:

   ```text
   twitch.tv##+js(twitch-videoad)
   ```

2. In **Settings**, enable **I am an advanced user** and open the cog beside it.
3. Set `userResourcesLocation` and apply changes:

   ```text
   userResourcesLocation https://raw.githubusercontent.com/xBandaku/TwitchAdSolutions/master/vaft/vaft-ublock-origin.js
   ```

4. Disable and re-enable uBlock Origin (or restart your browser), then reload Twitch.

> [!TIP]
> If you already use custom resources, append the URL in step 3 separated by a space. See uBlock Origin's [advanced settings](https://github.com/gorhill/uBlock/wiki/Advanced-settings#userresourceslocation).

**To uninstall:** remove the filter and this resource URL. Set `userResourcesLocation` back to `unset` only if no other custom resources remain.

---

## Scripts

`vaft` tries backup streams first, then strips ad segments if none are available. If it does not work for you, try `video-swap-new`, which uses a different backup-stream implementation.

| Script | Userscript | uBlock Origin |
| --- | --- | --- |
| ⭐ **vaft** (recommended) | [Install](https://raw.githubusercontent.com/xBandaku/TwitchAdSolutions/master/vaft/vaft.user.js) | [Resource](https://raw.githubusercontent.com/xBandaku/TwitchAdSolutions/master/vaft/vaft-ublock-origin.js) |
| **video-swap-new** | [Install](https://raw.githubusercontent.com/xBandaku/TwitchAdSolutions/master/video-swap-new/video-swap-new.user.js) | [Resource](https://raw.githubusercontent.com/xBandaku/TwitchAdSolutions/master/video-swap-new/video-swap-new-ublock-origin.js) |
| **twitch-brave-fix** (Brave only, add alongside vaft or video-swap-new) | [Install](https://raw.githubusercontent.com/xBandaku/TwitchAdSolutions/master/vaft/twitch-brave-fix.user.js) | [Resource](https://raw.githubusercontent.com/xBandaku/TwitchAdSolutions/master/vaft/twitch-brave-fix-ublock-origin.js) |

> [!NOTE]
> The Brave helper works around Brave fingerprint checks on Twitch requests and skips installation on other browsers. Retrying rejected requests with rewritten headers requires the userscript version.

---

## Configuration

**No configuration is required.**

### Settings panel

In `vaft` and `video-swap-new`, click **Ad blocker settings** in the bottom-right corner of Twitch to:

- configure playback
- move or hide the button (press **Alt+Shift+A** outside a text field to reopen it)
- view **Recent playback improvements**
- export/import settings as JSON

Button position and visibility apply immediately; reload Twitch after saving playback changes.

In `vaft`, **Advanced recovery settings** exposes recovery toggles (`alignBackupSequence`, `keepBackupSessions`, `untrackedReload`, `unhookedPageReload`) plus **Refresh the page if player recovery fails** (off by default, rate-limited to once every 5 minutes per tab; a page refresh can trigger another ad and interrupt chat).

### Diagnostics

| Tool | What it does |
|---|---|
| **Show backup and recovery status** | Displays the active backup type, resolution, worker hook status, and latest recovery request |
| **Playback timeline** | Expand for recent events |
| **Export diagnostics** | Saves the local event log |
| **Generate bug report** | Prepares a pre-filled issue template (including recent redacted `[AD DEBUG]` console lines in `vaft`) |

> [!NOTE]
> Nothing is sent automatically. Review the output before sharing.

### Advanced settings

Console overrides use the `twitchAdSolutions_` prefix in `localStorage`. For example, to hide the "Blocking ads" banner:

```js
localStorage.setItem('twitchAdSolutions_hideAdOverlay', 'true');
```

To restore the default, remove the key and reload:

```js
localStorage.removeItem('twitchAdSolutions_hideAdOverlay');
```

**vaft and video-swap-new**

| Setting | Default | Effect |
| --- | --- | --- |
| `reloadPlayerAfterAd` | `true` | Prefer reloading after ads. Set to `false` to prefer pause/play (required recovery reloads still run). |
| `playerType` | `popout` | Player type for token requests: `popout`, `embed`, `site`, or `autoplay` (`autoplay` can cap quality at 360p). |
| `hideAdOverlay` | Unset | Set to `true` to hide the "Blocking ads" banner. |
| `pinBackupPlayerType` | vaft: `true`; video-swap-new: `false` | Remember successful backup types (never pins `autoplay`). |
| `reloadCooldownSeconds` | `30` | Minimum seconds between reloads (`0` disables the cooldown; some recovery paths bypass it). |
| `earlyReloadPollThreshold` | vaft: `3`; video-swap-new: `5` | Consecutive fully stripped polls (~2 s each) before an early reload (`0` disables). |

**vaft only**

| Setting | Default | Effect |
| --- | --- | --- |
| `disableReloadCap` | Unset | Set to `true` to allow repeated buffer-monitor reloads (may cause reload loops). |
| `preferLowQualityBackup` | `true` | Allow the 360p `autoplay` fallback and stalled-stripping recovery. |
| `backupSwapFirst` | `true` | Try backup streams first; set to `false` to strip ad segments first. |
| `driftCorrectionRate` | `1.1` | Playback speed used to catch up to live after a reload (`0` disables). |
| `fastAutoplayFirstTry` | `true` | Try `autoplay` first when the previous break ended on it; `false` always probes Source backups first. |
| `recoverFromSilentMute` | `true` | Unmute after a reload if you had unmuted earlier in the session. |
| `disableAdSpoofing` | `true` | Skip sending ad-tracking beacons. |
| `disablePostBreakWedge` | Unset | Set to `true` to disable recovery when video freezes with audio playing after a break. |
| `iosSoftReload` | `true` | Keep the existing player element when reloading on Apple touch devices. |
| `alignBackupSequence` | `true` | Align backup segment numbering with the live stream so the player does not skip segments. |
| `keepBackupSessions` | `true` | Reuse an ad-laden backup session for up to 60 s instead of requesting a new preroll every poll. |
| `untrackedReload` | `true` | Reload the player (up to twice in 10 min) when an untracked live playlist carries ads. |
| `unhookedPageReload` | `true` | Reload the page once (at most every 10 min per tab) if a player reload fails to hook the worker. |

> [!NOTE]
> During an `autoplay` backup, Twitch's quality menu may still display Source while playback is at 360p. `vaft` attempts to restore full quality when the break ends.

---

## Troubleshooting

**Quick checks**
1. Verify the script is enabled with the required browser permissions.
2. Reload Twitch.
3. Disable other Twitch-specific ad blockers or conflicting player extensions.

**More help**
- 🛠️ [Troubleshooting](issues.md): freezing, buffering, and missing injection
- 🔍 [DEBUG.md](DEBUG.md): reading the `[AD DEBUG]` console output
- 📋 [full-list.md](full-list.md): other Twitch ad-blocking options
- 🐛 [Open a bug report](https://github.com/xBandaku/TwitchAdSolutions/issues/new) with your browser, script version, extensions, and `[AD DEBUG]` console logs

---

## Development

See [REQUIREMENTS.md](REQUIREMENTS.md) for prerequisites and full setup instructions.

```sh
npm ci --ignore-scripts
npm test
npm run lint
npm run test:browser
npm run test:package
```

| Command | What it does |
|---|---|
| `npm test` | Runs captured-playlist replays (`tests/fixtures/`), synthetic resilience checks, and repository/sync tests |
| `npm run capture:playlist -- <channel> <out.json> [playerType] [v1\|v2]` | Records a sanitized live playlist fixture |
| `npm run live:background -- <channel>` | Runs a hidden-tab playback check in Chrome (`--help` lists options) |

---

## Credits and license

Fork of [ryanbr/TwitchAdSolutions](https://github.com/ryanbr/TwitchAdSolutions), originally based on [pixeltris/TwitchAdSolutions](https://github.com/pixeltris/TwitchAdSolutions).

Thanks to [@ryanbr](https://github.com/ryanbr) for maintaining the upstream project and for the research and fixes selectively incorporated into this fork, and to [@Helli24](https://github.com/Helli24) ([Helli24/TwitchAdSolutions](https://github.com/Helli24/TwitchAdSolutions)) for the ported vaft alignment and recovery fixes.

[MIT](LICENSE). See [releases](https://github.com/xBandaku/TwitchAdSolutions/releases) for versioned downloads and [CHANGELOG.md](CHANGELOG.md) for release history.
