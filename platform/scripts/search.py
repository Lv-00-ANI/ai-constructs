#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
search —— 统一搜索门面

设计依据：docs/12-自动化流程设计.md 第 3 章

结构：
    search() → 后端路由 → 各后端 → 归一化 → 已见标注 → 返回 AI

关键约束：
  - 结果回传给 AI，工具不自动写入
  - 单后端失败进 errors，不整体失败
  - 结果返回前自动查 state/seen.json 打标（零成本预去重）
"""
import os, sys, re, time, json, html, urllib.request, urllib.error, urllib.parse

if __name__ == "__main__":
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SEEN = os.path.join(ROOT, "state", "seen.json")
UA = "Mozilla/5.0 (compatible; atlas-collector/1.0)"
SIM_THRESHOLD = 0.6


def _dedupe():
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import dedupe
    return dedupe


def load_seen():
    if os.path.exists(SEEN):
        try:
            with open(SEEN, encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            return {}
    return {}


# ---------------- 后端基类 ----------------

class Backend:
    name = "base"
    priority = 100

    def fetch(self, query: str, limit: int) -> list:
        raise NotImplementedError

    def supports(self, query: str) -> bool:
        return True


def _get(url: str, timeout: int = 20, headers: dict = None, retries: int = 2) -> str:
    """带重试的 GET。网络抖动（SSL EOF / 502）在国内访问 GitHub/arXiv 很常见。"""
    h = {"User-Agent": UA}
    if headers:
        h.update(headers)
    last = None
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers=h)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read().decode("utf-8", "ignore")
        except urllib.error.HTTPError as e:
            last = e
            if e.code in (429, 500, 502, 503, 504) and attempt < retries:
                time.sleep(2 * (attempt + 1))
                continue
            raise
        except Exception as e:
            last = e
            if attempt < retries:
                time.sleep(2 * (attempt + 1))
                continue
            raise
    raise last


def _clean(s: str) -> str:
    if not s:
        return ""
    s = html.unescape(s)
    s = re.sub(r"<[^>]+>", " ", s)
    s = re.sub(r"\s+", " ", s)
    return s.strip()


# ---------------- arXiv ----------------

class ArxivBackend(Backend):
    name = "arxiv"
    priority = 10
    _last = [0.0]
    MIN_INTERVAL = 3.0     # 官方要求 3 秒 1 次

    def supports(self, query: str) -> bool:
        return True

    def fetch(self, query: str, limit: int) -> list:
        gap = time.time() - self._last[0]
        if gap < self.MIN_INTERVAL:
            time.sleep(self.MIN_INTERVAL - gap)

        q = urllib.parse.quote(f"all:{query}")
        url = (f"http://export.arxiv.org/api/query?search_query={q}"
               f"&start=0&max_results={min(limit, 50)}&sortBy=relevance")
        xml = _get(url)
        self._last[0] = time.time()

        out = []
        for entry in re.findall(r"<entry>(.*?)</entry>", xml, re.S):
            def grab(tag):
                m = re.search(rf"<{tag}[^>]*>(.*?)</{tag}>", entry, re.S)
                return _clean(m.group(1)) if m else ""

            title = grab("title")
            summary = grab("summary")
            idm = re.search(r"<id>\s*(.*?)\s*</id>", entry, re.S)
            if not idm:
                continue
            aid = idm.group(1).strip().split("/abs/")[-1]
            aid = re.sub(r"v\d+$", "", aid)          # 剥版本号
            if not title:
                continue

            authors = "、".join(_clean(a) for a in
                               re.findall(r"<name>(.*?)</name>", entry, re.S)[:6])
            pub = re.search(r"<published>(\d{4})", entry)
            comment = grab("arxiv:comment")

            out.append({
                "name": title,
                "url": f"https://arxiv.org/abs/{aid}",
                "raw_desc": summary,
                "source": "arxiv",
                "year": int(pub.group(1)) if pub else None,
                "authors": authors,
                "venue": comment[:120] if comment else None,
            })
        return out


# ---------------- GitHub ----------------

class GithubBackend(Backend):
    name = "github"
    priority = 20

    def __init__(self, token: str = ""):
        self.token = token or os.environ.get("GITHUB_TOKEN", "")

    def supports(self, query: str) -> bool:
        return True

    def fetch(self, query: str, limit: int) -> list:
        # 只搜名称与描述：加 readme 会把 awesome 列表等无关高星仓库顶上来
        q = urllib.parse.quote(f"{query} in:name,description")
        url = (f"https://api.github.com/search/repositories?q={q}"
               f"&sort=stars&order=desc&per_page={min(limit, 50)}")
        headers = {"Accept": "application/vnd.github+json"}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        raw = _get(url, headers=headers)
        data = json.loads(raw)

        out = []
        for it in data.get("items", []):
            out.append({
                "name": it.get("full_name") or "",
                "url": it.get("html_url") or "",
                "raw_desc": it.get("description") or "",
                "source": "github",
                "year": int((it.get("created_at") or "")[:4]) if it.get("created_at") else None,
                "authors": (it.get("owner") or {}).get("login"),
                "stars": it.get("stargazers_count"),
                "topics": it.get("topics") or [],
                "lang": it.get("language"),
            })
        return out


# ---------------- 路由与门面 ----------------

# ---------------- Awesome 列表 ----------------

class AwesomeBackend(Backend):
    """
    解析 Markdown 清单。query 有两种用法：
      1. query 是清单 URL（含 github.com 或 raw.）→ 直接解析该清单
      2. query 是关键词 → 在 AWESOME_SOURCES 里筛出名字相关的清单再解析
    格式：- [名称](链接) - 描述
    """
    name = "awesome"
    priority = 30
    _cache = {}

    # 常用清单，可扩充。键为关键词提示，值为 raw URL
    # 注意：本后端默认不参与 auto，必须显式 source="awesome" 才启用
    AWESOME_SOURCES = {
        "llm": "https://raw.githubusercontent.com/Hannibal046/Awesome-LLM/main/README.md",
        "agent": "https://raw.githubusercontent.com/e2b-dev/awesome-ai-agents/main/README.md",
        "mcp": "https://raw.githubusercontent.com/punkpeye/awesome-mcp-servers/main/README.md",
    }

    ITEM_RE = re.compile(r"^\s*[-*+]\s+\[([^\]]+)\]\(([^)\s]+)\)\s*(?:[-–—:]\s*(.*))?$")

    def supports(self, query: str) -> bool:
        # 不参与 auto 路由：清单解析噪声大，必须显式指定
        return False

    def _parse(self, text: str, limit: int) -> list:
        out = []
        for line in text.splitlines():
            m = self.ITEM_RE.match(line)
            if not m:
                continue
            name, url, desc = m.group(1).strip(), m.group(2).strip(), (m.group(3) or "").strip()
            if not url.startswith(("http://", "https://")):
                continue
            if url.startswith("#") or "img.shields.io" in url:
                continue
            # 过滤社区入口与视频：不是"资料"
            low_url = url.lower()
            if any(bad in low_url for bad in
                   ("discord.", "reddit.com", "t.me/", "twitter.com", "x.com/",
                    "youtube.com/", "youtu.be/", "linkedin.com")):
                continue
            if any(bad in name.lower() for bad in ("discord", "reddit", "twitter", "youtube")):
                continue
            # 清单里的表格行会把表头当名字（Documentation / GitHub / Paper...）
            if name.lower() in {"documentation", "github", "paper", "web", "website",
                                "link", "repo", "code", "homepage", "docs", "source",
                                "readme", "npm", "pypi", "blog", "video", "demo"}:
                continue
            out.append({
                "name": _clean(name),
                "url": url,
                "raw_desc": _clean(desc),
                "source": "awesome",
            })
            if len(out) >= limit:
                break
        return out

    def fetch(self, query: str, limit: int) -> list:
        q = query.strip()
        if q.startswith("http"):
            urls = [q]
        else:
            low = q.lower()
            urls = list({v for k, v in self.AWESOME_SOURCES.items() if k in low})
        out = []
        for u in urls:
            if u not in self._cache:
                self._cache[u] = _get(u, timeout=25)
            out.extend(self._parse(self._cache[u], limit))
            if len(out) >= limit:
                break
        return out[:limit]


def _registry() -> dict:
    b = {"arxiv": ArxivBackend(), "github": GithubBackend(), "awesome": AwesomeBackend()}
    return b


def _normalize(items: list) -> list:
    """字段补齐 + URL 归一 + 后端内部去重"""
    d = _dedupe()
    seen, out = set(), []
    for it in items:
        url = (it.get("url") or "").strip()
        if not url:
            continue
        key = d.norm(url)
        if key in seen:
            continue
        seen.add(key)
        out.append({
            "name": _clean(it.get("name", "")),
            "url": url,
            "raw_desc": _clean(it.get("raw_desc", "")),
            "source": it.get("source", ""),
            "flag": "",
            **{k: it[k] for k in ("year", "authors", "venue", "stars", "topics", "lang")
               if it.get(k) is not None},
        })
    return out


def _mark(items: list, seen: dict, use: bool) -> list:
    """已见标注：zero-cost 预去重"""
    if not use:
        return items
    d = _dedupe()
    for it in items:
        key = d.norm(it["url"])
        if key in seen:
            it["flag"] = "seen"
            continue
        # 名称相似
        best, best_name = 0.0, ""
        for k, v in seen.items():
            s = d.name_score(it["name"], v.get("name", ""))
            if s > best:
                best, best_name = s, v.get("name", "")
        if best >= SIM_THRESHOLD:
            it["flag"] = f"similar:{best_name}"
    return items


def search(query: str, source: str = "auto", limit: int = 20,
           seen_filter: bool = True) -> dict:
    t0 = time.time()
    limit = max(1, min(int(limit), 100))
    reg = _registry()

    if source == "auto":
        picks = [b for b in sorted(reg.values(), key=lambda x: x.priority)
                 if b.supports(query)]
    else:
        if source not in reg:
            return {"results": [], "total": 0,
                    "errors": [{"backend": source, "msg": "未知后端"}],
                    "elapsed_ms": 0}
        picks = [reg[source]]

    errors, merged, index = [], [], {}
    d = _dedupe()

    # 名额分配：单后端时吃满，多后端时均分（至少 3），保证每个后端都有机会贡献
    if len(picks) == 1:
        quotas = {picks[0].name: limit}
    else:
        per = max(3, limit // len(picks))
        quotas = {b.name: per for b in picks}

    for b in picks:
        try:
            got = _normalize(b.fetch(query, quotas.get(b.name, limit)))
        except urllib.error.HTTPError as e:
            errors.append({"backend": b.name, "msg": f"HTTP {e.code}"})
            continue
        except Exception as e:
            errors.append({"backend": b.name, "msg": f"{type(e).__name__}: {e}"})
            continue

        for it in got:
            key = d.norm(it["url"])
            if key in index:
                continue        # 跨后端去重，先到先得
            index[key] = it
            merged.append(it)

    merged = merged[:limit]
    merged = _mark(merged, load_seen(), seen_filter)

    return {
        "results": merged,
        "total": len(merged),
        "errors": errors,
        "elapsed_ms": int((time.time() - t0) * 1000),
    }


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("query")
    ap.add_argument("--source", default="auto")
    ap.add_argument("--limit", type=int, default=5)
    a = ap.parse_args()
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    r = search(a.query, a.source, a.limit)
    print(json.dumps(r, ensure_ascii=False, indent=2))
