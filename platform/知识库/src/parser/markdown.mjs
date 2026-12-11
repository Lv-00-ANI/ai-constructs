/**
 * Markdown 解析器：把一个 .md 文件转成规范 Doc（见 contracts/types.mjs）。
 *
 * 只做「结构提取」，不做 HTML 转换 —— HTML 由渲染器负责。
 * 这样同一份解析结果可以同时喂给：语法校验、检索索引、静态站点、HTTP 接口。
 *
 * 提取内容：
 *   - YAML frontmatter（含行号偏移，供校验器精确报错）
 *   - 双语分节（## 中文 / ## English，按 config.i18n.sections 识别）
 *   - [[wikilink]] 引用（含 | 别名 与 # 锚点）
 *   - LaTeX 公式块（$$..$$、$..$、\(..\)、\[..\]），记录定界符与行号
 *   - 标题结构、列表项，供双语对齐校验使用
 */

import { parseYaml } from './yaml.mjs'

export const DEFAULT_LANGS = { zh: '中文', en: 'English' }

/**
 * 解析 Markdown 源文本。
 * @param {string} source
 * @param {{ id: string, path: string, langSections?: Record<string,string> }} meta
 */
export function parseMarkdown(source, meta) {
  const langSections = meta.langSections ?? DEFAULT_LANGS
  const text = String(source).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const lines = text.split('\n')

  // ---------- frontmatter ----------
  let fm = {}
  let fmErrors = []
  let bodyStart = 0
  let fmLineOffset = 1
  if (lines[0] !== undefined && lines[0].trim() === '---') {
    let end = -1
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === '---' || lines[i].trim() === '...') { end = i; break }
    }
    if (end === -1) {
      fmErrors.push({ line: 1, message: 'frontmatter 缺少结束分隔线 ---' })
    } else {
      const fmText = lines.slice(1, end).join('\n')
      const res = parseYaml(fmText, 2)
      fm = res.data
      fmErrors = res.errors
      bodyStart = end + 1
      fmLineOffset = end + 2 // 正文第一行对应的文件行号
    }
  }

  const bodyLines = lines.slice(bodyStart)
  const body = bodyLines.join('\n')

  // ---------- 双语分节 ----------
  const sections = {}
  const sectionRanges = {}
  {
    let current = null
    let buf = []
    let startLine = 0
    const flush = (endIdx) => {
      if (current) {
        sections[current] = buf.join('\n').trim()
        sectionRanges[current] = { start: startLine + fmLineOffset, end: endIdx + fmLineOffset }
      }
      buf = []
    }
    for (let i = 0; i < bodyLines.length; i++) {
      const ln = bodyLines[i]
      const h2 = /^##\s+(.+?)\s*#*\s*$/.exec(ln)
      if (h2) {
        const heading = h2[1].trim()
        const lang = detectLang(heading, langSections)
        // 只把「恰好等于分节名」的 H2 当作语言分节
        if (lang) {
          flush(i - 1)
          current = lang
          startLine = i + 1
          continue
        }
      }
      if (current) buf.push(ln)
    }
    flush(bodyLines.length - 1)
  }

  // ---------- 引用 ----------
  const refs = extractWikilinks(body, fmLineOffset)

  // ---------- 公式 ----------
  const math = extractMath(body, fmLineOffset)

  // ---------- 标题与结构键（双语对齐校验用） ----------
  const structure = {}
  for (const lang of Object.keys(sections)) {
    structure[lang] = extractStructureKeys(sections[lang])
  }

  const fmTitles = normalizeTitles(fm.titles ?? fm.title)
  const stats = countText(body)

  return {
    id: meta.id,
    path: meta.path,
    type: String(fm.type ?? 'term'),
    titles: fmTitles,
    aliases: normalizeList(fm.aliases),
    abbr: normalizeList(fm.abbr),
    categories: normalizeList(fm.categories ?? fm.category),
    tags: normalizeList(fm.tags),
    langs: normalizeList(fm.lang),
    status: String(fm.status ?? 'draft'),
    updated: fm.updated ? String(fm.updated) : null,
    sources: normalizeList(fm.sources ?? fm.source),
    summary: fm.summary ? String(fm.summary) : null,
    frontmatter: fm,
    frontmatterErrors: fmErrors,
    frontmatterEnd: fmLineOffset - 1,
    sections,
    sectionRanges,
    structure,
    refs,
    math,
    body,
    bytes: Buffer.byteLength(text, 'utf8'),
    cjkCount: stats.cjk,
    wordCount: stats.words,
    lineCount: lines.length,
  }
}

