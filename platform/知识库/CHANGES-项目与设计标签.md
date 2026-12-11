# 知识库改造记录 · project / design 标签体系

> 记录日期：2026-11-16 ｜ 对应需求：初始主要标签为「项目介绍」与「设计与优秀实现」

---

## 1. 做了什么

| 改动 | 文件 |
|---|---|
| `type` 枚举扩展 | `src/validators/schema.mjs` |
| design 专属字段校验 | `src/validators/schema.mjs` |
| 双语按 type 分级 | `src/validators/bilingual.mjs` |
| `term/unlinked` 长页放宽 | `src/validators/term-coverage.mjs` |
| 新增骨架校验器 | `src/validators/skeleton.mjs` |
| 注册 skeleton 为内置 | `src/cli/context.mjs` |
| 分类树重建 | `kb.config.json` |
| 新建两类目录说明页 | `content/proj/_category.md`、`content/design/_category.md` |

## 2. type 枚举

```
term     词条（原有）
project  项目介绍  ← 新增
design   设计与优秀实现  ← 新增
category 目录说明页
index    索引页
note     笔记
```

## 3. 骨架校验

新建 `skeleton` 校验器，按 `type` 检查必需段落。

| type | 必需段落（中 / 英） |
|---|---|
| `term` | 定义 / 关键性质 / 形式化表述 / 关联 / 文献 |
| `project` | 它是什么 / 解决什么问题 / 核心机制 / 优秀之处 / 局限 / 相关设计 |
| `design` | 问题 / 约束 / 方案 / 权衡 / 适用边界 / 实现案例 |

此外：`project` 页中文正文少于 **500 字** 报 warn。

## 4. 双语分级

| type | 中文 | 英文 |
|---|---|---|
| `term` / `design` | 强制 | 强制，结构同构 |
| `project` | 强制 | **可选**，有则仍校验同构 |

篇幅失衡阈值：普通页 6:1，项目页放宽到 20:1。

## 5. 术语链接放宽

原规则：白名单术语出现在正文却未加双链 → warn。

**与「每页长度不设上限」冲突**：一篇两万字的项目介绍会提到几十个术语，逐一提链会让正文不可读。

新规则：

```
正文汉字数 > 5000       → 跳过 term/unlinked 检查（双链存在性仍由 links 校验）
未链接数 ≤ 5            → 不报
未链接数 > 5 且占比 > 30% → warn
```

## 6. 分类树

```
proj/                项目介绍 / Projects
proj/inference/      推理与服务 / Inference & Serving
proj/agents/         智能体 / Agents
proj/retrieval/      检索与上下文 / Retrieval & Context
design/              设计与优秀实现 / Designs
design/memory/       内存与缓存 / Memory & Cache
design/scheduling/   调度 / Scheduling
math/  cs/           原有分类保留
```

> 目录首级必须与分类首级一致（现有 `category/dir-mismatch` 规则的约束）。
> 因此 `content/proj/` 与 `content/design/` 是新的顶层目录，不挂在 `cs/` 下。

## 7. design 页的专属字段

```yaml
type: design
reusable: true                        # 是否可脱离原项目独立描述
implemented_by: [proj/vllm, proj/sglang]   # 实现它的项目
depends_on: [design/paged-kv-cache]        # 依赖的其他设计
```

`reusable: true` 但 `implemented_by` 只有 1 条 → warn。

> 一个设计只有在被 **2 个及以上**项目实现时，才说明它真的可复用。

## 8. 压测结果

新建 2 个项目页 + 2 个设计页 + 2 个目录页，验证结果：

| 检查项 | 结果 |
|---|---|
| `kb check` | **0 错误**，2 警告（项目页无英文，符合预期） |
| 骨架校验器 | ✅ 故意缺段的探针页被正确拦截 |
| 500 字下限 | ✅ 20 字的探针页被判 warn |
| 双语分级 | ✅ 项目页仅中文只报 warn，设计页缺英文报 error |
| `kb build` | ✅ 1.05s 完成 |
| `kb search` | ✅ 「KV缓存复用」命中设计页与两个项目页 |

## 9. 待办

- [ ] 更新 `CONTRACT.md` 第 4 章，补充 project / design 骨架（现在只有 term）
- [ ] 把 `资料列表` 中的条目逐步转写为项目页
- [ ] `implemented_by` 为空的 design 页需要补实现案例
