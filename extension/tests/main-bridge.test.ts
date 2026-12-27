import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

test('Chrome main-bridge.ts stays strictly under 200 LOC', () => {
    const source = readFileSync(join(root, 'src/chrome/main-bridge.ts'), 'utf8');
    const lines = source.split(/\r?\n/);
    assert.equal(lines.length < 200, true, 'main-bridge.ts is ' + lines.length + ' lines');
    const loc = lines.filter(line => line.trim() && !line.trim().startsWith('//')).length;
    assert.equal(loc < 200, true, 'main-bridge.ts has ' + loc + ' LOC');
});
