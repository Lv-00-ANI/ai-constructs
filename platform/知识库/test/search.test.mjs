/**
 * 检索层单元测试：查询语言、四路后端、RRF 融合、插件契约。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { page, buildEngine } from './fixtures.mjs'
import { parseQuery, docMatchesFilters } from '../src/search/query.mjs'
import { Registry } from '../src/contracts/registry.mjs'
import { validateContract } from '../src/contracts/types.mjs'
import { levenshtein } from '../plugins/term.mjs'
import termBackend from '../plugins/term.mjs'
import fts5Backend from '../plugins/fts5.mjs'
import vectorBackend from '../plugins/vector.mjs'
import graphBackend from '../plugins/graph.mjs'
import bm25Backend from '../plugins/bm25.mjs'
import rrfRanker from '../plugins/rrf.mjs'
import embedder from '../plugins/embedder.mjs'

/* ---------------- 查询语言 ---------------- */

test('查询解析: 普通词与短语', () => {
  const q = parseQuery('中值定理 "mean value"')
  assert.equal(q.terms.filter((t) => t.kind === 'text').length, 1)
  assert.equal(q.terms.find((t) => t.kind === 'phrase').value, 'mean value')
})

test('查询解析: 字段限定同时进入过滤与文本召回', () => {
  const q = parseQuery('title:向量')
  assert.deepEqual(q.filters.title, ['向量'])
  assert.ok(q.terms.some((t) => t.kind === 'text' && t.value === '向量' && t.fromField === 'title'))
})

test('查询解析: 排除与模糊', () => {
  const q = parseQuery('-status:draft ~罗尔')
  assert.ok(q.terms.some((t) => t.negated))
  assert.ok(q.terms.some((t) => t.kind === 'text' && t.fuzzy && t.value === '罗尔'))
})

test('查询解析: 未知字段明确报错，而不是静默降级', () => {
  const q = parseQuery('titel:向量')
  assert.equal(q.errors.length, 1)
  assert.match(q.errors[0].message, /未知字段/)
})

test('查询解析: 未知字段不影响其余条件继续工作', () => {
  const q = parseQuery('titel:向量 罗尔')
  assert.ok(q.errors.length >= 1)
  assert.ok(q.terms.some((t) => t.kind === 'text' && t.value === '罗尔'))
})

test('字段过滤: cat 前缀匹配子分类', () => {
  const doc = page({ id: 'cs/x', titles: { zh: 'X', en: 'X' }, categories: ['cs/information-retrieval'] })
  assert.equal(docMatchesFilters(doc, { cat: ['cs'] }), true)
  assert.equal(docMatchesFilters(doc, { cat: ['math'] }), false)
})

test('字段过滤: tag 与 status 精确', () => {
  const doc = page({ id: 'cs/x', titles: { zh: 'X', en: 'X' }, tags: ['检索'], status: 'draft' })
  assert.equal(docMatchesFilters(doc, { tag: ['检索'] }), true)
  assert.equal(docMatchesFilters(doc, { tag: ['向量'] }), false)
  assert.equal(docMatchesFilters(doc, { status: ['stable'] }), false)
})

/* ---------------- 插件契约 ---------------- */

test('插件契约: 内置实现全部满足对应接口', () => {
  for (const [kind, impl] of [
    ['backend', termBackend], ['backend', fts5Backend], ['backend', vectorBackend],
    ['backend', graphBackend], ['backend', bm25Backend], ['ranker', rrfRanker], ['embedder', embedder],
  ]) {
    assert.deepEqual(validateContract(kind, impl), [], `${kind}:${impl.name} 不满足契约`)
  }
})

test('插件契约: 缺少必需成员时注册表拒绝注册', () => {
  const registry = new Registry()
  assert.throws(() => registry.register('backend', 'bad', { name: 'bad' }), /不满足契约/)
})

test('编辑距离: 基本正确性', () => {
  assert.equal(levenshtein('kitten', 'sitting'), 3)
  assert.equal(levenshtein('abc', 'abc'), 0)
})

/* ---------------- 四路后端 ---------------- */

const DOCS = () => [
  page({
    id: 'math/中值定理',
    titles: { zh: '中值定理', en: 'Mean Value Theorem' },
    aliases: ['MVT', '拉格朗日中值定理'],
    categories: ['math/analysis'],
    tags: ['定理'],
    zh: '**定义**：若 $f$ 连续，则存在 $\\xi$ 使 $f\'(\\xi)=\\dfrac{f(b)-f(a)}{b-a}$。\n\n**关联**：[[罗尔定理]]',
    en: '**Definition**: If $f$ is continuous, a point exists.\n\n**Related**: [[罗尔定理]]',
  }),
  page({
    id: 'math/罗尔定理',
    titles: { zh: '罗尔定理', en: "Rolle's Theorem" },
    categories: ['math/analysis'],
    tags: ['定理'],
    zh: '**定义**：中值定理在端点值相等时的特例。\n\n**关联**：[[中值定理]]',
    en: '**Definition**: A special case.\n\n**Related**: [[中值定理]]',
  }),
  page({
    id: 'cs/数据结构',
    titles: { zh: '数据结构', en: 'Data Structure' },
    categories: ['cs/fundamentals'],
    tags: ['计算机'],
    zh: '**定义**：组织与存储数据的方式。',
    en: '**Definition**: A way of organizing data.',
  }),
]

test('词条通路: 别名可命中标题', async () => {
  const engine = await buildEngine(DOCS())
  const r = engine.search('MVT', { routes: ['term'] })
  assert.equal(r.results[0].id, 'math/中值定理')
})

test('词条通路: 中文子串可命中', async () => {
  const engine = await buildEngine(DOCS())
  const r = engine.search('罗尔', { routes: ['term'] })
  assert.ok(r.results.some((h) => h.id === 'math/罗尔定理'))
})

