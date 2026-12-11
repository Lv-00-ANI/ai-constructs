/**
 * schema 校验器：frontmatter 的结构完整性。
 *
 * 字段契约（写入 CONTRACT.md 的机器可执行版本）：
 *   必填  type, titles.zh, titles.en, updated
 *   选填  id（必须与路径一致）, aliases, abbr, categories, tags, lang, status, origin, sources, summary, lead
 *   枚举  type / status / origin —— **全部来自 kb.config.json 的 model 段**，代码里不写死
 *   导语  由 model 之外的 requiredFields 声明哪些类型必须有 lead
 *   格式  updated = YYYY-MM-DD ; categories 每项形如 a/b/c
 *
 * 「一切可注册」原则（DESIGN-EXTRACTION.md §6）：
 *   想加一种页面类型，只改 kb.config.json 的 model.types，不改本文件。
 *   本文件只负责「登记的必须合规」与「未登记的必须被报出」，不负责定义有哪些。
 */
import { error, warn } from './common.mjs'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** 从配置读数据模型；缺配置时给出空表——空表意味着「任何类型都不合法」，而不是「任何类型都合法」。 */
export function readModel(config) {
  const model = config?.model ?? {}
  const types = model.types && typeof model.types === 'object' ? model.types : {}
  return {
    types,
    typeNames: Object.keys(types),
    statuses: Array.isArray(model.statuses) ? model.statuses : [],
    origins: Array.isArray(model.origins) ? model.origins : [],
  }
}

