import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { isRefTextPath, extractDocRefs, resolveExistingRef, resolveRefCandidates, textMentionsPath } from './hierarchy.js'
import { applyStarterMarkerToDiscovery, buildStarterSnapshot, initializeFromTemplate, isInsideDir } from '../AgentGuide/starter.js'
import { SECTION_NAME, SECTION_ORDER, DOC_INDEX_SECTION_NAME, DOC_INDEX_SECTION_ORDER, CHANGE_WATCH_SECTION_NAME, CHANGE_WATCH_SECTION_ORDER, MAX_BYTES, HEARTBEAT_MS, BODY_LIMIT_BYTES, TOOL_NAME, READ_DEFAULT_BYTES, READ_MAX_BYTES, REGISTRY_TTL_MS, LAYERS, DEFAULT_INCLUDE, DEFAULT_EXCLUDE, DEFAULT_ORPHAN_PATTERNS, INDEX_BASENAME_RE, FOLLOW_LINK_DEFAULT_MAX_DEPTH, FOLLOW_LINK_DEFAULT_MAX_FILES, JSON_HEADERS, sha256, errMsg, normalize, toForward, toLowerForward, clonePlain, isPlainObject, decodeUtf8Strict, titleOf, globToRegExp, resolveConfigPath, classifyRel, classifyPathForRequired, requiredEntryDefaults, normalizeRequiredDescriptor, defaultDiscoveryConfig, resolveDiscoveryConfig, resolveChangeWatchConfig, resolveConfig, readDshVersion, truncateUtf8Safe, sliceUtf8Safe, localStamp, hostnameOf, isLoopbackHost, isLoopbackAddress, isSameOrigin, isJsonContentType, readBody, sendJson, sendMethodNotAllowed, cmpStr, compareEntries, clampInt, emptyCountsByLayer, pickMeta, createSerialQueue, registerWebRoute } from '../shared.js'
// AgentDocsTree 组件：文档/README/AGENTS 分层树与 doc_route 查询校验。
export const component = {
  id: 'AgentDocsTree',
  name: 'AgentDocsTree',
  displayName: 'AgentDocsTree',
  role: '文档树发现、层级、本地链接跟随、校验与 doc_route',
  compatibility: { packageName: 'dsh-agentdocs-tree' },
}

export function describe() {
  return { ...component }
}

export function summarize({ documents = [], hierarchy = {}, validation = {}, discovery = {} } = {}) {
  return {
    id: component.id,
    documents: documents.length,
    linked: hierarchy.linked || 0,
    total: hierarchy.total || documents.length,
    errors: Array.isArray(validation.errors) ? validation.errors.length : 0,
    warnings: Array.isArray(validation.warnings) ? validation.warnings.length : 0,
    scannedAt: discovery.scannedAt || null,
  }
}


export const DOC_INDEX_FALLBACK = '文档体系暂不可用：可用 doc_route validate 查看；正文不进入系统提示。'

export function buildDocIndexText(registry) {
  if (!registry || !Array.isArray(registry.entries)) throw new Error('registry unavailable')
  const requiredIds = registry.entries.filter((e) => e && e.required).map((e) => String(e.id))
  const head = '文档体系：用 doc_route（list/route/tree/read/validate/register）沿 system→README/AGENTS→anything 查询。'
  const total = registry.entries.length
  const tail = '；当前已发现 ' + total + ' 篇。正文按需 read，不进入系统提示。'
  let text = requiredIds.length > 0
    ? head + '入口 id：' + requiredIds.join('/') + tail
    : head + '当前已发现 ' + total + ' 篇。正文按需 read，不进入系统提示。'
  if (Buffer.byteLength(text, 'utf8') > 512) {
    text = '文档体系：用 doc_route 查询；入口 id：' + requiredIds.join('/') + '；当前已发现 ' + total + ' 篇。正文按需 read，不进入系统提示。'
  }
  if (Buffer.byteLength(text, 'utf8') > 512) {
    text = '文档体系：用 doc_route 查询；当前已发现 ' + total + ' 篇。正文按需 read，不进入系统提示。'
  }
  if (Buffer.byteLength(text, 'utf8') > 512) throw new Error('doc index exceeds 512 bytes')
  return text
}

