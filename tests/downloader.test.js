const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const Downloader = require('../electron/downloader');
const { downloadToFile } = require('../electron/lib/http');

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'itzdl-test-'));

async function withServer(handler, run) {
  const server = http.createServer(handler).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

test('direct file names are valid on Windows and follow the template', () => {
  const info = { title: 'a/b:\n "c"  .', id: '42', author: 'Me', createdAt: Date.UTC(2026, 0, 2) };
  assert.equal(Downloader.buildDirectFileName('title_id', info), 'a b c [42]');
  assert.equal(Downloader.buildDirectFileName('title', info), 'a b c');
  assert.equal(Downloader.buildDirectFileName('uploader_title', info), 'Me - a b c');
  assert.equal(Downloader.buildDirectFileName('date_title', info), '2026-01-02 - a b c');
  assert.equal(Downloader.buildDirectFileName('title_id', { title: '???', id: '7' }), 'TikTok [7]');
});

test('canceling removes only the files of that job', async () => {
  const dir = tempDir();
  const touch = (name) => fs.writeFileSync(path.join(dir, name), 'x');
  ['a.f137.mp4.part', 'a.f137.mp4.ytdl', 'a.f137.mp4.part-Frag3.part', 'other.mp4.part', 'firefox.part', 'a.mp4'].forEach(touch);
  await new Downloader({})._removePartials({ createdFiles: new Set([path.join(dir, 'a.f137.mp4')]) });
  assert.deepEqual(fs.readdirSync(dir).sort(), ['a.mp4', 'firefox.part', 'other.mp4.part']);
  fs.rmSync(dir, { recursive: true });
});

test('downloadToFile follows redirects and rejects truncated transfers', { timeout: 15000 }, async () => {
  const dir = tempDir();
  const dest = path.join(dir, 'out.bin');
  await withServer((req, res) => {
    if (req.url === '/redirect') { res.writeHead(302, { location: '/ok' }); res.end(); }
    else if (req.url === '/ok') { res.writeHead(200, { 'content-length': 5 }); res.end('hello'); }
    else if (req.url === '/cut') { res.writeHead(200, { 'content-length': 100 }); res.write('part'); setTimeout(() => res.destroy(), 30); }
    else if (req.url === '/stall') { res.writeHead(200, { 'content-length': 100 }); res.write('part'); }
    else { res.writeHead(500); res.end(); }
  }, async (base) => {
    await downloadToFile(`${base}/redirect`, dest);
    assert.equal(fs.readFileSync(dest, 'utf8'), 'hello');
    await assert.rejects(downloadToFile(`${base}/cut`, dest));
    assert.equal(fs.existsSync(dest), false);
    await assert.rejects(downloadToFile(`${base}/stall`, dest, { timeoutMs: 150 }), /timed out/);
    await assert.rejects(downloadToFile(`${base}/error`, dest), /HTTP 500/);
    await assert.rejects(downloadToFile(`${base}/ok`, dest, { isAllowed: () => false }), /untrusted/);

    // Aborting at any moment must always settle the promise
    await Promise.all(Array.from({ length: 60 }, (_, i) => {
      const abort = new AbortController();
      if (i % 3) setTimeout(() => abort.abort(), i);
      return assert.rejects(downloadToFile(`${base}/stall`, `${dest}${i}`, {
        signal: abort.signal,
        onProgress: () => i % 3 === 0 && abort.abort(),
      }));
    }));
  });
  fs.rmSync(dir, { recursive: true });
});
