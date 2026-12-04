import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { verifyInput } from '../reader.mjs';

const expected = ['browser_close', 'browser_navigate', 'browser_snapshot', 'browser_take_screenshot'];
const entry = fileURLToPath(new URL('../reader.mjs', import.meta.url));

test('closed browser catalog arguments', () => {
  verifyInput('browser_navigate', { url: 'http://127.0.0.1:9876/' });
  verifyInput('browser_snapshot', {});
  for (const [tool, input] of [
    ['browser_navigate', { url: 'file:///synthetic/private' }],
    ['browser_navigate', { url: 'http://fixture:fixture@example.invalid/' }],
    ['browser_navigate', { url: '\nhttp://example.invalid/' }],
    ['browser_file_upload', { paths: ['/synthetic'] }],
    ['browser_evaluate', { function: '() => null' }],
    ['browser_take_screenshot', { filename: '/synthetic/unsafe.png' }],
    ['browser_set_mode', { mode: 'visible' }],
  ]) assert.throws(() => verifyInput(tool, input));
});

test('managed isolated browsers do not inherit cookies or allow writes requested by tools', {
  skip: process.env.PLAYWRIGHT_LOCAL_SMOKE !== '1',
}, async () => {
  const server = http.createServer((req, res) => {
    const hasCookie = /(?:^|;\s*)synthetic=1/.test(req.headers.cookie ?? '');
    if (req.url === '/set') res.setHeader('Set-Cookie', 'synthetic=1; Path=/; HttpOnly');
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<title>Synthetic Playwright</title><h1>${hasCookie ? 'Fixture cookie present' : 'Clean fixture browser'}</h1>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const state = async (paths, negative) => {
    const client = new Client({ name: 'playwright-loopback-smoke', version: '1' });
    try {
      await client.connect(new StdioClientTransport({
        command: process.execPath, args: [entry, os.homedir()], cwd: '/', stderr: 'ignore',
      }), { timeout: 40000 });
      assert.deepEqual((await client.listTools()).tools.map(t => t.name).sort(), expected);
      const call = (name, args = {}) => client.callTool({ name, arguments: args }, undefined, { timeout: 40000 });
      if (negative) {
        assert((await call('browser_run_code_unsafe')).isError);
        assert((await call('browser_take_screenshot', { filename: '/synthetic/unsafe.png' })).isError);
        assert((await call('browser_navigate', { url: 'file:///synthetic/not-visible' })).isError);
      }
      for (const [suffix, title] of paths) {
        assert(!(await call('browser_navigate', { url: url + suffix })).isError, 'Loopback navigation failed');
        const snapshot = await call('browser_snapshot');
        assert(!snapshot.isError && snapshot.content.some(block => block.type === 'text' && block.text.includes(title)));
      }
      const screenshot = await call('browser_take_screenshot');
      assert(!screenshot.isError && screenshot.content.length > 0 &&
        screenshot.content.every(p => p.type === 'image' && p.mimeType === 'image/png' && p.data.length > 100));
      assert(!(await call('browser_close')).isError);
    } finally { await client.close(); }
  };
  try {
    await state([['/set', 'Clean fixture browser'], ['/read', 'Fixture cookie present']], true);
    await state([['/read', 'Clean fixture browser']], false);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
