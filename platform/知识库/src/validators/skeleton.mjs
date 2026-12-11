/**
 * 骨架校验器：按页面类型检查推荐段落。
 *
 * 与 bilingual 校验器的分工：
 *   bilingual —— 检查「两侧结构是否同构」
 *   skeleton  —— 检查「该类型该有的段落在不在」
 * 两者互补：同构可能两边都缺同一段，skeleton 补上这个洞。
 *
 * 依据：CONTRACT.md 第 4 章
 *
 * 「骨架」本身也是可注册的（DESIGN-EXTRACTION.md §6.3.2）：
 *   - 骨架定义在 kb.config.json 的 skeletons 段
 *   - 类型通过 model.types.<type>.skeleton 声明用哪一套
 *   - 新增一套骨架或让某个类型换用另一套，都不需要改本文件
 *
 * 级别约定（2026-11 调整）：
 *   骨架是**推荐模板**，不是合规门槛。
 *   一篇好页面可能用了完全不同的组织方式——强行五段只会逼出「凑段落」的灌水。
 *   故：缺段 → info（提示，不阻塞构建）。
 *   仅「正文最小字数」保留 warn，因为那是内容量问题，不是结构问题。
 *
 * 导语（lead）检查在 schema 校验器里，且为 error —— 那是真正的硬要求。
 */
import { warn, info } from './common.mjs'

/** 从配置里取出「类型 → 骨架」的绑定关系。 */
export function skeletonFor(config, type) {
  const def = config?.model?.types?.[type]
  const key = def?.skeleton
  if (!key) return null
  const sk = config?.skeletons?.[key]
  if (!sk) return null
  return {
    key,
    label: def?.label ?? type,
    required: Array.isArray(sk.required) ? sk.required : [],
    minCjk: Number(sk.minCjk ?? 0),
  }
}

export default {
  name: 'skeleton',

  check(kb) {
    const issues = []

    for (const doc of kb.docs) {
      const sk = skeletonFor(kb.config, doc.type)
      if (!sk || !sk.required.length) continue

      const zhKeys = doc.structure?.zh ?? []
      const enKeys = doc.structure?.en ?? []
      const zhHas = new Set(zhKeys.filter((k) => k.kind !== 'list-item').map((k) => k.key))
      const enHas = new Set(enKeys.filter((k) => k.kind !== 'list-item').map((k) => k.key))

      const missZh = sk.required.filter(([zh]) => !zhHas.has(zh)).map(([zh]) => zh)
      if (missZh.length) {
        issues.push(info(
          doc.path, 1, 'skeleton/missing-zh',
          `${sk.label}页未采用推荐骨架（${sk.key}），缺少: ${missZh.join('、')}`,
          `推荐包含: ${sk.required.map(([zh]) => `**${zh}**`).join(' / ')}；若你用了更合适的组织方式，可忽略此提示`,
        ))
      }

      // 英文节存在时同样检查（不存在由 bilingual 负责报）
      if (doc.sections?.en) {
        const missEn = sk.required.filter(([, en]) => !enHas.has(en)).map(([, en]) => en)
        if (missEn.length) {
          issues.push(info(
            doc.path, doc.sectionRanges?.en?.start ?? 1, 'skeleton/missing-en',
            `${sk.label}页英文节未采用推荐骨架（${sk.key}），缺少: ${missEn.join('、')}`,
            `Recommended: ${sk.required.map(([, en]) => `**${en}**`).join(' / ')}`,
          ))
        }
      }

      // 正文最小字数（由骨架定义声明，缺省不检查）
      if (sk.minCjk > 0) {
        const zhBody = doc.sections?.zh ?? doc.body ?? ''
        const cn = (zhBody.match(/[\u3400-\u9FFF]/g) ?? []).length
        if (cn < sk.minCjk) {
          issues.push(warn(
            doc.path, 1, 'skeleton/too-short',
            `${sk.label}页中文正文仅 ${cn} 字，低于下限 ${sk.minCjk} 字`,
            '过短通常意味着还没读透；这类页面应当说清它是什么、解决什么问题、机制、优秀之处与局限',
          ))
        }
      }
    }
    return issues
  },
}

/** 供 kb model list 等命令使用的骨架清单。 */
export function listSkeletons(config) {
  const out = []
  for (const [key, sk] of Object.entries(config?.skeletons ?? {})) {
    out.push({
      key,
      label: sk.label ?? key,
      required: sk.required ?? [],
      minCjk: Number(sk.minCjk ?? 0),
      usedBy: Object.entries(config?.model?.types ?? {})
        .filter(([, def]) => def?.skeleton === key)
        .map(([name]) => name),
    })
  }
  return out
}
