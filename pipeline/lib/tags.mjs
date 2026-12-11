import { loadTags } from "./store.mjs";

export async function tagIndex() {
  const tags = await loadTags();
  const map = new Map(tags.map(t => [t.id, t]));
  return map;
}
export function tagPath(id) {
  return String(id || "").split("/").filter(Boolean);
}
export async function placementDir(placement) {
  if (!placement) return "_unplaced";
  return tagPath(placement).join("/");
}
