/**
 * 链接校验器：[[wikilink]] 的完整性与图结构健康度。
 *
 * 检查项：
 *   1. 断链：[[X]] 找不到目标页面 —— error（这是最破坏「所有词都有页面」目标的错误）
 *   2. 锚点：[[X#标题]] 的锚点不存在 —— warn
 *   3. 孤页：没有任何入链的页面 —— warn（新页常见，但久未连线说明知识未成网）
 *   4. 自我链接：[[本页标题]] —— warn
 *
 * 目标解析复用 graph 后端的 resolveRef，保证「校验认为存在的链接」
 * 与「图检索能走通的边」是同一个定义。
 */
import { error, warn } from './common.mjs'
import { resolveRef } from '../../plugins/graph.mjs'
import { normalizeTerm } from '../parser/loader.mjs'

export default {
  name: 'links',

  check(kb) {
    const issues = []
    const byId = new Map(kb.docs.map((d) => [d.id, d]))
    const nameToId = new Map()
    const put = (name, id) => {
      const k = normalizeTerm(name)
      if (k && !nameToId.has(k)) nameToId.set(k, id)
    }
    for (const d of kb.docs) {
      put(d.titles?.zh, d.id)
      put(d.titles?.en, d.id)
      for (const a of d.aliases ?? []) put(a, d.id)
      put(d.fileName?.replace(/\.md$/i, ''), d.id)
    }

    const inbound = new Map(kb.docs.map((d) => [d.id, 0]))

    for (const doc of kb.docs) {
      for (const ref of doc.refs ?? []) {
        const targetId = resolveRef(ref.target, nameToId, byId, doc)
        if (!targetId) {
          const known = knownStubTargets(kb)
          if (known.has(ref.target)) continue // 允许登记为「待建词条」
          issues.push(error(
            doc.path, ref.line, 'link/broken',
            `双链目标不存在：[[${ref.target}]]`,
            '请创建该词条页，或用 kb stub 生成占位页；若刻意留待后续，请登记到 _meta/terms-whitelist.md 的待建清单',
          ))
          continue
        }
        if (targetId === doc.id) {
          issues.push(warn(doc.path, ref.line, 'link/self', `自我链接：[[${ref.target}]]`))
          continue
        }
        inbound.set(targetId, (inbound.get(targetId) ?? 0) + 1)

        // 锚点校验
        if (ref.anchor) {
          const target = byId.get(targetId)
          const heads = headingsOf(target)
          if (!heads.has(normalizeTerm(ref.anchor))) {
            issues.push(warn(
              doc.path, ref.line, 'link/anchor',
              `锚点不存在：[[${ref.target}#${ref.anchor}]]`,
              `目标页面现有标题: [${[...heads.keys()].slice(0, 8).join(' | ')}]`,
            ))
          }
        }
      }
    }

    // 孤页
    for (const doc of kb.docs) {
      if (doc.type === 'index' || doc.type === 'category') continue
      if ((inbound.get(doc.id) ?? 0) === 0) {
        issues.push(warn(doc.path, 1, 'link/orphan', '孤页：没有任何其他页面链接到本页', '请从相关页面添加 [[链接]]，否则该词条无法被图检索发现'))
      }
    }

    return issues
  },
}

function headingsOf(doc) {
  const set = new Set()
  for (const text of Object.values(doc?.sections ?? {})) {
    for (const m of String(text).matchAll(/^#{1,6}\s+(.+?)\s*#*$/gm)) set.add(normalizeTerm(m[1]))
    for (const m of String(text).matchAll(/^\*\*(.+?)\*\*/gm)) set.add(normalizeTerm(m[1]))
  }
  return set
}

/** 白名单里登记的「待建」目标不算断链。 */
function knownStubTargets(kb) {
  const set = new Set()
  for (const w of kb.whitelist?.pending ?? []) set.add(w)
  return set
}
