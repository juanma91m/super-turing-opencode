import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const broker = fileURLToPath(new URL('../../../scripts/planner_shell.py', import.meta.url));

export function checkPlanner(event, directory, runner = spawnSync, approvedBroker = broker, history = false) {
  if (event.tool !== 'shell') return;
  if (!event.agent) throw new Error('Cannot resolve executing shell actor; planner guard fails closed');
  if (!['planner', 'plan'].includes(event.agent)) return;
  const input = event.input ?? {};
  const cwd = path.resolve(directory, input.workdir ?? input.cwd ?? directory);
  if (history && event.agent === 'planner' && /^git (?:log|show|diff|blame)(?: |$)/.test(input.command)) {
    const result = runner('python3', [path.join(path.dirname(approvedBroker), 'planner_git_history.py'), '--route'], {
      input: JSON.stringify({ command: input.command, source: directory, target: cwd }),
      encoding: 'utf8', timeout: 10000,
    });
    if (result.error || result.status !== 0 || !result.stdout?.trim())
      throw new Error('Planner Git: sólo historial literal en proyectos enrolados. Revisá subcomando, opciones y workdir.');
    input.command = result.stdout.trim();
    input.workdir = directory;
    return;
  }
  const result = runner('python3', [approvedBroker, '--check'], {
    input: JSON.stringify({ command: input.command, cwd, project_root: directory }),
    encoding: 'utf8', timeout: 10000,
  });
  if (result.error || result.status !== 0) throw new Error('Planner shell blocked by canonical broker policy');
}

export async function register(ctx) {
  // The public event identifies the executing turn. Never infer this from the
  // last user message: a queued agent switch may belong to the next turn.
  const approvedBroker = ctx.options.broker ?? broker;
  const history = fs.existsSync(path.join(path.dirname(approvedBroker), 'planner-git-history.json'));
  await ctx.tool.hook('execute.before', async event => {
    if (history && event.tool === 'shell' && event.agent === 'planner' && /^git (?:log|show|diff|blame)(?: |$)/.test(event.input?.command)) {
      const session = await ctx.session.get({ sessionID: event.sessionID });
      if (session?.id !== event.sessionID || session?.agent !== 'planner' ||
          session.parentID || session.parentSessionID || session.time?.archived || session.archivedAt || session.archived ||
          (session.location?.directory ?? session.directory) !== ctx.location.directory)
        throw new Error('Planner Git: sólo sesiones directas en la ubicación del proyecto.');
    }
    checkPlanner(event, ctx.location.directory, spawnSync, approvedBroker, history);
  });
}
