# 构造卡 schema

## 两个实体

- **来源 source**：论文、仓库、规范。字段见 `schemas/source.schema.json`。
- **构造 construct**：来源中提出的机制。字段见 `schemas/construct.schema.json`。

一个来源可以有多个构造；构造通过 `source_id` 关联来源。

## 关键字段

| 字段 | 含义 |
|---|---|
| id | 构造唯一标识，入库后不变 |
| source_id | 来源标识 |
| name | 构造名，尽量用原文命名 |
| kind | 理论 / 设计 / 标准 / 实现 |
| state | 实现 / 自述 / 未实现 |
| one_line | 它替系统决定了什么，一句话 |
| quote | 原文逐字片段 |
| locator | 章节、页码或文件行号 |
| evidence | fulltext / metadata |
| community | 机制族群，可多值 |
| sources | 合并后保留的多个来源 |

## 证据分级

- `fulltext`：读过全文或源码，有段落级引文；
- `metadata`：仅标题/摘要，只能作索引，不能作矩阵锚点。
