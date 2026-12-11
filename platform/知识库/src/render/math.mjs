/**
 * 公式渲染器：KaTeX 为主，MathJax 兼容回退（设计定稿 §2）。
 *
 * 流水线：
 *   LaTeX 源码 ──► KaTeX 编译
 *                    ├─ 成功  → 内联 CSS 的静态 HTML（页面无需 JS）
 *                    └─ 失败  → 记录到回退清单 → MathJax 在构建期渲染
 *
 * 为什么构建期就渲染完：
 *   客户端渲染会让公式在页面加载时闪动（FOUC），并且离线打开时若无 JS 就完全看不到公式。
 *   构建期渲染让站点在「无 JS、无网络」条件下依然完整可读。
 *
 * 依赖缺失时的降级：
 *   若 KaTeX 未安装，退化为输出 LaTeX 源码的 <code> 块，并在构建报告中警告。
 *   这样「检索/校验/索引」等功能在没有公式依赖时依然可用 —— 依赖只影响显示。
 */
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { escapeHtml } from './markdown-html.mjs'

const require = createRequire(import.meta.url)

export class MathRenderer {
  constructor(root) {
    this.root = root
    this.katex = null
    this.mathjax = null
    this.usedFallback = []
    this.stats = { total: 0, katex: 0, mathjax: 0, plain: 0 }
    this._initKatex()
  }

  _initKatex() {
    try {
      const katexPath = join(this.root, 'node_modules', 'katex')
      if (!existsSync(katexPath)) return
      this.katex = require(katexPath)
      this.katexDist = join(katexPath, 'dist')
    } catch {
      this.katex = null
    }
  }

  get hasKatex() { return Boolean(this.katex) }
  get hasNoMathJax() { return !this.mathjax }

  /**
   * 异步预热 MathJax（仅当确有回退需求时才加载，避免拖慢构建）。
   */
  async ensureMathJax() {
    if (this.mathjax) return this.mathjax
    try {
      const mjPath = join(this.root, 'node_modules', 'mathjax')
      if (!existsSync(mjPath)) return null
      // MathJax 的 Node 端（es5/node-main.js）在加载期即引用全局 MathJax，
      // 必须在 require 之前准备好该全局对象，否则会抛 ReferenceError。
      if (typeof globalThis.MathJax === 'undefined') globalThis.MathJax = {}
      const mj = require(mjPath)
      const MathJax = await mj.init({
        loader: { load: ['input/tex', 'output/chtml'] },
        chtml: { fontURL: 'fonts' },
      })
      this.mathjax = MathJax
      return MathJax
    } catch (err) {
      this.mathjaxError = err.message
      return null
    }
  }

  /**
   * 取 MathJax 的 CHTML 样式表。
   *
   * 时机很关键：MathJax 的字体样式是在「首次渲染某种字符后」增量注册的，
   * 在任何公式渲染之前取会得到空字符串（实测 length === 0）。
   * 因此本方法必须在页面渲染完成之后调用。
   */
  getMathJaxStyles() {
    if (!this.mathjax) return ''
    try {
      const output = this.mathjax.startup.output
      const doc = this.mathjax.startup.document
      const sheet = output.styleSheet(doc)
      if (!sheet) return ''
      const html = this.mathjax.startup.adaptor.outerHTML(sheet)
      return String(html ?? '')
    } catch (err) {
      this.mathjaxError = err.message
      return ''
    }
  }

  /**
   * 兜底样式：即使样式表提取失败，也要保证 CHTML 公式的基线排版不塌陷。
   * 只写最小必要规则（字体族、字号、块级居中、出错提示），不复制 MathJax 的完整字体表。
   */
  getMathJaxFallbackStyles() {
    return [
      'mjx-container.MathJax { font-family: "MathJax_Main", "Times New Roman", serif; }',
      'mjx-container.MathJax[jax="CHTML"][display="true"] { display: block; text-align: center; }',
      'mjx-merror { color: #a11212; border: 1px dashed #a11212; padding: 0 0.3em; }',
      'mjx-mtext { font-style: normal; }',
    ].join('\n')
  }

  /**
   * 渲染一个公式。
   * @returns {string} HTML
   */
  render(source, display, where = {}) {
    this.stats.total++
    const src = String(source ?? '').trim()
    if (!src) { this.stats.plain++; return '' }

    if (this.katex) {
      try {
        const html = this.katex.renderToString(src, {
          displayMode: Boolean(display),
          throwOnError: true,
          strict: 'ignore',
          trust: false,
          output: 'html',
          macros: {},
        })
        this.stats.katex++
        return html
      } catch (err) {
        // 落到 MathJax 回退
        this.usedFallback.push({
          source: src,
          display: Boolean(display),
          file: where.file ?? '',
          line: where.line ?? 0,
          reason: err.message,
        })
      }
    }

    if (this.mathjax) {
      try {
        const node = this.mathjax.tex2chtml(src, { display: Boolean(display) })
        this.stats.mathjax++
        return this.mathjax.startup.adaptor.outerHTML(node)
      } catch {
        /* 继续降级 */
      }
    }

    this.stats.plain++
    return `<code class="math-raw${display ? ' display' : ''}" title="未安装公式引擎，显示 LaTeX 源码">${escapeHtml(src)}</code>`
  }

  /**
   * 渲染前先探测哪些公式需要回退，以便决定是否加载 MathJax。
   * 返回需要回退的公式列表（不产生输出）。
   */
  probe(markdownList) {
    if (!this.katex) return []
    const need = []
    for (const { md, file } of markdownList) {
      for (const m of extractMathlike(md)) {
        try {
          this.katex.renderToString(m.source, { displayMode: m.display, throwOnError: true, strict: 'ignore', output: 'html' })
        } catch (err) {
          need.push({ ...m, file, reason: err.message })
        }
      }
    }
    return need
  }
}

/** 与 parser 一致的公式抽取（用于探测阶段，不依赖 Doc 结构）。 */
export function extractMathlike(md) {
  const out = []
  const text = String(md ?? '')
  let t = text.replace(/```[\s\S]*?```/g, (m) => ' '.repeat(m.length))
  for (const m of t.matchAll(/\$\$([\s\S]*?)\$\$|\\\[([\s\S]*?)\\\]/g)) {
    out.push({ source: (m[1] ?? m[2]).trim(), display: true })
  }
  t = t.replace(/\$\$[\s\S]*?\$\$/g, (m) => ' '.repeat(m.length)).replace(/\\\[[\s\S]*?\\\]/g, (m) => ' '.repeat(m.length))
  for (const m of t.matchAll(/\\\(([\s\S]*?)\\\)|\$([^$\n]+?)\$/g)) {
    out.push({ source: (m[1] ?? m[2]).trim(), display: false })
  }
  return out
}
