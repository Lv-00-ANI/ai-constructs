---
id: design/_category
type: category
titles: { zh: 设计与优秀实现, en: Designs }
categories: []
tags: [目录]
lang: [zh, en]
status: stable
updated: 2026-11-16
summary: 可脱离具体项目独立成立的优秀设计。每个设计一个页面，供复用。
---

## 中文

**定位**：本目录存放**设计**页。与项目页的区别是：设计页描述的是**脱离任何具体项目仍然成立**的机制、模式或取舍。一个设计被 N 个项目实现，就只有一个设计页和 N 个项目页。

**可复用性的判据**：把设计从原项目里拆出来之后，能否在不引用该项目任何专有名词的前提下单独描述清楚？

- 能 → 它是可复用的设计，值得单独成页
- 不能 → 它只是那个项目的实现细节，应留在项目页里

**骨架**（校验器 `skeleton` 强制）：

| 段 | 要求 |
| --- | --- |
| **问题** | 它要消除的那个具体困难 |
| **约束** | 使得朴素解法不可行的现实限制 |
| **方案** | 机制本身，不依赖任何具体实现 |
| **权衡** | 付出了什么代价换取什么收益 |
| **适用边界** | 什么时候该用，什么时候不该用 |
| **实现案例** | 双链到 `proj/` 下的项目页 |

**frontmatter 专属字段**：

| 字段 | 含义 |
| --- | --- |
| `reusable` | 是否可脱离原项目独立描述 |
| `implemented_by` | 实现该设计的项目页 ID 列表 |
| `depends_on` | 依赖的其他设计页 ID 列表 |

**复用信号**：`implemented_by` 长度 ≥ 2，才说明这个设计真的被复用了。只有一个实现时，校验器会给出提示。

## English

**Purpose**: This directory holds design pages — mechanisms, patterns, and tradeoffs that stand on their own, independent of any specific project.

**Reusability test**: Can the design be described without naming anything proprietary to the project it came from? If yes, it deserves its own page; if no, it is an implementation detail and belongs in the project page.

Two checks apply:
- Name the mechanism without referencing the origin project's module names.
- State the tradeoff in terms that hold for any implementation.

**Skeleton**: Problem / Constraints / Solution / Tradeoffs / Scope / Implementations.

**Frontmatter fields specific to this type**:

| Field | Meaning |
| --- | --- |
| `reusable` | Whether the design can be described independently of its origin project |
| `implemented_by` | Project page IDs that realise this design |
| `depends_on` | Other design page IDs this one builds on |

**Reuse signal**: Two or more entries in `implemented_by` indicate that the design is genuinely reused. With a single implementation the validator raises a hint.
