const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readScript, createScriptContext } = require('./scripts');

const mainFiles = ['vaft/vaft.user.js', 'vaft/vaft-ublock-origin.js',
    'video-swap-new/video-swap-new.user.js', 'video-swap-new/video-swap-new-ublock-origin.js'];
function harness(file, bindings = {}) {
    return createScriptContext(readScript(file), {
        console: { log() {}, error() {} }, URL, Request, Response, Headers, Blob,
        Uint8Array, atob, AbortController, DOMException, setTimeout, clearTimeout, postMessage() {}, ...bindings
    });
}

for (const file of mainFiles.filter(file => file.startsWith('video-swap-new'))) {
    test('synthetic resilience: query playlist reaches processor in ' + file, async () => {
        const context = harness(file, { fetch: async () => new Response('#EXTM3U\n') });
        context.processM3U8 = async () => 'processed';
        context.hookWorkerFetch();
        const result = await context.fetch('https://cdn.invalid/live.m3u8?token=fixture');
        assert.equal(await result.text(), 'processed', 'query playlist bypassed processor');
        context.StreamInfosByUrl['https://cdn.invalid/opaque?token=fixture'] = {};
        assert.equal(await (await context.fetch('https://cdn.invalid/opaque?token=fixture')).text(), 'processed');
    });

    test('synthetic resilience: backup merge matches variant URLs exactly in ' + file, async () => {
        const nativeUrl = 'https://cdn.invalid/native.m3u8';
        const target = 'https://cdn.invalid/backup.m3u8?variant=high+fps';
        const nativeMaster = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,CODECS="hvc1.1.6.L93.B0"\n'
            + nativeUrl + '\n';
        const backupMaster = [
            '#EXTM3U',
            '#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=640x360,CODECS="avc1.42001e"',
            target + '&profile=mobile',
            '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,CODECS="avc1.4d4028"',
            target
        ].join('\r\n');
        const clean = '#EXTM3U\n#EXTINF:2,live\nhttps://cdn.invalid/live.ts\n';
        const context = harness(file);
        context.getAccessToken = async () => new Response(JSON.stringify({
            data: { streamPlaybackAccessToken: { signature: 'fixture', value: 'fixture' } }
        }));
        const stream = context.createStreamInfo('fixture', '');
        stream.Encodings = nativeMaster;
        context.setStreamInfoUrls(stream, nativeMaster);
        const requests = [];
        const fetchBackup = async url => {
            requests.push(url);
            return new Response(url.startsWith('https://usher.ttvnw.net/') ? backupMaster : clean);
        };
        const result = await context.onFoundAd(stream, '#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n',
            false, fetchBackup, nativeUrl, stream.Urls.get(nativeUrl));

        assert.equal(result, clean);
        assert.equal(requests[1], target);
        assert.equal(stream.BackupEncodings.split('\n')[2].trim(), target);
        assert.match(stream.BackupEncodings, /CODECS="avc1\.4d4028"/);
        assert.doesNotMatch(stream.BackupEncodings, /avc1\.42001e|hvc1/);
        assert.equal(stream.BackupQuality, '1280x720');
    });

    test('synthetic resilience: optional master probes time out through headers and body in ' + file, { timeout: 2000 }, async () => {
        const masterUrl = 'https://usher.ttvnw.net/api/channel/hls/fixture.m3u8';
        const cachedUrl = 'https://cdn.invalid/stale.m3u8';
        const variantUrl = 'https://cdn.invalid/current.m3u8';
        const master = url => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720\n' + url + '\n';
        const timers = new Set();
        const requests = [];
        const context = harness(file, {
            setTimeout(callback, delay) {
                const timer = { callback, delay };
                timers.add(timer);
                return timer;
            },
            clearTimeout(timer) { timers.delete(timer); },
            fetch: async (url, { signal } = {}) => {
                requests.push(url);
                if (url === masterUrl) return new Response(master(variantUrl));
                if (url === cachedUrl) {
                    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
                }
                assert.equal(url, variantUrl);
                return new Response(new ReadableStream({
                    start(controller) {
                        signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
                    }
                }));
            }
        });
        const stream = context.createStreamInfo('fixture', '');
        stream.Encodings = master(cachedUrl);
        context.setStreamInfoUrls(stream, stream.Encodings);
        context.StreamInfos.fixture = stream;
        context.hookWorkerFetch();
        const result = context.fetch(masterUrl);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(requests.at(-1), cachedUrl);
        assert.equal(timers.size, 1);
        const [timer] = timers;
        assert.equal(timer.delay, 8000);
        timer.callback();
        assert.equal(await (await result).text(), master(cachedUrl));
        assert.equal(context.StreamInfos.fixture, stream, 'a timed-out cached probe must keep the active stream');
        assert.equal(timers.size, 0);
        assert.deepEqual(requests, [masterUrl, cachedUrl]);
    });

    for (const requestInput of [false, true]) {
        test('synthetic resilience: player cancellation rejects the optional probe in ' + file + ', Request=' + requestInput,
            { timeout: 2000 }, async () => {
                const controller = new AbortController();
                const reason = new Error('fixture canceled');
                const masterUrl = 'https://usher.ttvnw.net/api/channel/hls/fixture.m3u8';
                const variantUrl = 'https://cdn.invalid/live.m3u8';
                let startProbe;
                const probeStarted = new Promise(resolve => { startProbe = resolve; });
                const context = harness(file, {
                    fetch: async (input, { signal } = {}) => {
                        if (input !== variantUrl) {
                            return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720\n' + variantUrl + '\n');
                        }
                        return new Response(new ReadableStream({
                            start(body) {
                                signal.addEventListener('abort', () => body.error(signal.reason), { once: true });
                                startProbe();
                            }
                        }));
                    }
                });
                context.hookWorkerFetch();
                const result = requestInput
                    ? context.fetch(new Request(masterUrl, { signal: controller.signal }))
                    : context.fetch(masterUrl, { signal: controller.signal });
                const rejection = assert.rejects(result, error => error === reason);
                await probeStarted;
                controller.abort(reason);
                await rejection;
            });
    }
}

