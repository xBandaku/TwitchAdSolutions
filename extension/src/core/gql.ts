import { PLAYBACK_TOKEN_HASH, TWITCH_CLIENT_ID } from './types.ts';
import { safeFetchInit } from './security.ts';

export function signedOutHeaders(): Record<string, string> {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const device = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    return {
        'Client-ID': TWITCH_CLIENT_ID,
        'X-Device-Id': device,
        'Content-Type': 'application/json'
    };
}

export async function gqlRequest(fetchImpl: typeof fetch, body: unknown, timeoutMs = 4000): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetchImpl('https://gql.twitch.tv/gql', safeFetchInit({
            method: 'POST',
            headers: signedOutHeaders(),
            body: JSON.stringify(body),
            signal: controller.signal
        }));
        if (response.status !== 200) throw new Error('GQL HTTP ' + response.status);
        return await response.json();
    } finally {
        clearTimeout(timer);
    }
}

export async function fetchText(fetchImpl: typeof fetch, url: string, timeoutMs = 4000): Promise<{ status: number; text: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetchImpl(url, safeFetchInit({ signal: controller.signal }));
        return { status: response.status, text: await response.text() };
    } finally {
        clearTimeout(timer);
    }
}

export function liveTokenBody(channel: string, playerType: string, platform: string) {
    return {
        operationName: 'PlaybackAccessToken',
        variables: {
            isLive: true,
            login: channel,
            isVod: false,
            vodID: '',
            playerType,
            platform
        },
        extensions: { persistedQuery: { version: 1, sha256Hash: PLAYBACK_TOKEN_HASH } }
    };
}

export function vodTokenBody(vodId: string) {
    return {
        operationName: 'PlaybackAccessToken',
        variables: {
            isLive: false,
            login: '',
            isVod: true,
            vodID: vodId,
            playerType: 'site',
            platform: 'web'
        },
        extensions: { persistedQuery: { version: 1, sha256Hash: PLAYBACK_TOKEN_HASH } }
    };
}

export function parseBackupCandidate(candidate: string): { playerType: string; platform: string; hasPlatformSuffix: boolean } {
    let playerType = candidate;
    let platform = candidate === 'autoplay' ? 'android' : 'web';
    const dash = candidate.lastIndexOf('-');
    if (dash > 0) {
        const suffix = candidate.slice(dash + 1).toLowerCase();
        if (suffix === 'ios' || suffix === 'android' || suffix === 'web') {
            platform = suffix;
            playerType = candidate.slice(0, dash);
        }
    }
    return { playerType, platform, hasPlatformSuffix: playerType !== candidate };
}

export function liveUsherUrl(channel: string, token: { signature: string; value: string }, candidate: string): string {
    const url = new URL('https://usher.ttvnw.net/api/channel/hls/' + channel + '.m3u8');
    url.searchParams.set('allow_source', 'true');
    url.searchParams.set('sig', token.signature);
    url.searchParams.set('token', token.value);
    url.searchParams.set('play_session_id', randomSessionId());
    const parsed = parseBackupCandidate(candidate);
    if (parsed.hasPlatformSuffix) url.searchParams.set('player_type', parsed.playerType);
    if (candidate === 'autoplay') url.searchParams.set('player', 'autoplay');
    return url.href;
}

export function vodUsherUrl(vodId: string, token: { signature: string; value: string }): string {
    const url = new URL('https://usher.ttvnw.net/vod/' + vodId + '.m3u8');
    url.searchParams.set('allow_source', 'true');
    url.searchParams.set('platform', 'web');
    url.searchParams.set('player_backend', 'mediaplayer');
    url.searchParams.set('playlist_include_framerate', 'true');
    url.searchParams.set('supported_codecs', 'avc1');
    url.searchParams.set('play_session_id', randomSessionId());
    url.searchParams.set('sig', token.signature);
    url.searchParams.set('token', token.value);
    return url.href;
}

function randomSessionId(): string {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export function readToken(payload: unknown, vod = false): { signature: string; value: string } | null {
    if (!payload || typeof payload !== 'object') return null;
    const root = payload as Record<string, unknown>;
    const data = (root.data && typeof root.data === 'object' ? root.data : root) as Record<string, unknown>;
    const token = (vod ? data.videoPlaybackAccessToken : data.streamPlaybackAccessToken) as Record<string, unknown> | undefined;
    if (!token || typeof token.signature !== 'string' || typeof token.value !== 'string') return null;
    return { signature: token.signature, value: token.value };
}
