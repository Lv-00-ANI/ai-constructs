#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
链接检查 —— 只读，绝不修改链接

设计立场：链接由采集时人工/模型找到并写入，**脚本不自动纠正**。
原因：自动改写会把一个错误链接换成另一个看似正确、实则错误的链接，
      而且事后无法追溯。所以这里只做"报", 不做"改"。

用法：
    python scripts/checklinks.py                 # 检查 资料列表/ 全部
    python scripts/checklinks.py a.md            # 只查指定文件
    python scripts/checklinks.py --local         # 只做本地格式校验（断网可用）

输出：
    [OK]     可达
    [WARN]   可达但可疑（重定向 / 落地页像 404 / 页面标题与条目名不符）
    [FAIL]   不可达 / 超时 / DNS 失败
    [SKIP]   非 http(s) 或本地模式跳过

退出码：有 FAIL -> 1，否则 0。WARN 不阻塞。
"""
import sys, os, re, glob, argparse, urllib.request, urllib.error
import socket, ssl

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LISTDIR = os.path.join(ROOT, "资料列表")

URL_RE = re.compile(r"^https?://\S+$")
TAG_RE = re.compile(r"^\[(草案|正式)\]\s*")
BAD_HOSTS = {"localhost", "127.0.0.1", "0.0.0.0"}
BAD_PATH_PAT = re.compile(r"(/404|/not[-_]?found|/error)", re.I)
TITLE_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.I | re.S)
UA = "Mozilla/5.0 (compatible; link-checker/1.0)"


def parse(path):
    with open(path, encoding="utf-8") as f:
        lines = [l.rstrip("\n") for l in f]
    out, i = [], 0
    while i < len(lines):
        line = lines[i].strip()
        if (not line) or line.startswith("#") or line.startswith(">"):
            i += 1
            continue
        url, tag = None, ""
        start = i + 1
        if i + 1 < len(lines) and URL_RE.match(lines[i + 1].strip()):
            url = lines[i + 1].strip()
            if i + 2 < len(lines) and lines[i + 2].strip():
                m = TAG_RE.match(lines[i + 2].strip())
                if m:
                    tag = m.group(1)
                i += 1
            i += 1
        out.append({"name": line, "url": url, "tag": tag, "line": start,
                    "file": os.path.relpath(path, ROOT)})
        i += 1
    return out


def local_problems(name, url):
    """不联网就能看出的毛病。"""
    p = []
    if not url:
        return ["缺少链接"]
    low = url.lower()
    host = low.split("://", 1)[-1].split("/")[0]
    if host.split(":")[0] in BAD_HOSTS:
        p.append("指向本机地址，不是公开资料")
    if " " in url:
        p.append("链接含空格")
    if BAD_PATH_PAT.search(low):
        p.append("路径疑似 404 / error 页")
    # 名称与链接里可能出现的标识符完全无关时，只做提示，不判错
    return p


def fetch(url, timeout=15):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    ctx = ssl.create_default_context()
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as r:
            body = r.read(400_000).decode("utf-8", "ignore")
            return {"status": r.status, "final": r.geturl(), "body": body}
    except urllib.error.HTTPError as e:
        return {"status": e.code, "final": url, "body": "", "err": str(e)}
    except urllib.error.URLError as e:
        return {"status": None, "final": url, "body": "", "err": str(e.reason)}
    except (socket.timeout, TimeoutError):
        return {"status": None, "final": url, "body": "", "err": "超时"}
    except Exception as e:
        return {"status": None, "final": url, "body": "", "err": type(e).__name__ + ": " + str(e)}


def title_of(html):
    m = TITLE_RE.search(html or "")
    if not m:
        return ""
    t = re.sub(r"\s+", " ", m.group(1)).strip()
    return t[:90]


def norm_name(s):
    return re.sub(r"[^0-9a-z\u4e00-\u9fff]+", "", (s or "").casefold())


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

    ap = argparse.ArgumentParser()
    ap.add_argument("files", nargs="*")
    ap.add_argument("--local", action="store_true", help="只做本地校验，不联网")
    ap.add_argument("--timeout", type=int, default=15)
    a = ap.parse_args()

    files = a.files or sorted(glob.glob(os.path.join(LISTDIR, "*.md")))
    if not files:
        print("未找到批次文件")
        return 0

    entries = []
    for p in files:
        entries.extend(parse(p))

    ok = warn = fail = skip = 0
    reports = []

    for e in entries:
        url = e["url"]
        probs = local_problems(e["name"], url)
        if not url:
            fail += 1
            reports.append(("FAIL", e, "缺少链接"))
            continue
        if not url.startswith(("http://", "https://")):
            skip += 1
            reports.append(("SKIP", e, "非 http(s)"))
            continue

        notes = list(probs)

        if not a.local:
            r = fetch(url, a.timeout)
            st = r.get("status")
            if st is None:
                fail += 1
                reports.append(("FAIL", e, "不可达：" + str(r.get("err", ""))))
                continue
            if st >= 400:
                fail += 1
                reports.append(("FAIL", e, f"HTTP {st}"))
                continue
            if r["final"].rstrip("/") != url.rstrip("/"):
                notes.append("发生重定向 -> " + r["final"])
            t = title_of(r.get("body", ""))
            nt = norm_name(t)
            nn = norm_name(e["name"])
            if t and nn and nt and nn not in nt and nt not in nn:
                if len(nn) >= 4 and len(nt) >= 4:
                    notes.append(f"页面标题与名称不符：{t}")

        if notes:
            warn += 1
            reports.append(("WARN", e, "；".join(notes)))
        else:
            ok += 1
            reports.append(("OK", e, ""))

    print(f"检查 {len(files)} 个文件，{len(entries)} 条\n")
    for kind, e, msg in reports:
        if kind == "OK":
            continue
        print(f"[{kind}] {e['name']}")
        print(f"       {e['file']}:{e['line']}")
        if e["url"]:
            print(f"       {e['url']}")
        print(f"       {msg}")
    print()
    print(f"OK {ok} · WARN {warn} · FAIL {fail} · SKIP {skip}")
    print("提示：本脚本只报告，不会修改任何链接。请自行核对后手工更正。")
    return 1 if fail else 0


if __name__ == "__main__":
    sys.exit(main())
