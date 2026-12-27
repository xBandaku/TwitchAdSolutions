import { neutralizeFetchAds, isGqlUrl } from './fetch-ads.ts';
import {
    channelFromRequest,
    detectAds,
    dropLlHls,
    parsePlaylist,
    splicePlaylists,
    stripAdSegments,
    type SpliceState
} from './hls-parser.ts';
import { ByoRelayProvider } from './providers/byo-relay.ts';
import { LiveArchiveProvider } from './providers/live-archive.ts';
import { LocalBackupProvider } from './providers/local-backup.ts';
import { scrubPlaylist } from './security.ts';
import { nextState, StateRegistry, uiState } from './state-machine.ts';
import { DEFAULT_SETTINGS, type ExtensionSettings, type PlaybackState, type TabStatus } from './types.ts';

export interface RewriteRequest {
    tabId: number;
    tabUrl: string;
    url: string;
    status: number;
    contentType: string;
    body: string;
    requestBody?: string;
}

export interface RewriteResult {
    body: string;
    changed: boolean;
    state: PlaybackState;
}

export class ExtensionController {
    readonly registry = new StateRegistry();
    readonly backup = new LocalBackupProvider();
    readonly archive = new LiveArchiveProvider();
    readonly relay = new ByoRelayProvider();
    settings: ExtensionSettings = { ...DEFAULT_SETTINGS, allowlist: [] };
    fetchImpl: typeof fetch = fetch;
    now: () => number = () => Date.now();
    private readonly splices = new Map<string, SpliceState>();

    applySettings(settings: Partial<ExtensionSettings>): void {
        this.settings = {
            ...this.settings,
            ...settings,
            allowlist: settings.allowlist ? [...settings.allowlist] : this.settings.allowlist
        };
        this.relay.configure(this.settings.relayUrl);
    }

    status(tabId: number): TabStatus | null {
        const machine = this.registry.get(tabId);
        if (!machine) return null;
        return {
            tabId,
            channel: machine.channel,
            state: machine.state,
            ui: uiState(machine.state),
            updatedAt: this.now()
        };
    }

    async rewrite(request: RewriteRequest): Promise<RewriteResult> {
        if (isGqlUrl(request.url) || request.url.includes('gql.twitch.tv')) {
            const neutralized = neutralizeFetchAds(request.status, request.contentType, request.body);
            if (neutralized !== null) {
                return { body: neutralized, changed: true, state: this.registry.get(request.tabId)?.state || 'LOCAL' };
            }
            return { body: request.body, changed: false, state: this.registry.get(request.tabId)?.state || 'LOCAL' };
        }

        if (!request.url.includes('.m3u8') || request.status !== 200) {
            return { body: request.body, changed: false, state: this.registry.get(request.tabId)?.state || 'LOCAL' };
        }

        const channel = channelFromRequest(request.url, request.tabUrl) || '';
        const parsed = parsePlaylist(request.body);
        if (parsed.kind === 'master') {
            const scrubbed = scrubPlaylist(request.body);
            return { body: scrubbed, changed: scrubbed !== request.body, state: this.mark(request.tabId, channel, 'LOCAL') };
        }

        const allowed = channel !== '' && this.settings.allowlist.includes(channel);
        if (this.settings.paused || allowed) {
            const state = nextState({
                paused: this.settings.paused,
                allowed,
                nativeHasAds: false,
                backupAvailable: false,
                archiveAvailable: false,
                relayAvailable: false
            });
            this.mark(request.tabId, channel, state);
            return { body: request.body, changed: false, state };
        }

        const nativeHasAds = detectAds(request.body);
        if (!nativeHasAds) {
            const scrubbed = scrubPlaylist(dropLlHls(request.body));
            this.mark(request.tabId, channel, 'LOCAL');
            this.spliceState(request.tabId, channel).lastSource = 'native';
            return { body: scrubbed, changed: scrubbed !== request.body, state: 'LOCAL' };
        }

        const context = { fetchImpl: this.fetchImpl, now: this.now };
        const backup = channel ? await this.backup.getManifest(channel, context) : null;
        if (backup) {
            return this.commit(request, channel, backup.playlist, 'LOCAL_BACKUP', 'backup');
        }

        const archive = this.settings.liveArchive && channel ? await this.archive.getManifest(channel, context) : null;
        if (archive) {
            return this.commit(request, channel, archive.playlist, 'LIVE_ARCHIVE', 'archive');
        }

        const relayed = this.settings.relayUrl && channel ? await this.relay.getManifest(channel, context) : null;
        if (relayed) {
            return this.commit(request, channel, relayed.playlist, 'BYO_RELAY', 'relay');
        }

        const stripped = scrubPlaylist(stripAdSegments(request.body));
        this.mark(request.tabId, channel, 'FALLBACK');
        return { body: stripped, changed: true, state: 'FALLBACK' };
    }

    private commit(request: RewriteRequest, channel: string, playlist: string, state: PlaybackState, source: string): RewriteResult {
        const spliced = splicePlaylists(request.body, playlist, this.spliceState(request.tabId, channel), source);
        this.mark(request.tabId, channel, state);
        return { body: scrubPlaylist(spliced), changed: true, state };
    }

    private mark(tabId: number, channel: string, state: PlaybackState): PlaybackState {
        this.registry.update(tabId, channel, state);
        return state;
    }

    private spliceState(tabId: number, channel: string): SpliceState {
        const key = tabId + ':' + channel;
        let state = this.splices.get(key);
        if (!state) {
            state = { lastSequence: 0, lastDateTime: null, lastSource: '' };
            this.splices.set(key, state);
        }
        return state;
    }
}

export const controller = new ExtensionController();
