/**
 * 静态站点渲染器（renderer 契约实现）。
 *
 * 产物结构（site/）：
 *   index.html                首页 / 总目录
 *   <id>.html                 每个页面的预渲染 HTML
 *   search.html               检索页（客户端查询预构建索引）
 *   search-index.json         客户端检索用的倒排/向量数据
 *   category/<path>.html      分类页
 *   tag/<tag>.html            标签页
 *   _build-report.html        构建报告（问题清单、公式回退清单、检索统计）
 *   assets/style.css          CSS
 *   assets/katex/…            KaTeX 样式与字体（离线可用）
 *   assets/mjax.css           MathJax 样式（仅当存在回退公式时生成）
 *
 * 「无 JS 也可读」：所有页面内容在构建期静态生成；检索页是需要 JS 的唯一页面，
 * 且只依赖同目录的 search-index.json（file:// 下同样可用）。
 */
import {
  mkdirSync, writeFileSync, rmSync, existsSync, cpSync, readFileSync,
} from 'node:fs'
import { join, dirname, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderMarkdown, renderInline, escapeHtml, slugify } from './markdown-html.mjs'
import { MathRenderer } from './math.mjs'
import { resolveRef } from '../../plugins/graph.mjs'
import { normalizeTerm } from '../parser/loader.mjs'
import { docToPlainFields } from '../parser/markdown.mjs'

const here = dirname(fileURLToPath(import.meta.url))

export default {
  name: 'builtin:static-html',
  async render(ctx) {
    return buildSite(ctx)
  },
}

export async function buildSite(ctx) {
  const { docs, config, siteRoot, root, issues, stats, whitelist } = ctx
  const outDir = siteRoot
  if (existsSync(outDir)) rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })

  const math = new MathRenderer(root)
  const byId = new Map(docs.map((d) => [d.id, d]))
  const nameToId = buildNameIndex(docs)

  // ---- 1. 探测需要 MathJax 回退的公式，决定是否加载 MathJax ----
  // 只做探测（不产出 HTML），用于提前判断是否引入 MathJax 引擎；
  // 真正的样式落在下面「先渲染、后取样式」阶段处理。
  const probeList = docs.map((d) => ({ md: `${d.sections?.zh ?? ''}\n${d.sections?.en ?? ''}`, file: d.path }))
  const needFallback = math.hasKatex ? math.probe(probeList) : []
  if (needFallback.length) await math.ensureMathJax()

  // ---- 2. 静态资源（与公式样式无关的部分）----
  const assets = join(outDir, 'assets')
  mkdirSync(assets, { recursive: true })
  cpSync(join(here, 'style.css'), join(assets, 'style.css'))
  if (math.hasKatex && math.katexDist) {
    cpSync(math.katexDist, join(assets, 'katex'), { recursive: true })
  }
  writeFileSync(join(assets, 'search.js'), readFileSync(join(here, 'client-search.js'), 'utf8'), 'utf8')

  // ---- 3. 反向链接 ----
  const backlinks = computeBacklinks(docs, nameToId, byId)

  // ---- 4. 导航（目录树） ----
  const nav = buildNav(docs, config)

  // ---- 5. 先在内存里渲染全部页面 ----
  // 顺序原因：MathJax 的字体样式是在公式渲染完成后才可提取的，
  // 因此必须「先渲染、后取样式、最后统一落盘」；否则回退公式会没有字体样式。
  const pageFiles = []
  const pending = []
  for (const doc of docs) {
    const html = renderDocPage(doc, { math, byId, nameToId, backlinks, nav, config, needFallback })
    const rel = `${doc.id}.html`
    pending.push({ rel, html })
    pageFiles.push({ id: doc.id, rel })
  }

  pending.push({ rel: 'index.html', html: renderIndexPage({ docs, nav, config }) })
  pending.push(...renderCategoryPages({ docs, nav, config }))
  pending.push(...renderTagPages({ docs, nav }))
  pending.push({ rel: 'search.html', html: renderSearchPage({ nav }) })
  pending.push({
    rel: '_build-report.html',
    html: renderReportPage({ issues, stats, math, needFallback, docs, nav, whitelist, config }),
  })

  // ---- 6. 此时 MathJax 已渲染过公式，可以提取字体样式 ----
  const filesWithMathJax = pending.filter((p) => p.html.includes('<mjx-container'))
  let mjStyles = ''
  if (math.mathjax && filesWithMathJax.length) {
    mjStyles = math.getMathJaxStyles()
    if (!mjStyles.trim()) mjStyles = math.getMathJaxFallbackStyles()
    writeFileSync(join(assets, 'mjax.css'), mjStyles, 'utf8')
    // 只有包含 MathJax 公式的页面才引入该样式表
    for (const p of filesWithMathJax) {
      p.html = p.html.replace('__MJAX_CSS__', '') // 占位符已在 htmlShell 里替换
    }
  }

  // ---- 7. 落盘 ----
  for (const p of pending) {
    const abs = join(outDir, p.rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, p.html, 'utf8')
  }

  // ---- 8. 检索索引 ----
  const searchIndex = buildClientSearchIndex(docs, math, config)
  writeFileSync(join(outDir, 'search-index.json'), JSON.stringify(searchIndex), 'utf8')

  return {
    pages: pending.length,
    math: math.stats,
    fallback: needFallback.length,
    katex: math.hasKatex,
    mathjax: Boolean(math.mathjax),
    mathjaxStyles: mjStyles ? mjStyles.length : 0,
    mathjaxPages: filesWithMathJax.length,
  }
}

