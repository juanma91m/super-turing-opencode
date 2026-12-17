import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { invocation, connectedArguments, dispatchProductionCLI, nativeChild, runProductionCLI } from '../production-cli.mjs';
import { acquireCandidateLease } from '../launch.mjs';
import { assertNoProductionReaders } from '../production-leases.mjs';

test('native arguments preserve continue/session/prompt/files/format/permissions and -- data', () => {
  const argv = ['run', '--continue', '--session', 'ses_old', '--fork', '--file', 'a b.txt', '--file=x', '--format', 'json', '--auto', '--', 'two words', '--server=DATA'];
  assert.equal(invocation(argv, '/project').mode, 'managed');
  const at = argv.indexOf('--');
  assert.deepEqual(connectedArguments(argv, 'http://127.0.0.1:1'), [...argv.slice(0, at), '--server', 'http://127.0.0.1:1', ...argv.slice(at)]);
  assert.equal(invocation(['--session', 'ses_old', '/other'], '/project').project, '/other');
  assert.equal(invocation(['--prompt', '/not-a-directory'], '/project').project, '/project');
  assert.equal(invocation(['mini', '--prompt', '/not-a-directory'], '/project').project, '/project');
  assert.equal(invocation(['--', 'run'], '/project').command, 'tui');
  assert.equal(invocation(['run', '--prompt', '--server'], '/project').mode, 'managed');
  assert.equal(invocation(['run', '--title', '--help'], '/project').informational, false);
  assert.equal(invocation(['debug', 'heap-dump', '--directory', 'paths'], '/project').subcommand, 'heap-dump');
  assert.equal(invocation(['--completions', 'bash'], '/project').project, '/project');
  assert.equal(invocation(['--completions', 'bash'], '/project').informational, true);
  assert.equal(invocation(['--log-level', 'debug', 'run', 'hi'], '/project').command, 'run');
  for (const argv of [['--standalone'], ['--server=x'], ['serve'], ['service', 'status'], ['acp'], ['pair']]) assert.equal(invocation(argv, '/project').mode, 'native-hosting');
});

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp/opencode', 'production-cli-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const root = path.join(directory, 'profile'), home = path.join(root, 'home'), storageRoot = path.join(directory, 'production-storage');
  const plan = { root, home, config: path.join(home, '.config'), data: path.join(home, '.local/share'), state: path.join(home, '.local/state'), cache: path.join(home, '.cache'), tmp: path.join(root, 'tmp'), project: directory };
  for (const file of [root, ...['home', 'config', 'cache', 'tmp'].map(key => plan[key]), path.join(storageRoot, 'data/opencode'), path.join(storageRoot, 'state')]) fs.mkdirSync(file, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(storageRoot, 'data/opencode/opencode.db'), 'SYNTHETIC', { mode: 0o600 });
  fs.writeFileSync(path.join(storageRoot, '.production-storage.json'), JSON.stringify({ schemaVersion: 1, owner: 'opencode-stack', kind: 'production-native-storage', nativeVersion: '2.2.7', root: storageRoot, phase: 'history-verified' }), { mode: 0o600 });
  const calls = [], connection = { url: 'http://127.0.0.1:1234', env: { OPENCODE_PASSWORD: 'SYNTHETIC_EPHEMERAL_PASSWORD' } };
  const options = { argv: ['run', '--session', 'ses_existing', '--format', 'json', 'hi'], cwd: directory, runtime: { binary: '/synthetic' }, storageRoot,
    select: async () => ({ plan, check: async () => { calls.push('check'); }, inspectStartup: async () => { calls.push('inspect'); return { readyForStartup: true }; },
      inspect: () => assert.fail('Full integration audit must not run in the launcher') }),
    host: async (_binary, active, environment) => { calls.push('host'); assert.equal(environment(active).OPENCODE_DB, path.join(storageRoot, 'data/opencode/opencode.db')); return { connection, close: async () => { calls.push('close'); } }; },
    child: async (_binary, argv, { env }) => { calls.push('child'); assert.deepEqual(argv, connectedArguments(options.argv, connection.url)); assert.equal(env.OPENCODE_PASSWORD, connection.env.OPENCODE_PASSWORD); assert.equal(env.OPENCODE_STACK_TRANSPORT_FD, undefined); return 7; } };
  return { directory, root, options, calls };
}

test('orchestration keeps session selection native, exit status, production binding and cleanup', async t => {
  const { root, options, calls } = fixture(t);
  assert.equal(await dispatchProductionCLI(options), 7);
  assert.deepEqual(calls, ['check', 'host', 'inspect', 'child', 'close']);
  assertNoProductionReaders(root); assert(!fs.existsSync(path.join(root, '.candidate-launch.lock')));
});

