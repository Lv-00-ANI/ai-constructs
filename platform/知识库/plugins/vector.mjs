/**
 * 向量通路（vector backend）：离线向量 + 余弦相似度。
 *
 * 文档向量 = 标题(双语) + 别名 + 正文向量 的加权和。
 * 把「标题/别名」单独加权的原因：术语页的价值密度集中在标题与定义，
 * 正文里大量出现的是关联词，若不加权会让检索偏离主题。
 */
import { finalizeHits, makeHit } from '../src/contracts/types.mjs'
import { docMatchesFilters } from '../src/search/query.mjs'
import { docToPlainFields } from '../src/parser/markdown.mjs'

export default {
  name: 'vector',
  requires: ['docs', 'embedder'],

  async index(docs, ctx = {}) {
    const embedder = ctx.embedder
    if (!embedder) throw new Error('vector backend 需要 embedder')
    this.docs = docs
    this.byId = new Map(docs.map((d) => [d.id, d]))
    this.embedder = embedder
    this.minSimilarity = ctx.search?.backends?.vector?.minSimilarity ?? 0.05

    const fields = ctx.config?.vector?.fields ?? ['title', 'aliases', 'body']
    // 1) 先统计 IDF：用「文档的可检索全文」作为统计语料
    const corpora = docs.map((d) => {
      const f = docToPlainFields(d)
      return buildIndexText(d, f, fields)
    })
    embedder.fit(corpora)

    // 2) 向量化：正文与头部拆开加权
    const bodyTexts = docs.map((d) => {
      const f = docToPlainFields(d)
      return fields.includes('body') ? [f.zh, f.en, f.math].filter(Boolean).join('\n') : ''
    })
    const headTexts = docs.map((d) => {
      const f = docToPlainFields(d)
      const parts = []
      if (fields.includes('title')) parts.push(f.titleZh, f.titleEn)
      if (fields.includes('aliases')) parts.push(f.aliases)
      return parts.filter(Boolean).join(' ')
    })

    const bodyVecs = embedder.embed(bodyTexts)
    const headVecs = embedder.embed(headTexts)

    this.vectors = docs.map((d, i) => {
      const dim = embedder.dim
      const v = new Float32Array(dim)
      const HEAD = 2.0
      for (let k = 0; k < dim; k++) v[k] = bodyVecs[i][k] + HEAD * headVecs[i][k]
      let norm = 0
      for (let k = 0; k < dim; k++) norm += v[k] * v[k]
      norm = Math.sqrt(norm)
      if (norm > 0) for (let k = 0; k < dim; k++) v[k] /= norm
      return { id: d.id, v }
    })
    this.fingerprint = embedder.fingerprint()
  },

  stats() {
    return { docs: this.vectors?.length ?? 0, dim: this.embedder?.dim ?? 0, fingerprint: this.fingerprint }
  },

  search(query) {
    // 纯字段查询（如 tag:检索）没有自由文本，此时用字段值本身构造查询向量，
    // 让「按标签找主题相近的页面」也能走向量通路，而不是整路沉默。
    const text = query.freeText || buildFallbackText(query)
    if (!text || !this.vectors?.length) return []
    // 查询向量需要与文档向量在同一 IDF 空间：embed 时 IDF 已固定
    const [qv] = this.embedder.embed([text])
    const hits = []
    for (const { id, v } of this.vectors) {
      let dot = 0
      for (let k = 0; k < qv.length; k++) dot += qv[k] * v[k]
      if (dot < this.minSimilarity) continue
      const doc = this.byId.get(id)
      if (!doc) continue
      if (!docMatchesFilters(doc, query.filters)) continue
      hits.push(makeHit(id, dot, 0, { cosine: dot }))
    }
    return finalizeHits(hits)
  },
}

function buildIndexText(doc, f, fields) {
  const parts = []
  if (fields.includes('title')) parts.push(f.titleZh, f.titleEn)
  if (fields.includes('aliases')) parts.push(f.aliases)
  if (fields.includes('body')) parts.push(f.zh, f.en, f.math)
  parts.push(...(doc.tags ?? []))
  return parts.filter(Boolean).join('\n')
}

/** 无自由文本时，用检索式里的字段值拼出查询文本（tag/cat/alias/title）。 */
export function buildFallbackText(query) {
  const vals = []
  for (const t of query.terms ?? []) {
    if (t.negated) continue
    if (t.kind === 'field' && ['tag', 'cat', 'alias', 'title'].includes(t.field)) vals.push(t.value)
  }
  return vals.join(' ').trim()
}
