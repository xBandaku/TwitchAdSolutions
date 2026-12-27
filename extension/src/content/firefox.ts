import { installOverlayHiding } from './overlays.ts';

const api = (typeof browser !== 'undefined' && browser ? browser : chrome) as ExtensionApi;

async function start(): Promise<void> {
    try {
        const settings = await api.runtime.sendMessage({ type: 'get-settings' });
        if (settings?.hideOverlays !== false) installOverlayHiding(true);
        api.storage?.onChanged?.addListener((changes: Record<string, { newValue?: unknown }>) => {
            if (changes.hideOverlays) installOverlayHiding(changes.hideOverlays.newValue !== false);
        });
    } catch {
        installOverlayHiding(true);
    }
}

void start();
