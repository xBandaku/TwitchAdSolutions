const test = require('node:test');
const assert = require('node:assert/strict');
const { readScript, createScriptContext } = require('./scripts');

const vaftFiles = ['vaft/vaft.user.js', 'vaft/vaft-ublock-origin.js'];
const swapFiles = ['video-swap-new/video-swap-new.user.js', 'video-swap-new/video-swap-new-ublock-origin.js'];
const mainFiles = [...vaftFiles, ...swapFiles];
const ads = '#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",TYPE="MIDROLL"\n#EXT-X-MEDIA-SEQUENCE:100\n'
    + '#EXTINF:2.000,ad\nhttps://fixture.invalid/stitched-ad.ts\n';
const clean = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:99\n#EXTINF:2.000,live\nhttps://fixture.invalid/live.ts\n';
const markedLive = clean.replace('#EXT-X-TARGETDURATION', '#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n#EXT-X-TARGETDURATION');

function harness(file, bindings = {}) {
    const messages = [];
    const context = createScriptContext(readScript(file), {
        console: { log() {}, error() {} }, URL, Request, Response, Headers, Blob,
        AbortController, DOMException, Uint8Array, atob, setTimeout, clearTimeout,
        postMessage: message => messages.push(message),
        maskAsNative: fn => fn,
        postTwitchWorkerMessage() {},
        tasLog() {},
        ...bindings
    });
    return { context, messages };
}

function fetchAdsPayload(adsValue) {
    return {
        data: { fetchAds: { ads: adsValue, error: null, __typename: 'FetchAdsPayload' } }
    };
}

function matchesSelector(node, selector) {
    if (!node) return false;
    if (selector.includes(',')) return selector.split(',').some(part => matchesSelector(node, part.trim()));
    const attrContains = /^(?:([a-z0-9-]+))?\[([^=\]]+)\*="([^"]+)"\]$/i.exec(selector);
    if (attrContains) {
        if (attrContains[1] && String(node.tagName || '').toLowerCase() !== attrContains[1].toLowerCase()) return false;
        const value = node.getAttribute?.(attrContains[2]) ?? node.attributes?.[attrContains[2]] ?? '';
        return String(value).includes(attrContains[3]);
    }
    const attr = /^(?:([a-z0-9-]+))?\[([^=\]]+)="([^"]+)"\]$/i.exec(selector);
    if (attr) {
        if (attr[1] && String(node.tagName || '').toLowerCase() !== attr[1].toLowerCase()) return false;
        return node.getAttribute?.(attr[2]) === attr[3] || node.attributes?.[attr[2]] === attr[3];
    }
    if (selector.startsWith('.')) return String(node.className || '').split(/\s+/).includes(selector.slice(1));
    if (selector.startsWith('#')) return node.id === selector.slice(1);
    const taggedId = /^([a-z0-9-]+)#([a-z0-9_-]+)$/i.exec(selector);
    if (taggedId) return String(node.tagName || '').toLowerCase() === taggedId[1].toLowerCase() && node.id === taggedId[2];
    return String(node.tagName || '').toLowerCase() === selector.toLowerCase();
}

function walk(node, visit) {
    visit(node);
    for (const child of node.children || []) walk(child, visit);
}

