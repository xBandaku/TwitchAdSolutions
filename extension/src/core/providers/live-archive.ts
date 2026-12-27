import { detectAds, parsePlaylist, pickVariant } from '../hls-parser.ts';
import { fetchText, gqlRequest, readToken, vodTokenBody, vodUsherUrl } from '../gql.ts';
import { isValidChannel, scrubPlaylist, validateExternalM3u8 } from '../security.ts';
import type { ManifestProvider, ManifestResult, ProviderContext } from '../types.ts';

export class LiveArchiveProvider implements ManifestProvider {
    readonly id = 'live-archive';

    async getManifest(channel: string, context: ProviderContext): Promise<ManifestResult | null> {
        if (!isValidChannel(channel)) return null;
        try {
            const lookup = await gqlRequest(context.fetchImpl, {
                query: 'query($login: String!) { user(login: $login) { stream { archiveVideo { id status } } } }',
                variables: { login: channel }
            }) as { data?: { user?: { stream?: { archiveVideo?: { id?: string; status?: string } | null } } }; errors?: unknown[] };
            if (lookup?.errors?.length) return null;
            const video = lookup?.data?.user?.stream?.archiveVideo;
            if (!video || video.status !== 'RECORDING' || !video.id || !/^\d+$/.test(video.id)) return null;

            const tokenPayload = await gqlRequest(context.fetchImpl, vodTokenBody(video.id));
            const token = readToken(tokenPayload, true);
            if (!token) return null;

            const masterUrl = vodUsherUrl(video.id, token);
            const master = await fetchText(context.fetchImpl, masterUrl);
            if (master.status === 403 || master.status === 401) return null;
            if (master.status !== 200 || !master.text.trimStart().startsWith('#EXTM3U')) return null;
            if (!validateExternalM3u8(master.text, masterUrl).ok) return null;

            const variant = pickVariant(parsePlaylist(master.text), context.resolution, context.codecs || 'avc1');
            if (!variant) return null;
            const mediaUrl = new URL(variant.uri, masterUrl).href;
            const media = await fetchText(context.fetchImpl, mediaUrl);
            if (media.status === 403 || media.status === 401) return null;
            if (media.status !== 200) return null;
            if (!validateExternalM3u8(media.text, mediaUrl).ok) return null;
            if (detectAds(media.text) || media.text.includes('#EXT-X-ENDLIST') || media.text.includes('#EXT-X-KEY')) return null;
            if (!media.text.includes('#EXTINF:')) return null;
            return { playlist: scrubPlaylist(toLiveWindow(media.text)), url: mediaUrl, playerType: 'live-archive' };
        } catch {
            return null;
        }
    }
}

function toLiveWindow(text: string): string {
    const parsed = parsePlaylist(text);
    if (parsed.kind !== 'media' || parsed.segments.length === 0) return text;
    const window = parsed.segments.slice(-4);
    const lines = [
        '#EXTM3U',
        '#EXT-X-VERSION:' + parsed.version,
        '#EXT-X-TARGETDURATION:' + (parsed.targetDuration || 10),
        '#EXT-X-MEDIA-SEQUENCE:' + Math.max(parsed.mediaSequence + parsed.segments.length - window.length, 0)
    ];
    for (const segment of window) {
        lines.push(...segment.tags, segment.uri);
    }
    return lines.join('\n') + '\n';
}
