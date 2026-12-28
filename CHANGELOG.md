# Changelog

## v0.6.0

- Generic release: remove all machine-specific paths and personal document ids from plugin code, defaults, selftest and documentation.
- Default configuration is now minimal: data lives under DSH home's `dsh-agent-hub/` (`$DSH_HOME/dsh-agent-hub` when `DSH_HOME` ends in `.dsh`, otherwise `$DSH_HOME/.dsh/dsh-agent-hub`), discovery roots are empty, required docs only `system`, and change watching is disabled by default.
- Personal document systems and change-watch scopes are configured through a same-id profile override row; `examples/personal-docs.yml` provides a template.
- Add configurable discovery layer rules, configurable change-watch groups/mirrors/deps, and a generic baseline collector (`scripts/collect-baseline.mjs`).
- Publish metadata: bilingual plugin metadata (`locale/en.json`, `locale/zh.json`), icon, MIT license, README and changelog. The plugin detail overview renders README text (no single-image detail document); display name is unified as Agent Hub.
- Selftest now runs fully against temporary directories and uses no local machine paths; `--validate` also accepts `--patch <file>`.

## v0.5.2

- Consolidate runtime data under `.dsh/dsh-agent-hub/{instructions,state}` and use English state filenames.

## v0.5.0

- Rename and integrate `dsh-user-instructions` into `dsh-agent-hub`; add settings page and read-only `changeWatch` state snapshot.

## v0.4.0

- Add optional change-watch system section (order 22) and shared `change-watch.js` module.
