import { InvalidPlan } from '../core/errors.js';

const navigationKeys = [
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
];
export const keys = new Set([
  'Enter',
  'Tab',
  'Shift+Tab',
  'Escape',
  'Space',
  'Backspace',
  'Delete',
  ...navigationKeys,
  'ControlOrMeta+A',
]);

const syntax = {
  click: 'x y',
  doubleclick: 'x y',
  rightclick: 'x y',
  hover: 'x y',
  drag: 'x1 y1 x2 y2',
  scroll: 'x y up|down distance',
  press: 'key',
  type: 'text',
  open: 'url',
  back: '',
  idle: '',
  done: 'answer',
  ask: 'question',
};
export const commands = Object.entries(syntax)
  .map(([verb, args]) => (verb + ' ' + args).trim())
  .join(', ');
// Examples are shared by the prompt and the parser. Use sample values only,
// never the rejected text, which can contain private data or credentials.
export const exampleBlock = (text) => '```text\n' + text + '\n```';
export function example(op, { width = 320, height = 240 } = {}) {
  const point = Math.min(120, width - 1) + ' ' + Math.min(80, height - 1);
  switch (op) {
    case 'open':
      return 'open https://example.com/';
    case 'press':
      return 'press Enter';
    case 'type':
      return 'type "travel notes"';
    case 'scroll':
      return 'scroll ' + point + ' down 350';
    case 'drag':
      return 'drag ' + point + ' ' + Math.min(240, width - 1) + ' ' + Math.min(160, height - 1);
    case 'done':
      return 'done The heading reads Example Domain.';
    case 'ask':
      return 'ask Please sign in to continue.';
    case 'idle':
    case 'back':
      return op;
    default:
      return op + ' ' + point;
  }
}

const pointer = new Set(['click', 'doubleclick', 'rightclick', 'hover', 'drag', 'scroll']);
export const isInput = ({ op }) => !['idle', 'done', 'ask'].includes(op);
export const isNavigationKey = (action) => action?.op === 'press' && navigationKeys.includes(action.args[0]);
export function points({ op, args }) {
  if (!pointer.has(op)) return [];
  return op === 'drag' ? [args.slice(0, 2), args.slice(2)] : [args.slice(0, 2)];
}

function requirePlan(condition, message) {
  if (!condition) throw new InvalidPlan(message);
}

export function address(value) {
  const hint = 'Use a full HTTP or HTTPS URL without credentials.';
  requirePlan(/^https?:\/\/[^/\s\\]/i.test(value) && !/[\s"\\\x00-\x1f\x7f]/.test(value), hint);
  const url = URL.parse(value);
  requirePlan(url && !url.username && !url.password, hint);
  return url.href;
}

// Only a complete JSON string can shield a separator. Quotes inside multiline
// prose do not change the grammar. Decode literal pipes after splitting.
function split(line) {
  const parts = [];
  for (;;) {
    line = line.trimStart();
    const quoted = /^type +"(?:[^"\\\n]|\\.)*" *(?=\|\||$)/u.exec(line);
    let end = line.indexOf('||', quoted?.[0].length ?? 0);
    while (end > 0 && line[end - 1] === '\\') end = line.indexOf('||', end + 2);
    if (end < 0) return [...parts, line];
    parts.push(line.slice(0, end).replace(/ +$/, ''));
    line = line.slice(end + 2);
  }
}

// Old replies can still appear in restored history. Reject retired verbs as
// instructions, while keeping them valid inside quoted or escaped prose.
const retired = new Set(['wait', 'screenshot']);
const idleHint =
  'The browser sends updates automatically. Return idle alone with no arguments only when no input is needed.';
function guidance(part, viewport) {
  const name = /^[a-z]+/i.exec(part.trimStart())?.[0].toLowerCase();
  const op = retired.has(name) ? 'idle' : Object.hasOwn(syntax, name) ? name : 'click';
  const form = (op + ' ' + syntax[op]).trim();
  return (
    'Use ' +
    form +
    '. Example format only. Choose values from the task and current view.\n' +
    exampleBlock(example(op, viewport))
  );
}

