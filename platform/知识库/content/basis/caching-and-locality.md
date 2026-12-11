---
id: basis/caching-and-locality
type: design
titles: { zh: 缓存与局部性, en: Caching and Locality }
aliases: [多级缓存, Cache Hierarchy, 缓存命中]
categories: [systems, architecture]
tags: [缓存, 局部性, 性能]
lang: [zh, en]
status: stable
origin: textbook
reusable: true
implemented_by: []
depends_on: []
updated: 2026-11-16
sources: ["Hennessy & Patterson, Computer Architecture: A Quantitative Approach, ch. 2", "Kleppmann, Designing Data-Intensive Applications, ch. 1"]
lead: 缓存与局部性是把「访问最频繁的那一小部分数据」放在更快的存储层上，其余留在慢层，使平均访问代价接近快层而不是慢层。它依赖一个经验事实：访问在时间上重复、在空间上聚集。它换来的是数量级的有效延迟下降，代价是缓存一致性、失效策略与多副本带来的复杂度——分布式缓存还要额外面对一致性、惊群与雪崩。
summary: 把热数据放在快层，用时间与空间局部性把平均访问代价压到接近快层。
---

## 中文

**问题**：存储层的延迟与容量成正比：寄存器以周期计、L1 以十周期计、主存以百周期计、磁盘以百万周期计。若每次访问都直达最深一层，系统的有效延迟就会被最慢层钉死，而实际上绝大多数访问只落在很小一部分数据上。

**约束**：快层必然小，因此必须决定「放什么、淘汰谁」，而这两个决定都需要知道未来——未来只能由过去近似。此外，同一份数据出现在多层之后，任何写操作都要在「写穿所有层」与「只写一层、其余稍后失效」之间取舍，这直接决定了系统的一致性语义。

**方案**：按访问频率与近因组织多级缓存，第 $i$ 层只在第 $i$ 层未命中时才被访问。命中率 $h$ 决定平均访问代价：

$$
T = h \cdot T_{\text{fast}} + (1-h) \cdot T_{\text{miss}}
$$

淘汰策略近似未来：LRU 近似「最近用过的还会用」，LFU 近似「用得多的一直会用」，而实际上访问分布常服从幂律，头部数据占比极高。写策略则在一致性、延迟、写入放大三者间取舍——写穿保证一致但慢，写回延迟低但崩溃时可能丢数据。

**权衡**：换来了数量级的有效延迟下降，代价是「缓存只解决命中，不解决正确性」：失效漏掉一处，就是长期的陈旧数据，而且这类错误不会崩溃，只会让结果慢慢偏离。分布式缓存还要处理惊群（同一热点键同时失效导致后端被击穿）、雪崩（大面积同时失效）与热点倾斜。

**适用边界**：适用于访问分布明显倾斜、且能容忍「某一刻读到稍旧值」的场景。若访问分布接近均匀，缓存只会增加一层无用的间接；若一致性要求线性可读，缓存必须额外支付版本或失效通道的成本，甚至得不偿失。

**实现案例**：CPU 的 L1/L2/L3、分布式 KV 的前端缓存、Web 的 CDN、以及本知识库的 `search-index.json` 客户端离线兜底，都是同一判据的不同实现：**先问访问分布是否倾斜，再决定要不要加这一层。** 与之相邻的是 [[basis/virtual-memory-paging]]：后者解决「放不下」，前者解决「太慢」；两者的淘汰与换出策略在机制上同源。度量层面见 [[basis/observability-and-metrics]]。

## English

**Problem**: Storage latency is proportional to capacity — cycles for registers, tens of cycles for L1, hundreds for main memory, millions for disk. If every access reaches the deepest layer, effective latency is pinned by the slowest layer, even though the overwhelming majority of accesses touch only a small subset of the data.

**Constraints**: The fast layer is necessarily small, so the system must decide what to keep and whom to evict — decisions that need knowledge of the future, which only the past can approximate. Once data exists at several layers, every write must choose between writing through all layers and writing one and invalidating the rest, and that choice fixes the consistency semantics.

**Solution**: Organise a hierarchy in which layer $i$ is consulted only on a miss in layer $i-1$. The hit rate $h$ determines effective latency; eviction (LRU, LFU, or a clock approximation) encodes a bet about the future, and write policy trades consistency, latency, and write amplification against one another.

**Tradeoffs**: Effective latency falls by orders of magnitude, but caching addresses hit rate, not correctness. A missed invalidation does not raise an exception; it produces slowly diverging results. Distributed caches additionally face thundering herds, cascading expiries, and hot-key skew.

**Scope**: Applies when the access distribution is clearly skewed and a slightly stale read is tolerable. With a near-uniform distribution a cache is pure overhead; with linearisable reads the cache must pay for versions or an invalidation channel, which may outweigh its benefit.

**Implementations**: CPU caches, front-end caching for distributed key-value stores, CDNs, and the offline client index of this knowledge base apply one criterion to different substrates. Its neighbour is [[basis/virtual-memory-paging]], which addresses capacity rather than speed while sharing the same eviction mechanisms; measurement is covered by [[basis/observability-and-metrics]].
