/**
 * 严格术语校验器（B 档，预留）。
 *
 * 设计定稿要求「先 A 后续有意义了再 B」。A 档（term-coverage）已启用；
 * 本插件是 B 档的同一契约实现，默认**不在** kb.config.json 的 validators 里，
 * 启用方式：在 kb.config.json 的 plugins.validators 里加入 "term-coverage-strict"。
 *
 * B 档比 A 档多做的检查：
 *   正文中每一个「实词」（去掉停用词后的连续中文串与英文词）都必须
 *   要么是已有页面的名称/别名，要么被 [[双链]] 覆盖。
 *   这会把「所有词都有专属页面」执行到全文粒度，
 *   代价是词条数量会显著膨胀 —— 因此默认关闭。
 *
 * 实现上复用 A 档的名称集合，只在判定粒度上更细。
 */
import { error, info } from './common.mjs'
import { normalizeTerm } from '../parser/loader.mjs'

const STOP_ZH = new Set(['的', '了', '和', '与', '及', '或', '在', '是', '为', '对', '上', '下', '中', '这', '那', '其', '之', '也', '而', '等', '则', '即', '故', '且', '若', '当', '使', '得', '则', '由', '从', '到', '以', '并'])
const STOP_EN = new Set(['the', 'a', 'an', 'of', 'to', 'and', 'or', 'in', 'on', 'for', 'is', 'are', 'be', 'by', 'with', 'as', 'that', 'this', 'it', 'we', 'can', 'if', 'then', 'there', 'exists', 'let', 'such'])

export default {
  name: 'term-coverage-strict',

  check(kb) {
    const issues = []

    // 已覆盖名称集合
    const known = new Set()
    for (const d of kb.docs) {
      for (const n of [d.titles?.zh, d.titles?.en, ...(d.aliases ?? []), ...(d.abbr ?? [])]) {
        const k = normalizeTerm(n)
        if (k) known.add(k)
      }
    }
    for (const t of kb.whitelist?.terms ?? []) known.add(normalizeTerm(t.name))

    for (const doc of kb.docs) {
      const linked = new Set((doc.refs ?? []).map((r) => normalizeTerm(r.target)))
      const selfNames = new Set(
        [doc.titles?.zh, doc.titles?.en, ...(doc.aliases ?? [])].map(normalizeTerm),
      )
      const body = [doc.sections?.zh, doc.sections?.en].filter(Boolean).join('\n')
      if (!body) continue

      // 中文连续串（2~8 字）与英文词
      const tokens = new Set()
      for (const m of body.matchAll(/[\u3400-\u9FFF]{2,8}/g)) tokens.add(m[0])
      for (const m of body.matchAll(/[A-Za-z][A-Za-z-]{2,30}/g)) tokens.add(m[0].toLowerCase())

      const uncovered = []
      for (const tok of tokens) {
        const k = normalizeTerm(tok)
        if (!k || STOP_ZH.has(k) || STOP_EN.has(k)) continue
        if (known.has(k) || linked.has(k) || selfNames.has(k)) continue
        uncovered.push(tok)
      }
      if (uncovered.length) {
        issues.push(error(
          doc.path, 1, 'term/strict-uncovered',
          `${uncovered.length} 个词没有专属页面或双链: ${uncovered.slice(0, 12).join('、')}${uncovered.length > 12 ? ' 等' : ''}`,
          '严格模式下要求全文每个实词都有落点；用 kb stub 批量生成，或改为 [[双链]] 后创建对应页',
        ))
      }
    }

    if (!issues.length) {
      issues.push(info('(全局)', 1, 'term/strict-ok', '严格术语校验通过：所有实词均有落点'))
    }
    return issues
  },
}
