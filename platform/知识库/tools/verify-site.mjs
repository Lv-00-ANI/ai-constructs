/**
 * 站点产物结构核对（无需浏览器）：逐个页面检查关键渲染事实。
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join, relative } from 'node:path'

const SITE = 'site'
const files = []
;(function walk(d) {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name)
    if (e.isDirectory()) walk(p)
    else if (e.name.endsWith('.html')) files.push(p)
  }
})(SITE)

let problems = 0
const report = []

for (const f of files) {
  const html = readFileSync(f, 'utf8')
  const rel = relative(SITE, f).split('\\').join('/')
  const katex = (html.match(/class="katex"/g) ?? []).length
  const rawMath = (html.match(/class="math-raw/g) ?? []).length
  const wikilinks = (html.match(/class="wikilink"/g) ?? []).length
  const missing = (html.match(/wikilink missing/g) ?? []).length
  const langMarkers = (html.match(/class="lang-(zh|en)"/g) ?? []).length
  const hasShell = html.includes('<!DOCTYPE html>') && html.includes('</html>')
  const css = /href="([^"]*assets\/style\.css)"/.exec(html)?.[1]
  const kcss = /href="([^"]*assets\/katex\/katex\.min\.css)"/.exec(html)?.[1]

  const issues = []
  if (!hasShell) issues.push('HTML 结构不完整')
  if (rawMath > 0) issues.push(`${rawMath} 处公式未渲染`)
  if (missing > 0) issues.push(`${missing} 处断链`)
  if (rel !== 'search.html' && !rel.startsWith('tag/') && !rel.startsWith('category/') && rel !== 'index.html' && rel !== '_build-report.html' && langMarkers === 0) {
    issues.push('缺少双语语言标记')
  }
  // 资源相对路径是否正确
  const depth = rel.split('/').length - 1
  for (const [label, href, expectPrefix] of [['CSS', css, '../'.repeat(depth) + 'assets/style.css'], ['KaTeX CSS', kcss, '../'.repeat(depth) + 'assets/katex/katex.min.css']]) {
    if (!href) { issues.push(`缺少 ${label} 引用`); continue }
    const resolved = join(SITE, rel.slice(0, rel.lastIndexOf('/') + 1), href).replace(/\\/g, '/')
    if (!existsSync(resolved)) issues.push(`${label} 指向不存在的文件: ${href}`)
  }

  if (issues.length) problems++
  report.push({ rel, katex, wikilinks, langMarkers, issues })
}

console.log('页面 | KaTeX | 双链 | 语言标记 | 问题')
for (const r of report) {
  console.log(`${r.rel.padEnd(42)} ${String(r.katex).padStart(4)} ${String(r.wikilinks).padStart(5)} ${String(r.langMarkers).padStart(7)}  ${r.issues.length ? '✖ ' + r.issues.join('; ') : '✓'}`)
}
console.log(`\n共 ${files.length} 个页面，${problems} 个存在问题`)

// 检索索引可用性
const idx = JSON.parse(readFileSync(join(SITE, 'search-index.json'), 'utf8'))
console.log(`检索索引: ${idx.docCount} 篇, 维度 ${idx.dim}, IDF 条目 ${Object.keys(idx.idf).length}, 大小 ${(statSync(join(SITE, 'search-index.json')).size / 1024).toFixed(0)} KB`)
const empty = idx.entries.filter((e) => e.v.length === 0)
console.log(`空向量页面: ${empty.length}${empty.length ? ' -> ' + empty.map((e) => e.id).join(', ') : ''}`)

process.exit(problems > 0 || empty.length > 0 ? 1 : 0)
