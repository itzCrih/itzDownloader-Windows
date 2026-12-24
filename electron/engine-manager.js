const { execFile } = require('child_process');
const { promisify } = require('util');
const path = require('path');
const fs = require('fs');
const os = require('os');
const AdmZip = require('adm-zip');
const { downloadToFile } = require('./lib/http');

const run = promisify(execFile);

const YTDLP_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
const FFMPEG_URL = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip';
const YTDLP_CHECK_INTERVAL_MS = 12 * 3600 * 1000;
// A freshly downloaded exe can take a while on its first run (antivirus scan)
const FIRST_RUN_TIMEOUT_MS = 30000;
const DEDICATED_GPU = /nvidia|geforce|rtx|gtx|radeon|arc/i;

const exists = (file) => !!file && fs.existsSync(file);
const mtimeOf = (file) => {
  try { return fs.statSync(file).mtimeMs; } catch (e) { return 0; }
};

/**
 * Finds, installs and updates the two binaries every download relies on:
 * yt-dlp and FFmpeg. Lookup order: app folder, itzCut Desktop, system.
 */
class EngineManager {
  constructor(appDataPath) {
    this.appDataPath = appDataPath;
    this.binDir = path.join(appDataPath, 'bin');
    this.cacheFile = path.join(appDataPath, 'hardware-cache.json');
    this.ytDlpPath = null;
    this.ffmpegPath = null;
    this.ffprobePath = null;
    this.status = {
      ytDlpAvailable: false,
      ytDlpVersion: null,
      ytDlpSource: null, // 'local' | 'itzCut' | 'system'
      ffmpegAvailable: false,
      ffmpegVersion: null,
      ffmpegSource: null,
      hardwareAccels: { nvenc: false, qsv: false, amf: false },
      systemInfo: { cpuModel: '', cpuCores: 0, ramGb: 0, gpuDevices: [], primaryGpu: '' },
    };
    this._pending = new Map(); // operation name -> running promise
  }

  /** Concurrent callers of the same operation share a single run. */
  _once(name, operation) {
    if (!this._pending.has(name)) {
      this._pending.set(name, operation().finally(() => this._pending.delete(name)));
    }
    return this._pending.get(name);
  }

  _localBin(name) {
    return path.join(this.binDir, `${name}.exe`);
  }

  // ---------- Detection ----------

  async detect(forceRefresh = false) {
    // A forced refresh must not be satisfied by a cached detection already running
    if (forceRefresh && this._pending.has('detect')) await this._pending.get('detect').catch(() => {});
    return this._once('detect', () => this._detect(forceRefresh));
  }

  /** Detect again after a binary changed, ignoring a detection started before that. */
  async _redetect() {
    await this._pending.get('detect')?.catch(() => {});
    return this.detect();
  }

  async _detect(forceRefresh) {
    fs.mkdirSync(this.binDir, { recursive: true });
    const cache = (!forceRefresh && this._readCache()) || {};

    const ytDlp = await this._locate('yt-dlp');
    const ffmpeg = await this._locate('ffmpeg');
    const [ytDlpVersion, ffmpegVersion] = await Promise.all([
      this._version(ytDlp.file, ['--version'], /^(\S+)/, cache.ytDlp),
      this._version(ffmpeg.file, ['-version'], /ffmpeg version (\S+)/i, cache.ffmpeg),
    ]);

    this.ytDlpPath = ytDlpVersion ? ytDlp.file : null;
    this.ffmpegPath = ffmpegVersion ? ffmpeg.file : null;
    this.ffprobePath = null;
    if (this.ffmpegPath) {
      const sibling = path.join(path.dirname(this.ffmpegPath), 'ffprobe.exe');
      this.ffprobePath = exists(sibling) ? sibling : (await this._locate('ffprobe')).file;
    }

    const ytDlpCache = { path: ytDlp.file, mtime: mtimeOf(ytDlp.file), version: ytDlpVersion };
    const ffmpegCache = { path: ffmpeg.file, mtime: mtimeOf(ffmpeg.file), version: ffmpegVersion };
    // Encoders depend on the FFmpeg build: a different binary needs a new probe
    const sameFfmpeg = cache.ffmpeg?.path === ffmpegCache.path && cache.ffmpeg?.mtime === ffmpegCache.mtime;
    const hardwareAccels = this.ffmpegPath && ((sameFfmpeg && cache.hardwareAccels) || await this._probeEncoders());
    const systemInfo = cache.systemInfo?.primaryGpu ? cache.systemInfo : await this._readSystemInfo();

    this.status = {
      ytDlpAvailable: !!this.ytDlpPath,
      ytDlpVersion,
      ytDlpSource: this.ytDlpPath ? ytDlp.source : null,
      ffmpegAvailable: !!this.ffmpegPath,
      ffmpegVersion,
      ffmpegSource: this.ffmpegPath ? ffmpeg.source : null,
      hardwareAccels: hardwareAccels || { nvenc: false, qsv: false, amf: false },
      systemInfo,
    };
    this._writeCache({ ytDlp: ytDlpCache, ffmpeg: ffmpegCache, hardwareAccels, systemInfo });
    return this.status;
  }

