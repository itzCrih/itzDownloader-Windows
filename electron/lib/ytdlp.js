const path = require('path');

// Marks the line yt-dlp prints with the definitive output path
const FILE_MARKER = '[itz-file]';

const AUDIO_PRESETS = {
  mp3_320: { audioFormat: 'mp3', audioBitrate: '320k' },
  flac: { audioFormat: 'flac' },
  wav: { audioFormat: 'wav' },
  aac: { audioFormat: 'm4a' },
};

const VIDEO_PRESETS = {
  // H.264 first: opens in every player and editor without re-encoding
  best_video: { sort: 'vcodec:h264,res,acodec:m4a' },
  // No custom sorting: yt-dlp already ranks watermarked TikTok streams last
  tiktok_clean: { sort: null },
  '4k': { sort: 'res:2160,vcodec:h264,acodec:m4a' },
  '1080p': { sort: 'res:1080,vcodec:h264,acodec:m4a' },
  '720p': { sort: 'res:720,vcodec:h264,acodec:m4a' },
};

const AUDIO_FORMATS = ['mp3', 'flac', 'wav', 'm4a', 'opus', 'vorbis'];
const AUDIO_BITRATES = ['320k', '256k', '192k', '128k'];
const VIDEO_FORMATS = ['mp4', 'mkv', 'webm'];

const FILENAME_TEMPLATES = {
  title_id: '%(title).180B [%(id)s].%(ext)s',
  title: '%(title).200B.%(ext)s',
  uploader_title: '%(uploader,channel,creator|Unknown).60B - %(title).160B.%(ext)s',
  date_title: '%(upload_date>%Y-%m-%d|Unknown)s - %(title).180B.%(ext)s',
};

// ---------- Sanitizers ----------

const COOKIE_BROWSERS = new Set(['brave', 'firefox', 'chrome', 'edge', 'opera', 'vivaldi', 'chromium']);

const matching = (value, pattern) => {
  const text = (value ?? '').toString().trim();
  return pattern.test(text) ? text : null;
};

function sanitizeBrowser(browser) {
  const b = (browser || '').toString().toLowerCase().trim();
  return COOKIE_BROWSERS.has(b) ? b : null;
}

