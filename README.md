# dsh-agentdocs-tree（显示名 AgentDocsTree）

> **职责**：DSH 插件 AgentDocsTree（包名 dsh-agentdocs-tree）的功能、接口、配置与模板说明
> **不负责**：本机私有配置、数据、版本状态与变更账（见 `AgentDocs/配置变更账.md` 与自动采集的运行时事实）
> **真源**：本文件与源插件目录 `工具/插件/dsh-agentdocs-tree/`
> **改完验证**：`node scripts/selftest.mjs`、`node scripts/release-check.mjs`、`体检.cmd plugin`

DeepSeek Harness（DSH）插件（显示名 **AgentDocsTree**，包名 `dsh-agentdocs-tree`）：单插件三组件（DSH 插件卡按 bundle 插件行统计，显示“共 1 个”；包内三个组件通过 `config.components` 独立启停，不是三个独立 Cordis 插件行）——**AgentGuide**（注入用户系统指令、内置模板初始化、设置页与变更感知）、**AgentDocsTree**（把本地文档连成 `system → README/AGENTS → anything` 层级树，提供 `doc_route` 查询/遍历/读取/校验/登记）、**DocMemory**（解析文档四行头与索引生成文档记忆卡片）。通用版本不包含任何个人路径、个人文档 id 或凭证。


### 改名记录（2027-01-01，v0.10.0）

本插件原包名/插件 id 为 `dsh-agent-guide`，v0.10.0 起彻底改名为 `dsh-agentdocs-tree`（显示名保持 **AgentDocsTree**）；源码目录、profile 依赖/锁文件/副本目录、Cordis 配置项 id/name、hubDir/状态目录、系统提示 section 名、模板 ID 与客户端 id 均已同步。

- 新 API 规范路径为 `/api/agentdocs-tree/*`；旧 `/api/agent-guide/*` 路由保留兼容别名。
- 状态目录由 `.dsh/dsh-agent-guide/` 复制迁移到 `.dsh/dsh-agentdocs-tree/`；旧目录暂留原位 `.dsh/dsh-agent-guide/` 作回滚（备份副本在 `备份/_归档/2027-01/插件改名前-20270101-0045/`）。
- 旧 profile 副本 `node_modules/dsh-agent-guide/` 也暂留作回滚（不参与当前加载，体检只检查在用源目录）；两份旧目录待用户确认后清理，届时同步移除旧 API 别名与对应测试。
- 远端 GitHub 仓库 URL 仍为 `https://github.com/overwatch-ssvgg/dsh-agent-guide`（仓库尚未实际改名），因此 `package.json` 的 homepage/repository/bugs 仍指向旧仓库地址。

## 功能

- **系统指令注入**（order 20）：把配置的 Markdown 文件作为系统提示词的一段注入；文件默认位于 `hubDir/instructions/user-system.md`（`hubDir` 为 DSH 主目录下的 `dsh-agentdocs-tree/`：`DSH_HOME` 以 `.dsh` 结尾时是 `$DSH_HOME/dsh-agentdocs-tree`，否则是 `$DSH_HOME/.dsh/dsh-agentdocs-tree`）。保存必须由用户在设置页显式点击，写入前自动备份。
 - **内置指令骨架模板与初始化**：仓库 `templates/instructions/` 提供 2 篇通用骨架（`user-system.md` 用户系统指令与 `AGENTS.md` 全局兜底，含思考纪律、汇报规则、红线占位、身份职责与文档路由指针）。设置页可一键初始化：`user-system.md` 写入配置的指令文件，`AGENTS.md` 写入 DSH 主目录（`DSH_HOME` 以 `.dsh` 结尾时为其本身，否则为 `$DSH_HOME/.dsh`）；**只写缺失文件，已有文件跳过不覆盖**，系统指令正文仍由上方编辑器管理。
