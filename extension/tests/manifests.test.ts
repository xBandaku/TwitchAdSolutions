import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');

test('built Chrome MV3 manifest is least-privilege and unpacked-ready', () => {
    const manifest = JSON.parse(readFileSync(join(dist, 'chrome/manifest.json'), 'utf8'));
    assert.equal(manifest.manifest_version, 3);
    assert.deepEqual(manifest.permissions, ['storage', 'declarativeNetRequest']);
    assert.equal(manifest.permissions.includes('scripting'), false);
    assert.deepEqual(manifest.host_permissions, ['https://*.twitch.tv/*', 'https://*.ttvnw.net/*']);
    assert.deepEqual(manifest.optional_host_permissions, ['https://*/*']);
    assert.equal(manifest.permissions.includes('cookies'), false);
    assert.equal(JSON.stringify(manifest).includes('<all_urls>'), false);
    assert.equal(manifest.content_security_policy.extension_pages.includes('unsafe-eval'), false);
    assert.equal(manifest.background.service_worker, 'background.js');
    const main = manifest.content_scripts.find((entry: { world?: string }) => entry.world === 'MAIN');
    assert.equal(main.run_at, 'document_start');
    assert.equal(existsSync(join(dist, 'chrome/background.js')), true);
    assert.equal(existsSync(join(dist, 'chrome/main-bridge.js')), true);
    assert.equal(existsSync(join(dist, 'chrome/rules/csai-block.json')), true);
    const rules = JSON.parse(readFileSync(join(dist, 'chrome/rules/csai-block.json'), 'utf8'));
    assert.equal(rules[0].action.type, 'block');
});

test('built Firefox manifest can load as a temporary add-on and uses webRequest filtering', () => {
    const manifest = JSON.parse(readFileSync(join(dist, 'firefox/manifest.json'), 'utf8'));
    assert.equal([2, 3].includes(manifest.manifest_version), true);
    assert.equal(manifest.permissions.includes('webRequest'), true);
    assert.equal(manifest.permissions.includes('webRequestBlocking'), true);
    assert.equal(manifest.permissions.includes('cookies'), false);
    assert.equal(existsSync(join(dist, 'firefox/background.js')), true);
    assert.equal(existsSync(join(dist, 'firefox/content.js')), true);
    const background = readFileSync(join(dist, 'firefox/background.js'), 'utf8');
    assert.match(background, /filterResponseData/);
    assert.doesNotMatch(background, /Worker/);
});
