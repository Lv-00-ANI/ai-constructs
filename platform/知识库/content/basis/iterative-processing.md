---
id: basis/iterative-processing
type: design
titles: { zh: 迭代式处理与流式输出, en: Iterative Processing with Streaming Output }
aliases: [迭代计算, 流水线式处理, Streaming]
categories: [software-design, architecture]
tags: [流式处理, 增量计算, 延迟]
lang: [zh, en]
status: stable
origin: textbook
reusable: true
implemented_by: []
depends_on: []
updated: 2026-11-16
sources: ["Thaler & Milojicic, Streaming Systems, ch. 2", "Dean & Ghemawat, MapReduce, OSDI 2004"]
lead: 迭代式处理把一次大计算拆成若干个可独立推进的小步骤，每一步产出后立即对外可用，而不是等全部输入处理完再一次性交付。它用「时间上的分批」换取首个结果的出现时延与内存占用的下降，代价是每一步都需携带足够状态、且局部最优不等于全局最优。凡是「输入持续到达」或「输出可以增量正确」的场景，都以它为基础形态。
summary: 把大计算拆成可独立推进的小步，每步产出立即对外可用。
---

## 中文

**问题**：当输入规模大到无法一次装入内存、或输入本身在持续到达时，「全部读完再计算」的批式模型直接失效；即使内存够用，用户也要等到最后一个元素处理完才能看到第一个结果，这在交互式系统里不可接受。

**约束**：每一步只能看到已经到达的那部分输入，因此必须维护一份「到目前为止的中间状态」。而中间状态的大小与「结果需要多少历史」成正比：只要求求和时可以只存一个累加器，要求总体中位数时必须保留全部分布。系统还必须定义「何时算一步结束」，否则增量与批式的语义无法对应。

**方案**：把处理过程划分为若干次迭代，第 $k$ 次迭代消费新到达的输入片段并更新状态 $S_k$，随后立即产出一个对外可见的结果 $O_k$：

$$
S_k = f(S_{k-1}, \Delta_k), \qquad O_k = g(S_k)
$$

关键在于把 $S_k$ 设计得足够小、且 $g$ 只依赖状态而不依赖历史。这样每一步都是独立可验证的：只要 $f$ 在拼接处满足结合律，把任意切分后的迭代结果合并，与一次性批处理的结果相同。

**权衡**：换来了首结果时延的下降与内存占用的可控，代价是每一步都要序列化、恢复或传递状态，而状态一旦设计错（例如误把依赖全局的统计量当成局部量），结果会在切分点静默出错——这类错误不会崩溃，只会让数字略有偏差。此外，迭代次数增加会抬高固定的每步开销，在输入很小的时候反而不如一次算完。

**适用边界**：适用于输入流式到达、或输出可以增量正确、或单个结果的价值随时间衰减的场景。若必须给出全局一致的快照（例如事务性聚合），迭代模型需要在状态里额外维护可见性版本，否则读到的会是半个世界。若每步固定开销远大于计算本身，批式更划算。

**实现案例**：批处理框架把它做成 MapReduce 的 reduce 阶段；流式数据库把它做成算子流水线；解析器把它做成逐 token 产出、边解析边渲染。所有这些实现共享同一判据——**把「需要多少历史」压到最小，是这类设计的全部功夫所在**。它的并发形态见 [[basis/producer-consumer-queueing]]：迭代是时间维度的切分，队列是空间维度的切分，二者常同时出现。

## English

**Problem**: When input is too large to fit in memory, or keeps arriving over time, the read-everything-then-compute model fails outright. Even when memory suffices, a user waits until the last element is processed before seeing the first result, which interactive systems cannot afford.

**Constraints**: Each step sees only the portion of input that has arrived, so intermediate state must be carried forward. The size of that state is proportional to how much history the result requires: a sum needs one accumulator, while a running median needs the whole distribution. The system must also define when a step ends, otherwise incremental and batch semantics cannot be reconciled.

**Solution**: Divide processing into iterations. Iteration $k$ consumes the newly arrived fragment $\Delta_k$, updates state $S_k$, and immediately publishes a visible result $O_k$. The design work lies in making $S_k$ small and in making $g$ depend on state alone rather than on history. If $f$ is associative at the seams, merging arbitrarily partitioned iterations reproduces the batch result exactly.

**Tradeoffs**: First-result latency drops and memory stays bounded, at the cost of carrying state across steps and of a failure mode that is easy to miss: a statistic that is wrongly treated as local produces results that are merely slightly off rather than visibly broken. More iterations also raise fixed per-step overhead, which makes batch processing cheaper for small inputs.

**Scope**: Applies when input arrives as a stream, when output can be made incrementally correct, or when the value of a result decays with time. Snapshots that must be globally consistent require explicit visibility versions in the state, otherwise readers observe a half-updated world. When per-step overhead dominates the actual computation, batch wins.

**Implementations**: Batch frameworks realise it as the reduce phase of MapReduce; streaming databases realise it as operator pipelines; parsers realise it as incremental production while input is still being read. Its concurrency form is covered by [[basis/producer-consumer-queueing]]: iteration slices along time, queueing along space.
