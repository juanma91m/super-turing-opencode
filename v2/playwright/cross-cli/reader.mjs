import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { readActiveRelease, ownedFile } from '../../install/active-release.mjs';
import { verifyBrowserNode } from '../node-binding.mjs';

const names = ['browser_navigate', 'browser_snapshot', 'browser_take_screenshot', 'browser_close'];
const arity = {
  browser_navigate: { url: { type: 'string', minLength: 1, maxLength: 2048 } },
  browser_snapshot: {},
  browser_take_screenshot: {},
  browser_close: {},
};
const timeout = 30000;
const descriptions = {
  browser_navigate: 'Inspect an authorized HTTP(S) URL in a temporary headless browser. Do not use sensitive URLs, private services without authorization, or URLs that trigger mutations.',
  browser_snapshot: 'Get the accessibility snapshot of the current page.',
  browser_take_screenshot: 'Get an image of the current viewport. No artifact filename or local file access.',
  browser_close: 'Close the isolated browser.',
};
const tools = names.map(name => ({
  name, description: descriptions[name],
  inputSchema: { type: 'object', properties: arity[name], required: Object.keys(arity[name]), additionalProperties: false },
}));
export function verifyInput(name, args) {
  assert(Object.hasOwn(arity, name) && args && !Array.isArray(args) && typeof args === 'object');
  assert.deepEqual(Object.keys(args), Object.keys(arity[name]));
  if (name === 'browser_navigate') {
    assert(typeof args.url === 'string' && args.url.length <= 2048 && /^[\x21-\x7e]+$/.test(args.url));
    const url = new URL(args.url);
    assert(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password);
  }
}

async function backendBinding(home) {
  const { generation } = readActiveRelease(home);
  const profile = path.join(generation, 'profiles/private');
  const config = path.join(profile, 'home/.config/opencode');
  const doc = JSON.parse(fs.readFileSync(ownedFile(path.join(config, 'opencode.json')), 'utf8'));
  const base = path.join(config, 'scripts');
  const dispatcher = path.join(base, 'playwright_runtime.py');
  assert.deepEqual(doc.mcp.servers.playwright.command, ['/usr/bin/python3', dispatcher]);
  assert(doc.mcp.servers.playwright.type === 'local' && !doc.mcp.servers.playwright.disabled);
  const guards = doc.plugins.filter(x => x?.package?.endsWith('/general/plugins/access'));
  assert(guards.length === 1);
  function pin(file) {
    const bytes = fs.readFileSync(ownedFile(file));
    assert(createHash('sha256').update(bytes).digest('hex') === guards[0].options?.pinned?.[file]);
    return bytes;
  }
  const files = ['playwright_runtime.py', 'playwright-runtime.json', 'managed_runtime.py', 'playwright_mode_router.py'].map(f => path.join(base, f));
  for (const f of files) pin(f);
  const p = JSON.parse(pin(path.join(base, 'playwright-runtime.json')));
  // Historical archives retain their pinned dispatcher until promotion.
  assert(['0.0.85', '0.0.86'].includes(p.version));
  const runtime = path.join(home, '.local/share/opencode-stack/runtime/playwright-mcp-' + p.version);
  const outputDir = path.join(profile, 'home/.cache/playwright-output');
  assert(p.home === home && p.managed_root === runtime && fs.realpathSync(runtime) === runtime &&
    p.output_dir === outputDir && p.cli === path.join(runtime, 'node_modules/@playwright/mcp/cli.js') &&
    p.browser === path.join(runtime, 'browser/chrome'));
  const guardPath = path.join(profile, 'bundle/playwright/v2/playwright/plugins/access/access.mjs');
  // This owner module imports only node:fs and node:path in the pinned release.
  const { check } = await import(`data:text/javascript;base64,${pin(guardPath).toString('base64')}`);
  const toolOptions = { outputDir, tools: names.map(n => 'playwright_' + n) };

  // The isolated profile uses only public runtime files and a disposable
  // output directory. The browser cannot see the invoking checkout, HOME,
  // display credentials or any other client configuration.
  const args = ['--die-with-parent', '--unshare-pid', '--tmpfs', '/', '--dev', '/dev', '--proc', '/proc',
    '--ro-bind', '/usr', '/usr', '--tmpfs', '/tmp', '--tmpfs', outputDir,
    '--chdir', '/tmp', '--clearenv', '--setenv', 'HOME', home, '--setenv', 'PATH', '/usr/bin:/bin',
    '--setenv', 'LANG', 'C.UTF-8', '--setenv', 'TMPDIR', '/tmp'];
  for (const dir of ['bin', 'lib', 'lib64', 'sbin']) args.push('--symlink', `usr/${dir}`, `/${dir}`);
  for (const file of ['/etc/hosts', '/etc/resolv.conf', '/etc/nsswitch.conf', '/etc/fonts', '/etc/ssl/certs']) {
    if (fs.existsSync(file)) args.push('--ro-bind', file, file);
  }
  for (const asset of [...files, runtime]) args.push('--ro-bind', asset, asset);
  if (Object.hasOwn(p, 'node')) {
    assert.equal(p.version, '0.0.86');
    const file = verifyBrowserNode(p.node);
    // Never expose the containing directory (or the operator's HOME).
    if (!file.startsWith('/usr/')) args.push('--ro-bind', file, file);
  }
  args.push('/usr/bin/python3', '-B', dispatcher);
  return { check, toolOptions, transport: new StdioClientTransport({
    command: '/usr/bin/bwrap', args, cwd: '/', env: { HOME: home, PATH: '/usr/bin:/bin' }, stderr: 'ignore',
  }) };
}

