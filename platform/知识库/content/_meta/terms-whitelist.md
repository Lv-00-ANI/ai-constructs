---
id: _meta/terms-whitelist
type: index
titles: { zh: 术语白名单, en: Terms Whitelist }
aliases: []
categories: []
tags: [元数据]
lang: [zh, en]
status: stable
updated: 2026-02-14
summary: 登记所有必须有专属页面的术语。正文出现即须建页，未建页须登记在待建清单。
---

## 中文

**用途**：本页是「所有词都有专属页面」这一硬性约束的执行依据。校验器会读取下面两个表格：

- **已登记术语**：正文中出现时必须加双链；若尚无页面，校警报 `term/no-page`。
- **待建清单**：明确承认「暂时还没有页面」的术语；双链指向它们时不算断链。

**登记规则**：

| 情况 | 处理 |
| --- | --- |
| 新术语首次出现 | 先在「已登记术语」表补一行，再在正文写 `[[术语]]` |
| 该术语还没有页面 | 同时写入「待建清单」，或用 `kb stub` 生成占位页 |
| 术语已建页 | 从「待建清单」移除 |

## English

**Purpose**: This page is the enforcement source for the rule that every term has a dedicated page. The validator reads the two tables below.

- **Registered terms**: when they appear in body text they must be wikilinked; if no page exists, an error `term/no-page` is raised.
- **Pending list**: terms explicitly acknowledged as not yet having a page; wikilinks to them are not treated as broken.

## 已登记术语 / Registered Terms

| 中文 | English | 别名 |
| --- | --- | --- |
| 写作规范 | Writing Conventions | 编写规范 |
| 术语白名单 | Terms Whitelist | — |
| 检索架构 | Retrieval Architecture | 混合检索 |
| 向量检索 | Vector Search | 语义检索 |
| 关键词检索 | Keyword Search | 全文检索 |
| 词条检索 | Term Lookup | 精确检索 |

## 待建清单 / Pending

在此标题下用列表列出「暂时还没有专属页面」的术语，每行一个，例如：

```markdown
- 某个术语
```

列表为空表示所有已登记术语都已有页面。
