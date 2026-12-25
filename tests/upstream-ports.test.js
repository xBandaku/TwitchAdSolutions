// Fixes ported from ryanbr/TwitchAdSolutions and Helli24/TwitchAdSolutions (review of 2026-12-21).
const test = require('node:test');
const assert = require('node:assert/strict');
const { readScript, createScriptContext, serializedWorker, scriptNodes } = require('./scripts');

const vaftFiles = ['vaft/vaft.user.js', 'vaft/vaft-ublock-origin.js'];
const swapFiles = ['video-swap-new/video-swap-new.user.js', 'video-swap-new/video-swap-new-ublock-origin.js'];
const allFiles = [...vaftFiles, ...swapFiles, 'strip/strip.user.js'];

const clean = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:100\n#EXTINF:2.000,live\nhttps://fixture.invalid/live.ts\n';
const markedLive = clean.replace('#EXT-X-TARGETDURATION', '#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n#EXT-X-TARGETDURATION');
const midroll = markedLive.replace('CLASS="twitch-stitched-ad"', 'CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"');
const nativeUrl = 'https://fixture.invalid/native.m3u8';

function harness(file, bindings = {}) {
    const messages = [], logs = [];
    const context = createScriptContext(readScript(file), {
        console: { log: line => logs.push(String(line)), error() {} }, URL, Request, Response, Headers, Blob,
        AbortController, DOMException, Uint8Array, atob, setTimeout, clearTimeout,
        postMessage: message => messages.push(message), ...bindings
    });
    return { context, messages, logs };
}

function registerStream(context, { codecs = 'avc1.4d4028', usherParams = '', ...values } = {}) {
    const stream = Object.assign(context.createStreamInfo('fixture', '', usherParams), values);
    stream.Urls[nativeUrl] = { Resolution: '1920x1080', FrameRate: 60, Codecs: codecs };
    context.StreamInfosByUrl[nativeUrl] = stream;
    context.StreamInfos.fixture = stream;
    context.ActiveStreamInfo = stream;
    return stream;
}

const token = value => new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { signature: 'fixture', value } } }));

// Serves one master per backup type; mediaFor gives the media playlist of a type.
function backups(context, mediaFor) {
    const requests = [], ushers = [];
    context.getAccessToken = async (channel, type, timeout, signedOut) => {
        requests.push({ type, signedOut });
        return token(type);
    };
    const realFetch = async input => {
        const url = new URL(String(input));
        if (url.hostname === 'usher.ttvnw.net') {
            ushers.push(url);
            return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,FRAME-RATE=60,CODECS="avc1.4d4028"\nhttps://fixture.invalid/'
                + encodeURIComponent(url.searchParams.get('token')) + '.m3u8\n');
        }
        return new Response(mediaFor(decodeURIComponent(url.pathname.slice(1, -'.m3u8'.length))));
    };
    return { requests, ushers, realFetch };
}

