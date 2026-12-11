# 知识库 / Knowledge Base

个人与 AI 共同维护的**双语学术知识库**。事实源是纯 Markdown，公式以 LaTeX 存储，检索采用四路召回融合。

## 快速开始

```bash
npm install          # 安装 katex 与 mathjax（仅用于公式渲染，缺失时自动降级为源码显示）

npm run build        # 校验 + 建索引 + 生成静态站点 site/
npm run check        # 只校验
npm run search -- "中值定理"      # 四路融合检索
npm run serve        # 本地 HTTP 接口（AI 写入通道），默认 127.0.0.1:7788
npm test             # 86 项测试
```

直接打开 `site/index.html` 即可浏览，`site/search.html` 是离线检索页。

## 设计要点

### 纯 Markdown 事实源
`content/**/*.md` 是唯一事实源。`index/`、`site/`、`.dsh-kb/` 全部是派生物，删掉后用 `kb build` 重建，不会丢失任何知识。

### 公式：存储 LaTeX，渲染 KaTeX
作者写的永远是 LaTeX 源码。构建期由 KaTeX 静态渲染为 HTML；KaTeX 不支持的宏自动回退 MathJax。因为渲染在构建期完成，**站点在无 JS、无网络的条件下依然完整可读**。

### 双语：单文件双分节
一篇页面内含 `## 中文` 与 `## English` 两个平行分节。校验器比较两侧的**加粗键位数与列表项数**，捕获翻译漂移，而不强求逐字直译。公式只在中文节写一次，英文节引用，避免同一公式两份不同步。

### 四路检索 + RRF 融合

| 通路 | 实现 | 召回能力 | 失效场景 |
| --- | --- | --- | --- |
| 词条 | `plugins/term.mjs` | 标题/别名/缩写精确、前缀、子串、编辑距离 | 只记得概念、不记得名称 |
| 关键词 | `plugins/fts5.mjs` | FTS5 双分词（unicode61 + trigram），bm25 排序 | 同义改写、跨语言 |
| 向量 | `plugins/vector.mjs` | 离线哈希 TF-IDF + 中文二字组，余弦相似 | 长句语序 |
| 关系图 | `plugins/graph.mjs` | 双链 1~2 跳邻域，入度加成 | 新页面尚未被链接 |

融合用 **RRF**：`score = Σ wᵢ/(k + rankᵢ) × 一致性加成`。只依赖名次、不依赖分数尺度，因此**增删通路无需重新调参**——这是可插拔架构的关键保证。

另备 `plugins/bm25.mjs`：纯 JS 的 BM25 实现，不依赖 `node:sqlite`，把配置里 `"fts5"` 换成 `"bm25"` 即可切换，内核零改动。

### 「所有词都有专属页面」
- 正文中的术语写成 `[[术语]]`，每个词都可点进专属页面。
- `content/_meta/terms-whitelist.md` 是受控词表；校验器双向检查：白名单术语必须有页面，正文出现的术语必须被链接。
- 严格模式（B 档，逐词检查）已实现为 `term-coverage-strict` 校验器，默认关闭，在 `kb.config.json` 的 `validators` 里加入名字即可启用。

### 可插拔内核
所有外部能力经六个契约暴露（`src/contracts/types.mjs`）：`SearchBackend`、`Embedder`、`Ranker`、`Renderer`、`Validator`、`ParserExtension`。新增方案 = `plugins/` 下放一个文件 + 配置改一个名字。

## 目录结构

```
知识库/
├── content/              纯 Markdown 事实源
│   ├── _index.md
│   ├── _meta/terms-whitelist.md
│   ├── math/  cs/
├── plugins/              可插拔实现（检索后端、向量器、融合器、校验器）
├── src/
│   ├── contracts/        契约定义与插件注册表
│   ├── parser/           frontmatter、双语分节、双链、公式抽取
│   ├── search/           查询语言、检索引擎
│   ├── validators/       7 个校验器
│   ├── render/           静态站点、KaTeX/MathJax、客户端检索
│   └── cli/              CLI、HTTP 服务、预检查
├── index/  site/         派生产物（gitignore）
├── test/                 86 项测试
├── CONTRACT.md           ← 给 AI 的写入契约
└── kb.config.json        配置
```

## 命令

| 命令 | 说明 |
| --- | --- |
| `kb build` | 校验 + 建索引 + 生成站点 |
| `kb check` | 只校验（`--json` 机器可读，`--strict` 把 warn 也算失败） |
| `kb search "查询"` | 四路融合检索（`--json`、`--topK`、`--routes=term,fts5`） |
| `kb new "标题"` | 新建词条页 |
| `kb stub "术语"` | 为缺失术语生成占位页 |
| `kb stats` | 统计与后端状态 |
| `kb terms` | 白名单术语及落点状态 |
| `kb serve` | 本地 HTTP 接口 |

## 给 AI 的入口

先读 [CONTRACT.md](CONTRACT.md)。要点：

1. 用 `POST /api/check` 校验草稿，再 `POST /api/doc` 写入（不合规内容会被拒绝落盘）。
2. 写入后索引自动重建，立即可检索。
3. 检索结果带 `matchedBy` 与每路名次，可据此判断召回是否可信。

## 样式

黑白为主，颜色只用于语义：链接蓝、错误红、警告琥珀、公式块浅灰底。无卡片、无阴影、无圆角、无动画。
