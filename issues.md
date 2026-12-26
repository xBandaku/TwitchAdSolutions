# 🛠️ Issues with `vaft` / `video-swap-new`

> Known problems and what to try. Still stuck? [Open a bug report in this fork](https://github.com/xBandaku/TwitchAdSolutions/issues/new?template=bug_report.yml) and see [DEBUG.md](DEBUG.md) for which console lines to include.

## Contents

**Both scripts**
- [Neither script works](#neither-script-works)
- [Streams sometimes appear offline when ads occur](#streams-sometimes-appear-offline-when-ads-occur)
- [The player shows a loading wheel for a long time](#the-player-shows-a-loading-wheel-for-a-long-time)
- [The scripts don't work on mobile (m.twitch.tv)](#the-scripts-dont-work-on-mobile-mtwitchtv)
- [Long black screen during ads](#long-black-screen-during-ads)

**Per script**
- [`vaft`: freezing / buffering / repeating segments / audio desyncs](#freezing--buffering--repeating-segments--audio-desyncs)
- [`video-swap-new`: freezing / buffering during ads](#freezing--buffering-during-ads)

| Problem | Status |
|---|---|
| Neither script works | 🔧 Usually setup or permissions, fixable |
| Streams appear offline during ads | ❓ Cause unknown |
| Long loading wheel | ℹ️ Expected while stripping; otherwise report it |
| Mobile (m.twitch.tv) | 🚫 Not planned |
| Long black screen during ads | ⚠️ No fix yet |
| `vaft` freezing / desync | 🔧 Mitigated automatically, tunable |
| `video-swap-new` freezing | ⚠️ No fix yet |

---

## Neither script works

**uBlock Origin users:** make sure the script is set up exactly as described in the [README](README.md#install).

**Check the script is active:**
1. Open your browser's developer console.
2. Refresh a stream.
3. Search for `hookWorkerFetch (vaft)` / `hookWorkerFetch (video-swap-new)`.

If you don't see this, the script isn't being injected and you need to find the reason why.

> [!IMPORTANT]
> **Chrome with a Manifest V3 userscript manager (e.g. Tampermonkey):** you need to manually enable user script permissions in the extension settings:
> 1. Go to `chrome://extensions`
> 2. Click the `Details` button on the extension
> 3. Where it says `Allow user scripts`, make sure it's enabled

---

## Streams sometimes appear offline when ads occur

This needs to be fixed, but the exact cause is currently unknown. [Open a bug report in this fork](https://github.com/xBandaku/TwitchAdSolutions/issues/new?template=bug_report.yml).

---

## The player shows a loading wheel for a long time

- **It says `Blocking ads (stripping)` in the top left of the stream:** the script is actively removing the ad segments but doesn't have a backup stream to show you.
- **It doesn't say `Blocking ads (stripping)`:** provide additional information in [a bug report in this fork](https://github.com/xBandaku/TwitchAdSolutions/issues/new?template=bug_report.yml).

---

## The scripts don't work on mobile (m.twitch.tv)

There are no plans to implement the scripts on m.twitch.tv, but there are other solutions that block ads on Twitch for mobile. See [the solution list](full-list.md).

---

## Long black screen during ads

The scripts can reload the player when entering or leaving ads. On some systems this may cause a long period where the player is black while it loads back in.

> [!WARNING]
> There currently isn't any fix for this. Try a different script / solution.

If you open a stream while a preroll is playing and every backup player type also carries ads, `vaft` has nothing ad-free to show, so the player stays black until the break ends. In December 2026 tests on a busy channel this lasted about 45 seconds for a 3-ad preroll. A break that starts while you are already watching freezes on the last frame instead. If the channel saves its broadcasts, `vaft` can play that recording in both cases: turn on **Play the live recording when every backup has ads** in the settings panel (experimental, about 25 seconds behind live until the ad is over). `video-swap-new` has the same limit: on 25 December 2026 it froze for 31 to 81 seconds in 4 of 7 mid-stream breaks on one channel. `vaft` was running in one of those 4 and played on.

---

## `vaft`

### Freezing / buffering / repeating segments / audio desyncs

`vaft` has a long-standing problem with playback (freezing / buffering / repeating segments / audio desyncs).

**Why:** the script forces the player to consume multiple different m3u8 files during ads, and that confuses the player. Simply pressing pause/play often fixes it.

`vaft` does this for you, and reloads the player when pause/play is not enough.

**Settings to try** (in **Ad blocker settings** or as [`localStorage` keys](README.md#settings))

| Symptom | What to change |
|---|---|
| Playback stays broken after `vaft` has already reloaded once | Set `pageRefreshFallback` to `true` to refresh the page after two failed resets. |
| The player reloads too often | Raise `reloadCooldownSeconds` (default `30`). |

The buffer monitor's own timing is set by the `PlayerBuffering...` constants near the top of the script. Edits there are lost when the script updates.

---

## `video-swap-new`

### Freezing / buffering during ads

> [!WARNING]
> There currently isn't a fix for freezing / buffering issues in `video-swap-new`. Try a different script / solution.

In some mid-stream breaks Twitch puts the ad into every stream your browser opens, whichever backup type the script asks for. The script then has no ad-free video to show and stops on the last frame until one of the streams is through its ads. In live tests on 25 and 26 December 2026 this froze `video-swap-new` for 10 seconds or more in 13 of 66 mid-stream breaks, usually for 1 to 2 minutes. It played the other 53. `vaft` can hit the same limit: it froze in 1 of 15, for about 96 seconds. Those tests were logged out, with `playerType` set to `embed`.