function makeDom() {
    const byId = new Map();
    function element(tag, props = {}) {
        const node = {
            tagName: tag.toUpperCase(),
            className: props.className || '',
            id: props.id || '',
            children: [],
            parentElement: null,
            dataset: {},
            attributes: { ...(props.attributes || {}) },
            textContent: props.textContent || '',
            muted: !!props.muted,
            paused: props.paused ?? true,
            currentSrc: props.currentSrc || '',
            src: props.src || '',
            style: {
                display: '',
                displayPriority: '',
                setProperty(name, value, priority = '') {
                    this[name] = value;
                    if (name === 'display') { this.display = value; this.displayPriority = priority || ''; }
                },
                removeProperty(name) {
                    delete this[name];
                    if (name === 'display') { this.display = ''; this.displayPriority = ''; }
                },
                getPropertyPriority(name) { return name === 'display' ? this.displayPriority : ''; }
            },
            contains(other) {
                let current = other;
                while (current) {
                    if (current === this) return true;
                    current = current.parentElement;
                }
                return false;
            },
            getAttribute(name) { return this.attributes[name] ?? null; },
            setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'id') { this.id = String(value); byId.set(this.id, this); } },
            appendChild(child) { child.parentElement = this; this.children.push(child); return child; },
            matches(selector) { return matchesSelector(this, selector); },
            closest(selector) {
                let current = this;
                while (current) {
                    if (matchesSelector(current, selector)) return current;
                    current = current.parentElement;
                }
                return null;
            },
            querySelector(selector) {
                let found = null;
                walk(this, child => { if (!found && child !== this && matchesSelector(child, selector)) found = child; });
                return found;
            },
            querySelectorAll(selector) {
                const found = [];
                walk(this, child => { if (child !== this && matchesSelector(child, selector)) found.push(child); });
                return found;
            },
            pause() { this.paused = true; }
        };
        if (node.id) byId.set(node.id, node);
        return node;
    }
    const body = element('body');
    const document = {
        body,
        location: { href: 'https://www.twitch.tv/fixture' },
        querySelector(selector) {
            if (selector.includes(' ') && !selector.includes(',')) {
                const [ancestorSel, descSel] = selector.trim().split(/\s+/, 2);
                let found = null;
                walk(body, node => {
                    if (!found && matchesSelector(node, ancestorSel)) found = node.querySelector(descSel);
                });
                return found;
            }
            return body.querySelector(selector) || (matchesSelector(body, selector) ? body : null);
        },
        querySelectorAll(selector) { return body.querySelectorAll(selector); },
        getElementsByTagName(name) { return body.querySelectorAll(name); },
        getElementById(id) { return byId.get(id) || null; }
    };
    return { document, element, body };
}

