import { createHash } from 'node:crypto';

// Draw on the decoded model copy, never the browser surface or guard image.
// Fixed-size glyphs keep coordinate labels identical on every host.
const glyphs = {
  0: [14, 17, 17, 17, 17, 17, 14],
  1: [4, 12, 4, 4, 4, 4, 14],
  2: [14, 17, 1, 2, 4, 8, 31],
  3: [30, 1, 1, 14, 1, 1, 30],
  4: [2, 6, 10, 18, 31, 2, 2],
  5: [31, 16, 16, 30, 1, 1, 30],
  6: [14, 16, 16, 30, 17, 17, 14],
  7: [31, 1, 2, 4, 8, 8, 8],
  8: [14, 17, 17, 14, 17, 17, 14],
  9: [14, 17, 17, 15, 1, 1, 14],
  ',': [0, 0, 0, 0, 0, 4, 8],
};
const pink = [236, 13, 103, 255],
  cyan = [0, 222, 246, 255],
  white = [255, 255, 255, 255],
  ink = [49, 13, 45, 255];

// Horizontal RGB changes are a cheap proxy for text and small controls.
function texture({ data, width }, left, top, w, h) {
  let score = 0;
  for (let row = top; row < top + h; row++)
    for (let col = left + 1; col < left + w; col++) {
      const index = 4 * (row * width + col);
      for (let c = index; c < index + 3; c++) score += Math.abs(data[c] - data[c - 4]);
    }
  return score;
}

function placement(image, x, y, w, h) {
  const { width, height } = image;
  let best;
  for (const sy of [1, -1])
    for (const sx of [1, -1]) {
      const left = sx > 0 ? x + 17 : x - w - 16;
      const top = sy > 0 ? y + 17 : y - h - 16;
      if (left < 0 || top < 0 || left + w > width || top + h > height) continue;
      const score = texture(image, left, top, w, h);
      if (!best || score < best.score) best = { left, top, sx, sy, score };
    }
  // Very small viewports may require the label to overlap the arrow.
  return (
    best ?? {
      left: Math.max(0, width - w),
      top: Math.max(0, height - h),
      sx: x < width / 2 ? 1 : -1,
      sy: y < height / 2 ? 1 : -1,
    }
  );
}

// One random reference per quadrant. Seed from the unmarked image so two
// identical captures still share a single upload, even with different IDs.
export function referencePoints(image, seed, [, cursorY]) {
  const { width, height } = image;
  const bytes = createHash('sha256').update(seed).digest();
  const w = Math.floor(width / 2),
    h = Math.floor(height / 2);
  const span = (String(width - 1).length + String(height - 1).length + 2) * 12 + 24;
  return Array.from({ length: 4 }, (_, i) => {
    const left = (i % 2) * w,
      top = Math.floor(i / 2) * h;
    if (w < span + 4 || h < 28) return [left + Math.floor(w / 2), top + Math.floor(h / 2)];
    let best;
    // Try up to four positions, stopping at the first empty patch.
    for (let j = i * 8; j < i * 8 + 8; j += 2) {
      const x = left + 12 + Math.floor((0.1 + bytes[j] / 320) * (w - span - 4));
      let y = top + 14 + Math.floor((0.1 + bytes[j + 1] / 320) * (h - 28));
      if (Math.abs(y - cursorY) < 54) {
        // Reserve the cursor label's row. Fall back to the far edge on narrow views.
        if (best || j < i * 8 + 6) continue;
        y = top + (cursorY > top + h / 2 ? 14 : h - 14);
      }
      const score = texture(image, x - 10, y - 12, span, 24);
      if (!best || score < best.score) best = { point: [x, y], score };
      if (!score) break;
    }
    return best.point;
  });
}

function paintLabel(put, label, left, top, color) {
  const w = label.length * 12 + 12;
  for (let row = 0; row < 24; row++)
    for (let col = 0; col < w; col++) {
      const edge = Math.min(row, col, w - 1 - col, 23 - row);
      put(left + col, top + row, edge < 2 ? color : ink);
    }
  for (const [index, char] of [...label].entries()) {
    const rows = glyphs[char];
    for (let row = 0; row < 14; row++)
      for (let col = 0; col < 10; col++) {
        if (rows[row >> 1] & (16 >> (col >> 1))) put(left + 7 + index * 12 + col, top + 5 + row, white);
      }
  }
}

// Draw the pointer last so its tip always wins on very small images.
export function drawCursor(image, [x, y], references) {
  const { width, height, data } = image;
  const label = x + ',' + y;
  const w = label.length * 12 + 12,
    h = 24;
  const { left, top, sx, sy } = placement(image, x, y, w, h);
  const put = (px, py, color) => {
    if (px >= 0 && py >= 0 && px < width && py < height) data.set(color, 4 * (py * width + px));
  };
  for (const [cx, cy] of references) {
    const text = cx + ',' + cy;
    const right = cx < Math.floor(width / 2) ? Math.floor(width / 2) : width;
    if (cx + 24 + text.length * 12 <= right && height >= 56) paintLabel(put, text, cx + 12, cy - 12, cyan);
    for (const [radius, color] of [
      [3, ink],
      [2, white],
      [1, cyan],
    ])
      for (let i = -6 - radius; i <= 6 + radius; i++)
        for (let j = -radius; j <= radius; j++) {
          put(cx + i, cy + j, color);
          put(cx + j, cy + i, color);
        }
  }
  if (width >= w && height >= h) paintLabel(put, label, left, top, pink);
  // The first pink pixel is the hotspot in every orientation.
  const arrow = [
    '#',
    '##',
    '###',
    '####',
    '#####',
    '######',
    '#######',
    '########',
    '#########',
    '##########',
    '###########',
    '############',
    '#############',
    '########',
    '###  ####',
    '##   ####',
    '#     ####',
    '      ####',
    '       ####',
    '       ####',
    '        ##',
  ];
  // Paint from the outside in. The two 1px outlines contrast with each
  // other even when the page matches the fill or one of the outlines.
  for (const [border, color] of [
    [2, ink],
    [1, white],
    [0, pink],
  ]) {
    for (const [row, line] of arrow.entries())
      for (let col = 0; col < line.length; col++) {
        if (line[col] !== '#') continue;
        for (let a = -border; a <= border; a++)
          for (let b = -border; b <= border; b++) put(x + sx * col + a, y + sy * row + b, color);
      }
  }
}
