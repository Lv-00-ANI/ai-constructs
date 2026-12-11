/**
 * 写入与预演的唯一实现（src/cli/ops.mjs）测试。
 *
 * 重点不是「能写」，而是：
 *   - 不合规内容不落盘（校验先行）
 *   - 覆盖必须显式声明（不静默改写）
 *   - 预演不落盘（diff 与 write 严格分离）
 *   - CLI 与 HTTP 走同一份实现（同一组断言对两边都成立）
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadKb } from '../src/cli/context.mjs'
import { writeDoc, planWrite, diffLines, diffFrontmatter, deriveDocId, WRITE_ERROR } from '../src/cli/ops.mjs'
import { startServer } from '../src/cli/server.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
let sandbox
let kb

const PAGE = (id, extra = {}) => `---
id: ${id}
type: term
titles: { zh: ${extra.titleZh ?? '写入测试页'}, en: ${extra.titleEn ?? 'Write Test'} }
aliases: []
categories: [math]
tags: []
lang: [zh, en]
status: ${extra.status ?? 'draft'}
updated: 2026-11-16
sources: []
lead: 这是一段用于测试写入通道的导语，长度足以满足导语的下限要求，并说明该页面出现的目的。
---

## 中文

**定义**：占位。

**关联**：[[检索架构]]

## English

**Definition**: Placeholder.

**Related**: [[检索架构]]
`

before(async () => {
  const base = join(ROOT, '.dsh-kb')
  sandbox = mkdtempSync(join(base, 'ops-test-'))
  for (const f of ['kb.config.json', 'package.json']) cpSync(join(ROOT, f), join(sandbox, f))
  cpSync(join(ROOT, 'plugins'), join(sandbox, 'plugins'), { recursive: true })
  cpSync(join(ROOT, 'content'), join(sandbox, 'content'), { recursive: true })
  kb = await loadKb({ root: sandbox })
})

after(() => {
  if (sandbox) rmSync(sandbox, { recursive: true, force: true })
})

/* ---------------- 写入 ---------------- */

test('kb write 等价：合规内容落盘并立即出现在文档集里', async () => {
  const r = await writeDoc({ kb, markdown: PAGE('math/写入测试甲') })
  assert.equal(r.ok, true, JSON.stringify(r.blocking ?? r))
  assert.equal(r.created, true)
  assert.ok(existsSync(join(sandbox, 'content', 'math', '写入测试甲.md')))

  const reloaded = await loadKb({ root: sandbox })
  assert.ok(reloaded.docs.some((d) => d.id === 'math/写入测试甲'), '写入后必须参与后续校验')
})

test('页面已存在且未声明 overwrite 时拒绝（不静默改写）', async () => {
  const r = await writeDoc({ kb, markdown: PAGE('math/写入测试甲') })
  assert.equal(r.ok, false)
  assert.equal(r.error, WRITE_ERROR.CONFLICT)
})

test('声明 overwrite 后覆盖成功', async () => {
  const r = await writeDoc({ kb, markdown: PAGE('math/写入测试甲', { status: 'stable' }), overwrite: true })
  assert.equal(r.ok, true)
  assert.equal(r.created, false)
  const onDisk = readFileSync(join(sandbox, 'content', 'math', '写入测试甲.md'), 'utf8')
  assert.ok(onDisk.includes('status: stable'))
})

test('不合规内容被拒绝且不落盘', async () => {
  const bad = `---
type: term
titles: { zh: 缺导语页 }
---

## 中文

只有中文节。
`
  const r = await writeDoc({ kb, markdown: bad, id: 'math/缺导语页' })
  assert.equal(r.ok, false)
  assert.equal(r.error, WRITE_ERROR.INVALID)
  const codes = r.blocking.map((i) => i.code)
  assert.ok(codes.includes('schema/lead-missing'), codes.join(','))
  assert.ok(!existsSync(join(sandbox, 'content', 'math', '缺导语页.md')))
})

test('--force 强制写入：落盘但标记 forced', async () => {
  const bad = `---
id: math/强制页
type: term
titles: { zh: 强制页, en: Forced }
updated: 2026-11-16
---

## 中文

x
`
  const r = await writeDoc({ kb, markdown: bad, force: true })
  assert.equal(r.ok, true)
  assert.equal(r.forced, true)
  assert.ok(existsSync(join(sandbox, 'content', 'math', '强制页.md')))
})

test('写入路径不能跳出 content 目录', async () => {
  const r = await writeDoc({ kb, markdown: PAGE('../escape'), id: '../escape', force: true })
  assert.equal(r.ok, false)
  assert.equal(r.error, WRITE_ERROR.BAD_REQUEST)
})

