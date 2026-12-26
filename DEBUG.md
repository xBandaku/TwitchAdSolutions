# 🔍 Debugging TwitchAdSolutions

> How to read the `[AD DEBUG]` console output, recognise a healthy ad break, and report a bug with the right information.

## Contents

1. [Opening the browser console](#opening-the-browser-console)
2. [What to look for](#what-to-look-for)
3. [Common issues](#common-issues)
4. [Reporting a bug](#reporting-a-bug)
5. [localStorage configuration](#localstorage-configuration)

---

## Opening the browser console

| Browser | Open console | Filter to our logs |
|---|---|---|
| **Chrome / Edge** | `F12` or `Ctrl+Shift+J` (Windows/Linux) / `Cmd+Option+J` (Mac), then the **Console** tab | Change the level from `Default` to `INFO` only |
| **Firefox** | `F12` or `Ctrl+Shift+K` (Windows/Linux) / `Cmd+Option+K` (Mac), then the **Console** tab | Change to `INFO` only |
| **Safari** | Enable Developer Tools first (**Settings › Advanced › Show Develop menu**), then `Cmd+Option+C` and the **Console** tab | — |

> [!TIP]
> Copy **20+ lines** of the debug output and paste them into the GitHub report. The more debug info, the better.

---

## What to look for

### ✅ Startup (should appear on every page load)

```
[AD DEBUG] TwitchAdSolutions vaft v143 loading
[AD DEBUG] Config: ReloadPlayerAfterAd = true, ForceAccessTokenPlayerType = popout, PinBackupPlayerType = true
[AD DEBUG] Window fetch hook installed
[AD DEBUG] GQL headers captured — DeviceId: yes, Auth: yes, Integrity: no
[AD DEBUG] Worker intercepted — injecting ad-block hooks
[AD DEBUG] New stream session — channel: <channel>, API: v2
```

> [!WARNING]
> If you don't see `vaft v<number> loading`, the script isn't running. Check your userscript manager or uBO resource override.

### ✅ Normal ad break: ad-free backup, nothing stripped

```
[AD DEBUG] Ad detected — type: midroll, channel: <channel>, pod: 1 ad(s) (~30s expected), signifiers: stitched, stitched-ad, X-TV-TWITCH-AD
[AD DEBUG] Blocking midroll ads (embed) — backup found in 137ms
[AD DEBUG] Finished blocking ads — stripped 0 ad segments, duration: 32s
[AD DEBUG] No ad segments stripped — the embed backup covered the break
[AD DEBUG] End-of-break reload: embed — flushing MediaSource to prevent A/V desync accumulation
[AD DEBUG] Reloading Twitch player (hard, attempt 1/2)
```

The backup stream had no ads, so nothing was stripped. The player reloads once afterwards to drop the backup's buffered segments (and to get Source quality back after the 360p `autoplay` backup).

> [!NOTE]
> While the tab is hidden, the reload keeps the current player and only refreshes the token, logged as `soft, tab hidden`, so a stream playing in the background keeps going.

### ✅ Normal ad break: SSAI, segments stripped

```
[AD DEBUG] Ad detected — type: midroll, channel: <channel>, pod: 1 ad(s) (~30s expected), signifiers: stitched, stitched-ad, X-TV-TWITCH-AD
[AD DEBUG] Blocking midroll ads (embed) — backup found in 773ms
[AD DEBUG] All segments stripped — restoring 1 recovery segments
[AD DEBUG] Finished blocking ads — stripped 16 ad segments, duration: 32s
[AD DEBUG] Reloading Twitch player (hard, attempt 1/2)
[AD DEBUG] Drift correction: catching up at 1.1x
[AD DEBUG] Drift correction complete — resumed normal playback speed
```

Real ad segments were removed. The player reloads after the ad break and catches up to live.

### ⭐ CSAI fast path: no backup switch

```
[AD DEBUG] Ad detected — type: midroll, channel: <channel>, pod: 1 ad(s) (~30s expected), signifiers: stitched, stitched-ad, X-TV-TWITCH-AD
[AD DEBUG] CSAI fast path — all segments live, skipping backup search
[AD DEBUG] Finished blocking ads — stripped 0 ad segments, duration: 32s
[AD DEBUG] CSAI-only ad break (stripped 0) — clearing backup without player action
```

Best case: no backup stream switch and no rebuffer gap. The main stream plays uninterrupted.

---

## Common issues

### Script not loading

| Console message | Meaning |
|---|---|
| No `[AD DEBUG]` messages at all | Script not injected. Check the userscript manager is enabled for twitch.tv |
| `Failed to fetch worker JS — falling back to unmodified worker` | Sync XHR blocked (iOS Safari). Stream plays but ads won't be blocked |
| `CONFLICT: vaft v<X> skipped — another script already active (v<Y>)` | Duplicate scripts installed. Remove one |

### Ads leaking through

| Console message | Meaning |
|---|---|
| `No ad-free backup stream found` | All backup player types also have ads. Ads may show briefly |
| `Live recording found in Xms` | `liveRecordingBackup` is on and the channel's recording is ready in case no backup is ad-free |
| `Playing the live recording` | No backup is ad-free, so the recording plays. The line says how far its end is behind live |
| `Live recording not available — ...` / `not used — ...` | The channel has no usable recording, with the reason. The break goes on as without the setting |
| `Live recording stopped — ...` | The recording ended or stopped growing during the break. vaft goes back to searching for a backup |
| `Leaving the live recording after Xs` | The ad is over, or the recording stopped. After an ad the player reloads and is live again |
| `Replay has ad-stitched playlists and no plain files were found` | Twitch put the ads into this replay's video and vaft found no clean copy, so they play |
| `Ads will leak due to missing resolution info` | Stream resolution not found. Rare edge case |
| `signifiers:` (empty after `signifiers:`) | Ad detection mismatch. Update to the latest version |

### Player issues

| Console message | Meaning |
|---|---|
| `Attempt to fix buffering position:X bufferedPosition:Y bufferDuration:Z` | Buffer monitor detected a stall and is attempting pause/play |
| `Video state: readyState=2 networkState=2 ... paused=true` | Player stalled with insufficient data. May self-recover |
| `Position jumped Xs — starting drift correction` | Player position moved X seconds further than the time since the last check. Drift correction speeds up to catch the live edge |
| `Twitch player error screen still up 6s after the error — hard reload` | Twitch's own error (such as #2000 or #4000) stopped the player and vaft restarted it |
| `Downgraded reload to pause/play to preserve PiP` | PiP mode active. Using lighter recovery to keep PiP open |

### Twitch API issues

| Console message | Meaning |
|---|---|
| `Access token HTTP 403 for embed (integrity: missing)` | Twitch may be enforcing Client-Integrity. Report this issue |
| `Access token HTTP 403 for embed (integrity: present)` | Twitch rejected the token despite having integrity. Report this |
| `No valid backup master playlist for embed (HTTP 403)` | Twitch rejected the stream URL request |
| `No valid backup media playlist for embed (...)` | The backup returned nothing playable. The part in brackets gives the reason |
| `GQL response missing streamPlaybackAccessToken for embed` | Twitch answered without a token. If every type logs this, Twitch may have changed its API |
| `FetchRequest timed out` | GQL request took >15s. Network issue or Twitch outage |

---

## Reporting a bug

Include:

| # | What | Details |
|---|---|---|
| 1 | **Script version** | The `vaft v<number>` from the first console line |
| 2 | **Browser and install method** | e.g. Chrome + Tampermonkey, Firefox + uBO |
| 3 | **Console log** | In vaft, **Generate bug report** in the settings panel already includes the last 50 `[AD DEBUG]` lines with channel names, URLs and tokens redacted. Otherwise copy the full `[AD DEBUG]` output. Use a paste service like [logpasta.com](https://logpasta.com) for long logs |
| 4 | **What happened** | What you saw (loading circle, video pause, ad shown, etc.) |
| 5 | **Channel** | Which Twitch channel you were watching |

---

## localStorage configuration

You can change settings from the browser console:

```js
// Disable reload after ads (use pause/play instead)
localStorage.setItem('twitchAdSolutions_reloadPlayerAfterAd', 'false');

// Change reload cooldown (seconds, default 30)
localStorage.setItem('twitchAdSolutions_reloadCooldownSeconds', '60');

// Disable drift correction
localStorage.setItem('twitchAdSolutions_driftCorrectionRate', '0');

// Disable reload cap (allow unlimited reloads)
localStorage.setItem('twitchAdSolutions_disableReloadCap', 'true');

// Hide the "Blocking ads" banner
localStorage.setItem('twitchAdSolutions_hideAdOverlay', 'true');
```

> [!IMPORTANT]
> Refresh the page after changing settings. Most of these are also in the settings panel, and the [README](README.md#settings) lists every key.
