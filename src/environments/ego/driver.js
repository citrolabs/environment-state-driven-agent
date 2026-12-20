import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const worker = new URL('./worker.js', import.meta.url).href;
const cleanEnv = () =>
  Object.fromEntries(
    ['PATH', 'HOME', 'TMPDIR', 'USER', 'LANG', 'SystemRoot']
      .filter((key) => process.env[key])
      .map((key) => [key, process.env[key]]),
  );

export const missingCLI = 'Install ego lite and add ego-browser to PATH. Verify with ego-browser skill.';

async function invoke(dir, signal) {
  const child = spawn('ego-browser', ['nodejs'], {
    env: cleanEnv(),
    signal,
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  const exit = new Promise((resolve, reject) => {
    child.on('error', (error) => reject(error.code === 'ENOENT' ? Error(missingCLI) : error));
    child.on('close', (code) =>
      code === 0
        ? resolve()
        : reject(Error('Cannot complete the ego lite call. Check installation and task ownership.')),
    );
  });
  child.stdin.on('error', () => {}); // A closed CLI is reported by its exit status.
  child.stdin.end(
    'const {main}=await import(' +
      JSON.stringify(worker) +
      ');\n' +
      'await main(' +
      JSON.stringify(dir) +
      ',{createTaskSpace,useTaskSpace,takeOverTaskSpace,listTaskSpaces});\n',
  );
  await exit;
}

export function readCheckpoint(dir, index) {
  const path = join(dir, 'checkpoint-' + index);
  if (!existsSync(path + '.json')) return;
  const frame = JSON.parse(readFileSync(path + '.json', 'utf8'));
  return { ...frame, png: readFileSync(path + '.png') };
}

export class EgoDriver {
  // Private transfer state lives only as long as this controller. Never
  // attach samples to public frame metadata, the journal or --resume.
  #motion;
  constructor({ journal, binding: session, replay, motion = true }) {
    this.#motion = motion ? undefined : false;
    this.replay = replay;
    this.journal = journal;
    this.session = session;
    this.sequence = session?.sequence ?? 0;
  }

  async watch(args) {
    if (args.ended.aborted) return { status: 'quiet', samples: 0 };
    return this.call('watch', args);
  }

  async call(op, { anchor, signal, ended, invalidate, onCheckpoint, request = randomUUID(), ...args } = {}) {
    signal?.throwIfAborted();
    const dir = await mkdtemp(join(tmpdir(), 'esda-'));
    // A normal model completion stops sampling cooperatively. Killing the
    // CLI here would race the next action and skip viewport cleanup.
    const end = () => writeFileSync(join(dir, 'ended'), '', { mode: 0o600 });
    let notification;
    try {
      if (ended?.aborted) return { status: 'quiet', samples: 0 };
      ended?.addEventListener('abort', end, { once: true });
      const timeout = AbortSignal.timeout(65000);
      const job = {
        ...args,
        op,
        checkpoints: Boolean(onCheckpoint),
        motion: this.#motion,
        anchorId: anchor?.id,
        anchorNav: anchor?.nav,
        session: this.session,
        request,
        sequence: this.sequence,
        journal: this.journal,
        replay: this.replay,
        pid: process.pid,
        deadline: Date.now() + 64000,
      };
      if (anchor) await writeFile(join(dir, 'anchor.png'), anchor.png, { mode: 0o600 });
      await writeFile(join(dir, 'job.json'), JSON.stringify(job), { mode: 0o600 });
      if (op === 'watch' && invalidate) {
        // The CLI buffers its result until exit. Check a per-call marker so
        // the model can be aborted while the same worker is still capturing.
        const marker = join(dir, 'invalidated');
        notification = setInterval(() => {
          if (!existsSync(marker)) return;
          clearInterval(notification);
          invalidate();
        }, 15);
      } else if (onCheckpoint) {
        let index = 0;
        notification = setInterval(() => {
          if (signal?.aborted) return;
          try {
            const frame = readCheckpoint(dir, index);
            if (frame) {
              index++;
              onCheckpoint(frame);
            }
          } catch {
            // Best effort only. The authoritative frame is returned at exit.
            clearInterval(notification);
          }
        }, 25);
      }
      await invoke(dir, signal ? AbortSignal.any([signal, timeout]) : timeout);
      const { motionState, ...result } = JSON.parse(await readFile(join(dir, 'result.json'), 'utf8'));
      if (result.error) throw Object.assign(Error(result.error), { code: result.code });
      if (this.#motion !== false) this.#motion = motionState;
      if (result.session) {
        this.session = result.session;
        this.sequence = result.sequence;
      }
      for (const [i, frame] of (result.frames ?? []).entries()) {
        frame.png = await readFile(join(dir, i + '.png'));
      }
      return result;
    } finally {
      clearInterval(notification);
      ended?.removeEventListener('abort', end);
      // Also revokes the worker's permission to continue after host cancellation.
      await rm(dir, { recursive: true, force: true, maxRetries: 2 });
    }
  }
}
