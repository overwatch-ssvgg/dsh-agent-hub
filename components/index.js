import * as AgentGuide from './AgentGuide/index.js'
import * as AgentDocsTree from './AgentDocsTree/index.js'
import * as DocMemory from './DocMemory/index.js'
export { resolveComponentsConfig, isComponentEnabled, COMPONENT_IDS } from './config.js'
export { parseDocHeader, collectDocMemoryCards, buildDocMemory, searchDocMemory } from './DocMemory/index.js'
export { DOC_INDEX_FALLBACK, buildDocIndexText, safeBuildDocIndexText } from './AgentDocsTree/index.js'
export { createAgentGuide } from './AgentGuide/index.js'
export { createAgentDocsTree } from './AgentDocsTree/index.js'

export function listComponents(enabledConfig) {
  return [AgentGuide.component, AgentDocsTree.component, DocMemory.component].map((c) => ({ ...c, enabled: enabledConfig ? enabledConfig[c.id] !== false : true }))
}

export function buildComponentSnapshots(input = {}) {
  return { components: listComponents(), agentGuide: AgentGuide.summarize(input), agentDocsTree: AgentDocsTree.summarize(input), docMemory: input.docMemory || null }
}