export default {
  name: 'schema',

  check(kb) {
    const issues = []
    const { types, typeNames, statuses, origins } = readModel(kb.config)
    const requiredFields = kb.config?.requiredFields ?? {}

    for (const doc of kb.docs) {
      const file = doc.path
      const fm = doc.frontmatter ?? {}

      for (const e of doc.frontmatterErrors ?? []) {
        issues.push(error(file, e.line, 'schema/yaml', `frontmatter 语法错误: ${e.message}`))
      }

      if (!doc.frontmatterEnd) {
        issues.push(error(file, 1, 'schema/no-frontmatter', '缺少 YAML frontmatter（文件必须以 --- 开头）'))
      }

      // ---- type：以配置注册表为准 ----
      if (!fm.type) {
        issues.push(error(file, 2, 'schema/type-missing', '缺少 type 字段', `已登记的类型: ${typeNames.join(' | ')}`))
      } else if (!types[doc.type]) {
        issues.push(error(
          file, 2, 'schema/type-invalid',
          `type "${doc.type}" 未在 kb.config.json 的 model.types 中登记`,
          `已登记的类型: ${typeNames.join(' | ')}；如需新增，运行 kb model add ${doc.type} --label <显示名>`,
        ))
      }

      // ---- titles ----
      if (!doc.titles?.zh) {
        issues.push(error(file, 2, 'schema/title-zh', '缺少 titles.zh（中文标题）'))
      }
      if (!doc.titles?.en) {
        const sev = kb.config.i18n?.requireBoth ? error : warn
        issues.push(sev(file, 2, 'schema/title-en', '缺少 titles.en（英文标题）—— 本知识库要求双语'))
      }

      // ---- updated ----
      if (!doc.updated) {
        issues.push(error(file, 2, 'schema/updated', '缺少 updated 字段（YYYY-MM-DD）'))
      } else if (!DATE_RE.test(doc.updated)) {
        issues.push(error(file, 2, 'schema/updated-format', `updated 必须是 YYYY-MM-DD，当前为 "${doc.updated}"`))
      }

      // ---- id 与路径一致 ----
      if (fm.id != null && String(fm.id) !== doc.id) {
        issues.push(error(
          file, 2, 'schema/id-mismatch',
          `frontmatter id "${fm.id}" 与文件路径 "${doc.id}" 不一致`,
          'ID 由路径唯一决定，二者必须相同，否则双链会解析到错误页面',
        ))
      }

      // ---- status：以配置注册表为准 ----
      if (doc.status && !statuses.includes(doc.status)) {
        issues.push(error(
          file, 2, 'schema/status',
          `status "${doc.status}" 未在 kb.config.json 的 model.statuses 中登记`,
          `已登记的状态: ${statuses.join(' | ')}`,
        ))
      }

      // ---- origin：可注册，且只约束「写了的值」 ----
      if (fm.origin !== undefined && fm.origin !== null && fm.origin !== '') {
        const o = String(fm.origin)
        if (!origins.includes(o)) {
          issues.push(error(
            file, 2, 'schema/origin-invalid',
            `origin "${o}" 未在 kb.config.json 的 model.origins 中登记`,
            `已登记的来源: ${origins.join(' | ')}；origin 说明资料的定位（通用知识 / 项目提取 / 兼有），不影响目录归属`,
          ))
        }
      }

      // ---- categories 格式 ----
      for (const c of doc.categories ?? []) {
        if (!/^[\w\u4e00-\u9fff-]+(\/[\w\u4e00-\u9fff-]+)*$/.test(c)) {
          issues.push(error(file, 2, 'schema/category-format', `分类 "${c}" 格式非法（应形如 math/analysis/calculus）`))
        }
      }

      // ---- aliases 去重 ----
      const seen = new Set()
      for (const a of doc.aliases ?? []) {
        const k = a.toLowerCase()
        if (seen.has(k)) issues.push(warn(file, 2, 'schema/alias-dup', `重复的别名 "${a}"`))
        seen.add(k)
      }

      // ---- 空页面提示 ----
      if (!doc.sections?.zh && !doc.sections?.en && doc.type === 'term') {
        issues.push(warn(file, 1, 'schema/empty', '词条页没有任何语言分节内容（占位页）'))
      }

      // ---- 导语（lead）----
      // 哪些类型需要导语，由配置的 requiredFields.lead.types 决定，不在代码里写死。
      const leadRule = requiredFields.lead
      if (leadRule && Array.isArray(leadRule.types) && leadRule.types.includes(doc.type)) {
        const minChars = Number(leadRule.minChars ?? 40)
        const lead = typeof fm.lead === 'string' ? fm.lead.trim() : ''
        if (!lead) {
          issues.push(error(
            file, 2, 'schema/lead-missing',
            '缺少 lead 字段（导语）',
            '导语是一段独立可读的摘要，3–5 句说清「这是什么、解决什么问题、为什么重要」；它出现在页面最顶部，也是检索与站点导航的唯一入口',
          ))
        } else if (lead.length < minChars) {
          issues.push(warn(
            file, 2, 'schema/lead-short',
            `导语过短（${lead.length} 字符，下限 ${minChars}），难以独立成篇`,
            '建议 3–5 句，说清主题、上下文与意义',
          ))
        }
      }

      // ---- design 专属字段 ----
      if (doc.type === 'design') {
        if (fm.reusable !== undefined && typeof fm.reusable !== 'boolean') {
          issues.push(error(file, 2, 'schema/reusable-type', 'reusable 必须是布尔值 true/false'))
        }
        const impl = fm.implemented_by
        if (impl !== undefined && !Array.isArray(impl)) {
          issues.push(error(file, 2, 'schema/implemented-by-type', 'implemented_by 必须是数组（页面 ID 列表）'))
        }
        const dep = fm.depends_on
        if (dep !== undefined && !Array.isArray(dep)) {
          issues.push(error(file, 2, 'schema/depends-on-type', 'depends_on 必须是数组（设计页 ID 列表）'))
        }
        if (fm.novel !== undefined && typeof fm.novel !== 'boolean') {
          issues.push(error(file, 2, 'schema/novel-type', 'novel 必须是布尔值 true/false'))
        }
        // 提示级：被复用的设计应当有多个实现案例
        if (Array.isArray(impl) && impl.length === 1 && fm.reusable === true) {
          issues.push(warn(
            file, 2, 'schema/single-impl',
            'reusable: true 但 implemented_by 只有 1 个条目',
            '一个设计只有在被 2 个及以上项目实现时，才说明它真的可复用；若确实只有一个实现，可考虑：将 reusable 置为 false；或确认是否有其他项目也使用了同一设计',
          ))
        }
        // novel 与 implemented_by 不应同时出现：既是全新设计，又已有实现，说明判定未做透
        if (fm.novel === true && Array.isArray(impl) && impl.length > 0) {
          issues.push(warn(
            file, 2, 'schema/novel-impl-conflict',
            'novel: true 但 implemented_by 非空',
            'novel 表示「库内外都没有等价物」；若已有实现案例，说明它是被提取出来的既有设计，应去掉 novel',
          ))
        }
      }
    }
    return issues
  },
}
