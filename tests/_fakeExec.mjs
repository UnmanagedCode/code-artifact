// cc's `/api/exec` for tests and the browser harness: it really runs `argv` on this machine, whatever System the body names.
import { execFile } from 'node:child_process';

/** Answers `{status, body}` in the shape of cc's route, `maxOutputBytes` and base64 included. */
export function runExec(body) {
  const [command, ...args] = body.argv;
  return new Promise((resolve) => {
    execFile(command, args, { cwd: body.cwd, encoding: 'buffer', maxBuffer: body.maxOutputBytes, timeout: body.timeoutMs }, (err, stdout, stderr) => {
      if (err?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        return resolve({ status: 422, body: { error: `output exceeded the ${body.maxOutputBytes}-byte limit`, code: 'EXEC_OUTPUT_TOO_LARGE' } });
      }
      const encode = (bytes) => bytes.toString(body.encoding === 'base64' ? 'base64' : 'utf8');
      return resolve({ status: 200, body: { exitCode: err ? err.code : 0, stdout: encode(stdout), stderr: encode(stderr), encoding: body.encoding } });
    });
  });
}
