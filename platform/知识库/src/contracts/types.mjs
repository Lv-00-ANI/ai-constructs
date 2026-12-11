/**
 * 契约层：所有可插拔能力的统一接口定义。
 *
 * 设计目标（设计定稿 §0）：内核只依赖这里定义的接口，任何新方案（新检索后端、
 * 新向量模型、新重排器、新渲染器、新校验器）只需实现接口并在注册表里注册名字，
 * 内核代码不需要改动。
 *
 * 本文件是「接口的形状说明」。JS 无类型系统，故用 JSDoc typedef 表达契约，
 * 并在 registry 中对必需成员做运行时校验。
 */

/**
 * 统一检索结果。任何通路、任何后端都必须返回这个形状，
 * 使得融合层与上层（CLI / HTTP / 站点）不必知道通路细节。
 *
 * @typedef {object} Hit
 * @property {string} id            页面 ID（= content 相对路径去掉 .md）
 * @property {number} score         本通路原始分（无需归一化，融合层只取排名）
 * @property {number} rank          本通路内排名（1 起）
 * @property {object} [detail]      通路自定义细节（如 bm25 值、余弦相似度、命中字段）
 */

/**
 * 单页在索引中的规范形态。解析器产出，索引器消费。
 *
 * @typedef {object} Doc
 * @property {string} id
 * @property {string} path          相对仓库根的文件路径
 * @property {string} type          term | category | index | note
 * @property {{zh: string, en: string}} titles
 * @property {string[]} aliases
 * @property {string[]} categories
 * @property {string[]} tags
 * @property {string[]} langs
 * @property {string} status        draft | stable | deprecated
 * @property {string} updated       YYYY-MM-DD
 * @property {string[]} sources
 * @property {{zh: string, en: string}} sections  各语言节的 Markdown 原文
 * @property {object} frontmatter   原始 frontmatter 对象
 * @property {Array<object>} refs   文中引用（wikilink / 术语）
 * @property {Array<object>} math   公式块
 * @property {number} bytes
 * @property {number} mtime
 */

/**
 * 检索后端契约。
 * @typedef {object} SearchBackend
 * @property {string} name                        唯一名字（配置里引用）
 * @property {string[]} [requires]                依赖的索引结构
 * @property {(docs: Doc[], ctx: object) => void} index   建立/重建索引
 * @property {(query: ParsedQuery, ctx: object) => Hit[]} search  返回按 score 降序的 Hit[]
 * @property {(ids: string[]) => void} [remove]    增量删除
 * @property {() => object} [stats]               诊断信息
 */

/**
 * 向量化契约。只要实现这三个成员，就能替换成任意模型（离线或远程）。
 * @typedef {object} Embedder
 * @property {string} name
 * @property {number} dim
 * @property {(texts: string[]) => Float32Array[]} embed
 * @property {() => string} fingerprint   模型/参数指纹；变化时索引必须全量重建
 */

/**
 * 融合排序契约。
 * @typedef {object} Ranker
 * @property {string} name
 * @property {(lists: Array<{backend: string, weight: number, hits: Hit[]}>, opts: object) => Hit[]} fuse
 */

/**
 * 渲染契约。
 * @typedef {object} Renderer
 * @property {string} name
 * @property {(ctx: object) => Promise<void> | void} render  产出整个站点
 */

/**
 * 校验器契约。每条问题必须是 {file, line, severity, code, message} 形状。
 * @typedef {object} Validator
 * @property {string} name
 * @property {(kb: object) => Array<object>} check
 */

export const CONTRACTS = Object.freeze({
  backend: {
    required: ['name', 'index', 'search'],
    optional: ['remove', 'stats', 'requires'],
  },
  embedder: {
    required: ['name', 'dim', 'embed', 'fingerprint'],
    optional: [],
  },
  ranker: {
    required: ['name', 'fuse'],
    optional: [],
  },
  renderer: {
    required: ['name', 'render'],
    optional: [],
  },
  validator: {
    required: ['name', 'check'],
    optional: [],
  },
})

/**
 * 运行时校验某实现是否满足契约，返回缺失成员列表（空数组 = 合格）。
 * @param {keyof typeof CONTRACTS} kind
 * @param {any} impl
 * @returns {string[]}
 */
export function validateContract(kind, impl) {
  const spec = CONTRACTS[kind]
  if (!spec) throw new Error(`未知契约类型: ${kind}`)
  if (!impl || typeof impl !== 'object') return ['<object>']
  const missing = spec.required.filter((k) => impl[k] === undefined || impl[k] === null)
  if (impl.name !== undefined && typeof impl.name !== 'string') missing.push('name:string')
  if (kind === 'embedder' && typeof impl.dim === 'number' && impl.dim <= 0) missing.push('dim>0')
  return missing
}

/** 生成一个空白 Hit，避免各后端各自构造导致形状漂移。 */
export function makeHit(id, score, rank = 0, detail = undefined) {
  return detail === undefined ? { id, score, rank } : { id, score, rank, detail }
}

/** 按 score 降序排序并补齐 rank（1 起）。 */
export function finalizeHits(hits) {
  hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
  hits.forEach((h, i) => { h.rank = i + 1 })
  return hits
}
