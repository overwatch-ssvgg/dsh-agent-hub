/**
 * 内置模板：AgentDocs 文档骨架与用户指令骨架的读取、安全初始化与 starter 标记处理。
 * AgentDocs 的所有写入目标必须位于 dataRoot 内；已有内容的目录默认拒绝覆盖。
 * 指令骨架只写入缺失的 user-system.md / AGENTS.md，已有文件跳过不覆盖。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

export const TEMPLATE_ID = 'agent-docs'
export const DEFAULT_TARGET = 'AgentDocs'
export const STARTER_MARKER_FILENAME = 'starter.json'
export const TEMPLATE_DIR = fileURLToPath(new URL('../../templates/agent-docs/', import.meta.url))
export const INSTRUCTIONS_TEMPLATE_ID = 'agentdocs-tree-instructions'
export const INSTRUCTIONS_TEMPLATE_DIR = fileURLToPath(new URL('../../templates/instructions/', import.meta.url))

const DEFAULT_DATE = 'YYYY-MM-DD'
const errMsg = (err) => String((err && err.message) || err)
const toForward = (p) => String(p).replace(/\\/g, '/')
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

export function isInsideDir(parentAbs, childAbs, { caseInsensitive = process.platform === 'win32' } = {}) {
  const norm = (p) => {
    let s = path.resolve(String(p))
    while (s.length > 1 && s.endsWith(path.sep)) s = s.slice(0, -1)
    return caseInsensitive ? s.toLowerCase() : s
  }
  const parent = norm(parentAbs)
  const child = norm(childAbs)
  if (parent === child) return true
  const prefix = parent.endsWith(path.sep) ? parent : parent + path.sep
  return child.startsWith(prefix)
}

function samePath(a, b, options) {
  return isInsideDir(a, b, options) && isInsideDir(b, a, options)
}

function localDate(date) {
  const d = date instanceof Date ? date : new Date()
  const pad2 = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
}

export function markerPathFor(hubDir) {
  return path.join(hubDir, 'state', STARTER_MARKER_FILENAME)
}

export function loadTemplate(templateDir = TEMPLATE_DIR) {
  const dir = path.resolve(templateDir)
  const manifestPath = path.join(dir, 'template.json')
  let manifest
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  } catch (err) {
    const e = new Error('无法读取内置模板 manifest：' + errMsg(err))
    e.code = 'template_error'
    throw e
  }
  if (!isPlainObject(manifest) || typeof manifest.id !== 'string' || typeof manifest.version !== 'string' ||
    typeof manifest.name !== 'string' || !Array.isArray(manifest.files) || manifest.files.length === 0) {
    const e = new Error('内置模板 manifest 格式无效')
    e.code = 'template_error'
    throw e
  }
  const dirReal = fs.existsSync(dir) ? fs.realpathSync(dir) : dir
  const files = []
  for (const name of manifest.files) {
    if (typeof name !== 'string' || name.trim() === '' || name.includes('..') || path.isAbsolute(name)) {
      const e = new Error('内置模板文件名无效：' + String(name))
      e.code = 'template_error'
      throw e
    }
    const abs = path.resolve(dir, name)
    if (!isInsideDir(dirReal, fs.existsSync(abs) ? fs.realpathSync(abs) : abs)) {
      const e = new Error('内置模板文件越出模板目录：' + name)
      e.code = 'template_error'
      throw e
    }
    let content
    try { content = fs.readFileSync(abs, 'utf8') } catch (err) {
      const e = new Error('无法读取内置模板文件 ' + name + '：' + errMsg(err))
      e.code = 'template_error'
      throw e
    }
    files.push({ name: toForward(name), content })
  }
  return {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    description: typeof manifest.description === 'string' ? manifest.description : '',
    dir: dirReal,
    files,
  }
}

export function templateSummary(template) {
  return {
    id: template.id,
    name: template.name,
    version: template.version,
    description: template.description,
    fileCount: template.files.length,
    files: template.files.map((f) => f.name),
  }
}

export function renderTemplate(text, date = new Date()) {
  return String(text).replace(/\{\{DATE\}\}/g, localDate(date))
}

/** 解析并约束目标目录：必须位于 dataRoot 内，且不能是 dataRoot 本身。 */
export function resolveTargetPath(dataRoot, input) {
  if (typeof input !== 'string' || input.trim() === '') {
    return { ok: false, code: 'invalid_target', error: '目标目录必须是非空字符串' }
  }
  const dataRootAbs = path.resolve(dataRoot)
  const raw = input.trim()
  const targetAbs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(dataRootAbs, raw)
  if (!isInsideDir(dataRootAbs, targetAbs) || samePath(dataRootAbs, targetAbs)) {
    return { ok: false, code: 'invalid_target', error: '目标目录必须位于 dataRoot 内的子目录' }
  }
  if (fs.existsSync(dataRootAbs)) {
    try {
      const rootReal = fs.realpathSync(dataRootAbs)
      let probe = targetAbs
      while (!fs.existsSync(probe)) {
        const parent = path.dirname(probe)
        if (parent === probe) break
        probe = parent
      }
      if (fs.existsSync(probe)) {
        const probeReal = fs.realpathSync(probe)
        if (!isInsideDir(rootReal, probeReal) && !samePath(rootReal, probeReal)) {
          return { ok: false, code: 'invalid_target', error: '目标目录的真实路径越出 dataRoot' }
        }
      }
    } catch (err) {
      return { ok: false, code: 'invalid_target', error: '无法解析目标目录：' + errMsg(err) }
    }
  }
  return {
    ok: true,
    targetAbs,
    relative: toForward(path.relative(dataRootAbs, targetAbs)),
  }
}

