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
