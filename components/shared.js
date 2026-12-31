import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { createChangeWatcher, formatCounts, readWatchState, summarizeChanges, resolvePaths, INSTRUCTION_SUBDIR, INSTRUCTION_FILENAME, STATE_SUBDIR, STATE_FILENAMES } from './AgentGuide/change-watch.js'
import { isRefTextPath, extractDocRefs, resolveExistingRef, resolveRefCandidates, textMentionsPath } from './AgentDocsTree/hierarchy.js'
import { applyStarterMarkerToDiscovery, buildInstructionsSnapshot, buildStarterSnapshot, initializeFromTemplate, initializeInstructionsFromTemplate, isInsideDir, resolveStarterConfig } from './AgentGuide/starter.js'
import { resolveComponentsConfig } from './config.js'

const SECTION_NAME = 'dsh-agentdocs-tree:instructions'
const SECTION_ORDER = 20
const DOC_INDEX_SECTION_NAME = 'dsh-agentdocs-tree:doc-index'
const DOC_INDEX_SECTION_ORDER = 21
const CHANGE_WATCH_SECTION_NAME = 'dsh-agentdocs-tree:change-watch'
const CHANGE_WATCH_SECTION_ORDER = 22
const MAX_BYTES = 12 * 1024
// 心跳：内容没变也至少 5 分钟刷一次 evaluatedAt，体检才能区分「活着但没改」和「死了」
const HEARTBEAT_MS = 5 * 60 * 1000
// save 请求体上限：12 KB 正文经 JSON 转义后仍远小于此值
const BODY_LIMIT_BYTES = 256 * 1024
const TOOL_NAME = 'doc_route'
const READ_DEFAULT_BYTES = 128 * 1024
const READ_MAX_BYTES = 512 * 1024
const REGISTRY_TTL_MS = 30 * 1000
const LAYERS = ['system', 'instruction', 'routing', 'experience', 'workspace', 'artifact', 'tool']
// 通用默认值：只约定发现 README/AGENTS.md；具体目录与分层由配置（discovery.*）提供。
const DEFAULT_INCLUDE = ['**/README.md', '**/AGENTS.md']
const DEFAULT_EXCLUDE = ['node_modules', 'pnpm-store', '.git', 'dist', 'build', '__pycache__', '.venv', 'venv', 'cache', '缓存', '.ignored', 'logs', 'log', '_归档', 'templates']
const DEFAULT_ORPHAN_PATTERNS = ['**/README.md', '**/AGENTS.md']
const INDEX_BASENAME_RE = /^(readme(\.[^.]+)?|agents\.md)$/i
const FOLLOW_LINK_DEFAULT_MAX_DEPTH = 12
const FOLLOW_LINK_DEFAULT_MAX_FILES = 2000

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex')
const errMsg = (err) => String((err && err.message) || err)

// 去 BOM -> CRLF/CR 转 LF -> trim。宿主在渲染与准入前也 trim，口径必须一致。
const normalize = (raw) => raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
const toForward = (p) => String(p).replace(/\\/g, '/')
const toLowerForward = (p) => toForward(p).toLowerCase()
const clonePlain = (value) => JSON.parse(JSON.stringify(value))

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function decodeUtf8Strict(buf) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    return null
  }
}

function titleOf(text, fallback) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/)
  let firstLine = ''
  for (const line of lines) {
    const t = line.trim()
    if (t === '') continue
    if (firstLine === '') firstLine = t
    const m = /^#\s+(.+)$/.exec(t)
    if (m) return m[1].trim().slice(0, 80)
  }
  return firstLine.slice(0, 80) || fallback
}

