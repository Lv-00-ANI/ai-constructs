/**
 * 检索引擎：编排「解析查询 → 多路召回 → 融合 → 补充展示信息」。
 *
 * 后端通过注册表按配置加载；增加一路检索不需要改动本文件以外的任何代码
 * （注册表 + 配置里加一个名字即可）。
 */
import { parseQuery } from './query.mjs'
import { docToPlainFields } from '../parser/markdown.mjs'

export class SearchEngine {
  /**
   * @param {object} opts
   * @param {import('../contracts/registry.mjs').Registry} opts.registry
   * @param {object} opts.config
   * @param {any[]} opts.docs
   * @param {string} opts.root
   * @param {(msg:string)=>void} [opts.onError]
   */
  constructor(opts) {
    this.registry = opts.registry
    this.config = opts.config
    this.docs = opts.docs
    this.root = opts.root
    this.onError = opts.onError ?? (() => {})
    /** @type {Array<{name:string, weight:number, impl:any}>} */
    this.backends = []
    this.ranker = null
    this.ready = false
    this.buildErrors = []
  }

  async init() {
    const cfg = this.config
    const sc = cfg.search ?? {}
    const embedderName = cfg.plugins?.embedder ?? 'local-hash-tfidf'
    const embedder = await this.registry.resolve('embedder', embedderName, this.root)
    if (typeof embedder.configure === 'function') {
      embedder.configure({ dim: cfg.vector?.dim })
    }
    this.embedder = embedder

    const ctx = {
      config: cfg,
      search: sc,
      embedder,
      docs: this.docs,
    }

    for (const name of cfg.plugins?.backends ?? []) {
      try {
        const impl = await this.registry.resolve('backend', name, this.root)
        const weight = sc.backends?.[name]?.weight ?? 1
        await impl.index(this.docs, ctx)
        this.backends.push({ name, weight, impl })
      } catch (err) {
        this.buildErrors.push({ backend: name, message: err.message })
        this.onError(`检索后端 ${name} 初始化失败: ${err.message}`)
      }
    }

    this.ranker = await this.registry.resolve('ranker', cfg.plugins?.ranker ?? 'rrf', this.root)
    this.ready = true
    return this
  }

  /**
   * 执行检索。
   * @param {string} input 查询串
   * @param {{topK?:number, routes?:string[]}} [opts]
   */
  search(input, opts = {}) {
    const query = parseQuery(input)
    const topK = opts.topK ?? this.config.search?.topK ?? 20
    const allow = opts.routes ? new Set(opts.routes) : null

    const lists = []
    const routeErrors = {}
    for (const b of this.backends) {
      if (allow && !allow.has(b.name)) continue
      try {
        const hits = b.impl.search(query, { topK })
        lists.push({ backend: b.name, weight: b.weight, hits: hits ?? [] })
      } catch (err) {
        routeErrors[b.name] = err.message
        this.onError(`检索后端 ${b.name} 查询失败: ${err.message}`)
      }
    }

    const fused = this.ranker.fuse(lists, {
      k: this.config.search?.rrfK ?? 60,
      topK,
    })

    return {
      query,
      routeErrors,
      routes: Object.fromEntries(lists.map((l) => [l.backend, l.hits.length])),
      results: fused.map((h) => this.decorate(h, query)),
    }
  }

  /** 给融合结果补上展示信息：标题、路径、摘要、命中片段。 */
  decorate(hit, query) {
    const doc = this.docs.find((d) => d.id === hit.id)
    if (!doc) return hit
    const lang = detectQueryLang(query.raw)
    const title = (lang === 'en' ? doc.titles?.en || doc.titles?.zh : doc.titles?.zh || doc.titles?.en) || doc.id
    return {
      ...hit,
      title,
      titles: doc.titles,
      type: doc.type,
      path: doc.path,
      categories: doc.categories,
      tags: doc.tags,
      status: doc.status,
      snippet: makeSnippet(doc, query, this.config.search?.snippetLength ?? 180),
    }
  }

  stats() {
    return {
      docs: this.docs.length,
      backends: this.backends.map((b) => ({ name: b.name, weight: b.weight, ...(b.impl.stats?.() ?? {}) })),
      embedder: { name: this.embedder?.name, dim: this.embedder?.dim, fingerprint: this.embedder?.fingerprint?.() },
      errors: this.buildErrors,
    }
  }
}

/** 粗略判断查询语言：含 CJK 视为中文。 */
export function detectQueryLang(q) {
  return /[\u3400-\u9FFF]/.test(String(q)) ? 'zh' : 'en'
}

/**
 * 生成命中片段：优先取包含查询词的句子，取不到则返回开头。
 * 用纯文本（去 Markdown 标记），但保留公式 LaTeX。
 */
export function makeSnippet(doc, query, maxLen = 180) {
  const f = docToPlainFields(doc)
  const lang = detectQueryLang(query.raw)
  const primary = lang === 'en' ? f.en || f.zh : f.zh || f.en
  if (!primary) return ''

  const needles = query.terms
    .filter((t) => !t.negated && t.kind !== 'field')
    .map((t) => t.value)
    .filter(Boolean)
  if (needles.length) {
    // 按句子切分，取第一个包含任意查询词的句子
    const sentences = primary.split(/(?<=[。！？!?.])\s*/).filter((s) => s.trim())
    const hitSentence = sentences.find((s) => needles.some((n) => s.toLowerCase().includes(String(n).toLowerCase())))
    if (hitSentence) return truncate(hitSentence.trim(), maxLen)
  }
  return truncate(primary, maxLen)
}

function truncate(s, n) {
  const arr = [...s]
  if (arr.length <= n) return s
  return arr.slice(0, n).join('') + '…'
}
