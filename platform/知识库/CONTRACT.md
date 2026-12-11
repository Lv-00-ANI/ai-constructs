# 写入契约 / Writing Contract

> 本文件是**机器可执行的格式规格**，面向 AI 代理与人工作者。
> 校验器（`kb check`）逐条实现下列规则；违反 `error` 级的规则会导致构建失败与 HTTP 写入被拒。

---

## 1. 文件即页面

| 规则 | 说明 |
| --- | --- |
| 事实源 | `content/**/*.md`。这是唯一事实源；`index/` 与 `site/` 是派生物，可随时删除重建 |
| 页面 ID | `content/` 相对路径去掉 `.md`。例如 `content/cs/向量检索.md` → `cs/向量检索` |
| id 一致性 | frontmatter 的 `id` **必须**等于页面 ID（`schema/id-mismatch`） |
| 元数据目录 | `content/_meta/` 不进入文档集，只放术语白名单等机器数据 |

新建页面用工具生成，不要手写 frontmatter：

```
kb new "中值定理" --cat math --en "Mean Value Theorem"
kb stub "柯西中值定理" "泰勒展开" --cat math
```

### 1.1 写入与预演（CLI 是唯一事实实现）

```
kb diff <id> <file.md>                    # 预演：草稿 vs 已有页面，不落盘
kb write <file.md>                        # 新建（校验通过才落盘）
kb write <file.md> --overwrite            # 覆盖已有页面
cat page.md | kb write --stdin            # 从管道写入
```

| 规则 | 说明 |
| --- | --- |
| 校验先行 | 写入前跑与 `kb check` **同一套**校验器；任何 error 都拒绝落盘 |
| 原子写入 | 先写临时文件再 `rename`，不会留下半写好文件 |
| 不静默覆盖 | 页面已存在而未加 `--overwrite` → 拒绝（退出码 3） |
| 不静默改正 | 工具只报告问题，绝不自作主张修改内容 |
| `--force` | 强制写入未通过校验的内容；文件落盘，但页面仍会被 `kb check` 持续报 error |
| `--json` | 输出结构化结果，字段与 `POST /api/doc` 的响应**完全一致** |

退出码（与 HTTP 状态码一一对应，便于脚本判断）：

| 退出码 | HTTP | 含义 |
| --- | --- | --- |
| 0 | 200 | 已写入 |
| 2 | 400 | 参数缺陷（缺内容 / ID 无法推导 / ID 跳出 `content/`） |
| 3 | 409 | 页面已存在且未声明覆盖 |
| 4 | 422 | 内容未通过校验，文件未落盘 |

> **实现位置**：`src/cli/ops.mjs`。CLI 与 HTTP 都调用这里的同一组函数
> （`writeDoc` / `planWrite` / `deriveDocId`），接口层只做参数搬运与状态码映射。
> 任何「只有接口能做」或「只有命令行能做」的操作都属缺陷。

### 1.2 检索只有一份实现

| 入口 | 实现 | 说明 |
| --- | --- | --- |
| `kb search` | `src/search/` 四路融合 | 唯一实现 |
| `GET /api/search` | 同上 | 薄壳 |
| `search.html` | 默认调 `GET /api/search` | 薄壳；结果与 `kb search --json` 同形 |
| `search.html`（服务不可用） | `search-index.json` 离线近似 | **降级**，页面顶部显示「当前为离线近似检索」 |

降级路径必须让用户看得见：口径不同的结果不能悄悄伪装成同一份结果。

---

## 2. Frontmatter（YAML）

```yaml
---
id: math/中值定理                      # 必填，等于页面 ID
type: term                             # 必填，取值见 kb.config.json 的 model.types（可注册）
titles: { zh: 中值定理, en: Mean Value Theorem }   # 必填，两者都要有
aliases: [MVT, 拉格朗日中值定理]        # 选填，检索别名
abbr: [MVT]                            # 选填，缩写
categories: [math/analysis]            # 选填（term 建议必填），必须在配置的分类树内
tags: [定理, 微分学]                    # 选填
lang: [zh, en]                         # 选填
status: draft                          # 选填，取值见 model.statuses（可注册）
origin: textbook                       # 选填，取值见 model.origins（可注册，见 §7.2）
updated: 2026-02-14                    # 必填，YYYY-MM-DD
sources: ["Rudin, PMA, 3e, §5.3"]      # 选填，参考文献
lead: 独立成篇的导语，3–5 句            # 内容型页面（term/project/design）必填
summary: 一句话摘要                     # 选填
---
```

