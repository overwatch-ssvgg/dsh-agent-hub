// AgentGuide 组件：系统指令注入、模板初始化、设置路由与变更感知。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { createChangeWatcher, formatCounts, readWatchState, summarizeChanges, resolvePaths } from './change-watch.js'
import { buildInstructionsSnapshot, initializeInstructionsFromTemplate } from './starter.js'
import { SECTION_NAME, SECTION_ORDER, DOC_INDEX_SECTION_NAME, DOC_INDEX_SECTION_ORDER, CHANGE_WATCH_SECTION_NAME, CHANGE_WATCH_SECTION_ORDER, MAX_BYTES, HEARTBEAT_MS, BODY_LIMIT_BYTES, TOOL_NAME, READ_DEFAULT_BYTES, READ_MAX_BYTES, REGISTRY_TTL_MS, LAYERS, DEFAULT_INCLUDE, DEFAULT_EXCLUDE, DEFAULT_ORPHAN_PATTERNS, INDEX_BASENAME_RE, FOLLOW_LINK_DEFAULT_MAX_DEPTH, FOLLOW_LINK_DEFAULT_MAX_FILES, JSON_HEADERS, sha256, errMsg, normalize, toForward, toLowerForward, clonePlain, isPlainObject, decodeUtf8Strict, titleOf, globToRegExp, resolveConfigPath, classifyRel, classifyPathForRequired, requiredEntryDefaults, normalizeRequiredDescriptor, defaultDiscoveryConfig, resolveDiscoveryConfig, resolveChangeWatchConfig, resolveConfig, readDshVersion, truncateUtf8Safe, sliceUtf8Safe, localStamp, hostnameOf, isLoopbackHost, isLoopbackAddress, isSameOrigin, isJsonContentType, readBody, sendJson, sendMethodNotAllowed, cmpStr, compareEntries, clampInt, emptyCountsByLayer, pickMeta, createSerialQueue, registerWebRoute } from '../shared.js'

export const component = {
  id: 'AgentGuide',
  name: 'AgentGuide',
  displayName: 'AgentGuide',
  role: '系统指令注入、模板初始化、设置与变更感知',
  compatibility: { packageName: 'dsh-agentdocs-tree' },
}

export function describe() { return { ...component } }

export function summarize({ starter, instructions, changeWatch } = {}) {
  return { id: component.id, initialized: Boolean(starter && starter.initialized), instructionExists: Boolean(instructions && instructions.exists), changeWatchEnabled: Boolean(changeWatch && changeWatch.enabled) }
}

