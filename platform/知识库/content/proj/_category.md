---
id: proj/_category
type: category
titles: { zh: 项目介绍, en: Projects }
categories: []
tags: [目录]
lang: [zh, en]
status: stable
updated: 2026-11-16
summary: 每个看过的项目的介绍页。一项目一页，不少于 500 字中文。
---

## 中文

**定位**：本目录存放**项目介绍**页。一个项目一个页面，用于记录这个项目是什么、解决什么问题、核心机制是什么、哪里做得好、边界在哪里。

**骨架**（校验器 `skeleton` 强制）：

| 段 | 要求 |
| --- | --- |
| **它是什么** | 一句话定位，不写营销话术 |
| **解决什么问题** | 说清那个问题在此项目之前是怎么被处理的，为什么不够 |
| **核心机制** | 机制层面讲清，不是功能罗列 |
| **优秀之处** | 好在哪，为什么值得学 |
| **局限** | 它做不到什么，代价是什么 |
| **相关设计** | 双链到 `design/` 下的设计页 |

**字数**：中文正文不少于 500 字（校验器报 warn）。

**与设计页的分工**：项目页讲「这个项目怎么做的」，设计页讲「这个设计本身，脱离任何项目成立」。同一个设计被多个项目实现时，设计页只有一个，项目页各写各的。

## English

**Purpose**: This directory holds project introduction pages, one per project.

**Skeleton**: What It Is / Problem / Mechanism / Why It Is Good / Limitations / Related Designs.

**Length**: The Chinese body should be at least 500 characters (the validator raises a warning below that).

**Division of labour**: A project page describes how one project works; a design page describes a design that stands on its own, independent of any project. When several projects implement the same design, there is one design page and several project pages.