约束（全部由 `schema` 校验器检查）：

- `type`、`status`、`origin` 只能取**配置注册表**里的值：分别为 `kb.config.json` 的
  `model.types`、`model.statuses`、`model.origins`。代码里不写死任何枚举。
- `updated` 必须是 `YYYY-MM-DD`（会被当作字符串，而非日期数字）。
- `categories` 的**每一级前缀**都必须在 `kb.config.json` 的 `categories` 中登记。
- 标题与别名**全局唯一**（`dup/title` 为错误，`dup/alias` 为警告）。

文件必须**以 `---` 开头**并**以 `---` 结束** frontmatter。

---

## 3. 双语分节（强制）

```markdown
## 中文

……中文正文……

## English

……English body……
```

| 规则 | 级别 |
| --- | --- |
| `## 中文` 与 `## English` 两个 H2 分节必须都存在（`type: project` 的英文分节为可选项，见 §4.2） | error |
| 两侧**加粗键位数量**必须相同（如 `**定义**` / `**Definition**` 各算一个键位） | error |
| 两侧**列表项数量**必须相同 | error |
| 中文节在前，英文节在后 | warn |

结构同构，而非逐字直译。

---

## 4. 导语与骨架

### 4.0 导语（lead）是硬要求

内容型页面（`term` / `project` / `design`）**必须**有 `lead` 字段：

```yaml
lead: 分页式 KV 缓存是一种显存管理设计，把每个序列的 KV 缓存切成长度固定的块……
```

| 要求 | 级别 |
| --- | --- |
| 存在 | **error** |
| 长度 ≥ 40 字符 | warn |

导语**独立成篇**：读完它就该知道这是什么、解决什么问题、为什么重要，不必读正文。
它渲染在页面标题下方、正文之前。

> 借鉴维基百科 lead section 的做法：导语是读者与检索的唯一入口。

### 4.0.1 骨架是推荐，不是门槛

骨架由 `skeleton` 校验器提示，与 `bilingual` 校验器互补：
**后者查「两侧结构是否同构」，前者查「该类型该有的段落在不在」**——同构可能两边都缺同一段，skeleton 补上这个洞。

### 4.1 词条页 `type: term`

五段（中英两侧各一份）：

| 段 | 中文键 | English key | 要求 |
| --- | --- | --- | --- |
| 定义 | `**定义**` | `**Definition**` | 一句话给出充要条件；符号首次出现处标明范围与所属空间 |
| 关键性质 | `**关键性质**` | `**Properties**` | 可直接使用的结论，每条写明成立条件 |
| 形式化表述 | `**形式化表述**` | `**Formalism**` | 主关系用块级 `$$ ... $$` |
| 关联 | `**关联**` | `**Related**` | 至少两条 `[[双链]]` |
| 文献 | `**文献**` | `**References**` | 教材/论文 + 章节号或定理编号 |

### 4.2 项目介绍页 `type: project`

用于记录**看过的一个项目**。一项目一页。

| 段 | 中文键 | English key | 要求 |
| --- | --- | --- | --- |
| 它是什么 | `**它是什么**` | `**What It Is**` | 一句话定位，不写营销话术 |
| 解决什么问题 | `**解决什么问题**` | `**Problem**` | 说清那个问题在此项目之前怎么被处理，为什么不够 |
| 核心机制 | `**核心机制**` | `**Mechanism**` | 机制层面讲清，不是功能罗列 |
| 优秀之处 | `**优秀之处**` | `**Why It Is Good**` | 好在哪，为什么值得学 |
| 局限 | `**局限**` | `**Limitations**` | 它做不到什么，代价是什么 |
| 相关设计 | `**相关设计**` | `**Related Designs**` | 双链到 `design/` 下的设计页 |

**字数**：中文正文不少于 **500 字**（低于此值报 warn）。

**双语**：中文必填，**英文可选**；写了英文则仍按结构同构校验。

### 4.3 设计页 `type: design`

