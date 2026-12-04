import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { readActiveRelease, ownedFile } from '../../install/active-release.mjs';

const timeout = 15000;
const policyArgs = {
  'resolve-library-id': { required: ['libraryName', 'query'], optional: {} },
  'query-docs': { required: ['libraryId', 'query'], optional: {
    language: /^[A-Za-z0-9 #+._-]{1,40}$/,
    version: /^[A-Za-z0-9 ^~.*+<>=|_-]{1,64}$/,
  } },
};
const names = Object.keys(policyArgs);

export function validate(checkContext7, name, args) {
  const shape = Object.hasOwn(policyArgs, name) ? policyArgs[name] : null;
  assert(shape && args && typeof args === 'object' && !Array.isArray(args));
  assert(Object.keys(args).every(key => shape.required.includes(key) || Object.hasOwn(shape.optional, key)));
  assert(Object.values(args).every(value => typeof value === 'string' && !value.includes('\0')));
  for (const [key, pattern] of Object.entries(shape.optional)) {
    assert(!Object.hasOwn(args, key) || pattern.test(args[key]) && !/[\r\n]/.test(args[key]));
  }
  assert(!Object.hasOwn(args, 'libraryId') || args.libraryId.length <= 250);
  checkContext7(`context7_${name}`, args);
}

async function binding(home) {
  const { generation } = readActiveRelease(home);
  const profile = path.join(generation, 'profiles/private');
  const config = path.join(profile, 'home/.config/opencode');
  const doc = JSON.parse(fs.readFileSync(ownedFile(path.join(config, 'opencode.json')), 'utf8'));
  const wrapper = path.join(config, 'scripts/context7-stdio.mjs');
  const policy = path.join(profile, 'bundle/context7/v2/context7/policy.mjs');
  const guards = doc.plugins.filter(x => x?.package?.endsWith('/general/plugins/access'));
  assert(guards.length === 1);
  function checked(file) {
    const content = fs.readFileSync(ownedFile(file));
    assert(createHash('sha256').update(content).digest('hex') === guards[0].options?.pinned?.[file]);
    return content;
  }
  checked(wrapper);
  const { checkContext7, CONTEXT7_TOOLS } = await import(`data:text/javascript;base64,${checked(policy).toString('base64')}`);
  assert.deepEqual(CONTEXT7_TOOLS, names.map(name => `context7_${name}`));
  assert(typeof checkContext7 === 'function');
  const definition = doc.mcp.servers.context7;
  const credential = path.join(home, '.config/opencode-private/context7/api-key');
  const runtime = path.join(home, '.local/share/opencode-stack/runtime/context7-mcp-4.8.0');
  assert(definition.type === 'local' && definition.disabled === false &&
    Array.isArray(definition.command) && definition.command.length === 4);
  const [node, target, key, root] = definition.command;
  assert(path.isAbsolute(node) && fs.realpathSync(node) === node && target === wrapper && key === credential && root === runtime);
  const executable = fs.lstatSync(node);
  assert(executable.isFile() && [0, process.getuid()].includes(executable.uid) && !(executable.mode & 0o022));
  // This process never opens the credential. The installed owner wrapper
  // reads it and gives it only to the Context7 runtime, in a clean environment.
  const transport = new StdioClientTransport({
    command: node, args: [wrapper, key, root], cwd: runtime,
    env: { HOME: runtime, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }, stderr: 'ignore',
  });
  return { checkContext7, transport };
}

async function main([home, ...extra]) {
  assert(extra.length === 0 && typeof home === 'string');
  const { checkContext7, transport } = await binding(home);
  const backend = new Client({ name: 'managed-context7-cross-cli', version: '1.0.0' });
  const frontend = new Server({ name: 'managed-context7-cross-cli', version: '1.0.0' }, { capabilities: { tools: {} } });
  const close = () => { backend.close().catch(() => {}); };
  try {
    await backend.connect(transport, { timeout });
    const catalog = await backend.listTools({}, { timeout });
    assert(!catalog.nextCursor && new Set(catalog.tools.map(t => t.name)).size === names.length &&
      catalog.tools.length === names.length && names.every(name => catalog.tools.some(t => t.name === name)));
    for (const item of catalog.tools) {
      const { required, optional } = policyArgs[item.name];
      assert.deepEqual(Object.keys(item.inputSchema.properties).sort(), [...required, ...Object.keys(optional)].sort());
      assert.deepEqual((item.inputSchema.required ?? []).slice().sort(), required.slice().sort());
    }
    frontend.setRequestHandler(ListToolsRequestSchema, () => ({ tools: catalog.tools.map(t => ({
      ...t,
      description: `${t.description ?? ''} Public documentation only. Never send private code, credentials or business data.`,
      inputSchema: { ...t.inputSchema, additionalProperties: false },
    })) }));
    const error = text => ({ isError: true, content: [{ type: 'text', text }] });
    frontend.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
      try { validate(checkContext7, params.name, params.arguments); }
      catch { return error('Context7 refused the request: use an approved tool and a bounded public documentation query.'); }
      try {
        // Forward only validated tool inputs, never CLI session metadata.
        return await backend.callTool({ name: params.name, arguments: params.arguments }, undefined, { signal, timeout });
      } catch {
        return error('The managed Context7 request failed. No fallback was attempted.');
      }
    });
    frontend.onclose = close;
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, async () => {
      try { await frontend.close(); await backend.close(); } finally { process.exit(0); }
    });
    await frontend.connect(new StdioServerTransport());
  } catch (error) {
    await backend.close().catch(() => {});
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv.slice(2)).catch(() => {
    console.error('Context7 MCP refused: managed runtime, policy, or catalog could not be verified.');
    process.exitCode = 2;
  });
}
