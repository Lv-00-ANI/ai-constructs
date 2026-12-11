/**
 * 预检查：对一段「尚未落盘」的 Markdown 运行同一套校验器。
 *
 * 用途：
 *   - HTTP POST /api/doc 写入前的准入门槛（不合契约的写入直接拒绝）
 *   - AI 在生成内容时可以先自查，减少无效往返
 *
 * 实现要点：把这段 Markdown 临时作为一个虚拟文档并入文档集，
 * 然后跑完整校验（这样链接、重复、术语覆盖等跨文档规则都仍然成立），
 * 最后只返回与该文档相关的问题 + 全局性问题。
 */
import { parseMarkdown } from '../parser/markdown.mjs'
import { runChecks } from '../validators/index.mjs'
import { summarize } from '../validators/common.mjs'
import { deriveDocId } from './ops.mjs'

export async function checkMarkdownText({ root, config, docs, whitelist, markdown, id, dir, registry }) {
  if (!registry) {
    const { createRegistry } = await import('./context.mjs')
    registry = await createRegistry(root)
  }

  const virtualId = deriveDocId({ id, markdown, dir, config })
  const parsed = parseMarkdown(markdown, {
    id: virtualId,
    path: `content/${virtualId}.md`,
    langSections: config.i18n?.sections,
  })
  parsed.dir = virtualId.includes('/') ? virtualId.slice(0, virtualId.lastIndexOf('/')) : ''
  parsed.fileName = virtualId.slice(virtualId.lastIndexOf('/') + 1) + '.md'

  // 同 ID 的旧版本要被替换而不是共存（覆盖写入场景）
  const merged = [...docs.filter((d) => d.id !== virtualId), parsed]

  const { issues, summary } = await runChecks({ registry, config, docs: merged, whitelist, root })

  // 只保留：针对本页的问题 + 无文件归属的全局问题
  const relevant = issues.filter((i) => i.file === parsed.path || i.file === '(validator)' || i.file === '(全局)' ||
    (!String(i.file).startsWith('content/') && !String(i.file).startsWith('_meta/')))

  return {
    id: virtualId,
    ok: relevant.every((i) => i.severity !== 'error'),
    summary: summarize(relevant),
    issues: relevant,
    usedWhitelistTerms: whitelist?.terms?.length ?? 0,
  }
}

/*
 * 页面 ID 的推导逻辑只有一份，放在 ops.mjs 的 deriveDocId 中。
 * 预演（kb diff）、写入（kb write）、HTTP 写入三者共用它 ——
 * 否则「预演说会写到 A，实际写到 B」这类分叉迟早出现。
 */
