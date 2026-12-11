/**
 * 站点检索脚本 —— 默认走服务端 GET /api/search。
 *
 * 设计原则（见 DESIGN-EXTRACTION.md §5）：
 *   **检索实现只有一份**，在 src/search/ 里，由 kb search 与 /api/search 共用。
 *   本文件不实现打分：它只负责「发请求 / 渲染结果」。
 *
 * 离线兜底：
 *   当页面以 file:// 打开、或服务未运行时，fetch('/api/search') 必然失败。
 *   此时退化为基于预构建 search-index.json 的**近似**检索，并在页面上明确标注
 *   「当前为离线近似检索」——降级路径必须让用户看得见，不能悄悄给出一份口径不同的结果。
 *
 * API 基址：
 *   站点由 kb serve 提供时，站点与服务同源，用相对路径 /api/search 即可。
 *   若为其它部署方式，overlay 会在 <body data-kb-api="..."> 上给出基址。
 */

const RRF_K = 60
const STATE = { mode: 'unknown', index: null, notice: '' }

/** 解析 API 基址：显式覆盖 > 同源 /api。 */
function apiBase() {
  const explicit = document.body?.dataset?.kbApi
  if (explicit) return explicit.replace(/\/$/, '')
  return ''
}

async function main() {
  const input = document.getElementById('q')
  const results = document.getElementById('results')
  const status = document.getElementById('status')
  const banner = document.getElementById('mode-banner')
  if (!input || !results) return

  // ---- 1. 探测服务端检索是否可用 ----
  const online = await probeServer()
  STATE.mode = online ? 'server' : 'offline'

  if (online) {
    setBanner(banner, 'server')
  } else {
    setBanner(banner, 'offline')
    try {
      const res = await fetch('search-index.json')
      if (!res.ok) throw new Error('HTTP ' + res.status)
      STATE.index = await res.json()
    } catch (err) {
      status.textContent = '离线索引加载失败：' + err.message + '（若通过 file:// 打开，请改用 kb serve 访问）'
    }
  }

  const params = new URLSearchParams(location.search)
  if (params.get('q')) input.value = params.get('q')
  if (STATE.mode === 'server') {
    status.textContent = '结果来自服务端四路融合检索（与 kb search 同一实现）。'
  } else if (STATE.index) {
    status.textContent = `离线近似检索：已载入 ${STATE.index.docCount} 篇页面（口径与 kb search 不完全一致）。`
  }

  let timer = null
  input.addEventListener('input', () => {
    clearTimeout(timer)
    timer = setTimeout(run, 120)
  })
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') run() })
  run()

  async function run() {
    const q = input.value.trim()
    if (!q) { results.innerHTML = ''; return }
    const t0 = performance.now()
    try {
      const hits = STATE.mode === 'server' ? await searchServer(q) : searchOffline(q)
      const dt = (performance.now() - t0).toFixed(1)
      render(hits, dt)
    } catch (err) {
      results.innerHTML = `<li class="r-snippet">检索失败：${esc(err.message)}</li>`
    }
  }

  /** 服务端：一次请求，结果形状由 /api/search 决定（与 CLI --json 完全一致）。 */
  async function searchServer(q) {
    const url = `${apiBase()}/api/search?q=${encodeURIComponent(q)}&topK=30`
    const res = await fetch(url)
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(body.error ?? `HTTP ${res.status}`)
    }
    const data = await res.json()
    if (data.routeErrors && Object.keys(data.routeErrors).length) {
      status.textContent = `服务端检索（部分通路失败：${Object.keys(data.routeErrors).join(', ')}）`
    }
    return (data.results ?? []).map((h) => ({
      id: h.id,
      title: h.title,
      titleEn: h.titles?.en ?? '',
      type: h.type ?? '',
      status: h.status ?? '',
      snippet: h.snippet ?? '',
      score: h.score,
      routes: h.routes ?? {},
      tags: h.tags ?? [],
    }))
  }

  function render(hits, dt) {
    if (!hits.length) {
      results.innerHTML = '<li class="r-snippet">没有匹配结果。</li>'
      return
    }
    results.innerHTML = hits.map((h) => {
      const badges = Object.keys(h.routes ?? {}).map((r) => `<span class="routes-badge ${r}">${r}#${h.routes[r].rank}</span>`).join('')
      const tags = (h.tags ?? []).map((t) => `<span class="tag">${esc(t)}</span>`).join('')
      return `<li>
  <div class="r-title"><a href="${esc(h.id)}.html">${esc(h.title)}</a> <span class="titles-en">${esc(h.titleEn)}</span></div>
  <div class="r-routes">${badges} <span>score ${Number(h.score).toFixed(4)}</span> <span>${esc(h.type)}</span> <span>${esc(h.status)}</span></div>
  <div class="r-snippet">${esc(h.snippet)}</div>
  <div class="tags">${tags}</div>
</li>`
    }).join('') + `<li class="r-routes">${hits.length} 条结果 · ${dt} ms · ${STATE.mode === 'server' ? '服务端四路融合' : '离线近似（降级）'}</li>`
  }
}

