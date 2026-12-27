export interface PlaylistSegment {
    duration: number;
    title: string;
    uri: string;
    tags: string[];
    dateTime: string | null;
    live: boolean;
}

export interface MasterVariant {
    inf: string;
    uri: string;
    resolution: string;
    codecs: string;
}

export interface ParsedPlaylist {
    raw: string;
    kind: 'master' | 'media' | 'unknown';
    hasAds: boolean;
    mediaSequence: number;
    targetDuration: number;
    version: number;
    headerTags: string[];
    segments: PlaylistSegment[];
    variants: MasterVariant[];
    endList: boolean;
}

export interface SpliceState {
    lastSequence: number;
    lastDateTime: string | null;
    lastSource: string;
}

const AD_MARKERS = [
    'twitch-stitched-ad',
    'twitch-stitched',
    'stitched-ad',
    'stitched',
    'X-TV-TWITCH-AD-ROLL-TYPE',
    'EXT-X-CUE-OUT'
];

export function detectAds(text: string): boolean {
    if (!text) return false;
    if (AD_MARKERS.some(marker => text.includes(marker))) return true;
    return /#EXT-X-DATERANGE:[^\n]*(?:CLASS="[^"]*ad[^"]*"|X-TV-TWITCH-AD)/i.test(text);
}

export function parseAttributes(line: string): Record<string, string> {
    const attrs: Record<string, string> = {};
    const body = line.includes(':') ? line.slice(line.indexOf(':') + 1) : line;
    const re = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/gi;
    let match: RegExpExecArray | null;
    while ((match = re.exec(body))) {
        attrs[match[1].toUpperCase()] = match[3] !== undefined ? match[3] : match[2];
    }
    return attrs;
}

export function parsePlaylist(text: string): ParsedPlaylist {
    const raw = text.replace(/^\uFEFF/, '');
    const lines = raw.split(/\r?\n/);
    const parsed: ParsedPlaylist = {
        raw,
        kind: 'unknown',
        hasAds: detectAds(raw),
        mediaSequence: 0,
        targetDuration: 0,
        version: 3,
        headerTags: [],
        segments: [],
        variants: [],
        endList: false
    };
    if (!raw.trimStart().startsWith('#EXTM3U')) return parsed;

    let pendingTags: string[] = [];
    let pendingInf: { duration: number; title: string } | null = null;
    let pendingDate: string | null = null;
    let sawMedia = false;
    let sawMaster = false;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line) continue;
        if (line.startsWith('#EXT-X-STREAM-INF') || line.startsWith('#EXT-X-I-FRAME-STREAM-INF') || line.startsWith('#EXT-X-MEDIA:')) {
            sawMaster = true;
            parsed.headerTags.push(line);
            if (line.startsWith('#EXT-X-STREAM-INF')) {
                const uri = nextUri(lines, i);
                if (uri) {
                    const attrs = parseAttributes(line);
                    parsed.variants.push({
                        inf: line,
                        uri,
                        resolution: attrs.RESOLUTION || '',
                        codecs: attrs.CODECS || ''
                    });
                }
            }
            continue;
        }
        if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
            parsed.mediaSequence = Number(line.slice(22)) || 0;
            parsed.headerTags.push(line);
            continue;
        }
        if (line.startsWith('#EXT-X-TARGETDURATION:')) {
            parsed.targetDuration = Number(line.slice(22)) || 0;
            parsed.headerTags.push(line);
            continue;
        }
        if (line.startsWith('#EXT-X-VERSION:')) {
            parsed.version = Number(line.slice(15)) || 3;
            parsed.headerTags.push(line);
            continue;
        }
        if (line === '#EXT-X-ENDLIST') {
            parsed.endList = true;
            continue;
        }
        if (line.startsWith('#EXTINF:')) {
            sawMedia = true;
            const comma = line.indexOf(',');
            pendingInf = {
                duration: Number(line.slice(8, comma === -1 ? undefined : comma)) || 0,
                title: comma === -1 ? '' : line.slice(comma + 1)
            };
            pendingTags.push(line);
            continue;
        }
        if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) {
            pendingDate = line.slice(25);
            pendingTags.push(line);
            continue;
        }
        if (line.startsWith('#')) {
            if (pendingInf || pendingTags.length > 0 || sawMedia) pendingTags.push(line);
            else parsed.headerTags.push(line);
            continue;
        }
        if (pendingInf) {
            parsed.segments.push({
                duration: pendingInf.duration,
                title: pendingInf.title,
                uri: line,
                tags: pendingTags,
                dateTime: pendingDate,
                live: pendingInf.title.includes('live')
            });
            pendingInf = null;
            pendingTags = [];
            pendingDate = null;
        } else if (sawMaster) {
            parsed.headerTags.push(line);
        }
    }

    parsed.kind = sawMaster && !sawMedia ? 'master' : sawMedia ? 'media' : 'unknown';
    return parsed;
}

function nextUri(lines: string[], index: number): string | null {
    for (let i = index + 1; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        if (line.startsWith('#')) return null;
        return line;
    }
    return null;
}

export function dropLlHls(text: string): string {
    return text.split(/\r?\n/).filter(line =>
        !line.startsWith('#EXT-X-PART:')
        && !line.startsWith('#EXT-X-PRELOAD-HINT:')
        && line !== '#EXT-X-PART-INF'
        && !line.startsWith('#EXT-X-PART-INF:')
        && line !== '#EXT-X-SERVER-CONTROL'
        && !line.startsWith('#EXT-X-SERVER-CONTROL:')
        && !line.startsWith('#EXT-X-RENDITION-REPORT:')
    ).join('\n');
}

