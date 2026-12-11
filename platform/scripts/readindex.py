#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
read_index —— 读已采内容，AI 不必须读全

设计依据：docs/12-自动化流程设计.md 4.3

可写文件 = 可阅文件，同一份数据。
提供 offset / limit / fields / tag 四个收敛手段，避免每轮读全量。
"""
import os, sys, re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LISTDIR = os.path.join(ROOT, "资料列表")

URL_RE = re.compile(r"^https?://\S+$")
TAG_RE = re.compile(r"^\[(草案|正式)\]\s*")


def _parse(path: str) -> list:
    with open(path, encoding="utf-8") as f:
        lines = [l.rstrip("\n") for l in f]
    out, i = [], 0
    while i < len(lines):
        line = lines[i].strip()
        if (not line) or line.startswith("#") or line.startswith(">"):
            i += 1
            continue
        url, desc, tag = None, "", ""
        start = i + 1
        if i + 1 < len(lines) and URL_RE.match(lines[i + 1].strip()):
            url = lines[i + 1].strip()
            if i + 2 < len(lines) and lines[i + 2].strip():
                raw = lines[i + 2].strip()
                m = TAG_RE.match(raw)
                if m:
                    tag = m.group(1)
                    desc = raw[m.end():].strip()
                else:
                    desc = raw
                i += 1
            i += 1
        if url:
            out.append({"name": line, "url": url, "desc": desc, "tag": tag,
                        "line": start, "file": os.path.relpath(path, ROOT)})
        i += 1
    return out


def _batches(only: str = "") -> list:
    if not os.path.isdir(LISTDIR):
        return []
    files = sorted(os.path.join(LISTDIR, f) for f in os.listdir(LISTDIR)
                   if f.endswith(".md"))
    if only:
        files = [f for f in files if os.path.basename(f) == os.path.basename(only)]
    return files


def read_index(offset: int = 0, limit: int = 50,
               fields: list = None, tag: str = "", only: str = "") -> dict:
    """
    offset: 起始位置（从 0 计）
    limit:  最多返回条数，-1 表示全部
    fields: 想要返回的字段，默认 ["name","url"]
    tag:    按简述标签筛选，"" 表示不筛
    only:   只读某个批次文件（文件名即可）
    """
    fields = fields or ["name", "url"]
    entries = []
    for p in _batches(only):
        entries.extend(_parse(p))
        if only:
            break

    if tag:
        entries = [e for e in entries if e["tag"] == tag]

    total = len(entries)
    offset = max(0, int(offset))
    sliced = entries[offset:] if limit is None or int(limit) < 0 else entries[offset:offset + int(limit)]

    out = []
    for e in sliced:
        item = {}
        for f in fields:
            if f in e:
                item[f] = e[f]
        out.append(item)

    return {"entries": out, "total": total, "offset": offset,
            "returned": len(out)}


if __name__ == "__main__":
    import argparse, json
    ap = argparse.ArgumentParser()
    ap.add_argument("--offset", type=int, default=0)
    ap.add_argument("--limit", type=int, default=50)
    ap.add_argument("--fields", default="name,url")
    ap.add_argument("--tag", default="")
    ap.add_argument("--only", default="")
    a = ap.parse_args()
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    print(json.dumps(read_index(a.offset, a.limit, a.fields.split(","), a.tag, a.only),
                     ensure_ascii=False, indent=2))
