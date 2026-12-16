# Changelog

All notable changes to `snipci` are documented here. Format: Keep a Changelog; versioning: SemVer.

## [Unreleased]

### Fixed

- BOM-tolerant JSON loading: `snipci.config.json`, `.snipci-baseline.json`, and this package's own `package.json` (for `--version`) now strip a leading UTF-8 BOM before parsing instead of reporting valid JSON as malformed — or, for `--version`, silently printing `0.0.0`. The committed `package.json` carried a BOM byte sequence that broke the version test on any checkout; it is stripped in the blob too.
- Byte-safe snippet output capture: stdout/stderr chunks are buffered as raw bytes and decoded once at the cap, instead of decoding per pipe chunk. Multibyte UTF-8 split across chunk boundaries previously decoded to U+FFFD at OS-scheduling-dependent points, making output — and `expect=` comparisons and failure diffs — nondeterministic. The 64 KB cap and truncation marker are unchanged.

## [0.1.0] - 2026-12-04

### Added

- Initial public release: CI that runs every code snippet in your README, docs, and docstrings.
- 78 tests covering the CLI, core logic, invalid input and cross-platform paths.
- CI matrix (Node 20/22/24), CONTRIBUTING.md, SECURITY.md with a direct security contact.
- Zero runtime dependencies; Node >= 20; Apache-2.0 licensed.
