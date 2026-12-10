# 🛠️ Issues with `vaft` / `video-swap-new`

> Known problems and what to try. Still stuck? [Open a bug report in this fork](https://github.com/xBandaku/TwitchAdSolutions/issues/new?template=bug_report.yml) and see [DEBUG.md](DEBUG.md) for which console lines to include.

## Contents

**Both scripts**
- [Neither script works](#neither-script-works)
- [Streams sometimes appear offline when ads occur](#streams-sometimes-appear-offline-when-ads-occur)
- [The player shows a loading wheel for a long time](#the-player-shows-a-loading-wheel-for-a-long-time)
- [The script don't work on mobile (m.twitch.tv)](#the-script-dont-work-on-mobile-mtwitchtv)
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

## The script don't work on mobile (m.twitch.tv)

There are no plans to implement the scripts on m.twitch.tv, but there are other solutions that block ads on Twitch for mobile. See [the solution list](full-list.md).

---

## Long black screen during ads

The scripts can reload the player when entering or leaving ads. On some systems this may cause a long period where the player is black while it loads back in.

> [!WARNING]
> There currently isn't any fix for this. Try a different script / solution.

If you open a stream while a preroll is playing and every backup player type also carries ads, `vaft` has nothing ad-free to show, so the player stays black until the break ends. In December 2026 tests on a busy channel this lasted about 45 seconds for a 3-ad preroll. A break that starts while you are already watching freezes on the last frame instead.

---

## `vaft`

### Freezing / buffering / repeating segments / audio desyncs

`vaft` has a long-standing problem with playback (freezing / buffering / repeating segments / audio desyncs).

**Why:** the script forces the player to consume multiple different m3u8 files during ads, and that confuses the player. Simply pressing pause/play often fixes it.

The script is configured to do this automatically for you:

https://github.com/pixeltris/TwitchAdSolutions/blob/9cae451c04a9a94859da7de19c367b58afdd95bc/vaft/vaft.user.js#L49-L54

**Tuning**

| Symptom | What to change |
|---|---|
| It triggers but still freezes | Set `PlayerBufferingDoPlayerReload` to `true`. Player reloads generally have fewer problems. |
| It triggers when the player is genuinely buffering | Adjust `PlayerBufferingDelay` / `PlayerBufferingSameStateCount`. |
| It triggers too frequently | Increase `PlayerBufferingMinRepeatDelay`. Decrease it if it triggers, freezes, then waits a long time to re-trigger. |
| You want to fix buffering manually yourself | Set `PlayerBufferingFix` to `false`. |
| Freezing when entering ads | Setting `AlwaysReloadPlayerOnAd` to `true` may help. |

---

## `video-swap-new`

### Freezing / buffering during ads

> [!WARNING]
> There currently isn't a fix for freezing / buffering issues in `video-swap-new`. Try a different script / solution.
