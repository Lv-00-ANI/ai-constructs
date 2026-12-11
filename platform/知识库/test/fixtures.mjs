/**
 * 测试夹具：内存中的最小文档集与检索引擎。
 * 与生产路径共用同一个 SearchEngine 与同一套插件，不另写假实现。
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseMarkdown } from '../src/parser/markdown.mjs'
import { SearchEngine } from '../src/search/engine.mjs'
import { Registry } from '../src/contracts/registry.mjs'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

export const BASE_CONFIG = JSON.parse(readFileSync(join(ROOT, 'kb.config.json'), 'utf8'))

/**
 * 构造一个 Doc。未提供的字段给默认值，保证测试只关注被测变量。
 */
export function page(over = {}) {
  const id = over.id ?? 'math/x'
  const titles = over.titles ?? { zh: 'X', en: 'X' }
  const md = `---
id: ${id}
type: ${over.type ?? 'term'}
titles: { zh: ${titles.zh}, en: ${titles.en} }
aliases: [${(over.aliases ?? []).join(', ')}]
categories: [${(over.categories ?? []).join(', ')}]
tags: [${(over.tags ?? []).join(', ')}]
lang: [zh, en]
status: ${over.status ?? 'stable'}
updated: 2026-01-01
${over.lead === null ? '' : `lead: ${over.lead ?? '这是测试夹具生成的导语，长度足以满足导语下限要求，用于让「合规页面」这个说法名副其实。'}\n`}---

## 中文

${over.zh ?? '占位内容。'}

## English

${over.en ?? 'Placeholder.'}
`
  const doc = parseMarkdown(md, { id, path: `content/${id}.md`, langSections: BASE_CONFIG.i18n.sections })
  doc.dir = id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : ''
  doc.fileName = id.slice(id.lastIndexOf('/') + 1) + '.md'
  return doc
}

/** 用给定文档集构建一个真实引擎（默认启用四路后端）。 */
export async function buildEngine(docs, { backends, config = BASE_CONFIG } = {}) {
  const registry = new Registry()
  const plugins = [
    ['backend', 'term.mjs'], ['backend', 'fts5.mjs'], ['backend', 'vector.mjs'],
    ['backend', 'graph.mjs'], ['backend', 'bm25.mjs'], ['embedder', 'embedder.mjs'], ['ranker', 'rrf.mjs'],
  ]
  for (const [kind, file] of plugins) {
    const mod = await import(new URL(`../plugins/${file}`, import.meta.url).href)
    registry.register(kind, mod.default.name, mod.default)
  }
  const cfg = backends
    ? { ...config, plugins: { ...config.plugins, backends } }
    : config
  const engine = new SearchEngine({ registry, config: cfg, docs, root: ROOT })
  await engine.init()
  return engine
}
