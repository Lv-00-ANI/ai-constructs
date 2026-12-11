#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
llm —— OpenAI 兼容接口的最小客户端

之所以不装 openai SDK：只需要 chat/completions 一个调用，
用标准库 urllib 即可，避免给项目加依赖。

配置从环境变量读取，不硬编码密钥：
    D1API_BASE  https://d1api.xin/v1
    D1API_KEY   sk-...
"""
import os, sys, json, time, urllib.request, urllib.error

DEFAULT_BASE = "https://d1api.xin/v1"
DEFAULT_MODEL = "deepseek-v4.1-flash"

# 明确禁止使用的模型关键词（昂贵模型）
FORBIDDEN_KEYWORDS = ("pro", "ultra", "opus", "o1", "o3", "o4", "gpt-4.5", "max")


def _config():
    base = os.environ.get("D1API_BASE", DEFAULT_BASE).rstrip("/")
    key = os.environ.get("D1API_KEY", "")
    return base, key


def model_allowed(model: str) -> bool:
    """贵模型一律禁止使用。"""
    m = (model or "").lower()
    return not any(k in m for k in FORBIDDEN_KEYWORDS)


def chat(messages, model: str = "", tools=None, temperature: float = 0.2,
         max_tokens: int = 4096, timeout: int = 180, retries: int = 2) -> dict:
    """
    调用 /chat/completions。
    返回 OpenAI 格式的 message dict：{"role": "assistant", "content": ..., "tool_calls": [...]}
    """
    base, key = _config()
    if not key:
        raise RuntimeError("未设置环境变量 D1API_KEY")
    model = model or os.environ.get("D1API_MODEL", DEFAULT_MODEL)
    if not model_allowed(model):
        raise RuntimeError(f"模型 {model} 属禁止使用的昂贵模型")

    payload = {
        "model": model,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
    }
    if tools:
        payload["tools"] = tools
        payload["tool_choice"] = "auto"

    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        f"{base}/chat/completions",
        data=body,
        headers={"Content-Type": "application/json",
                 "Authorization": f"Bearer {key}"},
        method="POST",
    )

    last = None
    for attempt in range(retries + 1):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                data = json.loads(r.read().decode("utf-8", "ignore"))
            return data["choices"][0]["message"]
        except urllib.error.HTTPError as e:
            detail = ""
            try:
                detail = e.read().decode("utf-8", "ignore")[:300]
            except Exception:
                pass
            last = RuntimeError(f"HTTP {e.code}: {detail}")
            if e.code in (429, 500, 502, 503, 504) and attempt < retries:
                time.sleep(2 * (attempt + 1))
                continue
            raise last
        except Exception as e:
            last = e
            if attempt < retries:
                time.sleep(2 * (attempt + 1))
                continue
            raise
    raise last


def ping() -> dict:
    """连通性自检。"""
    try:
        m = chat([{"role": "user", "content": "回复两个字：在线"}], max_tokens=16)
        return {"ok": True, "reply": (m.get("content") or "").strip()}
    except Exception as e:
        return {"ok": False, "err": f"{type(e).__name__}: {e}"}


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    print(json.dumps(ping(), ensure_ascii=False, indent=2))
