# Changelog

## v0.9.0

- Renamed the plugin from dsh-agent-hub to dsh-agent-guide (display name Agent Guide): package/repository URLs, plugin id, API routes, data directory, system section names, settings slot/CSS ids and internal identifiers were renamed to avoid colliding with the multi-agent collaboration plugin.
- New built-in user-instructions skeleton template (`templates/instructions/`, `agent-guide-instructions` v1.0.0): `user-system.md` (generic thinking discipline, reporting rule, redline placeholders, identity/duties/progress/boundary and a docs route pointer) and `AGENTS.md` (fallback pointer + redline placeholder).
- New `POST /api/agent-guide/init-instructions` route and `state.instructions` snapshot: writes only missing `user-system.md` (configured instruction file) and `AGENTS.md` (DSH home); existing files are skipped and never overwritten; read-only mode is rejected; the settings page gains an "指令骨架模板与初始化" card.
- AgentDocs template bumped to 1.1.0 (updated plugin name reference); README, locales and preflight metadata updated; selftest expanded to 445 checks.

## v0.8.0

- Built-in generic AgentDocs template (`templates/agent-docs/`): `README.md`, `规则.md`, `能力.md`, `参考.md`, `待办.md`, `配置变更账.md`; no machine-specific paths or personal data.
- New `starter.js` module: safe target resolution inside `dataRoot`, empty/new-directory-only initialization (never overwrites non-empty targets), `{{DATE}}` rendering, marker at `hubDir/state/starter.json`, old-marker backups under `hubDir/backups/starter/`, and marker-driven auto-discovery (adds the target to `discovery.roots` and a missing `overview` required entry).
- New `POST /api/agent-guide/init-docs` route (auth required, loopback Host/peer, same-origin, strict JSON, read-only mode rejected) and `state.starter` snapshot for the settings page.
- Settings page gains an "AgentDocs 模板与初始化" card showing the template, target status, and a one-click initialize button; refuses non-empty targets and reports errors.
- Explicit `starter.target` overrides an older initialization marker in the starter snapshot and settings page; the initialize button posts the displayed target, and switching to a new empty target works without calling the API directly (old marker is backed up).
- Path containment checks are case-sensitive on POSIX platforms and case-insensitive only on Windows; unified in `starter.js` and reused by discovery and change-watch.
- Release preflight script `scripts/release-check.mjs` (`npm run preflight`) scans repository text for drive-letter absolute paths and POSIX home paths, with an optional local denylist via `AGENT_GUIDE_PRIVATE_PATTERNS`.
- Selftest expanded to 435 checks with template/initialization/security/persistence/target-switch/path-case cases.

## v0.7.0

- Document hierarchy: build one tree rooted at `system`, linking required entries, every `AGENTS.md`, and local links found in Markdown/text docs recursively into `anything` (text read returns content; binary read returns metadata only). Entries without a link parent are attached by nearest README/AGENTS directory containment.
- `doc_route` gains `tree` (nested traversal from `system` or any `id`, with limit/depth bounds) and `register` (the only write action: add a missing entry to the parent README/AGENTS, preserving BOM/newlines, backing up first, atomic write, idempotent on already-linked targets). `read` now returns metadata for binary files; `validate` returns hierarchy statistics.
- Unified validation now reports Markdown `broken_ref` errors, `parent_index_missing`, `orphan_doc`, `unlinked_doc`, `follow_depth_exceeded` and `follow_limit_reached`; unresolved inline-code spans are discovery probes only and are not reported as broken links.
- New discovery options: `followLinks` (default true), `followMaxDepth` (default 12), `followMaxFiles` (default 2000), `orphanPatterns` (default `**/README.md`, `**/AGENTS.md`).
- Change-watch notices append hierarchy issue counts; state API exposes `hierarchy`; settings page shows hierarchy statistics.
- Selftest expanded to 417 checks (hierarchy discovery, URL-encoded parent-index mention, binary read, tree, register, validation warnings/errors); `--validate` against the real profile passes with 0 errors and 0 warnings after fixing 3 Markdown broken links and 3 parent-index misses.

## v0.6.0

- Generic release: remove all machine-specific paths and personal document ids from plugin code, defaults, selftest and documentation.
- Default configuration is now minimal: data lives under DSH home's `dsh-agent-guide/` (`$DSH_HOME/dsh-agent-guide` when `DSH_HOME` ends in `.dsh`, otherwise `$DSH_HOME/.dsh/dsh-agent-guide`), discovery roots are empty, required docs only `system`, and change watching is disabled by default.
- Personal document systems and change-watch scopes are configured through a same-id profile override row; `examples/personal-docs.yml` provides a template.
- Add configurable discovery layer rules, configurable change-watch groups/mirrors/deps, and a generic baseline collector (`scripts/collect-baseline.mjs`).
- Publish metadata: bilingual plugin metadata (`locale/en.json`, `locale/zh.json`), icon, MIT license, README and changelog. The plugin detail overview renders README text (no single-image detail document); display name is unified as Agent Guide.
- Selftest now runs fully against temporary directories and uses no local machine paths; `--validate` also accepts `--patch <file>`.

## v0.5.2

- Consolidate runtime data under `.dsh/dsh-agent-guide/{instructions,state}` and use English state filenames.

## v0.5.0

- Rename and integrate `dsh-user-instructions` into `dsh-agent-guide`; add settings page and read-only `changeWatch` state snapshot.

## v0.4.0

- Add optional change-watch system section (order 22) and shared `change-watch.js` module.