for (const file of allFiles) {
    test('synthetic resilience: ' + file + ' fails replay ad requests and leaves live pages alone (ryanbr#265)', async () => {
        const calls = [];
        const window = { fetch: async url => { calls.push(String(url)); return new Response('{}'); } };
        const storage = new Map();
        const document = { location: null };
        const { context } = harness(file, { window, document, loggedCsaiTypes: new Set(), csaiRequestCounts: {}, playerBufferState: {},
            localStorage: { getItem: key => storage.get(key) ?? null } });
        context.postTwitchWorkerMessage = () => {};
        context.countCsaiRequest = () => {};
        context.hookFetch();
        const ad = 'https://edge.ads.twitch.tv/ads?bp=preroll', amazon = 'https://aax-eu.amazon-adsystem.com/e/dtb/bid';
        const request = async (page, url) => {
            document.location = new URL(page);
            calls.length = 0;
            const result = await window.fetch(url).then(() => 'sent', error => error.name + ': ' + error.message);
            assert.equal(calls.length, result === 'sent' ? 1 : 0);
            return result;
        };
        for (const page of ['https://www.twitch.tv/videos/123', 'https://www.twitch.tv/fixture/v/123', 'https://player.twitch.tv/?video=v123&parent=fixture.invalid']) {
            for (const url of [ad, amazon]) assert.equal(await request(page, url), 'TypeError: Failed to fetch', page + ' ' + url);
            assert.equal(await request(page, 'https://gql.twitch.tv/gql'), 'sent', 'other requests on a replay page');
            assert.equal(await request(page, 'https://edge.ads.twitch.tv.fixture.invalid/ads'), 'sent', 'a lookalike host');
        }
        for (const page of ['https://www.twitch.tv/fixture', 'https://www.twitch.tv/fixture/videos', 'https://player.twitch.tv/?channel=fixture']) {
            assert.equal(await request(page, ad), 'sent', page);
        }
        storage.set('twitchAdSolutions_disableVodAdBlock', 'true');
        assert.equal(await request('https://www.twitch.tv/videos/123', ad), 'sent', 'opt-out');
    });

    test('synthetic resilience: ' + file + ' redirects replay ad XHRs to a host that never resolves (ryanbr#265)', () => {
        const source = readScript(file);
        const node = scriptNodes(source).find(node => node.type === 'AssignmentExpression'
            && source.slice(node.left.start, node.left.end) === 'XMLHttpRequest.prototype.open');
        const opened = [];
        const document = { location: new URL('https://www.twitch.tv/videos/123') };
        const { context } = harness(file, { document, loggedCsaiTypes: new Set(), localStorage: { getItem: () => null },
            XMLHttpRequest: class {}, realXHROpen(method, url) { opened.push(String(url)); } });
        context.countCsaiRequest = () => {};
        const open = require('node:vm').runInContext('(' + source.slice(node.right.start, node.right.end) + ')', context);
        open.call({}, 'GET', 'https://edge.ads.twitch.tv/ads');
        open.call({}, 'GET', 'https://gql.twitch.tv/gql');
        document.location = new URL('https://www.twitch.tv/fixture');
        open.call({}, 'GET', 'https://edge.ads.twitch.tv/ads');
        assert.deepEqual(opened, ['https://blocked-vod-ad.invalid/', 'https://gql.twitch.tv/gql', 'https://edge.ads.twitch.tv/ads']);
    });

    test('synthetic resilience: ' + file + ' keeps the worker script intact for a blob URL with a backslash or line break', () => {
        const twitchBlobUrl = 'blob:https://www.twitch.tv/fix\\ture\n\'"';
        const worker = serializedWorker(readScript(file), { twitchBlobUrl });
        const call = scriptNodes(worker).find(node => node.type === 'CallExpression' && node.callee.name === 'getWasmWorkerJs'
            && node.arguments[0].type === 'Literal');
        assert.equal(call.arguments[0].value, twitchBlobUrl);
    });
}