for (const file of mainFiles) {
    test('synthetic resilience: ' + file + ' neutralizes a single FetchAdsService_FetchAds GQL response', async () => {
        const original = new Response(JSON.stringify(fetchAdsPayload([{ id: 'ad-1' }])), {
            status: 200, statusText: 'OK',
            headers: { 'content-type': 'application/json', 'content-length': '120', 'content-encoding': 'gzip', 'x-fixture': 'kept' }
        });
        const window = { fetch: async () => original };
        const { context } = harness(file, { window });
        context.hookFetch();
        const response = await window.fetch('https://gql.twitch.tv/gql', {
            method: 'POST',
            body: JSON.stringify({ operationName: 'FetchAdsService_FetchAds', variables: {} })
        });
        const body = await response.json();
        assert.equal(body.data.fetchAds.ads, null);
        assert.equal(body.data.fetchAds.error, null);
        assert.equal(body.data.fetchAds.__typename, 'FetchAdsPayload');
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('content-length'), null);
        assert.equal(response.headers.get('content-encoding'), null);
        assert.equal(response.headers.get('x-fixture'), 'kept');
    });

    test('synthetic resilience: ' + file + ' neutralizes FetchAdsService_FetchAds inside a GQL batch', async () => {
        const original = new Response(JSON.stringify([
            { data: { currentUser: { id: '1' } } },
            fetchAdsPayload([{ id: 'ad-2' }])
        ]), { status: 200, headers: { 'content-type': 'application/json' } });
        const window = { fetch: async () => original };
        const { context } = harness(file, { window });
        context.hookFetch();
        const response = await window.fetch('https://gql.twitch.tv/gql', {
            method: 'POST',
            body: JSON.stringify([
                { operationName: 'OtherOperation' },
                { operationName: 'FetchAdsService_FetchAds' }
            ])
        });
        const body = await response.json();
        assert.deepEqual(body[0], { data: { currentUser: { id: '1' } } });
        assert.equal(body[1].data.fetchAds.ads, null);
        assert.equal(body[1].data.fetchAds.__typename, 'FetchAdsPayload');
    });

    test('synthetic resilience: ' + file + ' leaves a non-JSON FetchAds response untouched', async () => {
        const original = new Response('not-json', { status: 200, headers: { 'content-type': 'text/plain' } });
        const window = { fetch: async () => original };
        const { context } = harness(file, { window });
        context.hookFetch();
        const response = await window.fetch('https://gql.twitch.tv/gql', {
            method: 'POST',
            body: JSON.stringify({ operationName: 'FetchAdsService_FetchAds' })
        });
        assert.equal(response, original);
        assert.equal(await response.text(), 'not-json');
    });

    test('synthetic resilience: ' + file + ' hides stitched-ad labels, third-party video ads and feedback slots', () => {
        const { document, element, body } = makeDom();
        const player = element('div', { className: 'video-player' });
        const videoRef = element('div', { attributes: { 'data-a-target': 'video-ref' } });
        const playerVideo = element('video', { attributes: { 'aria-label': 'Twitch video player' }, currentSrc: 'blob:https://www.twitch.tv/live' });
        videoRef.appendChild(playerVideo);
        player.appendChild(videoRef);
        const banner = element('div', { className: 'ad-banner' });
        banner.style.display = 'flex';
        const label = element('div', { attributes: { 'data-a-target': 'video-ad-label' }, textContent: 'Ad' });
        banner.appendChild(label);
        player.appendChild(banner);
        const chat = element('div', { className: 'chat-shell' });
        const slot = element('div', { className: 'ad-slot', attributes: { 'aria-label': 'Advertisement' } });
        slot.style.display = 'block';
        const adVideo = element('video', { currentSrc: 'https://gcdn.2mdn.net/ad.mp4', muted: false, paused: false });
        adVideo.style.display = 'inline';
        const flash = element('video', { currentSrc: 'https://cdn.flashtalking.com/spot.mp4', muted: true, paused: false });
        const feedback = element('button', { attributes: { 'aria-label': 'Leave feedback for this Ad' } });
        slot.appendChild(adVideo);
        slot.appendChild(flash);
        slot.appendChild(feedback);
        chat.appendChild(slot);
        body.appendChild(player);
        body.appendChild(chat);
        const bindings = file.startsWith('vaft/')
            ? { document, cachedPlayerRootDiv: player, loggedSdaHide: false, playerBufferState: { inAdBreak: true }, isActivelyStrippingAds: false, playerForMonitoringBuffering: null }
            : { document };
        const { context } = harness(file, bindings);
        if (!file.startsWith('vaft/')) context.hideTwitchAdOverlays.adBreakActive = true;
        context.hideTwitchAdOverlays();
        assert.equal(banner.style.display, 'none');
        assert.equal(banner.dataset.tasStitchedHidden, '1');
        assert.equal(adVideo.dataset.tasAdHidden, '1');
        assert.equal(adVideo.muted, true);
        assert.equal(adVideo.paused, true);
        assert.equal(flash.dataset.tasAdHidden, '1');
        assert.equal(slot.style.display, 'none');
        assert.equal(playerVideo.dataset.tasAdHidden, undefined);
        if (!file.startsWith('vaft/')) context.hideTwitchAdOverlays.adBreakActive = false;
        else bindings.playerBufferState.inAdBreak = false;
        context.hideTwitchAdOverlays();
        assert.equal(banner.dataset.tasStitchedHidden, undefined);
        assert.equal(banner.style.display, 'flex');
        adVideo.currentSrc = 'blob:https://www.twitch.tv/recycled';
        context.hideTwitchAdOverlays();
        assert.equal(adVideo.dataset.tasAdHidden, undefined);
        assert.equal(adVideo.muted, false);
        assert.equal(adVideo.style.display, 'inline');
    });

    test('synthetic resilience: ' + file + ' never hides the main player for an in-player ad feedback button', () => {
        const { document, element, body } = makeDom();
        const player = element('div', { className: 'video-player' });
        const overlay = element('div', { className: 'player-overlay' });
        overlay.style.display = 'block';
        const videoRef = element('div', { attributes: { 'data-a-target': 'video-ref' } });
        const playerVideo = element('video', { attributes: { 'aria-label': 'Twitch video player' }, currentSrc: 'blob:https://www.twitch.tv/live' });
        const feedback = element('button', { attributes: { 'aria-label': 'Leave feedback for this Ad' } });
        videoRef.appendChild(playerVideo);
        overlay.appendChild(videoRef);
        overlay.appendChild(feedback);
        player.appendChild(overlay);
        body.appendChild(player);
        const bindings = file.startsWith('vaft/')
            ? { document, cachedPlayerRootDiv: player, loggedSdaHide: false, playerBufferState: { inAdBreak: true }, isActivelyStrippingAds: false }
            : { document };
        const { context } = harness(file, bindings);
        if (!file.startsWith('vaft/')) context.hideTwitchAdOverlays.adBreakActive = true;
        context.hideTwitchAdOverlays();
        assert.notEqual(overlay.style.display, 'none');
        assert.equal(overlay.dataset.tasAdSlotHidden, undefined);
        assert.notEqual(player.style.display, 'none');
        assert.equal(player.dataset.tasAdSlotHidden, undefined);
        assert.notEqual(playerVideo.style.display, 'none');
        assert.equal(feedback.dataset.tasAdSlotHidden, '1');
    });

    test('synthetic resilience: ' + file + ' hides verified ad CDN videos and leaves other third-party videos alone', () => {
        const { document, element, body } = makeDom();
        const playerVideo = element('video', { attributes: { 'aria-label': 'Twitch video player' }, currentSrc: 'blob:https://www.twitch.tv/live' });
        const clip = element('video', { currentSrc: 'https://example.com/clip.mp4', muted: false, paused: false });
        const amazon = element('video', { currentSrc: 'https://m.media-amazon.com/ad.mp4', muted: false, paused: false });
        const doubleclick = element('video', { currentSrc: 'https://gcdn.2mdn.net/ad.mp4', muted: true, paused: false });
        const flash = element('video', { currentSrc: 'https://cdn.flashtalking.com/spot.mp4', muted: false, paused: false });
        body.appendChild(playerVideo);
        body.appendChild(clip);
        body.appendChild(amazon);
        body.appendChild(doubleclick);
        body.appendChild(flash);
        const { context } = harness(file, { document, cachedPlayerRootDiv: null, loggedSdaHide: false, playerBufferState: { inAdBreak: false } });
        context.hideTwitchAdOverlays();
        assert.equal(clip.dataset.tasAdHidden, undefined);
        assert.equal(clip.muted, false);
        assert.equal(clip.paused, false);
        for (const vid of [amazon, doubleclick, flash]) {
            assert.equal(vid.dataset.tasAdHidden, '1');
            assert.equal(vid.muted, true);
            assert.equal(vid.paused, true);
            assert.equal(vid.style.display, 'none');
        }
        assert.equal(playerVideo.dataset.tasAdHidden, undefined);
    });

    test('synthetic resilience: ' + file + ' leaves a non-200 FetchAds response untouched', async () => {
        const original = new Response(JSON.stringify(fetchAdsPayload([{ id: 'ad-3' }])), {
            status: 503, statusText: 'Unavailable', headers: { 'content-type': 'application/json' }
        });
        const window = { fetch: async () => original };
        const { context } = harness(file, { window });
        context.hookFetch();
        const response = await window.fetch('https://gql.twitch.tv/gql', {
            method: 'POST',
            body: JSON.stringify({ operationName: 'FetchAdsService_FetchAds' })
        });
        assert.equal(response, original);
        assert.equal((await response.json()).data.fetchAds.ads[0].id, 'ad-3');
    });

    test('synthetic resilience: ' + file + ' never hides chat or the status overlay', () => {
        const { document, element, body } = makeDom();
        const player = element('div', { className: 'video-player' });
        const status = element('div', { className: 'tas-adblock-overlay' });
        status.style.display = 'block';
        const label = element('div', { attributes: { 'data-a-target': 'video-ad-label' } });
        status.appendChild(label);
        player.appendChild(status);
        const chat = element('aside', { id: 'live-page-chat', className: 'chat-shell' });
        chat.style.display = 'flex';
        const feedback = element('button', { attributes: { 'aria-label': 'Leave feedback for this Ad' } });
        chat.appendChild(feedback);
        body.appendChild(player);
        body.appendChild(chat);
        const bindings = file.startsWith('vaft/')
            ? { document, cachedPlayerRootDiv: player, loggedSdaHide: false, playerBufferState: { inAdBreak: true }, isActivelyStrippingAds: false }
            : { document };
        const { context } = harness(file, bindings);
        if (!file.startsWith('vaft/')) context.hideTwitchAdOverlays.adBreakActive = true;
        context.hideTwitchAdOverlays();
        assert.equal(chat.style.display, 'flex');
        assert.equal(chat.dataset.tasAdSlotHidden, undefined);
        assert.equal(status.style.display, 'block');
        assert.equal(status.dataset.tasStitchedHidden, undefined);
        assert.equal(player.style.display === 'none', false);
    });

    test('synthetic resilience: ' + file + ' hides a directory banner without blanking the browse page', () => {
        const { document, element, body } = makeDom();
        const root = element('div', { id: 'root' });
        const appShell = element('div', { className: 'app-shell' });
        const nav = element('nav');
        const main = element('main');
        const scroller = element('div', { className: 'root-scrollable' });
        const banner = element('div', {
            id: 'directory-banner',
            attributes: { 'data-a-target': 'browse-banner-ad-slot', 'aria-label': 'Advertisement' }
        });
        banner.style.display = 'block';
        const feedback = element('button', { attributes: { 'aria-label': 'Leave feedback for this Ad' } });
        banner.appendChild(feedback);
        scroller.appendChild(banner);
        main.appendChild(scroller);
        appShell.appendChild(nav);
        appShell.appendChild(main);
        root.appendChild(appShell);
        body.appendChild(root);
        const bindings = file.startsWith('vaft/')
            ? { document, cachedPlayerRootDiv: null, loggedSdaHide: false, playerBufferState: { inAdBreak: false }, isActivelyStrippingAds: false }
            : { document };
        const { context } = harness(file, bindings);
        context.hideTwitchAdOverlays();
        for (const node of [root, appShell, nav, main, scroller]) {
            assert.notEqual(node.style.display, 'none');
            assert.equal(node.dataset.tasAdSlotHidden, undefined);
        }
        assert.equal(banner.style.display, 'none');
        assert.equal(banner.dataset.tasAdSlotHidden, '1');
    });

    test('synthetic resilience: ' + file + ' keeps browse landmarks visible without an ad-slot wrapper', () => {
        const { document, element, body } = makeDom();
        const root = element('div', { id: 'root' });
        const appShell = element('div', { className: 'app-shell' });
        const nav = element('nav');
        const main = element('main');
        const scroller = element('div', { className: 'root-scrollable' });
        const slot = element('div', { className: 'browse-card' });
        slot.style.display = 'block';
        const feedback = element('button', { attributes: { 'aria-label': 'Leave feedback for this Ad' } });
        slot.appendChild(feedback);
        scroller.appendChild(slot);
        main.appendChild(scroller);
        appShell.appendChild(nav);
        appShell.appendChild(main);
        root.appendChild(appShell);
        body.appendChild(root);
        const bindings = file.startsWith('vaft/')
            ? { document, cachedPlayerRootDiv: null, loggedSdaHide: false, playerBufferState: { inAdBreak: false }, isActivelyStrippingAds: false }
            : { document };
        const { context } = harness(file, bindings);
        context.hideTwitchAdOverlays();
        for (const node of [root, appShell, nav, main, scroller]) {
            assert.notEqual(node.style.display, 'none');
            assert.equal(node.dataset.tasAdSlotHidden, undefined);
        }
        assert.notEqual(slot.style.display, 'none');
        assert.equal(slot.dataset.tasAdSlotHidden, undefined);
        assert.equal(feedback.dataset.tasAdSlotHidden, '1');
        assert.equal(feedback.style.display, 'none');
    });

    test('synthetic resilience: ' + file + ' keeps a directory grid visible around a nested button', () => {
        const { document, element, body } = makeDom();
        const root = element('div', { id: 'root' });
        const appShell = element('div', { className: 'app-shell' });
        const nav = element('nav');
        const main = element('main');
        const scroller = element('div', { className: 'root-scrollable' });
        const grid = element('div', { className: 'directory-grid' });
        grid.style.display = 'grid';
        const sibling = element('div', { className: 'browse-card' });
        sibling.style.display = 'block';
        const card = element('div', { className: 'browse-card' });
        card.style.display = 'block';
        const inner = element('div', { className: 'card-body' });
        const deeper = element('div', { className: 'card-actions' });
        const feedback = element('button', { attributes: { 'aria-label': 'Leave feedback for this Ad' } });
        deeper.appendChild(feedback);
        inner.appendChild(deeper);
        card.appendChild(inner);
        grid.appendChild(sibling);
        grid.appendChild(card);
        scroller.appendChild(grid);
        main.appendChild(scroller);
        appShell.appendChild(nav);
        appShell.appendChild(main);
        root.appendChild(appShell);
        body.appendChild(root);
        const bindings = file.startsWith('vaft/')
            ? { document, cachedPlayerRootDiv: null, loggedSdaHide: false, playerBufferState: { inAdBreak: false }, isActivelyStrippingAds: false }
            : { document };
        const { context } = harness(file, bindings);
        context.hideTwitchAdOverlays();
        for (const node of [root, appShell, nav, main, scroller, grid, sibling, card, inner, deeper]) {
            assert.notEqual(node.style.display, 'none');
            assert.equal(node.dataset.tasAdSlotHidden, undefined);
        }
        assert.equal(grid.style.display, 'grid');
        assert.equal(sibling.style.display, 'block');
        assert.equal(feedback.dataset.tasAdSlotHidden, '1');
        assert.equal(feedback.style.display, 'none');
    });

    test('synthetic resilience: ' + file + ' keeps a directory grid visible when it holds a hidden ad video', () => {
        const { document, element, body } = makeDom();
        const root = element('div', { id: 'root' });
        const appShell = element('div', { className: 'app-shell' });
        const nav = element('nav');
        const main = element('main');
        const scroller = element('div', { className: 'root-scrollable' });
        const grid = element('div', { className: 'directory-grid' });
        grid.style.display = 'grid';
        const sibling = element('div', { className: 'browse-card' });
        sibling.style.display = 'block';
        const card = element('div', { className: 'browse-card' });
        card.style.display = 'block';
        const inner = element('div', { className: 'card-body' });
        const deeper = element('div', { className: 'card-actions' });
        const adVideo = element('video', { currentSrc: 'https://gcdn.2mdn.net/ad.mp4', muted: false, paused: false });
        adVideo.style.display = 'inline';
        const feedback = element('button', { attributes: { 'aria-label': 'Leave feedback for this Ad' } });
        deeper.appendChild(feedback);
        inner.appendChild(adVideo);
        inner.appendChild(deeper);
        card.appendChild(inner);
        grid.appendChild(sibling);
        grid.appendChild(card);
        scroller.appendChild(grid);
        main.appendChild(scroller);
        appShell.appendChild(nav);
        appShell.appendChild(main);
        root.appendChild(appShell);
        body.appendChild(root);
        const bindings = file.startsWith('vaft/')
            ? { document, cachedPlayerRootDiv: null, loggedSdaHide: false, playerBufferState: { inAdBreak: false }, isActivelyStrippingAds: false }
            : { document };
        const { context } = harness(file, bindings);
        context.hideTwitchAdOverlays();
        for (const node of [root, appShell, nav, main, scroller, grid, sibling, card, inner, deeper]) {
            assert.notEqual(node.style.display, 'none');
            assert.equal(node.dataset.tasAdSlotHidden, undefined);
        }
        assert.equal(grid.style.display, 'grid');
        assert.equal(sibling.style.display, 'block');
        assert.equal(card.style.display, 'block');
        assert.equal(adVideo.dataset.tasAdHidden, '1');
        assert.equal(adVideo.style.display, 'none');
        assert.equal(feedback.dataset.tasAdSlotHidden, '1');
        assert.equal(feedback.style.display, 'none');
    });

    test('synthetic resilience: ' + file + ' keeps the browse column visible after channel navigation', () => {
        const { document, element, body } = makeDom();
        const root = element('div', { id: 'root' });
        const appShell = element('div', { className: 'app-shell' });
        const nav = element('nav');
        const miniPlayer = element('div', { className: 'video-player' });
        const playerVideo = element('video', { attributes: { 'aria-label': 'Twitch video player' }, currentSrc: 'blob:https://www.twitch.tv/live' });
        miniPlayer.appendChild(playerVideo);
        const browseColumn = element('div', { className: 'browse-column' });
        browseColumn.style.display = 'block';
        const main = element('main');
        const scroller = element('div', { className: 'root-scrollable' });
        const banner = element('div', {
            id: 'directory-banner',
            attributes: { 'data-a-target': 'browse-banner-ad-slot', 'aria-label': 'Advertisement' }
        });
        banner.style.display = 'block';
        const feedback = element('button', { attributes: { 'aria-label': 'Leave feedback for this Ad' } });
        banner.appendChild(feedback);
        scroller.appendChild(banner);
        main.appendChild(scroller);
        browseColumn.appendChild(main);
        appShell.appendChild(nav);
        appShell.appendChild(miniPlayer);
        appShell.appendChild(browseColumn);
        root.appendChild(appShell);
        body.appendChild(root);
        const bindings = file.startsWith('vaft/')
            ? { document, cachedPlayerRootDiv: miniPlayer, loggedSdaHide: false, playerBufferState: { inAdBreak: false }, isActivelyStrippingAds: false }
            : { document };
        const { context } = harness(file, bindings);
        context.hideTwitchAdOverlays();
        for (const node of [root, appShell, nav, miniPlayer, browseColumn, main, scroller, playerVideo]) {
            assert.notEqual(node.style.display, 'none');
            assert.equal(node.dataset.tasAdSlotHidden, undefined);
        }
        assert.equal(banner.style.display, 'none');
        assert.equal(banner.dataset.tasAdSlotHidden, '1');
    });

    test('synthetic resilience: ' + file + ' still hides a channel page ad slot beside the player', () => {
        const { document, element, body } = makeDom();
        const root = element('div', { id: 'root' });
        const appShell = element('div', { className: 'app-shell' });
        const nav = element('nav');
        const main = element('main');
        const player = element('div', { className: 'video-player' });
        const playerVideo = element('video', { attributes: { 'aria-label': 'Twitch video player' }, currentSrc: 'blob:https://www.twitch.tv/live' });
        player.appendChild(playerVideo);
        const slot = element('div', { className: 'ad-slot', attributes: { 'aria-label': 'Advertisement' } });
        slot.style.display = 'block';
        const feedback = element('button', { attributes: { 'aria-label': 'Leave feedback for this Ad' } });
        slot.appendChild(feedback);
        main.appendChild(player);
        main.appendChild(slot);
        appShell.appendChild(nav);
        appShell.appendChild(main);
        root.appendChild(appShell);
        body.appendChild(root);
        const bindings = file.startsWith('vaft/')
            ? { document, cachedPlayerRootDiv: player, loggedSdaHide: false, playerBufferState: { inAdBreak: true }, isActivelyStrippingAds: false }
            : { document };
        const { context } = harness(file, bindings);
        if (!file.startsWith('vaft/')) context.hideTwitchAdOverlays.adBreakActive = true;
        context.hideTwitchAdOverlays();
        assert.equal(slot.style.display, 'none');
        assert.equal(slot.dataset.tasAdSlotHidden, '1');
        assert.notEqual(player.style.display, 'none');
        assert.equal(player.dataset.tasAdSlotHidden, undefined);
        assert.notEqual(main.style.display, 'none');
        assert.equal(main.dataset.tasAdSlotHidden, undefined);
        assert.notEqual(playerVideo.style.display, 'none');
    });
}

