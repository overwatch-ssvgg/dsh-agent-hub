#!/usr/bin/env node
/**
 * 发布前隐私/通用化预检：扫描仓库文本文件是否包含盘符绝对路径、POSIX 用户目录路径，
 * 以及通过环境变量 AGENT_GUIDE_PRIVATE_PATTERNS（逗号分隔）提供的本地私人词表。
 * 仅依赖 Node 内置模块；不修改任何文件。命中时退出码 1。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const SKIP_DIRS = new Set(['.git', 'node_modules'])
const slash = '/'
const patterns = [
  { name: 'Windows 盘符绝对路径', re: /(^|[^A-Za-z])[A-Za-z]:[\\/]/ },
  { name: 'POSIX 用户目录路径', re: new RegExp(slash + '(Use' + 'rs|ho' + 'me)' + slash) },
]
const extra = (process.env.AGENT_GUIDE_PRIVATE_PATTERNS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)

function walk(dir, out) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(ent.name)) continue
    const abs = path.join(dir, ent.name)
    if (ent.isDirectory()) walk(abs, out)
    else if (ent.isFile()) out.push(abs)
  }
}

const files = []
walk(ROOT, files)
const issues = []
let scanned = 0
for (const abs of files) {
  const buf = fs.readFileSync(abs)
  if (buf.includes(0)) continue
  const text = buf.toString('utf8')
  scanned += 1
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    for (const p of patterns) {
      if (p.re.test(lines[i])) issues.push({ file: path.relative(ROOT, abs).replace(/\\/g, slash), line: i + 1, pattern: p.name })
    }
    if (extra.some((term) => lines[i].includes(term))) {
      issues.push({ file: path.relative(ROOT, abs).replace(/\\/g, slash), line: i + 1, pattern: '本地私人词表' })
    }
  }
}
if (issues.length === 0) {
  console.log('release-check: 已扫描 ' + scanned + ' 个文件，未发现盘符/用户目录路径' +
    (extra.length > 0 ? '或本地私人词表命中' : '') + '。')
} else {
  console.log('release-check: 发现 ' + issues.length + ' 处可疑内容：')
  for (const it of issues) console.log('  ' + it.file + ':' + it.line + ' [' + it.pattern + ']')
  process.exitCode = 1
}
