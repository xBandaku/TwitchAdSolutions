const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { crc32, deflateRawSync, inflateRawSync } = require('node:zlib');
const { root } = require('./scripts');

const extensionRoot = path.join(root, 'extension');
const browsers = ['chrome', 'firefox'];
const requiredFiles = {
    chrome: ['manifest.json', 'background.js', 'main-bridge.js', 'content.js', 'popup.html', 'options.html', 'rules/csai-block.json'],
    firefox: ['manifest.json', 'background.js', 'content.js', 'popup.html', 'options.html']
};

function releaseVersion() {
    if (process.env.VERSION) {
        assert.match(process.env.VERSION, /^\d+\.\d+\.\d+$/, 'VERSION must be a stable x.y.z release');
        return process.env.VERSION;
    }
    const script = fs.readFileSync(path.join(root, 'vaft/vaft.user.js'), 'utf8').replace(/\r\n/g, '\n');
    const version = /^\/\/ @version[ \t]+(\d+\.\d+\.\d+)[ \t]*$/m.exec(script)?.[1];
    assert.ok(version, 'Expected a stable x.y.z @version in vaft/vaft.user.js');
    return version;
}

function zipName(browser, version) {
    return 'TwitchAdSolutions-extension-' + browser + '-v' + version + '.zip';
}

function npmCommand() {
    return process.platform === 'win32' ? 'npm.cmd' : 'npm';
}

function ensureExtensionDependencies() {
    if (fs.existsSync(path.join(extensionRoot, 'node_modules', 'esbuild'))) return;
    execFileSync(npmCommand(), ['ci', '--ignore-scripts'], {
        cwd: extensionRoot,
        stdio: 'inherit',
        shell: process.platform === 'win32'
    });
}

function listFiles(directory, prefix = '') {
    const files = [];
    for (const name of fs.readdirSync(directory).sort()) {
        const full = path.join(directory, name);
        const relative = prefix ? prefix + '/' + name : name;
        if (fs.statSync(full).isDirectory()) files.push(...listFiles(full, relative));
        else files.push({ name: relative.replace(/\\/g, '/'), data: fs.readFileSync(full) });
    }
    return files;
}

function dosDateTime() {
    // 1980-01-01 00:00:00 keeps the archives repeatable across rebuilds.
    return { time: 0, date: 0x0021 };
}

function writeZip(files) {
    const { time, date } = dosDateTime();
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const file of files) {
        const name = Buffer.from(file.name, 'utf8');
        const compressed = deflateRawSync(file.data);
        const checksum = crc32(file.data) >>> 0;
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0, 6);
        local.writeUInt16LE(8, 8);
        local.writeUInt16LE(time, 10);
        local.writeUInt16LE(date, 12);
        local.writeUInt32LE(checksum, 14);
        local.writeUInt32LE(compressed.length, 18);
        local.writeUInt32LE(file.data.length, 22);
        local.writeUInt16LE(name.length, 26);
        local.writeUInt16LE(0, 28);
        const localEntry = Buffer.concat([local, name, compressed]);
        locals.push(localEntry);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0, 8);
        central.writeUInt16LE(8, 10);
        central.writeUInt16LE(time, 12);
        central.writeUInt16LE(date, 14);
        central.writeUInt32LE(checksum, 16);
        central.writeUInt32LE(compressed.length, 20);
        central.writeUInt32LE(file.data.length, 24);
        central.writeUInt16LE(name.length, 28);
        central.writeUInt16LE(0, 30);
        central.writeUInt16LE(0, 32);
        central.writeUInt16LE(0, 34);
        central.writeUInt16LE(0, 36);
        central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
        central.writeUInt32LE(offset, 42);
        centrals.push(Buffer.concat([central, name]));
        offset += localEntry.length;
    }
    const directory = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    end.writeUInt16LE(0, 20);
    return Buffer.concat([...locals, directory, end]);
}

