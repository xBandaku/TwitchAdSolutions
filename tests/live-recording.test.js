// The live recording of the channel when no backup is ad-free (LiveRecordingBackup). Adapted from Helli24 68.24.0-68.24.2.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readScript, createScriptContext } = require('./scripts');

const files = ['vaft/vaft.user.js', 'vaft/vaft-ublock-origin.js'];
const nativeUrl = 'https://fixture.invalid/native.m3u8';
const recordingUrl = 'https://fixture.invalid/recording/index-dvr.m3u8';
const ad = '#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-AD-SESSION-ID="fixture"\n';
const startOfRun = Date.parse('2026-12-26T18:00:00Z');
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve)); };

// Six two-second segments; the newest `live` ones are live and dated up to end, the others are ads.
function playlist({ media, end, live = 6, marker = live < 6 ? ad : '', name = 'live', tail = '' }) {
    let text = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:' + media + '\n' + marker;
    for (let i = 0; i < 6; i++) {
        text += '#EXT-X-PROGRAM-DATE-TIME:' + new Date(end - (6 - i) * 2000).toISOString() + '\n#EXTINF:2.000,' + (i >= 6 - live ? 'live' : '')
            + '\nhttps://fixture.invalid/' + (i >= 6 - live ? name : 'ad') + '-' + (media + i) + '.ts\n';
    }
    return text + tail;
}

// The shape of 10 real recordings on 2026-12-26: 10-second segments, no dates, only the time of the last write.
function recording({ count, end, tags = '', tail = '' }) {
    let text = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:11\n#ID3-EQUIV-TDTG:' + new Date(end).toISOString().slice(0, 19)
        + '\n#EXT-X-PLAYLIST-TYPE:EVENT\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-TWITCH-ELAPSED-SECS:0.000\n' + tags;
    for (let i = 0; i < count; i++) text += '#EXTINF:10.000,\n' + i + '.ts\n';
    return text + tail;
}

function harness(file, { enabled = true, backup, record, answers = {}, bindings = {}, stream: values = {}, options = {} } = {}) {
    const clock = { now: startOfRun };
    const logs = [], messages = [], requests = [], fetched = [];
    const context = createScriptContext(readScript(file), {
        console: { log: line => logs.push(String(line)), error() {} }, URL, Request, Response, Headers, AbortController, DOMException, crypto,
        setTimeout, clearTimeout, postMessage: message => messages.push(message),
        Date: class extends Date { static now() { return clock.now; } }, ...bindings
    });
    Object.assign(context, { LiveRecordingBackup: enabled, DisableAdSpoofing: true, fetch: async () => new Response('') }, options);
    const stream = Object.assign(context.createStreamInfo('fixture', '', ''), values);
    stream.Urls[nativeUrl] = { Resolution: '1920x1080', FrameRate: 60, Codecs: 'avc1.4d4028' };
    context.StreamInfosByUrl[nativeUrl] = stream;
    context.StreamInfos.fixture = stream;
    context.ActiveStreamInfo = stream;
    const json = value => new Response(JSON.stringify(value));
    context.getAccessToken = async (channel, type) => json({ data: { streamPlaybackAccessToken: { signature: 'fixture', value: type } } });
    context.gqlRequest = async (body, timeout, signedOut) => {
        requests.push({ body, signedOut });
        if (body.operationName) return answers.token?.() ?? json({ data: { videoPlaybackAccessToken: { signature: 'fixture', value: 'recording' } } });
        if (body.query.includes('archiveVideo')) return answers.lookup?.() ?? json({ data: { user: { stream: { archiveVideo: { id: '123', status: 'RECORDING' } } } } });
        return json({ data: { video: { seekPreviewsURL: 'https://fixture.invalid/plain/storyboards/123-info.json' } } });
    };
    const state = {
        backup: backup ?? (() => playlist({ media: 7000, end: clock.now, live: 0, name: 'backup' })),
        record: record ?? (() => recording({ count: 100 + Math.floor((clock.now - startOfRun) / 10000), end: clock.now - 6000 - (clock.now - startOfRun) % 10000 }))
    };
    const variant = (codecs, url) => '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,FRAME-RATE=60,CODECS="' + codecs + '"\n' + url + '\n';
    const realFetch = async input => {
        const url = new URL(String(input));
        fetched.push(url.href);
        if (url.pathname === '/vod/123.m3u8') return answers.master?.(variant) ?? new Response('#EXTM3U\n' + variant('avc1.4d4028,mp4a.40.2', recordingUrl));
        if (url.hostname === 'usher.ttvnw.net') return new Response('#EXTM3U\n' + variant('avc1.4d4028', 'https://fixture.invalid/backup/' + encodeURIComponent(url.searchParams.get('token')) + '.m3u8'));
        if (url.pathname.startsWith('/backup/')) return new Response(await state.backup(decodeURIComponent(url.pathname.slice(8, -5))));
        const answer = await state.record(url.href);
        return answer instanceof Response ? answer : new Response(answer);
    };
    // Media numbers move with the clock, as Twitch's do.
    const native = values => playlist({ media: 5000 + Math.floor((clock.now - startOfRun) / 2000), end: clock.now, ...values });
    const poll = async (values = { live: 0 }, advance = 4000) => {
        const result = await context.processM3U8(nativeUrl, typeof values === 'string' ? values : native(values), realFetch);
        await settle();
        clock.now += advance;
        return result;
    };
    const kinds = key => messages.filter(message => message.key === key).map(message => message.kind);
    return { context, clock, logs, messages, requests, fetched, stream, state, native, poll, realFetch, kinds };
}

