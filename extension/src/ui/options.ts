import { parseRelayUri } from '../core/security.ts';
import type { ExtensionSettings } from '../core/types.ts';

const api = (typeof browser !== 'undefined' && browser ? browser : chrome) as ExtensionApi;

function el<T extends HTMLElement>(id: string): T {
    return document.getElementById(id) as T;
}

async function refresh(): Promise<void> {
    const settings = await api.runtime.sendMessage({ type: 'get-settings' }) as ExtensionSettings;
    (el('paused') as HTMLInputElement).checked = settings.paused;
    (el('archive') as HTMLInputElement).checked = settings.liveArchive;
    (el('overlays') as HTMLInputElement).checked = settings.hideOverlays;
    (el('relay') as HTMLInputElement).value = settings.relayUrl;
    const list = el('allowlist');
    list.replaceChildren();
    for (const channel of settings.allowlist) {
        const item = document.createElement('li');
        item.textContent = channel + ' ';
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'Remove';
        button.addEventListener('click', async () => {
            await api.runtime.sendMessage({
                type: 'set-settings',
                patch: { allowlist: settings.allowlist.filter(entry => entry !== channel) }
            });
            await refresh();
        });
        item.appendChild(button);
        list.appendChild(item);
    }
}

async function patch(partial: Partial<ExtensionSettings>): Promise<void> {
    await api.runtime.sendMessage({ type: 'set-settings', patch: partial });
    await refresh();
}

el('paused').addEventListener('change', () => { void patch({ paused: (el('paused') as HTMLInputElement).checked }); });
el('archive').addEventListener('change', () => { void patch({ liveArchive: (el('archive') as HTMLInputElement).checked }); });
el('overlays').addEventListener('change', () => { void patch({ hideOverlays: (el('overlays') as HTMLInputElement).checked }); });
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
