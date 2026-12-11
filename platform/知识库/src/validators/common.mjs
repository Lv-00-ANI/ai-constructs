/**
 * 校验器共享工具：问题对象的统一构造与汇总。
 *
 * 每条问题固定形状，保证 CLI、HTTP、CI 三处消费同一结构：
 *   {file, line, severity, code, message, hint?}
 * severity: error（阻断构建）| warn（提示）| info（参考）
 */
export const SEVERITY = { ERROR: 'error', WARN: 'warn', INFO: 'info' }

export function issue(file, line, severity, code, message, hint) {
  const o = { file, line: line ?? 1, severity, code, message }
  if (hint) o.hint = hint
  return o
}

export function error(file, line, code, message, hint) {
  return issue(file, line, SEVERITY.ERROR, code, message, hint)
}

export function warn(file, line, code, message, hint) {
  return issue(file, line, SEVERITY.WARN, code, message, hint)
}

export function info(file, line, code, message, hint) {
  return issue(file, line, SEVERITY.INFO, code, message, hint)
}

/** 统计按严重级分组的数量。 */
export function summarize(issues) {
  const out = { error: 0, warn: 0, info: 0, total: issues.length }
  for (const i of issues) out[i.severity] = (out[i.severity] ?? 0) + 1
  return out
}

/**
 * 页面 ID 的期望值：content 相对路径去扩展名。
 * 用于 schema 校验：frontmatter 里的 id 必须与之相同，否则链接会指向别处。
 */
export function expectedId(doc) {
  return doc.id
}
