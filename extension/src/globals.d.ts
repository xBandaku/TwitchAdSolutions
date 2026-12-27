interface FirefoxFilterResponseData {
    ondata: ((event: { data: ArrayBuffer }) => void) | null;
    onstop: (() => void) | null;
    onerror: (() => void) | null;
    write: (data: Uint8Array | ArrayBuffer) => void;
    close: () => void;
    disconnect: () => void;
}

interface FirefoxWebRequest {
    filterResponseData(requestId: string): FirefoxFilterResponseData;
    onBeforeRequest: {
        addListener(
            callback: (details: {
                requestId: string;
                url: string;
                tabId: number;
                requestBody?: { raw?: Array<{ bytes?: ArrayBuffer }> };
            }) => void,
            filter: { urls: string[] },
            extra?: string[]
        ): void;
    };
}

interface ExtensionApi {
    webRequest: FirefoxWebRequest;
    storage: typeof chrome.storage;
    runtime: typeof chrome.runtime;
    tabs: {
        get(tabId: number): Promise<{ url?: string }>;
        query(query: { active: boolean; currentWindow: boolean }): Promise<Array<{ id?: number; url?: string }>>;
    };
    permissions?: {
        request(permissions: { origins: string[] }): Promise<boolean>;
    };
}

declare const browser: ExtensionApi | undefined;
