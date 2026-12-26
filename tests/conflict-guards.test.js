const assert = require('node:assert/strict');
const vm = require('node:vm');
const { test } = require('node:test');
const { readScript } = require('./scripts');

const blockers = [
    'vaft/vaft.user.js',
    'vaft/vaft-ublock-origin.js',
    'video-swap-new/video-swap-new.user.js',
    'video-swap-new/video-swap-new-ublock-origin.js',
    'strip/strip.user.js'
];

function blockerHarness(existingVersion) {
    const logs = [];
    const storage = new Map();
    const localStorage = {
        getItem: key => storage.has(key) ? storage.get(key) : null,
        setItem: (key, value) => storage.set(key, String(value)),
        removeItem: key => storage.delete(key)
    };
    function XMLHttpRequest() {}
    XMLHttpRequest.prototype.open = function() {};
    const window = {
        frameElement: null,
        fetch: async () => new Response('{}'),
        Worker: function Worker() {},
        addEventListener() {},
        location: new URL('https://www.twitch.tv/channel'),
        localStorage,
        navigator: { userAgent: 'Chrome/156.0' },
        console: { log: (...args) => logs.push(args.map(String).join(' ')) },
        URL, Request, Response, Headers, Blob, XMLHttpRequest,
        MutationObserver: class { observe() {} disconnect() {} },
        setTimeout() { return 1; },
        clearTimeout() {},
        setInterval() { return 1; },
        clearInterval() {}
    };
    window.window = window;
    window.self = window;
    window.globalThis = window;
    window.document = {
        location: window.location,
        readyState: 'loading',
        hidden: false,
        documentElement: { appendChild() {} },
        head: { appendChild() {} },
        body: { appendChild() {} },
        addEventListener() {},
        getElementById() { return null; },
        createElement() {
            return { style: {}, textContent: '', appendChild() {}, setAttribute() {}, addEventListener() {} };
        },
        querySelector() { return null; }
    };
    if (existingVersion !== undefined) window.twitchAdSolutionsVersion = existingVersion;
    const context = vm.createContext(window);
    return {
        window, logs,
        load: file => vm.runInContext(readScript(file), context)
    };
}

function braveHarness() {
    const window = {
        frameElement: null,
        fetch: async () => new Response('{"errors":[{"message":"failed integrity check"}]}')
    };
    const navigator = {
        userAgent: 'Chrome/156.0 Windows',
        brave: { isBrave: async () => true }
    };
    const context = vm.createContext({
        window, document: { location: new URL('https://www.twitch.tv/channel') },
        navigator, console: { log() {} },
        URL, Request, Response, Headers, DOMException,
        GM_xmlHttpRequest: options => queueMicrotask(() => options.onload({ status: 200, responseText: '{}' })),
        setTimeout, clearTimeout
    });
    return { window, load: file => vm.runInContext(readScript(file), context) };
}

for (const file of blockers) {
    test('synthetic resilience: ' + file + ' skips when any blocker marker is already set', () => {
        const fixture = blockerHarness(1);
        const originalFetch = fixture.window.fetch;
        fixture.load(file);
        assert.equal(fixture.window.twitchAdSolutionsVersion, 1, 'an aborting script must not rewrite the active marker');
        if (file.startsWith('strip/')) {
            assert.ok(fixture.logs.some(message => message.includes('skipping strip')));
        } else {
            assert.equal(fixture.window.fetch, originalFetch, 'a skipped blocker must not hook fetch');
            assert.ok(fixture.logs.some(message => message.includes('CONFLICT')));
        }
    });
}

test('synthetic resilience: strip does not clobber a higher active marker', () => {
    const fixture = blockerHarness(148);
    fixture.load('strip/strip.user.js');
    assert.equal(fixture.window.twitchAdSolutionsVersion, 148);
    assert.ok(fixture.logs.some(message => message.includes('skipping strip')));
});

for (const first of blockers) {
    for (const second of blockers) {
        test('synthetic resilience: ' + second + ' skips after ' + first + ' regardless of version numbers', () => {
            const fixture = blockerHarness();
            fixture.load(first);
            const claimed = fixture.window.twitchAdSolutionsVersion;
            assert.equal(typeof claimed, 'number');
            const hookedFetch = fixture.window.fetch;
            fixture.load(second);
            assert.equal(fixture.window.twitchAdSolutionsVersion, claimed, 'the second blocker must leave the first marker');
            if (!second.startsWith('strip/')) {
                assert.equal(fixture.window.fetch, hookedFetch, 'the second blocker must not wrap fetch again');
            }
        });
    }
}

test('synthetic resilience: Brave userscript installs GM retry after the uBlock diagnostic helper', () => {
    const fixture = braveHarness();
    fixture.load('vaft/twitch-brave-fix-ublock-origin.js');
    assert.equal(fixture.window.twitchBraveFixVersion, 14);
    assert.equal(fixture.window.twitchBraveFixRetryVersion, undefined);
    const diagnosticFetch = fixture.window.fetch;
    fixture.load('vaft/twitch-brave-fix.user.js');
    assert.notEqual(fixture.window.fetch, diagnosticFetch, 'the userscript must add GM retry on top of the uBlock hook');
    assert.equal(fixture.window.twitchBraveFixRetryVersion, 14);
    const hookedFetch = fixture.window.fetch;
    fixture.load('vaft/twitch-brave-fix.user.js');
    fixture.load('vaft/twitch-brave-fix-ublock-origin.js');
    assert.equal(fixture.window.fetch, hookedFetch, 'a second load of either helper must not wrap fetch again');
});

test('synthetic resilience: Brave uBlock helper skips after the userscript retry transport', () => {
    const fixture = braveHarness();
    fixture.load('vaft/twitch-brave-fix.user.js');
    const hookedFetch = fixture.window.fetch;
    assert.equal(fixture.window.twitchBraveFixRetryVersion, 14);
    fixture.load('vaft/twitch-brave-fix-ublock-origin.js');
    fixture.load('vaft/twitch-brave-fix.user.js');
    assert.equal(fixture.window.fetch, hookedFetch, 'the uBlock helper must not wrap fetch after the userscript');
});
