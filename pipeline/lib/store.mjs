import fs from "node:fs/promises";
import path from "node:path";

export const ROOT = process.cwd();
export const DATA = path.join(ROOT, "data");
export const CONTENT = path.join(ROOT, "content");

export async function readJson(p, fallback) {
  try { return JSON.parse(await fs.readFile(p, "utf8")); } catch { return fallback; }
}
export async function writeJson(p, v) {
  await fs.mkdir(path.dirname(p), { recursive: true });
  await fs.writeFile(p, JSON.stringify(v, null, 1), "utf8");
}
export async function readJsonl(p) {
  try {
    const t = await fs.readFile(p, "utf8");
    return t.split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));
  } catch { return []; }
}
export async function appendJsonl(p, rows) {
  await fs.mkdir(path.dirname(p), { recursive: true });
  const lines = rows.map(r => JSON.stringify(r)).join("\n") + "\n";
  await fs.appendFile(p, lines, "utf8");
}
export async function loadRegistry() {
  const j = await readJson(path.join(DATA, "registry", "constructs.json"), { rows: [] });
  return Array.isArray(j) ? j : (j.rows || []);
}
export async function loadSources() {
  return await readJson(path.join(DATA, "registry", "sources.json"), []);
}
export async function loadTags() {
  return await readJson(path.join(CONTENT, "_meta", "tags.json"), []);
}
