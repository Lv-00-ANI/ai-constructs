/**
 * BM25 关键词通路（纯 JS 实现，无 SQLite 依赖）。
 *
 * 为什么还需要它：
 *   fts5 依赖 node:sqlite（Node >= 22.5）。在没有该模块的环境里，
 *   或想验证「同一契约可有多种实现」时，本后端提供等价能力的替代。
 *   在 kb.config.json 里把 plugins.backends 中的 "fts5" 换成 "bm25" 即可，内核无需改动。
 *
 * 打分：Okapi BM25（k1=1.2, b=0.75），字段加权（标题 3 / 别名 2 / 正文 1）。
 * 中文同样用「字 + 二字组」切分，与离线向量器共享分词语义。
 */
import { finalizeHits, makeHit } from '../src/contracts/types.mjs'
import { docMatchesFilters } from '../src/search/query.mjs'
import { docToPlainFields } from '../src/parser/markdown.mjs'

const K1 = 1.2
const B = 0.75

function tokenize(text) {
  const out = []
  const s = String(text ?? '')
  for (const m of s.matchAll(/[A-Za-z][A-Za-z'-]*|\d+(?:\.\d+)?/g)) {
    const w = m[0].toLowerCase()
    if (w.length >= 2) out.push(w)
  }
  for (const run of s.match(/[\u3400-\u9FFF\uF900-\uFAFF]+/g) ?? []) {
    for (let i = 0; i < run.length; i++) {
      out.push(run[i])
      if (i + 1 < run.length) out.push(run.slice(i, i + 2))
    }
  }
  return out
}

export default {
  name: 'bm25',
  requires: ['docs'],

  index(docs) {
    this.docs = docs
    this.byId = new Map(docs.map((d) => [d.id, d]))
    /** @type {Array<{id:string, tf:Map<string,number>, len:number}>} */
    this.records = []
    const df = new Map()
    let totalLen = 0

    for (const d of docs) {
      const f = docToPlainFields(d)
      // 字段加权：把标题重复若干次，等效于字段加权
      const weighted = [
        f.titleZh, f.titleZh, f.titleZh,
        f.titleEn, f.titleEn, f.titleEn,
        f.aliases, f.aliases,
        f.zh, f.en, f.math,
      ].filter(Boolean).join('\n')
      const tokens = tokenize(weighted)
      const tf = new Map()
      for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1)
      this.records.push({ id: d.id, tf, len: tokens.length })
      totalLen += tokens.length
      for (const t of tf.keys()) df.set(t, (df.get(t) ?? 0) + 1)
    }
    this.df = df
    this.avgLen = this.records.length ? totalLen / this.records.length : 1
    this.n = this.records.length
  },

  stats() {
    return { docs: this.n ?? 0, vocab: this.df?.size ?? 0 }
  },

  search(query) {
    const positives = query.terms.filter((t) => !t.negated && (t.kind === 'text' || t.kind === 'phrase'))
    if (!positives.length) return []
    const qTokens = new Set()
    for (const t of positives) for (const tok of tokenize(t.value)) qTokens.add(tok)
    if (!qTokens.size) return []

    const hits = []
    for (const rec of this.records) {
      let score = 0
      for (const tok of qTokens) {
        const f = rec.tf.get(tok)
        if (!f) continue
        const df = this.df.get(tok) ?? 0
        const idf = Math.log(1 + (this.n - df + 0.5) / (df + 0.5))
        score += idf * ((f * (K1 + 1)) / (f + K1 * (1 - B + (B * rec.len) / this.avgLen)))
      }
      if (score <= 0) continue
      const doc = this.byId.get(rec.id)
      if (!doc || !docMatchesFilters(doc, query.filters)) continue
      hits.push(makeHit(rec.id, score, 0, { bm25: score }))
    }
    return finalizeHits(hits)
  },
}