const lists = (text, prefix) => text.split('\n').some(line => line.startsWith(prefix));
const isRecording = text => lists(text, 'https://fixture.invalid/recording/');
const first = text => Number(text.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)[1]);
const segments = text => text.split('\n').filter(line => line && !line.startsWith('#')).map((uri, i) => ({ number: first(text) + i, uri }));
const last = text => segments(text).at(-1).number;

for (const file of files) {
    test('synthetic resilience: ' + file + ' plays the live recording while every backup has ads', async () => {
        const h = harness(file);
        await h.poll({});
        const seen = new Map();
        let previous = null;
        for (let i = 0; i < 12; i++) {
            const result = await h.poll();
            assert.ok(isRecording(result), 'poll ' + i + ' of the break plays the recording');
            assert.ok(!h.context.hasAdTags(result));
            if (previous !== null) assert.ok(first(result) >= first(previous) && last(result) >= last(previous), 'numbers never go back');
            for (const { number, uri } of segments(result)) {
                assert.equal(seen.get(uri) ?? number, number, 'a segment keeps its number');
                seen.set(uri, number);
            }
            previous = result;
        }
        assert.deepEqual([...seen.keys()].map(uri => parseInt(uri.split('/').pop())), [...seen.keys()].map((uri, i) => 98 + i), 'starts on the newest two segments and skips none');
        assert.equal(segments(previous).length, 3);
        assert.deepEqual(h.kinds('PauseResumePlayer'), ['live-recording'], 'the player is restarted once');
        assert.deepEqual(h.kinds('ReloadPlayer'), []);
        const banner = h.messages.filter(message => message.key === 'UpdateAdBlockBanner').pop();
        assert.equal(banner.activeBackupPlayerType, 'live-recording');
        assert.equal(banner.allBackupsAdLaden, true);
        assert.ok(h.logs.some(line => line.includes('10.0s behind live')), 'the log tells how far the recording is behind');
    });

    test('synthetic resilience: ' + file + ' numbers the live recording after everything the player has loaded', async () => {
        for (const [values, options] of [[{}, {}], [{ LastBlankedSequence: 9000 }, {}], [{ LastServedBackupM3U8: playlist({ media: 100, end: startOfRun }), BackupSequenceOffset: 8000 }, {}], [{}, { AlignBackupSequence: false }]]) {
            const h = harness(file, { stream: values, options });
            h.stream.LastProcessedPlaylist.set('https://fixture.invalid/other.m3u8', playlist({ media: options.AlignBackupSequence === false ? 7000 : 10, end: startOfRun }));
            const result = await h.poll();
            assert.ok(isRecording(result));
            const used = Math.max(5005, values.LastBlankedSequence || 0, values.LastServedBackupM3U8 ? 8105 : 0, options.AlignBackupSequence === false ? 7005 : 0);
            assert.equal(first(result), used + 1);
        }
    });

    test('synthetic resilience: ' + file + ' leaves the live recording soon after the ad with one reload', async () => {
        for (const reloadAfterAd of [true, false]) {
            const h = harness(file, { options: { ReloadPlayerAfterAd: reloadAfterAd } });
            await h.poll({});
            let onRecording;
            for (let i = 0; i < 6; i++) onRecording = await h.poll();
            assert.equal(h.stream.StrippedAdSegmentsThisBreak, 0);
            const candidate = await h.poll({}, 10000);
            assert.ok(isRecording(candidate), 'one clean poll without the live marker is not enough');
            const back = await h.poll({});
            assert.ok(!isRecording(back));
            assert.equal(h.stream.IsShowingAd, false);
            assert.deepEqual(h.kinds('ReloadPlayer'), ['live-recording'], 'reloadPlayerAfterAd=' + reloadAfterAd);
            assert.ok(last(back) > last(onRecording));
            await h.poll({});
            assert.equal(h.kinds('ReloadPlayer').length, 1);
        }
        // Twitch keeps the finished ad in the list, but marks the stream live after it.
        const h = harness(file);
        await h.poll();
        assert.ok(isRecording(await h.poll()));
        const adOver = '#EXT-X-DATERANGE:ID="live",CLASS="twitch-stream-source",START-DATE="' + new Date(h.clock.now - 10000).toISOString() + '",STREAM-SOURCE="live"\n';
        const result = await h.poll({ live: 5, marker: ad.trimEnd() + ',START-DATE="' + new Date(h.clock.now - 40000).toISOString() + '",DURATION=30.000\n' + adOver });
        assert.equal(h.stream.IsShowingAd, isRecording(result), 'the recording plays exactly as long as the break lasts');
        assert.equal(isRecording(result), false, 'one poll marked live is enough');
    });

    test('synthetic resilience: ' + file + ' looks the live recording up signed out', async () => {
        const h = harness(file, { options: { BackupTokensSignedOut: false }, answers: {
            master: variant => new Response('#EXTM3U\n' + variant('avc1.4d4028', 'https://fixture.invalid/v1/vod/ads.m3u8').replace('BANDWIDTH', 'STABLE-VARIANT-ID="chunked",BANDWIDTH'))
        } });
        h.stream.SignedInBackupFallback = true;
        assert.ok(lists(await h.poll(), 'https://fixture.invalid/plain/chunked/'), 'the plain files replace the ones with ads');
        assert.equal(h.requests.length, 3);
        assert.ok(h.requests.every(request => request.signedOut === true));
        assert.deepEqual({ ...h.requests[1].body.variables }, { isLive: false, login: '', isVod: true, vodID: '123', playerType: 'site', platform: 'web' });
    });

    test('synthetic resilience: ' + file + ' keeps the numbers rising after the live recording until a new master playlist', async () => {
        const h = harness(file);
        await h.poll({});
        let result;
        for (let i = 0; i < 20; i++) result = await h.poll();
        const highest = last(result), recordedUntil = h.stream.ActiveLiveRecording.lastEndMs;
        await h.poll({}, 6000);
        // A hidden player keeps loading this playlist, because its reload waits.
        const offsets = new Set();
        for (let i = 0; i < 4; i++) {
            const native = first(h.native({}));
            result = await h.poll({});
            offsets.add(first(result) - native);
            assert.ok(last(result) > highest);
        }
        assert.equal(offsets.size, 1);
        assert.ok([...offsets][0] !== 0);
        assert.equal(h.stream.ReturnSequenceOffset, [...offsets][0]);
        assert.ok(recordedUntil < h.clock.now);
        // The next break starts before the reload has run.
        const again = await h.poll();
        assert.ok(isRecording(again));
        assert.ok(first(again) > last(result));
        assert.equal(h.requests.length, 2, 'the found recording is used again');
        h.context.HasTriggeredPlayerReload = true;
        const fresh = await h.poll();
        assert.equal(segments(fresh).length, 2, 'a new player starts on the newest two segments');
        assert.equal(h.stream.ReturnSequenceOffset, 0);
    });

    test('synthetic resilience: ' + file + ' gives the first live segment after the live recording the next number', () => {
        // Six native segments, numbered 100-105, that start 12, 10, 8, 6, 4 and 2 seconds before the end.
        for (const [name, recordedUntil, dated, expected] of [
            ['the recording ends 6s ago', 6000, true, 100 + 3], ['its end is known to the second only', 6700, true, 100 + 3],
            ['the live video has not passed it yet', -5000, true, 100 + 6], ['no dates', 6000, false, 100 + 3], ['no write time', NaN, true, 100 + 3]
        ]) {
            const h = harness(file);
            h.stream.ActiveLiveRecording = { lastNumber: 9000, lastEndMs: startOfRun - recordedUntil, startedAt: startOfRun, polls: 1 };
            const native = playlist({ media: 100, end: startOfRun });
            const result = h.context.leaveLiveRecording(h.stream, dated ? native : native.replace(/#EXT-X-PROGRAM-DATE-TIME.*\n/g, ''));
            assert.equal(first(result) - 100 + expected, 9001, name);
            assert.equal(h.stream.ActiveLiveRecording, null);
        }
    });

    test('synthetic resilience: ' + file + ' starts a player that Twitch paused, but not one the viewer paused, for the live recording', () => {
        const run = (source, isReload) => {
            const video = { currentTime: 10, readyState: 2, paused: true, ended: false };
            const reloads = [];
            let plays = 0;
            const player = { core: {}, getHTMLVideoElement: () => video, isPaused: () => video.paused, pause() {}, play() { plays++; return Promise.resolve(); } };
            const h = harness(file, { bindings: {
                window: { location: { href: 'https://www.twitch.tv/fixture' } }, document: { pictureInPictureElement: null, hidden: source === 'hidden', addEventListener() {} },
                localStorage: { getItem: () => null, setItem() {} }, localStorageHookFailed: false, iosSoftReload: false, setTimeout: () => 1, clearTimeout() {},
                playerBufferState: source ? { userPauseIntent: source !== 'hidden', pauseIntentVideo: video, pauseIntentSource: source } : { userPauseIntent: false }
            } });
            h.context.getPlayerAndState = () => ({ player, state: { props: { content: { type: 'live' } }, setSrc: options => reloads.push(options) } });
            h.context.postTwitchWorkerMessage = () => {};
            h.context.doTwitchPlayerTask(!isReload, isReload, 'live-recording');
            return { acted: isReload ? reloads.length : plays, pending: h.context.deferTwitchPlayerTask.pending, intent: h.context.playerBufferState.userPauseIntent };
        };
        for (const isReload of [false, true]) {
            assert.equal(run('inferred', isReload).acted, 1, 'an empty buffer is no pause by the viewer');
            assert.equal(run(null, isReload).acted, 1);
            assert.deepEqual([run('input', isReload).acted, run('input', isReload).intent], [0, true]);
            assert.equal(run('hidden', isReload).acted, 0);
        }
        assert.equal(run('hidden', false).pending, undefined, 'a hidden player goes on by itself');
        assert.equal(run('hidden', true).pending.reloadKind, 'live-recording', 'the way back to live waits for the page to be visible');
    });

    test('synthetic resilience: ' + file + ' prefers a clean backup over the live recording, 360p included', async () => {
        for (const clean of ['site', 'autoplay', 'picture-by-picture']) {
            const h = harness(file, { backup: type => playlist({ media: 7000, end: startOfRun, name: 'backup', live: type === clean ? 6 : 0 }) });
            await h.poll({});
            const result = await h.poll();
            assert.ok(!isRecording(result) && result.includes('/backup-'), clean);
            assert.equal(h.stream.ActiveBackupPlayerType, clean);
            assert.ok(!h.fetched.includes(recordingUrl), 'the recording is only looked up');
        }
    });

    test('synthetic resilience: ' + file + ' makes no recording request and changes nothing with the setting off', async () => {
        const run = async options => {
            const h = harness(file, options);
            const results = [];
            for (const values of [{}, { live: 0 }, { live: 0 }, { live: 1 }, { live: 0 }, {}, {}, {}, {}]) results.push(await h.poll(values));
            return { h, results, actions: h.messages.filter(message => /^(?:UpdateAdBlockBanner|ReloadPlayer|PauseResumePlayer)$/.test(message.key)) };
        };
        const off = await run({ enabled: false });
        assert.equal(off.h.requests.length, 0);
        assert.ok(!off.h.fetched.some(url => url.includes('/vod/') || url === recordingUrl));
        assert.equal(createScriptContext(readScript(file), {}).LiveRecordingBackup, false, 'off by default');
        // Without a usable recording the player gets the same as with the setting off.
        const json = value => () => new Response(JSON.stringify(value));
        const rec = values => () => recording({ count: 100, end: startOfRun - 6000, ...values });
        const cases = {
            'the channel does not record': { answers: { lookup: json({ data: { user: { stream: { archiveVideo: null } } } }) } },
            'the recording is finished': { answers: { lookup: json({ data: { user: { stream: { archiveVideo: { id: '123', status: 'RECORDED' } } } } }) } },
            'the lookup fails': { answers: { lookup: () => { throw new Error('FetchRequest timed out'); } } },
            'no token': { answers: { token: json({ data: { videoPlaybackAccessToken: null } }) } },
            'subscribers only': { answers: { master: () => new Response('', { status: 403 }) } },
            'no H.264 quality': { answers: { master: variant => new Response('#EXTM3U\n' + variant('hvc1.1.6.L120.90', recordingUrl)) } },
            'gone': { record: () => new Response('', { status: 404 }) },
            'no segments': { record: rec({ count: 0 }) },
            'ads': { record: rec({ tags: ad }) },
            'ended': { record: rec({ tail: '#EXT-X-ENDLIST\n' }) },
            'encrypted': { record: rec({ tags: '#EXT-X-KEY:METHOD=AES-128,URI="key"\n' }) },
            'other segment format': { record: rec({ tags: '#EXT-X-MAP:URI="init.mp4"\n' }) },
            'far behind live': { record: rec({ end: startOfRun - 90000 }) }
        };
        for (const [name, options] of Object.entries(cases)) {
            const on = await run(options);
            assert.deepEqual(on.results, off.results, name);
            assert.equal(JSON.stringify(on.actions), JSON.stringify(off.actions), name);
            assert.equal(on.h.logs.filter(line => /Live recording not (?:used|available)/.test(line)).length, 1, name + ': logged once');
        }
    });

    test('synthetic resilience: ' + file + ' searches the backups again when the live recording stalls or disappears', async () => {
        for (const broken of ['gone', 'stalled', 'timeout']) {
            const h = harness(file);
            await h.poll({});
            await h.poll();
            const before = await h.poll();
            assert.ok(isRecording(before));
            const frozen = h.state.record();
            h.state.record = () => {
                if (broken === 'timeout') throw new Error('network');
                return broken === 'gone' ? new Response('', { status: 404 }) : frozen;
            };
            h.state.backup = () => playlist({ media: 7000 + (h.clock.now - startOfRun) / 2000, end: h.clock.now, name: 'backup' });
            let result, polls = 0;
            do {
                result = await h.poll();
                polls++;
            } while (isRecording(result) && polls < 20);
            assert.ok(broken === 'gone' ? polls === 1 : polls > 6 && polls < 11, broken + ': ' + polls + ' polls');
            assert.ok(result.includes('/backup-'), 'a clean backup takes over');
            assert.ok(last(result) > last(before), 'its numbers go on after the recording');
            assert.deepEqual(h.kinds('PauseResumePlayer'), ['live-recording', 'live-recording']);
            assert.ok(!isRecording(await h.poll()), 'not again in this break');
        }
    });

    test('synthetic resilience: ' + file + ' does not hold a playlist longer than its limit for the live recording', async () => {
        const waits = [];
        const h = harness(file, { answers: { lookup: () => new Promise(() => {}) }, bindings: { setTimeout: (callback, delay, ...args) => {
            waits.push(delay);
            return delay === 2500 ? setTimeout(callback, 0, ...args) : setTimeout(callback, delay, ...args).unref();
        } } });
        assert.ok(!isRecording(await h.poll()));
        assert.ok(waits.includes(2500));
    });

    test('synthetic resilience: ' + file + ' starts the live recording only after a full backup search of a live stream', async () => {
        // A skipped search, a search that is about to be repeated signed in, and an ended broadcast say nothing about the backups.
        const skipped = harness(file, { stream: { BackupRetryAt: startOfRun + 60000 } });
        assert.ok(!isRecording(await skipped.poll()));
        const refused = harness(file, { backup: () => '' });
        await refused.poll({});
        assert.ok(!isRecording(await refused.poll()));
        assert.equal(refused.stream.SignedInBackupFallback, true);
        assert.equal(refused.stream.NoCleanBackupThisBreak, false);
        const over = harness(file, { backup: () => playlist({ media: 7000, end: startOfRun, tail: '#EXT-X-ENDLIST\n' }) });
        assert.ok((await over.poll()).includes('#EXT-X-ENDLIST'));
        // The probe right after a reload takes the first type unchecked.
        const quick = harness(file, { stream: { IsShowingAd: true, AdBreakStartedAt: startOfRun, LastPlayerReload: startOfRun } });
        assert.ok(!isRecording(await quick.poll()));
        assert.equal(quick.stream.LoggedBackupAdsByType.size, 1);
        // HEVC: the recording is H.264, so it waits for the switch of the player to that codec.
        const hevc = harness(file, { stream: { ModifiedM3U8: 'fixture' } });
        hevc.stream.Urls[nativeUrl].Codecs = 'hvc1.1.6.L120.90';
        assert.ok(!isRecording(await hevc.poll()));
        assert.deepEqual(hevc.kinds('ReloadPlayer'), ['codec-swap']);
        hevc.stream.Urls[nativeUrl].Codecs = 'avc1.4d4028';
        let result;
        for (let i = 0; i < 4 && !(result && isRecording(result)); i++) result = await hevc.poll();
        assert.ok(isRecording(result));
    });

    test('synthetic resilience: ' + file + ' aligns a backup to a renumbered main playlist', async () => {
        const h = harness(file, { enabled: false, stream: { ReturnSequenceOffset: 300 } });
        const live = '#EXT-X-TWITCH-LIVE-SEQUENCE:5000\n';
        h.state.backup = () => playlist({ media: 7000, end: startOfRun, name: 'backup', marker: live });
        const result = await h.poll({ live: 0, marker: ad + live });
        assert.equal(first(result), 5300);
    });
}
