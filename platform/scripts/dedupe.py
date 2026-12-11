#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
去重工具 —— 资料列表

唯一标识符 = **链接**。链接相同即同一条资料。
归一化后判等，能识别：http/https、域名大小写、尾部斜杠、
arXiv 的 pdf/html/abs 变体与版本号、utm 等跟踪参数。

用法：
    python scripts/dedupe.py                    # 检查 资料列表/ 下全部 md
    python scripts/dedupe.py a.md b.md          # 只检查指定文件
    python scripts/dedupe.py --update           # 检查并把链接并入全局索引
"""
import sys, os, re, json, glob, argparse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LISTDIR = os.path.join(ROOT, "资料列表")
SEEN = os.path.join(ROOT, "state", "seen.json")
SIM_THRESHOLD = 0.6   # 名称相似度阈值；只提示，不阻塞

URL_RE = re.compile(r"^https?://\S+$")
TAG_RE = re.compile(r"^\[(草案|正式)\]\s*")
VALID_TAGS = ("草案", "正式")
CJK_RE = re.compile(r"[\u4e00-\u9fff]")
ARXIV_RE = re.compile(r"^https://arxiv\.org/abs/(\d{4}\.\d{4,5})(v\d+)?$")
TRACK_RE = re.compile(r"[?&](utm_[^=&]+|ref|fbclid|gclid)=[^&]*")


def norm(url: str) -> str:
    """归一化链接，让"看着一样"的链接判为相同。"""
    u = url.strip()

    # 1. 协议统一
    if u.lower().startswith("http://"):
        u = "https://" + u[7:]

    # 2. 域名小写（只动 host 部分，路径保持原样以免破坏大小写敏感地址）
    head, sep, rest = u.partition("://")
    if sep:
        host, _, tail = rest.partition("/")
        u = head.lower() + sep + host.lower() + ("/" + tail if tail else "")

    # 3. 去尾部斜杠
    u = u.rstrip("/")

    # 4. arXiv：pdf / html / abs 归一，版本号抹掉
    for prefix in ("https://arxiv.org/pdf/", "https://arxiv.org/html/"):
        if u.startswith(prefix):
            u = "https://arxiv.org/abs/" + u[len(prefix):]
            break
    if u.startswith("https://arxiv.org/abs/"):
        u = re.sub(r"\.pdf$", "", u)
        m = ARXIV_RE.match(u)
        if m:
            return "https://arxiv.org/abs/" + m.group(1)

    # 5. 去跟踪参数
    u = TRACK_RE.sub("", u)
    return u.casefold()   # 整串忽略大小写做键：GitHub 等站点路径大小写不敏感，宁可多抓不漏抓


_STOP = {"the", "a", "an", "of", "for", "and", "on", "in", "to", "with", "via", "using", "from", "is", "are"}
_PUNCT = re.compile(r"[\s\-_:：·—–、,，。.()（）\[\]【】\"'“”‘’/\\|]+")


def name_tokens(name: str) -> set:
    """名称 -> 词集合，用于相似度比较。"""
    low = name.casefold()
    toks = set()
    # 西文：按非字母数字切，去停用词与纯长度 1
    for t in _PUNCT.split(low):
        if not t or len(t) <= 1 or t in _STOP:
            continue
        if t.isdigit():
            continue
        toks.add(t)
    # 中文：把整串也作为一个粗粒度 token，提高中文名的召回
    cn = "".join(CJK_RE.findall(name))
    if len(cn) >= 2:
        toks.add(cn)
    return toks


def name_score(a: str, b: str) -> float:
    """名称相似度：词级 Jaccard，一方完全包含另一方时视为高相似。"""
    ta, tb = name_tokens(a), name_tokens(b)
    if not ta or not tb:
        return 0.0
    # 包含关系：只对"有效长度"够的名字生效，避免 SKILLOS / reACT 这类子串误判
    def solid(tokens):
        return [t for t in tokens
                if len(t) >= 4 or (len(t) >= 2 and CJK_RE.search(t))]

    sa, sb = solid(ta), solid(tb)
    na, nb = " ".join(sorted(sa)), " ".join(sorted(sb))
    if sa and sb:
        if na in nb or nb in na:
            return 1.0
    return len(ta & tb) / len(ta | tb)


def parse(path: str):
    """解析批次文件。条目 = 名称行 / 链接行 / 简述行，之间空行分隔。"""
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

        out.append({"name": line, "url": url, "desc": desc, "tag": tag,
                    "line": start, "file": os.path.relpath(path, ROOT)})
        i += 1
    return out


def load_seen():
    if os.path.exists(SEEN):
        with open(SEEN, encoding="utf-8") as f:
            return json.load(f)
    return {}


def save_seen(d):
    os.makedirs(os.path.dirname(SEEN), exist_ok=True)
    with open(SEEN, "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False, indent=2, sort_keys=True)


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

    ap = argparse.ArgumentParser()
    ap.add_argument("files", nargs="*")
    ap.add_argument("--update", action="store_true", help="把本次链接并入全局索引")
    ap.add_argument("--sim", type=float, default=SIM_THRESHOLD,
                    help=f"同名提示的相似度阈值（默认 {SIM_THRESHOLD}）")
    ap.add_argument("--no-sim", action="store_true", help="关闭同名提示")
    a = ap.parse_args()

    files = a.files or sorted(glob.glob(os.path.join(LISTDIR, "*.md")))
    if not files:
        print("未找到批次文件")
        return 0

    seen = load_seen()
    no_link, dups, sims, bad_tag = [], [], [], []
    first_seen = {}      # 归一化 url -> 首次出现的条目
    all_entries = []

    for p in files:
        for e in parse(p):
            if not e["url"]:
                no_link.append(e)
                continue
            e["key"] = norm(e["url"])
            all_entries.append(e)
            if e.get("tag") not in VALID_TAGS:
                bad_tag.append(e)
            if e["key"] in first_seen:
                dups.append({"entry": e, "first": first_seen[e["key"]]})
            else:
                first_seen[e["key"]] = seen.get(e["key"], e)
                prev = seen.get(e["key"])
                if prev and prev.get("file") and prev["file"] != e["file"]:
                    dups.append({"entry": e,
                                 "first": dict(prev, line="-", name=prev.get("name", e["key"]))})

    # 同名不同链：只提示，不影响退出码
    if not a.no_sim:
        for i in range(len(all_entries)):
            for j in range(i + 1, len(all_entries)):
                x, y = all_entries[i], all_entries[j]
                if x["key"] == y["key"]:
                    continue
                s = name_score(x["name"], y["name"])
                if s >= a.sim:
                    sims.append((s, x, y))
        sims.sort(key=lambda t: -t[0])

    print(f"检查 {len(files)} 个文件\n")

    if no_link:
        print(f"[!] 格式问题 · 缺少链接：{len(no_link)} 条")
        for e in no_link:
            print(f"    {e['file']}:{e['line']}  {e['name']}")
        print()

    if bad_tag:
        print(f"[!] 格式问题 · 简述缺少或标签不合法：{len(bad_tag)} 条")
        for e in bad_tag:
            got = e.get("tag") or "无标签"
            print(f"    {e['file']}:{e['line']}  {e['name']}  （{got}）")
        print()

    if dups:
        print(f"[!] 重复：{len(dups)} 条")
        for d in dups:
            f, e = d["first"], d["entry"]
            print(f"    {e['name']}")
            print(f"       位置  {e['file']}:{e['line']}")
            print(f"       已见  {f['name']}  @ {f['file']}:{f.get('line', '-')}")
            print(f"       链接  {e['key']}")
        print()

    if sims:
        # 按"这一对里较长的那个名字"归组，同一资料只报一行
        groups = {}
        for s, x, y in sims:
            head = x if len(x["name"]) >= len(y["name"]) else y
            groups.setdefault(head["key"], {"head": head, "score": s, "others": []})
            other = y if head is x else x
            lst = groups[head["key"]]["others"]
            if not any(o["key"] == other["key"] for o in lst):
                lst.append(other)
        print(f"[i] 疑似同名不同链：{len(groups)} 组（仅提示，不阻塞）")
        for g in groups.values():
            h = g["head"]
            print(f"    {g['score']:.2f}  {h['name']}")
            print(f"          {h['file']}:{h['line']}  {h['url']}")
            for o in g["others"]:
                print(f"          也可能 ==  {o['file']}:{o['line']}  {o['url']}  {o['name']}")
        print()

    total = len(all_entries)
    uniq = len(first_seen)
    print(f"合计 {total} 条 · 唯一 {uniq} 条 · 重复 {total - uniq} 条")
    if sims:
        print(f"另有疑似同名 {len(sims)} 对（不阻塞，请人工判断是否合并）")

    if a.update:
        for k, e in first_seen.items():
            seen.setdefault(k, {"name": e["name"], "file": e["file"]})
        save_seen(seen)
        print(f"已并入全局索引，累计 {len(seen)} 条")

    return 1 if (dups or no_link or bad_tag) else 0


if __name__ == "__main__":
    sys.exit(main())
