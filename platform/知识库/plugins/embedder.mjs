/**
 * 离线向量器（local-hash-tfidf）。
 *
 * 目标：零下载、零外部依赖、可完全离线重建，同时让中英文共享同一向量空间。
 *
 * 算法：
 *   1. 分词：英文按词（小写 + 简单词干化），中文按「字 + 二字组」切分
 *      —— 中文不引入词典分词，用二字组覆盖绝大部分术语形态，且对未登录词稳健。
 *   2. 特征：TF（对数压缩）× IDF（逆文档频率）× 子线性规范化。
 *   3. 哈希：把每个特征哈希到 dim 个桶之一，符号哈希（signed hashing）降低冲突偏差。
 *   4. L2 归一化：余弦相似度即点积。
 *
 * 这是「语义近似」而非神经语义：它对同根词、缩写展开、中英对照有一定的
 * 跨语言能力（因为标题/别名两种语言都会进入同一向量），但不理解同义改写。
 * 词条通路与关键词通路负责补足这一点；未来换成神经 embedding 只需实现同样的四个成员。
 */
import { createHash } from 'node:crypto'

const STOPWORDS_ZH = new Set(['的', '了', '和', '与', '及', '或', '在', '是', '为', '对', '上', '下', '中', '这', '那', '一个', '一种', '可以', '我们', '它'])
const STOPWORDS_EN = new Set(['the', 'a', 'an', 'of', 'to', 'and', 'or', 'in', 'on', 'for', 'is', 'are', 'be', 'by', 'with', 'as', 'that', 'this', 'it', 'we', 'can'])

/** 极轻量英文词干化：只处理 -s/-es/-ing/-ed，避免引入词干库。 */
function stemEn(w) {
  if (w.length <= 3) return w
  if (w.endsWith('ies') && w.length > 4) return w.slice(0, -3) + 'y'
  if (w.endsWith('sses')) return w.slice(0, -2)
  if (w.endsWith('ing') && w.length > 5) return w.slice(0, -3)
  if (w.endsWith('ed') && w.length > 4) return w.slice(0, -2)
  if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us')) return w.slice(0, -1)
  return w
}

export function tokenize(text) {
  const tokens = []
  const s = String(text ?? '')
  // 英文与数字
  for (const m of s.matchAll(/[A-Za-z][A-Za-z'’-]*|\d+(?:\.\d+)?/g)) {
    const raw = m[0].toLowerCase().replace(/[’']s$/, '')
    if (STOPWORDS_EN.has(raw)) continue
    const stem = stemEn(raw)
    if (stem.length < 2) continue
    tokens.push(stem)
  }
  // 中文：字 + 二元组
  const cjkRuns = s.match(/[\u3400-\u9FFF\uF900-\uFAFF]+/g) ?? []
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length; i++) {
      const ch = run[i]
      if (STOPWORDS_ZH.has(ch)) continue
      tokens.push(ch)
      if (i + 1 < run.length) {
        const bi = run.slice(i, i + 2)
        if (!STOPWORDS_ZH.has(bi)) tokens.push(bi)
      }
    }
  }
  return tokens
}

/** 32 位无符号哈希（FNV-1a），带符号位。 */
function hash32(s) {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h >>> 0
}

export default {
  name: 'local-hash-tfidf',
  dim: 4096,
  _idf: null,
  _df: null,
  _n: 0,

  configure(opts = {}) {
    if (opts.dim) this.dim = opts.dim
    return this
  },

  /** 用文档集统计 IDF（必须在 embed 之前调用一次）。 */
  fit(texts) {
    const df = new Map()
    for (const t of texts) {
      const seen = new Set(tokenize(t))
      for (const tok of seen) df.set(tok, (df.get(tok) ?? 0) + 1)
    }
    this._df = df
    this._n = texts.length
    return this
  },

  embed(texts) {
    if (!this._df) this.fit(texts)
    const dim = this.dim
    const n = Math.max(this._n, 1)
    return texts.map((text) => {
      const vec = new Float32Array(dim)
      const tf = new Map()
      for (const tok of tokenize(text)) tf.set(tok, (tf.get(tok) ?? 0) + 1)
      for (const [tok, count] of tf) {
        const df = this._df.get(tok) ?? 1
        const idf = Math.log(1 + n / df)
        const w = (1 + Math.log(count)) * idf
        const h = hash32(tok)
        const idx = h % dim
        const sign = (h >>> 31) & 1 ? -1 : 1
        vec[idx] += sign * w
      }
      let norm = 0
      for (let i = 0; i < dim; i++) norm += vec[i] * vec[i]
      norm = Math.sqrt(norm)
      if (norm > 0) for (let i = 0; i < dim; i++) vec[i] /= norm
      return vec
    })
  },

  /**
   * 指纹：dim + 哈希算法 + 分词规则版本。
   * 任何影响向量空间的改动都必须让指纹变化，索引器据此决定是否全量重建。
   */
  fingerprint() {
    const h = createHash('sha256')
    h.update(`local-hash-tfidf|dim=${this.dim}|tok=v1|hash=fnv1a|tf=log|idf=1+n/df`)
    return h.digest('hex').slice(0, 16)
  },
}
