import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installOverlayHiding, isFeedbackSlot, isProtected } from '../src/content/overlays.ts';

test('overlay helpers refuse to hide protected player and chat nodes', () => {
    const video = {
        matches: (selector: string) => selector === '#primaryVideo' || selector.includes('video-ref'),
        closest: () => null,
        id: 'primaryVideo'
    } as unknown as Element;
    assert.equal(isProtected(video), true);
    const slot = {
        matches: () => false,
        closest: () => null,
        textContent: 'Leave feedback for this Ad'
    } as unknown as Element;
    assert.equal(isFeedbackSlot(slot), true);
});

class FakeStyle {
    private readonly props = new Map<string, { value: string; priority: string }>();
    display = 'block';
    getPropertyValue(name: string): string {
        return this.props.get(name)?.value ?? (name === 'display' ? this.display : '');
    }
    getPropertyPriority(name: string): string {
        return this.props.get(name)?.priority ?? '';
    }
    setProperty(name: string, value: string, priority = ''): void {
        this.props.set(name, { value, priority });
        if (name === 'display') this.display = value;
    }
    removeProperty(name: string): void {
        this.props.delete(name);
        if (name === 'display') this.display = '';
    }
}

class FakeElement {
    readonly style = new FakeStyle();
    children: FakeElement[] = [];
    id = '';
    tagName = 'DIV';
    textContent = '';
    childElementCount = 0;
    parent: FakeElement | null = null;
    attrs: Record<string, string>;
    constructor(attrs: Record<string, string> = {}) { this.attrs = attrs; }
    matches(selector: string): boolean {
        if (selector.startsWith('[') && selector.endsWith(']')) {
            const [key, raw] = selector.slice(1, -1).split('=');
            return this.attrs[key] === raw.replace(/"/g, '');
        }
        if (selector.startsWith('#')) return this.id === selector.slice(1);
        return this.tagName.toLowerCase() === selector;
    }
    closest(): FakeElement | null { return null; }
    querySelectorAll(selector: string): FakeElement[] {
        const found: FakeElement[] = [];
        const visit = (node: FakeElement) => {
            if (selector.split(',').some(part => node.matches(part.trim()) || (part.trim() === 'video' && node.tagName === 'VIDEO') || (['button', 'span', 'div', 'a'].includes(part.trim()) && node.tagName === part.trim().toUpperCase()))) {
                found.push(node);
            }
            node.children.forEach(visit);
        };
        this.children.forEach(visit);
        return found;
    }
    appendChild(node: FakeElement): FakeElement {
        node.parent = this;
        this.children.push(node);
        return node;
    }
    remove(): void {
        if (!this.parent) return;
        this.parent.children = this.parent.children.filter(child => child !== this);
        this.parent = null;
    }
}

test('overlay toggle-off restores previously hidden nodes', () => {
    const root = new FakeElement();
    const label = new FakeElement({ 'data-a-target': 'video-ad-label' });
    label.style.display = 'inline';
    root.appendChild(label);
    const observers: Array<{ disconnected: boolean }> = [];
    const fakeDocument = {
        documentElement: root,
        getElementById: (id: string) => root.children.find(child => child.id === id) ?? null,
        createElement: () => new FakeElement(),
        querySelectorAll: (selector: string) => root.querySelectorAll(selector)
    };
    const previous = {
        document: globalThis.document,
        MutationObserver: globalThis.MutationObserver,
        location: globalThis.location
    };
    Object.assign(globalThis, {
        document: fakeDocument,
        location: { href: 'https://www.twitch.tv/streamerhouse' },
        MutationObserver: class {
            disconnected = false;
            observe(): void {}
            disconnect(): void { this.disconnected = true; observers.push(this); }
        }
    });
    try {
        installOverlayHiding(true);
        assert.equal(label.style.display, 'none');
        installOverlayHiding(false);
        assert.equal(label.style.display, 'inline');
        assert.equal(observers.some(entry => entry.disconnected), true);
        installOverlayHiding(true);
        assert.equal(label.style.display, 'none');
    } finally {
        Object.assign(globalThis, previous);
    }
});
