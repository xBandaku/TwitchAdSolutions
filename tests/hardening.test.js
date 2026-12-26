const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readScript, createScriptContext, serializedWorker } = require('./scripts');

const vaftFiles = ['vaft/vaft.user.js', 'vaft/vaft-ublock-origin.js'];
const playlistFiles = [...vaftFiles, 'strip/strip.user.js'];

function harness(file, bindings = {}) {
    const messages = [];
    const context = createScriptContext(readScript(file), {
        console: { log() {}, error() {} }, URL, Request, Response, Headers, Blob,
        AbortController, DOMException, Uint8Array, atob, setTimeout, clearTimeout,
        postMessage: message => messages.push(message),
        ...bindings
    });
    return { context, messages };
}

function playlistResponse(body, extras = {}) {
    const response = new Response(body, {
        status: extras.status ?? 200,
        statusText: extras.statusText ?? 'OK-fixture',
        headers: extras.headers ?? { 'Content-Type': 'application/vnd.apple.mpegurl', 'X-Fixture': 'kept' }
    });
    Object.defineProperty(response, 'url', { value: extras.url ?? 'https://cdn.invalid/live.m3u8' });
    Object.defineProperty(response, 'type', { value: extras.type ?? 'cors' });
    Object.defineProperty(response, 'redirected', { value: extras.redirected ?? true });
    return response;
}

function assertRewrittenMetadata(actual, original) {
    assert.equal(actual.status, original.status);
    assert.equal(actual.statusText, original.statusText);
    assert.equal(actual.headers.get('content-type'), original.headers.get('content-type'));
    assert.equal(actual.headers.get('x-fixture'), 'kept');
    assert.equal(actual.url, original.url);
    assert.equal(actual.type, original.type);
    assert.equal(actual.redirected, original.redirected);
}

for (const file of playlistFiles) {
    test('synthetic resilience: ' + file + ' preserves rewritten playlist response metadata', async () => {
        const media = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,live\nhttps://cdn.invalid/live.ts\n';
        const original = playlistResponse(media);
        const { context } = harness(file, { fetch: async () => original });
        if (file.startsWith('vaft/')) {
            const stream = context.createStreamInfo('fixture', '', '');
            context.StreamInfosByUrl['https://cdn.invalid/live.m3u8'] = stream;
            context.processM3U8 = async () => media;
        } else {
            context.M3U8Whitelist.add('https://cdn.invalid/live.m3u8');
            context.stripAdSegments = text => text;
        }
        context.hookWorkerFetch();
        const rewritten = await context.fetch('https://cdn.invalid/live.m3u8');
        assert.equal(await rewritten.text(), media);
        assertRewrittenMetadata(rewritten, original);
    });
}

