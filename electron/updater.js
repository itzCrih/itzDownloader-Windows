const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { app } = require('electron');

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

      if (!release || !release.tag_name) {
        this.send('update:status', { status: 'up-to-date', currentVersion: this.currentVersion, manual });
        return { status: 'up-to-date', currentVersion: this.currentVersion };
      }

      const hasUpdate = this.isNewerVersion(release.tag_name, this.currentVersion);

      if (hasUpdate) {
        // The portable edition updates itself with the portable exe, installs use the setup
        const assets = release.assets || [];
        const kind = this.portablePath ? 'portable' : 'setup';
        const setupAsset = assets.find((a) => a.name.endsWith('.exe') && a.name.toLowerCase().includes(kind));

        const downloadUrl = setupAsset ? setupAsset.browser_download_url : release.html_url;

        this.updateInfo = {
          version: release.tag_name.replace(/^v/i, ''),
          releaseNotes: release.body || 'New features and improvements.',
          downloadUrl,
          assetName: setupAsset ? setupAsset.name : null,
          assetSize: setupAsset ? setupAsset.size : 0,
          assetDigest: setupAsset?.digest || null,
          releaseUrl: release.html_url,
        };

        this.send('update:status', {
          status: 'available',
          updateInfo: this.updateInfo,
          manual,
        });

        // Download right away (never in development)
        if (setupAsset && app.isPackaged) {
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

  fetchLatestRelease() {
    return new Promise((resolve, reject) => {
      const options = {
        hostname: 'api.github.com',
        path: '/repos/itzCrih/itzDownloader-Windows/releases/latest',
        headers: {
          'User-Agent': 'itzDownloader-Desktop',
          Accept: 'application/vnd.github.v3+json',
        },
      };

      const req = https.get(options, (res) => {
        if (res.statusCode === 404) {
          return resolve(null);
        }
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          if (!isTrustedUpdateUrl(res.headers.location)) {
            return reject(new Error('Untrusted update redirect.'));
          }
          return https.get(res.headers.location, { headers: options.headers }, (redirRes) => {
            let data = '';
            redirRes.on('data', (c) => (data += c));
            redirRes.on('end', () => {
              try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
            });
          }).on('error', reject);
        }

        if (res.statusCode !== 200) {
          return reject(new Error(`GitHub API returned status ${res.statusCode}`));
        }

        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch (e) {
            reject(new Error('Failed to parse release payload'));
          }
        });
      });

      req.on('error', reject);
      req.setTimeout(8000, () => {
        req.destroy();
        reject(new Error('Update check request timed out'));
      });
    });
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
      await this.downloadFile(downloadUrl, targetPath, (progress) => {
        this.send('update:download-progress', progress);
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

  downloadFile(url, dest, onProgress, redirectCount = 0) {
    if (redirectCount > 6) {
      return Promise.reject(new Error('Too many redirects while downloading update.'));
    }

    if (!isTrustedUpdateUrl(url)) {
      return Promise.reject(new Error('Refusing to download update from an untrusted host.'));
    }

    return new Promise((resolve, reject) => {
      const req = https.get(url, { headers: { 'User-Agent': 'itzDownloader-Desktop' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          return resolve(this.downloadFile(nextUrl, dest, onProgress, redirectCount + 1));
        }

        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`Failed to download update: HTTP ${res.statusCode}`));
        }

        const totalBytes = parseInt(res.headers['content-length'] || 0, 10);
        let receivedBytes = 0;
        const file = fs.createWriteStream(dest);

        res.on('data', (chunk) => {
          receivedBytes += chunk.length;
          if (totalBytes > 0 && onProgress) {
            const percent = Math.min(100, Math.round((receivedBytes / totalBytes) * 100));
            onProgress({
              percent,
              receivedBytes,
              totalBytes,
            });
          }
        });

        res.pipe(file);

        file.on('finish', () => {
          file.close();
          resolve();
        });

        file.on('error', (err) => {
          fs.unlink(dest, () => {});
          reject(err);
        });
      });

      req.on('error', (err) => {
        fs.unlink(dest, () => {});
        reject(err);
      });
      req.setTimeout(30000, () => {
        req.destroy(new Error('Update download timed out.'));
      });
    });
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
    this.send('update:status', { status: 'installing' });
    if (!this.install({ relaunch: true })) return false;
    setTimeout(() => app.quit(), 800);
    return true;
  }
}

module.exports = AutoUpdater;
