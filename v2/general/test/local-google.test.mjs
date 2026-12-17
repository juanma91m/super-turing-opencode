import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { localGoogleContributions } from '../local-google.mjs';
import { planGeneral, prepareGeneral, generalEnvironment } from '../profile.mjs';
import { startOwnedServer, until } from '../owned-server.mjs';

const entry = new URL('../local-google.mjs', import.meta.url).pathname;
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'local-provider-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = path.join(home, '.local/state/opencode-stack/install/google-provider.json');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const project = path.join(home, 'project'), root = path.join(home, 'profile');
  fs.mkdirSync(project);
  const enable = (...args) => spawnSync(process.execPath, [entry, 'enable', ...args], { env: { HOME: home } }).status;
  assert.deepEqual(localGoogleContributions(home), []);
  assert.notEqual(enable(), 0);
  assert(!fs.existsSync(file));
  assert.equal(enable('--confirm'), 0);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  return { home, file, root, project, enable, contributions: localGoogleContributions(home) };
}

test('private Google opt-in is neither a credential nor an arbitrary provider override', t => {
  const { home, file, root, project, enable, contributions } = fixture(t);
  const base = planGeneral(root, { project });
  const plan = planGeneral(root, { project, contributions });
  const rule = { action: 'provider.use', resource: 'google', effect: 'allow' };
  assert.deepEqual(plan.document, { ...base.document, policies: [...base.document.policies, rule] });
  for (const resource of ['google', 'g*', 'openai']) {
    const deny = { id: 'fixture-cut', apply: ctx => ctx.document.policies.push({ ...rule, resource, effect: 'deny' }) };
    assert.throws(() => planGeneral(root, { project, contributions: [deny, ...contributions] }), /reconciliation/);
  }
  assert.throws(() => planGeneral(root, { project, contributions, mock: 'http://127.0.0.1:1' }), /reconciliation/);
  fs.chmodSync(file, 0o644);
  assert.throws(() => localGoogleContributions(home), /Unsafe/);
  fs.chmodSync(file, 0o600);
  fs.linkSync(file, file + '.link');
  assert.throws(() => localGoogleContributions(home), /Unsafe/);
  fs.unlinkSync(file + '.link');
  fs.writeFileSync(file, '{"schemaVersion":1,"google":true,"plugins":[]}');
  assert.notEqual(enable('--confirm'), 0);
  assert.throws(() => localGoogleContributions(home), /Unsafe/);
  fs.renameSync(file, file + '.link');
  fs.symlinkSync(file + '.link', file);
  assert.throws(() => localGoogleContributions(home), /symlink/);
});

test('native synthetic catalogs retain GPT and expose Gemini only when selected', {
  skip: !process.env.OPENCODE_TEST_BINARY, timeout: 50000,
}, async t => {
  assert(Object.values(os.networkInterfaces()).flat().every(i => i.internal), 'Isolate the test network');
  const { root, project, contributions } = fixture(t);
  const provider = model => ({ settings: { apiKey: '{env:FIXTURE_PROVIDER_KEY}' }, models: { [model]: {} } });
  const catalog = { id: 'fixture-catalog', apply({ document }) {
    document.providers = { google: provider('gemini-2.5-flash'), openai: provider('gpt-4o-mini'),
      anthropic: provider('claude-3-5-sonnet-latest') };
  } };
  for (const enabled of [false, true]) {
    const plan = prepareGeneral(root + '-' + enabled, { project, contributions: [...(enabled ? contributions : []), catalog] });
    const server = await startOwnedServer(fs.realpathSync(process.env.OPENCODE_TEST_BINARY), plan,
      p => ({ ...generalEnvironment(p), FIXTURE_PROVIDER_KEY: 'synthetic' }));
    try {
      const spec = (await server.request('GET', '/openapi.json')).value;
      const [route] = Object.entries(spec.paths).find(([, m]) => m.get?.operationId === 'model.list');
      const rows = await until(async () => {
        const result = (await server.request('GET', route)).value;
        const models = result.data ?? result;
        return models.some(m => m.providerID === 'openai') ? models : undefined;
      }, 'Synthetic model catalog');
      assert.deepEqual([...new Set(rows.map(m => m.providerID))].sort(), enabled ? ['google', 'openai'] : ['openai']);
      assert.match(plan.document.model, /^openai\//);
    } finally { await server.close(); }
  }
});