for (const file of mainFiles.filter(file => file.startsWith('vaft'))) {
    test('synthetic resilience: redirected master resolves all URI forms in ' + file, async () => {
        const master = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="audio",URI="audio/index.m3u8"\n'
            + '#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,CODECS="avc1.4d4028"\nvideo/index.m3u8\n';
        const context = harness(file, { fetch: async () => {
            const response = new Response(master);
            Object.defineProperty(response, 'url', { value: 'https://cdn.invalid/redirected/master.m3u8' });
            return response;
        } });
        context.hookWorkerFetch();
        const result = await (await context.fetch('https://usher.ttvnw.net/api/v2/channel/hls/fixture.m3u8')).text();
        assert.equal(result, '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="audio",URI="https://cdn.invalid/redirected/audio/index.m3u8"\n'
            + '#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,CODECS="avc1.4d4028"\nhttps://cdn.invalid/redirected/video/index.m3u8\n');
    });

    test('synthetic resilience: drift stops on the original element after replacement in ' + file, () => {
        const callbacks = [], timers = new Map();
        const original = { playbackRate: 1.5 };
        const replacement = { playbackRate: 1.75, buffered: { length: 1, end: () => 11 }, currentTime: 10 };
        const context = harness(file, {
            driftCatchUpInterval: null, driftCatchUpTimeout: null, driftCorrectionStop: null,
            setInterval(fn) { callbacks.push(fn); return 1; }, clearInterval() {},
            setTimeout(fn) { timers.set(1, fn); return 1; }, clearTimeout(id) { timers.delete(id); }
        });
        context.getPlayerVideoElement = () => replacement;
        context.startDriftCorrection(original);
        callbacks[0]();
        assert.equal(replacement.playbackRate, 1.75, 'drift changed the replacement element');
        assert.equal(original.playbackRate, 1.5, 'original speed was not restored');
        assert.equal(timers.size, 0);
    });
}

