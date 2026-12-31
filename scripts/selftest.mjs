/**
 * dsh-agentdocs-tree 离线自检。
 * 全部使用假 ctx + 临时目录/临时文件，不写入真实 user-system.md。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { apply, inject, name, buildDocIndexText, safeBuildDocIndexText, DOC_INDEX_FALLBACK } from '../index.js'
import { textMentionsPath } from '../hierarchy.js'
import { isInsideDir, loadTemplate, INSTRUCTIONS_TEMPLATE_DIR } from '../starter.js'
import { parseDocHeader, buildDocMemory, collectDocMemoryCards } from '../components/index.js'
import { resolveComponentsConfig } from '../components/config.js'
import { registerWebRoute } from '../components/shared.js'
import {
  collectFingerprints, diffFingerprints, checkForChanges, createChangeWatcher,
  markReconciled, parseSince, readLedger, resolvePaths,
} from '../change-watch.js'

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-agentdocs-tree-selftest-'))
const MAX_BYTES = 12 * 1024
const SAVE_HOST = '127.0.0.1:59518'
const SAVE_ORIGIN = 'http://127.0.0.1:59518'


const results = []
function check(label, actual, expected) {
  let ok
  if (typeof expected === 'object' && expected !== null) {
    ok = JSON.stringify(actual) === JSON.stringify(expected)
  } else {
    ok = Object.is(actual, expected)
  }
  results.push({ label, ok })
  if (ok) {
    console.log('✓ ' + label)
  } else {
    console.log('✗ ' + label + '\n    实际: ' + JSON.stringify(actual) + '\n    期望: ' + JSON.stringify(expected))
  }
}

const sha = (data) => crypto.createHash('sha256').update(data).digest('hex')

function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, 'utf8')
}

function missingDocs(dir) {
  return {
    overview: path.join(dir, 'missing-overview.md'),
    rules: path.join(dir, 'missing-rules.md'),
    paths: path.join(dir, 'missing-paths.md'),
    scenarios: path.join(dir, 'missing-scenarios.md'),
  }
}

function cleanRequired(extra = {}) {
  return Object.assign({
    overview: null, rules: null, capabilities: null,
    experience: null, 'agents-global': null,
  }, extra)
}

function writeBytes(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, bytes)
}

const errorCodes = (list) => (list || []).map((e) => e.code)

function makeHarness(config, options = {}) {
  const sections = []
  const routes = new Map()
  const tools = []
  const ctx = {
    effect(fn) {
      const disposer = fn()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    systemPrompt: {
      section(options) {
        sections.push(options)
        return () => {}
      },
      async assemble() {
        const out = []
        for (const s of sections) {
          const text = typeof s.text === 'function' ? s.text() : (s.text || '')
          out.push({ name: s.name, order: s.order, interpolate: s.interpolate, text: text })
        }
        return { sections: out }
      },
    },
    webServer: {
      register(route) {
        routes.set(route.path, route)
        return () => {}
      },
      server: { address: () => ({ port: 12345 }) },
    },
    inject(deps, callback) {
      if (options.noInject) return
      if (options.toolsUnavailable) {
        callback({})
        return
      }
      callback({
        tools: {
          register(definition) {
            if (options.registerError) throw new Error(options.registerError)
            tools.push(definition)
          },
        },
      })
    },
  }
  if (options.readOnly) ctx.__dshAgentGuideReadOnly = true
  // 变更感知会扫描真实的 真实数据目录；离线自测默认关闭，专项用例直接调共享模块。
  if (options.changeWatch !== true) ctx.__dshAgentGuideDisableChangeWatch = true
  let actualConfig = config
  // 旧夹具只测 file/docs 兼容：不给 discovery 时补一个空发现配置，避免扫描真实目录。
  if (!options.rawConfig && config && config.discovery === undefined) {
    actualConfig = Object.assign({}, config, {
      discovery: {
        roots: [],
        include: [],
        exclude: [],
        required: cleanRequired({}),
      },
    })
  }
  apply(ctx, actualConfig)
  return { ctx, sections, routes, tools }
}

function makeReq({ method = 'GET', headers = {}, body = '', remoteAddress = '127.0.0.1' } = {}) {
  const buf = body === undefined || body === null
    ? Buffer.alloc(0)
    : Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8')
  const req = Readable.from(buf.length > 0 ? [buf] : [])
  req.method = method
  req.headers = headers
  req.url = '/'
  req.socket = { remoteAddress }
  return req
}

function makeRes() {
  return {
    status: 0,
    headers: null,
    body: '',
    writeHead(code, headers) { this.status = code; this.headers = headers; return this },
    end(chunk) {
      if (chunk !== undefined) {
        this.body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
      }
      return this
    },
  }
}

async function call(harness, routePath, options = {}) {
  const route = harness.routes.get(routePath)
  if (!route) throw new Error('route not registered: ' + routePath)
  const res = makeRes()
  await route.handler(makeReq(options), res)
  let json = null
  try { json = JSON.parse(res.body) } catch { /* 非 JSON */ }
  return { status: res.status, headers: res.headers, body: res.body, json }
}

function saveHeaders(extra = {}) {
  return Object.assign({
    host: SAVE_HOST,
    origin: SAVE_ORIGIN,
    'content-type': 'application/json',
  }, extra)
}

