import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';

// Check the index as well as the files npm would read from disk. Never print
// a match, file contents or a path that might itself contain private data.
class ReleaseError extends Error {}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const paths = (...args) =>
  git(...args, '-z')
    .split('\0')
    .filter(Boolean);
const privateFile =
  /(^|\/)(\.env(\..*)?|\.esda|config(\..+)?\.local\.json|resume|replay|[^/]+\.replay)(\/|$)|\.(jsonl|log|webp|png|jpe?g|pem|key|tgz|zip)$/i;
const credential =
  /\b(?:sk-|gh[pousr]_|github_pat_)[\w-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|"apiKey"\s*:\s*"[^"]+"/;
const personalPath = /(?:\/Users\/|\/home\/|[A-Z]:\\+Users\\+)[\w.-]+/i;

function inspect(text) {
  if (credential.test(text)) throw new ReleaseError('Possible credential.');
  if (personalPath.test(text)) throw new ReleaseError('Possible personal path.');
}

function check(files) {
  const tracked = new Set(paths('ls-files', '--cached'));
  if (!files?.length || !tracked.size) throw new ReleaseError('Missing package or index.');
  for (const { path } of files) {
    if (!tracked.has(path)) throw new ReleaseError('Untracked file in the npm package.');
  }
  const modified = new Set(paths('diff', '--name-only'));
  const deleted = new Set(paths('ls-files', '--deleted'));
  for (const path of tracked) {
    if (privateFile.test(path)) throw new ReleaseError('Private file or local artifact.');
    if (modified.has(path)) inspect(git('show', ':' + path));
    // A pending deletion still has an indexed copy, but no file to read on disk.
    if (deleted.has(path) && !files.some((file) => file.path === path)) continue;
    if (!lstatSync(path).isFile()) throw new ReleaseError('Unexpected file type.');
    inspect(readFileSync(path, 'utf8'));
  }
  console.log('Checked ' + tracked.size + ' tracked files and ' + files.length + ' package files.');
}

try {
  const [pack] = JSON.parse(readFileSync(0, 'utf8'));
  check(pack.files);
} catch (error) {
  const reason = error instanceof ReleaseError ? error.message : 'Cannot inspect Git or npm data.';
  console.error('Release check failed. ' + reason);
  process.exitCode = 1;
}