- **内置 AgentDocs 模板与初始化**：仓库 `templates/agent-docs/` 提供去私人化的新树骨架（`template.json` 列出 41 个文件：根 README、规则/能力/参考/经验分域 README 与骨架、待办、配置变更账，支持嵌套目录），用 `{{DATE}}` 占位。设置页可一键初始化到 `starter.target`（默认 `dataRoot/AgentDocs`）：只写不存在的目录或空目录，已有内容的目录会被拒绝、不覆盖；路径越出 `dataRoot` 会被拒绝；初始化成功后写入 `hubDir/state/starter.json`，并自动把目标目录加入发现根、在缺少 `overview` 时登记 `overview`（`starter.autoDiscover: false` 可关闭）。
- **文档树 + `doc_route`**（order 21）：在 `discovery.roots` 中按 include/exclude 发现索引入口，再从 `system` 出发沿 required、AGENTS.md 与文档内的本地链接递归发现 `anything`（最多 `followMaxFiles` 篇、`followMaxDepth` 层）；无链接父级的条目按最近祖先 README/AGENTS 的目录归属并核对是否被索引提及。`doc_route` 支持 `list` / `route` / `tree` / `read` / `validate` / `register`：读取文本返回正文、二进制只返回元数据；`register` 是唯一写操作（向父 README/AGENTS 追加缺失索引行，先备份、保留编码/换行、原子写入）；`validate` 统一校验入口缺失、编码、归属、重复 id/路径/别名、系统段哈希、Markdown 断链、孤儿文件、父索引漏登记与无父级文档。正文不进入系统提示，只注入不超过 512 字节的紧凑索引。
- **设置页**：展示并编辑系统指令、查看模板状态并一键初始化 AgentDocs 与指令骨架、查看只读索引、查看**文档记忆健康**、查看变更感知状态；建议通过「设置 → 插件」打开。
- **文档记忆健康（只读）**：设置页呈现 DocMemory 卡片总数、四行头完整/不完整/缺头数量、覆盖率（`coveragePct`）、按层统计与完整缺头/不完整清单（`incomplete[]`）；只读统计，不修改文件。缺头文档按需补四行头（职责/不负责/真源/改完验证），系统与指令提示文件可按需豁免。
- **变更感知（可选，默认关闭）**：对配置的 `groups` 文件与 `deps` 依赖做指纹比对，把未对账变更记入 `changes.jsonl` 与 `recent-changes.md`；启用时额外注入紧凑提示段（order 22）。
- **发布元数据**：中英文 plugin 元数据（`locale/en.json`、`locale/zh.json`）与 `icon.svg`；插件详情页的「概述」回退使用本 README 的文字说明，不提供单图 detail 文档。

## 安装

本包是标准 DSH bundle：`package.json` 的 `dsh.bundle.patch` 指向 `cordis.patch.yml`。

1. 在 DSH 中通过插件管理/本地 bundle 机制安装本包，或把本目录放到 profile 的 `node_modules/dsh-agentdocs-tree` 并在 profile 中登记为 bundle。
2. 完整重启 DSH（插件的服务端代码只在启动时装配）。
3. 打开设置页确认插件状态；首次保存系统指令会创建默认文件与备份目录。

> 插件的安装形态（真实目录副本或联接）取决于你的 DSH 环境；升级时请保证源目录与 profile 中的实际副本同步。

## 最小配置（默认行为）

`cordis.patch.yml` 默认只加载插件，不覆盖配置：

```yaml
- insert:
    - id: agentdocs-tree
      name: dsh-agentdocs-tree
      config: {}
```

`config: {}` 时：

- 数据根（`dataRoot` 默认值）为 DSH 根目录：`DSH_HOME` 以 `.dsh` 结尾时为它的父目录，否则为 `DSH_HOME` 本身。中枢数据目录 `hubDir` 默认位于 DSH 主目录（`DSH_HOME` 以 `.dsh` 结尾时即 `DSH_HOME`，否则为 `$DSH_HOME/.dsh`）下的 `dsh-agentdocs-tree/`；`DSH_HOME` 缺省为 `~/.dsh`。
- 指令文件默认为 `hubDir/instructions/user-system.md`；缺失时给出空内容，不崩溃。
- `docs` 为空，`discovery.roots` 为空，`discovery.required` 只保留 `system`（指向指令文件），不扫描任何其他目录。
- `starter.target` 默认为 `AgentDocs`（相对 `dataRoot`），`starter.autoDiscover` 默认 `true`；插件不会自动写模板，只有用户在设置页点击初始化或调用接口才会创建文件。
- `changeWatch.enabled` 默认 `false`：不创建 watcher、不注入第 22 段。

## 内置模板与初始化

模板文件位于包内 `templates/`：`templates/agent-docs/`（`template.json` 列出 41 个新树骨架文件，含嵌套目录）与 `templates/instructions/`（`template.json` 列出 `user-system.md`、`AGENTS.md` 2 个指令骨架文件），随 Git 仓库与 npm 包一起发布；初始化时只复制模板正文到用户数据目录，本机真实文档不会进入仓库。

