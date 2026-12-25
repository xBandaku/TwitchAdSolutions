// Ideas from the twitch-adblock topic review of 2026-12-24.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readScript, createScriptContext } = require('./scripts');

const vaftFiles = ['vaft/vaft.user.js', 'vaft/vaft-ublock-origin.js'];
const swapFiles = ['video-swap-new/video-swap-new.user.js', 'video-swap-new/video-swap-new-ublock-origin.js'];
const nativeUrl = 'https://fixture.invalid/native.m3u8';
const ad = '#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n';

function harness(file, bindings = {}) {
    const logs = [];
    const context = createScriptContext(readScript(file), {
        console: { log: line => logs.push(String(line)), error() {} }, URL, Request, Response, Headers,
        AbortController, DOMException, setTimeout, clearTimeout, postMessage() {}, ...bindings
    });
    return { context, logs };
}

function registerStream(context, values = {}) {
    const stream = Object.assign(context.createStreamInfo('fixture', '', ''), { IsShowingAd: true, HasConfirmedAdAttrs: true }, values);
    stream.Urls[nativeUrl] = { Resolution: '1920x1080', FrameRate: 60, Codecs: 'avc1.4d4028' };
    context.StreamInfosByUrl[nativeUrl] = stream;
    context.StreamInfos.fixture = stream;
    context.ActiveStreamInfo = stream;
    return stream;
}

function backups(context, mediaFor) {
    const tokens = [];
    context.getAccessToken = async (channel, type) => {
        tokens.push(type);
        return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { signature: 'fixture', value: type } } }));
    };
    const realFetch = async input => {
        const url = new URL(String(input));
        return new Response(url.hostname === 'usher.ttvnw.net'
            ? '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,FRAME-RATE=60,CODECS="avc1.4d4028"\nhttps://fixture.invalid/' + encodeURIComponent(url.searchParams.get('token')) + '.m3u8\n'
            : mediaFor(decodeURIComponent(url.pathname.slice(1, -'.m3u8'.length))));
    };
    return { tokens, realFetch };
}

// Live segments numbered live.. with media numbers from media; dates end at end.
const playlist = ({ media, live, end, marker = '', tail = '' }) => '#EXTM3U\n' + marker + '#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:' + media + '\n'
    + (live === undefined ? '' : '#EXT-X-TWITCH-LIVE-SEQUENCE:' + live + '\n')
    + [2, 1, 0].map(back => '#EXT-X-PROGRAM-DATE-TIME:' + new Date(end - back * 2000).toISOString() + '\n#EXTINF:2.000,live\nhttps://fixture.invalid/seg-' + (media + 2 - back) + '.ts\n').join('') + tail;