/* ============================ 索引与导航 ============================ */

function buildNameIndex(docs) {
  const map = new Map()
  const put = (name, id) => {
    const k = normalizeTerm(name)
    if (k && !map.has(k)) map.set(k, id)
  }
  for (const d of docs) {
    put(d.titles?.zh, d.id)
    put(d.titles?.en, d.id)
    for (const a of d.aliases ?? []) put(a, d.id)
    put(d.fileName?.replace(/\.md$/i, ''), d.id)
  }
  return map
}

function computeBacklinks(docs, nameToId, byId) {
  const map = new Map()
  for (const d of docs) map.set(d.id, [])
  for (const d of docs) {
    for (const ref of d.refs ?? []) {
      const target = resolveRef(ref.target, nameToId, byId, d)
      if (!target || target === d.id) continue
      const list = map.get(target)
      if (list && !list.includes(d.id)) list.push(d.id)
    }
  }
  return map
}

function buildNav(docs, config) {
  // 分类树：来自 config.categories + 页面实际使用的分类
  const tree = { name: '', label: '', children: new Map(), pages: [] }
  const cfgCats = Object.keys(config.categories ?? {}).filter((k) => k !== '_root' && k)

  const ensure = (path, label) => {
    let node = tree
    for (const part of path.split('/').filter(Boolean)) {
      if (!node.children.has(part)) {
        node.children.set(part, { name: part, label: '', children: new Map(), pages: [] })
      }
      node = node.children.get(part)
      if (label && !node.label) node.label = label
    }
    return node
  }
  for (const c of cfgCats) ensure(c, config.categories[c])

  for (const d of docs) {
    if (d.type === 'index' || d.type === 'category') continue
    for (const c of d.categories ?? []) {
      const node = ensure(c)
      node.pages.push({ id: d.id, title: d.titles?.zh || d.titles?.en || d.id })
    }
  }
  return tree
}

