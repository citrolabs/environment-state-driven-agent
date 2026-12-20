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
  white = [255, 255, 255, 255],
  ink = [49, 13, 45, 255];

// Prefer the least textured of the four nearby locations. Horizontal
// changes in RGB are a cheap proxy for text and small controls.
function placement({ data, width, height }, x, y, w, h) {
  let best;
  for (const sy of [1, -1])
    for (const sx of [1, -1]) {
      const left = sx > 0 ? x + 17 : x - w - 16;
      const top = sy > 0 ? y + 17 : y - h - 16;
      if (left < 0 || top < 0 || left + w > width || top + h > height) continue;
      let score = 0;
      for (let row = top; row < top + h; row++)
        for (let col = left + 1; col < left + w; col++) {
          const index = 4 * (row * width + col);
          for (let c = index; c < index + 3; c++) score += Math.abs(data[c] - data[c - 4]);
        }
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

// Mirror the arrow towards the label, keeping its tip fixed. Render the
// numbers left to right regardless of the selected quadrant.
export function drawCursor(image, [x, y]) {
  const { width, height, data } = image;
  const label = x + ',' + y;
  const w = label.length * 12 + 12,
    h = 24;
  const { left, top, sx, sy } = placement(image, x, y, w, h);
  const put = (px, py, color) => {
    if (px >= 0 && py >= 0 && px < width && py < height) data.set(color, 4 * (py * width + px));
  };
  if (width >= w && height >= h) {
    for (let row = 0; row < h; row++)
      for (let col = 0; col < w; col++) {
        const edge = Math.min(row, col, w - 1 - col, h - 1 - row);
        put(left + col, top + row, edge < 2 ? pink : ink);
      }
    for (const [index, char] of [...label].entries()) {
      const rows = glyphs[char];
      for (let row = 0; row < 14; row++)
        for (let col = 0; col < 10; col++) {
          if (rows[row >> 1] & (16 >> (col >> 1))) put(left + 7 + index * 12 + col, top + 5 + row, white);
        }
    }
  }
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
