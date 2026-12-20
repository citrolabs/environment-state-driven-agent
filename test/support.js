import { frame } from '../src/browser/vision.js';
import pngjs from 'pngjs';
import sharp from 'sharp';

// Use a real PNG even in protocol tests: every observation is annotated.
// Eight monochrome blocks survive lossy encoding, unlike a one-pixel ID.
export function screenshot(id, width = 320, height = 240) {
  const data = Buffer.alloc(width * height * 4, 255);
  for (let y = 0; y < Math.min(height, 8); y++)
    for (let x = 0; x < Math.min(width, 64); x++)
      if (id & (1 << (x >> 3))) data.fill(0, (width * y + x) * 4, (width * y + x) * 4 + 3);
  return { id, width, height, png: pngjs.PNG.sync.write({ width, height, data }) };
}

export async function decodeWebp(webp) {
  const { data, info } = await sharp(webp).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data };
}

// Real RGBA frames, deterministic screen sequence and monotonic virtual time.
export function image(color = 0, rect) {
  const width = 320,
    height = 240,
    data = Buffer.alloc(width * height * 4, color);
  if (rect) {
    const [x, y, w, h] = rect;
    for (let j = y; j < y + h; j++) data.fill(255, (j * width + x) * 4, (j * width + x + w) * 4);
  }
  return frame({ width, height, data });
}

export function robot(frames, latency = 0) {
  let time = 0;
  return {
    now: () => time,
    sleep: async (ms) => {
      time += ms;
    },
    check() {},
    count: 0,
    inputs: [],
    events: [],
    async capture() {
      const at = time;
      time += latency;
      return { ...frames[this.count++ % frames.length], at, id: this.count };
    },
    record(e) {
      this.events.push(e);
    },
    async send(action) {
      this.inputs.push(action.op);
    },
  };
}
