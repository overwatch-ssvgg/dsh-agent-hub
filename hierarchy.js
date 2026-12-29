/** 文档层级：从 Markdown/文本中提取本地引用，并解析为候选绝对路径。纯函数，无插件状态。 */
import fs from 'node:fs'
import path from 'node:path'

export const REF_TEXT_EXTS = new Set(['.md', '.mdx', '.markdown', '.txt'])

export function isRefTextPath(absPath) {
  return REF_TEXT_EXTS.has(path.extname(String(absPath)).toLowerCase())
}

function stripLinkTarget(raw) {
  let s = String(raw || '').trim()
  if (s.startsWith('<') && s.endsWith('>')) s = s.slice(1, -1).trim()
  return s
}

function looksLikeLocalPath(s, kind) {
  if (!s || s.length > 1024) return false
  if (/\s/.test(s)) {
    if (kind !== 'markdown') return false
    if (!/^[A-Za-z]:[\\/]/.test(s) && !s.includes('/') && !s.includes('\\')) return false
  }
  if (/[:*?"<>|]/.test(s.replace(/^[A-Za-z]:/, ''))) return false
  const base = s.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || ''
  if (!base || base === '.' || base === '..') return false
  if (base.startsWith('.') && !/^\.[^.]+\.[^.]+$/.test(base)) return false
  if (kind === 'markdown') return true
  if (/\.[A-Za-z0-9]{1,10}$/.test(base)) return true
  if (s.includes('/') || s.includes('\\')) return true
  return base.toLowerCase() === 'readme' || base.toLowerCase() === 'agents' || base.toLowerCase() === 'license'
}

function cleanRef(raw, kind) {
  let s = stripLinkTarget(raw)
  if (!s) return ''
  if (/^(?:https?|mailto|data|javascript|ftp|tel|file):/i.test(s)) return ''
  if (s.startsWith('#')) return ''
  if (s.startsWith('//')) return ''
  const hash = s.indexOf('#')
  if (hash >= 0) s = s.slice(0, hash)
  if (kind === 'markdown') {
    const q = s.indexOf('?')
    if (q >= 0) s = s.slice(0, q)
  }
  if (!s) return ''
  if (/[<>*{}|$]/.test(s)) return ''
  if (/<[^>]*>|YYYY|\{YYYY\}|\$\{/.test(s)) return ''
  if (kind === 'markdown') {
    try { s = decodeURIComponent(s) } catch { /* 保留原串 */ }
  }
  s = s.replace(/[。，；：、]+$/g, '')
  if (!looksLikeLocalPath(s, kind)) return ''
  return s
}

export function extractDocRefs(text) {
  const out = []
  const seen = new Set()
  const push = (raw, kind) => {
    const s = cleanRef(raw, kind)
    if (!s) return
    const key = kind + '\u0000' + s.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push({ raw: s, kind })
  }
  const mdRe = /!?\[[^\]\n]*\]\(\s*(<[^>\n]+>|[^\s)\n]+)(?:\s+["'][^"'\n]*["'])?\s*\)/g
  let m
  while ((m = mdRe.exec(text)) !== null) push(m[1], 'markdown')
  const codeRe = /`([^`\n]+)`/g
  while ((m = codeRe.exec(text)) !== null) push(m[1], 'code')
  return out
}

export function resolveRefCandidates(fromAbs, raw, dataRootAbs) {
  const s = String(raw || '').trim()
  if (!s) return []
  const out = []
  const add = (p) => {
    const abs = path.resolve(p)
    if (!out.some((x) => x.toLowerCase() === abs.toLowerCase())) out.push(abs)
  }
  if (path.isAbsolute(s) || /^[A-Za-z]:[\\/]/.test(s)) add(s)
  else {
    add(path.resolve(path.dirname(fromAbs), s))
    if (dataRootAbs) add(path.resolve(dataRootAbs, s))
  }
  return out
}

export function resolveExistingRef(fromAbs, raw, dataRootAbs) {
  const candidates = resolveRefCandidates(fromAbs, raw, dataRootAbs)
  for (const cand of candidates) {
    let st
    try { st = fs.statSync(cand) } catch { continue }
    if (st.isFile()) return { abs: cand, existedAsDir: false, candidates }
    if (st.isDirectory()) {
      for (const name of ['README.md', 'AGENTS.md', 'README.txt']) {
        const child = path.join(cand, name)
        try { if (fs.statSync(child).isFile()) return { abs: child, existedAsDir: true, candidates } } catch { /* 继续 */ }
      }
    }
  }
  return { abs: null, existedAsDir: false, candidates }
}

export function textMentionsPath(text, childAbs, parentAbs) {
  const hay = String(text || '').toLowerCase()
  let decodedHay = hay
  try { decodedHay = decodeURIComponent(hay) } catch { /* 保留原文，按原样匹配 */ }
  const rel = path.relative(parentAbs, childAbs)
  const probes = []
  const childBase = path.basename(childAbs)
  const childDir = path.dirname(childAbs)
  const dirBase = path.basename(childDir)
  const generic = /^(readme(\.[^.]+)?|agents\.md)$/i.test(childBase)
  if (!generic) probes.push(childBase)
  if (childDir.toLowerCase() !== String(parentAbs).toLowerCase()) probes.push(dirBase)
  probes.push(rel.replace(/\\/g, '/'))
  for (const p of probes) {
    const q = p.toLowerCase()
    if (q.length > 1 && (hay.includes(q) || decodedHay.includes(q))) return true
  }
  return false
}
