/**
 * 关系图通路（graph backend）：基于 [[双链]] 的出入度加权召回。
 *
 * 作用：用户搜「傅里叶」时，即使「卷积定理」页正文没写「傅里叶」两个字，
 * 只要它与「傅里叶变换」双向关联，也能被召回 —— 这是纯文本检索做不到的。
 *
 * 召回规则：
 *   - 直接命中种子（由 query 的文本在标题/别名/正文上做一次轻量匹配得到）
 *   - 1 跳邻居得分 = seedScore × hopDecay
 *   - 2 跳邻居得分 = seedScore × hopDecay²
 *   - 出入度加成：被很多页引用的条目（hub）略微加权
 */
import { finalizeHits, makeHit } from '../src/contracts/types.mjs'
import { docMatchesFilters } from '../src/search/query.mjs'
import { normalizeTerm } from '../src/parser/loader.mjs'

export default {
  name: 'graph',
  requires: ['docs'],

  index(docs, ctx = {}) {
    this.docs = docs
    this.byId = new Map(docs.map((d) => [d.id, d]))
    this.hopDecay = ctx.search?.backends?.graph?.hopDecay ?? 0.5

    // 名称 -> id，用于把 [[标题]] 解析为页面
    this.nameToId = new Map()
    this.out = new Map() // id -> Set<id>
    this.in = new Map() // id -> Set<id>

    const put = (name, id) => {
      const k = normalizeTerm(name)
      if (!k) return
      if (!this.nameToId.has(k)) this.nameToId.set(k, id)
    }
    for (const d of docs) {
      put(d.titles?.zh, d.id)
      put(d.titles?.en, d.id)
      for (const a of d.aliases ?? []) put(a, d.id)
      put(d.fileName?.replace(/\.md$/i, ''), d.id)
      this.out.set(d.id, new Set())
      this.in.set(d.id, new Set())
    }

    // 解析引用，支持「按标题」「按路径」「按文件名」
    for (const d of docs) {
      for (const ref of d.refs ?? []) {
        const target = resolveRef(ref.target, this.nameToId, this.byId, d)
        if (!target || target === d.id) continue
        this.out.get(d.id)?.add(target)
        if (this.in.has(target)) this.in.get(target).add(d.id)
      }
    }
  },

  stats() {
    let edges = 0
    for (const s of this.out.values()) edges += s.size
    const dangling = []
    for (const d of this.docs) {
      for (const ref of d.refs ?? []) {
        if (!resolveRef(ref.target, this.nameToId, this.byId, d)) dangling.push({ from: d.id, target: ref.target })
      }
    }
    return { docs: this.docs?.length ?? 0, edges, dangling: dangling.length }
  },

  /** 供渲染器与校验器复用的边集。 */
  edges() {
    const list = []
    for (const [from, set] of this.out ?? []) {
      for (const to of set) list.push({ from, to })
    }
    return list
  },

  search(query) {
    const text = query.freeText
    if (!text) return []

    // 种子：标题/别名/标签直接包含查询词的页面
    const q = normalizeTerm(text)
    const seeds = []
    for (const d of this.docs) {
      const names = [d.titles?.zh, d.titles?.en, ...(d.aliases ?? []), ...(d.tags ?? [])]
        .filter(Boolean)
        .map((x) => normalizeTerm(x))
      if (names.some((n) => n.includes(q) || q.includes(n))) seeds.push(d.id)
    }
    if (seeds.length === 0) return []

    /** @type {Map<string, {score:number, hop:number, via:string}>} */
    const acc = new Map()
    for (const id of seeds) acc.set(id, { score: 1, hop: 0, via: 'seed' })

    const seedScore = 1 / Math.max(seeds.length, 1)
    for (const seed of seeds) {
      // 1 跳
      const outN = this.out.get(seed) ?? new Set()
      const inN = this.in.get(seed) ?? new Set()
      for (const nb of new Set([...outN, ...inN])) {
        const curv = acc.get(nb)
        const s = seedScore * this.hopDecay
        if (!curv || curv.score < s) acc.set(nb, { score: s, hop: 1, via: seed })
      }
      // 2 跳
      for (const n1 of new Set([...outN, ...inN])) {
        for (const nb of new Set([...(this.out.get(n1) ?? []), ...(this.in.get(n1) ?? [])])) {
          if (acc.has(nb)) continue
          const s = seedScore * this.hopDecay * this.hopDecay
          acc.set(nb, { score: s, hop: 2, via: n1 })
        }
      }
    }

    const out = []
    for (const [id, v] of acc) {
      const doc = this.byId.get(id)
      if (!doc) continue
      if (!docMatchesFilters(doc, query.filters)) continue
      // hub 加成：入度越高，说明它越是被反复引用的基础概念
      const indeg = this.in.get(id)?.size ?? 0
      const hubBonus = 1 + Math.log1p(indeg) * 0.1
      out.push(makeHit(id, v.score * hubBonus, 0, { hop: v.hop, via: v.via, indeg }))
    }
    return finalizeHits(out)
  },
}

/** 引用目标解析：先按名称，再按路径，最后按文件名。 */
export function resolveRef(target, nameToId, byId, fromDoc) {
  const t = String(target ?? '').trim()
  if (!t) return null
  // 相对路径：[[./foo]] 或 [[../math/foo]]
  if (t.startsWith('.')) {
    const base = fromDoc?.dir ? fromDoc.dir.split('/') : []
    for (const part of t.split('/')) {
      if (part === '.' || part === '') continue
      if (part === '..') base.pop()
      else base.push(part)
    }
    const id = base.join('/')
    if (byId?.has(id)) return id
  }
  const direct = nameToId.get(normalizeTerm(t))
  if (direct) return direct
  if (byId?.has(t)) return t
  // 按文件名匹配（同名文件跨目录时取第一个）
  const key = normalizeTerm(t.split('/').pop())
  for (const [id] of byId ?? []) {
    const fn = normalizeTerm(id.split('/').pop())
    if (fn === key) return id
  }
  return null
}
