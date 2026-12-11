/**
 * 本地 HTTP 接口（AI 写入/检索通道）。
 *
 * 设计原则：
 *   - 只监听 127.0.0.1，默认不暴露到局域网
 *   - 写操作全部走「原子替换 + 校验后再落盘」，避免半写好文件
 *   - 每个接口的错误都返回结构化 JSON，不吞异常
 *   - 检索结果与 CLI / 站点同源（同一个 SearchEngine）
 *
 * 薄壳原则：
 *   本文件里不允许出现「只有接口能做」的业务逻辑。每个 handler 都直接调用
 *   与 CLI 共用的函数（写入 = ops.writeDoc，预演 = ops.planWrite，校验 = precheck.checkMarkdownText，
 *   全库校验 = validators.runChecks，检索 = engine.search）。
 *   改造前后任何一处「接口与命令行行为不同」都属缺陷，而非特性。
 *
 * 路由：
 *   GET  /api/health                   健康检查与版本
 *   GET  /api/stats                    知识库统计
 *   GET  /api/search?q=...&topK=&routes=  四路融合检索
 *   GET  /api/doc?id=<id>              读取单页（原始 Markdown）
 *   GET  /api/tree                     目录/分类树
 *   GET  /api/graph                    双链关系图（节点+边）
 *   GET  /api/terms                    术语白名单与落点
 *   GET  /api/check                    运行校验
 *   POST /api/doc                      新建或覆盖页面 {id, markdown, overwrite?}
 *   POST /api/check                    校验一段尚未落盘的 Markdown {markdown, id?}
 *   POST /api/reindex                  重建索引（不重启服务）
 *   GET  /                             静态站点（site/）
 */
import { createServer } from 'node:http'
import { readFileSync, existsSync, statSync } from 'node:fs'
import { join, extname, normalize } from 'node:path'
import { loadKb } from './context.mjs'
import { checkMarkdownText } from './precheck.mjs'
import { writeDoc, planWrite, WRITE_ERROR } from './ops.mjs'

/** 写入失败的类别 → HTTP 状态码。与 CLI 退出码同源，保证两处口径一致。 */
const STATUS_FOR = {
  [WRITE_ERROR.BAD_REQUEST]: 400,
  [WRITE_ERROR.CONFLICT]: 409,
  [WRITE_ERROR.INVALID]: 422,
  [WRITE_ERROR.FAILED]: 500,
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}

export async function startServer({ root, port = 7788 }) {
  let kb = await loadKb({ root, withSearch: true, withChecks: true })
  const startedAt = Date.now()

  const reload = async () => {
    kb = await loadKb({ root, withSearch: true, withChecks: true })
    return kb
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host ?? '127.0.0.1'}`)

    // CORS：仅允许本机
    res.setHeader('Access-Control-Allow-Origin', 'http://127.0.0.1')
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type')

    try {
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }

      if (url.pathname.startsWith('/api/')) {
        await handleApi(url, req, res, { get kb() { return kb }, reload, root, startedAt })
        return
      }
      serveStatic(url, res, kb.siteRoot)
    } catch (err) {
      sendJson(res, 500, { error: err.message, stack: process.env.DSH_KB_DEBUG ? err.stack : undefined })
    }
  })

  await new Promise((resolveP) => server.listen(port, '127.0.0.1', resolveP))
  const actual = server.address().port
  if (port !== 0) {
    console.log(`知识库 HTTP 接口已启动: http://127.0.0.1:${actual}/`)
    console.log(`  接口文档见 http://127.0.0.1:${actual}/api/health`)
  }
  return {
    server,
    port: actual,
    reload,
    close: () => new Promise((r) => server.close(() => r())),
  }
}