function globToRegExp(glob) {
  const g = toForward(glob)
  let out = '^'
  for (let i = 0; i < g.length; i += 1) {
    const c = g[i]
    if (c === '*') {
      if (g[i + 1] === '*') {
        i += 1
        if (g[i + 1] === '/') {
          i += 1
          out += '(?:[^/]+/)*'
        } else {
          out += '.*'
        }
      } else {
        out += '[^/]*'
      }
    } else if (c === '?') {
      out += '[^/]'
    } else {
      out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  out += '$'
  return new RegExp(out, 'i')
}

function resolveConfigPath(input, base) {
  const s = String(input).trim()
  if (path.isAbsolute(s)) return path.resolve(s)
  return path.resolve(base || process.cwd(), s)
}

function classifyRel(rel, layerRules) {
  const sl = toLowerForward(rel)
  const base = sl.split('/').pop() || ''
  if (base === 'agents.md') return 'instruction'
  for (const rule of layerRules || []) {
    if (rule && typeof rule.pattern === 'string' && rule.layer && globToRegExp(rule.pattern).test(toForward(rel))) return rule.layer
  }
  return 'routing'
}

function classifyPathForRequired(absPath, ctx) {
  const dataRoot = ctx && ctx.dataRoot
  if (dataRoot) {
    const rel = path.relative(path.resolve(dataRoot), absPath)
    if (rel !== '' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)) return classifyRel(toForward(rel), ctx.layerRules)
  }
  const base = path.basename(absPath).toLowerCase()
  if (base === 'agents.md') return 'instruction'
  if (base === 'readme.md' || base.endsWith('.txt')) return 'routing'
  return 'routing'
}

function requiredEntryDefaults(id, descPath, existing, ctx) {
  const isAgents = path.basename(descPath).toLowerCase() === 'agents.md'
  const layer = existing && existing.layer ? existing.layer : (isAgents ? 'instruction' : (id === 'system' ? 'system' : classifyPathForRequired(path.resolve(descPath), ctx)))
  const owner = existing && existing.owner ? existing.owner : (isAgents ? 'dsh-agent-instructions' : 'dsh-agentdocs-tree')
  const injectedBy = existing && existing.injectedBy ? existing.injectedBy : (isAgents ? 'external' : (id === 'system' ? 'dsh-agentdocs-tree' : 'none'))
  return { layer, owner, injectedBy }
}

function normalizeRequiredDescriptor(id, value, existing, errors, ctx) {
  let raw
  if (typeof value === 'string') {
    raw = { path: value }
  } else if (isPlainObject(value)) {
    raw = value
  } else {
    errors.push({ code: 'invalid_config', id, message: 'discovery.required.' + id + ' 必须是路径字符串或对象' })
    return null
  }
  const base = existing ? clonePlain(existing) : {}
  const before = errors.length
  if (Object.prototype.hasOwnProperty.call(raw, 'path')) {
    if (typeof raw.path === 'string' && raw.path.trim() !== '') base.path = resolveConfigPath(raw.path, ctx && ctx.dataRoot)
    else errors.push({ code: 'invalid_config', id, message: 'discovery.required.' + id + '.path 必须是非空字符串' })
  } else if (typeof base.path !== 'string' || base.path.trim() === '') {
    errors.push({ code: 'invalid_config', id, message: 'discovery.required.' + id + ' 缺少 path' })
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'layer')) {
    if (typeof raw.layer === 'string' && LAYERS.includes(raw.layer)) base.layer = raw.layer
    else errors.push({ code: 'invalid_config', id, message: 'discovery.required.' + id + '.layer 非法' })
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'owner')) {
    if (typeof raw.owner === 'string' && raw.owner.trim() !== '') base.owner = raw.owner.trim()
    else errors.push({ code: 'invalid_config', id, message: 'discovery.required.' + id + '.owner 必须是非空字符串' })
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'injectedBy')) {
    if (typeof raw.injectedBy === 'string' && raw.injectedBy.trim() !== '') base.injectedBy = raw.injectedBy.trim()
    else errors.push({ code: 'invalid_config', id, message: 'discovery.required.' + id + '.injectedBy 必须是非空字符串' })
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'aliases')) {
    if (Array.isArray(raw.aliases) && raw.aliases.every((a) => typeof a === 'string' && a.trim() !== '')) base.aliases = raw.aliases.map((a) => a.trim())
    else errors.push({ code: 'invalid_config', id, message: 'discovery.required.' + id + '.aliases 必须是字符串数组' })
  }
  for (const key of ['injected', 'editable']) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) {
      if (typeof raw[key] === 'boolean') base[key] = raw[key]
      else errors.push({ code: 'invalid_config', id, message: 'discovery.required.' + id + '.' + key + ' 必须是布尔值' })
    }
  }
  if (errors.length > before) return null
  const defaults = requiredEntryDefaults(id, base.path, existing, ctx)
  return {
    path: base.path,
    layer: base.layer || defaults.layer,
    owner: base.owner || defaults.owner,
    injectedBy: base.injectedBy || defaults.injectedBy,
    aliases: Array.isArray(base.aliases) ? base.aliases : [],
    injected: base.injected === true,
    editable: base.editable === true,
  }
}

