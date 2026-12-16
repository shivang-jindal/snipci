// cwd= is confined to the repository root: rejected at parse time and
// re-checked by the runner after resolution.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseDirectiveText } from '../src/directives.js';
import { runSnippet } from '../src/runner.js';

test('cwd must be relative and stay inside the repo root', () => {
  assert.deepEqual(parseDirectiveText('cwd=docs'), { cwd: 'docs' });
  assert.deepEqual(parseDirectiveText('cwd=docs/../src'), { cwd: 'docs/../src' }); // resolves to src
  assert.throws(
    () => parseDirectiveText('cwd=/etc', { file: 'a.md', line: 1 }),
    /must be relative to the repository root/,
  );
  for (const bad of ['..', '../outside', 'docs/../../outside', 'a/b/../../../x']) {
    assert.throws(
      () => parseDirectiveText(`cwd=${bad}`, { file: 'a.md', line: 2 }),
      /must stay inside the repository root/,
      bad,
    );
  }
});

function snippet(meta) {
  return {
    id: 'snip-escape',
    path: 'doc.md',
    line: 1,
    lang: 'javascript',
    plan: {
      run: true,
      reason: null,
      execution: { command: process.execPath, files: [], args: [] },
    },
    meta,
    baselineKnown: false,
  };
}

test('cwd= cannot escape the repository root at run time', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'snipci-root-'));
  try {
    let executed = false;
    const result = await runSnippet(snippet({ cwd: path.join('..', 'outside') }), {
      root,
      fs,
      env: {},
      platform: process.platform,
      now: () => 0,
      tmpdir: () => os.tmpdir(),
      exec: async () => {
        executed = true;
        return { exitCode: 0, stdout: '', stderr: '', timedOut: false, spawnError: null };
      },
    });
    assert.equal(executed, false, 'must not execute outside the repo root');
    assert.equal(result.status, 'error');
    assert.equal(result.failure.phase, 'sandbox');
    assert.match(result.failure.message, /cwd escapes the repository root/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
