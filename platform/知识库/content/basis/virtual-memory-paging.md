---
id: basis/virtual-memory-paging
type: design
titles: { zh: 虚拟内存分页, en: Virtual Memory Paging }
aliases: [分页式内存管理, 页表映射, Demand Paging]
categories: [systems, software-design]
tags: [内存管理, 抽象, 间接寻址]
lang: [zh, en]
status: stable
origin: textbook
reusable: true
implemented_by: [proj/vllm, proj/sglang]
depends_on: []
updated: 2026-11-16
sources: ["Silberschatz et al., Operating System Concepts, ch. 9", "Intel SDM Vol. 3A, ch. 4"]
lead: 虚拟内存分页把进程看到的地址空间切成固定大小的页，用一张页表把逻辑页号映射到任意物理页框，使逻辑连续不再要求物理连续。它换来的是内存利用率、共享与隔离三者同时成立，代价是每次访存多一次间接查表、以及页式故障带来的缺页开销。几乎所有现代操作系统的内存管理都以它为底座。
summary: 用页表把逻辑页映射到任意物理页框，使逻辑连续不再要求物理连续。
---

## 中文

**问题**：程序需要一段连续、可增长、彼此隔离的地址空间，但物理内存是有限的、被多个进程共享的、且随时可能碎片化。若要求逻辑地址与物理地址一致，则一段需要连续 $N$ 字节的分配必须找到同样大小的连续物理区间；运行一段时间后外部碎片会让这样的区间不再存在，即使总空闲量足够。

**约束**：硬件必须能在每次访存时完成地址翻译，且翻译的开销要与访存本身可比。页是分配的最小粒度，太小则页表项数量爆炸、元数据开销压过数据本身，太大则每个对象的尾部浪费显著。系统还必须支持换出：物理内存紧张时把暂时不用的页写到后备存储，稍后换回，而进程对此不可见。

**方案**：把逻辑地址空间切成固定大小的页（例如 4 KiB），物理内存切成同样大小的页框。为每个进程维护一张页表，第 $i$ 项记录逻辑页 $i$ 当前的物理页框号与状态位。地址翻译由 MMU 完成：

$$
\text{物理地址} = \text{页框号}(\text{页表}[\, \lfloor \text{逻辑地址} / \text{页大小} \rfloor \,]) \times \text{页大小} + \text{页内偏移}
$$

分配时从空闲页框池按需取页，释放时归还；页表项的存在位表示该页当前是否在内存，缺页时由操作系统从后备存储调入一个空闲页框并更新映射。因为映射是间接的，两个逻辑页可以指向同一个物理页框——这就是共享内存与写时复制的基础；反之，一个进程的页表也可以只映射属于自己的页框，从而获得隔离。

**权衡**：换来了内存利用率、共享与隔离三者同时成立，代价有三。其一，每次访存都多一次查表，故引入 TLB 作为页表项的硬件缓存，TLB 未命中时开销显著。其二，固定页大小对长度分布畸形的对象不是最优：小于一页的对象仍占一页，大于一页的对象尾部浪费。其三，缺页是同步阻塞的，抖动（thrashing）会吞掉全部吞吐。

**适用边界**：适用于「逻辑连续性重要、物理连续性不划算」的一切场景：进程地址空间、文件系统的块分配、缓存管理、以及任何需要按需增长与共享的存储结构。若数据量小到可以一次连续分配、且没有共享需求，直接分配更简单；若访问模式要求硬件流水线化的顺序预取，间接寻址会打断预取。

**实现案例**：[[proj/vllm]] 把同一套思路搬到显存上，用块表管理 KV 缓存，见 [[design/paged-kv-cache]]；[[proj/sglang]] 再在其上把前缀共享从按请求对齐推进到按 token 前缀对齐，仍属同一分页抽象的延伸。本库只登记 AI 侧的实现，操作系统自身（Linux 的四级页表、Windows 的工作集管理）是这一设计的原生出处。这一转移之所以成立，是因为约束同构：显存有限、需要按需增长、请求之间存在可共享前缀，而逻辑连续性（注意力按序遍历历史）重要而物理连续性不重要。

## English

**Problem**: A program needs a contiguous, growable, isolated address space, but physical memory is finite, shared across processes, and subject to fragmentation. Requiring logical and physical addresses to coincide means that a request for $N$ contiguous bytes must find an equally large contiguous physical range — a range that external fragmentation eventually makes unavailable even when total free memory suffices.

**Constraints**: Address translation must happen on every access and stay comparable in cost to the access itself. A page is the allocation granularity: too small and the metadata explodes, too large and every object wastes a tail. Swapping must be possible without the process noticing.

**Solution**: Split the logical space into fixed-size pages and physical memory into frames of the same size. Each process keeps a page table whose $i$-th entry records the current frame of logical page $i$ and its resident bit. The MMU composes the physical address as frame number times page size plus the in-page offset.

Frames are taken from a pool on demand and returned on release. Because the mapping is indirect, two logical pages may point at the same frame — the basis of shared memory and copy-on-write — while distinct processes can be given disjoint frames, which yields isolation.

**Tradeoffs**: Utilisation, sharing, and isolation become simultaneously achievable, at the price of an extra table lookup per access (mitigated by a TLB), a fixed granularity that wastes a tail on every object, and synchronous page faults whose worst case is thrashing.

**Scope**: Applies wherever logical contiguity matters and physical contiguity is unaffordable: process address spaces, file allocation, cache management, and any structure that must grow on demand and be shared. Direct allocation is simpler for small, non-shared data; indirect addressing can defeat hardware prefetch on strictly sequential access patterns.

**Implementations**: [[proj/vllm]] transfers the same idea to GPU memory for KV cache management; see [[design/paged-kv-cache]], and [[proj/sglang]] extends the same paging abstraction from per-request to per-token prefix sharing. Only AI-side implementations are registered in this library; the operating system itself is the native home of the design. The transfer works because the constraints are isomorphic: limited capacity, on-demand growth, sharable prefixes, and an access pattern that needs logical order rather than physical order.
