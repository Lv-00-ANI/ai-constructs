/**
 * 端到端测试：对真实 content/ 构建站点，验证产物结构与渲染正确性。
 * 断言的是「产物内容」，不是「文件存在」。
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, readdirSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { ROOT } from './fixtures.mjs'
import { loadKb } from '../src/cli/context.mjs'
import { createRegistry } from '../src/cli/context.mjs'
import { runChecks } from '../src/validators/index.mjs'

const SITE = join(ROOT, '.dsh-kb', 'e2e-site')
let kb
let siteInfo

before(async () => {
  rmSync(SITE, { recursive: true, force: true })
  kb = await loadKb({ root: ROOT })
  const registry = await createRegistry(ROOT)
  const renderer = await registry.resolve('renderer', kb.config.plugins.renderer, ROOT)
  siteInfo = await renderer.render({
    docs: kb.docs,
    config: kb.config,
    siteRoot: SITE,
    root: ROOT,
    issues: [],
    stats: {},
    whitelist: kb.whitelist,
  })
})

after(() => {
  rmSync(SITE, { recursive: true, force: true })
})

test('真实知识库校验为零错误', async () => {
  const registry = await createRegistry(ROOT)
  const { summary, issues } = await runChecks({
    registry, config: kb.config, docs: kb.docs, whitelist: kb.whitelist, root: ROOT,
  })
  const errors = issues.filter((i) => i.severity === 'error')
  assert.equal(errors.length, 0, `存在错误: ${errors.map((e) => `${e.file}:${e.line} ${e.message}`).join('\n')}`)
  assert.equal(summary.error, 0)
})

test('站点核心文件全部生成', () => {
  for (const f of ['index.html', 'search.html', 'search-index.json', '_build-report.html', 'assets/style.css']) {
    assert.ok(existsSync(join(SITE, f)), `缺少 ${f}`)
  }
  assert.ok(existsSync(join(SITE, 'assets', 'katex', 'katex.min.css')), 'KaTeX 样式应随站点分发（离线可用）')
})

test('每个页面都生成对应 HTML', () => {
  for (const doc of kb.docs) {
    assert.ok(existsSync(join(SITE, doc.id + '.html')), `缺少页面 ${doc.id}.html`)
  }
})

test('公式在构建期渲染为 KaTeX，而非保留 LaTeX 源码', () => {
  assert.ok(siteInfo.math.katex > 0, '应至少渲染出一个 KaTeX 公式')
  const html = readFileSync(join(SITE, 'cs', '向量检索.html'), 'utf8')
  assert.ok(html.includes('class="katex"'), '页面应包含 KaTeX 标记')
  assert.ok(!html.includes('class="math-raw"'), '不应出现未渲染的公式源码占位')
})

test('双链全部渲染为可点击链接，无断链标记', () => {
  const html = readFileSync(join(SITE, 'cs', '向量检索.html'), 'utf8')
  assert.ok(html.includes('class="wikilink"'))
  assert.ok(!html.includes('wikilink missing'), '不应有断链标记')
})

test('双语分节渲染时带语言标记', () => {
  const html = readFileSync(join(SITE, 'cs', '向量检索.html'), 'utf8')
  assert.ok(html.includes('class="lang-zh"'))
  assert.ok(html.includes('class="lang-en"'))
})

test('反向链接被计算出来', () => {
  const html = readFileSync(join(SITE, 'cs', '向量检索.html'), 'utf8')
  assert.ok(html.includes('Backlinks'), '应有反向链接区块')
})

test('检索索引包含全部页面且结构完整', () => {
  const idx = JSON.parse(readFileSync(join(SITE, 'search-index.json'), 'utf8'))
  assert.equal(idx.docCount, kb.docs.length)
  assert.equal(idx.entries.length, kb.docs.length)
  for (const e of idx.entries) {
    assert.ok(typeof e.id === 'string' && e.id.length > 0)
    assert.ok(Array.isArray(e.v))
    assert.ok(Object.keys(idx.idf).length > 0, 'IDF 表不应为空')
  }
})

test('分类页与标签页均已生成', () => {
  assert.ok(existsSync(join(SITE, 'category', 'math.html')))
  assert.ok(existsSync(join(SITE, 'category', 'cs.html')))
  assert.ok(existsSync(join(SITE, 'category', 'cs', 'information-retrieval.html')))
})

test('构建报告列出公式渲染统计', () => {
  const html = readFileSync(join(SITE, '_build-report.html'), 'utf8')
  assert.ok(html.includes('公式渲染'))
  assert.ok(html.includes('KaTeX'))
})

test('直链检索: 站内所有双链目标均有对应 HTML', () => {
  // 检索架构.md 位于 content/ 根目录，生成后就叫 检索架构.html（无子目录）
  const html = readFileSync(join(SITE, '检索架构.html'), 'utf8')
  const hrefs = [...html.matchAll(/class="wikilink" href="([^"]+)"/g)].map((m) => m[1])
  assert.ok(hrefs.length > 0)
  for (const href of hrefs) {
    // href 是相对当前页面所在目录的路径
    const target = join(SITE, href.split('#')[0])
    assert.ok(existsSync(target), `双链目标 ${href} 没有生成页面`)
  }
})

test('资源路径: 任意深度页面的 CSS 引用都能解析到真实文件', () => {
  // 子目录页面曾出现 assets/style.css 少一级 ../ 的问题（导致整站无样式）
  const pages = [
    ['index.html', ''],
    ['检索架构.html', ''],
    ['cs/向量检索.html', '../'],
    ['category/cs/information-retrieval.html', '../../'],
  ]
  for (const [rel, prefix] of pages) {
    const html = readFileSync(join(SITE, rel), 'utf8')
    const css = /<link rel="stylesheet" href="([^"]*style\.css)"/.exec(html)
    const katexCss = /<link rel="stylesheet" href="([^"]*katex\.min\.css)"/.exec(html)
    assert.ok(css, `${rel} 缺少样式表引用`)
    assert.ok(katexCss, `${rel} 缺少 KaTeX 样式引用`)
    const relDir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/') + 1) : ''
    const cssPath = join(SITE, relDir, css[1])
    const katexPath = join(SITE, relDir, katexCss[1])
    assert.ok(existsSync(cssPath), `${rel} 的样式表路径无效: ${css[1]}`)
    assert.ok(existsSync(katexPath), `${rel} 的 KaTeX 样式路径无效: ${katexCss[1]}`)
    assert.equal(css[1], `${prefix}assets/style.css`, `${rel} 的样式表相对路径不正确`)
  }
})

test('行内代码里的双链示例不渲染成断链', () => {
  // 语法说明 `[[术语名]]` 必须原样显示为代码，而不是红字断链
  const html = readFileSync(join(SITE, '_index.html'), 'utf8')
  assert.ok(!html.includes('wikilink missing'), '不应有任何断链标记')
  assert.ok(/<code>\[\[术语名\]\]<\/code>/.test(html), '示例应保留为行内代码')
})

/**
 * 双引擎测试：在独立的沙箱站点里放入一个 KaTeX 解析失败的公式，
 * 验证回退链路与样式引入。不污染真实知识库内容。
 */
