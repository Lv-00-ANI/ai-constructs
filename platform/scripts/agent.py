#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
agent —— 采集 agent loop

把 search / fetch / read_index / append / check 暴露给模型，
由模型自己决定搜什么、读什么、写什么。

流程（docs/12 第 7 章）：
    [程序] create_batch  → 绑定写目标
    [AI]   plan → search → fetch → append（循环）
    [程序] 收尾：写日志 + 全集校验

用法：
    python scripts/agent.py --topic "Agent 记忆" --model deepseek-v4.1-flash
    python scripts/agent.py --topic "..." --max-steps 25 --max-writes 30
"""
import os, sys, json, argparse, datetime

if __name__ == "__main__":
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import batch, search, fetchmod, append as appendmod, readindex, checker, llm

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROMPT = os.path.join(ROOT, "prompts", "collect.md")

# ---------------- 工具定义（暴露给模型） ----------------

TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "search",
            "description": "搜索资料。结果会带 flag 标注：seen=已采过请跳过，similar:xxx=疑似同名需你自己判断。",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "搜索关键词，英文效果更好"},
                    "source": {"type": "string", "enum": ["auto", "arxiv", "github", "awesome"],
                               "description": "auto=arxiv+github 同时搜"},
                    "limit": {"type": "integer", "description": "返回条数，默认 12"},
                },
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "fetch",
            "description": "读取资料原文。写简述前必须先调用本工具。读不到就必须写（待补充）。",
            "parameters": {
                "type": "object",
                "properties": {
                    "url": {"type": "string"},
                    "mode": {"type": "string", "enum": ["meta", "text"],
                             "description": "meta=标题+摘要（够用）；text=正文片段"},
                },
                "required": ["url"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "append",
            "description": "写入条目（唯一写入口）。desc 必须以 [草案] 开头。被 rejected 的条目不要重试。",
            "parameters": {
                "type": "object",
                "properties": {
                    "entries": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "name": {"type": "string"},
                                "url": {"type": "string"},
                                "desc": {"type": "string", "description": "必须以 [草案] 或 [正式] 开头"},
                            },
                            "required": ["name", "url", "desc"],
                        },
                    }
                },
                "required": ["entries"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_index",
            "description": "查看已采内容，用于确认某条是否已收录。不必全读。",
            "parameters": {
                "type": "object",
                "properties": {
                    "offset": {"type": "integer"},
                    "limit": {"type": "integer"},
                    "fields": {"type": "array", "items": {"type": "string"}},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "finish",
            "description": "结束本次采集。认为已采够或无法继续时调用。",
            "parameters": {
                "type": "object",
                "properties": {
                    "reason": {"type": "string", "description": "结束原因"},
                },
                "required": ["reason"],
            },
        },
    },
]

# 单次工具返回给模型的最大字符数，防止上下文爆炸
CAP = {"search": 14000, "fetch": 4000, "append": 3000, "read_index": 6000}


def _truncate(obj, cap):
    s = json.dumps(obj, ensure_ascii=False)
    if len(s) <= cap:
        return s
    return s[:cap] + f'... [已截断，原长 {len(s)}]'


class Runner:
    def __init__(self, model, topic):
        self.model = model
        self.topic = topic
        self.stats = {
            "search_returned": 0,
            "skipped_seen": 0,
            "skipped_similar": 0,
            "dropped_irrelevant": 0,
            "fetch_failed": 0,
            "written": 0,
            "rejected": 0,
            "warnings": 0,
        }
        self.queries = []
        self.errors = []
        self.fetched = set()
        self.done = False
        self.done_reason = ""

    def dispatch(self, name, args):
        if name == "search":
            q = args.get("query", "")
            src = args.get("source", "auto")
            lim = int(args.get("limit", 12))
            r = search.search(q, src, lim)
            self.stats["search_returned"] += r["total"]
            for x in r["results"]:
                if x["flag"] == "seen":
                    self.stats["skipped_seen"] += 1
            self.queries.append({"q": q, "source": src, "returned": r["total"]})
            self.errors.extend(r.get("errors", []))
            return r

        if name == "fetch":
            url = args.get("url", "")
            mode = args.get("mode", "meta")
            r = fetchmod.fetch(url, mode)
            if r["ok"]:
                self.fetched.add(url)
            else:
                self.stats["fetch_failed"] += 1
            return r

        if name == "append":
            ents = args.get("entries") or []
            kept = []
            for e in ents:
                url = (e.get("url") or "").strip()
                # 规则 2：没 fetch 成功过，简述必须是（待补充）
                desc = e.get("desc", "")
                if url not in self.fetched and "（待补充）" not in desc and "(待补充)" not in desc:
                    self.stats["fetch_failed"] += 1
                    continue
                kept.append(e)
            r = appendmod.append(kept, check_links=False)
            self.stats["written"] += r["written"]
            self.stats["rejected"] += len(r["rejected"])
            self.stats["warnings"] += (len(r["warnings"].get("unreachable", []))
                                       + len(r["warnings"].get("similar_names", [])))
            return r

        if name == "read_index":
            return readindex.read_index(
                int(args.get("offset", 0)),
                int(args.get("limit", 50)),
                args.get("fields") or ["name", "url"],
            )

        if name == "finish":
            self.done = True
            self.done_reason = args.get("reason", "")
            return {"ok": True, "message": "已结束。程序将收尾。"}

        return {"error": f"未知工具 {name}"}


def build_system_prompt(topic: str, budget: dict = None) -> str:
    rules = ""
    if os.path.exists(PROMPT):
        with open(PROMPT, encoding="utf-8") as f:
            rules = f.read()

    budget = budget or {}
    steps = budget.get("max_steps")
    writes = budget.get("max_writes")
    ctx = budget.get("context_window")
    cap_note = "、".join(f"{k} {v} 字" for k, v in CAP.items())

    budget_block = f"""