用于记录**可脱离具体项目独立成立的机制、模式或取舍**。

| 段 | 中文键 | English key | 要求 |
| --- | --- | --- | --- |
| 问题 | `**问题**` | `**Problem**` | 它要消除的那个具体困难 |
| 约束 | `**约束**` | `**Constraints**` | 使朴素解法不可行的现实限制 |
| 方案 | `**方案**` | `**Solution**` | 机制本身，不依赖任何具体实现 |
| 权衡 | `**权衡**` | `**Tradeoffs**` | 付出了什么代价换取什么收益 |
| 适用边界 | `**适用边界**` | `**Scope**` | 什么时候该用，什么时候不该用 |
| 实现案例 | `**实现案例**` | `**Implementations**` | 双链到 `proj/` 下的项目页 |

**双语**：中英均强制，且结构同构。

**专属 frontmatter 字段**：

```yaml
type: design
reusable: true                              # 是否可脱离原项目独立描述
implemented_by: [proj/vllm, proj/sglang]    # 实现它的项目页 ID
depends_on: [design/paged-kv-cache]         # 依赖的其他设计页 ID
```

`reusable: true` 而 `implemented_by` 只有 1 条时报 warn——**一个设计只有在被 2 个及以上项目实现时，才说明它真的可复用**。

> 缺少骨架段落现在只报 **info**，不阻塞构建。用更合适的组织方式写清楚，比凑齐段落重要。
> 唯一保留 warn 的是：`project` 页中文正文少于 500 字。

### 4.4 设计可复用性的判据

把设计从原项目里拆出来之后：

- **能**在不引用该项目任何专有名词的前提下单独描述 → 它是可复用的设计，值得单独成页
- **不能** → 它只是那个项目的实现细节，应留在项目页里

---

## 5. 公式（LaTeX 是存储格式）

- 行内：`$f(\xi)$`；块级：独立成行的 `$$ ... $$`。
- **永远存 LaTeX 源码**，不存图片、不存 MathML。
- 公式只在中文节写一次；英文节用 `见式 (1)` / `see the relation above` 引用，防止两份漂移。
- 代码块内的 `$` 不参与解析，可安全书写。
- 花括号必须配对；`\begin{x}` 与 `\end{x}` 必须成对且同名。
- 渲染期为 KaTeX 优先；KaTeX 不支持的宏自动回退 MathJax，并在 `site/_build-report.html` 列出。

---

## 6. 双链与术语覆盖（「所有词都有页面」）

- 写法：`[[页面ID]]`、`[[页面ID|显示文本]]`、`[[页面ID#锚点]]`。
- 行内代码 `` `[[示例]]` `` 与代码块内的双链**不**算链接（可安全用作语法说明）。
- 双链目标必须存在，或登记在术语白名单的**待建清单**中（`link/broken` 为 error）。
- 白名单术语若在正文出现却未加双链 → `term/unlinked`（warn）。
- 白名单术语若尚无页面 → `term/no-page`（warn）。

**新增术语的完整流程**：

1. 在 `content/_meta/terms-whitelist.md` 的「已登记术语」表格里加一行。
2. 在正文首次出现处写 `[[术语]]`。
3. 若还没有页面，加入「待建清单」，或运行 `kb stub "术语"`。

---

## 7. 目录与分类（双架构，正交）

| 维度 | 回答的问题 | 基数 | 配置位置 |
| --- | --- | --- | --- |
| **目录** physical | 这个文件放在哪 | 唯一 | `kb.config.json` 的 `dirs` |
| **分类** logical | 还能从哪找到它 | 可多个 | `kb.config.json` 的 `categories` |

- 分类树形如 `math`、`math/analysis`、`cs/information-retrieval`，**每一级前缀**都必须在 `categories` 中登记（`category/unknown` 为 error）。
- 目录首级必须是 `dirs` 中登记的分域（`category/dir-unknown` 为 error）。
- **旧规则「目录首级 = 分类首级」已废除**：资料的性质（项目/设计/基础）与它的主题（内存/调度/检索）本来就不必一致（见 DESIGN-EXTRACTION.md §8.3）。
- 每个目录建议有 `_category.md`，其 `type` 必须是 `category`。

