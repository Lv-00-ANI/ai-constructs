/**
 * 设计提取流水线：kb extract 的唯一实现（DESIGN-EXTRACTION.md §4）。
 *
 * 流程 ①~⑥：
 *   ① 抓取   从 URL 取正文（候选设计的来源证据）
 *   ② 结构   从正文与标题里切出「候选设计」——模块化的机制陈述句
 *   ③ 生成   为每个候选设计准备 design 页草稿骨架（不落盘）
 *   ④ 对比   四路融合检索：库内找等价物 / 库外找通用知识
 *   ⑤ 判定   回答三个必答问题，映射到四档产出
 *   ⑥ 落盘   新建页 / 补 implemented_by / 标记 novel（--dry-run 时只到 ⑤）
 *
 * 三个必答问题（§4.3）：
 *   Q1 它在知识库里有没有等价物？        —— 库内四路融合检索
 *   Q2 如果库外早有，它是什么？          —— IT 基础层（origin: textbook / basis）检索
 *   Q3 它相对已有物，差异在哪？          —— 机制 / 取舍 / 适用边界
 *
 * 关键约束（§4.4）：**「机制是否相同」不是字符串相似度问题**。
 * 本模块只做机械可判的部分（检索、切分、打分、措辞提示），
 * 机制层的最终判定必须由 AI 做。因此每个判定都携带 evidence（检索到的页面、
 * 相似度、重叠词），把「为什么这么判」留给调用者复核——绝不冒充自动判定。
 *
 * 另一个不可违反的约束（§2.4）：基线**不存在收敛**。
 * 本模块不产出任何「已经提够了」的信号；novel 多或少只反映当前基线厚薄。
 */
import { readFileSync, existsSync, mkdirSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { parseMarkdown } from '../parser/markdown.mjs'
import { docToPlainFields } from '../parser/markdown.mjs'

/* ============================ ① 抓取 ============================ */

/**
 * 抓取一个 URL。仅支持 http/https 与本地文件。
 *
 * 只取 HTML 文本、剥掉标签后作为证据；不解析脚本、不做渲染。
 * 抓不到时不静默降级为「空文档」——那会让后续判定看起来「什么都没找到」，
 * 而实际上是从没看到过内容。
 */
export async function fetchSource(url, { timeoutMs = 20000 } = {}) {
  if (!/^https?:\/\//i.test(url) && !/^file:/i.test(url) && !existsSync(url)) {
    throw new Error(`不支持的来源: ${url}（需要 http(s) URL 或存在的本地文件）`)
  }
  if (existsSync(url)) {
    const text = readFileSync(url, 'utf8')
    return { url, kind: 'file', title: firstHeading(text) ?? '', text: plainText(text), bytes: Buffer.byteLength(text) }
  }
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  let res
  try {
    res = await fetch(url, { signal: ctrl.signal, headers: { 'user-agent': 'dsh-kb-extract/1.0' } })
  } finally {
    clearTimeout(timer)
  }
  if (!res.ok) throw new Error(`抓取失败: HTTP ${res.status} ${res.statusText}`)
  const raw = await res.text()
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw)?.[1]?.trim() ?? ''
  return {
    url,
    kind: 'http',
    status: res.status,
    title: decodeEntities(title),
    text: plainText(isHtml(raw) ? stripHtml(raw) : raw),
    bytes: Buffer.byteLength(raw),
  }
}

function isHtml(s) { return /<\s*(html|body|div|p|article)\b/i.test(s) }

/**
 * 从 HTML 中抽出正文。
 *
 * 直接 strip 整页会把导航栏、语言列表、页脚一起带进来——
 * 实测 arXiv 摘要页剥完仍有大量「Skip to main content / Search arXiv / …」噪声，
 * 导致兜底候选的 evidence 全是无用字符。故优先锁定正文容器。
 */
function stripHtml(s) {
  // 先进正文容器；找不到再退回整页
  const main =
    /<blockquote[^>]*class="[^"]*abstract[^"]*"[^>]*>([\s\S]*?)<\/blockquote>/i.exec(s)?.[1] ??
    /<article[^>]*>([\s\S]*?)<\/article>/i.exec(s)?.[1] ??
    /<main[^>]*>([\s\S]*?)<\/main>/i.exec(s)?.[1] ??
    s
  return main
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
}

