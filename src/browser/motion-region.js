import { differs, trusted } from './motion.js';

// Find the largest connected patch of repeatedly moving pixels in ONE
// frozen observation. Never use the pending scene change to draw its bounds.
function panel({ heat, w, h }) {
  const cols = Math.min(64, w),
    rows = Math.min(36, h);
  const active = new Uint8Array(cols * rows);
  for (let y = 0; y < rows; y++) {
    const top = Math.ceil((y * h) / rows),
      bottom = Math.ceil(((y + 1) * h) / rows);
    for (let x = 0; x < cols; x++) {
      const left = Math.ceil((x * w) / cols),
        right = Math.ceil(((x + 1) * w) / cols);
      let count = 0;
      for (let j = top; j < bottom; j++)
        for (let i = left; i < right; i++) count += heat[j * w + i] >= trusted;
      if (count >= (bottom - top) * (right - left) * 0.25) active[y * cols + x] = 1;
    }
  }

  // Four-way connectivity keeps separate widgets from enclosing a large
  // rectangle. Sparse outlines and nearly full-screen motion are ambiguous.
  let best;
  for (let start = 0; start < active.length; start++) {
    if (!active[start]) continue;
    let left = cols,
      right = 0,
      top = rows,
      bottom = 0;
    const queue = [];
    const visit = (index) => {
      if (!active[index]) return;
      active[index] = 0;
      queue.push(index);
    };
    visit(start);
    for (let i = 0; i < queue.length; i++) {
      const index = queue[i],
        x = index % cols,
        y = Math.floor(index / cols);
      left = Math.min(left, x);
      right = Math.max(right, x + 1);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y + 1);
      if (x) visit(index - 1);
      if (x + 1 < cols) visit(index + 1);
      if (y) visit(index - cols);
      if (y + 1 < rows) visit(index + cols);
    }
    const area = (right - left) * (bottom - top);
    if (area < cols * rows * 0.04 || area > cols * rows * 0.65 || queue.length < area * 0.5) continue;
    if (!best || queue.length > best.count) best = { left, right, top, bottom, count: queue.length };
  }
  return best;
}

// Only the overlap of two independently learned panels can explain a cut.
// Measure raw changes everywhere else, including unrelated hot spots.
export function regionOutside(a, b, diff, target) {
  if (diff.identity || !diff.coverage || diff.dynamicTarget || diff.near || diff.center) return;
  const first = panel(a),
    second = panel(b);
  if (!first || !second) return;
  for (const side of ['left', 'right', 'top', 'bottom']) if (Math.abs(first[side] - second[side]) > 1) return;
  const { w, h } = a;
  const dx = w / Math.min(w, 64),
    dy = h / Math.min(h, 36);
  const x0 = Math.ceil(Math.max(first.left, second.left) * dx);
  const x1 = Math.ceil(Math.min(first.right, second.right) * dx);
  const y0 = Math.ceil(Math.max(first.top, second.top) * dy);
  const y1 = Math.ceil(Math.min(first.bottom, second.bottom) * dy);
  if (target) {
    const [x, y] = target;
    if (
      x + 48 >= (x0 * a.width) / w &&
      x - 48 < (x1 * a.width) / w &&
      y + 48 >= (y0 * a.height) / h &&
      y - 48 < (y1 * a.height) / h
    )
      return;
  }
  // A small label outside the clip can change while the button stays put.
  // Reject even one concentrated patch on the existing 8 by 6 review grid.
  const tiles = new Uint32Array(48);
  let outside = 0,
    lost = 0;
  for (let y = 0, p = 0; y < h; y++) {
    const row = Math.floor((y * 6) / h) * 8;
    for (let x = 0; x < w; x++, p++) {
      if (x >= x0 && x < x1 && y >= y0 && y < y1) {
        if (a.heat[p] >= trusted && b.heat[p] < trusted) lost++;
      } else if (differs(a.grid, b.grid, p * 3)) {
        outside++;
        if (++tiles[row + Math.floor((x * 8) / w)] >= ((w * h) / 48) * 0.1) return;
      }
    }
  }
  // A formerly moving patch going still can be a dialog covering the video.
  const area = (x1 - x0) * (y1 - y0);
  const rate = outside / (w * h - area);
  if (lost <= area * 0.05 && rate < 0.005) return rate;
}