/** 判断某个 H2 标题是否是语言分节，返回语言码或 null。 */
export function detectLang(heading, langSections) {
  const h = heading.trim().toLowerCase()
  for (const [code, label] of Object.entries(langSections)) {
    if (h === String(label).toLowerCase()) return code
  }
  // 允许直接写语言码
  if (Object.prototype.hasOwnProperty.call(langSections, h)) return h
  return null
}

function normalizeTitles(v) {
  const out = { zh: '', en: '' }
  if (v == null) return out
  if (typeof v === 'string') { out.zh = v.trim(); return out }
  if (typeof v === 'object') {
    for (const [k, val] of Object.entries(v)) {
      if (val != null) out[k] = String(val).trim()
    }
  }
  return out
}

function normalizeList(v) {
  if (v == null) return []
  if (Array.isArray(v)) return v.filter((x) => x != null && x !== '').map((x) => String(x).trim())
  const s = String(v).trim()
  return s === '' ? [] : [s]
}

/**
 * 抽取 [[目标]] / [[目标|显示]] / [[目标#锚点]]。
 *
 * 必须排除的三种出现位置（都是「示例」而非「真实链接」）：
 *   - 代码围栏内
 *   - 行内代码 `...` 内
 *   - HTML 注释 <!-- ... --> 内
 * 漏掉任何一种，说明文字里的语法示例都会被当成断链报错。
 */
