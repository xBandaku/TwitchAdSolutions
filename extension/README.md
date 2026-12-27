# TwitchAdSolutions browser extension

> [!WARNING]
> This browser extension is **experimental**. Use it at your own risk.

Firefox and Chrome MV3 build of the Twitch ad-blocking approach used by this repository. The userscripts in `vaft/`, `video-swap-new/` and `strip/` are unchanged.

## Architecture

| Tier | What it does | Default |
| --- | --- | --- |
| **0** | Neutralizes `FetchAdsService_FetchAds` GraphQL responses (`data.fetchAds.ads = null`) and hides stitched-ad labels. Chrome also blocks `edge.ads.twitch.tv`. | On |
| **1A** | Signed-out local backup `playerType` probe (`site-IOS`, `embed`, `popout`, `autoplay`, `channel_home_live`, `site-android`). | On |
| **1B** | Live-archive / in-progress VOD fallback when the channel is recording. Fails cleanly if there is no public archive. | On |
| **2** | Optional bring-your-own relay. Disabled until you enter a URL. No third-party relay is built in. | Off |

Per tab the controller walks `LOCAL` → `LOCAL_BACKUP` → `LIVE_ARCHIVE` → `BYO_RELAY` → `FALLBACK`. Allowlisted channels use `ALLOWED`. Pause uses `PAUSED`.

Firefox rewrites `.m3u8` and FetchAds responses with `webRequest.filterResponseData`. Chrome MV3 uses a thin MAIN-world `fetch` / `Worker` bridge and a service worker.

## Build from source

```bash
cd extension
npm ci
npm run typecheck
npm run build
npm test
npm run lint
```

`npm run build` writes unpacked extensions to `extension/dist/chrome/` and `extension/dist/firefox/`.

## Load unpacked

**Chrome**

1. Open `chrome://extensions`.
2. Turn on Developer mode.
3. Load unpacked and choose `extension/dist/chrome`.

**Firefox**

1. Open `about:debugging#/runtime/this-firefox`.
2. Load Temporary Add-on and choose `extension/dist/firefox/manifest.json`.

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
