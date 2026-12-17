// Native argv is preserved. No fresh-session injection, candidate consent flags,
// single-client quota, shell interpretation, or implicit fallback to another host.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { npmRuntime, npmUpdateEnvironment } from './npm-runtime.mjs';
import { bindProductionStorage, productionStorage } from './production-storage.mjs';
import { acquireCandidateLease, serverEnvironment, terminalEnvironment, interactiveEnvironment } from './launch.mjs';
import { publishProductionReader } from './production-leases.mjs';
import { startOwnedServer } from './owned-server.mjs';
import { selectSkills, skillEnvironment } from './skill-release.mjs';
import { nativeModelDelta, readLocalModel } from './model-preference.mjs';
import { matches } from './policy.mjs';

// A private, archived plugin can own a project-specific form/guard. The only
// source of its exact tool IDs is the immutable release, never plugin options,
// local project files, model preferences or the owner's prompt request.
function archivedActions(selected, plugins) {
  const {plan} = selected;
  const grants = { 'master-dev': [], planner: [] };
  if (!plan.baseRelease || !plan.assets) return grants;
  for (const plugin of plugins ?? []) {
    const dir = plugin.package, file = path.join(dir, 'owner-actions.json');
    const bytes = plan.assets.get(file);
    if (!bytes) continue;
    const spec = JSON.parse(bytes);
    const personal = spec.version === 2 && !selected.metadata?.projectRoot && plan.project === plan.runtimeHome;
    const root = personal ? plan.runtimeHome : selected.metadata?.projectRoot;
    assert(dir.startsWith(path.join(plan.root, 'bundle') + path.sep) &&
      plan.assets.has(path.join(dir, 'index.ts')) && root && root === fs.realpathSync(root) &&
      (plan.project === root || plan.project.startsWith(root + path.sep)), 'Private project plugin required');
    if (spec.version === 2) {
      // Explicit, release-owned capability map. When a plugin is used at
      // several roots, never union the permissions of those locations.
      const namespace = path.basename(dir);
      const rows = spec.locations.filter(row => row.root === root && row.personal === personal);
      assert(rows.length === 1 && /^[a-z][a-z0-9]+-[a-z][a-z0-9-]*$/.test(namespace),
        'Unique archived location and namespace required');
      const {read, guarded} = rows[0];
      assert(Array.isArray(read) && Array.isArray(guarded) && (!personal || !read.length) &&
        read.length + guarded.length > 0 && [...read,...guarded].every(action =>
          typeof action === 'string' && (action === namespace || action.startsWith(namespace + '-')) &&
          /^[a-z][a-z0-9]+-[a-z][a-z0-9-]*$/.test(action)), 'Invalid scoped owner actions');
      grants['master-dev'].push(...read,...guarded);
      grants.planner.push(...read);
      continue;
    }
    const prefix = path.basename(root);
    assert(spec.project === root && /^[a-z][a-z0-9-]+$/.test(prefix) &&
      Array.isArray(spec.actions) && spec.actions.length && spec.actions.every(action =>
        typeof action === 'string' && action.startsWith(prefix + '-') && /^[a-z][a-z0-9-]*-[a-z][a-z0-9-]*$/.test(action)),
    'Expected archived project-prefixed actions');
    grants['master-dev'].push(...spec.actions);
  }
  return grants;
}

