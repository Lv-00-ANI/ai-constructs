# 插件化设计

> 数据源、提取器、过滤器、渲染器都做成插件。主干只负责编排，新增能力不改主干。

## 1 插件类型

| 类型 | 职责 | 例子 |
|---|---|---|
| source | 产出 source 记录 | GitHub、OpenAlex、启发式线索 |
| extractor | 从 source 产出 construct | 论文全文、仓库源码、规范文档 |
| filter | 判定 construct 是否保留 | 范围过滤、去重、同构判定 |
| renderer | 从 registry 产出视图 | 构造页、来源页、站点、索引 |

## 2 目录

```
plugins/
├─ sources/
│  ├─ github/          manifest.json + 实现
│  ├─ openalex/
│  └─ heuristic/
├─ extractors/
│  ├─ paper/
│  ├─ repo/
│  └─ spec/
├─ filters/
│  ├─ scope/
│  ├─ dedupe/
│  └─ isomorphic/
└─ renderers/
   ├─ construct-page/
   ├─ source-page/
   └─ site/
```

每个插件一个目录，至少包含 `manifest.json`：

```json
{
  "name": "github",
  "kind": "source",
  "version": "0.1.0",
  "entry": "index.mjs",
  "config_schema": {},
  "inputs": [],
  "outputs": ["source"]
}
```

## 3 约定

1. **系统化仓库采集只看 GitHub**：GitHub 是唯一主动枚举的仓库来源；GitLab、Gitee、自建等通过启发式线索进入，不主动遍历。前期不做多平台枚举。
2. **启发式暂不扩词**：H 池当前只做线索发现，不做关键词扩展；后续会更新，扩词目前只发生在论文侧的系统化采集。
3. **论文侧扩词**：关键词池、翻阅深度、时间窗由论文采集插件负责。
4. **来源不限**：启发式线索可以直接成为构造来源；来源类型由插件声明，不写死在主干。
5. **主干只编排**：按 manifest 的 stage 排序执行，插件失败不影响其他插件。

## 4 新增一个数据源

1. 在 `plugins/sources/<name>/` 写 manifest 与实现；
2. 输出统一 source 结构；
3. 在配置里启用；
4. 不需要改 `pipeline/` 主干代码。


## 5 当前与后续

**现在启用（v0）**

| 插件 | 类型 | 说明 |
|---|---|---|
| `openalex` | source | 论文系统化采集，关键词与翻阅深度可配 |
| `github` | source | 仓库系统化采集，唯一主动枚举的代码托管平台 |
| `heuristic` | source | agent 自由检索与人工线索，不扩词 |
| `paper` | extractor | 读全文抽构造 |
| `repo` | extractor | 读 docs 与源码抽构造 |
| `scope` | filter | 黑盒替换测试与排除清单 |

**后续候选（成熟一个加一个，不改主干）**

GitLab、Gitee、Hugging Face、npm、PyPI、MCP Registry、OpenReview、ar5iv 之外的 PDF 源、社区平台（HN、Reddit、Product Hunt）等。

## 6 为什么先少后多

数据源多，维护成本高。先把三个主通道跑通，验证 schema、去重、提取质量；新来源以插件形式加入，只需实现 manifest 与统一输出，主干与页面不动。等某个来源的收益被验证，再投入维护。
