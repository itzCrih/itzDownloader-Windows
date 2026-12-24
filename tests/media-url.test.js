const test = require('node:test');
const assert = require('node:assert/strict');
const main = require('../electron/lib/media-url');

const VALID = [
  'https://www.youtube.com/watch?v=jNQXAC9IVRw',
  'youtu.be/jNQXAC9IVRw',
  'https://www.youtube.com/shorts/abc123',
  'https://www.youtube.com/playlist?list=PL123',
  'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT',
  'https://open.spotify.com/intl-it/track/4cOdK2wGLETKBW3PvgPWqT?si=x',
  'https://open.spotify.com/intl-it/album/4cOdK2wGLETKBW3PvgPWqT',
  'https://vm.tiktok.com/ZMabc/',
  'https://www.tiktok.com/@user/video/6718335390845095173',
  'https://x.com/user/status/123',
  'https://soundcloud.com/artist/track',
];
const INVALID = [
  '',
  'not a url',
  'https://evil.com/watch?v=1',
  'https://youtube.com.evil.com/watch?v=1',
  'https://www.youtube.com',
  'https://www.youtube.com/@channel',
  'https://open.spotify.com/artist/123',
  'https://www.instagram.com/user',
  'https://x.com/user',
  'https://www.tiktok.com/@user',
];

test('main process and renderer validate links identically', async () => {
  const renderer = await import('../src/utils/platformDetect.js');
  assert.deepEqual([...renderer.WHITELIST_DOMAINS], [...main.WHITELIST_DOMAINS]);
  for (const url of VALID) {
    assert.equal(main.validateMediaUrl(url).isValid, true, url);
    assert.equal(renderer.validateMediaUrl(url).isValid, true, url);
  }
  for (const url of INVALID) {
    assert.equal(main.validateMediaUrl(url).isValid, false, url);
    assert.equal(renderer.validateMediaUrl(url).isValid, false, url);
  }
});

test('platform detection looks at the host, not at the whole link', () => {
  assert.equal(main.detectPlatform('https://x.com/a/status/1'), 'twitter');
  assert.equal(main.detectPlatform('https://vimeo.com/1?ref=x.com'), 'vimeo');
  assert.equal(main.detectPlatform('youtu.be/abc'), 'youtube');
  assert.equal(main.detectPlatform('https://kick.com/a'), 'generic');
});

test('localized Spotify links are normalized', () => {
  assert.equal(main.normalizeMediaUrl(' open.spotify.com/intl-it/track/abc '), 'https://open.spotify.com/track/abc');
  assert.equal(main.normalizeMediaUrl('https://youtu.be/AbC'), 'https://youtu.be/AbC');
});
