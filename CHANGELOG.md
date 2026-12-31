# Changelog

## 2027-01-01（v0.10.0 彻底改名 dsh-agentdocs-tree）
- 包名/插件 id 从 `dsh-agent-guide` 彻底改名为 `dsh-agentdocs-tree`；源码目录、profile 依赖与锁文件、profile 副本目录、Cordis 配置项 id/name、hubDir/状态目录、系统提示 section 名、指令模板 ID、客户端注册/设置 id 与 CSS id 全部同步；包版本升至 0.10.0，显示名保持 **AgentDocsTree**。
- 新 API 规范路径为 `/api/agentdocs-tree/*`；旧 `/api/agent-guide/*` 保留兼容别名，旧页面在刷新前仍可工作。
- 数据目录由 `.dsh/dsh-agent-guide/` 复制迁移到 `.dsh/dsh-agentdocs-tree/`（旧目录暂留原位 `.dsh/dsh-agent-guide/` 作回滚；备份副本位于 `备份/_归档/2027-01/插件改名前-20270101-0045/`）。
- 远端 GitHub 仓库 URL 仍保留旧名 `overwatch-ssvgg/dsh-agent-guide`，待仓库实际改名后再同步。
- 测试与守护：selftest、release-check 断言更新为新包名/新路由，并补充旧路由兼容断言；以下历史条目保持原文（其中的 `dsh-agent-guide` 是当时旧名，非当前名称）。
- 修复 `config.components` 别名交叉：`agent-guide` 恢复映射 AgentGuide，`agentdocs-tree` 与 `agent-docs-tree` 都映射 AgentDocsTree，不再出现 `agentdocs-tree` 停用 AgentGuide 的歧义；selftest 增加 N11g 别名断言。
- README/locale 明确 DSH 插件卡按 bundle 插件行显示“包含的组件 共 1 个”，包内三组件通过 `config.components` 控制；README 版本行纠正为 v0.10.0。旧 hub 与旧 profile 副本继续保留作回滚，体检失败项仅为既有 dsh-awaken README 不一致。

## 2026-12-31（显示名 AgentDocsTree、三组件与 2.0 模板）

- Component runtime: `config.components` now toggles `AgentGuide`, `AgentDocsTree`, `DocMemory` independently (boolean or `{ enabled }`; `false` disables all, invalid entries reported in config errors). Disabled runtime gates: no section injection for that component, no `doc_route` registration when AgentDocsTree is off, write/init routes reject with `component_disabled`, `state.docMemory` is null when DocMemory is off.
- Component ownership split (deep split): root `index.js` is now a thin entry (74 lines) that only resolves config, wires `createAgentGuide`/`createAgentDocsTree`, and aggregates `GET /api/agent-guide/state`. Main logic lives in `components/config.js` (component enable parsing), `components/shared.js` (shared utilities/queue), `components/AgentGuide/index.js` (instruction state, section injection, change-watch, save/init-instructions routes), `components/AgentDocsTree/index.js` (registry, validation, `doc_route` tools, init-docs routes, doc-index text), and `components/DocMemory/index.js`. `starter.js`/`change-watch.js` live under `components/AgentGuide/`, `hierarchy.js` under `components/AgentDocsTree/`; root `starter.js`/`change-watch.js`/`hierarchy.js` remain compatibility re-export shims. Architecture guard tests P1–P6 keep the root thin.

- Display name changed to AgentDocsTree; package name, config key, routes, hubDir and API paths remain dsh-agent-guide for compatibility.
- One plugin, three components under `components/`: AgentGuide (instructions/templates/change watch), AgentDocsTree (document tree + doc_route), DocMemory (parses four-line metadata headers 职责/不负责/真源/改完验证 and index links into searchable document-memory cards; compact summary exposed as `state.docMemory`).
- DocMemory health & classification: `buildDocMemory` distinguishes real documents (`.md`/`.markdown`/`.mdx`/`.txt`/`.rst`) from non-document link artifacts (`.cmd`/`.mjs`/`.js`/`.json`/`.yml` etc.), which are reported separately as `nonDocumentLinks` and excluded from four-line-header coverage and the missing-header list; prompt documents in `system`/`instruction` layers follow the documented exemption policy (`exemptDocuments`) instead of being counted as missing. `coveragePct` is computed over editable documents only (`editableDocumentsTotal = full + partial + missing`). The settings page shows documents/editable/full/partial/missing/exempt/coverage, per-layer exempt counts, and the non-document link count, and lists only editable missing documents. Selftest adds classification/exemption assertions and architecture guard P1–P6 (458 checks).
- AgentDocs template bumped to 2.0.0: 41 skeleton files in the new nested tree (规则/能力/参考/经验 domain indexes, 待办, 配置变更账); starter creates nested target directories; selftest updated.
- Plugin README template references updated to the new tree; corrupted template path references fixed.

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
