# dsh-agent-hub（Agent Hub）

DeepSeek Harness（DSH）插件：**注入用户系统指令、发现并索引本地文档、提供只读 `doc_route` 工具、在设置页集中管理，并可选监测 DSH 内部变更**。通用版本不包含任何个人路径、个人文档 id 或凭证。

## 功能

- **系统指令注入**（order 20）：把配置的 Markdown 文件作为系统提示词的一段注入；文件默认位于 `hubDir/instructions/user-system.md`（`hubDir` 为 DSH 主目录下的 `dsh-agent-hub/`：`DSH_HOME` 以 `.dsh` 结尾时是 `$DSH_HOME/dsh-agent-hub`，否则是 `$DSH_HOME/.dsh/dsh-agent-hub`）。保存必须由用户在设置页显式点击，写入前自动备份。
- **文档索引 + 只读 `doc_route`**（order 21）：在 `discovery.roots` 中按 include/exclude 规则发现 Markdown/文本文件，按 layer 与 required 标记生成注册表，并提供只读工具 `doc_route`（`list` / `route` / `read` / `validate`）。正文不进入系统提示，只注入不超过 512 字节的紧凑索引。
- **设置页**：展示并编辑系统指令、查看只读索引、查看变更感知状态；建议通过「设置 → 插件」打开。
- **变更感知（可选，默认关闭）**：对配置的 `groups` 文件与 `deps` 依赖做指纹比对，把未对账变更记入 `changes.jsonl` 与 `recent-changes.md`；启用时额外注入紧凑提示段（order 22）。
- **发布元数据**：中英文 plugin 元数据（`locale/en.json`、`locale/zh.json`）与 `icon.svg`；插件详情页的「概述」回退使用本 README 的文字说明，不提供单图 detail 文档。

## 安装

本包是标准 DSH bundle：`package.json` 的 `dsh.bundle.patch` 指向 `cordis.patch.yml`。

1. 在 DSH 中通过插件管理/本地 bundle 机制安装本包，或把本目录放到 profile 的 `node_modules/dsh-agent-hub` 并在 profile 中登记为 bundle。
2. 完整重启 DSH（插件的服务端代码只在启动时装配）。
3. 打开设置页确认插件状态；首次保存系统指令会创建默认文件与备份目录。

> 插件的安装形态（真实目录副本或联接）取决于你的 DSH 环境；升级时请保证源目录与 profile 中的实际副本同步。

## 最小配置（默认行为）

`cordis.patch.yml` 默认只加载插件，不覆盖配置：

```yaml
- insert:
    - id: agent-hub
      name: dsh-agent-hub
      config: {}
```

`config: {}` 时：

- 数据根（`dataRoot` 默认值）为 DSH 根目录：`DSH_HOME` 以 `.dsh` 结尾时为它的父目录，否则为 `DSH_HOME` 本身。中枢数据目录 `hubDir` 默认位于 DSH 主目录（`DSH_HOME` 以 `.dsh` 结尾时即 `DSH_HOME`，否则为 `$DSH_HOME/.dsh`）下的 `dsh-agent-hub/`；`DSH_HOME` 缺省为 `~/.dsh`。
- 指令文件默认为 `hubDir/instructions/user-system.md`；缺失时给出空内容，不崩溃。
- `docs` 为空，`discovery.roots` 为空，`discovery.required` 只保留 `system`（指向指令文件），不扫描任何其他目录。
- `changeWatch.enabled` 默认 `false`：不创建 watcher、不注入第 22 段。

## 个人配置：同 id 覆盖行

个人文档体系、扫描根目录或变更感知请在 profile 的 `cordis.patch.yml` 中追加**同 id 覆盖行**（`id: agent-hub`，**不要**再写 `insert`）。Loader 对 `config` 做整体替换、不深合并，因此请**完整重述**需要保留的字段。模板见 `examples/personal-docs.yml`。

