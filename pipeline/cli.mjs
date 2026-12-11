#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { ROOT, DATA, CONTENT, loadRegistry, loadSources, loadTags, writeJson, readJsonl, appendJsonl } from "./lib/store.mjs";
import { validateConstruct, validateSource } from "./lib/schema.mjs";
import { normalizeUrl, normalizeName } from "./lib/normalize.mjs";
import { render } from "./lib/render.mjs";
import { enrich } from "./lib/enrich.mjs";
import { assignTags } from "./lib/tagging.mjs";

const localDate = () => new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
const [cmd, ...args] = process.argv.slice(2);
const flag = (name, def) => {
  const i = args.indexOf("--" + name);
  return i >= 0 ? (args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : true) : def;
};

async function bootstrap() {
  const rows = await loadRegistry();
  let n = 0;
  const srcMap = new Map();
  for (const r of rows) {
    if (!r.id) r.id = "C-" + String(++n).padStart(4, "0");
    if (!r.source_id) continue;
    if (!srcMap.has(r.source_id)) {
      const sid = "S-" + String(srcMap.size + 1).padStart(4, "0");
      srcMap.set(r.source_id, { id: sid, external_id: r.source_id, type: r.source_type === "github" ? "repo" : "paper", title: r.title || r.source_id, url: r.url || "", year: r.year, pool: ["systematic"] });
    }
    r.external_source_id = r.source_id;
    r.source_id = srcMap.get(r.source_id).id;
  }
  await writeJson(path.join(DATA, "registry", "constructs.json"), { rows });
  await writeJson(path.join(DATA, "registry", "sources.json"), [...srcMap.values()]);
  console.log("sources:", srcMap.size, "constructs:", rows.length);
}

async function stats() {
  const rows = await loadRegistry();
  const by = (f) => rows.reduce((a, r) => (a[f(r)] = (a[f(r)] || 0) + 1, a), {});
  const out = { constructs: rows.length, byKind: by(r => r.kind), byState: by(r => r.state), byEvidence: by(r => r.evidence), byPlacement: by(r => r.placement || "(none)") };
  console.log(JSON.stringify(out, null, 1));
  return out;
}

async function enrichCmd() {
  const r = await enrich();
  console.log(JSON.stringify(r, null, 1));
}

async function tag() {
  const rows = await loadRegistry();
  const counts = {};
  for (const r of rows) {
    const text = String(r.name || "") + " " + String(r.one_line || "");
    const hits = assignTags(text);
    const primary = hits[0] || "misc";
    r.placement = "theories/" + primary;
    r.tags = [...new Set(hits.map(h => "theories/" + h))];
    counts[r.placement] = (counts[r.placement] || 0) + 1;
  }
  await writeJson(path.join(DATA, "registry", "constructs.json"), { rows });
  console.log(JSON.stringify({ tagged: rows.length, placements: counts }, null, 1));
  const misc = (counts["theories/misc"] || 0) / rows.length;
  if (misc > 0.5) { console.error("too many unclassified: " + (misc * 100).toFixed(1) + "%"); process.exitCode = 1; }
}

function constructPath(c) {
  const p = String(c.placement || "theories/_unplaced").split("/").filter(Boolean);
  return path.join(CONTENT, ...p, (c.class ? c.class + "/" : ""), c.id + ".md");
}

async function validate() {
  const rows = await loadRegistry();
  const sources = await loadSources();
  const errs = [];
  for (const r of rows) {
    const e = validateConstruct(r);
    if (e.length) errs.push({ id: r.id, errors: e });
    try { await fs.stat(constructPath(r)); } catch { errs.push({ id: r.id, errors: ["page missing: " + path.relative(ROOT, constructPath(r))] }); }
  }
  for (const s of sources) { const e = validateSource(s); if (e.length) errs.push({ id: s.id, errors: e }); }
  const summary = { constructs: rows.length, sources: sources.length, errors: errs.length, sample: errs.slice(0, 10) };
  await writeJson(path.join(ROOT, "state", "validate.json"), summary);
  console.log(JSON.stringify(summary, null, 1));
  if (errs.length) process.exitCode = 1;
}

async function dedupe() {
  const sources = await loadSources();
  const seen = new Map();
  const dups = [];
  for (const s of sources) {
    const k = normalizeUrl(s.url) || normalizeName(s.title);
    if (!k) continue;
    if (seen.has(k)) dups.push({ a: seen.get(k), b: s.id, key: k });
    else seen.set(k, s.id);
  }
  await writeJson(path.join(ROOT, "state", "seen.json"), { at: new Date().toISOString(), count: seen.size, keys: [...seen.keys()] });
  await writeJson(path.join(ROOT, "state", "duplicates.json"), dups);
  console.log(JSON.stringify({ sources: sources.length, duplicates: dups.length, sample: dups.slice(0, 5) }, null, 1));
  if (dups.length) process.exitCode = 1;
}

async function checklinks() {
  const sources = await loadSources();
  const limit = Number(flag("limit", 200));
  const results = [];
  const queue = sources.slice(0, limit);
  let i = 0;
  async function worker() {
    while (i < queue.length) {
      const s = queue[i++];
      if (!/^https?:/.test(s.url || "")) { results.push({ id: s.id, url: s.url, status: "SKIP" }); continue; }
      try {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 8000);
        const r = await fetch(s.url, { method: "HEAD", signal: ctl.signal, redirect: "follow" });
        clearTimeout(t);
        results.push({ id: s.id, url: s.url, status: r.status >= 400 ? "FAIL" : r.status >= 300 ? "WARN" : "OK", code: r.status });
      } catch (e) { results.push({ id: s.id, url: s.url, status: "FAIL", error: String(e.message || e).slice(0, 80) }); }
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker));
  await writeJson(path.join(ROOT, "state", "linkcheck.json"), results);
  const fail = results.filter(r => r.status === "FAIL").length;
  const warn = results.filter(r => r.status === "WARN").length;
  console.log(JSON.stringify({ checked: results.length, ok: results.length - fail - warn, warn, fail }, null, 1));
  if (fail) process.exitCode = 1;
}

