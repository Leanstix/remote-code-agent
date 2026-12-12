const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'remote-code-installer-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'scripts'));
  await fs.copyFile(path.join(__dirname, '../scripts/install-desktop.cjs'), path.join(root, 'scripts/install-desktop.cjs'));
  async function write(file, content) {
    const target = path.join(root, file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content);
  }
  await write('node_modules/electron/package.json', JSON.stringify({ version: '45.7.0' }));
  await write('node_modules/electron/checksums.json', JSON.stringify({ 'electron.zip': 'expected-sha256' }));
  // Neither the native installer nor Electron itself may be loaded.
  await write('node_modules/electron/index.js', 'throw new Error("Electron was launched during installation");');
  await write('node_modules/electron/install.js', 'throw new Error("Native installer was loaded");');
  await write('node_modules/@electron/get/index.js', `
    exports.downloadArtifact = async options => {
      require('node:fs').writeFileSync('download.json', JSON.stringify(options));
      if (process.env.TEST_DOWNLOAD_FAIL) throw new Error('Checksum mismatch');
      return '/verified-electron.zip';
    };
  `);
  await write('node_modules/extract-zip/index.js', `
    module.exports = async (zip, {dir}) => {
      const fs = require('node:fs/promises');
      const path = require('node:path');
      if (zip !== '/verified-electron.zip') throw new Error('Unexpected archive');
      await fs.writeFile(path.join(dir, 'partial'), 'incomplete');
      if (process.env.TEST_EXTRACT_FAIL) throw new Error('Extraction interrupted');
      const executable = {linux:'electron', win32:'electron.exe', darwin:'Electron.app/Contents/MacOS/Electron'}[process.env.ELECTRON_INSTALL_PLATFORM];
      await fs.mkdir(path.dirname(path.join(dir, executable)), {recursive:true});
      await fs.writeFile(path.join(dir, executable), 'runtime', {mode:0o755});
      await fs.writeFile(path.join(dir, 'version'), process.env.TEST_BAD_VERSION ? '0.0.0' : '45.7.0');
      await fs.writeFile(path.join(dir, 'electron.d.ts'), 'types');
    };
  `);
  function run(extra = {}) {
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (/^(ELECTRON_|npm_config_|electron_|force_no_cache|TEST_)/.test(key)) delete env[key];
    }
    return spawnSync(process.execPath, ['scripts/install-desktop.cjs'], {
      cwd: root, encoding: 'utf8', timeout: 10000,
      env: { ...env, ELECTRON_INSTALL_PLATFORM: 'linux', ELECTRON_INSTALL_ARCH: 'x64', ...extra },
    });
  }
  return { root, write, run, read: file => fs.readFile(path.join(root, file), 'utf8') };
}

test('repairs a partial install, verifies the archive, and skips an already installed runtime', async t => {
  const f = await fixture(t);
  await f.write('node_modules/electron/dist/libvulkan.so.1', '');
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await f.read('node_modules/electron/path.txt'), 'electron');
  assert.equal(await f.read('node_modules/electron/dist/electron'), 'runtime');
  assert.equal(await f.read('node_modules/electron/electron.d.ts'), 'types');
  const download = JSON.parse(await f.read('download.json'));
  assert.deepEqual(download.checksums, { 'electron.zip': 'expected-sha256' });
  assert.equal(download.version, '45.7.0');
  assert.equal(download.platform, 'linux');
  assert.equal(download.arch, 'x64');
  await fs.rm(path.join(f.root, 'download.json'));
  assert.equal(f.run({ TEST_DOWNLOAD_FAIL: '1' }).status, 0);
  await assert.rejects(f.read('download.json'), { code: 'ENOENT' });
});

test('failed extraction preserves the previous runtime and a retry succeeds', async t => {
  const f = await fixture(t);
  await f.write('node_modules/electron/dist/electron', 'previous runtime');
  await f.write('node_modules/electron/dist/version', '44.0.0');
  await f.write('node_modules/electron/path.txt', 'electron');
  const failed = f.run({ TEST_EXTRACT_FAIL: '1' });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /Extraction interrupted/);
  assert.match(failed.stderr, /npm run install:desktop/);
  assert.equal(await f.read('node_modules/electron/dist/electron'), 'previous runtime');
  assert.equal(await f.read('node_modules/electron/path.txt'), 'electron');
  assert.deepEqual((await fs.readdir(path.join(f.root, 'node_modules/electron'))).filter(n => n.startsWith('.electron-install-')), []);
  assert.equal(f.run().status, 0);
  assert.equal(await f.read('node_modules/electron/dist/version'), '45.7.0');
});

test('checksum failure never extracts or marks the runtime installed', async t => {
  const f = await fixture(t);
  const result = f.run({ TEST_DOWNLOAD_FAIL: '1' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Checksum mismatch/);
  await assert.rejects(f.read('node_modules/electron/path.txt'), { code: 'ENOENT' });
  await assert.rejects(f.read('node_modules/electron/dist/partial'), { code: 'ENOENT' });
});

test('an archive with an unexpected runtime version is rejected', async t => {
  const f = await fixture(t);
  const result = f.run({ TEST_BAD_VERSION: '1' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /expected runtime/);
  await assert.rejects(f.read('node_modules/electron/path.txt'), { code: 'ENOENT' });
});

test('a completion marker with a missing executable triggers repair', async t => {
  const f = await fixture(t);
  await f.write('node_modules/electron/dist/version', '45.7.0');
  await f.write('node_modules/electron/path.txt', 'electron');
  assert.equal(f.run().status, 0);
  assert.equal(await f.read('node_modules/electron/dist/electron'), 'runtime');
});

test('explicit download skipping does not load or install Electron', async t => {
  const f = await fixture(t);
  assert.equal(f.run({ ELECTRON_SKIP_BINARY_DOWNLOAD: '1' }).status, 0);
  await assert.rejects(f.read('download.json'), { code: 'ENOENT' });
  await assert.rejects(f.read('node_modules/electron/path.txt'), { code: 'ENOENT' });
});

test('Windows and macOS archives get the correct executable paths', async t => {
  const f = await fixture(t);
  for (const [platform, executable] of [['win32', 'electron.exe'], ['darwin', 'Electron.app/Contents/MacOS/Electron']]) {
    assert.equal(f.run({ ELECTRON_INSTALL_PLATFORM: platform, ELECTRON_INSTALL_ARCH: 'arm64' }).status, 0);
    assert.equal(await f.read('node_modules/electron/path.txt'), executable);
    assert.equal(JSON.parse(await f.read('download.json')).arch, 'arm64');
    assert.equal(await f.read(`node_modules/electron/dist/${executable}`), 'runtime');
  }
});
