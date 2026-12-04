import assert from 'node:assert/strict';
import test from 'node:test';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { checkContext7 } from '../../policy.mjs';
import { validate } from '../reader.mjs';

const resolveName = 'resolve-library-id';
const queryName = 'query-docs';
const query = { libraryId: '/expressjs/express', query: 'How to create a modular router with express.Router()?' };
const resolve = { libraryName: 'Express', query: 'Official Express.js router documentation' };

test('owner guard, exact argument surface and bounded optional inputs', () => {
  validate(checkContext7, resolveName, resolve);
  validate(checkContext7, queryName, { ...query, language: 'JavaScript', version: '^5.1.0' });
  for (const [name, args] of [
    ['__proto__', {}], ['search', {}], [resolveName, { libraryName: 'Express' }],
    [queryName, { ...query, libraryId: 'express' }],
    [queryName, { ...query, libraryId: '/' + 'a'.repeat(251) }],
    [queryName, { ...query, query: '<private>fixture</private>' }],
    [queryName, { ...query, query: ' '.repeat(15) }],
    [queryName, { ...query, version: '5.0.0\n' }],
    [queryName, { ...query, language: ['JavaScript'] }],
    [queryName, { ...query, query: 'a'.repeat(1501) }],
    [queryName, { ...query, query: 'a\0b' }],
    [queryName, { ...query, api_key: 'synthetic' }],
  ]) assert.throws(() => validate(checkContext7, name, args));
});

test('native MCP uses the existing managed backend for documentation only', {
  skip: process.env.CONTEXT7_PUBLIC_SMOKE !== '1',
}, async () => {
  const client = new Client({ name: 'public-docs-smoke', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../reader.mjs', import.meta.url)), os.homedir()],
    cwd: os.homedir(), stderr: 'ignore',
  });
  try {
    await client.connect(transport, { timeout: 20000 });
    assert.deepEqual((await client.listTools()).tools.map(t => t.name).sort(), [queryName, resolveName]);
    const call = (name, args) => client.callTool({ name, arguments: args }, undefined, { timeout: 20000 });
    for (const [name, args] of [[queryName, { ...query, query: '<private>fixture</private>' }], ['search', {}]]) {
      assert((await call(name, args)).isError);
    }
    const hit = (result, token) => !result.isError && result.content.some(p => p.type === 'text' && p.text.toLowerCase().includes(token));
    assert(hit(await call(resolveName, resolve), '/expressjs/express'), 'No public Express ID (check backend auth/quota)');
    assert(hit(await call(queryName, query), 'express.router'), 'No public Express router docs (check backend auth/quota)');
  } finally { await client.close(); }
});
