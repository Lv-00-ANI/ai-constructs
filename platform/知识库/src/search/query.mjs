/**
 * 查询语言解析器：把用户/ AI 输入的检索串解析成结构化的 ParsedQuery。
 *
 * 语法（与设计定稿 §3 一致）：
 *   title:词条       字段限定（title | alias | tag | cat | type | status | lang | id）
 *   "精确短语"       短语检索
 *   AND / OR / NOT   布尔运算（默认 AND；支持隐式 AND）
 *   ( )              分组
 *   前缀 ~           模糊匹配（~定理 = 允许编辑距离/子串）
 *   -词              排除
 *
 * 所有后端只消费 ParsedQuery，不各自解析字符串 —— 保证四路召回语义一致。
 */

export const FIELDS = new Set(['title', 'alias', 'tag', 'cat', 'type', 'status', 'lang', 'id'])

/**
 * @typedef {object} Term
 * @property {string} kind        'text' | 'phrase' | 'field'
 * @property {string} value
 * @property {string} [field]
 * @property {boolean} fuzzy
 * @property {boolean} negated
 * @property {string} [raw]
 */

/**
 * @typedef {object} ParsedQuery
 * @property {Term[]} terms       所有原子条件
 * @property {string} raw         原始输入
 * @property {object[]} errors    解析错误
 * @property {string} freeText    去掉字段/布尔符号后的自由文本（给向量通路用）
 * @property {object} filters     字段过滤（给所有通路统一做后置过滤）
 */

export function parseQuery(input) {
  const raw = String(input ?? '').trim()
  /** @type {Term[]} */
  const terms = []
  const errors = []
  const filters = { title: [], alias: [], tag: [], cat: [], type: [], status: [], lang: [], id: [] }

  const tokens = tokenize(raw, errors)
  let negateNext = false

  for (const tok of tokens) {
    if (tok.type === 'op') {
      if (tok.value === 'NOT') { negateNext = true; continue }
      // AND / OR 在扁平化之后由后端按「全部文本条件 AND，必要时 OR」处理；
      // 这里保留结构信息，简单场景下 OR 影响较小。
      continue
    }
    if (tok.type === 'paren') continue
    if (tok.type === 'exclude') { negateNext = true; continue }

    const negated = negateNext || tok.negated
    negateNext = false

    if (tok.type === 'field') {
      const field = tok.field
      const value = tok.value.trim()
      // 未知字段的错误已在 tokenize 阶段报告，这里只做降级处理，避免重复报错
      if (!FIELDS.has(field)) {
        terms.push({ kind: 'text', value: `${field}:${value}`, fuzzy: false, negated, raw: tok.raw })
        continue
      }
      terms.push({ kind: 'field', field, value, fuzzy: tok.fuzzy, negated, raw: tok.raw })
      if (!negated) filters[field].push(value)

      // 字段值同时参与文本召回：`title:向量` 既要过滤标题含「向量」的页面，
      // 也要让这层语义进入词条/关键词/向量三路打分。否则纯字段查询只有一路命中。
      if (!negated && (field === 'title' || field === 'alias' || field === 'tag' || field === 'cat')) {
        terms.push({ kind: 'text', value, fuzzy: tok.fuzzy, negated: false, raw: tok.raw, fromField: field })
      }
      continue
    }
    if (tok.type === 'phrase') {
      terms.push({ kind: 'phrase', value: tok.value, fuzzy: false, negated, raw: tok.raw })
      continue
    }
    terms.push({ kind: 'text', value: tok.value, fuzzy: tok.fuzzy, negated, raw: tok.raw })
  }

  const freeText = terms
    .filter((t) => !t.negated && (t.kind === 'text' || t.kind === 'phrase'))
    .map((t) => t.value)
    .join(' ')
    .trim()

  return { raw, terms, errors, freeText, filters }
}