export function stripAdSegments(text: string): string {
    const parsed = parsePlaylist(text);
    if (parsed.kind !== 'media') return dropLlHls(text);
    const kept = parsed.hasAds ? parsed.segments.filter(segment => segment.live) : parsed.segments;
    const segments = kept.length > 0 ? kept : parsed.segments;
    return serializeMedia(parsed, segments, parsed.mediaSequence, parsed.hasAds);
}

export function pickVariant(master: ParsedPlaylist, resolution?: string, codecs?: string): MasterVariant | null {
    if (master.variants.length === 0) return null;
    if (resolution) {
        const match = master.variants.find(variant => variant.resolution === resolution);
        if (match) return match;
    }
    if (codecs) {
        const family = codecs.split('.')[0];
        const match = master.variants.find(variant => variant.codecs.includes(family));
        if (match) return match;
    }
    return master.variants[0];
}

export function splicePlaylists(nativeText: string, replacementText: string, state: SpliceState, source: string): string {
    const native = parsePlaylist(nativeText);
    const replacement = parsePlaylist(dropLlHls(replacementText));
    if (replacement.kind !== 'media') return dropLlHls(replacementText);

    const switching = state.lastSource !== '' && state.lastSource !== source;
    const nextSequence = Math.max(state.lastSequence + 1, native.mediaSequence, replacement.mediaSequence);
    const aligned = alignDateTimes(replacement.segments, native, state.lastDateTime);
    const body = serializeMedia(replacement, aligned, nextSequence, switching || replacement.hasAds);
    const last = aligned[aligned.length - 1];
    state.lastSequence = nextSequence + Math.max(aligned.length - 1, 0);
    state.lastDateTime = last?.dateTime || state.lastDateTime;
    state.lastSource = source;
    return body;
}

function alignDateTimes(segments: PlaylistSegment[], native: ParsedPlaylist, lastDateTime: string | null): PlaylistSegment[] {
    const nativeLast = [...native.segments].reverse().find(segment => segment.dateTime)?.dateTime || lastDateTime;
    if (!nativeLast || segments.length === 0) return segments;
    if (segments.some(segment => segment.dateTime)) return segments;
    const start = Date.parse(nativeLast);
    if (!Number.isFinite(start)) return segments;
    let cursor = start;
    return segments.map(segment => {
        const dateTime = new Date(cursor).toISOString();
        cursor += segment.duration * 1000;
        return {
            ...segment,
            dateTime,
            tags: ['#EXT-X-PROGRAM-DATE-TIME:' + dateTime, ...segment.tags.filter(tag => !tag.startsWith('#EXT-X-PROGRAM-DATE-TIME:'))]
        };
    });
}

function serializeMedia(parsed: ParsedPlaylist, segments: PlaylistSegment[], mediaSequence: number, discontinuity: boolean): string {
    const headers = parsed.headerTags.filter(tag =>
        !tag.startsWith('#EXT-X-MEDIA-SEQUENCE:')
        && !tag.startsWith('#EXT-X-PART')
        && !tag.startsWith('#EXT-X-PRELOAD-HINT')
        && !tag.startsWith('#EXT-X-SERVER-CONTROL')
        && !tag.startsWith('#EXT-X-RENDITION-REPORT')
        && tag !== '#EXTM3U'
    );
    const lines = ['#EXTM3U', ...headers.filter(tag => tag.startsWith('#EXT'))];
    if (!lines.some(line => line.startsWith('#EXT-X-VERSION:'))) lines.push('#EXT-X-VERSION:' + parsed.version);
    if (!lines.some(line => line.startsWith('#EXT-X-TARGETDURATION:'))) {
        lines.push('#EXT-X-TARGETDURATION:' + (parsed.targetDuration || 6));
    }
    lines.push('#EXT-X-MEDIA-SEQUENCE:' + mediaSequence);
    if (discontinuity) lines.push('#EXT-X-DISCONTINUITY');
    for (const segment of segments) {
        const tags = segment.tags.filter(tag =>
            !tag.startsWith('#EXT-X-PART')
            && !tag.startsWith('#EXT-X-PRELOAD-HINT')
            && tag !== '#EXT-X-DISCONTINUITY'
        );
        if (!tags.some(tag => tag.startsWith('#EXTINF:'))) {
            tags.push('#EXTINF:' + segment.duration.toFixed(3) + ',' + segment.title);
        }
        lines.push(...tags, segment.uri);
    }
    if (parsed.endList) lines.push('#EXT-X-ENDLIST');
    return lines.join('\n') + '\n';
}

export function channelFromRequest(url: string, tabUrl = ''): string | null {
    try {
        const parsed = new URL(url);
        const hls = parsed.pathname.match(/\/api\/(?:v2\/)?channel\/hls\/([a-z0-9_]{1,25})\.m3u8$/i);
        if (hls) return hls[1].toLowerCase();
    } catch {
        return channelFromTab(tabUrl);
    }
    return channelFromTab(tabUrl);
}

export function channelFromTab(tabUrl: string): string | null {
    try {
        const parsed = new URL(tabUrl);
        const host = parsed.hostname.toLowerCase();
        if (host !== 'twitch.tv' && !host.endsWith('.twitch.tv')) return null;
        const slug = parsed.pathname.split('/').filter(Boolean)[0] || '';
        return /^[a-z0-9_]{1,25}$/.test(slug) ? slug : null;
    } catch {
        return null;
    }
}

export function isMediaPlaylistUrl(url: string): boolean {
    try {
        const parsed = new URL(url);
        return parsed.pathname.endsWith('.m3u8');
    } catch {
        return /\.m3u8(?:$|\?)/i.test(url);
    }
}
