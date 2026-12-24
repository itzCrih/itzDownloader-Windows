const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { app } = require('electron');
const { downloadToFile, fetchText } = require('./lib/http');

const LATEST_RELEASE_URL = 'https://api.github.com/repos/itzCrih/itzDownloader-Windows/releases/latest';

// Updates are only ever fetched over HTTPS from GitHub-owned hosts.
const TRUSTED_UPDATE_HOSTS = ['github.com', 'api.github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'];

function isTrustedUpdateUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    return u.protocol === 'https:' && (TRUSTED_UPDATE_HOSTS.includes(host) || host.endsWith('.githubusercontent.com'));
  } catch (e) {
    return false;
  }
}

class AutoUpdater {
  constructor(mainWindow = null) {
    this.mainWindow = mainWindow;
    this.currentVersion = app.getVersion();
    this.isChecking = false;
    this.isDownloading = false;
    this.updateInfo = null;
    this.downloadedFilePath = null;
    this.isReady = false;
    this.isInstalling = false;
    // Set by electron-builder when running the portable edition
    this.portablePath = process.env.PORTABLE_EXECUTABLE_FILE || null;
  }

  setWindow(win) {
    this.mainWindow = win;
  }

  send(channel, data) {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send(channel, data);
    }
  }

  isNewerVersion(remoteTag, localVer) {
    const cleanRemote = (remoteTag || '').replace(/^v/i, '').trim();
    const cleanLocal = (localVer || '').replace(/^v/i, '').trim();

    const rParts = cleanRemote.split('.').map((n) => parseInt(n, 10) || 0);
    const lParts = cleanLocal.split('.').map((n) => parseInt(n, 10) || 0);

    for (let i = 0; i < Math.max(rParts.length, lParts.length); i++) {
      const r = rParts[i] || 0;
      const l = lParts[i] || 0;
      if (r > l) return true;
      if (r < l) return false;
    }
    return false;
  }

  async checkForUpdates(manual = false) {
    if (this.isChecking) return { status: 'checking' };
    if (this.isDownloading) return { status: 'downloading' };
    if (this.isReady) {
      this.send('update:downloaded', { version: this.updateInfo.version });
      return { status: 'downloaded', updateInfo: this.updateInfo };
    }
    this.isChecking = true;
    this.send('update:status', { status: 'checking', manual });

    try {
      const release = await this.fetchLatestRelease();
      this.isChecking = false;

      if (!release?.tag_name) {
        this.send('update:status', { status: 'up-to-date', currentVersion: this.currentVersion, manual });
        return { status: 'up-to-date', currentVersion: this.currentVersion };
      }

      const hasUpdate = this.isNewerVersion(release.tag_name, this.currentVersion);

      if (hasUpdate) {
        // The portable edition updates itself with the portable exe, installs use the setup
        const assets = release.assets || [];
        const kind = this.portablePath ? 'portable' : 'setup';
        const asset = assets.find((a) => a.name.endsWith('.exe') && a.name.toLowerCase().includes(kind));

        const downloadUrl = asset ? asset.browser_download_url : release.html_url;

        this.updateInfo = {
          version: release.tag_name.replace(/^v/i, ''),
          releaseNotes: release.body || 'New features and improvements.',
          downloadUrl,
          assetName: asset ? asset.name : null,
          assetSize: asset ? asset.size : 0,
          assetDigest: asset?.digest || null,
          releaseUrl: release.html_url,
        };

        this.send('update:status', {
          status: 'available',
          updateInfo: this.updateInfo,
          manual,
        });

        // Download right away (never in development)
        if (asset && app.isPackaged) {
          this.downloadUpdate(downloadUrl);
        }

        return { status: 'available', updateInfo: this.updateInfo };
      } else {
        this.send('update:status', {
          status: 'up-to-date',
          currentVersion: this.currentVersion,
          latestVersion: release.tag_name.replace(/^v/i, ''),
          manual,
        });
        return { status: 'up-to-date', currentVersion: this.currentVersion };
      }
    } catch (err) {
      this.isChecking = false;
      this.send('update:status', { status: 'error', error: err.message, manual });
      return { status: 'error', error: err.message };
    }
  }

  async fetchLatestRelease() {
    return JSON.parse(await fetchText(LATEST_RELEASE_URL, {
      headers: { 'User-Agent': 'itzDownloader-Desktop', Accept: 'application/vnd.github+json' },
    }));
  }

  async downloadUpdate(downloadUrl) {
    if (this.isDownloading) return;
    this.isDownloading = true;
    this.send('update:status', { status: 'downloading', updateInfo: this.updateInfo });

    const tempDir = os.tmpdir();
    const fileName = `itzDownloader-Update-${this.updateInfo.version}.exe`;
    const targetPath = path.join(tempDir, fileName);
    this.downloadedFilePath = targetPath;

    try {
      let lastPercent = -1;
      await downloadToFile(downloadUrl, targetPath, {
        isAllowed: isTrustedUpdateUrl,
        onProgress: ({ receivedBytes, totalBytes }) => {
          const percent = totalBytes ? Math.round((receivedBytes / totalBytes) * 100) : 0;
          if (percent === lastPercent) return;
          lastPercent = percent;
          this.send('update:download-progress', { percent });
        },
      });

      // Integrity check: the installer must match the size GitHub reports for the asset
      const expectedSize = this.updateInfo.assetSize || 0;
      const actualSize = (await fs.promises.stat(targetPath)).size;
      if (expectedSize > 0 && actualSize !== expectedSize) {
        await fs.promises.unlink(targetPath).catch(() => {});
        throw new Error('Downloaded installer is incomplete or corrupted.');
      }

      const [algorithm, expectedHash] = (this.updateInfo.assetDigest || '').split(':');
      if (algorithm === 'sha256' && expectedHash) {
        const hash = crypto.createHash('sha256');
        for await (const chunk of fs.createReadStream(targetPath)) hash.update(chunk);
        if (hash.digest('hex') !== expectedHash.toLowerCase()) {
          await fs.promises.unlink(targetPath).catch(() => {});
          throw new Error('Downloaded installer failed the integrity check.');
        }
      }

      this.isDownloading = false;
      this.isReady = true;
      this.send('update:downloaded', {
        filePath: targetPath,
        version: this.updateInfo.version,
      });
    } catch (err) {
      this.isDownloading = false;
      this.send('update:status', { status: 'error', error: `Download failed: ${err.message}` });
    }
  }

  /** Starts the silent installation. The app must quit right after. */
  install({ relaunch }) {
    if (!this.isReady || this.isInstalling || !fs.existsSync(this.downloadedFilePath)) {
      return false;
    }

    try {
      if (this.portablePath) {
        this._replacePortable(relaunch);
      } else {
        const args = ['--updated', '/S'];
        if (relaunch) args.push('--force-run');
        spawn(this.downloadedFilePath, args, { detached: true, stdio: 'ignore' }).unref();
      }
      this.isInstalling = true;
      return true;
    } catch (e) {
      return false;
    }
  }

  /** A running exe can't be overwritten: a hidden helper does it once we've exited */
  _replacePortable(relaunch) {
    const script = [
      'for ($i = 0; $i -lt 60; $i++) {',
      '  try { Copy-Item -LiteralPath $env:ITZ_NEW -Destination $env:ITZ_TARGET -Force -ErrorAction Stop; break }',
      '  catch { Start-Sleep -Seconds 1 }',
      '}',
      "if ($env:ITZ_RELAUNCH -eq '1') { Start-Process -FilePath $env:ITZ_TARGET }",
      'Remove-Item -LiteralPath $env:ITZ_NEW -Force -ErrorAction SilentlyContinue',
    ].join('\n');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    // Launched through "start" so the helper survives the app exiting
    spawn('cmd.exe', ['/c', 'start', '""', '/min', 'powershell.exe', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], {
      env: {
        ...process.env,
        ITZ_NEW: this.downloadedFilePath,
        ITZ_TARGET: this.portablePath,
        ITZ_RELAUNCH: relaunch ? '1' : '0',
      },
      stdio: 'ignore',
      windowsHide: true,
    }).unref();
  }

  quitAndInstall() {
    if (!this.isReady) return false;
    this.send('update:status', { status: 'installing' });
    if (!this.install({ relaunch: true })) {
      // Start over from a fresh download at the next check
      this.isReady = false;
      this.send('update:status', { status: 'error', error: 'The update could not be started.', manual: true });
      return false;
    }
    setTimeout(() => app.quit(), 800);
    return true;
  }
}

module.exports = AutoUpdater;
