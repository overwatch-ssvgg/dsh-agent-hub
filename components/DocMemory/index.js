// DocMemory 组件：把文档四行头（职责/不负责/真源/改完验证）与索引解析成可检索的文档型记忆卡片。
// 口径（2026-12-31）：只有文档扩展名（.md/.markdown/.mdx/.txt/.rst）计入文档覆盖率；
// system/instruction 层的提示文档按 README 约定豁免四行头；README 链接带入的 .cmd/.mjs/.json 等
// 非文档链接产物单列统计，不进入覆盖率与缺头清单。
import fs from 'node:fs'
import path from 'node:path'

export const component = {
  id: 'DocMemory',
  name: 'DocMemory',
  displayName: 'DocMemory',
  role: '解析文档四行头与索引，生成可检索文档记忆卡片；区分文档与链接产物并应用提示文档豁免',
  compatibility: { packageName: 'dsh-agentdocs-tree' },
}

export const DOCUMENT_EXTENSIONS = Object.freeze(['.md', '.markdown', '.mdx', '.txt', '.rst'])
export const EXEMPT_LAYERS = Object.freeze(['system', 'instruction'])

const FIELD_LABELS = {
  职责: 'responsibility',
  不负责: 'notResponsible',
  真源: 'truth',
  改完验证: 'verify',
}

export function parseDocHeader(text) {
  const lines = String(text || '').split(/\r?\n/)
  let title = ''
  const fields = {}
  for (let i = 0; i < Math.min(lines.length, 30); i++) {
    const line = lines[i]
    if (!title) {
      const h = /^\s{0,3}#{1,6}\s+(.+?)\s*$/.exec(line)
      if (h) title = h[1].trim()
    }
    let m = /^\s*>\s*\*\*(职责|不负责|真源|改完验证)\*\*\s*[:：]\s*(.*)$/.exec(line)
    if (!m) m = /^\s*>\s*(职责|不负责|真源|改完验证)\s*[:：]\s*(.*)$/.exec(line)
    if (m) fields[FIELD_LABELS[m[1]]] = m[2].trim()
  }
  const present = Object.keys(FIELD_LABELS).filter((k) => fields[FIELD_LABELS[k]] !== undefined)
  return {
    title,
    fields,
    present,
    full: present.length === 4,
    missing: Object.keys(FIELD_LABELS).map((k) => FIELD_LABELS[k]).filter((k) => fields[k] === undefined),
  }
}

function resolveEntryPath(entry, dataRoot) {
  if (entry && typeof entry.path === 'string' && entry.path.trim() !== '') {
    return path.isAbsolute(entry.path) ? entry.path : path.resolve(dataRoot || '.', entry.path)
  }
  if (entry && typeof entry.abs === 'string' && entry.abs.trim() !== '') return entry.abs
  return ''
}

export function classifyDocMemoryEntry(entry) {
  const rawPath = (entry && typeof entry.path === 'string' && entry.path.trim()) || (entry && typeof entry.abs === 'string' && entry.abs.trim()) || ''
  const ext = path.extname(rawPath).toLowerCase() || '(none)'
  const layer = String((entry && entry.layer) || '').trim().toLowerCase()
  const isDocument = DOCUMENT_EXTENSIONS.includes(ext)
  return { path: rawPath, ext, layer, isDocument, exemptFromHeader: isDocument && EXEMPT_LAYERS.includes(layer) }
}

export function collectDocMemoryCards(entries, { dataRoot = '.', readLimitBytes = 16384 } = {}) {
  const cards = []
  for (const entry of entries || []) {
    if (!entry || entry.exists === false) continue
    if (entry.kind && entry.kind === 'binary') continue
    const cls = classifyDocMemoryEntry(entry)
    if (!cls.isDocument) continue // 非文档链接产物由 buildDocMemory 单列，不生成文档卡片
    const abs = resolveEntryPath(entry, dataRoot)
    let text = ''
    let readError = null
    try {
      const fd = fs.openSync(abs, 'r')
      try { const buf = Buffer.alloc(readLimitBytes); const n = fs.readSync(fd, buf, 0, readLimitBytes, 0); text = buf.subarray(0, n).toString('utf8') } finally { fs.closeSync(fd) }
    } catch (err) { readError = err && err.message ? err.message : String(err) }
    const header = parseDocHeader(text)
    cards.push({
      id: entry.id,
      title: header.title || entry.title || entry.id,
      layer: entry.layer || '',
      path: entry.path || abs,
      exists: entry.exists !== false,
      documentType: 'document',
      exemptFromHeader: cls.exemptFromHeader,
      links: Array.isArray(entry.refs) ? entry.refs.length : 0,
      hasMetadata: header.present.length > 0,
      fullMetadata: header.full,
      missing: header.missing,
      responsibility: header.fields.responsibility || '',
      notResponsible: header.fields.notResponsible || '',
      truth: header.fields.truth || '',
      verify: header.fields.verify || '',
      readError,
    })
  }
  return cards
}

