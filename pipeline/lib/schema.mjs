const KINDS = new Set(["理论", "设计", "标准", "实现"]);
const STATES = new Set(["实现", "自述", "未实现"]);

export function validateConstruct(c) {
  const errs = [];
  if (!c.id) errs.push("missing id");
  if (!c.source_id) errs.push("missing source_id");
  if (!c.name) errs.push("missing name");
  if (!KINDS.has(c.kind)) errs.push("invalid kind: " + c.kind);
  if (!STATES.has(c.state)) errs.push("invalid state: " + c.state);
  if (!c.one_line) errs.push("missing one_line");
  if (!c.evidence) errs.push("missing evidence");
  if (c.evidence === "fulltext" && !c.quote) errs.push("fulltext without quote");
  return errs;
}
export function validateSource(s) {
  const errs = [];
  if (!s.id) errs.push("missing id");
  if (!s.url && !s.metadata_missing) errs.push("missing url");
  if (!s.title) errs.push("missing title");
  return errs;
}