async function handleApi(url, req, res, ctx) {
  const kb = ctx.kb
  const p = url.pathname

  if (p === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      version: readVersion(ctx.root),
      uptimeMs: Date.now() - ctx.startedAt,
      docs: kb.docs.length,
      backends: kb.config.plugins?.backends ?? [],
      endpoints: [
        'GET  /api/health', 'GET  /api/stats', 'GET  /api/search?q=&topK=&routes=',
        'GET  /api/doc?id=', 'GET  /api/tree', 'GET  /api/graph', 'GET  /api/terms',
        'GET  /api/model', 'GET  /api/cat',
        'GET  /api/check', 'POST /api/doc', 'POST /api/diff', 'POST /api/check', 'POST /api/reindex',
      ],
      cli: {
        write: 'kb write <file> [--overwrite]（本接口的等价命令）',
        diff: 'kb diff <id> <file>（本接口的等价命令）',
        check: 'kb check',
        search: 'kb search <query>',
        model: 'kb model list|add|remove|usage',
        cat: 'kb cat list|add|remove',
      },
      contract: 'CONTRACT.md（写入契约）',
    })
  }

  if (p === '/api/stats') {
    return sendJson(res, 200, {
      docs: kb.docs.length,
      issues: kb.summary,
      engine: kb.engine.stats(),
      terms: { registered: kb.whitelist.terms.length, pending: kb.whitelist.pending.length },
    })
  }

  if (p === '/api/search') {
    const q = url.searchParams.get('q') ?? ''
    if (!q.trim()) return sendJson(res, 400, { error: '缺少 q 参数' })
    const topK = Number(url.searchParams.get('topK') ?? 0) || undefined
    const routesParam = url.searchParams.get('routes')
    const routes = routesParam ? routesParam.split(',').map((s) => s.trim()).filter(Boolean) : undefined
    const result = kb.engine.search(q, { topK, routes })
    return sendJson(res, 200, result)
  }

  if (p === '/api/doc' && req.method === 'GET') {
    const id = url.searchParams.get('id')
    if (!id) return sendJson(res, 400, { error: '缺少 id 参数' })
    const doc = kb.docs.find((d) => d.id === id)
    if (!doc) return sendJson(res, 404, { error: `页面不存在: ${id}`, similar: suggestIds(kb.docs, id) })
    const abs = join(ctx.root, doc.path)
    return sendJson(res, 200, {
      id: doc.id,
      titles: doc.titles,
      aliases: doc.aliases,
      categories: doc.categories,
      tags: doc.tags,
      status: doc.status,
      updated: doc.updated,
      markdown: existsSync(abs) ? readFileSync(abs, 'utf8') : null,
    })
  }

  if (p === '/api/tree') {
    return sendJson(res, 200, treeReport(kb))
  }

  // 数据模型注册表：与 kb model list 同源
  if (p === '/api/model') {
    return sendJson(res, 200, modelReport(kb))
  }

  // 分类注册表：与 kb cat list 同源
  if (p === '/api/cat') {
    return sendJson(res, 200, catReport(kb))
  }

  if (p === '/api/graph') {
    const graph = kb.engine.backends.find((b) => b.name === 'graph')
    const edges = graph?.impl?.edges?.() ?? []
    return sendJson(res, 200, {
      nodes: kb.docs.map((d) => ({ id: d.id, title: d.titles?.zh, categories: d.categories })),
      edges,
    })
  }

  if (p === '/api/terms') {
    const names = new Set()
    for (const d of kb.docs) {
      for (const n of [d.titles?.zh, d.titles?.en, ...(d.aliases ?? [])]) if (n) names.add(n)
    }
    return sendJson(res, 200, {
      terms: kb.whitelist.terms.map((t) => ({ ...t, hasPage: names.has(t.name) })),
      pending: kb.whitelist.pending,
    })
  }

  if (p === '/api/check' && req.method === 'GET') {
    return sendJson(res, 200, { summary: kb.summary, issues: kb.issues })
  }

  if (p === '/api/check' && req.method === 'POST') {
    const body = await readJson(req)
    if (!body?.markdown) return sendJson(res, 400, { error: '缺少 markdown 字段' })
    const result = await checkMarkdownText({
      root: ctx.root, config: kb.config, docs: kb.docs, whitelist: kb.whitelist,
      markdown: body.markdown, id: body.id, dir: body.dir,
    })
    return sendJson(res, 200, result)
  }

  // 写入：与 kb write 调同一个 writeDoc()。本处只做「参数搬运 + 状态码映射」。
  if (p === '/api/doc' && req.method === 'POST') {
    const body = await readJson(req)
    if (!body?.markdown) return sendJson(res, 400, { error: '缺少 markdown 字段' })

    const r = await writeDoc({
      kb,
      markdown: body.markdown,
      id: body.id,
      dir: body.dir,
      overwrite: Boolean(body.overwrite),
      force: Boolean(body.force),
    })
    if (!r.ok) return sendJson(res, STATUS_FOR[r.error] ?? 500, r)

    // 落盘后重建索引，使新内容立即参与检索（这是服务的职责，不是写入逻辑的一部分）
    await ctx.reload()
    return sendJson(res, 200, r)
  }

  // 预演：与 kb diff 调同一个 planWrite()。只读，不落盘。
  if (p === '/api/diff' && req.method === 'POST') {
    const body = await readJson(req)
    if (!body?.markdown) return sendJson(res, 400, { error: '缺少 markdown 字段' })
    const r = await planWrite({ kb, id: body.id, markdown: body.markdown, dir: body.dir })
    if (!r.ok) return sendJson(res, STATUS_FOR[r.error] ?? 400, r)
    return sendJson(res, 200, r)
  }

  if (p === '/api/reindex' && req.method === 'POST') {
    const t0 = Date.now()
    await ctx.reload()
    return sendJson(res, 200, { ok: true, ms: Date.now() - t0, docs: ctx.kb.docs.length })
  }

  return sendJson(res, 404, { error: `未知接口: ${p}` })
}

