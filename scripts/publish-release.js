/**
 * Publishes the binaries built by `npm run dist` as a GitHub release.
 * Usage: npm run release -- path/to/notes.md   (needs `gh auth login`)
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const rootDir = path.resolve(__dirname, '..');
const { version, productName } = require('../package.json');
const tag = `v${version}`;

const notesPath = process.argv[2] && path.resolve(process.argv[2]);
const assets = [
  `itzDownloader-Desktop-Setup-${version}.exe`,
  `itzDownloader-Desktop-${version}-Portable.exe`,
  'latest.yml',
].map((name) => path.join(rootDir, 'release', name));

function run(command, args, options = {}) {
  return execFileSync(command, args, { cwd: rootDir, encoding: 'utf8', ...options });
}

function main() {
  if (!notesPath || !fs.existsSync(notesPath)) throw new Error('Pass the release notes file: npm run release -- notes.md');
  for (const asset of assets) {
    if (!fs.existsSync(asset)) throw new Error(`Missing ${asset}. Run "npm run dist" first.`);
  }
  if (run('git', ['status', '--porcelain']).trim()) throw new Error('Commit your changes before releasing.');

  // Never publish binaries built from code that is not on GitHub
  run('git', ['fetch', 'origin', 'main']);
  const head = run('git', ['rev-parse', 'HEAD']).trim();
  if (head !== run('git', ['rev-parse', 'origin/main']).trim()) throw new Error('Push main before releasing.');

  run('gh', [
    'release', 'create', tag, ...assets,
    '--target', head,
    '--title', `${productName} ${tag}`,
    '--notes-file', notesPath,
  ], { stdio: 'inherit' });
}

try {
  main();
} catch (err) {
  console.error('Publish error:', err.message);
  process.exit(1);
}