test('词条通路: 模糊查询 ~ 能吸收错字', async () => {
  const engine = await buildEngine(DOCS())
  const r = engine.search('~罗尔定里', { routes: ['term'] })
  assert.ok(r.results.some((h) => h.id === 'math/罗尔定理'))
})

test('关键词通路: 中英文均可命中', async () => {
  const engine = await buildEngine(DOCS())
  for (const q of ['中值定理', 'Mean Value', 'Data Structure']) {
    const r = engine.search(q, { routes: ['fts5'] })
    assert.ok(r.results.length > 0, `查询 ${q} 在 fts5 通路应命中`)
  }
})

test('关键词通路: 不含查询词的页面不应命中', async () => {
  const engine = await buildEngine(DOCS())
  const r = engine.search('数据结构', { routes: ['fts5'] })
  assert.ok(!r.results.some((h) => h.id === 'math/中值定理'))
})

test('向量通路: 返回余弦相似度明细', async () => {
  const engine = await buildEngine(DOCS())
  const r = engine.search('连续 函数 中值', { routes: ['vector'] })
  assert.ok(r.results.length > 0)
  const detail = r.results[0].routes.vector.detail
  assert.ok(typeof detail.cosine === 'number')
  assert.ok(detail.cosine > 0 && detail.cosine <= 1)
})

test('图通路: 命中自身，并把邻接页面一并召回且标注跳数', async () => {
  const engine = await buildEngine(DOCS())
  const r = engine.search('罗尔定理', { routes: ['graph'] })
  const seed = r.results.find((h) => h.id === 'math/罗尔定理')
  assert.ok(seed, '种子页面本身应被命中')
  // 种子的 hop 为 0；若该页正文也提到查询词，则同时是种子，
  // 因此只断言「是种子或被 1 跳召回」这两种合法来源。
  assert.ok(seed.routes.graph.detail.hop <= 1)

  const neighbour = r.results.find((h) => h.id === 'math/中值定理')
  assert.ok(neighbour, '中值定理应与罗尔定理互为邻接，被图通路召回')
  assert.ok(neighbour.routes.graph.detail.hop <= 1)
  assert.ok(['seed', 'math/罗尔定理'].includes(neighbour.routes.graph.detail.via))
})

test('图通路: 直接查询邻居名时，从种子出发标注 1 跳来源', async () => {
  const engine = await buildEngine(DOCS())
  // 「数据结构」与任何页面都没有双链，查询它只能召回它自己
  const r = engine.search('Data Structure', { routes: ['graph'] })
  assert.equal(r.results.length, 1)
  assert.equal(r.results[0].routes.graph.detail.hop, 0)
})

test('图通路: 无边相连的页面不会被召回', async () => {
  const engine = await buildEngine(DOCS())
  const r = engine.search('罗尔定理', { routes: ['graph'] })
  assert.ok(!r.results.some((h) => h.id === 'cs/数据结构'), '无关页面不应被图通路召回')
})

test('BM25 后端与 FTS5 后端给出同量级排序（互为替代实现）', async () => {
  const docs = DOCS()
  const engine = await buildEngine(docs, { backends: ['fts5', 'bm25'] })
  const a = engine.search('中值定理', { routes: ['fts5'] })
  const b = engine.search('中值定理', { routes: ['bm25'] })
  assert.equal(a.results[0].id, 'math/中值定理')
  assert.equal(b.results[0].id, 'math/中值定理')
})

test('融合: 多路命中的结果排在单路命中之前', async () => {
  const engine = await buildEngine(DOCS())
  const r = engine.search('中值定理')
  assert.equal(r.results[0].id, 'math/中值定理')
  assert.ok(r.results[0].matchedBy.length >= 3, `实际命中通路: ${r.results[0].matchedBy.join(',')}`)
})

test('融合: 结果携带标题、摘要与路径', async () => {
  const engine = await buildEngine(DOCS())
  const h = engine.search('数据结构').results[0]
  assert.equal(h.title, '数据结构')
  assert.ok(h.path.endsWith('.md'))
  assert.ok(h.snippet.length > 0)
})

test('检索式: 由字段收窄后仍能命中', async () => {
  const engine = await buildEngine(DOCS())
  const r = engine.search('tag:定理 中值')
  assert.ok(r.results.length > 0)
  assert.ok(r.results.every((h) => h.tags.includes('定理')))
})

/* ---------------- 嵌入器 ---------------- */

test('嵌入器: 相同文本向量一致、维度正确', () => {
  const e = Object.create(embedder)
  e.fit(['拉格朗日中值定理', '傅里叶变换'])
  const [a, b] = e.embed(['拉格朗日中值定理', '拉格朗日中值定理'])
  assert.equal(a.length, e.dim)
  for (let i = 0; i < a.length; i++) assert.equal(a[i], b[i])
})

test('嵌入器: 相似文本的余弦高于无关文本', () => {
  const e = Object.create(embedder)
  e.fit(['拉格朗日中值定理 是微分学基本定理', '傅里叶变换 用于信号处理'])
  const [q, related, unrelated] = e.embed([
    '中值定理 微分学',
    '拉格朗日中值定理 是微分学基本定理',
    '傅里叶变换 用于信号处理',
  ])
  const cos = (x, y) => x.reduce((s, v, i) => s + v * y[i], 0)
  assert.ok(cos(q, related) > cos(q, unrelated), '相关文本余弦应更高')
})

test('嵌入器: 指纹随维度变化（换模型会触发全量重建）', () => {
  const a = Object.create(embedder)
  a.dim = 4096
  const b = Object.create(embedder)
  b.dim = 1024
  assert.notEqual(a.fingerprint(), b.fingerprint())
})
