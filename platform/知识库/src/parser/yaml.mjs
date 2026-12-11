/**
 * 严格化的 YAML 子集解析器（frontmatter 专用）。
 *
 * 实现方式：缩进 token 化 + 按块递归。相比行式状态机，递归解析对
 * 「映射套数组套映射」这类结构更不容易出错，并能精确报告行号。
 *
 * 支持:  标量 / 行内数组 [..] / 行内映射 {..} / 嵌套映射 / 数组(- ) /
 *        块标量 | 与 > / 单双引号字符串 / # 注释
 * 显式不支持（frontmatter 用不到，遇到即报错而非静默吞掉）:
 *        锚点 &、别名 *、多文档 ---、复杂流式嵌套
 */
import { parseScalarToken } from './yaml-scalar.mjs'

export function parseYaml(text, startLine = 1) {
  const rawLines = String(text).replace(/\r\n?/g, '\n').split('\n')
  const errors = []

  /** 预处理：去掉空行与纯注释行，但保留块标量需要看原始缩进的场合由调用方处理 */
  const tokens = []
  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i]
    if (/^\s*$/.test(raw)) continue
    const stripped = stripTrailingComment(raw)
    if (/^\s*$/.test(stripped)) continue
    const indent = stripped.length - stripped.trimStart().length
    tokens.push({
      indent,
      text: stripped.trim(),
      line: i + startLine,
      rawIndex: i,
    })
  }

  let pos = 0

  function peek() { return tokens[pos] }
  function next() { return tokens[pos++] }

  function parseBlock(indent) {
    const first = peek()
    if (!first) return null
    if (first.text === '-' || first.text.startsWith('- ')) return parseArray(indent)
    return parseMap(indent)
  }

  function parseArray(indent) {
    const arr = []
    while (pos < tokens.length) {
      const t = peek()
      if (t.indent < indent) break
      if (t.indent > indent) { errors.push({ line: t.line, message: `缩进过深: ${t.text}` }); next(); continue }
      if (!(t.text === '-' || t.text.startsWith('- '))) break
      next()
      const rest = t.text === '-' ? '' : t.text.slice(2).trim()
      if (rest === '') {
        const child = peek()
        if (child && child.indent > indent) arr.push(parseBlock(child.indent))
        else arr.push(null)
      } else if (/^[^\s:：][^:：]*:\s*/.test(rest) || /^[^\s:：][^:：]*:$/.test(rest)) {
        // "- key: value" —— 以该行为起点构造一个映射（允许后续同缩进子键）
        const obj = {}
        const m = /^([^:：]+):\s*(.*)$/.exec(rest)
        const key = unquoteKey(m[1])
        const val = m[2].trim()
        obj[key] = val === '' ? null : parseScalarToken(val, errors, t.line)
        // 后续子键（缩进 > indent）
        while (pos < tokens.length && peek().indent > indent) {
          const sub = peek()
          // 该子键的缩进即映射缩进
          const subMap = parseMap(sub.indent)
          Object.assign(obj, subMap)
          break
        }
        arr.push(obj)
      } else {
        const v = parseScalarToken(rest, errors, t.line)
        if (v === '|' || v === '>') {
          arr.push('') // 不常见，留空
        } else arr.push(v)
      }
    }
    return arr
  }

  function parseMap(indent) {
    const obj = {}
    while (pos < tokens.length) {
      const t = peek()
      if (t.indent < indent) break
      if (t.indent > indent) { errors.push({ line: t.line, message: `意外的缩进: ${t.text}` }); next(); continue }
      if (t.text === '-' || t.text.startsWith('- ')) break
      const m = /^([^:：]+):\s*(.*)$/.exec(t.text)
      if (!m) { errors.push({ line: t.line, message: `无法解析的行: ${t.text}` }); next(); continue }
      next()
      const key = unquoteKey(m[1])
      const rest = m[2].trim()

      // 块标量
      const bs = /^([|>])([+-]?)$/.exec(rest)
      if (bs) {
        const folded = bs[1] === '>'
        const chunks = []
        const baseRaw = t.rawIndex + 1
        let j = baseRaw
        let minIndent = Infinity
        const collected = []
        while (j < rawLines.length) {
          const l = rawLines[j]
          if (/^\s*$/.test(l)) { collected.push(null); j++; continue }
          const ind = l.length - l.trimStart().length
          if (ind <= indent) break
          if (minIndent === Infinity) minIndent = ind
          if (ind < minIndent) break
          collected.push(l.slice(minIndent))
          j++
        }
        while (collected.length && collected[collected.length - 1] === null) collected.pop()
        const textJoined = collected.map((c) => (c === null ? '' : c)).join('\n')
        chunks.push(folded ? textJoined.replace(/(?<!\n)\n(?!\n)/g, ' ') : textJoined)
        obj[key] = chunks.join('\n').trim()
        // 跳过已消费的 token
        while (pos < tokens.length && tokens[pos].rawIndex < j) pos++
        continue
      }

      if (rest === '') {
        const child = peek()
        if (child && child.indent > indent) obj[key] = parseBlock(child.indent)
        else obj[key] = null
      } else {
        obj[key] = parseScalarToken(rest, errors, t.line)
      }
    }
    return obj
  }

  let data = {}
  if (tokens.length) {
    // 顶层可能是映射或数组
    const rootIndent = tokens[0].indent
    const top = tokens[0].text === '-' || tokens[0].text.startsWith('- ')
      ? parseArray(rootIndent)
      : parseMap(rootIndent)
    data = Array.isArray(top) ? { __root_array__: top } : top
  }
  return { data, errors }
}

function stripTrailingComment(s) {
  let inS = false, inD = false
  for (let k = 0; k < s.length; k++) {
    const ch = s[k]
    if (ch === "'" && !inD) inS = !inS
    else if (ch === '"' && !inS) inD = !inD
    else if (ch === '#' && !inS && !inD && (k === 0 || /\s/.test(s[k - 1]))) return s.slice(0, k)
  }
  return s
}

function unquoteKey(k) {
  const s = k.trim()
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return s.slice(1, -1)
  return s
}
