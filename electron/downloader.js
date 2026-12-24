const { spawn, execFile } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { StringDecoder } = require('string_decoder');
const { BROWSER_UA, downloadToFile } = require('./lib/http');
const { isDomainAllowed, validateMediaUrl, detectPlatform, normalizeMediaUrl } = require('./lib/media-url');
const { inspectSpotify, inspectTikTok } = require('./lib/providers');
const ytdlp = require('./lib/ytdlp');

// YouTube needs a JavaScript runtime to be decoded. The app ships one (Electron's
// own Node), so users don't have to install anything.
const JS_RUNTIME_ARGS = process.versions.electron
  ? ['--no-js-runtimes', '--js-runtimes', `node:${process.execPath}`]
  : ['--js-runtimes', 'node'];
const BASE_ARGS = ['--ignore-config', '--encoding', 'utf-8', '--socket-timeout', '30'];
const ytDlpSpawnOptions = () => ({ windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });

// Browsers tried, in order, when a video requires a signed-in account.
// Firefox first: Chromium browsers lock and encrypt their cookies.
const LOGIN_BROWSERS = ['firefox', 'brave', 'chrome', 'edge'];

const PLATFORM_FOLDER_NAMES = {
  youtube: 'YouTube', tiktok: 'TikTok', spotify: 'Spotify', instagram: 'Instagram', twitter: 'Twitter',
  soundcloud: 'SoundCloud', twitch: 'Twitch', facebook: 'Facebook', reddit: 'Reddit', vimeo: 'Vimeo',
};

const AUDIO_CODEC_ARGS = {
  mp3: ['-c:a', 'libmp3lame'],
  flac: ['-c:a', 'flac'],
  wav: ['-c:a', 'pcm_s16le'],
  m4a: ['-c:a', 'aac', '-b:a', '256k'],
  opus: ['-c:a', 'libopus', '-b:a', '192k'],
  vorbis: ['-c:a', 'libvorbis', '-q:a', '6'],
};

const H264_QUALITY_ARGS = {
  h264_nvenc: ['-preset', 'p4', '-cq', '20'],
  h264_qsv: ['-global_quality', '20'],
  h264_amf: ['-rc', 'cqp', '-qp_i', '20', '-qp_p', '20'],
  libx264: ['-preset', 'veryfast', '-crf', '20'],
};

class CanceledError extends Error {
  constructor() {
    super('Download canceled.');
    this.canceled = true;
  }
}

const removeFile = (file) => fs.promises.rm(file, { force: true, maxRetries: 3, retryDelay: 200 }).catch(() => {});

/** Split a process stream into complete lines, even when a chunk cuts one in half. */
function onLines(stream, callback) {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  stream.on('data', (chunk) => {
    const lines = (pending + decoder.write(chunk)).split(/\r?\n|\r/);
    pending = lines.pop();
    lines.forEach((line) => line && callback(line));
  });
  stream.on('end', () => {
    pending += decoder.end();
    if (pending) callback(pending);
  });
}

function killProcessTree(proc) {
  if (!proc?.pid) return;
  // yt-dlp spawns FFmpeg children, so the whole tree has to go
  if (process.platform === 'win32') execFile('taskkill', ['/F', '/T', '/PID', String(proc.pid)], { windowsHide: true }, () => {});
  else proc.kill('SIGKILL');
}

