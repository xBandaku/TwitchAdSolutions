import assert from 'node:assert/strict';
import { test } from 'node:test';
import { channelFromTab, detectAds, dropLlHls, parsePlaylist, splicePlaylists, stripAdSegments } from '../src/core/hls-parser.ts';
import { adMedia, cleanMedia, master } from './helpers.ts';

test('parses master and media playlists', () => {
    const media = parsePlaylist(cleanMedia);
    assert.equal(media.kind, 'media');
    assert.equal(media.mediaSequence, 100);
    assert.equal(media.segments.length, 2);
    assert.equal(media.hasAds, false);
    const parsedMaster = parsePlaylist(master);
    assert.equal(parsedMaster.kind, 'master');
    assert.equal(parsedMaster.variants[0].resolution, '1920x1080');
});

test('detects stitched ad markers', () => {
    assert.equal(detectAds(adMedia), true);
    assert.equal(detectAds('#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n'), true);
    assert.equal(detectAds('#EXTM3U\n#EXTINF:2,live\n'), false);
    assert.equal(detectAds('#EXT-X-DATERANGE:X-TV-TWITCH-AD-ROLL-TYPE="PREROLL"\n'), true);
});

test('splice normalizer inserts discontinuity, sequence, dates, and drops LL-HLS tags', () => {
    const native = adMedia + '#EXT-X-PART:DURATION=1.0,URI="part.ts"\n#EXT-X-PRELOAD-HINT:TYPE=PART,URI="hint.ts"\n';
    const backup = `#EXTM3U
#EXT-X-TARGETDURATION:2
#EXT-X-MEDIA-SEQUENCE:4
#EXT-X-PART:DURATION=1.0,URI="https://video.ttvnw.net/live/part.ts"
#EXTINF:2.000,live
https://video.ttvnw.net/backup/4.ts
#EXTINF:2.000,live
https://video.ttvnw.net/backup/5.ts
`;
    const state = { lastSequence: 101, lastDateTime: '2026-12-27T00:00:02.000Z', lastSource: 'native' };
    const spliced = splicePlaylists(native, backup, state, 'backup');
    assert.match(spliced, /#EXT-X-DISCONTINUITY/);
    assert.match(spliced, /#EXT-X-MEDIA-SEQUENCE:102/);
    assert.match(spliced, /#EXT-X-PROGRAM-DATE-TIME:/);
    assert.doesNotMatch(spliced, /#EXT-X-PART:/);
    assert.doesNotMatch(spliced, /#EXT-X-PRELOAD-HINT:/);
    assert.equal(state.lastSequence >= 102, true);
});

test('channelFromTab accepts only twitch.tv hosts', () => {
    assert.equal(channelFromTab('https://www.twitch.tv/streamerhouse'), 'streamerhouse');
    assert.equal(channelFromTab('https://twitch.tv/streamerhouse'), 'streamerhouse');
    assert.equal(channelFromTab('https://notwitch.tv/streamerhouse'), null);
    assert.equal(channelFromTab('https://twitch.tv.evil.example/streamerhouse'), null);
});

test('strip fallback keeps live segments and drops LL-HLS parts', () => {
    const stripped = stripAdSegments(adMedia + '#EXT-X-PART:DURATION=1,URI="p.ts"\n');
    assert.match(stripped, /seg-101/);
    assert.doesNotMatch(stripped, /ads\/seg-100/);
    assert.equal(dropLlHls('#EXT-X-PART:DURATION=1\n#EXTINF:2,live\n').includes('#EXT-X-PART'), false);
});
