import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const check = fileURLToPath(new URL('../scripts/check-release.js', import.meta.url));

test('the release check rejects local data in Git or npm without printing sensitive values', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'esda-package-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd });
  git('init', '-q');
  const stage = (file, content) => {
    writeFileSync(join(cwd, file), content);
    git('add', '-f', file);
  };
  const checkPack = (...files) =>
    spawnSync(process.execPath, [check], {
      cwd,
      encoding: 'utf8',
      input: JSON.stringify([{ files: files.map((path) => ({ path })) }]),
    });
  stage('README.md', 'Synthetic example');
  assert.equal(checkPack('README.md').status, 0);
  assert.equal(checkPack('README.md', 'docs/extra.txt').status, 1);
  assert.equal(checkPack('README.md', 'config.local.json').status, 1);
  const secret = 'sk-' + 'sensitive'.repeat(4);
  stage('README.md', secret);
  const result = checkPack('README.md');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /credential/i);
  assert.doesNotMatch(result.stderr + result.stdout, /sensitive/);
  // Cleaning the working copy alone must not hide a credential still in the index.
  writeFileSync(join(cwd, 'README.md'), 'Clean again');
  assert.equal(checkPack('README.md').status, 1);
  stage('README.md', 'Clean again');
  assert.equal(checkPack('README.md').status, 0);
  // An obsolete source file can be absent from the checkout and package
  // while its indexed copy is still part of the release inspection.
  stage('obsolete.js', 'Clean');
  rmSync(join(cwd, 'obsolete.js'));
  assert.equal(checkPack('README.md').status, 0);
  assert.equal(checkPack('README.md', 'obsolete.js').status, 1);
  stage('obsolete.js', secret);
  rmSync(join(cwd, 'obsolete.js'));
  assert.match(checkPack('README.md').stderr, /credential/i);
  git('add', '-u');
  stage('notes.md', '/' + 'Users/' + 'private-user/notes');
  assert.match(checkPack('README.md').stderr, /personal path/i);
  stage('notes.md', 'Clean');
  stage('events.jsonl', '{}');
  assert.equal(checkPack('README.md').status, 1);
});