/** File name for direct downloads, following the same templates used with yt-dlp. */
function buildDirectFileName(template, { title, id, author, createdAt }) {
  const clean = (text, max) => Array.from(String(text || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim())
    .slice(0, max).join('').replace(/[. ]+$/, '');
  const name = clean(title, 90) || 'TikTok';
  switch (template) {
    case 'title': return name;
    case 'uploader_title': return `${clean(author, 40) || 'Unknown'} - ${name}`;
    case 'date_title': return `${createdAt ? new Date(createdAt).toISOString().slice(0, 10) : 'Unknown'} - ${name}`;
    default: return id ? `${name} [${id}]` : name;
  }
}

/** FFmpeg scale filter for a custom resolution, or null when none applies. */
function buildScaleFilter(resolution) {
  const box = resolution.match(/^(\d{2,5})\s*[x*×]\s*(\d{2,5})$/);
  if (box) {
    const [, w, h] = box;
    return `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`;
  }
  const height = resolution.match(/^(\d{2,5})\s*p?$/);
  return height ? `scale=-2:${height[1]}` : null;
}

class Downloader {
  constructor(engineManager) {
    this.engineManager = engineManager;
    this.activeJobs = new Map(); // jobId -> job
    this.youtubeRequests = []; // timestamps of recent YouTube requests
    this.workingBrowser = null; // browser whose session last unlocked a video
  }

  // ---------- Shared helpers ----------

  _pickH264Encoder(preferred = 'auto') {
    const hw = this.engineManager.status?.hardwareAccels || {};
    if (preferred === 'cpu') return 'libx264';
    if (hw[preferred]) return `h264_${preferred}`;
    const detected = ['nvenc', 'qsv', 'amf'].find((name) => hw[name]);
    return detected ? `h264_${detected}` : 'libx264';
  }

  async _ensureYtDlp() {
    await this.engineManager.whenYtDlpFresh();
    if (!this.engineManager.ytDlpPath) await this.engineManager.detect();
    if (!this.engineManager.ytDlpPath) throw new Error('yt-dlp is missing. Install it from the Settings tab.');
  }

  /** Arguments every YouTube request needs, pacing rapid bursts to avoid rate limits. */
  _youtubeArgs() {
    const now = Date.now();
    this.youtubeRequests = this.youtubeRequests.filter((t) => now - t < 30000);
    this.youtubeRequests.push(now);
    const args = ['--retry-sleep', '429:5', ...JS_RUNTIME_ARGS];
    if (this.youtubeRequests.length >= 3) args.push('--sleep-requests', '0.75');
    return args;
  }

  _loginBrowsers(exclude = []) {
    return [...new Set([this.workingBrowser, ...LOGIN_BROWSERS])].filter((b) => b && !exclude.includes(b));
  }

  // ---------- Inspection ----------

  /** Read title, duration, thumbnail and available formats of a link. */
  async inspectUrl(targetUrl, options = {}) {
    if (!targetUrl || typeof targetUrl !== 'string') throw new Error('Please enter a valid URL.');
    const validation = validateMediaUrl(targetUrl);
    if (!validation.isValid) throw new Error(validation.error);

    const url = normalizeMediaUrl(targetUrl);
    const platform = detectPlatform(url);
    if (platform === 'spotify') return inspectSpotify(url);
    if (platform === 'tiktok') {
      try {
        return await inspectTikTok(url);
      } catch (e) {
        // TikWM is down or doesn't know the video: let yt-dlp try
      }
    }

    await this._ensureYtDlp();
    const info = await this._fetchInfo(url, platform, options);
    return this._describeMedia(url, platform, info);
  }

  async _fetchInfo(url, platform, options) {
    const isYoutube = platform === 'youtube';
    const chosen = ytdlp.sanitizeBrowser(options.cookiesBrowser);
    const attempt = (browser) => this._dumpJson(url, { isYoutube, browser, proxy: ytdlp.sanitizeProxy(options.proxy) });

    let error;
    try {
      return await attempt(chosen);
    } catch (err) {
      error = err;
    }
    if (chosen && ytdlp.isCookieAccessError(error.stderr)) {
      try {
        return await attempt(null);
      } catch (err) {
        error = err;
      }
    }
    // "none" means the user doesn't want browser sessions to be used at all
    if (isYoutube && options.cookiesBrowser !== 'none' && ytdlp.needsLogin(error.stderr)) {
      for (const browser of this._loginBrowsers([chosen])) {
        try {
          const info = await attempt(browser);
          this.workingBrowser = browser;
          return info;
        } catch (e) {
          // Not signed in there: try the next browser
        }
      }
    }
    throw new Error(ytdlp.formatYtDlpError(error.stderr || error.message));
  }

  _dumpJson(url, { isYoutube, browser, proxy }) {
    const args = [...BASE_ARGS, '--dump-single-json', '--no-warnings', '--skip-download'];
    if (isYoutube) {
      args.push(...this._youtubeArgs());
      const { pathname, searchParams } = new URL(url);
      const isPlaylist = searchParams.has('list') && !/^\/(shorts|live|embed)\//.test(pathname);
      args.push(isPlaylist ? '--flat-playlist' : '--no-playlist');
    } else {
      args.push('--no-playlist');
    }
    if (browser) args.push('--cookies-from-browser', browser);
    if (proxy) args.push('--proxy', proxy);
    args.push('--', url);

    return new Promise((resolve, reject) => {
      const options = { ...ytDlpSpawnOptions(), encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 240000 };
      execFile(this.engineManager.ytDlpPath, args, options, (err, stdout, stderr) => {
        if (err) {
          const failure = new Error(err.killed ? 'Connection timed out.' : err.message);
          failure.stderr = err.killed ? 'ERROR: timed out' : stderr.trim();
          return reject(failure);
        }
        try {
          return resolve(JSON.parse(stdout));
        } catch (e) {
          return reject(new Error('Could not read the metadata of this link.'));
        }
      });
    });
  }

  _describeMedia(url, platform, info) {
    if (!info || typeof info !== 'object') throw new Error('No downloadable media was found at this link.');
    const lastThumbnail = (item) => item.thumbnail || item.thumbnails?.at(-1)?.url || null;

    if (info._type === 'playlist') {
      const entries = (info.entries || []).filter(Boolean).map((entry, i) => ({
        index: i + 1,
        id: entry.id || `entry_${i}`,
        title: entry.title || `Item ${i + 1}`,
        author: entry.uploader || entry.channel || info.uploader || platform,
        duration: entry.duration || 0,
        thumbnail: lastThumbnail(entry),
        url: platform === 'youtube' && entry.id
          ? `https://www.youtube.com/watch?v=${entry.id}`
          : entry.webpage_url || entry.original_url || entry.url || url,
      }));
      if (entries.length === 0) throw new Error('This playlist is empty or private.');

      const parsed = new URL(url);
      const isShortLink = parsed.hostname === 'youtu.be';
      const videoId = platform === 'youtube'
        ? parsed.searchParams.get('v') || (isShortLink ? parsed.pathname.slice(1) : null)
        : null;
      const current = entries.find((e) => e.id === videoId);
      return {
        url,
        isPlaylist: true,
        isVideoAndPlaylist: !!videoId,
        singleVideoId: videoId,
        singleVideoTitle: current?.title || null,
        singleVideoThumbnail: current?.thumbnail || null,
        title: info.title || 'Playlist',
        author: info.uploader || info.channel || entries[0].author,
        duration: entries.reduce((sum, e) => sum + e.duration, 0),
        thumbnail: lastThumbnail(info) || entries[0].thumbnail,
        platform,
        itemCount: entries.length,
        entries,
        isLive: false,
        isAudioOnly: platform === 'soundcloud',
        resolutions: [],
      };
    }

    if (!info.formats?.length && !info.url) {
      throw new Error('No downloadable video or audio streams were found for this media link.');
    }

    const byHeight = new Map();
    for (const f of info.formats || []) {
      if (f.height && f.vcodec !== 'none' && !byHeight.has(f.height)) byHeight.set(f.height, f);
    }
    const resolutions = [...byHeight.values()].sort((a, b) => b.height - a.height).map((f) => ({
      height: f.height,
      fps: f.fps || 30,
      label: f.height >= 2160 ? `4K · ${f.height}p` : f.height >= 1440 ? `2K · ${f.height}p` : `${f.height}p`,
    }));

    return {
      url,
      isPlaylist: false,
      title: info.title || 'Untitled Media',
      author: info.uploader || info.channel || info.creator || platform,
      duration: info.duration || 0,
      thumbnail: lastThumbnail(info),
      platform,
      isLive: !!info.is_live,
      resolutions,
      isAudioOnly: false,
    };
  }

  // ---------- Job lifecycle ----------

  /**
   * Run a download from start to finish. The job stays registered for its whole
   * life (metadata, transfer, conversion), so it can be canceled at any point.
   */
  async startDownload(config, onProgress = () => {}, onLog = () => {}) {
    const { jobId } = config;
    if (this.activeJobs.has(jobId)) throw new Error('This download is already running.');
    if (!isDomainAllowed(config.url)) throw new Error('This domain is blocked by security policy.');

    const job = {
      id: jobId,
      config,
      url: normalizeMediaUrl(config.url),
      prefs: ytdlp.normalizePrefs(config.prefs),
      media: ytdlp.resolveMediaOptions(config.preset, config.customOptions),
      proc: null,
      abort: new AbortController(),
      canceled: false,
      createdFiles: new Set(), // files written by this job, removed if it is canceled
      report: (progress) => { if (!job.canceled) onProgress({ jobId, ...progress }); },
      log: onLog,
    };
    this.activeJobs.set(jobId, job);

    try {
      job.outputDir = await this._prepareOutputDir(job);
      const outputPath = await this._download(job);
      this._assertRunning(job);
      const { size } = await fs.promises.stat(outputPath).catch(() => {
        throw new Error('The download ended but no file was created.');
      });
      return { jobId, outputPath, outputSize: size };
    } catch (err) {
      if (!job.canceled) throw err.code === 'ENOSPC' ? new Error(ytdlp.formatYtDlpError('ERROR: no space left')) : err;
      await this._removePartials(job);
      throw new CanceledError();
    } finally {
      this.activeJobs.delete(jobId);
    }
  }

  cancelDownload(jobId) {
    const job = this.activeJobs.get(jobId);
    if (!job || job.canceled) return false;
    job.canceled = true;
    job.abort.abort();
    killProcessTree(job.proc);
    return true;
  }

  /** Cancel everything and wait (briefly) until partial files are gone. */
  async shutdown() {
    for (const jobId of this.activeJobs.keys()) this.cancelDownload(jobId);
    const deadline = Date.now() + 4000;
    while (this.activeJobs.size > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  }

  _assertRunning(job) {
    if (job.canceled) throw new CanceledError();
  }

  async _prepareOutputDir(job) {
    const requested = typeof job.config.outputDir === 'string' ? job.config.outputDir.trim() : '';
    const base = path.isAbsolute(requested) ? path.resolve(requested) : path.join(os.homedir(), 'Downloads', 'itzDownloader');
    const folder = job.prefs.organizeByPlatform
      ? PLATFORM_FOLDER_NAMES[job.config.platform] || PLATFORM_FOLDER_NAMES[detectPlatform(job.url)]
      : null;
    const dir = folder ? path.join(base, folder) : base;
    await fs.promises.mkdir(dir, { recursive: true });
    return dir;
  }

  /** Delete only what this job wrote: the folder may hold other downloads in progress. */
  async _removePartials(job) {
    for (const file of job.createdFiles) {
      const dir = path.dirname(file);
      const { name, ext, base } = path.parse(file);
      const leftovers = new Set([base, `${base}.part`, `${base}.ytdl`, `${name}.temp${ext}`]);
      const entries = await fs.promises.readdir(dir).catch(() => []);
      await Promise.all(entries
        .filter((entry) => leftovers.has(entry) || entry.startsWith(`${base}.part-Frag`))
        .map((entry) => removeFile(path.join(dir, entry))));
    }
  }

  /** Run a child process bound to a job. Resolves with its exit code. */
  _run(job, exe, args, options, { onStdout, onStderr }) {
    this._assertRunning(job);
    return new Promise((resolve, reject) => {
      const proc = spawn(exe, args, options);
      job.proc = proc;
      onLines(proc.stdout, onStdout);
      onLines(proc.stderr, onStderr);
      proc.on('error', (err) => {
        job.proc = null;
        reject(err);
      });
      proc.on('close', (code) => {
        job.proc = null;
        if (job.canceled) reject(new CanceledError());
        else resolve(code);
      });
    });
  }

  async _download(job) {
    const platform = detectPlatform(job.url);
    if (platform === 'tiktok') {
      try {
        const direct = await this._downloadTikTok(job);
        if (direct) return direct;
      } catch (err) {
        this._assertRunning(job);
        job.log(`[TikTok] Direct download failed: ${err.message}. Trying yt-dlp...`);
      }
    }

    await this._ensureYtDlp();
    let source = job.url;
    if (platform === 'spotify') {
      const track = job.config.targetSearch ? { ...job.config } : await inspectSpotify(job.url);
      if (!/^ytsearch1:/.test(track.targetSearch || '')) throw new Error('This Spotify link cannot be downloaded as a single track.');
      job.log(`[Spotify] Searching "${track.title}" by ${track.author}`);
      source = track.targetSearch;
    }

    const file = await this._downloadWithYtDlp(job, source, platform);
    return job.media.type === 'video' ? this._ensureCompatibleVideo(job, file) : file;
  }

  // ---------- yt-dlp ----------

  _buildYtDlpArgs(job, source, { isYoutube, isSpotify, browser }) {
    const { prefs, media, config } = job;
    const custom = config.customOptions || {};
    const args = [
      ...BASE_ARGS,
      '--newline', '--progress', '--no-quiet', '--no-simulate',
      '--print', `after_move:${ytdlp.FILE_MARKER}%(filepath)s`,
      '--no-mtime', '--no-playlist', '--windows-filenames', '--embed-metadata',
      '--concurrent-fragments', String(prefs.concurrentFragments),
      '--buffer-size', '64K',
      '--http-chunk-size', '10M',
      '--retries', String(prefs.retries), '--fragment-retries', String(prefs.retries),
      prefs.overwriteFiles ? '--force-overwrites' : '--no-overwrites',
    ];

    if (isYoutube) {
      args.push(...this._youtubeArgs());
      if (prefs.sponsorBlock) args.push('--sponsorblock-remove', 'sponsor,selfpromo,interaction');
    }
    if (browser) args.push('--cookies-from-browser', browser);

    const proxy = ytdlp.sanitizeProxy(config.proxy);
    if (proxy) args.push('--proxy', proxy);
    if (this.engineManager.ffmpegPath) args.push('--ffmpeg-location', path.dirname(this.engineManager.ffmpegPath));

    // The ID of a Spotify job belongs to the matched YouTube video, so it is left out
    const template = isSpotify && prefs.filenameTemplate === 'title_id' ? 'title' : prefs.filenameTemplate;
    args.push('-o', ytdlp.outputTemplate(job.outputDir, template));

    if (prefs.embedChapters && media.type === 'video') args.push('--embed-chapters');
    args.push(...ytdlp.buildMediaArgs(media));

    // A per-download limit (Advanced) wins over the global one, "unlimited" included
    const rateLimit = ytdlp.sanitizeRateLimit(custom.rateLimit || config.globalRateLimit);
    if (rateLimit) args.push('--limit-rate', rateLimit);

    if (config.preset === 'custom') {
      const extra = ytdlp.parseExtraArgs(custom.extraArgs);
      if (extra.length > 0) {
        args.push(...extra);
        job.log(`[yt-dlp] Custom flags applied: ${extra.join(' ')}`);
      }
    }
    args.push('--', source);
    return args;
  }

  async _downloadWithYtDlp(job, source, platform) {
    const isSpotify = platform === 'spotify';
    const isYoutube = isSpotify || platform === 'youtube';
    const requested = job.config.customOptions?.cookiesBrowser || job.config.cookiesBrowser;
    // Spotify tracks are public YouTube searches: browser sessions are never used
    const chosen = isSpotify ? null : ytdlp.sanitizeBrowser(requested);
    const canSignIn = platform === 'youtube' && requested !== 'none';
    const context = { isYoutube, isSpotify };

    let result = await this._runYtDlp(job, source, { ...context, browser: chosen });
    if (!result.file && chosen && ytdlp.isCookieAccessError(result.stderr)) {
      job.log(`[Cookies] ${chosen} cookies can't be read. Continuing without them...`);
      result = await this._runYtDlp(job, source, { ...context, browser: null });
    }
    if (!result.file && canSignIn && ytdlp.needsLogin(result.stderr)) {
      for (const browser of this._loginBrowsers([chosen])) {
        job.log(`[YouTube] Sign-in required. Retrying with your ${browser} session...`);
        const retry = await this._runYtDlp(job, source, { ...context, browser });
        if (retry.file) {
          this.workingBrowser = browser;
          result = retry;
          break;
        }
      }
    }
    if (!result.file) {
      // yt-dlp unpacks itself in the temp folder: on a full disk it can die without a message
      const reason = result.stderr.trim() || (await this._isDiskFull(job.outputDir) ? 'ERROR: no space left' : '');
      throw new Error(ytdlp.formatYtDlpError(reason));
    }
    return result.file;
  }

  async _isDiskFull(outputDir) {
    const free = await Promise.all([outputDir, os.tmpdir()].map(async (dir) => {
      const { bavail, bsize } = await fs.promises.statfs(dir).catch(() => ({ bavail: Infinity, bsize: 1 }));
      return bavail * bsize;
    }));
    return Math.min(...free) < 100 * 1024 * 1024;
  }

  async _runYtDlp(job, source, context) {
    const args = this._buildYtDlpArgs(job, source, context);
    const visibleArgs = args.map((arg, i) => (args[i - 1] === '--proxy' ? ytdlp.maskProxy(arg) : arg));
    job.log(`[yt-dlp] ${visibleArgs.join(' ')}`);

    let file = null;
    let stderr = '';
    let lastPercent = 0;
    const code = await this._run(job, this.engineManager.ytDlpPath, args, ytDlpSpawnOptions(), {
      onStdout: (line) => {
        if (line.startsWith(ytdlp.FILE_MARKER)) {
          file = line.slice(ytdlp.FILE_MARKER.length).trim();
          return;
        }
        job.log(line);
        const progress = ytdlp.parseProgressLine(line);
        if (progress) {
          lastPercent = progress.percent;
          job.report(progress);
          return;
        }
        const created = ytdlp.parseCreatedFile(line);
        if (created) job.createdFiles.add(path.resolve(created));
        const stage = ytdlp.parseStage(line);
        if (stage) job.report({ status: 'converting', percent: Math.max(95, Math.min(99, lastPercent)), stage });
      },
      onStderr: (line) => {
        stderr = `${stderr}${line}\n`.slice(-20000);
        job.log(`[stderr] ${line}`);
      },
    });
    return { file: code === 0 ? file : null, stderr };
  }

  // ---------- TikTok ----------

  /** Download the clean stream from TikWM. Returns null when there is nothing suitable. */
  async _downloadTikTok(job) {
    const { media, prefs } = job;
    const info = await inspectTikTok(job.url);
    this._assertRunning(job);
    const isAudio = media.type === 'audio';
    const streamUrl = isAudio ? info.tiktokDirectAudio || info.tiktokDirectVideo : info.tiktokDirectVideo;
    if (!streamUrl) return null;
    if (isAudio && !this.engineManager.ffmpegPath) throw new Error('FFmpeg is required to convert audio');

    const ext = isAudio ? { vorbis: 'ogg' }[media.audioFormat] || media.audioFormat : 'mp4';
    const finalPath = path.join(job.outputDir, `${buildDirectFileName(prefs.filenameTemplate, info)}.${ext}`);
    if (!prefs.overwriteFiles && fs.existsSync(finalPath)) {
      job.log(`[TikTok] ${finalPath} has already been downloaded`);
      return finalPath;
    }

    job.log(`[TikTok] Downloading ${isAudio ? 'audio track' : 'video without watermark'}...`);
    const tempPath = this._tempPath(job, isAudio ? '.bin' : '.mp4');
    await this._downloadStream(job, streamUrl, tempPath);

    let ready = tempPath;
    if (isAudio) {
      ready = this._tempPath(job, `.${ext}`);
      const args = ['-i', tempPath, '-vn', ...AUDIO_CODEC_ARGS[media.audioFormat]];
      if (media.audioFormat === 'mp3') args.push('-b:a', media.audioBitrate);
      const converted = await this._runFfmpeg(job, args, ready, { duration: info.duration, stage: `Encoding audio to ${ext.toUpperCase()}` });
      await removeFile(tempPath);
      if (!converted) throw new Error('Audio conversion failed.');
    } else {
      ready = await this._ensureCompatibleVideo(job, tempPath);
    }
    this._assertRunning(job);
    await fs.promises.rename(ready, finalPath);
    return finalPath;
  }

  async _downloadStream(job, url, dest) {
    const startedAt = Date.now();
    let reportedAt = 0;
    await downloadToFile(url, dest, {
      headers: { 'User-Agent': BROWSER_UA, Referer: 'https://www.tiktok.com/' },
      signal: job.abort.signal,
      onProgress: ({ receivedBytes, totalBytes }) => {
        const now = Date.now();
        if (now - reportedAt < 200) return;
        reportedAt = now;
        const bytesPerSec = receivedBytes / Math.max(0.001, (now - startedAt) / 1000);
        const remaining = totalBytes ? Math.round((totalBytes - receivedBytes) / bytesPerSec) : null;
        const pad = (n) => String(n).padStart(2, '0');
        job.report({
          status: 'downloading',
          percent: totalBytes ? Math.min(99, Math.round((receivedBytes / totalBytes) * 100)) : 0,
          speed: `${(bytesPerSec / 1048576).toFixed(2)} MiB/s`,
          totalSize: totalBytes ? `${(totalBytes / 1048576).toFixed(1)} MiB` : null,
          eta: remaining === null ? null : `${pad(Math.floor(remaining / 60))}:${pad(remaining % 60)}`,
        });
      },
    });
  }

  // ---------- FFmpeg ----------

  _tempPath(job, ext) {
    const file = path.join(job.outputDir, `.itz-${job.id.replace(/[^\w-]/g, '').slice(-40)}-${Date.now()}${ext}`);
    job.createdFiles.add(file);
    return file;
  }

  /** Run FFmpeg with real progress. Returns false (and removes the output) on failure. */
  async _runFfmpeg(job, args, outputPath, { duration = 0, stage, speed = null }) {
    let speedLabel = speed;
    let lastError = '';
    job.report({ status: 'converting', percent: 0, speed: speedLabel, stage });
    const code = await this._run(job, this.engineManager.ffmpegPath, [
      '-y', '-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1', ...args, outputPath,
    ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }, {
      onStdout: (line) => {
        const [key, value = ''] = line.split('=');
        if (key === 'speed' && /\d/.test(value)) speedLabel = [speed, value.trim()].filter(Boolean).join(' · ');
        if (key !== 'out_time_us' || !(duration > 0)) return;
        const percent = Math.round((parseInt(value, 10) / 1e6 / duration) * 100);
        if (percent >= 0) job.report({ status: 'converting', percent: Math.min(99, percent), speed: speedLabel, stage });
      },
      onStderr: (line) => {
        lastError = line;
        job.log(`[FFmpeg] ${line}`);
      },
    });
    if (code === 0 && fs.existsSync(outputPath)) return true;
    job.log(`[FFmpeg] Failed with code ${code}. ${lastError}`);
    await removeFile(outputPath);
    return false;
  }

  _probe(filePath) {
    const { ffprobePath } = this.engineManager;
    if (!ffprobePath) return Promise.resolve(null);
    return new Promise((resolve) => {
      const args = ['-v', 'quiet', '-print_format', 'json', '-show_streams', '-show_format', filePath];
      execFile(ffprobePath, args, { windowsHide: true, encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
        if (err) return resolve(null);
        try {
          const { streams = [], format = {} } = JSON.parse(stdout);
          const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
          const audio = streams.find((s) => s.codec_type === 'audio');
          return resolve({
            videoCodec: video?.codec_name || null,
            pixFmt: video?.pix_fmt || null,
            audioCodec: audio?.codec_name || null,
            duration: parseFloat(format.duration) || 0,
          });
        } catch (e) {
          return resolve(null);
        }
      });
    });
  }

  /**
   * MP4 files must open in After Effects, Premiere and the stock Windows player,
   * none of which decode VP9/AV1. Re-encodes (or strips audio) only when needed.
   */
  async _ensureCompatibleVideo(job, filePath) {
    const { media, prefs } = job;
    if (!this.engineManager.ffmpegPath) return filePath;
    const streams = await this._probe(filePath);
    this._assertRunning(job);
    if (!streams?.videoCodec) return filePath;

    const sourceExt = path.extname(filePath).toLowerCase();
    const scale = media.fastReencode ? buildScaleFilter(media.customResolution) : null;
    const isStandardVideo = streams.videoCodec === 'h264' && (!streams.pixFmt || streams.pixFmt === 'yuv420p');
    const encodeVideo = media.fastReencode
      ? !isStandardVideo || !!scale
      : media.format === 'mp4' && ['av1', 'vp9', 'vp8'].includes(streams.videoCodec);
    const stripAudio = media.noAudio && !!streams.audioCodec;
    const encodeAudio = !media.noAudio && !!streams.audioCodec && streams.audioCodec !== 'aac' && (media.fastReencode || encodeVideo);
    if (!encodeVideo && !stripAudio && !encodeAudio) return filePath;

    // H.264/AAC can't live in WebM; every other container is preserved
    const outputExt = (encodeVideo || encodeAudio) && sourceExt !== '.mkv' ? '.mp4' : sourceExt;
    const convert = (encoder) => {
      const args = ['-i', filePath, '-map', '0:v:0'];
      if (!media.noAudio) args.push('-map', '0:a:0?');
      if (encodeVideo) args.push(...(scale ? ['-vf', scale] : []), '-c:v', encoder, '-pix_fmt', 'yuv420p', ...H264_QUALITY_ARGS[encoder]);
      else args.push('-c:v', 'copy');
      args.push(...(media.noAudio ? ['-an'] : encodeAudio ? ['-c:a', 'aac', '-b:a', '192k'] : ['-c:a', 'copy']));
      if (outputExt === '.mp4') args.push('-movflags', '+faststart');
      const output = this._tempPath(job, outputExt);
      const stage = encodeVideo ? 'Re-encoding to H.264' : stripAudio ? 'Removing audio track' : 'Converting audio to AAC';
      return this._runFfmpeg(job, args, output, { duration: streams.duration, stage, speed: encodeVideo ? encoder : null })
        .then((ok) => (ok ? output : null));
    };

    const encoder = this._pickH264Encoder(prefs.preferredEncoder);
    let output = await convert(encoder);
    if (!output && encodeVideo && encoder !== 'libx264') {
      job.log(`[FFmpeg] ${encoder} failed, retrying on the CPU...`);
      output = await convert('libx264');
    }
    if (!output) {
      job.log('[FFmpeg] Conversion failed: the original file was kept.');
      return filePath;
    }

    const { dir, name } = path.parse(filePath);
    const finalPath = path.join(dir, `${name}${outputExt}`);
    await removeFile(filePath);
    await fs.promises.rename(output, finalPath);
    return finalPath;
  }
}

module.exports = Downloader;
module.exports.buildDirectFileName = buildDirectFileName;
module.exports.buildScaleFilter = buildScaleFilter;
