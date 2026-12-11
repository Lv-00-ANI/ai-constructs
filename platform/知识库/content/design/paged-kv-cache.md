---
id: design/paged-kv-cache
type: design
titles: { zh: 分页式 KV 缓存, en: Paged KV Cache }
aliases: [PagedAttention, 分块 KV 缓存]
categories: [memory, inference]
tags: [显存管理, KV缓存, 分页]
lang: [zh, en]
status: draft
updated: 2026-11-16
reusable: true
implemented_by: [proj/vllm, proj/sglang]
depends_on: []
sources: ["Kwon et al., Efficient Memory Management for Large Language Model Serving with PagedAttention, SOSP 2023"]
lead: 分页式 KV 缓存是一种显存管理设计，把每个序列的 KV 缓存切成长度固定的块，物理位置不必连续，并维护一张块表记录逻辑块到物理块的映射。它用操作系统的分页抽象，同时消除显存碎片与跨请求的前缀冗余，代价是注意力算子必须支持间接寻址。该设计脱离任何具体项目仍然成立，适用于缓存容量成为瓶颈、且请求之间存在可共享前缀的服务场景。
summary: 把 KV cache 切块并按块表间接寻址，用操作系统分页抽象消除显存碎片与跨请求冗余。
---

## 中文

**问题**：自回归生成需要缓存历史 token 的 key/value，而缓存长度随着生成长度增长、直到请求结束才释放。若按最大可能长度预留连续显存，实际利用率极低；若按需扩容，则频繁重分配并产生外部碎片；若为共享前缀复制多份，又浪费带宽与容量。

**约束**：注意力算子需要在生成每一步读取整段历史 KV，因此访问模式是「按逻辑顺序遍历、底层物理位置任意」。显存分配器的最小粒度有限（通常以 KB 或页为单位），块太小则元数据开销大，块太大则尾部浪费多。系统还必须支持请求的抢占与恢复，即在显存紧张时把某个序列换出、稍后换回。

**方案**：把每个序列的 KV cache 切成长度固定的块，块的物理位置不必连续。为每个序列维护一张块表，记录第 i 个逻辑块对应的物理块编号。分配时从空闲块池按需取块，释放时归还池中；多个序列共享前缀时，令其块表指向同一批物理块，并对块做引用计数，写时复制。注意力算子在计算时不直接使用基址加偏移，而是先查块表再取地址，从而在逻辑连续、物理离散的内存上完成同一套计算。

**权衡**：换来了显存利用率与共享能力，代价是注意力算子必须支持间接寻址，通用高性能 kernel 不能直接套用；块表的查表开销在小序列上相对可见；固定块大小对长度分布畸形的负载不是最优。若底层支持统一虚拟内存，可以进一步在保持物理离散的同时对外提供连续虚拟地址，从而兼容现有 kernel，这属于该方案的改良路线而非替代。

**已知的同题异解**：vAttention 指出本方案为按需分配物理内存而改变了 KV cache 的虚拟内存布局，带来编程与性能开销；它改为用 CUDA 虚拟内存 API 解耦虚拟与物理分配，在保留虚拟地址连续性的同时缓解碎片。二者**问题相同、机制不同**：本方案以间接寻址换取分配自由度，vAttention 以虚拟内存映射换取内核兼容性。选型取决于现有注意力 kernel 是否可改造——可改造时本方案更简洁，不可改造时后者侵入更小。（来源：arXiv 2405.04437）

**适用边界**：适用于 KV cache 占用成为瓶颈、且请求之间有可共享前缀的服务场景，典型是带系统提示词、少样本示例或多轮对话的在线服务。若序列极短、或批规模小到显存不构成约束，分页带来的复杂度可能不划算。若推理框架已能通过其它手段获得同等利用率，该设计并非必需。它并非新发明：同一套「固定粒度 + 间接映射」的机制在 [[basis/virtual-memory-paging]] 里已成立数十年，本设计的贡献在于把它搬到显存，并在这个约束域里重新推导出块表与写时复制的具体形态。

**实现案例**：[[proj/vllm]] 首次提出并以此作为系统的核心抽象；[[proj/sglang]] 在此基础上以基数树组织前缀共享，把「共享前缀」从按请求对齐提升到按 token 前缀对齐。

## English

**Problem**: Autoregressive generation caches the key and value vectors of past tokens. The cache grows with the generated length and is freed only when the request completes.

**Constraints**: Attention must read the whole cached history at every step, so accesses follow logical order while physical placement may be arbitrary. Allocator granularity is bounded, and the system must support preemption.

**Solution**: Split each sequence's cache into fixed-size blocks whose physical locations need not be contiguous, and record the mapping in a per-sequence block table. Allocate from a pool on demand, free on completion, and share physical blocks across sequences with common prefixes using reference counting and copy-on-write.

**Tradeoffs**: Memory utilisation and sharing improve, at the cost of indirect addressing inside the attention kernel and a fixed block size that is suboptimal for skewed length distributions.

**Known Alternatives to the Same Problem**: vAttention observes that this design changes the virtual memory layout of the KV cache in order to allocate physical memory on demand, which introduces programming and performance overhead. It instead decouples virtual from physical allocation via CUDA virtual memory APIs, preserving virtual address continuity while mitigating fragmentation. The two share the problem but differ in mechanism: this design trades indirect addressing for allocation freedom, whereas vAttention trades virtual memory mapping for kernel compatibility. The choice depends on whether existing attention kernels can be modified. (Source: arXiv 2405.04437)

**Scope**: Valuable when cache capacity is the bottleneck and requests share prefixes. Not necessary for short sequences or small batches. The underlying mechanism — fixed granularity plus indirect mapping — is not new: it has held for decades in [[basis/virtual-memory-paging]]. The contribution here is the transfer to GPU memory and the re-derivation of block tables and copy-on-write under new constraints.

**Implementations**: [[proj/vllm]] introduced the design; [[proj/sglang]] extends prefix sharing to token-level reuse via a radix tree.