for (const file of vaftFiles) {
    test('synthetic resilience: ' + file + ' keeps the live segment numbers through a switch between backups', async () => {
        const end = Date.parse('2026-12-24T21:00:00Z');
        const { context, logs } = harness(file);
        context.ExtraBackupTypes = false;
        const stream = registerStream(context);
        let clearType = 'site', live = 500;
        // The second backup had three ads before, so its dates run 2.3s behind for the same segments.
        const { realFetch } = backups(context, type => type !== clearType ? playlist({ media: 0, end, marker: ad })
            : playlist({ media: type === 'site' ? 5000 + live - 500 : 9000 + live - 500, live, end: end + (live - 500) * 2000 - (type === 'site' ? 0 : 2300) }));
        const poll = async () => Number((await context.processM3U8(nativeUrl, playlist({ media: 100 + live - 500, live, end: end + (live - 500) * 2000, marker: ad }), realFetch)).match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)[1]);
        assert.equal(await poll(), 100);
        live = 501;
        assert.equal(await poll(), 101);
        live = 502;
        clearType = 'site-IOS';
        assert.equal(await poll(), 102);
        assert.equal(stream.ActiveBackupPlayerType, 'site-IOS');
        live = 503;
        clearType = 'popout';
        assert.equal(await poll(), 103, 'a third backup continues the numbers too');
        assert.ok(logs.some(line => line.includes('last backup 102..104')), 'the log shows the numbers the player got');
    });

    test('synthetic resilience: ' + file + ' skips a backup that has already ended', async () => {
        const end = Date.parse('2026-12-24T21:00:00Z');
        const { context, logs } = harness(file);
        const stream = registerStream(context);
        const { realFetch } = backups(context, type => playlist({ media: 5000, live: 500, end, tail: type === 'site' ? '#EXT-X-ENDLIST\n' : '' }));
        const result = await context.processM3U8(nativeUrl, playlist({ media: 100, live: 500, end, marker: ad }), realFetch);
        assert.ok(!result.includes('#EXT-X-ENDLIST'));
        assert.equal(stream.ActiveBackupPlayerType, 'site-IOS');
        assert.equal(stream.BackupEncodingsM3U8Cache.site, null, 'the ended session is not reused');
        assert.equal(logs.filter(line => line.includes('No valid backup media playlist for site (ended playlist)')).length, 1);
    });

    test('synthetic resilience: ' + file + ' logs once when Twitch loads stream playlists on the page', async () => {
        const window = { fetch: async () => new Response('') };
        const { context, logs } = harness(file, { window, document: { location: new URL('https://www.twitch.tv/fixture') }, loggedCsaiTypes: new Set(),
            csaiRequestCounts: {}, localStorage: { getItem: () => null } });
        context.hookFetch();
        const load = async (url, times) => { for (let i = 0; i < times; i++) await window.fetch(url); };
        const warnings = () => logs.filter(line => line.includes('new web player')).length;
        await load('https://usher.ttvnw.net/api/v2/channel/hls/fixture.m3u8?token=x', 5);
        await load('https://fixture.cloudfront.net/chunked/index-dvr.m3u8', 5);
        await load('https://gql.twitch.tv/gql?next=https://a.ttvnw.net/x.m3u8', 5);
        assert.equal(warnings(), 0, 'masters, replay files and other requests do not count');
        await load('https://euc11.playlist.ttvnw.net/v1/playlist/fixture.m3u8', 2);
        assert.equal(warnings(), 0, 'a prefetch is not the player');
        await load('https://euc11.playlist.ttvnw.net/v1/playlist/fixture.m3u8', 5);
        assert.equal(warnings(), 1);
    });

    test('synthetic resilience: ' + file + ' keeps one backup session open between breaks when asked to', async () => {
        const end = Date.parse('2026-12-24T21:00:00Z');
        const native = playlist({ media: 100, live: 500, end }), midroll = playlist({ media: 101, live: 501, end: end + 2000, marker: ad });
        const settle = () => new Promise(resolve => setImmediate(resolve));
        const start = (enabled, mediaFor) => {
            const clock = { now: 1000000 };
            const { context, logs } = harness(file, { Date: class extends Date { static now() { return clock.now; } } });
            context.OpenBackupEarly = enabled;
            const stream = registerStream(context, { IsShowingAd: false, PinnedBackupPlayerType: 'popout' });
            const { tokens, realFetch } = backups(context, mediaFor);
            const poll = async (text, advance = 2000) => {
                const result = await context.processM3U8(nativeUrl, text, realFetch);
                await settle(); await settle();
                clock.now += advance;
                return result;
            };
            return { context, logs, stream, tokens, poll };
        };
        const reads = {};
        const clean = type => { reads[type] = (reads[type] || 0) + 1; return playlist({ media: 5000, live: 500, end }); };

        const off = start(false, clean);
        for (let i = 0; i < 5; i++) await off.poll(native);
        assert.deepEqual(off.tokens, [], 'off by default: no request outside a break');

        const on = start(true, clean);
        reads.site = 0;
        for (let i = 0; i < 6; i++) await on.poll(native);
        assert.deepEqual(on.tokens, ['site'], 'one session, however often native is polled');
        assert.equal(reads.site, 2, 'read once every 6 seconds');
        assert.equal(on.stream.EarlyBackupType, 'site');
        await on.poll(midroll);
        assert.deepEqual(on.tokens, ['site'], 'the break needs no new session');
        assert.equal(on.stream.ActiveBackupPlayerType, 'site', 'it goes before the pinned type');

        // A session that carries ads itself, or fails, is not preferred and is replaced only after a minute.
        for (const [name, media, opened] of [['ads', playlist({ media: 5000, end, marker: ad }), 2], ['ended', playlist({ media: 5000, end, tail: '#EXT-X-ENDLIST\n' }), 3]]) {
            const bad = start(true, () => media);
            for (let i = 0; i < 29; i++) await bad.poll(native);
            assert.equal(bad.stream.EarlyBackupType, null, name);
            assert.equal(bad.tokens.length, 1, name + ': not asked again within a minute');
            for (let i = 0; i < 35; i++) await bad.poll(native);
            assert.equal(bad.tokens.length, opened, name + ': sessions opened in 128 seconds');
        }

        // A read that is still running when a break starts must not touch the session the break opened.
        const late = start(true, clean);
        let answer;
        const getAccessToken = late.context.getAccessToken;
        late.context.getAccessToken = () => new Promise(resolve => { answer = resolve; });
        await late.poll(native);
        late.context.getAccessToken = getAccessToken;
        await late.poll(midroll);
        const session = late.stream.BackupEncodingsM3U8Cache.popout;
        assert.ok(session);
        answer(new Response('', { status: 500 }));
        await settle();
        assert.equal(late.stream.BackupEncodingsM3U8Cache.popout, session);
        assert.equal(late.stream.EarlyBackupBusy, false);
        assert.ok(!late.logs.some(line => line.includes('Early backup dropped')));
    });

    test('synthetic resilience: ' + file + ' passes the end of the stream on when no backup plays', async () => {
        const end = Date.parse('2026-12-24T21:00:00Z');
        const { context } = harness(file);
        const { realFetch } = backups(context, type => type === 'site' ? playlist({ media: 5000, end, tail: '#EXT-X-ENDLIST\n' }) : '');
        const gone = async input => String(input).includes(encodeURIComponent('site')) ? realFetch(input) : new Response('', { status: 404 });
        registerStream(context);
        const result = await context.processM3U8(nativeUrl, playlist({ media: 100, end, marker: ad }), gone);
        assert.ok(result.includes('#EXT-X-ENDLIST'));
        // One type that still plays, even with ads, means that the stream is on.
        const other = harness(file).context;
        registerStream(other);
        const mixed = backups(other, type => playlist({ media: 5000, end, ...(type === 'site' ? { tail: '#EXT-X-ENDLIST\n' } : { marker: ad }) }));
        const stillOn = await other.processM3U8(nativeUrl, playlist({ media: 100, end, marker: ad }), mixed.realFetch);
        assert.ok(!stillOn.includes('#EXT-X-ENDLIST'));
    });
}

