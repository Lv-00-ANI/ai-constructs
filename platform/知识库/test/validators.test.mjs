/**
 * 校验器测试。
 *
 * 原则：每个校验器至少一个「正向通过」与一个「反向捕获」用例 ——
 * 只测通过路径的话，校验器全返回空数组也能让测试全绿。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { page, BASE_CONFIG } from './fixtures.mjs'
import schemaV from '../src/validators/schema.mjs'
import bilingualV from '../src/validators/bilingual.mjs'
import linksV from '../src/validators/links.mjs'
import termCoverageV from '../src/validators/term-coverage.mjs'
import mathV from '../src/validators/math.mjs'
import categoryV from '../src/validators/category.mjs'
import duplicateV from '../src/validators/duplicate.mjs'
import { loadWhitelist } from '../src/validators/whitelist.mjs'
import { writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './fixtures.mjs'

function kb(docs, extra = {}) {
  return { config: BASE_CONFIG, docs, whitelist: { terms: [], pending: [] }, ...extra }
}

const codes = (issues) => issues.map((i) => i.code)
const has = (issues, code) => issues.some((i) => i.code === code)

/* ---------------- schema ---------------- */

test('schema: 合规页面无问题', () => {
  const doc = page({ id: 'math/a', titles: { zh: '甲', en: 'A' } })
  assert.deepEqual(codes(schemaV.check(kb([doc]))), [])
})

test('schema: 缺英文标题被记为错误（双语要求）', () => {
  const doc = page({ id: 'math/a', titles: { zh: '甲', en: 'A' } })
  doc.titles.en = ''
  assert.ok(has(schemaV.check(kb([doc])), 'schema/title-en'))
})

test('schema: id 与路径不一致被捕获', () => {
  const doc = page({ id: 'math/a', titles: { zh: '甲', en: 'A' } })
  doc.frontmatter.id = 'math/b'
  assert.ok(has(schemaV.check(kb([doc])), 'schema/id-mismatch'))
})

test('schema: 非法 status 被捕获', () => {
  const doc = page({ id: 'math/a', titles: { zh: '甲', en: 'A' }, status: 'weird' })
  assert.ok(has(schemaV.check(kb([doc])), 'schema/status'))
})

test('schema: 内容型页面缺导语被记为错误', () => {
  // 导语是硬要求（CONTRACT §4.0）：没有 lead 的内容型页面，读者与检索都拿不到入口
  const doc = page({ id: 'math/a', titles: { zh: '甲', en: 'A' }, lead: null })
  assert.ok(has(schemaV.check(kb([doc])), 'schema/lead-missing'))
})

test('schema: 导语过短被提示（警告级）', () => {
  const doc = page({ id: 'math/a', titles: { zh: '甲', en: 'A' }, lead: '太短。' })
  assert.ok(has(schemaV.check(kb([doc])), 'schema/lead-short'))
})

test('schema: 结构化类型（category/index）不要求导语', () => {
  const doc = page({ id: 'math/_category', type: 'category', titles: { zh: '甲', en: 'A' }, lead: null })
  assert.ok(!has(schemaV.check(kb([doc])), 'schema/lead-missing'))
})

test('schema: 日期格式错误被捕获', () => {
  const doc = page({ id: 'math/a', titles: { zh: '甲', en: 'A' } })
  doc.updated = '2026/01/01'
  assert.ok(has(schemaV.check(kb([doc])), 'schema/updated-format'))
})

/* ---------------- bilingual ---------------- */

test('bilingual: 双语结构一致时无问题', () => {
  const doc = page({
    id: 'math/a',
    titles: { zh: '甲', en: 'A' },
    zh: '**定义**：x\n\n- 一\n- 二',
    en: '**Definition**: x\n\n- one\n- two',
  })
  assert.deepEqual(codes(bilingualV.check(kb([doc]))), [])
})

test('bilingual: 缺英文节被捕获', () => {
  const doc = page({ id: 'math/a', titles: { zh: '甲', en: 'A' } })
  doc.sections = { zh: '内容' }
  doc.structure = { zh: [] }
  assert.ok(has(bilingualV.check(kb([doc])), 'i18n/missing-en'))
})

test('bilingual: 列表项数量不等被捕获', () => {
  const doc = page({
    id: 'math/a',
    titles: { zh: '甲', en: 'A' },
    zh: '**定义**：x\n\n- 一\n- 二',
    en: '**Definition**: x\n\n- one',
  })
  assert.ok(has(bilingualV.check(kb([doc])), 'i18n/list-mismatch'))
})

test('bilingual: 加粗键位数量不等被捕获', () => {
  const doc = page({
    id: 'math/a',
    titles: { zh: '甲', en: 'A' },
    zh: '**定义**：x\n\n**性质**：y',
    en: '**Definition**: x',
  })
  assert.ok(has(bilingualV.check(kb([doc])), 'i18n/structure-mismatch'))
})

/* ---------------- links ---------------- */

