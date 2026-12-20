import { test } from 'node:test';
import assert from 'node:assert/strict';
import pngjs from 'pngjs';
import sharp from 'sharp';
import { policy } from './visual-policy.js';
import { parse } from '../src/browser/dsl.js';
import { modelFrame, toViewport } from '../src/browser/model-frame.js';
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
  assert.equal(await decide(240, 240, 240), 'wait 250');
});
