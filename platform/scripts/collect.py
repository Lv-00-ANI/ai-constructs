#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
采集流程命令行入口 —— 程序侧

  python scripts/collect.py new --topic "主题" [--model deepseek-v4.1-flash]
      创建批次文件并绑定为唯一写目标

  python scripts/collect.py status
      查看当前绑定与批次概况

  python scripts/collect.py finish
      收尾：写采集日志 + 跑全集校验 + 输出报告

AI 侧不通过本脚本操作，AI 只能调 search / fetch / append / read_index / check。
本脚本只负责 AI 无权做的那部分：建文件、收尾、写日志。
"""
import os, sys, json, argparse, datetime

if __name__ == "__main__":
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import batch, append as appendmod, readindex, checker
import dedupe

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_MODEL = "deepseek-v4.1-flash"


def cmd_new(a):
    r = batch.create_batch(a.model, a.topic)
    print(f"批次已创建：{r['rel']}")
    print(f"文件名     ：{r['name']}")
    print(f"模型       ：{a.model}")
    print(f"主题       ：{a.topic}")
    if r["warning"]:
        print(f"[!] {r['warning']}")
    print()
    print("写目标已绑定。本批次内 append() 只能写入此文件。")


def cmd_status(a):
    rel = batch.current_batch()
    print(f"当前绑定：{rel or '（未绑定）'}")
    if not rel:
        return
    entries = readindex.read_index(limit=-1, fields=["name", "url", "tag", "desc"], only=rel)
    print(f"条目数  ：{entries['total']}")
    tags = {}
    for e in entries["entries"]:
        tags[e.get("tag", "")] = tags.get(e.get("tag", ""), 0) + 1
    if tags:
        print("标签分布：" + " / ".join(f"{k or '(无)'} {v}" for k, v in tags.items()))


def cmd_finish(a):
    rel = batch.current_batch()
    if not rel:
        print("未绑定批次，无法收尾")
        return 2

    res = checker.check("current_batch", verify_links=a.links, only=os.path.basename(rel))
    entries = readindex.read_index(limit=-1, only=os.path.basename(rel))

    record = {
        "batch_file": rel.replace(os.sep, "/"),
        "topic": a.topic or "",
        "model": a.model,
        "started_at": a.started or "",
        "finished_at": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
        "queries": [],
        "stats": {
            "search_returned": a.returned or 0,
            "skipped_seen": a.skipped_seen or 0,
            "skipped_similar": a.skipped_similar or 0,
            "dropped_irrelevant": a.dropped or 0,
            "fetch_failed": a.fetch_failed or 0,
            "written": entries["total"],
            "rejected": a.rejected or 0,
            "warnings": a.warnings or 0,
        },
        "errors": [],
        "check": {
            "format_errors": len(res["format_errors"]),
            "unreachable": len(res["unreachable"]),
            "duplicates": len(res["duplicates"]),
        },
    }
    stats_check = batch.verify_stats(record["stats"])
    record["stats"]["self_consistent"] = stats_check["ok"]
    batch.append_log(record)

    print(f"批次    ：{rel}")
    print(f"条目    ：{entries['total']}")
    print(f"校验    ：格式 {len(res['format_errors'])} / 重复 {len(res['duplicates'])} "
          f"/ 不可达 {len(res['unreachable'])} / 同名 {len(res['similar_names'])}")
    if res["format_errors"]:
        for x in res["format_errors"]:
            print(f"  [格式] {x['file']}:{x['line']} {x['name']} — {x['reason']}")
    if res["duplicates"]:
        for x in res["duplicates"]:
            print(f"  [重复] {x['file']}:{x['line']} 与 {x['first_file']}:{x['first_line']}")
    if res["unreachable"]:
        for x in res["unreachable"]:
            print(f"  [不可达] {x['name']} — {x['detail']}")
    if res["similar_names"]:
        for x in res["similar_names"][:5]:
            print(f"  [同名] {x['score']}  {x['a']['name']} / {x['b']['name']}")

    if a.returned and not stats_check["ok"]:
        print(f"[!] 日志不自洽：{stats_check['hint']}")

    print(f"日志已写入 {os.path.relpath(batch.LOG, ROOT)}")
    if a.unbind:
        batch.unbind()
        print("已解除绑定")
    return 0 if res["ok"] else 1


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    ap = argparse.ArgumentParser(description="采集流程程序侧入口")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("new", help="创建批次并绑定写目标")
    p.add_argument("--topic", required=True)
    p.add_argument("--model", default=DEFAULT_MODEL)
    p.set_defaults(func=cmd_new)

    p = sub.add_parser("status", help="查看当前绑定")
    p.set_defaults(func=cmd_status)

    p = sub.add_parser("finish", help="收尾：写日志 + 全集校验")
    p.add_argument("--topic", default="")
    p.add_argument("--model", default=DEFAULT_MODEL)
    p.add_argument("--started", default="")
    p.add_argument("--returned", type=int, default=0)
    p.add_argument("--skipped-seen", type=int, default=0)
    p.add_argument("--skipped-similar", type=int, default=0)
    p.add_argument("--dropped", type=int, default=0)
    p.add_argument("--fetch-failed", type=int, default=0)
    p.add_argument("--rejected", type=int, default=0)
    p.add_argument("--warnings", type=int, default=0)
    p.add_argument("--links", action="store_true", help="联网校验可达性（慢）")
    p.add_argument("--unbind", action="store_true", help="收尾后解除绑定")
    p.set_defaults(func=cmd_finish)

    a = ap.parse_args()
    sys.exit(a.func(a) or 0)


if __name__ == "__main__":
    main()