const sanitizeRateLimit = (limit) => matching(limit, /^\d{1,4}(\.\d{1,2})?[KMG]$/i);
const sanitizeProxy = (proxy) => matching(proxy, /^(https?|socks4a?|socks5h?):\/\/[^\s"'`]+$/i);
const maskProxy = (proxy) => proxy.replace(/:([^:@/]+)@/, ':****@');

// Flags that can execute programs, load code, read/write arbitrary files or
// redirect output outside the chosen folder. Blocked in user-supplied extra args.
const BLOCKED_LONG_FLAGS = [
  '--exec', '--exec-before-download', '--no-exec',
  '--config-locations', '--ignore-config',
  '--plugin-dirs', '--no-plugin-dirs',
  '--netrc-cmd', '--netrc-location', '--netrc',
  '--downloader', '--external-downloader', '--downloader-args', '--external-downloader-args',
  '--ffmpeg-location', '--use-postprocessor', '--postprocessor-args', '--ppa',
  '--js-runtimes', '--no-js-runtimes', '--remote-components',
  '--batch-file', '--load-info-json', '--enable-file-urls',
  '--cookies', '--cookies-from-browser', '--client-certificate',
  '--output', '--paths', '--output-na-placeholder',
  '--download-archive', '--cache-dir', '--alias', '--preset-alias', '--update', '--update-to',
  '--print', '--print-to-file', '--quiet', '--simulate', '--encoding',
  '--write-link', '--proxy',
];
const BLOCKED_SHORT_FLAGS = ['-a', '-n', '-o', '-P', '-U', '-t', '-O', '-q', '-s'];

function isBlockedFlag(token) {
  if (!token.startsWith('--')) return BLOCKED_SHORT_FLAGS.includes(token.slice(0, 2));
  const flag = token.split('=')[0].toLowerCase();
  // yt-dlp accepts unambiguous abbreviations (--exe, --outp…), so match prefixes too
  return flag.length <= 3 || BLOCKED_LONG_FLAGS.some((blocked) => blocked.startsWith(flag) || flag === blocked)
    || flag.startsWith('--exec') || flag.startsWith('--config-loc');
}

function parseExtraArgs(raw = '') {
  if (!raw || typeof raw !== 'string') return [];
  const tokens = (raw.match(/"[^"]*"|'[^']*'|\S+/g) || [])
    .map((t) => t.replace(/^(["'])(.*)\1$/, '$2'))
    .slice(0, 40);
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.startsWith('-')) {
      if (isBlockedFlag(token)) {
        // Skip the blocked flag *and* its value so the value is never treated as a URL
        if (!token.includes('=') && tokens[i + 1] && !tokens[i + 1].startsWith('-')) i++;
        continue;
      }
      out.push(token);
    } else if (out.length > 0 && !/:\/\/|^ytsearch/i.test(token)) {
      // Value of the previous allowed flag. URLs are rejected so extra args can
      // never smuggle in a non-whitelisted download target.
      out.push(token);
    }
  }
  return out;
}

const oneOf = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);

function normalizePrefs(prefs) {
  const p = prefs && typeof prefs === 'object' ? prefs : {};
  return {
    filenameTemplate: Object.hasOwn(FILENAME_TEMPLATES, p.filenameTemplate) ? p.filenameTemplate : 'title_id',
    organizeByPlatform: !!p.organizeByPlatform,
    concurrentFragments: oneOf(parseInt(p.concurrentFragments, 10), [1, 2, 4, 8, 16], 4),
    retries: p.retries === 'infinite' ? 'infinite' : oneOf(parseInt(p.retries, 10), [3, 10, 25], 10),
    sponsorBlock: !!p.sponsorBlock,
    embedChapters: p.embedChapters !== false,
    overwriteFiles: !!p.overwriteFiles,
    preferredEncoder: oneOf(p.preferredEncoder, ['auto', 'nvenc', 'qsv', 'amf', 'cpu'], 'auto'),
  };
}

/** Turn a preset or the Advanced form into one validated media description. */
function resolveMediaOptions(preset, customOptions) {
  const o = customOptions && typeof customOptions === 'object' ? customOptions : {};
  const isCustom = preset === 'custom';
  const isAudio = Object.hasOwn(AUDIO_PRESETS, preset) || (isCustom && o.mediaType === 'audio');

  if (isAudio) {
    const audio = isCustom ? o : AUDIO_PRESETS[preset];
    return {
      type: 'audio',
      audioFormat: oneOf(audio.audioFormat, AUDIO_FORMATS, 'mp3'),
      audioBitrate: oneOf(audio.audioBitrate, AUDIO_BITRATES, '320k'),
      embedThumbnail: isCustom ? o.embedThumbnail !== false : true,
    };
  }

  const video = {
    type: 'video',
    format: 'mp4',
    sort: (VIDEO_PRESETS[preset] || VIDEO_PRESETS.best_video).sort,
    filter: '',
    fastReencode: false,
    noAudio: false,
    embedThumbnail: true,
    subtitles: null,
    customResolution: '',
  };
  if (!isCustom) return video;

  const requested = o.resolution === 'custom' ? String(o.customResolution || '').trim().toLowerCase() : String(o.resolution || 'best');
  const { filter, height } = parseResolution(requested);
  const format = oneOf(o.format, VIDEO_FORMATS, 'mp4');
  const subLangs = matching(o.subLangs, /^[a-z]{2,3}(-[A-Za-z]{2,4})?(,[a-z]{2,3}(-[A-Za-z]{2,4})?)*$/) || 'all';
  const codecs = format === 'webm' ? 'ext:webm:webm' : 'vcodec:h264,acodec:m4a';
  return {
    ...video,
    format,
    // Resolution always wins over the codec, otherwise 4K would fall back to 1080p H.264
    sort: `${height ? `res:${height}` : 'res'},${codecs}`,
    filter,
    fastReencode: !!o.fastReencode,
    noAudio: !!o.noAudio,
    embedThumbnail: o.embedThumbnail !== false,
    subtitles: o.downloadSubtitles ? { langs: subLangs, embed: !!o.embedSubtitles } : null,
    customResolution: o.resolution === 'custom' ? requested : '',
  };
}

function parseResolution(value) {
  const named = { '8k': 4320, '4k': 2160, '2k': 1440 }[value];
  if (named) return { filter: '', height: named };
  const box = value.match(/^(\d{2,5})\s*[x*×]\s*(\d{2,5})$/);
  if (box) return { filter: `[width<=${box[1]}][height<=${box[2]}]`, height: null };
  const height = value.match(/^(\d{2,5})\s*p?$/);
  return { filter: '', height: height ? parseInt(height[1], 10) : null };
}

/** Output arguments for a media description returned by resolveMediaOptions(). */
function buildMediaArgs(media) {
  if (media.type === 'audio') {
    const quality = media.audioFormat === 'mp3' ? media.audioBitrate.toUpperCase() : '0';
    const args = ['-f', 'ba/b', '-x', '--audio-format', media.audioFormat, '--audio-quality', quality];
    // WAV has no cover art support: yt-dlp would fail the whole download
    if (media.embedThumbnail && media.audioFormat !== 'wav') args.push('--embed-thumbnail');
    return args;
  }

  const { filter: f, noAudio, format } = media;
  const selector = noAudio
    ? `${f ? `bv${f}/` : ''}bv/bv*/b`
    : `${f ? `bv*${f}+ba/b${f}/` : ''}bv*+ba/b`;
  const args = ['-f', selector, '--merge-output-format', format === 'webm' ? 'webm/mkv' : format];
  if (media.sort) args.push('-S', media.sort);
  // Single-file formats skip the merge step, so the container has to be enforced too
  if (format !== 'webm') args.push('--remux-video', format);
  // WebM has no cover art support either
  if (media.embedThumbnail && format !== 'webm') args.push('--embed-thumbnail');
  if (media.subtitles) {
    const { langs, embed } = media.subtitles;
    if (langs === 'all') {
      // Auto captions exist in 100+ machine translated languages: skip them here
      args.push('--write-subs', '--sub-langs', 'all,-live_chat');
    } else {
      args.push('--write-subs', '--write-auto-subs', '--sub-langs', langs);
    }
    if (embed) args.push('--embed-subs', '--compat-options', 'no-keep-subs');
    else args.push('--convert-subs', 'srt');
  }
  return args;
}

const outputTemplate = (dir, key) => path.join(dir.replace(/%/g, '%%'), FILENAME_TEMPLATES[key]);

// ---------- Errors ----------

const isAgeRestrictedError = (text = '') => /confirm your age|age[- ]restricted|age[- ]verification/i.test(text);
const needsLogin = (text = '') => isAgeRestrictedError(text) || /sign in to confirm|not a bot/i.test(text);

/** The browser's cookies exist but can't be read (locked, encrypted or missing). */
const isCookieAccessError = (text = '') => /could not copy.*cookie|permission denied.*cookie|lockprofilecookiedatabase|failed to decrypt with dpapi|could not find .*cookies? database/i.test(text);

const ERROR_MESSAGES = [
  [isCookieAccessError, 'Your browser cookies could not be read. Close the browser, or pick Firefox under Settings > Browser cookies.'],
  [isAgeRestrictedError, 'This video is age-restricted. Sign in to YouTube in Firefox with an age-verified account, then try again.'],
  [/sign in to confirm|not a bot/, 'YouTube asked to confirm you are not a bot. Select your browser under Settings > Browser cookies, or use a network proxy.'],
  [/unable to recognize tab page|playlist does not exist/, 'The requested YouTube playlist was not found or is private. Please verify the URL.'],
  [/requiring login|login required|log in for access|use --cookies/, 'This content requires an account. Select a browser where you are signed in under Settings > Browser cookies.'],
  [/private video|video is private/, 'This video is marked Private by its uploader and cannot be accessed.'],
  [/members-only|join this channel/, 'This video is restricted to channel members. Connect your browser cookies if you have a membership.'],
  [/requested format is not available/, 'The selected quality or format is not available for this media. Try a different one.'],
  [/georestricted|geo.?restrict|in your country|in your location/, 'This content is geo-blocked by the uploader in your region.'],
  [/copyright|takedown/, 'This media has been taken down due to a copyright claim.'],
  [/live event will begin|premieres in|is live|live stream recording/, 'This live stream has not finished yet. Downloading will be available once it ends.'],
  [/http error 429|too many requests/, 'Platform rate limit encountered (HTTP 429). Please wait a moment before trying again.'],
  [/video (?:is )?unavailable|has been removed|not available|no longer available/, 'This media is unavailable or was deleted by the creator.'],
  [/not a valid url|unsupported url/, 'The provided link is not recognized as a valid supported media URL.'],
  [/http error 404|not found/, 'Media not found (404). Please verify that the link is correct and still online.'],
  [/drm/, 'This stream is DRM-protected and cannot be extracted.'],
  [/no space left/, 'The disk is full. Free up some space and try again.'],
  [/connection refused|unreachable|timed out|getaddrinfo|failed to resolve/, 'Network connection error. Please verify your internet connection.'],
];

function formatYtDlpError(stderr = '') {
  const lines = stderr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // Warnings often mention unrelated problems: only classify real errors
  const errors = lines.filter((l) => l.startsWith('ERROR:'));
  const relevant = errors.length > 0 ? errors : lines;
  const text = relevant.join('\n').toLowerCase();
  const known = ERROR_MESSAGES.find(([test]) => (typeof test === 'function' ? test(text) : test.test(text)));
  if (known) return known[1];
  return relevant[0]?.replace(/^ERROR:\s*(\[[^\]]+\]\s*)?/, '').slice(0, 300) || 'The download failed. Please check the link and your connection.';
}

// ---------- Output parsing ----------

function parseProgressLine(line) {
  const percent = line.match(/^\[download\]\s+(\d+(?:\.\d+)?)% of /);
  if (!percent) return null;
  const size = line.match(/of\s+~?\s*(\d+(?:\.\d+)?)\s*([KMGT]?i?B)/i);
  const speed = line.match(/at\s+(\d+(?:\.\d+)?)\s*([KMGT]?i?B\/s)/i);
  const eta = line.match(/ETA\s+(\d{2}:\d{2}(?::\d{2})?)/i);
  const value = Math.min(100, parseFloat(percent[1]));
  return {
    status: value >= 100 ? 'processing' : 'downloading',
    percent: value,
    totalSize: size ? `${size[1]} ${size[2]}` : null,
    speed: speed ? `${speed[1]} ${speed[2]}` : null,
    eta: eta ? eta[1] : null,
  };
}

/** Path of a file yt-dlp has just started writing, if the line announces one. */
function parseCreatedFile(line) {
  const match = line.match(/^\[(?:download|ExtractAudio)\] Destination: (.+)$/)
    || line.match(/^\[Merger\] Merging formats into "(.+)"$/)
    || line.match(/^\[info\] Writing video (?:thumbnail(?: \S+)?|subtitles) to: (.+)$/);
  return match ? match[1].trim() : null;
}

function parseStage(line) {
  if (line.startsWith('[ExtractAudio]')) return 'Extracting & encoding audio with FFmpeg...';
  if (line.startsWith('[Merger]') || line.startsWith('[Fixup')) return 'Merging audio & video streams...';
  if (line.startsWith('[VideoRemuxer]') || line.startsWith('[ModifyChapters]')) return 'Processing video with FFmpeg...';
  return null;
}

module.exports = {
  FILE_MARKER,
  sanitizeBrowser,
  sanitizeRateLimit,
  sanitizeProxy,
  maskProxy,
  parseExtraArgs,
  normalizePrefs,
  resolveMediaOptions,
  buildMediaArgs,
  outputTemplate,
  needsLogin,
  isCookieAccessError,
  formatYtDlpError,
  parseProgressLine,
  parseCreatedFile,
  parseStage,
};