### AgentDocs 文档骨架

使用方式：

1. 打开「设置 → 插件 → AgentDocsTree」，在「AgentDocsTree 模板与初始化」卡片查看模板版本（2.0.0）、目标目录与状态。
2. 确认目标目录不存在或为空，点击「初始化 AgentDocsTree 模板」；也可调用 `POST /api/agentdocs-tree/init-docs`（JSON body 可省或 `{ "target": "AgentDocs" }`）。
3. 初始化成功后目标目录自动成为文档根，缺少 `overview` 时自动登记 `target/README.md` 为 `overview`；刷新状态即可看到文档树与校验结果。
4. 若希望改用其他目录：设置 `starter.target` 为 `dataRoot` 内的另一个子目录（不能等于 `dataRoot`），或通过接口传入 `target`；已有内容的目标会被拒绝（HTTP 409）。显式配置的 `starter.target` 优先于旧初始化标记：设置页会显示并初始化新目标，旧标记在初始化成功后自动备份；未显式配置时继续沿用标记目标。

注意：AgentDocs 初始化只向空目录/新目录写入，路径必须落在 `dataRoot` 内；标记写入 `hubDir/state/starter.json`，覆盖旧标记前备份到 `hubDir/backups/starter/`。

### 用户指令骨架

模板版本 1.0.0，包含 `user-system.md`（通用用户系统指令：思考前需知、汇报、红线占位、身份职责、进度与边界）与 `AGENTS.md`（全局兜底：指向系统指令与文档路由，含红线占位）。模板中的 `{{AGENT_NAME}}` 与红线占位需按实际环境替换。

使用方式：

1. 在「指令骨架模板与初始化」卡片查看模板版本与两个目标文件是否存在。
2. 点击「初始化指令骨架」；也可调用 `POST /api/agentdocs-tree/init-instructions`（JSON body 可省或 `{}`）。`user-system.md` 写入配置的指令文件，`AGENTS.md` 写入 DSH 主目录下的 `AGENTS.md`。
3. 只写入缺失文件；已有文件一律跳过、不覆盖。全部已有时返回 `created: []` 与 `skipped: ["user-system.md","AGENTS.md"]`；部分缺失时只补缺失项。
4. 该接口同样要求登录、loopback Host/Peer、同源、JSON，并在只读模式返回 403。指令骨架只创建缺失文件，不备份也不覆盖已有文件。

## 个人配置：同 id 覆盖行

个人文档体系、扫描根目录或变更感知请在 profile 的 `cordis.patch.yml` 中追加**同 id 覆盖行**（`id: agentdocs-tree`，**不要**再写 `insert`）。Loader 对 `config` 做整体替换、不深合并，因此请**完整重述**需要保留的字段。模板见 `examples/personal-docs.yml`。

```yaml
- id: agentdocs-tree
  name: dsh-agentdocs-tree
  config:
    dataRoot: '<HOME>'
    file: '<HOME>/.dsh/dsh-agentdocs-tree/instructions/user-system.md'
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
          path: '<HOME>/.dsh/dsh-agentdocs-tree/instructions/user-system.md'
        overview:
          path: '<HOME>/docs/README.md'
          layer: routing
    changeWatch:
      enabled: true
      groups:
        - id: instruction
          category: instruction
          files:
            - '.dsh/dsh-agentdocs-tree/instructions/user-system.md'
```

路径规则：显式 `dataRoot` 相对 DSH 根目录解析；显式 `hubDir` 相对 `dataRoot` 解析；显式 `file` 相对 `hubDir` 解析；`discovery.roots`、`docs`、`changeWatch.groups` 中的相对路径相对 `dataRoot` 解析。绝对路径原样使用。`file` 不允许指向 `AGENTS.md`（所有权冲突，会报 `ownership_conflict` 并回退默认文件）。