  _readCache() {
    try {
      return JSON.parse(fs.readFileSync(this.cacheFile, 'utf8'));
    } catch (e) {
      return null;
    }
  }

  _writeCache(data) {
    try {
      fs.writeFileSync(this.cacheFile, JSON.stringify(data, null, 2), 'utf8');
    } catch (e) {
      console.error('[Engine] Could not write the cache:', e.message);
    }
  }

  async _locate(name) {
    const local = this._localBin(name);
    if (exists(local)) return { file: local, source: 'local' };
    const sibling = this._findInItzCut(name);
    if (sibling) return { file: sibling, source: 'itzCut' };
    return { file: await this._findInSystem(name), source: 'system' };
  }

  _findInItzCut(name) {
    const { APPDATA = '', LOCALAPPDATA = '' } = process.env;
    return [
      path.join(APPDATA, 'itzCut Desktop', 'bin'),
      path.join(APPDATA, 'itzcut-windows', 'bin'),
      path.join(LOCALAPPDATA, 'Programs', 'itzCut Desktop', 'resources', 'bin'),
    ].map((dir) => path.join(dir, `${name}.exe`)).find(exists) || null;
  }

  async _findInSystem(name) {
    const { LOCALAPPDATA = '', USERPROFILE = '', ProgramData = 'C:\\ProgramData' } = process.env;
    const known = [
      path.join(LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'),
      path.join(USERPROFILE, 'scoop', 'shims'),
      path.join(ProgramData, 'chocolatey', 'bin'),
    ].map((dir) => path.join(dir, `${name}.exe`)).find(exists);
    if (known) return known;
    try {
      const { stdout } = await run('where.exe', [`${name}.exe`], { windowsHide: true });
      return stdout.split(/\r?\n/).map((l) => l.trim()).find(exists) || null;
    } catch (e) {
      return null;
    }
  }

  /** Version of a binary, or null when it is missing or doesn't run. */
  async _version(file, args, pattern, cached) {
    if (!file) return null;
    if (cached?.version && cached.path === file && cached.mtime === mtimeOf(file)) return cached.version;
    try {
      const { stdout } = await run(file, args, { windowsHide: true, timeout: FIRST_RUN_TIMEOUT_MS });
      return stdout.trim().match(pattern)?.[1] || 'unknown';
    } catch (e) {
      console.error(`[Engine] ${file} does not run:`, e.message);
      return null;
    }
  }

  async _probeEncoders() {
    const test = (encoder) => run(this.ffmpegPath, [
      '-y', '-f', 'lavfi', '-i', 'testsrc=size=256x256:rate=1', '-c:v', encoder, '-pix_fmt', 'yuv420p', '-frames:v', '1', '-f', 'null', 'NUL',
    ], { windowsHide: true, timeout: 8000 }).then(() => true, () => false);
    const [nvenc, qsv, amf] = await Promise.all(['h264_nvenc', 'h264_qsv', 'h264_amf'].map(test));
    return { nvenc, qsv, amf };
  }

  async _readSystemInfo() {
    const cpus = os.cpus();
    let gpuDevices = [];
    try {
      const { stdout } = await run('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command', '(Get-CimInstance Win32_VideoController).Caption',
      ], { windowsHide: true, timeout: 10000 });
      gpuDevices = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    } catch (e) {
      console.error('[Engine] Could not read the GPU list:', e.message);
    }
    return {
      cpuModel: cpus[0]?.model.trim() || 'Unknown CPU',
      cpuCores: cpus.length,
      ramGb: Math.round(os.totalmem() / 1024 ** 3),
      gpuDevices,
      primaryGpu: gpuDevices.find((g) => DEDICATED_GPU.test(g)) || gpuDevices[0] || '',
    };
  }

  // ---------- Installation ----------

  async _download(url, dest, label, onProgress) {
    onProgress?.({ status: 'starting', percent: 0, message: `Connecting to the ${label} server...` });
    let lastPercent = -1;
    await downloadToFile(url, dest, {
      onProgress: ({ receivedBytes, totalBytes }) => {
        const percent = totalBytes ? Math.min(99, Math.round((receivedBytes / totalBytes) * 100)) : 0;
        if (percent === lastPercent) return;
        lastPercent = percent;
        const mb = (bytes) => Math.round(bytes / 1048576);
        onProgress?.({ status: 'downloading', percent, message: `Downloading ${label}: ${mb(receivedBytes)} of ${mb(totalBytes)} MB` });
      },
    });
  }

  /** Swap a binary atomically. A running exe can be renamed, but not overwritten. */
  _replaceBinary(tempPath, name) {
    const target = this._localBin(name);
    const old = `${target}.old`;
    fs.rmSync(old, { force: true });
    if (exists(target)) fs.renameSync(target, old);
    fs.renameSync(tempPath, target);
    try { fs.rmSync(old, { force: true }); } catch (e) { /* still running: removed next time */ }
  }