test('owner browser requires reviewed active MCP and fixed archived entry; no command override or client leak', async t => {
  const {options}=fixture(t);
  const selected=await options.select(), {plan}=selected;
  const scripts=path.join(plan.config,'opencode/scripts'), file=path.join(scripts,'owner_playwright.py');
  fs.mkdirSync(scripts,{recursive:true});
  fs.writeFileSync(file,'# fixture',{mode:0o600});
  const server={type:'local',codemode:false,command:['/usr/bin/python3',path.join(scripts,'playwright_runtime.py')]};
  plan.document={mcp:{servers:{playwright:server}}};
  plan.assets=new Map([[file,fs.readFileSync(file)]]);
  const source={documents:[],cuts:{}};
  options.select=async()=>({...selected,reviewedSources:()=>source,useOwnerBrowser:()=>true});
  const {host,child}=options;
  options.host=(binary,active,environment)=>{
    assert.deepEqual(JSON.parse(environment(active).OPENCODE_CONFIG_CONTENT),
      {mcp:{servers:{playwright:{...server,command:['/usr/bin/python3','-I','-B',file]}}}});
    return host(binary,active,environment);
  };
  options.child=(binary,args,context)=>{
    assert.equal(context.env.OPENCODE_CONFIG_CONTENT,undefined);
    return child(binary,args,context);
  };
  await dispatchProductionCLI(options);
  source.cuts.playwright=true;
  await assert.rejects(dispatchProductionCLI(options),/reviewed Playwright/);
  source.cuts.playwright=false;
  server.disabled=true;
  await assert.rejects(dispatchProductionCLI(options),/reviewed Playwright/);
  server.disabled=false;
  fs.appendFileSync(file,'changed');
  await assert.rejects(dispatchProductionCLI(options),/Unverified owner/);
});

test('only the owned host gets checked plugins and optional model preference together', async t => {
  const { options, directory } = fixture(t);
  const operator = path.join(directory, 'operator');
  const file = path.join(operator, '.local/state/opencode-stack/install/model-preference.json');
  const model = 'openai/example', plugin = { package: directory, options: { mode: 'fixture' } };
  const selection = await options.select();
  const guard = { auditBaselines: { planner: { model: 'openai/base#low' } }, builtinExpectations: {} };
  Object.assign(selection.plan, { runtimeHome: operator, document: { model: 'openai/base',
    plugins: [{ package: '/fixture/general/plugins/access', options: guard }] } });
  const local = { agents: { local: { model } } };
  options.select = async () => ({ ...selection, localPlugins: () => [plugin],
    reviewedSources: () => ({ documents: [{ document: local }] }),
    inspectStartup: async (_s, _p, delta) => {
      assert.deepEqual(delta, expected);
      return { readyForStartup: true };
    } });
  let expected;
  const { host, child } = options;
  options.host = (binary, active, environment) => {
    const config = JSON.parse(environment(active, { OPENCODE_CONFIG_CONTENT: '{"permissions":[]}' }).OPENCODE_CONFIG_CONTENT);
    assert.deepEqual(config, { ...expected, plugins: [plugin] });
    return host(binary, active, environment);
  };
  options.child = (binary, args, context) => {
    assert.equal(context.env.OPENCODE_CONFIG_CONTENT, undefined);
    return child(binary, args, context);
  };
  await dispatchProductionCLI(options);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, model }), { mode: 0o600 });
  expected = { model, agents: { planner: { model: model + '#low' }, ...local.agents } };
  await dispatchProductionCLI(options);
  plugin.options.mode = '{file:forbidden}';
  await assert.rejects(dispatchProductionCLI(options), /Variable expansion/);
  assertNoProductionReaders(selection.plan.root);
});