function defaultDiscoveryConfig(ctx) {
  return {
    roots: [],
    include: DEFAULT_INCLUDE.slice(),
    exclude: DEFAULT_EXCLUDE.slice(),
    required: clonePlain(ctx.baseRequired),
    layerOverrides: {},
    layerRules: [],
    followLinks: true,
    followMaxDepth: FOLLOW_LINK_DEFAULT_MAX_DEPTH,
    followMaxFiles: FOLLOW_LINK_DEFAULT_MAX_FILES,
    orphanPatterns: DEFAULT_ORPHAN_PATTERNS.slice(),
  }
}

function resolveDiscoveryConfig(input, errors, ctx) {
  const defaults = defaultDiscoveryConfig(ctx)
  if (input === undefined) return defaults
  if (!isPlainObject(input)) {
    errors.push({ code: 'invalid_config', message: 'config.discovery 必须是对象' })
    return defaults
  }
  const local = []
  const out = defaultDiscoveryConfig(ctx)
  if (Object.prototype.hasOwnProperty.call(input, 'roots')) {
    if (!Array.isArray(input.roots)) {
      local.push({ code: 'invalid_config', message: 'discovery.roots 必须是数组' })
    } else {
      const roots = []
      for (let i = 0; i < input.roots.length; i += 1) {
        const r = input.roots[i]
        if (typeof r !== 'string' || r.trim() === '') {
          local.push({ code: 'invalid_config', message: 'discovery.roots[' + i + '] 必须是非空目录路径' })
          continue
        }
        const resolved = resolveConfigPath(r, ctx.dataRoot)
        let ok = false
        try { ok = fs.statSync(resolved).isDirectory() } catch { ok = false }
        if (!ok) local.push({ code: 'invalid_config', path: toForward(resolved), message: 'discovery.roots[' + i + '] 不存在或不是目录' })
        else roots.push(toForward(resolved))
      }
      if (local.length === 0) out.roots = roots
    }
  }
  for (const key of ['include', 'exclude']) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue
    const arr = input[key]
    if (!Array.isArray(arr) || !arr.every((s) => typeof s === 'string' && s.trim() !== '')) {
      local.push({ code: 'invalid_config', message: 'discovery.' + key + ' 必须是字符串数组' })
    } else {
      out[key] = arr.map((s) => s.trim())
    }
  }
  if (Object.prototype.hasOwnProperty.call(input, 'layerRules')) {
    if (!Array.isArray(input.layerRules)) {
      local.push({ code: 'invalid_config', message: 'discovery.layerRules 必须是数组' })
    } else {
      for (let i = 0; i < input.layerRules.length; i += 1) {
        const rule = input.layerRules[i]
        if (!isPlainObject(rule) || typeof rule.pattern !== 'string' || rule.pattern.trim() === '' || typeof rule.layer !== 'string' || !LAYERS.includes(rule.layer)) {
          local.push({ code: 'invalid_config', message: 'discovery.layerRules[' + i + '] 需要非空 pattern 与合法 layer' })
          continue
        }
        try { globToRegExp(rule.pattern.trim()) } catch { local.push({ code: 'invalid_config', message: 'discovery.layerRules[' + i + '].pattern 无效' }); continue }
        out.layerRules.push({ pattern: rule.pattern.trim(), layer: rule.layer })
      }
    }
  }
  const localCtx = Object.assign({}, ctx, { layerRules: out.layerRules })
  if (Object.prototype.hasOwnProperty.call(input, 'required')) {
    if (!isPlainObject(input.required)) {
      local.push({ code: 'invalid_config', message: 'discovery.required 必须是对象' })
    } else {
      for (const [id, val] of Object.entries(input.required)) {
        if (id.trim() === '') {
          local.push({ code: 'invalid_config', message: 'discovery.required 的 id 不能为空' })
          continue
        }
        if (val === null || val === false) {
          delete out.required[id]
          continue
        }
        const existing = out.required[id]
        const norm = normalizeRequiredDescriptor(id, val, existing, local, localCtx)
        if (norm) out.required[id] = norm
      }
    }
  }
  if (Object.prototype.hasOwnProperty.call(input, 'layerOverrides')) {
    if (!isPlainObject(input.layerOverrides)) {
      local.push({ code: 'invalid_config', message: 'discovery.layerOverrides 必须是对象' })
    } else {
      for (const [k, v] of Object.entries(input.layerOverrides)) {
        if (typeof v !== 'string' || !LAYERS.includes(v)) {
          local.push({ code: 'invalid_config', message: 'discovery.layerOverrides[' + k + '] 必须是合法 layer' })
        } else if (k.trim() === '') {
          local.push({ code: 'invalid_config', message: 'discovery.layerOverrides 的键不能为空' })
        } else {
          out.layerOverrides[k] = v
        }
      }
    }
  }
  if (Object.prototype.hasOwnProperty.call(input, 'followLinks')) {
    if (typeof input.followLinks === 'boolean') out.followLinks = input.followLinks
    else local.push({ code: 'invalid_config', message: 'discovery.followLinks 必须是布尔值' })
  }
  if (Object.prototype.hasOwnProperty.call(input, 'followMaxDepth')) {
    if (Number.isInteger(input.followMaxDepth) && input.followMaxDepth >= 0 && input.followMaxDepth <= 64) out.followMaxDepth = input.followMaxDepth
    else local.push({ code: 'invalid_config', message: 'discovery.followMaxDepth 必须是 0–64 的整数' })
  }
  if (Object.prototype.hasOwnProperty.call(input, 'followMaxFiles')) {
    if (Number.isInteger(input.followMaxFiles) && input.followMaxFiles >= 1 && input.followMaxFiles <= 10000) out.followMaxFiles = input.followMaxFiles
    else local.push({ code: 'invalid_config', message: 'discovery.followMaxFiles 必须是 1–10000 的整数' })
  }
  if (Object.prototype.hasOwnProperty.call(input, 'orphanPatterns')) {
    const arr = input.orphanPatterns
    if (!Array.isArray(arr) || !arr.every((s) => typeof s === 'string' && s.trim() !== '')) {
      local.push({ code: 'invalid_config', message: 'discovery.orphanPatterns 必须是字符串数组' })
    } else {
      const patterns = []
      for (let i = 0; i < arr.length; i += 1) {
        const pat = arr[i].trim()
        try { globToRegExp(pat) } catch { local.push({ code: 'invalid_config', message: 'discovery.orphanPatterns[' + i + '] 无效' }); continue }
        patterns.push(pat)
      }
      if (local.length === 0) out.orphanPatterns = patterns
    }
  }
  if (local.length > 0) {
    errors.push(...local)
    return defaults
  }
  return out
}

