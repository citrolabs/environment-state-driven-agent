// Learn only from the existing thumbnail stream. The controller keeps the
// snapshot private between short-lived browser workers, never in model history.
export const trusted = 80;
const windowMs = 20_000;
const separateMs = 500;
const encode = (bytes) => Buffer.from(bytes).toString('base64');
const decode = (text) => Buffer.from(text, 'base64');

export function differs(a, b, i) {
  return (
    Math.abs(a[i] - b[i]) >= 24 || Math.abs(a[i + 1] - b[i + 1]) >= 24 || Math.abs(a[i + 2] - b[i + 2]) >= 24
  );
}

export class MotionDetector {
  constructor(saved) {
    if (saved) {
      this.previous = { ...saved.previous, grid: decode(saved.previous.grid) };
      this.scores = decode(saved.scores);
      this.cells = new Map(saved.cells);
      this.still = saved.still;
      this.focus = saved.focus;
      this.skip = saved.skip;
    }
  }

  snapshot() {
    if (!this.previous) return;
    return {
      previous: { ...this.previous, grid: encode(this.previous.grid) },
      scores: encode(this.scores),
      cells: [...this.cells],
      still: this.still,
      focus: this.focus,
      skip: this.skip,
    };
  }

  dispatched({ op, args }) {
    // Even a tiny input can replace content under a previously quiet pixel.
    // Never count the first post-input delta as evidence of recurring motion.
    this.skip = true;
    if (
      ['scroll', 'open', 'back'].includes(op) ||
      (op === 'press' && /^(PageUp|PageDown|Home|End|Space|ArrowUp|ArrowDown)$/.test(args[0]))
    ) {
      this.previous = undefined;
      this.focus = undefined;
    } else if (op === 'click' || op === 'doubleclick') {
      this.focus = args.slice(0, 2);
    } else if (op === 'press' ? ['Tab', 'Shift+Tab', 'Enter'].includes(args[0]) : op !== 'type') {
      this.focus = undefined;
    }
  }

  observe(image, now) {
    const { width, height, w, h, grid, page, nav } = image;
    const prev = this.previous;
    const reset =
      !prev ||
      prev.page !== page ||
      prev.nav !== nav ||
      prev.width !== width ||
      prev.height !== height ||
      now < prev.time ||
      now - prev.time > windowMs;
    const size = w * h;
    if (reset) {
      this.cells = new Map();
      this.scores = new Uint8Array(size);
      this.focus = undefined;
    }
    const dt = reset ? 0 : now - prev.time;
    const learn = !reset && !this.skip;
    const cols = Math.min(w, 64),
      rows = Math.min(h, 36);
    const counts = new Uint16Array(cols * rows);
    const changed = new Uint16Array(cols * rows);
    if (reset) this.still = Array(counts.length).fill(0);
    // Gain at most one 20-point vote per sample. Fast wait loops must not
    // learn a short fade more quickly than a 250 ms monitoring loop.
    const gain = Math.min(20, Math.floor(dt * 0.08));
    const decay = reset ? 0 : Math.floor(now / 125) - Math.floor(prev.time / 125);
    let moving = 0;
    for (let y = 0, p = 0; y < h; y++) {
      const row = Math.floor((y * rows) / h) * cols;
      for (let x = 0; x < w; x++, p++) {
        const cell = row + Math.floor((x * cols) / w);
        counts[cell]++;
        if (learn && differs(prev.grid, grid, 3 * p)) {
          moving++;
          changed[cell]++;
          this.scores[p] = Math.min(100, Math.max(0, this.scores[p] - Math.max(0, decay - 2)) + gain);
        } else {
          this.scores[p] = Math.max(0, this.scores[p] - decay);
        }
      }
    }

    // A carousel may switch only every few seconds. Count a new event only
    // after an observed quiet gap, never once per sample of a single fade.
    const recurring = new Uint8Array(counts.length);
    for (let i = 0; i < counts.length; i++) {
      // A static foreground may cover previously moving video. Require at
      // least two quiet observations before retiring the fast pixel scores.
      // Intermittent carousels have independent evidence across transitions.
      this.still[i] = !learn || changed[i] ? 0 : Math.min(separateMs, this.still[i] + Math.min(dt, 250));
      let cell = this.cells.get(i);
      if (cell && now - cell.last > windowMs) {
        this.cells.delete(i);
        cell = undefined;
      }
      if (learn && moving < size * 0.3) {
        if (changed[i] >= counts[i] * 0.2) {
          if (!cell) {
            cell = { last: now, times: [now] };
            this.cells.set(i, cell);
          } else if (cell.ready) {
            cell.times = [...cell.times.slice(-2), now];
          }
          cell.last = now;
          cell.ready = false;
        } else if (cell && !changed[i] && now - cell.last >= separateMs) {
          cell.ready = true;
        }
      }
      if (cell?.times.length === 3 && now - cell.times[0] <= windowMs)
        recurring[i] = Math.max(0, 100 - Math.floor(Math.max(0, now - cell.last - 5000) / 125));
    }

    // Restored scores are a Buffer, whose slice() shares memory. Fill a
    // fresh map so later observations cannot change a pending or saved frame.
    const heat = new Uint8Array(size);
    let hot = 0,
      repeating = 0;
    for (let y = 0, p = 0; y < h; y++) {
      const row = Math.floor((y * rows) / h) * cols;
      for (let x = 0; x < w; x++, p++) {
        const cell = row + Math.floor((x * cols) / w);
        if (this.still[cell] >= separateMs) this.scores[p] = 0;
        heat[p] = Math.max(this.scores[p], recurring[cell]);
        if (heat[p] >= trusted) hot++;
        if (heat[p] > 20) repeating++;
      }
    }
    const coverage = hot / size;
    const mode = coverage >= 0.85 ? 'continuous' : hot ? 'dynamic' : 'normal';
    this.previous = { width, height, page, nav, grid, time: now };
    this.skip = false;
    image.heat = heat;
    image.motion = { mode, coverage };
    // One isolated change earns at most 20. This weaker signal can end a
    // cold wait early but must never grant permission to dispatch an input.
    image.repeating = repeating >= size * 0.08 && moving >= size * 0.08;
    return image;
  }
}
