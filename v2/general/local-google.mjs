// Optional machine-local provider policy. Only an explicitly enrolled owner
// may include this component. No credential lookup, model or provider settings.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { noLinks } from './profile.mjs';

const marker = Buffer.from('{"schemaVersion":1,"google":true}\n');
const id = 'local-google-provider';

function selection(home, creating = false) {
  assert(path.isAbsolute(home) && path.resolve(home) === home && home !== '/');
  const directory = path.join(home, '.local/state/opencode-stack/install');
  const file = path.join(directory, 'google-provider.json');
  noLinks(file);
  if (!creating && !fs.lstatSync(file, { throwIfNoEntry: false })) return;
  const info = fs.lstatSync(directory);
  assert(info.isDirectory() && info.uid === process.getuid() && !(info.mode & 0o077),
    'Private installation state required');
  return file;
}

export function localGoogleContributions(home) {
  const file = selection(home);
  if (!file) return [];
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const st = fs.fstatSync(fd);
    assert(st.isFile() && st.uid === process.getuid() && st.nlink === 1 &&
      (st.mode & 0o777) === 0o600 && st.size === marker.length, 'Unsafe local Google selection');
    const bytes = Buffer.alloc(marker.length + 1);
    assert(fs.readSync(fd, bytes) === marker.length && marker.equals(bytes.subarray(0, marker.length)),
      'Unrecognized local Google selection');
  } finally { fs.closeSync(fd); }
  return [{ id, apply({ document, metadata, version, mock }) {
    const providers = document.policies.filter(rule => rule.action === 'provider.use');
    assert(version === 1 && !mock && document.model.startsWith('openai/') &&
      !Object.hasOwn(document.providers ?? {}, 'google') &&
      providers[0]?.resource === '*' && providers[0].effect === 'deny' &&
      providers[1]?.resource === 'openai' && providers[1].effect === 'allow' &&
      providers.slice(2).every(r => r.effect === 'deny' && /^[a-z][a-z0-9_-]*$/.test(r.resource) &&
        !['google', 'openai'].includes(r.resource)), 'Provider policy requires explicit reconciliation');
    document.policies.push({ action: 'provider.use', resource: 'google', effect: 'allow' });
    metadata[id] = { defaultChanged: false, credentialsCopied: false };
  } }];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  assert.deepEqual(process.argv.slice(2), ['enable', '--confirm']);
  const home = os.homedir();
  if (!localGoogleContributions(home).length)
    fs.writeFileSync(selection(home, true), marker, { mode: 0o600, flag: 'wx' });
  assert.equal(localGoogleContributions(home).length, 1);
  console.log('Google selected for the next enrolled profile; no active configuration or credentials changed.');
}
