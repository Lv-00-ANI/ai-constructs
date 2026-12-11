# 标签与目录的对应规则

> 标签是树，目录由标签路径生成；目录名用英文。构造与类的实际落点由标签决定。

## 1 标签树

标签有层级，父标签下可以有更细的子标签：

```
memory
memory/compression
memory/retrieval
orchestration
orchestration/topology
orchestration/delegation
```

标签登记在 `content/_meta/tags.json`：

```json
{
  "id": "memory/compression",
  "label": "记忆/压缩",
  "parent": "memory",
  "dir": "compression"
}
```

- `id`：英文路径，小写，用 `/` 分隔，全局唯一；
- `label`：中文显示名；
- `parent`：由 `id` 推导，显式写出便于校验；
- `dir`：目录名，默认等于 `id` 末段，可覆盖。

## 2 目录路径

标签 `id` 的路径就是目录路径：

```
content/theories/memory/compression/C-0001.md
```

## 3 构造的落点

- frontmatter 有 `placement`，值是一个标签 id；
- **物理位置只由 `placement` 决定**；
- 其余 `tags` 只参与检索，不影响目录；
- 没有 `placement` 的构造放 `content/theories/_unplaced/`。

## 4 类的落点

- 类也有 `placement` 标签；
- 类文件夹建在该标签对应的目录下，文件夹名是类 ID：

```
content/theories/orchestration/topology/K-0001/
  index.md
  C-0002.md
  C-0003.md
```

- 有类的构造放在类文件夹里，不再单独按自己的 `placement` 落点；
- 类的 `placement` 决定类文件夹的位置。

## 5 规则

1. 标签必须先登记，未登记的标签不得使用；
2. 子标签目录建在父标签目录下；
3. 目录名只用英文；
4. 删除仍有成员的标签必须迁移，不能静默删；
5. 改标签 id 等于移动目录，需要迁移记录；
6. 同一标签下可以有多个类文件夹与散落构造。

## 6 种类根也是标签

种类根不是硬编码的目录，而是**标签树的顶层标签**：

```json
[
  { "id": "theories", "label": "构造", "parent": null, "dir": "theories" },
  { "id": "facts", "label": "证据", "parent": null, "dir": "facts" },
  { "id": "terms", "label": "术语", "parent": null, "dir": "terms" },
  { "id": "projects", "label": "项目", "parent": null, "dir": "projects" }
]
```

- 一切目录来自标签树，包括顶层；
- 顶层标签下可以有子标签，子标签下还可以有子标签；
- 目录 = 从 `content/` 开始的标签路径；
- 新增顶层种类 = 登记一个标签，不改代码。

```
content/
  theories/                顶层标签 theories
    memory/                子标签 memory
      compression/         子标签 memory/compression
        C-0001.md
  facts/                   顶层标签 facts
  terms/
  projects/
```
