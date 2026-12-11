/**
 * 重复校验器：标题 / 别名的唯一性。
 *
 * 为什么重要：词条通路靠「名称 → 页面」的映射工作。
 * 如果「中值定理」同时是 A 页标题和 B 页别名，检索会随机命中其一，
 * 链接也会解析到不预期的页面。所以名称在整个知识库里必须唯一。
 */
import { error, warn } from './common.mjs'
import { normalizeTerm } from '../parser/loader.mjs'

export default {
  name: 'duplicate',

  check(kb) {
    const issues = []
    /** @type {Map<string, Array<{id:string, path:string, field:string}>>} */
    const owners = new Map()

    const claim = (name, doc, field) => {
      const k = normalizeTerm(name)
      if (!k) return
      if (!owners.has(k)) owners.set(k, [])
      const list = owners.get(k)
      // 同一页内不重复报
      if (list.some((o) => o.id === doc.id)) return
      list.push({ id: doc.id, path: doc.path, field })
    }

    for (const d of kb.docs) {
      claim(d.titles?.zh, d, 'title.zh')
      claim(d.titles?.en, d, 'title.en')
      for (const a of d.aliases ?? []) claim(a, d, 'alias')
      for (const a of d.abbr ?? []) claim(a, d, 'abbr')
    }

    for (const [k, list] of owners) {
      if (list.length < 2) continue
      for (const o of list) {
        const others = list.filter((x) => x.id !== o.id).map((x) => `${x.id}(${x.field})`)
        // 标题冲突是硬错误；别名冲突是警告（别名常被多个页面共用）
        const isTitle = o.field.startsWith('title')
        const maker = isTitle ? error : warn
        issues.push(maker(
          o.path, 2, isTitle ? 'dup/title' : 'dup/alias',
          `${isTitle ? '标题' : '名称'} "${k}" 与其它页面冲突: ${others.join(', ')}`,
          '名称必须全局唯一，否则检索与双链解析会有歧义',
        ))
      }
    }

    return issues
  },
}