function sortedChildren(node) {
  return [...node.children.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/* ============================ HTML 骨架 ============================ */

/**
 * 生成完整 HTML 文档。
 * @param {object} o
 * @param {string} o.currentFile 当前页面自身的输出路径（如 "cs/向量检索.html"、"category/math.html"），
 *                               所有站内链接与资源路径都由它推导相对位置
 */
function htmlShell({ title, nav, body, currentId, currentFile = 'index.html', extraHead = '', footerNote = '' }) {
  const cssHref = relFrom(currentFile, 'assets/style.css')
  const katexCssHref = relFrom(currentFile, 'assets/katex/katex.min.css')
  const mjHref = relFrom(currentFile, 'assets/mjax.css')
  const head = extraHead.replace(/__MJAX_CSS__/g, mjHref)
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="${escapeHtml(cssHref)}">
<link rel="stylesheet" href="${escapeHtml(katexCssHref)}">
${head}
</head>
<body>
<div class="layout">
${renderSidebar(nav, currentId, currentFile)}
<div class="main">
${body}
<footer class="pagefoot">知识库 · 纯 Markdown 事实源 · LaTeX 公式 · 双语 · 四路混合检索${footerNote ? ' · ' + escapeHtml(footerNote) : ''}</footer>
</div>
</div>
</body>
</html>`
}

function renderSidebar(nav, currentId, currentFile) {
  const links = new Map()
  for (const p of collectPages(nav)) links.set(p.id, p)
  const href = (toFile) => escapeHtml(relFrom(currentFile, toFile))

  const lines = []
  lines.push('<nav class="sidebar">')
  lines.push('<h2>检索 / Search</h2>')
  lines.push(`<ul><li><a href="${href('search.html')}">检索（四路融合）</a></li><li><a href="${href('index.html')}">总目录 / Index</a></li></ul>`)

  lines.push('<h2>分类 / Categories</h2>')
  lines.push('<ul>')
  for (const c of sortedChildren(nav)) {
    lines.push(renderNavNode(c, links, currentId, 0, currentFile, ''))
  }
  lines.push('</ul>')

  const cur = links.get(currentId)
  if (cur) {
    // 当前页面的同级页面
    const siblings = [...links.values()].filter(
      (p) => p.id.split('/').slice(0, -1).join('/') === currentId.split('/').slice(0, -1).join('/') && p.id !== currentId,
    )
    if (siblings.length) {
      lines.push('<h2>同级 / Siblings</h2><ul>')
      for (const s of siblings.slice(0, 30)) {
        lines.push(`<li><a href="${href(pageFile(s.id))}">${escapeHtml(s.title)}</a></li>`)
      }
      lines.push('</ul>')
    }
  }
  lines.push('</nav>')
  return lines.join('\n')
}

function renderNavNode(node, links, currentId, depth, currentFile, parentPath) {
  const label = node.label || node.name
  const path = parentPath ? `${parentPath}/${node.name}` : node.name
  const out = []
  const childNodes = sortedChildren(node)
  const href = (toFile) => escapeHtml(relFrom(currentFile, toFile))

  out.push(`<li class="group"><a href="${href(`category/${path}.html`)}">${escapeHtml(label)}</a></li>`)
  if (childNodes.length) {
    for (const c of childNodes) out.push(renderNavNode(c, links, currentId, depth + 1, currentFile, path))
  }
  for (const p of node.pages.slice(0, 60)) {
    const cls = p.id === currentId ? ' class="current"' : ''
    out.push(`<li${cls}><a href="${href(pageFile(p.id))}">${escapeHtml(p.title)}</a></li>`)
  }
  return out.join('\n')
}

function collectPages(node, acc = []) {
  for (const p of node.pages) acc.push(p)
  for (const c of node.children.values()) collectPages(c, acc)
  return acc
}

/* ============================ 页面渲染 ============================ */

function renderDocPage(doc, env) {
  const { math, byId, nameToId, backlinks, nav, config, needFallback = [] } = env
  const langSections = config.i18n?.sections ?? { zh: '中文', en: 'English' }

  const render = (md, lineBase) => renderMarkdown(md, {
    renderMath: (src, display) => math.render(src, display, { file: doc.path, line: lineBase }),
    resolveLink: (target, anchor) => {
      const id = resolveRef(target, nameToId, byId, doc)
      if (!id) return null
      const rel = relativeHref(doc.id, id)
      return anchor ? `${rel}#${slugify(anchor)}` : rel
    },
  })

  // 正文：按语言节渲染，并给 H2 加语言标记
  let bodyHtml = ''
  const langs = Object.keys(doc.sections ?? {})
  if (langs.length) {
    for (const lang of langs) {
      const md = doc.sections[lang]
      const header = `## ${langSections[lang] ?? lang}\n`
      const rendered = render(header + md, doc.sectionRanges?.[lang]?.start ?? 1)
      // 给该语言节的 H2 加 class
      bodyHtml += rendered.replace(/<h2 id="[^"]*">/, (m) => m.replace('<h2 ', `<h2 class="lang-${lang}" `))
    }
  } else {
    // 没有双语分节时，整篇按正文渲染
    bodyHtml = render(doc.body, doc.frontmatterEnd + 1)
  }

  const title = doc.titles?.zh || doc.titles?.en || doc.id
  const titleEn = doc.titles?.en && doc.titles?.en !== doc.titles?.zh ? doc.titles.en : ''

  // 导语：独立成篇的摘要块，出现在正文之前（借鉴维基百科 lead 的做法）
  const leadText = typeof doc.frontmatter?.lead === 'string' ? doc.frontmatter.lead.trim() : ''
  const leadHtml = leadText
    ? `<div class="lead">${escapeHtml(leadText)}</div>`
    : ''

  const metaParts = []
  if (titleEn) metaParts.push(`<span class="titles-en">${escapeHtml(titleEn)}</span>`)
  if (doc.type) metaParts.push(`<span>${escapeHtml(doc.type)}</span>`)
  if (doc.status) metaParts.push(`<span class="status status-${escapeHtml(doc.status)}">${escapeHtml(doc.status)}</span>`)
  if (doc.updated) metaParts.push(`<span>更新 ${escapeHtml(doc.updated)}</span>`)
  for (const c of doc.categories ?? []) {
    metaParts.push(`<a href="category/${escapeHtml(c)}.html">${escapeHtml(c)}</a>`)
  }
  if (doc.tags?.length) {
    metaParts.push(`<span class="tags">${doc.tags.map((t) => `<a class="tag" href="tag/${encodeTag(t)}.html">${escapeHtml(t)}</a>`).join('')}</span>`)
  }
  if (doc.aliases?.length) metaParts.push(`<span>别名: ${doc.aliases.map((a) => escapeHtml(a)).join('、')}</span>`)

  const back = backlinks.get(doc.id) ?? []
  const backHtml = back.length
    ? `<section class="backlinks"><h2>反向链接 / Backlinks</h2><ul>${back
      .map((id) => {
        const d = byId.get(id)
        return `<li><a href="${relativeHref(doc.id, id)}">${escapeHtml(d?.titles?.zh || d?.titles?.en || id)}</a></li>`
      })
      .join('')}</ul></section>`
    : ''

  const sourcesHtml = doc.sources?.length
    ? `<section class="backlinks"><h2>参考文献 / References</h2><ul>${doc.sources
      .map((s) => `<li>${renderInline(escapeHtml(s))}</li>`).join('')}</ul></section>`
    : ''

  const body = `<article>
<h1>${escapeHtml(title)}</h1>
<div class="meta">${metaParts.join('')}</div>
${leadHtml}
${bodyHtml}
${sourcesHtml}
${backHtml}
</article>`

  // 本页是否包含需要 MathJax 渲染的公式；只有这类页面才引入 mjax.css，
  // 避免给绝大多数纯 KaTeX 页面增加无用请求。
  const needsMjax = needFallback.some((m) => m.file === doc.path)

  return htmlShell({
    title: `${title} · 知识库`,
    nav,
    body,
    currentId: doc.id,
    currentFile: pageFile(doc.id),
    extraHead: needsMjax ? '<link rel="stylesheet" href="__MJAX_CSS__">' : '',
  })
}

