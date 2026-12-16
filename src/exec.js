// Process execution: spawn (shell:false), clean env, timeout with
// process-tree kill, and 64 KB output truncation (SPEC §13).
// The exec runner is injectable so tests can substitute fakes.

import { spawn } from 'node:child_process';

export const OUTPUT_LIMIT = 64 * 1024;
export const TRUNCATION_MARKER = '\n… [snipci: output truncated at 64KB]';

// SPEC §7: no host env passthrough except an allowlist.
export const ENV_ALLOWLIST = ['PATH', 'SYSTEMROOT', 'TEMP', 'LANG'];

export function pickEnv(env, key) {
  if (env == null) return undefined;
  if (Object.prototype.hasOwnProperty.call(env, key)) return env[key];
  const lower = key.toLowerCase();
  for (const k of Object.keys(env)) {
    if (k.toLowerCase() === lower) return env[k];
  }
  return undefined;
}

export function cleanEnv(env) {
  const out = {};
  for (const key of ENV_ALLOWLIST) {
    const value = pickEnv(env, key);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** Resolve a command via PATH (hand-rolled; no `which`/`where` subprocess). */
export function makeWhich(env, platform, fs, pathMod) {
  return function which(name) {
    const pathVar = pickEnv(env, 'PATH');
    if (!pathVar) return null;
    const dirs = pathVar.split(pathMod.delimiter).filter(Boolean);
    const exts = platform === 'win32' ? ['', '.exe'] : [''];
    for (const dir of dirs) {
      for (const ext of exts) {
        const candidate = pathMod.join(dir, name + ext);
        try {
          if (fs.statSync(candidate).isFile()) return candidate;
        } catch {
          // keep looking
        }
      }
    }
    return null;
  };
}

export function killTree(pid, { platform, spawnImpl = spawn } = {}) {
  if (pid == null) return;
  if (platform === 'win32') {
    try {
      spawnImpl('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        shell: false,
        windowsHide: true,
      });
    } catch {
      // best effort
    }
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL'); // detached → own process group
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // already gone
    }
  }
}

// Chunks are buffered as RAW BYTES and decoded exactly once, in finish().
// Decoding per chunk corrupts multibyte UTF-8 sequences that straddle a
// pipe-chunk boundary into U+FFFD at OS-scheduling-dependent split points,
// which would make snippet output (and expect= comparisons, failure diffs)
// nondeterministic across runs.
function appendCapped(store, chunk) {
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  store.bytes += buf.length;
  if (store.bytes > OUTPUT_LIMIT) store.truncated = true;
  if (store.keptBytes >= OUTPUT_LIMIT) return;
  const take = Math.min(buf.length, OUTPUT_LIMIT - store.keptBytes);
  store.chunks.push(buf.subarray(0, take));
  store.keptBytes += take;
}

function finish(store) {
  const text = Buffer.concat(store.chunks, store.keptBytes).toString('utf8');
  return store.truncated ? text + TRUNCATION_MARKER : text;
}

function newStore() {
  return { chunks: [], bytes: 0, keptBytes: 0, truncated: false };
}

/**
 * Create an exec runner. Returns:
 *   Promise<{ exitCode, stdout, stderr, timedOut, spawnError }>
 * `spawnError` is set when the process could not be started at all.
 */
export function createExec({ spawnImpl = spawn, platform = process.platform } = {}) {
  return function exec(file, args, { cwd, env, timeoutMs = 0 } = {}) {
    return new Promise((resolve) => {
      let child;
      const out = newStore();
      const err = newStore();

      try {
        child = spawnImpl(file, args, {
          cwd,
          env,
          shell: false,
          windowsHide: true,
          detached: platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (spawnErr) {
        resolve({ exitCode: null, stdout: '', stderr: String(spawnErr.message ?? spawnErr), timedOut: false, spawnError: spawnErr });
        return;
      }

      let timedOut = false;
      let settled = false;

      const timer = timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            killTree(child.pid, { platform, spawnImpl });
            // taskkill handles descendants, but it returns asynchronously.
            // Terminate the direct child immediately so its open pipe handles
            // cannot keep the caller waiting for the child timer to elapse.
            if (platform === 'win32') {
              try { child.kill('SIGKILL'); } catch { /* already exited */ }
            }
            // A grandchild can hold the stdio pipes open after the tree is
            // signalled; 'close' may never arrive. Release the caller after a
            // bounded grace period instead of hanging forever.
            setTimeout(() => { if (timedOut && !settled) done(null); }, 8000).unref?.();
          }, timeoutMs)
        : null;

      const done = (exitCode) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve({
          exitCode,
          stdout: finish(out),
          stderr: finish(err),
          timedOut,
          spawnError: null,
        });
      };

      if (child.stdout) {
        child.stdout.on('data', (chunk) => appendCapped(out, chunk));
        child.stderr.on('data', (chunk) => appendCapped(err, chunk));
      }

      child.on('error', (spawnErr) => {
        if (timer) clearTimeout(timer);
        settled = true;
        resolve({ exitCode: null, stdout: finish(out), stderr: String(spawnErr.message ?? spawnErr), timedOut, spawnError: spawnErr });
      });
      child.on('close', (code, signal) => {
        if (timedOut) {
          done(null);
          return;
        }
        done(code == null && signal != null ? 128 : code);
      });
    });
  };
}