function resolveChangeWatchConfig(input, errors, ctx) {
  const makeDefaults = () => {
    const stateDir = path.join(ctx.hubDir, STATE_SUBDIR)
    const stateFile = path.join(stateDir, STATE_FILENAMES.state)
    return {
      enabled: false,
      dataRoot: ctx.dataRoot,
      stateFile,
      ledgerFile: path.join(stateDir, STATE_FILENAMES.ledger),
      recentFile: path.join(stateDir, STATE_FILENAMES.recent),
      watchStateFile: path.join(stateDir, STATE_FILENAMES.watchState),
      groups: undefined,
      deps: undefined,
    }
  }
  const defaults = makeDefaults()
  if (input === undefined) return defaults
  if (!isPlainObject(input)) {
    errors.push({ code: 'invalid_config', message: 'config.changeWatch 必须是对象' })
    return defaults
  }
  const local = []
  const out = makeDefaults()
  if (Object.prototype.hasOwnProperty.call(input, 'enabled')) {
    if (typeof input.enabled === 'boolean') out.enabled = input.enabled
    else local.push({ code: 'invalid_config', message: 'changeWatch.enabled 必须是布尔值' })
  }
  if (Object.prototype.hasOwnProperty.call(input, 'dataRoot')) {
    if (typeof input.dataRoot === 'string' && input.dataRoot.trim() !== '') out.dataRoot = resolveConfigPath(input.dataRoot, ctx.dataRoot)
    else local.push({ code: 'invalid_config', message: 'changeWatch.dataRoot 必须是非空字符串' })
  }
  const fileKeys = [['stateFile', 'stateFile'], ['ledgerFile', 'ledgerFile'], ['recentFile', 'recentFile']]
  for (const [key, prop] of fileKeys) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue
    if (typeof input[key] === 'string' && input[key].trim() !== '') out[prop] = resolveConfigPath(input[key], ctx.hubDir)
    else local.push({ code: 'invalid_config', message: 'changeWatch.' + key + ' 必须是非空字符串' })
  }
  if (input.stateFile !== undefined && typeof input.stateFile === 'string' && input.stateFile.trim() !== '') {
    out.watchStateFile = path.join(path.dirname(out.stateFile), STATE_FILENAMES.watchState)
  }
  if (Object.prototype.hasOwnProperty.call(input, 'groups')) {
    if (!Array.isArray(input.groups)) {
      local.push({ code: 'invalid_config', message: 'changeWatch.groups 必须是数组' })
    } else {
      const groups = []
      for (let i = 0; i < input.groups.length; i += 1) {
        const g = input.groups[i]
        if (!isPlainObject(g)) { local.push({ code: 'invalid_config', message: 'changeWatch.groups[' + i + '] 必须是对象' }); continue }
        const category = typeof g.category === 'string' ? g.category.trim() : ''
        if (category === '') { local.push({ code: 'invalid_config', message: 'changeWatch.groups[' + i + '].category 必须是非空字符串' }); continue }
        const ng = { category }
        if (typeof g.id === 'string' && g.id.trim() !== '') ng.id = g.id.trim()
        let bad = false
        for (const key of ['files', 'globs', 'dirs']) {
          if (g[key] === undefined) continue
          if (!Array.isArray(g[key]) || !g[key].every((v) => typeof v === 'string' && v.trim() !== '')) {
            local.push({ code: 'invalid_config', message: 'changeWatch.groups[' + i + '].' + key + ' 必须是非空字符串数组' })
            bad = true
          } else {
            ng[key] = g[key].map((v) => v.trim())
          }
        }
        if (g.mirrors !== undefined) {
          if (!Array.isArray(g.mirrors)) {
            local.push({ code: 'invalid_config', message: 'changeWatch.groups[' + i + '].mirrors 必须是数组' })
            bad = true
          } else {
            const mirrors = []
            for (let j = 0; j < g.mirrors.length; j += 1) {
              const m = g.mirrors[j]
              if (!isPlainObject(m) || typeof m.from !== 'string' || m.from.trim() === '' || typeof m.to !== 'string' || m.to.trim() === '') {
                local.push({ code: 'invalid_config', message: 'changeWatch.groups[' + i + '].mirrors[' + j + '] 需要非空 from/to' })
                bad = true
                continue
              }
              const nm = { from: m.from.trim(), to: m.to.trim() }
              if (typeof m.category === 'string' && m.category.trim() !== '') nm.category = m.category.trim()
              mirrors.push(nm)
            }
            if (mirrors.length > 0) ng.mirrors = mirrors
          }
        }
        if (!bad) groups.push(ng)
      }
      out.groups = groups
    }
  }
  if (Object.prototype.hasOwnProperty.call(input, 'deps')) {
    if (!isPlainObject(input.deps) || typeof input.deps.profileDir !== 'string' || input.deps.profileDir.trim() === '') {
      local.push({ code: 'invalid_config', message: 'changeWatch.deps.profileDir 必须是非空字符串' })
    } else {
      out.deps = { profileDir: input.deps.profileDir.trim() }
    }
  }
  if (local.length > 0) {
    errors.push(...local)
    return defaults
  }
  return out
}