  downloadYtDlp(onProgress) {
    return this._once('yt-dlp', async () => {
      fs.mkdirSync(this.binDir, { recursive: true });
      const tempPath = path.join(this.binDir, 'yt-dlp.download.tmp');
      await this._download(YTDLP_URL, tempPath, 'yt-dlp', onProgress);
      this._replaceBinary(tempPath, 'yt-dlp');
      this._stampYtDlpCheck();
      return this._redetect();
    });
  }

  async updateYtDlp(onProgress) {
    if (!exists(this._localBin('yt-dlp'))) return this.downloadYtDlp(onProgress);
    try {
      return await this._selfUpdateYtDlp();
    } catch (e) {
      return this.downloadYtDlp(onProgress);
    }
  }

  _selfUpdateYtDlp() {
    return this._once('yt-dlp', async () => {
      await run(this._localBin('yt-dlp'), ['--ignore-config', '-U'], { windowsHide: true, timeout: 180000 });
      this._stampYtDlpCheck();
      return this._redetect();
    });
  }

  /**
   * YouTube changes often and an old yt-dlp stops working, so the app keeps its
   * own copy and updates it silently (at most twice a day).
   */
  async keepYtDlpFresh() {
    try {
      if (!exists(this._localBin('yt-dlp'))) await this.downloadYtDlp();
      else if (Date.now() - this._lastYtDlpCheck() > YTDLP_CHECK_INTERVAL_MS) await this._selfUpdateYtDlp();
    } catch (err) {
      console.error('[Engine] yt-dlp auto-update failed:', err.message);
    }
  }

  /** Wait for a running update, but never hold the user up for more than 45s */
  async whenYtDlpFresh() {
    const update = this._pending.get('yt-dlp');
    if (!update) return;
    let timer;
    await Promise.race([
      update.catch(() => {}),
      new Promise((resolve) => { timer = setTimeout(resolve, 45000); }),
    ]);
    clearTimeout(timer);
  }

  get _stampFile() {
    return path.join(this.appDataPath, 'ytdlp-update.json');
  }

  _lastYtDlpCheck() {
    try {
      return JSON.parse(fs.readFileSync(this._stampFile, 'utf8')).checkedAt || 0;
    } catch (e) {
      return 0;
    }
  }

  _stampYtDlpCheck() {
    fs.writeFileSync(this._stampFile, JSON.stringify({ checkedAt: Date.now() }));
  }

  downloadFfmpeg(onProgress) {
    return this._once('ffmpeg', async () => {
      fs.mkdirSync(this.binDir, { recursive: true });
      const zipPath = path.join(this.binDir, 'ffmpeg.download.zip');
      try {
        await this._download(FFMPEG_URL, zipPath, 'FFmpeg', onProgress);
        onProgress?.({ status: 'extracting', percent: 99, message: 'Extracting FFmpeg...' });
        const entries = new AdmZip(zipPath).getEntries();
        for (const name of ['ffmpeg', 'ffprobe']) {
          const entry = entries.find((e) => e.entryName.toLowerCase().endsWith(`/${name}.exe`));
          if (!entry) throw new Error(`${name}.exe is missing from the downloaded archive.`);
          const tempPath = path.join(this.binDir, `${name}.download.tmp`);
          await fs.promises.writeFile(tempPath, entry.getData());
          this._replaceBinary(tempPath, name);
        }
      } finally {
        await fs.promises.rm(zipPath, { force: true }).catch(() => {});
      }
      return this._redetect();
    });
  }

  /** Install whatever is missing, reporting a single overall progress. */
  async ensureAllEngines(onProgress) {
    if (!this.status.ytDlpAvailable || !this.status.ffmpegAvailable) await this.detect();
    const missing = [
      !this.status.ytDlpAvailable && { engine: 'yt-dlp', title: 'Setting up yt-dlp', install: (cb) => this.downloadYtDlp(cb), from: 0, share: 0.1 },
      !this.status.ffmpegAvailable && { engine: 'ffmpeg', title: 'Setting up FFmpeg', install: (cb) => this.downloadFfmpeg(cb), from: 10, share: 0.89 },
    ].filter(Boolean);
    if (missing.length === 0) return this.status;

    try {
      for (const { engine, title, install, from, share } of missing) {
        const report = (percent, detail) => onProgress?.({ isInstalling: true, engine, title, percent: Math.round(from + percent * share), detail });
        report(0, 'This only happens once.');
        await install((p) => report(p.percent || 0, p.message));
      }
    } catch (err) {
      onProgress?.({ isInstalling: false, error: err.message });
      throw err;
    }
    const ready = this.status.ytDlpAvailable && this.status.ffmpegAvailable;
    onProgress?.({ isInstalling: false, status: this.status, error: ready ? null : 'An engine was installed but does not start.' });
    return this.status;
  }
}

module.exports = EngineManager;
