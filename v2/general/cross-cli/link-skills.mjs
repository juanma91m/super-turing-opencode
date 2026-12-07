// Operator-only: link Markdown in native skill roots. No config, hooks or tools.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const skills = fileURLToPath(new URL('../../../skills', import.meta.url));
const ids = JSON.parse(fs.readFileSync(new URL('./skills.json', import.meta.url), 'utf8'));
const roots = { codex: '.agents/skills', claude: '.claude/skills', agy: '.gemini/config/skills' };
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
const owner = info => info.uid === process.getuid() && !(info.mode & 0o002) &&
  (!(info.mode & 0o020) || info.gid === process.getgid());
const portable = text => text.replace(/^(---\n[^\n]*\n[^\n]*\n)compatibility: opencode\n(?=---\n)/, '$1');

function directory(dir) {
  const info = stat(dir);
  assert(info?.isDirectory() && owner(info) && fs.realpathSync(dir) === dir, 'Expected owned physical directory: ' + dir);
}

function regular(file) {
  const info = stat(file);
  assert(info?.isFile() && owner(info) && info.nlink === 1 && info.size <= 65536 &&
    fs.realpathSync(file) === file, 'Expected owned physical Markdown file: ' + file);
  return fs.readFileSync(file, 'utf8');
}

export function planLinks(home, client) {
  assert(path.isAbsolute(home) && home !== '/' && Object.hasOwn(roots, client), 'Expected explicit home and client');
  directory(home);
  const root = path.join(home, roots[client]);
  // Native roots must already exist; never initialize a client profile.
  directory(root);
  return ids.map(id => {
    assert.match(id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    const source = path.join(skills, id, 'SKILL.md');
    const canonical = regular(source);
    const dir = path.join(root, id);
    const info = stat(dir);
    if (!info) return client === 'agy' ? { id, status: 'link', target: path.join(dir, 'SKILL.md'), source, createDir: dir } :
      { id, status: 'link', target: dir, source: path.dirname(source) };
    if (info.isSymbolicLink()) {
      return { id, status: info.uid === process.getuid() && fs.existsSync(dir) &&
        fs.realpathSync.native(dir) === path.dirname(source) ? 'current' : 'conflict' };
    }
    if (!info.isDirectory() || !owner(info) || fs.realpathSync(dir) !== dir ||
        fs.readdirSync(dir).some(name => name !== 'SKILL.md')) return { id, status: 'conflict' };
    const target = path.join(dir, 'SKILL.md');
    const current = stat(target);
    // Codex follows user-scope directory links, but not SKILL.md file links.
    const replace = before => client === 'codex' ?
      { id, status: 'replace', target, source: path.dirname(source), replaceDir: dir, ...before } :
      { id, status: 'replace', target, source, ...before };
    if (!current && client === 'codex') return replace({ empty: true });
    if (!current) return { id, status: 'link', target, source };
    if (current.isSymbolicLink()) {
      const link = fs.readlinkSync(target);
      const resolved = path.resolve(dir, link);
      if (current.uid !== process.getuid()) return { id, status: 'conflict' };
      if (resolved === source && fs.realpathSync.native(target) === source) {
        return client === 'codex' ? replace({ link }) : { id, status: 'current' };
      }
      // Only the known legacy OpenCode copy may be repointed, and only
      // when its body and metadata match (aside from the old compatibility).
      if (resolved !== path.join(home, '.config/opencode/skills', id, 'SKILL.md') ||
          !fs.existsSync(target) || portable(regular(resolved)) !== canonical) return { id, status: 'conflict' };
      return replace({ link });
    }
    if (!current.isFile() || !owner(current) || current.nlink !== 1 ||
        portable(regular(target)) !== canonical) return { id, status: 'conflict' };
    return replace({ body: regular(target) });
  });
}

function checkPreimage(row) {
  assert(row.empty ? !stat(row.target) :
    row.link !== undefined ? fs.readlinkSync(row.target) === row.link :
    regular(row.target) === row.body, 'Skill changed while linking: ' + row.id);
}

function replaceDirectory(row) {
  directory(row.replaceDir);
  assert.deepEqual(fs.readdirSync(row.replaceDir), row.empty ? [] : ['SKILL.md']);
  checkPreimage(row);
  const temporary = fs.mkdtempSync(path.join(path.dirname(row.replaceDir), '.skill-link-'));
  const before = path.join(temporary, 'before');
  try {
    fs.renameSync(row.replaceDir, before);
    try { fs.symlinkSync(row.source, row.replaceDir); }
    catch (error) {
      if (!stat(row.replaceDir)) fs.renameSync(before, row.replaceDir);
      throw error;
    }
    const backup = path.join(before, 'SKILL.md');
    checkPreimage({ ...row, target: backup });
    if (!row.empty) fs.unlinkSync(backup);
    fs.rmdirSync(before);
  } finally {
    if (fs.readdirSync(temporary).length === 0) fs.rmdirSync(temporary);
  }
}

export function applyLinks(home, client) {
  const rows = planLinks(home, client);
  assert(!rows.some(row => row.status === 'conflict'), 'Conflicting local skill: no changes applied');
  for (const row of rows) {
    if (row.status === 'current') continue;
    if (row.status === 'link') {
      if (row.createDir) fs.mkdirSync(row.createDir, { mode: 0o755 });
      try { fs.symlinkSync(row.source, row.target); }
      catch (error) {
        if (row.createDir && fs.readdirSync(row.createDir).length === 0) fs.rmdirSync(row.createDir);
        throw error;
      }
      continue;
    }
    if (row.replaceDir) {
      replaceDirectory(row);
      continue;
    }
    const temp = path.join(path.dirname(row.target), `.skill-link-${randomUUID()}`);
    fs.symlinkSync(row.source, temp);
    try {
      checkPreimage(row);
      // Rename the new link over the entry. Never write through an old link.
      fs.renameSync(temp, row.target);
    } finally { if (stat(temp)) fs.unlinkSync(temp); }
  }
  return planLinks(home, client);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const [action, client, home, ...rest] = process.argv.slice(2);
    assert(rest.length === 0 && home && ['check', 'apply'].includes(action),
      'Usage: link-skills.mjs (check|apply) (codex|claude|agy) /physical/home');
    const rows = (action === 'apply' ? applyLinks : planLinks)(home, client);
    console.log(JSON.stringify(rows.map(({ id, status }) => ({ id, status }))));
    if (rows.some(row => row.status === 'conflict')) process.exitCode = 2;
    else if (rows.some(row => row.status !== 'current')) process.exitCode = 3;
  } catch (error) {
    console.error('Portable skills refused: ' + error.message);
    process.exitCode = 2;
  }
}
