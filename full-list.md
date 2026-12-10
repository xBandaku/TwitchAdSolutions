# 📋 Other Twitch ad-blocking options

> A list of alternatives to TwitchAdSolutions: official, extensions, userscripts, apps and proxies.

## Contents

1. [Twitch Turbo](#twitch-turbo)
2. [Web browser extensions](#web-browser-extensions)
3. [Web browser scripts (userscript)](#web-browser-scripts-userscript)
4. [Applications / third party websites](#applications--third-party-websites)
5. [Proxy issues](#proxy-issues)
6. [Unmaintained: extensions](#web-browser-extensions-unmaintained)
7. [Unmaintained: userscripts](#web-browser-scripts-userscript-unmaintained)

---

## Twitch Turbo

- **`Twitch Turbo`** · https://www.twitch.tv/turbo
  - For $11.99/Month you can go ad-free on every stream without having to use any third party extensions or scripts.
  - This is the only Twitch ad blocking solution which contributes to keeping the website alive.

---

## Web browser extensions

| Name | Links | How it works |
|---|---|---|
| **TTV LOL PRO** | [chrome](https://chrome.google.com/webstore/detail/ttv-lol-pro/bpaoeijjlplfjbagceilcgbkcdjbomjd) · [firefox](https://addons.mozilla.org/addon/ttv-lol-pro/) · [code](https://github.com/younesaassila/ttv-lol-pro) | A fork of the `TTV LOL` extension with sweeping improvements to its ad blocking abilities. Recommended to be used with uBlock Origin. **NOTE: Incompatible with proxies made for the original TTV LOL.** |
| **TTV LOL PRO (v1)** | [code](https://github.com/younesaassila/ttv-lol-pro/tree/v1) | The older, deprecated version of `TTV LOL PRO` that still uses TTV LOL-compatible proxies. Only use this if you're having issues with the current version and know what you're doing. |
| **Alternate Player for Twitch.tv** | [chrome](https://chrome.google.com/webstore/detail/alternate-player-for-twit/bhplkbgoehhhddaoolmakpocnenplmhf) · [firefox](https://addons.mozilla.org/en-US/firefox/addon/twitch_5/) | Removes ad segments (no playback until ad-free stream). Can use low resolution stream when available during midroll ads. |
| **Purple AdBlock** | [chrome](https://chrome.google.com/webstore/detail/purple-adblock/lkgcfobnmghhbhgekffaadadhmeoindg) · [firefox](https://addons.mozilla.org/en-US/firefox/addon/purpleadblock/) · [userscript](https://raw.githubusercontent.com/arthurbolsoni/Purple-adblock/refs/heads/main/platform/tampermonkey/dist/purpleadblocker.user.js) · [code](https://github.com/arthurbolsoni/Purple-adblock/) | Replaces ad segments with ad-free segments. Can use a proxy fallback. Removes ad segments if both methods fail (no playback until ad-free stream is found). |
| **AdGuard Extra** | [chrome](https://chrome.google.com/webstore/detail/adguard-extra-beta/mglpocjcjbekdckiahfhagndealpkpbj) · [firefox](https://github.com/AdguardTeam/AdGuardExtra/#firefox) · [userscript](https://userscripts.adtidy.org/release/adguard-extra/1.0/adguard-extra.user.js) | Forked from `vaft` (should behave similarly to `vaft`). Attempts to get a high resolution clean stream as fast as it can. |
| **TTV Ad Mute** | [firefox](https://addons.mozilla.org/en-US/firefox/addon/twitch-tv-ad-mute/) · [code](https://github.com/drj101687/ttv-ad-mute) | Automatically mutes/unmutes appropriate Twitch tabs when the tab starts playing ads, and covers the ad player with a black box. Muting the browser tab avoids negatively impacting metrics for the streamer and prevents twitch-drops from being disabled. |

**🔨 Compile from source**

| Name | Links | How it works |
|---|---|---|
| **luminous-ttv** | [server code](https://github.com/AlyoshaVasilieva/luminous-ttv) · [extension code](https://github.com/AlyoshaVasilieva/luminous-ttv-ext) | Uses a proxy on the main m3u8 file to get a stream without ads. |

---

## Web browser scripts (userscript)

| Name | Links | How it works |
|---|---|---|
| **Twitch mute ads and optionally hide them** | [greasyfork](https://greasyfork.org/en/scripts/371186-twitch-mute-ads-and-optionally-hide-them/code) | Mute ads and optionally hide them (tweak the settings at the top of the script). |
| ⭐ **`vaft`** | [userscript](https://github.com/xBandaku/TwitchAdSolutions/raw/master/vaft/vaft.user.js) | Attempts to get a clean stream as fast as it can. If it fails, it removes ad segments (no playback until ad-free stream is found). |
| **`video-swap-new`** | [userscript](https://github.com/xBandaku/TwitchAdSolutions/raw/master/video-swap-new/video-swap-new.user.js) | Attempts to get a clean stream (low resolution). If it fails, it removes ad segments (no playback until ad-free stream is found). Not recommended, `vaft` is a better script. |
| **`strip`** | [userscript](https://github.com/xBandaku/TwitchAdSolutions/raw/master/strip/strip.user.js) | Strips ad segments (no playback until ad-free stream is found). Not recommended, `vaft` is a better script. |

---

## Applications / third party websites

| Name | Links | How it works |
|---|---|---|
| **streamlink** | [code](https://github.com/streamlink/streamlink) · [website](https://streamlink.github.io/streamlink-twitch-gui/) | Removes ad segments (no playback until ad-free stream). Use [this](https://github.com/2bc4/streamlink-ttvlol) modified file for uninterrupted playback. |
| **Xtra for Twitch** (fork) | [apks](https://github.com/crackededed/Xtra/releases) · [code](https://github.com/crackededed/Xtra) | An alternate Twitch player for Android with extra features, including ad blocking. It currently only uses the TTV LOL API for proxying. TTV LOL itself no longer works, so entering a custom proxy URL in settings is required for ad-blocking capabilities, e.g. `https://eu.luminous.dev/live/$channel?allow_source=true&allow_audio_only=true&fast_bread=true` |
| **ReVanced** | [code](https://github.com/revanced) | A collection of tools that patch Twitch and other Android apps such as YouTube to remove ads. ReVanced's Twitch patches use the TTV LOL and PurpleAdBlocker proxies (toggle between them in settings). The setup is complicated, so anyone who doesn't want the hassle should just use Xtra instead. |
| **TwitchAdBlock** | [code](https://github.com/level3tjg/TwitchAdBlock) | Blocks Twitch ads on iOS. |
| **Region proxy** | [reddit thread](https://reddit.com/r/Twitch/comments/kisdsy/i_did_a_little_test_regarding_ads_on_twitch_and/) | Some countries don't get ads. A simple VPN/VPS could be used to block ads by proxying the m3u8 without having to proxy all your traffic (just the initial m3u8). |

---

## Proxy issues

> [!NOTE]
> Proxy solutions can have downtime, and you'll either see ads or **error 2000**. This isn't Twitch retaliating.

**Buffering at higher resolutions** happens because traffic comes from a Twitch server closest to the initial m3u8 proxy request. The only solution is asking the proxy maintainer to add a proxy in a country closer to you. If they won't, you'll need to use a lower resolution or a different ad blocking solution. A VPN might also be a better solution for you.

---

## Web browser extensions (unmaintained)

| Name | Links | How it works |
|---|---|---|
| **TTV LOL** | [chrome](https://chrome.google.com/webstore/detail/ttv-lol/ofbbahodfeppoklmgjiokgfdgcndngjm) · [code](https://github.com/TTV-LOL/extensions) | Uses a proxy on the main m3u8 file to get a stream without ads. |
| **Video Ad-Block, for Twitch** (fork) | [code](https://github.com/cleanlock/VideoAdBlockForTwitch) | Replaces ad segments with ad-free segments. Opt-in proxy fallback during ad segments when the ad-free stream fails locally. Adblocker warning when all methods fail. |
| **ttv_adEraser** | [chrome](https://chrome.google.com/webstore/detail/ttv-aderaser/pjnopimdnmhiaanhjfficogijajbhjnc) · [firefox (manual install)](https://github.com/LeonHeidelbach/ttv_adEraser#mozilla-firefox) · [code](https://github.com/LeonHeidelbach/ttv_adEraser) | Switches to the `embed` player when there's ads. May display a purple screen if both ads and purple screen show at the same time. |
| **ttv-tools** | [firefox (manual install)](https://github.com/Nerixyz/ttv-tools/releases) · [code](https://github.com/Nerixyz/ttv-tools) | Removes ad segments (no playback until ad-free stream). |

---

## Web browser scripts (userscript) (unmaintained)

| Name | Links | How it works |
|---|---|---|
| **Twitch refresh on advert** | [greasyfork](https://greasyfork.org/en/scripts/415412-twitch-refresh-on-advert/code) | Reloads the player (or page) when it detects the ad banner in DOM. |
