#!/usr/bin/env node
/**
 * CLI 入口：人与 AI 共用的操作面。
 *
 *   kb build              构建索引 + 校验 + 静态站点
 *   kb check              只校验，按严重级分组输出，可 --json
 *   kb search <query>     四路融合检索（可 --json --routes=... --topK=N）
 *   kb write <file>       写入/覆盖页面（校验通过才落盘；可 --stdin）
 *   kb diff <id> <file>   写入前预演：草稿 vs 已有页面的差异 + 校验结论
 *   kb new <标题>          新建词条页（按模板生成，自动补 frontmatter）
 *   kb stub <术语...>      为缺失术语生成占位页（批量）
 *   kb index              只重建检索索引（不生成站点）
 *   kb stats              输出统计与各路后端状态
 *   kb serve              启动本地 HTTP 接口（AI 写入/检索通道）
 *   kb terms              列出白名单术语及落点状态
 *   kb model list|add|remove|usage   数据模型注册表（类型 / 状态 / 来源 / 骨架）
 *   kb cat list|add|remove           分类注册表
 *   kb extract <url>      设计提取流水线（三问判定 → 四档产出）
 *   kb help               帮助
 *
 * 全局选项：--root <path> 指定仓库根；--json 机器可读输出。
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { loadKb, PKG_ROOT } from './context.mjs'
import { writeDoc, planWrite, WRITE_ERROR } from './ops.mjs'
import {
  readConfigFile, usageOf, addType, removeType, addScalar, removeScalar,
  addCategory, removeCategory, pagesUsingType,
} from './model.mjs'
import { skeletonFor, listSkeletons } from '../validators/skeleton.mjs'
import { buildSite } from '../render/static-html.mjs'

const args = process.argv.slice(2)
const globalOpts = parseGlobals(args)
// 取值的选项：它们后面那一个参数是值，不是位置参数。
const VALUE_FLAGS = new Set(['--root', '--topK', '--top', '--port', '--id', '--dir'])
const valueIndices = new Set()
for (let i = 0; i < args.length; i++) {
  if (VALUE_FLAGS.has(args[i])) valueIndices.add(i + 1)
}
// 第一个非选项参数是命令名；其后所有非选项参数按顺序组成查询/标题（保持包含空格）。
// 必须排除选项的取值，否则 `kb --root <path> diff ...` 会把路径当成命令名。
const firstPositional = args.findIndex((a, i) => !a.startsWith('-') && !valueIndices.has(i))
const cmd = firstPositional >= 0 ? args[firstPositional] : 'help'
const positional = collectPositional(args, firstPositional)

/**
 * 收集位置参数：跳过选项名，也跳过选项名后面的取值。
 * 不这样做的话 `kb search "中值定理" --topK 5` 会把 "5" 当成查询的一部分。
 */
function collectPositional(argv, startIdx) {
  const out = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (i === startIdx) continue
    if (VALUE_FLAGS.has(a)) { i++; continue }
    if (a.startsWith('-')) continue
    out.push(a)
  }
  return out
}

function parseGlobals(argv) {
  const o = { root: PKG_ROOT, json: false, topK: null, routes: null, quiet: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--root') o.root = resolve(argv[++i])
    else if (a === '--json') o.json = true
    else if (a === '--quiet') o.quiet = true
    else if (a === '--topK') o.topK = Number(argv[++i])
    else if (a.startsWith('--routes=')) o.routes = a.slice(9).split(',').map((s) => s.trim()).filter(Boolean)
    else if (a === '--top') o.topK = Number(argv[++i])
  }
  return o
}

const COLOR = process.stdout.isTTY && !globalOpts.json
const c = {
  red: (s) => (COLOR ? `\x1b[31m${s}\x1b[0m` : s),
  yellow: (s) => (COLOR ? `\x1b[33m${s}\x1b[0m` : s),
  dim: (s) => (COLOR ? `\x1b[2m${s}\x1b[0m` : s),
  bold: (s) => (COLOR ? `\x1b[1m${s}\x1b[0m` : s),
  green: (s) => (COLOR ? `\x1b[32m${s}\x1b[0m` : s),
}

function out(s = '') { if (!globalOpts.quiet) console.log(s) }
function fail(msg, code = 1) { console.error(c.red(`错误: ${msg}`)); process.exit(code) }

