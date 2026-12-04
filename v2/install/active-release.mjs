// Read-only consumer contract for local adapters. Never import or run release code here.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function ownedFile(file) {
  const stat = fs.lstatSync(file);
  assert(stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid() && !(stat.mode & 0o022) &&
    fs.realpathSync(file) === file, 'Managed file must be physical, owned and not writable by others');
  return file;
}

export function readActiveRelease(home) {
  assert(path.isAbsolute(home) && fs.realpathSync(home) === home && fs.statSync(home).isDirectory(),
    'Expected one physical installation home');
  const read = file => JSON.parse(fs.readFileSync(ownedFile(file), 'utf8'));
  const marker = path.join(home, '.local/state/opencode-stack/install/current.json');
  const { kind, generation, entrySHA256 } = read(marker);
  const entry = path.join(home, '.opencode/bin/opencode');
  assert(kind === 'opencode-stack-managed-generation' && /^[0-9a-f]{64}$/.test(entrySHA256 ?? ''),
    'Unsupported managed installation marker');
  assert(typeof generation === 'string' && path.isAbsolute(generation) && generation !== '/' &&
    generation !== home && fs.realpathSync(generation) === generation, 'Expected a physical managed generation');
  const stat = fs.statSync(generation);
  assert(stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o022), 'Unsafe generation directory');
  const receipt = read(path.join(generation, 'complete.json'));
  assert(receipt.kind === 'data-preserving-update-complete' && receipt.entry === entry &&
    typeof receipt.version === 'string' && /^\d+\.\d+\.\d+$/.test(receipt.version),
    'Unsupported or incomplete managed generation');
  assert(createHash('sha256').update(fs.readFileSync(ownedFile(entry))).digest('hex') === entrySHA256,
    'Managed entry differs from installation marker');
  return { generation, home, receiptVersion: receipt.version };
}
