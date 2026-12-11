// URL 归一化：唯一标识的基础
export function normalizeUrl(raw) {
  if (!raw) return "";
  let u = String(raw).trim();
  u = u.replace(/^http:\/\//i, "https://");
  u = u.replace(/\?.*$/, "");
  u = u.replace(/#.*$/, "");
  u = u.replace(/\/+$/, "");
  u = u.replace(/\/pdf\/(\d{4}\.\d{4,5})(v\d+)?(\.pdf)?/i, "/abs/$1");
  u = u.replace(/(arxiv\.org\/abs\/\d{4}\.\d{4,5})v\d+/i, "$1");
  u = u.toLowerCase();
  return u;
}

export function normalizeName(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, "");
}

export function titleKey(s) {
  return normalizeName(s);
}