for (const file of vaftFiles) {
    test('synthetic resilience: ' + file + ' leaves a replay playlist with ad markers alone (Helli24#65)', async () => {
        const { context, messages } = harness(file);
        for (const url of ['https://fixture.invalid/v1/vod/token.m3u8', 'https://fixture.invalid/folder/chunked/index-dvr.m3u8']) {
            assert.equal(await context.processM3U8(url, markedLive, null), markedLive);
        }
        assert.equal(messages.length, 0, 'no player reload for a replay');
        await context.processM3U8('https://fixture.invalid/unregistered.m3u8', markedLive, null);
        assert.equal(messages.length, 1, 'an untracked live playlist still reloads');
    });

    test('synthetic resilience: ' + file + ' plays the plain files of a replay with ad-stitched playlists (Helli24#67)', async () => {
        const variant = (id, extra, url) => '#EXT-X-STREAM-INF:BANDWIDTH=1,STABLE-VARIANT-ID="' + id + '"' + extra + '\n' + url + '\n';
        const stitched = id => 'https://euc1.playlist.ttvnw.net/v1/vod/' + id + '.m3u8';
        const master = '#EXTM3U\n' + variant('1080p60', ',IVS-VARIANT-SOURCE="source"', stitched('a')) + variant('720p60', '', stitched('b')) + variant('160p30', '', stitched('c'));
        const plain = '#EXTM3U\n#EXTINF:10.0,\n0.ts\n#EXT-X-ENDLIST\n';
        const base = 'https://cdn.fixture.invalid/folder_123';
        const run = async ({ url = 'https://usher.ttvnw.net/vod/v2/123.m3u8?token=x', body = master, files = ['chunked', '720p60'], preview = base + '/storyboards/123-info.json', option = true }) => {
            const fetched = [], queries = [];
            const { context, logs } = harness(file, { fetch: async input => {
                fetched.push(String(input));
                if (String(input) === url) return new Response(body);
                return files.some(name => String(input) === base + '/' + name + '/index-dvr.m3u8') ? new Response(plain) : new Response('', { status: 403 });
            } });
            context.gqlRequest = async query => { queries.push(query.query); return new Response(JSON.stringify({ data: { video: { seekPreviewsURL: preview } } })); };
            context.ReplayDvrPlaylists = option;
            context.hookWorkerFetch();
            const text = await (await context.fetch(url)).text();
            await context.fetch(url);
            return { text, fetched, queries, logs };
        };
        const swapped = await run({});
        assert.equal(swapped.text, '#EXTM3U\n' + variant('1080p60', ',IVS-VARIANT-SOURCE="source"', base + '/chunked/index-dvr.m3u8') + variant('720p60', '', base + '/720p60/index-dvr.m3u8'),
            'the source is found under chunked, and the quality without a plain file is dropped');
        assert.deepEqual(swapped.queries, ['query { video(id: "123") { seekPreviewsURL } }'], 'one lookup per replay');
        const missing = await run({ files: [] });
        assert.equal(missing.text, master);
        assert.ok(missing.logs.some(line => line.includes('ads in this replay are not blocked')));
        assert.equal((await run({ preview: null })).text, master);
        const plainMaster = '#EXTM3U\n' + variant('720p60', '', base + '/720p60/index-dvr.m3u8');
        const untouched = await run({ body: plainMaster });
        assert.equal(untouched.text, plainMaster);
        assert.equal(untouched.queries.length, 0, 'a replay without stitched playlists costs no request');
        assert.equal((await run({ option: false })).queries.length, 0, 'opt-out');
        assert.equal((await run({ url: 'https://fixture.invalid/vod/123.m3u8' })).queries.length, 0, 'only usher replay masters');
    });

    test('synthetic resilience: ' + file + ' falls back to signed-in backups when signed-out tokens are refused', async () => {
        for (const refusal of ['no token', 'usher 403', 'usher 500']) {
            const { context, logs } = harness(file);
            context.AuthorizationHeader = undefined;
            const stream = registerStream(context, { IsShowingAd: true, HasConfirmedAdAttrs: true });
            const { requests, realFetch } = backups(context, () => clean);
            const fixtureToken = context.getAccessToken;
            context.getAccessToken = async (channel, type, timeout, signedOut) => {
                const response = await fixtureToken(channel, type, timeout, signedOut);
                return refusal === 'no token' && signedOut ? new Response('{"data":{"streamPlaybackAccessToken":null}}') : response;
            };
            const poll = () => context.processM3U8(nativeUrl, markedLive, async input => {
                const refused = new URL(input).hostname === 'usher.ttvnw.net' && refusal.startsWith('usher') && requests.at(-1).signedOut;
                return refused ? new Response('', { status: Number(refusal.split(' ')[1]) }) : realFetch(input);
            });
            await poll();
            assert.equal(stream.ActiveBackupPlayerType, null);
            const permanent = refusal !== 'usher 500';
            assert.equal(stream.SignedInBackupFallback, permanent, refusal);
            if (!permanent) continue;
            assert.ok(logs.some(line => line.includes('retrying backups signed in')));
            requests.length = 0;
            await poll();
            assert.deepEqual(requests, [{ type: 'site', signedOut: false }], 'the first type is retried at once, signed in');
            assert.equal(stream.ActiveBackupPlayerType, 'site');
        }
    });

    test('synthetic resilience: ' + file + ' uses a backup marked live after its ad', async () => {
        const at = seconds => new Date(Date.parse('2026-12-09T18:00:00Z') + seconds * 1000).toISOString();
        const backup = liveCount => '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:0\n'
            + '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="' + at(0) + '",DURATION=30.000\n'
            + '#EXT-X-DATERANGE:ID="source-1",CLASS="twitch-stream-source",START-DATE="' + at(30) + '",STREAM-SOURCE="live"\n'
            + '#EXTINF:2.000,Amazon\nhttps://fixture.invalid/held-ad.ts\n'
            + Array.from({ length: liveCount }, (_, i) => '#EXTINF:2.000,live\nhttps://fixture.invalid/live-' + i + '.ts\n').join('');
        for (const [liveCount, enabled, usable] of [[2, true, true], [1, true, false], [2, false, false]]) {
            const { context } = harness(file);
            context.LiveMarkerBreakEnd = enabled;
            const stream = registerStream(context, { IsShowingAd: true, HasConfirmedAdAttrs: true });
            const { realFetch } = backups(context, type => type === 'site-IOS' ? backup(liveCount) : markedLive);
            const result = await context.processM3U8(nativeUrl, markedLive, realFetch);
            assert.equal(stream.ActiveBackupPlayerType === 'site-IOS' && stream.ActiveBackupWasClean, usable, liveCount + ' live segments, ' + enabled);
            assert.equal(stream.AllBackupsAdLaden, !usable);
            if (usable) {
                assert.ok(result.includes('live-1.ts'));
                assert.ok(context.AdSegmentCache.has('https://fixture.invalid/held-ad.ts'), 'its ad segment is blanked');
            }
        }
    });

    test('synthetic resilience: ' + file + ' tries the mini player first in a signed-in preroll', async () => {
        for (const [name, authorization, native, settings, first] of [
            ['preroll', 'OAuth fixture', markedLive, {}, 'picture-by-picture+login'],
            ['preroll with signed-in backups', 'OAuth fixture', markedLive, { BackupTokensSignedOut: false }, 'picture-by-picture'],
            ['midroll', 'OAuth fixture', midroll, {}, 'site'],
            ['logged out', 'undefined', markedLive, {}, 'site'],
            ['extra types off', 'OAuth fixture', markedLive, { ExtraBackupTypes: false }, 'site'],
            ['360p off', 'OAuth fixture', markedLive, { PreferLowQualityBackup: false }, 'site']
        ]) {
            const { context } = harness(file);
            Object.assign(context, { AuthorizationHeader: authorization }, settings);
            const stream = registerStream(context, { IsShowingAd: true, HasConfirmedAdAttrs: true });
            const { requests, realFetch } = backups(context, () => clean);
            await context.processM3U8(nativeUrl, native, realFetch);
            assert.deepEqual(requests.map(request => request.type), [first], name);
            assert.equal(stream.ActiveBackupPlayerType, first, name);
        }
        const { context } = harness(file);
        context.AuthorizationHeader = 'OAuth fixture';
        registerStream(context, { IsShowingAd: true, HasConfirmedAdAttrs: true, PinnedBackupPlayerType: 'popout' });
        const { requests, realFetch } = backups(context, () => clean);
        await context.processM3U8(nativeUrl, markedLive, realFetch);
        assert.deepEqual(requests.map(request => request.type), ['popout'], 'a pinned type goes first');
    });

    test('synthetic resilience: ' + file + ' tries the Android and mini-player backups before 360p', async () => {
        for (const [authorization, signedOut, option, extra] of [
            ['OAuth fixture', true, true, ['site-android+login', 'picture-by-picture+login']],
            ['undefined', true, true, ['site-android', 'picture-by-picture']],
            [undefined, true, true, ['site-android', 'picture-by-picture']],
            ['OAuth fixture', false, true, ['site-android', 'picture-by-picture']],
            ['OAuth fixture', true, false, []]
        ]) {
            const { context } = harness(file);
            Object.assign(context, { AuthorizationHeader: authorization, BackupTokensSignedOut: signedOut, ExtraBackupTypes: option });
            const stream = registerStream(context, { IsShowingAd: true, HasConfirmedAdAttrs: true });
            const { requests, realFetch } = backups(context, () => markedLive);
            await context.processM3U8(nativeUrl, midroll, realFetch);
            assert.deepEqual(requests.slice(7).map(request => request.type), [...extra, 'autoplay']);
            assert.ok(requests.every(request => request.signedOut === (signedOut && !request.type.endsWith('+login'))));
            assert.equal(stream.AllBackupsAdLaden, true);
        }
        for (const type of ['site-android+login', 'picture-by-picture+login']) {
            const { context } = harness(file);
            context.AuthorizationHeader = 'OAuth fixture';
            const stream = registerStream(context, { IsShowingAd: true, HasConfirmedAdAttrs: true });
            const { ushers, realFetch } = backups(context, name => name === type ? clean : markedLive);
            await context.processM3U8(nativeUrl, midroll, realFetch);
            assert.equal(stream.ActiveBackupPlayerType, type);
            assert.equal(stream.PinnedBackupPlayerType, type.startsWith('site') ? type : null, 'the 360p mini player is never pinned');
            assert.equal(ushers.at(-1).searchParams.get('player_type'), type.startsWith('site') ? 'site' : null);
        }
        const { context, messages } = harness(file, { pendingFetchRequests: new Map() });
        for (const candidate of ['site-android+login', 'picture-by-picture+login']) context.getAccessToken('fixture', candidate, 1, false).catch(() => {});
        assert.deepEqual(messages.map(message => JSON.parse(message.value.options.body).variables).map(v => v.playerType + '/' + v.platform),
            ['site/android', 'picture-by-picture/web']);
    });

    test('synthetic resilience: ' + file + ' aligns a switch between backups to the numbering the player got', async () => {
        const newest = Date.parse('2026-12-09T18:00:00Z');
        const playlist = (sequence, end, marker = '', first = 2) => '#EXTM3U\n' + marker + '#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:' + sequence + '\n'
            + [2, 1, 0].map(back => '#EXT-X-PROGRAM-DATE-TIME:' + new Date(end - back * 2000).toISOString() + '\n#EXTINF:' + (back === 2 ? first : 2) + '.000,live\nhttps://fixture.invalid/seg-' + (sequence + 2 - back) + '.ts\n').join('');
        const ad = '#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n';
        const { context } = harness(file);
        context.ExtraBackupTypes = false;
        const stream = registerStream(context, { IsShowingAd: true, HasConfirmedAdAttrs: true });
        let clearType = 'site', end = newest;
        const { realFetch } = backups(context, type => type === clearType ? playlist(type === 'site' ? 5000 : 9000, end) : playlist(0, end, ad));
        const sequence = async native => Number((await context.processM3U8(nativeUrl, native, realFetch)).match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)[1]);
        assert.equal(await sequence(playlist(100, newest, ad)), 100, 'the first backup follows native');
        clearType = 'site-IOS';
        end = newest + 4020;
        // Native has counted 2 short ad segments more than the 4s of video that passed.
        assert.equal(await sequence(playlist(104, end, ad)), 102, '4s later is 2 segments on for the player');
        assert.equal(stream.ActiveBackupPlayerType, 'site-IOS');
        assert.equal(context.getBackupSequenceOffset(playlist(100, newest), playlist(100, newest - 4000, '', 0.5)).backup.duration, 2, 'a short first segment is not the segment length');
    });

    test('synthetic resilience: ' + file + ' renumbers a backup reopened after its session carried ads too long (#117)', async () => {
        const start = Date.parse('2026-12-25T13:50:00Z');
        let now = start;
        const { context } = harness(file, { Date: class extends Date { static now() { return now; } }, fetch: async () => new Response('') });
        context.ExtraBackupTypes = false;
        const stream = registerStream(context, { IsShowingAd: true, HasConfirmedAdAttrs: true });
        const playlist = (newest, title) => '#EXTM3U\n' + (title === 'live' ? '' : '#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n') + '#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:' + (newest - 2) + '\n'
            + [2, 1, 0].map(back => '#EXT-X-PROGRAM-DATE-TIME:' + new Date(now - back * 2000).toISOString() + '\n#EXTINF:2.000,' + title + '\nhttps://fixture.invalid/' + title + '-' + (newest - back) + '.ts\n').join('');
        const elapsed = () => (now - start) / 2000;
        // The first session of a type is numbered like native; one opened during the ad starts near 0, as in the report.
        const opened = {};
        let clearType = 'site';
        const { requests, realFetch } = backups(context, session => {
            const [type, openedAt] = session.split('@');
            return playlist(type === 'site' && openedAt === '0' ? 6100 + elapsed() : 2 + elapsed() - Number(openedAt), type === clearType ? 'live' : 'Amazon');
        });
        context.getAccessToken = async (channel, type) => {
            requests.push({ type });
            opened[type] = (opened[type] || 0) + 1;
            return token(type + '@' + elapsed());
        };
        const newest = async () => {
            const served = await context.processM3U8(nativeUrl, playlist(6100 + elapsed(), 'Amazon'), realFetch);
            return Number(served.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)[1]) + 2;
        };
        assert.equal(await newest(), 6100);
        clearType = null;
        for (let poll = 0; poll < 40; poll++) {
            now += 2000;
            await newest();
        }
        assert.equal(stream.ActiveBackupPlayerType, 'site');
        assert.equal(opened.site, 2, 'the session was replaced after 60s of ads');
        clearType = 'autoplay';
        now += 2000;
        assert.equal(await newest(), 6100 + elapsed() + 2, 'the first of 3 clean segments follows the last ad segment');
        assert.equal(stream.ActiveBackupPlayerType, 'autoplay');
    });

    test('synthetic resilience: ' + file + ' numbers a clean backup after the blanked ad segments (#117)', async () => {
        const start = Date.parse('2026-12-25T18:30:00Z');
        let now = start;
        const { context } = harness(file, { Date: class extends Date { static now() { return now; } }, fetch: async () => new Response('') });
        context.ExtraBackupTypes = false;
        const stream = registerStream(context, { IsShowingAd: true, HasConfirmedAdAttrs: true });
        const elapsed = () => (now - start) / 2000;
        // 14 segments of 2s; those listed after adFrom are ads.
        const playlist = (newest, adFrom) => '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:' + (newest - 13) + '\n'
            + (elapsed() > adFrom ? '#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n' : '')
            + Array.from({ length: 14 }, (_, i) => elapsed() - 13 + i).map(at => '#EXT-X-PROGRAM-DATE-TIME:' + new Date(start + at * 2000).toISOString()
                + '\n#EXTINF:2.000,' + (at > adFrom ? 'Amazon' : 'live') + '\nhttps://fixture.invalid/' + (at > adFrom ? 'ad' : 'live') + '-' + at + '.ts\n').join('');
        let clean = false;
        const { realFetch } = backups(context, type => type === 'site-IOS' && clean ? playlist(9000 + elapsed(), Infinity) : playlist(400 + elapsed(), 0));
        // Like the player: a segment whose number it has passed is never loaded.
        let played = 0;
        const loaded = [];
        const poll = async () => {
            const served = await context.processM3U8(nativeUrl, playlist(400 + elapsed(), 0), realFetch);
            let number = Number(served.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)[1]);
            for (const url of served.split('\n').filter(line => line.startsWith('https:'))) {
                if (number > played) {
                    played = number;
                    loaded.push(url.split('/').pop());
                }
                number++;
            }
        };
        for (let i = 0; i < 40; i++) {
            await poll();
            now += 2000;
        }
        assert.ok(loaded.includes('ad-39.ts'), 'the recovery segments expired and the player used up the ad numbers');
        clean = true;
        await poll();
        assert.equal(stream.ActiveBackupPlayerType, 'site-IOS');
        assert.deepEqual(loaded.slice(-14).map(name => name.replace(/-.*/, '')), Array(14).fill('live'), 'the player loads the whole clean backup');
        const live = loaded.filter(name => name.startsWith('live'));
        assert.equal(new Set(live).size, live.length, 'nothing is shown twice');
    });

    test('synthetic resilience: ' + file + ' does not open a break for the markers of a finished pod', async () => {
        const start = Date.parse('2026-12-09T18:00:00Z');
        const playlist = ({ offset, title = 'live', attributes = ',DURATION=30.000' }) => '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-START:TIME-OFFSET=0\n'
            + '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="' + new Date(start).toISOString() + '"' + attributes + '\n'
            + '#EXT-X-PROGRAM-DATE-TIME:' + new Date(start + offset * 1000).toISOString() + '\n#EXTINF:2.000,' + title + '\nhttps://fixture.invalid/first.ts\n';
        for (const [name, options, opens] of [
            ['every ad ended before the only segment', { offset: 31 }, false],
            ['the ad runs into the window', { offset: 29 }, true],
            ['an ad segment is listed', { offset: 31, title: 'Amazon' }, true],
            ['the ad has no duration', { offset: 31, attributes: '' }, true]
        ]) {
            const { context } = harness(file, { fetch: async () => new Response('') });
            context.BackupSwapFirst = false;
            context.getAccessToken = async () => { throw new Error('no backup in this fixture'); };
            const stream = registerStream(context);
            const result = await context.processM3U8(nativeUrl, playlist(options), null);
            assert.equal(stream.IsShowingAd, opens, name);
            if (!opens) assert.ok(!result.includes('#EXT-X-START'), 'a reloaded player starts at live');
        }
    });

    test('synthetic resilience: ' + file + ' hard-reloads an HEVC player onto AVC and lets that reload settle', async () => {
        let now = 100000;
        const { context, messages } = harness(file, { Date: class extends Date { static now() { return now; } }, fetch: async () => new Response('') });
        context.BackupPlayerTypes = [];
        context.ExtraBackupTypes = false;
        context.PreferLowQualityBackup = false;
        registerStream(context, { codecs: 'hvc1.1.6.L123.B0', ModifiedM3U8: '#EXTM3U\n' });
        const ads = '#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n#EXT-X-MEDIA-SEQUENCE:100\n#EXTINF:2.000,ad\nhttps://fixture.invalid/ad.ts\n';
        const reloads = () => messages.filter(message => message.key === 'ReloadPlayer').map(message => message.kind);
        await context.processM3U8(nativeUrl, ads, null);
        assert.deepEqual(reloads(), ['codec-swap']);
        now += 2000;
        await context.processM3U8(nativeUrl, ads, null);
        assert.deepEqual(reloads(), ['codec-swap'], 'no early reload while the codec swap settles');
        now += 1000;
        await context.processM3U8(nativeUrl, ads, null);
        assert.deepEqual(reloads(), ['codec-swap', 'early']);
    });

    test('synthetic resilience: ' + file + ' reloads once when Twitch leaves its error screen up', () => {
        const run = change => {
            let now = 1000000, listener;
            const timers = [], tasks = [];
            const state = { gate: true, player: 'Idle', online: true, ios: false, intent: 'inferred' };
            const { context } = harness(file, {
                Date: class extends Date { static now() { return now; } },
                setTimeout: (callback, delay) => { timers.push({ callback, delay }); return timers.length; }, clearTimeout: () => { timers.length = 0; },
                document: { querySelector: selector => selector === '[data-a-target="player-overlay-content-gate"]' && state.gate ? {} : null },
                navigator: { get onLine() { return state.online; } }, playerBufferState: {}
            });
            Object.defineProperty(context, 'iosSoftReload', { get: () => state.ios });
            context.getPlayerAndState = () => ({ player: { getState: () => state.player } });
            context.doTwitchPlayerTask = (...args) => tasks.push([...args, context.playerBufferState.userPauseIntent]);
            const events = { addEventListener: (name, callback) => { assert.equal(name, 'PlayerError'); assert.equal(listener, undefined, 'hooked once'); listener = callback; } };
            context.watchPlayerErrors(events);
            context.watchPlayerErrors(events);
            context.watchPlayerErrors(undefined);
            change?.(state);
            const fail = () => {
                Object.assign(context.playerBufferState, { userPauseIntent: true, pauseIntentSource: state.intent });
                listener();
                listener();
                assert.deepEqual(timers.map(timer => timer.delay), [6000], 'one check per burst of errors');
                timers.pop().callback();
            };
            fail();
            const first = tasks.length;
            now += 299999;
            fail();
            assert.equal(tasks.length, first, 'at most once per 5 minutes');
            now += 1;
            fail();
            return tasks;
        };
        assert.deepEqual(run(), [[false, true, 'player-error', false], [false, true, 'player-error', false]]);
        for (const change of [state => { state.gate = false; }, state => { state.player = 'Playing'; }, state => { state.online = false; }, state => { state.ios = true; }]) {
            assert.deepEqual(run(change), []);
        }
        assert.equal(run(state => { state.intent = 'input'; })[0][3], true, 'a pause by the viewer still blocks the reload');
    });
}

