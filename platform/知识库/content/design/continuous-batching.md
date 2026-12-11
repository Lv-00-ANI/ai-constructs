---
id: design/continuous-batching
type: design
titles: { zh: 连续批处理, en: Continuous Batching }
aliases: [迭代级调度, iteration-level scheduling]
categories: [scheduling, inference]
tags: [调度, 批处理]
lang: [zh]
status: draft
updated: 2026-11-16
reusable: true
implemented_by: [proj/vllm, proj/sglang]
depends_on: []
sources: ["Yu et al., Orca: A Distributed Serving System for Transformer-Based Generative Models, OSDI 2022"]
lead: 连续批处理是一种调度设计，把调度粒度从「一个请求」降到「一次前向迭代」。每完成一步，调度器重新审视等待队列与运行队列：已结束的序列立刻释放资源，新到的请求立刻填入腾出的槽位。它解决的是自回归生成中长请求拖住同批短请求、导致槽位空等的问题，代价是调度频率从每请求一次升到每步一次。
summary: 以单次迭代为调度粒度，在每一步生成后重排批次，使请求可随时加入或退出。
---

## 中文

**问题**：自回归生成中，一个请求要迭代很多步才结束，而每步耗时只与当前步有关。若按请求整体调度，一个长请求会让同批的短请求空等，直到整批结束才释放槽位；批内所有请求的生成步数趋同，才能维持利用率。

**约束**：每一步生成都要求批内所有序列处于同一位置，即第 t 轮算的是每个序列的第 t 个 token。因此不能像常规批处理那样让不同请求处于不同进度而并行。显存里每序列的 KV cache 必须一直驻留到该序列结束，使批的上限受显存而非算力约束。

**方案**：把调度粒度从「请求」降到「一次前向迭代」。每完成一步，调度器重新审视等待队列与运行队列：已结束的序列立刻移出并释放资源，新到的请求立刻填入腾出的槽位，仍在生成的序列继续留在批内。这样任一时刻的批都是当前可运行的序列集合，而不是一批「同时开始」的请求。

**权衡**：换来利用率与尾延迟的改善，代价是调度频率从每请求一次升到每步一次，调度开销需要足够低；批内序列长度不一时，填充与注意力掩码带来少量浪费；与显存管理强耦合，若缓存不能按需分配与释放，抢占与替换就无法实现。

**适用边界**：适用于在线服务这类请求到达随机、长度差异大的负载。若请求都是离线且长度固定，静态批处理即可，连续调度只增加复杂度。它的取舍结构与 [[basis/producer-consumer-queueing]] 同源：队列吸收速率差，而调度策略决定队列长度如何映射到延迟——只是这里的「队列」是每步重排的批。

**实现案例**：[[proj/vllm]] 在不连续显存的基础之上实现了该调度，使槽位释放与复用成为常数时间操作。

## English

**Problem**: A request in autoregressive generation requires many iterations before it finishes, and each iteration costs only what that step needs. Scheduling whole requests means a long request keeps its batch-mates waiting until the entire batch completes.

**Constraints**: Every step requires all sequences in the batch to be at the same position, since iteration t computes the t-th token of each sequence. Each sequence's KV cache must reside in memory until it finishes, so batch size is bounded by memory rather than compute.

**Solution**: Lower the scheduling granularity from a request to a single forward iteration. After every step the scheduler revisits the waiting and running queues: finished sequences leave and release resources immediately, new requests fill the freed slots immediately, and ongoing sequences stay.

**Tradeoffs**: Utilisation and tail latency improve, at the cost of scheduling once per step instead of once per request, of padding waste when sequence lengths differ, and of tight coupling with memory management.

**Scope**: Suited to online serving with random arrivals and heterogeneous lengths. For offline, fixed-length workloads, static batching is enough.

**Implementations**: [[proj/vllm]] implements this scheduling on top of non-contiguous memory, making slot release and reuse constant-time operations.
