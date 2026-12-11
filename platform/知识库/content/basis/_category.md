---
id: basis/_category
type: category
titles: { zh: IT 设计基础, en: IT Foundations }
categories: []
tags: [目录]
lang: [zh, en]
status: stable
updated: 2026-11-16
summary: 通用设计基线。判断「项目带来的什么是新的」所依据的参照系。
lead: 本目录存放不依赖任何具体项目的 IT 设计知识：这些机制在教科书、工程实践与标准里早已成立，与某个 AI 项目是否采用无关。它的作用不是陈列知识，而是充当判据——当你要判断某个项目提出的「新设计」是否真的新，必须先看这里有没有等价物。
---

## 中文

**定位**：本目录是**设计基线**。它不是知识陈列，而是判据：在把一个项目提出的设计称为「新」之前，必须先确认这里没有等价物。

**来源**：页面一律 `type: design`，靠 `origin` 区分：

| origin | 含义 | 典型来源 |
| --- | --- | --- |
| `textbook` | 通用知识，不来自任何特定项目 | 教材、标准、经典论文 |
| `hybrid` | 通用设计 + 项目带来的新证据 | 原本是通用机制，因某项目而被重新验证或扩展 |
| `extracted` | 从具体 AI 项目提取 | AI 工程实践 |

同一结构（问题 / 约束 / 方案 / 权衡 / 适用边界 / 实现案例）适用于三者，故不另开 type：
分成两个 type 会让骨架校验器维护两套规则，无收益。

**为什么基线必须先行**：提取流水线（`kb extract`）要回答「这个设计库里有没有」。若库里只有 AI 项目、没有 IT 通用设计，那么几乎所有设计都会被判为「新的」，提取就退化成「把每个项目复述一遍」。

**基线不存在收敛**。软件设计空间是开放的：新硬件、新负载、新失败模式不断产生新约束，新约束产生新设计。本目录只应该越来越厚，不存在「整理完了」这个状态。

**这里的页面同时是判据**。`kb extract` 把 `origin: textbook` / `origin: hybrid` 的页面以及本目录下的页面视为「库外早已存在的通用知识」。基线越厚，对「什么算新」的判断越可靠。

**当前基线**：[[basis/virtual-memory-paging]]（内存间接寻址）、[[basis/caching-and-locality]]（缓存与局部性）、[[basis/iterative-processing]]（迭代与流式）、[[basis/producer-consumer-queueing]]（解耦与背压）、[[basis/observability-and-metrics]]（可观测性）。五者分别对应存储、性能、计算模型、并发结构与运维五个约束域。

## English

**Purpose**: This directory is the design baseline. Its role is not to display knowledge but to act as a criterion: before calling a design from a project novel, one must first check whether an equivalent already exists here.

**Origin**: Every page uses `type: design` and is distinguished by the `origin` field — `textbook` for general knowledge, `hybrid` for a general design reinforced by project evidence, and `extracted` for designs taken from a specific project. The structure is identical across the three, so no separate type is introduced.

**Why the baseline comes first**: The extraction pipeline asks whether the library already contains an equivalent. Without a general IT layer, almost every design would be judged novel, and extraction would degrade into restating each project.

**There is no convergence**: the space of software designs is open. New hardware, new workloads, and new failure modes keep producing new constraints, and new constraints produce new designs. This directory should only grow.

**Current baseline**: [[basis/virtual-memory-paging]], [[basis/caching-and-locality]], [[basis/iterative-processing]], [[basis/producer-consumer-queueing]], and [[basis/observability-and-metrics]] cover storage, performance, computation model, concurrency structure, and operations respectively.

**Pages here are criteria, not just content**: `kb extract` treats pages with `origin: textbook` or `origin: hybrid`, as well as every page under this directory, as pre-existing general knowledge. The thicker the baseline, the more reliable the judgement of what is genuinely new.
