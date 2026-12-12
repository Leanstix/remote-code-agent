const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

async function installDesktop() {
  if (process.env.ELECTRON_SKIP_BINARY_DOWNLOAD) return;

  const electronDir = path.dirname(require.resolve('electron/package.json'));
  const { version } = require('electron/package.json');
  const platform = process.env.ELECTRON_INSTALL_PLATFORM || process.env.npm_config_platform || process.platform;
  let arch = process.env.ELECTRON_INSTALL_ARCH || process.env.npm_config_arch || process.arch;
  const executable = {
    darwin: 'Electron.app/Contents/MacOS/Electron', mas: 'Electron.app/Contents/MacOS/Electron',
    linux: 'electron', freebsd: 'electron', openbsd: 'electron', win32: 'electron.exe',
  }[platform];
  if (!executable) throw new Error(`Electron builds are not available on platform: ${platform}`);

  if (platform === 'darwin' && process.platform === 'darwin' && arch === 'x64'
      && !process.env.ELECTRON_INSTALL_ARCH && !process.env.npm_config_arch) {
    try {
      if (execFileSync('sysctl', ['-in', 'sysctl.proc_translated'], { encoding: 'utf8' }).trim() === '1') arch = 'arm64';
    } catch { /* Intel macOS does not expose this sysctl. */ }
  }

  const dist = process.env.ELECTRON_OVERRIDE_DIST_PATH
    ? path.resolve(process.env.ELECTRON_OVERRIDE_DIST_PATH) : path.join(electronDir, 'dist');
  const pathFile = path.join(electronDir, 'path.txt');
  try {
    if ((await fs.readFile(path.join(dist, 'version'), 'utf8')).trim().replace(/^v/, '') === version
        && (await fs.readFile(pathFile, 'utf8')) === executable
        && (await fs.stat(path.join(dist, executable))).size > 0) return;
  } catch { /* A missing or interrupted installation must be repaired. */ }

  // Electron's native Rust extractor uses BMI2 instructions on Linux x64.
  // Use the JavaScript extractor so installation also works on older CPUs.
  // @electron/get still verifies both downloaded and cached archives.
  const { downloadArtifact } = require('@electron/get');
  const extract = require('extract-zip');
  console.log(`Installing Electron ${version} (${platform}-${arch})...`);
  const zipPath = await downloadArtifact({
    version, artifactName: 'electron', platform, arch,
    force: process.env.force_no_cache === 'true',
    cacheRoot: process.env.electron_config_cache,
    checksums: process.env.electron_use_remote_checksums || process.env.npm_config_electron_use_remote_checksums
      ? undefined : require('electron/checksums.json'),
  });

  await fs.mkdir(path.dirname(dist), { recursive: true });
  const staging = await fs.mkdtemp(path.join(path.dirname(dist), '.electron-install-'));
  try {
    await extract(zipPath, { dir: staging });
    if ((await fs.readFile(path.join(staging, 'version'), 'utf8')).trim().replace(/^v/, '') !== version
        || (await fs.stat(path.join(staging, executable))).size === 0) {
      throw new Error('The Electron archive does not contain the expected runtime');
    }
    try {
      await fs.rename(path.join(staging, 'electron.d.ts'), path.join(electronDir, 'electron.d.ts'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    // Publish the completion marker only after extraction succeeds. A failed
    // extraction leaves the previous runtime untouched and can be retried.
    await fs.rm(pathFile, { force: true });
    await fs.rm(dist, { recursive: true, force: true });
    await fs.rename(staging, dist);
    await fs.writeFile(pathFile, executable);
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
}

installDesktop().catch(error => {
  console.error(`Desktop runtime installation failed: ${error.message}`);
  console.error('Retry with npm run install:desktop.');
  process.exitCode = 1;
});