test('links: 双链指向存在的页面时无断链', () => {
  const a = page({ id: 'math/a', titles: { zh: '甲', en: 'A' }, zh: '见 [[乙]]' })
  const b = page({ id: 'math/b', titles: { zh: '乙', en: 'B' }, zh: '见 [[甲]]' })
  const issues = linksV.check(kb([a, b]))
  assert.ok(!has(issues, 'link/broken'))
})

test('links: 断链被捕获并给出行号', () => {
  const a = page({ id: 'math/a', titles: { zh: '甲', en: 'A' }, zh: '见 [[不存在的页面]]' })
  const issues = linksV.check(kb([a]))
  const broken = issues.find((i) => i.code === 'link/broken')
  assert.ok(broken)
  assert.equal(broken.file, a.path)
  assert.ok(broken.line > 0)
})

test('links: 孤页被提示', () => {
  const a = page({ id: 'math/a', titles: { zh: '甲', en: 'A' } })
  assert.ok(has(linksV.check(kb([a])), 'link/orphan'))
})

test('links: 自链接被提示', () => {
  const a = page({ id: 'math/a', titles: { zh: '甲', en: 'A' }, zh: '见 [[甲]]' })
  assert.ok(has(linksV.check(kb([a])), 'link/self'))
})

/* ---------------- 术语覆盖 ---------------- */

test('term-coverage: 白名单术语有页面且被链接时无问题', () => {
  const a = page({ id: 'math/a', titles: { zh: '甲', en: 'A' }, zh: '见 [[乙]]' })
  const b = page({ id: 'math/b', titles: { zh: '乙', en: 'B' }, zh: '见 [[甲]]' })
  const wl = { terms: [{ name: '乙', en: 'B', aliases: [] }], pending: [] }
  const issues = termCoverageV.check(kb([a, b], { whitelist: wl }))
  assert.ok(!has(issues, 'term/no-page'))
})

test('term-coverage: 白名单术语被引用但无页面时报警告', () => {
  const a = page({ id: 'math/a', titles: { zh: '甲', en: 'A' }, zh: '见 [[乙]].\n\n另见 乙。' })
  const wl = { terms: [{ name: '乙', en: '', aliases: [] }], pending: [] }
  assert.ok(has(termCoverageV.check(kb([a], { whitelist: wl })), 'term/no-page'))
})

test('term-coverage: 正文出现白名单术语却未加双链时报警告', () => {
  // 未链接提示受「绝对豁免条数」与「密度阈值」两道闸约束（长文逐一提链会让正文不可读），
  // 故用例必须构造足够多的未链接术语才能触发。
  const names = Array.from({ length: 10 }, (_, i) => '术语' + String.fromCharCode(0x7532 + i))
  const a = page({ id: 'math/a', titles: { zh: '甲', en: 'A' }, zh: '这里提到了 ' + names.join('、') + ' 但都没有链接。' })
  const b = page({ id: 'math/b', titles: { zh: '丙', en: 'C' }, zh: '见 [[甲]]' })
  const wl = { terms: names.map((n) => ({ name: n, en: '', aliases: [] })), pending: [] }
  assert.ok(has(termCoverageV.check(kb([a, b], { whitelist: wl })), 'term/unlinked'))
})

test('term-coverage: 少量未链接术语不打断写作（豁免条数内）', () => {
  const a = page({ id: 'math/a', titles: { zh: '甲', en: 'A' }, zh: '这里提到了 乙 但没有链接。' })
  const b = page({ id: 'math/b', titles: { zh: '丙', en: 'C' }, zh: '见 [[甲]]' })
  const wl = { terms: [{ name: '乙', en: '', aliases: [] }, { name: '丙', en: '', aliases: [] }], pending: [] }
  assert.ok(!has(termCoverageV.check(kb([a, b], { whitelist: wl })), 'term/unlinked'))
})

test('term-coverage: 待建清单里的目标不算断链', () => {
  const a = page({ id: 'math/a', titles: { zh: '甲', en: 'A' }, zh: '见 [[柯西中值定理]]' })
  const wl = { terms: [], pending: ['柯西中值定理'] }
  const issues = linksV.check(kb([a], { whitelist: wl }))
  assert.ok(!has(issues, 'link/broken'))
})

/* ---------------- 白名单解析 ---------------- */

test('白名单解析: 只认表格行与待建列表，不误读说明文字', () => {
  const dir = join(ROOT, '.dsh-kb', 'wl-test')
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(join(dir, '_meta'), { recursive: true })
  const md = `## 中文

说明文字，这里提到 **加粗** 与数字 1、2，不应被当作术语。

## 已登记术语 / Registered Terms

| 中文 | English | 别名 |
| --- | --- | --- |
| 甲 | Alpha | a1, a2 |
| 乙 | Beta | — |

正文继续，这里也有反例：\`term/no-page\`。

## 待建清单 / Pending

- 丙
- 丁

\`\`\`markdown
- 代码块里的示例
\`\`\`
`
  writeFileSync(join(dir, '_meta', 'terms-whitelist.md'), md, 'utf8')
  const wl = loadWhitelist(dir)
  assert.deepEqual(wl.terms.map((t) => t.name), ['甲', '乙'])
  assert.deepEqual(wl.terms[0].aliases, ['a1', 'a2'])
  assert.deepEqual(wl.pending, ['丙', '丁'])
  rmSync(dir, { recursive: true, force: true })
})

