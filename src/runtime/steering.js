import { once } from 'node:events';
import { existsSync, lstatSync, unlinkSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { join } from 'node:path';
import { sessionRoot } from './session.js';

const maxBytes = 64 * 1024;
const offline = 'No running session accepts updates at this location.';

// Keep control messages inside the private session directory. Refuse paths
// that the OS might truncate to a different socket or expose to another user.
function endpoint(dir) {
  const path = join(dir, '.live');
  if (process.platform === 'win32' || Buffer.byteLength(path) > 103 || !existsSync(dir)) return;
  const info = lstatSync(dir);
  if (info.isDirectory() && info.uid === process.getuid() && !(info.mode & 0o077)) return path;
}

// Only the lock holder starts a listener. One connection carries one JSON
// message and receives an acknowledgement after the live controller accepts it.
export async function listenForUpdates(dir, send) {
  const path = endpoint(dir);
  if (!path) return;
  if (existsSync(path)) {
    if (!lstatSync(path).isSocket()) return;
    unlinkSync(path);
  }
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    let data = '';
    socket.unref();
    socket.setTimeout(3000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      data += chunk;
      if (Buffer.byteLength(data) > maxBytes) socket.destroy();
    });
    socket.on('end', () => {
      let update;
      try {
        update = JSON.parse(data);
      } catch {
        return socket.destroy();
      }
      const ok = typeof update?.replace === 'boolean' && send(update.text, { replace: update.replace });
      socket.end(ok ? 'ok' : 'closed');
    });
  });
  server.listen(path);
  await once(server, 'listening');
  return () => server.close();
}

export async function sendMessage(id, text, { directory, replace = false } = {}) {
  if (!/^[a-f0-9]{16}$/.test(id)) throw Error('Invalid session ID.');
  if (typeof text !== 'string' || !text.trim() || typeof replace !== 'boolean')
    throw Error('Provide a nonempty message.');
  const data = JSON.stringify({ text, replace });
  if (Buffer.byteLength(data) > maxBytes) throw Error('Message exceeds the 64 KiB limit.');
  const path = endpoint(join(sessionRoot(directory), id));
  if (!path) throw Error(offline);
  const socket = createConnection(path);
  socket.setTimeout(3000, () => socket.destroy());
  try {
    socket.end(data);
    let reply = '';
    for await (const chunk of socket) reply += chunk;
    if (reply !== 'ok') throw Error(offline);
  } catch {
    throw Error(offline);
  } finally {
    socket.destroy();
  }
}