// Plugin transforms precede native role creation. Runtime requests can only
// add prompts for new exact tool names, never arbitrary rule objects.
function ownerPrompts(selected, overrides) {
  const archived = archivedActions(selected, overrides.plugins);
  const requests = { ...selected.localActionPrompts?.() };
  for (const [role, actions] of Object.entries(archived)) {
    if (!actions.length) continue;
    assert(role !== 'planner' || !Object.hasOwn(requests, role), 'No dynamic planner permissions');
    requests[role] = [...(requests[role] ?? []), ...actions];
  }
  if (!Object.keys(requests).length) return;
  const guard = selected.plan.document.plugins.find(p => p.package?.endsWith('/general/plugins/access'))?.options;
  const reviewed = selected.reviewedSources?.();
  assert(overrides.plugins?.length && guard?.auditBaselines && Array.isArray(reviewed?.documents),
    'Owner prompts require a checked plugin and reviewed project sources');
  const agents = { ...overrides.agents };
  for (const [id, actions] of Object.entries(requests)) {
    const archivedReads = id === 'planner' && archived.planner.length > 0;
    assert(Object.hasOwn(guard.auditBaselines, id) && (archivedReads || !guard.readOnlyRoles?.includes(id)) &&
      !reviewed.roles?.has(id) && Array.isArray(actions) && actions.length && new Set(actions).size === actions.length,
    'Owner prompts require an existing writable role and unique actions');
    const baseline = guard.auditBaselines[id].permissions;
    const local = reviewed.documents.flatMap(({ document }) => {
      const delta = document.agents?.[id];
      assert(!delta?.disabled && delta?.system === undefined, 'Disabled or replaced owner prompt role');
      return [...(document.permissions ?? []), ...(delta?.permissions ?? [])];
    });
    const permissions = actions.map(action => {
      const fixed = Object.hasOwn(archived,id) && archived[id].includes(action);
      assert(typeof action === 'string' && (fixed || /^[a-z][a-z0-9]*-[a-z0-9]+-[a-z0-9-]+$/.test(action)) &&
        !Object.hasOwn(guard.toolActors ?? {}, action) &&
        !(guard.closedTools ?? []).some(group => matches(group.pattern, action)) &&
        !baseline.some(r => r.action !== '*' && matches(r.action, action)) &&
        !local.some(r => matches(r.action, action)), 'Only new unclaimed owner plugin actions can request prompts');
      return { action, resource: '*', effect: fixed ? 'allow' : 'ask' };
    });
    agents[id] = { ...agents[id], permissions };
  }
  overrides.agents = agents;
}

// No caller-supplied command, environment or directory. Only the fixed,
// archived owner entry point after project review; never revive a disabled MCP.
function ownerBrowser(selected, overrides) {
  const enabled = selected.useOwnerBrowser?.();
  if (!enabled) return;
  const {plan} = selected, source = selected.reviewedSources?.();
  const server = plan.document.mcp?.servers?.playwright;
  const scripts = path.join(plan.config,'opencode/scripts');
  assert(enabled === true && Array.isArray(source?.documents) && source.cuts &&
    server?.type === 'local' && server.codemode === false && !server.disabled &&
    !source.cuts.playwright, 'Enabled, reviewed Playwright required');
  assert.deepEqual(server.command, ['/usr/bin/python3',path.join(scripts,'playwright_runtime.py')]);
  const file = path.join(scripts,'owner_playwright.py'), info = fs.lstatSync(file);
  assert(info.isFile() && info.nlink === 1 && info.uid === process.getuid() && !(info.mode & 0o022) &&
    fs.realpathSync(file) === file && plan.assets.get(file)?.equals(fs.readFileSync(file)),
  'Unverified owner browser dispatcher');
  overrides.mcp = { servers: { playwright: { ...server, command: ['/usr/bin/python3','-I','-B',file] } } };
}

