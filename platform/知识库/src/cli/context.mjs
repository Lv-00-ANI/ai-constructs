/**
 * 知识库上下文：所有入口（CLI / HTTP / 构建）共用的装配逻辑。
 *
 * 装配顺序（每一步都只依赖上一步的产物）：
 *   1. 读配置
 *   2. 注册内置插件
 *   3. 加载文档（content/ → Doc[]）
 *   4. 加载术语白名单
 *   5. 校验（可选）
 *   6. 初始化检索引擎（可选）
 *
 * 这样 CLI 的 search 子命令和 HTTP 的 /api/search 用的是同一个引擎实例语义。
 */
import { readFileSync, existsSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Registry } from '../contracts/registry.mjs'
import { loadDocs } from '../parser/loader.mjs'
import { loadWhitelist, runChecks } from '../validators/index.mjs'
import { SearchEngine } from '../search/engine.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = resolve(here, '..', '..')

const mod = (abs) => import(pathToFileURL(abs).href)

/** 内置插件清单：kind → 模块文件（相对仓库 plugins/） */
const BUILTINS = [
  ['backend', 'term.mjs'],
  ['backend', 'fts5.mjs'],
  ['backend', 'vector.mjs'],
  ['backend', 'graph.mjs'],
  ['embedder', 'embedder.mjs'],
  ['ranker', 'rrf.mjs'],
  ['backend', 'bm25.mjs'], // 可选：纯 JS BM25（无 SQLite 依赖的替代通路）
]

const VALIDATORS = [
  'schema.mjs',
  'bilingual.mjs',
  'skeleton.mjs',
  'links.mjs',
  'term-coverage.mjs',
  'term-coverage-strict.mjs',
  'math.mjs',
  'category.mjs',
  'duplicate.mjs',
]

export function loadConfig(root) {
  const file = join(root, 'kb.config.json')
  if (!existsSync(file)) {
    throw new Error(`找不到配置 kb.config.json（仓库根: ${root}）`)
  }
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (err) {
    throw new Error(`kb.config.json 解析失败: ${err.message}`)
  }
}

/**
 * 注册内置插件到注册表。
 *
 * 两个根必须分开：
 *   kernelRoot —— 内核（src/、plugins/）所在位置，即本包根 PKG_ROOT
 *   userRoot   —— 知识库内容所在位置，用户自定义插件在 <userRoot>/plugins/
 * 混为一谈时，若知识库放在别处（测试沙箱、多库共用一份内核），
 * 内置插件会因为找不到 ../src 而加载失败。
 */
export async function createRegistry(userRoot = PKG_ROOT, kernelRoot = PKG_ROOT) {
  const registry = new Registry()
  registry.kernelRoot = kernelRoot
  registry.userRoot = userRoot

  for (const [kind, file] of BUILTINS) {
    const abs = join(kernelRoot, 'plugins', file)
    if (!existsSync(abs)) continue
    try {
      const m = await mod(abs)
      if (m.default) registry.register(kind, m.default.name, m.default)
    } catch (err) {
      // 可选插件（如 bm25）加载失败不应阻断启动
      if (kind === 'backend') continue
      throw err
    }
  }
  for (const file of VALIDATORS) {
    const abs = join(kernelRoot, 'src', 'validators', file)
    if (!existsSync(abs)) continue
    const m = await mod(abs)
    if (m.default) registry.register('validator', m.default.name, m.default)
  }
  const rendererAbs = join(kernelRoot, 'src', 'render', 'static-html.mjs')
  const rendererMod = await mod(rendererAbs)
  if (rendererMod.default) registry.register('renderer', 'builtin:static-html', rendererMod.default)
  return registry
}

/**
 * 装配知识库上下文。
 * @param {object} opts
 * @param {string} [opts.root]        仓库根（默认本包根）
 * @param {boolean} [opts.withSearch] 是否初始化检索引擎
 * @param {boolean} [opts.withChecks] 是否运行校验
 * @param {(msg:string)=>void} [opts.onError]
 */
export async function loadKb(opts = {}) {
  const root = opts.root ?? PKG_ROOT
  const kernelRoot = opts.kernelRoot ?? PKG_ROOT
  const config = loadConfig(root)
  // 内置实现来自 kernelRoot；用户自定义插件仍从这个知识库的 plugins/ 找
  const registry = await createRegistry(root, kernelRoot)

  const contentRoot = join(root, config.contentRoot ?? 'content')
  const langSections = config.i18n?.sections
  const { docs, metaPages, errors: loadErrors } = loadDocs(contentRoot, { langSections })
  const whitelist = loadWhitelist(contentRoot, config.termCoverage?.whitelist ?? '_meta/terms-whitelist.md')

  const ctx = {
    root,
    config,
    registry,
    docs,
    metaPages,
    whitelist,
    loadErrors,
    siteRoot: join(root, config.siteRoot ?? 'site'),
    indexRoot: join(root, config.indexRoot ?? 'index'),
  }

  if (opts.withSearch) {
    const engine = new SearchEngine({ registry, config, docs, root, onError: opts.onError })
    await engine.init()
    ctx.engine = engine
  }

  if (opts.withChecks) {
    const { issues, summary } = await runChecks({ registry, config, docs, whitelist, root })
    const loadIssues = loadErrors.map((e) => ({
      file: e.file, line: e.line, severity: 'error', code: 'load/parse', message: e.message,
    }))
    ctx.issues = [...loadIssues, ...issues]
    ctx.summary = summary
  }

  return ctx
}

export { PKG_ROOT }
