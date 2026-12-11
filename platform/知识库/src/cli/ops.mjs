/**
 * 知识库操作面：写入、预演、校验的**唯一实现**。
 *
 * 为什么单独成文件：
 *   CLI（kb write / kb diff / kb check）与 HTTP（POST /api/doc、/api/check）
 *   必须是同一份代码的两个出入口。只要有一处各自实现，两处就会漂移，
 *   而「UI 是 CLI 的视图」这条原则要求分叉在结构上就不可能发生。
 *
 * 本模块不打印、不退出、不读 argv —— 它返回结构化结果，由调用方决定怎么呈现。
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync, unlinkSync } from 'node:fs'
import { join, dirname, normalize } from 'node:path'
import { checkMarkdownText } from './precheck.mjs'
import { parseMarkdown } from '../parser/markdown.mjs'

/** 写入失败的类别：调用方据此映射退出码 / HTTP 状态码。 */
export const WRITE_ERROR = {
  BAD_REQUEST: 'bad-request',   // 参数缺陷（缺内容、ID 无法推导）
  CONFLICT: 'conflict',         // 页面已存在且未声明 overwrite
  INVALID: 'invalid',           // 内容未通过校验
  FAILED: 'failed',             // 落盘阶段异常
}

/**
 * 从字符串或文档推导页面 ID（写入的落点）。
 * 优先级：显式 id → frontmatter id → 标题 → 正文 H1。
 */