const verbs = new Set(['upgrade', 'update', 'uninstall', 'acp', 'api', 'debug', 'auth', 'mcp', 'plugin', 'models', 'stats', 'mini', 'run', 'session', 'service', 'reload', 'pair', 'serve']);
const rootValues = new Set(['--server', '--session', '-s', '--prompt', '--log-level', '--completions']);
export const MANAGED_CONTRACT = 'managed-harness-v1';
export function invocation(argv, cwd) {
  assert(Array.isArray(argv) && argv.every(value => typeof value === 'string' && !value.includes('\0')) && path.isAbsolute(cwd));
  // Only inspect root syntax to find the directory/verb; let the official parser
  // validate flags. Never treat a run prompt or flag value as a project directory.
  let head, positional, ended = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!ended && arg === '--') { ended = true; continue; }
    if (!ended && rootValues.has(arg)) { i++; continue; }
    if (!ended && arg.startsWith('-')) continue;
    head = !ended && verbs.has(arg) ? arg : undefined;
    if (!head) positional = arg;
    break;
  }
  const valueFlags = new Set(['--server', '--session', '-s', '--prompt', '--log-level', '--completions', '--data', '-d', '--header', '-H', '--param', '--file', '-f', '--model', '-m', '--agent', '--format', '--title', '--max-count', '-n', '--directory', '--replay-limit', '--days', '--year', '--project', '--limit', '--method', '--answer', '--url', '--hostname', '--port', '--cors', '--env']);
  const flags = [], words = []; ended = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]; if (arg === '--') break;
    if (arg.startsWith('-')) { const flag = arg.split('=')[0]; flags.push(flag); if (valueFlags.has(flag) && !arg.includes('=')) i++; }
    else words.push(arg);
  }
  const subcommand = head ? words[1] : undefined;
  const informational = flags.some(arg => ['--help', '-h', '--version', '-v', '--completions'].includes(arg));
  const explicitServer = flags.includes('--server'), standalone = flags.includes('--standalone');
  const managed = !head || ['api', 'auth', 'models', 'stats', 'mini', 'run', 'session', 'reload'].includes(head)
    || head === 'debug' && ['agents', 'config', 'heap-dump'].includes(subcommand)
    || head === 'mcp' && ['list', 'auth', 'logout'].includes(subcommand)
    || head === 'plugin' && ['list', 'check', 'update'].includes(subcommand);
  return { argv: [...argv], project: path.resolve(cwd, positional ?? '.'), command: head ?? 'tui', subcommand, informational, mode: informational ? 'information' : explicitServer || standalone || !managed ? 'native-hosting' : 'managed' };
}

export function connectedArguments(argv, url) {
  // Global native flags must precede -- (which may delimit prompt/file data).
  const index = argv.indexOf('--'), at = index < 0 ? argv.length : index;
  return [...argv.slice(0, at), '--server', url, ...argv.slice(at)];
}

export async function nativeChild(binary, argv, { cwd, env }) {
  const child = spawn(binary, argv, { cwd, env, stdio: 'inherit' });
  const forward = signal => { if (child.exitCode === null && child.signalCode === null) child.kill(signal); };
  const int = () => forward('SIGINT'), term = () => forward('SIGTERM'), hup = () => forward('SIGHUP');
  process.on('SIGINT', int); process.on('SIGTERM', term); process.on('SIGHUP', hup);
  try { return await new Promise((resolve, reject) => { child.once('error', () => reject(new Error('Could not start official native CLI'))); child.once('exit', (code, signal) => resolve(code ?? ({ SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }[signal] ?? 1))); }); }
  finally { process.off('SIGINT', int); process.off('SIGTERM', term); process.off('SIGHUP', hup); }
}

export async function runProductionCLI({ argv, cwd, stagingRoot, storageRoot, select, managedContract, child = nativeChild, host = startOwnedServer }) {
  assert(managedContract === MANAGED_CONTRACT, 'Explicit managed-harness production contract required');
  const runtime = npmRuntime(stagingRoot);
  return dispatchProductionCLI({ argv, cwd, runtime, storageRoot, select, child, host });
}

