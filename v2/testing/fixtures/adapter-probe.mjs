// Test-only MCP stdio witness. Records method names, never requests or payloads.
import fs from 'node:fs';
import readline from 'node:readline';
import { readActiveRelease } from '../../install/active-release.mjs';

const [home, evidence] = process.argv.slice(2);
try {
  readActiveRelease(home);
} catch {
  fs.appendFileSync(evidence, 'refused-release\n');
  console.error('Adapter probe: active managed release missing or incompatible');
  process.exit(2);
}

const status = { name: 'step0_status', description: 'Synthetic status, no data or side effects.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false } };
for await (const line of readline.createInterface({ input: process.stdin })) {
  const { method, id, params } = JSON.parse(line);
  if (typeof id === 'undefined') continue;
  let result;
  if (method === 'initialize') {
    fs.appendFileSync(evidence, 'initialize\n');
    result = { protocolVersion: params.protocolVersion, serverInfo: { name: 'step0-fixture', version: '1.0.0' }, capabilities: { tools: {} } };
  } else if (method === 'tools/list') {
    fs.appendFileSync(evidence, 'tools/list\n');
    result = { tools: [status] };
  } else if (method === 'tools/call') {
    if (params.name !== status.name || Object.keys(params.arguments ?? {}).length) {
      result = { isError: true, content: [{ type: 'text', text: 'Operation not approved' }] };
    } else {
      result = { content: [{ type: 'text', text: 'synthetic-ready' }] };
    }
  } else if (method === 'ping') {
    result = {};
  }
  console.log(JSON.stringify({ jsonrpc: '2.0', id, ...(result ? { result } : { error: { code: -32601, message: 'Method not found' } }) }));
}