for (const file of mainFiles) {
    test('synthetic resilience: media rewrite failure returns the original response in ' + file, async () => {
        const url = 'https://cdn.invalid/live.m3u8';
        const playlist = '#EXTM3U\n#EXTINF:2,live\nsegment.ts\n';
        const response = new Response(playlist, { headers: { 'X-Fallback': 'preserved' } });
        Object.defineProperty(response, 'url', { value: 'https://cdn.invalid/redirected/live.m3u8' });
        const context = harness(file, { fetch: async () => response });
        let processorInput;
        context.processM3U8 = (_url, input) => {
            processorInput = input;
            throw new Error('rewrite failed');
        };
        context.hookWorkerFetch();
        const result = await context.fetch(url);
        assert.equal(processorInput, '#EXTM3U\n#EXTINF:2,live\nhttps://cdn.invalid/redirected/segment.ts\n');
        assert.equal(result, response);
        assert.equal(result.headers.get('x-fallback'), 'preserved');
        assert.equal(await result.text(), playlist);
    });

    test('synthetic resilience: media cancellation rejects in ' + file, async () => {
        const error = new DOMException('canceled', 'AbortError');
        const context = harness(file, { fetch: async () => new Response('#EXTM3U\n') });
        context.processM3U8 = async () => { throw error; };
        context.hookWorkerFetch();
        await assert.rejects(context.fetch('https://cdn.invalid/live.m3u8'), actual => actual === error);
    });

    test('synthetic resilience: metadata DATERANGE classes are not ad markers in ' + file, () => {
        const context = harness(file);
        for (const marker of ['twitch-trigger', 'twitch-maf-ad']) {
            assert.equal(context.hasAdTags('#EXT-X-DATERANGE:CLASS="' + marker + '"'), false, marker + ' must not trigger ad handling');
        }
        assert.equal(context.hasAdTags('#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"'), true, 'actual stitched ad marker remains active');
    });

    test('synthetic resilience: picture-in-picture batch preserves other operations in ' + file, async () => {
        const calls = [];
        const window = { fetch: async (...args) => { calls.push(args); return new Response('{}'); } };
        const context = harness(file, { window });
        context.postTwitchWorkerMessage = () => {};
        context.hookFetch();
        const other = { operationName: 'OtherOperation', variables: { playerType: 'keep-me' } };
        await window.fetch('https://gql.twitch.tv/gql', { method: 'POST', body: JSON.stringify([
            { operationName: 'PlaybackAccessToken', variables: { playerType: 'picture-by-picture' } }, other
        ]) });
        assert.notEqual(calls[0][1].body, '', 'entire GraphQL batch erased');
        const body = JSON.parse(calls[0][1].body);
        assert.deepEqual(body[1], other);
        assert.notEqual(body[0].variables.playerType, 'picture-by-picture');
    });

    test('synthetic resilience: unrelated host cannot overwrite GQL headers in ' + file, async () => {
        const window = { fetch: async () => new Response('{}') };
        const context = harness(file, { window });
        context.postTwitchWorkerMessage = () => {};
        context.hookFetch();
        context.AuthorizationHeader = 'OAuth twitch';
        for (const url of ['https://example.invalid/pixel?gql=true', 'https://gql.twitch.tv.evil.invalid/gql',
            'https://gql.twitch.tv/unrelated', 'https://user:pass@gql.twitch.tv/gql', 'http://gql.twitch.tv/gql']) {
            await window.fetch(url, { headers: { Authorization: 'Bearer unrelated' } });
            assert.equal(context.AuthorizationHeader, 'OAuth twitch', 'unrelated authorization captured');
        }
    });
}

test('synthetic resilience: strip forwards GQL fetch without options', async () => {
    const calls = [];
    const window = { fetch: async (...args) => { calls.push(args); return new Response('{}'); } };
    const context = harness('strip/strip.user.js', { window });
    context.hookFetch();
    await window.fetch('https://gql.twitch.tv/gql');
    assert.equal(calls.length, 1);
});

for (const file of [...mainFiles.filter(file => file.startsWith('video-swap-new')), 'strip/strip.user.js']) {
    for (const master of file.startsWith('video-swap-new') ? [false, true] : [false]) {
        test('synthetic resilience: interrupted playlist body rejects caller in ' + file + ', master=' + master, () => {
            // Isolate unhandled rejections so a broken hook cannot hang the test runner.
            const program = `
                const {readScript,createScriptContext}=require('./tests/scripts');
                process.on('unhandledRejection',()=>{});
                const c=createScriptContext(readScript(${JSON.stringify(file)}),{
                    console:{log(){}},URL,Request,Response,Headers,Blob,Uint8Array,atob,
                    setTimeout,clearTimeout,postMessage(){},
                    fetch:async()=>new Response(new ReadableStream({
                        start(controller){controller.error(new Error('interrupted'));}
                    }))
                });
                const url=${JSON.stringify(master ? 'https://usher.ttvnw.net/api/v2/channel/hls/fixture.m3u8?token=fixture' : 'https://cdn.invalid/live.m3u8')};
                if(c.M3U8Whitelist)c.M3U8Whitelist.add(url);
                c.hookWorkerFetch();
                Promise.race([c.fetch(url).then(()=> 'resolved',e=>'rejected:'+e.message),
                    new Promise(r=>setTimeout(()=>r('pending'),100))]).then(value=>process.stdout.write(value));
            `;
            const result = execFileSync(process.execPath, ['-e', program], { encoding: 'utf8', timeout: 5000 });
            assert.equal(result, 'rejected:interrupted', 'interrupted body left caller pending');
        });
    }
}

const probeMasterUrl = 'https://usher.ttvnw.net/api/channel/hls/fixture.m3u8';
const probeCachedUrl = 'https://cdn.invalid/cached.m3u8';
const probeMaster = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,CODECS="avc1.4d4028"\n'
    + probeCachedUrl + '\n';
