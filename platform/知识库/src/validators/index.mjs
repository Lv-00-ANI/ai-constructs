/**
 * 校验编排：加载知识库 → 依次运行配置里的校验器 → 汇总。
 *
 * 编排器本身不认识任何具体校验规则，只按注册表名字加载实现，
 * 新增校验器 = src/validators/ 下放文件（或 plugins/ 下放文件）+ 配置加名字。
 */
import { summarize } from './common.mjs'
import { loadWhitelist } from './whitelist.mjs'

export { loadWhitelist }

/**
 * 运行配置里启用的全部校验器。
 * @param {object} opts
 * @param {import('../contracts/registry.mjs').Registry} opts.registry
 * @param {object} opts.config
 * @param {any[]} opts.docs
 * @param {object} opts.whitelist
 * @param {string} opts.root
 */
export async function runChecks(opts) {
  const issues = []
  const context = {
    config: opts.config,
    docs: opts.docs,
    whitelist: opts.whitelist,
    root: opts.root,
  }

  for (const name of opts.config.plugins?.validators ?? []) {
    let validator
    try {
      validator = await opts.registry.resolve('validator', name, opts.root)
    } catch (err) {
      issues.push({
        file: '(validator)',
        line: 1,
        severity: 'error',
        code: 'validator/missing',
        message: `校验器 ${name} 未找到: ${err.message}`,
      })
      continue
    }
    try {
      const found = validator.check(context) ?? []
      for (const i of found) issues.push({ from: validator.name, ...i })
    } catch (err) {
      issues.push({
        file: '(validator)',
        line: 1,
        severity: 'error',
        code: 'validator/crash',
        message: `校验器 ${name} 运行异常: ${err.message}`,
      })
    }
  }

  issues.sort(bySeverityThenFile)
  return { issues, summary: summarize(issues) }
}

function severityRank(s) {
  return s === 'error' ? 0 : s === 'warn' ? 1 : 2
}

function bySeverityThenFile(a, b) {
  return severityRank(a.severity) - severityRank(b.severity) ||
    String(a.file).localeCompare(String(b.file)) ||
    a.line - b.line
}
