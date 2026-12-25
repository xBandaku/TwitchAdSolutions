const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { readScript, createScriptContext } = require('./scripts');
const { playlistCoverage } = require('./capture');

const directory = path.join(__dirname, 'fixtures/captured');
const fixtures = fs.readdirSync(directory).filter(file => file.endsWith('.json'));
assert.ok(fixtures.length > 0, 'At least one captured Twitch response is required');

const midrollDirectory = path.join(__dirname, 'fixtures/midroll');
const midrolls = [
    ['midroll-2adpod-2026-12-03.json', 42, 35],
    ['midroll-rotation-2026-12-03.json', 47, 39],
    ['midroll-pageopen2-2026-12-03.json', 59, 54]
];
for (const [name, polls, adPolls] of midrolls) {
    const capture = JSON.parse(fs.readFileSync(path.join(midrollDirectory, name), 'utf8'));
    for (const file of ['vaft/vaft.user.js', 'vaft/vaft-ublock-origin.js']) {
        test('captured response: ' + name + ' replays consecutive media polls through ' + file, () => {
            assert.ok(Number.isFinite(Date.parse(capture.capturedAt)));
            assert.match(capture.source, /^https:\/\/github\.com\/ryanbr\/TwitchAdSolutions\/blob\/[a-f0-9]{40}\/tests\/fixtures\//);
            assert.equal(capture.mediaPolls.length, polls);
            assert.equal(capture.adPolls, adPolls);
            const context = createScriptContext(readScript(file), { console: { log() {} }, URL });
            const stream = context.createStreamInfo('fixture-channel', null, null);
            let detected = 0;
            for (const [index, poll] of capture.mediaPolls.entries()) {
                const body = context.resolvePlaylistUrls(poll, 'https://fixture.invalid/live.m3u8');
                assert.match(body, /^#EXTM3U/);
                if (!context.hasAdTags(body)) continue;
                detected++;
                const stripped = context.stripAdSegments(body, false, stream);
                assert.match(stripped, /^#EXTM3U/);
                const outputLines = new Set(stripped.split(/\r?\n/));
                const lines = body.split(/\r?\n/);
                for (let i = 0; i < lines.length - 1; i++) {
                    // In these captures, Twitch gives ad segments an empty EXTINF title.
                    if (/^#EXTINF:[\d.]+,$/.test(lines[i])) {
                        assert.ok(!outputLines.has(lines[i + 1]), 'Ad segment retained in poll ' + (index + 1));
                    }
                }
            }
            assert.equal(detected, adPolls);
        });
    }
}

for (const name of fixtures) {
    const capture = JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8'));
    test('captured response: ' + name + ' has provenance and unchanged sanitized bodies', () => {
        assert.equal(capture.schemaVersion, 1);
        assert.equal(capture.evidence, 'captured response');
        assert.ok(Number.isFinite(Date.parse(capture.capturedAt)));
        assert.equal(capture.access, 'anonymous');
        assert.ok(['v1', 'v2'].includes(capture.api));
        assert.ok(capture.playerType);
        assert.ok(capture.sanitization.length > 0);
        for (const exchange of [capture.master, capture.media]) {
            assert.equal(exchange.request.method, 'GET');
            assert.equal(exchange.response.status, 200);
            assert.equal(new URL(exchange.request.url).protocol, 'https:');
            assert.equal(new URL(exchange.response.finalUrl).protocol, 'https:');
            assert.ok(Array.isArray(exchange.response.redirectHistory));
            for (const hop of exchange.response.redirectHistory) {
                assert.ok([301, 302, 303, 307, 308].includes(hop.status));
                assert.ok(hop.url && hop.location);
            }
            assert.deepEqual(Object.keys(exchange.response.headers), ['content-type']);
            assert.match(exchange.response.sourceSha256, /^[a-f\d]{64}$/);
            assert.equal(createHash('sha256').update(exchange.response.body).digest('hex'), exchange.response.sanitizedSha256);
            assert.deepEqual(playlistCoverage(exchange.response.body), exchange.coverage);
        }
    });

    for (const file of ['video-swap-new/video-swap-new.user.js', 'video-swap-new/video-swap-new-ublock-origin.js', 'strip/strip.user.js']) {
        test('captured response: ' + name + ' replays master and media hooks through ' + file, async t => {
            const requested = [];
            const context = createScriptContext(readScript(file), {
                console: { log() {}, error() {} }, URL, Request, Response, Headers, Blob, AbortController, Uint8Array, atob,
                setTimeout, clearTimeout, postMessage() {}, fetch: async input => {
                    const url = typeof input === 'string' ? input : input.url;
                    requested.push(url);
                    const exchange = [capture.master, capture.media].find(item => item.request.url === url);
                    assert.ok(exchange, 'Unrecorded network request: ' + url);
                    const response = new Response(exchange.response.body, {
                        status: exchange.response.status, headers: exchange.response.headers
                    });
                    Object.defineProperty(response, 'url', { value: exchange.response.finalUrl });
                    return response;
                }
            });
            let processed = 0;
            const method = file.startsWith('strip/') ? 'stripAdSegments' : 'processM3U8';
            const original = context[method];
            context[method] = (...args) => { processed++; return original(...args); };
            context.hookWorkerFetch();
            assert.match(await (await context.fetch(capture.master.request.url)).text(), /^#EXTM3U/);
            const media = await (await context.fetch(capture.media.request.url)).text();
            assert.match(media, /^#EXTM3U/);
            const resolved = context.resolvePlaylistUrls(capture.media.response.body, capture.media.response.finalUrl);
            for (const url of resolved.split(/\r?\n/).filter(line => line && !line.startsWith('#'))) {
                assert.ok(media.includes(url), 'Captured clean media URI was lost');
            }
            assert.ok(requested.includes(capture.master.request.url));
            assert.ok(requested.includes(capture.media.request.url));
            assert.ok(processed > 0, 'Captured media bypassed the processing hook');
            t.diagnostic('Unmodified sanitized capture replay; no live ad-break reproduction. Enhanced-codec and redirected relative-master triggers: NOT EXERCISED.');
        });
    }

    for (const file of ['video-swap-new/video-swap-new.user.js', 'video-swap-new/video-swap-new-ublock-origin.js']) {
        test('captured response: ' + name + ' commits a merged backup master through ' + file, async t => {
            const errors = [];
            const serve = (body, url) => {
                const response = new Response(body, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
                Object.defineProperty(response, 'url', { value: url });
                return response;
            };
            const realFetch = async input => {
                const url = typeof input === 'string' ? input : input.url;
                // The backup master is the captured master; every variant serves the clean captured media.
                return url.startsWith('https://usher.ttvnw.net/')
                    ? serve(capture.master.response.body, capture.master.response.finalUrl)
                    : serve(capture.media.response.body, capture.media.response.finalUrl);
            };
            const context = createScriptContext(readScript(file), {
                console: { log() {}, error: error => errors.push(error) }, URL, Request, Response, Headers, Blob,
                AbortController, Uint8Array, atob, setTimeout, clearTimeout, postMessage() {}
            });
            context.getAccessToken = async () => new Response(JSON.stringify({
                data: { streamPlaybackAccessToken: { signature: 'fixture-sig', value: 'fixture-token' } }
            }), { status: 200 });
            const master = context.resolvePlaylistUrls(capture.master.response.body, capture.master.response.finalUrl);
            const streamInfo = context.createStreamInfo('fixture', '');
            streamInfo.Encodings = master;
            context.setStreamInfoUrls(streamInfo, master);
            const [mediaUrl, resolutionInfo] = [...streamInfo.Urls.entries()][0];
            await context.onFoundAd(streamInfo, '#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n', false, realFetch, mediaUrl, resolutionInfo);
            assert.deepEqual(errors, [], 'backup merge threw');
            assert.ok(streamInfo.BackupEncodings, 'merged backup master was not committed');
            const coverage = capture.master.coverage;
            t.diagnostic('Variant without RESOLUTION in master: ' + (coverage.variants > coverage.withResolution ? 'exercised' : 'NOT EXERCISED')
                + '; backup token is synthetic, playlists are the sanitized capture.');
        });
    }

    for (const file of ['vaft/vaft.user.js', 'vaft/vaft-ublock-origin.js']) {
        test('captured response: ' + name + ' loads through ' + file, async t => {
            const context = createScriptContext(readScript(file), {
                console: { log() {} }, URL, Request, Response, Headers, Blob, AbortController, Uint8Array, atob,
                setTimeout, clearTimeout, postMessage() {}, fetch: async url => {
                    assert.equal(String(url), capture.master.request.url, 'Unrecorded network request');
                    const response = new Response(capture.master.response.body, {
                        status: capture.master.response.status, headers: capture.master.response.headers
                    });
                    Object.defineProperty(response, 'url', { value: capture.master.response.finalUrl });
                    return response;
                }
            });
            context.hookWorkerFetch();
            const response = await context.fetch(capture.master.request.url);
            assert.equal(response.status, 200);
            const stream = context.ActiveStreamInfo;
            const coverage = capture.master.coverage;
            assert.equal(stream.ResolutionList.length, coverage.withResolution);
            assert.ok(Object.keys(stream.Urls).includes(capture.media.request.url));
            const rewriteRan = stream.ModifiedM3U8 !== null;
            assert.equal(rewriteRan, coverage.avcWithResolution > 0 && coverage.enhancedWithResolution > 0);
            t.diagnostic('Enhanced-codec rewrite: ' + (rewriteRan ? 'exercised' : 'NOT EXERCISED')
                + '; missing-resolution guard: ' + (rewriteRan && coverage.enhancedWithoutResolution > 0 ? 'exercised' : 'NOT EXERCISED')
                + '; redirected master with relative URIs: ' + (capture.master.response.redirectHistory.length > 0 && coverage.relativeUris > 0 ? 'exercised' : 'NOT EXERCISED'));
            const media = context.resolvePlaylistUrls(capture.media.response.body, capture.media.response.finalUrl);
            const stripped = context.stripAdSegments(media, false, stream);
            assert.ok(stripped.startsWith('#EXTM3U'));
            const lines = media.split(/\r?\n/);
            for (let i = 0; i < lines.length - 1; i++) {
                if (lines[i].startsWith('#EXTINF:') && lines[i].endsWith(',live')
                    && !context.AdSegmentURLPatterns.some(pattern => lines[i + 1].includes(pattern))) {
                    assert.ok(stripped.includes(lines[i + 1]), 'Captured live segment was removed');
                }
            }
            t.diagnostic('Recorded media replayed through URL resolution and stripping; no browser playback or live ad-break reproduction claimed.');
        });
    }
}

const paired = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/paired/preroll-sequence-2026-12-24.json'), 'utf8'));
for (const file of ['vaft/vaft.user.js', 'vaft/vaft-ublock-origin.js']) {
    test('captured response: ' + file + ' lines a backup up with native by the live segment numbers', () => {
        const context = createScriptContext(readScript(file));
        // Media number of every live segment, by the number Twitch gives it in all sessions.
        const liveSegments = m3u8 => {
            const segments = new Map();
            let media = Number(m3u8.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)[1]), live = NaN;
            for (const line of m3u8.split('\n')) {
                if (line.startsWith('#EXT-X-TWITCH-LIVE-SEQUENCE:')) live = Number(line.split(':')[1]);
                else if (line.startsWith('#EXTINF:')) {
                    if (!isNaN(live)) segments.set(live++, media);
                    media++;
                }
            }
            return segments;
        };
        const offsets = paired.polls.map(({ native, backup }) => {
            const { offset } = context.getBackupSequenceOffset(native, backup);
            const nativeSegments = liveSegments(native);
            let compared = 0;
            for (const [live, media] of liveSegments(backup)) {
                if (!nativeSegments.has(live)) continue;
                assert.equal(media + offset, nativeSegments.get(live), 'segment ' + live);
                compared++;
            }
            return [offset, compared > 0];
        });
        assert.deepEqual(offsets.map(([, compared]) => compared), [false, true, true], 'the first poll holds only ads');
        assert.equal(new Set(offsets.map(([offset]) => offset)).size, 1, 'the date fallback agrees while the ad runs');
    });
}

const qualities = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/paired/preroll-qualities-2026-12-25.json'), 'utf8'));
for (const file of ['vaft/vaft.user.js', 'vaft/vaft-ublock-origin.js']) {
    test('captured response: ' + file + ' does not open a break in the quality that never played the preroll', async () => {
        const url = 'https://fixture.invalid/live.m3u8';
        for (const { atSeconds, body } of qualities.polls) {
            const context = createScriptContext(readScript(file), {
                console: { log() {} }, URL, Response, AbortController, setTimeout, clearTimeout, postMessage() {}, fetch: async () => new Response('')
            });
            context.BackupSwapFirst = false;
            context.getAccessToken = async () => { throw new Error('a backup was searched'); };
            const stream = context.createStreamInfo('fixture-channel', '', '');
            stream.Urls[url] = { Resolution: '1280x720', FrameRate: 60, Codecs: 'avc1.4d4028' };
            context.StreamInfosByUrl[url] = context.StreamInfos['fixture-channel'] = context.ActiveStreamInfo = stream;
            const served = await context.processM3U8(url, body, null);
            assert.equal(stream.IsShowingAd, false, 'poll at ' + atSeconds + 's');
            const live = body.split('\n').filter((line, i, lines) => /^#EXTINF:.*,live$/.test(lines[i - 1] || ''));
            assert.ok(live.length > 0 && live.every(segment => served.includes(segment)), 'the live segments are served');
            assert.equal(context.hasAdTags(served), false, 'the player gets no marker of the finished ad');
            assert.ok(served.includes('X-TV-TWITCH-STREAM-SOURCE="live"'), 'the live marker stays');
        }
        // Halfway through the ad the same playlist still counts as an ad.
        const context = createScriptContext(readScript(file));
        const during = qualities.polls[1].body.split('#EXT-X-PROGRAM-DATE-TIME:2026-12-25T02:41:54.347Z')[0];
        assert.equal(context.hasOnlyLeftoverAdMarkers(during), false);
    });
}

const reset = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/paired/live-sequence-reset-2026-12-25.json'), 'utf8'));
for (const file of ['vaft/vaft.user.js', 'vaft/vaft-ublock-origin.js']) {
    test('captured response: ' + file + ' ignores a live segment number that Twitch reset to 0', () => {
        const context = createScriptContext(readScript(file));
        const [before, after] = reset.polls.map(({ body }) => body);
        assert.match(before, /#EXT-X-TWITCH-LIVE-SEQUENCE:1896\n/);
        assert.match(after, /#EXT-X-TWITCH-LIVE-SEQUENCE:0\n/);
        // Both polls are the same session, so their media numbers already agree.
        assert.equal(context.getBackupSequenceOffset(after, before).offset, 0);
        assert.equal(context.getBackupSequenceOffset(before, after).offset, 0);
    });
}
