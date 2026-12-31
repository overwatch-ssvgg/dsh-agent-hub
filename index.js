// AgentDocsTree（包名 dsh-agentdocs-tree）根入口：只做配置解析、组件接线与公共 state 路由。
// 组件主逻辑：AgentGuide（指令/保存/初始化/变更感知）、AgentDocsTree（文档树注册表/校验/doc_route/初始化）、DocMemory（文档卡片与检索）。
import { resolveConfig, readDshVersion, createSerialQueue, errMsg, sendJson, pickMeta, registerWebRoute } from './components/shared.js'
import { resolveComponentsConfig, listComponents, buildDocMemory, createAgentGuide, createAgentDocsTree } from './components/index.js'
import { buildInstructionsSnapshot, buildStarterSnapshot } from './components/AgentGuide/starter.js'
export { DOC_INDEX_FALLBACK, buildDocIndexText, safeBuildDocIndexText, resolveComponentsConfig, listComponents, buildComponentSnapshots } from './components/index.js'

export const name = 'dsh-agentdocs-tree'
export const inject = ['systemPrompt', 'webServer']

export function apply(ctx, config) {
  const resolved = resolveConfig(config)
  const filePath = resolved.filePath
  const docsCfg = resolved.docsCfg
  const discovery = resolved.discovery
  const configErrors = resolved.configErrors
  const dataRoot = resolved.dataRoot
  const hubDir = resolved.hubDir
  const dshHome = resolved.dshHome
  const starterCfg = resolved.starter
  const components = resolved.components || { AgentGuide: true, AgentDocsTree: true, DocMemory: true }
  const agentGuideEnabled = components.AgentGuide !== false
  const docsTreeEnabled = components.AgentDocsTree !== false
  const docMemoryEnabled = components.DocMemory !== false
  const enqueueSave = createSerialQueue()
  let docsTree = null
  const guide = createAgentGuide({ ctx, resolved, enabled: agentGuideEnabled, enqueueSave, getRegistry: (force) => (docsTree ? docsTree.getRegistry(force) : null) })
  docsTree = createAgentDocsTree({ ctx, resolved, enabled: docsTreeEnabled, guide, enqueueSave })
  const toolState = docsTree.getToolState()

  // ── 接口 1：GET /api/agentdocs-tree/state（auth anonymous，体检探活依赖） ──
  registerWebRoute(ctx, {
    kind: 'exact',
    path: '/api/agentdocs-tree/state',
    auth: 'anonymous',
    handler: async (_req, res) => {
      try {
        const file = guide.readState()
        const reg = docsTree.getRegistry(true)
        const assembled = await guide.assembleInstructionSection()
        const section = assembled.section
        const assembleError = assembled.error
        const validation = docsTree.validateCurrent(reg, section)
        sendJson(res, 200, {
          file: { path: filePath, exists: file.exists, rawBytes: file.rawBytes, bytes: file.bytes, sha256: file.hash, mtimeMs: file.mtimeMs },
          section,
          match: Boolean(file.exists && file.bytes > 0 && !file.overLimit && section.present && section.sha256 === file.hash),
          overLimit: file.overLimit,
          error: file.error || assembleError,
          docs: docsTree.legacyDocs(reg),
          hierarchy: reg.hierarchy || null,
          evaluatedAt: guide.readEvaluatedAt(),
          documents: reg.entries.map(pickMeta),
          discovery: {
            scannedAt: reg.scannedAt,
            durationMs: reg.durationMs,
            roots: reg.roots,
            total: reg.total,
            countsByLayer: reg.countsByLayer,
          },
          validation,
          components: listComponents(components),
          docMemory: docMemoryEnabled ? buildDocMemory(reg.entries, { dataRoot }) : null,
          tool: { name: toolState.name, registered: Boolean(toolState.registered), error: toolState.error },
          changeWatch: guide.buildChangeWatchSnapshot(),
          starter: buildStarterSnapshot({ dataRoot, hubDir, starterConfig: starterCfg }),
          instructions: buildInstructionsSnapshot({ dataRoot, filePath, dshHome }),
        })
      } catch (err) {
        sendJson(res, 500, { ok: false, code: 'state_failed', error: errMsg(err) })
      }
    },
}, 'agentdocs-tree: state route')
}
