import { detectAds } from '../hls-parser.ts';
import {
    buildRelayHeaders,
    isValidChannel,
    parseRelayUri,
    relayRequestUrl,
    safeFetchInit,
    scrubPlaylist,
    validateExternalM3u8
} from '../security.ts';
import type { ManifestProvider, ManifestResult, ProviderContext } from '../types.ts';

const RELAY_TIMEOUT_MS = 1500;
const BREAKER_FAILURES = 3;
const BREAKER_COOLDOWN_MS = 30000;

export class ByoRelayProvider implements ManifestProvider {
    readonly id = 'byo-relay';
    private failures = 0;
    private openUntil = 0;
    private relayUrl: string;

    constructor(relayUrl = '') {
        this.relayUrl = relayUrl.trim();
    }

    configure(relayUrl: string): void {
        this.relayUrl = relayUrl.trim();
        this.failures = 0;
        this.openUntil = 0;
    }

    get enabled(): boolean {
        return this.relayUrl.length > 0 && parseRelayUri(this.relayUrl) !== null;
    }

    circuitOpen(now = Date.now()): boolean {
        return now < this.openUntil;
    }

    async healthCheck(fetchImpl: typeof fetch = fetch): Promise<{ ok: boolean; reason: string }> {
        const relay = parseRelayUri(this.relayUrl);
        if (!this.relayUrl) return { ok: false, reason: 'no relay configured' };
        if (!relay) return { ok: false, reason: 'relay URL rejected' };
        try {
            const probe = new URL(relay.href);
            probe.searchParams.set('health', '1');
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), RELAY_TIMEOUT_MS);
            try {
                const response = await fetchImpl(probe.href, safeFetchInit({
                    method: 'GET',
                    headers: buildRelayHeaders(),
                    signal: controller.signal
                }));
                return { ok: response.ok, reason: response.ok ? 'ok' : 'HTTP ' + response.status };
            } finally {
                clearTimeout(timer);
            }
        } catch (error) {
            return { ok: false, reason: error instanceof Error ? error.message : 'health check failed' };
        }
    }

    async getManifest(channel: string, context: ProviderContext): Promise<ManifestResult | null> {
        if (!this.enabled || !isValidChannel(channel)) return null;
        if (this.circuitOpen(context.now())) return null;
        const relay = parseRelayUri(this.relayUrl);
        const requestUrl = relay ? relayRequestUrl(relay, channel) : null;
        if (!requestUrl) return null;

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), RELAY_TIMEOUT_MS);
        try {
            const response = await context.fetchImpl(requestUrl.href, safeFetchInit({
                method: 'GET',
                headers: buildRelayHeaders(),
                signal: controller.signal
            }));
            if (response.status !== 200) {
                this.trip(context.now());
                return null;
            }
            const text = await response.text();
            const playlistUrl = response.url || requestUrl.href;
            const checked = validateExternalM3u8(text, playlistUrl.startsWith('https://') ? playlistUrl : undefined);
            if (!checked.ok || detectAds(text) || !text.includes('#EXTINF:')) {
                this.trip(context.now());
                return null;
            }
            this.failures = 0;
            return { playlist: scrubPlaylist(text), url: playlistUrl, playerType: 'byo-relay' };
        } catch {
            this.trip(context.now());
            return null;
        } finally {
            clearTimeout(timer);
        }
    }

    private trip(now: number): void {
        this.failures += 1;
        if (this.failures >= BREAKER_FAILURES) {
            this.openUntil = now + BREAKER_COOLDOWN_MS;
            this.failures = 0;
        }
    }
}
