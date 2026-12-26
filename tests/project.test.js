const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');
const acorn = require('acorn');
const { root, scripts, readScript, scriptNodes, serializedWorker, createScriptContext } = require('./scripts');

const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).trim().split(/\r?\n/);
const canonical = node => JSON.stringify(node, function(key, value) {
    if (['start', 'end', 'raw'].includes(key)) return undefined;
    // The parsed worker is compared separately because template comments are string values.
    if (this.type === 'VariableDeclarator' && this.id.name === 'newBlobStr' && key === 'init') return { type: 'SerializedWorker' };
    return value;
});

function braveHarness(transport, { brave = true, navigator: navigatorOverrides } = {}) {
    const timers = new Map();
    let timerId = 0;
    const window = { frameElement: null, fetch: async () => new Response('{"errors":[{"message":"failed integrity check"}]}') };
    const navigator = Object.assign({ userAgent: 'Chrome/156.0 Windows' }, navigatorOverrides);
    // Brave exposes navigator.brave even in strict shield modes, so it is the signal the gate and
    // the spoof layer both treat as canonical. Tests opt out to model Chrome / Firefox.
    if (brave) navigator.brave = { isBrave: async () => true };
    const context = vm.createContext({
        window, document: { location: new URL('https://www.twitch.tv/channel') },
        navigator, console: { log() {} },
        URL, Request, Response, Headers, DOMException, GM_xmlHttpRequest: transport,
        setTimeout(callback, delay) { timers.set(++timerId, { callback, delay }); return timerId; },
        clearTimeout(id) { timers.delete(id); }
    });
    return { window, context, timers, load: file => vm.runInContext(readScript(file), context) };
}

test('synthetic resilience: Brave retry preserves binary body bytes and effective headers', async () => {
    const calls = [];
    const fixture = braveHarness(options => {
        calls.push(options);
        queueMicrotask(() => options.onload({ status: 200, responseText: '{}' }));
    });
    fixture.load('vaft/twitch-brave-fix.user.js');
    const bytes = new Uint8Array([0, 128, 255, 65]);
    await fixture.window.fetch('https://gql.twitch.tv/gql', { method: 'POST', body: bytes });
    assert.ok(calls[0].data, 'binary retry body missing');
    assert.deepEqual(Array.from(new Uint8Array(calls[0].data)), Array.from(bytes));
    const request = new Request('https://gql.twitch.tv/gql', {
        method: 'POST', headers: { 'X-Old': 'discard' }, body: 'old'
    });
    await fixture.window.fetch(request, { headers: { 'Content-Type': 'application/json' }, body: '{"new":true}' });
    assert.equal(calls[1].data, '{"new":true}');
    assert.ok(!Object.keys(calls[1].headers).some(key => key.toLowerCase() === 'x-old'));
});

for (const userscriptFirst of [false, true]) {
    test('synthetic resilience: Brave retry works once with both helpers, userscript first=' + userscriptFirst, async () => {
        const calls = [];
        const fixture = braveHarness(options => {
            calls.push(options);
            queueMicrotask(() => options.onload({ status: 200, responseText: '{"data":{"fixture":true}}' }));
            return { abort() {} };
        });
        const files = ['vaft/twitch-brave-fix.user.js', 'vaft/twitch-brave-fix-ublock-origin.js'];
        if (!userscriptFirst) files.reverse();
        const originalFetch = fixture.window.fetch;
        files.forEach(fixture.load);
        const hookedFetch = fixture.window.fetch;
        files.forEach(fixture.load);
        assert.equal(fixture.window.fetch, hookedFetch, 'the second helper must not wrap fetch again');
        assert.notEqual(hookedFetch, originalFetch);
        const response = await fixture.window.fetch('https://gql.twitch.tv/gql');
        if (userscriptFirst) {
            assert.deepEqual(await response.json(), { data: { fixture: true } });
            assert.equal(calls.length, 1);
        } else {
            assert.deepEqual(await response.json(), { errors: [{ message: 'failed integrity check' }] });
            assert.equal(calls.length, 0, 'uBlock loaded first, so the userscript retry path stays off');
        }
        assert.equal(fixture.timers.size, 0);
        assert.equal(fixture.window.twitchBraveFixVersion, 14);
        assert.equal(fixture.window.twitchBraveFixRetryVersion, 14);
    });
}

