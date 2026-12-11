/**
 * 数据模型与分类的注册表操作：kb model / kb cat 的唯一实现。
 *
 * 两条不可动摇的原则（DESIGN-EXTRACTION.md §6）：
 *   1. **一切可注册**：类型、状态、来源、骨架、分类都住在 kb.config.json 里，
 *      代码不认识任何具体名字。想加一种页面类型，只改配置。
 *   2. **不允许静默注销**：注销一个仍被页面引用的条目会让存量页面失去归属，
 *      内容不会自动消失，它们只是不再合规。故默认拒绝，--force 才放行。
 *
 * 「--force 放行」不是绕过校验，而是把后果**显性化**：
 *   条目从注册表移除，但页面保留；schema / skeleton 校验器随即对它们报 error，
 *   直到页面被迁移或删除。注销操作本身因此不会「悄悄成功」。
 *
 * 本模块只读写配置文件，不碰任何内容页。
 */
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs'
import { join } from 'node:path'

/** 读取 kb.config.json 原文（保留键顺序，便于写出可读的 diff）。 */
export function readConfigFile(root) {
  const file = join(root, 'kb.config.json')
  if (!existsSync(file)) throw new Error(`找不到配置文件: ${file}`)
  const text = readFileSync(file, 'utf8')
  try {
    return { file, text, config: JSON.parse(text) }
  } catch (err) {
    throw new Error(`kb.config.json 解析失败: ${err.message}`)
  }
}

/** 原子写回配置：先写临时文件再 rename，避免写到一半的配置让整个库打不开。 */
export function writeConfigFile(file, config) {
  const text = JSON.stringify(config, null, 2) + '\n'
  const tmp = `${file}.tmp-${process.pid}`
  writeFileSync(tmp, text, 'utf8')
  renameSync(tmp, file)
}

/* ============================ 使用情况统计 ============================ */

/**
 * 统计每个条目有多少页面在用。
 * 只统计「引用」，不统计「定义」——这是判断能否注销的唯一依据。
 */
export function usageOf(docs) {
  const byType = new Map()
  const byStatus = new Map()
  const byOrigin = new Map()
  const byCategory = new Map()
  const bySkeleton = new Map()

  for (const d of docs) {
    byType.set(d.type, (byType.get(d.type) ?? 0) + 1)
    byStatus.set(d.status, (byStatus.get(d.status) ?? 0) + 1)
    const o = d.frontmatter?.origin
    if (o != null && o !== '') byOrigin.set(String(o), (byOrigin.get(String(o)) ?? 0) + 1)
    for (const c of d.categories ?? []) {
      const parts = c.split('/')
      for (let i = 1; i <= parts.length; i++) {
        const prefix = parts.slice(0, i).join('/')
        byCategory.set(prefix, (byCategory.get(prefix) ?? 0) + 1)
      }
    }
  }
  return { byType, byStatus, byOrigin, byCategory, bySkeleton }
}

/** 找出仍在使用某个类型的页面 ID（用于注销时的拒绝理由）。 */
export function pagesUsingType(docs, type, limit = 10) {
  return docs.filter((d) => d.type === type).map((d) => d.id).slice(0, limit)
}

/** 找出挂在某个分类（含其子分类）下的页面 ID。 */
export function pagesUsingCategory(docs, path, limit = 20) {
  return docs
    .filter((d) => (d.categories ?? []).some((c) => c === path || c.startsWith(path + '/')))
    .map((d) => d.id)
    .slice(0, limit)
}

/* ============================ 类型 ============================ */

/**
 * 注册一个类型。
 * @returns {{ok: boolean, error?: string, message?: string, config?: object}}
 */