test('owner prompts are exact ask-only additions and cannot supersede existing rules', async t => {
  const { options, directory } = fixture(t);
  const selected = await options.select();
  const auditBaselines = { leader: { permissions: [{ action: '*', effect: 'deny' }, { action: 'reserved-*', effect: 'deny' }] } };
  const guard = { auditBaselines, builtinExpectations: {} };
  selected.plan.document = { model: 'openai/base', plugins: [{ package: '/fixture/general/plugins/access', options: guard }] };
  const document = { agents: { leader: { permissions: [{ action: 'local-*', effect: 'deny' }] } } };
  let action = 'example-account-check';
  selected.localPlugins = () => [{ package: directory }];
  selected.reviewedSources = () => ({ documents: [{ document }] });
  selected.localActionPrompts = () => ({ leader: [action] });
  options.select = async () => selected;
  const host = options.host;
  options.host = (bin, active, env) => {
    const delta = JSON.parse(env(active).OPENCODE_CONFIG_CONTENT);
    assert.deepEqual(delta.agents.leader, { permissions: [{ action, resource: '*', effect: 'ask' }] });
    return host(bin, active, env);
  };
  await dispatchProductionCLI(options);
  for (action of ['shell', 'local-account-test', 'reserved-action-new', 'example-account-*', { effect: 'allow' }])
    await assert.rejects(dispatchProductionCLI(options), /unclaimed/);
  action = 'example-account-check';
  guard.readOnlyRoles = ['leader'];
  await assert.rejects(dispatchProductionCLI(options), /writable role/);
  assertNoProductionReaders(selected.plan.root);
});

test('private plugin actions are bound to archive, project namespace and inherited writable actor', async t => {
  const { options, directory } = fixture(t);
  const selected = await options.select(), {plan} = selected;
  const project = path.join(directory, 'demo'), plugin = path.join(plan.root, 'bundle/owner/demo');
  fs.mkdirSync(project);
  fs.mkdirSync(plugin, { recursive: true });
  const guard = { auditBaselines: { 'master-dev': { permissions: [{ action: '*', effect: 'deny' }] } } };
  plan.document = { plugins: [{ package: '/fixture/general/plugins/access', options: guard }] };
  plan.project = project;
  plan.baseRelease = { id: 'parent' };
  plan.assets = new Map([[path.join(plugin, 'index.ts'), Buffer.from('fixture')]]);
  const spec = actions => plan.assets.set(path.join(plugin, 'owner-actions.json'), Buffer.from(JSON.stringify({project,actions})));
  selected.metadata = { projectRoot: project };
  const document = {};
  selected.reviewedSources = () => ({ documents: [{document}] });
  selected.localPlugins = () => [{package:plugin,options:{actions:['shell']}}];
  selected.localActionPrompts = () => ({ 'master-dev':['example-account-check'] });
  options.select = async () => selected;
  const host = options.host;
  const expected = [{action:'example-account-check',resource:'*',effect:'ask'}];
  options.host = (bin, active, env) => {
    const delta = JSON.parse(env(active).OPENCODE_CONFIG_CONTENT);
    assert.deepEqual(delta.agents['master-dev'].permissions, expected);
    return host(bin,active,env);
  };
  await dispatchProductionCLI(options);
  for (const action of ['shell','demo-*','other-form','demo-foo:bar']) {
    spec([action]);
    await assert.rejects(dispatchProductionCLI(options), /project-prefixed/);
  }
  spec(['demo-form']);
  expected.push({action:'demo-form',resource:'*',effect:'allow'});
  await dispatchProductionCLI(options);
  document.permissions = [{action:'demo-*',resource:'*',effect:'deny'}];
  await assert.rejects(dispatchProductionCLI(options), /unclaimed/);
  delete document.permissions;
  guard.closedTools = [{pattern:'demo-*'}];
  await assert.rejects(dispatchProductionCLI(options), /unclaimed/);
  guard.closedTools = [];
  selected.metadata.projectRoot = directory;
  await assert.rejects(dispatchProductionCLI(options), /project-prefixed/);
});