const commands = {
  async help() {
    out(`知识库 CLI

用法: kb <命令> [选项]

命令:
  build                重建索引 + 校验 + 生成静态站点（默认全部）
  check                仅校验（--strict 把 warn 也当失败）
  search <查询>        四路融合检索
  write <文件>         写入/覆盖页面（校验通过才落盘；--stdin 从管道读入）
  diff <id> <文件>     写入前预演：草稿 vs 已有页面
  new <标题>           新建词条页
  stub <术语...>       为缺失术语生成占位页
  index                仅重建检索索引
  stats                统计与后端状态
  terms                白名单术语及落点状态
  model list|add|remove|usage   数据模型注册表（类型 / 状态 / 来源 / 骨架）
  cat list|add|remove           分类注册表
  extract <url>        设计提取：抓取 → 切候选 → 检索对比 → 三问判定 → 草稿
  serve [--port N]     启动本地 HTTP 接口
  help                 显示本帮助

选项:
  --root <path>        仓库根目录（默认当前包根）
  --json               以 JSON 输出结果（机器可读，供 AI 消费）
  --topK <N>           检索返回条数
  --routes=a,b         限定检索通路: term,fts5,vector,graph,bm25
  --quiet              安静模式

写入选项:
  --stdin              从标准输入读取页面全文（与文件路径二选一）
  --overwrite          覆盖已存在的页面（否则 409 / 退出码 3）
  --force              强制写入未通过校验的内容（页面会持续被 kb check 报错）
  --id <id>            显式指定页面 ID（默认从 frontmatter id 或标题推导）
  --dir <目录>         未给出 ID 时的落位目录

退出码: 0 成功 · 2 参数缺陷 · 3 页面已存在 · 4 内容未通过校验

注册表命令（类型与分类都可注册、可注销）:
  kb model list                        列出类型/状态/来源/骨架，并标出「页面在用但未登记」的条目
  kb model add edge --label 边界案例 --skeleton design
  kb model usage design                看看哪些页面用了这个类型
  kb model remove edge [--force]       仍被页面引用时拒绝；--force 保留页面但校验器报 error
  kb cat list / kb cat add memory/prefix --label 前缀缓存 / kb cat remove <path> [--force]

设计提取:
  kb extract <url> --dry-run           只判定，不产出草稿
  kb extract <url> --target proj/vllm  标注归属项目，草稿落到 .dsh-kb/extract-drafts/
  三个必答问题：库里有没有等价物 / 库外早有的话它是什么 / 差异在机制、取舍还是边界
  四档产出：加 implemented_by · 补权衡 · 新建 design 页 · 新建 + novel: true
  注意：novel 下降不是收敛信号——基线不存在收敛，设计空间本身是开放的

查询语法: title:  alias:  tag:  cat:  type:  status:  lang:  id:
          "精确短语"  AND  OR  NOT  -排除  ~模糊

示例:
  kb search "中值定理"
  kb search 'title:傅里叶 tag:定理 -status:draft'
  kb build
  kb check --json
  kb diff proj/vllm draft.md
  kb write draft.md --overwrite
  cat page.md | kb write --stdin
`)
  },

  async check() {
    const strict = args.includes('--strict')
    const kb = await loadKb({ root: globalOpts.root, withChecks: true })
    const { issues, summary } = { issues: kb.issues, summary: kb.summary }
    if (globalOpts.json) {
      console.log(JSON.stringify({ summary, issues }, null, 2))
      process.exit(strict ? (summary.warn > 0 || summary.error > 0 ? 1 : 0) : summary.error > 0 ? 1 : 0)
    }
    printIssues(issues, summary)
    process.exit(strict ? (summary.error + summary.warn > 0 ? 1 : 0) : summary.error > 0 ? 1 : 0)
  },

  async build() {
    const t0 = Date.now()
    const kb = await loadKb({ root: globalOpts.root, withSearch: true, withChecks: true })
    const issues = kb.issues
    const summary = kb.summary

    if (!globalOpts.json) {
      out(c.bold('知识库构建'))
      out(c.dim(`  文档 ${kb.docs.length} 篇 · 配置 ${kb.config.contentRoot ?? 'content'} · 站点 ${kb.config.siteRoot ?? 'site'}`))
      out()
    }

    const stats = kb.engine.stats()
    if (!globalOpts.json) {
      out(c.bold('检索后端'))
      for (const b of stats.backends) {
        const detail = Object.entries(b).filter(([k]) => k !== 'name' && k !== 'weight')
          .map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' ')
        out(`  ${b.name.padEnd(8)} w=${String(b.weight).padEnd(4)} ${c.dim(detail)}`)
      }
      if (stats.errors?.length) {
        for (const e of stats.errors) out(c.yellow(`  ! 后端 ${e.backend} 失败: ${e.message}`))
      }
      out()
    }

    // 静态站点
    const renderer = await kb.registry.resolve('renderer', kb.config.plugins?.renderer ?? 'builtin:static-html', kb.root)
    let siteInfo = null
    try {
      siteInfo = await renderer.render({
        docs: kb.docs,
        config: kb.config,
        siteRoot: kb.siteRoot,
        root: kb.root,
        issues,
        stats,
        whitelist: kb.whitelist,
      })
      if (!globalOpts.json) {
        out(c.bold('静态站点'))
        out(`  输出 ${kb.siteRoot}`)
        out(`  ${siteInfo.pages} 个文件 · 公式 ${siteInfo.math.total} 个（KaTeX ${siteInfo.math.katex}，MathJax ${siteInfo.math.mathjax}，源码 ${siteInfo.math.plain}）`)
        if (!siteInfo.katex) out(c.yellow('  ! 未检测到 KaTeX，公式将以 LaTeX 源码呈现'))
        if (siteInfo.fallback) out(c.yellow(`  ! ${siteInfo.fallback} 个公式需要 MathJax 回退`))
        out()
      }
    } catch (err) {
      fail(`站点渲染失败: ${err.message}\n${err.stack}`)
    }

    // 索引落盘（供检查与后续增量使用）
    const indexDir = kb.indexRoot
    mkdirSync(indexDir, { recursive: true })
    writeFileSync(join(indexDir, 'stats.json'), JSON.stringify({
      builtAt: new Date().toISOString(),
      docs: kb.docs.length,
      stats,
      summary,
    }, null, 2), 'utf8')

    if (globalOpts.json) {
      console.log(JSON.stringify({ docs: kb.docs.length, stats, site: siteInfo, summary }, null, 2))
      process.exit(summary.error > 0 ? 1 : 0)
    }

    printIssues(issues, summary)
    out()
    out(c.dim(`耗时 ${((Date.now() - t0) / 1000).toFixed(2)}s`))
    process.exit(summary.error > 0 ? 1 : 0)
  },

  async index() {
    const kb = await loadKb({ root: globalOpts.root, withSearch: true })
    const stats = kb.engine.stats()
    mkdirSync(kb.indexRoot, { recursive: true })
    writeFileSync(join(kb.indexRoot, 'stats.json'), JSON.stringify({ builtAt: new Date().toISOString(), docs: kb.docs.length, stats }, null, 2), 'utf8')
    if (globalOpts.json) { console.log(JSON.stringify(stats, null, 2)); return }
    out(c.bold(`索引已重建：${kb.docs.length} 篇文档`))
    for (const b of stats.backends) out(`  ${b.name}: ${c.dim(JSON.stringify(b))}`)
  },

  async search() {
    const query = positional.join(' ').trim()
    if (!query) fail('缺少查询串。用法: kb search "中值定理"')
    const kb = await loadKb({ root: globalOpts.root, withSearch: true })
    const res = kb.engine.search(query, { topK: globalOpts.topK ?? undefined, routes: globalOpts.routes })

    if (globalOpts.json) {
      console.log(JSON.stringify(res, null, 2))
      return
    }
    out(c.bold(`查询: ${query}`))
    if (res.query.errors.length) {
      for (const e of res.query.errors) out(c.yellow(`  ! ${e.message}`))
    }
    out(c.dim(`  通路命中: ${Object.entries(res.routes).map(([k, v]) => `${k}=${v}`).join(' ')}`))
    if (Object.keys(res.routeErrors).length) {
      for (const [k, v] of Object.entries(res.routeErrors)) out(c.yellow(`  ! ${k} 失败: ${v}`))
    }
    out()
    if (!res.results.length) { out(c.dim('  没有结果')); return }
    for (const h of res.results) {
      const badge = h.matchedBy.map((r) => `${r}#${h.routes[r].rank}`).join(' ')
      out(`${String(h.rank).padStart(2)}. ${c.bold(h.title)}  ${c.dim(h.titles?.en ?? '')}`)
      out(`    ${c.dim(`score=${h.score.toFixed(4)}  [${badge}]  ${h.path}`)}`)
      if (h.snippet) out(`    ${h.snippet.replace(/\n/g, ' ')}`)
    }
  },

  /**
   * kb write [<file>] [--stdin] [--id X] [--dir D] [--overwrite] [--force]
   *
   * 唯一的写入入口。与 HTTP POST /api/doc 调的是同一个 writeDoc()：
   * 校验通过才落盘，落盘是原子 rename。命令行能做的事，接口能做的也是一模一样。
   */
  async write() {
    const useStdin = args.includes('--stdin')
    // 取最后一个位置参数：`kb write draft.md` 与带别的参数混用时，
    // 命令名之后的第一个是子命令参数，最后一个才是文件。
    const file = useStdin ? null : positional[positional.length - 1]
    if (!useStdin && !file) {
      fail('缺少输入。用法: kb write <file.md> [--overwrite] 或 kb write --stdin')
    }
    const markdown = useStdin ? readFileSync(0, 'utf8') : readTextFile(file)

    const kb = await loadKb({ root: globalOpts.root, withSearch: false, withChecks: false })
    const res = await writeDoc({
      kb,
      markdown,
      id: getFlag('--id'),
      dir: getFlag('--dir'),
      overwrite: args.includes('--overwrite'),
      force: args.includes('--force'),
    })

    if (globalOpts.json) {
      console.log(JSON.stringify(res, null, 2))
      process.exit(res.ok ? 0 : exitCodeFor(res.error))
    }

    if (!res.ok) {
      console.error(c.red(`错误: ${res.message}`))
      if (res.id) console.error(c.dim(`  目标: content/${res.id}.md`))
      for (const i of res.blocking ?? []) {
        console.error(`  ${c.red(`${i.file}:${i.line}`)}  ${c.dim(i.code)}  ${i.message}`)
        if (i.hint) console.error(`      ${c.dim('→ ' + i.hint)}`)
      }
      if (res.hint) console.error(c.dim(`  ${res.hint}`))
      process.exit(exitCodeFor(res.error))
    }

    out(c.green(`已写入: ${res.path}${res.created ? '（新建）' : '（覆盖）'}`))
    if (res.forced) out(c.yellow('  ! 本次为 --force 强制写入，页面仍有 error 级问题，kb check 会继续报告'))
    const warnIssues = (res.issues ?? []).filter((i) => i.severity !== 'error')
    if (warnIssues.length) {
      out(c.dim(`  ${warnIssues.length} 条非阻断提示：`))
      for (const i of warnIssues.slice(0, 10)) out(c.dim(`    ${i.severity}  ${i.code}  ${i.message}`))
      if (warnIssues.length > 10) out(c.dim(`    …… 另有 ${warnIssues.length - 10} 条`))
    }
  },

  /**
   * kb diff <id> <file>
   *
   * 写入前的预演：把草稿与已有页面逐字段、逐行对照，并给出「现在写会发生什么」。
   * 它从不落盘 —— 预演与执行是两条明确分开的操作。
   */
  async diff() {
    const id = positional[0]
    const file = positional[1]
    if (!id || !file) fail('用法: kb diff <id> <file.md>（<id> 为页面 ID，如 proj/vllm）')
    const markdown = readTextFile(file)
    const kb = await loadKb({ root: globalOpts.root })

    const plan = await planWrite({ kb, id, markdown, dir: getFlag('--dir') })
    if (globalOpts.json) {
      console.log(JSON.stringify(plan, null, 2))
      process.exit(plan.ok ? 0 : exitCodeFor(plan.error))
    }
    if (!plan.ok) {
      console.error(c.red(`错误: ${plan.message}`))
      process.exit(exitCodeFor(plan.error))
    }

    out(c.bold(`预演: ${plan.id}`))
    out(c.dim(`  目标 content/${plan.id}.md · ${plan.status === 'create' ? '新建' : '覆盖已有页面'}`))
    if (plan.current) {
      out(c.dim(`  现有 ${plan.current.lines} 行 / ${plan.current.cjk} 汉字 / ${plan.current.bytes} 字节`))
    }
    out(c.dim(`  草稿 ${plan.draft.lines} 行 / ${plan.draft.cjk} 汉字 / ${plan.draft.bytes} 字节`))
    out()

    if (plan.diff) {
      const fm = plan.diff.frontmatter
      out(c.bold('frontmatter'))
      if (!fm.changed.length) out(c.dim('  （无变化）'))
      for (const f of fm.changed) {
        if (f.status === 'added') out(c.green(`  + ${f.key}: ${f.after}`))
        else if (f.status === 'removed') out(c.red(`  - ${f.key}: ${f.before}`))
        else {
          out(c.yellow(`  ~ ${f.key}`))
          out(c.red(`    - ${f.before}`))
          out(c.green(`    + ${f.after}`))
        }
      }
      out()
      out(c.bold('正文'))
      const b = plan.diff.body
      if (b.identical) out(c.dim('  （无变化）'))
      for (const h of b.hunks) {
        if (h.type === '+') out(c.green(`  +${String(h.bLine).padStart(4)} ${h.text}`))
        else if (h.type === '-') out(c.red(`  -${String(h.aLine).padStart(4)} ${h.text}`))
        else if (h.type === '~') out(c.dim(`         ${h.text}`))
        else out(c.dim(`   ${String(h.aLine).padStart(4)} ${h.text}`))
      }
      out()
      out(c.dim(`  正文 + ${b.added} / - ${b.removed} 行`))
    }

    // 校验结论：预演的核心价值是「写完会不会红」
    out()
    const blocking = plan.blocking ?? []
    const nonBlocking = (plan.issues ?? []).filter((i) => i.severity !== 'error')
    out(c.bold('校验'))
    if (!blocking.length && !nonBlocking.length) out(c.green('  通过（无问题）'))
    for (const i of [...blocking, ...nonBlocking]) {
      const color = i.severity === 'error' ? c.red : i.severity === 'warn' ? c.yellow : c.dim
      out(`  ${color(`${i.file}:${i.line}`)}  ${c.dim(i.code)}  ${i.message}`)
    }
    out()
    if (blocking.length) {
      out(c.red(`结论：${blocking.length} 个错误 —— 现在写入会被拒绝。修正后再运行 kb write。`))
      process.exit(1)
    }
    out(c.green(`结论：可以写入。${plan.exists ? '页面已存在，需加 --overwrite。' : ''}`))
    out(c.dim(`  kb write ${file}${plan.exists ? ' --overwrite' : ''}`))
  },

  async new() {
    const title = positional.join(' ').trim()
    if (!title) fail('缺少标题。用法: kb new "中值定理" [--cat math/analysis] [--en "Mean Value Theorem"]')
    const cat = getFlag('--cat') ?? 'math'
    const en = getFlag('--en') ?? ''
    const kb = await loadKb({ root: globalOpts.root })
    const contentRoot = join(kb.root, kb.config.contentRoot ?? 'content')
    const result = createTermPage({ contentRoot, config: kb.config, title, en, category: cat, docs: kb.docs })
    if (globalOpts.json) { console.log(JSON.stringify(result, null, 2)); return }
    out(c.green(`已创建: ${result.path}`))
    out(c.dim(`  id: ${result.id}`))
  },

  async stub() {
    const names = positional
    if (!names.length) fail('缺少术语名。用法: kb stub "柯西中值定理" "泰勒展开"')
    const kb = await loadKb({ root: globalOpts.root })
    const contentRoot = join(kb.root, kb.config.contentRoot ?? 'content')
    const created = []
    for (const name of names) {
      const r = createTermPage({ contentRoot, config: kb.config, title: name, en: '', category: getFlag('--cat') ?? 'math', docs: kb.docs, isStub: true })
      created.push(r)
    }
    if (globalOpts.json) { console.log(JSON.stringify(created, null, 2)); return }
    for (const r of created) out(c.green(`已创建占位页: ${r.path}`))
    out(c.dim('提示：占位页 status=draft，需补齐英文节与内容后校验才会通过。'))
  },

  async stats() {
    const kb = await loadKb({ root: globalOpts.root, withSearch: true, withChecks: true })
    const stats = kb.engine.stats()
    const docs = kb.docs
    const byType = {}
    const byStatus = {}
    const byLangPair = { both: 0, zhOnly: 0, enOnly: 0, none: 0 }
    for (const d of docs) {
      byType[d.type] = (byType[d.type] ?? 0) + 1
      byStatus[d.status] = (byStatus[d.status] ?? 0) + 1
      const zh = Boolean(d.sections?.zh)
      const en = Boolean(d.sections?.en)
      if (zh && en) byLangPair.both++
      else if (zh) byLangPair.zhOnly++
      else if (en) byLangPair.enOnly++
      else byLangPair.none++
    }
    const report = {
      docs: docs.length,
      byType,
      byStatus,
      bilingual: byLangPair,
      math: docs.reduce((n, d) => n + (d.math?.length ?? 0), 0),
      links: docs.reduce((n, d) => n + (d.refs?.length ?? 0), 0),
      backends: stats.backends,
      embedder: stats.embedder,
      issues: kb.summary,
    }
    if (globalOpts.json) { console.log(JSON.stringify(report, null, 2)); return }
    out(c.bold('知识库统计'))
    out(`  页面       ${report.docs}`)
    out(`  类型       ${JSON.stringify(byType)}`)
    out(`  状态       ${JSON.stringify(byStatus)}`)
    out(`  双语       ${JSON.stringify(byLangPair)}`)
    out(`  公式       ${report.math}`)
    out(`  双链       ${report.links}`)
    out(`  白名单     ${kb.whitelist.terms.length} 术语 / ${kb.whitelist.pending.length} 待建`)
    out()
    out(c.bold('后端'))
    for (const b of stats.backends) out(`  ${b.name.padEnd(8)} ${c.dim(JSON.stringify(Object.fromEntries(Object.entries(b).filter(([k]) => k !== 'name'))))}`)
    out()
    out(`  问题       ${c.red(`error ${kb.summary.error}`)} ${c.yellow(`warn ${kb.summary.warn}`)} ${c.dim(`info ${kb.summary.info}`)}`)
  },

  async terms() {
    const kb = await loadKb({ root: globalOpts.root })
    const names = new Set()
    for (const d of kb.docs) {
      for (const n of [d.titles?.zh, d.titles?.en, ...(d.aliases ?? [])]) if (n) names.add(n)
    }
    const rows = kb.whitelist.terms.map((t) => ({
      name: t.name,
      en: t.en,
      hasPage: names.has(t.name),
    }))
    if (globalOpts.json) { console.log(JSON.stringify(rows, null, 2)); return }
    out(c.bold(`白名单术语 ${rows.length} 个`))
    for (const r of rows) {
      out(`  ${r.hasPage ? c.green('✓') : c.yellow('·')} ${r.name}${r.en ? c.dim('  ' + r.en) : ''}`)
    }
    if (kb.whitelist.pending.length) {
      out()
      out(c.bold(`待建 ${kb.whitelist.pending.length} 个`))
      for (const p of kb.whitelist.pending) out(`  · ${p}`)
    }
  },

  /**
   * kb model list|add|remove|usage
   *
   * 数据模型的注册表。这里没有任何写死的枚举：
   * 想知道有哪些类型，读的是 kb.config.json 的 model 段。
   */
  async model() {
    const sub = positional[0] ?? 'list'
    const name = positional[1]

    if (sub === 'list') {
      const kb = await loadKb({ root: globalOpts.root })
      const { config } = readConfigFile(kb.root)
      const usage = usageOf(kb.docs)
      const report = {
        types: Object.entries(config.model?.types ?? {}).map(([n, def]) => ({
          name: n, label: def?.label ?? n, skeleton: def?.skeleton ?? null, docs: usage.byType.get(n) ?? 0,
        })),
        // 页面用了、配置没登记的：这些就是「静默产生的枚举」，必须被看见
        unregisteredTypes: [...usage.byType.entries()]
          .filter(([t]) => !(config.model?.types ?? {})[t]).map(([name, docs]) => ({ name, docs })),
        statuses: (config.model?.statuses ?? []).map((s) => ({ name: s, docs: usage.byStatus.get(s) ?? 0 })),
        unregisteredStatuses: [...usage.byStatus.entries()]
          .filter(([s]) => !(config.model?.statuses ?? []).includes(s)).map(([name, docs]) => ({ name, docs })),
        origins: (config.model?.origins ?? []).map((o) => ({ name: o, docs: usage.byOrigin.get(o) ?? 0 })),
        unregisteredOrigins: [...usage.byOrigin.entries()]
          .filter(([o]) => !(config.model?.origins ?? []).includes(o)).map(([name, docs]) => ({ name, docs })),
        skeletons: listSkeletons(config),
      }
      if (globalOpts.json) { console.log(JSON.stringify(report, null, 2)); return }

      out(c.bold('类型 / Types'))
      for (const t of report.types) {
        out(`  ${t.name.padEnd(12)} ${String(t.docs).padStart(3)} 页  ${c.dim(t.label)}${t.skeleton ? c.dim(`  骨架=${t.skeleton}`) : ''}`)
      }
      for (const t of report.unregisteredTypes) {
        out(c.red(`  ${t.name.padEnd(12)} ${String(t.docs).padStart(3)} 页  未登记（schema 会报 error）`))
      }
      out()
      out(c.bold('状态 / Statuses'))
      for (const s of report.statuses) out(`  ${s.name.padEnd(12)} ${String(s.docs).padStart(3)} 页`)
      for (const s of report.unregisteredStatuses) out(c.red(`  ${s.name.padEnd(12)} ${String(s.docs).padStart(3)} 页  未登记`))
      out()
      out(c.bold('来源 / Origins'))
      for (const o of report.origins) out(`  ${o.name.padEnd(12)} ${String(o.docs).padStart(3)} 页`)
      for (const o of report.unregisteredOrigins) out(c.red(`  ${o.name.padEnd(12)} ${String(o.docs).padStart(3)} 页  未登记`))
      out()
      out(c.bold('骨架 / Skeletons'))
      for (const sk of report.skeletons) {
        out(`  ${sk.key.padEnd(12)} ${sk.required.length} 段  ${c.dim(`被 ${sk.usedBy.join(', ') || '(无类型使用)'} 使用`)}`)
      }
      return
    }

    if (sub === 'add') {
      if (!name) fail('用法: kb model add <type> --label <显示名> [--skeleton <骨架名>]')
      const r = addType(globalOpts.root, {
        name,
        label: getFlag('--label'),
        skeleton: getFlag('--skeleton'),
        overwrite: args.includes('--overwrite'),
      })
      if (globalOpts.json) { console.log(JSON.stringify(r, null, 2)); process.exit(r.ok ? 0 : 2) }
      if (!r.ok) {
        console.error(c.red(`错误: ${r.message}`))
        if (r.hint) console.error(c.dim(`  ${r.hint}`))
        process.exit(r.error === 'exists' ? 3 : 2)
      }
      out(c.green(`已登记类型: ${name}`) + c.dim(`  ${r.type.label}${r.type.skeleton ? ` · 骨架 ${r.type.skeleton}` : ''}`))
      return
    }

    if (sub === 'remove' || sub === 'rm') {
      if (!name) fail('用法: kb model remove <type> [--force]')
      const kb = await loadKb({ root: globalOpts.root })
      const r = removeType(kb.root, { name, force: args.includes('--force'), docs: kb.docs })
      if (globalOpts.json) { console.log(JSON.stringify(r, null, 2)); process.exit(r.ok ? 0 : 1) }
      if (!r.ok) {
        console.error(c.red(`错误: ${r.message}`))
        if (r.pages?.length) {
          console.error(c.dim('  仍在使用该类型的页面（前 10 个）:'))
          for (const p of r.pages) console.error(c.dim(`    ${p}`))
        }
        if (r.hint) console.error(c.dim(`  ${r.hint}`))
        process.exit(r.error === 'in-use' ? 1 : 2)
      }
      out(c.green(`已注销类型: ${name}`))
      if (r.note) out(c.yellow(`  ! ${r.note}`))
      return
    }

    if (sub === 'usage') {
      if (!name) fail('用法: kb model usage <type>')
      const kb = await loadKb({ root: globalOpts.root })
      const { config } = readConfigFile(kb.root)
      const pages = kb.docs.filter((d) => d.type === name)
      const def = config.model?.types?.[name]
      const report = {
        type: name,
        registered: Boolean(def),
        label: def?.label ?? null,
        skeleton: def?.skeleton ?? null,
        count: pages.length,
        pages: pages.map((d) => ({ id: d.id, title: d.titles?.zh, status: d.status })),
      }
      if (globalOpts.json) { console.log(JSON.stringify(report, null, 2)); return }
      out(c.bold(`类型 ${name}`) + c.dim(report.registered ? `  ${report.label}` : '  （未登记）'))
      out(`  使用该类型的页面: ${report.count}`)
      for (const p of report.pages) out(`    ${p.id}  ${c.dim(p.title ?? '')}  ${c.dim(p.status)}`)
      if (report.skeleton) {
        const sk = skeletonFor(config, name)
        out(c.dim(`  骨架 ${report.skeleton}: ${sk ? sk.required.map(([zh]) => zh).join(' / ') : '未定义'}`))
      }
      return
    }

    fail(`未知子命令: model ${sub}（可用: list | add | remove | usage）`)
  },

  /**
   * kb cat list|add|remove
   *
   * 分类注册表。目录（dirs）与分类（categories）是两套正交的架构：
   * 本命令只动分类，永远不推导、不触碰目录。
   */
  async cat() {
    const sub = positional[0] ?? 'list'
    const path = positional[1]

    if (sub === 'list') {
      const kb = await loadKb({ root: globalOpts.root })
      const { config } = readConfigFile(kb.root)
      const usage = usageOf(kb.docs)
      const rows = Object.entries(config.categories ?? {})
        .filter(([k]) => k !== '_root')
        .map(([k, label]) => ({
          path: k,
          label,
          depth: k.split('/').length,
          docs: usage.byCategory.get(k) ?? 0,
        }))
      const unregistered = [...usage.byCategory.keys()]
        .filter((k) => !(config.categories ?? {})[k])
        .map((k) => ({ path: k, docs: usage.byCategory.get(k) ?? 0 }))

      if (globalOpts.json) { console.log(JSON.stringify({ categories: rows, unregistered }, null, 2)); return }
      out(c.bold(`分类 ${rows.length} 个`))
      for (const r of rows) {
        out(`  ${'  '.repeat(r.depth - 1)}${r.path.split('/').pop().padEnd(24 - (r.depth - 1) * 2)} ${String(r.docs).padStart(3)} 页  ${c.dim(r.label)}`)
      }
      if (unregistered.length) {
        out()
        for (const u of unregistered) out(c.red(`  ${u.path}  ${u.docs} 页  未登记（category 会报 error）`))
      }
      out()
      out(c.dim(`目录（存储归属，与分类正交）: ${Object.keys(config.dirs ?? {}).join(', ')}`))
      return
    }

    if (sub === 'add') {
      if (!path) fail('用法: kb cat add <path> --label <显示名>')
      const r = addCategory(globalOpts.root, {
        path, label: getFlag('--label'), overwrite: args.includes('--overwrite'),
      })
      if (globalOpts.json) { console.log(JSON.stringify(r, null, 2)); process.exit(r.ok ? 0 : 2) }
      if (!r.ok) {
        console.error(c.red(`错误: ${r.message}`))
        if (r.hint) console.error(c.dim(`  ${r.hint}`))
        process.exit(2)
      }
      out(c.green(`已登记分类: ${path}`))
      return
    }

    if (sub === 'remove' || sub === 'rm') {
      if (!path) fail('用法: kb cat remove <path> [--force]')
      const kb = await loadKb({ root: globalOpts.root })
      const r = removeCategory(kb.root, { path, force: args.includes('--force'), docs: kb.docs })
      if (globalOpts.json) { console.log(JSON.stringify(r, null, 2)); process.exit(r.ok ? 0 : 1) }
      if (!r.ok) {
        console.error(c.red(`错误: ${r.message}`))
        if (r.children?.length) for (const ch of r.children) console.error(c.dim(`    子分类 ${ch}`))
        if (r.pages?.length) {
          console.error(c.dim('  仍挂着该分类的页面（前 20 个）:'))
          for (const p of r.pages) console.error(c.dim(`    ${p}`))
        }
        if (r.hint) console.error(c.dim(`  ${r.hint}`))
        process.exit(1)
      }
      out(c.green(`已注销分类: ${path}`))
      if (r.note) out(c.yellow(`  ! ${r.note}`))
      return
    }

    fail(`未知子命令: cat ${sub}（可用: list | add | remove）`)
  },

  /**
   * kb extract <url> [--dry-run] [--json] [--target proj/xxx] [--dir <草稿目录>]
   *
   * 设计提取流水线（DESIGN-EXTRACTION.md §4）。依次回答三个必答问题：
   *   ① 库里有没有等价物？   库内四路融合检索
   *   ② 库外早有的它是什么？ IT 基础层（origin: textbook/hybrid 或 basis/）
   *   ③ 差异在哪？           机制 / 取舍 / 适用边界
   * 产出四档：加 implemented_by / 补权衡 / 新建 design 页 / 新建 + novel。
   *
   * --dry-run 只给判定，不产出任何草稿文件。
   * 即使不加 --dry-run，草稿也只写到 --dir 指定的目录，**不会**直接改库：
   * 写入库必须经过 kb write 的校验通道。
   */
  async extract() {
    const url = positional[0]
    if (!url) fail('用法: kb extract <url> [--dry-run] [--json] [--target proj/xxx] [--dir <草稿目录>]')
    const { runExtraction, VERDICT } = await import('./extract.mjs')

    const kb = await loadKb({ root: globalOpts.root, withSearch: true })
    const dryRun = args.includes('--dry-run')
    const draftDir = getFlag('--dir') ?? join(kb.root, '.dsh-kb', 'extract-drafts')

    let report
    try {
      report = await runExtraction({
        url, kb, dryRun, draftDir,
        target: getFlag('--target'),
        maxCandidates: Number(getFlag('--max') ?? 8),
      })
    } catch (err) {
      fail(`提取失败: ${err.message}`)
    }

    if (globalOpts.json) { console.log(JSON.stringify(report, null, 2)); return }

    out(c.bold(`提取: ${report.source.title || report.source.url}`))
    out(c.dim(`  ${report.source.kind} · ${report.source.bytes} 字节 · 切出 ${report.candidates} 个候选设计`))
    out(c.dim(`  基线页面 ${report.baselinePages} 篇 · 复述率 ${report.restateRate == null ? '(无候选)' : (report.restateRate * 100).toFixed(0) + '%'}`))
    if (report.baselinePages === 0) {
      out(c.yellow('  ! IT 基础层为空：第二问无法回答，此时判定 novel 不可信。先补 content/basis/。'))
    }
    out()

    const LABEL = {
      [VERDICT.IDENTICAL]: ['无差异', c.dim],
      [VERDICT.TRADEOFF]: ['仅取舍不同', c.yellow],
      [VERDICT.MECHANISM]: ['机制不同', c.bold],
      [VERDICT.NOVEL]: ['库内外都没有', c.green],
    }

    for (const r of report.results) {
      const [label, color] = LABEL[r.judgment.verdict] ?? ['未知', c.dim]
      out(`${color(label)}  ${c.dim('[' + r.judgment.confidence + ']')}  ${r.candidate.name}`)
      out(c.dim(`    置信依据: 库内 ${r.judgment.questions.q1.found ? (r.judgment.questions.q1.evidence?.id ?? '命中') : '未命中'}` +
        ` · 基线 ${r.judgment.questions.q2.found ? (r.judgment.questions.q2.evidence?.id ?? '命中') : '未命中'}`))
      out(c.dim(`    产出: ${r.judgment.action.description}`))
      for (const alt of r.judgment.alternatives ?? []) {
        const [altLabel] = LABEL[alt.verdict] ?? ['未知', c.dim]
        out(c.yellow(`    ⚠ 也可能判为「${altLabel}」：${alt.note}`))
      }
      out()
    }

    if (dryRun) {
      out(c.dim('--dry-run：仅判定，未产出任何草稿。'))
      if (report.wouldDraft?.length) {
        out(c.dim('若正式运行，将生成以下草稿：'))
        for (const d of report.wouldDraft) out(c.dim(`  ${d.id}`))
      }
      return
    }
    if (report.drafts?.length) {
      out(c.green(`已生成 ${report.drafts.length} 份草稿于 ${draftDir}`))
      out(c.dim('草稿不会自动入库：复核后用 kb diff / kb write 采纳，写入前仍走完整校验。'))
    } else {
      out(c.dim('没有需要新建的设计页：全部候选都已在库中找到对应关系。'))
    }
  },

  async serve() {
    const { startServer } = await import('./server.mjs')
    const port = Number(getFlag('--port') ?? 7788)
    await startServer({ root: globalOpts.root, port })
  },
}

