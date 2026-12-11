/**
 * 设计提取流水线测试（DESIGN-EXTRACTION.md §4）。
 *
 * 钉住的是语义：
 *   - 三个必答问题都要被回答，且第二问在基线为空时必须显式声明「无法回答」
 *   - 四档产出与 §4.2 的表格一一对应
 *   - --dry-run 不产出任何文件，草稿也绝不直接入库
 *   - 骨架段名、语言分节名不会被当成候选设计
 *   - 不输出任何「收敛」信号（§2.4）
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, cpSync, writeFileSync, readdirSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadKb } from '../src/cli/context.mjs'
import {
  structureCandidates, judge, compareCandidate, runExtraction, suggestId,
  draftDesignPage, VERDICT, isBaselineDoc, configureSkeletons, configureSections,
} from '../src/cli/extract.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
let sandbox
let kb
let sourceFile

const SOURCE = `# Lepton: A Micro-Batch Scheduler

**Overview**: Lepton 是一个面向长尾请求的微型批调度器，通过把每个批次的上限压在很小范围内来降低尾延迟。

## Radix Lane Merging

通过按前缀共享把相邻请求合并成一条更新通道来实现写放大控制，这对存储层的缓存命中率有直接影响。

## Results

吞吐量提升 12%。
`

before(async () => {
  sandbox = mkdtempSync(join(ROOT, '.dsh-kb', 'extract-test-'))
  for (const f of ['kb.config.json', 'package.json']) cpSync(join(ROOT, f), join(sandbox, f))
  cpSync(join(ROOT, 'plugins'), join(sandbox, 'plugins'), { recursive: true })
  cpSync(join(ROOT, 'content'), join(sandbox, 'content'), { recursive: true })
  sourceFile = join(sandbox, 'source.md')
  writeFileSync(sourceFile, SOURCE, 'utf8')
  kb = await loadKb({ root: sandbox, withSearch: true })
  configureSkeletons(kb.config)
  configureSections(kb.config)
})

after(() => { if (sandbox) rmSync(sandbox, { recursive: true, force: true }) })

/* ---------------- ② 结构 ---------------- */

test('骨架段名与语言分节名不会被当成候选设计', async () => {
  const { fetchSource } = await import('../src/cli/extract.mjs')
  const page = join(sandbox, 'design-page.md')
  writeFileSync(page, `## 中文

**问题**：缓存碎片导致显存利用率低。
**方案**：把缓存切块并维护块表。

## English

**Problem**: fragmentation.
`, 'utf8')
  const src = await fetchSource(page)
  const cands = structureCandidates(src)
  const names = cands.map((c) => c.name)
  for (const forbidden of ['问题', '方案', 'Problem', '中文', 'English']) {
    assert.ok(!names.includes(forbidden), `"${forbidden}" 不应成为候选设计，实际: ${names.join(' / ')}`)
  }
})

test('候选带三类来源标注，便于 AI 复核', async () => {
  const { fetchSource } = await import('../src/cli/extract.mjs')
  const src = await fetchSource(sourceFile)
  const cands = structureCandidates(src)
  assert.ok(cands.length > 0)
  for (const c of cands) {
    assert.ok(['bold-key', 'heading', 'mechanism-sentence', 'document-title'].includes(c.kind))
  }
  // 小标题应当被切出来
  assert.ok(cands.some((c) => c.name.includes('Radix Lane Merging')))
})

/* ---------------- ⑤ 判定：四档 ---------------- */

function fakeHit(score, extra = {}) {
  return { id: 'x', title: 'X', type: 'design', score, matchedBy: ['term'], snippet: '', ...extra }
}

test('判定：库内外都没命中 → novel', () => {
  const j = judge({ name: 'a', evidence: 'b' }, { inside: [], outside: [] })
  assert.equal(j.verdict, VERDICT.NOVEL)
  assert.equal(j.action.kind, 'new-design-novel')
  // 基线为空时必须说「第二问无法回答」，而不是悄悄判 novel 就完事
  assert.equal(j.questions.q2.baselineEmpty, true)
  assert.equal(j.confidence, 'low')
})

test('判定：库里命中、基线未命中 → mechanism（相对基线是新的）', () => {
  const j = judge({ name: 'a', evidence: 'b' }, { inside: [fakeHit(0.05)], outside: [] })
  assert.equal(j.verdict, VERDICT.MECHANISM)
  assert.equal(j.action.kind, 'new-design')
})

test('判定：库里未命中、基线命中 → identical（教科书早有）', () => {
  const j = judge({ name: 'a', evidence: 'b' }, {
    inside: [fakeHit(0.05, { id: 'basis/vm' })],
    outside: [fakeHit(0.05, { id: 'basis/vm' })],
  })
  // 上面一条 inside 与 outside 相同，说明它同时也在库里 —— 这里单独构造 outside-only
  const j2 = judge({ name: 'a', evidence: 'b' }, {
    inside: [fakeHit(0.001)],
    outside: [fakeHit(0.05)],
  })
  assert.equal(j2.verdict, VERDICT.IDENTICAL)
  assert.equal(j2.action.kind, 'implemented_by')
})