```yaml
- id: agent-hub
  name: dsh-agent-hub
  config:
    dataRoot: '<HOME>'
    file: '<HOME>/.dsh/dsh-agent-hub/instructions/user-system.md'
    docs:
      overview: '<HOME>/docs/README.md'
    discovery:
      roots:
        - '<HOME>/docs'
      include:
        - 'docs/**/README.md'
        - '**/AGENTS.md'
      exclude:
        - node_modules
        - .git
      required:
        system:
          path: '<HOME>/.dsh/dsh-agent-hub/instructions/user-system.md'
        overview:
          path: '<HOME>/docs/README.md'
          layer: routing
    changeWatch:
      enabled: true
      groups:
        - id: instruction
          category: instruction
          files:
            - '.dsh/dsh-agent-hub/instructions/user-system.md'
```

路径规则：显式 `dataRoot` 相对 DSH 根目录解析；显式 `hubDir` 相对 `dataRoot` 解析；显式 `file` 相对 `hubDir` 解析；`discovery.roots`、`docs`、`changeWatch.groups` 中的相对路径相对 `dataRoot` 解析。绝对路径原样使用。`file` 不允许指向 `AGENTS.md`（所有权冲突，会报 `ownership_conflict` 并回退默认文件）。

## 配置项

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `dataRoot` | DSH 根目录 | 文档发现与变更跟踪的基准数据根目录（相对路径相对 DSH 根目录解析）。 |
| `hubDir` | DSH 主目录下的 `dsh-agent-hub` | 中枢数据目录（指令、状态、备份都在这下面；DSH 主目录：`DSH_HOME` 以 `.dsh` 结尾时为它本身，否则为 `$DSH_HOME/.dsh`）。 |
| `file` | `hubDir/instructions/user-system.md` | 注入的系统指令文件；必须存在或可创建于已存在目录。 |
| `docs` | `{}` | 兼容的旧式文档映射：`id -> 绝对/相对路径`。仍会合并进注册表；id 若与 `required` 同名则覆盖其路径。 |
| `discovery.roots` | `[]` | 扫描根目录数组（字符串，目录必须存在；相对 `dataRoot`）。 |
| `discovery.include` | `["**/README.md","**/AGENTS.md"]` | 通配规则数组（`*`、`?`，相对 `dataRoot` 的 posix 路径匹配）。 |
| `discovery.exclude` | 通用目录名 | 排除的目录名/路径片段（如 `node_modules`、`.git`、`dist`、`build`、`cache`、`缓存` 等）。 |
| `discovery.required` | `{ system }` | 必选文档描述符映射；值为 `null`/`false` 可移除某个默认项。 |
| `discovery.layerOverrides` | `{}` | `文件相对路径 -> layer`，强制覆盖分类。 |
| `discovery.layerRules` | `[]` | 有序规则 `[{ pattern, layer }]`，按首个命中分类；未命中为 `routing`。 |
| `changeWatch.enabled` | `false` | 是否启用变更感知（控制 watcher、流水写入与 order 22 注入）。 |
| `changeWatch.dataRoot` | 顶层 `dataRoot` | 变更感知的扫描基准（决定相对路径与 `deps.profileDir` 解析）。 |
| `changeWatch.stateFile` | `hubDir/state/state.json` | 基线指纹文件；相对 `hubDir`。 |
| `changeWatch.ledgerFile` | `hubDir/state/changes.jsonl` | 未对账/已对账流水文件；相对 `hubDir`。 |
| `changeWatch.recentFile` | `hubDir/state/recent-changes.md` | 最近状态摘要（供人或 Agent 阅读）；相对 `hubDir`。 |
| `changeWatch.watchStateFile` | 与 `stateFile` 同目录的 `watch-state.json` | 检测状态；一般无需显式设置。 |
| `changeWatch.groups` | `[]` → 默认仅跟踪指令文件 | 变更跟踪组数组，见下。 |
| `changeWatch.deps` | 不采集 | 依赖版本采集：`{ profileDir: ".dsh/profiles/<name>" }`（相对 `dataRoot`）。 |

### required 描述符

`discovery.required` 的每个键是文档 id，值可以是字符串路径或对象：

```yaml
overview:
  path: 'docs/README.md'   # 必填；相对 dataRoot 或绝对路径
  layer: routing            # 可选；system|instruction|routing|experience|workspace|artifact|tool
  owner: dsh-agent-hub      # 可选；所有者标记
  injectedBy: none          # 可选；说明谁把它注入提示
  aliases: [home]           # 可选；doc_route route 可用的别名
  injected: false           # 可选；是否标记为已注入
  editable: false           # 可选；是否标记为可编辑
```