export function inspectTarget(targetAbs) {
  let st
  try {
    st = fs.lstatSync(targetAbs)
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
      return { exists: false, directory: false, nonEmpty: false, entryCount: 0, error: null }
    }
    return { exists: false, directory: false, nonEmpty: false, entryCount: 0, error: errMsg(err) }
  }
  if (!st.isDirectory()) {
    return { exists: true, directory: false, nonEmpty: true, entryCount: 1, error: null }
  }
  try {
    const entries = fs.readdirSync(targetAbs)
    return { exists: true, directory: true, nonEmpty: entries.length > 0, entryCount: entries.length, error: null }
  } catch (err) {
    return { exists: true, directory: true, nonEmpty: true, entryCount: 0, error: errMsg(err) }
  }
}

export function readStarterMarker(hubDir) {
  const markerPath = markerPathFor(hubDir)
  let raw
  try {
    raw = fs.readFileSync(markerPath, 'utf8')
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return { marker: null, error: null, markerPath }
    return { marker: null, error: '读取 starter 标记失败：' + errMsg(err), markerPath }
  }
  let data
  try { data = JSON.parse(raw) } catch {
    return { marker: null, error: 'starter 标记不是合法 JSON', markerPath }
  }
  if (!isPlainObject(data) || typeof data.target !== 'string' || data.target.trim() === '') {
    return { marker: null, error: 'starter 标记格式无效', markerPath }
  }
  return {
    marker: {
      template: typeof data.template === 'string' ? data.template : '',
      version: typeof data.version === 'string' ? data.version : '',
      target: data.target.trim(),
      initializedAt: typeof data.initializedAt === 'string' ? data.initializedAt : null,
      files: Array.isArray(data.files) ? data.files.filter((f) => typeof f === 'string') : [],
    },
    error: null,
    markerPath,
  }
}

function stampFor(date) {
  const d = date instanceof Date ? date : new Date()
  const pad2 = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' +
    pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds())
}

