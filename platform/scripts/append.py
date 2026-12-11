#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
append —— 唯一写入口。AI 只能写条目，不能指定文件。

设计依据：docs/12-自动化流程设计.md 4.4 与 5.7

前置校验（拒绝写入，不进文件）：
  链接非空且为 http(s) / 名称非空 / 简述标签合法 / 链接全局唯一 / 本次提交内无重复

后置校验（已写入，只报告）：
  链接可达性 / 名称疑似重复

索引 state/seen.json 在写入成功后自动更新，AI 不负责。
"""
import os, sys, json, datetime

if __name__ == "__main__":
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SEEN = os.path.join(ROOT, "state", "seen.json")
TAG_RE = re.compile(r"^\[(草案|正式)\]\s*")
VALID_TAGS = ("草案", "正式")
URL_RE = re.compile(r"^https?://\S+$")


def _dedupe():
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import dedupe
    return dedupe


def load_seen() -> dict:
    if os.path.exists(SEEN):
        try:
            with open(SEEN, encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            return {}
    return {}


def save_seen(d: dict) -> None:
    os.makedirs(os.path.dirname(SEEN), exist_ok=True)
    tmp = SEEN + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False, indent=2, sort_keys=True)
    os.replace(tmp, SEEN)


def _binding():
    try:
        import batch
        return batch.current_batch()
    except Exception:
        return None


def _precheck(entry: dict, seen: dict, submitted: dict) -> str:
    """返回拒绝原因；空串表示通过。"""
    d = _dedupe()
    name = (entry.get("name") or "").strip()
    url = (entry.get("url") or "").strip()
    desc = (entry.get("desc") or "").strip()

    if not name:
        return "缺少名称"
    if not url:
        return "缺少链接"
    if not URL_RE.match(url):
        return "非 http(s) 链接"
    m = TAG_RE.match(desc)
    if not m or m.group(1) not in VALID_TAGS:
        return "简述标签非法（必须以 [草案] 或 [正式] 开头）"
    if not desc[m.end():].strip():
        return "简述为空"

    key = d.norm(url)
    if key in submitted:
        return "本批次提交内重复"
    if key in seen:
        prev = seen[key]
        loc = prev.get("file", "?")
        return f"链接已存在于 {loc}"
    return ""


def append(entries: list, check_links: bool = True) -> dict:
    """
    唯一写入口。目标文件由程序绑定，AI 无法指定。
    """
    rel = _binding()
    if not rel:
        return {
            "written": 0,
            "rejected": [{"url": e.get("url", ""), "name": e.get("name", ""),
                          "reason": "no batch file bound"} for e in entries],
            "warnings": {"unreachable": [], "similar_names": []},
            "error": "no batch file bound",
        }

    path = os.path.join(ROOT, rel)
    if not os.path.exists(path):
        return {"written": 0, "rejected": [], "warnings": {"unreachable": [], "similar_names": []},
                "error": f"bound batch file missing: {rel}"}

    d = _dedupe()
    seen = load_seen()
    submitted = {}
    rejected, ok = [], []

    for e in entries:
        reason = _precheck(e, seen, submitted)
        if reason:
            rejected.append({"url": (e.get("url") or "").strip(),
                             "name": (e.get("name") or "").strip(),
                             "reason": reason})
            continue
        ok.append(e)
        submitted[d.norm(e["url"].strip())] = e

    # ---- 写入（原子追加）----
    block_lines = []
    for e in ok:
        name = e["name"].strip()
        url = e["url"].strip()
        desc = e["desc"].strip()
        block_lines += [name, url, desc, ""]
    if block_lines:
        # 保证与前一条之间有且仅有一个空行
        with open(path, "r", encoding="utf-8") as f:
            cur = f.read()
        if cur and not cur.endswith("\n"):
            cur += "\n"
        if not cur.endswith("\n\n"):
            cur += "\n"
        with open(path, "w", encoding="utf-8") as f:
            f.write(cur + "\n".join(block_lines))

    # ---- 更新索引（程序负责，AI 不参与）----
    ts = datetime.datetime.now().astimezone().isoformat(timespec="seconds")
    for e in ok:
        key = d.norm(e["url"].strip())
        seen.setdefault(key, {
            "name": e["name"].strip(),
            "file": rel,
            "added_at": ts,
        })
    if ok:
        save_seen(seen)

    # ---- 后置校验（只报告）----
    warnings = {"unreachable": [], "similar_names": []}
    if check_links:
        try:
            import checklinks
            for e in ok:
                r = checklinks.fetch(e["url"].strip(), timeout=10)
                st = r.get("status")
                if st is None:
                    warnings["unreachable"].append(
                        {"name": e["name"].strip(), "url": e["url"].strip(),
                         "detail": str(r.get("err", "不可达"))})
                elif st >= 400:
                    warnings["unreachable"].append(
                        {"name": e["name"].strip(), "url": e["url"].strip(),
                         "detail": f"HTTP {st}"})
        except Exception as ex:
            warnings["unreachable"].append({"name": "", "url": "", "detail": f"校验跳过: {ex}"})

    # 名称相似（与已写入的其他条目）
    for e in ok:
        for k, v in seen.items():
            if v.get("name") == e["name"].strip():
                continue
            s = d.name_score(e["name"], v.get("name", ""))
            if s >= 0.6:
                warnings["similar_names"].append(
                    {"name": e["name"].strip(), "conflict": v.get("name", ""), "score": round(s, 2)})

    return {
        "written": len(ok),
        "rejected": rejected,
        "warnings": warnings,
    }


if __name__ == "__main__":
    # 供命令行快速自测
    if len(sys.argv) > 1 and sys.argv[1] == "--bound":
        print(_binding())