for (const requestInput of [false, true]) {
    test('synthetic resilience: Brave retry cancels the manager transport, Request input=' + requestInput, async () => {
        let started, aborted = 0;
        const ready = new Promise(resolve => { started = resolve; });
        const fixture = braveHarness(options => {
            started();
            return { abort() { aborted++; options.onabort(); } };
        });
        fixture.load('vaft/twitch-brave-fix.user.js');
        const controller = new AbortController();
        const url = 'https://gql.twitch.tv/gql';
        const result = requestInput
            ? fixture.window.fetch(new Request(url, { signal: controller.signal }))
            : fixture.window.fetch(url, { signal: controller.signal });
        await ready;
        controller.abort();
        await assert.rejects(result, { name: 'AbortError' });
        assert.equal(aborted, 1);
        assert.equal(fixture.timers.size, 0);
    });
}

test('synthetic resilience: Brave retry times out even when the manager sends no callback', async () => {
    let started, aborted = 0;
    const ready = new Promise(resolve => { started = resolve; });
    const fixture = braveHarness(options => {
        assert.equal(options.timeout, 15000);
        started();
        return { abort() { aborted++; options.onabort(); } };
    });
    fixture.load('vaft/twitch-brave-fix.user.js');
    const result = fixture.window.fetch('https://gql.twitch.tv/gql');
    await ready;
    [...fixture.timers.values()][0].callback();
    assert.deepEqual(await (await result).json(), { errors: [{ message: 'failed integrity check' }] });
    assert.equal(aborted, 1);
    assert.equal(fixture.timers.size, 0);
});

test('synthetic resilience: Brave retry handles a rejected promise from a modern manager', async () => {
    const fixture = braveHarness(() => Promise.reject(new Error('fixture transport failure')));
    fixture.load('vaft/twitch-brave-fix.user.js');
    assert.deepEqual(await (await fixture.window.fetch('https://gql.twitch.tv/gql')).json(), { errors: [{ message: 'failed integrity check' }] });
    assert.equal(fixture.timers.size, 0);
});

test('synthetic resilience: Brave retry preserves bodyless responses and handles status zero', async () => {
    for (const status of [204, 205, 304, 0]) {
        const fixture = braveHarness(options => {
            queueMicrotask(() => options.onload({ status, responseText: '', responseHeaders: 'X-Fixture: retry' }));
        });
        fixture.load('vaft/twitch-brave-fix.user.js');
        const response = await fixture.window.fetch('https://gql.twitch.tv/gql');
        if (status === 0) {
            assert.deepEqual(await response.json(), { errors: [{ message: 'failed integrity check' }] });
        } else {
            assert.equal(response.status, status);
            assert.equal(response.headers.get('x-fixture'), 'retry');
            assert.equal(response.body, null);
        }
        assert.equal(fixture.timers.size, 0);
    }
});

for (const body of [
    [{ data: { mutation: { id: 'already-written' } } }, { errors: [{ message: 'failed integrity check' }] }],
    { data: { mutation: { id: 'already-written' } }, errors: [{ message: 'failed integrity check' }] },
    { data: null, errors: [{ message: 'failed integrity check' }] },
    { errors: [{ message: 'permission denied' }] },
    [{ errors: [{ message: 'failed integrity check' }] }, { errors: [{ message: 'permission denied' }] }],
    { errors: [] }
]) {
    test('synthetic resilience: Brave does not replay successful data or ordinary errors: ' + JSON.stringify(body), async () => {
        let calls = 0;
        const fixture = braveHarness(() => { calls++; throw new Error('unexpected retry'); });
        const original = new Response(JSON.stringify(body));
        fixture.window.fetch = async () => original;
        fixture.load('vaft/twitch-brave-fix.user.js');
        const response = await fixture.window.fetch('https://gql.twitch.tv/gql', { method: 'POST', body: '{}' });
        assert.equal(response, original);
        assert.deepEqual(await response.json(), body);
        assert.equal(calls, 0);
        assert.equal(fixture.timers.size, 0);
    });
}