```
kb cat list                       # 分类树 + 每个分类的页面数
kb cat add <path> --label <名>    # 登记分类（父分类必须已登记）
kb cat remove <path> [--force]    # 注销分类（仍被引用时拒绝）
```

### 7.1 一切枚举都可注册、可注销

`type` / `status` / `origin` / 骨架 / 分类**全部**登记在 `kb.config.json`，代码里不写死。
新增一种页面类型只需改配置，不改任何 `.mjs`。

```json
"model": {
  "types": {
    "term":     { "label": "词条",           "skeleton": "term" },
    "project":  { "label": "项目介绍",       "skeleton": "project" },
    "design":   { "label": "设计与优秀实现", "skeleton": "design" },
    "category": { "label": "分类说明",       "skeleton": null },
    "index":    { "label": "索引",           "skeleton": null },
    "note":     { "label": "笔记",           "skeleton": null }
  },
  "statuses": ["draft", "stable", "deprecated"],
  "origins":  ["textbook", "extracted", "hybrid"]
},
"skeletons": {
  "design": { "label": "设计六段", "required": [["问题","Problem"], ["约束","Constraints"], ["方案","Solution"], ["权衡","Tradeoffs"], ["适用边界","Scope"], ["实现案例","Implementations"]] }
}
```

骨架与类型**解耦**：类型只通过 `skeleton` 字段声明用哪一套骨架。新增一套骨架不需要改代码。

### 7.2 注销语义（不允许静默注销）

| 操作 | 无页面引用 | 仍有页面引用 |
| --- | --- | --- |
| `kb model remove <type>` | 直接通过 | **拒绝**；`--force` 后页面保留，`schema` 报 **error** |
| `kb model remove --status/--origin` | 直接通过 | **拒绝**；`--force` 后报 **error** |
| `kb cat remove <path>` | 直接通过 | **拒绝**；`--force` 后降级为 **warn**，并记入 `retired.categories` |

**为什么类型与分类的 `--force` 级别不同**：被注销的类型让页面**失去归属**（它到底算什么页面已无答案）；
被注销的分类只让页面**少一个检索维度**（它还有目录归属、还有其它分类）。故前者 error，后者 warn。

`--force` 不是绕过校验，而是把后果**显性化**：条目从注册表移除，页面保留，校验器立刻报出它们，
直到页面被迁移或删除。注销这一步永远不会「悄悄成功」。

### 7.3 注册表的命令入口

```
kb model list                        # 类型/状态/来源/骨架 + 使用量 + 未登记条目
kb model add edge --label 边界案例 --skeleton design
kb model usage design                # 哪些页面用了这个类型
kb model remove edge [--force]
```

> 这些命令属于「程序侧」。AI 不应直接改模型定义 —— 那属于 schema 演化，应由人确认。

---

## 7.4 IT 设计基础层（`content/basis/`）

`content/basis/` 存放**不依赖任何具体项目**的通用设计知识，是 `kb extract` 判断「什么算新」的参照系。

| 项 | 约定 |
| --- | --- |
| 类型 | 一律 `type: design`，与 `design/` 同构 |
| 来源 | `origin: textbook`（也可 `hybrid`：通用设计 + 项目新证据） |
| 归类 | `basis/` 目录下的页面自动被视为基线，无论 `origin` 写了什么 |
| 判据 | `isBaselineDoc()`：`origin ∈ {textbook, hybrid}` **或** 目录首级为 `basis` |
| 初始分类 | `software-design` / `architecture` / `planning` / `collaboration` / `testing`（可按需扩充，分类可注册） |

**为什么与 `design/` 不分家**：二者结构完全同构（问题/约束/方案/权衡/适用边界/实现案例），
区别只在来源。分成两个 type 会让骨架校验器维护两套规则，无收益（DESIGN-EXTRACTION.md §3.1）。

**当前基线**（截至 2026-11-16）：

| 页面 | 约束域 | 与 AI 层的连接 |
| --- | --- | --- |
| `basis/virtual-memory-paging` | 存储 | `design/paged-kv-cache` 是它在显存上的迁移 |
| `basis/caching-and-locality` | 性能 | 与分页共享换出机制，服务「太慢」而非「放不下」 |
| `basis/iterative-processing` | 计算模型 | 时间维度切分；队列是空间维度切分 |
| `basis/producer-consumer-queueing` | 并发结构 | `design/continuous-batching` 的队列—延迟映射 |
| `basis/observability-and-metrics` | 运维 | 度量前四类结构失效的入口 |

