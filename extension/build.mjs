import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const dist = join(root, 'dist');
rmSync(dist, { recursive: true, force: true });

const shared = {
    bundle: true,
    format: 'iife',
    target: 'es2022',
    sourcemap: false,
    logLevel: 'info'
};

async function bundle(entry, outfile) {
    mkdirSync(dirname(outfile), { recursive: true });
    await build({ ...shared, entryPoints: [entry], outfile });
}

await bundle(join(root, 'src/chrome/background.ts'), join(dist, 'chrome/background.js'));
await bundle(join(root, 'src/chrome/main-bridge.ts'), join(dist, 'chrome/main-bridge.js'));
await bundle(join(root, 'src/content/bridge.ts'), join(dist, 'chrome/content.js'));
await bundle(join(root, 'src/ui/popup.ts'), join(dist, 'chrome/popup.js'));
await bundle(join(root, 'src/ui/options.ts'), join(dist, 'chrome/options.js'));

await bundle(join(root, 'src/firefox/background.ts'), join(dist, 'firefox/background.js'));
await bundle(join(root, 'src/content/firefox.ts'), join(dist, 'firefox/content.js'));
await bundle(join(root, 'src/ui/popup.ts'), join(dist, 'firefox/popup.js'));
await bundle(join(root, 'src/ui/options.ts'), join(dist, 'firefox/options.js'));

for (const browser of ['chrome', 'firefox']) {
    cpSync(join(root, 'src', browser, 'manifest.json'), join(dist, browser, 'manifest.json'));
    cpSync(join(root, 'src/ui/popup.html'), join(dist, browser, 'popup.html'));
    cpSync(join(root, 'src/ui/options.html'), join(dist, browser, 'options.html'));
    cpSync(join(root, 'src/ui/popup.css'), join(dist, browser, 'popup.css'));
}
mkdirSync(join(dist, 'chrome/rules'), { recursive: true });
cpSync(join(root, 'src/chrome/rules/csai-block.json'), join(dist, 'chrome/rules/csai-block.json'));
console.log('Built extension/dist/chrome and extension/dist/firefox');