export function writeStarterMarker(hubDir, marker) {
  const dest = markerPathFor(hubDir)
  let backupPath = null
  if (fs.existsSync(dest)) {
    const backups = path.join(hubDir, 'backups', 'starter')
    fs.mkdirSync(backups, { recursive: true })
    const stamp = stampFor(new Date())
    backupPath = path.join(backups, 'starter-' + stamp + '.json')
    let n = 1
    while (fs.existsSync(backupPath)) {
      n += 1
      backupPath = path.join(backups, 'starter-' + stamp + '-' + n + '.json')
    }
    fs.copyFileSync(dest, backupPath)
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  const tmp = path.join(path.dirname(dest), '.starter-' + process.pid + '-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex') + '.tmp')
  try {
    fs.writeFileSync(tmp, JSON.stringify(marker, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' })
    fs.renameSync(tmp, dest)
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }) } catch { /* 清理临时文件失败不影响报错 */ }
    throw err
  }
  return { markerPath: toForward(dest), backupPath: backupPath ? toForward(backupPath) : null }
}

export function initializeFromTemplate({ dataRoot, hubDir, target = DEFAULT_TARGET, templateDir = TEMPLATE_DIR, now = new Date() }) {
  const targetInfo = resolveTargetPath(dataRoot, target)
  if (!targetInfo.ok) return targetInfo
  const existing = inspectTarget(targetInfo.targetAbs)
  if (existing.error) return { ok: false, code: 'target_inspect_failed', error: existing.error }
  if (existing.exists && !existing.directory) {
    return { ok: false, code: 'target_not_directory', error: '目标路径已存在但不是目录', target: toForward(targetInfo.targetAbs) }
  }
  if (existing.directory && existing.nonEmpty) {
    return { ok: false, code: 'target_not_empty', error: '目标目录已有内容，已取消初始化以避免覆盖', target: toForward(targetInfo.targetAbs), entryCount: existing.entryCount }
  }
  let template
  try { template = loadTemplate(templateDir) } catch (err) {
    return { ok: false, code: err.code || 'template_error', error: errMsg(err) }
  }
  const created = []
  try {
    fs.mkdirSync(targetInfo.targetAbs, { recursive: true })
    for (const file of template.files) {
      const abs = path.join(targetInfo.targetAbs, file.name)
      if (fs.existsSync(abs)) {
        return { ok: false, code: 'target_not_empty', error: '目标文件已存在：' + file.name, target: toForward(targetInfo.targetAbs), created }
      }
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.writeFileSync(abs, renderTemplate(file.content, now), { encoding: 'utf8', flag: 'wx' })
      created.push(file.name)
    }
  } catch (err) {
    return { ok: false, code: 'write_failed', error: errMsg(err), target: toForward(targetInfo.targetAbs), created }
  }
  const marker = {
    template: template.id,
    version: template.version,
    target: targetInfo.relative,
    initializedAt: now.toISOString(),
    files: template.files.map((f) => f.name),
  }
  let markerInfo
  try { markerInfo = writeStarterMarker(hubDir, marker) } catch (err) {
    return { ok: false, code: 'marker_write_failed', error: errMsg(err), target: toForward(targetInfo.targetAbs), created }
  }
  return {
    ok: true,
    template: { id: template.id, name: template.name, version: template.version },
    target: { path: toForward(targetInfo.targetAbs), relative: targetInfo.relative },
    created,
    marker,
    markerPath: markerInfo.markerPath,
    backupPath: markerInfo.backupPath,
  }
}

