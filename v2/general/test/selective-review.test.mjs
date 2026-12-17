import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { lenses, destinations, reviewer } from '../plugins/selective-review/roles.mjs';
import { register, checkCurator } from '../plugins/selective-review/guard.mjs';
import { effect } from '../policy.mjs';
import { planGeneral } from '../profile.mjs';

const options = {project:process.cwd(),contributions:[{id:'fixture',apply(ctx) {
  for (const id of ['knowledge-reader','knowledge-curator'])
    ctx.agents[id]={mode:'subagent',system:'fixture',permissions:[]};
  ctx.agents[reviewer].permissions.push({action:'engram_mem_search',resource:'*',effect:'allow'});
}}]};
const root=path.join(process.cwd(),'unused-review-fixture');
const base=planGeneral(root,options);
const plan=planGeneral(root,{...options,selectiveReview:true});
const access=p=>p.document.plugins.find(p=>p.package?.endsWith('/plugins/access')).options;
const guard=access(plan);
const asset=(p,file)=>p.assets.get(path.join(p.config,'opencode',file)).toString();
const role=asset(plan,'agents/code-reviewer.md');
const skillFile='skills/code-review-branch-to-branch/SKILL.md';
const skill=asset(plan,skillFile);

test('Preserva guardas del padre y activa sólo destinos nombrados', () => {
  assert(role.includes(guard.requiredSystems[reviewer]) && !role.includes('no delegues ni abras'));
  assert.equal(Object.keys(lenses).length,5);
  const perms = guard.auditBaselines[reviewer].permissions;
  for (const id of destinations) assert.equal(effect(perms,'subagent',id),'allow');
  for (const id of ['master-dev','reviewer','general','review-new','build']) assert.equal(effect(perms,'subagent',id),'deny');
  assert.equal(effect(perms,'engram_mem_search'),'allow');
  assert.equal(effect(perms,'engram_mem_save'),'deny');
  assert.equal(effect(perms,'edit','src/x'),'deny');
  assert.equal(effect(perms,'shell','git push'),'deny');
  assert.deepEqual(guard.auditBaselines.reviewer,access(base).auditBaselines.reviewer);
  assert(!base.roles.includes('review-tests'));
  assert.match(guard.auditBaselines[reviewer].model,/#high$/);
  assert.match(guard.auditBaselines['review-tests'].model,/#medium$/);
  assert.equal(effect(perms,'review-pr-comment'),'deny');
  assert(!skill.includes('review-pr-approve'));
  assert(guard.pinned[path.join(plan.bundle,'v2/general/plugins/selective-review/guard.mjs')]);
});
test('Rutas de selección, refutación y presupuesto; informe y hardening idénticos', () => {
  const original=asset(base,skillFile);
  assert(skill.startsWith(original.split('## Presupuesto operativo')[0]));
  const tail='## Jira y CodeGraph acotados durante review';
  assert.equal(skill.split(tail)[1],original.split(tail)[1]);
  for (const id of Object.keys(lenses)) {
    assert(skill.includes('`'+id+'`'));
    const rules=guard.auditBaselines[id].permissions;
    for (const action of ['shell','edit','external_directory','skill','engram_mem_save','subagent','playwright_navigate','webfetch','atlassian-rovo_getJiraIssue'])
      assert.equal(effect(rules,action),'deny',id+':'+action);
    for (const action of ['read','grep','glob']) assert.equal(effect(rules,action),'allow');
    assert.equal(effect(rules,'read','src/.env.production'),'deny');
  }
  for(const key of ['todos o ninguno','incluso sin archivos de prueba','sólo extractos','Intentá refutar','no repitas la selección','toda la familia','Máximo 30','capture_prompt=false'])
    assert(skill.includes(key),key);
});
test('Sin Knowledge no se habilitan destinos inexistentes; nunca un cierre parcial', () => {
  const minimal=planGeneral(root,{project:process.cwd(),selectiveReview:true});
  assert.deepEqual(access(minimal).delegationTargets[reviewer],Object.keys(lenses));
  assert.throws(()=>planGeneral(root,{project:process.cwd(),selectiveReview:true,
    contributions:[{id:'partial',apply:ctx=>ctx.manageTools(['review-pr-comment'])}]}));
});
test('El curador delegado no importa documentos ni escribe fuera del alcance', () => {
  const args={title:'Criterio',content:'Regla abstracta',type:'learning',scope:'project',capture_prompt:false,topic_key:'review/prueba'};
  checkCurator('engram_mem_save',args);
  for(const delta of [{capture_prompt:true},{scope:'global'},{project:'otro'},{topic_key:'otra/cosa'},{content:'<private'},{content:'TEST-123'}])
    assert.throws(()=>checkCurator('engram_mem_save',{...args,...delta}));
  for(const tool of ['shell','engram_mem_update','engram_mem_session_summary','subagent','edit'])assert.throws(()=>checkCurator(tool,{}));
  assert.throws(()=>checkCurator('engram_mem_search',{all_projects:true}));
  assert.throws(()=>checkCurator('engram_mem_judge',{relation:'supersedes'}));
});
test('Guardas de ejecución con sesiones sintéticas',async()=>{
  let before;
  await register({
    session:{get:async({sessionID:id})=>id==='parent'?{id,agent:reviewer}:{id,parentID:'parent'}},
    tool:{hook:(_,fn)=>before=fn}});
  for (const agent of Object.keys(lenses)) {
    await before({agent,tool:'read'});await assert.rejects(before({agent,tool:'shell'}));
  }
  await assert.rejects(before({agent:'knowledge-curator',sessionID:'child',tool:'shell'}));
  await assert.rejects(before({agent:reviewer,tool:'subagent',input:{agent:'planner'}}));
  await assert.rejects(before({agent:reviewer,tool:'engram_mem_save'}));
});