export function addType(root, { name, label, skeleton = null, overwrite = false }) {
  const { file, config } = readConfigFile(root)
  if (!name || !/^[a-z][a-z0-9-]*$/i.test(name)) {
    return { ok: false, error: 'bad-name', message: '类型名必须由字母、数字、连字符组成，且以字母开头' }
  }
  config.model ??= {}
  config.model.types ??= {}
  if (config.model.types[name] && !overwrite) {
    return { ok: false, error: 'exists', message: `类型 "${name}" 已登记`, hint: '加 --overwrite 可修改其定义' }
  }
  if (skeleton) {
    if (!config.skeletons?.[skeleton]) {
      return {
        ok: false,
        error: 'skeleton-missing',
        message: `骨架 "${skeleton}" 未定义`,
        hint: `已定义的骨架: ${Object.keys(config.skeletons ?? {}).join(', ') || '(无)'}；先在 kb.config.json 的 skeletons 中定义`,
      }
    }
  }
  config.model.types[name] = { label: label ?? name, skeleton: skeleton || null }
  writeConfigFile(file, config)
  return { ok: true, config, type: config.model.types[name] }
}

/**
 * 注销一个类型。
 *
 * 语义（§6.4）：
 *   无页面引用      → 直接移除
 *   仍有页面引用    → 拒绝；--force 才移除，随后校验器对存量页面报 error
 */
export function removeType(root, { name, force = false, docs = [] }) {
  const { file, config } = readConfigFile(root)
  const types = config.model?.types ?? {}
  if (!types[name]) return { ok: false, error: 'not-found', message: `类型 "${name}" 未登记` }

  const pages = pagesUsingType(docs, name, 100)
  const count = docs.filter((d) => d.type === name).length
  if (count > 0 && !force) {
    return {
      ok: false,
      error: 'in-use',
      message: `类型 "${name}" 仍被 ${count} 个页面使用，拒绝注销`,
      pages,
      hint: '先迁移这些页面（改 type 或删除），或加 --force：页面会保留，但校验器立刻对它们报 schema/type-invalid error',
    }
  }

  delete types[name]
  config.model.types = types
  writeConfigFile(file, config)
  return {
    ok: true,
    config,
    forced: count > 0,
    affected: count,
    pages,
    // 被移除后，校验器会报 error：把后果说清楚，不让注销显得「无痛」
    note: count > 0
      ? `已强制注销：${count} 个页面的 type 现在未登记，kb check 会对它们报 error，直到迁移完成`
      : '已注销：无页面引用',
  }
}

/* ============================ 状态 / 来源 ============================ */

/**
 * 向 model.statuses / model.origins 追加或移除一个值。
 * 这两者是扁平字符串数组，没有附加定义，语义与类型一致（仍被引用时拒绝注销）。
 */
export function addScalar(root, { field, value, overwrite = false }) {
  const { file, config } = readConfigFile(root)
  if (!['statuses', 'origins'].includes(field)) {
    return { ok: false, error: 'bad-field', message: `未知字段: ${field}` }
  }
  if (!value || !/^[a-z][a-z0-9-]*$/i.test(value)) {
    return { ok: false, error: 'bad-name', message: '取值必须由字母、数字、连字符组成，且以字母开头' }
  }
  config.model ??= {}
  config.model[field] ??= []
  if (config.model[field].includes(value)) {
    if (!overwrite) return { ok: false, error: 'exists', message: `${field} 中已存在 "${value}"` }
    return { ok: true, config, value, changed: false }
  }
  config.model[field].push(value)
  writeConfigFile(file, config)
  return { ok: true, config, value, changed: true }
}

export function removeScalar(root, { field, value, force = false, docs = [] }) {
  const { file, config } = readConfigFile(root)
  if (!['statuses', 'origins'].includes(field)) {
    return { ok: false, error: 'bad-field', message: `未知字段: ${field}` }
  }
  const list = config.model?.[field] ?? []
  if (!list.includes(value)) return { ok: false, error: 'not-found', message: `${field} 中没有 "${value}"` }

  const count = docs.filter((d) => (field === 'statuses' ? d.status : String(d.frontmatter?.origin ?? '')) === value).length
  if (count > 0 && !force) {
    return {
      ok: false,
      error: 'in-use',
      message: `${field} 中的 "${value}" 仍被 ${count} 个页面使用，拒绝注销`,
      hint: '加 --force：页面保留，校验器会对它们报 error',
    }
  }
  config.model[field] = list.filter((v) => v !== value)
  writeConfigFile(file, config)
  return { ok: true, config, forced: count > 0, affected: count }
}

