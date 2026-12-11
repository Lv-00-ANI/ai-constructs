# Agent Constructs · 智能体构造库

汇总 AI 架构层面的**构造**，不收模型本体，也不收以业务结果为主的应用。当前聚焦 agent / harness / 多代理集群，后续扩展到 AI 系统架构的其他部分。

## 每天产出

1. 采集：论文（OpenAlex）与仓库（GitHub）候选；
2. 分诊：判断是否为可指名的构造；
3. 提取：读全文/源码，抽出机制卡（含逐字引文与定位）；
4. 过滤：剔除模型内部、检索算法、基准、垂直应用；
5. 合并：同名与同构合并，保留多来源；
6. 发布：更新 `data/registry.jsonl` 与当日快照。

项目设计见 [docs/PROJECT-DESIGN.md](docs/PROJECT-DESIGN.md)。

## 目录

- `docs/` 方法、边界、schema、流水线、复核协议
- `schemas/` 机器可校验的字段定义
- `pipeline/` 采集、归一、分诊、提取、过滤、发布
- `data/` 来源、构造、统一登记表与每日快照
- `site/` 网站与文档库构建
- `platform/` 早期平台原型（参考，不参与构建）

## 构造卡

一条构造至少包含：来源、名称、类型、状态、一句话定义、逐字引文、定位。字段定义见 `schemas/construct.schema.json`。

## 贡献

欢迎 PR。请先读 `CONTRIBUTING.md`。所有条目必须可回溯到公开来源，不接受无引文的断言。

## 许可

- 代码：MIT
- 数据与文档：CC BY 4.0
