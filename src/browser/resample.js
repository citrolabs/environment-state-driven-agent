// Downsample in process, away from the browser compositor. Both reductions
// (device to CSS pixels and CSS to model pixels) share the same origin.
export function downsample(source, width, height) {
  if (source.width === width && source.height === height) return source;
  if (width > source.width || height > source.height) throw Error('Invalid upsampling');
  const data = Buffer.alloc(width * height * 4);
  const sx = source.width / width,
    sy = source.height / height;
  const stride = 4 * source.width;
  // Bilinear filtering samples pixel centers to keep small glyphs legible.
  const rgba = source.data;
  let out = 0;
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) * sy - 0.5;
    const top = Math.floor(v),
      fy = v - top;
    const offset = top * stride;
    const next = Math.min(top + 1, source.height - 1) * stride;
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) * sx - 0.5;
      const left = Math.floor(u),
        fx = u - left;
      const right = Math.min(left + 1, source.width - 1);
      for (let c = 0; c < 4; c++) {
        const a = 4 * left + c,
          b = 4 * right + c;
        const upper = rgba[offset + a] * (1 - fx) + rgba[offset + b] * fx;
        const lower = rgba[next + a] * (1 - fx) + rgba[next + b] * fx;
        data[out++] = Math.round(upper * (1 - fy) + lower * fy);
      }
    }
  }
  return { width, height, data };
}