async function main([home, ...extra]) {
  assert(extra.length === 0 && typeof home === 'string');
  const { check, toolOptions, transport } = await backendBinding(home);
  const backend = new Client({ name: 'managed-playwright-inspect', version: '1.0.0' });
  const frontend = new Server({ name: 'managed-playwright-inspect', version: '1.0.0' }, { capabilities: { tools: {} } });
  const error = reason => ({ isError: true, content: [{ type: 'text', text: reason }] });
  let busy = false;
  try {
    await backend.connect(transport, { timeout });
    const catalog = await backend.listTools({}, { timeout });
    assert(!catalog.nextCursor && names.every(name => catalog.tools.filter(tool => tool.name === name).length === 1));
    assert(catalog.tools.some(t => t.name === 'browser_set_mode'));
    frontend.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
    frontend.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
      const args = params.arguments ?? {};
      try {
        verifyInput(params.name, args);
        check(`playwright_${params.name}`, args, toolOptions);
      } catch {
        return error('Playwright refused an operation outside the headless inspection profile.');
      }
      if (busy) return error('A Playwright operation is already running in this MCP session.');
      busy = true;
      try {
        const result = await backend.callTool({ name: params.name, arguments: args }, undefined, { timeout, signal });
        // Do not send local artifact links/files back to a client that has
        // no access to the sandbox. Images are returned inline.
        if (result.isError) return error('The isolated browser could not complete the operation.');
        if (params.name === 'browser_take_screenshot') {
          const images = result.content.filter(x => x.type === 'image');
          return images.length ? { content: images } : error('The isolated browser did not return an inline image.');
        }
        return { content: result.content.filter(x => x.type === 'text') };
      } catch {
        return error('The managed browser request failed or timed out. No fallback was attempted.');
      } finally { busy = false; }
    });
    frontend.onclose = () => { backend.close().catch(() => {}); };
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, async () => {
      try { await frontend.close(); await backend.close(); } finally { process.exit(0); }
    });
    await frontend.connect(new StdioServerTransport());
  } catch (e) {
    await backend.close().catch(() => {});
    throw e;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv.slice(2)).catch(() => {
    console.error('Playwright MCP refused: the managed runtime or inspection catalog could not be verified.');
    process.exitCode = 2;
  });
}
