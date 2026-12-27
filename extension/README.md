# TwitchAdSolutions browser extension

> [!WARNING]
> This browser extension is **experimental**. Use it at your own risk.

This is a **standalone Chrome and Firefox browser extension**. It is not a userscript. Do not install it in Violentmonkey, Tampermonkey, Userscripts, or any other userscript manager. Run only one Twitch ad blocker at a time.

The userscripts in `vaft/`, `video-swap-new/` and `strip/` are unchanged. This extension is a separate install path for Chrome, Brave, Edge, and Firefox.

## What it does

| Tier | What it does | Default |
| --- | --- | --- |
| **0** | Neutralizes `FetchAdsService_FetchAds` GraphQL responses (`data.fetchAds.ads = null`) and hides stitched-ad labels. Chrome also blocks `edge.ads.twitch.tv`. | On |
| **1A** | Signed-out local backup `playerType` probe (`site-IOS`, `embed`, `popout`, `autoplay`, `channel_home_live`, `site-android`). | On |
| **1B** | Live-archive / in-progress VOD fallback when the channel is recording. Fails cleanly if there is no public archive. | On |
| **2** | Optional bring-your-own relay. Disabled until you enter a URL. No third-party relay is built in. | Off |

Per tab the controller walks `LOCAL` → `LOCAL_BACKUP` → `LIVE_ARCHIVE` → `BYO_RELAY` → `FALLBACK`. Allowlisted channels use `ALLOWED`. Pause uses `PAUSED`.

Firefox rewrites `.m3u8` and FetchAds responses with `webRequest.filterResponseData`. Chrome MV3 uses a thin MAIN-world `fetch` / `Worker` bridge and a service worker.

## Install from Releases

Prebuilt zips need no Node.js and no build step. This is the install path for normal browser use.

1. Open the [GitHub Releases](https://github.com/xBandaku/TwitchAdSolutions/releases) page.
2. Download `TwitchAdSolutions-extension-chrome-v….zip` for Chrome, Brave, or Edge, or `TwitchAdSolutions-extension-firefox-v….zip` for Firefox.
3. Unzip it into an empty folder. `manifest.json` sits at the root of that folder.

If a release does not list those zip files yet, build from source below.

**Chrome, Brave, or Edge**

1. Open `chrome://extensions`. In Edge, open `edge://extensions`. In Brave, open `brave://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose the unzipped folder.

**Firefox**

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on**.
3. Choose `manifest.json` in the unzipped folder.

Firefox removes a temporary add-on when the browser restarts.

## Build from source

Use this path when you are changing the extension, or when a release does not yet include the prebuilt zips.

```bash
cd extension
npm ci
npm run typecheck
npm run build
npm test
npm run lint
```

`npm run build` writes unpacked extensions to `extension/dist/chrome/` and `extension/dist/firefox/`. From the repository root, `npm run test:package` builds those folders and writes the Chrome and Firefox zip files into `release-artifact/`.

**Chrome, Brave, or Edge:** load unpacked `extension/dist/chrome`.

**Firefox:** load temporary add-on `extension/dist/firefox/manifest.json`.

## Optional BYO relay

Leave the relay field empty unless you run your own. Accepted forms:

- `https://relay.example/path?token=...`
- `relay://host[:port][/path]?token=...` (treated as HTTPS)
- `http://localhost[:port]/...` for local testing only

The extension sends only the validated channel slug. It never forwards `Authorization`, cookies, `Client-Integrity`, `X-Device-Id` or user IDs. Returned playlists must be HTTPS `*.ttvnw.net` URLs. A relay call times out after 1500 ms and a circuit breaker falls back to local playback.

## Security and privacy

- Channel names must match `/^[a-z0-9_]{1,25}$/`.
- External playlists may only use `https:` URLs on `ttvnw.net` / `*.ttvnw.net`, with no userinfo and port 443 or default.
- Every HLS tag `URI` is checked, including protocol-relative values such as `URI="//evil.example/a.m3u8"`. Off-origin `#EXT-X-KEY` and `#EXT-X-MAP` tags are rejected.
- Playlist fetches use `credentials: 'omit'` and `redirect: 'error'`.
- `USER-IP`, `SESSION-DATA` and `X-TV-TWITCH-AD-RADS-TOKEN` are stripped before a playlist is cached or relayed.
- Private and SSRF relay targets are rejected, except localhost. Hostnames are normalized for trailing dots, and IPv4-mapped IPv6 plus NAT64 addresses are decoded before the private-range check.
- Chrome host permissions are limited to Twitch and `ttvnw.net`. A user-configured HTTPS relay asks for optional host access.