/**
 * 计算从某个输出页面到目标输出页面的相对链接。
 *
 * 产物布局：页面 id 直接映射为 `<id>.html`，所以 `cs/向量检索` 落在 `cs/` 子目录里，
 * 而 `assets/`、`index.html`、`search.html` 在站点根。任何用「站点绝对路径」写的链接
 * 在子目录页面里都会断掉，因此所有站内链接一律按当前页面所在目录计算相对路径。
 *
 * @param {string} fromFile 当前页面的输出路径，如 "cs/向量检索.html" 或 "index.html"
 * @param {string} toFile   目标的输出路径，如 "写作规范.html" 或 "assets/style.css"
 */
export function relFrom(fromFile, toFile) {
  const fromDir = posix.dirname(String(fromFile).split('\\').join('/'))
  const rel = posix.relative(fromDir === '.' ? '' : fromDir, String(toFile).split('\\').join('/'))
  return rel || posix.basename(toFile)
}

/** 页面 id → 输出文件路径。"cs/向量检索" → "cs/向量检索.html" */
export function pageFile(id) {
  return `${id}.html`
}

/** 计算从一个页面到另一个页面的相对链接。 */
function relativeHref(fromId, toId) {
  return relFrom(pageFile(fromId), pageFile(toId))
}

function encodeTag(t) {
  return encodeURIComponent(String(t)).replace(/%/g, '_')
}

