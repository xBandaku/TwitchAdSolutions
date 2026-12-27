export type PlaybackState =
    | 'LOCAL'
    | 'LOCAL_BACKUP'
    | 'LIVE_ARCHIVE'
    | 'BYO_RELAY'
    | 'FALLBACK'
    | 'ALLOWED'
    | 'PAUSED';

export type UiState = 'Clean' | 'Local Backup' | 'Live Archive' | 'BYO Relay' | 'Paused' | 'Fallback' | 'Allowed';

export interface ExtensionSettings {
    paused: boolean;
    allowlist: string[];
    liveArchive: boolean;
    hideOverlays: boolean;
    relayUrl: string;
}

export const DEFAULT_SETTINGS: ExtensionSettings = {
    paused: false,
    allowlist: [],
    liveArchive: true,
    hideOverlays: true,
    relayUrl: ''
};

export interface TabStatus {
    tabId: number;
    channel: string;
    state: PlaybackState;
    ui: UiState;
    updatedAt: number;
}

export interface ManifestResult {
    playlist: string;
    url: string;
    playerType?: string;
}

export interface ProviderContext {
    fetchImpl: typeof fetch;
    now: () => number;
    resolution?: string;
    codecs?: string;
}

export interface ManifestProvider {
    readonly id: string;
    getManifest(channel: string, context: ProviderContext): Promise<ManifestResult | null>;
}

export const STATE_UI: Record<PlaybackState, UiState> = {
    LOCAL: 'Clean',
    LOCAL_BACKUP: 'Local Backup',
    LIVE_ARCHIVE: 'Live Archive',
    BYO_RELAY: 'BYO Relay',
    FALLBACK: 'Fallback',
    ALLOWED: 'Allowed',
    PAUSED: 'Paused'
};

export const TWITCH_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
export const PLAYBACK_TOKEN_HASH = 'ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9';
