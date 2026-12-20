# Changelog

All notable changes to `snipci` are documented here. Format: Keep a Changelog; versioning: SemVer.

## [Unreleased]

## [0.2.0] - 2026-12-20

### Added

- `--fail-fast` on run/check: stop scheduling snippets after the first CI-failing one (baseline-known failures do not stop it), report the rest as `skipped` with reason `fail-fast`, and note it in the summary. In-flight snippets still finish.

### Fixed

- The README quickstart showed trailing-comment directives (`run(); // snipci: run`) that the parser never supported - it reads leading comment lines only - so the example was silently inert. The example now uses the supported form, and a test pins the leading-only behavior.
- A baseline path could escape the repository root (`"baseline": {"file": "../outside.json"}`): `--update-baseline` would write outside the checkout and the loader would read there. The path is now confined to the root, and a nested baseline path (`.snipci/baseline.json`) gets its directory created instead of an ENOENT.
- `cwd=` is confined to the repository root: absolute paths, `..` traversal (`cwd=../outside`, `docs/../../x`) are rejected at extraction time with `file:line`, and the runner re-checks the resolved path before executing so a snippet can never run outside the checkout.
- CLI flags match exactly: `--formatx`, `--jobsx` and `--configx` are now unknown-option errors instead of silently consuming the next argument as `--format`/`--jobs`/`--config`.
- Conflicting inline directives across lines are hard errors instead of silent last-one-wins: `// snipci: expect=a` followed by `// snipci: expect=b` names both lines; identical repeats still merge.
- BOM-tolerant JSON loading: `snipci.config.json`, `.snipci-baseline.json`, and this package's own `package.json` (for `--version`) now strip a leading UTF-8 BOM before parsing instead of reporting valid JSON as malformed — or, for `--version`, silently printing `0.0.0`. The committed `package.json` carried a BOM byte sequence that broke the version test on any checkout; it is stripped in the blob too.
- Byte-safe snippet output capture: stdout/stderr chunks are buffered as raw bytes and decoded once at the cap, instead of decoding per pipe chunk. Multibyte UTF-8 split across chunk boundaries previously decoded to U+FFFD at OS-scheduling-dependent points, making output — and `expect=` comparisons and failure diffs — nondeterministic. The 64 KB cap and truncation marker are unchanged.

## [0.1.0] - 2026-12-04

### Added

- Initial public release: CI that runs every code snippet in your README, docs, and docstrings.
- 78 tests covering the CLI, core logic, invalid input and cross-platform paths.
- CI matrix (Node 20/22/24), CONTRIBUTING.md, SECURITY.md with a direct security contact.
- Zero runtime dependencies; Node >= 20; Apache-2.0 licensed.