async function append() {
  const file = args[0];
  const type = flag("type", "construct");
  if (!file) { console.error("usage: append <file.jsonl> --type construct|source"); process.exit(2); }
  const rows = await readJsonl(file);
  const errs = []; const good = [];
  for (const r of rows) { const e = type === "source" ? validateSource(r) : validateConstruct(r); if (e.length) errs.push({ id: r.id, errors: e }); else good.push(r); }
  if (good.length) await appendJsonl(path.join(DATA, type === "source" ? "sources" : "constructs", localDate() + ".jsonl"), good);
  console.log(JSON.stringify({ type, rows: rows.length, accepted: good.length, rejected: errs.length, errors: errs.slice(0, 5) }, null, 1));
  if (errs.length) process.exitCode = 1;
}

async function index() {
  const rows = await loadRegistry();
  const idx = rows.map(r => ({ id: r.id, name: r.name, kind: r.kind, state: r.state, evidence: r.evidence, placement: r.placement, tags: r.tags || [], source_id: r.source_id }));
  await writeJson(path.join(ROOT, "index", "constructs.json"), idx);
  const byPlacement = rows.reduce((a, r) => (a[r.placement || "(none)"] = (a[r.placement || "(none)"] || 0) + 1, a), {});
  await writeJson(path.join(ROOT, "index", "by-placement.json"), byPlacement);
  console.log(JSON.stringify({ entries: idx.length, placements: Object.keys(byPlacement).length }, null, 1));
}

async function report() {
  const rows = await loadRegistry();
  const sources = await loadSources();
  const date = localDate();
  const by = (f) => rows.reduce((a, r) => (a[f(r)] = (a[f(r)] || 0) + 1, a), {});
  let val = {}; try { val = JSON.parse(await fs.readFile(path.join(ROOT, "state", "validate.json"), "utf8")); } catch {}
  let dup = {}; try { dup = JSON.parse(await fs.readFile(path.join(ROOT, "state", "duplicates.json"), "utf8")); } catch {}
  let lc = {}; try { lc = JSON.parse(await fs.readFile(path.join(ROOT, "state", "linkcheck.json"), "utf8")); } catch {}
  const lines = [
    "# " + date + " 日报", "",
    "## 规模", "",
    "- 构造：" + rows.length,
    "- 来源：" + sources.length,
    "- 全文证据：" + rows.filter(r => r.evidence === "fulltext").length,
    "- 元数据级：" + rows.filter(r => r.evidence === "metadata").length,
    "", "## 类型", "",
    ...Object.entries(by(r => r.kind)).map(([k, v]) => "- " + k + "：" + v),
    "", "## 状态", "",
    ...Object.entries(by(r => r.state)).map(([k, v]) => "- " + k + "：" + v),
    "", "## 落点分布", "",
    ...Object.entries(by(r => r.placement || "(none)")).sort((a, b) => b[1] - a[1]).map(([k, v]) => "- " + k + "：" + v),
    "", "## 校验", "",
    "- 错误：" + (val.errors ?? "未运行"),
    "- 重复来源：" + (Array.isArray(dup) ? dup.length : "未运行"),
    "- 链接检查：" + (Array.isArray(lc) ? lc.filter(x => x.status === "OK").length + " OK / " + lc.filter(x => x.status === "FAIL").length + " FAIL" : "未运行"),
    "", "## 待办", "",
    "- 正文八节补全",
    "- 类页与同构合并",
    "- 仓库增量更新"
  ];
  await fs.mkdir(path.join(ROOT, "reports", "daily"), { recursive: true });
  await fs.writeFile(path.join(ROOT, "reports", "daily", date + ".md"), lines.join("\n"), "utf8");
  console.log("report written:", "reports/daily/" + date + ".md");
}

async function snapshot() {
  const rows = await loadRegistry();
  const sources = await loadSources();
  const date = localDate();
  const dirC = path.join(DATA, "constructs"); const dirS = path.join(DATA, "sources");
  await fs.mkdir(dirC, { recursive: true }); await fs.mkdir(dirS, { recursive: true });
  await fs.writeFile(path.join(dirC, date + ".jsonl"), rows.map(r => JSON.stringify(r)).join("\n") + "\n", "utf8");
  await fs.writeFile(path.join(dirS, date + ".jsonl"), sources.map(r => JSON.stringify(r)).join("\n") + "\n", "utf8");
  console.log(JSON.stringify({ constructs: rows.length, sources: sources.length, date }, null, 1));
}

if (cmd === "render") {
  const r = await render({ limit: Number(flag("limit", 0)) });
  console.log(JSON.stringify(r, null, 1));
  process.exit(0);
}
const commands = { bootstrap, stats, enrich: enrichCmd, tag, validate, dedupe, checklinks, append, index, report, snapshot };
if (!commands[cmd]) { console.log("commands: bootstrap | stats | enrich | tag | validate | dedupe | checklinks | append | index | render | report | snapshot"); process.exit(0); }
await commands[cmd]();
