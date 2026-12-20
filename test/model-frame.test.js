import { test } from 'node:test';
import assert from 'node:assert/strict';
import pngjs from 'pngjs';
import sharp from 'sharp';
import { policy } from './visual-policy.js';
import { parse } from '../src/browser/dsl.js';
import { modelFrame, toViewport } from '../src/browser/model-frame.js';
import { downsample } from '../src/browser/resample.js';
import { referencePoints } from '../src/browser/cursor.js';
import { decodeWebp } from './support.js';

const original = { id: 7, width: 1458, height: 783 };
const small = { width: 1280, height: 687 };
const makeFrame = () => {
  const data = Buffer.alloc(original.width * original.height * 4, 255);
  for (let y = 0; y < original.height; y++)
    data.fill(0, y * original.width * 4, (y * original.width + 729) * 4);
  return { ...original, png: pngjs.PNG.sync.write({ ...original, data }) };
};

test('shrink the whole image only, retaining the native anchor and small image dimensions', async () => {
  const input = makeFrame();
  const f = await modelFrame(input);
  const check = await decodeWebp(f.webp);
  assert.deepEqual([f.width, f.height, f.id], [1280, 687, 7]);
  assert.deepEqual([check.width, check.height], [1280, 687]);
  assert.equal(check.data[639 * 4], 0);
  assert.equal(check.data[640 * 4], 255);
  assert.equal(pngjs.PNG.sync.read(input.png).width, 1458);
  const native = await modelFrame({
    ...small,
    png: pngjs.PNG.sync.write({ ...small, data: Buffer.alloc(small.width * small.height * 4, 255) }),
  });
  assert.equal(native.width, small.width);
  assert.equal(native.height, small.height);
});

test('four randomized coordinate references stay on the model grid and out of native input', async () => {
  const source = makeFrame();
  const clean = Buffer.from(source.png);
  const first = await modelFrame(source);
  const second = await modelFrame({ ...source, id: 98 });
  assert.equal(first.pointer, undefined);
  assert.deepEqual(first.webp, second.webp);
  assert.deepEqual(source.png, clean);
  const marked = await decodeWebp(first.webp);
  const pointer = [640, 343];
  const grid = downsample(pngjs.PNG.sync.read(clean), small.width, small.height);
  const points = referencePoints(grid, source.png, pointer);
  assert.equal(points.length, 4);
  assert.equal(new Set(points.map(([x, y]) => Number(x >= 640) + 2 * Number(y >= 343))).size, 4);
  assert.notDeepEqual(points, referencePoints(grid, Buffer.from('new image'), pointer));
  for (const [x, y] of points) {
    const pos = 4 * (y * first.width + x);
    const [r, g, b] = marked.data.subarray(pos, pos + 3);
    assert.ok(g - r > 60 && b - r > 60, 'cyan crosshair missing from compressed model input');
  }
  const actual = await modelFrame({ ...source, pointer: [729, 392] });
  assert.deepEqual(actual.pointer, [640, 344]);
  assert.deepEqual(source.png, clean);
});

test('reference placement prefers an empty area to a busy label', () => {
  const { width, height } = small;
  const image = { width, height, data: Buffer.alloc(width * height * 4) };
  const seed = Buffer.from('label');
  const tip = [640, 343];
  const [[x, y]] = referencePoints(image, seed, tip);
  for (let row = y - 8; row < y + 8; row++)
    for (let col = x + 13; col < x + 65; col += 2) image.data[(row * width + col) * 4] = 255;
  const [replacement] = referencePoints(image, seed, tip);
  assert.notDeepEqual(replacement, [x, y]);
});

test('reference labels fit inside small and odd-sized model images', () => {
  for (const [width, height] of [
    [320, 240],
    [1181, 783],
    [1280, 720],
  ]) {
    for (const pointer of [
      [0, 0],
      [width - 1, height - 1],
      [Math.floor(width / 4), Math.floor(height / 4)],
    ]) {
      const points = referencePoints(
        { width, height, data: Buffer.alloc(width * height * 4) },
        Buffer.from('screen'),
        pointer,
      );
      assert.equal(points.length, 4);
      for (const [x, y] of points) {
        assert.ok(x >= 8 && x + 12 + String(x + ',' + y).length * 12 + 12 <= width);
        assert.ok(y >= 12 && y + 12 <= height);
        assert.ok(Math.abs(y - pointer[1]) >= 35);
      }
    }
  }
});

test('bound and map all coordinates, never scale wheel delta or text', () => {
  const plan = parse(
    'click 640 344 || rightclick 0 0 || doubleclick 640 344 || hover 640 344 || drag 0 0 1279 686 || scroll 640 344 up 320 || type 640',
    small,
  );
  const mapped = toViewport(plan, small, original);
  assert.deepEqual(
    mapped.map((a) => a.args),
    [[729, 392], [0, 0], [729, 392], [729, 392], [0, 0, 1457, 782], [729, 392, 'up', 320], ['640']],
  );
  assert.deepEqual(plan[0].args, [640, 344]);
  assert.throws(() => parse('click 1280 4', small));
});
test('the live test recognizes managed colors without clicking a confirmed button again', async () => {
  async function decide(r, g, b) {
    const webp = await sharp({ create: { width: 65, height: 49, channels: 3, background: { r, g, b } } })
      .webp()
      .toBuffer();
    return (await policy({ frames: [{ webp }] })).text;
  }
  assert.equal(await decide(25, 68, 229), 'click 32 24');
  assert.equal(await decide(67, 152, 75), 'done Confirmed visually');
  assert.equal(await decide(240, 240, 240), 'idle');
});
