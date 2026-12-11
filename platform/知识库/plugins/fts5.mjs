/**
 * 关键词通路（fts5 backend）：SQLite FTS5 全文索引 + bm25 排序。
 *
 * 双 tokenizer 策略（实测于 SQLite 3.53）：
 *   - unicode61 对中文按字切分，能命中更长的中文串，但短语精度低；
 *   - trigram    对英文和中文都可行，但对短查询（<3 字符）无效。
 *   两者各自建索引，查询时并行取结果后按「取两者排名优者」聚合，
 *   即同一文档在两个索引里的最好成绩决定最终名次。
 *
 * 索引是内存数据库：每次 build 从 content/ 全量重建（页面量级下毫秒级）。
 * 如需持久化，可在配置里换成磁盘路径，接口不变。
 */
import { DatabaseSync } from 'node:sqlite'
import { finalizeHits, makeHit } from '../src/contracts/types.mjs'
import { docMatchesFilters } from '../src/search/query.mjs'
import { docToPlainFields } from '../src/parser/markdown.mjs'

/** 把用户词元安全地转成 FTS5 查询片段（避免语法注入）。 */
function ftsPhrase(s) {
  return '"' + String(s).replace(/"/g, '""') + '"'
}

export default {
  name: 'fts5',
  requires: ['docs'],

  index(docs, ctx = {}) {
    this.docs = docs
    this.byId = new Map(docs.map((d) => [d.id, d]))
    this.db = new DatabaseSync(':memory:')

    // rowid 映射：FTS 表用整数 rowid，这里维护 id <-> rowid
    this.rowToId = []
    this.idToRow = new Map()

    this.db.exec(`
      CREATE TABLE docs (
        rowid INTEGER PRIMARY KEY,
        id TEXT UNIQUE NOT NULL,
        title_zh TEXT, title_en TEXT, aliases TEXT, tags TEXT, body TEXT
      );
      CREATE VIRTUAL TABLE fts_u USING fts5(
        title_zh, title_en, aliases, tags, body,
        content='', tokenize='unicode61 remove_diacritics 2'
      );
      CREATE VIRTUAL TABLE fts_t USING fts5(
        title_zh, title_en, aliases, tags, body,
        content='', tokenize='trigram'
      );
    `)

    const insertDoc = this.db.prepare(
      'INSERT INTO docs (rowid, id, title_zh, title_en, aliases, tags, body) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    const insertU = this.db.prepare(
      'INSERT INTO fts_u (rowid, title_zh, title_en, aliases, tags, body) VALUES (?, ?, ?, ?, ?, ?)',
    )
    const insertT = this.db.prepare(
      'INSERT INTO fts_t (rowid, title_zh, title_en, aliases, tags, body) VALUES (?, ?, ?, ?, ?, ?)',
    )

    let rowid = 0
    this.db.exec('BEGIN')
    for (const d of docs) {
      rowid++
      const f = docToPlainFields(d)
      const zh = f.titleZh, en = f.titleEn
      const aliases = f.aliases
      const tags = (d.tags ?? []).join(' ')
      // body 同时含中英正文与公式源码，保证公式命令名也可检索
      const body = [f.zh, f.en, f.math].filter(Boolean).join('\n')
      insertDoc.run(rowid, d.id, zh, en, aliases, tags, body)
      insertU.run(rowid, zh, en, aliases, tags, body)
      insertT.run(rowid, zh, en, aliases, tags, body)
      this.rowToId[rowid] = d.id
      this.idToRow.set(d.id, rowid)
    }
    this.db.exec('COMMIT')

    // 预编译查询语句
    this.qU = this.db.prepare(
      `SELECT rowid, bm25(fts_u, 8.0, 8.0, 5.0, 2.0, 1.0) AS s
       FROM fts_u WHERE fts_u MATCH ? ORDER BY s LIMIT ?`,
    )
    this.qT = this.db.prepare(
      `SELECT rowid, bm25(fts_t, 8.0, 8.0, 5.0, 2.0, 1.0) AS s
       FROM fts_t WHERE fts_t MATCH ? ORDER BY s LIMIT ?`,
    )
    this.limit = ctx.search?.topK ? Math.max(ctx.search.topK * 5, 50) : 100
  },

  stats() {
    return { docs: this.docs?.length ?? 0 }
  },

  search(query) {
    const positives = query.terms.filter((t) => !t.negated && (t.kind === 'text' || t.kind === 'phrase'))
    if (positives.length === 0) return []

    /** 每个原子条件生成一个 FTS 表达式；多条件之间取 AND（与默认语义一致）。 */
    const clausesU = []
    const clausesT = []
    for (const t of positives) {
      const v = t.value.trim()
      if (!v) continue
      if (t.kind === 'phrase') {
        clausesU.push(ftsPhrase(v))
        clausesT.push(ftsPhrase(v))
        continue
      }
      // 普通词：英文按词，中文按整串
      const isCJK = /[\u3400-\u9FFF]/.test(v)
      if (isCJK) {
        clausesU.push(ftsPhrase(v))
        // trigram 需要 >= 3 字符，短中文串用它只会 0 命中，跳过
        if ([...v].length >= 3) clausesT.push(ftsPhrase(v))
      } else {
        clausesU.push(ftsPhrase(v))
        if (v.length >= 3) clausesT.push(ftsPhrase(v))
      }
    }
    if (clausesU.length === 0) return []

    const exprU = clausesU.join(' AND ')
    const exprT = clausesT.length ? clausesT.join(' AND ') : null

    /** @type {Map<string, {s:number, rankU:number|null, rankT:number|null}>} */
    const acc = new Map()
    let rankU = 0
    try {
      for (const r of this.qU.all(exprU, this.limit)) {
        rankU++
        const id = this.rowToId[r.rowid]
        if (!id) continue
        const e = acc.get(id) ?? { s: 0, rankU: null, rankT: null }
        e.s = Math.max(e.s, -r.s) // bm25 越小越好，取负变成越大越好
        e.rankU = rankU
        acc.set(id, e)
      }
    } catch (err) {
      // FTS 语法错误（例如纯符号查询）不应让整个检索失败
      this.lastError = err.message
    }
    if (exprT) {
      let rankT = 0
      try {
        for (const r of this.qT.all(exprT, this.limit)) {
          rankT++
          const id = this.rowToId[r.rowid]
          if (!id) continue
          const e = acc.get(id) ?? { s: 0, rankU: null, rankT: null }
          e.s = Math.max(e.s, -r.s)
          e.rankT = rankT
          acc.set(id, e)
        }
      } catch (err) {
        this.lastError = err.message
      }
    }

    const out = []
    for (const [id, e] of acc) {
      const doc = this.byId.get(id)
      if (!doc) continue
      if (!docMatchesFilters(doc, query.filters)) continue
      // 双索引都命中时给予轻微加成：说明两种切词方式一致
      const bonus = e.rankU !== null && e.rankT !== null ? 0.15 : 0
      out.push(makeHit(id, e.s * (1 + bonus), 0, { bm25: e.s, viaUnicode61: e.rankU !== null, viaTrigram: e.rankT !== null }))
    }
    return finalizeHits(out)
  },
}
