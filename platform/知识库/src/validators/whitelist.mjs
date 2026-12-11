/**
 * 解析术语白名单页（Markdown 表格或列表均可）。
 *
 * 关键约束：白名单页的正文里会有大量说明文字和反例，
 * 解析器必须只认「表格里的一行」和「待建清单下的列表项」，
 * 否则说明文字会被误当成术语（曾发生：表格外的解释段落被逐行读成术语）。
 *
 * 语法约定（写入 CONTRACT.md）：
 *   ## 已登记术语 / Registered Terms   —— 其后第一个 Markdown 表格即术语表
 *   ## 待建清单 / Pending              —— 其后的列表项即待建术语
 * 其它章节一概忽略。
 */
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

export function loadWhitelist(contentRoot, relPath = '_meta/terms-whitelist.md') {
  const file = join(contentRoot, relPath)
  const out = { terms: [], pending: [], file: relPath, errors: [] }
  if (!existsSync(file)) return out
  const text = readFileSync(file, 'utf8').replace(/^\r?\n/, '').replace(/\r\n?/g, '\n')

  let section = null // null | 'terms' | 'pending'
  let inFence = false
  // 表格状态：header 已读、分隔行已读、数据行开始
  let tableState = 'idle' // idle | header | separator | body

  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim()

    if (/^(```|~~~)/.test(line)) { inFence = !inFence; continue }
    if (inFence) continue

    const heading = /^(#{1,6})\s*(.+?)\s*$/.exec(line)
    if (heading) {
      const level = heading[1].length
      const title = heading[2]
      tableState = 'idle'
      if (level <= 2) {
        section = /待建|pending/i.test(title) ? 'pending'
          : /已登记|registered|术语表/i.test(title) ? 'terms'
            : null
      }
      continue
    }

    if (section === 'pending') {
      const li = /^[-*+]\s+(.+)$/.exec(line)
      if (li) {
        const name = li[1].replace(/\[\[|\]\]/g, '').replace(/<!--.*?-->/g, '').trim()
        if (name && !name.startsWith('<')) out.pending.push(name)
      }
      continue
    }

    if (section === 'terms') {
      if (line.startsWith('|')) {
        const cells = line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
        if (tableState === 'idle' || tableState === 'separator') {
          // 是否分隔行：全部单元格由 - : 和空格组成
          const isSeparator = cells.every((c) => c === '' || /^:?-{2,}:?$/.test(c))
          if (isSeparator) { tableState = 'body'; continue }
          // 表头行
          tableState = 'header'
          continue
        }
        if (tableState === 'header') { tableState = 'body'; continue }
        // 数据行
        const [zh = '', en = '', alias = ''] = cells
        const name = cleanCell(zh)
        if (!name) continue
        if (/^(中文|zh|term|术语)$/i.test(name)) continue
        out.terms.push({
          name,
          en: cleanCell(en),
          aliases: cleanCell(alias)
            ? cleanCell(alias).split(/[,，、;；]/).map((s) => s.trim()).filter(Boolean)
            : [],
        })
        continue
      }
      // 表格结束
      if (line === '') tableState = 'idle'
      continue
    }
  }

  // 去重（同名只保留第一次）
  const seen = new Set()
  out.terms = out.terms.filter((t) => {
    if (seen.has(t.name)) return false
    seen.add(t.name)
    return true
  })

  return out
}

function cleanCell(s) {
  return String(s ?? '')
    .replace(/<!--.*?-->/g, '')
    .replace(/^`+|`+$/g, '')
    .replace(/\*\*/g, '')
    .trim()
}