function getFlag(name) {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

/** 读入一个文本文件；路径错误时给出人话而不是 ENOENT 堆栈。 */
function readTextFile(file) {
  try {
    return readFileSync(resolve(file), 'utf8')
  } catch (err) {
    fail(`无法读取文件 ${file}: ${err.message}`)
  }
}

/** 写入失败的类别 → 进程退出码。与 HTTP 状态码一一对应，便于脚本判断。 */
function exitCodeFor(kind) {
  switch (kind) {
    case WRITE_ERROR.BAD_REQUEST: return 2
    case WRITE_ERROR.CONFLICT: return 3
    case WRITE_ERROR.INVALID: return 4
    default: return 1
  }
}

function printIssues(issues, summary) {
  const groups = [['error', c.red], ['warn', c.yellow], ['info', c.dim]]
  for (const [sev, colorize] of groups) {
    const list = issues.filter((i) => i.severity === sev)
    if (!list.length) continue
    out(colorize(c.bold(`${sev.toUpperCase()} (${list.length})`)))
    for (const i of list) {
      out(`  ${colorize(`${i.file}:${i.line}`)}  ${c.dim(i.code)}  ${i.message}`)
      if (i.hint) out(`      ${c.dim('→ ' + i.hint)}`)
    }
    out()
  }
  const s = summary
  const line = `${s.error ? c.red(`${s.error} 错误`) : c.green('0 错误')} · ${s.warn ? c.yellow(`${s.warn} 警告`) : '0 警告'} · ${c.dim(`${s.info} 提示`)}`
  out(line)
}

/* ============================ 词条页生成 ============================ */

/** 把标题安全地转成文件名（保留中文，去掉路径非法字符）。 */
export function safeFileName(title) {
  return String(title)
    .trim()
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^-|-$/g, '')
}

