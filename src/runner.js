// Executes planned snippets: temp working dir, clean env, timeout with
// process-tree kill, then the assertion engine. Results follow SPEC §6:
//   status: pass | fail | error | skipped

import path from 'node:path';
import { cleanEnv } from './exec.js';
import { checkExpectations } from './assert.js';
import { toBashPath } from './adapters.js';

function baseResult(snippet) {
  return {
    id: snippet.id,
    path: snippet.path,
    line: snippet.line,
    lang: snippet.lang,
    status: 'pass',
    exitCode: null,
    stdout: '',
    stderr: '',
    durationMs: 0,
    reason: null,
    assertion: null,
    failure: null,
    baselineKnown: snippet.baselineKnown === true,
  };
}

export async function runSnippet(snippet, ctx) {
  const result = baseResult(snippet);
  const started = ctx.now();

  if (!snippet.plan.run) {
    result.status = 'skipped';
    result.reason = snippet.plan.reason;
    result.durationMs = Math.max(0, ctx.now() - started);
    return result;
  }

  const meta = snippet.meta;
  const timeoutSec = meta.timeout ?? ctx.defaultTimeout ?? 30;
  const execution = snippet.plan.execution;

  const workdir = ctx.fs.mkdtempSync(path.join(ctx.tmpdir(), 'snipci-'));
  try {
    for (const file of execution.files) {
      ctx.fs.writeFileSync(path.join(workdir, file.name), file.content, 'utf8');
    }

    const fileArgs = new Set(execution.files.map((f) => f.name));
    // A POSIX shell on Windows cannot open `C:\...` paths: WSL bash needs
    // /mnt/c/..., Git Bash /c/.... Translate file arguments for bash only.
    const isWinBash = ctx.platform === 'win32' && /[\\/]bash(?:\.exe)?$/i.test(execution.command);
    const args = execution.args.map((a) => {
      if (!fileArgs.has(a)) return a;
      const abs = path.join(workdir, a);
      return isWinBash ? toBashPath(abs, execution.command) : abs;
    });

    let cwd = workdir;
    if (meta.cwd) {
      cwd = path.resolve(ctx.root, meta.cwd);
      // Directives reject `..` lexically, but resolve again here: a path like
      // `C:relative` on Windows or a hand-built snippet can still land outside
      // the checkout. Never run a snippet in an arbitrary directory.
      const rel = path.relative(ctx.root, cwd);
      if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
        result.status = 'error';
        result.failure = { phase: 'sandbox', message: `cwd escapes the repository root: ${meta.cwd}` };
        result.durationMs = Math.max(0, ctx.now() - started);
        return result;
      }
      if (!ctx.fs.existsSync(cwd)) {
        result.status = 'error';
        result.failure = { phase: 'sandbox', message: `cwd not found: ${meta.cwd}` };
        result.durationMs = Math.max(0, ctx.now() - started);
        return result;
      }
    }

    const execResult = await ctx.exec(execution.command, args, {
      cwd,
      env: cleanEnv(ctx.env),
      timeoutMs: timeoutSec * 1000,
    });

    result.exitCode = execResult.exitCode;
    result.stdout = execResult.stdout;
    result.stderr = execResult.stderr;

    if (execResult.spawnError) {
      result.status = 'error';
      result.failure = { phase: 'sandbox', message: `failed to start: ${execResult.stderr || execResult.spawnError.message}` };
    } else if (execResult.timedOut) {
      result.status = 'error';
      result.failure = { phase: 'runtime', message: `timeout after ${timeoutSec}s (process tree killed)` };
    } else {
      const assertion = checkExpectations(meta, execResult);
      if (assertion) {
        result.status = 'fail';
        result.assertion = assertion;
      } else {
        result.status = 'pass';
      }
    }
  } catch (err) {
    // Unexpected internal error (fs, spawn wrapper, …): keep going, but let
    // the CLI print partial results and exit 3.
    result.status = 'error';
    result.failure = { phase: 'sandbox', message: err?.message ?? String(err) };
    result.internal = `${snippet.path}:${snippet.line}: ${err?.message ?? String(err)}`;
  } finally {
    try {
      ctx.fs.rmSync(workdir, { recursive: true, force: true });
    } catch {
      // temp cleanup is best-effort
    }
  }

  result.durationMs = Math.max(0, ctx.now() - started);
  return result;
}

/**
 * Run all planned snippets. `ctx.jobs` (default 1) controls the size of the
 * worker pool; results always come back in snippet order so reports are
 * identical to a sequential run (durations aside). Unexpected per-snippet
 * exceptions become error results and are collected in `internal` so the CLI
 * can print partial results and exit 3.
 */
export async function runAll(snippets, ctx) {
  const jobs = Math.max(1, Math.floor(ctx.jobs || 1));
  const results = new Array(snippets.length);
  const internalByIndex = [];
  let next = 0;
  let failed = false;

  async function worker() {
    for (;;) {
      // --fail-fast: stop scheduling new snippets once one has failed CI.
      // Snippets already in flight finish; the rest are reported as skipped.
      if (ctx.failFast && failed) return;
      const i = next++;
      if (i >= snippets.length) return;
      const snippet = snippets[i];
      let result;
      try {
        result = await runSnippet(snippet, ctx);
      } catch (err) {
        // Defensive: runSnippet reports its own errors, but never lose a snippet.
        result = baseResult(snippet);
        result.status = 'error';
        result.failure = { phase: 'sandbox', message: err?.message ?? String(err) };
        result.internal = `${snippet.path}:${snippet.line}: ${err?.message ?? String(err)}`;
      }
      if (result.internal) internalByIndex.push([i, result.internal]);
      if ((result.status === 'fail' || result.status === 'error') && !result.baselineKnown) failed = true;
      results[i] = result;
    }
  }

  const pool = [];
  for (let w = 0; w < Math.min(jobs, Math.max(1, snippets.length)); w++) pool.push(worker());
  await Promise.all(pool);

  // Fill snippets that never ran because of --fail-fast: a missing entry would
  // read as a hole in the report, so they are honest skips with a reason.
  let stoppedEarly = false;
  for (let i = 0; i < snippets.length; i++) {
    if (results[i] !== undefined) continue;
    stoppedEarly = true;
    const skipped = baseResult(snippets[i]);
    skipped.status = 'skipped';
    skipped.reason = 'fail-fast';
    results[i] = skipped;
  }

  // Parallel workers finish out of order; report internals in snippet order so
  // even stderr stays byte-identical to a sequential run.
  internalByIndex.sort((a, b) => a[0] - b[0]);
  return { results, internal: internalByIndex.map(([, msg]) => msg), stoppedEarly };
}
