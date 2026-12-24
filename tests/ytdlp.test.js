const test = require('node:test');
const assert = require('node:assert/strict');
const y = require('../electron/lib/ytdlp');

const argsFor = (preset, custom) => y.buildMediaArgs(y.resolveMediaOptions(preset, custom));
const valueOf = (args, flag) => args[args.indexOf(flag) + 1];

test('MP3 uses the requested constant bitrate', () => {
  assert.equal(valueOf(argsFor('mp3_320'), '--audio-quality'), '320K');
  assert.equal(valueOf(argsFor('custom', { mediaType: 'audio', audioFormat: 'mp3', audioBitrate: '128k' }), '--audio-quality'), '128K');
});

test('cover art is never requested for containers that reject it', () => {
  assert.ok(!argsFor('wav').includes('--embed-thumbnail'));
  assert.ok(!argsFor('custom', { mediaType: 'audio', audioFormat: 'wav' }).includes('--embed-thumbnail'));
  assert.ok(!argsFor('custom', { format: 'webm' }).includes('--embed-thumbnail'));
  assert.ok(argsFor('custom', { format: 'mkv' }).includes('--embed-thumbnail'));
  assert.ok(!argsFor('custom', { format: 'mkv', embedThumbnail: false }).includes('--embed-thumbnail'));
});

test('an explicit resolution wins over the codec', () => {
  assert.match(valueOf(argsFor('custom', { resolution: '2160' }), '-S'), /^res:2160,vcodec:h264/);
  assert.match(valueOf(argsFor('custom', { resolution: 'custom', customResolution: '4K' }), '-S'), /^res:2160,/);
  assert.match(valueOf(argsFor('custom', { resolution: 'custom', customResolution: '1920x1080' }), '-f'), /\[width<=1920\]\[height<=1080\]/);
  assert.match(valueOf(argsFor('1080p'), '-S'), /^res:1080,/);
});

test('invalid options fall back to safe values', () => {
  const media = y.resolveMediaOptions('custom', { format: 'exe', resolution: 'custom', customResolution: '1080]+x', subLangs: '; rm', downloadSubtitles: true });
  assert.equal(media.format, 'mp4');
  assert.equal(media.filter, '');
  assert.equal(media.subtitles.langs, 'all');
  assert.equal(y.normalizePrefs({ filenameTemplate: 'constructor', retries: '9' }).filenameTemplate, 'title_id');
});

test('dangerous extra flags are dropped together with their value', () => {
  for (const raw of [
    '--exec calc', '--exe calc', '--exec=calc', '--conf x', '-o C:/x', '-oC:/x', '-P C:/x', '-U', '--outp x', '--plugin-dir x',
    '--ppa "ffmpeg:-y"', '--netrc-c x', '--remote-comp x', '--js-runtimes x', '-a list.txt', '-n', '--', '-- https://evil.com', 'https://evil.com',
  ]) assert.deepEqual(y.parseExtraArgs(raw), [], raw);
  assert.deepEqual(y.parseExtraArgs('--geo-bypass --concurrent-fragments 8'), ['--geo-bypass', '--concurrent-fragments', '8']);
  assert.deepEqual(y.parseExtraArgs('--exec calc --geo-bypass https://evil.com'), ['--geo-bypass']);
});

test('sanitizers', () => {
  assert.equal(y.sanitizeRateLimit('unlimited'), null);
  assert.equal(y.sanitizeRateLimit('5M'), '5M');
  assert.equal(y.sanitizeProxy('file:///etc'), null);
  assert.equal(y.maskProxy('socks5://user:pass@host:1080'), 'socks5://user:****@host:1080');
  assert.equal(y.sanitizeBrowser('auto'), null);
});

test('progress and file lines', () => {
  assert.deepEqual(y.parseProgressLine('[download]  14.2% of ~  218.53MiB at    5.00MiB/s ETA 01:02'), {
    status: 'downloading', percent: 14.2, totalSize: '218.53 MiB', speed: '5.00 MiB/s', eta: '01:02',
  });
  assert.equal(y.parseProgressLine('[download] 50% off sale.mp4 has already been downloaded'), null);
  assert.equal(y.parseCreatedFile('[ExtractAudio] Destination: C:\\a b.mp3'), 'C:\\a b.mp3');
  assert.equal(y.parseCreatedFile('[Merger] Merging formats into "C:\\a.mp4"'), 'C:\\a.mp4');
});

test('errors are classified from ERROR lines only', () => {
  assert.match(y.formatYtDlpError('WARNING: not a bot\nERROR: [youtube] x: Requested format is not available'), /quality or format/);
  assert.match(y.formatYtDlpError('ERROR: [youtube] a404b: Private video. Sign in'), /Private/);
  assert.match(y.formatYtDlpError('ERROR: [youtube] x: Sign in to confirm your age'), /age-restricted/);
  assert.equal(y.formatYtDlpError('ERROR: [foo] bar: Something odd'), 'bar: Something odd');
  assert.ok(y.isCookieAccessError('ERROR: Could not copy Chrome cookie database'));
});