test('synthetic resilience: Brave still retries a batch rejected entirely by integrity validation', async () => {
    const calls = [];
    const fixture = braveHarness(options => {
        calls.push(options);
        queueMicrotask(() => options.onload({ status: 200, responseText: '[{"data":{"ok":true}},{"data":{"ok":true}}]' }));
        return { abort() {} };
    });
    fixture.window.fetch = async () => new Response(JSON.stringify([
        { errors: [{ message: 'failed integrity check' }] },
        { errors: [{ message: 'invalid integrity token' }] }
    ]));
    fixture.load('vaft/twitch-brave-fix.user.js');
    const body = '[{"operationName":"FixtureOne"},{"operationName":"FixtureTwo"}]';
    const response = await fixture.window.fetch('https://gql.twitch.tv/gql', { method: 'POST', body });
    assert.deepEqual(await response.json(), [{ data: { ok: true } }, { data: { ok: true } }]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].data, body);
});

for (const file of ['vaft/twitch-brave-fix.user.js', 'vaft/twitch-brave-fix-ublock-origin.js']) {
    test('synthetic resilience: ' + file + ' installs only when the browser is Brave', () => {
        const marker = 'twitchBraveFixVersion';
        const load = options => {
            const fixture = braveHarness(() => { throw new Error('no transport expected'); }, options);
            const originalFetch = fixture.window.fetch;
            const logs = [];
            fixture.context.console = { log: message => logs.push(message) };
            fixture.load(file);
            return { markerSet: fixture.window[marker] !== undefined, logs, replaced: fixture.window.fetch !== originalFetch };
        };

        const chrome = load({ brave: false });
        assert.equal(chrome.replaced, false, 'must not hook fetch on a non-Brave browser');
        assert.equal(chrome.markerSet, false, 'a skipped instance must not claim the slot');
        assert.ok(chrome.logs.some(message => message.includes('not Brave')), 'skip reason must be logged');

        for (const [signal, options] of [
            ['navigator.brave', { brave: true }],
            ['userAgentData brand', { brave: false, navigator: { userAgentData: { brands: [{ brand: 'Brave', version: '138' }] } } }],
            ['user agent string', { brave: false, navigator: { userAgent: 'Mozilla/5.0 Brave/138' } }]
        ]) {
            const brave = load(options);
            assert.equal(brave.replaced, true, 'must hook fetch when Brave is detected via ' + signal);
            assert.equal(brave.markerSet, true, 'an installed instance must claim the slot');
        }
    });
}

test('synthetic resilience: Brave uBlock diagnostics distinguish ordinary errors from integrity rejection', async () => {
    const fixture = braveHarness(() => { throw new Error('uBlock must not use manager transport'); });
    const logs = [];
    let body = { errors: [{ message: 'permission denied' }] };
    fixture.context.console = { log: message => logs.push(message) };
    fixture.window.fetch = async () => new Response(JSON.stringify(body));
    fixture.load('vaft/twitch-brave-fix-ublock-origin.js');
    await fixture.window.fetch('https://gql.twitch.tv/gql');
    assert.ok(!logs.some(message => message.includes('DETECTED')));
    body = { errors: [{ message: 'failed integrity check' }] };
    await fixture.window.fetch('https://gql.twitch.tv/gql');
    await fixture.window.fetch('https://gql.twitch.tv/gql');
    assert.equal(logs.filter(message => message.includes('DETECTED integrity rejection')).length, 1);
});

