"""来自 apps/kb/retrieval/fusion.py 的无依赖排序函数。"""
RRF_K = 60

def rrf_fuse(hits_by_channel: dict, weights: dict) -> dict:
    """Σ w_i / (RRF_K + rank_i)，返回 {chunk_id: 融合分}。

    用 rank 而非 score 的唯一理由是**分数尺度不可比**：余弦距离 ∈[0,2]、
    词元覆盖率 ∈[0,1]，直接加权求和无意义。带权的理由是**通道可靠性不同**。

    某路返回空列表时自然不贡献分数——这就是「降级不中断」在融合层的实现，
    不需要任何开关或分支（架构不变量 1）。
    """
    scores: dict[str, float] = {}
    for name, hits in hits_by_channel.items():
        w = weights.get(name, 1.0)
        for h in hits:
            scores[h.chunk_id] = scores.get(h.chunk_id, 0.0) + w / (RRF_K + h.rank)
    return scores


def dedupe_by_doc(ranked: list, meta: dict, max_per_doc: int) -> list:
    """每个 doc_id 最多保留 max_per_doc 块，防单文档霸榜。

    保序贪心：按分数降序遍历，超额即**跳过**。不能先分组再各取 N——那会把
    低分文档的块提到高分文档之前，破坏全局序。
    """
    seen: dict[str, int] = {}
    out = []
    for cid in ranked:
        e = meta.get(cid)
        doc = e.doc_id if e is not None else ""
        if seen.get(doc, 0) >= max_per_doc:
            continue
        seen[doc] = seen.get(doc, 0) + 1
        out.append(cid)
    return out