## 配置项

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `dataRoot` | DSH 根目录 | 文档发现与变更跟踪的基准数据根目录（相对路径相对 DSH 根目录解析）。 |
| `hubDir` | DSH 主目录下的 `dsh-agentdocs-tree` | 中枢数据目录（指令、状态、备份都在这下面；DSH 主目录：`DSH_HOME` 以 `.dsh` 结尾时为它本身，否则为 `$DSH_HOME/.dsh`）。 |
| `file` | `hubDir/instructions/user-system.md` | 注入的系统指令文件；必须存在或可创建于已存在目录。 |
| `docs` | `{}` | 兼容的旧式文档映射：`id -> 绝对/相对路径`。仍会合并进注册表；id 若与 `required` 同名则覆盖其路径。 |
| `starter.target` | `AgentDocs` | 内置模板初始化的目标子目录（相对 `dataRoot`；必须位于 `dataRoot` 内且不能等于 `dataRoot`；绝对路径也可，但同样受约束）。 |
| `starter.autoDiscover` | `true` | 初始化后是否自动把目标目录加入 `discovery.roots` 并登记缺失的 `overview`；`starter.json` 标记存在时生效。 |
| `discovery.roots` | `[]` | 扫描根目录数组（字符串，目录必须存在；相对 `dataRoot`）。 |
| `discovery.include` | `["**/README.md","**/AGENTS.md"]` | 通配规则数组（`*`、`?`，相对 `dataRoot` 的 posix 路径匹配）。 |
| `discovery.exclude` | 通用目录名 | 排除的目录名或路径片段（默认含 `node_modules`、`.git`、`dist`、`build`、`cache`、`缓存`、`logs`、`_归档`、`templates` 等）。 |
| `discovery.followLinks` | `true` | 是否从索引/文本中的本地引用递归发现链接目标（anything）。 |
| `discovery.followMaxDepth` | `12` | 链接发现最大层级（0–64）。 |
| `discovery.followMaxFiles` | `2000` | 链接发现新增条目上限（1–10000）。 |
| `discovery.orphanPatterns` | `["**/README.md","**/AGENTS.md"]` | 未进入注册表但命中这些通配符的文件报 `orphan_doc`。 |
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

> 指令骨架没有单独的配置项：`user-system.md` 的目标跟随 `file`，`AGENTS.md` 的目标固定为 DSH 主目录下的 `AGENTS.md`（`DSH_HOME` 以 `.dsh` 结尾时为其本身，否则为 `$DSH_HOME/.dsh`）。

### required 描述符

`discovery.required` 的每个键是文档 id，值可以是字符串路径或对象：

