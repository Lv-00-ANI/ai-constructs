/**
 * RRF（Reciprocal Rank Fusion）融合器。
 *
 * 为什么用 RRF 而不是加权分数相加：
 *   四路召回的分数量纲完全不同（bm25 是负值、余弦在 0~1、词条是整数权重），
 *   直接相加需要反复调归一化，且新增通路就得重调。RRF 只依赖排名：
 *     score(d) = Σ_i  w_i / (k + rank_i(d))  ×  一致性加成
 *   新增或删除通路不需要改动其他通路的参数，这是「可插拔」的关键保证。
 *
 * 一致性加成：同一结果被越多独立通路同时召回，越可能是真正相关。
 *   纯 RRF 会出现「1 路第 1 名」与「4 路各第 15 名」同分的退化情形，
 *   加成把「多路共识」这一信号显式表达出来。
 *
 * 同时保留每路原始分数与贡献值，用于解释「为什么这条排第一」。
 */
import { makeHit } from '../src/contracts/types.mjs'

export default {
  name: 'rrf',

  /**
   * @param {Array<{backend:string, weight:number, hits:Array}>} lists
   * @param {{k?:number, topK?:number, agreementBonus?:number}} opts
   */
  fuse(lists, opts = {}) {
    const k = opts.k ?? 60
    const topK = opts.topK ?? 20
    const agreementBonus = opts.agreementBonus ?? 0.15
    /** @type {Map<string, {base:number, routeCount:number, routes:object}>} */
    const acc = new Map()

    for (const list of lists) {
      if (!list || !list.hits?.length) continue
      list.hits.forEach((hit, idx) => {
        const rank = hit.rank ?? idx + 1
        const contribution = list.weight / (k + rank)
        const cur = acc.get(hit.id) ?? { base: 0, routeCount: 0, routes: {} }
        cur.base += contribution
        cur.routeCount += 1
        cur.routes[list.backend] = {
          rank,
          raw: hit.score,
          contribution,
          detail: hit.detail ?? null,
        }
        acc.set(hit.id, cur)
      })
    }

    const out = []
    for (const [id, v] of acc) {
      const bonus = v.routeCount > 1 ? 1 + agreementBonus * (1 - 1 / v.routeCount) : 1
      out.push({
        ...makeHit(id, v.base * bonus, 0),
        baseScore: v.base,
        routes: v.routes,
        matchedBy: Object.keys(v.routes),
      })
    }
    out.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    out.forEach((h, i) => { h.rank = i + 1 })
    return out.slice(0, topK)
  },
}