/* ============================ 首页 ============================ */

function renderIndexPage({ docs, nav, config }) {
  const terms = docs.filter((d) => d.type === 'term').length
  const cats = Object.keys(config.categories ?? {}).filter((k) => k !== '_root').length
  const edges = docs.reduce((n, d) => n + (d.refs?.length ?? 0), 0)

  const treeHtml = renderTree(nav)

  const body = `<article>
<h1>知识库 / Knowledge Base</h1>
<div class="meta"><span>${docs.length} 页</span><span>${terms} 词条</span><span>${cats} 分类</span><span>${edges} 链接</span></div>
<p>本知识库以 <strong>纯 Markdown</strong> 为唯一事实源，公式为 <strong>LaTeX</strong>，页面为中英双语（<code>## 中文</code> / <code>## English</code> 分节）。
检索采用四路召回融合：词条精确匹配、FTS5 关键词、离线向量、双链关系图。</p>
<h2>目录 / Table of Contents</h2>
<div class="tree">${treeHtml}</div>
<h2>全部页面 / All Pages</h2>
<div class="index-list">${renderFlatIndex(docs)}</div>
</article>`

  return htmlShell({ title: '知识库 · Knowledge Base', nav, body, currentId: '', currentFile: 'index.html' })
}

function renderTree(nav) {
  const walk = (node, parentPath) => {
    const items = []
    for (const c of sortedChildren(node)) {
      const label = c.label || c.name
      const catPath = parentPath ? `${parentPath}/${c.name}` : c.name
      items.push(`<li><a href="${escapeHtml(relFrom('index.html', `category/${catPath}.html`))}">${escapeHtml(label)}</a> <span class="count">(${countPages(c)})</span>`)
      if (c.children.size) items.push(walk(c, catPath))
      if (c.pages.length) {
        items.push('<ul>')
        for (const p of c.pages) items.push(`<li><a href="${escapeHtml(relFrom('index.html', pageFile(p.id)))}">${escapeHtml(p.title)}</a></li>`)
        items.push('</ul>')
      }
      items.push('</li>')
    }
    return `<ul>${items.join('')}</ul>`
  }
  return walk(nav, '')
}

function countPages(node) {
  let n = node.pages.length
  for (const c of node.children.values()) n += countPages(c)
  return n
}

/**
 * 首页索引：目录 + 分类双架构（见 DESIGN-EXTRACTION.md §8）。
 *   目录（physical）—— 归属唯一，回答「这东西放在哪」
 *   分类（logical） —— 可多个，回答「还能从哪找到」
 * 两者正交，故分别成组，不互相推导。
 */
