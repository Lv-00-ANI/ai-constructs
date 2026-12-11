import fs from "node:fs/promises";
import path from "node:path";
import { ROOT, loadSources, writeJson } from "./store.mjs";

async function readJson(p, fb) { try { return JSON.parse(await fs.readFile(p, "utf8")); } catch { return fb; } }

export async function enrich() {
  const sources = await loadSources();
  const merged = (await readJson(path.join(ROOT, "pool/triage/constructs-merged.json"), { constructs: [] })).constructs || [];
  const byId = new Map(merged.map(m => [m.id, m]));
  const gh = (await readJson(path.join(ROOT, "pool/candidates/github.json"), { repos: [] })).repos || [];
  const ghMap = new Map(gh.map(r => [r.fullName, r]));
  const oa = (await readJson(path.join(ROOT, "pool/candidates/papers-all.json"), { works: [] })).works || [];
  const oaByDoi = new Map();
  for (const w of oa) { const d = String(w.doi || ""); const m = d.match(/(\d{4}\.\d{4,5})/); if (m) oaByDoi.set(m[1], w); }

  let filled = 0, missing = 0;
  for (const s of sources) {
    const ext = String(s.external_id || "");
    let m = byId.get(ext);
    if (!m && ext.startsWith("G-")) {
      const repo = ext.slice(2).replace("__", "/");
      const r = ghMap.get(repo);
      if (r) m = { title: r.fullName, url: r.url || ("https://github.com/" + r.fullName), stars: r.stargazersCount, year: (r.pushedAt || "").slice(0, 4) };
    }
    if (!m) {
      const mm = ext.match(/(\d{4}\.\d{4,5})/);
      if (mm && oaByDoi.has(mm[1])) { const x = oaByDoi.get(mm[1]); m = { title: x.title, url: x.id, year: x.year, cites: x.cites }; }
    }
    if (m) {
      if (m.title && (!s.title || s.title === s.external_id)) s.title = m.title;
      if (m.url && !s.url) s.url = m.url;
      if (m.year && !s.year) s.year = m.year;
      if (m.cites != null && s.cites == null) s.cites = m.cites;
      if (m.stars != null && s.stars == null) s.stars = m.stars;
      if (s.url) filled++;
    }
    if (!s.url) { s.metadata_missing = true; missing++; }
    if (!s.type) s.type = ext.startsWith("G-") ? "repo" : "paper";
  }
  await writeJson(path.join(ROOT, "data/registry/sources.json"), sources);
  return { sources: sources.length, withUrl: filled, missing };
}
