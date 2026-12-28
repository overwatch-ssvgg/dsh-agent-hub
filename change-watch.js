/**
 * change-watch.js —— DSH 内部动态变更感知的共享实现（只读检测 + 按需留痕）。
 * 被 dsh-agent-hub 插件（提示词组装时快路径检测）、基线采集脚本与只读查询脚本共用。
 * 不依赖任何外部进程、系统计划任务或第三方包；只使用 Node 内置模块。
 * 默认只跟踪插件自己的指令文件；更广范围由调用方通过 groups / deps 显式配置。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

export const CHANGE_WATCH_VERSION = 1
export const CATEGORY_ORDER = ['profile', 'config', 'instruction', 'workspace', 'skill', 'plugin', 'script', 'dep']
export const CATEGORY_LABELS = {
  profile: 'profile 配置',
  config: 'DSH 配置',
  instruction: '系统指令',
  workspace: '工作区指令',
  skill: '技能',
  plugin: '自写插件',
  script: '工具脚本',
  dep: '依赖版本',
}

const SKIP_DIRS = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv', 'cache', '缓存', 'models', 'pnpm-store'])
export const HUB_DIR_NAME = 'dsh-agent-hub'
export const STATE_SUBDIR = 'state'
export const INSTRUCTION_SUBDIR = 'instructions'
export const INSTRUCTION_FILENAME = 'user-system.md'
export const STATE_FILENAMES = {
  state: 'state.json',
  ledger: 'changes.jsonl',
  recent: 'recent-changes.md',
  watchState: 'watch-state.json',
}

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex')
const toPosix = (s) => String(s).split(path.sep).join('/')
const toForward = (s) => String(s).replace(/\\/g, '/')
const errText = (err) => String((err && err.message) || err)

export function resolvePaths(home) {
  const raw = home || process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const h = path.resolve(raw)
  const isDshHome = path.basename(h).toLowerCase() === '.dsh'
  const root = isDshHome ? path.dirname(h) : h
  const dsh = isDshHome ? h : path.join(root, '.dsh')
  const hubDir = path.join(dsh, HUB_DIR_NAME)
  const stateDir = path.join(hubDir, STATE_SUBDIR)
  const instructionsDir = path.join(hubDir, INSTRUCTION_SUBDIR)
  return {
    home: h,
    root,
    dsh,
    hubDir,
    stateDir,
    instructionsDir,
    instructionFile: path.join(instructionsDir, INSTRUCTION_FILENAME),
    state: path.join(stateDir, STATE_FILENAMES.state),
    ledger: path.join(stateDir, STATE_FILENAMES.ledger),
    recent: path.join(stateDir, STATE_FILENAMES.recent),
    watchState: path.join(stateDir, STATE_FILENAMES.watchState),
  }
}

export function formatLocalTime(value) {
  if (!value) return '未知'
  const d = value instanceof Date ? value : new Date(value)
  if (!Number.isFinite(d.getTime())) return '未知'
  const q = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + q(d.getMonth() + 1) + '-' + q(d.getDate()) + ' ' + q(d.getHours()) + ':' + q(d.getMinutes())
}

function shouldSkipFile(name) {
  return /\.bak(?:$|[-.])/i.test(name) || name.endsWith('~') || /\.tmp$/i.test(name) || name.startsWith('~$')
}

function statFile(abs) {
  try {
    const st = fs.statSync(abs)
    if (!st.isFile()) return null
    return { size: st.size, mtimeMs: Math.round(st.mtimeMs) }
  } catch { return null }
}

function sha256File(abs) {
  try { return sha256(fs.readFileSync(abs)) } catch { return null }
}

function readJsonSafe(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
}

function isInsideDir(parent, child) {
  const rel = path.relative(String(parent).toLowerCase(), String(child).toLowerCase())
  if (rel === '') return true
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}

function fingerprintId(abs, dataRoot) {
  const rootAbs = path.resolve(dataRoot)
  const absPath = path.resolve(abs)
  if (isInsideDir(rootAbs, absPath)) {
    const rel = path.relative(rootAbs, absPath)
    if (rel !== '') return toPosix(rel)
  }
  return toPosix(absPath)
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

const hasGlobChars = (s) => /[*?]/.test(String(s))

function displayPath(abs, paths) {
  const p = paths || resolvePaths()
  const base = p.root || p.dsh
  try {
    const rel = path.relative(base, abs)
    if (rel !== '' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)) {
      const sep = process.platform === 'win32' ? '\\' : '/'
      return rel.split(path.sep).join(sep)
    }
  } catch { /* 回退绝对路径 */ }
  return toForward(abs)
}

