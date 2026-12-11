/**
 * 双语对齐校验器。
 *
 * 本知识库是双语单文件结构（设计定稿 §2），核心风险是「翻译漂移」：
 * 中文节新增了「推广」一段，英文节忘了同步，久了英文页就变成残篇。
 *
 * 校验策略（不是逐字翻译检查，而是结构同构检查）：
 *   1. 两个语言节都必须存在（可配置 requireBoth）
 *   2. 两侧的结构键数量必须一致（#标题 / **加粗键** 各算一个键位）
 *   3. 数量不一致时报出缺失位置，并给出两侧键位清单
 * 结构同构可覆盖 90% 的漂移场景，又不会强求两种语言等长。
 */
import { error, warn } from './common.mjs'
import { structureCounts } from '../parser/markdown.mjs'

export default {
  name: 'bilingual',

  check(kb) {
    const issues = []
    const requireBoth = kb.config.i18n?.requireBoth !== false
    const labels = kb.config.i18n?.sections ?? { zh: '中文', en: 'English' }

    for (const doc of kb.docs) {
      // 按页面类型分级：
      //   note    —— 只写一种语言即可，两语都写时才校验对齐
      //   project —— 中文必填，英文可选；有英文时仍校验结构同构
      //   其余（term / design 等）—— 双语强制，结构同构
      const lenient = doc.type === 'note'
      const enOptional = doc.type === 'project'
      const langs = Object.keys(doc.sections ?? {})
      const zh = doc.sections?.zh
      const en = doc.sections?.en

      if (!zh) {
        const sev = requireBoth && !lenient ? error : warn
        issues.push(sev(doc.path, 1, 'i18n/missing-zh', `缺少「## ${labels.zh}」分节`, `请补上 ## ${labels.zh} 分节`))
      }
      if (!en) {
        const sev = requireBoth && !lenient && !enOptional ? error : warn
        const hint = enOptional
          ? `项目介绍页允许仅中文；若补写 ## ${labels.en}，将按结构同构校验`
          : `请补上 ## ${labels.en} 分节`
        issues.push(sev(doc.path, 1, 'i18n/missing-en', `缺少「## ${labels.en}」分节`, hint))
      }

      // 出现未知语言分节（例如写 ## English 却配成 ## 英文）
      for (const l of langs) {
        if (!(l in labels)) {
          issues.push(warn(doc.path, 1, 'i18n/unknown-section', `未知语言分节 "${l}"`, `已配置语言: ${Object.keys(labels).join(', ')}`))
        }
      }

      if (!zh || !en) continue

      const keysZh = doc.structure?.zh ?? []
      const keysEn = doc.structure?.en ?? []
      const cZh = structureCounts(keysZh)
      const cEn = structureCounts(keysEn)

      if (cZh.keyed !== cEn.keyed) {
        issues.push(error(
          doc.path, doc.sectionRanges?.en?.start ?? 1, 'i18n/structure-mismatch',
          `双语结构不对齐：中文 ${cZh.keyed} 个键位，英文 ${cEn.keyed} 个键位`,
          `中文键位: [${keysZh.filter((k) => k.kind !== 'list-item').map((k) => k.key).join(' | ')}]  ` +
            `英文键位: [${keysEn.filter((k) => k.kind !== 'list-item').map((k) => k.key).join(' | ')}]`,
        ))
      }

      // 列表项数量也必须一致：常见漂移是中文列了三条性质，英文只写两条
      if (cZh.items !== cEn.items) {
        issues.push(error(
          doc.path, doc.sectionRanges?.en?.start ?? 1, 'i18n/list-mismatch',
          `双语列表项数量不一致：中文 ${cZh.items} 条，英文 ${cEn.items} 条`,
          '两侧列表条目应一一对应；若英文侧有意合并，请同时精简中文侧',
        ))
      }

      // 语言分节顺序：中文应在英文之前（便于阅读，不是硬性约束）
      const order = langs.indexOf('zh') > -1 && langs.indexOf('en') > -1 && langs.indexOf('zh') > langs.indexOf('en')
      if (order) {
        issues.push(warn(doc.path, 1, 'i18n/order', '「## English」出现在「## 中文」之前，约定为先中文后英文'))
      }

      // 长度失衡提示：一侧明显过短说明可能只写了一半
      const lenZh = (zh.match(/[\u3400-\u9FFF]/g) ?? []).length
      const lenEn = (en.match(/[A-Za-z]+/g) ?? []).length
      const ratio = (lenZh || 1) / (lenEn || 1)
      // 项目页允许中文详写、英文摘要，阈值放宽到 20:1
      const skewLimit = enOptional ? 20 : 6
      if (lenEn > 0 && lenZh > 0 && (ratio > skewLimit || ratio < 1 / skewLimit)) {
        issues.push(warn(
          doc.path, doc.sectionRanges?.en?.start ?? 1, 'i18n/length-skew',
          `双语篇幅显著失衡：中文约 ${lenZh} 字，英文约 ${lenEn} 词`,
          '若一侧是有意精简的摘要，可忽略；否则常见于翻译遗漏',
        ))
      }
    }
    return issues
  },
}