test('判定：库内外都命中 → tradeoff', () => {
  const j = judge({ name: 'a', evidence: 'b' }, {
    inside: [fakeHit(0.05)],
    outside: [fakeHit(0.05)],
  })
  assert.equal(j.verdict, VERDICT.TRADEOFF)
  assert.equal(j.action.kind, 'supplement')
})

test('判定：三问全部被回答，第三问明确要求 AI 判定', () => {
  const j = judge({ name: 'a', evidence: 'b' }, { inside: [], outside: [] })
  assert.ok(j.questions.q1.question.includes('等价物'))
  assert.ok(j.questions.q2.question.includes('库外'))
  assert.ok(j.questions.q3.question.includes('差异'))
  assert.equal(j.questions.q3.requiresAI, true)
  // §4.4：机制是否相同不是相似度问题，故必须留复核入口
  assert.ok(j.confidence)
  assert.equal(j.mustAnswer.length, 3)
})

/* ---------------- 库外/基线判定 ---------------- */

test('基线判定：origin 或目录任一命中即为基线页', () => {
  assert.equal(isBaselineDoc({ dir: 'basis', frontmatter: {} }), true)
  assert.equal(isBaselineDoc({ dir: 'design', frontmatter: { origin: 'textbook' } }), true)
  assert.equal(isBaselineDoc({ dir: 'design', frontmatter: { origin: 'hybrid' } }), true)
  assert.equal(isBaselineDoc({ dir: 'proj', frontmatter: { origin: 'extracted' } }), false)
  assert.equal(isBaselineDoc({ dir: 'design', frontmatter: {} }), false)
})

test('对比：候选的机制短语能在库里检索到相似设计', async () => {
  const cand = { name: '分页式 KV 缓存', evidence: '把 KV 缓存切成长度固定的块并按块表间接寻址' }
  const cmp = compareCandidate(kb.engine, cand, { docs: kb.docs, byId: new Map(kb.docs.map((d) => [d.id, d])) })
  assert.ok(cmp.inside.length > 0, '库内应有命中')
  assert.ok(cmp.inside.some((h) => h.id === 'design/paged-kv-cache'))
})

/* ---------------- ① 抓取 / ⑥ 落盘 ---------------- */

test('抓取本地文件得到正文与标题', async () => {
  const { fetchSource } = await import('../src/cli/extract.mjs')
  const src = await fetchSource(sourceFile)
  assert.equal(src.kind, 'file')
  assert.ok(src.title.includes('Lepton'))
  assert.ok(src.text.includes('微型批调度器'))
})

test('抓取不支持的来源时报错，而不是返回空文档', async () => {
  const { fetchSource } = await import('../src/cli/extract.mjs')
  await assert.rejects(() => fetchSource('nope:///missing'), /不支持的来源/)
})

test('dry-run 不产出任何文件', async () => {
  const draftDir = join(sandbox, 'drafts-dry')
  const report = await runExtraction({ url: sourceFile, kb, dryRun: true, draftDir })
  assert.equal(report.dryRun, true)
  assert.equal(existsSync(draftDir), false, 'dry-run 绝不能写目录')
  assert.deepEqual(report.drafts, [], 'dry-run 不产出草稿')
  assert.ok(Array.isArray(report.wouldDraft))
})

test('正式运行把草稿写到指定目录，且不碰 content/', async () => {
  const draftDir = join(sandbox, 'drafts-real')
  const before = readdirSync(join(sandbox, 'content', 'design'))
  const report = await runExtraction({ url: sourceFile, kb, dryRun: false, draftDir })
  const after = readdirSync(join(sandbox, 'content', 'design'))
  assert.deepEqual(after, before, '提取流程不得直接改 content/')
  if (report.drafts.length) {
    assert.ok(readdirSync(draftDir).length > 0)
  }
})

test('草稿本身是一页合法的 design 骨架（不替作者下结论）', () => {
  const md = draftDesignPage({
    id: 'design/x',
    titleZh: 'X',
    titleEn: 'X',
    candidate: { name: 'X', evidence: '来源原文' },
    source: { url: 'https://example.com' },
    judgment: { verdict: VERDICT.NOVEL },
  })
  assert.ok(md.includes('type: design'))
  assert.ok(md.includes('novel: true'))
  assert.ok(md.includes('**权衡**'))
  // 未填的段落必须留成显式标记，而不是编造内容
  assert.ok(md.includes('<!--'), '待填段落应保留标记')
})

test('ID 推导给出可读且短的 slug', () => {
  assert.equal(suggestId({ name: 'Radix Lane Merging' }), 'design/Radix-Lane-Merging')
  const long = suggestId({ name: 'Lepton 是一个面向长尾请求的微型批调度器，通过把每个批次的上限…' })
  assert.ok(long.startsWith('design/'))
  assert.ok([...long].length < 20, `slug 过长了: ${long}`)
})

/* ---------------- 不存在收敛信号 ---------------- */

test('报告里没有任何「收敛」判据，只有质量指标', async () => {
  const report = await runExtraction({ url: sourceFile, kb, dryRun: true, draftDir: join(sandbox, 'd') })
  const keys = Object.keys(report)
  assert.ok(keys.includes('restateRate'), '复述率是质量指标')
  assert.ok(!keys.includes('converged'), '不得输出收敛信号（§2.4）')
  assert.ok(!keys.some((k) => /converg/i.test(k)))
})
