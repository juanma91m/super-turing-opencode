import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readLocalModel, nativeModelDelta } from '../model-preference.mjs';
import { prepareGeneral, generalEnvironment } from '../profile.mjs';
import { inspectStartup } from '../launch.mjs';
import { startOwnedServer } from '../owned-server.mjs';

function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'model-choice-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('optional private file is not a provider, plugin or permission input', t => {
  const home = temporary(t);
  const file = path.join(home, '.local/state/opencode-stack/install/model-preference.json');
  assert.equal(readLocalModel(home), undefined);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const valid = { schemaVersion: 1, model: 'openai/example' };
  for (const data of [null, { ...valid, schemaVersion: 2 }, { ...valid, permissions: [] },
    { ...valid, plugins: [] }, { ...valid, model: 'other/example' }, { ...valid, model: 'openai/x#high' }]) {
    fs.writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
    assert.throws(() => readLocalModel(home));
  }
  fs.writeFileSync(file, 'x'.repeat(1024));
  assert.throws(() => readLocalModel(home), /Unsafe/);
  fs.writeFileSync(file, JSON.stringify(valid));
  assert.equal(readLocalModel(home), valid.model);
  fs.chmodSync(file, 0o644);
  assert.throws(() => readLocalModel(home), /Unsafe/);
  fs.chmodSync(file, 0o600);
  fs.linkSync(file, file + '.link');
  assert.throws(() => readLocalModel(home), /Unsafe/);
  fs.unlinkSync(file);
  fs.symlinkSync(file + '.link', file);
  assert.throws(() => readLocalModel(home), /symlink/);
});

test('only models change; disabled roles stay disabled and reviewed variants survive', () => {
  const options = { builtinExpectations: { plan: {}, build: {} },
    auditBaselines: { reviewer: { model: 'openai/base#high' }, planner: { model: 'openai/base#medium' } } };
  const plan = { document: { model: 'openai/base', plugins: [{ package: '/fixture/general/plugins/access', options }] } };
  const reviewed = { documents: [{ document: { agents: { plan: { disabled: true },
    planner: { model: 'openai/base#low', permissions: [] } } } }], roles: new Map([['local', { model: 'openai/base#high' }]]) };
  const model = 'openai/example';
  assert.deepEqual(nativeModelDelta(plan, model, reviewed), { model, agents: {
    reviewer: { model: model + '#high' }, planner: { model: model + '#low' }, local: { model: model + '#high' }, build: { model },
  } });
  assert.equal(options.auditBaselines.planner.model, 'openai/base#medium');
  reviewed.roles.set('local', { model: 'other/model' });
  assert.throws(() => nativeModelDelta(plan, model, reviewed), /provider/);
  assert.throws(() => nativeModelDelta(plan, model, { roles: [['__proto__', {}]] }), /target/);
});

test('native startup audits selected variants without changing the archived model or guard',
  { skip: !process.env.OPENCODE_TEST_BINARY }, async t => {
    assert(Object.values(os.networkInterfaces()).flat().every(i => i.internal), 'Isolate the test network');
    const root = temporary(t), project = path.join(root, 'project');
    fs.mkdirSync(project);
    const plan = prepareGeneral(path.join(root, 'profile'), { project, selectiveReview: true });
    const delta = nativeModelDelta(plan, 'openai/gpt-4.1');
    const server = await startOwnedServer(fs.realpathSync(process.env.OPENCODE_TEST_BINARY), plan,
      p => ({ ...generalEnvironment(p), OPENCODE_CONFIG_CONTENT: JSON.stringify(delta) }));
    try {
      assert((await inspectStartup(server, plan, { modelDelta: delta })).readyForStartup);
      assert(!(await inspectStartup(server, plan)).readyForStartup);
      const altered = structuredClone(delta);
      altered.agents['code-reviewer'].model = delta.model + '#low';
      await assert.rejects(inspectStartup(server, plan, { modelDelta: altered }), /not retained/);
    } finally { await server.close(); }
  });