function resolveConfig(rawConfig) {
  const configErrors = []
  let raw = {}
  if (rawConfig === undefined || rawConfig === null) raw = {}
  else if (isPlainObject(rawConfig)) raw = rawConfig
  else {
    configErrors.push({ code: 'invalid_config', message: 'config 必须是对象' })
    raw = {}
  }
  const basePaths = resolvePaths()
  let dataRoot = basePaths.root
  if (Object.prototype.hasOwnProperty.call(raw, 'dataRoot')) {
    if (typeof raw.dataRoot === 'string' && raw.dataRoot.trim() !== '') dataRoot = resolveConfigPath(raw.dataRoot, basePaths.root)
    else configErrors.push({ code: 'invalid_config', message: 'config.dataRoot 必须是非空字符串' })
  }
  let hubDir = basePaths.hubDir
  if (Object.prototype.hasOwnProperty.call(raw, 'hubDir')) {
    if (typeof raw.hubDir === 'string' && raw.hubDir.trim() !== '') hubDir = resolveConfigPath(raw.hubDir, dataRoot)
    else configErrors.push({ code: 'invalid_config', message: 'config.hubDir 必须是非空字符串' })
  }
  const defaultFile = path.join(hubDir, INSTRUCTION_SUBDIR, INSTRUCTION_FILENAME)
  let filePath = defaultFile
  let attemptedFile = null
  if (Object.prototype.hasOwnProperty.call(raw, 'file')) {
    if (typeof raw.file === 'string' && raw.file.trim() !== '') {
      filePath = resolveConfigPath(raw.file, hubDir)
      attemptedFile = filePath
    } else {
      configErrors.push({ code: 'invalid_config', message: 'config.file 必须是非空字符串' })
    }
  }
  if (path.basename(filePath).toLowerCase() === 'agents.md') {
    configErrors.push({
      code: 'ownership_conflict', id: 'system', path: toForward(filePath),
      message: 'AGENTS.md 只能由 dsh-agent-instructions 管理，不能作为本插件注入文件',
    })
    filePath = defaultFile
  }
  const compResolved = resolveComponentsConfig(raw.components)
  for (const e of compResolved.errors) configErrors.push(e)
  const components = compResolved.config
  const docsCfg = {}
  if (Object.prototype.hasOwnProperty.call(raw, 'docs')) {
    if (isPlainObject(raw.docs)) {
      for (const [k, v] of Object.entries(raw.docs)) {
        if (typeof v === 'string' && v.trim() !== '') docsCfg[k] = resolveConfigPath(v, dataRoot)
        else configErrors.push({ code: 'invalid_config', message: 'config.docs.' + k + ' 必须是非空字符串' })
      }
    } else {
      configErrors.push({ code: 'invalid_config', message: 'config.docs 必须是对象' })
    }
  }
  const baseRequired = {
    system: { path: filePath, layer: 'system', owner: 'dsh-agentdocs-tree', injectedBy: 'dsh-agentdocs-tree' },
  }
  const discovery = resolveDiscoveryConfig(raw.discovery, configErrors, { dataRoot, baseRequired })
  if (Object.prototype.hasOwnProperty.call(discovery.required, 'system')) discovery.required.system.path = filePath
  for (const id of Object.keys(docsCfg)) {
    if (Object.prototype.hasOwnProperty.call(discovery.required, id)) discovery.required[id].path = docsCfg[id]
  }
  const starter = resolveStarterConfig(raw.starter, configErrors, { dataRoot })
  applyStarterMarkerToDiscovery(discovery, { dataRoot, hubDir, autoDiscover: starter.autoDiscover })
  const changeWatch = resolveChangeWatchConfig(raw.changeWatch, configErrors, { dataRoot, hubDir, basePaths })
  return { filePath, docsCfg, discovery, configErrors, changeWatch, dataRoot, hubDir, dshHome: basePaths.dsh, attemptedFile, starter, components }
}
function readDshVersion() {
  const cands = []
  if (process.env.DSH_INSTALL_DIR) {
    cands.push(path.join(process.env.DSH_INSTALL_DIR, 'package.json'))
    cands.push(path.join(process.env.DSH_INSTALL_DIR, '..', 'package.json'))
  }
  if (process.resourcesPath) {
    cands.push(path.join(process.resourcesPath, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
    cands.push(path.join(process.resourcesPath, 'app.asar', 'package.json'))
  }
  for (const p of cands) {
    try {
      const v = JSON.parse(fs.readFileSync(p, 'utf8')).version
      if (typeof v === 'string' && v) return v
    } catch { /* 下一个 */ }
  }
  return null
}

function truncateUtf8Safe(text, maxBytes) {
  const buf = Buffer.from(text, 'utf8')
  if (buf.length <= maxBytes) return { text, bytes: buf.length, overLimit: false }
  let end = maxBytes
  while (end > 0 && (buf[end] & 0b11000000) === 0b10000000) end -= 1
  const sliced = buf.subarray(0, end).toString('utf8').trimEnd()
  return { text: sliced, bytes: Buffer.byteLength(sliced, 'utf8'), overLimit: true }
}

function sliceUtf8Safe(buf, maxBytes) {
  let end = Math.min(maxBytes, buf.length)
  while (end > 0 && end < buf.length && (buf[end] & 0b11000000) === 0b10000000) end -= 1
  return buf.subarray(0, end).toString('utf8')
}

function localStamp(date) {
  const pad = (n) => String(n).padStart(2, '0')
  return String(date.getFullYear()) + pad(date.getMonth() + 1) + pad(date.getDate()) + '-' +
    pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds())
}

/** 取 Host 头里的主机名（去端口，支持 [::1]:port）。 */
function hostnameOf(hostHeader) {
  if (typeof hostHeader !== 'string') return ''
  const h = hostHeader.trim().toLowerCase()
  if (h === '') return ''
  if (h.startsWith('[')) {
    const end = h.indexOf(']')
    return end === -1 ? '' : h.slice(1, end)
  }
  const colon = h.indexOf(':')
  return colon === -1 ? h : h.slice(0, colon)
}

function isLoopbackHost(hostHeader) {
  const host = hostnameOf(hostHeader)
  return host === '127.0.0.1' || host === 'localhost' || host === '::1'
}

function isLoopbackAddress(addr) {
  if (typeof addr !== 'string' || addr === '') return false
  const a = addr.toLowerCase()
  return a === '::1' || a.startsWith('127.') || a.startsWith('::ffff:127.')
}

function isSameOrigin(request) {
  const headers = request.headers || {}
  const host = typeof headers.host === 'string' ? headers.host.trim().toLowerCase() : ''
  const origin = headers.origin
  if (origin !== undefined && origin !== null && origin !== '') {
    if (typeof origin !== 'string' || origin === 'null') return false
    let withOrigin
    try { withOrigin = new URL(origin) } catch { return false }
    if (withOrigin.protocol !== 'http:' && withOrigin.protocol !== 'https:') return false
    if (withOrigin.host.toLowerCase() !== host) return false
  }
  const site = headers['sec-fetch-site']
  if (typeof site === 'string' && site !== '' && site.toLowerCase() !== 'same-origin') return false
  return true
}

function isJsonContentType(request) {
  const raw = (request.headers && request.headers['content-type']) || ''
  return String(raw).split(';')[0].trim().toLowerCase() === 'application/json'
}

function readBody(request, limitBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let done = false
    request.on('data', (chunk) => {
      if (done) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
      size += buf.length
      if (size > limitBytes) {
        done = true
        reject(Object.assign(new Error('request body too large'), { code: 'body_too_large' }))
        return
      }
      chunks.push(buf)
    })
    request.on('end', () => {
      if (done) return
      done = true
      resolve(Buffer.concat(chunks))
    })
    request.on('error', (error) => {
      if (done) return
      done = true
      reject(error)
    })
  })
}

