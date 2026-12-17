import assert from 'node:assert/strict';
import { lenses, reviewer, destinations } from './roles.mjs';

const specialists = new Set(Object.keys(lenses));
const memoryWrites = new Set(['save','session_summary','update','judge','review'].map(n => 'engram_mem_' + n));
const reads = new Set(['engram_mem_current_project','engram_mem_search','engram_mem_get_observation']);
const skills = new Set(['knowledge-governance-opencode','memoria-durable-opencode','memoria-engram-opencode']);

export function checkCurator(tool, input) {
  if (tool === 'skill' && skills.has(input.id)) return;
  if (reads.has(tool)) {
    assert(!input.all_projects && !input.project && (!input.scope || input.scope === 'project'), 'Sólo contexto del proyecto actual');
    return;
  }
  if (tool === 'engram_mem_judge') {
    assert(['compatible','related','scoped','not_conflict'].includes(input.relation) &&
      (input.confidence ?? 1) >= 0.7, 'Dejar el conflicto pendiente para revisión explícita');
    return;
  }
  assert(tool === 'engram_mem_save', 'La curación de review no concede otras herramientas');
  assert(Object.keys(input).every(k => ['title','content','type','scope','topic_key','capture_prompt'].includes(k)) &&
    input.scope === 'project' && input.capture_prompt === false && ['learning','pattern','discovery'].includes(input.type) &&
    /^review\/[a-z0-9][a-z0-9/-]{1,95}$/.test(input.topic_key) &&
    typeof input.title === 'string' && input.title.length <= 120 &&
    typeof input.content === 'string' && input.content.length <= 1200 &&
    !/<private\b|-----BEGIN |```|https?:\/\/|\b[A-Z]{2,}-\d+\b/i.test(input.title + '\n' + input.content),
    'Sólo aprendizaje abstracto, breve y local de review; no guardar material fuente');
}

export async function register(ctx) {
  await ctx.tool.hook('execute.before', async ({agent, tool, input, sessionID}) => {
    if (specialists.has(agent)) {
      assert(['read','grep','glob'].includes(tool), 'Especialista limitado a lectura');
    } else if (agent === reviewer) {
      assert(!memoryWrites.has(tool), 'El revisor no escribe memoria');
      if (tool === 'subagent') assert(destinations.includes(input.agent), 'Destino no autorizado para review');
    } else if (agent === 'knowledge-curator') {
      const session = await ctx.session.get({sessionID});
      assert(session?.id === sessionID, 'No se pudo identificar la sesión de curación');
      if (!session.parentID) return;
      const parent = await ctx.session.get({sessionID:session.parentID});
      assert(parent?.id === session.parentID && parent.agent, 'Falta procedencia del encargo');
      if (parent.agent === reviewer) checkCurator(tool, input);
    }
  });
}