for (const file of vaftFiles) {
    test('synthetic resilience: ' + file + ' clears LL-HLS parts and hints while stripping ads', () => {
        const { context } = harness(file);
        const stream = context.createStreamInfo('fixture', '', '');
        const source = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:10\n'
            + '#EXT-X-PART:DURATION=0.5,URI="https://cdn.invalid/ad-part.ts"\n'
            + '#EXT-X-PRELOAD-HINT:TYPE=PART,URI="https://cdn.invalid/ad-hint.ts"\n'
            + '#EXTINF:2,ad\nhttps://cdn.invalid/ad.ts\n'
            + '#EXTINF:2,live\nhttps://cdn.invalid/live.ts\n';
        const stripped = context.stripAdSegments(source, false, stream);
        assert.equal(stripped.includes('#EXT-X-PART:'), false);
        assert.equal(stripped.includes('#EXT-X-PRELOAD-HINT:'), false);
        assert.equal(stripped.includes('https://cdn.invalid/live.ts'), true);
    });

    test('synthetic resilience: ' + file + ' drops LL-HLS parts and hints with negative sequence offsets', () => {
        const { context } = harness(file);
        const source = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1\n'
            + '#EXT-X-PRELOAD-HINT:TYPE=PART,URI="https://cdn.invalid/old-hint.ts"\n'
            + '#EXT-X-PART:DURATION=0.5,URI="https://cdn.invalid/old-part.ts"\n'
            + '#EXTINF:2,live\nhttps://cdn.invalid/old.ts\n'
            + '#EXT-X-PART:DURATION=0.5,URI="https://cdn.invalid/keep-part.ts"\n'
            + '#EXTINF:2,live\nhttps://cdn.invalid/keep.ts\n';
        const shifted = context.shiftMediaSequence(source, -2);
        assert.match(shifted, /#EXT-X-MEDIA-SEQUENCE:0\n/);
        assert.equal(shifted.includes('old-part.ts'), false);
        assert.equal(shifted.includes('old.ts'), false);
        assert.equal(shifted.includes('old-hint.ts'), false);
        assert.equal(shifted.includes('keep.ts'), true);
        assert.equal(shifted.includes('keep-part.ts'), true);
    });

    test('synthetic resilience: ' + file + ' hides overlays without a cached player root and restores mute', () => {
        const videos = [];
        const playerRoot = { isConnected: true };
        const document = {
            location: { href: 'https://www.twitch.tv/fixture' },
            querySelector: selector => selector === '.video-player' ? playerRoot : null,
            querySelectorAll: () => [],
            getElementsByTagName: name => name === 'video' ? videos : []
        };
        const { context } = harness(file, { document, playerForMonitoringBuffering: null, loggedSdaHide: false, cachedPlayerRootDiv: null });
        const video = {
            muted: true, paused: false, dataset: {},
            currentSrc: 'https://foo.media-amazon.com/ad.mp4',
            style: { setProperty() {}, removeProperty() {} },
            getAttribute: () => '',
            pause() { this.paused = true; }
        };
        videos.push(video);
        context.hideTwitchAdOverlays();
        assert.equal(context.cachedPlayerRootDiv, playerRoot);
        assert.equal(video.dataset.tasAdHidden, '1');
        assert.equal(video.muted, true);
        video.currentSrc = 'blob:https://www.twitch.tv/recycled';
        context.hideTwitchAdOverlays();
        assert.equal(video.dataset.tasAdHidden, undefined);
        assert.equal(video.muted, true, 'recycled video kept its prior muted state');
    });

    test('synthetic resilience: ' + file + ' records codec-swap and player-error reload reasons', () => {
        const window = { __tasDiagnostics: { startedAt: Date.now(), current: {}, events: [], render() {} } };
        const { context } = harness(file, { window });
        context.recordTASDiagnostic({ event: 'reload-request', reason: 'codec-swap' });
        context.recordTASDiagnostic({ event: 'deferred-task', reason: 'player-error' });
        assert.equal(window.__tasDiagnostics.events[0].reason, 'codec-swap');
        assert.equal(window.__tasDiagnostics.events[1].reason, 'player-error');
    });

    test('synthetic resilience: ' + file + ' rate-limits worker crash reloads across workers', () => {
        const { context } = harness(file);
        assert.equal(context.allowWorkerCrashReload(1000), true);
        assert.equal(context.allowWorkerCrashReload(2000), false);
        assert.equal(context.allowWorkerCrashReload(31000), true);
    });

    test('synthetic resilience: ' + file + ' falls back when parseAttributes sees malformed JSON', () => {
        const { context } = harness(file);
        const parsed = context.parseAttributes('#EXT-X-STREAM-INF:CODECS="unterminated,RESOLUTION=1280x720');
        assert.equal(parsed.CODECS, '"unterminated');
        assert.equal(parsed.RESOLUTION, '1280x720');
    });

    test('synthetic resilience: ' + file + ' blocks worker fetches outside Twitch GQL', async () => {
        let called = 0;
        const { context } = harness(file, {
            window: { realFetch: async () => { called++; return new Response('{}'); } }
        });
        const blocked = await context.handleWorkerFetchRequest({ id: 'x', url: 'https://example.invalid/gql', options: {} });
        assert.match(blocked.error, /gql\.twitch\.tv\/gql/);
        assert.equal(called, 0);
        const allowed = await context.handleWorkerFetchRequest({ id: 'y', url: 'https://gql.twitch.tv/gql', options: {} });
        assert.equal(allowed.body, '{}');
        assert.equal(called, 1);
    });

    test('synthetic resilience: ' + file + ' bounds the worker JS cache', () => {
        const { context } = harness(file, {
            XMLHttpRequest: class {
                open() {}
                overrideMimeType() {}
                send() { this.responseText = 'worker-js'; }
            }
        });
        for (let i = 0; i < 10; i++) context.getWasmWorkerJs('blob:https://www.twitch.tv/' + i);
        assert.equal(Object.keys(context.getWasmWorkerJs.cache).length, 8);
        assert.equal(context.getWasmWorkerJs.cache['blob:https://www.twitch.tv/0'], undefined);
        assert.equal(context.getWasmWorkerJs.cache['blob:https://www.twitch.tv/9'], 'worker-js');
    });

    test('synthetic resilience: ' + file + ' builds the status banner without innerHTML', () => {
        const created = [];
        const document = {
            querySelector: () => playerRoot,
            querySelectorAll: () => [],
            getElementsByTagName: () => [],
            createElement(tag) {
                const node = {
                    tag, className: '', style: {}, children: [], attributes: {},
                    setAttribute(name, value) { this.attributes[name] = value; },
                    appendChild(child) { this.children.push(child); },
                    querySelector() { return null; }
                };
                created.push(node);
                return node;
            }
        };
        const playerRoot = {
            isConnected: true,
            querySelector: () => null,
            appendChild() {}
        };
        const { context } = harness(file, {
            document, cachedPlayerRootDiv: null, playerBufferState: { isLive: true },
            recordTASDiagnostic() {}, loggedSdaHide: false, playerForMonitoringBuffering: null
        });
        context.updateAdblockBanner({ hasAds: true, isMidroll: false, isStrippingAdSegments: false });
        const overlay = created.find(node => node.className === 'tas-adblock-overlay');
        assert.ok(overlay);
        assert.equal(overlay.attributes.role, 'status');
        assert.equal(overlay.attributes['aria-live'], 'polite');
        assert.equal(overlay.style.pointerEvents, 'none');
        assert.equal(overlay.style.zIndex, '10');
        assert.equal(created.some(node => node.innerHTML), false);
    });

    test('synthetic resilience: ' + file + ' ignores worker messages without a key', () => {
        const worker = serializedWorker(readScript(file));
        assert.match(worker, /e\.data\?\.key/);
        const source = readScript(file);
        assert.match(source, /event\.data\?\.key == 'FetchRequest'/);
        assert.doesNotMatch(source, /e\.data\.key/);
    });
}

test('synthetic resilience: strip strips LL-HLS parts and preload hints with ads', () => {
    const { context } = harness('strip/strip.user.js');
    const source = '#EXTM3U\n#EXTINF:2,ad\nhttps://cdn.invalid/ad.ts\n'
        + '#EXT-X-PART:DURATION=0.5,URI="https://cdn.invalid/ad-part.ts"\n'
        + '#EXT-X-PRELOAD-HINT:TYPE=PART,URI="https://cdn.invalid/ad-hint.ts"\n'
        + '#EXT-X-TWITCH-PREFETCH:https://cdn.invalid/ad-prefetch.ts\n';
    const stripped = context.stripAdSegments(source, true);
    assert.equal(stripped.includes('#EXT-X-PART:'), false);
    assert.equal(stripped.includes('#EXT-X-PRELOAD-HINT:'), false);
    assert.equal(stripped.includes('#EXT-X-TWITCH-PREFETCH:'), false);
});

test('synthetic resilience: strip times out a hung master liveness probe', async () => {
    const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\nhttps://cdn.invalid/live.m3u8\n';
    let probes = 0;
    const { context } = harness('strip/strip.user.js', {
        fetch: async (input, options) => {
            const url = typeof input === 'string' ? input : input.url;
            if (url.includes('/channel/hls/')) return playlistResponse(master, { url });
            probes++;
            return new Promise((resolve, reject) => {
                options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
            });
        },
        setTimeout(callback, delay) {
            if (delay === 4000) queueMicrotask(callback);
            else setTimeout(callback, delay);
            return 1;
        },
        clearTimeout() {}
    });
    context.hookWorkerFetch();
    await context.fetch('https://usher.ttvnw.net/api/channel/hls/fixture.m3u8');
    const second = await context.fetch('https://usher.ttvnw.net/api/channel/hls/fixture.m3u8');
    assert.equal(await second.text(), master);
    assert.equal(probes, 1);
});

test('synthetic resilience: strip rewrites GQL player types by operation name and request shape', async () => {
    const calls = [];
    const window = { fetch: async (...args) => { calls.push(args); return new Response('{}'); } };
    const { context } = harness('strip/strip.user.js', { window });
    context.ForceAccessTokenPlayerType = 'site';
    context.hookFetch();
    await window.fetch('https://example.invalid/pixel?gql=true', {
        method: 'POST',
        body: JSON.stringify({ operationName: 'PlaybackAccessToken', variables: { playerType: 'popout' } })
    });
    assert.equal(JSON.parse(calls[0][1].body).variables.playerType, 'popout');
    await window.fetch('https://gql.twitch.tv/gql', {
        method: 'POST',
        body: JSON.stringify({ operationName: 'OtherOperation', variables: { playerType: 'popout' } })
    });
    assert.equal(JSON.parse(calls[1][1].body).variables.playerType, 'popout');
    await window.fetch(new URL('https://gql.twitch.tv/gql'), {
        method: 'POST',
        body: JSON.stringify({ operationName: 'PlaybackAccessToken', variables: { playerType: 'popout' } })
    });
    assert.equal(JSON.parse(calls[2][1].body).variables.playerType, 'site');
    const request = new Request('https://gql.twitch.tv/gql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationName: 'PlaybackAccessToken_Template', variables: { playerType: 'embed' } })
    });
    await window.fetch(request);
    assert.equal(JSON.parse(calls[3][1].body).variables.playerType, 'site');
});

