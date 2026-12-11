/**
 * HTTP 接口集成测试（写入 → 读回 → 检索 全链路）。
 *
 * 直接进程内启动服务，避免端口冲突与外部依赖。
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, cpSync, existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startServer } from '../src/cli/server.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
let sandbox
let srv
let handle

const SAMPLE_PAGE = `---
id: math/中值定理
type: term
titles: { zh: 中值定理, en: Mean Value Theorem }
aliases: [拉格朗日中值定理, MVT]
categories: [math]
tags: [定理]
lang: [zh, en]
status: stable
updated: 2026-02-14
sources: []
lead: 中值定理是微分学的基本定理，把函数在区间上的整体增量与区间内某点的导数联系起来。它由罗尔定理推出，又是泰勒公式与洛必达法则的基础，构成微分中值定理家族的核心一环。
---

## 中文

**定义**：若 $f$ 在 $[a,b]$ 上连续、在 $(a,b)$ 内可导，则存在 $\\xi\\in(a,b)$ 使 $f'(\\xi)=\\dfrac{f(b)-f(a)}{b-a}$。

**关联**：[[检索架构]]

## English

**Definition**: If $f$ is continuous on $[a,b]$, a point $\\xi\\in(a,b)$ exists satisfying the displayed relation.

**Related**: [[检索架构]]
`

before(async () => {
  // 在工作区内的临时目录里复制一份最小知识库，避免污染真实内容
  const base = join(ROOT, '.dsh-kb')
  if (!existsSync(base)) mkdirSync(base, { recursive: true })
  sandbox = mkdtempSync(join(base, 'http-test-'))
  for (const f of ['kb.config.json', 'package.json']) {
    cpSync(join(ROOT, f), join(sandbox, f))
  }
  cpSync(join(ROOT, 'plugins'), join(sandbox, 'plugins'), { recursive: true })
  cpSync(join(ROOT, 'content'), join(sandbox, 'content'), { recursive: true })

  handle = await startServer({ root: sandbox, port: 0 })
  srv = handle.port
})

after(async () => {
  if (handle) await handle.close()
  if (sandbox) rmSync(sandbox, { recursive: true, force: true })
})

async function api(path, opts) {
  const res = await fetch(`http://127.0.0.1:${srv}${path}`, opts)
  return { status: res.status, body: await res.json().catch(() => null) }
}

test('GET /api/health 返回后端列表', async () => {
  const r = await api('/api/health')
  assert.equal(r.status, 200)
  assert.equal(r.body.ok, true)
  assert.ok(r.body.backends.includes('term'))
  assert.ok(r.body.backends.includes('fts5'))
})

test('写入合规页面后立即可被检索到', async () => {
  const w = await api('/api/doc', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ markdown: SAMPLE_PAGE }),
  })
  assert.equal(w.status, 200, JSON.stringify(w.body))
  assert.equal(w.body.ok, true)

  const doc = await api(`/api/doc?id=${encodeURIComponent('math/中值定理')}`)
  assert.equal(doc.status, 200)
  assert.equal(doc.body.titles.zh, '中值定理')
  assert.ok(doc.body.markdown.includes('中值定理'))

  const s = await api(`/api/search?q=${encodeURIComponent('中值定理')}&topK=5`)
  assert.equal(s.status, 200)
  assert.ok(s.body.results.length > 0)
  assert.equal(s.body.results[0].id, 'math/中值定理')
  // 至少词条与关键词两路命中
  assert.ok(s.body.results[0].matchedBy.includes('term'))
})

test('重复写入同一页面且未声明 overwrite 时返回 409', async () => {
  const r = await api('/api/doc', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ markdown: SAMPLE_PAGE }),
  })
  assert.equal(r.status, 409)
})

test('不合规内容被拒绝写入（422）且不落盘', async () => {
  const bad = `---
type: term
titles: { zh: 坏页面 }
---

## 中文

只有中文节，缺英文节与 updated。
`
  const r = await api('/api/doc', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ markdown: bad, id: 'math/坏页面' }),
  })
  assert.equal(r.status, 422, JSON.stringify(r.body))
  const codes = r.body.issues.map((i) => i.code)
  assert.ok(codes.includes('i18n/missing-en'), `实际: ${codes.join(',')}`)
  assert.ok(!existsSync(join(sandbox, 'content', 'math', '坏页面.md')), '不合规内容不应落盘')
})

test('POST /api/check 对未落盘内容给出结构化结论', async () => {
  const r = await api('/api/check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ markdown: SAMPLE_PAGE, id: 'math/中值定理' }),
  })
  assert.equal(r.status, 200)
  assert.equal(r.body.ok, true, JSON.stringify(r.body.issues))
})

test('关系图接口包含双链边', async () => {
  const r = await api('/api/graph')
  assert.equal(r.status, 200)
  assert.ok(r.body.edges.length > 0)
  const fromNew = r.body.edges.filter((e) => e.from === 'math/中值定理')
  assert.ok(fromNew.length > 0, '新页面指向 检索架构 的边应存在')
})

test('写入路径不能跳出 content 目录', async () => {
  const r = await api('/api/doc', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ markdown: SAMPLE_PAGE, id: '../escape', overwrite: true, force: true }),
  })
  assert.ok(r.status === 400 || r.status === 422, `实际 ${r.status}`)
})
