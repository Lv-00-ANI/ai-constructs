import fs from "node:fs/promises";
import path from "node:path";
import { ROOT, CONTENT, loadRegistry, loadSources, writeJson } from "./store.mjs";
import { tagPath } from "./tags.mjs";

const THEORIES = path.join(CONTENT, "theories");
const FACTS = path.join(CONTENT, "facts");

function q(v) {
  const s = String(v);
  return /[:#\[\]{}&*!|>'"%@`]/.test(s) ? JSON.stringify(s) : s;
}
function fm(obj) {
  const lines = ["---"];
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) lines.push(k + ": [" + v.map(q).join(", ") + "]");
    else if (typeof v === "boolean" || typeof v === "number") lines.push(k + ": " + v);
    else lines.push(k + ": " + q(v));
  }
  lines.push("---");
  return lines.join("\n");
}

function safe(s, n = 40) { return String(s || "").replace(/[\n\r]/g, " ").slice(0, n); }

export async function render({ limit = 0 } = {}) {
  const constructs = await loadRegistry();
  const sources = await loadSources();
  const srcMap = new Map(sources.map(s => [s.id, s]));
  const bySource = new Map();
  for (const c of constructs) {
    if (!bySource.has(c.source_id)) bySource.set(c.source_id, []);
    bySource.get(c.source_id).push(c);
  }
  const wrote = [];
  let n = 0;
  for (const c of constructs) {
    if (limit && n >= limit) break;
    n++;
    const placement = tagPath(c.placement || "theories/_unplaced").join("/");
    const classId = c.class || null;
    const dir = classId ? path.join(CONTENT, placement, classId) : path.join(CONTENT, placement);
    const file = path.join(dir, c.id + ".md");
    const body = [
      fm({
        id: c.id, name: c.name, kind: c.kind, state: c.state,
        evidence: c.evidence, sources: [c.source_id], tags: c.tags || [],
        placement: c.placement || null, class: classId
      }),
      "",
      "## 摘要与介绍",
      "",
      safe(c.one_line, 120).replace(/。$/, "") + "。",
      "",
      "## 1 问题与约束",
      "",
      "（待补）",
      "",
      "## 2 构造架构与机制",
      "",
      safe(c.one_line, 200).replace(/。$/, "") + "。",
      "",
      "## 3 原理分析",
      "",
      "（待补）",
      "",
      "## 4 使用该构造的不完全列表",
      "",
      "（待补，反链自动生成）",
      "",
      "## 5 本构造引用的构造",
      "",
      "（待补）",
      "",
      "## 附录",
      "",
      "（待补）",
      "",
      "## 提取证据",
      "",
      c.quote ? "> " + c.quote.replace(/\n/g, " ") : "（无引文）",
      "",
      c.locator ? "—— " + c.source_id + "，" + c.locator : ""
    ].join("\n");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(file, body, "utf8");
    wrote.push(path.relative(ROOT, file));
  }

  // 来源页
  for (const s of sources) {
    const cs = bySource.get(s.id) || [];
    if (limit && cs.length === 0) continue;
    const file = path.join(FACTS, s.id + ".md");
    const body = [
      fm({ id: s.id, type: s.type, title: s.title, url: s.url, year: s.year, pool: s.pool || ["systematic"] }),
      "",
      "## 元数据",
      "",
      "- 标题：" + s.title,
      "- 链接：" + s.url,
      s.year ? "- 年份：" + s.year : "",
      "",
      "## 被引用",
      "",
      cs.length ? cs.map(c => "- [[" + c.id + "]] " + safe(c.name, 60)).join("\n") : "（暂无）"
    ].filter(Boolean).join("\n");
    await fs.mkdir(FACTS, { recursive: true });
    await fs.writeFile(file, body, "utf8");
    wrote.push(path.relative(ROOT, file));
  }

  // 类页
  const classes = new Map();
  for (const c of constructs) {
    if (!c.class) continue;
    if (!classes.has(c.class)) classes.set(c.class, []);
    classes.get(c.class).push(c);
  }
  for (const [k, members] of classes) {
    const placement = tagPath((members[0] && members[0].placement) || "theories/_unplaced").join("/");
    const dir = path.join(CONTENT, placement, k);
    const body = [
      fm({ id: k, type: "class", members: members.map(m => m.id) }),
      "",
      "## 摘要与介绍",
      "",
      "（待补）",
      "",
      "## 1 这一类解决什么问题",
      "",
      "（待补）",
      "",
      "## 2 成员列表",
      "",
      members.map(m => "- [[" + m.id + "]] " + safe(m.one_line, 80)).join("\n"),
      "",
      "## 3 划分维度",
      "",
      "（待补）",
      "",
      "## 4 选择要点",
      "",
      "（待补）",
      "",
      "## 5 引用情况",
      "",
      "（待补）"
    ].join("\n");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "index.md"), body, "utf8");
    wrote.push(path.relative(ROOT, path.join(dir, "index.md")));
  }

  await writeJson(path.join(ROOT, "index", "render-stats.json"), {
    at: new Date().toISOString(), constructs: constructs.length, sources: sources.length, files: wrote.length
  });
  return { constructs: constructs.length, sources: sources.length, files: wrote.length };
}