function sendJson(response, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  response.writeHead(status, Object.assign({}, JSON_HEADERS, { 'content-length': body.length }))
  response.end(body)
}

function sendMethodNotAllowed(response, allow) {
  sendJson(response, 405, { ok: false, code: 'method_not_allowed', error: 'method not allowed', allow })
}

const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
function compareEntries(a, b) {
  return (Number(b.required) - Number(a.required)) || cmpStr(a.layer, b.layer) || cmpStr(a.id, b.id)
}

function clampInt(value, def, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return def
  const n = Math.floor(value)
  if (n < min) return min
  if (n > max) return max
  return n
}

function emptyCountsByLayer() {
  const out = {}
  for (const layer of LAYERS) out[layer] = 0
  return out
}

function pickMeta(entry) {
  return {
    id: entry.id,
    aliases: entry.aliases.slice(),
    title: entry.title,
    path: entry.path,
    layer: entry.layer,
    owner: entry.owner,
    injectedBy: entry.injectedBy,
    required: entry.required,
    exists: entry.exists,
    bytes: entry.bytes,
    mtimeMs: entry.mtimeMs,
    sha256: entry.sha256,
    error: entry.error,
    source: entry.source || (entry.required ? 'required' : 'glob'),
    kind: entry.kind || (entry.exists ? 'text' : 'unknown'),
    readable: entry.readable !== false && entry.kind !== 'binary',
    depth: entry.depth === undefined ? null : entry.depth,
    parentIds: Array.isArray(entry.parentIds) ? entry.parentIds.slice() : [],
    childIds: Array.isArray(entry.childIds) ? entry.childIds.slice() : [],
  }
}

