#!/usr/bin/env node
/**
 * collect-baseline.mjs —— 通用基线采集脚本（可选，dsh-agentdocs-tree 自带）。
 *
 * 读取插件配置（或 profile 的 cordis.patch.yml 中的 agentdocs-tree 覆盖行）并采集指纹，
 * 写入配置的 hubDir/state/state.json，然后刷新 recent-changes.md 为无未对账状态。
 * 没有个人路径假设；不传 --config 时使用默认配置（只跟踪默认系统指令文件）。
 *
 * 用法：
 *   node scripts/collect-baseline.mjs [--config <cordis.patch.yml|config.json>] [--data-root <dir>] [--hub-dir <dir>] [--json]
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { collectFingerprints, markReconciled, resolvePaths, countsByCategory, manifestDigest } from '../change-watch.js'

function usage() {
  return '用法：node scripts/collect-baseline.mjs [--config <file>] [--data-root <dir>] [--hub-dir <dir>] [--json]'
}

function parseArgs(argv) {
  const opts = { config: null, dataRoot: null, hubDir: null, json: false, help: false }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--json') opts.json = true
    else if (a === '--help' || a === '-h') opts.help = true
    else if (a === '--config' || a === '--data-root' || a === '--hub-dir') {
      if (i + 1 >= argv.length) throw new Error(a + " 缺少参数值")
      const v = argv[++i]
      if (a === '--config') opts.config = v
      else if (a === '--data-root') opts.dataRoot = v
      else opts.hubDir = v
    } else if (a.startsWith('--config=')) opts.config = a.slice(9)
    else if (a.startsWith('--data-root=')) opts.dataRoot = a.slice(12)
    else if (a.startsWith('--hub-dir=')) opts.hubDir = a.slice(10)
    else throw new Error("未知参数：" + a)
  }
  return opts
}

async function loadYamlModule() {
  const profilesDir = path.join(resolvePaths().dsh, "profiles")
  const candidates = []
  if (process.env.DSH_PROFILE_DIR) {
    candidates.push(path.join(process.env.DSH_PROFILE_DIR, 'node_modules', 'yaml', 'dist', 'index.js'))
    candidates.push(path.join(process.env.DSH_PROFILE_DIR, 'node_modules', 'js-yaml', 'index.js'))
  }
  let dirs = []
  try { dirs = fs.readdirSync(profilesDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort() } catch { dirs = [] }
  for (const d of dirs) {
    candidates.push(path.join(profilesDir, d, 'node_modules', 'yaml', 'dist', 'index.js'))
    candidates.push(path.join(profilesDir, d, 'node_modules', 'js-yaml', 'index.js'))
  }
  candidates.push(path.join(process.cwd(), 'node_modules', 'yaml', 'dist', 'index.js'))
  candidates.push(path.join(process.cwd(), 'node_modules', 'js-yaml', 'index.js'))
  for (const c of candidates) {
    try { const mod = await import(pathToFileURL(c).href); if (mod) return mod } catch { /* 试下一个 */ }
  }
  throw new Error('找不到 YAML 解析模块（yaml / js-yaml）；可改用 JSON 配置文件或设置 DSH_PROFILE_DIR')
}

function pickAgentGuideConfig(doc) {
  if (Array.isArray(doc)) {
    for (const item of doc) {
      if (item && item.id === 'agentdocs-tree' && item.config !== undefined) return item.config || {}
    }
    for (const item of doc) {
      if (!item || !Array.isArray(item.insert)) continue
      for (const entry of item.insert) {
        if (entry && (entry.name === 'dsh-agentdocs-tree' || entry.id === 'agentdocs-tree')) return entry.config || {}
      }
    }
    return null
  }
  if (doc && typeof doc === "object") {
    if (doc.config && typeof doc.config === 'object' && (doc.id === 'agentdocs-tree' || doc.name === 'dsh-agentdocs-tree')) return doc.config
    return doc
  }
  return null
}

