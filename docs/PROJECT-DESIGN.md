# ai-constructs · 项目设计

> 状态：v0.1（2026-12-12）
> 定位：每日更新的 AI 架构构造地形库。收构造，不收模型本体，不收以业务结果为主的应用。

---

## 1 问题与目标

AI 领域的公开信息以论文和仓库为主，但“一个系统实际可用的是什么”缺少统一登记：同一机制反复被重新命名，同一来源里的多个构造被压成一条，评测与应用混在一起。

本项目要产出一份**可回溯、可合并、可每日增量**的构造登记：

- 每个构造一页；
- 每个来源一页，只作引用锚点，并列出被哪些构造页引用；
- 登记表是唯一事实源，页面与站点都是派生视图。

## 2 范围

### 收录

- 理论：可证伪的机制主张；
- 设计：带接口形状的规范；
- 标准：协议、格式、语义约定；
- 实现：可核验的工程产物。

### 排除

1. 模型本体：权重、训练方法、损失、优化器、预训练数据；
2. 应用结果：以垂直业务效果为主、无复用机制的系统；
3. 纯评测：基准、数据集、评分协议本身（只收评测暴露出的架构机制）。

安全、权限、评测作为构造的**属性**记录，不单列范围。

### 时间窗

主语料 2025-01-01 起；更早的只作背景，除非被判定为关键基座。

## 3 核心概念

| 概念 | 定义 | 标识 |
|---|---|---|
| source | 论文、仓库、规范、博客 | S-xxxx |
| construct | 来源中提出的机制 | C-xxxx |
| pool | 来源进入系统的通道 | systematic / heuristic |
| evidence | 证据级别 | fulltext / metadata |
| community | 机制族群，可多值 | 见 §6 |
| weight | 人工权重 | 0 / 0.4 / 0.7 / 1.0 / 1.2 / 1.5 |

**一个来源可以有多个构造；来源与构造是独立实体。**

## 4 双池采集

### S 池：系统化

可复算、可审计。入口：

- OpenAlex 关键词扩展（按重要性定翻阅深度）；
- GitHub topic 枚举、star 阈值；
- 注册表与清单（MCP registry、awesome 列表、综述附录）；
- 引用网络（引文/被引扩展）。

每条查询写入 `state/queries.jsonl`：查询式、深度、命中数、新增数、时间。

### H 池：启发式

覆盖长尾与社区共识。入口：

- agent 自由检索（平台热帖、推荐、讨论）；
- 人工推荐的线索。

H 池只产出**线索**，必须经过 screen 与 extract，不能因“被推荐”直接成为构造。线索记录带 `recommendation_context`（谁推、为什么推、出处）。

### 汇合

两池产出同一 `source` 结构，只多一个 `pool` 数组。同一 URL 被两池命中时合并，保留两个标记，不重复登记。

## 5 流水线

```
intake → normalize → screen → extract → filter → merge → publish
```

| 阶段 | 输入 | 产出 | 门 |
|---|---|---|---|
| intake | 查询式、线索 | source 记录 | — |
| normalize | source | 去重后的 source | G0 去重与可达 |
| screen | source | 是否构造 + 证据 | G1 分诊 |
| extract | 全文/源码 | construct（一源多条） | — |
| filter | construct | 保留/剔除 | G2 范围 |
| merge | construct | canonical + 多来源 | G3 合并 |
| publish | registry | 页面、站点、报告 | G4 发布 |

### 各阶段要点

- **normalize**：URL 规范化、标题指纹、时间窗切分、来源类型判定。
- **screen**：判断“是否可指名构造”；同时抓摘要/README 作为证据。无证据的进补证队列。
- **extract**：论文读全文（arXiv HTML/ar5iv/PDF），仓库读 docs 与源码，不读 README 当机制证据。
- **filter**：模型内部、检索算法、基准、垂直应用剔除；规则写入 `docs/00-scope.md`。
- **merge**：同名跨源、同源过拆、同机制异名三类，均需引文支撑；判 merge 保留多来源。
- **publish**：registry 更新，生成页面与反链，跑站点构建。

## 6 机制族群

当前五类，可多标签：

1. 记忆与上下文
2. 运行时与执行
3. 编排与集群
4. 工具与协议
5. 演化与优化

评测与安全作为属性，不单列族群。

## 7 页面模型

### 构造页 `constructs/C-xxxx.md`

```yaml
---
id: C-0001
name: 名称
aliases: []
kind: 实现
state: 自述
community: [编排与集群]
sources: [S-0001, S-0042]
evidence: fulltext
weight: 1.0
first_seen: 2026-12-12
last_verified: 2026-12-12
---

一句话定义。

## 机制

（解读，必须能回溯到引文）

## 证据

> 原文引文
> —— S-0001, §3.2

## 相关

- [[C-0002]]
```

### 来源页 `sources/S-xxxx.md`

```yaml
---
id: S-0001
type: paper
title: ...
url: ...
pool: [systematic]
year: 2026
---

元数据与抓取状态。

## 被引用

- [[C-0001]] 名称
- [[C-0007]] 名称
```

