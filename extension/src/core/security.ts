const CHANNEL_SLUG = /^[a-z0-9_]{1,25}$/;
const BLOCKED_RELAY_HEADERS = [
    'authorization',
    'cookie',
    'client-integrity',
    'x-device-id',
    'client-id',
    'client-session-id',
    'client-version'
];

export const SAFE_FETCH: RequestInit = {
    credentials: 'omit',
    redirect: 'error'
};

export function isValidChannel(slug: string): boolean {
    return CHANNEL_SLUG.test(slug);
}

export function isAllowedMediaHost(hostname: string): boolean {
    const host = hostname.toLowerCase();
    return host === 'ttvnw.net' || host.endsWith('.ttvnw.net');
}

export function isAllowedMediaUrl(value: string, base?: string): boolean {
    try {
        const url = base ? new URL(value, base) : new URL(value);
        if (url.protocol !== 'https:') return false;
        if (url.username || url.password) return false;
        if (url.port && url.port !== '443') return false;
        return isAllowedMediaHost(url.hostname);
    } catch {
        return false;
    }
}

function uriFromTag(line: string): string | null {
    const match = /URI="([^"]+)"/i.exec(line);
    return match ? match[1] : null;
}

export function validateExternalM3u8(text: string, playlistUrl?: string): { ok: true } | { ok: false; reason: string } {
    if (!text || !text.trimStart().startsWith('#EXTM3U')) {
        return { ok: false, reason: 'not an HLS playlist' };
    }
    const lines = text.split(/\r?\n/);
    for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        if (line.startsWith('#EXT-X-KEY') || line.startsWith('#EXT-X-MAP') || line.startsWith('#EXT-X-SESSION-KEY')) {
            const uri = uriFromTag(line);
            if (uri && !isAllowedMediaUrl(uri, playlistUrl)) {
                return { ok: false, reason: 'off-origin key or map URI' };
            }
            continue;
        }
        if (line.startsWith('#')) {
            const uri = uriFromTag(line);
            if (uri && !isAllowedMediaUrl(uri, playlistUrl)) {
                return { ok: false, reason: 'off-origin tag URI' };
            }
            continue;
        }
        if (/^[a-z][a-z0-9+.-]*:/i.test(line) || line.startsWith('//')) {
            if (!isAllowedMediaUrl(line, playlistUrl)) {
                return { ok: false, reason: 'segment URI is not an allowed https ttvnw.net URL' };
            }
        } else if (playlistUrl && !isAllowedMediaUrl(line, playlistUrl)) {
            return { ok: false, reason: 'relative segment resolved off the allowlist' };
        }
    }
    return { ok: true };
}

function scrubRadsToken(line: string): string | null {
    if (!/X-TV-TWITCH-AD-RADS-TOKEN=/i.test(line)) return line;
    let next = line.replace(/,?X-TV-TWITCH-AD-RADS-TOKEN="[^"]*"/gi, '');
    next = next.replace(/^(#EXT-X-DATERANGE:),+/i, '$1');
    next = next.replace(/,+/g, ',');
    next = next.replace(/,+$/g, '');
    if (/^#EXT-X-DATERANGE:\s*$/i.test(next)) return null;
    return next;
}

export function scrubPlaylist(text: string): string {
    return text.split(/\r?\n/).flatMap(line => {
        if (line.startsWith('#EXT-X-SESSION-DATA:')) return [];
        if (/USER-IP/i.test(line) && line.startsWith('#')) return [];
        const scrubbed = scrubRadsToken(line);
        return scrubbed === null ? [] : [scrubbed];
    }).join('\n');
}

export function buildRelayHeaders(): Record<string, string> {
    return { Accept: 'application/vnd.apple.mpegurl, application/x-mpegURL, text/plain' };
}

export function stripAuthHeaders(headers: HeadersInit | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    if (!headers) return out;
    const entries = headers instanceof Headers
        ? [...headers.entries()]
        : Array.isArray(headers) ? headers : Object.entries(headers);
    for (const [key, value] of entries) {
        if (BLOCKED_RELAY_HEADERS.includes(key.toLowerCase())) continue;
        if (/user-?id/i.test(key)) continue;
        out[key] = String(value);
    }
    return out;
}

function normalizeHost(hostname: string): string {
    return hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/g, '');
}

function hextetsToIpv4(hi: number, lo: number): string {
    return [(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255].join('.');
}

function expandIpv6(host: string): number[] | null {
    if (!host.includes(':')) return null;
    let head = host;
    const tail: number[] = [];
    const dotted = host.match(/^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (dotted) {
        const parts = dotted[2].split('.').map(Number);
        if (parts.some(part => part > 255)) return null;
        tail.push((parts[0] << 8) | parts[1], (parts[2] << 8) | parts[3]);
        head = dotted[1].replace(/:$/, '');
    }
    const halves = head.split('::');
    if (halves.length > 2) return null;
    const left = halves[0] ? halves[0].split(':') : [];
    const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
    const missing = 8 - tail.length - left.length - right.length;
    if (missing < 0) return null;
    if (halves.length === 1 && missing !== 0) return null;
    const groups = [...left, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...right];
    const values = groups.map(group => parseInt(group || '0', 16));
    if (values.length + tail.length !== 8 || values.some(value => !Number.isInteger(value) || value < 0 || value > 0xffff)) {
        return null;
    }
    return [...values, ...tail];
}

export function embeddedIpv4(hostname: string): string | null {
    const groups = expandIpv6(normalizeHost(hostname));
    if (!groups) return null;
    const mapped = groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0xffff;
    const nat64 = groups[0] === 0x64 && groups[1] === 0xff9b && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0;
    if (!mapped && !nat64) return null;
    return hextetsToIpv4(groups[6], groups[7]);
}

function isPrivateIpv4(host: string): boolean {
    const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!ipv4) return false;
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
}

export function isLocalhostHost(hostname: string): boolean {
    const host = normalizeHost(hostname);
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return true;
    return embeddedIpv4(host) === '127.0.0.1';
}

export function isPrivateOrSsrfHost(hostname: string): boolean {
    const host = normalizeHost(hostname);
    if (isLocalhostHost(host)) return false;
    const mapped = embeddedIpv4(host);
    if (mapped) return isPrivateIpv4(mapped);
    if (host === '0.0.0.0' || host === '::' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
    if (host === 'metadata.google.internal' || host.endsWith('.internal')) return true;
    if (isPrivateIpv4(host)) return true;
    if (host.includes(':') && (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80'))) return true;
    return false;
}

export function parseRelayUri(input: string): URL | null {
    const trimmed = input.trim();
    if (!trimmed) return null;
    let candidate = trimmed;
    if (candidate.startsWith('relay://')) {
        candidate = 'https://' + candidate.slice('relay://'.length);
    }
    let url: URL;
    try {
        url = new URL(candidate);
    } catch {
        return null;
    }
    if (url.username || url.password) return null;
    const local = isLocalhostHost(url.hostname);
    if (url.protocol === 'http:') {
        if (!local) return null;
    } else if (url.protocol !== 'https:') {
        return null;
    }
    if (!local && isPrivateOrSsrfHost(url.hostname)) return null;
    return url;
}

export function relayRequestUrl(relay: URL, channel: string): URL | null {
    if (!isValidChannel(channel)) return null;
    const url = new URL(relay.href);
    url.searchParams.set('channel', channel);
    return url;
}

export function safeFetchInit(extra: RequestInit = {}): RequestInit {
    return {
        ...SAFE_FETCH,
        ...extra,
        credentials: 'omit',
        redirect: 'error'
    };
}