// Separately exported orchestration permits synthetic tests of the dispatch.
export async function dispatchProductionCLI({ argv, cwd, runtime, storageRoot, select, child = nativeChild, host = startOwnedServer }) {
  const input = invocation(argv, cwd);
  const updating = ['upgrade','update'].includes(input.command) && !input.informational;
  const updateEnv = env => runtime.prefix ? npmUpdateEnvironment(env, runtime) : env;
  if (updating) {
    assert(runtime.prefix && !argv.some(value => /^(-m|--method)(=|$)/.test(value) || value.startsWith('-m') && !value.startsWith('--')), 'Managed upgrades must use the detected isolated npm prefix');
    const env = updateEnv({ HOME: path.dirname(runtime.prefix), XDG_CACHE_HOME: path.join(path.dirname(runtime.prefix), 'home/.cache'),
      PATH: [path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(':'), LANG: 'C.UTF-8' });
    return child(runtime.binary, argv, { cwd: path.dirname(runtime.prefix), env });
  }
  const selected = await select(input.project, { informational: input.informational, ...(runtime.prefix ? { runtime } : {}) });
  if (input.informational) return child(runtime.binary, argv, { cwd, env: interactiveEnvironment(selected.plan) });
  // The user chose the working managed harness, not exact equivalence with every
  // native hosting mode. Keep every harness tool on the owned fd3 host; never
  // silently delegate unsupported modes to a host that would lose those tools.
  const pathsOnly = input.command === 'debug' && input.subcommand === 'paths';
  assert(input.mode === 'managed' || pathsOnly, 'Managed harness does not support this native hosting mode (--server/--standalone/serve/service/acp/pair or an unmanaged mutator). No flags ignored and no degraded tools; see CONTRATO-GESTIONADO.md');
  const readers = []; let server;
  try {
    for (const root of [...new Set(selected.leaseRoots ?? [selected.plan.root])].sort()) {
      const exclusive = acquireCandidateLease(root, { productionReader: true });
      try { readers.push(publishProductionReader(root)); } finally { exclusive(); }
    }
    if (selected.acquireReader) readers.push(selected.acquireReader());
    await selected.check();
    const skills = selectSkills(selected.plan);
    if (skills) skills.verify(runtime, selected.plan);
    const active = bindProductionStorage(selected.plan, productionStorage(storageRoot));
    if (pathsOnly) return await child(runtime.binary, argv, { cwd, env: skillEnvironment(interactiveEnvironment(active), skills) });
    const preferred = readLocalModel(selected.plan.runtimeHome);
    const modelDelta = preferred ? nativeModelDelta(selected.plan, preferred, selected.reviewedSources?.()) : undefined;
    // Only a trusted owner can supply these entries after check(). The model
    // preference and the calling terminal cannot provide plugins or options.
    const plugins = selected.localPlugins?.();
    const overrides = { ...modelDelta };
    if (plugins !== undefined) {
      assert(Array.isArray(plugins) && plugins.every(p => typeof p?.package === 'string' && path.isAbsolute(p.package)
        && fs.realpathSync(p.package) === p.package), 'Physical owner plugin paths required');
      if (plugins.length) overrides.plugins = plugins;
    }
    ownerPrompts(selected, overrides);
    ownerBrowser(selected, overrides);
    const content = JSON.stringify(overrides);
    assert(!/\{(?:file|env):/i.test(content), 'Variable expansion is not allowed in owner overrides');
    server = await host(runtime.binary, active, (profile, parent) => {
      const env = skillEnvironment(updateEnv(serverEnvironment(profile, parent)), skills);
      if (content !== '{}') env.OPENCODE_CONFIG_CONTENT = content;
      return env;
    });
    if (['tui', 'run', 'mini'].includes(input.command)) {
      const ready = await selected.inspectStartup(server, active, modelDelta);
      assert(ready.readyForStartup === true, 'Managed guard or agent readiness did not pass; no unguarded fallback');
    }
    // MCP connections and their status remain native; the frontend does not
    // wait for the tool catalog here. Auth/recovery/history still use this host.
    return await child(runtime.binary, connectedArguments(argv, server.connection.url), { cwd, env: skillEnvironment(updateEnv(terminalEnvironment(active, server.connection)), skills) });
  } finally { try { await server?.close(); } finally { for (const release of readers.reverse()) release(); } }
}