const terminal = /^(done|ask)(?: +|\n|$)/;
const prose = /^type[ \n]/;
function body(raw, final, multiline) {
  const hint = 'Use a complete JSON string for a quoted line, or put multiline text on the next line.';
  let text;
  if (!multiline && raw.startsWith('"')) {
    try {
      text = JSON.parse(raw);
    } catch {
      requirePlan(final, hint);
    }
  }
  if (text === undefined) {
    if (final) {
      for (const [, op] of raw.matchAll(/(?<!\\)\|\|\s*([a-z]+)(?=\s|\||$)/gu))
        requirePlan(
          !Object.hasOwn(syntax, op) && !retired.has(op),
          'Return done or ask alone. Escape literal pipes as \\||.',
        );
    }
    text = raw.replaceAll('\\||', '||');
    if (!final && !multiline) requirePlan(!/["\\]/.test(text), hint);
  }
  requirePlan(
    typeof text === 'string' &&
      text.length &&
      (text.trim() || (!final && !multiline)) &&
      !/[\x00-\x08\x0b-\x1f\x7f]/.test(text),
    'Provide text without control characters.',
  );
  return text;
}

function action(part, { width, height }) {
  const header = terminal.exec(part);
  if (header) return { op: header[1], args: [body(part.slice(header[0].length), true, part.includes('\n'))] };
  if (prose.test(part) && part.includes('\n'))
    return { op: 'type', args: [body(part.slice(5), false, true)] };
  requirePlan(
    !/[\x00-\x1f\x7f\u2028\u2029]/.test(part),
    'Keep actions on one line. Separate them with ||. Line breaks belong only inside type, done or ask text.',
  );
  const [, op, raw = ''] = /^([a-z]+)(?: +(.+))?$/u.exec(prose.test(part) ? part : part.trim()) ?? [];
  requirePlan(!retired.has(op) && !(op === 'idle' && raw), idleHint);
  requirePlan(Object.hasOwn(syntax, op), 'Unknown command. Choose a lowercase verb from the command list.');
  if (op === 'type') return { op, args: [body(raw, false, false)] };
  if (op === 'open') return { op, args: [address(raw)] };
  if (op === 'press') {
    const key = ['Cmd+A', 'Ctrl+A'].includes(raw) ? 'ControlOrMeta+A' : raw;
    requirePlan(keys.has(key), 'Unsupported key. Choose one of ' + [...keys].join(', ') + '.');
    return { op, args: [key] };
  }
  const tokens = raw ? raw.split(/ +/) : [];
  const expected = syntax[op] ? syntax[op].split(' ').length : 0;
  const hint = 'Expected ' + expected + ' argument(s).';
  requirePlan(tokens.length === expected, hint);
  const args = tokens.map((s, i) => {
    if (op === 'scroll' && i === 2) {
      requirePlan(s === 'down' || s === 'up', 'Scroll direction must be up or down.');
      return s;
    }
    requirePlan(/^\d+$/.test(s), 'Coordinates and distances must be unsigned integers.');
    return Number(s);
  });
  if (op === 'scroll') requirePlan(args[3] >= 1 && args[3] <= 3000, 'Scroll distance must be 1–3000.');
  for (const [x, y] of points({ op, args })) {
    requirePlan(x < width && y < height, 'Use x in 0–' + (width - 1) + ' and y in 0–' + (height - 1) + '.');
  }
  return { op, args };
}

// Strip one complete transport wrapper. Never select a command out of prose
// or concatenate two example blocks into an executable proposal.
function unwrap(text, viewport) {
  if (!text.startsWith('```')) return text;
  const match = /^```(?:text|txt|plaintext|dsl)?[ \t]*\n([\s\S]*?)\n```\s*$/i.exec(text);
  if (!match || /^[ \t]*```/m.test(match[1]))
    throw new InvalidPlan('Return one reply without labels or code fences. ' + guidance('', viewport));
  return match[1].trimStart();
}

// Newlines are never the advertised separator. Recover only complete command
// lines. An unquoted text body can itself contain lines that look like actions.
function batch(text) {
  const line = text.replace(/\n$/, '');
  if (terminal.test(line)) return [line];
  if (line.includes('\n')) {
    const rows = line
      .split('\n')
      .map((row) => row.trimStart())
      .filter(Boolean);
    const explicit = rows.every((row, i) => {
      if (/^type +"(?:[^"\\]|\\.)*" *$/u.test(row)) return true;
      const name = /^[a-z]+(?= |$)/.exec(row)?.[0];
      return (
        Object.hasOwn(syntax, name) &&
        !row.includes('||') &&
        !terminal.test(row) &&
        (name !== 'type' || i === rows.length - 1)
      );
    });
    if (explicit && rows.length) return rows;
  }
  const parts = split(line);
  if (text.endsWith('\n') && prose.test(parts.at(-1)) && parts.at(-1).includes('\n'))
    parts[parts.length - 1] += '\n';
  return parts;
}

export function parse(reply, viewport, limit = 8) {
  if (typeof reply !== 'string' || !reply.trim())
    throw new InvalidPlan('Empty reply. ' + guidance('', viewport));
  const text = reply.replace(/\r\n/g, '\n');
  if ([...text].length > 4096)
    throw new InvalidPlan(
      'Use at most 4096 characters. Split long drafts into sections. ' + guidance(text, viewport),
    );
  const parts = batch(unwrap(text.trimStart(), viewport));
  if (parts.length > limit)
    throw new InvalidPlan('Return at most ' + limit + ' action(s). ' + guidance(parts[0], viewport));
  return parts.map((part, i) => {
    try {
      const a = action(part, viewport);
      if (a.op === 'idle') requirePlan(parts.length === 1, idleHint);
      if (['open', 'back', 'done', 'ask'].includes(a.op))
        requirePlan(parts.length === 1, 'Return ' + a.op + ' alone.');
      return a;
    } catch (error) {
      if (!(error instanceof InvalidPlan)) throw error;
      throw new InvalidPlan('Step ' + (i + 1) + '. ' + error.message + ' ' + guidance(part, viewport));
    }
  });
}
