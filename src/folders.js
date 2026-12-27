/**
 * The local folder a shown page loads files from (`show_artifact`'s `dir`): checks it at the call and serves it afterwards.
 * Nothing is stored: the folder and the System it is on travel in the page's URL.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Refusal } from './refusal.js';
import { plain } from './http.js';

/** A remote file over this is a 413: cc buffers a command's whole output in memory. */
export const REMOTE_FILE_MAX = 32 * 1024 * 1024;
/** Remote reads that run at once; the rest wait. An SSH server allows only a few sessions per connection. */
export const REMOTE_READS = 4;
const REMOTE_TIMEOUT_MS = 60_000;
const LOCAL = 'local';

const CHECK = `[ -e "$1" ] || { echo missing; exit; }
[ -d "$1" ] && echo folder || echo file`;

// Prints the file `$2` of the folder `$1`, or exits 3 when it is missing, not a regular file or really outside the folder.
// `base` stays a variable: with `"\${root%/}"/*` inline, bash matches nothing when the root is `/`.
const READ = `cd "$1" 2>/dev/null || exit 3
root=$(pwd -P)
base=\${root%/}
file=$(realpath "./$2" 2>/dev/null) || exit 3
case $file in "$base"/*) ;; *) exit 3 ;; esac
[ -f "$file" ] && [ -r "$file" ] || exit 3
exec cat "$file"`;

// Permanent: saved chats keep addresses, so every address ever answered must still decode.
const encodeAddress = ({ system, remoteId }, dir) => Buffer.from(JSON.stringify([system, remoteId, dir])).toString('base64url');

function decodeAddress(address) {
  let value;
  try { value = JSON.parse(Buffer.from(address, 'base64url').toString()); } catch { return null; }
  if (!Array.isArray(value) || value.length !== 3) return null;
  const [system, remoteId, dir] = value;
  if (typeof system !== 'string' || (remoteId !== null && typeof remoteId !== 'string') || typeof dir !== 'string') return null;
  return { system, remoteId, dir };
}

const execBody = ({ system, remoteId }, script, ...args) => ({
  system, ...(remoteId === null ? {} : { remoteId }), cwd: '/', argv: ['sh', '-c', script, 'sh', ...args],
  encoding: 'base64', maxOutputBytes: REMOTE_FILE_MAX, timeoutMs: REMOTE_TIMEOUT_MS,
});

/** Runs at most `max` of the given tasks at once. */
function limiter(max) {
  let running = 0;
  const waiting = [];
  return async (task) => {
    if (running < max) running++;
    else await new Promise((resolve) => waiting.push(resolve)); // the finishing task hands its slot over
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next(); else running--;
    }
  };
}

