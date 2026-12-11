# 目录规则

> 继承上一代知识库 `DESIGN.md` 卷三 III-7「存储与目录」。目录不是平的，按内容种类分根，根下再分域。

## 1 总树

```
content/
  theories/        构造（设计单元）
    basis/         通用构造，跨领域
    K-0001/        类文件夹（本身是一个构造文档）
      index.md
      C-0001.md
    C-0100.md      没有类的构造
  facts/           证据单元（来源、引文、claim/record）
  terms/           术语页
  projects/        项目容器 + functions/
  _meta/           机器数据，不入文档集
index/             检索索引（派生，可删可重建）
site/              静态站点（派生）
```

## 2 根的规则

- **唯一内容根是 `content/`**；
- 根下的一级目录也是标签（`theories`、`facts`、`terms`、`projects`），不是硬编码；
- 标签树决定所有目录，见 `docs/09-tag-directory.md`；
- `index/`、`site/` 是派生目录，不参与页面寻址；
- `_meta/` 放机器数据，不进入文档集。

## 3 构造的位置

| 情况 | 路径 |
|---|---|
| 有类 | `content/theories/<类ID>/<构造ID>.md` |
| 无类 | `content/theories/<构造ID>.md` |
| 通用构造 | `content/theories/basis/<构造ID>.md` |

## 4 类

- 类是一个文件夹，位于 `content/theories/` 下，**不是根**；
- 文件夹名 = 类 ID（`K-xxxx`）；
- 文件夹本身被视为一个构造文档，页面文件固定为 `index.md`；
- 该类的所有构造都在这个文件夹里；
- 类不嵌套：类文件夹内只放 `index.md` 与构造文件。

## 5 来源

```
content/facts/<来源ID>.md
```

来源是证据单元，与构造分属不同根。构造引用来源用 `S-xxxx` 链接。

## 6 项目容器

```
content/projects/<项目ID>/
  index.md
  functions/
```

仓库、产品等作为项目容器；仓库源码的机制拆成构造，放 `theories/`，项目页只保留容器与实现关系。

## 7 页面 ID

- 普通页面：相对 `content/` 的路径去掉 `.md`；
- 类页：ID 取父文件夹名（如 `K-0001`），`index.md` 是唯一例外；
- 文件名用 ID，中文名放 frontmatter 的 `name`。

## 8 深度与移动

- `theories/` 下最多两层：类文件夹 + 构造文件；
- `facts/`、`terms/` 平铺；
- 构造换类 = 移动文件 + 改 frontmatter 的 `class`；
- 移动不改构造 ID。

## 9 与旧库的对应

| 旧库 | 本项目 |
|---|---|
| `content/theories/` 设计单元 | 构造页 |
| `content/facts/` 证据单元 | 来源页与引文 |
| `content/terms/` 术语页 | 术语页 |
| `content/projects/` 项目容器 | 仓库容器 |
| `index/`、`site/` | 派生索引与站点 |
