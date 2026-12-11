# 实现状态（2026-12-12）

## 1 完成项

| 任务 | 状态 | 证据 |
|---|---|---|
| 来源元数据回填 | 完成 | `data/registry/sources.json`：2,182 条，1,992 条有 URL，190 条 `metadata_missing` |
| 标签树与落点 | 完成 | `content/_meta/tags.json` 22 个标签；4,669 条全部有 `placement`，无 `_unplaced` |
| CLI 基础设施 | 完成 | `validate / dedupe / checklinks / render / index / report / snapshot / enrich / tag / stats / append` |
| 页面落地 | 完成 | 构造页 4,669、来源页 2,182、类页 3，共 6,854 个文件；无 `undefined.md` |
| 验证与提交 | 完成 | 见下 |

## 2 命令输出

```
validate   constructs=4669 sources=2182 errors=0
dedupe     sources=2182 duplicates=0
checklinks checked=200 ok=200 warn=0 fail=0
render     constructs=4669 sources=2182 files=6854
index      entries=4669 placements=12
snapshot   2026-12-12 constructs=4669 sources=2182
```

## 3 落点分布

| 标签 | 条数 |
|---|---|
| theories/misc | 849 |
| theories/memory | 727 |
| theories/orchestration | 524 |
| theories/permission | 469 |
| theories/protocol | 432 |
| theories/context | 392 |
| theories/tooling | 339 |
| theories/runtime | 306 |
| theories/state | 239 |
| theories/evolution | 188 |
| theories/skill | 135 |
| theories/evaluation | 69 |

## 4 类页

按名称聚类建了 3 个类，仅作渲染能力验证：

| 类 | 名称 | 成员 |
|---|---|---|
| K-0001 | 技能库 | 15 |
| K-0002 | 工具注册 | 7 |
| K-0003 | 上下文压缩 | 4 |

类页成员列表由 registry 生成，成员构造已移入类目录。

## 5 未完成项与原因

| 项 | 原因 |
|---|---|
| 190 条来源无 URL | 原始语料无链接，标 `metadata_missing`，非编造 |
| 849 条落 `theories/misc` | 关键词规则覆盖不足，占 18.2%，需人工或模型二次归类 |
| 正文八节仅摘要/机制/证据有内容 | 其余标“待补”，需逐篇写作，非脚本能生成 |
| 类只有 3 个 | 类字段并非必需；其余构造未做同构聚类 |
| checklinks 只跑 200 条 | 全量 2,182 条网络耗时，先验证通道 |
| 仓库增量更新 | 设计已列待办，v0 未实现 |

## 6 手工页

无。所有页面由 `pipeline/cli.mjs render` 生成，未手写。

## 7 复现

```
node pipeline/cli.mjs bootstrap
node pipeline/cli.mjs enrich
node pipeline/cli.mjs tag
node pipeline/cli.mjs render
node pipeline/cli.mjs validate
node pipeline/cli.mjs index
node pipeline/cli.mjs report
node pipeline/cli.mjs snapshot
node pipeline/cli.mjs dedupe
node pipeline/cli.mjs checklinks --limit 200
```

## 8 剩余风险

- 标签分配依赖关键词，`misc` 偏高；后续需模型分类。
- 元数据级 1,663 条无 quote，不能作矩阵锚点。
- 类页与同构合并尚未做实质判定，当前 3 个类只是渲染验证。
- 页面正文大面积“待补”，当前仓库是骨架，不是成稿。
- checklinks 对重定向与 404 软页只做状态码判断。