> 基线**不存在收敛**。软件设计空间随约束变化而开放，本层只应该越来越厚。

---

## 8. HTTP 写入接口

启动：`kb serve --port 7788`（仅监听 `127.0.0.1`）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查、后端列表、接口清单 |
| GET | `/api/stats` | 文档数、校验汇总、后端统计 |
| GET | `/api/search?q=&topK=&routes=` | 四路融合检索，返回每路名次与贡献 |
| GET | `/api/doc?id=` | 读取单页原始 Markdown |
| GET | `/api/tree` | 分类树与未分类页面 |
| GET | `/api/graph` | 双链关系图（nodes + edges） |
| GET | `/api/terms` | 白名单术语及落点状态 |
| GET | `/api/check` | 全库校验 |
| POST | `/api/check` | **校验尚未落盘的内容**（`{markdown, id?, dir?}`） |
| POST | `/api/doc` | 新建/覆盖页面（校验通过才落盘，原子写入；等价于 `kb write`） |
| POST | `/api/diff` | 预演差异（只读，等价于 `kb diff`） |
| GET | `/api/model` | 数据模型注册表（等价于 `kb model list`，只读） |
| GET | `/api/cat` | 分类注册表（等价于 `kb cat list`，只读） |
| POST | `/api/reindex` | 重建索引，无需重启 |

> 注册表接口**只读**：修改一律走 CLI。这一条是「UI 是 CLI 的视图」的直接体现 ——
> 接口若也能改模型，就会出现两条演化路径。

### 写入示例

```http
POST /api/doc
Content-Type: application/json

{
  "id": "math/中值定理",          // 可省略：从 frontmatter 的 id 或 titles.zh 推导
  "markdown": "---\nid: math/中值定理\n...",
  "overwrite": false               // 已存在时必须显式置 true
}
```

返回状态：

| 状态 | 含义 |
| --- | --- |
| 200 | 已写入并重建索引；`issues` 含非阻断级提示 |
| 400 | 缺少 `markdown`，或无法推导 ID，或 `id` 试图跳出 `content/` |
| 409 | 页面已存在且未传 `overwrite: true` |
| 422 | **内容未通过校验**；`issues` 给出错误清单，文件未落盘 |

AI 的推荐工作流：先用 `POST /api/check` 自查 → 修正 error → 再 `POST /api/doc`。

---

## 9. 检索查询语法

| 语法 | 含义 | 示例 |
| --- | --- | --- |
| 裸词 | 全通路召回 | `中值定理` |
| `"短语"` | 精确短语 | `"mean value theorem"` |
| `title:` `alias:` `tag:` `cat:` `type:` `status:` `lang:` `id:` | 字段限定（同时参与过滤与召回） | `tag:定理 status:stable` |
| `-词` / `NOT 词` | 排除 | `-status:draft` |
| `~词` | 模糊（编辑距离/子串） | `~罗尔定里` |
| `AND` `OR` `( )` | 布尔 | `(中值 OR 罗尔) 定理` |

未知字段（如 `titel:`）会被明确报错，而不是静默降级为普通文本。

---

## 10. 扩展现有能力

所有外部能力经 `src/contracts/types.mjs` 的六个契约暴露：

| 契约 | 必需成员 | 配置位置 |
| --- | --- | --- |
| `SearchBackend` | `name` `index(docs,ctx)` `search(query,ctx)` | `plugins.backends[]` |
| `Embedder` | `name` `dim` `embed(texts)` `fingerprint()` | `plugins.embedder` |
| `Ranker` | `name` `fuse(lists,opts)` | `plugins.ranker` |
| `Renderer` | `name` `render(ctx)` | `plugins.renderer` |
| `Validator` | `name` `check(kb)` | `plugins.validators[]` |

新增一个实现只需：

1. 在 `plugins/` 下放 `my-thing.mjs`，`export default { name, ... }`；
2. 在 `kb.config.json` 里改一个名字。

`index/search/remove` 之外不需要改动任何内核文件。
