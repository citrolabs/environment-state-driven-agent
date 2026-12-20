import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (name) => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const { files } = JSON.parse(read('package.json'));
const guides = ['README.md', ...files.filter((file) => file.startsWith('README.'))];
const sample = JSON.parse(read('config.example.json'));

test('each published README links to the other languages and uses the current sample configuration', () => {
  for (const name of guides) {
    const text = read(name);
    const links = [...text.matchAll(/href="(README[^"]*\.md)"/g)].map((match) => match[1]);
    assert.deepEqual(links.sort(), guides.filter((other) => other !== name).sort(), name);
    const json = text.match(/```json\n([\s\S]+?)\n```/);
    assert.ok(json, name);
    assert.deepEqual(JSON.parse(json[1]), sample, name);
    for (const feature of ['--provider codex', '--steer SESSION_ID', '--replace', '--timeout-ms', '--effort'])
      assert.ok(text.includes(feature), name + ' omits ' + feature);
  }
});

test('each guide demonstrates the same cancellation and checks setup before the first bounded task', () => {
  for (const name of guides) {
    const text = read(name);
    const doctor = text.indexOf('npm start -- doctor');
    const task = text.indexOf('npm start -- --rounds 20 --url https://example.com');
    assert.ok(doctor > 0 && task > doctor, name);
    for (const item of ['22.18', 'docs/platforms.md', 'docs/roadmap.md', '3 requests · 1 input'])
      assert.ok(text.includes(item), name + ' is missing ' + item);
    assert.equal(text.match(/--rounds 20 --url https:\/\/example\.com/g)?.length, 3, name);
    assert.match(text, /rounds: 20,/);
    assert.doesNotMatch(text, /Final level 3/);
  }
});

test('every guide connects automatic state updates to the adapter contract and browser controls', () => {
  for (const name of guides) {
    const text = read(name);
    const intro = text.split(/^## /m)[0];
    assert.ok(intro.includes('docs/adapters.md#add-an-environment'), name);
    assert.ok(intro.includes('examples/offline.js'), name);
    assert.ok(text.includes('docs/architecture.md#watching-during-inference'), name);
    assert.ok(text.includes('`idle`'), name);
    assert.match(intro, /\[1\] \[2\] \[3\]/, name);
    assert.match(text, /Action +Idle +Done/, name);
    assert.doesNotMatch(text, /`(wait|screenshot)`/, name);
    assert.match(text, /\| `--no-watch`\s*\|/, name);
  }
});