for (const file of ['video-swap-new/video-swap-new.user.js', 'video-swap-new/video-swap-new-ublock-origin.js']) {
    test('synthetic resilience: ' + file + ' forwards GQL calls with omitted options and standard header formats', async () => {
        const calls = [], updates = [];
        const window = { fetch: async (...args) => { calls.push(args); return new Response('{}'); } };
        const context = createScriptContext(readScript(file), {
            window, URL, Request, Response, Headers, console: { log() {} },
            maskAsNative: fn => fn
        });
        context.postTwitchWorkerMessage = (...args) => updates.push(args);
        context.hookFetch();
        const url = 'https://gql.twitch.tv/gql';
        await window.fetch(url);
        await window.fetch(url, { method: 'POST', body: '{}' });
        for (const headers of [
            { 'x-device-id': 'fixture', authorization: 'OAuth fixture' },
            new Headers({ 'X-Device-Id': 'fixture', Authorization: 'OAuth fixture' }),
            [['X-Device-Id', 'fixture'], ['Authorization', 'OAuth fixture']]
        ]) {
            context.gql_device_id = null;
            await window.fetch(new URL(url), { headers });
            assert.equal(context.gql_device_id, 'fixture');
        }
        const request = new Request(url, { method: 'POST', headers: { 'Client-Integrity': 'fixture' }, body: '{}' });
        await window.fetch(request);
        assert.equal(context.ClientIntegrityHeader, 'fixture');
        assert.equal(calls.at(-1)[0], request);
        assert.equal(request.bodyUsed, false);
        assert.ok(updates.some(([key]) => key === 'UpdateAuthorizationHeader'));
        await window.fetch(url, { method: 'POST', body: '{"operationName":"PlaybackAccessToken","variables":{"playerType":"site"}}' });
        assert.equal(JSON.parse(calls.at(-1)[1].body).variables.playerType, context.OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE);
    });

    test('synthetic resilience: ' + file + ' keeps the token relay timeout active while reading the body', async () => {
        let timer, cleared = false, reading;
        const ready = new Promise(resolve => { reading = resolve; });
        const context = createScriptContext(readScript(file), {
            AbortController,
            setTimeout(callback, delay) { assert.equal(delay, 5000); timer = callback; return 1; },
            clearTimeout() { cleared = true; },
            window: { realFetch: async (url, { signal }) => ({
                text: () => new Promise((resolve, reject) => {
                    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
                    reading();
                })
            }) }
        });
        const result = context.handleWorkerFetchRequest({ id: 'fixture', url: 'https://gql.twitch.tv/gql', options: {} });
        await ready;
        assert.equal(cleared, false);
        timer();
        assert.equal((await result).error, 'GQL fetch timeout (5s)');
        assert.equal(cleared, true);
    });
}

test('the script inventory includes every installable variant', () => {
    const installable = files.filter(file => /(?:\.user\.js|ublock-origin[^/]*\.js)$/.test(file));
    assert.deepEqual(scripts.map(script => script.file).sort(), installable.sort());
});

test('playback test names declare captured or synthetic evidence', () => {
    const contracts = new Set(['tests/project.test.js', 'tests/release-workflow.test.js']);
    for (const file of files.filter(file => /^tests\/.*\.(?:test|spec)\.js$/.test(file) && !contracts.has(file))) {
        for (const node of scriptNodes(readScript(file))) {
            if (node.type !== 'CallExpression' || node.callee.name !== 'test') continue;
            let title = node.arguments[0];
            while (title.type === 'BinaryExpression' && title.operator === '+') title = title.left;
            assert.match(title.value, /^(?:captured response|synthetic resilience): /, file + ' must declare its evidence');
        }
    }
});

for (const { file } of scripts.filter(script => script.file.includes('brave-fix'))) {
    test('synthetic resilience: ' + file + ' only intercepts the intended HTTPS Twitch endpoints', () => {
        const source = readScript(file);
        const node = scriptNodes(source).find(node => node.type === 'FunctionDeclaration' && node.id.name === 'isInterceptable');
        const context = vm.createContext({ URL, document: { location: { href: 'https://www.twitch.tv/channel' } } });
        vm.runInContext(source.slice(node.start, node.end), context);
        for (const url of [
            'https://gql.twitch.tv/gql',
            'https://gql.twitch.tv/gql?operation=PlaybackAccessToken',
            'https://gql.twitch.tv:443/integrity',
            'https://passport.twitch.tv/integrity',
            '//passport.twitch.tv/integrity'
        ]) {
            assert.equal(context.isInterceptable(url), true, url);
        }
        for (const url of [
            'http://gql.twitch.tv/gql',
            'https://gql.twitch.tv:8443/gql',
            'https://gql.twitch.tv.attacker.example/gql',
            'https://attacker.example/gql.twitch.tv/gql',
            'https://attacker.example/?next=https://passport.twitch.tv/integrity',
            'https://gql.twitch.tv@attacker.example/gql',
            'https://user:password@gql.twitch.tv/gql',
            'https://gql.twitch.tv/gql-extra',
            'https://passport.twitch.tv/gql',
            '/gql',
            'https://[',
            null
        ]) {
            assert.equal(context.isInterceptable(url), false, String(url));
        }
    });
}

for (const file of files.filter(file => /\.(?:js|cjs|mjs)$/.test(file))) {
    test(file + ' parses', () => {
        acorn.parse(readScript(file), { ecmaVersion: 2022, sourceType: file.endsWith('.mjs') ? 'module' : 'script' });
    });
}