function renderFlatIndex(docs) {
  const out = []

  // —— 按目录分域 ——
  const byDir = new Map()
  for (const d of docs) {
    const top = d.dir ? d.dir.split('/')[0] : '(根)'
    if (!byDir.has(top)) byDir.set(top, [])
    byDir.get(top).push(d)
  }
  out.push('<h2>按目录 / By Directory</h2>')
  out.push('<p class="dim">目录决定存储归属，一个页面只属于一个目录。</p>')
  for (const [top, list] of [...byDir].sort()) {
    out.push(`<h3>${escapeHtml(top)}</h3><ul>`)
    for (const d of list.sort((a, b) => (a.titles?.zh ?? '').localeCompare(b.titles?.zh ?? ''))) {
      out.push(`<li><a href="${relativeHref('index', d.id)}">${escapeHtml(d.titles?.zh || d.titles?.en || d.id)}</a></li>`)
    }
    out.push('</ul>')
  }

  // —— 按分类主题 ——
  const byCat = new Map()
  for (const d of docs) {
    for (const c of d.categories ?? []) {
      if (!byCat.has(c)) byCat.set(c, [])
      byCat.get(c).push(d)
    }
  }
  if (byCat.size) {
    out.push('<h2>按分类 / By Category</h2>')
    out.push('<p class="dim">分类描述主题，一个页面可以属于多个分类。</p>')
    for (const [cat, list] of [...byCat].sort()) {
      out.push(`<h3>${escapeHtml(cat)}</h3><ul>`)
      for (const d of list.sort((a, b) => (a.titles?.zh ?? '').localeCompare(b.titles?.zh ?? ''))) {
        out.push(`<li><a href="${relativeHref('index', d.id)}">${escapeHtml(d.titles?.zh || d.titles?.en || d.id)}</a></li>`)
      }
      out.push('</ul>')
    }
  }
  return out.join('')
}

/* ============================ 分类 / 标签页 ============================ */

function renderCategoryPages({ docs, nav, config }) {
  const cats = new Map()
  const add = (path, doc) => {
    if (!cats.has(path)) cats.set(path, [])
    cats.get(path).push(doc)
  }
  for (const d of docs) {
    for (const c of d.categories ?? []) {
      const parts = c.split('/')
      for (let i = 1; i <= parts.length; i++) add(parts.slice(0, i).join('/'), d)
    }
  }

  const out = []
  for (const [cat, list] of cats) {
    const label = config.categories?.[cat] ?? cat
    const currentFile = `category/${cat}.html`
    const children = [...cats.keys()].filter((c) => c.startsWith(cat + '/') && c.split('/').length === cat.split('/').length + 1)
    const body = `<article>
<h1>${escapeHtml(label)}</h1>
<div class="meta"><span>${list.length} 页</span><span class="status">${escapeHtml(cat)}</span></div>
${children.length ? `<h2>子分类</h2><ul>${children.map((c) => `<li><a href="${escapeHtml(relFrom(currentFile, `category/${c}.html`))}">${escapeHtml(config.categories?.[c] ?? c)}</a></li>`).join('')}</ul>` : ''}
<h2>本分类页面</h2>
<ul class="index-list" style="columns:1">
${list.map((d) => `<li><a href="${escapeHtml(relFrom(currentFile, pageFile(d.id)))}">${escapeHtml(d.titles?.zh || d.titles?.en || d.id)}</a> <span class="status status-${escapeHtml(d.status)}">${escapeHtml(d.status)}</span></li>`).join('\n')}
</ul>
</article>`
    out.push({
      rel: currentFile,
      html: htmlShell({ title: `${label} · 分类`, nav, body, currentId: '', currentFile }),
    })
  }
  return out
}

