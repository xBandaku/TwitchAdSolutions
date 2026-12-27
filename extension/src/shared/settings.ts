import { DEFAULT_SETTINGS, type ExtensionSettings } from '../core/types.ts';

const api = (typeof browser !== 'undefined' && browser ? browser : chrome) as ExtensionApi;

export async function loadSettings(): Promise<ExtensionSettings> {
    const stored = await api.storage.local.get({ ...DEFAULT_SETTINGS });
    return {
        paused: stored.paused === true,
        allowlist: Array.isArray(stored.allowlist) ? stored.allowlist.filter((item: unknown) => typeof item === 'string') : [],
        liveArchive: stored.liveArchive !== false,
        hideOverlays: stored.hideOverlays !== false,
        relayUrl: typeof stored.relayUrl === 'string' ? stored.relayUrl : ''
    };
}

export async function saveSettings(patch: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
    const next = { ...(await loadSettings()), ...patch };
    await api.storage.local.set(next);
    return next;
}
