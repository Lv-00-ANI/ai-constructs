/**
 * 文档集加载：把 content/ 下所有 .md 读入并解析为 Doc[]。
 *
 * 约定：
 *   - 路径即 ID：content/math/mean-value-theorem.md → id = math/mean-value-theorem
 *   - 以 _ 开头的文件仍是正式页面（如 _index.md、_category.md），
 *     其 type 由 frontmatter 指定；_meta/ 目录是元数据，不进入文档集。
 *   - 中文文件名与英文文件名都允许；ID 用相对路径保证唯一。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep, extname } from 'node:path'
import { parseMarkdown } from '../parser/markdown.mjs'

const SKIP_DIRS = new Set(['_meta', 'node_modules', '.git', 'index', 'site', '.dsh-kb'])

/**
 * @param {string} contentRoot 绝对路径
 * @param {{ langSections?: Record<string,string> }} opts
 * @returns {{ docs: Doc[], metaPages: object[], errors: object[] }}
 */
export function loadDocs(contentRoot, opts = {}) {
  const docs = []
  const metaPages = []
  const errors = []
  const files = walk(contentRoot, contentRoot)

  for (const abs of files) {
    const rel = relative(contentRoot, abs).split(sep).join('/')
    const id = rel.replace(/\.md$/i, '')
    const isMeta = rel.startsWith('_meta/')
    let raw
    try {
      raw = readFileSync(abs, 'utf8')
    } catch (err) {
      errors.push({ file: rel, line: 1, message: `读取失败: ${err.message}` })
      continue
    }
    let doc
    try {
      doc = parseMarkdown(raw, {
        id,
        path: `content/${rel}`,
        langSections: opts.langSections,
      })
    } catch (err) {
      errors.push({ file: rel, line: 1, message: `解析失败: ${err.message}` })
      continue
    }
    doc.dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : ''
    doc.fileName = rel.slice(rel.lastIndexOf('/') + 1)
    doc.mtime = statSync(abs).mtimeMs
    if (isMeta) metaPages.push(doc)
    else docs.push(doc)
  }

  docs.sort((a, b) => a.id.localeCompare(b.id))
  metaPages.sort((a, b) => a.id.localeCompare(b.id))
  return { docs, metaPages, errors }
}

function walk(root, dir) {
  const out = []
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const ent of entries) {
    const abs = join(dir, ent.name)
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue
      out.push(...walk(root, abs))
    } else if (ent.isFile() && /\.md$/i.test(ent.name)) {
      out.push(abs)
    }
  }
  return out
}

/** 给定 id 找到按标题/别名的精确匹配（词条通路的基础数据源）。 */
export function buildAliasIndex(docs) {
  /** @type {Map<string, {id: string, field: string, weight: number}>} */
  const map = new Map()
  const put = (key, id, field, weight) => {
    const k = normalizeTerm(key)
    if (!k) return
    // 同一别名只保留权重最高的一条
    const prev = map.get(k)
    if (!prev || prev.weight < weight) map.set(k, { id, field, weight })
  }
  for (const d of docs) {
    put(d.titles?.zh, d.id, 'title.zh', 3)
    put(d.titles?.en, d.id, 'title.en', 3)
    for (const a of d.aliases ?? []) put(a, d.id, 'alias', 2)
    for (const a of d.abbr ?? []) put(a, d.id, 'abbr', 2)
    // 文件名本身也是可检索名称
    put(d.fileName?.replace(/\.md$/i, ''), d.id, 'filename', 1.5)
  }
  return map
}

/** 词条归一化：大小写、全半角、空白、常见复数、连字符 → 单一键。 */
export function normalizeTerm(s) {
  if (s == null) return ''
  let t = String(s).normalize('NFKC').trim().toLowerCase()
  t = t.replace(/[\s_]+/g, ' ')
  t = t.replace(/[-–—]+/g, ' ')
  t = t.replace(/[（）()]/g, '')
  t = t.replace(/\s+/g, ' ').trim()
  return t
}
