const fs = require('fs');
const https = require('https');
const http = require('http');

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36';

function openStream(url, { headers, signal, timeoutMs, isAllowed, maxRedirects }) {
  return new Promise((resolve, reject) => {
    if (!/^https?:\/\//i.test(url || '')) return reject(new Error('Invalid download URL.'));
    if (isAllowed && !isAllowed(url)) return reject(new Error('Refusing to download from an untrusted host.'));

    const client = url.toLowerCase().startsWith('https:') ? https : http;
    let response = null;
    const req = client.get(url, { headers, signal }, (res) => {
      const { statusCode } = res;
      if (statusCode >= 300 && statusCode < 400 && res.headers.location) {
        res.resume();
        if (maxRedirects <= 0) return reject(new Error('Too many redirects.'));
        const nextUrl = new URL(res.headers.location, url).toString();
        return resolve(openStream(nextUrl, { headers, signal, timeoutMs, isAllowed, maxRedirects: maxRedirects - 1 }));
      }
      if (statusCode !== 200) {
        res.resume();
        return reject(new Error(`Download failed: HTTP ${statusCode}`));
      }
      response = res;
      res.on('error', () => {}); // reported to whoever is reading the stream
      return resolve(res);
    });
    req.on('error', reject);
    // Inactivity timeout: also covers a connection that stalls halfway through
    req.setTimeout(timeoutMs, () => (response || req).destroy(new Error('Connection timed out.')));
  });
}

/**
 * Stream a URL to disk. Follows redirects, enforces an inactivity timeout and
 * rejects truncated transfers. The destination is removed on any failure.
 */
async function downloadToFile(url, dest, {
  headers = { 'User-Agent': 'itzDownloader-Desktop' },
  signal,
  timeoutMs = 30000,
  maxRedirects = 8,
  isAllowed,
  onProgress,
} = {}) {
  let file = null;
  try {
    const res = await openStream(url, { headers, signal, timeoutMs, isAllowed, maxRedirects });
    const totalBytes = parseInt(res.headers['content-length'], 10) || 0;
    let receivedBytes = 0;
    file = await fs.promises.open(dest, 'w');
    // Explicit loop on purpose: stream.pipeline() could stay pending forever
    // when aborted right after the transfer started.
    for await (const chunk of res) {
      signal?.throwIfAborted();
      await file.writeFile(chunk);
      receivedBytes += chunk.length;
      onProgress?.({ receivedBytes, totalBytes });
      signal?.throwIfAborted();
    }
    await file.close();
    file = null;
    if (totalBytes > 0 && receivedBytes !== totalBytes) throw new Error('Download interrupted before completion.');
    return { receivedBytes };
  } catch (err) {
    await file?.close().catch(() => {});
    await fs.promises.rm(dest, { force: true }).catch(() => {});
    throw err;
  }
}

async function fetchText(url, { headers, signal, timeoutMs = 10000 } = {}) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const res = await fetch(url, {
    headers: { 'User-Agent': BROWSER_UA, ...headers },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

const fetchJson = async (url, options) => JSON.parse(await fetchText(url, options));

module.exports = { BROWSER_UA, downloadToFile, fetchText, fetchJson };
