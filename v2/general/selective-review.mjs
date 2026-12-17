// Core owns these changes to its own role and skill. Compose before deriving
// pins, delegation targets, read-only roles and startup audit expectations.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { effect } from './policy.mjs';
import { reviewer, specialists, parentRules } from './plugins/selective-review/roles.mjs';

const actions = ['review-pr-comment', 'review-pr-approve'];
function replace(text, from, to) {
  assert.equal(text.split(from).length, 2, 'Unexpected review contract; reconcile before composing');
  return text.replace(from, () => to);
}

export function composeReview(ctx, bytes, managedTools) {
  const parent = ctx.agents[reviewer];
  const roles = specialists(parent.model);
  for (const [id, role] of Object.entries(roles)) {
    assert(!ctx.agents[id] && !ctx.document.agents[id], 'Conflicting review specialist');
    ctx.agents[id] = role;
  }
  parent.model = parent.model.replace(/#medium$/, '#high');
  parent.permissions.push(...parentRules.filter(r => r.action !== 'subagent' ||
    (ctx.agents[r.resource] && effect(parent.permissions, 'subagent', r.resource) !== 'allow')));
  parent.system = replace(parent.system,
    '- no delegues ni abras tareas hijas; completa el review read-only con el contexto acotado,',
    '- aplicá la revisión selectiva de la skill: sos responsable del análisis completo. Delegá sólo encargos acotados a los especialistas habilitados y usá Knowledge sólo según su contrato. Nunca delegues el veredicto, el informe o las consultas del PR/ticket; no escribas memoria directamente,');
  const pkg = 'v2/general/plugins/selective-review';
  ctx.copyBundleTree('opencode-stack', fileURLToPath(new URL('./plugins/selective-review', import.meta.url)), pkg);
  ctx.document.plugins.push(ctx.bundlePath('opencode-stack', pkg));
  ctx.metadata.selectiveReview = { enabled: true };
  const section = file => ctx.readAsset(fileURLToPath(new URL('./plugins/selective-review/' + file, import.meta.url))).toString().trim();
  const heading = '## Presupuesto operativo';
  let skill = replace(bytes.toString(), heading, section('review.md') + '\n\n' + heading);
  skill = replace(skill, 'Cargar como máximo 3 skills:', 'Además de guardas obligatorias, coordinación y gobernanza cuando correspondan, cargar como máximo 3 skills:');
  skill = replace(skill, 'No consultar memoria, búsquedas amplias', 'Salvo el criterio de conocimiento bajo demanda, no consultar memoria, búsquedas amplias');

  // Core alone never grants or executes a remote action. Both tools and
  // their actor restrictions must be supplied together by the explicit owner.
  if (actions.some(name => managedTools.has(name))) {
    for (const name of actions) {
      assert(managedTools.has(name) && effect(parent.permissions, name) === 'allow');
      for (const [id, role] of Object.entries(ctx.agents)) {
        if (id !== reviewer) assert.equal(effect([...ctx.document.permissions, ...role.permissions], name), 'deny');
      }
    }
    parent.system = replace(parent.system, '- no implementar, corregir, aprobar ni publicar cambios.',
      '- no implementar, corregir, fusionar ni publicar cambios. Sólo se permite aprobar un PR mediante la excepción confirmada de cierre.');
    const git = '- no ejecutes `git fetch`, checkout, merge, rebase, commit, push ni comandos GitHub que escriban estado,';
    parent.system = replace(parent.system, git, git + '\n' + section('closing-role.md'));
    skill = replace(skill, 'usar únicamente `gh pr view`', 'para investigar usar únicamente `gh pr view`');
    skill = replace(skill, '\n- Conclusión:\n', '\n- Revisión completada: <Sí o No, según cobertura efectiva del snapshot>\n- Conclusión: <sólo veredicto; explicaciones en otra línea>\n');
    skill = skill.trimEnd() + '\n\n' + section('closing.md') + '\n';
  }
  return Buffer.from(skill);
}
