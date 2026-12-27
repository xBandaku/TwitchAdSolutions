const test = require('node:test');
const assert = require('node:assert/strict');
const { readScript, createScriptContext } = require('./scripts');

const files = ['video-swap-new/video-swap-new.user.js', 'video-swap-new/video-swap-new-ublock-origin.js'];
const nativeUrl = 'https://fixture.invalid/native.m3u8';
const backupUrl = 'https://fixture.invalid/backup.m3u8';
const clean = sequence => '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:' + sequence
    + '\n#EXTINF:2.000,live\nhttps://fixture.invalid/live-' + sequence + '.ts\n';
const ads = '#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",TYPE="MIDROLL"\n#EXT-X-MEDIA-SEQUENCE:100\n'
    + '#EXTINF:2.000,ad\nhttps://fixture.invalid/stitched-ad.ts\n';
const mixed = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",TYPE="MIDROLL"\n'
    + '#EXT-X-MEDIA-SEQUENCE:100\n#EXTINF:2.000,ad\nhttps://fixture.invalid/stitched-ad.ts\n'
    + '#EXTINF:2.000,live\nhttps://fixture.invalid/live.ts\n';

function harness(file, bindings = {}) {
    const messages = [];
    const context = createScriptContext(readScript(file), {
        console: { log() {}, error() {} }, URL, Request, Response, Headers, AbortController, DOMException,
        setTimeout, clearTimeout, fetch: async () => new Response(''),
        postMessage: message => messages.push(message), ...bindings
    });
    return { context, messages };
}

function register(context, values = {}) {
    const stream = Object.assign(context.createStreamInfo('fixture', ''), values);
    stream.Urls.set(nativeUrl, { Resolution: '1280x720', FrameRate: 30, Codecs: 'avc1.4d4028', Url: nativeUrl });
    context.StreamInfos.fixture = stream;
    context.StreamInfosByUrl[nativeUrl] = stream;
    context.ActiveStreamInfo = stream;
    return stream;
}

