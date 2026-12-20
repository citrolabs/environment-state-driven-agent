import test from 'node:test';
import assert from 'node:assert/strict';
import { parse, address, commands, isInput } from '../src/browser/dsl.js';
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
    'click 1 2\npress Bogus',
    'open file:///tmp/path',
    'c 4 6',
    'constructor',
    '__proto__',
    'type "' + 'x'.repeat(4096) + '"',
    ' '.repeat(4096) + 'click 1 2',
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
  assert.equal(parse('open https://example.com', view)[0].args[0], 'https://example.com/');
});

test('literal pipes, multiline prose and terminal messages never generate a hidden action', () => {
  const line = 'type "first || second" || type\nLine 1\n\nLine 2 \\|| press Enter || press Tab';
  assert.deepEqual(
    parse(line, view).map((a) => a.args[0]),
    ['first || second', 'Line 1\n\nLine 2 || press Enter', 'Tab'],
  );
  for (const op of ['ask', 'done']) {
    const body = '1. **Findings**\n\nclick 1 2\nx || y';
    assert.deepEqual(parse(op + '\n' + body, view), [{ op, args: [body] }]);
  }
  assert.equal(parse('type\n\nIndent\n', view)[0].args[0], '\nIndent\n');
  assert.deepEqual(parse('scroll 319 239 up 1', view)[0].args, [319, 239, 'up', 1]);
});

test('idle is a standalone decision and cannot express a delay or request a screenshot', () => {
  const plan = parse('idle', view);
  assert.deepEqual(plan, [{ op: 'idle', args: [] }]);
  assert.equal(isInput(plan[0]), false);
  assert.match(commands, /\bidle\b/);
  assert.doesNotMatch(commands, /\b(wait|screenshot|milliseconds)\b/);
  for (const reply of [
    'idle 100',
    'idle || press Enter',
    'click 2 3 || idle',
    'idle || idle',
    'open https://example.com || idle',
    'back || idle',
    'done complete || idle',
    'wait',
    'wait 800',
    'screenshot',
    'click 2 3 || wait 500 || screenshot',
    'done complete || screenshot',
    'ask proceed || wait 200',
  ])
    assert.throws(() => parse(reply, view), InvalidPlan, reply);
  assert.equal(
    parse('type "idle || wait 500 || screenshot"', view)[0].args[0],
    'idle || wait 500 || screenshot',
  );
});

test('a single wrapper and unambiguous command lines normalize before full batch validation', () => {
  const batch = parse('click 20 30 || press Enter', view);
  for (const reply of [
    '  click 20 30\r\npress Enter  \r\n',
    '\n```text\nclick 20 30 || press Enter\n```\n',
    '```dsl\nclick 20 30\npress Enter\n```',
    '\n  click 20 30\n\npress Enter\n\n',
  ])
    assert.deepEqual(parse(reply, view), batch);
  assert.deepEqual(
    parse('click 20 30\ntype "a || b"\npress Enter', view),
    parse('click 20 30 || type "a || b" || press Enter', view),
  );
  assert.deepEqual(
    parse('```\nopen https://example.com\n```', view),
    parse('open https://example.com', view),
  );
  for (const reply of [
    'Here is my answer\n```\nclick 20 30\n```',
    '```\nclick 20 30\n```\n```\npress Enter\n```',
    '```\nclick 20 30\n```\npress Enter',
    '```js\nclick 20 30\n```',
    'click 20 30\npress BadKey',
    'open https://example.org\nclick 1 2',
    'click 2 3\nthis is a note',
    'click 2 3\nidle',
  ])
    assert.throws(() => parse(reply, view), InvalidPlan, reply);
  assert.throws(() => parse('click 20 30\npress Enter', view, 1), InvalidPlan);
  assert.throws(() => parse(Array(9).fill('press Escape').join('\n'), view), InvalidPlan);
});

test('line recovery preserves literal draft text, terminal bodies and whitespace', () => {
  for (const op of ['type', 'done', 'ask']) {
    const inner = op + '\nFirst line\nclick 1 2\npress Enter';
    assert.deepEqual(parse('```text\n' + inner + '\n```', view), [
      { op, args: [inner.slice(op.length + 1)] },
    ]);
  }
  assert.deepEqual(parse('type draft\npress Enter', view), [{ op: 'type', args: ['draft\npress Enter'] }]);
  assert.equal(parse('```text\ntype\n  draft  \n\n```', view)[0].args[0], '  draft  \n');
  assert.equal(parse('type\n```js\nconst a = 1;\n```', view)[0].args[0], '```js\nconst a = 1;\n```');
  assert.equal(parse('type "  padded  "', view)[0].args[0], '  padded  ');
  assert.equal(parse('type text  ', view)[0].args[0], 'text  ');
  assert.deepEqual(parse('type "a || b"\npress Enter', view), parse('type "a || b" || press Enter', view));
  assert.throws(() => parse('click 20 30\ntype unquoted\npress Enter', view), InvalidPlan);
});

test('step corrections teach the failing command with one valid example and no rejected values', () => {
  for (const [line, op] of [
    ['click 4', 'click'],
    ['click 400 8', 'click'],
    ['hover X Y', 'hover'],
    ['doubleclick 1', 'doubleclick'],
    ['rightclick 0 -2', 'rightclick'],
    ['drag 1 2 3', 'drag'],
    ['scroll 2 3 down 45678', 'scroll'],
    ['press PRIVATE', 'press'],
    ['type "PRIVATE', 'type'],
    ['open https://PRIVATE:secret@example.com', 'open'],
    ['open https://example.org\nPRIVATE', 'open'],
    ['back X', 'back'],
    ['idle 20', 'idle'],
    ['done', 'done'],
    ['ask', 'ask'],
    ['wait 500', 'idle'],
  ]) {
    assert.throws(
      () => parse(line, view),
      (error) => {
        assert.ok(error instanceof InvalidPlan);
        assert.match(error.message, /^Step 1\./);
        assert.doesNotMatch(error.message, /PRIVATE|secret/);
        const samples = [...error.message.matchAll(/```text\n([\s\S]+?)\n```/g)];
        assert.equal(samples.length, 1, line);
        assert.equal(parse(samples[0][1], view, 1)[0].op, op, line);
        return true;
      },
    );
  }
  assert.throws(() => parse('click 2 3\npress Bogus', view), /Step 2\..*press key/i);
});