/* ============================ 报表（与 CLI 共用同一计算） ============================ */

/**
 * 目录 + 分类双架构的树形报表。
 * 目录回答「放在哪」，分类回答「还能从哪找到」，两者分别统计、互不推导。
 */
export function treeReport(kb) {
  const byCat = new Map()
  for (const d of kb.docs) {
    for (const c of d.categories ?? []) {
      if (!byCat.has(c)) byCat.set(c, [])
      byCat.get(c).push(d.id)
    }
  }
  const byDir = new Map()
  for (const d of kb.docs) {
    const top = d.dir ? d.dir.split('/')[0] : '(根)'
    if (!byDir.has(top)) byDir.set(top, [])
    byDir.get(top).push(d.id)
  }
  return {
    dirs: Object.entries(kb.config.dirs ?? {}).map(([k, v]) => ({ path: k, label: v, docs: (byDir.get(k) ?? []).length })),
    unplaced: [...byDir.entries()].filter(([k]) => !(kb.config.dirs ?? {})[k]).flatMap(([, ids]) => ids),
    categories: Object.entries(kb.config.categories ?? {}).filter(([k]) => k !== '_root').map(([k, v]) => ({
      path: k, label: v, docs: (byCat.get(k) ?? []).length,
    })),
    uncategorized: kb.docs.filter((d) => !(d.categories ?? []).length).map((d) => d.id),
  }
}

