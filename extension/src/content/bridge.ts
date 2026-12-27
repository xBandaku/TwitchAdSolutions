import { installOverlayHiding } from './overlays.ts';

const api = (typeof browser !== 'undefined' && browser ? browser : chrome) as ExtensionApi;

function connectMainWorld(): void {
    const channel = new MessageChannel();
    window.postMessage('tas-ext-port', '*', [channel.port2]);
    channel.port1.onmessage = async event => {
        const data = event.data || {};
        try {
            const result = await api.runtime.sendMessage({
                type: 'rewrite',
                url: data.payload?.url || data.url,
                status: data.payload?.status || data.status,
                contentType: data.payload?.contentType || data.contentType || '',
                body: data.payload?.body || data.body || '',
                requestBody: data.payload?.requestBody
            });
            channel.port1.postMessage({ id: data.id, body: result?.body, status: result?.status });
        } catch {
            channel.port1.postMessage({ id: data.id });
        }
    };
}

async function start(): Promise<void> {
    connectMainWorld();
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