for (const file of swapFiles) {
    test('synthetic resilience: ' + file + ' skips early reload on an all-ad preroll with no clean playlist', () => {
        const { context, messages } = harness(file);
        const stream = context.createStreamInfo('fixture', '');
        context.StreamInfos.fixture = stream;
        context.ActiveStreamInfo = stream;
        context.EarlyReloadPollThreshold = 5;
        context.stripAdSegments(ads, false, stream);
        assert.equal(stream.RecoverySegments.length, 0);
        assert.equal(stream.EarlyReloadTriggered, false);
        assert.equal(messages.some(message => message.key === 'UboReloadPlayer'), false);
        stream.LastCleanNativeM3U8 = clean;
        stream.LastCleanNativePlaylistAt = Date.now();
        stream.ConsecutiveAllStrippedPolls = 0;
        context.stripAdSegments(ads, false, stream);
        assert.equal(stream.EarlyReloadTriggered, true);
        assert.equal(messages.some(message => message.key === 'UboReloadPlayer' && message.kind === 'early'), true);
    });
}

for (const file of vaftFiles) {
    test('synthetic resilience: ' + file + ' logs the committed backup type for the last-resort fallback', async () => {
        const logs = [];
        const { context } = harness(file);
        context.console.log = line => logs.push(String(line));
        context.KeepBackupSessions = false;
        const url = 'https://fixture.invalid/native.m3u8';
        const stream = context.createStreamInfo('fixture', '', '');
        Object.assign(stream, { IsShowingAd: true, HasConfirmedAdAttrs: true, ActiveBackupPlayerType: 'site', ActiveBackupWasClean: false });
        stream.Urls[url] = { Resolution: '1920x1080', FrameRate: 60, Codecs: 'avc1.4d4028' };
        context.StreamInfosByUrl[url] = stream;
        context.StreamInfos.fixture = stream;
        context.ActiveStreamInfo = stream;
        context.getAccessToken = async (channel, type) => new Response(JSON.stringify({
            data: { streamPlaybackAccessToken: { signature: 'fixture', value: type } }
        }));
        const realFetch = async input => {
            const requestUrl = new URL(String(input));
            if (requestUrl.hostname === 'usher.ttvnw.net') {
                const type = requestUrl.searchParams.get('token');
                return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,FRAME-RATE=60,CODECS="avc1.4d4028"\nhttps://fixture.invalid/' + type + '.m3u8\n');
            }
            return new Response(markedLive);
        };
        await context.processM3U8(url, markedLive, realFetch);
        const line = logs.find(entry => entry.includes('as last-resort fallback'));
        assert.ok(line, 'last-resort fallback was logged');
        assert.match(line, new RegExp('taking ' + stream.ActiveBackupPlayerType + ' as last-resort fallback'));
        assert.equal(stream.ActiveBackupPlayerType, 'site');
    });
}