export function buildDocMemory(entries, opts = {}) {
  const all = Array.isArray(entries) ? entries : []
  const documents = []
  const nonDocuments = []
  for (const entry of all) {
    if (!entry || entry.exists === false) continue
    if (entry.kind && entry.kind === 'binary') continue
    const cls = classifyDocMemoryEntry(entry)
    if (cls.isDocument) documents.push(entry)
    else nonDocuments.push({ entry, cls })
  }
  const cards = collectDocMemoryCards(documents, opts)
  const layers = {}
  let full = 0, partial = 0, missing = 0, exempt = 0, links = 0
  const missingIds = []
  const incomplete = []
  for (const card of cards) {
    const layer = card.layer || 'unknown'
    if (!layers[layer]) layers[layer] = { total: 0, full: 0, partial: 0, missing: 0, exempt: 0 }
    layers[layer].total++
    links += card.links
    if (card.exemptFromHeader) { exempt++; layers[layer].exempt++; continue }
    if (card.fullMetadata) { full++; layers[layer].full++ }
    else {
      if (card.hasMetadata) { partial++; layers[layer].partial++ }
      else { missing++; layers[layer].missing++; if (missingIds.length < 12) missingIds.push(card.id) }
      incomplete.push({
        id: card.id,
        title: card.title,
        layer: card.layer,
        path: card.path,
        hasMetadata: card.hasMetadata,
        missing: card.missing,
      })
    }
  }
  const editableTotal = full + partial + missing
  const nonDocByExtension = {}
  for (const { cls } of nonDocuments) nonDocByExtension[cls.ext] = (nonDocByExtension[cls.ext] || 0) + 1
  return {
    component: 'DocMemory',
    total: cards.length,
    documentsTotal: cards.length,
    editableDocumentsTotal: editableTotal,
    fullMetadata: full,
    partialMetadata: partial,
    missingMetadata: missing,
    exemptDocuments: exempt,
    nonDocumentLinks: {
      total: nonDocuments.length,
      byExtension: nonDocByExtension,
      sample: nonDocuments.slice(0, 12).map(({ entry, cls }) => ({
        id: entry.id,
        layer: entry.layer || '',
        path: entry.path || '',
        ext: cls.ext,
      })),
    },
    linkCount: links,
    coveragePct: editableTotal ? Math.round((full / editableTotal) * 1000) / 10 : 100,
    byLayer: layers,
    missingSample: missingIds,
    incomplete,
    readErrors: cards.filter((c) => c.readError).length,
    policy: {
      documentExtensions: DOCUMENT_EXTENSIONS.slice(),
      exemptLayers: EXEMPT_LAYERS.slice(),
      exemptPromptDocuments: true,
      nonDocumentLinksExcludedFromCoverage: true,
    },
  }
}

export function searchDocMemory(entries, query, { dataRoot = '.', limit = 10 } = {}) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return []
  const terms = q.split(/\s+/).filter(Boolean)
  return collectDocMemoryCards(entries, { dataRoot })
    .map((card) => {
      const hay = [card.id, card.title, card.layer, card.path, card.responsibility, card.notResponsible, card.truth, card.verify].join(' ').toLowerCase()
      let score = 0
      for (const t of terms) { if (hay.includes(t)) score++ }
      return { card, score }
    })
    .filter((x) => x.score === terms.length)
    .sort((a, b) => b.score - a.score || a.card.id.localeCompare(b.card.id))
    .slice(0, Math.max(1, limit))
    .map((x) => x.card)
}
