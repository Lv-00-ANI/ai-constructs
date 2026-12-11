#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
check —— 全集校验。只报告，不改文件。

设计依据：docs/12-自动化流程设计.md 4.5

四项：
  format_errors   格式问题（缺链接 / 标签非法 / 简述为空）
  duplicates      链接重复
  unreachable     链接不可达（需联网，可关闭）
  similar_names   名称疑似重复

复用 dedupe.py 与 checklinks.py，不重复实现算法。
"""
import os, sys

if __name__ == "__main__":
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LISTDIR = os.path.join(ROOT, "资料列表")


def _mods():
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import dedupe, checklinks
    return dedupe, checklinks


def check(scope: str = "all", verify_links: bool = False, only: str = "") -> dict:
    """scope: all | current_batch；verify_links=True 时联网校验可达性（慢）"""
    d, cl = _mods()

    if only:
        files = [os.path.join(LISTDIR, only)] if os.path.exists(os.path.join(LISTDIR, only)) else []
    else:
        files = sorted(os.path.join(LISTDIR, f) for f in os.listdir(LISTDIR)
                       if f.endswith(".md")) if os.path.isdir(LISTDIR) else []

    entries = []
    for p in files:
        for e in d.parse(p):
            e["key"] = d.norm(e["url"]) if e["url"] else ""
            entries.append(e)

    format_errors, duplicates, similar, unreachable = [], [], [], []

    for e in entries:
        if not e["url"]:
            format_errors.append({"file": e["file"], "line": e["line"],
                                  "name": e["name"], "reason": "缺少链接"})
        elif e.get("tag") not in d.VALID_TAGS:
            format_errors.append({"file": e["file"], "line": e["line"],
                                  "name": e["name"], "reason": "简述缺少或标签非法"})
        elif not (e.get("desc") or "").strip():
            format_errors.append({"file": e["file"], "line": e["line"],
                                  "name": e["name"], "reason": "简述为空"})

    first = {}
    for e in entries:
        if not e["key"]:
            continue
        if e["key"] in first:
            f = first[e["key"]]
            duplicates.append({"url": e["key"],
                               "file": e["file"], "line": e["line"], "name": e["name"],
                               "first_file": f["file"], "first_line": f["line"],
                               "first_name": f["name"]})
        else:
            first[e["key"]] = e

    keys = list(first.values())
    for i in range(len(keys)):
        for j in range(i + 1, len(keys)):
            s = d.name_score(keys[i]["name"], keys[j]["name"])
            if s >= getattr(d, "SIM_THRESHOLD", 0.6):
                similar.append({"score": round(s, 2),
                                "a": {"name": keys[i]["name"], "file": keys[i]["file"],
                                      "line": keys[i]["line"]},
                                "b": {"name": keys[j]["name"], "file": keys[j]["file"],
                                      "line": keys[j]["line"]}})

    if verify_links:
        for e in entries:
            if not e["url"]:
                continue
            r = cl.fetch(e["url"], timeout=12)
            st = r.get("status")
            if st is None or st >= 400:
                unreachable.append({
                    "name": e["name"], "url": e["url"],
                    "file": e["file"], "line": e["line"],
                    "detail": r.get("err") if st is None else f"HTTP {st}",
                })

    similar.sort(key=lambda x: -x["score"])
    ok = not (format_errors or duplicates or unreachable)
    return {
        "ok": ok,
        "scope": scope,
        "files": [os.path.basename(f) for f in files],
        "entries": len(entries),
        "format_errors": format_errors,
        "duplicates": duplicates,
        "unreachable": unreachable,
        "similar_names": similar,
    }


if __name__ == "__main__":
    import argparse, json
    ap = argparse.ArgumentParser()
    ap.add_argument("--scope", default="all")
    ap.add_argument("--links", action="store_true", help="联网校验可达性")
    ap.add_argument("--only", default="")
    a = ap.parse_args()
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    res = check(a.scope, a.links, a.only)
    print(json.dumps(res, ensure_ascii=False, indent=2))
    sys.exit(0 if res["ok"] else 1)