export function createAgentGuide(options) {
  const ctx = options.ctx
  const resolved = options.resolved
  const enabled = options.enabled !== false
  const enqueueSave = options.enqueueSave
  const getRegistry = typeof options.getRegistry === 'function' ? options.getRegistry : () => null
  const agentGuideEnabled = enabled
  const filePath = resolved.filePath
  const docsCfg = resolved.docsCfg
  const dataRoot = resolved.dataRoot
  const hubDir = resolved.hubDir
  const dshHome = resolved.dshHome
  const watchCfg = resolved.changeWatch
  const starterCfg = resolved.starter
  const statePath = /\.md$/i.test(filePath) ? filePath.replace(/\.md$/i, '.state.json') : filePath + '.state.json'
  const backupDir = path.join(path.dirname(filePath), 'backups')
  const cache = { exists: false, mtimeMs: -1, size: -1, rawBytes: 0, bytes: 0, text: '', hash: '', overLimit: false, error: null }
  const dshVersion = readDshVersion()
  function resolveWebUrl() {
    if (process.env.DSH_WEB_URL) return process.env.DSH_WEB_URL
    try {
      const srv = ctx.webServer && ctx.webServer.server
      const addr = srv && typeof srv.address === 'function' ? srv.address() : null
      if (addr && addr.port) return 'http://127.0.0.1:' + addr.port
    } catch { /* 还没开始监听 */ }
    return null
  }
  let writtenHash = ''
  let lastWriteAt = 0
  function readState() {
    let st
    try {
      st = fs.statSync(filePath)
    } catch (err) {
      const missing = err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')
      Object.assign(cache, { exists: false, mtimeMs: -1, size: -1, rawBytes: 0, bytes: 0, text: '', hash: '', overLimit: false,
        error: missing ? 'FILE_NOT_FOUND' : errMsg(err) })
      return cache
    }
    if (cache.exists && cache.mtimeMs === st.mtimeMs && cache.size === st.size) return cache
    try {
      const raw = fs.readFileSync(filePath)
      const norm = normalize(raw.toString('utf8'))
      const cut = norm ? truncateUtf8Safe(norm, MAX_BYTES) : { text: '', bytes: 0, overLimit: false }
      Object.assign(cache, { exists: true, mtimeMs: st.mtimeMs, size: st.size, rawBytes: raw.length,
        bytes: cut.bytes, text: cut.text, hash: sha256(cut.text), overLimit: cut.overLimit, error: null })
    } catch (err) {
      Object.assign(cache, { exists: false, text: '', hash: '', bytes: 0, error: errMsg(err) })
    }
    return cache
  }

  /** 读当前完整归一化内容（不复用注入缓存），供面板读取与保存冲突判断。 */
  function readContentState() {
    try {
      const st = fs.statSync(filePath)
      const raw = fs.readFileSync(filePath)
      const norm = normalize(raw.toString('utf8'))
      const bytes = Buffer.byteLength(norm, 'utf8')
      return { exists: true, content: norm, sha256: sha256(norm), bytes, mtimeMs: st.mtimeMs,
        overLimit: bytes > MAX_BYTES, error: null }
    } catch (err) {
      const missing = err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')
      return { exists: false, content: '', sha256: sha256(''), bytes: 0, mtimeMs: 0, overLimit: false,
        error: missing ? 'FILE_NOT_FOUND' : errMsg(err) }
    }
  }

  /** 旧 docs[] 的只读状态兜底（只 stat + 读原始字节算 sha）。 */
  function readDocStatus(id) {
    const file = docsCfg[id]
    try {
      const st = fs.statSync(file)
      const raw = fs.readFileSync(file)
      return { id, file, exists: true, bytes: raw.length, mtimeMs: st.mtimeMs, sha256: sha256(raw), error: null }
    } catch (err) {
      const missing = err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')
      return { id, file, exists: false, bytes: 0, mtimeMs: -1, sha256: '',
        error: missing ? 'FILE_NOT_FOUND' : errMsg(err) }
    }
  }

  function readEvaluatedAt() {
    try {
      const st = JSON.parse(fs.readFileSync(statePath, 'utf8'))
      return typeof st.evaluatedAt === 'string' ? st.evaluatedAt : null
    } catch { return null }
  }

  // 取证轨迹：组装真的问到这一段时才写盘。内容变了立刻写；内容没变就按 5 分钟心跳刷一次——
  // 只认 sha 的话，「插件活着、文件没动」和「插件死了」在体检眼里一模一样。
  function record(s) {
    if (!s.exists) return
    if (ctx && ctx.__dshAgentGuideReadOnly === true) return
    const now = Date.now()
    if (s.hash === writtenHash && now - lastWriteAt < HEARTBEAT_MS) return
    writtenHash = s.hash
    lastWriteAt = now
    try {
      fs.mkdirSync(path.dirname(statePath), { recursive: true })
      fs.writeFileSync(statePath, JSON.stringify({
        evaluatedAt: new Date(now).toISOString(), source: 'assembly', section: SECTION_NAME,
        order: SECTION_ORDER, file: filePath, bytes: s.bytes, sha256: s.hash, overLimit: s.overLimit,
        dshVersion, webUrl: resolveWebUrl(),
      }, null, 2), 'utf8')
    } catch { /* 取证失败不影响注入 */ }
  }
  // 设置页/校验探针调用 assemble 时只验证系统段内容，不应顺带触发变更感知写流水。
  let instructionProbeDepth = 0
  async function assembleInstructionSection() {
    let section = { name: SECTION_NAME, order: SECTION_ORDER, present: false, bytes: 0, sha256: '' }
    let assembleError = null
    instructionProbeDepth += 1
    try {
      const assembled = await ctx.systemPrompt.assemble({})
      const hit = ((assembled && assembled.sections) || []).find((s) => s.name === SECTION_NAME)
      if (hit) {
        const text = typeof hit.text === 'string' ? hit.text : ''
        section = { name: hit.name, order: hit.order, present: text.length > 0,
          bytes: Buffer.byteLength(text, 'utf8'), sha256: sha256(text) }
      }
    } catch (err) {
      assembleError = errMsg(err)
    } finally {
      instructionProbeDepth -= 1
    }
    return { section, error: assembleError }
  }
  if (agentGuideEnabled) ctx.effect(() => ctx.systemPrompt.section({
    name: SECTION_NAME,
    order: SECTION_ORDER,
    interpolate: false, // 必选：否则 {{x}} 会抛 unknown prompt variable，整轮组装挂掉
    replacement: '（用户系统级指令已更新，以下为准）',
    text: () => { const s = readState(); record(s); return s.text },
  }), 'agentdocs-tree: section')

  // 动态变更感知：挂在系统提示词组装时做 mtime+size 快路径检测；无漂移返回空串（宿主丢弃空段，不占 token）。
  // __dshAgentGuideDisableChangeWatch 仅供离线 selftest 关闭真实目录扫描；__dshAgentGuideReadOnly 时不写流水/最近变更。
  const baseWatchPaths = resolvePaths()
  const watchPaths = {
    home: baseWatchPaths.home,
    root: baseWatchPaths.root,
    dsh: baseWatchPaths.dsh,
    hubDir,
    stateDir: path.dirname(watchCfg.stateFile),
    instructionsDir: path.dirname(filePath),
    instructionFile: filePath,
    state: watchCfg.stateFile,
    ledger: watchCfg.ledgerFile,
    recent: watchCfg.recentFile,
    watchState: watchCfg.watchStateFile,
  }
  const changeWatcher = agentGuideEnabled && watchCfg.enabled && !(ctx && ctx.__dshAgentGuideDisableChangeWatch === true)
    ? createChangeWatcher({ paths: watchPaths, dataRoot: watchCfg.dataRoot, groups: watchCfg.groups, deps: watchCfg.deps, enabled: true })
    : null
  function changeWatchText() {
    if (!changeWatcher) return ''
    try {
      const res = changeWatcher.check({ readOnly: (ctx && ctx.__dshAgentGuideReadOnly === true) || instructionProbeDepth > 0 })
      const notice = res && typeof res.notice === 'string' ? res.notice : ''
      let hNotice = ''
      try {
        const reg = getRegistry(false)
        const h = reg && reg.hierarchy
        if (h) {
          const parts = []
          if (h.brokenRefs > 0) parts.push('断链 ' + h.brokenRefs)
          if (h.parentIndexMissing > 0) parts.push('父索引漏登记 ' + h.parentIndexMissing)
          if (h.orphanDocs > 0) parts.push('孤儿文件 ' + h.orphanDocs)
          if (h.unlinked > 0) parts.push('无父级 ' + h.unlinked)
          if (parts.length > 0) {
            const sample = (reg.warnings || []).filter((w) => w.code === 'parent_index_missing').slice(0, 3).map((w) => w.id)
            hNotice = '；文档树：' + parts.join('、') + (sample.length > 0 ? '（如 ' + sample.join('、') + '）' : '') + '（doc_route tree/validate 查看）'
          }
        }
      } catch { hNotice = '' }
      if (!notice) return ''
      return notice + hNotice
    } catch { return '' }
  }
  // 设置页「变更感知」只读快照：只做只读检查，不写流水/最近变更，不触发对账。
  function buildChangeWatchSnapshot() {
    const commands = { summary: '', reconcile: '' }
    if (!changeWatcher) {
      return {
        enabled: false, status: 'disabled', changed: false, pending: false,
        baselineAt: null, baselineDigest: null, summary: '变更感知未启用', counts: {},
        totalChanges: 0, changes: [], error: null, lastDetectedAt: null, lastReconciledAt: null,
        lastCheckedAt: null, commands,
      }
    }
    let res
    try {
      res = changeWatcher.check({ readOnly: true, force: true })
    } catch (err) {
      res = { status: 'error', changed: false, error: errMsg(err), changes: [], counts: {}, baselineAt: null }
    }
    let ws = null
    try { ws = readWatchState(changeWatcher.paths) } catch { /* 无状态文件时按无记录处理 */ }
    const changes = Array.isArray(res.changes) ? res.changes : []
    const counts = res.counts && typeof res.counts === 'object' ? res.counts : {}
    let summary
    if (res.changed) summary = formatCounts(counts)
    else if (res.status === 'clean') summary = '无未对账变更'
    else if (res.status === 'no-baseline') summary = '尚无指纹基线'
    else if (res.status === 'error') summary = '检测失败'
    else summary = String(res.status || '未知')
    return {
      enabled: true,
      status: res.status || 'error',
      changed: Boolean(res.changed),
      pending: Boolean(res.changed),
      baselineAt: res.baselineAt || (ws && ws.baselineAt) || null,
      baselineDigest: res.baselineDigest ? String(res.baselineDigest) : null,
      summary,
      counts,
      totalChanges: changes.length,
      changes: summarizeChanges(changes.slice(0, 8)),
      error: res.error ? String(res.error) : null,
      lastDetectedAt: (ws && ws.lastDetectedAt) || null,
      lastReconciledAt: (ws && ws.lastReconciledAt) || null,
      lastCheckedAt: new Date().toISOString(),
      commands,
    }
  }
  if (changeWatcher) {
    ctx.effect(() => ctx.systemPrompt.section({
      name: CHANGE_WATCH_SECTION_NAME,
      order: CHANGE_WATCH_SECTION_ORDER,
      interpolate: false,
      text: () => changeWatchText(),
    }), 'agentdocs-tree: change watch section')
  }
  // ── 接口 2：GET /api/agentdocs-tree/content（auth required，只读固定指令文件） ──
  registerWebRoute(ctx, {
    kind: 'exact',
    path: '/api/agentdocs-tree/content',
    auth: 'required',
    handler: async (req, res) => {
      try {
        if (req.method !== 'GET') { sendMethodNotAllowed(res, 'GET'); return }
        const cur = readContentState()
        if (!cur.exists && cur.error !== 'FILE_NOT_FOUND') {
          sendJson(res, 500, { ok: false, code: 'read_failed', error: cur.error })
          return
        }
        sendJson(res, 200, {
          ok: true,
          content: cur.content,
          sha256: cur.sha256,
          bytes: cur.bytes,
          mtimeMs: cur.mtimeMs,
          exists: cur.exists,
          overLimit: cur.overLimit,
          error: cur.error,
        })
      } catch (err) {
        sendJson(res, 500, { ok: false, code: 'read_failed', error: errMsg(err) })
      }
    },
}, 'agentdocs-tree: content route')

  function makeBackup() {
    const stamp = localStamp(new Date())
    fs.mkdirSync(backupDir, { recursive: true })
    let dest = path.join(backupDir, 'user-system-' + stamp + '.md')
    let n = 1
    // 同一秒内连续保存不互相覆盖
    while (fs.existsSync(dest)) {
      n += 1
      dest = path.join(backupDir, 'user-system-' + stamp + '-' + n + '.md')
    }
    fs.copyFileSync(filePath, dest)
    return dest
  }

  function saveTask(body) {
    const current = readContentState()
    if (!current.exists && current.error !== 'FILE_NOT_FOUND') {
      return { status: 500, payload: { ok: false, code: 'read_failed', error: current.error } }
    }
    if (current.sha256 !== body.baseSha) {
      return { status: 409, payload: { ok: false, code: 'conflict', error: 'content changed since baseSha', currentSha256: current.sha256 } }
    }
    const norm = normalize(body.content)
    const bytes = Buffer.byteLength(norm, 'utf8')
    if (bytes > MAX_BYTES) {
      return { status: 413, payload: { ok: false, code: 'too_large', error: 'content exceeds 12 KB', bytes, maxBytes: MAX_BYTES } }
    }

    let backupPath = null
    if (current.exists) {
      try {
        backupPath = makeBackup()
      } catch (err) {
        return { status: 500, payload: { ok: false, code: 'backup_failed', error: errMsg(err) } }
      }
    }

    const dir = path.dirname(filePath)
    const tmp = path.join(dir, '.user-system-' + process.pid + '-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex') + '.tmp')
    try {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(tmp, norm, { encoding: 'utf8', flag: 'wx' })
      fs.renameSync(tmp, filePath)
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }) } catch { /* 清理失败不影响报错 */ }
      return { status: 500, payload: { ok: false, code: 'write_failed', error: errMsg(err) } }
    }

    // 文件已换，让下一次访问重新读取，而不是命中 mtime+size 缓存
    Object.assign(cache, { exists: false, mtimeMs: -1, size: -1 })
    return { status: 200, payload: { ok: true, sha256: sha256(norm), bytes, backupPath } }
  }

  registerWebRoute(ctx, {
    kind: 'exact',
    path: '/api/agentdocs-tree/save',
    auth: 'required',
    handler: async (req, res) => {
      try {
        if (req.method !== 'POST') { sendMethodNotAllowed(res, 'POST'); return }
        if (!agentGuideEnabled) { sendJson(res, 403, { ok: false, code: 'component_disabled', error: 'AgentGuide 组件已停用' }); return }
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
        let body
        try {
          body = JSON.parse(raw.toString('utf8'))
        } catch {
          sendJson(res, 400, { ok: false, code: 'bad_request', error: 'invalid JSON' })
          return
        }
        if (body === null || typeof body !== 'object' || Array.isArray(body) ||
          typeof body.content !== 'string' || typeof body.baseSha !== 'string') {
          sendJson(res, 400, { ok: false, code: 'bad_request', error: 'body must be { content: string, baseSha: string }' })
          return
        }

        const result = await enqueueSave(() => saveTask(body))
        sendJson(res, result.status, result.payload)
      } catch (err) {
        sendJson(res, 500, { ok: false, code: 'save_failed', error: errMsg(err) })
      }
    },
}, 'agentdocs-tree: save route')
  // ── 接口 5：POST /api/agentdocs-tree/init-instructions（auth required + loopback + 同源 + 严格 JSON） ──
  registerWebRoute(ctx, {
    kind: 'exact',
    path: '/api/agentdocs-tree/init-instructions',
    auth: 'required',
    handler: async (req, res) => {
      try {
        if (req.method !== 'POST') { sendMethodNotAllowed(res, 'POST'); return }
        if (!agentGuideEnabled) { sendJson(res, 403, { ok: false, code: 'component_disabled', error: 'AgentGuide 组件已停用' }); return }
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
        const result = await enqueueSave(() => initializeInstructionsFromTemplate({ filePath, dshHome, now: new Date() }))
        if (!result.ok) {
          const status = result.code === 'invalid_target' ? 400 : 500
          sendJson(res, status, result)
          return
        }
        if (Array.isArray(result.created) && result.created.includes('user-system.md')) {
          Object.assign(cache, { exists: false, mtimeMs: -1, size: -1 })
        }
        sendJson(res, 200, { ...result, instructions: buildInstructionsSnapshot({ dataRoot, filePath, dshHome }) })
      } catch (err) {
        sendJson(res, 500, { ok: false, code: 'init_failed', error: errMsg(err) })
      }
    },
}, 'agentdocs-tree: init-instructions route')

  return { readState, readContentState, readDocStatus, readEvaluatedAt, assembleInstructionSection, changeWatchText, buildChangeWatchSnapshot, component, describe, summarize }
}