function categorizedKeys(counts) {
  const known = CATEGORY_ORDER.filter((c) => counts && counts[c])
  const extra = Object.keys(counts || {}).filter((c) => counts[c] && !CATEGORY_ORDER.includes(c)).sort()
  return known.concat(extra)
}

function collectDeps(dataRoot, depsCfg) {
  if (!depsCfg || typeof depsCfg !== 'object' || typeof depsCfg.profileDir !== 'string' || depsCfg.profileDir.trim() === '') return []
  const profileDir = path.resolve(dataRoot, depsCfg.profileDir)
  const pkg = readJsonSafe(path.join(profileDir, 'package.json'))
  if (!pkg || typeof pkg !== 'object') return []
  const deps = (pkg.dependencies && typeof pkg.dependencies === 'object') ? pkg.dependencies : {}
  const bundleArr = (pkg.dsh && pkg.dsh.profile && Array.isArray(pkg.dsh.profile.bundles)) ? pkg.dsh.profile.bundles : []
  const bundles = new Set(bundleArr)
  return Object.keys(deps).map((name) => {
    const dir = path.join(profileDir, 'node_modules', ...String(name).split('/'))
    const meta = readJsonSafe(path.join(dir, 'package.json'))
    const installed = meta && typeof meta.version === 'string' ? meta.version : null
    return { name, declared: String(deps[name]), installed, bundle: bundles.has(name) }
  }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
}

function normalizeGroups(options, p) {
  if (options.groups === undefined || (Array.isArray(options.groups) && options.groups.length === 0)) {
    return [{ id: 'instruction', category: 'instruction', files: [p.instructionFile] }]
  }
  if (!Array.isArray(options.groups)) return []
  return options.groups.filter((g) => g && typeof g === 'object' && !Array.isArray(g))
}

/**
 * 采集当前指纹。mtimeMs 仅作快路径；未传 fresh 且 baseline 里 size+mtimeMs 一致时复用 baseline 的 sha256，不读文件。
 * options.groups 为非空数组时按组采集；未传或空数组时只采集插件自己的指令文件。
 */
export function collectFingerprints(options = {}) {
  const p = options.paths || resolvePaths(options.home)
  const dataRoot = path.resolve(options.dataRoot || p.root)
  const entries = new Map()
  const addFile = (abs, category) => {
    if (!category || typeof category !== 'string') return
    const full = path.resolve(abs)
    const id = fingerprintId(full, dataRoot)
    if (entries.has(id)) return
    const st = statFile(full)
    if (!st) return
    entries.set(id, { path: id, category, abs: full, size: st.size, mtimeMs: st.mtimeMs })
  }
  const addTree = (absDir, category) => {
    if (!category || typeof category !== 'string') return
    const stack = [path.resolve(absDir)]
    while (stack.length > 0) {
      const dir = stack.pop()
      let ents
      try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch { continue }
      for (const ent of ents) {
        const abs = path.join(dir, ent.name)
        if (ent.isSymbolicLink()) continue
        if (ent.isDirectory()) {
          if (SKIP_DIRS.has(ent.name.toLowerCase())) continue
          stack.push(abs)
          continue
        }
        if (!ent.isFile() || shouldSkipFile(ent.name)) continue
        addFile(abs, category)
      }
    }
  }
  const addGlob = (pattern, category) => {
    if (!category || typeof category !== 'string' || typeof pattern !== 'string' || pattern.trim() === '') return
    const raw = pattern.trim()
    if (!hasGlobChars(raw)) { addFile(path.resolve(dataRoot, raw), category); return }
    const absolute = path.isAbsolute(raw)
    const baseRoot = absolute ? path.parse(raw).root : dataRoot
    const patternRel = absolute ? toForward(path.relative(baseRoot, raw)) : toForward(raw).replace(/^\.\//, '')
    const segs = patternRel.split('/')
    const firstWild = segs.findIndex((s) => hasGlobChars(s))
    const prefix = (firstWild > 0 ? segs.slice(0, firstWild) : []).join('/')
    const walkRoot = path.join(baseRoot, prefix)
    const re = globToRegExp(patternRel)
    const stack = [walkRoot]
    while (stack.length > 0) {
      const dir = stack.pop()
      let ents
      try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch { continue }
      for (const ent of ents) {
        const abs = path.join(dir, ent.name)
        if (ent.isSymbolicLink()) continue
        if (ent.isDirectory()) {
          if (SKIP_DIRS.has(ent.name.toLowerCase())) continue
          stack.push(abs)
          continue
        }
        if (!ent.isFile() || shouldSkipFile(ent.name)) continue
        const rel = toForward(path.relative(baseRoot, abs))
        if (re.test(rel)) addFile(abs, category)
      }
    }
  }
  const addMirror = (mirror, groupCategory) => {
    if (!mirror || typeof mirror !== 'object') return
    const fromAbs = path.resolve(dataRoot, String(mirror.from || ''))
    const toAbs = path.resolve(dataRoot, String(mirror.to || ''))
    let items = []
    try { items = fs.readdirSync(fromAbs, { withFileTypes: true }) } catch { return }
    for (const ent of items) {
      if (ent.isSymbolicLink() || !ent.isDirectory()) continue
      const src = path.join(fromAbs, ent.name)
      if (!fs.existsSync(path.join(src, 'package.json'))) continue
      const copyDir = path.join(toAbs, ent.name)
      let lst
      try { lst = fs.lstatSync(copyDir) } catch { continue }
      // 仅跟踪真实目录副本；Junction/符号链接指向源目录，已由源目录树覆盖，跳过避免重复。
      if (!lst.isDirectory() || lst.isSymbolicLink()) continue
      try {
        if (fs.realpathSync(copyDir).toLowerCase() === fs.realpathSync(src).toLowerCase()) continue
      } catch { continue }
      addTree(copyDir, mirror.category || groupCategory)
    }
  }
  for (const group of normalizeGroups(options, p)) {
    const category = group.category
    for (const f of Array.isArray(group.files) ? group.files : []) addGlob(f, category)
    for (const g of Array.isArray(group.globs) ? group.globs : []) addGlob(g, category)
    for (const d of Array.isArray(group.dirs) ? group.dirs : []) {
      if (typeof d === 'string' && d.trim() !== '') addTree(path.resolve(dataRoot, d.trim()), category)
    }
    for (const m of Array.isArray(group.mirrors) ? group.mirrors : []) addMirror(m, category)
  }
  const baselineMap = new Map()
  if (options.baseline && Array.isArray(options.baseline.files)) {
    for (const f of options.baseline.files) if (f && f.path) baselineMap.set(f.path, f)
  }
  const files = []
  for (const e of entries.values()) {
    let digest = null
    const base = baselineMap.get(e.path)
    if (!options.fresh && base && base.sha256 && base.size === e.size && Math.round(base.mtimeMs) === e.mtimeMs) {
      digest = base.sha256
    } else {
      digest = sha256File(e.abs)
    }
    if (!digest) continue
    files.push({ path: e.path, category: e.category, size: e.size, mtimeMs: e.mtimeMs, sha256: digest })
  }
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  const deps = collectDeps(dataRoot, options.deps)
  return { version: CHANGE_WATCH_VERSION, files, deps }
}

export function manifestDigest(fp) {
  const files = ((fp && fp.files) || []).map((f) => [f.path, f.size, f.sha256]).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
  const deps = ((fp && fp.deps) || []).map((d) => [d.name, d.declared ?? null, d.installed ?? null, Boolean(d.bundle)]).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
  return sha256(JSON.stringify({ files, deps }))
}

export function cleanDigestFor(fp) {
  return 'clean|' + manifestDigest(fp)
}

const depVal = (d) => ({ declared: d.declared ?? null, installed: d.installed ?? null, bundle: Boolean(d.bundle) })

export function diffFingerprints(baseline, current) {
  const out = []
  const bFiles = new Map(((baseline && baseline.files) || []).map((f) => [f.path, f]))
  const cFiles = new Map(((current && current.files) || []).map((f) => [f.path, f]))
  for (const [p, c] of cFiles) {
    const b = bFiles.get(p)
    if (!b) {
      out.push({ kind: 'added', category: c.category, path: p, before: null, after: { size: c.size, sha256: c.sha256 } })
    } else if (b.sha256 !== c.sha256) {
      out.push({ kind: 'modified', category: c.category, path: p, before: { size: b.size, sha256: b.sha256 }, after: { size: c.size, sha256: c.sha256 } })
    }
  }
  for (const [p, b] of bFiles) {
    if (!cFiles.has(p)) out.push({ kind: 'removed', category: b.category, path: p, before: { size: b.size, sha256: b.sha256 }, after: null })
  }
  const bDeps = new Map(((baseline && baseline.deps) || []).map((d) => [d.name, d]))
  const cDeps = new Map(((current && current.deps) || []).map((d) => [d.name, d]))
  const depNames = new Set([...bDeps.keys(), ...cDeps.keys()])
  for (const name of [...depNames].sort()) {
    const b = bDeps.get(name)
    const c = cDeps.get(name)
    const rel = 'node_modules/' + name
    if (!b && c) out.push({ kind: 'added', category: 'dep', path: rel, before: null, after: depVal(c), name })
    else if (b && !c) out.push({ kind: 'removed', category: 'dep', path: rel, before: depVal(b), after: null, name })
    else if (b && c && (b.installed !== c.installed || b.declared !== c.declared || Boolean(b.bundle) !== Boolean(c.bundle))) {
      out.push({ kind: 'modified', category: 'dep', path: rel, before: depVal(b), after: depVal(c), name })
    }
  }
  const order = new Map(CATEGORY_ORDER.map((c, i) => [c, i]))
  out.sort((a, b) => {
    const ca = order.has(a.category) ? order.get(a.category) : 99
    const cb = order.has(b.category) ? order.get(b.category) : 99
    if (ca !== cb) return ca - cb
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
  })
  return out
}

export function countsByCategory(changes) {
  const counts = {}
  for (const c of changes || []) counts[c.category] = (counts[c.category] || 0) + 1
  return counts
}

export function formatCounts(counts) {
  const parts = []
  for (const cat of categorizedKeys(counts)) {
    parts.push((CATEGORY_LABELS[cat] || cat) + ' ' + counts[cat])
  }
  return parts.length ? parts.join('、') : '无变化'
}

export function compactPath(p) {
  const s = String(p || '')
  const parts = s.split('/')
  return parts.length <= 2 ? s : parts.slice(-2).join('/')
}

export function describeDepChange(c, short = false) {
  const name = c.name || String(c.path || '').replace(/^node_modules\//, '')
  const b = c.before
  const a = c.after
  const segs = []
  if (!b && a) return name + ' 新增（' + (a.installed || '未安装') + '）'
  if (b && !a) return name + ' 移除（原 ' + (b.installed || '未安装') + '）'
  if (b && a) {
    if (b.installed !== a.installed) segs.push((b.installed || '未安装') + '→' + (a.installed || '未安装'))
    if (b.declared !== a.declared) segs.push('声明 ' + (b.declared || '—') + '→' + (a.declared || '—'))
    if (Boolean(b.bundle) !== Boolean(a.bundle)) segs.push('bundle ' + (b.bundle ? '是' : '否') + '→' + (a.bundle ? '是' : '否'))
  }
  return name + ' ' + (segs.join('；') || '变化')
}

export function describeChange(c, short = false) {
  if (c.category === 'dep') return describeDepChange(c, short)
  const pathText = short ? compactPath(c.path) : c.path
  const sign = c.kind === 'added' ? '+' : c.kind === 'removed' ? '-' : '~'
  if (c.kind === 'added') return sign + ' ' + pathText + ' (' + ((c.after && c.after.size) ?? '?') + ' B)'
  if (c.kind === 'removed') return sign + ' ' + pathText + ' (' + ((c.before && c.before.size) ?? '?') + ' B)'
  const bs = String((c.before && c.before.sha256) || '').slice(0, 8)
  const as = String((c.after && c.after.sha256) || '').slice(0, 8)
  return sign + ' ' + pathText + ' (' + ((c.before && c.before.size) ?? '?') + '→' + ((c.after && c.after.size) ?? '?') + ' B, ' + bs + '→' + as + ')'
}

export function previewChanges(changes, maxPreview = 5, counts = null) {
  const groups = []
  let shown = 0
  const cats = categorizedKeys(counts || countsByCategory(changes || []))
  for (const cat of cats) {
    const list = (changes || []).filter((c) => c.category === cat)
    if (!list.length) continue
    const label = (CATEGORY_LABELS[cat] || cat) + ' ' + (counts && counts[cat] != null ? counts[cat] : list.length)
    if (shown >= maxPreview) { groups.push(label); continue }
    const vals = []
    const take = Math.min(2, list.length, Math.max(0, maxPreview - shown))
    for (const c of list.slice(0, take)) vals.push(c.category === 'dep' ? describeDepChange(c, true) : compactPath(c.path))
    shown += vals.length
    groups.push(label + '（' + vals.join('、') + (list.length > vals.length ? ' 等' : '') + '）')
  }
  return groups.join('；')
}

export function formatNotice(result, paths) {
  if (!result || !result.changed) return ''
  const p = paths || resolvePaths()
  const preview = previewChanges(result.changes || [], 5, result.counts || {})
  return '⚠ DSH 检测到未对账变更（基线 ' + formatLocalTime(result.baselineAt) + '）：' + preview +
    '。请重新运行基线采集脚本刷新基线；详情见 ' + displayPath(p.ledger, p) + '。'
}

export function summarizeChanges(changes) {
  return (changes || []).map((c) => describeChange(c, false))
}

export function renderRecentMarkdown(event, paths) {
  const p = paths || resolvePaths()
  const counts = event.counts || {}
  const stateText = displayPath(p.state, p)
  const ledgerText = displayPath(p.ledger, p)
  const lines = [
    '# 最近变更（自动生成 · 勿手改）',
    '',
    '> **职责**：显示最近一次检测到的 DSH 未对账变更摘要。',
    '> **不负责**：完整历史（见 `' + ledgerText + '`）；替代对账与文档修正。',
    '> **真源**：`' + stateText + '` 的 fingerprints 字段与 `' + ledgerText + '`；本文件由 dsh-agent-hub 检测到漂移时自动重写，对账后由基线采集脚本刷新。',
    '> **改完验证**：重新运行基线采集脚本或变更查询脚本，确认当前漂移状态。',
    '',
    '- **状态**：有未对账变更',
    '- **检测时间**：' + formatLocalTime(event.at),
    '- **基线时间**：' + formatLocalTime(event.baselineAt),
    '- **事件 ID**：`' + (event.eventId || '') + '`',
    '- **汇总**：' + formatCounts(counts) + '，共 ' + (event.changes || []).length + ' 项',
    '',
    '## 明细',
    '',
  ]
  for (const c of event.changes || []) {
    const cat = CATEGORY_LABELS[c.category] || c.category
    lines.push('- **' + cat + '** ' + describeChange(c, false))
  }
  if (!event.changes || event.changes.length === 0) lines.push('- （无）')
  lines.push('', '对账后请重新运行基线采集脚本更新基线；本文件届时会刷新为「当前无未对账变更」。', '')
  return lines.join('\n')
}

export function renderNoPendingRecent(info = {}, paths) {
  const p = paths || resolvePaths()
  const stateText = displayPath(p.state, p)
  const ledgerText = displayPath(p.ledger, p)
  const lines = [
    '# 最近变更（自动生成 · 勿手改）',
    '',
    '> **职责**：显示最近一次检测到的 DSH 未对账变更摘要。',
    '> **不负责**：完整历史（见 `' + ledgerText + '`）；替代对账与文档修正。',
    '> **真源**：`' + stateText + '` 的 fingerprints 字段与 `' + ledgerText + '`；本文件由 dsh-agent-hub 检测到漂移时自动重写，对账后由基线采集脚本刷新。',
    '> **改完验证**：重新运行基线采集脚本或变更查询脚本，确认当前漂移状态。',
    '',
    '- **状态**：当前无未对账变更',
    '- **基线时间**：' + formatLocalTime(info.baselineAt),
    '- **基线摘要**：' + (info.baselineDigest ? '`' + String(info.baselineDigest).slice(0, 12) + '`' : '—'),
    '',
    '历史事件见 `' + ledgerText + '`。',
    '',
  ]
  return lines.join('\n')
}

export function readWatchState(paths) {
  const s = readJsonSafe(paths.watchState)
  return s && typeof s === 'object' ? s : null
}

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', 'utf8')
}

export function appendLedgerEvent(paths, event) {
  fs.mkdirSync(path.dirname(paths.ledger), { recursive: true })
  fs.appendFileSync(paths.ledger, JSON.stringify(event) + '\n', 'utf8')
}

export function compactEventChange(c) {
  const out = { kind: c.kind, category: c.category, path: c.path }
  if (c.name) out.name = c.name
  if (c.before && c.category === 'dep') out.before = c.before
  if (c.after && c.category === 'dep') out.after = c.after
  if (c.before && c.category !== 'dep') out.before = { size: c.before.size, sha256: String(c.before.sha256 || '').slice(0, 12) }
  if (c.after && c.category !== 'dep') out.after = { size: c.after.size, sha256: String(c.after.sha256 || '').slice(0, 12) }
  return out
}

export function readLedger(paths) {
  let text = ''
  try { text = fs.readFileSync(paths.ledger, 'utf8') } catch { return [] }
  const events = []
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim()
    if (!s) continue
    try { const o = JSON.parse(s); if (o && typeof o === 'object') events.push(o) } catch { /* 跳过坏行 */ }
  }
  return events
}

export function parseSince(input, now = Date.now()) {
  const raw = String(input == null ? '' : input).trim()
  if (!raw) throw new Error('--since 需要时间值')
  const rel = /^(\d+)\s*(m|h|d|w)$/i.exec(raw)
  if (rel) {
    const mult = { m: 60 * 1000, h: 3600 * 1000, d: 86400 * 1000, w: 7 * 86400 * 1000 }[rel[2].toLowerCase()]
    return now - Number(rel[1]) * mult
  }
  let t = NaN
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) t = new Date(raw + 'T00:00:00').getTime()
  else if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?$/.test(raw)) t = new Date(raw.replace(' ', 'T')).getTime()
  else t = Date.parse(raw)
  if (!Number.isFinite(t)) throw new Error('无法解析 --since 时间：' + raw + '（支持 30m/12h/7d/2w 或 2026-12-28 00:00）')
  return t
}