function renderTagPages({ docs, nav }) {
  const tags = new Map()
  for (const d of docs) {
    for (const t of d.tags ?? []) {
      if (!tags.has(t)) tags.set(t, [])
      tags.get(t).push(d)
    }
  }
  const out = []
  for (const [tag, list] of tags) {
    const currentFile = `tag/${encodeTag(tag)}.html`
    const body = `<article>
<h1>标签：${escapeHtml(tag)}</h1>
<div class="meta"><span>${list.length} 页</span></div>
<ul class="index-list" style="columns:1">
${list.map((d) => `<li><a href="${escapeHtml(relFrom(currentFile, pageFile(d.id)))}">${escapeHtml(d.titles?.zh || d.titles?.en || d.id)}</a></li>`).join('\n')}
</ul>
</article>`
    out.push({
      rel: currentFile,
      html: htmlShell({ title: `${tag} · 标签`, nav, body, currentId: '', currentFile }),
    })
  }
  return out
}

/* ============================ 检索页 ============================ */

function renderSearchPage({ nav }) {
  // 检索实现只有一份（src/search/）。本页默认调 GET /api/search，
  // 与 kb search 同一实现；服务不可用时才降级为离线近似，并在页面上明确提示。
  const body = `<article>
<h1>检索 / Search</h1>
<p class="search-hint">四路召回：<span class="routes-badge term">词条</span>精确匹配 ·
<span class="routes-badge fts5">关键词</span>FTS5/bm25 ·
<span class="routes-badge vector">向量</span>余弦相似 ·
<span class="routes-badge graph">图</span>双链邻域 —— 结果按 RRF 融合排序。</p>
<div class="mode-banner" id="mode-banner"></div>
<input id="q" class="search-box" type="search" placeholder='例如：中值定理 / title:傅里叶 / tag:定理 / "convolution theorem"' autofocus>
<div class="search-hint" id="status"></div>
<ol class="results" id="results"></ol>
</article>
<script src="assets/search.js"></script>`
  return htmlShell({ title: '检索 · 知识库', nav, body, currentId: '', currentFile: 'search.html' })
}

/**
 * 客户端检索索引：预计算每页的检索特征（标题分词、正文分词、词条键），
 * 浏览器端复用同一套打分规则，无需 WASM 或无服务端。
 */
function buildClientSearchIndex(docs, math, config) {
  const dim = config.vector?.dim ?? 4096
  const entries = docs.map((d) => {
    const f = docToPlainFields(d)
    const tokens = tokenizeForClient([f.titleZh, f.titleEn, f.aliases, f.zh, f.en, f.math].filter(Boolean).join('\n'))
    const df = new Map()
    for (const t of tokens) df.set(t, (df.get(t) ?? 0) + 1)
    // 用稀疏表示（token -> 归一化 tf），浏览器端再乘 IDF
    const sparse = []
    let norm = 0
    const tfs = []
    for (const [tok, count] of df) {
      const w = 1 + Math.log(count)
      tfs.push([tok, w])
      norm += w * w
    }
    norm = Math.sqrt(norm) || 1
    for (const [tok, w] of tfs) {
      const h = fnv(tok) % dim
      sparse.push([h, w / norm])
    }
    return {
      id: d.id,
      t: d.titles?.zh || d.id,
      te: d.titles?.en || '',
      a: [...(d.aliases ?? []), ...(d.abbr ?? [])],
      c: d.categories ?? [],
      g: d.tags ?? [],
      ty: d.type,
      st: d.status,
      s: truncate(f.zh || f.en, 200),
      v: sparse,
      n: tokens.length,
    }
  })

  // 全局 IDF
  const df = new Map()
  for (const e of entries) {
    const seen = new Set()
    for (const [h] of e.v) seen.add(h)
    for (const h of seen) df.set(h, (df.get(h) ?? 0) + 1)
  }
  const idf = {}
  const n = entries.length || 1
  for (const [h, c] of df) idf[h] = Math.log(1 + n / c)

  return { version: 1, dim, docCount: entries.length, idf, entries }
}

