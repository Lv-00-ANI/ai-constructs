#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
批次生命周期 —— 由**程序**调用，AI 不可调用

职责：
  1. 生成批次文件名：批次-YYYYMMDD-HHMM-<模型slug>.md
  2. 创建文件并写入文件头
  3. 把该文件绑定为本次会话的唯一写目标
  4. 收尾时写采集日志（state/collect_log.json）

设计依据：docs/12-自动化流程设计.md 5.6 与 5.7
"""
import os, re, json, datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LISTDIR = os.path.join(ROOT, "资料列表")
STATEDIR = os.path.join(ROOT, "state")
SEEN = os.path.join(STATEDIR, "seen.json")
LOG = os.path.join(STATEDIR, "collect_log.json")
BINDING = os.path.join(STATEDIR, "binding.json")   # 当前绑定的批次文件

sys_batch_name_re = re.compile(r"^批次-\d{8}-\d{4}-[A-Za-z0-9._-]+\.md$")


def now_local() -> datetime.datetime:
    return datetime.datetime.now().astimezone()


def make_batch_name(model: str, when: datetime.datetime = None) -> str:
    """批次-YYYYMMDD-HHMM-<模型slug>.md"""
    from models import slug
    when = when or now_local()
    return f"批次-{when.strftime('%Y%m%d-%H%M')}-{slug(model)}.md"


def create_batch(model: str, topic: str, when: datetime.datetime = None) -> dict:
    """
    创建批次文件并绑定为唯一写目标。
    返回 {"path": 绝对路径, "rel": 相对路径, "name": 文件名}
    """
    when = when or now_local()
    os.makedirs(LISTDIR, exist_ok=True)
    os.makedirs(STATEDIR, exist_ok=True)

    name = make_batch_name(model, when)
    path = os.path.join(LISTDIR, name)

    # 同分钟重复启动：追加序号，避免覆盖
    if os.path.exists(path):
        stem, ext = os.path.splitext(name)
        i = 2
        while os.path.exists(os.path.join(LISTDIR, f"{stem}-{i}{ext}")):
            i += 1
        name = f"{stem}-{i}{ext}"
        path = os.path.join(LISTDIR, name)

    from models import is_registered
    warn = "" if is_registered(model) else f"模型 {model} 未在 models.py 登记，已用净化名兜底"

    header = [
        f"# {topic}",
        "",
        f"> 批次：{name}",
        f"> 采集日期：{when.strftime('%Y-%m-%d %H:%M')} ｜ 模型：{model}",
        "> 简述状态：全部为 [草案]",
    ]
    if warn:
        header.append(f"> 注意：{warn}")
    header.append("")
    header.append("")

    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(header))

    bind(path)

    return {"path": path, "rel": os.path.relpath(path, ROOT), "name": name, "warning": warn}


def bind(path: str) -> None:
    os.makedirs(STATEDIR, exist_ok=True)
    with open(BINDING, "w", encoding="utf-8") as f:
        json.dump({"batch": os.path.relpath(path, ROOT)}, f, ensure_ascii=False, indent=2)


def current_batch() -> str:
    """返回当前绑定的批次文件相对路径；未绑定返回 None。"""
    if not os.path.exists(BINDING):
        return None
    try:
        with open(BINDING, encoding="utf-8") as f:
            rel = json.load(f).get("batch")
    except Exception:
        return None
    if not rel:
        return None
    if not os.path.exists(os.path.join(ROOT, rel)):
        return None
    return rel


def unbind() -> None:
    if os.path.exists(BINDING):
        os.remove(BINDING)


# ---------------- 采集日志 ----------------

def _load_log() -> dict:
    if not os.path.exists(LOG):
        return {"batches": []}
    try:
        with open(LOG, encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict) or "batches" not in data:
            raise ValueError("bad shape")
        return data
    except Exception:
        # 损坏：备份后新建，不覆盖丢失
        ts = now_local().strftime("%Y%m%d-%H%M%S")
        try:
            os.replace(LOG, LOG + f".corrupt-{ts}")
        except Exception:
            pass
        return {"batches": []}


def _save_log(data: dict) -> None:
    os.makedirs(STATEDIR, exist_ok=True)
    tmp = LOG + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, LOG)


def append_log(record: dict) -> None:
    data = _load_log()
    data["batches"].append(record)
    _save_log(data)


def verify_stats(stats: dict) -> dict:
    """
    自洽校验：进来 == 各个去向之和
    返回 {"ok": bool, "expected": int, "actual": int, "diff": int}
    """
    out = sum(stats.get(k, 0) for k in
              ("skipped_seen", "skipped_similar", "dropped_irrelevant",
               "fetch_failed", "rejected", "written"))
    src = stats.get("search_returned", 0)
    return {"ok": src == out, "returned": src, "accounted": out, "diff": src - out,
            "hint": "" if src == out else "搜索所得与各去向之和不一致，有环节未统计"}