export function resolveStarterConfig(input, errors, { dataRoot }) {
  const out = { target: DEFAULT_TARGET, targetAbs: path.resolve(dataRoot, DEFAULT_TARGET), targetRel: DEFAULT_TARGET, targetSpecified: false, autoDiscover: true }
  if (input === undefined || input === null) return out
  if (!isPlainObject(input)) {
    errors.push({ code: 'invalid_config', message: 'config.starter 必须是对象' })
    return out
  }
  if (Object.prototype.hasOwnProperty.call(input, 'target')) {
    const targetInfo = resolveTargetPath(dataRoot, input.target)
    if (!targetInfo.ok) {
      errors.push({ code: 'invalid_config', message: 'starter.target 无效：' + targetInfo.error })
    } else {
      out.targetAbs = targetInfo.targetAbs
      out.targetRel = targetInfo.relative
      out.target = input.target.trim()
      out.targetSpecified = true
    }
  }
  if (Object.prototype.hasOwnProperty.call(input, 'autoDiscover')) {
    if (typeof input.autoDiscover === 'boolean') out.autoDiscover = input.autoDiscover
    else errors.push({ code: 'invalid_config', message: 'starter.autoDiscover 必须是布尔值' })
  }
  return out
}

export function applyStarterMarkerToDiscovery(discovery, { dataRoot, hubDir, autoDiscover = true }) {
  if (!autoDiscover) return { applied: false, reason: 'disabled' }
  const read = readStarterMarker(hubDir)
  if (read.error) return { applied: false, reason: 'invalid_marker', error: read.error }
  if (!read.marker) return { applied: false, reason: 'no_marker' }
  const targetInfo = resolveTargetPath(dataRoot, read.marker.target)
  if (!targetInfo.ok) return { applied: false, reason: 'invalid_target', error: targetInfo.error }
  const info = inspectTarget(targetInfo.targetAbs)
  if (!info.exists || !info.directory) return { applied: false, reason: 'target_missing', target: toForward(targetInfo.targetAbs), marker: read.marker }
  let addedRoot = false
  if (!discovery.roots.some((r) => samePath(path.resolve(r), targetInfo.targetAbs))) {
    discovery.roots.push(targetInfo.targetAbs)
    addedRoot = true
  }
  let addedOverview = false
  if (!Object.prototype.hasOwnProperty.call(discovery.required, 'overview')) {
    discovery.required.overview = {
      path: path.join(targetInfo.targetAbs, 'README.md'),
      layer: 'routing',
      owner: 'dsh-agentdocs-tree',
      injectedBy: 'none',
      aliases: [],
      injected: false,
      editable: false,
    }
    addedOverview = true
  }
  return { applied: true, target: toForward(targetInfo.targetAbs), relative: targetInfo.relative, addedRoot, addedOverview, marker: read.marker }
}

