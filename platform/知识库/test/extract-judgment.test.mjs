import { test } from 'node:test'
import assert from 'node:assert/strict'
import { judge, structureCandidates, VERDICT } from '../src/cli/extract.mjs'

function mkCmp({ inside = [], outside = [] } = {}) {
  return { query: 'q', inside, outside }
}
const hit = (id, title, score) => ({ id, title, type: 'design', score })

test('extract/judge: 库内基线都命中且名称互不包含 → 给出 mechanism 备选', () => {
  const cmp = mkCmp({
    inside: [hit('design/paged-kv-cache', 'Paged KV Cache', 0.043)],
    outside: [hit('basis/virtual-memory-paging', 'Virtual Memory Paging', 0.028)],
  })
  const j = judge({ name: 'vAttention: Without PagedAttention', evidence: 'x' }, cmp)
  assert.equal(j.verdict, VERDICT.TRADEOFF)
  assert.ok(Array.isArray(j.alternatives) && j.alternatives.length >= 1, '应有备选判定')
  assert.equal(j.alternatives[0].verdict, VERDICT.MECHANISM)
  assert.match(j.mustAnswer.join(' '), /备选判定/)
})

test('extract/judge: 名称互相包含时不给 mechanism 备选理由', () => {
  const cmp = mkCmp({
    inside: [hit('design/paged-kv-cache', 'Paged KV Cache', 0.043)],
    outside: [hit('basis/virtual-memory-paging', 'Virtual Memory Paging', 0.028)],
  })
  const j = judge({ name: 'Paged KV Cache 的取舍变化', evidence: 'x' }, cmp)
  assert.equal(j.verdict, VERDICT.TRADEOFF)
  assert.match(j.alternatives[0].note, /若复核发现方案本身不同/)
})

test('extract/structure: 标题前缀 [2405.04437] 被清洗，evidence 不含导航噪声', () => {
  const src = {
    title: '[2405.04437] vAttention: Dynamic Memory Management',
    text: 'Abstract: PagedAttention is a popular approach for dynamic memory allocation in LLM serving systems.',
  }
  const cands = structureCandidates(src)
  assert.equal(cands.length, 1)
  assert.ok(!cands[0].name.includes('[2405.04437]'), 'arXiv 编号前缀应被移除')
  assert.ok(!/Skip to main content|Search arXiv/.test(cands[0].evidence), 'evidence 不应含导航噪声')
})
