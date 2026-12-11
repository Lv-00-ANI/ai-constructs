---
id: basis/observability-and-metrics
type: design
titles: { zh: 可观测性与指标, en: Observability and Metrics }
aliases: [监控三支柱, Logging Metrics Tracing, 可观测性]
categories: [systems, testing]
tags: [可观测性, 监控, 运维]
lang: [zh, en]
status: stable
origin: textbook
reusable: true
implemented_by: []
depends_on: []
updated: 2026-11-16
sources: ["Sridharan, Distributed Systems Observability, 2018", "Kleppmann, Designing Data-Intensive Applications, ch. 1"]
lead: 可观测性指仅凭系统对外输出的信号，就能回答「它现在怎么样、为什么这样」的能力。三条支柱各司其职：指标回答「有没有异常」，日志回答「发生了什么」，追踪回答「异常发生在哪一段」。它换来的是故障定位从猜测变成检索，代价是信号本身的存储与采样开销，以及指标选错时给出的确定性误导。
summary: 用指标、日志、追踪三类信号把「系统现在怎么样、为什么这样」变成可检索的问题。
---

## 中文

**问题**：分布式系统里，一次用户请求会经过若干服务，任何一段的抖动都会体现在最终延迟上，但现象与原因之间隔着若干层。若没有事先埋入的信号，排障只能靠重启、二分与猜测，而这些问题在生产环境里往往无法复现。

**约束**：信号的采集、传输与存储都有成本，且与请求量成正比；对高吞吐系统，全量采集不现实，必须在采样率与可诊断性之间取舍。此外，指标是预先定义的聚合，一旦选错维度，事后就无法补采——这是它与日志最本质的差别。

**方案**：三类信号分工。**指标**是带标签的数值时序，适合聚合与告警，最常用的是延迟分位数而非平均值：

$$
P_{99} = \inf\{\, t : \Pr[\text{latency} \le t] \ge 0.99 \,\}
$$

其中**日志**是离散事件，适合回答「具体发生了什么」；**追踪**把一次请求的跨服务调用串成有向路径，适合回答「时间花在哪一段」。三者通过同一套标签（服务名、请求 ID）关联，才能从「某指标异常」一路下钻到「这一条请求的哪一跳慢」。

**权衡**：换来了定位速度，代价是开销与失真。平均值会掩盖长尾——平均 10 ms 的系统可能每百个请求就有一次 3 s，而用户感知的是长尾；采样追踪在低流量时会丢掉罕见路径；日志过量会让检索本身变慢。

**适用边界**：适用于任何需要在不复现的情况下定位问题的系统。若系统是单机批处理、失败即重跑，完整日志往往已经足够；若延迟本身就是产品指标，那么分位数与追踪不是可选项。

**实现案例**：Prometheus 式的指标采集、结构化日志、OpenTelemetry 式的分布式追踪。三者共同的前提是同一套标签体系——没有统一维度，三支柱只是三堆互不相关的数据。要观测的对象通常是 [[basis/producer-consumer-queueing]] 这类会「把过载悄悄变成延迟」的结构，以及 [[basis/caching-and-locality]] 这类「命中率下降会先表现为慢」的结构。

## English

**Problem**: In a distributed system a single user request traverses several services, and a stall anywhere surfaces only as end-to-end latency, with several layers between symptom and cause. Without signals planted in advance, diagnosis reduces to restarts, bisection, and guesswork — and such problems rarely reproduce in production.

**Constraints**: Collecting, transporting, and storing signals costs money in proportion to request volume, so high-throughput systems must trade sampling rate against diagnosability. Metrics are pre-aggregated: choose the wrong dimension and the data cannot be recovered afterwards, which is the essential difference from logs.

**Solution**: Three signal types, each with a job. Metrics are labelled numeric series suited to aggregation and alerting, and latency must be reported as a quantile rather than a mean, because the mean conceals the tail that users actually feel. Logs are discrete events answering what happened. Traces chain one request's cross-service calls into a path answering where the time went. All three must share a label set — service name, request ID — to allow drilling from an anomalous metric down to the single slow hop.

**Tradeoffs**: Diagnosis becomes search rather than speculation, at the cost of overhead and distortion. Averages hide long tails; sampled traces lose rare paths precisely when traffic is low; excessive logging slows the very search it enables.

**Scope**: Applies to any system whose failures must be diagnosed without reproduction. Single-machine batch jobs that simply re-run may need nothing beyond complete logs; where latency is itself a product requirement, quantiles and traces are not optional.

**Implementations**: Prometheus-style metric collection, structured logging, and OpenTelemetry-style distributed tracing, all requiring one shared label scheme. The structures most worth observing are those that turn overload silently into latency, such as [[basis/producer-consumer-queueing]], and those that degrade to slowness before failing, such as [[basis/caching-and-locality]].