/** 探测服务端：/api/health 可用即视为在线。 */
async function probeServer() {
  try {
    const res = await fetch(`${apiBase()}/api/health`, { method: 'GET' })
    if (!res.ok) return false
    const j = await res.json()
    return j?.ok === true
  } catch {
    return false
  }
}

function setBanner(el, mode) {
  if (!el) return
  if (mode === 'server') {
    el.textContent = ''
    el.className = 'mode-banner'
    return
  }
  el.textContent = '当前为离线近似检索 —— 服务端未运行，结果由本地索引近似得出，与 kb search 的口径不完全一致。运行 kb serve 后刷新可恢复精确检索。'
  el.className = 'mode-banner offline'
}

/* ============================ 离线兜底：近似检索 ============================ */
/*
 * 以下逻辑是本项目里**唯一**允许存在的第二份检索实现，
 * 且只作为离线降级使用。它是近似的：
 *   - 图通路用「共享标签」代替真实双链邻域
 *   - 词元切分与打分是服务端的简化版
 * 任何在服务可用时的行为差异都应以服务端为准。
 */

function searchOffline(raw) {
  const q = parseQuery(raw)
  if (!q.texts.length && !q.filters.type.length && !q.filters.tag.length && !q.filters.cat.length) return []
  const entries = STATE.index.entries
  const byIdMap = new Map(entries.map((e) => [e.id, e]))
  const lists = []

  // ---- 1. 词条通路 ----
  const termHits = []
  for (const e of entries) {
    let score = 0
    for (const t of q.texts) {
      const tl = t.toLowerCase()
      if (e.t && e.t.toLowerCase() === tl) score += 10
      if (e.te && e.te.toLowerCase() === tl) score += 10
      if (e.a && e.a.some((a) => a.toLowerCase() === tl)) score += 8
      if (e.t && e.t.toLowerCase().includes(tl)) score += 3
      if (e.te && e.te.toLowerCase().includes(tl)) score += 3
      if (e.a && e.a.some((a) => a.toLowerCase().includes(tl))) score += 2
    }
    if (score > 0) termHits.push({ id: e.id, score })
  }
  termHits.sort((a, b) => b.score - a.score)
  lists.push(['term', termHits])

  // ---- 2/3. 关键词与向量通路（同一稀疏表示，两种打分口径）----
  const qtokens = tokenize(q.texts.join(' '))
  const qvec = new Map()
  for (const tok of qtokens) {
    const h = fnv(tok) % STATE.index.dim
    qvec.set(h, (qvec.get(h) || 0) + 1)
  }
  let qn = 0
  for (const [h, c] of qvec) {
    const w = (1 + Math.log(c)) * (STATE.index.idf[h] || 1)
    qvec.set(h, w)
    qn += w * w
  }
  qn = Math.sqrt(qn) || 1

  const vecHits = []
  const kwHits = []
  for (const e of entries) {
    let dot = 0
    for (const [h, w] of e.v) {
      const qw = qvec.get(h)
      if (qw) dot += (qw / qn) * w * (STATE.index.idf[h] || 1)
    }
    if (dot > 0.02) vecHits.push({ id: e.id, score: dot })
    let kw = 0
    const blob = [e.t, e.te, (e.a || []).join(' ')].join(' ').toLowerCase() + ' ' + e.s.toLowerCase()
    for (const t of q.texts) {
      const tl = t.toLowerCase()
      if (blob.includes(tl)) kw += 2
      for (const tok of tokenize(t)) if (blob.includes(tok)) kw += 0.5
    }
    if (kw > 0) kwHits.push({ id: e.id, score: kw })
  }
  vecHits.sort((a, b) => b.score - a.score)
  kwHits.sort((a, b) => b.score - a.score)
  lists.push(['fts5', kwHits])
  lists.push(['vector', vecHits])

  // ---- 4. 图通路：弱关系——与词条命中的页面共享标签 ----
  const seeded = new Set(termHits.slice(0, 10).map((h) => h.id))
  const seedTags = new Set()
  for (const e of entries) {
    if (!seeded.has(e.id)) continue
    for (const t of e.g || []) seedTags.add(t)
  }
  const graphHits = []
  if (seedTags.size) {
    for (const e of entries) {
      if (seeded.has(e.id)) continue
      let shared = 0
      for (const t of e.g || []) if (seedTags.has(t)) shared++
      if (shared) graphHits.push({ id: e.id, score: shared })
    }
    graphHits.sort((a, b) => b.score - a.score)
  }
  lists.push(['graph', graphHits])

  // ---- RRF 融合 + 字段过滤 ----
  const acc = new Map()
  for (const [name, hits] of lists) {
    hits.forEach((h, idx) => {
      const e = byIdMap.get(h.id)
      if (!e || !matches(e, q.filters)) return
      const cur = acc.get(h.id) || { base: 0, routes: {}, entry: e, count: 0 }
      cur.base += 1 / (RRF_K + idx + 1)
      cur.count++
      cur.routes[name] = { rank: idx + 1, raw: h.score }
      acc.set(h.id, cur)
    })
  }
  return [...acc.values()]
    .map((v) => ({
      id: v.entry.id,
      title: v.entry.t,
      titleEn: v.entry.te,
      type: v.entry.ty,
      status: v.entry.st,
      snippet: v.entry.s,
      tags: v.entry.g || [],
      routes: v.routes,
      score: v.base * (v.count > 1 ? 1 + 0.15 * (1 - 1 / v.count) : 1),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 30)
}

function matches(e, f) {
  if (f.type.length && !f.type.some((v) => String(e.ty).toLowerCase() === v.toLowerCase())) return false
  if (f.tag.length && !f.tag.some((v) => (e.g || []).map((x) => x.toLowerCase()).includes(v.toLowerCase()))) return false
  if (f.cat.length && !f.cat.some((v) => (e.c || []).some((x) => x.toLowerCase().startsWith(v.toLowerCase())))) return false
  if (f.title.length && !f.title.some((v) => `${e.t} ${e.te}`.toLowerCase().includes(v.toLowerCase()))) return false
  return true
}

function parseQuery(raw) {
  const texts = []
  const filters = { type: [], tag: [], cat: [], title: [], status: [], lang: [], alias: [], id: [] }
  const re = /(-?)([A-Za-z_]+):("[^"]*"|\S+)|(-?)("[^"]*"|\S+)/g
  let m
  while ((m = re.exec(raw)) !== null) {
    if (m[2] && m[2] in filters) {
      const v = String(m[3]).replace(/^"|"$/g, '')
      if (v) filters[m[2]].push(v)
    } else {
      const v = String(m[5]).replace(/^"|"$/g, '').replace(/^~/, '')
      if (v && !['AND', 'OR', 'NOT'].includes(v.toUpperCase())) texts.push(v)
    }
  }
  return { texts, filters }
}

function tokenize(text) {
  const out = []
  const s = String(text || '')
  for (const m of s.matchAll(/[A-Za-z][A-Za-z'-]*|\d+(?:\.\d+)?/g)) {
    const w = m[0].toLowerCase()
    if (w.length >= 2) out.push(w)
  }
  for (const run of s.match(/[\u3400-\u9FFF\uF900-\uFAFF]+/g) || []) {
    for (let i = 0; i < run.length; i++) {
      out.push(run[i])
      if (i + 1 < run.length) out.push(run.slice(i, i + 2))
    }
  }
  return out
}

function fnv(s) {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h >>> 0
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
}

main()