test('synthetic resilience: strip leaves picture-by-picture and frontpage token requests unchanged', async () => {
    const calls = [];
    const window = { fetch: async (...args) => { calls.push(args); return new Response('{}'); } };
    const { context } = harness('strip/strip.user.js', { window });
    context.ForceAccessTokenPlayerType = 'site';
    context.hookFetch();
    for (const playerType of ['picture-by-picture', 'frontpage']) {
        await window.fetch('https://gql.twitch.tv/gql', {
            method: 'POST',
            body: JSON.stringify({ operationName: 'PlaybackAccessToken', variables: { playerType } })
        });
        assert.equal(JSON.parse(calls.at(-1)[1].body).variables.playerType, playerType);
    }
    await window.fetch('https://gql.twitch.tv/gql', {
        method: 'POST',
        body: JSON.stringify([
            { operationName: 'PlaybackAccessToken', variables: { playerType: 'picture-by-picture' } },
            { operationName: 'PlaybackAccessToken_Template', variables: { playerType: 'popout' } },
            { operationName: 'PlaybackAccessToken', variables: { playerType: 'frontpage' } }
        ])
    });
    const batch = JSON.parse(calls.at(-1)[1].body);
    assert.equal(batch[0].variables.playerType, 'picture-by-picture');
    assert.equal(batch[1].variables.playerType, 'site');
    assert.equal(batch[2].variables.playerType, 'frontpage');
});

test('synthetic resilience: strip ignores worker messages without a key', () => {
    const source = readScript('strip/strip.user.js');
    assert.match(source, /e\.data\?\.key == 'ReloadPlayer'/);
    assert.match(source, /try \{ eval\(workerString\); \}/);
});

for (const file of ['vaft/twitch-brave-fix.user.js', 'vaft/twitch-brave-fix-ublock-origin.js']) {
    test('synthetic resilience: ' + file + ' masks fetch.toString as native code', () => {
        const window = { frameElement: null, fetch: async () => new Response('{}') };
        const navigator = { userAgent: 'Chrome/156.0 Windows', brave: { isBrave: async () => true } };
        const context = vm.createContext({
            window, document: { location: new URL('https://www.twitch.tv/channel') },
            navigator, console: { log() {} }, URL, Request, Response, Headers, DOMException,
            GM_xmlHttpRequest() {}, GM: { xmlHttpRequest() {} },
            setTimeout, clearTimeout
        });
        vm.runInContext(readScript(file), context);
        assert.match(window.fetch.toString(), /\[native code\]/);
    });
}
