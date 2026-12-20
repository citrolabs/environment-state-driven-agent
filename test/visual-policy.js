import sharp from 'sharp';
// Select the center of the colored area, in model pixels. Do not give the
// policy a CSS locator, a known coordinate or the server's submission count.
export async function policy({ frames }) {
  const { data, info } = await sharp(frames.at(-1).webp)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let blue = 0,
    green = 0,
    x = 0,
    y = 0;
  for (let i = 0; i < data.length; i += 3) {
    const r = data[i],
      g = data[i + 1],
      b = data[i + 2];
    // Compare channels relatively to tolerate browser color management.
    if (g - r > 55 && g - b > 55) green++;
    if (b - g > 95 && b - r > 100) {
      blue++;
      x += (i / 3) % info.width;
      y += Math.floor(i / 3 / info.width);
    }
  }
  if (green > 500) return { text: 'done Confirmed visually' };
  if (blue > 500) return { text: 'click ' + Math.round(x / blue) + ' ' + Math.round(y / blue) };
  return { text: 'wait 250' };
}
