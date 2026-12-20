// Runs inside ego-browser's embedded Node context. It never receives a model key.
import { readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { captureViewport, decode, heatPng, releaseViewport, ViewportError } from './capture.js';
import { sendInput, Stop } from './input.js';
import { captureMessage, settleWatch, waitForFrame, watchFrame } from '../../browser/vision.js';
import { execute } from '../../browser/execute.js';
import { MotionDetector } from '../../browser/motion.js';
import { checkTab, followPage, PageUncertain, samePage, sourceTab } from './pages.js';

class Switched extends Error {
  constructor(status = 'popup') {
    super();
    this.status = status;
  }
}

function bind(tab) {
  return { label: tab.label, targetId: tab.targetId };
}

async function run(dir, job, api) {
  const { op, session } = job;
  const record = (data) =>
    appendFileSync(job.journal, JSON.stringify({ time: Date.now(), request: job.request, ...data }) + '\n', {
      mode: 0o600,
      flush: true,
    });
  const check = () => {
    if (!existsSync(join(dir, 'job.json')) || Date.now() >= job.deadline)
      throw new Stop('Operation cancelled or timed out.');
    try {
      process.kill(job.pid, 0);
    } catch {
      throw new Stop('Controller exited.');
    }
  };
  check();
  let task;
  if (op === 'start') {
    task = await api.createTaskSpace(job.name);
    record({ state: 'created', spaceId: task.spaceId, name: job.name });
  } else if (op === 'resume') {
    const entry = (await api.listTaskSpaces()).find((s) => s.id === session.spaceId);
    if (!entry || (session.name && entry.name !== session.name))
      throw new Stop('Task space closed or changed.');
    if (entry.ownership === 'agentDelegatedToUser') task = await api.takeOverTaskSpace(session.spaceId);
    else if (entry.ownership === 'agent') task = await api.useTaskSpace(session.spaceId);
    else throw new Stop('Cannot resume a finished task.');
  } else task = await api.useTaskSpace(session.spaceId);
  if (task.ownership !== 'agent') throw new Stop('The user has taken control.');
  if (session && task.spaceId !== session.spaceId) throw new Stop('Task space changed.');
  if (session?.name && task.name !== session.name) throw new Stop('Task space identity changed.');
  if (op === 'pause') {
    await task.handOff();
    return { status: 'paused' };
  }
  const tabs = await task.tabs();
  const expected = op === 'start' ? { label: 'p1' } : op === 'resume' ? tabs.find((t) => t.active) : session;
  if (!expected) throw new PageUncertain();
  const binding = op === 'start' || op === 'resume';
  const motion = job.motion === false ? undefined : new MotionDetector(binding ? undefined : job.motion);
  let tab = binding ? checkTab(tabs, expected) : expected;
  // Only edges we actually followed belong to the return path. A handoff
  // can change the active tab, in which case the old path no longer applies.
  const saved = session?.trail;
  const trail = saved?.length && samePage(tab, saved.at(-1)) ? saved : [bind(tab)];
  // Labels persist across SDK calls in this space. Resume establishes a new
  // baseline so a tab left open during handoff cannot look newly created.
  const known = binding ? tabs.map((t) => t.label).filter(Boolean) : session.known;
  let switching = false;
  async function refresh(ms) {
    if (ms) await io.sleep(ms);
    check();
    const list = await task.tabs();
    check();
    if (task.ownership !== 'agent') throw new Stop('The user has taken control.');
    return list;
  }

  // The original Page handle is valid only within one SDK round.
  async function validate(popups, current) {
    const list = current ?? (await refresh(0));
    const active = await followPage(list, tab, known, {
      popups,
      refresh,
      switching,
      invalidate: op === 'watch' ? io.invalidate : undefined,
    });
    if (active.targetId !== tab.targetId) {
      record({
        state: 'new-page',
        from: tab.label,
        label: active.label,
        via: 'unique-agent',
      });
      switching = true;
      known.push(active.label);
      trail.push(bind(active));
      tab = active;
      throw new Switched();
    }
    if (!tab.page) tab = active;
    return list;
  }

  const rendering = new Set();
  async function ensureRendering(page) {
    if (rendering.has(page)) return;
    // Keep Chromium rendering during this short capture batch. Discard the
    // sparse preview events: the only observations are full PNG screenshots.
    await page.cdp('Page.startScreencast', {
      format: 'jpeg',
      maxWidth: 32,
      maxHeight: 24,
      everyNthFrame: 100,
    });
    rendering.add(page);
  }
  let seq = job.sequence ?? 0;
  const progress = { steps: [], checks: [] };
  let invalidated = false;
  const save = (image) => {
    if (!job.replay) return;
    writeFileSync(join(job.replay, image.id + '.png'), image.png, { mode: 0o600 });
    if (image.heat?.some(Boolean))
      writeFileSync(join(job.replay, image.id + '.heat.png'), heatPng(image), { mode: 0o600 });
  };
  const io = {
    motion,
    interrupted: () => existsSync(join(dir, 'ended')),
    idleStreak: job.idleStreak,
    // Notify the controller before activating a background page. Settlement
    // may call invalidate again after the model was already cancelled.
    invalidate() {
      if (invalidated) return;
      writeFileSync(join(dir, 'invalidated'), '', { mode: 0o600 });
      invalidated = true;
    },
    now: () => performance.now(),
    check,
    record,
    async sleep(ms) {
      const end = performance.now() + ms;
      while (performance.now() < end) {
        check();
        await delay(Math.min(100, Math.ceil(end - performance.now())));
      }
    },
    replay: job.replay ? save : undefined,
    async capture() {
      for (let attempt = 0; attempt < 2; attempt++) {
        // Even CDP calls can activate a tab. Check ownership first.
        await validate();
        await ensureRendering(tab.page);
        const at = performance.now();
        try {
          const image = await captureViewport(tab.page, validate);
          await validate();
          Object.assign(image, { at, id: ++seq, page: tab.targetId });
          // Identity belongs to the frame even when motion learning is off.
          // Reuse this preflight for back. Only the current ID leaves the worker.
          const { currentIndex, entries } = await tab.page.cdp('Page.getNavigationHistory');
          await validate();
          image.nav = entries[currentIndex]?.id;
          image.previousEntryId = entries[currentIndex - 1]?.id;
          return motion ? motion.observe(image, Date.now()) : image;
        } catch (err) {
          if (
            err instanceof Switched ||
            err instanceof PageUncertain ||
            err instanceof Stop ||
            err?.error_code === 'EGO_TASK_SPACE_USER_CONTROL'
          )
            throw err;
          const detail = err instanceof ViewportError ? err.detail : { reason: 'capture_failed' };
          record({ state: 'capture-check', phase: op, attempt: attempt + 1, ...detail });
          if (attempt)
            throw new Stop(captureMessage(detail) + '. Input stopped after a second capture failure.');
        }
      }
    },
    async prepare(action, image) {
      const list = await validate();
      if (action.op !== 'back') return;
      if (image.previousEntryId !== undefined) return { entryId: image.previousEntryId };
      const source = sourceTab(list, trail.at(-2));
      return source ? { source } : { skip: 'back_unavailable' };
    },
    send: (action, prepared) => sendInput(tab.page, action, check, prepared),
    async receipt(receipt, prepared) {
      if (receipt?.dialog || receipt?.fileChooser) throw new Stop('A native dialog needs your attention.');
      if (prepared?.source) {
        const active = await followPage(await refresh(0), tab, known, {
          refresh,
          returning: trail.at(-2),
        });
        record({ state: 'return-page', from: tab.label, label: active.label });
        switching = true;
        trail.pop();
        tab = active;
        throw new Switched('returned');
      }
      await validate(receipt?.popups);
    },
  };

  try {
    let result;
    try {
      check();
      await validate(undefined, tabs);
      if (op === 'finish') {
        check();
        await task.finish({ keep: job.keep ? [tab.label] : [] });
        return { status: 'closed' };
      }
      if (op === 'start' && job.url) {
        await ensureRendering(tab.page);
        await io.receipt(await io.send({ op: 'open', args: [job.url] }));
      }
      if (op === 'execute' || op === 'watch') {
        const anchor = {
          ...decode(readFileSync(join(dir, 'anchor.png'))),
          page: session.targetId,
          nav: job.anchorNav,
        };
        const reference = job.motion?.reference;
        if (reference && reference.id === job.anchorId) {
          anchor.heat = Buffer.from(reference.heat, 'base64');
          anchor.motion = reference.motion;
        }
        result =
          op === 'watch'
            ? await watchFrame(io, anchor, io.interrupted)
            : await execute(io, job.plan, anchor, job.pointer, progress);
      } else if (op === 'observe' && job.correction) {
        // The rejected plan sent no input. Refresh once without a settle loop.
        result = { status: 'ok', frames: [await io.capture()] };
      } else {
        const observed = await waitForFrame(io, 'auto');
        result = { status: observed.status, frames: [observed.frame] };
      }
      await validate();
    } catch (err) {
      if (!(err instanceof Switched)) throw err;
      // Reobserve from scratch, discarding coordinates and partial captures.
      const fresh =
        op === 'watch' ? await settleWatch(io) : { frames: [(await waitForFrame(io, 'auto')).frame] };
      await validate();
      result = { status: err.status, ...progress, ...fresh, changed: true };
    }
    check();
    const frames = result.frames.map((image, i) => {
      const { png, width, height, id, nav, pointer, motion } = image;
      save(image);
      writeFileSync(join(dir, i + '.png'), png, { mode: 0o600 });
      return { id, width, height, nav, pointer, motion };
    });
    // A quiet watch updates learning without changing the pending decision's
    // baseline. A replacement observation starts a new decision instead.
    const motionState = motion?.snapshot();
    const last = result.frames.at(-1);
    if (motionState) {
      motionState.reference = last?.heat
        ? { id: last.id, motion: last.motion, heat: Buffer.from(last.heat).toString('base64') }
        : job.motion?.reference;
    }
    return {
      ...result,
      motionState,
      frames,
      sequence: seq,
      session: { spaceId: task.spaceId, name: task.name, ...bind(tab), known, trail },
    };
  } catch (err) {
    if (err instanceof PageUncertain) {
      record({ state: 'page-check', reason: err.reason });
      // A dispatch may precede ambiguity, even while settling the new tab.
      if (op === 'execute')
        return { status: 'blocked', ...progress, message: err.message, frames: [], sequence: seq };
    }
    throw err;
  } finally {
    for (const page of rendering) await releaseViewport(task, page);
  }
}

// Only a private, per-call directory is passed through stdin. All model
// arguments remain data, and the SDK's status lines never reach the model.
export async function main(dir, api) {
  const path = join(dir, 'result.json');
  try {
    const job = JSON.parse(readFileSync(join(dir, 'job.json'), 'utf8'));
    const result = await run(dir, job, api);
    writeFileSync(path, JSON.stringify(result), { mode: 0o600 });
  } catch (err) {
    const code = String(err?.error_code ?? err?.code ?? '');
    const error =
      err instanceof Stop || err instanceof PageUncertain
        ? err.message
        : 'ego lite operation failed ' + (/^[A-Z_0-9]+$/.test(code) ? code : '');
    if (existsSync(dir))
      writeFileSync(
        path,
        JSON.stringify({ error, code: err instanceof PageUncertain ? err.code : undefined }),
        { mode: 0o600 },
      );
  }
}
