import test from 'node:test';
import assert from 'node:assert/strict';
import { parse, address } from '../src/browser/dsl.js';
import { InvalidPlan } from '../src/core/loop.js';
const view = { width: 320, height: 240 };

test('validates all steps before dispatch, including the end of a drag', () => {
  for (const line of [
    'click 1 2 || drag 4 5 3 240',
    'click -1 30',
    'hover 100 10 || wait 0',
    'scroll 12 34 sideways 200',
    'scroll 12 34 down 3001',
    'press Shift+Enter',
    'type SECRET || done ok',
    'done ok || click 1 2',
    'screenshot || screenshot || screenshot',
    'open https://example.com || press Tab',
    'type hi ||',
    'wait || open https://example.com',
    'click 1 2\npress Enter',
    'open file:///tmp/path',
    'c 4 6',
    'constructor',
    '__proto__',
    'type "' + 'x'.repeat(4096) + '"',
    'ask',
    '',
  ]) {
    assert.throws(
      () => parse(line, view),
      (err) => err instanceof InvalidPlan && !err.message.includes('SECRET'),
    );
  }
  assert.throws(() => parse('click 1 2 || wait', view, 1), InvalidPlan);
  assert.throws(() => address('https://name:secret@example.com/'), InvalidPlan);
  assert.equal(parse('open https://example.com || wait', view)[0].args[0], 'https://example.com/');
});

test('literal pipes, multiline prose and terminal messages never generate a hidden action', () => {
  const line = 'type "first || second" || type\nLine 1\n\nLine 2 \\|| press Enter || wait 10';
  assert.deepEqual(
    parse(line, view).map((a) => a.args[0]),
    ['first || second', 'Line 1\n\nLine 2 || press Enter', 10],
  );
  for (const op of ['ask', 'done']) {
    const body = '1. **Findings**\n\nclick 1 2\nx || y';
    assert.deepEqual(parse(op + '\n' + body, view), [{ op, args: [body] }]);
  }
  assert.equal(parse('type\n\nIndent\n', view)[0].args[0], '\nIndent\n');
  assert.deepEqual(parse('scroll 319 239 up 1', view)[0].args, [319, 239, 'up', 1]);
});
