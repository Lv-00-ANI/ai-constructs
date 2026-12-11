# AI 时代非模型层资料库

> 收集 AI 时代**除模型本体之外**的论文、开源项目与规范资料。
>
> 状态：**找资料阶段**（流程已实现并通过端到端验证，尚未正式开始采集）

---

## 两个组成部分

```
① 找资料   → AI 用工具搜索，写入分批文件
② 处理资料 → 后续阶段，暂不启动
```

**当前只做 ①。**

---

## 核心文档

| 文档 | 内容 |
|---|---|
| [docs/12-自动化流程设计.md](docs/12-自动化流程设计.md) | **★ 自动化流程完整规格**（含搜索工具封装、工具契约、提示词规范、错误处理） |
| [docs/09-资料列表示例格式.md](docs/09-资料列表示例格式.md) | **★ 条目格式规范（名称 / 链接 / [标签]简述）** |
| [docs/10-去重机制.md](docs/10-去重机制.md) | **★ 去重：唯一标识符是链接** |
| [docs/11-链接校验.md](docs/11-链接校验.md) | **★ 链接校验：只读不写** |
| [docs/00-边界与收录标准.md](docs/00-边界与收录标准.md) | 收什么不收什么（仅做粗筛） |
| [docs/08-决策记录.md](docs/08-决策记录.md) | D-001 采集与研究分离 |
| [docs/06-讨论记录.md](docs/06-讨论记录.md) | 完整讨论归档与教训 |

### 早期设计（已后置，仅备查）

[01 框架演进史](docs/01-框架演进史.md) ｜ [02 知识组织模型](docs/02-知识组织模型.md) ｜ [03 检索与采集方法](docs/03-检索与采集方法.md) ｜ [04 执行路线图](docs/04-执行路线图.md) ｜ [05 待决问题](docs/05-待决问题.md) ｜ [07 调研日志](docs/07-调研日志.md) ｜ [framework.md](framework.md)

---

## 目录约定

```
资料列表/      采集产物（每批一个 md）
scripts/       校验工具（只读，不改文件）
docs/          设计与决策文档
含密数据/      密钥与服务器信息（不入版本控制）
state/         链接全局唯一性索引 + 采集日志
```

> `含密数据/` 内含 API 密钥与服务器凭据，已配 `.gitignore`，**禁止提交与外发**。

---

## 关键约束（速查）

| 约束 | 内容 |
|---|---|
| **唯一标识符** | 链接（归一化后判等） |
| **唯一性粒度** | **链接级全局唯一**，跨批次也是 |
| **唯一写入口** | 每次任务只写一个批次文件（由程序创建，AI 只追加） |
| **AI 权限** | 只能查资料、写条目；建文件/改文件/删文件一律不行 |
| **简述标签** | 每条都必须带 `[草案]` 或 `[正式]` |
| **采集期简述** | 一律 `[草案]`，读不到原文就写 `（待补充）`，不许猜 |
| **写入前阻塞** | 链接重复、格式错误 → 拒绝写入 |
| **写入后报告** | 链接不可达、名称疑似重复 → 报告不阻塞 |

---

## 脚本

**采集流程（程序侧）**

| 文件 | 职责 |
|---|---|
| `scripts/models.py` | 模型名 → 文件名安全 slug |
| `scripts/batch.py` | 创建批次、写文件头、绑定写目标、采集日志 |
| `scripts/search.py` | 统一搜索门面 + arXiv/GitHub 后端 + 已见标注 |
| `scripts/fetchmod.py` | 读取原文（arXiv API / GitHub API / HTML 兜底） |
| `scripts/append.py` | 唯一写入口：前置校验 → 写入 → 更新索引 → 后置校验 |
| `scripts/readindex.py` | 读已采内容（可分段，不必读全） |
| `scripts/checker.py` | 全集校验：格式 / 重复 / 可达性 / 同名 |
| `scripts/collect.py` | **程序侧 CLI：new / status / finish** |
| `scripts/llm.py` | OpenAI 兼容 API 客户端（禁贵模型） |
| `scripts/agent.py` | **AI 采集 agent loop：function calling 驱动** |

**提示词**：[prompts/collect.md](prompts/collect.md)

**校验工具（只报告，不改文件）**

```
python scripts/dedupe.py --update    # 链接去重 + 标签校验 + 同名提示
python scripts/checklinks.py         # 链接可达性 + 标题核对
```

**跑一次采集（AI 自主）**

```bash
export D1API_KEY="sk-..."          # 从 含密数据/API配置.md 取
export D1API_BASE="https://d1api.xin/v1"

python scripts/agent.py --topic "Agent 记忆" --max-steps 20 --max-writes 10
```

程序建批次 → AI 自己 search/fetch/append → 程序收尾写日志 + 校验。

**手动分步（调试用）**

```
python scripts/collect.py new --topic "Agent 记忆"
python scripts/collect.py status
python scripts/collect.py finish --returned 87 --skipped-seen 31 --dropped 18 --rejected 2
```

**自测**

```
python scripts/search.py "agent memory" --source arxiv --limit 5
python scripts/fetchmod.py https://arxiv.org/abs/2310.08560
python scripts/readindex.py --limit 10
python scripts/checker.py
```

---

## 批次

文件放 `资料列表/`，命名 **`批次-YYYYMMDD-HHMM-<模型名>.md`**（主题写在文件头）。

| 批次 | 内容 | 状态 |
|---|---|---|
| `批次-20261017-0000-sample.md` | 试采样张（格式校验） | 样张 |
