import { controller } from '../core/controller.ts';
import { loadSettings, saveSettings } from '../shared/settings.ts';

const api: ExtensionApi = browser ?? {
    webRequest: chrome.webRequest as unknown as FirefoxWebRequest,
    storage: chrome.storage,
    runtime: chrome.runtime,
    tabs: {
        get: async (tabId: number) => chrome.tabs.get(tabId),
        query: async query => chrome.tabs.query(query)
    }
};

async function boot(): Promise<void> {
    controller.applySettings(await loadSettings());
}

void boot();
api.storage.onChanged.addListener(() => {
    void loadSettings().then(settings => controller.applySettings(settings));
});

function decode(chunks: Uint8Array[]): string {
    const size = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return new TextDecoder('utf-8').decode(bytes);
}

function shouldFilter(url: string): boolean {
    return /\.m3u8(?:$|\?)/i.test(url) || /https:\/\/gql\.twitch\.tv\/gql/i.test(url);
}

api.webRequest.onBeforeRequest.addListener(details => {
    if (!shouldFilter(details.url) || details.tabId < 0) return;
    const filter = api.webRequest.filterResponseData(details.requestId);
    const chunks: Uint8Array[] = [];
    filter.ondata = event => { chunks.push(new Uint8Array(event.data)); };
    filter.onstop = () => {
        const body = decode(chunks);
        const requestBody = details.requestBody?.raw?.[0]?.bytes
            ? new TextDecoder().decode(details.requestBody.raw[0].bytes)
            : undefined;
        void api.tabs.get(details.tabId).then(tab => controller.rewrite({
            tabId: details.tabId,
            tabUrl: tab.url || '',
            url: details.url,
            status: 200,
            contentType: new URL(details.url).pathname.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'application/json',
            body,
            requestBody
        })).then(result => {
            filter.write(new TextEncoder().encode(result.changed ? result.body : body));
            filter.close();
        }).catch(() => {
            filter.write(new TextEncoder().encode(body));
            filter.close();
        });
    };
    filter.onerror = () => { try { filter.disconnect(); } catch { /* already closed */ } };
}, { urls: ['https://*.ttvnw.net/*', 'https://gql.twitch.tv/*', 'https://*.twitch.tv/*'] }, ['blocking']);

api.runtime.onMessage.addListener((message: Record<string, unknown>, sender: { tab?: { id?: number } }) => {
    return handle(message, sender);
});

async function handle(message: Record<string, unknown>, sender: { tab?: { id?: number } }): Promise<unknown> {
    if (message.type === 'get-settings') return loadSettings();
    if (message.type === 'set-settings') {
        const next = await saveSettings(message.patch as Record<string, unknown>);
        controller.applySettings(next);
        return next;
    }
    if (message.type === 'get-status') return controller.status(Number(message.tabId ?? sender.tab?.id ?? -1));
    if (message.type === 'health-check') return controller.relay.healthCheck(fetch);
    if (message.type === 'rewrite') {
        return controller.rewrite({
            tabId: sender.tab?.id ?? -1,
            tabUrl: '',
            url: String(message.url || ''),
            status: Number(message.status || 0),
            contentType: String(message.contentType || ''),
            body: String(message.body || '')
        });
    }
    return null;
}