function tokenizeForClient(text) {
  const out = []
  const s = String(text ?? '')
  for (const m of s.matchAll(/[A-Za-z][A-Za-z'-]*|\d+(?:\.\d+)?/g)) {
    const w = m[0].toLowerCase()
    if (w.length < 2) continue
    out.push(w)
  }
  for (const run of s.match(/[\u3400-\u9FFF\uF900-\uFAFF]+/g) ?? []) {
    for (let i = 0; i < run.length; i++) {
      out.push(run[i])
      if (i + 1 < run.length) out.push(run.slice(i, i + 2))
    }
  }
  return out
}

function fnv(s) {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h >>> 0
}

function truncate(s, n) {
  const arr = [...String(s ?? '')]
  return arr.length <= n ? arr.join('') : arr.slice(0, n).join('') + '…'
}

/* ============================ 构建报告 ============================ */

function renderReportPage({ issues, stats, math, needFallback, docs, nav, whitelist, config }) {
  const errors = issues.filter((i) => i.severity === 'error')
  const warns = issues.filter((i) => i.severity === 'warn')
  const infos = issues.filter((i) => i.severity === 'info')

  const issueTable = (list) => list.length
    ? `<table class="report-table"><thead><tr><th>级别</th><th>位置</th><th>代码</th><th>说明</th><th>建议</th></tr></thead><tbody>
${list.map((i) => `<tr><td class="sev-${i.severity}">${i.severity}</td><td><code>${escapeHtml(i.file)}:${i.line}</code></td><td><code>${escapeHtml(i.code)}</code></td><td>${escapeHtml(i.message)}</td><td>${escapeHtml(i.hint ?? '')}</td></tr>`).join('\n')}
</tbody></table>`
    : '<p>（无）</p>'

  const body = `<article>
<h1>构建报告 / Build Report</h1>
<h2>检索统计</h2>
<pre>${escapeHtml(JSON.stringify(stats ?? {}, null, 2))}</pre>

<h2>公式渲染</h2>
<table class="report-table"><tbody>
<tr><th>公式总数</th><td>${math.stats.total}</td></tr>
<tr><th>KaTeX 渲染</th><td>${math.stats.katex + math.stats.mathjax}</td></tr>
<tr><th>MathJax 回退</th><td>${needFallback.length}</td></tr>
<tr><th>纯源码输出</th><td>${math.stats.plain}</td></tr>
<tr><th>KaTeX 可用</th><td>${math.hasKatex ? '是' : '否'}</td></tr>
<tr><th>MathJax 可用</th><td>${math.mathjax ? '是' : '否'}</td></tr>
</tbody></table>
${needFallback.length ? `<h3>回退到 MathJax 的公式</h3><table class="report-table"><thead><tr><th>文件</th><th>原因</th><th>源码</th></tr></thead><tbody>
${needFallback.map((m) => `<tr><td><code>${escapeHtml(m.file)}</code></td><td>${escapeHtml(m.reason)}</td><td><code>${escapeHtml(m.source.slice(0, 160))}</code></td></tr>`).join('\n')}
</tbody></table>` : '<p>无需要回退的公式。</p>'}

<h2>校验问题</h2>
<h3>错误 / Errors（${errors.length}）</h3>
${issueTable(errors)}
<h3>警告 / Warnings（${warns.length}）</h3>
${issueTable(warns)}
<h3>提示 / Info（${infos.length}）</h3>
${issueTable(infos)}

<h2>术语白名单</h2>
<p>已登记 ${whitelist?.terms?.length ?? 0} 个术语，待建 ${whitelist?.pending?.length ?? 0} 个。</p>

<h2>页面清单（${docs.length}）</h2>
<table class="report-table"><thead><tr><th>ID</th><th>中文标题</th><th>英文标题</th><th>类型</th><th>状态</th><th>链接数</th></tr></thead><tbody>
${docs.map((d) => `<tr><td><code>${escapeHtml(d.id)}</code></td><td>${escapeHtml(d.titles?.zh ?? '')}</td><td>${escapeHtml(d.titles?.en ?? '')}</td><td>${escapeHtml(d.type)}</td><td>${escapeHtml(d.status)}</td><td>${d.refs?.length ?? 0}</td></tr>`).join('\n')}
</tbody></table>
</article>`
  return htmlShell({ title: '构建报告 · 知识库', nav, body, currentId: '' })
}