for (const file of [...vaftFiles, ...swapFiles]) {
    test('synthetic resilience: ' + file + ' gives each backup its own play session', async () => {
        for (const usherParams of ['?play_session_id=page-session&fast_bread=true', '?fast_bread=true']) {
            const { context } = harness(file);
            const ids = [];
            if (vaftFiles.includes(file)) {
                registerStream(context, { usherParams, IsShowingAd: true, HasConfirmedAdAttrs: true });
                const { ushers, realFetch } = backups(context, () => markedLive);
                await context.processM3U8(nativeUrl, markedLive, realFetch);
                ids.push(...ushers.map(url => url.searchParams.get('play_session_id')));
            } else {
                const stream = context.createStreamInfo('fixture', usherParams);
                const { ushers, realFetch } = backups(context, () => markedLive);
                await context.onFoundAd(stream, markedLive, false, realFetch, nativeUrl, { Resolution: '1920x1080', FrameRate: 60 });
                ids.push(...ushers.map(url => url.searchParams.get('play_session_id')));
            }
            assert.ok(ids.length >= 3);
            if (usherParams.includes('play_session_id')) {
                assert.ok(ids.every(id => /^[0-9a-f]{32}$/.test(id)), ids.join());
                assert.equal(new Set(ids).size, ids.length);
            } else {
                assert.ok(ids.every(id => id === null), 'not added when the page sent none');
            }
        }
    });
}
