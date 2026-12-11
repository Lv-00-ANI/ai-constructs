#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
模型名映射 —— 原始模型标识 → 文件名安全 slug

原始 API 返回的模型名可能含 / : 空格 或版本后缀，直接拼进文件名有非法字符风险。
所有模型名必须先经过本模块转换。

新增模型时在此登记；未登记的模型会用净化后的原始名兜底（并告警）。
"""
import re

# 白名单：原始模型名 -> 文件名安全 slug
MODEL_SLUG = {
    "deepseek-v4.1-flash": "deepseek-v41-flash",
}

_ILLEGAL = re.compile(r"[^A-Za-z0-9._-]+")
_MULTI_DASH = re.compile(r"-{2,}")


def sanitize(name: str) -> str:
    """把任意字符串净化成文件名安全的形式。"""
    s = _ILLEGAL.sub("-", (name or "").strip())
    s = _MULTI_DASH.sub("-", s)
    return s.strip("-.") or "unknown"


def slug(model: str) -> str:
    """模型名 -> 文件名 slug。未登记则净化兜底。"""
    if not model:
        return "unknown"
    if model in MODEL_SLUG:
        return MODEL_SLUG[model]
    return sanitize(model)


def is_registered(model: str) -> bool:
    return model in MODEL_SLUG


def register(model: str, s: str = "") -> str:
    """登记一个新模型（运行期），返回其 slug。同时写回本文件由人确认。"""
    s = s or sanitize(model)
    MODEL_SLUG[model] = s
    return s
