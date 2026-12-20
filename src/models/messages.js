// Frame buffers are immutable. Reuse their inline encoding only while the
// observation is alive. File-backed requests never allocate base64 strings.
const inline = new WeakMap();
function dataURL(bytes) {
  if (!inline.has(bytes)) inline.set(bytes, 'data:image/webp;base64,' + bytes.toString('base64'));
  return inline.get(bytes);
}

function user(text, frames, current, responses) {
  const content = [];
  const add = (value) => content.push({ type: responses ? 'input_text' : 'text', text: value });
  if (text) add(text);
  if (!frames.length && !text) add('Historical images omitted.');
  for (const [i, frame] of frames.entries()) {
    const label =
      current && i === frames.length - 1
        ? 'Current image. Use these coordinates'
        : 'Earlier image for context';
    add(label + ' (' + frame.width + ' x ' + frame.height + ' pixels).');
    if (frame.fileId) content.push({ type: 'file', file_id: frame.fileId });
    else if (responses) content.push({ type: 'input_image', image_url: dataURL(frame.webp), detail: 'high' });
    else content.push({ type: 'image_url', image_url: { url: dataURL(frame.webp), detail: 'high' } });
  }
  return { role: 'user', content };
}

// Each image belongs to one complete turn. Measure only the small JSON
// envelope and the size of its payload. Serialize full-size images once.
function measure(message) {
  let payload = 0;
  const metadata = JSON.stringify(message, (key, value) => {
    if ((key === 'url' || key === 'image_url') && typeof value === 'string') {
      payload += value.length;
      return '';
    }
    return value;
  });
  return Buffer.byteLength(metadata) + payload;
}

export function requestBody(input, params, responses = false, budget = 45 * 1024 * 1024) {
  const { instructions, goal, text, frames = [], history = [] } = input;
  const messages = [];
  const body = responses ? { ...params, instructions, input: messages } : { ...params, messages };
  if (!responses) messages.push({ role: 'system', content: instructions });
  const first = messages.length;
  const describe = (turn, i) => [i === 0 ? 'Task: ' + goal : '', turn.text].filter(Boolean).join('\n');
  for (const [i, turn] of history.entries()) {
    messages.push(user(describe(turn, i), [], false, responses), { role: 'assistant', content: turn.reply });
  }
  messages.push(user(describe({ text }, history.length), frames, true, responses));
  let left = budget - measure(body);
  if (left < 0) throw Error('The current observation and text exceed the request size limit.');
  // Retain a contiguous suffix of complete image groups.
  for (let i = history.length - 1; i >= 0; i--) {
    const turn = history[i];
    if (!turn.frames.length) continue;
    const slot = first + i * 2;
    const message = user(describe(turn, i), turn.frames, false, responses);
    left -= measure(message) - Buffer.byteLength(JSON.stringify(messages[slot]));
    if (left < 0) break;
    messages[slot] = message;
  }
  return body;
}

export function encode(...args) {
  return JSON.stringify(requestBody(...args));
}