export function createSerialQueue() {
  let tail = Promise.resolve()
  return function enqueueSave(task) {
    const run = tail.then(task)
    tail = run.then(() => undefined, () => undefined)
    return run
  }
}

export { SECTION_NAME, SECTION_ORDER, DOC_INDEX_SECTION_NAME, DOC_INDEX_SECTION_ORDER, CHANGE_WATCH_SECTION_NAME, CHANGE_WATCH_SECTION_ORDER, MAX_BYTES, HEARTBEAT_MS, BODY_LIMIT_BYTES, TOOL_NAME, READ_DEFAULT_BYTES, READ_MAX_BYTES, REGISTRY_TTL_MS, LAYERS, DEFAULT_INCLUDE, DEFAULT_EXCLUDE, DEFAULT_ORPHAN_PATTERNS, INDEX_BASENAME_RE, FOLLOW_LINK_DEFAULT_MAX_DEPTH, FOLLOW_LINK_DEFAULT_MAX_FILES, JSON_HEADERS, sha256, errMsg, normalize, toForward, toLowerForward, clonePlain, isPlainObject, decodeUtf8Strict, titleOf, globToRegExp, resolveConfigPath, classifyRel, classifyPathForRequired, requiredEntryDefaults, normalizeRequiredDescriptor, defaultDiscoveryConfig, resolveDiscoveryConfig, resolveChangeWatchConfig, resolveConfig, readDshVersion, truncateUtf8Safe, sliceUtf8Safe, localStamp, hostnameOf, isLoopbackHost, isLoopbackAddress, isSameOrigin, isJsonContentType, readBody, sendJson, sendMethodNotAllowed, cmpStr, compareEntries, clampInt, emptyCountsByLayer, pickMeta }

export function registerWebRoute(ctx, route, label) {
  if (!ctx || !ctx.webServer || typeof ctx.webServer.register !== 'function') return undefined
  const registerOne = (r, l) => ctx.effect(() => ctx.webServer.register(r), l)
  const primary = registerOne(route, label)
  const p = route && typeof route.path === 'string' ? route.path : ''
  if (!p.startsWith('/api/agentdocs-tree/')) return primary
  const legacy = '/api/agent-guide/' + p.slice('/api/agentdocs-tree/'.length)
  const secondary = registerOne({ ...route, path: legacy }, label + ' (legacy /api/agent-guide alias)')
  return [primary, secondary]
}