`system` 默认存在并指向最终 `file`；列表/索引中的入口顺序由 required 顺序决定。

### changeWatch.groups 组格式

每个组对象：`{ id?, category, files?, globs?, dirs?, mirrors? }`：

- `category`（必填）：`profile`、`config`、`instruction`、`workspace`、`skill`、`plugin`、`script`、`dep` 之一。
- `files`：精确文件路径数组（相对 `dataRoot`，支持 `*`/`?` 通配）。
- `globs`：通配路径数组（相对 `dataRoot`）。
- `dirs`：目录数组（递归扫描；自动跳过 `SKIP_DIRS`、`.git`、`.bak`/`.tmp` 文件、符号链接等）。
- `mirrors`：`[{ from, to, category? }]`，用于跟踪 profile 中真实目录副本（非符号链接）；只有当目标副本与源内容不一致时才计入变更。
- `deps.profileDir` 存在时采集依赖版本对比：profile `package.json` 声明版本 vs `node_modules` 安装版本，以及 profile bundle 列表。

## 变更感知与基线

- 开启 `changeWatch` 后，插件在启动时创建 watcher；用户可在设置页或通过脚本触发对账/汇总。
- 首次启用且没有基线时，状态为 `no-baseline`；需要先运行基线采集脚本写入指纹：

```bash
# 针对 profile 的个人覆盖配置采集基线（读取 YAML 需要 profile 中的 yaml/js-yaml 模块）
node scripts/collect-baseline.mjs --config <path-to-profile>/cordis.patch.yml
# 或针对最小默认配置（仅默认指令文件）
node scripts/collect-baseline.mjs --json
```

- 基线写入 `stateFile` 并把 `recent-changes.md` 刷新为无未对账状态；之后启动 DSH 即可检测变化。
- 插件自带的通用脚本只使用 Node 标准库与包内模块；YAML 解析会自动在 `DSH_PROFILE_DIR` 或 `$DSH_HOME/profiles/*/node_modules` 中查找 `yaml`/`js-yaml`。

## HTTP 接口与工具

| 接口/工具 | 说明 |
| --- | --- |
| `doc_route` 工具 | 只读查询文档注册表：`action: list|route|read|validate`，可选 `id`、`query`。 |
| `GET /api/agent-hub/state` | 匿名只读状态（用于体检探活与设置页）。 |
| `GET /api/agent-hub/content` | 需登录；读取固定指令文件内容与状态。 |
| `POST /api/agent-hub/save` | 需登录 + loopback Host + 同源 + 严格 JSON；保存系统指令并自动备份。 |

## 数据与隐私

- 运行数据位于 `hubDir/`（DSH 主目录下的 `dsh-agent-hub/`：`DSH_HOME` 以 `.dsh` 结尾时是 `$DSH_HOME/dsh-agent-hub`，否则是 `$DSH_HOME/.dsh/dsh-agent-hub`）：`instructions/`（指令文件、`user-system.state.json`、`backups/`）与 `state/`（`state.json`、`changes.jsonl`、`recent-changes.md`、`watch-state.json`）。
- 不读取或保存凭证；不内置任何个人文档路径；仓库发布包不包含运行数据。
- 只扫描 `discovery.roots` 下的目录，只跟踪 `changeWatch.groups` 列出的文件；不向外部网络发送内容。
- 系统指令只有显式调用保存接口/设置页保存才会改写文件。

## 开发与自测

- 运行环境：DSH 自带 Node（建议 Node 22+）。
- 自测命令：`node scripts/selftest.mjs`（默认全部用例，全部在临时目录运行，不依赖本机个人路径）。
- 配置校验：`node scripts/selftest.mjs --validate`；也支持 `--patch <file>` 校验某个 profile 里的覆盖行。校验读取 YAML 时会从 DSH profile 的 `node_modules` 寻找 `yaml`/`js-yaml`。
- 包内主要文件：`index.js`（插件主体与发现/必选校验/路由/设置 API）、`change-watch.js`（通用变更感知核心）、`client.js`（设置页前端）、`scripts/selftest.mjs`、`scripts/collect-baseline.mjs`。

## 许可与版本

- License: MIT（见 `LICENSE`）。
- 版本与变更记录见 `CHANGELOG.md`；当前为 v0.6.0（通用化版本）。