test('带 BOM 的文件也能正确推导 ID（Windows 编辑器常见）', async () => {
  const markdown = '\uFEFF' + PAGE('math/BOM页')
  const r = await writeDoc({ kb, markdown })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(r.id, 'math/BOM页')
  const onDisk = readFileSync(join(sandbox, 'content', 'math', 'BOM页.md'), 'utf8')
  assert.ok(!onDisk.startsWith('\uFEFF'), 'BOM 不应落盘')
})

/* ---------------- 预演 ---------------- */

test('kb diff 等价：预演不落盘，且给出 create/overwrite 结论', async () => {
  const before = existsSync(join(sandbox, 'content', 'math', '预演页.md'))
  const plan = await planWrite({ kb, id: 'math/预演页', markdown: PAGE('math/预演页') })
  assert.equal(plan.ok, true)
  assert.equal(plan.status, 'create')
  assert.equal(plan.exists, false)
  assert.equal(plan.diff, null)
  assert.equal(existsSync(join(sandbox, 'content', 'math', '预演页.md')), before, '预演绝不能落盘')

  const again = await planWrite({ kb, id: 'math/写入测试甲', markdown: PAGE('math/写入测试甲') })
  assert.equal(again.status, 'overwrite')
  assert.ok(again.diff, '覆盖场景必须给出差异')
})

test('预演报出会阻断写入的错误', async () => {
  const plan = await planWrite({
    kb,
    id: 'math/预演坏页',
    markdown: '---\nid: math/预演坏页\ntype: term\ntitles: { zh: 预演坏页 }\n---\n\n## 中文\n\nx\n',
  })
  assert.equal(plan.ok, true)
  assert.ok(plan.blocking.length > 0)
  assert.equal(plan.writable.needsFix, true)
})

/* ---------------- 差异算法 ---------------- */

test('逐行差异：增删计数正确', () => {
  const d = diffLines('a\nb\nc\n', 'a\nB\nc\nd\n')
  assert.equal(d.added, 2)
  assert.equal(d.removed, 1)
  assert.equal(d.identical, false)
})

test('逐行差异：内容相同则 identical', () => {
  const d = diffLines('a\nb\n', 'a\nb\n')
  assert.equal(d.identical, true)
  assert.equal(d.added, 0)
})

test('frontmatter 字段差异：区分改写/新增/删除', () => {
  const d = diffFrontmatter(
    '---\nstatus: draft\nstatusNote: x\n---\nbody\n',
    '---\nstatus: stable\n---\nbody\n',
  )
  const status = d.fields.find((f) => f.key === 'status')
  const note = d.fields.find((f) => f.key === 'statusNote')
  assert.equal(status.status, 'changed')
  assert.equal(note.status, 'removed')
})

/* ---------------- 一致性：CLI 与 HTTP 同源 ---------------- */

test('HTTP POST /api/doc 与 kb write 结论一致（同源实现）', async () => {
  const handle = await startServer({ root: sandbox, port: 0 })
  try {
    const markdown = PAGE('math/双通道页', { titleZh: '双通道页', titleEn: 'Dual Channel' })
    const res = await fetch(`http://127.0.0.1:${handle.port}/api/doc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ markdown }),
    })
    assert.equal(res.status, 200, '写入应通过校验')
    const body = await res.json()
    assert.equal(body.id, 'math/双通道页')

    // 同一份内容再写一次：CLI 得到 409 语义，接口也必须得到 409
    const again = await fetch(`http://127.0.0.1:${handle.port}/api/doc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ markdown }),
    })
    assert.equal(again.status, 409)
  } finally {
    await handle.close()
    writeFileSync(join(sandbox, '.keep'), '', 'utf8')
  }
})

test('HTTP POST /api/diff 只预演不落盘', async () => {
  const handle = await startServer({ root: sandbox, port: 0 })
  try {
    const res = await fetch(`http://127.0.0.1:${handle.port}/api/diff`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'math/接口预演页', markdown: PAGE('math/接口预演页') }),
    })
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.status, 'create')
    assert.ok(!existsSync(join(sandbox, 'content', 'math', '接口预演页.md')))
  } finally {
    await handle.close()
  }
})

/* ---------------- 派生 ---------------- */

test('ID 推导：显式 id > frontmatter id > 标题', () => {
  assert.equal(deriveDocId({ id: 'a/b', markdown: PAGE('x/y'), config: kb.config }), 'a/b')
  assert.equal(deriveDocId({ markdown: PAGE('x/y'), config: kb.config }), 'x/y')
})