test('双引擎: KaTeX 渲染不了的公式回退到 MathJax，且只有该页引入 mjax.css', async () => {
  const sandboxDocs = [
    ...kb.docs,
    (await import('./fixtures.mjs')).page({
      id: 'math/_fallback-probe',
      type: 'note',
      titles: { zh: '回退自测', en: 'Fallback Probe' },
      categories: ['math'],
      zh: 'KaTeX 无法解析的对齐符：\n\n$$\na & b\n$$\n\n正常的：\n\n$$\na^2+b^2=c^2\n$$',
      en: 'A stray alignment ampersand follows in the Chinese section.',
    }),
  ]
  const probeSite = join(ROOT, '.dsh-kb', 'e2e-site-fallback')
  rmSync(probeSite, { recursive: true, force: true })
  const registry = await createRegistry(ROOT)
  const renderer = await registry.resolve('renderer', kb.config.plugins.renderer, ROOT)
  const info = await renderer.render({
    docs: sandboxDocs,
    config: kb.config,
    siteRoot: probeSite,
    root: ROOT,
    issues: [],
    stats: {},
    whitelist: kb.whitelist,
  })
  try {
    assert.ok(info.fallback >= 1, '应探测到至少一个需要回退的公式')
    assert.ok(info.math.mathjax >= 1, '应有一个公式由 MathJax 渲染')

    const probe = readFileSync(join(probeSite, 'math', '_fallback-probe.html'), 'utf8')
    assert.ok(/<mjx-container/.test(probe), '该页应包含 MathJax 渲染的公式')
    assert.ok(/mjax\.css/.test(probe), '含 MathJax 公式的页面必须引入 mjax.css，否则字体样式缺失')
    const cssFile = join(probeSite, 'assets', 'mjax.css')
    assert.ok(existsSync(cssFile), 'mjax.css 应被生成')
    assert.ok(statSync(cssFile).size > 0, 'mjax.css 不应为空')

    // 纯 KaTeX 页面不应引入 MathJax 样式
    const clean = readFileSync(join(probeSite, 'cs', '向量检索.html'), 'utf8')
    assert.ok(!/mjax\.css/.test(clean), '纯 KaTeX 页面不应引入 mjax.css')
    assert.ok(!/<mjx-container/.test(clean))
  } finally {
    rmSync(probeSite, { recursive: true, force: true })
  }
})

test('全部页面的站内链接指向真实文件', () => {
  function walk(dir, acc = []) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) walk(p, acc)
      else if (e.name.endsWith('.html')) acc.push(p)
    }
    return acc
  }
  const files = walk(SITE)
  const broken = []
  for (const file of files) {
    const rel = file.slice(SITE.length + 1).split('\\').join('/')
    const html = readFileSync(file, 'utf8')
    for (const m of html.matchAll(/<a class="wikilink" href="([^"]+)"/g)) {
      const target = join(dirname(file), m[1].split('#')[0])
      if (!existsSync(target)) broken.push(`${rel} -> ${m[1]}`)
    }
  }
  assert.deepEqual(broken, [], `存在断裂的双链: ${broken.join('; ')}`)
})
