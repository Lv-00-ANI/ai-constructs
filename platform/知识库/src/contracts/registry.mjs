/**
 * 插件注册表：名字 → 实现。配置里写的字符串在这里解析为实际对象。
 *
 * 三层解析顺序：
 *   1. builtin:<name>          —— 内置实现，由 bootstrap.mjs 注册
 *   2. <name>                  —— 内置名（省略前缀时）
 *   3. ./plugins/<name>.mjs    —— 用户插件（相对仓库根），模块需默认导出实现对象
 *
 * 新增方案 = 放一个文件 + 在 kb.config.json 里改一个名字。内核不动。
 */
import { validateContract } from './types.mjs'
import { pathToFileURL } from 'node:url'
import { resolve, join } from 'node:path'

export class Registry {
  constructor() {
    /** @type {Map<string, Map<string, any>>} */
    this.pools = new Map()
  }

  pool(kind) {
    if (!this.pools.has(kind)) this.pools.set(kind, new Map())
    return this.pools.get(kind)
  }

  /**
   * 注册一个实现。
   * @param {'backend'|'embedder'|'ranker'|'renderer'|'validator'|'parser'} kind
   * @param {string} name
   * @param {any} impl
   */
  register(kind, name, impl) {
    const missing = validateContract(kind, impl)
    if (missing.length) {
      throw new Error(`插件 ${kind}:${name} 不满足契约，缺少: ${missing.join(', ')}`)
    }
    this.pool(kind).set(name, impl)
    return impl
  }

  has(kind, name) {
    return this.pool(kind).has(name)
  }

  list(kind) {
    return [...this.pool(kind).keys()]
  }

  /**
   * 按配置名解析实现，必要时从 plugins/ 目录懒加载模块。
   *
   * 名字匹配规则（带不带 builtin: 前缀都认）：
   *   配置 "rrf" / "builtin:rrf" 都能命中注册为 "rrf" 的实现；
   *   配置 "builtin:static-html" 能命中注册为 "builtin:static-html" 或 "static-html" 的实现。
   *
   * @param {string} kind
   * @param {string} spec  例如 "rrf" | "builtin:static-html" | "my-backend"
   * @param {string} root  仓库根，用于定位 plugins/
   */
  async resolve(kind, spec, root) {
    const raw = String(spec ?? '')
    const bare = raw.replace(/^builtin:/, '')
    const withPrefix = `builtin:${bare}`
    const pool = this.pool(kind)
    for (const key of [raw, bare, withPrefix]) {
      if (pool.has(key)) return pool.get(key)
    }

    // 用户插件：优先用户根（知识库自己的 plugins/），再回落到内核根
    const roots = [...new Set([this.userRoot, this.kernelRoot, root].filter(Boolean))]
    const candidates = []
    for (const r of roots) {
      candidates.push(join(r, 'plugins', kind, `${bare}.mjs`))
      candidates.push(join(r, 'plugins', `${bare}.mjs`))
    }
    for (const file of candidates) {
      try {
        const mod = await import(pathToFileURL(resolve(file)).href)
        const impl = mod.default ?? mod.impl ?? mod
        if (impl && typeof impl === 'object') {
          return this.register(kind, bare, impl)
        }
      } catch (err) {
        if (err && err.code === 'ERR_MODULE_NOT_FOUND') continue
        throw new Error(`加载插件 ${kind}:${bare} 失败（${file}）: ${err.message}`)
      }
    }
    throw new Error(
      `找不到插件 ${kind}:${raw}。可用内置: [${this.list(kind).join(', ')}]；` +
      `或在 plugins/ 下提供 ${bare}.mjs`,
    )
  }
}