```yaml
overview:
  path: 'docs/README.md'   # 必填；相对 dataRoot 或绝对路径
  layer: routing            # 可选；system|instruction|routing|experience|workspace|artifact|tool
  owner: dsh-agentdocs-tree      # 可选；所有者标记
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
| `doc_route` 工具 | 文档树查询：`action: list|route|tree|read|validate|register`；可选 `id`、`query`、`depth`、`limit`、`path`、`parent`、`title`。除 `register` 外均只读。 |
| `GET /api/agentdocs-tree/state` | 匿名只读状态（含 `starter` 与 `instructions` 快照；用于体检探活与设置页）。 |
| `GET /api/agentdocs-tree/content` | 需登录；读取固定指令文件内容与状态。 |
| `POST /api/agentdocs-tree/save` | 需登录 + loopback Host/Peer + 同源 + 严格 JSON；保存系统指令并自动备份。 |
| `POST /api/agentdocs-tree/init-docs` | 需登录 + loopback Host/Peer + 同源 + 严格 JSON；初始化内置 AgentDocs 模板到空目录/新目录；只读模式拒绝；成功返回 created/target/marker/starter。 |
| `POST /api/agentdocs-tree/init-instructions` | 需登录 + loopback Host/Peer + 同源 + 严格 JSON；初始化用户指令骨架，只写缺失的 `user-system.md` 与 `AGENTS.md`，已有文件跳过；只读模式拒绝；成功返回 created/skipped/files/instructions。 |

## 数据与隐私

- 运行数据位于 `hubDir/`（DSH 主目录下的 `dsh-agentdocs-tree/`：`DSH_HOME` 以 `.dsh` 结尾时是 `$DSH_HOME/dsh-agentdocs-tree`，否则是 `$DSH_HOME/.dsh/dsh-agentdocs-tree`）：`instructions/`（指令文件、`user-system.state.json`、`backups/`）、`state/`（`state.json`、`changes.jsonl`、`recent-changes.md`、`watch-state.json`、`starter.json`）与 `backups/starter/`（旧初始化标记备份）。
- 不读取或保存凭证；不内置任何个人文档路径；仓库发布包不包含运行数据。
- 只扫描 `discovery.roots` 下的目录，只跟踪 `changeWatch.groups` 列出的文件；不向外部网络发送内容。`register` 只会在 `discovery.roots` 内的父 README/AGENTS 末尾追加一行链接，写前备份到 `hubDir/backups/docs/`。`init-docs` 只写入 `dataRoot` 内的空/新目录，拒绝覆盖非空目录；`init-instructions` 只写入缺失的 `user-system.md` 与 `AGENTS.md`，已有文件一律跳过；两者都不读取或上传文档内容。
- 系统指令文件只有显式调用保存接口/设置页保存，或在缺失时通过 `init-instructions` 创建模板，才会被写入。

## 开发与自测

- 运行环境：DSH 自带 Node（建议 Node 22+）。
- 自测命令：`node scripts/selftest.mjs`（默认全部用例，全部在临时目录运行，不依赖本机个人路径）。
- 发布前检查：`npm run preflight`（即 `node scripts/release-check.mjs`）扫描仓库文本中的盘符绝对路径与 POSIX 用户目录路径；可设置环境变量 `AGENT_GUIDE_PRIVATE_PATTERNS=词1,词2` 追加本地私人词表（仅本地使用，不写入仓库）。
- 配置校验：`node scripts/selftest.mjs --validate`；也支持 `--patch <file>` 校验某个 profile 里的覆盖行。校验读取 YAML 时会从 DSH profile 的 `node_modules` 寻找 `yaml`/`js-yaml`。
- 包内主要文件：`index.js`（薄入口：配置解析、`createAgentGuide`/`createAgentDocsTree` 接线与 `GET /api/agentdocs-tree/state` 聚合路由，74 行）、`components/config.js`（`config.components` 启停解析与校验）、`components/shared.js`（共享工具与串行队列）、`components/AgentGuide/index.js`（指令状态/系统段注入/变更感知/save 与 init-instructions 路由）、`components/AgentGuide/starter.js`（内置模板读取、安全初始化与标记发现）、`components/AgentGuide/change-watch.js`（通用变更感知核心）、`components/AgentDocsTree/index.js`（文档发现/注册表/层级与链接跟随/校验/`doc_route` 工具/init-docs 路由/系统索引文本构建）、`components/AgentDocsTree/hierarchy.js`（本地引用解析与路径探针）、`components/DocMemory/index.js`（四行头/索引解析、文档卡片、健康统计与检索；区分文档与非文档链接产物、豁免 system/instruction 提示文档）、`components/index.js`（组件清单与函数再导出）、根 `starter.js`/`hierarchy.js`/`change-watch.js`（兼容旧导入的 shim）、`client.js`（设置页前端）、`templates/agent-docs/` 与 `templates/instructions/`（通用模板）、`scripts/selftest.mjs`、`scripts/collect-baseline.mjs`、`scripts/release-check.mjs`。
- 组件启停：`config.components` 可写布尔对象或 `{"组件id":{"enabled":false}}`（也接受 `false` 统一停用）。`AgentGuide=false` 时不注入系统指令与变更感知、拒绝保存与指令初始化；`AgentDocsTree=false` 时不注入文档索引、不注册 `doc_route`、拒绝文档模板初始化；`DocMemory=false` 时 `state.docMemory=null`；未知组件或非法值写入 `configErrors`。组件键大小写不敏感，别名：`AgentGuide`/`agent-guide`/`guide`、`AgentDocsTree`/`agent-docs-tree`/`agentdocs-tree`/`docstree`、`DocMemory`/`doc-memory`/`memory`；`agentdocs-tree` 只映射 AgentDocsTree。
- DocMemory 健康口径：只有 `.md`/`.markdown`/`.mdx`/`.txt`/`.rst` 文档计入文档数与覆盖率；`system`/`instruction` 层提示文档按约定豁免四行头（`exemptDocuments`，不进入缺头清单）；README 链接带入的 `.cmd`/`.mjs`/`.js`/`.json`/`.yml` 等非文档链接产物单列为 `nonDocumentLinks`，不计入覆盖率与缺头清单。`coveragePct` 只按可编辑文档（完整+部分+缺头）计算。

## 许可与版本

- License: MIT（见 `LICENSE`）。
- 版本与变更记录见 `CHANGELOG.md`；当前包版本 v0.10.0（包名 dsh-agentdocs-tree，显示名 AgentDocsTree，内置 AgentDocs 模板 2.0.0，三组件 AgentGuide/AgentDocsTree/DocMemory；旧 dsh-agent-guide 仅作历史/兼容别名）。