for (const file of swapFiles) {
    test('synthetic resilience: ' + file + ' skips a backup that has already ended', async () => {
        const { context } = harness(file);
        const resolution = { Resolution: '1920x1080', FrameRate: 60, Codecs: 'avc1.4d4028', Url: nativeUrl };
        const stream = context.createStreamInfo('fixture', '', '');
        const end = Date.parse('2026-12-24T21:00:00Z');
        const { tokens, realFetch } = backups(context, type => playlist({ media: 5000, end, tail: type === context.OPT_BACKUP_PLAYER_TYPES[0] ? '#EXT-X-ENDLIST\n' : '' }));
        const native = playlist({ media: 100, end, marker: ad });
        const result = await context.onFoundAd(stream, native, false, realFetch, nativeUrl, resolution);
        assert.ok(!result.includes('#EXT-X-ENDLIST'));
        assert.equal(tokens.length, 2, 'the next type is tried');
    });

    test('synthetic resilience: ' + file + ' has a clean backup left when popout, mobile_web and embed carry ads', async () => {
        const { context } = harness(file);
        const resolution = { Resolution: '1920x1080', FrameRate: 60, Codecs: 'avc1.4d4028', Url: nativeUrl };
        const end = Date.parse('2026-12-24T21:00:00Z');
        const { realFetch } = backups(context, type => playlist({ media: 5000, end, marker: ['popout', 'mobile_web', 'embed'].includes(type) ? ad : '' }));
        const native = playlist({ media: 100, end, marker: ad });
        const result = await context.onFoundAd(context.createStreamInfo('fixture', '', ''), native, false, realFetch, nativeUrl, resolution);
        assert.equal(context.hasAdTags(result), false);
    });

    test('synthetic resilience: ' + file + ' leaves a backup that turned to ads, and tries the types again when all did', async () => {
        const { context } = harness(file);
        const resolution = { Resolution: '1920x1080', FrameRate: 60, Codecs: 'avc1.4d4028', Url: nativeUrl };
        const end = Date.parse('2026-12-24T21:00:00Z');
        let clean = ['popout'];
        const { tokens, realFetch } = backups(context, type => playlist({ media: 5000, end, marker: clean.includes(type) ? '' : ad }));
        const native = playlist({ media: 100, end, marker: ad });
        const stream = context.createStreamInfo('fixture', '', '');
        // The player stays on the native URL, as it does while a reload is on cooldown.
        const poll = async () => !context.hasAdTags(await context.onFoundAd(stream, native, false, realFetch, nativeUrl, resolution));
        assert.equal(await poll(), true);
        clean = ['channel_home_live'];
        assert.equal(await poll(), true, 'the next clean type replaces the first one');
        clean = [];
        assert.equal(await poll(), false);
        const searched = tokens.length;
        clean = ['popout'];
        assert.equal(await poll(), false, 'a new round waits');
        assert.equal(tokens.length, searched);
        stream.BackupSearchStartedAt -= 10000;
        assert.equal(await poll(), true, 'a new session of the first type is clean');
    });

    test('synthetic resilience: ' + file + ' passes the end of the stream on when no backup plays', async () => {
        const end = Date.parse('2026-12-24T21:00:00Z');
        const { context } = harness(file);
        const { realFetch } = backups(context, type => type === context.OPT_BACKUP_PLAYER_TYPES[0] ? playlist({ media: 5000, end, tail: '#EXT-X-ENDLIST\n' }) : '');
        const gone = async input => String(input).includes(encodeURIComponent(context.OPT_BACKUP_PLAYER_TYPES[0])) ? realFetch(input) : new Response('', { status: 404 });
        const resolution = { Resolution: '1920x1080', FrameRate: 60, Codecs: 'avc1.4d4028', Url: nativeUrl };
        const native = playlist({ media: 100, end, marker: ad });
        const result = await context.onFoundAd(context.createStreamInfo('fixture', '', ''), native, false, gone, nativeUrl, resolution);
        assert.ok(result.includes('#EXT-X-ENDLIST'));
        // One type that still plays, even with ads, means that the stream is on.

        // The same when the backup that was playing ends, whether or not other types are left to try.
        for (const triedAll of [false, true]) {
            const later = harness(file).context;
            const stream = later.createStreamInfo('fixture', '', '');
            const [first, ...others] = later.OPT_BACKUP_PLAYER_TYPES;
            let ended = false;
            const playing = backups(later, () => playlist({ media: 5000, end, tail: ended ? '#EXT-X-ENDLIST\n' : '' }));
            const poll = realFetch => later.onFoundAd(stream, native, false, realFetch, nativeUrl, resolution);
            assert.ok(!(await poll(playing.realFetch)).includes('#EXT-X-ENDLIST'));
            assert.deepEqual([...stream.BackupEncodingsStatus.keys()], [first]);
            if (triedAll) others.forEach(type => stream.BackupEncodingsStatus.set(type, 0));
            ended = true;
            assert.ok((await poll(async input => String(input).includes('usher') ? new Response('', { status: 404 }) : playing.realFetch(input))).includes('#EXT-X-ENDLIST'));
        }
        const other = harness(file).context;
        const mixed = backups(other, type => playlist({ media: 5000, end, ...(type === other.OPT_BACKUP_PLAYER_TYPES[0] ? { tail: '#EXT-X-ENDLIST\n' } : { marker: ad }) }));
        const stillOn = await other.onFoundAd(other.createStreamInfo('fixture', '', ''), native, false, mixed.realFetch, nativeUrl, resolution);
        assert.ok(!stillOn.includes('#EXT-X-ENDLIST'));
    });
}
