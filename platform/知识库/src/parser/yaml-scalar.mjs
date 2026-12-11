/**
 * YAML 标量解析：把右侧文本转成对应 JS 值。
 * 与 yaml.mjs 分离，便于单独测试类型推断规则。
 */

const NULLS = new Set(['null', 'Null', 'NULL', '~', ''])
const TRUES = new Set(['true', 'True', 'TRUE', 'yes', 'Yes', 'on', 'On'])
const FALSES = new Set(['false', 'False', 'FALSE', 'no', 'No', 'off', 'Off'])

export function parseScalarToken(text, errors = [], line = 0) {
  const s = text.trim()
  if (s === '') return null

  if (s.startsWith('"')) {
    if (!s.endsWith('"') || s.length < 2) {
      errors.push({ line, message: `双引号未闭合: ${s}` })
      return s
    }
    return s.slice(1, -1)
      .replace(/\\n/g, '\n').replace(/\\t/g, '\t')
      .replace(/\\"/g, '"').replace(/\\\\/g, '\\')
  }
  if (s.startsWith("'")) {
    if (!s.endsWith("'") || s.length < 2) {
      errors.push({ line, message: `单引号未闭合: ${s}` })
      return s
    }
    return s.slice(1, -1).replace(/''/g, "'")
  }
  if (s.startsWith('[')) {
    if (!s.endsWith(']')) { errors.push({ line, message: `行内数组未闭合: ${s}` }); return s }
    const inner = s.slice(1, -1)
    return splitFlow(inner).map((part) => parseScalarToken(part, errors, line))
  }
  if (s.startsWith('{')) {
    if (!s.endsWith('}')) { errors.push({ line, message: `行内映射未闭合: ${s}` }); return s }
    const out = {}
    for (const part of splitFlow(s.slice(1, -1))) {
      const idx = part.indexOf(':')
      if (idx <= 0) { errors.push({ line, message: `行内映射项无效: ${part}` }); continue }
      out[part.slice(0, idx).trim()] = parseScalarToken(part.slice(idx + 1), errors, line)
    }
    return out
  }
  if (NULLS.has(s)) return null
  if (TRUES.has(s)) return true
  if (FALSES.has(s)) return false
  if (/^-?\d+$/.test(s)) {
    const n = Number(s)
    return Number.isSafeInteger(n) ? n : s
  }
  if (/^-?\d+\.\d+$/.test(s) && Number.isFinite(Number(s))) return Number(s)
  // 日期保持字符串，避免时区歧义
  return s
}

function splitFlow(s) {
  const out = []
  let cur = '', inS = false, inD = false, depth = 0
  for (const ch of s) {
    if (ch === "'" && !inD) inS = !inS
    else if (ch === '"' && !inS) inD = !inD
    else if (!inS && !inD) {
      if (ch === '[' || ch === '{') depth++
      else if (ch === ']' || ch === '}') depth--
      else if (ch === ',' && depth === 0) { out.push(cur); cur = ''; continue }
    }
    cur += ch
  }
  if (cur.trim() !== '') out.push(cur)
  return out.map((x) => x.trim()).filter((x) => x !== '')
}