function slugForFile(title) {
  const f = safeFileName(title)
  return f || 'untitled'
}

function createTermPage({ contentRoot, config, title, en, category, docs, isStub = false }) {
  const today = new Date().toISOString().slice(0, 10)
  const catPath = String(category || 'math').split('/').filter(Boolean)
  const dir = join(contentRoot, ...catPath)
  const fileName = slugForFile(title) + '.md'
  const abs = join(dir, fileName)
  let finalAbs = abs
  let n = 2
  while (existsSync(finalAbs)) {
    finalAbs = join(dir, `${slugForFile(title)}-${n}.md`)
    n++
  }
  const id = [catPath.join('/'), safeFileName(finalAbs.slice(dir.length + 1).replace(/\.md$/, ''))].filter(Boolean).join('/')

  const categories = catPath.join('/')
  const fm = [
    '---',
    `id: ${id}`,
    'type: term',
    `titles: { zh: ${yamlQuote(title)}, en: ${yamlQuote(en || title)} }`,
    'aliases: []',
    `categories: [${categories}]`,
    'tags: []',
    'lang: [zh, en]',
    `status: ${isStub ? 'draft' : 'draft'}`,
    `updated: ${today}`,
    'sources: []',
    '---',
    '',
  ].join('\n')

  const body = `## 中文

**定义**：<!-- 一句话给出充要的正式定义；符号首次出现处给出取值范围。 -->

**关键性质**：

- <!-- 列出可直接使用的性质，每条给出成立条件 -->

**形式化表述**：

$$
% 主要公式写在此处（LaTeX）
$$

**关联**：<!-- 用 [[双链]] 指向相关词条，例如 [[导数]]、[[连续]] -->

**文献**：

- <!-- 教材 / 论文，给出章节号 -->

## English

**Definition**: <!-- One-sentence formal definition. -->

**Properties**:

- <!-- Each property with its hypotheses -->

**Formalism**:

The main relation is stated in the Chinese section above.

**Related**: <!-- [[wikilinks]] to related entries -->

**References**:

- <!-- Textbook / paper with section number -->
`

  mkdirSync(dir, { recursive: true })
  writeFileSync(finalAbs, fm + body, 'utf8')
  const finalName = finalAbs.slice(dir.length + 1)
  return {
    id,
    path: finalAbs,
    relPath: `content/${[...catPath, finalName].join('/')}`,
  }
}

function yamlQuote(s) {
  const str = String(s ?? '')
  if (/^[\w\u4e00-\u9fff][\w\u4e00-\u9fff .'’()-]*$/.test(str) && !/^(true|false|null|yes|no|\d+)$/i.test(str)) return str
  return `"${str.replace(/"/g, '\\"')}"`
}

/* ============================ 分发 ============================ */

const fn = commands[cmd]
if (!fn) {
  console.error(c.red(`未知命令: ${cmd}`))
  console.error('运行 kb help 查看可用命令')
  process.exit(1)
}
try {
  await fn()
} catch (err) {
  console.error(c.red(`执行失败: ${err.message}`))
  if (process.env.DSH_KB_DEBUG) console.error(err.stack)
  process.exit(1)
}
