#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
fetch —— 读取资料原文，供 AI 写简述前使用

设计依据：docs/12-自动化流程设计.md 4.2

mode:
  meta  —— 只取标题 + 摘要（论文 abstract / 仓库 description），省 token
  text  —— 摘要不充分时取正文片段（上限约 2000 字）

约束：失败返回 ok=false，不抛异常。AI 读不到原文就必须写（待补充）。
"""
import os, sys, re, html, json, urllib.request, urllib.error
import socket, ssl

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
UA = "Mozilla/5.0 (compatible; atlas-collector/1.0)"
TIMEOUT = 15
EXCERPT_LIMIT = 2000

TITLE_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.I | re.S)
META_RE = re.compile(
    r'<meta[^>]+(?:name|property)=["\'](?:description|og:description|twitter:description)["\'][^>]+content=["\'](.*?)["\']',
    re.I | re.S)
CITATION_ABS_RE = re.compile(
    r'<meta[^>]+name=["\']citation_abstract["\'][^>]+content=["\'](.*?)["\']', re.I | re.S)
SCRIPT_RE = re.compile(r"<(script|style|nav|footer|header)[^>]*>.*?</\1>", re.I | re.S)


def _clean(s: str) -> str:
    if not s:
        return ""
    s = html.unescape(s)
    s = re.sub(r"<[^>]+>", " ", s)
    s = re.sub(r"\s+", " ", s)
    return s.strip()


def _get(url: str, timeout: int = TIMEOUT) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    ctx = ssl.create_default_context()
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as r:
            body = r.read(600_000).decode("utf-8", "ignore")
            return {"ok": True, "final_url": r.geturl(), "status": r.status, "body": body, "err": ""}
    except urllib.error.HTTPError as e:
        return {"ok": False, "final_url": url, "status": e.code, "body": "", "err": f"HTTP {e.code}"}
    except urllib.error.URLError as e:
        return {"ok": False, "final_url": url, "status": None, "body": "", "err": str(e.reason)}
    except (socket.timeout, TimeoutError):
        return {"ok": False, "final_url": url, "status": None, "body": "", "err": "超时"}
    except Exception as e:
        return {"ok": False, "final_url": url, "status": None, "body": "",
                "err": f"{type(e).__name__}: {e}"}


def _from_arxiv(abs_url: str, mode: str) -> dict:
    """arXiv 优先走官方 API，拿到的摘要比解析 HTML 稳定"""
    m = re.search(r"arxiv\.org/abs/([\w.]+)", abs_url)
    if not m:
        return {}
    aid = m.group(1)
    r = _get(f"http://export.arxiv.org/api/query?id_list={aid}")
    if not r["ok"]:
        return {}
    xml = r["body"]
    entry = re.search(r"<entry>(.*?)</entry>", xml, re.S)
    scope = entry.group(1) if entry else ""
    def grab(tag):
        mm = re.search(rf"<{tag}[^>]*>(.*?)</{tag}>", scope, re.S)
        return _clean(mm.group(1)) if mm else ""
    return {
        "title": grab("title"),
        "abstract": grab("summary"),
        "content_excerpt": "",
        "_source": "arxiv-api",
    }


def _from_github(url: str, mode: str) -> dict:
    m = re.search(r"github\.com/([^/]+)/([^/#?]+)", url)
    if not m:
        return {}
    owner, repo = m.group(1), m.group(2)
    headers = {"Accept": "application/vnd.github+json"}
    tok = os.environ.get("GITHUB_TOKEN", "")
    if tok:
        headers["Authorization"] = f"Bearer {tok}"
    req = urllib.request.Request(f"https://api.github.com/repos/{owner}/{repo}", headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            d = json.loads(r.read().decode("utf-8", "ignore"))
    except Exception:
        return {}
    desc = (d.get("description") or "").strip()
    out = {
        "title": d.get("full_name") or f"{owner}/{repo}",
        "abstract": desc,
        "content_excerpt": "",
        "_source": "github-api",
    }
    if mode == "text" and not desc:
        out["content_excerpt"] = (d.get("topics") and "topics: " + ", ".join(d["topics"])) or ""
    return out


def _from_html(url: str, mode: str) -> dict:
    r = _get(url)
    if not r["ok"]:
        return {"_err": r["err"], "final_url": r["final_url"]}

    body = r["body"]
    title = _clean((TITLE_RE.search(body) or [None, ""])[1]) if TITLE_RE.search(body) else ""
    abstract = ""
    mm = CITATION_ABS_RE.search(body)
    if mm:
        abstract = _clean(mm.group(1))
    if not abstract:
        mm = META_RE.search(body)
        if mm:
            abstract = _clean(mm.group(1))

    excerpt = ""
    if mode == "text":
        stripped = SCRIPT_RE.sub(" ", body)
        exc = re.sub(r"<head.*?</head>", " ", stripped, flags=re.I | re.S)
        excerpt = _clean(exc)[:EXCERPT_LIMIT]

    return {"title": title, "abstract": abstract, "content_excerpt": excerpt,
            "final_url": r["final_url"], "_source": "html"}


def fetch(url: str, mode: str = "meta") -> dict:
    url = (url or "").strip()
    if not url.startswith(("http://", "https://")):
        return {"title": "", "abstract": "", "content_excerpt": "",
                "final_url": url, "ok": False, "err": "非 http(s) 链接"}

    mode = "text" if mode == "text" else "meta"
    data, err = {}, ""

    if "arxiv.org/abs/" in url:
        data = _from_arxiv(url, mode)
    elif "github.com/" in url:
        data = _from_github(url, mode)

    if not data:
        data = _from_html(url, mode)
    err = data.pop("_err", "")
    src = data.pop("_source", "html")

    ok = bool(data.get("title") or data.get("abstract") or data.get("content_excerpt"))
    return {
        "title": data.get("title", ""),
        "abstract": data.get("abstract", ""),
        "content_excerpt": data.get("content_excerpt", ""),
        "final_url": data.get("final_url", url),
        "ok": ok,
        "err": "" if ok else (err or "未取到内容"),
    }


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("url")
    ap.add_argument("--mode", default="meta")
    a = ap.parse_args()
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    print(json.dumps(fetch(a.url, a.mode), ensure_ascii=False, indent=2))
