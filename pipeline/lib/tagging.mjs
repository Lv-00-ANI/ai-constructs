import { loadTags } from "./store.mjs";

export const DOMAIN_RULES = [
  ["protocol", /(协议|protocol|mcp|a2a|acp|anp|消息格式|握手|互操作)/i],
  ["permission", /(权限|授权|审批|隔离|安全|policy|capability|身份|认证)/i],
  ["memory", /(记忆|memory|召回|遗忘|检索|episodic|semantic|知识库)/i],
  ["context", /(上下文|context|压缩|窗口|prompt|token|摘要)/i],
  ["skill", /(技能|skill|技能库|技能演化)/i],
  ["evolution", /(演化|自改|自进化|优化|搜索|进化|self-improv)/i],
  ["orchestration", /(编排|多代理|multi-agent|委派|拓扑|调度|handoff|子代理|协调)/i],
  ["state", /(状态|持久|恢复|存储|checkpoint|快照|事务)/i],
  ["tooling", /(工具|tool|schema|注册表|函数调用|接口)/i],
  ["runtime", /(运行时|执行|循环|沙箱|sandbox|生命周期|进程)/i],
  ["evaluation", /(评测|基准|观测|trace|度量|监控|审计)/i],
];

export function assignTags(text) {
  const hits = [];
  for (const [tag, re] of DOMAIN_RULES) if (re.test(text)) hits.push(tag);
  return hits;
}
