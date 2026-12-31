// 组件开关配置解析（无依赖，供 shared/components 使用）。
export const COMPONENT_IDS = ['AgentGuide', 'AgentDocsTree', 'DocMemory']
const COMPONENT_ALIASES = {
  agentguide: 'AgentGuide', 'agent-guide': 'AgentGuide', guide: 'AgentGuide',
  agentdocstree: 'AgentDocsTree', 'agent-docs-tree': 'AgentDocsTree', 'agentdocs-tree': 'AgentDocsTree', docstree: 'AgentDocsTree',
  docmemory: 'DocMemory', 'doc-memory': 'DocMemory', memory: 'DocMemory',
}
function canonicalComponentId(key) {
  return COMPONENT_ALIASES[String(key || '').toLowerCase().replace(/[\s_]+/g, '-')] || COMPONENT_ALIASES[String(key || '').toLowerCase().replace(/[\s_-]+/g, '')] || null
}

export function resolveComponentsConfig(raw) {
  const config = { AgentGuide: true, AgentDocsTree: true, DocMemory: true }
  const errors = []
  if (raw === undefined || raw === null) return { config, errors }
  if (typeof raw === 'boolean') { for (const id of COMPONENT_IDS) config[id] = raw; return { config, errors } }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push({ code: 'invalid_config', message: 'config.components 必须是对象或布尔值' })
    return { config, errors }
  }
  for (const [key, val] of Object.entries(raw)) {
    const id = canonicalComponentId(key)
    if (!id) { errors.push({ code: 'invalid_config', message: 'config.components 未知组件：' + key }); continue }
    if (typeof val === 'boolean') config[id] = val
    else if (val && typeof val === 'object' && typeof val.enabled === 'boolean') config[id] = val.enabled
    else errors.push({ code: 'invalid_config', message: 'config.components.' + key + ' 必须是布尔值或 { enabled: boolean }' })
  }
  return { config, errors }
}

export function isComponentEnabled(config, id) {
  return !config || config[id] !== false
}