export function deriveDocId({ id, markdown, dir, config }) {
  if (id) return String(id).replace(/\.md$/i, '').replace(/^content\//, '')

  // 去掉 BOM：Windows 编辑器（PowerShell 5 的 Set-Content -Encoding utf8、
  // 记事本另存为）会在文件头写入 U+FEFF，让开头的 --- 匹配不上，
  // 结果就是「frontmatter 明明写着 id，却报无法推导」。
  const src = String(markdown).replace(/^\uFEFF/, '')
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(src)
  const fmText = fm ? fm[1] : ''

  const fmId = /^id:\s*(.+)$/m.exec(fmText)
  if (fmId) {
    const v = fmId[1].trim().replace(/^["']|["']$/g, '').replace(/\.md$/i, '')
    if (v) return v
  }

  let title = ''
  const fmTitle = /^titles:\s*\{[^}]*zh:\s*([^,}]+)/m.exec(fmText) ?? /^title:\s*(.+)$/m.exec(fmText)
  if (fmTitle) title = fmTitle[1].trim().replace(/^["']|["']$/g, '')
  if (!title) {
    const h1 = /^#\s+(.+)$/m.exec(src)
    if (h1) title = h1[1].trim()
  }
  if (!title) {
    throw new Error('无法推导页面 ID：请提供 id 字段，或在 frontmatter 的 titles.zh / 正文 H1 中给出标题')
  }
  const defaultCat = String(
    dir ??
    Object.keys(config?.categories ?? {}).find((k) => k !== '_root' && k) ??
    '',
  ).replace(/^\/+|\/+$/g, '')
  const fileName = title
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^-|-$/g, '') || 'untitled'
  return defaultCat ? `${defaultCat}/${fileName}` : fileName
}

/** 页面 ID → content 下的绝对路径，并确认没有跳出 content 目录。 */
export function resolveDocPath(contentRoot, docId) {
  const target = join(contentRoot, docId + '.md')
  const a = normalize(target)
  const b = normalize(contentRoot)
  if (a !== b && !a.startsWith(b.endsWith('\\') ? b : b + '\\') && !a.startsWith(b + '/')) {
    throw new Error('id 非法：不能跳出 content 目录')
  }
  return target
}

/**
 * 对一段尚未落盘的 Markdown 运行完整校验（与 kb check 同一套校验器）。
 * @returns {Promise<{id: string, ok: boolean, issues: object[], summary: object, usedWhitelistTerms: number}>}
 */
export async function checkContent({ kb, markdown, id, dir }) {
  return checkMarkdownText({
    root: kb.root,
    config: kb.config,
    docs: kb.docs,
    whitelist: kb.whitelist,
    registry: kb.registry,
    markdown,
    id,
    dir,
  })
}

/**
 * 写入一页。校验通过才落盘，落盘用「临时文件 + rename」保证原子性。
 *
 * @param {object} opts
 * @param {object} opts.kb        loadKb() 的产物（需要 docs / whitelist / config / root）
 * @param {string} opts.markdown  页面全文（含 frontmatter）
 * @param {string} [opts.id]      显式页面 ID
 * @param {string} [opts.dir]     ID 未给出时的落位目录
 * @param {boolean} [opts.overwrite] 允许覆盖已存在的页面
 * @param {boolean} [opts.force]     强制写入未通过校验的内容
 * @returns {Promise<object>} 统一的结果对象
 */
export async function writeDoc({ kb, markdown: rawMarkdown, id, dir, overwrite = false, force = false }) {
  let markdown = rawMarkdown
  if (!markdown || !String(markdown).trim()) {
    return { ok: false, error: WRITE_ERROR.BAD_REQUEST, message: '缺少 markdown 内容', hint: '请传入页面全文（含 frontmatter）' }
  }
  // BOM 会让 frontmatter 的 --- 落在第 0 列之外，落盘后同样会污染解析，统一剥掉
  markdown = String(markdown).replace(/^\uFEFF/, '')

  // 1) 先校验（含 ID 推导），不合规的内容不允许落盘
  let pre
  try {
    pre = await checkContent({ kb, markdown, id, dir })
  } catch (err) {
    return { ok: false, error: WRITE_ERROR.BAD_REQUEST, message: err.message, hint: '请提供 id，或在 frontmatter 的 titles.zh 中给出标题' }
  }

  const blocking = pre.issues.filter((i) => i.severity === 'error')
  if (blocking.length && !force) {
    return {
      ok: false,
      error: WRITE_ERROR.INVALID,
      id: pre.id,
      issues: pre.issues,
      blocking,
      summary: pre.summary,
      message: '写入被拒绝：内容未通过校验',
      hint: '修正上述错误后重试；确需强制写入请加 --force',
    }
  }

  const docId = id ? String(id).replace(/\.md$/i, '').replace(/^content\//, '') : pre.id
  const contentRoot = join(kb.root, kb.config.contentRoot ?? 'content')
  let target
  try {
    target = resolveDocPath(contentRoot, docId)
  } catch (err) {
    return { ok: false, error: WRITE_ERROR.BAD_REQUEST, id: docId, message: err.message }
  }

  if (existsSync(target) && !overwrite) {
    return {
      ok: false,
      error: WRITE_ERROR.CONFLICT,
      id: docId,
      message: `页面已存在: ${docId}`,
      hint: '加 --overwrite 覆盖（覆盖前可先用 kb diff 预演差异）',
    }
  }

  // 2) 原子写入
  const created = !existsSync(target)
  mkdirSync(dirname(target), { recursive: true })
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`
  try {
    writeFileSync(tmp, markdown, 'utf8')
    renameSync(tmp, target)
  } catch (err) {
    try { if (existsSync(tmp)) unlinkSync(tmp) } catch { /* 清理失败不影响主错误 */ }
    return { ok: false, error: WRITE_ERROR.FAILED, id: docId, message: `落盘失败: ${err.message}` }
  }

  return {
    ok: true,
    id: docId,
    path: `content/${docId}.md`,
    absPath: target,
    created,
    forced: blocking.length > 0,
    issues: pre.issues,
    summary: pre.summary,
  }
}

/* ============================ 差异预演 ============================ */

/**
 * 把 Markdown 拆成「frontmatter 字段表」与「正文行」。
 * 不用完整 YAML 解析：预演只需要逐字段比对的粒度，
 * 而字段顺序、缩进变化对读者意义不大。
 */
export function splitFrontmatter(text) {
  const src = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const lines = src.split('\n')
  if (lines[0] === undefined || lines[0].trim() !== '---') {
    return { hasFrontmatter: false, fields: [], bodyLines: lines }
  }
  let end = -1
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---' || lines[i].trim() === '...') { end = i; break }
  }
  if (end === -1) return { hasFrontmatter: false, fields: [], bodyLines: lines }
  const fields = lines.slice(1, end).map((ln) => {
    const m = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(ln)
    return m ? { key: m[1], value: m[2].trim() } : { key: null, value: ln.trim(), raw: ln }
  })
  return { hasFrontmatter: true, fields, bodyLines: lines.slice(end + 1), rawFrontmatter: lines.slice(1, end) }
}

const WM = { SAME: 'same', CHANGED: 'changed', ADDED: 'added', REMOVED: 'removed' }

/** frontmatter 字段级差异（保留顺序：先出现的键在前）。 */
export function diffFrontmatter(oldText, newText) {
  const a = splitFrontmatter(oldText ?? '')
  const b = splitFrontmatter(newText ?? '')
  const order = []
  const oldMap = new Map()
  const newMap = new Map()
  for (const f of a.fields) {
    if (!f.key) continue
    if (!oldMap.has(f.key)) order.push(f.key)
    oldMap.set(f.key, f.value)
  }
  for (const f of b.fields) {
    if (!f.key) continue
    if (!oldMap.has(f.key) && !newMap.has(f.key)) order.push(f.key)
    newMap.set(f.key, f.value)
  }
  const out = []
  for (const k of order) {
    const before = oldMap.get(k)
    const after = newMap.get(k)
    if (before === after) out.push({ key: k, status: WM.SAME, before, after })
    else if (before === undefined) out.push({ key: k, status: WM.ADDED, before: null, after })
    else if (after === undefined) out.push({ key: k, status: WM.REMOVED, before, after: null })
    else out.push({ key: k, status: WM.CHANGED, before, after })
  }
  return {
    beforeHasFrontmatter: a.hasFrontmatter,
    afterHasFrontmatter: b.hasFrontmatter,
    fields: out,
    changed: out.filter((f) => f.status !== WM.SAME),
  }
}

/**
 * 逐行差异：LCS 求最长公共子序列，再反推增删。
 *
 * 为什么不用 Myers：这里要的是「人能读的预演」，页面长度在数百行量级，
 * O(n·m) 的 DP 完全够用，而实现短到可以一眼看懂、不必依赖外部库。
 */
export function diffLines(oldText, newText) {
  const a = String(oldText ?? '').replace(/\r\n?/g, '\n').split('\n')
  const b = String(newText ?? '').replace(/\r\n?/g, '\n').split('\n')
  const n = a.length
  const m = b.length
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const ops = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) { ops.push({ type: ' ', text: a[i], aLine: i + 1, bLine: j + 1 }); i++; j++ }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ type: '-', text: a[i], aLine: i + 1, bLine: null }); i++ }
    else { ops.push({ type: '+', text: b[j], aLine: null, bLine: j + 1 }); j++ }
  }
  while (i < n) { ops.push({ type: '-', text: a[i], aLine: i + 1, bLine: null }); i++ }
  while (j < m) { ops.push({ type: '+', text: b[j], aLine: null, bLine: j + 1 }); j++ }

  const added = ops.filter((o) => o.type === '+').length
  const removed = ops.filter((o) => o.type === '-').length
  // 上下文窗口：只保留变更行前后 2 行，其余折成「省略 N 行」
  const CTX = 2
  const keep = new Set()
  ops.forEach((o, idx) => {
    if (o.type === ' ') return
    for (let k = Math.max(0, idx - CTX); k <= Math.min(ops.length - 1, idx + CTX); k++) keep.add(k)
  })
  const hunks = []
  let gap = 0
  ops.forEach((o, idx) => {
    if (!keep.has(idx)) { gap++; return }
    if (gap) { hunks.push({ type: '~', text: `…… 省略 ${gap} 行未变 ……` }); gap = 0 }
    hunks.push(o)
  })
  if (gap) hunks.push({ type: '~', text: `…… 省略 ${gap} 行未变 ……` })

  return { added, removed, ops, hunks, identical: added === 0 && removed === 0 }
}

/**
 * 预演：把草稿与「库里已有页面」做差异对照，并给出写入结局。
 *
 * 它回答的是「如果现在 kb write 会发生什么」：
 *   新建 → 校验结论 + 落点
 *   覆盖 → 校验结论 + frontmatter 改动 + 正文改动
 * 任何情况下都不写文件——这是 diff 与 write 的唯一区别。
 */
export async function planWrite({ kb, id, markdown, dir }) {
  let docId
  try {
    docId = deriveDocId({ id, markdown, dir, config: kb.config })
  } catch (err) {
    return { ok: false, error: WRITE_ERROR.BAD_REQUEST, message: err.message }
  }

  const contentRoot = join(kb.root, kb.config.contentRoot ?? 'content')
  let target
  try {
    target = resolveDocPath(contentRoot, docId)
  } catch (err) {
    return { ok: false, error: WRITE_ERROR.BAD_REQUEST, id: docId, message: err.message }
  }

  const existing = kb.docs.find((d) => d.id === docId)
  const exists = Boolean(existing) || existsSync(target)
  const currentText = exists && existsSync(target) ? readFileSync(target, 'utf8') : null

  const pre = await checkContent({ kb, markdown, id: docId, dir })
  const blocking = pre.issues.filter((i) => i.severity === 'error')

  const diff = exists
    ? {
      frontmatter: diffFrontmatter(currentText ?? '', markdown),
      body: diffLines(
        splitFrontmatter(currentText ?? '').bodyLines.join('\n'),
        splitFrontmatter(markdown).bodyLines.join('\n'),
      ),
      byteDelta: Buffer.byteLength(markdown, 'utf8') - Buffer.byteLength(currentText ?? '', 'utf8'),
    }
    : null

  return {
    ok: true,
    id: docId,
    path: `content/${docId}.md`,
    exists,
    status: exists ? 'overwrite' : 'create',
    // 若不声明 overwrite，编写此刻会被 409 拒绝；若不修正 error，会被 422 拒绝
    writable: { withOverwrite: exists ? blocking.length === 0 : true, needsFix: blocking.length > 0 },
    issues: pre.issues,
    blocking,
    summary: pre.summary,
    diff,
    // 草稿自身的统计，便于判断「我是不是写了一篇比原文短得多的东西」
    draft: summarizeMarkdown(markdown, docId),
    current: currentText == null ? null : summarizeMarkdown(currentText, docId),
  }
}

/** 一篇 Markdown 的行数与字数，用于差异预演时的体量对照。 */
export function summarizeMarkdown(text, id = '') {
  const parsed = parseMarkdown(text, { id, path: `content/${id}.md` })
  return {
    bytes: Buffer.byteLength(text, 'utf8'),
    lines: String(text).split('\n').length,
    cjk: parsed.cjkCount,
    words: parsed.wordCount,
  }
}
