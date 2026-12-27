import { channelFromTab } from '../core/hls-parser.ts';
import { parseRelayUri } from '../core/security.ts';
import type { ExtensionSettings, TabStatus } from '../core/types.ts';

const api = (typeof browser !== 'undefined' && browser ? browser : chrome) as ExtensionApi;

function el<T extends HTMLElement>(id: string): T {
    return document.getElementById(id) as T;
}

async function activeTab(): Promise<{ id?: number; url?: string }> {
    const tabs = await api.tabs.query({ active: true, currentWindow: true });
    return tabs[0] || {};
}

async function refresh(): Promise<void> {
    const tab = await activeTab();
    const channel = tab.url ? channelFromTab(tab.url) : null;
    el('channel').textContent = channel ? channel : 'No Twitch channel';
    const settings = await api.runtime.sendMessage({ type: 'get-settings' }) as ExtensionSettings;
    (el('paused') as HTMLInputElement).checked = settings.paused;
    (el('archive') as HTMLInputElement).checked = settings.liveArchive;
    (el('overlays') as HTMLInputElement).checked = settings.hideOverlays;
    (el('relay') as HTMLInputElement).value = settings.relayUrl;
    (el('allow') as HTMLInputElement).checked = !!channel && settings.allowlist.includes(channel);
    (el('allow') as HTMLInputElement).disabled = !channel;
    if (tab.id !== undefined) {
        const status = await api.runtime.sendMessage({ type: 'get-status', tabId: tab.id }) as TabStatus | null;
        el('state').textContent = status?.ui || (settings.paused ? 'Paused' : 'Clean');
    }
}

async function patch(partial: Partial<ExtensionSettings>): Promise<void> {
    await api.runtime.sendMessage({ type: 'set-settings', patch: partial });
    await refresh();
}

el('paused').addEventListener('change', () => { void patch({ paused: (el('paused') as HTMLInputElement).checked }); });
el('archive').addEventListener('change', () => { void patch({ liveArchive: (el('archive') as HTMLInputElement).checked }); });
el('overlays').addEventListener('change', () => { void patch({ hideOverlays: (el('overlays') as HTMLInputElement).checked }); });
el('allow').addEventListener('change', async () => {
    const tab = await activeTab();
    const channel = tab.url ? channelFromTab(tab.url) : null;
    if (!channel) return;
    const settings = await api.runtime.sendMessage({ type: 'get-settings' }) as ExtensionSettings;
    const allowlist = new Set(settings.allowlist);
    if ((el('allow') as HTMLInputElement).checked) allowlist.add(channel);
    else allowlist.delete(channel);
    await patch({ allowlist: [...allowlist] });
});
el('save-relay').addEventListener('click', async () => {
    const value = (el('relay') as HTMLInputElement).value.trim();
    if (value && !parseRelayUri(value)) {
        el('health-result').textContent = 'Relay URL rejected.';
        return;
    }
    const parsed = value ? parseRelayUri(value) : null;
    if (parsed && parsed.protocol === 'https:' && api.permissions?.request) {
        try { await api.permissions.request({ origins: [parsed.origin + '/*'] }); } catch { /* Firefox host perms differ */ }
    }
    await patch({ relayUrl: value });
    el('health-result').textContent = value ? 'Relay saved.' : 'Relay is off until you enter a URL.';
});
el('health').addEventListener('click', async () => {
    const result = await api.runtime.sendMessage({ type: 'health-check' }) as { ok: boolean; reason: string };
    el('health-result').textContent = result.ok ? 'Relay answered.' : 'Relay check failed: ' + result.reason;
});

void refresh();