/* ============================ 分类 ============================ */

export function addCategory(root, { path, label, overwrite = false }) {
  const { file, config } = readConfigFile(root)
  if (!path || !/^[\w\u4e00-\u9fff-]+(\/[\w\u4e00-\u9fff-]+)*$/.test(path)) {
    return { ok: false, error: 'bad-name', message: '分类路径格式非法（应形如 memory 或 cs/information-retrieval）' }
  }
  config.categories ??= {}
  if (config.categories[path] && !overwrite) {
    return { ok: false, error: 'exists', message: `分类 "${path}" 已登记`, hint: '加 --overwrite 可修改标签' }
  }
  // 父分类必须已登记：分类是一个树，不允许凭空长出中间层
  if (path.includes('/')) {
    const parent = path.slice(0, path.lastIndexOf('/'))
    if (!config.categories[parent]) {
      return { ok: false, error: 'parent-missing', message: `父分类 "${parent}" 未登记`, hint: `先运行 kb cat add ${parent} --label <显示名>` }
    }
  }
  config.categories[path] = label ?? path
  // 重新登记 = 撤销注销
  if (Array.isArray(config.retired?.categories)) {
    config.retired.categories = config.retired.categories.filter((c) => c !== path)
  }
  writeConfigFile(file, config)
  return { ok: true, config, path }
}

/**
 * 注销分类。
 *
 * 与类型不同，分类的 --force 只降级为 warn 而不是 error（§6.4）：
 * 分类是检索维度，一个页面可以属于多个分类，失去其中一个不会让页面失去归属。
 */
export function removeCategory(root, { path, force = false, docs = [] }) {
  const { file, config } = readConfigFile(root)
  const cats = config.categories ?? {}
  if (!cats[path]) return { ok: false, error: 'not-found', message: `分类 "${path}" 未登记` }

  const children = Object.keys(cats).filter((c) => c.startsWith(path + '/'))
  if (children.length) {
    return {
      ok: false,
      error: 'has-children',
      message: `分类 "${path}" 下还有 ${children.length} 个子分类，拒绝注销`,
      children,
      hint: '先注销子分类（自底向上）',
    }
  }

  const pages = pagesUsingCategory(docs, path)
  const count = docs.filter((d) => (d.categories ?? []).some((c) => c === path || c.startsWith(path + '/'))).length
  if (count > 0 && !force) {
    return {
      ok: false,
      error: 'in-use',
      message: `分类 "${path}" 仍被 ${count} 个页面使用，拒绝注销`,
      pages,
      hint: '先把这些页面的 categories 迁移到其它分类，或加 --force（降级为 warn）',
    }
  }

  delete cats[path]
  config.categories = cats
  if (count > 0) {
    // 记入注销登记簿：校验器据此把「已注销」降级为 warn，而不是当成「从未登记」的 error。
    // 没有这份记录，--force 注销就等于把一个 error 换成另一个 error，语义落空。
    config.retired ??= {}
    config.retired.categories ??= []
    if (!config.retired.categories.includes(path)) config.retired.categories.push(path)
  }
  writeConfigFile(file, config)
  return {
    ok: true,
    config,
    forced: count > 0,
    affected: count,
    pages,
    note: count > 0
      ? `已强制注销：${count} 个页面仍挂着该分类，已记入 retired.categories，category 校验器对其报 warn（降级，不阻断构建）`
      : '已注销：无页面引用',
  }
}
