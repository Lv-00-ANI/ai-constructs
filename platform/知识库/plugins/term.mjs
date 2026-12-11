/**
 * 词条通路（term backend）：标题 / 别名 / 缩写 / 文件名的精确与近精确匹配。
 *
 * 设计要点：
 *   - 判定顺序：精确命中 > 归一化命中 > 前缀命中 > 子串命中 > 编辑距离（模糊 ~）
 *   - 中文不分词歧义大，故子串匹配在中文上是主要手段；
 *   - 匹配结果带 field 信息，用于展示「命中在哪个字段」，便于解释排序。
 */
import { normalizeTerm, buildAliasIndex } from '../src/parser/loader.mjs'
import { finalizeHits, makeHit } from '../src/contracts/types.mjs'
import { docMatchesFilters } from '../src/search/query.mjs'

export default {
  name: 'term',
  requires: ['docs'],

  index(docs) {
    this.docs = docs
    this.byId = new Map(docs.map((d) => [d.id, d]))
    this.aliases = buildAliasIndex(docs)
    // 归一化后的标题/别名列表，供子串与模糊匹配
    this.entries = []
    for (const d of docs) {
      const keys = [
        { text: d.titles?.zh, field: 'title.zh', weight: 3 },
        { text: d.titles?.en, field: 'title.en', weight: 3 },
        ...(d.aliases ?? []).map((a) => ({ text: a, field: 'alias', weight: 2 })),
        ...(d.abbr ?? []).map((a) => ({ text: a, field: 'abbr', weight: 2 })),
        { text: d.fileName?.replace(/\.md$/i, ''), field: 'filename', weight: 1.5 },
        ...(d.tags ?? []).map((t) => ({ text: t, field: 'tag', weight: 1 })),
      ].filter((k) => k.text)
      for (const k of keys) {
        this.entries.push({ id: d.id, field: k.field, weight: k.weight, norm: normalizeTerm(k.text), text: k.text })
      }
    }
  },

  stats() {
    return { entries: this.entries?.length ?? 0, docs: this.docs?.length ?? 0 }
  },

  search(query) {
    const positives = query.terms.filter((t) => !t.negated && t.kind !== 'field')
    const negatives = query.terms.filter((t) => t.negated)

    if (positives.length === 0) {
      // 只有字段过滤：返回全部符合字段条件的页面，按标题排序
      const out = []
      for (const d of this.docs) {
        if (!docMatchesFilters(d, query.filters)) continue
        out.push(makeHit(d.id, 1, 0, { field: 'filter' }))
      }
      return finalizeHits(out)
    }

    /** @type {Map<string, {score:number, fields:Set<string>}>} */
    const acc = new Map()
    const bump = (id, score, field) => {
      const cur = acc.get(id) ?? { score: 0, fields: new Set() }
      cur.score += score
      cur.fields.add(field)
      acc.set(id, cur)
    }

    for (const t of positives) {
      const q = normalizeTerm(t.value)
      if (!q) continue
      // 1) 精确命中
      const exact = this.aliases.get(q)
      if (exact) bump(exact.id, 10 * t.value.length ** 0, exact.field + (t.fuzzy ? '.fuzzy' : ''))
      // 2) 前缀 / 子串 / 模糊
      for (const e of this.entries) {
        let s = 0
        if (e.norm === q) s = 6
        else if (e.norm.startsWith(q) && q.length >= 2) s = 4
        else if (t.fuzzy && e.norm.includes(q)) s = 3
        else if (!t.fuzzy && e.norm.includes(q) && q.length >= 2) s = 2
        else if (t.fuzzy && q.length >= 2 && levenshtein(q, e.norm) <= Math.max(1, Math.floor(q.length / 4))) s = 1.5
        if (s > 0) bump(e.id, s * e.weight, e.field)
      }
    }

    const out = []
    for (const [id, v] of acc) {
      const doc = this.byId.get(id)
      if (!doc) continue
      if (!docMatchesFilters(doc, query.filters)) continue
      // 负向条件：命中否定词直接排除
      if (negatives.length) {
        const blob = [doc.titles?.zh, doc.titles?.en, ...(doc.aliases ?? [])].join(' ').toLowerCase()
        if (negatives.some((n) => blob.includes(String(n.value).toLowerCase()))) continue
      }
      out.push(makeHit(id, v.score, 0, { fields: [...v.fields] }))
    }
    return finalizeHits(out)
  },
}

/** 经典编辑距离（仅用于短词模糊匹配）。 */
export function levenshtein(a, b) {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  let prev = new Array(b.length + 1)
  let cur = new Array(b.length + 1)
  for (let j = 0; j <= b.length; j++) prev[j] = j
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
    }
    ;[prev, cur] = [cur, prev]
  }
  return prev[b.length]
}
