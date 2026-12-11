/**
 * Markdown → HTML 渲染器（自研，零框架）。
 *
 * 选型理由：知识库的 Markdown 语法面很窄（标题/段落/列表/表格/代码/公式/双链），
 * 引入完整 Markdown 库会带来大量用不到的语义和难以控制的输出。
 * 自研可精确控制三点：公式切分、双链解析、以及「黑白为主」的语义化 markup。
 *
 * 渲染顺序（顺序很重要）：
 *   1. 先把公式替换成占位符（避免 Markdown 标记吞掉 LaTeX 的 _ ^ *）
 *   2. 再渲染块级结构（标题、列表、表格、代码块、引用）
 *   3. 行内渲染（双链、强调、行内代码、链接）
 *   4. 最后用渲染器把占位符换回公式
 */

export function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * @param {string} md
 * @param {{ renderMath?: (source:string, display:boolean)=>string, resolveLink?: (target:string, anchor:string)=>string|null }} opts
 */
export function renderMarkdown(md, opts = {}) {
  const renderMath = opts.renderMath ?? ((src) => `<code class="math-raw">${escapeHtml(src)}</code>`)
  const resolveLink = opts.resolveLink

  const mathHoles = []
  let text = String(md ?? '').replace(/\r\n?/g, '\n')

  // ---- 1. 保护代码块（先于公式，避免代码里的 $ 被当成公式）----
  const codeHoles = []
  text = text.replace(/```([\w-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
    const idx = codeHoles.length
    codeHoles.push(
      `<pre><code${lang ? ` class="language-${escapeHtml(lang)}"` : ''}>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`,
    )
    return `\u0002CODE${idx}\u0002`
  })

  // ---- 2. 保护公式 ----
  text = text
    .replace(/\$\$([\s\S]*?)\$\$|\\\[([\s\S]*?)\\\]/g, (_, a, b) => {
      const idx = mathHoles.length
      mathHoles.push(renderMath((a ?? b).trim(), true))
      return `\u0000M${idx}\u0000`
    })
    .replace(/\\\(([\s\S]*?)\\\)|\$([^$\n]+?)\$/g, (_, a, b) => {
      const idx = mathHoles.length
      mathHoles.push(renderMath((a ?? b).trim(), false))
      return `\u0000M${idx}\u0000`
    })

  // ---- 3. 块级结构 ----
  const lines = text.split('\n')
  const out = []
  let i = 0

  const flushParagraph = (buf) => {
    if (!buf.length) return
    out.push(`<p>${renderInline(buf.join('\n'), resolveLink)}</p>`)
    buf.length = 0
  }
  const paraBuf = []

  let listStack = [] // {type:'ul'|'ol', indent:number}

  const closeListTo = (indent) => {
    while (listStack.length && listStack[listStack.length - 1].indent >= indent) {
      const l = listStack.pop()
      out.push(`</${l.type}>`)
    }
  }

  while (i < lines.length) {
    const line = lines[i]

    // 空行
    if (/^\s*$/.test(line)) {
      flushParagraph(paraBuf)
      closeListTo(0)
      i++
      continue
    }

    // 代码块占位
    const codeMatch = /^\u0002CODE(\d+)\u0002\s*$/.exec(line)
    if (codeMatch) {
      flushParagraph(paraBuf)
      closeListTo(0)
      out.push(codeHoles[Number(codeMatch[1])] ?? '')
      i++
      continue
    }

    // 公式占位独占一行 → 块级公式
    const mathOnly = /^\s*\u0000M(\d+)\u0000\s*$/.exec(line)
    if (mathOnly) {
      flushParagraph(paraBuf)
      closeListTo(0)
      out.push(mathHoles[Number(mathOnly[1])] ?? '')
      i++
      continue
    }

    // 标题
    const h = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
    if (h) {
      flushParagraph(paraBuf)
      closeListTo(0)
      const level = h[1].length
      const id = slugify(h[2])
      out.push(`<h${level} id="${escapeHtml(id)}">${renderInline(h[2], resolveLink)}</h${level}>`)
      i++
      continue
    }

    // 分隔线
    if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) {
      flushParagraph(paraBuf)
      closeListTo(0)
      out.push('<hr>')
      i++
      continue
    }

    // 引用块
    if (/^\s*>\s?/.test(line)) {
      flushParagraph(paraBuf)
      closeListTo(0)
      const buf = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^\s*>\s?/, ''))
        i++
      }
      out.push(`<blockquote>${renderMarkdown(buf.join('\n'), opts)}</blockquote>`)
      continue
    }

    // 表格
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      flushParagraph(paraBuf)
      closeListTo(0)
      const header = splitRow(line)
      i += 2
      const rows = []
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        rows.push(splitRow(lines[i]))
        i++
      }
      out.push('<table><thead><tr>' + header.map((c) => `<th>${renderInline(c, resolveLink)}</th>`).join('') + '</tr></thead><tbody>')
      for (const r of rows) {
        out.push('<tr>' + r.map((c) => `<td>${renderInline(c, resolveLink)}</td>`).join('') + '</tr>')
      }
      out.push('</tbody></table>')
      continue
    }

    // 列表
    const li = /^(\s*)([-*+]|\d+\.)\s+(.*)$/.exec(line)
    if (li) {
      flushParagraph(paraBuf)
      const indent = li[1].length
      const type = /\d/.test(li[2]) ? 'ol' : 'ul'
      closeListTo(indent + 1)
      const top = listStack[listStack.length - 1]
      if (!top || top.indent < indent) {
        out.push(`<${type}>`)
        listStack.push({ type, indent })
      }
      out.push(`<li>${renderInline(li[3], resolveLink)}</li>`)
      i++
      continue
    }

    // 段落
    closeListTo(0)
    paraBuf.push(line)
    i++
  }
  flushParagraph(paraBuf)
  closeListTo(0)

  // ---- 4. 还原公式与代码块 ----
  return out.join('\n')
    .replace(/\u0000M(\d+)\u0000/g, (_, idx) => mathHoles[Number(idx)] ?? '')
    .replace(/\u0002CODE(\d+)\u0002/g, (_, idx) => codeHoles[Number(idx)] ?? '')
}

function splitRow(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
}

/** 行内渲染：双链 → 强调 → 行内代码 → 普通链接 */
export function renderInline(s, resolveLink) {
  let t = escapeHtml(s)

  // 行内代码必须先被保护：代码里的 [[示例]] 是语法说明，不是链接。
  // 这与 parser 的 extractWikilinks 保持一致（那边也排除行内代码），
  // 否则会出现「校验认为不是链接、页面却渲染成断链」的不一致。
  const codeSpans = []
  t = t.replace(/`([^`]+)`/g, (_, code) => {
    const idx = codeSpans.length
    codeSpans.push(`<code>${code}</code>`)
    return `\u0003C${idx}\u0003`
  })

  // 双链 [[目标|显示]] / [[目标#锚点]]
  t = t.replace(/\[\[([^\]|]+?)(?:\|([^\]]*))?\]\]/g, (full, rawTarget, display) => {
    const [target, anchor = ''] = String(rawTarget).split('#')
    const label = (display ?? '').trim() || target.trim() || anchor.trim()
    const href = resolveLink ? resolveLink(target.trim(), anchor.trim()) : null
    if (href) {
      return `<a class="wikilink" href="${escapeHtml(href)}">${label}</a>`
    }
    return `<a class="wikilink missing" href="#" title="目标页面不存在: ${escapeHtml(target.trim())}">${label}</a>`
  })

  // 粗体 / 斜体
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  t = t.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')

  // 普通链接 [文本](url)
  t = t.replace(/\[([^\]]*)\]\(([^)]+)\)/g, (_, text, url) => {
    const u = String(url).trim()
    if (/^(https?:|mailto:|\/|#)/.test(u)) {
      const ext = /^https?:/.test(u) ? ' target="_blank" rel="noopener"' : ''
      return `<a href="${u}"${ext}>${text}</a>`
    }
    return `<a href="${escapeHtml(u)}">${text}</a>`
  })

  // 删除线
  t = t.replace(/~~([^~]+)~~/g, '<del>$1</del>')

  // 还原行内代码
  return t.replace(/\u0003C(\d+)\u0003/g, (_, idx) => codeSpans[Number(idx)] ?? '')
}

/** 生成 HTML 锚点 id：保留中文，去符号，空白转连字符。 */
export function slugify(text) {
  return String(text)
    .replace(/<[^>]+>/g, '')
    .trim()
    .toLowerCase()
    .replace(/[\s]+/g, '-')
    .replace(/[^\w\u3400-\u9FFF-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
}