test('scoped owners cannot union locations, introduce dynamic planner tools or override a cut', async t => {
  const {options,directory}=fixture(t), selected=await options.select(), {plan}=selected;
  const plugin=path.join(plan.root,'bundle/fixture/demo-tools'), project=path.join(directory,'project');
  for(const dir of [plugin,project])fs.mkdirSync(dir,{recursive:true});
  const guard={auditBaselines:{'master-dev':{permissions:[]},planner:{permissions:[]}},readOnlyRoles:['planner']};
  plan.document={plugins:[{package:'/fixture/general/plugins/access',options:guard}]};
  plan.project=project; plan.baseRelease={id:'parent'}; plan.runtimeHome=directory;
  plan.assets=new Map([[path.join(plugin,'index.ts'),Buffer.from('fixture')]]);
  const personal={root:directory,personal:true,read:[],guarded:['demo-tools-home']};
  const local={root:project,personal:false,read:['demo-tools-read'],guarded:['demo-tools-write']};
  const archive=(...locations)=>plan.assets.set(path.join(plugin,'owner-actions.json'),Buffer.from(JSON.stringify({version:2,locations})));
  const document={};
  selected.metadata={projectRoot:project}; selected.reviewedSources=()=>({documents:[{document}]});
  selected.localPlugins=()=>[{package:plugin}];options.select=async()=>selected;
  const host=options.host;
  options.host=(bin,active,env)=>{
    const agents=JSON.parse(env(active).OPENCODE_CONFIG_CONTENT).agents;
    const actions=role=>agents[role]?.permissions.map(r=>r.action);
    assert.deepEqual(actions('master-dev'),plan.project===project?[...local.read,...local.guarded]:personal.guarded);
    assert.deepEqual(actions('planner'),plan.project===project?local.read:undefined);
    return host(bin,active,env);
  };
  archive(local,personal);await dispatchProductionCLI(options);
  document.permissions=[{action:'demo-*',resource:'*',effect:'deny'}];
  await assert.rejects(dispatchProductionCLI(options),/unclaimed/);delete document.permissions;
  selected.localActionPrompts=()=>({planner:['other-read-operation']});
  await assert.rejects(dispatchProductionCLI(options),/dynamic planner/);delete selected.localActionPrompts;
  archive({...local,read:['shell']});await assert.rejects(dispatchProductionCLI(options),/Invalid scoped/);
  archive(local,local);await assert.rejects(dispatchProductionCLI(options),/Unique archived/);
  archive(local,personal);selected.metadata={};
  await assert.rejects(dispatchProductionCLI(options),/Private project/);
  plan.project=directory;await dispatchProductionCLI(options);
  archive({...personal,read:['demo-tools-read']});await assert.rejects(dispatchProductionCLI(options),/Invalid scoped/);
});

test('two concurrent production readers are allowed; lifecycle writer is not', async t => {
  const { root, options } = fixture(t);
  let entered, unblock; const gate = new Promise(resolve => { entered = resolve; }), hold = new Promise(resolve => { unblock = resolve; });
  const first = dispatchProductionCLI({ ...options, child: async () => { entered(); await hold; return 0; } });
  await gate;
  assert.throws(() => acquireCandidateLease(root), /Production clients/);
  assert.equal(await dispatchProductionCLI(options), 7);
  unblock(); await first; assertNoProductionReaders(root);
  const release = acquireCandidateLease(root); release();
});

test('failed startup closes owned host and removes only its readers; unsupported hosting does not open storage', async t => {
  const { root, options, calls } = fixture(t);
  const original = options.select;
  await assert.rejects(dispatchProductionCLI({ ...options, select: async (...args) => ({ ...await original(...args), inspectStartup: async () => ({ readyForStartup: false }) }) }), /readiness did not pass/);
  assert.equal(calls.at(-1), 'close'); assertNoProductionReaders(root);
  calls.length = 0;
  await assert.rejects(dispatchProductionCLI({ ...options, argv: ['acp'], storageRoot: '/MUST_NOT_OPEN' }), /Managed harness does not support/);
  assert.deepEqual(calls, []);
});

test('version/help do not require production storage; native child preserves nonzero exit', async t => {
  const { options, calls } = fixture(t);
  assert.equal(await dispatchProductionCLI({ ...options, argv: ['--version'], storageRoot: '/MUST_NOT_OPEN', child: async (_binary, argv) => { assert.deepEqual(argv, ['--version']); return 0; } }), 0);
  assert.deepEqual(calls, []);
  assert.equal(await nativeChild(process.execPath, ['-e', 'process.exit(23)'], { cwd: options.cwd, env: { PATH: '/usr/bin:/bin' } }), 23);
});

test('relative TUI directory is resolved only by the native child; auth is usable without chat readiness', async t => {
  const { options, calls, directory } = fixture(t);
  fs.mkdirSync(path.join(directory, 'relative'));
  let childCwd;
  await dispatchProductionCLI({ ...options, argv: ['relative', '--session', 'ses_existing'], child: async (_binary, argv, { cwd }) => { childCwd = cwd; assert.equal(argv[0], 'relative'); return 0; } });
  assert.equal(childCwd, directory);
  calls.length = 0;
  assert.equal(await dispatchProductionCLI({ ...options, argv: ['auth', 'login', 'openai'], child: async () => 0 }), 0);
  assert.deepEqual(calls, ['check', 'host', 'close']);
});

test('public production entry requires the selected managed contract before runtime or storage work',async t=>{
  const {options,calls}=fixture(t);
  await assert.rejects(runProductionCLI(options),/Explicit managed-harness/);
  assert.deepEqual(calls,[]);
});