function readZip(archive) {
    const end = archive.length - 22;
    assert.equal(archive.readUInt32LE(end), 0x06054b50, 'zip is missing the end of central directory');
    const count = archive.readUInt16LE(end + 10);
    let cursor = archive.readUInt32LE(end + 16);
    const entries = [];
    for (let index = 0; index < count; index++) {
        assert.equal(archive.readUInt32LE(cursor), 0x02014b50, 'zip central directory is truncated');
        const method = archive.readUInt16LE(cursor + 10);
        const checksum = archive.readUInt32LE(cursor + 16);
        const compressedSize = archive.readUInt32LE(cursor + 20);
        const size = archive.readUInt32LE(cursor + 24);
        const nameLength = archive.readUInt16LE(cursor + 28);
        const extraLength = archive.readUInt16LE(cursor + 30);
        const commentLength = archive.readUInt16LE(cursor + 32);
        const localOffset = archive.readUInt32LE(cursor + 42);
        const name = archive.slice(cursor + 46, cursor + 46 + nameLength).toString('utf8');
        const localNameLength = archive.readUInt16LE(localOffset + 26);
        const localExtraLength = archive.readUInt16LE(localOffset + 28);
        const dataStart = localOffset + 30 + localNameLength + localExtraLength;
        const payload = archive.slice(dataStart, dataStart + compressedSize);
        const data = method === 8 ? inflateRawSync(payload) : payload;
        assert.equal(data.length, size, name + ' size mismatch');
        assert.equal(crc32(data) >>> 0, checksum, name + ' checksum mismatch');
        entries.push({ name, data });
        cursor += 46 + nameLength + extraLength + commentLength;
    }
    return entries;
}

function verifyArchive(archivePath, browser, distDirectory) {
    const entries = readZip(fs.readFileSync(archivePath));
    const names = entries.map(entry => entry.name);
    assert.ok(names.includes('manifest.json'), archivePath + ' must keep manifest.json at the zip root');
    assert.equal(names.some(name => name.startsWith(browser + '/')), false, archivePath + ' must not nest files under ' + browser + '/');
    for (const required of requiredFiles[browser]) {
        assert.ok(names.includes(required), archivePath + ' is missing ' + required);
    }
    const expected = listFiles(distDirectory);
    assert.deepEqual(names, expected.map(file => file.name));
    for (const file of expected) {
        const packed = entries.find(entry => entry.name === file.name);
        assert.deepEqual(packed.data, file.data, file.name + ' changed during packaging');
    }
    const manifest = JSON.parse(entries.find(entry => entry.name === 'manifest.json').data.toString('utf8'));
    assert.equal(manifest.manifest_version, 3);
    return entries;
}

function packageExtensionZips(outputDirectory) {
    const output = path.resolve(outputDirectory || 'release-artifact');
    const version = releaseVersion();
    fs.mkdirSync(output, { recursive: true });
    ensureExtensionDependencies();
    execFileSync(process.execPath, [path.join(extensionRoot, 'build.mjs')], { cwd: extensionRoot, stdio: 'inherit' });

    const archives = [];
    for (const browser of browsers) {
        const distDirectory = path.join(extensionRoot, 'dist', browser);
        assert.ok(fs.existsSync(path.join(distDirectory, 'manifest.json')), 'extension/dist/' + browser + '/manifest.json is missing');
        const name = zipName(browser, version);
        const target = path.join(output, name);
        const archive = writeZip(listFiles(distDirectory));
        fs.writeFileSync(target, archive);
        verifyArchive(target, browser, distDirectory);
        archives.push({
            browser,
            name,
            path: target,
            sha256: createHash('sha256').update(archive).digest('hex')
        });
    }
    return { version, output, archives };
}

if (require.main === module) {
    const result = packageExtensionZips(process.argv[2]);
    for (const archive of result.archives) {
        console.log('Packaged and verified ' + archive.name);
    }
}

module.exports = { browsers, packageExtensionZips, readZip, releaseVersion, requiredFiles, zipName };