async function loadConfig(file) {
  const raw = fs.readFileSync(file, "utf8")
  let doc
  try { doc = JSON.parse(raw) } catch {
    const yamlMod = await loadYamlModule()
    doc = typeof yamlMod.parse === 'function' ? yamlMod.parse(raw) : yamlMod.default.load(raw)
  }
  const cfg = pickAgentGuideConfig(doc)
  if (cfg === null) throw new Error('在配置文件中找不到 agentdocs-tree 配置：' + file)
  return cfg
}

function resolveFrom(base, p) {
  const s = String(p || "").trim()
  if (s === "") return path.resolve(base)
  return path.isAbsolute(s) ? path.resolve(s) : path.resolve(base, s)
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) { console.log(usage()); return 0 }
  const cfg = opts.config ? await loadConfig(path.resolve(opts.config)) : {}
  const basePaths = resolvePaths()
  const rawDataRoot = opts.dataRoot || cfg.dataRoot
  const dataRoot = rawDataRoot ? resolveFrom(basePaths.root, rawDataRoot) : basePaths.root
  const rawHubDir = opts.hubDir || cfg.hubDir
  const hubDir = rawHubDir ? resolveFrom(dataRoot, rawHubDir) : basePaths.hubDir
  const defaultFile = path.join(hubDir, 'instructions', 'user-system.md')
  const file = cfg.file ? resolveFrom(hubDir, cfg.file) : defaultFile
  const w = cfg.changeWatch && typeof cfg.changeWatch === "object" ? cfg.changeWatch : {}
  const watchDataRoot = w.dataRoot ? resolveFrom(dataRoot, w.dataRoot) : dataRoot
  const defaultStateDir = path.join(hubDir, 'state')
  const stateFile = w.stateFile ? resolveFrom(hubDir, w.stateFile) : path.join(defaultStateDir, "state.json")
  const ledgerFile = w.ledgerFile ? resolveFrom(hubDir, w.ledgerFile) : path.join(defaultStateDir, "changes.jsonl")
  const recentFile = w.recentFile ? resolveFrom(hubDir, w.recentFile) : path.join(defaultStateDir, "recent-changes.md")
  const watchStateFile = path.join(path.dirname(stateFile), "watch-state.json")
  const paths = {
    home: basePaths.home, root: basePaths.root, dsh: basePaths.dsh,
    hubDir, stateDir: path.dirname(stateFile),
    instructionsDir: path.dirname(file), instructionFile: file,
    state: stateFile, ledger: ledgerFile, recent: recentFile, watchState: watchStateFile,
  }
  const groups = Array.isArray(w.groups) && w.groups.length > 0
    ? w.groups
    : [{ id: 'instruction', category: 'instruction', files: [file] }]
  const deps = w.deps && typeof w.deps === 'object' ? w.deps : undefined
  const fingerprints = collectFingerprints({ paths, dataRoot: watchDataRoot, groups, deps, fresh: true })
  const generatedAt = new Date().toISOString()
  const state = {
    generatedAt,
    source: 'dsh-agentdocs-tree/scripts/collect-baseline.mjs',
    hubDir, dataRoot: watchDataRoot,
    fingerprints,
  }
  fs.mkdirSync(path.dirname(stateFile), { recursive: true })
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n", "utf8")
  markReconciled({ paths, fingerprints, baselineAt: generatedAt })
  const counts = countsByCategory(fingerprints.files.map((f) => ({ category: f.category })))
  const summary = {
    ok: true, stateFile, baselineAt: generatedAt,
    files: fingerprints.files.length, deps: fingerprints.deps.length,
    counts, digest: manifestDigest(fingerprints),
  }
  if (opts.json) { console.log(JSON.stringify(summary, null, 2)); return 0 }
  console.log('基线已写入：' + stateFile)
  console.log('文件 ' + summary.files + ' 个，依赖 ' + summary.deps + ' 个，digest ' + summary.digest.slice(0, 12))
  console.log('recent-changes.md 已刷新为无未对账变更：' + recentFile)
  return 0
}

main().then((code) => process.exit(code)).catch((err) => {
  console.error("[FAIL] " + (err && err.stack ? err.stack : err))
  process.exit(1)
})