/** 页面标题清洗：去掉 arXiv 的 "[2405.04437] " 前缀与多余空白。 */
function cleanPageTitle(t) {
  return String(t ?? '')
    .replace(/^\s*\[[^\]]{3,30}\]\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
}
function decodeEntities(s) {
  return String(s).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
    const k = e.toLowerCase()
    if (k === 'amp') return '&'
    if (k === 'lt') return '<'
    if (k === 'gt') return '>'
    if (k === 'quot') return '"'
    if (k === 'nbsp') return ' '
    if (k.startsWith('#x')) return String.fromCodePoint(parseInt(k.slice(2), 16))
    if (k.startsWith('#')) return String.fromCodePoint(parseInt(k.slice(1), 10))
    return m
  })
}
function plainText(s) {
  return decodeEntities(String(s))
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
function firstHeading(md) {
  return /^#\s+(.+)$/m.exec(String(md))?.[1]?.trim() ?? null
}

/* ============================ ② 结构：切出候选设计 ============================ */

/**
 * 从正文里切出候选设计。
 *
 * 判据（都是**可机械判定**的形式，不涉及语义）：
 *   1. 加粗键位句：`**核心机制**：……` —— 项目页/设计页最常见的写法
 *   2. 小标题语句：Markdown 的 H2~H4 标题本身（如「Paged Attention」）
 *   3. 机制句式：含「通过 / 采用 / 使用 / 借助 / 用……实现」且足够长的句子
 * 每个候选都带位置与原文，供 AI 复核。
 */
export function structureCandidates(source, { maxCandidates = 30 } = {}) {
  const text = String(source?.text ?? '')
  const out = []
  const seen = new Set()

  const push = (c) => {
    const key = normalizeKey(c.name)
    if (!key || seen.has(key)) return
    seen.add(key)
    out.push(c)
  }

  // 1. 加粗键位（同样排除骨架段名，但保留其内容作为「已记录的机制证据」）
  const boldKeys = []
  for (const m of text.matchAll(/\*\*([^*\n]{2,24})\*\*\s*[:：]\s*([^\n]{10,400})/g)) {
    const key = m[1].trim()
    boldKeys.push({ key, body: m[2].trim() })
    if (isSkeletonKey(key) || isSectionName(key)) continue
    // 加粗键必须像「名字」：短、且不是通用文档小标题（Overview / Idea / Results 等）
    if (key.length > 24) continue
    if (isGenericHeading(key)) continue
    // 键里含句子标点的，多半是对整句加粗，不是键位
    if (/[。，；：,;]/.test(key)) continue
    push({ name: key, evidence: m[2].trim(), kind: 'bold-key' })
  }

  // 2. 小标题（仅当像机制名：不含疑问、不超长、不是骨架段名）
  for (const m of text.matchAll(/^#{2,4}\s+(.{2,40})$/gm)) {
    const name = m[1].trim()
    if (/[?？]/.test(name)) continue
    // 通用文档小标题：它们是出版结构，不是设计名
    if (isGenericHeading(name)) continue
    // 骨架段名（问题/方案/权衡/Problem/Solution…）是**模板占位**，不是设计名字。
    // 语言分节名（中文/English）同理：它们是排版结构，不是设计名。
    if (isSkeletonKey(name)) continue
    if (isSectionName(name)) continue
    push({ name, evidence: '', kind: 'heading' })
  }

  // 3. 机制句式
  const MECH = /(通过|采用|使用|借助|基于|利用|以)[^。\n]{8,120}(实现|来|达成|解决|避免|保证)/
  const DOMAIN_WORDS = ['内存', '缓存', '调度', '批处理', '并发', '一致性', '索引', '检索', '存储', '网络',
    '内存', '分页', '锁', '事务', '序列化', '上下文', '推理', '压缩', '分流', '超时', '重试', '队列',
    'memory', 'cache', 'schedul', 'batch', 'concurren', 'index', 'retriev', 'storag', 'network',
    'pag', 'lock', 'transact', 'context', 'inferenc', 'compress', 'queue', 'latenc']
  for (const sentence of text.split(/(?<=[。！？.!?])\s+|\n+/)) {
    const s = sentence.trim()
    if (s.length < 30 || s.length > 400) continue
    if (!MECH.test(s)) continue
    // 兜底候选必须带领域词：否则抽出的是「通过X来实现Y」这类通用句式，
    // 它们几乎总能匹配到库里的任意页面，会把判定噪声抬得很高。
    const lower = s.toLowerCase()
    if (!DOMAIN_WORDS.some((w) => lower.includes(w))) continue
    push({ name: summarizeSentence(s, 28), evidence: s, kind: 'mechanism-sentence' })
  }

  // 兜底：整篇可能就是一个设计（项目 README、论文摘要页）。
  // 此时用标题作为一个候选，而不是返回空列表让流水线「什么都没检出」。
  if (!out.length) {
    const h1 = /^#\s+(.{2,60})$/m.exec(text)?.[1]?.trim()
    // 本地 Markdown 页面没有 H1，标题在 frontmatter 的 titles.zh 里
    const fmTitle = /titles:\s*\{[^}]*zh:\s*([^,}]+)/.exec(text)?.[1]?.trim()
    const title = cleanPageTitle(h1 || fmTitle || source?.title || '')
    if (title && !isSkeletonKey(title)) {
      // evidence 取正文前段（已去除导航噪声），而不是原始 HTML 切片
      const body = plainText(text).replace(/\n{2,}/g, ' ')
      push({ name: title, evidence: body.slice(0, 400), kind: 'document-title' })
    }
  }

  return out.slice(0, maxCandidates)
}

function summarizeSentence(s, n) {
  // 去掉加粗标记与「键名：」前缀：候选名应当是**机制短语**，而不是「Overview: ……」
  const clean = s
    .replace(/\*\*/g, '')
    .replace(/^[-*+]\s*/, '')
    .replace(/^[A-Za-z\u4e00-\u9fff ]{2,20}[:：]\s*/, '')
    .trim()
  const arr = [...clean]
  return arr.length <= n ? clean : arr.slice(0, n).join('') + '…'
}

function normalizeKey(s) {
  return String(s ?? '').toLowerCase().replace(/[\s\p{P}]+/gu, '').slice(0, 60)
}

/**
 * 骨架段名集合：这些词是模板的段落标题，不是设计名。
 * 来源是同一份配置（kb.config.skeletons），不在代码里另写一份。
 */
export function skeletonKeys(config) {
  const out = new Set()
  for (const sk of Object.values(config?.skeletons ?? {})) {
    for (const pair of sk.required ?? []) {
      for (const k of pair) out.add(String(k).toLowerCase())
    }
  }
  return out
}

let SKELETON_KEYS = new Set()
/** 提取前由调用方注入当前配置的骨架段名。 */
export function configureSkeletons(config) {
  SKELETON_KEYS = skeletonKeys(config)
  return SKELETON_KEYS
}

function isSkeletonKey(name) {
  return SKELETON_KEYS.has(String(name).trim().toLowerCase())
}

const GENERIC_HEADING = /^(intro|introduction|overview|idea|motivation|why( it)? matters?|results?|background|summary|contents?|references?|see also|acknowledge?ments?|appendix|licen[cs]e|usage|install(ation)?|examples?|design|goals?|non-goals?|roadmap|faq)$/i

/** 通用文档小标题（出版结构，不是设计名）。这份表可以按需扩充，但不影响判定机制。 */
function isGenericHeading(name) {
  return GENERIC_HEADING.test(String(name).trim())
}

/** 语言分节名来自配置的 i18n.sections，不在代码里写死「中文 / English」。 */
function isSectionName(name) {
  const h = String(name).trim().toLowerCase()
  for (const [code, label] of Object.entries(SECTION_NAMES)) {
    if (h === String(label).toLowerCase() || h === code) return true
  }
  return false
}
let SECTION_NAMES = { zh: '中文', en: 'English' }
export function configureSections(config) {
  SECTION_NAMES = config?.i18n?.sections ?? SECTION_NAMES
  return SECTION_NAMES
}

/* ============================ ④ 对比：库内 + 库外 ============================ */

/**
 * 为一个候选设计跑两组检索：
 *   inside  —— 全库（判据 1：库里有没有等价物）
 *   outside —— IT 基础层（origin: textbook / basis 目录；判据 2：库外早有的话它是什么）
 *
 * 注意：「库外」在本系统里的含义是**知识库中的通用知识层**，而不是再去爬一遍互联网。
 * 依据 §2.3：判据 = 现存的一切信息 = 库内全部页面 + 我们整理进来的通用知识。
 * 通用知识层越厚，第二问越可靠 —— 这也是「基线先行」的理由。
 */
export function compareCandidate(engine, candidate, deps = {}) {
  const query = buildQuery(candidate)
  const inside = safeSearch(engine, query)
  const outside = inside.filter((h) => isBaselineDoc(deps.byId?.get(h.id) ?? lookup(deps, h.id)))
  const novelSide = inside.filter((h) => !outside.includes(h))
  return {
    query,
    inside: inside.map(briefHit),
    outside: outside.map(briefHit),
    candidatesOutsideBaseline: novelSide.map(briefHit),
  }
}

function lookup(deps, id) {
  return deps.docs?.find((d) => d.id === id)
}

function buildQuery(candidate) {
  const name = String(candidate.name ?? '').trim()
  const ev = String(candidate.evidence ?? '').trim()
  // 名称走精确通道，证据取关键片段走关键词/向量通道；不加字段限定，保持四路全开
  return ev ? `${name} ${summarizeSentence(ev, 60)}` : name
}

function safeSearch(engine, q) {
  if (!engine) return []
  try {
    const res = engine.search(q, { topK: 8 })
    return res.results ?? []
  } catch {
    return []
  }
}

/** 通用知识层判定：origin 是 textbook/hybrid，或页面位于 basis/ 目录。 */
export function isBaselineDoc(doc) {
  if (!doc) return false
  const origin = String(doc.frontmatter?.origin ?? '')
  if (origin === 'textbook' || origin === 'hybrid') return true
  return String(doc.dir ?? '').split('/')[0] === 'basis'
}

function briefHit(h) {
  return {
    id: h.id,
    title: h.title,
    type: h.type,
    score: Number(h.score?.toFixed?.(5) ?? h.score),
    matchedBy: h.matchedBy,
    snippet: h.snippet,
  }
}

/* ============================ ⑤ 判定：三问 → 四档 ============================ */

/** 四档产出，与 §4.2 的表格一一对应。 */
export const VERDICT = {
  IDENTICAL: 'identical',        // 完全相同     → 加 implemented_by
  TRADEOFF: 'tradeoff',          // 取舍不同     → 补权衡 / 建变体页
  MECHANISM: 'mechanism',        // 机制不同     → 新建 design 页
  NOVEL: 'novel',                // 库内外都没有 → 新建 + novel: true
}

/** 相似度闸门：低于此值时认为「库里没有等价物」。 */
const IN_CACHE_THRESHOLD = 0.02   // RRF 分数是小量（≈1/(k+rank)），0.02 约等于「至少两路进前 20」
const BASELINE_THRESHOLD = 0.01

/**
 * 名称级对比信号：候选名与命中物的名称是否**互不包含**。
 *
 * 这是判定机制/取舍差异的廉价线索：
 *   「Paged KV Cache」vs「vAttention: …without PagedAttention」
 *   —— 一个是「分页缓存」，一个是「不要分页的另一种做法」，
 *   名称上互不包含，更可能是**机制不同**而不是同一机制的取舍变化。
 *
 * 但它只是线索，不是判据：名称不同而机制相同的情况同样常见。
 * 故用它将 confidence 抬起或压低，不单独决定 verdict。
 */
function nameDivergence(candidateName, hitTitle) {
  const a = normalizeKey(candidateName).replace(/\s+/g, '')
  const b = normalizeKey(hitTitle).replace(/\s+/g, '')
  if (!a || !b) return false
  return !a.includes(b) && !b.includes(a)
}

/**
 * 回答三个必答问题并给出判定。
 *
 * 这里做的是**机械判定**：依据检索证据与闸门给出推荐档位。
 * 因为 §4.4 明确「机制是否相同不是字符串相似度问题」，所以：
 *   - 推荐档位带 confidence（high / medium / low）
 *   - 每档都列出 evidence 与 mustAnswer，提示 AI 必须复核的三问
 *   - 相似度再高也不会被判成 identical 而不给复核入口
 */
export function judge(candidate, comparison) {
  const topIn = comparison.inside[0] ?? null
  const topOut = comparison.outside[0] ?? null

  const q1 = {
    question: '它在知识库里有没有等价物？',
    basis: '库内四路融合检索',
    found: Boolean(topIn && topIn.score >= IN_CACHE_THRESHOLD),
    evidence: topIn,
    candidates: comparison.inside.slice(0, 5),
  }
  const q2 = {
    question: '如果库外早有，它是什么？',
    basis: 'IT 基础层通用知识（origin: textbook/hybrid 或 basis/ 目录）',
    found: Boolean(topOut && topOut.score >= BASELINE_THRESHOLD),
    evidence: topOut,
    candidates: comparison.outside.slice(0, 5),
    // 基线为空时第二问根本无法回答，必须显式说出来
    baselineEmpty: comparison.outside.length === 0,
  }
  const q3 = {
    question: '它相对已有物，差异在哪？',
    basis: '机制 / 取舍 / 适用边界，三选一或多选',
    reference: q1.found ? q1.evidence : (q2.found ? q2.evidence : null),
    options: {
      mechanism: '解决同一个问题但方案不同 → 新建 design 页',
      tradeoff: '机制相同但权衡取舍不同 → 补「权衡」段或建变体页',
      none: '没有差异 → 只加 implemented_by',
    },
    // 机械判定无法做什么：必须由 AI 填
    requiresAI: true,
  }

  let verdict
  let confidence
  if (!q1.found && !q2.found) {
    verdict = VERDICT.NOVEL
    confidence = q2.baselineEmpty ? 'low' : 'medium'
  } else if (q1.found && !q2.found) {
    // 库里有、基础层没有：它是从项目提取出来的设计，相对基线是新的
    verdict = VERDICT.MECHANISM
    confidence = 'medium'
  } else if (!q1.found && q2.found) {
    // 库里没有但基础层早有：极可能是「把教科书里的东西当成项目的新贡献」
    verdict = VERDICT.IDENTICAL
    confidence = 'medium'
  } else {
    // 库内与基线都命中：可能「同一机制的取舍变化」，也可能「针对同一问题的不同机制」。
    // 名称互不包含时更倾向前者之外的情况，此时必须把机制档也列为候选，
    // 而不是默认压成 tradeoff —— 那会把一个独立设计错并进已有页面。
    verdict = VERDICT.TRADEOFF
    confidence = 'low'
  }

  // 名称分叉 → 提升 mechanism 的候选权重
  const divergence = q1.found ? nameDivergence(candidate?.name, q1.evidence?.title) : false
  const alternatives = []
  if (verdict === VERDICT.TRADEOFF) {
    alternatives.push({
      verdict: VERDICT.MECHANISM,
      note: divergence
        ? '候选名与库内命中物互不包含，可能是针对同一问题的不同机制，而非同一机制的取舍变化'
        : '若复核发现方案本身不同（不只是权衡不同），应改判 mechanism',
    })
  }
  if (divergence && verdict === VERDICT.TRADEOFF) confidence = 'low'
  else if (!divergence && verdict === VERDICT.TRADEOFF) confidence = 'low'

  return {
    verdict,
    confidence,
    alternatives,
    action: actionFor(verdict),
    questions: { q1, q2, q3 },
    mustAnswer: [
      '① 库里有没有等价物？（已给候选，需人工/AI 确认是否真的等价）',
      '② 库外早有的那个东西叫什么？（若基础层为空，说明基线不够，不能据此判 novel）',
      '③ 差异在机制、取舍还是适用边界？',
      ...(alternatives.length ? [`⚠ 备选判定：${alternatives.map((a) => a.note).join('；')}`] : []),
    ],
  }
}

function actionFor(verdict) {
  switch (verdict) {
    case VERDICT.IDENTICAL: return { kind: 'implemented_by', description: '库里已有等价设计：只在该设计页的 implemented_by 加一条，不新建页' }
    case VERDICT.TRADEOFF: return { kind: 'supplement', description: '机制相同、取舍不同：在现有页补「权衡」段，或新建变体页并 depends_on 指向原设计' }
    case VERDICT.MECHANISM: return { kind: 'new-design', description: '问题相同、机制不同：新建 design 页' }
    case VERDICT.NOVEL: return { kind: 'new-design-novel', description: '库内外都没有：新建 design 页并标记 novel: true' }
    default: return { kind: 'unknown', description: '无法判定' }
  }
}

/* ============================ ③ 生成：design 页草稿 ============================ */

/**
 * 生成一页 design 草稿（字符串，不落盘）。
 *
 * 原则：**工具绝不自动改写内容**。草稿里的机制描述只填「来源原文」，
 * 其余段落留成明确的待填标记 —— 工具不替作者下结论。
 */
export function draftDesignPage({ id, titleZh, titleEn, candidate, source, judgment }) {
  const today = new Date().toISOString().slice(0, 10)
  const lead = String(candidate?.evidence || '').slice(0, 160)
  const fm = [
    '---',
    `id: ${id}`,
    'type: design',
    `titles: { zh: ${yamlQuote(titleZh)}, en: ${yamlQuote(titleEn)} }`,
    'aliases: []',
    'categories: []',
    'tags: []',
    'lang: [zh, en]',
    'status: draft',
    'origin: extracted',
    'reusable: true',
    'implemented_by: []',
    'depends_on: []',
    judgment?.verdict === VERDICT.NOVEL ? 'novel: true' : 'novel: false',
    `updated: ${today}`,
    `sources: [${yamlQuote(source?.url ?? '')}]`,
    `lead: ${yamlQuote(lead)}`,
    '---',
    '',
  ].join('\n')

  const body = [
    '## 中文',
    '',
    '**问题**：<!-- 它要消除的那个具体困难；先写清不这么做的后果 -->',
    '',
    '**约束**：<!-- 使朴素解法不可行的现实限制 -->',
    '',
    '**方案**：',
    '',
    candidate?.evidence ? `> 来源原文：${candidate.evidence}` : '<!-- 机制本身，不依赖任何具体实现 -->',
    '',
    '**权衡**：<!-- 付出了什么代价换取什么收益 -->',
    '',
    '**适用边界**：<!-- 什么时候该用，什么时候不该用 -->',
    '',
    '**实现案例**：<!-- 双链到 proj/ 下的项目页 -->',
    '',
    '## English',
    '',
    '**Problem**: <!-- the concrete difficulty it removes -->',
    '',
    '**Constraints**: <!-- constraints that make the naive solution unworkable -->',
    '',
    '**Solution**: <!-- the mechanism itself, independent of any implementation -->',
    '',
    '**Tradeoffs**: <!-- what was paid for what was gained -->',
    '',
    '**Scope**: <!-- when to use it, when not to -->',
    '',
    '**Implementations**: <!-- wikilinks to project pages -->',
    '',
  ].join('\n')
  return fm + body
}

function yamlQuote(s) {
  const str = String(s ?? '')
  if (/^[\w\u4e00-\u9fff][\w\u4e00-\u9fff .'’()\-/]*$/.test(str) && !/^(true|false|null|yes|no|\d+)$/i.test(str)) return str
  return '"' + str.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'
}

/* ============================ ⑥ 落盘 ============================ */

/**
 * 把判定结果落到草稿文件。
 *
 * 注意：真正写进 content/ 的路径不在这里 —— 那要经过 kb write 的校验通道。
 * 本函数只把草稿写到指定的临时目录，由人/AI 复核后用 kb write 采纳。
 * 「提取」与「写入」是两步，不允许流水线直接改库。
 */
export function writeDrafts(dir, drafts) {
  mkdirSync(dir, { recursive: true })
  const written = []
  for (const d of drafts) {
    const file = join(dir, `${d.id.replace(/\//g, '__')}.md`)
    const tmp = `${file}.tmp-${process.pid}`
    writeFileSync(tmp, d.markdown, 'utf8')
    renameSync(tmp, file)
    written.push({ id: d.id, file })
  }
  return written
}

/* ============================ 总控 ============================ */

/**
 * 依次走完 ①~⑤，按需产出草稿。
 * @param {object} opts
 * @param {string} opts.url
 * @param {object} opts.kb      loadKb({withSearch:true}) 的产物
 * @param {string} [opts.target] 归属项目页 ID（用于 implemented_by 建议）
 * @param {boolean} [opts.dryRun] 为真时只判定，不产出任何文件
 * @param {string} [opts.draftDir] 草稿目录（dryRun 为假时才写）
 */
export async function runExtraction(opts) {
  const { url, kb, target = null, dryRun = false, draftDir = null, maxCandidates = 8 } = opts
  // 骨架段名来自配置：候选切分必须知道「哪些词是模板占位」而不是设计名
  configureSkeletons(kb.config)
  configureSections(kb.config)
  const source = await fetchSource(url)
  const candidates = structureCandidates(source, { maxCandidates })

  const byId = new Map(kb.docs.map((d) => [d.id, d]))
  const results = []
  for (const c of candidates) {
    const comparison = compareCandidate(kb.engine, c, { docs: kb.docs, byId })
    const judgment = judge(c, comparison)
    results.push({ candidate: c, comparison, judgment })
  }

  // 按「越可能是新东西越靠前」排序：novel > mechanism > tradeoff > identical
  const order = { [VERDICT.NOVEL]: 0, [VERDICT.MECHANISM]: 1, [VERDICT.TRADEOFF]: 2, [VERDICT.IDENTICAL]: 3 }
  results.sort((a, b) => (order[a.judgment.verdict] ?? 9) - (order[b.judgment.verdict] ?? 9))

  const drafts = []
  for (const r of results) {
    if (![VERDICT.MECHANISM, VERDICT.NOVEL].includes(r.judgment.verdict)) continue
    const id = suggestId(r.candidate)
    drafts.push({
      id,
      markdown: draftDesignPage({
        id,
        titleZh: r.candidate.name,
        titleEn: '',
        candidate: r.candidate,
        source,
        judgment: r.judgment,
      }),
    })
  }

  // 复述率：能在基线中找到对应关系的比例。它是质量指标，不是收敛判据（§2.4.3）。
  const restated = results.filter((r) => r.judgment.verdict !== VERDICT.NOVEL).length
  const report = {
    source: { url: source.url, kind: source.kind, title: source.title, bytes: source.bytes },
    target,
    candidates: results.length,
    verdicts: countBy(results.map((r) => r.judgment.verdict)),
    // 复述率高说明基线可用；低且都说不清来源说明基线不够
    restateRate: results.length ? Number((restated / results.length).toFixed(3)) : null,
    baselinePages: kb.docs.filter(isBaselineDoc).length,
    dryRun,
    results,
    drafts: [],
  }

  if (!dryRun && draftDir) {
    report.drafts = writeDrafts(draftDir, drafts)
  } else if (!dryRun) {
    report.drafts = drafts.map((d) => ({ id: d.id, markdown: d.markdown }))
  } else {
    // dry-run 也要让人看到「如果要建，会建哪几页」
    report.wouldDraft = drafts.map((d) => ({ id: d.id, titleZh: d.markdown.match(/titles: \{ zh: (.+?),/)?.[1] ?? '' }))
  }
  return report
}

function countBy(list) {
  const out = {}
  for (const v of list) out[v] = (out[v] ?? 0) + 1
  return out
}

/**
 * 由候选名推导 design 页 ID：design/<slug>。
 *
 * 句子型候选（mechanism-sentence）会很长，直接做文件名既不可读也会撞长度上限，
 * 故截到前 8 个 CJK 字 / 4 个英文词，并去掉标点。最终命名仍应由作者决定。
 */
export function suggestId(candidate) {
  const raw = String(candidate?.name ?? 'untitled')
    .replace(/\*\*/g, '')
    .replace(/[…\.]+$/, '')
    .trim()
  let slug
  if (/[\u4e00-\u9fff]/.test(raw)) {
    slug = [...raw.replace(/[。，、；：！？]/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, 8).join('').trim()
  } else {
    slug = raw.split(/\s+/).slice(0, 4).join('-')
  }
  slug = slug
    .replace(/[\\/:*?"<>|，。、；：！？]/g, '')
    .replace(/\s+/g, '-')
    .replace(/^-|-$/g, '')
  return `design/${slug || 'untitled'}`
}

/** 供测试与调试：把一个 Doc 转成纯文本（与检索索引同一口径）。 */
export function plainTextOf(doc) {
  const f = docToPlainFields(doc)
  return f.all
}

/** 供测试：用内存文档校验一份 Markdown 的解析结果。 */
export function parseDraft(markdown, id) {
  return parseMarkdown(markdown, { id, path: `content/${id}.md` })
}
