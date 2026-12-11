# 每日流水线

```
collect → normalize → triage → extract → filter → merge → publish
```

1. **collect**：OpenAlex 关键词扩展、GitHub topic 枚举、清单渠道；
2. **normalize**：按 URL/标题去重，切时间窗，补元数据；
3. **triage**：判断是否可指名的构造，输出 include/exclude；
4. **extract**：读全文或源码，抽出构造（一源多条），带逐字引文；
5. **filter**：剔除模型内部、检索算法、基准、垂直应用；
6. **merge**：同名与同构合并，保留多来源，记录 canonical；
7. **publish**：写当日 JSONL，更新 `data/registry.jsonl`，生成报告。

## 每日产物

- `data/sources/YYYY-MM-DD.jsonl`
- `data/constructs/YYYY-MM-DD.jsonl`
- `reports/daily/YYYY-MM-DD.md`

## 纪律

- 昂贵资源串行：同一站点抓取限速；
- 文件归属唯一：一个 agent 只写自己名下文件；
- 完成由产物判定：没有 JSON 与校验，不算完成。
