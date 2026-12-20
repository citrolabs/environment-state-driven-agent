import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('the offline demo cancels A during inference and dispatches only to B', () => {
  const demo = fileURLToPath(new URL('../examples/offline.js', import.meta.url));
  const output = execFileSync(process.execPath, [demo], { env: {}, encoding: 'utf8', timeout: 5000 });
  assert.match(
    output,
    /Considering bay A[\s\S]*Bay A is now occupied[\s\S]*Cancelled[\s\S]*Considering bay B[\s\S]*Dispatched to bay B[\s\S]*Confirmed/,
  );
  assert.equal(output.match(/Dispatched/g)?.length, 1);
  assert.match(output, /3 requests .* 1 input/);
});
