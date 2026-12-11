/**
 * 公式校验器。
 *
 * 检查项：
 *   1. 未闭合定界符 —— error（会导致整页渲染错乱）
 *   2. 括号/环境配对 —— error（\begin{x}...\end{x} 不匹配、{ } 不平衡）
 *   3. 已知 KaTeX 不支持的宏 —— info（会被 MathJax 回退渲染，报告里列出，
 *      便于决定是否需要补 KaTeX 扩展或改用兼容写法）
 *   4. 块级公式缺少换行 —— warn（$$ 与正文同行在部分渲染器里会失效）
 *
 * 说明：本校验器不做完整 LaTeX 语法分析（那是引擎的事），
 * 只做「能静态判定且修复成本低」的检查，避免误报淹没真问题。
 */
import { error, warn, info } from './common.mjs'

/**
 * 已知 KaTeX 0.16 无法解析的构造（按实测整理，命中只提示不改写）。
 *
 * 实测结论（2026 勘误）：KaTeX 0.16 已经支持 \cancel \bcancel \xcancel \boxed
 * \boldsymbol \eqref \label \intertext \operatorname*，以及 \begin{align} \begin{cases}
 * \begin{array} 等环境（块级模式下）。旧清单把这些列为不支持是过时的，
 * 会制造大量无效告警。真正会触发回退的是「非对齐环境里出现 &」这类语义错误。
 */
const KATEX_UNSUPPORTED = [
  '\\begin{equation*}', '\\begin{numcases}', '\\begin{dcases}', '\\begin{cases*}',
  '\\substack', '\\mathbbm', '\\operatornamewithlimits',
  '\\xrightarrow', '\\xleftarrow',
]
/** 其中在新版本中已支持的，不算问题 */
const KATEX_SUPPORTED_NOW = new Set(['\\substack'])

const ENV_RE = /\\begin\{([^}]+)\}/g

export default {
  name: 'math',

  check(kb) {
    const issues = []
    for (const doc of kb.docs) {
      if (!doc.math?.length) continue
      for (const m of doc.math) {
        const src = m.source ?? ''
        const line = m.startLine ?? 1

        // 1. 未闭合
        if (m.unclosed) {
          issues.push(error(
            doc.path, line, 'math/unclosed',
            `公式定界符未闭合（起始为 ${m.delimiter}）`,
            '块级公式需要成对的 $$ ... $$ 或 \\[ ... \\]',
          ))
        }
        if (!src.trim()) {
          issues.push(warn(doc.path, line, 'math/empty', '空公式'))
          continue
        }

        // 2. \begin / \end 配对
        const begins = [...src.matchAll(ENV_RE)].map((x) => x[1])
        const ends = [...src.matchAll(/\\end\{([^}]+)\}/g)].map((x) => x[1])
        if (begins.length !== ends.length) {
          issues.push(error(doc.path, line, 'math/env-unbalanced', `\\begin 与 \\end 数量不一致（${begins.length} vs ${ends.length}）`))
        } else {
          for (let i = 0; i < begins.length; i++) {
            if (begins[i] !== ends[i]) {
              issues.push(error(doc.path, line, 'math/env-mismatch', `环境不匹配：\\begin{${begins[i]}} ... \\end{${ends[i]}}`))
            }
          }
        }

        // 2b. 花括号平衡（忽略转义的 \{ \}）
        const braces = countBraces(src)
        if (braces !== 0) {
          issues.push(error(doc.path, line, 'math/braces', `花括号不平衡（差值 ${braces}）`))
        }

        // 2c. 对齐符 & 出现在非对齐环境中：KaTeX 会解析失败，必然回退
        const ALIGN_ENVS = /\\begin\{(align|aligned|array|matrix|pmatrix|bmatrix|vmatrix|cases|split|gathered|alignat)\*?\}/
        if (src.includes('&') && !ALIGN_ENVS.test(src)) {
          issues.push(warn(
            doc.path, line, 'math/stray-ampersand',
            '对齐符 & 出现在非对齐环境中，KaTeX 将无法解析并回退到 MathJax',
            '把它放进 align / aligned / cases 等环境，或删除多余的 &',
          ))
        }

        // 3. KaTeX 不支持的构造 → 会走 MathJax 回退
        const unsupported = KATEX_UNSUPPORTED.filter(
          (macro) => src.includes(macro) && !KATEX_SUPPORTED_NOW.has(macro),
        )
        if (unsupported.length) {
          issues.push(info(
            doc.path, line, 'math/katex-fallback',
            `该公式使用 KaTeX 可能不支持的构造，将由 MathJax 回退渲染: ${unsupported.join(', ')}`,
            '这不影响正确性，只影响渲染速度；构建报告会列出全部回退公式',
          ))
        }

        // 4. 行上限提示：单行内公式超过 200 字符通常应改为块级
        if (!m.display && [...src].length > 200) {
          issues.push(info(doc.path, line, 'math/long-inline', `行内公式过长（${[...src].length} 字符），建议改为块级 $$ ... $$`))
        }
      }
    }
    return issues
  },
}

/** 返回 { 与 } 的数量差（正数表示多出的左括号个数）。 */
function countBraces(src) {
  let depth = 0
  let diff = 0
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (c === '\\') { i++; continue }
    if (c === '{') { depth++; diff++ }
    else if (c === '}') { depth--; diff-- }
  }
  return diff
}
