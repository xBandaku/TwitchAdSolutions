import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    buildRelayHeaders,
    isValidChannel,
    parseRelayUri,
    SAFE_FETCH,
    scrubPlaylist,
    stripAuthHeaders,
    validateExternalM3u8
} from '../src/core/security.ts';
import { adMedia, cleanMedia } from './helpers.ts';

test('channel slug validator accepts only twitch logins', () => {
    assert.equal(isValidChannel('streamerhouse'), true);
    assert.equal(isValidChannel('a_1'), true);
    assert.equal(isValidChannel('Bad'), false);
    assert.equal(isValidChannel('has-dash'), false);
    assert.equal(isValidChannel('x'.repeat(26)), false);
    assert.equal(isValidChannel('../etc'), false);
});

test('external m3u8 validator allows only https ttvnw.net URLs', () => {
    assert.equal(validateExternalM3u8(cleanMedia, 'https://video.ttvnw.net/live/index.m3u8').ok, true);
    assert.equal(validateExternalM3u8(cleanMedia.replace('https://video.ttvnw.net', 'http://video.ttvnw.net')).ok, false);
    assert.equal(validateExternalM3u8(cleanMedia.replace('https://video.ttvnw.net', 'https://evil.example')).ok, false);
    assert.equal(validateExternalM3u8(cleanMedia.replace('https://video.ttvnw.net', 'https://user:pass@video.ttvnw.net')).ok, false);
    assert.equal(validateExternalM3u8(cleanMedia.replace('https://video.ttvnw.net', 'https://video.ttvnw.net:8443')).ok, false);
    assert.equal(validateExternalM3u8('#EXTM3U\n#EXTINF:2,\nhttps://ttvnw.net/seg.ts\n').ok, true);
});

test('rejects off-origin EXT-X-KEY and EXT-X-MAP tags', () => {
    const keyed = cleanMedia.replace('#EXT-X-VERSION:3', '#EXT-X-KEY:METHOD=AES-128,URI="https://evil.example/key"');
    const mapped = cleanMedia.replace('#EXT-X-VERSION:3', '#EXT-X-MAP:URI="https://cdn.example/init.mp4"');
    assert.equal(validateExternalM3u8(keyed, 'https://video.ttvnw.net/live/index.m3u8').ok, false);
    assert.equal(validateExternalM3u8(mapped, 'https://video.ttvnw.net/live/index.m3u8').ok, false);
    const ok = cleanMedia.replace('#EXT-X-VERSION:3', '#EXT-X-MAP:URI="https://video.ttvnw.net/live/init.mp4"');
    assert.equal(validateExternalM3u8(ok, 'https://video.ttvnw.net/live/index.m3u8').ok, true);
});

test('rejects protocol-relative URI values on MEDIA and PRELOAD-HINT tags', () => {
    const media = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",URI="//evil.com/a.m3u8"\n#EXTINF:2,\nhttps://video.ttvnw.net/live/seg.ts\n';
    const hint = '#EXTM3U\n#EXT-X-PRELOAD-HINT:TYPE=PART,URI="//evil.com/a.m3u8"\n#EXTINF:2,\nhttps://video.ttvnw.net/live/seg.ts\n';
    assert.equal(validateExternalM3u8(media, 'https://video.ttvnw.net/live/index.m3u8').ok, false);
    assert.equal(validateExternalM3u8(hint, 'https://video.ttvnw.net/live/index.m3u8').ok, false);
});

test('safe fetch defaults omit credentials and reject redirects', () => {
    assert.equal(SAFE_FETCH.credentials, 'omit');
    assert.equal(SAFE_FETCH.redirect, 'error');
});

test('metadata scrubber strips USER-IP, SESSION-DATA and RADS tokens', () => {
    const scrubbed = scrubPlaylist(adMedia);
    assert.doesNotMatch(scrubbed, /USER-IP/);
    assert.doesNotMatch(scrubbed, /SESSION-DATA/);
    assert.doesNotMatch(scrubbed, /RADS-TOKEN/);
    assert.match(scrubbed, /twitch-stitched-ad/);
    const dangling = scrubPlaylist('#EXTM3U\n#EXT-X-DATERANGE:X-TV-TWITCH-AD-RADS-TOKEN="secret"\n#EXTINF:2,live\n');
    assert.doesNotMatch(dangling, /#EXT-X-DATERANGE:\s*$/m);
    const leading = scrubPlaylist('#EXT-X-DATERANGE:X-TV-TWITCH-AD-RADS-TOKEN="secret",CLASS="twitch-stitched-ad"\n');
    assert.equal(leading.trim(), '#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"');
});

test('zero-auth header builder never forwards identity headers', () => {
    const stripped = stripAuthHeaders({
        Authorization: 'OAuth secret',
        Cookie: 'auth=1',
        'Client-Integrity': 'token',
        'X-Device-Id': 'device',
        'User-Id': '123',
        Accept: 'text/plain'
    });
    assert.deepEqual(stripped, { Accept: 'text/plain' });
    assert.equal('Authorization' in buildRelayHeaders(), false);
    assert.equal('Cookie' in buildRelayHeaders(), false);
});

test('BYO relay URI parser accepts https and relay schemes and rejects SSRF targets', () => {
    assert.equal(parseRelayUri('https://relay.example/hls')?.hostname, 'relay.example');
    assert.equal(parseRelayUri('relay://relay.example:8443/path?token=abc')?.protocol, 'https:');
    assert.equal(parseRelayUri('http://localhost:8787/relay')?.hostname, 'localhost');
    assert.equal(parseRelayUri('http://relay.example/hls'), null);
    assert.equal(parseRelayUri('https://127.0.0.1/relay')?.hostname, '127.0.0.1');
    assert.equal(parseRelayUri('https://192.168.1.9/relay'), null);
    assert.equal(parseRelayUri('https://10.0.0.4/relay'), null);
    assert.equal(parseRelayUri('https://169.254.169.254/latest'), null);
    assert.equal(parseRelayUri('ftp://relay.example/hls'), null);
});

test('rejects IPv4-mapped IPv6, NAT64, and trailing-dot SSRF targets', () => {
    assert.equal(parseRelayUri('https://[::ffff:169.254.169.254]/'), null);
    assert.equal(parseRelayUri('https://[::ffff:10.0.0.1]/'), null);
    assert.equal(parseRelayUri('https://[::ffff:127.0.0.2]/'), null);
    assert.equal(parseRelayUri('https://[::ffff:192.168.0.1]/'), null);
    assert.equal(parseRelayUri('https://[64:ff9b::a9fe:a9fe]/'), null);
    assert.equal(parseRelayUri('https://localhost./')?.hostname.replace(/\.$/, ''), 'localhost');
    assert.equal(parseRelayUri('https://192.168.1.9./relay'), null);
});