## 本次额度（这是你的预算，请自己分配）

| 项 | 值 |
|---|---|
| 最多可调用工具的轮数 | {steps if steps else "未限制"} 轮 |
| 期望写入条数 | 约 {writes if writes else "不限"} 条 |
| 模型上下文窗口 | {ctx if ctx else "未知"} tokens |
| 单次工具返回上限 | {cap_note} |

**请按额度自己规划**，不要等到额度耗尽才动手写。

一个健康的时间分配大致是：

```
前 30% ：规划查询 + 搜索
中 40% ：fetch 读原文 + 判断
后 30% ：写简述 + append 提交
```

> 探索得再好，没有写进文件就是零产出。
"""

    return f"""{rules}

---

# 本次任务

主题：**{topic}**

{budget_block}

你现在开始采集。步骤：

1. 先规划 3–8 条 query（不同表述、不同后端）
2. 每条 query 调 search
3. 对**看起来相关**的结果调 fetch 读原文
4. 基于原文写 [草案] 简述
5. 批量调 append 写入（一次 5–15 条）
6. 觉得采够了就调 finish

**注意**：
- 搜索结果里 flag=seen 的不要管
- 看不相关的结果直接忽略，不要为凑数而采
- 没 fetch 成功的不能写简述（会被程序丢弃）
- 这是数据来源池，宁少勿滥
"""


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

    ap = argparse.ArgumentParser()
    ap.add_argument("--topic", required=True)
    ap.add_argument("--model", default=os.environ.get("D1API_MODEL", llm.DEFAULT_MODEL))
    ap.add_argument("--max-steps", type=int, default=40,
                    help="轮数预算，会告知模型但不硬切")
    ap.add_argument("--max-writes", type=int, default=20,
                    help="期望写入条数，告知模型但不硬切")
    ap.add_argument("--context-window", type=int, default=0,
                    help="模型上下文窗口 tokens，告知模型用")
    ap.add_argument("--hard-stop", type=int, default=120,
                    help="绝对保险步数，防止死循环（远高于预算，正常不会触发）")
    a = ap.parse_args()

    if not llm.model_allowed(a.model):
        print(f"[!] 模型 {a.model} 属禁止使用的昂贵模型")
        return 2

    # [程序] 建批次
    b = batch.create_batch(a.model, a.topic)
    print(f"[程序] 批次：{b['rel']}")
    if b["warning"]:
        print(f"[程序] {b['warning']}")

    runner = Runner(a.model, a.topic)
    budget = {"max_steps": a.max_steps, "max_writes": a.max_writes,
              "context_window": a.context_window}
    msgs = [
        {"role": "system", "content": build_system_prompt(a.topic, budget)},
        {"role": "user", "content": f"请开始采集主题「{a.topic}」的资料。"},
    ]

    for step in range(1, a.hard_stop + 1):
        try:
            m = llm.chat(msgs, model=a.model, tools=TOOLS)
        except Exception as e:
            print(f"[!] 模型调用失败：{e}")
            break

        content = (m.get("content") or "").strip()
        calls = m.get("tool_calls") or []

        if content:
            print(f"[AI] {content[:400]}")

        # 每轮通报进度，让模型自己判断还剩多少额度
        pct = int(step / a.max_steps * 100) if a.max_steps else 0
        if content:
            print(f"[程序] 进度 {step}/{a.max_steps} 轮（{pct}%）· 已写 {runner.stats['written']} 条")

        if not calls:
            msgs.append({"role": "assistant", "content": content})
            if runner.done:
                break
            hint = (f"请继续。当前进度 {step}/{a.max_steps} 轮，已写入 "
                    f"{runner.stats['written']} 条。要么调工具采集，要么调 finish 结束。")
            msgs.append({"role": "user", "content": hint})
            continue

        msgs.append({"role": "assistant", "content": content or None, "tool_calls": calls})

        for tc in calls:
            fn = tc["function"]["name"]
            try:
                args = json.loads(tc["function"].get("arguments") or "{}")
            except Exception:
                args = {}
            print(f"[AI] -> {fn}({json.dumps(args, ensure_ascii=False)[:160]})")
            res = runner.dispatch(fn, args)
            msgs.append({
                "role": "tool",
                "tool_call_id": tc.get("id", ""),
                "content": _truncate(res, CAP.get(fn, 6000)),
            })

        if runner.done:
            break

    # [程序] 收尾
    res = checker.check("all", verify_links=False)
    entries = readindex.read_index(limit=-1, only=os.path.basename(b["rel"]))
    ts = datetime.datetime.now().astimezone()

    # [程序] 收尾
    res = checker.check("all", verify_links=False)
    entries = readindex.read_index(limit=-1, only=os.path.basename(b["rel"]))
    ts = datetime.datetime.now().astimezone()

    # AI 没采纳的结果 = 搜索所得 - 已见跳过 - 已采 - 被拒
    accounted = (runner.stats["skipped_seen"] + runner.stats["skipped_similar"]
                 + runner.stats["fetch_failed"] + entries["total"]
                 + runner.stats["rejected"])
    unadopted = max(0, runner.stats["search_returned"] - accounted)
    runner.stats["dropped_irrelevant"] = unadopted
    runner.stats["note"] = "dropped_irrelevant 由程序按差额回填，含 AI 未采纳与重复计数"

    record = {
        "batch_file": b["rel"].replace(os.sep, "/"),
        "topic": a.topic,
        "model": a.model,
        "started_at": "",
        "finished_at": ts.isoformat(timespec="seconds"),
        "queries": runner.queries,
        "stats": dict(runner.stats, written=entries["total"],
                      self_consistent=batch.verify_stats(
                          dict(runner.stats, written=entries["total"]))["ok"]),
        "errors": runner.errors[:20],
        "check": {
            "format_errors": len(res["format_errors"]),
            "unreachable": len(res["unreachable"]),
            "duplicates": len(res["duplicates"]),
        },
    }
    batch.append_log(record)

    print()
    print("=" * 60)
    print(f"批次    ：{b['rel']}")
    print(f"条目    ：{entries['total']}")
    print(f"查询    ：{len(runner.queries)} 条")
    print(f"统计    ：{json.dumps(runner.stats, ensure_ascii=False)}")
    print(f"自洽    ：{batch.verify_stats(dict(runner.stats, written=entries['total']))}")
    print(f"校验    ：格式 {len(res['format_errors'])} / 重复 {len(res['duplicates'])} "
          f"/ 同名 {len(res['similar_names'])}")
    if res["format_errors"]:
        for x in res["format_errors"][:10]:
            print(f"  [格式] {x['file']}:{x['line']} {x['name']} — {x['reason']}")
    if res["duplicates"]:
        for x in res["duplicates"][:10]:
            print(f"  [重复] {x['name']} @ {x['file']}:{x['line']}")
    print("=" * 60)
    return 0


if __name__ == "__main__":
    sys.exit(main() or 0)