来源页正文可以很薄，价值在反链。反链由构建脚本从 registry 计算，禁止手写。

## 8 仓库结构

```
ai-constructs/
├─ README.md
├─ CONTRIBUTING.md
├─ LICENSE
├─ docs/                    方法与契约
│  ├─ 00-scope.md
│  ├─ 01-schema.md
│  ├─ 02-pipeline.md
│  ├─ 03-review.md
│  ├─ PROJECT-DESIGN.md     本文
│  └─ methodology/          地形综述方法论
├─ schemas/                 JSON Schema
├─ pipeline/
│  ├─ intake/systematic/    关键词、topic、清单
│  ├─ intake/heuristic/     自由检索线索
│  ├─ normalize/
│  ├─ screen/
│  ├─ extract/
│  ├─ filter/
│  ├─ merge/
│  └─ publish/
├─ data/
│  ├─ sources/YYYY-MM-DD.jsonl
│  ├─ constructs/YYYY-MM-DD.jsonl
│  └─ registry/constructs.json
├─ constructs/              生成的构造页
├─ sources/                 生成的来源页
├─ reports/daily/           每日摘要
├─ state/                   queries、seen、游标
└─ site/                    站点与检索索引
```

## 9 站点与文档库双形态

- **文档库**：JSONL + SQLite FTS，字段可查询；
- **站点**：静态生成，复用 `platform/知识库` 的解析、检索与渲染插件（bm25、fts5、vector、rrf、graph）；
- 两者同源，站点只是 registry 的渲染结果。

检索维度：名称、族群、类型、状态、来源、年份、引用量。

## 10 治理

- **PR**：一条一事；CI 校验 schema、必填字段、链接可达、无密钥。
- **证据**：无引文不入库；否定断言附检索记录。
- **权重**：人工可加权/降权，权重不改变事实判定，只影响统计分量。
- **溯源**：每条构造记录首次提出的 agent/模型/会话，代理提出的构造进附录。
- **冲突**：同名不同物保持独立；同源多构造按“可独立替换”切分。

## 11 每日运行

1. 采集新增（两池）；
2. 分诊与提取；
3. 过滤与合并；
4. 更新 registry，生成页面与站点；
5. 写 `reports/daily/YYYY-MM-DD.md`；
6. 打 tag `YYYY-MM-DD`，推送。

服务器到位后由自托管 runner 执行；此前本地手动跑同一套脚本。

## 12 路线图

| 阶段 | 内容 |
|---|---|
| P0 | 仓库骨架、schema、页面生成脚本 |
| P1 | 双池 intake、screen/extract 脚本化 |
| P2 | 站点与检索索引 |
| P3 | 服务器 runner、每日定时 |
| P4 | 开放 PR 审核、构造合并仲裁 |

## 13 未决问题

- 合并判定的可复算标准（目前靠代理读引文，需人工复核）；
- 元数据级条目何时升级为全文证据；
- H 池线索的偏好与去偏；
- 多语言命名归一。


---

## 14 去重与链接（继承自上一代）

- 唯一标识 = 规范化后的链接；协议、尾斜杠、arXiv 变体、大小写全部归一。
- 两类重复：批内重复、历史重复（`state/seen.json`）。
- 同名不同链只提示，不自动合并。
- 链接校验只读：FAIL 阻塞、WARN 提示，绝不改写。

## 15 写入契约

- 数据都是纯文本，**允许直接编辑**：只要格式合法（schema 通过、ID 与路径一致），手改与 CLI 写等价。
- CLI 是**参考实现**，负责批量、可复算、可脚本化的写入；网页操作映射为 CLI 操作，不另造一套逻辑。
- 真正的门在**校验**：提交前跑 schema、必填字段、链接与重复检查；不通过则拒绝合并。
- 生成物（构造页、来源页、索引、站点）由 registry 派生，手改会在下次生成时被覆盖，这是预期行为；要改内容请改 registry 或对应页面源。

## 16 数据 → 视图铁律

- `data/registry/constructs.json` 是唯一事实源；
- 构造页、来源页、反链、目录、图表、站点全部由脚本生成；
- 禁止分别手写表格与正文。


---

## 17 构造页是专论

每个构造页按固定八节写作：摘要与介绍、问题与约束、构造架构与机制、原理分析、使用该构造的不完全列表、本构造引用的构造、附录、提取证据。跨构造引用一律双标注（文字 + 链接）。不评价、不比较。详见 `docs/05-construct-writing.md`。

## 18 插件化

数据源、提取器、过滤器、渲染器均为插件，主干只编排。系统化仓库采集只看 GitHub，其他仓库走启发式线索；启发式池暂不扩词，扩词只在论文侧。详见 `docs/06-plugins.md`。


---

## 19 构造与构造类

- **构造**：具体机制，八节专论；
- **构造类**：一组目的相同、接口位置相同、可互相替换但机制不同的构造，只做综述，不合并成员。

构造通过 `class` 指向所属类；引用可以指向构造或类。类页成员列表由 registry 生成。详见 `docs/07-construct-class.md`。
