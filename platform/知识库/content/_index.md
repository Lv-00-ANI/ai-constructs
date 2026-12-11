---
id: _index
type: index
titles: { zh: 知识库总目录, en: Knowledge Base Index }
aliases: []
categories: []
tags: [目录]
lang: [zh, en]
status: stable
updated: 2026-02-14
summary: 本知识库的入口页，说明结构约定与检索方式。
---

## 中文

**定位**：本仓库是一个供个人与 AI 共同维护的双语学术知识库。事实源是纯 Markdown 文件，公式以 LaTeX 源码存储，检索采用词条、关键词、向量、关系图四路召回融合。

**结构约定**：

- 每个概念一个文件，文件路径即页面 ID。
- 每个页面必须包含 `## 中文` 与 `## English` 两个分节，两节结构同构。
- 正文中出现的术语一律写成双链 `[[术语名]]`，使每个词都有可点击的专属页面。
- 分类由 frontmatter 的 `categories` 声明，并与所在目录的第一级保持一致。

**检索入口**：见同目录的 `search.html`（浏览器内离线检索），或运行 `kb search "<查询>"`。

**关联**：[[写作规范]]、[[检索架构]]

## English

**Purpose**: This repository is a bilingual academic knowledge base maintained jointly by a human author and an AI agent. The single source of truth is plain Markdown; formulas are stored as LaTeX source; retrieval fuses four recall routes (term, keyword, vector, graph).

**Structural conventions**:

- One concept per file; the file path is the page ID.
- Every page contains parallel `## 中文` and `## English` sections with identical structure.
- Every technical term in running text is written as a wikilink `[[term-name]]`, so each word has its own dedicated page.
- Categories are declared in frontmatter and aligned with the first directory level.

**Retrieval entry points**: `search.html` in the generated site, or `kb search "<query>"`.

**Related**: [[写作规范]]、[[检索架构]]