// Mirrors resourcesFromString in uBlock's src/js/redirect-engine.js: the resource ends at the first blank line, and
// lines that start with '#', '// ' or '/// ' are dropped, even inside a template literal.
function loadedByUblock(text) {
    const lines = text.split(/\r?\n/).slice(1);
    const blank = lines.findIndex(line => !/\S/.test(line));
    return (blank === -1 ? lines : lines.slice(0, blank)).filter(line => !/^(?:#|\/\/ |\/\/\/ )/.test(line)).join('\n');
}

for (const { file } of scripts.filter(script => script.file.includes('ublock-origin'))) {
    test(file + ' is loaded whole by uBlock', () => {
        const source = readScript(file);
        const parse = text => canonical(acorn.parse(text, { ecmaVersion: 2022 }));
        const loaded = loadedByUblock('header\n' + source);
        assert.doesNotThrow(() => parse(loaded), 'uBlock loads only part of the file');
        assert.ok(parse(loaded) === parse(source), 'uBlock drops lines that are part of the code');
    });
}

for (const script of scripts) {
    test(script.file + ' has valid installation metadata', () => {
        const text = fs.readFileSync(path.join(root, script.file), 'utf8');
        if (script.file.includes('ublock-origin')) {
            const resource = script.file.includes('brave-fix') ? 'twitch-brave-fix.js' : 'twitch-videoad.js';
            assert.equal(text.split(/\r?\n/)[0], resource + ' text/javascript');
            assert.doesNotMatch(text, /^[ \t]*\/\/[ \t]*(?:\r?$|#)/m, 'comment can become an all-sites filter');
            return;
        }
        const metadata = new Map([...text.matchAll(/^\/\/ @(\S+)[ \t]+(.+)$/gm)].map(match => [match[1], match[2].trim()]));
        assert.ok(text.startsWith('// ==UserScript=='));
        assert.ok(text.includes('// ==/UserScript=='));
        assert.match(metadata.get('version'), /^\d+(?:\.\d+)+(?:[a-zA-Z][\w.-]*)?$/);
        assert.equal(metadata.get('run-at'), 'document-start');
        assert.equal(metadata.get('match'), '*://*.twitch.tv/*');
        assert.equal(metadata.get('namespace'), 'https://github.com/xBandaku/TwitchAdSolutions');
        for (const key of ['updateURL', 'downloadURL']) {
            const url = new URL(metadata.get(key));
            assert.equal(url.protocol, 'https:');
            assert.ok(['github.com', 'raw.githubusercontent.com'].includes(url.hostname));
            assert.ok(url.pathname.startsWith('/xBandaku/TwitchAdSolutions/'));
            assert.ok(
                url.pathname.startsWith('/xBandaku/TwitchAdSolutions/raw/master/')
                    || url.pathname.startsWith('/xBandaku/TwitchAdSolutions/master/'),
                key + ' must track the master branch'
            );
            const expectedPath = '/' + script.file;
            assert.ok(url.pathname.endsWith(expectedPath));
        }
    });
    if (script.worker) {
        test(script.file + ' serializes a complete worker', () => {
            acorn.parse(serializedWorker(readScript(script.file)), { ecmaVersion: 2022 });
        });
        if (script.file.includes('/vaft') || script.file.startsWith('video-swap-new/')) {
            test(script.file + ' preserves quoted header values in the generated worker', () => {
                const AuthorizationHeader = "fixture'\"\\\nheader";
                const worker = serializedWorker(readScript(script.file), { AuthorizationHeader });
                const assignment = scriptNodes(worker).find(node => node.type === 'AssignmentExpression'
                    && node.left.name === 'AuthorizationHeader' && node.right.type === 'Literal');
                assert.equal(assignment?.right.value, AuthorizationHeader);
            });
        }
    }
    if (script.file.startsWith('video-swap-new/')) {
        test(script.file + ' settles relayed bodyless and invalid responses', () => {
            const worker = serializedWorker(readScript(script.file));
            const handler = scriptNodes(worker).find(node => node.type === 'IfStatement' && node.test.right?.value === 'FetchResponse');
            const body = worker.slice(handler.consequent.start, handler.consequent.end);
            for (const status of [200, 204, 205, 304, 0]) {
                let response, failure, cleared;
                const pendingFetchRequests = new Map([['fixture', {
                    resolve(value) { response = value; },
                    reject(error) { failure = error; },
                    timeoutId: 7
                }]]);
                const reply = {
                    id: 'fixture', status, body: status === 200 ? 'body' : '',
                    headers: { 'X-Fixture': 'preserved' }, url: 'https://gql.twitch.tv/gql'
                };
                vm.runInNewContext('(() => ' + body + ')()', {
                    Response, pendingFetchRequests, e: { data: { value: reply } },
                    clearTimeout(id) { cleared = id; }
                });
                assert.equal(cleared, 7);
                assert.equal(pendingFetchRequests.size, 0);
                if (status === 0) {
                    assert.ok(failure instanceof RangeError);
                    assert.equal(response, undefined);
                } else {
                    assert.equal(failure, undefined);
                    assert.equal(response.status, status);
                    assert.equal(response.headers.get('x-fixture'), 'preserved');
                    assert.equal(response.url, reply.url);
                    assert.equal(response.body === null, status !== 200);
                }
            }
        });
    }
}

for (const pair of [
    ['vaft/vaft.user.js', 'vaft/vaft-ublock-origin.js'],
    ['video-swap-new/video-swap-new.user.js', 'video-swap-new/video-swap-new-ublock-origin.js']
]) {
    test(pair[0] + ' matches its uBlock runtime functions and worker', () => {
        const [left, right] = pair.map(readScript);
        const functions = source => new Map(scriptNodes(source).filter(node => node.type === 'FunctionDeclaration').map(node => [node.id.name, node]));
        const leftFunctions = functions(left);
        const rightFunctions = functions(right);
        assert.deepEqual([...leftFunctions.keys()].sort(), [...rightFunctions.keys()].sort());
        for (const [name, node] of leftFunctions) {
            assert.equal(canonical(node), canonical(rightFunctions.get(name)), name + ' differs between variants');
        }
        assert.equal(canonical(acorn.parse(serializedWorker(left), { ecmaVersion: 2022 })), canonical(acorn.parse(serializedWorker(right), { ecmaVersion: 2022 })));
        const version = source => /const ourTwitchAdSolutionsVersion = (\d+)/.exec(source)[1];
        assert.equal(version(left), version(right));
    });
}

for (const pair of [
    ['vaft/vaft.user.js', 'vaft/vaft-ublock-origin.js'],
    ['video-swap-new/video-swap-new.user.js', 'video-swap-new/video-swap-new-ublock-origin.js']
]) {
    test(pair[0] + ' matches its uBlock copy statement for statement', () => {
        // Covers top-level code (settings parsing, hook installation) that the
        // function-declaration comparison above does not see. Allowed differences:
        // uBlock's hostname guard, the install-method label and the no-op 'use strict'.
        const statements = file => {
            const source = readScript(file);
            return acorn.parse(source, { ecmaVersion: 2022 }).body[0].expression.callee.body.body.filter(node =>
                !(node.type === 'ExpressionStatement' && node.expression.value === 'use strict')
                && !(node.type === 'IfStatement' && source.slice(node.start, node.end).includes('.test(document.location.hostname) === false')));
        };
        const normalize = node => JSON.parse(canonical(node), function(key, value) {
            return this.type === 'VariableDeclarator' && this.id?.name === 'TAS_INSTALL_METHOD' && key === 'init' ? null : value;
        });
        const [left, right] = pair.map(statements);
        assert.equal(left.length, right.length, 'top-level statement count differs');
        left.forEach((node, index) => assert.deepEqual(normalize(node), normalize(right[index]), pair[1] + ' differs at top-level statement ' + index));
    });
}

for (const [script, files] of [
    ['vaft', ['vaft/vaft.user.js', 'vaft/vaft-ublock-origin.js']],
    ['video-swap-new', ['video-swap-new/video-swap-new.user.js', 'video-swap-new/video-swap-new-ublock-origin.js']]
]) {
    test(script + ' reports one version everywhere', () => {
        const expected = /^\/\/ @version\s+(\S+)/m.exec(readScript(files[0]))[1];
        for (const file of files.filter(file => fs.existsSync(path.join(root, file)))) {
            const source = readScript(file);
            const header = /^\/\/ @version\s+(\S+)/m.exec(source);
            if (header) assert.equal(header[1], expected, file + ' @version');
            assert.equal(/script: '[^']+', version: '([^']+)'/.exec(source)?.[1], expected, file + ' diagnostics version');
            assert.equal(new RegExp("initializeTASControls\\('" + script + "', '([^']+)'\\)").exec(source)?.[1], expected, file + ' settings panel version');
        }
    });
}