/** 数据模型注册表 + 每个条目的实际使用情况。 */
export function modelReport(kb) {
  const types = new Map()
  const statuses = new Map()
  const origins = new Map()
  for (const d of kb.docs) {
    types.set(d.type, (types.get(d.type) ?? 0) + 1)
    statuses.set(d.status, (statuses.get(d.status) ?? 0) + 1)
    const o = d.frontmatter?.origin
    if (o) origins.set(String(o), (origins.get(String(o)) ?? 0) + 1)
  }
  const model = kb.config.model ?? {}
  return {
    types: Object.entries(model.types ?? {}).map(([name, def]) => ({
      name, label: def?.label ?? name, skeleton: def?.skeleton ?? null, docs: types.get(name) ?? 0,
    })),
    unregisteredTypes: [...types.keys()].filter((t) => !(model.types ?? {})[t]).map((t) => ({ name: t, docs: types.get(t) ?? 0 })),
    statuses: (model.statuses ?? []).map((s) => ({ name: s, docs: statuses.get(s) ?? 0 })),
    unregisteredStatuses: [...statuses.keys()].filter((s) => !(model.statuses ?? []).includes(s)).map((s) => ({ name: s, docs: statuses.get(s) ?? 0 })),
    origins: (model.origins ?? []).map((o) => ({ name: o, docs: origins.get(o) ?? 0 })),
    unregisteredOrigins: [...origins.keys()].filter((o) => !(model.origins ?? []).includes(o)).map((o) => ({ name: o, docs: origins.get(o) ?? 0 })),
    skeletons: Object.keys(kb.config.skeletons ?? {}),
    retired: kb.config.retired ?? {},
    hint: '修改请用 kb model add|remove（CLI 是唯一实现，接口只读）',
  }
}

/** 分类树 + 每个分类的页面数与子分类。 */
export function catReport(kb) {
  const used = new Map()
  for (const d of kb.docs) {
    for (const c of d.categories ?? []) {
      const parts = c.split('/')
      for (let i = 1; i <= parts.length; i++) {
        const prefix = parts.slice(0, i).join('/')
        used.set(prefix, (used.get(prefix) ?? 0) + 1)
      }
    }
  }
  const tree = kb.config.categories ?? {}
  return {
    categories: Object.entries(tree).filter(([k]) => k !== '_root').map(([path, label]) => ({
      path,
      label,
      parent: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : null,
      depth: path.split('/').length,
      docs: used.get(path) ?? 0,
      registered: true,
    })),
    // 页面用了、配置没登记的：category 校验器会对它们报 error
    unregistered: [...used.keys()].filter((c) => !tree[c]).map((c) => ({ path: c, docs: used.get(c) ?? 0 })),
    retired: kb.config.retired?.categories ?? [],
    dirs: kb.config.dirs ?? {},
    hint: '修改请用 kb cat add|remove（CLI 是唯一实现，接口只读）',
  }
}

function suggestIds(docs, id) {
  const needle = String(id).toLowerCase()
  return docs
    .filter((d) => d.id.toLowerCase().includes(needle) || needle.includes(d.id.toLowerCase().split('/').pop()))
    .slice(0, 5)
    .map((d) => d.id)
}

function readVersion(root) {
  try {
    return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
  } catch {
    return '0.0.0'
  }
}

function serveStatic(url, res, siteRoot) {
  let rel = decodeURIComponent(url.pathname)
  if (rel.endsWith('/') || rel === '') rel += 'index.html'
  const target = normalize(join(siteRoot, rel))
  if (!target.startsWith(normalize(siteRoot))) {
    res.writeHead(403); res.end('Forbidden'); return
  }
  const withHtml = existsSync(target) && statSync(target).isFile() ? target : (existsSync(target + '.html') ? target + '.html' : null)
  if (!withHtml) {
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(`<h1>404</h1><p>未找到: ${rel}</p><p>请先运行 <code>kb build</code> 生成站点。</p>`)
    return
  }
  const type = MIME[extname(withHtml).toLowerCase()] ?? 'application/octet-stream'
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' })
  res.end(readFileSync(withHtml))
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj, null, 2)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(body)
}

function readJson(req) {
  return new Promise((resolveP, reject) => {
    let data = ''
    req.on('data', (c) => {
      data += c
      if (data.length > 8 * 1024 * 1024) reject(new Error('请求体过大（>8MB）'))
    })
    req.on('end', () => {
      try { resolveP(data ? JSON.parse(data) : {}) } catch (e) { reject(new Error(`JSON 解析失败: ${e.message}`)) }
    })
    req.on('error', reject)
  })
}
