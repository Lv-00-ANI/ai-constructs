/**
 * 术语覆盖校验器 —— 「所有词都有专属页面」的执行者（设计定稿 §4，A 档）。
 *
 * A 档规则（whitelist + wikilink）：
 *   1. 双链即建：正文出现的每个 [[X]] 都必须在术语白名单里登记或已有页面。
 *   2. 白名单即覆盖：_meta/terms-whitelist.md 登记的术语必须在文中出现至少一次，
 *      并且至少在某个页面的「关联」处被双链指向（否则它只是个悬空词汇）。
 *   3. 出现即标记：白名单术语在正文中出现时，应伴随双链（[[术语]]）——
 *      这使得「页面上的每个术语都是可点击的专属页面」，也就是你要的「所有东西都有相关信息的关联页面」。
 *
 * B 档（严格全文逐词）预留为独立插件名称：配置里把 validators 加上
 * "term-coverage-strict" 即可启用同一套基础设施的更严校验。此处只实现 A 档。
 */
import { error, warn, info } from './common.mjs'
import { normalizeTerm } from '../parser/loader.mjs'

export default {
  name: 'term-coverage',

  check(kb) {
    const issues = []
    const cfg = kb.config.termCoverage ?? {}
    if (cfg.mode && cfg.mode !== 'whitelist+wikilink') return issues

    const whitelist = kb.whitelist ?? { terms: [], pending: [] }
    const byId = new Map(kb.docs.map((d) => [d.id, d]))

    // 名称集合：已有页面的标题/别名 + 白名单术语
    const knownNames = new Set()
    for (const d of kb.docs) {
      for (const n of [d.titles?.zh, d.titles?.en, ...(d.aliases ?? []), ...(d.abbr ?? [])]) {
        const k = normalizeTerm(n)
        if (k) knownNames.add(k)
      }
    }
    const whitelistNames = new Map() // 归一化名 -> 原始名
    for (const t of whitelist.terms) {
      const k = normalizeTerm(t.name)
      if (k) whitelistNames.set(k, t.name)
      knownNames.add(k)
    }

    // ---- 1. 双链目标覆盖 ----
    const linkedTargets = new Set()
    for (const doc of kb.docs) {
      for (const ref of doc.refs ?? []) {
        linkedTargets.add(normalizeTerm(ref.target))
      }
    }

    // ---- 2. 页面里「出现但没链接」的白名单术语 ----
    if (cfg.enforceWikilinks !== false) {
      for (const doc of kb.docs) {
        const bodyText = collectBodyText(doc)
        if (!bodyText) continue
        const unlinked = []
        for (const [norm, original] of whitelistNames) {
          if (!bodyText.includes(norm) && !bodyText.includes(original)) continue
          // 该页自身就是这个术语的页面时跳过
          const selfNames = [doc.titles?.zh, doc.titles?.en, ...(doc.aliases ?? [])].map(normalizeTerm)
          if (selfNames.includes(norm)) continue
          // 已经链接了就不再提示
          const alreadyLinked = (doc.refs ?? []).some((r) => normalizeTerm(r.target) === norm)
          if (alreadyLinked) continue
          unlinked.push(original)
        }
        // 长页面与高密度页面放宽：
        //   §「每页长度不设上限」与「术语全覆盖」在长文上不可共存——
        //   一篇两万字的项目介绍会提到几十个白名单术语，逐一提链会让正文不可读。
        //   故改用「密度阈值」：少量遗漏不报，占比过高才提示。
        const bodyLen = (bodyText.match(/[\u3400-\u9FFF]/g) ?? []).length
        const LONG_PAGE = 5000            // 汉字长度阈值
        const ABS_GRACE = 5               // 绝对豁免条数
        const DENSITY_LIMIT = 0.3         // 未链接占比上限

        // 长页面：只保证双链目标存在（由 links 校验器负责），不再统计 term/unlinked
        if (bodyLen > LONG_PAGE) continue

        const density = unlinked.length / Math.max(1, whitelistNames.size)
        if (unlinked.length > ABS_GRACE && density > DENSITY_LIMIT) {
          issues.push(warn(
            doc.path, firstBodyLine(doc), 'term/unlinked',
            `${unlinked.length} 个白名单术语在正文出现但未加双链（占白名单 ${Math.round(density * 100)}%）: ${unlinked.slice(0, 8).join('、')}${unlinked.length > 8 ? ' 等' : ''}`,
            '把首次出现处写成 [[术语名]]，使其成为可点击的专属页面入口；若该页正文很长且已超出阈值，可酌情忽略',
          ))
        }
      }
    }

    // ---- 3. 白名单术语必须有落点（页面存在或被链接） ----
    for (const [norm, original] of whitelistNames) {
      const hasPage = kb.docs.some((d) =>
        [d.titles?.zh, d.titles?.en, ...(d.aliases ?? [])].map(normalizeTerm).includes(norm),
      )
      const isLinked = linkedTargets.has(norm)
      if (hasPage) continue
      if (isLinked) {
        issues.push(warn(
          `content/_meta/terms-whitelist.md`, 1, 'term/no-page',
          `术语「${original}」已被引用但还没有专属页面`,
          '运行 kb stub "<术语>" 生成占位页，或移除白名单登记',
        ))
      } else {
        issues.push(info(
          'content/_meta/terms-whitelist.md', 1, 'term/unused',
          `白名单术语「${original}」既没有页面也没有被引用`,
          '这是未来要写的词条；写完后无需改动此处',
        ))
      }
    }

    // ---- 4. 白名单里登记的「待建」不应同时存在 ----
    for (const p of whitelist.pending ?? []) {
      const norm = normalizeTerm(p)
      const hasPage = kb.docs.some((d) =>
        [d.titles?.zh, d.titles?.en, ...(d.aliases ?? [])].map(normalizeTerm).includes(norm),
      )
      if (hasPage) {
        issues.push(info(
          'content/_meta/terms-whitelist.md', 1, 'term/pending-stale',
          `待建清单里的「${p}」已经有页面了，可以从 pending 中移除`,
        ))
      }
    }

    return issues
  },
}

function collectBodyText(doc) {
  const parts = [doc.sections?.zh, doc.sections?.en].filter(Boolean)
  if (!parts.length) return ''
  // 去掉 Markdown 标记，便于术语查找
  return parts.join('\n').replace(/[*_`>#]/g, '')
}

function firstBodyLine(doc) {
  return doc.sectionRanges?.zh?.start ?? 1
}
