export const cleanMedia = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:2
#EXT-X-MEDIA-SEQUENCE:100
#EXT-X-PROGRAM-DATE-TIME:2026-12-27T00:00:00.000Z
#EXTINF:2.000,live
https://video.ttvnw.net/live/seg-100.ts
#EXT-X-PROGRAM-DATE-TIME:2026-12-27T00:00:02.000Z
#EXTINF:2.000,live
https://video.ttvnw.net/live/seg-101.ts
`;

export const adMedia = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:2
#EXT-X-MEDIA-SEQUENCE:100
#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL",X-TV-TWITCH-AD-RADS-TOKEN="secret"
#EXT-X-SESSION-DATA:DATA-ID="USER-IP",VALUE="1.2.3.4"
#EXTINF:2.000,
https://video.ttvnw.net/ads/seg-100.ts
#EXTINF:2.000,live
https://video.ttvnw.net/live/seg-101.ts
`;

export const master = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.4d4028,mp4a.40.2"
https://video.ttvnw.net/live/index.m3u8
`;

export function jsonResponse(value: unknown, status = 200): Response {
    return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
}

export function textResponse(text: string, status = 200, url = 'https://video.ttvnw.net/live/index.m3u8'): Response {
    const response = new Response(text, { status, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    Object.defineProperty(response, 'url', { value: url });
    return response;
}
