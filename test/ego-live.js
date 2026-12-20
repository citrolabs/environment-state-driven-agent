// Opt-in integration check. A local visual policy reads the exact WebP bytes
// normally sent to the model. No external service or credential is needed.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { policy } from './visual-policy.js';
import { runBrowser } from '../src/index.js';

const root = mkdtempSync(join(tmpdir(), 'esda-browser-'));
let clicks = 0;
const server = createServer((request, response) => {
  if (request.url === '/confirm' && request.method === 'POST') clicks++;
  const done = request.url === '/confirm';
  response.setHeader('Content-Type', 'text/html');
  response.end(`<!doctype html><html lang="en"><title>ESDA local test</title>
  <style>body{margin:5%;color:#132738;background:#fafafa;font:18px system-ui}button{border:0;background:${done ? '#009940' : '#0044ee'};color:white;padding:36px 72px;font:inherit}</style>
  <h1>Local browser check</h1>
  <form action="/confirm" method="post"><button ${done ? 'disabled' : ''}>${done ? 'Confirmed' : 'Confirm once'}</button></form></html>`);
});

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const result = await runBrowser({
    directory: root,
    goal: 'Confirm once.',
    url: 'http://127.0.0.1:' + server.address().port,
    rounds: 6,
    model: policy,
    replay: true,
    onEvent(e) {
      if (e.op === 'execute') console.log(e.round, e.steps, e.status);
    },
  });
  assert.equal(result.status, 'done');
  assert.equal(clicks, 1);
  assert.equal(result.inputs, 1);
  console.log('Verified one submission from screenshot pixels. Browser task finished.');
  rmSync(root, { recursive: true, force: true });
} finally {
  server.close();
}