export function createFolders({ cc }) {
  const remoteRead = limiter(REMOTE_READS);

  async function kindOf(place, dir) {
    if (place.system === LOCAL) {
      try {
        return (await fsp.stat(dir)).isDirectory() ? 'folder' : 'file';
      } catch (e) {
        if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return 'missing';
        if (e.code === 'EACCES' || e.code === 'EPERM') throw new Refusal('INVALID_ARGUMENT', `dir ${dir} cannot be read: permission denied`);
        throw e;
      }
    }
    const { status, body } = await cc.exec(execBody(place, CHECK, dir));
    if (status !== 200 || body.exitCode !== 0) {
      throw new Refusal('CC_UNREACHABLE', `cannot check dir ${dir} on system "${place.system}": ${body.error ?? `the check exited ${body.exitCode}`}`);
    }
    return Buffer.from(body.stdout, 'base64').toString().trim();
  }

  /** What a file answer shares: the plugin CSP goes, or becomes a sandbox when the browser does not say who asks. */
  function fileHeaders(res, file, sandboxed) {
    if (sandboxed) res.set('Content-Security-Policy', 'sandbox allow-scripts');
    else res.removeHeader('Content-Security-Policy');
    res.set('Cache-Control', 'no-cache');
    res.type(path.extname(file));
  }

  async function sendLocal(res, next, dir, file, sandboxed) {
    let real;
    try {
      const root = await fsp.realpath(dir);
      // Joined by hand: `path.join` would resolve `..` before the symlinks in front of it.
      real = await fsp.realpath(`${dir}/${file}`);
      if (!real.startsWith(root.endsWith(path.sep) ? root : root + path.sep) || !(await fsp.stat(real)).isFile()) return plain(res, 404, 'Not found');
      await fsp.access(real, fsp.constants.R_OK); // `sendFile` would answer an unreadable file with a 500
    } catch (e) {
      if (['ENOENT', 'ENOTDIR', 'ELOOP', 'ENAMETOOLONG', 'EACCES'].includes(e.code)) return plain(res, 404, 'Not found');
      throw e;
    }
    fileHeaders(res, file, sandboxed);
    return res.sendFile(real, { dotfiles: 'allow', cacheControl: false }, (err) => {
      if (err) next(err.status === 404 ? undefined : err);
    });
  }

  async function sendRemote(res, place, file, sandboxed) {
    // The client may have left while this read waited for its slot.
    if (res.destroyed) return;
    const gone = new AbortController();
    res.on('close', () => gone.abort()); // cc then kills the command; its plugin proxy does not pass on a browser that leaves
    let answer;
    try {
      answer = await cc.exec(execBody(place, READ, place.dir, file), gone.signal);
    } catch (e) {
      if (res.destroyed) return;
      console.error(`code-artifact: cannot read ${file} from ${place.dir} on system ${place.system}: ${e.message}`);
      return plain(res, 502);
    }
    if (res.destroyed) return;
    const { status, body } = answer;
    if (status === 200 && body.exitCode === 0) {
      fileHeaders(res, file, sandboxed);
      return res.send(Buffer.from(body.stdout, 'base64'));
    }
    if (status === 200 && body.exitCode === 3) return plain(res, 404, 'Not found');
    if (body.code === 'EXEC_OUTPUT_TOO_LARGE') return plain(res, 413);
    console.error(`code-artifact: cannot read ${file} from ${place.dir} on system ${place.system}: ${body.error ?? `the read exited ${body.exitCode}`}`);
    return plain(res, 502);
  }

  return {
    /** Checks `dir` where the caller's commands run and answers the address its page is served under. */
    async open(dir, caller) {
      const place = await cc.placement(caller.project);
      const local = place.system === LOCAL;
      const where = local ? '' : ` on system "${place.system}", where this session's commands run`;
      if (!(local ? path : path.posix).isAbsolute(dir)) throw new Refusal('PATH_NOT_ABSOLUTE', `dir must be absolute: ${dir}${where}`);
      const kind = await kindOf(place, dir);
      if (kind === 'missing') throw new Refusal('PATH_NOT_FOUND', `dir ${dir} does not exist${where}`);
      if (kind !== 'folder') throw new Refusal('INVALID_ARGUMENT', `dir ${dir} is not a folder${where}`);
      return encodeAddress(place, dir);
    },

    /** Answers `file`, a decoded path below the folder of `address`. */
    async send(req, res, next, address, file) {
      const place = decodeAddress(address);
      if (!place || file.includes('\0')) return plain(res, 404, 'Not found');
      // The one boundary: another website must not open a file from disk on cc's origin. Browsers send no `Sec-Fetch-Site`
      // over plain HTTP to another machine, so its absence is served, sandboxed.
      res.vary('Sec-Fetch-Site');
      const site = req.get('Sec-Fetch-Site');
      if (site === 'cross-site' || site === 'same-site') return plain(res, 403);
      const sandboxed = site !== 'same-origin';
      if (place.system === LOCAL) return sendLocal(res, next, place.dir, file, sandboxed);
      return remoteRead(() => sendRemote(res, place, file, sandboxed));
    },
  };
}