export function filterEventsSince(events, sinceMs) {
  return (events || []).filter((e) => {
    const t = Date.parse(e && e.at ? e.at : '')
    return Number.isFinite(t) && t >= sinceMs
  })
}

function disabledResult(readOnly) {
  return { status: 'disabled', disabled: true, changed: false, notice: '', baselineAt: null, baselineDigest: null, changes: [], counts: {}, readOnly }
}

/**
 * 只读检查当前是否偏离基线；仅在 write=true 且非 readOnly 且该漂移 digest 尚未记录时落盘。
 */
export function checkForChanges(options = {}) {
  const p = options.paths || resolvePaths(options.home)
  const readOnly = options.readOnly === true
  if (options.enabled === false) return disabledResult(readOnly)
  const now = Number.isFinite(options.now) ? options.now : Date.now()
  const write = options.write !== false && !readOnly
  const dataRoot = options.dataRoot || p.root
  const state = readJsonSafe(p.state)
  const baseline = state && state.fingerprints
  if (!baseline || !Array.isArray(baseline.files) || baseline.version !== CHANGE_WATCH_VERSION) {
    return { status: 'no-baseline', changed: false, notice: '', baselineAt: null, baselineDigest: null, changes: [], counts: {}, readOnly }
  }
  const baselineAt = typeof state.generatedAt === 'string' ? state.generatedAt : null
  const current = collectFingerprints({ paths: p, dataRoot, groups: options.groups, deps: options.deps, baseline, fresh: false })
  const changes = diffFingerprints(baseline, current)
  const counts = countsByCategory(changes)
  if (changes.length === 0) {
    const cleanDigest = cleanDigestFor(baseline)
    const ws = readWatchState(p)
    if (write && (!ws || ws.lastDigest !== cleanDigest || ws.pending !== false)) {
      try {
        writeJsonAtomic(p.watchState, { version: 1, lastDigest: cleanDigest, pending: false, baselineAt, lastCheckedAt: new Date(now).toISOString() })
      } catch { /* 记录失败不影响 */ }
    }
    return { status: 'clean', changed: false, notice: '', baselineAt, baselineDigest: manifestDigest(baseline), changes: [], counts, readOnly }
  }
  const baseDigest = manifestDigest(baseline)
  const curDigest = manifestDigest(current)
  const eventId = sha256((baselineAt || '') + '|' + baseDigest + '|' + curDigest).slice(0, 12)
  const driftDigest = 'drift|' + eventId
  const ws = readWatchState(p)
  const already = Boolean(ws && ws.lastDigest === driftDigest)
  let recorded = false
  if (!already && write) {
    const event = {
      version: 1,
      eventId,
      at: new Date(now).toISOString(),
      baselineAt,
      source: 'dsh-agent-hub',
      summary: formatCounts(counts),
      counts,
      changes: changes.map(compactEventChange),
    }
    try {
      appendLedgerEvent(p, event)
      fs.mkdirSync(path.dirname(p.recent), { recursive: true })
      fs.writeFileSync(p.recent, renderRecentMarkdown(event, p), 'utf8')
      writeJsonAtomic(p.watchState, {
        version: 1, lastDigest: driftDigest, pending: true, baselineAt, eventId,
        lastDetectedAt: event.at, lastCheckedAt: new Date(now).toISOString(),
      })
      recorded = true
    } catch { /* 写盘失败仍返回提示，不抛 */ }
  }
  const result = {
    status: 'changed', changed: true, baselineAt, baselineDigest: baseDigest, currentDigest: curDigest,
    eventId, changes, counts, readOnly, recorded,
  }
  result.notice = formatNotice(result, p)
  return result
}

