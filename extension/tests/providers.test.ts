import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ByoRelayProvider } from '../src/core/providers/byo-relay.ts';
import { LiveArchiveProvider } from '../src/core/providers/live-archive.ts';
import { LocalBackupProvider } from '../src/core/providers/local-backup.ts';
import { cleanMedia, jsonResponse, master, textResponse } from './helpers.ts';

function requestUrl(input: RequestInfo | URL): URL {
    return new URL(String(input));
}

function backupFetch(options: { ads?: boolean } = {}): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
        const parsed = requestUrl(input);
        const url = parsed.href;
        if (parsed.hostname === 'gql.twitch.tv' && parsed.pathname === '/gql') {
            const body = JSON.parse(String(init?.body || '{}'));
            assert.equal(init?.credentials, 'omit');
            assert.equal((init?.headers as Record<string, string>).Authorization, undefined);
            if (body.operationName === 'PlaybackAccessToken') {
                return jsonResponse({ data: { streamPlaybackAccessToken: { signature: 'sig', value: 'tok' } } });
            }
        }
        if (parsed.hostname === 'usher.ttvnw.net' && parsed.pathname.startsWith('/api/channel/hls/')) {
            return textResponse(master, 200, url);
        }
        if (parsed.hostname === 'video.ttvnw.net') {
            const playlist = options.ads
                ? cleanMedia.replace('#EXTINF:2.000,live', '#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n#EXTINF:2.000,')
                : cleanMedia;
            return textResponse(playlist, 200, url);
        }
        throw new Error('unexpected ' + url);
    }) as typeof fetch;
}

test('LocalBackupProvider returns a clean signed-out media playlist', async () => {
    const provider = new LocalBackupProvider();
    const result = await provider.getManifest('streamerhouse', { fetchImpl: backupFetch(), now: () => 0 });
    assert.ok(result);
    assert.match(result.playlist, /video\.ttvnw\.net/);
    assert.equal(result.playerType, 'site-IOS');
});

test('LocalBackupProvider skips ad-laden backups', async () => {
    const provider = new LocalBackupProvider();
    const result = await provider.getManifest('streamerhouse', { fetchImpl: backupFetch({ ads: true }), now: () => 0 });
    assert.equal(result, null);
});

test('LiveArchiveProvider resolves a recording archive and fails cleanly on null or 403', async () => {
    const provider = new LiveArchiveProvider();
    const okFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const parsed = requestUrl(input);
        const url = parsed.href;
        if (parsed.hostname === 'gql.twitch.tv' && parsed.pathname === '/gql') {
            const body = JSON.parse(String(init?.body || '{}'));
            if (body.query) return jsonResponse({ data: { user: { stream: { archiveVideo: { id: '123', status: 'RECORDING' } } } } });
            return jsonResponse({ data: { videoPlaybackAccessToken: { signature: 'sig', value: 'vod' } } });
        }
        if (parsed.hostname === 'usher.ttvnw.net' && parsed.pathname === '/vod/123.m3u8') return textResponse(master, 200, url);
        return textResponse(cleanMedia, 200, url);
    }) as typeof fetch;
    const found = await provider.getManifest('streamerhouse', { fetchImpl: okFetch, now: () => 0 });
    assert.ok(found);
    assert.equal(found.playerType, 'live-archive');

    const missing = (async (input: RequestInfo | URL) => {
        const parsed = requestUrl(input);
        if (parsed.hostname === 'gql.twitch.tv' && parsed.pathname === '/gql') {
            return jsonResponse({ data: { user: { stream: { archiveVideo: null } } } });
        }
        throw new Error('no further requests');
    }) as typeof fetch;
    assert.equal(await provider.getManifest('streamerhouse', { fetchImpl: missing, now: () => 0 }), null);

    const forbidden = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const parsed = requestUrl(input);
        const url = parsed.href;
        if (parsed.hostname === 'gql.twitch.tv' && parsed.pathname === '/gql') {
            const body = JSON.parse(String(init?.body || '{}'));
            if (body.query) return jsonResponse({ data: { user: { stream: { archiveVideo: { id: '123', status: 'RECORDING' } } } } });
            return jsonResponse({ data: { videoPlaybackAccessToken: { signature: 'sig', value: 'vod' } } });
        }
        return textResponse('denied', 403, url);
    }) as typeof fetch;
    assert.equal(await provider.getManifest('streamerhouse', { fetchImpl: forbidden, now: () => 0 }), null);
});

test('ByoRelayProvider stays off by default, times out, and opens the circuit breaker', async () => {
    const off = new ByoRelayProvider('');
    assert.equal(off.enabled, false);
    assert.equal(await off.getManifest('streamerhouse', { fetchImpl: fetch, now: () => 0 }), null);

    const relay = new ByoRelayProvider('https://relay.example/hls?token=abc');
    assert.equal(relay.enabled, true);
    let calls = 0;
    const slow = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        calls += 1;
        assert.equal((init?.headers as Record<string, string>).Authorization, undefined);
        assert.equal(init?.credentials, 'omit');
        await new Promise((_, reject) => {
            init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        });
        return textResponse(cleanMedia);
    }) as typeof fetch;
    const started = Date.now();
    assert.equal(await relay.getManifest('streamerhouse', { fetchImpl: slow, now: () => Date.now() }), null);
    assert.equal(Date.now() - started < 2500, true);

    const failing = (async () => {
        calls += 1;
        return textResponse('nope', 500);
    }) as typeof fetch;
    const breaker = new ByoRelayProvider('https://relay.example/hls');
    await breaker.getManifest('streamerhouse', { fetchImpl: failing, now: () => 1000 });
    await breaker.getManifest('streamerhouse', { fetchImpl: failing, now: () => 1000 });
    await breaker.getManifest('streamerhouse', { fetchImpl: failing, now: () => 1000 });
    assert.equal(breaker.circuitOpen(1000), true);
    const before = calls;
    assert.equal(await breaker.getManifest('streamerhouse', { fetchImpl: failing, now: () => 1000 }), null);
    assert.equal(calls, before);
});

test('ByoRelayProvider accepts a clean allowlisted playlist and sends only the channel slug', async () => {
    const relay = new ByoRelayProvider('relay://relay.example/hls?token=abc');
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        assert.equal(url.searchParams.get('channel'), 'streamerhouse');
        assert.equal(url.searchParams.get('token'), 'abc');
        assert.equal([...(new Headers(init?.headers).keys())].some(key => /auth|cookie|integrity|device/i.test(key)), false);
        return textResponse(cleanMedia, 200, 'https://video.ttvnw.net/relay/index.m3u8');
    }) as typeof fetch;
    const result = await relay.getManifest('streamerhouse', { fetchImpl, now: () => 0 });
    assert.ok(result);
});