/* ---------------- 公式 ---------------- */

const mathDoc = (formula) => {
  const d = page({ id: 'math/a', titles: { zh: '甲', en: 'A' }, zh: formula })
  return d
}

test('math: 合法公式无问题', () => {
  const d = mathDoc('定义 $\\frac{a}{b}$ 与 $$\\int_0^1 x\\,dx$$')
  assert.deepEqual(codes(mathV.check(kb([d]))), [])
})

test('math: 花括号不平衡被捕获', () => {
  const d = mathDoc('定义 $\\frac{a}{b$ 结束')
  assert.ok(has(mathV.check(kb([d])), 'math/braces'))
})

test('math: \\begin/\\end 不匹配被捕获', () => {
  const d = mathDoc('$$\\begin{cases} a \\end{matrix}$$')
  assert.ok(has(mathV.check(kb([d])), 'math/env-mismatch'))
})

test('math: 对齐符出现在非对齐环境中被提示（KaTeX 会解析失败）', () => {
  const d = mathDoc('$$a & b$$')
  const issues = mathV.check(kb([d]))
  const hit = issues.find((i) => i.code === 'math/stray-ampersand')
  assert.ok(hit)
  assert.equal(hit.severity, 'warn')
})

test('math: 对齐环境内的 & 属正常写法，不报警', () => {
  const d = mathDoc('$$\\begin{align}a &= b\\\\c &= d\\end{align}$$')
  assert.ok(!codes(mathV.check(kb([d]))).includes('math/stray-ampersand'))
})

test('math: KaTeX 0.16 已支持的 \\cancel 不再误报为回退', () => {
  // 旧清单把 \cancel \bm \boxed 等列为不支持，实测 KaTeX 0.16 均可渲染
  const d = mathDoc('$$\\cancel{x} + \\boxed{y}$$')
  assert.ok(!codes(mathV.check(kb([d]))).includes('math/katex-fallback'))
})

/* ---------------- 分类 ---------------- */

test('category: 已登记分类无问题', () => {
  const d = page({ id: 'math/a', titles: { zh: '甲', en: 'A' }, categories: ['math'] })
  const issues = categoryV.check(kb([d]))
  assert.ok(!has(issues, 'category/unknown'))
})

test('category: 未登记分类被捕获', () => {
  const d = page({ id: 'math/a', titles: { zh: '甲', en: 'A' }, categories: ['physics/quantum'] })
  assert.ok(has(categoryV.check(kb([d])), 'category/unknown'))
})

test('category: 目录与分类正交，首级不一致不算问题', () => {
  // DESIGN-EXTRACTION.md §8.3：目录管存储归属，分类管主题检索，二者互不推导。
  // 旧规则 dir-mismatch 已废除，这里钉住「废除之后不再报」。
  const d = page({ id: 'math/a', titles: { zh: '甲', en: 'A' }, categories: ['cs'] })
  const issues = categoryV.check(kb([d]))
  assert.ok(!has(issues, 'category/dir-mismatch'))
  assert.ok(!has(issues, 'category/unknown'))
})

test('category: 未登记的目录分域被捕获', () => {
  const d = page({ id: 'records/a', titles: { zh: '甲', en: 'A' }, categories: ['math'] })
  assert.ok(has(categoryV.check(kb([d])), 'category/dir-unknown'))
})

/* ---------------- 重复 ---------------- */

test('duplicate: 标题全局唯一时无问题', () => {
  const a = page({ id: 'math/a', titles: { zh: '甲', en: 'A' } })
  const b = page({ id: 'math/b', titles: { zh: '乙', en: 'B' } })
  assert.deepEqual(codes(duplicateV.check(kb([a, b]))), [])
})

test('duplicate: 标题冲突被捕获', () => {
  const a = page({ id: 'math/a', titles: { zh: '甲', en: 'A' } })
  const b = page({ id: 'math/b', titles: { zh: '甲', en: 'B' } })
  assert.ok(has(duplicateV.check(kb([a, b])), 'dup/title'))
})

test('duplicate: 别名冲突被提示（警告级）', () => {
  const a = page({ id: 'math/a', titles: { zh: '甲', en: 'A' }, aliases: ['同名'] })
  const b = page({ id: 'math/b', titles: { zh: '乙', en: 'B' }, aliases: ['同名'] })
  const issues = duplicateV.check(kb([a, b]))
  const dup = issues.find((i) => i.code === 'dup/alias')
  assert.ok(dup)
  assert.equal(dup.severity, 'warn')
})