/** 插件侧复用：带 500ms 节流的 watcher，避免同一轮多次组装重复扫描。 */
export function createChangeWatcher(options = {}) {
  const paths = options.paths || resolvePaths(options.home)
  const throttleMs = Number.isFinite(options.throttleMs) ? options.throttleMs : 500
  const shared = { dataRoot: options.dataRoot, groups: options.groups, deps: options.deps, enabled: options.enabled }
  let last = null
  let lastAt = 0
  return {
    paths,
    check(opts = {}) {
      if (options.enabled === false || opts.enabled === false) {
        const result = disabledResult(opts.readOnly === true)
        last = { key: 'disabled', result }
        return result
      }
      const now = Number.isFinite(opts.now) ? opts.now : Date.now()
      const key = String(opts.readOnly === true) + '|' + String(opts.write !== false)
      if (!opts.force && last && last.key === key && now - lastAt < throttleMs) return last.result
      let result
      try {
        result = checkForChanges(Object.assign({}, shared, {
          paths: opts.paths || paths, readOnly: opts.readOnly === true, write: opts.write !== false, now,
        }))
      } catch (err) {
        result = { status: 'error', changed: false, notice: '', error: errText(err), changes: [], counts: {}, baselineAt: null, readOnly: opts.readOnly === true }
      }
      last = { key, result }
      lastAt = now
      return result
    },
    getLast() { return last ? last.result : null },
    reset() { last = null; lastAt = 0 },
  }
}

/** 基线采集后调用：刷新 recent-changes.md 为无未对账状态，并把 watcher 记录重置为干净基线。 */
export function markReconciled(options = {}) {
  const p = options.paths || resolvePaths(options.home)
  const fingerprints = options.fingerprints
  const baselineAt = options.baselineAt || new Date(options.now || Date.now()).toISOString()
  const baselineDigest = manifestDigest(fingerprints)
  try {
    fs.mkdirSync(path.dirname(p.recent), { recursive: true })
    fs.writeFileSync(p.recent, renderNoPendingRecent({ baselineAt, baselineDigest }, p), 'utf8')
  } catch { /* 生成物失败不改采集结果 */ }
  try {
    writeJsonAtomic(p.watchState, {
      version: 1, lastDigest: cleanDigestFor(fingerprints), pending: false, baselineAt,
      lastReconciledAt: new Date(options.now || Date.now()).toISOString(),
    })
  } catch { /* 同上 */ }
  return { baselineAt, baselineDigest }
}
