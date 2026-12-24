/**
 * Runs electron-builder. Binaries are signed only when both the certificate and
 * CSC_KEY_PASSWORD are available, so a build never fails for a missing password.
 * Signing happens inside electron-builder: latest.yml then matches the final files.
 * Usage: node scripts/package.js [nsis] [portable]
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const rootDir = path.resolve(__dirname, '..');
const certificate = 'certs/itzcrih-codesign.pfx';
const canSign = !!process.env.CSC_KEY_PASSWORD && fs.existsSync(path.join(rootDir, certificate));

const args = [require.resolve('electron-builder/cli.js'), '--win', ...process.argv.slice(2), '--x64', '--publish', 'never'];
if (canSign) args.push(`-c.win.certificateFile=${certificate}`);
console.log(canSign ? 'Building signed binaries...' : 'Building UNSIGNED binaries (certificate or CSC_KEY_PASSWORD missing)...');

const result = spawnSync(process.execPath, args, { cwd: rootDir, stdio: 'inherit' });
process.exit(result.status ?? 1);
