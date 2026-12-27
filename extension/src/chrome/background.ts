import { controller } from '../core/controller.ts';
import { parseRelayUri } from '../core/security.ts';
import { loadSettings, saveSettings } from '../shared/settings.ts';

async function boot(): Promise<void> {
    controller.applySettings(await loadSettings());
}

chrome.runtime.onInstalled.addListener(() => { void boot(); });
chrome.runtime.onStartup.addListener(() => { void boot(); });
void boot();

chrome.storage.onChanged.addListener(() => {
    void loadSettings().then(settings => controller.applySettings(settings));
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    void handle(message, sender).then(sendResponse);
    return true;
});

async function handle(message: Record<string, unknown>, sender: chrome.runtime.MessageSender): Promise<unknown> {
    if (message.type === 'rewrite') {
        const tabId = sender.tab?.id ?? -1;
        const tabUrl = sender.tab?.url || '';
        const result = await controller.rewrite({
            tabId,
            tabUrl,
            url: String(message.url || ''),
            status: Number(message.status || 0),
            contentType: String(message.contentType || ''),
            body: String(message.body || ''),
            requestBody: typeof message.requestBody === 'string' ? message.requestBody : undefined
        });
        return { body: result.body, status: Number(message.status || 200), state: result.state };
    }
    if (message.type === 'get-settings') return loadSettings();
    if (message.type === 'set-settings') {
        const next = await saveSettings(message.patch as Record<string, unknown>);
        controller.applySettings(next);
        if (typeof next.relayUrl === 'string' && next.relayUrl && parseRelayUri(next.relayUrl)) {
            const origin = parseRelayUri(next.relayUrl);
            if (origin && origin.protocol === 'https:') {
                try {
                    await chrome.permissions.request({ origins: [origin.origin + '/*'] });
                } catch { /* popup/options already requested */ }
            }
        }
        return next;
    }
    if (message.type === 'get-status') {
        const tabId = Number(message.tabId);
        return controller.status(tabId);
    }
    if (message.type === 'health-check') {
        controller.relay.configure(controller.settings.relayUrl);
        return controller.relay.healthCheck(fetch);
    }
    return null;
}