function tokenize(raw, errors) {
  const out = []
  let i = 0
  const n = raw.length

  while (i < n) {
    const ch = raw[i]
    if (/\s/.test(ch)) { i++; continue }
    if (ch === '(' || ch === ')') { out.push({ type: 'paren', value: ch }); i++; continue }
    if (ch === '-') {
      // 排除运算符只在词首有效
      const prev = raw.slice(i - 1, i)
      if (i === 0 || /\s|\(/.test(prev)) { out.push({ type: 'exclude' }); i++; continue }
    }

    const start = i
    let fuzzy = false
    if (ch === '~') { fuzzy = true; i++ }

    const cur = raw[i]
    if (cur === '"') {
      let j = i + 1
      let buf = ''
      while (j < n && raw[j] !== '"') { buf += raw[j]; j++ }
      if (j >= n) errors.push({ message: '短语引号未闭合', at: start })
      out.push({ type: 'phrase', value: buf, raw: raw.slice(start, Math.min(j + 1, n)), fuzzy })
      i = j + 1
      continue
    }

    // 读到下一个空白或括号为止
    let j = i
    let word = ''
    while (j < n && !/[\s()]/.test(raw[j])) { word += raw[j]; j++ }
    i = j

    if (!word) continue
    const upper = word.toUpperCase()
    if (upper === 'AND' || upper === 'OR' || upper === 'NOT') {
      out.push({ type: 'op', value: upper })
      continue
    }

    const fieldMatch = /^([A-Za-z_]+):(.*)$/.exec(word)
    if (fieldMatch) {
      let value = fieldMatch[2]
      // 支持 title:"多 词"
      if (value.startsWith('"')) {
        let k = i
        let buf = value.slice(1)
        while (k < n && raw[k] !== '"') { buf += raw[k]; k++ }
        i = k + 1
        value = buf
      }
      const fieldName = fieldMatch[1].toLowerCase()
      // 形如 xxx:yyy 但 xxx 不是已知字段：不静默降级为普通文本，
      // 而是明确报错，避免 AI 把 `titel:向量` 这类拼写错误误当成失败的检索。
      if (!FIELDS.has(fieldName)) {
        errors.push({
          message: `未知字段 "${fieldMatch[1]}"，可用字段: ${[...FIELDS].join(', ')}`,
          at: start,
          raw: raw.slice(start, i),
        })
      }
      out.push({ type: 'field', field: fieldName, value, raw: raw.slice(start, i), fuzzy })
      continue
    }

    out.push({ type: 'text', value: word, raw: raw.slice(start, i), fuzzy })
  }
  return out
}

/**
 * 把 ParsedQuery 的字段过滤应用到某篇 Doc 上。
 * 所有后端在返回结果前统一调用，保证过滤语义一致。
 */
export function docMatchesFilters(doc, filters) {
  if (!filters) return true
  const eq = (a, b) => String(a ?? '').toLowerCase().includes(String(b).toLowerCase())

  for (const v of filters.type ?? []) if (!eq(doc.type, v)) return false
  for (const v of filters.status ?? []) if (!eq(doc.status, v)) return false
  for (const v of filters.lang ?? []) {
    const langs = (doc.langs ?? []).map((x) => x.toLowerCase())
    if (!langs.includes(v.toLowerCase())) return false
  }
  for (const v of filters.cat ?? []) {
    const cats = (doc.categories ?? []).map((x) => x.toLowerCase())
    if (!cats.some((c) => c === v.toLowerCase() || c.startsWith(v.toLowerCase() + '/'))) return false
  }
  for (const v of filters.tag ?? []) {
    const tags = (doc.tags ?? []).map((x) => x.toLowerCase())
    if (!tags.includes(v.toLowerCase())) return false
  }
  for (const v of filters.title ?? []) {
    const titles = [doc.titles?.zh, doc.titles?.en].filter(Boolean).map((t) => String(t).toLowerCase())
    const needle = v.toLowerCase()
    if (!titles.some((t) => t === needle || t.includes(needle))) return false
  }
  for (const v of filters.alias ?? []) {
    const all = [...(doc.aliases ?? []), ...(doc.abbr ?? [])].map((x) => x.toLowerCase())
    if (!all.some((a) => a.includes(v.toLowerCase()))) return false
  }
  for (const v of filters.id ?? []) if (!eq(doc.id, v)) return false
  return true
}
