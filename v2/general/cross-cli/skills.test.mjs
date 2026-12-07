import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { applyLinks, planLinks } from './link-skills.mjs';

test('the portable catalog references canonical standalone SKILL.md files', () => {
  const ids = JSON.parse(fs.readFileSync(new URL('./skills.json', import.meta.url), 'utf8'));
  assert(ids.length > 0);
  assert.deepEqual(ids, [...new Set(ids)].sort());
  for (const id of ids) {
    assert.match(id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    const source = new URL(`../../../skills/${id}/`, import.meta.url);
    assert.deepEqual(fs.readdirSync(source), ['SKILL.md'], `${id}: review supporting files before porting`);
    const file = new URL('SKILL.md', source);
    assert(fs.lstatSync(file).isFile(), `${id}: expected the canonical file, not an alias`);
    const header = fs.readFileSync(file, 'utf8').match(/^---\n([\s\S]+?)\n---\n/);
    assert(header, `${id}: missing frontmatter`);
    assert.deepEqual(header[1].split('\n').map(line => line.split(':', 1)[0]).sort(),
      ['description', 'name'], `${id}: review client-specific metadata before porting`);
    assert(header[1].split('\n').includes(`name: ${id}`), `${id}: inconsistent discovery name`);
    assert.match(header[1], /^description: \S.+$/m);
  }
});

test('only equivalent entries are linked in each native root; discovery is idempotent', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-skills-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const id = 'investigacion-web';
  const source = new URL(`../../../skills/${id}/SKILL.md`, import.meta.url);
  const legacy = path.join(home, '.config/opencode/skills', id, 'SKILL.md');
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  fs.writeFileSync(legacy, fs.readFileSync(source, 'utf8').replace('\n---\n', '\ncompatibility: opencode\n---\n'));
  const beforeLegacy = fs.readFileSync(legacy);
  for (const [client, root] of Object.entries({ codex: '.agents/skills', claude: '.claude/skills', agy: '.gemini/config/skills' })) {
    const dest = path.join(home, root, id, 'SKILL.md');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (client === 'claude') fs.symlinkSync(legacy, dest);
    if (client === 'codex') fs.copyFileSync(source, dest);
    const foreign = path.join(home, root, 'debugging-sistematico', 'SKILL.md');
    fs.mkdirSync(path.dirname(foreign), { recursive: true });
    fs.writeFileSync(foreign, 'Preserve local instructions\n');
    assert(planLinks(home, client).some(row => row.status === 'conflict'));
    assert.throws(() => applyLinks(home, client), /no changes applied/);
    assert.equal(fs.readFileSync(foreign, 'utf8'), 'Preserve local instructions\n');
    assert.equal(fs.existsSync(path.join(home, root, 'revision-por-etapas')), false);
    fs.unlinkSync(foreign);
    assert(applyLinks(home, client).every(row => row.status === 'current'));
    assert.equal(fs.realpathSync(dest), source.pathname);
    assert.equal(fs.lstatSync(path.dirname(dest)).isSymbolicLink(), client === 'codex');
    assert(applyLinks(home, client).every(row => row.status === 'current'));
  }
  assert.deepEqual(fs.readFileSync(legacy), beforeLegacy, 'do not edit the legacy tree through a link');
});