for (const file of files) {
    test('synthetic resilience: ' + file + ' rejects messages from a replaced worker or another channel', () => {
        const { context } = harness(file, {
            window: { location: { href: 'https://www.twitch.tv/fixture' } }
        });
        const current = { id: 'current' }, stale = { id: 'stale' };
        context.twitchWorkers = [current];
        assert.equal(context.isCurrentStreamMessage(stale, { key: 'UboReloadPlayer', channelName: 'fixture' }), false);
        assert.equal(context.isCurrentStreamMessage(current, { key: 'UboReloadPlayer', channelName: 'other' }), false);
        assert.equal(context.isCurrentStreamMessage(current, { key: 'UboReloadPlayer', channelName: 'fixture' }), true);
        assert.equal(context.isCurrentStreamMessage(current, { key: 'TASDiagnostic' }), true);
        const stream = register(context);
        const { messages } = harness(file);
        messages.length = 0;
        const posting = harness(file);
        posting.context.StreamInfos.fixture = stream;
        posting.context.ActiveStreamInfo = stream;
        posting.context.postStreamMessage(stream, { key: 'UboReloadPlayer' });
        posting.context.ActiveStreamInfo = posting.context.createStreamInfo('other', '');
        posting.context.postStreamMessage(stream, { key: 'UboPauseResumePlayer' });
        assert.equal(posting.messages.length, 1);
        assert.equal(posting.messages[0].channelName, 'fixture');
        assert.equal(posting.messages[0].sessionId, stream.SessionId);
    });

    test('synthetic resilience: ' + file + ' serializes overlapping processM3U8 polls', async () => {
        const { context } = harness(file);
        const stream = register(context, { BackupEncodings: '#EXTM3U\n' + backupUrl + '\n', BackupVariantUrls: new Set([backupUrl]) });
        context.StreamInfosByUrl[backupUrl] = stream;
        stream.Urls.set(backupUrl, { Resolution: '1280x720', FrameRate: 30, Codecs: 'avc1.4d4028', Url: backupUrl });
        let inFlight = 0, overlapped = false, started = 0;
        const realFetch = async () => {
            started++;
            inFlight++;
            if (inFlight > 1) overlapped = true;
            await new Promise(resolve => setTimeout(resolve, 20));
            inFlight--;
            return new Response(clean(99 + started));
        };
        await Promise.all([
            context.processM3U8(backupUrl, clean(200), realFetch),
            context.processM3U8(backupUrl, clean(201), realFetch)
        ]);
        assert.equal(started, 2);
        assert.equal(overlapped, false, 'playlist processing interleaved');
        assert.equal(stream.BackupEncodings, null);
        assert.equal(stream.CleanPlaylistCount, 0);
    });

    test('synthetic resilience: ' + file + ' expires recovery segments before the thin-cache reload check', () => {
        const { context, messages } = harness(file);
        const stream = context.createStreamInfo('fixture', '');
        context.StreamInfos.fixture = stream;
        context.ActiveStreamInfo = stream;
        stream.RecoverySegments = [
            { extinf: '#EXTINF:2.000,live', url: 'https://fixture.invalid/cached-1.ts' },
            { extinf: '#EXTINF:2.000,live', url: 'https://fixture.invalid/cached-2.ts' },
            { extinf: '#EXTINF:2.000,live', url: 'https://fixture.invalid/cached-3.ts' }
        ];
        stream.RecoverySegmentsAt = Date.now() - 30001;
        context.EarlyReloadPollThreshold = 5;
        context.stripAdSegments(ads, false, stream);
        assert.equal(stream.RecoverySegments.length, 0);
        assert.equal(stream.EarlyReloadTriggered, true);
        assert.equal(messages.some(message => message.key === 'UboReloadPlayer' && message.kind === 'early'), true);
    });

    test('synthetic resilience: ' + file + ' keeps a channel session watermark after switching away and back', () => {
        const { context } = harness(file);
        const latestByChannel = Object.create(null);
        assert.equal(context.acceptStreamSession({ sessionId: 1, channelName: 'alpha' }, latestByChannel), true);
        assert.equal(context.acceptStreamSession({ sessionId: 2, channelName: 'beta' }, latestByChannel), true);
        assert.equal(context.acceptStreamSession({ sessionId: 1, channelName: 'alpha' }, latestByChannel), true);
        assert.equal(context.acceptStreamSession({ sessionId: 1, channelName: 'beta' }, latestByChannel), false);
        assert.equal(context.acceptStreamSession({ key: 'TASDiagnostic' }, latestByChannel), true);
    });

    test('synthetic resilience: ' + file + ' does not replay recovery segments older than 30s', () => {
        const { context } = harness(file);
        const stream = context.createStreamInfo('fixture', '');
        context.stripAdSegments(mixed, false, stream);
        assert.ok(stream.RecoverySegments.length > 0);
        assert.ok(stream.RecoverySegmentsAt > 0);
        const fresh = context.stripAdSegments(ads, false, stream);
        assert.ok(fresh.includes('live.ts'));
        stream.RecoverySegmentsAt = Date.now() - 30001;
        const stale = context.stripAdSegments(ads, false, stream);
        assert.equal(stale.includes('https://fixture.invalid/live.ts'), false);
        assert.equal(stream.RecoverySegments.length, 0);
    });

    test('synthetic resilience: ' + file + ' prunes backup URLs indexed outside Urls', () => {
        const { context } = harness(file);
        const current = register(context);
        const abandoned = context.createStreamInfo('old', '');
        abandoned.LastSeenAt = Date.now() - context.StreamInfoMaxAgeMs - 1;
        context.StreamInfos.old = abandoned;
        const audioUrl = 'https://fixture.invalid/audio.m3u8';
        context.StreamInfosByUrl[audioUrl] = abandoned;
        context.pruneStreamInfos();
        assert.equal(context.StreamInfos.old, undefined);
        assert.equal(context.StreamInfosByUrl[audioUrl], undefined);
        assert.equal(context.StreamInfos.fixture, current);
        assert.equal(context.StreamInfosByUrl[nativeUrl], current);
    });

    test('synthetic resilience: ' + file + ' treats backup membership as an exact URL lookup', async () => {
        const { context } = harness(file);
        const stream = register(context, {
            BackupEncodings: '#EXTM3U\n' + backupUrl + '\n' + backupUrl + '-extra\n',
            BackupVariantUrls: new Set([backupUrl])
        });
        const longerUrl = backupUrl + '-extra';
        stream.BackupEncodings = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\n' + longerUrl + '\n';
        stream.BackupVariantUrls = new Set([longerUrl]);
        stream.Urls.set(backupUrl, { Resolution: '1280x720', FrameRate: 30, Codecs: 'avc1.4d4028', Url: backupUrl });
        context.StreamInfosByUrl[backupUrl] = stream;
        const fetched = [];
        let tokens = 0;
        context.getAccessToken = async () => {
            tokens++;
            return new Response(JSON.stringify({
                data: { streamPlaybackAccessToken: { signature: 'fixture', value: 'fixture' } }
            }));
        };
        await context.processM3U8(backupUrl, ads, async url => {
            fetched.push(String(url));
            if (String(url) === nativeUrl) return new Response(ads);
            if (String(url) === longerUrl) return new Response(clean(100));
            if (String(url).startsWith('https://usher.ttvnw.net/')) {
                return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\n' + longerUrl + '\n');
            }
            return new Response(ads);
        });
        assert.ok(fetched.includes(longerUrl), 'a URL that is only a prefix of a backup variant skipped the cached backup fetch');
        assert.equal(tokens, 0, 'prefix match treated the native URL as a backup variant and searched again');
    });

    test('synthetic resilience: ' + file + ' counts only advancing clean polls toward ad end', async () => {
        const { context, messages } = harness(file);
        const stream = register(context, {
            BackupEncodings: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\n' + backupUrl + '\n',
            BackupVariantUrls: new Set([backupUrl])
        });
        context.StreamInfosByUrl[backupUrl] = stream;
        stream.Urls.set(backupUrl, { Resolution: '1280x720', FrameRate: 30, Codecs: 'avc1.4d4028', Url: backupUrl });
        const realFetch = async () => new Response(clean(100));
        await context.processM3U8(backupUrl, clean(200), realFetch);
        await context.processM3U8(backupUrl, clean(200), realFetch);
        assert.equal(stream.CleanPlaylistCount, 1);
        assert.equal(messages.some(message => message.key === 'UboReloadPlayer'), false);
        const advancedFetch = async () => new Response(clean(101));
        await context.processM3U8(backupUrl, clean(201), advancedFetch);
        assert.equal(stream.BackupEncodings, null);
        assert.equal(messages.some(message => message.key === 'UboReloadPlayer'), true);
    });

    test('synthetic resilience: ' + file + ' skips the no-live-segments reload during an all-ad preroll', async () => {
        const logs = [];
        const { context, messages } = harness(file, { console: { log: line => logs.push(String(line)), error() {} } });
        const stream = register(context, {
            BackupEncodings: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\n' + backupUrl + '\n',
            BackupVariantUrls: new Set([backupUrl])
        });
        context.StreamInfosByUrl[backupUrl] = stream;
        stream.Urls.set(backupUrl, { Resolution: '1280x720', FrameRate: 30, Codecs: 'avc1.4d4028', Url: backupUrl });
        const prerollAds = '#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",TYPE="PREROLL"\n#EXT-X-MEDIA-SEQUENCE:0\n'
            + '#EXTINF:2.000,ad\nhttps://fixture.invalid/preroll-ad-0.ts\n';
        const prerollNoLive = sequence => '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:' + sequence + '\n'
            + '#EXTINF:2.000,ad\nhttps://fixture.invalid/preroll-ad-' + sequence + '.ts\n';
        for (const type of context.OPT_BACKUP_PLAYER_TYPES) stream.BackupEncodingsStatus.set(type, type === 'embed' ? 1 : 0);
        stream.BackupSearchStartedAt = Date.now();
        context.getAccessToken = async () => { throw new Error('Unexpected backup search'); };
        await context.processM3U8(backupUrl, prerollAds, async () => new Response(prerollAds));
        assert.equal(stream.LastCleanNativeM3U8, null);
        assert.equal(stream.BackupEncodings !== null, true);
        assert.equal(messages.some(message => message.key === 'UboReloadPlayer'), false);
        await context.processM3U8(backupUrl, prerollAds, async () => new Response(prerollNoLive(0)));
        await context.processM3U8(backupUrl, prerollAds, async () => new Response(prerollNoLive(1)));
        assert.equal(logs.some(line => line.includes('Backup stream has no live segments')), false,
            'Backup stream has no live segments reload fired during an all-ad preroll');
        assert.equal(stream.BackupEncodings !== null, true);
        assert.equal(messages.some(message => message.key === 'UboReloadPlayer'), false);
    });

    test('synthetic resilience: ' + file + ' leaves the preroll guard when native ends with EXT-X-ENDLIST', async () => {
        const { context, messages } = harness(file);
        const stream = register(context, {
            BackupEncodings: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\n' + backupUrl + '\n',
            BackupVariantUrls: new Set([backupUrl])
        });
        context.StreamInfosByUrl[backupUrl] = stream;
        stream.Urls.set(backupUrl, { Resolution: '1280x720', FrameRate: 30, Codecs: 'avc1.4d4028', Url: backupUrl });
        const prerollAds = '#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",TYPE="PREROLL"\n#EXT-X-MEDIA-SEQUENCE:0\n'
            + '#EXTINF:2.000,ad\nhttps://fixture.invalid/preroll-ad-0.ts\n';
        const endedNative = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:2.000,ad\n'
            + 'https://fixture.invalid/ended-ad.ts\n#EXT-X-ENDLIST\n';
        for (const type of context.OPT_BACKUP_PLAYER_TYPES) stream.BackupEncodingsStatus.set(type, type === 'embed' ? 1 : 0);
        stream.BackupSearchStartedAt = Date.now();
        context.getAccessToken = async () => { throw new Error('Unexpected backup search'); };
        assert.equal(stream.LastCleanNativeM3U8, null);
        await context.processM3U8(backupUrl, prerollAds, async () => new Response(endedNative));
        assert.equal(stream.BackupEncodings, null,
            'ended native playlist stayed stuck behind the all-ad preroll guard');
        assert.equal(messages.some(message => message.key === 'UboReloadPlayer'), true);
    });

    test('synthetic resilience: ' + file + ' waits for a clean-playlist reload when native finishes a preroll', async () => {
        const logs = [];
        const { context, messages } = harness(file, { console: { log: line => logs.push(String(line)), error() {} } });
        const stream = register(context, {
            BackupEncodings: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\n' + backupUrl + '\n',
            BackupVariantUrls: new Set([backupUrl])
        });
        context.StreamInfosByUrl[backupUrl] = stream;
        stream.Urls.set(backupUrl, { Resolution: '1280x720', FrameRate: 30, Codecs: 'avc1.4d4028', Url: backupUrl });
        const prerollAds = '#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",TYPE="PREROLL"\n#EXT-X-MEDIA-SEQUENCE:0\n'
            + '#EXTINF:2.000,ad\nhttps://fixture.invalid/preroll-ad-0.ts\n';
        for (const type of context.OPT_BACKUP_PLAYER_TYPES) stream.BackupEncodingsStatus.set(type, type === 'embed' ? 1 : 0);
        stream.BackupSearchStartedAt = Date.now();
        context.getAccessToken = async () => { throw new Error('Unexpected backup search'); };
        assert.equal(stream.LastCleanNativeM3U8, null);
        await context.processM3U8(backupUrl, prerollAds, async () => new Response(clean(100)));
        assert.equal(logs.some(line => line.includes('Backup stream has no live segments')), false,
            'Backup stream has no live segments reload fired when native finished a preroll');
        assert.equal(stream.BackupEncodings !== null, true);
        assert.equal(messages.some(message => message.key === 'UboReloadPlayer'), false);
        await context.processM3U8(backupUrl, prerollAds, async () => new Response(clean(101)));
        assert.equal(stream.BackupEncodings, null);
        assert.equal(messages.some(message => message.key === 'UboReloadPlayer'), true);
        assert.equal(messages.some(message => message.key === 'UboPauseResumePlayer'), false);
    });

    test('synthetic resilience: ' + file + ' still forces a reload when a midroll backup has no live segments', async () => {
        const logs = [];
        const { context, messages } = harness(file, { console: { log: line => logs.push(String(line)), error() {} } });
        const stream = register(context);
        await context.processM3U8(nativeUrl, clean(99), async () => { throw new Error('Unexpected backup fetch'); });
        assert.ok(stream.LastCleanNativeM3U8);
        stream.BackupEncodings = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\n' + backupUrl + '\n';
        stream.BackupVariantUrls = new Set([backupUrl]);
        stream.Urls.set(backupUrl, { Resolution: '1280x720', FrameRate: 30, Codecs: 'avc1.4d4028', Url: backupUrl });
        context.StreamInfosByUrl[backupUrl] = stream;
        const staleBackup = '#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",TYPE="MIDROLL"\n#EXT-X-MEDIA-SEQUENCE:0\n'
            + '#EXTINF:2.000,ad\nhttps://fixture.invalid/stitched-ad.ts\n';
        await context.processM3U8(backupUrl, staleBackup, async () => new Response(clean(100)));
        assert.equal(logs.some(line => line.includes('Backup stream has no live segments')), true);
        assert.equal(stream.BackupEncodings, null);
        assert.equal(messages.some(message => message.key === 'UboReloadPlayer'), true);
    });

    test('synthetic resilience: ' + file + ' still passes the end of the stream when every backup is gone', async () => {
        const { context } = harness(file);
        const stream = context.createStreamInfo('fixture', '');
        const resolution = { Resolution: '1280x720', FrameRate: 30, Codecs: 'avc1.4d4028', Url: nativeUrl };
        context.getAccessToken = async (channel, type) => new Response(JSON.stringify({
            data: { streamPlaybackAccessToken: { signature: 'fixture', value: type } }
        }));
        const gone = async input => {
            const url = new URL(String(input));
            if (url.hostname === 'usher.ttvnw.net') {
                return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\nhttps://fixture.invalid/ended.m3u8\n');
            }
            return new Response('#EXTM3U\n#EXT-X-ENDLIST\n');
        };
        const ended = await context.onFoundAd(stream, ads, false, gone, nativeUrl, resolution);
        assert.equal(ended.includes('#EXT-X-ENDLIST'), true);
        const missing = harness(file).context;
        missing.getAccessToken = context.getAccessToken;
        const missingStream = missing.createStreamInfo('fixture', '');
        const notFound = await missing.onFoundAd(missingStream, ads, false, async () => new Response('', { status: 404 }), nativeUrl, resolution);
        assert.equal(notFound, ads);
    });

    test('synthetic resilience: ' + file + ' allowlists only the Twitch GQL endpoint for worker fetches', async () => {
        const calls = [];
        const { context } = harness(file, {
            window: { realFetch: async url => { calls.push(url); return new Response('{}'); } }
        });
        const allowed = await context.handleWorkerFetchRequest({ id: 'ok', url: 'https://gql.twitch.tv/gql', options: {} });
        assert.equal(allowed.status, 200);
        for (const url of [
            'https://usher.ttvnw.net/api/channel/hls/fixture.m3u8',
            'http://gql.twitch.tv/gql',
            'https://gql.twitch.tv/gql-extra',
            'https://user:password@gql.twitch.tv/gql',
            'https://attacker.example/gql.twitch.tv/gql'
        ]) {
            const blocked = await context.handleWorkerFetchRequest({ id: url, url, options: {} });
            assert.equal(blocked.error, 'Blocked worker fetch to a non-GQL URL', url);
        }
        assert.deepEqual(calls, ['https://gql.twitch.tv/gql']);
    });
}