export function extractWikilinks(body, lineOffset = 1) {
  const refs = []
  const src = String(body)

  // 先把不该解析的区域替换成等长空白（保留行号与列位置）
  const blank = (m) => m.replace(/[^\n]/g, ' ')
  let masked = src
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/```[\s\S]*?```/g, blank)
    .replace(/~~~[\s\S]*?~~~/g, blank)
    .replace(/`[^`\n]+`/g, blank)

  const lines = masked.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i]
    const re = /\[\[([^\]|\n]+?)(?:\|([^\]\n]*))?\]\]/g
    let m
    while ((m = re.exec(ln)) !== null) {
      const raw = m[1].trim()
      if (!raw) continue
      const [target, anchor = ''] = raw.split('#')
      refs.push({
        kind: 'wikilink',
        target: target.trim(),
        anchor: anchor.trim(),
        display: (m[2] ?? '').trim() || target.trim(),
        line: i + lineOffset,
      })
    }
  }
  return refs
}

/**
 * 抽取 LaTeX 公式。按出现顺序记录，支持：
 *   $$ ... $$（跨行）  $...$（单行）  \[ ... \]  \( ... \)
 * 转义 \$ 不计。代码块内不计。
 */
export function extractMath(body, lineOffset = 1) {
  const out = []
  const lines = body.split('\n')
  let inFence = false
  let block = null

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i]
    // 代码围栏：围栏内的 $ 不是公式
    if (!block && /^\s*(```|~~~)/.test(ln)) { inFence = !inFence; continue }
    if (inFence) continue

    // ---- 承接跨行的块级公式 ----
    let idx = 0
    if (block) {
      const closeIdx = ln.indexOf(block.close)
      if (closeIdx < 0) {
        block.source += '\n' + ln
        continue
      }
      block.source += (block.source ? '\n' : '') + ln.slice(0, closeIdx)
      block.endLine = i + lineOffset
      const closeLen = block.close.length
      out.push(finish(block))
      block = null
      idx = closeIdx + closeLen
    }

    while (idx < ln.length) {
      const rest = ln.slice(idx)
      // 转义的 \$ 不是公式定界符
      if (rest.startsWith('\\$')) { idx += 2; continue }

      let open = null
      if (rest.startsWith('$$')) open = { open: '$$', close: '$$', display: true }
      else if (rest.startsWith('\\[')) open = { open: '\\[', close: '\\]', display: true }
      else if (rest.startsWith('\\(')) open = { open: '\\(', close: '\\)', display: false }
      else if (rest.startsWith('$')) open = { open: '$', close: '$', display: false }

      if (!open) {
        // 找下一个可能的起点
        const nxt = rest.search(/\\\$/g.test(rest) ? /(\$|\\\[|\\\()/ : /(\$|\\\[|\\\()/)
        if (nxt < 0) break
        idx += nxt
        continue
      }

      if (open.open === '$$' || open.open === '\\[') {
        // 可能跨行
        const after = rest.slice(open.open.length)
        const closeIdx = findClose(after, open.close)
        if (closeIdx >= 0) {
          out.push(finish({
            delimiter: open.open,
            close: open.close,
            display: true,
            source: after.slice(0, closeIdx),
            startLine: i + lineOffset,
            endLine: i + lineOffset,
          }))
          idx += open.open.length + closeIdx + open.close.length
          continue
        }
        block = {
          delimiter: open.open,
          close: open.close,
          display: true,
          source: after,
          startLine: i + lineOffset,
          endLine: i + lineOffset,
        }
        idx = ln.length
        continue
      }

      // 行内 $ / \(
      if (open.open === '\\(') {
        const after = rest.slice(2)
        const closeIdx = findClose(after, '\\)')
        if (closeIdx >= 0) {
          out.push(finish({
            delimiter: '\\(',
            close: '\\)',
            display: false,
            source: after.slice(0, closeIdx),
            startLine: i + lineOffset,
            endLine: i + lineOffset,
          }))
          idx += 2 + closeIdx + 2
          continue
        }
        idx += 2
        continue
      }

      // 行内 $...$：排除空式；找未被转义的闭合 $
      const after = rest.slice(1)
      const closeIdx = findClose(after, '$')
      if (closeIdx <= 0) { idx += 1; continue }
      out.push(finish({
        delimiter: '$',
        close: '$',
        display: false,
        source: after.slice(0, closeIdx),
        startLine: i + lineOffset,
        endLine: i + lineOffset,
      }))
      idx += 1 + closeIdx + 1
    }
  }

  if (block) {
    // 未闭合：作为一条记录交回，由校验器判定
    block.endLine = lines.length - 1 + lineOffset
    block.unclosed = true
    out.push(finish(block))
  }
  return out
}

/**
 * 在公式体内查找闭合定界符。
 * 关键点：公式里 \[ \] 不是转义的方括号（LaTeX 就是这么写的），
 * 所以只把 \\ 后跟定界符首字符的情况视为被转义（例如 \$ 或 \) ）。
 * 对 $ 定界符而言，\\\\ 后跟任意字符都跳过，避免把 \\$ 当成闭合。
 */
function findClose(text, close) {
  for (let k = 0; k < text.length; k++) {
    const ch = text[k]
    if (ch === '\\') {
      if (close === '\\]') {
        // 只有 \] 本身是闭合；\{ 之类的 \ + [ 不是
        if (text.startsWith(close, k)) return k
        k++
        continue
      }
      if (close === '\\)') {
        if (text.startsWith(close, k)) return k
        k++
        continue
      }
      k++
      continue
    }
    if (text.startsWith(close, k)) return k
  }
  return -1
}

function finish(b) {  return {
    delimiter: b.delimiter,
    display: b.display,
    source: b.source.trim(),
    startLine: b.startLine,
    endLine: b.endLine,
    unclosed: Boolean(b.unclosed),
  }
}

/**
 * 提取结构键，用于双语对齐校验。
 *
 * 一个键位代表「这一段应该在中英两侧都出现」：
 *   heading   H3~H6 标题
 *   list-bold 加粗的列表项（**性质**：...）
 *   bold      以加粗开头的段落（**定义**：...）
 *   list-item 普通列表项（用于统计条目数，见 structureCounts）
 *
 * 加粗键用其文本作为键；普通列表项没有稳定键，只计数。
 */
export function extractStructureKeys(sectionMarkdown) {
  const keys = []
  const lines = String(sectionMarkdown).split('\n')
  let inFence = false
  for (const ln of lines) {
    if (/^\s*(```|~~~)/.test(ln)) { inFence = !inFence; continue }
    if (inFence) continue
    let m = /^#{3,6}\s+(.+?)\s*#*\s*$/.exec(ln)
    if (m) { keys.push({ kind: 'heading', key: clean(m[1]) }); continue }
    m = /^\s*(?:[-*+]|\d+\.)\s+\*\*(.+?)\*\*/.exec(ln)
    if (m) { keys.push({ kind: 'list-bold', key: clean(m[1]) }); continue }
    m = /^\*\*(.+?)\*\*/.exec(ln)
    if (m) { keys.push({ kind: 'bold', key: clean(m[1]) }); continue }
    if (/^\s*(?:[-*+]|\d+\.)\s+\S/.test(ln)) { keys.push({ kind: 'list-item', key: '' }); continue }
  }
  return keys
}

/**
 * 结构计数：键位数与列表项数分开统计。
 * 双语校验比较这两个数，任一对不上都说明有一侧漏写了内容。
 */
export function structureCounts(keys) {
  const list = keys ?? []
  return {
    total: list.length,
    keyed: list.filter((k) => k.kind !== 'list-item').length,
    items: list.filter((k) => k.kind === 'list-item').length,
  }
}

function clean(s) {
  return String(s).replace(/[*_`]/g, '').replace(/::\s*$/, '').trim()
}

function countText(body) {
  const cjk = (body.match(/[\u3400-\u9FFF\uF900-\uFAFF]/g) ?? []).length
  const words = (body.match(/[A-Za-z][A-Za-z'’-]*/g) ?? []).length
  return { cjk, words }
}

/**
 * 由 Doc 生成检索用的纯文本字段（去掉 Markdown 标记，保留公式 LaTeX 源码）。
 * 索引器和向量都消费这个函数，保证「索引看到的内容」与「页面呈现的内容」一致。
 *
 * 关键约束：剥 Markdown 标记时必须保护公式块。
 * 公式内部的 _ ^ \ { } 都是 LaTeX 语法，若被当成斜体标记剥掉，
 * 「$\int_{-\infty}$」会退化成「$\int {-\infty}$」，摘要与索引都会失真。
 * 故先把公式替换成占位符，剥完标记后再换回。
 */
export function docToPlainFields(doc) {
  const stripMarkdown = (s) => {
    let text = String(s ?? '')
    const holes = []
    // 1) 保护公式（含跨行块级公式）
    text = text.replace(/\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\$[^$\n]+\$|\\\([\s\S]*?\\\)/g, (m) => {
      holes.push(m)
      return `\u0000${holes.length - 1}\u0000`
    })
    // 2) 剥 Markdown 标记（此刻文本里已无 LaTeX 语法）
    text = text
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/\[\[([^\]|\n]+?)(?:\|([^\]\n]*))?\]\]/g, (_, t, alias) => (alias ? `${alias} ${t}` : t))
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/^\s{0,3}#{1,6}\s+/gm, '')
      .replace(/^\s{0,3}[-*+]\s+/gm, '')
      .replace(/\*\*|__/g, '')
      .replace(/(^|[^\w])[*_~`>]+/g, '$1')
      .replace(/\s+/g, ' ')
      .trim()
    // 3) 还原公式
    return text.replace(/\u0000(\d+)\u0000/g, (_, i) => holes[Number(i)])
  }

  const zhBody = stripMarkdown(doc.sections?.zh ?? '')
  const enBody = stripMarkdown(doc.sections?.en ?? '')
  const mathText = (doc.math ?? []).map((m) => m.source).join(' ')
  const aliases = [...(doc.aliases ?? []), ...(doc.abbr ?? [])].join(' ')

  return {
    zh: zhBody,
    en: enBody,
    math: mathText,
    aliases,
    titleZh: doc.titles?.zh ?? '',
    titleEn: doc.titles?.en ?? '',
    all: [
      doc.titles?.zh, doc.titles?.en, aliases,
      ...(doc.tags ?? []), zhBody, enBody, mathText,
    ].filter(Boolean).join('\n'),
  }
}
