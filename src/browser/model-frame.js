import { downsample } from './resample.js';
import pngjs from 'pngjs';
import sharp from 'sharp';
import { points } from './dsl.js';
import { drawCursor, referencePoints } from './cursor.js';

const maxWidth = 1280;

// Both inference and offline previews use the same grid. Decode a private
// copy so neither the cursor nor lossy compression can affect the guard.
function markedPixels(source) {
  const [x, y] = source.pointer ?? [];
  const known =
    Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < source.width && y < source.height;
  const pixels = pngjs.PNG.sync.read(source.png);
  if (pixels.width !== source.width || pixels.height !== source.height)
    throw Error('Screenshot dimensions do not match the recorded viewport.');
  const width = Math.min(maxWidth, source.width);
  const height = Math.max(1, Math.round((source.height * width) / source.width));
  const copy = downsample(pixels, width, height);
  const pointer = known ? [mapAxis(x, source.width, width), mapAxis(y, source.height, height)] : undefined;
  // Choose the reference on the final pixel grid. The center is visual only:
  // never propagate it as an input location, focus hint or idle reference.
  const tip = pointer ?? [Math.floor(width / 2), Math.floor(height / 2)];
  drawCursor(copy, tip, referencePoints(copy, source.png, tip));
  return { id: source.id, width, height, pointer, data: copy.data };
}

// Encode directly from the final RGBA grid. Keep only the compressed bytes
// in history and reuse them for uploads, inline requests and replay.
export async function modelFrame(source) {
  const { data, ...frame } = markedPixels(source);
  const raw = { width: frame.width, height: frame.height, channels: 4 };
  const webp = await sharp(data, { raw }).webp({ quality: 90, effort: 2 }).toBuffer();
  return { ...frame, webp };
}

function mapAxis(value, from, to) {
  return Math.min(to - 1, Math.round((value * to) / from));
}

// The DSL was already validated against the last model image. Account for
// integer height rounding independently. Scroll distances remain CSS pixels.
export function toViewport(plan, image, source) {
  if (image.width === source.width && image.height === source.height) return plan;
  return plan.map((action) => {
    const count = points(action).length;
    if (!count) return action;
    const args = [...action.args];
    for (let i = 0; i < count * 2; i += 2) {
      args[i] = mapAxis(args[i], image.width, source.width);
      args[i + 1] = mapAxis(args[i + 1], image.height, source.height);
    }
    return { ...action, args };
  });
}
