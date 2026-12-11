#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { ROOT, DATA, loadRegistry, loadSources, writeJson, readJsonl, appendJsonl } from "./lib/store.mjs";
import { validateConstruct, validateSource } from "./lib/schema.mjs";
import { normalizeUrl, normalizeName } from "./lib/normalize.mjs";
import { render } from "./lib/render.mjs";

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
      srcMap.set(r.source_id, {
        id: sid,
        external_id: r.source_id,
        type: r.source_type === "github" ? "repo" : "paper",
        title: r.title || r.source_id,
        url: r.url || "",
        year: r.year,
        pool: ["systematic"]
      });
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
  console.log(JSON.stringify({
    constructs: rows.length,
    byKind: by(r => r.kind),
    byState: by(r => r.state),
    byEvidence: by(r => r.evidence),
    bySourceType: by(r => r.source_type)
  }, null, 1));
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
  await writeJson(path.join(ROOT, "state", "seen.json"), { at: new Date().toISOString(), keys: [...seen.keys()] });
  console.log(JSON.stringify({ sources: sources.length, duplicates: dups.length, sample: dups.slice(0, 5) }, null, 1));
  if (dups.length) process.exitCode = 1;
}

async function checklinks() {
  const sources = await loadSources();
  const results = [];
  for (const s of sources.slice(0, Number(flag("limit", 50)))) {
    if (!/^https?:/.test(s.url)) { results.push({ id: s.id, status: "SKIP" }); continue; }
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 8000);
      const r = await fetch(s.url, { method: "HEAD", signal: ctl.signal, redirect: "follow" });
      clearTimeout(t);
      results.push({ id: s.id, status: r.status >= 400 ? "FAIL" : r.status >= 300 ? "WARN" : "OK", code: r.status });
    } catch (e) {
      results.push({ id: s.id, status: "FAIL", error: String(e.message || e).slice(0, 60) });
    }
  }
  await writeJson(path.join(ROOT, "state", "linkcheck.json"), results);
  const bad = results.filter(r => r.status === "FAIL").length;
  console.log(JSON.stringify({ checked: results.length, fail: bad }, null, 1));
  if (bad) process.exitCode = 1;
}

async function append() {
  const file = args[0];
  const type = flag("type", "construct");
  if (!file) { console.error("usage: append <file.jsonl> --type construct|source"); process.exit(2); }
  const rows = await readJsonl(file);
  const errs = [];
  const good = [];
  for (const r of rows) {
    const e = type === "source" ? validateSource(r) : validateConstruct(r);
    if (e.length) errs.push({ id: r.id, errors: e });
    else good.push(r);
  }
  if (good.length) await appendJsonl(path.join(DATA, type === "source" ? "sources" : "constructs", new Date().toISOString().slice(0, 10) + ".jsonl"), good);
  console.log(JSON.stringify({ type, rows: rows.length, accepted: good.length, rejected: errs.length, errors: errs.slice(0, 5) }, null, 1));
  if (errs.length) process.exitCode = 1;
}

if (cmd === "render") {
  const r = await render({ limit: Number(flag("limit", 0)) });
  console.log(JSON.stringify(r, null, 1));
  process.exit(0);
}
const commands = { bootstrap, stats, dedupe, checklinks, append };
if (!commands[cmd]) {
  console.log("commands: bootstrap | stats | dedupe | checklinks | append | render");
  process.exit(0);
}
await commands[cmd]();
