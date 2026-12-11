/**
 * 分类校验器：目录树与分类树的一致性。
 *
 * 本知识库的「目录分类」有两层含义，二者必须对齐：
 *   - 物理层：content/ 下的目录结构（决定文件放哪）
 *   - 逻辑层：frontmatter 的 categories（决定站点上的分类页与检索过滤）
 *
 * 检查项：
 *   1. categories 的每一级都必须出现在 kb.config.json 的 categories 里 —— error
 *      （若该分类是先登记后注销的，降级为 warn：页面失去的只是一个检索维度）
 *   2. 物理目录的第一级必须是 kb.config.json 的 dirs 中登记的分域 —— error
 *   3. 每个分类（以及有子目录的目录）应有 _category.md —— warn
 *   4. _category.md 必须是 type: category —— error
 *   5. 分类树里定义了但没有页面的分类 —— info
 *
 * 双架构原则（见 DESIGN-EXTRACTION.md §8）：
 *   目录 physical  —— 归属唯一，决定文件放哪，与分类正交
 *   分类 logical   —— 可多个，只影响检索与导航
 *
 * 旧规则「目录首级 = 分类首级」已废除：
 * 一条资料的性质（项目/设计/基础）与它的主题（内存/调度/检索）本来就不必一致。
 */
import { error, warn, info } from './common.mjs'

export default {
  name: 'category',

  check(kb) {
    const issues = []
    const tree = normalizeTree(kb.config.categories ?? {})
    const known = new Set(Object.keys(tree))
    const used = new Set()
    const knownDirs = new Set(Object.keys(kb.config.dirs ?? {}))
    // 已注销分类的登记簿：注销时写入 config.retired，使「注销过」这件事仍可区分于「从来没登记」
    const retired = new Set(kb.config.retired?.categories ?? [])

    for (const doc of kb.docs) {
      const dirTop = doc.dir ? doc.dir.split('/')[0] : ''
      const cats = doc.categories ?? []

      // 目录分域必须已登记（与分类无关）
      if (dirTop && dirTop !== '_meta' && knownDirs.size && !knownDirs.has(dirTop)) {
        issues.push(error(
          doc.path, 1, 'category/dir-unknown',
          `目录分域 "${dirTop}/" 未在 kb.config.json 的 dirs 中登记`,
          `已登记的分域: ${[...knownDirs].join(', ')}；目录决定存储归属，需显式登记`,
        ))
      }

      if (!cats.length && doc.type === 'term') {
        issues.push(warn(doc.path, 2, 'category/missing', '缺少 categories 字段（无法归入分类树）'))
      }

      for (const c of cats) {
        const parts = c.split('/')
        for (let i = 1; i <= parts.length; i++) {
          const prefix = parts.slice(0, i).join('/')
          if (!known.has(prefix)) {
            // 已注销的分类降级为 warn（DESIGN-EXTRACTION.md §6.4）：
            // 分类是检索维度，一个页面可属于多个分类，失去其中一个不会让它失去归属。
            // 与 type 不同，type 被注销时页面就真的无所属了，故那里是 error。
            const sev = retired.has(prefix) ? warn : error
            issues.push(sev(
              doc.path, 2, 'category/unknown',
              `分类 "${prefix}" 未在 kb.config.json 的 categories 中定义${retired.has(prefix) ? '（已被注销）' : ''}`,
              retired.has(prefix)
                ? '该分类已被 kb cat remove --force 注销；页面仍然有效，但不再属于这个检索维度。建议迁移到已登记的分类'
                : '请先在配置中登记分类，或改用已定义的分类',
            ))
          }
          used.add(prefix)
        }
        // 注：目录与分类正交，不再检查二者首级是否一致
      }

      // _category.md 类型
      if (doc.fileName === '_category.md' && doc.type !== 'category') {
        issues.push(error(doc.path, 2, 'category/type', '_category.md 的 type 必须是 category'))
      }
      if (doc.fileName === '_index.md' && doc.type !== 'index') {
        issues.push(warn(doc.path, 2, 'category/index-type', '_index.md 的 type 建议为 index'))
      }
    }

    // 目录存在但缺少 _category.md
    const dirs = new Set(kb.docs.map((d) => d.dir).filter(Boolean))
    for (const dir of dirs) {
      const hasCat = kb.docs.some((d) => d.dir === dir && d.fileName === '_category.md')
      if (!hasCat) {
        issues.push(warn(`content/${dir}/_category.md`, 1, 'category/no-category-page', `目录 "${dir}/" 下缺少 _category.md`))
      }
    }

    // 定义但未使用的分类
    for (const c of known) {
      if (c === '' || used.has(c)) continue
      const treeHasChildren = [...known].some((k) => k.startsWith(c + '/'))
      if (!treeHasChildren) {
        issues.push(info('kb.config.json', 1, 'category/unused', `分类 "${c}" 已定义但没有任何页面使用`))
      }
    }

    return issues
  },
}

function normalizeTree(cfg) {
  const out = {}
  for (const [k, label] of Object.entries(cfg)) {
    if (k === '_root' || k === '') continue
    out[k] = label
  }
  return out
}
