// Optional operator choice, not an arbitrary configuration fragment.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { modelKey } from './audit.mjs';
import { noLinks } from './profile.mjs';

const allowed = /^openai\/[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;

export function readLocalModel(home) {
  if (home === undefined) return undefined;
  assert(path.isAbsolute(home) && path.resolve(home) === home, 'Canonical operator home required');
  const file = path.join(home, '.local/state/opencode-stack/install/model-preference.json');
  noLinks(file);
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
  try {
    const st = fs.fstatSync(fd);
    assert(st.isFile() && st.uid === process.getuid() && st.nlink === 1 && !(st.mode & 0o077) && st.size < 1024,
      'Unsafe local model preference');
    const bytes = Buffer.alloc(1024);
    const size = fs.readSync(fd, bytes);
    assert(size === st.size, 'Local model preference changed during read');
    let data;
    try { data = JSON.parse(bytes.toString('utf8', 0, size)); }
    catch { throw new Error('Invalid local model preference'); }
    assert(data?.schemaVersion === 1 && Object.keys(data).length === 2 && typeof data.model === 'string' && allowed.test(data.model),
      'Expected only schemaVersion and an OpenAI model without a variant');
    return data.model;
  } finally { fs.closeSync(fd); }
}

export function nativeModelDelta(plan, model, reviewed) {
  assert(typeof model === 'string' && allowed.test(model) && allowed.test(plan.document.model),
    'Model preference cannot select or replace a different provider');
  const guard = plan.document.plugins.find(p => p.package?.endsWith('/general/plugins/access'))?.options;
  assert(guard?.auditBaselines && guard.builtinExpectations, 'Managed guard required');
  const rows = new Map();
  function record(id, entry) {
    assert(/^[a-zA-Z0-9_/-]+$/.test(id) && !Object.hasOwn(Object.prototype, id) && id !== 'prototype', 'Unexpected model target');
    const previous = rows.get(id);
    rows.set(id, {
      model: entry.model ?? previous?.model,
      disabled: entry.disabled ?? previous?.disabled,
    });
  }
  for (const group of [guard.builtinExpectations, guard.auditBaselines])
    for (const [id, entry] of Object.entries(group)) record(id, entry);
  // Accept only the sources already admitted by the selected project owner.
  for (const { document } of reviewed?.documents ?? [])
    for (const [id, entry] of Object.entries(document.agents ?? {})) record(id, entry);
  for (const [id, entry] of reviewed?.roles ?? []) record(id, entry);
  const agents = {};
  for (const [id, entry] of rows) {
    if (entry.disabled) continue;
    const ref = modelKey(entry.model);
    assert(!ref || /^openai\/[A-Za-z0-9_.-]+(?:#[A-Za-z0-9_.-]+)?$/.test(ref), 'Unexpected agent provider or model');
    const variant = ref?.split('#')[1];
    agents[id] = { model: variant && variant !== 'default' ? `${model}#${variant}` : model };
  }
  return { model, agents };
}

export function expectedModels(rows, delta) {
  if (!delta || !rows) return rows;
  return Object.fromEntries(Object.entries(rows).map(([id, row]) =>
    [id, Object.hasOwn(delta.agents, id) ? { ...row, model: delta.agents[id].model } : row]));
}