export function buildStarterSnapshot({ dataRoot, hubDir, starterConfig, templateDir = TEMPLATE_DIR }) {
  let template = null
  let templateError = null
  try { template = templateSummary(loadTemplate(templateDir)) } catch (err) { templateError = errMsg(err) }
  const read = readStarterMarker(hubDir)
  let currentTargetAbs = starterConfig.targetAbs
  let currentTargetRel = starterConfig.targetRel
  let targetSource = 'config'
  let markerTargetError = null
  let markerTargetAbs = null
  let markerTargetRel = null
  if (read.marker) {
    const targetInfo = resolveTargetPath(dataRoot, read.marker.target)
    if (targetInfo.ok) {
      markerTargetAbs = targetInfo.targetAbs
      markerTargetRel = targetInfo.relative
      const configExplicit = starterConfig.targetSpecified === true
      if (!configExplicit || samePath(starterConfig.targetAbs, markerTargetAbs)) {
        currentTargetAbs = markerTargetAbs
        currentTargetRel = markerTargetRel
        targetSource = 'marker'
      }
    } else {
      markerTargetError = targetInfo.error
    }
  }
  const info = inspectTarget(currentTargetAbs)
  const targetInitialized = Boolean(read.marker && markerTargetAbs && samePath(currentTargetAbs, markerTargetAbs))
  const markerTarget = markerTargetAbs ? { path: toForward(markerTargetAbs), relative: markerTargetRel } : null
  return {
    template,
    templateError,
    configTarget: starterConfig.targetRel,
    configTargetExplicit: starterConfig.targetSpecified === true,
    autoDiscover: starterConfig.autoDiscover,
    targetSource,
    targetInitialized,
    markerTarget,
    markerTargetDiffers: Boolean(markerTarget && !targetInitialized),
    target: {
      path: toForward(currentTargetAbs),
      relative: currentTargetRel,
      exists: info.exists,
      directory: info.directory,
      nonEmpty: info.nonEmpty,
      entryCount: info.entryCount,
      error: info.error || markerTargetError,
    },
    initialized: Boolean(read.marker),
    marker: read.marker,
    markerError: read.error || markerTargetError,
  }
}
/** 指令骨架目标：user-system 写入配置的 filePath，AGENTS 写入 DSH 主目录下的 AGENTS.md。只写缺失文件，已有文件跳过不覆盖。 */
export function initializeInstructionsFromTemplate({ filePath, dshHome, templateDir = INSTRUCTIONS_TEMPLATE_DIR, now = new Date() }) {
  if (typeof filePath !== 'string' || filePath.trim() === '' || typeof dshHome !== 'string' || dshHome.trim() === '') {
    return { ok: false, code: 'invalid_target', error: '缺少指令文件路径或 DSH 主目录' }
  }
  let template
  try { template = loadTemplate(templateDir) } catch (err) {
    return { ok: false, code: err.code || 'template_error', error: errMsg(err) }
  }
  const destinations = {
    'user-system.md': path.resolve(filePath),
    'AGENTS.md': path.resolve(dshHome, 'AGENTS.md'),
  }
  const created = []
  const skipped = []
  const files = []
  for (const file of template.files) {
    const dest = destinations[file.name]
    if (!dest) return { ok: false, code: 'template_error', error: '未知的指令模板文件：' + file.name, created, skipped, files }
    const item = { name: file.name, path: toForward(dest), exists: fs.existsSync(dest) }
    if (item.exists) {
      item.status = 'skipped'
      skipped.push(file.name)
      files.push(item)
      continue
    }
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.writeFileSync(dest, renderTemplate(file.content, now), { encoding: 'utf8', flag: 'wx' })
      item.status = 'created'
      item.exists = true
      created.push(file.name)
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        item.status = 'skipped'
        item.exists = true
        skipped.push(file.name)
      } else {
        return { ok: false, code: 'write_failed', error: errMsg(err), created, skipped, files }
      }
    }
    files.push(item)
  }
  return {
    ok: true,
    template: { id: template.id, name: template.name, version: template.version },
    created, skipped, files,
  }
}

/** 设置页用的指令骨架状态：模板信息、两个目标路径与存在性。 */
export function buildInstructionsSnapshot({ dataRoot, filePath, dshHome, templateDir = INSTRUCTIONS_TEMPLATE_DIR }) {
  let template = null
  let templateError = null
  try { template = templateSummary(loadTemplate(templateDir)) } catch (err) { templateError = errMsg(err) }
  const targets = []
  const addTarget = (role, name, abs) => {
    const absNorm = path.resolve(abs)
    let relative = toForward(absNorm)
    if (typeof dataRoot === 'string' && dataRoot !== '' && isInsideDir(path.resolve(dataRoot), absNorm)) {
      const rel = path.relative(path.resolve(dataRoot), absNorm)
      if (rel !== '') relative = toForward(rel)
    }
    let exists = false
    try { exists = fs.existsSync(absNorm) } catch { exists = false }
    targets.push({ role, name, path: toForward(absNorm), relative, exists })
  }
  if (typeof filePath === 'string' && filePath !== '') addTarget('user-system', 'user-system.md', filePath)
  if (typeof dshHome === 'string' && dshHome !== '') addTarget('agents-global', 'AGENTS.md', path.join(dshHome, 'AGENTS.md'))
  const missing = targets.filter((t) => !t.exists).length
  return { template, templateError, targets, missing, initialized: targets.length > 0 && missing === 0 }
}
