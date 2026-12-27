const AD_HOSTS = [
    'media-amazon.com',
    '2mdn.net',
    'doubleclick.net',
    'flashtalking.com',
    'googlesyndication.com',
    'amazon-adsystem.com'
];

const HIDE_SELECTORS = [
    '[data-a-target="video-ad-label"]',
    '[data-test-selector="ad-banner-default-text"]',
    '[data-a-target="video-ad-countdown"]'
];

const PROTECTED = [
    '#primaryVideo',
    'video[data-a-target="video-ref"]',
    '[data-a-target="video-ref"]',
    '.video-player',
    'aside#live-page-chat',
    '.chat-shell'
];

const STYLE_ID = 'tas-ext-overlay-style';
const hidden = new Map<HTMLElement, { value: string; priority: string }>();
let observer: MutationObserver | null = null;

export function isProtected(element: Element): boolean {
    return PROTECTED.some(selector => element.matches(selector) || element.closest(selector) !== null && element.matches('video, .video-player, aside, .chat-shell'));
}

function hostOf(url: string): string {
    try { return new URL(url, location.href).hostname.toLowerCase(); } catch { return ''; }
}

export function isAdCdnVideo(element: Element): boolean {
    if (!(element instanceof HTMLVideoElement) && element.tagName !== 'VIDEO') return false;
    if (isProtected(element) || element.id === 'primaryVideo') return false;
    const video = element as HTMLVideoElement;
    const sources = [video.currentSrc, video.src, ...[...video.querySelectorAll('source')].map(source => source.src)];
    return sources.some(src => AD_HOSTS.some(host => hostOf(src) === host || hostOf(src).endsWith('.' + host)));
}

export function isFeedbackSlot(element: Element): boolean {
    if (isProtected(element)) return false;
    const text = (element.textContent || '').trim();
    return text === 'Leave feedback for this Ad' || text === 'Leave feedback for this ad';
}

function hideNode(node: Element): void {
    if (isProtected(node)) return;
    const element = node as HTMLElement;
    if (!hidden.has(element)) {
        hidden.set(element, {
            value: element.style.getPropertyValue('display'),
            priority: element.style.getPropertyPriority('display')
        });
    }
    element.style.setProperty('display', 'none', 'important');
}

export function hideAdUi(root: ParentNode = document): void {
    for (const selector of HIDE_SELECTORS) {
        root.querySelectorAll(selector).forEach(hideNode);
    }
    root.querySelectorAll('video').forEach(node => {
        if (isAdCdnVideo(node)) hideNode(node);
    });
    root.querySelectorAll('button, span, div, a').forEach(node => {
        if (isFeedbackSlot(node) && (node as HTMLElement).childElementCount === 0) hideNode(node);
    });
}

function restoreHidden(): void {
    for (const [node, prior] of hidden) {
        if (prior.value) node.style.setProperty('display', prior.value, prior.priority);
        else node.style.removeProperty('display');
    }
    hidden.clear();
}

export function installOverlayHiding(enabled: boolean): MutationObserver | null {
    const existing = document.getElementById(STYLE_ID);
    if (!enabled) {
        observer?.disconnect();
        observer = null;
        existing?.remove();
        restoreHidden();
        return null;
    }
    if (!existing) {
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = HIDE_SELECTORS.map(selector => selector + '{display:none!important}').join('');
        document.documentElement.appendChild(style);
    }
    hideAdUi(document);
    if (!observer) {
        observer = new MutationObserver(() => hideAdUi(document));
        observer.observe(document.documentElement, { childList: true, subtree: true });
    }
    return observer;
}