async function main() {
  const oldHome = process.env.DSH_HOME
  process.env.DSH_HOME = path.join(TMP, 'dsh-home')
  const defaultSystem = resolvePaths(process.env.DSH_HOME).instructionFile
  // ── A. 注册、旧 config.file 兼容、缺文件、创建文件、state 取证字段 ──
  {
    const dir = path.join(TMP, 'a')
    const file = path.join(dir, 'user-system.md')
    const harness = makeHarness({ file })

    check('导出 name', name, 'dsh-agentdocs-tree')
    check('导出 inject', inject, ['systemPrompt', 'webServer'])
    check('默认注册 2 个系统段（变更感知关闭）', harness.sections.length, 2)
    const section = harness.sections[0]
    check('段名', section.name, 'dsh-agentdocs-tree:instructions')
    check('段 order', section.order, 20)
    check('段 interpolate=false', section.interpolate, false)
    check('段 replacement 保留', section.replacement, '（用户系统级指令已更新，以下为准）')
    check('第 2 段是文档索引段', harness.sections[1].name, 'dsh-agentdocs-tree:doc-index')
    check('索引段 order=21', harness.sections[1].order, 21)
    check('索引段 interpolate=false', harness.sections[1].interpolate, false)
    check('默认没有变更感知段', harness.sections.length, 2)
    check('state 路由 auth', harness.routes.get('/api/agentdocs-tree/state').auth, 'anonymous')
    check('content 路由 auth', harness.routes.get('/api/agentdocs-tree/content').auth, 'required')
    check('save 路由 auth', harness.routes.get('/api/agentdocs-tree/save').auth, 'required')

    const st = await call(harness, '/api/agentdocs-tree/state')
    check('state 200', st.status, 200)
    check('旧 config.file 生效', st.json.file.path, file)
    check('缺文件 exists=false', st.json.file.exists, false)
    check('缺文件 error=FILE_NOT_FOUND', st.json.error, 'FILE_NOT_FOUND')
    check('缺文件不 match', st.json.match, false)
    check('缺文件 evaluatedAt=null', st.json.evaluatedAt, null)
    check('默认 docs 数量 0', st.json.docs.length, 0)
    check('默认 docs 为 []', st.json.docs, [])
    check('缺文件 section.name', st.json.section.name, 'dsh-agentdocs-tree:instructions')
    check('缺文件 section.present=false', st.json.section.present, false)
    check('缺文件 section.order', st.json.section.order, 20)
    check('缺文件 section 文本 sha 为空串哈希', st.json.section.sha256, sha(''))

    const ct = await call(harness, '/api/agentdocs-tree/content')
    check('缺文件 content 200', ct.status, 200)
    check('缺文件 content exists=false', ct.json.exists, false)
    check('缺文件 content 空串', ct.json.content, '')
    check('缺文件 content bytes 0', ct.json.bytes, 0)
    check('缺文件 content sha 空串哈希', ct.json.sha256, sha(''))
    check('缺文件 content error', ct.json.error, 'FILE_NOT_FOUND')

    // 缺文件时 baseSha=sha('') 允许新建，Localhost Host 也属于回环
    const created = await call(harness, '/api/agentdocs-tree/save', {
      method: 'POST',
      headers: { host: 'localhost:59518', origin: 'http://localhost:59518', 'content-type': 'application/json' },
      body: JSON.stringify({ content: '\uFEFF# 新指令\r\n', baseSha: sha('') }),
    })
    check('缺文件可新建 200', created.status, 200)
    check('新建 ok', created.json.ok, true)
    check('新建 sha', created.json.sha256, sha('# 新指令'))
    check('新建 bytes', created.json.bytes, Buffer.byteLength('# 新指令', 'utf8'))
    check('新建无备份 backupPath=null', created.json.backupPath, null)
    check('新建文件内容归一化', fs.readFileSync(file, 'utf8'), '# 新指令')

    const st2 = await call(harness, '/api/agentdocs-tree/state')
    check('新建后 exists=true', st2.json.file.exists, true)
    check('新建后 match=true', st2.json.match, true)
    check('新建后 bytes', st2.json.file.bytes, Buffer.byteLength('# 新指令', 'utf8'))
    check('新建后 sha', st2.json.file.sha256, sha('# 新指令'))
    check('新建后 error=null', st2.json.error, null)
    check('新建后 evaluatedAt 是字符串', typeof st2.json.evaluatedAt, 'string')
    check('新建后 section.present=true', st2.json.section.present, true)

    const stateFile = file.replace(/\.md$/i, '.state.json')
    check('state 文件已写', fs.existsSync(stateFile), true)
    const diskState = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    check('state 文件 evaluatedAt 存在', typeof diskState.evaluatedAt, 'string')
    check('state 文件 source=assembly', diskState.source, 'assembly')
    check('state 文件 section 名', diskState.section, 'dsh-agentdocs-tree:instructions')
    check('state 文件 order=20', diskState.order, 20)
    check('state 文件 sha 与注入一致', diskState.sha256, sha('# 新指令'))
    check('state 文件保留 dshVersion 字段', Object.prototype.hasOwnProperty.call(diskState, 'dshVersion'), true)
    check('state 文件保留 webUrl 字段', Object.prototype.hasOwnProperty.call(diskState, 'webUrl'), true)

    // content 只允许 GET
    const contentPost = await call(harness, '/api/agentdocs-tree/content', {
      method: 'POST',
      headers: saveHeaders(),
      body: '{}',
    })
    check('content POST 405', contentPost.status, 405)
    check('content 405 allow=GET', contentPost.json.allow, 'GET')
  }

  // ── A2. 默认空配置（真实 apply，不自动补 discovery）──
  {
    const h = makeHarness({}, { rawConfig: true })
    check('空配置注册 2 段', h.sections.length, 2)
    check('空配置无 order 22 段', h.sections.some((s) => s.order === 22), false)
    const st = await call(h, '/api/agentdocs-tree/state')
    check('空配置 docs=[]', st.json.docs, [])
    check('空配置仅 system 为 required', st.json.documents.filter((d) => d.required).map((d) => d.id), ['system'])
    check('空配置 changeWatch 关闭', [st.json.changeWatch.enabled, st.json.changeWatch.status], [false, 'disabled'])
  }

  // ── B. 归一化 / {{}} / 空文件 / 缓存 ──
  {
    const dir = path.join(TMP, 'b')
    const file = path.join(dir, 'user-system.md')
    writeFile(file, '\uFEFF# 标题\r\n\r\n正文  \r\n')
    const harness = makeHarness({ file, docs: missingDocs(path.join(dir, 'docs')) })
    const norm = '# 标题\n\n正文'

    check('BOM/CRLF 归一化注入', harness.sections[0].text(), norm)
    const st = await call(harness, '/api/agentdocs-tree/state')
    check('归一化后 bytes', st.json.file.bytes, Buffer.byteLength(norm, 'utf8'))
    check('归一化后 sha', st.json.file.sha256, sha(norm))
    check('归一化后 match', st.json.match, true)
    check('section sha 与注入一致', st.json.section.sha256, sha(norm))
    check('归一化后 overLimit=false', st.json.overLimit, false)
    check('归一化后 error=null', st.json.error, null)

    const ct = await call(harness, '/api/agentdocs-tree/content')
    check('content 归一化文本', ct.json.content, norm)
    check('content sha', ct.json.sha256, sha(norm))
    check('content bytes', ct.json.bytes, Buffer.byteLength(norm, 'utf8'))
    check('content exists=true', ct.json.exists, true)
    check('content overLimit=false', ct.json.overLimit, false)
    check('content mtimeMs 数字', Number.isFinite(ct.json.mtimeMs) && ct.json.mtimeMs > 0, true)

    writeFile(file, '前后 {{unknown_var}} 中间\r\n')
    check('含 {{}} 不抛错且原样注入', harness.sections[0].text(), '前后 {{unknown_var}} 中间')
    const stTemplate = await call(harness, '/api/agentdocs-tree/state')
    check('含 {{}} match=true', stTemplate.json.match, true)
    check('含 {{}} error=null', stTemplate.json.error, null)

    writeFile(file, '')
    check('空文件注入空串', harness.sections[0].text(), '')
    const stEmpty = await call(harness, '/api/agentdocs-tree/state')
    check('空文件 exists=true', stEmpty.json.file.exists, true)
    check('空文件 bytes=0', stEmpty.json.file.bytes, 0)
    check('空文件注入 sha 为空串哈希', stEmpty.json.file.sha256, sha(''))
    check('空文件 match=false', stEmpty.json.match, false)
    check('空文件 error=null', stEmpty.json.error, null)
    check('空文件 section.present=false', stEmpty.json.section.present, false)
    const ctEmpty = await call(harness, '/api/agentdocs-tree/content')
    check('空文件 content 空串', ctEmpty.json.content, '')
    check('空文件 content sha 空串哈希', ctEmpty.json.sha256, sha(''))
  }

  // ── C. 超限：截断注入、content 返回完整文本、保存拒绝 ──
  {
    const dir = path.join(TMP, 'c')
    const file = path.join(dir, 'user-system.md')
    const big = 'a'.repeat(13000)
    writeFile(file, big)
    const harness = makeHarness({ file, docs: missingDocs(path.join(dir, 'docs')) })
    const st = await call(harness, '/api/agentdocs-tree/state')
    check('超限 overLimit=true', st.json.overLimit, true)
    check('超限注入 bytes=12288', st.json.file.bytes, MAX_BYTES)
    check('超限注入 sha 为截断文本', st.json.file.sha256, sha('a'.repeat(MAX_BYTES)))
    check('超限 match=false', st.json.match, false)
    check('超限 error=null', st.json.error, null)
    check('超限 section.present=true', st.json.section.present, true)
    check('超限 section.bytes=12288', st.json.section.bytes, MAX_BYTES)

    const ct = await call(harness, '/api/agentdocs-tree/content')
    check('超限 content 返回完整文本', ct.json.content.length, 13000)
    check('超限 content bytes=13000', ct.json.bytes, 13000)
    check('超限 content overLimit=true', ct.json.overLimit, true)
    check('超限 content sha 为完整文本', ct.json.sha256, sha(big))

    const sv = await call(harness, '/api/agentdocs-tree/save', {
      method: 'POST',
      headers: saveHeaders(),
      body: JSON.stringify({ content: 'b'.repeat(13000), baseSha: ct.json.sha256 }),
    })
    check('超限保存 413', sv.status, 413)
    check('超限保存 code=too_large', sv.json.code, 'too_large')
    check('超限保存不写盘', fs.readFileSync(file, 'utf8'), big)
  }

  // ── D. 保存正常路径、备份生成与不覆盖、原子替换 ──
  {
    const dir = path.join(TMP, 'd')
    const file = path.join(dir, 'user-system.md')
    const oldRaw = '\uFEFF# 旧\r\n原文\r\n'
    writeFile(file, oldRaw)
    const harness = makeHarness({ file, docs: missingDocs(path.join(dir, 'docs')) })
    const ct = await call(harness, '/api/agentdocs-tree/content')
    check('保存前 content 归一化', ct.json.content, '# 旧\n原文')
    const base = ct.json.sha256

    const normNew = '# 新标题\n\n新正文'
    const sv = await call(harness, '/api/agentdocs-tree/save', {
      method: 'POST',
      headers: saveHeaders({ 'content-type': 'application/json; charset=utf-8' }),
      body: JSON.stringify({ content: '\uFEFF# 新标题\r\n\r\n新正文\r\n', baseSha: base }),
    })
    check('保存 200', sv.status, 200)
    check('保存 ok=true', sv.json.ok, true)
    check('保存 sha256 为归一化新内容', sv.json.sha256, sha(normNew))
    check('保存 bytes 为归一化新内容', sv.json.bytes, Buffer.byteLength(normNew, 'utf8'))
    check('保存返回 backupPath 字符串', typeof sv.json.backupPath, 'string')
    check('备份文件存在', fs.existsSync(sv.json.backupPath), true)
    check('备份文件名格式', /^user-system-\d{8}-\d{6}(-\d+)?\.md$/.test(path.basename(sv.json.backupPath)), true)
    check('备份内容为旧原文', fs.readFileSync(sv.json.backupPath, 'utf8'), oldRaw)
    check('新文件为归一化内容', fs.readFileSync(file, 'utf8'), normNew)
    check('无 .tmp 残留', fs.readdirSync(dir).filter((n) => n.includes('.tmp')).length, 0)

    const st = await call(harness, '/api/agentdocs-tree/state')
    check('保存后 match=true', st.json.match, true)
    check('保存后 state sha 更新', st.json.file.sha256, sha(normNew))
    check('保存后 state bytes 更新', st.json.file.bytes, Buffer.byteLength(normNew, 'utf8'))
    const ct2 = await call(harness, '/api/agentdocs-tree/content')
    check('保存后 content 更新', ct2.json.content, normNew)
    check('保存后 content sha 更新', ct2.json.sha256, sha(normNew))

    const sv2 = await call(harness, '/api/agentdocs-tree/save', {
      method: 'POST',
      headers: saveHeaders(),
      body: JSON.stringify({ content: '第二次\n', baseSha: sv.json.sha256 }),
    })
    check('同一秒第二次保存 200', sv2.status, 200)
    check('第二次备份存在', fs.existsSync(sv2.json.backupPath), true)
    check('第二次备份路径不同于第一次', sv2.json.backupPath !== sv.json.backupPath, true)
    check('第二次备份内容为第一次新文', fs.readFileSync(sv2.json.backupPath, 'utf8'), normNew)
    check('两次备份都在', fs.readdirSync(path.join(dir, 'backups')).length, 2)
    check('第二次保存后文件内容', fs.readFileSync(file, 'utf8'), '第二次')
  }

  // ── E. baseSha 冲突 409 与并发保存串行 ──
  {
    const dir = path.join(TMP, 'e')
    const file = path.join(dir, 'user-system.md')
    writeFile(file, '# 原\n')
    const harness = makeHarness({ file, docs: missingDocs(path.join(dir, 'docs')) })
    const base = (await call(harness, '/api/agentdocs-tree/content')).json.sha256

    const s1 = await call(harness, '/api/agentdocs-tree/save', {
      method: 'POST',
      headers: saveHeaders(),
      body: JSON.stringify({ content: '# 改一\n', baseSha: base }),
    })
    check('冲突测试第一次保存 200', s1.status, 200)
    const s2 = await call(harness, '/api/agentdocs-tree/save', {
      method: 'POST',
      headers: saveHeaders(),
      body: JSON.stringify({ content: '# 改二\n', baseSha: base }),
    })
    check('旧 baseSha 再保存 409', s2.status, 409)
    check('冲突 code=conflict', s2.json.code, 'conflict')
    check('冲突返回 currentSha256', s2.json.currentSha256, sha('# 改一'))
    check('冲突不覆盖文件', fs.readFileSync(file, 'utf8'), '# 改一')
    check('冲突不生成新备份', fs.readdirSync(path.join(dir, 'backups')).length, 1)

    // 并发：两个请求同时带着同一 baseSha，只能一个成功
    const dir2 = path.join(TMP, 'e2')
    const file2 = path.join(dir2, 'user-system.md')
    writeFile(file2, '# 并发原\n')
    const harness2 = makeHarness({ file: file2, docs: missingDocs(path.join(dir2, 'docs')) })
    const base2 = (await call(harness2, '/api/agentdocs-tree/content')).json.sha256
    const makeBody = (c) => JSON.stringify({ content: c, baseSha: base2 })
    const [p1, p2] = await Promise.all([
      call(harness2, '/api/agentdocs-tree/save', { method: 'POST', headers: saveHeaders(), body: makeBody('# 并发甲\n') }),
      call(harness2, '/api/agentdocs-tree/save', { method: 'POST', headers: saveHeaders(), body: makeBody('# 并发乙\n') }),
    ])
    check('并发保存一成一败', [p1.status, p2.status].sort((a, b) => a - b), [200, 409])
    const winner = p1.status === 200 ? '# 并发甲' : '# 并发乙'
    check('并发胜者落盘', fs.readFileSync(file2, 'utf8'), winner)
    check('并发只生成一份备份', fs.readdirSync(path.join(dir2, 'backups')).length, 1)
  }

  // ── F. 备份失败中止写入 ──
  {
    const dir = path.join(TMP, 'f')
    const file = path.join(dir, 'user-system.md')
    writeFile(file, 'orig\n')
    // 用同名普通文件占住 backups 路径，使备份目录无法创建
    writeFile(path.join(dir, 'backups'), 'blocker')
    const harness = makeHarness({ file, docs: missingDocs(path.join(dir, 'docs')) })
    const sv = await call(harness, '/api/agentdocs-tree/save', {
      method: 'POST',
      headers: saveHeaders(),
      body: JSON.stringify({ content: 'new\n', baseSha: sha('orig') }),
    })
    check('备份失败 500', sv.status, 500)
    check('备份失败 code=backup_failed', sv.json.code, 'backup_failed')
    check('备份失败不改原文件', fs.readFileSync(file, 'utf8'), 'orig\n')
    check('备份失败无 .tmp 残留', fs.readdirSync(dir).filter((n) => n.includes('.tmp')).length, 0)
  }

  // ── G. 安全校验：loopback Host、同源、严格 JSON、方法 ──
  {
    const dir = path.join(TMP, 'g')
    const file = path.join(dir, 'user-system.md')
    writeFile(file, '安全原文\n')
    const harness = makeHarness({ file, docs: missingDocs(path.join(dir, 'docs')) })
    const base = sha('安全原文')
    const body = (c = '新内容') => JSON.stringify({ content: c, baseSha: base })
    const post = (headers, b = body(), method = 'POST', remoteAddress = '127.0.0.1') =>
      call(harness, '/api/agentdocs-tree/save', { method, headers, body: b, remoteAddress })

    const noHost = await post({ origin: SAVE_ORIGIN, 'content-type': 'application/json' })
    check('缺 Host 403', noHost.status, 403)
    check('缺 Host code=forbidden_host', noHost.json.code, 'forbidden_host')

    const badHost = await post({ host: 'evil.example:59518', origin: SAVE_ORIGIN, 'content-type': 'application/json' })
    check('非回环 Host 403', badHost.status, 403)
    check('非回环 Host code=forbidden_host', badHost.json.code, 'forbidden_host')

    const badOrigin = await post({ host: SAVE_HOST, origin: 'http://evil.example', 'content-type': 'application/json' })
    check('跨源 Origin 403', badOrigin.status, 403)
    check('跨源 Origin code=forbidden_origin', badOrigin.json.code, 'forbidden_origin')

    const nullOrigin = await post({ host: SAVE_HOST, origin: 'null', 'content-type': 'application/json' })
    check('Origin=null 403', nullOrigin.status, 403)

    const crossSite = await post({ host: SAVE_HOST, 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' })
    check('Sec-Fetch-Site=cross-site 403', crossSite.status, 403)

    const badPeer = await post(saveHeaders(), body(), 'POST', '10.0.0.5')
    check('非回环对端 403', badPeer.status, 403)

    const noPeer = await post(saveHeaders(), body(), 'POST', '')
    check('缺对端地址 403', noPeer.status, 403)
    check('缺对端地址 code=forbidden_host', noPeer.json.code, 'forbidden_host')
    const nullPeer = await post(saveHeaders(), body(), 'POST', null)
    check('对端地址为 null 403', nullPeer.status, 403)

    const badType = await post({ host: SAVE_HOST, origin: SAVE_ORIGIN, 'content-type': 'text/plain' })
    check('非 JSON Content-Type 415', badType.status, 415)
    check('非 JSON Content-Type code', badType.json.code, 'unsupported_media_type')

    const badJson = await post(saveHeaders(), '{bad')
    check('坏 JSON 400', badJson.status, 400)
    check('坏 JSON code=bad_request', badJson.json.code, 'bad_request')

    const noBase = await post(saveHeaders(), JSON.stringify({ content: 'x' }))
    check('缺 baseSha 400', noBase.status, 400)

    const badContentType = await post(saveHeaders(), JSON.stringify({ content: 123, baseSha: base }))
    check('content 非字符串 400', badContentType.status, 400)

    const arrayBody = await post(saveHeaders(), JSON.stringify([1, 2]))
    check('JSON 数组 400', arrayBody.status, 400)

    const wrongMethod = await post(saveHeaders(), body(), 'GET')
    check('GET save 405', wrongMethod.status, 405)
    check('save 405 allow=POST', wrongMethod.json.allow, 'POST')

    const huge = await post(saveHeaders(), JSON.stringify({ content: 'a'.repeat(300 * 1024), baseSha: base }))
    check('请求体过大 413', huge.status, 413)
    check('请求体过大 code=body_too_large', huge.json.code, 'body_too_large')

    check('所有被拒请求均未写盘', fs.readFileSync(file, 'utf8'), '安全原文\n')
    check('被拒请求未生成备份', fs.existsSync(path.join(dir, 'backups')), false)

    const ok = await post({ host: 'LOCALHOST:59518', origin: 'http://localhost:59518', 'content-type': 'application/json' }, body('# 通过\n'))
    check('localhost 同源保存 200', ok.status, 200)
    check('localhost 保存生效', fs.readFileSync(file, 'utf8'), '# 通过')
  }

  // ── H. docs 缺失/存在状态，且不进入系统提示 ──
  {
    const dir = path.join(TMP, 'h')
    const file = path.join(dir, 'user-system.md')
    writeFile(file, '# 指令\n')
    const docExists = path.join(dir, 'overview.md')
    writeFile(docExists, '总览\r\n内容\n')
    const harness = makeHarness({
      file,
      docs: {
        overview: docExists,
        rules: path.join(dir, 'missing-rules.md'),
        paths: docExists,
        scenarios: path.join(dir, 'missing-scenarios.md'),
      },
    })
    const st = await call(harness, '/api/agentdocs-tree/state')
    check('docs 数量 4', st.json.docs.length, 4)
    const docs = st.json.docs
    check('doc overview exists=true', docs[0].exists, true)
    check('doc overview bytes 原始字节数', docs[0].bytes, fs.statSync(docExists).size)
    check('doc overview sha 原始字节哈希', docs[0].sha256, sha(fs.readFileSync(docExists)))
    check('doc overview error=null', docs[0].error, null)
    check('doc overview mtimeMs 有效', Number.isFinite(docs[0].mtimeMs) && docs[0].mtimeMs > 0, true)
    check('doc rules exists=false', docs[1].exists, false)
    check('doc rules error=FILE_NOT_FOUND', docs[1].error, 'FILE_NOT_FOUND')
    check('doc rules bytes=0', docs[1].bytes, 0)
    check('doc rules sha 为空串', docs[1].sha256, '')
    check('doc paths 复用存在文档', docs[2].exists, true)
    check('doc scenarios exists=false', docs[3].exists, false)
    check('docs 不影响 state 主流程 error', st.json.error, null)
    check('docs 不影响 match', st.json.match, true)

    const assembled = await harness.ctx.systemPrompt.assemble({})
    check('assemble 为两段（变更感知未启用）', assembled.sections.length, 2)
    check('assemble 第 1 段是指令段', assembled.sections[0].name, 'dsh-agentdocs-tree:instructions')
    check('assemble 只有注入文件内容', assembled.sections[0].text, '# 指令')
    check('assemble 不包含文档内容', assembled.sections[0].text.includes('总览'), false)
    check('assemble 第 2 段是文档索引', assembled.sections[1].name, 'dsh-agentdocs-tree:doc-index')
    check('assemble 文档索引不含文档内容', assembled.sections[1].text.includes('总览') || assembled.sections[1].text.includes('# 指令'), false)
    check('assemble 文档索引 ≤512B', Buffer.byteLength(assembled.sections[1].text, 'utf8') <= 512, true)
    check('未启用变更感知时没有第 3 段', assembled.sections.some((s) => s.name === 'dsh-agentdocs-tree:change-watch'), false)
  }

  // ── I. 文档发现、分层、过滤、required 合并、别名、小索引与 doc_route ──
  {
    const base = path.join(TMP, 'discover')
    const roots = {
      overview: path.join(base, 'docs'),
      exp: path.join(base, 'notes'),
      work: path.join(base, 'workspace'),
      tool: path.join(base, 'tools'),
    }
    writeFile(path.join(roots.overview, 'README.md'), '# 总览\n总览正文约定\n\n- [入口](入口.md)\n- [规则](规则.md)\n- [能力](能力.md)\n- [子文档](Sub/readme.md)\n- [note.txt](note.txt)\n- [note.md](note.md)\n- [notes](../notes/README.md)\n- [项目](../workspace/项目/README.md)\n- [工具总览](../tools/README.md)\n')
    writeFile(path.join(roots.overview, '规则.md'), '# 规则\n规则正文约定\n')
    writeFile(path.join(roots.overview, '能力.md'), '# 能力\n能力正文约定\n')
    writeFile(path.join(roots.overview, 'Sub', 'readme.md'), '# 子文档\n子文档正文\n')
    writeFile(path.join(roots.overview, 'note.txt'), '你好世界\n# 后面的标题\n')
    writeFile(path.join(roots.overview, 'note.md'), '顶层 md 正文\n')
    writeFile(path.join(roots.overview, 'Sub', 'skip.md'), '不应收录\n')
    writeFile(path.join(roots.overview, '入口.md'), '首行入口\n# 入口标题\n')
    writeFile(path.join(roots.overview, 'node_modules', 'x', 'README.md'), '不应收录\n')
    writeFile(path.join(roots.overview, '备份', 'README.md'), '不应收录\n')
    writeFile(path.join(roots.exp, 'README.md'), '# notes\n\n- [经验笔记](x/note.TXT)\n')
    writeFile(path.join(roots.exp, 'x', 'note.TXT'), '# 经验笔记\n')
    writeFile(path.join(roots.work, '项目', 'README.md'), '# 项目\n\n- [产出任务](产出/任务/README.md)\n- [项目 AGENTS](AGENTS.md)\n')
    writeFile(path.join(roots.work, '项目', '产出', '任务', 'README.md'), '# 产出任务\n')
    writeFile(path.join(roots.work, '项目', '说明.txt'), '不应收录\n')
    writeFile(path.join(roots.work, '项目', 'AGENTS.md'), '# 项目 AGENTS\n')
    writeFile(path.join(roots.tool, 'README.md'), '# 工具总览\n\n- [脚本说明](scripts/README.txt)\n')
    writeFile(path.join(roots.tool, 'scripts', 'README.txt'), '# 脚本说明\n')
    writeFile(path.join(roots.tool, 'CLI', 'README.md'), '不应收录\n')
    writeFile(path.join(roots.tool, 'tesseract', 'README.md'), '不应收录\n')
    const sysFile = path.join(base, 'user-system.md')
    writeFile(sysFile, '# 系统指令\n正文\n')
    const harness = makeHarness({
      file: sysFile,
      dataRoot: base,
      discovery: {
        roots: [roots.overview, roots.exp, roots.work, roots.tool],
        include: [
          'docs/**/README.md', 'docs/*.md', 'notes/**/README.md',
          'workspace/**/README.md', 'tools/**/README.md', '**/AGENTS.md',
          'docs/**/*.txt', 'notes/**/*.txt', 'tools/**/*.txt',
        ],
        exclude: [
          'node_modules', 'pnpm-store', '备份', '.git', 'sessions', 'storages',
          'logs', 'log', 'cache', '缓存', '.ignored', 'dist', 'build',
          '__pycache__', '.venv', 'venv', 'tools/CLI', 'tools/tesseract',
          'tools/installers', 'tools/scripts/models',
        ],
        layerRules: [
          { pattern: 'workspace/**/产出/**/README.md', layer: 'artifact' },
          { pattern: 'workspace/**', layer: 'workspace' },
          { pattern: 'docs/**', layer: 'routing' },
          { pattern: 'notes/**', layer: 'experience' },
          { pattern: 'tools/**', layer: 'tool' },
        ],
        required: cleanRequired({
          overview: { path: path.join(roots.overview, 'README.md'), layer: 'routing', aliases: ['gai-lan'] },
          entry: { path: path.join(roots.overview, '入口.md'), layer: 'routing', aliases: ['entry-alias'] },
        }),
      },
    })

    const assembled = await harness.ctx.systemPrompt.assemble({})
    const idx = assembled.sections.find((s) => s.name === 'dsh-agentdocs-tree:doc-index')
    check('小索引存在', Boolean(idx), true)
    check('小索引 order=21', idx.order, 21)
    check('小索引 interpolate=false', idx.interpolate, false)
    check('小索引 ≤512B', Buffer.byteLength(idx.text, 'utf8') <= 512, true)
    check('小索引含 doc_route', idx.text.includes('doc_route'), true)
    check('小索引含全部全部 required 入口 id', ['system', 'overview', 'entry'].every((id) => idx.text.includes(id)) && !idx.text.includes('rules'), true)
    check('小索引含当前总数 15', idx.text.includes('15 篇'), true)
    check('小索引不含文档正文', idx.text.includes('总览正文约定') || idx.text.includes('# 总览') || idx.text.includes('规则正文约定'), false)

    const st = await call(harness, '/api/agentdocs-tree/state')
    check('发现：state 200', st.status, 200)
    check('发现：documents 15 篇', st.json.documents.length, 15)
    check('发现：discovery.total=15', st.json.discovery.total, 15)
    check('发现：discovery.roots=4', st.json.discovery.roots.length, 4)
    check('发现：scannedAt 字符串', typeof st.json.discovery.scannedAt, 'string')
    check('发现：durationMs 数字', typeof st.json.discovery.durationMs, 'number')
    const counts = st.json.discovery.countsByLayer
    check('发现：counts system=1', counts.system, 1)
    check('发现：counts instruction=1', counts.instruction, 1)
    check('发现：counts routing=7', counts.routing, 7)
    check('发现：counts experience=2', counts.experience, 2)
    check('发现：counts workspace=1', counts.workspace, 1)
    check('发现：counts artifact=1', counts.artifact, 1)
    check('发现：counts tool=2', counts.tool, 2)
    check('发现：counts 合计 15', Object.values(counts).reduce((a, b) => a + b, 0), 15)
    check('发现：validation.ok=true', st.json.validation.ok, true)
    check('发现：validation.errors 空', st.json.validation.errors.length, 0)
    check('发现：validation.warnings 空', st.json.validation.warnings.length, 0)
    check('发现：tool name=doc_route', st.json.tool.name, 'doc_route')
    check('发现：tool registered=true', st.json.tool.registered, true)
    check('发现：tool error=null', st.json.tool.error, null)
    check('发现：默认 docs 为空', st.json.docs.length, 0)
    check('发现：默认 docs 为 []', st.json.docs, [])
    check('发现：match=true', st.json.match, true)

    const byId = new Map(st.json.documents.map((d) => [d.id, d]))
    const ids = new Set(byId.keys())
    check('发现：总览按路径合并只一篇', st.json.documents.filter((d) => d.path.toLowerCase().endsWith('/docs/readme.md')).length, 1)
    const ov = byId.get('overview')
    check('发现：overview required=true', ov.required, true)
    check('发现：overview layer=routing', ov.layer, 'routing')
    check('发现：overview owner', ov.owner, 'dsh-agentdocs-tree')
    check('发现：overview injectedBy=none', ov.injectedBy, 'none')
    check('发现：overview 别名含自动相对路径', ov.aliases.includes('docs/README.md'), true)
    check('发现：overview 别名含自定义别名', ov.aliases.includes('gai-lan'), true)
    check('发现：overview 标题', ov.title, '总览')
    check('发现：overview bytes 原始字节', ov.bytes, fs.statSync(path.join(roots.overview, 'README.md')).size)
    check('发现：overview sha 原始字节', ov.sha256, sha(fs.readFileSync(path.join(roots.overview, 'README.md'))))
    check('发现：overview exists=true error=null', [ov.exists, ov.error], [true, null])

    const entry = byId.get('entry')
    check('发现：required 非包含模式文件收录', Boolean(entry), true)
    check('发现：entry 标题取首个 # 行', entry.title, '入口标题')
    check('发现：entry 别名含相对路径', entry.aliases.includes('docs/入口.md'), true)
    check('发现：entry 别名含自定义别名', entry.aliases.includes('entry-alias'), true)
    check('发现：entry required=true', entry.required, true)

    const note = byId.get('docs/note.txt')
    check('发现：txt 收录', Boolean(note), true)
    check('发现：txt 标题取 # 行', note.title, '后面的标题')
    check('发现：txt 归 routing', note.layer, 'routing')
    check('发现：README 大小写不敏感收录', ids.has('docs/Sub/readme.md'), true)
    check('发现：notes README experience', byId.get('notes/README.md').layer, 'experience')
    check('发现：notes TXT 大小写不敏感收录', Boolean(byId.get('notes/x/note.TXT')), true)
    check('发现：workspace README workspace', byId.get('workspace/项目/README.md').layer, 'workspace')
    check('发现：产出 README artifact', byId.get('workspace/项目/产出/任务/README.md').layer, 'artifact')
    check('发现：工具 README tool', byId.get('tools/README.md').layer, 'tool')
    check('发现：工具脚本 txt tool', byId.get('tools/scripts/README.txt').layer, 'tool')
    const ag = byId.get('workspace/项目/AGENTS.md')
    check('发现：workspace AGENTS 收录', Boolean(ag), true)
    check('发现：AGENTS layer=instruction', ag.layer, 'instruction')
    check('发现：AGENTS owner', ag.owner, 'dsh-agent-instructions')
    check('发现：AGENTS injectedBy=external', ag.injectedBy, 'external')
    check('发现：AGENTS required=false', ag.required, false)
    check('发现：AGENTS 标题', ag.title, '项目 AGENTS')
    check('发现：非 AGENTS 均 owner 本插件', st.json.documents.filter((d) => !d.path.toLowerCase().endsWith('/agents.md')).every((d) => d.owner === 'dsh-agentdocs-tree'), true)
    check('发现：顶层 note.md 收录', ids.has('docs/note.md'), true)
    check('发现：仅顶层 md，子目录 skip.md 不收', ids.has('docs/Sub/skip.md'), false)
    check('发现：排除 node_modules', ids.has('docs/node_modules/x/README.md'), false)
    check('发现：排除 备份', ids.has('docs/备份/README.md'), false)
    check('发现：排除 tools/CLI', ids.has('tools/CLI/README.md'), false)
    check('发现：排除 tesseract', ids.has('tools/tesseract/README.md'), false)
    check('发现：workspace txt 不收', ids.has('workspace/项目/说明.txt'), false)
    check('发现：doc-index 段文本也为小索引', assembled.sections[1].text === idx.text, true)

    const toolDef = harness.tools[0]
    check('工具：注册 1 个', harness.tools.length, 1)
    check('工具：name=doc_route', toolDef.name, 'doc_route')
    check('工具：parameters.required', toolDef.parameters.required, ['action'])
    check('工具：render 返回 text 块', toolDef.output.render({}, { ok: true }).map((b) => b.type), ['text'])
    check('工具：render 文本是 JSON', toolDef.output.render({}, { ok: true })[0].text, '{"ok":true}')

    const list1 = await toolDef.execute({ action: 'list', limit: 3, offset: 0 })
    check('工具 list：ok=true', list1.ok, true)
    check('工具 list：total=15', list1.total, 15)
    check('工具 list：limit 生效', list1.items.length, 3)
    check('工具 list：required 优先', list1.items.every((i) => i.required), true)
    const list2 = await toolDef.execute({ action: 'list', limit: 3, offset: 3 })
    check('工具 list：分页不重叠', list2.items.some((i) => list1.items.some((j) => j.id === i.id)), false)
    const listAll = await toolDef.execute({ action: 'list', limit: 200 })
    check('工具 list：全部 15', listAll.items.length, 15)
    check('工具 list：项字段完整', Object.keys(listAll.items[0]).sort(), ['aliases', 'bytes', 'childIds', 'depth', 'error', 'exists', 'id', 'injectedBy', 'kind', 'layer', 'mtimeMs', 'owner', 'parentIds', 'path', 'readable', 'required', 'sha256', 'source', 'title'])
    const listExp = await toolDef.execute({ action: 'list', layer: 'experience' })
    check('工具 list：layer=experience 2 篇', [listExp.total, listExp.items.every((i) => i.layer === 'experience')], [2, true])
    const listQ = await toolDef.execute({ action: 'list', query: 'docs/note.txt' })
    check('工具 list：query=docs/note.txt 1 篇', [listQ.total, listQ.items[0].id], [1, 'docs/note.txt'])
    const listQ2 = await toolDef.execute({ action: 'list', query: '入口' })
    check('工具 list：query 命中标题/路径', listQ2.items.some((i) => i.id === 'entry'), true)
    const listBadLayer = await toolDef.execute({ action: 'list', layer: 'nope' })
    check('工具 list：未知 layer 0 篇', listBadLayer.total, 0)

    const r1 = await toolDef.execute({ action: 'route', query: '后面的标题' })
    check('工具 route：query 命中标题', [r1.total, r1.candidates[0].id], [1, 'docs/note.txt'])
    const r2 = await toolDef.execute({ action: 'route', id: 'overview' })
    check('工具 route：精确 id', [r2.total, r2.candidates[0].id], [1, 'overview'])
    const r3 = await toolDef.execute({ action: 'route', id: 'gai-lan' })
    check('工具 route：自定义别名', [r3.ok, r3.candidates[0].id], [true, 'overview'])
    const r4 = await toolDef.execute({ action: 'route', id: 'docs/README.md' })
    check('工具 route：自动相对路径别名', [r4.ok, r4.candidates[0].id], [true, 'overview'])
    const r5 = await toolDef.execute({ action: 'route', query: '不存在的词xyz' })
    check('工具 route：无匹配 total=0', r5.total, 0)
    const r6 = await toolDef.execute({ action: 'route' })
    check('工具 route：缺 query/id', [r6.ok, r6.code], [false, 'invalid_arguments'])
    const r7 = await toolDef.execute({ action: 'route', id: 'nope' })
    check('工具 route：未知 id', [r7.ok, r7.code], [false, 'not_found'])

    const rd = await toolDef.execute({ action: 'read', id: 'overview' })
    check('工具 read：overview ok', rd.ok, true)
    check('工具 read：overview title', rd.title, '总览')
    check('工具 read：overview content', rd.content, '# 总览\n总览正文约定\n\n- [入口](入口.md)\n- [规则](规则.md)\n- [能力](能力.md)\n- [子文档](Sub/readme.md)\n- [note.txt](note.txt)\n- [note.md](note.md)\n- [notes](../notes/README.md)\n- [项目](../workspace/项目/README.md)\n- [工具总览](../tools/README.md)\n')
    check('工具 read：overview bytes/sha/mtime', [rd.bytes, rd.sha256, typeof rd.mtimeMs], [fs.statSync(path.join(roots.overview, 'README.md')).size, sha(fs.readFileSync(path.join(roots.overview, 'README.md'))), 'number'])
    check('工具 read：overview layer/owner/truncated', [rd.layer, rd.owner, rd.truncated], ['routing', 'dsh-agentdocs-tree', false])
    const rdEntry = await toolDef.execute({ action: 'read', id: 'entry' })
    check('工具 read：entry 标题取 # 行', rdEntry.title, '入口标题')
    check('工具 read：entry 完整原文', rdEntry.content, '首行入口\n# 入口标题\n')
    const rdTrunc = await toolDef.execute({ action: 'read', id: 'docs/note.txt', maxBytes: 4 })
    check('工具 read：中文截断不切爆多字节', [rdTrunc.ok, rdTrunc.content, rdTrunc.truncated], [true, '你', true])
    check('工具 read：截断仍按原始 bytes/sha', [rdTrunc.bytes, rdTrunc.sha256], [fs.statSync(path.join(roots.overview, 'note.txt')).size, sha(fs.readFileSync(path.join(roots.overview, 'note.txt')))])
    const rdAscii = await toolDef.execute({ action: 'read', id: 'workspace/项目/产出/任务/README.md', maxBytes: 2 })
    check('工具 read：ASCII maxBytes=2', [rdAscii.content, rdAscii.truncated], ['# ', true])
    const rdUnknown = await toolDef.execute({ action: 'read', id: path.join(base, 'outside-secret.md') })
    check('工具 read：任意绝对路径被拒', [rdUnknown.ok, rdUnknown.code], [false, 'not_found'])
    const rdTraversal = await toolDef.execute({ action: 'read', id: '../../etc/passwd' })
    check('工具 read：路径穿越 id 被拒', [rdTraversal.ok, rdTraversal.code], [false, 'not_found'])
    const rdNoId = await toolDef.execute({ action: 'read' })
    check('工具 read：缺 id', [rdNoId.ok, rdNoId.code], [false, 'invalid_arguments'])
    const val = await toolDef.execute({ action: 'validate' })
    check('工具 validate：ok=true', val.ok, true)
    check('工具 validate：errors/warnings 空', [val.errors.length, val.warnings.length], [0, 0])
    const badAction = await toolDef.execute({ action: 'nope' })
    check('工具：未知 action', [badAction.ok, badAction.code], [false, 'invalid_arguments'])

    check('docIndex：正常生成 ≤512B', Buffer.byteLength(buildDocIndexText({ entries: new Array(14) }), 'utf8') <= 512, true)
    check('docIndex：含 14 篇', buildDocIndexText({ entries: new Array(14) }).includes('14 篇'), true)
    let threw = false
    try { buildDocIndexText(null) } catch { threw = true }
    check('docIndex：registry 不可用抛错', threw, true)
    check('docIndex：生成失败回退固定句', safeBuildDocIndexText(() => { throw new Error('boom') }), DOC_INDEX_FALLBACK)
    check('docIndex：回退句 ≤512B', Buffer.byteLength(DOC_INDEX_FALLBACK, 'utf8') <= 512, true)

    // 文件变化后 state 重新扫描并更新 sha / 标题
    writeFile(path.join(roots.overview, 'note.txt'), '改后更长的首行文字\n# 新标题\n第二行\n')
    const stAfter = await call(harness, '/api/agentdocs-tree/state')
    const noteAfter = stAfter.json.documents.find((d) => d.id === 'docs/note.txt')
    check('发现：变更后 sha 刷新', noteAfter.sha256, sha(fs.readFileSync(path.join(roots.overview, 'note.txt'))))
    check('发现：变更后标题刷新', noteAfter.title, '新标题')
  }

  // ── J. 校验错误：缺失、不可读、非法 UTF-8、归属冲突、重复、配置错误、注入不一致、工具失败、只读、层覆盖 ──
  {
    // J1 required 缺失
    const dir1 = path.join(TMP, 'j-missing')
    const sys1 = path.join(dir1, 'sys.md')
    writeFile(sys1, '# 系统\n')
    const missing = path.join(dir1, 'missing.md')
    const h1 = makeHarness({
      file: sys1,
      discovery: { roots: [], include: [], exclude: [], required: cleanRequired({ overview: { path: missing, layer: 'routing' } }) },
    })
    const st1 = await call(h1, '/api/agentdocs-tree/state')
    check('J1：state 200', st1.status, 200)
    check('J1：validation.ok=false', st1.json.validation.ok, false)
    check('J1：报 required_missing', errorCodes(st1.json.validation.errors).includes('required_missing'), true)
    const ov1 = st1.json.documents.find((d) => d.id === 'overview')
    check('J1：entry exists=false error=FILE_NOT_FOUND required=true', [ov1.exists, ov1.error, ov1.required], [false, 'FILE_NOT_FOUND', true])
    check('J1：默认 docs 为空', st1.json.docs.length, 0)
    const j1Read = await h1.tools[0].execute({ action: 'read', id: 'overview' })
    check('J1：工具 read 缺失文件 not_found', [j1Read.ok, j1Read.code], [false, 'not_found'])
    const j1Val = await h1.tools[0].execute({ action: 'validate' })
    check('J1：工具 validate 报错', [j1Val.ok, errorCodes(j1Val.errors).includes('required_missing')], [false, true])

    // J2 required 是目录（不可读）
    const dir2 = path.join(TMP, 'j-unreadable')
    const sys2 = path.join(dir2, 'sys.md')
    writeFile(sys2, '# 系统\n')
    const dirAsFile = path.join(dir2, 'dir-as-file')
    fs.mkdirSync(dirAsFile, { recursive: true })
    const h2 = makeHarness({
      file: sys2,
      discovery: { roots: [], include: [], exclude: [], required: cleanRequired({ overview: { path: dirAsFile, layer: 'routing' } }) },
    })
    const st2 = await call(h2, '/api/agentdocs-tree/state')
    check('J2：validation.ok=false', st2.json.validation.ok, false)
    check('J2：报 unreadable', errorCodes(st2.json.validation.errors).includes('unreadable'), true)
    const ov2 = st2.json.documents.find((d) => d.id === 'overview')
    check('J2：entry exists=true error=read_failed bytes=0', [ov2.exists, ov2.error, ov2.bytes], [true, 'read_failed', 0])
    const j2Read = await h2.tools[0].execute({ action: 'read', id: 'overview' })
    check('J2：工具 read 读失败 read_failed', [j2Read.ok, j2Read.code], [false, 'read_failed'])

    // J3 非法 UTF-8 + 空文件 warning
    const dir3 = path.join(TMP, 'j-bad')
    const root3 = path.join(dir3, 'workspace')
    const sys3 = path.join(dir3, 'sys.md')
    writeFile(sys3, '# 系统\n')
    const badFile = path.join(root3, 'bad', 'README.md')
    writeBytes(badFile, Buffer.from([0xff, 0xfe, 0x00]))
    const emptyFile = path.join(root3, 'empty', 'README.md')
    writeFile(emptyFile, '')
    const h3 = makeHarness({
      file: sys3,
      discovery: { roots: [root3], required: cleanRequired({}) },
    })
    const st3 = await call(h3, '/api/agentdocs-tree/state')
    check('J3：报 invalid_utf8', errorCodes(st3.json.validation.errors).includes('invalid_utf8'), true)
    check('J3：空文件报 empty_file warning', errorCodes(st3.json.validation.warnings).includes('empty_file'), true)
    check('J3：validation.ok=false（有 error）', st3.json.validation.ok, false)
    const badEntry = st3.json.documents.find((d) => d.id === 'workspace/bad/README.md')
    check('J3：坏编码 entry exists=true error=invalid_utf8', [badEntry.exists, badEntry.error, badEntry.bytes, badEntry.sha256], [true, 'invalid_utf8', 3, sha(fs.readFileSync(badFile))])
    const emptyEntry = st3.json.documents.find((d) => d.id === 'workspace/empty/README.md')
    check('J3：空文件 entry exists=true bytes=0 error=null', [emptyEntry.exists, emptyEntry.bytes, emptyEntry.error, emptyEntry.sha256, emptyEntry.title], [true, 0, null, sha(''), 'README.md'])
    const j3Read = await h3.tools[0].execute({ action: 'read', id: 'workspace/bad/README.md' })
    check('J3：工具 read 非法 UTF-8 按二进制返回', [j3Read.ok, j3Read.content, j3Read.readable, j3Read.binary, j3Read.kind, j3Read.bytes, j3Read.sha256], [true, null, false, true, 'binary', 3, sha(fs.readFileSync(badFile))])

    // J4 AGENTS 归属冲突
    const dir4 = path.join(TMP, 'j-owner')
    const sys4 = path.join(dir4, 'sys.md')
    writeFile(sys4, '# 系统\n')
    const agents4 = path.join(dir4, 'AGENTS.md')
    writeFile(agents4, '# AGENTS\n')
    const h4 = makeHarness({
      file: sys4,
      discovery: {
        roots: [], include: [], exclude: [],
        required: cleanRequired({
          bad: { path: agents4, layer: 'workspace', owner: 'dsh-agentdocs-tree', injectedBy: 'none', injected: true, editable: true },
        }),
      },
    })
    const st4 = await call(h4, '/api/agentdocs-tree/state')
    check('J4：validation.ok=false', st4.json.validation.ok, false)
    check('J4：报 ownership_conflict', st4.json.validation.errors.some((e) => e.code === 'ownership_conflict' && e.id === 'bad'), true)
    const badAgents = st4.json.documents.find((d) => d.id === 'bad')
    check('J4：AGENTS 被强制 instruction/external', [badAgents.layer, badAgents.owner, badAgents.injectedBy], ['instruction', 'dsh-agent-instructions', 'external'])
    const h4b = makeHarness({ file: agents4 }, { readOnly: true })
    const st4b = await call(h4b, '/api/agentdocs-tree/state')
    check('J4b：file 指向 AGENTS 报归属冲突', st4b.json.validation.errors.some((e) => e.code === 'ownership_conflict' && e.id === 'system'), true)
    check('J4b：file 回退默认指令文件', st4b.json.file.path, defaultSystem)

    // J5 重复路径 / 重复别名 / 别名撞 id / id 冲突
    const dir5 = path.join(TMP, 'j-dup')
    const sys5 = path.join(dir5, 'sys.md')
    const a5 = path.join(dir5, 'a.md')
    const b5 = path.join(dir5, 'b.md')
    writeFile(sys5, '# 系统\n')
    writeFile(a5, '# A\n')
    writeFile(b5, '# B\n')
    const h5 = makeHarness({
      file: sys5,
      discovery: {
        roots: [], include: [], exclude: [],
        required: cleanRequired({
          overview: { path: a5, layer: 'routing', aliases: ['shared', 'rules'] },
          rules: { path: b5, layer: 'routing', aliases: ['SHARED'] },
        }),
      },
    })
    const st5 = await call(h5, '/api/agentdocs-tree/state')
    check('J5：validation.ok=false', st5.json.validation.ok, false)
    check('J5：报 duplicate_alias 两次', errorCodes(st5.json.validation.errors).filter((c) => c === 'duplicate_alias').length >= 2, true)
    const ov5 = st5.json.documents.find((d) => d.id === 'overview')
    const rules5 = st5.json.documents.find((d) => d.id === 'rules')
    check('J5：overview 保留 shared 丢弃 rules 冲突别名', ov5.aliases, ['shared'])
    check('J5：rules 丢弃 SHARED 冲突别名', rules5.aliases, [])
    check('J5：route shared 命中 overview', (await h5.tools[0].execute({ action: 'route', id: 'shared' })).candidates[0].id, 'overview')
    check('J5：route rules 命中 rules', (await h5.tools[0].execute({ action: 'route', id: 'rules' })).candidates[0].id, 'rules')
    check('J5：route SHARED 大小写不敏感命中 overview', (await h5.tools[0].execute({ action: 'route', id: 'SHARED' })).candidates[0].id, 'overview')

    const h5b = makeHarness({
      file: sys5,
      discovery: {
        roots: [], include: [], exclude: [],
        required: cleanRequired({
          overview: { path: a5, layer: 'routing' },
          rules: { path: a5, layer: 'routing' },
        }),
      },
    })
    const st5b = await call(h5b, '/api/agentdocs-tree/state')
    check('J5b：报 duplicate_path', errorCodes(st5b.json.validation.errors).includes('duplicate_path'), true)
    check('J5b：同路径只保留一篇 + system', st5b.json.documents.length, 2)
    check('J5b：rules 未注册', st5b.json.documents.some((d) => d.id === 'rules'), false)

    const dir5c = path.join(TMP, 'j-dup-id')
    const root5c = path.join(dir5c, 'docs')
    const sys5c = path.join(dir5c, 'sys.md')
    writeFile(sys5c, '# 系统\n')
    writeFile(path.join(root5c, 'other', 'README.md'), '# 自动\n')
    writeFile(path.join(root5c, 'dup.md'), '# 入口\n')
    const h5c = makeHarness({
      file: sys5c,
      discovery: {
        roots: [root5c],
        required: cleanRequired({ 'docs/other/README.md': { path: path.join(root5c, 'dup.md'), layer: 'routing' } }),
      },
    })
    const st5c = await call(h5c, '/api/agentdocs-tree/state')
    check('J5c：报 duplicate_id', errorCodes(st5c.json.validation.errors).includes('duplicate_id'), true)
    check('J5c：仅保留 system 与 required 两篇', st5c.json.documents.length, 2)
    check('J5c：保留的是 required 路径 dup.md', st5c.json.documents.some((d) => d.id === 'docs/other/README.md' && d.path.toLowerCase().endsWith('/dup.md')), true)

    // J6 discovery 配置非法：结构化报错并回退默认配置
    const dir6 = path.join(TMP, 'j-config')
    const sys6 = path.join(dir6, 'sys.md')
    writeFile(sys6, '# 系统\n')
    const h6 = makeHarness({
      file: sys6,
      discovery: {
        roots: ['relative-root'],
        include: 'not-array',
        required: { overview: { path: 'relative.md', layer: 'bogus' } },
      },
    })
    const st6 = await call(h6, '/api/agentdocs-tree/state')
    check('J6：state 200 不抛错', st6.status, 200)
    check('J6：validation.ok=false', st6.json.validation.ok, false)
    check('J6：至少 3 条 invalid_config', st6.json.validation.errors.filter((e) => e.code === 'invalid_config').length >= 3, true)
    check('J6：file 仍生效', st6.json.file.path, sys6)
    check('J6：回退默认 roots 为空数组', [st6.json.discovery.roots.length, st6.json.documents.length], [0, 1])

    // J7 注入不一致
    const dir7 = path.join(TMP, 'j-mismatch')
    const sys7 = path.join(dir7, 'sys.md')
    writeFile(sys7, '# 系统\n')
    const h7 = makeHarness({
      file: sys7,
      discovery: { roots: [], include: [], exclude: [], required: cleanRequired({}) },
    })
    h7.ctx.systemPrompt.assemble = async () => ({ sections: [{ name: 'dsh-agentdocs-tree:instructions', order: 20, text: '# 被替换' }] })
    const st7 = await call(h7, '/api/agentdocs-tree/state')
    check('J7：match=false', st7.json.match, false)
    check('J7：报 instruction_mismatch', errorCodes(st7.json.validation.errors).includes('instruction_mismatch'), true)
    check('J7：section.sha 是替换文本哈希', st7.json.section.sha256, sha('# 被替换'))

    // J8 工具注册失败只告警
    const dir8 = path.join(TMP, 'j-notools')
    const sys8 = path.join(dir8, 'sys.md')
    writeFile(sys8, '# 系统\n')
    const h8 = makeHarness({
      file: sys8,
      discovery: { roots: [], include: [], exclude: [], required: cleanRequired({}) },
    }, { toolsUnavailable: true })
    const st8 = await call(h8, '/api/agentdocs-tree/state')
    check('J8：state 200', st8.status, 200)
    check('J8：tool.registered=false error 有值', [st8.json.tool.registered, typeof st8.json.tool.error], [false, 'string'])
    check('J8：validation.ok=true（仅 warning）', st8.json.validation.ok, true)
    check('J8：报 tool_registration_failed warning', errorCodes(st8.json.validation.warnings).includes('tool_registration_failed'), true)
    check('J8：注入仍正常（两段）', [h8.sections.length, h8.sections[0].text()], [2, '# 系统'])

    // J9 只读标志不写 state 文件
    const dir9 = path.join(TMP, 'j-readonly')
    const sys9 = path.join(dir9, 'sys.md')
    writeFile(sys9, '# 只读\n')
    const h9 = makeHarness({
      file: sys9,
      discovery: { roots: [], include: [], exclude: [], required: cleanRequired({}) },
    }, { readOnly: true })
    check('J9：只读注入正常', h9.sections[0].text(), '# 只读')
    const st9 = await call(h9, '/api/agentdocs-tree/state')
    check('J9：未写 state 文件', fs.existsSync(path.join(dir9, 'sys.state.json')), false)
    check('J9：evaluatedAt=null', st9.json.evaluatedAt, null)

    // J10 layerOverrides
    const dir10 = path.join(TMP, 'j-layer')
    const root10 = path.join(dir10, 'workspace')
    const sys10 = path.join(dir10, 'sys.md')
    writeFile(sys10, '# 系统\n')
    writeFile(path.join(root10, '项目', 'README.md'), '# 项目\n')
    const h10 = makeHarness({
      file: sys10,
      discovery: {
        roots: [root10],
        required: cleanRequired({}),
        layerOverrides: { 'workspace/项目/README.md': 'artifact' },
      },
    })
    const st10 = await call(h10, '/api/agentdocs-tree/state')
    const doc10 = st10.json.documents.find((d) => d.id === 'workspace/项目/README.md')
    check('J10：layerOverrides 覆盖自动分类', doc10.layer, 'artifact')
    check('J10：countsByLayer.artifact=1', st10.json.discovery.countsByLayer.artifact, 1)
    check('J10：validation.ok=true', st10.json.validation.ok, true)

    const dir10b = path.join(TMP, 'j-layer-agents')
    const root10b = path.join(dir10b, 'workspace')
    const sys10b = path.join(dir10b, 'sys.md')
    writeFile(sys10b, '# 系统\n')
    writeFile(path.join(root10b, '项目', 'AGENTS.md'), '# AGENTS\n')
    const h10b = makeHarness({
      file: sys10b,
      discovery: {
        roots: [root10b],
        required: cleanRequired({}),
        layerOverrides: { 'workspace/项目/AGENTS.md': 'tool' },
      },
    })
    const st10b = await call(h10b, '/api/agentdocs-tree/state')
    check('J10b：AGENTS 不能被 layerOverrides 改写', st10b.json.validation.errors.some((e) => e.code === 'ownership_conflict'), true)
    const ag10b = st10b.json.documents.find((d) => d.id === 'workspace/项目/AGENTS.md')
    check('J10b：AGENTS 仍为 instruction/external', [ag10b.layer, ag10b.owner, ag10b.injectedBy], ['instruction', 'dsh-agent-instructions', 'external'])
  }

  // ── K. 动态变更感知（共享模块，临时目录隔离，不触碰真实 真实数据目录）──
  {
    const cwRoot = path.join(TMP, 'change-watch')
    const cwPaths = resolvePaths(cwRoot)
    const cwProfile = path.join(cwPaths.dsh, 'profiles', 'desktop')
    writeFile(path.join(cwProfile, 'package.json'), JSON.stringify({ name: 'fixture', dependencies: { 'dep-a': '1.0.0' }, dsh: { profile: { bundles: ['dep-a'] } } }, null, 2))
    writeFile(path.join(cwProfile, 'node_modules', 'dep-a', 'package.json'), JSON.stringify({ name: 'dep-a', version: '1.0.0' }, null, 2))
    writeFile(cwPaths.instructionFile, '# 系统指令\n')
    writeFile(path.join(cwPaths.dsh, 'AGENTS.md'), '# 全局兜底\n')
    writeFile(path.join(cwPaths.dsh, 'storages', 'schedule.json'), '{}')
    writeFile(path.join(cwPaths.dsh, 'skills', 'demo', 'SKILL.md'), '# demo skill\n')
    writeFile(path.join(cwRoot, 'workspace', '测试', 'AGENTS.md'), '# workspace\n')
    writeFile(path.join(cwRoot, 'tools', 'plugins', 'demo-plugin', 'package.json'), JSON.stringify({ name: 'demo-plugin' }))
    writeFile(path.join(cwRoot, 'tools', 'plugins', 'demo-plugin', 'index.js'), 'export default 1\n')
    writeFile(path.join(cwProfile, 'node_modules', 'demo-plugin', 'package.json'), JSON.stringify({ name: 'demo-plugin' }))
    writeFile(path.join(cwProfile, 'node_modules', 'demo-plugin', 'index.js'), 'export default 1\n')
    writeFile(path.join(cwRoot, 'tools', 'scripts', '维护', 'demo.mjs'), '// demo\n')
    writeFile(path.join(cwRoot, '备份', 'should-not-track.txt'), 'ignore\n')
    writeFile(path.join(cwPaths.dsh, 'skills', 'demo', 'x.bak-20261228'), 'backup\n')
    const cwGroups = [
      { category: 'profile', files: ['.dsh/profiles/desktop/package.json'] },
      { category: 'config', files: ['.dsh/storages/schedule.json'] },
      { category: 'instruction', files: ['.dsh/AGENTS.md', '.dsh/dsh-agentdocs-tree/instructions/user-system.md'] },
      { category: 'skill', dirs: ['.dsh/skills'] },
      { category: 'plugin', dirs: ['tools/plugins'], mirrors: [{ from: 'tools/plugins', to: '.dsh/profiles/desktop/node_modules' }] },
      { category: 'script', dirs: ['tools/scripts'] },
      { category: 'workspace', globs: ['workspace/*/AGENTS.md'] },
    ]
    const cwDeps = { profileDir: '.dsh/profiles/desktop' }
    const cwOpts = { paths: cwPaths, dataRoot: cwRoot, groups: cwGroups, deps: cwDeps }
    const cwCheck = (extra = {}) => checkForChanges(Object.assign({}, cwOpts, extra))
    const base0 = collectFingerprints(Object.assign({ fresh: true }, cwOpts))
    const basePaths = base0.files.map((f) => f.path)
    check('K1：指纹覆盖配置/指令/技能/插件/脚本/workspace', ['profile', 'config', 'instruction', 'skill', 'plugin', 'script', 'workspace'].every((cat) => base0.files.some((f) => f.category === cat)), true)
    check('K2：profile 真实目录副本与插件源都被跟踪', [
      basePaths.includes('tools/plugins/demo-plugin/index.js'),
      basePaths.includes('.dsh/profiles/desktop/node_modules/demo-plugin/index.js'),
    ], [true, true])
    check('K3：备份目录与 .bak 文件不入指纹', basePaths.some((p) => p.includes('备份/') || p.includes('x.bak-')), false)
    const emptyGroupsBase = collectFingerprints({ paths: cwPaths, dataRoot: cwRoot, groups: [], fresh: true })
    check('K3b：空 groups 数组等同默认仅跟踪指令文件', emptyGroupsBase.files.map((f) => f.path), ['.dsh/dsh-agentdocs-tree/instructions/user-system.md'])
    check('K4：实际依赖版本采集', base0.deps, [{ name: 'dep-a', declared: '1.0.0', installed: '1.0.0', bundle: true }])
    check('K5：无状态基线时返回 no-baseline', cwCheck({ now: Date.parse('2026-12-28T00:00:00Z') }).status, 'no-baseline')
    const writeBaseline = (generatedAt, fp) => writeFile(cwPaths.state, JSON.stringify({ generatedAt, fingerprints: fp }, null, 2))
    writeBaseline('2026-12-27T20:00:00.000Z', base0)
    const t0 = Date.parse('2026-12-28T00:00:00Z')
    const clean0 = cwCheck({ now: t0 })
    check('K6：基线一致时无变化且空提示', [clean0.status, clean0.changed, clean0.notice], ['clean', false, ''])
    check('K7：干净检查写 watch 状态 pending=false', JSON.parse(fs.readFileSync(cwPaths.watchState, 'utf8')).pending, false)
    writeFile(cwPaths.instructionFile, '# 系统指令\n追加一行\n')
    const drift1 = cwCheck({ now: t0 + 1000 })
    check('K8：系统指令变化被检出', [drift1.status, drift1.changed, drift1.counts.instruction], ['changed', true, 1])
    check('K9：紧凑提示通用文案', drift1.notice.includes('检测到未对账变更') && drift1.notice.includes('系统指令 1') && drift1.notice.includes('基线采集脚本') && !drift1.notice.includes('变更-查.cmd'), true)
    check('K10：提示长度受控', Buffer.byteLength(drift1.notice, 'utf8') < 500, true)
    check('K11：首次漂移写流水且标 recorded', [drift1.recorded, readLedger(cwPaths).length], [true, 1])
    check('K12：recent-changes.md 生成', fs.readFileSync(cwPaths.recent, 'utf8').includes('有未对账变更'), true)
    const ledger1 = readLedger(cwPaths)[0]
    check('K13：流水事件含事件 ID、基线时间与变更明细', [typeof ledger1.eventId, ledger1.baselineAt, ledger1.changes.length, ledger1.changes[0].after.sha256.length], ['string', '2026-12-27T20:00:00.000Z', 1, 12])
    const drift1b = cwCheck({ now: t0 + 2000, write: false })
    check('K14：同一漂移不重复记流水', [readLedger(cwPaths).length, drift1b.notice === drift1.notice], [1, true])
    writeFile(path.join(cwProfile, 'node_modules', 'dep-a', 'package.json'), JSON.stringify({ name: 'dep-a', version: '1.1.0' }, null, 2))
    const drift2 = cwCheck({ now: t0 + 3000 })
    check('K15：依赖实际版本变化被检出', [drift2.counts.dep, drift2.notice.includes('dep-a 1.0.0→1.1.0')], [1, true])
    check('K16：新漂移追加第二条流水', readLedger(cwPaths).length, 2)
    writeFile(path.join(cwPaths.dsh, 'skills', 'demo', 'SKILL.md'), '# changed skill\n')
    const beforeReadOnly = fs.readFileSync(cwPaths.ledger, 'utf8')
    const ro = cwCheck({ readOnly: true, now: t0 + 4000 })
    check('K17：只读模式返回提示但不落盘', [ro.changed, ro.recorded, ro.counts.skill, fs.readFileSync(cwPaths.ledger, 'utf8') === beforeReadOnly], [true, false, 1, true])
    const drift3 = cwCheck({ now: t0 + 5000 })
    check('K18：离开只读后补记该漂移', [drift3.recorded, readLedger(cwPaths).length], [true, 3])
    const base1 = collectFingerprints(Object.assign({ fresh: true }, cwOpts))
    writeBaseline('2026-12-28T01:00:00.000Z', base1)
    markReconciled({ paths: cwPaths, fingerprints: base1, baselineAt: '2026-12-28T01:00:00.000Z', now: t0 + 6000 })
    check('K19：对账后最近变更刷新为无未对账', [fs.readFileSync(cwPaths.recent, 'utf8').includes('当前无未对账变更'), JSON.parse(fs.readFileSync(cwPaths.watchState, 'utf8')).pending], [true, false])
    const after = cwCheck({ now: t0 + 7000 })
    check('K20：对账后提示消失', [after.status, after.notice], ['clean', ''])
    check('K21：流水保留历史事件', readLedger(cwPaths).length, 3)
    const rm = diffFingerprints({ files: [{ path: 'a.mjs', category: 'script', size: 1, sha256: 'aa' }], deps: [] }, { files: [], deps: [] })
    check('K22：删除文件可被 diff 识别', [rm.length, rm[0].kind, rm[0].category, rm[0].after], [1, 'removed', 'script', null])
    check('K23：parseSince 相对时长', parseSince('7d', 1_000_000_000), 1_000_000_000 - 7 * 86400 * 1000)
    let badSince = false
    try { parseSince('not-a-time', t0) } catch { badSince = true }
    check('K24：parseSince 非法值报错', badSince, true)
    const watcher = createChangeWatcher(Object.assign({ throttleMs: 500 }, cwOpts))
    const w1 = watcher.check({ now: t0 + 8000 })
    writeFile(path.join(cwPaths.dsh, 'skills', 'demo', 'SKILL.md'), '# changed again\n')
    const w2 = watcher.check({ now: t0 + 8100 })
    check('K25：watcher 在节流窗口内复用上次结果', w1 === w2, true)
    const w3 = watcher.check({ now: t0 + 8700, force: true })
    check('K26：节流后可检出新的变化', [w3.changed, w3.notice.includes('技能 1')], [true, true])
    check('K27：状态文件统一落在 .dsh/dsh-agentdocs-tree/state 且为英文名', [
      path.relative(cwRoot, cwPaths.stateDir).replace(/\\/g, '/'),
      path.relative(cwPaths.stateDir, cwPaths.state).replace(/\\/g, '/'),
      path.relative(cwPaths.stateDir, cwPaths.ledger).replace(/\\/g, '/'),
      path.relative(cwPaths.stateDir, cwPaths.recent).replace(/\\/g, '/'),
      path.relative(cwPaths.stateDir, cwPaths.watchState).replace(/\\/g, '/'),
      fs.readFileSync(cwPaths.recent, 'utf8').includes('.dsh\\dsh-agentdocs-tree\\state\\state.json'),
    ], ['.dsh/dsh-agentdocs-tree/state', 'state.json', 'changes.jsonl', 'recent-changes.md', 'watch-state.json', true])
    check('K28：指令目录与注入凭据路径落在 .dsh/dsh-agentdocs-tree/instructions', [
      path.relative(cwRoot, cwPaths.instructionsDir).replace(/\\/g, '/'),
      path.relative(cwPaths.instructionsDir, cwPaths.instructionFile).replace(/\\/g, '/'),
      base0.files.some((f) => f.path === '.dsh/dsh-agentdocs-tree/instructions/user-system.md' && f.category === 'instruction'),
      base0.files.some((f) => f.path.startsWith('.dsh/instructions/')),
    ], ['.dsh/dsh-agentdocs-tree/instructions', 'user-system.md', true, false])
  }

  // ── L. Agent 中枢：设置页三块与 state.changeWatch 集成（临时目录隔离）──
  {
    const ui = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
     check('L1：设置页模块与插槽显示名为 AgentDocsTree', [ui.includes('id: "dsh-agentdocs-tree"'), ui.includes('id: "agentdocs-tree"'), ui.includes('label: "AgentDocsTree"')], [true, true, true])
    check('L2：设置页区块标题齐全', ['系统指令', 'AgentDocsTree 模板与初始化', '指令骨架模板与初始化', '文档索引与层级（只读）', '文档记忆健康（只读）', '变更感知（只读）'].every((t) => ui.includes(t)), true)
    check('L3：设置页接口走新路由且无旧路由', ['/api/agentdocs-tree/state', '/api/agentdocs-tree/content', '/api/agentdocs-tree/save', '/api/agentdocs-tree/init-docs', '/api/agentdocs-tree/init-instructions'].every((t) => ui.includes(t)) && !ui.includes('/api/user-instructions/'), true)
    const hubRoot = path.join(TMP, 'hub-state-cw')
    const hubPaths = resolvePaths(hubRoot)
    writeFile(hubPaths.instructionFile, '# 系统指令\n')
    const hubBase = collectFingerprints({ paths: hubPaths, fresh: true })
    writeFile(hubPaths.state, JSON.stringify({ generatedAt: '2026-12-27T20:00:00.000Z', fingerprints: hubBase }, null, 2))
    const hubSys = hubPaths.instructionFile
    const oldHome = process.env.DSH_HOME
    try {
      process.env.DSH_HOME = hubRoot
      const hc = makeHarness({ file: hubSys, changeWatch: { enabled: true }, discovery: { roots: [], include: [], exclude: [], required: cleanRequired({}) } }, { changeWatch: true })
      const sc = await call(hc, '/api/agentdocs-tree/state')
      const cw0 = sc.json.changeWatch
      check('L4：state.changeWatch 干净态', [cw0.enabled, cw0.status, cw0.changed, cw0.pending, cw0.summary], [true, 'clean', false, false, '无未对账变更'])
      check('L5：返回基线时间、摘要与空命令提示', [cw0.baselineAt, typeof cw0.baselineDigest, cw0.commands.summary, cw0.commands.reconcile], ['2026-12-27T20:00:00.000Z', 'string', '', ''])
      writeFile(hubSys, '# 系统指令\n追加一行\n')
      const sd = await call(hc, '/api/agentdocs-tree/state')
      const cw1 = sd.json.changeWatch
      check('L6：state.changeWatch 检出未对账漂移', [cw1.status, cw1.changed, cw1.pending, cw1.totalChanges, cw1.counts.instruction], ['changed', true, true, 1, 1])
      check('L7：返回摘要与改动明细', [cw1.summary.includes('系统指令 1'), cw1.changes.length, cw1.lastDetectedAt], [true, 1, null])
      check('L8：state 只读查询不落盘', [fs.existsSync(hubPaths.ledger), fs.existsSync(hubPaths.recent), fs.existsSync(hubPaths.watchState)], [false, false, false])
      const hoff = makeHarness({ file: hubSys, discovery: { roots: [], include: [], exclude: [], required: cleanRequired({}) } })
      const so = await call(hoff, '/api/agentdocs-tree/state')
      check('L9：关闭变更感知时返回 enabled=false', [so.json.changeWatch.enabled, so.json.changeWatch.status], [false, 'disabled'])
    } finally {
      if (oldHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = oldHome
    }
  }


  // ── M. v0.7 层级树：链接递归发现、二进制读取、断链/孤儿/父索引警告、tree、register ──
  {
    const base = path.join(TMP, 'hierarchy')
    writeFile(path.join(base, 'README.md'), '# 根\n\n- [子](sub/child.md)\n- [二进制](blob.bin)\n- [断链](nope.md)\n\n`sub/ghost.md`\n')
    writeFile(path.join(base, 'sub', 'child.md'), '# 子\n\n- [孙](deep/grand.md)\n')
    writeFile(path.join(base, 'sub', 'deep', 'grand.md'), '# 孙\n')
    writeFile(path.join(base, 'sub', 'orphan', 'README.md'), '# 孤儿 README\n')
    writeFile(path.join(base, 'loose.md'), '# 松\n')
    writeBytes(path.join(base, 'blob.bin'), Buffer.from([0x00, 0xff, 0xfe]))
    const sys = path.join(TMP, 'hierarchy-sys.md')
    writeFile(sys, '# 系统\n')
    writeFile(path.join(TMP, 'hierarchy-outside.md'), '# 外部\n')
    const h = makeHarness({
      file: sys, dataRoot: base,
      discovery: {
        roots: [base],
        include: ['*.md'],
        exclude: [],
        required: cleanRequired({ overview: { path: path.join(base, 'README.md'), layer: 'routing' } }),
      },
    })
    const st = await call(h, '/api/agentdocs-tree/state')
    const ids = new Set(st.json.documents.map((d) => d.id))
    check('M1：链接递归发现 sub/child.md', ids.has('sub/child.md'), true)
    check('M2：链接递归发现孙文档', ids.has('sub/deep/grand.md'), true)
    check('M3：链接发现二进制文档', st.json.documents.find((d) => d.id === 'blob.bin')?.readable, false)
    check('M4：父索引缺失告警', errorCodes(st.json.validation.warnings).includes('parent_index_missing'), true)
    check('M5：孤儿 README 告警', errorCodes(st.json.validation.warnings).includes('orphan_doc'), true)
    check('M6：Markdown 断链为 error', errorCodes(st.json.validation.errors).includes('broken_ref'), true)
    check('M7：代码断链不误报 broken_ref', st.json.validation.warnings.some((w) => w.code === 'broken_ref'), false)
    check('M8：state.hierarchy 汇总', [st.json.hierarchy.total >= 6, st.json.hierarchy.parentIndexMissing >= 1, st.json.hierarchy.orphanDocs >= 1, st.json.hierarchy.brokenRefs >= 1], [true, true, true, true])
    const tree = await h.tools[0].execute({ action: 'tree', id: 'overview', depth: 4 })
    check('M9：tree 子树根为 overview', [tree.ok, tree.tree[0].id, tree.tree[0].children.some((c) => c.id === 'sub/child.md')], [true, 'overview', true])
    const childNode = tree.tree[0].children.find((c) => c.id === 'sub/child.md')
    check('M10：tree 含孙节点', childNode && childNode.children.some((c) => c.id === 'sub/deep/grand.md'), true)
    const treeCut = await h.tools[0].execute({ action: 'tree', id: 'overview', depth: 1 })
    check('M11：tree 深度截断标记', treeCut.truncatedByDepth, true)
    const treeAll = await h.tools[0].execute({ action: 'tree' })
    check('M12：默认根含 system', treeAll.tree[0].id, 'system')
    const rbin = await h.tools[0].execute({ action: 'read', id: 'blob.bin' })
    check('M13：read 二进制返回元数据', [rbin.ok, rbin.binary, rbin.readable, rbin.content, rbin.kind], [true, true, false, null, 'binary'])
    const target = path.join(base, 'sub', 'orphan', 'README.md')
    const reg = await h.tools[0].execute({ action: 'register', path: target })
    check('M14：register 成功并写父 README', [reg.ok, reg.registered, reg.alreadyRegistered], [true, true, false])
    check('M15：register 备份存在', fs.existsSync(reg.backupPath), true)
    const parentText = fs.readFileSync(path.join(base, 'README.md'), 'utf8')
    check('M16：register 追加链接行', parentText.includes('](sub/orphan/README.md)'), true)
    const reg2 = await h.tools[0].execute({ action: 'register', path: target })
    check('M17：重复登记不重复写', [reg2.ok, reg2.alreadyRegistered, (fs.readFileSync(path.join(base, 'README.md'), 'utf8').match(/sub\/orphan\/README\.md\)/g) || []).length], [true, true, 1])
    const st2 = await call(h, '/api/agentdocs-tree/state')
    check('M18：登记后孤儿告警消除', errorCodes(st2.json.validation.warnings).includes('orphan_doc'), false)
    const outReg = await h.tools[0].execute({ action: 'register', path: path.join(TMP, 'hierarchy-outside.md') })
    check('M19：register 拒绝 roots 外目标', [outReg.ok, outReg.code], [false, 'path_outside_root'])
    const badParent = await h.tools[0].execute({ action: 'register', path: target, parent: 'sub/child.md' })
    check('M20：register 父文档须 README/AGENTS', [badParent.ok, badParent.code], [false, 'invalid_parent'])
    const badCfg = makeHarness({ file: sys, dataRoot: base, discovery: { roots: [base], include: ['*.md'], followMaxDepth: 99, required: cleanRequired({}) } })
    const sb = await call(badCfg, '/api/agentdocs-tree/state')
    check('M21：followMaxDepth 越界报 invalid_config', errorCodes(sb.json.validation.errors).includes('invalid_config'), true)
    check('M22：父索引提及识别 URL 百分号编码', textMentionsPath('见 [Gemini](Gemini%20API%20Key.txt)', path.join(TMP, 'Gemini API Key.txt'), TMP), true)
  }

  // ── N. v0.8 内置 AgentDocs 模板与一键初始化 ──
  {
    const tpl = loadTemplate()
    const raw = tpl.files.map((f) => f.content).join('\n')
    const slash = '/'
    const privatePathHit = /(^|[^A-Za-z])[A-Za-z]:[\\/]/.test(raw) ||
      new RegExp(slash + '(?:Users|home)' + slash).test(raw) ||
      raw.includes('\\')
    check('N1：内置模板含 41 个文档且不含本机私有数据', [
      tpl.id, tpl.files.length, privatePathHit,
      tpl.files.some((f) => f.name === '规则/工作流/委派与协作.md'),
      tpl.files.some((f) => f.name === '经验/记忆上下文/README.md'),
      tpl.files.some((f) => f.name === '能力/README.md'),
    ], [
      'agent-docs', 41, false, true, true, true,
    ])
    const base = path.join(TMP, 'starter')
    const hub = path.join(TMP, 'starter-hub')
    const sys = path.join(TMP, 'starter-sys.md')
    writeFile(sys, '# 系统\n')
    const h = makeHarness({
      file: sys, dataRoot: base, hubDir: hub,
      discovery: { roots: [], include: ['*.md'], exclude: [], required: cleanRequired({}) },
    })
    const st0 = await call(h, '/api/agentdocs-tree/state')
    check('N2：state.starter 报告未初始化与空目标', [
      st0.json.starter.template.id, st0.json.starter.template.version, st0.json.starter.initialized,
      st0.json.starter.target.relative, st0.json.starter.target.exists,
    ], ['agent-docs', '2.0.0', false, 'AgentDocs', false])
    const init = await call(h, '/api/agentdocs-tree/init-docs', {
      method: 'POST', headers: saveHeaders(), body: JSON.stringify({}),
    })
    check('N3：初始化接口写入 41 个模板文件（含嵌套目录）', [
      init.status, init.json.ok, init.json.created.length, init.json.target.relative,
    ], [200, true, 41, 'AgentDocs'])
    const targetDir = path.join(base, 'AgentDocs')
    const readme = fs.readFileSync(path.join(targetDir, 'README.md'), 'utf8')
    check('N4：模板已渲染日期且无残留占位符', [
      fs.existsSync(path.join(targetDir, '规则', '工作流', '委派与协作.md')), readme.includes('{{DATE}}'),
      /\d{4}-\d{2}-\d{2}/.test(readme),
    ], [true, false, true])
    const markerFile = path.join(hub, 'state', 'starter.json')
    const marker = JSON.parse(fs.readFileSync(markerFile, 'utf8'))
    check('N5：starter 标记落盘并记录目标与文件', [
      marker.template, marker.version, marker.target, marker.files.length,
    ], ['agent-docs', '2.0.0', 'AgentDocs', 41])
    const st1 = await call(h, '/api/agentdocs-tree/state')
    const ids1 = new Set(st1.json.documents.map((d) => d.id))
    check('N6：初始化后自动加入根并发现文档', [
      st1.json.starter.initialized, st1.json.discovery.roots.length >= 1,
      ids1.has('overview'), ids1.has('AgentDocs/规则/README.md'),
    ], [true, true, true, true])
    check('N7：模板文档层级校验通过', [
      st1.json.validation.ok, st1.json.validation.errors.length, st1.json.validation.warnings.length,
    ], [true, 0, 0])
    const initAgain = await call(h, '/api/agentdocs-tree/init-docs', {
      method: 'POST', headers: saveHeaders(), body: JSON.stringify({}),
    })
    check('N8：已有内容的目录拒绝重复初始化', [
      initAgain.status, initAgain.json.ok, initAgain.json.code,
      fs.readFileSync(path.join(targetDir, 'README.md'), 'utf8') === readme,
    ], [409, false, 'target_not_empty', true])
    const traversal = await call(h, '/api/agentdocs-tree/init-docs', {
      method: 'POST', headers: saveHeaders(), body: JSON.stringify({ target: '../outside' }),
    })
    check('N9：越出 dataRoot 的目标被拒绝', [traversal.status, traversal.json.ok, traversal.json.code], [400, false, 'invalid_target'])
    const absOutside = await call(h, '/api/agentdocs-tree/init-docs', {
      method: 'POST', headers: saveHeaders(), body: JSON.stringify({ target: path.join(TMP, 'outside-abs') }),
    })
    check('N10：绝对路径越界目标被拒绝', [absOutside.status, absOutside.json.code], [400, 'invalid_target'])
    const h2 = makeHarness({
      file: sys, dataRoot: base, hubDir: hub,
      discovery: { roots: [], include: ['*.md'], exclude: [], required: cleanRequired({}) },
    })
    const st2 = await call(h2, '/api/agentdocs-tree/state')
    const ids2 = new Set(st2.json.documents.map((d) => d.id))
    check('N11：重载后由标记自动恢复根与文档', [
      st2.json.starter.initialized, ids2.has('overview'), ids2.has('AgentDocs/能力/README.md'),
      st2.json.validation.ok && st2.json.validation.warnings.length === 0,
    ], [true, true, true, true])
    check('N11b：state 暴露三组件与 DocMemory 摘要', [
      st2.json.components.map((c) => c.id).join(','), st2.json.docMemory.component,
      st2.json.docMemory.total > 0, st2.json.docMemory.fullMetadata >= 41,
    ], ['AgentGuide,AgentDocsTree,DocMemory', 'DocMemory', true, true])
    check('N11c：DocMemory 健康摘要含覆盖率、豁免/非文档链接口径与完整缺头清单', [
      typeof st2.json.docMemory.coveragePct === 'number',
      Array.isArray(st2.json.docMemory.incomplete),
      st2.json.docMemory.incomplete.length === st2.json.docMemory.missingMetadata + st2.json.docMemory.partialMetadata,
      typeof st2.json.docMemory.exemptDocuments === 'number',
      !!(st2.json.docMemory.nonDocumentLinks && typeof st2.json.docMemory.nonDocumentLinks.total === 'number'),
    ], [true, true, true, true, true])
    const emptyDiscovery = { roots: [], include: ['*.md'], exclude: [], required: cleanRequired({}) }
    const hNoGuide = makeHarness({ file: sys, dataRoot: base, hubDir: hub, discovery: emptyDiscovery, components: { AgentGuide: false } })
    const stNoGuide = await call(hNoGuide, '/api/agentdocs-tree/state')
    const saveNoGuide = await call(hNoGuide, '/api/agentdocs-tree/save', {
      method: 'POST', headers: saveHeaders(), body: JSON.stringify({ content: 'x', baseSha: '' }),
    })
    check('N11d：AgentGuide 停用时不注入指令/变更感知，写入与指令初始化被拒', [
      hNoGuide.sections.some((s) => s.order === 20),
      hNoGuide.sections.some((s) => s.order === 21),
      stNoGuide.json.components.find((c) => c.id === 'AgentGuide').enabled,
      saveNoGuide.status, saveNoGuide.json.code,
    ], [false, true, false, 403, 'component_disabled'])
    const hNoDocs = makeHarness({ file: sys, dataRoot: base, hubDir: hub, discovery: emptyDiscovery, components: { AgentDocsTree: false } })
    const stNoDocs = await call(hNoDocs, '/api/agentdocs-tree/state')
    const initNoDocs = await call(hNoDocs, '/api/agentdocs-tree/init-docs', {
      method: 'POST', headers: saveHeaders(), body: JSON.stringify({ target: 'AgentDocsDisabled' }),
    })
    check('N11e：AgentDocsTree 停用时 doc_route 不注册、文档索引不注入、初始化被拒', [
      hNoDocs.tools.length,
      hNoDocs.sections.some((s) => s.order === 21),
      stNoDocs.json.components.find((c) => c.id === 'AgentDocsTree').enabled,
      Boolean(stNoDocs.json.docMemory),
      initNoDocs.status, initNoDocs.json.code,
    ], [0, false, false, true, 403, 'component_disabled'])
    const hNoMem = makeHarness({ file: sys, dataRoot: base, hubDir: hub, discovery: emptyDiscovery, components: { DocMemory: false } })
    const stNoMem = await call(hNoMem, '/api/agentdocs-tree/state')
    check('N11f：DocMemory 停用时 state.docMemory=null', [
      stNoMem.json.docMemory,
      stNoMem.json.components.find((c) => c.id === 'DocMemory').enabled,
    ], [null, false])
    const aliasCfg = resolveComponentsConfig({ 'agent-guide': false, 'agentdocs-tree': false, 'doc_memory': false })
    check('N11g：config.components 别名不交叉，新旧写法各自启停正确组件', [
      aliasCfg.errors.length,
      aliasCfg.config.AgentGuide, aliasCfg.config.AgentDocsTree, aliasCfg.config.DocMemory,
      resolveComponentsConfig({ agent_docs_tree: false }).config.AgentDocsTree,
      resolveComponentsConfig({ AgentGuide: false }).config.AgentGuide,
      resolveComponentsConfig({ agentdocs: false }).errors.length,
    ], [0, false, false, false, false, false, 1])
    const initOther = await call(h, '/api/agentdocs-tree/init-docs', {
      method: 'POST', headers: saveHeaders(), body: JSON.stringify({ target: 'AgentDocsSecond' }),
    })
    check('N12：可初始化到新空目录且旧标记有备份', [
      initOther.status, initOther.json.ok, initOther.json.target.relative,
      Boolean(initOther.json.backupPath) && fs.existsSync(initOther.json.backupPath),
      fs.existsSync(path.join(base, 'AgentDocsSecond', 'README.md')),
    ], [200, true, 'AgentDocsSecond', true, true])
    const baseReadOnly = path.join(TMP, 'starter-ro')
    const hubReadOnly = path.join(TMP, 'starter-ro-hub')
    const hRO = makeHarness({
      file: sys, dataRoot: baseReadOnly, hubDir: hubReadOnly,
      discovery: { roots: [], include: ['*.md'], exclude: [], required: cleanRequired({}) },
    }, { readOnly: true })
    const roInit = await call(hRO, '/api/agentdocs-tree/init-docs', {
      method: 'POST', headers: saveHeaders(), body: JSON.stringify({}),
    })
    check('N13：只读模式拒绝初始化且不创建目录', [
      roInit.status, roInit.json.ok, roInit.json.code,
      fs.existsSync(path.join(baseReadOnly, 'AgentDocs')),
    ], [403, false, 'read_only', false])
    const baseNonEmpty = path.join(TMP, 'starter-nonempty')
    const hubNonEmpty = path.join(TMP, 'starter-nonempty-hub')
    writeFile(path.join(baseNonEmpty, 'AgentDocs', 'keep.md'), '# 已有\n')
    const hNE = makeHarness({
      file: sys, dataRoot: baseNonEmpty, hubDir: hubNonEmpty,
      discovery: { roots: [], include: ['*.md'], exclude: [], required: cleanRequired({}) },
    })
    const neSt = await call(hNE, '/api/agentdocs-tree/state')
    const neInit = await call(hNE, '/api/agentdocs-tree/init-docs', {
      method: 'POST', headers: saveHeaders(), body: JSON.stringify({}),
    })
    check('N14：非空目标在状态中标记且初始化被拒', [
      neSt.json.starter.target.nonEmpty, neInit.status, neInit.json.code,
      fs.readFileSync(path.join(baseNonEmpty, 'AgentDocs', 'keep.md'), 'utf8'),
    ], [true, 409, 'target_not_empty', '# 已有\n'])

    // 显式配置 starter.target 与旧初始化标记不同：配置优先，设置页应可初始化新空目录。
    const baseSwitch = path.join(TMP, 'starter-switch')
    const hubSwitch = path.join(TMP, 'starter-switch-hub')
    const hOld = makeHarness({
      file: sys, dataRoot: baseSwitch, hubDir: hubSwitch,
      discovery: { roots: [], include: ['*.md'], exclude: [], required: cleanRequired({}) },
    })
    const oldInit = await call(hOld, '/api/agentdocs-tree/init-docs', {
      method: 'POST', headers: saveHeaders(), body: JSON.stringify({}),
    })
    const hNew = makeHarness({
      file: sys, dataRoot: baseSwitch, hubDir: hubSwitch, starter: { target: 'AgentDocsNew' },
      discovery: { roots: [], include: ['*.md'], exclude: [], required: cleanRequired({}) },
    })
    const switchSt = await call(hNew, '/api/agentdocs-tree/state')
    check('N15：显式配置目标优先于旧 marker，且新目标可初始化', [
      oldInit.status, switchSt.json.starter.configTarget, switchSt.json.starter.target.relative,
      switchSt.json.starter.targetSource, switchSt.json.starter.initialized,
      switchSt.json.starter.targetInitialized, switchSt.json.starter.markerTargetDiffers,
      switchSt.json.starter.target.exists, switchSt.json.starter.target.nonEmpty,
    ], [200, 'AgentDocsNew', 'AgentDocsNew', 'config', true, false, true, false, false])
    const switchInit = await call(hNew, '/api/agentdocs-tree/init-docs', {
      method: 'POST', headers: saveHeaders(), body: JSON.stringify({}),
    })
    const switchSt2 = await call(hNew, '/api/agentdocs-tree/state')
    check('N16：改目标后初始化写入新目录并备份旧标记，旧目录保留', [
      switchInit.status, switchInit.json.ok, switchInit.json.target.relative,
      Boolean(switchInit.json.backupPath) && fs.existsSync(switchInit.json.backupPath),
      switchSt2.json.starter.target.relative, switchSt2.json.starter.targetInitialized,
      switchSt2.json.starter.markerTargetDiffers,
      fs.existsSync(path.join(baseSwitch, 'AgentDocs', 'README.md')),
      fs.existsSync(path.join(baseSwitch, 'AgentDocsNew', 'README.md')),
    ], [200, true, 'AgentDocsNew', true, 'AgentDocsNew', true, false, true, true])

    // 不显式配置 starter.target 时，仍沿用 marker 目标，保证旧初始化目录可继续工作。
    const hMarkerWins = makeHarness({
      file: sys, dataRoot: baseSwitch, hubDir: hubSwitch,
      discovery: { roots: [], include: ['*.md'], exclude: [], required: cleanRequired({}) },
    })
    const markerSt = await call(hMarkerWins, '/api/agentdocs-tree/state')
    check('N17：未显式配置 target 时 marker 目标生效且与显示目标一致', [
      markerSt.json.starter.configTargetExplicit, markerSt.json.starter.target.relative,
      markerSt.json.starter.targetSource, markerSt.json.starter.targetInitialized,
    ], [false, 'AgentDocsNew', 'marker', true])

    check('N18：路径包含判断区分平台大小写语义', [
      isInsideDir('/tmp/Data', '/tmp/data/x', { caseInsensitive: false }),
      isInsideDir('/tmp/Data', '/tmp/data/x', { caseInsensitive: true }),
      isInsideDir('/tmp/Data', '/tmp/Data2/x', { caseInsensitive: true }),
      isInsideDir('/tmp/Data', '/tmp/Data/x', { caseInsensitive: false }),
    ], [false, true, false, true])
    const parsedDoc = parseDocHeader('# 测试文档\n\n> **职责**：测试职责\n> **不负责**：无关事项\n> **真源**：本文件\n> **改完验证**：跑自检\n')
    check('N19：DocMemory 解析四行元数据头', [
      parsedDoc.title, parsedDoc.full, parsedDoc.fields.responsibility, parsedDoc.fields.truth,
    ], ['测试文档', true, '测试职责', '本文件'])
    const dmRoot = path.join(TMP, 'dm-fixture')
    fs.mkdirSync(dmRoot, { recursive: true })
    fs.writeFileSync(path.join(dmRoot, 'full.md'), '# 完整\n> **职责**：a\n> **不负责**：b\n> **真源**：c\n> **改完验证**：d\n')
    fs.writeFileSync(path.join(dmRoot, 'none.md'), '# 无头\n正文\n')
    fs.writeFileSync(path.join(dmRoot, 'prompt.md'), '# 提示文档\n不走四行头\n')
    fs.writeFileSync(path.join(dmRoot, 'run.cmd'), '@echo off\n')
    const dmEntries = [
      { id: 'full.md', title: '完整', layer: 'routing', path: path.join(dmRoot, 'full.md'), refs: [1, 2] },
      { id: 'none.md', title: '无头', layer: 'tool', path: path.join(dmRoot, 'none.md'), refs: [] },
      { id: 'prompt.md', title: '提示文档', layer: 'instruction', path: path.join(dmRoot, 'prompt.md'), refs: [] },
      { id: 'run.cmd', title: '链接产物', layer: 'tool', path: path.join(dmRoot, 'run.cmd'), refs: [] },
    ]
    const dm = buildDocMemory(dmEntries, { dataRoot: dmRoot })
    const dmCards = collectDocMemoryCards(dmEntries, { dataRoot: dmRoot })
    check('N19b：DocMemory 文档口径（区分非文档链接产物与豁免提示文档）', [
      dm.total, dm.editableDocumentsTotal, dm.fullMetadata, dm.missingMetadata, dm.coveragePct, dm.incomplete.length,
      dm.incomplete[0].id, dm.incomplete[0].missing.includes('responsibility'),
      dm.exemptDocuments, dm.nonDocumentLinks.total, dm.nonDocumentLinks.byExtension['.cmd'],
      dmCards.length, dmCards.some((c) => c.id === 'run.cmd'), dm.incomplete.some((c) => c.id === 'prompt.md'),
      dm.incomplete.some((c) => c.id === 'run.cmd'), dm.policy.exemptLayers.includes('instruction'),
    ], [3, 2, 1, 1, 50, 1, 'none.md', true, 1, 1, 1, 3, false, false, false, true])
  }


  // ── O. v0.9 指令骨架模板与初始化 ──
  {
    const itpl = loadTemplate(INSTRUCTIONS_TEMPLATE_DIR)
    const iraw = itpl.files.map((f) => f.content).join('\n')
    const slash = '/'
    const iprivate = /(^|[^A-Za-z])[A-Za-z]:[\\/]/.test(iraw) ||
      new RegExp(slash + '(?:Users|home)' + slash).test(iraw)
    check('O1：指令模板含 2 个文件且不含本机私有数据', [
      itpl.id, itpl.version, itpl.files.map((f) => f.name).join(','), iprivate,
    ], ['agentdocs-tree-instructions', '1.0.0', 'user-system.md,AGENTS.md', false])
    const iBase = path.join(TMP, 'instr-base')
    const iHub = path.join(TMP, 'instr-hub')
    const iHome = path.join(TMP, 'instr-home')
    const iNew = path.join(TMP, 'instr-new', 'user-system.md')
    const prevHome = process.env.DSH_HOME
    try {
      process.env.DSH_HOME = iHome
      const iPaths = resolvePaths(iHome)
      const hI = makeHarness({
        file: iNew, dataRoot: iBase, hubDir: iHub,
        discovery: { roots: [], include: ['*.md'], exclude: [], required: cleanRequired({}) },
      })
      const ist0 = await call(hI, '/api/agentdocs-tree/state')
      check('O2：state.instructions 报告模板与缺失目标', [
        ist0.json.instructions.template.id, ist0.json.instructions.template.version,
        ist0.json.instructions.missing, ist0.json.instructions.targets.length,
        ist0.json.instructions.targets[0]?.role, ist0.json.instructions.targets[1]?.role,
        ist0.json.instructions.targets[0]?.exists, ist0.json.instructions.targets[1]?.exists,
      ], ['agentdocs-tree-instructions', '1.0.0', 2, 2, 'user-system', 'agents-global', false, false])
      const iInit = await call(hI, '/api/agentdocs-tree/init-instructions', {
        method: 'POST', headers: saveHeaders(), body: JSON.stringify({}),
      })
      const iAgents = path.join(iPaths.dsh, 'AGENTS.md')
      check('O3：初始化写入 user-system 与 AGENTS 两文件', [
        iInit.status, iInit.json.ok, iInit.json.created.join(','), iInit.json.skipped.length,
        fs.existsSync(iNew), fs.existsSync(iAgents), iInit.json.instructions.missing,
      ], [200, true, 'user-system.md,AGENTS.md', 0, true, true, 0])
      const iUserText = fs.readFileSync(iNew, 'utf8')
      const iAgentsText = fs.readFileSync(iAgents, 'utf8')
      check('O4：指令骨架含红线占位与文档路由', [
        iUserText.includes('<!-- REDLINE:BEGIN -->'), iUserText.includes('AgentDocs/README.md'),
        iUserText.includes('{{AGENT_NAME}}'), iAgentsText.includes('<!-- REDLINE:BEGIN -->'),
        iAgentsText.includes('user-system.md'),
      ], [true, true, true, true, true])
      const ist1 = await call(hI, '/api/agentdocs-tree/state')
      check('O5：写入后状态快照与注入同步', [
        ist1.json.instructions.missing, ist1.json.instructions.initialized,
        ist1.json.file.exists, ist1.json.match, ist1.json.section.present,
      ], [0, true, true, true, true])
      fs.appendFileSync(iAgents, '\n自定义行\n')
      const iInit2 = await call(hI, '/api/agentdocs-tree/init-instructions', {
        method: 'POST', headers: saveHeaders(), body: JSON.stringify({}),
      })
      check('O6：重复初始化跳过已有文件且不覆盖', [
        iInit2.status, iInit2.json.created.length, iInit2.json.skipped.join(','),
        fs.readFileSync(iAgents, 'utf8').includes('自定义行'),
      ], [200, 0, 'user-system.md,AGENTS.md', true])
      const iHome2 = path.join(TMP, 'instr-home2')
      process.env.DSH_HOME = iHome2
      const iSys2 = path.join(TMP, 'instr-sys2.md')
      writeFile(iSys2, '# 自定义系统指令\n')
      const hI2 = makeHarness({
        file: iSys2, dataRoot: iBase, hubDir: path.join(TMP, 'instr-hub2'),
        discovery: { roots: [], include: ['*.md'], exclude: [], required: cleanRequired({}) },
      })
      const iInit3 = await call(hI2, '/api/agentdocs-tree/init-instructions', {
        method: 'POST', headers: saveHeaders(), body: JSON.stringify({}),
      })
      check('O7：仅写入缺失文件并保留已有 user-system', [
        iInit3.json.ok, iInit3.json.created.join(','), iInit3.json.skipped.join(','),
        fs.readFileSync(iSys2, 'utf8') === '# 自定义系统指令\n',
      ], [true, 'AGENTS.md', 'user-system.md', true])
      const iHome3 = path.join(TMP, 'instr-home3')
      process.env.DSH_HOME = iHome3
      const iSysRO = path.join(TMP, 'instr-ro-sys.md')
      const hIRO = makeHarness({
        file: iSysRO, dataRoot: iBase, hubDir: path.join(TMP, 'instr-ro-hub'),
        discovery: { roots: [], include: ['*.md'], exclude: [], required: cleanRequired({}) },
      }, { readOnly: true })
      const iRO = await call(hIRO, '/api/agentdocs-tree/init-instructions', {
        method: 'POST', headers: saveHeaders(), body: JSON.stringify({}),
      })
      check('O8：只读模式拒绝指令骨架初始化且不创建文件', [
        iRO.status, iRO.json.ok, iRO.json.code, fs.existsSync(iSysRO),
        fs.existsSync(path.join(resolvePaths(iHome3).dsh, 'AGENTS.md')),
      ], [403, false, 'read_only', false, false])
      const getRes = await call(hI, '/api/agentdocs-tree/init-instructions', { method: 'GET', headers: saveHeaders() })
      const badOrigin = await call(hI, '/api/agentdocs-tree/init-instructions', {
        method: 'POST', headers: saveHeaders({ origin: 'http://evil.example' }), body: '{}',
      })
      const badJson = await call(hI, '/api/agentdocs-tree/init-instructions', {
        method: 'POST', headers: saveHeaders(), body: 'not-json',
      })
      const badArray = await call(hI, '/api/agentdocs-tree/init-instructions', {
        method: 'POST', headers: saveHeaders(), body: '[]',
      })
      check('O9：初始化路由鉴权与非法请求拒绝', [
        hI.routes.get('/api/agentdocs-tree/init-instructions').auth,
        getRes.status, badOrigin.status, badJson.status, badArray.status,
      ], ['required', 405, 403, 400, 400])
      const badType = await call(hI, '/api/agentdocs-tree/init-instructions', {
        method: 'POST', headers: saveHeaders({ 'content-type': 'text/plain' }), body: '{}',
      })
      check('O10：初始化路由拒绝非 JSON Content-Type', [badType.status, badType.json.code], [415, 'unsupported_media_type'])
    } finally {
      if (prevHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevHome
    }
  }
  // ── P. 组件边界与架构守护 ──
  {
    const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
    const read = (rel) => fs.readFileSync(path.join(pluginRoot, rel), 'utf8')
    const rootText = read('index.js')
    const guideText = read('components/AgentGuide/index.js')
    const treeText = read('components/AgentDocsTree/index.js')
    const dmText = read('components/DocMemory/index.js')
    const sharedText = read('components/shared.js')
    const configText = read('components/config.js')
    const compIndex = read('components/index.js')
    check('P1：根 index.js 保持薄接线（< 200 行）', rootText.split('\n').length < 200, true)
    check('P2：根 index.js 不实现注册表/工具/状态/指令装配/直接注册路由', [
      /function\s+buildRegistry\b/.test(rootText),
      /function\s+toolRegister\b/.test(rootText),
      /function\s+toolList\b/.test(rootText),
      /function\s+readState\b/.test(rootText),
      /function\s+assembleInstructionSection\b/.test(rootText),
      (rootText.match(/ctx\.webServer\.register/g) || []).length,
      (rootText.match(/registerWebRoute\s*\(/g) || []).length,
    ], [false, false, false, false, false, 0, 1])
    check('P3：AgentGuide 组件承载指令、变更感知与路由', [
      guideText.includes('createAgentGuide'), guideText.split('\n').length > 300,
      guideText.includes('assembleInstructionSection'), guideText.includes('/api/agentdocs-tree/save'), guideText.includes('/api/agentdocs-tree/init-instructions'),
    ], [true, true, true, true, true])
    check('P4：AgentDocsTree 组件承载注册表、工具与初始化路由', [
      treeText.includes('createAgentDocsTree'), treeText.split('\n').length > 300,
      treeText.includes('buildRegistry'), treeText.includes('toolRegister'), treeText.includes('/api/agentdocs-tree/init-docs'),
    ], [true, true, true, true, true])
    check('P5：共享工具与组件配置独立成模块', [
      sharedText.includes('createSerialQueue'), configText.includes('resolveComponentsConfig'),
      dmText.includes('buildDocMemory'), compIndex.includes('resolveComponentsConfig'),
    ], [true, true, true, true])
    check('P6：薄根只保留状态路由并透传组件开关', [
      rootText.includes("path: '/api/agentdocs-tree/state'"), rootText.includes('listComponents(components)'),
      rootText.includes('docMemoryEnabled'), rootText.includes("path: '/api/agentdocs-tree/save'"),
    ], [true, true, true, false])
    const registered = []
    const fakeCtx = { effect: (fn) => fn(), webServer: { register: (route) => { registered.push(route); return () => {} } } }
    registerWebRoute(fakeCtx, { path: '/api/agentdocs-tree/state', kind: 'GET', handler: () => {} }, 'agentdocs-tree: state route')
    check('P7：registerWebRoute 保留旧 /api/agent-guide/* 兼容别名', registered.map((r) => r.path), ['/api/agentdocs-tree/state', '/api/agent-guide/state'])
    check('P8：包名与入口导出名一致为 dsh-agentdocs-tree', [JSON.parse(read('package.json')).name, name], ['dsh-agentdocs-tree', 'dsh-agentdocs-tree'])
  }

  const failed = results.filter((r) => !r.ok).length
  console.log('')
  console.log(failed === 0 ? '全部通过（' + results.length + ' 项）' : failed + ' 项失败 / ' + results.length + ' 项')
  return failed
}

function parseArgs() {
  const argv = process.argv.slice(2)
  let patch = null
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--patch') { patch = argv[i + 1] || null; i += 1 }
    else if (argv[i].startsWith('--patch=')) patch = argv[i].slice(8)
  }
  return { patch }
}

async function loadYamlModule() {
  const candidates = []
  const push = (p) => { if (p) candidates.push(p) }
  if (process.env.DSH_PROFILE_DIR) {
    push(path.join(process.env.DSH_PROFILE_DIR, 'node_modules', 'yaml', 'dist', 'index.js'))
    push(path.join(process.env.DSH_PROFILE_DIR, 'node_modules', 'js-yaml', 'index.js'))
  }
  try {
    const base = resolvePaths()
    const profilesDir = path.join(base.dsh, 'profiles')
    let dirs = []
    try { dirs = fs.readdirSync(profilesDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) } catch { dirs = [] }
    for (const d of dirs.sort()) {
      push(path.join(profilesDir, d, 'node_modules', 'yaml', 'dist', 'index.js'))
      push(path.join(profilesDir, d, 'node_modules', 'js-yaml', 'index.js'))
    }
  } catch { /* ignore */ }
  for (const p of [
    path.join(process.cwd(), 'node_modules', 'yaml', 'dist', 'index.js'),
    path.join(process.cwd(), 'node_modules', 'js-yaml', 'index.js'),
  ]) push(p)
  for (const candidate of candidates) {
    try {
      const mod = await import(pathToFileURL(candidate).href)
      if (mod) return mod
    } catch { /* 试下一个 */ }
  }
  throw new Error('找不到可用的 YAML 解析模块（yaml / js-yaml）；请在 DSH profile 的 node_modules 下安装，或设置 DSH_PROFILE_DIR')
}

async function validateReal() {
  const { patch: patchArg } = parseArgs()
  let patchPath = patchArg ? path.resolve(patchArg) : fileURLToPath(new URL('../cordis.patch.yml', import.meta.url))
  try {
    const yamlMod = await loadYamlModule()
    const text = fs.readFileSync(patchPath, 'utf8')
    const doc = typeof yamlMod.parse === 'function' ? yamlMod.parse(text) : yamlMod.default.load(text)
    let pluginConfig = null
    let sourceKind = null
    for (const item of Array.isArray(doc) ? doc : []) {
      if (item && item.id === 'agentdocs-tree' && item.config !== undefined) {
        pluginConfig = item.config || {}
        sourceKind = 'row'
      }
    }
    if (pluginConfig === null) {
      for (const item of Array.isArray(doc) ? doc : []) {
        if (!item || !Array.isArray(item.insert)) continue
        for (const entry of item.insert) {
          if (entry && (entry.name === 'dsh-agentdocs-tree' || entry.id === 'agentdocs-tree')) {
            pluginConfig = entry.config || {}
            sourceKind = 'insert'
          }
        }
      }
    }
    if (pluginConfig === null) throw new Error('未在 ' + patchPath + ' 找到 dsh-agentdocs-tree 配置')

    const harness = makeHarness(pluginConfig, { readOnly: true, rawConfig: true })
    const st = await call(harness, '/api/agentdocs-tree/state')
    if (st.status !== 200 || !st.json) throw new Error('state 接口异常：HTTP ' + st.status + ' ' + st.body)
    const v = st.json.validation
    const summary = {
      source: patchPath,
      source_kind: sourceKind,
      validation: v,
      file: { path: st.json.file.path, exists: st.json.file.exists, bytes: st.json.file.bytes, sha256: st.json.file.sha256 },
      section: st.json.section,
      match: st.json.match,
      inspection_only: true,
      discovery: st.json.discovery,
      tool: st.json.tool,
      documents: st.json.documents.map((d) => ({
        id: d.id, layer: d.layer, owner: d.owner, injectedBy: d.injectedBy,
        required: d.required, exists: d.exists, bytes: d.bytes, sha256: d.sha256, error: d.error,
        title: d.title, path: d.path, aliases: d.aliases,
      })),
    }
    console.log(JSON.stringify(summary, null, 2))
    return v && v.ok ? 0 : 1
  } finally {
    try { fs.rmSync(TMP, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

if (process.argv.includes('--validate')) {
  validateReal()
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error(error)
      process.exit(1)
    })
} else {
  main()
    .then((failed) => {
      try { fs.rmSync(TMP, { recursive: true, force: true }) } catch { /* ignore */ }
      process.exit(failed === 0 ? 0 : 1)
    })
    .catch((error) => {
      console.error(error)
      try { fs.rmSync(TMP, { recursive: true, force: true }) } catch { /* ignore */ }
      process.exit(1)
    })
}
