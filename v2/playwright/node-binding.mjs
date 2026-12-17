// Bind the Node running the installer, never a PATH lookup in the browser.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function fingerprint(file) {
  assert(typeof file === 'string' && path.isAbsolute(file) && path.basename(file) === 'node' &&
    fs.realpathSync(file) === file, 'Physical Node executable required');
  const info = fs.statSync(file);
  assert(info.isFile() && [0, process.getuid()].includes(info.uid) && !(info.mode & 0o022),
    'Unsafe Playwright Node executable');
  fs.accessSync(file, fs.constants.X_OK);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const hash = createHash('sha256'), chunk = Buffer.allocUnsafe(1024 * 1024);
    for (let n; (n = fs.readSync(fd, chunk)) > 0;) hash.update(chunk.subarray(0, n));
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}

export function selectBrowserNode() {
  const [major, minor, patch] = process.versions.node.split('.').map(Number);
  assert(major > 22 || major === 22 && (minor > 22 || minor === 22 && patch >= 2),
    'Managed Playwright requires installer Node 22.22.2+');
  const file = process.execPath;
  const current = fs.statSync('/proc/self/exe'), selected = fs.statSync(file);
  assert(current.dev === selected.dev && current.ino === selected.ino, 'Installer Node was replaced');
  return { file, sha256: fingerprint(file) };
}

export function verifyBrowserNode(node) {
  assert(node && Object.keys(node).sort().join(',') === 'file,sha256' &&
    fingerprint(node.file) === node.sha256, 'Playwright Node pin differs; no PATH fallback');
  return node.file;
}
