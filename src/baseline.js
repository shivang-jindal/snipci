// Baseline: ids of snippets that still run and report their failure, but do
// not fail CI (SPEC §5 step 3).

import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { configError, stripBom } from './errors.js';

/**
 * Resolve the configured baseline file, refusing anything outside the repo
 * root: a committed config must not make snipci read or WRITE arbitrary paths
 * on the machine running it.
 */
export function resolveBaselinePath(root, config) {
  const rootAbs = path.resolve(root);
  const file = path.resolve(rootAbs, config.baseline.file);
  const rel = path.relative(rootAbs, file);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw configError(
      `baseline file must stay inside the repository root (got "${config.baseline.file}")`,
      config.baseline.file,
    );
  }
  return file;
}

export function loadBaseline(root, config, { fs } = {}) {
  const file = resolveBaselinePath(root, config);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return { file, ids: [] };
    throw err;
  }
  let raw;
  try {
    raw = JSON.parse(stripBom(text));
  } catch (err) {
    throw configError(`invalid JSON: ${err.message}`, config.baseline.file);
  }
  const ids = Array.isArray(raw) ? raw : raw?.ids;
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) {
    throw configError('baseline must be {"version": 1, "ids": ["snip-…"]}', config.baseline.file);
  }
  return { file, ids };
}

export function writeBaseline(failures, root, config, { fs } = {}) {
  const file = resolveBaselinePath(root, config);
  const ids = [...new Set(failures.map((f) => f.id))].sort();
  const payload = `${JSON.stringify({ version: 1, ids }, null, 2)}\n`;
  // A configured nested path (e.g. ".snipci/baseline.json") must work.
  mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, payload, 'utf8');
  return { file, ids };
}
