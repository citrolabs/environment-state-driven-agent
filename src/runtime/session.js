import { randomBytes } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { limits } from '../core/loop.js';
import { addUsage } from '../core/history.js';

const privateFile = { mode: 0o600, flush: true };
function acquire(path) {
  const lock = () => writeFileSync(path, String(process.pid), { ...privateFile, flag: 'wx' });
  try {
    lock();
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const pid = Number(readFileSync(path, 'utf8'));
    if (!Number.isSafeInteger(pid) || pid <= 0) throw Error('Invalid session lock.', { cause: error });
    try {
      process.kill(pid, 0);
      throw Error('This session already has a running controller.', { cause: error });
    } catch (cause) {
      if (cause.code !== 'ESRCH') throw cause;
      unlinkSync(path);
      lock();
    }
  }
  return () => unlinkSync(path);
}

function publish(path, content) {
  writeFileSync(path + '.tmp', content, privateFile);
  renameSync(path + '.tmp', path);
}

// Use turn indexes for filenames. No path can come from a model or manifest.
// Publish images first so a crash cannot invalidate the previous manifest.
function recovery(dir, route) {
  const manifest = join(dir, 'context.json');
  const stored = new Set();
  const name = (i, j) => i + '-' + j + '.webp';
  return {
    load() {
      const content = readFileSync(manifest, 'utf8');
      let value;
      try {
        value = JSON.parse(content);
      } catch {
        // SyntaxError can include a snippet of the user's saved conversation.
        throw Error('Invalid session manifest.');
      }
      if (!value || typeof value !== 'object') throw Error('Invalid session manifest.');
      if (value.route !== route) throw Error('Resume with the same provider, endpoint and model.');
      if (
        !Number.isSafeInteger(value.requests) ||
        value.requests < 0 ||
        value.requests > limits.requests ||
        (value.tabTrail !== undefined &&
          (!Array.isArray(value.tabTrail) ||
            !value.tabTrail.every(
              (tab) =>
                typeof tab?.label === 'string' &&
                tab.label &&
                typeof tab.targetId === 'string' &&
                tab.targetId,
            ))) ||
        !Array.isArray(value.history) ||
        value.history.length > value.requests ||
        typeof value.goal !== 'string'
      )
        throw Error('Invalid session manifest.');
      value.history.forEach((turn, i) => {
        if (
          !Array.isArray(turn.frames) ||
          turn.frames.length > 3 ||
          typeof turn.reply !== 'string' ||
          typeof turn.text !== 'string'
        )
          throw Error('Invalid saved conversation.');
        turn.frames.forEach((frame, j) => {
          if (
            !Number.isSafeInteger(frame.id) ||
            !Number.isSafeInteger(frame.width) ||
            !Number.isSafeInteger(frame.height)
          )
            throw Error('Invalid image metadata.');
          const file = name(i, j);
          frame.webp = readFileSync(join(dir, file));
          if (frame.webp.length !== frame.size) throw Error('Incomplete saved image.');
          stored.add(file);
        });
      });
      // Only files referenced by this manifest can be reused.
      for (const file of readdirSync(dir))
        if (/^\d+-\d+\.webp(?:\.tmp)?$/.test(file) && !stored.has(file)) unlinkSync(join(dir, file));
      return value;
    },
    save(state) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const retained = new Set();
      const history = state.history.map(({ text, reply, frames }, i) => ({
        text,
        reply,
        frames: frames.map(({ webp, id, width, height }, j) => {
          const file = name(i, j);
          if (!stored.has(file)) publish(join(dir, file), webp);
          retained.add(file);
          return { id, width, height, size: webp.length };
        }),
      }));
      publish(manifest, JSON.stringify({ ...state, route, history }));
      for (const file of stored) if (!retained.has(file)) unlinkSync(join(dir, file));
      stored.clear();
      for (const file of retained) stored.add(file);
    },
  };
}

function restore(rows, saved, verified, extra) {
  const created = rows.find((r) => r.state === 'created');
  if (!created) throw Error('The browser session was never created.');
  const last = rows.findLast((r) => ['sending', 'sent', 'verified'].includes(r.state));
  const unknown = last?.state === 'sending';
  if (unknown && !verified)
    throw Error('The last input has no receipt. Check the page before using --verified.');
  let sequence = 0;
  const sent = [];
  const covered = saved.requests - (saved.executing ? 1 : 0);
  for (const row of rows) {
    saved.elapsed = Math.max(saved.elapsed, row.elapsed ?? 0);
    sequence = Math.max(sequence, row.sequence ?? 0, row.frame ?? 0, ...(row.frames ?? []).map((f) => f.id));
    if (row.op === 'response' && row.round > saved.requests) addUsage(saved.tokens, row.usage);
    if (row.state === 'sent' && Number(row.request) > covered) sent.push(row.op);
  }
  saved.requests = Math.max(saved.requests, rows.findLast((r) => r.op === 'request')?.round ?? 0);
  saved.inputs = Math.max(saved.inputs, rows.filter((r) => r.state === 'sent').length);
  saved.notice = [
    saved.notice,
    'Resumed. Check the new image before acting. Never replay an earlier plan automatically.',
    saved.executing ? 'The last plan was interrupted. Inspect its outcome.' : '',
    sent.length ? 'Confirmed inputs: ' + sent.join(' ') : '',
    unknown ? 'The last input outcome is unknown. Verify it visually.' : '',
    extra ? 'User clarification: ' + extra : '',
  ]
    .filter(Boolean)
    .join('\n');
  const binding = { spaceId: created.spaceId, name: created.name, sequence };
  if (saved.tabTrail?.length) binding.trail = saved.tabTrail;
  return { initial: saved, binding, unknown };
}

export const sessionRoot = (directory) => resolve(directory ?? join(homedir(), '.esda'));

export function hasCheckpoint(directory, id) {
  const dir = join(sessionRoot(directory), id);
  return existsSync(join(dir, 'events.jsonl')) && existsSync(join(dir, 'resume', 'context.json'));
}

export function openSession({ directory, resume, verified, goal, route }) {
  const id = resume ?? randomBytes(8).toString('hex');
  if (!/^[a-f0-9]{16}$/.test(id)) throw Error('Invalid session ID.');
  const dir = join(directory, id);
  if (!resume) mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!existsSync(dir)) throw Error('Session not found.');
  const close = acquire(join(dir, 'lock'));
  const journal = join(dir, 'events.jsonl');
  const record = (event) => appendFileSync(journal, JSON.stringify(event) + '\n', { mode: 0o600 });
  const read = () =>
    readFileSync(journal, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((s) => JSON.parse(s));
  const path = join(dir, 'resume');
  const { load, save } = recovery(path, route);
  try {
    let state = {};
    if (resume) {
      const rows = existsSync(journal) ? read() : [];
      if (rows.some((r) => r.state === 'done')) throw Error('This session is finished.');
      if (!hasCheckpoint(directory, id))
        throw Error('This session has no saved checkpoint. Start a new task.');
      state = restore(rows, load(), verified, goal);
      if (state.unknown) record({ state: 'verified' });
    }
    return {
      id,
      dir,
      journal,
      record,
      read,
      save,
      close,
      ...state,
      finish() {
        record({ state: 'done' });
        rmSync(path, { recursive: true, force: true });
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
