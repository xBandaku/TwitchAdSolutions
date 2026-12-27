interface FetchAdsPayload {
    data?: {
        fetchAds?: {
            ads?: unknown;
            error?: unknown;
            __typename?: unknown;
            [key: string]: unknown;
        } | null;
        [key: string]: unknown;
    } | null;
    errors?: unknown;
    [key: string]: unknown;
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function neutralizeOne(entry: unknown): unknown {
    if (!isObject(entry)) return entry;
    const data = entry.data;
    if (!isObject(data) || !('fetchAds' in data)) return entry;
    const fetchAds = data.fetchAds;
    if (fetchAds === null || fetchAds === undefined) {
        return entry;
    }
    if (!isObject(fetchAds)) return entry;
    return {
        ...entry,
        data: {
            ...data,
            fetchAds: {
                ...fetchAds,
                ads: null
            }
        }
    };
}

export function looksLikeJson(contentType: string, body: string): boolean {
    if (/json/i.test(contentType)) return true;
    const trimmed = body.trim();
    return trimmed.startsWith('{') || trimmed.startsWith('[');
}

export function neutralizeFetchAds(status: number, contentType: string, body: string): string | null {
    if (status !== 200) return null;
    if (!looksLikeJson(contentType, body)) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(body);
    } catch {
        return null;
    }
    if (Array.isArray(parsed)) {
        let changed = false;
        const next = parsed.map(entry => {
            const rewritten = neutralizeOne(entry);
            if (rewritten !== entry) changed = true;
            return rewritten;
        });
        return changed ? JSON.stringify(next) : null;
    }
    if (!isObject(parsed)) return null;
    const rewritten = neutralizeOne(parsed);
    if (rewritten === parsed) return null;
    const fetchAds = (parsed as FetchAdsPayload).data?.fetchAds;
    if (!isObject(fetchAds) && fetchAds !== null) return null;
    return JSON.stringify(rewritten);
}

export function isFetchAdsRequest(url: string, body?: string): boolean {
    if (!/gql\.twitch\.tv\/gql/i.test(url) && !url.includes('/gql')) return false;
    if (!body) return /FetchAdsService_FetchAds|fetchAds/i.test(url);
    return body.includes('FetchAdsService_FetchAds') || body.includes('fetchAds');
}

export function isGqlUrl(url: string): boolean {
    try {
        const parsed = new URL(url);
        return parsed.protocol === 'https:' && parsed.hostname === 'gql.twitch.tv' && parsed.pathname === '/gql';
    } catch {
        return false;
    }
}
