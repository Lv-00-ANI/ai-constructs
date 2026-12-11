/**
 * 解析器单元测试：frontmatter、双语分节、双链、公式。
 * 每一项都对应一个曾经出错或容易出错的边界情况。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseMarkdown, extractMath, extractWikilinks, docToPlainFields } from '../src/parser/markdown.mjs'
import { parseYaml } from '../src/parser/yaml.mjs'

test('frontmatter: 行内映射与数组', () => {
  const { data, errors } = parseYaml(`
type: term
titles: { zh: 中值定理, en: Mean Value Theorem }
aliases: [MVT, 拉格朗日中值定理]
tags:
  - 定理
  - 微分学
`)
  assert.deepEqual(errors, [])
  assert.equal(data.type, 'term')
  assert.equal(data.titles.zh, '中值定理')
  assert.deepEqual(data.aliases, ['MVT', '拉格朗日中值定理'])
  assert.deepEqual(data.tags, ['定理', '微分学'])
})

test('frontmatter: 含逗号的引号值不被切碎', () => {
  const { data } = parseYaml('sources: ["Rudin, Principles, §5.3"]\n')
  assert.deepEqual(data.sources, ['Rudin, Principles, §5.3'])
})

test('frontmatter: 日期保持字符串而非转成数字', () => {
  const { data } = parseYaml('updated: 2026-02-14\n')
  assert.equal(data.updated, '2026-02-14')
})

test('frontmatter: 空值映射与嵌套', () => {
  const { data, errors } = parseYaml('titles:\n  zh: 中文\n  en: English\n')
  assert.deepEqual(errors, [])
  assert.deepEqual(data.titles, { zh: '中文', en: 'English' })
})

test('双语分节: 正确切出 zh / en', () => {
  const doc = parseMarkdown(`---
type: term
titles: { zh: 甲, en: A }
---
## 中文

中文内容

## English

English content
`, { id: 'math/a', path: 'content/math/a.md' })
  assert.equal(doc.sections.zh.trim(), '中文内容')
  assert.equal(doc.sections.en.trim(), 'English content')
})

test('双链: 支持别名与锚点', () => {
  const refs = extractWikilinks('见 [[罗尔定理]] 与 [[柯西中值定理|Cauchy]] 以及 [[泰勒展开#定义]]。')
  assert.equal(refs.length, 3)
  assert.equal(refs[0].target, '罗尔定理')
  assert.equal(refs[1].target, '柯西中值定理')
  assert.equal(refs[1].display, 'Cauchy')
  assert.equal(refs[2].target, '泰勒展开')
  assert.equal(refs[2].anchor, '定义')
})

test('双链: 行内代码与代码块里的示例不算链接', () => {
  const body = '写法是 `[[术语名]]`。\n\n```md\n[[示例链接]]\n```\n\n真正链接：[[真实页面]]'
  const refs = extractWikilinks(body)
  assert.equal(refs.length, 1)
  assert.equal(refs[0].target, '真实页面')
})

test('公式: 行内与块级', () => {
  const ms = extractMath('若 $f$ 连续，则\n\n$$\nf(\\xi)=\\frac{a}{b}\n$$\n')
  assert.equal(ms.length, 2)
  assert.equal(ms[0].display, false)
  assert.equal(ms[0].source, 'f')
  assert.equal(ms[1].display, true)
  assert.ok(ms[1].source.includes('\\frac{a}{b}'))
})

test('公式: \\\\[ \\\\] 中的 \\\\int 不会被当作闭合方括号', () => {
  const ms = extractMath('见 \\[ \\int_0^1 x\\,dx \\] 结束')
  assert.equal(ms.length, 1)
  assert.equal(ms[0].display, true)
  assert.ok(ms[0].source.includes('\\int_0^1'))
})

test('公式: 代码块内的 $ 不算公式', () => {
  const ms = extractMath('正文 $a$\n\n```js\nconst s = "$b$"\n```\n\n结尾 $c$')
  assert.equal(ms.length, 2)
  assert.deepEqual(ms.map((m) => m.source), ['a', 'c'])
})

test('公式: 未闭合的块级公式被标记', () => {
  const ms = extractMath('$$\na+b\n')
  assert.equal(ms.length, 1)
  assert.equal(ms[0].unclosed, true)
})

test('纯文本抽取: 公式内部的下划线不被当作斜体标记剥掉', () => {
  const doc = parseMarkdown(`---
type: term
titles: { zh: 甲, en: A }
---
## 中文

定义 \\(\\int_{-\\infty}^{\\infty} f(t)\\,dt\\) 完毕。
`, { id: 'x', path: 'x.md' })
  const f = docToPlainFields(doc)
  assert.ok(f.zh.includes('\\int_{-\\infty}^{\\infty}'), `实际: ${f.zh}`)
})

test('纯文本抽取: 双链展开为可检索文本', () => {
  const doc = parseMarkdown(`---
type: term
titles: { zh: 甲, en: A }
---
## 中文

关联 [[罗尔定理|Rolle]]。
`, { id: 'x', path: 'x.md' })
  const f = docToPlainFields(doc)
  assert.ok(f.zh.includes('Rolle'))
  assert.ok(f.zh.includes('罗尔定理'))
})

test('结构键: 列表项单独计数', () => {
  const doc = parseMarkdown(`---
type: term
titles: { zh: 甲, en: A }
---
## 中文

**定义**：x

- 一
- 二

## English

**Definition**: x

- one
`, { id: 'x', path: 'x.md' })
  const zhItems = doc.structure.zh.filter((k) => k.kind === 'list-item').length
  const enItems = doc.structure.en.filter((k) => k.kind === 'list-item').length
  assert.equal(zhItems, 2)
  assert.equal(enItems, 1)
})