export function safeBuildDocIndexText(getRegistry) {
  try {
    return buildDocIndexText(getRegistry())
  } catch {
    return DOC_INDEX_FALLBACK
  }
}
export function createAgentDocsTree(options) {
  const ctx = options.ctx
  const resolved = options.resolved
  const enabled = options.enabled !== false
  const enqueueSave = options.enqueueSave
  const guide = options.guide || {}
  const docsTreeEnabled = enabled
  const filePath = resolved.filePath
  const docsCfg = resolved.docsCfg
  const discovery = resolved.discovery
  const configErrors = resolved.configErrors
  const dataRoot = resolved.dataRoot
  const hubDir = resolved.hubDir
  const dshHome = resolved.dshHome
  const dataRootAbs = path.resolve(dataRoot)
  const starterCfg = resolved.starter
  const dshVersion = readDshVersion()
  const readState = (...a) => guide.readState ? guide.readState(...a) : { exists: false, bytes: 0, overLimit: false, hash: '', error: 'guide_unavailable' }
  const readDocStatus = (...a) => guide.readDocStatus ? guide.readDocStatus(...a) : null
  const assembleInstructionSection = (...a) => guide.assembleInstructionSection ? guide.assembleInstructionSection(...a) : Promise.resolve({ section: { present: false, sha256: '' }, error: 'guide_unavailable' })
  const includeRegexes = []
  for (const pattern of discovery.include) {
    try { includeRegexes.push(globToRegExp(pattern)) } catch (err) {
      configErrors.push({ code: 'invalid_config', message: 'discovery.include 模式无效：' + pattern })
    }
  }
  const excludeSegments = new Set()
  const excludePrefixes = []
  for (const ex of discovery.exclude) {
    const s = toForward(ex).replace(/^\/+|\/+$/g, '')
    if (s.includes('/')) excludePrefixes.push(s.toLowerCase())
    else excludeSegments.add(s.toLowerCase())
  }
  const orphanRegexes = []
  for (const pattern of discovery.orphanPatterns || []) {
    try { orphanRegexes.push(globToRegExp(pattern)) } catch (err) {
      configErrors.push({ code: 'invalid_config', message: 'discovery.orphanPatterns 模式无效：' + pattern })
    }
  }
  const layerOverrides = new Map()
  for (const [k, v] of Object.entries(discovery.layerOverrides || {})) {
    layerOverrides.set(toLowerForward(k), v)
  }
  function layerOverrideFor(...keys) {
    for (const key of keys) {
      if (typeof key !== 'string' || key === '') continue
      const hit = layerOverrides.get(toLowerForward(key))
      if (hit) return hit
    }
    return null
  }

  function relFromDataOrRoot(absPath, rootAbs) {
    if (isInsideDir(dataRootAbs, absPath)) {
      const rel = path.relative(dataRootAbs, absPath)
      if (rel !== '') return toForward(rel)
    }
    if (rootAbs) {
      const rel = path.relative(rootAbs, absPath)
      return toForward(path.basename(rootAbs)) + '/' + toForward(rel)
    }
    return null
  }
  function relAliasFor(absPath) {
    if (isInsideDir(dataRootAbs, absPath)) {
      const rel = path.relative(dataRootAbs, absPath)
      if (rel !== '') return toForward(rel)
    }
    for (const root of discovery.roots) {
      const rootAbs = path.resolve(root)
      if (absPath !== rootAbs && isInsideDir(rootAbs, absPath)) {
        const rel = path.relative(rootAbs, absPath)
        if (rel !== '') return toForward(path.basename(rootAbs)) + '/' + toForward(rel)
      }
    }
    return null
  }
  function excludedDir(relPath, dirName) {
    if (excludeSegments.has(String(dirName).toLowerCase())) return true
    const rl = toLowerForward(relPath)
    for (const p of excludePrefixes) {
      if (rl === p || rl.startsWith(p + '/')) return true
    }
    return false
  }
  let dataRootReal = null
  try { dataRootReal = fs.realpathSync(dataRootAbs) } catch { dataRootReal = null }
  const parseCache = new Map()
  let registryCache = null
  let registryCacheAt = 0
  const toolState = { name: TOOL_NAME, registered: false, error: null }
  function readParsedMeta(absPath, st) {
    const key = toLowerForward(absPath)
    const cached = parseCache.get(key)
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return { meta: cached, fromCache: true }
    const raw = fs.readFileSync(absPath)
    const text = decodeUtf8Strict(raw)
    const valid = text !== null
    const ext = path.extname(absPath).toLowerCase()
    const refs = valid && isRefTextPath(absPath) ? extractDocRefs(text) : []
    const meta = {
      mtimeMs: st.mtimeMs,
      size: st.size,
      bytes: raw.length,
      sha256: sha256(raw),
      valid,
      title: valid ? titleOf(text, path.basename(absPath)) : path.basename(absPath),
      empty: raw.length === 0,
      ext,
      refs,
    }
    parseCache.set(key, meta)
    return { meta, fromCache: false }
  }

  function requiredBoundaryError(absPath) {
    try {
      const parentReal = fs.realpathSync(path.dirname(absPath))
      const fileReal = fs.realpathSync(absPath)
      const expected = path.join(parentReal, path.basename(absPath))
      if (toLowerForward(fileReal) !== toLowerForward(expected)) {
        return 'realpath 与声明路径不一致（疑似符号链接逃逸）'
      }
      if (isInsideDir(dataRootAbs, absPath) && dataRootReal && !isInsideDir(dataRootReal, fileReal)) {
        return 'realpath 越出数据根目录'
      }
      return null
    } catch (err) {
      return '无法解析 realpath：' + errMsg(err)
    }
  }
  function autoBoundaryError(absPath, rootAbs) {
    try {
      if (!rootAbs) return '没有所属根目录'
      const rootReal = fs.realpathSync(rootAbs)
      const fileReal = fs.realpathSync(absPath)
      if (!isInsideDir(rootReal, fileReal)) return 'realpath 越出所属根目录'
      return null
    } catch (err) {
      return '无法解析 realpath：' + errMsg(err)
    }
  }

  function isExcludedRel(rel) {
    const r = toLowerForward(rel).replace(/^\/+|\/+$/g, '')
    if (r === '') return false
    const segs = r.split('/')
    if (segs.some((seg) => excludeSegments.has(seg))) return true
    for (const p of excludePrefixes) {
      if (r === p || r.startsWith(p + '/')) return true
    }
    return false
  }

  function rootForAbs(absPath) {
    for (const root of discovery.roots) {
      const rootAbs = path.resolve(root)
      if (isInsideDir(rootAbs, absPath)) return rootAbs
    }
    return null
  }

  function targetAllowed(rootAbs, absPath) {
    if (!rootAbs) return false
    const rel = relFromDataOrRoot(absPath, rootAbs)
    if (!rel || isExcludedRel(rel)) return false
    try {
      const rootReal = fs.realpathSync(rootAbs)
      const fileReal = fs.realpathSync(absPath)
      return isInsideDir(rootReal, fileReal)
    } catch {
      return false
    }
  }
  function buildRegistry() {
    const started = Date.now()
    const errors = configErrors.map((e) => Object.assign({}, e))
    const warnings = []
    const reqSeen = new Map()
    const reqList = []

    for (const [id, desc] of Object.entries(discovery.required)) {
      let abs
      try { abs = path.resolve(desc.path) } catch {
        errors.push({ code: 'invalid_config', id, path: String(desc.path), message: 'required 路径无效' })
        continue
      }
      const pkey = toLowerForward(abs)
      if (reqSeen.has(pkey)) {
        errors.push({ code: 'duplicate_path', id, path: toForward(abs), message: 'required 路径与 ' + reqSeen.get(pkey) + ' 重复' })
        continue
      }
      reqSeen.set(pkey, id)
      const isAgents = path.basename(abs).toLowerCase() === 'agents.md'
      const relAlias = relAliasFor(abs)
      let layer = desc.layer || 'routing'
      let owner = desc.owner || 'dsh-agentdocs-tree'
      let injectedBy = desc.injectedBy || (isAgents ? 'external' : (id === 'system' ? 'dsh-agentdocs-tree' : 'none'))
      const override = layerOverrideFor(relAlias, id)
      if (override) {
        if (isAgents) {
          errors.push({ code: 'ownership_conflict', id, path: toForward(abs), message: 'AGENTS.md 只能登记为 instruction，不能覆盖为 ' + override })
        } else {
          layer = override
        }
      }
      if (isAgents) {
        if (layer !== 'instruction' || owner !== 'dsh-agent-instructions' || injectedBy !== 'external' ||
          desc.injected === true || desc.editable === true) {
          const detail = []
          if (layer !== 'instruction') detail.push('layer=' + layer)
          if (owner !== 'dsh-agent-instructions') detail.push('owner=' + owner)
          if (injectedBy !== 'external') detail.push('injectedBy=' + injectedBy)
          if (desc.injected === true) detail.push('injected=true')
          if (desc.editable === true) detail.push('editable=true')
          errors.push({ code: 'ownership_conflict', id, path: toForward(abs), message: 'AGENTS.md 只能由 dsh-agent-instructions 以 external 归属登记（' + detail.join('，') + '）' })
          layer = 'instruction'
          owner = 'dsh-agent-instructions'
          injectedBy = 'external'
        }
      }
      reqList.push({
        id, abs, rootAbs: null, required: true, layer, owner, injectedBy,
        aliasCandidates: (Array.isArray(desc.aliases) ? desc.aliases.slice() : []).concat(relAlias ? [relAlias] : []),
        source: 'required',
      })
    }

    const discovered = new Map()
    const orphanScan = new Map()
    for (const root of discovery.roots) {
      const rootAbs = path.resolve(root)
      try { fs.realpathSync(rootAbs) } catch (err) {
        errors.push({ code: 'scan_failed', path: toForward(rootAbs), message: 'roots 无法解析：' + errMsg(err) })
        continue
      }
      const stack = [rootAbs]
      while (stack.length > 0) {
        const dir = stack.pop()
        let dirents
        try {
          dirents = fs.readdirSync(dir, { withFileTypes: true })
        } catch (err) {
          errors.push({ code: 'scan_failed', path: toForward(dir), message: '读取目录失败：' + errMsg(err) })
          continue
        }
        dirents.sort((a, b) => cmpStr(a.name, b.name))
        for (const ent of dirents) {
          const full = path.join(dir, ent.name)
          let isDir = ent.isDirectory()
          let isFile = ent.isFile()
          if (ent.isSymbolicLink()) {
            try {
              const st = fs.statSync(full)
              if (st.isDirectory()) continue
              if (!st.isFile()) continue
              isFile = true
              isDir = false
            } catch { continue }
          }
          const rel = relFromDataOrRoot(full, rootAbs)
          if (!rel) continue
          if (isDir) {
            if (excludedDir(rel, ent.name)) continue
            stack.push(full)
            continue
          }
          if (!isFile) continue
          const pkey = toLowerForward(full)
          if (reqSeen.has(pkey)) continue
          if (orphanRegexes.some((re) => re.test(rel))) orphanScan.set(pkey, { abs: full, rel, rootAbs })
          if (!includeRegexes.some((re) => re.test(rel))) continue
          if (discovered.has(pkey)) continue
          discovered.set(pkey, { abs: full, rel, rootAbs })
        }
      }
    }

    const autoList = []
    const discoveredList = [...discovered.values()].sort((a, b) => cmpStr(a.rel, b.rel))
    for (const cand of discoveredList) {
      const isAgents = path.basename(cand.abs).toLowerCase() === 'agents.md'
      let layer = isAgents ? 'instruction' : classifyRel(cand.rel, discovery.layerRules)
      const owner = isAgents ? 'dsh-agent-instructions' : 'dsh-agentdocs-tree'
      const injectedBy = isAgents ? 'external' : 'none'
      const override = layerOverrideFor(cand.rel)
      if (override) {
        if (isAgents) {
          errors.push({ code: 'ownership_conflict', id: cand.rel, path: toForward(cand.abs), message: 'AGENTS.md 只能登记为 instruction，不能覆盖为 ' + override })
        } else {
          layer = override
        }
      }
      autoList.push({ id: cand.rel, abs: cand.abs, rootAbs: cand.rootAbs, required: false, layer, owner, injectedBy, aliasCandidates: [], source: 'glob' })
    }

    function buildEntry(item) {
      const base = {
        id: item.id,
        aliases: [],
        title: path.basename(item.abs),
        path: toForward(item.abs),
        layer: item.layer,
        owner: item.owner,
        injectedBy: item.injectedBy,
        required: item.required,
        exists: false,
        bytes: 0,
        mtimeMs: -1,
        sha256: '',
        error: null,
        source: item.source || (item.required ? 'required' : 'glob'),
        kind: 'unknown',
        readable: false,
        refs: [],
      }
      let st
      try {
        st = fs.statSync(item.abs)
      } catch (err) {
        const missing = err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')
        if (missing) {
          base.error = 'FILE_NOT_FOUND'
          if (item.required) {
            errors.push({ code: 'required_missing', id: item.id, path: base.path, message: 'required 文档缺失' })
          } else {
            warnings.push({ code: 'file_disappeared', id: item.id, path: base.path, message: '扫描后文件已消失' })
          }
        } else {
          base.error = 'stat_failed'
          errors.push({ code: 'stat_failed', id: item.id, path: base.path, message: '无法 stat：' + errMsg(err) })
        }
        return base
      }
      const boundary = item.required ? requiredBoundaryError(item.abs) : autoBoundaryError(item.abs, item.rootAbs)
      if (boundary) {
        base.error = 'path_outside_root'
        errors.push({ code: 'path_outside_root', id: item.id, path: base.path, message: boundary })
        return base
      }
      let parsed
      try {
        parsed = readParsedMeta(item.abs, st)
      } catch (err) {
        base.exists = true
        base.mtimeMs = st.mtimeMs
        base.error = 'read_failed'
        errors.push({ code: 'unreadable', id: item.id, path: base.path, message: '读取失败：' + errMsg(err) })
        return base
      }
      const meta = parsed.meta
      base.exists = true
      base.bytes = meta.bytes
      base.mtimeMs = st.mtimeMs
      base.sha256 = meta.sha256
      base.title = meta.title || path.basename(item.abs)
      base.refs = meta.refs || []
      base.kind = meta.valid ? (isRefTextPath(item.abs) ? 'text' : 'utf8') : 'binary'
      base.readable = Boolean(meta.valid)
      if (!meta.valid) {
        if (item.allowBinary) {
          base.kind = 'binary'
        } else {
          base.error = 'invalid_utf8'
          errors.push({ code: 'invalid_utf8', id: item.id, path: base.path, message: '文件不是合法 UTF-8' })
        }
      } else if (meta.empty) {
        warnings.push({ code: 'empty_file', id: item.id, path: base.path, message: '文件为空' })
      }
      return base
    }

    const entries = []
    const byId = new Map()
    const aliasMap = new Map()
    const rootsById = new Map()
    const aliasCands = new Map()
    const allItems = reqList.concat(autoList)

    // 1) 先按顺序注册 id（required 优先，路径合并后的 auto 已跳过）
    for (const item of allItems) {
      const entry = buildEntry(item)
      const idl = entry.id.toLowerCase()
      if (byId.has(idl)) {
        const other = byId.get(idl)
        errors.push({ code: 'duplicate_id', id: entry.id, path: entry.path, message: 'id 与另一路径文档冲突（' + other.path + '）' })
        continue
      }
      byId.set(idl, entry)
      rootsById.set(entry.id, item.rootAbs)
      aliasCands.set(entry, item.aliasCandidates)
      entries.push(entry)
    }
    // 2) 再登记别名：alias 不能与其他条目的 id 或 alias 冲突，冲突报错并丢弃该别名
    const aliasOwner = new Map()
    for (const entry of entries) {
      const ownIdLower = entry.id.toLowerCase()
      const cands = aliasCands.get(entry) || []
      for (const rawAlias of cands) {
        if (typeof rawAlias !== 'string') continue
        const a = rawAlias.trim()
        if (a === '') continue
        const al = a.toLowerCase()
        if (al === ownIdLower) continue
        if (entry.aliases.some((x) => x.toLowerCase() === al)) continue
        if (byId.has(al)) {
          errors.push({ code: 'duplicate_alias', id: entry.id, path: entry.path, message: '别名 "' + a + '" 与其他文档 id 冲突' })
          continue
        }
        if (aliasOwner.has(al)) {
          errors.push({ code: 'duplicate_alias', id: entry.id, path: entry.path, message: '别名 "' + a + '" 与文档 ' + aliasOwner.get(al).id + ' 重复' })
          continue
        }
        aliasOwner.set(al, entry)
        aliasMap.set(al, entry)
        entry.aliases.push(a)
      }
    }

    // ── v0.7 文档树：链接递归发现 anything、父子边、断链/孤儿/父索引缺失 ──
    const systemEntry = entries.find((e) => e.id.toLowerCase() === 'system') || null
    const absToEntry = new Map()
    for (const entry of entries) absToEntry.set(toLowerForward(entry.path), entry)
    const edgeList = []
    const edgeSet = new Map()
    function addEdge(parent, child, kind) {
      if (!parent || !child || parent === child) return false
      const pk = parent.id.toLowerCase()
      const ck = child.id.toLowerCase()
      let m = edgeSet.get(pk)
      if (!m) { m = new Map(); edgeSet.set(pk, m) }
      if (m.has(ck)) return false
      m.set(ck, kind)
      edgeList.push({ parent: parent.id, child: child.id, kind })
      return true
    }
    function makeLinkedItem(targetAbs, rootAbs) {
      const rel = relFromDataOrRoot(targetAbs, rootAbs)
      if (!rel) return null
      const isAgents = path.basename(targetAbs).toLowerCase() === 'agents.md'
      let layer = isAgents ? 'instruction' : classifyRel(rel, discovery.layerRules)
      const owner = isAgents ? 'dsh-agent-instructions' : 'dsh-agentdocs-tree'
      const injectedBy = isAgents ? 'external' : 'none'
      const override = layerOverrideFor(rel)
      if (override) {
        if (isAgents) {
          errors.push({ code: 'ownership_conflict', id: rel, path: toForward(targetAbs), message: 'AGENTS.md 只能登记为 instruction，不能覆盖为 ' + override })
        } else {
          layer = override
        }
      }
      return { id: rel, abs: targetAbs, rootAbs, required: false, layer, owner, injectedBy, aliasCandidates: [], source: 'link', allowBinary: true }
    }
    function addLinkedEntry(targetAbs, rootAbs) {
      const key = toLowerForward(targetAbs)
      if (absToEntry.has(key)) return absToEntry.get(key)
      const item = makeLinkedItem(targetAbs, rootAbs)
      if (!item) return null
      const idl = item.id.toLowerCase()
      if (byId.has(idl) || aliasMap.has(idl)) {
        const other = byId.get(idl) || aliasMap.get(idl)
        errors.push({ code: 'duplicate_id', id: item.id, path: toForward(targetAbs), message: '链接发现 id 与已有文档冲突（' + (other ? other.path : idl) + '）' })
        return null
      }
      const entry = buildEntry(item)
      byId.set(idl, entry)
      rootsById.set(entry.id, rootAbs)
      entries.push(entry)
      absToEntry.set(key, entry)
      return entry
    }

    const followEnabled = discovery.followLinks !== false
    const followMaxDepth = Number.isInteger(discovery.followMaxDepth) ? discovery.followMaxDepth : FOLLOW_LINK_DEFAULT_MAX_DEPTH
    const followMaxFiles = Number.isInteger(discovery.followMaxFiles) ? discovery.followMaxFiles : FOLLOW_LINK_DEFAULT_MAX_FILES
    const brokenSeen = new Set()
    const linkWarnSeen = new Set()
    let addedLinkCount = 0
    if (followEnabled) {
      const queue = entries.slice()
      const distMap = new Map()
      for (const e of queue) distMap.set(e.id.toLowerCase(), 0)
      let qi = 0
      while (qi < queue.length) {
        const entry = queue[qi++]
        if (!entry || !entry.exists || !entry.readable || !isRefTextPath(entry.path)) continue
        const refs = Array.isArray(entry.refs) ? entry.refs : []
        if (refs.length === 0) continue
        const d = distMap.get(entry.id.toLowerCase()) || 0
        for (const ref of refs) {
          const resolved = resolveExistingRef(path.resolve(entry.path), ref.raw, dataRootAbs)
          if (!resolved.abs) {
            const hasSep = /[\\/]/.test(ref.raw) || /^[A-Za-z]:/.test(ref.raw)
            if (ref.kind === 'code' && !hasSep) continue
            let targetCand = null
            for (const cand of resolved.candidates) {
              const r = rootForAbs(cand)
              if (!r) continue
              const rel = relFromDataOrRoot(cand, r)
              if (!rel || isExcludedRel(rel)) continue
              targetCand = cand
              break
            }
            if (!targetCand) continue
            const bkey = entry.id.toLowerCase() + '\u0000' + ref.raw.toLowerCase()
            if (brokenSeen.has(bkey)) continue
            brokenSeen.add(bkey)
            const detail = {
              code: 'broken_ref', id: entry.id, path: entry.path, ref: ref.raw,
              target: toForward(targetCand), message: '引用的本地文件不存在：' + ref.raw + ' → ' + toForward(targetCand),
            }
            // 只有 Markdown 链接算断链；行内 code 里的命令/示例/省略路径太容易误报，仅作发现探针。
            if (ref.kind === 'markdown') errors.push(detail)
            continue
          }
          const targetKey = toLowerForward(resolved.abs)
          let target = absToEntry.get(targetKey)
          if (!target) {
            const rootAbs = rootForAbs(resolved.abs)
            if (!rootAbs || !targetAllowed(rootAbs, resolved.abs)) continue
            if (d >= followMaxDepth) {
              const k = entry.id.toLowerCase() + ':' + ref.raw.toLowerCase()
              if (!linkWarnSeen.has(k)) {
                linkWarnSeen.add(k)
                warnings.push({ code: 'follow_depth_exceeded', id: entry.id, path: entry.path, ref: ref.raw, message: '链接层级超过 followMaxDepth=' + followMaxDepth })
              }
              continue
            }
            if (addedLinkCount >= followMaxFiles) {
              if (!linkWarnSeen.has('limit')) {
                linkWarnSeen.add('limit')
                warnings.push({ code: 'follow_limit_reached', message: '链接发现达到 followMaxFiles=' + followMaxFiles })
              }
              continue
            }
            target = addLinkedEntry(resolved.abs, rootAbs)
            if (!target) continue
            if (target.source === 'link') {
              addedLinkCount += 1
              distMap.set(target.id.toLowerCase(), d + 1)
              queue.push(target)
            }
          }
          addEdge(entry, target, 'link')
        }
      }
    }

    // 系统 -> required 入口 / AGENTS.md（DSH 外部注入的指令根）
    if (systemEntry) {
      for (const entry of entries) {
        if (entry === systemEntry) continue
        if (entry.required) addEdge(systemEntry, entry, 'system')
        else if (path.basename(entry.path).toLowerCase() === 'agents.md') addEdge(systemEntry, entry, 'system')
      }
    }

    // 没有链接父级的条目按目录归属到最近祖先 README/AGENTS 索引；未出现在父索引文本中则报警
    const incomingCount = new Map()
    for (const entry of entries) incomingCount.set(entry.id.toLowerCase(), 0)
    for (const ed of edgeList) incomingCount.set(ed.child.toLowerCase(), (incomingCount.get(ed.child.toLowerCase()) || 0) + 1)
    const indexEntries = entries.filter((e) => e.exists && INDEX_BASENAME_RE.test(path.basename(e.path)))
    const parentTextCache = new Map()
    function parentText(entry) {
      const key = toLowerForward(entry.path)
      if (parentTextCache.has(key)) return parentTextCache.get(key)
      let text = null
      try { text = decodeUtf8Strict(fs.readFileSync(entry.path)) } catch { text = null }
      parentTextCache.set(key, text)
      return text
    }
    if (followEnabled) {
      for (const entry of entries) {
        if (entry === systemEntry) continue
        if ((incomingCount.get(entry.id.toLowerCase()) || 0) > 0) continue
        const childDir = path.dirname(path.resolve(entry.path))
        let best = null
        let bestScore = -1
        for (const cand of indexEntries) {
          if (cand === entry) continue
          if (/^agents\.md$/i.test(path.basename(cand.path))) continue
          const candDir = path.dirname(path.resolve(cand.path))
          if (!isInsideDir(candDir, childDir)) continue
          // 同目录下优先 README 作为索引（AGENTS 是工作区指令，目录索引通常在 README）。
          const isReadme = /^readme(\.[^.]+)?$/i.test(path.basename(cand.path))
          const score = candDir.length * 2 + (isReadme ? 1 : 0)
          if (score > bestScore) { best = cand; bestScore = score }
        }
        if (!best) continue
        addEdge(best, entry, 'containment')
        const text = parentText(best)
        if (text === null || !textMentionsPath(text, path.resolve(entry.path), path.dirname(path.resolve(best.path)))) {
          warnings.push({ code: 'parent_index_missing', id: entry.id, path: entry.path, parent: best.id, message: '父索引 ' + best.path + ' 未出现本条目（缺链接/目录名）' })
        }
      }
    }

    // 未登记进注册表但命中 orphanPatterns 的文件（自动发现与链接都没覆盖）
    for (const [key, cand] of orphanScan) {
      if (absToEntry.has(key)) continue
      warnings.push({ code: 'orphan_doc', id: relFromDataOrRoot(cand.abs, cand.rootAbs) || cand.rel, path: toForward(cand.abs), message: '文档未被自动发现或链接引用，也未在索引中登记' })
    }

    const incoming = new Map()
    const outgoing = new Map()
    for (const entry of entries) {
      incoming.set(entry.id.toLowerCase(), [])
      outgoing.set(entry.id.toLowerCase(), [])
    }
    for (const ed of edgeList) {
      const p = ed.parent.toLowerCase()
      const c = ed.child.toLowerCase()
      if (outgoing.has(p) && !outgoing.get(p).includes(ed.child)) outgoing.get(p).push(ed.child)
      if (incoming.has(c) && !incoming.get(c).includes(ed.parent)) incoming.get(c).push(ed.parent)
    }
    for (const entry of entries) {
      const k = entry.id.toLowerCase()
      entry.parentIds = incoming.get(k) || []
      entry.childIds = outgoing.get(k) || []
      entry.depth = null
      if (entry !== systemEntry && entry.parentIds.length === 0) {
        warnings.push({ code: 'unlinked_doc', id: entry.id, path: entry.path, message: '未从任何 README/AGENTS 链接到（无父级）' })
      }
    }
    const depthQueue = []
    if (systemEntry) {
      systemEntry.depth = 0
      depthQueue.push(systemEntry)
    } else {
      for (const entry of entries) {
        if (entry.required && entry.parentIds.length === 0) { entry.depth = 0; depthQueue.push(entry) }
      }
    }
    let di = 0
    while (di < depthQueue.length) {
      const cur = depthQueue[di++]
      for (const cid of cur.childIds) {
        const ch = byId.get(cid.toLowerCase())
        if (!ch) continue
        const nd = (cur.depth === null ? 0 : cur.depth) + 1
        if (ch.depth === null || nd < ch.depth) { ch.depth = nd; depthQueue.push(ch) }
      }
    }
    const brokenRefs = errors.concat(warnings).filter((x) => x.code === 'broken_ref').length
    const orphanDocs = warnings.filter((w) => w.code === 'orphan_doc').length
    const parentIndexMissing = warnings.filter((w) => w.code === 'parent_index_missing').length
    const unlinkedDocs = warnings.filter((w) => w.code === 'unlinked_doc').length
    const hierarchy = {
      total: entries.length,
      required: entries.filter((e) => e.required).length,
      linked: entries.length - unlinkedDocs,
      unlinked: unlinkedDocs,
      brokenRefs,
      orphanDocs,
      parentIndexMissing,
      maxDepth: entries.reduce((m, e) => Math.max(m, e.depth === null ? 0 : e.depth), 0),
      linkEdges: edgeList.filter((x) => x.kind === 'link').length,
      containmentEdges: edgeList.filter((x) => x.kind === 'containment').length,
      linkAdded: addedLinkCount,
      followLinks: followEnabled,
      followMaxDepth,
      followMaxFiles,
    }

    const countsByLayer = emptyCountsByLayer()
    for (const entry of entries) {
      if (Object.prototype.hasOwnProperty.call(countsByLayer, entry.layer)) countsByLayer[entry.layer] += 1
    }
    return {
      entries,
      byId,
      aliasMap,
      rootsById,
      errors,
      warnings,
      scannedAt: new Date(started).toISOString(),
      durationMs: Date.now() - started,
      roots: discovery.roots.map((r) => toForward(path.resolve(r))),
      countsByLayer,
      total: entries.length,
      hierarchy,
    }
  }

  function getRegistry(force) {
    const now = Date.now()
    if (!force && registryCache && now - registryCacheAt < REGISTRY_TTL_MS) return registryCache
    let reg
    try {
      reg = buildRegistry()
    } catch (err) {
      reg = {
        entries: [],
        byId: new Map(),
        aliasMap: new Map(),
        rootsById: new Map(),
        errors: configErrors.map((e) => Object.assign({}, e)).concat([{ code: 'scan_failed', message: '扫描异常：' + errMsg(err) }]),
        warnings: [],
        scannedAt: new Date().toISOString(),
        durationMs: 0,
        roots: discovery.roots.map((r) => toForward(path.resolve(r))),
        countsByLayer: emptyCountsByLayer(),
        total: 0,
        hierarchy: null,
      }
    }
    registryCache = reg
    registryCacheAt = now
    return reg
  }

  function resolveEntry(reg, text) {
    if (typeof text !== 'string') return null
    const key = text.trim().toLowerCase()
    if (key === '') return null
    return reg.byId.get(key) || reg.aliasMap.get(key) || null
  }

  function validateCurrent(reg, section) {
    const errors = reg.errors.map((e) => Object.assign({}, e))
    const warnings = reg.warnings.map((e) => Object.assign({}, e))
    const file = readState()
    if (section && section.present && file.exists && !file.overLimit && section.sha256 !== file.hash) {
      errors.push({
        code: 'instruction_mismatch', id: 'system', path: toForward(path.resolve(filePath)),
        message: '系统段内容与指令文件内容不一致（section.sha256=' + section.sha256 + '，file.hash=' + file.hash + '）',
      })
    }
    if (!toolState.registered) {
      warnings.push({ code: 'tool_registration_failed', message: toolState.error || 'tools service unavailable' })
    }
    return { ok: errors.length === 0, errors, warnings }
  }

  function legacyDocFile(id, entry) {
    return (typeof docsCfg[id] === 'string' ? docsCfg[id] : '') || (entry ? entry.path : '')
  }
  function legacyDocs(reg) {
    return Object.keys(docsCfg).map((id) => {
      const entry = reg.byId.get(id)
      if (!entry) return readDocStatus(id)
      return {
        id,
        file: legacyDocFile(id, entry),
        exists: entry.exists,
        bytes: entry.bytes,
        mtimeMs: entry.mtimeMs,
        sha256: entry.sha256,
        error: entry.error,
      }
    })
  }

  function toolList(reg, args) {
    const q = typeof args.query === 'string' ? args.query.trim().toLowerCase() : ''
    const layer = typeof args.layer === 'string' ? args.layer.trim().toLowerCase() : ''
    let list = reg.entries.filter((entry) => {
      if (layer && entry.layer.toLowerCase() !== layer) return false
      if (q !== '') {
        const hay = [entry.id, entry.title, entry.path].concat(entry.aliases).join('\n').toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
    list = list.slice().sort(compareEntries)
    const total = list.length
    const limit = clampInt(args.limit, 50, 1, 200)
    const offset = clampInt(args.offset, 0, 0, Number.MAX_SAFE_INTEGER)
    return { ok: true, total, limit, offset, items: list.slice(offset, offset + limit).map(pickMeta) }
  }

  function toolRoute(reg, args) {
    if (typeof args.id === 'string' && args.id.trim() !== '') {
      const entry = resolveEntry(reg, args.id)
      if (!entry) return { ok: false, code: 'not_found', message: '未知文档 id/别名：' + args.id.trim() }
      return { ok: true, query: null, id: entry.id, total: 1, candidates: [pickMeta(entry)] }
    }
    const q = typeof args.query === 'string' ? args.query.trim() : ''
    if (q === '') return { ok: false, code: 'invalid_arguments', message: 'route 需要 query 或 id' }
    const ql = q.toLowerCase()
    const exact = resolveEntry(reg, q)
    let matches
    if (exact) {
      matches = [exact]
    } else {
      matches = reg.entries.filter((entry) => {
        return entry.id.toLowerCase().includes(ql) || entry.title.toLowerCase().includes(ql) ||
          entry.path.toLowerCase().includes(ql) || entry.aliases.some((a) => a.toLowerCase().includes(ql))
      })
    }
    matches = matches.slice().sort(compareEntries)
    const limit = clampInt(args.limit, 10, 1, 50)
    return { ok: true, query: q, total: matches.length, candidates: matches.slice(0, limit).map(pickMeta) }
  }

  function toolRead(reg, args) {
    if (typeof args.id !== 'string' || args.id.trim() === '') {
      return { ok: false, code: 'invalid_arguments', message: 'read 需要 id' }
    }
    const entry = resolveEntry(reg, args.id)
    if (!entry) return { ok: false, code: 'not_found', message: '未知文档 id/别名：' + args.id.trim() }
    let st
    try {
      st = fs.statSync(entry.path)
    } catch (err) {
      const missing = err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')
      return { ok: false, code: missing ? 'not_found' : 'read_failed', message: errMsg(err) }
    }
    const boundary = entry.required ? requiredBoundaryError(path.resolve(entry.path)) : autoBoundaryError(path.resolve(entry.path), reg.rootsById.get(entry.id))
    if (boundary) return { ok: false, code: 'path_outside_root', message: boundary }
    let raw
    try {
      raw = fs.readFileSync(entry.path)
    } catch (err) {
      return { ok: false, code: 'read_failed', message: errMsg(err) }
    }
    const text = decodeUtf8Strict(raw)
    if (text === null) {
      return {
        ok: true, id: entry.id, title: entry.title, path: entry.path, layer: entry.layer, owner: entry.owner,
        bytes: raw.length, sha256: sha256(raw), mtimeMs: st.mtimeMs, truncated: false,
        content: null, readable: false, binary: true, kind: 'binary',
      }
    }
    const limit = clampInt(args.maxBytes, READ_DEFAULT_BYTES, 1, READ_MAX_BYTES)
    const truncated = raw.length > limit
    const content = truncated ? sliceUtf8Safe(raw, limit) : text
    return {
      ok: true,
      id: entry.id,
      title: titleOf(text, path.basename(entry.path)) || entry.title,
      path: entry.path,
      layer: entry.layer,
      owner: entry.owner,
      bytes: raw.length,
      sha256: sha256(raw),
      mtimeMs: st.mtimeMs,
      truncated,
      content,
      readable: true,
      binary: false,
      kind: entry.kind || 'text',
    }
  }

  function toolTree(reg, args) {
    const limit = clampInt(args.limit, 200, 1, 500)
    const depthLimit = clampInt(args.depth, 8, 1, 32)
    let roots
    let rootId = null
    if (typeof args.id === 'string' && args.id.trim() !== '') {
      const entry = resolveEntry(reg, args.id)
      if (!entry) return { ok: false, code: 'not_found', message: '未知文档 id/别名：' + args.id.trim() }
      roots = [entry]
      rootId = entry.id
    } else if (reg.byId.get('system')) {
      roots = [reg.byId.get('system')]
      rootId = 'system'
    } else {
      roots = reg.entries.filter((e) => !e.parentIds || e.parentIds.length === 0).slice().sort(compareEntries)
    }
    const state = { count: 0, limit, visited: new Set(), truncated: false, truncatedByDepth: false }
    function walk(entry, depth) {
      if (state.count >= state.limit) { state.truncated = true; return null }
      state.count += 1
      const node = pickMeta(entry)
      const hasChildren = Array.isArray(entry.childIds) && entry.childIds.length > 0
      if (!hasChildren) return node
      if (depth >= depthLimit) { state.truncatedByDepth = true; return node }
      const children = []
      for (const cid of entry.childIds) {
        const ch = reg.byId.get(String(cid).toLowerCase())
        if (!ch) continue
        if (state.visited.has(ch.id.toLowerCase())) continue
        state.visited.add(ch.id.toLowerCase())
        const childNode = walk(ch, depth + 1)
        if (childNode) children.push(childNode)
      }
      node.children = children
      return node
    }
    const tree = []
    for (const root of roots) {
      if (state.visited.has(root.id.toLowerCase())) continue
      state.visited.add(root.id.toLowerCase())
      const node = walk(root, 0)
      if (node) tree.push(node)
    }
    return {
      ok: true, root: rootId, total: state.count, limit, depth: depthLimit,
      truncated: state.truncated, truncatedByDepth: state.truncatedByDepth, tree,
    }
  }

  function docLinkFor(parentAbs, targetAbs) {
    const rel = path.relative(path.dirname(parentAbs), targetAbs).replace(/\\/g, '/')
    return encodeURI(rel).replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/#/g, '%23')
  }

  function toolRegister(reg, args) {
    if (typeof args.path !== 'string' || args.path.trim() === '') {
      return { ok: false, code: 'invalid_arguments', message: 'register 需要 path' }
    }
    const rawArg = args.path.trim()
    let targetAbs = null
    const byIdEntry = resolveEntry(reg, rawArg)
    if (byIdEntry) targetAbs = path.resolve(byIdEntry.path)
    else if (path.isAbsolute(rawArg) || /^[A-Za-z]:[\\/]/.test(rawArg)) targetAbs = path.resolve(rawArg)
    else {
      const cand = path.resolve(dataRootAbs, rawArg)
      if (fs.existsSync(cand)) targetAbs = cand
      else targetAbs = path.resolve(rawArg)
    }
    let st
    try { st = fs.statSync(targetAbs) } catch { return { ok: false, code: 'not_found', message: '目标文件不存在：' + rawArg } }
    if (!st.isFile()) return { ok: false, code: 'not_file', message: '目标不是文件：' + toForward(targetAbs) }
    const targetRoot = rootForAbs(targetAbs)
    if (!targetRoot || !targetAllowed(targetRoot, targetAbs)) {
      return { ok: false, code: 'path_outside_root', message: '目标不在可管理的 discovery.roots 内或位于排除目录：' + toForward(targetAbs) }
    }
    let parentEntry = null
    if (args.parent !== undefined && args.parent !== null && String(args.parent).trim() !== '') {
      parentEntry = resolveEntry(reg, String(args.parent))
      if (!parentEntry) return { ok: false, code: 'not_found', message: '未知父文档 id/别名：' + String(args.parent) }
    } else {
      const targetDir = path.dirname(targetAbs)
      let best = null
      let bestLen = -1
      for (const cand of reg.entries) {
        if (!cand.exists || !INDEX_BASENAME_RE.test(path.basename(cand.path))) continue
        if (toLowerForward(cand.path) === toLowerForward(targetAbs)) continue
        const dir = path.dirname(path.resolve(cand.path))
        if (!isInsideDir(dir, targetDir)) continue
        if (dir.length > bestLen) { best = cand; bestLen = dir.length }
      }
      if (best) parentEntry = best
    }
    if (!parentEntry) {
      return { ok: false, code: 'parent_required', message: '找不到父 README/AGENTS；请用 parent 指定一个已登记的 README/AGENTS 文档 id' }
    }
    if (!INDEX_BASENAME_RE.test(path.basename(parentEntry.path))) {
      return { ok: false, code: 'invalid_parent', message: '父文档必须是 README 或 AGENTS：' + parentEntry.id }
    }
    if (!parentEntry.exists) return { ok: false, code: 'parent_not_found', message: '父文档不存在：' + parentEntry.path }
    const parentAbs = path.resolve(parentEntry.path)
    if (toLowerForward(parentAbs) === toLowerForward(targetAbs)) {
      return { ok: false, code: 'invalid_arguments', message: '父文档不能是目标自身' }
    }
    let parentRaw
    try { parentRaw = fs.readFileSync(parentAbs) } catch (err) { return { ok: false, code: 'read_failed', message: errMsg(err) } }
    const parentText = decodeUtf8Strict(parentRaw)
    if (parentText === null) return { ok: false, code: 'invalid_utf8', message: '父文档不是合法 UTF-8' }
    const already = (parentEntry.refs || []).some((ref) => {
      const r = resolveExistingRef(parentAbs, ref.raw, dataRootAbs)
      return r.abs && toLowerForward(r.abs) === toLowerForward(targetAbs)
    })
    const existingEntry = reg.entries.find((e) => toLowerForward(e.path) === toLowerForward(targetAbs)) || null
    const targetId = existingEntry ? existingEntry.id : relFromDataOrRoot(targetAbs, targetRoot)
    if (already) {
      return { ok: true, alreadyRegistered: true, parentId: parentEntry.id, targetId, parentPath: toForward(parentAbs), targetPath: toForward(targetAbs), registered: false }
    }
    const title = typeof args.title === 'string' && args.title.trim() !== ''
      ? args.title.trim()
      : (existingEntry ? existingEntry.title : titleOf(decodeUtf8Strict(fs.readFileSync(targetAbs)) || '', path.basename(targetAbs)))
    const link = docLinkFor(parentAbs, targetAbs)
    const cleanTitle = String(title).replace(/[\[\]\r\n]/g, ' ').replace(/\s+/g, ' ').trim() || path.basename(targetAbs)
    const line = '- [' + cleanTitle + '](' + link + ')'
    const bom = parentRaw.length >= 3 && parentRaw[0] === 0xEF && parentRaw[1] === 0xBB && parentRaw[2] === 0xBF
    const text = bom ? parentText.replace(/^\uFEFF/, '') : parentText
    const nl = text.includes('\r\n') ? '\r\n' : '\n'
    let sep = ''
    if (text.length > 0) {
      if (!text.endsWith('\n')) sep = nl + nl
      else if (!text.endsWith('\n' + nl)) sep = nl
    }
    const addition = sep + line + nl
    const outText = (bom ? '\uFEFF' : '') + text + addition
    if (Buffer.byteLength(outText, 'utf8') > READ_MAX_BYTES) {
      return { ok: false, code: 'too_large', message: '登记后父文档超过 ' + READ_MAX_BYTES + ' 字节' }
    }
    const docsBackupDir = path.join(hubDir, 'backups', 'docs')
    let backupPath
    try {
      fs.mkdirSync(docsBackupDir, { recursive: true })
      const stamp = localStamp(new Date())
      const stem = path.basename(parentAbs).replace(/\.[^.]+$/, '') || 'index'
      let dest = path.join(docsBackupDir, stem + '-' + stamp + '.md')
      let n = 1
      while (fs.existsSync(dest)) { n += 1; dest = path.join(docsBackupDir, stem + '-' + stamp + '-' + n + '.md') }
      fs.copyFileSync(parentAbs, dest)
      backupPath = dest
    } catch (err) {
      return { ok: false, code: 'backup_failed', message: errMsg(err) }
    }
    const tmp = path.join(path.dirname(parentAbs), '.' + path.basename(parentAbs) + '-' + process.pid + '-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex') + '.tmp')
    try {
      fs.writeFileSync(tmp, outText, { encoding: 'utf8', flag: 'wx' })
      fs.renameSync(tmp, parentAbs)
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }) } catch { /* 清理失败不影响报错 */ }
      return { ok: false, code: 'write_failed', message: errMsg(err), backupPath: toForward(backupPath) }
    }
    parseCache.delete(toLowerForward(parentAbs))
    registryCache = null
    registryCacheAt = 0
    return {
      ok: true, registered: true, alreadyRegistered: false, parentId: parentEntry.id, parentPath: toForward(parentAbs),
      targetId, targetPath: toForward(targetAbs), link, line, backupPath: toForward(backupPath),
    }
  }

  async function handleTool(args) {
    try {
      const a = isPlainObject(args) ? args : {}
      if (a.action === 'list') return toolList(getRegistry(true), a)
      if (a.action === 'route') return toolRoute(getRegistry(true), a)
      if (a.action === 'tree') return toolTree(getRegistry(true), a)
      if (a.action === 'read') return toolRead(getRegistry(true), a)
      if (a.action === 'register') return toolRegister(getRegistry(true), a)
      if (a.action === 'validate') {
        const reg = getRegistry(true)
        const assembled = await assembleInstructionSection()
        const v = validateCurrent(reg, assembled.section)
        return { ok: v.ok, errors: v.errors, warnings: v.warnings, hierarchy: reg.hierarchy || null }
      }
      return { ok: false, code: 'invalid_arguments', message: 'action 必须是 list|route|tree|read|validate|register' }
    } catch (err) {
      return { ok: false, code: 'internal_error', message: errMsg(err) }
    }
  }

  const toolDefinition = {
    name: TOOL_NAME,
    description: '文档体系：用 list/route/tree 找入口和层级，read 读正文（文本返回内容、二进制仅元数据），validate 校验断链/孤儿/父索引与系统段，register 将目标文件登记进父 README/AGENTS（唯一写操作，自动备份）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['list', 'route', 'tree', 'read', 'validate', 'register'], description: '操作类型' },
        id: { type: 'string', description: '文档 id 或别名（route/tree/read 可用）' },
        query: { type: 'string', description: '关键词（list/route 可用）' },
        layer: { type: 'string', description: '按层过滤（list 可用）' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: '返回条数上限' },
        offset: { type: 'integer', minimum: 0, description: '分页偏移（list 可用）' },
        maxBytes: { type: 'integer', minimum: 1, maximum: READ_MAX_BYTES, description: 'read 最大返回字节数，默认 128 KiB，最大 512 KiB' },
        depth: { type: 'integer', minimum: 1, maximum: 32, description: 'tree 最大深度（默认 8）' },
        path: { type: 'string', description: 'register 目标文件路径（绝对，或相对 dataRoot）' },
        parent: { type: 'string', description: 'register 父 README/AGENTS 的 id（省略则取最近祖先索引）' },
        title: { type: 'string', description: 'register 写入索引行的标题（默认为文档标题或文件名）' },
      },
      required: ['action'],
    },
    output: {
      schema: { type: 'object' },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
    },
    execute: (args) => handleTool(args),
  }

  function registerTool() {
    if (!docsTreeEnabled) { toolState.registered = false; toolState.error = 'component_disabled:AgentDocsTree'; return }
    try {
      if (typeof ctx.inject !== 'function') {
        toolState.error = 'ctx.inject unavailable'
        return
      }
      ctx.inject(['tools'], (toolsCtx) => {
        try {
          const tools = toolsCtx && toolsCtx.tools
          if (!tools || typeof tools.register !== 'function') throw new Error('tools service unavailable')
          tools.register(toolDefinition)
          toolState.registered = true
          toolState.error = null
        } catch (err) {
          const message = errMsg(err)
          if (/duplicate/i.test(message)) {
            toolState.registered = true
            toolState.error = null
          } else {
            toolState.registered = false
            toolState.error = message
          }
        }
      })
    } catch (err) {
      toolState.registered = false
      toolState.error = errMsg(err)
    }
  }
  registerTool()
  if (docsTreeEnabled) ctx.effect(() => ctx.systemPrompt.section({
    name: DOC_INDEX_SECTION_NAME,
    order: DOC_INDEX_SECTION_ORDER,
    interpolate: false,
    text: () => safeBuildDocIndexText(() => getRegistry(false)),
  }), 'agentdocs-tree: doc index section')
  // ── 接口 4：POST /api/agentdocs-tree/init-docs（auth required + loopback + 同源 + 严格 JSON） ──
  registerWebRoute(ctx, {
    kind: 'exact',
    path: '/api/agentdocs-tree/init-docs',
    auth: 'required',
    handler: async (req, res) => {
      try {
        if (req.method !== 'POST') { sendMethodNotAllowed(res, 'POST'); return }
        if (!docsTreeEnabled) { sendJson(res, 403, { ok: false, code: 'component_disabled', error: 'AgentDocsTree 组件已停用' }); return }
        if (ctx.__dshAgentGuideReadOnly === true) {
          sendJson(res, 403, { ok: false, code: 'read_only', error: '插件处于只读模式，拒绝初始化写入' })
          return
        }
        const headers = req.headers || {}
        if (!isLoopbackHost(headers.host)) {
          sendJson(res, 403, { ok: false, code: 'forbidden_host', error: 'loopback Host required' })
          return
        }
        const remote = req.socket && req.socket.remoteAddress
        if (!isLoopbackAddress(remote)) {
          sendJson(res, 403, { ok: false, code: 'forbidden_host', error: 'loopback peer required' })
          return
        }
        if (!isSameOrigin(req)) {
          sendJson(res, 403, { ok: false, code: 'forbidden_origin', error: 'same-origin request required' })
          return
        }
        if (!isJsonContentType(req)) {
          sendJson(res, 415, { ok: false, code: 'unsupported_media_type', error: 'content-type must be application/json' })
          return
        }
        let raw
        try {
          raw = await readBody(req, BODY_LIMIT_BYTES)
        } catch (err) {
          if (err && err.code === 'body_too_large') {
            sendJson(res, 413, { ok: false, code: 'body_too_large', error: 'request body too large' })
          } else {
            sendJson(res, 400, { ok: false, code: 'bad_request', error: errMsg(err) })
          }
          return
        }
        let body = {}
        if (raw && raw.length > 0) {
          try { body = JSON.parse(raw.toString('utf8')) } catch {
            sendJson(res, 400, { ok: false, code: 'bad_request', error: 'invalid JSON' })
            return
          }
        }
        if (body === null || typeof body !== 'object' || Array.isArray(body)) {
          sendJson(res, 400, { ok: false, code: 'bad_request', error: 'body 必须是对象' })
          return
        }
        if (Object.prototype.hasOwnProperty.call(body, 'target') && typeof body.target !== 'string') {
          sendJson(res, 400, { ok: false, code: 'bad_request', error: 'target 必须是字符串' })
          return
        }
        const target = typeof body.target === 'string' && body.target.trim() !== '' ? body.target : starterCfg.targetAbs
        const result = await enqueueSave(() => initializeFromTemplate({ dataRoot, hubDir, target, now: new Date() }))
        if (!result.ok) {
          const status = result.code === 'target_not_empty' || result.code === 'target_not_directory' ? 409
            : result.code === 'invalid_target' ? 400
              : 500
          sendJson(res, status, result)
          return
        }
        let applied = null
        try {
          applied = applyStarterMarkerToDiscovery(discovery, { dataRoot, hubDir, autoDiscover: starterCfg.autoDiscover })
        } catch (err) {
          applied = { applied: false, reason: 'apply_failed', error: errMsg(err) }
        }
        sendJson(res, 200, { ok: true, ...result, discovery: applied, starter: buildStarterSnapshot({ dataRoot, hubDir, starterConfig: starterCfg }) })
      } catch (err) {
        sendJson(res, 500, { ok: false, code: 'init_failed', error: errMsg(err) })
      }
    },
}, 'agentdocs-tree: init-docs route')

  return { getRegistry, validateCurrent, legacyDocs, getToolState: () => toolState, toolState, buildDocIndexText, safeBuildDocIndexText, registerTool, component, describe, summarize }
}