const probeMedia = '#EXTM3U\n#EXTINF:2,live\nhttps://cdn.invalid/live.ts\n';

function seedBreakState(file, context) {
    const vaft = file.startsWith('vaft');
    const stream = vaft
        ? context.createStreamInfo('fixture', probeMaster, '')
        : context.createStreamInfo('fixture', '');
    const resolution = { Resolution: '1280x720', FrameRate: 30, Codecs: 'avc1.4d4028', Url: probeCachedUrl };
    if (vaft) {
        stream.Urls[probeCachedUrl] = resolution;
        stream.ResolutionList.push(resolution);
        stream.BackupEncodingsM3U8Cache.site = 'backup-master';
        stream.ActiveBackupPlayerType = 'site';
    } else {
        stream.Encodings = probeMaster;
        context.setStreamInfoUrls(stream, probeMaster);
        stream.BackupEncodings = probeMaster;
        stream.BackupQuality = '1280x720';
    }
    stream.PinnedBackupPlayerType = 'site';
    stream.IsShowingAd = true;
    stream.RecoverySegments = [{ url: 'https://cdn.invalid/live.ts' }];
    context.StreamInfos.fixture = stream;
    context.StreamInfosByUrl[probeCachedUrl] = stream;
    context.ActiveStreamInfo = stream;
    return stream;
}

function assertBreakPreserved(stream, context) {
    assert.equal(context.StreamInfos.fixture, stream);
    assert.equal(stream.PinnedBackupPlayerType, 'site');
    assert.equal(stream.IsShowingAd, true);
    assert.equal(stream.RecoverySegments.length, 1);
}

for (const file of mainFiles) {
    for (const failure of [
        { name: 'timeout', respond: (_url, { signal } = {}) => new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }) },
        { name: 'network error', respond: async () => { throw new TypeError('fixture network'); } },
        { name: 'HTTP 500', respond: async () => new Response('', { status: 500 }) },
        { name: 'HTTP 429', respond: async () => new Response('', { status: 429 }) },
        { name: 'HTTP 403', respond: async () => new Response('', { status: 403 }) },
        { name: 'invalid 200 body', respond: async () => new Response('not a playlist', { status: 200 }) }
    ]) {
        test('synthetic resilience: ' + file + ' keeps break state after a cached-playlist ' + failure.name, { timeout: 6000 }, async () => {
            const timers = [];
            const context = harness(file, {
                setTimeout(callback, delay) {
                    const timer = { callback, delay };
                    timers.push(timer);
                    if (failure.name === 'timeout') queueMicrotask(() => callback());
                    return timer;
                },
                clearTimeout() {},
                fetch: async (url, options) => {
                    if (String(url) === probeMasterUrl) return new Response(probeMaster);
                    if (String(url) === probeCachedUrl) return failure.respond(url, options);
                    return new Response(probeMedia);
                }
            });
            const stream = seedBreakState(file, context);
            context.hookWorkerFetch();
            await context.fetch(probeMasterUrl);
            assertBreakPreserved(stream, context);
            if (file.startsWith('vaft')) {
                assert.equal(stream.ActiveBackupPlayerType, 'site');
                assert.equal(stream.BackupEncodingsM3U8Cache.site, 'backup-master');
            } else {
                assert.equal(stream.BackupEncodings, probeMaster);
            }
        });
    }

    for (const status of [404, 410]) {
        test('synthetic resilience: ' + file + ' resets break state after a cached-playlist HTTP ' + status, async () => {
            const context = harness(file, {
                fetch: async url => {
                    if (String(url) === probeMasterUrl) return new Response(probeMaster);
                    if (String(url) === probeCachedUrl) return new Response('', { status });
                    return new Response(probeMedia);
                }
            });
            const stream = seedBreakState(file, context);
            context.hookWorkerFetch();
            await context.fetch(probeMasterUrl);
            assert.notEqual(context.StreamInfos.fixture, stream, 'HTTP ' + status + ' must start a new stream session');
            assert.equal(context.StreamInfos.fixture.PinnedBackupPlayerType, null);
            assert.equal((context.StreamInfos.fixture.RecoverySegments || []).length, 0);
            if (file.startsWith('vaft')) {
                assert.equal(context.StreamInfos.fixture.IsShowingAd, false);
                assert.equal(context.StreamInfos.fixture.ActiveBackupPlayerType, null);
            } else {
                assert.equal(context.StreamInfos.fixture.BackupEncodings, null);
            }
        });
    }
}
