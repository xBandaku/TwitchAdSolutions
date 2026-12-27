import { detectAds, parsePlaylist, pickVariant } from '../hls-parser.ts';
import { fetchText, gqlRequest, liveTokenBody, liveUsherUrl, parseBackupCandidate, readToken } from '../gql.ts';
import { isValidChannel, scrubPlaylist, validateExternalM3u8 } from '../security.ts';
import type { ManifestProvider, ManifestResult, ProviderContext } from '../types.ts';

export const LOCAL_BACKUP_TYPES = ['site-IOS', 'embed', 'popout', 'autoplay', 'channel_home_live', 'site-android'] as const;

export class LocalBackupProvider implements ManifestProvider {
    readonly id = 'local-backup';

    async getManifest(channel: string, context: ProviderContext): Promise<ManifestResult | null> {
        if (!isValidChannel(channel)) return null;
        for (const candidate of LOCAL_BACKUP_TYPES) {
            try {
                const parsed = parseBackupCandidate(candidate);
                const tokenPayload = await gqlRequest(
                    context.fetchImpl,
                    liveTokenBody(channel, parsed.playerType, parsed.platform)
                );
                const token = readToken(tokenPayload, false);
                if (!token) continue;
                const masterUrl = liveUsherUrl(channel, token, candidate);
                const master = await fetchText(context.fetchImpl, masterUrl);
                if (master.status !== 200 || !master.text.trimStart().startsWith('#EXTM3U')) continue;
                const masterCheck = validateExternalM3u8(master.text, masterUrl);
                if (!masterCheck.ok) continue;
                const variant = pickVariant(parsePlaylist(master.text), context.resolution, context.codecs);
                if (!variant) continue;
                const mediaUrl = new URL(variant.uri, masterUrl).href;
                const media = await fetchText(context.fetchImpl, mediaUrl);
                if (media.status !== 200) continue;
                const mediaCheck = validateExternalM3u8(media.text, mediaUrl);
                if (!mediaCheck.ok) continue;
                if (detectAds(media.text)) continue;
                if (!media.text.includes('#EXTINF:')) continue;
                return { playlist: scrubPlaylist(media.text), url: mediaUrl, playerType: candidate };
            } catch {
                continue;
            }
        }
        return null;
    }
}
