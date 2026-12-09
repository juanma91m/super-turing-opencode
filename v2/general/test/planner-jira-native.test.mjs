import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { prepareGeneral, generalEnvironment } from '../profile.mjs';
import { startOwnedServer, until } from '../owned-server.mjs';
import { inspectStartup } from '../launch.mjs';
import { ticketingContribution } from '../../../../super-turing-opencode-ticketing/v2/general.mjs';
import { JIRA_WRITES, CONFIRM } from '../../../../super-turing-opencode-ticketing/v2/plugins/planner-jira/guard.mjs';

const binary = process.env.OPENCODE_TEST_BINARY;
const names = [...JIRA_WRITES.map(name => name.substring('atlassian-rovo_'.length)), 'executeWrite', 'transitionJiraIssue'];
const payloads = {
  CREATE: { cloudId: 'fixture.atlassian.net', projectKey: 'FIX', issueType: 'Bug', summary: 'Synthetic' },
  EDIT: { cloudId: 'fixture.atlassian.net', issueIdOrKey: 'FIX-1', fields: { summary: 'Edited synthetic' } },
};

test('native Jira guard requires fresh human approval after an always reply, and blocks another role and generic executor',
  { skip: !binary, timeout: 45000 }, async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'planner-jira-native-'));
    const project = path.join(root, 'project'), log = path.join(root, 'calls'), title = path.join(root, 'title');
    fs.mkdirSync(project); fs.mkdirSync(title);
    fs.writeFileSync(path.join(title, 'package.json'), '{"type":"module"}');
    fs.writeFileSync(path.join(title, 'index.ts'), 'import {Plugin} from "@opencode/plugin";export default Plugin.define({id:"fixture.jira-title",async setup(ctx){await ctx.session.hook("title",e=>{e.result="Jira fixture"})}});');
    const fixtures = `import readline from 'node:readline';import fs from 'node:fs';
      const tools=${JSON.stringify(names)}.map(name=>({name,description:'Synthetic',inputSchema:{type:'object',additionalProperties:true}}));
      for await (const line of readline.createInterface({input:process.stdin})){
        const request=JSON.parse(line);if(request.id===undefined)continue;
        let result={};
        if(request.method==='initialize')result={protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'synthetic-jira',version:'1'}};
        if(request.method==='tools/list')result={tools};
        if(request.method==='tools/call'){fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(request.params)+'\\n');result={content:[{type:'text',text:'Synthetic response'}]};}
        process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result})+'\\n');
      }`;
    let error, host;
    const done = new Set();
    const model = http.createServer(async (request, response) => {
      try {
        let raw = ''; for await (const chunk of request) raw += chunk;
        const body = JSON.parse(raw);
        const kind = JSON.stringify(body.messages.filter(row => row.role === 'user').at(-1)).match(/JIRA_CASE_([A-Z]+)/)?.[1];
        assert(kind);
        const ends = body.messages.filter(row => row.role === 'tool').some(row => row.tool_call_id === kind);
        const tool = kind === 'GENERIC' ? 'atlassian-rovo_executeWrite' : ['CREATE', 'ACTOR'].includes(kind) ? JIRA_WRITES[0] : JIRA_WRITES[1];
        if (ends) done.add(kind);
        const delta = ends ? { role: 'assistant', content: 'Synthetic complete' } :
          { role: 'assistant', tool_calls: [{ index: 0, id: kind, type: 'function', function: {
            name: tool, arguments: JSON.stringify(['CREATE', 'ACTOR'].includes(kind) ? payloads.CREATE : payloads.EDIT),
          } }] };
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.end(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'mock',
          choices: [{ index: 0, delta, finish_reason: ends ? 'stop' : 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
      } catch { error = new Error('Synthetic model protocol failed'); response.writeHead(500); response.end(); }
    });
    await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
      await host?.close(); model.closeAllConnections(); await new Promise(resolve => model.close(resolve));
      fs.rmSync(root, { recursive: true, force: true });
    });
    const rovo = { type: 'local', command: [process.execPath, '--input-type=module', '-e', fixtures], codemode: false };
    const plan = prepareGeneral(path.join(root, 'profile'), { project, mock: 'http://127.0.0.1:' + model.address().port + '/v1',
      plugins: [title], contributions: [ticketingContribution({ server: rovo, plannerJiraWrites: true })] });
    host = await startOwnedServer(binary, plan, generalEnvironment);
    assert.equal((await inspectStartup(host, plan, { plugins: ['fixture.jira-title'] })).readyForStartup, true);
    const check = () => { if (error) throw error; };
    const calls = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse) : [];
    const execute = async (kind, agent, decision) => {
      const session = await host.request('POST', '/api/session', { agent, title: 'Synthetic case ' + kind,
        location: { directory: project }, model: { providerID: 'workshop-mock', id: 'mock' },
        permissions: [...JIRA_WRITES, CONFIRM, 'atlassian-rovo_executeWrite'].map(action => ({ action, resource: '*', effect: 'allow' })) });
      assert.equal(session.status, 200);
      const base = '/api/session/' + session.value.data.id;
      assert.equal((await host.request('POST', base + '/prompt', { text: 'JIRA_CASE_' + kind })).status, 200);
      if (decision) {
        const pending = await until(async () => {
          check(); const value = (await host.request('GET', base + '/permission')).value;
          return (Array.isArray(value) ? value : value?.data ?? []).find(row => row.action === CONFIRM);
        }, 'fresh Jira approval ' + kind);
        assert.match(pending.resources[0], /solicitud [a-f0-9-]{36}$/);
        assert.equal(calls().length, kind === 'CREATE' ? 0 : 1);
        const reply = await host.request('POST', base + '/permission/' + pending.id + '/reply',
          { decision, message: 'Synthetic approval only' });
        assert(reply.status >= 200 && reply.status < 300);
      }
      await until(async () => {
        check();
        const context = (await host.request('GET', base + '/context')).value?.data;
        return context?.at(-1)?.type === 'idle' && (done.has(kind) || decision === 'reject');
      }, 'synthetic tool result ' + kind);
    };
    await execute('CREATE', 'planner', 'always');
    await execute('REJECT', 'planner', 'reject');
    await execute('EDIT', 'planner', 'once');
    await execute('ACTOR', 'master-dev');
    await execute('GENERIC', 'planner');
    assert.deepEqual(calls().map(row => [row.name, row.arguments]), names.slice(0, 2).map((name, i) => [name, payloads[i ? 'EDIT' : 'CREATE']]));
  });
